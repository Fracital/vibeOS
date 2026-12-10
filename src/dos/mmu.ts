// vibeDOS i386 2-level Paging MMU (4 KiB pages + 4 MiB PSE pages) with 4096-entry direct-mapped TLB.

import {
	DosMemory,
	WASM_META_TLB_FLAGS_OFF,
	WASM_META_TLB_PHYS_OFF,
	WASM_META_TLB_TAG_OFF,
} from './memory';
import { CpuException, EXC_PF } from './pmode';

export const CR0_PE = 0x00000001;
export const CR0_MP = 0x00000002;
export const CR0_EM = 0x00000004;
export const CR0_TS = 0x00000008;
export const CR0_ET = 0x00000010;
export const CR0_NE = 0x00000020;
export const CR0_WP = 0x00010000;
export const CR0_PG = 0x80000000;

export const CR4_PSE = 0x00000010; // Page Size Extensions (4 MiB pages)
export const CR4_PAE = 0x00000020; // Physical Address Extension (3-level 64-bit PTEs)
export const CR4_PGE = 0x00000080; // Page Global Enable

export const PTE_P = 0x001;  // Present
export const PTE_RW = 0x002; // Read/Write
export const PTE_US = 0x004; // User/Supervisor
export const PTE_A = 0x020;  // Accessed
export const PTE_D = 0x040;  // Dirty
export const PTE_PS = 0x080; // Page Size (4 MiB in PDE when CR4.PSE = 1)
export const PTE_G = 0x100;  // Global

const TLB_SIZE = 4096;
const TLB_MASK = TLB_SIZE - 1;
const TLB_INVALID_TAG = 0xFFFFFFFF;

export const TLB_FLAG_PRESENT = 0x01;
export const TLB_FLAG_WRITABLE = 0x02;
export const TLB_FLAG_USER = 0x04;
export const TLB_FLAG_DIRTY = 0x08;
export const TLB_FLAG_GLOBAL = 0x10;
export const TLB_FLAG_DIRECT_RAM = 0x20;
export const TLB_FLAG_NX = 0x40;

const PTE_NX_HI = 0x80000000;
const PF_ERR_ID = 0x10;

export class X86Mmu {
	readonly memory: DosMemory;

	// 4096-entry direct-mapped TLB indexed by (linearAddr >>> 12) & 0xFFF.
	readonly tlbTag: Uint32Array;
	readonly tlbPhys: Uint32Array;
	readonly tlbFlags: Uint8Array;

	cr0 = CR0_ET;
	cr2 = 0;
	cr3 = 0;
	cr4 = 0;

	pagingActive = false;
	wpActive = false;
	eferLma = false;
	eferNxe = false;
	tlbEpoch = 0;

	constructor(memory: DosMemory, useWasmTlb = true) {
		this.memory = memory;
		if (useWasmTlb && memory.wasmMemory !== null) {
			const buf = memory.wasmMemory.buffer;
			this.tlbTag = new Uint32Array(buf, memory.metaBase + WASM_META_TLB_TAG_OFF, TLB_SIZE);
			this.tlbPhys = new Uint32Array(buf, memory.metaBase + WASM_META_TLB_PHYS_OFF, TLB_SIZE);
			this.tlbFlags = new Uint8Array(buf, memory.metaBase + WASM_META_TLB_FLAGS_OFF, TLB_SIZE);
		} else {
			this.tlbTag = new Uint32Array(TLB_SIZE);
			this.tlbPhys = new Uint32Array(TLB_SIZE);
			this.tlbFlags = new Uint8Array(TLB_SIZE);
		}
		this.tlbTag.fill(TLB_INVALID_TAG);
	}

	get pagingEnabled(): boolean {
		return (this.cr0 & CR0_PG) !== 0;
	}

	get writeProtect(): boolean {
		return (this.cr0 & CR0_WP) !== 0;
	}

	get pseEnabled(): boolean {
		return (this.cr4 & CR4_PSE) !== 0;
	}

	get paeEnabled(): boolean {
		return (this.cr4 & CR4_PAE) !== 0;
	}

	get pgeEnabled(): boolean {
		return (this.cr4 & CR4_PGE) !== 0;
	}

