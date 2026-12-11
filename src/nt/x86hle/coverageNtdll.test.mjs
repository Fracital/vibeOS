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

const NT = 'ntdll.dll';
const le32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

test('ntdll coverage: SIDs, ACLs and security descriptors', async () => {
	const { call, mem, us } = await createSubsystem();
	const { sidBytes } = await import('./coverageAdvapi32.ts');
	const admins = mem.heapAlloc(16, true);
	mem.writeBytes(admins, sidBytes('S-1-5-32-544'));
	assert.equal((await call(NT, 'RtlLengthSid', [admins])).eax, 16);
	const copy = mem.heapAlloc(16, true);
	assert.equal((await call(NT, 'RtlCopySid', [8, copy, admins])).eax, 0xc000_0023);
	assert.equal((await call(NT, 'RtlCopySid', [16, copy, admins])).eax, 0);
	const text = mem.heapAlloc(8, true);
	const r = await call(NT, 'RtlConvertSidToUnicodeString', [text, copy, 1]);
	assert.equal(r.popped, 12);
	assert.equal(r.eax, 0);
	assert.equal(mem.readWString(mem.readU32(text + 4)), 'S-1-5-32-544');

	const acl = mem.heapAlloc(64, true);
	assert.equal((await call(NT, 'RtlCreateAcl', [acl, 64, 2])).eax, 0);
	assert.equal((await call(NT, 'RtlAddAccessAllowedAce', [acl, 2, 0x1f01ff, admins])).eax, 0);
	assert.equal(mem.readU16(acl + 4), 1);
	assert.equal(mem.readU32(acl + 12), 0x1f01ff);
	assert.equal((await call(NT, 'RtlAddAccessAllowedAce', [acl, 2, 1, admins])).eax, 0);
	assert.equal((await call(NT, 'RtlAddAccessAllowedAce', [acl, 2, 1, admins])).eax, 0xc000_0099);

	const sd = mem.heapAlloc(20, true);
	assert.equal((await call(NT, 'RtlCreateSecurityDescriptor', [sd, 1])).eax, 0);
	assert.equal((await call(NT, 'RtlSetDaclSecurityDescriptor', [sd, 1, acl, 0])).eax, 0);
	const out = mem.heapAlloc(12, true);
	assert.equal((await call(NT, 'RtlGetDaclSecurityDescriptor', [sd, out, out + 4, out + 8])).eax, 0);
	assert.equal(mem.readU8(out), 1);
	assert.equal(mem.readU32(out + 4), acl);
	assert.equal((await call(NT, 'RtlSetOwnerSecurityDescriptor', [sd, admins, 0])).eax, 0);
	assert.equal((await call(NT, 'RtlLengthSecurityDescriptor', [sd])).eax, 20 + 16 + 64);

	// S-1-5-80 plus the SHA-1 of "TRUSTEDINSTALLER" is the well-known TrustedInstaller SID
	const svc = mem.heapAlloc(32, true);
	const len = mem.heapAlloc(4, true);
	mem.writeU32(len, 32);
	assert.equal((await call(NT, 'RtlCreateServiceSid', [us('TrustedInstaller'), svc, len])).eax, 0);
	await call(NT, 'RtlConvertSidToUnicodeString', [text, svc, 1]);
	assert.equal(
		mem.readWString(mem.readU32(text + 4)),
		'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
	);
});

