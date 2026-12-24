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

test('Event loop slice budget: hot main thread keeps setTimeout latency bounded while guest advances', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\hotloop.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});

	// Main thread hot loop: inc eax; jmp $-3 (40 EB FD)
	kernel.loadPe(buildMinimalPe32(new Uint8Array([0x40, 0xeb, 0xfd])));

	const lags = [];
	let lastT = performance.now();
	const timer = setInterval(() => {
		const now = performance.now();
		lags.push(now - lastT - 5);
		lastT = now;
	}, 5);

	const loop = kernel.stepLoop({
		maxInstructionsPerFrame: 200_000,
		maxWallMs: 12,
		frameIntervalMs: 16,
	});
	await new Promise((r) => setTimeout(r, 400));
	loop.stop();
	clearInterval(timer);

	const maxLagMs = Math.max(...lags);
	const sorted = [...lags].sort((a, b) => a - b);
	const p95LagMs = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
	const insns = kernel.cpu.instructionCount;

	assert.ok(lags.length >= 15, `expected event loop timer to fire repeatedly (got ${lags.length} samples)`);
	assert.ok(maxLagMs < 80, `event loop max lag must stay bounded (< 80 ms), got ${maxLagMs.toFixed(1)} ms`);
	assert.ok(insns > 100_000, `guest instructions must keep advancing (got ${insns})`);
	console.log(
		`[slice-budget] samples=${lags.length} maxLagMs=${maxLagMs.toFixed(1)} p95LagMs=${p95LagMs.toFixed(1)} insns=${insns}`,
	);
	kernel.dispose();
});

test('Event loop slice budget: long runFrame with large maxWallMs yields macrotasks so setTimeout fires mid-frame', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\longframe.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	kernel.loadPe(buildMinimalPe32(new Uint8Array([0x40, 0xeb, 0xfd])));

	let timerFiredAtMs = -1;
	const startMs = performance.now();
	setTimeout(() => {
		timerFiredAtMs = performance.now() - startMs;
	}, 10);

	// Large maxWallMs (150ms) exercises the effectiveMaxInsns boot/headless path.
	const frame = await kernel.runFrame(2_000_000, 150);
	assert.ok(frame.steps > 100_000, `guest must advance during long frame (steps=${frame.steps})`);
	assert.ok(
		timerFiredAtMs >= 0 && timerFiredAtMs < 80,
		`setTimeout(10ms) must fire mid-frame instead of waiting 150ms (fired at ${timerFiredAtMs.toFixed(1)} ms)`,
	);
	console.log(`[long-frame-yield] steps=${frame.steps} timerFiredAtMs=${timerFiredAtMs.toFixed(1)}`);
	kernel.dispose();
});

