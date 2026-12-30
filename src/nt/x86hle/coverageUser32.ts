// user32 exports without another handler in the Win32 HRT: dialog tab order,
// character classes, tabbed and grayed text, DDE lParam packing, accelerator
// copies, menu and window queries, keyboard layout and input helpers, the DPI
// and touch APIs of later Windows versions, and shell window registration.

import { CoverageCall, def, defBoth, defConst, type CoverageHost, type CoverageWindow } from './apiCoverageCore';
import { RegValueType } from '../types';

const U32 = 'user32.dll';
const aw = (stem: string): string[] => [`${stem}A`, `${stem}W`];

const WS_TABSTOP = 0x0001_0000;
const WS_GROUP = 0x0002_0000;
const WS_DISABLED = 0x0800_0000;
const WS_EX_CONTROLPARENT = 0x0001_0000;
const ERROR_INVALID_WINDOW_HANDLE = 1400;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_NOT_SUPPORTED = 50;
const ERROR_INVALID_HANDLE = 6;

const win = (c: CoverageCall, h: number): CoverageWindow | undefined => c.host.windows.get(h);
const children = (c: CoverageCall, parent: number): CoverageWindow[] =>
	[...c.host.windows.values()].filter((w) => w.parentHwnd === parent);
const topLevel = (c: CoverageCall): CoverageWindow[] => [...c.host.windows.values()].filter((w) => w.parentHwnd === 0);
const usable = (w: CoverageWindow): boolean => w.visible && w.enabled && (w.style & WS_DISABLED) === 0;

// dialog controls in tab order: creation order, descending into WS_EX_CONTROLPARENT children
const dialogControls = (c: CoverageCall, dlg: number): CoverageWindow[] => {
	const out: CoverageWindow[] = [];
	for (const w of children(c, dlg)) {
		out.push(w);
		if (w.exStyle & WS_EX_CONTROLPARENT) out.push(...dialogControls(c, w.hwnd));
	}
	return out;
};

def(U32, 'GetNextDlgTabItem', 3, (c) => {
	const [dlg, ctl, prev] = [c.arg(0), c.arg(1), c.arg(2)];
	if (!win(c, dlg)) return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	const all = dialogControls(c, dlg).filter((w) => !(w.exStyle & WS_EX_CONTROLPARENT));
	const stops = all.filter((w) => (w.style & WS_TABSTOP) !== 0 && usable(w));
	if (stops.length === 0) return c.ret(ctl);
	const order = prev ? [...all].reverse() : all;
	const start = order.findIndex((w) => w.hwnd === ctl);
	if (start < 0) return c.ret((prev ? stops[stops.length - 1] : stops[0]).hwnd);
	for (let i = 1; i <= order.length; i++) {
		const w = order[(start + i) % order.length];
		if ((w.style & WS_TABSTOP) !== 0 && usable(w)) return c.ret(w.hwnd);
	}
	c.ret(ctl);
});

// a group runs from a WS_GROUP control up to the next one
def(U32, 'GetNextDlgGroupItem', 3, (c) => {
	const [dlg, ctl, prev] = [c.arg(0), c.arg(1), c.arg(2)];
	const all = children(c, dlg);
	const idx = all.findIndex((w) => w.hwnd === ctl);
	if (idx < 0) {
		const first = all.find(usable);
		return c.ret(first ? first.hwnd : 0);
	}
	let start = idx;
	while (start > 0 && (all[start].style & WS_GROUP) === 0) start--;
	let end = idx + 1;
	while (end < all.length && (all[end].style & WS_GROUP) === 0) end++;
	const group = all.slice(start, end);
	const pos = idx - start;
	for (let i = 1; i <= group.length; i++) {
		const w = group[(pos + (prev ? -i : i) + group.length * 2) % group.length];
		if (usable(w)) return c.ret(w.hwnd);
	}
	c.ret(ctl);
});

def(U32, 'IsMenu', 1, (c) => c.ret(c.host.menus.has(c.arg(0)) ? 1 : 0));
def(U32, 'GetCursor', 0, (c) => c.ret(c.host.currentCursor));

let clipRect: [number, number, number, number] | null = null;
def(U32, 'ClipCursor', 1, (c) => {
	const p = c.arg(0);
	clipRect = p === 0 ? null : [c.mem.readI32(p), c.mem.readI32(p + 4), c.mem.readI32(p + 8), c.mem.readI32(p + 12)];
	c.ok();
});
def(U32, 'GetClipCursor', 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const r = clipRect ?? [0, 0, c.host.screenWidth, c.host.screenHeight];
	r.forEach((v, i) => c.mem.writeU32(p + i * 4, v >>> 0));
	c.ok();
});

// ---------------------------------------------------------------------------
// character classes (A forms take a Windows-1252 byte)

// Windows-1252 0x80-0x9F as code points
const CP1252_HIGH = String.fromCharCode(
	0x20ac,
	0x0081,
	0x201a,
	0x0192,
	0x201e,
	0x2026,
	0x2020,
	0x2021,
	0x02c6,
	0x2030,
	0x0160,
	0x2039,
	0x0152,
	0x008d,
	0x017d,
	0x008f,
	0x0090,
	0x2018,
	0x2019,
	0x201c,
	0x201d,
	0x2022,
	0x2013,
	0x2014,
	0x02dc,
	0x2122,
	0x0161,
	0x203a,
	0x0153,
	0x009d,
	0x017e,
	0x0178
);
const charOf = (c: CoverageCall, v: number): string => {
	if (c.wide) return String.fromCharCode(v & 0xffff);
	const b = v & 0xff;
	return b >= 0x80 && b < 0xa0 ? CP1252_HIGH[b - 0x80] : String.fromCharCode(b);
};
def(U32, aw('IsCharAlpha'), 1, (c) => c.ret(/\p{L}/u.test(charOf(c, c.arg(0))) ? 1 : 0));
def(U32, aw('IsCharUpper'), 1, (c) => c.ret(/\p{Lu}/u.test(charOf(c, c.arg(0))) ? 1 : 0));
def(U32, aw('IsCharLower'), 1, (c) => c.ret(/\p{Ll}/u.test(charOf(c, c.arg(0))) ? 1 : 0));

def(U32, 'CharNextExA', 3, (c) => {
	const p = c.arg(1);
	c.ret(p !== 0 && c.mem.readU8(p) !== 0 ? p + 1 : p);
});
def(U32, 'CharPrevExA', 4, (c) => {
	const [start, cur] = [c.arg(1), c.arg(2)];
	c.ret(cur > start ? cur - 1 : start);
});

// US keyboard: VkKeyScan returns the virtual key in the low byte and the shift
// state (1 Shift, 2 Ctrl) in the high byte
const SHIFTED = '~!@#$%^&*()_+{}|:"<>?';
const UNSHIFTED = "`1234567890-=[]\\;',./";
const OEM: Record<string, number> = {
	';': 0xba,
	'=': 0xbb,
	',': 0xbc,
	'-': 0xbd,
	'.': 0xbe,
	'/': 0xbf,
	'`': 0xc0,
	'[': 0xdb,
	'\\': 0xdc,
	']': 0xdd,
	"'": 0xde,
};
export function vkKeyScan(ch: string): number {
	if (/[a-z]/.test(ch)) return ch.toUpperCase().charCodeAt(0);
	if (/[A-Z]/.test(ch)) return 0x100 | ch.charCodeAt(0);
	if (/[0-9]/.test(ch)) return ch.charCodeAt(0);
	if (ch === ' ') return 0x20;
	if (ch === '\r' || ch === '\n') return 0x0d;
	if (ch === '\t') return 0x09;
	if (ch === '\b') return 0x08;
	if (ch === '\x1b') return 0x1b;
	const si = SHIFTED.indexOf(ch);
	if (si >= 0) {
		const base = "`1234567890-=[]\\;',./"['~!@#$%^&*()_+{}|:"<>?'.indexOf(ch)];
		return 0x100 | (/[0-9]/.test(base) ? base.charCodeAt(0) : OEM[base]);
	}
	if (UNSHIFTED.includes(ch) && OEM[ch] !== undefined) return OEM[ch];
	const code = ch.charCodeAt(0);
	if (code >= 1 && code <= 26) return 0x200 | (0x40 + code);
	return 0xffff;
}
def(U32, aw('VkKeyScan'), 1, (c) => c.ret(vkKeyScan(charOf(c, c.arg(0))) & 0xffff));
def(U32, aw('VkKeyScanEx'), 2, (c) => c.ret(vkKeyScan(charOf(c, c.arg(0))) & 0xffff));

// ---------------------------------------------------------------------------
// tabbed and grayed text

const textWidth = async (c: CoverageCall, hdc: number, text: string): Promise<{ cx: number; cy: number }> => {
	if (text === '') {
		const sz = c.scratch(8);
		const s = c.allocStr('X', true);
		await c.callHle('gdi32.dll', 'GetTextExtentPoint32W', [hdc, s, 1, sz]);
		const cy = c.mem.readI32(sz + 4);
		c.mem.heapFree(sz);
		c.mem.heapFree(s);
		return { cx: 0, cy };
	}
	const sz = c.scratch(8);
	const s = c.allocStr(text, true);
	await c.callHle('gdi32.dll', 'GetTextExtentPoint32W', [hdc, s, text.length, sz]);
	const r = { cx: c.mem.readI32(sz), cy: c.mem.readI32(sz + 4) };
	c.mem.heapFree(sz);
	c.mem.heapFree(s);
	return r;
};

// lays out tab-separated segments; returns the x of each segment and the total extent
const layoutTabs = async (
	c: CoverageCall,
	hdc: number,
	text: string,
	nTabs: number,
	tabs: number,
	origin: number
): Promise<{ xs: number[]; parts: string[]; cx: number; cy: number }> => {
	const parts = text.split('\t');
	const stops: number[] = [];
	for (let i = 0; i < nTabs && tabs !== 0; i++) stops.push(c.mem.readI32(tabs + i * 4));
	const ave = (await textWidth(c, hdc, 'x')).cx || 7;
	const every = nTabs === 1 ? Math.abs(stops[0]) : nTabs === 0 ? ave * 8 : 0;
	const xs: number[] = [];
	let x = 0;
	let cy = 0;
	for (let i = 0; i < parts.length; i++) {
		if (i > 0) {
			let next = -1;
			if (every > 0) next = (Math.floor(x / every) + 1) * every;
			else
				for (const s of stops)
					if (Math.abs(s) - origin > x) {
						next = Math.abs(s) - origin;
						break;
					}
			x = next >= 0 ? next : x + ave;
		}
		xs.push(x);
		const ext = await textWidth(c, hdc, parts[i]);
		x += ext.cx;
		cy = Math.max(cy, ext.cy);
	}
	return { xs, parts, cx: x, cy };
};

