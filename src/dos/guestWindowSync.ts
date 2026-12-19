// Direct guest-RAM window list for Windows guests in vibeDOS.
// Finds the guest window manager's desktop window in physical RAM and walks its child list, so the
// host can read every top-level window's rectangles, z-order, style, title and class without any
// guest-side helper. NT 4.0, 2000, XP and 7 keep each window as a desktop heap object whose
// header holds its own kernel address (pSelf); a window whose pSelf matches its physical page
// offset and whose rectangle covers the whole screen is a desktop window candidate. The guest's
// page tables are then found by searching RAM for the page table entry that maps that one known
// address pair, which also gives the translation for every other window, title and class.
// Windows 95, 98 and ME (32-bit USER heap) and Windows 3.1 (USER data segment) are found by a
// desktop with no parent, owner or sibling and 16-bit window and client rectangles that cover
// the screen. Windows 3.0 and earlier use another window layout and are not read yet.

export type GuestWindowEra = 'nt4' | 'nt5.0' | 'nt5.1' | 'nt6.1' | 'win9x' | 'win16';

export interface GuestPaging {
	// flat: linear is physical (Windows 3.x in real or standard mode)
	mode: 'pae' | 'x86' | 'flat';
	// PAE: physical address of the 32-byte PDPT; x86: physical address of the page directory
	root: number;
}

interface NtWndLayout {
	era: GuestWindowEra;
	self: number;
	pti: number;
	rpdesk: number;
	state: number;
	exStyle: number;
	style: number;
	fnid: number;
	next: number;
	parent: number;
	child: number;
	owner: number;
	rcWindow: number;
	rcClient: number;
	pcls: number;
	// LARGE_UNICODE_STRING: Length, MaximumLength, Buffer
	strName: number;
	clsAtom: number;
	clsAnsiName: number;
	// THREADINFO pq sits three pointers in front of rpdesk
	tiPqBeforeRpdesk: number;
	qCursorLevel: number;
}

// Field offsets of the 32-bit window object per kernel, read from the shipped snapshots.
const NT_LAYOUTS: readonly NtWndLayout[] = [
	{
		era: 'nt5.1',
		self: 0x10,
		pti: 0x08,
		rpdesk: 0x0c,
		state: 0x14,
		exStyle: 0x1c,
		style: 0x20,
		fnid: 0x2a,
		next: 0x2c,
		parent: 0x34,
		child: 0x38,
		owner: 0x3c,
		rcWindow: 0x40,
		rcClient: 0x50,
		pcls: 0x64,
		strName: 0x80,
		clsAtom: 0x04,
		clsAnsiName: 0x54,
		tiPqBeforeRpdesk: 12,
		qCursorLevel: 0xe8,
	},
	{
		// Windows 7 adds hrgnNewFrame in front of strName; everything before it matches XP
		era: 'nt6.1',
		self: 0x10,
		pti: 0x08,
		rpdesk: 0x0c,
		state: 0x14,
		exStyle: 0x1c,
		style: 0x20,
		fnid: 0x2a,
		next: 0x2c,
		parent: 0x34,
		child: 0x38,
		owner: 0x3c,
		rcWindow: 0x40,
		rcClient: 0x50,
		pcls: 0x64,
		strName: 0x84,
		clsAtom: 0x04,
		clsAnsiName: 0x54,
		tiPqBeforeRpdesk: 12,
		qCursorLevel: 0xf0,
	},
	{
		// Windows 2000 has no spwndPrev and no atomNVClassName
		era: 'nt5.0',
		self: 0x10,
		pti: 0x08,
		rpdesk: 0x0c,
		state: 0x14,
		exStyle: 0x1c,
		style: 0x20,
		fnid: 0x2a,
		next: 0x2c,
		parent: 0x30,
		child: 0x34,
		owner: 0x38,
		rcWindow: 0x3c,
		rcClient: 0x4c,
		pcls: 0x60,
		strName: 0x7c,
		clsAtom: 0x04,
		clsAnsiName: 0x50,
		tiPqBeforeRpdesk: 12,
		qCursorLevel: 0xd8,
	},
	{
		// NT 4.0 keeps the state and style words after the class and title fields
		era: 'nt4',
		self: 0x0c,
		pti: 0x10,
		rpdesk: 0x08,
		state: 0x9c,
		exStyle: 0xa4,
		style: 0xa8,
		fnid: 0x7a,
		next: 0x14,
		parent: 0x18,
		child: 0x1c,
		owner: 0x20,
		rcWindow: 0x28,
		rcClient: 0x38,
		pcls: 0x4c,
		strName: 0x6c,
		clsAtom: 0x04,
		clsAnsiName: -1,
		tiPqBeforeRpdesk: 0,
		qCursorLevel: -1,
	},
];

const FNID_DESKTOP = 0x029d;
const FNID_MASK = 0x3fff;
const WS_VISIBLE = 0x10000000;
const WS_MINIMIZE = 0x20000000;
const WS_MAXIMIZE = 0x01000000;
const WS_POPUP = 0x80000000 | 0;
const WS_CHILD = 0x40000000;
// state bit set while the window's frame is drawn active (WFFRAMEON)
const STATE_FRAMEON = 0x40;

const MAX_WINDOWS = 4096;
const MAX_TITLE_CHARS = 256;
const MAX_CLASS_CHARS = 128;
const LARGE_RAM_BYTES = 512 * 1024 * 1024;
const DEFAULT_SCAN_INTERVAL_MS = 1000;
const MAX_SCAN_INTERVAL_MS = 8000;
const MAX_SCAN_INTERVAL_LARGE_MS = 30000;

// Desktop windows of stock vibeDOS snapshots, checked before any RAM scan.
interface KnownDesktop {
	era: GuestWindowEra;
	wnd: number;
	paging: GuestPaging;
}
const KNOWN_DESKTOPS: readonly KnownDesktop[] = [
	{ era: 'nt5.1', wnd: 0x04c086e8, paging: { mode: 'pae', root: 0x03680040 } }, // Windows XP SP3
	{ era: 'nt5.1', wnd: 0x042c26e8, paging: { mode: 'pae', root: 0x02cc0040 } }, // Windows XP SP3
	{ era: 'nt5.0', wnd: 0x03fdc6e0, paging: { mode: 'x86', root: 0x00030000 } }, // Windows 2000
	{ era: 'nt4', wnd: 0x01f09610, paging: { mode: 'x86', root: 0x00030000 } }, // Windows NT 4.0
	{ era: 'nt6.1', wnd: 0x1fb1e618, paging: { mode: 'x86', root: 0x136a2000 } }, // Windows 7 (Tiny 7)
];

export interface GuestWindowRoot {
	era: GuestWindowEra;
	// physical address and guest virtual address of the desktop window object
	desktopPhys: number;
	desktopVa: number;
	paging: GuestPaging;
	// Windows 9x and 3.x: linear base of the heap the 16- or 32-bit window links count from, and
	// of the local heap that holds window text (-1 when not found); 0 and -1 on NT
	heapBase: number;
	textBase: number;
	// Windows 9x and 3.x: linear base of USER's local atom table that names window classes
	atomBase: number;
	screenWidth: number;
	screenHeight: number;
}

export interface GuestWindowInfo {
	hwnd: number;
	// hwnd of the parent window (0 for a top-level window) and of the owner window
	parent: number;
	owner: number;
	x: number;
	y: number;
	width: number;
	height: number;
	clientX: number;
	clientY: number;
	clientWidth: number;
	clientHeight: number;
	// 0 is the front of the sibling list
	zOrder: number;
	depth: number;
	visible: boolean;
	minimized: boolean;
	maximized: boolean;
	popup: boolean;
	child: boolean;
	active: boolean;
	style: number;
	exStyle: number;
	title: string;
	className: string;
}

export interface EnumerateGuestWindowsOptions {
	// walk every child window too, depth first after its parent (default: top-level only)
	children?: boolean;
	// leave hidden windows out
	visibleOnly?: boolean;
}

export interface SeamlessWindowRect {
	hwnd: number;
	x: number;
	y: number;
	width: number;
	height: number;
	zOrder: number;
	title: string;
	className: string;
	active: boolean;
	isTaskbar: boolean;
}