	reset(): void {
		this.cr0 = CR0_ET;
		this.cr2 = 0;
		this.cr3 = 0;
		this.cr4 = 0;
		this.pagingActive = false;
		this.wpActive = false;
		this.eferLma = false;
		this.eferNxe = false;
		this.flushTlb(true);
	}

	exportState(): { cr0: number; cr2: number; cr3: number; cr4: number } {
		return {
			cr0: this.cr0 >>> 0,
			cr2: this.cr2 >>> 0,
			cr3: this.cr3 >>> 0,
			cr4: this.cr4 >>> 0,
		};
	}

	importState(state: { cr0: number; cr2: number; cr3: number; cr4: number }): void {
		this.cr0 = state.cr0 >>> 0;
		this.cr2 = state.cr2 >>> 0;
		this.cr3 = state.cr3 >>> 0;
		this.cr4 = state.cr4 >>> 0;
		this.pagingActive = (this.cr0 & CR0_PG) !== 0;
		this.wpActive = (this.cr0 & CR0_WP) !== 0;
		this.flushTlb(true);
	}

	setCr0(val: number): void {
		const prev = this.cr0;
		this.cr0 = val >>> 0;
		this.pagingActive = (this.cr0 & CR0_PG) !== 0;
		this.wpActive = (this.cr0 & CR0_WP) !== 0;
		if (((prev ^ this.cr0) & (CR0_PG | CR0_WP)) !== 0) {
			this.flushTlb(true);
		}
	}

	setCr3(val: number): void {
		this.cr3 = val >>> 0;
		this.flushTlb(false);
	}

	setCr4(val: number): void {
		const prev = this.cr4;
		this.cr4 = val >>> 0;
		if (((prev ^ this.cr4) & (CR4_PSE | CR4_PAE | CR4_PGE)) !== 0) {
			this.flushTlb(true);
		}
	}

	setLongMode(lma: boolean, nxe: boolean): void {
		if (this.eferLma !== lma || this.eferNxe !== nxe) {
			this.eferLma = lma;
			this.eferNxe = nxe;
			this.flushTlb(true);
		}
	}

	flushTlb(flushGlobal = false): void {
		this.tlbEpoch = (this.tlbEpoch + 1) | 0;
		if (flushGlobal || !this.pgeEnabled) {
			this.tlbTag.fill(TLB_INVALID_TAG);
			this.tlbFlags.fill(0);
			return;
		}
		for (let i = 0; i < TLB_SIZE; i++) {
			if ((this.tlbFlags[i] & TLB_FLAG_GLOBAL) === 0) {
				this.tlbTag[i] = TLB_INVALID_TAG;
				this.tlbFlags[i] = 0;
			}
		}
	}

	invlpg(linearAddr: number): void {
		this.tlbEpoch = (this.tlbEpoch + 1) | 0;
		const slot = ((linearAddr >>> 12) & TLB_MASK);
		this.tlbTag[slot] = TLB_INVALID_TAG;
		this.tlbFlags[slot] = 0;
	}

	// Fast TLB-only lookup returning direct physical byte offset, or -1 on miss/permission check.
	translateFast(linearAddr: number, isWrite: boolean, isUser: boolean): number {
		const lin = linearAddr >>> 0;
		if (!this.pagingActive) return lin;
		const vpn = lin >>> 12;
		const slot = vpn & TLB_MASK;
		if (this.tlbTag[slot] !== vpn) return -1;
		const flags = this.tlbFlags[slot];
		if (isUser && (flags & TLB_FLAG_USER) === 0) return -1;
		if (isWrite) {
			if ((flags & TLB_FLAG_DIRTY) === 0) return -1;
			if ((flags & TLB_FLAG_WRITABLE) === 0 && (isUser || this.wpActive)) return -1;
		}
		return (this.tlbPhys[slot] | (lin & 0xFFF)) >>> 0;
	}

	// Resolve a 4 KiB code page to its direct RAM physical base, or -1 if non-RAM.
	translateCodePage(linearPage: number, isUser: boolean): number {
		const page = linearPage & 0xFFFFF000;
		const phys = this.pagingActive
			? this.translateLinear(page >>> 0, false, isUser, true)
			: (page >>> 0);
		const p = this.memory.a20Enabled ? phys : ((phys & 0xFFEFFFFF) >>> 0);
		if (!this.memory.hasLowMmio && (p < 0xA0000 || (p >= 0x100000 && p + 0x1000 <= this.memory.ramSize))) {
			return p;
		}
		return -1;
	}

