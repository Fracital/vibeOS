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

test('Event loop slice budget: hot main thread and hot cooperative workers keep setTimeout latency bounded while guest advances', async () => {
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

	// Two hot cooperative workers each incrementing their own guest RAM counter in a tight loop.
	const codeArea = kernel.mem.virtualAlloc(0x1000, 0x40);
	const dataArea = kernel.mem.heapAlloc(0x40, true);
	const counterA = dataArea + 0x00;
	const counterB = dataArea + 0x04;
	const emitCounterLoop = (addr, targetPtr) => {
		// inc dword ptr [targetPtr] (FF 05 imm32); jmp $-8 (EB F8)
		const b = [
			0xff,
			0x05,
			targetPtr & 0xff,
			(targetPtr >>> 8) & 0xff,
			(targetPtr >>> 16) & 0xff,
			(targetPtr >>> 24) & 0xff,
			0xeb,
			0xf8,
		];
		for (let i = 0; i < b.length; i++) kernel.mem.writeU8(addr + i, b[i]);
		return addr >>> 0;
	};
	kernel.threads.createThread(emitCounterLoop(codeArea + 0x00, counterA), 0, 0, false);
	kernel.threads.createThread(emitCounterLoop(codeArea + 0x40, counterB), 0, 0, false);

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
	const countA = kernel.mem.readU32(counterA);
	const countB = kernel.mem.readU32(counterB);

	assert.ok(lags.length >= 15, `expected event loop timer to fire repeatedly (got ${lags.length} samples)`);
	assert.ok(maxLagMs < 80, `event loop max lag must stay bounded (< 80 ms), got ${maxLagMs.toFixed(1)} ms`);
	assert.ok(insns > 100_000, `guest instructions must keep advancing (got ${insns})`);
	assert.ok(countA > 0, `cooperative worker A must advance (got ${countA})`);
	assert.ok(countB > 0, `cooperative worker B must advance (got ${countB})`);
	console.log(
		`[slice-budget] samples=${lags.length} maxLagMs=${maxLagMs.toFixed(1)} p95LagMs=${p95LagMs.toFixed(1)} insns=${insns} workerA=${countA} workerB=${countB}`,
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
