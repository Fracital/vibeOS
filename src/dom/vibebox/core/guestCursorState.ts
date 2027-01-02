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
	32641: 'icon',
	// the wheel panning cursors (OCR_RDR*), system cursors on 2000 and later
	32652: 'rdrvert',
	32653: 'rdrhorz',
	32654: 'rdr2dim',
	32655: 'rdrnorth',
	32656: 'rdrsouth',
	32657: 'rdrwest',
	32658: 'rdreast',
	32659: 'rdrnorthwest',
	32660: 'rdrnortheast',
	32661: 'rdrsouthwest',
	32662: 'rdrsoutheast',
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
	private readonly savedLevels = new Map<number, number>();
	private lastLevelPa = -1;

	reset(): void {
		this.gpqCursorPa = -1;
		this.cr3s.length = 0;
		this.cr3 = 0;
		this.failedSearches = 0;
		this.savedLevels.clear();
		this.lastLevelPa = -1;
	}

	// Restores any win32k queue iCursorLevel entries that were suppressed to -1.
	restoreCursorLevels(ram: Uint8Array): boolean {
		let restored = false;
		for (const [pa, orig] of this.savedLevels) {
			if (pa >= 0 && pa + 4 <= ram.length && (rd32(ram, pa) | 0) === -1) {
				ram[pa] = orig & 0xff;
				ram[pa + 1] = (orig >>> 8) & 0xff;
				ram[pa + 2] = (orig >>> 16) & 0xff;
				ram[pa + 3] = (orig >>> 24) & 0xff;
				restored = true;
			}
		}
		this.savedLevels.clear();
		return restored;
	}

	// Suppresses or restores win32k's input-queue iCursorLevel (-1 hides the guest cursor).
	// Returns true when the queue's iCursorLevel is actively suppressed.
	syncCursorLevelSuppression(ram: Uint8Array, cr4: number, suppress: boolean): boolean {
		if (!suppress) {
			this.restoreCursorLevels(ram);
			return false;
		}
		if (this.gpqCursorPa < 0 || this.cr3 === 0 || this.gpqCursorPa + 4 > ram.length) return false;
		const gpqVa = rd32(ram, this.gpqCursorPa);
		if (gpqVa < 0x80000000) return false;
		const q = walkGuestPageTables(ram, this.cr3, cr4, gpqVa);
		if (q < 0) return false;
		const levelPa = q + this.layout.spcur + 4;
		if (levelPa < 0 || levelPa + 4 > ram.length) return false;
		this.lastLevelPa = levelPa;
		const curLevel = rd32(ram, levelPa) | 0;
		if (curLevel < -64 || curLevel > 64) return false;
		if (curLevel >= 0) {
			this.savedLevels.set(levelPa, curLevel);
			ram[levelPa] = 0xff;
			ram[levelPa + 1] = 0xff;
			ram[levelPa + 2] = 0xff;
			ram[levelPa + 3] = 0xff;
			return true;
		}
		return this.savedLevels.has(levelPa) && curLevel === -1;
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
		const levelPa = q + this.layout.spcur + 4;
		this.lastLevelPa = levelPa;
		const rawLevel = rd32(ram, levelPa) | 0;
		const level = rawLevel === -1 && this.savedLevels.has(levelPa) ? this.savedLevels.get(levelPa)! : rawLevel;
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

// NT 4.0 and 2000 paint the cursor themselves: the Bochs display has no hardware pointer, so GDI
// draws a software pointer into the framebuffer, a second cursor behind the host's. These guests
// are read through gpcurLogCurrent, the CURSOR win32k shows after its own choices (the app
// starting cursor over the arrow, NULL while the owning queue's show count is below 0), and the
// pointer GDI draws is made invisible by blanking the system cursors' mask bitmaps (AND all ones,
// XOR all zeros) in guest RAM. win32k's state stays as the guest left it: every queue keeps its
// own ShowCursor count and SetCursor still picks the shape, so the host follows the guest exactly.
//
// The system cursor table (gasyscur: {WORD id, WORD, PCURSOR} per entry, arrow first) and
// gpcurLogCurrent, followed by gpcurPhysCurrent, are win32k .data globals a few KiB in front of
// gptCursorAsync; the distances in the shipped states are tried first, then a search by shape.
export interface NtLogicalCursorLayout {
	// CURSOR fields: name (an OCR_ id for a system cursor), rt (RT_CURSOR), hbmMask, hbmColor
	curName: number;
	curRt: number;
	curMask: number;
	curColor: number;
	// gasyscur, gpcurLogCurrent and gpqCursor relative to gptCursorAsync in the shipped states
	tableHint: number;
	logHint: number;
	gpqHint: number;
	// spcurCurrent in the queue
	qSpcur: number;
	// optional win32k image VA range override (XP loads win32k at 0xbf800000)
	win32kLo?: number;
	win32kHi?: number;
}
export const NT4_LOGICAL_CURSOR_LAYOUT: NtLogicalCursorLayout = {
	curName: 0x24,
	curRt: 0x2a,
	curMask: 0x3c,
	curColor: 0x40,
	tableHint: -13932,
	logHint: -14184,
	gpqHint: -14212,
	qSpcur: 0xdc,
};
export const WIN2K_LOGICAL_CURSOR_LAYOUT: NtLogicalCursorLayout = {
	curName: 0x18,
	curRt: 0x1e,
	curMask: 0x28,
	curColor: 0x2c,
	tableHint: -5200,
	logHint: -5064,
	gpqHint: -5328,
	qSpcur: 0xd4,
};
export const XP_LOGICAL_CURSOR_LAYOUT: NtLogicalCursorLayout = {
	curName: 0x18,
	curRt: 0x1e,
	curMask: 0x28,
	curColor: 0x2c,
	tableHint: -69096,
	// In shipped winxp.vds.br, gptCursorAsync is 0xbf9aba38 and gpcurLogCurrent/gpcurPhysCurrent
	// sit at 0xbf9aba20/0xbf9aba24 (-24/-20 bytes), far from gasyscur at 0xbf99ac50 (-69096).
	logHint: -24,
	gpqHint: 1024,
	qSpcur: 0xe4,
	win32kLo: 0xbf800000,
	win32kHi: 0xbfa00000,
};
const SYSCUR_TABLE_MIN = 5;
const SYSCUR_TABLE_MAX = 32;
const TABLE_SEARCH = 0x8000;
const LOG_SEARCH = 0x400;
// win32k's image on NT 4.0 and 2000 (gptCursorAsync was at 0xa0125660 and 0xa01839e8)
const WIN32K_LO = 0xa0000000;
const WIN32K_HI = 0xa1000000;

interface GuestBitmap {
	scan0: number;
	delta: number;
	width: number;
	height: number;
}

interface BlankedBitmap extends GuestBitmap {
	original: Uint8Array;
}

export class NtLogicalCursorState {
	private layout: NtLogicalCursorLayout = NT4_LOGICAL_CURSOR_LAYOUT;
	private readonly cr3s: number[] = [];
	private cr3 = 0;
	private tableVa = 0;
	private tableCount = 0;
	private logVa = 0;
	private asyncVa = 0;
	private failedSearches = 0;
	private lastName: string | null = null;
	private lastLogVa = 0;
	// GDI handle table, physical + virtual + per-page map, found by votes over the system cursors' mask handles
	private gdiTablePa = -1;
	private gdiTableVa = 0;
	private readonly gdiTablePages = new Map<number, number>();
	private gdiSearched = false;
	// per CURSOR (system or custom): the mask handle blanked and the bytes it replaced
	private readonly blanked = new Map<number, { mask: number; saved: BlankedBitmap[] }>();
	// decoded custom (non-system) cursor bitmaps cached before blanking in RAM
	private readonly customCursors = new Map<number, { mask: number; image: Win16CursorImage }>();
	// set while win32k has not yet handed GDI the blank shape (see forceReshape)
	private reshapePending = false;

	setLayout(layout: NtLogicalCursorLayout): void {
		if (layout === this.layout) return;
		this.layout = layout;
		this.reset();
	}

	reset(): void {
		this.cr3s.length = 0;
		this.cr3 = 0;
		this.tableVa = 0;
		this.tableCount = 0;
		this.logVa = 0;
		this.asyncVa = 0;
		this.failedSearches = 0;
		this.lastName = null;
		this.lastLogVa = 0;
		this.reshapePending = false;
		this.gdiTablePa = -1;
		this.gdiTableVa = 0;
		this.gdiTablePages.clear();
		this.gdiSearched = false;
		this.blanked.clear();
		this.customCursors.clear();
	}

	noteCr3(cr3: number): void {
		const v = cr3 >>> 0;
		if (v === 0 || this.cr3s.includes(v)) return;
		this.cr3s.push(v);
		if (this.cr3s.length > 8) this.cr3s.shift();
	}

	isLocated(): boolean {
		return this.tableVa !== 0;
	}

	hasBlankedCursors(): boolean {
		return this.blanked.size > 0;
	}

	private pa(ram: Uint8Array, cr4: number, va: number): number {
		return walkGuestPageTables(ram, this.cr3, cr4, va >>> 0);
	}

	private rv(ram: Uint8Array, cr4: number, va: number): number {
		const p = this.pa(ram, cr4, va);
		if (p < 0) return -1;
		return (p & 0xfff) > 0xffc ? this.rvSlow(ram, cr4, va) : rd32(ram, p);
	}

	// a dword that crosses a page boundary
	private rvSlow(ram: Uint8Array, cr4: number, va: number): number {
		let v = 0;
		for (let k = 0; k < 4; k++) {
			const p = this.pa(ram, cr4, va + k);
			if (p < 0) return -1;
			v |= ram[p] << (k * 8);
		}
		return v >>> 0;
	}

	// the OCR_ id of the CURSOR at VA, 0 for an application cursor, -1 when VA is no CURSOR
	private cursorId(ram: Uint8Array, cr4: number, va: number): number {
		if (va < 0x80000000) return -1;
		const p = this.pa(ram, cr4, va);
		if (p < 0 || (p & 0xfff) > 0xfc0) return -1;
		const L = this.layout;
		if ((ram[p + L.curRt] | (ram[p + L.curRt + 1] << 8)) !== RT_CURSOR) return -1;
		const name = rd32(ram, p + L.curName);
		return name < 0x10000 ? name : 0;
	}

	// gasyscur at VA: entries {WORD id, WORD, PCURSOR}, ids 32512, 32513 ... and each CURSOR named so
	private tableAt(ram: Uint8Array, cr4: number, va: number): number {
		let n = 0;
		for (; n < SYSCUR_TABLE_MAX; n++) {
			const id = this.rv(ram, cr4, va + n * 8);
			const cur = this.rv(ram, cr4, va + n * 8 + 4);
			if (id < 0 || cur < 0) break;
			if (n < SYSCUR_TABLE_MIN && (id & 0xffff) !== 32512 + n) return 0;
			if (this.cursorId(ram, cr4, cur) !== (id & 0xffff)) break;
		}
		return n >= SYSCUR_TABLE_MIN ? n : 0;
	}

	// gpcurLogCurrent at VA: a system or application CURSOR, with gpcurPhysCurrent after it
	private logAt(ram: Uint8Array, cr4: number, va: number): boolean {
		const log = this.rv(ram, cr4, va);
		const phys = this.rv(ram, cr4, va + 4);
		if (log <= 0 || phys !== log) return false;
		return this.cursorId(ram, cr4, log) >= 0;
	}

	private virtualOf(ram: Uint8Array, cr4: number, pa: number): number {
		const lo = this.layout.win32kLo ?? WIN32K_LO;
		const hi = this.layout.win32kHi ?? WIN32K_HI;
		for (let va = lo; va < hi; va += 0x1000) {
			if (this.pa(ram, cr4, va) >>> 12 === pa >>> 12) return (va + (pa & 0xfff)) >>> 0;
		}
		return 0;
	}

	private locate(ram: Uint8Array, cr4: number, cursorAsyncPa: number): boolean {
		const L = this.layout;
		for (const cr3 of this.cr3s) {
			this.cr3 = cr3;
			const asyncVa = this.virtualOf(ram, cr4, cursorAsyncPa);
			if (asyncVa === 0) continue;
			let table = asyncVa + L.tableHint;
			let count = this.tableAt(ram, cr4, table);
			for (let va = asyncVa - TABLE_SEARCH; count === 0 && va < asyncVa + TABLE_SEARCH; va += 4) {
				if ((this.rv(ram, cr4, va) & 0xffff) !== 32512) continue;
				count = this.tableAt(ram, cr4, va);
				table = va;
			}
			if (count === 0) continue;
			this.tableVa = table >>> 0;
			this.tableCount = count;
			this.asyncVa = asyncVa;
			const tableEnd = table + count * 8;
			let log = asyncVa + L.logHint;
			let found = this.logAt(ram, cr4, log);
			for (let va = table - LOG_SEARCH; !found && va < tableEnd + LOG_SEARCH; va += 4) {
				if (va >= table - 4 && va < tableEnd) continue;
				found = this.logAt(ram, cr4, va);
				log = va;
			}
			// On XP SP3, gpcurLogCurrent/gpcurPhysCurrent sit next to gptCursorAsync (~69 KiB away
			// from gasyscur), so also search the window around asyncVa when table search misses.
			for (let va = asyncVa - LOG_SEARCH; !found && va < asyncVa + LOG_SEARCH; va += 4) {
				if (va >= table - 4 && va < tableEnd) continue;
				found = this.logAt(ram, cr4, va);
				log = va;
			}
			if (found) {
				const initLog = this.rv(ram, cr4, log);
				if (initLog > 0) {
					const initId = this.cursorId(ram, cr4, initLog);
					if (initId > 0) this.lastName = OCR_CURSOR_NAMES[initId] ?? null;
				}
			}
			// When the cursor is hidden (e.g. iCursorLevel < 0 on tick 0), gpcurLogCurrent and
			// gpcurPhysCurrent are both 0; accept the hinted slot so system cursors still get blanked.
			if (!found) {
				const hintLog = (asyncVa + L.logHint) >>> 0;
				if (this.rv(ram, cr4, hintLog) === 0 && this.rv(ram, cr4, hintLog + 4) === 0) {
					log = hintLog;
					found = true;
				}
			}
			// Even if logVa is not found yet (e.g. XP SP3 where gasyscur is at -69096 and
			// gpcurLogCurrent is elsewhere or NULL), keep tableVa so blankSystemCursors can
			// still locate gdiTablePa and blank all system cursor SURFACE bitmaps.
			this.logVa = found ? (log >>> 0) : 0;
			return true;
		}
		return false;
	}

	read(ram: Uint8Array, cr4: number, cursorAsyncPa: number): GuestCursorShape | null {
		if (this.tableVa === 0) {
			if (this.cr3s.length === 0 || this.failedSearches > 40) return null;
			if (!this.locate(ram, cr4, cursorAsyncPa)) {
				this.failedSearches++;
				return null;
			}
		}
		if (this.logVa === 0) return null;
		let log = this.rv(ram, cr4, this.logVa);
		if (log < 0) {
			for (const cr3 of this.cr3s) {
				if (cr3 === this.cr3) continue;
				const prev = this.cr3;
				this.cr3 = cr3;
				log = this.rv(ram, cr4, this.logVa);
				if (log >= 0) break;
				this.cr3 = prev;
			}
			if (log < 0) return null;
		}
		if (this.reshapePending && this.rv(ram, cr4, this.logVa + 4) > 0) this.reshapePending = false;
		// NULL: the queue that owns the cursor has a show count below 0; the last shape is kept so
		// the host knows which cursor the guest hid. While a reshape is pending, an update that ran
		// before the queue's next SetCursor also reads NULL, which is no hide.
		if (log === 0) return { resourceId: 0, name: this.lastName, level: this.reshapePending ? 0 : -1 };
		this.lastLogVa = log;
		const id = this.cursorId(ram, cr4, log);
		if (id < 0) return null;
		const name = OCR_CURSOR_NAMES[id] ?? null;
		this.lastName = name;
		return { resourceId: id, name, level: 0 };
	}

	// GDI keeps {pobj, owner, FullUnique | objt << 16 | flags << 24, pUser} per handle.
	// gpentHmgr is virtually contiguous in win32k space but may span non-contiguous physical
	// pages (e.g. Windows 2000 where page 0 is 0x038b0000 and page 1 with arrow/ibeam/wait is
	// 0x03871000). Track per-page physical addresses and resolve the table VA as well.
	private findGdiTableVa(ram: Uint8Array, cr4: number, pages: Map<number, number>): number {
		const first = pages.entries().next();
		if (first.done) return 0;
		const [samplePg, samplePa] = first.value;
		const targetPfn = (samplePa >>> 12) >>> 0;
		const isPae = (cr4 & 0x20) !== 0;
		const matchesAll = (baseVa: number): boolean => {
			for (const [pg, pa] of pages) {
				if (this.pa(ram, cr4, (baseVa + pg * 0x1000) >>> 0) !== pa) return false;
			}
			return true;
		};
		if (!isPae) {
			const pdPa = this.cr3 & ~0xfff;
			for (let pdeI = 0x280; pdeI < 0x3f0; pdeI++) {
				const pdeOff = pdPa + pdeI * 4;
				if (pdeOff + 4 > ram.length) break;
				const pde = rd32(ram, pdeOff);
				if ((pde & 1) === 0 || (pde & 0x80) !== 0) continue;
				const ptPa = pde & ~0xfff;
				if (ptPa + 4096 > ram.length) continue;
				for (let pteI = 0; pteI < 1024; pteI++) {
					const pte = rd32(ram, ptPa + pteI * 4);
					if ((pte & 1) !== 0 && (pte >>> 12) === targetPfn) {
						const pageVa = ((pdeI << 22) | (pteI << 12)) >>> 0;
						const baseVa = (pageVa - samplePg * 0x1000) >>> 0;
						if (baseVa >= 0xa0000000 && matchesAll(baseVa)) return baseVa;
					}
				}
			}
		}
		return 0;
	}

	private findGdiTable(ram: Uint8Array, cr4: number, handles: number[]): number {
		this.gdiTableVa = 0;
		this.gdiTablePages.clear();
		if (ram.length < 64 || (ram.byteOffset & 3) !== 0) return -1;
		const want = new Map<number, number[]>();
		for (const h of handles) {
			const key = ((h >>> 16) & 0xffff) | (5 << 16);
			const idx = h & 0xffff;
			let list = want.get(key);
			if (!list) {
				list = [];
				want.set(key, list);
			}
			if (!list.includes(idx)) list.push(idx);
		}
		const i32 = new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
		const votes = new Map<number, number>();
		const verifiedPages = new Map<number, Map<number, number>>();
		for (let k = 2; k < i32.length; k++) {
			const w = i32[k] & 0xffffff;
			if (((w >>> 16) & 0xff) !== 5) continue;
			const indices = want.get(w);
			if (indices === undefined || i32[k - 2] >= 0) continue;
			const entryPa = (k - 2) << 2;
			const surf = i32[k - 2] >>> 0;
			const entryObj = this.rv(ram, cr4, surf);
			for (const idx of indices) {
				const handle = (((w & 0xffff) << 16) | idx) >>> 0;
				if ((entryPa & 0xfff) === ((idx & 0xff) * 16) && entryObj === handle) {
					const pg = idx >>> 8;
					const pagePa = entryPa & ~0xfff;
					let pageVotes = verifiedPages.get(pg);
					if (!pageVotes) {
						pageVotes = new Map<number, number>();
						verifiedPages.set(pg, pageVotes);
					}
					pageVotes.set(pagePa, (pageVotes.get(pagePa) ?? 0) + 1);
				}
				const base = entryPa - idx * 16;
				if (base >= 0) votes.set(base, (votes.get(base) ?? 0) + 1);
			}
		}
		for (const [pg, pageVotes] of verifiedPages) {
			let bestPage = -1;
			let bestCount = 0;
			for (const [pagePa, n] of pageVotes) {
				if (n > bestCount) {
					bestPage = pagePa;
					bestCount = n;
				}
			}
			if (bestPage >= 0) this.gdiTablePages.set(pg, bestPage);
		}
		this.gdiTableVa = this.findGdiTableVa(ram, cr4, this.gdiTablePages);
		let best = -1;
		let bestVotes = 1;
		for (const [base, n] of votes) {
			if (n > bestVotes) {
				best = base;
				bestVotes = n;
			}
		}
		return best;
	}

	private gdiEntryPa(ram: Uint8Array, cr4: number, handle: number): number {
		const idx = handle & 0xffff;
		if (this.gdiTableVa !== 0) {
			const ent = this.pa(ram, cr4, (this.gdiTableVa + idx * 16) >>> 0);
			if (ent >= 0 && ent + 16 <= ram.length) return ent;
		}
		const pagePa = this.gdiTablePages.get(idx >>> 8);
		if (pagePa !== undefined) {
			const ent = pagePa + (idx & 0xff) * 16;
			if (ent + 16 <= ram.length) return ent;
		}
		if (this.gdiTablePa < 0) return -1;
		const ent = this.gdiTablePa + idx * 16;
		return ent + 16 <= ram.length ? ent : -1;
	}

	// pvScan0, lDelta and height of the bitmap behind HANDLE, read from its SURFOBJ
	private bitmapOf(ram: Uint8Array, cr4: number, handle: number): GuestBitmap | null {
		const ent = this.gdiEntryPa(ram, cr4, handle);
		if (ent < 0) return null;
		if ((rd32(ram, ent + 8) & 0xffffff) !== (((handle >>> 16) & 0xffff) | (5 << 16))) return null;
		const surf = rd32(ram, ent);
		if (surf < 0x80000000 || this.rv(ram, cr4, surf) !== handle >>> 0) return null;
		// SURFOBJ: sizlBitmap {cx, cy}, cjBits, pvBits, pvScan0, lDelta
		for (let o = 0x10; o < 0x60; o += 4) {
			const cx = this.rv(ram, cr4, surf + o);
			const cy = this.rv(ram, cr4, surf + o + 4);
			const cj = this.rv(ram, cr4, surf + o + 8);
			const delta = this.rv(ram, cr4, surf + o + 20) | 0;
			if (cx < 8 || cx > 256 || cy < 8 || cy > 512) continue;
			if (delta === 0 || Math.abs(delta) < cx / 8 || cj !== Math.abs(delta) * cy) continue;
			const scan0 = this.rv(ram, cr4, surf + o + 16);
			if (scan0 < 0x80000000) continue;
			return { scan0, delta, width: cx, height: cy };
		}
		return null;
	}

	// the physical byte of every row of a bitmap, top row first; null while a page is not present
	private bitmapBytes(ram: Uint8Array, cr4: number, bm: GuestBitmap): number[] | null {
		const width = Math.abs(bm.delta);
		const pas: number[] = [];
		for (let y = 0; y < bm.height; y++) {
			let va = (bm.scan0 + y * bm.delta) >>> 0;
			let rem = width;
			while (rem > 0) {
				const p = this.pa(ram, cr4, va);
				if (p < 0) return null;
				const n = Math.min(rem, 0x1000 - (p & 0xfff));
				if (p + n > ram.length) return null;
				for (let k = 0; k < n; k++) pas.push(p + k);
				va = (va + n) >>> 0;
				rem -= n;
			}
		}
		return pas;
	}

	// overwrite a bitmap: rows above SPLIT get A, the rest B; returns what it replaced
	private fill(ram: Uint8Array, cr4: number, bm: GuestBitmap, split: number, a: number, b: number): BlankedBitmap | null {
		const pas = this.bitmapBytes(ram, cr4, bm);
		if (!pas) return null;
		const width = Math.abs(bm.delta);
		const original = new Uint8Array(pas.length);
		pas.forEach((p, i) => {
			original[i] = ram[p];
			ram[p] = Math.floor(i / width) < split ? a : b;
		});
		return { ...bm, original };
	}

	// Makes every system cursor the guest draws invisible (see the top of this class). A cursor
	// that gets new bitmaps later (NT 4.0 reloads the scheme into the same CURSOR objects at
	// logon, SetSystemCursor, a new scheme) is blanked again on a later call. Returns how many
	// cursors are blank.
	blankSystemCursors(ram: Uint8Array, cr4: number): number {
		if (this.tableVa === 0) return 0;
		const L = this.layout;
		const pending: { cur: number; mask: number; color: number }[] = [];
		const seenCur = new Set<number>();
		const enqueueCursor = (cur: number): void => {
			if (cur <= 0 || seenCur.has(cur) || this.cursorId(ram, cr4, cur) <= 0) return;
			seenCur.add(cur);
			const p = this.pa(ram, cr4, cur);
			if (p < 0 || (p & 0xfff) > 0xfc0) return;
			const mask = rd32(ram, p + L.curMask);
			if (this.blanked.get(cur)?.mask === mask) return;
			pending.push({ cur, mask, color: rd32(ram, p + L.curColor) });
		};
		for (let i = 0; i < this.tableCount; i++) {
			enqueueCursor(this.rv(ram, cr4, this.tableVa + i * 8 + 4));
		}
		// Also check the currently active cursor in case it lies outside the contiguous gasyscur prefix.
		if (this.logVa !== 0) {
			const activeLog = this.rv(ram, cr4, this.logVa);
			if (activeLog > 0) enqueueCursor(activeLog);
		}
		if (this.lastLogVa > 0) enqueueCursor(this.lastLogVa);
		if (pending.length > 0 && this.gdiTablePa < 0 && this.gdiTableVa === 0 && this.gdiTablePages.size === 0 && !this.gdiSearched) {
			this.gdiSearched = true;
			this.gdiTablePa = this.findGdiTable(ram, cr4, pending.map((c) => c.mask));
		}
		let changed = false;
		for (const c of pending) {
			const mask = this.bitmapOf(ram, cr4, c.mask);
			if (!mask) continue;
			const saved: BlankedBitmap[] = [];
			let complete = false;
			if (c.color === 0) {
				// monochrome: the AND mask on top of the XOR mask, both cy / 2 rows
				const s = this.fill(ram, cr4, mask, mask.height >> 1, 0xff, 0x00);
				if (s) {
					saved.push(s);
					complete = true;
				}
			} else {
				const color = this.bitmapOf(ram, cr4, c.color);
				const s1 = this.fill(ram, cr4, mask, mask.height, 0xff, 0xff);
				const s2 = color ? this.fill(ram, cr4, color, color.height, 0x00, 0x00) : null;
				if (s1) saved.push(s1);
				if (s2) saved.push(s2);
				complete = Boolean(s1 && s2);
			}
			if (saved.length === 0) continue;
			if (complete) {
				// the old bitmaps of a reloaded cursor are freed, so they are not put back later
				this.blanked.set(c.cur, { mask: c.mask, saved });
			}
			changed = true;
		}
		if (changed) this.forceReshape(ram, cr4);
		return this.blanked.size;
	}

	// GDI draws from its own copy of the pointer shape, taken when win32k last changed it, so a
	// blanked or restored bitmap shows only after win32k's next cursor update. gpcurPhysCurrent
	// NULL makes that update hand GDI the shape again (win32k does the same after a full-screen
	// switch), and a NULL spcurCurrent in gpqCursor makes the queue's next SetCursor, which the
	// next mouse move's WM_SETCURSOR brings, run the update. Only a system cursor is dropped that
	// way: its lock count stays one higher, and system cursors are never freed.
	private forceReshape(ram: Uint8Array, cr4: number): void {
		const L = this.layout;
		if (this.logVa !== 0) {
			if (this.lastName === null) {
				const cur = this.rv(ram, cr4, this.logVa);
				if (cur > 0) {
					const curId = this.cursorId(ram, cr4, cur);
					if (curId > 0) this.lastName = OCR_CURSOR_NAMES[curId] ?? null;
				}
			}
			for (const va of [this.logVa, this.logVa + 4]) {
				const p = this.pa(ram, cr4, va);
				if (p >= 0 && (p & 0xfff) <= 0xffc) ram[p] = ram[p + 1] = ram[p + 2] = ram[p + 3] = 0;
			}
		}
		this.reshapePending = true;
		const gpq = this.rv(ram, cr4, this.asyncVa + L.gpqHint);
		if (gpq <= 0x80000000) return;
		const at = this.pa(ram, cr4, gpq + L.qSpcur);
		if (at < 0 || (at & 0xfff) > 0xffc) return;
		const spcur = rd32(ram, at);
		if (this.cursorId(ram, cr4, spcur) <= 0) return;
		ram[at] = ram[at + 1] = ram[at + 2] = ram[at + 3] = 0;
	}

	// Decode a custom NT cursor bitmap (monochrome AND/XOR or color + AND mask) before blanking it.
	private decodeCustomBitmap(
		ram: Uint8Array,
		cr4: number,
		curVa: number,
		mask: GuestBitmap,
		color: GuestBitmap | null
	): Win16CursorImage | null {
		const mPas = this.bitmapBytes(ram, cr4, mask);
		if (!mPas) return null;
		const mStride = Math.abs(mask.delta);
		const width = mask.width;
		if (color === null) {
			const height = mask.height >> 1;
			if (width <= 0 || height <= 0 || width > 128 || height > 128) return null;
			const rgba = new Uint8Array(width * height * 4);
			const inverts = new Uint8Array(width * height);
			for (let y = 0; y < height; y++) {
				for (let x = 0; x < width; x++) {
					const bit = 7 - (x & 7);
					const and = (ram[mPas[y * mStride + (x >> 3)]] >> bit) & 1;
					const xor = (ram[mPas[(y + height) * mStride + (x >> 3)]] >> bit) & 1;
					if (and && !xor) continue;
					if (and && xor) inverts[y * width + x] = 1;
					const d = (y * width + x) * 4;
					const white = !and && xor;
					rgba[d] = rgba[d + 1] = rgba[d + 2] = white ? 255 : 0;
					rgba[d + 3] = 255;
				}
			}
			return { handle: curVa >>> 0, width, height, hotX: 0, hotY: 0, rgba, inverts };
		}
		const height = mask.height;
		if (width <= 0 || height <= 0 || width > 128 || height > 128) return null;
		const cPas = this.bitmapBytes(ram, cr4, color);
		const cStride = Math.abs(color.delta);
		const cBpp = cStride >= width * 4 ? 4 : cStride >= width * 3 ? 3 : 0;
		const rgba = new Uint8Array(width * height * 4);
		const inverts = new Uint8Array(width * height);
		for (let y = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				const bit = 7 - (x & 7);
				const and = (ram[mPas[y * mStride + (x >> 3)]] >> bit) & 1;
				if (and) continue;
				const d = (y * width + x) * 4;
				if (cPas && cBpp >= 3) {
					const ci = y * cStride + x * cBpp;
					rgba[d] = ram[cPas[ci + 2]];
					rgba[d + 1] = ram[cPas[ci + 1]];
					rgba[d + 2] = ram[cPas[ci]];
				} else {
					rgba[d] = rgba[d + 1] = rgba[d + 2] = 255;
				}
				rgba[d + 3] = 255;
			}
		}
		return { handle: curVa >>> 0, width, height, hotX: 0, hotY: 0, rgba, inverts };
	}

	// Decodes and caches the active custom (non-system) application cursor bitmap, then blanks its
	// AND/XOR/color bitmaps in guest RAM so GDI paints zero cursor pixels into VRAM while the host
	// DOM cursor renders the authentic custom image.
	blankActiveCustomCursor(ram: Uint8Array, cr4: number): Win16CursorImage | null {
		if (this.logVa === 0) return null;
		const cur = this.rv(ram, cr4, this.logVa);
		const targetCur = cur > 0 ? cur : this.lastLogVa;
		if (targetCur <= 0 || this.cursorId(ram, cr4, targetCur) !== 0) return null;
		const p = this.pa(ram, cr4, targetCur);
		if (p < 0 || (p & 0xfff) > 0xfc0) return null;
		const L = this.layout;
		const maskHandle = rd32(ram, p + L.curMask);
		const colorHandle = rd32(ram, p + L.curColor);
		if (maskHandle === 0) return null;
		const cached = this.customCursors.get(targetCur);
		if (cached && cached.mask === maskHandle && this.blanked.get(targetCur)?.mask === maskHandle) {
			return cached.image;
		}
		if (this.gdiTablePa < 0 && this.gdiTableVa === 0 && this.gdiTablePages.size === 0 && !this.gdiSearched) {
			this.gdiSearched = true;
			this.gdiTablePa = this.findGdiTable(ram, cr4, [maskHandle]);
		}
		const mask = this.bitmapOf(ram, cr4, maskHandle);
		if (!mask) return null;
		const color = colorHandle !== 0 ? this.bitmapOf(ram, cr4, colorHandle) : null;
		const image = this.decodeCustomBitmap(ram, cr4, targetCur, mask, color);
		const saved: BlankedBitmap[] = [];
		if (colorHandle === 0) {
			const s = this.fill(ram, cr4, mask, mask.height >> 1, 0xff, 0x00);
			if (s) saved.push(s);
		} else {
			const s1 = this.fill(ram, cr4, mask, mask.height, 0xff, 0xff);
			const s2 = color ? this.fill(ram, cr4, color, color.height, 0x00, 0x00) : null;
			if (s1) saved.push(s1);
			if (s2) saved.push(s2);
		}
		if (saved.length > 0) {
			this.blanked.set(targetCur, { mask: maskHandle, saved });
			this.forceReshape(ram, cr4);
		}
		if (image) {
			this.customCursors.set(targetCur, { mask: maskHandle, image });
		}
		return image;
	}

	// puts the guest's own cursor images back (the host stops drawing the cursor)
	restoreSystemCursors(ram: Uint8Array, cr4: number): void {
		if (this.blanked.size === 0) return;
		for (const { saved } of this.blanked.values()) {
			for (const s of saved) {
				const pas = this.bitmapBytes(ram, cr4, s);
				if (pas) pas.forEach((p, i) => (ram[p] = s.original[i]));
			}
		}
		this.blanked.clear();
		this.customCursors.clear();
		this.forceReshape(ram, cr4);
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
	3685, // Windows 95 (win95.vds.br, odd offset inside USER.EXE data segment)
	3912, // Windows 98 SE (win98.vds.br)
	12104, // Windows ME (winme.vds.br)
];

// Windows 1.x, 2.x and 3.0 run USER in real mode: the word holds a fixed block's segment, or a
// moveable handle, an offset into KERNEL's handle table whose word is the block's current segment
// (found per boot).
export const WIN16_REAL_MODE_CURSOR_OFFSETS: readonly number[] = [
	13687, // Windows 3.0 (win30.vds.br)
	49611, // Windows 1.01 (win101.vds.br)
	36945, // Windows 2.03 (win203.vds.br)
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
	invalidateCodeCache?(): void;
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
	const totalLen = 12 + wb * cy * 2;
	if (p + totalLen > ram.length) return -1;
	// The selector limit must cover the whole shape: a freed or reused selector now describing a
	// smaller object (an icon or heap block) must never be blanked past its end.
	let limit = rd16(ram, desc) | ((ram[desc + 6] & 0x0f) << 16);
	if ((ram[desc + 6] & 0x80) !== 0) limit = limit * 4096 + 0xfff;
	if ((ram[desc + 5] & 0x10) === 0 || limit + 1 < totalLen) return -1;
	// With paging enabled (Win 3.1 386 Enhanced Mode), ensure a CURSORSHAPE that straddles
	// a 4 KiB page boundary maps to physically contiguous RAM so blanking never touches an
	// unrelated physical page.
	if ((cpu.mmu.cr0 & 0x80000000) !== 0 && (base & 0xfff) + totalLen > 0x1000) {
		const nextLin = ((base & ~0xfff) + 0x1000) >>> 0;
		const nextP = linearToPhysical(ram, cpu, nextLin);
		if (nextP !== ((p & ~0xfff) + 0x1000)) return -1;
	}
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
	// Windows 3.0+ stores Planes=1, BitsPixel=1 at +10..+11; Windows 1.x/2.x stores csColor=0x0000.
	const planesOk =
		(ram[p + 10] === 1 && ram[p + 11] === 1) ||
		(ram[p + 10] === 0 && ram[p + 11] === 0);
	if (wb < cx / 8 || wb > cx / 8 + 2 || !planesOk) return false;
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

export interface Win16CursorReadResult {
	handle: number;
	shapePa: number;
	image: Win16CursorImage;
}

// Returns true when the Win16 CURSORSHAPE at shapePa has an all-0xFF AND mask and all-0x00 XOR mask.
export function isWin16CursorShapeBlanked(ram: Uint8Array, shapePa: number): boolean {
	if (!validShapeAt(ram, shapePa)) return false;
	const cy = rd16(ram, shapePa + 6);
	const wb = rd16(ram, shapePa + 8);
	const maskLen = wb * cy;
	const andAt = shapePa + 12;
	const xorAt = andAt + maskLen;
	for (let i = 0; i < maskLen; i++) {
		if (ram[andAt + i] !== 0xff) return false;
	}
	for (let i = 0; i < maskLen; i++) {
		if (ram[xorAt + i] !== 0x00) return false;
	}
	return true;
}

// Overwrites a Win16 CURSORSHAPE's AND mask with 0xFF (100% transparent) and XOR mask with 0x00
// (no invert) in guest RAM so DISPLAY.DRV draws zero cursor pixels into VGA VRAM. Returns a copy
// of the original AND+XOR mask bytes so they can be restored if Pointer Lock disables the host cursor.
export function blankWin16CursorShape(ram: Uint8Array, shapePa: number): Uint8Array | null {
	if (!validShapeAt(ram, shapePa)) return null;
	const cy = rd16(ram, shapePa + 6);
	const wb = rd16(ram, shapePa + 8);
	const maskLen = wb * cy;
	const andAt = shapePa + 12;
	const xorAt = andAt + maskLen;
	const original = ram.slice(andAt, xorAt + maskLen);
	ram.fill(0xff, andAt, xorAt);
	ram.fill(0x00, xorAt, xorAt + maskLen);
	return original;
}

interface SavedWin16Shape {
	header: Uint8Array;
	original: Uint8Array;
	image: Win16CursorImage;
}

function headerMatches(ram: Uint8Array, shapePa: number, header: Uint8Array): boolean {
	if (shapePa < 0 || shapePa + 12 > ram.length) return false;
	for (let i = 0; i < 12; i++) {
		if (ram[shapePa + i] !== header[i]) return false;
	}
	return true;
}

// Builds DISPLAY.DRV's (wb + 1)-byte/row shifted AND+XOR mask for a real-mode Win 1.x/2.x cursor.
function buildDisplayDrvShiftedMask(original: Uint8Array, cy: number, wb: number, shift: number): Uint8Array {
	const stride = wb + 1;
	const maskLen = cy * stride;
	const out = new Uint8Array(maskLen * 2);
	const srcMaskLen = cy * wb;
	const s = shift & 7;
	const invS = 8 - s;
	const leadAnd = s === 0 ? 0 : (0xff << invS) & 0xff;
	const tailAnd = s === 0 ? 0xff : (1 << invS) - 1;
	for (let y = 0; y < cy; y++) {
		const srcAnd = y * wb;
		const dstAnd = y * stride;
		const srcXor = srcMaskLen + srcAnd;
		const dstXor = maskLen + dstAnd;
		let prevAnd = 0xff;
		let prevXor = 0x00;
		for (let i = 0; i < wb; i++) {
			const a = original[srcAnd + i];
			const x = original[srcXor + i];
			if (s === 0) {
				out[dstAnd + i] = a;
				out[dstXor + i] = x;
			} else {
				out[dstAnd + i] = ((i === 0 ? leadAnd : (prevAnd << invS) & 0xff) | (a >>> s)) & 0xff;
				out[dstXor + i] = ((i === 0 ? 0 : (prevXor << invS) & 0xff) | (x >>> s)) & 0xff;
			}
			prevAnd = a;
			prevXor = x;
		}
		out[dstAnd + wb] = s === 0 ? 0xff : (((prevAnd << invS) & 0xff) | tailAnd) & 0xff;
		out[dstXor + wb] = s === 0 ? 0x00 : (prevXor << invS) & 0xff;
	}
	return out;
}

function findRealModeDisplayCursor(
	ram: Uint8Array,
	original: Uint8Array,
	cy: number,
	wb: number,
	shifts: readonly number[]
): number {
	const stride = wb + 1;
	const totalLen = cy * stride * 2;
	const end = Math.min(ram.length, 0xa0000) - totalLen;
	if (end <= 0x500) return -1;
	for (const shift of shifts) {
		const expected = buildDisplayDrvShiftedMask(original, cy, wb, shift);
		const b0 = expected[0];
		const b1 = expected[1];
		const bStride = expected[stride];
		const bXor0 = expected[cy * stride];
		for (let p = 0x500; p <= end; p++) {
			if (ram[p] !== b0 || ram[p + 1] !== b1 || ram[p + stride] !== bStride || ram[p + cy * stride] !== bXor0) {
				continue;
			}
			let ok = true;
			for (let i = 2; i < totalLen; i++) {
				if (ram[p + i] !== expected[i]) {
					ok = false;
					break;
				}
			}
			if (ok) return p;
		}
	}
	return -1;
}

export interface DisplayEntryAddr {
	seg: number;
	off: number;
	pa: number;
	segBase: number;
	segLimit: number;
	neSegLen: number;
}

const enum DisplayPatchStage {
	Restored = 0,
	ArmedHide = 1,
	Locked = 2,
}

interface Win16DisplayCursorPatch {
	setCursor: DisplayEntryAddr;
	moveCursor: DisplayEntryAddr;
	checkCursor: DisplayEntryAddr;
	setOrig: Uint8Array;
	setJmp: Uint8Array;
	trampolinePa: number;
	trampolineBytes: Uint8Array;
	// Optional 1-byte inline JZ->JMP patch inside SetCursor (`lds si,[bp+6]; mov ax,ds; or ax,si; jz`)
	// when DISPLAY.DRV's CS has zero trailing slack (e.g. real-mode Windows 2.03 VGA.DRV).
	setJzPa: number;
	moveOrig: Uint8Array;
	moveStub: Uint8Array;
	movePrebaked: boolean;
	checkOrig: number;
	checkPrebaked: boolean;
	armX: number;
	armY: number;
	stage: DisplayPatchStage;
}

const MAX_WIN16_DISPLAY_SCAN_FAILURES = 8;

// push bp; mov bp, sp; push ax; xor ax, ax; mov [bp+6], ax; mov [bp+8], ax; pop ax; pop bp
// Keep push ax / pop ax inside the bp frame so [bp+6] and [bp+8] still point to lpCursorShape.
const TRAMP_NULL_ARGS = new Uint8Array([
	0x55,
	0x89, 0xe5,
	0x50,
	0x31, 0xc0,
	0x89, 0x46, 0x06,
	0x89, 0x46, 0x08,
	0x58,
	0x5d,
]);

function readI16(ram: Uint8Array, pa: number): number {
	const u = ram[pa] | (ram[pa + 1] << 8);
	return u >= 0x8000 ? u - 0x10000 : u;
}

function bytesEqual(ram: Uint8Array, pa: number, expected: Uint8Array): boolean {
	if (pa < 0 || pa + expected.length > ram.length) return false;
	for (let i = 0; i < expected.length; i++) {
		if (ram[pa + i] !== expected[i]) return false;
	}
	return true;
}

function win16RangesOverlap(aStart: number, aLen: number, bStart: number, bLen: number): boolean {
	if (aLen < 0 || bLen < 0) return true;
	const aEnd = aStart + aLen;
	const bEnd = bStart + bLen;
	return aStart < bEnd && bStart < aEnd;
}

function isDisplayPatchIntact(patch: Win16DisplayCursorPatch, ram: Uint8Array): boolean {
	if (patch.checkCursor.pa < 0 || patch.checkCursor.pa >= ram.length || ram[patch.checkCursor.pa] !== 0xcb) {
		return false;
	}
	if (!bytesEqual(ram, patch.moveCursor.pa, patch.moveStub)) {
		return false;
	}
	if (patch.setJmp.length > 0) {
		if (!bytesEqual(ram, patch.setCursor.pa, patch.setJmp)) {
			return false;
		}
		if (patch.trampolinePa <= 0 || !bytesEqual(ram, patch.trampolinePa, patch.trampolineBytes)) {
			return false;
		}
	} else if (patch.setJzPa >= 0) {
		if (patch.setJzPa >= ram.length || ram[patch.setJzPa] !== 0xeb) {
			return false;
		}
	}
	return true;
}

function win16SelDesc(
	ram: Uint8Array,
	cpu: Win16CpuLike,
	sel: number
): { base: number; limit: number } | null {
	if ((cpu.mmu.cr0 & 1) === 0) return { base: (sel << 4) >>> 0, limit: 0xffff };
	if ((sel & 4) === 0 || sel === 0 || sel === 0xffff) return null;
	const desc = linearToPhysical(ram, cpu, ((cpu.ldtr.base >>> 0) + ((sel | 1) & ~7)) >>> 0);
	if (desc < 0 || desc + 8 > ram.length || (ram[desc + 5] & 0x80) === 0) return null;
	const base = (rd16(ram, desc + 2) | (ram[desc + 4] << 16) | (ram[desc + 7] << 24)) >>> 0;
	const limLo = rd16(ram, desc);
	const limHi = ram[desc + 6] & 0x0f;
	const rawLim = (limLo | (limHi << 16)) >>> 0;
	const limit = (ram[desc + 6] & 0x80) !== 0 ? ((rawLim << 12) | 0xfff) >>> 0 : rawLim;
	return { base, limit };
}

function win16ModrmLen(ram: Uint8Array, off: number, end: number): number {
	if (off >= end) return -1;
	const modrm = ram[off];
	const m = modrm >>> 6;
	const rm = modrm & 7;
	let len: number;
	if (m === 0 && rm === 6) len = 3;
	else if (m === 0 || m === 3) len = 1;
	else if (m === 1) len = 2;
	else if (m === 2) len = 3;
	else return -1;
	return off + len <= end ? len : -1;
}

// Decodes complete, position-independent 16-bit prologue instructions starting at ram[start]
// until at least 3 bytes are covered (enough for JMP rel16). Returns -1 on any relative branch,
// IP-relative instruction, prefix, or unrecognized opcode.
function decodeWin16PrologueLen(ram: Uint8Array, start: number, end: number): number {
	const MIN_LEN = 3;
	const MAX_LEN = 8;
	let pos = 0;
	const avail = end - start;
	while (pos < MIN_LEN) {
		if (pos >= avail) return -1;
		const op = ram[start + pos];
		let step: number;
		if (op >= 0xb8 && op <= 0xbf) {
			step = 3;
		} else if (op >= 0xb0 && op <= 0xb7) {
			step = 2;
		} else if (
			(op >= 0x40 && op <= 0x5f) ||
			op === 0x06 ||
			op === 0x0e ||
			op === 0x16 ||
			op === 0x1e ||
			op === 0x90 ||
			op === 0x9c ||
			op === 0xfa ||
			op === 0xfb ||
			op === 0xfc
		) {
			step = 1;
		} else if (
			op === 0x89 ||
			op === 0x8b ||
			op === 0x8e ||
			op === 0x8c ||
			op === 0x31 ||
			op === 0x33
		) {
			const mlen = win16ModrmLen(ram, start + pos + 1, end);
			if (mlen < 0) return -1;
			step = 1 + mlen;
		} else if (op === 0x83) {
			const mlen = win16ModrmLen(ram, start + pos + 1, end);
			if (mlen < 0) return -1;
			step = 2 + mlen;
		} else {
			return -1;
		}
		pos += step;
		if (pos > avail || pos > MAX_LEN) return -1;
	}
	return pos;
}

function win16LinRangeContigPa(
	ram: Uint8Array,
	cpu: Win16CpuLike,
	linStart: number,
	len: number
): number {
	if (len <= 0) return -1;
	const pa0 = linearToPhysical(ram, cpu, linStart >>> 0);
	if (pa0 < 0 || pa0 + len > ram.length) return -1;
	for (let i = 1; i < len; i++) {
		const pa = linearToPhysical(ram, cpu, (linStart + i) >>> 0);
		if (pa !== pa0 + i) return -1;
	}
	return pa0;
}

export interface SetCursorTrampolinePlan {
	setOrig: Uint8Array;
	setJmp: Uint8Array;
	trampolinePa: number;
	trampolineBytes: Uint8Array;
}

// Builds a JMP rel16 (0xE9) patch at SetCursor targeting a trampoline placed strictly in
// DISPLAY.DRV's own CS trailing slack (neSegLen..=segLimit).
export function planWin16SetCursorTrampoline(
	ram: Uint8Array,
	cpu: Win16CpuLike,
	setCursor: DisplayEntryAddr,
	moveCursor: DisplayEntryAddr,
	checkCursor: DisplayEntryAddr
): SetCursorTrampolinePlan | null {
	if (setCursor.neSegLen === 0 || setCursor.neSegLen >= 0x10000 || setCursor.segLimit >= 0x10000) {
		return null;
	}
	const segEnd = setCursor.segLimit + 1;
	const trampOff = setCursor.neSegLen;
	if (trampOff >= segEnd) {
		return null;
	}
	const slackLen = segEnd - trampOff;
	const trampLin = (setCursor.segBase + trampOff) >>> 0;
	const trampolinePa = win16LinRangeContigPa(ram, cpu, trampLin, slackLen);
	if (trampolinePa < 0) return null;

	// Adopt an already-installed TRAMP_NULL_ARGS trampoline baked into a snapshot.
	if (slackLen >= TRAMP_NULL_ARGS.length + 6 && bytesEqual(ram, trampolinePa, TRAMP_NULL_ARGS)) {
		const setLin = (setCursor.segBase + setCursor.off) >>> 0;
		const probePa = win16LinRangeContigPa(ram, cpu, setLin, 6);
		if (probePa >= 0) {
			const prefixLen = ram[probePa] === 0xb8 && ram[probePa + 3] === 0xe9 ? 3 : 0;
			const relFwdWant = trampOff - (setCursor.off + prefixLen + 3);
			if (
				ram[probePa + prefixLen] === 0xe9 &&
				readI16(ram, probePa + prefixLen + 1) === relFwdWant
			) {
				for (let dispLen = 3; dispLen <= 11; dispLen++) {
					const tlen = TRAMP_NULL_ARGS.length + dispLen + 3;
					if (tlen > slackLen) break;
					const jmpAt = trampolinePa + TRAMP_NULL_ARGS.length + dispLen;
					const wantBack = setCursor.off + prefixLen + dispLen - (trampOff + tlen);
					if (ram[jmpAt] === 0xe9 && readI16(ram, jmpAt + 1) === wantBack) {
						let tailClean = true;
						for (let k = trampolinePa + tlen; k < trampolinePa + slackLen; k++) {
							if (ram[k] !== 0x00 && ram[k] !== 0x90) {
								tailClean = false;
								break;
							}
						}
						if (tailClean) {
							const setOrig = new Uint8Array(prefixLen + dispLen);
							setOrig.set(ram.subarray(probePa, probePa + prefixLen), 0);
							setOrig.set(ram.subarray(trampolinePa + TRAMP_NULL_ARGS.length, jmpAt), prefixLen);
							const setJmp = ram.slice(probePa, probePa + prefixLen + dispLen);
							const trampolineBytes = ram.slice(trampolinePa, trampolinePa + tlen);
							return { setOrig, setJmp, trampolinePa, trampolineBytes };
						}
					}
				}
			}
		}
	}

	// Decode complete displaced prologue instructions at SetCursor.
	// Win 3.1 SVGA256.DRV reads the DGROUP selector immediate straight out of SetCursor's
	// leading `mov ax, 0x0497`, so preserve a leading B8 <imm16> instruction intact.
	const probeLen = Math.min(11, Math.max(0, segEnd - setCursor.off));
	const setLin = (setCursor.segBase + setCursor.off) >>> 0;
	const probePa = win16LinRangeContigPa(ram, cpu, setLin, probeLen);
	if (probePa < 0) return null;

	let prefixLen = 0;
	let displacedLen = -1;
	if (probeLen >= 6 && ram[probePa] === 0xb8) {
		const tailLen = decodeWin16PrologueLen(ram, probePa + 3, probePa + probeLen);
		if (tailLen >= 0) {
			prefixLen = 3;
			displacedLen = tailLen;
		} else {
			displacedLen = decodeWin16PrologueLen(ram, probePa, probePa + probeLen);
		}
	} else {
		displacedLen = decodeWin16PrologueLen(ram, probePa, probePa + probeLen);
	}
	if (displacedLen < 0) return null;

	const totalLen = prefixLen + displacedLen;
	const setOrig = ram.slice(probePa, probePa + totalLen);
	const displaced = setOrig.subarray(prefixLen);

	const trampLen = TRAMP_NULL_ARGS.length + displaced.length + 3;
	const trampEnd = trampOff + trampLen;
	if (trampEnd > segEnd) return null;

	// Refuse if any known export in the same CS overlaps the slack slot.
	for (const entry of [setCursor, moveCursor, checkCursor]) {
		if (entry.seg === setCursor.seg && entry.off >= trampOff && entry.off < trampEnd) {
			return null;
		}
	}

	const relFwd = trampOff - (setCursor.off + prefixLen + 3);
	const resumeOff = setCursor.off + totalLen;
	const relBack = resumeOff - trampEnd;
	if (relFwd < -32768 || relFwd > 32767 || relBack < -32768 || relBack > 32767) {
		return null;
	}

	// Verify the entire trailing slack region is strictly 0x00 or 0x90.
	for (let k = trampolinePa; k < trampolinePa + slackLen; k++) {
		if (ram[k] !== 0x00 && ram[k] !== 0x90) {
			return null;
		}
	}

	const trampolineBytes = new Uint8Array(trampLen);
	trampolineBytes.set(TRAMP_NULL_ARGS, 0);
	trampolineBytes.set(displaced, TRAMP_NULL_ARGS.length);
	const jmpOff = TRAMP_NULL_ARGS.length + displaced.length;
	trampolineBytes[jmpOff] = 0xe9;
	trampolineBytes[jmpOff + 1] = relBack & 0xff;
	trampolineBytes[jmpOff + 2] = (relBack >>> 8) & 0xff;

	const setJmp = new Uint8Array(totalLen);
	setJmp.fill(0x90);
	setJmp.set(setOrig.subarray(0, prefixLen), 0);
	setJmp[prefixLen] = 0xe9;
	setJmp[prefixLen + 1] = relFwd & 0xff;
	setJmp[prefixLen + 2] = (relFwd >>> 8) & 0xff;

	return { setOrig, setJmp, trampolinePa, trampolineBytes };
}

// Scans inside SetCursor (first 96 bytes) for the canonical Win16 real-mode NULL-pointer check:
// `lds si, [bp+6]; mov ax, ds; or ax, si; jz skip_load`.
function findWin16SetCursorNullJz(
	ram: Uint8Array,
	cpu: Win16CpuLike,
	setCursor: DisplayEntryAddr
): number {
	const pat = [0xc5, 0x76, 0x06, 0x8c, 0xd8, 0x0b, 0xc6, 0x74];
	const maxScan = Math.min(96, Math.max(0, setCursor.segLimit + 1 - setCursor.off));
	if (maxScan < pat.length + 1) return -1;
	const setLin = (setCursor.segBase + setCursor.off) >>> 0;
	const basePa = win16LinRangeContigPa(ram, cpu, setLin, maxScan);
	if (basePa < 0) return -1;
	for (let i = 0; i <= maxScan - pat.length - 1; i++) {
		let match = true;
		for (let j = 0; j < pat.length; j++) {
			if (ram[basePa + i + j] !== pat[j]) {
				match = false;
				break;
			}
		}
		if (match) {
			const rel = ram[basePa + i + pat.length];
			if (rel > 0 && rel < 0x60) {
				return basePa + i + pat.length - 1;
			}
		}
	}
	return -1;
}

function buildWin16MoveStub(setCursor: DisplayEntryAddr, moveCursor: DisplayEntryAddr): Uint8Array {
	const stub = new Uint8Array(17);
	// PUSH BP; MOV BP, SP; XOR AX, AX; MOV [BP+6], AX; MOV [BP+8], AX; POP BP
	stub[0] = 0x55;
	stub[1] = 0x89;
	stub[2] = 0xe5;
	stub[3] = 0x31;
	stub[4] = 0xc0;
	stub[5] = 0x89;
	stub[6] = 0x46;
	stub[7] = 0x06;
	stub[8] = 0x89;
	stub[9] = 0x46;
	stub[10] = 0x08;
	stub[11] = 0x5d;
	if (setCursor.seg === moveCursor.seg) {
		const rel = (setCursor.off - ((moveCursor.off + 15) & 0xffff)) & 0xffff;
		stub[12] = 0xe9;
		stub[13] = rel & 0xff;
		stub[14] = (rel >>> 8) & 0xff;
		return stub.subarray(0, 15);
	}
	stub[12] = 0xea;
	stub[13] = setCursor.off & 0xff;
	stub[14] = (setCursor.off >>> 8) & 0xff;
	stub[15] = setCursor.seg & 0xff;
	stub[16] = (setCursor.seg >>> 8) & 0xff;
	return stub;
}

function findWin16DisplayCursorEntries(
	ram: Uint8Array,
	cpu: Win16CpuLike
): { setCursor: DisplayEntryAddr; moveCursor: DisplayEntryAddr; checkCursor: DisplayEntryAddr } | null {
	const prot = (cpu.mmu.cr0 & 1) !== 0;
	const scanEnd = Math.min(ram.length, 0x04000000) - 72;
	if (scanEnd <= 0x1000) return null;

	const pageSize = 4096;
	for (let pageBase = 0x1000; pageBase < scanEnd; pageBase += pageSize) {
		const pageEnd = Math.min(pageBase + pageSize, scanEnd);
		let anyNonZero = false;
		for (let k = pageBase; k < pageEnd; k++) {
			if (ram[k] !== 0) {
				anyNonZero = true;
				break;
			}
		}
		if (!anyNonZero) continue;
		for (let p = pageBase; p < pageEnd; p++) {
			if (
				ram[p] !== 0x07 ||
				ram[p + 1] !== 0x44 || // 'D'
				ram[p + 2] !== 0x49 || // 'I'
				ram[p + 3] !== 0x53 || // 'S'
				ram[p + 4] !== 0x50 || // 'P'
				ram[p + 5] !== 0x4c || // 'L'
				ram[p + 6] !== 0x41 || // 'A'
				ram[p + 7] !== 0x59    // 'Y'
			) {
				continue;
			}
			const maxBack = Math.min(p, 0x2000);
			for (let back = 0x40; back <= maxBack; back++) {
				const ne = p - back;
				if (ram[ne] !== 0x4e || ram[ne + 1] !== 0x45 || rd16(ram, ne + 0x26) !== back) continue;
				const entOff = rd16(ram, ne + 0x04);
				const segCnt = rd16(ram, ne + 0x1c);
				const segOff = rd16(ram, ne + 0x22);
				if (segCnt === 0 || segCnt > 64 || ne + entOff + 6 > ram.length || ne + segOff + segCnt * 10 > ram.length) {
					continue;
				}
				let ord102: DisplayEntryAddr | null = null;
				let ord103: DisplayEntryAddr | null = null;
				let ord104: DisplayEntryAddr | null = null;

				if (prot && rd16(ram, ne + entOff) === 0) {
					let bOff = entOff;
					let hops = 0;
					while (bOff !== 0 && ne + bOff + 6 <= ram.length && hops < 64) {
						const first = rd16(ram, ne + bOff);
						const last = rd16(ram, ne + bOff + 2);
						const next = rd16(ram, ne + bOff + 4);
						if (last > first && last <= 512) {
							for (let ord = first + 1; ord <= last; ord++) {
								const e = ne + bOff + 6 + (ord - first - 1) * 5;
								if (e + 5 > ram.length) break;
								if (ord === 102 || ord === 103 || ord === 104) {
									const segNo = ram[e + 2];
									const off = rd16(ram, e + 3);
									if (segNo >= 1 && segNo <= segCnt) {
										const segEnt = ne + segOff + (segNo - 1) * 10;
										const rawLen = rd16(ram, segEnt + 2);
										const neSegLen = rawLen === 0 ? 0x10000 : rawLen;
										const sel = rd16(ram, segEnt + 8);
										const desc = win16SelDesc(ram, cpu, sel);
										if (desc && off <= desc.limit) {
											const cpa = linearToPhysical(ram, cpu, (desc.base + off) >>> 0);
											if (cpa >= 0 && cpa + 17 <= ram.length) {
												const ea: DisplayEntryAddr = {
													seg: sel,
													off,
													pa: cpa,
													segBase: desc.base,
													segLimit: desc.limit,
													neSegLen,
												};
												if (ord === 102) ord102 = ea;
												else if (ord === 103) ord103 = ea;
												else ord104 = ea;
											}
										}
									}
								}
							}
						}
						bOff = next;
						hops++;
					}
				} else if (!prot) {
					let cur = ne + entOff;
					let ord = 1;
					while (cur + 2 <= ram.length && ord <= 120) {
						const count = ram[cur];
						const segInd = ram[cur + 1];
						cur += 2;
						if (count === 0) break;
						if (segInd === 0) {
							ord += count;
							continue;
						}
						for (let i = 0; i < count; i++) {
							let ea: DisplayEntryAddr | null = null;
							if (segInd === 0xff) {
								if (cur + 6 > ram.length) break;
								if (cur + 11 <= ram.length && ram[cur + 1] === 0x2e && ram[cur + 2] === 0xd0) {
									if (ram[cur + 6] === 0xea) {
										const off = rd16(ram, cur + 7);
										const seg = rd16(ram, cur + 9);
										const base = (seg * 16) >>> 0;
										ea = { seg, off, pa: base + off, segBase: base, segLimit: 0xffff, neSegLen: 0x10000 };
									}
									cur += 11;
								} else {
									const segNo = ram[cur + 3];
									const off = rd16(ram, cur + 4);
									cur += 6;
									if (segNo >= 1 && segNo <= segCnt) {
										const segEnt = ne + segOff + (segNo - 1) * 10;
										const rawLen = rd16(ram, segEnt + 2);
										const neSegLen = rawLen === 0 ? 0x10000 : rawLen;
										const seg = rd16(ram, segEnt + 8);
										const base = (seg * 16) >>> 0;
										ea = {
											seg,
											off,
											pa: base + off,
											segBase: base,
											segLimit: Math.max(0, neSegLen - 1),
											neSegLen,
										};
									}
								}
							} else if (segInd === 0xfe) {
								cur += 3;
							} else {
								if (cur + 3 > ram.length) break;
								const off = rd16(ram, cur + 1);
								cur += 3;
								if (segInd >= 1 && segInd <= segCnt) {
									const segEnt = ne + segOff + (segInd - 1) * 10;
									const rawLen = rd16(ram, segEnt + 2);
									const neSegLen = rawLen === 0 ? 0x10000 : rawLen;
									const seg = rd16(ram, segEnt + 8);
									const base = (seg * 16) >>> 0;
									let arenaBytes = neSegLen;
									if (base >= 16 && base <= ram.length) {
										const ah = base - 16;
										if (ram[ah] === 0x4d || ram[ah] === 0x5a) {
											const sz = rd16(ram, ah + 3) * 16;
											if (sz > neSegLen && sz <= 0x10000) arenaBytes = sz;
										}
									}
									ea = {
										seg,
										off,
										pa: base + off,
										segBase: base,
										segLimit: Math.max(0, arenaBytes - 1),
										neSegLen,
									};
								}
							}
							if (ea && ea.pa + 17 <= ram.length) {
								if (ord === 102) ord102 = ea;
								else if (ord === 103) ord103 = ea;
								else if (ord === 104) ord104 = ea;
							}
							ord++;
						}
					}
				}

				if (ord102 && ord103 && ord104) {
					return { setCursor: ord102, moveCursor: ord103, checkCursor: ord104 };
				}
			}
		}
	}
	return null;
}

export class Win16GuestCursorState {
	private offset: number | null = null;
	private handleTable = -1;
	private cursorBlockHandle = -1;
	private inBlockOffset = -1;
	// Keyed by shapePa: original AND+XOR bytes and decoded image before blanking in guest RAM.
	private readonly savedShapes = new Map<number, SavedWin16Shape>();
	// Keyed by `${handle}:${shapePa}`: decoded real cursor image for host DOM rendering.
	private readonly cachedImages = new Map<string, Win16CursorImage>();
	// Real-mode DISPLAY.DRV live shifted cursor copy (cur_and_mask + cur_xor_mask).
	private realModeDisplayCursor: { pa: number; maskLen: number; original: Uint8Array } | null = null;
	private displayPatch: Win16DisplayCursorPatch | null = null;
	private displayScanFailures = 0;
	private displayScanCtx: string | null = null;

	reset(): void {
		this.offset = null;
		this.handleTable = -1;
		this.cursorBlockHandle = -1;
		this.inBlockOffset = -1;
		this.savedShapes.clear();
		this.cachedImages.clear();
		this.realModeDisplayCursor = null;
		this.displayPatch = null;
		this.displayScanFailures = 0;
		this.displayScanCtx = null;
	}

	private restoreDisplayDrv(ram: Uint8Array, cpu?: Win16CpuLike): boolean {
		const patch = this.displayPatch;
		this.displayPatch = null;
		this.displayScanFailures = 0;
		this.displayScanCtx = null;
		if (!patch || patch.stage === DisplayPatchStage.Restored) return false;
		let dirty = false;
		// Restore SetCursor entry before zeroing the trampoline so no caller can jump into zeros.
		if (
			patch.setJmp.length > 0 &&
			patch.setCursor.pa >= 0 &&
			patch.setCursor.pa + patch.setOrig.length <= ram.length &&
			bytesEqual(ram, patch.setCursor.pa, patch.setJmp)
		) {
			ram.set(patch.setOrig, patch.setCursor.pa);
			dirty = true;
		}
		if (patch.setJzPa >= 0 && patch.setJzPa < ram.length && ram[patch.setJzPa] === 0xeb) {
			ram[patch.setJzPa] = 0x74;
			dirty = true;
		}
		if (
			patch.trampolinePa > 0 &&
			patch.trampolineBytes.length > 0 &&
			bytesEqual(ram, patch.trampolinePa, patch.trampolineBytes)
		) {
			ram.fill(0x00, patch.trampolinePa, patch.trampolinePa + patch.trampolineBytes.length);
			dirty = true;
		}
		let restoredAny = !patch.movePrebaked && !patch.checkPrebaked;
		if (
			!patch.movePrebaked &&
			patch.moveCursor.pa >= 0 &&
			patch.moveCursor.pa + patch.moveOrig.length <= ram.length &&
			bytesEqual(ram, patch.moveCursor.pa, patch.moveStub)
		) {
			ram.set(patch.moveOrig, patch.moveCursor.pa);
			dirty = true;
			restoredAny = true;
		}
		if (
			!patch.checkPrebaked &&
			patch.checkCursor.pa >= 0 &&
			patch.checkCursor.pa < ram.length &&
			ram[patch.checkCursor.pa] === 0xcb
		) {
			ram[patch.checkCursor.pa] = patch.checkOrig;
			dirty = true;
			restoredAny = true;
		}
		patch.stage = DisplayPatchStage.Restored;
		if (dirty) {
			cpu?.invalidateCodeCache?.();
		}
		return restoredAny;
	}

	private syncDisplayDrv(ram: Uint8Array, cpu: Win16CpuLike, ptCursorPa: number, active: boolean): boolean {
		if (!active) {
			this.restoreDisplayDrv(ram, cpu);
			return false;
		}
		const scanCtx = `${cpu.ldtr.base >>> 0}:${cpu.mmu.cr0 >>> 0}`;
		if (this.displayScanCtx !== scanCtx) {
			this.displayScanCtx = scanCtx;
			this.displayScanFailures = 0;
		}

		// Detect drift if DISPLAY.DRV was reloaded, discarded, or relocated while patched.
		// Retain the prior patch record briefly so a partial drift preserves the true original
		// bytes of any entry that still holds our stub.
		let prevPatch: Win16DisplayCursorPatch | null = null;
		if (
			this.displayPatch &&
			this.displayPatch.stage !== DisplayPatchStage.Restored &&
			!isDisplayPatchIntact(this.displayPatch, ram)
		) {
			this.displayScanFailures = 0;
			prevPatch = this.displayPatch;
			this.displayPatch = null;
		}

		if (!this.displayPatch && this.displayScanFailures < MAX_WIN16_DISPLAY_SCAN_FAILURES) {
			const entries = findWin16DisplayCursorEntries(ram, cpu);
			if (entries) {
				const { setCursor, moveCursor, checkCursor } = entries;
				const moveStub = buildWin16MoveStub(setCursor, moveCursor);
				const moveLen = moveStub.length;
				const moveEndOff = moveCursor.off + moveLen;
				const moveSegOk =
					moveEndOff <= moveCursor.segLimit + 1 &&
					(moveCursor.neSegLen === 0 ||
						moveCursor.neSegLen >= 0x10000 ||
						moveEndOff <= moveCursor.neSegLen);
				const checkSegOk = checkCursor.off <= checkCursor.segLimit;
				const moveLin = (moveCursor.segBase + moveCursor.off) >>> 0;
				const checkLin = (checkCursor.segBase + checkCursor.off) >>> 0;
				const moveContigOk = win16LinRangeContigPa(ram, cpu, moveLin, moveLen) === moveCursor.pa;
				const checkContigOk = linearToPhysical(ram, cpu, checkLin) === checkCursor.pa;
				const boundsOk =
					setCursor.pa >= 0 &&
					setCursor.pa + 3 <= ram.length &&
					moveCursor.pa >= 0 &&
					moveCursor.pa + moveLen <= ram.length &&
					checkCursor.pa >= 0 &&
					checkCursor.pa < ram.length;

				if (!boundsOk || !moveSegOk || !checkSegOk || !moveContigOk || !checkContigOk) {
					this.displayScanFailures++;
					return false;
				}

				let moveOrig: Uint8Array;
				let movePrebaked: boolean;
				if (
					prevPatch &&
					prevPatch.moveCursor.pa === moveCursor.pa &&
					prevPatch.moveStub.length === moveLen &&
					bytesEqual(ram, moveCursor.pa, prevPatch.moveStub)
				) {
					moveOrig = prevPatch.moveOrig;
					movePrebaked = prevPatch.movePrebaked;
				} else {
					moveOrig = ram.slice(moveCursor.pa, moveCursor.pa + moveLen);
					movePrebaked = bytesEqual(ram, moveCursor.pa, moveStub);
				}

				let checkOrig: number;
				let checkPrebaked: boolean;
				if (
					prevPatch &&
					prevPatch.checkCursor.pa === checkCursor.pa &&
					ram[checkCursor.pa] === 0xcb
				) {
					checkOrig = prevPatch.checkOrig;
					checkPrebaked = prevPatch.checkPrebaked;
				} else {
					checkOrig = ram[checkCursor.pa];
					checkPrebaked = checkOrig === 0xcb;
				}

				let setOrig: Uint8Array;
				let setJmp: Uint8Array;
				let trampolinePa: number;
				let trampolineBytes: Uint8Array;
				if (
					prevPatch &&
					prevPatch.setCursor.pa === setCursor.pa &&
					prevPatch.setJmp.length > 0 &&
					bytesEqual(ram, setCursor.pa, prevPatch.setJmp)
				) {
					setOrig = prevPatch.setOrig;
					setJmp = prevPatch.setJmp;
					trampolinePa = prevPatch.trampolinePa;
					trampolineBytes = prevPatch.trampolineBytes;
				} else {
					const plan = planWin16SetCursorTrampoline(ram, cpu, setCursor, moveCursor, checkCursor);
					if (plan) {
						setOrig = plan.setOrig;
						setJmp = plan.setJmp;
						trampolinePa = plan.trampolinePa;
						trampolineBytes = plan.trampolineBytes;
					} else {
						setOrig = new Uint8Array(0);
						setJmp = new Uint8Array(0);
						trampolinePa = 0;
						trampolineBytes = new Uint8Array(0);
					}
				}

				let setJzPa = -1;
				if (setJmp.length === 0) {
					if (
						prevPatch &&
						prevPatch.setCursor.pa === setCursor.pa &&
						prevPatch.setJzPa >= 0 &&
						prevPatch.setJzPa < ram.length &&
						ram[prevPatch.setJzPa] === 0xeb
					) {
						setJzPa = prevPatch.setJzPa;
					} else {
						setJzPa = findWin16SetCursorNullJz(ram, cpu, setCursor);
					}
				}

				const setCheckLen = Math.max(setJmp.length, 3);
				const physOverlap =
					win16RangesOverlap(moveCursor.pa, moveLen, checkCursor.pa, 1) ||
					win16RangesOverlap(moveCursor.pa, moveLen, setCursor.pa, setCheckLen) ||
					win16RangesOverlap(setCursor.pa, setCheckLen, checkCursor.pa, 1) ||
					(trampolinePa > 0 &&
						trampolineBytes.length > 0 &&
						(win16RangesOverlap(moveCursor.pa, moveLen, trampolinePa, trampolineBytes.length) ||
							win16RangesOverlap(checkCursor.pa, 1, trampolinePa, trampolineBytes.length) ||
							win16RangesOverlap(setCursor.pa, setCheckLen, trampolinePa, trampolineBytes.length)));
				const segOverlap =
					(moveCursor.seg === checkCursor.seg &&
						win16RangesOverlap(moveCursor.off, moveLen, checkCursor.off, 1)) ||
					(moveCursor.seg === setCursor.seg &&
						win16RangesOverlap(moveCursor.off, moveLen, setCursor.off, setCheckLen)) ||
					(setCursor.seg === checkCursor.seg &&
						win16RangesOverlap(setCursor.off, setCheckLen, checkCursor.off, 1));
				if (physOverlap || segOverlap) {
					this.displayScanFailures++;
					return false;
				}

				// Zero an abandoned trampoline only if it still matches our prior bytes.
				if (
					prevPatch &&
					prevPatch.trampolinePa > 0 &&
					prevPatch.trampolinePa !== trampolinePa &&
					prevPatch.trampolineBytes.length > 0 &&
					bytesEqual(ram, prevPatch.trampolinePa, prevPatch.trampolineBytes)
				) {
					ram.fill(0x00, prevPatch.trampolinePa, prevPatch.trampolinePa + prevPatch.trampolineBytes.length);
					cpu.invalidateCodeCache?.();
				}

				this.displayPatch = {
					setCursor,
					moveCursor,
					checkCursor,
					setOrig,
					setJmp,
					trampolinePa,
					trampolineBytes,
					setJzPa,
					moveOrig,
					moveStub,
					movePrebaked,
					checkOrig,
					checkPrebaked,
					armX: 0,
					armY: 0,
					stage: DisplayPatchStage.Restored,
				};
			} else {
				this.displayScanFailures++;
			}
		}

		const patch = this.displayPatch;
		if (!patch) return false;
		const curX = ptCursorPa >= 0 && ptCursorPa + 4 <= ram.length ? rd16(ram, ptCursorPa) : 0;
		const curY = ptCursorPa >= 0 && ptCursorPa + 4 <= ram.length ? rd16(ram, ptCursorPa + 2) : 0;

		if (patch.stage === DisplayPatchStage.Restored) {
			let dirty = false;
			if (ram[patch.checkCursor.pa] !== 0xcb) {
				ram[patch.checkCursor.pa] = 0xcb;
				dirty = true;
			}
			for (let i = 0; i < patch.moveStub.length; i++) {
				if (ram[patch.moveCursor.pa + i] !== patch.moveStub[i]) {
					ram[patch.moveCursor.pa + i] = patch.moveStub[i];
					dirty = true;
				}
			}
			// Write trampoline body before installing the SetCursor JMP rel16.
			if (patch.trampolinePa > 0 && patch.setJmp.length > 0) {
				ram.set(patch.trampolineBytes, patch.trampolinePa);
				ram.set(patch.setJmp, patch.setCursor.pa);
				patch.stage = DisplayPatchStage.Locked;
				dirty = true;
			} else if (patch.setJzPa >= 0) {
				if (patch.setJzPa < ram.length && ram[patch.setJzPa] !== 0xeb) {
					ram[patch.setJzPa] = 0xeb;
					dirty = true;
				}
				patch.stage = DisplayPatchStage.Locked;
			} else {
				patch.stage = DisplayPatchStage.ArmedHide;
			}
			patch.armX = curX;
			patch.armY = curY;
			if (dirty) {
				cpu.invalidateCodeCache?.();
			}
		}
		return true;
	}

	isDisplayPatched(): boolean {
		return this.displayPatch !== null && this.displayPatch.stage !== DisplayPatchStage.Restored;
	}

	isSetCursorTrampolineLocked(): boolean {
		return (
			this.displayPatch !== null &&
			this.displayPatch.stage === DisplayPatchStage.Locked &&
			this.displayPatch.setJmp.length > 0
		);
	}

	// Restores DISPLAY.DRV cursor entry points and any fallback-blanked Win16 CURSORSHAPE
	// AND/XOR masks in guest RAM (used when Pointer Lock disables the host DOM cursor).
	restoreWin16Cursors(ram: Uint8Array, cpu?: Win16CpuLike): number {
		let restored = this.restoreDisplayDrv(ram, cpu) ? 1 : 0;
		for (const [shapePa, saved] of this.savedShapes) {
			const end = shapePa + 12 + saved.original.length;
			if (end <= ram.length && headerMatches(ram, shapePa, saved.header)) {
				ram.set(saved.original, shapePa + 12);
				restored++;
			}
		}
		this.savedShapes.clear();
		const disp = this.realModeDisplayCursor;
		if (disp && disp.pa + disp.original.length <= ram.length) {
			ram.set(disp.original, disp.pa);
		}
		this.realModeDisplayCursor = null;
		return restored;
	}

	private blankRealModeDisplayBuffer(
		ram: Uint8Array,
		ptCursorPa: number,
		shapePa: number,
		original: Uint8Array
	): void {
		const cy = rd16(ram, shapePa + 6);
		const wb = rd16(ram, shapePa + 8);
		const stride = wb + 1;
		const maskLen = cy * stride;
		if (this.realModeDisplayCursor) {
			const { pa, maskLen: ml } = this.realModeDisplayCursor;
			if (pa + ml * 2 <= ram.length) {
				ram.fill(0xff, pa, pa + ml);
				ram.fill(0x00, pa + ml, pa + ml * 2);
			}
			return;
		}
		const hotX = rd16(ram, shapePa);
		const curX = ptCursorPa >= 0 && ptCursorPa + 2 <= ram.length ? rd16(ram, ptCursorPa) : 0;
		const shift = (curX - hotX) & 7;
		const shifts = [shift];
		for (let s = 0; s < 8; s++) {
			if (s !== shift) shifts.push(s);
		}
		const pa = findRealModeDisplayCursor(ram, original, cy, wb, shifts);
		if (pa >= 0) {
			this.realModeDisplayCursor = {
				pa,
				maskLen,
				original: ram.slice(pa, pa + maskLen * 2),
			};
			ram.fill(0xff, pa, pa + maskLen);
			ram.fill(0x00, pa + maskLen, pa + maskLen * 2);
		}
	}

	private realModeArenaBlock(ram: Uint8Array, handle: number): number {
		if (handle <= 0 || handle === 0xffff) return -1;
		const limit = Math.min(ram.length, 0x110000);
		for (let arenaPa = 0x04000; arenaPa + 32 <= limit; arenaPa += 16) {
			if (rd16(ram, arenaPa + 10) === handle) {
				return arenaPa + 16;
			}
		}
		return -1;
	}

	private realModeRelocatedPa(ram: Uint8Array): number {
		if (this.cursorBlockHandle < 0 || this.inBlockOffset < 0) return -1;
		const limit = Math.min(ram.length, 0x110000) - 2;
		if (this.handleTable >= 0 && this.handleTable + this.cursorBlockHandle <= limit) {
			const seg = rd16(ram, this.handleTable + this.cursorBlockHandle);
			if (seg >= 2 && seg * 16 <= limit && rd16(ram, (seg - 1) * 16 + 10) === this.cursorBlockHandle) {
				const pa = seg * 16 + this.inBlockOffset;
				if (pa >= 0 && pa + 2 <= ram.length) return pa;
			}
			// Handle table block itself may have moved during real-mode compaction.
			this.handleTable = -1;
		}
		const blkPa = this.realModeArenaBlock(ram, this.cursorBlockHandle);
		if (blkPa < 0) return -1;
		const pa = blkPa + this.inBlockOffset;
		return pa >= 0 && pa + 2 <= ram.length ? pa : -1;
	}

	private cacheRealModeCursorBlock(ram: Uint8Array, pa: number): void {
		if (this.handleTable < 0 || pa < 16) return;
		const limit = Math.min(ram.length, 0x110000) - 2;
		const startArena = (pa & ~15) - 16;
		const minArena = Math.max(0, pa - 0x10000);
		for (let arenaPa = startArena; arenaPa >= minArena; arenaPa -= 16) {
			const h = rd16(ram, arenaPa + 10);
			if (h === 0 || h === 0xffff || this.handleTable + h > limit) continue;
			const blockSeg = (arenaPa >>> 4) + 1;
			if (rd16(ram, this.handleTable + h) !== blockSeg) continue;
			const sizePara = rd16(ram, arenaPa + 3);
			const nextSeg = rd16(ram, arenaPa + 8);
			if (sizePara > 0 && nextSeg > 0 && (arenaPa >>> 4) + 1 + sizePara === nextSeg && pa >= nextSeg * 16) {
				break;
			}
			this.cursorBlockHandle = h;
			this.inBlockOffset = pa - blockSeg * 16;
			return;
		}
	}

	// real mode: a segment, or a handle looked up in KERNEL's handle table. The arena header in
	// the paragraph before a moveable block keeps its handle at +10, so the table is the
	// paragraph whose word at the handle is a segment whose arena points back at that handle.
	private realModeShapeLookup(ram: Uint8Array, value: number): number {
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
		const blkPa = this.realModeArenaBlock(ram, value);
		if (blkPa >= 0 && validShapeAt(ram, blkPa)) return blkPa;
		return -1;
	}

	private realModeShape(ram: Uint8Array, value: number): number {
		const shapePa = this.realModeShapeLookup(ram, value);
		if (shapePa >= 0) return shapePa;
		const relocPa = this.realModeRelocatedPa(ram);
		if (relocPa < 0) return -1;
		return this.realModeShapeLookup(ram, rd16(ram, relocPa));
	}

	// Reads the active Win16 CURSORSHAPE, decodes and caches its real AND/XOR image for the host
	// DOM cursor, and (when blankInRam is true) neutralizes DISPLAY.DRV cursor drawing (falling
	// back to CURSORSHAPE blanking only when no DISPLAY NE module is present).
	read(
		ram: Uint8Array,
		cpu: Win16CpuLike,
		ptCursorPa: number,
		blankInRam = true,
		displayManagedByHost = false
	): Win16CursorReadResult | null {
		const displayNeutralized = displayManagedByHost
			? true
			: this.syncDisplayDrv(ram, cpu, ptCursorPa, blankInRam);
		const realMode = (cpu.mmu.cr0 & 1) === 0;
		const tryAt = (off: number): { handle: number; shapePa: number } | null => {
			if (realMode) {
				const relocPa = this.realModeRelocatedPa(ram);
				if (relocPa >= 0) {
					const handle = rd16(ram, relocPa);
					const shapePa = this.realModeShapeLookup(ram, handle);
					if (shapePa >= 0) return { handle, shapePa };
				}
			}
			const pa = ptCursorPa + off;
			if (pa < 0 || pa + 2 > ram.length) return null;
			const handle = rd16(ram, pa);
			const shapePa = realMode ? this.realModeShape(ram, handle) : win16CursorShapeAt(ram, cpu, handle);
			if (shapePa < 0) return null;
			if (realMode && this.cursorBlockHandle < 0) {
				this.cacheRealModeCursorBlock(ram, pa);
			}
			return { handle, shapePa };
		};
		let found: { handle: number; shapePa: number } | null = null;
		if (this.offset !== null) {
			found = tryAt(this.offset);
		}
		if (!found) {
			for (const off of realMode ? WIN16_REAL_MODE_CURSOR_OFFSETS : WIN16_CURSOR_OFFSETS) {
				const hit = tryAt(off);
				if (hit) {
					this.offset = off;
					found = hit;
					break;
				}
			}
		}
		if (!found && realMode && this.cursorBlockHandle < 0) {
			// Cold resume on Windows 1.01 after USER DGROUP (handle 0x2e, offset 0x70) compacted.
			const blkPa = this.realModeArenaBlock(ram, 0x2e);
			if (blkPa >= 0 && blkPa + 0x72 <= ram.length) {
				const h = rd16(ram, blkPa + 0x70);
				const shapePa = this.realModeShapeLookup(ram, h);
				if (shapePa >= 0) {
					this.cursorBlockHandle = 0x2e;
					this.inBlockOffset = 0x70;
					found = { handle: h, shapePa };
				}
			}
		}
		if (!found) return null;

		const { handle, shapePa } = found;
		const cacheKey = `${handle}:${shapePa}`;
		const saved = this.savedShapes.get(shapePa);
		if (saved && headerMatches(ram, shapePa, saved.header) && isWin16CursorShapeBlanked(ram, shapePa)) {
			// Already blanked in guest RAM: never re-decode the blanked mask; return the cached real image.
			let cached = this.cachedImages.get(cacheKey);
			if (!cached) {
				cached = saved.image.handle === handle ? saved.image : { ...saved.image, handle };
				this.cachedImages.set(cacheKey, cached);
			}
			return { handle, shapePa, image: cached };
		}

		// Decode the real AND/XOR bitmap first before blanking guest RAM.
		const image = decodeWin16CursorShape(ram, shapePa, handle);
		this.cachedImages.set(cacheKey, image);
		if (blankInRam && !displayManagedByHost) {
			// Blank CURSORSHAPE masks even when DISPLAY.DRV MoveCursor is patched to SetCursor(NULL):
			// Win98 leaves SetCursor(lpShape) unpatched, so the first jump can redraw the arrow from
			// an unblanked shape before MoveCursor runs again. restoreWin16Cursors() restores both.
			void displayNeutralized;
			const original = blankWin16CursorShape(ram, shapePa);
			if (original) {
				this.savedShapes.set(shapePa, {
					header: ram.slice(shapePa, shapePa + 12),
					original,
					image,
				});
				if (realMode) {
					this.blankRealModeDisplayBuffer(ram, ptCursorPa, shapePa, original);
				}
			}
		}
		return { handle, shapePa, image };
	}
}

// Windows NT 3.51 runs winsrv.dll and gdisrv inside csrss.exe's user-mode address space rather
// than win32k.sys at 0xa0000000, so NtLogicalCursorState cannot locate it. This mirrors Rust's
// WinNt35CursorSuppressor (rust/crates/vibe-dev/src/mouse.rs): it locates NT 3.51 monochrome
// CURSOR objects (rt=3 at +0x18, 32x64 at +0x28..+0x2c, hbmColor=0 at +0x38), matches their
// 32x64 1bpp BMOBJ surfaces, decodes the unblanked cursor images, resolves gpcurLogCurrent/
// gpcurPhysCurrent, and blanks both the system cursor bitmaps and gdisrv SimPointer active
// 32x32 mask/color surfaces (leaving icons and psoSave untouched).
function isValidNt35CursorRgba(rgba: Uint8Array): boolean {
	if (rgba.length < 4 || (rgba.length & 3) !== 0) return false;
	const total = rgba.length >>> 2;
	let visible = 0;
	let transparent = 0;
	let opaqueBlack = 0;
	for (let i = 0; i < rgba.length; i += 4) {
		const r = rgba[i];
		const g = rgba[i + 1];
		const b = rgba[i + 2];
		const a = rgba[i + 3];
		if (a === 0) {
			transparent++;
		} else {
			visible++;
			if (r < 16 && g < 16 && b < 16 && a > 200) opaqueBlack++;
		}
	}
	if (visible === 0 || transparent === 0) return false;
	if (opaqueBlack * 4 >= total * 3) return false;
	return true;
}

function decodeMonoAndXorCursor(
	width: number,
	height: number,
	ldelta: number,
	bytes: Uint8Array,
	hotX: number,
	hotY: number,
	handle: number
): Win16CursorImage | null {
	if (width <= 0 || width > 256 || height < 2 || (height & 1) !== 0 || height > 512) return null;
	const h = height >>> 1;
	const stride = Math.abs(ldelta);
	const minStride = (width + 7) >>> 3;
	if (stride < minStride) return null;
	const needed = stride * height;
	if (bytes.length < needed) return null;
	const rgba = new Uint8Array(width * h * 4);
	const inverts = new Uint8Array(width * h);
	for (let y = 0; y < h; y++) {
		const andOff = y * stride;
		const xorOff = (h + y) * stride;
		for (let x = 0; x < width; x++) {
			const bit = 0x80 >>> (x & 7);
			const bi = x >>> 3;
			const andBit = (bytes[andOff + bi] & bit) !== 0;
			const xorBit = (bytes[xorOff + bi] & bit) !== 0;
			const idx = y * width + x;
			const pi = idx * 4;
			if (!andBit && !xorBit) {
				rgba[pi] = 0;
				rgba[pi + 1] = 0;
				rgba[pi + 2] = 0;
				rgba[pi + 3] = 255;
			} else if (!andBit && xorBit) {
				rgba[pi] = 255;
				rgba[pi + 1] = 255;
				rgba[pi + 2] = 255;
				rgba[pi + 3] = 255;
			} else if (andBit && xorBit) {
				rgba[pi] = 0;
				rgba[pi + 1] = 0;
				rgba[pi + 2] = 0;
				rgba[pi + 3] = 255;
				inverts[idx] = 1;
			}
		}
	}
	// Add a crisp white outline around inverted (XOR) pixels where neighboring pixels are transparent.
	let hasInverts = false;
	for (let i = 0; i < inverts.length; i++) {
		if (inverts[i]) {
			hasInverts = true;
			break;
		}
	}
	if (hasInverts) {
		for (let y = 0; y < h; y++) {
			for (let x = 0; x < width; x++) {
				const idx = y * width + x;
				if (rgba[idx * 4 + 3] !== 0) continue;
				const nearInv =
					(x > 0 && inverts[idx - 1] !== 0) ||
					(x + 1 < width && inverts[idx + 1] !== 0) ||
					(y > 0 && inverts[idx - width] !== 0) ||
					(y + 1 < h && inverts[idx + width] !== 0);
				if (nearInv) {
					const pi = idx * 4;
					rgba[pi] = 255;
					rgba[pi + 1] = 255;
					rgba[pi + 2] = 255;
					rgba[pi + 3] = 255;
				}
			}
		}
	}
	if (!isValidNt35CursorRgba(rgba)) return null;
	const hx = Math.max(0, Math.min(width - 1, hotX));
	const hy = Math.max(0, Math.min(h - 1, hotY));
	return { handle: handle >>> 0, width, height: h, hotX: hx, hotY: hy, rgba, inverts };
}

export class WinNt35CursorState {
	private readonly savedBitmaps = new Map<number, Uint8Array>();
	private readonly simMaskChunks: [number, number][] = [];
	private readonly simColorChunks: [number, number][] = [];
	private readonly monoMaskChunks: [number, number, number][] = [];
	private csrssCr3 = 0;
	private gpcurPairPa = -1;
	private readonly cursorImages = new Map<number, Win16CursorImage>();
	private activeCursorVa = 0;
	private fallbackCursorVa = 0;
	private suppressed = false;
	private located = false;
	private failedScans = 0;
	private retryCooldown = 0;

	reset(): void {
		this.savedBitmaps.clear();
		this.simMaskChunks.length = 0;
		this.simColorChunks.length = 0;
		this.monoMaskChunks.length = 0;
		this.csrssCr3 = 0;
		this.gpcurPairPa = -1;
		this.cursorImages.clear();
		this.activeCursorVa = 0;
		this.fallbackCursorVa = 0;
		this.suppressed = false;
		this.located = false;
		this.failedScans = 0;
		this.retryCooldown = 0;
	}

	isSuppressed(): boolean {
		return this.suppressed && this.savedBitmaps.size > 0;
	}

	isLocated(): boolean {
		return this.located;
	}

	blankedCount(): number {
		return this.savedBitmaps.size;
	}

	activeCursorImage(): Win16CursorImage | null {
		const va = this.activeCursorVa !== 0 ? this.activeCursorVa : this.fallbackCursorVa;
		return this.cursorImages.get(va) ?? null;
	}

	restore(ram: Uint8Array): number {
		let restored = 0;
		for (const [pa, orig] of this.savedBitmaps) {
			if (pa >= 0 && pa + orig.length <= ram.length) {
				ram.set(orig, pa);
				restored++;
			}
		}
		this.savedBitmaps.clear();
		this.simMaskChunks.length = 0;
		this.simColorChunks.length = 0;
		this.monoMaskChunks.length = 0;
		this.csrssCr3 = 0;
		this.gpcurPairPa = -1;
		this.cursorImages.clear();
		this.activeCursorVa = 0;
		this.fallbackCursorVa = 0;
		this.suppressed = false;
		this.located = false;
		return restored;
	}

	// Walks cpuCr3 (32-bit non-PAE paging, used by Windows NT 3.51) to find the 4 KiB
	// page-table page mapping va to pa. Rejects 4 MiB PSE pages.
	private findPtForVaPa(ram: Uint8Array, cpuCr3: number, va: number, pa: number): number {
		if (cpuCr3 === 0) return -1;
		const pdPa = (cpuCr3 & ~0xfff) >>> 0;
		const pdeOff = pdPa + ((va >>> 22) << 2);
		if (pdeOff < 0 || pdeOff + 4 > ram.length) return -1;
		const pde = rd32(ram, pdeOff);
		if ((pde & 1) === 0 || (pde & 0x80) !== 0) return -1;
		const ptPa = (pde & ~0xfff) >>> 0;
		if (ptPa + 0x1000 > ram.length) return -1;
		const pteOff = ptPa + (((va >>> 12) & 0x3ff) << 2);
		const pte = rd32(ram, pteOff);
		const wantFrame = (pa & ~0xfff) >>> 0;
		if ((pte & 1) !== 0 && ((pte & ~0xfff) >>> 0) === wantFrame) return ptPa;
		return -1;
	}

	// Resolves the 4 KiB page-table page mapping (va -> pa) using cached csrssCr3, cpuCr3, or any
	// self-mapped 32-bit non-PAE NT Page Directory (pde[0x300] & ~0xfff == pdPa).
	private findPtForVaPaAnyNtCr3(ram: Uint8Array, cpuCr3: number, va: number, pa: number): number {
		if (this.csrssCr3 !== 0) {
			const pt = this.findPtForVaPa(ram, this.csrssCr3, va, pa);
			if (pt >= 0) return pt;
		}
		if (cpuCr3 !== 0) {
			const pt = this.findPtForVaPa(ram, cpuCr3, va, pa);
			if (pt >= 0) {
				this.csrssCr3 = (cpuCr3 & ~0xfff) >>> 0;
				return pt;
			}
		}
		for (let pdPa = 0; pdPa + 0x1000 <= ram.length; pdPa += 0x1000) {
			const pde768 = rd32(ram, pdPa + 0xc00);
			if ((pde768 & 1) !== 0 && ((pde768 & ~0xfff) >>> 0) === pdPa) {
				const pt = this.findPtForVaPa(ram, pdPa, va, pa);
				if (pt >= 0) {
					this.csrssCr3 = pdPa;
					return pt;
				}
			}
		}
		return -1;
	}

	// Translates va through a 32-bit non-PAE NT Page Directory (cr3); returns -1 if unmapped.
	private translateVaWithCr3(ram: Uint8Array, cr3: number, va: number): number {
		if (cr3 === 0) return -1;
		const pdPa = (cr3 & ~0xfff) >>> 0;
		const pdeOff = pdPa + ((va >>> 22) << 2);
		if (pdeOff < 0 || pdeOff + 4 > ram.length) return -1;
		const pde = rd32(ram, pdeOff);
		if ((pde & 1) === 0) return -1;
		if ((pde & 0x80) !== 0) {
			const pa = (((pde & ~0x3fffff) >>> 0) + (va & 0x3fffff)) >>> 0;
			return pa + 4 <= ram.length ? pa : -1;
		}
		const ptPa = (pde & ~0xfff) >>> 0;
		if (ptPa + 0x1000 > ram.length) return -1;
		const pte = rd32(ram, ptPa + (((va >>> 12) & 0x3ff) << 2));
		if ((pte & 1) === 0) return -1;
		const pa = (((pte & ~0xfff) >>> 0) + (va & 0xfff)) >>> 0;
		return pa + 4 <= ram.length ? pa : -1;
	}

	// Reads a BMOBJ header dword located `back` bytes before `fieldPa` (virtual `selfVa`).
	// Fast-paths intra-page reads; when `fieldPa` sits near the start of a 4 KiB page and
	// `fieldPa - back` crosses into the previous physical page (e.g. NT 3.51 OCR_APPSTARTING
	// BMOBJ at VA 0x00258008 whose hsurf lives at VA 0x00257fec on a non-contiguous page),
	// resolves `selfVa - back` through csrss.exe's page tables. Returns -1 when unmapped.
	private readBmobjHeaderBack(
		ram: Uint8Array,
		u32: Uint32Array | null,
		cpuCr3: number,
		selfVa: number,
		fieldPa: number,
		back: number
	): number {
		if ((fieldPa & 0xfff) >= back && fieldPa >= back) {
			const p = fieldPa - back;
			return u32 ? u32[p >>> 2] : rd32(ram, p);
		}
		if (selfVa < back) return -1;
		if (this.findPtForVaPaAnyNtCr3(ram, cpuCr3, selfVa, fieldPa) < 0) return -1;
		const targetVa = (selfVa - back) >>> 0;
		const targetPa = this.translateVaWithCr3(ram, this.csrssCr3, targetVa);
		if (targetPa < 0 || (targetPa & 3) !== 0 || targetPa + 4 > ram.length) return -1;
		return u32 ? u32[targetPa >>> 2] : rd32(ram, targetPa);
	}

	private readSurfaceVa(ram: Uint8Array, cpuCr3: number, va: number, pa: number, len: number): Uint8Array | null {
		if (pa < 0 || pa >= ram.length || len <= 0) return null;
		const pageOff = pa & 0xfff;
		if (pageOff + len <= 0x1000 && pa + len <= ram.length) {
			return ram.slice(pa, pa + len);
		}
		const ptPa = this.findPtForVaPaAnyNtCr3(ram, cpuCr3, va, pa);
		if (ptPa < 0) return null;
		const startPte = (va >>> 12) & 0x3ff;
		const out = new Uint8Array(len);
		let written = 0;
		let rem = len;
		let curOff = pageOff;
		let step = 0;
		while (rem > 0) {
			const idx = startPte + step;
			if (idx >= 1024) return null;
			const pte = rd32(ram, ptPa + (idx << 2));
			if ((pte & 1) === 0) return null;
			const frame = (pte & ~0xfff) >>> 0;
			const chunkLen = Math.min(rem, 0x1000 - curOff);
			const chunkPa = frame + curOff;
			if (chunkPa + chunkLen > ram.length) return null;
			out.set(ram.subarray(chunkPa, chunkPa + chunkLen), written);
			written += chunkLen;
			rem -= chunkLen;
			curOff = 0;
			step++;
		}
		return out;
	}

	private reverseMapUserFrames(ram: Uint8Array, cr3: number, targetFrames: Set<number>): Map<number, number> {
		const out = new Map<number, number>();
		if (cr3 === 0 || targetFrames.size === 0) return out;
		const pdPa = (cr3 & ~0xfff) >>> 0;
		if (pdPa + 0x1000 > ram.length) return out;
		for (let pdeIdx = 0; pdeIdx < 512; pdeIdx++) {
			const pde = rd32(ram, pdPa + (pdeIdx << 2));
			if ((pde & 1) === 0 || (pde & 0x80) !== 0) continue;
			const ptPa = (pde & ~0xfff) >>> 0;
			if (ptPa + 0x1000 > ram.length) continue;
			for (let pteIdx = 0; pteIdx < 1024; pteIdx++) {
				const pte = rd32(ram, ptPa + (pteIdx << 2));
				if ((pte & 1) === 0) continue;
				const frame = (pte & ~0xfff) >>> 0;
				if (targetFrames.has(frame) && !out.has(frame)) {
					out.set(frame, (((pdeIdx << 22) | (pteIdx << 12)) >>> 0));
				}
			}
		}
		return out;
	}

	private refreshActiveCursor(ram: Uint8Array): void {
		if (this.gpcurPairPa < 0 || this.gpcurPairPa + 8 > ram.length) return;
		const logVa = rd32(ram, this.gpcurPairPa);
		const physVa = rd32(ram, this.gpcurPairPa + 4);
		if (physVa !== 0 && this.cursorImages.has(physVa)) {
			this.activeCursorVa = physVa;
		} else if (logVa !== 0 && this.cursorImages.has(logVa)) {
			this.activeCursorVa = logVa;
		} else if (this.activeCursorVa === 0) {
			this.activeCursorVa = this.fallbackCursorVa;
		}
	}

	private blankSurfaceVa(
		ram: Uint8Array,
		cpuCr3: number,
		va: number,
		pa: number,
		len: number,
		split: number,
		fillA: number,
		fillB: number
	): [number, number][] | null {
		if (pa < 0 || pa >= ram.length || len <= 0) return null;
		const pageOff = pa & 0xfff;
		if (pageOff + len <= 0x1000 && pa + len <= ram.length) {
			if (!this.savedBitmaps.has(pa)) {
				this.savedBitmaps.set(pa, ram.slice(pa, pa + len));
			}
			const aLen = Math.min(split, len);
			if (aLen > 0) ram.fill(fillA, pa, pa + aLen);
			if (aLen < len) ram.fill(fillB, pa + aLen, pa + len);
			return [[pa, len]];
		}
		const ptPa = this.findPtForVaPaAnyNtCr3(ram, cpuCr3, va, pa);
		if (ptPa < 0) return null;
		const startPte = (va >>> 12) & 0x3ff;
		const chunks: [number, number, number][] = [];
		let rem = len;
		let offInBuf = 0;
		let curOffInPage = pageOff;
		let pteStep = 0;
		while (rem > 0) {
			const idx = startPte + pteStep;
			if (idx >= 1024) return null;
			const pte = rd32(ram, ptPa + (idx << 2));
			if ((pte & 1) === 0) return null;
			const frame = (pte & ~0xfff) >>> 0;
			const chunkLen = Math.min(rem, 0x1000 - curOffInPage);
			const chunkPa = frame + curOffInPage;
			if (chunkPa + chunkLen > ram.length) return null;
			chunks.push([chunkPa, offInBuf, chunkLen]);
			rem -= chunkLen;
			offInBuf += chunkLen;
			curOffInPage = 0;
			pteStep++;
		}
		const out: [number, number][] = [];
		for (const [chunkPa, bufOff, chunkLen] of chunks) {
			if (!this.savedBitmaps.has(chunkPa)) {
				this.savedBitmaps.set(chunkPa, ram.slice(chunkPa, chunkPa + chunkLen));
			}
			for (let k = 0; k < chunkLen; k++) {
				ram[chunkPa + k] = bufOff + k < split ? fillA : fillB;
			}
			out.push([chunkPa, chunkLen]);
		}
		return out;
	}

	// Synchronizes NT 3.51 csrss.exe cursor bitmap blanking with hostDomCursorActive.
	sync(ram: Uint8Array, cpuCr3: number, hostDomCursorActive: boolean): number {
		if (!hostDomCursorActive) {
			return this.restore(ram);
		}
		const cr3 = cpuCr3 >>> 0;
		if (cr3 === 0 || ram.length > 512 * 1024 * 1024 || ram.length < 4096) {
			return 0;
		}
		if (this.suppressed && this.savedBitmaps.size > 0) {
			for (const [chunkPa, chunkLen] of this.simMaskChunks) {
				if (chunkPa + chunkLen <= ram.length) {
					let dirty = false;
					for (let k = 0; k < chunkLen; k++) {
						if (ram[chunkPa + k] !== 0xff) {
							dirty = true;
							break;
						}
					}
					if (dirty) ram.fill(0xff, chunkPa, chunkPa + chunkLen);
				}
			}
			for (const [chunkPa, chunkLen] of this.simColorChunks) {
				if (chunkPa + chunkLen <= ram.length) {
					let dirty = false;
					for (let k = 0; k < chunkLen; k++) {
						if (ram[chunkPa + k] !== 0x00) {
							dirty = true;
							break;
						}
					}
					if (dirty) ram.fill(0x00, chunkPa, chunkPa + chunkLen);
				}
			}
			for (const [chunkPa, chunkLen, andLen] of this.monoMaskChunks) {
				if (chunkPa + chunkLen <= ram.length) {
					const aEnd = Math.min(andLen, chunkLen);
					let dirtyAnd = false;
					for (let k = 0; k < aEnd; k++) {
						if (ram[chunkPa + k] !== 0xff) {
							dirtyAnd = true;
							break;
						}
					}
					if (dirtyAnd) ram.fill(0xff, chunkPa, chunkPa + aEnd);
					let dirtyXor = false;
					for (let k = aEnd; k < chunkLen; k++) {
						if (ram[chunkPa + k] !== 0x00) {
							dirtyXor = true;
							break;
						}
					}
					if (dirtyXor) ram.fill(0x00, chunkPa + aEnd, chunkPa + chunkLen);
				}
			}
			this.refreshActiveCursor(ram);
			return this.savedBitmaps.size;
		}
		if (this.failedScans >= 4) return 0;
		if (this.retryCooldown > 0) {
			this.retryCooldown--;
			return 0;
		}

		const bm64ByHandle = new Map<number, [number, number][]>();
		const cursorMaskHandles = new Set<number>();
		const cursorObjs: [number, number, number, number, number][] = [];
		const simMasks: [number, number, number][] = [];
		const simColors: [number, number, number, number][] = [];

		const aligned = (ram.byteOffset & 3) === 0;
		const u32 = aligned ? new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2) : null;
		const limit = ram.length - (0x54 + 128);
		let i = 0x28;
		while (i <= limit) {
			if ((i & 0xfff) === 0 && i + 4096 <= ram.length) {
				let allZero = true;
				if (u32) {
					const ws = i >>> 2;
					for (let k = 0; k < 1024; k++) {
						if (u32[ws + k] !== 0) {
							allZero = false;
							break;
						}
					}
				} else {
					for (let k = 0; k < 4096; k++) {
						if (ram[i + k] !== 0) {
							allZero = false;
							break;
						}
					}
				}
				if (allZero) {
					i += 4096;
					continue;
				}
			}
			const w = u32 ? u32[i >>> 2] : rd32(ram, i);
			if (w !== 32) {
				i += 4;
				continue;
			}
			const h = u32 ? u32[(i + 4) >>> 2] : rd32(ram, i + 4);
			if (h === 64) {
				// Candidate 1: 32x64 1bpp BMOBJ header at i (-0x1c = hsurf, +0x54 = bits)
				const cj = u32 ? u32[(i + 8) >>> 2] : rd32(ram, i + 8);
				if (cj === 256 && i + 0x54 < ram.length) {
					const pvBits = u32 ? u32[(i + 12) >>> 2] : rd32(ram, i + 12);
					const pvScan0 = u32 ? u32[(i + 16) >>> 2] : rd32(ram, i + 16);
					const lDelta = u32 ? u32[(i + 20) >>> 2] : rd32(ram, i + 20);
					const iFmt = u32 ? u32[(i + 28) >>> 2] : rd32(ram, i + 28);
					if (lDelta === 4 && iFmt === 1 && pvBits !== 0 && pvBits === pvScan0) {
						const selfVa = pvBits >= 0x54 ? ((pvBits - 0x54) >>> 0) : 0;
						const hsurf = this.readBmobjHeaderBack(ram, u32, cr3, selfVa, i, 0x1c);
						if (hsurf > 0) {
							let list = bm64ByHandle.get(hsurf);
							if (!list) {
								list = [];
								bm64ByHandle.set(hsurf, list);
							}
							list.push([pvBits, i + 0x54]);
						}
					}
				}
				// Candidate 2: NT 3.51 monochrome CURSOR object (+0x18 = rt(3), +0x28 = cx(32),
				// +0x2c = cy(64), +0x34 = hbmMask, +0x38 = hbmColor(0)).
				if (i + 0x14 <= ram.length) {
					const rt = u32 ? u32[(i - 0x10) >>> 2] : rd32(ram, i - 0x10);
					const flags = u32 ? u32[(i - 0x0c) >>> 2] : rd32(ram, i - 0x0c);
					const hbmMask = u32 ? u32[(i + 0x0c) >>> 2] : rd32(ram, i + 0x0c);
					const hbmColor = u32 ? u32[(i + 0x10) >>> 2] : rd32(ram, i + 0x10);
					if (rt === 3 && (flags & ~0xff) === 0 && hbmMask !== 0 && hbmColor === 0) {
						cursorMaskHandles.add(hbmMask);
						const ocrId = u32 ? u32[(i - 0x08) >>> 2] : rd32(ram, i - 0x08);
						const hxRaw = rd16(ram, i + 0x08);
						const hyRaw = rd16(ram, i + 0x0a);
						const hotX = hxRaw >= 0x8000 ? hxRaw - 0x10000 : hxRaw;
						const hotY = hyRaw >= 0x8000 ? hyRaw - 0x10000 : hyRaw;
						cursorObjs.push([i - 0x28, ocrId, hbmMask, hotX, hotY]);
					}
				}
			} else if (h === 32) {
				// Candidate 3: gdisrv SimPointer active 32x32 BMOBJ (hdev == 0)
				const cj = u32 ? u32[(i + 8) >>> 2] : rd32(ram, i + 8);
				if (
					(cj === 128 || cj === 512 || cj === 1024 || cj === 2048 || cj === 3072 || cj === 4096) &&
					i + 0x54 < ram.length
				) {
					const pvBits = u32 ? u32[(i + 12) >>> 2] : rd32(ram, i + 12);
					const pvScan0 = u32 ? u32[(i + 16) >>> 2] : rd32(ram, i + 16);
					const lDelta = u32 ? u32[(i + 20) >>> 2] : rd32(ram, i + 20);
					const iFmt = u32 ? u32[(i + 28) >>> 2] : rd32(ram, i + 28);
					if (pvBits !== 0 && pvBits === pvScan0 && lDelta > 0 && lDelta * 32 === cj) {
						const selfVa = pvBits >= 0x54 ? ((pvBits - 0x54) >>> 0) : 0;
						const hdev = this.readBmobjHeaderBack(ram, u32, cr3, selfVa, i, 0x08);
						if (hdev === 0) {
							const hsurf = this.readBmobjHeaderBack(ram, u32, cr3, selfVa, i, 0x1c);
							if (hsurf > 0) {
								if (cj === 128 && lDelta === 4 && iFmt === 1) {
									simMasks.push([hsurf, pvBits, i + 0x54]);
								} else if (iFmt >= 1 && iFmt <= 6) {
									simColors.push([hsurf, pvBits, i + 0x54, cj]);
								}
							}
						}
					}
				}
			}
			i += 4;
		}

		const matchedBits: [number, number][] = [];
		for (const hbm of cursorMaskHandles) {
			const pas = bm64ByHandle.get(hbm);
			if (pas) {
				for (let k = 0; k < pas.length; k++) matchedBits.push(pas[k]);
			}
		}
		if (matchedBits.length < 3) {
			this.failedScans++;
			this.retryCooldown = 120 * (1 << Math.min(this.failedScans, 3));
			return 0;
		}

		// Resolve csrss.exe CR3 and decode authentic unblanked cursor bitmaps before blanking RAM.
		const [firstVa, firstPa] = matchedBits[0];
		this.findPtForVaPaAnyNtCr3(ram, cr3, firstVa, firstPa);
		if (this.csrssCr3 !== 0) {
			const targetFrames = new Set<number>();
			for (const [curPa] of cursorObjs) targetFrames.add((curPa & ~0xfff) >>> 0);
			const frameToVa = this.reverseMapUserFrames(ram, this.csrssCr3, targetFrames);
			this.cursorImages.clear();
			this.fallbackCursorVa = 0;
			for (const [curPa, ocrId, hbmMask, hotX, hotY] of cursorObjs) {
				const pageVa = frameToVa.get((curPa & ~0xfff) >>> 0);
				if (pageVa === undefined) continue;
				const curVa = (pageVa | (curPa & 0xfff)) >>> 0;
				const pas = bm64ByHandle.get(hbmMask);
				if (!pas || pas.length === 0) continue;
				const [pvBits, bitsPa] = pas[0];
				const raw = this.readSurfaceVa(ram, cr3, pvBits, bitsPa, 256);
				if (!raw) continue;
				const decoded = decodeMonoAndXorCursor(32, 64, 4, raw, hotX, hotY, curVa);
				if (decoded) {
					this.cursorImages.set(curVa, decoded);
					if (ocrId === 32512 || this.fallbackCursorVa === 0) {
						this.fallbackCursorVa = curVa;
					}
				}
			}
			this.gpcurPairPa = -1;
			if (this.cursorImages.size > 0) {
				const scanEnd = ram.length - 8;
				let bestPa = -1;
				let bestScore = 0;
				for (let p = 0; p <= scanEnd; p += 4) {
					const a = u32 ? u32[p >>> 2] : rd32(ram, p);
					if (a === 0 || !this.cursorImages.has(a)) continue;
					const b = u32 ? u32[(p + 4) >>> 2] : rd32(ram, p + 4);
					if (a !== b) continue;
					const isCur = (off: number): boolean =>
						off >= 0 && off + 4 <= ram.length && this.cursorImages.has(u32 ? u32[off >>> 2] : rd32(ram, off));
					// Skip cursor lookup tables such as winsrv's 8-entry hit-test border table.
					if (!isCur(p - 4) && !isCur(p + 8) && !isCur(p + 12)) {
						const score = a === this.fallbackCursorVa ? 2 : 1;
						if (score > bestScore) {
							bestPa = p;
							bestScore = score;
							if (score === 2) break;
						}
					}
				}
				this.gpcurPairPa = bestPa;
				this.refreshActiveCursor(ram);
			}
		}

		let count = 0;
		this.monoMaskChunks.length = 0;
		for (const [pvBits, bitsPa] of matchedBits) {
			const chunks = this.blankSurfaceVa(ram, cr3, pvBits, bitsPa, 256, 128, 0xff, 0x00);
			if (chunks) {
				let off = 0;
				for (const [chunkPa, chunkLen] of chunks) {
					const andLen = Math.max(0, Math.min(chunkLen, 128 - off));
					this.monoMaskChunks.push([chunkPa, chunkLen, andLen]);
					off += chunkLen;
				}
				count++;
			}
		}
		this.simMaskChunks.length = 0;
		this.simColorChunks.length = 0;
		for (const [maskHsurf, maskVa, maskPa] of simMasks) {
			const maskChunks = this.blankSurfaceVa(ram, cr3, maskVa, maskPa, 128, 128, 0xff, 0xff);
			if (maskChunks) {
				for (const c of maskChunks) this.simMaskChunks.push(c);
				count++;
			}
			const maskIdx = maskHsurf >>> 16;
			const maskLo = maskHsurf & 0xffff;
			if (maskIdx > 0) {
				const wantColorHsurf = (((maskIdx - 1) << 16) | maskLo) >>> 0;
				for (const [colorHsurf, colorVa, colorPa, cj] of simColors) {
					if (colorHsurf === wantColorHsurf) {
						const colorChunks = this.blankSurfaceVa(ram, cr3, colorVa, colorPa, cj, 0, 0x00, 0x00);
						if (colorChunks) {
							for (const c of colorChunks) this.simColorChunks.push(c);
							count++;
						}
					}
				}
			}
		}
		this.located = true;
		this.suppressed = count > 0;
		return count;
	}
}
