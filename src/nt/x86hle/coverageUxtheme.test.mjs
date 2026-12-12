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

const UX = 'uxtheme.dll';
const U = 'user32.dll';
const G = 'gdi32.dll';

async function makeWindow(t, cls, parent = 0, style = 0x10cf_0000) {
	const r = await t.call(U, 'CreateWindowExW', [0, t.strW(cls), t.strW(''), style >>> 0, 10, 20, 200, 150, parent, parent ? 3 : 0, 0, 0]);
	assert.ok(r.eax !== 0);
	return r.eax;
}

test('uxtheme ext: window themes, part and property queries, theme regions', async () => {
	const t = await createSubsystem();
	const { call, mem, strW } = t;
	const w = await makeWindow(t, 'static');
	assert.equal((await call(UX, 'GetWindowTheme', [w])).eax, 0);
	const th = (await call(UX, 'OpenThemeData', [w, strW('Toolbar')])).eax;
	const r = await call(UX, 'GetWindowTheme', [w]);
	assert.equal(r.popped, 4);
	assert.equal(r.eax, th);
	assert.equal((await call(UX, 'IsThemePartDefined', [th, 1, 0])).eax, 1);
	assert.equal((await call(UX, 'IsThemePartDefined', [th, 9, 0])).eax, 0);
	assert.equal((await call(UX, 'IsThemePartDefined', [0x4444, 1, 0])).eax, 0);
	assert.equal((await call(UX, 'IsThemeBackgroundPartiallyTransparent', [th, 1, 1])).popped, 12);
	const v = mem.heapAlloc(4, true);
	assert.equal((await call(UX, 'GetThemeInt', [th, 1, 1, 2401, v])).eax, 0x8007_0490);
	assert.equal((await call(UX, 'GetThemeBool', [0x4444, 1, 1, 2201, v])).eax, 0x8007_0006);
	const rc = mem.heapAlloc(16, true);
	mem.writeU32(rc + 8, 30);
	mem.writeU32(rc + 12, 20);
	const pr = mem.heapAlloc(4, true);
	assert.equal((await call(UX, 'GetThemeBackgroundRegion', [th, 0, 1, 1, rc, pr])).eax, 0);
	const box = mem.heapAlloc(16, true);
	assert.ok((await call(G, 'GetRgnBox', [mem.readU32(pr), box])).eax !== 0);
	assert.equal(mem.readI32(box + 8), 30);
	await call(UX, 'CloseThemeData', [th]);
	assert.equal((await call(UX, 'GetWindowTheme', [w])).eax, 0);
	const opts = mem.heapAlloc(8, true);
	mem.writeU32(opts, 1);
	mem.writeU32(opts + 4, 3);
	assert.equal((await call(UX, 'SetWindowThemeAttribute', [w, 1, opts, 8])).eax, 0);
	assert.equal((await call(UX, 'SetWindowThemeAttribute', [w, 1, opts, 4])).eax, 0x8007_0057);
});

test('uxtheme ext: buffered paint writes a real DIB section and copies it back', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const w = await makeWindow(t, 'static');
	const target = (await call(U, 'GetDC', [w])).eax;
	const rc = mem.heapAlloc(16, true);
	[10, 10, 20, 15].forEach((x, i) => mem.writeU32(rc + i * 4, x));
	const phdc = mem.heapAlloc(4, true);
	const r = await call(UX, 'BeginBufferedPaint', [target, rc, 2, 0, phdc]);
	assert.equal(r.popped, 20);
	const hb = r.eax;
	assert.ok(hb !== 0);
	const dc = mem.readU32(phdc);
	assert.equal((await call(UX, 'GetBufferedPaintDC', [hb])).eax, dc);
	assert.equal((await call(UX, 'GetBufferedPaintTargetDC', [hb])).eax, target);
	const pb = mem.heapAlloc(4, true);
	const cx = mem.heapAlloc(4, true);
	assert.equal((await call(UX, 'GetBufferedPaintBits', [hb, pb, cx])).eax, 0);
	assert.equal(mem.readU32(cx), 10);
	const bits = mem.readU32(pb);
	for (let i = 0; i < 50; i++) mem.writeU32(bits + i * 4, 0x0012_3456);
	const part = mem.heapAlloc(16, true);
	[12, 11, 14, 12].forEach((x, i) => mem.writeU32(part + i * 4, x));
	const s = await call(UX, 'BufferedPaintSetAlpha', [hb, part, 0x80]);
	assert.equal(s.popped, 12);
	assert.equal(mem.readU32(bits + (1 * 10 + 2) * 4), 0x8012_3456);
	assert.equal(mem.readU32(bits + (1 * 10 + 4) * 4), 0x0012_3456);
	assert.equal((await call(UX, 'BufferedPaintClear', [hb, part])).popped, 8);
	assert.equal(mem.readU32(bits + (1 * 10 + 3) * 4), 0);
	await call(UX, 'BufferedPaintSetAlpha', [hb, 0, 0xff]);
	assert.equal(mem.readU32(bits), 0xff12_3456);
	assert.equal((await call(UX, 'EndBufferedPaint', [hb, 1])).eax, 0);
	assert.equal((await call(UX, 'EndBufferedPaint', [hb, 1])).eax, 0x8007_0057);
	const px = (await call(G, 'GetPixel', [target, 15, 12])).eax;
	assert.equal(px & 0xffffff, 0x563412, 'the buffer reached the target (COLORREF is BGR)');
});

test('uxtheme ext: parent background goes through WM_ERASEBKGND and WM_PRINTCLIENT', async () => {
	const t = await createSubsystem();
	const { call } = t;
	const parent = await makeWindow(t, 'static');
	const child = await makeWindow(t, 'button', parent, 0x5000_0000);
	const hdc = (await call(U, 'GetDC', [child])).eax;
	const r = await call(UX, 'DrawThemeParentBackground', [child, hdc, 0]);
	assert.equal(r.popped, 12);
	assert.equal(r.eax, 0);
	assert.equal((await call(UX, 'DrawThemeParentBackgroundEx', [child, hdc, 4, 0])).popped, 16);
	assert.equal((await call(UX, 'DrawThemeParentBackgroundEx', [child, hdc, 0x10, 0])).eax, 0x8007_0057);
});

test('uxtheme ext: panning feedback moves the window and puts it back', async () => {
	const t = await createSubsystem();
	const { call } = t;
	const w = await makeWindow(t, 'static');
	const before = { ...t.win32.windows.get(w) };
	assert.equal((await call(UX, 'UpdatePanningFeedback', [w, 5, 5, 0])).eax, 0, 'no pan started');
	assert.equal((await call(UX, 'BeginPanningFeedback', [w])).eax, 1);
	const u = await call(UX, 'UpdatePanningFeedback', [w, 7, -3, 0]);
	assert.equal(u.popped, 16);
	const moved = t.win32.windows.get(w);
	assert.deepEqual([moved.x - before.x, moved.y - before.y], [7, -3]);
	assert.equal((await call(UX, 'EndPanningFeedback', [w, 1])).popped, 8);
	const back = t.win32.windows.get(w);
	assert.deepEqual([back.x, back.y], [before.x, before.y]);
});
