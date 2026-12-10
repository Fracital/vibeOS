// vibeDOS x86 3-level PAE32 Paging MMU (4 KiB + 2 MiB pages, NX/XD, 4096-entry direct-mapped TLB).

import { CpuException, EXC_PF } from './pmode';

export const CR4_PAE = 1 << 5;
export const CR4_OSFXSR = 1 << 9;
export const CR4_OSXMMEXCPT = 1 << 10;
export const CR4_OSXSAVE = 1 << 18;

export const EFER_SCE = 1;
export const EFER_LME = 1 << 8;
export const EFER_LMA = 1 << 10;
export const EFER_NXE = 1 << 11;

const CR0_WP = 0x00010000;
const CR0_PG = 0x80000000;
const CR4_PGE = 0x00000080;

// 64-bit PAE paging-structure entry flags (low 32-bit dword).
export const PAE_PTE_P = 0x001;
export const PAE_PTE_RW = 0x002;
export const PAE_PTE_US = 0x004;
export const PAE_PTE_PWT = 0x008;
export const PAE_PTE_PCD = 0x010;
export const PAE_PTE_A = 0x020;
export const PAE_PTE_D = 0x040;
export const PAE_PTE_PS = 0x080;
export const PAE_PTE_G = 0x100;

// Bit 63 (Execute-Disable / No-Execute) sits at bit 31 of the high 32-bit dword.
export const PAE_PTE_NX_HI = 0x80000000;

// x86 Page Fault (#PF) error code bits.
export const PF_ERR_P = 0x01;
export const PF_ERR_WR = 0x02;
export const PF_ERR_US = 0x04;
export const PF_ERR_RSVD = 0x08;
export const PF_ERR_ID = 0x10;

// Reserved low-dword bits for PAE32 paging entries.
const PDPTE_LO_RSVD_MASK = 0x000001E6; // bits 2:1 and 8:5 must be 0 when P=1
const PDE_2M_LO_RSVD_MASK = 0x001FE000; // bits 20:13 must be 0 when P=1 and PS=1

const TLB_SIZE = 4096;
const TLB_MASK = TLB_SIZE - 1;
const TLB_INVALID_TAG = 0xFFFFFFFF;

export const PAE_TLB_PRESENT = 0x01;
export const PAE_TLB_WRITABLE = 0x02;
export const PAE_TLB_USER = 0x04;
export const PAE_TLB_DIRTY = 0x08;
export const PAE_TLB_GLOBAL = 0x10;
export const PAE_TLB_NX = 0x20;
export const PAE_TLB_LARGE = 0x40;

const HI_MULTIPLIER = 0x100000000;
const DEFAULT_MAX_PHYS_BITS = 36;

export type PaeAccessType = 'read' | 'write' | 'exec';

export interface PaePhysMemory {
	read32(physAddr: number): number;
	write32(physAddr: number, val: number): void;
}

export interface PaeWalkOptions {
	cr3: number;
	access: PaeAccessType;
	isUser: boolean;
	wp?: boolean;
	pge?: boolean;
	eferNxe?: boolean;
	maxPhysBits?: number;
	tlb?: PaeTlb;
}

export function makePaePfError(
	present: boolean,
	access: PaeAccessType,
	isUser: boolean,
	rsvd: boolean,
	eferNxe: boolean,
): number {
	let err = 0;
	if (present) err |= PF_ERR_P;
	if (access === 'write') err |= PF_ERR_WR;
	if (isUser) err |= PF_ERR_US;
	if (rsvd) err |= PF_ERR_RSVD;
	if (access === 'exec' && eferNxe) err |= PF_ERR_ID;
	return err;
}

function clampMaxPhysBits(bits: number): number {
	if (bits < 36) return 36;
	if (bits > 52) return 52;
	return bits | 0;
}

export class PaeTlb {
	readonly tag = new Uint32Array(TLB_SIZE);
	readonly physLo = new Uint32Array(TLB_SIZE);
	readonly physHi = new Uint32Array(TLB_SIZE);
	readonly flags = new Uint8Array(TLB_SIZE);
	private hasLargeEntries = false;

	constructor() {
		this.tag.fill(TLB_INVALID_TAG);
	}