export interface FilterSeamlessGuestWindowsOptions {
	includeTaskbar?: boolean;
}

const ALWAYS_DESKTOP_SHELL_CLASSES = new Set([
	'workerw',
	'shelldll_defview',
	'desktopbackgroundclass',
	'#32769',
]);

// Identifies the guest desktop shell background and icon host (Progman / WorkerW /
// SHELLDLL_DefView / FolderView) so seamless mode clips only real application windows.
// Windows 3.1 Program Manager is a non-fullscreen app window and is kept.
export function isGuestDesktopShellWindow(
	win: Pick<GuestWindowInfo, 'className' | 'title' | 'x' | 'y' | 'width' | 'height'>,
	screenWidth: number,
	screenHeight: number
): boolean {
	const cls = (win.className || '').trim().toLowerCase();
	const title = (win.title || '').trim().toLowerCase();
	if (ALWAYS_DESKTOP_SHELL_CLASSES.has(cls)) return true;
	if (cls === 'syslistview32' && (title === 'folderview' || title === '')) return true;
	const coversScreen =
		screenWidth > 0 &&
		screenHeight > 0 &&
		win.x <= 4 &&
		win.y <= 4 &&
		win.x + win.width >= screenWidth - 4 &&
		win.y + win.height >= screenHeight - 4;
	if (cls === 'progman' || title === 'program manager') {
		return coversScreen;
	}
	return false;
}

// Identifies the Windows taskbar (Shell_TrayWnd, or NT 4.0's untitled full-width bottom bar
// where class names are numeric atoms).
export function isGuestTaskbarWindow(
	win: Pick<GuestWindowInfo, 'className' | 'title' | 'x' | 'y' | 'width' | 'height'>,
	screenWidth: number,
	screenHeight: number
): boolean {
	const cls = (win.className || '').trim().toLowerCase();
	if (cls === 'shell_traywnd' || cls === 'shell_secondarytraywnd') return true;
	const title = (win.title || '').trim();
	if (
		title === '' &&
		screenWidth > 0 &&
		screenHeight > 0 &&
		win.x <= 4 &&
		win.x + win.width >= screenWidth - 4 &&
		win.height >= 16 &&
		win.height <= 64 &&
		win.y >= screenHeight - 64 &&
		win.y + win.height >= screenHeight - 2
	) {
		return true;
	}
	return false;
}

// Returns visible, non-minimized, top-level guest windows clipped to the framebuffer,
// excluding the desktop shell and desktop icon listview.
export function filterSeamlessGuestWindows(
	windows: readonly GuestWindowInfo[],
	screenWidth: number,
	screenHeight: number,
	options: FilterSeamlessGuestWindowsOptions = {}
): SeamlessWindowRect[] {
	if (screenWidth <= 0 || screenHeight <= 0) return [];
	const includeTaskbar = options.includeTaskbar ?? true;
	const out: SeamlessWindowRect[] = [];
	for (let i = 0; i < windows.length; i++) {
		const w = windows[i];
		if (w.depth !== 0 || !w.visible || w.minimized) continue;
		if (isGuestDesktopShellWindow(w, screenWidth, screenHeight)) continue;
		const isTaskbar = isGuestTaskbarWindow(w, screenWidth, screenHeight);
		if (isTaskbar && !includeTaskbar) continue;
		const x0 = Math.max(0, Math.floor(w.x));
		const y0 = Math.max(0, Math.floor(w.y));
		const x1 = Math.min(screenWidth, Math.ceil(w.x + w.width));
		const y1 = Math.min(screenHeight, Math.ceil(w.y + w.height));
		if (x1 <= x0 || y1 <= y0) continue;
		out.push({
			hwnd: w.hwnd,
			x: x0,
			y: y0,
			width: x1 - x0,
			height: y1 - y0,
			zOrder: w.zOrder,
			title: w.title,
			className: w.className,
			active: w.active,
			isTaskbar,
		});
	}
	return out;
}

function readU32(ram: Uint8Array, off: number): number {
	return (ram[off] | (ram[off + 1] << 8) | (ram[off + 2] << 16) | (ram[off + 3] << 24)) >>> 0;
}

function readI32(ram: Uint8Array, off: number): number {
	return ram[off] | (ram[off + 1] << 8) | (ram[off + 2] << 16) | (ram[off + 3] << 24) | 0;
}

function readU16(ram: Uint8Array, off: number): number {
	return ram[off] | (ram[off + 1] << 8);
}

function writeI32(ram: Uint8Array, off: number, val: number): void {
	const v = val | 0;
	ram[off] = v & 0xff;
	ram[off + 1] = (v >>> 8) & 0xff;
	ram[off + 2] = (v >>> 16) & 0xff;
	ram[off + 3] = (v >>> 24) & 0xff;
}

// Physical address of a guest virtual address, or -1. Frames above 4 GiB count as unmapped
// since vibeDOS guests have less RAM than that.
export function translateGuestVa(ram: Uint8Array, paging: GuestPaging, va: number): number {
	va >>>= 0;
	const len = ram.length;
	if (paging.mode === 'flat') return va < len ? va : -1;
	if (paging.mode === 'x86') {
		const pdeAt = paging.root + (va >>> 22) * 4;
		if (pdeAt + 4 > len) return -1;
		const pde = readU32(ram, pdeAt);
		if (!(pde & 1)) return -1;
		if (pde & 0x80) {
			const pa = ((pde & 0xffc00000) >>> 0) + (va & 0x3fffff);
			return pa < len ? pa : -1;
		}
		const pteAt = ((pde & 0xfffff000) >>> 0) + ((va >>> 12) & 0x3ff) * 4;
		if (pteAt + 4 > len) return -1;
		const pte = readU32(ram, pteAt);
		if (!(pte & 1)) return -1;
		const pa = ((pte & 0xfffff000) >>> 0) + (va & 0xfff);
		return pa < len ? pa : -1;
	}
	const pdpteAt = paging.root + (va >>> 30) * 8;
	if (pdpteAt + 8 > len) return -1;
	const pdpte = readU32(ram, pdpteAt);
	if (!(pdpte & 1) || (readU32(ram, pdpteAt + 4) & 0xf) !== 0) return -1;
	const pdeAt = ((pdpte & 0xfffff000) >>> 0) + ((va >>> 21) & 0x1ff) * 8;
	if (pdeAt + 8 > len) return -1;
	const pde = readU32(ram, pdeAt);
	if (!(pde & 1) || (readU32(ram, pdeAt + 4) & 0xf) !== 0) return -1;
	if (pde & 0x80) {
		const pa = ((pde & 0xffe00000) >>> 0) + (va & 0x1fffff);
		return pa < len ? pa : -1;
	}
	const pteAt = ((pde & 0xfffff000) >>> 0) + ((va >>> 12) & 0x1ff) * 8;
	if (pteAt + 8 > len) return -1;
	const pte = readU32(ram, pteAt);
	if (!(pte & 1) || (readU32(ram, pteAt + 4) & 0xf) !== 0) return -1;
	const pa = ((pte & 0xfffff000) >>> 0) + (va & 0xfff);
	return pa < len ? pa : -1;
}

// A guest dword at a virtual address; a value straddling a page boundary is read page by page.
function readVirtU32(ram: Uint8Array, paging: GuestPaging, va: number): number | null {
	va >>>= 0;
	if ((va & 0xfff) <= 0xffc) {
		const pa = translateGuestVa(ram, paging, va);
		return pa < 0 ? null : readU32(ram, pa);
	}
	let v = 0;
	for (let i = 0; i < 4; i++) {
		const pa = translateGuestVa(ram, paging, va + i);
		if (pa < 0) return null;
		v |= ram[pa] << (i * 8);
	}
	return v >>> 0;
}

