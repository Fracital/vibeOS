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

const WI = 'wininet.dll';
const UM = 'urlmon.dll';

// a fetch transport over a table of url -> { status, headers, body }, recording each request
function mockTransport(routes) {
	const seen = [];
	return {
		seen,
		async fetch(url, init) {
			seen.push({ url, init });
			const r = routes[url];
			if (!r) return { status: 404, statusText: 'Not Found', headers: {}, body: new Uint8Array(0) };
			return { status: r.status ?? 200, statusText: 'OK', headers: r.headers ?? {}, body: enc.encode(r.body ?? '') };
		},
	};
}

// an in-memory stream with the WinNetStream surface; peer() is the other end
function streamPair(host, port) {
	const mk = () => ({ q: [], closed: false, waiters: [] });
	const a = mk();
	const b = mk();
	const side = (me, other) => ({
		kind: 'tcp',
		host,
		port,
		get available() {
			return me.q.reduce((n, x) => n + x.length, 0);
		},
		get closed() {
			return me.closed && me.q.length === 0;
		},
		closeReason: 0,
		established: true,
		bufferedAmount: 0,
		onReadable: null,
		send(data) {
			other.q.push(new Uint8Array(data));
			for (const w of other.waiters.splice(0)) w();
		},
		read(max) {
			if (me.q.length === 0) return null;
			const first = me.q[0];
			if (first.length <= max) return me.q.shift();
			me.q[0] = first.subarray(max);
			return first.subarray(0, max);
		},
		waitReadable() {
			if (me.q.length > 0 || me.closed) return Promise.resolve();
			return new Promise((r) => me.waiters.push(r));
		},
		waitEstablished: () => Promise.resolve(),
		waitWritable: () => Promise.resolve(),
		close() {
			other.closed = true;
			me.closed = true;
			for (const w of other.waiters.splice(0)) w();
		},
	});
	return [side(a, b), side(b, a)];
}

// a small FTP server: files in a Map, one passive data port at a time
function ftpServer(files) {
	const log = [];
	let pasvPort = 0;
	let dataPeer = null;
	const dataWaiters = [];
	const openStream = (host, port) => {
		const [client, server] = streamPair(host, port);
		if (port === 21) control(server);
		else if (port === pasvPort) {
			dataPeer = server;
			for (const w of dataWaiters.splice(0)) w();
		}
		return client;
	};
	const data = () => (dataPeer ? Promise.resolve(dataPeer) : new Promise((r) => dataWaiters.push(() => r(dataPeer))));
	const readAll = async (s) => {
		const parts = [];
		for (;;) {
			const b = s.read(65536);
			if (b) parts.push(...b);
			else if (s.closed) break;
			else await s.waitReadable();
		}
		return new Uint8Array(parts);
	};
	function control(s) {
		let cwd = '/pub';
		const say = (t) => s.send(enc.encode(`${t}\r\n`));
		say('220-welcome');
		say('220 vibe ftp');
		let buf = '';
		const pump = async () => {
			for (;;) {
				const b = s.read(65536);
				if (!b) {
					if (s.closed) return;
					await s.waitReadable();
					continue;
				}
				buf += dec.decode(b);
				let i;
				while ((i = buf.indexOf('\r\n')) >= 0) {
					const line = buf.slice(0, i);
					buf = buf.slice(i + 2);
					log.push(line);
					const [cmd, ...rest] = line.split(' ');
					const arg = rest.join(' ');
					if (cmd === 'USER') say('331 password');
					else if (cmd === 'PASS') say(arg === 'bad' ? '530 no' : '230 ok');
					else if (cmd === 'TYPE') say('200 type');
					else if (cmd === 'PWD') say(`257 "${cwd}" is cwd`);
					else if (cmd === 'CWD') {
						cwd = arg.startsWith('/') ? arg : `${cwd}/${arg}`;
						say('250 ok');
					} else if (cmd === 'MKD') say(`257 "${arg}" created`);
					else if (cmd === 'DELE') say(files.delete(arg) ? '250 deleted' : '550 no such file');
					else if (cmd === 'PASV') {
						pasvPort = 2000 + log.length;
						dataPeer = null;
						say(`227 Entering Passive Mode (10,9,8,7,${pasvPort >> 8},${pasvPort & 255})`);
					} else if (cmd === 'RETR' || cmd === 'LIST') {
						const body = cmd === 'LIST' ? [...files.entries()].map(([n, v]) => `-rw-r--r--   1 ftp ftp ${String(v.length).padStart(8)} Mar 05  2004 ${n}`).join('\r\n') + '\r\ndrwxr-xr-x   2 ftp ftp     4096 Jan 01  2005 sub\r\n' : files.get(arg);
						if (body === undefined) {
							say('550 not found');
							continue;
						}
						say('150 opening');
						const d = await data();
						d.send(typeof body === 'string' ? enc.encode(body) : body);
						d.close();
						say('226 done');
					} else if (cmd === 'STOR') {
						say('150 send it');
						const d = await data();
						files.set(arg, await readAll(d));
						say('226 stored');
					} else if (cmd === 'QUIT') say('221 bye');
					else say('502 unknown');
				}
			}
		};
		pump();
	}
	return { openStream, log };
}

