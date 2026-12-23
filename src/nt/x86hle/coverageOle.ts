// oleaut32.dll BSTR/VARIANT/SAFEARRAY core operations and ole32.dll
// CLSIDFromString, PropVariantClear, and ReleaseStgMedium coverage.

import { CoverageCall, callComMethod, def, writeGuid } from './apiCoverageCore';
import { clearPv } from './coveragePropsys';

const OA = 'oleaut32.dll';
const O32 = 'ole32.dll';
const K32 = 'kernel32.dll';
const GDI = 'gdi32.dll';

const S_OK = 0;
const E_INVALIDARG = 0x8007_0057;
const CO_E_CLASSSTRING = 0x8004_01f3;
const DISP_E_ARRAYISLOCKED = 0x8002_000d;

const VT_BSTR = 8;
const VT_DISPATCH = 9;
const VT_UNKNOWN = 13;
const VT_ARRAY = 0x2000;
const VT_BYREF = 0x4000;

const FADF_AUTO = 0x0001;
const FADF_STATIC = 0x0002;
const FADF_EMBEDDED = 0x0004;
const FADF_BSTR = 0x0100;
const FADF_UNKNOWN = 0x0200;
const FADF_DISPATCH = 0x0400;
const FADF_VARIANT = 0x0800;
const MAX_SAFEARRAY_DIMS = 64;
const MAX_SAFEARRAY_ELEMENTS = 1_048_576;
const MAX_VARIANT_DEPTH = 16;

const TYMED_NULL = 0;
const TYMED_HGLOBAL = 1;
const TYMED_FILE = 2;
const TYMED_ISTREAM = 4;
const TYMED_ISTORAGE = 8;
const TYMED_GDI = 16;
const TYMED_MFPICT = 32;
const TYMED_ENHMF = 64;

// BSTR layout: [u32 byteLength][UTF-16LE code units][u16 NUL], pointer returned
// is base + 4 so SysStringLen / SysFreeString read the byte count at bstr - 4.
function allocBstr(c: CoverageCall, text: string): number {
	const byteLen = text.length * 2;
	const base = c.mem.heapAlloc(4 + byteLen + 2, true);
	if (base === 0) return 0;
	c.mem.writeU32(base, byteLen);
	const bstr = (base + 4) >>> 0;
	if (text.length > 0) c.mem.writeWString(bstr, text, text.length + 1);
	return bstr;
}

function freeBstr(c: CoverageCall, bstr: number): void {
	if (bstr > 4) c.mem.heapFree((bstr - 4) >>> 0);
}

def(OA, 'SysAllocString', 1, (c) => {
	const psz = c.arg(0);
	if (psz === 0) return c.ret(0);
	c.ret(allocBstr(c, c.mem.readWString(psz)));
});

def(OA, 'SysFreeString', 1, (c) => {
	freeBstr(c, c.arg(0));
	c.ret(0);
});

def(OA, 'VariantInit', 1, (c) => {
	const pvarg = c.arg(0);
	if (pvarg !== 0) c.mem.zero(pvarg, 16);
	c.ret(0);
});

async function clearVariant(c: CoverageCall, pvarg: number, depth = 0): Promise<number> {
	if (pvarg === 0) return E_INVALIDARG;
	if (depth >= MAX_VARIANT_DEPTH) return S_OK;
	const vt = c.mem.readU16(pvarg);
	if ((vt & VT_BYREF) === 0) {
		if ((vt & VT_ARRAY) !== 0) {
			const psa = c.mem.readU32((pvarg + 8) >>> 0);
			if (psa !== 0) {
				const hr = await destroySafeArray(c, psa, depth + 1);
				if (hr !== S_OK) return hr;
			}
		} else if (vt === VT_BSTR) {
			freeBstr(c, c.mem.readU32((pvarg + 8) >>> 0));
		} else if (vt === VT_UNKNOWN || vt === VT_DISPATCH) {
			const punk = c.mem.readU32((pvarg + 8) >>> 0);
			if (punk !== 0) await callComMethod(c, punk, 2, []);
		}
	}
	c.mem.zero(pvarg, 16);
	return S_OK;
}

def(OA, 'VariantClear', 1, async (c) => {
	c.ret(await clearVariant(c, c.arg(0)));
});

