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
	assert.ok(cpu.jit.stats.jitInstructions >= 4, `Expected JIT execution of HRT block, got ${cpu.jit.stats.jitInstructions}`);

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

	await cpu.jit.waitForPendingCompiles();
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
	await cpu.jit.waitForPendingCompiles();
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

function setXmm128(cpu, r, lo, hi) {
	cpu.setXmmU64(r, 0, lo);
	cpu.setXmmU64(r, 1, hi);
}

function runJitVsInterp(code, setupFn, options = {}) {
	const runOne = (enableJit) => {
		const phys = new SimplePhysMemory(16 * 1024 * 1024);
		const cpu = new X64Engine(phys);
		setupIdentity4LevelPaging(phys, cpu);
		if (options.avx) {
			cpu.cr4 |= CR4_OSXSAVE;
			cpu.xcr0 = 7n;
		}
		if (options.rethrow) cpu.rethrowUnhandledFaults = true;
		cpu.jit.enabled = enableJit;
		cpu.jit.hotThreshold = 1;
		phys.loadBytes(options.codeAddr ?? 0x10000n, code);
		cpu.rip = options.codeAddr ?? 0x10000n;
		cpu.regs[REG_RSP] = 0x30000n;
		if (setupFn) setupFn(cpu, phys);
		let fault = null;
		try {
			cpu.run(options.maxSteps ?? 400);
		} catch (e) {
			fault = e;
		}
		return { cpu, phys, fault };
	};
	const interp = runOne(false);
	const jit = runOne(true);
	if (!options.skipFaultCompare) {
		assert.equal(jit.fault?.vector, interp.fault?.vector, `fault vector mismatch: interp=${interp.fault?.vector} jit=${jit.fault?.vector}`);
		assert.equal(jit.fault?.errorCode, interp.fault?.errorCode, `fault errorCode mismatch: interp=${interp.fault?.errorCode} jit=${jit.fault?.errorCode}`);
	}
	assertX64Equal(interp.cpu, jit.cpu, options.label ?? 'JIT vs Interp');
	const xmms = options.xmmCount ?? 8;
	for (let r = 0; r < xmms; r++) {
		assert.equal(jit.cpu.getXmmU64(r, 0), interp.cpu.getXmmU64(r, 0), `${options.label}: XMM${r}.lo mismatch`);
		assert.equal(jit.cpu.getXmmU64(r, 1), interp.cpu.getXmmU64(r, 1), `${options.label}: XMM${r}.hi mismatch`);
		if (options.avx) {
			for (let b = 0; b < 16; b++) {
				assert.equal(jit.cpu.ymmHi[r * 16 + b], interp.cpu.ymmHi[r * 16 + b], `${options.label}: YMM${r}.hi[${b}] mismatch`);
			}
		}
	}
	if (options.minJitInsns !== undefined) {
		assert.ok(
			jit.cpu.jit.getStats().jitInstructions >= options.minJitInsns,
			`${options.label}: expected >= ${options.minJitInsns} JIT insns, got ${jit.cpu.jit.getStats().jitInstructions}`,
		);
	}
	return { interp, jit };
}

