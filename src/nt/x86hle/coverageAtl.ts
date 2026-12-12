// atl.dll (ATL 3.0 "ATL Module for Windows"): the module, class object and
// QueryInterface helpers that system components built against the shared ATL DLL
// import by ordinal. Windows 7 timedate.cpl, which explorer.exe activates for the
// tray clock, calls AtlModuleInit and AtlModuleGetClassObject from DllMain and
// DllGetClassObject. Without them the catalog stub guessed two arguments for the
// three of AtlModuleInit, unbalanced the stack and the clock activation faulted.
//
// Structure layouts (x86):
//   _ATL_MODULE: cbSize 0, m_hInst 4, m_hInstResource 8, m_hInstTypeLib 12,
//     m_pObjMap 16, m_nLockCnt 20, m_hHeap 24, three CRITICAL_SECTIONs at 28, 52
//     and 76 (m_csStaticDataInit, m_csWindowCreate, m_csObjMap), then for the 3.0
//     size (132): dwAtlBuildVer 100, m_pCreateWndList 104, m_bDestroyHeap 108,
//     pguidVer 112, m_dwHeaps 116, m_phHeaps 120, m_nHeap 124, m_pTermFuncs 128.
//     A 2.1 module stops at 100.
//   _ATL_OBJMAP_ENTRY: pclsid 0, pfnUpdateRegistry 4, pfnGetClassObject 8,
//     pfnCreateInstance 12, pCF 16, dwRegister 20, pfnGetObjectDescription 24,
//     then for 3.0 modules pfnGetCategoryMap 28 and pfnObjectMain 32 (36 bytes; a
//     2.1 module's entries are 28).
//   _ATL_INTMAP_ENTRY: piid 0, dw 4, pFunc 8; pFunc 1 is _ATL_SIMPLEMAPENTRY.
//   _AtlCreateWndData: m_pThis 0, m_dwThreadID 4, m_pNext 8.
//   _ATL_WNDCLASSINFOW: WNDCLASSEXW m_wc 0 (48 bytes; lpfnWndProc 8,
//     hInstance 20, hCursor 28, lpszClassName 40), m_lpszOrigName 48,
//     pWndProc 52, m_lpszCursorID 56, m_bSystemCursor 60, m_atom 64,
//     m_szAutoName 66.

import { type CoverageCall, def, defConst } from './apiCoverageCore';

const ATL = 'atl.dll';
const S_OK = 0;
const S_FALSE = 1;
const E_POINTER = 0x8000_4003;
const E_INVALIDARG = 0x8007_0057;
const E_NOTIMPL = 0x8000_4001;
const E_NOINTERFACE = 0x8000_4002;
const CLASS_E_CLASSNOTAVAILABLE = 0x8004_0111;
const TYPE_E_CANTLOADLIBRARY = 0x8002_9c4a;
const CS_GLOBALCLASS = 0x4000;

const MODULE_V21_SIZE = 100;
const MODULE_V30_SIZE = 132;