	// Returns translated physical address on a valid hit, or -1 on miss, clean-write, or permission failure.
	lookup(
		vaddr: number,
		access: PaeAccessType,
		isUser: boolean,
		wp: boolean,
		eferNxe: boolean,
	): number {
		const lin = vaddr >>> 0;
		const vpn = lin >>> 12;
		const slot = vpn & TLB_MASK;
		if (this.tag[slot] !== vpn) return -1;

		const fl = this.flags[slot];
		if ((fl & PAE_TLB_PRESENT) === 0) return -1;
		if (isUser && (fl & PAE_TLB_USER) === 0) return -1;
		if (access === 'write') {
			if ((fl & PAE_TLB_DIRTY) === 0) return -1;
			if ((fl & PAE_TLB_WRITABLE) === 0 && (isUser || wp)) return -1;
		} else if (access === 'exec' && eferNxe && (fl & PAE_TLB_NX) !== 0) {
			return -1;
		}

		const lo = (this.physLo[slot] | (lin & 0xFFF)) >>> 0;
		return this.physHi[slot] * HI_MULTIPLIER + lo;
	}

	insert(
		vpn: number,
		physPage: number,
		writable: boolean,
		user: boolean,
		dirty: boolean,
		global: boolean,
		nx: boolean,
		isLarge = false,
	): void {
		const slot = (vpn >>> 0) & TLB_MASK;
		const lo = (physPage & 0xFFFFF000) >>> 0;
		const hi = Math.floor(physPage / HI_MULTIPLIER) >>> 0;
		this.tag[slot] = vpn >>> 0;
		this.physLo[slot] = lo;
		this.physHi[slot] = hi;
		this.flags[slot] =
			PAE_TLB_PRESENT |
			(writable ? PAE_TLB_WRITABLE : 0) |
			(user ? PAE_TLB_USER : 0) |
			(dirty ? PAE_TLB_DIRTY : 0) |
			(global ? PAE_TLB_GLOBAL : 0) |
			(nx ? PAE_TLB_NX : 0) |
			(isLarge ? PAE_TLB_LARGE : 0);
		if (isLarge) {
			this.hasLargeEntries = true;
		}
	}

	invalidateAll(includeGlobal: boolean): void {
		if (includeGlobal) {
			this.tag.fill(TLB_INVALID_TAG);
			this.flags.fill(0);
			this.hasLargeEntries = false;
			return;
		}
		let anyLarge = false;
		for (let i = 0; i < TLB_SIZE; i++) {
			const fl = this.flags[i];
			if ((fl & PAE_TLB_GLOBAL) === 0) {
				this.tag[i] = TLB_INVALID_TAG;
				this.flags[i] = 0;
			} else if ((fl & PAE_TLB_LARGE) !== 0) {
				anyLarge = true;
			}
		}
		this.hasLargeEntries = anyLarge;
	}

	invlpg(vaddr: number): void {
		const lin = vaddr >>> 0;
		const vpn = lin >>> 12;
		const slot = vpn & TLB_MASK;
		if (this.tag[slot] === vpn) {
			this.tag[slot] = TLB_INVALID_TAG;
			this.flags[slot] = 0;
		}
		// A 2 MiB large page spans 512 4 KiB TLB slots; clear any cached sub-pages in that region.
		if (this.hasLargeEntries) {
			const baseVpn = (lin & 0xFFE00000) >>> 12;
			for (let i = 0; i < 512; i++) {
				const subVpn = (baseVpn + i) >>> 0;
				const subSlot = subVpn & TLB_MASK;
				if (this.tag[subSlot] === subVpn && (this.flags[subSlot] & PAE_TLB_LARGE) !== 0) {
					this.tag[subSlot] = TLB_INVALID_TAG;
					this.flags[subSlot] = 0;
				}
			}
		}
	}
}

function checkLeafPerms(
	lin: number,
	access: PaeAccessType,
	isUser: boolean,
	wp: boolean,
	eferNxe: boolean,
	writable: boolean,
	user: boolean,
	nx: boolean,
): void {
	if (isUser && !user) {
		throw new CpuException(EXC_PF, makePaePfError(true, access, true, false, eferNxe), lin);
	}
	if (access === 'write' && !writable && (isUser || wp)) {
		throw new CpuException(EXC_PF, makePaePfError(true, access, isUser, false, eferNxe), lin);
	}
	if (access === 'exec' && eferNxe && nx) {
		throw new CpuException(EXC_PF, makePaePfError(true, access, isUser, false, eferNxe), lin);
	}
}

