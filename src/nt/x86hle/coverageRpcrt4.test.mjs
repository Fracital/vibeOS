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

const RPC = 'rpcrt4.dll';

test('rpcrt4 coverage: string bindings and binding handles', async () => {
	const { call, mem, strW } = await createSubsystem();
	const out = mem.heapAlloc(4, true);
	const uuid = '6b29fc40-ca47-1067-b31d-00dd010662da';
	const r = await call(RPC, 'RpcStringBindingComposeW', [
		strW(uuid),
		strW('ncacn_np'),
		strW('srv'),
		strW('\\pipe\\x'),
		strW('Security=Impersonation'),
		out,
	]);
	assert.equal(r.popped, 24);
	assert.equal(r.eax, 0);
	const text = mem.readWString(mem.readU32(out));
	assert.equal(text, `${uuid}@ncacn_np:srv[\\pipe\\x,Security=Impersonation]`);
	const parts = mem.heapAlloc(20, true);
	assert.equal(
		(
			await call(RPC, 'RpcStringBindingParseW', [
				mem.readU32(out),
				parts,
				parts + 4,
				parts + 8,
				parts + 12,
				parts + 16,
			])
		).eax,
		0
	);
	assert.deepEqual(
		[0, 4, 8, 12, 16].map((o) => mem.readWString(mem.readU32(parts + o))),
		[uuid, 'ncacn_np', 'srv', '\\pipe\\x', 'Security=Impersonation']
	);
	assert.equal((await call(RPC, 'RpcStringFreeW', [out])).eax, 0);
	assert.equal((await call(RPC, 'RpcStringBindingParseW', [strW('nocolon'), parts, 0, 0, 0, 0])).eax, 1700);

	const h = mem.heapAlloc(4, true);
	assert.equal((await call(RPC, 'RpcBindingFromStringBindingW', [strW('ncalrpc:[vibe_ep]'), h])).eax, 0);
	assert.ok(mem.readU32(h) !== 0);
	assert.equal(
		(await call(RPC, 'RpcBindingSetAuthInfoExW', [mem.readU32(h), strW('host/x'), 6, 10, 0, 0, 0])).eax,
		0
	);
	assert.equal((await call(RPC, 'RpcBindingToStringBindingW', [mem.readU32(h), out])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(out)), 'ncalrpc:[vibe_ep]');
	assert.equal((await call(RPC, 'RpcBindingFree', [h])).eax, 0);
	assert.equal(mem.readU32(h), 0);
	assert.equal((await call(RPC, 'RpcBindingFree', [h])).eax, 1702);
	assert.equal((await call(RPC, 'RpcBindingFromStringBindingW', [strW('ncacn_vns_spp:x'), h])).eax, 1703);
	assert.equal((await call(RPC, 'RpcBindingFromStringBindingW', [strW('tcp:x'), h])).eax, 1704);
});

// one interface, IID_IUnknown, so any HLE COM object can serve it
async function proxyFile(t) {
	const { mem, strA } = t;
	const iid = mem.heapAlloc(16, true);
	mem.writeU16(iid + 6, 0);
	mem.writeBytes(iid + 8, new Uint8Array([0xc0, 0, 0, 0, 0, 0, 0, 0x46]));
	const sv = mem.heapAlloc(56, true); // header + an all-zero vtable, as a delegating stub has
	mem.writeU32(sv, iid);
	mem.writeU32(sv + 8, 3);
	const stubs = mem.heapAlloc(8, true);
	mem.writeU32(stubs, sv);
	const names = mem.heapAlloc(8, true);
	mem.writeU32(names, strA('IVibeTest'));
	const info = mem.heapAlloc(40, true);
	mem.writeU32(info + 4, stubs);
	mem.writeU32(info + 8, names);
	mem.writeU16(info + 20, 1);
	mem.writeU16(info + 22, 2);
	const list = mem.heapAlloc(8, true);
	mem.writeU32(list, info);
	return { iid, list };
}

test('rpcrt4 coverage: proxy DLL registration writes and removes the HKCR entries', async () => {
	const t = await createSubsystem();
	const { call, kernel } = t;
	const { list } = await proxyFile(t);
	const iid = '{00000000-0000-0000-C000-000000000046}';
	const r = await call(RPC, 'NdrDllRegisterProxy', [0, list, 0]);
	assert.equal(r.popped, 12);
	assert.equal(r.eax, 0);
	const reg = kernel.registry;
	assert.equal(reg.queryString(`HKCR\\Interface\\${iid}`, ''), 'IVibeTest');
	assert.equal(reg.queryString(`HKCR\\Interface\\${iid}\\ProxyStubClsid32`, ''), iid);
	assert.equal(reg.queryString(`HKCR\\Interface\\${iid}\\NumMethods`, ''), '3');
	assert.equal(reg.queryString(`HKCR\\CLSID\\${iid}`, ''), 'PSFactoryBuffer');
	assert.equal(reg.queryString(`HKCR\\CLSID\\${iid}\\InprocServer32`, 'ThreadingModel'), 'Both');
	assert.equal((await call(RPC, 'NdrDllUnregisterProxy', [0, list, 0])).eax, 0);
	assert.equal(reg.hasKey(`HKCR\\Interface\\${iid}`), false);
	assert.equal(reg.hasKey(`HKCR\\CLSID\\${iid}`), false);
});

