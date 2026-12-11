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
const { listCoverage } = await import('./apiCoverage.ts');
const { lookupWin32StdcallArgCount } = await import('./win32ApiCatalog.ts');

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
		return { eax: cpu.eax >>> 0, edx: cpu.edx >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	async function callThunk(thunk, args = []) {
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		await win32.dispatch(cpu, thunk);
		assert.equal(cpu.eip >>> 0, 0xdead_beef);
		return cpu.eax >>> 0;
	}
	// method `slot` of a COM object, `this` first
	const comCall = (obj, slot, args = []) => callThunk(mem.readU32(mem.readU32(obj) + slot * 4), [obj, ...args]);
	const strA = (s) => {
		const p = mem.heapAlloc(s.length + 1, true);
		mem.writeCString(p, s, s.length + 1);
		return p;
	};
	const strW = (s) => {
		const p = mem.heapAlloc((s.length + 1) * 2, true);
		mem.writeWString(p, s, s.length + 1);
		return p;
	};
	return { kernel, mem, cpu, win32, imports, call, callThunk, comCall, strA, strW };
}

const OA = 'oleaut32.dll';
const f64 = (x) => {
	const b = new DataView(new ArrayBuffer(8));
	b.setFloat64(0, x, true);
	return [b.getUint32(0, true), b.getUint32(4, true)];
};
const bstrText = (mem, b) => (b === 0 ? null : mem.readWString(b, mem.readU32(b - 4) / 2));

test('oleaut32 coverage: every stdcall entry pops the frame the catalog records', () => {
	const wrong = [];
	for (const e of listCoverage()) {
		if (e.dll !== OA || e.cdecl || e.fn.startsWith('Ordinal#')) continue;
		const want = lookupWin32StdcallArgCount(OA, e.fn);
		if (want !== undefined && want !== e.argc) wrong.push(`${e.fn}: ${e.argc} != ${want}`);
	}
	assert.deepEqual(wrong, []);
});

test('oleaut32 coverage: BSTR vectors copy their elements in and out', async () => {
	const { call, mem, strW } = await createSubsystem();
	const psa = (await call(OA, 'SafeArrayCreateVector', [8, 1, 3])).eax; // VT_BSTR, lbound 1
	assert.ok(psa !== 0);
	assert.equal(mem.readU16(psa + 2) & 0x100, 0x100, 'FADF_BSTR');
	const vt = mem.heapAlloc(4, true);
	assert.equal((await call(OA, 'SafeArrayGetVartype', [psa, vt])).eax, 0);
	assert.equal(mem.readU16(vt), 8);
	const idx = mem.heapAlloc(4, true);
	mem.writeU32(idx, 2);
	const src = (await call(OA, 'SysAllocString', [strW('hello')])).eax;
	assert.equal((await call(OA, 'SafeArrayPutElement', [psa, idx, src])).eax, 0);
	const out = mem.heapAlloc(4, true);
	assert.equal((await call(OA, 'SafeArrayGetElement', [psa, idx, out])).eax, 0);
	const got = mem.readU32(out);
	assert.equal(bstrText(mem, got), 'hello');
	assert.ok(got !== src, 'the element comes back as a fresh BSTR');
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(OA, 'SafeArrayPtrOfIndex', [psa, idx, pp])).eax, 0);
	assert.equal(mem.readU32(pp), mem.readU32(psa + 12) + 4);
	mem.writeU32(idx, 4);
	assert.equal((await call(OA, 'SafeArrayGetElement', [psa, idx, out])).eax, 0x8002000b);
	const ub = mem.heapAlloc(4, true);
	await call(OA, 'Ordinal#19', [psa, 1, ub]);
	assert.equal(mem.readI32(ub), 3);
	// grow to 5 elements, then copy
	const bound = mem.heapAlloc(8, true);
	mem.writeU32(bound, 5);
	mem.writeU32(bound + 4, 1);
	assert.equal((await call(OA, 'SafeArrayRedim', [psa, bound])).eax, 0);
	await call(OA, 'SafeArrayGetUBound', [psa, 1, ub]);
	assert.equal(mem.readI32(ub), 5);
	assert.equal((await call(OA, 'SafeArrayCopy', [psa, pp])).eax, 0);
	const copy = mem.readU32(pp);
	mem.writeU32(idx, 2);
	await call(OA, 'SafeArrayGetElement', [copy, idx, out]);
	assert.equal(bstrText(mem, mem.readU32(out)), 'hello');
	// a locked array refuses to drop its data
	assert.equal((await call(OA, 'SafeArrayLock', [psa])).eax, 0);
	assert.equal((await call(OA, 'SafeArrayDestroyData', [psa])).eax, 0x8002000d);
	assert.equal((await call(OA, 'SafeArrayUnlock', [psa])).eax, 0);
	assert.equal((await call(OA, 'SafeArrayUnlock', [psa])).eax, 0x8000ffff);
	assert.equal((await call(OA, 'SafeArrayDestroyData', [psa])).eax, 0);
	assert.equal(mem.readU32(psa + 12), 0);
	assert.equal((await call(OA, 'SafeArrayDestroyDescriptor', [psa])).eax, 0);
});

