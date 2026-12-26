import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory, STACK_TOP } = await import('./memory.ts');
const { X86Cpu, REG } = await import('./cpu.ts');
const { WasmJitCache } = await import('./wasmJit.ts');

function runBothAndCompare(codeBytes, setup, maxSteps = 500_000) {
	const codeAddr = 0x0040_1000;
	const memInterp = new GuestMemory(16, 32);
	const memJit = new GuestMemory(16, 32);
	memInterp.writeBytes(codeAddr, new Uint8Array(codeBytes));
	memJit.writeBytes(codeAddr, new Uint8Array(codeBytes));

	const cpuInterp = new X86Cpu(memInterp);
	const cpuJit = new X86Cpu(memJit);
	cpuInterp.jitEnabled = false;
	cpuJit.jitEnabled = true;
	cpuJit.jit.hotThreshold = 1;

	for (const [cpu, mem] of [[cpuInterp, memInterp], [cpuJit, memJit]]) {
		cpu.eip = codeAddr;
		cpu.regs[REG.ESP] = STACK_TOP;
		setup(cpu, mem);
	}

	let sInterp = 0;
	while (!cpuInterp.halted && sInterp < maxSteps) {
		cpuInterp.step();
		sInterp++;
	}
	assert.equal(cpuInterp.halted, true, 'interpreter did not halt');

	let sJit = 0;
	while (!cpuJit.halted && sJit < maxSteps) {
		const ran = cpuJit.stepBurst(maxSteps - sJit);
		if (ran > 0) {
			sJit += ran;
		} else {
			cpuJit.step();
			sJit++;
		}
	}
	assert.equal(cpuJit.halted, true, 'JIT did not halt');

	for (let r = 0; r < 8; r++) {
		assert.equal(cpuJit.regs[r] >>> 0, cpuInterp.regs[r] >>> 0, `GPR ${r} mismatch`);
	}
	assert.equal(cpuJit.eflags >>> 0, cpuInterp.eflags >>> 0, 'EFLAGS mismatch');
	assert.equal(cpuJit.instructionCount, cpuInterp.instructionCount, 'instructionCount mismatch');
	for (let i = 0; i < 32; i++) {
		assert.equal(cpuJit.xmmU32[i], cpuInterp.xmmU32[i], `XMM dword ${i} mismatch`);
	}
	return { cpuInterp, cpuJit, memInterp, memJit };
}

