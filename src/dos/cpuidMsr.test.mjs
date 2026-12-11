import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const {
	APIC_BASE_DEFAULT_BSP,
	CPUID_1_ECX_AVX,
	CPUID_1_ECX_CX16,
	CPUID_1_ECX_OSXSAVE,
	CPUID_1_ECX_RDRAND,
	CPUID_1_ECX_XSAVE,
	CPUID_1_EDX_APIC,
	CPUID_1_EDX_CX8,
	CPUID_1_EDX_SEP,
	CPUID_7_EBX_AVX2,
	CPUID_7_EBX_FSGSBASE,
	CPUID_7_EBX_INVPCID,
	CPUID_7_EBX_RDSEED,
	CPUID_7_EBX_SMAP,
	CPUID_7_EBX_SMEP,
	CPUID_7_EDX_ARCH_CAPABILITIES,
	CPUID_EXT1_EDX_LM,
	CPUID_EXT1_EDX_NX,
	CPUID_EXT1_EDX_RDTSCP,
	CPUID_EXT1_EDX_SYSCALL,
	CR4_OSXSAVE_BIT,
	CpuIdController,
	DEFAULT_ARCH_CAPABILITIES,
	DEFAULT_MTRRCAP,
	DEFAULT_MTRR_DEF_TYPE,
	DEFAULT_PAT,
	EFER_LMA,
	EFER_LME,
	EFER_NXE,
	EFER_SCE,
	MSR_IA32_APIC_BASE,
	MSR_IA32_ARCH_CAPABILITIES,
	MSR_IA32_BIOS_SIGN_ID,
	MSR_IA32_CSTAR,
	MSR_IA32_EFER,
	MSR_IA32_FS_BASE,
	MSR_IA32_GS_BASE,
	MSR_IA32_KERNEL_GS_BASE,
	MSR_IA32_LSTAR,
	MSR_IA32_MTRRCAP,
	MSR_IA32_MTRR_DEF_TYPE,
	MSR_IA32_MTRR_FIX16K_80000,
	MSR_IA32_MTRR_FIX4K_C0000,
	MSR_IA32_MTRR_FIX64K_00000,
	MSR_IA32_MTRR_PHYSBASE0,
	MSR_IA32_MTRR_PHYSMASK0,
	MSR_IA32_PAT,
	MSR_IA32_PRED_CMD,
	MSR_IA32_SFMASK,
	MSR_IA32_SPEC_CTRL,
	MSR_IA32_STAR,
	MSR_IA32_SYSENTER_CS,
	MSR_IA32_SYSENTER_EIP,
	MSR_IA32_SYSENTER_ESP,
	MSR_IA32_TSC_AUX,
	MSR_IA32_TSC_DEADLINE,
	MSR_IA32_X2APIC_START,
	MSR_IA32_XSS,
	UnifiedMsrBank,
	XCR0_AVX,
	XCR0_SSE,
	XCR0_X87,
} = await import('./cpuidMsr.ts');

const {
	CpuFaultError,
	DEFAULT_MXCSR,
	DEFAULT_X87_FCW,
	RFLAGS_AC,
	RFLAGS_IF,
	RFLAGS_VM,
	VEC_GP,
	VEC_UD,
	XSAVE_COMPACTED_BIT,
	XSAVE_HEADER_OFFSET,
	XSAVE_YMM_HI_OFFSET,
	checkSmapViolation,
	checkSmepViolation,
	clac,
	cmpxchg16b,
	cmpxchg8b,
	createXsaveState,
	endbr32,
	endbr64,
	invpcid,
	rdfsbase,
	rdgsbase,
	rdrand,
	rdseed,
	stac,
	sysenter,
	sysexit,
	wrfsbase,
	wrgsbase,
	xgetbv,
	xrstor,
	xrstors,
	xsave,
	xsavec,
	xsaveopt,
	xsaves,
	xsetbv,
} = await import('./xsaveSystem.ts');

function wordsToAscii(words) {
	let s = '';
	for (const w of words) {
		for (let i = 0; i < 4; i++) {
			const c = (w >>> (i * 8)) & 0xFF;
			if (c !== 0) s += String.fromCharCode(c);
		}
	}
	return s;
}

