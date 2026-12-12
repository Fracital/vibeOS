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

const U = 'user32.dll';
const G = 'gdi32.dll';

async function makeWindow(t, cls, { parent = 0, style = 0x10cf_0000, id = 0, wide = true } = {}) {
	const { call, strA, strW } = t;
	const s = wide ? strW : strA;
	const r = await call(U, wide ? 'CreateWindowExW' : 'CreateWindowExA', [
		0, s(cls), s(''), style >>> 0, 0, 0, 200, 150, parent, id, 0, 0,
	]);
	assert.ok(r.eax !== 0, `${cls} window`);
	return r.eax;
}

async function registerClass(t, name, wide) {
	const { call, mem, strA, strW } = t;
	const wc = mem.heapAlloc(40, true);
	mem.writeU32(wc + 4, t.imports.register(U, wide ? 'DefWindowProcW' : 'DefWindowProcA').thunkAddr);
	mem.writeU32(wc + 36, wide ? strW(name) : strA(name));
	const r = await call(U, wide ? 'RegisterClassW' : 'RegisterClassA', [wc]);
	assert.ok(r.eax !== 0);
}

test('user32 ext: IsWindowUnicode follows the class, the creator and SetWindowLong', async () => {
	const t = await createSubsystem();
	const { call } = t;
	await registerClass(t, 'VibeAnsi', false);
	await registerClass(t, 'VibeWide', true);
	const a = await makeWindow(t, 'VibeAnsi', { wide: false });
	const w = await makeWindow(t, 'VibeWide', { wide: false });
	const r = await call(U, 'IsWindowUnicode', [a]);
	assert.equal(r.popped, 4);
	assert.equal(r.eax, 0);
	assert.equal((await call(U, 'IsWindowUnicode', [w])).eax, 1);
	const editA = await makeWindow(t, 'edit', { parent: w, style: 0x5000_0000, id: 5, wide: false });
	const editW = await makeWindow(t, 'edit', { parent: w, style: 0x5000_0000, id: 6 });
	const sbA = await makeWindow(t, 'scrollbar', { parent: w, style: 0x5000_0000, id: 7, wide: false });
	assert.equal((await call(U, 'IsWindowUnicode', [editA])).eax, 0);
	assert.equal((await call(U, 'IsWindowUnicode', [editW])).eax, 1);
	assert.equal((await call(U, 'IsWindowUnicode', [sbA])).eax, 1);
	await call(U, 'SetWindowLongW', [a, -4, t.imports.register(U, 'DefWindowProcW').thunkAddr]);
	assert.equal((await call(U, 'IsWindowUnicode', [a])).eax, 1);
	assert.equal((await call(U, 'IsWindowUnicode', [0x1234_5678])).eax, 0);
	assert.equal(t.mem.getLastError?.() ?? 1400, 1400);
});

test('user32 ext: WindowFromDC, ChangeMenuA and CreateWindowIndirect', async () => {
	const t = await createSubsystem();
	const { call, mem, strA, strW } = t;
	const w = await makeWindow(t, 'static');
	const hdc = (await call(U, 'GetDC', [w])).eax;
	assert.equal((await call(U, 'WindowFromDC', [hdc])).eax, w);
	const mdc = (await call(G, 'CreateCompatibleDC', [0])).eax;
	assert.equal((await call(U, 'WindowFromDC', [mdc])).eax, 0);
	assert.equal((await call(U, 'WindowFromDC', [0xdead])).eax, 0);

	const m = (await call(U, 'CreateMenu', [])).eax;
	const r = await call(U, 'ChangeMenuA', [m, 0, strA('&File'), 100, 0x0100]); // MF_APPEND
	assert.equal(r.popped, 20);
	assert.equal(r.eax, 1);
	await call(U, 'ChangeMenuA', [m, 0, strA('&Edit'), 101, 0x0100]);
	await call(U, 'ChangeMenuA', [m, 101, strA('&Insert'), 102, 0]); // insert before command 101
	assert.equal((await call(U, 'GetMenuItemCount', [m])).eax, 3);
	await call(U, 'ChangeMenuA', [m, 100, strA('&Open'), 100, 0x0080]); // MF_CHANGE
	const buf = mem.heapAlloc(64, true);
	await call(U, 'GetMenuStringA', [m, 100, buf, 64, 0]);
	assert.equal(mem.readCString(buf), '&Open');
	await call(U, 'ChangeMenuA', [m, 0, 0, 0, 0x1000]); // MF_REMOVE, by position
	assert.equal((await call(U, 'GetMenuItemCount', [m])).eax, 2);

	const cw = mem.heapAlloc(0x3c, true);
	mem.writeU32(cw, 0x3c);
	mem.writeU32(cw + 4, strW('static'));
	mem.writeU32(cw + 8, strW('indirect'));
	mem.writeU32(cw + 12, 0x5000_0000);
	mem.writeU32(cw + 28, 40);
	mem.writeU32(cw + 32, 20);
	mem.writeU32(cw + 36, w);
	const h = (await call(U, 'CreateWindowIndirect', [cw])).eax;
	assert.ok(h !== 0);
	assert.equal(t.win32.windows.get(h).parentHwnd, w);
	assert.equal(t.win32.windows.get(h).text, 'indirect');
	mem.writeU32(cw, 8);
	assert.equal((await call(U, 'CreateWindowIndirect', [cw])).eax, 0);
});

