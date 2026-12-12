import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
const P = await import('./coverageShlwapiPrivate.ts');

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


const S = 'shlwapi.dll';

test('shlwapi private: pure helpers', () => {
	assert.deepEqual(P.parseUrlScheme('http://a/b'), { len: 4, scheme: 2 });
	assert.equal(P.parseUrlScheme('c:\\x'), null);
	assert.equal(P.parseUrlScheme('foo:bar').scheme, 0);
	assert.equal(P.pathIsValidChar(0x41, 0), true);
	assert.equal(P.pathIsValidChar(0x2a, 0), false);
	assert.equal(P.pathIsValidChar(0x2a, 0x2), true);
	assert.equal(P.pathIsValidChar(0x31, 0x100), true);
	assert.equal(P.pathIsValidChar(0x7c, 0x3ff), false);
	assert.equal(P.isCharSpaceW(0x3000), true);
	assert.equal(P.isCharSpaceW(0x41), false);
	assert.deepEqual(P.splitSearchPath(';C:\\a; ;C:\\b ;'), ['C:\\a', 'C:\\b']);
	assert.equal(P.mapWin32ErrorToStg(0x80070002), 0x80030002);
	assert.equal(P.mapWin32ErrorToStg(0x800700b7), 0x80030050);
	assert.equal(P.mapWin32ErrorToStg(0x80004005), 0x80004005);
	assert.deepEqual(P.modeToCreateFileFlags(0x1012, false), { hr: 0, access: 0xc0000000, share: 0, disp: 2 });
	assert.deepEqual(P.modeToCreateFileFlags(0x20, true), { hr: 0, access: 0x80000000, share: 1, disp: 1 });
	assert.equal(P.modeToCreateFileFlags(3, false).hr, 0x80070057);
	for (const s of ['', 'abc', 'x'.repeat(200)]) {
		assert.equal(Buffer.from(P.md5(Buffer.from(s))).toString('hex'), createHash('md5').update(s).digest('hex'));
	}
	assert.equal(P.utf7Encode('Hi Mom -\u263a-!'), 'Hi Mom -+Jjo--!');
	assert.equal(P.urlFileContents('http://x/'), '[InternetShortcut]\r\nURL=http://x/\r\n');
	assert.match(P.urlFileContents('http://x/\u65e5'), /\[InternetShortcut\.W\]\r\nURL=http:\/\/x\/\+ZeU-?\r\n$/);
	assert.equal(P.urlFixup('htp://www.example.com/'), 'http://www.example.com/');
	assert.equal(P.urlFixup('ftp://x'), 'ftp://x');
	assert.deepEqual(P.shellKeyPath(0x6001, '.txt'), { root: 0x80000001, path: 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.txt' });
	assert.equal(P.shellKeyPath(0x0003, ''), null);
	assert.deepEqual(P.toCp1252('a\u20acb'), { bytes: 'a\x80b', exact: true });
	assert.equal(P.toCp1252('\u65e5').exact, false);
});

test('shlwapi private: ParseURL, strings and search maps by ordinal', async () => {
	const { mem, call, strW, strA } = await createSubsystem();
	const url = strW('https://host/p');
	const pu = mem.heapAlloc(24, true);
	mem.writeU32(pu, 24);
	assert.equal((await call(S, 'Ordinal#2', [url, pu])).eax, 0);
	assert.equal(mem.readU32(pu + 8), 5);
	assert.equal(mem.readU32(pu + 12), url + 12);
	assert.equal(mem.readU32(pu + 20), 11);
	mem.writeU32(pu, 20);
	assert.equal((await call(S, 'ParseURLW', [url, pu])).eax, 0x80070057);

	const dst = mem.heapAlloc(32, true);
	const r = await call(S, 'Ordinal#400', [dst, strW('abcdef'), 4]);
	assert.equal(mem.readWString(dst), 'abc');
	assert.equal(r.eax, dst + 6);
	assert.equal(r.popped, 12);
	assert.equal((await call(S, 'Ordinal#345', [strA('hello'), dst, 3])).eax, 3);
	assert.equal(mem.readCString(dst), 'he');

	const keys = mem.heapAlloc(12, true);
	const vals = mem.heapAlloc(12, true);
	[5, 7, 9].forEach((k, i) => { mem.writeU32(keys + i * 4, k); mem.writeU32(vals + i * 4, k * 10); });
	assert.equal((await call(S, 'Ordinal#198', [keys, vals, 3, 7])).eax, 70);
	assert.equal((await call(S, 'Ordinal#198', [keys, vals, 3, 8])).eax, 0xffffffff);
	assert.equal((await call(S, 'Ordinal#29', [0x20])).eax, 1);
	assert.equal((await call(S, 'Ordinal#436', [strW('{00000000-0000-0000-C000-000000000046}'), mem.heapAlloc(16, true)])).eax, 0);
	assert.equal((await call(S, 'Ordinal#436', [strW('nope'), mem.heapAlloc(16, true)])).eax, 0x800401f3);
});

test('shlwapi private: data block lists and FDSA', async () => {
	const { mem, call } = await createSubsystem();
	const pp = mem.heapAlloc(4, true);
	const blk = (sig, n) => {
		const p = mem.heapAlloc(n, true);
		mem.writeU32(p, n);
		mem.writeU32(p + 4, sig);
		mem.writeU32(p + 8, sig * 3);
		return p;
	};
	assert.equal((await call(S, 'Ordinal#20', [pp, blk(1, 12)])).eax, 1);
	assert.equal((await call(S, 'Ordinal#20', [pp, blk(2, 16)])).eax, 1);
	assert.equal((await call(S, 'Ordinal#20', [pp, blk(1, 12)])).eax, 1);
	const list = mem.readU32(pp);
	const f2 = (await call(S, 'Ordinal#22', [list, 2])).eax;
	assert.equal(mem.readU32(f2 + 8), 6);
	assert.equal((await call(S, 'Ordinal#22', [list, 9])).eax, 0);
	assert.equal((await call(S, 'Ordinal#21', [pp, 2])).eax, 1);
	assert.equal((await call(S, 'Ordinal#21', [pp, 2])).eax, 0);
	assert.notEqual((await call(S, 'Ordinal#22', [mem.readU32(pp), 1])).eax, 0);

	const info = mem.heapAlloc(16, true);
	const item = mem.heapAlloc(4, true);
	await call(S, 'Ordinal#208', [4, 2, info, 0, 0]);
	for (const v of [10, 20, 30]) {
		mem.writeU32(item, v);
		await call(S, 'Ordinal#210', [info, 0, item]);
	}
	assert.equal(mem.readU32(info), 3);
	const arr = mem.readU32(info + 4);
	assert.deepEqual([0, 1, 2].map((i) => mem.readU32(arr + i * 4)), [30, 20, 10]);
	assert.equal((await call(S, 'Ordinal#211', [info, 1])).eax, 1);
	assert.deepEqual([0, 1].map((i) => mem.readU32(mem.readU32(info + 4) + i * 4)), [30, 10]);
	assert.equal((await call(S, 'Ordinal#211', [info, 5])).eax, 0);
	assert.equal((await call(S, 'Ordinal#209', [info])).eax, 1);
});

test('shlwapi private: property bags round-trip through the SHPropertyBag helpers', async () => {
	const { mem, call, strW } = await createSubsystem();
	const iid = mem.heapAlloc(16, true);
	// IID_IPropertyBag
	const g = [0x55272a00, 0x11ce42cb, 0xaa003581, 0x51b84b00];
	g.forEach((v, i) => mem.writeU32(iid + i * 4, v));
	mem.writeU8(iid + 8, 0x81); mem.writeU8(iid + 9, 0x35); mem.writeU8(iid + 10, 0x00); mem.writeU8(iid + 11, 0xaa);
	mem.writeU8(iid + 12, 0x00); mem.writeU8(iid + 13, 0x4b); mem.writeU8(iid + 14, 0xb8); mem.writeU8(iid + 15, 0x51);
	const ppv = mem.heapAlloc(4, true);
	assert.equal((await call(S, 'Ordinal#477', [2, iid, ppv])).eax, 0);
	const bag = mem.readU32(ppv);
	assert.notEqual(bag, 0);
	assert.equal((await call(S, 'Ordinal#495', [bag, strW('Name'), strW('value one')])).eax, 0);
	const buf = mem.heapAlloc(64, true);
	assert.equal((await call(S, 'Ordinal#494', [bag, strW('name'), buf, 32])).eax, 0);
	assert.equal(mem.readWString(buf), 'value one');
	assert.equal((await call(S, 'Ordinal#508', [bag, strW('N'), 1234])).eax, 0);
	const dw = mem.heapAlloc(4, true);
	assert.equal((await call(S, 'Ordinal#507', [bag, strW('N'), dw])).eax, 0);
	assert.equal(mem.readU32(dw), 1234);
	const pt = mem.heapAlloc(16, true);
	mem.writeU32(pt, 0xfffffffb);
	mem.writeU32(pt + 4, 7);
	assert.equal((await call(S, 'Ordinal#522', [bag, strW('Pos'), pt])).eax, 0);
	const pt2 = mem.heapAlloc(8, true);
	assert.equal((await call(S, 'Ordinal#521', [bag, strW('Pos'), pt2])).eax, 0);
	assert.equal(mem.readU32(pt2) | 0, -5);
	assert.equal(mem.readU32(pt2 + 4), 7);
	assert.equal((await call(S, 'Ordinal#499', [bag, strW('B'), 1])).eax, 0);
	assert.equal((await call(S, 'Ordinal#534', [bag, strW('B'), dw])).eax, 0);
	assert.equal(mem.readU32(dw), 1);
	assert.equal((await call(S, 'Ordinal#498', [bag, strW('missing'), 1])).eax, 1);
	assert.equal((await call(S, 'Ordinal#535', [bag, strW('B')])).eax, 0);

	// registry bag on HKCU
	assert.equal((await call(S, 'Ordinal#471', [0x80000001, strW('Software\\VibeTest\\Bag'), 0x1002, iid, ppv])).eax, 0);
	const rb = mem.readU32(ppv);
	assert.equal((await call(S, 'Ordinal#497', [rb, strW('Count'), 42])).eax, 0);
	assert.equal((await call(S, 'Ordinal#496', [rb, strW('Count'), dw])).eax, 0);
	assert.equal(mem.readU32(dw), 42);
	assert.equal((await call(S, 'Ordinal#495', [rb, strW('Title'), strW('hello')])).eax, 0);
	assert.equal((await call(S, 'Ordinal#494', [rb, strW('Title'), buf, 32])).eax, 0);
	assert.equal(mem.readWString(buf), 'hello');
	assert.equal((await call(S, 'Ordinal#516', [0x0001, 0, strW('nothing'), 0, 0, 0])).eax >>> 0 !== 0, true);
});

test('shlwapi private: registry, shell keys and date formatting', async () => {
	const { mem, call, strW } = await createSubsystem();
	const data = mem.heapAlloc(8, true);
	mem.writeU32(data, 77);
	assert.equal((await call(S, 'Ordinal#517', [0x0011, strW('VibeTest'), strW('V'), 4, data, 4])).eax, 0);
	const out = mem.heapAlloc(8, true);
	const cb = mem.heapAlloc(4, true);
	mem.writeU32(cb, 4);
	assert.equal((await call(S, 'Ordinal#516', [0x0011, strW('VibeTest'), strW('V'), 0, out, cb])).eax, 0);
	assert.equal(mem.readU32(out), 77);
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(S, 'Ordinal#519', [0x0011, strW('VibeTest'), strW('V'), 0, pp, cb])).eax, 0);
	assert.equal(mem.readU32(mem.readU32(pp)), 77);
	assert.equal((await call(S, 'Ordinal#518', [0x0011, strW('VibeTest'), strW('V')])).eax, 0);
	assert.equal((await call(S, 'Ordinal#516', [0x0011, strW('VibeTest'), strW('V'), 0, out, cb])).eax, 0x80070002);
	assert.notEqual((await call(S, 'Ordinal#491', [0x0011, strW('VibeTest'), 0])).eax, 0);

	// 2001-02-03 04:05:06 UTC
	const ft = mem.heapAlloc(8, true);
	const t = (BigInt(Date.UTC(2001, 1, 3, 4, 5, 6)) * 10000n) + 116444736000000000n;
	mem.writeU32(ft, Number(t & 0xffffffffn));
	mem.writeU32(ft + 4, Number(t >> 32n));
	const buf = mem.heapAlloc(256, true);
	const r = await call(S, 'Ordinal#354', [ft, 0, buf, 64]);
	const s = mem.readWString(buf);
	assert.equal(r.eax, s.length + 1);
	assert.match(s, /2001/);
	assert.match(s, /\d:\d\d/);
	assert.equal((await call(S, 'Ordinal#354', [ft, 0, buf, 3])).eax, 0);
});

