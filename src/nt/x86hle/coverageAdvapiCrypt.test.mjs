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

// test PKI made with openssl: a 1024-bit RSA root, a leaf it signed (SHA-1), and
// PKCS #7 signed data over 'hello pkcs7' by the leaf, with and without signed attributes
const caB64 = 'MIICRjCCAa+gAwIBAgIUWvYZVBWGXumkINYukQqnUKGP7ngwDQYJKoZIhvcNAQELBQAwNTELMAkGA1UEBhMCVVMxEjAQBgNVBAoMCVZpYmUgVGVzdDESMBAGA1UEAwwJVmliZSBSb290MB4XDTI2MTIxMjAzMjEwN1oXDTM2MTIwOTAzMjEwN1owNTELMAkGA1UEBhMCVVMxEjAQBgNVBAoMCVZpYmUgVGVzdDESMBAGA1UEAwwJVmliZSBSb290MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDcHdSL2EGjJjfyqdqUh+G6Q5Q4eyc3S6yn03PrmEHI1F3aJpIXFDFo6gmTDMIjZGKDXkwKB1AsKJ7+65vwNKITeKwUe6E/0NKPuBb5JM4CKlnW+LZ+JPAFPqK6NCPIog4qKDIVdFe3gtbAGetQK7TCMhmonmCxYUFiPlhnV80TWwIDAQABo1MwUTAdBgNVHQ4EFgQUSaPwi5+bIYBuEwnqE5X8prGEOTowHwYDVR0jBBgwFoAUSaPwi5+bIYBuEwnqE5X8prGEOTowDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOBgQAtLQiKhcB/Ytf20Ci5uM9sit1slEnW4IwxcVUzvJ906GhSSXW33zr7Wos/LtiHwjDBkEa+4QCg5pTaKejnane85XXzQ01kWEqNW+DL8+ZiQu3mEYho3FseA3aA4HNuHSKGPS8wxIiC8TCmcCZWEgkx7tvE535+fpzKtTjA1N3Aew==';
const leafB64 = 'MIICejCCAeOgAwIBAgIUGA6HwTaNiNFkC7UrvSpnS6+MWQYwDQYJKoZIhvcNAQEFBQAwNTELMAkGA1UEBhMCVVMxEjAQBgNVBAoMCVZpYmUgVGVzdDESMBAGA1UEAwwJVmliZSBSb290MB4XDTI2MTIxMjAzMjEwN1oXDTM1MDIyODAzMjEwN1owKzEaMBgGA1UEAwwRbGVhZi5leGFtcGxlLCBJbmMxDTALBgNVBAoMBFZpYmUwgZ8wDQYJKoZIhvcNAQEBBQADgY0AMIGJAoGBALuGVXZ+OI5QbcKMm2okCtgwhHWOxeBq7/h61THFQntIqxMtWrimUMHfR4B36aCydzgPmUCgo/vkCyWrQ2GvwBA2ljQD8nN5Rk5Gs13cGYfw2R1bgX1X6VoZSSkxBVtVsZz0tJRG+agp0PsrnRNE6eIoki2EwFoOG3xoZu/xX6wtAgMBAAGjgZAwgY0wCQYDVR0TBAIwADAdBgNVHSUEFjAUBggrBgEFBQcDAwYIKwYBBQUHAwQwIQYDVR0RBBowGIIJdmliZS50ZXN0gQthQHZpYmUudGVzdDAdBgNVHQ4EFgQUU8v2rq4QH2XWTuIYC9KHHnzeUmkwHwYDVR0jBBgwFoAUSaPwi5+bIYBuEwnqE5X8prGEOTowDQYJKoZIhvcNAQEFBQADgYEArarB7a2VxVvtcYanKQ6mjz1LuTD3J9k/5sk7c99NZ5wiLoW0OKyZ1u4N8pSIw55k/fqrbv9JyTc7cARAaYTyFBvEkDYUS7ED8pebQyLXrfh7u5GZ5nhX7pVkkiWgbbeAd9aqlfEyXODVMFIUKduuU08pZhJFsQVJY0rukZkur9I=';
const signedB64 = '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';
const signedNoAttrB64 = 'MIIDvgYJKoZIhvcNAQcCoIIDrzCCA6sCAQExDzANBglghkgBZQMEAgEFADAaBgkqhkiG9w0BBwGgDQQLaGVsbG8gcGtjczegggJ+MIICejCCAeOgAwIBAgIUGA6HwTaNiNFkC7UrvSpnS6+MWQYwDQYJKoZIhvcNAQEFBQAwNTELMAkGA1UEBhMCVVMxEjAQBgNVBAoMCVZpYmUgVGVzdDESMBAGA1UEAwwJVmliZSBSb290MB4XDTI2MTIxMjAzMjEwN1oXDTM1MDIyODAzMjEwN1owKzEaMBgGA1UEAwwRbGVhZi5leGFtcGxlLCBJbmMxDTALBgNVBAoMBFZpYmUwgZ8wDQYJKoZIhvcNAQEBBQADgY0AMIGJAoGBALuGVXZ+OI5QbcKMm2okCtgwhHWOxeBq7/h61THFQntIqxMtWrimUMHfR4B36aCydzgPmUCgo/vkCyWrQ2GvwBA2ljQD8nN5Rk5Gs13cGYfw2R1bgX1X6VoZSSkxBVtVsZz0tJRG+agp0PsrnRNE6eIoki2EwFoOG3xoZu/xX6wtAgMBAAGjgZAwgY0wCQYDVR0TBAIwADAdBgNVHSUEFjAUBggrBgEFBQcDAwYIKwYBBQUHAwQwIQYDVR0RBBowGIIJdmliZS50ZXN0gQthQHZpYmUudGVzdDAdBgNVHQ4EFgQUU8v2rq4QH2XWTuIYC9KHHnzeUmkwHwYDVR0jBBgwFoAUSaPwi5+bIYBuEwnqE5X8prGEOTowDQYJKoZIhvcNAQEFBQADgYEArarB7a2VxVvtcYanKQ6mjz1LuTD3J9k/5sk7c99NZ5wiLoW0OKyZ1u4N8pSIw55k/fqrbv9JyTc7cARAaYTyFBvEkDYUS7ED8pebQyLXrfh7u5GZ5nhX7pVkkiWgbbeAd9aqlfEyXODVMFIUKduuU08pZhJFsQVJY0rukZkur9IxgfYwgfMCAQEwTTA1MQswCQYDVQQGEwJVUzESMBAGA1UECgwJVmliZSBUZXN0MRIwEAYDVQQDDAlWaWJlIFJvb3QCFBgOh8E2jYjRZAu1K70qZ0uvjFkGMA0GCWCGSAFlAwQCAQUAMA0GCSqGSIb3DQEBAQUABIGAbmxbLIdoQPKN3cD/SelrDc4SDuyxmW6Twif6I26h27Vv3azZV72QRjK3dBEAkdBwo11wS3O0gHUBihrwK/zyS69Rd9nLzwEjWVHIzL9rBeUbLRQKvDkOErMss6BGZHW3vbiymPkBKZ7vM2fnMfalX1S044qK67MQbdTfu9rjkuc=';
const sigB64 = 'ABKpniuZK1DqykJUuvKoug6TPkORyWvxixKzy917+2/DYuJeX9jXjC3rFSPPvTaCFfzD+fE4JqC0vZWXCl66c+75KAUgw7i4uClTlbnr9gNRVT9GF41X/UneMd6V8DBFYVsdCjvXmmDFFPy72O1Iq4dAMOHLKMi85LLBPdgvKPQ=';
const b64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));
const ADV = 'advapi32.dll';
const C32 = 'crypt32.dll';

