// The cursor shape a Windows XP or 2000 guest shows, read from win32k's own state in guest RAM, so the
// host can draw the matching system cursor image (public/vibedos-boot/cursors-xp, extracted from
// the guest's user32.dll) without learning it from the framebuffer.
//
// win32k keeps the queue that owns the cursor in gpqCursor, a global in its .data section next to
// gptCursorAsync (the cursor position guestMouseSync.ts already finds). The queue's spcurCurrent
// is the CURSOR object shown and iCursorLevel its show count; a system cursor's strName.Buffer is
// its OCR_ resource id (32512 for the arrow). The globals sit in session space and the queue and
// cursor in paged pool, so reading them walks the page tables of a process that maps session
// space; the worker hands in the CR3 values it sees while the CPU runs win32k or user code.

// Where win32k keeps the cursor, per Windows version. spcur: spcurCurrent in the queue (tagQ):
// on XP MLIST (12) + 4 pointers and ids, 6 more pointers and ints, the double-click fields,
// afKeyRecentDown[32] and afKeyState[64] end at 0xac and CARET (0x38) follows; 2000 has no
// xbutton double-click field and keeps spcurCurrent at 0xd4. iCursorLevel follows it. hint:
// gpqCursor's distance from gptCursorAsync in the shipped states, tried before the search.
export interface NtCursorLayout {
	spcur: number;
	hint: number;
}
export const XP_CURSOR_LAYOUT: NtCursorLayout = { spcur: 0xe4, hint: 1024 };
export const WIN2K_CURSOR_LAYOUT: NtCursorLayout = { spcur: 0xd4, hint: -5328 };
// CURSOR: PROCMARKHEAD (16), pcurNext, strName {Length, MaximumLength, Buffer}, atomModName, rt
const CURSOR_STRNAME_BUFFER = 0x18;
const CURSOR_RT = 0x1e;
const RT_CURSOR = 1;
// other builds of win32k place .data globals differently, so the search covers the pages around
const SEARCH_BEFORE = 0x2000;
const SEARCH_AFTER = 0x2000;

// IDC_ / OCR_ ids of the system cursors to the names in cursors-xp/cursors.json
export const OCR_CURSOR_NAMES: Readonly<Record<number, string>> = {
	32512: 'arrow',
	32513: 'ibeam',
	32514: 'wait',
	32515: 'cross',
	32516: 'uparrow',
	32631: 'nwpen',
	32642: 'sizenwse',
	32643: 'sizenesw',
	32644: 'sizewe',
	32645: 'sizens',
	32646: 'sizeall',
	32648: 'no',
	32649: 'hand',
	32650: 'appstarting',
	32651: 'help',
};

export interface GuestCursorShape {
	// OCR_ id of a system cursor, or 0 for an application's own cursor
	resourceId: number;
	// name in cursors-xp/cursors.json, null for an application cursor
	name: string | null;
	// the queue's show count: below 0 the guest hides its cursor
	level: number;
}

function rd32(ram: Uint8Array, pa: number): number {
	return (ram[pa] | (ram[pa + 1] << 8) | (ram[pa + 2] << 16) | (ram[pa + 3] << 24)) >>> 0;
}

// Linear to physical with no side effects (no accessed bits, no faults); -1 when not mapped.
// PAE (XP's ntkrnlpa, CR4 bit 5) or classic two-level paging.
export function walkGuestPageTables(ram: Uint8Array, cr3: number, cr4: number, va: number): number {
	const limit = ram.length - 8;
	if ((cr4 & 0x20) !== 0) {
		const pdptAt = (cr3 & ~0x1f) >>> 0;
		const pdpte = pdptAt + ((va >>> 30) & 3) * 8;
		if (pdpte > limit) return -1;
		const e1 = rd32(ram, pdpte);
		if ((e1 & 1) === 0 || ram[pdpte + 4] !== 0) return -1;
		const pde = ((e1 & ~0xfff) >>> 0) + ((va >>> 21) & 511) * 8;
		if (pde > limit) return -1;
		const e2 = rd32(ram, pde);
		if ((e2 & 1) === 0 || ram[pde + 4] !== 0) return -1;
		if ((e2 & 0x80) !== 0) return (((e2 & ~0x1fffff) >>> 0) + (va & 0x1fffff)) >>> 0;
		const pte = ((e2 & ~0xfff) >>> 0) + ((va >>> 12) & 511) * 8;
		if (pte > limit) return -1;
		const e3 = rd32(ram, pte);
		if ((e3 & 1) === 0 || ram[pte + 4] !== 0) return -1;
		const pa = (((e3 & ~0xfff) >>> 0) + (va & 0xfff)) >>> 0;
		return pa <= limit ? pa : -1;
	}
	const pde = ((cr3 & ~0xfff) >>> 0) + (va >>> 22) * 4;
	if (pde > limit) return -1;
	const e2 = rd32(ram, pde);
	if ((e2 & 1) === 0) return -1;
	if ((e2 & 0x80) !== 0 && (cr4 & 0x10) !== 0) return (((e2 & ~0x3fffff) >>> 0) + (va & 0x3fffff)) >>> 0;
	const pte = ((e2 & ~0xfff) >>> 0) + ((va >>> 12) & 1023) * 4;
	if (pte > limit) return -1;
	const e3 = rd32(ram, pte);
	if ((e3 & 1) === 0) return -1;
	const pa = (((e3 & ~0xfff) >>> 0) + (va & 0xfff)) >>> 0;
	return pa <= limit ? pa : -1;
}

