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
const { formatInteger, filebufOpenFlags, fdivRegisterForm } = await import('./coverageMsvcrtOld.ts');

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
	const fs = createMemoryFs();
	const kernel = new NtKernel(fs);
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, {});
	const stackBase = mem.heapAlloc(1 << 18, true);
	const stackTop = (stackBase + (1 << 18) - 0x100) >>> 0;
	cpu.esp = stackTop;

	async function call(dll, fn, args = [], ecx) {
		if (ecx !== undefined) cpu.ecx = ecx >>> 0;
		cpu.esp = (stackTop - (args.length + 1) * 4) >>> 0;
		mem.writeU32(cpu.esp, 0xdead_beef);
		for (let i = 0; i < args.length; i++) mem.writeU32(cpu.esp + 4 + i * 4, args[i] >>> 0);
		const espBefore = cpu.esp;
		await win32.dispatch(cpu, imports.register(dll, fn).thunkAddr);
		assert.equal(cpu.eip >>> 0, 0xdead_beef, `${fn} returns to caller`);
		return { eax: cpu.eax >>> 0, popped: (cpu.esp - espBefore - 4) >>> 0 };
	}
	// thiscall member of msvcrt40.dll
	const m = async (fn, self, args = []) => (await call('msvcrt40.dll', fn, args, self)).eax;
	const strA = (s) => {
		const p = mem.heapAlloc(s.length + 1, true);
		mem.writeCString(p, s, s.length + 1);
		return p;
	};
	const posix = (win) => kernel.objectManager.windowsToPosix(win);
	return { kernel, fs, mem, cpu, win32, imports, call, m, strA, posix, stackTop };
}

// the ios subobject through the vbtable at the start of an istream/ostream
const iosOf = (mem, obj) => (obj + mem.readI32(mem.readU32(obj) + 4)) >>> 0;
const IOS_STATE = 8;
const IOS_FLAGS = 0x24;
const IOS_WIDTH = 0x30;
const IOS_FILL = 0x2c;

test('msvcrt40 iostream: ostrstream inserters, padding, endl and str()', async () => {
	const { mem, m, call, strA } = await createSubsystem();
	const os = mem.heapAlloc(0x58, true);
	const r = await call('msvcrt40.dll', '??0ostrstream@@QAE@XZ', [1], os);
	assert.equal(r.eax, os);
	assert.equal(r.popped, 4, 'the most derived flag is popped too');
	const ios = iosOf(mem, os);
	assert.equal(ios, os + 8);
	assert.equal(mem.readU32(ios + IOS_STATE), 0);
	assert.equal(mem.readU32(ios + 0x1c), 1, 'delbuf');
	await m('??6ostream@@QAEAAV0@PBD@Z', os, [strA('n=')]);
	await m('??6ostream@@QAEAAV0@H@Z', os, [-42]);
	await m('??6ostream@@QAEAAV0@E@Z', os, [0x20]);
	// hex with showbase and uppercase, right aligned in 8 with '*'
	mem.writeU32(ios + IOS_FLAGS, 0x40 | 0x80 | 0x200);
	mem.writeU32(ios + IOS_WIDTH, 8);
	mem.writeU8(ios + IOS_FILL, 0x2a);
	await m('??6ostream@@QAEAAV0@K@Z', os, [0xbeef]);
	assert.equal(mem.readU32(ios + IOS_WIDTH), 0, 'osfx resets the width');
	mem.writeU32(ios + IOS_FLAGS, 0x02);
	mem.writeU32(ios + IOS_WIDTH, 4);
	await m('??6ostream@@QAEAAV0@F@Z', os, [0xffff]);
	await m('?put@ostream@@QAEAAV1@E@Z', os, [0x21]);
	await m('?write@ostream@@QAEAAV1@PBDH@Z', os, [strA('xyz'), 2]);
	assert.equal((await call('msvcrt40.dll', '?endl@@YAAAVostream@@AAV1@@Z', [os])).eax, os);
	await m('??6ostream@@QAEAAV0@E@Z', os, [0]);
	const sb = mem.readU32(ios + 4);
	assert.equal(await m('?tellp@ostream@@QAEJXZ', os), 23);
	const s = await m('?str@strstreambuf@@QAEPADXZ', sb);
	assert.equal(mem.readCString(s), 'n=-42 **0XBEEF-1**!xy\n');
	await call('msvcrt40.dll', '??_Distrstream@@QAEXXZ', [], os);
	assert.equal(mem.readU32(ios + 4), 0, 'the ios let go of its buffer');
	assert.equal(mem.readU32(ios + IOS_STATE), 4);
});

