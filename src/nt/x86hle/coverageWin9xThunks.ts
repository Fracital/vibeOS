// kernel32 exports that only Windows 95, 98 and ME binaries import: the flat
// thunk helpers that convert between 0:32 linear pointers and 16:16 segmented
// pointers, the thunk entry points of the 32 to 16 bit layer, and the unnamed
// ordinals (GetProcessDword, the 16-bit module calls, PK16FNF).
//
// There is no 16-bit side behind the Win32 HLE: ThunkConnect32 fails, so a thunk
// that still reaches QT_Thunk gets the result a missing 16-bit target gives
// (DX:AX = 0). The selector table is real, though: MapLS hands out LDT style
// selectors with a base and a 64 KiB limit, and MapSL resolves them again, so
// code that converts pointers back and forth (shell32, shdocvw, the IE setup
// DLLs) round trips its data.

import { CoverageCall, def, defForward } from './apiCoverageCore';
import { PEB_ADDR, TEB_ADDR } from './memory';

const K32 = 'kernel32.dll';
const ERROR_FILE_NOT_FOUND = 2;
const ERROR_INVALID_PARAMETER = 87;

// ---------------------------------------------------------------------------
// selector table

interface Selector {
	base: number;
	refs: number;
}

// LDT selectors with TI=1 and RPL=3; the first free one on Windows 9x user
// heaps sits well above the system selectors, which keeps 16-bit code that
// tests for "small" selectors happy
const FIRST_SELECTOR = 0x0127;
const selectors = new Map<number, Selector>();
const selectorByBase = new Map<number, number>();
let nextSelector = FIRST_SELECTOR;

export function mapLS(linear: number): number {
	const p = linear >>> 0;
	if (p === 0) return 0;
	const known = selectorByBase.get(p);
	if (known !== undefined) {
		const s = selectors.get(known);
		if (s) {
			s.refs++;
			return (known << 16) >>> 0;
		}
	}
	let sel = nextSelector;
	for (let tries = 0; selectors.has(sel) && tries < 0x2000; tries++) {
		sel = sel + 8 > 0xfff7 ? FIRST_SELECTOR : sel + 8;
	}
	if (selectors.has(sel)) return 0;
	nextSelector = sel + 8 > 0xfff7 ? FIRST_SELECTOR : sel + 8;
	selectors.set(sel, { base: p, refs: 1 });
	selectorByBase.set(p, sel);
	return (sel << 16) >>> 0;
}

export function unMapLS(segptr: number): void {
	const sel = (segptr >>> 16) & 0xffff;
	const s = selectors.get(sel);
	if (!s) return;
	if (--s.refs > 0) return;
	selectors.delete(sel);
	if (selectorByBase.get(s.base) === sel) selectorByBase.delete(s.base);
}

// a segmented pointer whose selector this table never handed out is returned
// as is: Windows 9x callers pass small integers and NULL through MapSL too
export function mapSL(segptr: number): number {
	const v = segptr >>> 0;
	const s = selectors.get(v >>> 16);
	if (!s) return v;
	return (s.base + (v & 0xffff)) >>> 0;
}

def(K32, 'MapLS', 1, (c) => c.ret(mapLS(c.arg(0))));
def(K32, 'UnMapLS', 1, (c) => {
	unMapLS(c.arg(0));
	c.ret(c.cpu.eax);
});
def(K32, ['MapSL', 'MapSLFix'], 1, (c) => c.ret(mapSL(c.arg(0))));
// the fixes MapSLFix takes are released here; the selectors stay valid until UnMapLS
def(K32, 'UnMapSLFixArray', 2, (c) => c.ret(c.cpu.eax));