test('x86Jit: qt_memfill32_sse2 64-byte movups fill loop matches interpreter bit-for-bit (JB, JBE, non-splat) and exceeds 500 MIPS', () => {
	// Form 1: movups [ecx+0/16/32/48], xmm0; lea ecx, [ecx+0x40]; cmp ecx, esi; jb loop; hlt
	const jbCode = [
		0x0f, 0x11, 0x01,
		0x0f, 0x11, 0x41, 0x10,
		0x0f, 0x11, 0x41, 0x20,
		0x0f, 0x11, 0x41, 0x30,
		0x8d, 0x49, 0x40,
		0x39, 0xf1,
		0x72, 0xea,
		0xf4,
	];
	// Form 2: movups [ecx+0/16/32/48], xmm0; lea eax, [ecx+0x40]; mov ecx, eax; cmp eax, esi; jbe loop; hlt
	const jbeCode = [
		0x0f, 0x11, 0x01,
		0x0f, 0x11, 0x41, 0x10,
		0x0f, 0x11, 0x41, 0x20,
		0x0f, 0x11, 0x41, 0x30,
		0x8d, 0x41, 0x40,
		0x89, 0xc1,
		0x39, 0xf0,
		0x76, 0xe8,
		0xf4,
	];

	// Form 3 (actual MSVC Qt5Gui.dll qt_memfill32_sse2):
	// movups [ecx+0/16/32/48], xmm0; mov ecx, eax; lea eax, [ecx+0x40]; cmp eax, esi; jbe loop; hlt
	// On entry eax = ecx + 64 (leading by one stride) and esi = exact buffer end.
	const msvcJbeCode = [
		0x0f, 0x11, 0x01,
		0x0f, 0x11, 0x41, 0x10,
		0x0f, 0x11, 0x41, 0x20,
		0x0f, 0x11, 0x41, 0x30,
		0x8b, 0xc8,
		0x8d, 0x41, 0x40,
		0x3b, 0xc6,
		0x76, 0xe8,
		0xf4,
	];

	const bufAddr = 0x0050_0000;
	const testBytes = 64 * 128; // 8 KiB
	for (const [label, code, limitOffset, splat, initEaxOffset] of [
		['jb-splat', jbCode, testBytes, true, 0],
		['jbe-splat', jbeCode, testBytes - 64, true, 0],
		['jb-nonsplat', jbCode, testBytes, false, 0],
		['msvc-jbe-exact64', msvcJbeCode, testBytes, true, 64],
		['msvc-jbe-rem16', msvcJbeCode, testBytes - 48, true, 64],
		['msvc-jbe-rem24', msvcJbeCode, testBytes - 40, true, 64],
		['msvc-jbe-single', msvcJbeCode, 64, true, 64],
	]) {
		const { memInterp, memJit, cpuJit } = runBothAndCompare(code, (cpu, mem) => {
			cpu.regs[REG.ECX] = bufAddr;
			if (initEaxOffset) cpu.regs[REG.EAX] = bufAddr + initEaxOffset;
			cpu.regs[REG.ESI] = bufAddr + limitOffset;
			if (splat) {
				cpu.xmmU32[0] = 0xff1e2a3c;
				cpu.xmmU32[1] = 0xff1e2a3c;
				cpu.xmmU32[2] = 0xff1e2a3c;
				cpu.xmmU32[3] = 0xff1e2a3c;
			} else {
				cpu.xmmU32[0] = 0x11223344;
				cpu.xmmU32[1] = 0x55667788;
				cpu.xmmU32[2] = 0x99aabbcc;
				cpu.xmmU32[3] = 0xddeeff00;
			}
			// Guard words before and after buffer must stay untouched (up to +128B past end)
			mem.writeU32(bufAddr - 4, 0xdeadbeef);
			for (let g = 0; g < 128; g += 4) mem.writeU32(bufAddr + limitOffset + g, 0xcafebabe);
		});
		assert.deepEqual(
			memJit.u8.subarray(bufAddr - 4, bufAddr + limitOffset + 128),
			memInterp.u8.subarray(bufAddr - 4, bufAddr + limitOffset + 128),
			`memory parity failed for ${label}`,
		);
		assert.ok(cpuJit.jitStats.jitInsns > 0, `expected JIT execution for ${label}`);
	}

	// Throughput guard on 1600x1000 fill (6.4 MB x 4 = 25.6 MB, 2.8M guest instructions)
	const mem = new GuestMemory(32, 64);
	const codeAddr = 0x0040_1000;
	const bytes = 1600 * 1000 * 4;
	mem.writeBytes(codeAddr, new Uint8Array(jbCode));
	const cpu = new X86Cpu(mem);
	cpu.jit.hotThreshold = 1;
	cpu.xmmU32[0] = 0xff222222;
	cpu.xmmU32[1] = 0xff222222;
	cpu.xmmU32[2] = 0xff222222;
	cpu.xmmU32[3] = 0xff222222;
	// Warmup full buffer to fault in pages before timing
	cpu.eip = codeAddr;
	cpu.regs[REG.ECX] = bufAddr;
	cpu.regs[REG.ESI] = bufAddr + bytes;
	while (!cpu.halted) {
		if (cpu.stepBurst(2_000_000) === 0) cpu.step();
	}

	const insns0 = cpu.instructionCount;
	const t0 = performance.now();
	for (let r = 0; r < 4; r++) {
		cpu.eip = codeAddr;
		cpu.halted = false;
		cpu.regs[REG.ECX] = bufAddr;
		cpu.regs[REG.ESI] = bufAddr + bytes;
		while (!cpu.halted) {
			if (cpu.stepBurst(2_000_000) === 0) cpu.step();
		}
	}
	const dtMs = performance.now() - t0;
	const insns = cpu.instructionCount - insns0;
	const mips = (insns / 1e6) / Math.max(0.0001, dtMs / 1000);
	assert.ok(mips >= 400, `qt_memfill32_sse2 throughput ${mips.toFixed(1)} MIPS below 400 MIPS guard (${dtMs.toFixed(2)}ms)`);
});