export class NtGuestCursorState {
	private gpqCursorPa = -1;
	private layout: NtCursorLayout = XP_CURSOR_LAYOUT;

	setLayout(layout: NtCursorLayout): void {
		if (layout === this.layout) return;
		this.layout = layout;
		this.gpqCursorPa = -1;
		this.failedSearches = 0;
	}

	private readonly cr3s: number[] = [];
	private cr3 = 0;
	private failedSearches = 0;

	reset(): void {
		this.gpqCursorPa = -1;
		this.cr3s.length = 0;
		this.cr3 = 0;
		this.failedSearches = 0;
	}

	// a CR3 seen while the CPU ran win32k or user mode code: such a process maps session space
	noteCr3(cr3: number): void {
		const v = cr3 >>> 0;
		if (v === 0 || this.cr3s.includes(v)) return;
		this.cr3s.push(v);
		if (this.cr3s.length > 8) this.cr3s.shift();
	}

	isLocated(): boolean {
		return this.gpqCursorPa >= 0;
	}

	private shapeAt(ram: Uint8Array, cr3: number, cr4: number, gpqVa: number): GuestCursorShape | null {
		if (gpqVa < 0x80000000) return null;
		const q = walkGuestPageTables(ram, cr3, cr4, gpqVa);
		if (q < 0) return null;
		const curVa = rd32(ram, q + this.layout.spcur);
		const level = rd32(ram, q + this.layout.spcur + 4) | 0;
		if (level < -64 || level > 64) return null;
		if (curVa === 0) return { resourceId: 0, name: null, level };
		if (curVa < 0x80000000) return null;
		const cur = walkGuestPageTables(ram, cr3, cr4, curVa);
		if (cur < 0) return null;
		if ((ram[cur + CURSOR_RT] | (ram[cur + CURSOR_RT + 1] << 8)) !== RT_CURSOR) return null;
		const nameBuffer = rd32(ram, cur + CURSOR_STRNAME_BUFFER);
		const resourceId = nameBuffer < 0x10000 ? nameBuffer : 0;
		return { resourceId, name: OCR_CURSOR_NAMES[resourceId] ?? null, level };
	}

	// finds gpqCursor near gptCursorAsync: a session-space dword that leads through a queue to a
	// cursor object with RT_CURSOR, preferring one whose cursor is a system cursor
	private locate(ram: Uint8Array, cr4: number, cursorAsyncPa: number): boolean {
		const from = Math.max(0, (cursorAsyncPa - SEARCH_BEFORE) & ~3);
		const to = Math.min(ram.length - 4, cursorAsyncPa + SEARCH_AFTER);
		const hinted = cursorAsyncPa + this.layout.hint;
		for (const cr3 of this.cr3s) {
			if (hinted >= 0 && hinted + 4 <= ram.length) {
				const shape = this.shapeAt(ram, cr3, cr4, rd32(ram, hinted));
				if (shape && shape.name !== null) {
					this.gpqCursorPa = hinted;
					this.cr3 = cr3;
					return true;
				}
			}
			for (let pa = from; pa < to; pa += 4) {
				const va = rd32(ram, pa);
				if (va < 0xe1000000 || va >= 0xf0000000) continue;
				const shape = this.shapeAt(ram, cr3, cr4, va);
				if (!shape || shape.name === null) continue;
				this.gpqCursorPa = pa;
				this.cr3 = cr3;
				return true;
			}
		}
		return false;
	}

