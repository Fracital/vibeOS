// comctl32.dll exports without another handler in the Win32 HLE: the comctl32 heap
// (Alloc, ReAlloc, Free, GetSize), Str_GetPtr/Str_SetPtr, the private string helpers
// imported by ordinal, MRU lists kept in the registry, DPA_Clone, DPA_Merge and the
// DPA stream calls, notifications, flat scroll bars over the normal scroll bar calls,
// MenuHelp, CreateToolbar and CreateUpDownControl, property sheet page handles, and
// the image list calls that extend the image list state the HLE already keeps.
//
// DPAs use the structure the DPA handlers elsewhere in the HLE use:
// {cp, pp, hHeap, cpAlloc, cpGrow}, with pp a block from the HLE heap.

import { CoverageCall, callComMethod, def, defForward } from './apiCoverageCore';

const CC = 'comctl32.dll';
const S_OK = 0;
const S_FALSE = 1;
const E_FAIL = 0x8000_4005;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;

const user = (c: CoverageCall, fn: string, args: readonly number[]): Promise<number> =>
	c.callHle('user32.dll', fn, args);
const gdi = (c: CoverageCall, fn: string, args: readonly number[]): Promise<number> => c.callHle('gdi32.dll', fn, args);

// a guest callback declared stdcall may be a cdecl function; the stack pointer is put back either way
const guestCall = async (c: CoverageCall, fn: number, args: readonly number[]): Promise<number> => {
	const esp = c.cpu.esp;
	const r = await c.callGuest(fn, args);
	c.cpu.esp = esp;
	return r;
};
const wstr = (c: CoverageCall, s: string): number => {
	const p = c.mem.heapAlloc((s.length + 1) * 2, true);
	c.mem.writeWString(p, s, s.length + 1);
	return p;
};

// ---------------------------------------------------------------------------
// the comctl32 heap: zero-filled blocks from the HLE heap, which Str_SetPtrW also uses

def(CC, 'Alloc', 1, (c) => c.ret(c.mem.heapAlloc(Math.max(1, c.arg(0)), true)));
def(CC, 'ReAlloc', 2, (c) => {
	const [p, n] = [c.arg(0), c.arg(1)];
	c.ret(p === 0 ? c.mem.heapAlloc(Math.max(1, n), true) : c.mem.heapRealloc(p, Math.max(1, n), true));
});
def(CC, 'Free', 1, (c) => c.ret(c.arg(0) === 0 || c.mem.heapFree(c.arg(0)) ? 1 : 0));
def(CC, 'GetSize', 1, (c) => c.ret(c.mem.heapSize(c.arg(0))));

// returns the length with the NUL, or the size needed when there is no buffer
for (const fn of ['Str_GetPtrA', 'Str_GetPtrW'] as const) {
	def(CC, fn, 3, (c) => {
		const wide = fn.endsWith('W');
		const [src, dst, max] = [c.arg(0), c.arg(1), c.argI(2)];
		const s = c.str(src, wide, 0x10_0000);
		if (dst === 0 && src !== 0) return c.ret(s.length + 1);
		if (max <= 0 || dst === 0) return c.ret(0);
		if (src === 0) {
			c.putStr(dst, '', 1, wide);
			return c.ret(0);
		}
		const len = Math.min(s.length + 1, max);
		c.putStr(dst, s.slice(0, len - 1), len, wide);
		c.ret(len);
	});
}
def(CC, 'Str_SetPtrA', 2, (c) => {
	const [pp, psz] = [c.arg(0), c.arg(1)];
	if (pp === 0) return c.ret(0);
	const old = c.mem.readU32(pp);
	if (psz === 0) {
		if (old !== 0) c.mem.heapFree(old);
		c.mem.writeU32(pp, 0);
		return c.ret(1);
	}
	const s = c.mem.readCString(psz, 0x10_0000);
	const p = old !== 0 ? c.mem.heapRealloc(old, s.length + 1) : c.mem.heapAlloc(s.length + 1);
	if (p === 0) return c.ret(0);
	c.mem.writeCString(p, s, s.length + 1);
	c.mem.writeU32(pp, p);
	c.ret(1);
});

// ---------------------------------------------------------------------------
// the private string helpers comctl32 exports by ordinal (the shlwapi semantics)

const strFns = (wide: boolean) => {
	const read = (c: CoverageCall, p: number): string => c.str(p, wide, 0x10_0000);
	const at = (p: number, i: number): number => p + i * (wide ? 2 : 1);
	return { read, at };
};
const lower = (ch: string): string => ch.toLowerCase();
for (const wide of [false, true]) {
	const sfx = wide ? 'W' : 'A';
	const { read, at } = strFns(wide);
	const chOf = (v: number): string => String.fromCharCode(wide ? v & 0xffff : v & 0xff);
	for (const ci of [false, true]) {
		const eq = (a: string, b: string): boolean => (ci ? lower(a) === lower(b) : a === b);
		def(CC, `StrChr${ci ? 'I' : ''}${sfx}`, 2, (c) => {
			if (c.arg(0) === 0) return c.ret(0);
			const s = read(c, c.arg(0));
			const ch = chOf(c.arg(1));
			for (let i = 0; i < s.length; i++) if (eq(s[i], ch)) return c.ret(at(c.arg(0), i));
			c.ret(0);
		});
		def(CC, `StrRChr${ci ? 'I' : ''}${sfx}`, 3, (c) => {
			const [p, end] = [c.arg(0), c.arg(1)];
			if (p === 0) return c.ret(0);
			const s = read(c, p);
			const n = end !== 0 ? Math.min(s.length, (end - p) / (wide ? 2 : 1)) : s.length;
			const ch = chOf(c.arg(2));
			for (let i = n - 1; i >= 0; i--) if (eq(s[i], ch)) return c.ret(at(p, i));
			c.ret(0);
		});
		def(CC, `StrCSpn${ci ? 'I' : ''}${sfx}`, 2, (c) => {
			const s = read(c, c.arg(0));
			const set = read(c, c.arg(1));
			let i = 0;
			while (i < s.length && ![...set].some((x) => eq(x, s[i]))) i++;
			c.ret(i);
		});
		def(CC, `StrStr${ci ? 'I' : ''}${sfx}`, 2, (c) => {
			if (c.arg(0) === 0 || c.arg(1) === 0) return c.ret(0);
			const s = read(c, c.arg(0));
			const f = read(c, c.arg(1));
			const i = ci ? lower(s).indexOf(lower(f)) : s.indexOf(f);
			c.ret(i >= 0 ? at(c.arg(0), i) : 0);
		});
		// a locale-aware compare of at most n characters: -1, 0 or 1
		def(CC, `StrCmpN${ci ? 'I' : ''}${sfx}`, 3, async (c) => {
			const n = c.argI(2);
			const a = wstr(c, read(c, c.arg(0)).slice(0, Math.max(0, n)));
			const b = wstr(c, read(c, c.arg(1)).slice(0, Math.max(0, n)));
			const r = await c.callHle('kernel32.dll', 'CompareStringW', [0x400, ci ? 1 : 0, a, -1, b, -1]);
			c.mem.heapFree(a);
			c.mem.heapFree(b);
			c.ret(r === 0 ? 0 : r - 2);
		});
	}
	def(CC, `StrRStrI${sfx}`, 3, (c) => {
		const [p, last, find] = [c.arg(0), c.arg(1), c.arg(2)];
		if (p === 0 || find === 0) return c.ret(0);
		const s = lower(read(c, p));
		const f = lower(read(c, find));
		const limit = last !== 0 ? (last - p) / (wide ? 2 : 1) : s.length;
		const i = s.lastIndexOf(f, limit - f.length);
		c.ret(i >= 0 && f.length > 0 ? at(p, i) : 0);
	});
	def(CC, `StrToInt${sfx}`, 1, (c) => {
		const m = /^-?\d*/.exec(read(c, c.arg(0)))![0];
		c.ret(Number.parseInt(m, 10) | 0);
	});
	defForward(CC, `IntlStrEqWorker${sfx}`, 'shlwapi.dll', `IntlStrEqWorker${sfx}`);
}
for (const [ord, name] of [
	[350, 'StrChrA'],
	[351, 'StrRChrA'],
	[352, 'StrCmpNA'],
	[356, 'StrCSpnA'],
	[357, 'StrToIntA'],
	[358, 'StrChrW'],
	[359, 'StrRChrW'],
	[360, 'StrCmpNW'],
	[364, 'StrCSpnW'],
	[365, 'StrToIntW'],
	[366, 'StrChrIA'],
	[367, 'StrChrIW'],
	[368, 'StrRChrIA'],
	[369, 'StrRChrIW'],
	[372, 'StrRStrIA'],
	[373, 'StrRStrIW'],
	[374, 'StrCSpnIA'],
	[375, 'StrCSpnIW'],
	[376, 'IntlStrEqWorkerA'],
	[377, 'IntlStrEqWorkerW'],
] as const) {
	defForward(CC, `Ordinal#${ord}`, CC, name);
}