test('ntdll coverage: privileges round trip through both adjust calls', async () => {
	const { call, mem } = await createSubsystem();
	const was = mem.heapAlloc(4, true);
	assert.equal((await call(NT, 'RtlAdjustPrivilege', [20, 1, 0, was])).eax, 0); // SeDebugPrivilege
	assert.equal(mem.readU8(was), 0);
	assert.equal((await call(NT, 'RtlAdjustPrivilege', [20, 0, 0, was])).eax, 0);
	assert.equal(mem.readU8(was), 1);
	assert.equal((await call(NT, 'RtlAdjustPrivilege', [7, 1, 0, was])).eax, 0xc000_0061); // SeTcbPrivilege
	const ns = mem.heapAlloc(28, true);
	mem.writeU32(ns, 2);
	mem.writeU32(ns + 4, 19); // SeShutdownPrivilege, enabled
	mem.writeU32(ns + 12, 2);
	mem.writeU32(ns + 16, 2); // SeCreateTokenPrivilege: not held
	mem.writeU32(ns + 24, 2);
	const prev = mem.heapAlloc(64, true);
	const ret = mem.heapAlloc(4, true);
	const r = await call(NT, 'NtAdjustPrivilegesToken', [0x10, 0, ns, 64, prev, ret]);
	assert.equal(r.eax, 0x106); // STATUS_NOT_ALL_ASSIGNED
	assert.equal(mem.readU32(prev), 1);
	assert.equal(mem.readU32(prev + 4), 19);
	assert.equal(mem.readU32(prev + 12), 0);
	assert.equal((await call(NT, 'RtlAdjustPrivilege', [19, 1, 0, was])).eax, 0);
	assert.equal(mem.readU8(was), 1);
});

test('ntdll coverage: environment blocks', async () => {
	const { call, mem, us, win32 } = await createSubsystem();
	win32.env.set('WINDIR', 'C:\\Windows');
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(NT, 'RtlCreateEnvironment', [0, pp])).eax, 0);
	assert.equal((await call(NT, 'RtlSetEnvironmentVariable', [pp, us('Foo'), us('bar')])).eax, 0);
	const val = mem.heapAlloc(8, true);
	const vbuf = mem.heapAlloc(64, true);
	mem.writeU16(val + 2, 64);
	mem.writeU32(val + 4, vbuf);
	assert.equal((await call(NT, 'RtlQueryEnvironmentVariable_U', [mem.readU32(pp), us('FOO'), val])).eax, 0);
	assert.equal(mem.readWString(vbuf), 'bar');
	assert.equal(mem.readU16(val), 6);
	assert.equal(
		(await call(NT, 'RtlQueryEnvironmentVariable_U', [mem.readU32(pp), us('WINDIR'), val])).eax,
		0xc000_0100
	);
	// the process environment: NULL block
	assert.equal((await call(NT, 'RtlQueryEnvironmentVariable_U', [0, us('windir'), val])).eax, 0);
	assert.equal(mem.readWString(vbuf), 'C:\\Windows');
	const dst = mem.heapAlloc(8, true);
	const dbuf = mem.heapAlloc(128, true);
	mem.writeU16(dst + 2, 128);
	mem.writeU32(dst + 4, dbuf);
	const need = mem.heapAlloc(4, true);
	assert.equal(
		(await call(NT, 'RtlExpandEnvironmentStrings_U', [mem.readU32(pp), us('%FOO%\\%NOPE%'), dst, need])).eax,
		0
	);
	assert.equal(mem.readWString(dbuf), 'bar\\%NOPE%');
	assert.equal(mem.readU32(need), ('bar\\%NOPE%'.length + 1) * 2);
	const old = mem.heapAlloc(4, true);
	assert.equal((await call(NT, 'RtlSetCurrentEnvironment', [mem.readU32(pp), old])).eax, 0);
	assert.equal(win32.env.get('FOO'), 'bar');
	assert.equal(win32.env.has('WINDIR'), false);
	assert.equal((await call(NT, 'RtlSetCurrentEnvironment', [mem.readU32(old), 0])).eax, 0);
	assert.equal(win32.env.get('WINDIR'), 'C:\\Windows');
	assert.equal((await call(NT, 'RtlDestroyEnvironment', [mem.readU32(old)])).eax, 0);
});