// export names by ordinal; system DLLs import atl.dll by ordinal
const ORDINALS: Record<number, string> = {
	1: 'DllCanUnloadNow',
	2: 'DllGetClassObject',
	3: 'DllRegisterServer',
	4: 'DllUnregisterServer',
	10: 'AtlAdvise',
	11: 'AtlUnadvise',
	12: 'AtlFreeMarshalStream',
	13: 'AtlMarshalPtrInProc',
	14: 'AtlUnmarshalPtr',
	15: 'AtlModuleGetClassObject',
	16: 'AtlModuleInit',
	17: 'AtlModuleRegisterClassObjects',
	18: 'AtlModuleRegisterServer',
	19: 'AtlModuleRegisterTypeLib',
	20: 'AtlModuleRevokeClassObjects',
	21: 'AtlModuleTerm',
	22: 'AtlModuleUnregisterServer',
	23: 'AtlModuleUpdateRegistryFromResourceD',
	24: 'AtlWaitWithMessageLoop',
	25: 'AtlSetErrorInfo',
	26: 'AtlCreateTargetDC',
	27: 'AtlHiMetricToPixel',
	28: 'AtlPixelToHiMetric',
	29: 'AtlDevModeW2A',
	30: 'AtlComPtrAssign',
	31: 'AtlComQIPtrAssign',
	32: 'AtlInternalQueryInterface',
	34: 'AtlGetVersion',
	35: 'AtlAxDialogBoxW',
	36: 'AtlAxDialogBoxA',
	37: 'AtlAxCreateDialogW',
	38: 'AtlAxCreateDialogA',
	39: 'AtlAxCreateControl',
	40: 'AtlAxCreateControlEx',
	41: 'AtlAxAttachControl',
	42: 'AtlAxWinInit',
	43: 'AtlModuleAddCreateWndData',
	44: 'AtlModuleExtractCreateWndData',
	45: 'AtlModuleRegisterWndClassInfoW',
	46: 'AtlModuleRegisterWndClassInfoA',
	47: 'AtlAxGetControl',
	48: 'AtlAxGetHost',
	49: 'AtlRegisterClassCategoriesHelper',
	50: 'AtlIPersistStreamInit_Load',
	51: 'AtlIPersistStreamInit_Save',
	52: 'AtlIPersistPropertyBag_Load',
	53: 'AtlIPersistPropertyBag_Save',
	54: 'AtlGetObjectSourceInterface',
	55: 'AtlModuleUnRegisterTypeLib',
	56: 'AtlModuleLoadTypeLib',
	57: 'AtlModuleUnregisterServerEx',
	58: 'AtlModuleAddTermFunc',
};

// the export by name and by ordinal
const names = (name: string): string[] => {
	const ord = Object.entries(ORDINALS).find(([, n]) => n === name)?.[0];
	return ord ? [name, `Ordinal#${ord}`] : [name];
};

const guidAt = (c: CoverageCall, p: number): string =>
	p === 0 ? '' : [0, 4, 8, 12].map((o) => c.mem.readU32(p + o).toString(16).padStart(8, '0')).join('');

const IID_IUNKNOWN = '00000000000000000000c00000000046';

// IUnknown methods of a guest COM object
const vcall = async (c: CoverageCall, obj: number, slot: number, args: number[]): Promise<number> => {
	const vt = c.mem.readU32(obj) >>> 0;
	const fn = vt === 0 ? 0 : c.mem.readU32(vt + slot * 4) >>> 0;
	if (fn === 0) return E_NOINTERFACE;
	return (await c.callGuest(fn, [obj, ...args])) >>> 0;
};
const addRef = (c: CoverageCall, obj: number): Promise<number> => vcall(c, obj, 1, []);
const release = (c: CoverageCall, obj: number): Promise<number> => vcall(c, obj, 2, []);

const entrySize = (c: CoverageCall, pM: number): number => (c.mem.readU32(pM) === MODULE_V21_SIZE ? 28 : 36);

// object map entries up to the NULL pclsid terminator
function* objMap(c: CoverageCall, pM: number): Generator<number> {
	const map = c.mem.readU32(pM + 16) >>> 0;
	if (map === 0) return;
	const size = entrySize(c, pM);
	for (let e = map, i = 0; i < 4096 && c.mem.readU32(e) !== 0; e += size, i++) yield e;
}

def(ATL, names('AtlModuleInit'), 3, async (c) => {
	const pM = c.arg(0);
	const map = c.arg(1);
	const hInst = c.arg(2);
	if (pM === 0) return c.ret(E_INVALIDARG);
	const cb = c.mem.readU32(pM);
	if (cb !== MODULE_V21_SIZE && cb !== MODULE_V30_SIZE) return c.ret(E_INVALIDARG);
	c.mem.writeU32(pM + 16, map);
	for (const off of [4, 8, 12]) c.mem.writeU32(pM + off, hInst);
	c.mem.writeU32(pM + 20, 0);
	c.mem.writeU32(pM + 24, 0);
	for (const off of [28, 52, 76]) await c.callHle('kernel32.dll', 'InitializeCriticalSection', [pM + off]);
	if (cb === MODULE_V30_SIZE) {
		c.mem.writeU32(pM + 104, 0);
		c.mem.writeU8(pM + 108, 1);
		for (const off of [116, 120, 124, 128]) c.mem.writeU32(pM + off, 0);
		for (const e of objMap(c, pM)) {
			const objectMain = c.mem.readU32(e + 32) >>> 0;
			if (objectMain !== 0) await c.callGuest(objectMain, [1]);
		}
	}
	c.ret(S_OK);
});

