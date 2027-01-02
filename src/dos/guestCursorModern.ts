// The cursor a Windows 7, 8.1, 10 or 11 guest shows, read from win32k's own state in guest RAM, so
// the host can draw the matching image from public/vibedos-boot/cursors-<era> (extracted from the
// guest's C:\Windows\Cursors and user32.dll) as the browser's cursor.
//
// win32k keeps the cursor on screen in two adjacent pointers, gpcurPhysCurrent then
// gpcurLogCurrent. The logical one is what zzzUpdateCursorImage picked: NULL while the queue
// that owns the cursor has a show count below 0, the APPSTARTING cursor while a process starts
// (the queue itself still holds the arrow), and for an animated cursor the ACON itself while the
// physical one walks its frames. System cursors keep their OCR_ id in strName.Buffer for life
// (SetSystemCursor swaps the images into the existing object), so the logical pointer names the
// cursor directly.
//
// Nothing here needs CR3 from the emulator. One pass over physical RAM finds the system CURSOR
// objects (by strName.Buffer = OCR id next to the USER32 atom and rt = RT_CURSOR) and their
// addresses (the object's own pointer to itself on 8.1 and later, the gasyscur table on 7), and a
// second pass finds two adjacent pointers to the same system cursor: the gpcur pair. A pair that
// sits next to the cursor position the host last set wins over copies elsewhere (a stack, a GDI
// object). Once the pair is known, an upward page-table walk from the active CURSOR's (VA, PA)
// locates the session page directory/PML4 so the guest's system cursor SURFACE bitmaps (including
// ACON frames) can be blanked in RAM while the host draws the cursor, and restored on capture.
// All full-RAM scans run in slices so a 2 GiB guest never stalls one status report.

import { isHostDomCursorActive } from './guestMouseSync';

export type ModernCursorEra = 'win7' | 'win81' | 'win10' | 'win11';

export interface ModernCursorShape {
	// OCR_ id of a system cursor, 0 for an application's own cursor
	resourceId: number;
	// name in cursors-<era>/cursors.json, null for an application cursor
	name: string | null;
	// the guest shows no cursor (gpcurLogCurrent is NULL)
	hidden: boolean;
	// an animated system cursor (ACON): the host plays its frames
	animated: boolean;
}

// OCR_ ids to the names tooling/extract-windows-boot-assets.mjs writes into cursors-<era>
export const MODERN_OCR_NAMES: Readonly<Record<number, string>> = {
	32512: 'arrow',
	32513: 'ibeam',
	32514: 'wait',
	32515: 'cross',
	32516: 'uparrow',
	32631: 'nwpen',
	32640: 'size',
	32641: 'icon',
	32642: 'sizenwse',
	32643: 'sizenesw',
	32644: 'sizewe',
	32645: 'sizens',
	32646: 'sizeall',
	32648: 'no',
	32649: 'hand',
	32650: 'appstarting',
	32651: 'help',
	32663: 'autorun',
	32671: 'pin',
	32672: 'person',
};

// the cursors-<set> folder for a Tiny 7, 8.1, 10 or 11 disk (the extent catalogs win7.vext.br and
// so on, or the raw tiny7-x86.img images), null for any other guest
export function modernCursorSetFromDiskUrl(url: string | null | undefined): ModernCursorEra | null {
	const u = (url ?? '').toLowerCase();
	if (/win81|tiny81/.test(u)) return 'win81';
	if (/win11|tiny11/.test(u)) return 'win11';
	if (/win10(?!\d)|tiny10/.test(u)) return 'win10';
	if (/win7|tiny7|vista|tinyvista/.test(u)) return 'win7';
	return null;
}

const OCR_FIRST = 32512;
const OCR_LAST = 32672;
const RT_CURSOR = 1;
const CURSORF_ACON = 0x8;
const SLICE_BYTES = 16 * 1024 * 1024;
const PAGE_WORDS = 1024;
const MAX_CANDIDATES = 32;

function isZeroPageU32(u32: Uint32Array, start: number, end: number): boolean {
	for (let i = start; i < end; i++) {
		if (u32[i] !== 0) return false;
	}
	return true;
}
// how far around a pair the cursor position is looked for (gptCursorAsync sits 0x18 after the
// pair on 7 and 0x408 after it on 8.1)
const POS_WINDOW = 0x800;
// pool tag 'Ghab' (a win32k allocation that keeps its own copy of the cursor pointer twice) in
// the header right in front of a pair: never the gpcur globals
const POOL_TAG_GHAB = 0x62616847;
// pool tag 'Uscu' right in front of a Windows 7 x86 CURSOR object
const POOL_TAG_USCU = 0x75637355;
// GDI handle object type 5 = LO_BITMAP_TYPE
const GDI_TYPE_BITMAP = 5;
const MAX_ACON_FRAMES = 128;
// status reports to wait for a candidate next to the pointer before taking the first one (a guest
// still at its logon screen may not move its cursor for a while)
const UNCONFIRMED_LIMIT = 200;

// pair physical addresses in the shipped states and checkpoints, tried before the scan; the scan
// still runs to learn the cursor objects, then confirms the hint
const KNOWN_PAIR_ADDRESSES: readonly number[] = [
	0x1e1f46c0, // Tiny 7 (states/tiny7.vds.br?h=6f4034487c09 and tiny7-clean)
	0x1edd86c0, // Tiny 7 (legacy hint)
	0x01d9647c, // Tiny 10 (states/tiny10.vds.br)
	0x0d09fe40, // Tiny 11 (current)
	0x0199de40, // Tiny 11 (checkpoint)
	0x5d1ce978, // Tiny 8.1 (states/tiny81.vds.br)
	0x03e76978, // Tiny 8.1 (legacy checkpoint)
];