test('ntdll coverage: process information beyond the bridge', async () => {
	const { call, mem } = await createSubsystem();
	const buf = mem.heapAlloc(64, true);
	const ret = mem.heapAlloc(4, true);
	const basic = await call(NT, 'NtQueryInformationProcess', [0xffff_ffff, 0, buf, 24, ret]);
	assert.equal(basic.popped, 20);
	assert.equal(basic.eax, 0);
	assert.equal(mem.readU32(buf + 4), 0x3000, 'PebBaseAddress is the guest PEB');
	assert.equal((await call(NT, 'NtQueryInformationProcess', [0xffff_ffff, 31, buf, 4, ret])).eax, 0);
	assert.equal(mem.readU32(buf), 1);
	assert.equal((await call(NT, 'NtQueryInformationProcess', [0xffff_ffff, 30, buf, 4, ret])).eax, 0xc000_0353);
	assert.equal((await call(NT, 'NtQueryInformationProcess', [0xffff_ffff, 34, buf, 2, ret])).eax, 0xc000_0004);
	mem.writeU8(buf + 1, 3); // HIGH_PRIORITY_CLASS
	assert.equal((await call(NT, 'ZwSetInformationProcess', [0xffff_ffff, 18, buf, 2])).eax, 0);
	mem.writeU16(buf, 0);
	assert.equal((await call(NT, 'NtQueryInformationProcess', [0xffff_ffff, 18, buf, 2, ret])).eax, 0);
	assert.equal(mem.readU8(buf + 1), 3);
	assert.equal((await call(NT, 'NtQueryInformationProcess', [0x1234, 0, buf, 24, ret])).eax, 0xc000_0008);
});

test('ntdll coverage: files, volumes and directories over NtKernel handles', async () => {
	const { call, mem, kernel, us } = await createSubsystem();
	const om = kernel.objectManager;
	await kernel.fs.mkdir(om.windowsToPosix('C:\\d'), { recursive: true });
	await kernel.fs.writeFileBytes(om.windowsToPosix('C:\\d\\a.txt'), new Uint8Array([1, 2, 3, 4, 5]));
	await kernel.fs.writeFileBytes(om.windowsToPosix('C:\\d\\b.log'), new Uint8Array(2));
	const f = await kernel.NtCreateFile('C:\\d\\a.txt', 0x4000_0000, 1, false);
	const iosb = mem.heapAlloc(8, true);
	const info = mem.heapAlloc(256, true);
	mem.writeU64(info, 2n);
	const r = await call(NT, 'NtSetInformationFile', [f.handle, iosb, info, 8, 20]);
	assert.equal(r.popped, 20);
	assert.equal(r.eax, 0);
	assert.equal((await kernel.fs.stat(om.windowsToPosix('C:\\d\\a.txt'))).size, 2);
	// rename within the directory
	mem.zero(info, 64);
	mem.writeU32(info + 8, 'c.txt'.length * 2);
	mem.writeWString(info + 12, 'c.txt', 6);
	assert.equal((await call(NT, 'NtSetInformationFile', [f.handle, iosb, info, 64, 10])).eax, 0);
	assert.ok(await kernel.fs.exists(om.windowsToPosix('C:\\d\\c.txt')));
	assert.equal(await kernel.fs.exists(om.windowsToPosix('C:\\d\\a.txt')), false);

	assert.equal((await call(NT, 'NtQueryVolumeInformationFile', [f.handle, iosb, info, 64, 5])).eax, 0);
	assert.equal(mem.readU32(info + 8), 8);
	assert.equal(mem.readWString(info + 12, 4), 'NTFS');
	assert.equal((await call(NT, 'NtQueryVolumeInformationFile', [f.handle, iosb, info, 20, 1])).eax, 0x8000_0005);
	assert.equal(mem.readU32(info + 8), 0x2026_1210);
	assert.equal((await call(NT, 'NtQueryVolumeInformationFile', [0x777, iosb, info, 64, 5])).eax, 0xc000_0008);

	const d = await kernel.NtCreateFile('C:\\d', 0x8000_0000, 1, true);
	const list = mem.heapAlloc(1024, true);
	const q = await call(NT, 'NtQueryDirectoryFile', [d.handle, 0, 0, 0, iosb, list, 1024, 12, 0, us('*.txt'), 1]);
	assert.equal(q.popped, 44);
	assert.equal(q.eax, 0);
	assert.equal(mem.readU32(list), 0, 'one match');
	assert.equal(mem.readWString(list + 12, mem.readU32(list + 8) / 2), 'c.txt');
	assert.equal(
		(await call(NT, 'NtQueryDirectoryFile', [d.handle, 0, 0, 0, iosb, list, 1024, 12, 0, 0, 0])).eax,
		0x8000_0006
	);
	const both = await call(NT, 'NtQueryDirectoryFile', [d.handle, 0, 0, 0, iosb, list, 1024, 3, 0, us('*'), 1]);
	assert.equal(both.eax, 0);
	assert.equal(mem.readWString(list + 94, 1), '.');

	const name = mem.heapAlloc(256, true);
	const ret = mem.heapAlloc(4, true);
	assert.equal((await call(NT, 'NtQueryObject', [f.handle, 1, name, 256, ret])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(name + 4)), '\\Device\\HarddiskVolume1\\d\\c.txt');
	assert.equal((await call(NT, 'NtQueryObject', [f.handle, 2, name, 256, ret])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(name + 4)), 'File');

	mem.writeU8(info, 1);
	assert.equal((await call(NT, 'NtSetInformationFile', [f.handle, iosb, info, 1, 13])).eax, 0);
	assert.equal(await kernel.fs.exists(om.windowsToPosix('C:\\d\\c.txt')), false);
});