test('16. X64WasmJit scalar FP arithmetic (SS/SD/RCPSS/SQRT/MIN/MAX/VMOVSS/VMOVSD) and NaN/MXCSR fallback parity', () => {
	const code = [
		0xF3, 0x0F, 0x10, 0x07,             // movss xmm0, [rdi]
		0xF3, 0x0F, 0x10, 0x4F, 0x04,       // movss xmm1, [rdi+4]
		0xF3, 0x0F, 0x58, 0xC1,             // addss xmm0, xmm1
		0xF3, 0x0F, 0x59, 0x47, 0x08,       // mulss xmm0, [rdi+8]
		0xF3, 0x0F, 0x5C, 0xC1,             // subss xmm0, xmm1
		0xF3, 0x0F, 0x5E, 0x47, 0x0C,       // divss xmm0, [rdi+12]
		0xF3, 0x0F, 0x51, 0xD0,             // sqrtss xmm2, xmm0
		0xF3, 0x0F, 0x5D, 0xD1,             // minss xmm2, xmm1
		0xF3, 0x0F, 0x5F, 0xD0,             // maxss xmm2, xmm0
		0xF3, 0x0F, 0x53, 0x5F, 0x08,       // rcpss xmm3, [rdi+8]
		0xF2, 0x0F, 0x10, 0x67, 0x10,       // movsd xmm4, [rdi+16]
		0xF2, 0x0F, 0x10, 0x6F, 0x18,       // movsd xmm5, [rdi+24]
		0xF2, 0x0F, 0x58, 0xE5,             // addsd xmm4, xmm5
		0xF2, 0x0F, 0x59, 0xE5,             // mulsd xmm4, xmm5
		0xF2, 0x0F, 0x5C, 0xE5,             // subsd xmm4, xmm5
		0xF2, 0x0F, 0x5E, 0xE5,             // divsd xmm4, xmm5
		0xF2, 0x0F, 0x51, 0xEC,             // sqrtsd xmm5, xmm4
		0xF2, 0x0F, 0x5D, 0xEC,             // minsd xmm5, xmm4
		0xF2, 0x0F, 0x5F, 0xEC,             // maxsd xmm5, xmm4
		0xC5, 0xE2, 0x10, 0xF1,             // vmovss xmm6, xmm3, xmm1
		0xC5, 0xFA, 0x11, 0x67, 0x20,       // vmovss [rdi+32], xmm4 (scalar low32 store, vv=0)
		0xC5, 0xFB, 0x10, 0x7F, 0x10,       // vmovsd xmm7, [rdi+16] (vv=0 for m64)
		0xF4,                               // hlt
	];
	runJitVsInterp(code, (cpu, phys) => {
		cpu.regs[REG_RDI] = 0x20000n;
		const dv = new DataView(new ArrayBuffer(40));
		dv.setFloat32(0, 3.5, true);
		dv.setFloat32(4, 1.25, true);
		dv.setFloat32(8, 2.75, true);
		dv.setFloat32(12, 0.5, true);
		dv.setFloat64(16, 9.5, true);
		dv.setFloat64(24, -2.25, true);
		for (let i = 0; i < 32; i++) phys.writeU8(0x20000n + BigInt(i), dv.getUint8(i));
		setXmm128(cpu, 0, 0x1122334455667788n, 0xAABBCCDDEEFF0011n);
		setXmm128(cpu, 6, 0xAAAAAAAAAAAAAAAAAn & 0xFFFFFFFFFFFFFFFFn, 0xBBBBBBBBBBBBBBBBn);
	}, { avx: true, minJitInsns: 22, label: 'scalar FP parity' });

	// NaN and non-default MXCSR must still match interpreter bit-for-bit via bailout fallback
	const edgeCode = [
		0xF3, 0x0F, 0x58, 0xC1,             // addss xmm0, xmm1 (NaN operand)
		0xF2, 0x0F, 0x59, 0xD3,             // mulsd xmm2, xmm3 (non-default RC)
		0xF4,
	];
	runJitVsInterp(edgeCode, (cpu) => {
		cpu.mxcsr = 0x3F80; // non-default RC=floor
		setXmm128(cpu, 0, 0x7FC123453F800000n, 0n);
		setXmm128(cpu, 1, 0x3F80000040000000n, 0n);
		setXmm128(cpu, 2, 0x400921FB54442D18n, 0n);
		setXmm128(cpu, 3, 0x4000000000000000n, 0n);
	}, { label: 'scalar FP NaN/MXCSR fallback' });
});