interface CursorObject {
	id: number;
	acon: boolean;
}

interface CursorRecord {
	pa: number;
	vaLo: number;
	vaHi: number;
	id: number;
	win7: boolean;
	acon: boolean;
	hbmMask: number;
	hbmColor: number;
	hbmAlpha: number;
	hbmUserAlpha: number;
	cpcur: number;
	aspcurLo: number;
	aspcurHi: number;
}

interface PageRoot {
	mode: '32' | 'pae' | 'x64';
	rootPa: number;
	// PAE PD covers one 1 GiB quadrant (va >>> 30)
	quad: number;
}

interface BlankedChunk {
	pa: number;
	original: Uint8Array;
	fillByte: number;
}

function isBitmapHandle(h: number): boolean {
	return h !== 0 && ((h >>> 16) & 0x7f) === GDI_TYPE_BITMAP;
}

// Upward page-table walk from one known (VA, PA) pair in session space. Scans 1-2 dwords per 4 KiB
// page (about 10-20 ms once per boot) so we can translate SURFACE.pvBits and ACON.aspcur without
// needing CR3 from the emulator.
function findSessionPageRoot(
	u32: Uint32Array,
	ramLen: number,
	is64: boolean,
	vaLo: number,
	vaHi: number,
	pa: number,
): PageRoot | null {
	const numPages = ramLen >>> 12;
	if (numPages === 0 || pa < 0 || pa >= ramLen) return null;
	const targetPage = pa & ~0xfff;

	const findParent64 = (entryIdx: number, childPages: number[], isLeaf: boolean): number[] => {
		const out: number[] = [];
		const wordOff = entryIdx * 2;
		const childSet = new Set(childPages);
		for (let p = 0; p < numPages; p++) {
			const idx = (p << 10) + wordOff;
			const lo = u32[idx];
			const hi = u32[idx + 1];
			if ((lo & 1) === 0) continue;
			if (!isLeaf && (lo & 0x80) !== 0) continue;
			if ((hi & 0x000fffff) !== 0) continue;
			if (childSet.has(lo & ~0xfff)) out.push(p << 12);
		}
		return out;
	};

	const findParent32 = (entryIdx: number, childPages: number[], isLeaf: boolean): number[] => {
		const out: number[] = [];
		const childSet = new Set(childPages);
		for (let p = 0; p < numPages; p++) {
			const lo = u32[(p << 10) + entryIdx];
			if ((lo & 1) === 0) continue;
			if (!isLeaf && (lo & 0x80) !== 0) continue;
			if (childSet.has(lo & ~0xfff)) out.push(p << 12);
		}
		return out;
	};

	if (!is64) {
		const ptsPae = findParent64((vaLo >>> 12) & 0x1ff, [targetPage], true);
		const pdsPae = ptsPae.length > 0 ? findParent64((vaLo >>> 21) & 0x1ff, ptsPae, false) : [];
		if (pdsPae.length > 0) return { mode: 'pae', rootPa: pdsPae[0], quad: vaLo >>> 30 };

		const pts32 = findParent32((vaLo >>> 12) & 0x3ff, [targetPage], true);
		const pds32 = pts32.length > 0 ? findParent32((vaLo >>> 22) & 0x3ff, pts32, false) : [];
		if (pds32.length > 0) return { mode: '32', rootPa: pds32[0], quad: -1 };
		return null;
	}

	const pts = findParent64((vaLo >>> 12) & 0x1ff, [targetPage], true);
	const pds = pts.length > 0 ? findParent64((vaLo >>> 21) & 0x1ff, pts, false) : [];
	const pdptIdx = (((vaLo >>> 30) & 3) | ((vaHi & 0x7f) << 2)) & 0x1ff;
	const pdpts = pds.length > 0 ? findParent64(pdptIdx, pds, false) : [];
	const pml4s = pdpts.length > 0 ? findParent64((vaHi >>> 7) & 0x1ff, pdpts, false) : [];
	return pml4s.length > 0 ? { mode: 'x64', rootPa: pml4s[0], quad: -1 } : null;
}