test('Reentrancy guard & resume equivalence: nested runFrame during yield does not interleave and eip/esp/eflags + memory stay consistent', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\resume-equiv.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
		enableMacrotaskYield: true,
	});

	// Guest writes sequential 32-bit values 1..N into a ring buffer in guest RAM:
	//   mov edi, bufBase
	//   xor eax, eax
	// loop:
	//   inc eax
	//   mov [edi], eax
	//   add edi, 4
	//   and edi, ~0xfff  (keep inside 4 KiB buffer by resetting edi on wrap)
	// Simpler deterministic loop:
	//   inc eax                 (40)
	//   mov dword ptr [ptr], eax (A3 imm32)
	//   jmp $-6                 (EB F8)
	const dataArea = kernel.mem.heapAlloc(0x40, true);
	const outPtr = dataArea >>> 0;
	const code = [
		0x40, // inc eax
		0xa3,
		outPtr & 0xff,
		(outPtr >>> 8) & 0xff,
		(outPtr >>> 16) & 0xff,
		(outPtr >>> 24) & 0xff,
		0xeb,
		0xf8, // jmp -8
	];
	kernel.loadPe(buildMinimalPe32(new Uint8Array(code)));
	const initialEsp = kernel.cpu.esp >>> 0;

	let nestedStepsObserved = -1;
	let midYieldEip = -1;
	let midYieldEsp = -1;
	let midYieldEflags = -1;
	let timerRan = false;
	setTimeout(() => {
		timerRan = true;
		midYieldEip = kernel.cpu.eip >>> 0;
		midYieldEsp = kernel.cpu.esp >>> 0;
		midYieldEflags = kernel.cpu.eflags >>> 0;
		// Attempt a reentrant direct runFrameInternal while outer runFrame is suspended at yieldMacrotask:
		// the module-level activeGuestKernels guard must return 0 steps immediately without touching cpu.
		void kernel.runFrameInternal(10_000, 10).then((res) => {
			nestedStepsObserved = res.steps;
		});
	}, 15);

	const frame = await kernel.runFrame(2_000_000, 100);
	await new Promise((r) => setTimeout(r, 10));

	assert.equal(timerRan, true, 'timer must fire during mid-frame macrotask yield');
	assert.equal(nestedStepsObserved, 0, 'reentrant runFrameInternal must execute 0 guest instructions');
	assert.equal(midYieldEsp, initialEsp, 'ESP must stay intact across yield');
	assert.equal(kernel.cpu.esp >>> 0, initialEsp, 'ESP must stay intact after resume');
	assert.ok(midYieldEip >= 0x0040_1000 && midYieldEip <= 0x0040_1008, `mid-yield EIP valid: 0x${midYieldEip.toString(16)}`);
	assert.ok(midYieldEflags !== -1);
	const writtenVal = kernel.mem.readU32(outPtr);
	assert.ok(writtenVal > 10_000, `sequential guest memory writes must advance cleanly (got ${writtenVal})`);
	assert.ok(frame.steps > 100_000);

	// Verify A/B switch (enableMacrotaskYield: false) disables mid-frame macrotask yields.
	kernel.macrotaskYieldEnabled = false;
	let abTimerFiredAt = -1;
	const abStart = performance.now();
	setTimeout(() => {
		abTimerFiredAt = performance.now() - abStart;
	}, 10);
	const abFrame = await kernel.runFrame(2_000_000, 60);
	await new Promise((r) => setTimeout(r, 15));
	assert.ok(abFrame.steps > 100_000);
	assert.ok(abTimerFiredAt >= 45, `with enableMacrotaskYield=false, 10ms timer waits until 60ms frame ends (got ${abTimerFiredAt.toFixed(1)} ms)`);
	console.log(
		`[resume-equiv] nestedSteps=${nestedStepsObserved} midEip=0x${midYieldEip.toString(16)} writtenVal=${writtenVal} abTimerMs=${abTimerFiredAt.toFixed(1)}`,
	);
	kernel.dispose();
});

test('Default cooperative preemption uses pre-Commit-T 2M guard without 6 ms wall-clock preemption', async () => {
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\coop-default.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
	});
	kernel.loadPe(buildMinimalPe32(new Uint8Array([0xf4]))); // hlt

	// Cooperative worker runs a 300,000-iteration countdown loop (600,000+ insns, > 200k and > 6 ms
	// in interpreter) and exits with 0x99 in a SINGLE slice without being preempted.
	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	const dataArea = kernel.mem.heapAlloc(0x40, true);
	const donePtr = dataArea >>> 0;
	const pushU32 = (a, v) => a.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
	const wb = [];
	wb.push(0xb9); pushU32(wb, 300_000); // mov ecx, 300000
	wb.push(0x49); // dec ecx
	wb.push(0x75, 0xfd); // jnz -3
	wb.push(0xc7, 0x05); pushU32(wb, donePtr); pushU32(wb, 0x1122_3344);
	wb.push(0xb8); pushU32(wb, 0x99);
	wb.push(0xc2, 0x04, 0x00);
	for (let i = 0; i < wb.length; i++) kernel.mem.writeU8(codeArea + i, wb[i]);

	const worker = kernel.threads.createThread(codeArea, 0, 0, false);
	await kernel.runFrame(50_000, 12);

	assert.equal(kernel.mem.readU32(donePtr), 0x1122_3344, 'worker must complete 600k-insn loop in one slice under 2M default guard');
	assert.equal(kernel.threads.getExitCodeThread(worker.handle).exitCode, 0x99);
	kernel.dispose();
});

