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

async function createSubsystem(options = {}) {
	const kernel = new NtKernel(createMemoryFs());
	await kernel.init();
	const mem = new GuestMemory();
	mem.initTebPeb(0x0040_0000, 1200, 1204);
	const cpu = new X86Cpu(mem);
	const imports = new HleImportRegistry();
	const win32 = new Win32HleSubsystem(kernel, mem, imports, options);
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

const { createHash } = await import('node:crypto');

// "ABCABCABC" as COMPRESS.EXE would write it: three literals, then six bytes from window 0xff0
const SZDD = new Uint8Array([0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33, 0x41, 0x45, 9, 0, 0, 0, 0x07, 0x41, 0x42, 0x43, 0xf0, 0xf3]);

test('lz32: SZDD files open, read, seek, copy and name their expansion', async () => {
	const { call, mem, kernel, strA } = await createSubsystem();
	const posix = (w) => kernel.objectManager.windowsToPosix(w);
	await kernel.fs.mkdir(posix('C:\\Temp'), { recursive: true });
	await kernel.fs.writeFileBytes(posix('C:\\Temp\\SETUP.EX_'), SZDD);
	await kernel.fs.writeFileBytes(posix('C:\\Temp\\plain.txt'), new TextEncoder().encode('hello'));

	const ofs = mem.heapAlloc(136, true);
	// the plain name is missing, so the compressed name is tried
	const h = await call('lz32.dll', 'LZOpenFileA', [strA('C:\\Temp\\SETUP.EXE'), ofs, 0]);
	assert.equal(h.popped, 12);
	assert.equal(h.eax, 0x400, 'an LZ handle');
	const buf = mem.heapAlloc(32, true);
	const r = await call('lz32.dll', 'LZRead', [h.eax, buf, 32]);
	assert.equal(r.eax, 9);
	assert.equal(mem.readCString(buf), 'ABCABCABC');
	assert.equal((await call('lz32.dll', 'LZSeek', [h.eax, 3, 0])).eax, 3);
	assert.equal((await call('lz32.dll', 'LZRead', [h.eax, buf, 2])).eax, 2);
	assert.equal(String.fromCharCode(mem.readU8(buf), mem.readU8(buf + 1)), 'AB');
	assert.equal((await call('lz32.dll', 'LZSeek', [h.eax, 100, 0])).eax, 0xffff_fff9, 'LZERROR_BADVALUE');
	assert.equal((await call('lz32.dll', 'LZClose', [h.eax])).popped, 4);

	// a file without the header is the plain HFILE
	const p = await call('lz32.dll', 'LZOpenFileA', [strA('C:\\Temp\\plain.txt'), ofs, 0]);
	assert.ok(p.eax !== 0xffff_ffff && (p.eax < 0x400 || p.eax >= 0x410));
	assert.equal((await call('lz32.dll', 'LZRead', [p.eax, buf, 32])).eax, 5);
	await call('lz32.dll', 'LZClose', [p.eax]);

	const out = mem.heapAlloc(260, true);
	assert.equal((await call('lz32.dll', 'GetExpandedNameA', [strA('C:\\Temp\\SETUP.EX_'), out])).eax, 1);
	assert.equal(mem.readCString(out), 'C:\\Temp\\SETUP.EXE');

	// LZCopy from a plain HFILE expands into the destination
	const src = await call('kernel32.dll', 'OpenFile', [strA('C:\\Temp\\SETUP.EX_'), ofs, 0]);
	const dst = await call('kernel32.dll', '_lcreat', [strA('C:\\Temp\\SETUP.EXE'), 0]);
	assert.equal((await call('lz32.dll', 'LZCopy', [src.eax, dst.eax])).eax, 9);
	await call('kernel32.dll', '_lclose', [dst.eax]);
	assert.equal(new TextDecoder().decode(await kernel.fs.readFileBytes(posix('C:\\Temp\\SETUP.EXE'))), 'ABCABCABC');
	assert.equal((await call('lz32.dll', 'LZOpenFileA', [strA('C:\\Temp\\none.txt'), ofs, 0])).eax, 0xffff_ffff);
});

test('version: VerInstallFile expands into the destination, VerFindFile locates files', async () => {
	const { call, mem, kernel, strA, strW } = await createSubsystem();
	const posix = (w) => kernel.objectManager.windowsToPosix(w);
	await kernel.fs.mkdir(posix('C:\\Disk'), { recursive: true });
	await kernel.fs.mkdir(posix('C:\\App'), { recursive: true });
	await kernel.fs.writeFileBytes(posix('C:\\Disk\\SETUP.EX_'), SZDD);
	const tmp = mem.heapAlloc(64, true);
	const tmpLen = mem.heapAlloc(4, true);
	mem.writeU32(tmpLen, 32);
	const r = await call('version.dll', 'VerInstallFileA', [0, strA('SETUP.EX_'), strA('SETUP.EXE'), strA('C:\\Disk'), strA('C:\\App'), strA(''), tmp, tmpLen]);
	assert.equal(r.popped, 32);
	assert.equal(r.eax, 0);
	assert.equal(new TextDecoder().decode(await kernel.fs.readFileBytes(posix('C:\\App\\SETUP.EXE'))), 'ABCABCABC');
	assert.equal(await kernel.fs.exists(posix('C:\\App\\temp.000')), false, 'the temp file was renamed');

	// a missing source
	const bad = await call('version.dll', 'VerInstallFileW', [0, strW('NONE.EX_'), strW('NONE.EXE'), strW('C:\\Disk'), strW('C:\\App'), strW(''), tmp, tmpLen]);
	assert.equal(bad.eax, 0x10000, 'VIF_CANNOTREADSRC');

	const cur = mem.heapAlloc(520, true);
	const dest = mem.heapAlloc(520, true);
	const curLen = mem.heapAlloc(4, true);
	const destLen = mem.heapAlloc(4, true);
	mem.writeU32(curLen, 260);
	mem.writeU32(destLen, 260);
	const f = await call('version.dll', 'VerFindFileA', [0, strA('SETUP.EXE'), 0, strA('C:\\App'), cur, curLen, dest, destLen]);
	assert.equal(f.popped, 32);
	assert.equal(f.eax, 0);
	assert.equal(mem.readCString(cur), 'C:\\App');
	assert.equal(mem.readCString(dest), 'C:\\App');
	mem.writeU32(curLen, 260);
	mem.writeU32(destLen, 260);
	const g = await call('version.dll', 'VerFindFileA', [0, strA('NOPE.DLL'), 0, strA('C:\\App'), cur, curLen, dest, destLen]);
	assert.equal(g.eax, 1, 'VFF_CURNEDEST: no current copy');
	assert.equal(mem.readU32(curLen), 1);
});

test('userenv: AppContainer SIDs and profile deletion', async () => {
	const { call, mem, kernel, strW } = await createSubsystem();
	const pp = mem.heapAlloc(4, true);
	const name = 'Microsoft.WindowsCalculator_8wekyb3d8bbwe';
	const r = await call('userenv.dll', 'DeriveAppContainerSidFromAppContainerName', [strW(name), pp]);
	assert.equal(r.popped, 8);
	assert.equal(r.eax, 0);
	const sid = mem.readU32(pp);
	const hash = createHash('sha256').update(Buffer.from(name.toLowerCase(), 'utf16le')).digest();
	const subs = [];
	for (let i = 0; i < mem.readU8(sid + 1); i++) subs.push(mem.readU32(sid + 8 + i * 4));
	assert.deepEqual(subs, [2, ...Array.from({ length: 7 }, (_, i) => hash.readUInt32LE(i * 4))]);
	assert.equal(mem.readU8(sid + 7), 15);
	assert.equal((await call('userenv.dll', 'DeriveAppContainerSidFromAppContainerName', [0, pp])).eax, 0x8007_0057);

	const sidStr = 'S-1-5-21-1-2-3-1005';
	const hk = mem.heapAlloc(4, true);
	assert.equal(
		(await call('advapi32.dll', 'RegCreateKeyExW', [0x8000_0002, strW(`SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\ProfileList\\${sidStr}`), 0, 0, 0, 0xf003f, 0, hk, 0])).eax,
		0
	);
	const path = 'C:\\Documents and Settings\\old';
	const pv = strW(path);
	await call('advapi32.dll', 'RegSetValueExW', [mem.readU32(hk), strW('ProfileImagePath'), 0, 2, pv, (path.length + 1) * 2]);
	const zero = mem.heapAlloc(4, true);
	await call('advapi32.dll', 'RegSetValueExW', [mem.readU32(hk), strW('State'), 0, 4, zero, 4]);
	await call('advapi32.dll', 'RegCloseKey', [mem.readU32(hk)]);
	const dir = kernel.objectManager.windowsToPosix(path);
	await kernel.fs.mkdir(`${dir}/Desktop`, { recursive: true });
	await kernel.fs.writeFileBytes(`${dir}/Desktop/a.txt`, new Uint8Array([1]));
	const d = await call('userenv.dll', 'DeleteProfileW', [strW(sidStr), 0, 0]);
	assert.equal(d.popped, 12);
	assert.equal(d.eax, 1);
	assert.equal(await kernel.fs.exists(`${dir}/Desktop/a.txt`), false);
	assert.equal(await kernel.fs.exists(dir), false);
	assert.equal((await call('userenv.dll', 'DeleteProfileW', [strW(sidStr), 0, 0])).eax, 0);
	assert.equal(mem.getLastError(), 2);
});

test('shcore: CommandLineToArgvW goes to shell32', async () => {
	const { call, mem, strW } = await createSubsystem();
	const n = mem.heapAlloc(4, true);
	const r = await call('shcore.dll', 'CommandLineToArgvW', [strW('app.exe "a b" c'), n]);
	assert.equal(r.popped, 8);
	assert.equal(mem.readU32(n), 3);
	assert.equal(mem.readWString(mem.readU32(r.eax + 4)), 'a b');
});
