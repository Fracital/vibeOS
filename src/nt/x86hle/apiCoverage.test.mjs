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
const { listCoverage, setCoverageEnabled } = await import('./apiCoverage.ts');
const { tryDispatchBulkApiCompat } = await import('./bulkApiCompat.ts');
const { shortNameOf, expandEnvironment, formatCurrencyEnUs } = await import('./coverageKernel32.ts');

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

// every member CoverageHost (apiCoverageCore.ts) reads through its cast
const HOST_MEMBERS = [
	'kernel',
	'mem',
	'imports',
	'env',
	'fileHandles',
	'openProcessHandles',
	'windows',
	'menus',
	'compatProfile',
	'pid',
	'screenWidth',
	'screenHeight',
	'currentDir',
	'messageQueue',
	'keyState',
	'accelTables',
	'clipboardFormats',
	'windowProps',
	'captureHwnd',
	'focusHwnd',
	'activeHwnd',
	'cursorX',
	'cursorY',
	'currentCursor',
	'gdi',
	'brushOrgs',
];
const HOST_METHODS = ['dispatch', 'tryDispatchSync', 'isX64Cpu', 'unresolvedImport'];

test('Win32HleSubsystem still has every member the coverage packs read', async () => {
	const { win32 } = await createSubsystem();
	for (const m of HOST_MEMBERS) assert.ok(win32[m] !== undefined, `Win32HleSubsystem.${m}`);
	for (const m of HOST_METHODS) assert.equal(typeof win32[m], 'function', `Win32HleSubsystem.${m}()`);
});

test('no coverage entry shadows another handler', async () => {
	const { win32, mem, cpu, imports } = await createSubsystem();
	const P = Object.getPrototypeOf(win32);
	let reached = false;
	const origFallback = P.tryCatalogFallback;
	const origUnres = P.unresolvedImport;
	win32.tryCatalogFallback = function (c, dll, fn) {
		// the bulk pack is a fallback of its own; a coverage entry is meant to replace it
		if (tryDispatchBulkApiCompat(c, this.mem, dll, fn)) {
			reached = true;
			return true;
		}
		reached = true;
		return origFallback.call(this, c, dll, fn);
	};
	win32.unresolvedImport = function (c, dll, fn, cdecl) {
		reached = true;
		return origUnres.call(this, c, dll, fn, cdecl);
	};
	const quiet = [console.log, console.warn, console.info, console.debug, console.error];
	console.log = console.warn = console.info = console.debug = console.error = () => {};
	setCoverageEnabled(false);
	const shadowed = [];
	const stack = mem.heapAlloc(1 << 16, true);
	try {
		for (const { dll, fn } of listCoverage()) {
			reached = false;
			cpu.esp = (stack + (1 << 15)) >>> 0;
			for (let i = 0; i < 24; i++) mem.writeU32(cpu.esp + i * 4, 0);
			mem.writeU32(cpu.esp, 0xdead_beef);
			const thunk = imports.register(dll, fn).thunkAddr;
			try {
				if (win32.tryDispatchSync(cpu, thunk)) {
					shadowed.push(`${dll}!${fn}`);
					continue;
				}
				const r = await Promise.race([
					win32.dispatch(cpu, thunk).then(() => 'done'),
					new Promise((res) => setTimeout(() => res('blocked'), 100)),
				]);
				if (!reached && r === 'done') shadowed.push(`${dll}!${fn}`);
			} catch {
				if (!reached) shadowed.push(`${dll}!${fn}`);
			}
		}
	} finally {
		setCoverageEnabled(true);
		[console.log, console.warn, console.info, console.debug, console.error] = quiet;
	}
	assert.deepEqual(shadowed, [], 'these names now have a handler elsewhere: remove them from the coverage packs');
});

