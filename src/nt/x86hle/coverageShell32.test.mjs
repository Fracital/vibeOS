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
const sh = await import('./coverageShell32.ts');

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

const S = 'shell32.dll';
const guid = (mem, s) => {
	const p = mem.heapAlloc(16, true);
	const h = s.replace(/[{}-]/g, '');
	mem.writeU32(p, parseInt(h.slice(0, 8), 16));
	mem.writeU16(p + 4, parseInt(h.slice(8, 12), 16));
	mem.writeU16(p + 6, parseInt(h.slice(12, 16), 16));
	for (let i = 0; i < 8; i++) mem.writeU8(p + 8 + i, parseInt(h.slice(16 + i * 2, 18 + i * 2), 16));
	return p;
};
const IID_IShellItem = '{43826D1E-E718-42EE-BC55-A1E261C37BFE}';
const IID_IShellFolder = '{000214E6-0000-0000-C000-000000000046}';
const IID_IPropertyStore = '{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}';

test('shell32 coverage: pure helpers', () => {
	assert.deepEqual(sh.parseIconLocation('"C:\\a b\\x.dll",-12'), { file: 'C:\\a b\\x.dll', index: -12 });
	assert.deepEqual(sh.parseIconLocation('shell32.dll'), { file: 'shell32.dll', index: 0 });
	assert.deepEqual(sh.cleanupSpec('C:\\dir', 'a:b?.txt'), { name: 'a-b-.txt', flags: 1 });
	assert.equal(sh.checkEscapes('a b', 10), '"a b"');
	assert.equal(sh.checkEscapes('a b', 4), 'a b');
	assert.equal(sh.checkEscapes('ab', 10), 'ab');
	assert.equal(sh.dirName('C:\\a'), 'C:\\');
	assert.equal(sh.dirName('C:\\a\\b.txt'), 'C:\\a');
	assert.equal(sh.baseName('C:\\a\\b.txt'), 'b.txt');
	let ini = sh.iniSet('', '.ShellClassInfo', 'InfoTip', 'hello');
	ini = sh.iniSet(ini, '.ShellClassInfo', 'IconIndex', '3');
	assert.equal(sh.iniGet(ini, '.shellclassinfo', 'infotip'), 'hello');
	ini = sh.iniSet(ini, '.ShellClassInfo', 'InfoTip', null);
	assert.equal(sh.iniGet(ini, '.ShellClassInfo', 'InfoTip'), null);
	assert.equal(sh.iniGet(ini, '.ShellClassInfo', 'IconIndex'), '3');
	const drop = sh.dropFilesBytes(['C:\\a', 'C:\\b']);
	assert.equal(drop[0], 20);
	assert.equal(drop[16], 1);
	const link = sh.buildShellLink('C:\\docs\\a.txt', { isFile: true, isDirectory: false, size: 5, mtimeMs: 0 });
	assert.equal(link[0], 0x4c);
	assert.equal(link[4], 0x01);
	assert.equal(link[5], 0x14);
});

