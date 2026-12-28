import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	X64Engine,
	SimplePhysMemory,
	X64Fault,
	execCpuid,
	CR0_PE,
	CR0_PG,
	CR0_WP,
	CR4_PAE,
	CR4_PGE,
	EFER_SCE,
	EFER_LME,
	EFER_LMA,
	EFER_NXE,
	PTE_P,
	PTE_RW,
	PTE_US,
	PTE_PS,
	PTE_G,
	PTE_A,
	PTE_D,
	PTE_NX,
	MSR_IA32_EFER,
	MSR_IA32_STAR,
	MSR_IA32_LSTAR,
	MSR_IA32_FMASK,
	MSR_IA32_FS_BASE,
	MSR_IA32_GS_BASE,
	MSR_IA32_KERNEL_GS_BASE,
	MSR_IA32_TSC_AUX,
	VEC_GP,
	VEC_PF,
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
	REG_R15,
	FLAG_IF,
} from './x64.ts';

function readBrandString() {
	const chunks = [];
	for (const leaf of [0x80000002, 0x80000003, 0x80000004]) {
		const res = execCpuid(leaf);
		for (const reg of [res.eax, res.ebx, res.ecx, res.edx]) {
			for (let i = 0; i < 4; i++) {
				const ch = (reg >>> (i * 8)) & 0xFF;
				if (ch !== 0) chunks.push(String.fromCharCode(ch));
			}
		}
	}
	return chunks.join('');
}

function setupIdentity4Level(phys, pml4Phys, pdptPhys, pdPhys, ptPhys) {
	// Map 0x00000000 .. 0x00200000 (2 MiB) via 4 KiB pages (512 PTEs)
	phys.writeU64(pml4Phys, pdptPhys | PTE_P | PTE_RW | PTE_US);
	phys.writeU64(pdptPhys, pdPhys | PTE_P | PTE_RW | PTE_US);
	phys.writeU64(pdPhys, ptPhys | PTE_P | PTE_RW | PTE_US);
	for (let i = 0n; i < 512n; i++) {
		phys.writeU64(ptPhys + i * 8n, (i << 12n) | PTE_P | PTE_RW | PTE_US);
	}
}

test('1. CPUID extended leaves (LM, NX, SYSCALL, brand string) and RDMSR/WRMSR', () => {
	const leaf0 = execCpuid(0);
	assert.equal(leaf0.eax, 7);

	const leaf1 = execCpuid(1);
	assert.notEqual(leaf1.edx & (1 << 6), 0, 'PAE');
	assert.notEqual(leaf1.edx & (1 << 25), 0, 'SSE');
	assert.notEqual(leaf1.edx & (1 << 26), 0, 'SSE2');
	assert.notEqual(leaf1.ecx & (1 << 0), 0, 'SSE3');
	assert.notEqual(leaf1.ecx & (1 << 19), 0, 'SSE4.1');
	assert.notEqual(leaf1.ecx & (1 << 20), 0, 'SSE4.2');

	const ext0 = execCpuid(0x80000000);
	assert.equal(ext0.eax, 0x80000008);

	const ext1 = execCpuid(0x80000001);
	assert.notEqual(ext1.edx & (1 << 11), 0, 'SYSCALL/SYSRET');
	assert.notEqual(ext1.edx & (1 << 20), 0, 'NX');
	assert.notEqual(ext1.edx & (1 << 26), 0, 'Page1GB');
	assert.notEqual(ext1.edx & (1 << 27), 0, 'RDTSCP');
	assert.notEqual(ext1.edx & (1 << 29), 0, 'LM');

	const ext8 = execCpuid(0x80000008);
	assert.equal(ext8.eax & 0xFF, 40, '40-bit physical address');
	assert.equal((ext8.eax >>> 8) & 0xFF, 48, '48-bit virtual address');
	assert.equal(readBrandString(), 'vibeDOS x86-64 Virtual CPU');

	// Verify CPUID, WRMSR, RDMSR instructions in Long Mode (flat physical with PG=0)
	const phys = new SimplePhysMemory(1024 * 1024);
	const cpu = new X64Engine(phys);
	cpu.cr0 = CR0_PE; // PG=0 so virtual == physical for this test
	cpu.syncMmu();

	// Code at 0x1000:
	//   MOV EAX, 0x80000001      ; B8 01 00 00 80
	//   CPUID                    ; 0F A2
	//   MOV ECX, 0xC0000100      ; B9 00 01 00 C0 (IA32_FS_BASE)
	//   MOV EAX, 0xCAFEBABE      ; B8 BE BA FE CA
	//   MOV EDX, 0x00007FFF      ; BA FF 7F 00 00
	//   WRMSR                    ; 0F 30
	//   XOR EAX, EAX             ; 31 C0
	//   XOR EDX, EDX             ; 31 D2
	//   RDMSR                    ; 0F 32
	//   MOV ECX, 0xC0000080      ; B9 80 00 00 C0 (IA32_EFER)
	//   RDMSR                    ; 0F 32 -> RAX/RDX gets EFER
	//   HLT                      ; F4
	const code = [
		0xB8, 0x01, 0x00, 0x00, 0x80,
		0x0F, 0xA2,
		0x41, 0x89, 0xD0, // MOV R8D, EDX (save CPUID EDX)
		0xB9, 0x00, 0x01, 0x00, 0xC0,
		0xB8, 0xBE, 0xBA, 0xFE, 0xCA,
		0xBA, 0xFF, 0x7F, 0x00, 0x00,
		0x0F, 0x30,
		0x31, 0xC0,
		0x31, 0xD2,
		0x0F, 0x32,
		0x49, 0x89, 0xC1, // MOV R9, RAX
		0x49, 0x89, 0xD2, // MOV R10, RDX
		0xB9, 0x80, 0x00, 0x00, 0xC0,
		0x0F, 0x32,
		0xF4,
	];
	phys.loadBytes(0x1000n, code);
	cpu.rip = 0x1000n;
	cpu.run(100);

	assert.equal(cpu.halted, true);
	assert.notEqual(cpu.getReg32(REG_R8) & (1 << 29), 0, 'CPUID LM bit via instruction');
	assert.equal(cpu.msr.fsBase, 0x00007FFFCAFEBABEn);
	assert.equal(cpu.getReg64(REG_R9), 0xCAFEBABEn);
	assert.equal(cpu.getReg64(REG_R10), 0x7FFFn);
	assert.equal(cpu.getReg64(REG_RAX), cpu.msr.efer);
});