function translateSessionVa(
	u32: Uint32Array,
	ramLen: number,
	root: PageRoot,
	vaLo: number,
	vaHi: number,
): number {
	if (root.mode === '32') {
		const pdeIdx = (root.rootPa >>> 2) + ((vaLo >>> 22) & 0x3ff);
		if (pdeIdx >= u32.length) return -1;
		const pde = u32[pdeIdx];
		if ((pde & 1) === 0) return -1;
		if ((pde & 0x80) !== 0) {
			const pa = (pde & ~0x3fffff) + (vaLo & 0x3fffff);
			return pa < ramLen ? pa : -1;
		}
		const pteIdx = ((pde & ~0xfff) >>> 2) + ((vaLo >>> 12) & 0x3ff);
		if (pteIdx >= u32.length) return -1;
		const pte = u32[pteIdx];
		if ((pte & 1) === 0) return -1;
		const pa = (pte & ~0xfff) + (vaLo & 0xfff);
		return pa < ramLen ? pa : -1;
	}

	if (root.mode === 'pae') {
		if ((vaLo >>> 30) !== root.quad) return -1;
		const e2 = (root.rootPa >>> 2) + ((vaLo >>> 21) & 0x1ff) * 2;
		if (e2 + 1 >= u32.length) return -1;
		const pdeLo = u32[e2];
		if ((pdeLo & 1) === 0 || (u32[e2 + 1] & 0x000fffff) !== 0) return -1;
		if ((pdeLo & 0x80) !== 0) {
			const pa = (pdeLo & ~0x1fffff) + (vaLo & 0x1fffff);
			return pa < ramLen ? pa : -1;
		}
		const e1 = ((pdeLo & ~0xfff) >>> 2) + ((vaLo >>> 12) & 0x1ff) * 2;
		if (e1 + 1 >= u32.length) return -1;
		const pteLo = u32[e1];
		if ((pteLo & 1) === 0 || (u32[e1 + 1] & 0x000fffff) !== 0) return -1;
		const pa = (pteLo & ~0xfff) + (vaLo & 0xfff);
		return pa < ramLen ? pa : -1;
	}

	const e4 = (root.rootPa >>> 2) + ((vaHi >>> 7) & 0x1ff) * 2;
	if (e4 + 1 >= u32.length || (u32[e4] & 1) === 0 || (u32[e4 + 1] & 0x000fffff) !== 0) return -1;
	const pdptIdx = (((vaLo >>> 30) & 3) | ((vaHi & 0x7f) << 2)) & 0x1ff;
	const e3 = ((u32[e4] & ~0xfff) >>> 2) + pdptIdx * 2;
	if (e3 + 1 >= u32.length || (u32[e3] & 1) === 0 || (u32[e3 + 1] & 0x000fffff) !== 0) return -1;
	const e2 = ((u32[e3] & ~0xfff) >>> 2) + ((vaLo >>> 21) & 0x1ff) * 2;
	if (e2 + 1 >= u32.length || (u32[e2] & 1) === 0 || (u32[e2 + 1] & 0x000fffff) !== 0) return -1;
	if ((u32[e2] & 0x80) !== 0) {
		const pa = (u32[e2] & ~0x1fffff) + (vaLo & 0x1fffff);
		return pa < ramLen ? pa : -1;
	}
	const e1 = ((u32[e2] & ~0xfff) >>> 2) + ((vaLo >>> 12) & 0x1ff) * 2;
	if (e1 + 1 >= u32.length || (u32[e1] & 1) === 0 || (u32[e1 + 1] & 0x000fffff) !== 0) return -1;
	const pa = (u32[e1] & ~0xfff) + (vaLo & 0xfff);
	return pa < ramLen ? pa : -1;
}

type Phase = 'idle' | 'objects' | 'pairs' | 'ready' | 'failed';
type SuppressPhase = 'idle' | 'scan' | 'blanked' | 'restored' | 'failed';

export class ModernGuestCursorState {
	private phase: Phase = 'idle';
	private scanAt = 0;
	private ptr: 4 | 8 = 4;
	// cursor object address (low 32 bits; x64 high halves are checked separately) to id; 0 marks
	// an address two sessions use for different cursors
	private readonly byVa = new Map<number, CursorObject | null>();
	private vaHigh = 0;
	private candidates: number[] = [];
	private pairPa = -1;
	private failures = 0;
	private attempts = 0;
	private unconfirmed = 0;
	// cursor suppression state (blanking guest system cursor SURFACE bitmaps while host draws)
	private hostDomCursorOverride: boolean | null = null;
	private cursorRecords: CursorRecord[] = [];
	private suppressPhase: SuppressPhase = 'idle';
	private pageRoot: PageRoot | null = null;
	private readonly maskHandles = new Set<number>();
	private readonly monoMaskHandles = new Set<number>();
	private readonly colorHandles = new Set<number>();
	private readonly blankedHandles = new Set<number>();
	private readonly surfacePas = new Map<number, number>();
	private readonly blankedChunkPas = new Set<number>();
	private surfScanAt = 0;
	private blankedChunks: BlankedChunk[] = [];
	private suppressRetries = 0;
	private win7Layout = false;

	setHostDomCursorActive(active: boolean | null): void {
		this.hostDomCursorOverride = active === null ? null : Boolean(active);
	}

	isSuppressed(): boolean {
		return this.suppressPhase === 'blanked';
	}

	getBlankedChunkCount(): number {
		return this.blankedChunks.length;
	}

	private resetSuppression(): void {
		this.suppressPhase = 'idle';
		this.pageRoot = null;
		this.maskHandles.clear();
		this.monoMaskHandles.clear();
		this.colorHandles.clear();
		this.blankedHandles.clear();
		this.surfacePas.clear();
		this.blankedChunkPas.clear();
		this.surfScanAt = 0;
		this.blankedChunks = [];
		this.suppressRetries = 0;
		this.win7Layout = false;
	}

	reset(): void {
		this.unconfirmed = 0;
		this.phase = 'idle';
		this.scanAt = 0;
		this.ptr = 4;
		this.byVa.clear();
		this.vaHigh = 0;
		this.candidates = [];
		this.pairPa = -1;
		this.failures = 0;
		this.attempts = 0;
		this.cursorRecords = [];
		this.resetSuppression();
	}

	isLocated(): boolean {
		return this.pairPa >= 0;
	}

	getPairAddress(): number {
		return this.pairPa;
	}

	private addObject(va: number, id: number, acon: boolean): void {
		const prev = this.byVa.get(va);
		if (prev === undefined) this.byVa.set(va, { id, acon });
		else if (prev !== null && prev.id !== id) this.byVa.set(va, null);
	}