function bytes(mem, data) {
	const p = mem.heapAlloc(data.length + 4, true);
	mem.writeBytes(p, data);
	return p;
}

test('advapi32 ext: CreateService, QueryServiceConfig, ChangeServiceConfig, DeleteService', async () => {
	const t = await createSubsystem();
	const { call, mem, strW, kernel } = t;
	const scm = (await call(ADV, 'OpenSCManagerW', [0, 0, 0xf003f])).eax;
	assert.ok(scm !== 0);
	const deps = mem.heapAlloc(64, true);
	mem.writeWString(deps, 'RpcSs', 6);
	const r = await call(ADV, 'CreateServiceW', [
		scm, strW('VibeSvc'), strW('Vibe Service'), 0xf01ff, 0x10, 3, 1, strW('C:\\vibe\\svc.exe'), 0, 0, deps, 0, 0,
	]);
	assert.equal(r.popped, 52);
	const svc = r.eax;
	assert.ok(svc !== 0);
	assert.equal((await call(ADV, 'CreateServiceW', [scm, strW('VibeSvc'), 0, 0xf01ff, 0x10, 3, 1, strW('x'), 0, 0, 0, 0, 0])).eax, 0);
	const need = mem.heapAlloc(4, true);
	const q = await call(ADV, 'QueryServiceConfigW', [svc, 0, 0, need]);
	assert.equal(q.popped, 16);
	assert.equal(q.eax, 0);
	const n = mem.readU32(need);
	const buf = mem.heapAlloc(n, true);
	assert.equal((await call(ADV, 'QueryServiceConfigW', [svc, buf, n, need])).eax, 1);
	assert.deepEqual([mem.readU32(buf), mem.readU32(buf + 4), mem.readU32(buf + 8)], [0x10, 3, 1]);
	assert.equal(mem.readWString(mem.readU32(buf + 12)), 'C:\\vibe\\svc.exe');
	assert.equal(mem.readWString(mem.readU32(buf + 20)), 'RpcSs');
	assert.equal(mem.readWString(mem.readU32(buf + 24)), 'LocalSystem');
	assert.equal(mem.readWString(mem.readU32(buf + 28)), 'Vibe Service');
	const c = await call(ADV, 'ChangeServiceConfigW', [svc, 0xffffffff, 4, 0xffffffff, 0, 0, 0, 0, 0, 0, strW('Renamed')]);
	assert.equal(c.popped, 44);
	assert.equal(c.eax, 1);
	await call(ADV, 'QueryServiceConfigW', [svc, buf, n + 64, need]);
	assert.equal(mem.readU32(buf + 4), 4);
	assert.equal(mem.readWString(mem.readU32(buf + 28)), 'Renamed');
	const key = 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\VibeSvc';
	assert.equal(kernel.registry.queryValue(key, 'Start').data, 4);
	assert.equal(kernel.registry.queryString(key, 'DisplayName'), 'Renamed');
	assert.equal((await call(ADV, 'ChangeServiceConfigW', [svc, 0xffffffff, 0, 0xffffffff, 0, 0, 0, 0, 0, 0, 0])).eax, 0, 'boot start is for drivers');
	// the A form packs ANSI strings
	const qa = mem.heapAlloc(512, true);
	assert.equal((await call(ADV, 'QueryServiceConfigA', [svc, qa, 512, need])).eax, 1);
	assert.equal(mem.readCString(mem.readU32(qa + 12)), 'C:\\vibe\\svc.exe');
	assert.equal((await call(ADV, 'DeleteService', [svc])).eax, 1);
	assert.equal((await call(ADV, 'DeleteService', [svc])).eax, 0);
	assert.equal((await call(ADV, 'ChangeServiceConfigW', [svc, 0xffffffff, 3, 0xffffffff, 0, 0, 0, 0, 0, 0, 0])).eax, 0);
	await call(ADV, 'CloseServiceHandle', [svc]);
	assert.equal((await call(ADV, 'OpenServiceW', [scm, strW('VibeSvc'), 0xf01ff])).eax, 0);
});