def(ATL, names('AtlModuleTerm'), 1, async (c) => {
	const pM = c.arg(0);
	if (pM === 0) return c.ret(E_INVALIDARG);
	const v30 = c.mem.readU32(pM) === MODULE_V30_SIZE;
	for (const e of objMap(c, pM)) {
		const cf = c.mem.readU32(e + 16) >>> 0;
		if (cf !== 0) {
			c.mem.writeU32(e + 16, 0);
			await release(c, cf);
		}
		const objectMain = v30 ? c.mem.readU32(e + 32) >>> 0 : 0;
		if (objectMain !== 0) await c.callGuest(objectMain, [0]);
	}
	c.ret(S_OK);
});

// the class factory of the map entry for rclsid, created on first use and kept in pCF
def(ATL, names('AtlModuleGetClassObject'), 4, async (c) => {
	const [pM, rclsid, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	if (pM === 0) return c.ret(E_INVALIDARG);
	const want = guidAt(c, rclsid);
	let hr = S_OK;
	for (const e of objMap(c, pM)) {
		const getClassObject = c.mem.readU32(e + 8) >>> 0;
		if (getClassObject === 0 || guidAt(c, c.mem.readU32(e) >>> 0) !== want) continue;
		if (c.mem.readU32(e + 16) === 0) {
			// IID_IUnknown for the cached factory, as the real helper asks for it
			const iid = c.scratch(16);
			try {
				c.mem.writeU32(iid, 0);
				c.mem.writeU32(iid + 4, 0);
				c.mem.writeU32(iid + 8, 0xc0);
				c.mem.writeU32(iid + 12, 0x4600_0000);
				hr = (await c.callGuest(getClassObject, [c.mem.readU32(e + 12) >>> 0, iid, e + 16])) >>> 0;
			} finally {
				c.mem.heapFree(iid);
			}
		}
		const cf = c.mem.readU32(e + 16) >>> 0;
		if (cf !== 0) hr = await vcall(c, cf, 0, [riid, ppv]);
		break;
	}
	if (c.mem.readU32(ppv) === 0 && hr === S_OK) hr = CLASS_E_CLASSNOTAVAILABLE;
	c.ret(hr);
});

def(ATL, names('AtlInternalQueryInterface'), 4, async (c) => {
	const [pThis, entries, iid, ppv] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (ppv === 0) return c.ret(E_POINTER);
	c.mem.writeU32(ppv, 0);
	if (pThis === 0 || entries === 0) return c.ret(E_INVALIDARG);
	const want = guidAt(c, iid);
	if (want === IID_IUNKNOWN) {
		const unk = (pThis + c.mem.readU32(entries + 4)) >>> 0;
		await addRef(c, unk);
		c.mem.writeU32(ppv, unk);
		return c.ret(S_OK);
	}
	for (let e = entries, i = 0; i < 1024; e += 12, i++) {
		const fn = c.mem.readU32(e + 8) >>> 0;
		if (fn === 0) break;
		const piid = c.mem.readU32(e) >>> 0;
		const blind = piid === 0;
		if (!blind && guidAt(c, piid) !== want) continue;
		const dw = c.mem.readU32(e + 4) >>> 0;
		if (fn === 1) {
			const unk = (pThis + dw) >>> 0;
			await addRef(c, unk);
			c.mem.writeU32(ppv, unk);
			return c.ret(S_OK);
		}
		const hr = (await c.callGuest(fn, [pThis, iid, ppv, dw])) >>> 0;
		if (hr === S_OK || (!blind && (hr & 0x8000_0000) !== 0)) return c.ret(hr);
	}
	c.ret(E_NOINTERFACE);
});

def(ATL, names('AtlComPtrAssign'), 2, async (c) => {
	const pp = c.arg(0);
	const lp = c.arg(1);
	if (pp === 0) return c.ret(0);
	if (lp !== 0) await addRef(c, lp);
	const old = c.mem.readU32(pp) >>> 0;
	if (old !== 0) await release(c, old);
	c.mem.writeU32(pp, lp);
	c.ret(lp);
});

def(ATL, names('AtlComQIPtrAssign'), 3, async (c) => {
	const [pp, lp, riid] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pp === 0) return c.ret(0);
	const old = c.mem.readU32(pp) >>> 0;
	c.mem.writeU32(pp, 0);
	if (lp !== 0) await vcall(c, lp, 0, [riid, pp]);
	if (old !== 0) await release(c, old);
	c.ret(c.mem.readU32(pp) >>> 0);
});