const counted = (c: CoverageCall, p: number, n: number): string => {
	const len = n < 0 ? (c.wide ? c.mem.wcslenFast(p) : c.mem.strlenFast(p)) : n;
	return c.str(p, c.wide, len);
};

def(U32, aw('TabbedTextOut'), 8, async (c) => {
	const [hdc, x, y, p, n, nTabs, tabs, origin] = [
		c.arg(0),
		c.argI(1),
		c.argI(2),
		c.arg(3),
		c.argI(4),
		c.argI(5),
		c.arg(6),
		c.argI(7),
	];
	const text = counted(c, p, n);
	const lay = await layoutTabs(c, hdc, text, nTabs, tabs, origin - x);
	for (let i = 0; i < lay.parts.length; i++) {
		if (lay.parts[i] === '') continue;
		const s = c.allocStr(lay.parts[i], true);
		await c.callHle('gdi32.dll', 'TextOutW', [hdc, x + lay.xs[i], y, s, lay.parts[i].length]);
		c.mem.heapFree(s);
	}
	c.ret(((lay.cy & 0xffff) << 16) | (lay.cx & 0xffff));
});
def(U32, aw('GetTabbedTextExtent'), 5, async (c) => {
	const [hdc, p, n, nTabs, tabs] = [c.arg(0), c.arg(1), c.argI(2), c.argI(3), c.arg(4)];
	const lay = await layoutTabs(c, hdc, counted(c, p, n), nTabs, tabs, 0);
	c.ret(((lay.cy & 0xffff) << 16) | (lay.cx & 0xffff));
});

// with no output proc the data is the string, drawn in COLOR_GRAYTEXT
def(U32, aw('GrayString'), 9, async (c) => {
	const [hdc, , proc, data, n, x, y] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.argI(4), c.argI(5), c.argI(6)];
	if (proc !== 0) return c.ret(await c.callGuest(proc, [hdc, data, n]));
	const text = counted(c, data, n === 0 ? -1 : n);
	const gray = await c.callHle('user32.dll', 'GetSysColor', [17]);
	const old = await c.callHle('gdi32.dll', 'SetTextColor', [hdc, gray]);
	const s = c.allocStr(text, true);
	await c.callHle('gdi32.dll', 'TextOutW', [hdc, x, y, s, text.length]);
	c.mem.heapFree(s);
	await c.callHle('gdi32.dll', 'SetTextColor', [hdc, old]);
	c.ok();
});

// DST_COMPLEX 0, TEXT 1, PREFIXTEXT 2, ICON 3, BITMAP 4; DSS_DISABLED 0x20
def(U32, aw('DrawState'), 10, async (c) => {
	const [hdc, , proc, ldata, wdata, x, y, cx, cy, flags] = [
		c.arg(0),
		c.arg(1),
		c.arg(2),
		c.arg(3),
		c.arg(4),
		c.argI(5),
		c.argI(6),
		c.argI(7),
		c.argI(8),
		c.arg(9),
	];
	const type = flags & 0xf;
	if (type === 0 || (proc !== 0 && type !== 3 && type !== 4)) {
		if (proc === 0) return c.ret(0);
		return c.ret(await c.callGuest(proc, [hdc, ldata, wdata, cx, cy]));
	}
	if (type === 1 || type === 2) {
		const text = counted(c, ldata, wdata === 0 ? -1 : wdata);
		const old =
			flags & 0x20
				? await c.callHle('gdi32.dll', 'SetTextColor', [
						hdc,
						await c.callHle('user32.dll', 'GetSysColor', [17]),
					])
				: -1;
		const s = c.allocStr(text, true);
		const rc = c.scratch(16);
		c.mem.writeU32(rc, x >>> 0);
		c.mem.writeU32(rc + 4, y >>> 0);
		c.mem.writeU32(rc + 8, (x + (cx || 0x7fff)) >>> 0);
		c.mem.writeU32(rc + 12, (y + (cy || 0x7fff)) >>> 0);
		// DT_NOCLIP 0x100, DT_SINGLELINE 0x20; DT_NOPREFIX 0x800 for plain DST_TEXT
		await c.callHle('user32.dll', 'DrawTextW', [hdc, s, text.length, rc, 0x120 | (type === 1 ? 0x800 : 0)]);
		c.mem.heapFree(rc);
		c.mem.heapFree(s);
		if (old !== -1) await c.callHle('gdi32.dll', 'SetTextColor', [hdc, old]);
		return c.ok();
	}
	if (type === 3) return c.ret(await c.callHle('user32.dll', 'DrawIconEx', [hdc, x, y, ldata, cx, cy, 0, 0, 3]));
	const mdc = await c.callHle('gdi32.dll', 'CreateCompatibleDC', [hdc]);
	const old = await c.callHle('gdi32.dll', 'SelectObject', [mdc, ldata]);
	let w = cx;
	let h = cy;
	if (w === 0 || h === 0) {
		const bm = c.scratch(24);
		await c.callHle('gdi32.dll', 'GetObjectW', [ldata, 24, bm]);
		w = w || c.mem.readI32(bm + 4);
		h = h || c.mem.readI32(bm + 8);
		c.mem.heapFree(bm);
	}
	await c.callHle('gdi32.dll', 'BitBlt', [hdc, x, y, w, h, mdc, 0, 0, 0x00cc_0020]);
	await c.callHle('gdi32.dll', 'SelectObject', [mdc, old]);
	await c.callHle('gdi32.dll', 'DeleteDC', [mdc]);
	c.ok();
});

// ---------------------------------------------------------------------------
// DDE lParam packing: the messages that carry two 32-bit values get a handle

const PACKED_DDE = new Set([0x3e2, 0x3e4, 0x3e5, 0x3e7]); // ADVISE, ACK, DATA, POKE
const ddePairs = new Map<number, [number, number]>();
let nextDdeParam = 0x6a40_0000;
def(U32, 'PackDDElParam', 3, (c) => {
	const [msg, lo, hi] = [c.arg(0), c.arg(1), c.arg(2)];
	if (!PACKED_DDE.has(msg)) return c.ret(((hi & 0xffff) << 16) | (lo & 0xffff));
	const h = (nextDdeParam += 4) >>> 0;
	ddePairs.set(h, [lo, hi]);
	c.ret(h);
});
def(U32, 'UnpackDDElParam', 4, (c) => {
	const [msg, l, pLo, pHi] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const pair = PACKED_DDE.has(msg) ? ddePairs.get(l) : undefined;
	const [lo, hi] = pair ?? [l & 0xffff, l >>> 16];
	if (pLo !== 0) c.mem.writeU32(pLo, lo);
	if (pHi !== 0) c.mem.writeU32(pHi, hi);
	c.ret(pair || !PACKED_DDE.has(msg) ? 1 : 0);
});
def(U32, 'FreeDDElParam', 2, (c) => {
	if (PACKED_DDE.has(c.arg(0))) ddePairs.delete(c.arg(1));
	c.ok();
});
def(U32, 'ReuseDDElParam', 5, (c) => {
	const [l, msgIn, msgOut, lo, hi] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (PACKED_DDE.has(msgIn)) ddePairs.delete(l);
	if (!PACKED_DDE.has(msgOut)) return c.ret(((hi & 0xffff) << 16) | (lo & 0xffff));
	const h = (nextDdeParam += 4) >>> 0;
	ddePairs.set(h, [lo, hi]);
	c.ret(h);
});

// ---------------------------------------------------------------------------
// accelerators, clipboard names, keyboard state

// ACCEL: BYTE fVirt, (pad), WORD key, WORD cmd = 6 bytes
def(U32, aw('CopyAcceleratorTable'), 3, (c) => {
	const entries = c.host.accelTables.get(c.arg(0));
	if (!entries) return c.fail(ERROR_INVALID_HANDLE);
	const dst = c.arg(1);
	if (dst === 0) return c.ret(entries.length);
	const n = Math.min(c.argI(2), entries.length);
	for (let i = 0; i < n; i++) {
		c.mem.writeU8(dst + i * 6, entries[i].fVirt | (i === entries.length - 1 ? 0x80 : 0));
		c.mem.writeU8(dst + i * 6 + 1, 0);
		c.mem.writeU16(dst + i * 6 + 2, entries[i].key);
		c.mem.writeU16(dst + i * 6 + 4, entries[i].cmd);
	}
	c.ret(n);
});

def(U32, aw('GetClipboardFormatName'), 3, (c) => {
	const fmt = c.arg(0);
	for (const [name, id] of c.host.clipboardFormats) {
		if (id === fmt) {
			if (c.arg(1) === 0 || c.argI(2) <= 0) return c.ret(0);
			return c.ret(c.putStr(c.arg(1), name, c.argI(2)));
		}
	}
	c.ret(0);
});
def(U32, 'GetPriorityClipboardFormat', 2, async (c) => {
	const [list, n] = [c.arg(0), c.argI(1)];
	if ((await c.callHle('user32.dll', 'CountClipboardFormats', [])) === 0) return c.ret(0);
	for (let i = 0; i < n; i++) {
		const f = c.mem.readU32(list + i * 4);
		if (await c.callHle('user32.dll', 'IsClipboardFormatAvailable', [f])) return c.ret(f);
	}
	c.ret(-1);
});
defConst(U32, ['GetClipboardOwner', 'GetClipboardViewer', 'GetOpenClipboardWindow'], 0, 0);
defBoth(U32, ['AddClipboardFormatListener', 'RemoveClipboardFormatListener'], 1, (c) => c.ok());