function createFlatMem(size = 8192) {
	const buf = new ArrayBuffer(size);
	const u8 = new Uint8Array(buf);
	const dv = new DataView(buf);
	return {
		u8,
		readU8(addr) {
			return u8[Number(addr)];
		},
		readU16(addr) {
			return dv.getUint16(Number(addr), true);
		},
		readU32(addr) {
			return dv.getUint32(Number(addr), true);
		},
		readU64(addr) {
			return dv.getBigUint64(Number(addr), true);
		},
		writeU8(addr, val) {
			u8[Number(addr)] = val & 0xFF;
		},
		writeU16(addr, val) {
			dv.setUint16(Number(addr), val & 0xFFFF, true);
		},
		writeU32(addr, val) {
			dv.setUint32(Number(addr), val >>> 0, true);
		},
		writeU64(addr, val) {
			dv.setBigUint64(Number(addr), val & 0xFFFFFFFFFFFFFFFFn, true);
		},
	};
}

function assertFault(fn, expectedVector) {
	assert.throws(fn, (err) => {
		assert.ok(err instanceof CpuFaultError, `Expected CpuFaultError, got ${err}`);
		assert.equal(err.vector, expectedVector);
		return true;
	});
}

// ============================================================================
// CpuIdController tests
// ============================================================================

test('CpuIdController leaves 0x00, 0x01, 0x04, 0x06, 0x07 report modern Intel Core features and dynamic OSXSAVE', () => {
	let cr4 = 0n;
	const cpuid = new CpuIdController({
		cpuCount: 8,
		threadsPerCore: 2,
		apicId: 5,
		getCr4: () => cr4,
	});

	// Leaf 0x00
	const l0 = cpuid.query(0x00);
	assert.equal(l0.eax, 0x1F);
	assert.equal(wordsToAscii([l0.ebx, l0.edx, l0.ecx]), 'GenuineIntel');

	// Leaf 0x01 before CR4.OSXSAVE
	const l1Before = cpuid.query(0x01);
	assert.equal((l1Before.ebx >>> 24) & 0xFF, 5);
	assert.ok((l1Before.ecx & CPUID_1_ECX_XSAVE) !== 0);
	assert.ok((l1Before.ecx & CPUID_1_ECX_AVX) !== 0);
	assert.ok((l1Before.ecx & CPUID_1_ECX_CX16) !== 0);
	assert.ok((l1Before.ecx & CPUID_1_ECX_RDRAND) !== 0);
	assert.equal(l1Before.ecx & CPUID_1_ECX_OSXSAVE, 0);
	assert.ok((l1Before.edx & CPUID_1_EDX_APIC) !== 0);
	assert.ok((l1Before.edx & CPUID_1_EDX_CX8) !== 0);
	assert.ok((l1Before.edx & CPUID_1_EDX_SEP) !== 0);

	// Dynamically mirror CR4.OSXSAVE into leaf 0x01 ECX bit 27
	cr4 |= CR4_OSXSAVE_BIT;
	const l1After = cpuid.query(0x01);
	assert.ok((l1After.ecx & CPUID_1_ECX_OSXSAVE) !== 0);

	// Leaf 0x04 deterministic caches: L1D, L1I, L2, L3, then terminator
	const cacheSizes = [];
	for (let sub = 0; sub < 4; sub++) {
		const c = cpuid.query(0x04, sub);
		const type = c.eax & 0x1F;
		const level = (c.eax >>> 5) & 0x7;
		const lineSize = (c.ebx & 0xFFF) + 1;
		const partitions = ((c.ebx >>> 12) & 0x3FF) + 1;
		const ways = ((c.ebx >>> 22) & 0x3FF) + 1;
		const sets = (c.ecx >>> 0) + 1;
		cacheSizes.push({ type, level, bytes: lineSize * partitions * ways * sets });
	}
	assert.deepEqual(cacheSizes, [
		{ type: 1, level: 1, bytes: 32 * 1024 },
		{ type: 2, level: 1, bytes: 32 * 1024 },
		{ type: 3, level: 2, bytes: 256 * 1024 },
		{ type: 3, level: 3, bytes: 16 * 1024 * 1024 },
	]);
	assert.deepEqual(cpuid.query(0x04, 4), { eax: 0, ebx: 0, ecx: 0, edx: 0 });

	// Leaf 0x06 ARAT
	assert.equal(cpuid.query(0x06).eax & 0x4, 0x4);

	// Leaf 0x07 subleaf 0
	const l7 = cpuid.query(0x07, 0);
	assert.ok((l7.ebx & CPUID_7_EBX_FSGSBASE) !== 0);
	assert.ok((l7.ebx & CPUID_7_EBX_AVX2) !== 0);
	assert.ok((l7.ebx & CPUID_7_EBX_SMEP) !== 0);
	assert.ok((l7.ebx & CPUID_7_EBX_SMAP) !== 0);
	assert.ok((l7.ebx & CPUID_7_EBX_INVPCID) !== 0);
	assert.ok((l7.ebx & CPUID_7_EBX_RDSEED) !== 0);
	assert.ok((l7.edx & CPUID_7_EDX_ARCH_CAPABILITIES) !== 0);
});

