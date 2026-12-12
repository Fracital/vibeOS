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
const { def } = await import('./apiCoverageCore.ts');
const { RegValueType } = await import('../types.ts');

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
		async rename(a, b) {
			const v = files.get(a);
			if (!v) throw enoent(a);
			files.delete(a);
			files.set(b, v);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			if (dirs.has(p)) return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1_700_000_000_000 };
			const b = files.get(p);
			if (b) return { isFile: true, isDirectory: false, size: b.length, mtimeMs: 1_700_000_000_000 };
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
	// window procedures run on the CPU, and HLE thunks they reach dispatch as usual
	const callbacks = {
		onInvokeWndProc: (proc, hwnd, msg, wParam, lParam) =>
			cpu.callGuestStdcallAsync(proc, [hwnd, msg, wParam, lParam], async (thunk) => {
				if (!win32.tryDispatchSync(cpu, thunk)) await win32.dispatch(cpu, thunk);
			}),
	};
	const win32 = new Win32HleSubsystem(kernel, mem, imports, { callbacks });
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
	const posix = (w) => kernel.objectManager.windowsToPosix(w);
	const putFile = (w, text) => kernel.fs.writeFileBytes(posix(w), enc.encode(text));
	return { kernel, mem, cpu, win32, imports, call, callThunk, comCall, strA, strW, posix, putFile };
}

const SH = 'shlwapi.dll';
const SH32 = 'shell32.dll';
const HKCU = 0x8000_0001;
const IE_INTL = 'HKCU\\Software\\Microsoft\\Internet Explorer\\International';
const IID_IShellFolder = '{000214E6-0000-0000-C000-000000000046}';
const IID_IShellItem = '{43826D1E-E718-42EE-BC55-A1E261C37BFE}';
const IID_IDataObject = '{0000010E-0000-0000-C000-000000000046}';
const IID_IStream = '{0000000C-0000-0000-C000-000000000046}';

const guid = (mem, s) => {
	const p = mem.heapAlloc(16, true);
	const h = s.replace(/[{}-]/g, '');
	mem.writeU32(p, parseInt(h.slice(0, 8), 16));
	mem.writeU16(p + 4, parseInt(h.slice(8, 12), 16));
	mem.writeU16(p + 6, parseInt(h.slice(12, 16), 16));
	for (let i = 0; i < 8; i++) mem.writeU8(p + 8 + i, parseInt(h.slice(16 + i * 2, 18 + i * 2), 16));
	return p;
};

// a guest COM object whose methods are HLE handlers registered for the test
let fakeSeq = 0;
function fakeCom(t, methods) {
	const { mem, imports } = t;
	const name = `Fake${++fakeSeq}`;
	const all = [
		['QueryInterface', 3, (c) => c.ret(0x8000_4002)],
		['AddRef', 1, (c) => c.ret(2)],
		['Release', 1, (c) => c.ret(1)],
		...methods,
	];
	const vt = mem.heapAlloc(all.length * 4, true);
	all.forEach(([m, argc, h], i) => {
		def('vibe-test.dll', `${name}::${m}`, argc, h);
		mem.writeU32(vt + i * 4, imports.register('vibe-test.dll', `${name}::${m}`).thunkAddr);
	});
	const obj = mem.heapAlloc(8, true);
	mem.writeU32(obj, vt);
	return obj;
}

