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
	// UNICODE_STRING over a fresh copy of s
	const us = (s) => {
		const p = mem.heapAlloc(8, true);
		mem.writeU16(p, s.length * 2);
		mem.writeU16(p + 2, (s.length + 1) * 2);
		mem.writeU32(p + 4, strW(s));
		return p;
	};
	// x86 machine code in guest memory, for guest callbacks
	const code = (bytes) => {
		const p = mem.heapAlloc(bytes.length + 16, true);
		mem.writeBytes(p, new Uint8Array(bytes));
		return p;
	};
	return { kernel, mem, cpu, win32, imports, call, callThunk, comCall, strA, strW, us, code };
}

const IMM = 'imm32.dll';
const USP = 'usp10.dll';

test('imm32 ext: composition window round trip, hot key table, no-IME answers', async () => {
	const t = await createSubsystem();
	const { call, mem, kernel } = t;
	const himc = (await call(IMM, 'ImmGetContext', [0x1234])).eax || 0x77;
	const form = mem.heapAlloc(28, true);
	assert.equal((await call(IMM, 'ImmGetCompositionWindow', [himc, form])).eax, 0, 'never set');
	mem.writeU32(form, 2); // CFS_POINT
	mem.writeU32(form + 4, 30);
	mem.writeU32(form + 8, 40);
	assert.equal((await call(IMM, 'ImmSetCompositionWindow', [himc, form])).eax, 1);
	const back = mem.heapAlloc(28, true);
	const r = await call(IMM, 'ImmGetCompositionWindow', [himc, back]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax, 1);
	assert.deepEqual([mem.readU32(back), mem.readU32(back + 4), mem.readU32(back + 8)], [2, 30, 40]);

	const mod = mem.heapAlloc(4, true);
	const vk = mem.heapAlloc(4, true);
	const hkl = mem.heapAlloc(4, true);
	assert.equal((await call(IMM, 'ImmGetHotKey', [0x10, mod, vk, hkl])).eax, 0);
	const s = await call(IMM, 'ImmSetHotKey', [0x10, 0x0002 | 0xc000, 0x20, 0]); // CTRL both sides + SPACE
	assert.equal(s.popped, 16);
	assert.equal(s.eax, 1);
	assert.equal((await call(IMM, 'ImmGetHotKey', [0x10, mod, vk, hkl])).eax, 1);
	assert.deepEqual([mem.readU32(mod), mem.readU32(vk), mem.readU32(hkl)], [0xc002, 0x20, 0]);
	assert.ok(kernel.registry.hasKey('HKCU\\Control Panel\\Input Method\\Hot Keys\\00000010'));
	assert.equal((await call(IMM, 'ImmSetHotKey', [0x11, 0xc002, 0x20, 0])).eax, 0, 'same keys, same language');
	assert.equal((await call(IMM, 'ImmSetHotKey', [0x10, 0, 0, 0])).eax, 1);
	assert.equal((await call(IMM, 'ImmGetHotKey', [0x10, mod, vk, hkl])).eax, 0);
	assert.equal(kernel.registry.hasKey('HKCU\\Control Panel\\Input Method\\Hot Keys\\00000010'), false);

	assert.equal((await call(IMM, 'ImmGetProperty', [0x0409_0409, 4])).eax, 0);
	assert.equal((await call(IMM, 'ImmGetVirtualKey', [0x1234])).eax, 0xe5);
	assert.equal((await call(IMM, 'ImmEscapeW', [0x0409_0409, himc, 0x1003, 0])).popped, 16);
	assert.equal((await call(IMM, 'ImmSetCompositionStringW', [himc, 9, 0, 0, 0, 0])).popped, 24);
});

test('usp10 ext: ScriptItemize splits by script and bidi level', async () => {
	const t = await createSubsystem();
	const { call, mem, strW } = t;
	const text = 'abc אב 12 def';
	const items = mem.heapAlloc(8 * 16, true);
	const count = mem.heapAlloc(4, true);
	const r = await call(USP, 'ScriptItemize', [strW(text), text.length, 16, 0, 0, items, count]);
	assert.equal(r.popped, 28);
	assert.equal(r.eax, 0);
	const n = mem.readU32(count);
	const got = [];
	for (let i = 0; i <= n; i++) {
		const sa = mem.readU16(items + i * 8 + 4);
		got.push([mem.readU32(items + i * 8), sa & 0x3ff, (sa >> 10) & 1, mem.readU16(items + i * 8 + 6) & 0x1f]);
	}
	// Latin "abc ", Hebrew (level 1) with the space before the digits, the digits at level 2, Latin " def"
	assert.deepEqual(got[0], [0, 1, 0, 0]);
	assert.equal(got[1][1], 7);
	assert.equal(got[1][2], 1);
	assert.equal(got[1][0], 4);
	assert.ok(got.some((g) => g[1] === 3 && g[3] === 2), JSON.stringify(got));
	assert.equal(got[n][0], text.length);
	assert.equal((await call(USP, 'ScriptItemize', [strW(text), text.length, 2, 0, 0, items, count])).eax, 0x8007_000e);
	assert.equal((await call(USP, 'ScriptItemize', [strW(text), text.length, 1, 0, 0, items, count])).eax, 0x8007_0057);
	// a right-to-left paragraph
	const st = mem.heapAlloc(4, true);
	mem.writeU16(st, 1);
	await call(USP, 'ScriptItemize', [strW('abc'), 3, 16, 0, st, items, count]);
	assert.equal(mem.readU16(items + 6) & 0x1f, 2);

	assert.equal((await call(USP, 'ScriptIsComplex', [strW('hello'), 5, 1])).eax, 1);
	assert.equal((await call(USP, 'ScriptIsComplex', [strW('hא'), 2, 1])).eax, 0);
	assert.equal((await call(USP, 'ScriptIsComplex', [strW('a1'), 2, 2])).eax, 0);
	const pp = mem.heapAlloc(8, true);
	assert.equal((await call(USP, 'ScriptGetProperties', [pp, pp + 4])).eax, 0);
	const hebrew = mem.readU32(mem.readU32(pp) + 7 * 4);
	assert.equal(mem.readU32(hebrew) & 0xffff, 0x0d);
	assert.ok(mem.readU32(hebrew) & (2 << 16), 'fComplex');
});