test('CpuIdController leaves 0x0B/0x1F topology, 0x0D dynamic XSAVE size, 0x15/0x16 clocks, 0x40000000 HV hook, 0x80000001..0x80000008', () => {
	let xcr0 = XCR0_X87 | XCR0_SSE;
	const cpuid = new CpuIdController({
		cpuCount: 8,
		threadsPerCore: 2,
		apicId: 3,
		getXcr0: () => xcr0,
		onHyperVCpuid: (leaf) => {
			if (leaf === 0x40000000) {
				return { eax: 0x40000005, ebx: 0x7263694D, ecx: 0x666F736F, edx: 0x76482074 };
			}
			return null;
		},
	});

	// Leaf 0x0B and 0x1F topology
	for (const leaf of [0x0B, 0x1F]) {
		const smt = cpuid.query(leaf, 0);
		assert.equal(smt.eax, 1); // ceil(log2(2))
		assert.equal(smt.ebx, 2); // 2 threads per core
		assert.equal((smt.ecx >>> 8) & 0xFF, 1); // SMT level type
		assert.equal(smt.edx, 3); // APIC ID

		const core = cpuid.query(leaf, 1);
		assert.equal(core.eax, 3); // ceil(log2(8))
		assert.equal(core.ebx, 8); // 8 logical CPUs
		assert.equal((core.ecx >>> 8) & 0xFF, 2); // Core level type
		assert.equal(core.edx, 3);

		const end = cpuid.query(leaf, 2);
		assert.equal((end.ecx >>> 8) & 0xFF, 0);
	}

	// Leaf 0x0D dynamic XSAVE size from XCR0
	const d0NoAvx = cpuid.query(0x0D, 0);
	assert.equal(d0NoAvx.eax, 0x7);
	assert.equal(d0NoAvx.ebx, 576);
	assert.equal(d0NoAvx.ecx, 832);

	xcr0 = XCR0_X87 | XCR0_SSE | XCR0_AVX;
	const d0WithAvx = cpuid.query(0x0D, 0);
	assert.equal(d0WithAvx.ebx, 832);
	assert.equal(d0WithAvx.ecx, 832);

	const d1 = cpuid.query(0x0D, 1);
	assert.equal(d1.eax, 0x0F);
	assert.equal(d1.ebx, 832);

	const d2 = cpuid.query(0x0D, 2);
	assert.equal(d2.eax, 256);
	assert.equal(d2.ebx, 576);

	// Leaf 0x15 TSC crystal clock: 24 MHz * 250 / 2 = 3.0 GHz
	const l15 = cpuid.query(0x15);
	assert.equal(l15.ecx, 24_000_000);
	assert.equal((l15.ecx * l15.ebx) / l15.eax, 3_000_000_000);

	// Leaf 0x16 processor frequency MHz
	const l16 = cpuid.query(0x16);
	assert.equal(l16.eax, 3000);
	assert.equal(l16.ebx, 4800);
	assert.equal(l16.ecx, 100);

	// Hyper-V delegation hook
	const hv0 = cpuid.query(0x40000000);
	assert.equal(hv0.eax, 0x40000005);
	assert.equal(wordsToAscii([hv0.ebx, hv0.ecx, hv0.edx]), 'Microsoft Hv');

	// Extended leaves 0x80000000..0x80000008
	assert.equal(cpuid.query(0x80000000).eax, 0x80000008);

	const ext1 = cpuid.query(0x80000001);
	assert.ok((ext1.edx & CPUID_EXT1_EDX_LM) !== 0);
	assert.ok((ext1.edx & CPUID_EXT1_EDX_NX) !== 0);
	assert.ok((ext1.edx & CPUID_EXT1_EDX_SYSCALL) !== 0);
	assert.ok((ext1.edx & CPUID_EXT1_EDX_RDTSCP) !== 0);

	const b2 = cpuid.query(0x80000002);
	const b3 = cpuid.query(0x80000003);
	const b4 = cpuid.query(0x80000004);
	const brand = wordsToAscii([
		b2.eax, b2.ebx, b2.ecx, b2.edx,
		b3.eax, b3.ebx, b3.ecx, b3.edx,
		b4.eax, b4.ebx, b4.ecx, b4.edx,
	]);
	assert.ok(brand.includes('Intel(R) Core(TM)'));

	// Invariant TSC
	assert.equal(cpuid.query(0x80000007).edx & 0x100, 0x100);

	// 40-bit PA, 48-bit VA
	const ext8 = cpuid.query(0x80000008);
	assert.equal(ext8.eax & 0xFF, 40);
	assert.equal((ext8.eax >>> 8) & 0xFF, 48);
});

