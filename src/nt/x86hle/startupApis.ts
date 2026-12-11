// Win32 exports that stopped catalog apps on the way to their first window.
//
// Picked from the blocker tables of tooling/bench-hle-startup.mjs (2026-12-11
// catalog run): each function here either threw "Unimplemented" or fell to an
// unresolved-import stub on a path every launch of the listed app takes.
//
// - export aliases: user32 Get/SetWindowLongPtrA/W (exported by x86 user32 since
//   Windows 8; regedit and sndvol32 of 8.1, 10 and 11 import them), the x64
//   mangled operator new/delete of msvcrt (sndvol32 8.1 x64), and comctl32's
//   unnamed string ordinals 350-377 that Windows 95/98/Me Task Manager imports
//   (they are the shlwapi string functions under comctl32 ordinals)
// - msvcrt RTTI (__RTDynamicCast, __RTtypeid, __RTCastToVoid): MFC 4.2 of
//   Windows 7 and 10 dynamic_casts its CWnd objects during startup; without a
//   cast mspaint exits before showing a window
// - msvcrt locale accessors (__pctype_func, ___mb_cur_max_func and friends) that
//   the Windows 7 calculator CRT start-up calls
// - shlwapi StrCmpNA, StrCSpn(I)A/W, StrRStrIA/W, the remaining members of the
//   comctl32 string ordinal range without a handler

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';

export interface ExportAlias {
	dll: string;
	fn: string;
}

// keyed by function name first so the per-call lookup in the dispatcher is one
// Map probe that almost always misses
const ALIASES = new Map<string, Map<string, ExportAlias>>();

function alias(dll: string, fn: string, toDll: string, toFn: string): void {
	let byDll = ALIASES.get(fn);
	if (!byDll) ALIASES.set(fn, (byDll = new Map()));
	byDll.set(dll, { dll: toDll, fn: toFn });
}

alias('user32.dll', 'GetWindowLongPtrA', 'user32.dll', 'GetWindowLongA');
alias('user32.dll', 'GetWindowLongPtrW', 'user32.dll', 'GetWindowLongW');
alias('user32.dll', 'SetWindowLongPtrA', 'user32.dll', 'SetWindowLongA');
alias('user32.dll', 'SetWindowLongPtrW', 'user32.dll', 'SetWindowLongW');
alias('user32.dll', 'GetClassLongPtrA', 'user32.dll', 'GetClassLongA');
alias('user32.dll', 'GetClassLongPtrW', 'user32.dll', 'GetClassLongW');
alias('user32.dll', 'SetClassLongPtrA', 'user32.dll', 'SetClassLongA');
alias('user32.dll', 'SetClassLongPtrW', 'user32.dll', 'SetClassLongW');
for (const crt of ['msvcrt.dll', 'msvcp60.dll']) {
	alias(crt, '??2@YAPEAX_K@Z', 'msvcrt.dll', '??2@YAPAXI@Z');
	alias(crt, '??_U@YAPEAX_K@Z', 'msvcrt.dll', '??_U@YAPAXI@Z');
	alias(crt, '??3@YAXPEAX@Z', 'msvcrt.dll', '??3@YAXPAX@Z');
	alias(crt, '??_V@YAXPEAX@Z', 'msvcrt.dll', '??_V@YAXPAX@Z');
}

// comctl32.spec (Wine): unnamed ordinals 350-377 are shlwapi string helpers
const COMCTL32_STRING_ORDINALS: Readonly<Record<number, string>> = {
	350: 'StrChrA',
	351: 'StrRChrA',
	352: 'StrCmpNA',
	353: 'StrCmpNIA',
	354: 'StrStrA',
	355: 'StrStrIA',
	356: 'StrCSpnA',
	357: 'StrToIntA',
	358: 'StrChrW',
	359: 'StrRChrW',
	360: 'StrCmpNW',
	361: 'StrCmpNIW',
	362: 'StrStrW',
	363: 'StrStrIW',
	364: 'StrCSpnW',
	365: 'StrToIntW',
	366: 'StrChrIA',
	367: 'StrChrIW',
	368: 'StrRChrIA',
	369: 'StrRChrIW',
	372: 'StrRStrIA',
	373: 'StrRStrIW',
	374: 'StrCSpnIA',
	375: 'StrCSpnIW',
};
for (const [ord, name] of Object.entries(COMCTL32_STRING_ORDINALS)) {
	alias('comctl32.dll', `Ordinal#${ord}`, 'shlwapi.dll', name);
}

