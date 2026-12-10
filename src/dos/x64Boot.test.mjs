import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { VibeDosMachine } = await import('./vibeDos.ts');
const {
	MSR_IA32_EFER,
	MSR_IA32_STAR,
	MSR_IA32_LSTAR,
	MSR_IA32_CSTAR,
	MSR_IA32_SFMASK,
	MSR_IA32_FS_BASE,
	MSR_IA32_GS_BASE,
	MSR_IA32_KERNEL_GS_BASE,
	EFER_SCE,
	EFER_LME,
	EFER_LMA,
	EFER_NXE,
} = await import('./cpuidMsr.ts');
const {
	PTE_P,
	PTE_RW,
	PTE_US,
	PTE_PS,
	PTE_NX,
	REG_RAX,
	REG_RBX,
	REG_RCX,
	REG_RDX,
	REG_RSP,
	REG_R8,
	REG_R9,
	REG_R10,
	REG_R11,
	REG_R12,
	FLAG_ZF,
	FLAG_IF,
} = await import('./x64.ts');

function u16le(v) {
	return [v & 0xFF, (v >>> 8) & 0xFF];
}

function u32le(v) {
	return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
}

function u64le(v) {
	const b = BigInt.asUintN(64, v);
	const out = [];
	for (let i = 0; i < 8; i++) {
		out.push(Number((b >> BigInt(i * 8)) & 0xFFn));
	}
	return out;
}

function writeBytes(mem, paddr, bytes) {
	for (let i = 0; i < bytes.length; i++) {
		mem.write8(paddr + i, bytes[i] & 0xFF);
	}
}

function writeU64(mem, paddr, val) {
	const b = BigInt.asUintN(64, val);
	mem.write32(paddr, Number(b & 0xFFFFFFFFn) >>> 0);
	mem.write32(paddr + 4, Number((b >> 32n) & 0xFFFFFFFFn) >>> 0);
}

function readU64(mem, paddr) {
	const lo = BigInt(mem.read32(paddr) >>> 0);
	const hi = BigInt(mem.read32(paddr + 4) >>> 0);
	return lo | (hi << 32n);
}

// Write a 16-byte 64-bit IDT gate descriptor.
function writeIdt64Gate(mem, idtBase, vector, selector, handlerRip, ist = 0, dpl = 0, gateType = 0xE) {
	const addr = idtBase + vector * 16;
	const rip = BigInt.asUintN(64, handlerRip);
	const typeAttr = 0x80 | ((dpl & 3) << 5) | (gateType & 0xF);
	const low =
		(rip & 0xFFFFn) |
		(BigInt(selector & 0xFFFF) << 16n) |
		(BigInt(ist & 7) << 32n) |
		(BigInt(typeAttr) << 40n) |
		(((rip >> 16n) & 0xFFFFn) << 48n);
	const high = (rip >> 32n) & 0xFFFFFFFFn;
	writeU64(mem, addr, low);
	writeU64(mem, addr + 8, high);
}

// Write a 16-byte 64-bit TSS descriptor into the GDT.
function writeTss64Desc(mem, gdtBase, selector, tssBase, tssLimit) {
	const addr = gdtBase + (selector & 0xFFF8);
	const base = BigInt.asUintN(64, tssBase);
	const lim = BigInt(tssLimit & 0xFFFFF);
	const low =
		(lim & 0xFFFFn) |
		((base & 0xFFFFFFn) << 16n) |
		(0x89n << 40n) | // Present=1, DPL=0, Type=9 (64-bit Available TSS)
		(((lim >> 16n) & 0xFn) << 48n) |
		(((base >> 24n) & 0xFFn) << 56n);
	const high = (base >> 32n) & 0xFFFFFFFFn;
	writeU64(mem, addr, low);
	writeU64(mem, addr + 8, high);
}