test('Resume validation guard allows loaded PE module EIP (even in PAGE_READWRITE virtualBlock) and refuses heap, unmapped EIP, or out-of-range ESP', async () => {
	const stderrLines = [];
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\resume-guard.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
		callbacks: {
			onStderr: (line) => stderrLines.push(line),
		},
	});
	kernel.loadPe(buildMinimalPe32(new Uint8Array([0xf4])));

	// Allocate a non-executable PAGE_READWRITE (0x04) virtual block to simulate heap corruption.
	const rwBlock = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x04);
	// Allocate a second PAGE_READWRITE (0x04) virtual block registered as a loaded PE module
	// image range (mirroring RobloxStudioBeta.exe at 0x2b4a00f where virtualBlock protect=0x4).
	const modBase = kernel.mem.virtualAlloc(0, 0x4000, 0x3000, 0x04);
	const modCode = (modBase + 0x100) >>> 0;
	// mov eax, 0x1337; ret 4
	kernel.mem.writeU8(modCode + 0, 0xb8);
	kernel.mem.writeU32(modCode + 1, 0x1337);
	kernel.mem.writeU8(modCode + 5, 0xc2);
	kernel.mem.writeU8(modCode + 6, 0x04);
	kernel.mem.writeU8(modCode + 7, 0x00);
	kernel.moduleLoader.modulesByHandle.set(modBase, {
		name: 'robloxstudiobeta.exe',
		loadBase: modBase,
		sizeOfImage: 0x4000,
		entryPoint: modCode,
		isDll: false,
	});

	const codeArea = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	kernel.mem.writeU8(codeArea, 0xc2);
	kernel.mem.writeU8(codeArea + 1, 0x04);
	kernel.mem.writeU8(codeArea + 2, 0x00);

	const WNDPROC_RETURN_SENTINEL = 0xf0ff_fffc;

	// Case 0: valid EIP inside a loaded PE module image range (even with virtualBlock protect=0x04)
	// and valid ESP inside [stackLimit, stackBase] must be allowed to resume and execute.
	const w0 = kernel.threads.createThread(modCode, 0, 0, false);
	const t0 = kernel.threads.getThreadByTid(w0.tid);
	const esp0 = (t0.stackBase - 8) >>> 0;
	kernel.mem.writeU32(esp0, WNDPROC_RETURN_SENTINEL);
	kernel.mem.writeU32((esp0 + 4) >>> 0, 0);
	t0.contextInitialized = true;
	t0.savedContext = {
		regs: new Uint32Array([0, 0, 0, 0, esp0, 0, 0, 0]),
		eip: modCode,
		eflags: 0x202,
		fsBase: t0.tebAddr,
		xmmU32: new Uint32Array(32),
		mxcsr: 0x1f80,
		mmU32: new Uint32Array(16),
		st: new Float64Array(8),
		fpuTop: 0,
		fpuStatusWord: 0,
		fpuControlWord: 0x037f,
		fpuTagWord: 0xffff,
	};
	const insnsBefore0 = kernel.cpu.instructionCount;
	const ret0 = await kernel.threads.runThreadCooperative(t0);
	assert.equal(ret0, 0x1337, 'loaded PE module EIP must resume and return 0x1337');
	assert.equal(t0.terminated, true);
	assert.ok(kernel.cpu.instructionCount > insnsBefore0, 'must execute guest instructions in loaded PE module');

	// Case 1: non-executable EIP in PAGE_READWRITE heap block (outside any loaded module).
	const w1 = kernel.threads.createThread(codeArea, 0, 0, false);
	const t1 = kernel.threads.getThreadByTid(w1.tid);
	t1.contextInitialized = true;
	t1.savedContext = {
		regs: new Uint32Array([0, 0, 0, 0, t1.stackBase, 0, 0, 0]),
		eip: (rwBlock + 0x120) >>> 0,
		eflags: 0x202,
		fsBase: t1.tebAddr,
		xmmU32: new Uint32Array(32),
		mxcsr: 0x1f80,
		mmU32: new Uint32Array(16),
		st: new Float64Array(8),
		fpuTop: 0,
		fpuStatusWord: 0,
		fpuControlWord: 0x037f,
		fpuTagWord: 0xffff,
	};
	const insnsBefore1 = kernel.cpu.instructionCount;
	const ret1 = await kernel.threads.runThreadCooperative(t1);
	assert.equal(ret1, 0xc000_0005, 'non-executable heap EIP must terminate with STATUS_ACCESS_VIOLATION');
	assert.equal(t1.terminated, true);
	assert.equal(kernel.cpu.instructionCount, insnsBefore1, 'must execute 0 guest instructions');

	// Case 2: unmapped wild EIP (0x56346a0b).
	const w2 = kernel.threads.createThread(codeArea, 0, 0, false);
	const t2 = kernel.threads.getThreadByTid(w2.tid);
	t2.contextInitialized = true;
	t2.savedContext = {
		...t1.savedContext,
		regs: new Uint32Array([0, 0, 0, 0, t2.stackBase, 0, 0, 0]),
		eip: 0x5634_6a0b,
		fsBase: t2.tebAddr,
	};
	const ret2 = await kernel.threads.runThreadCooperative(t2);
	assert.equal(ret2, 0xc000_0005, 'unmapped wild EIP must terminate with STATUS_ACCESS_VIOLATION');
	assert.equal(t2.terminated, true);

	// Case 3: out-of-range ESP.
	const w3 = kernel.threads.createThread(codeArea, 0, 0, false);
	const t3 = kernel.threads.getThreadByTid(w3.tid);
	t3.contextInitialized = true;
	t3.savedContext = {
		...t1.savedContext,
		regs: new Uint32Array([0, 0, 0, 0, 0x0000_1000, 0, 0, 0]),
		eip: codeArea,
		fsBase: t3.tebAddr,
	};
	const ret3 = await kernel.threads.runThreadCooperative(t3);
	assert.equal(ret3, 0xc000_0005, 'out-of-range ESP must terminate with STATUS_ACCESS_VIOLATION');
	assert.equal(t3.terminated, true);

	assert.ok(stderrLines.some((l) => l.includes('eip-non-executable')));
	assert.ok(stderrLines.some((l) => l.includes('eip-unmapped')));
	assert.ok(stderrLines.some((l) => l.includes('esp-out-of-stack')));

	// Case 4: null-page EIP (0x3c0) must be refused by resume guard too.
	const w4 = kernel.threads.createThread(codeArea, 0, 0, false);
	const t4 = kernel.threads.getThreadByTid(w4.tid);
	t4.contextInitialized = true;
	t4.savedContext = {
		...t1.savedContext,
		regs: new Uint32Array([0, 0, 0, 0, t4.stackBase, 0, 0, 0]),
		eip: 0x0000_03c0,
		fsBase: t4.tebAddr,
	};
	const ret4 = await kernel.threads.runThreadCooperative(t4);
	assert.equal(ret4, 0xc000_0005, 'null-page EIP 0x3c0 must terminate with STATUS_ACCESS_VIOLATION');
	assert.ok(stderrLines.some((l) => l.includes('eip-null-page')));

	// Case 5: cooperative worker resumed with eip=0xfffffffc (-4) must be refused with 0 insns executed.
	const w5 = kernel.threads.createThread(codeArea, 0, 0, false);
	const t5 = kernel.threads.getThreadByTid(w5.tid);
	t5.contextInitialized = true;
	t5.savedContext = {
		...t1.savedContext,
		regs: new Uint32Array([0xffff_fffc, 0, 0, 0, t5.stackBase, 0, 0, 0]),
		eip: 0xffff_fffc,
		fsBase: t5.tebAddr,
	};
	const insnsBefore5 = kernel.cpu.instructionCount;
	const ret5 = await kernel.threads.runThreadCooperative(t5);
	assert.equal(ret5, 0xc000_0005, 'eip=0xfffffffc must terminate with STATUS_ACCESS_VIOLATION');
	assert.equal(t5.terminated, true);
	assert.equal(kernel.cpu.instructionCount, insnsBefore5, 'must execute 0 guest instructions for eip=0xfffffffc');

	// Case 6: cooperative worker resumed with another thread's ESP must be refused with esp-out-of-stack.
	const w6 = kernel.threads.createThread(codeArea, 0, 0, false);
	const t6 = kernel.threads.getThreadByTid(w6.tid);
	t6.contextInitialized = true;
	t6.savedContext = {
		...t1.savedContext,
		regs: new Uint32Array([0, 0, 0, 0, t0.stackBase, 0, 0, 0]),
		eip: modCode,
		fsBase: t6.tebAddr,
	};
	const insnsBefore6 = kernel.cpu.instructionCount;
	const ret6 = await kernel.threads.runThreadCooperative(t6);
	assert.equal(ret6, 0xc000_0005, 'cross-thread ESP must terminate with STATUS_ACCESS_VIOLATION');
	assert.equal(t6.terminated, true);
	assert.equal(kernel.cpu.instructionCount, insnsBefore6, 'must execute 0 guest instructions for cross-thread ESP');

	// Case 7: first-entry worker with invalid startAddr=0xfffffffc must be refused before executing,
	// and a worker throwing mid-slice must still restore the main thread's CPU context in finally.
	const w7 = kernel.threads.createThread(0xffff_fffc, 0, 0, false);
	const t7 = kernel.threads.getThreadByTid(w7.tid);
	const ret7 = await kernel.threads.runThreadCooperative(t7);
	assert.equal(ret7, 0xc000_0005, 'invalid startAddr=0xfffffffc must be refused on first entry');
	assert.equal(t7.terminated, true);

	const mainEspBefore = kernel.cpu.esp >>> 0;
	const mainEipBefore = kernel.cpu.eip >>> 0;
	const crashCode = kernel.mem.virtualAlloc(0, 0x1000, 0x3000, 0x40);
	// mov eax, 0x3c0; jmp eax (triggers GuestMemoryError on page 0 inside worker)
	kernel.mem.writeU8(crashCode + 0, 0xb8);
	kernel.mem.writeU32(crashCode + 1, 0x3c0);
	kernel.mem.writeU8(crashCode + 5, 0xff);
	kernel.mem.writeU8(crashCode + 6, 0xe0);
	const w8 = kernel.threads.createThread(crashCode, 0, 0, false);
	const t8 = kernel.threads.getThreadByTid(w8.tid);
	const ret8 = await kernel.threads.runThreadCooperative(t8);
	assert.equal(ret8, 0xc000_0005, 'unhandled worker access violation must terminate only that worker with 0xc0000005');
	assert.equal(t8.terminated, true);
	assert.equal(kernel.cpu.esp >>> 0, mainEspBefore, 'main thread ESP must be restored in finally after worker fault');
	assert.equal(kernel.cpu.eip >>> 0, mainEipBefore, 'main thread EIP must be restored in finally after worker fault');
	kernel.dispose();
});