def(U32, 'SetKeyboardState', 1, (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.host.keyState.set(c.mem.readBytes(c.arg(0), 256));
	c.ok();
});
def(U32, 'GetKeyboardLayoutList', 2, (c) => {
	if (c.argI(0) > 0 && c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0x0409_0409);
	c.ret(1);
});
def(U32, aw('LoadKeyboardLayout'), 2, (c) => c.ret(0x0409_0409));
def(U32, 'LoadKeyboardLayoutEx', 3, (c) => c.ret(0x0409_0409));
def(U32, 'UnloadKeyboardLayout', 1, (c) => c.ok());
def(U32, aw('GetKeyboardLayoutName'), 1, (c) => {
	if (c.arg(0) === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.putStr(c.arg(0), '00000409', 9);
	c.ok();
});

// keybd_event posts the key message to the focus window, as a hardware event would arrive
def(U32, 'keybd_event', 4, async (c) => {
	const vk = c.arg(0) & 0xff;
	const scan = c.arg(1) & 0xff;
	const up = (c.arg(2) & 2) !== 0;
	const ks = c.host.keyState;
	if (up) ks[vk] &= ~0x80;
	else ks[vk] = (ks[vk] | 0x80) ^ (ks[vk] & 0x80 ? 0 : 1);
	const target = c.host.focusHwnd || c.host.activeHwnd;
	const alt = (ks[0x12] & 0x80) !== 0 && vk !== 0x12;
	const msg = alt ? (up ? 0x105 : 0x104) : up ? 0x101 : 0x100;
	const lParam = (1 | (scan << 16) | (up ? 0xc000_0000 : 0) | (alt ? 0x2000_0000 : 0)) >>> 0;
	if (target !== 0) await c.callHle('user32.dll', 'PostMessageW', [target, msg, vk, lParam]);
	c.ret(0);
});
// MOUSEEVENTF_MOVE 1 with MOUSEEVENTF_ABSOLUTE 0x8000 (0..65535 over the screen)
def(U32, 'mouse_event', 5, (c) => {
	const flags = c.arg(0);
	if (flags & 1) {
		if (flags & 0x8000) {
			c.host.cursorX = Math.round((c.argI(1) * c.host.screenWidth) / 65536);
			c.host.cursorY = Math.round((c.argI(2) * c.host.screenHeight) / 65536);
		} else {
			c.host.cursorX = Math.max(0, Math.min(c.host.screenWidth - 1, c.host.cursorX + c.argI(1)));
			c.host.cursorY = Math.max(0, Math.min(c.host.screenHeight - 1, c.host.cursorY + c.argI(2)));
		}
	}
	c.ret(0);
});

let swapped = 0;
def(U32, 'SwapMouseButton', 1, (c) => {
	const prev = swapped;
	swapped = c.arg(0) ? 1 : 0;
	c.ret(prev);
});
def(U32, ['SetCaretBlinkTime', 'SetDoubleClickTime'], 1, (c) => c.ok());
def(U32, 'GetCaretPos', 1, (c) => {
	if (c.arg(0) === 0) return c.ret(0);
	c.mem.writeU32(c.arg(0), 0);
	c.mem.writeU32(c.arg(0) + 4, 0);
	c.ok();
});
def(U32, 'AttachThreadInput', 3, (c) => c.ok());
def(U32, 'LockSetForegroundWindow', 1, (c) => c.ok());
def(U32, 'DragDetect', 3, (c) => c.ret(0));
def(U32, 'DragObject', 5, (c) => c.ret(0));
def(U32, ['CallMsgFilterA', 'CallMsgFilterW'], 2, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// message queue queries

const QS_KEY = 1;
const QS_MOUSEMOVE = 2;
const QS_MOUSEBUTTON = 4;
const QS_POSTMESSAGE = 8;
const QS_TIMER = 0x10;
const QS_PAINT = 0x20;
const queueBits = (c: CoverageCall): number => {
	let bits = 0;
	for (const m of c.host.messageQueue) {
		const id = m.message;
		if (id >= 0x100 && id <= 0x109) bits |= QS_KEY;
		else if (id === 0x200) bits |= QS_MOUSEMOVE;
		else if (id >= 0x201 && id <= 0x20e) bits |= QS_MOUSEBUTTON;
		else if (id === 0x113) bits |= QS_TIMER;
		else if (id === 0x0f) bits |= QS_PAINT;
		else bits |= QS_POSTMESSAGE;
	}
	return bits;
};
def(U32, 'GetQueueStatus', 1, (c) => {
	const bits = queueBits(c) & c.arg(0);
	c.ret(((bits << 16) | bits) >>> 0);
});
def(U32, 'GetInputState', 0, (c) => c.ret(queueBits(c) & (QS_KEY | QS_MOUSEBUTTON) ? 1 : 0));
const messageExtraInfoByHost = new WeakMap<CoverageHost, Map<number, number>>();
const currentTidOf = (c: CoverageCall): number =>
	(c.host as unknown as { threads?: { getCurrentTid(): number } }).threads?.getCurrentTid() ?? 1204;
const extraInfoMapOf = (host: CoverageHost): Map<number, number> => {
	let m = messageExtraInfoByHost.get(host);
	if (!m) messageExtraInfoByHost.set(host, (m = new Map()));
	return m;
};
defBoth(U32, 'GetMessageExtraInfo', 0, (c) => {
	c.ret(extraInfoMapOf(c.host).get(currentTidOf(c)) ?? 0);
});
defBoth(U32, 'SetMessageExtraInfo', 1, (c) => {
	const map = extraInfoMapOf(c.host);
	const tid = currentTidOf(c);
	const prev = map.get(tid) ?? 0;
	map.set(tid, c.arg(0) >>> 0);
	c.ret(prev >>> 0);
});
// no inter-thread SendMessage reaches a window procedure here
defConst(U32, 'InSendMessage', 0, 0);
def(U32, 'InSendMessageEx', 1, (c) => c.ret(0));
def(U32, 'ReplyMessage', 1, (c) => c.ret(0));
def(U32, 'IsWinEventHookInstalled', 1, (c) => c.ret(0));
def(U32, 'NotifyWinEvent', 4, (c) => c.ret(0));

def(U32, aw('SendMessageCallback'), 6, async (c) => {
	const [hwnd, msg, w, l, cb, data] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5)];
	const r = await c.callHle('user32.dll', c.wide ? 'SendMessageW' : 'SendMessageA', [hwnd, msg, w, l]);
	if (cb !== 0) await c.callGuest(cb, [hwnd, msg, data, r]);
	c.ok();
});

// BSF_POSTMESSAGE 0x10; BSM_ALLCOMPONENTS 0, BSM_APPLICATIONS 8
def(U32, ['BroadcastSystemMessage', 'BroadcastSystemMessageA', 'BroadcastSystemMessageW'], 5, async (c) => {
	const [flags, pInfo, msg, w, l] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	const recips = pInfo !== 0 ? c.mem.readU32(pInfo) : 0;
	if (recips === 0 || recips & 8) {
		for (const t of topLevel(c)) {
			await c.callHle('user32.dll', flags & 0x10 ? 'PostMessageW' : 'SendMessageW', [t.hwnd, msg, w, l]);
		}
	}
	c.ret(1);
});

// ---------------------------------------------------------------------------
// windows

def(U32, ['EnumThreadWindows', 'EnumDesktopWindows'], 3, async (c) => {
	const [cb, lp] = [c.arg(1), c.arg(2)];
	if (cb === 0) return c.ret(0);
	for (const w of topLevel(c)) {
		if (!c.host.windows.has(w.hwnd)) continue;
		if ((await c.callGuest(cb, [w.hwnd, lp])) === 0) break;
	}
	c.ok();
});
def(U32, 'IsTopLevelWindow', 1, (c) => c.ret(win(c, c.arg(0))?.parentHwnd === 0 ? 1 : 0));
def(U32, ['IsServerSideWindow', 'IsWindowInDestroy', 'IsWindowRedirectedForPrint'], 1, (c) => c.ret(0));
defConst(U32, ['GhostWindowFromHungWindow', 'HungWindowFromGhostWindow'], 1, 0);
// windows created by the HRT carry no region
def(U32, 'GetWindowRgn', 2, (c) => c.ret(0));
def(U32, 'GetWindowRgnBox', 2, (c) => c.ret(0));
def(U32, 'ExcludeUpdateRgn', 2, (c) => c.ret(1)); // NULLREGION
def(U32, 'ValidateRgn', 2, async (c) => c.ret(await c.callHle('user32.dll', 'ValidateRect', [c.arg(0), 0])));

const contextHelp = new Map<number, number>();
def(U32, 'SetWindowContextHelpId', 2, (c) => {
	contextHelp.set(c.arg(0), c.arg(1));
	c.ok();
});
def(U32, 'GetWindowContextHelpId', 1, (c) => c.ret(contextHelp.get(c.arg(0)) ?? 0));

// WINDOWINFO: cbSize, rcWindow, rcClient (screen), dwStyle, dwExStyle,
// dwWindowStatus, cxWindowBorders, cyWindowBorders, atomWindowType, wCreatorVersion
def(U32, 'GetWindowInfo', 2, async (c) => {
	const [hwnd, p] = [c.arg(0), c.arg(1)];
	const w = win(c, hwnd);
	if (!w) return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	await c.callHle('user32.dll', 'GetWindowRect', [hwnd, p + 4]);
	await c.callHle('user32.dll', 'GetClientRect', [hwnd, p + 20]);
	await c.callHle('user32.dll', 'ClientToScreen', [hwnd, p + 20]);
	await c.callHle('user32.dll', 'ClientToScreen', [hwnd, p + 28]);
	c.mem.writeU32(p + 36, w.style >>> 0);
	c.mem.writeU32(p + 40, w.exStyle >>> 0);
	c.mem.writeU32(p + 44, hwnd === c.host.activeHwnd ? 1 : 0); // WS_ACTIVECAPTION
	const bx = Math.max(0, c.mem.readI32(p + 20) - c.mem.readI32(p + 4));
	const by = Math.max(0, c.mem.readI32(p + 16) - c.mem.readI32(p + 32));
	c.mem.writeU32(p + 48, bx);
	c.mem.writeU32(p + 52, Math.min(bx, by));
	c.mem.writeU16(p + 56, 0);
	c.mem.writeU16(p + 58, 0x0400);
	c.ok();
});

// GUITHREADINFO
def(U32, 'GetGUIThreadInfo', 2, (c) => {
	const p = c.arg(1);
	if (p === 0 || c.mem.readU32(p) < 48) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.zero(p + 4, 44);
	c.mem.writeU32(p + 8, c.host.activeHwnd);
	c.mem.writeU32(p + 12, c.host.focusHwnd);
	c.mem.writeU32(p + 16, c.host.captureHwnd);
	c.ok();
});