test('msvcrt40 iostream: an inline sputc reaches overflow through the streambuf vtable', async () => {
	const { mem, call, win32, cpu, stackTop } = await createSubsystem();
	const os = mem.heapAlloc(0x58, true);
	await call('msvcrt40.dll', '??0ostrstream@@QAE@XZ', [1], os);
	const sb = mem.readU32(iosOf(mem, os) + 4);
	const vt = mem.readU32(sb);
	// slot 7 is overflow(int): a dynamic strstreambuf grows and stores the byte
	cpu.ecx = sb;
	cpu.esp = (stackTop - 8) >>> 0;
	mem.writeU32(cpu.esp, 0xdead_beef);
	mem.writeU32(cpu.esp + 4, 0x51);
	await win32.dispatch(cpu, mem.readU32(vt + 7 * 4));
	assert.equal(cpu.eip >>> 0, 0xdead_beef);
	assert.equal(cpu.eax, 1);
	const pbase = mem.readU32(sb + 0x18);
	assert.notEqual(pbase, 0);
	assert.equal(mem.readU8(pbase), 0x51);
	assert.equal(mem.readU32(sb + 0x1c), pbase + 1, 'pptr moved past the byte');
	assert.ok(mem.readU32(sb + 0x20) > pbase, 'an inline sputc now finds room');
});

