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

// the 16-bit window and class word accessors read the same fields as the long ones (the
// caller keeps AX); NT 3.1 sndrec32 and sndvol32 use GWW_HINSTANCE, the Windows 7
// calculator and explorer GCW_ATOM. NT 3.x user32 also exported TranslateAccelerator
// without a suffix and Win16 ports (Atomic FTP, Atomic Web, fasm) still import it.
alias('user32.dll', 'GetWindowWord', 'user32.dll', 'GetWindowLongA');
alias('user32.dll', 'SetWindowWord', 'user32.dll', 'SetWindowLongA');
alias('user32.dll', 'GetClassWord', 'user32.dll', 'GetClassLongA');
alias('user32.dll', 'SetClassWord', 'user32.dll', 'SetClassLongA');
alias('user32.dll', 'TranslateAccelerator', 'user32.dll', 'TranslateAcceleratorA');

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
	isX64: (cpu: X86Cpu) => boolean;
	setLastError: (code: number) => void;
	// OpenThread: the current thread's tid, and the handle of another thread by tid (0 if none)
	currentTid: () => number;
	threadHandleForTid: (tid: number) => number;
	screenSize: () => { width: number; height: number };
}

// VkKeyScan for the US layout: character code to (shift state << 8) | virtual key
const VK_SCAN_US = (() => {
	const m = new Map<number, number>();
	for (let c = 0; c < 26; c++) {
		m.set(0x61 + c, 0x41 + c);
		m.set(0x41 + c, 0x100 | (0x41 + c));
		m.set(1 + c, 0x200 | (0x41 + c));
	}
	for (let d = 0; d < 10; d++) m.set(0x30 + d, 0x30 + d);
	const shiftedDigits = ')!@#$%^&*(';
	for (let d = 0; d < 10; d++) m.set(shiftedDigits.charCodeAt(d), 0x100 | (0x30 + d));
	const oem: Array<[string, string, number]> = [
		[';', ':', 0xba],
		['=', '+', 0xbb],
		[',', '<', 0xbc],
		['-', '_', 0xbd],
		['.', '>', 0xbe],
		['/', '?', 0xbf],
		['`', '~', 0xc0],
		['[', '{', 0xdb],
		['\\', '|', 0xdc],
		[']', '}', 0xdd],
		["'", '"', 0xde],
	];
	for (const [plain, shifted, vk] of oem) {
		m.set(plain.charCodeAt(0), vk);
		m.set(shifted.charCodeAt(0), 0x100 | vk);
	}
	m.set(0x20, 0x20);
	m.set(0x08, 0x08);
	m.set(0x09, 0x09);
	m.set(0x0d, 0x0d);
	m.set(0x0a, 0x20d);
	m.set(0x1b, 0x1b);
	m.set(0x1c, 0x2dc);
	m.set(0x1d, 0x2dd);
	return m;
})();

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
		if (dll === 'shlwapi.dll') return this.dispatchShlwapi(cpu, fn) || this.dispatchShlwapiPathA(cpu, fn);
		if (dll === 'kernel32.dll' || dll === 'kernelbase.dll' || dll.startsWith('api-ms-win-core-')) return this.dispatchKernel32(cpu, fn);
		if (dll === 'user32.dll') return this.dispatchUser32(cpu, fn);
		if (dll === 'gdi32.dll') return this.dispatchGdi32(cpu, fn);
		if (dll === 'advapi32.dll' || dll.startsWith('api-ms-win-security-')) return this.dispatchAdvapi32(cpu, fn);
		if (dll === 'ntdll.dll') return this.dispatchNtdll(cpu, fn);
		if (dll === 'ole32.dll' || dll === 'combase.dll') return this.dispatchOle32(cpu, fn);
		return false;
	}

	// ---------------------------------------------------------------- kernel32

	private dispatchKernel32(cpu: X86Cpu, fn: string): boolean {
		const { readArg, returnStdcall, mem } = this.host;
		switch (fn) {
			case 'OpenThread': {
				// (dwDesiredAccess, bInheritHandle, dwThreadId); cmd.exe of Windows 7 opens its own thread
				const tid = readArg(cpu, 2) >>> 0;
				const handle = tid === this.host.currentTid() ? 0xffff_fffe : this.host.threadHandleForTid(tid);
				if (handle === 0) this.host.setLastError(87); // ERROR_INVALID_PARAMETER
				returnStdcall(cpu, handle, 3);
				return true;
			}
			case 'VerSetConditionMask': {
				// (ULONGLONG ConditionMask, DWORD TypeMask, BYTE Condition): three condition bits per
				// VER_* type bit, the 64-bit result in EDX:EAX
				if (this.host.isX64(cpu)) return false;
				let lo = readArg(cpu, 0) >>> 0;
				let hi = readArg(cpu, 1) >>> 0;
				const typeMask = readArg(cpu, 2) >>> 0;
				const condition = readArg(cpu, 3) & 7;
				if (condition !== 0) {
					for (let bit = 0; bit < 8; bit++) {
						if ((typeMask & (1 << bit)) === 0) continue;
						const shift = bit * 3;
						if (shift < 32) lo = (lo | (condition << shift)) >>> 0;
						if (shift + 3 > 32) hi = (hi | (condition >>> (32 - shift))) >>> 0;
					}
				}
				cpu.regs[2] = hi;
				returnStdcall(cpu, lo, 4);
				return true;
			}
			case 'GetThreadUILanguage':
				returnStdcall(cpu, 0x0409, 0);
				return true;
			case 'LocalCompact':
			case 'GlobalCompact':
				// the largest free block; every caller only checks it against what it wants to allocate
				returnStdcall(cpu, 0x0010_0000, 1);
				return true;
			case 'SetFileApisToOEM':
			case 'SetFileApisToANSI':
				returnStdcall(cpu, 0, 0);
				return true;
			case 'FindStringOrdinal': {
				// (dwFindStringOrdinalFlags, lpStringSource, cchSource, lpStringValue, cchValue, bIgnoreCase)
				const flags = readArg(cpu, 0) >>> 0;
				const src = this.readCounted(readArg(cpu, 1), readArg(cpu, 2) | 0);
				const val = this.readCounted(readArg(cpu, 3), readArg(cpu, 4) | 0);
				const icase = readArg(cpu, 5) !== 0;
				const a = icase ? src.toUpperCase() : src;
				const b = icase ? val.toUpperCase() : val;
				let idx = -1;
				let err = 0; // a miss reports ERROR_SUCCESS
				if (flags === 0x0010_0000) idx = a.indexOf(b); // FIND_FROMSTART
				else if (flags === 0x0040_0000) idx = a.lastIndexOf(b); // FIND_FROMEND
				else if (flags === 0x0020_0000) idx = a.startsWith(b) ? 0 : -1; // FIND_STARTSWITH
				else if (flags === 0x0080_0000) idx = a.endsWith(b) ? a.length - b.length : -1; // FIND_ENDSWITH
				else err = 1004; // ERROR_INVALID_FLAGS
				if (idx < 0) this.host.setLastError(err);
				returnStdcall(cpu, idx >>> 0, 6);
				return true;
			}
			// the SRW lock exports reached through kernelbase or an api-ms-win-core-synch set skip the
			// kernel32 fast path; cooperative threads never contend, as on that path
			case 'AcquireSRWLockExclusive':
			case 'AcquireSRWLockShared':
			case 'ReleaseSRWLockExclusive':
			case 'ReleaseSRWLockShared':
			case 'InitializeSRWLock':
				returnStdcall(cpu, 0, 1);
				return true;
			case 'TryAcquireSRWLockExclusive':
			case 'TryAcquireSRWLockShared':
				returnStdcall(cpu, 1, 1);
				return true;
			case 'GetBinaryTypeA':
			case 'GetBinaryTypeW': {
				// (lpApplicationName, lpBinaryType): an .exe or .com name is a 32-bit image here
				const name = this.readStr(readArg(cpu, 0), fn.endsWith('W')).toLowerCase();
				const out = readArg(cpu, 1);
				const isCom = name.endsWith('.com');
				const ok = isCom || name.endsWith('.exe');
				if (ok && out !== 0) mem.writeU32(out, isCom ? 1 : 0); // SCS_DOS_BINARY : SCS_32BIT_BINARY
				if (!ok) this.host.setLastError(193); // ERROR_BAD_EXE_FORMAT
				returnStdcall(cpu, ok ? 1 : 0, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private readCounted(ptr: number, cch: number): string {
		if (ptr === 0) return '';
		const mem = this.host.mem;
		return cch < 0 ? mem.readWString(ptr, 0x10000) : mem.readWString(ptr, cch);
	}

	// ------------------------------------------------------------------ user32

	private dispatchUser32(cpu: X86Cpu, fn: string): boolean {
		const { readArg, returnStdcall, mem } = this.host;
		switch (fn) {
			// no message is ever sent across threads here, so the window procedure is never inside
			// an inter-thread SendMessage (MFC 4.x mspaint asks while it processes WM_ACTIVATEAPP)
			case 'InSendMessage':
				returnStdcall(cpu, 0, 0);
				return true;
			case 'InSendMessageEx':
				returnStdcall(cpu, 0, 1); // ISMEX_NOSEND
				return true;
			case 'GetKeyboardLayoutList': {
				// (nBuff, lpList): one layout, US English
				const n = readArg(cpu, 0) | 0;
				const list = readArg(cpu, 1);
				if (n > 0 && list !== 0) mem.writeU32(list, 0x0409_0409);
				returnStdcall(cpu, 1, 2);
				return true;
			}
			case 'RegisterTasklist':
				returnStdcall(cpu, 1, 1);
				return true;
			case 'SetThreadDpiAwarenessContext':
			case 'GetThreadDpiAwarenessContext':
				// DPI_AWARENESS_CONTEXT_UNAWARE: the HLE desktop never scales
				returnStdcall(cpu, 0xffff_ffff, fn.startsWith('Set') ? 1 : 0);
				return true;
			case 'VkKeyScanA':
			case 'VkKeyScanW':
			case 'VkKeyScanExA':
			case 'VkKeyScanExW': {
				const ch = readArg(cpu, 0) & (fn.includes('W') ? 0xffff : 0xff);
				returnStdcall(cpu, VK_SCAN_US.get(ch) ?? 0xffff_ffff, fn.includes('Ex') ? 2 : 1);
				return true;
			}
			case 'CalculatePopupWindowPosition': {
				// (anchorPoint, windowSize, flags, excludeRect, popupWindowPosition): TPM_* alignment
				// around the anchor, pulled back inside the screen
				const pt = readArg(cpu, 0);
				const sz = readArg(cpu, 1);
				const flags = readArg(cpu, 2) >>> 0;
				const out = readArg(cpu, 4);
				if (pt === 0 || sz === 0 || out === 0) {
					returnStdcall(cpu, 0, 5);
					return true;
				}
				const w = mem.readI32(sz);
				const h = mem.readI32(sz + 4);
				let x = mem.readI32(pt);
				let y = mem.readI32(pt + 4);
				if (flags & 0x8) x -= w; // TPM_RIGHTALIGN
				else if (flags & 0x4) x -= w >> 1; // TPM_CENTERALIGN
				if (flags & 0x20) y -= h; // TPM_BOTTOMALIGN
				else if (flags & 0x10) y -= h >> 1; // TPM_VCENTERALIGN
				const { width, height } = this.host.screenSize();
				x = Math.max(0, Math.min(x, width - w));
				y = Math.max(0, Math.min(y, height - h));
				mem.writeU32(out, x >>> 0);
				mem.writeU32(out + 4, y >>> 0);
				mem.writeU32(out + 8, (x + w) >>> 0);
				mem.writeU32(out + 12, (y + h) >>> 0);
				returnStdcall(cpu, 1, 5);
				return true;
			}
			case 'UpdateLayeredWindowIndirect':
				returnStdcall(cpu, 1, 2);
				return true;
			default:
				return false;
		}
	}

	// ------------------------------------------------------------------- gdi32

	private dispatchGdi32(cpu: X86Cpu, fn: string): boolean {
		const { readArg, returnStdcall } = this.host;
		switch (fn) {
			// every HLE DC is 32 bits per pixel, so each colour is its own nearest match
			case 'GetNearestColor':
				returnStdcall(cpu, readArg(cpu, 1) & 0x00ff_ffff, 2);
				return true;
			case 'GetFontLanguageInfo':
				// no GCP_DBCS, GCP_REORDER or other complex script needs for the Latin era fonts
				returnStdcall(cpu, 0, 1);
				return true;
			default:
				return false;
		}
	}

	// ---------------------------------------------------------------- advapi32

	private dispatchAdvapi32(cpu: X86Cpu, fn: string): boolean {
		const { readArg, returnStdcall, mem } = this.host;
		switch (fn) {
			// SID layout: Revision, SubAuthorityCount, IdentifierAuthority[6], SubAuthority[]
			case 'GetSidSubAuthorityCount': {
				const sid = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, sid !== 0 ? sid + 1 : 0, 1);
				return true;
			}
			case 'GetSidSubAuthority': {
				const sid = readArg(cpu, 0) >>> 0;
				const n = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, sid !== 0 ? (sid + 8 + n * 4) >>> 0 : 0, 2);
				return true;
			}
			case 'GetSidIdentifierAuthority': {
				const sid = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, sid !== 0 ? sid + 2 : 0, 1);
				return true;
			}
			case 'GetSidLengthRequired':
				returnStdcall(cpu, 8 + (readArg(cpu, 0) & 0xff) * 4, 1);
				return true;
			case 'IsValidSid': {
				const sid = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, sid !== 0 && mem.readU8(sid) === 1 && mem.readU8(sid + 1) <= 15 ? 1 : 0, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// ------------------------------------------------------------------- ntdll

	private dispatchNtdll(cpu: X86Cpu, fn: string): boolean {
		const { readArg, returnStdcall, mem } = this.host;
		switch (fn) {
			case 'NtOpenThreadToken':
			case 'ZwOpenThreadToken':
			case 'NtOpenThreadTokenEx':
			case 'ZwOpenThreadTokenEx': {
				// no thread impersonates, which is what STATUS_NO_TOKEN says; callers then open the
				// process token instead
				const argc = fn.endsWith('Ex') ? 5 : 4;
				const out = readArg(cpu, argc - 1);
				if (out !== 0) mem.writeU32(out, 0);
				returnStdcall(cpu, 0xc000_007c, argc);
				return true;
			}
			case 'NtQueryLicenseValue':
			case 'ZwQueryLicenseValue': {
				// (Name, Type, Data, DataSize, ResultDataSize): no licensing policy values exist
				const resultSize = readArg(cpu, 4);
				if (resultSize !== 0) mem.writeU32(resultSize, 0);
				returnStdcall(cpu, 0xc000_0034, 5); // STATUS_OBJECT_NAME_NOT_FOUND
				return true;
			}
			default:
				return false;
		}
	}

	// ------------------------------------------------------------------- ole32

	private dispatchOle32(cpu: X86Cpu, fn: string): boolean {
		const { returnStdcall } = this.host;
		switch (fn) {
			// classes registered with CoRegisterClassObject are served at once, so there is nothing
			// suspended to resume (Windows 8.1 and 10 explorer call it after their registrations)
			case 'CoResumeClassObjects':
			case 'CoSuspendClassObjects':
				returnStdcall(cpu, 0, 0);
				return true;
			default:
				return false;
		}
	}

	// shlwapi ANSI path helpers whose W forms live in explorerDlls.ts
	private dispatchShlwapiPathA(cpu: X86Cpu, fn: string): boolean {
		const { readArg, returnStdcall, mem } = this.host;
		switch (fn) {
			case 'PathGetArgsA': {
				// first space outside quotes; a pointer to the terminating NUL when there are no args
				const p = readArg(cpu, 0) >>> 0;
				if (p === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const s = mem.readCString(p, 0x8000);
				const i = this.argsStart(s);
				returnStdcall(cpu, (p + i) >>> 0, 1);
				return true;
			}
			case 'PathRemoveArgsA': {
				const p = readArg(cpu, 0) >>> 0;
				if (p !== 0) {
					const s = mem.readCString(p, 0x8000);
					let i = this.argsStart(s);
					// the space before the arguments goes too
					if (i < s.length && i > 0 && s[i - 1] === ' ') i--;
					mem.writeU8(p + i, 0);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'PathRemoveBlanksA': {
				const p = readArg(cpu, 0) >>> 0;
				if (p !== 0) {
					const s = mem.readCString(p, 0x8000).replace(/^ +| +$/g, '');
					mem.writeCString(p, s, s.length + 1);
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// index of the first character after the first unquoted space (the end when none)
	private argsStart(s: string): number {
		let quoted = false;
		for (let i = 0; i < s.length; i++) {
			if (s[i] === '"') quoted = !quoted;
			else if (s[i] === ' ' && !quoted) return i + 1;
		}
		return s.length;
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