def(U32, 'CloseWindow', 1, async (c) => {
	if (!win(c, c.arg(0))) return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	await c.callHle('user32.dll', 'ShowWindow', [c.arg(0), 6]); // SW_MINIMIZE
	c.ok();
});
def(U32, 'AnimateWindow', 3, async (c) => {
	// AW_HIDE 0x10000; AW_ACTIVATE 0x20000
	const flags = c.arg(2);
	await c.callHle('user32.dll', 'ShowWindow', [c.arg(0), flags & 0x1_0000 ? 0 : flags & 0x2_0000 ? 5 : 8]);
	c.ok();
});
def(U32, 'ArrangeIconicWindows', 1, (c) => c.ret(0));
def(U32, ['CascadeChildWindows', 'TileChildWindows'], 2, (c) => c.ret(0));
def(U32, 'FlashWindowEx', 1, (c) => c.ret(0));
def(U32, 'PrintWindow', 3, async (c) => {
	// WM_PRINT with PRF_CHECKVISIBLE | PRF_NONCLIENT | PRF_CLIENT | PRF_ERASEBKGND | PRF_CHILDREN
	await c.callHle('user32.dll', 'SendMessageW', [c.arg(0), 0x317, c.arg(1), 0x1f]);
	c.ok();
});

def(U32, 'GetInternalWindowPos', 3, async (c) => {
	if (c.arg(1) !== 0) await c.callHle('user32.dll', 'GetWindowRect', [c.arg(0), c.arg(1)]);
	if (c.arg(2) !== 0) {
		c.mem.writeU32(c.arg(2), 0xffff_ffff);
		c.mem.writeU32(c.arg(2) + 4, 0xffff_ffff);
	}
	c.ret(1); // SW_SHOWNORMAL
});
def(U32, 'SetInternalWindowPos', 4, (c) => c.ret(0));

def(U32, 'RealChildWindowFromPoint', 3, (c) => c.tailCall('user32.dll', 'ChildWindowFromPoint'));
def(U32, 'GetWindowModuleFileNameW', 3, async (c) =>
	c.ret(await c.callHle('kernel32.dll', 'GetModuleFileNameW', [0, c.arg(1), c.arg(2)]))
);
def(U32, 'GetWindowModuleFileNameA', 3, async (c) =>
	c.ret(await c.callHle('kernel32.dll', 'GetModuleFileNameA', [0, c.arg(1), c.arg(2)]))
);

const layered = new Map<number, [number, number, number]>();
def(U32, 'SetLayeredWindowAttributes', 4, (c) => {
	layered.set(c.arg(0), [c.arg(1), c.arg(2) & 0xff, c.arg(3)]);
	c.ok();
});
def(U32, 'GetLayeredWindowAttributes', 4, (c) => {
	const v = layered.get(c.arg(0));
	if (!v) return c.ret(0);
	if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), v[0]);
	if (c.arg(2) !== 0) c.mem.writeU8(c.arg(2), v[1]);
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), v[2]);
	c.ok();
});
const ULW_COLORKEY = 0x0000_0001;
const ULW_ALPHA = 0x0000_0002;
const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOREDRAW = 0x0008;
const SWP_NOACTIVATE = 0x0010;

async function blitLayeredWindow(
	c: CoverageCall,
	hwnd: number,
	pptDst: number,
	psize: number,
	hdcSrc: number,
	pptSrc: number,
	crKey: number,
	pblend: number,
	dwFlags: number,
	prcDirty = 0,
): Promise<void> {
	if (hwnd === 0) return;
	const existing = c.host.windows?.get?.(hwnd >>> 0);
	let dstX = existing ? existing.x : 0;
	let dstY = existing ? existing.y : 0;
	let w = existing ? existing.width : 0;
	let h = existing ? existing.height : 0;
	const hasMove = pptDst !== 0;
	const hasSize = psize !== 0;
	if (hasMove) {
		dstX = c.mem.readI32(pptDst);
		dstY = c.mem.readI32(pptDst + 4);
	}
	if (hasSize) {
		w = c.mem.readI32(psize);
		h = c.mem.readI32(psize + 4);
	}
	// Layered popups (e.g. Qt QMenu / QWindowsLayeredWindow) are often created at 1x1
	// and resized/positioned via UpdateLayeredWindow before their first visible blit.
	const needMove = hasMove && (!existing || existing.x !== dstX || existing.y !== dstY);
	const needSize = hasSize && w > 0 && h > 0 && (!existing || existing.width !== w || existing.height !== h);
	if (needMove || needSize) {
		let swpFlags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOREDRAW;
		if (!needMove) swpFlags |= SWP_NOMOVE;
		if (!needSize) swpFlags |= SWP_NOSIZE;
		await c.callHle(U32, 'SetWindowPos', [hwnd, 0, dstX, dstY, w, h, swpFlags]);
	}
	if (dwFlags & (ULW_COLORKEY | ULW_ALPHA)) {
		const prev = layered.get(hwnd) ?? [0, 255, 0];
		const key = dwFlags & ULW_COLORKEY ? crKey : prev[0];
		const alpha = dwFlags & ULW_ALPHA && pblend !== 0 ? c.mem.readU8(pblend + 2) & 0xff : prev[1];
		layered.set(hwnd, [key, alpha, dwFlags & (ULW_COLORKEY | ULW_ALPHA)]);
	}
	if (hdcSrc === 0) return;
	if (w <= 0 || h <= 0) {
		const win = c.host.windows?.get?.(hwnd >>> 0);
		if (win) {
			w = win.width;
			h = win.height;
		}
	}
	if (w <= 0 || h <= 0) return;
	const sx = pptSrc !== 0 ? c.mem.readI32(pptSrc) : 0;
	const sy = pptSrc !== 0 ? c.mem.readI32(pptSrc + 4) : 0;
	let dx = 0;
	let dy = 0;
	let bw = w;
	let bh = h;
	if (prcDirty !== 0) {
		const dl = Math.max(0, c.mem.readI32(prcDirty));
		const dt = Math.max(0, c.mem.readI32(prcDirty + 4));
		const dr = Math.min(w, c.mem.readI32(prcDirty + 8));
		const db = Math.min(h, c.mem.readI32(prcDirty + 12));
		if (dr > dl && db > dt) {
			dx = dl;
			dy = dt;
			bw = dr - dl;
			bh = db - dt;
		}
	}
	const winDc = await c.callHle(U32, 'GetDC', [hwnd]);
	if (winDc !== 0) {
		await c.callHle('gdi32.dll', 'BitBlt', [winDc, dx, dy, bw, bh, hdcSrc, sx + dx, sy + dy, 0x00cc0020]);
		await c.callHle(U32, 'ReleaseDC', [hwnd, winDc]);
	}
}

def(U32, 'UpdateLayeredWindow', 9, async (c) => {
	await blitLayeredWindow(
		c,
		c.arg(0),
		c.arg(2),
		c.arg(3),
		c.arg(4),
		c.arg(5),
		c.arg(6),
		c.arg(7),
		c.arg(8),
	);
	c.ok();
});
def(U32, 'UpdateLayeredWindowIndirect', 2, async (c) => {
	const info = c.arg(1);
	if (info !== 0) {
		await blitLayeredWindow(
			c,
			c.arg(0),
			c.mem.readU32(info + 8),
			c.mem.readU32(info + 12),
			c.mem.readU32(info + 16),
			c.mem.readU32(info + 20),
			c.mem.readU32(info + 24),
			c.mem.readU32(info + 28),
			c.mem.readU32(info + 32),
			c.mem.readU32(info + 36),
		);
	}
	c.ok();
});
def(U32, 'GetWindowCompositionAttribute', 2, (c) => c.ret(0));

def(U32, 'ChangeWindowMessageFilter', 2, (c) => c.ok());
def(U32, 'ChangeWindowMessageFilterEx', 4, (c) => {
	// CHANGEFILTERSTRUCT.ExtStatus = MSGFLTINFO_NONE
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3) + 4, 0);
	c.ok();
});

// MDICREATESTRUCT goes to the MDI client with WM_MDICREATE
def(U32, aw('CreateMDIWindow'), 10, async (c) => {
	const mcs = c.scratch(36);
	c.mem.writeU32(mcs, c.arg(0));
	c.mem.writeU32(mcs + 4, c.arg(1));
	c.mem.writeU32(mcs + 8, c.arg(8));
	c.mem.writeU32(mcs + 12, c.arg(3));
	c.mem.writeU32(mcs + 16, c.arg(4));
	c.mem.writeU32(mcs + 20, c.arg(5));
	c.mem.writeU32(mcs + 24, c.arg(6));
	c.mem.writeU32(mcs + 28, c.arg(2));
	c.mem.writeU32(mcs + 32, c.arg(9));
	const r = await c.callHle('user32.dll', c.wide ? 'SendMessageW' : 'SendMessageA', [c.arg(7), 0x220, 0, mcs]);
	c.mem.heapFree(mcs);
	c.ret(r);
});