test('shell32 coverage: TCHAR ordinals pick the W forms on NT', async () => {
	const { call, mem, strW, putFile } = await createSubsystem();
	const r = await call(S, 'Ordinal#29', [strW('C:\\')]);
	assert.equal(r.popped, 4);
	assert.equal(r.eax, 1);
	assert.equal((await call(S, 'Ordinal#29', [strW('C:\\dir')])).eax, 0);
	const buf = mem.heapAlloc(520, true);
	mem.writeWString(buf, 'C:\\dir\\file.txt', 260);
	assert.equal((await call(S, 'Ordinal#250', [buf])).popped, 4);
	assert.equal(mem.readWString(buf), 'C:\\dir\\file');
	mem.writeWString(buf, '"C:\\x.dll",5', 260);
	assert.equal((await call(S, 'Ordinal#249', [buf])).eax, 5);
	assert.equal(mem.readWString(buf), 'C:\\x.dll');
	mem.writeWString(buf, 'C:\\dir\\file.txt', 260);
	assert.equal((await call(S, 'Ordinal#31', [buf])).eax, buf + 'C:\\dir\\file'.length * 2);
	const sp = strW('a/b*c');
	const cl = await call(S, 'Ordinal#171', [strW('C:\\'), sp]);
	assert.equal(cl.eax, 1);
	assert.equal(mem.readWString(sp), 'a-b-c');
	const pf = await call(S, 'Ordinal#58', [strW('one,two,three'), 2, buf, 16]);
	assert.equal(pf.popped, 16);
	assert.equal(mem.readWString(buf), 'two');

	await putFile('C:\\Temp\\New Folder', 'x');
	const r75 = await call(S, 'Ordinal#75', [buf, strW('C:\\Temp'), strW('NEWFOL'), strW('New Folder')]);
	assert.equal(r75.popped, 16);
	assert.equal(mem.readWString(buf), 'C:\\Temp\\New Folder (2)');

	const clsid = mem.heapAlloc(16, true);
	assert.equal((await call(S, 'Ordinal#147', [strW('{20D04FE0-3AEA-1069-A2D8-08002B30309D}'), clsid])).eax, 0);
	assert.equal(mem.readU32(clsid), 0x20d04fe0);
	assert.equal((await call(S, 'Ordinal#147', [strW('nope'), clsid])).eax, 0x8004_01f3);
	const n = await call(S, 'Ordinal#203', [1234567, buf]);
	assert.equal(mem.readWString(buf), '1,234,567');
	assert.equal(n.eax, buf);
});

test('shell32 coverage: directories, environment, executables', async () => {
	const { call, mem, strW, strA, win32, putFile, kernel, posix } = await createSubsystem();
	const r = await call(S, 'SHCreateDirectoryExW', [0, strW('C:\\Work\\a\\b'), 0]);
	assert.equal(r.popped, 12);
	assert.equal(r.eax, 0);
	assert.ok((await kernel.fs.stat(posix('C:\\Work\\a\\b'))).isDirectory);
	assert.equal((await call(S, 'SHCreateDirectoryExW', [0, strW('C:\\Work\\a'), 0])).eax, 183);
	assert.equal((await call(S, 'SHCreateDirectoryExW', [0, strW('rel\\x'), 0])).eax, 161);

	const pp = mem.heapAlloc(520, true);
	assert.equal((await call(S, 'SHPathPrepareForWriteW', [0, 0, strW('C:\\Work\\c\\f.txt'), 4])).eax, 0x8007_0003);
	assert.equal((await call(S, 'SHPathPrepareForWriteW', [0, 0, strW('C:\\Work\\c\\f.txt'), 5])).eax, 0);
	const sub = await call(S, 'SHGetFolderPathAndSubDirW', [0, 0x1a, 0, 0, strW('Vendor\\App'), pp]);
	assert.equal(sub.eax, 0x8007_0002);
	assert.match(mem.readWString(pp), /\\Vendor\\App$/);
	assert.equal(
		(await call(S, 'SHGetFolderPathAndSubDirW', [0, 0x1a | 0x8000, 0, 0, strW('Vendor\\App'), pp])).eax,
		0
	);

	win32.env.set('WINDIR', 'C:\\WINDOWS');
	const env = mem.heapAlloc(64 * 2, true);
	mem.writeWString(env, '%WINDIR%\\x', 64);
	const d = await call(S, 'DoEnvironmentSubstW', [env, 64]);
	assert.equal(d.eax, (1 << 16) | ('C:\\WINDOWS\\x'.length + 1));
	assert.equal(mem.readWString(env), 'C:\\WINDOWS\\x');
	mem.writeWString(env, '%WINDIR%\\x', 64);
	assert.equal((await call(S, 'DoEnvironmentSubstW', [env, 5])).eax, 5);

	await putFile('C:\\Docs\\note.txt', 'hello');
	const res = mem.heapAlloc(260, true);
	const fe = await call(S, 'FindExecutableA', [strA('C:\\Docs\\note.txt'), 0, res]);
	assert.equal(fe.popped, 12);
	assert.equal(fe.eax, 33);
	assert.match(mem.readCString(res), /notepad\.exe$/i);
	assert.equal((await call(S, 'FindExecutableA', [strA('C:\\Docs\\missing.txt'), 0, res])).eax, 2);
	await putFile('C:\\Docs\\x.qqq', 'z');
	assert.equal((await call(S, 'FindExecutableA', [strA('x.qqq'), strA('C:\\Docs'), res])).eax, 31);
});