// ============================================================================
// UnifiedMsrBank tests
// ============================================================================

test('UnifiedMsrBank handles EFER, PAT, MTRR, SYSENTER, FSGSBASE, x2APIC, and Hyper-V hooks', () => {
	const x2apicRegs = new Map();
	const hvRegs = new Map();
	let lastDeadline = 0n;

	const msrs = new UnifiedMsrBank({
		onX2ApicRead: (regOff) => x2apicRegs.get(regOff) ?? 0n,
		onX2ApicWrite: (regOff, val) => x2apicRegs.set(regOff, val),
		onHyperVRead: (id) => (hvRegs.has(id) ? hvRegs.get(id) : null),
		onHyperVWrite: (id, val) => {
			hvRegs.set(id, val);
			return true;
		},
		onTscDeadlineWrite: (val) => {
			lastDeadline = val;
		},
	});

	// Architectural reset values
	assert.equal(msrs.read(MSR_IA32_APIC_BASE), APIC_BASE_DEFAULT_BSP);
	assert.equal(msrs.read(MSR_IA32_MTRRCAP), DEFAULT_MTRRCAP);
	assert.equal(msrs.read(MSR_IA32_PAT), DEFAULT_PAT);
	assert.equal(msrs.read(MSR_IA32_MTRR_DEF_TYPE), DEFAULT_MTRR_DEF_TYPE);
	assert.equal(msrs.read(MSR_IA32_ARCH_CAPABILITIES), DEFAULT_ARCH_CAPABILITIES);

	// Read-only MSRs ignore writes
	msrs.write(MSR_IA32_MTRRCAP, 0n);
	msrs.write(MSR_IA32_ARCH_CAPABILITIES, 0n);
	assert.equal(msrs.read(MSR_IA32_MTRRCAP), DEFAULT_MTRRCAP);
	assert.equal(msrs.read(MSR_IA32_ARCH_CAPABILITIES), DEFAULT_ARCH_CAPABILITIES);

	// IA32_SPEC_CTRL & IA32_PRED_CMD (write-only NOP)
	msrs.write(MSR_IA32_SPEC_CTRL, 0xFFn);
	assert.equal(msrs.read(MSR_IA32_SPEC_CTRL), 0x7n);
	msrs.write(MSR_IA32_PRED_CMD, 1n);
	assert.equal(msrs.read(MSR_IA32_PRED_CMD), 0n);

	// IA32_BIOS_SIGN_ID microcode probe pattern
	msrs.write(MSR_IA32_BIOS_SIGN_ID, 0n);
	assert.ok(msrs.read(MSR_IA32_BIOS_SIGN_ID) > 0n);

	// EFER: LMA is hardware-managed by updateLma(cr0Pg, cr4Pae)
	msrs.write(MSR_IA32_EFER, EFER_SCE | EFER_LME | EFER_LMA | EFER_NXE);
	assert.equal(msrs.read(MSR_IA32_EFER), EFER_SCE | EFER_LME | EFER_NXE);
	assert.equal(msrs.updateLma(true, false), false);
	assert.equal(msrs.updateLma(true, true), true);
	assert.equal(msrs.read(MSR_IA32_EFER), EFER_SCE | EFER_LME | EFER_LMA | EFER_NXE);

	// MTRR variable + fixed + PAT
	msrs.write(MSR_IA32_MTRR_PHYSBASE0, 0x0000000000000006n);
	msrs.write(MSR_IA32_MTRR_PHYSMASK0, 0x000000FF80000800n);
	msrs.write(MSR_IA32_MTRR_FIX64K_00000, 0x0606060606060606n);
	msrs.write(MSR_IA32_MTRR_FIX16K_80000, 0x0404040404040404n);
	msrs.write(MSR_IA32_MTRR_FIX4K_C0000 + 3, 0x0101010101010101n);
	msrs.write(MSR_IA32_PAT, 0x0007010600070406n);
	assert.equal(msrs.read(MSR_IA32_MTRR_PHYSBASE0), 0x0000000000000006n);
	assert.equal(msrs.read(MSR_IA32_MTRR_PHYSMASK0), 0x000000FF80000800n);
	assert.equal(msrs.read(MSR_IA32_MTRR_FIX64K_00000), 0x0606060606060606n);
	assert.equal(msrs.read(MSR_IA32_MTRR_FIX16K_80000), 0x0404040404040404n);
	assert.equal(msrs.read(MSR_IA32_MTRR_FIX4K_C0000 + 3), 0x0101010101010101n);
	assert.equal(msrs.read(MSR_IA32_PAT), 0x0007010600070406n);

	// SYSENTER, SYSCALL, FS/GS base, SWAPGS, TSC_AUX, TSC_DEADLINE, XSS
	msrs.write(MSR_IA32_SYSENTER_CS, 0x0008n);
	msrs.write(MSR_IA32_SYSENTER_ESP, 0xFFFF800000100000n);
	msrs.write(MSR_IA32_SYSENTER_EIP, 0xFFFFFFFF80001234n);
	msrs.write(MSR_IA32_STAR, 0x001B000800000000n);
	msrs.write(MSR_IA32_LSTAR, 0xFFFFFFFF80002000n);
	msrs.write(MSR_IA32_CSTAR, 0xFFFFFFFF80003000n);
	msrs.write(MSR_IA32_SFMASK, 0x00000200n);
	msrs.write(MSR_IA32_FS_BASE, 0x00007F0000001000n);
	msrs.write(MSR_IA32_GS_BASE, 0x00007F0000002000n);
	msrs.write(MSR_IA32_KERNEL_GS_BASE, 0xFFFF880000004000n);
	msrs.write(MSR_IA32_TSC_AUX, 0x00000005n);
	msrs.write(MSR_IA32_TSC_DEADLINE, 0x123456789ABCDEF0n);
	msrs.write(MSR_IA32_XSS, 0x0n);

	assert.equal(msrs.read(MSR_IA32_SYSENTER_CS), 0x0008n);
	assert.equal(msrs.read(MSR_IA32_SYSENTER_ESP), 0xFFFF800000100000n);
	assert.equal(msrs.read(MSR_IA32_SYSENTER_EIP), 0xFFFFFFFF80001234n);
	assert.equal(msrs.read(MSR_IA32_STAR), 0x001B000800000000n);
	assert.equal(msrs.read(MSR_IA32_LSTAR), 0xFFFFFFFF80002000n);
	assert.equal(msrs.read(MSR_IA32_CSTAR), 0xFFFFFFFF80003000n);
	assert.equal(msrs.read(MSR_IA32_SFMASK), 0x00000200n);
	assert.equal(msrs.read(MSR_IA32_TSC_AUX), 0x00000005n);
	assert.equal(lastDeadline, 0x123456789ABCDEF0n);

	msrs.swapGs();
	assert.equal(msrs.read(MSR_IA32_GS_BASE), 0xFFFF880000004000n);
	assert.equal(msrs.read(MSR_IA32_KERNEL_GS_BASE), 0x00007F0000002000n);

	// x2APIC delegation (0x802 -> APIC ID register at MMIO offset 0x20)
	msrs.write(MSR_IA32_X2APIC_START + 2, 0x00000007n);
	assert.equal(x2apicRegs.get(0x20), 0x00000007n);
	assert.equal(msrs.read(MSR_IA32_X2APIC_START + 2), 0x00000007n);

	// Hyper-V delegation
	msrs.write(0x40000000, 0x0001000200030004n);
	assert.equal(msrs.read(0x40000000), 0x0001000200030004n);
});