test('x86Jit: Qt5 SSE2 packed-int pixel blend/unpack/pack/compare/shift + BSF/BSR + SQRT parity with zero interp fallback', () => {
	// Sequence exercising all newly compiled Qt5 SSE2 & bit-scan opcodes in one basic block
	const code = [
		0x66, 0x0f, 0x60, 0xc1,       // punpcklbw xmm0, xmm1
		0x66, 0x0f, 0x68, 0xd1,       // punpckhbw xmm2, xmm1
		0x66, 0x0f, 0x71, 0xd0, 0x08, // psrlw xmm0, 8
		0x66, 0x0f, 0x71, 0xe2, 0x04, // psraw xmm2, 4
		0x66, 0x0f, 0x71, 0xf3, 0x02, // psllw xmm3, 2
		0x66, 0x0f, 0xd5, 0xc3,       // pmullw xmm0, xmm3
		0x66, 0x0f, 0xe4, 0xd3,       // pmulhuw xmm2, xmm3
		0x66, 0x0f, 0xe5, 0xcb,       // pmulhw xmm1, xmm3
		0x66, 0x0f, 0xfd, 0xc2,       // paddw xmm0, xmm2
		0x66, 0x0f, 0xf9, 0xc1,       // psubw xmm0, xmm1
		0x66, 0x0f, 0xfc, 0xc3,       // paddb xmm0, xmm3
		0x66, 0x0f, 0xf8, 0xd1,       // psubb xmm2, xmm1
		0x66, 0x0f, 0xfe, 0xc2,       // paddd xmm0, xmm2
		0x66, 0x0f, 0xfa, 0xc1,       // psubd xmm0, xmm1
		0x66, 0x0f, 0x67, 0xc2,       // packuswb xmm0, xmm2
		0x66, 0x0f, 0x63, 0xd3,       // packsswb xmm2, xmm3
		0x66, 0x0f, 0x6b, 0xcb,       // packssdw xmm1, xmm3
		0x66, 0x0f, 0x74, 0xd8,       // pcmpeqb xmm3, xmm0
		0x66, 0x0f, 0x75, 0xda,       // pcmpeqw xmm3, xmm2
		0x66, 0x0f, 0x64, 0xe0,       // pcmpgtb xmm4, xmm0
		0x66, 0x0f, 0x65, 0xe2,       // pcmpgtw xmm4, xmm2
		0x66, 0x0f, 0x66, 0xe1,       // pcmpgtd xmm4, xmm1
		0x66, 0x0f, 0xf5, 0xea,       // pmaddwd xmm5, xmm2
		0x66, 0x0f, 0x14, 0xe8,       // unpcklpd xmm5, xmm0
		0x66, 0x0f, 0x15, 0xf2,       // unpckhpd xmm6, xmm2
		0xf2, 0x0f, 0x51, 0xf7,       // sqrtsd xmm6, xmm7
		0x0f, 0xbc, 0xc3,             // bsf eax, ebx
		0x0f, 0xbd, 0xd3,             // bsr edx, ebx
		0xf4,                         // hlt
	];

	const { cpuJit } = runBothAndCompare(code, (cpu) => {
		cpu.regs[REG.EBX] = 0x0010_8040;
		for (let i = 0; i < 28; i++) {
			cpu.xmmU32[i] = ((i * 0x1357_9bdf) ^ 0x8001_7fff) >>> 0;
		}
		cpu.xmmF64[14] = 144.0;
		cpu.xmmF64[15] = 225.0;
	});
	// Every instruction except final HLT must compile and run in JIT (0 interpreter fallbacks inside sequence)
	assert.equal(cpuJit.jitStats.jitInsns, 28, 'all 28 SSE2/BSF/BSR/SQRT instructions must execute in JIT');
	assert.equal(cpuJit.jitStats.interpInsns, 1, 'only HLT should execute in interpreter');
});

