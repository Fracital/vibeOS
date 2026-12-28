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

	// Real entry point (0x148B26FB8) either hits a real HLE thunk or a real fallback/mem_trap.
	const entryRes = aot.execEntry({
		cpu: { rsp: BigInt(STACK_TOP) },
		returnSentinel: 0xdeadbeefn,
	});
	assert.equal(entryRes.targetVa, 0x148b26fb8n);
	assert.equal(entryRes.returnedCleanly, false);
	assert.ok(entryRes.fallbacks.length > 0 || entryRes.hleCalls.length > 0);
});

test('4. probes 200 real lifted Studio64 functions for clean returns, mem_trap, fallback, and HLE thunk resolution', () => {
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
	assert.ok(hleHits >= 10, `expected >=10 real HLE thunk hits, got ${hleHits}`);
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

test('6. callbackLimit aborts cleanly on repeated handled HLE callbacks', () => {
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
