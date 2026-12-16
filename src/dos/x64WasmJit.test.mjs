import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	X64Engine,
	SimplePhysMemory,
	CR0_PE,
	CR0_PG,
	CR4_PAE,
	CR4_OSFXSR,
	CR4_OSXMMEXCPT,
	CR4_OSXSAVE,
	EFER_LME,
	EFER_LMA,
	EFER_NXE,
	PTE_P,
	PTE_RW,
	PTE_US,
	PTE_PS,
	REG_RAX,
	REG_RCX,
	REG_RDX,
	REG_RBX,
	REG_RSP,
	REG_RBP,
	REG_RSI,
	REG_RDI,
	REG_R8,
	REG_R9,
	REG_R10,
	REG_R11,
	REG_R12,
	REG_R13,
	REG_R14,
	REG_R15,
	VEC_PF,
	VEC_UD,
	VEC_GP,
} from './x64.ts';
import { X64JitCoherencyDomain } from './x64WasmJit.ts';

function u32le(v) {
	return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
}

function u64le(v) {
	const lo = Number(v & 0xFFFFFFFFn);
	const hi = Number((v >> 32n) & 0xFFFFFFFFn);
	return [...u32le(lo), ...u32le(hi)];
}

// Identity-map first 16 MiB via 2 MiB huge pages (PML4 @ 0x1000, PDPT @ 0x2000, PD @ 0x3000)
function setupIdentity4LevelPaging(phys, cpu) {
	const pml4 = 0x1000n;
	const pdpt = 0x2000n;
	const pd = 0x3000n;
	phys.writeU64(pml4, pdpt | PTE_P | PTE_RW | PTE_US);
	phys.writeU64(pdpt, pd | PTE_P | PTE_RW | PTE_US);
	for (let i = 0; i < 8; i++) {
		phys.writeU64(pd + BigInt(i * 8), BigInt(i * 0x200000) | PTE_P | PTE_RW | PTE_US | PTE_PS);
	}
	cpu.cr3 = pml4;
	cpu.cr0 = CR0_PE | CR0_PG;
	// SSE is #UD unless CR4.OSFXSR is set, as on the host
	cpu.cr4 = CR4_PAE | CR4_OSFXSR | CR4_OSXMMEXCPT;
	cpu.msr.efer = EFER_LME | EFER_LMA | EFER_NXE;
	cpu.syncMmu();
}

function assertX64Equal(a, b, label) {
	for (let r = 0; r < 16; r++) {
		assert.equal(
			a.regs[r],
			b.regs[r],
			`${label}: reg[${r}] mismatch: interp=0x${a.regs[r].toString(16)} jit=0x${b.regs[r].toString(16)}`,
		);
	}
	assert.equal(a.rip, b.rip, `${label}: RIP mismatch: interp=0x${a.rip.toString(16)} jit=0x${b.rip.toString(16)}`);
	assert.equal(
		a.rflags & 0xDD5n,
		b.rflags & 0xDD5n,
		`${label}: RFLAGS mismatch: interp=0x${a.rflags.toString(16)} jit=0x${b.rflags.toString(16)}`,
	);
}

test('1. X64WasmJit matches interpreter on REX.W/R/X/B ALU, 32-bit zero-ext, RIP-rel, SIB, LEA, MOVSXD, CALL/RET, REP MOVSQ/STOSQ', () => {
	// Code at 0x10000:
	//   mov rax, 0x1122334455667788      ; 48 B8 <u64>
	//   mov r8d, 0x89ABCDEF              ; 41 B8 <u32> (zero-extends R8)
	//   movsxd r9, r8d                   ; 4D 63 C8    (sign-extends -> 0xFFFFFFFF89ABCDEF)
	//   lea r10, [rip + 0x100]           ; 4C 8D 15 00 01 00 00
	//   add rax, r9                      ; 4C 01 C8
	//   sub rax, 0x42                    ; 48 83 E8 42
	//   shl r8, 5                        ; 49 C1 E0 05
	//   sar r9, 4                        ; 49 C1 F9 04
	//   imul r11, r8, 7                  ; 4D 6B D8 07
	//   push r11                         ; 41 53
	//   pop r12                          ; 41 5C
	//   mov qword ptr [r10], rax         ; 49 89 02
	//   mov r13, qword ptr [r10 + rbx*8] ; 4B 8B 2C DA (RBX=0 -> reads [r10])
	//   call helper (+8)                 ; E8 08 00 00 00
	//   mov rdi, 0x20000                 ; 48 C7 C7 00 00 02 00
	//   mov rcx, 8                       ; 48 C7 C1 08 00 00 00
	//   rep stosq                        ; F3 48 AB
	//   mov rsi, 0x20000                 ; 48 C7 C6 00 00 02 00
	//   mov rdi, 0x21000                 ; 48 C7 C7 00 10 02 00
	//   mov rcx, 8                       ; 48 C7 C1 08 00 00 00
	//   rep movsq                        ; F3 48 A5
	//   hlt                              ; F4
	const mainCode = [
		0x48, 0xB8, ...u64le(0x1122334455667788n),
		0x41, 0xB8, ...u32le(0x89ABCDEF),
		0x4D, 0x63, 0xC8,
		0x4C, 0x8D, 0x15, ...u32le(0x2000),
		0x4C, 0x01, 0xC8,
		0x48, 0x83, 0xE8, 0x42,
		0x49, 0xC1, 0xE0, 0x05,
		0x49, 0xC1, 0xF9, 0x04,
		0x4D, 0x6B, 0xD8, 0x07,
		0x41, 0x53,
		0x41, 0x5C,
		0x49, 0x89, 0x02,
		0x4D, 0x8B, 0x2C, 0xDA,
		// CALL helper at +42 bytes (past stosq+movsq+hlt)
		0xE8, ...u32le(42),
		0x48, 0xC7, 0xC7, ...u32le(0x20000),
		0x48, 0xC7, 0xC1, ...u32le(8),
		0xF3, 0x48, 0xAB,
		0x48, 0xC7, 0xC6, ...u32le(0x20000),
		0x48, 0xC7, 0xC7, ...u32le(0x21000),
		0x48, 0xC7, 0xC1, ...u32le(8),
		0xF3, 0x48, 0xA5,
		0xF4,
		// helper: add rax, 0x1234; mov r14, gs:[0x10]; ret
		0x48, 0x05, ...u32le(0x1234),
		0x65, 0x4C, 0x8B, 0x34, 0x25, ...u32le(0x10),
		0xC3,
	];

	const runCase = (enableJit) => {
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(0x10000n, mainCode);
		cpu.msr.gsBase = 0x30000n;
		phys.writeU64(0x30010n, 0xCAFEBABEDEADBEEFn);
		cpu.rip = 0x10000n;
		cpu.regs[REG_RSP] = 0x50000n;
		cpu.regs[REG_RBX] = 0n;
		cpu.run(500);
		return { phys, cpu };
	};

	const interp = runCase(false);
	const jit = runCase(true);
	assertX64Equal(interp.cpu, jit.cpu, 'x64 core instructions');
	assert.equal(jit.cpu.regs[REG_R14], 0xCAFEBABEDEADBEEFn);
	assert.equal(jit.cpu.regs[REG_R12], jit.cpu.regs[REG_R11]);
	assert.equal(jit.cpu.regs[REG_R13], interp.cpu.regs[REG_R13]);
	for (let i = 0; i < 8; i++) {
		assert.equal(jit.phys.readU64(0x21000n + BigInt(i * 8)), interp.phys.readU64(0x21000n + BigInt(i * 8)));
	}
	assert.ok(jit.cpu.jit.getStats().jitInstructions >= 20, 'Expected x64 instructions to execute in WASM JIT');
});