// CalculatePopupWindowPosition(anchor, size, flags, exclude, out): below and right
// of the anchor, flipped to stay on the screen
def(U32, 'CalculatePopupWindowPosition', 5, (c) => {
	const [pa, ps, flags, , out] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (pa === 0 || ps === 0 || out === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const ax = c.mem.readI32(pa);
	const ay = c.mem.readI32(pa + 4);
	const w = c.mem.readI32(ps);
	const h = c.mem.readI32(ps + 4);
	// TPM_CENTERALIGN 4, TPM_RIGHTALIGN 8, TPM_VCENTERALIGN 0x10, TPM_BOTTOMALIGN 0x20
	let x = flags & 8 ? ax - w : flags & 4 ? ax - (w >> 1) : ax;
	let y = flags & 0x20 ? ay - h : flags & 0x10 ? ay - (h >> 1) : ay;
	if (x + w > c.host.screenWidth) x = Math.max(0, ax - w);
	if (y + h > c.host.screenHeight) y = Math.max(0, ay - h);
	x = Math.max(0, x);
	y = Math.max(0, y);
	[x, y, x + w, y + h].forEach((v, i) => c.mem.writeU32(out + i * 4, v >>> 0));
	c.ok();
});

// TITLEBARINFO: cbSize, rcTitleBar, rgstate[6]
def(U32, 'GetTitleBarInfo', 2, async (c) => {
	const [hwnd, p] = [c.arg(0), c.arg(1)];
	const w = win(c, hwnd);
	if (!w || p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	await c.callHle('user32.dll', 'GetWindowRect', [hwnd, p + 4]);
	const top = c.mem.readI32(p + 8);
	c.mem.writeU32(p + 16, (top + 4 + 18) >>> 0);
	c.mem.zero(p + 20, 24);
	// STATE_SYSTEM_INVISIBLE for a window without a caption
	if ((w.style & 0x00c0_0000) !== 0x00c0_0000) c.mem.writeU32(p + 20, 0x8000);
	c.ok();
});
// SCROLLBARINFO with the bar reported invisible: the HRT draws no native scroll bars
def(U32, 'GetScrollBarInfo', 3, (c) => {
	const p = c.arg(2);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.zero(p + 4, 56);
	c.mem.writeU32(p + 36, 0x8000);
	c.ok();
});
// COMBOBOXINFO
def(U32, 'GetComboBoxInfo', 2, (c) => {
	const p = c.arg(1);
	if (p === 0 || !win(c, c.arg(0))) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.zero(p + 4, 48);
	c.mem.writeU32(p + 40, c.arg(0));
	const kids = children(c, c.arg(0));
	const edit = kids.find((k) => /edit/i.test(k.className));
	const list = kids.find((k) => /listbox/i.test(k.className));
	c.mem.writeU32(p + 44, edit?.hwnd ?? 0);
	c.mem.writeU32(p + 48, list?.hwnd ?? 0);
	c.ok();
});

// CURSORINFO
def(U32, 'GetCursorInfo', 1, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(p + 4, 1); // CURSOR_SHOWING
	c.mem.writeU32(p + 8, c.host.currentCursor);
	c.mem.writeU32(p + 12, c.host.cursorX >>> 0);
	c.mem.writeU32(p + 16, c.host.cursorY >>> 0);
	c.ok();
});
def(U32, 'GetPhysicalCursorPos', 1, (c) => c.tailCall('user32.dll', 'GetCursorPos'));

const desktopWallpapers = new WeakMap<CoverageHost, { path: string; hbm: number }>();

// PaintDesktop: COLOR_DESKTOP, then the profile's wallpaper bitmap (HKCU\Control Panel\Desktop
// Wallpaper) centered, tiled (TileWallpaper 1), stretched (WallpaperStyle 2), fitted (6) or
// filled (10) over the screen, as user32 paints it. The real ReactOS desktop listview erases
// through this call.
def(U32, 'PaintDesktop', 1, async (c) => {
	const hdc = c.arg(0);
	const rc = c.scratch(16);
	await c.callHle('gdi32.dll', 'GetClipBox', [hdc, rc]);
	const br = await c.callHle('user32.dll', 'GetSysColorBrush', [1]); // COLOR_DESKTOP
	await c.callHle('user32.dll', 'FillRect', [hdc, rc, br]);
	c.mem.heapFree(rc);
	const reg = c.host.kernel.registry;
	const str = (name: string): string => {
		const v = reg.queryValue('HKCU\\Control Panel\\Desktop', name);
		return v && (v.type === RegValueType.REG_SZ || v.type === RegValueType.REG_EXPAND_SZ) ? v.data : '';
	};
	const path = str('Wallpaper').trim();
	if (/\.bmp$/i.test(path)) {
		// the decoded bitmap is kept per process: every erase of the desktop listview comes
		// through here, and the ReactOS default wallpaper is a 4.6 MB BMP
		let cached = desktopWallpapers.get(c.host);
		if (!cached || cached.path !== path) {
			const pathPtr = c.allocStr(path, true);
			// LR_LOADFROMFILE: the bitmap decoded from the file through the object manager
			const loaded = await c.callHle('user32.dll', 'LoadImageW', [0, pathPtr, 0, 0, 0, 0x0010]);
			c.mem.heapFree(pathPtr);
			cached = { path, hbm: loaded };
			desktopWallpapers.set(c.host, cached);
		}
		const hbm = cached.hbm;
		const bm = c.scratch(24);
		if (hbm !== 0 && (await c.callHle('gdi32.dll', 'GetObjectW', [hbm, 24, bm])) !== 0) {
			const bw = c.mem.readI32(bm + 4);
			const bh = Math.abs(c.mem.readI32(bm + 8));
			const sw = c.host.screenWidth;
			const sh = c.host.screenHeight;
			const mdc = await c.callHle('gdi32.dll', 'CreateCompatibleDC', [hdc]);
			const old = await c.callHle('gdi32.dll', 'SelectObject', [mdc, hbm]);
			const SRCCOPY = 0x00cc_0020;
			if (str('TileWallpaper') === '1') {
				for (let y = 0; y < sh; y += bh) for (let x = 0; x < sw; x += bw) await c.callHle('gdi32.dll', 'BitBlt', [hdc, x, y, bw, bh, mdc, 0, 0, SRCCOPY]);
			} else if (str('WallpaperStyle') === '2') {
				await c.callHle('gdi32.dll', 'StretchBlt', [hdc, 0, 0, sw, sh, mdc, 0, 0, bw, bh, SRCCOPY]);
			} else if (str('WallpaperStyle') === '10' || str('WallpaperStyle') === '6') {
				// 10 fills the screen keeping the aspect ratio (cropping), 6 fits inside it
				const fill = str('WallpaperStyle') === '10';
				const scale = fill ? Math.max(sw / bw, sh / bh) : Math.min(sw / bw, sh / bh);
				const dw = Math.round(bw * scale);
				const dh = Math.round(bh * scale);
				await c.callHle('gdi32.dll', 'SetStretchBltMode', [hdc, 4]); // HALFTONE
				await c.callHle('gdi32.dll', 'StretchBlt', [hdc, ((sw - dw) / 2) | 0, ((sh - dh) / 2) | 0, dw, dh, mdc, 0, 0, bw, bh, SRCCOPY]);
			} else {
				await c.callHle('gdi32.dll', 'BitBlt', [hdc, ((sw - bw) / 2) | 0, ((sh - bh) / 2) | 0, bw, bh, mdc, 0, 0, SRCCOPY]);
			}
			await c.callHle('gdi32.dll', 'SelectObject', [mdc, old]);
			await c.callHle('gdi32.dll', 'DeleteDC', [mdc]);
		}
		c.mem.heapFree(bm);
	}
	c.ok();
});
def(U32, 'DrawCaption', 4, async (c) => {
	const [hwnd, hdc, rc, flags] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	// DC_ACTIVE 1: COLOR_ACTIVECAPTION 2 / COLOR_INACTIVECAPTION 3, text COLOR_CAPTIONTEXT 9 / 19
	await c.callHle('user32.dll', 'FillRect', [
		hdc,
		rc,
		await c.callHle('user32.dll', 'GetSysColorBrush', [flags & 1 ? 2 : 3]),
	]);
	const w = win(c, hwnd);
	if (w && flags & 8) {
		const s = c.allocStr(w.text, true);
		const oldColor = await c.callHle('gdi32.dll', 'SetTextColor', [
			hdc,
			await c.callHle('user32.dll', 'GetSysColor', [flags & 1 ? 9 : 19]),
		]);
		const oldMode = await c.callHle('gdi32.dll', 'SetBkMode', [hdc, 1]);
		// DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS
		await c.callHle('user32.dll', 'DrawTextW', [hdc, s, w.text.length, rc, 0x8024]);
		await c.callHle('gdi32.dll', 'SetBkMode', [hdc, oldMode]);
		await c.callHle('gdi32.dll', 'SetTextColor', [hdc, oldColor]);
		c.mem.heapFree(s);
	}
	c.ok();
});

// ScrollDC: moves the scroll rectangle by (dx, dy) inside the DC
def(U32, 'ScrollDC', 7, async (c) => {
	const [hdc, dx, dy, prcScroll, , , prcUpdate] = [
		c.arg(0),
		c.argI(1),
		c.argI(2),
		c.arg(3),
		c.arg(4),
		c.arg(5),
		c.arg(6),
	];
	const rc = c.scratch(16);
	if (prcScroll !== 0) c.mem.copyBlock(rc, prcScroll, 16);
	else await c.callHle('gdi32.dll', 'GetClipBox', [hdc, rc]);
	const [l, t, r, b] = [0, 4, 8, 12].map((o) => c.mem.readI32(rc + o));
	await c.callHle('gdi32.dll', 'BitBlt', [hdc, l + dx, t + dy, r - l, b - t, hdc, l, t, 0x00cc_0020]);
	if (prcUpdate !== 0) {
		const u =
			dx > 0
				? [l, t, l + dx, b]
				: dx < 0
					? [r + dx, t, r, b]
					: dy > 0
						? [l, t, r, t + dy]
						: dy < 0
							? [l, b + dy, r, b]
							: [0, 0, 0, 0];
		u.forEach((v, i) => c.mem.writeU32(prcUpdate + i * 4, v >>> 0));
	}
	c.mem.heapFree(rc);
	c.ok();
});

// ---------------------------------------------------------------------------
// menus

type MenuItem = { id: number; text: string; flags: number; subMenu?: number };
const menuItems = (c: CoverageCall, h: number): MenuItem[] | null =>
	(c.host.menus.get(h)?.items as MenuItem[] | undefined) ?? null;

// GMDI_USEDISABLED 1, GMDI_GOINTOPOPUPS 2; MFS_DEFAULT 0x1000, MF_GRAYED|MF_DISABLED 3
def(U32, 'GetMenuDefaultItem', 3, (c) => {
	const items = menuItems(c, c.arg(0));
	if (!items) return c.ret(-1);
	const flags = c.arg(2);
	const i = items.findIndex((it) => (it.flags & 0x1000) !== 0 && ((flags & 1) !== 0 || (it.flags & 3) === 0));
	if (i < 0) return c.ret(-1);
	c.ret(c.arg(1) ? i : items[i].id);
});
def(U32, 'SetMenuItemBitmaps', 5, (c) => c.ret(c.host.menus.has(c.arg(0)) ? 1 : 0));
def(U32, 'HiliteMenuItem', 4, (c) => c.ret(c.host.menus.has(c.arg(1)) ? 1 : 0));
def(U32, 'SetMenuInfo', 2, (c) => c.ret(c.host.menus.has(c.arg(0)) ? 1 : 0));
def(U32, 'GetMenuInfo', 2, (c) => {
	const p = c.arg(1);
	if (!c.host.menus.has(c.arg(0)) || p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.zero(p + 8, Math.max(0, c.mem.readU32(p) - 8));
	c.ok();
});
defConst(U32, 'EndMenu', 0, 1);
// MENUBARINFO: cbSize, rcBar, hMenu, hwndMenu, fBarFocused/fFocused bits
def(U32, 'GetMenuBarInfo', 4, (c) => {
	const w = win(c, c.arg(0));
	const p = c.arg(3);
	if (!w || p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.zero(p + 4, 28);
	c.mem.writeU32(p + 20, w.hMenu);
	c.ok();
});
def(U32, 'DrawMenuBarTemp', 5, (c) => c.ret(0));
def(U32, 'PaintMenuBar', 6, (c) => c.ret(0));
def(U32, 'CalcMenuBar', 5, (c) => c.ret(0));

// MENUITEMTEMPLATE (version 0) and MENUEX_TEMPLATE (version 1); the text is always UTF-16
const buildMenu = async (
	c: CoverageCall,
	p: number,
	ex: boolean,
	popup: boolean
): Promise<{ menu: number; end: number }> => {
	const menu = await c.callHle('user32.dll', popup ? 'CreatePopupMenu' : 'CreateMenu', []);
	let cur = p;
	for (let guard = 0; guard < 512; guard++) {
		let flags: number;
		let id: number;
		let type = 0;
		let state = 0;
		let resInfo = 0;
		if (ex) {
			cur = (cur + 3) & ~3;
			type = c.mem.readU32(cur);
			state = c.mem.readU32(cur + 4);
			id = c.mem.readU32(cur + 8);
			resInfo = c.mem.readU16(cur + 12);
			cur += 14;
			flags = 0;
		} else {
			flags = c.mem.readU16(cur);
			cur += 2;
			id = flags & 0x10 ? 0 : c.mem.readU16(cur);
			if (!(flags & 0x10)) cur += 2;
		}
		const text = c.mem.readWString(cur, 512);
		cur += (text.length + 1) * 2;
		const isPopup = ex ? (resInfo & 1) !== 0 : (flags & 0x10) !== 0;
		const last = ex ? (resInfo & 0x80) !== 0 : (flags & 0x80) !== 0;
		let sub = 0;
		if (isPopup) {
			if (ex) cur = ((cur + 3) & ~3) + 4; // dwHelpId
			const r = await buildMenu(c, cur, ex, true);
			sub = r.menu;
			cur = r.end;
		}
		const s = c.allocStr(text, true);
		// MF_POPUP 0x10, MF_SEPARATOR 0x800 for an empty plain item
		const mf = ex
			? (type & 0x800 ? 0x800 : 0) | (state & 0x1003) | (isPopup ? 0x10 : 0)
			: (flags & ~0x90) | (isPopup ? 0x10 : 0) | (!isPopup && id === 0 && text === '' ? 0x800 : 0);
		await c.callHle('user32.dll', 'AppendMenuW', [menu, mf, isPopup ? sub : id, text === '' ? 0 : s]);
		c.mem.heapFree(s);
		if (last) break;
	}
	return { menu, end: cur };
};
def(U32, aw('LoadMenuIndirect'), 1, async (c) => {
	const p = c.arg(0);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const version = c.mem.readU16(p);
	const offset = c.mem.readU16(p + 2);
	if (version > 1) return c.fail(ERROR_INVALID_PARAMETER);
	const r = await buildMenu(c, p + 4 + offset, version === 1, false);
	c.ret(r.menu);
});

// ---------------------------------------------------------------------------
// icons and cursors

// GRPICONDIR: reserved, type, count, then 14-byte entries ending with the resource id
def(U32, 'LookupIconIdFromDirectoryEx', 5, (c) => {
	const ex = true;
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const count = c.mem.readU16(p + 4);
	const isIcon = c.arg(1) !== 0;
	const want = ex && c.arg(2) ? c.argI(2) : 32;
	const wantH = ex && c.arg(3) ? c.argI(3) : 32;
	let best = -1;
	let bestScore = Infinity;
	for (let i = 0; i < count; i++) {
		const e = p + 6 + i * 14;
		const w = isIcon ? c.mem.readU8(e) || 256 : c.mem.readU16(e);
		const h = isIcon ? c.mem.readU8(e + 1) || 256 : c.mem.readU16(e + 2);
		const colorCount = isIcon ? c.mem.readU8(e + 2) : 0;
		const bpp = isIcon ? c.mem.readU16(e + 6) || 8 : 1;
		const colors = colorCount > 0 ? colorCount : 1 << Math.min(bpp, 24);
		const score = Math.abs(w - want) * 100 + Math.abs(h - wantH) * 100 - bpp - Math.min(colors, 256) / 512;
		if (score < bestScore) {
			bestScore = score;
			best = i;
		}
	}
	c.ret(best < 0 ? 0 : c.mem.readU16(p + 6 + best * 14 + 12));
});
def(U32, 'LookupIconIdFromDirectory', 2, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const count = c.mem.readU16(p + 4);
	const isIcon = c.arg(1) !== 0;
	let best = -1;
	let bestScore = Infinity;
	for (let i = 0; i < count; i++) {
		const e = p + 6 + i * 14;
		const w = isIcon ? c.mem.readU8(e) || 256 : c.mem.readU16(e);
		const colorCount = isIcon ? c.mem.readU8(e + 2) : 0;
		const bpp = isIcon ? c.mem.readU16(e + 6) || 8 : 1;
		const colors = colorCount > 0 ? colorCount : 1 << Math.min(bpp, 24);
		const score = Math.abs(w - 32) * 100 - bpp - Math.min(colors, 256) / 512;
		if (score < bestScore) {
			bestScore = score;
			best = i;
		}
	}
	c.ret(best < 0 ? 0 : c.mem.readU16(p + 6 + best * 14 + 12));
});

// icon from AND/XOR masks: two bitmaps and CreateIconIndirect
const iconFromBits = async (
	c: CoverageCall,
	fIcon: number,
	xHot: number,
	yHot: number,
	w: number,
	h: number,
	planes: number,
	bpp: number,
	and: number,
	xor: number
): Promise<number> => {
	const mask = await c.callHle('gdi32.dll', 'CreateBitmap', [w, h, 1, 1, and]);
	const color = await c.callHle('gdi32.dll', 'CreateBitmap', [w, h, planes, bpp, xor]);
	const ii = c.scratch(20);
	c.mem.writeU32(ii, fIcon);
	c.mem.writeU32(ii + 4, xHot);
	c.mem.writeU32(ii + 8, yHot);
	c.mem.writeU32(ii + 12, mask);
	c.mem.writeU32(ii + 16, color);
	const h2 = await c.callHle('user32.dll', 'CreateIconIndirect', [ii]);
	c.mem.heapFree(ii);
	return h2;
};
def(U32, 'CreateIcon', 7, async (c) => {
	c.ret(await iconFromBits(c, 1, 0, 0, c.argI(1), c.argI(2), c.arg(3) & 0xff, c.arg(4) & 0xff, c.arg(5), c.arg(6)));
});
def(U32, 'CreateCursor', 7, async (c) => {
	c.ret(await iconFromBits(c, 0, c.argI(1), c.argI(2), c.argI(3), c.argI(4), 1, 1, c.arg(5), c.arg(6)));
});
// IMAGE_BITMAP 0 comes back as the original (LR_COPYRETURNORG semantics); icons and cursors are copied
def(U32, 'CopyImage', 5, async (c) => {
	if (c.arg(1) === 1 || c.arg(1) === 2) return c.ret(await c.callHle('user32.dll', 'CopyIcon', [c.arg(0)]));
	c.ret(c.arg(0));
});
// ICONINFOEXW: cbSize, ICONINFO, wResID, szModName[260], szResName[260]
def(U32, aw('GetIconInfoEx'), 2, async (c) => {
	const p = c.arg(1);
	if (p === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const r = await c.callHle('user32.dll', 'GetIconInfo', [c.arg(0), p + 4]);
	c.mem.zero(p + 24, c.wide ? 2 + 1040 : 2 + 520);
	c.ret(r);
});
def(U32, aw('LoadCursorFromFile'), 1, async (c) => c.ret(await c.callHle('user32.dll', 'LoadCursorW', [0, 32512])));
def(U32, aw('PrivateExtractIcons'), 8, async (c) => {
	const [file, idx, , , phicon, pid, n] = [c.arg(0), c.argI(1), c.arg(2), c.arg(3), c.arg(4), c.arg(5), c.arg(6)];
	const extract = c.wide ? 'ExtractIconExW' : 'ExtractIconExA';
	if (phicon === 0) return c.ret(await c.callHle('shell32.dll', extract, [file, -1 >>> 0, 0, 0, 0]));
	const got = await c.callHle('shell32.dll', extract, [file, idx >>> 0, phicon, 0, n]);
	if (pid !== 0) for (let i = 0; i < n; i++) c.mem.writeU32(pid + i * 4, 0);
	c.ret(got);
});
def(U32, aw('PrivateExtractIconEx'), 5, (c) => c.tailCall('shell32.dll', c.wide ? 'ExtractIconExW' : 'ExtractIconExA'));

// ---------------------------------------------------------------------------
// display settings and DPI (the HRT desktop is 96 dpi and DPI unaware)

// games switch to their full-screen mode here; the HRT window is sized from the
// mode they then create, so the change is reported as done
def(U32, aw('ChangeDisplaySettings'), 2, (c) => c.ret(0));
def(U32, aw('ChangeDisplaySettingsEx'), 5, (c) => c.ret(0));
def(U32, 'EnumDisplaySettingsExW', 4, async (c) =>
	c.ret(await c.callHle('user32.dll', 'EnumDisplaySettingsW', [c.arg(0), c.arg(1), c.arg(2)]))
);
def(U32, 'EnumDisplaySettingsExA', 4, async (c) =>
	c.ret(await c.callHle('user32.dll', 'EnumDisplaySettingsA', [c.arg(0), c.arg(1), c.arg(2)]))
);
def(U32, 'GetDisplayConfigBufferSizes', 3, (c) => c.ret(ERROR_NOT_SUPPORTED));
def(U32, 'QueryDisplayConfig', 6, (c) => c.ret(ERROR_NOT_SUPPORTED));
def(U32, 'DisplayConfigGetDeviceInfo', 1, (c) => c.ret(ERROR_NOT_SUPPORTED));
def(U32, 'SetSysColors', 3, (c) => c.ok());
def(U32, 'SetSysColorsTemp', 3, (c) => c.ok());

const DPI_UNAWARE = 0xffff_ffff;
def(U32, 'SetThreadDpiAwarenessContext', 1, (c) => c.ret(DPI_UNAWARE));
def(U32, 'GetWindowDpiAwarenessContext', 1, (c) => c.ret(DPI_UNAWARE));
def(U32, 'AreDpiAwarenessContextsEqual', 2, (c) => c.ret(c.arg(0) === c.arg(1) ? 1 : 0));
defConst(U32, 'GetDpiForSystem', 0, 96);
defConst(U32, 'GetSystemDpiForProcess', 1, 96);
def(U32, 'GetDpiForMonitorInternal', 4, (c) => {
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 96);
	if (c.arg(3) !== 0) c.mem.writeU32(c.arg(3), 96);
	c.ok();
});
def(U32, 'SystemParametersInfoForDpi', 5, async (c) =>
	c.ret(await c.callHle('user32.dll', 'SystemParametersInfoW', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]))
);
def(U32, 'AdjustWindowRectExForDpi', 5, async (c) =>
	c.ret(await c.callHle('user32.dll', 'AdjustWindowRectEx', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]))
);
def(U32, 'SetDialogDpiChangeBehavior', 3, (c) => c.ok());
def(
	U32,
	[
		'LogicalToPhysicalPoint',
		'PhysicalToLogicalPoint',
		'PhysicalToLogicalPointForPerMonitorDPI',
		'LogicalToPhysicalPointForPerMonitorDPI',
	],
	2,
	(c) => c.ok()
);
defConst(U32, ['IsThreadDesktopComposited', 'IsSETEnabled'], 0, 0);
def(U32, 'IsImmersiveProcess', 1, (c) => c.ret(0));
def(U32, 'GetCurrentInputMessageSource', 1, (c) => {
	if (c.arg(0) === 0) return c.ret(0);
	c.mem.writeU32(c.arg(0), 0);
	c.mem.writeU32(c.arg(0) + 4, 0);
	c.ok();
});