test('shlwapi #14/#15 GetAcceptLanguages: the registry list, the locale default, S_FALSE for an empty list', async () => {
	const { call, mem, kernel } = await createSubsystem();
	const reg = kernel.registry;
	reg.deleteKey(IE_INTL);
	const buf = mem.heapAlloc(64, true);
	const pcch = mem.heapAlloc(4, true);
	mem.writeU32(pcch, 64);
	let r = await call(SH, 'Ordinal#14', [buf, pcch]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax, 0x8000_4005, 'no International key: E_FAIL');

	reg.createKey(IE_INTL);
	mem.writeU32(pcch, 64);
	r = await call(SH, 'GetAcceptLanguagesA', [buf, pcch]);
	assert.equal(r.eax, 0);
	assert.equal(mem.readCString(buf), 'en-us');
	assert.equal(mem.readU32(pcch), 5);

	reg.setValue(IE_INTL, 'AcceptLanguage', { type: RegValueType.REG_SZ, data: 'de,en-us;q=0.5' });
	mem.writeU32(pcch, 64);
	assert.equal((await call(SH, 'Ordinal#14', [buf, pcch])).eax, 0);
	assert.equal(mem.readCString(buf), 'de,en-us;q=0.5');
	assert.equal(mem.readU32(pcch), 15, 'byte count with the NUL');
	mem.writeU32(pcch, 64);
	r = await call(SH, 'Ordinal#15', [buf, pcch]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax, 0);
	assert.equal(mem.readWString(buf), 'de,en-us;q=0.5');
	assert.equal(mem.readU32(pcch), 15);

	reg.setValue(IE_INTL, 'AcceptLanguage', { type: RegValueType.REG_SZ, data: '' });
	mem.writeU32(pcch, 64);
	assert.equal((await call(SH, 'GetAcceptLanguagesW', [buf, pcch])).eax, 1);
	assert.equal(mem.readWString(buf), '');
	assert.equal((await call(SH, 'GetAcceptLanguagesW', [0, pcch])).eax, 0x8000_4005);
	mem.writeU32(pcch, 0);
	assert.equal((await call(SH, 'GetAcceptLanguagesA', [buf, pcch])).eax, 0x8000_4005);
});

