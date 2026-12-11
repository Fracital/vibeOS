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

const CC = 'comctl32.dll';
// guest code in a heap block
const code = (mem, bytes) => {
	const p = mem.heapAlloc(bytes.length + 16, true);
	mem.writeBytes(p, new Uint8Array(bytes));
	return p;
};
const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];

test('comctl32 coverage: every stdcall entry pops the frame the catalog records', () => {
	const wrong = [];
	for (const e of listCoverage()) {
		// forwards (argc 0) hand the frame to their target untouched
		if (e.dll !== CC || e.cdecl || e.argc === 0 || e.fn.startsWith('Ordinal#')) continue;
		const want = lookupWin32StdcallArgCount(CC, e.fn);
		if (want !== undefined && want !== e.argc) wrong.push(`${e.fn}: ${e.argc} != ${want}`);
	}
	assert.deepEqual(wrong, []);
});

test('comctl32 coverage: heap, Str_GetPtr/Str_SetPtr and the private string helpers', async () => {
	const { call, mem, strA, strW } = await createSubsystem();
	const p = (await call(CC, 'Ordinal#71', [10])).eax;
	assert.ok(p !== 0);
	assert.ok((await call(CC, 'Ordinal#74', [p])).eax >= 10);
	mem.writeU8(p, 7);
	const q = (await call(CC, 'Ordinal#72', [p, 5000])).eax;
	assert.equal(mem.readU8(q), 7);
	assert.equal((await call(CC, 'Ordinal#73', [q])).eax, 1);
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(CC, 'Ordinal#234', [pp, strA('hello')])).eax, 1);
	assert.equal(mem.readCString(mem.readU32(pp)), 'hello');
	const buf = mem.heapAlloc(32, true);
	assert.equal((await call(CC, 'Ordinal#233', [mem.readU32(pp), buf, 4])).eax, 4);
	assert.equal(mem.readCString(buf), 'hel');
	assert.equal((await call(CC, 'Ordinal#235', [strW('abc'), 0, 0])).eax, 4);
	const s = strA('a,b;c');
	assert.equal((await call(CC, 'Ordinal#350', [s, 0x3b])).eax, s + 3); // StrChrA
	assert.equal((await call(CC, 'Ordinal#365', [strW('-42x')])).eax, 0xffffffd6); // StrToIntW
	assert.equal((await call(CC, 'Ordinal#364', [strW('hello'), strW('lo')])).eax, 2); // StrCSpnW
	const t = strA('abcABC');
	assert.equal((await call(CC, 'Ordinal#372', [t, 0, strA('bc')])).eax, t + 4); // StrRStrIA
	assert.equal((await call(CC, 'Ordinal#352', [strA('abcd'), strA('abcz'), 3])).eax, 0); // StrCmpNA
});

test('comctl32 coverage: DPA_Clone and DPA_Merge drive the guest callbacks', async () => {
	const { call, mem } = await createSubsystem();
	// compare(p1, p2, lParam) = p1 - p2; merge(msg, dest, src, lParam) = dest
	const cmp = code(mem, [0x8b, 0x44, 0x24, 0x04, 0x2b, 0x44, 0x24, 0x08, 0xc2, 0x0c, 0x00]);
	const merge = code(mem, [0x8b, 0x44, 0x24, 0x08, 0xc2, 0x10, 0x00]);
	const a = (await call(CC, 'DPA_Create', [4])).eax;
	const b = (await call(CC, 'DPA_Create', [4])).eax;
	for (const v of [30, 10, 50]) await call(CC, 'DPA_InsertPtr', [a, 0x7fff, v]);
	for (const v of [20, 30, 60]) await call(CC, 'DPA_InsertPtr', [b, 0x7fff, v]);
	const items = (h) => Array.from({ length: mem.readI32(h) }, (_, i) => mem.readU32(mem.readU32(h + 4) + i * 4));
	const clone = (await call(CC, 'Ordinal#331', [a, 0])).eax;
	assert.deepEqual(items(clone), [30, 10, 50]);
	// unsorted input, DPAM_UNION
	assert.equal((await call(CC, 'Ordinal#11', [a, b, 4, cmp, merge, 0])).eax, 1);
	assert.deepEqual(items(a), [10, 20, 30, 50, 60]);
	// DPAM_INTERSECT keeps what both hold
	const d = (await call(CC, 'DPA_Create', [4])).eax;
	for (const v of [30, 5]) await call(CC, 'DPA_InsertPtr', [d, 0x7fff, v]);
	assert.equal((await call(CC, 'DPA_Merge', [clone, d, 8, cmp, merge, 0])).eax, 1);
	assert.deepEqual(items(clone), [30]);
});