test('2. X64WasmJit superblock chaining (multi-Jcc loop), SMC invalidation, and exact #PF fault rollback', () => {
	// Multi-branch 64-bit superblock loop at 0x10000:
	//   loop_head:
	//     cmp r8, 500          ; 49 81 F8 F4 01 00 00 (7)
	//     je early_exit        ; 74 0F                (2) -> skips 15 bytes to early_exit
	//     add rax, r8          ; 4C 01 C0             (3)
	//     inc r8               ; 49 FF C0             (3)
	//     cmp r8, rcx          ; 49 39 C8             (3)
	//     jl loop_head         ; 7C EC                (2) -> -20 -> 0x10000
	//     mov rdx, 0x1111      ; 48 C7 C2 11 11 00 00 (7? wait: let's compute exact rel8!)
	// Let's use exact offsets:
	//   0x00: 49 81 F8 F4 01 00 00  (7)
	//   0x07: 74 13                 (2) -> next=0x09, target=0x1C
	//   0x09: 4C 01 C0              (3)
	//   0x0C: 49 FF C0              (3)
	//   0x0F: 49 39 C8              (3)
	//   0x12: 7C EC                 (2) -> next=0x14, target=0x00 (-20 = 0xEC)
	//   0x14: 48 C7 C2 11 11 00 00  (7)
	//   0x1B: F4                    (1)
	//   0x1C: 48 C7 C2 22 22 00 00  (7)
	//   0x23: F4                    (1)
	const superCode = [
		0x49, 0x81, 0xF8, ...u32le(500),
		0x74, 0x13,
		0x4C, 0x01, 0xC0,
		0x49, 0xFF, 0xC0,
		0x49, 0x39, 0xC8,
		0x7C, 0xEC,
		0x48, 0xC7, 0xC2, ...u32le(0x1111),
		0xF4,
		0x48, 0xC7, 0xC2, ...u32le(0x2222),
		0xF4,
	];

	const runSuper = (enableJit, limit) => {
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(0x10000n, superCode);
		cpu.rip = 0x10000n;
		cpu.regs[REG_RAX] = 0n;
		cpu.regs[REG_R8] = 0n;
		cpu.regs[REG_RCX] = BigInt(limit);
		cpu.run(50000);
		return cpu;
	};

	const interpEarly = runSuper(false, 1000);
	const jitEarly = runSuper(true, 1000);
	assertX64Equal(interpEarly, jitEarly, 'x64 superblock early-exit');
	assert.equal(jitEarly.regs[REG_RDX], 0x2222n);
	assert.ok(jitEarly.jit.getStats().jitExecutions <= 5, 'Superblock loop should stay inside WASM');

	const interpFull = runSuper(false, 250);
	const jitFull = runSuper(true, 250);
	assertX64Equal(interpFull, jitFull, 'x64 superblock full');
	assert.equal(jitFull.regs[REG_RDX], 0x1111n);

	// SMC test: patch immediate in `mov eax, 0x11111111` at 0x10010 to `0x22222222`
	//   0x10000: mov rdi, 0x10011       ; 48 C7 C7 11 00 01 00 (7)
	//   0x10007: mov dword ptr [rdi], 0x22222222 ; C7 07 22 22 22 22 (6)
	//   0x1000D: nop; nop; nop          ; 90 90 90 (3)
	//   0x10010: mov eax, 0x11111111    ; B8 11 11 11 11 (5)
	//   0x10015: hlt                    ; F4
	const smcCode = [
		0x48, 0xC7, 0xC7, ...u32le(0x10011),
		0xC7, 0x07, ...u32le(0x22222222),
		0x90, 0x90, 0x90,
		0xB8, ...u32le(0x11111111),
		0xF4,
	];
	const physSmc = new SimplePhysMemory(16 * 1024 * 1024);
	const cpuSmc = new X64Engine(physSmc);
	setupIdentity4LevelPaging(physSmc, cpuSmc);
	cpuSmc.jit.enabled = true;
	cpuSmc.jit.hotThreshold = 1;
	physSmc.loadBytes(0x10000n, smcCode);
	cpuSmc.rip = 0x10000n;
	cpuSmc.run(100);
	assert.equal(cpuSmc.regs[REG_RAX], 0x22222222n, 'SMC write must invalidate compiled code page');
	assert.ok(cpuSmc.jit.getStats().smcInvalidations >= 1, 'Expected SMC invalidation counter >= 1');

	// #PF fault rollback test: unmapped virtual address 0x40000000n (above 16 MiB mapped)
	//   0x10000: mov rax, 0x1234        ; 48 C7 C0 34 12 00 00 (7)
	//   0x10007: mov rbx, [0x40000000]  ; 48 8B 1C 25 00 00 00 40 (8) -> #PF!
	//   0x1000F: mov rax, 0x9999        ; 48 C7 C0 99 99 00 00 (7) -> must NOT run!
	const pfCode = [
		0x48, 0xC7, 0xC0, ...u32le(0x1234),
		0x48, 0x8B, 0x1C, 0x25, ...u32le(0x40000000),
		0x48, 0xC7, 0xC0, ...u32le(0x9999),
	];
	const physPf = new SimplePhysMemory(16 * 1024 * 1024);
	const cpuPf = new X64Engine(physPf);
	setupIdentity4LevelPaging(physPf, cpuPf);
	cpuPf.jit.enabled = true;
	cpuPf.jit.hotThreshold = 1;
	physPf.loadBytes(0x10000n, pfCode);
	cpuPf.rip = 0x10000n;
	let caught = null;
	try {
		cpuPf.run(50);
	} catch (err) {
		caught = err;
	}
	assert.ok(caught && caught.vector === VEC_PF, 'Expected #PF fault on unmapped address');
	assert.equal(caught.cr2, 0x40000000n, 'CR2 must equal faulting address');
	assert.equal(cpuPf.rip, 0x10007n, 'RIP must roll back to exact faulting instruction');
	assert.equal(cpuPf.regs[REG_RAX], 0x1234n, 'Prior instruction result must be preserved');
});

test('3. Benchmark: X64WasmJit vs BigInt interpreter MIPS on hot 64-bit loops', () => {
	// Tight 64-bit ALU + shift + branch self-loop (5 instructions per iteration):
	//   0x10000: add rax, r8       ; 4C 01 C0 (3)
	//   0x10003: xor r8, r9        ; 4D 31 C8 (3)
	//   0x10006: add r8, 1         ; 49 83 C0 01 (4)
	//   0x1000A: dec rcx           ; 48 FF C9 (3)
	//   0x1000D: jne 0x10000       ; 75 F1 (2) -> -15
	//   0x1000F: hlt               ; F4 (1)
	const aluLoop = [
		0x4C, 0x01, 0xC0,
		0x4D, 0x31, 0xC8,
		0x49, 0x83, 0xC0, 0x01,
		0x48, 0xFF, 0xC9,
		0x75, 0xF1,
		0xF4,
	];

	const runBench = (enableJit, iters) => {
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(0x10000n, aluLoop);
		cpu.rip = 0x10000n;
		cpu.regs[REG_RAX] = 0n;
		cpu.regs[REG_R8] = 1n;
		cpu.regs[REG_R9] = 0x9E3779B97F4A7C15n;
		cpu.regs[REG_RCX] = BigInt(iters);

		const t0 = performance.now();
		const ran = cpu.run(iters * 5 + 10);
		const elapsedMs = Math.max(0.001, performance.now() - t0);
		return { cpu, ran, elapsedMs, mips: (ran / (elapsedMs / 1000)) / 1e6 };
	};

	const interp = runBench(false, 40_000); // 200k insns
	const jitWarm = runBench(true, 40_000); // verify exact match on same iter count
	assertX64Equal(interp.cpu, jitWarm.cpu, 'x64 ALU benchmark parity');

	const jitFast = runBench(true, 400_000); // 2M insns
	console.log(
		`[x64 Bench] ALU loop: interp=${interp.mips.toFixed(2)} MIPS (${interp.elapsedMs.toFixed(1)}ms), ` +
		`WASM i64 JIT=${jitFast.mips.toFixed(2)} MIPS (${jitFast.elapsedMs.toFixed(1)}ms), ` +
		`speedup=${(jitFast.mips / interp.mips).toFixed(1)}x`,
	);
	assert.ok(jitFast.mips > interp.mips * 10, `Expected >10x speedup, got ${(jitFast.mips / interp.mips).toFixed(1)}x`);

	// Memory + SIB + superblock loop benchmark (64-bit array sum with conditional guard, 6 insns/iter):
	//   0x10000: mov r10, [rdi + rcx*8]  ; 4A 8B 14 CF (4)
	//   0x10004: test r10, r10           ; 4D 85 D2    (3)
	//   0x10007: je +12                  ; 74 0C       (2) -> 0x10015
	//   0x10009: add rax, r10            ; 4C 01 D0    (3)
	//   0x1000C: inc rcx                 ; 48 FF C1    (3)
	//   0x1000F: cmp rcx, rdx            ; 48 39 D1    (3)
	//   0x10012: jl -20                  ; 7C EC       (2) -> 0x10000
	//   0x10014: hlt                     ; F4          (1)
	//   0x10015: hlt                     ; F4          (1)
	const memLoop = [
		0x4C, 0x8B, 0x14, 0xCF,
		0x4D, 0x85, 0xD2,
		0x74, 0x0C,
		0x4C, 0x01, 0xD0,
		0x48, 0xFF, 0xC1,
		0x48, 0x39, 0xD1,
		0x7C, 0xEC,
		0xF4,
		0xF4,
	];
	const runMemBench = (enableJit, count) => {
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(0x10000n, memLoop);
		for (let i = 0; i < count; i++) {
			phys.writeU64(0x100000n + BigInt(i * 8), BigInt(i + 1));
		}
		cpu.rip = 0x10000n;
		cpu.regs[REG_RDI] = 0x100000n;
		cpu.regs[REG_RCX] = 0n;
		cpu.regs[REG_RDX] = BigInt(count);
		cpu.regs[REG_RAX] = 0n;
		const t0 = performance.now();
		const ran = cpu.run(count * 7 + 10);
		const elapsedMs = Math.max(0.001, performance.now() - t0);
		return { cpu, ran, elapsedMs, mips: (ran / (elapsedMs / 1000)) / 1e6 };
	};
	const memInterp = runMemBench(false, 20_000);
	const memJitCheck = runMemBench(true, 20_000);
	assertX64Equal(memInterp.cpu, memJitCheck.cpu, 'x64 memory+superblock benchmark parity');
	const memJit = runMemBench(true, 200_000);
	console.log(
		`[x64 Bench] Mem+Superblock loop: interp=${memInterp.mips.toFixed(2)} MIPS (${memInterp.elapsedMs.toFixed(1)}ms), ` +
		`WASM i64 JIT=${memJit.mips.toFixed(2)} MIPS (${memJit.elapsedMs.toFixed(1)}ms), ` +
		`speedup=${(memJit.mips / memInterp.mips).toFixed(1)}x`,
	);
	assert.ok(memJit.mips > memInterp.mips * 10, `Expected >10x memory loop speedup, got ${(memJit.mips / memInterp.mips).toFixed(1)}x`);
});