test('shlwapi registry streams: write back on Release, read-only copies, the shared empty stream', async () => {
	const { call, comCall, mem, strW, strA, kernel } = await createSubsystem();
	const reg = kernel.registry;
	const key = 'HKCU\\Software\\VibeStreams';
	reg.deleteKey(key);
	let r = await call(SH, 'SHOpenRegStream2W', [HKCU, strW('Software\\VibeStreams'), strW('Blob'), 0]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 0, 'read of a missing key: no stream');
	assert.equal(reg.hasKey(key), false);
	r = await call(SH, 'SHOpenRegStreamW', [HKCU, strW('Software\\VibeStreams'), strW('Blob'), 0]);
	const nul = r.eax;
	assert.ok(nul !== 0, 'SHOpenRegStream never returns NULL');
	const n = mem.heapAlloc(8, true);
	const data = mem.heapAlloc(64, true);
	assert.equal(await comCall(nul, 3, [data, 4, n]), 0x8000_4001);
	assert.equal(mem.readU32(n), 0);
	assert.equal(await comCall(nul, 1), 2);
	assert.equal(await comCall(nul, 2), 1);
	assert.equal((await call(SH, 'SHOpenRegStreamA', [HKCU, strA('Software\\VibeStreams'), 0, 0])).eax, nul);

	// STGM_WRITE creates the key; the bytes land as REG_BINARY on the final Release
	const w = (await call(SH, 'SHOpenRegStream2W', [HKCU, strW('Software\\VibeStreams'), strW('Blob'), 1])).eax;
	assert.ok(w !== 0);
	assert.equal(reg.hasKey(key), true);
	mem.writeBytes(data, enc.encode('abcdef'));
	assert.equal(await comCall(w, 4, [data, 6, n]), 0);
	assert.equal(mem.readU32(n), 6);
	assert.equal(await comCall(w, 5, [2, 0, 0, n]), 0); // Seek(2, STREAM_SEEK_SET)
	assert.equal(mem.readU32(n), 2);
	mem.writeBytes(data, enc.encode('XY'));
	assert.equal(await comCall(w, 4, [data, 2, 0]), 0);
	assert.equal(await comCall(w, 5, [0, 0, 3, n]), 0x8003_0057, 'bad origin');
	assert.equal(await comCall(w, 5, [-1 >>> 0, 0xffff_ffff, 0, n]), 0x8003_0001, 'negative position');
	const stat = mem.heapAlloc(72, true);
	assert.equal(await comCall(w, 12, [stat, 1]), 0);
	assert.equal(mem.readU32(stat + 4), 2);
	assert.equal(mem.readU32(stat + 8), 6);
	assert.equal(mem.readU32(stat + 40), 1);
	assert.equal(await comCall(w, 2), 0);
	let v = reg.queryValue(key, 'Blob');
	assert.equal(v.type, RegValueType.REG_BINARY);
	assert.equal(dec.decode(v.data), 'abXYef');

	// STGM_READ reads the value and never writes it back
	const rd = (await call(SH, 'SHOpenRegStream2A', [HKCU, strA('Software\\VibeStreams'), strA('Blob'), 0])).eax;
	mem.zero(data, 64);
	assert.equal(await comCall(rd, 3, [data, 64, n]), 0);
	assert.equal(mem.readU32(n), 6);
	assert.equal(dec.decode(mem.readBytes(data, 6)), 'abXYef');
	assert.equal(await comCall(rd, 3, [data, 4, n]), 0);
	assert.equal(mem.readU32(n), 0, 'at the end: S_OK with nothing read');
	assert.equal(await comCall(rd, 6, [0, 0]), 0); // SetSize(0)
	assert.equal(await comCall(rd, 2), 0);
	assert.equal(dec.decode(reg.queryValue(key, 'Blob').data), 'abXYef');

	// STGM_READWRITE emptied: the value goes, the key stays (the caller named it)
	const rw = (await call(SH, 'SHOpenRegStreamW', [HKCU, strW('Software\\VibeStreams'), strW('Blob'), 2])).eax;
	assert.equal(await comCall(rw, 6, [0, 0]), 0);
	assert.equal(await comCall(rw, 2), 0);
	assert.equal(reg.queryValue(key, 'Blob'), null);
	assert.equal(reg.hasKey(key), true);

	// the default value: an empty stream removes the key it left empty
	const dv = (await call(SH, 'SHOpenRegStream2W', [HKCU, strW('Software\\VibeStreams'), 0, 2])).eax;
	mem.writeBytes(data, enc.encode('zz'));
	assert.equal(await comCall(dv, 4, [data, 2, 0]), 0);
	assert.equal(await comCall(dv, 2), 0);
	assert.equal(dec.decode(reg.queryValue(key, '').data), 'zz');
	const dv2 = (await call(SH, 'SHOpenRegStream2W', [HKCU, strW('Software\\VibeStreams'), 0, 2])).eax;
	assert.equal(await comCall(dv2, 6, [0, 0]), 0);
	assert.equal(await comCall(dv2, 2), 0);
	assert.equal(reg.hasKey(key), false);
	assert.equal((await call(SH, 'SHOpenRegStream2W', [0, strW('x'), 0, 2])).eax, 0, 'NULL key');
});