export function walkPae32(memory: PaePhysMemory, vaddr: number, opts: PaeWalkOptions): number {
	const lin = vaddr >>> 0;
	const access = opts.access;
	const isUser = opts.isUser;
	const wp = opts.wp ?? false;
	const pge = opts.pge ?? false;
	const eferNxe = opts.eferNxe ?? false;
	const maxPhysBits = clampMaxPhysBits(opts.maxPhysBits ?? DEFAULT_MAX_PHYS_BITS);

	if (opts.tlb !== undefined) {
		const hit = opts.tlb.lookup(lin, access, isUser, wp, eferNxe);
		if (hit >= 0) return hit;
	}

	const highPhysMask = ((1 << (maxPhysBits - 32)) - 1) >>> 0;
	const hiRsvdAll = (~highPhysMask) >>> 0;
	const hiRsvdNoNx = (~highPhysMask & 0x7FFFFFFF) >>> 0;
	const entryHiRsvdMask = eferNxe ? hiRsvdNoNx : hiRsvdAll;

	// Level 1: 4-entry 64-bit PDPT at CR3 & 0xFFFFFFE0.
	const pdptBase = (opts.cr3 & 0xFFFFFFE0) >>> 0;
	const pdptIdx = (lin >>> 30) & 0x3;
	const pdpteAddr = (pdptBase + (pdptIdx << 3)) >>> 0;
	const pdpteLo = memory.read32(pdpteAddr) >>> 0;
	const pdpteHi = memory.read32(pdpteAddr + 4) >>> 0;

	if ((pdpteLo & PAE_PTE_P) === 0) {
		throw new CpuException(EXC_PF, makePaePfError(false, access, isUser, false, eferNxe), lin);
	}
	// PAE32 PDPTE has no NX, R/W, U/S, A, or D bits; bit 63 is always reserved.
	if ((pdpteLo & PDPTE_LO_RSVD_MASK) !== 0 || (pdpteHi & hiRsvdAll) !== 0) {
		throw new CpuException(EXC_PF, makePaePfError(true, access, isUser, true, eferNxe), lin);
	}

	// Level 2: 512-entry 64-bit Page Directory.
	const pdBase = (pdpteHi & highPhysMask) * HI_MULTIPLIER + ((pdpteLo & 0xFFFFF000) >>> 0);
	const pdIdx = (lin >>> 21) & 0x1FF;
	const pdeAddr = pdBase + (pdIdx << 3);
	let pdeLo = memory.read32(pdeAddr) >>> 0;
	const pdeHi = memory.read32(pdeAddr + 4) >>> 0;

	if ((pdeLo & PAE_PTE_P) === 0) {
		throw new CpuException(EXC_PF, makePaePfError(false, access, isUser, false, eferNxe), lin);
	}
	if ((pdeHi & entryHiRsvdMask) !== 0) {
		throw new CpuException(EXC_PF, makePaePfError(true, access, isUser, true, eferNxe), lin);
	}

	const pdeRw = (pdeLo & PAE_PTE_RW) !== 0;
	const pdeUs = (pdeLo & PAE_PTE_US) !== 0;
	const pdeNx = (pdeHi & PAE_PTE_NX_HI) !== 0;

	// 2 MiB large page (PS=1 in PDE; always active in PAE32 regardless of CR4.PSE).
	if ((pdeLo & PAE_PTE_PS) !== 0) {
		if ((pdeLo & PDE_2M_LO_RSVD_MASK) !== 0) {
			throw new CpuException(EXC_PF, makePaePfError(true, access, isUser, true, eferNxe), lin);
		}
		checkLeafPerms(lin, access, isUser, wp, eferNxe, pdeRw, pdeUs, pdeNx);

		const neededBits = PAE_PTE_A | (access === 'write' ? PAE_PTE_D : 0);
		if ((pdeLo & neededBits) !== neededBits) {
			pdeLo = (pdeLo | neededBits) >>> 0;
			memory.write32(pdeAddr, pdeLo);
		}

		const physBase2M = (pdeHi & highPhysMask) * HI_MULTIPLIER + ((pdeLo & 0xFFE00000) >>> 0);
		const physPage4K = physBase2M + ((lin & 0x001FF000) >>> 0);
		if (opts.tlb !== undefined) {
			opts.tlb.insert(
				lin >>> 12,
				physPage4K,
				pdeRw,
				pdeUs,
				(pdeLo & PAE_PTE_D) !== 0,
				pge && (pdeLo & PAE_PTE_G) !== 0,
				pdeNx,
				true,
			);
		}
		return physPage4K + (lin & 0xFFF);
	}

	if ((pdeLo & PAE_PTE_A) === 0) {
		pdeLo = (pdeLo | PAE_PTE_A) >>> 0;
		memory.write32(pdeAddr, pdeLo);
	}

	// Level 3: 512-entry 64-bit Page Table (4 KiB page).
	const ptBase = (pdeHi & highPhysMask) * HI_MULTIPLIER + ((pdeLo & 0xFFFFF000) >>> 0);
	const ptIdx = (lin >>> 12) & 0x1FF;
	const pteAddr = ptBase + (ptIdx << 3);
	let pteLo = memory.read32(pteAddr) >>> 0;
	const pteHi = memory.read32(pteAddr + 4) >>> 0;

	if ((pteLo & PAE_PTE_P) === 0) {
		throw new CpuException(EXC_PF, makePaePfError(false, access, isUser, false, eferNxe), lin);
	}
	if ((pteHi & entryHiRsvdMask) !== 0) {
		throw new CpuException(EXC_PF, makePaePfError(true, access, isUser, true, eferNxe), lin);
	}

	const effRw = pdeRw && (pteLo & PAE_PTE_RW) !== 0;
	const effUs = pdeUs && (pteLo & PAE_PTE_US) !== 0;
	const effNx = pdeNx || (pteHi & PAE_PTE_NX_HI) !== 0;

	checkLeafPerms(lin, access, isUser, wp, eferNxe, effRw, effUs, effNx);

	const neededBits = PAE_PTE_A | (access === 'write' ? PAE_PTE_D : 0);
	if ((pteLo & neededBits) !== neededBits) {
		pteLo = (pteLo | neededBits) >>> 0;
		memory.write32(pteAddr, pteLo);
	}

	const physPage = (pteHi & highPhysMask) * HI_MULTIPLIER + ((pteLo & 0xFFFFF000) >>> 0);
	if (opts.tlb !== undefined) {
		opts.tlb.insert(
			lin >>> 12,
			physPage,
			effRw,
			effUs,
			(pteLo & PAE_PTE_D) !== 0,
			pge && (pteLo & PAE_PTE_G) !== 0,
			effNx,
			false,
		);
	}
	return physPage + (lin & 0xFFF);
}