test('shell32 coverage: shell items, folders and PIDLs', async () => {
	const { call, comCall, mem, strW, putFile } = await createSubsystem();
	await putFile('C:\\Data\\a.txt', 'abc');
	await putFile('C:\\Data\\b.txt', 'de');
	const ppv = mem.heapAlloc(16, true);
	const out = mem.heapAlloc(16, true);
	const iidItem = guid(mem, IID_IShellItem);
	const r = await call(S, 'SHCreateItemFromParsingName', [strW('C:\\Data\\a.txt'), 0, iidItem, ppv]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 0);
	const item = mem.readU32(ppv);
	// IShellItem::GetDisplayName(SIGDN_FILESYSPATH)
	assert.equal(await comCall(item, 5, [0x8005_8000, out]), 0);
	assert.equal(mem.readWString(mem.readU32(out)), 'C:\\Data\\a.txt');
	assert.equal(await comCall(item, 5, [0, out]), 0);
	assert.equal(mem.readWString(mem.readU32(out)), 'a.txt');
	// GetAttributes: SFGAO_FILESYSTEM set, SFGAO_FOLDER clear
	assert.equal(await comCall(item, 6, [0x4000_0000, out]), 0);
	assert.equal(await comCall(item, 6, [0x2000_0000, out]), 1);
	// GetParent, then its parsing path
	assert.equal(await comCall(item, 4, [out]), 0);
	const parent = mem.readU32(out);
	assert.equal(await comCall(parent, 5, [0x8002_8000, out]), 0);
	assert.equal(mem.readWString(mem.readU32(out)), 'C:\\Data');
	assert.equal(
		(await call(S, 'SHCreateItemFromParsingName', [strW('C:\\Data\\none.txt'), 0, iidItem, ppv])).eax,
		0x8007_0002
	);

	// item -> PIDL -> name, and the older SHGetPathFromIDList accepts it
	assert.equal((await call(S, 'SHGetIDListFromObject', [item, ppv])).eax, 0);
	const pidl = mem.readU32(ppv);
	assert.equal((await call(S, 'SHGetNameFromIDList', [pidl, 0x8005_8000, out])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(out)), 'C:\\Data\\a.txt');
	const pathBuf = mem.heapAlloc(520, true);
	assert.equal((await call(S, 'SHGetPathFromIDListW', [pidl, pathBuf])).eax, 1);
	assert.equal(mem.readWString(pathBuf), 'C:\\Data\\a.txt');
	assert.equal((await call(S, 'Ordinal#15', [pidl, pathBuf])).eax, 1);
	assert.equal(mem.readWString(pathBuf), 'C:\\Data\\a.txt');
	// ILGetNext walks [My Computer][C:\][Data][a.txt]
	let p = pidl;
	let count = 0;
	while (mem.readU16(p) !== 0) {
		p = (await call(S, 'Ordinal#153', [p])).eax;
		count++;
	}
	assert.equal(count, 4);

	// SHBindToParent: the Data folder and the last item, which it names
	const iidFolder = guid(mem, IID_IShellFolder);
	const last = mem.heapAlloc(4, true);
	assert.equal((await call(S, 'SHBindToParent', [pidl, iidFolder, ppv, last])).eax, 0);
	const folder = mem.readU32(ppv);
	const strret = mem.heapAlloc(264, true);
	// IShellFolder::GetDisplayNameOf(SHGDN_INFOLDER | SHGDN_FORPARSING)
	assert.equal(await comCall(folder, 11, [mem.readU32(last), 0x8001, strret]), 0);
	assert.equal(mem.readU32(strret), 0);
	assert.equal(mem.readWString(mem.readU32(strret + 4)), 'a.txt');
	// EnumObjects(SHCONTF_NONFOLDERS) lists both files
	assert.equal(await comCall(folder, 4, [0, 0x40, out]), 0);
	const en = mem.readU32(out);
	const rg = mem.heapAlloc(16, true);
	const fetched = mem.heapAlloc(4, true);
	assert.equal(await comCall(en, 3, [4, rg, fetched]), 1);
	assert.equal(mem.readU32(fetched), 2);
	assert.equal(await comCall(folder, 11, [mem.readU32(rg + 4), 1, strret]), 0);
	assert.equal(mem.readWString(mem.readU32(strret + 4)), 'b.txt');
	// ParseDisplayName of a child, then ILFindChild finds it under the folder PIDL
	const childPidl = mem.heapAlloc(4, true);
	assert.equal(await comCall(folder, 3, [0, 0, strW('b.txt'), 0, childPidl, 0]), 0);
	assert.equal(await comCall(folder, 11, [mem.readU32(childPidl), 1, strret]), 0);
	assert.equal(mem.readWString(mem.readU32(strret + 4)), 'b.txt');
	assert.equal((await call(S, 'Ordinal#24', [pidl, pidl])).eax, p);

	// a data object over the item offers CF_HDROP
	assert.equal(
		(
			await call(S, 'SHCreateShellItemArrayFromShellItem', [
				item,
				guid(mem, '{B63EA76D-1F85-456F-A19C-48159EFA858B}'),
				ppv,
			])
		).eax,
		0
	);
	const arr = mem.readU32(ppv);
	assert.equal(await comCall(arr, 7, [out]), 0);
	assert.equal(mem.readU32(out), 1);
});