test('shlwapi SHCreateStreamWrapper: reads streams back to back on IE 5, fails from XP on', async () => {
	const t = await createSubsystem();
	const { call, comCall, mem, win32 } = t;
	const pp = mem.heapAlloc(4, true);
	const n = mem.heapAlloc(4, true);
	const buf = mem.heapAlloc(32, true);
	const stream = async (text) => {
		assert.equal((await call('ole32.dll', 'CreateStreamOnHGlobal', [0, 1, pp])).eax, 0);
		const s = mem.readU32(pp);
		mem.writeBytes(buf, enc.encode(text));
		await comCall(s, 4, [buf, text.length, n]);
		await comCall(s, 5, [0, 0, 0, 0]);
		return s;
	};
	const arr = mem.heapAlloc(8, true);
	mem.writeU32(arr, await stream('abc'));
	mem.writeU32(arr + 4, await stream('defg'));
	mem.writeU32(pp, 0x1234);
	let r = await call(SH, 'SHCreateStreamWrapper', [arr, 2, 0, pp]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 0x8000_4005, 'XP shlwapi');
	assert.equal(mem.readU32(pp), 0);

	win32.compatProfile = 'win2k';
	assert.equal((await call(SH, 'SHCreateStreamWrapper', [arr, 2, 2, pp])).eax, 0x8007_0057, 'STGM_READ only');
	assert.equal((await call(SH, 'SHCreateStreamWrapper', [arr, 6, 0, pp])).eax, 0x8000_4005, 'five streams at most');
	assert.equal((await call(SH, 'SHCreateStreamWrapper', [arr, 2, 0, pp])).eax, 0);
	const wrap = mem.readU32(pp);
	mem.zero(buf, 32);
	assert.equal(await comCall(wrap, 3, [buf, 5, n]), 0);
	assert.equal(dec.decode(mem.readBytes(buf, 5)), 'abcde');
	assert.equal(await comCall(wrap, 3, [buf, 10, n]), 1, 'S_FALSE: short read');
	assert.equal(mem.readU32(n), 2);
	assert.equal(dec.decode(mem.readBytes(buf, 2)), 'fg');
	assert.equal(await comCall(wrap, 4, [buf, 1, n]), 0x8000_4001);
	assert.equal(await comCall(wrap, 5, [0, 0, 0, 0]), 0x8000_4001);
	assert.equal(mem.readU32(mem.readU32(arr) + 4), 2, 'the wrapper holds each stream');
	assert.equal(await comCall(wrap, 2), 0);
	assert.equal(mem.readU32(mem.readU32(arr) + 4), 1);
});