test('ntdll coverage: registry key queries and deletes', async () => {
	const { call, mem, kernel, us } = await createSubsystem();
	kernel.registry.setValue('HKCU\\Software\\VibeTest', 'Name', { type: 1, data: 'hello' });
	kernel.registry.createKey('HKCU\\Software\\VibeTest\\Sub');
	const k = kernel.NtOpenKey('HKCU\\Software\\VibeTest');
	const buf = mem.heapAlloc(256, true);
	const ret = mem.heapAlloc(4, true);
	assert.equal((await call(NT, 'NtQueryKey', [k.handle, 2, buf, 256, ret])).eax, 0);
	assert.equal(mem.readU32(buf + 20), 1, 'one subkey');
	assert.equal(mem.readU32(buf + 32), 1, 'one value');
	assert.equal(mem.readU32(buf + 40), 12, 'longest data: "hello" plus NUL');
	assert.equal((await call(NT, 'NtQueryKey', [k.handle, 3, buf, 256, ret])).eax, 0);
	assert.match(mem.readWString(buf + 4, mem.readU32(buf) / 2), /^\\REGISTRY\\USER\\S-1-5-21-.*\\Software\\VibeTest$/);
	assert.equal((await call(NT, 'NtQueryKey', [k.handle, 0, buf, 10, ret])).eax, 0xc000_0023);
	assert.equal(mem.readU32(ret), 16 + 'VibeTest'.length * 2);
	assert.equal((await call(NT, 'NtDeleteValueKey', [k.handle, us('Name')])).eax, 0);
	assert.equal(kernel.registry.queryValue('HKCU\\Software\\VibeTest', 'Name'), null);
	assert.equal((await call(NT, 'NtDeleteValueKey', [k.handle, us('Name')])).eax, 0xc000_0034);
	assert.equal((await call(NT, 'NtDeleteKey', [k.handle])).eax, 0);
	assert.equal(kernel.registry.hasKey('HKCU\\Software\\VibeTest'), false);
	assert.equal((await call(NT, 'RtlCheckRegistryKey', [5, mem.heapAlloc(2, true)])).eax, 0);
});

