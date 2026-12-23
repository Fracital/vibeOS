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
const { splitPath, makePath, fcvt, undecorateName, scanFormatted } = await import('./coverageMsvcrt.ts');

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
		files,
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
			const d = files.get(a);
			if (!d) throw enoent(a);
			files.delete(a);
			files.set(b, d);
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

async function createSubsystem(callbacks = {}) {
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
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
	const crt = async (fn, args = []) => (await call('msvcrt.dll', fn, args)).eax;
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
	const posix = (win) => kernel.objectManager.windowsToPosix(win);
	return { kernel, fs, mem, cpu, win32, imports, call, crt, strA, strW, posix, stackTop };
}

test('msvcrt coverage: path splitting and building', async () => {
	assert.deepEqual(splitPath('C:\\dir\\sub\\file.tar.gz'), {
		drive: 'C:',
		dir: '\\dir\\sub\\',
		fname: 'file.tar',
		ext: '.gz',
	});
	assert.equal(makePath('d', 'x\\y', 'name', 'txt'), 'd:x\\y\\name.txt');
	const { crt, mem, strA, strW } = await createSubsystem();
	const b = [0, 1, 2, 3].map(() => mem.heapAlloc(520, true));
	await crt('_splitpath', [strA('C:/a/b.c'), ...b]);
	assert.deepEqual(
		b.map((p) => mem.readCString(p)),
		['C:', '/a/', 'b', '.c']
	);
	const out = mem.heapAlloc(520, true);
	await crt('_wmakepath', [out, strW('E'), strW('\\w'), strW('f'), strW('.e')]);
	assert.equal(mem.readWString(out), 'E:\\w\\f.e');
	// a component longer than its buffer: ERANGE and every buffer emptied
	const r = await crt('_wsplitpath_s', [strW('C:\\dir\\longname.ext'), b[0], 3, b[1], 260, b[2], 4, b[3], 8]);
	assert.equal(r, 34);
	assert.equal(mem.readWString(b[1]), '');
	assert.equal(await crt('_wsplitpath_s', [strW('C:\\d\\f.x'), b[0], 3, b[1], 8, b[2], 8, b[3], 8]), 0);
	assert.equal(mem.readWString(b[2]), 'f');
});

test('msvcrt coverage: getc/putc buffer calls, wide I/O, positions and fscanf share the fopen FILE', async () => {
	const { crt, mem, strA, strW, fs, posix } = await createSubsystem();
	const fp = await crt('fopen', [strA('C:\\t.txt'), strA('w+')]);
	assert.ok(fp !== 0);
	assert.equal(await crt('_flsbuf', [0x41, fp]), 0x41);
	assert.equal(await crt('fputws', [strW('bc\n'), fp]), 0);
	assert.equal(await crt('fwprintf', [fp, strW('%d-%s'), 42, strW('x')]), 4);
	const pos = mem.heapAlloc(8, true);
	assert.equal(await crt('fgetpos', [fp, pos]), 0);
	assert.equal(mem.readU32(pos), 8);
	mem.writeU32(pos, 0);
	assert.equal(await crt('fsetpos', [fp, pos]), 0);
	assert.equal(await crt('_filbuf', [fp]), 0x41);
	const wbuf = mem.heapAlloc(64, true);
	assert.equal(await crt('fgetws', [wbuf, 16, fp]), wbuf);
	assert.equal(mem.readWString(wbuf), 'bc\n');
	const n = mem.heapAlloc(4, true);
	const s = mem.heapAlloc(16, true);
	assert.equal(await crt('fscanf', [fp, strA('%d-%s'), n, s]), 2);
	assert.equal(mem.readU32(n), 42);
	assert.equal(mem.readCString(s), 'x');
	assert.equal(await crt('_filbuf', [fp]), 0xffff_ffff);
	assert.equal(mem.readU32(fp + 12) & 0x10, 0x10, 'feof macro bit');
	assert.equal(await crt('fscanf', [fp, strA('%d'), n]), 0xffff_ffff);
	assert.equal(await crt('ungetwc', [0x5a, fp]), 0x5a);
	assert.equal(await crt('getwc', [fp]), 0x5a);
	assert.equal(await crt('fclose', [fp]), 0);
	assert.equal(dec.decode(fs.files.get(posix('C:\\t.txt'))), 'Abc\n42-x');
});