test('shell32 SHCreateShellFolderView: a DefView window with the folder items in a list view', async () => {
	const t = await createSubsystem();
	const { call, comCall, mem, strW, putFile, win32 } = t;
	await putFile('C:\\Data\\a.txt', 'abc');
	await putFile('C:\\Data\\b.txt', 'de');
	const ppv = mem.heapAlloc(4, true);
	assert.equal((await call(SH32, 'SHCreateItemFromParsingName', [strW('C:\\Data\\a.txt'), 0, guid(mem, IID_IShellItem), ppv])).eax, 0);
	assert.equal((await call(SH32, 'SHGetIDListFromObject', [mem.readU32(ppv), ppv])).eax, 0);
	const pidl = mem.readU32(ppv);
	const last = mem.heapAlloc(4, true);
	assert.equal((await call(SH32, 'SHBindToParent', [pidl, guid(mem, IID_IShellFolder), ppv, last])).eax, 0);
	const folder = mem.readU32(ppv);

	const msgs = [];
	const cb = fakeCom(t, [['MessageSFVCB', 4, (c) => {
		msgs.push([c.arg(1), c.arg(2)]);
		c.ret(0x8000_4001);
	}]]);
	const frame = (await call('user32.dll', 'CreateWindowExW', [0, strW('Static'), strW('frame'), 0x10cf_0000, 0, 0, 400, 300, 0, 0, 0, 0])).eax;
	assert.ok(frame !== 0);
	const browser = fakeCom(t, [['GetWindow', 2, (c) => {
		c.mem.writeU32(c.arg(1), frame);
		c.ret(0);
	}]]);

	const sfv = mem.heapAlloc(16, true);
	mem.writeU32(sfv, 12);
	mem.writeU32(sfv + 4, folder);
	assert.equal((await call(SH32, 'SHCreateShellFolderView', [sfv, ppv])).eax, 0x8007_0057, 'cbSize checked');
	mem.writeU32(sfv, 16);
	mem.writeU32(sfv + 12, cb);
	let r = await call(SH32, 'SHCreateShellFolderView', [sfv, ppv]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax, 0);
	const view = mem.readU32(ppv);
	assert.equal(await comCall(view, 0, [guid(mem, '{000214E3-0000-0000-C000-000000000046}'), ppv]), 0);
	assert.equal(mem.readU32(ppv), view);
	await comCall(view, 2);

	const fs = mem.heapAlloc(8, true);
	mem.writeU32(fs, 4); // FVM_DETAILS
	mem.writeU32(fs + 4, 0x40); // FWF_SINGLESEL
	const rc = mem.heapAlloc(16, true);
	mem.writeU32(rc + 8, 300);
	mem.writeU32(rc + 12, 200);
	const phwnd = mem.heapAlloc(4, true);
	assert.equal(await comCall(view, 9, [0, fs, browser, rc, phwnd]), 0); // CreateViewWindow
	const hwnd = mem.readU32(phwnd);
	const w = win32.windows.get(hwnd);
	assert.equal(w.className, 'SHELLDLL_DefView');
	assert.equal(w.parentHwnd, frame);
	assert.deepEqual(msgs.find((m) => m[0] === 15), [15, hwnd], 'SFVM_WINDOWCREATED');
	const list = [...win32.windows.values()].find((x) => x.parentHwnd === hwnd);
	assert.equal(list.className.toLowerCase(), 'syslistview32');
	assert.equal(list.style & 0x7, 0x5, 'LVS_REPORT | LVS_SINGLESEL');
	assert.equal((await call('user32.dll', 'SendMessageW', [list.hwnd, 0x1004, 0, 0])).eax, 2);
	const text = mem.heapAlloc(64, true);
	const item = mem.heapAlloc(40, true);
	mem.writeU32(item + 20, text);
	mem.writeU32(item + 24, 32);
	await call('user32.dll', 'SendMessageW', [list.hwnd, 0x1073, 1, item]);
	assert.equal(mem.readWString(text), 'b.txt');
	assert.equal(await comCall(view, 3, [ppv]), 0); // GetWindow
	assert.equal(mem.readU32(ppv), hwnd);
	assert.equal(await comCall(view, 11, [fs]), 0); // GetCurrentInfo
	assert.equal(mem.readU32(fs), 4);

	// nothing selected yet; SelectItem(a.txt) then the selection's data object
	assert.equal(await comCall(view, 15, [1, guid(mem, IID_IDataObject), ppv]), 0x8000_4005);
	assert.equal(await comCall(view, 14, [mem.readU32(last), 0x5]), 0); // SVSI_SELECT | SVSI_DESELECTOTHERS
	assert.equal((await call('user32.dll', 'SendMessageW', [list.hwnd, 0x1032, 0, 0])).eax, 1);
	assert.equal(await comCall(view, 15, [1, guid(mem, IID_IDataObject), ppv]), 0);
	assert.ok(mem.readU32(ppv) !== 0);
	assert.equal(await comCall(view, 15, [2, guid(mem, IID_IDataObject), ppv]), 0, 'SVGIO_ALLVIEW');
	assert.equal(await comCall(view, 15, [7, guid(mem, IID_IDataObject), ppv]), 0x8007_0057);

	// WM_SIZE reaches the view's window procedure, which sizes the list and tells the callback
	await call('user32.dll', 'MoveWindow', [hwnd, 0, 0, 250, 150, 1]);
	assert.equal(list.width, 250);
	assert.equal(list.height, 150);
	assert.ok(msgs.some((m) => m[0] === 57), 'SFVM_SIZE');
	assert.equal(await comCall(view, 9, [0, fs, browser, rc, phwnd]), 0x8000_4005, 'one window per view');
	assert.equal(await comCall(view, 10), 0); // DestroyViewWindow
	assert.equal(win32.windows.has(hwnd), false);
	assert.equal(await comCall(view, 2), 0);
});

