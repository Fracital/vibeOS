// propsys.dll: PROPVARIANT and VARIANT conversion and comparison, the property
// description table for the common System.* keys (IPropertyDescription and
// IPropertyDescriptionList), display formatting and serialized property storage.
//
// A PROPVARIANT is 16 bytes on x86: vt (u16), three reserved u16, then an 8-byte
// union. Strings, CLSIDs, blobs and vector element arrays belong to the PROPVARIANT
// and come from CoTaskMemAlloc; BSTRs and SAFEARRAYs use the oleaut32 layout.
// Scalar coercion goes through the VariantChangeType rules in coverageOleaut32.ts,
// with the propsys result codes: a structural mismatch (FILETIME to a number, a
// vector to a scalar) is TYPE_E_TYPEMISMATCH, an out-of-range value is
// HRESULT_FROM_WIN32(ERROR_ARITHMETIC_OVERFLOW).

import { CoverageCall, ComClass, callComMethod, def, readGuid, writeGuid } from './apiCoverageCore';
import type { GuestMemory } from './memory';
import { VT, bstrFromText, bstrText, coerce, variantClear, variantCopy } from './coverageOleaut32';
import type { Dec, Val } from './coverageOleaut32';
import { formatByteSize } from './coverageShlwapi';

const PS = 'propsys.dll';
const OLE = 'ole32.dll';
const OA = 'oleaut32.dll';

const S_OK = 0;
const S_FALSE = 1;
const E_FAIL = 0x8000_4005;
const E_NOINTERFACE = 0x8000_4002;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const DISP_E_TYPEMISMATCH = 0x8002_0005;
const DISP_E_OVERFLOW = 0x8002_000a;
const TYPE_E_ELEMENTNOTFOUND = 0x8002_802b;
const TYPE_E_TYPEMISMATCH = 0x8002_8ca0;
const HR_ARITHMETIC_OVERFLOW = 0x8007_0216;
const STRSAFE_E_INSUFFICIENT_BUFFER = 0x8007_007a;

const VT_LPSTR = 30;
const VT_LPWSTR = 31;
const VT_FILETIME = 64;
const VT_BLOB = 65;
const VT_CLSID = 72;
const VT_VECTOR = 0x1000;

// PVCHF_ flags of PropVariantChangeType
const PVCHF_ALPHABOOL = 0x2;
const PVCHF_LOCALBOOL = 0x8;
const PVCHF_NOHEXSTRING = 0x10;

// PVCF_ flags and PVCU_ units of PropVariantCompareEx
const PVCF_TREATEMPTYASGREATERTHAN = 0x1;
const PVCF_USESTRCMP = 0x2;
const PVCF_USESTRCMPC = 0x4;
const PVCF_USESTRCMPI = 0x8;
const PVCF_USESTRCMPIC = 0x10;
const PVCF_DIGITSASNUMBERS_CASESENSITIVE = 0x20;
const PVCU_SECOND = 1;
const PVCU_MINUTE = 2;
const PVCU_HOUR = 3;
const PVCU_DAY = 4;
const PVCU_MONTH = 5;
const PVCU_YEAR = 6;

const IID_IPROPERTYDESCRIPTION = '{6F79D558-3E96-4549-A1D1-7D75D2288814}';
const IID_IPROPERTYDESCRIPTIONLIST = '{1F9FC1D0-C39B-4B26-817F-011967D3440E}';
const IID_IUNKNOWN = '{00000000-0000-0000-C000-000000000046}';

const FILETIME_UNIX_EPOCH = 116444736000000000n;
const DATE_EPOCH_MS = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// values: the oleaut32 scalar model plus the PROPVARIANT-only kinds

export type PV =
	| Val
	| { t: 'ft'; ft: bigint }
	| { t: 'clsid'; g: Uint8Array }
	| { t: 'blob'; bytes: Uint8Array }
	// element type without VT_VECTOR; arr marks a SAFEARRAY source
	| { t: 'vec'; vt: number; items: PV[]; arr?: boolean }
	// a VT_VARIANT vector element or VT_BYREF|VT_VARIANT target, which keeps its own type
	| { t: 'var'; vt: number; v: PV };

const dec = (v: bigint, scale = 0): Dec => ({ neg: v < 0n, mant: v < 0n ? -v : v, scale });
const decValue = (d: Dec): bigint => (d.neg ? -d.mant : d.mant);
const unwrap = (v: PV): PV => (v.t === 'var' ? unwrap(v.v) : v);

// bytes each element of a vector (or SAFEARRAY cell) takes
const elemSize = (vt: number): number => {
	switch (vt) {
		case VT.I1:
		case VT.UI1:
			return 1;
		case VT.I2:
		case VT.UI2:
		case VT.BOOL:
			return 2;
		case VT.I4:
		case VT.UI4:
		case VT.INT:
		case VT.UINT:
		case VT.R4:
		case VT.ERROR:
		case VT.BSTR:
		case VT.UNKNOWN:
		case VT.DISPATCH:
		case VT_LPSTR:
		case VT_LPWSTR:
			return 4;
		case VT.R8:
		case VT.DATE:
		case VT.CY:
		case VT.I8:
		case VT.UI8:
		case VT_FILETIME:
			return 8;
		case VT.VARIANT:
		case VT.DECIMAL:
		case VT_CLSID:
			return 16;
		default:
			return 0;
	}
};

const isScalarVt = (vt: number): boolean =>
	elemSize(vt) > 0 &&
	vt !== VT.BSTR &&
	vt !== VT.UNKNOWN &&
	vt !== VT.DISPATCH &&
	vt !== VT_LPSTR &&
	vt !== VT_LPWSTR &&
	vt !== VT_FILETIME &&
	vt !== VT.VARIANT &&
	vt !== VT_CLSID;

const readDecimal = (m: GuestMemory, p: number): Dec => ({
	scale: m.readU8(p + 2),
	neg: (m.readU8(p + 3) & 0x80) !== 0,
	mant: (BigInt(m.readU32(p + 4)) << 64n) | m.readU64(p + 8),
});

// one element of type vt stored at addr; null for a type propsys cannot read
const readElem = (c: CoverageCall, vt: number, addr: number): PV | null => {
	const m = c.mem;
	const int = (n: number | bigint): PV => ({ t: 'd', vt, d: dec(BigInt(n)) });
	switch (vt) {
		case VT.EMPTY:
			return { t: 'empty' };
		case VT.NULL:
			return { t: 'null' };
		case VT.I1:
			return int(m.readI8(addr));
		case VT.UI1:
			return int(m.readU8(addr));
		case VT.I2:
			return int(m.readI16(addr));
		case VT.UI2:
			return int(m.readU16(addr));
		case VT.I4:
		case VT.INT:
		case VT.ERROR:
			return int(m.readI32(addr));
		case VT.UI4:
		case VT.UINT:
			return int(m.readU32(addr));
		case VT.I8:
			return int(BigInt.asIntN(64, m.readU64(addr)));
		case VT.UI8:
			return int(m.readU64(addr));
		case VT.CY:
			return { t: 'd', vt, d: dec(BigInt.asIntN(64, m.readU64(addr)), 4) };
		case VT.BOOL:
			return int(m.readI16(addr) !== 0 ? -1 : 0);
		case VT.R4:
			return { t: 'f', vt, x: m.readF32(addr) };
		case VT.R8:
		case VT.DATE:
			return { t: 'f', vt, x: m.readF64(addr) };
		case VT.DECIMAL:
			return { t: 'd', vt, d: readDecimal(m, addr) };
		case VT.BSTR:
			return { t: 's', s: bstrText(c, m.readU32(addr)) };
		case VT_LPWSTR: {
			const p = m.readU32(addr);
			return { t: 's', s: p !== 0 ? m.readWString(p, 0x10_0000) : '' };
		}
		case VT_LPSTR: {
			const p = m.readU32(addr);
			return { t: 's', s: p !== 0 ? m.readCString(p, 0x10_0000) : '' };
		}
		case VT_FILETIME:
			return { t: 'ft', ft: m.readU64(addr) };
		case VT_CLSID:
			return { t: 'clsid', g: m.readBytes(addr, 16).slice() };
		case VT.UNKNOWN:
		case VT.DISPATCH:
			return { t: 'o', vt, p: m.readU32(addr) };
		case VT.VARIANT: {
			const v = readPv(c, addr);
			return v === null ? null : { t: 'var', vt: m.readU16(addr), v };
		}
		default:
			return null;
	}
};

// the value a PROPVARIANT (or VARIANT) holds; one-dimensional SAFEARRAYs read as vectors
export const readPv = (c: CoverageCall, p: number): PV | null => {
	const m = c.mem;
	const vt = m.readU16(p);
	if (vt & VT.BYREF) {
		const ref = m.readU32(p + 8);
		const base = vt & ~VT.BYREF;
		if (ref === 0 || base & (VT.ARRAY | VT_VECTOR)) return null;
		return base === VT.VARIANT ? readPv(c, ref) : readElem(c, base, ref);
	}
	if (vt & VT_VECTOR) {
		const ev = vt & 0xfff;
		const size = elemSize(ev);
		if (size === 0 || vt & ~(VT_VECTOR | 0xfff)) return null;
		const n = m.readU32(p + 8);
		const base = m.readU32(p + 12);
		if (n > 0x10_0000 || (n > 0 && base === 0)) return null;
		const items: PV[] = [];
		for (let i = 0; i < n; i++) {
			const e = readElem(c, ev, base + i * size);
			if (e === null) return null;
			items.push(e);
		}
		return { t: 'vec', vt: ev, items };
	}
	if (vt & VT.ARRAY) {
		const ev = vt & 0xfff;
		const psa = m.readU32(p + 8);
		if (psa === 0 || m.readU16(psa) !== 1 || elemSize(ev) === 0) return null;
		const cb = m.readU32(psa + 4);
		const data = m.readU32(psa + 12);
		const n = m.readU32(psa + 16);
		if (n > 0x10_0000 || (n > 0 && data === 0)) return null;
		const items: PV[] = [];
		for (let i = 0; i < n; i++) {
			const e = readElem(c, ev, data + i * cb);
			if (e === null) return null;
			items.push(e);
		}
		return { t: 'vec', vt: ev, items, arr: true };
	}
	switch (vt) {
		case VT.DECIMAL:
			return readElem(c, vt, p);
		case VT_BLOB: {
			const n = m.readU32(p + 8);
			const q = m.readU32(p + 12);
			if (n > 0 && q === 0) return null;
			return { t: 'blob', bytes: n > 0 ? m.readBytes(q, n).slice() : new Uint8Array(0) };
		}
		case VT_CLSID: {
			const q = m.readU32(p + 8);
			return q === 0 ? null : readElem(c, VT_CLSID, q);
		}
		default:
			return readElem(c, vt, p + 8);
	}
};