test('msvcrt coverage: _chsize, _telli64, _locking, tmpfile, _pipe, _flushall, _fcloseall', async () => {
	const { crt, call, mem, strA, fs, posix } = await createSubsystem();
	const fd = await crt('_open', [strA('C:\\c.bin'), 0x8302, 0x180]);
	assert.ok(fd >= 3);
	const data = strA('hello');
	assert.equal(await crt('_write', [fd, data, 5]), 5);
	assert.equal(await crt('_chsize', [fd, 8]), 0);
	assert.equal(await crt('_filelength', [fd]), 8);
	assert.deepEqual([...fs.files.get(posix('C:\\c.bin'))], [104, 101, 108, 108, 111, 0, 0, 0]);
	const t = await call('msvcrt.dll', '_telli64', [fd]);
	assert.equal(t.eax, 5);
	assert.equal(t.edx, 0);
	assert.equal(await crt('_locking', [fd, 2, 4]), 0);
	const fd2 = await crt('_open', [strA('C:\\c.bin'), 0x8002]);
	await crt('_lseek', [fd2, 6, 0]);
	assert.equal(await crt('_locking', [fd2, 2, 4]), 0xffff_ffff, 'overlapping lock from another fd');
	assert.equal(await crt('_locking', [fd, 0, 4]), 0);
	assert.equal(await crt('_locking', [fd2, 2, 4]), 0);
	assert.equal(await crt('_chsize', [99, 1]), 0xffff_ffff);

	const tmp = await crt('tmpfile');
	assert.ok(tmp !== 0);
	assert.equal(await crt('fwrite', [data, 1, 5, tmp]), 5);
	await crt('rewind', [tmp]);
	const back = mem.heapAlloc(8, true);
	assert.equal(await crt('fread', [back, 1, 5, tmp]), 5);
	assert.equal(mem.readCString(back), 'hello');

	const fds = mem.heapAlloc(8, true);
	assert.equal(await crt('_pipe', [fds, 256, 0x8000]), 0);
	assert.equal(await crt('_write', [mem.readU32(fds + 4), data, 5]), 5);
	const got = mem.heapAlloc(8, true);
	assert.equal(await crt('_read', [mem.readU32(fds), got, 8]), 5);
	assert.equal(mem.readCString(got), 'hello');

	assert.ok((await crt('_flushall')) >= 3);
	const files = fs.files.size;
	assert.ok((await crt('_fcloseall')) >= 4);
	assert.equal(fs.files.size, files, 'tmpfile and pipe streams never reach the VFS');
	assert.equal(await crt('fclose', [tmp]), 0xffff_ffff, 'closed by _fcloseall');
});

test('msvcrt coverage: secure wide scanf and the shared scan engine', async () => {
	const { crt, mem, strW } = await createSubsystem();
	const n = mem.heapAlloc(8, true);
	const buf = mem.heapAlloc(32, true);
	assert.equal(await crt('swscanf_s', [strW('12 abc'), strW('%d %s'), n, buf, 8]), 2);
	assert.equal(mem.readU32(n), 12);
	assert.equal(mem.readWString(buf), 'abc');
	// the buffer holds 3 characters with the NUL: the field does not fit
	assert.equal(await crt('swscanf_s', [strW('7 abcd'), strW('%d %s'), n, buf, 3]), 1);
	assert.equal(mem.readWString(buf), '');
	assert.equal(await crt('_snwscanf_s', [strW('123456'), 3, strW('%d'), n]), 1);
	assert.equal(mem.readU32(n), 123);
	assert.equal(await crt('swscanf_s', [strW('   '), strW('%d'), n]), 0xffff_ffff);
	const vals = [];
	const sink = {
		nextArg: () => vals.length,
		writeInt: (_p, v, bytes) => vals.push([Number(v), bytes]),
		writeFloat: (_p, v) => vals.push([v]),
		writeText: (_p, t) => (vals.push([t]), true),
	};
	const r = scanFormatted('0x1F -7 2.5e1 [ab]', '%i %hd %lf [%[a-z]]', false, false, sink);
	assert.deepEqual(r, { count: 4, consumed: 18 });
	assert.deepEqual(vals, [[31, 4], [-7, 2], [25], ['ab']]);
});