test('msvcrt40 iostream: ofstream writes a file that ifstream reads, seeks and closes', async () => {
	const { mem, m, call, strA, fs, posix } = await createSubsystem();
	const of = mem.heapAlloc(0x58, true);
	await call('msvcrt40.dll', '??0ofstream@@QAE@PBDHH@Z', [strA('C:\\io.txt'), 2, 0o644, 1], of);
	const oios = iosOf(mem, of);
	assert.equal(mem.readU32(oios + IOS_STATE), 0, 'opened');
	await m('??6ostream@@QAEAAV0@PBD@Z', of, [strA('hello world\nline two\n')]);
	await m('??6ostream@@QAEAAV0@I@Z', of, [7]);
	await m('?close@ofstream@@QAEXXZ', of);
	assert.equal(mem.readU32(oios + IOS_STATE), 0);
	assert.equal(dec.decode(fs.files.get(posix('C:\\io.txt'))), 'hello world\nline two\n7');
	await call('msvcrt40.dll', '??_Dofstream@@QAEXXZ', [], of);

	const inf = mem.heapAlloc(0x5c, true);
	await call('msvcrt40.dll', '??0ifstream@@QAE@PBDHH@Z', [strA('C:\\io.txt'), 1, 0o644, 1], inf);
	const iios = iosOf(mem, inf);
	assert.equal(iios, inf + 0xc);
	assert.equal(mem.readU32(iios + IOS_STATE), 0);
	assert.equal(mem.readU32(iios + IOS_FLAGS) & 1, 1, 'skipws');
	assert.equal(await m('?peek@istream@@QAEHXZ', inf), 0x68);
	assert.equal(await m('?get@istream@@QAEHXZ', inf), 0x68);
	const ch = mem.heapAlloc(4, true);
	await m('?get@istream@@QAEAAV1@AAD@Z', inf, [ch]);
	assert.equal(mem.readU8(ch), 0x65);
	assert.equal(await m('?tellg@istream@@QAEJXZ', inf), 2, 'tellg counts the bytes taken, not the buffered ones');
	// the inline getline: _fGline set, the delimiter is extracted and counted
	const buf = mem.heapAlloc(64, true);
	mem.writeU32(inf + 4, 1);
	await m('?get@istream@@IAEAAV1@PADHH@Z', inf, [buf, 64, 10]);
	assert.equal(mem.readCString(buf), 'llo world');
	assert.equal(mem.readU32(inf + 8), 10, 'gcount includes the delimiter');
	assert.equal(mem.readU32(inf + 4), 0, '_fGline cleared');
	// plain get stops before the delimiter
	await m('?get@istream@@IAEAAV1@PADHH@Z', inf, [buf, 64, 0x20]);
	assert.equal(mem.readCString(buf), 'line');
	await m('?putback@istream@@QAEAAV1@D@Z', inf, [0x65]);
	assert.equal(await m('?get@istream@@QAEHXZ', inf), 0x65);
	await m('?seekg@istream@@QAEAAV1@JW4seek_dir@ios@@@Z', inf, [-1, 2]);
	assert.equal(await m('?get@istream@@QAEHXZ', inf), 0x37);
	assert.equal(await m('?get@istream@@QAEHXZ', inf) | 0, -1);
	assert.equal(mem.readU32(iios + IOS_STATE) & 1, 1, 'eofbit');
	mem.writeU32(iios + IOS_STATE, 0);
	await m('?seekg@istream@@QAEAAV1@J@Z', inf, [6]);
	await m('?read@istream@@QAEAAV1@PADH@Z', inf, [buf, 5]);
	assert.equal(dec.decode(mem.readBytes(buf, 5)), 'world');
	assert.equal(mem.readU32(inf + 8), 5);
	await m('?read@istream@@QAEAAV1@PADH@Z', inf, [buf, 100]);
	assert.equal(mem.readU32(iios + IOS_STATE), 3, 'short read: failbit and eofbit');
	await m('?close@ifstream@@QAEXXZ', inf);
	assert.equal(mem.readU32(iios + IOS_STATE), 0);
	await m('?close@ifstream@@QAEXXZ', inf);
	assert.equal(mem.readU32(iios + IOS_STATE), 2, 'closing a closed file fails');

	// ios::in alone creates a missing file (the VC 4 rule); with nocreate the open fails
	const bad = mem.heapAlloc(0x5c, true);
	await call('msvcrt40.dll', '??0ifstream@@QAE@PBDHH@Z', [strA('C:\\none.txt'), 0x21, 0o644, 1], bad);
	assert.equal(mem.readU32(iosOf(mem, bad) + IOS_STATE), 2);
	const of2 = mem.heapAlloc(0x58, true);
	await call('msvcrt40.dll', '??0ofstream@@QAE@XZ', [1], of2);
	await m('?open@ofstream@@QAEXPBDHH@Z', of2, [strA('C:\\b.bin'), 0x82, 0o644]);
	const fb = mem.readU32(iosOf(mem, of2) + 4);
	assert.equal(await m('?setmode@filebuf@@QAEHH@Z', fb, [0x4000]), 0x8000, 'previous mode was binary');
	await m('??6ostream@@QAEAAV0@J@Z', of2, [-5]);
	// deleting the stream deletes the filebuf, which closes and flushes the file
	await call('msvcrt40.dll', '??_Dofstream@@QAEXXZ', [], of2);
	assert.equal(dec.decode(fs.files.get(posix('C:\\b.bin'))), '-5');
});