test('comctl32 coverage: MRU lists live in the registry', async () => {
	const { call, mem, strW, kernel } = await createSubsystem();
	const info = mem.heapAlloc(24, true);
	const sub = strW('Software\\Vibe\\Recent');
	[24, 3, 0, 0x80000001, sub, 0].forEach((v, i) => mem.writeU32(info + i * 4, v));
	const h = (await call(CC, 'Ordinal#400', [info])).eax; // CreateMRUListW
	assert.ok(h !== 0);
	assert.equal((await call(CC, 'Ordinal#401', [h, strW('one')])).eax, 0);
	assert.equal((await call(CC, 'AddMRUStringW', [h, strW('two')])).eax, 1);
	assert.equal((await call(CC, 'AddMRUStringW', [h, strW('ONE')])).eax, 0, 'a match moves to the front');
	const reg = kernel.registry;
	assert.equal(reg.queryString('HKCU\\Software\\Vibe\\Recent', 'MRUList'), 'ab');
	assert.equal(reg.queryString('HKCU\\Software\\Vibe\\Recent', 'b'), 'two');
	const buf = mem.heapAlloc(64, true);
	assert.equal((await call(CC, 'Ordinal#403', [h, -1, 0, 0])).eax, 2);
	assert.equal((await call(CC, 'EnumMRUListW', [h, 1, buf, 32])).eax, 3);
	assert.equal(mem.readWString(buf), 'two');
	const reg32 = mem.heapAlloc(4, true);
	assert.equal((await call(CC, 'Ordinal#402', [h, strW('two'), reg32])).eax, 1);
	assert.equal(mem.readU32(reg32), 0x62);
	assert.equal((await call(CC, 'Ordinal#152', [h])).eax, 1);
	// a new list reads the same order back
	const h2 = (await call(CC, 'CreateMRUListW', [info])).eax;
	assert.equal((await call(CC, 'EnumMRUListW', [h2, 0, buf, 32])).eax, 3);
	assert.equal(mem.readWString(buf), 'one');
	assert.equal((await call(CC, 'Ordinal#156', [h2, 0])).eax, 1);
	assert.equal(reg.queryString('HKCU\\Software\\Vibe\\Recent', 'MRUList'), 'b');
});

