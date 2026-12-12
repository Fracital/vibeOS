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
// Nothing here walks page tables. One pass over physical RAM finds the system CURSOR objects (by
// strName.Buffer = OCR id next to the USER32 atom and rt = RT_CURSOR) and their addresses (the
// object's own pointer to itself on 8.1 and later, the gasyscur table on 7), and a second pass
// finds two adjacent pointers to the same system cursor: the gpcur pair. A pair that sits next to
// the cursor position the host last set wins over copies elsewhere (a stack, a GDI object). Both
// passes run in slices so a 2 GiB guest never stalls one status report.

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
	if (/win7|tiny7/.test(u)) return 'win7';
	return null;
}

const OCR_FIRST = 32512;
const OCR_LAST = 32672;
const RT_CURSOR = 1;
const CURSORF_ACON = 0x8;
const SLICE_BYTES = 64 * 1024 * 1024;
const MAX_CANDIDATES = 32;
// how far around a pair the cursor position is looked for (gptCursorAsync sits 0x18 after the
// pair on 7 and 0x408 after it on 8.1)
const POS_WINDOW = 0x800;
// pool tag 'Ghab' (a win32k allocation that keeps its own copy of the cursor pointer twice) in
// the header right in front of a pair: never the gpcur globals
const POOL_TAG_GHAB = 0x62616847;
// status reports to wait for a candidate next to the pointer before taking the first one (a guest
// still at its logon screen may not move its cursor for a while)
const UNCONFIRMED_LIMIT = 200;

// pair physical addresses in the shipped states, tried before the scan; the scan still runs to
// learn the cursor objects, then confirms the hint
const KNOWN_PAIR_ADDRESSES: readonly number[] = [
	0x1edd86c0, // Tiny 7 (states/tiny7.vds.br)
	0x01d9647c, // Tiny 10 (states/tiny10.vds.br)
];

interface CursorObject {
	id: number;
	acon: boolean;
}

type Phase = 'idle' | 'objects' | 'pairs' | 'ready' | 'failed';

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
	private scanObjects(u32: Uint32Array, from: number, to: number): void {
		for (let i = Math.max(from, 16); i < to; i++) {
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
					this.addObject(self, v, (u32[i + 3] & CURSORF_ACON) !== 0);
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
					this.addObject(lo, v, (u32[i + 4] & CURSORF_ACON) !== 0);
				}
			}
		}
		// 7 x86: gasyscur, { DWORD id (low word), PCURSOR } per system cursor, ids from 32512 up
		for (let i = Math.max(from, 0); i < to; i++) {
			if ((u32[i] & 0xffff) !== OCR_FIRST || u32[i + 1] < 0x80000000 || (u32[i + 2] & 0xffff) !== OCR_FIRST + 1) continue;
			for (let k = i; k < i + 64 && k + 1 < u32.length; k += 2) {
				const id = u32[k] & 0xffff;
				if (id < OCR_FIRST || id > OCR_LAST || u32[k + 1] < 0x80000000) break;
				if (!this.byVa.has(u32[k + 1])) this.byVa.set(u32[k + 1], { id, acon: id === 32514 || id === 32650 });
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
		for (let i = from - (from % step); i < to && this.candidates.length < MAX_CANDIDATES; i += step) {
			if (!this.isPairAt(u32, i)) continue;
			if (i >= 4 && [1, 2, 3, 4].some((k) => u32[i - k] === POOL_TAG_GHAB)) continue;
			this.candidates.push(i * 4);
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
			if (this.candidates.length > 0 && pos && this.confirmByPosition(u32, pos.x, pos.y) >= 0) {
				this.pairPa = this.confirmByPosition(u32, pos.x, pos.y);
				this.phase = 'ready';
				return true;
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

	// pos: where the host last put the guest pointer, in guest pixels (null when unknown)
	read(ram: Uint8Array, pos: { x: number; y: number } | null): ModernCursorShape | null {
		if (!this.locate(ram, pos)) return null;
		const u32 = new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
		const at = (this.pairPa >> 2) + (this.ptr >> 2);
		const lo = u32[at];
		const hi = this.ptr === 8 ? u32[at + 1] : 0;
		if (lo === 0 && hi === 0) {
			this.failures = 0;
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
			}
			return null;
		}
		this.failures = 0;
		const obj = this.ptr === 8 && hi !== this.vaHigh ? undefined : this.byVa.get(lo);
		if (!obj) return { resourceId: 0, name: null, hidden: false, animated: false };
		return { resourceId: obj.id, name: MODERN_OCR_NAMES[obj.id] ?? null, hidden: false, animated: obj.acon };
	}
}