test('user32 ext: DDEML data handles hold a copy of the data', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const inst = mem.heapAlloc(4, true);
	await call(U, 'DdeInitializeW', [inst, 0, 0, 0]);
	const id = mem.readU32(inst);
	const src = mem.heapAlloc(16, true);
	mem.writeBytes(src, new Uint8Array([1, 2, 3, 4, 5, 6]));
	const r = await call(U, 'DdeCreateDataHandle', [id, src, 6, 0, 0x55, 1, 0]);
	assert.equal(r.popped, 28);
	const h = r.eax;
	assert.ok(h !== 0);
	mem.writeU8(src, 99); // the handle keeps its own copy
	assert.equal((await call(U, 'DdeGetData', [h, 0, 0, 0])).eax, 6);
	const dst = mem.heapAlloc(16, true);
	assert.equal((await call(U, 'DdeGetData', [h, dst, 4, 2])).eax, 4);
	assert.deepEqual([...mem.readBytes(dst, 4)], [3, 4, 5, 6]);
	const size = mem.heapAlloc(4, true);
	const p = (await call(U, 'DdeAccessData', [h, size])).eax;
	assert.equal(mem.readU32(size), 6);
	assert.deepEqual([...mem.readBytes(p, 6)], [1, 2, 3, 4, 5, 6]);
	assert.equal(mem.readU16(p - 2), 1, 'wFmt in the header');
	assert.equal((await call(U, 'DdeUnaccessData', [h])).eax, 1);
	assert.equal((await call(U, 'DdeAddData', [h, src, 2, 6])).eax, h);
	assert.equal((await call(U, 'DdeGetData', [h, 0, 0, 0])).eax, 8);
	assert.equal((await call(U, 'DdeFreeDataHandle', [h])).eax, 1);
	assert.equal((await call(U, 'DdeFreeDataHandle', [h])).eax, 0);
	assert.equal((await call(U, 'DdeCreateDataHandle', [0, src, 6, 0, 0, 1, 0])).eax, 0);
	// execute data (no item) has no wStatus/wFmt header
	const x = (await call(U, 'DdeCreateDataHandle', [id, src, 3, 0, 0, 0, 0])).eax;
	assert.equal((await call(U, 'DdeGetData', [x, 0, 0, 0])).eax, 3);
});