test('ntdll coverage: generic table calls the guest compare, allocate and free routines', async () => {
	const { call, mem, imports, code } = await createSubsystem();
	const cmp = code([
		0x8b, 0x44, 0x24, 0x08, 0x8b, 0x00, 0x8b, 0x4c, 0x24, 0x0c, 0x8b, 0x09, 0x39, 0xc8, 0x72, 0x0a, 0x77, 0x0d,
		0xb8, 2, 0, 0, 0, 0xc2, 0x0c, 0x00, 0x31, 0xc0, 0xc2, 0x0c, 0x00, 0xb8, 1, 0, 0, 0, 0xc2, 0x0c, 0x00,
	]);
	const alloc = code([
		0x8b,
		0x44,
		0x24,
		0x08,
		0x50,
		0x6a,
		0x40,
		0xb9,
		...le32(imports.register('kernel32.dll', 'LocalAlloc').thunkAddr),
		0xff,
		0xd1,
		0xc2,
		0x08,
		0x00,
	]);
	const free = code([
		0x8b,
		0x44,
		0x24,
		0x08,
		0x50,
		0xb9,
		...le32(imports.register('kernel32.dll', 'LocalFree').thunkAddr),
		0xff,
		0xd1,
		0xc2,
		0x08,
		0x00,
	]);
	const table = mem.heapAlloc(40, true);
	assert.equal((await call(NT, 'RtlInitializeGenericTable', [table, cmp, alloc, free, 0])).popped, 20);
	const key = mem.heapAlloc(4, true);
	const isNew = mem.heapAlloc(4, true);
	for (const v of [30, 10, 20, 10]) {
		mem.writeU32(key, v);
		const r = await call(NT, 'RtlInsertElementGenericTable', [table, key, 4, isNew]);
		assert.ok(r.eax !== 0);
		assert.equal(mem.readU32(r.eax), v);
	}
	assert.equal(mem.readU8(isNew), 0, 'the second 10 is a duplicate');
	assert.equal((await call(NT, 'RtlNumberGenericTableElements', [table])).eax, 3);
	const restart = mem.heapAlloc(4, true);
	const seen = [];
	for (;;) {
		const p = (await call(NT, 'RtlEnumerateGenericTableWithoutSplaying', [table, restart])).eax;
		if (p === 0) break;
		seen.push(mem.readU32(p));
	}
	assert.deepEqual(seen, [10, 20, 30]);
	mem.writeU32(key, 20);
	assert.equal((await call(NT, 'RtlDeleteElementGenericTable', [table, key])).eax, 1);
	assert.equal((await call(NT, 'RtlLookupElementGenericTable', [table, key])).eax, 0);
	mem.writeU32(key, 30);
	assert.equal(mem.readU32((await call(NT, 'RtlLookupElementGenericTable', [table, key])).eax), 30);
});