function readVirtUtf16(ram: Uint8Array, paging: GuestPaging, va: number, bytes: number): string | null {
	const n = Math.min(bytes >>> 1, MAX_TITLE_CHARS);
	let s = '';
	let pa = -1;
	for (let i = 0; i < n; i++) {
		const a = (va + i * 2) >>> 0;
		if (pa < 0 || (a & 0xfff) === 0 || (a & 0xfff) === 0xfff) {
			pa = translateGuestVa(ram, paging, a);
			if (pa < 0) return null;
		}
		if ((a & 0xfff) === 0xfff) {
			const hiPa = translateGuestVa(ram, paging, a + 1);
			if (hiPa < 0) return null;
			s += String.fromCharCode(ram[pa] | (ram[hiPa] << 8));
			pa = -1;
			continue;
		}
		const c = readU16(ram, pa);
		if (c === 0) break;
		s += String.fromCharCode(c);
		pa += 2;
	}
	return s;
}

function readVirtAnsi(ram: Uint8Array, paging: GuestPaging, va: number): string | null {
	let s = '';
	let pa = -1;
	for (let i = 0; i < MAX_CLASS_CHARS; i++) {
		const a = (va + i) >>> 0;
		if (pa < 0 || (a & 0xfff) === 0) {
			pa = translateGuestVa(ram, paging, a);
			if (pa < 0) return null;
		}
		const c = ram[pa++];
		if (c === 0) break;
		s += String.fromCharCode(c);
	}
	return s;
}

function pteMatches(lo: number, hi: number, target: number): boolean {
	return (lo & 0xfffff001) >>> 0 === (target | 1) >>> 0 && (hi & 0x7ffffff0) === 0;
}

// The guest's page tables, recovered from one known virtual to physical pair: the page table
// page holds the entry for va at a fixed index, the page directory points at that page at a
// fixed index, and (PAE) a PDPT points at the directory. x86 directories are confirmed by the
// NT self-map entry at 0xC0000000; PAE PDPTs by four present entries with no reserved bits.
export function deriveGuestPaging(ram: Uint8Array, va: number, pa: number): GuestPaging | null {
	if ((ram.byteOffset & 3) !== 0) return null;
	va >>>= 0;
	const u32 = new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
	const pages = ram.length >>> 12;
	const frame = (pa & 0xfffff000) >>> 0;

	// PAE
	const ptIdx = ((va >>> 12) & 0x1ff) * 2;
	const pdIdx = ((va >>> 21) & 0x1ff) * 2;
	const quadrant = (va >>> 30) & 3;
	let pts = 0;
	for (let pg = 0; pg < pages && pts < 8; pg++) {
		const k = (pg << 10) + ptIdx;
		if (!pteMatches(u32[k], u32[k + 1], frame)) continue;
		pts++;
		const pt = pg << 12;
		let pds = 0;
		for (let pg2 = 0; pg2 < pages && pds < 32; pg2++) {
			const k2 = (pg2 << 10) + pdIdx;
			if (!pteMatches(u32[k2], u32[k2 + 1], pt)) continue;
			pds++;
			const pd = pg2 << 12;
			for (let k3 = quadrant * 2; k3 + 1 < u32.length; k3 += 8) {
				if ((u32[k3] & 0xfffff001) >>> 0 !== (pd | 1) >>> 0 || u32[k3 + 1] !== 0) continue;
				const base = k3 - quadrant * 2;
				let ok = true;
				for (let e = 0; e < 4 && ok; e++) {
					const lo = u32[base + e * 2];
					if (!(lo & 1) || (lo & 0x1e6) !== 0 || (u32[base + e * 2 + 1] & 0xfffffff0) !== 0) ok = false;
				}
				if (!ok) continue;
				const paging: GuestPaging = { mode: 'pae', root: base << 2 };
				if (translateGuestVa(ram, paging, va) === pa) return paging;
			}
		}
	}

	// two-level x86
	const ptIdx2 = (va >>> 12) & 0x3ff;
	const pdIdx2 = va >>> 22;
	pts = 0;
	for (let pg = 0; pg < pages && pts < 8; pg++) {
		if ((u32[(pg << 10) + ptIdx2] & 0xfffff001) >>> 0 !== (frame | 1) >>> 0) continue;
		pts++;
		const pt = pg << 12;
		for (let pg2 = 0; pg2 < pages; pg2++) {
			if ((u32[(pg2 << 10) + pdIdx2] & 0xfffff001) >>> 0 !== (pt | 1) >>> 0) continue;
			const pd = pg2 << 12;
			if ((u32[(pg2 << 10) + 0x300] & 0xfffff001) >>> 0 !== (pd | 1) >>> 0) continue;
			const paging: GuestPaging = { mode: 'x86', root: pd };
			if (translateGuestVa(ram, paging, va) === pa) return paging;
		}
	}
	return null;
}

interface DesktopCandidate {
	layout: NtWndLayout;
	phys: number;
	// the object's own kernel address (pSelf)
	self: number;
}

function isDesktopAt(ram: Uint8Array, layout: NtWndLayout, phys: number, w: number, h: number): boolean {
	if (phys < 0 || (phys & 3) !== 0 || phys + 0xc0 > ram.length) return false;
	// the object must not cross a page, the desktop window is always one of the first allocations
	if ((phys & 0xfff) + layout.rcClient + 16 > 0x1000) return false;
	const self = readU32(ram, phys + layout.self);
	if (self === 0 || ((self ^ phys) & 0xfff) !== 0) return false;
	if (self < 0x80000000) return false;
	if ((readU16(ram, phys + layout.fnid) & FNID_MASK) !== FNID_DESKTOP) return false;
	if (readU32(ram, phys) === 0) return false;
	const rc = phys + layout.rcWindow;
	return (
		readI32(ram, rc) === 0 &&
		readI32(ram, rc + 4) === 0 &&
		readI32(ram, rc + 8) === w &&
		readI32(ram, rc + 12) === h
	);
}

// One pass over RAM for the (0, 0, w, h) rcWindow of every layout's desktop window.
function scanDesktops(ram: Uint8Array, w: number, h: number): DesktopCandidate[] {
	const out: DesktopCandidate[] = [];
	if ((ram.byteOffset & 3) !== 0) return out;
	const i32 = new Int32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
	const limit = i32.length - 8;
	for (let idx = 64; idx < limit; idx++) {
		if (i32[idx + 2] !== w || i32[idx + 3] !== h || i32[idx] !== 0 || i32[idx + 1] !== 0) continue;
		const rc = idx << 2;
		for (let l = 0; l < NT_LAYOUTS.length; l++) {
			const layout = NT_LAYOUTS[l];
			const phys = rc - layout.rcWindow;
			if (isDesktopAt(ram, layout, phys, w, h)) {
				out.push({ layout, phys, self: readU32(ram, phys + layout.self) });
			}
		}
		if (out.length >= 64) break;
	}
	return out;
}

function layoutFor(era: GuestWindowEra): NtWndLayout {
	for (let i = 0; i < NT_LAYOUTS.length; i++) {
		if (NT_LAYOUTS[i].era === era) return NT_LAYOUTS[i];
	}
	return NT_LAYOUTS[0];
}

interface WalkStats {
	windows: number;
	visible: number;
	titled: number;
	badTitles: number;
}

