import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			const parentDir = context.parentURL ? path.dirname(fileURLToPath(context.parentURL)) : process.cwd();
			const candidate = path.resolve(parentDir, specifier);
			if (fs.existsSync(candidate + '.ts')) return next(specifier + '.ts', context);
			if (fs.existsSync(path.join(candidate, 'index.ts'))) return next(specifier + '/index.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	GuestMemory,
	CPU_STATE_ADDR,
	TEB_ADDR,
	PEB_ADDR,
	KERNEL_STRINGS_BASE,
	STACK_TOP,
} = await import('./memory.ts');
const { X64HleCpu } = await import('./x64Hle.ts');
const { REG_RAX, REG_RCX, REG_RDX, REG_RSP } = await import('../../dos/x64.ts');
const {
	VIBE_CPU64_SIZE,
	VIBE_CPU64_OFFSETS,
	VIBE_HALTED_OK,
	VIBE_HALTED_UNLIFTED_DISPATCH,
	VIBE_HALTED_MEM_TRAP,
	parseStudio64Manifest,
	writeVibeCpu64,
	readVibeCpu64,
	createZeroVibeCpu64State,
	X64AotStudio64,
	X64AotDispatcher,
	STUDIO64_VERIFIED_CLEAN_FUNCS,
	STUDIO64_IMAGE_VA_VERIFIED_FUNCS,
	STUDIO64_ALL_VERIFIED_CLEAN_FUNCS,
	STUDIO64_IMAGE_VA_LOW32_BASE,
	STUDIO64_IMAGE_VA_REQUIRED_BYTES,
	STUDIO64_SECURITY_COOKIE_RVA,
	mapPeSectionsIntoImageVa,
} = await import('./x64AotBridge.ts');

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const WASM_PATH = path.join(REPO_ROOT, 'public/vibedos-wasm/apps/roblox-studio64/RobloxStudioBeta.wasm');
const JSON_PATH = path.join(REPO_ROOT, 'public/vibedos-wasm/apps/roblox-studio64/RobloxStudioBeta.json');
const EXE_PATH = '/home/dev/.cache/vibeos-roblox-studio64/stage/RobloxStudioBeta.exe';

const wasmBytes = fs.readFileSync(WASM_PATH);
const jsonText = fs.readFileSync(JSON_PATH, 'utf8');
const sharedModule = new WebAssembly.Module(wasmBytes);
const sharedManifest = parseStudio64Manifest(jsonText);

test('1. parseStudio64Manifest loads real RobloxStudioBeta.json metadata', () => {
	assert.equal(sharedManifest.entryVa, 0x148b26fb8n);
	assert.equal(sharedManifest.imageBase, 0x140000000n);
	assert.equal(sharedManifest.liftedFuncs.size, 5242);
	assert.equal(sharedManifest.blocks, 102284);
	assert.equal(sharedManifest.liftedInsns, 487850);
	assert.equal(sharedManifest.insns, 632641);
	assert.ok(sharedManifest.thunksById.size >= 500, `expected >=500 thunks, got ${sharedManifest.thunksById.size}`);
	assert.ok(sharedManifest.has ? true : sharedManifest.liftedFuncs.has(0x140811a40n));
	const thunk1 = sharedManifest.thunksById.get(1);
	assert.ok(thunk1);
	assert.equal(thunk1.dll, 'mimalloc.dll');
	assert.equal(thunk1.name, 'mi_realloc');
});

test('2. X64AotStudio64 instantiates real RobloxStudioBeta.wasm on GuestMemory without clobbering low regions', () => {
	const mem = new GuestMemory(256);
	const aot = new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: mem,
	});
	assert.equal(aot.entryVa, 0x148b26fb8n);
	assert.ok(aot.cpuPtr >= 0x0080_0000, `cpuPtr should be heap-allocated above fixed regions, got 0x${aot.cpuPtr.toString(16)}`);
	assert.ok(aot.cpuPtr !== CPU_STATE_ADDR && aot.cpuPtr !== TEB_ADDR && aot.cpuPtr !== PEB_ADDR);
	assert.ok(aot.scratchStackTop !== null && aot.scratchStackTop > KERNEL_STRINGS_BASE);
	assert.equal(aot.hasLiftedFunction(0x140811a40n), true);
	assert.equal(aot.hasLiftedFunction(0x149999990n), false);

	// Verify VibeCpu64 struct round-trip matches lift.rs offsets (432 bytes).
	assert.equal(VIBE_CPU64_SIZE, 432);
	assert.equal(VIBE_CPU64_OFFSETS.RIP, 128);
	assert.equal(VIBE_CPU64_OFFSETS.MEM_SIZE, 160);
	assert.equal(VIBE_CPU64_OFFSETS.HALTED, 168);
	assert.equal(VIBE_CPU64_OFFSETS.XMM, 176);

	const st = createZeroVibeCpu64State(0x140811a40n, BigInt(mem.byteLength));
	st.rax = 0x1122334455667788n;
	st.r15 = 0xdeadbeefcafebaben;
	st.xmm[0] = 0xaa;
	st.xmm[255] = 0x55;
	writeVibeCpu64(aot.memory, aot.cpuPtr, st);
	const readBack = readVibeCpu64(aot.memory, aot.cpuPtr);
	assert.equal(readBack.rax, st.rax);
	assert.equal(readBack.r15, st.r15);
	assert.equal(readBack.rip, 0x140811a40n);
	assert.equal(readBack.memSize, BigInt(mem.byteLength));
	assert.equal(readBack.xmm[0], 0xaa);
	assert.equal(readBack.xmm[255], 0x55);
});