test('msvcrt coverage: exception objects are thiscall with a vtable', async () => {
	const { call, crt, cpu, mem, strA, win32, stackTop } = await createSubsystem();
	const obj = mem.heapAlloc(12, true);
	const ref = mem.heapAlloc(4, true);
	const msg = strA('boom');
	mem.writeU32(ref, msg);
	cpu.ecx = obj;
	const r = await call('msvcrt.dll', '??0exception@@QAE@ABQBD@Z', [ref]);
	assert.equal(r.popped, 4);
	assert.equal(r.eax, obj);
	assert.equal(mem.readU32(obj + 8), 1, 'doFree: the name was copied');
	assert.notEqual(mem.readU32(obj + 4), msg);
	cpu.ecx = obj;
	assert.equal(mem.readCString(await crt('?what@exception@@UBEPBDXZ')), 'boom');
	const vt = mem.readU32(obj);
	// slot 1 of the vtable is what()
	cpu.ecx = obj;
	cpu.esp = (stackTop - 4) >>> 0;
	mem.writeU32(cpu.esp, 0xdead_beef);
	await win32.dispatch(cpu, mem.readU32(vt + 4));
	assert.equal(mem.readCString(cpu.eax), 'boom');
	const copy = mem.heapAlloc(12, true);
	cpu.ecx = copy;
	await call('msvcrt.dll', '??0exception@@QAE@ABV0@@Z', [obj]);
	assert.equal(mem.readU32(copy), vt);
	assert.equal(mem.readCString(mem.readU32(copy + 4)), 'boom');
	cpu.ecx = obj;
	const d = await call('msvcrt.dll', '??1exception@@UAE@XZ', []);
	assert.equal(d.popped, 0);
	assert.equal(mem.readU32(obj + 4), 0);
	cpu.ecx = obj;
	await call('msvcrt.dll', '??0exception@@QAE@XZ', []);
	cpu.ecx = obj;
	assert.equal(mem.readCString(await crt('?what@exception@@UBEPBDXZ')), 'Unknown exception');
	// the RTTI locator before the vtable names the class
	const col = mem.readU32(vt - 4);
	assert.equal(mem.readCString(mem.readU32(col + 12) + 8), '.?AVexception@@');
	const bc = mem.heapAlloc(12, true);
	cpu.ecx = bc;
	await call('msvcrt.dll', '??0bad_cast@@QAE@PBD@Z', [strA('bad')]);
	assert.notEqual(mem.readU32(bc), vt);
	cpu.ecx = bc;
	assert.equal(mem.readCString(await crt('?what@exception@@UBEPBDXZ')), 'bad');
	const old = await crt('?_set_new_handler@@YAP6AHI@ZP6AHI@Z@Z', [0x1234]);
	assert.equal(old, 0);
	assert.equal(await crt('?_set_new_handler@@YAP6AHI@ZP6AHI@Z@Z', [0]), 0x1234);
});

// a function with a VC SEH3 frame that raises 0xE0000001 inside __try; the
// filter accepts that code and the __except block returns 0x22
function buildSehFunction(mem, imports) {
	const base = mem.heapAlloc(256, true);
	const scope = base + 0x90;
	const raisePtr = base + 0xa0;
	const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
	// the frame names the image's import stub (jmp [__imp___except_handler3]), as linked code does
	const h3 = base + 0xb0;
	mem.writeBytes(h3, new Uint8Array([0xff, 0x25, ...u32(base + 0xa4)]));
	mem.writeU32(base + 0xa4, imports.register('msvcrt.dll', '_except_handler3').thunkAddr);
	const code = [
		0x55,
		0x8b,
		0xec,
		0x6a,
		0xff,
		0x68,
		...u32(scope),
		0x68,
		...u32(h3),
		0x64,
		0xa1,
		0,
		0,
		0,
		0,
		0x50,
		0x64,
		0x89,
		0x25,
		0,
		0,
		0,
		0,
		0x83,
		0xec,
		0x08,
		0x53,
		0x56,
		0x57,
		0x89,
		0x65,
		0xe8,
		0xc7,
		0x45,
		0xfc,
		0,
		0,
		0,
		0,
		0x6a,
		0,
		0x6a,
		0,
		0x6a,
		0,
		0x68,
		...u32(0xe000_0001),
		0xff,
		0x15,
		...u32(raisePtr),
		0xc7,
		0x45,
		0xfc,
		0xff,
		0xff,
		0xff,
		0xff,
		0xb8,
		0x11,
		0,
		0,
		0,
		0xeb,
		0x0f,
		// 0x4c: __except block
		0x8b,
		0x65,
		0xe8,
		0xc7,
		0x45,
		0xfc,
		0xff,
		0xff,
		0xff,
		0xff,
		0xb8,
		0x22,
		0,
		0,
		0,
		// 0x5b: epilogue
		0x8b,
		0x4d,
		0xf0,
		0x64,
		0x89,
		0x0d,
		0,
		0,
		0,
		0,
		0x5f,
		0x5e,
		0x5b,
		0x8b,
		0xe5,
		0x5d,
		0xc3,
		// 0x6c: filter
		0x8b,
		0x45,
		0xec,
		0x8b,
		0x00,
		0x8b,
		0x00,
		0x3d,
		...u32(0xe000_0001),
		0x75,
		0x06,
		0xb8,
		1,
		0,
		0,
		0,
		0xc3,
		0x33,
		0xc0,
		0xc3,
	];
	assert.equal(code.length, 0x83);
	mem.writeBytes(base, new Uint8Array(code));
	mem.writeU32(scope, 0xffff_ffff);
	mem.writeU32(scope + 4, base + 0x6c);
	mem.writeU32(scope + 8, base + 0x4c);
	mem.writeU32(raisePtr, imports.register('kernel32.dll', 'RaiseException').thunkAddr);
	return base;
}

