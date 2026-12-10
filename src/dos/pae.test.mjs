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
	CR4_OSFXSR,
	CR4_OSXMMEXCPT,
	CR4_OSXSAVE,
	CR4_PAE,
	EFER_LMA,
	EFER_LME,
	EFER_NXE,
	EFER_SCE,
	PAE_PTE_A,
	PAE_PTE_D,
	PAE_PTE_G,
	PAE_PTE_NX_HI,
	PAE_PTE_P,
	PAE_PTE_PS,
	PAE_PTE_RW,
	PAE_PTE_US,
	PF_ERR_ID,
	PF_ERR_P,
	PF_ERR_RSVD,
	PF_ERR_US,
	PF_ERR_WR,
	PaeMmu,
	PaeTlb,
	walkPae32,
} = await import('./pae.ts');
const { CpuException, EXC_PF } = await import('./pmode.ts');
const { DosMemory } = await import('./memory.ts');

const CR0_PG = 0x80000000;
const CR0_WP = 0x00010000;
const CR4_PGE = 0x00000080;

// Sparse 64-bit-addressable physical memory mock for testing 36-bit+ PAE addresses.
class SparsePhysMem {
	constructor() {
		this.words = new Map();
	}

	read32(physAddr) {
		return (this.words.get(physAddr) ?? 0) >>> 0;
	}

	write32(physAddr, val) {
		this.words.set(physAddr, val >>> 0);
	}

	write64(physAddr, lo, hi = 0) {
		this.write32(physAddr, lo >>> 0);
		this.write32(physAddr + 4, hi >>> 0);
	}

	read64Lo(physAddr) {
		return this.read32(physAddr);
	}
}

function writePaeEntry(mem, addr, physAddr, lowFlags, nx = false) {
	const lo = ((physAddr & 0xFFFFF000) | (lowFlags & 0xFFF)) >>> 0;
	const hi = (Math.floor(physAddr / 0x100000000) | (nx ? PAE_PTE_NX_HI : 0)) >>> 0;
	mem.write64(addr, lo, hi);
}

function expectPageFault(fn, expectedErr, expectedCr2) {
	let caught = null;
	try {
		fn();
	} catch (err) {
		caught = err;
	}
	assert.ok(caught instanceof CpuException, 'Expected CpuException');
	assert.equal(caught.vector, EXC_PF, 'Expected #PF vector (14)');
	assert.equal(caught.errorCode, expectedErr, `Expected #PF errorCode 0x${expectedErr.toString(16)}`);
	if (expectedCr2 !== undefined) {
		assert.equal(caught.cr2, expectedCr2 >>> 0, `Expected CR2 0x${(expectedCr2 >>> 0).toString(16)}`);
	}
	return caught;
}

test('exported CR4 and EFER constants match Intel x86 bit positions', () => {
	assert.equal(CR4_PAE, 1 << 5);
	assert.equal(CR4_OSFXSR, 1 << 9);
	assert.equal(CR4_OSXMMEXCPT, 1 << 10);
	assert.equal(CR4_OSXSAVE, 1 << 18);
	assert.equal(EFER_SCE, 1);
	assert.equal(EFER_LME, 1 << 8);
	assert.equal(EFER_LMA, 1 << 10);
	assert.equal(EFER_NXE, 1 << 11);
});