test('kernel32 coverage: temp names, short names, environment', async () => {
	const { call, mem, strA, strW, kernel, win32 } = await createSubsystem();
	await kernel.fs.mkdir(kernel.objectManager.windowsToPosix('C:\\Temp'), { recursive: true });
	const out = mem.heapAlloc(520, true);
	const r = await call('kernel32.dll', 'GetTempFileNameA', [strA('C:\\Temp'), strA('abcd'), 0, out]);
	assert.equal(r.popped, 16);
	assert.ok(r.eax > 0 && r.eax <= 0xffff);
	const name = mem.readCString(out);
	assert.match(name, /^C:\\Temp\\abc[0-9A-F]{1,4}\.TMP$/);
	assert.ok(await kernel.fs.exists(kernel.objectManager.windowsToPosix(name)), 'the temp file is created');
	const fixed = await call('kernel32.dll', 'GetTempFileNameW', [strW('C:\\Temp'), strW('x'), 0x2a, out]);
	assert.equal(fixed.eax, 0x2a);
	assert.equal(mem.readWString(out), 'C:\\Temp\\x2A.TMP');
	const bad = await call('kernel32.dll', 'GetTempFileNameA', [strA('C:\\NoSuchDir'), strA('x'), 0, out]);
	assert.equal(bad.eax, 0);
	assert.equal(mem.getLastError(), 267);

	assert.equal(shortNameOf('Program Files'), 'PROGRA~1');
	assert.equal(shortNameOf('readme.txt'), 'readme.txt');
	assert.equal(shortNameOf('long name.html'), 'LONGNA~1.HTM');

	win32.env.set('WINDIR', 'C:\\Windows');
	assert.equal(expandEnvironment(win32.env, '%windir%\\x;%NOPE%'), 'C:\\Windows\\x;%NOPE%');
	const exp = await call('kernel32.dll', 'ExpandEnvironmentStringsW', [strW('%WINDIR%\\a'), out, 260]);
	assert.equal(exp.eax, 'C:\\Windows\\a'.length + 1);
	assert.equal(mem.readWString(out), 'C:\\Windows\\a');
});

test('kernel32 coverage: file time and DOS time conversions round trip', async () => {
	const { call, mem } = await createSubsystem();
	const ft = mem.heapAlloc(8, true);
	const date = mem.heapAlloc(2, true);
	const time = mem.heapAlloc(2, true);
	// 2001-08-24 10:30:58 UTC
	const ms = Date.UTC(2001, 7, 24, 10, 30, 58);
	mem.writeU64(ft, BigInt(ms) * 10000n + 116444736000000000n);
	assert.equal((await call('kernel32.dll', 'FileTimeToDosDateTime', [ft, date, time])).eax, 1);
	assert.equal(mem.readU16(date), ((2001 - 1980) << 9) | (8 << 5) | 24);
	assert.equal(mem.readU16(time), (10 << 11) | (30 << 5) | 29);
	const back = mem.heapAlloc(8, true);
	await call('kernel32.dll', 'DosDateTimeToFileTime', [mem.readU16(date), mem.readU16(time), back]);
	assert.equal(mem.readU64(back), mem.readU64(ft));
	assert.equal((await call('kernel32.dll', 'CompareFileTime', [ft, back])).eax, 0);
	mem.writeU64(back, mem.readU64(ft) + 1n);
	assert.equal((await call('kernel32.dll', 'CompareFileTime', [ft, back])).eax, 0xffff_ffff);
});

test('kernel32 coverage: pointer probes, condition masks, currency', async () => {
	const { call, mem } = await createSubsystem();
	const p = mem.heapAlloc(16, true);
	assert.equal((await call('kernel32.dll', 'IsBadReadPtr', [p, 16])).eax, 0);
	assert.equal((await call('kernel32.dll', 'IsBadReadPtr', [0, 4])).eax, 1);
	assert.equal((await call('kernel32.dll', 'IsBadWritePtr', [0, 0])).eax, 0);
	// VER_MAJORVERSION (2) with VER_GREATER_EQUAL (3) sets bits 3..5
	const r = await call('kernel32.dll', 'VerSetConditionMask', [0, 0, 2, 3]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 3 << 3);
	assert.equal(r.edx, 0);
	assert.equal(formatCurrencyEnUs('1234.5'), '$1,234.50');
	assert.equal(formatCurrencyEnUs('-0.999'), '($1.00)');
	assert.equal(formatCurrencyEnUs('abc'), null);
});

