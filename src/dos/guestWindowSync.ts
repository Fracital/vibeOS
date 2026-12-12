// Direct guest-RAM window list for Windows guests in vibeDOS.
// Finds the guest window manager's desktop window in physical RAM and walks its child list, so the
// host can read every top-level window's rectangles, z-order, style, title and class without any
// guest-side helper. NT 4.0, 2000, XP and 7 keep each window as a desktop heap object whose
// header holds its own kernel address (pSelf); a window whose pSelf matches its physical page
// offset and whose rectangle covers the whole screen is a desktop window candidate. The guest's
// page tables are then found by searching RAM for the page table entry that maps that one known
// address pair, which also gives the translation for every other window, title and class.

export type GuestWindowEra = 'nt4' | 'nt5.0' | 'nt5.1' | 'nt6.1';

export interface GuestPaging {
	mode: 'pae' | 'x86';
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
	{ era: 'nt5.1', wnd: 0x042c26e8, paging: { mode: 'pae', root: 0x02cc0040 } }, // Windows XP SP3
	{ era: 'nt5.0', wnd: 0x03fdc6e0, paging: { mode: 'x86', root: 0x00030000 } }, // Windows 2000
	{ era: 'nt4', wnd: 0x01efd610, paging: { mode: 'x86', root: 0x00030000 } }, // Windows NT 4.0
	{ era: 'nt6.1', wnd: 0x1fb1e618, paging: { mode: 'x86', root: 0x136a2000 } }, // Windows 7 (Tiny 7)
];

export interface GuestWindowRoot {
	era: GuestWindowEra;
	// physical address and guest virtual address of the desktop window object
	desktopPhys: number;
	desktopVa: number;
	paging: GuestPaging;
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
	const ok = walkWindows(ram, root, layoutFor(root.era), { children: false }, null, stats);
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
		screenWidth: w,
		screenHeight: h,
	};
}

// Rates a desktop: the interactive one has the most visible windows. XP and 7 share every
// field up to strName, so a layout that reads bad titles loses to the one that reads them.
function scoreRoot(stats: WalkStats): number {
	return stats.visible * 1000 + stats.titled * 10 + stats.windows - stats.badTitles * 100;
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
			screenWidth: w,
			screenHeight: h,
		};
		if (rootStats(ram, root)) return root;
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
	return best;
}

function validateRoot(ram: Uint8Array, root: GuestWindowRoot, w: number, h: number): boolean {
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
	if (!walkWindows(ram, root, layoutFor(root.era), options, out, stats)) return null;
	return out;
}

// Hides the guest's own cursor by setting the show count of every input queue that owns a
// window to -1 (the value SetGlobalCursorLevel uses for "no mouse"), so win32k stops drawing it
// the next time it updates the cursor image. Re-applied each call because ShowCursor(TRUE)
// raises the count again. Returns the number of queues written, or -1 where the layout has no
// verified queue offset.
export function hideGuestCursor(ram: Uint8Array, root: GuestWindowRoot): number {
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
