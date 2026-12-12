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