test('shell32 coverage: appbars, recent documents, window properties, folder settings', async () => {
	const { call, comCall, mem, strW, win32, kernel, posix, putFile } = await createSubsystem();
	const abd = mem.heapAlloc(36, true);
	mem.writeU32(abd, 36);
	const t = await call(S, 'SHAppBarMessage', [5, abd]);
	assert.equal(t.popped, 8);
	assert.equal(t.eax, 1);
	assert.equal(mem.readU32(abd + 12), 3);
	assert.equal(mem.readU32(abd + 28), win32.screenHeight);
	const taskbarTop = mem.readU32(abd + 20);
	assert.ok(taskbarTop > 0 && taskbarTop < win32.screenHeight);
	mem.writeU32(abd + 4, 0x4242);
	assert.equal((await call(S, 'SHAppBarMessage', [0, abd])).eax, 1);
	assert.equal((await call(S, 'SHAppBarMessage', [0, abd])).eax, 0);
	mem.writeU32(abd + 12, 3);
	[0, win32.screenHeight - 50, win32.screenWidth, win32.screenHeight].forEach((v, i) =>
		mem.writeU32(abd + 16 + i * 4, v)
	);
	assert.equal((await call(S, 'SHAppBarMessage', [2, abd])).eax, 1);
	assert.equal(mem.readU32(abd + 28), taskbarTop);
	assert.equal((await call(S, 'SHAppBarMessage', [4, abd])).eax, 2);

	await putFile('C:\\Docs\\report.txt', 'r');
	await call(S, 'SHAddToRecentDocs', [3, strW('C:\\Docs\\report.txt')]);
	const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\RecentDocs';
	const mru = kernel.registry.queryValue(key, 'MRUListEx');
	assert.equal(mru.data.length, 8);
	assert.ok(kernel.registry.queryValue(`${key}\\.txt`, 'MRUListEx'));
	const recent = mem.heapAlloc(520, true);
	await call(S, 'SHGetFolderPathW', [0, 0x28, 0, 0, recent]);
	const lnk = await kernel.fs.readFileBytes(posix(`${mem.readWString(recent)}\\Recent\\report.txt.lnk`));
	assert.equal(lnk[0], 0x4c);
	await call(S, 'SHAddToRecentDocs', [3, strW('C:\\Docs\\report.txt')]);
	assert.equal(kernel.registry.queryValue(key, 'MRUListEx').data.length, 8, 'a repeat moves, not adds');
	await call(S, 'SHAddToRecentDocs', [3, 0]);
	assert.equal(kernel.registry.queryValue(key, 'MRUListEx'), null);

	win32.windows.set(0x7000, { hwnd: 0x7000, className: 'X', text: '', extraBytes: new Map() });
	const ppv = mem.heapAlloc(4, true);
	assert.equal((await call(S, 'SHGetPropertyStoreForWindow', [0x7000, guid(mem, IID_IPropertyStore), ppv])).eax, 0);
	const store = mem.readU32(ppv);
	const pkey = mem.heapAlloc(20, true);
	mem.writeBytes(pkey, mem.readBytes(guid(mem, '{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}'), 16));
	mem.writeU32(pkey + 16, 5);
	const pv = mem.heapAlloc(16, true);
	mem.writeU16(pv, 31);
	mem.writeU32(pv + 8, strW('Vendor.App'));
	assert.equal(await comCall(store, 6, [pkey, pv]), 0);
	const got = mem.heapAlloc(16, true);
	assert.equal(await comCall(store, 5, [pkey, got]), 0);
	assert.equal(mem.readU16(got), 31);
	assert.equal(mem.readWString(mem.readU32(got + 8)), 'Vendor.App');
	assert.equal(await comCall(store, 3, [got]), 0);
	assert.equal(mem.readU32(got), 1);

	await kernel.fs.mkdir(posix('C:\\Custom'), { recursive: true });
	const fcs = mem.heapAlloc(60, true);
	mem.writeU32(fcs, 60);
	mem.writeU32(fcs + 4, 0x4 | 0x10);
	mem.writeU32(fcs + 24, strW('My tip'));
	mem.writeU32(fcs + 40, strW('C:\\icons.dll'));
	mem.writeU32(fcs + 48, 7);
	assert.equal((await call(S, 'Ordinal#709', [fcs, strW('C:\\Custom'), 2])).eax, 0);
	const tip = mem.heapAlloc(128, true);
	const icon = mem.heapAlloc(520, true);
	mem.zero(fcs, 60);
	mem.writeU32(fcs, 60);
	mem.writeU32(fcs + 4, 0x4 | 0x10);
	mem.writeU32(fcs + 24, tip);
	mem.writeU32(fcs + 28, 64);
	mem.writeU32(fcs + 40, icon);
	mem.writeU32(fcs + 44, 260);
	assert.equal((await call(S, 'Ordinal#709', [fcs, strW('C:\\Custom'), 1])).eax, 0);
	assert.equal(mem.readWString(tip), 'My tip');
	assert.equal(mem.readWString(icon), 'C:\\icons.dll');
	assert.equal(mem.readU32(fcs + 48), 7);

	const sii = mem.heapAlloc(536, true);
	mem.writeU32(sii, 536);
	assert.equal((await call(S, 'SHGetStockIconInfo', [3, 0, sii])).eax, 0);
	assert.equal(mem.readU32(sii + 12), 3);
	assert.match(mem.readWString(sii + 16), /shell32\.dll$/i);
	mem.writeU32(sii, 100);
	assert.equal((await call(S, 'SHGetStockIconInfo', [3, 0, sii])).eax, 0x8007_0057);
	const rc = mem.heapAlloc(16, true);
	const nid = mem.heapAlloc(28, true);
	mem.writeU32(nid, 28);
	assert.equal((await call(S, 'Shell_NotifyIconGetRect', [nid, rc])).eax, 0);
	assert.equal(mem.readU32(rc + 8) - mem.readU32(rc), 16);
});
