import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { GuestMemory } = await import('./memory.ts');
const { X86Cpu } = await import('./cpu.ts');
const { HleImportRegistry } = await import('./peLoader.ts');
const { NtKernel } = await import('../ntoskrnl.ts');
const { Win32HleSubsystem } = await import('./win32Hle.ts');
await import('./apiCoverage.ts');
const { writeGuid } = await import('./apiCoverageCore.ts');

const enc = new TextEncoder();
const dec = new TextDecoder();

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/', '/home', '/home/user']);
	const ensureParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		let cur = '';
		for (let i = 0; i < parts.length - 1; i++) {
			cur += '/' + parts[i];
			dirs.add(cur);
		}
	};
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	return {
		async readFile(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return dec.decode(b);
		},
		async writeFile(p, d) {
			ensureParents(p);
			files.set(p, enc.encode(d));
		},
		async readFileBytes(p) {
			const b = files.get(p);
			if (!b) throw enoent(p);
			return new Uint8Array(b);
		},
		async writeFileBytes(p, d) {
			ensureParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			const prefix = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const d of dirs) if (d !== p && d.startsWith(prefix)) names.add(d.slice(prefix.length).split('/')[0]);
			for (const f of files.keys()) if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split('/')[0]);
			return [...names].filter(Boolean);
		},
		async mkdir(p, o) {
			if (o?.recursive) ensureParents(p + '/x');
			dirs.add(p);
		},
		async rename(a, b) {
			if (files.has(a)) {
				files.set(b, files.get(a));
				files.delete(a);
			}
		},
		async rm(p) {
			files.delete(p);
			dirs.delete(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
			throw enoent(p);
		},
	};
}

async function createSubsystem() {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 18, true);
	const stackTop = (stackBase + (1 << 18) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function call(dll, fn, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		assert.equal((cpu.esp - espBefore - 4) >>> 0, args.length * 4, `${fn} pops its frame`);
		return cpu.eax >>> 0;
	}
	async function callThunk(thunk, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, thunk);
		assert.equal(cpu.eip >>> 0, 0xdead_beef);
		assert.equal((cpu.esp - espBefore - 4) >>> 0, args.length * 4, 'method pops its frame');
		return cpu.eax >>> 0;
	}
	const comCall = (obj, slot, args = []) => callThunk(mem.readU32(mem.readU32(obj) + slot * 4), [obj, ...args]);
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	const ps = (fn, args) => call('propsys.dll', fn, args);
	// PROPVARIANT builders
	const pv = (vt, lo = 0, hi = 0) => {
		const p = mem.heapAlloc(16, true);
		mem.writeU16(p, vt);
		mem.writeU32(p + 8, lo >>> 0);
		mem.writeU32(p + 12, hi >>> 0);
		return p;
	};
	const pvStr = (s) => pv(VT_LPWSTR, strW(s));
	const pv64 = (vt, v) => {
		const p = pv(vt);
		mem.writeU64(p + 8, BigInt.asUintN(64, BigInt(v)));
		return p;
	};
	const pvVec = (strings) => {
		const arr = mem.heapAlloc(strings.length * 4, true);
		strings.forEach((s, i) => mem.writeU32(arr + i * 4, strW(s)));
		return pv(VT_VECTOR | VT_LPWSTR, strings.length, arr);
	};
	const bstr = (s) => {
		const p = mem.heapAlloc(4 + s.length * 2 + 2, true);
		mem.writeU32(p, s.length * 2);
		mem.writeWString(p + 4, s, s.length + 1);
		return p + 4;
	};
	const wstrAt = (pp) => mem.readWString(mem.readU32(pp));
	const out = (n = 16) => mem.heapAlloc(n, true);
	const key = (guid, pid) => {
		const p = mem.heapAlloc(20, true);
		writeGuid(mem, p, guid);
		mem.writeU32(p + 16, pid);
		return p;
	};
	const iid = (guid) => {
		const p = mem.heapAlloc(16, true);
		writeGuid(mem, p, guid);
		return p;
	};
	return { mem, call, ps, comCall, strW, pv, pvStr, pv64, pvVec, bstr, wstrAt, out, key, iid };
}