test('msvcrt coverage: _except_handler3 filters and enters the __except block', async () => {
	const { cpu, mem, imports, win32, stackTop } = await createSubsystem();
	const fn = buildSehFunction(mem, imports);
	cpu.esp = stackTop;
	const fs0 = mem.readU32(cpu.fsBase);
	const r = await cpu.callGuestCdeclAsync(fn, [], (t) => win32.dispatch(cpu, t));
	assert.equal(r >>> 0, 0x22);
	assert.equal(mem.readU32(cpu.fsBase), fs0, 'the frame unlinked itself');
	assert.equal(cpu.esp >>> 0, stackTop);
});

test('msvcrt coverage: __CxxFrameHandler runs unwind actions and catches SEH in catch(...)', async () => {
	const { call, cpu, mem } = await createSubsystem();
	const frame = mem.heapAlloc(128, true);
	const rn = frame + 64;
	const counter = rn + 12 - 0x20;
	const action = mem.heapAlloc(8, true);
	mem.writeBytes(action, new Uint8Array([0xff, 0x45, 0xe0, 0xc3])); // inc dword [ebp-20h]; ret
	const unwindMap = mem.heapAlloc(16, true);
	mem.writeU32(unwindMap, 0xffff_ffff);
	mem.writeU32(unwindMap + 4, action);
	mem.writeU32(unwindMap + 8, 0);
	mem.writeU32(unwindMap + 12, action);
	const catchFn = mem.heapAlloc(8, true);
	mem.writeBytes(catchFn, new Uint8Array([0xb8, 0x78, 0x56, 0x34, 0x12, 0xc3])); // mov eax, cont; ret
	const handlers = mem.heapAlloc(16, true);
	mem.writeU32(handlers + 12, catchFn);
	const tryMap = mem.heapAlloc(20, true);
	[1, 1, 1, 1, handlers].forEach((v, i) => mem.writeU32(tryMap + i * 4, v));
	const funcInfo = mem.heapAlloc(36, true);
	[0x1993_0520, 2, unwindMap, 1, tryMap].forEach((v, i) => mem.writeU32(funcInfo + i * 4, v));
	const rec = mem.heapAlloc(80, true);
	mem.writeU32(rec, 0xc000_0005);
	mem.writeU32(rec + 4, 2);
	mem.writeU32(rn + 8, 1);
	cpu.eax = funcInfo;
	assert.equal((await call('msvcrt.dll', '__CxxFrameHandler', [rec, rn, 0, 0])).eax, 1);
	assert.equal(mem.readU32(counter), 2, 'both unwind actions ran');
	assert.equal(mem.readI32(rn + 8), -1);

	// dispatch: state 1 sits in the try block, catch(...) takes the access violation
	mem.writeU32(rec + 4, 0);
	mem.writeU32(rn + 8, 1);
	mem.writeU32(rn - 4, 0x0012_3450);
	const ctx = mem.heapAlloc(0x2cc, true);
	cpu.eax = funcInfo;
	assert.equal((await call('msvcrt.dll', '__CxxFrameHandler', [rec, rn, ctx, 0])).eax, 0);
	assert.equal(mem.readU32(ctx + 0xb8), 0x1234_5678);
	assert.equal(mem.readU32(ctx + 0xc4), 0x0012_3450);
	assert.equal(mem.readU32(ctx + 0xb4), rn + 12);
	assert.equal(mem.readU32(rn + 8), 2, 'state after the try block');
	assert.equal(mem.readU32(cpu.fsBase), rn);
});

