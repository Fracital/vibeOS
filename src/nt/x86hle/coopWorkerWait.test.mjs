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
const { X86HleKernel } = await import('./runner.ts');

const INFINITE = 0xffff_ffff;
const WAIT_OBJECT_0 = 0x0000_0000;
const WAIT_TIMEOUT = 0x0000_0102;

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user', '/etc']);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(path) {
			const b = files.get(path);
			if (!b) throw enoent(path);
			return dec.decode(b);
		},
		async writeFile(path, data) {
			files.set(path, enc.encode(data));
		},
		async readFileBytes(path) {
			const b = files.get(path);
			if (!b) throw enoent(path);
			return new Uint8Array(b);
		},
		async writeFileBytes(path, data) {
			files.set(path, new Uint8Array(data));
		},
		async readdir(path) {
			if (!dirs.has(path)) throw enoent(path);
			return [];
		},
		async mkdir(path) {
			dirs.add(path);
		},
		async stat(path) {
			if (dirs.has(path)) return { size: 0, isDirectory: true, isFile: false, mtime: Date.now() };
			const b = files.get(path);
			if (b) return { size: b.byteLength, isDirectory: false, isFile: true, mtime: Date.now() };
			throw enoent(path);
		},
		async exists(path) {
			return files.has(path) || dirs.has(path);
		},
		async unlink(path) {
			files.delete(path);
		},
	};
}

function buildMinimalPe32(codeBytes) {
	const rawSize = Math.max(0x200, Math.ceil(codeBytes.length / 0x200) * 0x200);
	const buf = new Uint8Array(0x200 + rawSize);
	const dv = new DataView(buf.buffer);
	buf[0] = 0x4d;
	buf[1] = 0x5a;
	dv.setUint32(0x3c, 0x80, true);
	buf[0x80] = 0x50;
	buf[0x81] = 0x45;
	dv.setUint16(0x84, 0x014c, true);
	dv.setUint16(0x86, 1, true);
	dv.setUint16(0x94, 0xe0, true);
	dv.setUint16(0x96, 0x0102, true);
	dv.setUint16(0x98, 0x010b, true);
	dv.setUint32(0xa8, 0x1000, true);
	dv.setUint32(0xac, 0x1000, true);
	dv.setUint32(0xb4, 0x0040_0000, true);
	dv.setUint32(0xb8, 0x1000, true);
	dv.setUint32(0xbc, 0x200, true);
	dv.setUint16(0xc0, 6, true);
	dv.setUint16(0xc8, 6, true);
	dv.setUint32(0xd0, 0x2000, true);
	dv.setUint32(0xd4, 0x200, true);
	dv.setUint16(0xdc, 2, true);
	dv.setUint32(0xe0, 0x0010_0000, true);
	dv.setUint32(0xe4, 0x0001_0000, true);
	dv.setUint32(0xe8, 0x0010_0000, true);
	dv.setUint32(0xec, 0x0001_0000, true);
	dv.setUint32(0xf4, 16, true);
	for (let i = 0; i < 5; i++) buf[0x178 + i] = '.text'.charCodeAt(i);
	dv.setUint32(0x180, Math.max(codeBytes.length, 0x100), true);
	dv.setUint32(0x184, 0x1000, true);
	dv.setUint32(0x188, rawSize, true);
	dv.setUint32(0x18c, 0x200, true);
	dv.setUint32(0x19c, 0x6000_0020, true);
	buf.set(codeBytes, 0x200);
	return buf;
}

async function createKernelWithIdleMain() {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\coop-worker-wait.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	const waitMsgThunk = kernel.imports.register('user32.dll', 'WaitMessage').thunkAddr >>> 0;
	const b = [
		0xb8,
		waitMsgThunk & 0xff,
		(waitMsgThunk >>> 8) & 0xff,
		(waitMsgThunk >>> 16) & 0xff,
		(waitMsgThunk >>> 24) & 0xff,
		0xff,
		0xd0,
		0xeb,
		0xf7,
	];
	kernel.loadPe(buildMinimalPe32(new Uint8Array(b)));
	kernel.win32.interactiveMode = true;
	return kernel;
}