// CWindowImpl hands its this pointer to the window procedure through this list
def(ATL, names('AtlModuleAddCreateWndData'), 3, async (c) => {
	const [pM, data, obj] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pM === 0 || data === 0) return c.ret(0);
	const tid = await c.callHle('kernel32.dll', 'GetCurrentThreadId', []);
	c.mem.writeU32(data, obj);
	c.mem.writeU32(data + 4, tid);
	c.mem.writeU32(data + 8, c.mem.readU32(pM + 104));
	c.mem.writeU32(pM + 104, data);
	c.ret(0);
});

def(ATL, names('AtlModuleExtractCreateWndData'), 1, async (c) => {
	const pM = c.arg(0);
	if (pM === 0) return c.ret(0);
	const tid = await c.callHle('kernel32.dll', 'GetCurrentThreadId', []);
	let link = pM + 104;
	for (let i = 0; i < 1024; i++) {
		const entry = c.mem.readU32(link) >>> 0;
		if (entry === 0) break;
		if (c.mem.readU32(entry + 4) >>> 0 === tid) {
			c.mem.writeU32(link, c.mem.readU32(entry + 8));
			return c.ret(c.mem.readU32(entry) >>> 0);
		}
		link = entry + 8;
	}
	c.ret(0);
});

// registers the window class described by an _ATL_WNDCLASSINFO once and caches its atom
def(ATL, names('AtlModuleRegisterWndClassInfoW').concat(names('AtlModuleRegisterWndClassInfoA')), 3, async (c) => {
	const [pM, p, pProc] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pM === 0 || p === 0) return c.ret(0);
	const wide = c.fn.endsWith('W') || c.fn === 'Ordinal#45';
	const suffix = wide ? 'W' : 'A';
	let atom = c.mem.readU16(p + 64);
	if (atom === 0) {
		const origName = c.mem.readU32(p + 48) >>> 0;
		const hInst = c.mem.readU32(pM + 4) >>> 0;
		if (origName !== 0) {
			// superclass: the original class with this class's name and procedure; the
			// original procedure goes back to the caller through pProc
			const wc = c.scratch(48);
			try {
				c.mem.writeU32(wc, 48);
				const ok =
					(await c.callHle('user32.dll', `GetClassInfoEx${suffix}`, [0, origName, wc])) ||
					(await c.callHle('user32.dll', `GetClassInfoEx${suffix}`, [hInst, origName, wc]));
				if (!ok) return c.ret(0);
				const className = c.mem.readU32(p + 40) >>> 0;
				const proc = c.mem.readU32(p + 8) >>> 0;
				c.mem.writeBytes(p, c.mem.readBytes(wc, 48));
				c.mem.writeU32(p + 52, c.mem.readU32(wc + 8));
				c.mem.writeU32(p + 40, className);
				c.mem.writeU32(p + 8, proc);
			} finally {
				c.mem.heapFree(wc);
			}
		}
		c.mem.writeU32(p + 20, hInst);
		c.mem.writeU32(p + 4, c.mem.readU32(p + 4) & ~CS_GLOBALCLASS);
		if (c.mem.readU32(p + 40) === 0) {
			const name = `ATL:${(p >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
			if (wide) c.mem.writeWString(p + 66, name, name.length + 1);
			else c.mem.writeCString(p + 66, name, name.length + 1);
			c.mem.writeU32(p + 40, p + 66);
		}
		const cursorId = c.mem.readU32(p + 56) >>> 0;
		if (cursorId !== 0) {
			const sys = c.mem.readU32(p + 60) !== 0;
			c.mem.writeU32(p + 28, await c.callHle('user32.dll', `LoadCursor${suffix}`, [sys ? 0 : c.mem.readU32(pM + 8) >>> 0, cursorId]));
		}
		atom = (await c.callHle('user32.dll', `RegisterClassEx${suffix}`, [p])) & 0xffff;
		if (atom === 0) {
			// already registered by an earlier load of this module
			const wc = c.scratch(48);
			try {
				c.mem.writeU32(wc, 48);
				atom = (await c.callHle('user32.dll', `GetClassInfoEx${suffix}`, [hInst, c.mem.readU32(p + 40) >>> 0, wc])) & 0xffff;
			} finally {
				c.mem.heapFree(wc);
			}
		}
		c.mem.writeU16(p + 64, atom);
	}
	if (pProc !== 0 && c.mem.readU32(p + 48) !== 0) c.mem.writeU32(pProc, c.mem.readU32(p + 52));
	c.ret(atom);
});

defConst(ATL, names('DllCanUnloadNow'), 0, S_FALSE);
// the by-name export already has a handler with this answer; only the ordinal import needs one here
def(ATL, 'Ordinal#2', 3, (c) => {
	if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0);
	c.ret(CLASS_E_CLASSNOTAVAILABLE);
});
defConst(ATL, names('DllRegisterServer'), 0, S_OK);
defConst(ATL, names('DllUnregisterServer'), 0, S_OK);
defConst(ATL, names('AtlGetVersion'), 1, 0x0300);
defConst(ATL, names('AtlWaitWithMessageLoop'), 1, 1);
defConst(ATL, names('AtlModuleAddTermFunc'), 3, S_OK);
defConst(ATL, names('AtlModuleRegisterClassObjects'), 3, S_OK);
defConst(ATL, names('AtlModuleRevokeClassObjects'), 1, S_OK);
defConst(ATL, names('AtlModuleRegisterServer'), 3, S_OK);
defConst(ATL, names('AtlModuleUnregisterServer'), 2, S_OK);
defConst(ATL, names('AtlModuleUnregisterServerEx'), 3, S_OK);
defConst(ATL, names('AtlModuleRegisterTypeLib'), 2, S_OK);
defConst(ATL, names('AtlModuleUnRegisterTypeLib'), 2, S_OK);
defConst(ATL, names('AtlModuleUpdateRegistryFromResourceD'), 5, S_OK);
defConst(ATL, names('AtlRegisterClassCategoriesHelper'), 3, S_OK);
defConst(ATL, names('AtlModuleLoadTypeLib'), 4, TYPE_E_CANTLOADLIBRARY);
defConst(ATL, names('AtlSetErrorInfo'), 7, S_OK);
defConst(ATL, names('AtlAxWinInit'), 0, 1);
for (const [name, argc] of [
	['AtlAdvise', 4],
	['AtlUnadvise', 3],
	['AtlFreeMarshalStream', 1],
	['AtlMarshalPtrInProc', 3],
	['AtlUnmarshalPtr', 3],
	['AtlCreateTargetDC', 2],
	['AtlHiMetricToPixel', 2],
	['AtlPixelToHiMetric', 2],
	['AtlDevModeW2A', 2],
	['AtlAxDialogBoxW', 5],
	['AtlAxDialogBoxA', 5],
	['AtlAxCreateDialogW', 5],
	['AtlAxCreateDialogA', 5],
	['AtlAxCreateControl', 4],
	['AtlAxCreateControlEx', 7],
	['AtlAxAttachControl', 3],
	['AtlAxGetControl', 2],
	['AtlAxGetHost', 2],
	['AtlIPersistStreamInit_Load', 4],
	['AtlIPersistStreamInit_Save', 5],
	['AtlIPersistPropertyBag_Load', 5],
	['AtlIPersistPropertyBag_Save', 6],
	['AtlGetObjectSourceInterface', 5],
] as const) {
	defConst(ATL, names(name), argc, E_NOTIMPL);
}