// Build a standard 16-bit -> 32-bit -> 64-bit boot trampoline in RAM and jump to `entry64`.
// Layout:
//   0x0500: GDT (0x00 null, 0x08 CS64 L=1 D=0, 0x10 DS64/32, 0x18 CS32 D=1, 0x20 User DS, 0x28 User CS64, 0x30 TSS64 (16B))
//   0x0600: GDTR pointer (6 bytes)
//   0x10000: PML4
//   0x11000: PDPT
//   0x12000: PD (maps 0..2MiB via PT at 0x13000; 2MiB..4MiB via 2MiB huge page at phys 0x200000)
//   0x13000: PT (512 x 4KiB identity mapped 0..2MiB, User+RW)
//   Also PDPT[1] = 1GiB huge page mapping vaddr 0x40000000 -> phys 0x00000000 (for 1GiB page test!)
//   0x7C00: 16-bit Real Mode boot stub -> 0x7D00: 32-bit Protected Mode stub -> `entry64` (default 0x8000)
function setupLongModeBoot(vm, entry64 = 0x8000) {
	const mem = vm.memory;

	const GDT_BASE = 0x0500;
	const GDTR_PTR = 0x0600;
	const PML4 = 0x10000;
	const PDPT = 0x11000;
	const PD = 0x12000;
	const PT = 0x13000;
	const PM32_ENTRY = 0x7D00;

	// GDT entries:
	writeU64(mem, GDT_BASE + 0x00, 0n);                    // 0x00: null
	writeU64(mem, GDT_BASE + 0x08, 0x00209A0000000000n);   // 0x08: 64-bit Kernel CS (L=1, D=0, limit=0)
	writeU64(mem, GDT_BASE + 0x10, 0x00CF92000000FFFFn);   // 0x10: Kernel DS/SS (flat 4GiB, DPL=0)
	writeU64(mem, GDT_BASE + 0x18, 0x00CF9A000000FFFFn);   // 0x18: 32-bit Kernel CS (D=1, L=0, flat 4GiB)
	writeU64(mem, GDT_BASE + 0x20, 0x00CFF2000000FFFFn);   // 0x20: User DS/SS (DPL=3)
	writeU64(mem, GDT_BASE + 0x28, 0x0020FA0000000000n);   // 0x28: 64-bit User CS (L=1, D=0, DPL=3)

	// GDTR (limit = 0x3F covering up to 0x30 TSS64 16-byte descriptor)
	mem.write16(GDTR_PTR, 0x003F);
	mem.write32(GDTR_PTR + 2, GDT_BASE);

	// 4-level PML4 page tables:
	writeU64(mem, PML4 + 0, BigInt(PDPT) | PTE_P | PTE_RW | PTE_US);
	// PDPT[0] -> PD (for 0..1GiB)
	writeU64(mem, PDPT + 0, BigInt(PD) | PTE_P | PTE_RW | PTE_US);
	// PDPT[1] -> 1 GiB huge page mapping vaddr 0x40000000..0x7FFFFFFF -> phys 0x00000000
	writeU64(mem, PDPT + 8, 0x00000000n | PTE_P | PTE_RW | PTE_US | PTE_PS);
	// PD[0] -> PT (for 0..2MiB in 4 KiB pages)
	writeU64(mem, PD + 0, BigInt(PT) | PTE_P | PTE_RW | PTE_US);
	// PD[1] -> 2 MiB huge page mapping vaddr 0x200000..0x3FFFFF -> phys 0x200000
	writeU64(mem, PD + 8, 0x00200000n | PTE_P | PTE_RW | PTE_US | PTE_PS);
	// Identity-map 0..2MiB in 512 x 4 KiB pages
	for (let i = 0; i < 512; i++) {
		writeU64(mem, PT + i * 8, BigInt(i * 0x1000) | PTE_P | PTE_RW | PTE_US);
	}

	// 16-bit Real Mode boot stub at 0000:7C00:
	//   CLI                           (FA)
	//   XOR AX, AX                    (31 C0)
	//   MOV DS, AX                    (8E D8)
	//   LGDT [0x0600]                 (0F 01 16 00 06)
	//   MOV EAX, CR0                  (0F 20 C0)
	//   OR  AL, 1                     (0C 01)
	//   MOV CR0, EAX                  (0F 22 C0)
	//   JMP FAR 0x0018:0x7D00         (66 EA <PM32_ENTRY:32> <0x0018:16>)
	const rm16 = [
		0xFA,
		0x31, 0xC0,
		0x8E, 0xD8,
		0x0F, 0x01, 0x16, ...u16le(GDTR_PTR),
		0x0F, 0x20, 0xC0,
		0x0C, 0x01,
		0x0F, 0x22, 0xC0,
		0x66, 0xEA, ...u32le(PM32_ENTRY), ...u16le(0x0018),
	];
	writeBytes(mem, 0x7C00, rm16);

	// 32-bit Protected Mode stub at 0x7D00:
	//   MOV AX, 0x0010                (66 B8 10 00)
	//   MOV DS, AX; MOV ES, AX; MOV SS, AX
	//   MOV ESP, 0x00020000           (BC 00 00 02 00)
	//   MOV EAX, CR4                  (0F 20 E0)
	//   OR  EAX, 0x00000020 (PAE)     (83 C8 20)
	//   MOV CR4, EAX                  (0F 22 E0)
	//   MOV EAX, PML4                 (B8 <PML4:32>)
	//   MOV CR3, EAX                  (0F 22 D8)
	//   MOV ECX, 0xC0000080 (EFER)    (B9 80 00 00 C0)
	//   RDMSR                         (0F 32)
	//   OR  EAX, 0x00000901 (SCE|LME|NXE) (0D 01 09 00 00)
	//   WRMSR                         (0F 30)
	//   MOV EAX, CR0                  (0F 20 C0)
	//   OR  EAX, 0x80000000 (PG)      (0D 00 00 00 80)
	//   MOV CR0, EAX                  (0F 22 C0) -> EFER.LMA = 1 (Compatibility Mode with 4-level PML4!)
	//   MOV ECX, 0xC0000080           (B9 80 00 00 C0)
	//   RDMSR                         (0F 32) -> verify EFER.LMA bit 10 in EAX!
	//   MOV [0x00000700], EAX         (A3 00 07 00 00)
	//   JMP FAR 0x0008:<entry64>      (EA <entry64:32> <0x0008:16>)
	const pm32 = [
		0x66, 0xB8, 0x10, 0x00,
		0x8E, 0xD8,
		0x8E, 0xC0,
		0x8E, 0xD0,
		0xBC, ...u32le(0x00020000),
		0x0F, 0x20, 0xE0,
		0x83, 0xC8, 0x20,
		0x0F, 0x22, 0xE0,
		0xB8, ...u32le(PML4),
		0x0F, 0x22, 0xD8,
		0xB9, ...u32le(MSR_IA32_EFER),
		0x0F, 0x32,
		0x0D, ...u32le(Number(EFER_SCE | EFER_LME | EFER_NXE)),
		0x0F, 0x30,
		0x0F, 0x20, 0xC0,
		0x0D, ...u32le(0x80000000),
		0x0F, 0x22, 0xC0,
		0xB9, ...u32le(MSR_IA32_EFER),
		0x0F, 0x32,
		0xA3, ...u32le(0x00000700),
		0xEA, ...u32le(entry64), ...u16le(0x0008),
	];
	writeBytes(mem, PM32_ENTRY, pm32);

	vm.cpu.cs = 0x0000;
	vm.cpu.eip = 0x7C00;
	return { GDT_BASE, PML4, PDPT, PD, PT };
}