	// Translate a 32-bit linear address to a 32-bit physical address.
	// Fast bypass when CR0.PG is 0 (zero overhead in real mode and unpaged protected mode).
	translateLinear(linearAddr: number, isWrite: boolean, isUser: boolean, isExec = false): number {
		const lin = linearAddr >>> 0;
		if ((this.cr0 & CR0_PG) === 0) {
			return lin;
		}

		const vpn = lin >>> 12;
		const slot = vpn & TLB_MASK;
		if (this.tlbTag[slot] === vpn) {
			const flags = this.tlbFlags[slot];
			const userOk = !isUser || (flags & TLB_FLAG_USER) !== 0;
			const writeOk =
				!isWrite ||
				(flags & TLB_FLAG_WRITABLE) !== 0 ||
				(!isUser && (this.cr0 & CR0_WP) === 0);
			const execOk = !isExec || !this.eferNxe || (flags & TLB_FLAG_NX) === 0;
			if (userOk && writeOk && execOk) {
				if (!isWrite || (flags & TLB_FLAG_DIRTY) !== 0) {
					return (this.tlbPhys[slot] | (lin & 0xFFF)) >>> 0;
				}
			}
		}

		return this.walkPageTables(lin, isWrite, isUser, isExec);
	}

	private raisePageFault(
		linearAddr: number,
		present: boolean,
		isWrite: boolean,
		isUser: boolean,
		isExec = false,
	): never {
		const err =
			(present ? 1 : 0) |
			(isWrite ? 2 : 0) |
			(isUser ? 4 : 0) |
			(isExec && this.eferNxe ? PF_ERR_ID : 0);
		this.cr2 = linearAddr >>> 0;
		throw new CpuException(EXC_PF, err, this.cr2);
	}

	private walkPageTables(lin: number, isWrite: boolean, isUser: boolean, isExec = false): number {
		if (this.eferLma) {
			return this.walkLongModePageTables(lin, isWrite, isUser, isExec);
		}
		if ((this.cr4 & CR4_PAE) !== 0) {
			return this.walkPaePageTables(lin, isWrite, isUser, isExec);
		}
		const pdBase = (this.cr3 & 0xFFFFF000) >>> 0;
		const pdeIdx = (lin >>> 22) & 0x3FF;
		const pdeAddr = (pdBase + (pdeIdx << 2)) >>> 0;
		let pde = this.memory.read32(pdeAddr);

		if ((pde & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser);
		}

		// 4 MiB PSE page when CR4.PSE is enabled and PDE.PS is set.
		if ((this.cr4 & CR4_PSE) !== 0 && (pde & PTE_PS) !== 0) {
			const writable = (pde & PTE_RW) !== 0;
			const user = (pde & PTE_US) !== 0;
			if (isUser && !user) {
				this.raisePageFault(lin, true, isWrite, true);
			}
			if (isWrite && !writable && (isUser || (this.cr0 & CR0_WP) !== 0)) {
				this.raisePageFault(lin, true, true, isUser);
			}

			const neededBits = PTE_A | (isWrite ? PTE_D : 0);
			if ((pde & neededBits) !== neededBits) {
				pde = (pde | neededBits) >>> 0;
				this.memory.write32(pdeAddr, pde);
			}

			const physPage = ((pde & 0xFFC00000) | (lin & 0x003FF000)) >>> 0;
			this.fillTlb(lin >>> 12, physPage, writable, user, (pde & PTE_D) !== 0, (pde & PTE_G) !== 0);
			return (physPage | (lin & 0xFFF)) >>> 0;
		}

		// 4 KiB 2-level page table walk.
		if ((pde & PTE_A) === 0) {
			pde = (pde | PTE_A) >>> 0;
			this.memory.write32(pdeAddr, pde);
		}

		const ptBase = (pde & 0xFFFFF000) >>> 0;
		const pteIdx = (lin >>> 12) & 0x3FF;
		const pteAddr = (ptBase + (pteIdx << 2)) >>> 0;
		let pte = this.memory.read32(pteAddr);

		if ((pte & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser);
		}

		const writable = ((pde & pte) & PTE_RW) !== 0;
		const user = ((pde & pte) & PTE_US) !== 0;
		if (isUser && !user) {
			this.raisePageFault(lin, true, isWrite, true);
		}
		if (isWrite && !writable && (isUser || (this.cr0 & CR0_WP) !== 0)) {
			this.raisePageFault(lin, true, true, isUser);
		}

		const neededBits = PTE_A | (isWrite ? PTE_D : 0);
		if ((pte & neededBits) !== neededBits) {
			pte = (pte | neededBits) >>> 0;
			this.memory.write32(pteAddr, pte);
		}

		const physPage = (pte & 0xFFFFF000) >>> 0;
		this.fillTlb(lin >>> 12, physPage, writable, user, (pte & PTE_D) !== 0, (pte & PTE_G) !== 0);
		return (physPage | (lin & 0xFFF)) >>> 0;
	}

