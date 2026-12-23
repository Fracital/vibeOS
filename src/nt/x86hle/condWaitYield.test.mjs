import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { NtKernel } = await import('../ntoskrnl.ts');
const { X86Cpu } = await import('./cpu.ts');
const { GuestMemory } = await import('./memory.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			if (!dirs.has(p)) throw enoent(p);
			return [];
		},
		async mkdir(p) {
			dirs.add(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
		async exists(p) {
			return dirs.has(p) || files.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
}

async function createHarness() {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 16, true);
	const stackTop = (stackBase + (1 << 16) - 0x100) >>> 0;
	cpu.esp = stackTop;

	function setupCall(dll, fn, args = []) {
		const thunk = imports.register(dll, fn).thunkAddr;
		cpu.eip = thunk;
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0x0091_4fdf);
		for (let i = 0; i < args.length; i++) {
			mem.writeU32((cpu.esp + 4 + i * 4) >>> 0, args[i] >>> 0);
		}
		return thunk;
	}

	return { mem, cpu, imports, win32, setupCall };
}

test('msvcp140!_Cnd_wait defers from tryDispatchSync, awaits active network streams, and pumps cooperative threads', async () => {
	const { mem, cpu, win32, setupCall } = await createHarness();
	const condPtr = mem.heapAlloc(64, true);
	const mtxPtr = mem.heapAlloc(64, true);

	const events = [];
	const fakeWorker = { tid: 1224 };

	win32.net.hasActiveStreams = () => true;
	win32.net.waitAnyActiveStream = async (timeoutMs) => {
		events.push(`wait:${timeoutMs}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
		events.push('stream-ready');
		return true;
	};
	win32.threads.getRunnableCooperativeThreads = () => [fakeWorker];
	win32.threads.runThreadCooperative = async (ct) => {
		events.push(`coop:${ct.tid}`);
	};

	const thunk = setupCall('msvcp140.dll', '_Cnd_wait', [condPtr, mtxPtr]);
	const handledSync = win32.tryDispatchSync(cpu, thunk);
	assert.equal(handledSync, false, '_Cnd_wait must defer to async dispatch so active streams are awaited');
	assert.equal(win32.yieldMainThread, false);

	const t0 = performance.now();
	await win32.dispatch(cpu, thunk);
	const elapsed = performance.now() - t0;

	assert.equal(cpu.eax >>> 0, 0, '_Cnd_wait returns _Thrd_success (0)');
	assert.equal(cpu.eip >>> 0, 0x0091_4fdf);
	assert.equal(win32.yieldMainThread, true);
	assert.ok(elapsed >= 15, `expected async stream wait, got ${elapsed.toFixed(1)} ms`);
	// When cooperative threads remain runnable, waitAnyActiveStream is capped at 10 ms
	// (not 150 ms) so an outbound ClientHello/send() worker is never starved behind an
	// inbound-bytes wait on an idle TLS socket.
	assert.deepEqual(events, ['coop:1224', 'wait:10', 'stream-ready', 'coop:1224']);
});

test('msvcp140!_Cnd_wait still pumps cooperative threads when waitAnyActiveStream times out', async () => {
	const { mem, cpu, win32, setupCall } = await createHarness();
	const condPtr = mem.heapAlloc(64, true);
	const mtxPtr = mem.heapAlloc(64, true);

	const events = [];
	const fakeWorker = { tid: 1224 };

	win32.net.hasActiveStreams = () => true;
	win32.net.waitAnyActiveStream = async (timeoutMs) => {
		events.push(`wait:${timeoutMs}`);
		return false;
	};
	win32.threads.getRunnableCooperativeThreads = () => [fakeWorker];
	win32.threads.runThreadCooperative = async (ct) => {
		events.push(`coop:${ct.tid}`);
	};

	const thunk = setupCall('msvcp140.dll', '_Cnd_wait', [condPtr, mtxPtr]);
	await win32.dispatch(cpu, thunk);

	assert.equal(win32.yieldMainThread, true);
	assert.deepEqual(events, ['coop:1224', 'wait:10', 'coop:1224']);
});

test('msvcp140!_Cnd_timedwait passes bounded xtime timeout and skips network wait when expired', async () => {
	const { mem, cpu, win32, setupCall } = await createHarness();
	const condPtr = mem.heapAlloc(64, true);
	const mtxPtr = mem.heapAlloc(64, true);
	const xtPtr = mem.heapAlloc(16, true);

	const waitCalls = [];
	win32.net.hasActiveStreams = () => true;
	win32.net.waitAnyActiveStream = async (timeoutMs) => {
		waitCalls.push(timeoutMs);
		return false;
	};

	// Future deadline (well ahead of wall clock so heavy CI/box load cannot expire it before dispatch)
	const thunk1 = setupCall('msvcp140.dll', '_Cnd_timedwait', [condPtr, mtxPtr, xtPtr]);
	const futureMs = Date.now() + 1000;
	const futureSec = BigInt(Math.floor(futureMs / 1000));
	mem.writeU32(xtPtr, Number(futureSec & 0xffff_ffffn));
	mem.writeU32(xtPtr + 4, Number((futureSec >> 32n) & 0xffff_ffffn));
	mem.writeU32(xtPtr + 8, ((futureMs % 1000) * 1_000_000) >>> 0);

	assert.equal(win32.tryDispatchSync(cpu, thunk1), false);
	await win32.dispatch(cpu, thunk1);
	assert.equal(waitCalls.length, 1);
	assert.ok(waitCalls[0] > 0 && waitCalls[0] <= 150, `expected bounded wait, got ${waitCalls[0]}`);
	assert.equal(win32.yieldMainThread, true);

	// Expired deadline (1 second in the past)
	win32.yieldMainThread = false;
	const pastMs = Date.now() - 1000;
	const pastSec = BigInt(Math.floor(pastMs / 1000));
	mem.writeU32(xtPtr, Number(pastSec & 0xffff_ffffn));
	mem.writeU32(xtPtr + 4, Number((pastSec >> 32n) & 0xffff_ffffn));
	mem.writeU32(xtPtr + 8, 0);

	const thunk2 = setupCall('msvcp140.dll', '_Cnd_timedwait', [condPtr, mtxPtr, xtPtr]);
	await win32.dispatch(cpu, thunk2);
	assert.equal(waitCalls.length, 1, 'expired _Cnd_timedwait should not block on waitAnyActiveStream');
	assert.equal(win32.yieldMainThread, true);
});

test('msvcp140!_Cnd_wait inside a cooperative thread yields cooperatively without awaiting network', async () => {
	const { mem, cpu, win32, setupCall } = await createHarness();
	const condPtr = mem.heapAlloc(64, true);
	const mtxPtr = mem.heapAlloc(64, true);

	let waitCalled = false;
	win32.net.hasActiveStreams = () => true;
	win32.net.waitAnyActiveStream = async () => {
		waitCalled = true;
		return false;
	};
	win32.inCooperativeThread = true;

	const thunk = setupCall('msvcp140.dll', '_Cnd_wait', [condPtr, mtxPtr]);
	await win32.dispatch(cpu, thunk);

	assert.equal(waitCalled, false);
	assert.equal(win32.yieldCooperativeThread, true);
	assert.equal(win32.yieldMainThread, false);
});

test('msvcp140!_Thrd_sleep preserves virtual-time sleep duration and synchronous yield semantics', async () => {
	const { mem, cpu, win32, setupCall } = await createHarness();
	const xtPtr = mem.heapAlloc(16, true);

	let waitCalled = false;
	win32.net.hasActiveStreams = () => true;
	win32.net.waitAnyActiveStream = async () => {
		waitCalled = true;
		return false;
	};

	const offsetBefore = win32.virtualTimeOffsetMs;
	const thunk = setupCall('msvcp140.dll', '_Thrd_sleep', [xtPtr]);
	const origDateNow = Date.now;
	const fixedNowMs = 1_700_000_000_000;
	Date.now = () => fixedNowMs;
	let handledSync;
	try {
		const targetMs = fixedNowMs + 120;
		const targetSec = BigInt(Math.floor(targetMs / 1000));
		mem.writeU32(xtPtr, Number(targetSec & 0xffff_ffffn));
		mem.writeU32(xtPtr + 4, Number((targetSec >> 32n) & 0xffff_ffffn));
		mem.writeU32(xtPtr + 8, ((targetMs % 1000) * 1_000_000) >>> 0);
		handledSync = win32.tryDispatchSync(cpu, thunk);
	} finally {
		Date.now = origDateNow;
	}

	assert.equal(handledSync, true, '_Thrd_sleep stays on synchronous dispatch');
	assert.equal(cpu.eax >>> 0, 0);
	assert.equal(waitCalled, false, '_Thrd_sleep must not await waitAnyActiveStream');
	assert.equal(win32.yieldMainThread, true);
	const delta = win32.virtualTimeOffsetMs - offsetBefore;
	assert.equal(delta, 120, `expected exact virtual time advance 120ms, got ${delta}`);
});

test('msvcp140!_Thrd_yield preserves synchronous yield semantics', async () => {
	const { cpu, win32, setupCall } = await createHarness();

	let waitCalled = false;
	win32.net.hasActiveStreams = () => true;
	win32.net.waitAnyActiveStream = async () => {
		waitCalled = true;
		return false;
	};

	const thunk = setupCall('msvcp140.dll', '_Thrd_yield', []);
	const handledSync = win32.tryDispatchSync(cpu, thunk);

	assert.equal(handledSync, true);
	assert.equal(cpu.eax >>> 0, 0);
	assert.equal(waitCalled, false);
	assert.equal(win32.yieldMainThread, true);
});

test('msvcp140!_Cnd_wait keeps pumping a CPU-busy worker without stalling on waitAnyActiveStream', async () => {
	const { mem, cpu, win32, setupCall } = await createHarness();
	const condPtr = mem.heapAlloc(64, true);
	const mtxPtr = mem.heapAlloc(64, true);

	let slices = 0;
	let waitCalls = 0;
	const fakeWorker = { tid: 1224 };

	win32.net.hasActiveStreams = () => true;
	win32.net.waitAnyActiveStream = async () => {
		waitCalls++;
		return false;
	};
	win32.threads.getRunnableCooperativeThreads = () => [fakeWorker];
	win32.threads.runThreadCooperative = async () => {
		slices++;
		// Simulate 3 CPU-busy slices (e.g. TLS ClientHello construction) then I/O yield
		if (slices <= 3) {
			const end = performance.now() + 8;
			while (performance.now() < end) {
				// busy work
			}
		}
	};

	const thunk = setupCall('msvcp140.dll', '_Cnd_wait', [condPtr, mtxPtr]);
	await win32.dispatch(cpu, thunk);

	// Worker ran 3 CPU-busy slices, yielded quickly on slice 4, awaited stream once, then pumped coop2 (slice 5)
	assert.equal(slices, 5);
	assert.equal(waitCalls, 1);
	assert.equal(win32.yieldMainThread, true);
});

test('wakeParkedThread hook prioritizes a socket-woken worker and skips waitAnyActiveStream sleep', async () => {
	const { mem, cpu, win32, setupCall } = await createHarness();
	const condPtr = mem.heapAlloc(64, true);
	const mtxPtr = mem.heapAlloc(64, true);

	let wakeCallbackCalls = 0;
	win32.setWakeCallback(() => { wakeCallbackCalls++; });
	win32.waitingForMessage = true;

	// Simulate notifySocket invoking the installed wakeParkedThread hook for tid=1216
	const hooks = win32.net['hooks'];
	assert.equal(typeof hooks?.wakeParkedThread, 'function', 'win32Hle must install WinNetHostHooks.wakeParkedThread');
	const seqBefore = win32.netWakeSeq;
	hooks.wakeParkedThread(1216, 0x100);
	assert.equal(win32.netWakeSeq, seqBefore + 1);
	assert.equal(win32.netWokenThreadIds.has(1216), true);
	assert.equal(wakeCallbackCalls, 1, 'wakeParkedThread must wake an idle waitingForMessage loop');

	// Also verify general wakeup (tid === 0)
	hooks.wakeParkedThread(0, 0x100);
	assert.equal(win32.netWakeSeq, seqBefore + 2);
	assert.equal(wakeCallbackCalls, 2);

	// Now verify _Cnd_wait prioritizes tid=1216 ahead of tid=1212 and skips waitAnyActiveStream when woken
	win32.waitingForMessage = false;
	const runOrder = [];
	let waitCalls = 0;
	win32.net.hasActiveStreams = () => true;
	win32.net.waitAnyActiveStream = async () => {
		waitCalls++;
		return false;
	};
	win32.threads.getRunnableCooperativeThreads = () => [{ tid: 1212 }, { tid: 1216 }];
	win32.threads.runThreadCooperative = async (ct) => {
		runOrder.push(ct.tid);
		// Simulate socket data arriving for tid=1216 during the slice
		if (runOrder.length === 1) {
			hooks.wakeParkedThread(1216, 0x100);
		}
	};

	const thunk = setupCall('msvcp140.dll', '_Cnd_wait', [condPtr, mtxPtr]);
	await win32.dispatch(cpu, thunk);

	assert.equal(runOrder[0], 1216, 'woken worker tid=1216 must be scheduled before tid=1212');
	assert.equal(waitCalls, 0, 'woken socket thread must be pumped immediately without sleeping in waitAnyActiveStream');
	assert.equal(win32.netWokenThreadIds.has(1216), false, 'woken tid should be cleared once pumped');
	assert.equal(win32.yieldMainThread, true);
});

test('msvcp140 basic_istream::operator>>(ios_base manip) and operator>>(bool&) pop 4 bytes, return this, and parse True/False', async () => {
	const { mem, cpu, win32, setupCall } = await createHarness();

	const runCase = (inputStr, expectedBool) => {
		// Allocate synthetic MSVC x86 basic_istream + vbtable + basic_streambuf + input buffer
		const istreamPtr = mem.heapAlloc(0x100, true);
		const vbtablePtr = mem.heapAlloc(16, true);
		const streambufPtr = mem.heapAlloc(0x60, true);
		const strPtr = mem.heapAlloc(64, true);
		const outBoolPtr = mem.heapAlloc(4, true);
		mem.writeU8(outBoolPtr, 0xaa);

		// vbtable[1] = offset from istreamPtr to ios_base (+0x40)
		mem.writeU32(vbtablePtr + 4, 0x40);
		mem.writeU32(istreamPtr, vbtablePtr);
		// ios_base + 0x38 = rdbuf
		mem.writeU32(istreamPtr + 0x40 + 0x38, streambufPtr);
		// Initialize streambuf indirect pointers: _IGnext (+0x1c) -> +0x14, _IGcount (+0x2c) -> +0x24
		mem.writeU32(streambufPtr + 0x1c, streambufPtr + 0x14);
		mem.writeU32(streambufPtr + 0x2c, streambufPtr + 0x24);
		for (let i = 0; i < inputStr.length; i++) mem.writeU8(strPtr + i, inputStr.charCodeAt(i));
		mem.writeU32(streambufPtr + 0x14, strPtr);
		mem.writeU32(streambufPtr + 0x24, inputStr.length);

		// 1. operator>>(ios_base& (*)(ios_base&)) (__thiscall, 1 stack arg -> pops 4 bytes, returns this, does not clobber iosBase+0x14)
		mem.writeU32(istreamPtr + 0x40 + 0x14, 0x09c1_4bf0);
		const manipFn = '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@P6AAAVios_base@1@AAV21@@Z@Z';
		const manipThunk = setupCall('msvcp140.dll', manipFn, [0x0040_9999]);
		const espBeforeManip = cpu.esp;
		cpu.ecx = istreamPtr;
		assert.equal(win32.tryDispatchSync(cpu, manipThunk), true);
		assert.equal(cpu.eax >>> 0, istreamPtr, 'manipulator operator>> must return this');
		assert.equal(cpu.ecx >>> 0, istreamPtr, 'manipulator operator>> must preserve ecx');
		assert.equal(cpu.esp >>> 0, (espBeforeManip + 8) >>> 0, 'manipulator operator>> must pop retAddr + 1 arg (8 bytes)');
		assert.equal(mem.readU32(istreamPtr + 0x40 + 0x14) >>> 0, 0x09c1_4bf0, 'iosBase+0x14 must remain intact');

		// 2. operator>>(bool&) (__thiscall, 1 stack arg -> pops 4 bytes, returns this, writes 1/0)
		const boolFn = '??5?$basic_istream@DU?$char_traits@D@std@@@std@@QAEAAV01@AA_N@Z';
		const boolThunk = setupCall('msvcp140.dll', boolFn, [outBoolPtr]);
		const espBeforeBool = cpu.esp;
		cpu.ecx = istreamPtr;
		assert.equal(win32.tryDispatchSync(cpu, boolThunk), true);
		assert.equal(cpu.eax >>> 0, istreamPtr, 'bool operator>> must return this');
		assert.equal(cpu.ecx >>> 0, istreamPtr, 'bool operator>> must preserve ecx');
		assert.equal(cpu.esp >>> 0, (espBeforeBool + 8) >>> 0, 'bool operator>> must pop retAddr + 1 arg (8 bytes)');
		assert.equal(mem.readU8(outBoolPtr), expectedBool, `expected ${inputStr} -> ${expectedBool}`);
		assert.equal(mem.readU32(istreamPtr + 0x40 + 0x0c) & 0x02, 0, 'failbit must remain clear');
	};

	runCase('True', 1);
	runCase('False', 0);
	runCase('  true ', 1);
	runCase('0', 0);
});