// ---------------------------------------------------------------------------
// guest allocation

const taskAlloc = (c: CoverageCall, n: number): Promise<number> => c.callHle(OLE, 'CoTaskMemAlloc', [Math.max(1, n)]);
const taskFree = async (c: CoverageCall, p: number): Promise<void> => {
	if (p !== 0) await c.callHle(OLE, 'CoTaskMemFree', [p]);
};
const taskStr = async (c: CoverageCall, s: string, wide = true): Promise<number> => {
	const p = await taskAlloc(c, (s.length + 1) * (wide ? 2 : 1));
	if (p !== 0) c.putStr(p, s, s.length + 1, wide);
	return p;
};

// the L"" a *WithDefault call returns for a NULL BSTR: one per address space
const emptyStrings = new WeakMap<GuestMemory, number>();
const emptyString = (c: CoverageCall): number => {
	let p = emptyStrings.get(c.mem) ?? 0;
	if (p === 0) {
		p = c.mem.heapAlloc(4, true);
		emptyStrings.set(c.mem, p);
	}
	return p;
};

// ---------------------------------------------------------------------------
// writing: v must already be a value of type vt (from readPv or convert)

const writeElem = async (c: CoverageCall, vt: number, addr: number, v: PV): Promise<void> => {
	const m = c.mem;
	v = vt === VT.VARIANT ? v : unwrap(v);
	switch (vt) {
		case VT.VARIANT: {
			const inner = v.t === 'var' ? v : { t: 'var' as const, vt: naturalVt(v), v };
			await writePv(c, addr, inner.vt, inner.v);
			return;
		}
		case VT_LPWSTR:
		case VT_LPSTR:
			return m.writeU32(addr, await taskStr(c, v.t === 's' ? v.s : '', vt === VT_LPWSTR));
		case VT.BSTR:
			return m.writeU32(addr, bstrFromText(c, v.t === 's' ? v.s : ''));
		case VT_FILETIME:
			return m.writeU64(addr, v.t === 'ft' ? v.ft : 0n);
		case VT_CLSID:
			if (v.t === 'clsid') m.writeBytes(addr, v.g);
			return;
		case VT.UNKNOWN:
		case VT.DISPATCH: {
			const p = v.t === 'o' ? v.p : 0;
			m.writeU32(addr, p);
			if (p !== 0) await callComMethod(c, p, 1, []);
			return;
		}
		case VT.DECIMAL: {
			const d = v.t === 'd' ? v.d : dec(0n);
			m.writeU8(addr + 2, d.scale);
			m.writeU8(addr + 3, d.neg && d.mant !== 0n ? 0x80 : 0);
			m.writeU32(addr + 4, Number((d.mant >> 64n) & 0xffff_ffffn));
			m.writeU64(addr + 8, d.mant & 0xffff_ffff_ffff_ffffn);
			return;
		}
		case VT.R4:
			return m.writeF32(addr, v.t === 'f' ? v.x : 0);
		case VT.R8:
		case VT.DATE:
			return m.writeF64(addr, v.t === 'f' ? v.x : 0);
		default: {
			const size = elemSize(vt);
			if (size === 0 || v.t !== 'd') return;
			let n = decValue(v.d);
			if (vt === VT.CY) n *= 10n ** BigInt(Math.max(0, 4 - v.d.scale));
			if (vt === VT.BOOL) n = n !== 0n ? -1n : 0n;
			const u = BigInt.asUintN(size * 8, n);
			if (size === 1) m.writeU8(addr, Number(u));
			else if (size === 2) m.writeU16(addr, Number(u));
			else if (size === 4) m.writeU32(addr, Number(u));
			else m.writeU64(addr, u);
		}
	}
};

// stores v as a PROPVARIANT of type vt at p (p is overwritten, not cleared)
export const writePv = async (c: CoverageCall, p: number, vt: number, v: PV): Promise<number> => {
	const m = c.mem;
	m.zero(p, 16);
	v = unwrap(v);
	if (vt & (VT_VECTOR | VT.ARRAY)) {
		const ev = vt & 0xfff;
		const items = v.t === 'vec' ? v.items : [];
		const size = elemSize(ev);
		if (vt & VT.ARRAY) {
			const psa = await c.callHle(OA, 'SafeArrayCreateVector', [ev, 0, items.length]);
			if (psa === 0) return E_OUTOFMEMORY;
			const data = m.readU32(psa + 12);
			const cb = m.readU32(psa + 4);
			for (let i = 0; i < items.length; i++) await writeElem(c, ev, data + i * cb, items[i]);
			m.writeU32(p + 8, psa);
		} else {
			const base = items.length > 0 ? await taskAlloc(c, items.length * size) : 0;
			if (items.length > 0 && base === 0) return E_OUTOFMEMORY;
			if (base !== 0) m.zero(base, items.length * size);
			for (let i = 0; i < items.length; i++) await writeElem(c, ev, base + i * size, items[i]);
			m.writeU32(p + 8, items.length);
			m.writeU32(p + 12, base);
		}
	} else if (vt === VT_BLOB) {
		const bytes = v.t === 'blob' ? v.bytes : new Uint8Array(0);
		const q = bytes.length > 0 ? await taskAlloc(c, bytes.length) : 0;
		if (bytes.length > 0 && q === 0) return E_OUTOFMEMORY;
		if (q !== 0) m.writeBytes(q, bytes);
		m.writeU32(p + 8, bytes.length);
		m.writeU32(p + 12, q);
	} else if (vt === VT_CLSID) {
		const q = await taskAlloc(c, 16);
		if (q === 0) return E_OUTOFMEMORY;
		await writeElem(c, vt, q, v);
		m.writeU32(p + 8, q);
	} else if (vt === VT.DECIMAL) {
		await writeElem(c, vt, p, v);
	} else if (vt !== VT.EMPTY && vt !== VT.NULL) {
		await writeElem(c, vt, p + 8, v);
	}
	m.writeU16(p, vt);
	return S_OK;
};

// PropVariantClear for the values this file creates and reads
export const clearPv = async (c: CoverageCall, p: number): Promise<void> => {
	const m = c.mem;
	const vt = m.readU16(p);
	const q = m.readU32(p + 8);
	if (vt & VT.BYREF) {
		// a reference owns nothing
	} else if (vt & VT_VECTOR) {
		const ev = vt & 0xfff;
		const base = m.readU32(p + 12);
		for (let i = 0; base !== 0 && i < q; i++) {
			const a = base + i * elemSize(ev);
			if (ev === VT_LPWSTR || ev === VT_LPSTR) await taskFree(c, m.readU32(a));
			else if (ev === VT.BSTR) await c.callHle(OA, 'SysFreeString', [m.readU32(a)]);
			else if (ev === VT.VARIANT) await clearPv(c, a);
			else if (ev === VT.UNKNOWN || ev === VT.DISPATCH) {
				if (m.readU32(a) !== 0) await callComMethod(c, m.readU32(a), 2, []);
			}
		}
		await taskFree(c, base);
	} else if (vt === VT_LPWSTR || vt === VT_LPSTR || vt === VT_CLSID) {
		await taskFree(c, q);
	} else if (vt === VT_BLOB) {
		await taskFree(c, m.readU32(p + 12));
	} else if (vt & VT.ARRAY || vt === VT.BSTR || vt === VT.UNKNOWN || vt === VT.DISPATCH) {
		await variantClear(c, p);
	}
	m.zero(p, 16);
};

// PropVariantCopy with ownership
const copyPv = async (c: CoverageCall, dst: number, src: number): Promise<number> => {
	const vt = c.mem.readU16(src);
	if (vt & VT.ARRAY && (vt & VT.BYREF) === 0) {
		c.mem.zero(dst, 16);
		return variantCopy(c, dst, src);
	}
	const v = readPv(c, src);
	if (v === null) return TYPE_E_TYPEMISMATCH;
	return writePv(c, dst, vt, v);
};

// ---------------------------------------------------------------------------
// conversion

const naturalVt = (v: PV): number => {
	switch (v.t) {
		case 'empty':
			return VT.EMPTY;
		case 'null':
			return VT.NULL;
		case 'd':
		case 'f':
		case 'o':
		case 'var':
			return v.vt;
		case 's':
			return VT_LPWSTR;
		case 'ft':
			return VT_FILETIME;
		case 'clsid':
			return VT_CLSID;
		case 'blob':
			return VT_BLOB;
		case 'vec':
			return (v.arr ? VT.ARRAY : VT_VECTOR) | v.vt;
	}
};

const ftToMs = (ft: bigint): number => Number((ft - FILETIME_UNIX_EPOCH) / 10000n);
const msToFt = (ms: number): bigint => BigInt(Math.round(ms)) * 10000n + FILETIME_UNIX_EPOCH;

// a DATE counts days from 1899-12-30; below zero the fraction still runs forward
const dateToMs = (date: number): number => {
	const days = Math.trunc(date);
	return DATE_EPOCH_MS + days * DAY_MS + Math.abs(date - days) * DAY_MS;
};
const msToDate = (ms: number): number => {
	const t = ms - DATE_EPOCH_MS;
	const days = Math.floor(t / DAY_MS);
	const frac = (t - days * DAY_MS) / DAY_MS;
	return days >= 0 ? days + frac : days - frac;
};

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