test('shell32 SHCreateQueryCancelAutoPlayMoniker: the class moniker of CLSID_QueryCancelAutoPlay', async () => {
	const { call, comCall, mem } = await createSubsystem();
	assert.equal((await call(SH32, 'SHCreateQueryCancelAutoPlayMoniker', [0])).eax, 0x8007_0057);
	const pp = mem.heapAlloc(8, true);
	const r = await call(SH32, 'SHCreateQueryCancelAutoPlayMoniker', [pp]);
	assert.equal(r.popped, 4);
	assert.equal(r.eax, 0);
	const mk = mem.readU32(pp);
	const out = mem.heapAlloc(16, true);
	assert.equal(await comCall(mk, 20, [0, 0, out]), 0); // GetDisplayName
	assert.equal(mem.readWString(mem.readU32(out)), 'clsid:331F1768-05A9-4DDD-B86E-DAE34DDC998A:');
	assert.equal(await comCall(mk, 22, [out]), 0); // IsSystemMoniker
	assert.equal(mem.readU32(out), 7, 'MKSYS_CLASSMONIKER');
	assert.equal(await comCall(mk, 14, [out]), 0); // Hash
	assert.equal(mem.readU32(out), 0x331f_1768);
	assert.equal(await comCall(mk, 3, [out]), 0); // GetClassID
	assert.equal(mem.readU32(out), 0x31a);
	assert.equal(await comCall(mk, 0, [guid(mem, '{0000000F-0000-0000-C000-000000000046}'), out]), 0);
	assert.equal(mem.readU32(out), mk);
	await call(SH32, 'SHCreateQueryCancelAutoPlayMoniker', [pp + 4]);
	assert.equal(await comCall(mk, 13, [mem.readU32(pp + 4)]), 0, 'IsEqual');
	assert.equal(await comCall(mk, 10, [0, 0, out, 0]), 0x0004_01e2, 'MK_S_REDUCED_TO_SELF');

	// IPersistStream::Save writes the CLSID and an empty extra-data length
	assert.equal((await call('ole32.dll', 'CreateStreamOnHGlobal', [0, 1, out])).eax, 0);
	const st = mem.readU32(out);
	assert.equal(await comCall(mk, 6, [st, 1]), 0);
	const stat = mem.heapAlloc(72, true);
	await comCall(st, 12, [stat, 1]);
	assert.equal(mem.readU32(stat + 8), 20);
	await comCall(st, 5, [0, 0, 0, 0]);
	const buf = mem.heapAlloc(20, true);
	await comCall(st, 3, [buf, 20, 0]);
	assert.equal(mem.readU32(buf), 0x331f_1768);
	assert.equal(mem.readU32(buf + 16), 0);
});

test('uxtheme GetCurrentThemeName and shell32 #749 without and with a visual style', async () => {
	const { call, mem, kernel } = await createSubsystem();
	const reg = kernel.registry;
	const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\ThemeManager';
	reg.deleteKey(key);
	const name = mem.heapAlloc(520, true);
	const color = mem.heapAlloc(200, true);
	const size = mem.heapAlloc(200, true);
	let r = await call('uxtheme.dll', 'GetCurrentThemeName', [name, 260, color, 100, size, 100]);
	assert.equal(r.popped, 24);
	assert.equal(r.eax, 0x8007_0490, 'classic: ERROR_NOT_FOUND');
	assert.equal((await call(SH32, 'Ordinal#749', [])).popped, 0);
	reg.setValue(key, 'ThemeActive', { type: RegValueType.REG_SZ, data: '1' });
	reg.setValue(key, 'DllName', { type: RegValueType.REG_EXPAND_SZ, data: '%SystemRoot%\\resources\\Themes\\Luna\\luna.msstyles' });
	reg.setValue(key, 'ColorName', { type: RegValueType.REG_SZ, data: 'NormalColor' });
	reg.setValue(key, 'SizeName', { type: RegValueType.REG_SZ, data: 'NormalSize' });
	assert.equal((await call('uxtheme.dll', 'GetCurrentThemeName', [name, 260, color, 100, size, 100])).eax, 0);
	assert.match(mem.readWString(name), /^C:\\WINDOWS\\resources\\Themes\\Luna\\luna\.msstyles$/i);
	assert.equal(mem.readWString(color), 'NormalColor');
	assert.equal(mem.readWString(size), 'NormalSize');
	assert.equal((await call('uxtheme.dll', 'GetCurrentThemeName', [0, 0, 0, 0, 0, 0])).eax, 0x8000_4003);
});