test('msvcrt40 iostream: istrstream, strstream with ios::app, ws, freeze, xalloc', async () => {
	const { mem, m, call, strA } = await createSubsystem();
	const is = mem.heapAlloc(0x5c, true);
	await call('msvcrt40.dll', '??0istrstream@@QAE@PADH@Z', [strA('  ab cd'), 4, 1], is);
	assert.equal((await call('msvcrt40.dll', '?ws@@YAAAVistream@@AAV1@@Z', [is])).eax, is);
	assert.equal(await m('?get@istream@@QAEHXZ', is), 0x61);
	assert.equal(await m('?get@istream@@QAEHXZ', is), 0x62);
	assert.equal(await m('?get@istream@@QAEHXZ', is) | 0, -1, 'the length limits the input');
	await call('msvcrt40.dll', '??_Distrstream@@QAEXXZ', [], is);
	const is2 = mem.heapAlloc(0x5c, true);
	await call('msvcrt40.dll', '??0istrstream@@QAE@PAD@Z', [strA('xy'), 1], is2);
	assert.equal(await m('?peek@istream@@QAEHXZ', is2), 0x78);

	const text = mem.heapAlloc(32, true);
	mem.writeCString(text, 'abc', 32);
	const ss = mem.heapAlloc(0x64, true);
	await call('msvcrt40.dll', '??0strstream@@QAE@PADHH@Z', [text, 32, 3 | 8, 1], ss);
	const sios = iosOf(mem, ss);
	assert.equal(sios, ss + 0x14);
	assert.equal(iosOf(mem, ss + 0xc), sios, 'the ostream part reaches the same ios');
	await m('??6ostream@@QAEAAV0@PBD@Z', ss + 0xc, [strA('de')]);
	await m('??6ostream@@QAEAAV0@E@Z', ss + 0xc, [0]);
	assert.equal(mem.readCString(text), 'abcde', 'ios::app starts after the text');
	assert.equal(await m('?get@istream@@QAEHXZ', ss), 0x61);
	await call('msvcrt40.dll', '??_Dstrstream@@QAEXXZ', [], ss);

	const os = mem.heapAlloc(0x58, true);
	await call('msvcrt40.dll', '??0ostrstream@@QAE@PADHH@Z', [text, 4, 2, 1], os);
	await m('??6ostream@@QAEAAV0@PBD@Z', os, [strA('123456')]);
	assert.equal(mem.readU32(iosOf(mem, os) + IOS_STATE), 6, 'a fixed buffer overflows into bad|fail');
	assert.equal(dec.decode(mem.readBytes(text, 4)), '1234');
	const sb = mem.readU32(iosOf(mem, os) + 4);
	await m('?freeze@strstreambuf@@QAEXH@Z', sb, [0]);
	assert.equal(mem.readU32(sb + 0x4c), 0, 'a static buffer never becomes dynamic');

	const first = (await call('msvcrt40.dll', '?xalloc@ios@@SAHXZ')).eax;
	assert.equal(first, 0);
	for (let i = 1; i <= 7; i++) assert.equal((await call('msvcrt40.dll', '?xalloc@ios@@SAHXZ')).eax, i);
	assert.equal((await call('msvcrt40.dll', '?xalloc@ios@@SAHXZ')).eax | 0, -1);
});

test('msvcrt40 data exports resolve through patchDataImports', async () => {
	const { mem, win32, call } = await createSubsystem();
	const stdio = win32.msvcrt;
	const bin = stdio.getDataExportAddress('?binary@filebuf@@2HB');
	assert.equal(mem.readU32(bin), 0x8000);
	assert.equal(mem.readU32(stdio.getDataExportAddress('?openprot@filebuf@@2HB')), 0o644);
	assert.notEqual(stdio.getDataExportAddress('?x_statebuf@ios@@0PAJA'), null);
	const iat = mem.heapAlloc(32, true);
	const names = ['?binary@filebuf@@2HB', '_acmdln_dll', '_commode_dll', '_fmode_dll', '_environ_dll', '_pctype_dll', '__mb_cur_max_dll'];
	const recs = names.map((funcName, i) => ({
		dllName: i === 0 ? 'msvcrt40.dll' : 'crtdll.dll',
		funcName,
		ordinal: null,
		iatAddr: iat + i * 4,
		thunkAddr: 0,
	}));
	assert.equal(stdio.patchDataImports(recs), names.length);
	assert.equal(mem.readU32(iat), bin);
	assert.equal(mem.readU32(iat + 4), stdio.getDataExportAddress('_acmdln'));
	assert.equal(mem.readU32(mem.readU32(iat + 24)), 1, '__mb_cur_max_dll');
	// __p__ accessors hand out the same variables
	assert.equal((await call('msvcrt40.dll', '__p__winmajor')).eax, stdio.getDataExportAddress('_winmajor'));
	assert.equal(mem.readU32((await call('msvcrt40.dll', '__p__winmajor')).eax), 5);
	assert.equal(mem.readU32((await call('msvcrt40.dll', '__p__timezone')).eax) | 0, new Date().getTimezoneOffset() * 60);
	assert.equal(mem.readU32((await call('msvcrt40.dll', '__p__daylight')).eax), 0);
	const tz = (await call('msvcrt40.dll', '__p__tzname')).eax;
	assert.equal(mem.readCString(mem.readU32(tz)), 'UTC');
});