test('1. CPUID Long Mode features, 0x80000008 address sizes, Long Mode MSRs, and SWAPGS in Cpu16', () => {
	const vm = new VibeDosMachine();
	const cpu = vm.cpu;
	const mem = vm.memory;

	const runCpuid = (leaf, subleaf = 0) => {
		writeBytes(mem, 0x1000, [0x0F, 0xA2, 0xF4]); // CPUID; HLT
		cpu.cs = 0;
		cpu.eip = 0x1000;
		cpu.eax = leaf >>> 0;
		cpu.ecx = subleaf >>> 0;
		cpu.halted = false;
		cpu.step();
		return { eax: cpu.eax >>> 0, ebx: cpu.ebx >>> 0, ecx: cpu.ecx >>> 0, edx: cpu.edx >>> 0 };
	};

	// Leaf 1: SSE2, CMPXCHG16B, POPCNT, XSAVE (unimplemented SSE3/SSSE3/SSE4/AVX stay masked)
	const l1 = runCpuid(0x00000001);
	assert.notEqual(l1.edx & (1 << 26), 0, 'SSE2');
	assert.equal(l1.ecx & (1 << 0), 0, 'SSE3 masked until decoded');
	assert.equal(l1.ecx & (1 << 9), 0, 'SSSE3 masked until decoded');
	assert.notEqual(l1.ecx & (1 << 13), 0, 'CMPXCHG16B');
	assert.equal(l1.ecx & (1 << 19), 0, 'SSE4.1 masked until decoded');
	assert.equal(l1.ecx & (1 << 20), 0, 'SSE4.2 masked until decoded');
	assert.notEqual(l1.ecx & (1 << 23), 0, 'POPCNT');
	assert.notEqual(l1.ecx & (1 << 26), 0, 'XSAVE');
	assert.equal(l1.ecx & (1 << 27), 0, 'OSXSAVE clear before CR4.OSXSAVE=1');

	// Enable CR4.OSXSAVE (bit 18) -> CPUID leaf 1 ECX bit 27 becomes 1
	cpu.cr4 = (cpu.cr4 | (1 << 18)) >>> 0;
	const l1Osxsave = runCpuid(0x00000001);
	assert.notEqual(l1Osxsave.ecx & (1 << 27), 0, 'OSXSAVE set when CR4.OSXSAVE=1');

	// Leaf 0x80000001: LM, NX, SYSCALL, RDTSCP, Page1GB, LAHF/SAHF, LZCNT
	const ext1 = runCpuid(0x80000001);
	assert.notEqual(ext1.edx & (1 << 29), 0, 'LM');
	assert.notEqual(ext1.edx & (1 << 20), 0, 'NX');
	assert.notEqual(ext1.edx & (1 << 11), 0, 'SYSCALL');
	assert.notEqual(ext1.edx & (1 << 27), 0, 'RDTSCP');
	assert.notEqual(ext1.edx & (1 << 26), 0, 'Page1GB');
	assert.notEqual(ext1.ecx & (1 << 0), 0, 'LAHF/SAHF');
	assert.notEqual(ext1.ecx & (1 << 5), 0, 'LZCNT');

	// Leaf 0x80000008: physical >= 36 bits, linear = 48 bits
	const ext8 = runCpuid(0x80000008);
	const physBits = ext8.eax & 0xFF;
	const linBits = (ext8.eax >>> 8) & 0xFF;
	assert.ok(physBits >= 36 && physBits <= 52, `physBits=${physBits}`);
	assert.equal(linBits, 48);

	// Test WRMSR / RDMSR for all Long Mode MSRs + SWAPGS
	const msrChecks = [
		[MSR_IA32_STAR, 0x001B0008, 0x00000000],
		[MSR_IA32_LSTAR, 0xFFFF8000, 0x00012345],
		[MSR_IA32_CSTAR, 0xFFFF8000, 0x00067890],
		[MSR_IA32_SFMASK, 0x00000000, 0x00000200],
		[MSR_IA32_FS_BASE, 0x00007FFF, 0x11223344],
		[MSR_IA32_GS_BASE, 0x00000000, 0xAAAA0000],
		[MSR_IA32_KERNEL_GS_BASE, 0xFFFF8800, 0xBBBB0000],
	];

	for (const [msrId, hi, lo] of msrChecks) {
		writeBytes(mem, 0x1100, [0x0F, 0x30, 0x0F, 0x32, 0xF4]); // WRMSR; RDMSR; HLT
		cpu.cs = 0;
		cpu.eip = 0x1100;
		cpu.ecx = msrId >>> 0;
		cpu.edx = hi >>> 0;
		cpu.eax = lo >>> 0;
		cpu.halted = false;
		cpu.step(); // WRMSR
		cpu.eax = 0;
		cpu.edx = 0;
		cpu.step(); // RDMSR
		assert.equal(cpu.eax >>> 0, lo >>> 0, `MSR 0x${msrId.toString(16)} lo`);
		assert.equal(cpu.edx >>> 0, hi >>> 0, `MSR 0x${msrId.toString(16)} hi`);
	}

	// Execute SWAPGS (0F 01 F8) and verify GS_BASE <-> KERNEL_GS_BASE swapped
	writeBytes(mem, 0x1200, [0x0F, 0x01, 0xF8, 0xF4]); // SWAPGS; HLT
	cpu.cs = 0;
	cpu.eip = 0x1200;
	cpu.halted = false;
	cpu.step();
	assert.equal(cpu.msrBank.gsBase, 0xFFFF8800BBBB0000n);
	assert.equal(cpu.msrBank.kernelGsBase, 0x00000000AAAA0000n);
});