// Window objects reached from the desktop, verified by their self field, in list order.
function walkWindows(
	ram: Uint8Array,
	root: GuestWindowRoot,
	layout: NtWndLayout,
	options: EnumerateGuestWindowsOptions,
	out: GuestWindowInfo[] | null,
	stats: WalkStats
): boolean {
	const seen = new Set<number>();
	const paging = root.paging;
	let foregroundFound = false;

	const visit = (firstVa: number, parentHwnd: number, depth: number, parentVa: number): boolean => {
		let va = firstVa;
		let z = 0;
		while (va !== 0) {
			if (seen.has(va) || seen.size >= MAX_WINDOWS) return false;
			seen.add(va);
			const phys = translateGuestVa(ram, paging, va);
			if (phys < 0 || phys + layout.rcClient + 16 > ram.length) return false;
			// an object that straddles a page is read per page; the head and links of any window fit
			// in its first page in practice, so a split object is read through readVirtU32
			const rd = (off: number): number => {
				if ((phys & 0xfff) + off + 4 <= 0x1000) return readU32(ram, phys + off);
				return readVirtU32(ram, paging, va + off) ?? 0;
			};
			const self = rd(layout.self);
			if (self !== va) return false;
			if (rd(layout.parent) !== parentVa) return false;
			const hwnd = rd(0);
			const style = rd(layout.style) | 0;
			const exStyle = rd(layout.exStyle) | 0;
			const state = rd(layout.state);
			const visible = (style & WS_VISIBLE) !== 0;
			stats.windows++;
			if (visible) stats.visible++;

			let title = '';
			if (layout.strName >= 0) {
				const len = rd(layout.strName);
				const max = rd(layout.strName + 4) & 0x7fffffff;
				const buffer = rd(layout.strName + 8);
				if (len > 0 && buffer !== 0) {
					if ((len & 1) === 0 && len <= max && len <= 0x10000) {
						const t = readVirtUtf16(ram, paging, buffer, len);
						if (t !== null) {
							title = t;
							stats.titled++;
						} else {
							stats.badTitles++;
						}
					} else {
						stats.badTitles++;
					}
				}
			}
			let className = '';
			if (layout.pcls >= 0) {
				const pcls = rd(layout.pcls);
				if (pcls !== 0) {
					const clsPa = translateGuestVa(ram, paging, pcls);
					if (clsPa >= 0) {
						if (layout.clsAnsiName >= 0) {
							const namePtr = readVirtU32(ram, paging, pcls + layout.clsAnsiName);
							if (namePtr) className = readVirtAnsi(ram, paging, namePtr) ?? '';
						}
						if (className === '' && layout.clsAtom >= 0) {
							const atom = readVirtU32(ram, paging, pcls + layout.clsAtom);
							if (atom !== null) className = `#${atom & 0xffff}`;
						}
					}
				}
			}
			// versioned classes (XP side by side) carry a "6.0.2600.5512!" prefix
			const bang = className.lastIndexOf('!');
			if (bang >= 0) className = className.slice(bang + 1);

			const active = (state & STATE_FRAMEON) !== 0 && visible && !foregroundFound && depth === 0;
			if (active) foregroundFound = true;

			if (out && (!options.visibleOnly || visible)) {
				const rw = phys + layout.rcWindow;
				const rcRead = (off: number): number =>
					(phys & 0xfff) + layout.rcWindow + off + 4 <= 0x1000
						? readI32(ram, rw + off)
						: (readVirtU32(ram, paging, va + layout.rcWindow + off) ?? 0) | 0;
				const l = rcRead(0);
				const t = rcRead(4);
				const r = rcRead(8);
				const b = rcRead(12);
				const cl = rcRead(16);
				const ct = rcRead(20);
				const cr = rcRead(24);
				const cb = rcRead(28);
				const ownerVa = rd(layout.owner);
				let owner = 0;
				if (ownerVa !== 0) {
					const ownerPa = translateGuestVa(ram, paging, ownerVa);
					if (ownerPa >= 0) owner = readU32(ram, ownerPa);
				}
				out.push({
					hwnd,
					parent: parentHwnd,
					owner,
					x: l,
					y: t,
					width: r - l,
					height: b - t,
					clientX: cl,
					clientY: ct,
					clientWidth: cr - cl,
					clientHeight: cb - ct,
					zOrder: z,
					depth,
					visible,
					minimized: (style & WS_MINIMIZE) !== 0,
					maximized: (style & WS_MAXIMIZE) !== 0,
					popup: (style & WS_POPUP) !== 0,
					child: (style & WS_CHILD) !== 0,
					active,
					style,
					exStyle,
					title,
					className,
				});
			}
			if (options.children) {
				const childVa = rd(layout.child);
				if (childVa !== 0 && !visit(childVa, hwnd, depth + 1, va)) return false;
			}
			va = rd(layout.next);
			z++;
		}
		return true;
	};

	const deskPhys = root.desktopPhys;
	const firstChild = readU32(ram, deskPhys + layout.child);
	return visit(firstChild, readU32(ram, deskPhys), 0, root.desktopVa);
}

function rootStats(ram: Uint8Array, root: GuestWindowRoot): WalkStats | null {
	const stats: WalkStats = { windows: 0, visible: 0, titled: 0, badTitles: 0 };
	const small = smallLayoutFor(root.era);
	const ok = small
		? walkSmallWindows(ram, root, small, {}, null, stats)
		: walkWindows(ram, root, layoutFor(root.era), { children: false }, null, stats);
	return ok ? stats : null;
}

function makeRoot(ram: Uint8Array, cand: DesktopCandidate, w: number, h: number): GuestWindowRoot | null {
	const paging = deriveGuestPaging(ram, cand.self, cand.phys);
	if (!paging) return null;
	return {
		era: cand.layout.era,
		desktopPhys: cand.phys,
		desktopVa: cand.self,
		paging,
		heapBase: 0,
		textBase: -1,
		atomBase: -1,
		screenWidth: w,
		screenHeight: h,
	};
}

// Rates a desktop: the interactive one has the most visible windows. XP and 7 share every
// field up to strName, so a layout that reads bad titles loses to the one that reads them.
function scoreRoot(stats: WalkStats): number {
	return stats.visible * 1000 + stats.titled * 10 + stats.windows - stats.badTitles * 100;
}

// Windows 9x and 3.x window objects. Windows 95, 98 and ME keep them in a 32-bit USER heap with
// 32-bit heap offsets as links; Windows 3.1 keeps them in USER's 16-bit data segment with near
// offsets (the HWND itself) as links. Rectangles are 16-bit. Window text sits in a separate
// 16-bit local heap as fixed blocks, so a text field is the offset of the string there.
interface SmallWndLayout {
	era: 'win9x' | 'win16';
	link: 2 | 4;
	next: number;
	child: number;
	parent: number;
	owner: number;
	rcWindow: number;
	rcClient: number;
	flags: number;
	style: number;
	exStyle: number;
	text: number;
	// Windows 9x: the class atom sits in the window; Windows 3.1: a near pointer to the class
	classAtom: number;
	classPtr: number;
	hwnd16: number;
	// last active window field, the window itself for a desktop
	self: number;
}

const WIN9X_LAYOUT: SmallWndLayout = {
	era: 'win9x',
	link: 4,
	next: 0x00,
	child: 0x04,
	parent: 0x08,
	owner: 0x0c,
	rcWindow: 0x10,
	rcClient: 0x18,
	flags: 0x2c,
	style: 0x30,
	exStyle: 0x34,
	text: 0x40,
	classAtom: 0x56,
	classPtr: -1,
	hwnd16: 0x46,
	self: 0x48,
};

const WIN16_LAYOUT: SmallWndLayout = {
	era: 'win16',
	link: 2,
	next: 0x00,
	child: 0x02,
	parent: 0x04,
	owner: 0x06,
	rcWindow: 0x08,
	rcClient: 0x10,
	flags: 0x24,
	style: 0x28,
	exStyle: 0x2c,
	text: 0x32,
	classAtom: -1,
	classPtr: 0x1c,
	hwnd16: -1,
	self: -1,
};

// linear address where Windows 9x maps the current page directory
const WIN9X_PAGEDIR_VA = 0xffbfe000;

// USER class objects in Windows 3.1 start with a near next pointer and the "NK" signature
const WIN16_CLASS_MAGIC = 0x4b4e;

function smallLayoutFor(era: GuestWindowEra): SmallWndLayout | null {
	if (era === 'win9x') return WIN9X_LAYOUT;
	if (era === 'win16') return WIN16_LAYOUT;
	return null;
}

function readVirtU16(ram: Uint8Array, paging: GuestPaging, va: number): number | null {
	const lo = translateGuestVa(ram, paging, va);
	if (lo < 0) return null;
	if ((va & 0xfff) !== 0xfff || paging.mode === 'flat') return lo + 1 < ram.length ? readU16(ram, lo) : null;
	const hi = translateGuestVa(ram, paging, va + 1);
	return hi < 0 ? null : ram[lo] | (ram[hi] << 8);
}

function readVirtI16(ram: Uint8Array, paging: GuestPaging, va: number): number {
	const v = readVirtU16(ram, paging, va) ?? 0;
	return v >= 0x8000 ? v - 0x10000 : v;
}