// ============================================================================
// XSAVE / XRSTOR / XGETBV / XSETBV tests
// ============================================================================

test('XSAVE / XRSTOR full 832-byte round-trip (x87 + XMM + YMM_Hi128) and compacted XSAVEC/XSAVES', () => {
	const mem = createFlatMem(4096);
	const state = createXsaveState();
	const opts = { cr4Osxsave: true, cpl: 0 };

	// Enable x87 + SSE + AVX in XCR0
	xsetbv(state, 0, 0x7, 0, opts);

	// Populate x87, XMM, and YMM_Hi128 with distinct patterns
	state.x87Fcw = 0x027F;
	state.x87Fsw = 0x3800;
	state.x87Ftw = 0x55;
	state.x87Fop = 0x0123;
	state.x87Fip = 0x00007FF612345678n;
	state.x87Fdp = 0x00007FF687654321n;
	state.mxcsr = 0x1F81;
	for (let i = 0; i < state.stMm.length; i++) state.stMm[i] = (i * 3 + 1) & 0xFF;
	for (let i = 0; i < state.xmm.length; i++) state.xmm[i] = (i * 5 + 7) & 0xFF;
	for (let i = 0; i < state.ymmHi.length; i++) state.ymmHi[i] = (i * 7 + 13) & 0xFF;

	const addr = 0x0400n; // 64-byte aligned
	xsave(state, mem, addr, 0x7, 0, opts);

	// Verify header XSTATE_BV at +512 and YMM_Hi128 at +576
	assert.equal(mem.readU64(addr + BigInt(XSAVE_HEADER_OFFSET)), 0x7n);
	assert.equal(mem.readU8(addr + BigInt(XSAVE_YMM_HI_OFFSET)), state.ymmHi[0]);
	assert.equal(mem.readU8(addr + BigInt(XSAVE_YMM_HI_OFFSET) + 255n), state.ymmHi[255]);

	// Wipe CPU state and restore via XRSTOR
	const restored = createXsaveState();
	restored.xcr0 = 0x7n;
	xrstor(restored, mem, addr, 0x7, 0, opts);

	assert.equal(restored.x87Fcw, 0x027F);
	assert.equal(restored.x87Fsw, 0x3800);
	assert.equal(restored.x87Ftw, 0x55);
	assert.equal(restored.x87Fop, 0x0123);
	assert.equal(restored.x87Fip, 0x00007FF612345678n);
	assert.equal(restored.x87Fdp, 0x00007FF687654321n);
	assert.equal(restored.mxcsr, 0x1F81);
	assert.deepEqual(restored.stMm, state.stMm);
	assert.deepEqual(restored.xmm, state.xmm);
	assert.deepEqual(restored.ymmHi, state.ymmHi);

	// Clearing AVX bit in XSTATE_BV resets YMM_Hi128 to zero on XRSTOR
	mem.writeU64(addr + BigInt(XSAVE_HEADER_OFFSET), 0x3n);
	xrstor(restored, mem, addr, 0x7, 0, opts);
	assert.ok(restored.ymmHi.every((b) => b === 0));
	assert.deepEqual(restored.xmm, state.xmm);

	// Compacted XSAVEC and supervisor XSAVES / XRSTORS
	const compactAddr = 0x0800n;
	xsavec(state, mem, compactAddr, 0x7, 0, opts);
	assert.equal(mem.readU64(compactAddr + BigInt(XSAVE_HEADER_OFFSET) + 8n), XSAVE_COMPACTED_BIT | 0x7n);

	const fromCompact = createXsaveState();
	fromCompact.xcr0 = 0x7n;
	xrstor(fromCompact, mem, compactAddr, 0x7, 0, opts);
	assert.deepEqual(fromCompact.ymmHi, state.ymmHi);

	const supAddr = 0x0C00n;
	xsaves(state, mem, supAddr, 0x7, 0, opts);
	const fromSup = createXsaveState();
	fromSup.xcr0 = 0x7n;
	xrstors(fromSup, mem, supAddr, 0x7, 0, opts);
	assert.deepEqual(fromSup.xmm, state.xmm);
	assert.deepEqual(fromSup.ymmHi, state.ymmHi);

	// XSAVEOPT succeeds and alignment / CPL0 / OSXSAVE faults trigger
	xsaveopt(state, mem, addr, 0x7, 0, opts);
	assertFault(() => xsave(state, mem, 0x0408n, 0x7, 0, opts), VEC_GP);
	assertFault(() => xsave(state, mem, addr, 0x7, 0, { cr4Osxsave: false }), VEC_UD);
	assertFault(() => xsaves(state, mem, supAddr, 0x7, 0, { cr4Osxsave: true, cpl: 3 }), VEC_GP);
});