const VT_I4 = 3;
const VT_BSTR = 8;
const VT_BOOL = 11;
const VT_UI4 = 19;
const VT_I8 = 20;
const VT_UI8 = 21;
const VT_DATE = 7;
const VT_UI1 = 17;
const VT_LPWSTR = 31;
const VT_FILETIME = 64;
const VT_CLSID = 72;
const VT_VECTOR = 0x1000;
const VT_ARRAY = 0x2000;
const DISP_E_TYPEMISMATCH = 0x8002_0005;
const TYPE_E_TYPEMISMATCH = 0x8002_8ca0;
const TYPE_E_ELEMENTNOTFOUND = 0x8002_802b;
const HR_OVERFLOW = 0x8007_0216;
const FMTID_STORAGE = '{B725F130-47EF-101A-A5F1-02608C9EEBAC}';
const FMTID_SUMMARY = '{F29F85E0-4FF9-1068-AB91-08002B27B3D9}';
const IID_IPropertyDescription = '{6F79D558-3E96-4549-A1D1-7D75D2288814}';
const IID_IPropertyDescriptionList = '{1F9FC1D0-C39B-4B26-817F-011967D3440E}';
// 2026-12-11 15:04:05.250 UTC
const FT = BigInt(Date.UTC(2026, 11, 11, 15, 4, 5, 250)) * 10000n + 116444736000000000n;

test('propsys: PropVariantChangeType coercions and result codes', async () => {
	const { mem, ps, pv, pvStr, pv64, pvVec, out } = await createSubsystem();
	const d = out();
	assert.equal(await ps('PropVariantChangeType', [d, pv(VT_I4, 42), 0, VT_LPWSTR]), 0);
	assert.equal(mem.readU16(d), VT_LPWSTR);
	assert.equal(mem.readWString(mem.readU32(d + 8)), '42');
	assert.equal(await ps('PropVariantChangeType', [d, pvStr(' 123 '), 0, VT_I4]), 0);
	assert.deepEqual([mem.readU16(d), mem.readI32(d + 8)], [VT_I4, 123]);
	assert.equal(await ps('PropVariantChangeType', [d, pvStr('abc'), 0, VT_I4]), DISP_E_TYPEMISMATCH);
	assert.equal(mem.readU16(d), 0, 'a failed change leaves VT_EMPTY');
	assert.equal(await ps('PropVariantChangeType', [d, pv(VT_UI4, 0xffff_ffff), 0, VT_I4]), HR_OVERFLOW);
	assert.equal(await ps('PropVariantChangeType', [d, pv64(VT_FILETIME, FT), 0, VT_I4]), TYPE_E_TYPEMISMATCH);
	assert.equal(await ps('PropVariantChangeType', [d, pvVec(['a']), 0, VT_I4]), TYPE_E_TYPEMISMATCH);

	// FILETIME <-> its string form
	assert.equal(await ps('PropVariantChangeType', [d, pv64(VT_FILETIME, FT), 0, VT_LPWSTR]), 0);
	assert.equal(mem.readWString(mem.readU32(d + 8)), '2026/12/11:15:04:05.250');
	assert.equal(await ps('PropVariantChangeType', [d, d, 0, VT_FILETIME]), 0, 'in place');
	assert.deepEqual([mem.readU16(d), mem.readU64(d + 8)], [VT_FILETIME, FT]);
	assert.equal(await ps('PropVariantChangeType', [d, d, 0, VT_DATE]), 0);
	assert.ok(Math.abs(mem.readF64(d + 8) - (46367 + (15 * 3600 + 4 * 60 + 5.25) / 86400)) < 1e-9);

	// booleans: -1/0 by default, True/False with PVCHF_ALPHABOOL
	assert.equal(await ps('PropVariantChangeType', [d, pv(VT_BOOL, 0xffff), 0, VT_LPWSTR]), 0);
	assert.equal(mem.readWString(mem.readU32(d + 8)), '-1');
	assert.equal(await ps('PropVariantChangeType', [d, pv(VT_BOOL, 0xffff), 2, VT_LPWSTR]), 0);
	assert.equal(mem.readWString(mem.readU32(d + 8)), 'True');

	// hex strings unless PVCHF_NOHEXSTRING
	assert.equal(await ps('PropVariantChangeType', [d, pvStr('0x1F'), 0, VT_I4]), 0);
	assert.equal(mem.readI32(d + 8), 31);
	assert.equal(await ps('PropVariantChangeType', [d, pvStr('0x1F'), 0x10, VT_I4]), DISP_E_TYPEMISMATCH);

	// vectors join with "; ", a scalar becomes a one-element vector
	assert.equal(await ps('PropVariantChangeType', [d, pvVec(['a', 'b']), 0, VT_LPWSTR]), 0);
	assert.equal(mem.readWString(mem.readU32(d + 8)), 'a; b');
	assert.equal(await ps('PropVariantChangeType', [d, pv(VT_I4, 7), 0, VT_VECTOR | VT_LPWSTR]), 0);
	assert.equal(mem.readU32(d + 8), 1);
	assert.equal(mem.readWString(mem.readU32(mem.readU32(d + 12))), '7');

	// CLSID <-> string
	const g = '{6F79D558-3E96-4549-A1D1-7D75D2288814}';
	assert.equal(await ps('PropVariantChangeType', [d, pvStr(g), 0, VT_CLSID]), 0);
	assert.equal(mem.readU16(d), VT_CLSID);
	assert.equal(mem.readU32(mem.readU32(d + 8)), 0x6f79d558);
	assert.equal(await ps('PropVariantChangeType', [d, d, 0, VT_LPWSTR]), 0);
	assert.equal(mem.readWString(mem.readU32(d + 8)), g);
	assert.equal(await ps('PropVariantChangeType', [0, d, 0, VT_I4]), 0x8007_0057);
});