test('2. End-to-end 16-bit Real Mode -> 32-bit Protected Mode -> 64-bit Long Mode boot with REX.W, RIP-rel, huge pages, and SSE2', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const mem = vm.memory;
	const ENTRY64 = 0x8000;
	setupLongModeBoot(vm, ENTRY64);

	// Plant data at:
	//   0x00009000 (4 KiB identity-mapped, accessed via RIP-relative addressing)
	//   0x00201000 (inside 2 MiB huge page at PD[1])
	//   0x00009040 (accessed via 1 GiB huge page at vaddr 0x40009040!)
	writeU64(mem, 0x9000, 0x1122334455667788n);
	writeU64(mem, 0x201000, 0xCAFEBABE12345678n);
	writeU64(mem, 0x9040, 0xDEADBEEF87654321n);

	// 64-bit Long Mode payload at 0x8000:
	const code64 = [];
	const emit = (...b) => code64.push(...b);

	// MOV RAX, 0x00000001_00000010 (48 B8 <imm64>)
	emit(0x48, 0xB8, ...u64le(0x0000000100000010n));
	// MOV R8,  0x00000002_00000020 (49 B8 <imm64>)
	emit(0x49, 0xB8, ...u64le(0x0000000200000020n));
	// ADD RAX, R8                  (4C 01 C0) -> RAX = 0x00000003_00000030
	emit(0x4C, 0x01, 0xC0);
	// MOVSXD R10, (-5 as i32 via ECX)
	//   MOV ECX, 0xFFFFFFFB        (B9 FB FF FF FF)
	//   MOVSXD R10, ECX            (4C 63 D1) -> R10 = 0xFFFFFFFFFFFFFFFB (-5)
	emit(0xB9, ...u32le(0xFFFFFFFB));
	emit(0x4C, 0x63, 0xD1);

	// RIP-relative load: MOV R11, [RIP + disp32] pointing to 0x9000
	const ripRelLoadEnd = ENTRY64 + code64.length + 7;
	const dispLoad = (0x9000 - ripRelLoadEnd) | 0;
	emit(0x4C, 0x8B, 0x1D, ...u32le(dispLoad)); // MOV R11, [RIP + dispLoad]

	// RIP-relative store: MOV [RIP + disp32], RAX pointing to 0x9008
	const ripRelStoreEnd = ENTRY64 + code64.length + 7;
	const dispStore = (0x9008 - ripRelStoreEnd) | 0;
	emit(0x48, 0x89, 0x05, ...u32le(dispStore)); // MOV [RIP + dispStore], RAX

	// Read 2 MiB huge page at 0x201000 -> R9
	//   MOV RDX, 0x201000          (48 BA <imm64>)
	//   MOV R9, [RDX]              (4C 8B 0A)
	emit(0x48, 0xBA, ...u64le(0x201000n));
	emit(0x4C, 0x8B, 0x0A);

	// Read 1 GiB huge page at vaddr 0x40009040 -> RBX (maps to phys 0x9040)
	//   MOV RDX, 0x40009040        (48 BA <imm64>)
	//   MOV RBX, [RDX]             (48 8B 1A)
	emit(0x48, 0xBA, ...u64le(0x40009040n));
	emit(0x48, 0x8B, 0x1A);

	// SSE2 using high XMM registers (XMM8, XMM9):
	//   MOV RDX, 21                (48 C7 C2 15 00 00 00)
	//   CVTSI2SD XMM9, RDX         (F2 4C 0F 2A CA) -> XMM9 = 21.0
	//   ADDSD    XMM9, XMM9        (F2 45 0F 58 C9) -> XMM9 = 42.0
	//   CVTTSD2SI R12, XMM9        (F2 4D 0F 2C E1) -> R12 = 42
	emit(0x48, 0xC7, 0xC2, 0x15, 0x00, 0x00, 0x00);
	emit(0xF2, 0x4C, 0x0F, 0x2A, 0xCA);
	emit(0xF2, 0x45, 0x0F, 0x58, 0xC9);
	emit(0xF2, 0x4D, 0x0F, 0x2C, 0xE1);

	// HLT
	emit(0xF4);

	writeBytes(mem, ENTRY64, code64);

	// Run from 16-bit Real Mode all the way through 32-bit PM into 64-bit Long Mode until HLT!
	const steps = vm.cpu.run(500);
	assert.ok(steps > 10 && steps < 500, `executed ${steps} instructions`);
	assert.equal(vm.cpu.halted, true, 'CPU halted cleanly in 64-bit mode');
	assert.equal(vm.cpu.isLongModeActive(), true, 'EFER.LMA active');
	assert.equal(vm.cpu.isLongMode64(), true, 'CPU transitioned to 64-bit Long Mode');

	// Verify 32-bit Compatibility Mode observed EFER.LMA = 1 right after MOV CR0, PG
	const eferSeenInCompat = BigInt(mem.read32(0x0700) >>> 0);
	assert.notEqual(eferSeenInCompat & EFER_LMA, 0n, 'EFER.LMA set immediately when CR0.PG=1 & CR4.PAE=1 & EFER.LME=1');

	// Verify 64-bit execution results
	assert.equal(vm.cpu.x64.regs[REG_RAX], 0x0000000300000030n, '64-bit ADD RAX, R8');
	assert.equal(vm.cpu.x64.regs[REG_R10], 0xFFFFFFFFFFFFFFFBn, 'MOVSXD R10, -5');
	assert.equal(vm.cpu.x64.regs[REG_R11], 0x1122334455667788n, 'RIP-relative load');
	assert.equal(readU64(mem, 0x9008), 0x0000000300000030n, 'RIP-relative store');
	assert.equal(vm.cpu.x64.regs[REG_R9], 0xCAFEBABE12345678n, '2 MiB huge page read');
	assert.equal(vm.cpu.x64.regs[REG_RBX], 0xDEADBEEF87654321n, '1 GiB huge page read');
	assert.equal(vm.cpu.x64.regs[REG_R12], 42n, 'SSE2 XMM9 21.0 + 21.0 = 42');
});