// touch, gesture and pointer input never arrives here
def(U32, 'RegisterTouchWindow', 2, (c) => c.ok());
def(U32, 'UnregisterTouchWindow', 1, (c) => c.ok());
def(U32, ['CloseTouchInputHandle', 'CloseGestureInfoHandle'], 1, (c) => c.ok());
def(U32, 'GetTouchInputInfo', 4, (c) => c.fail(ERROR_INVALID_HANDLE));
def(U32, 'GetGestureInfo', 2, (c) => c.fail(ERROR_INVALID_HANDLE));
def(U32, 'GetPointerInfo', 2, (c) => c.fail(ERROR_INVALID_PARAMETER));
def(U32, ['InjectKeyboardInput', 'InjectMouseInput'], 2, (c) => c.fail(5));

// ---------------------------------------------------------------------------
// shell window registration (Explorer and Task Manager talk through these)

const shellWindows = { taskman: 0, progman: 0, changeNotify: 0 };
def(U32, 'SetTaskmanWindow', 1, (c) => {
	shellWindows.taskman = c.arg(0);
	c.ok();
});
def(U32, 'GetTaskmanWindow', 0, (c) => c.ret(shellWindows.taskman));
def(U32, 'RegisterTasklist', 1, (c) => {
	shellWindows.taskman = c.arg(0);
	c.ok();
});
def(U32, 'SetProgmanWindow', 1, (c) => {
	shellWindows.progman = c.arg(0);
	c.ok();
});
def(U32, 'GetProgmanWindow', 0, (c) => c.ret(shellWindows.progman));
def(U32, 'SetShellChangeNotifyWindow', 1, (c) => {
	shellWindows.changeNotify = c.arg(0);
	c.ok();
});
def(U32, 'GetShellChangeNotifyWindow', 0, (c) => c.ret(shellWindows.changeNotify));
def(U32, 'RegisterUserApiHook', 1, (c) => c.ret(0));
def(U32, 'UnregisterUserApiHook', 0, (c) => c.ret(0));
def(U32, 'AlignRects', 4, (c) => c.ok());