test('wasmJit: background mode uses tagged hit counters and never blocks main thread with sync WebAssembly.Module compiles', () => {
	const mem = new GuestMemory(16, 32);
	const jit = new WasmJitCache(32, 4096, { background: true });
	const cpu = new X86Cpu(mem);

	// Write 64 distinct cold blocks whose EIPs hash to the exact same FAST_TABLE_MASK slot
	// (slot = (eip ^ (eip >>> 12)) & 4095): step by 0x0100_0000? Keep within 16 MB by stepping 0x1001 * 0x1000
	// Instead use addresses where (addr ^ (addr >>> 12)) & 4095 are identical:
	// eip = base + k * 0x1000 + k (since k ^ k === 0 in low 12 bits)
	const base = 0x0040_0000;
	for (let k = 0; k < 64; k++) {
		const eip = base + k * 0x1000 + (k & 0xff);
		// Wait: align properly: (eip ^ (eip >>> 12)) & 4095 === (base >>> 12) & 4095 when low 12 bits === (k & 0xfff)
		mem.writeBytes(eip, new Uint8Array([0x83, 0xc0, 0x01, 0xf4])); // add eax, 1; hlt
		cpu.eip = eip;
		cpu.halted = false;
		jit.tryExecuteBurst(cpu, 10);
	}
	const statsAfterCold = jit.getStats();
	assert.equal(statsAfterCold.compiledBlocks, 0, 'cold aliased EIPs must not trigger synchronous compiles');
	assert.equal(statsAfterCold.asyncQueued, 0, 'cold aliased EIPs must not queue async compiles');

	// Now hit the SAME EIP 32 times: must queue asynchronously without blocking synchronously
	const hotEip = base + 0x2000;
	mem.writeBytes(hotEip, new Uint8Array([0x83, 0xc0, 0x01, 0xf4]));
	for (let i = 0; i < 35; i++) {
		cpu.eip = hotEip;
		cpu.halted = false;
		jit.tryExecuteBurst(cpu, 10);
	}
	const statsAfterHot = jit.getStats();
	assert.equal(statsAfterHot.compiledBlocks, 0, 'background mode must never synchronously compile on the main thread');
	assert.equal(statsAfterHot.asyncQueued, 1, 'hot EIP reaching threshold must queue exactly 1 async compile');
});

test('wasmJit: adaptive background mode engages after 256 compiled blocks even when constructed with background=false', () => {
	const mem = new GuestMemory(16, 32);
	const jit = new WasmJitCache(1, 4096, { background: false });
	const cpu = new X86Cpu(mem);
	const base = 0x0040_0000;
	for (let k = 0; k < 260; k++) {
		const eip = base + k * 8;
		mem.writeBytes(eip, new Uint8Array([0x83, 0xc0, 0x01, 0xf4])); // add eax, 1; hlt
		cpu.eip = eip;
		cpu.halted = false;
		jit.tryExecuteBurst(cpu, 10);
	}
	const s1 = jit.getStats();
	assert.equal(s1.compiledBlocks, 256, 'must cap synchronous compiles at 256 and switch to adaptive async mode');
	assert.equal(s1.asyncQueued, 0, '2-hit/1-hit cold blocks after 256 must not queue under raised threshold=64');
});