// ---------------------------------------------------------------------------
// notifications

// NMHDR {hwndFrom, idFrom, code} sent as WM_NOTIFY to hwndTo, or to hwndFrom's parent
const sendNotify = async (c: CoverageCall, to: number, from: number, code: number, hdr: number): Promise<number> => {
	let hwndTo = to;
	if (hwndTo === 0) {
		if (from === 0) return 0;
		hwndTo = await user(c, 'GetParent', [from]);
	}
	const nm = hdr !== 0 ? hdr : c.scratch(12);
	const id = from !== 0 ? await user(c, 'GetDlgCtrlID', [from]) : 0;
	c.mem.writeU32(nm, from);
	c.mem.writeU32(nm + 4, id);
	c.mem.writeU32(nm + 8, code);
	const r = await user(c, 'SendMessageW', [hwndTo, 0x4e, id, nm]); // WM_NOTIFY
	if (hdr === 0) c.mem.heapFree(nm);
	return r;
};
def(CC, 'SendNotify', 4, async (c) => c.ret(await sendNotify(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3))));
defForward(CC, 'Ordinal#341', CC, 'SendNotify');

let muiLanguage = 0;
def(CC, 'InitMUILanguage', 1, (c) => {
	muiLanguage = c.arg(0) & 0xffff;
	c.ret(0);
});
def(CC, 'GetMUILanguage', 0, (c) => c.ret(muiLanguage));

// ---------------------------------------------------------------------------
// flat scroll bars draw as normal scroll bars; the properties are kept per window

const flatSb = new Map<number, Map<number, number>>();
def(CC, 'InitializeFlatSB', 1, async (c) => {
	const props = new Map<number, number>();
	// WSB_PROP_CYVSCROLL 1, CXHSCROLL 2, CYHSCROLL 4, CXVSCROLL 8, CXHTHUMB 0x10, CYVTHUMB 0x20
	for (const [prop, metric] of [
		[1, 20],
		[2, 21],
		[4, 3],
		[8, 2],
		[0x10, 10],
		[0x20, 9],
	] as const)
		props.set(prop, await user(c, 'GetSystemMetrics', [metric]));
	flatSb.set(c.arg(0), props);
	c.ret(1);
});
def(CC, 'UninitializeFlatSB', 1, (c) => c.ret(flatSb.delete(c.arg(0)) ? S_OK : S_FALSE));
def(CC, 'FlatSB_GetScrollProp', 3, (c) => {
	const props = flatSb.get(c.arg(0));
	if (!props || c.arg(2) === 0) return c.ret(0);
	c.mem.writeU32(c.arg(2), props.get(c.arg(1)) ?? 0);
	c.ret(1);
});
def(CC, 'FlatSB_SetScrollProp', 4, (c) => {
	const props = flatSb.get(c.arg(0));
	if (!props) return c.ret(0);
	props.set(c.arg(1), c.arg(2));
	c.ret(1);
});
for (const fn of [
	'EnableScrollBar',
	'GetScrollInfo',
	'GetScrollPos',
	'GetScrollRange',
	'SetScrollInfo',
	'SetScrollPos',
	'SetScrollRange',
	'ShowScrollBar',
]) {
	defForward(CC, `FlatSB_${fn}`, 'user32.dll', fn);
}

// ---------------------------------------------------------------------------
// windows built from other exports

defForward(CC, 'CreateStatusWindow', CC, 'CreateStatusWindowA');
defForward(CC, 'DrawStatusText', CC, 'DrawStatusTextA');
defForward(CC, 'ImageList_LoadImage', CC, 'ImageList_LoadImageA');
defForward(CC, 'CreatePropertySheetPage', CC, 'CreatePropertySheetPageA');
defForward(CC, 'PropertySheet', CC, 'PropertySheetA');

// WM_MENUSELECT puts the string lpwIDs[1] + item id in the status bar's simple pane
def(CC, 'MenuHelp', 7, async (c) => {
	const [msg, wParam, lParam, , hInst, hwndStatus, ids] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (msg !== 0x11f || hwndStatus === 0) return c.ret(0);
	if (wParam >>> 16 === 0xffff && lParam === 0) {
		await user(c, 'SendMessageW', [hwndStatus, 0x409, 0, 0]); // SB_SIMPLE FALSE
		return c.ret(0);
	}
	const buf = c.scratch(512);
	// MF_POPUP items have no help string
	if ((wParam >>> 16) & 0x10 || ids === 0) c.mem.writeU16(buf, 0);
	else if ((await user(c, 'LoadStringW', [hInst, c.mem.readU32(ids + 4) + (wParam & 0xffff), buf, 256])) === 0)
		c.mem.writeU16(buf, 0);
	await user(c, 'SendMessageW', [hwndStatus, 0x40b, 255 | 0x100, buf]); // SB_SETTEXTW, SBT_NOBORDERS
	await user(c, 'SendMessageW', [hwndStatus, 0x409, 1, 0]);
	c.mem.heapFree(buf);
	c.ret(0);
});

// the 16-byte TBBUTTON of CreateToolbar (no iString) widened for CreateToolbarEx
def(CC, 'CreateToolbar', 8, async (c) => {
	const [hwnd, style, id, nBitmaps, hInst, bmId, buttons, n] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => c.arg(i));
	const wide = c.scratch(Math.max(1, n) * 20);
	for (let i = 0; i < n; i++) c.mem.copyBlock(wide + i * 20, buttons + i * 16, 16);
	const r = await c.callHle(CC, 'CreateToolbarEx', [
		hwnd,
		style | 0x40,
		id,
		nBitmaps,
		hInst,
		bmId,
		wide,
		n,
		0,
		0,
		0,
		0,
		20,
	]);
	c.mem.heapFree(wide);
	c.ret(r);
});
defForward(CC, 'Ordinal#7', CC, 'CreateToolbar');

def(CC, 'CreateUpDownControl', 12, async (c) => {
	const a = Array.from({ length: 12 }, (_, i) => c.arg(i));
	const [style, x, y, cx, cy, parent, id, hInst, buddy, upper, lower, pos] = a;
	const cls = wstr(c, 'msctls_updown32');
	const hwnd = await user(c, 'CreateWindowExW', [0, cls, 0, style, x, y, cx, cy, parent, id, hInst, 0]);
	c.mem.heapFree(cls);
	if (hwnd !== 0) {
		if (buddy !== 0) await user(c, 'SendMessageW', [hwnd, 0x469, buddy, 0]); // UDM_SETBUDDY
		await user(c, 'SendMessageW', [hwnd, 0x465, 0, ((upper & 0xffff) << 16) | (lower & 0xffff)]); // UDM_SETRANGE
		await user(c, 'SendMessageW', [hwnd, 0x467, 0, pos & 0xffff]); // UDM_SETPOS
	}
	c.ret(hwnd);
});
defForward(CC, 'Ordinal#16', CC, 'CreateUpDownControl');