test('17. X64WasmJit scalar and packed FP conversions (CVTSI2S*/CVTTS*2SI/CVTS*2SI/CVTPS2DQ/CVTDQ2PD/etc.)', () => {
	const code = [
		0xF3, 0x0F, 0x2A, 0xC0,             // cvtsi2ss xmm0, eax
		0xF2, 0x48, 0x0F, 0x2A, 0xCB,       // cvtsi2sd xmm1, rbx
		0xF3, 0x0F, 0x2C, 0xD0,             // cvttss2si edx, xmm0
		0xF3, 0x48, 0x0F, 0x2D, 0xF0,       // cvtss2si rsi, xmm0
		0xF2, 0x48, 0x0F, 0x2C, 0xF9,       // cvttsd2si rdi, xmm1
		0xF2, 0x0F, 0x2D, 0xE1,             // cvtsd2si esp, xmm1
		0xF3, 0x0F, 0x5A, 0xD0,             // cvtss2sd xmm2, xmm0
		0xF2, 0x0F, 0x5A, 0xD9,             // cvtsd2ss xmm3, xmm1
		0x0F, 0x5A, 0x65, 0x00,             // cvtps2pd xmm4, [rbp]
		0x66, 0x0F, 0x5A, 0xAC, 0x24, 0x10, 0x00, 0x00, 0x00, // dummy? wait use [rbp+16] cleanly:
	].slice(0, 40);
	const fullCode = [
		...code,
		0x66, 0x0F, 0x5A, 0x6D, 0x10,       // cvtpd2ps xmm5, [rbp+16]
		0x0F, 0x5B, 0x75, 0x20,             // cvtdq2ps xmm6, [rbp+32]
		0x66, 0x0F, 0x5B, 0x7D, 0x30,       // cvtps2dq xmm7, [rbp+48]
		0xF3, 0x0F, 0x5B, 0x45, 0x30,       // cvttps2dq xmm0, [rbp+48]
		0xF3, 0x0F, 0xE6, 0x4D, 0x20,       // cvtdq2pd xmm1, [rbp+32]
		0xF2, 0x0F, 0xE6, 0x55, 0x10,       // cvtpd2dq xmm2, [rbp+16]
		0x66, 0x0F, 0xE6, 0x5D, 0x10,       // cvttpd2dq xmm3, [rbp+16]
		0xF3, 0x48, 0x0F, 0x2C, 0x4D, 0x40, // cvttss2si rcx, [rbp+64] (out-of-range/NaN saturation)
		0xF4,
	];
	runJitVsInterp(fullCode, (cpu, phys) => {
		cpu.regs[REG_RAX] = 0xFFFFFFFFFFFFFF85n; // -123 signed 32-bit
		cpu.regs[REG_RBX] = 9876543210123n;
		cpu.regs[REG_RBP] = 0x20000n;
		const dv = new DataView(new ArrayBuffer(80));
		dv.setFloat32(0, 1.5, true);
		dv.setFloat32(4, -2.5, true);
		dv.setFloat64(16, 3.75, true);
		dv.setFloat64(24, -4.5, true);
		dv.setInt32(32, 10, true);
		dv.setInt32(36, -20, true);
		dv.setInt32(40, 30, true);
		dv.setInt32(44, -40, true);
		dv.setFloat32(48, 2.5, true);
		dv.setFloat32(52, 1.5, true);
		dv.setFloat32(56, -2.7, true);
		dv.setFloat32(60, 1e30, true); // overflow -> 0x80000000
		dv.setFloat32(64, Number.NaN, true); // NaN -> 0x8000000000000000n
		for (let i = 0; i < 72; i++) phys.writeU8(0x20000n + BigInt(i), dv.getUint8(i));
	}, { minJitInsns: 15, label: 'FP conversions parity' });
});

test('18. X64WasmJit CMPPS/PD/SS/SD, shuffles, unpacks, masks, shifts, PINSRW/PEXTRW, MOVQ, LDDQU', () => {
	const code = [
		0x66, 0x0F, 0xC2, 0xC1, 0x00,       // cmppd xmm0, xmm1, eq (0)
		0x0F, 0xC2, 0xD3, 0x07,             // cmpps xmm2, xmm3, ord (7)
		0xF3, 0x0F, 0xC2, 0xC1, 0x04,       // cmpss xmm0, xmm1, neq (4)
		0xF2, 0x0F, 0xC2, 0xD3, 0x02,       // cmpsd xmm2, xmm3, le (2)
		0x66, 0x0F, 0x70, 0xE0, 0x1B,       // pshufd xmm4, xmm0, 0x1B
		0xF2, 0x0F, 0x70, 0xE9, 0xB4,       // pshuflw xmm5, xmm1, 0xB4
		0xF3, 0x0F, 0x70, 0xF2, 0x4E,       // pshufhw xmm6, xmm2, 0x4E
		0x0F, 0xC6, 0xFB, 0x8D,             // shufps xmm7, xmm3, 0x8D
		0x66, 0x0F, 0xC6, 0xF8, 0x01,       // shufpd xmm7, xmm0, 0x01
		0x0F, 0x14, 0xC1,                   // unpcklps xmm0, xmm1
		0x0F, 0x15, 0xD3,                   // unpckhps xmm2, xmm3
		0x66, 0x0F, 0x60, 0xE5,             // punpcklbw xmm4, xmm5
		0x66, 0x0F, 0x69, 0xF7,             // punpckhwd xmm6, xmm7
		0x0F, 0x50, 0xC4,                   // movmskps eax, xmm4
		0x66, 0x0F, 0x50, 0xCC,             // movmskpd ecx, xmm4
		0x66, 0x0F, 0xD7, 0xD4,             // pmovmskb edx, xmm4
		0x66, 0x0F, 0x73, 0xD4, 0x09,       // psrlq xmm4, 9
		0x66, 0x0F, 0x73, 0xF5, 0x0B,       // psllq xmm5, 11
		0x66, 0x0F, 0xC4, 0xEE, 0x05,       // pinsrw xmm5, esi, 5
		0x66, 0x0F, 0xC5, 0xFD, 0x05,       // pextrw edi, xmm5, 5
		0xF3, 0x0F, 0x7E, 0x43, 0x00,       // movq xmm0, [rbx]
		0x66, 0x0F, 0xD6, 0x43, 0x08,       // movq [rbx+8], xmm0
		0xF2, 0x0F, 0xF0, 0x4B, 0x01,       // lddqu xmm1, [rbx+1] (unaligned ok)
		0x0F, 0x54, 0xCA,                   // andps xmm1, xmm2
		0x0F, 0x55, 0xD3,                   // andnps xmm2, xmm3
		0x0F, 0x56, 0xDA,                   // orps xmm3, xmm2
		0xF4,
	];
	runJitVsInterp(code, (cpu, phys) => {
		cpu.regs[REG_RBX] = 0x20000n;
		cpu.regs[REG_RSI] = 0xCAFE1234n;
		for (let i = 0; i < 64; i++) phys.writeU8(0x20000n + BigInt(i), (i * 17 + 5) & 0xFF);
		setXmm128(cpu, 0, 0x3FF0000000000000n, 0x7FF8000000000000n);
		setXmm128(cpu, 1, 0x3FF0000000000000n, 0x4000000000000000n);
		setXmm128(cpu, 2, 0x3F800000BF800000n, 0x7FC0000040400000n);
		setXmm128(cpu, 3, 0x40000000BF800000n, 0x3F80000040800000n);
	}, { minJitInsns: 24, label: 'SSE compare/shuffle/mask/movq/lddqu' });
});