test('oleaut32 coverage: two-dimensional arrays are column major', async () => {
	const { call, mem } = await createSubsystem();
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(OA, 'SafeArrayAllocDescriptorEx', [3, 2, pp])).eax, 0); // VT_I4
	const psa = mem.readU32(pp);
	// dimension 1: 3 elements from 0, dimension 2: 2 elements from 10 (stored last dimension first)
	mem.writeU32(psa + 16, 2);
	mem.writeU32(psa + 20, 10);
	mem.writeU32(psa + 24, 3);
	mem.writeU32(psa + 28, 0);
	assert.equal((await call(OA, 'SafeArrayAllocData', [psa])).eax, 0);
	const idx = mem.heapAlloc(8, true);
	const val = mem.heapAlloc(4, true);
	mem.writeU32(idx, 2);
	mem.writeU32(idx + 4, 11);
	mem.writeU32(val, 77);
	assert.equal((await call(OA, 'SafeArrayPutElement', [psa, idx, val])).eax, 0);
	assert.equal(mem.readU32(mem.readU32(psa + 12) + (2 + 1 * 3) * 4), 77);
	const lb = mem.heapAlloc(4, true);
	await call(OA, 'SafeArrayGetLBound', [psa, 2, lb]);
	assert.equal(mem.readI32(lb), 10);
	assert.equal((await call(OA, 'SafeArrayGetLBound', [psa, 3, lb])).eax, 0x8002000b);
});

test('oleaut32 coverage: VarXxxFromYyy rounding, overflow and text', async () => {
	const { call, mem, strW } = await createSubsystem();
	const out = mem.heapAlloc(16, true);
	assert.equal((await call(OA, 'VarI4FromR8', [...f64(2.5), out])).eax, 0);
	assert.equal(mem.readI32(out), 2);
	await call(OA, 'VarI4FromR8', [...f64(3.5), out]);
	assert.equal(mem.readI32(out), 4);
	await call(OA, 'VarI4FromR8', [...f64(-2.5), out]);
	assert.equal(mem.readI32(out), -2);
	assert.equal((await call(OA, 'VarUI1FromI4', [256, out])).eax, 0x8002000a);
	assert.equal((await call(OA, 'VarUI1FromR8', [...f64(255.4), out])).eax, 0);
	assert.equal(mem.readU8(out), 255);
	const r = await call(OA, 'Ordinal#277', [strW(' 4,294,967,295 '), 0x409, 0, out]); // VarUI4FromStr
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 0);
	assert.equal(mem.readU32(out), 0xffffffff);
	assert.equal((await call(OA, 'VarI4FromStr', [strW('abc'), 0x409, 0, out])).eax, 0x80020005);
	await call(OA, 'Ordinal#64', [strW('&HFF'), 0x409, 0, out]);
	assert.equal(mem.readI32(out), 255);
	await call(OA, 'VarI2FromStr', [strW('&HFFFF'), 0x409, 0, out]);
	assert.equal(mem.readI16(out), -1);
	await call(OA, 'VarBstrFromR8', [...f64(0.1), 0x409, 0, out]);
	assert.equal(bstrText(mem, mem.readU32(out)), '0.1');
	await call(OA, 'VarBstrFromR8', [...f64(1e20), 0x409, 0, out]);
	assert.equal(bstrText(mem, mem.readU32(out)), '1E+20');
	await call(OA, 'VarBstrFromCy', [15000, 0, 0x409, 0, out]);
	assert.equal(bstrText(mem, mem.readU32(out)), '1.5');
	await call(OA, 'VarBstrFromBool', [0xffff, 0x409, 0, out]);
	assert.equal(bstrText(mem, mem.readU32(out)), 'True');
	// 2001-08-24 13:05:09
	await call(OA, 'VarDateFromStr', [strW('8/24/2001 1:05:09 PM'), 0x409, 0, out]);
	const date = mem.readF64(out);
	assert.ok(Math.abs(date - (37127 + (13 * 3600 + 5 * 60 + 9) / 86400)) < 1e-9);
	await call(OA, 'Ordinal#114', [...f64(date), 0x409, 0, out]); // VarBstrFromDate
	assert.equal(bstrText(mem, mem.readU32(out)), '8/24/2001 1:05:09 PM');
	await call(OA, 'VarDateFromStr', [strW('2001-08-24'), 0x409, 0, out]);
	assert.equal(mem.readF64(out), 37127);
	await call(OA, 'VarDecFromR8', [...f64(-1.25), out]);
	assert.deepEqual([mem.readU8(out + 2), mem.readU8(out + 3), mem.readU32(out + 8)], [2, 0x80, 125]);
	const back = mem.heapAlloc(8, true);
	await call(OA, 'Ordinal#220', [out, back]); // VarR8FromDec
	assert.equal(mem.readF64(back), -1.25);
	await call(OA, 'VarCyFromStr', [strW('$1,234.56789'), 0x409, 0, out]);
	assert.equal(mem.readU64(out), 12345679n);
});