	// one slice of the object pass: CURSOR objects of the system cursors and the gasyscur table
	// Skips all-zero 4 KiB pages so sparse RAM stays untouched and scans run in a single pass.
	private scanObjects(u32: Uint32Array, from: number, to: number): void {
		const safeEnd = Math.min(to, u32.length - 20);
		const pageFrom = Math.max(0, from & ~(PAGE_WORDS - 1));
		for (let pageStart = pageFrom; pageStart < to; pageStart += PAGE_WORDS) {
			const pageEnd = Math.min(pageStart + PAGE_WORDS, to);
			if (isZeroPageU32(u32, pageStart, pageEnd)) continue;
			const start = Math.max(pageStart, from);
			const objStart = Math.max(start, 16);
			const objEnd = Math.min(pageEnd, safeEnd);
			for (let i = objStart; i < objEnd; i++) {
				const v = u32[i];
				if (v < OCR_FIRST || v > OCR_LAST) continue;
				const n1 = u32[i + 1];
				const n2 = u32[i + 2];
				const pa = i * 4;
				// x86: atomModName | rt << 16 right after strName.Buffer
				if (n1 >>> 16 === RT_CURSOR && (n1 & 0xffff) >= 0xc000) {
					const self = u32[i - 2];
					if (self >= 0x80000000 && (self & 0xfff) === ((pa - 0x20) & 0xfff)) {
						// 10: the object's pointer to itself 8 bytes before strName.Buffer, flags at +0xc
						const acon = (u32[i + 3] & CURSORF_ACON) !== 0;
						this.addObject(self, v, acon);
						this.cursorRecords.push({
							pa: pa - 0x20,
							vaLo: self,
							vaHi: 0,
							id: v,
							win7: false,
							acon,
							hbmMask: acon ? 0 : u32[i + 5],
							hbmColor: acon ? 0 : u32[i + 6],
							hbmAlpha: acon ? 0 : u32[i + 7],
							hbmUserAlpha: acon ? 0 : u32[i + 12],
							cpcur: acon ? u32[i + 4] : 0,
							aspcurLo: acon ? u32[i + 6] : 0,
							aspcurHi: 0,
						});
					} else if (u32[i - 7] === POOL_TAG_USCU) {
						// 7 x86: pool tag 'Uscu' 0x1c before strName.Buffer, CURSOR starts 0x18 before it
						const acon = (u32[i + 2] & CURSORF_ACON) !== 0;
						this.cursorRecords.push({
							pa: pa - 0x18,
							vaLo: 0,
							vaHi: 0,
							id: v,
							win7: true,
							acon,
							hbmMask: acon ? 0 : u32[i + 4],
							hbmColor: acon ? 0 : u32[i + 5],
							hbmAlpha: acon ? 0 : u32[i + 6],
							hbmUserAlpha: acon ? 0 : u32[i + 11],
							cpcur: acon ? u32[i + 3] : 0,
							aspcurLo: acon ? u32[i + 5] : 0,
							aspcurHi: 0,
						});
					}
					continue;
				}
				// x64: an 8-byte Buffer, then atom | rt << 16; the self pointer 0x10 before Buffer
				if (n1 === 0 && n2 >>> 16 === RT_CURSOR && (n2 & 0xffff) >= 0xc000) {
					const lo = u32[i - 4];
					const hi = u32[i - 3];
					if (hi >= 0xffff8000 && (lo & 0xfff) === ((pa - 0x40) & 0xfff)) {
						this.ptr = 8;
						this.vaHigh = hi;
						const acon = (u32[i + 4] & CURSORF_ACON) !== 0;
						this.addObject(lo, v, acon);
						this.cursorRecords.push({
							pa: pa - 0x40,
							vaLo: lo,
							vaHi: hi,
							id: v,
							win7: false,
							acon,
							hbmMask: acon ? 0 : u32[i + 6],
							hbmColor: acon ? 0 : u32[i + 8],
							hbmAlpha: acon ? 0 : u32[i + 10],
							hbmUserAlpha: acon ? 0 : u32[i + 16],
							cpcur: acon ? u32[i + 6] : 0,
							aspcurLo: acon ? u32[i + 8] : 0,
							aspcurHi: acon ? u32[i + 9] : 0,
						});
					}
				}
			}
			// 7 x86: gasyscur, { DWORD id (low word), PCURSOR } per system cursor, ids from 32512 up
			const gasEnd = Math.min(pageEnd, u32.length - 3);
			for (let i = start; i < gasEnd; i++) {
				if ((u32[i] & 0xffff) !== OCR_FIRST || u32[i + 1] < 0x80000000 || (u32[i + 2] & 0xffff) !== OCR_FIRST + 1) continue;
				for (let k = i; k < i + 64 && k + 1 < u32.length; k += 2) {
					const id = u32[k] & 0xffff;
					if (id < OCR_FIRST || id > OCR_LAST || u32[k + 1] < 0x80000000) break;
					if (!this.byVa.has(u32[k + 1])) this.byVa.set(u32[k + 1], { id, acon: id === 32514 || id === 32650 });
				}
			}
		}
	}

	private systemAt(u32: Uint32Array, idx: number): CursorObject | null | undefined {
		if (this.ptr === 8 && u32[idx + 1] !== this.vaHigh) return undefined;
		return this.byVa.get(u32[idx]);
	}

	private isPairAt(u32: Uint32Array, idx: number): boolean {
		const step = this.ptr >> 2;
		const a = this.systemAt(u32, idx);
		if (!a) return false;
		return u32[idx] === u32[idx + step] && (this.ptr === 4 || u32[idx + 1] === u32[idx + step + 1]);
	}

	private scanPairs(u32: Uint32Array, from: number, to: number): void {
		const step = this.ptr >> 2;
		const pageFrom = Math.max(0, from & ~(PAGE_WORDS - 1));
		for (let pageStart = pageFrom; pageStart < to && this.candidates.length < MAX_CANDIDATES; pageStart += PAGE_WORDS) {
			const pageEnd = Math.min(pageStart + PAGE_WORDS, to);
			if (isZeroPageU32(u32, pageStart, pageEnd)) continue;
			let start = Math.max(pageStart, from);
			const rem = start % step;
			if (rem !== 0) start += step - rem;
			for (let i = start; i < pageEnd && this.candidates.length < MAX_CANDIDATES; i += step) {
				if (!this.isPairAt(u32, i)) continue;
				if (i >= 4 && [1, 2, 3, 4].some((k) => u32[i - k] === POOL_TAG_GHAB)) continue;
				this.candidates.push(i * 4);
			}
		}
	}