test('propsys: PropVariantCompareEx and VariantCompare', async () => {
	const { ps, pv, pvStr, pv64, bstr } = await createSubsystem();
	const cmp = async (a, b, unit = 0, flags = 0) => (await ps('PropVariantCompareEx', [a, b, unit, flags])) | 0;
	assert.equal(await cmp(pv(0), pv(VT_I4, 1)), -1, 'VT_EMPTY sorts first');
	assert.equal(await cmp(pv(0), pv(VT_I4, 1), 0, 1), 1, 'PVCF_TREATEMPTYASGREATERTHAN');
	assert.equal(await cmp(pv(0), pv(0)), 0);
	assert.equal(await cmp(pvStr('abc'), pvStr('ABC')), 0, 'case-insensitive by default');
	assert.equal(await cmp(pvStr('abc'), pvStr('ABC'), 0, 4), 1, 'PVCF_USESTRCMPC is ordinal');
	assert.equal(await cmp(pvStr('apple'), pvStr('Banana')), -1);
	assert.equal(await cmp(pvStr('file2'), pvStr('file10'), 0, 0x20), -1, 'digits as numbers');
	assert.equal(await cmp(pv(VT_I4, 10), pvStr('9')), 1, 'second value coerced to the first type');
	assert.equal(await cmp(pv(VT_I4, -5), pv(VT_UI4, 3)), -1);
	assert.equal(await cmp(pv(VT_BOOL, 0), pv(VT_BOOL, 0xffff)), -1, 'FALSE before TRUE');
	const later = FT + 3600n * 10_000_000n;
	assert.equal(await cmp(pv64(VT_FILETIME, FT), pv64(VT_FILETIME, later)), -1);
	assert.equal(await cmp(pv64(VT_FILETIME, FT), pv64(VT_FILETIME, later), 4), 0, 'PVCU_DAY');
	assert.equal(await cmp(pv64(VT_FILETIME, FT), pv64(VT_FILETIME, FT + 5000n)), -1);
	assert.equal(await cmp(pv64(VT_FILETIME, FT), pv64(VT_FILETIME, FT + 5000n), 1), 0, 'PVCU_SECOND');
	assert.equal((await ps('VariantCompare', [pv(VT_BSTR, bstr('b')), pv(VT_BSTR, bstr('a'))])) | 0, 1);
	assert.equal((await ps('VariantCompare', [pv(VT_I4, 4), pv(VT_I4, 4)])) | 0, 0);
});