test('4. X64WasmJit matches interpreter on ROL/ROR, MOVNTI, BSWAP, MUL, BT/BTS/BTR/BTC, BSF/BSR, SSE moves, PREFETCH/LFENCE, cross-page', () => {
	// Place code starting at 0x10FF8 so it spans the 0x10FFF -> 0x11000 page boundary!
	const code = [
		// ROL/ROR 32-bit & 64-bit & 8-bit & 16-bit + count=1 (OF) + CL
		0xC1, 0xC8, 0x07,                   // ror eax, 7
		0x48, 0xC1, 0xC0, 0x11,             // rol rax, 17
		0x49, 0xD3, 0xC0,                   // rol r8, cl
		0xD0, 0xC3,                         // rol bl, 1
		0x66, 0xD1, 0xCB,                   // ror bx, 1
		// BSWAP 32-bit & 64-bit
		0x0F, 0xC8,                         // bswap eax
		0x48, 0x0F, 0xCA,                   // bswap rdx
		// MOVNTI 32-bit & 64-bit
		0x0F, 0xC3, 0x07,                   // movnti [rdi], eax
		0x48, 0x0F, 0xC3, 0x57, 0x08,       // movnti [rdi+8], rdx
		// MUL 32-bit & 64-bit
		0xF7, 0xE3,                         // mul ebx
		0x48, 0xF7, 0xE1,                   // mul rcx
		// BT / BTS / BTR / BTC (imm8 + reg + mem)
		0x0F, 0xBA, 0xF0, 0x1F,             // btr eax, 31
		0x48, 0x0F, 0xBA, 0xEB, 0x05,       // bts rbx, 5
		0x48, 0x0F, 0xA3, 0x0F,             // bt [rdi], rcx
		0x48, 0x0F, 0xBB, 0x57, 0x08,       // btc [rdi+8], rdx
		// BSF / BSR
		0x48, 0x0F, 0xBC, 0xF0,             // bsf rsi, rax
		0x48, 0x0F, 0xBD, 0xD9,             // bsr rbx, rcx
		// PREFETCH + LFENCE + MFENCE + SFENCE
		0x0F, 0x18, 0x07,                   // prefetchnta [rdi]
		0x0F, 0xAE, 0xE8,                   // lfence
		0x0F, 0xAE, 0xF0,                   // mfence
		0x0F, 0xAE, 0xF8,                   // sfence
		// SSE: XORPS, MOVQ xmm, r64, MOVLHPS, MOVAPS/MOVUPS/MOVDQU/MOVDQA
		0x0F, 0x57, 0xC0,                   // xorps xmm0, xmm0
		0x66, 0x48, 0x0F, 0x6E, 0xC8,       // movq xmm1, rax
		0x0F, 0x16, 0xC9,                   // movlhps xmm1, xmm1
		0x0F, 0x11, 0x4F, 0x10,             // movups [rdi+0x10], xmm1
		0xF3, 0x0F, 0x6F, 0x57, 0x10,       // movdqu xmm2, [rdi+0x10]
		0x66, 0x0F, 0x7F, 0x57, 0x20,       // movdqa [rdi+0x20], xmm2
		0x0F, 0x29, 0x47, 0x30,             // movaps [rdi+0x30], xmm0
		0x66, 0x48, 0x0F, 0x7E, 0xD0,       // movq rax, xmm2
		// MOV moffs64, RAX & MOV RAX, moffs64
		0x48, 0xA3, 0x40, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, // mov [0x20040], rax
		0x48, 0xA1, 0x40, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, // mov rax, [0x20040]
		0xF4,                               // hlt
	];

	const runCase = (enableJit) => {
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(0x10FF8n, code);
		cpu.rip = 0x10FF8n;
		cpu.regs[REG_RAX] = 0xF123456789ABCDEFn;
		cpu.regs[REG_RBX] = 0x0000000087654321n;
		cpu.regs[REG_RCX] = 0x0000000000000013n;
		cpu.regs[REG_RDX] = 0x0123456789ABCDEFn;
		cpu.regs[REG_RDI] = 0x20000n;
		cpu.regs[REG_R8] = 0xCAFEBABEDEADBEEFn;
		cpu.run(200);
		return { phys, cpu };
	};

	const interp = runCase(false);
	const jit = runCase(true);
	assertX64Equal(interp.cpu, jit.cpu, 'New x64 opcodes + cross-page JIT vs Interpreter');
	assert.ok(jit.cpu.jit.getStats().jitExecutions >= 1, 'Expected JIT to execute cross-page block');
	assert.equal(jit.cpu.jit.getStats().jitInstructions, 31, 'Expected all 31 non-HLT instructions to run in JIT');
	for (let off = 0n; off < 0x50n; off += 8n) {
		assert.equal(
			jit.phys.readU64(0x20000n + off),
			interp.phys.readU64(0x20000n + off),
			`Memory mismatch at +0x${off.toString(16)}`,
		);
	}
	for (let i = 0; i < 4; i++) {
		assert.equal(jit.cpu.getXmmU64(i, 0), interp.cpu.getXmmU64(i, 0), `XMM${i}.lo mismatch`);
		assert.equal(jit.cpu.getXmmU64(i, 1), interp.cpu.getXmmU64(i, 1), `XMM${i}.hi mismatch`);
	}
});