const setupHttp = async (transport) => {
	const env = await createSubsystem({ netTransport: transport });
	const { call, strA } = env;
	const hs = (await call(WI, 'InternetOpenA', [strA('vibe'), 0, 0, 0, 0])).eax;
	return { ...env, hs };
};

test('wininet coverage: cookie jar from InternetSetCookie and Set-Cookie, sent back with requests', async () => {
	const t = mockTransport({
		'http://www.example.com/app/login': { headers: { 'set-cookie': 'sid=abc; path=/; expires=Wed, 01 Jan 2031 00:00:00 GMT, theme=dark; HttpOnly' }, body: 'hi' },
		'http://www.example.com/app/next': { body: 'next' },
	});
	const { call, mem, strA, strW, hs } = await setupHttp(t);
	const r = await call(WI, 'InternetOpenUrlA', [hs, strA('http://www.example.com/app/login'), 0, 0, 0, 0]);
	assert.ok(r.eax !== 0);
	const size = mem.heapAlloc(4, true);
	mem.writeU32(size, 0);
	// HttpOnly cookies are not readable through InternetGetCookie
	let g = await call(WI, 'InternetGetCookieA', [strA('http://www.example.com/app/x'), 0, 0, size]);
	assert.equal(g.eax, 1);
	assert.equal(mem.readU32(size), 'sid=abc'.length + 1);
	assert.equal(g.popped, 16);
	assert.equal((await call(WI, 'InternetSetCookieA', [strA('http://www.example.com/'), strA('lang'), strA('en; path=/app')])).eax, 1);
	const buf = mem.heapAlloc(256, true);
	mem.writeU32(size, 256);
	g = await call(WI, 'InternetGetCookieW', [strW('http://www.example.com/app/y'), 0, buf, size]);
	assert.equal(g.eax, 1);
	assert.equal(mem.readWString(buf), 'lang=en; sid=abc');
	assert.equal(mem.readU32(size), ('lang=en; sid=abc'.length + 1) * 2);
	// too small, then nothing for another host
	mem.writeU32(size, 4);
	assert.equal((await call(WI, 'InternetGetCookieA', [strA('http://www.example.com/app/'), 0, buf, size])).eax, 0);
	assert.equal(mem.getLastError(), 122);
	mem.writeU32(size, 64);
	assert.equal((await call(WI, 'InternetGetCookieA', [strA('http://other.org/'), 0, buf, size])).eax, 0);
	assert.equal(mem.getLastError(), 259);
	// the next request carries the jar, HttpOnly included
	await call(WI, 'InternetOpenUrlA', [hs, strA('http://www.example.com/app/next'), 0, 0, 0, 0]);
	assert.equal(t.seen[1].init.headers.Cookie, 'theme=dark; lang=en; sid=abc');
	// per-site decisions
	assert.equal((await call(WI, 'InternetSetPerSiteCookieDecisionW', [strW('ads.example.net'), 5])).eax, 1);
	const dec = mem.heapAlloc(4, true);
	assert.equal((await call(WI, 'InternetGetPerSiteCookieDecisionW', [strW('ads.example.net'), dec])).eax, 1);
	assert.equal(mem.readU32(dec), 5);
	mem.writeU32(size, 64);
	assert.equal((await call(WI, 'InternetEnumPerSiteCookieDecisionW', [buf, size, dec, 0])).eax, 1);
	assert.equal(mem.readWString(buf), 'ads.example.net');
	assert.equal(mem.readU32(size), 16);
	assert.equal((await call(WI, 'InternetEnumPerSiteCookieDecisionW', [buf, size, dec, 1])).eax, 0);
	assert.equal(mem.getLastError(), 259);
	assert.equal((await call(WI, 'InternetClearAllPerSiteCookieDecisions', [])).eax, 1);
	assert.equal((await call(WI, 'InternetGetPerSiteCookieDecisionW', [strW('ads.example.net'), dec])).eax, 0);
});