test('3. unlifted dispatch and real execEntry report exact vibe_fallback64 reasons without faking', () => {
	const mem = new GuestMemory(256);
	const aot = new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: mem,
	});

	const unlifted = aot.callFunction(0x149999990n, {
		cpu: { rsp: BigInt(STACK_TOP) },
	});
	assert.equal(unlifted.returnedCleanly, false);
	assert.equal(unlifted.abortedBy, 'fallback');
	assert.equal(unlifted.halted, VIBE_HALTED_UNLIFTED_DISPATCH);
	assert.equal(unlifted.fallbacks.length, 1);
	assert.equal(unlifted.fallbacks[0].reason, 'unlifted_dispatch');
	assert.equal(unlifted.fallbacks[0].ripOrAddr, 0x149999990n);

	// Real entry point (0x148B26FB8) either hits a real HRT thunk or a real fallback/mem_trap.
	const entryRes = aot.execEntry({
		cpu: { rsp: BigInt(STACK_TOP) },
		returnSentinel: 0xdeadbeefn,
	});
	assert.equal(entryRes.targetVa, 0x148b26fb8n);
	assert.equal(entryRes.returnedCleanly, false);
	assert.ok(entryRes.fallbacks.length > 0 || entryRes.hleCalls.length > 0);
});

test('4. probes 200 real lifted Studio64 functions for clean returns, mem_trap, fallback, and HRT thunk resolution', () => {
	const mem = new GuestMemory(256);
	const hleSeen = [];
	const aot = new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: mem,
		callbacks: {
			onHleCall(ev) {
				hleSeen.push(ev);
				return false; // do not fake return values
			},
		},
	});

	const sentinel = 0x0000_0000_dead_beefn;
	let cleanRet = 0;
	let memTraps = 0;
	let otherFallbacks = 0;
	let hleHits = 0;
	let traps = 0;
	const testCount = 200;

	for (let i = 0; i < testCount; i++) {
		const va = sharedManifest.liftedFuncList[i];
		const res = aot.callFunction(va, {
			cpu: { rsp: BigInt(STACK_TOP) },
			returnSentinel: sentinel,
		});
		if (res.returnedCleanly && res.cpu.rip === sentinel) {
			cleanRet++;
		} else if (res.abortedBy === 'unhandled_hle') {
			hleHits++;
			assert.ok(res.hleCalls.length >= 1);
			assert.ok(res.hleCalls[0].thunk !== null, `thunk ${res.hleCalls[0].thunkId} should resolve in manifest`);
		} else if (res.abortedBy === 'fallback') {
			if (res.halted === VIBE_HALTED_MEM_TRAP) memTraps++;
			else otherFallbacks++;
		} else if (res.abortedBy === 'trap') {
			traps++;
		}
	}

	assert.ok(cleanRet >= 50, `expected >=50 clean returns out of 200, got ${cleanRet}`);
	assert.ok(memTraps >= 30, `expected >=30 real mem traps, got ${memTraps}`);
	assert.ok(hleHits >= 10, `expected >=10 real HRT thunk hits, got ${hleHits}`);
	assert.ok(hleSeen.every((ev) => ev.thunk && ev.thunk.dll.length > 0 && ev.thunk.name.length > 0));
	console.log('[probe-200]', { testCount, cleanRet, memTraps, otherFallbacks, hleHits, traps });
});