	// IA-32e 4-level PML4 page table walk for 32-bit linear addresses in Compatibility Mode
	// (PML4[0] -> PDPT (1 GiB huge page) -> PD (2 MiB huge page) -> PT (4 KiB page) + NX).
	private walkLongModePageTables(lin: number, isWrite: boolean, isUser: boolean, isExec: boolean): number {
		const pml4Base = (this.cr3 & 0xFFFFF000) >>> 0;
		let pml4eLo = this.memory.read32(pml4Base);
		const pml4eHi = this.memory.read32((pml4Base + 4) >>> 0);
		if ((pml4eLo & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser, isExec);
		}
		if ((pml4eLo & PTE_A) === 0) {
			pml4eLo = (pml4eLo | PTE_A) >>> 0;
			this.memory.write32(pml4Base, pml4eLo);
		}
		let effRw = (pml4eLo & PTE_RW) !== 0;
		let effUs = (pml4eLo & PTE_US) !== 0;
		let effNx = (pml4eHi & PTE_NX_HI) !== 0;

		const pdptBase = (pml4eLo & 0xFFFFF000) >>> 0;
		const pdptIdx = (lin >>> 30) & 3;
		const pdptAddr = (pdptBase + (pdptIdx << 3)) >>> 0;
		let pdpteLo = this.memory.read32(pdptAddr);
		const pdpteHi = this.memory.read32((pdptAddr + 4) >>> 0);
		if ((pdpteLo & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser, isExec);
		}
		effRw = effRw && (pdpteLo & PTE_RW) !== 0;
		effUs = effUs && (pdpteLo & PTE_US) !== 0;
		effNx = effNx || (pdpteHi & PTE_NX_HI) !== 0;

		// 1 GiB huge page
		if ((pdpteLo & PTE_PS) !== 0) {
			if (isUser && !effUs) {
				this.raisePageFault(lin, true, isWrite, true, isExec);
			}
			if (isWrite && !effRw && (isUser || (this.cr0 & CR0_WP) !== 0)) {
				this.raisePageFault(lin, true, true, isUser, isExec);
			}
			if (isExec && effNx && this.eferNxe) {
				this.raisePageFault(lin, true, false, isUser, true);
			}
			const neededBits = PTE_A | (isWrite ? PTE_D : 0);
			if ((pdpteLo & neededBits) !== neededBits) {
				pdpteLo = (pdpteLo | neededBits) >>> 0;
				this.memory.write32(pdptAddr, pdpteLo);
			}
			const physPage = ((pdpteLo & 0xC0000000) | (lin & 0x3FFFF000)) >>> 0;
			this.fillTlb(lin >>> 12, physPage, effRw, effUs, (pdpteLo & PTE_D) !== 0, (pdpteLo & PTE_G) !== 0, effNx);
			return (physPage | (lin & 0xFFF)) >>> 0;
		}
		if ((pdpteLo & PTE_A) === 0) {
			pdpteLo = (pdpteLo | PTE_A) >>> 0;
			this.memory.write32(pdptAddr, pdpteLo);
		}

		const pdBase = (pdpteLo & 0xFFFFF000) >>> 0;
		const pdeIdx = (lin >>> 21) & 0x1FF;
		const pdeAddr = (pdBase + (pdeIdx << 3)) >>> 0;
		let pdeLo = this.memory.read32(pdeAddr);
		const pdeHi = this.memory.read32((pdeAddr + 4) >>> 0);
		if ((pdeLo & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser, isExec);
		}
		effRw = effRw && (pdeLo & PTE_RW) !== 0;
		effUs = effUs && (pdeLo & PTE_US) !== 0;
		effNx = effNx || (pdeHi & PTE_NX_HI) !== 0;

		// 2 MiB huge page
		if ((pdeLo & PTE_PS) !== 0) {
			if (isUser && !effUs) {
				this.raisePageFault(lin, true, isWrite, true, isExec);
			}
			if (isWrite && !effRw && (isUser || (this.cr0 & CR0_WP) !== 0)) {
				this.raisePageFault(lin, true, true, isUser, isExec);
			}
			if (isExec && effNx && this.eferNxe) {
				this.raisePageFault(lin, true, false, isUser, true);
			}
			const neededBits = PTE_A | (isWrite ? PTE_D : 0);
			if ((pdeLo & neededBits) !== neededBits) {
				pdeLo = (pdeLo | neededBits) >>> 0;
				this.memory.write32(pdeAddr, pdeLo);
			}
			const physPage = ((pdeLo & 0xFFE00000) | (lin & 0x001FF000)) >>> 0;
			this.fillTlb(lin >>> 12, physPage, effRw, effUs, (pdeLo & PTE_D) !== 0, (pdeLo & PTE_G) !== 0, effNx);
			return (physPage | (lin & 0xFFF)) >>> 0;
		}
		if ((pdeLo & PTE_A) === 0) {
			pdeLo = (pdeLo | PTE_A) >>> 0;
			this.memory.write32(pdeAddr, pdeLo);
		}

		const ptBase = (pdeLo & 0xFFFFF000) >>> 0;
		const pteIdx = (lin >>> 12) & 0x1FF;
		const pteAddr = (ptBase + (pteIdx << 3)) >>> 0;
		let pteLo = this.memory.read32(pteAddr);
		const pteHi = this.memory.read32((pteAddr + 4) >>> 0);
		if ((pteLo & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser, isExec);
		}
		effRw = effRw && (pteLo & PTE_RW) !== 0;
		effUs = effUs && (pteLo & PTE_US) !== 0;
		effNx = effNx || (pteHi & PTE_NX_HI) !== 0;

		if (isUser && !effUs) {
			this.raisePageFault(lin, true, isWrite, true, isExec);
		}
		if (isWrite && !effRw && (isUser || (this.cr0 & CR0_WP) !== 0)) {
			this.raisePageFault(lin, true, true, isUser, isExec);
		}
		if (isExec && effNx && this.eferNxe) {
			this.raisePageFault(lin, true, false, isUser, true);
		}
		const neededBits = PTE_A | (isWrite ? PTE_D : 0);
		if ((pteLo & neededBits) !== neededBits) {
			pteLo = (pteLo | neededBits) >>> 0;
			this.memory.write32(pteAddr, pteLo);
		}
		const physPage = (pteLo & 0xFFFFF000) >>> 0;
		this.fillTlb(lin >>> 12, physPage, effRw, effUs, (pteLo & PTE_D) !== 0, (pteLo & PTE_G) !== 0, effNx);
		return (physPage | (lin & 0xFFF)) >>> 0;
	}