test('kernel32 coverage: calendar and geo queries follow the buffer protocol', async () => {
	const { call, mem } = await createSubsystem();
	const buf = mem.heapAlloc(128, true);
	// CAL_SMONTHNAME3
	const r = await call('kernel32.dll', 'GetCalendarInfoW', [0x409, 1, 0x17, buf, 64, 0]);
	assert.equal(r.eax, 'March'.length + 1);
	assert.equal(mem.readWString(buf), 'March');
	const need = await call('kernel32.dll', 'GetGeoInfoW', [244, 4, 0, 0, 0]);
	assert.equal(need.eax, 3);
	await call('kernel32.dll', 'GetGeoInfoW', [244, 4, buf, 8, 0]);
	assert.equal(mem.readWString(buf), 'US');
});

test('shlwapi coverage: path, string and URL helpers', async () => {
	const sh = await import('./coverageShlwapi.ts');
	assert.equal(sh.pathIsRoot('C:\\'), true);
	assert.equal(sh.pathIsRoot('\\\\server\\share'), true);
	assert.equal(sh.pathIsRoot('\\\\server\\share\\dir'), false);
	assert.equal(sh.pathIsRoot('C:\\dir'), false);
	assert.equal(sh.canonicalizePath('C:\\a\\.\\b\\..\\c'), 'C:\\a\\c');
	assert.equal(sh.canonicalizePath('C:\\..'), 'C:\\');
	assert.equal(sh.matchSpec('readme.TXT', '*.doc;*.txt'), true);
	assert.equal(sh.matchSpec('a.exe', '?.ex'), false);
	assert.equal(sh.compactPath('C:\\Program Files\\Some App\\file.txt', 20), 'C:\\Progr...\\file.txt');
	assert.equal(sh.formatByteSize(532n), '532 bytes');
	assert.equal(sh.formatByteSize(1536n), '1.50 KB');
	assert.equal(sh.formatByteSize(123456n), '120 KB');
	assert.equal(sh.formatByteSize(5_000_000_000n), '4.65 GB');
	assert.equal(sh.formatTimeInterval(61000, 3), ' 1 min 1 sec');
	assert.equal(sh.compareLogical('file2.txt', 'file10.txt'), -1);
	assert.equal(sh.urlUnescape('a%20b?c%20d', true), 'a b?c%20d');
	assert.equal(sh.urlEscape('http://x/a b?q r', 0), 'http://x/a%20b?q r');
	assert.equal(sh.fileUrlFromPath('C:\\a b\\c.txt'), 'file:///C:/a%20b/c.txt');
	assert.equal(sh.pathFromFileUrl('file:///C:/a%20b/c.txt'), 'C:\\a b\\c.txt');
	assert.equal(sh.urlPart('http://user:pw@Host.com:8080/p?q=1', 2, false), 'Host.com');
	assert.equal(sh.urlPart('http://user:pw@Host.com:8080/p?q=1', 5, false), '8080');
	assert.equal(sh.urlPart('http://host/p?q=1', 6, false), 'q=1');
});