test('propsys: scalar extractors and *WithDefault forms', async () => {
	const { mem, ps, pv, pvStr, pv64, bstr, out } = await createSubsystem();
	assert.equal(await ps('PropVariantToInt32WithDefault', [pv(0), 77]), 77);
	assert.equal(await ps('PropVariantToInt32WithDefault', [pvStr('x'), 77]), 77);
	assert.equal(await ps('PropVariantToInt32WithDefault', [pv(VT_I4, -5), 77]) | 0, -5);
	assert.equal(await ps('PropVariantToInt32WithDefault', [pv(VT_UI4, 0x8000_0000), 77]), 77, 'overflow');
	assert.equal(await ps('PropVariantToUInt32WithDefault', [pvStr('4000000000'), 1]), 4_000_000_000);
	assert.equal(await ps('VariantToInt32WithDefault', [pv(VT_BSTR, bstr('12')), 3]), 12);
	assert.equal(await ps('VariantToBooleanWithDefault', [pv(VT_BSTR, bstr('true')), 0]), 1);
	assert.equal(await ps('VariantToBooleanWithDefault', [pv(VT_I4, 0), 1]), 0);
	assert.equal(await ps('VariantToBooleanWithDefault', [pv(0), 1]), 1);

	const q = out(8);
	assert.equal(await ps('PropVariantToInt64', [pvStr('-9000000000'), q]), 0);
	assert.equal(BigInt.asIntN(64, mem.readU64(q)), -9_000_000_000n);
	assert.equal(await ps('PropVariantToUInt64', [pv(VT_I4, -1), q]), HR_OVERFLOW);
	assert.equal(mem.readU64(q), 0n);
	assert.equal(await ps('PropVariantToUInt64', [pv64(VT_UI8, 2n ** 63n), q]), 0);
	assert.equal(mem.readU64(q), 2n ** 63n);
	assert.equal(await ps('VariantToUInt64', [pv(VT_BSTR, bstr('42')), q]), 0);
	assert.equal(mem.readU64(q), 42n);
	assert.equal(await ps('PropVariantToInt64', [pv64(VT_FILETIME, FT), q]), TYPE_E_TYPEMISMATCH);

	// strings returned in place only for VT_LPWSTR and VT_BSTR
	const s = pvStr('hi');
	const def = mem.heapAlloc(4, true);
	assert.equal(await ps('PropVariantToStringWithDefault', [s, def]), mem.readU32(s + 8));
	assert.equal(await ps('PropVariantToStringWithDefault', [pv(VT_I4, 5), def]), def);
	const empty = await ps('PropVariantToStringWithDefault', [pv(VT_BSTR, 0), def]);
	assert.ok(empty !== def && mem.readU16(empty) === 0, 'NULL BSTR gives L""');
	const b = bstr('x');
	assert.equal(await ps('VariantToStringWithDefault', [pv(VT_BSTR, b), def]), b);
	assert.equal(await ps('VariantToStringWithDefault', [pv(VT_I4, 1), def]), def);
});