test('Test 1: cooperative worker parked with INFINITE stays parked across 500 ms and unrelated SetEvent without timer release', async () => {
	const kernel = await createKernelWithIdleMain();
	const hNever = kernel.threads.createEvent(true, false, null);
	const hOther = kernel.threads.createEvent(true, false, null);

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	kernel.mem.writeU8(codeArea, 0xc2);
	kernel.mem.writeU8(codeArea + 1, 0x04);
	kernel.mem.writeU8(codeArea + 2, 0x00);

	const worker = kernel.threads.createThread(codeArea, 0, 0, false);
	const t0 = performance.now();
	kernel.threads.markCooperativeWaitBlocked(worker.tid, INFINITE, t0, hNever);

	// Even 500 ms (or 120 s) later, the INFINITE-parked worker must NOT be runnable,
	// while getNextCooperativeWakeDelayMs stays finite (60_000 ms) so callers checking
	// Number.isFinite(...) still know a live cooperative thread exists.
	assert.equal(kernel.threads.getRunnableCooperativeThreads(kernel.threads.mainTid, t0 + 500).length, 0);
	assert.equal(kernel.threads.getRunnableCooperativeThreads(kernel.threads.mainTid, t0 + 120_000).length, 0);
	const wakeDelay = kernel.threads.getNextCooperativeWakeDelayMs(kernel.threads.mainTid, null, t0 + 500);
	assert.equal(wakeDelay, 60_000);
	assert.equal(Number.isFinite(wakeDelay), true);
	assert.equal(kernel.threads.hasCooperativeWaiterForHandle(hNever, kernel.threads.mainTid, t0 + 500), true);

	// Signaling an unrelated handle must NOT wake the worker parked on hNever.
	assert.equal(kernel.threads.setEvent(hOther), true);
	assert.equal(kernel.threads.getRunnableCooperativeThreads(kernel.threads.mainTid, t0 + 500).length, 0);
	assert.equal(kernel.threads.getThreadByTid(worker.tid)?.waitBlockedHandle, hNever);

	console.log('[coop-worker-wait-1] infiniteWaitHeld500ms=true unrelatedSignalIgnored=true insns=0');
	kernel.dispose();
});

test('Test 2: cooperative worker waiting with finite dwMilliseconds is released at its own deadline with WAIT_TIMEOUT', async () => {
	const kernel = await createKernelWithIdleMain();
	const waitSingleExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr >>> 0;
	const hEv = kernel.threads.createEvent(true, false, null);

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	const dataArea = kernel.mem.heapAlloc(0x40, true);
	const outRet = dataArea + 0x00;
	const pushU32 = (a, v) => a.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);

	// Worker: eax = WaitForSingleObjectEx(hEv, 140, FALSE); [outRet] = eax; eax = 0x55; ret 4
	const wb = [];
	wb.push(0x6a, 0x00);
	wb.push(0x68); pushU32(wb, 140);
	wb.push(0x68); pushU32(wb, hEv >>> 0);
	wb.push(0xb8); pushU32(wb, waitSingleExThunk);
	wb.push(0xff, 0xd0);
	wb.push(0xa3); pushU32(wb, outRet);
	wb.push(0xb8); pushU32(wb, 0x55);
	wb.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < wb.length; i++) kernel.mem.writeU8(codeArea + i, wb[i]);

	const worker = kernel.threads.createThread(codeArea, 0, 0, false);
	const insnsStart = kernel.cpu.instructionCount;

	// Frame 1: worker enters finite 140 ms wait and parks.
	await kernel.runFrame(50_000, 50);
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 259, 'still waiting before 140 ms deadline');

	// Verify markCooperativeWaitBlocked respects finite > 100 ms delay without clamping to 100 ms.
	const now = performance.now();
	kernel.threads.markCooperativeWaitBlocked(worker.tid, 140, now, hEv);
	assert.equal(kernel.threads.getRunnableCooperativeThreads(kernel.threads.mainTid, now + 110).length, 0);
	assert.equal(kernel.threads.getRunnableCooperativeThreads(kernel.threads.mainTid, now + 145).length, 1);

	// Wait past the 140 ms deadline and run a frame: worker must wake with WAIT_TIMEOUT (0x102).
	await new Promise((r) => setTimeout(r, 155));
	await kernel.runFrame(50_000, 50);
	const insnsSpent = kernel.cpu.instructionCount - insnsStart;

	assert.equal(kernel.mem.readU32(outRet), WAIT_TIMEOUT, 'finite wait must return WAIT_TIMEOUT at its own deadline');
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 0x55);
	console.log(`[coop-worker-wait-2] ret=0x${kernel.mem.readU32(outRet).toString(16)} insnsSpent=${insnsSpent}`);
	kernel.dispose();
});

