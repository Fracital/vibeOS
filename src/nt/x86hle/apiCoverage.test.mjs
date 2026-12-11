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
	return { kernel, mem, cpu, win32, imports, call, strA, strW };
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
];
const HOST_METHODS = ['dispatch', 'tryDispatchSync', 'isX64Cpu'];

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