test('19. X64WasmJit packed SSE2/SSSE3/SSE4.1 integer, packed FP, and exact RCPPS table parity', () => {
	const code = [
		0x66, 0x0F, 0xDC, 0xC1,             // paddusb xmm0, xmm1
		0x66, 0x0F, 0xEC, 0xD3,             // paddsb xmm2, xmm3
		0x66, 0x0F, 0xD8, 0xC2,             // psubusb xmm0, xmm2
		0x66, 0x0F, 0xE8, 0xD9,             // psubsb xmm3, xmm1
		0x66, 0x0F, 0xD4, 0xC3,             // paddq xmm0, xmm3
		0x66, 0x0F, 0xFB, 0xD1,             // psubq xmm2, xmm1
		0x66, 0x0F, 0x63, 0xE5,             // packsswb xmm4, xmm5
		0x66, 0x0F, 0x67, 0xEE,             // packuswb xmm5, xmm6
		0x66, 0x0F, 0x6B, 0xF7,             // packssdw xmm6, xmm7
		0x66, 0x0F, 0x38, 0x2B, 0xFC,       // packusdw xmm7, xmm4
		0x66, 0x0F, 0x38, 0x38, 0xC1,       // pminsb xmm0, xmm1
		0x66, 0x0F, 0x38, 0x3A, 0xCA,       // pminuw xmm1, xmm2
		0x66, 0x0F, 0x38, 0x3B, 0xD3,       // pminud xmm2, xmm3
		0x66, 0x0F, 0x38, 0x3C, 0xDC,       // pmaxsb xmm3, xmm4
		0x66, 0x0F, 0x38, 0x3E, 0xE5,       // pmaxuw xmm4, xmm5
		0x66, 0x0F, 0x38, 0x3F, 0xEE,       // pmaxud xmm5, xmm6
		0x66, 0x0F, 0xE0, 0xC5,             // pavgb xmm0, xmm5
		0x66, 0x0F, 0xE3, 0xCE,             // pavgw xmm1, xmm6
		0x66, 0x0F, 0x38, 0x00, 0xD3,       // pshufb xmm2, xmm3
		0x0F, 0x53, 0xF0,                   // rcpps xmm6, xmm0 (test normal/zero/subnormal lanes below too)
		0x66, 0x0F, 0x58, 0xC1,             // addpd xmm0, xmm1
		0x66, 0x0F, 0x59, 0xD3,             // mulpd xmm2, xmm3
		0x0F, 0x5E, 0xD9,                   // divps xmm3, xmm1
		0x0F, 0x51, 0xE2,                   // sqrtps xmm4, xmm2
		0x0F, 0x5D, 0xEB,                   // minps xmm5, xmm3
		0x0F, 0x5F, 0xF4,                   // maxps xmm6, xmm4
		0xF4,
	];
	runJitVsInterp(code, (cpu) => {
		for (let r = 0; r < 8; r++) {
			setXmm128(cpu, r, BigInt(0x3F800001 + r * 0x01010101) * 0x100000001n, BigInt(0x40000001 + r * 0x02020202) * 0x100000001n);
		}
		setXmm128(cpu, 3, 0x8003020105040100n, 0xFF0E0D0C09080706n);
		setXmm128(cpu, 0, 0x3F80000040000000n, 0xBF00000041200000n);
		setXmm128(cpu, 1, 0x3FA000003F400000n, 0x3F80000040400000n);
		setXmm128(cpu, 2, 0x4080000040000000n, 0x4100000040400000n);
	}, { minJitInsns: 20, label: 'packed int/FP parity' });

	// Dedicated RCPPS test across tricky float32 edge values (0, -0, Inf, -Inf, subnormal, underflow)
	const rcpCode = [0x0F, 0x53, 0xC1, 0x0F, 0x53, 0xD3, 0xF4]; // rcpps xmm0, xmm1; rcpps xmm2, xmm3; hlt
	runJitVsInterp(rcpCode, (cpu) => {
		setXmm128(cpu, 1, 0x8000000000000000n, 0xFF8000007F800000n); // +0, -0, +Inf, -Inf
		setXmm128(cpu, 3, 0x7F7FFFFF00000001n, 0x3FAAAAABBF800001n); // subnormal, max normal, -1.0000001, 1.3333334
	}, { minJitInsns: 2, label: 'RCPPS Ryzen table edge parity' });
});