test('Page 0 is non-executable RW data and wild-jump trace dumps last EIPs, registers, flags, and stack to stderr as GuestMemoryError', async () => {
	const stderrLines = [];
	const nt = new NtKernel(createMemoryFs());
	await nt.init();
	const kernel = new X86HleKernel({
		kernel: nt,
		commandLine: 'C:\\Apps\\Test\\wild-jump.exe',
		compatProfile: 'win10',
		memoryMb: 16,
		maxMemoryMb: 64,
		jitTiering: 'interp-only',
		callbacks: {
			onStderr: (line) => stderrLines.push(line),
		},
	});
	// Guest code: mov eax, 0x3c0; mov ebx, 0x12345678; jmp eax
	const code = new Uint8Array([
		0xb8, 0xc0, 0x03, 0x00, 0x00, // mov eax, 0x3c0
		0xbb, 0x78, 0x56, 0x34, 0x12, // mov ebx, 0x12345678
		0xff, 0xe0,                   // jmp eax
	]);
	kernel.loadPe(buildMinimalPe32(code));

	// Page 0 must be mapped as non-executable PAGE_READWRITE data, readable/writable, and non-freeable.
	const p0 = kernel.mem.getVirtualBlock(0x3c0);
	assert.ok(p0, 'page 0 must have a virtualBlocks entry');
	assert.equal(p0.base, 0);
	assert.equal(p0.size, 0x1000);
	assert.equal(p0.protect, 0x04, 'page 0 must be PAGE_READWRITE (0x04)');
	assert.equal(kernel.mem.isExecutableAddress(0x3c0), false, 'page 0 must never be executable');
	assert.equal(kernel.mem.virtualFree(0x3c0), false, 'page 0 must not be freeable');
	// Data read/write on page 0 must still succeed.
	kernel.mem.writeU8(0x3c0, 0xff);
	kernel.mem.writeU8(0x3c1, 0xff);
	assert.equal(kernel.mem.readU8(0x3c0), 0xff);

	let caught = null;
	try {
		await kernel.runFrame(100, 50);
	} catch (err) {
		caught = err;
	}
	assert.ok(caught, 'must fault on instruction fetch at 0x3c0');
	assert.equal(caught.name, 'GuestMemoryError', `expected GuestMemoryError, got ${caught?.name}: ${caught?.message}`);
	assert.equal(kernel.cpu.eip >>> 0, 0x3c0, 'must fault before executing any byte on page 0');
	const traceLine = stderrLines.find((l) => l.includes('[x86hle] wild-jump trace:'));
	assert.ok(traceLine, 'must emit [x86hle] wild-jump trace: to onStderr');
	assert.ok(traceLine.includes('faultEip=0x3c0'), `expected faultEip=0x3c0 in: ${traceLine}`);
	assert.ok(traceLine.includes('ebx=0x12345678'), `expected register dump in: ${traceLine}`);
	assert.ok(traceLine.includes('eflags='), `expected flags dump in: ${traceLine}`);
	assert.ok(traceLine.includes('lastEips=['), `expected lastEips ring in: ${traceLine}`);
	assert.ok(traceLine.includes('0x401000'), `expected caller EIP 0x401000 in lastEips: ${traceLine}`);
	kernel.dispose();
});