test('propsys: string allocators, STRRET and VARIANT conversions', async () => {
	const { mem, ps, pv, pvStr, pv64, pvVec, bstr, wstrAt, out } = await createSubsystem();
	const pp = out(8);
	assert.equal(await ps('VariantToStringAlloc', [pv(VT_I4, -12), pp]), 0);
	assert.equal(wstrAt(pp), '-12');
	assert.equal(await ps('VariantToStringAlloc', [pv(0), pp]), 0);
	assert.equal(wstrAt(pp), '');
	assert.equal(await ps('VariantToStringAlloc', [pv(1), pp]), DISP_E_TYPEMISMATCH);
	assert.equal(mem.readU32(pp), 0);

	const sr = out(264);
	assert.equal(await ps('PropVariantToStrRet', [pv64(VT_UI8, 1234567890123n), sr]), 0);
	assert.equal(mem.readU32(sr), 0, 'STRRET_WSTR');
	assert.equal(mem.readWString(mem.readU32(sr + 4)), '1234567890123');

	const cnt = out(4);
	assert.equal(await ps('PropVariantToStringVectorAlloc', [pvVec(['x', 'yy', 'zzz']), pp, cnt]), 0);
	assert.equal(mem.readU32(cnt), 3);
	const arr = mem.readU32(pp);
	assert.deepEqual([0, 1, 2].map((i) => mem.readWString(mem.readU32(arr + i * 4))), ['x', 'yy', 'zzz']);
	assert.equal(await ps('PropVariantToStringVectorAlloc', [pv(0), pp, cnt]), 0);
	assert.deepEqual([mem.readU32(pp), mem.readU32(cnt)], [0, 0]);

	// PROPVARIANT -> VARIANT
	const v = out();
	assert.equal(await ps('PropVariantToVariant', [pvStr('text'), v]), 0);
	assert.equal(mem.readU16(v), VT_BSTR);
	assert.equal(mem.readWString(mem.readU32(v + 8)), 'text');
	assert.equal(mem.readU32(mem.readU32(v + 8) - 4), 8, 'BSTR length prefix');
	assert.equal(await ps('PropVariantToVariant', [pvVec(['a', 'b']), v]), 0);
	assert.equal(mem.readU16(v), VT_ARRAY | VT_BSTR);
	const psa = mem.readU32(v + 8);
	assert.deepEqual([mem.readU16(psa), mem.readU32(psa + 4), mem.readU32(psa + 16)], [1, 4, 2]);
	assert.equal(mem.readWString(mem.readU32(mem.readU32(psa + 12) + 4)), 'b');
	assert.equal(await ps('PropVariantToVariant', [pv64(VT_FILETIME, FT), v]), 0);
	assert.equal(mem.readU16(v), VT_DATE);
	assert.equal(await ps('PropVariantToVariant', [pv(VT_I4, 9), v]), 0);
	assert.deepEqual([mem.readU16(v), mem.readU32(v + 8)], [VT_I4, 9]);

	// VARIANT -> PROPVARIANT dereferences VT_BYREF
	const inner = mem.heapAlloc(4, true);
	mem.writeU32(inner, 31337);
	const p = out();
	assert.equal(await ps('VariantToPropVariant', [pv(0x4000 | VT_I4, inner), p]), 0);
	assert.deepEqual([mem.readU16(p), mem.readU32(p + 8)], [VT_I4, 31337]);
	assert.equal(await ps('VariantToPropVariant', [pv(VT_BSTR, bstr('q')), p]), 0);
	assert.equal(mem.readU16(p), VT_BSTR);
	assert.equal(mem.readWString(mem.readU32(p + 8)), 'q');

	// InitVariantFromBuffer: VT_ARRAY|VT_UI1 over a copy of the bytes
	const src = mem.heapAlloc(5, true);
	mem.writeBytes(src, new Uint8Array([1, 2, 3, 4, 5]));
	assert.equal(await ps('InitVariantFromBuffer', [src, 5, v]), 0);
	assert.equal(mem.readU16(v), VT_ARRAY | VT_UI1);
	const ba = mem.readU32(v + 8);
	assert.deepEqual([mem.readU16(ba), mem.readU32(ba + 4), mem.readU32(ba + 16)], [1, 1, 5]);
	assert.deepEqual([...mem.readBytes(mem.readU32(ba + 12), 5)], [1, 2, 3, 4, 5]);
	assert.equal(await ps('VariantToStringAlloc', [v, pp]), 0);
	assert.equal(wstrAt(pp), '1; 2; 3; 4; 5');
});