test('4 KiB 3-level PAE32 translation across PDPT entries and 36-bit physical addresses', () => {
	const mem = new SparsePhysMem();
	const pdpt = 0x00010020; // 32-byte aligned (not 4 KiB aligned)
	const pd0 = 0x00020000;
	const pd3 = 0x00030000;
	const pt0 = 0x00040000;
	const pt3 = 0x00050000;

	// PDPT[0] -> pd0, PDPT[3] -> pd3
	writePaeEntry(mem, pdpt + 0 * 8, pd0, PAE_PTE_P);
	writePaeEntry(mem, pdpt + 3 * 8, pd3, PAE_PTE_P);

	// Virtual 0x00201ABC -> PDPT[0], PD[1], PT[1], offset 0xABC -> phys 0x80005ABC (bit 31 set)
	writePaeEntry(mem, pd0 + 1 * 8, pt0, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	writePaeEntry(mem, pt0 + 1 * 8, 0x80005000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);

	// Virtual 0xC0402345 -> PDPT[3], PD[2], PT[2], offset 0x345 -> 36-bit phys 0x1_2345_6345
	writePaeEntry(mem, pd3 + 2 * 8, pt3, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	writePaeEntry(mem, pt3 + 2 * 8, 0x123456000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);

	const mmu = new PaeMmu(mem);
	mmu.setCr3(pdpt | 0x1F); // low 5 bits ignored by PAE CR3 mask 0xFFFFFFE0
	mmu.setCr4(CR4_PAE);
	mmu.setCr0(CR0_PG);

	// First walk (TLB miss)
	assert.equal(mmu.translate(0x00201ABC, 'read', true), 0x80005ABC);
	assert.equal(mmu.translate(0xC0402345, 'read', true), 0x123456345);

	// Second access (TLB hit must preserve bit 31 and high 36-bit physical address)
	assert.equal(mmu.translate(0x00201FFF, 'read', true), 0x80005FFF);
	assert.equal(mmu.translate(0xC0402001, 'read', true), 0x123456001);
});

test('2 MiB large page translation and reserved-bit check', () => {
	const mem = new SparsePhysMem();
	const pdpt = 0x00010000;
	const pd1 = 0x00020000;

	// PDPT[1] covers 0x40000000..0x7FFFFFFF
	writePaeEntry(mem, pdpt + 1 * 8, pd1, PAE_PTE_P);

	// PD[3] -> 2 MiB page at 36-bit physical base 0x2_0040_0000
	writePaeEntry(mem, pd1 + 3 * 8, 0x200400000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_PS);

	// PD[4] -> 2 MiB page with reserved bit 15 set (bits 20:13 must be 0)
	mem.write64(pd1 + 4 * 8, 0x00600000 | 0x8000 | PAE_PTE_P | PAE_PTE_RW | PAE_PTE_PS, 0);

	const mmu = new PaeMmu(mem);
	mmu.setCr3(pdpt);
	mmu.setCr4(CR4_PAE);
	mmu.setCr0(CR0_PG);

	// Virtual 0x40600000 + 0x123456 -> PDPT[1], PD[3], offset 0x123456
	const vaddr = 0x40723456;
	assert.equal(mmu.translate(vaddr, 'read', true), 0x200523456);
	// Second access in same 4 KiB slot hits TLB
	assert.equal(mmu.translate(0x40723789, 'read', true), 0x200523789);
	// Another 4 KiB offset in same 2 MiB page
	assert.equal(mmu.translate(0x407FF111, 'read', true), 0x2005FF111);

	// Reserved bit in 2 MiB PDE raises #PF with P=1 | RSVD=1
	const badVaddr = 0x40800100;
	expectPageFault(() => mmu.translate(badVaddr, 'read', false), PF_ERR_P | PF_ERR_RSVD, badVaddr);
	assert.equal(mmu.cr2, badVaddr);
});

test('NX / Execute-Disable (bit 63) faults with I/D bit 4 when EFER.NXE is enabled', () => {
	const mem = new SparsePhysMem();
	const pdpt = 0x00010000;
	const pd = 0x00020000;
	const pt = 0x00030000;

	writePaeEntry(mem, pdpt + 0 * 8, pd, PAE_PTE_P);
	writePaeEntry(mem, pd + 0 * 8, pt, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	// PTE[0]: NX=1 on 4 KiB page
	writePaeEntry(mem, pt + 0 * 8, 0x00100000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US, true);
	// PD[1]: NX=1 on 2 MiB large page
	writePaeEntry(mem, pd + 1 * 8, 0x00200000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_PS, true);
	// PD[2]: NX=1 on PDE pointing to PT whose PTE has NX=0 (effective NX = pdeNx || pteNx)
	const pt2 = 0x00040000;
	writePaeEntry(mem, pd + 2 * 8, pt2, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US, true);
	writePaeEntry(mem, pt2 + 0 * 8, 0x00400000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US, false);

	const mmu = new PaeMmu(mem);
	mmu.setCr3(pdpt);
	mmu.setCr4(CR4_PAE);
	mmu.setEfer(EFER_NXE);
	mmu.setCr0(CR0_PG);

	// Read and write succeed on NX page, and populate TLB.
	assert.equal(mmu.translate(0x00000100, 'read', true), 0x00100100);
	assert.equal(mmu.translate(0x00000100, 'write', true), 0x00100100);

	// Exec on TLB-cached NX 4 KiB page faults with P=1, U/S=1, I/D=1 (user) and P=1, I/D=1 (supervisor).
	expectPageFault(() => mmu.translate(0x00000100, 'exec', true), PF_ERR_P | PF_ERR_US | PF_ERR_ID, 0x00000100);
	assert.equal(mmu.cr2, 0x00000100);
	expectPageFault(() => mmu.translate(0x00000100, 'exec', false), PF_ERR_P | PF_ERR_ID, 0x00000100);

	// Exec on 2 MiB NX page faults with I/D bit 4.
	expectPageFault(() => mmu.translate(0x00200040, 'exec', false), PF_ERR_P | PF_ERR_ID, 0x00200040);

	// Exec on 4 KiB page inheriting NX from PDE faults with I/D bit 4.
	expectPageFault(() => mmu.translate(0x00400010, 'exec', true), PF_ERR_P | PF_ERR_US | PF_ERR_ID, 0x00400010);

	// Disabling EFER.NXE makes bit 63 a reserved bit -> #PF with RSVD=1 and I/D=0.
	mmu.setEfer(0);
	expectPageFault(() => mmu.translate(0x00000100, 'read', false), PF_ERR_P | PF_ERR_RSVD, 0x00000100);
	expectPageFault(() => mmu.translate(0x00000100, 'exec', false), PF_ERR_P | PF_ERR_RSVD, 0x00000100);
});

test('PDPTE not-present and reserved-bit checks', () => {
	const mem = new SparsePhysMem();
	const pdpt = 0x00010000;
	// PDPT[0] not present
	mem.write64(pdpt + 0 * 8, 0, 0);
	// PDPT[1] has reserved low bit 1 (R/W is reserved in PAE32 PDPTE)
	mem.write64(pdpt + 1 * 8, 0x00020000 | PAE_PTE_P | PAE_PTE_RW, 0);
	// PDPT[2] has bit 63 set (always reserved in PAE32 PDPTE, even with EFER.NXE=1)
	mem.write64(pdpt + 2 * 8, 0x00030000 | PAE_PTE_P, PAE_PTE_NX_HI);

	const mmu = new PaeMmu(mem);
	mmu.setCr3(pdpt);
	mmu.setCr4(CR4_PAE);
	mmu.setEfer(EFER_NXE);
	mmu.setCr0(CR0_PG);

	expectPageFault(() => mmu.translate(0x00001000, 'read', false), 0, 0x00001000);
	expectPageFault(() => mmu.translate(0x00001000, 'write', true), PF_ERR_WR | PF_ERR_US, 0x00001000);
	expectPageFault(() => mmu.translate(0x00001000, 'exec', false), PF_ERR_ID, 0x00001000);

	expectPageFault(() => mmu.translate(0x40001000, 'read', false), PF_ERR_P | PF_ERR_RSVD, 0x40001000);
	expectPageFault(() => mmu.translate(0x80001000, 'read', false), PF_ERR_P | PF_ERR_RSVD, 0x80001000);
});

test('user/supervisor and write protection (CR0.WP) enforcement', () => {
	const mem = new SparsePhysMem();
	const pdpt = 0x00010000;
	const pd = 0x00020000;
	const pt = 0x00030000;

	writePaeEntry(mem, pdpt, pd, PAE_PTE_P);
	writePaeEntry(mem, pd + 0 * 8, pt, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	// PTE[0]: supervisor-only, read/write
	writePaeEntry(mem, pt + 0 * 8, 0x00100000, PAE_PTE_P | PAE_PTE_RW);
	// PTE[1]: user-accessible, read-only
	writePaeEntry(mem, pt + 1 * 8, 0x00101000, PAE_PTE_P | PAE_PTE_US);

	const mmu = new PaeMmu(mem);
	mmu.setCr3(pdpt);
	mmu.setCr4(CR4_PAE);
	mmu.setCr0(CR0_PG); // WP=0

	// Supervisor can read/write PTE[0], user faults with P|US
	assert.equal(mmu.translate(0x00000010, 'write', false), 0x00100010);
	expectPageFault(() => mmu.translate(0x00000010, 'read', true), PF_ERR_P | PF_ERR_US, 0x00000010);

	// User read of read-only PTE[1] succeeds, user write faults with P|WR|US
	assert.equal(mmu.translate(0x00001020, 'read', true), 0x00101020);
	expectPageFault(() => mmu.translate(0x00001020, 'write', true), PF_ERR_P | PF_ERR_WR | PF_ERR_US, 0x00001020);

	// Supervisor write to read-only PTE[1] succeeds when WP=0
	assert.equal(mmu.translate(0x00001020, 'write', false), 0x00101020);

	// Enabling CR0.WP blocks supervisor writes to read-only PTE[1]
	mmu.setCr0(CR0_PG | CR0_WP);
	expectPageFault(() => mmu.translate(0x00001020, 'write', false), PF_ERR_P | PF_ERR_WR, 0x00001020);
});

test('Accessed (A) and Dirty (D) bits update accurately on 4 KiB and 2 MiB pages', () => {
	const mem = new SparsePhysMem();
	const pdpt = 0x00010000;
	const pd = 0x00020000;
	const pt = 0x00030000;

	writePaeEntry(mem, pdpt, pd, PAE_PTE_P);
	writePaeEntry(mem, pd + 0 * 8, pt, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	writePaeEntry(mem, pt + 0 * 8, 0x00100000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	// PTE[1]: supervisor-only (to verify faulting access does not set A or D)
	writePaeEntry(mem, pt + 1 * 8, 0x00101000, PAE_PTE_P | PAE_PTE_RW);
	// PD[1]: 2 MiB large page
	writePaeEntry(mem, pd + 1 * 8, 0x00200000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_PS);

	const mmu = new PaeMmu(mem);
	mmu.setCr3(pdpt);
	mmu.setCr4(CR4_PAE);
	mmu.setCr0(CR0_PG);

	// Read on 4 KiB page sets PDE.A and PTE.A, but NOT PTE.D.
	assert.equal(mmu.translate(0x00000000, 'read', true), 0x00100000);
	assert.notEqual(mem.read64Lo(pd + 0 * 8) & PAE_PTE_A, 0, 'PDE.A should be set');
	assert.notEqual(mem.read64Lo(pt + 0 * 8) & PAE_PTE_A, 0, 'PTE.A should be set');
	assert.equal(mem.read64Lo(pt + 0 * 8) & PAE_PTE_D, 0, 'PTE.D must remain clear after read');

	// Write to the already TLB-cached clean page must fall through TLB and set PTE.D.
	assert.equal(mmu.translate(0x00000004, 'write', true), 0x00100004);
	assert.notEqual(mem.read64Lo(pt + 0 * 8) & PAE_PTE_D, 0, 'PTE.D should be set after write');

	// Faulting user access on PTE[1] must NOT set PTE.A or PTE.D.
	expectPageFault(() => mmu.translate(0x00001000, 'write', true), PF_ERR_P | PF_ERR_WR | PF_ERR_US, 0x00001000);
	assert.equal(mem.read64Lo(pt + 1 * 8) & (PAE_PTE_A | PAE_PTE_D), 0, 'Faulting leaf must not set A/D');

	// 2 MiB page: read sets A only, write sets D.
	assert.equal(mmu.translate(0x00200000, 'read', true), 0x00200000);
	assert.notEqual(mem.read64Lo(pd + 1 * 8) & PAE_PTE_A, 0, '2 MiB PDE.A should be set');
	assert.equal(mem.read64Lo(pd + 1 * 8) & PAE_PTE_D, 0, '2 MiB PDE.D must remain clear after read');
	assert.equal(mmu.translate(0x00200008, 'write', true), 0x00200008);
	assert.notEqual(mem.read64Lo(pd + 1 * 8) & PAE_PTE_D, 0, '2 MiB PDE.D should be set after write');
});

test('TLB caching, invlpg, and invalidateAll(includeGlobal) behavior', () => {
	const mem = new SparsePhysMem();
	const pdpt = 0x00010000;
	const pd = 0x00020000;
	const pt = 0x00030000;

	writePaeEntry(mem, pdpt, pd, PAE_PTE_P);
	writePaeEntry(mem, pd + 0 * 8, pt, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	// PTE[0]: non-global
	writePaeEntry(mem, pt + 0 * 8, 0x00100000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	// PTE[1]: global
	writePaeEntry(mem, pt + 1 * 8, 0x00101000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_G);
	// PD[1]: 2 MiB large page
	writePaeEntry(mem, pd + 1 * 8, 0x00200000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_PS);

	const mmu = new PaeMmu(mem);
	mmu.setCr3(pdpt);
	mmu.setCr4(CR4_PAE | CR4_PGE);
	mmu.setCr0(CR0_PG);

	// Populate TLB for PTE[0], PTE[1], and two offsets in the 2 MiB page.
	assert.equal(mmu.translate(0x00000000, 'read', true), 0x00100000);
	assert.equal(mmu.translate(0x00001000, 'read', true), 0x00101000);
	assert.equal(mmu.translate(0x00200000, 'read', true), 0x00200000);
	assert.equal(mmu.translate(0x00210000, 'read', true), 0x00210000);

	// Remap all three entries in memory without flushing TLB.
	writePaeEntry(mem, pt + 0 * 8, 0x00300000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	writePaeEntry(mem, pt + 1 * 8, 0x00301000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_G);
	writePaeEntry(mem, pd + 1 * 8, 0x00600000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_PS);

	// Stale TLB entries still serve old physical addresses.
	assert.equal(mmu.translate(0x00000000, 'read', true), 0x00100000);
	assert.equal(mmu.translate(0x00001000, 'read', true), 0x00101000);
	assert.equal(mmu.translate(0x00210000, 'read', true), 0x00210000);

	// invalidateAll(false) flushes non-global PTE[0] and 2 MiB page, but keeps global PTE[1].
	mmu.invalidateAll(false);
	assert.equal(mmu.translate(0x00000000, 'read', true), 0x00300000);
	assert.equal(mmu.translate(0x00001000, 'read', true), 0x00101000, 'Global page should survive non-global flush');
	assert.equal(mmu.translate(0x00210000, 'read', true), 0x00610000);

	// invlpg invalidates even a global page.
	mmu.invlpg(0x00001000);
	assert.equal(mmu.translate(0x00001000, 'read', true), 0x00301000);

	// invlpg on any address in a 2 MiB large page invalidates cached sub-pages in that 2 MiB region.
	writePaeEntry(mem, pd + 1 * 8, 0x00800000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_PS);
	assert.equal(mmu.translate(0x00210000, 'read', true), 0x00610000);
	mmu.invlpg(0x00200000);
	assert.equal(mmu.translate(0x00210000, 'read', true), 0x00810000);

	// invalidateAll(true) flushes global pages as well.
	writePaeEntry(mem, pt + 1 * 8, 0x00501000, PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US | PAE_PTE_G);
	assert.equal(mmu.translate(0x00001000, 'read', true), 0x00301000);
	mmu.invalidateAll(true);
	assert.equal(mmu.translate(0x00001000, 'read', true), 0x00501000);
});

test('standalone walkPae32 + PaeTlb works directly with DosMemory', () => {
	const dosMem = new DosMemory(16);
	const pdpt = 0x00100000;
	const pd = 0x00101000;
	const pt = 0x00102000;

	dosMem.write32(pdpt, pd | PAE_PTE_P);
	dosMem.write32(pdpt + 4, 0);
	dosMem.write32(pd, pt | PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	dosMem.write32(pd + 4, 0);
	dosMem.write32(pt + 2 * 8, 0x00205000 | PAE_PTE_P | PAE_PTE_RW | PAE_PTE_US);
	dosMem.write32(pt + 2 * 8 + 4, 0);

	const tlb = new PaeTlb();
	const phys = walkPae32(dosMem, 0x00002777, {
		cr3: pdpt,
		access: 'read',
		isUser: true,
		wp: true,
		pge: true,
		eferNxe: true,
		tlb,
	});
	assert.equal(phys, 0x00205777);
	assert.equal(tlb.lookup(0x00002888, 'read', true, true, true), 0x00205888);
});