test('usp10 ext: ScriptBreak marks soft breaks, white space and word stops', async () => {
	const t = await createSubsystem();
	const { call, mem, strW } = t;
	const text = 'ab cd';
	const sa = mem.heapAlloc(4, true);
	const la = mem.heapAlloc(8, true);
	const r = await call(USP, 'ScriptBreak', [strW(text), 5, sa, la]);
	assert.equal(r.popped, 16);
	assert.deepEqual([...mem.readBytes(la, 5)], [4 | 8, 4, 4 | 2, 4 | 1 | 8, 4]);
});

test('usp10 ext: ScriptShape, ScriptPlace, ScriptGetCMap and font properties go through the DC font', async () => {
	const t = await createSubsystem();
	const { call, mem, strW } = t;
	const hdc = (await call('gdi32.dll', 'CreateCompatibleDC', [0])).eax;
	const font = (await call('gdi32.dll', 'GetStockObject', [17])).eax; // DEFAULT_GUI_FONT
	await call('gdi32.dll', 'SelectObject', [hdc, font]);
	const sc = mem.heapAlloc(4, true);
	const sa = mem.heapAlloc(4, true);
	const glyphs = mem.heapAlloc(32, true);
	const clust = mem.heapAlloc(32, true);
	const va = mem.heapAlloc(32, true);
	const ng = mem.heapAlloc(4, true);
	const text = strW('Hi a');
	assert.equal((await call(USP, 'ScriptShape', [0, sc, text, 4, 16, sa, glyphs, clust, va, ng])).eax, 0x8000_000a, 'E_PENDING');
	const r = await call(USP, 'ScriptShape', [hdc, sc, text, 4, 16, sa, glyphs, clust, va, ng]);
	assert.equal(r.popped, 40);
	assert.equal(r.eax, 0);
	assert.ok(mem.readU32(sc) !== 0, 'cache handle');
	assert.equal(mem.readU32(ng), 4);
	const gi = mem.heapAlloc(8, true);
	await call('gdi32.dll', 'GetGlyphIndicesW', [hdc, text, 4, gi, 0]);
	assert.deepEqual([0, 1, 2, 3].map((i) => mem.readU16(glyphs + i * 2)), [0, 1, 2, 3].map((i) => mem.readU16(gi + i * 2)));
	assert.equal(mem.readU16(va + 4) & 0xf, 4, 'the space is a blank');
	// shaping again from the cache works without a DC
	assert.equal((await call(USP, 'ScriptShape', [0, sc, text, 4, 16, sa, glyphs, clust, va, ng])).eax, 0);
	// right-to-left reverses the glyphs
	mem.writeU16(sa, 1 << 10);
	await call(USP, 'ScriptShape', [hdc, sc, text, 4, 16, sa, glyphs, clust, va, ng]);
	assert.equal(mem.readU16(glyphs + 6), mem.readU16(gi));
	assert.equal(mem.readU16(clust), 3);
	mem.writeU16(sa, 0);
	await call(USP, 'ScriptShape', [hdc, sc, text, 4, 16, sa, glyphs, clust, va, ng]);

	const adv = mem.heapAlloc(16, true);
	const off = mem.heapAlloc(32, true);
	const abc = mem.heapAlloc(12, true);
	const p = await call(USP, 'ScriptPlace', [hdc, sc, glyphs, 4, va, sa, adv, off, abc]);
	assert.equal(p.popped, 36);
	assert.equal(p.eax, 0);
	const widths = mem.heapAlloc(16, true);
	await call('gdi32.dll', 'GetCharWidth32W', [hdc, 0x48, 0x48, widths]);
	assert.equal(mem.readU32(adv), mem.readU32(widths));
	const total = [0, 1, 2, 3].reduce((s, i) => s + mem.readI32(adv + i * 4), 0);
	assert.ok(total > 0);
	assert.notEqual(mem.readU16(gi), mem.readU16(gi + 2), 'distinct glyphs for H and i');
	assert.equal(mem.readI32(abc) + mem.readI32(abc + 4) + mem.readI32(abc + 8), total);

	const cm = mem.heapAlloc(8, true);
	assert.equal((await call(USP, 'ScriptGetCMap', [hdc, sc, text, 4, 0, cm])).popped, 24);
	assert.equal(mem.readU16(cm), mem.readU16(gi));
	const fp = mem.heapAlloc(16, true);
	mem.writeU32(fp, 16);
	assert.equal((await call(USP, 'ScriptGetFontProperties', [hdc, sc, fp])).eax, 0);
	assert.equal(mem.readU16(fp + 4), mem.readU16(gi + 4), 'wgBlank is the space glyph');
	mem.writeU32(fp, 12);
	assert.equal((await call(USP, 'ScriptGetFontProperties', [hdc, sc, fp])).eax, 0x8007_0057);
	assert.equal((await call(USP, 'ScriptFreeCache', [sc])).eax, 0);
	assert.equal(mem.readU32(sc), 0);
});