test('user32 ext: DlgDirListA fills the list box from the file system, DlgDirSelectExA reads it', async () => {
	const t = await createSubsystem();
	const { call, mem, strA, kernel } = t;
	const fs = kernel.fs;
	const root = kernel.objectManager.windowsToPosix('C:\\vibedir');
	await fs.mkdir(root, { recursive: true });
	await fs.writeFile(root + '/readme.txt', 'x');
	await fs.writeFile(root + '/NOEXT', 'x');
	await fs.mkdir(root + '/sub', { recursive: true });
	const dlg = await makeWindow(t, 'static');
	const lb = await makeWindow(t, 'listbox', { parent: dlg, style: 0x5000_0000, id: 10 });
	await makeWindow(t, 'static', { parent: dlg, style: 0x5000_0000, id: 11 });
	const spec = mem.heapAlloc(64, true);
	mem.writeCString(spec, 'C:\\vibedir\\*.*', 64);
	const r = await call(U, 'DlgDirListA', [dlg, spec, 10, 11, 0x0010]); // DDL_DIRECTORY
	assert.equal(r.popped, 20);
	assert.equal(r.eax, 1);
	assert.equal(mem.readCString(spec), '*.*');
	const items = t.win32.windows.get(lb).listItems;
	assert.ok(items.includes('readme.txt'), items.join());
	assert.ok(items.includes('[sub]'));
	const st = mem.heapAlloc(64, true);
	await call(U, 'GetDlgItemTextA', [dlg, 11, st, 64]);
	assert.equal(mem.readCString(st), 'c:\\vibedir');

	const out = mem.heapAlloc(64, true);
	await call(U, 'SendMessageA', [lb, 0x0186, items.indexOf('[sub]'), 0]);
	const s1 = await call(U, 'DlgDirSelectExA', [dlg, out, 64, 10]);
	assert.equal(s1.popped, 16);
	assert.equal(s1.eax, 1);
	assert.equal(mem.readCString(out), 'sub\\');
	await call(U, 'SendMessageA', [lb, 0x0186, items.indexOf('NOEXT'), 0]);
	assert.equal((await call(U, 'DlgDirSelectExA', [dlg, out, 64, 10])).eax, 0);
	assert.equal(mem.readCString(out), 'NOEXT.');

	mem.writeCString(spec, 'C:\\vibedir\\readme.txt', 64);
	assert.equal((await call(U, 'DlgDirListA', [dlg, spec, 10, 11, 0])).eax, 0, 'no wildcard');
	assert.equal((await call(U, 'DlgDirListA', [dlg, strA('*.*'), 10, 0, 0x4000 | 0x8000])).eax, 1);
	assert.ok(t.win32.windows.get(lb).listItems.every((s) => /^\[-[a-z]-\]$/.test(s)));
});

test('user32 ext: user object security round trip on the window station', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const ws = (await call(U, 'GetProcessWindowStation', [])).eax;
	const si = mem.heapAlloc(4, true);
	mem.writeU32(si, 1 | 4);
	const need = mem.heapAlloc(4, true);
	const r = await call(U, 'GetUserObjectSecurity', [ws, si, 0, 0, need]);
	assert.equal(r.popped, 20);
	assert.equal(r.eax, 0);
	const n = mem.readU32(need);
	assert.ok(n > 20);
	const sd = mem.heapAlloc(n, true);
	assert.equal((await call(U, 'GetUserObjectSecurity', [ws, si, sd, n, need])).eax, 1);
	assert.equal(mem.readU16(sd + 2) & 0x8004, 0x8004, 'self-relative with a DACL');
	assert.equal(mem.readU32(sd + 8), 0, 'no group was asked for');
	// replace the DACL with an empty one
	const abs = mem.heapAlloc(20, true);
	mem.writeU8(abs, 1);
	mem.writeU16(abs + 2, 4);
	const acl = mem.heapAlloc(8, true);
	mem.writeU8(acl, 2);
	mem.writeU16(acl + 2, 8);
	mem.writeU32(abs + 16, acl);
	mem.writeU32(si, 4);
	assert.equal((await call(U, 'SetUserObjectSecurity', [ws, si, abs])).eax, 1);
	assert.equal((await call(U, 'GetUserObjectSecurity', [ws, si, sd, n, need])).eax, 1);
	assert.equal(mem.readU32(need), 28);
	mem.writeU32(si, 8);
	assert.equal((await call(U, 'GetUserObjectSecurity', [ws, si, sd, n, need])).eax, 0);
	assert.equal((await call(U, 'GetUserObjectSecurity', [0x4321, si, sd, n, need])).eax, 0);
});