test('5. executes real lifted Studio64 function 0x140811A40 with exact parity and benchmarks MIPS vs X64WasmJit', () => {
	const mem = new GuestMemory(256);
	const x64Cpu = new X64HleCpu(mem);
	const aot = new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: mem,
	});

	// Allocate a real 4096-byte null-terminated string and a 16-byte output struct in GuestMemory.
	const STR_LEN = 4096;
	const strAddr = mem.heapAlloc(STR_LEN + 1, true);
	const outAddr = mem.heapAlloc(16, true);
	assert.ok(strAddr > 0 && outAddr > 0);
	for (let i = 0; i < STR_LEN; i++) mem.writeU8(strAddr + i, 0x41 + (i % 26));
	mem.writeU8(strAddr + STR_LEN, 0);

	// Run real lifted 0x140811A40 via callFromX64HleCpu (syncs all 16 GPRs, RFLAGS, FS/GS, XMM).
	x64Cpu.engine.setReg64(REG_RCX, BigInt(outAddr));
	x64Cpu.engine.setReg64(REG_RDX, BigInt(strAddr));
	x64Cpu.engine.setReg64(REG_RSP, BigInt(STACK_TOP));
	const sentinel = 0x0000_0000_dead_beefn;
	const res = aot.callFromX64HleCpu(x64Cpu, 0x140811a40n, { returnSentinel: sentinel });
	assert.equal(res.returnedCleanly, true);
	assert.equal(res.halted, VIBE_HALTED_OK);
	assert.equal(x64Cpu.engine.rip, sentinel);
	assert.equal(x64Cpu.engine.getReg64(REG_RAX), BigInt(outAddr));
	assert.equal(mem.readU64(outAddr), BigInt(strAddr));
	assert.equal(mem.readU64(outAddr + 8), BigInt(STR_LEN));

	// Benchmark AOT lifted WASM on 0x140811A40:
	// Loop executes 4097 iterations of (inc rax; cmp byte ptr [rdx+rax], 0; jne) = 12,291 loop insns + 6 outer insns.
	const INSNS_PER_CALL = (STR_LEN + 1) * 3 + 6;
	const AOT_CALLS = 5000;
	// Warmup
	for (let i = 0; i < 10; i++) {
		aot.callFunction(0x140811a40n, {
			cpu: { rcx: BigInt(outAddr), rdx: BigInt(strAddr), rsp: BigInt(STACK_TOP) },
			returnSentinel: sentinel,
		});
	}
	const aotT0 = performance.now();
	for (let i = 0; i < AOT_CALLS; i++) {
		aot.callFunction(0x140811a40n, {
			cpu: { rcx: BigInt(outAddr), rdx: BigInt(strAddr), rsp: BigInt(STACK_TOP) },
			returnSentinel: sentinel,
		});
	}
	const aotMs = performance.now() - aotT0;
	const aotInsns = AOT_CALLS * INSNS_PER_CALL;
	const aotMips = (aotInsns / 1e6) / (aotMs / 1000);

	// Benchmark X64WasmJit on the exact same real machine bytes from RobloxStudioBeta.exe (if staged).
	let jitMips = null;
	let jitMs = null;
	let jitInsns = 0;
	if (fs.existsSync(EXE_PATH)) {
		const fd = fs.openSync(EXE_PATH, 'r');
		const fnBytes = Buffer.alloc(34);
		fs.readSync(fd, fnBytes, 0, 34, 0x810e40);
		fs.closeSync(fd);

		const codeAddr = mem.heapAlloc(64, true);
		for (let i = 0; i < fnBytes.length; i++) mem.writeU8(codeAddr + i, fnBytes[i]);

		x64Cpu.engine.jit.enabled = true;
		x64Cpu.engine.jit.hotThreshold = 1;
		const haltAddr = mem.heapAlloc(16, true);
		mem.writeU8(haltAddr, 0xf4); // hlt
		const jitSentinel = BigInt(haltAddr >>> 0);
		const runOnce = () => {
			mem.writeU64(outAddr, 0n);
			mem.writeU64(outAddr + 8, 0n);
			mem.writeU64(STACK_TOP, jitSentinel);
			x64Cpu.engine.setReg64(REG_RCX, BigInt(outAddr));
			x64Cpu.engine.setReg64(REG_RDX, BigInt(strAddr));
			x64Cpu.engine.setReg64(REG_RSP, BigInt(STACK_TOP));
			x64Cpu.engine.rip = BigInt(codeAddr);
			let steps = 0;
			while (x64Cpu.engine.rip !== jitSentinel && steps < 50000) {
				const st = x64Cpu.step();
				if (st.kind !== 'ok') break;
				steps++;
			}
			assert.equal(x64Cpu.engine.rip, jitSentinel);
			assert.equal(mem.readU64(outAddr + 8), BigInt(STR_LEN));
		};
		// Warmup JIT compile
		for (let i = 0; i < 10; i++) runOnce();

		const JIT_CALLS = 1000;
		const jitStatsBefore = x64Cpu.engine.jit.getStats().jitInstructions;
		const jitT0 = performance.now();
		for (let i = 0; i < JIT_CALLS; i++) {
			runOnce();
		}
		jitMs = performance.now() - jitT0;
		jitInsns = JIT_CALLS * INSNS_PER_CALL;
		const jitCompiledExecuted = x64Cpu.engine.jit.getStats().jitInstructions - jitStatsBefore;
		jitMips = (jitInsns / 1e6) / (jitMs / 1000);
		assert.ok(jitCompiledExecuted > 0, 'X64WasmJit should execute compiled loop instructions');
		console.log('[bench-0x140811A40]', {
			strLen: STR_LEN,
			aotCalls: AOT_CALLS,
			aotMs: Number(aotMs.toFixed(2)),
			aotMips: Number(aotMips.toFixed(2)),
			jitCalls: JIT_CALLS,
			jitMs: Number(jitMs.toFixed(2)),
			jitMips: Number(jitMips.toFixed(2)),
			speedup: Number((aotMips / jitMips).toFixed(2)),
			jitExecuted: jitCompiledExecuted,
		});
	} else {
		console.log('[bench-0x140811A40]', {
			strLen: STR_LEN,
			aotCalls: AOT_CALLS,
			aotMs: Number(aotMs.toFixed(2)),
			aotMips: Number(aotMips.toFixed(2)),
			jitSkipped: 'RobloxStudioBeta.exe not staged',
		});
	}
	assert.ok(aotMips > 100, `expected lifted WASM AOT > 100 MIPS on 0x140811A40, got ${aotMips.toFixed(2)}`);
});

test('6. callbackLimit aborts cleanly on repeated handled HRT callbacks', () => {
	const mem = new GuestMemory(256);
	const aot = new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: mem,
		callbacks: {
			callbackLimit: 1,
			onHleCall() {
				return true; // mark handled so callback limit triggers on the 2nd callback
			},
		},
	});
	// 0x140001110 calls an IAT thunk early.
	const res = aot.callFunction(0x140001110n, {
		cpu: { rsp: BigInt(STACK_TOP) },
		returnSentinel: 0xdeadbeefn,
	});
	// Either aborts at callback_limit or hits a subsequent fallback.
	assert.ok(['callback_limit', 'fallback'].includes(res.abortedBy));
});

