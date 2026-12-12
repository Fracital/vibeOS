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

const WS2 = 'ws2_32.dll';
const WSOCK = 'wsock32.dll';

test('winsock coverage: protocol database', async () => {
	const { call, mem, strA } = await createSubsystem();
	let r = await call(WSOCK, 'getprotobyname', [strA('udp')]);
	assert.equal(r.popped, 4);
	assert.equal(mem.readCString(mem.readU32(r.eax)), 'udp');
	assert.equal(mem.readU16(r.eax + 8), 17);
	assert.equal(mem.readCString(mem.readU32(mem.readU32(r.eax + 4))), 'UDP');
	r = await call(WSOCK, 'Ordinal#53', [strA('ICMP')]);
	assert.equal(mem.readU16(r.eax + 8), 1);
	r = await call(WS2, 'getprotobynumber', [66]);
	assert.equal(mem.readCString(mem.readU32(r.eax)), 'rvd');
	r = await call(WSOCK, 'Ordinal#54', [6]);
	assert.equal(mem.readCString(mem.readU32(r.eax)), 'tcp');
	assert.equal((await call(WS2, 'getprotobyname', [strA('sctp')])).eax, 0);
	assert.equal((await call(WS2, 'WSAGetLastError', [])).eax, 11004);
});

test('winsock coverage: WSAAsyncGet* post their reply and fill the buffer', async () => {
	const { call, mem, strA, win32 } = await createSubsystem();
	const buf = mem.heapAlloc(1024, true);
	const h = (await call(WSOCK, 'WSAAsyncGetHostByName', [0x1234, 0x401, strA('example.com'), buf, 1024])).eax;
	assert.ok(h !== 0);
	const msg = win32.messageQueue.at(-1);
	assert.equal(msg.hwnd, 0x1234);
	assert.equal(msg.message, 0x401);
	assert.equal(msg.wParam, h);
	assert.equal(msg.lParam >>> 16, 0);
	assert.equal(mem.readCString(mem.readU32(buf)), 'example.com');
	assert.equal(mem.readU16(buf + 8), 2);
	assert.equal(mem.readU16(buf + 10), 4);
	const addr = mem.readU32(mem.readU32(buf + 12));
	assert.ok(addr >= buf && addr < buf + 1024);
	const ip = mem.readU32(addr);
	// the same answer gethostbyname gives
	const he = (await call(WS2, 'gethostbyname', [strA('example.com')])).eax;
	assert.equal(mem.readU32(mem.readU32(mem.readU32(he + 12))), ip);
	// a small buffer: WSAENOBUFS with the size needed
	await call(WS2, 'WSAAsyncGetHostByName', [0x1234, 0x401, strA('example.com'), buf, 8]);
	const small = win32.messageQueue.at(-1);
	assert.equal(small.lParam >>> 16, 10055);
	assert.ok((small.lParam & 0xffff) > 8);
	// by address
	const a = mem.heapAlloc(4, true);
	mem.writeU32(a, ip);
	await call(WS2, 'WSAAsyncGetHostByAddr', [0x1234, 0x402, a, 4, 2, buf, 1024]);
	assert.equal(win32.messageQueue.at(-1).lParam >>> 16, 0);
	assert.equal(mem.readCString(mem.readU32(buf)), 'example.com');
	// services and protocols
	const rs = await call(WSOCK, 'WSAAsyncGetServByName', [0x1234, 0x403, strA('http'), strA('tcp'), buf, 1024]);
	assert.equal(rs.popped, 24);
	assert.equal(mem.readCString(mem.readU32(buf)), 'http');
	assert.equal(mem.readU16(buf + 8), 0x5000);
	assert.equal(mem.readCString(mem.readU32(buf + 12)), 'tcp');
	await call(WSOCK, 'Ordinal#105', [0x1234, 0x404, strA('tcp'), buf, 1024]);
	assert.equal(mem.readU16(buf + 8), 6);
	await call(WS2, 'WSAAsyncGetServByName', [0x1234, 0x405, strA('nosuch'), 0, buf, 1024]);
	assert.equal(win32.messageQueue.at(-1).lParam >>> 16, 11004);
	// cancel: a queued reply is withdrawn, a read one is WSAEALREADY, an unknown one WSAEINVAL
	const h2 = (await call(WSOCK, 'Ordinal#103', [0x1234, 0x406, strA('vibe.test'), buf, 1024])).eax;
	const before = win32.messageQueue.length;
	assert.equal((await call(WSOCK, 'WSACancelAsyncRequest', [h2])).eax, 0);
	assert.equal(win32.messageQueue.length, before - 1);
	win32.messageQueue.length = 0;
	assert.equal((await call(WS2, 'WSACancelAsyncRequest', [h])).eax, 0xffff_ffff);
	assert.equal((await call(WS2, 'WSAGetLastError', [])).eax, 10037);
	assert.equal((await call(WSOCK, 'Ordinal#108', [0xbeef])).eax, 0xffff_ffff);
	assert.equal((await call(WS2, 'WSAGetLastError', [])).eax, 10022);
	assert.equal((await call(WSOCK, 'Ordinal#113', [])).eax, 0xffff_ffff);
});

test('winsock coverage: WSADuplicateSocket fills the provider entry', async () => {
	const { call, mem } = await createSubsystem();
	const wsa = mem.heapAlloc(400, true);
	await call(WS2, 'WSAStartup', [0x202, wsa]);
	const s = (await call(WS2, 'socket', [2, 1, 6])).eax;
	const info = mem.heapAlloc(372, true);
	const r = await call(WS2, 'WSADuplicateSocketA', [s, 1234, info]);
	assert.equal(r.eax, 0);
	assert.equal(r.popped, 12);
	assert.equal(mem.readU32(info), 0x2_0066);
	assert.equal(mem.readU32(info + 88), 1);
	assert.equal(mem.readU32(info + 92), 6);
	assert.equal(mem.readU32(info + 112), s);
	assert.equal(mem.readCString(info + 116), 'MSAFD Tcpip [TCP/IP]');
	assert.equal((await call(WS2, 'WSADuplicateSocketA', [0x7777, 1234, info])).eax, 0xffff_ffff);
	assert.equal((await call(WS2, 'WSAGetLastError', [])).eax, 10038);
});