test('shlwapi private: streams carry pidls and strings', async () => {
	const { mem, call, callThunk, strW } = await createSubsystem();
	const ps = mem.heapAlloc(4, true);
	assert.equal((await call('ole32.dll', 'CreateStreamOnHGlobal', [0, 1, ps])).eax, 0);
	const stm = mem.readU32(ps);
	assert.notEqual(stm, 0);
	const pidl = mem.heapAlloc(16, true);
	mem.writeU16(pidl, 6);
	mem.writeU32(pidl + 2, 0x11223344);
	mem.writeU16(pidl + 6, 0);
	assert.equal((await call(S, 'Ordinal#513', [stm, pidl])).eax, 0);
	assert.equal((await call(S, 'Ordinal#597', [stm, strW('text')])).eax, 0);
	// IStream::Seek(LARGE_INTEGER 0, STREAM_SEEK_SET, NULL) is slot 5
	assert.equal(await callThunk(mem.readU32(mem.readU32(stm) + 5 * 4), [stm, 0, 0, 0, 0]), 0);
	const out = mem.heapAlloc(4, true);
	assert.equal((await call(S, 'Ordinal#512', [stm, out])).eax, 0);
	assert.equal(mem.readU32(mem.readU32(out) + 2), 0x11223344);
	assert.equal((await call(S, 'Ordinal#596', [stm, out])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(out)), 'text');
});