test('XGETBV / XSETBV enforce validation rules and ECX=1 XINUSE', () => {
	const state = createXsaveState();
	const ring0 = { cr4Osxsave: true, cpl: 0 };

	// Initial state: XCR0=1, nothing modified so XINUSE=0
	assert.deepEqual(xgetbv(state, 0, ring0), { eax: 1, edx: 0 });
	assert.deepEqual(xgetbv(state, 1, ring0), { eax: 0, edx: 0 });

	// Set XCR0 = x87 | SSE | AVX (0x7)
	xsetbv(state, 0, 0x7, 0, ring0);
	assert.deepEqual(xgetbv(state, 0, ring0), { eax: 7, edx: 0 });

	// Modify XMM and YMM_Hi128 -> ECX=1 reports SSE | AVX (0x6)
	state.xmm[0] = 0x42;
	state.ymmHi[15] = 0x99;
	assert.deepEqual(xgetbv(state, 1, ring0), { eax: 6, edx: 0 });

	// Validation faults
	assertFault(() => xgetbv(state, 0, { cr4Osxsave: false }), VEC_UD);
	assertFault(() => xsetbv(state, 0, 0x3, 0, { cr4Osxsave: false, cpl: 0 }), VEC_UD);
	assertFault(() => xsetbv(state, 0, 0x3, 0, { cr4Osxsave: true, cpl: 3 }), VEC_GP);
	assertFault(() => xsetbv(state, 0, 0x2, 0, ring0), VEC_GP); // bit 0 must be 1
	assertFault(() => xsetbv(state, 0, 0x5, 0, ring0), VEC_GP); // AVX requires SSE
	assertFault(() => xsetbv(state, 0, 0x8, 0, ring0), VEC_GP); // unsupported bit
	assertFault(() => xgetbv(state, 2, ring0), VEC_GP); // invalid XCR index
});

