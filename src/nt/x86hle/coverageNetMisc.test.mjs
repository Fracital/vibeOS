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

const MPR = 'mpr.dll';
const NET = 'netapi32.dll';
const IPH = 'iphlpapi.dll';
const SEC = 'secur32.dll';

test('mpr coverage: connections, last error, disconnect dialog', async () => {
	const { call, mem, strW, strA } = await createSubsystem();
	const nr = mem.heapAlloc(32, true);
	mem.writeU32(nr + 4, 1);
	mem.writeU32(nr + 16, strW('Q:'));
	mem.writeU32(nr + 20, strW('\\\\server\\share'));
	let r = await call(MPR, 'WNetAddConnection2W', [nr, 0, 0, 0]);
	assert.equal(r.popped, 16);
	assert.equal(r.eax, 53);
	mem.writeU32(nr + 20, strW('server'));
	assert.equal((await call(MPR, 'WNetAddConnection2W', [nr, 0, 0, 0])).eax, 67);
	mem.writeU32(nr + 20, strW('\\\\server\\share'));
	mem.writeU32(nr + 16, strW('C:'));
	assert.equal((await call(MPR, 'WNetUseConnectionW', [0, nr, 0, 0, 0, 0, 0, 0])).eax, 85);
	mem.writeU32(nr + 16, strW('LPT1'));
	assert.equal((await call(MPR, 'WNetAddConnection2W', [nr, 0, 0, 0])).eax, 1200);
	assert.equal((await call(MPR, 'WNetAddConnection2W', [0, 0, 0, 0])).eax, 487);
	assert.equal((await call(MPR, 'WNetAddConnectionA', [strA('\\\\a\\b'), 0, 0])).eax, 53);
	const err = mem.heapAlloc(4, true);
	const buf = mem.heapAlloc(128, true);
	const name = mem.heapAlloc(64, true);
	mem.writeU32(err, 99);
	assert.equal((await call(MPR, 'WNetGetLastErrorW', [err, buf, 64, name, 32])).eax, 0);
	assert.equal(mem.readU32(err), 0);
	assert.equal(mem.readWString(buf), '');
	await call(MPR, 'WNetSetLastErrorW', [1234, strW('provider text'), strW('Vibe Network')]);
	assert.equal((await call(MPR, 'WNetGetLastErrorW', [err, buf, 64, name, 32])).eax, 0);
	assert.equal(mem.readU32(err), 1234);
	assert.equal(mem.readWString(buf), 'provider text');
	assert.equal(mem.readWString(name), 'Vibe Network');
	assert.equal((await call(MPR, 'WNetGetLastErrorW', [0, buf, 64, name, 32])).eax, 487);
	assert.equal((await call(MPR, 'WNetDisconnectDialog', [0, 2])).eax, 87);
});