	// 32-bit PAE 3-level page table walk (4-entry 64-bit PDPT -> 512-entry PD -> 2 MiB or 4 KiB pages).
	private walkPaePageTables(lin: number, isWrite: boolean, isUser: boolean, isExec = false): number {
		const pdptBase = (this.cr3 & 0xFFFFFFE0) >>> 0;
		const pdptIdx = (lin >>> 30) & 3;
		const pdptAddr = (pdptBase + (pdptIdx << 3)) >>> 0;
		const pdpteLo = this.memory.read32(pdptAddr);
		if ((pdpteLo & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser, isExec);
		}

		const pdBase = (pdpteLo & 0xFFFFF000) >>> 0;
		const pdeIdx = (lin >>> 21) & 0x1FF;
		const pdeAddr = (pdBase + (pdeIdx << 3)) >>> 0;
		let pdeLo = this.memory.read32(pdeAddr);
		const pdeHi = this.memory.read32((pdeAddr + 4) >>> 0);
		if ((pdeLo & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser, isExec);
		}

		// 2 MiB PAE page (always enabled in PAE mode when PDE.PS = 1).
		if ((pdeLo & PTE_PS) !== 0) {
			const writable = (pdeLo & PTE_RW) !== 0;
			const user = (pdeLo & PTE_US) !== 0;
			const nx = (pdeHi & PTE_NX_HI) !== 0;
			if (isUser && !user) {
				this.raisePageFault(lin, true, isWrite, true, isExec);
			}
			if (isWrite && !writable && (isUser || (this.cr0 & CR0_WP) !== 0)) {
				this.raisePageFault(lin, true, true, isUser, isExec);
			}
			if (isExec && nx && this.eferNxe) {
				this.raisePageFault(lin, true, false, isUser, true);
			}
			const neededBits = PTE_A | (isWrite ? PTE_D : 0);
			if ((pdeLo & neededBits) !== neededBits) {
				pdeLo = (pdeLo | neededBits) >>> 0;
				this.memory.write32(pdeAddr, pdeLo);
			}
			const physPage = ((pdeLo & 0xFFE00000) | (lin & 0x001FF000)) >>> 0;
			this.fillTlb(lin >>> 12, physPage, writable, user, (pdeLo & PTE_D) !== 0, (pdeLo & PTE_G) !== 0, nx);
			return (physPage | (lin & 0xFFF)) >>> 0;
		}

		// 4 KiB PAE page.
		if ((pdeLo & PTE_A) === 0) {
			pdeLo = (pdeLo | PTE_A) >>> 0;
			this.memory.write32(pdeAddr, pdeLo);
		}

		const ptBase = (pdeLo & 0xFFFFF000) >>> 0;
		const pteIdx = (lin >>> 12) & 0x1FF;
		const pteAddr = (ptBase + (pteIdx << 3)) >>> 0;
		let pteLo = this.memory.read32(pteAddr);
		const pteHi = this.memory.read32((pteAddr + 4) >>> 0);
		if ((pteLo & PTE_P) === 0) {
			this.raisePageFault(lin, false, isWrite, isUser, isExec);
		}

		const writable = ((pdeLo & pteLo) & PTE_RW) !== 0;
		const user = ((pdeLo & pteLo) & PTE_US) !== 0;
		const nx = ((pdeHi | pteHi) & PTE_NX_HI) !== 0;
		if (isUser && !user) {
			this.raisePageFault(lin, true, isWrite, true, isExec);
		}
		if (isWrite && !writable && (isUser || (this.cr0 & CR0_WP) !== 0)) {
			this.raisePageFault(lin, true, true, isUser, isExec);
		}
		if (isExec && nx && this.eferNxe) {
			this.raisePageFault(lin, true, false, isUser, true);
		}

		const neededBits = PTE_A | (isWrite ? PTE_D : 0);
		if ((pteLo & neededBits) !== neededBits) {
			pteLo = (pteLo | neededBits) >>> 0;
			this.memory.write32(pteAddr, pteLo);
		}

		const physPage = (pteLo & 0xFFFFF000) >>> 0;
		this.fillTlb(lin >>> 12, physPage, writable, user, (pteLo & PTE_D) !== 0, (pteLo & PTE_G) !== 0, nx);
		return (physPage | (lin & 0xFFF)) >>> 0;
	}