	// the shape shown now, or null while gpqCursor is not found (no session CR3 seen yet, or a
	// layout this reader does not know)
	read(ram: Uint8Array, cr4: number, cursorAsyncPa: number): GuestCursorShape | null {
		if (this.gpqCursorPa < 0) {
			if (this.cr3s.length === 0 || this.failedSearches > 40) return null;
			if (!this.locate(ram, cr4, cursorAsyncPa)) {
				this.failedSearches++;
				return null;
			}
		}
		const va = rd32(ram, this.gpqCursorPa);
		let shape = this.shapeAt(ram, this.cr3, cr4, va);
		if (shape) return shape;
		for (const cr3 of this.cr3s) {
			if (cr3 === this.cr3) continue;
			shape = this.shapeAt(ram, cr3, cr4, va);
			if (shape) {
				this.cr3 = cr3;
				return shape;
			}
		}
		return null;
	}
}

// Windows 3.1 and 98 run USER.EXE in 16-bit protected mode: the handle of the cursor shown sits
// in USER's data segment at a fixed distance from ptCursor (found per build by watching which
// word follows the pointer from the desktop arrow to a sizing border), and the handle is a
// moveable global block whose selector (handle | 1, in the LDT) points at a CURSORSHAPE:
// xHotSpot, yHotSpot, cx, cy, cbWidth (words), Planes, BitsPixel (bytes), then the AND mask and
// the XOR mask, cbWidth * cy bytes each, rows top down. The shape is read from guest memory, so
// an application's own cursor shows exactly as the guest would draw it.
export const WIN16_CURSOR_OFFSETS: readonly number[] = [
	63069, // Windows 3.1 (win31.vds.br)
	3912, // Windows 98 SE (win98.vds.br)
	12104, // Windows ME (winme.vds.br)
];

// Windows 3.0 runs USER in real mode: the word holds a fixed block's segment, or a moveable
// handle, an offset into KERNEL's handle table whose word is the block's current segment
// (table at physical 0x325f0 in win30.vds.br, found per boot)
export const WIN16_REAL_MODE_CURSOR_OFFSETS: readonly number[] = [
	13687, // Windows 3.0 (win30.vds.br)
];

export interface Win16CursorImage {
	handle: number;
	width: number;
	height: number;
	hotX: number;
	hotY: number;
	// straight RGBA, alpha 0 where the cursor is transparent; inverted pixels are black
	rgba: Uint8Array;
	// 1 where the cursor inverts the screen
	inverts: Uint8Array;
}

export interface Win16CpuLike {
	ldtr: { base: number };
	mmu: { cr0: number; cr3: number; cr4: number };
}

function rd16(ram: Uint8Array, pa: number): number {
	return ram[pa] | (ram[pa + 1] << 8);
}

function linearToPhysical(ram: Uint8Array, cpu: Win16CpuLike, lin: number): number {
	if ((cpu.mmu.cr0 & 0x80000000) === 0) return lin >>> 0 < ram.length ? lin >>> 0 : -1;
	return walkGuestPageTables(ram, cpu.mmu.cr3, cpu.mmu.cr4, lin >>> 0);
}

// physical address of the CURSORSHAPE behind HANDLE, or -1
export function win16CursorShapeAt(ram: Uint8Array, cpu: Win16CpuLike, handle: number): number {
	if ((cpu.mmu.cr0 & 1) === 0 || (handle & 4) === 0 || handle === 0xffff) return -1;
	const desc = linearToPhysical(ram, cpu, (cpu.ldtr.base >>> 0) + ((handle | 1) & ~7));
	if (desc < 0 || desc + 8 > ram.length || (ram[desc + 5] & 0x80) === 0) return -1;
	const base = (rd16(ram, desc + 2) | (ram[desc + 4] << 16) | (ram[desc + 7] << 24)) >>> 0;
	const p = linearToPhysical(ram, cpu, base);
	if (p < 0 || p + 12 > ram.length) return -1;
	const hx = rd16(ram, p);
	const hy = rd16(ram, p + 2);
	const cx = rd16(ram, p + 4);
	const cy = rd16(ram, p + 6);
	const wb = rd16(ram, p + 8);
	if (cx < 8 || cx > 64 || cy < 8 || cy > 64 || hx >= cx || hy >= cy) return -1;
	if (wb < cx / 8 || wb > cx / 8 + 2 || ram[p + 10] !== 1 || ram[p + 11] !== 1) return -1;
	if (p + 12 + wb * cy * 2 > ram.length) return -1;
	return p;
}