test('netapi32 coverage: share information and NetBIOS adapter status', async () => {
	const { call, mem, strW } = await createSubsystem();
	const out = mem.heapAlloc(4, true);
	assert.equal((await call(NET, 'NetShareGetInfo', [0, strW('c$'), 2, out])).eax, 0);
	const si = mem.readU32(out);
	assert.equal(mem.readWString(mem.readU32(si)), 'C$');
	assert.equal(mem.readU32(si + 4), 0x8000_0000);
	assert.equal(mem.readWString(mem.readU32(si + 8)), 'Default share');
	assert.equal(mem.readWString(mem.readU32(si + 24)), 'C:\\');
	assert.equal((await call(NET, 'NetApiBufferFree', [si])).eax, 0);
	assert.equal((await call(NET, 'NetShareGetInfo', [0, strW('nope'), 1, out])).eax, 2310);
	assert.equal((await call(NET, 'NetShareGetInfo', [0, strW('IPC$'), 7, out])).eax, 124);
	assert.equal((await call(NET, 'NetShareGetInfo', [strW('\\\\farhost'), strW('IPC$'), 1, out])).eax, 53);
	const info = mem.heapAlloc(4, true);
	mem.writeU32(info, strW('System drive'));
	const r = await call(NET, 'NetShareSetInfo', [0, strW('C$'), 1004, info, 0]);
	assert.equal(r.eax, 0);
	assert.equal(r.popped, 20);
	await call(NET, 'NetShareGetInfo', [0, strW('C$'), 1, out]);
	assert.equal(mem.readWString(mem.readU32(mem.readU32(out) + 8)), 'System drive');
	// NetBIOS: LANA enum, reset, adapter status with the GetAdaptersInfo MAC
	const ncb = mem.heapAlloc(64, true);
	const lb = mem.heapAlloc(260, true);
	mem.writeU8(ncb, 0x37);
	mem.writeU32(ncb + 4, lb);
	mem.writeU16(ncb + 8, 260);
	assert.equal((await call(NET, 'Netbios', [ncb])).eax, 0);
	assert.equal(mem.readU8(lb), 1);
	mem.zero(ncb, 64);
	mem.writeU8(ncb, 0x33);
	assert.equal((await call(NET, 'Netbios', [ncb])).eax, 0x34);
	mem.writeU8(ncb, 0x32);
	assert.equal((await call(NET, 'Netbios', [ncb])).eax, 0);
	mem.zero(ncb, 64);
	mem.writeU8(ncb, 0x33);
	mem.writeU8(ncb + 10, 0x2a);
	for (let i = 1; i < 16; i++) mem.writeU8(ncb + 10 + i, 0x20);
	mem.writeU32(ncb + 4, lb);
	mem.writeU16(ncb + 8, 260);
	assert.equal((await call(NET, 'Netbios', [ncb])).eax, 0);
	const ai = mem.heapAlloc(640, true);
	const len = mem.heapAlloc(4, true);
	mem.writeU32(len, 640);
	await call(IPH, 'GetAdaptersInfo', [ai, len]);
	assert.deepEqual([...mem.readBytes(lb, 6)], [...mem.readBytes(ai + 0x194, 6)]);
	assert.equal(mem.readU16(lb + 58), 1);
	mem.writeU8(ncb, 0x10);
	assert.equal((await call(NET, 'Netbios', [ncb])).eax, 0x14);
});

test('iphlpapi coverage: GetIfEntry2 for the adapter and the loopback', async () => {
	const { call, mem } = await createSubsystem();
	const row = mem.heapAlloc(1352, true);
	mem.writeU32(row + 8, 1);
	const r = await call(IPH, 'GetIfEntry2', [row]);
	assert.equal(r.eax, 0);
	assert.equal(r.popped, 4);
	assert.equal(mem.readU32(row + 1128), 6);
	assert.equal(mem.readU32(row + 1124), 1500);
	assert.equal(mem.readU32(row + 1056), 6);
	assert.equal(mem.readU32(row + 1156), 1);
	assert.ok(mem.readWString(row + 542).length > 0);
	const luid = mem.readU64(row);
	mem.zero(row, 1352);
	mem.writeU64(row, luid);
	assert.equal((await call(IPH, 'GetIfEntry2', [row])).eax, 0);
	assert.equal(mem.readU32(row + 8), 1);
	mem.zero(row, 1352);
	mem.writeU64(row, 24n << 48n);
	assert.equal((await call(IPH, 'GetIfEntry2', [row])).eax, 0);
	assert.equal(mem.readU32(row + 1128), 24);
	assert.equal(mem.readWString(row + 542), 'Software Loopback Interface 1');
	mem.zero(row, 1352);
	mem.writeU32(row + 8, 77);
	assert.equal((await call(IPH, 'GetIfEntry2', [row])).eax, 2);
	assert.equal((await call(IPH, 'GetIfEntry2', [0])).eax, 87);
	const pt = mem.heapAlloc(4, true);
	assert.equal((await call(IPH, 'GetIfTable2', [pt])).eax, 0);
	assert.equal(mem.readU32(mem.readU32(pt)), 2);
	assert.equal((await call(IPH, 'FreeMibTable', [mem.readU32(pt)])).eax, 0);
});