function readSmallLink(
	ram: Uint8Array,
	root: GuestWindowRoot,
	layout: SmallWndLayout,
	off: number,
	field: number
): number | null {
	const va = (root.heapBase + off + field) >>> 0;
	return layout.link === 4 ? readVirtU32(ram, root.paging, va) : readVirtU16(ram, root.paging, va);
}

// A fixed block in a Windows 16-bit local heap: the 4-byte arena header in front of the data
// holds the previous arena offset with the busy bit and the next arena offset.
function localHeapStringAt(ram: Uint8Array, paging: GuestPaging, base: number, off: number): string | null {
	if (off < 8 || off > 0xfff0) return null;
	const prev = readVirtU16(ram, paging, base + off - 4);
	const next = readVirtU16(ram, paging, base + off - 2);
	if (prev === null || next === null || !(prev & 1) || (prev & ~3) >= off - 4 || next <= off) return null;
	if (next - off > 0x400) return null;
	const s = readVirtAnsi(ram, paging, base + off);
	if (s === null || s.length >= next - off) return null;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c < 0x20 || c === 0x7f) return null;
	}
	return s;
}

// Linear address of the local heap holding window text, from the text offsets of a few windows:
// the arena header in front of a candidate string must chain back to its neighbour, then every
// other window's offset must land on a string block too.
function findTextHeap(ram: Uint8Array, paging: GuestPaging, offsets: readonly number[]): number {
	const uniq = Array.from(new Set(offsets.filter((o) => o >= 8 && o < 0xfff0)));
	if (uniq.length === 0) return -1;
	const t = uniq[0];
	const need = Math.min(uniq.length, 4);
	const end = Math.min(ram.length - 0x200, paging.mode === 'flat' ? 64 * 1024 * 1024 : ram.length);
	let tried = 0;
	for (let x = 8; x < end && tried < 16; x += 2) {
		const c = ram[x];
		if (c < 0x20 || c > 0x7e) continue;
		const prev = readU16(ram, x - 4);
		if (!(prev & 1)) continue;
		const prevOff = prev & ~3;
		if (prevOff >= t - 4) continue;
		const next = readU16(ram, x - 2);
		if (next <= t || next - t > 0x400) continue;
		// the previous arena's next field points at this arena
		const prevAt = x - 4 - (t - 4 - prevOff);
		if (prevAt < 0 || ((prevAt ^ x) & ~0xfff) !== 0 || readU16(ram, prevAt + 2) !== t - 4) continue;
		let len = 0;
		while (len < next - t && ram[x + len] !== 0) len++;
		if (len >= next - t) continue;
		tried++;
		const bases: number[] = [];
		if (paging.mode === 'flat') {
			bases.push(x - t);
		} else {
			const vas = linearAddressesOf(ram, paging, x, 8);
			for (let i = 0; i < vas.length; i++) bases.push((vas[i] - t) >>> 0);
		}
		for (let b = 0; b < bases.length; b++) {
			let good = 0;
			for (let i = 0; i < uniq.length && good < need; i++) {
				if (localHeapStringAt(ram, paging, bases[b], uniq[i]) !== null) good++;
			}
			if (good >= need) return bases[b];
		}
	}
	return -1;
}

// Linear addresses that one known two-level page directory maps to pa, kernel half first.
function linearAddressesOf(ram: Uint8Array, paging: GuestPaging, pa: number, limit: number): number[] {
	const out: number[] = [];
	if (paging.mode !== 'x86') return out;
	const want = (pa & 0xfffff000) >>> 0;
	for (let n = 0; n < 1024 && out.length < limit; n++) {
		// walk the kernel half (directory entries 512..1023) before the user half
		const j = (n + 512) & 0x3ff;
		const pde = readU32(ram, paging.root + j * 4);
		if (!(pde & 1)) continue;
		if (pde & 0x80) {
			const big = (pde & 0xffc00000) >>> 0;
			if (pa >= big && pa < big + 0x400000) out.push(((j << 22) | (pa - big)) >>> 0);
			continue;
		}
		const pt = (pde & 0xfffff000) >>> 0;
		if (pt + 0x1000 > ram.length) continue;
		for (let i = 0; i < 1024; i++) {
			const pte = readU32(ram, pt + i * 4);
			if (pte & 1 && (pte & 0xfffff000) >>> 0 === want) {
				out.push(((j << 22) | (i << 12) | (pa & 0xfff)) >>> 0);
				if (out.length >= limit) break;
			}
		}
	}
	return out;
}

// Every linear address the two-level page tables give the physical page of pa, kernel half
// first; Windows 9x shares its system arenas between every page directory. The frame match
// alone is weak (any dword with those bits matches), so callers verify what they get.
function findX86MappingsOf(ram: Uint8Array, pa: number, limit: number): { va: number; paging: GuestPaging }[] {
	const out: { va: number; paging: GuestPaging }[] = [];
	if ((ram.byteOffset & 3) !== 0) return out;
	const u32 = new Uint32Array(ram.buffer, ram.byteOffset, ram.byteLength >>> 2);
	const want = ((pa & 0xfffff000) | 1) >>> 0;
	const pts = new Map<number, number>();
	for (let k = 0; k < u32.length && pts.size < 1024; k++) {
		if ((u32[k] & 0xfffff001) >>> 0 !== want) continue;
		pts.set(((k << 2) & ~0xfff) >>> 0, k & 0x3ff);
	}
	if (pts.size === 0) return out;
	const hi: { va: number; paging: GuestPaging }[] = [];
	for (let k = 0; k < u32.length && hi.length + out.length < limit * 4; k++) {
		const v = u32[k];
		if (!(v & 1) || v & 0x80) continue;
		const i = pts.get((v & 0xfffff000) >>> 0);
		if (i === undefined) continue;
		const pd = ((k << 2) & ~0xfff) >>> 0;
		const va = (((k & 0x3ff) << 22) | (i << 12) | (pa & 0xfff)) >>> 0;
		const paging: GuestPaging = { mode: 'x86', root: pd };
		if (translateGuestVa(ram, paging, va) !== pa) continue;
		(va >= 0x80000000 ? hi : out).push({ va, paging });
	}
	return hi.concat(out).slice(0, limit);
}

function atomName(ram: Uint8Array, paging: GuestPaging, tableBase: number, atom: number): string {
	if (atom < 0xc000 || tableBase < 0) return atom ? `#${atom}` : '';
	// a local atom handle is (atom & 0x3fff) << 2; the entry is { next, usage, length, chars }
	const at = tableBase + ((atom & 0x3fff) << 2);
	const len = readVirtU16(ram, paging, at + 4);
	if (len === null) return `#${atom}`;
	const n = len & 0xff;
	let s = '';
	for (let i = 0; i < n; i++) {
		const pa = translateGuestVa(ram, paging, at + 5 + i);
		if (pa < 0) return `#${atom}`;
		const c = ram[pa];
		if (c < 0x20 || c > 0x7e) return `#${atom}`;
		s += String.fromCharCode(c);
	}
	return n > 0 ? s : `#${atom}`;
}

// Physical frame to the first linear page that maps it (kernel half first), for one page
// directory; identity for flat memory.
function reverseFrames(ram: Uint8Array, paging: GuestPaging): Map<number, number> {
	const out = new Map<number, number>();
	if (paging.mode !== 'x86') return out;
	for (let n = 0; n < 1024; n++) {
		const j = (n + 512) & 0x3ff;
		const pde = readU32(ram, paging.root + j * 4);
		if (!(pde & 1) || pde & 0x80) continue;
		const pt = (pde & 0xfffff000) >>> 0;
		if (pt + 0x1000 > ram.length) continue;
		for (let i = 0; i < 1024; i++) {
			const pte = readU32(ram, pt + i * 4);
			if (!(pte & 1)) continue;
			const f = (pte & 0xfffff000) >>> 0;
			if (f < ram.length && !out.has(f)) out.set(f, ((j << 22) | (i << 12)) >>> 0);
		}
	}
	return out;
}