	private fillTlb(
		vpn: number,
		physPage: number,
		writable: boolean,
		user: boolean,
		dirty: boolean,
		global: boolean,
		nx = false,
	): void {
		const slot = vpn & TLB_MASK;
		const pp = physPage >>> 0;
		const directRam =
			!this.memory.hasLowMmio &&
			(pp < 0xA0000 || (pp >= 0x100000 && pp + 0x1000 <= this.memory.ramSize));
		this.tlbTag[slot] = vpn >>> 0;
		this.tlbPhys[slot] = pp;
		this.tlbFlags[slot] =
			TLB_FLAG_PRESENT |
			(writable ? TLB_FLAG_WRITABLE : 0) |
			(user ? TLB_FLAG_USER : 0) |
			(dirty ? TLB_FLAG_DIRTY : 0) |
			(global ? TLB_FLAG_GLOBAL : 0) |
			(directRam ? TLB_FLAG_DIRECT_RAM : 0) |
			(nx ? TLB_FLAG_NX : 0);
	}

	readLinear8(linearAddr: number, isUser: boolean): number {
		const lin = linearAddr >>> 0;
		if (!this.pagingActive) {
			return this.memory.readPhysFast8(lin);
		}
		const vpn = lin >>> 12;
		const slot = vpn & TLB_MASK;
		if (this.tlbTag[slot] === vpn) {
			const flags = this.tlbFlags[slot];
			if (!isUser || (flags & TLB_FLAG_USER) !== 0) {
				const phys = (this.tlbPhys[slot] | (lin & 0xFFF)) >>> 0;
				if ((flags & TLB_FLAG_DIRECT_RAM) !== 0 && this.memory.a20Enabled) {
					return this.memory.ram[phys];
				}
				return this.memory.readPhysFast8(phys);
			}
		}
		const phys = this.walkPageTables(lin, false, isUser);
		return this.memory.readPhysFast8(phys);
	}