test('advapi32 ext: MakeAbsoluteSD, LsaLookupSids, RegRenameKey', async () => {
	const t = await createSubsystem();
	const { call, mem, strW, kernel } = t;
	// self-relative: owner S-1-5-32-544, DACL with no ACEs
	const sr = mem.heapAlloc(64, true);
	mem.writeU8(sr, 1);
	mem.writeU16(sr + 2, 0x8004);
	mem.writeU32(sr + 4, 20);
	mem.writeU32(sr + 16, 36);
	mem.writeBytes(sr + 20, new Uint8Array([1, 2, 0, 0, 0, 0, 0, 5, 32, 0, 0, 0, 0x20, 2, 0, 0]));
	mem.writeBytes(sr + 36, new Uint8Array([2, 0, 8, 0, 0, 0, 0, 0]));
	const sizes = mem.heapAlloc(20, true);
	const r = await call(ADV, 'MakeAbsoluteSD', [sr, 0, sizes, 0, sizes + 4, 0, sizes + 8, 0, sizes + 12, 0, sizes + 16]);
	assert.equal(r.popped, 44);
	assert.equal(r.eax, 0);
	assert.deepEqual([0, 4, 8, 12, 16].map((o) => mem.readU32(sizes + o)), [20, 8, 0, 16, 0]);
	const abs = mem.heapAlloc(20, true);
	const dacl = mem.heapAlloc(8, true);
	const owner = mem.heapAlloc(16, true);
	assert.equal((await call(ADV, 'MakeAbsoluteSD', [sr, abs, sizes, dacl, sizes + 4, 0, sizes + 8, owner, sizes + 12, 0, sizes + 16])).eax, 1);
	assert.equal(mem.readU16(abs + 2), 0x0004);
	assert.equal(mem.readU32(abs + 4), owner);
	assert.equal(mem.readU32(abs + 16), dacl);
	assert.equal(mem.readU32(owner + 12), 544);

	const sid = (auth, subs) => bytes(mem, new Uint8Array([1, subs.length, 0, 0, 0, 0, 0, auth, ...subs.flatMap((s) => [s & 255, (s >> 8) & 255, (s >> 16) & 255, s >>> 24])]));
	const sids = mem.heapAlloc(16, true);
	[sid(5, [18]), sid(5, [32, 544]), sid(1, [0]), sid(5, [21, 1, 2, 3, 999])].forEach((p, i) => mem.writeU32(sids + i * 4, p));
	const pol = mem.heapAlloc(4, true);
	await call(ADV, 'LsaOpenPolicy', [0, mem.heapAlloc(24, true), 0x800, pol]);
	const pd = mem.heapAlloc(4, true);
	const pn = mem.heapAlloc(4, true);
	const l = await call(ADV, 'LsaLookupSids', [mem.readU32(pol), 4, sids, pd, pn]);
	assert.equal(l.popped, 20);
	assert.equal(l.eax, 0x107, 'STATUS_SOME_NOT_MAPPED');
	const names = mem.readU32(pn);
	const nameAt = (i) => mem.readWString(mem.readU32(names + i * 16 + 8), mem.readU16(names + i * 16 + 4) / 2);
	assert.deepEqual([0, 1, 2, 3].map(nameAt), ['SYSTEM', 'Administrators', 'Everyone', 'S-1-5-21-1-2-3-999']);
	assert.deepEqual([0, 1, 2, 3].map((i) => mem.readU32(names + i * 16)), [5, 4, 5, 8]);
	const doms = mem.readU32(pd);
	const di = mem.readU32(names + 1 * 16 + 12);
	const dent = mem.readU32(doms + 4) + di * 12;
	assert.equal(mem.readWString(mem.readU32(dent + 4), mem.readU16(dent) / 2), 'BUILTIN');
	assert.equal(mem.readU32(names + 3 * 16 + 12), 0xffffffff);
	assert.equal((await call(ADV, 'LsaFreeMemory', [names])).eax, 0);

	kernel.registry.setValue('HKCU\\Software\\VibeOld\\Sub', 'v', { type: 4, data: 7 });
	const hk = mem.heapAlloc(4, true);
	assert.equal((await call(ADV, 'RegOpenKeyExW', [0x8000_0001, strW('Software'), 0, 0xf003f, hk])).eax, 0);
	const rr = await call(ADV, 'RegRenameKey', [mem.readU32(hk), strW('VibeOld'), strW('VibeNew')]);
	assert.equal(rr.popped, 12);
	assert.equal(rr.eax, 0);
	assert.equal(kernel.registry.hasKey('HKCU\\Software\\VibeOld'), false);
	assert.equal(kernel.registry.queryValue('HKCU\\Software\\VibeNew\\Sub', 'v').data, 7);
	assert.equal((await call(ADV, 'RegRenameKey', [mem.readU32(hk), strW('VibeOld'), strW('X')])).eax, 2);
	kernel.registry.createKey('HKCU\\Software\\Taken');
	assert.equal((await call(ADV, 'RegRenameKey', [mem.readU32(hk), strW('VibeNew'), strW('Taken')])).eax, 183);
	assert.equal((await call(ADV, 'RegRenameKey', [mem.readU32(hk), strW('VibeNew'), strW('a\\b')])).eax, 87);
});