function isAtomEntry(ram: Uint8Array, p: number): boolean {
	const n = ram[p + 4];
	if (n < 2 || n > 80 || p + 5 + n > ram.length) return false;
	const usage = readU16(ram, p + 2);
	if (usage === 0 || usage > 0x1000) return false;
	for (let i = 0; i < n; i++) {
		const c = ram[p + 5 + i];
		if (c < 0x20 || c > 0x7e) return false;
	}
	return true;
}

// USER's local atom table: an atom is 0xC000 | (entry offset >> 2) and the entry is
// { next, usage, length byte, name }. Every class atom in use must resolve to such an entry
// from the same base.
function findAtomTable(ram: Uint8Array, paging: GuestPaging, atoms: readonly number[]): number {
	const uniq = Array.from(new Set(atoms.filter((a) => a >= 0xc000)));
	if (uniq.length === 0) return -1;
	// random text often passes the entry shape for a handful, so all but one atom must resolve
	// (a window can outlive the class atom it was made with)
	const need = uniq.length <= 4 ? uniq.length : uniq.length - 1;
	const h0 = (uniq[0] & 0x3fff) << 2;
	const rev = paging.mode === 'flat' ? null : reverseFrames(ram, paging);
	const end = ram.length - 0x60;
	for (let p = 0; p < end; p += 2) {
		if (!isAtomEntry(ram, p)) continue;
		let base: number;
		if (rev) {
			const page = rev.get((p & 0xfffff000) >>> 0);
			if (page === undefined) continue;
			base = (page + (p & 0xfff) - h0) >>> 0;
		} else {
			base = p - h0;
			if (base < 0) continue;
		}
		let good = 0;
		let bad = 0;
		for (let i = 0; i < uniq.length && bad <= uniq.length - need; i++) {
			const at = translateGuestVa(ram, paging, base + ((uniq[i] & 0x3fff) << 2));
			if (at >= 0 && isAtomEntry(ram, at)) good++;
			else bad++;
		}
		if (good >= need) return base;
	}
	return -1;
}

function walkSmallWindows(
	ram: Uint8Array,
	root: GuestWindowRoot,
	layout: SmallWndLayout,
	options: EnumerateGuestWindowsOptions,
	out: GuestWindowInfo[] | null,
	stats: WalkStats
): boolean {
	const paging = root.paging;
	const seen = new Set<number>();
	let foregroundFound = false;
	const at = (off: number, field: number): number => (root.heapBase + off + field) >>> 0;
	const hwndOf = (off: number): number => {
		if (layout.hwnd16 < 0) return off;
		const h = readVirtU16(ram, paging, at(off, layout.hwnd16));
		return h ? h : off;
	};

	const visit = (first: number, parentOff: number, parentHwnd: number, depth: number): boolean => {
		let off = first;
		let z = 0;
		while (off !== 0) {
			if (seen.has(off) || seen.size >= MAX_WINDOWS) return false;
			seen.add(off);
			if (readSmallLink(ram, root, layout, off, layout.parent) !== parentOff) return false;
			const style = (readVirtU32(ram, paging, at(off, layout.style)) ?? 0) | 0;
			const exStyle = (readVirtU32(ram, paging, at(off, layout.exStyle)) ?? 0) | 0;
			const flags = readVirtU32(ram, paging, at(off, layout.flags)) ?? 0;
			const visible = (style & WS_VISIBLE) !== 0;
			const hwnd = hwndOf(off);
			stats.windows++;
			if (visible) stats.visible++;
			if (out && (!options.visibleOnly || visible)) {
				let title = '';
				const textOff = readVirtU16(ram, paging, at(off, layout.text)) ?? 0;
				if (textOff !== 0 && root.textBase >= 0) {
					title = localHeapStringAt(ram, paging, root.textBase, textOff) ?? '';
				}
				let className = '';
				if (layout.classAtom >= 0) {
					const atom = readVirtU16(ram, paging, at(off, layout.classAtom)) ?? 0;
					className = atomName(ram, paging, root.atomBase, atom);
				} else if (layout.classPtr >= 0) {
					const cls = readVirtU16(ram, paging, at(off, layout.classPtr)) ?? 0;
					if (cls !== 0 && readVirtU16(ram, paging, at(cls, 2)) === WIN16_CLASS_MAGIC) {
						const atom = readVirtU16(ram, paging, at(cls, 4)) ?? 0;
						className = atomName(ram, paging, root.atomBase, atom);
					}
				}
				const rc = (field: number): number => readVirtI16(ram, paging, at(off, field));
				const l = rc(layout.rcWindow);
				const t = rc(layout.rcWindow + 2);
				const r = rc(layout.rcWindow + 4);
				const b = rc(layout.rcWindow + 6);
				const cl = rc(layout.rcClient);
				const ct = rc(layout.rcClient + 2);
				const cr = rc(layout.rcClient + 4);
				const cb = rc(layout.rcClient + 6);
				const ownerOff = readSmallLink(ram, root, layout, off, layout.owner) ?? 0;
				const active = (flags & STATE_FRAMEON) !== 0 && visible && !foregroundFound && depth === 0;
				if (active) foregroundFound = true;
				out.push({
					hwnd,
					parent: parentHwnd,
					owner: ownerOff ? hwndOf(ownerOff) : 0,
					x: l,
					y: t,
					width: r - l,
					height: b - t,
					clientX: cl,
					clientY: ct,
					clientWidth: cr - cl,
					clientHeight: cb - ct,
					zOrder: z,
					depth,
					visible,
					minimized: (style & WS_MINIMIZE) !== 0,
					maximized: (style & WS_MAXIMIZE) !== 0,
					popup: (style & WS_POPUP) !== 0,
					child: (style & WS_CHILD) !== 0,
					active,
					style,
					exStyle,
					title,
					className,
				});
			}
			if (options.children) {
				const child = readSmallLink(ram, root, layout, off, layout.child);
				if (child === null) return false;
				if (child !== 0 && !visit(child, off, hwnd, depth + 1)) return false;
			}
			const next = readSmallLink(ram, root, layout, off, layout.next);
			if (next === null) return false;
			off = next;
			z++;
		}
		return true;
	};
	const deskOff = root.desktopVa;
	const first = readSmallLink(ram, root, layout, deskOff, layout.child);
	if (first === null) return false;
	return visit(first, deskOff, hwndOf(deskOff), 0);
}

function isSmallDesktopAt(ram: Uint8Array, layout: SmallWndLayout, phys: number, w: number, h: number): boolean {
	if (phys < 0 || phys + 0x60 > ram.length) return false;
	if (paging4kCrosses(phys, layout)) return false;
	const rd = layout.link === 4 ? readU32 : readU16;
	if (rd(ram, phys + layout.next) !== 0 || rd(ram, phys + layout.parent) !== 0 || rd(ram, phys + layout.owner) !== 0)
		return false;
	if (rd(ram, phys + layout.child) === 0) return false;
	if (!(readU32(ram, phys + layout.style) & WS_VISIBLE)) return false;
	for (const rc of [layout.rcWindow, layout.rcClient]) {
		if (readU16(ram, phys + rc) !== 0 || readU16(ram, phys + rc + 2) !== 0) return false;
		if (readU16(ram, phys + rc + 4) !== w || readU16(ram, phys + rc + 6) !== h) return false;
	}
	return true;
}

function paging4kCrosses(phys: number, layout: SmallWndLayout): boolean {
	return layout.link === 4 && (phys & 0xfff) + 0x60 > 0x1000;
}