test('propsys: property descriptions and lists', async () => {
	const { mem, ps, comCall, strW, pv, pvStr, pv64, key, iid, out, wstrAt } = await createSubsystem();
	const pp = out(8);
	assert.equal(await ps('PSGetPropertyDescription', [key(FMTID_STORAGE, 99), iid(IID_IPropertyDescription), pp]), TYPE_E_ELEMENTNOTFOUND);
	assert.equal(mem.readU32(pp), 0);
	assert.equal(
		await ps('PSGetPropertyDescription', [key(FMTID_STORAGE, 12), iid('{00000000-0000-0000-0000-000000000001}'), pp]),
		0x8000_4002
	);
	assert.equal(await ps('PSGetPropertyDescription', [key(FMTID_STORAGE, 12), iid(IID_IPropertyDescription), pp]), 0);
	const desc = mem.readU32(pp);
	const s = out(8);
	assert.equal(await comCall(desc, 4, [s]), 0);
	assert.equal(wstrAt(s), 'System.Size');
	assert.equal(await comCall(desc, 6, [s]), 0);
	assert.equal(wstrAt(s), 'Size');
	assert.equal(await comCall(desc, 5, [s]), 0);
	assert.equal(mem.readU16(s), VT_UI8);
	const k = out(20);
	assert.equal(await comCall(desc, 3, [k]), 0);
	assert.equal(mem.readU32(k), 0xb725f130);
	assert.equal(mem.readU32(k + 16), 12);
	assert.equal(await comCall(desc, 11, [s]), 0);
	assert.equal(mem.readU32(s), 1, 'PDDT_NUMBER');
	assert.equal(await comCall(desc, 8, [0x8000_0000, s]), 0);
	assert.equal(mem.readU32(s), 0x8000_0000, 'PDTF_ISSYSTEMPROPERTY');
	assert.equal(await comCall(desc, 18, [s]), 0);
	assert.equal(mem.readU32(s), 2, 'PDAT_SUM');
	assert.equal(await comCall(desc, 17, [1, s]), 0);
	assert.equal(wstrAt(s), 'Largest on top');
	assert.equal(await comCall(desc, 7, [s]), 0x8000_4005, 'no edit invitation');
	assert.equal(await comCall(desc, 22, [pv64(VT_UI8, 1536), 0, s]), 0);
	assert.equal(wstrAt(s), '1.50 KB');
	assert.equal(await comCall(desc, 23, [pv64(VT_UI8, 5)]), 0);
	assert.equal(await comCall(desc, 23, [pvStr('5')]), 1);
	const c = pvStr('100');
	assert.equal(await comCall(desc, 21, [c]), 0);
	assert.deepEqual([mem.readU16(c), mem.readU64(c + 8)], [VT_UI8, 100n]);
	assert.equal(await comCall(desc, 2, []), 0, 'last Release');

	assert.equal(await ps('PSGetPropertyDescription', [key(FMTID_SUMMARY, 2), iid(IID_IPropertyDescription), pp]), 0);
	const title = mem.readU32(pp);
	assert.equal(await comCall(title, 7, [s]), 0);
	assert.equal(wstrAt(s), 'Add a title');
	const blank = pvStr('');
	assert.equal(await comCall(title, 21, [blank]), 0);
	assert.equal(mem.readU16(blank), 0, 'an empty string is no value');

	const list = 'prop:System.ItemNameDisplay;~System.Size;System.NotAProperty;*System.DateModified';
	assert.equal(await ps('PSGetPropertyDescriptionListFromString', [strW(list), iid(IID_IPropertyDescriptionList), pp]), 0);
	const pl = mem.readU32(pp);
	assert.equal(await comCall(pl, 3, [s]), 0);
	assert.equal(mem.readU32(s), 3);
	assert.equal(await comCall(pl, 4, [2, iid(IID_IPropertyDescription), pp]), 0);
	assert.equal(await comCall(mem.readU32(pp), 4, [s]), 0);
	assert.equal(wstrAt(s), 'System.DateModified');
	assert.equal(await comCall(pl, 4, [3, iid(IID_IPropertyDescription), pp]), 0x8007_0057);
	assert.equal(await ps('PSGetPropertyDescriptionListFromString', [strW(list), iid(IID_IPropertyDescription), pp]), 0x8000_4002);
});