test('3. 64-bit SYSCALL (Ring 3 -> Ring 0) -> SWAPGS -> SYSRETQ (Ring 0 -> Ring 3) inside VibeDosMachine', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const mem = vm.memory;
	const ENTRY64 = 0x8000;
	const SYSCALL_HANDLER = 0x8400;
	const USER_ENTRY = 0x8800;
	setupLongModeBoot(vm, ENTRY64);

	// Pre-program STAR, LSTAR, SFMASK, GS_BASE (user), KERNEL_GS_BASE (kernel)
	// STAR[47:32] = 0x0008 (kernel CS=0x08, SS=0x10)
	// STAR[63:48] = 0x0018 (SYSRETQ sets CS=0x18+16|3=0x2B, SS=0x18+8|3=0x23)
	vm.cpu.msrBank.write(MSR_IA32_STAR, (0x0018n << 48n) | (0x0008n << 32n));
	vm.cpu.msrBank.write(MSR_IA32_LSTAR, BigInt(SYSCALL_HANDLER));
	vm.cpu.msrBank.write(MSR_IA32_SFMASK, FLAG_IF);
	vm.cpu.msrBank.write(MSR_IA32_GS_BASE, 0x0000000011110000n);
	vm.cpu.msrBank.write(MSR_IA32_KERNEL_GS_BASE, 0xFFFF880022220000n);

	// Kernel entry at 0x8000: drop to Ring 3 at USER_ENTRY via SYSRETQ
	//   MOV RCX, USER_ENTRY          (48 B9 <imm64>)
	//   MOV R11, 0x0202 (IF=1)       (49 C7 C3 02 02 00 00)
	//   SYSRETQ                      (48 0F 07)
	writeBytes(mem, ENTRY64, [
		0x48, 0xB9, ...u64le(BigInt(USER_ENTRY)),
		0x49, 0xC7, 0xC3, ...u32le(0x0202),
		0x48, 0x0F, 0x07,
	]);

	// Ring 3 user code at 0x8800:
	//   MOV RAX, 0x100               (48 C7 C0 00 01 00 00)
	//   SYSCALL                      (0F 05)
	//   ADD RAX, 1                   (48 83 C0 01) -> 0x12A
	//   MOV [0x9100], RAX            (48 A3 <u64 0x9100>)
	//   JMP $                        (EB FE) -> stop when test checks
	writeBytes(mem, USER_ENTRY, [
		0x48, 0xC7, 0xC0, ...u32le(0x100),
		0x0F, 0x05,
		0x48, 0x83, 0xC0, 0x01,
		0x48, 0xA3, ...u64le(0x9100n),
		0xEB, 0xFE,
	]);

	// Ring 0 SYSCALL handler at 0x8400:
	//   MOV R8, RCX                  (49 89 C8) -> preserve user return RIP saved by SYSCALL
	//   SWAPGS                       (0F 01 F8) -> GS_BASE becomes 0xFFFF880022220000
	//   MOV ECX, 0xC0000101 (GS_BASE)(B9 01 01 00 C0)
	//   RDMSR                        (0F 32) -> EDX:EAX = kernel GS_BASE
	//   MOV [0x9110], EAX            (89 04 25 <0x9110:32>)
	//   MOV [0x9114], EDX            (89 14 25 <0x9114:32>)
	//   SWAPGS                       (0F 01 F8) -> restore user GS_BASE
	//   MOV RCX, R8                  (4C 89 C1) -> restore user return RIP
	//   MOV RAX, 0x129               (48 C7 C0 29 01 00 00)
	//   SYSRETQ                      (48 0F 07)
	writeBytes(mem, SYSCALL_HANDLER, [
		0x49, 0x89, 0xC8,
		0x0F, 0x01, 0xF8,
		0xB9, ...u32le(MSR_IA32_GS_BASE),
		0x0F, 0x32,
		0x89, 0x04, 0x25, ...u32le(0x9110),
		0x89, 0x14, 0x25, ...u32le(0x9114),
		0x0F, 0x01, 0xF8,
		0x4C, 0x89, 0xC1,
		0x48, 0xC7, 0xC0, ...u32le(0x129),
		0x48, 0x0F, 0x07,
	]);

	vm.cpu.run(120);
	assert.equal(vm.cpu.isLongMode64(), true);
	assert.equal(vm.cpu.cpl, 3, 'Returned to Ring 3 after SYSRETQ');
	assert.equal(vm.cpu.x64.cs, 0x2B, 'User CS = 0x2B');
	assert.equal(vm.cpu.x64.ss, 0x23, 'User SS = 0x23');
	assert.equal(readU64(mem, 0x9100), 0x12An, 'Ring 3 received syscall return value + 1');
	assert.equal(readU64(mem, 0x9110), 0xFFFF880022220000n, 'Kernel handler observed swapped KERNEL_GS_BASE');
	assert.equal(vm.cpu.msrBank.gsBase, 0x0000000011110000n, 'User GS_BASE restored');
	assert.equal(vm.cpu.msrBank.kernelGsBase, 0xFFFF880022220000n, 'KERNEL_GS_BASE restored');
});