test('Test 3 & 4: cooperative worker waiting with INFINITE wakes with WAIT_OBJECT_0 on SetEvent and does not reset the event', async () => {
	const diagLines = [];
	const kernel = await createKernelWithIdleMain();
	kernel.threads.setDiagnosticSink((line) => diagLines.push(line));
	const waitSingleExThunk = kernel.imports.register('kernel32.dll', 'WaitForSingleObjectEx').thunkAddr >>> 0;
	const hEv = kernel.threads.createEvent(true, false, null);

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	const dataArea = kernel.mem.heapAlloc(0x40, true);
	const outRet = dataArea + 0x00;
	const pushU32 = (a, v) => a.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);

	// Worker: eax = WaitForSingleObjectEx(hEv, INFINITE, FALSE); [outRet] = eax; eax = 0x66; ret 4
	const wb = [];
	wb.push(0x6a, 0x00);
	wb.push(0x68); pushU32(wb, INFINITE);
	wb.push(0x68); pushU32(wb, hEv >>> 0);
	wb.push(0xb8); pushU32(wb, waitSingleExThunk);
	wb.push(0xff, 0xd0);
	wb.push(0xa3); pushU32(wb, outRet);
	wb.push(0xb8); pushU32(wb, 0x66);
	wb.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < wb.length; i++) kernel.mem.writeU8(codeArea + i, wb[i]);

	const worker = kernel.threads.createThread(codeArea, 0, 0, false);

	// Frame 1: worker parks on hEv with INFINITE.
	await kernel.runFrame(50_000, 50);
	const insnsAfterPark = kernel.cpu.instructionCount;
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 259);

	// Signal hEv: worker wakes on next frame, receives WAIT_OBJECT_0 (0), and must NOT call ResetEvent.
	assert.equal(kernel.threads.setEvent(hEv), true);
	await kernel.runFrame(50_000, 50);
	const insnsDuringWake = kernel.cpu.instructionCount - insnsAfterPark;

	assert.equal(kernel.mem.readU32(outRet), WAIT_OBJECT_0, 'signaled INFINITE worker must receive WAIT_OBJECT_0');
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 0x66);
	assert.equal(
		await kernel.threads.waitForSingleObject(hEv, 0, kernel.threads.mainTid),
		WAIT_OBJECT_0,
		'manual-reset event must remain signaled (no ResetEvent called)',
	);
	assert.equal(
		diagLines.some((l) => l.includes('[win32-event] ResetEvent')),
		false,
		'no ResetEvent must fire on signal wake',
	);
	console.log(`[coop-worker-wait-3-4] ret=${kernel.mem.readU32(outRet)} insnsDuringWake=${insnsDuringWake}`);
	kernel.dispose();
});