test('wininet coverage: URL cache filled by downloads, enumerated, retrieved and deleted', async () => {
	const t = mockTransport({ 'http://cdn.test/img/logo.png': { headers: { 'content-type': 'image/png' }, body: 'PNGDATA' } });
	const { call, mem, strA, strW, kernel, hs } = await setupHttp(t);
	await call(WI, 'InternetOpenUrlA', [hs, strA('http://cdn.test/img/logo.png'), 0, 0, 0, 0]);
	const size = mem.heapAlloc(4, true);
	const info = mem.heapAlloc(2048, true);
	mem.writeU32(size, 10);
	assert.equal((await call(WI, 'GetUrlCacheEntryInfoW', [strW('http://cdn.test/img/logo.png'), info, size])).eax, 0);
	assert.equal(mem.getLastError(), 122);
	mem.writeU32(size, 2048);
	assert.equal((await call(WI, 'GetUrlCacheEntryInfoW', [strW('http://cdn.test/img/logo.png'), info, size])).eax, 1);
	assert.equal(mem.readU32(info), 80);
	assert.equal(mem.readWString(mem.readU32(info + 4)), 'http://cdn.test/img/logo.png');
	const local = mem.readWString(mem.readU32(info + 8));
	assert.match(local, /\\Temporary Internet Files\\Content\.IE5\\[A-Z0-9]{8}\\logo\[1\]\.png$/);
	assert.equal(mem.readU32(info + 24), 7);
	assert.equal(dec.decode(await kernel.fs.readFileBytes(kernel.objectManager.windowsToPosix(local))), 'PNGDATA');
	// enumeration
	mem.writeU32(size, 2048);
	const h = (await call(WI, 'FindFirstUrlCacheEntryA', [0, info, size])).eax;
	assert.ok(h !== 0);
	assert.equal(mem.readCString(mem.readU32(info + 4)), 'http://cdn.test/img/logo.png');
	mem.writeU32(size, 2048);
	assert.equal((await call(WI, 'FindNextUrlCacheEntryA', [h, info, size])).eax, 0);
	assert.equal(mem.getLastError(), 259);
	assert.equal((await call(WI, 'FindCloseUrlCache', [h])).eax, 1);
	assert.equal((await call(WI, 'FindCloseUrlCache', [h])).eax, 0);
	// a stream with random access
	mem.writeU32(size, 2048);
	const hs2 = (await call(WI, 'RetrieveUrlCacheEntryStreamW', [strW('http://cdn.test/img/logo.png'), info, size, 1, 0])).eax;
	assert.ok(hs2 !== 0);
	const out = mem.heapAlloc(16, true);
	const len = mem.heapAlloc(4, true);
	mem.writeU32(len, 4);
	assert.equal((await call(WI, 'ReadUrlCacheEntryStream', [hs2, 3, out, len, 0])).eax, 1);
	assert.equal(dec.decode(mem.readBytes(out, mem.readU32(len))), 'DATA');
	// deleting a locked entry waits for the unlock
	assert.equal((await call(WI, 'DeleteUrlCacheEntryA', [strA('http://cdn.test/img/logo.png')])).eax, 1);
	assert.ok(await kernel.fs.exists(kernel.objectManager.windowsToPosix(local)));
	assert.equal((await call(WI, 'UnlockUrlCacheEntryStream', [hs2, 0])).eax, 1);
	assert.equal(await kernel.fs.exists(kernel.objectManager.windowsToPosix(local)), false);
	mem.writeU32(size, 2048);
	assert.equal((await call(WI, 'GetUrlCacheEntryInfoW', [strW('http://cdn.test/img/logo.png'), info, size])).eax, 0);
	assert.equal(mem.getLastError(), 2);
	// CreateUrlCacheEntry + CommitUrlCacheEntry, RetrieveUrlCacheEntryFile
	const name = mem.heapAlloc(520, true);
	assert.equal((await call(WI, 'CreateUrlCacheEntryW', [strW('http://x.test/a/doc.txt'), 0, strW('txt'), name, 0])).eax, 1);
	const file = mem.readWString(name);
	await kernel.fs.writeFileBytes(kernel.objectManager.windowsToPosix(file), enc.encode('hello cache'));
	const c = await call(WI, 'CommitUrlCacheEntryW', [strW('http://x.test/a/doc.txt'), name, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
	assert.equal(c.eax, 1);
	assert.equal(c.popped, 44);
	mem.writeU32(size, 2048);
	assert.equal((await call(WI, 'RetrieveUrlCacheEntryFileA', [strA('http://x.test/a/doc.txt'), info, size, 0])).eax, 1);
	assert.equal(mem.readU32(info + 24), 11);
	assert.equal(mem.readU32(info + 16), 1);
	// cache config and header data
	const cfg = mem.heapAlloc(300, true);
	mem.writeU32(cfg, 300);
	assert.equal((await call(WI, 'GetUrlCacheConfigInfoA', [cfg, 0, 0x100])).eax, 1);
	assert.match(mem.readCString(cfg + 28), /Content\.IE5\\$/);
	assert.equal(mem.readU32(cfg + 24), 1);
	const d = mem.heapAlloc(4, true);
	await call(WI, 'IncrementUrlCacheHeaderData', [2, d]);
	assert.equal((await call(WI, 'IncrementUrlCacheHeaderData', [2, d])).eax, 1);
	assert.equal(mem.readU32(d), 2);
	assert.equal((await call(WI, 'IncrementUrlCacheHeaderData', [40, d])).eax, 0);
	assert.equal((await call(WI, 'FreeUrlCacheSpaceA', [0, 100, 0])).eax, 1);
});

test('wininet coverage: HttpSendRequestEx streams the body, status callback, seeking, canonicalization', async () => {
	const t = mockTransport({ 'http://api.test/upload': { body: '0123456789' } });
	const { call, mem, strA, strW, code, hs } = await setupHttp(t);
	const hc = (await call(WI, 'InternetConnectA', [hs, strA('api.test'), 80, 0, 0, 3, 0, 0])).eax;
	const hr = (await call(WI, 'HttpOpenRequestA', [hc, strA('POST'), strA('/upload'), 0, 0, 0, 0, 0])).eax;
	// a stdcall callback counting its calls
	const counter = mem.heapAlloc(4, true);
	const cbAddr = code([0xff, 0x05, ...[0, 8, 16, 24].map((s) => (counter >>> s) & 0xff), 0xc2, 0x14, 0x00]);
	assert.equal((await call(WI, 'InternetSetStatusCallbackA', [hs, cbAddr])).eax, 0);
	assert.equal((await call(WI, 'InternetSetStatusCallback', [hs, cbAddr])).eax, cbAddr);
	assert.equal((await call(WI, 'InternetSetStatusCallback', [0x1234, cbAddr])).eax, 0xffff_ffff);
	const bufs = mem.heapAlloc(40, true);
	mem.writeU32(bufs, 40);
	const head = strA('Content-Type: text/plain\r\n');
	mem.writeU32(bufs + 8, head);
	mem.writeU32(bufs + 12, 0xffff_ffff);
	mem.writeU32(bufs + 28, 9);
	assert.equal((await call(WI, 'HttpSendRequestExA', [hr, bufs, 0, 0, 7])).eax, 1);
	const written = mem.heapAlloc(4, true);
	assert.equal((await call(WI, 'InternetWriteFile', [hr, strA('part1'), 5, written])).eax, 1);
	assert.equal(mem.readU32(written), 5);
	await call(WI, 'InternetWriteFile', [hr, strA('part'), 4, written]);
	assert.equal((await call(WI, 'HttpEndRequestA', [hr, 0, 0, 7])).eax, 1);
	assert.equal(dec.decode(t.seen[0].init.body), 'part1part');
	assert.equal(t.seen[0].init.headers['Content-Type'], 'text/plain');
	assert.equal(mem.readU32(counter), 4);
	assert.equal((await call(WI, 'HttpEndRequestA', [hr, 0, 0, 0])).eax, 0);
	assert.equal(mem.getLastError(), 12019);
	// InternetSetFilePointer and InternetReadFileEx
	assert.equal((await call(WI, 'InternetSetFilePointer', [hr, 6, 0, 0, 0])).eax, 6);
	const ib = mem.heapAlloc(40, true);
	const data = mem.heapAlloc(16, true);
	mem.writeU32(ib, 40);
	mem.writeU32(ib + 20, data);
	mem.writeU32(ib + 24, 16);
	assert.equal((await call(WI, 'InternetReadFileExA', [hr, ib, 0, 0])).eax, 1);
	assert.equal(dec.decode(mem.readBytes(data, mem.readU32(ib + 24))), '6789');
	assert.equal((await call(WI, 'InternetSetFilePointer', [hr, -3, 0, 2, 0])).eax, 7);
	assert.equal((await call(WI, 'InternetSetFilePointer', [hr, -30, 0, 1, 0])).eax, 0xffff_ffff);
	assert.equal(mem.getLastError(), 131);
	assert.equal((await call(WI, 'InternetSetFilePointer', [hc, 0, 0, 0, 0])).eax, 0xffff_ffff);
	assert.equal(mem.getLastError(), 12018);
	// canonicalization
	const out = mem.heapAlloc(256, true);
	const len = mem.heapAlloc(4, true);
	const canon = async (url, flags) => {
		mem.writeU32(len, 128);
		assert.equal((await call(WI, 'InternetCanonicalizeUrlW', [strW(url), out, len, flags])).eax, 1);
		return mem.readWString(out);
	};
	assert.equal(await canon('http://www.x.com/a/./b/../c d.htm?q=1 2', 0), 'http://www.x.com/a/c%20d.htm?q=1%202');
	assert.equal(await canon('http://www.x.com', 0), 'http://www.x.com/');
	assert.equal(await canon('http://h/a%20b/c d', 0x2000_0000), 'http://h/a%20b/c d');
	assert.equal(await canon('http://h/a%20b', 0x1000_0000), 'http://h/a%20b');
	assert.equal(await canon('http://h/a%20b', 0x3000_0000), 'http://h/a b');
	assert.equal(await canon('http://h/p x?q y', 0x0200_0000), 'http://h/p%20x?q y');
	assert.equal(await canon('http://h/a/../b', 0x0800_0000), 'http://h/a/../b');
	mem.writeU32(len, 5);
	assert.equal((await call(WI, 'InternetCanonicalizeUrlA', [strA('http://www.x.com/'), out, len, 0])).eax, 0);
	assert.equal(mem.getLastError(), 122);
	assert.equal(mem.readU32(len), 18);
	// connection state
	const fl = mem.heapAlloc(4, true);
	const nm = mem.heapAlloc(64, true);
	assert.equal((await call(WI, 'InternetGetConnectedStateExW', [fl, nm, 32, 0])).eax, 1);
	assert.equal(mem.readWString(nm), 'LAN Connection');
	assert.equal(mem.readU32(fl) & 2, 2);
	assert.equal((await call(WI, 'InternetCheckConnectionA', [strA('http://api.test/'), 1, 0])).eax, 1);
	assert.equal((await call(WI, 'InternetErrorDlg', [0, hr, 0, 9, 0])).eax, 0);
});

test('wininet coverage: FTP over a relay stream', async () => {
	const files = new Map([['readme.txt', enc.encode('read me')]]);
	const srv = ftpServer(files);
	const t = mockTransport({});
	t.openStream = srv.openStream;
	const { call, mem, strA, strW, kernel, hs } = await setupHttp(t);
	const hc = (await call(WI, 'InternetConnectA', [hs, strA('ftp.test'), 21, 0, 0, 1, 0, 0])).eax;
	const buf = mem.heapAlloc(600, true);
	const len = mem.heapAlloc(4, true);
	mem.writeU32(len, 64);
	assert.equal((await call(WI, 'FtpGetCurrentDirectoryA', [hc, buf, len])).eax, 1);
	assert.equal(mem.readCString(buf), '/pub');
	assert.equal(mem.readU32(len), 4);
	assert.deepEqual(srv.log.slice(0, 2), ['USER anonymous', 'PASS IEUser@']);
	assert.equal((await call(WI, 'FtpSetCurrentDirectoryW', [hc, strW('incoming')])).eax, 1);
	const err = mem.heapAlloc(4, true);
	mem.writeU32(len, 600);
	assert.equal((await call(WI, 'InternetGetLastResponseInfoA', [err, buf, len])).eax, 1);
	assert.equal(mem.readCString(buf), '250 ok\r\n');
	// a missing file: the server text explains the failure
	assert.equal((await call(WI, 'FtpDeleteFileA', [hc, strA('nope')])).eax, 0);
	assert.equal(mem.getLastError(), 12003);
	// download and upload
	assert.equal((await call(WI, 'FtpGetFileA', [hc, strA('readme.txt'), strA('C:\\dl.txt'), 0, 0, 2, 0])).eax, 1);
	assert.equal(dec.decode(await kernel.fs.readFileBytes(kernel.objectManager.windowsToPosix('C:\\dl.txt'))), 'read me');
	await kernel.fs.writeFileBytes(kernel.objectManager.windowsToPosix('C:\\up.bin'), enc.encode('uploaded'));
	assert.equal((await call(WI, 'FtpPutFileW', [hc, strW('C:\\up.bin'), strW('up.bin'), 2, 0])).eax, 1);
	assert.equal(dec.decode(files.get('up.bin')), 'uploaded');
	// FtpOpenFile for reading, then InternetReadFile from winNet
	const hf = (await call(WI, 'FtpOpenFileA', [hc, strA('readme.txt'), 0x8000_0000, 2, 0])).eax;
	assert.ok(hf !== 0);
	assert.equal((await call(WI, 'FtpGetFileSize', [hf, 0])).eax, 7);
	const got = mem.heapAlloc(4, true);
	assert.equal((await call(WI, 'InternetReadFile', [hf, buf, 100, got])).eax, 1);
	assert.equal(dec.decode(mem.readBytes(buf, mem.readU32(got))), 'read me');
	assert.equal((await call(WI, 'InternetCloseHandle', [hf])).eax, 1);
	// FtpOpenFile for writing, fed by InternetWriteFile, finished by InternetCloseHandle
	const hw = (await call(WI, 'FtpOpenFileW', [hc, strW('w.txt'), 0x4000_0000, 2, 0])).eax;
	assert.ok(hw !== 0);
	assert.equal((await call(WI, 'FtpCreateDirectoryA', [hc, strA('busy')])).eax, 0);
	assert.equal(mem.getLastError(), 12110);
	await call(WI, 'InternetWriteFile', [hw, strA('streamed'), 8, got]);
	assert.equal((await call(WI, 'InternetCloseHandle', [hw])).eax, 1);
	assert.equal((await call(WI, 'FtpCreateDirectoryA', [hc, strA('newdir')])).eax, 1);
	assert.equal(dec.decode(files.get('w.txt')), 'streamed');
	// listing
	const fd = mem.heapAlloc(592, true);
	const hfind = (await call(WI, 'FtpFindFirstFileW', [hc, 0, fd, 0, 0])).eax;
	assert.ok(hfind !== 0);
	const names = [mem.readWString(fd + 44)];
	while ((await call(WI, 'InternetFindNextFileW', [hfind, fd])).eax === 1) names.push(mem.readWString(fd + 44));
	assert.equal(mem.getLastError(), 18);
	assert.deepEqual(names.sort(), ['readme.txt', 'sub', 'up.bin', 'w.txt']);
	assert.equal((await call(WI, 'InternetCloseHandle', [hfind])).eax, 1);
	// an HTTP connect handle is not an FTP session
	const hh = (await call(WI, 'InternetConnectA', [hs, strA('www.test'), 80, 0, 0, 3, 0, 0])).eax;
	assert.equal((await call(WI, 'FtpSetCurrentDirectoryA', [hh, strA('/')])).eax, 0);
	assert.equal(mem.getLastError(), 12018);
});

test('wininet coverage: FTP without a reachable server', async () => {
	const t = mockTransport({});
	t.openStream = (host, port) => {
		const [client] = streamPair(host, port);
		client.close();
		return client;
	};
	const { call, mem, strA, hs } = await setupHttp(t);
	const hc = (await call(WI, 'InternetConnectA', [hs, strA('ftp.down'), 21, 0, 0, 1, 0, 0])).eax;
	assert.equal((await call(WI, 'FtpCreateDirectoryA', [hc, strA('x')])).eax, 0);
	assert.equal(mem.getLastError(), 12029);
});

test('urlmon coverage: IUri properties, combining, monikers and downloads', async () => {
	const t = mockTransport({ 'http://www.example.com/docs/page.html': { body: 'page body' } });
	const { call, mem, strA, strW, comCall } = await setupHttp(t);
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(UM, 'CreateUri', [strW('HTTP://User:Pw@WWW.Example.com:80/a/./b/../c.txt?x=1#frag'), 0, 0, pp])).eax, 0);
	const uri = mem.readU32(pp);
	const bstr = mem.heapAlloc(4, true);
	const prop = async (slot) => {
		const hr = await comCall(uri, slot, [bstr]);
		return [hr, mem.readWString(mem.readU32(bstr))];
	};
	assert.deepEqual(await prop(7), [0, 'http://User:Pw@www.example.com/a/c.txt?x=1#frag']);
	assert.deepEqual(await prop(9), [0, 'http://www.example.com/a/c.txt?x=1#frag']);
	assert.deepEqual(await prop(10), [0, 'example.com']);
	assert.deepEqual(await prop(11), [0, '.txt']);
	assert.deepEqual(await prop(13), [0, 'www.example.com']);
	assert.deepEqual(await prop(16), [0, '/a/c.txt?x=1']);
	assert.deepEqual(await prop(21), [0, 'User']);
	const dw = mem.heapAlloc(4, true);
	assert.equal(await comCall(uri, 23, [dw]), 0);
	assert.equal(mem.readU32(dw), 80);
	await comCall(uri, 24, [dw]);
	assert.equal(mem.readU32(dw), 2); // URL_SCHEME_HTTP
	await comCall(uri, 22, [dw]);
	assert.equal(mem.readU32(dw), 1); // Uri_HOST_DNS
	assert.equal((await call(UM, 'CreateUri', [strW('not a uri'), 0, 0, pp])).eax, 0x8007_0057);
	assert.equal(mem.readU32(pp), 0);
	assert.equal((await call(UM, 'CreateUri', [strW('../x/y.htm'), 1, 0, pp])).eax, 0);
	const rel = mem.readU32(pp);
	assert.equal((await call(UM, 'CoInternetCombineIUri', [uri, rel, 0, pp, 0])).eax, 0);
	const [, combined] = await (async () => {
		await comCall(mem.readU32(pp), 7, [bstr]);
		return [0, mem.readWString(mem.readU32(bstr))];
	})();
	assert.equal(combined, 'http://User:Pw@www.example.com/x/y.htm');
	assert.equal((await call(UM, 'CreateUriFromMultiByteString', [strA('file:///C:/t.txt'), 0, 0, 0, 0, pp])).eax, 0);
	await comCall(mem.readU32(pp), 25, [dw]);
	assert.equal(mem.readU32(dw), 0); // URLZONE_LOCAL_MACHINE
	// URL moniker over a context moniker
	const base = mem.heapAlloc(4, true);
	assert.equal((await call(UM, 'CreateURLMoniker', [0, strW('http://www.example.com/docs/index.html'), base])).eax, 0);
	const mk = mem.heapAlloc(4, true);
	assert.equal((await call(UM, 'CreateURLMoniker', [mem.readU32(base), strW('page.html'), mk])).eax, 0);
	const name = mem.heapAlloc(4, true);
	assert.equal(await comCall(mem.readU32(mk), 20, [0, 0, name]), 0);
	assert.equal(mem.readWString(mem.readU32(name)), 'http://www.example.com/docs/page.html');
	await comCall(mem.readU32(mk), 22, [dw]);
	assert.equal(mem.readU32(dw), 6);
	const bc = mem.heapAlloc(4, true);
	assert.equal((await call(UM, 'CreateAsyncBindCtx', [0, 0, 0, bc])).eax, 0);
	const iidStream = mem.heapAlloc(16, true);
	writeGuidLE(mem, iidStream, [0x0000000c, 0, 0, 0xc0, 0, 0, 0, 0, 0, 0, 0x46]);
	const stm = mem.heapAlloc(4, true);
	assert.equal(await comCall(mem.readU32(mk), 9, [mem.readU32(bc), 0, iidStream, stm]), 0);
	const rd = mem.heapAlloc(32, true);
	const n = mem.heapAlloc(4, true);
	await comCall(mem.readU32(stm), 3, [rd, 32, n]);
	assert.equal(dec.decode(mem.readBytes(rd, mem.readU32(n))), 'page body');
	// URLOpenBlockingStreamW
	assert.equal((await call(UM, 'URLOpenBlockingStreamW', [0, strW('http://www.example.com/docs/page.html'), stm, 0, 0])).eax, 0);
	await comCall(mem.readU32(stm), 3, [rd, 4, n]);
	assert.equal(dec.decode(mem.readBytes(rd, mem.readU32(n))), 'page');
	assert.equal((await call(UM, 'URLOpenBlockingStreamW', [0, strW('http://www.example.com/missing'), stm, 0, 0])).eax, 0x800c_0005);
	// RegisterBindStatusCallback keeps the previous one
	const fakeBsc = mem.heapAlloc(4, true);
	assert.equal((await call(UM, 'RegisterBindStatusCallback', [mem.readU32(bc), mem.readU32(base), 0, 0])).eax, 0);
	assert.equal((await call(UM, 'RegisterBindStatusCallback', [mem.readU32(bc), mem.readU32(mk), fakeBsc, 0])).eax, 0);
	assert.equal(mem.readU32(fakeBsc), mem.readU32(base));
	assert.equal((await call(UM, 'RevokeBindStatusCallback', [mem.readU32(bc), mem.readU32(mk)])).eax, 0);
});