test('4. 64-bit IDT interrupt gate, 64-bit TSS IST1 stack switch, IRETQ, and APIC hardware IRQ in 64-bit mode', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const mem = vm.memory;
	const ENTRY64 = 0x8000;
	const IDT_BASE = 0x15000;
	const IDTR_PTR = 0x15FF0;
	const TSS_BASE = 0x16000;
	const IST1_TOP = 0x1E000n;
	const INT40_HANDLER = 0x8500;
	const IRQ50_HANDLER = 0x8600;
	const { GDT_BASE } = setupLongModeBoot(vm, ENTRY64);

	// Install 64-bit TSS descriptor at GDT selector 0x30 and set IST1 at TSS + 0x24
	writeTss64Desc(mem, GDT_BASE, 0x30, BigInt(TSS_BASE), 0x67);
	writeU64(mem, TSS_BASE + 0x24, IST1_TOP);

	// Install 64-bit IDT gates for vector 0x40 (IST=1) and hardware APIC vector 0x50 (IST=0)
	writeIdt64Gate(mem, IDT_BASE, 0x40, 0x08, BigInt(INT40_HANDLER), 1, 0, 0xE);
	writeIdt64Gate(mem, IDT_BASE, 0x50, 0x08, BigInt(IRQ50_HANDLER), 0, 0, 0xE);

	// 10-byte 64-bit IDTR pointer at IDTR_PTR
	mem.write16(IDTR_PTR, 0x0FFF);
	writeU64(mem, IDTR_PTR + 2, BigInt(IDT_BASE));

	// 64-bit code at ENTRY64:
	//   MOV RAX, IDTR_PTR            (48 B8 <imm64>)
	//   LIDT [RAX]                   (0F 01 18)
	//   MOV AX, 0x0030               (66 B8 30 00)
	//   LTR AX                       (0F 00 D8)
	//   MOV RSP, 0x00020000          (48 BC <imm64>)
	//   INT 0x40                     (CD 40)
	//   STI                          (FB)
	//   NOP; NOP; NOP; HLT           (90 90 90 F4)
	writeBytes(mem, ENTRY64, [
		0x48, 0xB8, ...u64le(BigInt(IDTR_PTR)),
		0x0F, 0x01, 0x18,
		0x66, 0xB8, 0x30, 0x00,
		0x0F, 0x00, 0xD8,
		0x48, 0xBC, ...u64le(0x20000n),
		0xCD, 0x40,
		0xFB,
		0x90, 0x90, 0x90, 0xF4,
	]);

	// INT 0x40 handler at 0x8500: record RSP (proving IST1 switch!) and IRETQ
	//   MOV RAX, RSP                 (48 89 E0)
	//   MOV [0x9200], RAX            (48 A3 <u64 0x9200>)
	//   IRETQ                        (48 CF)
	writeBytes(mem, INT40_HANDLER, [
		0x48, 0x89, 0xE0,
		0x48, 0xA3, ...u64le(0x9200n),
		0x48, 0xCF,
	]);

	// APIC IRQ 0x50 handler at 0x8600: write sentinel 0x50505050 to [0x9210] and IRETQ
	//   MOV RAX, 0x50505050          (48 C7 C0 50 50 50 50)
	//   MOV [0x9210], RAX            (48 A3 <u64 0x9210>)
	//   IRETQ                        (48 CF)
	writeBytes(mem, IRQ50_HANDLER, [
		0x48, 0xC7, 0xC0, ...u32le(0x50505050),
		0x48, 0xA3, ...u64le(0x9210n),
		0x48, 0xCF,
	]);

	// Step until STI has executed (after INT 0x40 + IRETQ)
	for (let i = 0; i < 60; i++) {
		vm.cpu.step();
		if (vm.cpu.isLongMode64() && (vm.cpu.x64.rflags & FLAG_IF) !== 0n) break;
	}

	// Verify INT 0x40 switched to IST1 (IST1_TOP - 5*8 = 0x1DFD8) and IRETQ restored RSP=0x20000
	assert.equal(readU64(mem, 0x9200), IST1_TOP - 40n, 'INT 0x40 switched to 64-bit TSS IST1 stack');
	assert.equal(vm.cpu.x64.regs[REG_RSP], 0x20000n, 'IRETQ restored original 64-bit RSP');

	// Now enable Local APIC software enable (SVR bit 8), raise hardware vector 0x50, and run until HLT!
	mem.write32(0xFEE000F0, 0x1FF);
	vm.apic.raiseVector(0x50, false);
	vm.cpu.run(50);
	assert.equal(readU64(mem, 0x9210), 0x50505050n, 'APIC hardware IRQ 0x50 delivered through 64-bit IDT');
	assert.equal(vm.cpu.halted, true);
});