export class PaeMmu {
	readonly memory: PaePhysMemory;
	readonly tlb: PaeTlb;
	readonly maxPhysBits: number;

	cr0 = 0;
	cr2 = 0;
	cr3 = 0;
	cr4 = 0;
	efer = 0;

	constructor(memory: PaePhysMemory, maxPhysBits = DEFAULT_MAX_PHYS_BITS) {
		this.memory = memory;
		this.tlb = new PaeTlb();
		this.maxPhysBits = clampMaxPhysBits(maxPhysBits);
	}

	get pagingEnabled(): boolean {
		return (this.cr0 & CR0_PG) !== 0;
	}

	get writeProtect(): boolean {
		return (this.cr0 & CR0_WP) !== 0;
	}

	get paeEnabled(): boolean {
		return (this.cr4 & CR4_PAE) !== 0;
	}

	get pgeEnabled(): boolean {
		return (this.cr4 & CR4_PGE) !== 0;
	}

	get nxeEnabled(): boolean {
		return (this.efer & EFER_NXE) !== 0;
	}

	reset(): void {
		this.cr0 = 0;
		this.cr2 = 0;
		this.cr3 = 0;
		this.cr4 = 0;
		this.efer = 0;
		this.tlb.invalidateAll(true);
	}

	setCr0(val: number): void {
		const prev = this.cr0;
		this.cr0 = val >>> 0;
		if (((prev ^ this.cr0) & (CR0_PG | CR0_WP)) !== 0) {
			this.tlb.invalidateAll(true);
		}
	}

	setCr3(val: number): void {
		this.cr3 = val >>> 0;
		this.tlb.invalidateAll(!this.pgeEnabled);
	}

	setCr4(val: number): void {
		const prev = this.cr4;
		this.cr4 = val >>> 0;
		if (((prev ^ this.cr4) & (CR4_PAE | CR4_PGE)) !== 0) {
			this.tlb.invalidateAll(true);
		}
	}

	setEfer(val: number): void {
		const prev = this.efer;
		this.efer = val >>> 0;
		if (((prev ^ this.efer) & EFER_NXE) !== 0) {
			this.tlb.invalidateAll(true);
		}
	}

	invalidateAll(includeGlobal = false): void {
		this.tlb.invalidateAll(includeGlobal || !this.pgeEnabled);
	}

	invlpg(vaddr: number): void {
		this.tlb.invlpg(vaddr);
	}

	translate(vaddr: number, access: PaeAccessType, isUser: boolean): number {
		const lin = vaddr >>> 0;
		if (!this.pagingEnabled) {
			return lin;
		}
		try {
			return walkPae32(this.memory, lin, {
				cr3: this.cr3,
				access,
				isUser,
				wp: this.writeProtect,
				pge: this.pgeEnabled,
				eferNxe: this.nxeEnabled,
				maxPhysBits: this.maxPhysBits,
				tlb: this.tlb,
			});
		} catch (err) {
			if (err instanceof CpuException && err.vector === EXC_PF) {
				this.cr2 = lin;
			}
			throw err;
		}
	}

	translateLinear(linearAddr: number, isWrite: boolean, isUser: boolean, isExec = false): number {
		const access: PaeAccessType = isWrite ? 'write' : isExec ? 'exec' : 'read';
		return this.translate(linearAddr, access, isUser);
	}
}