test('crypt32 ext: names, decoding and certificate checks', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const leafDer = b64(leafB64);
	assert.ok((await call(C32, 'CertCreateCertificateContext', [1, bytes(mem, leafDer), leafDer.length])).eax !== 0);
	const issuerBlob = mem.heapAlloc(8, true);
	// the message's copies of the certificates come with CERT_INFO filled
	const signed = b64(signedB64);
	const store = (await call(C32, 'CryptGetMessageCertificates', [0x10001, 0, 0, bytes(mem, signed), signed.length])).eax;
	assert.ok(store !== 0);
	const first = (await call(C32, 'CertEnumCertificatesInStore', [store, 0])).eax;
	const fi = mem.readU32(first + 12);
	assert.ok(mem.readU32(fi + 24) > 0, 'CERT_INFO.Issuer filled');
	mem.writeU32(issuerBlob, mem.readU32(fi + 48));
	mem.writeU32(issuerBlob + 4, mem.readU32(fi + 52));
	const out = mem.heapAlloc(256, true);
	const n1 = await call(C32, 'CertNameToStrA', [1, issuerBlob, 3, out, 256]);
	assert.equal(n1.popped, 20);
	const x500 = mem.readCString(out);
	assert.ok(x500 === 'CN="leaf.example, Inc", O=Vibe' || x500 === 'C=US, O=Vibe Test, CN=Vibe Root', x500);
	await call(C32, 'CertNameToStrA', [1, issuerBlob, 1, out, 256]);
	const simple = mem.readCString(out);
	assert.ok(!simple.includes('='));
	assert.equal((await call(C32, 'CertNameToStrA', [1, issuerBlob, 2, 0, 0])).eax, 0 + (await call(C32, 'CertNameToStrA', [1, issuerBlob, 2, out, 256])).eax);
	assert.ok(mem.readCString(out).includes('2.5.4.'));

	// find the leaf among the message certificates, then its issuer
	let leafCtx = 0;
	let caCtx = 0;
	for (let p = 0; ; ) {
		p = (await call(C32, 'CertEnumCertificatesInStore', [store, p])).eax;
		if (!p) break;
		const len = mem.readU32(p + 8);
		await call(C32, 'CertDuplicateCertificateContext', [p]);
		if (len === leafDer.length) leafCtx = p;
		else caCtx = p;
	}
	assert.ok(leafCtx && caCtx);
	const flags = mem.heapAlloc(4, true);
	mem.writeU32(flags, 1 | 2);
	const iss = await call(C32, 'CertGetIssuerCertificateFromStore', [store, leafCtx, 0, flags]);
	assert.equal(iss.popped, 16);
	assert.equal(iss.eax, caCtx);
	assert.equal(mem.readU32(flags), 0, 'signature and time checks pass');
	mem.writeU32(flags, 1);
	assert.equal((await call(C32, 'CertGetIssuerCertificateFromStore', [store, caCtx, 0, flags])).eax, 0, 'self-signed');
	mem.writeU32(flags, 1 | 4);
	assert.equal((await call(C32, 'CertVerifySubjectCertificateContext', [leafCtx, caCtx, flags])).eax, 1);
	assert.equal(mem.readU32(flags), 4 | 0x10000, 'revocation unchecked, no CRL');
	mem.writeU32(flags, 1);
	await call(C32, 'CertVerifySubjectCertificateContext', [caCtx, leafCtx, flags]);
	assert.equal(mem.readU32(flags), 1, 'the leaf did not sign the root');

	// CryptDecodeObject on the leaf's extensions and key
	const li = mem.readU32(leafCtx + 12);
	const nExt = mem.readU32(li + 104);
	const ext = mem.readU32(li + 108);
	const decoded = {};
	for (let i = 0; i < nExt; i++) {
		const e = ext + i * 20;
		const oid = mem.readU32(e);
		if (!['2.5.29.37', '2.5.29.19', '2.5.29.17', '2.5.29.14'].includes(mem.readCString(oid))) continue;
		const need = mem.heapAlloc(4, true);
		assert.equal((await call(C32, 'CryptDecodeObject', [1, oid, mem.readU32(e + 12), mem.readU32(e + 8), 0, 0, need])).eax, 1);
		const n = mem.readU32(need);
		const pv = mem.heapAlloc(n, true);
		mem.writeU32(need, n - 1);
		assert.equal((await call(C32, 'CryptDecodeObject', [1, oid, mem.readU32(e + 12), mem.readU32(e + 8), 0, pv, need])).eax, 0);
		mem.writeU32(need, n);
		const r = await call(C32, 'CryptDecodeObject', [1, oid, mem.readU32(e + 12), mem.readU32(e + 8), 0, pv, need]);
		assert.equal(r.popped, 28);
		assert.equal(r.eax, 1);
		decoded[mem.readCString(oid)] = pv;
	}
	const eku = decoded['2.5.29.37'];
	assert.equal(mem.readU32(eku), 2);
	assert.equal(mem.readCString(mem.readU32(mem.readU32(eku + 4))), '1.3.6.1.5.5.7.3.3');
	const bc = decoded['2.5.29.19'];
	assert.deepEqual([mem.readU32(bc), mem.readU32(bc + 4)], [0, 0]);
	const alt = decoded['2.5.29.17'];
	assert.equal(mem.readU32(alt), 2);
	const entries = mem.readU32(alt + 4);
	assert.equal(mem.readU32(entries), 3); // CERT_ALT_NAME_DNS_NAME
	assert.equal(mem.readWString(mem.readU32(entries + 4)), 'vibe.test');
	assert.equal(mem.readWString(mem.readU32(entries + 16)), 'a@vibe.test');
	// the subject name through X509_NAME
	const need = mem.heapAlloc(4, true);
	mem.writeU32(need, 1024);
	const nameInfo = mem.heapAlloc(1024, true);
	assert.equal((await call(C32, 'CryptDecodeObject', [1, 7, mem.readU32(li + 52), mem.readU32(li + 48), 0, nameInfo, need])).eax, 1);
	assert.equal(mem.readU32(nameInfo), 2);
	const rdn0 = mem.readU32(mem.readU32(nameInfo + 4) + 4);
	assert.equal(mem.readCString(mem.readU32(rdn0)), '2.5.4.3');
	assert.equal(mem.readCString(mem.readU32(rdn0 + 12), mem.readU32(rdn0 + 8)), 'leaf.example, Inc');
	// the RSA key as a PUBLICKEYBLOB
	const keyBlob = mem.heapAlloc(256, true);
	mem.writeU32(need, 256);
	assert.equal((await call(C32, 'CryptDecodeObject', [1, 19, mem.readU32(li + 72), mem.readU32(li + 68), 0, keyBlob, need])).eax, 1);
	assert.equal(mem.readU32(keyBlob + 8), 0x31415352);
	assert.equal(mem.readU32(keyBlob + 12), 1024);
	assert.equal(mem.readU32(keyBlob + 16), 65537);
	// X509_INTEGER and an unknown structure
	const int = bytes(mem, new Uint8Array([2, 2, 0xff, 0x7f]));
	mem.writeU32(need, 4);
	const iv = mem.heapAlloc(4, true);
	assert.equal((await call(C32, 'CryptDecodeObject', [1, 27, int, 4, 0, iv, need])).eax, 1);
	assert.equal(mem.readI32(iv), -129);
	assert.equal((await call(C32, 'CryptDecodeObject', [1, 999, int, 4, 0, iv, need])).eax, 0);
	assert.equal((await call(C32, 'CryptDecodeObject', [1, 27, int, 3, 0, iv, need])).eax, 0);

	// the subject certificate by issuer and serial number
	const msgH = (await call(C32, 'CryptMsgOpenToDecode', [0x10001, 0, 0, 0, 0, 0])).eax;
	assert.equal((await call(C32, 'CryptMsgUpdate', [msgH, bytes(mem, signed), signed.length, 1])).eax, 1);
	mem.writeU32(need, 0);
	await call(C32, 'CryptMsgGetParam', [msgH, 7, 0, 0, need]);
	const certInfo = mem.heapAlloc(mem.readU32(need), true);
	assert.equal((await call(C32, 'CryptMsgGetParam', [msgH, 7, 0, certInfo, need])).eax, 1);
	assert.equal((await call(C32, 'CertGetSubjectCertificateFromStore', [store, 0x10001, certInfo])).eax, leafCtx);

	// CTL hash properties come from the encoding
	const ctl = mem.heapAlloc(32, true);
	mem.writeU32(ctl + 4, bytes(mem, new Uint8Array([0x30, 0])));
	mem.writeU32(ctl + 8, 2);
	const hv = mem.heapAlloc(20, true);
	mem.writeU32(need, 20);
	assert.equal((await call(C32, 'CertGetCTLContextProperty', [ctl, 3, hv, need])).eax, 1);
	assert.equal(mem.readU32(need), 20);
	assert.equal((await call(C32, 'CertGetCTLContextProperty', [ctl, 2, hv, need])).eax, 0);
	assert.equal((await call(C32, 'CertFreeCTLContext', [ctl])).eax, 1);
});