async function destroySafeArray(c: CoverageCall, psa: number, depth = 0): Promise<number> {
	if (psa === 0) return S_OK;
	if (depth >= MAX_VARIANT_DEPTH) return S_OK;
	const cLocks = c.mem.readU32((psa + 8) >>> 0);
	if (cLocks !== 0) return DISP_E_ARRAYISLOCKED;
	const cDims = c.mem.readU16(psa);
	const fFeatures = c.mem.readU16((psa + 2) >>> 0);
	const cbElements = c.mem.readU32((psa + 4) >>> 0);
	const pvData = c.mem.readU32((psa + 12) >>> 0);

	if (pvData !== 0) {
		const dims = Math.min(cDims, MAX_SAFEARRAY_DIMS);
		let total = dims > 0 ? 1 : 0;
		for (let i = 0; i < dims; i++) {
			const dimLen = c.mem.readU32((psa + 16 + i * 8) >>> 0);
			if (dimLen === 0) {
				total = 0;
				break;
			}
			total = Math.min(MAX_SAFEARRAY_ELEMENTS, total * dimLen);
		}
		if (total > 0 && cbElements > 0) {
			if (fFeatures & FADF_BSTR) {
				for (let i = 0; i < total; i++) freeBstr(c, c.mem.readU32((pvData + i * 4) >>> 0));
			} else if (fFeatures & (FADF_UNKNOWN | FADF_DISPATCH)) {
				for (let i = 0; i < total; i++) {
					const punk = c.mem.readU32((pvData + i * 4) >>> 0);
					if (punk !== 0) await callComMethod(c, punk, 2, []);
				}
			} else if (fFeatures & FADF_VARIANT) {
				for (let i = 0; i < total; i++) await clearVariant(c, (pvData + i * 16) >>> 0, depth + 1);
			}
		}
		if ((fFeatures & (FADF_AUTO | FADF_STATIC | FADF_EMBEDDED)) === 0) {
			c.mem.heapFree(pvData);
		}
		c.mem.writeU32((psa + 12) >>> 0, 0);
	}
	if ((fFeatures & (FADF_AUTO | FADF_STATIC | FADF_EMBEDDED)) === 0) {
		c.mem.heapFree(psa);
	}
	return S_OK;
}

def(OA, 'SafeArrayDestroy', 1, async (c) => {
	c.ret(await destroySafeArray(c, c.arg(0)));
});

// CLSIDFromString(LPCOLESTR lpsz, LPCLSID pclsid): accepts braced GUID strings
// or falls back to HKCR\<ProgID>\CLSID lookup; a NULL string yields GUID_NULL.
def(O32, 'CLSIDFromString', 2, (c) => {
	const [lpsz, pclsid] = [c.arg(0), c.arg(1)];
	if (pclsid === 0) return c.ret(E_INVALIDARG);
	if (lpsz === 0) {
		c.mem.zero(pclsid, 16);
		return c.ret(S_OK);
	}
	const s = c.mem.readWString(lpsz).trim();
	if (s.startsWith('{') && s.endsWith('}') && writeGuid(c.mem, pclsid, s)) {
		return c.ret(S_OK);
	}
	// ProgID fallback through HKCR\<ProgID>\CLSID
	const reg = c.host.kernel.registry;
	const val = reg.queryValue(`HKCR\\${s}\\CLSID`, '');
	if (val && typeof val.data === 'string' && writeGuid(c.mem, pclsid, val.data.trim())) {
		return c.ret(S_OK);
	}
	c.mem.zero(pclsid, 16);
	c.ret(CO_E_CLASSSTRING);
});

def(O32, 'PropVariantClear', 1, async (c) => {
	const pvar = c.arg(0);
	if (pvar === 0) return c.ret(S_OK);
	await clearPv(c, pvar);
	c.ret(S_OK);
});

// ReleaseStgMedium(LPSTGMEDIUM pmedium): releases pUnkForRelease if present,
// otherwise frees the owned handle/interface for the active TYMED.
def(O32, 'ReleaseStgMedium', 1, async (c) => {
	const pmedium = c.arg(0);
	if (pmedium === 0) return c.ret(0);
	const tymed = c.mem.readU32(pmedium);
	const handle = c.mem.readU32((pmedium + 4) >>> 0);
	const punk = c.mem.readU32((pmedium + 8) >>> 0);

	if (punk !== 0) {
		await callComMethod(c, punk, 2, []);
	} else if (handle !== 0) {
		switch (tymed) {
			case TYMED_HGLOBAL:
			case TYMED_MFPICT:
				await c.callHle(K32, 'GlobalFree', [handle]);
				break;
			case TYMED_FILE:
				await c.callHle(O32, 'CoTaskMemFree', [handle]);
				break;
			case TYMED_ISTREAM:
			case TYMED_ISTORAGE:
				await callComMethod(c, handle, 2, []);
				break;
			case TYMED_GDI:
				await c.callHle(GDI, 'DeleteObject', [handle]);
				break;
			case TYMED_ENHMF:
				await c.callHle(GDI, 'DeleteEnhMetaFile', [handle]);
				break;
			default:
				break;
		}
	}
	c.mem.writeU32(pmedium, TYMED_NULL);
	c.mem.writeU32((pmedium + 4) >>> 0, 0);
	c.mem.writeU32((pmedium + 8) >>> 0, 0);
	c.ret(0);
});