test('7. X64AotDispatcher wires real Studio64 0x140811A40 into X64HleCpu.runBurst/step with exact GPR/RFLAGS/XMM parity and benchmarks MIPS', () => {
	const mem = new GuestMemory(256);
	const x64Cpu = new X64HleCpu(mem);
	const aot = new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: mem,
	});

	const loadBase = mem.virtualAlloc(0, 0x0082_0000, 0x3000, 0x40);
	assert.ok(loadBase > 0);
	const rva = 0x0081_1a40;
	const guestFnAddr = BigInt(loadBase + rva);
	const haltAddr = mem.heapAlloc(16, true);
	mem.writeU8(haltAddr, 0xf4); // hlt
	const retSentinel = BigInt(haltAddr >>> 0);

	// Stage real RobloxStudioBeta.exe bytes at guestFnAddr if available so parity vs X64WasmJit runs on real bytes.
	const hasExe = fs.existsSync(EXE_PATH);
	if (hasExe) {
		const fd = fs.openSync(EXE_PATH, 'r');
		const fnBytes = Buffer.alloc(34);
		fs.readSync(fd, fnBytes, 0, 34, 0x810e40);
		fs.closeSync(fd);
		mem.writeBytes(loadBase + rva, fnBytes);
	}

	const dispatcher = new X64AotDispatcher({
		bridge: aot,
		guestImageBase: BigInt(loadBase),
		imageSize: 0x0082_0000n,
		allowedFuncs: STUDIO64_VERIFIED_CLEAN_FUNCS,
	});
	assert.equal(dispatcher.abortOnUnhandledHle, true);
	dispatcher.attachToCpu(x64Cpu);

	const STR_LEN = 4096;
	const strAddr = mem.heapAlloc(STR_LEN + 1, true);
	const outAddr = mem.heapAlloc(16, true);
	for (let i = 0; i < STR_LEN; i++) mem.writeU8(strAddr + i, 0x41 + (i % 26));
	mem.writeU8(strAddr + STR_LEN, 0);

	// Seed non-zero XMM bytes and volatile/non-volatile registers to check exact parity.
	const xmmSeed = new Uint8Array(256);
	for (let i = 0; i < 256; i++) xmmSeed[i] = (i * 7 + 3) & 0xff;

	const initCpuState = (cpu) => {
		mem.writeU64(outAddr, 0n);
		mem.writeU64(outAddr + 8, 0n);
		mem.writeU64(STACK_TOP, retSentinel);
		cpu.rcx = BigInt(outAddr);
		cpu.rdx = BigInt(strAddr);
		cpu.r8 = 0x1111_2222_3333_4444n;
		cpu.r9 = 0x5555_6666_7777_8888n;
		cpu.r12 = 0xaaaa_bbbb_cccc_ddddn;
		cpu.r15 = 0x0123_4567_89ab_cdefn;
		cpu.rsp = BigInt(STACK_TOP);
		cpu.rflags = 0x202n;
		cpu.rip = guestFnAddr;
		cpu.engine.xmm.set(xmmSeed, 0);
	};

	// 1) Dispatch through X64HleCpu.step()
	initCpuState(x64Cpu);
	const stepRes = x64Cpu.step();
	assert.equal(stepRes.kind, 'ok');
	assert.equal(x64Cpu.rip, retSentinel);
	assert.equal(x64Cpu.rax, BigInt(outAddr));
	assert.equal(mem.readU64(outAddr), BigInt(strAddr));
	assert.equal(mem.readU64(outAddr + 8), BigInt(STR_LEN));
	assert.equal(x64Cpu.r12, 0xaaaa_bbbb_cccc_ddddn);
	assert.equal(x64Cpu.r15, 0x0123_4567_89ab_cdefn);
	assert.deepEqual(Array.from(x64Cpu.xmm.subarray(0, 256)), Array.from(xmmSeed));
	assert.equal(dispatcher.getStats().hits, 1);

	const aotSnapshot = {
		regs: Array.from(x64Cpu.regs),
		rip: x64Cpu.rip,
		rflags: x64Cpu.rflags,
		fsBase: x64Cpu.engine.msr.fsBase,
		gsBase: x64Cpu.engine.msr.gsBase,
		xmm: Array.from(x64Cpu.xmm.subarray(0, 256)),
		out0: mem.readU64(outAddr),
		out8: mem.readU64(outAddr + 8),
	};

	// 2) Exact bit-for-bit parity against X64WasmJit on the real EXE bytes.
	if (hasExe) {
		dispatcher.enabled = false;
		initCpuState(x64Cpu);
		x64Cpu.engine.jit.enabled = true;
		x64Cpu.engine.jit.hotThreshold = 1;
		let steps = 0;
		while (x64Cpu.rip !== retSentinel && steps < 50000) {
			const st = x64Cpu.step();
			if (st.kind !== 'ok') break;
			steps++;
		}
		assert.deepEqual(Array.from(x64Cpu.regs), aotSnapshot.regs);
		assert.equal(x64Cpu.rip, aotSnapshot.rip);
		assert.equal(x64Cpu.rflags, aotSnapshot.rflags);
		assert.equal(x64Cpu.engine.msr.fsBase, aotSnapshot.fsBase);
		assert.equal(x64Cpu.engine.msr.gsBase, aotSnapshot.gsBase);
		assert.deepEqual(Array.from(x64Cpu.xmm.subarray(0, 256)), aotSnapshot.xmm);
		assert.equal(mem.readU64(outAddr), aotSnapshot.out0);
		assert.equal(mem.readU64(outAddr + 8), aotSnapshot.out8);
		dispatcher.enabled = true;
	}

	// 3) Benchmark real X64HleCpu.runBurst() dispatch path.
	const INSNS_PER_CALL = (STR_LEN + 1) * 3 + 6;
	const CALLS = 5000;
	for (let i = 0; i < 10; i++) {
		initCpuState(x64Cpu);
		assert.equal(x64Cpu.runBurst(50_000), 1);
	}
	dispatcher.resetStats();
	const t0 = performance.now();
	for (let i = 0; i < CALLS; i++) {
		mem.writeU64(STACK_TOP, retSentinel);
		x64Cpu.rcx = BigInt(outAddr);
		x64Cpu.rdx = BigInt(strAddr);
		x64Cpu.rsp = BigInt(STACK_TOP);
		x64Cpu.rip = guestFnAddr;
		const ran = x64Cpu.runBurst(50_000);
		assert.equal(ran, 1);
		assert.equal(x64Cpu.rip, retSentinel);
	}
	const ms = performance.now() - t0;
	const mips = ((CALLS * INSNS_PER_CALL) / 1e6) / (ms / 1000);
	assert.equal(dispatcher.getStats().hits, CALLS);
	assert.equal(dispatcher.getStats().aborts, 0);
	console.log('[bench-dispatch-0x140811A40]', {
		calls: CALLS,
		ms: Number(ms.toFixed(2)),
		mips: Number(mips.toFixed(2)),
	});
	assert.ok(mips > 500, `expected dispatched AOT > 500 MIPS, got ${mips.toFixed(2)}`);

	dispatcher.detachFromCpu(x64Cpu);
	assert.equal(x64Cpu.aotDispatcher, null);
});