test('crypt32 ext: PKCS #7 messages and signature checks', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const para = mem.heapAlloc(20, true);
	mem.writeU32(para, 20);
	mem.writeU32(para + 4, 0x10001);
	for (const [name, blob] of [
		['signed attributes', b64(signedB64)],
		['no attributes', b64(signedNoAttrB64)],
	]) {
		const p = bytes(mem, blob);
		const cb = mem.heapAlloc(4, true);
		const ppCert = mem.heapAlloc(4, true);
		const r = await call(C32, 'CryptVerifyMessageSignature', [para, 0, p, blob.length, 0, cb, ppCert]);
		assert.equal(r.popped, 28);
		assert.equal(r.eax, 1, name);
		assert.equal(mem.readU32(cb), 11);
		const out = mem.heapAlloc(16, true);
		assert.equal((await call(C32, 'CryptVerifyMessageSignature', [para, 0, p, blob.length, out, cb, ppCert])).eax, 1);
		assert.equal(mem.readCString(out, 11), 'hello pkcs7');
		assert.ok(mem.readU32(ppCert) !== 0);
		assert.equal((await call(C32, 'CryptVerifyMessageSignature', [para, 1, p, blob.length, 0, cb, ppCert])).eax, 0, 'one signer');
		// a changed content byte breaks the digest
		const bad = Uint8Array.from(blob);
		const at = Buffer.from(bad).indexOf('hello pkcs7');
		bad[at] ^= 1;
		assert.equal((await call(C32, 'CryptVerifyMessageSignature', [para, 0, bytes(mem, bad), bad.length, 0, cb, ppCert])).eax, 0, name);
		assert.equal(mem.readU32(ppCert), 0);
	}
	const blob = b64(signedB64);
	const h = (await call(C32, 'CryptMsgOpenToDecode', [0x10001, 0, 0, 0, 0, 0])).eax;
	const p = bytes(mem, blob);
	await call(C32, 'CryptMsgUpdate', [h, p, 100, 0]);
	const need = mem.heapAlloc(4, true);
	assert.equal((await call(C32, 'CryptMsgGetParam', [h, 1, 0, 0, need])).eax, 0, 'not final yet');
	await call(C32, 'CryptMsgUpdate', [h, p + 100, blob.length - 100, 1]);
	const v = mem.heapAlloc(64, true);
	mem.writeU32(need, 4);
	const g = await call(C32, 'CryptMsgGetParam', [h, 1, 0, v, need]);
	assert.equal(g.popped, 20);
	assert.equal(mem.readU32(v), 2);
	await call(C32, 'CryptMsgGetParam', [h, 11, 0, v, need]);
	assert.equal(mem.readU32(v), 2);
	await call(C32, 'CryptMsgGetParam', [h, 5, 0, v, need]);
	assert.equal(mem.readU32(v), 1);
	mem.writeU32(need, 64);
	await call(C32, 'CryptMsgGetParam', [h, 2, 0, v, need]);
	assert.equal(mem.readCString(v, mem.readU32(need)), 'hello pkcs7');
	mem.writeU32(need, 0);
	await call(C32, 'CryptMsgGetParam', [h, 6, 0, 0, need]);
	const si = mem.heapAlloc(mem.readU32(need), true);
	assert.equal((await call(C32, 'CryptMsgGetParam', [h, 6, 0, si, need])).eax, 1);
	assert.equal(mem.readCString(mem.readU32(si + 20)), '1.3.14.3.2.26');
	assert.ok(mem.readU32(si + 52) >= 3, 'signed attributes');
	assert.equal((await call(C32, 'CryptMsgGetParam', [h, 12, 5, 0, need])).eax, 0);
	assert.equal((await call(C32, 'CryptMsgClose', [h])).eax, 1);
});