test('msvcrt coverage: name undecoration and _fcvt', async () => {
	assert.equal(undecorateName('?AVexception@@'), 'class exception');
	assert.equal(
		undecorateName('??0exception@@QAE@ABQBD@Z'),
		'public: __thiscall exception::exception(char const * const &)'
	);
	assert.equal(
		undecorateName('?what@exception@@UBEPBDXZ'),
		'public: virtual char const * __thiscall exception::what(void)const'
	);
	assert.equal(undecorateName('?f@@YAHHPAD@Z'), 'int __cdecl f(int,char *)');
	assert.equal(undecorateName('?x@C@@2HA'), 'public: static int C::x');
	assert.equal(undecorateName('??_7exception@@6B@'), "const exception::`vftable'");
	assert.equal(undecorateName('?f@@YAHHPAD@Z', 0x1000), 'f');
	assert.equal(undecorateName('garbage'), 'garbage');
	assert.deepEqual(fcvt(3.14159, 3), { digits: '3142', decpt: 1, sign: 0 });
	assert.deepEqual(fcvt(-0.0123, 3), { digits: '12', decpt: -1, sign: 1 });
	assert.deepEqual(fcvt(0.0012, 2), { digits: '', decpt: -2, sign: 0 });
	assert.deepEqual(fcvt(0, 2), { digits: '00', decpt: 0, sign: 0 });

	const { crt, call, mem, strA } = await createSubsystem();
	const out = mem.heapAlloc(128, true);
	assert.equal(await crt('__unDName', [out, strA('?AVbad_cast@@'), 128, 0, 0, 0x2800]), out);
	assert.equal(mem.readCString(out), 'class bad_cast');
	const dp = mem.heapAlloc(8, true);
	const r = await call('msvcrt.dll', '_fcvt', [0, 0x4009_21f9, 3, dp, dp + 4]);
	assert.equal(mem.readCString(r.eax), '3142');
	assert.equal(mem.readU32(dp), 1);
});

test('msvcrt coverage: ctype, console input, temp names, misc', async () => {
	const { crt, mem, strA, win32, kernel } = await createSubsystem();
	assert.ok((await crt('_isctype', [0x41, 0x0103])) !== 0);
	assert.equal(await crt('_isctype', [0x31, 0x0103]), 0);
	assert.equal(await crt('isleadbyte', [0xe9]), 0);
	const pv = await crt('__p__pctype');
	assert.equal(mem.readU16(mem.readU32(pv) + 0x20 * 2) & 0x08, 0x08, 'space is _SPACE');
	assert.equal(await crt('_mbstrlen', [strA('abc')]), 3);

	win32.conhost.feedInput('hi\r\nnext line\r\n');
	assert.equal(await crt('getchar'), 0x68);
	const line = mem.heapAlloc(64, true);
	assert.equal(await crt('gets', [line]), line);
	assert.equal(mem.readCString(line), 'i');
	assert.equal(await crt('_ungetch', [0x51]), 0x51);
	assert.equal(await crt('getchar'), 0x51);
	assert.equal(await crt('gets', [line]), line);
	assert.equal(mem.readCString(line), 'next line');

	const sw = mem.heapAlloc(8, true);
	mem.writeBytes(sw, new Uint8Array([1, 2, 3, 4]));
	await crt('_swab', [sw, sw + 4, 4]);
	assert.deepEqual([...mem.readBytes(sw + 4, 4)], [2, 1, 4, 3]);

	const tpl = strA('C:\\fooXXXXXX');
	assert.equal(await crt('_mktemp', [tpl]), tpl);
	assert.match(mem.readCString(tpl), /^C:\\fooa\d{5}$/);
	assert.equal(await crt('_mktemp', [strA('bad')]), 0);
	const tn = await crt('tmpnam', [0]);
	assert.match(mem.readCString(tn), /^\\s[0-9a-v]+\.$/);
	await kernel.fs.mkdir(kernel.objectManager.windowsToPosix('C:\\Tmp'), { recursive: true });
	win32.env.set('TMP', 'C:\\Tmp');
	assert.match(mem.readCString(await crt('_tempnam', [0, strA('pre')])), /^C:\\Tmp\\pre[0-9a-v]+$/);
	assert.equal(await crt('_umask', [0o22]), 0);
	assert.equal(await crt('_umask', [0]), 0o22);
	assert.equal(await crt('_getdrive'), 3);
	assert.equal(await crt('_resetstkoflw'), 1);
	assert.equal(await crt('__uncaught_exception'), 0);
	assert.equal(await crt('system', [0]), 1);
});

test('msvcrt coverage: spawn and popen go through CreateProcess', async () => {
	const launched = [];
	const { crt, mem, strA } = await createSubsystem({
		onShellExecute: (req) => {
			launched.push(req);
			return true;
		},
	});
	const argv = mem.heapAlloc(16, true);
	mem.writeU32(argv, strA('tool.exe'));
	mem.writeU32(argv + 4, strA('a b'));
	assert.equal(await crt('_spawnv', [0, strA('C:\\tool.exe'), argv]), 0, '_P_WAIT returns the exit code');
	assert.equal(launched[0].file, 'C:\\tool.exe');
	assert.equal(launched[0].parameters, 'tool.exe "a b"');
	assert.equal(await crt('_spawnv', [1, strA('C:\\tool.exe'), argv]), 0x5000, '_P_NOWAIT returns the handle');
	const fp = await crt('_popen', [strA('dir'), strA('r')]);
	assert.ok(fp !== 0);
	assert.match(launched[2].parameters, /\/c dir$/);
	assert.equal(await crt('fgetc', [fp]), 0xffff_ffff);
	assert.equal(await crt('_pclose', [fp]), 0);
	assert.equal(await crt('_pclose', [fp]), 0xffff_ffff);
});