test('rpcrt4 coverage: PSFactoryBuffer class object builds a working stub buffer', async () => {
	const t = await createSubsystem();
	const { call, comCall, mem } = t;
	const { iid, list } = await proxyFile(t);
	const factory = mem.heapAlloc(16, true);
	const pp = mem.heapAlloc(4, true);
	const r = await call(RPC, 'NdrDllGetClassObject', [iid, iid, pp, list, 0, factory]);
	assert.equal(r.popped, 24);
	assert.equal(r.eax, 0);
	const psf = mem.readU32(pp);
	assert.equal(psf, factory);
	const other = mem.heapAlloc(16, true);
	mem.writeU32(other, 0x1234);
	assert.equal((await call(RPC, 'NdrDllGetClassObject', [other, iid, pp, list, 0, factory])).eax, 0x8004_0111);

	assert.equal((await call('ole32.dll', 'CreateBindCtx', [0, pp])).eax, 0);
	const server = mem.readU32(pp);
	const stubOut = mem.heapAlloc(4, true);
	assert.equal(await comCall(psf, 4, [iid, server, stubOut]), 0); // CreateStub
	const stub = mem.readU32(stubOut);
	assert.ok(stub !== 0);
	assert.equal(await comCall(stub, 7), 1); // CountRefs
	assert.equal(await comCall(stub, 6, [iid]), stub); // IsIIDSupported
	assert.equal(await comCall(stub, 8, [pp]), 0); // DebugServerQueryInterface
	assert.equal(mem.readU32(pp), server);
	assert.equal(mem.readU32(factory + 4), 2, 'the stub holds the factory');
	assert.equal((await call(RPC, 'NdrDllCanUnloadNow', [factory])).eax, 1);
	assert.equal(await comCall(stub, 2), 0); // Release
	assert.equal(mem.readU32(factory + 4), 1);
	assert.equal(await comCall(psf, 2), 0);
	assert.equal((await call(RPC, 'NdrDllCanUnloadNow', [factory])).eax, 0);
});

test('rpcrt4 coverage: server registry, async handles, failures without a transport', async () => {
	const { call, mem, strW } = await createSubsystem();
	assert.equal((await call(RPC, 'RpcServerListen', [1, 10, 1])).eax, 1714);
	assert.equal((await call(RPC, 'RpcServerUseProtseqEpW', [strW('ncalrpc'), 10, strW('vibe'), 0])).eax, 0);
	const ifspec = mem.heapAlloc(64, true);
	assert.equal((await call(RPC, 'RpcServerRegisterIf', [ifspec, 0, 0])).eax, 0);
	assert.equal((await call(RPC, 'RpcServerListen', [1, 10, 1])).eax, 0);
	assert.equal((await call(RPC, 'RpcServerListen', [1, 10, 1])).eax, 1713);
	const vec = mem.heapAlloc(4, true);
	assert.equal((await call(RPC, 'RpcServerInqBindings', [vec])).eax, 0);
	assert.equal(mem.readU32(mem.readU32(vec)), 1);
	const sb = mem.heapAlloc(4, true);
	assert.equal((await call(RPC, 'RpcBindingToStringBindingW', [mem.readU32(mem.readU32(vec) + 4), sb])).eax, 0);
	assert.match(mem.readWString(mem.readU32(sb)), /^ncalrpc:.*\[vibe\]$/);
	assert.equal((await call(RPC, 'RpcBindingVectorFree', [vec])).eax, 0);
	assert.equal(mem.readU32(vec), 0);
	assert.equal((await call(RPC, 'RpcMgmtStopServerListening', [0])).eax, 0);
	assert.equal((await call(RPC, 'RpcMgmtWaitServerListen', [])).eax, 1715);
	assert.equal((await call(RPC, 'RpcServerUnregisterIf', [ifspec, 0, 0])).eax, 0);
	assert.equal((await call(RPC, 'RpcServerUnregisterIf', [ifspec, 0, 0])).eax, 1717);
	assert.equal((await call(RPC, 'I_RpcBindingInqLocalClientPID', [0, vec])).eax, 1725);

	assert.equal((await call(RPC, 'I_RpcExceptionFilter', [0xc000_0005])).eax, 0);
	assert.equal((await call(RPC, 'I_RpcExceptionFilter', [1722])).eax, 1);
	assert.equal((await call(RPC, 'NdrProxyErrorHandler', [5])).eax, 0x8007_0005);
	const fmt = mem.heapAlloc(8, true);
	mem.writeU8(fmt + 1, 0x04 | 0x40);
	const cc = await call(RPC, 'NdrClientCall2', [0, fmt, 0x1111]);
	assert.equal(cc.popped, 0);
	assert.equal(cc.eax, 0x8007_06ba);
	mem.writeU8(fmt + 1, 0x08);
	assert.equal((await call(RPC, 'NdrClientCall2', [0, fmt])).eax, 1722);

	const async = mem.heapAlloc(68, true);
	assert.equal((await call(RPC, 'RpcAsyncInitializeHandle', [async, 68])).eax, 0);
	assert.equal(mem.readU32(async + 4), 0x4359_5341);
	assert.equal((await call(RPC, 'RpcAsyncCompleteCall', [async, 0])).eax, 1722);
	assert.equal((await call(RPC, 'RpcAsyncCancelCall', [mem.heapAlloc(68, true), 1])).eax, 1897);

	const block = (await call(RPC, 'NdrOleAllocate', [32])).eax;
	assert.ok(block !== 0);
	assert.equal((await call(RPC, 'NdrOleFree', [block])).popped, 4);
});