// drag lists: the list box is marked and DRAGLISTMSGSTRING registered for the owner
const dragLists = new Set<number>();
def(CC, 'MakeDragList', 1, async (c) => {
	const name = wstr(c, 'commctrl_DragListMsg');
	await user(c, 'RegisterWindowMessageW', [name]);
	c.mem.heapFree(name);
	dragLists.add(c.arg(0));
	c.ret(c.arg(0) !== 0 ? 1 : 0);
});
// LBItemFromPt(hLB, POINT pt (screen), bAutoScroll): the item under the point, or -1
def(CC, 'LBItemFromPt', 4, async (c) => {
	const hlb = c.arg(0);
	const pt = c.scratch(24);
	c.mem.writeU32(pt, c.arg(1));
	c.mem.writeU32(pt + 4, c.arg(2));
	await user(c, 'ScreenToClient', [hlb, pt]);
	await user(c, 'GetClientRect', [hlb, pt + 8]);
	const [x, y] = [c.mem.readI32(pt), c.mem.readI32(pt + 4)];
	const [r, b] = [c.mem.readI32(pt + 16), c.mem.readI32(pt + 20)];
	c.mem.heapFree(pt);
	if (x < 0 || y < 0 || x >= r || y >= b) return c.ret(0xffff_ffff);
	const top = await user(c, 'SendMessageW', [hlb, 0x18e, 0, 0]); // LB_GETTOPINDEX
	const h = Math.max(1, await user(c, 'SendMessageW', [hlb, 0x1a1, 0, 0])); // LB_GETITEMHEIGHT
	const count = await user(c, 'SendMessageW', [hlb, 0x18b, 0, 0]); // LB_GETCOUNT
	const idx = (top | 0) + Math.floor(y / h);
	c.ret(idx < (count | 0) ? idx : 0xffff_ffff);
});
// the insertion arrow is decoration beside the list box; nothing to return
def(CC, 'DrawInsert', 3, (c) => c.ret(0));
defForward(CC, 'Ordinal#13', CC, 'MakeDragList');
defForward(CC, 'Ordinal#14', CC, 'LBItemFromPt');
defForward(CC, 'Ordinal#15', CC, 'DrawInsert');

// LIM_SMALL 0 and LIM_LARGE 1 pick the system icon metrics
const loadIcon = async (c: CoverageCall, cx: number, cy: number, pp: number): Promise<number> => {
	if (pp === 0) return E_INVALIDARG;
	const h = await user(c, 'LoadImageW', [c.arg(0), c.arg(1), 1, cx, cy, 0]);
	c.mem.writeU32(pp, h);
	return h !== 0 ? S_OK : E_FAIL;
};
def(CC, 'LoadIconMetric', 4, async (c) => {
	const lims = c.arg(2);
	if (lims > 1) return c.ret(E_INVALIDARG);
	const cx = await user(c, 'GetSystemMetrics', [lims === 0 ? 49 : 11]);
	const cy = await user(c, 'GetSystemMetrics', [lims === 0 ? 50 : 12]);
	c.ret(await loadIcon(c, cx, cy, c.arg(3)));
});
def(CC, 'LoadIconWithScaleDown', 5, async (c) => c.ret(await loadIcon(c, c.arg(2), c.arg(3), c.arg(4))));
defForward(CC, 'Ordinal#380', CC, 'LoadIconMetric');
defForward(CC, 'Ordinal#381', CC, 'LoadIconWithScaleDown');

// ---------------------------------------------------------------------------
// DPA: {cp, pp, hHeap, cpAlloc, cpGrow}

const dpaItems = (c: CoverageCall, h: number): number[] => {
	const n = c.mem.readI32(h);
	const pp = c.mem.readU32(h + 4);
	return Array.from({ length: Math.max(0, n) }, (_, i) => c.mem.readU32(pp + i * 4));
};
// stores items, growing pp in cpGrow steps as the DPA handlers do
const dpaStore = (c: CoverageCall, h: number, items: number[]): boolean => {
	let alloc = c.mem.readI32(h + 12);
	let pp = c.mem.readU32(h + 4);
	if (items.length > alloc || pp === 0) {
		const grow = Math.max(8, c.mem.readI32(h + 16));
		alloc = Math.max(grow, Math.ceil(items.length / grow) * grow);
		const next = c.mem.heapAlloc(alloc * 4, true);
		if (next === 0) return false;
		if (pp !== 0) c.mem.heapFree(pp);
		pp = next;
		c.mem.writeU32(h + 4, pp);
		c.mem.writeU32(h + 12, alloc);
	}
	items.forEach((p, i) => c.mem.writeU32(pp + i * 4, p));
	c.mem.writeU32(h, items.length);
	return true;
};

def(CC, 'DPA_Clone', 2, (c) => {
	const [src, dstIn] = [c.arg(0), c.arg(1)];
	if (src === 0) return c.ret(0);
	let dst = dstIn;
	if (dst === 0) {
		dst = c.mem.heapAlloc(20, true);
		if (dst === 0) return c.ret(0);
		c.mem.writeU32(dst + 8, c.mem.readU32(src + 8));
		c.mem.writeU32(dst + 16, c.mem.readU32(src + 16));
	}
	if (!dpaStore(c, dst, dpaItems(c, src))) return c.ret(0);
	c.ret(dst);
});
defForward(CC, 'Ordinal#331', CC, 'DPA_Clone');

// a stable merge sort driven by the guest's compare(p1, p2, lParam)
const sortWith = async (c: CoverageCall, items: number[], cmp: number, lParam: number): Promise<number[]> => {
	if (items.length < 2) return items;
	const mid = items.length >> 1;
	const a = await sortWith(c, items.slice(0, mid), cmp, lParam);
	const b = await sortWith(c, items.slice(mid), cmp, lParam);
	const out: number[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (((await guestCall(c, cmp, [a[i], b[j], lParam])) | 0) <= 0) out.push(a[i++]);
		else out.push(b[j++]);
	}
	return out.concat(a.slice(i), b.slice(j));
};

// DPAM_SORTED 1, DPAM_UNION 4, DPAM_INTERSECT 8; merge callback messages
// DPAMM_MERGE 1, DPAMM_DELETE 2, DPAMM_INSERT 3
def(CC, 'DPA_Merge', 6, async (c) => {
	const [h1, h2, flags, cmp, merge, lParam] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (h1 === 0 || h2 === 0 || cmp === 0 || merge === 0) return c.ret(0);
	let a = dpaItems(c, h1);
	let b = dpaItems(c, h2);
	if ((flags & 1) === 0) {
		a = await sortWith(c, a, cmp, lParam);
		b = await sortWith(c, b, cmp, lParam);
		dpaStore(c, h2, b);
	}
	let ok = true;
	let i = a.length - 1;
	let j = b.length - 1;
	while (j >= 0) {
		if (i < 0) {
			if (flags & 4) {
				for (; j >= 0; j--) {
					const p = await guestCall(c, merge, [3, b[j], 0, lParam]);
					if (p === 0) {
						ok = false;
						break;
					}
					a.unshift(p);
				}
			}
			break;
		}
		const r = (await guestCall(c, cmp, [a[i], b[j], lParam])) | 0;
		if (r === 0) {
			const p = await guestCall(c, merge, [1, a[i], b[j], lParam]);
			if (p === 0) {
				ok = false;
				break;
			}
			a[i--] = p;
			j--;
		} else if (r > 0) {
			if (flags & 8) {
				const [gone] = a.splice(i, 1);
				await guestCall(c, merge, [2, gone, 0, lParam]);
			}
			i--;
		} else {
			if (flags & 4) {
				const p = await guestCall(c, merge, [3, b[j], 0, lParam]);
				if (p === 0) {
					ok = false;
					break;
				}
				a.splice(i + 1, 0, p);
			}
			j--;
		}
	}
	dpaStore(c, h1, a);
	c.ret(ok ? 1 : 0);
});
defForward(CC, 'Ordinal#11', CC, 'DPA_Merge');