test('crypt32 + advapi32 ext: CryptImportPublicKeyInfo and CryptVerifySignature', async () => {
	const t = await createSubsystem();
	const { call, mem } = t;
	const leafDer = b64(leafB64);
	const signed = b64(signedB64);
	const store = (await call(C32, 'CryptGetMessageCertificates', [0x10001, 0, 0, bytes(mem, signed), signed.length])).eax;
	let leaf = 0;
	for (let p = 0; ; ) {
		p = (await call(C32, 'CertEnumCertificatesInStore', [store, p])).eax;
		if (!p) break;
		if (mem.readU32(p + 8) === leafDer.length) {
			await call(C32, 'CertDuplicateCertificateContext', [p]);
			leaf = p;
		}
	}
	const prov = mem.heapAlloc(4, true);
	assert.equal((await call(ADV, 'CryptAcquireContextW', [prov, 0, 0, 1, 0xf0000000])).eax, 1);
	const hKey = mem.heapAlloc(4, true);
	const r = await call(C32, 'CryptImportPublicKeyInfo', [mem.readU32(prov), 1, mem.readU32(leaf + 12) + 56, hKey]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 1);
	const hHash = mem.heapAlloc(4, true);
	assert.equal((await call(ADV, 'CryptCreateHash', [mem.readU32(prov), 0x8004, 0, 0, hHash])).eax, 1);
	const msg = new TextEncoder().encode('hello pkcs7');
	await call(ADV, 'CryptHashData', [mem.readU32(hHash), bytes(mem, msg), msg.length, 0]);
	const sig = b64(sigB64).reverse(); // CryptoAPI keeps signatures little-endian
	const v = await call(ADV, 'CryptVerifySignatureW', [mem.readU32(hHash), bytes(mem, sig), sig.length, mem.readU32(hKey), 0, 0]);
	assert.equal(v.popped, 24);
	assert.equal(v.eax, 1);
	sig[3] ^= 0x40;
	assert.equal((await call(ADV, 'CryptVerifySignatureW', [mem.readU32(hHash), bytes(mem, sig), sig.length, mem.readU32(hKey), 0, 0])).eax, 0);
});