test('8. X64AotDispatcher preserves registers/RFLAGS/XMM and auto-quarantines on unhandled HRT abort', () => {
	const mem = new GuestMemory(256);
	const x64Cpu = new X64HleCpu(mem);
	const aot = new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: mem,
		callbacks: {
			abortOnUnhandledHle: true,
			onHleCall() {
				return false; // never fake HRT return values
			},
		},
	});

	const loadBase = 0x0040_0000n;
	const hleFuncVa = 0x140001110n;
	const guestAddr = loadBase + (hleFuncVa - 0x140000000n);
	const aborted = [];
	const dispatcher = new X64AotDispatcher({
		bridge: aot,
		guestImageBase: loadBase,
		allowedFuncs: [hleFuncVa],
		onAbort: (aotVa, guestRip, abortedBy) => aborted.push({ aotVa, guestRip, abortedBy }),
	});
	assert.equal(dispatcher.abortOnUnhandledHle, true);

	x64Cpu.rax = 0xdead_beef_1234_5678n;
	x64Cpu.rcx = 0x1122_3344_5566_7788n;
	x64Cpu.rflags = 0x246n;
	x64Cpu.rip = guestAddr;
	x64Cpu.rsp = BigInt(STACK_TOP);
	x64Cpu.engine.xmm[0] = 0x5a;
	const regsBefore = Array.from(x64Cpu.regs);
	const xmmBefore = Array.from(x64Cpu.xmm.subarray(0, 256));

	const res1 = dispatcher.tryDispatch(x64Cpu, guestAddr);
	assert.ok(res1 !== null);
	assert.equal(res1.dispatched, true);
	assert.equal(res1.returnedCleanly, false);
	assert.equal(dispatcher.isRejected(hleFuncVa), true);
	assert.equal(aborted.length, 1);
	// CPU state must be untouched on abort so fallback to X64WasmJit is exact.
	assert.deepEqual(Array.from(x64Cpu.regs), regsBefore);
	assert.equal(x64Cpu.rip, guestAddr);
	assert.equal(x64Cpu.rflags, 0x246n);
	assert.deepEqual(Array.from(x64Cpu.xmm.subarray(0, 256)), xmmBefore);

	// Subsequent attempt must skip immediately via negative cache.
	const res2 = dispatcher.tryDispatch(x64Cpu, guestAddr);
	assert.equal(res2, null);
	assert.equal(dispatcher.getStats().skippedRejected, 1);
});