test('propsys: PSFormatForDisplay by display type and flags', async () => {
	const { mem, ps, pv, pv64, pvVec, key, out, wstrAt } = await createSubsystem();
	const buf = out(256);
	const fmt = async (k, v, flags = 0, cch = 128) => {
		const hr = await ps('PSFormatForDisplay', [k, v, flags, buf, cch]);
		return [hr, mem.readWString(buf)];
	};
	const size = key(FMTID_STORAGE, 12);
	assert.deepEqual(await fmt(size, pv64(VT_UI8, 12345)), [0, '12.0 KB']);
	assert.deepEqual(await fmt(size, pv64(VT_UI8, 12345), 0x4), [0, '13 KB'], 'PDFF_ALWAYSKB');
	assert.deepEqual(await fmt(size, pv64(VT_UI8, 512), 0x1), [0, 'Size: 512 bytes'], 'PDFF_PREFIXNAME');
	assert.deepEqual(await fmt(size, pv(0)), [0, '']);
	assert.deepEqual(await fmt(key('{64440492-4C8B-11D1-8B70-080036B11A03}', 9), pv(VT_UI4, 75)), [0, '4 Stars']);
	assert.deepEqual(await fmt(key('{64440492-4C8B-11D1-8B70-080036B11A03}', 9), pv(VT_UI4, 1)), [0, '1 Star']);
	assert.deepEqual(await fmt(key('{64440490-4C8B-11D1-8B70-080036B11A03}', 3), pv64(VT_UI8, 2_050_000_000)), [0, '00:03:25']);
	assert.deepEqual(await fmt(key(FMTID_SUMMARY, 4), pvVec(['Ann', 'Bob'])), [0, 'Ann; Bob']);
	assert.deepEqual(await fmt(key(FMTID_SUMMARY, 4), pv(0), 0x800), [0, 'Add an author'], 'PDFF_USEEDITINVITATION');
	assert.deepEqual(await fmt(key(FMTID_STORAGE, 13), pv(VT_UI4, 0x23)), [0, 'RHA']);
	assert.deepEqual(await fmt(key(FMTID_SUMMARY, 14), pv(VT_I4, 1234567)), [0, '1,234,567']);
	const [hr, text] = await fmt(key(FMTID_STORAGE, 14), pv64(VT_FILETIME, FT));
	assert.equal(hr, 0);
	assert.match(text, /^\d{1,2}\/\d{1,2}\/2026 \d{1,2}:\d{2} [AP]M$/);
	const [, dateOnly] = await fmt(key(FMTID_STORAGE, 14), pv64(VT_FILETIME, FT), 0x40);
	assert.match(dateOnly, /^\d{1,2}\/\d{1,2}\/2026$/, 'PDFF_HIDETIME');
	assert.deepEqual(await fmt(size, pv64(VT_FILETIME, FT)), [TYPE_E_TYPEMISMATCH, '']);
	assert.deepEqual(await fmt(size, pv64(VT_UI8, 12345), 0, 4), [0x8007_007a, '12.']);
	assert.deepEqual(await fmt(key(FMTID_STORAGE, 99), pv(VT_I4, 1)), [TYPE_E_ELEMENTNOTFOUND, '']);
	const pp = out(4);
	assert.equal(await ps('PSFormatForDisplayAlloc', [size, pv64(VT_UI8, 1048576), 0, pp]), 0);
	assert.equal(wstrAt(pp), '1.00 MB');
});