test('5. X64WasmJit matches interpreter on LOCK CMPXCHG, LOCK XADD, XCHG r/m, PREFETCHW, MOV CR8, MOVSD, DIV, PUSHFQ', () => {
	const code = [
		0x0F, 0x0D, 0x0F,                         // prefetchw [rdi]
		0x0F, 0x18, 0x0F,                         // prefetcht0 [rdi]
		0xF0, 0x48, 0x0F, 0xB1, 0x1F,             // lock cmpxchg [rdi], rbx (equal: writes rbx=0x5555.. into [rdi], ZF=1)
		0xF0, 0x48, 0x0F, 0xB1, 0x0F,             // lock cmpxchg [rdi], rcx (not equal: loads [rdi] into rax, ZF=0)
		0xF0, 0x48, 0x0F, 0xC1, 0x0F,             // lock xadd [rdi], rcx
		0x48, 0x87, 0x57, 0x08,                   // xchg [rdi+8], rdx
		0x44, 0x0F, 0x22, 0xC1,                   // mov cr8, rcx (low 4 bits)
		0x45, 0x0F, 0x20, 0xC0,                   // mov r8, cr8
		0xF2, 0x0F, 0x10, 0x4F, 0x08,             // movsd xmm1, [rdi+8]
		0xF2, 0x0F, 0x11, 0x4F, 0x10,             // movsd [rdi+16], xmm1
		0x48, 0x31, 0xD2,                         // xor rdx, rdx
		0x48, 0xF7, 0xF3,                         // div rbx (64-bit fast path, rdx==0)
		0x48, 0x9C,                               // pushfq
		0x5E,                                     // pop rsi
		0xF4,                                     // hlt
	];

	const runCase = (enableJit) => {
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(0x10000n, code);
		phys.writeU64(0x20000n, 0x1111222233334444n);
		phys.writeU64(0x20008n, 0xAABBCCDDEEFF0011n);
		cpu.rip = 0x10000n;
		cpu.regs[REG_RSP] = 0x30000n;
		cpu.regs[REG_RDI] = 0x20000n;
		cpu.regs[REG_RAX] = 0x1111222233334444n;
		cpu.regs[REG_RBX] = 0x0000000000000017n;
		cpu.regs[REG_RCX] = 0x0000000000000005n;
		cpu.regs[REG_RDX] = 0x9988776655443322n;
		cpu.run(200);
		return { phys, cpu };
	};

	const interp = runCase(false);
	const jit = runCase(true);
	assertX64Equal(interp.cpu, jit.cpu, 'Win11 hot opcodes JIT vs Interpreter');
	assert.equal(jit.cpu.cr8, interp.cpu.cr8, 'CR8 mismatch');
	assert.equal(jit.phys.readU64(0x20000n), interp.phys.readU64(0x20000n), '[rdi] mismatch');
	assert.equal(jit.phys.readU64(0x20008n), interp.phys.readU64(0x20008n), '[rdi+8] mismatch');
	assert.equal(jit.phys.readU64(0x20010n), interp.phys.readU64(0x20010n), '[rdi+16] mismatch');
	assert.equal(jit.cpu.getXmmU64(1, 0), interp.cpu.getXmmU64(1, 0), 'XMM1.lo mismatch');
	assert.equal(jit.cpu.getXmmU64(1, 1), interp.cpu.getXmmU64(1, 1), 'XMM1.hi mismatch');
	assert.equal(jit.cpu.jit.getStats().jitInstructions, 14, 'Expected all 14 non-HLT instructions to execute in JIT');
});

test('6. X64Engine executes INSB/INSW/INSD and OUTSB/OUTSW/OUTSD with REP, 0x66 in any order, and DF', () => {
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	const inBytes = [0x11, 0x22, 0x33, 0x44];
	const inWords = [0xA101, 0xA202, 0xA303, 0xA404, 0xB105, 0xB206];
	const inDwords = [0x11223344, 0x55667788];
	const outLog = [];
	let bi = 0;
	let wi = 0;
	let di = 0;
	phys.readPort8 = (port) => (port === 0x1F0 ? inBytes[bi++] : 0);
	phys.readPort16 = (port) => (port === 0x1F0 ? inWords[wi++] : 0);
	phys.readPort32 = (port) => (port === 0x1F0 ? inDwords[di++] : 0);
	phys.writePort8 = (port, val) => outLog.push(['b', port, val]);
	phys.writePort16 = (port, val) => outLog.push(['w', port, val]);
	phys.writePort32 = (port, val) => outLog.push(['d', port, val]);

	const cpu = new X64Engine(phys);
	setupIdentity4LevelPaging(phys, cpu);
	cpu.jit.enabled = true;
	cpu.jit.hotThreshold = 1;

	// Test both 66 F3 6D (ataport.sys READ_PORT_BUFFER_USHORT) and F3 66 6D, plus INSB, INSD, DF=1, and OUTS*
	const code = [
		// 1. 66 F3 6D (rep insw, 3 words -> [0x20000..0x20005])
		0x66, 0xF3, 0x6D,
		// 2. F3 66 6D (rep insw, 1 word -> [0x20006..0x20007], rcx set to 1 first)
		0x48, 0xC7, 0xC1, 0x01, 0x00, 0x00, 0x00, // mov rcx, 1
		0xF3, 0x66, 0x6D,
		// 3. F3 6C (rep insb, 4 bytes -> [0x20008..0x2000B])
		0x48, 0xC7, 0xC1, 0x04, 0x00, 0x00, 0x00, // mov rcx, 4
		0xF3, 0x6C,
		// 4. F3 48 6D (rep insd with REX.W ignored -> 2 dwords -> [0x2000C..0x20013])
		0x48, 0xC7, 0xC1, 0x02, 0x00, 0x00, 0x00, // mov rcx, 2
		0xF3, 0x48, 0x6D,
		// 5. STD + 66 F3 6D (reverse direction, 2 words -> [0x20022], [0x20020])
		0xFD,                                     // std
		0x48, 0xC7, 0xC7, 0x22, 0x00, 0x02, 0x00, // mov rdi, 0x20022
		0x48, 0xC7, 0xC1, 0x02, 0x00, 0x00, 0x00, // mov rcx, 2
		0x66, 0xF3, 0x6D,
		0xFC,                                     // cld
		// 6. OUTSW (66 F3 6F, 2 words from [0x20000..0x20003])
		0x48, 0xC7, 0xC6, 0x00, 0x00, 0x02, 0x00, // mov rsi, 0x20000
		0x48, 0xC7, 0xC1, 0x02, 0x00, 0x00, 0x00, // mov rcx, 2
		0x66, 0xF3, 0x6F,
		// 7. OUTSB (6E, 1 byte from [0x20008]) and OUTSD (6F, 1 dword from [0x2000C])
		0x48, 0xC7, 0xC6, 0x08, 0x00, 0x02, 0x00, // mov rsi, 0x20008
		0x6E,
		0x48, 0xC7, 0xC6, 0x0C, 0x00, 0x02, 0x00, // mov rsi, 0x2000C
		0x6F,
		// 8. REP INSW with RCX=0 must be a no-op
		0x48, 0x31, 0xC9,                         // xor rcx, rcx
		0x66, 0xF3, 0x6D,
		0xF4,                                     // hlt
	];

	phys.loadBytes(0x10000n, code);
	cpu.rip = 0x10000n;
	cpu.regs[REG_RDX] = 0x1F0n;
	cpu.regs[REG_RDI] = 0x20000n;
	cpu.regs[REG_RCX] = 3n;
	cpu.run(200);

	assert.equal(phys.readU16(0x20000n), 0xA101);
	assert.equal(phys.readU16(0x20002n), 0xA202);
	assert.equal(phys.readU16(0x20004n), 0xA303);
	assert.equal(phys.readU16(0x20006n), 0xA404);
	assert.equal(phys.readU8(0x20008n), 0x11);
	assert.equal(phys.readU8(0x20009n), 0x22);
	assert.equal(phys.readU8(0x2000An), 0x33);
	assert.equal(phys.readU8(0x2000Bn), 0x44);
	assert.equal(phys.readU32(0x2000Cn), 0x11223344);
	assert.equal(phys.readU32(0x20010n), 0x55667788);
	// Reverse direction (DF=1)
	assert.equal(phys.readU16(0x20022n), 0xB105);
	assert.equal(phys.readU16(0x20020n), 0xB206);
	assert.equal(cpu.regs[REG_RDI], 0x2001En);
	assert.equal(cpu.regs[REG_RCX], 0n);
	// OUTS log
	assert.deepEqual(outLog, [
		['w', 0x1F0, 0xA101],
		['w', 0x1F0, 0xA202],
		['b', 0x1F0, 0x11],
		['d', 0x1F0, 0x11223344],
	]);
});