// SMapLS_IP_EBP_n: register helpers the thunk compiler calls with no stack
// arguments. They map the linear pointer at [EBP+n] in place and leave the new
// segmented pointer in EDX (0 when the value was too small to be a pointer).
for (const n of [8, 12, 16, 20, 24, 28, 32, 36, 40]) {
	def(K32, `SMapLS_IP_EBP_${n}`, 0, (c) => {
		const slot = (c.cpu.ebp + n) >>> 0;
		const v = c.mem.readU32(slot);
		const seg = v < 0x1_0000 ? v : mapLS(v);
		c.cpu.edx = v < 0x1_0000 ? 0 : seg;
		c.mem.writeU32(slot, seg);
		c.ret(c.cpu.eax);
	});
	def(K32, `SUnMapLS_IP_EBP_${n}`, 0, (c) => {
		const slot = (c.cpu.ebp + n) >>> 0;
		const v = c.mem.readU32(slot);
		if (v !== 0) {
			unMapLS(v);
			c.mem.writeU32(slot, 0);
		}
		c.ret(c.cpu.eax);
	});
}

// MapHInstLS: EAX holds a 32-bit HINSTANCE and comes back as a 16-bit module
// handle. Each module gets one stable handle; 0 means the current task.
const hinst16 = new Map<number, number>();
let nextHinst16 = 0x1007;
def(K32, 'MapHInstLS', 0, (c) => {
	const h = c.cpu.eax >>> 0;
	if (h !== 0 && h >>> 16 === 0) return c.ret(h);
	let v = hinst16.get(h);
	if (v === undefined) {
		v = nextHinst16;
		nextHinst16 += 0x10;
		hinst16.set(h, v);
	}
	c.ret(v);
});

// ---------------------------------------------------------------------------
// 32 to 16 bit thunk entry points

// EDX holds the 16:16 target and the caller pushed the 16-bit arguments; with no
// 16-bit side connected the target returns 0 and the stub's own epilog (LEAVE,
// RET n) drops the arguments, so ESP is left untouched here
const noTarget = (c: CoverageCall): void => {
	c.cpu.edx = 0;
	c.ret(0);
};
def(K32, 'QT_Thunk', 0, noTarget);
def(K32, 'Ordinal#90', 0, noTarget); // QT_ThunkPrime
def(K32, 'Ordinal#89', 0, noTarget); // FT_PrologPrime

// 16 to 32 bit thunks release and retake the Win16 lock around the 32-bit
// target; nothing holds that lock here, and every register is preserved
def(K32, ['K32Thk1632Prolog', 'K32Thk1632Epilog'], 0, (c) => c.ret(c.cpu.eax));