	// a candidate pair with the cursor position (x, y as two dwords) close by
	private confirmByPosition(u32: Uint32Array, x: number, y: number): number {
		for (const pa of this.candidates) {
			const base = pa >> 2;
			for (let k = -(POS_WINDOW >> 2); k < POS_WINDOW >> 2; k++) {
				const j = base + k;
				if (j < 0 || j + 1 >= u32.length) continue;
				if (u32[j] === x && u32[j + 1] === y) return pa;
			}
		}
		return -1;
	}

	// advances the scan by one slice; true once the pair is known
	private locate(ram: Uint8Array, pos: { x: number; y: number } | null): boolean {
		if (this.phase === 'ready') return true;
		if (this.phase === 'failed') return false;
		if ((ram.byteOffset & 3) !== 0) return false;
		const u32 = new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
		const words = u32.length - 8;
		const slice = SLICE_BYTES >> 2;
		if (this.phase === 'idle') {
			this.phase = 'objects';
			this.scanAt = 0;
		}
		if (this.phase === 'objects') {
			const to = Math.min(words, this.scanAt + slice);
			this.scanObjects(u32, this.scanAt, to);
			this.scanAt = to;
			if (to < words) return false;
			if (this.byVa.size === 0) {
				this.phase = 'failed';
				return false;
			}
			for (const pa of KNOWN_PAIR_ADDRESSES) {
				if (pa + 16 <= ram.length && this.isPairAt(u32, pa >> 2)) this.candidates.push(pa);
			}
			this.phase = 'pairs';
			this.scanAt = 0;
			if (this.candidates.length > 0) {
				const confirmed = pos ? this.confirmByPosition(u32, pos.x, pos.y) : -1;
				if (confirmed >= 0) {
					this.pairPa = confirmed;
					this.phase = 'ready';
					return true;
				}
				// A single match in KNOWN_PAIR_ADDRESSES avoids a 2 GiB full-RAM pair scan before the first move.
				if (this.candidates.length === 1 && pos === null) {
					this.pairPa = this.candidates[0];
					this.phase = 'ready';
					return true;
				}
			}
			return false;
		}
		if (this.phase === 'pairs') {
			const to = Math.min(words, this.scanAt + slice);
			this.scanPairs(u32, this.scanAt, to);
			this.scanAt = to;
			if (to < words) return false;
			this.candidates = [...new Set(this.candidates)];
			if (this.candidates.length === 0) {
				// the cursor may be an application's or hidden right now: try again later
				this.attempts++;
				this.phase = this.attempts > 8 ? 'failed' : 'pairs';
				this.scanAt = 0;
				return false;
			}
			const confirmed = pos ? this.confirmByPosition(u32, pos.x, pos.y) : -1;
			if (confirmed < 0 && this.candidates.length > 1 && ++this.unconfirmed < UNCONFIRMED_LIMIT) {
				// several copies and none next to the pointer yet: wait for the next host move
				return false;
			}
			this.pairPa = confirmed >= 0 ? confirmed : this.candidates[0];
			this.phase = 'ready';
			return true;
		}
		return false;
	}

	// Clears gpcurPhysCurrent (never gpcurLogCurrent) so win32k re-uploads the cursor bitmaps to
	// GDI on the next cursor update while read() still sees the true logical cursor.
	private clearPhysCurrent(u32: Uint32Array): void {
		if (this.pairPa < 0) return;
		const at = this.pairPa >>> 2;
		u32[at] = 0;
		if (this.ptr === 8) u32[at + 1] = 0;
	}

	private registerStaticHandles(
		hbmMask: number,
		hbmColor: number,
		hbmAlpha: number,
		hbmUserAlpha: number,
		out: number[],
	): void {
		const hasColor = isBitmapHandle(hbmColor) || isBitmapHandle(hbmAlpha) || isBitmapHandle(hbmUserAlpha);
		if (isBitmapHandle(hbmMask)) {
			this.maskHandles.add(hbmMask);
			if (!hasColor) this.monoMaskHandles.add(hbmMask);
			out.push(hbmMask);
		}
		for (const h of [hbmColor, hbmAlpha, hbmUserAlpha]) {
			if (isBitmapHandle(h)) {
				this.colorHandles.add(h);
				out.push(h);
			}
		}
	}

	private collectHandlesFromFrame(u32: Uint32Array, framePa: number, win7: boolean, out: number[]): void {
		const base = framePa >>> 2;
		if (base + 22 >= u32.length) return;
		if (this.ptr === 8) {
			const userAlpha = base + 32 < u32.length ? u32[base + 32] : 0;
			this.registerStaticHandles(u32[base + 22], u32[base + 24], u32[base + 26], userAlpha, out);
		} else if (win7) {
			this.registerStaticHandles(u32[base + 10], u32[base + 11], u32[base + 12], u32[base + 17], out);
		} else {
			const userAlpha = base + 20 < u32.length ? u32[base + 20] : 0;
			this.registerStaticHandles(u32[base + 13], u32[base + 14], u32[base + 15], userAlpha, out);
		}
	}

	private collectAconHandles(
		u32: Uint32Array,
		ramLen: number,
		root: PageRoot,
		win7: boolean,
		cpcur: number,
		aspcurLo: number,
		aspcurHi: number,
		out: number[],
	): void {
		if (cpcur === 0 || cpcur > MAX_ACON_FRAMES || aspcurLo === 0) return;
		const is64 = this.ptr === 8;
		const stepBytes = is64 ? 8 : 4;
		for (let f = 0; f < cpcur; f++) {
			const off = f * stepBytes;
			const ptrVaLo = (aspcurLo + off) >>> 0;
			const ptrVaHi = (aspcurHi + (ptrVaLo < aspcurLo ? 1 : 0)) >>> 0;
			const ptrPa = translateSessionVa(u32, ramLen, root, ptrVaLo, ptrVaHi);
			if (ptrPa < 0 || ptrPa + stepBytes > ramLen) continue;
			const fLo = u32[ptrPa >>> 2];
			const fHi = is64 ? u32[(ptrPa >>> 2) + 1] : 0;
			if (fLo === 0 && fHi === 0) continue;
			const framePa = translateSessionVa(u32, ramLen, root, fLo, fHi);
			if (framePa >= 0) this.collectHandlesFromFrame(u32, framePa, win7, out);
		}
	}