test('20. X64WasmJit 256-bit L=1 YMM VEX execution matches interpreter bit-for-bit', () => {
	const code = [
		0xC5, 0xFC, 0x10, 0x07,             // vmovups ymm0, [rdi]
		0xC5, 0xFD, 0x6F, 0x4F, 0x20,       // vmovdqa ymm1, [rdi+32]
		0xC5, 0xFD, 0x74, 0xD1,             // vpcmpeqb ymm2, ymm0, ymm1
		0xC5, 0xFD, 0xD7, 0xC2,             // vpmovmskb eax, ymm2
		0xC5, 0xF5, 0xDB, 0xDA,             // vpand ymm3, ymm1, ymm2
		0xC5, 0xED, 0xDF, 0xE0,             // vpandn ymm4, ymm2, ymm0
		0xC5, 0xFD, 0x70, 0xE8, 0x1B,       // vpshufd ymm5, ymm0, 0x1B
		0xC4, 0xE2, 0x55, 0x00, 0xF1,       // vpshufb ymm6, ymm5, ymm1
		0xC4, 0xE3, 0x75, 0x18, 0xF8, 0x01, // vinsertf128 ymm7, ymm1, xmm0, 1
		0xC4, 0xE3, 0x7D, 0x19, 0xFB, 0x01, // vextractf128 xmm3, ymm7, 1 (clears ymm3.hi)
		0xC4, 0xE2, 0x7D, 0x58, 0x47, 0x40, // vpbroadcastd ymm0, [rdi+64]
		0xC4, 0xE2, 0x7D, 0x1A, 0x0F,       // vbroadcastf128 ymm1, [rdi]
		0xC5, 0xFE, 0x7F, 0x47, 0x60,       // vmovdqu [rdi+96], ymm0
		0xC5, 0xF8, 0x77,                   // vzeroupper
		0xF4,
	];
	const { jit, interp } = runJitVsInterp(code, (cpu, phys) => {
		cpu.regs[REG_RDI] = 0x20000n;
		for (let i = 0; i < 80; i++) phys.writeU8(0x20000n + BigInt(i), (i * 11 + 3) & 0xFF);
		for (let i = 0; i < 16; i++) phys.writeU8(0x20000n + 32n + BigInt(i), (i * 11 + 3) & 0xFF);
	}, { avx: true, minJitInsns: 14, label: 'AVX 256-bit YMM' });
	for (let off = 96n; off < 128n; off += 8n) {
		assert.equal(jit.phys.readU64(0x20000n + off), interp.phys.readU64(0x20000n + off));
	}

	// Test VZEROALL separately
	runJitVsInterp([0xC5, 0xFC, 0x77, 0xF4], (cpu) => {
		for (let r = 0; r < 16; r++) {
			setXmm128(cpu, r, 0x1111n, 0x2222n);
			cpu.ymmHi.fill(0xAA, r * 16, r * 16 + 16);
		}
	}, { avx: true, xmmCount: 16, minJitInsns: 1, label: 'VZEROALL' });
});