// Windows 9x: the desktop's last active field is its own heap offset, which shares the page
// offset of its physical address since the heap starts on a page; its linear address comes from
// the page tables that map that page.
function makeWin9xRoot(ram: Uint8Array, phys: number, w: number, h: number): GuestWindowRoot | null {
	const self = readU32(ram, phys + WIN9X_LAYOUT.self);
	if (self === 0 || self >= 0x01000000 || ((self ^ phys) & 0xfff) !== 0) return null;
	// USER's 32-bit heap lives in the shared arena (0x80000000 to 0xBFFFFFFF). A page table page
	// read as a directory can also give a walkable but wrong mapping, so the directory must also
	// map itself at 0xFFBFE000 as the Windows 9x memory manager does.
	const maps = findX86MappingsOf(ram, phys, 64).filter(
		(m) =>
			m.va >= 0x80000000 &&
			m.va < 0xc0000000 &&
			translateGuestVa(ram, m.paging, WIN9X_PAGEDIR_VA) === m.paging.root
	);
	for (let i = 0; i < maps.length; i++) {
		const root: GuestWindowRoot = {
			era: 'win9x',
			desktopPhys: phys,
			desktopVa: self,
			paging: maps[i].paging,
			heapBase: (maps[i].va - self) >>> 0,
			textBase: -1,
			atomBase: -1,
			screenWidth: w,
			screenHeight: h,
		};
		const stats: WalkStats = { windows: 0, visible: 0, titled: 0, badTitles: 0 };
		if (walkSmallWindows(ram, root, WIN9X_LAYOUT, {}, null, stats) && stats.windows > 0) return root;
	}
	return null;
}

// Windows 3.1: the desktop HWND is its offset in USER's data segment, and its first child's
// parent field holds that same offset, which fixes the segment base.
function makeWin16Root(ram: Uint8Array, phys: number, w: number, h: number): GuestWindowRoot | null {
	const child = readU16(ram, phys + WIN16_LAYOUT.child);
	for (let hwnd = 2; hwnd < 0x10000; hwnd += 2) {
		const base = phys - hwnd;
		if (base < 0) break;
		const c = base + child;
		if (c + 0x40 > ram.length || readU16(ram, c + WIN16_LAYOUT.parent) !== hwnd) continue;
		const root: GuestWindowRoot = {
			era: 'win16',
			desktopPhys: phys,
			desktopVa: hwnd,
			paging: { mode: 'flat', root: 0 },
			heapBase: base,
			textBase: -1,
			atomBase: base,
			screenWidth: w,
			screenHeight: h,
		};
		const stats: WalkStats = { windows: 0, visible: 0, titled: 0, badTitles: 0 };
		if (walkSmallWindows(ram, root, WIN16_LAYOUT, { children: true }, null, stats) && stats.windows > 1)
			return root;
	}
	return null;
}

function attachTextHeap(ram: Uint8Array, root: GuestWindowRoot): void {
	const layout = smallLayoutFor(root.era);
	if (!layout) return;
	const offsets: number[] = [];
	const atoms: number[] = [];
	const seen = new Set<number>();
	const collect = (off: number, depth: number): void => {
		let cur = off;
		while (cur !== 0 && !seen.has(cur) && seen.size < MAX_WINDOWS) {
			seen.add(cur);
			const t = readVirtU16(ram, root.paging, (root.heapBase + cur + layout.text) >>> 0) ?? 0;
			if (t !== 0) offsets.push(t);
			if (layout.classAtom >= 0) {
				const a = readVirtU16(ram, root.paging, (root.heapBase + cur + layout.classAtom) >>> 0) ?? 0;
				if (a) atoms.push(a);
			}
			if (depth < 8) {
				const c = readSmallLink(ram, root, layout, cur, layout.child) ?? 0;
				if (c) collect(c, depth + 1);
			}
			cur = readSmallLink(ram, root, layout, cur, layout.next) ?? 0;
		}
	};
	collect(readSmallLink(ram, root, layout, root.desktopVa, layout.child) ?? 0, 0);
	root.textBase = findTextHeap(ram, root.paging, offsets);
	if (root.era === 'win9x') root.atomBase = findAtomTable(ram, root.paging, atoms);
}

// One pass for the 16-bit (0, 0, w, h) window and client rectangles of a 9x or 3.x desktop.
function scanSmallDesktops(ram: Uint8Array, w: number, h: number): GuestWindowRoot | null {
	const end = ram.length - 0x60;
	const wh = ((h << 16) | w) >>> 0;
	for (let x = 0x20; x < end; x += 2) {
		if (
			readU16(ram, x + 4) !== w ||
			readU16(ram, x + 6) !== h ||
			readU16(ram, x) !== 0 ||
			readU16(ram, x + 2) !== 0
		)
			continue;
		if (readU32(ram, x + 8) !== 0 || readU32(ram, x + 12) !== wh) continue;
		const p9x = x - WIN9X_LAYOUT.rcWindow;
		if ((p9x & 3) === 0 && isSmallDesktopAt(ram, WIN9X_LAYOUT, p9x, w, h)) {
			const root = makeWin9xRoot(ram, p9x, w, h);
			if (root) return root;
		}
		const p16 = x - WIN16_LAYOUT.rcWindow;
		if (isSmallDesktopAt(ram, WIN16_LAYOUT, p16, w, h)) {
			const root = makeWin16Root(ram, p16, w, h);
			if (root) return root;
		}
	}
	return null;
}

function validateSmallRoot(ram: Uint8Array, root: GuestWindowRoot, w: number, h: number): boolean {
	const layout = smallLayoutFor(root.era);
	if (!layout || !isSmallDesktopAt(ram, layout, root.desktopPhys, w, h)) return false;
	return translateGuestVa(ram, root.paging, root.heapBase + root.desktopVa) === root.desktopPhys;
}

// Windows 9x and 3.x desktops of stock vibeDOS snapshots (USER heap and text heap included).
type KnownSmallDesktop = Omit<GuestWindowRoot, 'screenWidth' | 'screenHeight'>;
const KNOWN_SMALL_DESKTOPS: readonly KnownSmallDesktop[] = [
	{
		// Windows 3.1
		era: 'win16',
		desktopPhys: 0x00055a8c,
		desktopVa: 0x0e8c,
		paging: { mode: 'flat', root: 0 },
		heapBase: 0x00054c00,
		textBase: 0x0004cae0,
		atomBase: 0x00054c00,
	},
	{
		// Windows 95
		era: 'win9x',
		desktopPhys: 0x012954cc,
		desktopVa: 0x000204cc,
		paging: { mode: 'x86', root: 0x006b0000 },
		heapBase: 0x81e40000,
		textBase: 0x802bd7a0,
		atomBase: 0x802ac9a0,
	},
	{
		// Windows 98 SE (1024x768x32bpp)
		era: 'win9x',
		desktopPhys: 0x004e350c,
		desktopVa: 0x0002050c,
		paging: { mode: 'x86', root: 0x007e8000 },
		heapBase: 0x81f84000,
		textBase: 0x8055a220,
		atomBase: 0x80364960,
	},
	{
		// Windows ME
		era: 'win9x',
		desktopPhys: 0x01ef750c,
		desktopVa: 0x0002050c,
		paging: { mode: 'x86', root: 0x005e2000 },
		heapBase: 0x82149000,
		textBase: 0x806ac560,
		atomBase: 0x80587560,
	},
];

// The text heap moves when USER grows its segment; a stale base reads no titles at all.
function textBaseStillValid(ram: Uint8Array, root: GuestWindowRoot): boolean {
	const list = enumerateGuestWindows(ram, root, { children: true });
	return list !== null && list.some((w) => w.title !== '');
}

export interface DetectGuestWindowsOptions {
	// scan guests above 512 MiB too (about 1 s for 2 GiB); off for passive polling
	allowLargeScan?: boolean;
	// ignore the stock snapshot table and scan (tests of the cold boot path)
	skipKnown?: boolean;
}