// Returns the export a call should be dispatched as, or null to keep it.
export function resolveHleExportAlias(dll: string, fn: string): ExportAlias | null {
	const byDll = ALIASES.get(fn);
	if (byDll === undefined) return null;
	return byDll.get(dll) ?? null;
}

export interface StartupApiHost {
	mem: GuestMemory;
	readArg: (cpu: X86Cpu, index: number) => number;
	returnStdcall: (cpu: X86Cpu, value: number, argCount: number) => void;
	returnCdecl: (cpu: X86Cpu, value: number) => void;
	// address of an msvcrt data export (_pctype, __mb_cur_max), or null
	crtDataExport: (name: string) => number | null;
	ansiCodePage: () => number;
}

// x86 MSVC RTTI layouts (rttidata.h)
const COL_OFFSET = 4;
const COL_TYPE = 12;
const COL_HIERARCHY = 16;
const CHD_NUM_BASES = 8;
const CHD_BASE_ARRAY = 12;
const BCD_TYPE = 0;
const BCD_MDISP = 8;
const BCD_PDISP = 12;
const BCD_VDISP = 16;
const TYPE_NAME = 8;

export class StartupApiPack {
	private readonly host: StartupApiHost;
	private lcHandleAddr = 0;

	constructor(host: StartupApiHost) {
		this.host = host;
	}

	dispatch(cpu: X86Cpu, dll: string, fn: string): boolean {
		if (dll === 'msvcrt.dll' || dll.startsWith('msvcr')) return this.dispatchCrt(cpu, fn);
		if (dll === 'shlwapi.dll') return this.dispatchShlwapi(cpu, fn);
		return false;
	}

	// ------------------------------------------------------------------ msvcrt

	private dispatchCrt(cpu: X86Cpu, fn: string): boolean {
		const { readArg, returnCdecl, mem } = this.host;
		switch (fn) {
			case '__RTDynamicCast': {
				// (void *inptr, LONG VfDelta, PVOID SrcType, PVOID TargetType, BOOL isReference)
				const inptr = readArg(cpu, 0) >>> 0;
				const vfDelta = readArg(cpu, 1) | 0;
				const target = readArg(cpu, 3) >>> 0;
				returnCdecl(cpu, this.dynamicCast(inptr, vfDelta, target));
				return true;
			}
			case '__RTtypeid': {
				const inptr = readArg(cpu, 0) >>> 0;
				const col = this.objectLocator(inptr);
				returnCdecl(cpu, col !== 0 ? mem.readU32(col + COL_TYPE) >>> 0 : 0);
				return true;
			}
			case '__RTCastToVoid': {
				const inptr = readArg(cpu, 0) >>> 0;
				const col = this.objectLocator(inptr);
				returnCdecl(cpu, col !== 0 ? (inptr - (mem.readU32(col + COL_OFFSET) | 0)) >>> 0 : 0);
				return true;
			}
			case '__pctype_func':
			case '__pwctype_func': {
				// both return the 16-bit class table the _pctype data export points at
				const ptrAddr = this.host.crtDataExport('_pctype');
				returnCdecl(cpu, ptrAddr ? mem.readU32(ptrAddr) >>> 0 : 0);
				return true;
			}
			case '___mb_cur_max_func':
			case '___mb_cur_max_l_func': {
				const addr = this.host.crtDataExport('__mb_cur_max');
				returnCdecl(cpu, addr ? mem.readU32(addr) | 0 : 1);
				return true;
			}
			case '___lc_codepage_func':
			case '___lc_collate_cp_func':
				returnCdecl(cpu, this.host.ansiCodePage());
				return true;
			case '___lc_handle_func': {
				// LCID per LC_* category (6 entries), all "C" locale
				if (this.lcHandleAddr === 0) this.lcHandleAddr = mem.heapAlloc(6 * 4, true);
				returnCdecl(cpu, this.lcHandleAddr);
				return true;
			}
			default:
				return false;
		}
	}

	private safeU32(addr: number): number | null {
		const a = addr >>> 0;
		if (a < 0x1000 || a + 4 > this.host.mem.byteLength) return null;
		return this.host.mem.readU32(a) >>> 0;
	}

	// RTTICompleteObjectLocator of a polymorphic object, read from vftable[-1]
	private objectLocator(obj: number): number {
		const vft = this.safeU32(obj);
		if (vft === null) return 0;
		const col = this.safeU32((vft - 4) >>> 0);
		if (col === null || this.safeU32(col + COL_HIERARCHY) === null) return 0;
		return col;
	}

	private typeName(typeDescriptor: number): string | null {
		const t = typeDescriptor >>> 0;
		if (t < 0x1000 || t + TYPE_NAME >= this.host.mem.byteLength) return null;
		return this.host.mem.readCString(t + TYPE_NAME, 512);
	}