test('7. X64PagingMmu INVLPG invalidates all cached 4 KiB sub-pages of a 2 MiB large page', () => {
	const phys = new SimplePhysMemory(8 * 1024 * 1024);
	// PML4 at 0x1000, PDPT at 0x2000, PD at 0x3000
	phys.writeU64(0x1000n, 0x2003n);
	phys.writeU64(0x2000n, 0x3003n);
	// PDE[0]: 2 MiB large page mapping VA 0x000000..0x1FFFFF -> PA 0x200000..0x3FFFFF
	phys.writeU64(0x3000n, 0x200083n);

	const cpu = new X64Engine(phys);
	cpu.cr0 = 0x80050033n; // PG | WP | PE
	cpu.cr3 = 0x1000n;
	cpu.cr4 = 0x20n; // PAE
	cpu.msr.efer = 0x500n; // LME | LMA
	cpu.syncMmu();

	// Populate multiple 4 KiB TLB slots inside the 2 MiB large page.
	assert.equal(cpu.mmu.translate(0x000000n, 'read', 0), 0x200000n);
	assert.equal(cpu.mmu.translate(0x032008n, 'read', 0), 0x232008n);
	assert.equal(cpu.mmu.translate(0x1FF000n, 'read', 0), 0x3FF000n);

	// Remap PDE[0] to PA 0x400000..0x5FFFFF and call invlpg on the 2 MiB base only.
	phys.writeU64(0x3000n, 0x400083n);
	cpu.mmu.invlpg(0x000000n);

	// Every sub-page must see the updated 0x400000 mapping, not stale 0x200000 entries.
	assert.equal(cpu.mmu.translate(0x000000n, 'read', 0), 0x400000n);
	assert.equal(cpu.mmu.translate(0x032008n, 'read', 0), 0x432008n);
	assert.equal(cpu.mmu.translate(0x1FF000n, 'read', 0), 0x5FF000n);
});

test('8. X64WasmJit 16-byte SSE store onto a JIT code page writes both halves after SMC bailout', () => {
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	// Identity-map first 16 MiB via 2 MiB pages
	phys.writeU64(0x1000n, 0x2003n);
	phys.writeU64(0x2000n, 0x3003n);
	for (let i = 0; i < 8; i++) {
		phys.writeU64(0x3000n + BigInt(i * 8), BigInt(i * 0x200000) | 0x83n);
	}

	// Target code page at 0x20000: a tiny function `ret` that we execute so 0x20000 is in jitCodePages.
	phys.loadBytes(0x20000n, [0xC3]); // ret
	phys.writeU64(0x20008n, 0xDEAD_BEEF_CAFE_BABEn);

	// Source 16 bytes at 0x30000
	phys.writeU64(0x30000n, 0x1122_3344_5566_7788n);
	phys.writeU64(0x30008n, 0x99AA_BBCC_DDEE_FF00n);

	// Caller at 0x10000: call 0x20000 (populates jitCodePages), then MOVDQU xmm0, [0x30000]; MOVDQU [0x20000], xmm0; hlt
	phys.loadBytes(0x10000n, [
		0x48, 0xC7, 0xC0, 0x00, 0x00, 0x02, 0x00, // mov rax, 0x20000
		0xFF, 0xD0,                               // call rax
		0x48, 0xC7, 0xC6, 0x00, 0x00, 0x03, 0x00, // mov rsi, 0x30000
		0x48, 0xC7, 0xC7, 0x00, 0x00, 0x02, 0x00, // mov rdi, 0x20000
		0xF3, 0x0F, 0x6F, 0x06,                   // movdqu xmm0, [rsi]
		0xF3, 0x0F, 0x7F, 0x07,                   // movdqu [rdi], xmm0
		0xF4,                                     // hlt
	]);

	const cpu = new X64Engine(phys);
	cpu.cr0 = 0x80050033n; // PG | WP | PE (EM=0, TS=0 so SSE is enabled)
	cpu.cr3 = 0x1000n;
	cpu.cr4 = 0x620n; // OSFXSR | OSXMMEXCPT | PAE
	cpu.msr.efer = 0x500n;
	cpu.syncMmu();
	cpu.rip = 0x10000n;
	cpu.regs[REG_RSP] = 0x40000n;
	cpu.run(100);

	assert.equal(phys.readU64(0x20000n), 0x1122_3344_5566_7788n);
	assert.equal(phys.readU64(0x20008n), 0x99AA_BBCC_DDEE_FF00n);
});

test('9. X64Engine executes LSL (0F 03) and LAR (0F 02) for user-mode GDT segment descriptors', () => {
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	// GDT at 0x5000: entry 0x50 (selector 0x53, DPL=3 data segment, G=0, limit=0x03C00)
	// Windows 8.1 ntdll!RtlGetCurrentProcessorNumberEx reads processor number via LSL EAX, 0x53; SHR EAX, 0xE
	const desc50 = 0x0040_F300_0000_3C00n; // P=1, DPL=3, S=1, Type=3 (RW data), G=0, limit=0x3C00
	phys.writeU64(0x5050n, desc50);

	// Code at 0x10000: mov eax, 0x53; lsl eax, eax; mov ebx, 0x53; lar ebx, ebx
	phys.loadBytes(0x10000n, [
		0xB8, 0x53, 0x00, 0x00, 0x00, // mov eax, 0x53
		0x0F, 0x03, 0xC0,             // lsl eax, eax
		0xBB, 0x53, 0x00, 0x00, 0x00, // mov ebx, 0x53
		0x0F, 0x02, 0xDB,             // lar ebx, ebx
	]);

	const cpu = new X64Engine(phys);
	cpu.cr0 = 0x00000033n; // PE (paging off for direct test)
	cpu.msr.efer = 0x500n;
	cpu.gdtr = { base: 0x5000n, limit: 0x7F };
	cpu.cpl = 3;
	cpu.rip = 0x10000n;
	cpu.run(4);

	assert.equal(cpu.regs[REG_RAX], 0x3C00n);
	assert.equal(cpu.regs[REG_RBX], 0x0040F300n);
	assert.equal((cpu.rflags & 0x40n) !== 0n, true); // ZF=1
});

test('10. X64WasmJit cross-CPU coherency invalidates compiled blocks when another CPU writes to the same physical page', () => {
	// Shared physical memory and coherency domain representing two SMP vCPUs.
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	const domain = new X64JitCoherencyDomain();

	// Target function at 0x20000: mov eax, 0x11111111; ret
	phys.loadBytes(0x20000n, [
		0xB8, 0x11, 0x11, 0x11, 0x11, // mov eax, 0x11111111
		0xC3,                         // ret
	]);
	// CPU 0 caller at 0x10000: call 0x20000; hlt
	phys.loadBytes(0x10000n, [
		0xE8, 0xFB, 0xFF, 0x00, 0x00, // call +0xFFFB (0x20000)
		0xF4,                         // hlt
	]);
	// CPU 1 writer at 0x11000: mov dword ptr [0x20001], 0x22222222; hlt
	phys.loadBytes(0x11000n, [
		0xC7, 0x04, 0x25, 0x01, 0x00, 0x02, 0x00, // mov dword ptr [0x20001], imm32
		0x22, 0x22, 0x22, 0x22,
		0xF4,                                     // hlt
	]);

	const cpu0 = new X64Engine(phys);
	const cpu1 = new X64Engine(phys);
	cpu0.jit.setCoherencyDomain(domain);
	cpu1.jit.setCoherencyDomain(domain);
	cpu0.jit.hotThreshold = 1;
	cpu1.jit.hotThreshold = 1;

	const initCpu = (cpu, rsp) => {
		setupIdentity4LevelPaging(phys, cpu);
		cpu.cpl = 0;
		cpu.regs[REG_RSP] = rsp;
	};
	initCpu(cpu0, 0x40000n);
	initCpu(cpu1, 0x48000n);

	// 1. CPU 0 runs and compiles 0x20000 twice so it is cached in cpu0.jit.
	for (let i = 0; i < 3; i++) {
		cpu0.halted = false;
		cpu0.rip = 0x10000n;
		cpu0.regs[REG_RSP] = 0x40000n;
		cpu0.run(20);
		assert.equal(cpu0.regs[REG_RAX], 0x11111111n);
	}
	assert.equal(domain.isCodePage(0x20000n), true);

	// 2. CPU 1 patches 0x20001 via JIT-compiled write -> must invalidate cpu0's cached block.
	for (let i = 0; i < 2; i++) {
		cpu1.halted = false;
		cpu1.rip = 0x11000n;
		cpu1.run(20);
	}
	assert.equal(domain.isCodePage(0x20000n), false);

	// 3. CPU 0 re-executes 0x20000 and must observe the patched immediate 0x22222222.
	cpu0.halted = false;
	cpu0.rip = 0x10000n;
	cpu0.regs[REG_RSP] = 0x40000n;
	cpu0.run(20);
	assert.equal(cpu0.regs[REG_RAX], 0x22222222n);

	// 4. Interpreter write from a third CPU with zero compiled blocks must also invalidate cpu0.
	const cpu2 = new X64Engine(phys);
	cpu2.jit.setCoherencyDomain(domain);
	initCpu(cpu2, 0x50000n);
	// Re-compile 0x20000 on cpu0.
	cpu0.halted = false;
	cpu0.rip = 0x10000n;
	cpu0.regs[REG_RSP] = 0x40000n;
	cpu0.run(20);
	assert.equal(domain.isCodePage(0x20000n), true);
	cpu2.writeV32(0x20001n, 0x33333333);
	assert.equal(domain.isCodePage(0x20000n), false);

	cpu0.halted = false;
	cpu0.rip = 0x10000n;
	cpu0.regs[REG_RSP] = 0x40000n;
	cpu0.run(20);
	assert.equal(cpu0.regs[REG_RAX], 0x33333333n);
});