	private inspectActiveCursor(u32: Uint32Array, ramLen: number, logLo: number, logHi: number): number[] {
		const collected: number[] = [];
		if ((logLo === 0 && logHi === 0) || !this.pageRoot) return collected;
		const root = this.pageRoot;
		const curPa = translateSessionVa(u32, ramLen, root, logLo, logHi);
		if (curPa < 0 || (curPa & 3) !== 0 || (curPa & 0xfff) > 0xf70 || curPa + 0x90 > ramLen) return collected;
		const base = curPa >>> 2;
		if (this.ptr === 8) {
			if (u32[base + 12] === logLo && u32[base + 13] === logHi) {
				const strLo = u32[base + 16];
				const strHi = u32[base + 17];
				const rtWord = u32[base + 18];
				const acon = (u32[base + 20] & CURSORF_ACON) !== 0;
				if (strHi === 0 && strLo >= OCR_FIRST && strLo <= OCR_LAST && rtWord >>> 16 === RT_CURSOR && (rtWord & 0xffff) >= 0xc000) {
					this.addObject(logLo, strLo, acon);
				}
				if (!acon) {
					this.registerStaticHandles(u32[base + 22], u32[base + 24], u32[base + 26], u32[base + 32], collected);
				} else {
					this.collectAconHandles(u32, ramLen, root, false, u32[base + 22], u32[base + 24], u32[base + 25], collected);
				}
			}
		} else if (u32[base + 6] === logLo) {
			const strBuf = u32[base + 8];
			const rtWord = u32[base + 9];
			const acon = (u32[base + 11] & CURSORF_ACON) !== 0;
			if (strBuf >= OCR_FIRST && strBuf <= OCR_LAST && rtWord >>> 16 === RT_CURSOR && (rtWord & 0xffff) >= 0xc000) {
				this.addObject(logLo, strBuf, acon);
			}
			if (!acon) {
				this.registerStaticHandles(u32[base + 13], u32[base + 14], u32[base + 15], u32[base + 20], collected);
			} else {
				this.collectAconHandles(u32, ramLen, root, false, u32[base + 12], u32[base + 14], 0, collected);
			}
		} else if (
			this.win7Layout ||
			(base >= 1 && u32[base - 1] === POOL_TAG_USCU) ||
			(u32[base + 7] >>> 16 === RT_CURSOR && (u32[base + 7] & 0xffff) >= 0xc000)
		) {
			const strBuf = u32[base + 6];
			const rtWord = u32[base + 7];
			const acon = (u32[base + 8] & CURSORF_ACON) !== 0;
			if (strBuf >= OCR_FIRST && strBuf <= OCR_LAST && rtWord >>> 16 === RT_CURSOR && (rtWord & 0xffff) >= 0xc000) {
				this.addObject(logLo, strBuf, acon);
			}
			if (!acon) {
				this.registerStaticHandles(u32[base + 10], u32[base + 11], u32[base + 12], u32[base + 17], collected);
			} else {
				this.collectAconHandles(u32, ramLen, root, true, u32[base + 9], u32[base + 11], 0, collected);
			}
		}
		return collected.filter((h) => !this.blankedHandles.has(h));
	}

	private initSuppression(ram: Uint8Array, u32: Uint32Array, logLo: number, logHi: number): void {
		const is64 = this.ptr === 8;
		this.win7Layout = this.cursorRecords.some((r) => r.win7);
		// Match the active logical cursor VA against cursorRecords to anchor the session page root.
		let anchorVaLo = 0;
		let anchorVaHi = 0;
		let anchorPa = -1;
		for (const rec of this.cursorRecords) {
			if (rec.vaLo !== 0) {
				if (rec.vaLo === logLo && (!is64 || rec.vaHi === logHi)) {
					anchorVaLo = rec.vaLo;
					anchorVaHi = rec.vaHi;
					anchorPa = rec.pa;
					break;
				}
			} else if (logLo >= 0x80000000 && (rec.pa & 0xfff) === (logLo & 0xfff)) {
				const obj = this.byVa.get(logLo);
				if (obj && obj.id === rec.id) {
					anchorVaLo = logLo;
					anchorVaHi = 0;
					anchorPa = rec.pa;
					break;
				}
			}
		}
		if (anchorPa < 0) {
			// Fall back to any system cursor whose VA and PA are both known.
			for (const rec of this.cursorRecords) {
				if (rec.vaLo !== 0) {
					anchorVaLo = rec.vaLo;
					anchorVaHi = rec.vaHi;
					anchorPa = rec.pa;
					break;
				}
			}
		}
		if (anchorPa < 0 && !is64) {
			// Win7 fallback when logLo is NULL or an app cursor: pair gasyscur VA with Uscu PA.
			for (const [va, obj] of this.byVa.entries()) {
				if (!obj) continue;
				const match = this.cursorRecords.find((r) => r.win7 && r.id === obj.id && (r.pa & 0xfff) === (va & 0xfff));
				if (match) {
					anchorVaLo = va;
					anchorVaHi = 0;
					anchorPa = match.pa;
					break;
				}
			}
		}
		if (anchorPa < 0) {
			this.suppressPhase = 'failed';
			return;
		}
		this.pageRoot = findSessionPageRoot(u32, ram.length, is64, anchorVaLo, anchorVaHi, anchorPa);
		if (!this.pageRoot) {
			this.suppressPhase = 'failed';
			return;
		}
		// Collect all bitmap handles from static system cursors and ACON animation frames.
		const dummy: number[] = [];
		for (const rec of this.cursorRecords) {
			if (!rec.acon) {
				this.registerStaticHandles(rec.hbmMask, rec.hbmColor, rec.hbmAlpha, rec.hbmUserAlpha, dummy);
			} else {
				this.collectAconHandles(u32, ram.length, this.pageRoot, rec.win7, rec.cpcur, rec.aspcurLo, rec.aspcurHi, dummy);
			}
		}
		this.inspectActiveCursor(u32, ram.length, logLo, logHi);
		if (this.maskHandles.size === 0 && this.colorHandles.size === 0) {
			this.suppressPhase = 'failed';
			return;
		}
		this.surfScanAt = 0;
		this.suppressPhase = 'scan';
	}