	// Wine msvcrt cxx.c __RTDynamicCast: find the target type among the complete
	// object's base classes and apply that base's this-pointer displacement
	private dynamicCast(inptr: number, vfDelta: number, targetType: number): number {
		if (inptr === 0) return 0;
		const mem = this.host.mem;
		const obj = (inptr + vfDelta) >>> 0;
		const col = this.objectLocator(obj);
		if (col === 0) return 0;
		const hierarchy = mem.readU32(col + COL_HIERARCHY) >>> 0;
		const numBases = mem.readU32(hierarchy + CHD_NUM_BASES) >>> 0;
		const baseArray = mem.readU32(hierarchy + CHD_BASE_ARRAY) >>> 0;
		if (numBases === 0 || numBases > 4096 || baseArray === 0) return 0;
		const wantedName = this.typeName(targetType);
		const complete = (obj - (mem.readU32(col + COL_OFFSET) | 0)) >>> 0;
		for (let i = 0; i < numBases; i++) {
			const bcd = this.safeU32(baseArray + i * 4);
			if (bcd === null || bcd === 0) continue;
			const type = mem.readU32(bcd + BCD_TYPE) >>> 0;
			// type_info objects are per module, so compare decorated names as well
			if (type !== targetType && (wantedName === null || this.typeName(type) !== wantedName)) continue;
			let ptr = complete;
			const pdisp = mem.readI32(bcd + BCD_PDISP);
			if (pdisp >= 0) {
				const vbtable = this.safeU32(ptr + pdisp);
				if (vbtable === null) return 0;
				ptr = (ptr + pdisp + mem.readI32(vbtable + mem.readI32(bcd + BCD_VDISP))) >>> 0;
			}
			return (ptr + mem.readI32(bcd + BCD_MDISP)) >>> 0;
		}
		return 0;
	}

	// ----------------------------------------------------------------- shlwapi

	private readStr(addr: number, wide: boolean, max = 0x10000): string {
		if (addr === 0) return '';
		return wide ? this.host.mem.readWString(addr, max) : this.host.mem.readCString(addr, max);
	}

	private dispatchShlwapi(cpu: X86Cpu, fn: string): boolean {
		const { readArg, returnStdcall } = this.host;
		switch (fn) {
			case 'StrCmpNA':
			case 'StrCmpNW':
			case 'StrCmpNIA':
			case 'StrCmpNIW': {
				const wide = fn.endsWith('W');
				const icase = fn.includes('NI');
				const n = readArg(cpu, 2) | 0;
				let a = this.readStr(readArg(cpu, 0), wide).slice(0, Math.max(0, n));
				let b = this.readStr(readArg(cpu, 1), wide).slice(0, Math.max(0, n));
				if (icase) {
					a = a.toLowerCase();
					b = b.toLowerCase();
				}
				returnStdcall(cpu, a === b ? 0 : a < b ? -1 >>> 0 : 1, 3);
				return true;
			}
			case 'StrCSpnA':
			case 'StrCSpnW':
			case 'StrCSpnIA':
			case 'StrCSpnIW': {
				const wide = fn.endsWith('W');
				const icase = fn.includes('CSpnI');
				let s = this.readStr(readArg(cpu, 0), wide);
				let set = this.readStr(readArg(cpu, 1), wide);
				if (icase) {
					s = s.toLowerCase();
					set = set.toLowerCase();
				}
				let i = 0;
				while (i < s.length && !set.includes(s[i])) i++;
				returnStdcall(cpu, i, 2);
				return true;
			}
			case 'StrRStrIA':
			case 'StrRStrIW': {
				// (LPCSTR lpSource, LPCSTR lpLast, LPCSTR lpSrch): last match starting before lpLast
				const wide = fn.endsWith('W');
				const unit = wide ? 2 : 1;
				const src = readArg(cpu, 0) >>> 0;
				const last = readArg(cpu, 1) >>> 0;
				const text = this.readStr(src, wide).toLowerCase();
				const needle = this.readStr(readArg(cpu, 2), wide).toLowerCase();
				const limit = last !== 0 && last >= src ? Math.floor((last - src) / unit) : text.length;
				if (src === 0 || needle.length === 0) {
					returnStdcall(cpu, 0, 3);
					return true;
				}
				const idx = text.lastIndexOf(needle, Math.max(0, limit - 1));
				returnStdcall(cpu, idx >= 0 && idx < limit ? (src + idx * unit) >>> 0 : 0, 3);
				return true;
			}
			default:
				return false;
		}
	}
}