test('urlmon coverage: format enumerator, zones, features, security URL and the mark of the web', async () => {
	const { call, mem, strA, strW, comCall } = await createSubsystem();
	const fmts = mem.heapAlloc(40, true);
	mem.writeU16(fmts, 1);
	mem.writeU16(fmts + 20, 13);
	const pp = mem.heapAlloc(4, true);
	assert.equal((await call(UM, 'CreateFormatEnumerator', [2, fmts, pp])).eax, 0);
	const out = mem.heapAlloc(60, true);
	const got = mem.heapAlloc(4, true);
	assert.equal(await comCall(mem.readU32(pp), 3, [3, out, got]), 1);
	assert.equal(mem.readU32(got), 2);
	assert.equal(mem.readU16(out + 20), 13);
	assert.equal((await call(UM, 'CreateFormatEnumerator', [0, fmts, pp])).eax, 0x8007_0057);
	// zone manager
	assert.equal((await call(UM, 'CoInternetCreateZoneManager', [0, pp, 0])).eax, 0);
	const zm = mem.readU32(pp);
	const za = mem.heapAlloc(1460, true);
	assert.equal(await comCall(zm, 3, [3, za]), 0);
	assert.equal(mem.readWString(za + 4), 'Internet');
	assert.equal(mem.readU32(za + 1452), 0x11000);
	const pol = mem.heapAlloc(4, true);
	assert.equal(await comCall(zm, 7, [4, 0x1200, pol, 4, 0]), 0);
	assert.equal(mem.readU32(pol), 3);
	const en = mem.heapAlloc(8, true);
	assert.equal(await comCall(zm, 11, [en, en + 4, 0]), 0);
	assert.equal(mem.readU32(en + 4), 5);
	assert.equal(await comCall(zm, 13, [mem.readU32(en)]), 0);
	// features
	assert.equal((await call(UM, 'CoInternetIsFeatureEnabled', [0, 2])).eax, 0);
	assert.equal((await call(UM, 'CoInternetIsFeatureEnabled', [13, 2])).eax, 1);
	assert.equal((await call(UM, 'CoInternetSetFeatureEnabled', [13, 2, 1])).eax, 0);
	assert.equal((await call(UM, 'CoInternetIsFeatureEnabled', [13, 2])).eax, 0);
	assert.equal((await call(UM, 'CoInternetIsFeatureEnabled', [99, 2])).eax, 0x8000_4005);
	// security URL and MOTW
	assert.equal((await call(UM, 'CoInternetGetSecurityUrl', [strW('http://www.x.org:8080/a/b?c'), pp, 0, 0])).eax, 0);
	assert.equal(mem.readWString(mem.readU32(pp)), 'http://www.x.org:8080');
	assert.equal((await call(UM, 'GetMarkOfTheWeb', [strA('http://a.b/'), 0, 0, pp])).eax, 0);
	assert.equal(mem.readCString(mem.readU32(pp)), '<!-- saved from url=(0011)http://a.b/ -->\r\n');
	const r = await call(UM, 'ResetUrlmonLanguageData', []);
	assert.equal(r.popped, 0);
	// privacy preferences
	const tmpl = mem.heapAlloc(4, true);
	assert.equal((await call(WI, 'PrivacyGetZonePreferenceW', [3, 0, tmpl, 0, 0])).eax, 0);
	assert.equal(mem.readU32(tmpl), 3);
	assert.equal((await call(WI, 'PrivacySetZonePreferenceW', [3, 0, 100, strW('IE6-P3PV1/settings: always=a')])).eax, 0);
	const pbuf = mem.heapAlloc(200, true);
	const plen = mem.heapAlloc(4, true);
	mem.writeU32(plen, 100);
	assert.equal((await call(WI, 'PrivacyGetZonePreferenceW', [3, 0, tmpl, pbuf, plen])).eax, 0);
	assert.equal(mem.readWString(pbuf), 'IE6-P3PV1/settings: always=a');
	assert.equal(mem.readU32(tmpl), 100);
	assert.equal((await call(WI, 'PrivacySetZonePreferenceW', [7, 0, 3, 0])).eax, 87);
});

function writeGuidLE(mem, p, [d1, d2, d3, ...b]) {
	mem.writeU32(p, d1);
	mem.writeU16(p + 4, d2);
	mem.writeU16(p + 6, d3);
	b.forEach((x, i) => mem.writeU8(p + 8 + i, x));
}