test('ntdll coverage: strings, paths, addresses and GUIDs', async () => {
	const { call, mem, strA, strW, us, win32 } = await createSubsystem();
	const ustr = mem.heapAlloc(8, true);
	assert.equal((await call(NT, 'RtlCreateUnicodeString', [ustr, strW('Hi')])).eax, 1);
	assert.equal(mem.readU16(ustr), 4);
	const oem = mem.heapAlloc(8, true);
	assert.equal((await call(NT, 'RtlUnicodeStringToOemString', [oem, us('\u00e9\u2500x'), 1])).eax, 0);
	assert.deepEqual([...mem.readBytes(mem.readU32(oem + 4), 3)], [0x82, 0xc4, 0x78]);
	assert.equal((await call(NT, 'RtlOemStringToUnicodeString', [ustr, oem, 1])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(ustr + 4)), '\u00e9\u2500x');
	const a1 = mem.heapAlloc(8, true);
	const a2 = mem.heapAlloc(8, true);
	for (const [p, s] of [
		[a1, 'ab'],
		[a2, 'ABC'],
	]) {
		mem.writeU16(p, s.length);
		mem.writeU16(p + 2, s.length + 1);
		mem.writeU32(p + 4, strA(s));
	}
	assert.equal((await call(NT, 'RtlPrefixString', [a1, a2, 0])).eax, 0);
	assert.equal((await call(NT, 'RtlPrefixString', [a1, a2, 1])).eax, 1);
	assert.equal((await call(NT, 'RtlIsNameLegalDOS8Dot3', [us('readme.txt'), 0, 0])).eax, 1);
	assert.equal((await call(NT, 'RtlIsNameLegalDOS8Dot3', [us('toolongname.txt'), 0, 0])).eax, 0);
	assert.equal((await call(NT, 'RtlIsNameLegalDOS8Dot3', [us('a+b.txt'), 0, 0])).eax, 0);

	win32.currentDir = 'C:\\Work';
	const ntName = mem.heapAlloc(8, true);
	const part = mem.heapAlloc(4, true);
	const rel = mem.heapAlloc(16, true);
	const r = await call(NT, 'RtlDosPathNameToNtPathName_U_WithStatus', [strW('sub\\file.txt'), ntName, part, rel]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 0);
	assert.equal(mem.readWString(mem.readU32(ntName + 4)), '\\??\\C:\\Work\\sub\\file.txt');
	assert.equal(mem.readWString(mem.readU32(part)), 'file.txt');
	await call(NT, 'RtlDosPathNameToNtPathName_U_WithStatus', [strW('\\\\srv\\share\\x'), ntName, 0, 0]);
	assert.equal(mem.readWString(mem.readU32(ntName + 4)), '\\??\\UNC\\srv\\share\\x');
	// back to DOS form in place
	const sbuf = mem.heapAlloc(40, true);
	assert.equal((await call(NT, 'RtlNtPathNameToDosPathName', [0, ntName, sbuf, 0])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(ntName + 4)), '\\\\srv\\share\\x');
	assert.equal(mem.readU32(sbuf), 2);

	const addr = mem.heapAlloc(16, true);
	mem.writeBytes(addr, new Uint8Array([0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]));
	const out = mem.heapAlloc(128, true);
	const len = mem.heapAlloc(4, true);
	mem.writeU32(len, 64);
	assert.equal((await call(NT, 'RtlIpv6AddressToStringExW', [addr, 0, 0x5000, out, len])).eax, 0);
	assert.equal(mem.readWString(out), '[2001:db8::1]:80');
	mem.writeBytes(addr, new Uint8Array([192, 168, 1, 2]));
	mem.writeU32(len, 4);
	assert.equal((await call(NT, 'RtlIpv4AddressToStringExW', [addr, 0, out, len])).eax, 0xc000_000d);
	assert.equal(mem.readU32(len), 12);
	assert.equal((await call(NT, 'RtlIpv4AddressToStringExW', [addr, 0, out, len])).eax, 0);
	assert.equal(mem.readWString(out), '192.168.1.2');

	const g = mem.heapAlloc(16, true);
	const gs = '{6B29FC40-CA47-1067-B31D-00DD010662DA}';
	assert.equal((await call(NT, 'RtlGUIDFromString', [us(gs), g])).eax, 0);
	assert.equal((await call(NT, 'RtlGUIDFromString', [us(gs.slice(1, -1)), g])).eax, 0xc000_000d);
	assert.equal((await call(NT, 'RtlStringFromGUID', [g, ustr])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(ustr + 4)), gs);
});