// ============================================================================
// CMPXCHG8B / CMPXCHG16B, FSGSBASE, RDRAND/RDSEED, SYSENTER/SYSEXIT, SMEP/SMAP, INVPCID
// ============================================================================

test('CMPXCHG8B and CMPXCHG16B handle match, mismatch, and 16-byte alignment', () => {
	const mem = createFlatMem(256);

	// CMPXCHG8B match and mismatch
	mem.writeU64(0x10n, 0x1122334455667788n);
	const m8 = cmpxchg8b(mem, 0x10n, 0x55667788, 0x11223344, 0xAABBCCDD, 0x99887766);
	assert.equal(m8.zf, true);
	assert.equal(mem.readU64(0x10n), 0x99887766AABBCCDDn);

	const mm8 = cmpxchg8b(mem, 0x10n, 0x00000000, 0x00000000, 0x1, 0x2);
	assert.equal(mm8.zf, false);
	assert.equal(mm8.eax, 0xAABBCCDD);
	assert.equal(mm8.edx, 0x99887766);
	assert.equal(mem.readU64(0x10n), 0x99887766AABBCCDDn);

	// CMPXCHG16B match
	const addr16 = 0x40n;
	mem.writeU64(addr16, 0x0123456789ABCDEFn);
	mem.writeU64(addr16 + 8n, 0xFEDCBA9876543210n);

	const hit = cmpxchg16b(
		mem,
		addr16,
		0x0123456789ABCDEFn,
		0xFEDCBA9876543210n,
		0xAAAABBBBCCCCDDDDn,
		0x1111222233334444n,
	);
	assert.equal(hit.zf, true);
	assert.equal(mem.readU64(addr16), 0xAAAABBBBCCCCDDDDn);
	assert.equal(mem.readU64(addr16 + 8n), 0x1111222233334444n);

	// CMPXCHG16B mismatch
	const miss = cmpxchg16b(mem, addr16, 0n, 0n, 1n, 2n);
	assert.equal(miss.zf, false);
	assert.equal(miss.rax, 0xAAAABBBBCCCCDDDDn);
	assert.equal(miss.rdx, 0x1111222233334444n);

	// Unaligned CMPXCHG16B -> #GP(0)
	assertFault(() => cmpxchg16b(mem, 0x48n, 0n, 0n, 1n, 2n), VEC_GP);
});