	writeLinear8(linearAddr: number, val: number, isUser: boolean): void {
		const lin = linearAddr >>> 0;
		if (!this.pagingActive) {
			this.memory.writePhysFast8(lin, val);
			return;
		}
		const vpn = lin >>> 12;
		const slot = vpn & TLB_MASK;
		if (this.tlbTag[slot] === vpn) {
			const flags = this.tlbFlags[slot];
			if (
				(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
				(flags & TLB_FLAG_DIRTY) !== 0 &&
				((flags & TLB_FLAG_WRITABLE) !== 0 || (!isUser && !this.wpActive))
			) {
				const phys = (this.tlbPhys[slot] | (lin & 0xFFF)) >>> 0;
				if ((flags & TLB_FLAG_DIRECT_RAM) !== 0 && this.memory.a20Enabled && !this.memory.hasJitPages) {
					this.memory.ram[phys] = val & 0xFF;
					return;
				}
				this.memory.writePhysFast8(phys, val);
				return;
			}
		}
		const phys = this.walkPageTables(lin, true, isUser);
		this.memory.writePhysFast8(phys, val);
	}

	readLinear16(linearAddr: number, isUser: boolean): number {
		const lin = linearAddr >>> 0;
		if (!this.pagingActive) {
			return this.memory.readPhysFast16(lin);
		}
		const pageOff = lin & 0xFFF;
		if (pageOff <= 0xFFE) {
			const vpn = lin >>> 12;
			const slot = vpn & TLB_MASK;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (!isUser || (flags & TLB_FLAG_USER) !== 0) {
					const phys = (this.tlbPhys[slot] | pageOff) >>> 0;
					if ((flags & TLB_FLAG_DIRECT_RAM) !== 0 && this.memory.a20Enabled) {
						return (phys & 1) === 0
							? this.memory.ram16[phys >>> 1]
							: this.memory.ramView.getUint16(phys, true);
					}
					return this.memory.readPhysFast16(phys);
				}
			}
			const phys = this.walkPageTables(lin, false, isUser);
			return this.memory.readPhysFast16(phys);
		}
		const b0 = this.readLinear8(lin, isUser);
		const b1 = this.readLinear8((lin + 1) >>> 0, isUser);
		return b0 | (b1 << 8);
	}