test('X64WasmJit executes 0xFE 0x38 0xC0 (CB_GUEST_HLE) directly via WASM hleCall import with register reload, chaining, and fault exit', async () => {
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	setupIdentity4LevelPaging(phys, cpu);
	cpu.jit.hotThreshold = 1;

	// Program at 0x10000:
	//   mov rcx, 0x12340000      (48 C7 C1 00 00 34 12)
	//   mov rdx, 0x00005678      (48 C7 C2 78 56 00 00)
	//   0xFE 0x38 0xC0           (CB_GUEST_HLE -> host adds RCX + RDX -> RAX and jumps to 0x10020)
	// Target at 0x10020:
	//   add rax, 1               (48 83 C0 01)
	//   hlt                      (F4)
	const entryCode = [
		0x48, 0xC7, 0xC1, 0x00, 0x00, 0x34, 0x12,
		0x48, 0xC7, 0xC2, 0x78, 0x56, 0x00, 0x00,
		0xFE, 0x38, 0xC0,
	];
	for (let i = 0; i < entryCode.length; i++) phys.writeU8(0x10000n + BigInt(i), entryCode[i]);

	const targetCode = [
		0x48, 0x83, 0xC0, 0x01,
		0xF4,
	];
	for (let i = 0; i < targetCode.length; i++) phys.writeU8(0x10020n + BigInt(i), targetCode[i]);

	const hleCalls = [];
	let failNext = false;
	cpu.hleCallback = (nextRip) => {
		hleCalls.push({ nextRip, rcx: cpu.regs[REG_RCX], rdx: cpu.regs[REG_RDX] });
		if (failNext) {
			// Simulate restartable page fault: rewind RIP to the 3-byte trap and return non-zero.
			cpu.rip = nextRip - 3n;
			return 1;
		}
		cpu.regs[REG_RAX] = (cpu.regs[REG_RCX] + cpu.regs[REG_RDX]) & 0xFFFFFFFFFFFFFFFFn;
		cpu.rip = 0x10020n;
		return 0;
	};

	// Warm up and run twice so the second run executes entirely inside compiled WASM blocks.
	for (let round = 0; round < 2; round++) {
		cpu.halted = false;
		cpu.rip = 0x10000n;
		cpu.regs[REG_RAX] = 0n;
		cpu.regs[REG_RSP] = 0x30000n;
		cpu.run(20);
		assert.equal(cpu.regs[REG_RAX], 0x12345679n);
		assert.equal(cpu.halted, true);
	}
	assert.equal(hleCalls.length, 2);
	assert.equal(hleCalls[1].nextRip, 0x10011n);
	assert.equal(hleCalls[1].rcx, 0x12340000n);
	assert.equal(hleCalls[1].rdx, 0x00005678n);
	assert.ok(cpu.jit.stats.jitInstructions >= 4, `Expected JIT execution of HLE block, got ${cpu.jit.stats.jitInstructions}`);

	// Verify non-zero hleCallback return exits JIT cleanly with rewound RIP (restartable fault path).
	failNext = true;
	cpu.halted = false;
	cpu.rip = 0x10000n;
	cpu.regs[REG_RAX] = 0n;
	const ran = cpu.jit.tryExecuteBurst(20);
	assert.equal(ran, 2); // mov rcx + mov rdx completed before trap bailed out
	assert.equal(cpu.rip, 0x1000En); // rewound to 0xFE 0x38 0xC0

	// Verify GUEST_KERNEL_HLE_PRESETS covers Win2k through Win11
	const { registerHooks } = await import('node:module');
	registerHooks({
		resolve(specifier, context, next) {
			if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
				return next(specifier + '.ts', context);
			}
			return next(specifier, context);
		},
	});
	const { GUEST_KERNEL_HLE_PRESETS } = await import('../dom/vibebox/model.ts');
	for (const preset of [
		'vibedos-win2k',
		'vibedos-winxp',
		'vibedos-tiny7',
		'vibedos-tiny81',
		'vibedos-tiny10',
		'vibedos-tiny11',
	]) {
		assert.equal(GUEST_KERNEL_HLE_PRESETS.has(preset), true, `Missing ${preset} in GUEST_KERNEL_HLE_PRESETS`);
	}
});

test('12. X64WasmJit asyncCompile installs hot blocks via WebAssembly.instantiate without sync stall and discards on clearCache', async () => {
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	setupIdentity4LevelPaging(phys, cpu);
	cpu.jit.hotThreshold = 1;
	cpu.jit.asyncCompile = true;

	// Simple 64-bit block at 0x10000: add rax, 5; add rax, 7; hlt
	const code = [
		0x48, 0x83, 0xC0, 0x05, // add rax, 5
		0x48, 0x83, 0xC0, 0x07, // add rax, 7
		0xF4,                   // hlt
	];
	for (let i = 0; i < code.length; i++) phys.writeU8(0x10000n + BigInt(i), code[i]);

	let syncModuleCalls = 0;
	const OrigMod = WebAssembly.Module;
	WebAssembly.Module = function (...args) {
		syncModuleCalls++;
		return new OrigMod(...args);
	};
	try {
		cpu.rip = 0x10000n;
		cpu.regs[REG_RAX] = 10n;
		cpu.regs[REG_RSP] = 0x30000n;
		cpu.run(10);
	} finally {
		WebAssembly.Module = OrigMod;
	}
	assert.equal(syncModuleCalls, 0, 'X64 asyncCompile must not call synchronous WebAssembly.Module');
	assert.equal(cpu.regs[REG_RAX], 22n);

	await new Promise((r) => setTimeout(r, 25));
	assert.ok(cpu.jit.stats.compiledBlocks >= 1, 'async compiled x64 block should be installed');

	cpu.halted = false;
	cpu.rip = 0x10000n;
	cpu.regs[REG_RAX] = 100n;
	cpu.run(10);
	assert.equal(cpu.regs[REG_RAX], 112n);
	assert.ok(cpu.jit.stats.jitInstructions >= 2, 'second execution must hit async-installed x64 JIT block');

	// clearCache() while compile is pending discards stale async result.
	cpu.jit.clearCache();
	const beforeCount = cpu.jit.stats.compiledBlocks;
	cpu.halted = false;
	cpu.rip = 0x10000n;
	cpu.run(10);
	cpu.jit.clearCache();
	await new Promise((r) => setTimeout(r, 25));
	assert.equal(cpu.jit.stats.compiledBlocks, beforeCount, 'stale x64 async compile must be discarded after clearCache');
});