	private tryBlankSurfaceAt(ram: Uint8Array, u32: Uint32Array, root: PageRoot, i: number): boolean {
		if (i < 0 || i >= u32.length - 32) return false;
		const h = u32[i];
		if (h === 0 || ((h >>> 16) & 0x7f) !== GDI_TYPE_BITMAP) return false;
		const isMask = this.maskHandles.has(h);
		const isColor = !isMask && this.colorHandles.has(h);
		if (!isMask && !isColor) return false;
		const is64 = this.ptr === 8;
		const h2Off = is64 ? 8 : 5;
		const sizlOff = is64 ? 14 : 8;
		if (u32[i + h2Off] !== h) return false;
		const cx = u32[i + sizlOff];
		const cy = u32[i + sizlOff + 1];
		const cj = u32[i + sizlOff + 2];
		if (cx < 8 || cx > 256 || cy < 8 || cy > 512 || cj < 32 || cj > 262144) return false;
		this.surfacePas.set(h, i * 4);
		if (this.blankedHandles.has(h)) return false;
		let pvLo = is64 ? u32[i + sizlOff + 4] : u32[i + sizlOff + 3];
		let pvHi = is64 ? u32[i + sizlOff + 5] : 0;
		if (pvLo === 0 && pvHi === 0) {
			const lDelta = (is64 ? u32[i + sizlOff + 8] : u32[i + sizlOff + 5]) | 0;
			if (lDelta > 0 && lDelta * cy === cj) {
				pvLo = is64 ? u32[i + sizlOff + 6] : u32[i + sizlOff + 4];
				pvHi = is64 ? u32[i + sizlOff + 7] : 0;
			}
		}
		if (pvLo === 0 && pvHi === 0) return false;
		const isMonoMask = isMask && this.monoMaskHandles.has(h);
		const doubleHeightMask = isMask && (isMonoMask || cy === cx * 2) && cy >= 16 && (cy & 1) === 0;
		const half = cj >> 1;
		const plan: Array<{ pa: number; chunk: number; fillByte: number }> = [];
		for (let off = 0; off < cj; ) {
			const vaLo = (pvLo + off) >>> 0;
			const vaHi = (pvHi + (vaLo < pvLo ? 1 : 0)) >>> 0;
			const pa = translateSessionVa(u32, ram.length, root, vaLo, vaHi);
			const pageRem = 0x1000 - (vaLo & 0xfff);
			let chunk = Math.min(cj - off, pageRem);
			if (doubleHeightMask && off < half && off + chunk > half) {
				chunk = half - off;
			}
			if (pa < 0 || pa + chunk > ram.length) {
				return false;
			}
			if (!this.blankedChunkPas.has(pa)) {
				const fillByte = isMask ? (!doubleHeightMask || off < half ? 0xff : 0x00) : 0x00;
				plan.push({ pa, chunk, fillByte });
			}
			off += chunk;
		}
		let wroteAny = false;
		for (const { pa, chunk, fillByte } of plan) {
			if (!this.blankedChunkPas.has(pa)) {
				const original = ram.slice(pa, pa + chunk);
				ram.fill(fillByte, pa, pa + chunk);
				this.blankedChunks.push({ pa, original, fillByte });
				this.blankedChunkPas.add(pa);
				wroteAny = true;
			}
		}
		if (wroteAny || this.blankedChunks.length > 0) {
			this.blankedHandles.add(h);
		}
		return wroteAny;
	}

	private blankCachedUnblankedSurfaces(ram: Uint8Array, u32: Uint32Array): boolean {
		const root = this.pageRoot;
		if (!root) return false;
		let wroteAny = false;
		for (const [h, pa] of this.surfacePas) {
			if (this.blankedHandles.has(h)) continue;
			if (this.tryBlankSurfaceAt(ram, u32, root, pa >>> 2)) wroteAny = true;
		}
		return wroteAny;
	}

	private scanSurfacesSlice(ram: Uint8Array, u32: Uint32Array): void {
		const root = this.pageRoot;
		if (!root) {
			this.suppressPhase = 'failed';
			return;
		}
		const words = u32.length - 32;
		const to = Math.min(words, this.surfScanAt + (SLICE_BYTES >> 2));
		let wroteInSlice = false;
		const pageFrom = Math.max(0, this.surfScanAt & ~(PAGE_WORDS - 1));
		for (let pageStart = pageFrom; pageStart < to; pageStart += PAGE_WORDS) {
			const pageEnd = Math.min(pageStart + PAGE_WORDS, to);
			if (isZeroPageU32(u32, pageStart, pageEnd)) continue;
			const start = Math.max(pageStart, this.surfScanAt);
			for (let i = start; i < pageEnd; i++) {
				if (this.tryBlankSurfaceAt(ram, u32, root, i)) wroteInSlice = true;
			}
		}
		if (wroteInSlice) this.clearPhysCurrent(u32);
		this.surfScanAt = to;
		if (to >= words) {
			if (this.blankedChunks.length > 0) {
				this.clearPhysCurrent(u32);
				this.suppressPhase = 'blanked';
			} else {
				this.suppressPhase = 'failed';
			}
		}
	}