test('shlwapi private: security descriptor and URL file contents', async () => {
	const { mem, call, strW } = await createSubsystem();
	// one entry for the current user, inheritable
	const perm = mem.heapAlloc(36, true);
	mem.writeU32(perm + 16, 0);
	mem.writeU32(perm + 20, 1);
	mem.writeU32(perm + 24, 0x1f01ff);
	mem.writeU32(perm + 28, 0x0b);
	mem.writeU32(perm + 32, 0x10000000);
	const arr = mem.heapAlloc(4, true);
	mem.writeU32(arr, perm);
	const sd = (await call(S, 'Ordinal#475', [arr, 1])).eax;
	assert.notEqual(sd, 0);
	assert.equal(mem.readU16(sd + 2), 4);
	const acl = mem.readU32(sd + 16);
	assert.equal(mem.readU16(acl + 4), 2);
	assert.equal(mem.readU32(acl + 8 + 4), 0x1f01ff);
	const second = acl + 8 + mem.readU16(acl + 8 + 2);
	assert.equal(mem.readU8(second + 1), 0x0b);
	assert.equal(mem.readU32(second + 4), 0x10000000);
	assert.equal((await call(S, 'Ordinal#475', [0, 1])).eax, 0);

	const pp = mem.heapAlloc(4, true);
	const n = (await call(S, 'Ordinal#296', [strW('http://x/'), pp])).eax;
	assert.equal(mem.readCString(mem.readU32(pp)), '[InternetShortcut]\r\nURL=http://x/\r\n');
	assert.equal(n, 35);
	const rc = mem.heapAlloc(16, true);
	const sz = mem.heapAlloc(8, true);
	mem.writeU32(sz, 100);
	mem.writeU32(sz + 4, 100);
	mem.writeU32(rc + 8, 200);
	mem.writeU32(rc + 12, 100);
	await call(S, 'Ordinal#581', [sz, 1, rc]);
	assert.deepEqual([0, 1, 2, 3].map((i) => mem.readU32(rc + i * 4)), [0, 25, 100, 75]);
});