test('propsys: PSGetPropertyFromPropertyStorage reads serialized storage', async () => {
	const { mem, ps, key, out } = await createSubsystem();
	const bytes = [];
	const u32 = (v) => bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
	const u16 = (v) => bytes.push(v & 0xff, (v >>> 8) & 0xff);
	const guidBytes = (g) => {
		const m = g.replace(/[{}-]/g, '');
		const le = (s) => s.match(/../g).reverse();
		return [...le(m.slice(0, 8)), ...le(m.slice(8, 12)), ...le(m.slice(12, 16)), ...m.slice(16).match(/../g)].map((x) => parseInt(x, 16));
	};
	const wstr = (s) => {
		const out = [];
		const n = s.length + 1;
		out.push(n & 0xff, (n >>> 8) & 0xff, 0, 0);
		for (const ch of s + '\0') out.push(ch.charCodeAt(0) & 0xff, ch.charCodeAt(0) >> 8);
		while (out.length % 4) out.push(0);
		return out;
	};
	// a storage block of [pid, typed value bytes]
	const block = (fmtid, values) => {
		const start = bytes.length;
		u32(0);
		u32(0x53505331);
		bytes.push(...guidBytes(fmtid));
		for (const [pid, typed] of values) {
			u32(9 + typed.length);
			u32(pid);
			bytes.push(0, ...typed);
		}
		u32(0);
		const size = bytes.length - start;
		bytes.splice(start, 4, size & 0xff, (size >>> 8) & 0xff, 0, 0);
	};
	const typed = (vt, data) => [vt & 0xff, vt >> 8, 0, 0, ...data];
	block(FMTID_STORAGE, [
		[10, typed(VT_LPWSTR, wstr('hello.txt'))],
		[12, typed(VT_UI8, [0, 0x10, 0, 0, 0, 0, 0, 0])],
	]);
	block(FMTID_SUMMARY, [[4, typed(VT_VECTOR | VT_LPWSTR, [2, 0, 0, 0, ...wstr('x'), ...wstr('yz')])]]);
	u32(0);
	const p = mem.heapAlloc(bytes.length, true);
	mem.writeBytes(p, new Uint8Array(bytes));
	const v = out();
	assert.equal(await ps('PSGetPropertyFromPropertyStorage', [p, bytes.length, key(FMTID_STORAGE, 10), v]), 0);
	assert.equal(mem.readU16(v), VT_LPWSTR);
	assert.equal(mem.readWString(mem.readU32(v + 8)), 'hello.txt');
	assert.equal(await ps('PSGetPropertyFromPropertyStorage', [p, bytes.length, key(FMTID_STORAGE, 12), v]), 0);
	assert.deepEqual([mem.readU16(v), mem.readU64(v + 8)], [VT_UI8, 4096n]);
	assert.equal(await ps('PSGetPropertyFromPropertyStorage', [p, bytes.length, key(FMTID_SUMMARY, 4), v]), 0);
	assert.equal(mem.readU16(v), VT_VECTOR | VT_LPWSTR);
	assert.equal(mem.readU32(v + 8), 2);
	assert.equal(mem.readWString(mem.readU32(mem.readU32(v + 12) + 4)), 'yz');
	assert.equal(await ps('PSGetPropertyFromPropertyStorage', [p, bytes.length, key(FMTID_SUMMARY, 2), v]), 0);
	assert.equal(mem.readU16(v), 0, 'absent key gives VT_EMPTY');
	mem.writeU32(p + 4, 0x12345678);
	assert.equal(await ps('PSGetPropertyFromPropertyStorage', [p, bytes.length, key(FMTID_STORAGE, 10), v]), 0x8007_0057);
});