test('2. 4-level paging: 4 KiB, 2 MiB, 1 GiB pages, canonical #GP, and #PF checks', () => {
	const phys = new SimplePhysMemory(16 * 1024 * 1024);
	const cpu = new X64Engine(phys);

	const pml4 = 0x10000n;
	const pdpt = 0x11000n;
	const pd = 0x12000n;
	const pt = 0x13000n;

	// PML4[0] -> pdpt (present, rw, user)
	phys.writeU64(pml4 + 0n * 8n, pdpt | PTE_P | PTE_RW | PTE_US);

	// PDPT[0] -> pd (for 4 KiB and 2 MiB tests)
	phys.writeU64(pdpt + 0n * 8n, pd | PTE_P | PTE_RW | PTE_US);
	// PDPT[1] -> 1 GiB page at physical 0x00000000 (mapped at vaddr 0x40000000..0x7FFFFFFF)
	phys.writeU64(pdpt + 1n * 8n, 0x00000000n | PTE_P | PTE_RW | PTE_US | PTE_PS);

	// PD[0] -> pt (4 KiB pages)
	phys.writeU64(pd + 0n * 8n, pt | PTE_P | PTE_RW | PTE_US);
	// PD[1] -> 2 MiB page at physical 0x00400000 (mapped at vaddr 0x00200000..0x003FFFFF)
	phys.writeU64(pd + 1n * 8n, 0x00400000n | PTE_P | PTE_RW | PTE_US | PTE_PS | PTE_G);

	// PT[0]: 4 KiB RWX user page -> phys 0x00050000
	phys.writeU64(pt + 0n * 8n, 0x00050000n | PTE_P | PTE_RW | PTE_US);
	// PT[1]: 4 KiB RO page -> phys 0x00051000
	phys.writeU64(pt + 1n * 8n, 0x00051000n | PTE_P | PTE_US);
	// PT[2]: 4 KiB NX page -> phys 0x00052000
	phys.writeU64(pt + 2n * 8n, 0x00052000n | PTE_P | PTE_RW | PTE_US | PTE_NX);
	// PT[3]: Supervisor-only page -> phys 0x00053000
	phys.writeU64(pt + 3n * 8n, 0x00053000n | PTE_P | PTE_RW);

	cpu.cr0 = CR0_PE | CR0_PG | CR0_WP;
	cpu.cr3 = pml4;
	cpu.cr4 = CR4_PAE | CR4_PGE;
	cpu.msr.efer = EFER_LME | EFER_LMA | EFER_NXE;
	cpu.syncMmu();

	// 4 KiB translation + A/D bits
	assert.equal(cpu.mmu.translate(0x00000123n, 'read', 3), 0x00050123n);
	assert.notEqual(phys.readU64(pt) & PTE_A, 0n, 'Accessed bit set');
	assert.equal(phys.readU64(pt) & PTE_D, 0n, 'Dirty bit still clear on read');
	assert.equal(cpu.mmu.translate(0x00000123n, 'write', 3), 0x00050123n);
	assert.notEqual(phys.readU64(pt) & PTE_D, 0n, 'Dirty bit set on write even after TLB hit');

	// 2 MiB page translation
	assert.equal(cpu.mmu.translate(0x00234567n, 'read', 3), 0x00434567n);

	// 1 GiB page translation
	assert.equal(cpu.mmu.translate(0x40ABCDEEn, 'read', 3), 0x00ABCDEEn);

	// Non-canonical address raises #GP(0)
	assert.throws(
		() => cpu.mmu.translate(0x0001000000000000n, 'read', 0),
		(err) => err instanceof X64Fault && err.vector === VEC_GP && err.errorCode === 0
	);

	// Unmapped page raises #PF with P=0
	assert.throws(
		() => cpu.mmu.translate(0x00009000n, 'read', 3),
		(err) => err instanceof X64Fault && err.vector === VEC_PF && err.errorCode === 4 && err.cr2 === 0x9000n
	);

	// Write-protected page raises #PF with P=1, W=1 even in Ring 0 because CR0.WP=1
	assert.throws(
		() => cpu.mmu.translate(0x00001000n, 'write', 0),
		(err) => err instanceof X64Fault && err.vector === VEC_PF && err.errorCode === 3 && err.cr2 === 0x1000n
	);

	// NX page raises #PF on exec with P=1, I/D=1 (bit 4)
	assert.throws(
		() => cpu.mmu.translate(0x00002000n, 'exec', 0),
		(err) => err instanceof X64Fault && err.vector === VEC_PF && err.errorCode === (1 | 16) && err.cr2 === 0x2000n
	);

	// Supervisor page accessed from Ring 3 raises #PF with P=1, U=1
	assert.throws(
		() => cpu.mmu.translate(0x00003000n, 'read', 3),
		(err) => err instanceof X64Fault && err.vector === VEC_PF && err.errorCode === (1 | 4) && err.cr2 === 0x3000n
	);

	// TLB flush respects global bit when CR4.PGE=1, invlpg clears it
	phys.writeU64(pd + 1n * 8n, 0n); // unmap 2 MiB page in memory
	cpu.mmu.flushTlb(false); // non-global flush keeps PTE_G entry
	assert.equal(cpu.mmu.translate(0x00234567n, 'read', 3), 0x00434567n);
	cpu.mmu.invlpg(0x00234567n);
	assert.throws(
		() => cpu.mmu.translate(0x00234567n, 'read', 3),
		(err) => err instanceof X64Fault && err.vector === VEC_PF
	);
});