	writeLinear16(linearAddr: number, val: number, isUser: boolean): void {
		const lin = linearAddr >>> 0;
		if (!this.pagingActive) {
			this.memory.writePhysFast16(lin, val);
			return;
		}
		const pageOff = lin & 0xFFF;
		if (pageOff <= 0xFFE) {
			const vpn = lin >>> 12;
			const slot = vpn & TLB_MASK;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (
					(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
					(flags & TLB_FLAG_DIRTY) !== 0 &&
					((flags & TLB_FLAG_WRITABLE) !== 0 || (!isUser && !this.wpActive))
				) {
					const phys = (this.tlbPhys[slot] | pageOff) >>> 0;
					if ((flags & TLB_FLAG_DIRECT_RAM) !== 0 && this.memory.a20Enabled && !this.memory.hasJitPages) {
						if ((phys & 1) === 0) this.memory.ram16[phys >>> 1] = val & 0xFFFF;
						else this.memory.ramView.setUint16(phys, val & 0xFFFF, true);
						return;
					}
					this.memory.writePhysFast16(phys, val);
					return;
				}
			}
			const phys = this.walkPageTables(lin, true, isUser);
			this.memory.writePhysFast16(phys, val);
			return;
		}
		// Validate both pages before writing so a fault on the second byte does not corrupt the first.
		const p0 = this.translateLinear(lin, true, isUser);
		const p1 = this.translateLinear((lin + 1) >>> 0, true, isUser);
		this.memory.writePhysFast8(p0, val & 0xFF);
		this.memory.writePhysFast8(p1, (val >> 8) & 0xFF);
	}

	readLinear32(linearAddr: number, isUser: boolean): number {
		const lin = linearAddr >>> 0;
		if (!this.pagingActive) {
			return this.memory.readPhysFast32(lin);
		}
		const pageOff = lin & 0xFFF;
		if (pageOff <= 0xFFC) {
			const vpn = lin >>> 12;
			const slot = vpn & TLB_MASK;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (!isUser || (flags & TLB_FLAG_USER) !== 0) {
					const phys = (this.tlbPhys[slot] | pageOff) >>> 0;
					if ((flags & TLB_FLAG_DIRECT_RAM) !== 0 && this.memory.a20Enabled) {
						return (phys & 3) === 0
							? this.memory.ram32[phys >>> 2]
							: this.memory.ramView.getUint32(phys, true);
					}
					return this.memory.readPhysFast32(phys);
				}
			}
			const phys = this.walkPageTables(lin, false, isUser);
			return this.memory.readPhysFast32(phys);
		}
		const b0 = this.readLinear8(lin, isUser);
		const b1 = this.readLinear8((lin + 1) >>> 0, isUser);
		const b2 = this.readLinear8((lin + 2) >>> 0, isUser);
		const b3 = this.readLinear8((lin + 3) >>> 0, isUser);
		return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
	}

	writeLinear32(linearAddr: number, val: number, isUser: boolean): void {
		const lin = linearAddr >>> 0;
		if (!this.pagingActive) {
			this.memory.writePhysFast32(lin, val);
			return;
		}
		const pageOff = lin & 0xFFF;
		if (pageOff <= 0xFFC) {
			const vpn = lin >>> 12;
			const slot = vpn & TLB_MASK;
			if (this.tlbTag[slot] === vpn) {
				const flags = this.tlbFlags[slot];
				if (
					(!isUser || (flags & TLB_FLAG_USER) !== 0) &&
					(flags & TLB_FLAG_DIRTY) !== 0 &&
					((flags & TLB_FLAG_WRITABLE) !== 0 || (!isUser && !this.wpActive))
				) {
					const phys = (this.tlbPhys[slot] | pageOff) >>> 0;
					if ((flags & TLB_FLAG_DIRECT_RAM) !== 0 && this.memory.a20Enabled && !this.memory.hasJitPages) {
						if ((phys & 3) === 0) this.memory.ram32[phys >>> 2] = val >>> 0;
						else this.memory.ramView.setUint32(phys, val >>> 0, true);
						return;
					}
					this.memory.writePhysFast32(phys, val);
					return;
				}
			}
			const phys = this.walkPageTables(lin, true, isUser);
			this.memory.writePhysFast32(phys, val);
			return;
		}
		const p0 = this.translateLinear(lin, true, isUser);
		const p1 = this.translateLinear((lin + 1) >>> 0, true, isUser);
		const p2 = this.translateLinear((lin + 2) >>> 0, true, isUser);
		const p3 = this.translateLinear((lin + 3) >>> 0, true, isUser);
		this.memory.writePhysFast8(p0, val & 0xFF);
		this.memory.writePhysFast8(p1, (val >>> 8) & 0xFF);
		this.memory.writePhysFast8(p2, (val >>> 16) & 0xFF);
		this.memory.writePhysFast8(p3, (val >>> 24) & 0xFF);
	}
}