test('21. X64WasmJit AES-NI (legacy and VEX) matches interpreter bit-for-bit including #GP alignment fault', () => {
	const code = [
		0x66, 0x0F, 0x38, 0xDC, 0xC1,       // aesenc xmm0, xmm1
		0x66, 0x0F, 0x38, 0xDD, 0xC2,       // aesenclast xmm0, xmm2
		0x66, 0x0F, 0x38, 0xDB, 0xDA,       // aesimc xmm3, xmm2
		0x66, 0x0F, 0x38, 0xDE, 0xDB,       // aesdec xmm3, xmm3
		0x66, 0x0F, 0x38, 0xDF, 0xDA,       // aesdeclast xmm3, xmm2
		0x66, 0x0F, 0x3A, 0xDF, 0xE1, 0x01, // aeskeygenassist xmm4, xmm1, 1
		0xC4, 0xE2, 0x71, 0xDC, 0xE8,       // vaesenc xmm5, xmm1, xmm0
		0xC4, 0xE2, 0x71, 0xDD, 0xF2,       // vaesenclast xmm6, xmm1, xmm2
		0xC4, 0xE2, 0x71, 0xDE, 0xFA,       // vaesdec xmm7, xmm1, xmm2
		0xC4, 0xE2, 0x79, 0xDB, 0x47, 0x01, // vaesimc xmm0, [rdi+1] (VEX allows unaligned mem)
		0xC4, 0xE3, 0x79, 0xDF, 0xCA, 0x02, // vaeskeygenassist xmm1, xmm2, 2
		0xF4,
	];
	runJitVsInterp(code, (cpu, phys) => {
		cpu.regs[REG_RDI] = 0x20000n;
		for (let i = 0; i < 32; i++) phys.writeU8(0x20000n + BigInt(i), (i * 29 + 7) & 0xFF);
		setXmm128(cpu, 0, 0x3322110077665544n, 0xBBAA9988FFEEDDCCn);
		setXmm128(cpu, 1, 0x0001020304050607n, 0x08090A0B0C0D0E0Fn);
		setXmm128(cpu, 2, 0x1020304050607080n, 0x90A0B0C0D0E0F000n);
		setXmm128(cpu, 3, 0x0F1E2D3C4B5A6978n, 0x8796A5B4C3D2E1F0n);
		for (let r = 0; r < 8; r++) cpu.ymmHi.fill(0x5A, r * 16, r * 16 + 16);
	}, { avx: true, minJitInsns: 11, label: 'AES-NI parity' });

	// Unaligned legacy AESENC [rdi+1] must fault with #GP(0)
	runJitVsInterp([0x66, 0x0F, 0x38, 0xDC, 0x47, 0x01, 0xF4], (cpu) => {
		cpu.regs[REG_RDI] = 0x20000n;
	}, { rethrow: true, label: 'legacy AESENC unaligned #GP' });
});

test('22. X64WasmJit IMUL (0xF7 /5) and IDIV (0xF7 /7) 32-bit/64-bit parity and #DE fault', () => {
	const code = [
		0xF7, 0xEB,                         // imul ebx (32-bit signed mul, edx:eax, sets CF/OF if overflow)
		0x48, 0xF7, 0xE9,                   // imul rcx (64-bit signed mul, rdx:rax)
		0xB8, 0x9B, 0xFF, 0xFF, 0xFF,       // mov eax, -101
		0x99,                               // cdq
		0xBF, 0x07, 0x00, 0x00, 0x00,       // mov edi, 7
		0xF7, 0xFF,                         // idiv edi (32-bit signed div: eax=-14, edx=-3)
		0x48, 0xC7, 0xC0, 0xE7, 0xFF, 0xFF, 0xFF, // mov rax, -25
		0x48, 0x99,                         // cqo
		0x48, 0xF7, 0xFF,                   // idiv rdi (64-bit signed div: rax=-3, rdx=-4)
		0xF4,
	];
	runJitVsInterp(code, (cpu) => {
		cpu.regs[REG_RAX] = 0xFFFFFF9Cn; // -100
		cpu.regs[REG_RBX] = 50000000n; // 32-bit mul overflows signed i32 -> CF=OF=1
		cpu.regs[REG_RCX] = 0x1000000012345678n;
	}, { minJitInsns: 9, label: 'IMUL/IDIV parity' });

	// 32-bit IDIV overflow (INT_MIN / -1) -> #DE (vector 0)
	runJitVsInterp([0xF7, 0xF9, 0xF4], (cpu) => {
		cpu.regs[REG_RAX] = 0x80000000n;
		cpu.regs[REG_RDX] = 0xFFFFFFFFn;
		cpu.regs[REG_RCX] = 0xFFFFFFFFn;
	}, { rethrow: true, label: 'IDIV #DE parity' });
});