test('ntdll coverage: large integers, timer resolution, secure CRT', async () => {
	const { call, mem, strW } = await createSubsystem();
	const m = await call(NT, 'RtlExtendedIntegerMultiply', [0xffff_fffe, 0xffff_ffff, 3]); // -2 * 3
	assert.equal(m.popped, 12);
	assert.equal(m.eax, 0xffff_fffa);
	assert.equal(m.edx, 0xffff_ffff);
	const rem = mem.heapAlloc(4, true);
	const d = await call(NT, 'RtlExtendedLargeIntegerDivide', [100, 1, 7, rem]);
	assert.equal(BigInt(d.edx) * 2n ** 32n + BigInt(d.eax), (2n ** 32n + 100n) / 7n);
	assert.equal(mem.readU32(rem), Number((2n ** 32n + 100n) % 7n));
	assert.equal((await call(NT, 'RtlFindLeastSignificantBit', [0, 8])).eax, 35);
	const t = mem.heapAlloc(12, true);
	assert.equal((await call(NT, 'NtSetTimerResolution', [10000, 1, t + 8])).eax, 0);
	assert.equal((await call(NT, 'NtQueryTimerResolution', [t, t + 4, t + 8])).eax, 0);
	assert.deepEqual([mem.readU32(t), mem.readU32(t + 4), mem.readU32(t + 8)], [156250, 5000, 10000]);

	const buf = mem.heapAlloc(16, true);
	const c1 = await call(NT, 'wcsncpy_s', [buf, 4, strW('abcdef'), 0xffff_ffff]);
	assert.equal(c1.popped, 0);
	assert.equal(c1.eax, 80);
	assert.equal(mem.readWString(buf), 'abc');
	assert.equal((await call(NT, 'wcscat_s', [buf, 8, strW('de')])).eax, 0);
	assert.equal(mem.readWString(buf), 'abcde');
	assert.equal((await call(NT, 'wcscat_s', [buf, 6, strW('fg')])).eax, 34);
	assert.equal((await call(NT, '_itow_s', [0xffff_ff85, buf, 8, 10])).eax, 0);
	assert.equal(mem.readWString(buf), '-123');
	const { stripScanfSizes } = await import('./coverageNtdll.ts');
	assert.deepEqual(stripScanfSizes('%d %s %*s %c %[a-z]', [1, 2, 3, 4, 5, 6, 7]), [1, 2, 4, 6]);
});

test('ntdll coverage: named sections share one view', async () => {
	const { call, mem, us } = await createSubsystem();
	const oa = mem.heapAlloc(24, true);
	mem.writeU32(oa, 24);
	mem.writeU32(oa + 8, us('\\BaseNamedObjects\\VibeShared'));
	const size = mem.heapAlloc(8, true);
	mem.writeU64(size, 0x2000n);
	const ph = mem.heapAlloc(8, true);
	assert.equal((await call(NT, 'NtCreateSection', [ph, 0xf001f, oa, size, 4, 0x0800_0000, 0])).eax, 0);
	assert.equal((await call(NT, 'NtCreateSection', [ph + 4, 0xf001f, oa, size, 4, 0x0800_0000, 0])).eax, 0xc000_0035);
	assert.equal((await call(NT, 'NtOpenSection', [ph + 4, 4, oa])).eax, 0);
	const base = mem.heapAlloc(8, true);
	const view = mem.heapAlloc(8, true);
	const map = (h, i) =>
		call(NT, 'NtMapViewOfSection', [mem.readU32(h), 0xffff_ffff, base + i * 4, 0, 0, 0, view + i * 4, 1, 0, 4]);
	assert.equal((await map(ph, 0)).popped, 40);
	assert.equal((await map(ph + 4, 1)).eax, 0);
	assert.equal(mem.readU32(base), mem.readU32(base + 4));
	assert.equal(mem.readU32(view), 0x2000);
	mem.writeU32(mem.readU32(base) + 0x100, 0xabcd);
	assert.equal((await call(NT, 'NtUnmapViewOfSection', [0xffff_ffff, mem.readU32(base)])).eax, 0);
	assert.equal(mem.readU32(mem.readU32(base + 4) + 0x100), 0xabcd);
	assert.equal((await call(NT, 'NtUnmapViewOfSection', [0xffff_ffff, mem.readU32(base)])).eax, 0);
	assert.equal((await call(NT, 'NtUnmapViewOfSection', [0xffff_ffff, mem.readU32(base)])).eax, 0xc000_0019);
});