test('old CRT helpers: FDIV workaround, _ismbc, _mbs forwards, _mtlock, se translator', async () => {
	const { mem, cpu, call, strA } = await createSubsystem();
	cpu.fpuPush(3);
	cpu.fpuPush(12);
	cpu.eax = 0x1234_560d; // i = 1, v = 5: FDIVP ST(1),ST
	const r = await call('msvcrt40.dll', '_adj_fdiv_r');
	assert.equal(r.eax, 0x0d);
	assert.equal(cpu.fpuGet(0), 3 / 12);
	cpu.fpuPop();
	cpu.fpuPush(10);
	cpu.eax = 0x77;
	const r2 = await call('msvcrt20.dll', '_adj_fdiv_m32i', [4]);
	assert.equal(r2.popped, 4, 'stdcall over the operand');
	assert.equal(r2.eax, 0x77, 'EAX is kept');
	assert.equal(cpu.fpuPop(), 2.5);
	const f = { st: [8, 2], fpuGet(i) { return this.st[i]; }, fpuSet(i, v) { this.st[i] = v; }, fpuPop() { return this.st.shift(); } };
	fdivRegisterForm(f, 0x08 | 2); // FDIVR ST,ST(1): ST = ST(1)/ST
	assert.equal(f.st[0], 2 / 8);

	assert.equal((await call('msvcrt40.dll', '_ismbcalnum', [0x5a])).eax, 1);
	assert.equal((await call('msvcrt40.dll', '_ismbcalnum', [0x2d])).eax, 0);
	assert.equal((await call('msvcrt40.dll', '_ismbcdigit', [0x37])).eax, 1);
	assert.equal((await call('msvcrt40.dll', '_ismbcdigit', [0x8137])).eax, 0, 'no double byte codes');
	assert.equal((await call('msvcrt40.dll', '_ismbcspace', [0x09])).eax, 1);
	const s = strA('hello, world');
	assert.equal((await call('msvcrt40.dll', '_mbspbrk', [s, strA(' ,')])).eax, s + 5);
	assert.equal((await call('msvcrt20.dll', '_mbscoll', [strA('abc'), strA('abd')])).eax | 0, -1);

	const cs = mem.heapAlloc(24, true);
	await call('kernel32.dll', 'InitializeCriticalSection', [cs]);
	assert.equal((await call('msvcrt40.dll', '_mtlock', [cs])).popped, 0, 'cdecl');
	assert.equal((await call('msvcrt40.dll', '_mtlock', [cs])).popped, 0, 'the lock is recursive');
	await call('msvcrt40.dll', '_mtunlock', [cs]);
	await call('msvcrt40.dll', '_mtunlock', [cs]);

	const tr = '?_set_se_translator@@YAP6AXIPAU_EXCEPTION_POINTERS@@@ZP6AXI0@Z@Z';
	assert.equal((await call('msvcrt40.dll', tr, [0x401000])).eax, 0);
	assert.equal((await call('msvcrt40.dll', tr, [0])).eax, 0x401000);
});

test('helpers: integer formatting and filebuf open modes', () => {
	assert.deepEqual(formatInteger(-1, 0x40, true, 16), { leader: '', value: 'ffff' });
	assert.deepEqual(formatInteger(255, 0x40 | 0x80 | 0x200, false), { leader: '0X', value: 'FF' });
	assert.deepEqual(formatInteger(8, 0x20 | 0x80, true), { leader: '0', value: '10' });
	assert.deepEqual(formatInteger(5, 0x400, true), { leader: '+', value: '5' });
	assert.deepEqual(formatInteger(0, 0x400 | 0x40, true), { leader: '', value: '0' });
	// out alone truncates; in|out keeps the file; app appends; nocreate drops O_CREAT
	assert.equal(filebufOpenFlags(0x02, 0o644).oflag, 0x4000 | 0x100 | 0x200 | 0x1);
	assert.equal(filebufOpenFlags(0x03, 0o644).oflag, 0x4000 | 0x100 | 0x2);
	assert.equal(filebufOpenFlags(0x08, 0o644).oflag, 0x4000 | 0x100 | 0x8 | 0x1);
	assert.equal(filebufOpenFlags(0x21 | 0x80, 0o644).oflag, 0x8000);
	assert.equal(filebufOpenFlags(0x01, 0o4000).shflag, 0x10);
	assert.equal(filebufOpenFlags(0, 0), null);
});