// Builds a minimal MSVC x86 _ThrowInfo + _CatchableTypeArray + _CatchableType + TypeDescriptor
// plus a std::exception-compatible object { vfptr, whatPtr, doFree }.
function buildMsvcCxxThrowData(mem, rawTypeName, whatText) {
	const td = mem.heapAlloc(16 + rawTypeName.length + 1, true);
	mem.writeCString(td + 8, rawTypeName);

	const ct = mem.heapAlloc(28, true);
	mem.writeU32(ct + 4, td); // pType
	mem.writeU32(ct + 20, 12); // sizeOrOffset

	const cta = mem.heapAlloc(8, true);
	mem.writeU32(cta, 1); // nCatchableTypes
	mem.writeU32(cta + 4, ct);

	const throwInfo = mem.heapAlloc(16, true);
	mem.writeU32(throwInfo + 12, cta);

	const whatPtr = mem.heapAlloc(whatText.length + 1, true);
	mem.writeCString(whatPtr, whatText);
	const obj = mem.heapAlloc(12, true);
	mem.writeU32(obj + 0, 0x0040_9000); // vfptr
	mem.writeU32(obj + 4, whatPtr); // _What
	mem.writeU32(obj + 8, 0); // _DoFree

	return { obj, throwInfo, td };
}

test('exception propagation: uncaught C++ throw faults at the throw site with type name and what()', async () => {
	const { cpu, mem, imports, win32, stackTop } = await createSubsystem();
	const { obj, throwInfo } = buildMsvcCxxThrowData(mem, '.?AVruntime_error@std@@', 'missing PlatformContent/pc');
	const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

	const base = mem.heapAlloc(128, true);
	const iatThrow = base + 0x60;
	mem.writeU32(iatThrow, imports.register('vcruntime140.dll', '_CxxThrowException').thunkAddr);

	// push pThrowInfo; push pObj; call [iatThrow]; <noreturn garbage 0xff 0xff 0xff 0xff>
	const code = [
		0x68,
		...u32(throwInfo),
		0x68,
		...u32(obj),
		0xff,
		0x15,
		...u32(iatThrow),
		0xff,
		0xff,
		0xff,
		0xff,
	];
	mem.writeBytes(base, new Uint8Array(code));
	const expectedThrowSite = (base + 16) >>> 0;

	cpu.esp = stackTop;
	await assert.rejects(
		async () => {
			await cpu.callGuestCdeclAsync(base, [], (t) => {
				if (win32.tryDispatchSync(cpu, t)) return;
				return win32.dispatch(cpu, t);
			});
		},
		(err) => {
			assert.equal(err.name, 'GuestExceptionError');
			assert.equal(err.code, 0xe06d_7363);
			assert.equal(err.eip, expectedThrowSite);
			assert.equal(err.typeName, 'std::runtime_error');
			assert.equal(err.what, 'missing PlatformContent/pc');
			assert.equal(err.report.exceptionObject, obj);
			assert.equal(err.report.throwInfo, throwInfo);
			assert.equal(err.report.source, '_CxxThrowException');
			assert.match(err.message, /std::runtime_error/);
			assert.match(err.message, /missing PlatformContent\/pc/);
			return true;
		},
	);
	assert.equal(cpu.halted, true);
	assert.equal(cpu.eip >>> 0, expectedThrowSite);
});