// stream form: {dwSize (whole block), 1, item count}, then what the callback writes per item
const stmSeek = async (c: CoverageCall, stm: number, pos: bigint, origin: number): Promise<bigint> => {
	const out = c.scratch(8);
	await callComMethod(c, stm, 5, [Number(pos & 0xffff_ffffn), Number((pos >> 32n) & 0xffff_ffffn), origin, out]);
	const r = c.mem.readU64(out);
	c.mem.heapFree(out);
	return r;
};
def(CC, 'DPA_SaveStream', 4, async (c) => {
	const [h, proc, stm, lParam] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (h === 0 || proc === 0 || stm === 0) return c.ret(E_INVALIDARG);
	const start = await stmSeek(c, stm, 0n, 1);
	const head = c.scratch(12);
	c.mem.writeU32(head, 12);
	c.mem.writeU32(head + 4, 1);
	c.mem.writeU32(head + 8, 0);
	let hr = await callComMethod(c, stm, 4, [head, 12, 0]);
	if (hr !== S_OK) {
		c.mem.heapFree(head);
		return c.ret(hr);
	}
	const items = dpaItems(c, h);
	const info = c.scratch(8);
	let n = 0;
	for (; n < items.length; n++) {
		c.mem.writeU32(info, n);
		c.mem.writeU32(info + 4, items[n]);
		if ((await guestCall(c, proc, [info, stm, lParam])) !== S_OK) {
			hr = S_FALSE;
			break;
		}
	}
	const end = await stmSeek(c, stm, 0n, 1);
	c.mem.writeU32(head, Number(end - start));
	c.mem.writeU32(head + 8, n);
	await stmSeek(c, stm, start, 0);
	await callComMethod(c, stm, 4, [head, 12, 0]);
	await stmSeek(c, stm, end, 0);
	c.mem.heapFree(head);
	c.mem.heapFree(info);
	c.ret(hr);
});
def(CC, 'DPA_LoadStream', 4, async (c) => {
	const [phdpa, proc, stm, lParam] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (phdpa === 0 || proc === 0 || stm === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(phdpa, 0);
	const start = await stmSeek(c, stm, 0n, 1);
	const head = c.scratch(16);
	const got = head + 12;
	let hr = await callComMethod(c, stm, 3, [head, 12, got]);
	const [size, tag, count] = [c.mem.readU32(head), c.mem.readU32(head + 4), c.mem.readU32(head + 8)];
	const read = c.mem.readU32(got);
	c.mem.heapFree(head);
	if (hr !== S_OK) return c.ret(hr);
	if (read < 12 || size < 12 || tag !== 1) {
		await stmSeek(c, stm, start, 0);
		return c.ret(E_FAIL);
	}
	if (count > 0x0fff_ffff) return c.ret(E_OUTOFMEMORY);
	const h = await c.callHle(CC, 'DPA_Create', [Math.max(1, count)]);
	if (h === 0) return c.ret(E_OUTOFMEMORY);
	const info = c.scratch(8);
	const items: number[] = [];
	for (let i = 0; i < count; i++) {
		c.mem.writeU32(info, i);
		c.mem.writeU32(info + 4, 0);
		if ((await guestCall(c, proc, [info, stm, lParam])) !== S_OK) {
			hr = S_FALSE;
			break;
		}
		items.push(c.mem.readU32(info + 4));
	}
	c.mem.heapFree(info);
	dpaStore(c, h, items);
	c.mem.writeU32(phdpa, h);
	c.ret(hr);
});
defForward(CC, 'Ordinal#9', CC, 'DPA_LoadStream');
defForward(CC, 'Ordinal#10', CC, 'DPA_SaveStream');

// ---------------------------------------------------------------------------
// MRU lists: values "a".."z" under the key plus "MRUList", the letters newest first

interface MruList {
	max: number;
	binary: boolean;
	cacheWrite: boolean;
	hKey: number;
	subKey: string;
	cmp: number;
	wide: boolean;
	slots: Array<string | Uint8Array | null>;
	order: string;
	dirty: boolean;
}
const mruLists = new Map<number, MruList>();

const regOpen = async (c: CoverageCall, m: MruList): Promise<number> => {
	const name = wstr(c, m.subKey);
	const out = c.scratch(4);
	// KEY_ALL_ACCESS
	const r = await c.callHle('advapi32.dll', 'RegCreateKeyExW', [m.hKey, name, 0, 0, 0, 0xf003f, 0, out, 0]);
	const hk = r === 0 ? c.mem.readU32(out) : 0;
	c.mem.heapFree(name);
	c.mem.heapFree(out);
	return hk;
};
const regRead = async (
	c: CoverageCall,
	hk: number,
	value: string
): Promise<{ type: number; bytes: Uint8Array } | null> => {
	const name = wstr(c, value);
	const meta = c.scratch(8);
	let res: { type: number; bytes: Uint8Array } | null = null;
	if ((await c.callHle('advapi32.dll', 'RegQueryValueExW', [hk, name, 0, meta, 0, meta + 4])) === 0) {
		const n = c.mem.readU32(meta + 4);
		const buf = c.scratch(n + 2);
		if ((await c.callHle('advapi32.dll', 'RegQueryValueExW', [hk, name, 0, meta, buf, meta + 4])) === 0)
			res = { type: c.mem.readU32(meta), bytes: c.mem.readBytes(buf, c.mem.readU32(meta + 4)).slice() };
		c.mem.heapFree(buf);
	}
	c.mem.heapFree(name);
	c.mem.heapFree(meta);
	return res;
};
const regWrite = async (c: CoverageCall, hk: number, value: string, type: number, bytes: Uint8Array): Promise<void> => {
	const name = wstr(c, value);
	const buf = c.scratch(bytes.length);
	c.mem.writeBytes(buf, bytes);
	await c.callHle('advapi32.dll', 'RegSetValueExW', [hk, name, 0, type, buf, bytes.length]);
	c.mem.heapFree(name);
	c.mem.heapFree(buf);
};
const wideBytes = (s: string): Uint8Array => {
	const b = new Uint8Array((s.length + 1) * 2);
	for (let i = 0; i < s.length; i++) {
		b[i * 2] = s.charCodeAt(i) & 0xff;
		b[i * 2 + 1] = s.charCodeAt(i) >> 8;
	}
	return b;
};
const bytesWide = (b: Uint8Array): string => {
	let s = '';
	for (let i = 0; i + 1 < b.length; i += 2) {
		const ch = b[i] | (b[i + 1] << 8);
		if (ch === 0) break;
		s += String.fromCharCode(ch);
	}
	return s;
};

const mruSave = async (c: CoverageCall, m: MruList, removed: string[] = []): Promise<void> => {
	const hk = await regOpen(c, m);
	if (hk === 0) return;
	for (const letter of m.order) {
		const v = m.slots[letter.charCodeAt(0) - 97];
		if (v === null) continue;
		if (typeof v === 'string') await regWrite(c, hk, letter, 1, wideBytes(v));
		else await regWrite(c, hk, letter, 3, v);
	}
	for (const letter of removed) {
		const name = wstr(c, letter);
		await c.callHle('advapi32.dll', 'RegDeleteValueW', [hk, name]);
		c.mem.heapFree(name);
	}
	await regWrite(c, hk, 'MRUList', 1, wideBytes(m.order));
	await c.callHle('advapi32.dll', 'RegCloseKey', [hk]);
	m.dirty = false;
};
const mruChanged = async (c: CoverageCall, m: MruList, removed: string[] = []): Promise<void> => {
	m.dirty = true;
	if (!m.cacheWrite || removed.length > 0) await mruSave(c, m, removed);
};

// MRUINFO {cbSize, uMax, fFlags (MRU_BINARY 1, MRU_CACHEWRITE 2), hKey, lpszSubKey, lpfnCompare}
const createMru = async (c: CoverageCall, info: number, wide: boolean): Promise<number> => {
	if (info === 0) return 0;
	const max = Math.min(26, c.mem.readU32(info + 4));
	const flags = c.mem.readU32(info + 8);
	const hKey = c.mem.readU32(info + 12);
	const sub = c.mem.readU32(info + 16);
	if (max === 0 || hKey === 0 || sub === 0) return 0;
	const m: MruList = {
		max,
		binary: (flags & 1) !== 0,
		cacheWrite: (flags & 2) !== 0,
		hKey,
		subKey: c.str(sub, wide),
		cmp: c.mem.readU32(info + 20),
		wide,
		slots: new Array(max).fill(null),
		order: '',
		dirty: false,
	};
	const hk = await regOpen(c, m);
	if (hk !== 0) {
		const list = await regRead(c, hk, 'MRUList');
		const letters = list ? bytesWide(list.bytes) : '';
		for (const letter of letters) {
			const i = letter.charCodeAt(0) - 97;
			if (i < 0 || i >= max || m.order.includes(letter)) continue;
			const v = await regRead(c, hk, letter);
			if (!v) continue;
			m.slots[i] = m.binary ? v.bytes : bytesWide(v.bytes);
			m.order += letter;
		}
		await c.callHle('advapi32.dll', 'RegCloseKey', [hk]);
	}
	const h = c.mem.heapAlloc(4, true);
	mruLists.set(h, m);
	return h;
};
for (const [fn, wide] of [
	['CreateMRUListA', false],
	['CreateMRUListW', true],
] as const) {
	def(CC, fn, 1, async (c) => c.ret(await createMru(c, c.arg(0), wide)));
	def(CC, fn.replace('List', 'ListLazy'), 4, async (c) => c.ret(await createMru(c, c.arg(0), wide)));
}
def(CC, 'FreeMRUList', 1, async (c) => {
	const m = mruLists.get(c.arg(0));
	if (!m) return c.ret(0);
	if (m.dirty) await mruSave(c, m);
	mruLists.delete(c.arg(0));
	c.mem.heapFree(c.arg(0));
	c.ret(1);
});

// the slot holding an equal item, through the guest compare function when the list has one
const mruFind = async (c: CoverageCall, m: MruList, item: string | Uint8Array): Promise<number> => {
	for (let i = 0; i < m.max; i++) {
		const v = m.slots[i];
		if (v === null) continue;
		if (typeof item === 'string' && typeof v === 'string') {
			if (m.cmp === 0) {
				if (item.toLowerCase() === v.toLowerCase()) return i;
				continue;
			}
			const a = m.wide ? wstr(c, item) : c.allocStr(item, false);
			const b = m.wide ? wstr(c, v) : c.allocStr(v, false);
			const r = await guestCall(c, m.cmp, [a, b]);
			c.mem.heapFree(a);
			c.mem.heapFree(b);
			if (r === 0) return i;
		} else if (typeof item !== 'string' && typeof v !== 'string') {
			if (m.cmp === 0) {
				if (item.length === v.length && item.every((x, k) => x === v[k])) return i;
				continue;
			}
			const a = c.scratch(item.length);
			const b = c.scratch(v.length);
			c.mem.writeBytes(a, item);
			c.mem.writeBytes(b, v);
			const r = await guestCall(c, m.cmp, [a, b, item.length]);
			c.mem.heapFree(a);
			c.mem.heapFree(b);
			if (r === 0) return i;
		}
	}
	return -1;
};
const mruAdd = async (c: CoverageCall, m: MruList, item: string | Uint8Array): Promise<number> => {
	let slot = await mruFind(c, m, item);
	if (slot >= 0) {
		m.order = m.order.replace(String.fromCharCode(97 + slot), '');
	} else {
		// a free slot, or the oldest item's slot (its letter is rewritten in place)
		slot = m.slots.indexOf(null);
		if (slot < 0) {
			slot = m.order.charCodeAt(m.order.length - 1) - 97;
			m.order = m.order.slice(0, -1);
		}
		m.slots[slot] = item;
	}
	m.order = String.fromCharCode(97 + slot) + m.order;
	await mruChanged(c, m);
	return slot;
};
for (const [fn, wide] of [
	['AddMRUStringA', false],
	['AddMRUStringW', true],
] as const) {
	def(CC, fn, 2, async (c) => {
		const m = mruLists.get(c.arg(0));
		if (!m || c.arg(1) === 0) return c.fail(87, 0xffff_ffff); // ERROR_INVALID_PARAMETER
		c.ret(await mruAdd(c, m, c.str(c.arg(1), wide)));
	});
}
def(CC, 'AddMRUData', 3, async (c) => {
	const m = mruLists.get(c.arg(0));
	if (!m || c.arg(1) === 0) return c.ret(0xffff_ffff);
	c.ret(await mruAdd(c, m, c.mem.readBytes(c.arg(1), c.arg(2)).slice()));
});
// the slot number of an equal item ('a' + slot in *lpRegNum), or -1
const mruFindExport = async (c: CoverageCall, item: string | Uint8Array, regNum: number): Promise<void> => {
	const m = mruLists.get(c.arg(0));
	if (!m) return c.ret(0xffff_ffff);
	const slot = await mruFind(c, m, item);
	if (slot >= 0 && regNum !== 0) c.mem.writeU32(regNum, 97 + slot);
	c.ret(slot);
};
def(CC, 'FindMRUStringA', 3, async (c) => mruFindExport(c, c.str(c.arg(1), false), c.arg(2)));
def(CC, 'FindMRUStringW', 3, async (c) => mruFindExport(c, c.str(c.arg(1), true), c.arg(2)));
def(CC, 'FindMRUData', 4, async (c) => mruFindExport(c, c.mem.readBytes(c.arg(1), c.arg(2)).slice(), c.arg(3)));

// item nItemPos, newest first; with no buffer or a negative position, the item count
for (const [fn, wide] of [
	['EnumMRUListA', false],
	['EnumMRUListW', true],
] as const) {
	def(CC, fn, 4, (c) => {
		const m = mruLists.get(c.arg(0));
		const [pos, buf, size] = [c.argI(1), c.arg(2), c.argI(3)];
		if (!m) return c.ret(0xffff_ffff);
		if (pos < 0 || buf === 0) return c.ret(m.order.length);
		if (pos >= m.order.length) return c.ret(0xffff_ffff);
		const v = m.slots[m.order.charCodeAt(pos) - 97]!;
		if (typeof v === 'string') {
			if (size <= 0) return c.ret(0);
			return c.ret(c.putStr(buf, v, size, wide));
		}
		const n = Math.min(v.length, Math.max(0, size));
		c.mem.writeBytes(buf, v.subarray(0, n));
		c.ret(n);
	});
}
def(CC, 'DelMRUString', 2, async (c) => {
	const m = mruLists.get(c.arg(0));
	const pos = c.argI(1);
	if (!m || pos < 0 || pos >= m.order.length) return c.ret(0);
	const letter = m.order[pos];
	m.slots[letter.charCodeAt(0) - 97] = null;
	m.order = m.order.slice(0, pos) + m.order.slice(pos + 1);
	await mruChanged(c, m, [letter]);
	c.ret(1);
});
for (const [ord, name] of [
	[151, 'CreateMRUListA'],
	[152, 'FreeMRUList'],
	[153, 'AddMRUStringA'],
	[154, 'EnumMRUListA'],
	[155, 'FindMRUStringA'],
	[156, 'DelMRUString'],
	[157, 'CreateMRUListLazyA'],
	[167, 'AddMRUData'],
	[169, 'FindMRUData'],
	[233, 'Str_GetPtrA'],
	[234, 'Str_SetPtrA'],
	[235, 'Str_GetPtrW'],
	[400, 'CreateMRUListW'],
	[401, 'AddMRUStringW'],
	[402, 'FindMRUStringW'],
	[403, 'EnumMRUListW'],
	[404, 'CreateMRUListLazyW'],
	[71, 'Alloc'],
	[72, 'ReAlloc'],
	[73, 'Free'],
	[74, 'GetSize'],
] as const) {
	defForward(CC, `Ordinal#${ord}`, CC, name);
}

// ---------------------------------------------------------------------------
// image lists: the state Win32HleSubsystem keeps per HIMAGELIST, read through a cast.
// Every image is a cx by cy cell at srcX of a bitmap strip, drawn with its mask colour
// as the transparent colour, or an icon.

interface ImageEntry {
	hBitmap: number;
	srcX: number;
	maskColor: number;
	hIcon: number;
}
interface ImageList {
	cx: number;
	cy: number;
	bkColor: number;
	icons: number[];
	images: ImageEntry[];
	// kept here: overlay image per overlay index 1..15, and the ILC_ flags
	overlays?: number[];
	flags?: number;
}
interface ImageListHost {
	imageLists: Map<number, ImageList>;
	nextImageList: number;
	iconBitmaps: Map<number, number>;
}
const ilHost = (c: CoverageCall): ImageListHost => c.host as unknown as ImageListHost;
const ilGet = (c: CoverageCall, h: number): ImageList | undefined => ilHost(c).imageLists.get(h);
const ilNew = (c: CoverageCall, list: ImageList): number => {
	const host = ilHost(c);
	const h = host.nextImageList;
	host.nextImageList += 4;
	host.imageLists.set(h, list);
	return h;
};
const CLR_NONE = 0xffff_ffff;

// a 32bpp copy of a cx by cy cell, so the caller may delete its own bitmap
const copyCell = async (
	c: CoverageCall,
	src: number,
	sx: number,
	sy: number,
	cx: number,
	cy: number
): Promise<number> => {
	const bmp = await gdi(c, 'CreateBitmap', [cx, cy, 1, 32, 0]);
	const sdc = await gdi(c, 'CreateCompatibleDC', [0]);
	const ddc = await gdi(c, 'CreateCompatibleDC', [0]);
	const so = await gdi(c, 'SelectObject', [sdc, src]);
	const dob = await gdi(c, 'SelectObject', [ddc, bmp]);
	await gdi(c, 'BitBlt', [ddc, 0, 0, cx, cy, sdc, sx, sy, 0xcc0020]);
	await gdi(c, 'SelectObject', [sdc, so]);
	await gdi(c, 'SelectObject', [ddc, dob]);
	await gdi(c, 'DeleteDC', [sdc]);
	await gdi(c, 'DeleteDC', [ddc]);
	return bmp;
};

def(CC, 'ImageList_GetBkColor', 1, (c) => c.ret(ilGet(c, c.arg(0))?.bkColor ?? CLR_NONE));
def(CC, 'ImageList_SetOverlayImage', 3, (c) => {
	const l = ilGet(c, c.arg(0));
	const [img, ovl] = [c.argI(1), c.argI(2)];
	if (!l || ovl < 1 || ovl > 15 || img < -1 || img >= l.images.length) return c.ret(0);
	(l.overlays ??= new Array(16).fill(-1))[ovl] = img;
	c.ret(1);
});
// IMAGEINFO {hbmImage, hbmMask, Unused1, Unused2, rcImage}
def(CC, 'ImageList_GetImageInfo', 3, (c) => {
	const l = ilGet(c, c.arg(0));
	const [i, p] = [c.argI(1), c.arg(2)];
	if (!l || p === 0 || i < 0 || i >= l.images.length) return c.ret(0);
	const e = l.images[i];
	const bmp = e.hBitmap !== 0 ? e.hBitmap : (ilHost(c).iconBitmaps.get(e.hIcon) ?? 0);
	c.mem.zero(p, 32);
	c.mem.writeU32(p, bmp);
	[e.srcX, 0, e.srcX + l.cx, l.cy].forEach((v, k) => c.mem.writeU32(p + 16 + k * 4, v));
	c.ret(1);
});
def(CC, 'ImageList_GetImageRect', 3, (c) => {
	const l = ilGet(c, c.arg(0));
	const [i, p] = [c.argI(1), c.arg(2)];
	if (!l || p === 0 || i < 0 || i >= l.images.length) return c.ret(0);
	const x = l.images[i].srcX;
	[x, 0, x + l.cx, l.cy].forEach((v, k) => c.mem.writeU32(p + k * 4, v));
	c.ret(1);
});
def(CC, 'ImageList_Replace', 4, async (c) => {
	const l = ilGet(c, c.arg(0));
	const [i, hbm] = [c.argI(1), c.arg(2)];
	if (!l || hbm === 0 || i < 0 || i >= l.images.length) return c.ret(0);
	l.images[i] = { hBitmap: await copyCell(c, hbm, 0, 0, l.cx, l.cy), srcX: 0, maskColor: CLR_NONE, hIcon: 0 };
	l.icons[i] = 0;
	c.ret(1);
});
def(CC, 'ImageList_SetImageCount', 2, (c) => {
	const l = ilGet(c, c.arg(0));
	if (!l) return c.ret(0);
	const n = c.arg(1);
	if (n < l.images.length) {
		l.images.length = n;
		l.icons.length = n;
	}
	while (l.images.length < n) {
		l.images.push({ hBitmap: 0, srcX: 0, maskColor: CLR_NONE, hIcon: 0 });
		l.icons.push(0);
	}
	c.ret(1);
});
const cloneList = (l: ImageList): ImageList => ({
	...l,
	icons: [...l.icons],
	images: l.images.map((e) => ({ ...e })),
	overlays: l.overlays ? [...l.overlays] : undefined,
});
def(CC, 'ImageList_Duplicate', 1, (c) => {
	const l = ilGet(c, c.arg(0));
	c.ret(l ? ilNew(c, cloneList(l)) : 0);
});
// ILCF_MOVE 0 and ILCF_SWAP 1, within one list
def(CC, 'ImageList_Copy', 5, (c) => {
	const [hd, id, hs, is, fl] = [c.arg(0), c.argI(1), c.arg(2), c.argI(3), c.arg(4)];
	const d = ilGet(c, hd);
	const s = ilGet(c, hs);
	if (!d || !s || hd !== hs || id < 0 || is < 0 || id >= d.images.length || is >= s.images.length) return c.ret(0);
	const tmp = { ...d.images[id] };
	d.images[id] = { ...s.images[is] };
	d.icons[id] = s.icons[is];
	if (fl & 1) {
		s.images[is] = tmp;
		s.icons[is] = tmp.hIcon;
	}
	c.ret(1);
});
def(CC, 'ImageList_GetFlags', 1, (c) => c.ret(ilGet(c, c.arg(0))?.flags ?? 0));
def(CC, 'ImageList_SetFlags', 2, (c) => {
	const l = ilGet(c, c.arg(0));
	if (!l) return c.ret(0);
	l.flags = c.arg(1);
	c.ret(1);
});
// a palette applies to image lists of 8 bits or less; these hold 32-bit cells
def(CC, 'ImageList_SetColorTable', 4, (c) => c.ret(0));
defForward(CC, 'Ordinal#390', CC, 'ImageList_SetColorTable');

// IMAGELISTDRAWPARAMS {cbSize, himl, i, hdcDst, x, y, cx, cy, xBitmap, yBitmap, rgbBk, rgbFg, fStyle, dwRop}
def(CC, 'ImageList_DrawIndirect', 1, async (c) => {
	const p = c.arg(0);
	if (p === 0 || c.mem.readU32(p) < 56) return c.ret(0);
	const r = (o: number): number => c.mem.readU32(p + o);
	c.ret(
		await c.callHle(CC, 'ImageList_DrawEx', [r(4), r(8), r(12), r(16), r(20), r(24), r(28), r(40), r(44), r(48)])
	);
});

// dragging: one image list built from the dragged image, its hotspot and position.
// The image follows the drag in the guest's own painting; the state answers GetDragImage.
const drag = { himl: 0, hwnd: 0, x: 0, y: 0, hotX: 0, hotY: 0, shown: false };
def(CC, 'ImageList_BeginDrag', 4, (c) => {
	const l = ilGet(c, c.arg(0));
	const i = c.argI(1);
	if (!l || i < 0 || i >= l.images.length) return c.ret(0);
	if (drag.himl !== 0) ilHost(c).imageLists.delete(drag.himl);
	drag.himl = ilNew(c, { cx: l.cx, cy: l.cy, bkColor: CLR_NONE, icons: [l.icons[i]], images: [{ ...l.images[i] }] });
	Object.assign(drag, { hwnd: 0, x: 0, y: 0, hotX: c.argI(2), hotY: c.argI(3), shown: false });
	c.ret(1);
});
def(CC, 'ImageList_DragEnter', 3, (c) => {
	if (drag.himl === 0) return c.ret(0);
	Object.assign(drag, { hwnd: c.arg(0), x: c.argI(1), y: c.argI(2), shown: true });
	c.ret(1);
});
def(CC, 'ImageList_DragMove', 2, (c) => {
	if (drag.himl === 0) return c.ret(0);
	Object.assign(drag, { x: c.argI(0), y: c.argI(1) });
	c.ret(1);
});
def(CC, 'ImageList_DragLeave', 1, (c) => {
	drag.shown = false;
	c.ret(1);
});
def(CC, 'ImageList_DragShowNolock', 1, (c) => {
	if (drag.himl === 0) return c.ret(0);
	drag.shown = c.arg(0) !== 0;
	c.ret(1);
});
def(CC, 'ImageList_EndDrag', 0, (c) => {
	if (drag.himl !== 0) ilHost(c).imageLists.delete(drag.himl);
	Object.assign(drag, { himl: 0, hwnd: 0, shown: false });
	c.ret(1);
});
// the cursor image joins the drag image; the hotspot moves to the cursor's
def(CC, 'ImageList_SetDragCursorImage', 4, (c) => {
	const d = ilGet(c, drag.himl);
	const l = ilGet(c, c.arg(0));
	const i = c.argI(1);
	if (!d || !l || i < 0 || i >= l.images.length) return c.ret(0);
	d.images.length = 1;
	d.icons.length = 1;
	d.images.push({ ...l.images[i] });
	d.icons.push(l.icons[i]);
	drag.hotX = c.argI(2);
	drag.hotY = c.argI(3);
	c.ret(1);
});
def(CC, 'ImageList_GetDragImage', 2, (c) => {
	if (drag.himl === 0) return c.ret(0);
	if (c.arg(0) !== 0) {
		c.mem.writeU32(c.arg(0), drag.x >>> 0);
		c.mem.writeU32(c.arg(0) + 4, drag.y >>> 0);
	}
	if (c.arg(1) !== 0) {
		c.mem.writeU32(c.arg(1), drag.hotX >>> 0);
		c.mem.writeU32(c.arg(1) + 4, drag.hotY >>> 0);
	}
	c.ret(drag.himl);
});

// ImageList_Write / ImageList_Read stream form: ILHEAD {usMagic 'IL', usVersion 0x101,
// cCurImage, cMaxImage, cGrow, cx, cy, bkcolor, flags, ovls[4]}, then the images as a BMP
// file four cells wide, then a 1bpp mask BMP when flags has ILC_MASK
const ILC_MASK = 0x1;
const ILC_COLOR32 = 0x20;
const KEY_COLOR = 0x00ff_00ff;

const stmWrite = async (c: CoverageCall, stm: number, bytes: Uint8Array): Promise<boolean> => {
	const p = c.scratch(bytes.length + 4);
	c.mem.writeBytes(p, bytes);
	const n = p + bytes.length;
	const hr = await callComMethod(c, stm, 4, [p, bytes.length, n]);
	const ok = hr === S_OK && c.mem.readU32(n) === bytes.length;
	c.mem.heapFree(p);
	return ok;
};
const stmRead = async (c: CoverageCall, stm: number, len: number): Promise<Uint8Array | null> => {
	const p = c.scratch(len + 4);
	await callComMethod(c, stm, 3, [p, len, p + len]);
	const got = c.mem.readU32(p + len);
	const out = got === len ? c.mem.readBytes(p, len).slice() : null;
	c.mem.heapFree(p);
	return out;
};
// a BITMAPFILEHEADER + BITMAPINFOHEADER image; rows bottom-up as BMP stores them
const bmpFile = (w: number, h: number, bpp: number, rows: Uint8Array): Uint8Array => {
	const palette = bpp === 1 ? 8 : 0;
	const off = 14 + 40 + palette;
	const out = new Uint8Array(off + rows.length);
	const v = new DataView(out.buffer);
	v.setUint16(0, 0x4d42, true);
	v.setUint32(2, out.length, true);
	v.setUint32(10, off, true);
	v.setUint32(14, 40, true);
	v.setInt32(18, w, true);
	v.setInt32(22, h, true);
	v.setUint16(26, 1, true);
	v.setUint16(28, bpp, true);
	v.setUint32(34, rows.length, true);
	if (bpp === 1) v.setUint32(58, 0x00ff_ffff, true);
	out.set(rows, off);
	return out;
};

def(CC, 'ImageList_Write', 2, async (c) => {
	const l = ilGet(c, c.arg(0));
	const stm = c.arg(1);
	if (!l || stm === 0) return c.ret(0);
	const n = l.images.length;
	const rowsOfCells = Math.max(1, Math.ceil(n / 4));
	const w = l.cx * 4;
	const h = l.cy * rowsOfCells;
	const grid = await gdi(c, 'CreateBitmap', [w, h, 1, 32, 0]);
	const dc = await gdi(c, 'CreateCompatibleDC', [0]);
	const sdc = await gdi(c, 'CreateCompatibleDC', [0]);
	const old = await gdi(c, 'SelectObject', [dc, grid]);
	for (let i = 0; i < n; i++) {
		const e = l.images[i];
		const [tx, ty] = [(i % 4) * l.cx, Math.floor(i / 4) * l.cy];
		if (e.hBitmap !== 0) {
			const so = await gdi(c, 'SelectObject', [sdc, e.hBitmap]);
			await gdi(c, 'BitBlt', [dc, tx, ty, l.cx, l.cy, sdc, e.srcX, 0, 0xcc0020]);
			await gdi(c, 'SelectObject', [sdc, so]);
		} else if (e.hIcon !== 0) await user(c, 'DrawIconEx', [dc, tx, ty, e.hIcon, l.cx, l.cy, 0, 0, 3]);
	}
	await gdi(c, 'SelectObject', [dc, old]);
	const bmi = c.scratch(44);
	[40, w, h].forEach((x, k) => c.mem.writeU32(bmi + k * 4, x));
	c.mem.writeU16(bmi + 12, 1);
	c.mem.writeU16(bmi + 14, 32);
	const bits = c.scratch(w * h * 4);
	await gdi(c, 'GetDIBits', [dc, grid, 0, h, bits, bmi, 0]);
	const px = c.mem.readBytes(bits, w * h * 4).slice();
	for (const p of [bits, bmi]) c.mem.heapFree(p);
	await gdi(c, 'DeleteDC', [dc]);
	await gdi(c, 'DeleteDC', [sdc]);
	await gdi(c, 'DeleteObject', [grid]);
	// the mask marks each cell's transparent colour (bottom-up rows like the pixels)
	const masked = l.images.some((e) => e.maskColor !== CLR_NONE);
	const mstride = ((w + 31) >> 5) * 4;
	const mask = new Uint8Array(mstride * h);
	if (masked) {
		for (let i = 0; i < n; i++) {
			const mc = l.images[i].maskColor;
			if (mc === CLR_NONE) continue;
			const [tx, ty] = [(i % 4) * l.cx, Math.floor(i / 4) * l.cy];
			for (let y = ty; y < ty + l.cy; y++) {
				const row = h - 1 - y;
				for (let x = tx; x < tx + l.cx; x++) {
					const o = (row * w + x) * 4;
					if (px[o + 2] === (mc & 0xff) && px[o + 1] === ((mc >> 8) & 0xff) && px[o] === ((mc >> 16) & 0xff))
						mask[row * mstride + (x >> 3)] |= 0x80 >> (x & 7);
				}
			}
		}
	}
	const head = new Uint8Array(28);
	const v = new DataView(head.buffer);
	[0x4c49, 0x101, n, n, 4, l.cx, l.cy].forEach((x, k) => v.setUint16(k * 2, x, true));
	v.setUint32(14, l.bkColor, true);
	v.setUint16(18, ILC_COLOR32 | (masked ? ILC_MASK : 0), true);
	for (let k = 0; k < 4; k++) v.setInt16(20 + k * 2, l.overlays?.[k + 1] ?? -1, true);
	let ok = (await stmWrite(c, stm, head)) && (await stmWrite(c, stm, bmpFile(w, h, 32, px)));
	if (ok && masked) ok = await stmWrite(c, stm, bmpFile(w, h, 1, mask));
	c.ret(ok ? 1 : 0);
});

// a BMP from the stream decoded to top-down 0x00RRGGBB pixels
const readBmp = async (c: CoverageCall, stm: number): Promise<{ w: number; h: number; px: Uint32Array } | null> => {
	const fh = await stmRead(c, stm, 18);
	if (!fh || fh[0] !== 0x42 || fh[1] !== 0x4d) return null;
	const fv = new DataView(fh.buffer);
	const biSize = fv.getUint32(14, true);
	if (biSize < 40 || biSize > 124) return null;
	const ih = await stmRead(c, stm, biSize - 4);
	if (!ih) return null;
	const iv = new DataView(ih.buffer);
	const w = iv.getInt32(0, true);
	const hRaw = iv.getInt32(4, true);
	const bpp = iv.getUint16(10, true);
	const comp = iv.getUint32(12, true);
	const h = Math.abs(hRaw);
	if (w <= 0 || h === 0 || w * h > 1 << 24 || (comp !== 0 && comp !== 3) || ![1, 4, 8, 16, 24, 32].includes(bpp))
		return null;
	let colors = iv.getUint32(28, true);
	if (colors === 0 && bpp <= 8) colors = 1 << bpp;
	const extra = comp === 3 && biSize === 40 ? 12 : 0;
	const pal = await stmRead(c, stm, colors * 4 + extra);
	if (!pal) return null;
	const stride = ((w * bpp + 31) >> 5) * 4;
	const data = await stmRead(c, stm, stride * h);
	if (!data) return null;
	const px = new Uint32Array(w * h);
	const pv = new DataView(pal.buffer);
	const color = (i: number): number => (i < colors ? pv.getUint32(i * 4, true) & 0xff_ffff : 0);
	for (let y = 0; y < h; y++) {
		const src = (hRaw > 0 ? h - 1 - y : y) * stride;
		for (let x = 0; x < w; x++) {
			let v = 0;
			if (bpp === 32) v = data[src + x * 4] | (data[src + x * 4 + 1] << 8) | (data[src + x * 4 + 2] << 16);
			else if (bpp === 24) v = data[src + x * 3] | (data[src + x * 3 + 1] << 8) | (data[src + x * 3 + 2] << 16);
			else if (bpp === 16) {
				const s = data[src + x * 2] | (data[src + x * 2 + 1] << 8);
				v = ((s & 0x1f) << 3) | (((s >> 5) & 0x1f) << 11) | (((s >> 10) & 0x1f) << 19);
			} else if (bpp === 8) v = color(data[src + x]);
			else if (bpp === 4) v = color((data[src + (x >> 1)] >> (x & 1 ? 0 : 4)) & 15);
			else v = (data[src + (x >> 3)] >> (7 - (x & 7))) & 1 ? 1 : 0;
			// v is 0x00RRGGBB as BMP stores blue first
			px[y * w + x] = v >>> 0;
		}
	}
	return { w, h, px };
};

def(CC, 'ImageList_Read', 1, async (c) => {
	const stm = c.arg(0);
	if (stm === 0) return c.ret(0);
	const head = await stmRead(c, stm, 28);
	if (!head) return c.ret(0);
	const v = new DataView(head.buffer);
	const ver = v.getUint16(2, true);
	if (v.getUint16(0, true) !== 0x4c49 || (ver !== 0x101 && ver !== 0x600)) return c.ret(0);
	const n = v.getUint16(4, true);
	const cx = v.getUint16(10, true);
	const cy = v.getUint16(12, true);
	const flags = v.getUint16(18, true);
	if (cx === 0 || cy === 0) return c.ret(0);
	const img = await readBmp(c, stm);
	if (!img) return c.ret(0);
	const mask = flags & ILC_MASK ? await readBmp(c, stm) : null;
	if (flags & ILC_MASK && !mask) return c.ret(0);
	const cols = Math.max(1, Math.floor(img.w / cx));
	// one horizontal strip, bottom-up 32bpp rows for SetDIBits
	const sw = Math.max(1, n) * cx;
	const strip = new Uint8Array(sw * cy * 4);
	for (let i = 0; i < n; i++) {
		const [tx, ty] = [(i % cols) * cx, Math.floor(i / cols) * cy];
		for (let y = 0; y < cy; y++) {
			for (let x = 0; x < cx; x++) {
				const gx = tx + x;
				const gy = ty + y;
				let p = gx < img.w && gy < img.h ? img.px[gy * img.w + gx] : 0;
				if (mask && gx < mask.w && gy < mask.h && mask.px[gy * mask.w + gx] !== 0) p = 0xff00ff;
				const o = ((cy - 1 - y) * sw + i * cx + x) * 4;
				strip[o] = p & 0xff;
				strip[o + 1] = (p >> 8) & 0xff;
				strip[o + 2] = (p >> 16) & 0xff;
			}
		}
	}
	const bmp = await gdi(c, 'CreateBitmap', [sw, cy, 1, 32, 0]);
	const dc = await gdi(c, 'CreateCompatibleDC', [0]);
	const bmi = c.scratch(44);
	[40, sw, cy].forEach((x, k) => c.mem.writeU32(bmi + k * 4, x));
	c.mem.writeU16(bmi + 12, 1);
	c.mem.writeU16(bmi + 14, 32);
	const bits = c.scratch(strip.length);
	c.mem.writeBytes(bits, strip);
	await gdi(c, 'SetDIBits', [dc, bmp, 0, cy, bits, bmi, 0]);
	for (const p of [bits, bmi]) c.mem.heapFree(p);
	await gdi(c, 'DeleteDC', [dc]);
	const images: ImageEntry[] = Array.from({ length: n }, (_, i) => ({
		hBitmap: bmp,
		srcX: i * cx,
		maskColor: mask ? KEY_COLOR : CLR_NONE,
		hIcon: 0,
	}));
	const overlays = new Array(16).fill(-1);
	for (let k = 0; k < 4; k++) overlays[k + 1] = v.getInt16(20 + k * 2, true);
	c.ret(ilNew(c, { cx, cy, bkColor: v.getUint32(14, true), icons: new Array(n).fill(0), images, overlays, flags }));
});

// ---------------------------------------------------------------------------
// property sheet page handles: a copy of the PROPSHEETPAGE; with PSP_USECALLBACK (0x80)
// pfnCallback (+32) hears PSPCB_ADDREF 0 now and PSPCB_RELEASE 1 when the page goes

const pages = new Set<number>();
for (const fn of ['CreatePropertySheetPageA', 'CreatePropertySheetPageW'] as const) {
	def(CC, fn, 1, async (c) => {
		const src = c.arg(0);
		if (src === 0) return c.ret(0);
		const size = c.mem.readU32(src);
		if (size < 40 || size > 0x1000) return c.ret(0);
		const copy = c.mem.heapAlloc(size, true);
		if (copy === 0) return c.ret(0);
		c.mem.copyBlock(copy, src, size);
		pages.add(copy);
		if (c.mem.readU32(copy + 4) & 0x80 && c.mem.readU32(copy + 32) !== 0)
			await guestCall(c, c.mem.readU32(copy + 32), [0, 0, copy]);
		c.ret(copy);
	});
}
def(CC, 'DestroyPropertySheetPage', 1, async (c) => {
	const h = c.arg(0);
	if (!pages.delete(h)) return c.ret(0);
	if (c.mem.readU32(h + 4) & 0x80 && c.mem.readU32(h + 32) !== 0)
		await guestCall(c, c.mem.readU32(h + 32), [0, 1, h]);
	c.mem.heapFree(h);
	c.ret(1);
});