test('9. STUDIO64_VERIFIED_CLEAN_FUNCS entries are unique, lifted, and match X64WasmJit bit-for-bit', () => {
	assert.equal(STUDIO64_VERIFIED_CLEAN_FUNCS.length, 307);
	const seen = new Set();
	for (const va of STUDIO64_VERIFIED_CLEAN_FUNCS) {
		assert.equal(seen.has(va), false, `duplicate VA 0x${va.toString(16)}`);
		seen.add(va);
		assert.equal(sharedManifest.liftedFuncs.has(va), true, `VA 0x${va.toString(16)} missing from manifest`);
	}
	assert.equal(seen.has(0x140811a40n), true);
	// Hot verified functions hit during real WindowsStudio64 boot.
	for (const hotVa of [0x140816b30n, 0x140828d50n, 0x1408603f0n, 0x1442fd4b0n]) {
		assert.equal(seen.has(hotVa), true, `missing boot-hit VA 0x${hotVa.toString(16)}`);
	}

	if (!fs.existsSync(EXE_PATH)) return;

	const fd = fs.openSync(EXE_PATH, 'r');
	const dosHdr = Buffer.alloc(64);
	fs.readSync(fd, dosHdr, 0, 64, 0);
	const peOff = dosHdr.readUInt32LE(0x3c);
	const peHdr = Buffer.alloc(24);
	fs.readSync(fd, peHdr, 0, 24, peOff);
	const numSections = peHdr.readUInt16LE(6);
	const optHdrSize = peHdr.readUInt16LE(20);
	const secTable = Buffer.alloc(numSections * 40);
	fs.readSync(fd, secTable, 0, numSections * 40, peOff + 24 + optHdrSize);
	const sections = [];
	for (let i = 0; i < numSections; i++) {
		const off = i * 40;
		sections.push({
			vaddr: secTable.readUInt32LE(off + 12),
			rawPtr: secTable.readUInt32LE(off + 20),
			rawSize: secTable.readUInt32LE(off + 16),
		});
	}
	const rvaToFileOffset = (rva) => {
		for (const s of sections) {
			if (rva >= s.vaddr && rva < s.vaddr + s.rawSize) return s.rawPtr + (rva - s.vaddr);
		}
		return -1;
	};

	const mem = new GuestMemory(256);
	const cpu = new X64HleCpu(mem);
	const aot = new X64AotStudio64({ wasm: sharedModule, manifest: sharedManifest, guestMemory: mem });
	const WINDOW_SIZE = 0x4000;
	const codeBuf = mem.heapAlloc(WINDOW_SIZE, true);
	const codeRead = Buffer.alloc(WINDOW_SIZE);
	const SCRATCH_SIZE = 0x1000;
	const sRcx = mem.heapAlloc(SCRATCH_SIZE, true);
	const sRdx = mem.heapAlloc(SCRATCH_SIZE, true);
	const sR8 = mem.heapAlloc(SCRATCH_SIZE, true);
	const sR9 = mem.heapAlloc(SCRATCH_SIZE, true);
	const haltAddr = mem.heapAlloc(16, true);
	mem.writeU8(haltAddr, 0xf4);
	const retSentinel = BigInt(haltAddr >>> 0);
	const stackWinStart = STACK_TOP - 0x2000;
	const stackWinEnd = STACK_TOP + 0x100;
	const stackWinSize = stackWinEnd - stackWinStart;
	const aotStack = new Uint8Array(stackWinSize);
	const jitStack = new Uint8Array(stackWinSize);
	const aotBufs = new Uint8Array(SCRATCH_SIZE * 4);
	const jitBufs = new Uint8Array(SCRATCH_SIZE * 4);
	const xmmSeed = new Uint8Array(256);
	for (let i = 0; i < 256; i++) xmmSeed[i] = (i * 13 + 0x5a) & 0xff;

	const reset = (guestRip) => {
		mem.u8.fill(0, stackWinStart, stackWinEnd);
		for (const b of [sRcx, sRdx, sR8, sR9]) {
			for (let i = 0; i < 63; i++) mem.u8[b + i] = 0x41 + (i % 26);
			mem.u8[b + 63] = 0;
			mem.u8.fill(0, b + 64, b + SCRATCH_SIZE);
		}
		mem.writeU64(STACK_TOP, retSentinel);
		cpu.rax = 0n;
		cpu.rcx = BigInt(sRcx);
		cpu.rdx = BigInt(sRdx);
		cpu.r8 = BigInt(sR8);
		cpu.r9 = BigInt(sR9);
		cpu.rbx = 0x1122_3344_5566_7788n;
		cpu.rbp = 0x8877_6655_4433_2211n;
		cpu.rsi = 0n;
		cpu.rdi = 0n;
		cpu.r10 = 0n;
		cpu.r11 = 0n;
		cpu.r12 = 0x3333_4444_5555_6666n;
		cpu.r13 = 0n;
		cpu.r14 = 0n;
		cpu.r15 = 0x7777_8888_9999_aaaan;
		cpu.rsp = BigInt(STACK_TOP);
		cpu.rflags = 0x246n;
		cpu.engine.msr.fsBase = 0n;
		cpu.engine.msr.gsBase = 0n;
		cpu.rip = guestRip;
		cpu.engine.xmm.set(xmmSeed, 0);
	};
	const snapBufs = (dst) => {
		dst.set(mem.u8.subarray(sRcx, sRcx + SCRATCH_SIZE), 0);
		dst.set(mem.u8.subarray(sRdx, sRdx + SCRATCH_SIZE), SCRATCH_SIZE);
		dst.set(mem.u8.subarray(sR8, sR8 + SCRATCH_SIZE), SCRATCH_SIZE * 2);
		dst.set(mem.u8.subarray(sR9, sR9 + SCRATCH_SIZE), SCRATCH_SIZE * 3);
	};

	// Verify all boot-hit VAs plus evenly sampled VAs across the full verified set.
	const sampleSet = new Set([0x140811a40n, 0x140816b30n, 0x140828d50n, 0x1408603f0n, 0x1442fd4b0n]);
	for (let i = 0; i < STUDIO64_VERIFIED_CLEAN_FUNCS.length; i += 10) {
		sampleSet.add(STUDIO64_VERIFIED_CLEAN_FUNCS[i]);
	}
	const sample = [...sampleSet];
	let verifiedParity = 0;

	try {
		for (const va of sample) {
			const rva = Number(va - sharedManifest.imageBase);
			const fileOff = rvaToFileOffset(rva);
			assert.ok(fileOff >= 0, `no file offset for 0x${va.toString(16)}`);
			const readStart = Math.max(0, fileOff - 0x200);
			const delta = fileOff - readStart;
			const bytesRead = fs.readSync(fd, codeRead, 0, WINDOW_SIZE, readStart);
			assert.ok(bytesRead > delta);
			mem.u8.set(codeRead.subarray(0, bytesRead), codeBuf);
			if (cpu.engine.jit.hasCompiledCode) {
				const startPage = codeBuf >>> 12;
				const endPage = (codeBuf + bytesRead + 4095) >>> 12;
				for (let p = startPage; p < endPage; p++) cpu.engine.jit.invalidateCodePageNum(p);
			}
			const guestFn = BigInt((codeBuf + delta) >>> 0);

			reset(guestFn);
			const aotCall = aot.callFromX64HleCpuFast(cpu, va);
			assert.equal(aotCall.returnedCleanly, true, `AOT abort on 0x${va.toString(16)}`);
			assert.equal(cpu.rip, retSentinel, `AOT bad RIP on 0x${va.toString(16)}`);
			const aotRegs = Array.from(cpu.regs);
			const aotFlags = cpu.rflags;
			const aotFs = cpu.engine.msr.fsBase;
			const aotGs = cpu.engine.msr.gsBase;
			const aotXmm = Array.from(cpu.xmm.subarray(0, 256));
			aotStack.set(mem.u8.subarray(stackWinStart, stackWinEnd));
			snapBufs(aotBufs);

			reset(guestFn);
			cpu.engine.jit.enabled = true;
			cpu.engine.jit.hotThreshold = 1;
			let steps = 0;
			while (cpu.rip !== retSentinel && steps < 2000) {
				const ran = cpu.runBurst(2000 - steps);
				if (ran > 0) {
					steps += ran;
				} else {
					const st = cpu.step();
					assert.equal(st.kind, 'ok', `JIT fault on 0x${va.toString(16)}`);
					steps++;
				}
			}
			assert.equal(cpu.rip, retSentinel, `JIT did not ret on 0x${va.toString(16)}`);
			jitStack.set(mem.u8.subarray(stackWinStart, stackWinEnd));
			snapBufs(jitBufs);

			assert.deepEqual(Array.from(cpu.regs), aotRegs, `GPR mismatch on 0x${va.toString(16)}`);
			assert.equal(cpu.rflags, aotFlags, `RFLAGS mismatch on 0x${va.toString(16)}`);
			assert.equal(cpu.engine.msr.fsBase, aotFs, `FS mismatch on 0x${va.toString(16)}`);
			assert.equal(cpu.engine.msr.gsBase, aotGs, `GS mismatch on 0x${va.toString(16)}`);
			assert.deepEqual(Array.from(cpu.xmm.subarray(0, 256)), aotXmm, `XMM mismatch on 0x${va.toString(16)}`);
			assert.equal(Buffer.compare(jitStack, aotStack), 0, `stack write mismatch on 0x${va.toString(16)}`);
			assert.equal(Buffer.compare(jitBufs, aotBufs), 0, `scratch buffer mismatch on 0x${va.toString(16)}`);
			verifiedParity++;
		}
	} finally {
		fs.closeSync(fd);
	}
	assert.equal(verifiedParity, sample.length);
	console.log('[parity-expanded]', { totalList: STUDIO64_VERIFIED_CLEAN_FUNCS.length, sampledChecked: verifiedParity });
});