test('23. X64WasmJit system/GPR batch (MOV sreg, CR0/2/3/4, RDMSR, VERR/VERW, ENDBR64, RDPID, RDRAND/RDSEED)', () => {
	const code = [
		0xF3, 0x0F, 0x1E, 0xFA,             // endbr64 (0F 1E HINT_NOP)
		0x0F, 0x1F, 0x44, 0x00, 0x00,       // nop dword ptr [rax+rax]
		0x8C, 0xD8,                         // mov eax, ds
		0x66, 0x8C, 0xE3,                   // mov bx, fs
		0x8C, 0x57, 0x00,                   // mov [rdi], ss
		0x0F, 0x20, 0xC1,                   // mov rcx, cr0
		0x0F, 0x20, 0xD2,                   // mov rdx, cr2
		0x0F, 0x20, 0xDC,                   // mov rsp, cr3 (save in rsi next)
		0x48, 0x89, 0xE6,                   // mov rsi, rsp
		0x0F, 0x20, 0xE5,                   // mov rbp, cr4
		0x49, 0x0F, 0x22, 0xD7,             // mov cr2, r15
		0x41, 0x0F, 0x22, 0xDC,             // mov cr3, r12
		0x4D, 0x89, 0xE0,                   // mov r8, r12 (reads cr3 below to confirm)
		0x41, 0x0F, 0x20, 0xD9,             // mov r9, cr3
		0xB9, 0x01, 0x01, 0x00, 0xC0,       // mov ecx, 0xC0000101 (IA32_GS_BASE)
		0x0F, 0x32,                         // rdmsr -> rdx:rax
		0x4D, 0x31, 0xD2,                   // xor r10, r10
		0xB8, 0x10, 0x00, 0x00, 0x00,       // mov eax, 0x10 (GDT data descriptor)
		0x0F, 0x00, 0xE8,                   // verw ax -> ZF=1
		0x0F, 0x94, 0xC3,                   // setz bl
		0xF3, 0x41, 0x0F, 0xC7, 0xFB,       // rdpid r11
		0xF4,
	];
	const { jit, interp } = runJitVsInterp(code, (cpu, phys) => {
		cpu.ds = 0x2B;
		cpu.fs = 0x53;
		cpu.ss = 0x18;
		cpu.cr2 = 0xDEAD0000n;
		cpu.msr.gsBase = 0xFFFFF80012345678n;
		cpu.msr.tscAux = 0x123456789ABCDEF0n;
		cpu.regs[REG_RDI] = 0x20000n;
		cpu.regs[REG_R12] = cpu.cr3; // keep valid identity PML4 across MOV CR3
		cpu.regs[REG_R15] = 0xCAFEBABEn;
		cpu.regs[REG_RBX] = 0x1122334455667788n;
		// GDT at 0x4000 with entry 0x10 = writable data segment (S=1, type=2, DPL=0, P=1)
		cpu.gdtr.base = 0x4000n;
		cpu.gdtr.limit = 0x2F;
		phys.writeU64(0x4010n, 0x00CF92000000FFFFn);
	}, { minJitInsns: 20, label: 'system/GPR batch' });
	assert.equal(jit.phys.readU16(0x20000n), interp.phys.readU16(0x20000n));
	assert.equal(jit.cpu.cr2, interp.cpu.cr2);

	// RDRAND r32 / RDSEED r64: check CF=1, OF=SF=ZF=AF=PF=0, 32-bit zero extension
	const physR = new SimplePhysMemory(16 * 1024 * 1024);
	const cpuR = new X64Engine(physR);
	setupIdentity4LevelPaging(physR, cpuR);
	cpuR.jit.hotThreshold = 1;
	physR.loadBytes(0x10000n, [
		0x0F, 0xC7, 0xF0,                   // rdrand eax (clears upper 32 bits of RAX)
		0x48, 0x0F, 0xC7, 0xF8,             // rdseed rax
		0xF4,
	]);
	cpuR.rip = 0x10000n;
	cpuR.regs[REG_RAX] = 0xFFFFFFFF00000000n;
	cpuR.rflags = 0x8D6n; // OF=SF=ZF=AF=PF=1, CF=0 initially
	cpuR.run(10);
	assert.equal(cpuR.jit.getStats().jitInstructions, 2);
	assert.equal(cpuR.rflags & 0x8D5n, 0x001n, 'Expected CF=1 and OF=SF=ZF=AF=PF=0 after RDSEED');
});