test('comctl32 coverage: image list state, drag image and stream round trip', async () => {
	const { call, comCall, mem } = await createSubsystem();
	const himl = (await call(CC, 'ImageList_Create', [16, 16, 0x21, 0, 4])).eax;
	// a 32x16 strip: left cell red, right cell blue
	const pix = mem.heapAlloc(32 * 16 * 4, true);
	for (let y = 0; y < 16; y++)
		for (let x = 0; x < 32; x++) mem.writeU32(pix + (y * 32 + x) * 4, x < 16 ? 0x00ff0000 : 0x000000ff);
	const hbm = (await call('gdi32.dll', 'CreateBitmap', [32, 16, 1, 32, pix])).eax;
	assert.equal((await call(CC, 'ImageList_Add', [himl, hbm, 0])).eax, 0);
	assert.equal((await call(CC, 'ImageList_GetImageCount', [himl])).eax, 2);
	await call(CC, 'ImageList_SetBkColor', [himl, 0x123456]);
	assert.equal((await call(CC, 'ImageList_GetBkColor', [himl])).eax, 0x123456);
	assert.equal((await call(CC, 'ImageList_SetOverlayImage', [himl, 1, 1])).eax, 1);
	assert.equal((await call(CC, 'ImageList_SetOverlayImage', [himl, 1, 16])).eax, 0);
	const info = mem.heapAlloc(32, true);
	assert.equal((await call(CC, 'ImageList_GetImageInfo', [himl, 1, info])).eax, 1);
	assert.deepEqual(
		[16, 20, 24, 28].map((o) => mem.readU32(info + o)),
		[16, 0, 32, 16]
	);
	const dup = (await call(CC, 'ImageList_Duplicate', [himl])).eax;
	assert.ok(dup !== 0 && dup !== himl);
	assert.equal((await call(CC, 'ImageList_SetImageCount', [dup, 5])).eax, 1);
	assert.equal((await call(CC, 'ImageList_GetImageCount', [dup])).eax, 5);
	assert.equal((await call(CC, 'ImageList_GetImageCount', [himl])).eax, 2);

	assert.equal((await call(CC, 'ImageList_BeginDrag', [himl, 1, 3, 4])).eax, 1);
	await call(CC, 'ImageList_DragEnter', [0, 10, 20]);
	await call(CC, 'ImageList_DragMove', [11, 22]);
	const pts = mem.heapAlloc(16, true);
	const dragList = (await call(CC, 'ImageList_GetDragImage', [pts, pts + 8])).eax;
	assert.ok(dragList !== 0);
	assert.deepEqual(
		[0, 4, 8, 12].map((o) => mem.readI32(pts + o)),
		[11, 22, 3, 4]
	);
	await call(CC, 'ImageList_EndDrag', []);
	assert.equal((await call(CC, 'ImageList_GetDragImage', [0, 0])).eax, 0);

	const pp = mem.heapAlloc(8, true);
	assert.equal((await call('ole32.dll', 'CreateStreamOnHGlobal', [0, 1, pp])).eax, 0);
	const stm = mem.readU32(pp);
	assert.equal((await call(CC, 'ImageList_Write', [himl, stm])).eax, 1);
	assert.equal(await comCall(stm, 5, [0, 0, 0, 0]), 0); // Seek to the start
	const back = (await call(CC, 'ImageList_Read', [stm])).eax;
	assert.ok(back !== 0);
	assert.equal((await call(CC, 'ImageList_GetImageCount', [back])).eax, 2);
	assert.equal((await call(CC, 'ImageList_GetBkColor', [back])).eax, 0x123456);
	await call(CC, 'ImageList_GetImageInfo', [back, 1, info]);
	// read the second cell's pixels back out of the strip
	const strip = mem.readU32(info);
	const bmi = mem.heapAlloc(44, true);
	[40, 32, 16].forEach((x, k) => mem.writeU32(bmi + k * 4, x));
	mem.writeU16(bmi + 12, 1);
	mem.writeU16(bmi + 14, 32);
	const out = mem.heapAlloc(32 * 16 * 4, true);
	const dc = (await call('gdi32.dll', 'CreateCompatibleDC', [0])).eax;
	await call('gdi32.dll', 'GetDIBits', [dc, strip, 0, 16, out, bmi, 0]);
	assert.equal(mem.readU32(out + 20 * 4) & 0xffffff, 0x0000ff);
	assert.equal(mem.readU32(out + 2 * 4) & 0xffffff, 0xff0000);
});

test('comctl32 coverage: property sheet pages call their callback on create and destroy', async () => {
	const { call, mem } = await createSubsystem();
	const seen = mem.heapAlloc(16, true);
	mem.writeU32(seen, 0xff);
	// callback(hwnd, msg, ppsp): store msg, return 1
	const cb = code(mem, [0x8b, 0x44, 0x24, 0x08, 0xa3, ...u32(seen), 0xb8, 1, 0, 0, 0, 0xc2, 0x0c, 0x00]);
	const psp = mem.heapAlloc(48, true);
	mem.writeU32(psp, 48);
	mem.writeU32(psp + 4, 0x80);
	mem.writeU32(psp + 32, cb);
	const h = (await call(CC, 'CreatePropertySheetPageW', [psp])).eax;
	assert.ok(h !== 0 && h !== psp);
	assert.equal(mem.readU32(seen), 0, 'PSPCB_ADDREF');
	assert.equal((await call(CC, 'DestroyPropertySheetPage', [h])).eax, 1);
	assert.equal(mem.readU32(seen), 1, 'PSPCB_RELEASE');
	assert.equal((await call(CC, 'DestroyPropertySheetPage', [h])).eax, 0);
});