function validShapeAt(ram: Uint8Array, p: number): boolean {
	if (p < 0 || p + 12 > ram.length) return false;
	const hx = rd16(ram, p);
	const hy = rd16(ram, p + 2);
	const cx = rd16(ram, p + 4);
	const cy = rd16(ram, p + 6);
	const wb = rd16(ram, p + 8);
	if (cx < 8 || cx > 64 || cy < 8 || cy > 64 || hx >= cx || hy >= cy) return false;
	if (wb < cx / 8 || wb > cx / 8 + 2 || ram[p + 10] !== 1 || ram[p + 11] !== 1) return false;
	return p + 12 + wb * cy * 2 <= ram.length;
}

export function decodeWin16CursorShape(ram: Uint8Array, p: number, handle: number): Win16CursorImage {
	const hotX = rd16(ram, p);
	const hotY = rd16(ram, p + 2);
	const width = rd16(ram, p + 4);
	const height = rd16(ram, p + 6);
	const wb = rd16(ram, p + 8);
	const andAt = p + 12;
	const xorAt = andAt + wb * height;
	const rgba = new Uint8Array(width * height * 4);
	const inverts = new Uint8Array(width * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const bit = 7 - (x & 7);
			const and = (ram[andAt + y * wb + (x >> 3)] >> bit) & 1;
			const xor = (ram[xorAt + y * wb + (x >> 3)] >> bit) & 1;
			if (and && !xor) continue;
			if (and && xor) inverts[y * width + x] = 1;
			const d = (y * width + x) * 4;
			const white = !and && xor;
			rgba[d] = rgba[d + 1] = rgba[d + 2] = white ? 255 : 0;
			rgba[d + 3] = 255;
		}
	}
	return { handle, width, height, hotX, hotY, rgba, inverts };
}

export class Win16GuestCursorState {
	private offset: number | null = null;
	private handleTable = -1;

	reset(): void {
		this.offset = null;
		this.handleTable = -1;
	}

	// real mode: a segment, or a handle looked up in KERNEL's handle table. The arena header in
	// the paragraph before a moveable block keeps its handle at +10, so the table is the
	// paragraph whose word at the handle is a segment whose arena points back at that handle.
	private realModeShape(ram: Uint8Array, value: number): number {
		if (value === 0 || value === 0xffff) return -1;
		if (validShapeAt(ram, value * 16)) return value * 16;
		const limit = Math.min(ram.length, 0x110000) - 2;
		const segFor = (base: number): number => {
			if (base + value > limit) return -1;
			const seg = rd16(ram, base + value);
			if (seg < 2 || seg * 16 > limit || rd16(ram, (seg - 1) * 16 + 10) !== value) return -1;
			return validShapeAt(ram, seg * 16) ? seg : -1;
		};
		if (this.handleTable >= 0) {
			const seg = segFor(this.handleTable);
			if (seg >= 0) return seg * 16;
		}
		for (let base = 0; base + value <= limit; base += 16) {
			const seg = segFor(base);
			if (seg < 0) continue;
			this.handleTable = base;
			return seg * 16;
		}
		return -1;
	}

	// the handle and shape shown now, or null when no known offset holds a cursor handle
	read(ram: Uint8Array, cpu: Win16CpuLike, ptCursorPa: number): { handle: number; shapePa: number } | null {
		const realMode = (cpu.mmu.cr0 & 1) === 0;
		const tryAt = (off: number): { handle: number; shapePa: number } | null => {
			const pa = ptCursorPa + off;
			if (pa < 0 || pa + 2 > ram.length) return null;
			const handle = rd16(ram, pa);
			const shapePa = realMode ? this.realModeShape(ram, handle) : win16CursorShapeAt(ram, cpu, handle);
			return shapePa >= 0 ? { handle, shapePa } : null;
		};
		if (this.offset !== null) {
			const hit = tryAt(this.offset);
			if (hit) return hit;
		}
		for (const off of realMode ? WIN16_REAL_MODE_CURSOR_OFFSETS : WIN16_CURSOR_OFFSETS) {
			const hit = tryAt(off);
			if (hit) {
				this.offset = off;
				return hit;
			}
		}
		return null;
	}
}