test('13. X64WasmJit VEX 128-bit AVX lowering matches interpreter bit-for-bit including ymmHi zeroing', () => {
	const code = [
		// 1. VMOVDQU xmm1, [rdi] (unaligned load; rdi=0x20003) -> zeroes ymmHi[1]
		0xC5, 0xFA, 0x6F, 0x0F,
		// 2. VMOVUPS xmm2, [rdi+0x10] -> zeroes ymmHi[2]
		0xC5, 0xF8, 0x10, 0x57, 0x10,
		// 3. VMOVDQA xmm3, [rsi] (aligned load; rsi=0x20100) -> zeroes ymmHi[3]
		0xC5, 0xF9, 0x6F, 0x1E,
		// 4. VMOVAPS xmm4, [rsi+0x10] -> zeroes ymmHi[4]
		0xC5, 0xF8, 0x28, 0x66, 0x10,
		// 5. VPXOR xmm5, xmm1, xmm2 -> zeroes ymmHi[5]
		0xC5, 0xF1, 0xEF, 0xEA,
		// 6. VPOR xmm6, xmm5, [rdi+0x20] -> zeroes ymmHi[6]
		0xC5, 0xD1, 0xEB, 0x77, 0x20,
		// 7. VPAND xmm7, xmm3, xmm4 -> zeroes ymmHi[7]
		0xC5, 0xE1, 0xDB, 0xFC,
		// 8. VPANDN xmm8, xmm1, xmm3 (C4 61 71 DF C3: R'=0 -> R=1 -> xmm8, vvvv=xmm1, rm=xmm3) -> zeroes ymmHi[8]
		0xC4, 0x61, 0x71, 0xDF, 0xC3,
		// 9. VPCMPEQB xmm9, xmm1, xmm3 (C4 61 71 74 CB) -> zeroes ymmHi[9]
		0xC4, 0x61, 0x71, 0x74, 0xCB,
		// 10. VPMOVMSKB r10d, xmm9 (C4 61 79 D7 D1: R'=0 -> r10, B'=1 -> xmm1, wait: xmm9 needs B'=0 -> 0x41!)
		0xC4, 0x41, 0x79, 0xD7, 0xD1,
		// 11. VPXOR xmm10, xmm10, xmm10 (zeroing idiom; C4 41 29 EF D2) -> zeroes ymmHi[10]
		0xC4, 0x41, 0x29, 0xEF, 0xD2,
		// 12. VXORPS xmm11, xmm6, xmm7 (C4 61 48 57 DF) -> zeroes ymmHi[11]
		0xC4, 0x61, 0x48, 0x57, 0xDF,
		// 13. VMOVQ xmm12, rax (C4 61 F9 6E E0) & VMOVQ r11, xmm12 (C4 41 F9 7E E3) -> zeroes ymmHi[12]
		0xC4, 0x61, 0xF9, 0x6E, 0xE0,
		0xC4, 0x41, 0xF9, 0x7E, 0xE3,
		// 14. VMOVDQU [rsi+0x20], xmm5 & VMOVAPS [rsi+0x30], xmm8 & VMOVUPS [rdi+0x30], xmm9
		0xC5, 0xFA, 0x7F, 0x6E, 0x20,
		0xC5, 0xF8, 0x29, 0x46, 0x30,
		0xC4, 0x61, 0x78, 0x11, 0x4F, 0x30,
		// 15. VMOVUPD xmm13, xmm2 (C4 61 79 10 EA) -> zeroes ymmHi[13]
		0xC4, 0x61, 0x79, 0x10, 0xEA,
		0xF4, // hlt
	];

	const runCase = (enableJit, withVzeroupper) => {
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.cr4 |= CR4_OSXSAVE;
		cpu.xcr0 = 7n;
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;

		const fullCode = withVzeroupper
			? [...code.slice(0, -1), 0xC5, 0xF8, 0x77, 0xF4] // insert VZEROUPPER before HLT
			: code;
		phys.loadBytes(0x10000n, fullCode);

		// Populate unaligned source at 0x20003 and aligned source at 0x20100
		for (let i = 0; i < 64; i++) {
			phys.writeU8(0x20003n + BigInt(i), (i * 17 + 5) & 0xFF);
			phys.writeU8(0x20100n + BigInt(i), (i * 31 + 11) & 0xFF);
		}
		// Match first 5 bytes of xmm1 and xmm3 so VPCMPEQB + VPMOVMSKB produces non-trivial bitmask
		for (let i = 0; i < 5; i++) {
			phys.writeU8(0x20100n + BigInt(i), phys.readU8(0x20003n + BigInt(i)));
		}
		// Pre-fill ymmHi with non-zero canary bytes across all 16 registers (including untouched xmm0, xmm14, xmm15)
		for (let i = 0; i < 256; i++) {
			cpu.ymmHi[i] = (0xA0 + i) & 0xFF;
		}
		cpu.rip = 0x10000n;
		cpu.regs[REG_RSP] = 0x30000n;
		cpu.regs[REG_RDI] = 0x20003n;
		cpu.regs[REG_RSI] = 0x20100n;
		cpu.regs[REG_RAX] = 0x0123456789ABCDEFn;
		cpu.run(200);
		return { phys, cpu };
	};

	for (const withVzeroupper of [false, true]) {
		const interp = runCase(false, withVzeroupper);
		const jit = runCase(true, withVzeroupper);
		assertX64Equal(interp.cpu, jit.cpu, `VEX AVX parity (vzeroupper=${withVzeroupper})`);
		for (let r = 0; r < 16; r++) {
			assert.equal(jit.cpu.getXmmU64(r, 0), interp.cpu.getXmmU64(r, 0), `XMM${r}.lo mismatch`);
			assert.equal(jit.cpu.getXmmU64(r, 1), interp.cpu.getXmmU64(r, 1), `XMM${r}.hi mismatch`);
			for (let b = 0; b < 16; b++) {
				assert.equal(
					jit.cpu.ymmHi[r * 16 + b],
					interp.cpu.ymmHi[r * 16 + b],
					`YMM${r}.ymmHi[${b}] mismatch (vzeroupper=${withVzeroupper})`,
				);
			}
		}
		// Before VZEROUPPER, untouched YMM0/YMM14/YMM15 must retain non-zero ymmHi canary bytes
		if (!withVzeroupper) {
			assert.notEqual(jit.cpu.ymmHi[0], 0, 'Untouched YMM0.ymmHi must be preserved');
			assert.notEqual(jit.cpu.ymmHi[14 * 16], 0, 'Untouched YMM14.ymmHi must be preserved');
			assert.equal(jit.cpu.ymmHi[1 * 16], 0, 'Written YMM1.ymmHi must be zeroed');
		} else {
			assert.equal(jit.cpu.ymmHi[0], 0, 'VZEROUPPER must zero YMM0.ymmHi');
			assert.equal(jit.cpu.ymmHi[14 * 16], 0, 'VZEROUPPER must zero YMM14.ymmHi');
		}
		for (let off = 0n; off < 0x50n; off += 8n) {
			assert.equal(jit.phys.readU64(0x20003n + off), interp.phys.readU64(0x20003n + off));
			assert.equal(jit.phys.readU64(0x20100n + off), interp.phys.readU64(0x20100n + off));
		}
		assert.ok(
			jit.cpu.jit.getStats().jitInstructions >= (withVzeroupper ? 19 : 18),
			`Expected all VEX instructions to run in WASM JIT, got ${jit.cpu.jit.getStats().jitInstructions}`,
		);
	}
});