// the string form propsys gives a FILETIME: yyyy/MM/dd:HH:mm:ss.fff (UTC)
const ftText = (ft: bigint): string => {
	const d = new Date(ftToMs(ft));
	return `${pad(d.getUTCFullYear(), 4)}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}:${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;
};
const parseFtText = (s: string): bigint | null => {
	const m = /^\s*(\d{4})\/(\d{1,2})\/(\d{1,2}):(\d{1,2}):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\s*$/.exec(s);
	if (!m) return null;
	const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
	if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return null;
	return msToFt(Date.UTC(y, mo - 1, d, h, mi, se, Number((m[7] ?? '0').padEnd(3, '0'))));
};

const guidText = (g: Uint8Array): string => {
	const h = (i: number, n: number): string => {
		let s = '';
		for (let k = n - 1; k >= 0; k--) s += g[i + k].toString(16).padStart(2, '0');
		return s;
	};
	const b = (from: number, to: number): string =>
		Array.from(g.subarray(from, to), (x) => x.toString(16).padStart(2, '0')).join('');
	return `{${h(0, 4)}-${h(4, 2)}-${h(6, 2)}-${b(8, 10)}-${b(10, 16)}}`.toUpperCase();
};
const parseGuid = (s: string): Uint8Array | null => {
	const m = /^\s*\{([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\}\s*$/i.exec(s);
	if (!m) return null;
	const g = new Uint8Array(16);
	const dv = new DataView(g.buffer);
	dv.setUint32(0, parseInt(m[1], 16), true);
	dv.setUint16(4, parseInt(m[2], 16), true);
	dv.setUint16(6, parseInt(m[3], 16), true);
	const tail = m[4] + m[5];
	for (let i = 0; i < 8; i++) g[8 + i] = parseInt(tail.slice(i * 2, i * 2 + 2), 16);
	return g;
};

// the text form of a value, or a failure HRESULT
export const pvText = (v: PV, flags = 0): string | number => {
	v = unwrap(v);
	switch (v.t) {
		case 'empty':
			return '';
		case 's':
			return v.s;
		case 'ft':
			return ftText(v.ft);
		case 'clsid':
			return guidText(v.g);
		case 'vec': {
			const parts: string[] = [];
			for (const e of v.items) {
				const s = pvText(e, flags);
				if (typeof s === 'number') return s;
				parts.push(s);
			}
			return parts.join('; ');
		}
		case 'blob':
			return TYPE_E_TYPEMISMATCH;
		default: {
			const r = coerce(v as Val, VT.BSTR, { alphaBool: (flags & (PVCHF_ALPHABOOL | PVCHF_LOCALBOOL)) !== 0 });
			if (r.hr !== S_OK) return r.hr === DISP_E_OVERFLOW ? HR_ARITHMETIC_OVERFLOW : r.hr;
			return r.out?.s ?? '';
		}
	}
};

const isStringVt = (vt: number): boolean => vt === VT_LPWSTR || vt === VT_LPSTR || vt === VT.BSTR;

// v as a value of type vt (PropVariantChangeType's rules), or a failure HRESULT
export const convert = (v: PV, vt: number, flags = 0): PV | number => {
	v = unwrap(v);
	if (vt === VT.EMPTY) return { t: 'empty' };
	if (vt === VT.NULL) return v.t === 'empty' || v.t === 'null' ? { t: 'null' } : DISP_E_TYPEMISMATCH;
	if (vt & (VT_VECTOR | VT.ARRAY)) {
		if (vt & VT_VECTOR && vt & VT.ARRAY) return E_INVALIDARG;
		const ev = vt & 0xfff;
		if (elemSize(ev) === 0) return TYPE_E_TYPEMISMATCH;
		const src = v.t === 'vec' ? v.items : v.t === 'empty' ? [] : [v];
		const items: PV[] = [];
		for (const e of src) {
			const r = ev === VT.VARIANT ? unwrapVar(e) : convert(e, ev, flags);
			if (typeof r === 'number') return r;
			items.push(r);
		}
		return { t: 'vec', vt: ev, items, arr: (vt & VT.ARRAY) !== 0 };
	}
	if (isStringVt(vt)) {
		if (v.t === 'null') return DISP_E_TYPEMISMATCH;
		const s = pvText(v, flags);
		return typeof s === 'number' ? s : { t: 's', s };
	}
	if (v.t === 'vec' || v.t === 'blob') return vt === VT_BLOB && v.t === 'blob' ? v : TYPE_E_TYPEMISMATCH;
	switch (vt) {
		case VT_FILETIME:
			if (v.t === 'ft') return v;
			if (v.t === 's') {
				const ft = parseFtText(v.s);
				return ft === null ? DISP_E_TYPEMISMATCH : { t: 'ft', ft };
			}
			if (v.t === 'f' && v.vt === VT.DATE) return { t: 'ft', ft: msToFt(dateToMs(v.x)) };
			return TYPE_E_TYPEMISMATCH;
		case VT_CLSID:
			if (v.t === 'clsid') return v;
			if (v.t === 's') {
				const g = parseGuid(v.s);
				return g === null ? DISP_E_TYPEMISMATCH : { t: 'clsid', g };
			}
			return TYPE_E_TYPEMISMATCH;
		case VT_BLOB:
			return TYPE_E_TYPEMISMATCH;
		case VT.UNKNOWN:
		case VT.DISPATCH:
			if (v.t === 'o' && v.vt === vt) return v;
			return v.t === 'empty' ? { t: 'o', vt, p: 0 } : TYPE_E_TYPEMISMATCH;
	}
	if (!isScalarVt(vt)) return TYPE_E_TYPEMISMATCH;
	if (v.t === 'ft') {
		if (vt !== VT.DATE) return TYPE_E_TYPEMISMATCH;
		return { t: 'f', vt, x: msToDate(ftToMs(v.ft)) };
	}
	if (v.t === 'clsid' || v.t === 'o') return TYPE_E_TYPEMISMATCH;
	let src = v as Val;
	if (v.t === 's' && (flags & PVCHF_NOHEXSTRING) === 0) {
		const h = /^\s*0x([0-9a-f]{1,16})\s*$/i.exec(v.s);
		if (h) src = { t: 'd', vt: VT.UI8, d: dec(BigInt(`0x${h[1]}`)) };
	}
	const r = coerce(src, vt);
	if (r.hr !== S_OK || !r.out) return r.hr === DISP_E_OVERFLOW ? HR_ARITHMETIC_OVERFLOW : r.hr || E_FAIL;
	const o = r.out;
	switch (vt) {
		case VT.R4:
		case VT.R8:
		case VT.DATE:
			return { t: 'f', vt, x: o.n ?? 0 };
		case VT.DECIMAL:
			return { t: 'd', vt, d: o.d ?? dec(0n) };
		case VT.CY:
			return { t: 'd', vt, d: dec(o.b ?? 0n, 4) };
		case VT.I8:
		case VT.UI8:
			return { t: 'd', vt, d: dec(o.b ?? 0n) };
		default:
			return { t: 'd', vt, d: dec(BigInt(Math.trunc(o.n ?? 0))) };
	}
};

// a VT_VARIANT vector element keeps the type it came with
const unwrapVar = (e: PV): PV => (e.t === 'var' ? e : { t: 'var', vt: naturalVt(e), v: e });

// ---------------------------------------------------------------------------
// comparison

const sign = (n: number | bigint): number => (n < 0 ? -1 : n > 0 ? 1 : 0);

const numCompare = (a: PV, b: PV): number => {
	if (a.t === 'd' && b.t === 'd') {
		const s = Math.max(a.d.scale, b.d.scale);
		const x = decValue(a.d) * 10n ** BigInt(s - a.d.scale);
		const y = decValue(b.d) * 10n ** BigInt(s - b.d.scale);
		return sign(x - y);
	}
	const f = (v: PV): number =>
		v.t === 'f' ? v.x : v.t === 'd' ? Number(decValue(v.d)) / 10 ** v.d.scale : 0;
	return sign(f(a) - f(b));
};

const bytesCompare = (a: Uint8Array, b: Uint8Array): number => {
	for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
	return sign(a.length - b.length);
};

// digit runs compare by value, everything else ordinally with case kept
const logicalCompare = (a: string, b: string): number => {
	const ta = a.match(/\d+|\D+/g) ?? [];
	const tb = b.match(/\d+|\D+/g) ?? [];
	for (let i = 0; i < Math.min(ta.length, tb.length); i++) {
		const [x, y] = [ta[i], tb[i]];
		const [dx, dy] = [/^\d/.test(x), /^\d/.test(y)];
		if (dx && dy) {
			const d = sign(BigInt(x) - BigInt(y));
			if (d !== 0) return d;
		} else if (x !== y) {
			if (dx !== dy) return dx ? -1 : 1;
			return x < y ? -1 : 1;
		}
	}
	return sign(ta.length - tb.length);
};

const strCompare = async (c: CoverageCall, a: string, b: string, flags: number): Promise<number> => {
	if (flags & PVCF_USESTRCMPC) return a < b ? -1 : a > b ? 1 : 0;
	if (flags & PVCF_USESTRCMPIC) {
		const [x, y] = [a.toUpperCase(), b.toUpperCase()];
		return x < y ? -1 : x > y ? 1 : 0;
	}
	if (flags & PVCF_DIGITSASNUMBERS_CASESENSITIVE) return logicalCompare(a, b);
	// PVCF_USESTRCMP is lstrcmpW; the default and PVCF_USESTRCMPI are lstrcmpiW
	const ignoreCase = (flags & PVCF_USESTRCMP) === 0 || (flags & PVCF_USESTRCMPI) !== 0;
	const pa = c.allocStr(a, true);
	const pb = c.allocStr(b, true);
	try {
		const r = await c.callHle('kernel32.dll', 'CompareStringW', [0x400, ignoreCase ? 1 : 0, pa, -1, pb, -1]);
		return r === 0 ? 0 : r - 2;
	} finally {
		c.mem.heapFree(pa);
		c.mem.heapFree(pb);
	}
};

const ftUnit = (ft: bigint, unit: number): bigint => {
	const div: Record<number, bigint> = {
		[PVCU_SECOND]: 10_000_000n,
		[PVCU_MINUTE]: 600_000_000n,
		[PVCU_HOUR]: 36_000_000_000n,
		[PVCU_DAY]: 864_000_000_000n,
	};
	if (div[unit]) return ft / div[unit];
	if (unit === PVCU_MONTH || unit === PVCU_YEAR) {
		const d = new Date(ftToMs(ft));
		return BigInt(unit === PVCU_YEAR ? d.getUTCFullYear() : d.getUTCFullYear() * 12 + d.getUTCMonth());
	}
	return ft;
};

// PropVariantCompareEx: -1, 0 or 1; the second value is coerced to the first one's type
export const comparePv = async (c: CoverageCall, a: PV, b: PV, unit: number, flags: number): Promise<number> => {
	a = unwrap(a);
	b = unwrap(b);
	const aEmpty = a.t === 'empty' || a.t === 'null';
	const bEmpty = b.t === 'empty' || b.t === 'null';
	if (aEmpty || bEmpty) {
		if (aEmpty && bEmpty) return 0;
		const less = flags & PVCF_TREATEMPTYASGREATERTHAN ? 1 : -1;
		return aEmpty ? less : -less;
	}
	const vt = naturalVt(a);
	if (naturalVt(b) !== vt && !(a.t === 's' && b.t === 's')) {
		const r = convert(b, a.t === 's' ? VT_LPWSTR : vt);
		if (typeof r === 'number') return -1;
		b = r;
	}
	if (a.t === 's' && b.t === 's') return strCompare(c, a.s, b.s, flags);
	if ((a.t === 'd' || a.t === 'f') && (b.t === 'd' || b.t === 'f')) {
		// VARIANT_TRUE is -1: FALSE sorts before TRUE
		if (vt === VT.BOOL) return numCompare(b, a);
		return numCompare(a, b);
	}
	if (a.t === 'ft' && b.t === 'ft') return sign(ftUnit(a.ft, unit) - ftUnit(b.ft, unit));
	if (a.t === 'clsid' && b.t === 'clsid') return bytesCompare(a.g, b.g);
	if (a.t === 'blob' && b.t === 'blob') return bytesCompare(a.bytes, b.bytes);
	if (a.t === 'o' && b.t === 'o') return sign(a.p - b.p);
	if (a.t === 'vec' && b.t === 'vec') {
		for (let i = 0; i < Math.min(a.items.length, b.items.length); i++) {
			const r = await comparePv(c, a.items[i], b.items[i], unit, flags);
			if (r !== 0) return r;
		}
		return sign(a.items.length - b.items.length);
	}
	return -1;
};

// ---------------------------------------------------------------------------
// PROPVARIANT and VARIANT helpers

// PropVariantChangeType(ppropvarDest, propvarSrc, flags, vt); the destination may be the source
const changeType = async (c: CoverageCall, dst: number, src: number, flags: number, vt: number): Promise<number> => {
	if (dst === 0 || src === 0) return E_INVALIDARG;
	const tmp = c.scratch(16);
	try {
		let hr: number;
		if (c.mem.readU16(src) === vt) hr = await copyPv(c, tmp, src);
		else {
			const v = readPv(c, src);
			const r = v === null ? TYPE_E_TYPEMISMATCH : convert(v, vt, flags);
			hr = typeof r === 'number' ? r : await writePv(c, tmp, vt, r);
		}
		if (hr !== S_OK) {
			if (dst !== src) c.mem.zero(dst, 16);
			return hr;
		}
		if (dst === src) await clearPv(c, src);
		c.mem.copyBlock(dst, tmp, 16);
		return S_OK;
	} finally {
		c.mem.heapFree(tmp);
	}
};
def(PS, 'PropVariantChangeType', 4, async (c) =>
	c.ret(await changeType(c, c.arg(0), c.arg(1), c.arg(2), c.arg(3) & 0xffff))
);

def(PS, 'PropVariantCompareEx', 4, async (c) => {
	const a = c.arg(0) !== 0 ? readPv(c, c.arg(0)) : null;
	const b = c.arg(1) !== 0 ? readPv(c, c.arg(1)) : null;
	if (a === null || b === null) return c.ret(a === null && b === null ? 0 : a === null ? -1 : 1);
	c.ret(await comparePv(c, a, b, c.arg(2), c.arg(3)));
});
def(PS, 'VariantCompare', 2, async (c) => {
	const a = c.arg(0) !== 0 ? readPv(c, c.arg(0)) : null;
	const b = c.arg(1) !== 0 ? readPv(c, c.arg(1)) : null;
	if (a === null || b === null) return c.ret(a === null && b === null ? 0 : a === null ? -1 : 1);
	c.ret(await comparePv(c, a, b, 0, 0));
});

// the value at p converted to vt, or an HRESULT; VT_EMPTY maps to `empty` when given
const valueAs = (c: CoverageCall, p: number, vt: number): PV | number => {
	if (p === 0) return E_INVALIDARG;
	const v = readPv(c, p);
	return v === null ? TYPE_E_TYPEMISMATCH : convert(v, vt);
};
const isEmptyAt = (c: CoverageCall, p: number): boolean => p !== 0 && c.mem.readU16(p) === VT.EMPTY;
const intOf = (v: PV): bigint => (v.t === 'd' ? decValue(v.d) : 0n);

// PropVariantToInt64 / PropVariantToUInt64 / VariantToUInt64 (value, pRet)
const to64 = (vt: number) => (c: CoverageCall) => {
	const out = c.arg(1);
	if (out === 0) return c.ret(E_INVALIDARG);
	const r = valueAs(c, c.arg(0), vt);
	c.mem.writeU64(out, typeof r === 'number' ? 0n : BigInt.asUintN(64, intOf(r)));
	c.ret(typeof r === 'number' ? r : S_OK);
};
def(PS, 'PropVariantToInt64', 2, to64(VT.I8));
def(PS, 'PropVariantToUInt64', 2, to64(VT.UI8));
def(PS, 'VariantToUInt64', 2, to64(VT.UI8));

// *WithDefault (value, default): the default for VT_EMPTY or a failed conversion
const withDefault = (vt: number, map: (n: bigint) => number) => (c: CoverageCall) => {
	if (isEmptyAt(c, c.arg(0))) return c.ret(c.arg(1));
	const r = valueAs(c, c.arg(0), vt);
	c.ret(typeof r === 'number' ? c.arg(1) : map(intOf(r)));
};
def(PS, 'PropVariantToInt32WithDefault', 2, withDefault(VT.I4, (n) => Number(BigInt.asUintN(32, n))));
def(PS, 'PropVariantToUInt32WithDefault', 2, withDefault(VT.UI4, (n) => Number(n)));
def(PS, 'VariantToInt32WithDefault', 2, withDefault(VT.I4, (n) => Number(BigInt.asUintN(32, n))));
def(PS, 'VariantToBooleanWithDefault', 2, withDefault(VT.BOOL, (n) => (n !== 0n ? 1 : 0)));

// only a VT_LPWSTR or VT_BSTR value is returned in place; anything else gives the default
def(PS, 'PropVariantToStringWithDefault', 2, (c) => {
	const p = c.arg(0);
	if (p === 0) return c.ret(c.arg(1));
	const vt = c.mem.readU16(p);
	const s = c.mem.readU32(p + 8);
	if (vt === VT.BSTR) return c.ret(s !== 0 ? s : emptyString(c));
	c.ret(vt === VT_LPWSTR && s !== 0 ? s : c.arg(1));
});
def(PS, 'VariantToStringWithDefault', 2, (c) => {
	let p = c.arg(0);
	if (p === 0) return c.ret(c.arg(1));
	if (c.mem.readU16(p) === (VT.BYREF | VT.VARIANT)) p = c.mem.readU32(p + 8);
	const vt = p !== 0 ? c.mem.readU16(p) : VT.EMPTY;
	if (vt === VT.BSTR || vt === (VT.BYREF | VT.BSTR)) {
		const s = vt === VT.BSTR ? c.mem.readU32(p + 8) : c.mem.readU32(c.mem.readU32(p + 8));
		return c.ret(s !== 0 ? s : emptyString(c));
	}
	c.ret(c.arg(1));
});

// (value, LPWSTR *out): a CoTaskMemAlloc string, NULL on failure
const textOf = (c: CoverageCall, p: number): string | number => {
	if (p === 0) return E_INVALIDARG;
	const v = readPv(c, p);
	if (v === null) return TYPE_E_TYPEMISMATCH;
	if (v.t === 'null') return DISP_E_TYPEMISMATCH;
	return pvText(v);
};
def(PS, 'VariantToStringAlloc', 2, async (c) => {
	const out = c.arg(1);
	if (out === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	const s = textOf(c, c.arg(0));
	if (typeof s === 'number') return c.ret(s);
	const p = await taskStr(c, s);
	c.mem.writeU32(out, p);
	c.ret(p !== 0 ? S_OK : E_OUTOFMEMORY);
});

// STRRET: uType (STRRET_WSTR 0), then pOleStr
def(PS, 'PropVariantToStrRet', 2, async (c) => {
	const out = c.arg(1);
	if (out === 0) return c.ret(E_INVALIDARG);
	const s = textOf(c, c.arg(0));
	if (typeof s === 'number') return c.ret(s);
	const p = await taskStr(c, s);
	if (p === 0) return c.ret(E_OUTOFMEMORY);
	c.mem.writeU32(out, 0);
	c.mem.writeU32(out + 4, p);
	c.ret(S_OK);
});

def(PS, 'PropVariantToStringVectorAlloc', 3, async (c) => {
	const [p, pprgsz, pc] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pprgsz === 0 || pc === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(pprgsz, 0);
	c.mem.writeU32(pc, 0);
	const r = valueAs(c, p, VT_VECTOR | VT_LPWSTR);
	if (typeof r === 'number') return c.ret(r);
	const items = r.t === 'vec' ? r.items : [];
	if (items.length === 0) return c.ret(S_OK);
	const arr = await taskAlloc(c, items.length * 4);
	if (arr === 0) return c.ret(E_OUTOFMEMORY);
	for (let i = 0; i < items.length; i++) {
		const e = items[i];
		c.mem.writeU32(arr + i * 4, await taskStr(c, e.t === 's' ? e.s : ''));
	}
	c.mem.writeU32(pprgsz, arr);
	c.mem.writeU32(pc, items.length);
	c.ret(S_OK);
});

// strings become BSTRs, FILETIME a DATE, a CLSID its string, vectors and blobs SAFEARRAYs
const variantVt = (vt: number): number => {
	if (isStringVt(vt) || vt === VT_CLSID) return VT.BSTR;
	if (vt === VT_FILETIME) return VT.DATE;
	return vt;
};
def(PS, 'PropVariantToVariant', 2, async (c) => {
	const [src, dst] = [c.arg(0), c.arg(1)];
	if (src === 0 || dst === 0) return c.ret(E_INVALIDARG);
	c.mem.zero(dst, 16);
	const vt = c.mem.readU16(src);
	const base = vt & 0xfff;
	if ((vt & VT_VECTOR) === 0 && (vt & VT.ARRAY || vt & VT.BYREF || (base <= VT.UINT && base !== 15)))
		return c.ret(await variantCopy(c, dst, src));
	const v = readPv(c, src);
	if (v === null) return c.ret(TYPE_E_TYPEMISMATCH);
	let target: number;
	if (vt === VT_BLOB) target = VT.ARRAY | VT.UI1;
	else if (vt & VT_VECTOR) target = VT.ARRAY | variantVt(base);
	else target = variantVt(vt);
	if (target === vt) return c.ret(TYPE_E_TYPEMISMATCH);
	const r =
		vt === VT_BLOB && v.t === 'blob'
			? ({ t: 'vec', vt: VT.UI1, arr: true, items: Array.from(v.bytes, (x) => ({ t: 'd', vt: VT.UI1, d: dec(BigInt(x)) })) } as PV)
			: convert(v, target);
	if (typeof r === 'number') return c.ret(r);
	// VARIANT cells hold VARIANT types only
	if (r.t === 'vec' && r.vt === VT.VARIANT) {
		for (let i = 0; i < r.items.length; i++) {
			const e = unwrapVar(r.items[i]) as { t: 'var'; vt: number; v: PV };
			const evt = variantVt(e.vt);
			const ev = evt === e.vt ? e.v : convert(e.v, evt);
			if (typeof ev === 'number' || evt & VT_VECTOR) return c.ret(TYPE_E_TYPEMISMATCH);
			r.items[i] = { t: 'var', vt: evt, v: ev };
		}
	}
	c.ret(await writePv(c, dst, target, r));
});
def(PS, 'VariantToPropVariant', 2, async (c) => {
	const [src, dst] = [c.arg(0), c.arg(1)];
	if (src === 0 || dst === 0) return c.ret(E_INVALIDARG);
	c.mem.zero(dst, 16);
	c.ret(await c.callHle(OA, 'VariantCopyInd', [dst, src]));
});

def(PS, 'InitVariantFromBuffer', 3, async (c) => {
	const [pv, cb, pvar] = [c.arg(0), c.arg(1), c.arg(2)];
	if (pvar === 0) return c.ret(E_INVALIDARG);
	c.mem.zero(pvar, 16);
	const psa = await c.callHle(OA, 'SafeArrayCreateVector', [VT.UI1, 0, cb]);
	if (psa === 0) return c.ret(E_OUTOFMEMORY);
	if (pv !== 0 && cb > 0) c.mem.copyBlock(c.mem.readU32(psa + 12), pv, cb);
	c.mem.writeU16(pvar, VT.ARRAY | VT.UI1);
	c.mem.writeU32(pvar + 8, psa);
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// the property description table

// PROPDESC_DISPLAYTYPE
const PDDT_STRING = 0;
const PDDT_NUMBER = 1;
const PDDT_DATETIME = 3;
const PDDT_ENUMERATED = 4;
// PROPDESC_TYPE_FLAGS
const PDTF_MULTIPLEVALUES = 0x1;
const PDTF_ISINNATE = 0x2;
const PDTF_CANGROUPBY = 0x8;
const PDTF_CANSTACKBY = 0x10;
const PDTF_INCLUDEINFULLTEXTQUERY = 0x40;
const PDTF_ISVIEWABLE = 0x80;
const PDTF_ISQUERYABLE = 0x100;
const PDTF_ISSYSTEMPROPERTY = 0x8000_0000;
// PROPDESC_VIEW_FLAGS
const PDVF_RIGHTALIGN = 0x2;
const PDVF_SORTDESCENDING = 0x10;
// SHCOLSTATE
const SHCOLSTATE_TYPE_STR = 0x1;
const SHCOLSTATE_TYPE_INT = 0x2;
const SHCOLSTATE_TYPE_DATE = 0x3;
const SHCOLSTATE_ONBYDEFAULT = 0x10;
// PROPDESC_FORMAT_FLAGS
const PDFF_PREFIXNAME = 0x1;
const PDFF_ALWAYSKB = 0x4;
const PDFF_LONGTIME = 0x20;
const PDFF_HIDETIME = 0x40;
const PDFF_LONGDATE = 0x100;
const PDFF_HIDEDATE = 0x200;
const PDFF_USEEDITINVITATION = 0x800;

// how FormatForDisplay renders a value
type Fmt =
	| 'string'
	| 'number'
	| 'plain'
	| 'size'
	| 'date'
	| 'duration'
	| 'rating'
	| 'attributes'
	| 'perceived'
	| 'pixels'
	| 'dpi'
	| 'kbps';

interface PropDesc {
	name: string;
	fmtid: string;
	pid: number;
	display: string;
	vt: number;
	fmt: Fmt;
	invite: string;
	typeFlags: number;
	viewFlags: number;
	width: number;
	colState: number;
	// PROPDESC_GROUPING_RANGE, PROPDESC_RELATIVEDESCRIPTION_TYPE, PROPDESC_SORTDESCRIPTION,
	// PROPDESC_AGGREGATION_TYPE, PROPDESC_CONDITION_TYPE and CONDITION_OPERATION
	grouping: number;
	relType: number;
	sortDesc: number;
	agg: number;
	cond: number;
	condOp: number;
}

const FMTID_STORAGE = '{B725F130-47EF-101A-A5F1-02608C9EEBAC}';
const FMTID_SUMMARY = '{F29F85E0-4FF9-1068-AB91-08002B27B3D9}';
const FMTID_DOCSUMMARY = '{D5CDD502-2E9C-101B-9397-08002B2CF9AE}';
const FMTID_SHELLDETAILS = '{28636AA6-953D-11D2-B5D6-00C04FD918D0}';
const FMTID_IMAGE = '{6444048F-4C8B-11D1-8B70-080036B11A03}';
const FMTID_AUDIO = '{64440490-4C8B-11D1-8B70-080036B11A03}';
const FMTID_VIDEO = '{64440491-4C8B-11D1-8B70-080036B11A03}';
const FMTID_MEDIA = '{64440492-4C8B-11D1-8B70-080036B11A03}';
const FMTID_MUSIC = '{56A3372E-CE9C-11D2-9F0E-006097C686F6}';
const FMTID_VERSION = '{0CEF7D53-FA64-11D1-A203-0000F81FEDEE}';
const FMTID_PHOTO = '{14B81DA1-0135-4D31-96D9-6CBFC9671A99}';
const FMTID_PATHS = '{E3E0584C-B788-4A5A-BB20-7F5A44C9ACDD}';

const STR_FLAGS = PDTF_ISSYSTEMPROPERTY | PDTF_ISVIEWABLE | PDTF_ISQUERYABLE | PDTF_CANGROUPBY | PDTF_CANSTACKBY;

const prop = (
	name: string,
	fmtid: string,
	pid: number,
	display: string,
	vt: number,
	fmt: Fmt,
	extra: Partial<PropDesc> = {}
): PropDesc => {
	const date = fmt === 'date';
	const text = vt === VT_LPWSTR || vt === (VT_VECTOR | VT_LPWSTR);
	const multi = (vt & VT_VECTOR) !== 0;
	return {
		name,
		fmtid,
		pid,
		display,
		vt,
		fmt,
		invite: '',
		typeFlags: STR_FLAGS | (multi ? PDTF_MULTIPLEVALUES : 0),
		viewFlags: date ? PDVF_SORTDESCENDING : text ? 0 : PDVF_RIGHTALIGN,
		width: date ? 16 : text ? 20 : 10,
		colState: date ? SHCOLSTATE_TYPE_DATE : text ? SHCOLSTATE_TYPE_STR : SHCOLSTATE_TYPE_INT,
		grouping: date ? 4 : text ? 0 : 3,
		relType: date ? 1 : 0,
		sortDesc: date ? 4 : text ? 1 : 2,
		agg: date ? 4 : multi ? 5 : 0,
		cond: date ? 3 : text ? 1 : 5,
		condOp: text ? 13 : 1,
		...extra,
	};
};

const SIZE_EXTRA: Partial<PropDesc> = { grouping: 2, relType: 2, sortDesc: 3, agg: 2, cond: 2 };
const FULLTEXT = STR_FLAGS | PDTF_INCLUDEINFULLTEXTQUERY;
const INNATE = STR_FLAGS | PDTF_ISINNATE;

const PROPS: PropDesc[] = [
	prop('System.ItemNameDisplay', FMTID_STORAGE, 10, 'Name', VT_LPWSTR, 'string', {
		typeFlags: INNATE | PDTF_INCLUDEINFULLTEXTQUERY,
		width: 30,
		colState: SHCOLSTATE_TYPE_STR | SHCOLSTATE_ONBYDEFAULT,
		grouping: 1,
	}),
	prop('System.ItemTypeText', FMTID_STORAGE, 4, 'Type', VT_LPWSTR, 'string', {
		typeFlags: INNATE,
		colState: SHCOLSTATE_TYPE_STR | SHCOLSTATE_ONBYDEFAULT,
	}),
	prop('System.ItemFolderNameDisplay', FMTID_STORAGE, 2, 'Folder name', VT_LPWSTR, 'string', { typeFlags: INNATE }),
	prop('System.Size', FMTID_STORAGE, 12, 'Size', VT.UI8, 'size', {
		...SIZE_EXTRA,
		typeFlags: INNATE,
		colState: SHCOLSTATE_TYPE_INT | SHCOLSTATE_ONBYDEFAULT,
	}),
	prop('System.FileAttributes', FMTID_STORAGE, 13, 'Attributes', VT.UI4, 'attributes', {
		typeFlags: INNATE,
		viewFlags: 0,
		grouping: 0,
		sortDesc: 1,
	}),
	prop('System.DateModified', FMTID_STORAGE, 14, 'Date modified', VT_FILETIME, 'date', {
		typeFlags: INNATE,
		colState: SHCOLSTATE_TYPE_DATE | SHCOLSTATE_ONBYDEFAULT,
	}),
	prop('System.DateCreated', FMTID_STORAGE, 15, 'Date created', VT_FILETIME, 'date', { typeFlags: INNATE }),
	prop('System.DateAccessed', FMTID_STORAGE, 16, 'Date accessed', VT_FILETIME, 'date', { typeFlags: INNATE }),
	prop('System.Title', FMTID_SUMMARY, 2, 'Title', VT_LPWSTR, 'string', { typeFlags: FULLTEXT, invite: 'Add a title' }),
	prop('System.Subject', FMTID_SUMMARY, 3, 'Subject', VT_LPWSTR, 'string', {
		typeFlags: FULLTEXT,
		invite: 'Specify the subject',
	}),
	prop('System.Author', FMTID_SUMMARY, 4, 'Authors', VT_VECTOR | VT_LPWSTR, 'string', {
		typeFlags: FULLTEXT | PDTF_MULTIPLEVALUES,
		invite: 'Add an author',
	}),
	prop('System.Keywords', FMTID_SUMMARY, 5, 'Tags', VT_VECTOR | VT_LPWSTR, 'string', {
		typeFlags: FULLTEXT | PDTF_MULTIPLEVALUES,
		invite: 'Add a tag',
	}),
	prop('System.Comment', FMTID_SUMMARY, 6, 'Comments', VT_LPWSTR, 'string', {
		typeFlags: FULLTEXT,
		invite: 'Add comments',
	}),
	prop('System.Document.LastAuthor', FMTID_SUMMARY, 8, 'Last saved by', VT_LPWSTR, 'string'),
	prop('System.Document.RevisionNumber', FMTID_SUMMARY, 9, 'Revision number', VT_LPWSTR, 'string'),
	prop('System.Document.TotalEditingTime', FMTID_SUMMARY, 10, 'Total editing time', VT.UI8, 'duration', { relType: 6 }),
	prop('System.Document.PageCount', FMTID_SUMMARY, 14, 'Pages', VT.I4, 'number'),
	prop('System.Document.WordCount', FMTID_SUMMARY, 15, 'Word count', VT.I4, 'number'),
	prop('System.ApplicationName', FMTID_SUMMARY, 18, 'Program name', VT_LPWSTR, 'string'),
	prop('System.Category', FMTID_DOCSUMMARY, 2, 'Categories', VT_VECTOR | VT_LPWSTR, 'string', {
		invite: 'Add a category',
	}),
	prop('System.Company', FMTID_DOCSUMMARY, 15, 'Company', VT_LPWSTR, 'string', { invite: 'Specify the company' }),
	prop('System.FileName', '{41CF5AE0-F75A-4806-BD87-59C7D9248EB9}', 100, 'Filename', VT_LPWSTR, 'string', {
		typeFlags: INNATE,
	}),
	prop('System.FileExtension', '{E4F10A3C-49E6-405D-8288-A23BD4EEAA6C}', 100, 'File extension', VT_LPWSTR, 'string'),
	prop('System.FileOwner', '{9B174B34-40FF-11D2-A27E-00C04FC30871}', 4, 'Owner', VT_LPWSTR, 'string'),
	prop('System.ItemType', FMTID_SHELLDETAILS, 11, 'Item type', VT_LPWSTR, 'string', { typeFlags: INNATE }),
	prop('System.PerceivedType', FMTID_SHELLDETAILS, 9, 'Perceived type', VT.I4, 'perceived', { typeFlags: INNATE }),
	prop('System.ParsingName', FMTID_SHELLDETAILS, 24, '', VT_LPWSTR, 'string', {
		typeFlags: PDTF_ISSYSTEMPROPERTY | PDTF_ISINNATE,
	}),
	prop('System.SFGAOFlags', FMTID_SHELLDETAILS, 25, '', VT.UI4, 'plain', {
		typeFlags: PDTF_ISSYSTEMPROPERTY | PDTF_ISINNATE,
	}),
	prop('System.Kind', '{1E3EE840-BC2B-476C-8237-2ACD1A839B22}', 3, 'Kind', VT_VECTOR | VT_LPWSTR, 'string'),
	prop('System.ItemDate', '{F7DB74B4-4287-4103-AFBA-F1B13DCD75CF}', 100, 'Date', VT_FILETIME, 'date'),
	prop('System.ItemFolderPathDisplay', FMTID_PATHS, 6, 'Folder path', VT_LPWSTR, 'string', { typeFlags: INNATE }),
	prop('System.ItemPathDisplay', FMTID_PATHS, 7, 'Path', VT_LPWSTR, 'string', { typeFlags: INNATE }),
	prop('System.Rating', FMTID_MEDIA, 9, 'Rating', VT.UI4, 'rating', {
		viewFlags: PDVF_SORTDESCENDING,
		width: 14,
		grouping: 6,
		relType: 9,
	}),
	prop('System.Copyright', FMTID_MEDIA, 11, 'Copyright', VT_LPWSTR, 'string', { invite: 'Add copyright' }),
	prop('System.Media.Duration', FMTID_AUDIO, 3, 'Length', VT.UI8, 'duration', { relType: 6 }),
	prop('System.Audio.EncodingBitrate', FMTID_AUDIO, 4, 'Bit rate', VT.UI4, 'kbps', { relType: 7 }),
	prop('System.Video.FrameWidth', FMTID_VIDEO, 3, 'Frame width', VT.UI4, 'number'),
	prop('System.Video.FrameHeight', FMTID_VIDEO, 4, 'Frame height', VT.UI4, 'number'),
	prop('System.Music.Genre', FMTID_VIDEO, 11, 'Genre', VT_VECTOR | VT_LPWSTR, 'string', { invite: 'Add a genre' }),
	prop('System.Music.Artist', FMTID_MUSIC, 2, 'Contributing artists', VT_VECTOR | VT_LPWSTR, 'string', {
		invite: 'Add an artist',
	}),
	prop('System.Music.AlbumTitle', FMTID_MUSIC, 4, 'Album', VT_LPWSTR, 'string', { invite: 'Add an album title' }),
	prop('System.Media.Year', FMTID_MUSIC, 5, 'Year', VT.UI4, 'plain'),
	prop('System.Music.TrackNumber', FMTID_MUSIC, 7, '#', VT.UI4, 'plain'),
	prop('System.Image.HorizontalSize', FMTID_IMAGE, 3, 'Width', VT.UI4, 'pixels'),
	prop('System.Image.VerticalSize', FMTID_IMAGE, 4, 'Height', VT.UI4, 'pixels'),
	prop('System.Image.HorizontalResolution', FMTID_IMAGE, 5, 'Horizontal resolution', VT.R8, 'dpi'),
	prop('System.Image.VerticalResolution', FMTID_IMAGE, 6, 'Vertical resolution', VT.R8, 'dpi'),
	prop('System.Image.BitDepth', FMTID_IMAGE, 7, 'Bit depth', VT.UI4, 'number'),
	prop('System.Image.Dimensions', FMTID_IMAGE, 13, 'Dimensions', VT_LPWSTR, 'string', { viewFlags: PDVF_RIGHTALIGN }),
	prop('System.FileDescription', FMTID_VERSION, 3, 'File description', VT_LPWSTR, 'string'),
	prop('System.FileVersion', FMTID_VERSION, 4, 'File version', VT_LPWSTR, 'string'),
	prop('System.Software.ProductName', FMTID_VERSION, 7, 'Product name', VT_LPWSTR, 'string'),
	prop('System.Photo.CameraManufacturer', FMTID_PHOTO, 271, 'Camera maker', VT_LPWSTR, 'string'),
	prop('System.Photo.CameraModel', FMTID_PHOTO, 272, 'Camera model', VT_LPWSTR, 'string'),
	prop('System.Photo.DateTaken', FMTID_PHOTO, 36867, 'Date taken', VT_FILETIME, 'date'),
];

const keyOf = (fmtid: string, pid: number): string => `${fmtid.toUpperCase()}:${pid >>> 0}`;
const BY_KEY = new Map(PROPS.map((p) => [keyOf(p.fmtid, p.pid), p]));
const BY_NAME = new Map(PROPS.map((p) => [p.name.toLowerCase(), p]));

const lookupKey = (c: CoverageCall, pkey: number): PropDesc | undefined =>
	BY_KEY.get(keyOf(readGuid(c.mem, pkey), c.mem.readU32(pkey + 16)));

// ---------------------------------------------------------------------------
// display formatting

const ATTRIBUTE_LETTERS: Array<[number, string]> = [
	[0x1, 'R'],
	[0x2, 'H'],
	[0x4, 'S'],
	[0x10, 'D'],
	[0x20, 'A'],
	[0x80, 'N'],
	[0x100, 'T'],
	[0x200, 'P'],
	[0x400, 'L'],
	[0x800, 'C'],
	[0x1000, 'O'],
	[0x2000, 'I'],
	[0x4000, 'E'],
];
const PERCEIVED = new Map<number, string>([
	[-3, 'Custom'],
	[-2, 'Unspecified'],
	[-1, 'Folder'],
	[0, 'Unknown'],
	[1, 'Text'],
	[2, 'Image'],
	[3, 'Audio'],
	[4, 'Video'],
	[5, 'Compressed'],
	[6, 'Document'],
	[7, 'System'],
	[8, 'Application'],
	[9, 'Game media'],
	[10, 'Contacts'],
]);

// the star ranges of the rating property: 1-12, 13-37, 38-62, 63-87, 88-99
const ratingText = (n: number): string => {
	if (n === 0) return 'Unrated';
	const stars = n <= 12 ? 1 : n <= 37 ? 2 : n <= 62 ? 3 : n <= 87 ? 4 : 5;
	return stars === 1 ? '1 Star' : `${stars} Stars`;
};

const numberText = async (c: CoverageCall, n: bigint): Promise<string> => {
	const src = c.allocStr(n.toString(), true);
	const buf = c.scratch(128);
	try {
		const len = await c.callHle('kernel32.dll', 'GetNumberFormatW', [0x400, 0, src, 0, buf, 64]);
		return len > 0 ? c.str(buf, true, 64) : n.toString();
	} finally {
		c.mem.heapFree(src);
		c.mem.heapFree(buf);
	}
};

// a UTC FILETIME in the user's local time, short date and short time unless the flags say otherwise
const dateText = async (c: CoverageCall, ft: bigint, flags: number): Promise<string> => {
	const pft = c.scratch(8);
	const lft = c.scratch(8);
	const st = c.scratch(16);
	const buf = c.scratch(512);
	try {
		c.mem.writeU64(pft, ft);
		await c.callHle('kernel32.dll', 'FileTimeToLocalFileTime', [pft, lft]);
		await c.callHle('kernel32.dll', 'FileTimeToSystemTime', [lft, st]);
		let date = '';
		let time = '';
		if ((flags & PDFF_HIDEDATE) === 0) {
			// DATE_SHORTDATE 1, DATE_LONGDATE 2
			await c.callHle('kernel32.dll', 'GetDateFormatW', [0x400, flags & PDFF_LONGDATE ? 2 : 1, st, 0, buf, 256]);
			date = c.str(buf, true, 256);
		}
		if ((flags & PDFF_HIDETIME) === 0) {
			// TIME_NOSECONDS 2
			await c.callHle('kernel32.dll', 'GetTimeFormatW', [0x400, flags & PDFF_LONGTIME ? 0 : 2, st, 0, buf, 256]);
			time = c.str(buf, true, 256);
		}
		return date && time ? `${date} ${time}` : date || time;
	} finally {
		for (const p of [pft, lft, st, buf]) c.mem.heapFree(p);
	}
};

const kbText = (n: bigint): string =>
	`${((n + 1023n) / 1024n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')} KB`;

// IPropertyDescription::FormatForDisplay for a value read from p
const formatValue = async (c: CoverageCall, d: PropDesc, p: number, flags: number): Promise<string | number> => {
	if (p === 0) return E_INVALIDARG;
	const raw = readPv(c, p);
	if (raw === null) return TYPE_E_TYPEMISMATCH;
	let text: string;
	if (raw.t === 'empty' || raw.t === 'null') {
		text = flags & PDFF_USEEDITINVITATION ? d.invite : '';
		return text;
	}
	const as = (vt: number): PV | number => convert(raw, vt);
	switch (d.fmt) {
		case 'string': {
			const s = pvText(raw);
			if (typeof s === 'number') return s;
			text = s;
			break;
		}
		case 'date': {
			const v = as(VT_FILETIME);
			if (typeof v === 'number') return v;
			text = await dateText(c, v.t === 'ft' ? v.ft : 0n, flags);
			break;
		}
		case 'dpi': {
			const v = as(VT.R8);
			if (typeof v === 'number') return v;
			text = `${Math.round(v.t === 'f' ? v.x : 0)} dpi`;
			break;
		}
		default: {
			const v = as(d.fmt === 'perceived' ? VT.I4 : VT.UI8);
			if (typeof v === 'number') return v;
			const n = intOf(v);
			switch (d.fmt) {
				case 'size':
					text = flags & PDFF_ALWAYSKB ? kbText(n) : formatByteSize(n);
					break;
				case 'number':
					text = await numberText(c, n);
					break;
				case 'duration': {
					// 100-nanosecond units
					const s = Number(n / 10_000_000n);
					text = `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
					break;
				}
				case 'rating':
					text = ratingText(Number(n));
					break;
				case 'attributes':
					text = ATTRIBUTE_LETTERS.filter(([bit]) => (Number(n) & bit) !== 0)
						.map(([, l]) => l)
						.join('');
					break;
				case 'perceived':
					text = PERCEIVED.get(Number(n)) ?? n.toString();
					break;
				case 'pixels':
					text = `${n} pixels`;
					break;
				case 'kbps':
					text = `${n / 1000n}kbps`;
					break;
				default:
					text = n.toString();
			}
		}
	}
	if (flags & PDFF_PREFIXNAME && d.display) text = `${d.display}: ${text}`;
	return text;
};

// ---------------------------------------------------------------------------
// IPropertyDescription and IPropertyDescriptionList

const putTaskStr = async (c: CoverageCall, out: number, s: string): Promise<number> => {
	if (out === 0) return E_INVALIDARG;
	const p = await taskStr(c, s);
	c.mem.writeU32(out, p);
	return p !== 0 ? S_OK : E_OUTOFMEMORY;
};
const putU32 = (c: CoverageCall, out: number, v: number): void => {
	if (out === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, v >>> 0);
	c.ret(S_OK);
};

const SORT_LABELS: Record<number, [string, string]> = {
	0: ['Ascending', 'Descending'],
	1: ['A on top', 'Z on top'],
	2: ['Lowest on top', 'Highest on top'],
	3: ['Smallest on top', 'Largest on top'],
	4: ['Oldest on top', 'Newest on top'],
};

// a canonical value has the property's type; strings are non-empty
const isCanonical = (d: PropDesc, c: CoverageCall, p: number): boolean => {
	const vt = c.mem.readU16(p);
	if (vt === VT.EMPTY) return true;
	if (vt !== d.vt) return false;
	const v = readPv(c, p);
	if (v === null) return false;
	if (v.t === 's') return v.s.length > 0;
	if (v.t === 'vec') return v.items.length > 0 && v.items.every((e) => e.t !== 's' || e.s.length > 0);
	return true;
};

const descClass = new ComClass<PropDesc>(
	'PropsysPropertyDescription',
	[IID_IPROPERTYDESCRIPTION],
	[
		{
			name: 'GetPropertyKey',
			argc: 1,
			fn: (c, _s, d) => {
				const out = c.arg(1);
				if (out === 0) return c.ret(E_INVALIDARG);
				writeGuid(c.mem, out, d.fmtid);
				c.mem.writeU32(out + 16, d.pid);
				c.ret(S_OK);
			},
		},
		{ name: 'GetCanonicalName', argc: 1, fn: async (c, _s, d) => c.ret(await putTaskStr(c, c.arg(1), d.name)) },
		{
			name: 'GetPropertyType',
			argc: 1,
			fn: (c, _s, d) => {
				if (c.arg(1) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU16(c.arg(1), d.vt);
				c.ret(S_OK);
			},
		},
		{
			name: 'GetDisplayName',
			argc: 1,
			fn: async (c, _s, d) => {
				if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
				c.ret(d.display ? await putTaskStr(c, c.arg(1), d.display) : E_FAIL);
			},
		},
		{
			name: 'GetEditInvitation',
			argc: 1,
			fn: async (c, _s, d) => {
				if (c.arg(1) !== 0) c.mem.writeU32(c.arg(1), 0);
				c.ret(d.invite ? await putTaskStr(c, c.arg(1), d.invite) : E_FAIL);
			},
		},
		{ name: 'GetTypeFlags', argc: 2, fn: (c, _s, d) => putU32(c, c.arg(2), d.typeFlags & c.arg(1)) },
		{ name: 'GetViewFlags', argc: 1, fn: (c, _s, d) => putU32(c, c.arg(1), d.viewFlags) },
		{ name: 'GetDefaultColumnWidth', argc: 1, fn: (c, _s, d) => putU32(c, c.arg(1), d.width) },
		{
			name: 'GetDisplayType',
			argc: 1,
			fn: (c, _s, d) =>
				putU32(
					c,
					c.arg(1),
					d.fmt === 'date'
						? PDDT_DATETIME
						: d.fmt === 'rating' || d.fmt === 'perceived'
							? PDDT_ENUMERATED
							: d.fmt === 'string'
								? PDDT_STRING
								: PDDT_NUMBER
				),
		},
		{ name: 'GetColumnState', argc: 1, fn: (c, _s, d) => putU32(c, c.arg(1), d.colState) },
		{ name: 'GetGroupingRange', argc: 1, fn: (c, _s, d) => putU32(c, c.arg(1), d.grouping) },
		{ name: 'GetRelativeDescriptionType', argc: 1, fn: (c, _s, d) => putU32(c, c.arg(1), d.relType) },
		{
			name: 'GetRelativeDescription',
			argc: 4,
			fn: async (c, _s, d) => {
				const [o1, o2] = [c.arg(3), c.arg(4)];
				if (o1 === 0 || o2 === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(o1, 0);
				c.mem.writeU32(o2, 0);
				const a = await formatValue(c, d, c.arg(1), 0);
				if (typeof a === 'number') return c.ret(a);
				const b = await formatValue(c, d, c.arg(2), 0);
				if (typeof b === 'number') return c.ret(b);
				const hr = await putTaskStr(c, o1, a);
				c.ret(hr !== S_OK ? hr : await putTaskStr(c, o2, b));
			},
		},
		{ name: 'GetSortDescription', argc: 1, fn: (c, _s, d) => putU32(c, c.arg(1), d.sortDesc) },
		{
			name: 'GetSortDescriptionLabel',
			argc: 2,
			fn: async (c, _s, d) =>
				c.ret(await putTaskStr(c, c.arg(2), SORT_LABELS[d.sortDesc][c.arg(1) !== 0 ? 1 : 0])),
		},
		{ name: 'GetAggregationType', argc: 1, fn: (c, _s, d) => putU32(c, c.arg(1), d.agg) },
		{
			name: 'GetConditionType',
			argc: 2,
			fn: (c, _s, d) => {
				if (c.arg(1) === 0 || c.arg(2) === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(c.arg(1), d.cond);
				c.mem.writeU32(c.arg(2), d.condOp);
				c.ret(S_OK);
			},
		},
		{
			// none of the properties in the table is enumerated through a type list
			name: 'GetEnumTypeList',
			argc: 2,
			fn: (c) => {
				if (c.arg(2) !== 0) c.mem.writeU32(c.arg(2), 0);
				c.ret(c.arg(2) === 0 ? E_INVALIDARG : E_FAIL);
			},
		},
		{
			name: 'CoerceToCanonicalValue',
			argc: 1,
			fn: async (c, _s, d) => {
				const p = c.arg(1);
				if (p === 0) return c.ret(E_INVALIDARG);
				if (c.mem.readU16(p) === VT.EMPTY) return c.ret(S_OK);
				const hr = await changeType(c, p, p, 0, d.vt);
				if (hr !== S_OK) {
					await clearPv(c, p);
					return c.ret(hr);
				}
				// empty strings and empty string elements are not values
				const v = readPv(c, p);
				if (v?.t === 's' && v.s.length === 0) await clearPv(c, p);
				else if (v?.t === 'vec' && v.items.some((e) => e.t === 's' && e.s.length === 0)) {
					const items = v.items.filter((e) => e.t !== 's' || e.s.length > 0);
					await clearPv(c, p);
					if (items.length > 0) await writePv(c, p, d.vt, { ...v, items });
				}
				c.ret(S_OK);
			},
		},
		{
			name: 'FormatForDisplay',
			argc: 3,
			fn: async (c, _s, d) => {
				const out = c.arg(3);
				if (out === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(out, 0);
				const s = await formatValue(c, d, c.arg(1), c.arg(2));
				c.ret(typeof s === 'number' ? s : await putTaskStr(c, out, s));
			},
		},
		{
			name: 'IsValueCanonical',
			argc: 1,
			fn: (c, _s, d) => c.ret(c.arg(1) !== 0 && isCanonical(d, c, c.arg(1)) ? S_OK : S_FALSE),
		},
	]
);

// a description object for riid in *ppv
const describe = (c: CoverageCall, d: PropDesc, riid: number, ppv: number): number => {
	const iid = riid !== 0 ? readGuid(c.mem, riid) : '';
	if (iid !== IID_IPROPERTYDESCRIPTION && iid !== IID_IUNKNOWN) return E_NOINTERFACE;
	c.mem.writeU32(ppv, descClass.create(c, d));
	return S_OK;
};

const listClass = new ComClass<{ descs: PropDesc[] }>(
	'PropsysPropertyDescriptionList',
	[IID_IPROPERTYDESCRIPTIONLIST],
	[
		{ name: 'GetCount', argc: 1, fn: (c, _s, st) => putU32(c, c.arg(1), st.descs.length) },
		{
			name: 'GetAt',
			argc: 3,
			fn: (c, _s, st) => {
				const [i, riid, ppv] = [c.arg(1), c.arg(2), c.arg(3)];
				if (ppv === 0) return c.ret(E_INVALIDARG);
				c.mem.writeU32(ppv, 0);
				if (i >= st.descs.length) return c.ret(E_INVALIDARG);
				c.ret(describe(c, st.descs[i], riid, ppv));
			},
		},
	]
);

def(PS, 'PSGetPropertyDescription', 3, (c) => {
	const [pkey, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppv, 0);
	if (pkey === 0) return c.ret(E_INVALIDARG);
	const d = lookupKey(c, pkey);
	c.ret(d ? describe(c, d, riid, ppv) : TYPE_E_ELEMENTNOTFOUND);
});

// "prop:System.A;~System.B": the view modifiers in front of a name do not change which
// property it is, and names the schema does not know are left out of the list
export const parsePropList = (s: string): PropDesc[] => {
	const body = s.replace(/^\s*prop:/i, '');
	const out: PropDesc[] = [];
	for (const raw of body.split(';')) {
		const name = raw.trim().replace(/^[~*!#?^+\-\s]+/, '');
		const d = name ? BY_NAME.get(name.toLowerCase()) : undefined;
		if (d) out.push(d);
	}
	return out;
};
def(PS, 'PSGetPropertyDescriptionListFromString', 3, (c) => {
	const [psz, riid, ppv] = [c.arg(0), c.arg(1), c.arg(2)];
	if (ppv === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(ppv, 0);
	if (psz === 0) return c.ret(E_INVALIDARG);
	const iid = riid !== 0 ? readGuid(c.mem, riid) : '';
	if (iid !== IID_IPROPERTYDESCRIPTIONLIST && iid !== IID_IUNKNOWN) return c.ret(E_NOINTERFACE);
	c.mem.writeU32(ppv, listClass.create(c, { descs: parsePropList(c.str(psz, true, 0x8000)) }));
	c.ret(S_OK);
});

// PSFormatForDisplay(key, propvar, flags, buffer, cch)
def(PS, 'PSFormatForDisplay', 5, async (c) => {
	const [pkey, pv, flags, buf, cch] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3), c.arg(4)];
	if (buf === 0 || cch === 0 || pkey === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU16(buf, 0);
	const d = lookupKey(c, pkey);
	if (!d) return c.ret(TYPE_E_ELEMENTNOTFOUND);
	const s = await formatValue(c, d, pv, flags);
	if (typeof s === 'number') return c.ret(s);
	c.putStr(buf, s, cch, true);
	c.ret(s.length < cch ? S_OK : STRSAFE_E_INSUFFICIENT_BUFFER);
});
def(PS, 'PSFormatForDisplayAlloc', 4, async (c) => {
	const [pkey, pv, flags, out] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (out === 0 || pkey === 0) return c.ret(E_INVALIDARG);
	c.mem.writeU32(out, 0);
	const d = lookupKey(c, pkey);
	if (!d) return c.ret(TYPE_E_ELEMENTNOTFOUND);
	const s = await formatValue(c, d, pv, flags);
	c.ret(typeof s === 'number' ? s : await putTaskStr(c, out, s));
});

// ---------------------------------------------------------------------------
// serialized property storage: blocks of [size, 'SPS1', FMTID, values..., 0], ended
// by a zero size; an integer-named value is [size, pid, reserved byte, typed value]
// and a typed value is [vt u16, padding u16, data] with UTF-16 strings throughout

const SPS_VERSION = 0x5350_5331;
const FMTID_NAMED = '{D5CDD505-2E9C-101B-9397-08002B2CF9AE}';

const align4 = (n: number): number => (n + 3) & ~3;

class SpsReader {
	constructor(
		private readonly b: Uint8Array,
		private readonly dv: DataView,
		public off: number,
		private readonly end: number
	) {}

	need(n: number): boolean {
		return this.off + n <= this.end;
	}
	u32(): number {
		const v = this.dv.getUint32(this.off, true);
		this.off += 4;
		return v;
	}
	utf16(bytes: number): string {
		let s = '';
		for (let i = 0; i + 1 < bytes; i += 2) s += String.fromCharCode(this.dv.getUint16(this.off + i, true));
		this.off += align4(bytes);
		return s.replace(/\0.*$/s, '');
	}

	// one element of type vt; scalars in a vector are packed
	elem(vt: number, packed: boolean): PV | null {
		const dv = this.dv;
		const o = this.off;
		const size = elemSize(vt);
		switch (vt) {
			case VT_LPWSTR: {
				if (!this.need(4)) return null;
				const n = this.u32();
				if (!this.need(n * 2)) return null;
				return { t: 's', s: this.utf16(n * 2) };
			}
			case VT_LPSTR:
			case VT.BSTR: {
				if (!this.need(4)) return null;
				const n = this.u32();
				if (!this.need(n)) return null;
				return { t: 's', s: this.utf16(n) };
			}
			case VT_CLSID:
				if (!this.need(16)) return null;
				this.off += 16;
				return { t: 'clsid', g: this.b.slice(o, o + 16) };
			case VT_BLOB: {
				if (!this.need(4)) return null;
				const n = this.u32();
				if (!this.need(n)) return null;
				const bytes = this.b.slice(this.off, this.off + n);
				this.off += align4(n);
				return { t: 'blob', bytes };
			}
			case VT.VARIANT:
				return this.typed();
		}
		if (size === 0 || size > 8 || !this.need(size)) return null;
		this.off += packed ? size : align4(size);
		const u64 = (): bigint => dv.getBigUint64(o, true);
		const int = (n: number | bigint): PV => ({ t: 'd', vt, d: dec(BigInt(n)) });
		switch (vt) {
			case VT.I1:
				return int(dv.getInt8(o));
			case VT.UI1:
				return int(dv.getUint8(o));
			case VT.I2:
				return int(dv.getInt16(o, true));
			case VT.UI2:
				return int(dv.getUint16(o, true));
			case VT.BOOL:
				return int(dv.getInt16(o, true) !== 0 ? -1 : 0);
			case VT.I4:
			case VT.INT:
			case VT.ERROR:
				return int(dv.getInt32(o, true));
			case VT.UI4:
			case VT.UINT:
				return int(dv.getUint32(o, true));
			case VT.R4:
				return { t: 'f', vt, x: dv.getFloat32(o, true) };
			case VT.R8:
			case VT.DATE:
				return { t: 'f', vt, x: dv.getFloat64(o, true) };
			case VT.I8:
				return int(BigInt.asIntN(64, u64()));
			case VT.UI8:
				return int(u64());
			case VT.CY:
				return { t: 'd', vt, d: dec(BigInt.asIntN(64, u64()), 4) };
			case VT_FILETIME:
				return { t: 'ft', ft: u64() };
			default:
				return null;
		}
	}

	// a TypedPropertyValue, kept with its own type
	typed(): { t: 'var'; vt: number; v: PV } | null {
		if (!this.need(4)) return null;
		const vt = this.dv.getUint16(this.off, true);
		this.off += 4;
		if (vt === VT.EMPTY || vt === VT.NULL) return { t: 'var', vt, v: { t: vt === VT.EMPTY ? 'empty' : 'null' } };
		if (vt & VT_VECTOR) {
			const ev = vt & 0xfff;
			if (!this.need(4)) return null;
			const n = this.u32();
			if (n > 0x10_0000) return null;
			const packed = ev !== VT.VARIANT && elemSize(ev) > 0 && elemSize(ev) < 4;
			const items: PV[] = [];
			for (let i = 0; i < n; i++) {
				const e = this.elem(ev, packed);
				if (e === null) return null;
				items.push(e);
			}
			this.off = align4(this.off);
			return { t: 'var', vt, v: { t: 'vec', vt: ev, items } };
		}
		const v = this.elem(vt, false);
		return v === null ? null : { t: 'var', vt, v };
	}
}

// finds fmtid/pid in a serialized storage: the typed value, null when absent, or an HRESULT
export const findSerialized = (b: Uint8Array, fmtid: string, pid: number): { vt: number; v: PV } | null | number => {
	const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
	let off = 0;
	while (off + 4 <= b.length) {
		const size = dv.getUint32(off, true);
		if (size === 0) return null;
		if (size < 24 || off + size > b.length || dv.getUint32(off + 4, true) !== SPS_VERSION) return E_INVALIDARG;
		const id = guidText(b.subarray(off + 8, off + 24));
		if (id === fmtid.toUpperCase() && id !== FMTID_NAMED) {
			let p = off + 24;
			const end = off + size;
			while (p + 4 <= end) {
				const vsize = dv.getUint32(p, true);
				if (vsize === 0) break;
				if (vsize < 9 || p + vsize > end) return E_INVALIDARG;
				if (dv.getUint32(p + 4, true) === pid >>> 0) {
					const r = new SpsReader(b, dv, p + 9, p + vsize).typed();
					return r === null ? E_INVALIDARG : { vt: r.vt, v: r.v };
				}
				p += vsize;
			}
		}
		off += size;
	}
	return null;
};

// PSGetPropertyFromPropertyStorage(psps, cb, key, ppropvar): VT_EMPTY when the key is absent
def(PS, 'PSGetPropertyFromPropertyStorage', 4, async (c) => {
	const [psps, cb, pkey, out] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (out === 0 || pkey === 0 || (psps === 0 && cb !== 0)) return c.ret(E_INVALIDARG);
	c.mem.zero(out, 16);
	const bytes = cb > 0 ? c.mem.readBytes(psps, cb).slice() : new Uint8Array(0);
	const r = findSerialized(bytes, readGuid(c.mem, pkey), c.mem.readU32(pkey + 16));
	if (typeof r === 'number') return c.ret(r);
	if (r === null) return c.ret(S_OK);
	c.ret(await writePv(c, out, r.vt, r.v));
});