	private updateSuppression(ram: Uint8Array, u32: Uint32Array, logLo: number, logHi: number): void {
		const wantBlank = this.hostDomCursorOverride ?? isHostDomCursorActive();
		if (wantBlank) {
			if (this.suppressPhase === 'failed' && this.suppressRetries < 8 && (logLo !== 0 || logHi !== 0)) {
				this.suppressRetries++;
				this.suppressPhase = 'idle';
			}
			if (this.suppressPhase === 'idle') {
				this.initSuppression(ram, u32, logLo, logHi);
			}
			if (this.suppressPhase === 'restored') {
				for (const c of this.blankedChunks) {
					if (c.pa + c.original.length <= ram.length) ram.fill(c.fillByte, c.pa, c.pa + c.original.length);
				}
				this.clearPhysCurrent(u32);
				this.suppressPhase = 'blanked';
			}
			if (this.suppressPhase === 'blanked') {
				const activeUnblanked = this.inspectActiveCursor(u32, ram.length, logLo, logHi);
				if (this.blankCachedUnblankedSurfaces(ram, u32)) {
					this.clearPhysCurrent(u32);
				}
				const needRescan = activeUnblanked.some((h) => !this.blankedHandles.has(h) && !this.surfacePas.has(h));
				if (needRescan) {
					// Bound rescan work per read() call so large guests never stall the worker with
					// a synchronous full-RAM sweep; remaining slices continue on subsequent ticks.
					this.surfScanAt = 0;
					this.suppressPhase = 'scan';
					this.scanSurfacesSlice(ram, u32);
					if (activeUnblanked.every((h) => this.blankedHandles.has(h))) {
						this.clearPhysCurrent(u32);
						this.suppressPhase = 'blanked';
					}
				}
			}
			if (this.suppressPhase === 'scan') {
				this.inspectActiveCursor(u32, ram.length, logLo, logHi);
				this.scanSurfacesSlice(ram, u32);
			}
		} else {
			if (this.suppressPhase === 'blanked' || (this.suppressPhase === 'scan' && this.blankedChunks.length > 0)) {
				for (const c of this.blankedChunks) {
					if (c.pa + c.original.length <= ram.length) ram.set(c.original, c.pa);
				}
				this.clearPhysCurrent(u32);
				this.suppressPhase = 'restored';
			}
		}
	}

	// pos: where the host last put the guest pointer, in guest pixels (null when unknown)
	read(ram: Uint8Array, pos: { x: number; y: number } | null): ModernCursorShape | null {
		if (!this.locate(ram, pos)) return null;
		const u32 = new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
		const at = (this.pairPa >> 2) + (this.ptr >> 2);
		const lo = u32[at];
		const hi = this.ptr === 8 ? u32[at + 1] : 0;
		if (lo === 0 && hi === 0) {
			this.failures = 0;
			this.updateSuppression(ram, u32, 0, 0);
			return { resourceId: 0, name: null, hidden: true, animated: false };
		}
		const kernel = this.ptr === 8 ? hi >= 0xffff8000 : lo >= 0x80000000;
		if (!kernel) {
			// the pair moved (a session ended, the state was replaced): find it again
			if (++this.failures > 4) {
				const keepObjects = this.byVa.size > 0;
				this.pairPa = -1;
				this.candidates = [];
				this.phase = keepObjects ? 'pairs' : 'idle';
				this.scanAt = 0;
				this.failures = 0;
				this.resetSuppression();
			}
			return null;
		}
		this.failures = 0;
		this.updateSuppression(ram, u32, lo, hi);
		const obj = this.ptr === 8 && hi !== this.vaHigh ? undefined : this.byVa.get(lo);
		if (!obj) return { resourceId: 0, name: null, hidden: false, animated: false };
		return { resourceId: obj.id, name: MODERN_OCR_NAMES[obj.id] ?? null, hidden: false, animated: obj.acon };
	}

	// Synchronously completes cursor discovery and surface blanking on snapshot restore (tick 0)
	// so the guest never draws a stale or duplicate cursor into the framebuffer.
	suppressImmediately(ram: Uint8Array, pos: { x: number; y: number } | null): ModernCursorShape | null {
		const passSlices = Math.max(16, Math.ceil(ram.byteLength / SLICE_BYTES) + 4);
		// Allow full objects + pairs passes when KNOWN_PAIR_ADDRESSES misses on a rebaked snapshot.
		const maxLocateSlices = passSlices * 2 + 8;
		const startAttempts = this.attempts;
		const startUnconfirmed = this.unconfirmed;
		for (let i = 0; i < maxLocateSlices; i++) {
			if (this.locate(ram, pos) || this.phase === 'failed') break;
			if (this.attempts > startAttempts) break;
			if (this.phase === 'pairs' && this.unconfirmed > startUnconfirmed) break;
		}
		if (this.phase !== 'ready') return null;
		const shape = this.read(ram, pos);
		const wantBlank = this.hostDomCursorOverride ?? isHostDomCursorActive();
		if (wantBlank && this.suppressPhase === 'scan' && (ram.byteOffset & 3) === 0) {
			const u32 = new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
			for (let i = 0; i < passSlices && this.suppressPhase === 'scan'; i++) {
				this.scanSurfacesSlice(ram, u32);
			}
		}
		return shape;
	}
}