test('14. X64WasmJit VEX fallback for #UD (no OSXSAVE/XCR0), #GP(0) misalignment, and L=1 256-bit YMM', () => {
	// 1. #UD when CR4.OSXSAVE is clear
	{
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.jit.enabled = true;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(0x10000n, [0xC5, 0xF1, 0xEF, 0xC0, 0xF4]); // vpxor xmm0, xmm1, xmm0; hlt
		cpu.rip = 0x10000n;
		assert.throws(
			() => cpu.run(10),
			(err) => err && err.name === 'X64Fault' && err.vector === VEC_UD,
			'Expected #UD when CR4.OSXSAVE is clear',
		);
	}

	// 2. #GP(0) when VMOVAPS reads unaligned memory
	{
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		cpu.cr4 |= CR4_OSXSAVE;
		cpu.xcr0 = 7n;
		cpu.jit.enabled = true;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(0x10000n, [
			0xC5, 0xF1, 0xEF, 0xC0, // vpxor xmm0, xmm1, xmm0
			0xC5, 0xF8, 0x28, 0x07, // vmovaps xmm0, [rdi] (rdi unaligned -> #GP(0))
			0xF4,
		]);
		cpu.rip = 0x10000n;
		cpu.regs[REG_RDI] = 0x20004n;
		assert.throws(
			() => cpu.run(10),
			(err) => err && err.name === 'X64Fault' && err.vector === VEC_GP && err.errorCode === 0,
			'Expected #GP(0) on unaligned VMOVAPS',
		);
		assert.equal(cpu.rip, 0x10004n, 'Faulting RIP must point to VMOVAPS after VPXOR committed');
	}

	// 3. L=1 (256-bit YMM) fallback to interpreter matches bit-for-bit
	{
		const run256 = (enableJit) => {
			const phys = new SimplePhysMemory(16 * 1024 * 1024);
			const cpu = new X64Engine(phys);
			setupIdentity4LevelPaging(phys, cpu);
			cpu.cr4 |= CR4_OSXSAVE;
			cpu.xcr0 = 7n;
			cpu.jit.enabled = enableJit;
			cpu.jit.hotThreshold = 1;
			for (let i = 0; i < 32; i++) phys.writeU8(0x20000n + BigInt(i), (i + 1) * 3);
			phys.loadBytes(0x10000n, [
				0xC5, 0xFE, 0x6F, 0x07,       // vmovdqu ymm0, [rdi] (L=1 -> interpreter)
				0xC5, 0xFD, 0xEF, 0xC8,       // vpxor ymm1, ymm0, ymm0 (L=1 -> interpreter)
				0xC5, 0xFA, 0x6F, 0x16,       // vmovdqu xmm2, [rsi] (L=0 -> JIT)
				0xF4,
			]);
			cpu.rip = 0x10000n;
			cpu.regs[REG_RDI] = 0x20000n;
			cpu.regs[REG_RSI] = 0x20000n;
			cpu.run(20);
			return cpu;
		};
		const interp = run256(false);
		const jit = run256(true);
		assertX64Equal(interp, jit, 'L=1 256-bit fallback');
		for (let r = 0; r < 3; r++) {
			assert.equal(jit.getXmmU64(r, 0), interp.getXmmU64(r, 0));
			assert.equal(jit.getXmmU64(r, 1), interp.getXmmU64(r, 1));
			for (let b = 0; b < 16; b++) {
				assert.equal(jit.ymmHi[r * 16 + b], interp.ymmHi[r * 16 + b]);
			}
		}
	}
});

test('15. X64WasmJit shares compiled WebAssembly.Module across SMP CPUs with isolated metaBase and SMC coherency', () => {
	const ramSize = 16 * 1024 * 1024;
	const ramPages = ramSize >>> 16;
	const wasmMem = new WebAssembly.Memory({ initial: ramPages + 4, maximum: ramPages + 4 });
	const ram = new Uint8Array(wasmMem.buffer, 0, ramSize);
	const ramView = new DataView(wasmMem.buffer, 0, ramSize);
	const domain = new X64JitCoherencyDomain();
	const makePhysHost = (metaBase) => {
		const phys = new SimplePhysMemory(ramSize);
		// Back SimplePhysMemory reads/writes directly onto wasmMem so both CPUs share one RAM buffer.
		phys.ram = ram;
		phys.view = ramView;
		phys.wasmMemory = wasmMem;
		phys.ramSize = ramSize;
		phys.metaBase = metaBase;
		phys.coherencyDomain = domain;
		return phys;
	};
	const phys0 = makePhysHost(ramSize);
	const phys1 = makePhysHost(ramSize + 65536);
	assert.notEqual(phys0.metaBase, phys1.metaBase, 'SMP CPUs must have distinct metaBase pages');

	const cpu0 = new X64Engine(phys0);
	const cpu1 = new X64Engine(phys1);
	cpu0.jit.hotThreshold = 1;
	cpu1.jit.hotThreshold = 1;

	setupIdentity4LevelPaging(phys0, cpu0);
	setupIdentity4LevelPaging(phys1, cpu1);
	cpu0.cr4 |= CR4_OSXSAVE;
	cpu1.cr4 |= CR4_OSXSAVE;
	cpu0.xcr0 = 7n;
	cpu1.xcr0 = 7n;

	// Function at 0x20000:
	//   vmovdqu xmm0, [rdi]
	//   vpxor xmm0, xmm0, [rsi]
	//   vmovdqu [rdx], xmm0
	//   mov rax, 0x11112222
	//   ret
	phys0.loadBytes(0x20000n, [
		0xC5, 0xFA, 0x6F, 0x07,             // vmovdqu xmm0, [rdi]
		0xC5, 0xF9, 0xEF, 0x06,             // vpxor xmm0, xmm0, [rsi]
		0xC5, 0xFA, 0x7F, 0x02,             // vmovdqu [rdx], xmm0
		0x48, 0xC7, 0xC0, 0x22, 0x22, 0x11, 0x11, // mov rax, 0x11112222
		0xC3,                               // ret
	]);
	// Caller at 0x10000: call 0x20000; hlt
	phys0.loadBytes(0x10000n, [0xE8, 0xFB, 0xFF, 0x00, 0x00, 0xF4]);
	// Writer on cpu1 at 0x11000: mov dword ptr [0x2000F], 0x33334444; hlt
	phys0.loadBytes(0x11000n, [0xC7, 0x04, 0x25, 0x0F, 0x00, 0x02, 0x00, 0x44, 0x44, 0x33, 0x33, 0xF4]);

	phys0.writeU64(0x30000n, 0xAAAAAAAAAAAAAAAAAn & 0xFFFFFFFFFFFFFFFFn);
	phys0.writeU64(0x30008n, 0x5555555555555555n);
	phys0.writeU64(0x30100n, 0x0F0F0F0F0F0F0F0Fn);
	phys0.writeU64(0x30108n, 0xF0F0F0F0F0F0F0F0n);
	phys0.writeU64(0x31000n, 0x1111111111111111n);
	phys0.writeU64(0x31008n, 0x2222222222222222n);
	phys0.writeU64(0x31100n, 0x0101010101010101n);
	phys0.writeU64(0x31108n, 0x0202020202020202n);

	let moduleCompileCount = 0;
	const OrigMod = WebAssembly.Module;
	WebAssembly.Module = function (...args) {
		moduleCompileCount++;
		return new OrigMod(...args);
	};
	try {
		// Run on cpu0 -> compiles 0x10000 and 0x20000 (2 WebAssembly.Module calls)
		cpu0.rip = 0x10000n;
		cpu0.regs[REG_RSP] = 0x40000n;
		cpu0.regs[REG_RDI] = 0x30000n;
		cpu0.regs[REG_RSI] = 0x30100n;
		cpu0.regs[REG_RDX] = 0x32000n;
		cpu0.run(30);
		assert.equal(moduleCompileCount, 2, 'Expected cpu0 to compile 2 WASM modules');

		// Run same code on cpu1 -> 0 new WebAssembly.Module calls!
		cpu1.rip = 0x10000n;
		cpu1.regs[REG_RSP] = 0x48000n;
		cpu1.regs[REG_RDI] = 0x31000n;
		cpu1.regs[REG_RSI] = 0x31100n;
		cpu1.regs[REG_RDX] = 0x33000n;
		cpu1.run(30);
		assert.equal(moduleCompileCount, 2, 'Expected cpu1 to reuse cpu0 compiled WebAssembly.Module objects');

		// Verify both CPUs used their own metaBase and wrote distinct results
		assert.equal(phys0.readU64(0x32000n), 0xAAAAAAAAAAAAAAAAn ^ 0x0F0F0F0F0F0F0F0Fn);
		assert.equal(phys0.readU64(0x32008n), 0x5555555555555555n ^ 0xF0F0F0F0F0F0F0F0n);
		assert.equal(phys0.readU64(0x33000n), 0x1111111111111111n ^ 0x0101010101010101n);
		assert.equal(phys0.readU64(0x33008n), 0x2222222222222222n ^ 0x0202020202020202n);
		assert.equal(cpu0.regs[REG_RAX], 0x11112222n);
		assert.equal(cpu1.regs[REG_RAX], 0x11112222n);

		// SMC on cpu1 patches 0x20000 -> must invalidate shared module so cpu0 sees 0x33334444
		cpu1.halted = false;
		cpu1.rip = 0x11000n;
		cpu1.run(20);
		cpu0.halted = false;
		cpu0.rip = 0x10000n;
		cpu0.regs[REG_RSP] = 0x40000n;
		cpu0.run(30);
		assert.equal(cpu0.regs[REG_RAX], 0x33334444n);
		assert.ok(moduleCompileCount >= 4, 'Expected recompile after SMC invalidation');
	} finally {
		WebAssembly.Module = OrigMod;
	}
});