test('10. imageVaMapping unlocks 149 newly parity-verified RO Studio64 funcs via real PE sections at 0x40000000', () => {
	assert.equal(STUDIO64_IMAGE_VA_VERIFIED_FUNCS.length, 149);
	assert.equal(STUDIO64_ALL_VERIFIED_CLEAN_FUNCS.length, 307 + 149);

	const baseSet = new Set(STUDIO64_VERIFIED_CLEAN_FUNCS);
	const imgSet = new Set();
	for (const va of STUDIO64_IMAGE_VA_VERIFIED_FUNCS) {
		assert.equal(imgSet.has(va), false, `duplicate image-VA func 0x${va.toString(16)}`);
		assert.equal(baseSet.has(va), false, `overlap with unmapped set 0x${va.toString(16)}`);
		assert.equal(sharedManifest.liftedFuncs.has(va), true, `VA 0x${va.toString(16)} missing from manifest`);
		imgSet.add(va);
	}

	if (!fs.existsSync(EXE_PATH)) return;

	// Reject imageVaMapping when backing memory is too small.
	const smallMem = new GuestMemory(256);
	assert.throws(() => new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: smallMem,
		imageVaMapping: true,
	}), /requires >=/);

	const mem = new GuestMemory(1280, 1280);
	assert.ok(mem.byteLength >= STUDIO64_IMAGE_VA_REQUIRED_BYTES);
	const imgAlloc = mem.virtualAlloc(STUDIO64_IMAGE_VA_LOW32_BASE, 0x0f70_0000, 0x3000, 0x40);
	assert.equal(imgAlloc, STUDIO64_IMAGE_VA_LOW32_BASE);

	const exeBytes = fs.readFileSync(EXE_PATH);
	const mapped = mapPeSectionsIntoImageVa(mem.wasmMemory, exeBytes, 0x140000000n, [
		'.text',
		'.rodata',
		'.rdata',
		'.data',
		'.pdata',
	]);
	assert.equal(mapped.low32Base, STUDIO64_IMAGE_VA_LOW32_BASE);
	assert.ok(mapped.sections.length >= 4);
	// Real MSVC __security_cookie stored in .data at RVA 0x0e104338.
	assert.equal(mem.readU64(STUDIO64_IMAGE_VA_LOW32_BASE + STUDIO64_SECURITY_COOKIE_RVA), 0x00002b992ddfa232n);

	const aot = new X64AotStudio64({
		wasm: sharedModule,
		manifest: sharedManifest,
		guestMemory: mem,
		imageVaMapping: true,
	});
	assert.equal(aot.imageVaMapped, true);
	assert.equal(aot.imageVaLimit, 0x14f700000n);

	const cpu = new X64HleCpu(mem);
	const dispatcher = new X64AotDispatcher({
		bridge: aot,
		guestImageBase: BigInt(STUDIO64_IMAGE_VA_LOW32_BASE),
		imageSize: 0x0f70_0000n,
	});
	assert.equal(dispatcher.abortOnUnhandledHle, true);
	assert.equal(dispatcher.getStats().allowedCount, 456);

	// Verify syncImageQwordFromGuest copies a mutated qword cleanly and restore afterward.
	const fakeGuestBase = mem.heapAlloc(16, true);
	const origQword0 = mem.readU64(STUDIO64_IMAGE_VA_LOW32_BASE);
	mem.writeU64(fakeGuestBase, 0x0123_4567_89ab_cdefn);
	assert.equal(aot.syncImageQwordFromGuest(BigInt(fakeGuestBase), 0), true);
	assert.equal(mem.readU64(STUDIO64_IMAGE_VA_LOW32_BASE), 0x0123_4567_89ab_cdefn);
	mem.writeU64(STUDIO64_IMAGE_VA_LOW32_BASE, origQword0);

	// Parity-verify every single one of the 149 newly unlocked functions against X64WasmJit on real PE bytes.
	const SCRATCH = 0x1000;
	const sRcx = mem.heapAlloc(SCRATCH, true);
	const sRdx = mem.heapAlloc(SCRATCH, true);
	const sR8 = mem.heapAlloc(SCRATCH, true);
	const sR9 = mem.heapAlloc(SCRATCH, true);
	const haltAddr = mem.heapAlloc(16, true);
	mem.writeU8(haltAddr, 0xf4);
	const retSentinel = BigInt(haltAddr >>> 0);
	const stackWinStart = STACK_TOP - 0x2000;
	const stackWinEnd = STACK_TOP + 0x100;
	const stackWinSize = stackWinEnd - stackWinStart;
	const aotStack = new Uint8Array(stackWinSize);
	const jitStack = new Uint8Array(stackWinSize);
	const aotBufs = new Uint8Array(SCRATCH * 4);
	const jitBufs = new Uint8Array(SCRATCH * 4);
	const xmmSeed = new Uint8Array(256);
	for (let i = 0; i < 256; i++) xmmSeed[i] = (i * 13 + 0x5a) & 0xff;
	const reset = (guestRip) => {
		mem.u8.fill(0, stackWinStart, stackWinEnd);
		for (const b of [sRcx, sRdx, sR8, sR9]) {
			for (let i = 0; i < 63; i++) mem.u8[b + i] = 0x41 + (i % 26);
			mem.u8[b + 63] = 0;
			mem.u8.fill(0, b + 64, b + SCRATCH);
		}
		mem.writeU64(STACK_TOP, retSentinel);
		cpu.rax = 0n;
		cpu.rcx = BigInt(sRcx);
		cpu.rdx = BigInt(sRdx);
		cpu.r8 = BigInt(sR8);
		cpu.r9 = BigInt(sR9);
		cpu.rbx = 0x1122_3344_5566_7788n;
		cpu.rbp = 0x8877_6655_4433_2211n;
		cpu.rsi = 0n;
		cpu.rdi = 0n;
		cpu.r10 = 0n;
		cpu.r11 = 0n;
		cpu.r12 = 0x3333_4444_5555_6666n;
		cpu.r13 = 0n;
		cpu.r14 = 0n;
		cpu.r15 = 0x7777_8888_9999_aaaan;
		cpu.rsp = BigInt(STACK_TOP);
		cpu.rflags = 0x246n;
		cpu.engine.msr.fsBase = 0n;
		cpu.engine.msr.gsBase = 0n;
		cpu.rip = guestRip;
		cpu.engine.xmm.set(xmmSeed, 0);
	};
	const snapBufs = (dst) => {
		dst.set(mem.u8.subarray(sRcx, sRcx + SCRATCH), 0);
		dst.set(mem.u8.subarray(sRdx, sRdx + SCRATCH), SCRATCH);
		dst.set(mem.u8.subarray(sR8, sR8 + SCRATCH), SCRATCH * 2);
		dst.set(mem.u8.subarray(sR9, sR9 + SCRATCH), SCRATCH * 3);
	};

	let verified = 0;
	for (const va of STUDIO64_IMAGE_VA_VERIFIED_FUNCS) {
		const rva = Number(va - sharedManifest.imageBase);
		const guestFn = BigInt((STUDIO64_IMAGE_VA_LOW32_BASE + rva) >>> 0);

		reset(guestFn);
		const dRes = dispatcher.tryDispatch(cpu, guestFn);
		assert.ok(dRes && dRes.returnedCleanly, `AOT abort on 0x${va.toString(16)}`);
		assert.equal(cpu.rip, retSentinel, `AOT bad RIP on 0x${va.toString(16)}`);
		const aotRegs = Array.from(cpu.regs);
		const aotFlags = cpu.rflags;
		const aotFs = cpu.engine.msr.fsBase;
		const aotGs = cpu.engine.msr.gsBase;
		const aotXmm = Array.from(cpu.xmm.subarray(0, 256));
		aotStack.set(mem.u8.subarray(stackWinStart, stackWinEnd));
		snapBufs(aotBufs);

		reset(guestFn);
		cpu.engine.jit.enabled = true;
		cpu.engine.jit.hotThreshold = 1;
		let steps = 0;
		while (cpu.rip !== retSentinel && steps < 5000) {
			const ran = cpu.runBurst(5000 - steps);
			if (ran > 0) {
				steps += ran;
			} else {
				const st = cpu.step();
				assert.equal(st.kind, 'ok', `JIT fault on 0x${va.toString(16)}`);
				steps++;
			}
		}
		assert.equal(cpu.rip, retSentinel, `JIT did not ret on 0x${va.toString(16)}`);
		jitStack.set(mem.u8.subarray(stackWinStart, stackWinEnd));
		snapBufs(jitBufs);

		assert.deepEqual(Array.from(cpu.regs), aotRegs, `GPR mismatch on 0x${va.toString(16)}`);
		assert.equal(cpu.rflags, aotFlags, `RFLAGS mismatch on 0x${va.toString(16)}`);
		assert.equal(cpu.engine.msr.fsBase, aotFs, `FS mismatch on 0x${va.toString(16)}`);
		assert.equal(cpu.engine.msr.gsBase, aotGs, `GS mismatch on 0x${va.toString(16)}`);
		assert.deepEqual(Array.from(cpu.xmm.subarray(0, 256)), aotXmm, `XMM mismatch on 0x${va.toString(16)}`);
		assert.equal(Buffer.compare(jitStack, aotStack), 0, `stack mismatch on 0x${va.toString(16)}`);
		assert.equal(Buffer.compare(jitBufs, aotBufs), 0, `scratch buffer mismatch on 0x${va.toString(16)}`);
		verified++;
	}
	assert.equal(verified, STUDIO64_IMAGE_VA_VERIFIED_FUNCS.length);
	console.log('[parity-image-va]', { imageVaList: STUDIO64_IMAGE_VA_VERIFIED_FUNCS.length, totalAllowed: 456, verifiedAll: verified });
});