test('24. X64WasmJit keeps origCr8 in sync after mid-burst CR8 lowering before CLI + CR8=0 exit', () => {
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	setupIdentity4LevelPaging(phys, cpu);
	cpu.jit.hotThreshold = 1;
	// Disable tail-call chaining so the burst loop observes block 2 lowering CR8 0xD -> 2 with IF=1.
	cpu.jit.funcTable = null;
	cpu.jit.hasPendingIrq = () => false;

	// Block 1 (0x10000): raise CR8 to 0xD, jump to Block 2 (0x10100)
	phys.loadBytes(0x10000n, [
		0xB9, 0x0D, 0x00, 0x00, 0x00,       // mov ecx, 0x0D
		0x44, 0x0F, 0x22, 0xC1,             // mov cr8, rcx
		0xE9, 0xF2, 0x00, 0x00, 0x00,       // jmp 0x10100 (rel = 0x10100 - 0x1000E = 0xF2)
	]);
	// Block 2 (0x10100): lower CR8 0xD -> 2 with IF=1, jump to Block 3 (0x10200)
	phys.loadBytes(0x10100n, [
		0xB9, 0x02, 0x00, 0x00, 0x00,       // mov ecx, 2
		0x44, 0x0F, 0x22, 0xC1,             // mov cr8, rcx
		0xE9, 0xF2, 0x00, 0x00, 0x00,       // jmp 0x10200
	]);
	// Block 3 (0x10200): cli (IF=0), lower CR8 2 -> 0 (matches entry origCr8=0), hlt
	phys.loadBytes(0x10200n, [
		0xFA,                               // cli
		0x31, 0xC9,                         // xor ecx, ecx
		0x44, 0x0F, 0x22, 0xC1,             // mov cr8, rcx
		0xF4,                               // hlt
	]);

	cpu.rip = 0x10000n;
	cpu.cr8 = 0n;
	cpu.rflags = 0x202n; // IF=1
	const ran = cpu.jit.tryExecuteBurst(100);
	assert.equal(ran >= 7, true, `Expected burst to run all 3 blocks, ran=${ran}`);
	assert.equal(cpu.rip, 0x10207n, 'Expected stop at HLT in Block 3');
	assert.equal(cpu.rflags & 0x200n, 0n, 'Expected IF=0 after CLI');
	assert.equal(cpu.cr8, 0n, 'Expected final eng.cr8=0 after mid-burst 0->0xD->2->0 transition');
});

test('25. X64WasmJit caps funcTable without growing past 1024, executes overflow blocks, and recycles slots on clearCache', () => {
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	setupIdentity4LevelPaging(phys, cpu);
	cpu.jit.hotThreshold = 1;

	const initLen = cpu.jit.funcTable ? cpu.jit.funcTable.length : 0;
	const blockCount = 1200;
	const baseAddr = 0x20000n;
	for (let i = 0; i < blockCount; i++) {
		const addr = baseAddr + BigInt(i * 16);
		// mov eax, imm32; hlt
		phys.loadBytes(addr, [
			0xB8, i & 0xFF, (i >>> 8) & 0xFF, (i >>> 16) & 0xFF, (i >>> 24) & 0xFF,
			0xF4,
		]);
	}

	// Execute all 1200 distinct blocks, exceeding the 1023 usable funcTable slots.
	for (let i = 0; i < blockCount; i++) {
		cpu.rip = baseAddr + BigInt(i * 16);
		cpu.regs[REG_RAX] = 0xDEADBEEFn;
		const ran = cpu.jit.tryExecuteBurst(4);
		assert.equal(ran >= 1, true, `Expected block ${i} to run in JIT`);
		assert.equal(cpu.regs[REG_RAX], BigInt(i), `Expected block ${i} to set RAX=${i}`);
	}

	if (cpu.jit.funcTable !== null) {
		assert.equal(cpu.jit.funcTable.length, initLen, 'Expected funcTable not to grow past initial cap');
		assert.equal(initLen <= 1024, true, `Expected funcTable cap <= 1024, got ${initLen}`);
		assert.equal(cpu.jit.blocks.size, blockCount, 'Expected all 1200 blocks cached');
		let tableBacked = 0;
		let overflow = 0;
		for (const b of cpu.jit.blocks.values()) {
			if (b.tableIdx > 0) tableBacked++;
			else overflow++;
		}
		assert.equal(tableBacked, initLen - 1, `Expected ${initLen - 1} table-backed blocks, got ${tableBacked}`);
		assert.equal(overflow, blockCount - (initLen - 1), 'Expected overflow blocks with tableIdx=0');

		// Verify clearCache releases all table slots and subsequent compiles recycle them without growth.
		cpu.jit.clearCache();
		assert.equal(cpu.jit.freeTableSlots.length, initLen - 1, 'Expected all table slots returned to freeTableSlots');
		cpu.rip = baseAddr;
		cpu.regs[REG_RAX] = 0xCAFEBABEn;
		assert.equal(cpu.jit.tryExecuteBurst(4) >= 1, true);
		assert.equal(cpu.regs[REG_RAX], 0n);
		assert.equal(cpu.jit.freeTableSlots.length, initLen - 2, 'Expected recycled slot consumed after clearCache');
		assert.equal(cpu.jit.funcTable.length, initLen, 'Expected funcTable length unchanged after recycle');
	}
});