test('exception propagation: caught C++ throw via _CxxThrowException unwinds into catch block without fault', async () => {
	const { cpu, mem, imports, win32, stackTop } = await createSubsystem();
	const { obj, throwInfo, td } = buildMsvcCxxThrowData(mem, '.?AVruntime_error@std@@', 'handled error');
	const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

	const base = mem.heapAlloc(256, true);
	const iatThrow = base + 0xc0;
	const iatHandler = base + 0xc4;
	mem.writeU32(iatThrow, imports.register('vcruntime140.dll', '_CxxThrowException').thunkAddr);
	mem.writeU32(iatHandler, imports.register('vcruntime140.dll', '__CxxFrameHandler3').thunkAddr);

	// Continuation address inside the function (returns 0x77)
	const contOffset = 0x50;
	const contAddr = (base + contOffset) >>> 0;

	// Catch funclet: returns continuation address in EAX
	const catchFunclet = base + 0x80;
	mem.writeBytes(catchFunclet, new Uint8Array([0xb8, ...u32(contAddr), 0xc3]));

	// HandlerType { adjectives=8 (by ref), pType=td, dispCatchObj=-0x14, addressOfHandler=catchFunclet }
	const handlerType = mem.heapAlloc(16, true);
	mem.writeU32(handlerType + 0, 8);
	mem.writeU32(handlerType + 4, td);
	mem.writeU32(handlerType + 8, (-0x14) >>> 0);
	mem.writeU32(handlerType + 12, catchFunclet);

	// TryBlockMapEntry { tryLow=0, tryHigh=0, catchHigh=1, nCatches=1, pHandlerArray=handlerType }
	const tryBlockMap = mem.heapAlloc(20, true);
	mem.writeU32(tryBlockMap + 0, 0);
	mem.writeU32(tryBlockMap + 4, 0);
	mem.writeU32(tryBlockMap + 8, 1);
	mem.writeU32(tryBlockMap + 12, 1);
	mem.writeU32(tryBlockMap + 16, handlerType);

	// FuncInfo { magic=0x19930522, maxState=2, pUnwindMap=0, nTryBlocks=1, pTryBlockMap=tryBlockMap }
	const funcInfo = mem.heapAlloc(36, true);
	mem.writeU32(funcInfo + 0, 0x1993_0522);
	mem.writeU32(funcInfo + 4, 2);
	mem.writeU32(funcInfo + 8, 0);
	mem.writeU32(funcInfo + 12, 1);
	mem.writeU32(funcInfo + 16, tryBlockMap);

	// __ehhandler stub: mov eax, funcInfo; jmp [iatHandler]
	const ehHandler = base + 0x90;
	mem.writeBytes(ehHandler, new Uint8Array([0xb8, ...u32(funcInfo), 0xff, 0x25, ...u32(iatHandler)]));

	// Function prologue installing MSVC C++ EH frame at [ebp-0x0c], saving esp at [ebp-0x10],
	// then throwing via _CxxThrowException. Continuation at offset 0x50 restores fs:[0] and returns 0x77.
	const code = [
		0x55, // push ebp
		0x8b, 0xec, // mov ebp, esp
		0x6a, 0x00, // push 0 (state = 0 -> inside try block)
		0x68, ...u32(ehHandler), // push ehHandler
		0x64, 0xa1, 0, 0, 0, 0, // mov eax, fs:[0]
		0x50, // push eax -> node is at ebp - 0x0c
		0x64, 0x89, 0x25, 0, 0, 0, 0, // mov fs:[0], esp
		0x83, 0xec, 0x10, // sub esp, 0x10 (locals + saved esp slot at ebp-0x10)
		0x89, 0x65, 0xf0, // mov [ebp-0x10], esp
		0x68, ...u32(throwInfo), // push throwInfo
		0x68, ...u32(obj), // push obj
		0xff, 0x15, ...u32(iatThrow), // call [_CxxThrowException]
		// Should never reach here
		0xb8, 0x99, 0, 0, 0, // mov eax, 0x99
		0xeb, 0x00,
	];
	assert.ok(code.length <= contOffset);
	mem.writeBytes(base, new Uint8Array(code));
	// Continuation at base + contOffset: unlink fs:[0], load caught ptr check, return 0x77
	const contCode = [
		0x8b, 0x4d, 0xf4, // mov ecx, [ebp-0x0c] (prev fs:[0])
		0x64, 0x89, 0x0d, 0, 0, 0, 0, // mov fs:[0], ecx
		0xb8, 0x77, 0, 0, 0, // mov eax, 0x77
		0x8b, 0xe5, // mov esp, ebp
		0x5d, // pop ebp
		0xc3, // ret
	];
	mem.writeBytes(contAddr, new Uint8Array(contCode));

	cpu.esp = stackTop;
	const fs0 = mem.readU32(cpu.fsBase);
	const res = await cpu.callGuestCdeclAsync(base, [], (t) => {
		if (win32.tryDispatchSync(cpu, t)) return;
		return win32.dispatch(cpu, t);
	});
	assert.equal(res >>> 0, 0x77);
	assert.equal(cpu.halted, false);
	assert.equal(mem.readU32(cpu.fsBase), fs0);
});