test('5. CMPXCHG16B (match, mismatch, unaligned #GP) and 4-level PML4 NX execution #PF in 64-bit mode', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	const mem = vm.memory;
	const ENTRY64 = 0x8000;
	const IDT_BASE = 0x15000;
	const IDTR_PTR = 0x15FF0;
	const GP_HANDLER = 0x8500;
	const PF_HANDLER = 0x8600;
	const NX_PAGE = 0xA000;
	const { PT } = setupLongModeBoot(vm, ENTRY64);

	// Mark page 0xA000 as No-Execute (PTE_NX = bit 63) in PT[0xA]
	writeU64(mem, PT + (NX_PAGE / 0x1000) * 8, BigInt(NX_PAGE) | PTE_P | PTE_RW | PTE_US | PTE_NX);
	writeBytes(mem, NX_PAGE, [0x90, 0xF4]); // NOP; HLT (must fault with #PF before executing!)

	// Install #GP (vector 13) and #PF (vector 14) 64-bit IDT gates
	writeIdt64Gate(mem, IDT_BASE, 13, 0x08, BigInt(GP_HANDLER), 0, 0, 0xE);
	writeIdt64Gate(mem, IDT_BASE, 14, 0x08, BigInt(PF_HANDLER), 0, 0, 0xE);
	mem.write16(IDTR_PTR, 0x0FFF);
	writeU64(mem, IDTR_PTR + 2, BigInt(IDT_BASE));

	// 16-byte aligned target at 0x9300
	writeU64(mem, 0x9300, 0x0123456789ABCDEFn);
	writeU64(mem, 0x9308, 0xFEDCBA9876543210n);

	// 64-bit code at ENTRY64:
	const code64 = [];
	const emit = (...b) => code64.push(...b);

	// Load 64-bit IDT
	emit(0x48, 0xB8, ...u64le(BigInt(IDTR_PTR)));
	emit(0x0F, 0x01, 0x18);

	// 1) CMPXCHG16B match on [0x9300]:
	//    RDX:RAX = expected, RCX:RBX = desired
	emit(0x45, 0x31, 0xC9);                          // XOR R9D, R9D (before CMPXCHG16B so flags are preserved!)
	emit(0x45, 0x31, 0xD2);                          // XOR R10D, R10D
	emit(0x48, 0xB8, ...u64le(0x0123456789ABCDEFn)); // RAX
	emit(0x48, 0xBA, ...u64le(0xFEDCBA9876543210n)); // RDX
	emit(0x48, 0xBB, ...u64le(0x1111222233334444n)); // RBX (new lo)
	emit(0x48, 0xB9, ...u64le(0x5555666677778888n)); // RCX (new hi)
	emit(0x49, 0xB8, ...u64le(0x9300n));             // R8 = 0x9300 (16-byte aligned)
	emit(0x49, 0x0F, 0xC7, 0x08);                    // REX.W + REX.B CMPXCHG16B [R8]
	// Save ZF after match into R9 via SETZ R9B (41 0F 94 C1)
	emit(0x41, 0x0F, 0x94, 0xC1);                    // SETZ R9B -> 1

	// 2) CMPXCHG16B mismatch on [0x9300] (RDX:RAX still holds old values, memory now has new values):
	emit(0x49, 0x0F, 0xC7, 0x08);                    // REX.W + REX.B CMPXCHG16B [R8] -> ZF=0, RDX:RAX loaded!
	emit(0x41, 0x0F, 0x94, 0xC2);                    // SETZ R10B -> 0

	// 3) CMPXCHG16B unaligned [0x9308] -> triggers #GP(0), handler skips 4-byte insn and records flag in [0x9400]
	emit(0x49, 0xC7, 0xC3, ...u32le(0x9308));        // MOV R11, 0x9308 (unaligned mod 16)
	emit(0x49, 0x0F, 0xC7, 0x0B);                    // REX.W + REX.B CMPXCHG16B [R11] -> #GP(0)!

	// 4) Jump to NX page 0xA000 via R11 (preserving RDX from CMPXCHG16B mismatch!) -> triggers #PF
	emit(0x49, 0xC7, 0xC3, ...u32le(NX_PAGE));       // MOV R11, 0xA000
	emit(0x41, 0xFF, 0xE3);                          // JMP R11 -> #PF!

	writeBytes(mem, ENTRY64, code64);

	// #GP handler at 0x8500:
	//   POP R12                      (41 5C) -> error code (0)
	//   MOV [0x9400], R12            (4C 89 24 25 <0x9400:32>)
	//   MOV QWORD [0x9408], 0xGP     (48 C7 04 25 <0x9408:32> <0x1313:32>)
	//   ADD QWORD [RSP], 4           (48 83 04 24 04) -> skip 4-byte CMPXCHG16B [R11]
	//   IRETQ                        (48 CF)
	writeBytes(mem, GP_HANDLER, [
		0x41, 0x5C,
		0x4C, 0x89, 0x24, 0x25, ...u32le(0x9400),
		0x48, 0xC7, 0x04, 0x25, ...u32le(0x9408), ...u32le(0x1313),
		0x48, 0x83, 0x04, 0x24, 0x04,
		0x48, 0xCF,
	]);

	// #PF handler at 0x8600:
	//   POP R12                      (41 5C) -> #PF error code
	//   MOV [0x9410], R12            (4C 89 24 25 <0x9410:32>)
	//   MOV R12, CR2                 (41 0F 20 D4) -> wait: CR2 is reg=2, rm=R12(4) => 41 0F 20 D4
	//   MOV [0x9418], R12            (4C 89 24 25 <0x9418:32>)
	//   HLT                          (F4)
	writeBytes(mem, PF_HANDLER, [
		0x41, 0x5C,
		0x4C, 0x89, 0x24, 0x25, ...u32le(0x9410),
		0x41, 0x0F, 0x20, 0xD4,
		0x4C, 0x89, 0x24, 0x25, ...u32le(0x9418),
		0xF4,
	]);

	vm.cpu.run(200);
	assert.equal(vm.cpu.halted, true);
	assert.equal(vm.cpu.isLongMode64(), true);

	// CMPXCHG16B match + mismatch checks
	assert.equal(vm.cpu.x64.regs[REG_R9], 1n, 'CMPXCHG16B match set ZF=1');
	assert.equal(readU64(mem, 0x9300), 0x1111222233334444n, 'CMPXCHG16B wrote new lo');
	assert.equal(readU64(mem, 0x9308), 0x5555666677778888n, 'CMPXCHG16B wrote new hi');
	assert.equal(vm.cpu.x64.regs[REG_R10], 0n, 'CMPXCHG16B mismatch cleared ZF=0');
	assert.equal(vm.cpu.x64.regs[REG_RAX], 0x1111222233334444n, 'CMPXCHG16B mismatch loaded actual lo into RAX');
	assert.equal(vm.cpu.x64.regs[REG_RDX], 0x5555666677778888n, 'CMPXCHG16B mismatch loaded actual hi into RDX');

	// Unaligned CMPXCHG16B #GP(0)
	assert.equal(readU64(mem, 0x9408), 0x1313n, 'Unaligned CMPXCHG16B triggered #GP');
	assert.equal(readU64(mem, 0x9400), 0n, 'Unaligned CMPXCHG16B #GP error code = 0');

	// NX #PF enforcement
	const pfErr = readU64(mem, 0x9410);
	const pfCr2 = readU64(mem, 0x9418);
	assert.equal(pfCr2, BigInt(NX_PAGE), 'CR2 holds faulting NX RIP');
	assert.equal(pfErr & 0x11n, 0x11n, '#PF error code has P=1 (bit 0) and I/D=1 (bit 4) for NX exec fault');
});