export function detectGuestWindows(
	ram: Uint8Array,
	screenWidth: number,
	screenHeight: number,
	options: DetectGuestWindowsOptions = {}
): GuestWindowRoot | null {
	const w = Math.trunc(screenWidth);
	const h = Math.trunc(screenHeight);
	if (w < 160 || h < 100 || w > 8192 || h > 8192) return null;

	for (let i = 0; i < KNOWN_DESKTOPS.length && !options.skipKnown; i++) {
		const k = KNOWN_DESKTOPS[i];
		const layout = layoutFor(k.era);
		if (!isDesktopAt(ram, layout, k.wnd, w, h)) continue;
		const self = readU32(ram, k.wnd + layout.self);
		if (translateGuestVa(ram, k.paging, self) !== k.wnd) continue;
		const root: GuestWindowRoot = {
			era: k.era,
			desktopPhys: k.wnd,
			desktopVa: self,
			paging: k.paging,
			heapBase: 0,
			textBase: -1,
			atomBase: -1,
			screenWidth: w,
			screenHeight: h,
		};
		if (rootStats(ram, root)) return root;
	}

	for (let i = 0; i < KNOWN_SMALL_DESKTOPS.length && !options.skipKnown; i++) {
		const k = KNOWN_SMALL_DESKTOPS[i];
		const root: GuestWindowRoot = { ...k, paging: { ...k.paging }, screenWidth: w, screenHeight: h };
		if (!validateSmallRoot(ram, root, w, h) || !rootStats(ram, root)) continue;
		if (root.textBase >= 0 && !textBaseStillValid(ram, root)) attachTextHeap(ram, root);
		return root;
	}

	if (ram.length > LARGE_RAM_BYTES && !options.allowLargeScan) return null;

	const cands = scanDesktops(ram, w, h);
	let best: GuestWindowRoot | null = null;
	let bestScore = -Infinity;
	// one paging derivation serves every desktop of the same session
	let lastPaging: GuestPaging | null = null;
	for (let i = 0; i < cands.length; i++) {
		const cand = cands[i];
		let root: GuestWindowRoot | null = null;
		if (lastPaging && translateGuestVa(ram, lastPaging, cand.self) === cand.phys) {
			root = {
				era: cand.layout.era,
				desktopPhys: cand.phys,
				desktopVa: cand.self,
				paging: lastPaging,
				heapBase: 0,
				textBase: -1,
				atomBase: -1,
				screenWidth: w,
				screenHeight: h,
			};
		} else {
			root = makeRoot(ram, cand, w, h);
		}
		if (!root) continue;
		lastPaging = root.paging;
		const stats = rootStats(ram, root);
		if (!stats) continue;
		const score = scoreRoot(stats);
		if (score > bestScore) {
			bestScore = score;
			best = root;
		}
	}
	if (best) return best;
	const small = scanSmallDesktops(ram, w, h);
	if (small) attachTextHeap(ram, small);
	return small;
}

function validateRoot(ram: Uint8Array, root: GuestWindowRoot, w: number, h: number): boolean {
	if (smallLayoutFor(root.era)) return validateSmallRoot(ram, root, w, h);
	const layout = layoutFor(root.era);
	if (!isDesktopAt(ram, layout, root.desktopPhys, w, h)) return false;
	return translateGuestVa(ram, root.paging, root.desktopVa) === root.desktopPhys;
}

export function enumerateGuestWindows(
	ram: Uint8Array,
	root: GuestWindowRoot,
	options: EnumerateGuestWindowsOptions = {}
): GuestWindowInfo[] | null {
	const out: GuestWindowInfo[] = [];
	const stats: WalkStats = { windows: 0, visible: 0, titled: 0, badTitles: 0 };
	// a list caught mid-update (the guest links a window while we walk) reads as broken; the
	// caller keeps its previous list for that frame
	const small = smallLayoutFor(root.era);
	const ok = small
		? walkSmallWindows(ram, root, small, options, out, stats)
		: walkWindows(ram, root, layoutFor(root.era), options, out, stats);
	if (!ok) return null;
	return out;
}

// Hides the guest's own cursor by setting the show count of every input queue that owns a
// window to -1 (the value SetGlobalCursorLevel uses for "no mouse"), so win32k stops drawing it
// the next time it updates the cursor image. Re-applied each call because ShowCursor(TRUE)
// raises the count again. Returns the number of queues written, or -1 where the layout has no
// verified queue offset.
export function hideGuestCursor(ram: Uint8Array, root: GuestWindowRoot): number {
	if (smallLayoutFor(root.era)) return -1;
	const layout = layoutFor(root.era);
	if (layout.qCursorLevel < 0) return -1;
	const paging = root.paging;
	const queues = new Set<number>();
	const threads = new Set<number>();
	let va = readU32(ram, root.desktopPhys + layout.child);
	let guard = 0;
	while (va !== 0 && guard++ < MAX_WINDOWS) {
		const phys = translateGuestVa(ram, paging, va);
		if (phys < 0) break;
		const pti = readU32(ram, phys + layout.pti);
		const rpdesk = readU32(ram, phys + layout.rpdesk);
		if (pti !== 0 && !threads.has(pti)) {
			threads.add(pti);
			// THREADINFO: ..., ppi, pq, spklActive, pcti, rpdesk, pDeskInfo; find rpdesk, step back
			for (let off = 0x20; off < 0x100; off += 4) {
				const v = readVirtU32(ram, paging, pti + off);
				if (v === null) break;
				if (v !== rpdesk) continue;
				const pq = readVirtU32(ram, paging, pti + off - layout.tiPqBeforeRpdesk);
				if (pq && pq >= 0x80000000) queues.add(pq);
				break;
			}
		}
		va = readU32(ram, phys + layout.next);
	}
	let written = 0;
	for (const pq of queues) {
		const at = translateGuestVa(ram, paging, pq + layout.qCursorLevel);
		if (at < 0 || (at & 0xfff) > 0xffc) continue;
		const level = readI32(ram, at);
		// a sane show count is a small number; anything else means the offset does not fit
		if (level < -64 || level > 64) continue;
		if (level >= 0) writeI32(ram, at, -1);
		written++;
	}
	return written;
}

export class GuestWindowSync {
	private root: GuestWindowRoot | null = null;
	private ram: Uint8Array | null = null;
	private lastScanMs = -Infinity;
	private lastScanWidth = 0;
	private lastScanHeight = 0;
	private failedScans = 0;
	private lastList: GuestWindowInfo[] = [];
	private readonly scanIntervalMs: number;

	constructor(options?: { scanIntervalMs?: number }) {
		this.scanIntervalMs = Math.max(0, options?.scanIntervalMs ?? DEFAULT_SCAN_INTERVAL_MS);
	}

	reset(): void {
		this.root = null;
		this.ram = null;
		this.lastScanMs = -Infinity;
		this.lastScanWidth = 0;
		this.lastScanHeight = 0;
		this.failedScans = 0;
		this.lastList = [];
	}

	getRoot(): GuestWindowRoot | null {
		return this.root ? { ...this.root, paging: { ...this.root.paging } } : null;
	}

	isActive(): boolean {
		return this.root !== null;
	}

	detect(
		ram: Uint8Array,
		screenWidth: number,
		screenHeight: number,
		forceScan = false,
		allowLargeScan = false
	): GuestWindowRoot | null {
		const w = Math.trunc(screenWidth);
		const h = Math.trunc(screenHeight);
		this.ram = ram;
		if (this.root) {
			if (validateRoot(ram, this.root, w, h)) return this.root;
			this.root = null;
			this.lastList = [];
		}
		const large = ram.length > LARGE_RAM_BYTES;
		const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
		const sizeChanged = w !== this.lastScanWidth || h !== this.lastScanHeight;
		// failed scans back off (1 s up to 8 s, 30 s above 512 MiB); a mode change rescans at once
		const cap = large ? MAX_SCAN_INTERVAL_LARGE_MS : MAX_SCAN_INTERVAL_MS;
		const interval = Math.min(cap, this.scanIntervalMs * 2 ** Math.min(this.failedScans, 8));
		if (!forceScan && !sizeChanged && now - this.lastScanMs < interval) return null;
		this.lastScanMs = now;
		this.lastScanWidth = w;
		this.lastScanHeight = h;
		this.root = detectGuestWindows(ram, w, h, { allowLargeScan: allowLargeScan || forceScan });
		this.failedScans = this.root ? 0 : this.failedScans + 1;
		return this.root;
	}

	// The window list, front to back. A walk that hits a list in the middle of an update returns
	// the previous frame's list.
	enumerate(ram?: Uint8Array, options: EnumerateGuestWindowsOptions = {}): GuestWindowInfo[] {
		const mem = ram ?? this.ram;
		if (!mem || !this.root) return [];
		const list = enumerateGuestWindows(mem, this.root, options);
		if (list) this.lastList = list;
		return this.lastList;
	}

	hideCursor(ram?: Uint8Array): number {
		const mem = ram ?? this.ram;
		if (!mem || !this.root) return -1;
		return hideGuestCursor(mem, this.root);
	}
}