test('oleaut32 coverage: VariantChangeType, VarCmp and string helpers', async () => {
	const { call, mem, strW } = await createSubsystem();
	const a = mem.heapAlloc(16, true);
	const b = mem.heapAlloc(16, true);
	mem.writeU16(a, 11); // VT_BOOL
	mem.writeU16(a + 8, 0xffff);
	assert.equal((await call(OA, 'VariantChangeType', [b, a, 0, 8])).eax, 0);
	assert.equal(bstrText(mem, mem.readU32(b + 8)), '-1');
	assert.equal((await call(OA, 'VariantChangeTypeEx', [b, a, 0x409, 2, 8])).eax, 0);
	assert.equal(bstrText(mem, mem.readU32(b + 8)), 'True');
	// in place: "True" and "42" -> VT_I2, "x" does not convert
	assert.equal((await call(OA, 'VariantChangeType', [b, b, 0, 2])).eax, 0);
	assert.deepEqual([mem.readU16(b), mem.readI16(b + 8)], [2, -1]);
	mem.writeU16(b, 8);
	mem.writeU32(b + 8, (await call(OA, 'SysAllocString', [strW('x')])).eax);
	assert.equal((await call(OA, 'VariantChangeType', [b, b, 0, 2])).eax, 0x80020005);
	assert.equal(mem.readU16(b), 8, 'a failed change leaves the source alone');
	mem.writeU16(a, 8);
	mem.writeU32(a + 8, (await call(OA, 'SysAllocString', [strW('42')])).eax);
	assert.equal((await call(OA, 'VariantChangeType', [a, a, 0, 2])).eax, 0);
	assert.deepEqual([mem.readU16(a), mem.readI16(a + 8)], [2, 42]);
	mem.writeU16(b, 5);
	mem.writeF64(b + 8, 42.5);
	assert.equal((await call(OA, 'VarCmp', [a, b, 0x409, 0])).eax, 0);
	mem.writeU16(b, 1);
	assert.equal((await call(OA, 'VarCmp', [a, b, 0x409, 0])).eax, 3);
	const s1 = (await call(OA, 'SysAllocString', [strW('abc')])).eax;
	const s2 = (await call(OA, 'SysAllocString', [strW('ABC')])).eax;
	assert.equal((await call(OA, 'VarBstrCmp', [s1, s2, 0, 0])).eax, 2);
	const pb = mem.heapAlloc(4, true);
	assert.equal((await call(OA, 'Ordinal#313', [s1, s2, pb])).eax, 0);
	assert.equal(bstrText(mem, mem.readU32(pb)), 'abcABC');
	mem.writeU32(pb, s1);
	assert.equal((await call(OA, 'SysReAllocStringLen', [pb, 0, 2])).eax, 1);
	assert.equal(bstrText(mem, mem.readU32(pb)), 'ab');
	const wire = mem.heapAlloc(64, true);
	assert.equal((await call(OA, 'BSTR_UserSize', [0, 1, pb])).eax, 4 + 12 + 4);
	const end = (await call(OA, 'BSTR_UserMarshal', [0, wire + 1, pb])).eax;
	assert.equal(end, wire + 4 + 12 + 4);
	const pb2 = mem.heapAlloc(4, true);
	await call(OA, 'BSTR_UserUnmarshal', [0, wire + 1, pb2]);
	assert.equal(bstrText(mem, mem.readU32(pb2)), 'ab');
});