test('exception propagation: unhandled SEH RaiseException and RtlRaiseException produce precise fault reports', async () => {
	const { cpu, mem, imports, win32, stackTop } = await createSubsystem();
	const fn = buildSehFunction(mem, imports);
	// Patch the exception code pushed inside buildSehFunction from 0xE0000001 to 0xE0000002
	// so the SEH3 filter (which only matches 0xE0000001) declines it and search falls off FS:[0].
	let codeOff = -1;
	for (let off = 0; off < 0x48; off++) {
		if (mem.readU8(fn + off) === 0x68 && mem.readU32(fn + off + 1) === 0xe000_0001) {
			codeOff = off + 1;
			break;
		}
	}
	assert.ok(codeOff > 0, 'found push 0xE0000001 in buildSehFunction');
	mem.writeU32(fn + codeOff, 0xe000_0002);
	// `call dword ptr [raisePtr]` is 6 bytes immediately after the 4-byte immediate
	const expectedRaiseSite = (fn + codeOff + 4 + 6) >>> 0;

	cpu.esp = stackTop;
	await assert.rejects(
		async () => {
			await cpu.callGuestCdeclAsync(fn, [], (t) => win32.dispatch(cpu, t));
		},
		(err) => {
			assert.equal(err.name, 'GuestExceptionError');
			assert.equal(err.report.kind, 'seh');
			assert.equal(err.code, 0xe000_0002);
			assert.equal(err.eip, expectedRaiseSite);
			assert.equal(err.report.source, 'RaiseException');
			assert.ok(err.report.sehChainDepth >= 1);
			return true;
		},
	);
	assert.equal(cpu.halted, true);
	assert.equal(cpu.eip >>> 0, expectedRaiseSite);

	// RtlRaiseException with an unhandled EXCEPTION_RECORD (STATUS_ACCESS_VIOLATION)
	cpu.halted = false;
	const rec = mem.heapAlloc(80, true);
	mem.writeU32(rec + 0, 0xc000_0005); // ExceptionCode
	mem.writeU32(rec + 4, 1); // EXCEPTION_NONCONTINUABLE
	mem.writeU32(rec + 12, 0x0040_5555); // ExceptionAddress
	cpu.esp = (stackTop - 8) >>> 0;
	mem.writeU32(cpu.esp, 0x0040_4444);
	mem.writeU32(cpu.esp + 4, rec);
	mem.writeU32(cpu.fsBase, 0xffff_ffff);
	await assert.rejects(
		async () => {
			await win32.dispatch(cpu, imports.register('ntdll.dll', 'RtlRaiseException').thunkAddr);
		},
		(err) => {
			assert.equal(err.name, 'GuestExceptionError');
			assert.equal(err.report.kind, 'seh');
			assert.equal(err.code, 0xc000_0005);
			assert.equal(err.eip, 0x0040_5555);
			assert.equal(err.report.source, 'RtlRaiseException');
			return true;
		},
	);
	assert.equal(cpu.halted, true);
});

test('exception propagation: CRT raise() with SIG_DFL faults with signal report, SIG_IGN returns 0', async () => {
	const { cpu, mem, imports, win32, stackTop } = await createSubsystem();
	// Default SIG_DFL = 0: raise(SIGABRT) must halt with a precise signal fault at the call site
	cpu.esp = (stackTop - 8) >>> 0;
	mem.writeU32(cpu.esp, 0x0040_7777);
	mem.writeU32(cpu.esp + 4, 22);
	await assert.rejects(
		async () => {
			await win32.dispatch(cpu, imports.register('msvcrt.dll', 'raise').thunkAddr);
		},
		(err) => {
			assert.equal(err.name, 'GuestExceptionError');
			assert.equal(err.report.kind, 'signal');
			assert.equal(err.report.signal, 22);
			assert.equal(err.report.signalName, 'SIGABRT');
			assert.equal(err.eip, 0x0040_7777);
			assert.equal(err.report.source, 'raise');
			return true;
		},
	);
	assert.equal(cpu.halted, true);
	assert.equal(cpu.eip >>> 0, 0x0040_7777);

	// SIG_IGN = 1 registered in UnifiedWindowsCrt ignores the signal and returns 0
	cpu.halted = false;
	cpu.esp = (stackTop - 12) >>> 0;
	mem.writeU32(cpu.esp, 0x0040_8888);
	mem.writeU32(cpu.esp + 4, 22);
	mem.writeU32(cpu.esp + 8, 1); // SIG_IGN
	assert.equal(await win32.crt.dispatch(cpu, 'ucrtbase.dll', 'signal'), true);
	cpu.esp = (stackTop - 8) >>> 0;
	mem.writeU32(cpu.esp, 0x0040_8899);
	mem.writeU32(cpu.esp + 4, 22);
	await win32.dispatch(cpu, imports.register('msvcrt.dll', 'raise').thunkAddr);
	assert.equal(cpu.halted, false);
	assert.equal(cpu.eax >>> 0, 0);
	assert.equal(cpu.eip >>> 0, 0x0040_8899);
});