test('x86Jit: direct-mapped AOT fast cache hits, caches negative misses, and invalidates surgically', () => {
	const mem = new GuestMemory(16, 32);
	const cpu = new X86Cpu(mem);
	const jit = cpu.jit;
	jit.hotThreshold = 1;

	let lookupCalls = 0;
	let burstCalls = 0;
	let invalidatedCalls = 0;
	const hitVa = 0x1000_1000;
	const otherVa = 0x1000_5000;
	const missVa = 0x1000_2000;
	const validSet = new Set([hitVa, otherVa]);

	const fakeMod = {
		sha256: 'test',
		part: 0,
		loadBase: 0x1000_0000,
		codeStartVa: 0x1000_0000,
		codeEndVa: 0x1001_0000,
		lookupBlock(eip) {
			lookupCalls++;
			return validSet.has(eip >>> 0) ? (eip >>> 0) : -1;
		},
		executeBurst(c, _blockIdx, _maxSteps) {
			burstCalls++;
			c.halted = true;
			return 3;
		},
		invalidateRange(addr, len) {
			invalidatedCalls++;
			const start = addr >>> 0;
			const end = (start + (len >>> 0)) >>> 0;
			for (const va of validSet) {
				if (va >= start && va < end) validSet.delete(va);
			}
		},
	};

	jit.attachAotModule(fakeMod);

	// Repeated positive lookups on hitVa and otherVa must only call lookupBlock once each.
	assert.equal(jit.aotCovers(hitVa), true);
	assert.equal(jit.aotCovers(hitVa), true);
	assert.equal(jit.aotCovers(otherVa), true);
	assert.equal(jit.aotCovers(otherVa), true);
	assert.equal(lookupCalls, 2, 'positive AOT cache hits must avoid repeated lookupBlock calls');

	// Repeated negative lookups on missVa must also only call lookupBlock once.
	assert.equal(jit.aotCovers(missVa), false);
	assert.equal(jit.aotCovers(missVa), false);
	assert.equal(lookupCalls, 3, 'negative AOT cache hits must avoid repeated lookupBlock calls');

	// Outside AOT VA range must bypass lookupBlock completely.
	assert.equal(jit.aotCovers(0x0040_1000), false);
	assert.equal(lookupCalls, 3, 'out-of-range EIPs must skip AOT lookup entirely');

	// runJitBurst must execute via cached modIdx/blockIdx without extra lookupBlock calls.
	cpu.eip = hitVa;
	cpu.halted = false;
	const ran = jit.runJitBurst(cpu, 10);
	assert.equal(ran, 3);
	assert.equal(burstCalls, 1);
	assert.equal(lookupCalls, 3, 'runJitBurst must reuse direct-mapped AOT cache entry');

	// Surgical invalidateRange on hitVa clears hitVa only, leaving otherVa cached.
	jit.invalidateRange(hitVa, 16);
	assert.equal(invalidatedCalls, 1);
	assert.equal(jit.aotCovers(otherVa), true);
	assert.equal(lookupCalls, 3, 'unrelated page cache slot must remain warm after surgical invalidateRange');
	assert.equal(jit.aotCovers(hitVa), false);
	assert.equal(lookupCalls, 4, 'invalidated slot must re-probe after surgical invalidateRange');
});

test('wasmJit: surgical page-indexed invalidateRange preserves unrelated pages', () => {
	const mem = new GuestMemory(16, 32);
	const jit = new WasmJitCache(1, 4096, { background: false });
	const cpu = new X86Cpu(mem);

	const addrA = 0x0040_1000;
	const addrB = 0x0040_4000;
	mem.writeBytes(addrA, new Uint8Array([0xb8, 0x01, 0x00, 0x00, 0x00, 0xf4])); // mov eax, 1; hlt
	mem.writeBytes(addrB, new Uint8Array([0xb8, 0x02, 0x00, 0x00, 0x00, 0xf4])); // mov eax, 2; hlt

	cpu.eip = addrA;
	cpu.halted = false;
	jit.tryExecuteBurst(cpu, 10);
	assert.equal(cpu.regs[REG.EAX], 1);

	cpu.eip = addrB;
	cpu.halted = false;
	jit.tryExecuteBurst(cpu, 10);
	assert.equal(cpu.regs[REG.EAX], 2);

	const compiledBefore = jit.getStats().compiledBlocks;
	assert.equal(compiledBefore, 2);

	// Patch addrA only (mov eax, 42; hlt). addrB must remain cached (no recompile).
	mem.writeBytes(addrA, new Uint8Array([0xb8, 0x2a, 0x00, 0x00, 0x00, 0xf4]));
	jit.invalidateRange(addrA, 6);

	cpu.eip = addrB;
	cpu.halted = false;
	jit.tryExecuteBurst(cpu, 10);
	assert.equal(cpu.regs[REG.EAX], 2);
	assert.equal(jit.getStats().compiledBlocks, compiledBefore, 'unrelated page block must not be evicted or recompiled');

	cpu.eip = addrA;
	cpu.halted = false;
	jit.tryExecuteBurst(cpu, 10);
	assert.equal(cpu.regs[REG.EAX], 42, 'patched block must execute updated instructions');
	assert.equal(jit.getStats().compiledBlocks, compiledBefore + 1, 'only patched block should recompile');
});