test('oleaut32 coverage: error objects, the thread error slot and active objects', async () => {
	const { call, comCall, mem, strW } = await createSubsystem();
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(OA, 'CreateErrorInfo', [pp])).eax, 0);
	const cei = mem.readU32(pp);
	assert.equal(await comCall(cei, 5, [strW('it broke')]), 0); // SetDescription
	assert.equal(await comCall(cei, 4, [strW('Widget')]), 0); // SetSource
	const iid = mem.heapAlloc(16, true);
	mem.writeBytes(
		iid,
		new Uint8Array([0x20, 0xb1, 0xf2, 0x1c, 0x7d, 0x54, 0x1b, 0x10, 0x8e, 0x65, 0x08, 0x00, 0x2b, 0x2b, 0xd1, 0x19])
	);
	assert.equal(await comCall(cei, 0, [iid, pp]), 0);
	const ei = mem.readU32(pp);
	assert.ok(ei !== 0 && ei !== cei);
	assert.equal((await call(OA, 'SetErrorInfo', [0, ei])).eax, 0);
	assert.equal(await comCall(ei, 2), 1, 'the thread slot holds a reference');
	assert.equal((await call(OA, 'GetErrorInfo', [0, pp])).eax, 0);
	assert.equal(mem.readU32(pp), ei);
	const pb = mem.heapAlloc(4, true);
	assert.equal(await comCall(ei, 5, [pb]), 0); // GetDescription
	assert.equal(bstrText(mem, mem.readU32(pb)), 'it broke');
	assert.equal((await call(OA, 'GetErrorInfo', [0, pp])).eax, 1);
	assert.equal(mem.readU32(pp), 0);

	const clsid = mem.heapAlloc(16, true);
	mem.writeU32(clsid, 0x12345678);
	const tok = mem.heapAlloc(4, true);
	assert.equal((await call(OA, 'RegisterActiveObject', [cei, clsid, 0, tok])).eax, 0);
	assert.equal((await call(OA, 'GetActiveObject', [clsid, 0, pp])).eax, 0);
	assert.equal(mem.readU32(pp), cei);
	assert.equal((await call(OA, 'RevokeActiveObject', [mem.readU32(tok), 0])).eax, 0);
	assert.equal((await call(OA, 'GetActiveObject', [clsid, 0, pp])).eax, 0x800401e3);
});

test('oleaut32 coverage: registered type library paths', async () => {
	const { call, mem, kernel } = await createSubsystem();
	const reg = kernel.registry;
	const libid = '{11111111-2222-3333-4444-555555555555}';
	reg.setValue(`HKCR\\TypeLib\\${libid}\\1.2\\0\\win32`, '', { type: 1, data: 'C:\\lib\\a.tlb' });
	reg.setValue(`HKCR\\TypeLib\\${libid}\\1.a\\409\\win32`, '', { type: 1, data: 'C:\\lib\\b.tlb' });
	const g = mem.heapAlloc(16, true);
	mem.writeU32(g, 0x11111111);
	mem.writeU16(g + 4, 0x2222);
	mem.writeU16(g + 6, 0x3333);
	mem.writeBytes(g + 8, new Uint8Array([0x44, 0x44, 0x55, 0x55, 0x55, 0x55, 0x55, 0x55]));
	const pb = mem.heapAlloc(4, true);
	assert.equal((await call(OA, 'QueryPathOfRegTypeLib', [g, 1, 2, 0x409, pb])).eax, 0);
	assert.equal(bstrText(mem, mem.readU32(pb)), 'C:\\lib\\a.tlb');
	// minor 3 is not registered: the highest minor above it (0xa) answers
	assert.equal((await call(OA, 'QueryPathOfRegTypeLib', [g, 1, 3, 0x409, pb])).eax, 0);
	assert.equal(bstrText(mem, mem.readU32(pb)), 'C:\\lib\\b.tlb');
	assert.equal((await call(OA, 'QueryPathOfRegTypeLib', [g, 2, 0, 0, pb])).eax, 0x8002801d);
	assert.equal((await call(OA, 'UnRegisterTypeLib', [g, 1, 2, 0, 1])).eax, 0);
	assert.equal(reg.hasKey(`HKCR\\TypeLib\\${libid}\\1.2`), false);
	assert.equal(reg.hasKey(`HKCR\\TypeLib\\${libid}\\1.a`), true);
	assert.equal((await call(OA, 'UnRegisterTypeLib', [g, 1, 2, 0, 1])).eax, 0x8002801c);
});