// ThunkInitLSF(lpThunk, thunkName, version, dll16, dll32): the 16-bit DLL it
// connects to cannot be loaded
def(K32, 'Ordinal#41', 5, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// 16-bit module calls (ordinals 35 to 37): there is no 16-bit loader in a Win32
// process here, so LoadLibrary16 fails the way it does for a missing file
def(K32, 'Ordinal#35', 1, (c) => c.ret(ERROR_FILE_NOT_FOUND));
def(K32, 'Ordinal#36', 1, (c) => c.ret(0));
def(K32, 'Ordinal#37', 2, (c) => c.ret(0));

// ---------------------------------------------------------------------------
// GetProcessDword (ordinal 18; comctl32 389 SHGetProcessDword is the same call)

const GPD_APP_COMPAT_FLAGS = -56;
const GPD_LOAD_DONE_EVENT = -52;
const GPD_HINSTANCE16 = -48;
const GPD_WINDOWS_VERSION = -44;
const GPD_THDB = -40;
const GPD_PDB = -36;
const GPD_STARTF_SHELLDATA = -32;
const GPD_STARTF_HOTKEY = -28;
const GPD_STARTF_SHOWWINDOW = -24;
const GPD_STARTF_SIZE = -20;
const GPD_STARTF_POSITION = -16;
const GPD_STARTF_FLAGS = -12;
const GPD_PARENT = -8;
const GPD_FLAGS = -4;
const GPD_USERDATA = 0;
let processUserData = 0;

// STARTUPINFOA of the current process: dwX@0x18 dwY@0x1c dwXSize@0x20
// dwYSize@0x24 dwFlags@0x2c wShowWindow@0x30 hStdInput@0x38 hStdOutput@0x3c
const startupField = async (c: CoverageCall, off: number, size = 4): Promise<number> => {
	const si = c.scratch(0x44);
	c.mem.writeU32(si, 0x44);
	await c.callHle(K32, 'GetStartupInfoA', [si]);
	const v = size === 2 ? c.mem.readU16(si + off) : c.mem.readU32(si + off);
	c.mem.heapFree(si);
	return v;
};

def(K32, 'Ordinal#18', 2, async (c) => {
	const pid = c.arg(0);
	const index = c.argI(1);
	if (pid !== 0 && pid !== (await c.callHle(K32, 'GetCurrentProcessId', []))) {
		return c.fail(ERROR_INVALID_PARAMETER);
	}
	switch (index) {
		case GPD_APP_COMPAT_FLAGS:
		case GPD_LOAD_DONE_EVENT:
		case GPD_HINSTANCE16:
		case GPD_PARENT:
		case GPD_FLAGS:
			return c.ret(0);
		case GPD_WINDOWS_VERSION:
			// the expected Windows version of the main executable (0x0400 for Win32)
			return c.ret(0x0400);
		case GPD_THDB:
			return c.ret(TEB_ADDR - 0x10);
		case GPD_PDB:
			return c.ret(PEB_ADDR);
		case GPD_STARTF_SHELLDATA:
			return c.ret(await startupField(c, 0x3c));
		case GPD_STARTF_HOTKEY:
			return c.ret(await startupField(c, 0x38));
		case GPD_STARTF_SHOWWINDOW:
			return c.ret(await startupField(c, 0x30, 2));
		case GPD_STARTF_SIZE: {
			const x = await startupField(c, 0x20);
			const y = await startupField(c, 0x24);
			return c.ret(((x & 0xffff) | ((y & 0xffff) << 16)) >>> 0);
		}
		case GPD_STARTF_POSITION: {
			const x = await startupField(c, 0x18);
			const y = await startupField(c, 0x1c);
			return c.ret(((x & 0xffff) | ((y & 0xffff) << 16)) >>> 0);
		}
		case GPD_STARTF_FLAGS:
			return c.ret(await startupField(c, 0x2c));
		case GPD_USERDATA:
			return c.ret(processUserData);
		default:
			return c.fail(ERROR_INVALID_PARAMETER);
	}
});
defForward('comctl32.dll', 'Ordinal#389', K32, 'Ordinal#18');

// SetProcessDword is not imported by anything in the catalog, but GPD_USERDATA
// has to be settable for GetProcessDword to mean anything
export function setProcessUserData(v: number): void {
	processUserData = v >>> 0;
}

// PK16FNF (ordinal 91): rewrites a file name in place into the 8.3 form a
// 16-bit DLL can open
def(K32, 'Ordinal#91', 1, async (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(0);
	const buf = c.scratch(260);
	const n = await c.callHle(K32, 'GetShortPathNameA', [p, buf, 260]);
	if (n > 0 && n < 260) c.putStr(p, c.mem.readCString(buf, 260), 260, false);
	c.mem.heapFree(buf);
	c.ret(c.cpu.eax);
});

// _KERNEL32_100(hThread, exitCode, reserved): Windows 95 thread teardown hook
def(K32, 'Ordinal#100', 3, (c) => c.ret(1));

// OpenVxDHandle turns an event into a ring 0 handle for a VxD; the event handle
// itself is what the VxD side gets here, and no VxD exists to reject it
def(K32, 'OpenVxDHandle', 1, (c) => c.ret(c.arg(0)));

// ---------------------------------------------------------------------------
// NT kernel32 exports that live in another DLL

def(K32, 'NlsResetProcessLocale', 0, (c) => c.ret(1));

// RegLoadMUIStringW(hKey, pszValue, pszOutBuf, cbOutBuf, pcbData, Flags, pszDirectory):
// a REG_SZ / REG_EXPAND_SZ value, where "@file,-id" names a string resource
const ERROR_MORE_DATA = 234;
const ERROR_BAD_ARGUMENTS = 160;
const ERROR_RESOURCE_NAME_NOT_FOUND = 1814;
const REG_SZ = 1;
const REG_EXPAND_SZ = 2;
def(K32, 'RegLoadMUIStringW', 7, async (c) => {
	const [hKey, pszValue, out, cbOut, pcb, flags, pszDir] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (hKey === 0 || (flags & ~1) !== 0 || (out === 0 && cbOut !== 0) || (cbOut & 1) !== 0) {
		return c.ret(ERROR_INVALID_PARAMETER);
	}
	const pType = c.scratch(8);
	const pSize = pType + 4;
	let r = await c.callHle('advapi32.dll', 'RegQueryValueExW', [hKey, pszValue, 0, pType, 0, pSize]);
	if (r !== 0) {
		c.mem.heapFree(pType);
		return c.ret(r);
	}
	const type = c.mem.readU32(pType);
	const size = c.mem.readU32(pSize);
	if (type !== REG_SZ && type !== REG_EXPAND_SZ) {
		c.mem.heapFree(pType);
		return c.ret(ERROR_INVALID_PARAMETER);
	}
	const raw = c.scratch(size + 2);
	r = await c.callHle('advapi32.dll', 'RegQueryValueExW', [hKey, pszValue, 0, pType, raw, pSize]);
	let text = r === 0 ? c.mem.readWString(raw, (size >> 1) + 1) : '';
	c.mem.heapFree(raw);
	c.mem.heapFree(pType);
	if (r !== 0) return c.ret(r);
	if (type === REG_EXPAND_SZ) {
		const exp = c.scratch(0x1000);
		const src = c.allocStr(text, true);
		const n = await c.callHle(K32, 'ExpandEnvironmentStringsW', [src, exp, 0x800]);
		if (n > 0 && n <= 0x800) text = c.mem.readWString(exp, 0x800);
		c.mem.heapFree(src);
		c.mem.heapFree(exp);
	}
	if (text.startsWith('@')) {
		const m = /^@(.*),\s*-?(\d+)(?:;.*)?$/.exec(text);
		if (!m) return c.ret(ERROR_BAD_ARGUMENTS);
		let file = m[1];
		if (pszDir !== 0 && !/^[a-zA-Z]:\\|^\\\\/.test(file)) file = `${c.str(pszDir, true).replace(/\\$/, '')}\\${file}`;
		const pFile = c.allocStr(file, true);
		const hMod = await c.callHle(K32, 'LoadLibraryExW', [pFile, 0, 2]); // LOAD_LIBRARY_AS_DATAFILE
		c.mem.heapFree(pFile);
		if (hMod === 0) return c.ret(ERROR_FILE_NOT_FOUND);
		const buf = c.scratch(0x1000);
		const n = await c.callHle('user32.dll', 'LoadStringW', [hMod, Number(m[2]), buf, 0x800]);
		text = n > 0 ? c.mem.readWString(buf, n + 1).slice(0, n) : '';
		c.mem.heapFree(buf);
		await c.callHle(K32, 'FreeLibrary', [hMod]);
		if (n === 0) return c.ret(ERROR_RESOURCE_NAME_NOT_FOUND);
	}
	const need = (text.length + 1) * 2;
	if (pcb !== 0) c.mem.writeU32(pcb, need);
	if (out === 0 || cbOut < need) {
		if (out !== 0 && cbOut >= 2 && (flags & 1) !== 0) {
			// REG_MUI_STRING_TRUNCATE
			c.putStr(out, text, cbOut >> 1, true);
			return c.ret(0);
		}
		return c.ret(ERROR_MORE_DATA);
	}
	c.putStr(out, text, cbOut >> 1, true);
	c.ret(0);
});