test('secur32 coverage: AcceptSecurityContext, attributes, sealing', async () => {
	const { call, mem, strA } = await createSubsystem();
	const cred = mem.heapAlloc(8, true);
	assert.equal((await call(SEC, 'AcquireCredentialsHandleA', [0, strA('NTLM'), 3, 0, 0, 0, 0, cred, 0])).eax, 0);
	const client = mem.heapAlloc(8, true);
	await call(SEC, 'InitializeSecurityContextA', [cred, 0, strA('host'), 0x10, 0, 0, 0, 0, client, 0, 0, 0]);
	const server = mem.heapAlloc(8, true);
	const attr = mem.heapAlloc(4, true);
	const r = await call(SEC, 'AcceptSecurityContext', [cred, 0, 0, 0x10 | 0x8, 0, server, 0, attr, 0]);
	assert.equal(r.eax, 0);
	assert.equal(r.popped, 36);
	assert.ok(mem.readU32(server) !== 0);
	assert.equal(mem.readU32(attr), 0x18);
	assert.equal((await call(SEC, 'AcceptSecurityContext', [0, 0, 0, 0, 0, server, 0, 0, 0])).eax, 0x8009_0301);
	const sizes = mem.heapAlloc(16, true);
	assert.equal((await call(SEC, 'QueryContextAttributesA', [server, 0, sizes])).eax, 0);
	assert.equal(mem.readU32(sizes), 2888);
	assert.equal(mem.readU32(sizes + 12), 16);
	const names = mem.heapAlloc(4, true);
	assert.equal((await call(SEC, 'QueryContextAttributesA', [server, 1, names])).eax, 0);
	assert.match(mem.readCString(mem.readU32(names)), /\\/);
	assert.equal((await call(SEC, 'QueryContextAttributesA', [server, 4, sizes])).eax, 0x8009_0302);
	assert.equal((await call(SEC, 'QueryContextAttributesA', [0, 0, sizes])).eax, 0x8009_0301);
	// seal on the client, unseal on the server
	const data = strA('secret payload');
	const tok = mem.heapAlloc(16, true);
	const bufs = mem.heapAlloc(24, true);
	mem.writeU32(bufs, 16);
	mem.writeU32(bufs + 4, 2);
	mem.writeU32(bufs + 8, tok);
	mem.writeU32(bufs + 12, 14);
	mem.writeU32(bufs + 16, 1);
	mem.writeU32(bufs + 20, data);
	const desc = mem.heapAlloc(12, true);
	mem.writeU32(desc, 0);
	mem.writeU32(desc + 4, 2);
	mem.writeU32(desc + 8, bufs);
	assert.equal((await call(SEC, 'SealMessage', [client, 0, desc, 0])).eax, 0);
	assert.equal(mem.readU32(tok), 1);
	const qop = mem.heapAlloc(4, true);
	assert.equal((await call(SEC, 'UnsealMessage', [server, desc, 0, qop])).eax, 0);
	assert.equal(mem.readCString(data), 'secret payload');
	// a replay is out of sequence, a changed byte is altered
	assert.equal((await call(SEC, 'UnsealMessage', [server, desc, 0, qop])).eax, 0x8009_0310);
	await call(SEC, 'SealMessage', [client, 0, desc, 0]);
	mem.writeU8(data, 0x53);
	assert.equal((await call(SEC, 'UnsealMessage', [server, desc, 0, qop])).eax, 0x8009_030f);
	mem.writeU32(bufs, 8);
	assert.equal((await call(SEC, 'SealMessage', [client, 0, desc, 0])).eax, 0x8009_0321);
});