test('FSGSBASE, RDRAND/RDSEED, SYSENTER/SYSEXIT, SMEP/SMAP, INVPCID, and ENDBR', () => {
	const msrs = new UnifiedMsrBank();

	// FSGSBASE gated on CR4.FSGSBASE and canonical check
	assertFault(() => rdfsbase(msrs, { cr4Fsgsbase: false }), VEC_UD);
	wrfsbase(msrs, 0x00007FFFF7FF0000n, { cr4Fsgsbase: true });
	wrgsbase(msrs, 0xFFFF880000001000n, { cr4Fsgsbase: true });
	assert.equal(rdfsbase(msrs, { cr4Fsgsbase: true }), 0x00007FFFF7FF0000n);
	assert.equal(rdgsbase(msrs, { cr4Fsgsbase: true }), 0xFFFF880000001000n);
	assertFault(() => wrfsbase(msrs, 0x0001000000000000n, { cr4Fsgsbase: true }), VEC_GP);

	// RDRAND / RDSEED
	const r16 = rdrand(16);
	const r32 = rdrand(32);
	const r64 = rdrand(64);
	const s64 = rdseed(64);
	assert.equal(r16.cf, true);
	assert.equal(r32.cf, true);
	assert.equal(r64.cf, true);
	assert.equal(s64.cf, true);
	assert.ok(r16.value <= 0xFFFFn);
	assert.ok(r32.value <= 0xFFFFFFFFn);

	// SYSENTER / SYSEXIT
	msrs.write(MSR_IA32_SYSENTER_CS, 0x0008n);
	msrs.write(MSR_IA32_SYSENTER_ESP, 0xFFFF800000200000n);
	msrs.write(MSR_IA32_SYSENTER_EIP, 0xFFFFFFFF80010000n);
	const entered = sysenter(msrs, { rflags: RFLAGS_IF | RFLAGS_VM | 0x2n, isLongMode: true });
	assert.equal(entered.cpl, 0);
	assert.equal(entered.cs, 0x0008);
	assert.equal(entered.ss, 0x0010);
	assert.equal(entered.rip, 0xFFFFFFFF80010000n);
	assert.equal(entered.rsp, 0xFFFF800000200000n);
	assert.equal(entered.rflags & (RFLAGS_IF | RFLAGS_VM), 0n);

	const exited = sysexit(msrs, {
		cpl: 0,
		rdx: 0x0000000000401000n,
		rcx: 0x00007FFFFFFFE000n,
		is64BitOperand: true,
	});
	assert.equal(exited.cpl, 3);
	assert.equal(exited.cs, 0x002B);
	assert.equal(exited.ss, 0x0033);
	assert.equal(exited.rip, 0x0000000000401000n);
	assert.equal(exited.rsp, 0x00007FFFFFFFE000n);

	// SMEP / SMAP (STAC / CLAC)
	const flagsWithAc = stac(0x202n, 0);
	assert.equal(flagsWithAc & RFLAGS_AC, RFLAGS_AC);
	assert.equal(checkSmapViolation(true, 0, flagsWithAc, true), false);
	const flagsNoAc = clac(flagsWithAc, 0);
	assert.equal(flagsNoAc & RFLAGS_AC, 0n);
	assert.equal(checkSmapViolation(true, 0, flagsNoAc, true), true);
	assert.equal(checkSmepViolation(true, 0, true), true);
	assert.equal(checkSmepViolation(true, 3, true), false);
	assertFault(() => stac(0x202n, 3), VEC_UD);

	// INVPCID types 0..3
	const events = [];
	const tlb = {
		invalidateAddress: (pcid, addr) => events.push(['addr', pcid, addr]),
		invalidatePcid: (pcid) => events.push(['pcid', pcid]),
		invalidateAll: (incGlobal) => events.push(['all', incGlobal]),
	};
	invpcid(0, { pcidWord: 42n, linearAddr: 0x00007FFF00001000n }, tlb, { cpl: 0, cr4Pcide: true });
	invpcid(1, { pcidWord: 42n, linearAddr: 0n }, tlb, { cpl: 0, cr4Pcide: true });
	invpcid(2, { pcidWord: 0n, linearAddr: 0n }, tlb, { cpl: 0, cr4Pcide: true });
	invpcid(3, { pcidWord: 0n, linearAddr: 0n }, tlb, { cpl: 0, cr4Pcide: true });
	assert.deepEqual(events, [
		['addr', 42, 0x00007FFF00001000n],
		['pcid', 42],
		['all', true],
		['all', false],
	]);
	assertFault(() => invpcid(4, { pcidWord: 0n, linearAddr: 0n }, tlb, { cpl: 0 }), VEC_GP);
	assertFault(() => invpcid(2, { pcidWord: 0n, linearAddr: 0n }, tlb, { cpl: 3 }), VEC_GP);

	// CET ENDBR32 / ENDBR64 NOPs
	assert.equal(endbr32(), undefined);
	assert.equal(endbr64(), undefined);
});

test('CpuIdController gates X2APIC and TSC_DEADLINE behind explicit config flags', () => {
	const defaultCpuid = new CpuIdController();
	const defLeaf1 = defaultCpuid.query(0x01);
	assert.equal(defLeaf1.ecx & (1 << 21), 0); // X2APIC off by default
	assert.equal(defLeaf1.ecx & (1 << 24), 0); // TSC_DEADLINE off by default

	const optInCpuid = new CpuIdController({ x2apic: true, tscDeadline: true });
	const optLeaf1 = optInCpuid.query(0x01);
	assert.notEqual(optLeaf1.ecx & (1 << 21), 0);
	assert.notEqual(optLeaf1.ecx & (1 << 24), 0);
});