test('shlwapi coverage: in-place path calls through the dispatcher', async () => {
	const { call, mem, strW, strA } = await createSubsystem();
	const buf = mem.heapAlloc(520, true);
	mem.writeWString(buf, 'C:\\dir\\file', 260);
	assert.equal((await call('shlwapi.dll', 'PathAddExtensionW', [buf, strW('.txt')])).eax, 1);
	assert.equal(mem.readWString(buf), 'C:\\dir\\file.txt');
	assert.equal((await call('shlwapi.dll', 'PathAddExtensionW', [buf, 0])).eax, 0);
	assert.equal((await call('shlwapi.dll', 'PathGetDriveNumberW', [strW('d:\\x')])).eax, 3);
	assert.equal((await call('shlwapi.dll', 'PathGetDriveNumberW', [strW('x')])).eax, 0xffff_ffff);
	const a = strA('"C:\\Program Files\\app.exe" -x');
	assert.equal((await call('shlwapi.dll', 'PathGetArgsA', [a])).eax, a + 27);
	mem.writeWString(buf, 'C:\\Program Files', 260);
	assert.equal((await call('shlwapi.dll', 'PathQuoteSpacesW', [buf])).eax, 1);
	assert.equal(mem.readWString(buf), '"C:\\Program Files"');
	assert.equal((await call('shlwapi.dll', 'PathUnquoteSpacesW', [buf])).eax, 1);
	assert.equal(mem.readWString(buf), 'C:\\Program Files');
	// an ordinal import reaches the named wrapper target: shlwapi #83 is GetModuleHandleWrapW
	const r = await call('shlwapi.dll', 'Ordinal#83', [0]);
	assert.equal(r.popped, 4);
	assert.ok(r.eax !== 0);
});

test('user32 coverage: key scans, character classes, DDE packing, icon directories', async () => {
	const { vkKeyScan } = await import('./coverageUser32.ts');
	assert.equal(vkKeyScan('a'), 0x41);
	assert.equal(vkKeyScan('A'), 0x141);
	assert.equal(vkKeyScan('!'), 0x131);
	assert.equal(vkKeyScan(';'), 0xba);
	assert.equal(vkKeyScan(':'), 0x1ba);
	const { call, mem } = await createSubsystem();
	assert.equal((await call('user32.dll', 'IsCharAlphaA', [0xe9])).eax, 1);
	assert.equal((await call('user32.dll', 'IsCharAlphaW', [0x31])).eax, 0);
	assert.equal((await call('user32.dll', 'IsCharUpperW', [0x0391])).eax, 1);
	const packed = (await call('user32.dll', 'PackDDElParam', [0x3e4, 0x1234_5678, 0x9abc_def0])).eax;
	const lo = mem.heapAlloc(8, true);
	await call('user32.dll', 'UnpackDDElParam', [0x3e4, packed, lo, lo + 4]);
	assert.equal(mem.readU32(lo), 0x1234_5678);
	assert.equal(mem.readU32(lo + 4), 0x9abc_def0);
	// two icon entries: 16x16 (id 7) and 32x32 (id 9)
	const dir = mem.heapAlloc(6 + 28, true);
	mem.writeU16(dir + 2, 1);
	mem.writeU16(dir + 4, 2);
	mem.writeU8(dir + 6, 16);
	mem.writeU8(dir + 7, 16);
	mem.writeU16(dir + 6 + 6, 8);
	mem.writeU16(dir + 6 + 12, 7);
	mem.writeU8(dir + 20, 32);
	mem.writeU8(dir + 21, 32);
	mem.writeU16(dir + 20 + 6, 8);
	mem.writeU16(dir + 20 + 12, 9);
	const r = await call('user32.dll', 'LookupIconIdFromDirectory', [dir, 1]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax, 9);
	assert.equal((await call('user32.dll', 'LookupIconIdFromDirectoryEx', [dir, 1, 16, 16, 0])).eax, 7);
});