test('shlwapi private: Windows 7 numbered global counters', async () => {
	const { call } = await createSubsystem();
	const a = (await call(S, 'Ordinal#633', [5])).eax;
	assert.equal((await call(S, 'Ordinal#633', [5])).eax, a + 1);
	assert.equal((await call(S, 'Ordinal#634', [5])).eax, a);
	assert.equal((await call(S, 'Ordinal#633', [0x40])).eax, 0);
});

test('shlwapi private: Windows 7 #628 streams a module resource and pops four arguments', async () => {
	const { mem, win32, call, comCall } = await createSubsystem();
	const hmod = 0x0100_0000;
	const body = new TextEncoder().encode('{\\rtf1 resource}');
	const base = win32.moduleLookup;
	const lookup = Object.create(base ?? null);
	lookup.findResource = (h, type, name) => (h === hmod && type === 23 && name === 40124 ? { data: body } : base?.findResource?.(h, type, name));
	win32.moduleLookup = lookup;
	const pp = mem.heapAlloc(4, true);

	// 2000 and XP SP3 put a one-argument BOOL path check at #628
	win32.compatProfile = 'winxp';
	const xp = await call(S, 'Ordinal#628', [mem.heapAlloc(8, true)]);
	assert.equal(xp.popped, 4);
	assert.equal(xp.eax, 0);
	win32.compatProfile = 'win7';

	// WordPad's CWordPadApp constructor: (hinst, MAKEINTRESOURCE(40124), MAKEINTRESOURCE(23), &stm)
	const r = await call(S, 'Ordinal#628', [hmod, 40124, 23, pp]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 0);
	const stm = mem.readU32(pp);
	assert.notEqual(stm, 0);
	const buf = mem.heapAlloc(64, true);
	const cb = mem.heapAlloc(4, true);
	// IStream::Read is slot 3
	assert.equal(await comCall(stm, 3, [buf, body.length, cb]), 0);
	assert.equal(mem.readU32(cb), body.length);
	assert.equal(new TextDecoder().decode(mem.readBytes(buf, body.length)), '{\\rtf1 resource}');

	mem.writeU32(pp, 0);
	const miss = await call(S, 'Ordinal#628', [hmod, 40125, 23, pp]);
	assert.equal(miss.popped, 16);
	assert.equal(miss.eax >>> 16, 0x8007);
	assert.equal(mem.readU32(pp), 0);
	assert.equal((await call(S, 'SHCreateStreamOnModuleResourceW', [hmod, 40124, 23, 0])).eax, 0x80070057);
});
