import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
await import('./apiCoverage.ts');
const { def } = await import('./apiCoverageCore.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) names.add(d.slice(prefix.length).split('/')[0]);
			for (const f of files.keys()) if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split('/')[0]);
			return [...names].filter(Boolean);
		},
		async mkdir(p, o) {
			if (o?.recursive) ensureParents(p + '/x');
			dirs.add(p);
		},
		async rename(a, b) {
			if (files.has(a)) {
				files.set(b, files.get(a));
				files.delete(a);
			}
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
	};
}

async function createSubsystem(options = {}) {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, options);
	const stackBase = mem.heapAlloc(1 << 18, true);
	const stackTop = (stackBase + (1 << 18) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function call(dll, fn, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		return { eax: cpu.eax >>> 0, edx: cpu.edx >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	async function callThunk(thunk, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		await win32.dispatch(cpu, thunk);
		assert.equal(cpu.eip >>> 0, 0xdead_beef);
		return cpu.eax >>> 0;
	}
	// method `slot` of a COM object, `this` first
	const comCall = (obj, slot, args = []) => callThunk(mem.readU32(mem.readU32(obj) + slot * 4), [obj, ...args]);
	const strA = (s) => {
		const p = mem.heapAlloc(s.length + 1, true);
		mem.writeCString(p, s, s.length + 1);
		return p;
	};
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	// UNICODE_STRING over a fresh copy of s
	const us = (s) => {
		const p = mem.heapAlloc(8, true);
		mem.writeU16(p, s.length * 2);
		mem.writeU16(p + 2, (s.length + 1) * 2);
		mem.writeU32(p + 4, strW(s));
		return p;
	};
	// x86 machine code in guest memory, for guest callbacks
	const code = (bytes) => {
		const p = mem.heapAlloc(bytes.length + 16, true);
		mem.writeBytes(p, new Uint8Array(bytes));
		return p;
	};
	return { kernel, mem, cpu, win32, imports, call, callThunk, comCall, strA, strW, us, code };
}

const K = 'kernel32.dll';
const NT = 'ntdll.dll';
const SENTINEL = 0xfeed_f00d;

// a cooperative scheduler for HLE-only threads: runs thunks until the thread returns or yields
function installRunner(win32, cpu, mem) {
	win32.threads.setCooperativeRunner(async (thread) => {
		const saved = { regs: new Uint32Array(cpu.regs), eip: cpu.eip, eflags: cpu.eflags, fs: cpu.fsBase };
		if (thread.savedContext) {
			cpu.regs.set(thread.savedContext.regs);
			cpu.eip = thread.savedContext.eip;
			thread.savedContext = undefined;
		} else {
			cpu.esp = thread.stackBase;
			cpu.push32(thread.param);
			cpu.push32(SENTINEL);
			cpu.eip = thread.startAddr;
		}
		const prevIn = win32.inCooperativeThread;
		win32.inCooperativeThread = true;
		win32.yieldCooperativeThread = false;
		let result = 259;
		try {
			for (let guard = 0; guard < 10_000; guard++) {
				if (cpu.eip >>> 0 === SENTINEL) {
					result = cpu.eax >>> 0;
					break;
				}
				if (thread.terminated || win32.yieldCooperativeThread || !mem.isHleThunk(cpu.eip)) break;
				await win32.dispatch(cpu, cpu.eip);
			}
			if (result === 259 && !thread.terminated) thread.savedContext = { regs: new Uint32Array(cpu.regs), eip: cpu.eip, eflags: cpu.eflags, fsBase: cpu.fsBase };
		} finally {
			win32.inCooperativeThread = prevIn;
			win32.yieldCooperativeThread = false;
			cpu.regs.set(saved.regs);
			cpu.eip = saved.eip;
			cpu.eflags = saved.eflags;
		}
		return result;
	});
	return async () => {
		for (const t of win32.threads.getRunnableCooperativeThreads(win32.threads.getCurrentTid())) await win32.threads.runThreadCooperative(t);
	};
}

const tick = async (call) => (await call(K, 'GetTickCount', [])).eax;

test('kernel32: waitable timers signal at their due time on the guest clock', async () => {
	const { call, mem, strW } = await createSubsystem();
	const h = (await call(K, 'CreateWaitableTimerW', [0, 1, strW('t1')])).eax;
	assert.ok(h !== 0);
	assert.equal((await call(K, 'CreateWaitableTimerW', [0, 1, strW('t1')])).eax, h);
	assert.equal(mem.getLastError(), 183);
	const due = mem.heapAlloc(8, true);
	mem.writeU32(due, (-500_000 >>> 0)); // 50 ms relative
	mem.writeU32(due + 4, 0xffff_ffff);
	const before = await tick(call);
	const s = await call(K, 'SetWaitableTimer', [h, due, 0, 0, 0, 0]);
	assert.equal(s.popped, 24);
	assert.equal(s.eax, 1);
	assert.equal((await call(K, 'WaitForSingleObject', [h, 0])).eax, 0x102);
	assert.equal((await call(K, 'WaitForSingleObject', [h, 0xffff_ffff])).eax, 0, 'the wait lets the guest clock reach the due time');
	const moved = (await tick(call)) - before;
	assert.ok(moved >= 49, `clock moved ${moved}`);
	const info = mem.heapAlloc(8, true);
	assert.equal((await call(NT, 'NtQueryEvent', [h, 0, info, 8, 0])).eax, 0);
	assert.deepEqual([mem.readU32(info), mem.readU32(info + 4)], [0, 1], 'manual-reset timer stays signalled');

	// a synchronization timer with a period signals again after each period
	const p = (await call(K, 'CreateWaitableTimerA', [0, 0, 0])).eax;
	mem.writeU32(due, (-100_000 >>> 0));
	assert.equal((await call(K, 'SetWaitableTimer', [p, due, 20, 0, 0, 0])).eax, 1);
	for (let i = 0; i < 3; i++) assert.equal((await call(K, 'WaitForSingleObject', [p, 1000])).eax, 0, `period ${i}`);
	assert.equal((await call(K, 'CancelWaitableTimer', [p])).eax, 1);
	assert.equal((await call(K, 'WaitForSingleObject', [p, 1000])).eax, 0x102);
	assert.equal((await call(K, 'CancelWaitableTimer', [0x1234])).eax, 0);

	// NtWaitForSingleObject with a relative timeout
	mem.writeU32(due, (-100_000 >>> 0));
	await call(K, 'SetWaitableTimer', [p, due, 0, 0, 0, 0]);
	const to = mem.heapAlloc(8, true);
	mem.writeU32(to, 0);
	mem.writeU32(to + 4, 0);
	assert.equal((await call(NT, 'NtWaitForSingleObject', [p, 0, to])).eax, 0x102);
	assert.equal((await call(NT, 'NtWaitForSingleObject', [p, 0, 0])).eax, 0);
	assert.equal((await call(NT, 'NtWaitForSingleObject', [0x4321, 0, 0])).eax, 0xc000_0008);
});

test('kernel32: timer queue timers, registered waits and pool callbacks run on pool threads', async () => {
	const { call, mem, win32, cpu, imports } = await createSubsystem();
	const pump = installRunner(win32, cpu, mem);
	const fired = [];
	const ev = (await call(K, 'CreateEventW', [0, 0, 0, 0])).eax;
	def('vibetest.dll', 'TimerCb', 2, async (c) => {
		fired.push([c.arg(0), c.arg(1)]);
		await c.callHle(K, 'SetEvent', [ev]);
		c.ret(0);
	});
	const cb = imports.register('vibetest.dll', 'TimerCb').thunkAddr;
	const q = (await call(K, 'CreateTimerQueue', [])).eax;
	const ph = mem.heapAlloc(4, true);
	const r = await call(K, 'CreateTimerQueueTimer', [ph, q, cb, 0x55, 100, 0, 0]);
	assert.equal(r.popped, 28);
	assert.equal(r.eax, 1);
	await pump();
	assert.equal(fired.length, 0, 'not due yet');
	assert.equal((await call(K, 'WaitForSingleObject', [ev, 0xffff_ffff])).eax, 0);
	assert.deepEqual(fired, [[0x55, 1]]);

	// periodic, then deleted
	fired.length = 0;
	assert.equal((await call(K, 'CreateTimerQueueTimer', [ph, 0, cb, 7, 10, 10, 0])).eax, 1);
	const t2 = mem.readU32(ph);
	for (let i = 0; i < 3; i++) assert.equal((await call(K, 'WaitForSingleObject', [ev, 5000])).eax, 0);
	assert.ok(fired.length >= 3);
	assert.equal((await call(K, 'DeleteTimerQueueTimer', [0, t2, 0])).eax, 1);
	assert.equal((await call(K, 'DeleteTimerQueueTimer', [0, t2, 0])).eax, 0);
	assert.equal(mem.getLastError(), 87);
	assert.equal((await call(K, 'DeleteTimerQueueEx', [q, 0])).eax, 1);
	assert.equal((await call(K, 'DeleteTimerQueueEx', [q, 0])).eax, 0);
	assert.equal(mem.getLastError(), 6);

	// a registered wait fires when its object signals, then on its timeout
	const waits = [];
	def('vibetest.dll', 'WaitCb', 2, (c) => {
		waits.push([c.arg(0), c.arg(1)]);
		c.ret(0);
	});
	const obj = (await call(K, 'CreateEventW', [0, 0, 0, 0])).eax;
	assert.equal((await call(K, 'RegisterWaitForSingleObject', [ph, obj, imports.register('vibetest.dll', 'WaitCb').thunkAddr, 9, 50, 0])).eax, 1);
	const wh = mem.readU32(ph);
	await pump();
	assert.equal(waits.length, 0);
	await call(K, 'SetEvent', [obj]);
	await pump();
	assert.deepEqual(waits, [[9, 0]]);
	await call(K, 'Sleep', [60]);
	await pump();
	assert.deepEqual(waits[1], [9, 1], 'the timeout fires with TimerOrWaitFired TRUE');
	assert.equal((await call(K, 'UnregisterWait', [wh])).eax, 1);
	await call(K, 'SetEvent', [obj]);
	await pump();
	assert.equal(waits.length, 2);
	assert.equal((await call(K, 'UnregisterWaitEx', [wh, 0])).eax, 0);
	assert.equal((await call(K, 'RegisterWaitForSingleObject', [ph, 0x9999, imports.register('vibetest.dll', 'WaitCb').thunkAddr, 0, 0, 0])).eax, 0);

	const subs = [];
	def('vibetest.dll', 'SimpleCb', 2, (c) => {
		subs.push(c.arg(1));
		c.ret(0);
	});
	assert.equal((await call(K, 'TrySubmitThreadpoolCallback', [imports.register('vibetest.dll', 'SimpleCb').thunkAddr, 0x77, 0])).eax, 1);
	await pump();
	assert.deepEqual(subs, [0x77]);
});

test('kernel32: UnregisterWaitEx succeeds cleanly for already-completed WT_EXECUTEONLYONCE and WAIT_FAILED waits', async () => {
	const { call, mem, win32, cpu, imports } = await createSubsystem();
	const pump = installRunner(win32, cpu, mem);
	const fired = [];
	def('vibetest.dll', 'OnceWaitCb', 2, (c) => {
		fired.push([c.arg(0), c.arg(1)]);
		c.ret(0);
	});
	const ph = mem.heapAlloc(4, true);
	const obj = (await call(K, 'CreateEventW', [0, 0, 0, 0])).eax;
	const cb = imports.register('vibetest.dll', 'OnceWaitCb').thunkAddr;

	// WT_EXECUTEONLYONCE (0x8) fires and auto-completes before UnregisterWaitEx is called
	assert.equal((await call(K, 'RegisterWaitForSingleObject', [ph, obj, cb, 0x42, 0xffff_ffff, 0x8])).eax, 1);
	const onceHandle = mem.readU32(ph);
	await call(K, 'SetEvent', [obj]);
	await pump();
	assert.deepEqual(fired, [[0x42, 0]]);

	const completion = (await call(K, 'CreateEventW', [0, 1, 0, 0])).eax;
	mem.setLastError(0);
	assert.equal((await call(K, 'UnregisterWaitEx', [onceHandle, completion])).eax, 1, 'already-completed handle returns TRUE');
	assert.equal(mem.getLastError(), 0);
	assert.equal((await call(K, 'WaitForSingleObject', [completion, 0])).eax, 0, 'completion event is signaled');
	assert.equal((await call(K, 'UnregisterWaitEx', [onceHandle, 0])).eax, 0, 'second unregister returns FALSE');
	assert.equal(mem.getLastError(), 6, 'second unregister reports ERROR_INVALID_HANDLE');

	// WAIT_FAILED path when the waited handle is closed before UnregisterWaitEx
	const obj2 = (await call(K, 'CreateEventW', [0, 0, 0, 0])).eax;
	assert.equal((await call(K, 'RegisterWaitForSingleObject', [ph, obj2, cb, 0x99, 0xffff_ffff, 0])).eax, 1);
	const closedHandle = mem.readU32(ph);
	await call(K, 'CloseHandle', [obj2]);
	await pump();
	assert.equal((await call(K, 'UnregisterWaitEx', [closedHandle, 0xffff_ffff])).eax, 1);
	assert.equal((await call(K, 'UnregisterWaitEx', [0, 0])).eax, 0);
	assert.equal(mem.getLastError(), 6);
});

test('kernel32: thread context and termination', async () => {
	const { call, mem, win32 } = await createSubsystem();
	const tidp = mem.heapAlloc(4, true);
	const start = 0x0041_2340;
	const h = (await call(K, 'CreateThread', [0, 0, start, 0x99, 4, tidp])).eax;
	const ctx = mem.heapAlloc(0x2cc, true);
	mem.writeU32(ctx, 0x1_0007);
	const r = await call(K, 'GetThreadContext', [h, ctx]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax, 1);
	assert.equal(mem.readU32(ctx + 0xb8), start, 'Eip at the start routine');
	assert.equal(mem.readU32(ctx + 0xa4), 0x99, 'Ebx holds the parameter');
	assert.equal(mem.readU32(ctx + 0xbc), 0x1b);
	mem.writeU32(ctx + 0xb0, 0xabcd);
	mem.writeU32(ctx, 0x1_0002);
	assert.equal((await call(K, 'SetThreadContext', [h, ctx])).eax, 1);
	mem.writeU32(ctx + 0xb0, 0);
	mem.writeU32(ctx, 0x1_0003);
	await call(K, 'GetThreadContext', [h, ctx]);
	assert.equal(mem.readU32(ctx + 0xb0), 0xabcd);
	assert.equal(win32.threads.getThreadByHandle(h).savedContext.regs[0], 0xabcd, 'the thread starts from the new context');

	// the caller's own context: EIP is where it returns to
	mem.writeU32(ctx, 0x1_0001);
	await call(K, 'GetThreadContext', [0xffff_fffe, ctx]);
	assert.equal(mem.readU32(ctx + 0xb8), 0xdead_beef);

	assert.equal((await call(K, 'TerminateThread', [h, 42])).eax, 1);
	const code = mem.heapAlloc(4, true);
	await call(K, 'GetExitCodeThread', [h, code]);
	assert.equal(mem.readU32(code), 42);
	assert.equal((await call(K, 'WaitForSingleObject', [h, 0])).eax, 0, 'waiters are released');
	assert.equal((await call(K, 'TerminateThread', [0x5555, 1])).eax, 0);
	assert.equal(mem.getLastError(), 6);
});

// a PE32 with one .text section and no resources
function minimalPe() {
	const b = new Uint8Array(0x600);
	const dv = new DataView(b.buffer);
	dv.setUint16(0, 0x5a4d, true);
	dv.setUint32(0x3c, 0x40, true);
	dv.setUint32(0x40, 0x4550, true);
	dv.setUint16(0x44, 0x14c, true);
	dv.setUint16(0x46, 1, true);
	dv.setUint16(0x54, 0xe0, true);
	dv.setUint16(0x56, 0x102, true);
	const opt = 0x58;
	dv.setUint16(opt, 0x10b, true);
	dv.setUint32(opt + 28, 0x40_0000, true);
	dv.setUint32(opt + 32, 0x1000, true);
	dv.setUint32(opt + 36, 0x200, true);
	dv.setUint32(opt + 56, 0x2000, true);
	dv.setUint32(opt + 60, 0x400, true);
	dv.setUint32(opt + 92, 16, true);
	const sec = opt + 0xe0;
	b.set([0x2e, 0x74, 0x65, 0x78, 0x74], sec);
	dv.setUint32(sec + 8, 0x10, true);
	dv.setUint32(sec + 12, 0x1000, true);
	dv.setUint32(sec + 16, 0x200, true);
	dv.setUint32(sec + 20, 0x400, true);
	return b;
}

// maps a PE file the way the loader lays it out, at a 64 KB aligned base
function mapPe(mem, file) {
	const dv = new DataView(file.buffer, file.byteOffset);
	const pe = dv.getUint32(0x3c, true);
	const size = dv.getUint32(pe + 24 + 56, true);
	const base = mem.allocateImageBase(size);
	mem.writeBytes(base, file.subarray(0, dv.getUint32(pe + 24 + 60, true)));
	const n = dv.getUint16(pe + 6, true);
	const st = pe + 24 + dv.getUint16(pe + 20, true);
	for (let i = 0; i < n; i++) {
		const s = st + i * 40;
		const va = dv.getUint32(s + 12, true);
		const raw = dv.getUint32(s + 20, true);
		const len = Math.min(dv.getUint32(s + 16, true), file.length - raw);
		mem.writeBytes(base + va, file.subarray(raw, raw + len));
	}
	return base;
}

test('kernel32: UpdateResource writes a .rsrc that EnumResource* and LdrResSearchResource read', async () => {
	const { call, mem, kernel, imports, strW, strA } = await createSubsystem();
	const posix = kernel.objectManager.windowsToPosix('C:\\Temp\\app.exe');
	await kernel.fs.mkdir(kernel.objectManager.windowsToPosix('C:\\Temp'), { recursive: true });
	await kernel.fs.writeFileBytes(posix, minimalPe());
	const hu = (await call(K, 'BeginUpdateResourceW', [strW('C:\\Temp\\app.exe'), 0])).eax;
	assert.ok(hu !== 0);
	const hello = strA('hello');
	assert.equal((await call(K, 'UpdateResourceW', [hu, 10, 5, 0x409, hello, 5])).popped, 24);
	const three = mem.heapAlloc(4, true);
	mem.writeBytes(three, new Uint8Array([1, 2, 3]));
	assert.equal((await call(K, 'UpdateResourceA', [hu, strA('mytype'), strA('abc'), 0, three, 3])).eax, 1);
	assert.equal((await call(K, 'EndUpdateResourceW', [hu, 0])).eax, 1);
	assert.equal((await call(K, 'EndUpdateResourceW', [hu, 0])).eax, 0);
	assert.equal(mem.getLastError(), 6);

	const file = await kernel.fs.readFileBytes(posix);
	const base = mapPe(mem, file);
	const types = [];
	def('vibetest.dll', 'TypeCb', 3, (c) => {
		types.push(c.arg(1) >>> 16 ? c.mem.readWString(c.arg(1)) : c.arg(1));
		c.ret(1);
	});
	const r = await call(K, 'EnumResourceTypesW', [base, imports.register('vibetest.dll', 'TypeCb').thunkAddr, 0]);
	assert.equal(r.popped, 12);
	assert.equal(r.eax, 1);
	assert.deepEqual(types, ['MYTYPE', 10]);
	const names = [];
	def('vibetest.dll', 'NameCb', 4, (c) => {
		names.push(c.arg(2) >>> 16 ? c.mem.readCString(c.arg(2)) : c.arg(2));
		c.ret(1);
	});
	assert.equal((await call(K, 'EnumResourceNamesA', [base, strA('MyType'), imports.register('vibetest.dll', 'NameCb').thunkAddr, 0])).eax, 1);
	assert.deepEqual(names, ['ABC']);
	assert.equal((await call(K, 'EnumResourceNamesW', [base, 3, imports.register('vibetest.dll', 'NameCb').thunkAddr, 0])).eax, 0);
	assert.equal(mem.getLastError(), 1813);
	const langs = [];
	def('vibetest.dll', 'LangCb', 5, (c) => {
		langs.push(c.arg(3));
		c.ret(1);
	});
	assert.equal((await call(K, 'EnumResourceLanguagesW', [base, 10, strW('#5'), imports.register('vibetest.dll', 'LangCb').thunkAddr, 0])).eax, 1);
	assert.deepEqual(langs, [0x409]);

	const path = mem.heapAlloc(12, true);
	mem.writeU32(path, 10);
	mem.writeU32(path + 4, 5);
	const pRes = mem.heapAlloc(8, true);
	assert.equal((await call(NT, 'LdrResSearchResource', [base, path, 2, 0, pRes, pRes + 4, 0, 0])).eax, 0);
	assert.equal(new TextDecoder().decode(mem.readBytes(mem.readU32(pRes), mem.readU32(pRes + 4))), 'hello');
	const pEntry = mem.heapAlloc(4, true);
	const pDir = mem.heapAlloc(4, true);
	assert.equal((await call(NT, 'LdrFindResourceDirectory_U', [base, path, 1, pDir])).eax, 0);
	assert.ok(mem.readU32(pDir) > base);
	assert.equal((await call(NT, 'LdrFindResource_U', [base, path, 2, pEntry])).eax, 0);
	assert.equal((await call(NT, 'LdrAccessResource', [base, mem.readU32(pEntry), pRes, pRes + 4])).eax, 0);
	assert.equal(new TextDecoder().decode(mem.readBytes(mem.readU32(pRes), mem.readU32(pRes + 4))), 'hello');
	assert.equal((await call(NT, 'LdrFindResourceEx_U', [0, base, path, 2, pEntry])).eax, 0);
	assert.equal((await call(NT, 'LdrAccessResource', [base, 0, pRes, pRes + 4])).eax, 0xc000_000d);
	mem.writeU32(path + 4, 6);
	assert.equal((await call(NT, 'LdrResSearchResource', [base, path, 2, 0, pRes, pRes + 4, 0, 0])).eax, 0xc000_008b);
	assert.equal((await call(NT, 'LdrFindResource_U', [base, path, 2, pEntry])).eax, 0xc000_008b);

	const pb = mem.heapAlloc(4, true);
	assert.equal((await call(K, 'RtlPcToFileHeader', [base + 0x1004, pb])).eax, base);
	assert.equal(mem.readU32(pb), base);

	// keep the existing resources, drop one, and the file shrinks to the other
	const h2 = (await call(K, 'BeginUpdateResourceW', [strW('C:\\Temp\\app.exe'), 0])).eax;
	assert.equal((await call(K, 'UpdateResourceW', [h2, 10, 5, 0x409, 0, 0])).eax, 1);
	assert.equal((await call(K, 'EndUpdateResourceW', [h2, 0])).eax, 1);
	const base2 = mapPe(mem, await kernel.fs.readFileBytes(posix));
	types.length = 0;
	await call(K, 'EnumResourceTypesW', [base2, imports.register('vibetest.dll', 'TypeCb').thunkAddr, 0]);
	assert.deepEqual(types, ['MYTYPE']);
	assert.equal((await call(K, 'BeginUpdateResourceW', [strW('C:\\Temp\\none.exe'), 0])).eax, 0);
	assert.equal(mem.getLastError(), 2);
});

test('kernel32: backup streams, calendars, processors, languages', async () => {
	const { call, mem, kernel, strW } = await createSubsystem();
	await kernel.fs.mkdir(kernel.objectManager.windowsToPosix('C:\\Temp'), { recursive: true });
	await kernel.fs.writeFileBytes(kernel.objectManager.windowsToPosix('C:\\Temp\\b.bin'), new TextEncoder().encode('0123456789'));
	const h = (await call(K, 'CreateFileW', [strW('C:\\Temp\\b.bin'), 0x8000_0000, 1, 0, 3, 0, 0])).eax;
	const buf = mem.heapAlloc(64, true);
	const n = mem.heapAlloc(4, true);
	const ctx = mem.heapAlloc(4, true);
	const r = await call(K, 'BackupRead', [h, buf, 24, n, 0, 0, ctx]);
	assert.equal(r.popped, 28);
	assert.equal(mem.readU32(n), 24);
	assert.deepEqual([mem.readU32(buf), mem.readU32(buf + 8), mem.readU32(buf + 16)], [1, 10, 0], 'BACKUP_DATA, 10 bytes, no name');
	assert.equal(new TextDecoder().decode(mem.readBytes(buf + 20, 4)), '0123');
	const lo = mem.heapAlloc(8, true);
	assert.equal((await call(K, 'BackupSeek', [h, 2, 0, lo, lo + 4, ctx])).eax, 1);
	assert.equal((await call(K, 'BackupRead', [h, buf, 64, n, 0, 0, ctx])).eax, 1);
	assert.equal(new TextDecoder().decode(mem.readBytes(buf, mem.readU32(n))), '6789');
	assert.equal((await call(K, 'BackupSeek', [h, 5, 0, lo, lo + 4, ctx])).eax, 0, 'past the stream end');
	assert.equal((await call(K, 'BackupRead', [h, buf, 64, n, 0, 0, ctx])).eax, 1);
	assert.equal(mem.readU32(n), 0);
	assert.equal(mem.readU32(ctx), 0, 'the context is released at the end');

	// 2024-05-01 is Reiwa 6 in the Japanese calendar
	const st = mem.heapAlloc(16, true);
	[2024, 5, 3, 1, 10, 20, 30, 400].forEach((v, i) => mem.writeU16(st + i * 2, v));
	const cal = mem.heapAlloc(40, true);
	assert.equal((await call(K, 'ConvertSystemTimeToCalDateTime', [st, 3, cal])).eax, 1);
	assert.deepEqual([1, 2, 3, 4].map((i) => mem.readU32(cal + i * 4)), [5, 6, 5, 1]);
	const back = mem.heapAlloc(16, true);
	assert.equal((await call(K, 'ConvertCalDateTimeToSystemTime', [cal, back])).eax, 1);
	assert.deepEqual([0, 1, 2, 3, 7].map((i) => mem.readU16(back + i * 2)), [2024, 5, 3, 1, 400]);
	const out = mem.heapAlloc(200, true);
	mem.writeU32(cal + 20, 0);
	assert.equal((await call(K, 'UpdateCalendarDayOfWeek', [cal])).eax, 1);
	assert.equal(mem.readU32(cal + 20), 3, 'Wednesday');
	assert.equal((await call(K, 'GetCalendarDateFormat', [0, 0, cal, strW("gg yy'年'M'月'd'日'"), out, 100])).eax > 0, true);
	assert.equal(mem.readWString(out), 'Reiwa 06年5月1日');
	assert.equal((await call(K, 'ConvertSystemTimeToCalDateTime', [st, 6, cal])).eax, 0, 'Hijri is not converted');

	const len = mem.heapAlloc(4, true);
	mem.writeU32(len, 0);
	assert.equal((await call(K, 'GetLogicalProcessorInformationEx', [0xffff, 0, len])).eax, 0);
	assert.equal(mem.getLastError(), 122);
	const info = mem.heapAlloc(mem.readU32(len), true);
	assert.equal((await call(K, 'GetLogicalProcessorInformationEx', [0, info, len])).eax, 1);
	assert.deepEqual([mem.readU32(info), mem.readU32(info + 4)], [0, 44], 'RelationProcessorCore records');

	const langs = mem.heapAlloc(32, true);
	mem.writeWString(langs, 'en-US', 6);
	mem.writeU16(langs + 12, 0);
	const fb = mem.heapAlloc(64, true);
	const cch = mem.heapAlloc(4, true);
	mem.writeU32(cch, 32);
	const attrs = mem.heapAlloc(4, true);
	assert.equal((await call(K, 'GetUILanguageInfo', [8, langs, fb, cch, attrs])).eax, 1);
	assert.equal(mem.readU32(attrs), 0x61);
	mem.writeWString(langs, 'de-DE', 6);
	mem.writeU32(cch, 32);
	assert.equal((await call(NT, 'RtlGetUILanguageInfo', [8, langs, fb, cch, attrs])).eax, 0);
	assert.equal(mem.readWString(fb), 'en-US');
	assert.equal(mem.readU32(attrs), 0);
});

test('kernel32: DOS devices, delay-load stubs, console reads, spin counts', async () => {
	const { call, mem, kernel, strW, strA, callThunk } = await createSubsystem();
	await kernel.fs.mkdir(kernel.objectManager.windowsToPosix('C:\\Temp\\sub'), { recursive: true });
	await kernel.fs.writeFileBytes(kernel.objectManager.windowsToPosix('C:\\Temp\\sub\\f.txt'), new Uint8Array([1]));
	assert.equal((await call(K, 'DefineDosDeviceW', [0, strW('X:'), strW('C:\\Temp\\sub')])).eax, 1);
	assert.notEqual((await call(K, 'GetFileAttributesW', [strW('X:\\f.txt')])).eax, 0xffff_ffff);
	assert.equal((await call(K, 'DefineDosDeviceW', [2, strW('X:'), 0])).eax, 1);
	assert.equal((await call(K, 'DefineDosDeviceW', [2, strW('X:'), 0])).eax, 0);

	const stub = (await call(K, 'DelayLoadFailureHook', [strA('shell32.dll'), strA('ShellExecuteW')])).eax;
	assert.ok(stub !== 0);
	mem.setLastError(0);
	await callThunk(stub, [0, 0, 0, 0, 0, 1]);
	assert.equal(mem.getLastError(), 127);

	const out = (await call(K, 'GetStdHandle', [0xffff_fff5])).eax;
	const n = mem.heapAlloc(4, true);
	await call(K, 'WriteConsoleOutputCharacterW', [out, strW('HELLO'), 5, 0x0003_0002, n]);
	const chars = mem.heapAlloc(16, true);
	assert.equal((await call(K, 'ReadConsoleOutputCharacterA', [out, chars, 5, 0x0003_0002, n])).eax, 1);
	assert.equal(mem.readCString(chars).slice(0, 5), 'HELLO');
	const ci = mem.heapAlloc(64, true);
	const rect = mem.heapAlloc(8, true);
	[2, 3, 6, 3].forEach((v, i) => mem.writeU16(rect + i * 2, v));
	assert.equal((await call(K, 'ReadConsoleOutputW', [out, ci, 0x0001_0005, 0, rect])).eax, 1);
	assert.equal(String.fromCharCode(...[0, 1, 2, 3, 4].map((i) => mem.readU16(ci + i * 4))), 'HELLO');
	assert.equal((await call(K, 'ReadConsoleOutputAttribute', [out, chars, 2, 0x0003_0002, n])).eax, 1);
	assert.equal(mem.readU32(n), 2);
	assert.equal((await call(K, 'ReadConsoleOutputW', [0x1234, ci, 0x0001_0005, 0, rect])).eax, 0);

	const cs = mem.heapAlloc(24, true);
	mem.writeU32(cs + 20, 4000);
	assert.equal((await call(K, 'SetCriticalSectionSpinCount', [cs, 100])).eax, 4000);
});

test('ntdll: attributes, events, signing levels', async () => {
	const { call, mem, kernel, us, strW } = await createSubsystem();
	await kernel.fs.mkdir(kernel.objectManager.windowsToPosix('C:\\Temp'), { recursive: true });
	await kernel.fs.writeFileBytes(kernel.objectManager.windowsToPosix('C:\\Temp\\a.txt'), new Uint8Array([1]));
	const oa = mem.heapAlloc(24, true);
	mem.writeU32(oa, 24);
	mem.writeU32(oa + 8, us('\\??\\C:\\Temp\\a.txt'));
	const fbi = mem.heapAlloc(40, true);
	assert.equal((await call(NT, 'NtQueryAttributesFile', [oa, fbi])).eax, 0);
	assert.equal(mem.readU32(fbi + 32) & 0x10, 0);
	mem.writeU32(oa + 8, us('\\??\\C:\\Temp\\nope.txt'));
	assert.equal((await call(NT, 'NtQueryAttributesFile', [oa, fbi])).eax, 0xc000_0034);

	const ev = (await call(K, 'CreateEventW', [0, 0, 1, 0])).eax;
	const info = mem.heapAlloc(8, true);
	const ret = mem.heapAlloc(4, true);
	assert.equal((await call(NT, 'NtQueryEvent', [ev, 0, info, 8, ret])).eax, 0);
	assert.deepEqual([mem.readU32(info), mem.readU32(info + 4), mem.readU32(ret)], [1, 1, 8]);
	assert.equal((await call(NT, 'NtQueryEvent', [ev, 0, info, 4, ret])).eax, 0xc000_0004);
	assert.equal((await call(NT, 'NtWaitForSingleObject', [ev, 0, 0])).eax, 0);
	assert.equal((await call(NT, 'NtQueryEvent', [ev, 0, info, 8, 0])).eax, 0);
	assert.equal(mem.readU32(info + 4), 0, 'the auto-reset event was consumed');

	const f = (await call(K, 'CreateFileW', [strW('C:\\Temp\\a.txt'), 0x8000_0000, 1, 0, 3, 0, 0])).eax;
	const lvl = mem.heapAlloc(4, true);
	assert.equal((await call(NT, 'NtGetCachedSigningLevel', [f, 0, lvl, 0, 0, 0])).eax, 0xc000_0225);
	assert.equal((await call(NT, 'NtSetCachedSigningLevel', [0, 8, 0, 0, f])).eax, 0);
	assert.equal((await call(NT, 'NtGetCachedSigningLevel', [f, 0, lvl, 0, 0, 0])).eax, 0);
	assert.equal(mem.readU8(lvl), 8);
	assert.equal((await call(NT, 'NtCompareSigningLevels', [8, 4])).eax, 0);
	assert.equal((await call(NT, 'NtCompareSigningLevels', [4, 8])).eax, 0xc000_0428);
});