test('gdi32 coverage: DC attributes, transforms, regions from rectangle lists', async () => {
	const { call, mem } = await createSubsystem();
	const hdc = (await call('gdi32.dll', 'CreateCompatibleDC', [0])).eax;
	assert.ok(hdc !== 0);
	assert.equal((await call('gdi32.dll', 'SetPolyFillMode', [hdc, 2])).eax, 1);
	assert.equal((await call('gdi32.dll', 'GetPolyFillMode', [hdc])).eax, 2);
	assert.equal((await call('gdi32.dll', 'SetPolyFillMode', [hdc, 7])).eax, 0);
	// a scale by 2 then a move by (3, 4)
	const a = mem.heapAlloc(24, true);
	const b = mem.heapAlloc(24, true);
	const out = mem.heapAlloc(24, true);
	[2, 0, 0, 2, 0, 0].forEach((v, i) => mem.writeF32(a + i * 4, v));
	[1, 0, 0, 1, 3, 4].forEach((v, i) => mem.writeF32(b + i * 4, v));
	assert.equal((await call('gdi32.dll', 'CombineTransform', [out, a, b])).eax, 1);
	assert.deepEqual(
		[0, 4, 8, 12, 16, 20].map((o) => mem.readF32(out + o)),
		[2, 0, 0, 2, 3, 4]
	);
	// RGNDATA with two rectangles
	const rd = mem.heapAlloc(32 + 32, true);
	mem.writeU32(rd, 32);
	mem.writeU32(rd + 4, 1);
	mem.writeU32(rd + 8, 2);
	[0, 0, 10, 10, 20, 0, 30, 5].forEach((v, i) => mem.writeU32(rd + 32 + i * 4, v));
	const rgn = (await call('gdi32.dll', 'ExtCreateRegion', [0, 64, rd])).eax;
	assert.ok(rgn !== 0);
	const box = mem.heapAlloc(16, true);
	await call('gdi32.dll', 'GetRgnBox', [rgn, box]);
	assert.deepEqual(
		[0, 4, 8, 12].map((o) => mem.readI32(box + o)),
		[0, 0, 30, 10]
	);
});

test('user32 coverage: OEM and ANSI conversions keep byte lengths', async () => {
	const { oemToAnsiByte, ansiToOemByte } = await import('./coverageUser32.ts');
	assert.equal(oemToAnsiByte(0x82), 0xe9); // e acute
	assert.equal(ansiToOemByte(0xe9), 0x82);
	assert.equal(oemToAnsiByte(0xc4), 0x2d); // box horizontal
	assert.equal(oemToAnsiByte(0xda), 0x2b); // box corner
	const { call, mem } = await createSubsystem();
	const buf = mem.heapAlloc(8, true);
	mem.writeBytes(buf, new Uint8Array([0x41, 0x82, 0x84, 0]));
	assert.equal((await call('user32.dll', 'OemToCharA', [buf, buf])).eax, 1);
	assert.deepEqual([...mem.readBytes(buf, 4)], [0x41, 0xe9, 0xe4, 0]);
});

test('ole32 coverage: IStream on an HGLOBAL, IMalloc, in-process marshaling', async () => {
	const { call, comCall, mem } = await createSubsystem();
	const pp = mem.heapAlloc(16, true);
	assert.equal((await call('ole32.dll', 'CreateStreamOnHGlobal', [0, 1, pp])).eax, 0);
	const stm = mem.readU32(pp);
	const data = mem.heapAlloc(16, true);
	mem.writeBytes(data, new Uint8Array([1, 2, 3, 4, 5]));
	const n = mem.heapAlloc(8, true);
	assert.equal(await comCall(stm, 4, [data, 5, n]), 0); // Write
	assert.equal(mem.readU32(n), 5);
	assert.equal(await comCall(stm, 5, [1, 0, 0, 0]), 0); // Seek(1, STREAM_SEEK_SET)
	const out = mem.heapAlloc(16, true);
	assert.equal(await comCall(stm, 3, [out, 8, n]), 1); // Read past the end: S_FALSE
	assert.equal(mem.readU32(n), 4);
	assert.deepEqual([...mem.readBytes(out, 4)], [2, 3, 4, 5]);
	const stat = mem.heapAlloc(72, true);
	assert.equal(await comCall(stm, 12, [stat, 1]), 0);
	assert.equal(mem.readU32(stat + 8), 5);
	const hg = mem.heapAlloc(4, true);
	assert.equal((await call('ole32.dll', 'GetHGlobalFromStream', [stm, hg])).eax, 0);
	const p = (await call('kernel32.dll', 'GlobalLock', [mem.readU32(hg)])).eax;
	assert.deepEqual([...mem.readBytes(p, 5)], [1, 2, 3, 4, 5]);
	assert.equal(await comCall(stm, 2), 0); // final Release

	assert.equal((await call('ole32.dll', 'CoGetMalloc', [1, pp])).eax, 0);
	const block = await comCall(mem.readU32(pp), 3, [64]); // IMalloc::Alloc
	assert.ok(block !== 0);
	assert.ok((await comCall(mem.readU32(pp), 6, [block])) >= 64); // GetSize

	// the interface pointer itself crosses the stream
	assert.equal((await call('ole32.dll', 'CreateBindCtx', [0, pp])).eax, 0);
	const bc = mem.readU32(pp);
	const ms = mem.heapAlloc(4, true);
	assert.equal((await call('ole32.dll', 'CoMarshalInterThreadInterfaceInStream', [0, bc, ms])).eax, 0);
	const iid = mem.heapAlloc(16, true);
	mem.writeU32(iid, 0x0e);
	mem.writeU16(iid + 4, 0);
	mem.writeU16(iid + 6, 0);
	mem.writeBytes(iid + 8, new Uint8Array([0xc0, 0, 0, 0, 0, 0, 0, 0x46]));
	const back = mem.heapAlloc(4, true);
	assert.equal((await call('ole32.dll', 'CoGetInterfaceAndReleaseStream', [mem.readU32(ms), iid, back])).eax, 0);
	assert.equal(mem.readU32(back), bc);
});