def(U32, 'EnumPropsExW', 3, async (c) => {
	const [hwnd, cb, lp] = [c.arg(0), c.arg(1), c.arg(2)];
	const props = c.host.windowProps.get(hwnd);
	if (!props || props.size === 0 || cb === 0) return c.ret(-1);
	let last = -1;
	for (const [name, data] of [...props]) {
		const s = c.allocStr(name, true);
		last = await c.callGuest(cb, [hwnd, s, data, lp]);
		c.mem.heapFree(s);
		if (last === 0) break;
	}
	c.ret(last);
});

def(U32, 'SetLastErrorEx', 2, (c) => {
	c.mem.setLastError(c.arg(0));
	c.ret(0);
});
def(U32, 'SetCoalescableTimer', 5, async (c) =>
	c.ret(await c.callHle('user32.dll', 'SetTimer', [c.arg(0), c.arg(1), c.arg(2), c.arg(3)]))
);

// DDEML pieces without a conversation behind them
def(U32, ['DdeEnableCallback', 'DdeSetUserHandle', 'DdeAbandonTransaction'], 3, (c) => c.ok());
def(U32, 'DdeQueryConvInfo', 3, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// OEM (code page 437) and ANSI (code page 1252) conversions, byte for byte so
// in-place calls and fixed buffers keep their lengths

const CP437_HIGH =
	'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const ansiToUnicode = (b: number): string => (b >= 0x80 && b < 0xa0 ? CP1252_HIGH[b - 0x80] : String.fromCharCode(b));
const ANSI_OF = new Map<string, number>();
for (let b = 0; b < 256; b++) ANSI_OF.set(ansiToUnicode(b), b);
const OEM_OF = new Map<string, number>();
for (let b = 0; b < 128; b++) OEM_OF.set(String.fromCharCode(b), b);
for (let i = 0; i < 128; i++) OEM_OF.set(CP437_HIGH[i], 0x80 + i);

// best fit for characters the other code page lacks: box lines and unaccented letters
const bestFit = (ch: string, table: Map<string, number>): number => {
	if ('─═━'.includes(ch)) return 0x2d;
	if ('│║┃'.includes(ch)) return 0x7c;
	if (/[─-╿]/.test(ch)) return 0x2b;
	const base = ch.normalize('NFD')[0];
	return table.get(base) ?? 0x3f;
};
export function oemToAnsiByte(b: number): number {
	if (b < 0x80) return b;
	const ch = CP437_HIGH[b - 0x80];
	return ANSI_OF.get(ch) ?? bestFit(ch, ANSI_OF);
}
export function ansiToOemByte(b: number): number {
	if (b < 0x80) return b;
	const ch = ansiToUnicode(b);
	return OEM_OF.get(ch) ?? bestFit(ch, OEM_OF);
}

// (src, dst[, len]); the W forms read or write UTF-16 on the ANSI side
const convert = (c: CoverageCall, toAnsi: boolean, wideAnsi: boolean, counted: boolean): void => {
	const [src, dst] = [c.arg(0), c.arg(1)];
	if (src === 0 || dst === 0) return c.ret(0);
	const limit = counted ? c.arg(2) : 0x7fff_ffff;
	if (toAnsi) {
		for (let i = 0; i < limit; i++) {
			const b = c.mem.readU8(src + i);
			if (!counted && b === 0) {
				if (wideAnsi) c.mem.writeU16(dst + i * 2, 0);
				else c.mem.writeU8(dst + i, 0);
				break;
			}
			const a = oemToAnsiByte(b);
			if (wideAnsi) c.mem.writeU16(dst + i * 2, CP437_HIGH[b - 0x80]?.charCodeAt(0) ?? b);
			else c.mem.writeU8(dst + i, a);
		}
	} else {
		for (let i = 0; i < limit; i++) {
			const u = wideAnsi ? c.mem.readU16(src + i * 2) : c.mem.readU8(src + i);
			if (!counted && u === 0) {
				c.mem.writeU8(dst + i, 0);
				break;
			}
			const o = wideAnsi
				? (OEM_OF.get(String.fromCharCode(u)) ?? bestFit(String.fromCharCode(u), OEM_OF))
				: ansiToOemByte(u);
			c.mem.writeU8(dst + i, o);
		}
	}
	c.ok();
};
def(U32, 'OemToCharA', 2, (c) => convert(c, true, false, false));
def(U32, 'OemToCharW', 2, (c) => convert(c, true, true, false));
def(U32, 'CharToOemA', 2, (c) => convert(c, false, false, false));
def(U32, 'CharToOemW', 2, (c) => convert(c, false, true, false));
def(U32, 'OemToCharBuffA', 3, (c) => convert(c, true, false, true));
def(U32, 'OemToCharBuffW', 3, (c) => convert(c, true, true, true));
def(U32, 'CharToOemBuffA', 3, (c) => convert(c, false, false, true));
def(U32, 'CharToOemBuffW', 3, (c) => convert(c, false, true, true));

// ---------------------------------------------------------------------------
// Raw input devices, touch window query, and RealGetWindowClassW

const RIM_TYPEMOUSE = 0;
const RIM_TYPEKEYBOARD = 1;
const RIDI_PREPARSEDDATA = 0x2000_0005;
const RIDI_DEVICENAME = 0x2000_0007;
const RIDI_DEVICEINFO = 0x2000_000b;
const RAW_MOUSE_HANDLE = 0x0001_0001;
const RAW_KBD_HANDLE = 0x0001_0002;
const ERROR_INSUFFICIENT_BUFFER = 122;

def(U32, 'GetRawInputDeviceList', 3, (c) => {
	const [listPtr, countPtr, cbSize] = [c.arg(0), c.arg(1), c.arg(2)];
	if (countPtr === 0 || cbSize !== 8) {
		c.mem.setLastError(ERROR_INVALID_PARAMETER);
		return c.ret(0xffff_ffff);
	}
	const devices = [
		{ hDevice: RAW_MOUSE_HANDLE, dwType: RIM_TYPEMOUSE },
		{ hDevice: RAW_KBD_HANDLE, dwType: RIM_TYPEKEYBOARD },
	];
	if (listPtr === 0) {
		c.mem.writeU32(countPtr, devices.length);
		return c.ret(0);
	}
	const avail = c.mem.readU32(countPtr);
	if (avail < devices.length) {
		c.mem.writeU32(countPtr, devices.length);
		c.mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
		return c.ret(0xffff_ffff);
	}
	for (let i = 0; i < devices.length; i++) {
		c.mem.writeU32(listPtr + i * 8, devices[i].hDevice);
		c.mem.writeU32(listPtr + i * 8 + 4, devices[i].dwType);
	}
	c.mem.writeU32(countPtr, devices.length);
	c.ret(devices.length);
});

def(U32, 'GetRawInputDeviceInfoA', 4, (c) => {
	const [hDevice, uiCommand, pData, pcbSize] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pcbSize === 0) {
		c.mem.setLastError(ERROR_INVALID_PARAMETER);
		return c.ret(0xffff_ffff);
	}
	if (hDevice !== RAW_MOUSE_HANDLE && hDevice !== RAW_KBD_HANDLE) {
		c.mem.setLastError(ERROR_INVALID_HANDLE);
		return c.ret(0xffff_ffff);
	}
	const isMouse = hDevice === RAW_MOUSE_HANDLE;
	if (uiCommand === RIDI_DEVICENAME) {
		const name = isMouse
			? '\\\\?\\HID#VID_0000&PID_0001#mouse#{378de44c-56ef-11d1-bc8c-00a0c91405dd}'
			: '\\\\?\\HID#VID_0000&PID_0002#keyboard#{884b96c3-56ef-11d1-bc8c-00a0c91405dd}';
		const needed = name.length + 1;
		if (pData === 0) {
			c.mem.writeU32(pcbSize, needed);
			return c.ret(0);
		}
		if (c.mem.readU32(pcbSize) < needed) {
			c.mem.writeU32(pcbSize, needed);
			c.mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
			return c.ret(0xffff_ffff);
		}
		c.putStr(pData, name, needed, false);
		c.mem.writeU32(pcbSize, needed);
		return c.ret(needed);
	}
	if (uiCommand === RIDI_DEVICEINFO) {
		const needed = 32; // sizeof(RID_DEVICE_INFO) on x86
		if (pData === 0) {
			c.mem.writeU32(pcbSize, needed);
			return c.ret(0);
		}
		if (c.mem.readU32(pcbSize) < needed) {
			c.mem.writeU32(pcbSize, needed);
			c.mem.setLastError(ERROR_INSUFFICIENT_BUFFER);
			return c.ret(0xffff_ffff);
		}
		c.mem.zero(pData, needed);
		c.mem.writeU32(pData + 0, needed);
		c.mem.writeU32(pData + 4, isMouse ? RIM_TYPEMOUSE : RIM_TYPEKEYBOARD);
		if (isMouse) {
			c.mem.writeU32(pData + 8, 1); // dwId
			c.mem.writeU32(pData + 12, 3); // dwNumberOfButtons
			c.mem.writeU32(pData + 16, 100); // dwSampleRate
			c.mem.writeU32(pData + 20, 0); // fHasHorizontalWheel
		} else {
			c.mem.writeU32(pData + 8, 4); // dwType (enhanced 101/102-key)
			c.mem.writeU32(pData + 12, 0); // dwSubType
			c.mem.writeU32(pData + 16, 1); // dwKeyboardMode
			c.mem.writeU32(pData + 20, 12); // dwNumberOfFunctionKeys
			c.mem.writeU32(pData + 24, 3); // dwNumberOfIndicators
			c.mem.writeU32(pData + 28, 104); // dwNumberOfKeysTotal
		}
		c.mem.writeU32(pcbSize, needed);
		return c.ret(needed);
	}
	if (uiCommand === RIDI_PREPARSEDDATA) {
		c.mem.writeU32(pcbSize, 0);
		return c.ret(0);
	}
	c.mem.setLastError(ERROR_INVALID_PARAMETER);
	c.ret(0xffff_ffff);
});