test('3. 64-bit Long Mode execution: ALU, IMUL/IDIV, MOV imm64, MOVSXD, 32-bit zero-ext, RIP-rel, REP MOVSQ, CMOVcc', () => {
	const phys = new SimplePhysMemory(4 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	setupIdentity4Level(phys, 0x10000n, 0x11000n, 0x12000n, 0x13000n);
	cpu.cr3 = 0x10000n;
	cpu.syncMmu();

	// Place test data at 0x2000 and source buffer at 0x3000
	phys.writeU64(0x2000n, 0x1122334455667788n);
	phys.writeU64(0x3000n, 0xAAAAAAAAAAAAAAAAn);
	phys.writeU64(0x3008n, 0xBBBBBBBBBBBBBBBBn);
	phys.writeU64(0x3010n, 0xCCCCCCCCCCCCCCCCn);

	// Program at 0x1000:
	const code = [];
	const emit = (...bytes) => code.push(...bytes);
	const emitU32 = (v) => emit(v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF);
	const emitU64 = (v) => {
		emitU32(Number(v & 0xFFFFFFFFn));
		emitU32(Number((v >> 32n) & 0xFFFFFFFFn));
	};

	// 1) MOV R8, 0x0123456789ABCDEF (49 B8 imm64)
	emit(0x49, 0xB8); emitU64(0x0123456789ABCDEFn);
	// 2) 32-bit write zero-extends: MOV R8D, 0x00001234 (41 B8 imm32) -> R8 = 0x1234
	//    Save original R8 in R9 first: MOV R9, R8 (4D 89 C1)
	emit(0x4D, 0x89, 0xC1);
	emit(0x41, 0xB8); emitU32(0x00001234);

	// 3) MOVSXD R10, EAX with EAX = 0xFFFFFFF6 (-10)
	emit(0xB8); emitU32(0xFFFFFFF6);
	emit(0x4C, 0x63, 0xD0); // MOVSXD R10, EAX -> 0xFFFFFFFFFFFFFFF6

	// 4) 64-bit signed IMUL + IDIV:
	//    RAX = -1000000000000 (-1e12), RCX = 7
	//    IMUL RCX -> RDX:RAX = -7e12
	//    IDIV RBX (RBX = 1000) -> RAX = -7e9, RDX = 0
	emit(0x48, 0xB8); emitU64((-1000000000000n) & 0xFFFFFFFFFFFFFFFFn);
	emit(0x48, 0xC7, 0xC1); emitU32(7);
	emit(0x48, 0xF7, 0xE9); // IMUL RCX (RDX:RAX = RAX * RCX)
	emit(0x48, 0xC7, 0xC3); emitU32(1000);
	emit(0x48, 0xF7, 0xFB); // IDIV RBX -> RAX = -7000000000, RDX = 0
	emit(0x49, 0x89, 0xC3); // MOV R11, RAX

	// 5) RIP-relative LEA & MOV from 0x2000:
	//    LEA R12, [RIP + disp32]
	const leaNext = 0x1000 + code.length + 7;
	emit(0x4C, 0x8D, 0x25); emitU32((0x2000 - leaNext) >>> 0);
	//    MOV R15, [RIP + disp32]
	const movNext = 0x1000 + code.length + 7;
	emit(0x4C, 0x8B, 0x3D); emitU32((0x2000 - movNext) >>> 0);

	// 6) CMOVcc: CMP R8, 0x1234 -> ZF=1; CMOVE RAX, R9
	emit(0x49, 0x81, 0xF8); emitU32(0x1234);
	emit(0x49, 0x0F, 0x44, 0xC1); // CMOVE RAX, R9

	// 7) REP MOVSQ: copy 3 qwords from 0x3000 to 0x4000
	emit(0x48, 0xC7, 0xC6); emitU32(0x3000); // MOV RSI, 0x3000
	emit(0x48, 0xC7, 0xC7); emitU32(0x4000); // MOV RDI, 0x4000
	emit(0x48, 0xC7, 0xC1); emitU32(3);      // MOV RCX, 3
	emit(0xF3, 0x48, 0xA5);                  // REP MOVSQ

	// HLT
	emit(0xF4);

	phys.loadBytes(0x1000n, code);
	cpu.rip = 0x1000n;
	cpu.regs[REG_RSP] = 0x8000n;
	cpu.run(500);

	assert.equal(cpu.halted, true);
	assert.equal(cpu.getReg64(REG_R8), 0x1234n, '32-bit write zero-extends upper 32 bits');
	assert.equal(cpu.getReg64(REG_R9), 0x0123456789ABCDEFn, 'MOV r64, imm64');
	assert.equal(cpu.getReg64(REG_R10), 0xFFFFFFFFFFFFFFF6n, 'MOVSXD sign-extension');
	assert.equal(cpu.getReg64(REG_R11), (-7000000000n) & 0xFFFFFFFFFFFFFFFFn, '64-bit IMUL + IDIV');
	assert.equal(cpu.getReg64(REG_R12), 0x2000n, 'RIP-relative LEA');
	assert.equal(cpu.getReg64(REG_R15), 0x1122334455667788n, 'RIP-relative MOV');
	assert.equal(cpu.getReg64(REG_RAX), 0x0123456789ABCDEFn, 'CMOVE taken');
	assert.equal(cpu.getReg64(REG_RCX), 0n, 'REP MOVSQ RCX decremented to 0');
	assert.equal(phys.readU64(0x4000n), 0xAAAAAAAAAAAAAAAAn);
	assert.equal(phys.readU64(0x4008n), 0xBBBBBBBBBBBBBBBBn);
	assert.equal(phys.readU64(0x4010n), 0xCCCCCCCCCCCCCCCCn);
});

test('4. SYSCALL -> Ring 0 handler -> SWAPGS -> SYSRETQ back to Ring 3', () => {
	const phys = new SimplePhysMemory(4 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	setupIdentity4Level(phys, 0x10000n, 0x11000n, 0x12000n, 0x13000n);
	cpu.cr3 = 0x10000n;
	cpu.syncMmu();

	// Configure SYSCALL/SYSRET MSRs:
	// STAR[47:32] = 0x0008 (kernel CS=0x08, SS=0x10)
	// STAR[63:48] = 0x0018 (user 64-bit CS=(0x18+16)|3=0x2B, SS=(0x18+8)|3=0x23)
	cpu.msr.write(MSR_IA32_STAR, (0x0018n << 48n) | (0x0008n << 32n));
	cpu.msr.write(MSR_IA32_LSTAR, 0x5000n);
	cpu.msr.write(MSR_IA32_FMASK, FLAG_IF);
	cpu.msr.write(MSR_IA32_GS_BASE, 0x0000111100000000n);
	cpu.msr.write(MSR_IA32_KERNEL_GS_BASE, 0x0000222200000000n);

	// Store kernel magic value at 0x6000 (GS-relative offset 0x0000 when gsBase=0x6000)
	cpu.msr.write(MSR_IA32_KERNEL_GS_BASE, 0x6000n);
	phys.writeU64(0x6000n, 0xDEADBEEFCAFEBABEn);

	// Ring 3 user code at 0x2000:
	//   MOV RAX, 42      ; 48 C7 C0 2A 00 00 00
	//   SYSCALL          ; 0F 05
	//   ADD RAX, 1       ; 48 83 C0 01
	//   (stop here by stepping exact count; HLT would #GP in Ring 3)
	const userCode = [
		0x48, 0xC7, 0xC0, 0x2A, 0x00, 0x00, 0x00,
		0x0F, 0x05,
		0x48, 0x83, 0xC0, 0x01,
	];
	phys.loadBytes(0x2000n, userCode);

	// Ring 0 syscall handler at 0x5000:
	//   SWAPGS               ; 0F 01 F8
	//   MOV RDX, GS:[0]      ; 65 48 8B 14 25 00 00 00 00
	//   ADD RAX, 100         ; 48 83 C0 64
	//   SWAPGS               ; 0F 01 F8
	//   SYSRETQ              ; 48 0F 07
	const kernelCode = [
		0x0F, 0x01, 0xF8,
		0x65, 0x48, 0x8B, 0x14, 0x25, 0x00, 0x00, 0x00, 0x00,
		0x48, 0x83, 0xC0, 0x64,
		0x0F, 0x01, 0xF8,
		0x48, 0x0F, 0x07,
	];
	phys.loadBytes(0x5000n, kernelCode);

	// Start in Ring 3 with IF=1
	cpu.cpl = 3;
	cpu.cs = 0x2B;
	cpu.ss = 0x23;
	cpu.rflags = 0x2n | FLAG_IF;
	cpu.rip = 0x2000n;

	// Step MOV RAX, 42 and SYSCALL
	cpu.step();
	cpu.step();
	assert.equal(cpu.cpl, 0, 'Entered Ring 0');
	assert.equal(cpu.cs, 0x08);
	assert.equal(cpu.ss, 0x10);
	assert.equal(cpu.rip, 0x5000n);
	assert.equal(cpu.getReg64(REG_RCX), 0x2009n, 'Return RIP saved in RCX');
	assert.equal((cpu.rflags & FLAG_IF), 0n, 'IF masked by IA32_FMASK');

	// Step SWAPGS, MOV RDX, GS:[0], ADD RAX, 100, SWAPGS, SYSRETQ
	cpu.step(); // SWAPGS
	assert.equal(cpu.msr.gsBase, 0x6000n);
	cpu.step(); // MOV RDX, GS:[0]
	assert.equal(cpu.getReg64(REG_RDX), 0xDEADBEEFCAFEBABEn);
	cpu.step(); // ADD RAX, 100
	cpu.step(); // SWAPGS back
	assert.equal(cpu.msr.gsBase, 0x0000111100000000n);
	cpu.step(); // SYSRETQ

	assert.equal(cpu.cpl, 3, 'Returned to Ring 3');
	assert.equal(cpu.cs, 0x2B);
	assert.equal(cpu.ss, 0x23);
	assert.equal(cpu.rip, 0x2009n);
	assert.notEqual((cpu.rflags & FLAG_IF), 0n, 'IF restored from R11');

	// Step final user instruction: ADD RAX, 1
	cpu.step();
	assert.equal(cpu.getReg64(REG_RAX), 143n);
});

test('5. 64-bit IDT interrupt delivery with IST stack switch and IRETQ', () => {
	const phys = new SimplePhysMemory(4 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	setupIdentity4Level(phys, 0x10000n, 0x11000n, 0x12000n, 0x13000n);
	cpu.cr3 = 0x10000n;
	cpu.syncMmu();

	// Place 64-bit TSS at 0x7000 with IST1 = 0x9000
	const tssBase = 0x7000n;
	phys.writeU64(tssBase + 0x24n, 0x9000n); // IST1
	cpu.tr = { selector: 0x30, base: tssBase, limit: 0x67 };

	// Place 64-bit IDT at 0x8000 with vector 0x30 -> handler at 0x5500, CS=0x08, IST=1, DPL=3 (0xEE)
	const idtBase = 0x8000n;
	const [gateLo, gateHi] = X64Engine.encodeIdtGate(0x5500n, 0x08, 1, 0xEE);
	phys.writeU64(idtBase + BigInt(0x30 * 16), gateLo);
	phys.writeU64(idtBase + BigInt(0x30 * 16 + 8), gateHi);
	cpu.idtr = { base: idtBase, limit: 0xFFF };

	// User code at 0x2000 (Ring 3):
	//   INT 0x30         ; CD 30
	//   MOV RBX, 0x777   ; 48 C7 C3 77 07 00 00
	phys.loadBytes(0x2000n, [
		0xCD, 0x30,
		0x48, 0xC7, 0xC3, 0x77, 0x07, 0x00, 0x00,
	]);

	// Interrupt handler at 0x5500 (Ring 0, on IST1 stack):
	//   MOV R8, RSP      ; 49 89 E0 (capture IST stack pointer)
	//   MOV RAX, 0x9999  ; 48 C7 C0 99 99 00 00
	//   IRETQ            ; 48 CF
	phys.loadBytes(0x5500n, [
		0x49, 0x89, 0xE0,
		0x48, 0xC7, 0xC0, 0x99, 0x99, 0x00, 0x00,
		0x48, 0xCF,
	]);

	cpu.cpl = 3;
	cpu.cs = 0x2B;
	cpu.ss = 0x23;
	cpu.regs[REG_RSP] = 0xA500n;
	cpu.rflags = 0x2n | FLAG_IF;
	cpu.rip = 0x2000n;

	cpu.step(); // INT 0x30
	assert.equal(cpu.cpl, 0);
	assert.equal(cpu.cs, 0x08);
	assert.equal(cpu.rip, 0x5500n);
	// IST1 was 0x9000, pushed 5 qwords (SS, RSP, RFLAGS, CS, RIP) = 40 bytes -> 0x8FD8
	assert.equal(cpu.regs[REG_RSP], 0x8FD8n);
	assert.equal(cpu.rflags & FLAG_IF, 0n, 'Interrupt gate clears IF');

	cpu.step(); // MOV R8, RSP
	cpu.step(); // MOV RAX, 0x9999
	cpu.step(); // IRETQ

	assert.equal(cpu.cpl, 3, 'IRETQ restored Ring 3');
	assert.equal(cpu.cs, 0x2B);
	assert.equal(cpu.ss, 0x23);
	assert.equal(cpu.regs[REG_RSP], 0xA500n, 'IRETQ restored user RSP');
	assert.equal(cpu.rip, 0x2002n, 'IRETQ returned to next instruction');
	assert.notEqual(cpu.rflags & FLAG_IF, 0n, 'IRETQ restored IF');
	assert.equal(cpu.getReg64(REG_R8), 0x8FD8n);
	assert.equal(cpu.getReg64(REG_RAX), 0x9999n);

	cpu.step(); // MOV RBX, 0x777
	assert.equal(cpu.getReg64(REG_RBX), 0x777n);
});

test('6. SSE2 execution: MOVDQU, PXOR, CVTSI2SD, ADDSD, CVTTSD2SI', () => {
	const phys = new SimplePhysMemory(4 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	setupIdentity4Level(phys, 0x10000n, 0x11000n, 0x12000n, 0x13000n);
	cpu.cr3 = 0x10000n;
	cpu.syncMmu();

	// 128-bit test vector at 0x3000
	phys.writeU64(0x3000n, 0x0102030405060708n);
	phys.writeU64(0x3008n, 0x090A0B0C0D0E0F10n);

	// Program at 0x1000:
	//   MOV RSI, 0x3000             ; 48 C7 C6 00 30 00 00
	//   MOV RDI, 0x3100             ; 48 C7 C7 00 31 00 00
	//   MOVDQU XMM0, [RSI]          ; F3 0F 6F 06
	//   MOVDQU [RDI], XMM0          ; F3 0F 7F 07
	//   PXOR XMM0, XMM0             ; 66 0F EF C0
	//   MOV RAX, 15                 ; 48 C7 C0 0F 00 00 00
	//   MOV RBX, 27                 ; 48 C7 C3 1B 00 00 00
	//   CVTSI2SD XMM1, RAX          ; F2 48 0F 2A C8
	//   CVTSI2SD XMM2, RBX          ; F2 48 0F 2A D3
	//   ADDSD XMM1, XMM2            ; F2 0F 58 CA (15.0 + 27.0 = 42.0)
	//   CVTTSD2SI RCX, XMM1         ; F2 48 0F 2C C9 (RCX = 42)
	//   HLT                         ; F4
	const code = [
		0x48, 0xC7, 0xC6, 0x00, 0x30, 0x00, 0x00,
		0x48, 0xC7, 0xC7, 0x00, 0x31, 0x00, 0x00,
		0xF3, 0x0F, 0x6F, 0x06,
		0xF3, 0x0F, 0x7F, 0x07,
		0x66, 0x0F, 0xEF, 0xC0,
		0x48, 0xC7, 0xC0, 0x0F, 0x00, 0x00, 0x00,
		0x48, 0xC7, 0xC3, 0x1B, 0x00, 0x00, 0x00,
		0xF2, 0x48, 0x0F, 0x2A, 0xC8,
		0xF2, 0x48, 0x0F, 0x2A, 0xD3,
		0xF2, 0x0F, 0x58, 0xCA,
		0xF2, 0x48, 0x0F, 0x2C, 0xC9,
		0xF4,
	];
	phys.loadBytes(0x1000n, code);
	cpu.rip = 0x1000n;
	cpu.run(100);

	assert.equal(cpu.halted, true);
	assert.equal(phys.readU64(0x3100n), 0x0102030405060708n, 'MOVDQU store low 64');
	assert.equal(phys.readU64(0x3108n), 0x090A0B0C0D0E0F10n, 'MOVDQU store high 64');
	assert.equal(cpu.getXmmU64(0, 0), 0n, 'PXOR zeroed XMM0 low');
	assert.equal(cpu.getXmmU64(0, 1), 0n, 'PXOR zeroed XMM0 high');
	assert.equal(cpu.getXmmF64(1, 0), 42.0, 'CVTSI2SD + ADDSD = 42.0');
	assert.equal(cpu.getReg64(REG_RCX), 42n, 'CVTTSD2SI -> RCX = 42');
});

test('7. 32-bit PAE paging mode (CR4.PAE=1, EFER.LMA=0) and RDTSCP', () => {
	const phys = new SimplePhysMemory(8 * 1024 * 1024);
	const cpu = new X64Engine(phys);

	const pdpt = 0x20000n;
	const pd = 0x21000n;
	const pt = 0x22000n;

	// PDPT[0] -> pd
	phys.writeU64(pdpt, pd | PTE_P);
	// PD[0] -> pt (4 KiB), PD[1] -> 2 MiB page at phys 0x00200000
	phys.writeU64(pd, pt | PTE_P | PTE_RW | PTE_US);
	phys.writeU64(pd + 8n, 0x00200000n | PTE_P | PTE_RW | PTE_US | PTE_PS);
	// PT[5] -> phys 0x00077000
	phys.writeU64(pt + 5n * 8n, 0x00077000n | PTE_P | PTE_RW | PTE_US);

	cpu.cr0 = CR0_PE | CR0_PG;
	cpu.cr3 = pdpt;
	cpu.cr4 = CR4_PAE;
	cpu.msr.efer = EFER_NXE; // LMA=0
	cpu.syncMmu();

	assert.equal(cpu.mmu.translate(0x00005123n, 'read', 3), 0x00077123n);
	assert.equal(cpu.mmu.translate(0x00212345n, 'read', 3), 0x00212345n);

	// RDTSCP returns TSC in EDX:EAX and IA32_TSC_AUX in ECX
	cpu.cr0 = CR0_PE;
	cpu.msr.efer = EFER_LME | EFER_LMA;
	cpu.msr.write(MSR_IA32_TSC_AUX, 0x00000003n);
	cpu.tsc = 0x0000000200000040n;
	cpu.syncMmu();
	phys.loadBytes(0x1000n, [0x0F, 0x01, 0xF9, 0xF4]); // RDTSCP; HLT
	cpu.rip = 0x1000n;
	cpu.run(10);
	assert.equal(cpu.getReg32(REG_RAX), 0x40);
	assert.equal(cpu.getReg32(REG_RDX), 0x2);
	assert.equal(cpu.getReg32(REG_RCX), 0x3);
});

test('8. STAC/CLAC, CLWB/CLFLUSHOPT, LFS/LGS, ENDBR64/32, PREFETCHW, multi-byte NOP', () => {
	const phys = new SimplePhysMemory(1 * 1024 * 1024);
	const cpu = new X64Engine(phys);
	cpu.cr0 = CR0_PE;
	cpu.msr.efer = EFER_LME | EFER_LMA;
	cpu.syncMmu();
	cpu.rethrowUnhandledFaults = true;

	// Build a minimal GDT at 0x2000 with a valid data descriptor at selector 0x10
	phys.writeU64(0x2000n, 0n);
	phys.writeU64(0x2010n, 0x00CF92000000FFFFn); // flat RW data, DPL=0, P=1
	cpu.gdtr = { base: 0x2000n, limit: 0x1F };

	// Far pointer at 0x3000: offset 0x12345678, selector 0x0010
	phys.writeU32(0x3000n, 0x12345678);
	phys.writeU16(0x3004n, 0x0010);
	cpu.setReg64(REG_RDI, 0x3000n);

	// Execute STAC, ENDBR64, ENDBR32, PREFETCHW [rdi], 5-byte NOP, CLWB [rdi], CLFLUSHOPT [rdi], LFS eax, [rdi], HLT
	const code = [
		0x0F, 0x01, 0xCB,                   // STAC
		0xF3, 0x0F, 0x1E, 0xFA,             // ENDBR64
		0xF3, 0x0F, 0x1E, 0xFB,             // ENDBR32
		0x0F, 0x0D, 0x0F,                   // PREFETCHW [rdi]
		0x0F, 0x1F, 0x44, 0x00, 0x00,       // NOP dword ptr [rax + rax + 0]
		0x66, 0x0F, 0xAE, 0x37,             // CLWB [rdi]
		0x66, 0x0F, 0xAE, 0x3F,             // CLFLUSHOPT [rdi]
		0x0F, 0xB4, 0x07,                   // LFS eax, [rdi]
		0xF4,                               // HLT
	];
	phys.loadBytes(0x1000n, code);
	cpu.rip = 0x1000n;
	cpu.run(50);

	assert.equal(cpu.halted, true);
	assert.equal((cpu.rflags & (1n << 18n)) !== 0n, true, 'STAC sets RFLAGS.AC');
	assert.equal(cpu.getReg32(REG_RAX), 0x12345678, 'LFS loaded 32-bit offset');
	assert.equal(cpu.fs, 0x0010, 'LFS loaded selector');

	// CLAC clears RFLAGS.AC
	cpu.halted = false;
	phys.loadBytes(0x1100n, [0x0F, 0x01, 0xCA, 0xF4]); // CLAC; HLT
	cpu.rip = 0x1100n;
	cpu.run(10);
	assert.equal((cpu.rflags & (1n << 18n)) !== 0n, false, 'CLAC clears RFLAGS.AC');

	// STAC at CPL 3 raises #UD
	cpu.halted = false;
	cpu.cpl = 3;
	phys.loadBytes(0x1200n, [0x0F, 0x01, 0xCB]); // STAC
	cpu.rip = 0x1200n;
	assert.throws(() => cpu.step(), (err) => err?.vector === 6, 'STAC at CPL 3 raises #UD');
});

test('fetchU8Slow does not cache fcPhysBase above ramSize and step refreshes detached wasmMemory views', () => {
	// Start with 4 MiB WebAssembly.Memory, expose only 2 MiB as ramSize (simulating GuestMemory
	// growing beyond the initial inlineHost.ramSize snapshot used by X64Engine/X64WasmJit).
	const wasmMem = new WebAssembly.Memory({ initial: 64, maximum: 128 });
	const initialRamSize = 2 * 1024 * 1024;
	const highAddr = 3 * 1024 * 1024 + 0x0FF8; // crosses page boundary above initialRamSize
	const phys = {
		wasmMemory: wasmMem,
		ramSize: initialRamSize,
		readU8: (p) => new Uint8Array(wasmMem.buffer)[Number(p)],
		readU16: (p) => new DataView(wasmMem.buffer).getUint16(Number(p), true),
		readU32: (p) => new DataView(wasmMem.buffer).getUint32(Number(p), true),
		readU64: (p) => new DataView(wasmMem.buffer).getBigUint64(Number(p), true),
		writeU8: (p, v) => { new Uint8Array(wasmMem.buffer)[Number(p)] = v & 0xFF; },
		writeU16: (p, v) => { new DataView(wasmMem.buffer).setUint16(Number(p), v & 0xFFFF, true); },
		writeU32: (p, v) => { new DataView(wasmMem.buffer).setUint32(Number(p), v >>> 0, true); },
		writeU64: (p, v) => { new DataView(wasmMem.buffer).setBigUint64(Number(p), v, true); },
		inU8: () => 0,
		inU16: () => 0,
		inU32: () => 0,
		outU8: () => {},
		outU16: () => {},
		outU32: () => {},
	};

	// Code at highAddr (page 0x300000..0x301000 -> page 0x301000..0x302000):
	//   300FF8: nop (forces fetchU8Slow because pageOff > 0xFF0)
	//   300FF9: mov eax, 0x12345678
	//   300FFE: nop
	//   300FFF: nop
	//   301000: mov ebx, 0x87654321
	//   301005: hlt
	const mem8 = new Uint8Array(wasmMem.buffer);
	mem8.set([0x90, 0xB8, 0x78, 0x56, 0x34, 0x12, 0x90, 0x90, 0xBB, 0x21, 0x43, 0x65, 0x87, 0xF4], highAddr);
	// Also write code inside initialRamSize to test wasmMemory.grow() view refresh.
	const lowAddr = 0x180000;
	mem8.set([0xB9, 0xEF, 0xBE, 0xAD, 0xDE, 0xF4], lowAddr); // mov ecx, 0xDEADBEEF; hlt

	const cpu = new X64Engine(phys);
	cpu.cr0 = CR0_PE; // flat 1:1 addressing, no paging
	cpu.msr.efer = EFER_LME | EFER_LMA;
	cpu.cs = 0x08;
	cpu.cpl = 0;
	cpu.syncMmu();

	cpu.rip = BigInt(highAddr);
	for (let i = 0; i < 6 && !cpu.halted; i++) {
		cpu.step();
	}
	assert.equal(cpu.halted, true);
	assert.equal(cpu.getReg32(REG_RAX), 0x12345678);
	assert.equal(cpu.getReg32(REG_RBX), 0x87654321);

	// Grow wasmMemory so the old ramU8 buffer detaches, then step code in initialRamSize.
	wasmMem.grow(16);
	cpu.halted = false;
	cpu.rip = BigInt(lowAddr);
	for (let i = 0; i < 4 && !cpu.halted; i++) {
		cpu.step();
	}
	assert.equal(cpu.halted, true);
	assert.equal(cpu.getReg32(REG_RCX), 0xDEADBEEF);
});