test('advapi32 coverage: well-known SIDs, descriptor accessors, ACL edits', async () => {
	const { sidBytes } = await import('./coverageAdvapi32.ts');
	assert.deepEqual([...sidBytes('S-1-5-32-544')], [1, 2, 0, 0, 0, 0, 0, 5, 32, 0, 0, 0, 0x20, 2, 0, 0]);
	const { call, mem, strW, kernel } = await createSubsystem();
	const sid = mem.heapAlloc(68, true);
	const cb = mem.heapAlloc(4, true);
	mem.writeU32(cb, 68);
	assert.equal((await call('advapi32.dll', 'CreateWellKnownSid', [26, 0, sid, cb])).eax, 1);
	assert.equal(mem.readU32(cb), 16);
	assert.equal(mem.readU8((await call('advapi32.dll', 'GetSidSubAuthorityCount', [sid])).eax), 2);
	assert.equal(mem.readU32((await call('advapi32.dll', 'GetSidSubAuthority', [sid, 1])).eax), 544);
	await kernel.fs.writeFileBytes(kernel.objectManager.windowsToPosix('C:\\x.txt'), new Uint8Array(1));
	const need = mem.heapAlloc(4, true);
	assert.equal((await call('advapi32.dll', 'GetFileSecurityW', [strW('C:\\x.txt'), 4, 0, 0, need])).eax, 0);
	const sd = mem.heapAlloc(mem.readU32(need), true);
	assert.equal(
		(await call('advapi32.dll', 'GetFileSecurityW', [strW('C:\\x.txt'), 4, sd, mem.readU32(need), need])).eax,
		1
	);
	assert.equal((await call('advapi32.dll', 'GetSecurityDescriptorLength', [sd])).eax, mem.readU32(need));
	const present = mem.heapAlloc(12, true);
	assert.equal(
		(await call('advapi32.dll', 'GetSecurityDescriptorDacl', [sd, present, present + 4, present + 8])).eax,
		1
	);
	assert.equal(mem.readU32(present), 1);
	const acl = mem.readU32(present + 4);
	const info = mem.heapAlloc(12, true);
	assert.equal((await call('advapi32.dll', 'GetAclInformation', [acl, info, 12, 2])).eax, 1);
	assert.equal(mem.readU32(info), 1);
	const ace = mem.heapAlloc(4, true);
	assert.equal((await call('advapi32.dll', 'GetAce', [acl, 0, ace])).eax, 1);
	assert.equal(mem.readU32(mem.readU32(ace) + 4), 0x1f01ff);
});