test('dwmapi ext: thumbnails register, take properties and report the source size', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const a = await makeWindow(t, 'static');
	const b = await makeWindow(t, 'static');
	const ph = mem.heapAlloc(4, true);
	const r = await call('dwmapi.dll', 'DwmRegisterThumbnail', [a, b, ph]);
	assert.equal(r.popped, 12);
	assert.equal(r.eax, 0);
	const h = mem.readU32(ph);
	const size = mem.heapAlloc(8, true);
	assert.equal((await call('dwmapi.dll', 'DwmQueryThumbnailSourceSize', [h, size])).eax, 0);
	const bw = t.win32.windows.get(b);
	assert.deepEqual([mem.readU32(size), mem.readU32(size + 4)], [bw.width, bw.height]);
	const props = mem.heapAlloc(48, true);
	mem.writeU32(props, 0x1 | 0x8);
	mem.writeU32(props + 12, 100);
	mem.writeU32(props + 40, 1);
	assert.equal((await call('dwmapi.dll', 'DwmUpdateThumbnailProperties', [h, props])).eax, 0);
	assert.equal((await call('dwmapi.dll', 'DwmUnregisterThumbnail', [h])).eax, 0);
	assert.equal((await call('dwmapi.dll', 'DwmUnregisterThumbnail', [h])).eax, 0x8007_0006);
	assert.equal((await call('dwmapi.dll', 'DwmRegisterThumbnail', [a, 0x999, ph])).eax, 0x8007_0057);
});

test('comctl32 #345 TaskDialogIndirect runs as a message box and maps the buttons back', async () => {
	const t = await createSubsystem();
	const { call, mem, strW } = t;
	let seen = null;
	t.win32.callbacks.onMessageBox = (e) => {
		seen = e;
		return 7; // IDNO: the second place
	};
	const cfg = mem.heapAlloc(96, true);
	mem.writeU32(cfg, 96);
	mem.writeU32(cfg + 16, 0x08); // TDCBF_CANCEL_BUTTON
	mem.writeU32(cfg + 20, strW('Notepad'));
	mem.writeU32(cfg + 24, 0xffff); // TD_WARNING_ICON
	mem.writeU32(cfg + 28, strW('Save changes?'));
	mem.writeU32(cfg + 32, strW('Untitled'));
	const btns = mem.heapAlloc(16, true);
	mem.writeU32(btns, 6);
	mem.writeU32(btns + 4, strW('Save'));
	mem.writeU32(btns + 8, 7);
	mem.writeU32(btns + 12, strW("Don't Save"));
	mem.writeU32(cfg + 36, 2);
	mem.writeU32(cfg + 40, btns);
	const out = mem.heapAlloc(4, true);
	const r = await call('comctl32.dll', 'Ordinal#345', [cfg, out, 0, 0]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 0);
	assert.equal(mem.readU32(out), 7);
	assert.equal(seen.caption, 'Notepad');
	assert.equal(seen.text, 'Save changes?\n\nUntitled');
	assert.equal(seen.type, 3 | 0x30);
	mem.writeU32(cfg, 12);
	assert.equal((await call('comctl32.dll', 'Ordinal#345', [cfg, out, 0, 0])).eax, 0x8007_0057);
});

test('gdi32 ext: 96 DPI private exports and session DIB sections', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const dc = (await call(G, 'CreateCompatibleDC', [0])).eax;
	assert.equal((await call(G, 'GetDCDpiScaleValue', [dc])).eax, 1);
	const vals = mem.heapAlloc(16, true);
	mem.writeU32(vals, 37);
	assert.equal((await call(G, 'ScaleValues', [dc, vals, 4])).eax, 1);
	assert.equal(mem.readU32(vals), 37);
	const rgn = (await call(G, 'CreateRectRgn', [0, 0, 10, 10])).eax;
	assert.equal((await call(G, 'ScaleRgn', [dc, rgn])).eax, 1);
	const bmi = mem.heapAlloc(44, true);
	mem.writeU32(bmi, 40);
	mem.writeU32(bmi + 4, 8);
	mem.writeU32(bmi + 8, 8);
	mem.writeU16(bmi + 12, 1);
	mem.writeU16(bmi + 14, 32);
	const bits = mem.heapAlloc(4, true);
	const r = await call(G, 'CreateSessionMappedDIBSection', [dc, bmi, 0, bits, 0]);
	assert.equal(r.popped, 20);
	assert.ok(r.eax !== 0);
	assert.ok(mem.readU32(bits) !== 0);
	assert.equal((await call(G, 'CreateBitmapFromDxSurface', [dc, 8, 8, 0, 0])).eax, 0);
	const info = mem.heapAlloc(8, true);
	assert.equal((await call(G, 'GetCurrentDpiInfo', [0, info])).eax, 1);
	assert.equal(mem.readU32(info), 96);
});