def(U32, 'IsTouchWindow', 2, (c) => {
	const pulFlags = c.arg(1);
	if (pulFlags !== 0) c.mem.writeU32(pulFlags, 0);
	c.ret(0);
});

def(U32, 'RealGetWindowClassW', 3, (c) => {
	const [hwnd, buf, maxChars] = [c.arg(0), c.arg(1), c.arg(2)];
	const w = win(c, hwnd);
	if (!w) {
		c.mem.setLastError(ERROR_INVALID_WINDOW_HANDLE);
		return c.ret(0);
	}
	if (buf === 0 || maxChars === 0) return c.ret(0);
	const written = c.putStr(buf, w.className, maxChars, true);
	c.ret(written);
});

// ---------------------------------------------------------------------------
// imm32.dll per-HWND IME context association, default IME window, and
// candidate window bookkeeping backed by user32's window table

const IMM32 = 'imm32.dll';
const IACE_CHILDREN = 0x0001;
const IACE_DEFAULT = 0x0010;
const IACE_IGNORENOCONTEXT = 0x0020;

interface ImmHostState {
	defaultImeWndByTid: Map<number, number>;
	candidateForms: Map<number, Map<number, Uint8Array>>;
	nextImeHwnd: number;
}

const immHostStates = new WeakMap<CoverageHost, ImmHostState>();
const immStateOf = (host: CoverageHost): ImmHostState => {
	let st = immHostStates.get(host);
	if (!st) {
		st = { defaultImeWndByTid: new Map(), candidateForms: new Map(), nextImeHwnd: 0x0009_8000 };
		immHostStates.set(host, st);
	}
	return st;
};

function collectDescendants(c: CoverageCall, root: number): number[] {
	const out: number[] = [];
	const visited = new Set<number>([root]);
	const queue = [root];
	while (queue.length > 0) {
		const cur = queue.shift()!;
		for (const w of c.host.windows.values()) {
			if (w.parentHwnd === cur && !visited.has(w.hwnd)) {
				visited.add(w.hwnd);
				out.push(w.hwnd);
				queue.push(w.hwnd);
			}
		}
	}
	return out;
}

// BOOL ImmAssociateContextEx(HWND hWnd, HIMC hIMC, DWORD dwFlags)
def(IMM32, 'ImmAssociateContextEx', 3, async (c) => {
	const [hwnd, himc, flags] = [c.arg(0), c.arg(1), c.arg(2)];
	if (hwnd === 0) return c.ret(0);
	if (c.host.windows.size > 0 && !c.host.windows.has(hwnd)) {
		return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	}
	const targets = flags & IACE_CHILDREN ? [hwnd, ...collectDescendants(c, hwnd)] : [hwnd];
	for (const target of targets) {
		let nextImc = himc;
		if (flags & IACE_DEFAULT) {
			nextImc = await c.callHle(IMM32, 'ImmGetContext', [target]);
			if (nextImc === 0) nextImc = await c.callHle(IMM32, 'ImmCreateContext', []);
		} else if (flags & IACE_IGNORENOCONTEXT) {
			const cur = await c.callHle(IMM32, 'ImmGetContext', [target]);
			if (cur === 0) continue;
		}
		await c.callHle(IMM32, 'ImmAssociateContext', [target, nextImc]);
	}
	c.ok();
});

// HWND ImmGetDefaultIMEWnd(HWND hWnd)
def(IMM32, 'ImmGetDefaultIMEWnd', 1, (c) => {
	const hwnd = c.arg(0);
	if (hwnd !== 0 && c.host.windows.size > 0 && !c.host.windows.has(hwnd)) {
		return c.fail(ERROR_INVALID_WINDOW_HANDLE);
	}
	const st = immStateOf(c.host);
	const tid = currentTidOf(c);
	let imeHwnd = st.defaultImeWndByTid.get(tid) ?? 0;
	if (imeHwnd === 0 || !c.host.windows.has(imeHwnd)) {
		do {
			imeHwnd = (st.nextImeHwnd += 4) >>> 0;
		} while (c.host.windows.has(imeHwnd));
		c.host.windows.set(imeHwnd, {
			hwnd: imeHwnd,
			parentHwnd: 0,
			className: 'IME',
			text: 'Default IME',
			x: 0,
			y: 0,
			width: 0,
			height: 0,
			style: 0x8000_0000, // WS_POPUP (hidden)
			exStyle: 0,
			controlId: 0,
			visible: false,
			enabled: true,
			wndProc: 0,
			hMenu: 0,
			userData: 0,
			extraBytes: new Map(),
		});
		st.defaultImeWndByTid.set(tid, imeHwnd);
	}
	c.ret(imeHwnd);
});

// BOOL ImmSetCandidateWindow(HIMC hIMC, LPCANDIDATEFORM lpCandidate)
// CANDIDATEFORM: { DWORD dwIndex; DWORD dwStyle; POINT ptCurrentPos; RECT rcArea; } = 32 bytes
def(IMM32, 'ImmSetCandidateWindow', 2, (c) => {
	const [himc, pCand] = [c.arg(0), c.arg(1)];
	if (himc === 0 || pCand === 0) return c.fail(ERROR_INVALID_PARAMETER);
	const idx = c.mem.readU32(pCand);
	if (idx >= 4) return c.fail(ERROR_INVALID_PARAMETER);
	const st = immStateOf(c.host);
	let byIdx = st.candidateForms.get(himc);
	if (!byIdx) st.candidateForms.set(himc, (byIdx = new Map()));
	byIdx.set(idx, new Uint8Array(c.mem.readBytes(pCand, 32)));
	c.ok();
});

// BOOL ImmGetCandidateWindow(HIMC hIMC, DWORD dwIndex, LPCANDIDATEFORM lpCandidate)
def(IMM32, 'ImmGetCandidateWindow', 3, (c) => {
	const [himc, idx, pCand] = [c.arg(0), c.arg(1), c.arg(2)];
	if (himc === 0 || pCand === 0 || idx >= 4) return c.fail(ERROR_INVALID_PARAMETER);
	const saved = immStateOf(c.host).candidateForms.get(himc)?.get(idx);
	if (!saved) return c.ret(0);
	c.mem.writeBytes(pCand, saved);
	c.ok();
});
