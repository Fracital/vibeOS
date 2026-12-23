// Winsock edge cases against a scripted Wisp v2 relay: non-blocking connect, refusals and resets,
// socket options, partial sends under upload credit, multi-socket select, event objects, window
// messages, overlapped I/O, UDP broadcast and multicast, loopback servers, IPv6 refusals and
// download credit. Run: node --experimental-transform-types --test src/nt/x86hle/winsockEdge.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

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
const { Win32NetEngine } = await import('./winNet.ts');
const { WispMux } = await import('./wispStream.ts');

const AF_INET = 2;
const AF_INET6 = 23;
const SOCK_STREAM = 1;
const SOCK_DGRAM = 2;
const SOCK_RAW = 3;
const IPPROTO_TCP = 6;
const IPPROTO_UDP = 17;
const SOL_SOCKET = 0xffff;
const SOCKET_ERROR = 0xffff_ffff;
const FIONBIO = 0x8004_667e;
const FIONREAD = 0x4004_667f;
const FD_READ = 0x01;
const FD_WRITE = 0x02;
const FD_ACCEPT = 0x08;
const FD_CONNECT = 0x10;
const FD_CLOSE = 0x20;

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// --- scripted relay -------------------------------------------------------------------------
// ports pick the far end: 7 echo, 9 discard (never credits uploads past the first window),
// 19 chargen (bulk download under 0xE2 credit), 1 refused, 2 unreachable, 3 no response,
// 4 resets after the first DATA, 5 never confirms, 6 sends a greeting then closes cleanly
class FakeRelay {
	constructor({ v2 = true, uploadWindow = 1 << 20, chargenBytes = 0 } = {}) {
		this.v2 = v2;
		this.uploadWindow = uploadWindow;
		this.chargenBytes = chargenBytes;
		this.streams = new Map();
		this.clientInfo = null;
		this.creditPackets = 0;
		this.ws = null;
		this.connects = [];
	}

	factory() {
		return (url, protocols) => {
			const relay = this;
			const ws = {
				url,
				binaryType: '',
				readyState: 0,
				protocol: relay.v2 && protocols?.includes('wisp-v2') ? 'wisp-v2' : '',
				onopen: null,
				onmessage: null,
				onclose: null,
				onerror: null,
				send(d) {
					relay.onClientPacket(new Uint8Array(d));
				},
				close() {
					this.readyState = 3;
					this.onclose?.();
				},
			};
			this.ws = ws;
			setTimeout(() => {
				ws.readyState = 1;
				ws.onopen?.();
				if (ws.protocol === 'wisp-v2') {
					this.send(this.info());
				} else {
					this.send(this.pkt(0x03, 0, le32(128)));
				}
			}, 0);
			return ws;
		};
	}

	info() {
		const exts = [
			[0x01, new Uint8Array(0)],
			[0x05, new Uint8Array(0)],
			[0xe2, new Uint8Array(0)],
			[0xe4, le32(this.uploadWindow)],
		];
		let len = 7;
		for (const [, m] of exts) len += 5 + m.length;
		const out = new Uint8Array(len);
		const v = new DataView(out.buffer);
		out[0] = 0x05;
		out[5] = 2;
		out[6] = 1;
		let p = 7;
		for (const [id, m] of exts) {
			out[p] = id;
			v.setUint32(p + 1, m.length, true);
			out.set(m, p + 5);
			p += 5 + m.length;
		}
		return out;
	}

	pkt(type, id, payload = new Uint8Array(0)) {
		const p = new Uint8Array(5 + payload.length);
		p[0] = type;
		new DataView(p.buffer).setUint32(1, id, true);
		p.set(payload, 5);
		return p;
	}

	send(p) {
		const ws = this.ws;
		setTimeout(() => ws.onmessage?.({ data: p.buffer.slice(p.byteOffset, p.byteOffset + p.byteLength) }), 0);
	}

	close(id, reason) {
		this.streams.delete(id);
		this.send(this.pkt(0x04, id, new Uint8Array([reason])));
	}

	onClientPacket(p) {
		const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
		const type = p[0];
		const id = v.getUint32(1, true);
		if (type === 0x05) {
			this.clientInfo = p;
			// the client's 0xE2 meta is its initial window: what each stream may send before a CREDIT
			for (let q = 7; q + 5 <= p.length; ) {
				const len = v.getUint32(q + 1, true);
				if (p[q] === 0xe2 && len >= 4) this.window = v.getUint32(q + 5, true);
				q += 5 + len;
			}
			this.send(this.pkt(0x03, 0, le32(128)));
			return;
		}
		if (type === 0x01) {
			const port = v.getUint16(6, true);
			const host = new TextDecoder().decode(p.subarray(8));
			const kind = p[5] === 1 ? 'tcp' : 'udp';
			this.connects.push({ id, host, port, kind });
			const st = { id, port, kind, host, sent: 0, limit: this.window ?? 1 << 30, upGranted: this.uploadWindow, upSeen: 0 };
			this.streams.set(id, st);
			if (kind === 'udp') return;
			if (port === 1) return this.close(id, 0x44);
			if (port === 2) return this.close(id, 0x42);
			if (port === 3) return this.close(id, 0x43);
			if (port === 5) return;
			this.send(this.pkt(0x03, id, le32(128)));
			if (port === 19) this.pump(st);
			if (port === 6) {
				this.send(this.pkt(0x02, id, new TextEncoder().encode('220 ready\r\n')));
				this.close(id, 0x02);
			}
			return;
		}
		const st = this.streams.get(id);
		if (!st) return;
		if (type === 0x02) {
			const payload = p.slice(5);
			st.upSeen += payload.length;
			if (st.kind === 'udp') {
				this.send(this.pkt(0x02, id, payload));
				return;
			}
			if (st.port === 7) this.send(this.pkt(0x02, id, payload));
			if (st.port === 4) this.close(id, 0x03);
			return;
		}
		if (type === 0xe2) {
			this.creditPackets++;
			st.limit = Math.max(st.limit, Number(v.getBigUint64(5, true)));
			if (st.port === 19) this.pump(st);
			return;
		}
		if (type === 0x04) this.streams.delete(id);
	}

	// chargen sends only what the client's 0xE2 limit allows, like holyWisp
	pump(st) {
		while (st.sent < this.chargenBytes && st.sent < st.limit) {
			const n = Math.min(16384, this.chargenBytes - st.sent, st.limit - st.sent);
			const chunk = new Uint8Array(n);
			for (let i = 0; i < n; i++) chunk[i] = (st.sent + i) & 0xff;
			st.sent += n;
			this.send(this.pkt(0x02, st.id, chunk));
		}
		if (st.sent >= this.chargenBytes && this.streams.has(st.id)) this.close(st.id, 0x02);
	}

	grantUpload(id, limit) {
		const p = new Uint8Array(13);
		p[0] = 0xe4;
		const v = new DataView(p.buffer);
		v.setUint32(1, id, true);
		v.setBigUint64(5, BigInt(limit), true);
		this.send(p);
	}
}

function le32(n) {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setUint32(0, n >>> 0, true);
	return b;
}

// --- harness --------------------------------------------------------------------------------
function createHarness(relayOpts, hooks = {}) {
	const mem = new GuestMemory(16, 64);
	mem.initTebPeb(0x0040_0000);
	const cpu = new X86Cpu(mem);
	const relay = new FakeRelay(relayOpts);
	const mux = new WispMux(relay.factory(), 'wss://relay.test/');
	const net = new Win32NetEngine({
		async fetch() {
			throw new Error('the HTTP bridge must not run');
		},
		openStream: (h, p, k) => mux.openStream(h, p, k),
	});
	net.setHostHooks(hooks);
	const readArg = (c, index) => mem.readU32((c.esp + 4 + index * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};
	const fakeRet = 0x0040_1234;
	// returns eax, or null when the call parked the thread without returning
	const callRaw = async (fn, args = []) => {
		const savedEsp = cpu.esp;
		for (let i = args.length - 1; i >= 0; i--) cpu.push32(args[i] >>> 0);
		cpu.push32(fakeRet);
		cpu.eip = 0x0077_0000;
		const handled = await net.dispatch('ws2_32.dll', fn, cpu, mem, readArg, returnStdcall);
		assert.equal(handled, true, `expected ws2_32!${fn} to be handled`);
		if (cpu.eip !== fakeRet) {
			cpu.esp = savedEsp;
			return null;
		}
		assert.equal(cpu.esp, savedEsp, `ws2_32!${fn} stack imbalance`);
		return cpu.eax;
	};
	const call = async (fn, args = []) => {
		const r = await callRaw(fn, args);
		assert.notEqual(r, null, `${fn} parked unexpectedly`);
		return r;
	};
	const lastError = () => call('WSAGetLastError');
	const sockaddr = (ip, port) => {
		const sa = mem.heapAlloc(16, true);
		mem.writeU16(sa, AF_INET);
		mem.writeU16(sa + 2, ((port & 0xff) << 8) | (port >>> 8));
		mem.writeU32(sa + 4, ip);
		return sa;
	};
	const ip4 = (a, b, c, d) => (a | (b << 8) | (c << 16) | (d << 24)) >>> 0;
	const resolve = async (name) => {
		const he = await call('gethostbyname', [mem.allocStaticStringA(name)]);
		return mem.readU32(mem.readU32(mem.readU32(he + 12)));
	};
	const setNonBlocking = async (s) => {
		const arg = mem.heapAlloc(4, true);
		mem.writeU32(arg, 1);
		assert.equal(await call('ioctlsocket', [s, FIONBIO, arg]), 0);
	};
	const fdSet = (fds) => {
		const p = mem.heapAlloc(4 + 4 * Math.max(1, fds.length), true);
		mem.writeU32(p, fds.length);
		fds.forEach((fd, i) => mem.writeU32(p + 4 + i * 4, fd));
		return p;
	};
	const readFdSet = (p) => {
		const n = mem.readU32(p);
		const out = [];
		for (let i = 0; i < n; i++) out.push(mem.readU32(p + 4 + i * 4));
		return out;
	};
	const timeval = (ms) => {
		const p = mem.heapAlloc(8, true);
		mem.writeU32(p, Math.floor(ms / 1000));
		mem.writeU32(p + 4, (ms % 1000) * 1000);
		return p;
	};
	const connectTo = async (host, port, { nonBlocking = false } = {}) => {
		const s = await call('socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
		if (nonBlocking) await setNonBlocking(s);
		const r = await call('connect', [s, sockaddr(await resolve(host), port), 16]);
		return { s, r };
	};
	return { mem, cpu, net, mux, relay, call, callRaw, lastError, sockaddr, ip4, resolve, setNonBlocking, fdSet, readFdSet, timeval, connectTo };
}

// --- tests ----------------------------------------------------------------------------------
test('socket(): IPv6, raw and mismatched protocols fail with the Winsock codes', async () => {
	const h = createHarness();
	assert.equal(await h.call('socket', [AF_INET6, SOCK_STREAM, 0]), 0xffff_ffff);
	assert.equal(await h.lastError(), 10047); // WSAEAFNOSUPPORT
	assert.equal(await h.call('socket', [AF_INET, SOCK_RAW, 1]), 0xffff_ffff);
	assert.equal(await h.lastError(), 10013); // WSAEACCES, as for a non-admin raw socket
	assert.equal(await h.call('socket', [AF_INET, SOCK_STREAM, IPPROTO_UDP]), 0xffff_ffff);
	assert.equal(await h.lastError(), 10043); // WSAEPROTONOSUPPORT
	const s = await h.call('WSASocketW', [AF_INET, SOCK_DGRAM, 0, 0, 0, 1]);
	assert.notEqual(s, 0xffff_ffff);
	// a sockaddr_in6 on an IPv4 socket
	const tcp = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	const sa6 = h.mem.heapAlloc(28, true);
	h.mem.writeU16(sa6, AF_INET6);
	h.mem.writeU16(sa6 + 2, 0x5000);
	h.mem.writeU8(sa6 + 23, 1);
	assert.equal(await h.call('connect', [tcp, sa6, 28]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10047);
	// getaddrinfo for a name asked as AF_INET6 has no AAAA answer; literals still parse
	const hints = h.mem.heapAlloc(32, true);
	h.mem.writeU32(hints + 4, AF_INET6);
	const res = h.mem.heapAlloc(4, true);
	assert.equal(await h.call('getaddrinfo', [h.mem.allocStaticStringA('example.test'), h.mem.allocStaticStringA('80'), hints, res]), 11004);
	assert.equal(await h.call('getaddrinfo', [h.mem.allocStaticStringA('::1'), h.mem.allocStaticStringA('80'), hints, res]), 0);
	// no node with AI_PASSIVE is the wildcard address a server binds to
	h.mem.writeU32(hints, 1);
	h.mem.writeU32(hints + 4, AF_INET);
	assert.equal(await h.call('getaddrinfo', [0, h.mem.allocStaticStringA('8080'), hints, res]), 0);
	assert.equal(h.mem.readU32(h.mem.readU32(h.mem.readU32(res) + 0x18) + 4), 0);
	assert.equal(await h.call('getaddrinfo', [h.mem.allocStaticStringA('x.test'), h.mem.allocStaticStringA('nosuchservice'), 0, res]), 10109);
});

test('non-blocking connect: WSAEWOULDBLOCK, writable once the relay confirms, names after connect', async () => {
	const h = createHarness();
	const s = await h.call('socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const name = h.mem.heapAlloc(16, true);
	const nameLen = h.mem.heapAlloc(4, true);
	h.mem.writeU32(nameLen, 16);
	assert.equal(await h.call('getsockname', [s, name, nameLen]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10022); // unbound
	assert.equal(await h.call('getpeername', [s, name, nameLen]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10057);
	await h.setNonBlocking(s);
	assert.equal(await h.call('connect', [s, h.sockaddr(await h.resolve('echo.test'), 7), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10035);
	// still in progress: not writable, a second connect is WSAEALREADY, send is WSAENOTCONN
	const wr = h.fdSet([s]);
	assert.equal(await h.call('select', [0, 0, wr, 0, h.timeval(0)]), 0);
	assert.equal(await h.call('connect', [s, h.sockaddr(await h.resolve('echo.test'), 7), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10037);
	assert.equal(await h.call('send', [s, h.mem.allocStaticStringA('x'), 1, 0]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10057);
	// select with a timeout waits for the confirmation
	const wr2 = h.fdSet([s]);
	assert.equal(await h.call('select', [0, 0, wr2, 0, h.timeval(2000)]), 1);
	assert.deepEqual(h.readFdSet(wr2), [s]);
	assert.equal(await h.call('connect', [s, h.sockaddr(await h.resolve('echo.test'), 7), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10056); // WSAEISCONN
	h.mem.writeU32(nameLen, 16);
	assert.equal(await h.call('getsockname', [s, name, nameLen]), 0);
	assert.equal(h.mem.readU32(name + 4), h.ip4(10, 0, 2, 15));
	assert.ok(((h.mem.readU8(name + 2) << 8) | h.mem.readU8(name + 3)) >= 49152);
	h.mem.writeU32(nameLen, 16);
	assert.equal(await h.call('getpeername', [s, name, nameLen]), 0);
	assert.equal(h.mem.readU16(name + 2), 0x0700);
	assert.equal(h.mux.stats().version, 2);
	assert.equal(h.mux.stats().streamConfirm, true);
});

test('refused, unreachable and silent hosts give WSAECONNREFUSED, WSAEHOSTUNREACH, WSAETIMEDOUT', async () => {
	const h = createHarness();
	for (const [port, err] of [[1, 10061], [2, 10065], [3, 10060]]) {
		const { r } = await h.connectTo('far.test', port);
		assert.equal(r, SOCKET_ERROR, `blocking connect to port ${port}`);
		assert.equal(await h.lastError(), err);
	}
	// non-blocking refusal: exceptfds, SO_ERROR (cleared on read), WSAPoll POLLERR|POLLHUP
	const { s, r } = await h.connectTo('far.test', 1, { nonBlocking: true });
	assert.equal(r, SOCKET_ERROR);
	assert.equal(await h.lastError(), 10035);
	const ex = h.fdSet([s]);
	const wr = h.fdSet([s]);
	assert.equal(await h.call('select', [0, 0, wr, ex, h.timeval(2000)]), 1);
	assert.deepEqual(h.readFdSet(ex), [s]);
	assert.deepEqual(h.readFdSet(wr), []);
	const pfd = h.mem.heapAlloc(8, true);
	h.mem.writeU32(pfd, s);
	h.mem.writeU16(pfd + 4, 0x0010);
	assert.equal(await h.call('WSAPoll', [pfd, 1, 0]), 1);
	assert.equal(h.mem.readU16(pfd + 6) & 0x0003, 0x0003);
	const v = h.mem.heapAlloc(4, true);
	const vl = h.mem.heapAlloc(4, true);
	h.mem.writeU32(vl, 4);
	assert.equal(await h.call('getsockopt', [s, SOL_SOCKET, 0x1007, v, vl]), 0);
	assert.equal(h.mem.readU32(v), 10061);
	h.mem.writeU32(vl, 4);
	assert.equal(await h.call('getsockopt', [s, SOL_SOCKET, 0x1007, v, vl]), 0);
	assert.equal(h.mem.readU32(v), 0);
});

test('reset mid-stream is WSAECONNRESET; a clean close is EOF after the data', async () => {
	const h = createHarness();
	const { s, r } = await h.connectTo('reset.test', 4);
	assert.equal(r, 0);
	assert.equal(await h.call('send', [s, h.mem.allocStaticStringA('hi'), 2, 0]), 2);
	const buf = h.mem.heapAlloc(64, true);
	assert.equal(await h.call('recv', [s, buf, 64, 0]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10054);
	const g = await h.connectTo('greet.test', 6);
	assert.equal(g.r, 0);
	await tick(5);
	assert.equal(await h.call('recv', [g.s, buf, 64, 0]), 11);
	assert.equal(await h.call('recv', [g.s, buf, 64, 0]), 0);
	// recv after shutdown(SD_RECEIVE) is WSAESHUTDOWN, send after SD_SEND likewise
	assert.equal(await h.call('shutdown', [g.s, 2]), 0);
	assert.equal(await h.call('recv', [g.s, buf, 64, 0]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10058);
	assert.equal(await h.call('send', [g.s, buf, 1, 0]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10058);
});

test('SO_REUSEADDR, SO_KEEPALIVE, TCP_NODELAY, SO_RCVTIMEO and defaults round-trip', async () => {
	const h = createHarness();
	const s = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	const one = h.mem.heapAlloc(4, true);
	h.mem.writeU32(one, 1);
	const v = h.mem.heapAlloc(16, true);
	const vl = h.mem.heapAlloc(4, true);
	for (const [level, opt] of [[SOL_SOCKET, 0x0004], [SOL_SOCKET, 0x0008], [IPPROTO_TCP, 0x0001]]) {
		assert.equal(await h.call('setsockopt', [s, level, opt, one, 4]), 0);
		h.mem.writeU32(vl, 4);
		h.mem.writeU32(v, 0);
		assert.equal(await h.call('getsockopt', [s, level, opt, v, vl]), 0);
		assert.equal(h.mem.readU32(v), 1);
	}
	// TCP_NODELAY set through a char (a common pattern) reads back as one byte
	const c = h.mem.heapAlloc(1, true);
	h.mem.writeU8(c, 1);
	assert.equal(await h.call('setsockopt', [s, IPPROTO_TCP, 0x0001, c, 1]), 0);
	h.mem.writeU32(vl, 4);
	assert.equal(await h.call('getsockopt', [s, IPPROTO_TCP, 0x0001, v, vl]), 0);
	assert.equal(h.mem.readU32(vl), 1);
	h.mem.writeU32(vl, 4);
	assert.equal(await h.call('getsockopt', [s, SOL_SOCKET, 0x1008, v, vl]), 0);
	assert.equal(h.mem.readU32(v), SOCK_STREAM);
	h.mem.writeU32(vl, 4);
	assert.equal(await h.call('getsockopt', [s, SOL_SOCKET, 0x1002, v, vl]), 0);
	assert.equal(h.mem.readU32(v), 65536);
	h.mem.writeU32(vl, 0);
	assert.equal(await h.call('getsockopt', [s, SOL_SOCKET, 0x1008, v, vl]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10014);
	// SO_RCVTIMEO bounds a blocking recv on a silent peer
	const { s: q } = await h.connectTo('discard.test', 9);
	const to = h.mem.heapAlloc(4, true);
	h.mem.writeU32(to, 40);
	assert.equal(await h.call('setsockopt', [q, SOL_SOCKET, 0x1006, to, 4]), 0);
	const t0 = Date.now();
	assert.equal(await h.call('recv', [q, v, 16, 0]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10060);
	assert.ok(Date.now() - t0 >= 35);
});

test('non-blocking send stops short under upload credit, then FD_WRITE comes back with credit', async () => {
	const h = createHarness({ uploadWindow: 65536 });
	const { s } = await h.connectTo('discard.test', 9);
	await tick(5);
	const ev = await h.call('WSACreateEvent');
	assert.equal(await h.call('WSAEventSelect', [s, ev, FD_WRITE | FD_READ]), 0);
	const ne = h.mem.heapAlloc(44, true);
	assert.equal(await h.call('WSAEnumNetworkEvents', [s, ev, ne]), 0);
	assert.equal(h.mem.readU32(ne) & FD_WRITE, FD_WRITE);
	const big = h.mem.heapAlloc(512 * 1024, true);
	const first = await h.call('send', [s, big, 512 * 1024, 0]);
	assert.ok(first > 0 && first < 512 * 1024, `partial send, got ${first}`);
	let total = first;
	let blocked = false;
	for (let i = 0; i < 8 && !blocked; i++) {
		const n = await h.call('send', [s, big, 512 * 1024, 0]);
		if (n === SOCKET_ERROR) {
			assert.equal(await h.lastError(), 10035);
			blocked = true;
		} else {
			total += n;
		}
	}
	assert.ok(blocked, 'send reached WSAEWOULDBLOCK');
	// FD_WRITE was reported once and is not re-signalled while the buffer is full: no spinning
	const evArr = h.mem.heapAlloc(4, true);
	h.mem.writeU32(evArr, ev);
	assert.equal(await h.call('WSAWaitForMultipleEvents', [1, evArr, 0, 0, 0]), 0x102);
	const id = h.relay.connects.find((c) => c.port === 9).id;
	h.relay.grantUpload(id, 8 << 20);
	assert.equal(await h.call('WSAWaitForMultipleEvents', [1, evArr, 0, 2000, 0]), 0);
	assert.equal(await h.call('WSAEnumNetworkEvents', [s, ev, ne]), 0);
	assert.equal(h.mem.readU32(ne) & FD_WRITE, FD_WRITE);
	await tick(5);
	assert.equal(h.relay.streams.get(id).upSeen, total);
});

test('select over several sockets returns just the ready ones and honours its timeout', async () => {
	const h = createHarness();
	const a = (await h.connectTo('echo.test', 7)).s;
	const b = (await h.connectTo('echo.test', 7)).s;
	const c = (await h.connectTo('discard.test', 9)).s;
	assert.equal(await h.call('send', [b, h.mem.allocStaticStringA('ping'), 4, 0]), 4);
	const rd = h.fdSet([a, b, c]);
	assert.equal(await h.call('select', [0, rd, 0, 0, h.timeval(2000)]), 1);
	assert.deepEqual(h.readFdSet(rd), [b]);
	const t0 = Date.now();
	const rd2 = h.fdSet([a, c]);
	assert.equal(await h.call('select', [0, rd2, 0, 0, h.timeval(60)]), 0);
	assert.ok(Date.now() - t0 >= 50, 'select slept for its timeout instead of spinning');
	// read and write sets together count each hit
	const rd3 = h.fdSet([b]);
	const wr3 = h.fdSet([a, b, c]);
	assert.equal(await h.call('select', [0, rd3, wr3, 0, h.timeval(0)]), 4);
	assert.equal(await h.call('__WSAFDIsSet', [b, rd3]), 1);
	assert.equal(await h.call('__WSAFDIsSet', [a, rd3]), 0);
	assert.equal(await h.call('select', [0, h.fdSet([0x7777]), 0, 0, h.timeval(0)]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10038);
	assert.equal(await h.call('select', [0, 0, 0, 0, h.timeval(0)]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10022);
});

test('WSAEventSelect: FD_CONNECT, FD_READ and one FD_CLOSE with the right error codes', async () => {
	const h = createHarness();
	const s = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	const ev = await h.call('WSACreateEvent');
	assert.equal(await h.call('WSAEventSelect', [s, ev, FD_CONNECT | FD_READ | FD_WRITE | FD_CLOSE]), 0);
	assert.equal(await h.call('connect', [s, h.sockaddr(await h.resolve('greet.test'), 6), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10035);
	const evArr = h.mem.heapAlloc(4, true);
	h.mem.writeU32(evArr, ev);
	const ne = h.mem.heapAlloc(44, true);
	const seen = [];
	for (let i = 0; i < 6; i++) {
		const w = await h.call('WSAWaitForMultipleEvents', [1, evArr, 0, 500, 0]);
		if (w !== 0) break;
		assert.equal(await h.call('WSAEnumNetworkEvents', [s, ev, ne]), 0);
		const bits = h.mem.readU32(ne);
		seen.push(bits);
		if (bits & FD_CONNECT) assert.equal(h.mem.readU32(ne + 4 + 4 * 4), 0);
		if (bits & FD_READ) {
			const buf = h.mem.heapAlloc(64, true);
			assert.equal(await h.call('recv', [s, buf, 64, 0]), 11);
		}
		if (bits & FD_CLOSE) assert.equal(h.mem.readU32(ne + 4 + 5 * 4), 0);
	}
	const all = seen.reduce((x, y) => x | y, 0);
	assert.equal(all & (FD_CONNECT | FD_READ | FD_CLOSE), FD_CONNECT | FD_READ | FD_CLOSE);
	assert.equal(seen.filter((b) => b & FD_CLOSE).length, 1, 'FD_CLOSE reported once');
	// a refused connect reports FD_CONNECT with WSAECONNREFUSED in iErrorCode[FD_CONNECT_BIT]
	const r = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	const ev2 = await h.call('WSACreateEvent');
	assert.equal(await h.call('WSAEventSelect', [r, ev2, FD_CONNECT]), 0);
	await h.call('connect', [r, h.sockaddr(await h.resolve('far.test'), 1), 16]);
	h.mem.writeU32(evArr, ev2);
	assert.equal(await h.call('WSAWaitForMultipleEvents', [1, evArr, 0, 1000, 0]), 0);
	assert.equal(await h.call('WSAEnumNetworkEvents', [r, ev2, ne]), 0);
	assert.equal(h.mem.readU32(ne), FD_CONNECT);
	assert.equal(h.mem.readU32(ne + 4 + 4 * 4), 10061);
});

test('WSAAsyncSelect posts each event once and re-posts FD_READ after recv leaves data', async () => {
	const posted = [];
	const h = createHarness({}, { postMessage: (hwnd, msg, w, l) => posted.push({ hwnd, msg, w, l }) });
	const s = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	assert.equal(await h.call('WSAAsyncSelect', [s, 0x1234, 0x0401, FD_CONNECT | FD_READ | FD_WRITE | FD_CLOSE]), 0);
	assert.equal(await h.call('connect', [s, h.sockaddr(await h.resolve('echo.test'), 7), 16]), SOCKET_ERROR);
	const events = () => posted.map((p) => p.l & 0xffff);
	const waitForEvents = async (pred, timeoutMs = 500) => {
		const deadline = Date.now() + timeoutMs;
		while (!pred() && Date.now() < deadline) await tick(5);
	};
	await waitForEvents(() => events().includes(FD_CONNECT) && events().includes(FD_WRITE));
	assert.ok(events().includes(FD_CONNECT));
	assert.ok(events().includes(FD_WRITE));
	assert.ok(posted.every((p) => p.hwnd === 0x1234 && p.msg === 0x0401 && p.w === s));
	posted.length = 0;
	assert.equal(await h.call('send', [s, h.mem.allocStaticStringA('abcdef'), 6, 0]), 6);
	await waitForEvents(() => events().includes(FD_READ));
	assert.deepEqual(events(), [FD_READ]);
	// no second FD_READ until the program reads
	await tick(5);
	assert.deepEqual(events(), [FD_READ]);
	const buf = h.mem.heapAlloc(8, true);
	assert.equal(await h.call('recv', [s, buf, 2, 0]), 2);
	assert.deepEqual(events(), [FD_READ, FD_READ], 'data left after recv posts FD_READ again');
	assert.equal(await h.call('recv', [s, buf, 8, 0]), 4);
	assert.equal(events().length, 2);
	// a blocking FIONBIO under WSAAsyncSelect is WSAEINVAL
	const z = h.mem.heapAlloc(4, true);
	assert.equal(await h.call('ioctlsocket', [s, FIONBIO, z]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10022);
});

test('overlapped WSARecv/WSASend: pending, event, WSAGetOverlappedResult, IOCP and completion routine', async () => {
	const iocp = [];
	const h = createHarness({}, { postCompletion: (sock, bytes, ov) => (iocp.push({ sock, bytes, ov }), true) });
	const { s } = await h.connectTo('echo.test', 7);
	const ev = await h.call('WSACreateEvent');
	const ov = h.mem.heapAlloc(20, true);
	h.mem.writeU32(ov + 16, ev);
	const buf = h.mem.heapAlloc(32, true);
	const wsabuf = h.mem.heapAlloc(16, true);
	h.mem.writeU32(wsabuf, 32);
	h.mem.writeU32(wsabuf + 4, buf);
	const got = h.mem.heapAlloc(4, true);
	const flags = h.mem.heapAlloc(4, true);
	assert.equal(await h.call('WSARecv', [s, wsabuf, 1, got, flags, ov, 0]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 997); // WSA_IO_PENDING
	const xfer = h.mem.heapAlloc(4, true);
	assert.equal(await h.call('WSAGetOverlappedResult', [s, ov, xfer, 0, flags]), 0);
	assert.equal(await h.lastError(), 996); // WSA_IO_INCOMPLETE
	// gather send from two buffers
	const sendBufs = h.mem.heapAlloc(16, true);
	h.mem.writeU32(sendBufs, 3);
	h.mem.writeU32(sendBufs + 4, h.mem.allocStaticStringA('abc'));
	h.mem.writeU32(sendBufs + 8, 2);
	h.mem.writeU32(sendBufs + 12, h.mem.allocStaticStringA('de'));
	const sent = h.mem.heapAlloc(4, true);
	const ov2 = h.mem.heapAlloc(20, true);
	assert.equal(await h.call('WSASend', [s, sendBufs, 2, sent, 0, ov2, 0]), 0);
	assert.equal(h.mem.readU32(sent), 5);
	const evArr = h.mem.heapAlloc(4, true);
	h.mem.writeU32(evArr, ev);
	assert.equal(await h.call('WSAWaitForMultipleEvents', [1, evArr, 0, 2000, 0]), 0);
	assert.equal(await h.call('WSAGetOverlappedResult', [s, ov, xfer, 1, flags]), 1);
	assert.equal(h.mem.readU32(xfer), 5);
	assert.equal(new TextDecoder().decode(h.mem.readBytes(buf, 5)), 'abcde');
	assert.ok(iocp.some((c) => c.ov === ov2 && c.bytes === 5));
	assert.ok(iocp.some((c) => c.ov === ov && c.bytes === 5));
	// a completion routine runs at the next alertable wait: mov dword [flagAddr], 1; ret 16
	const flagAddr = h.mem.heapAlloc(4, true);
	const code = h.mem.heapAlloc(16, true);
	h.mem.writeBytes(code, new Uint8Array([0xc7, 0x05, flagAddr & 0xff, (flagAddr >>> 8) & 0xff, (flagAddr >>> 16) & 0xff, flagAddr >>> 24, 1, 0, 0, 0, 0xc2, 0x10, 0x00]));
	const ov3 = h.mem.heapAlloc(20, true);
	assert.equal(await h.call('WSARecv', [s, wsabuf, 1, got, flags, ov3, code]), SOCKET_ERROR);
	assert.equal(await h.call('send', [s, h.mem.allocStaticStringA('zz'), 2, 0]), 2);
	await tick(10);
	assert.equal(h.mem.readU32(flagAddr), 0, 'not before an alertable wait');
	assert.equal(h.net.pendingCompletionRoutines, 1);
	assert.equal(await h.call('WSAWaitForMultipleEvents', [1, evArr, 0, 0, 1]), 0xc0); // WSA_WAIT_IO_COMPLETION
	assert.equal(h.mem.readU32(flagAddr), 1);
});

test('UDP: broadcast needs SO_BROADCAST, multicast reaches members, a short buffer is WSAEMSGSIZE', async () => {
	const h = createHarness();
	const rx = await h.call('socket', [AF_INET, SOCK_DGRAM, IPPROTO_UDP]);
	assert.equal(await h.call('bind', [rx, h.sockaddr(0, 5353), 16]), 0);
	const tx = await h.call('socket', [AF_INET, SOCK_DGRAM, IPPROTO_UDP]);
	const msg = h.mem.allocStaticStringA('hello-broadcast');
	assert.equal(await h.call('sendto', [tx, msg, 15, 0, h.sockaddr(0xffff_ffff, 5353), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10013);
	const one = h.mem.heapAlloc(4, true);
	h.mem.writeU32(one, 1);
	assert.equal(await h.call('setsockopt', [tx, SOL_SOCKET, 0x0020, one, 4]), 0);
	assert.equal(await h.call('sendto', [tx, msg, 15, 0, h.sockaddr(0xffff_ffff, 5353), 16]), 15);
	const avail = h.mem.heapAlloc(4, true);
	assert.equal(await h.call('ioctlsocket', [rx, FIONREAD, avail]), 0);
	assert.equal(h.mem.readU32(avail), 15);
	const small = h.mem.heapAlloc(8, true);
	const from = h.mem.heapAlloc(16, true);
	const fromLen = h.mem.heapAlloc(4, true);
	h.mem.writeU32(fromLen, 16);
	assert.equal(await h.call('recvfrom', [rx, small, 5, 0, from, fromLen]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10040);
	assert.equal(new TextDecoder().decode(h.mem.readBytes(small, 5)), 'hello');
	assert.equal(h.mem.readU32(from + 4), h.ip4(10, 0, 2, 15));
	// multicast reaches only sockets that joined the group
	const mreq = h.mem.heapAlloc(8, true);
	h.mem.writeU32(mreq, h.ip4(239, 255, 255, 250));
	const group = h.sockaddr(h.ip4(239, 255, 255, 250), 5353);
	assert.equal(await h.call('sendto', [tx, msg, 5, 0, group, 16]), 5);
	assert.equal(await h.call('ioctlsocket', [rx, FIONREAD, avail]), 0);
	assert.equal(h.mem.readU32(avail), 0);
	assert.equal(await h.call('setsockopt', [rx, 0, 12, mreq, 8]), 0);
	assert.equal(await h.call('sendto', [tx, msg, 5, 0, group, 16]), 5);
	assert.equal(await h.call('recv', [rx, small, 8, 0]), 5);
	// datagrams over 65507 bytes never go out
	const huge = h.mem.heapAlloc(70000, true);
	assert.equal(await h.call('sendto', [tx, huge, 70000, 0, h.sockaddr(await h.resolve('dns.test'), 53), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10040);
	// relay UDP: recv on a connected UDP socket reads the echoed datagram
	const u = await h.call('socket', [AF_INET, SOCK_DGRAM, 0]);
	assert.equal(await h.call('connect', [u, h.sockaddr(await h.resolve('dns.test'), 53), 16]), 0);
	assert.equal(await h.call('send', [u, msg, 4, 0]), 4);
	assert.equal(await h.call('recv', [u, small, 8, 0]), 4);
	assert.equal(new TextDecoder().decode(h.mem.readBytes(small, 4)), 'hell');
});

test('loopback TCP server: bind, listen, accept, both directions, refused port, address in use', async () => {
	const h = createHarness();
	const srv = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	assert.equal(await h.call('listen', [srv, 5]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10022); // listen before bind
	assert.equal(await h.call('bind', [srv, h.sockaddr(h.ip4(127, 0, 0, 1), 0), 16]), 0);
	assert.equal(await h.call('listen', [srv, 5]), 0);
	const name = h.mem.heapAlloc(16, true);
	const nameLen = h.mem.heapAlloc(4, true);
	h.mem.writeU32(nameLen, 16);
	assert.equal(await h.call('getsockname', [srv, name, nameLen]), 0);
	const port = (h.mem.readU8(name + 2) << 8) | h.mem.readU8(name + 3);
	assert.ok(port >= 49152);
	await h.setNonBlocking(srv);
	assert.equal(await h.call('accept', [srv, 0, 0]), 0xffff_ffff);
	assert.equal(await h.lastError(), 10035);
	const cli = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	assert.equal(await h.call('connect', [cli, h.sockaddr(h.ip4(127, 0, 0, 1), port), 16]), 0);
	const rd = h.fdSet([srv]);
	assert.equal(await h.call('select', [0, rd, 0, 0, h.timeval(0)]), 1);
	const peer = h.mem.heapAlloc(16, true);
	const peerLen = h.mem.heapAlloc(4, true);
	h.mem.writeU32(peerLen, 16);
	const conn = await h.call('accept', [srv, peer, peerLen]);
	assert.notEqual(conn, 0xffff_ffff);
	assert.equal(h.mem.readU32(peer + 4), h.ip4(127, 0, 0, 1));
	assert.equal(await h.call('send', [cli, h.mem.allocStaticStringA('to-server'), 9, 0]), 9);
	const buf = h.mem.heapAlloc(32, true);
	assert.equal(await h.call('recv', [conn, buf, 32, 0]), 9);
	assert.equal(await h.call('send', [conn, h.mem.allocStaticStringA('to-client'), 9, 0]), 9);
	assert.equal(await h.call('recv', [cli, buf, 32, 0]), 9);
	assert.equal(new TextDecoder().decode(h.mem.readBytes(buf, 9)), 'to-client');
	assert.equal(await h.call('closesocket', [conn]), 0);
	assert.equal(await h.call('recv', [cli, buf, 32, 0]), 0);
	// nobody on the port
	const lone = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	assert.equal(await h.call('connect', [lone, h.sockaddr(h.ip4(127, 0, 0, 1), 1), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10061);
	// a second bind to the port needs SO_REUSEADDR
	const dup = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	assert.equal(await h.call('bind', [dup, h.sockaddr(0, port), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10048);
	const one = h.mem.heapAlloc(4, true);
	h.mem.writeU32(one, 1);
	assert.equal(await h.call('setsockopt', [dup, SOL_SOCKET, 0x0004, one, 4]), 0);
	assert.equal(await h.call('bind', [dup, h.sockaddr(0, port), 16]), 0);
	assert.equal(await h.call('bind', [dup, h.sockaddr(0, port), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10022);
	// a foreign address cannot be bound
	const far = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	assert.equal(await h.call('bind', [far, h.sockaddr(h.ip4(8, 8, 8, 8), 0), 16]), SOCKET_ERROR);
	assert.equal(await h.lastError(), 10049);
	// FD_ACCEPT through WSAEventSelect
	const ev = await h.call('WSACreateEvent');
	assert.equal(await h.call('WSAEventSelect', [srv, ev, FD_ACCEPT]), 0);
	const cli2 = await h.call('socket', [AF_INET, SOCK_STREAM, 0]);
	assert.equal(await h.call('connect', [cli2, h.sockaddr(h.ip4(10, 0, 2, 15), port), 16]), 0);
	const ne = h.mem.heapAlloc(44, true);
	assert.equal(await h.call('WSAEnumNetworkEvents', [srv, ev, ne]), 0);
	assert.equal(h.mem.readU32(ne), FD_ACCEPT);
});

test('getservbyname/getservbyport and gethostbyname of the own name', async () => {
	const h = createHarness();
	const se = await h.call('getservbyname', [h.mem.allocStaticStringA('https'), h.mem.allocStaticStringA('tcp')]);
	assert.notEqual(se, 0);
	assert.equal(h.mem.readU16(se + 8), 0xbb01);
	assert.equal(h.mem.readCString(h.mem.readU32(se + 12)), 'tcp');
	const sp = await h.call('getservbyport', [0x3500, 0]);
	assert.equal(h.mem.readCString(h.mem.readU32(sp)), 'domain');
	assert.equal(await h.call('getservbyname', [h.mem.allocStaticStringA('nope'), 0]), 0);
	assert.equal(await h.lastError(), 11004);
	assert.equal(await h.resolve('vibeos'), h.ip4(10, 0, 2, 15));
	assert.equal(await h.resolve('localhost'), h.ip4(127, 0, 0, 1));
});

test('download credit: the client grants 0xE2 as it reads, so a 32 MiB transfer never stalls', async () => {
	const h = createHarness({ chargenBytes: 32 << 20 });
	const { s } = await h.connectTo('chargen.test', 19);
	const buf = h.mem.heapAlloc(65536, true);
	let total = 0;
	let ok = true;
	const t0 = Date.now();
	for (;;) {
		const n = await h.call('recv', [s, buf, 65536, 0]);
		if (n === 0 || n === SOCKET_ERROR) break;
		const first = h.mem.readU8(buf);
		if (first !== (total & 0xff)) ok = false;
		total += n;
	}
	assert.ok(ok, 'bytes arrive in order');
	assert.equal(total, 32 << 20);
	assert.equal(h.relay.window, 4 << 20);
	assert.ok(h.relay.creditPackets >= 24, `grants: ${h.relay.creditPackets}`);
	assert.equal(h.mux.stats().downloadCredit, true);
	assert.ok(Date.now() - t0 < 5000);
});

test('a parked cooperative thread re-runs a blocking recv instead of holding the process', async () => {
	let yields = 0;
	const h = createHarness();
	const { s } = await h.connectTo('echo.test', 7);
	h.net.setHostHooks({ yieldThread: () => (yields++, true), threadId: () => 7 });
	const buf = h.mem.heapAlloc(16, true);
	assert.equal(await h.callRaw('recv', [s, buf, 16, 0]), null);
	assert.equal(await h.callRaw('recv', [s, buf, 16, 0]), null);
	assert.equal(await h.call('send', [s, h.mem.allocStaticStringA('wake'), 4, 0]), 4);
	await tick(5);
	assert.equal(await h.callRaw('recv', [s, buf, 16, 0]), 4);
	assert.ok(yields >= 2);
});

test('waitAnyActiveStream awaits pending connect and ignores already-closed sockets', async () => {
	const streams = [];
	const mem = new GuestMemory(16, 64);
	mem.initTebPeb(0x0040_0000);
	const cpu = new X86Cpu(mem);
	const net = new Win32NetEngine({
		async fetch() { throw new Error('the HTTP bridge must not run'); },
		openStream(host, port, kind) {
			let established = false;
			let closed = false;
			const estWaiters = [];
			const readWaiters = [];
			const wake = (list) => { while (list.length > 0) list.shift()(); };
			const s = {
				kind, host, port,
				get available() { return 0; },
				get closed() { return closed; },
				get closeReason() { return closed ? 0x02 : 0; },
				get established() { return established; },
				get bufferedAmount() { return 0; },
				onReadable: null,
				send() {},
				read() { return null; },
				waitReadable(ms = 0) {
					if (closed) return Promise.resolve();
					return new Promise((r) => {
						const done = () => { if (t) clearTimeout(t); r(); };
						readWaiters.push(done);
						const t = ms > 0 ? setTimeout(done, ms) : null;
					});
				},
				waitEstablished(ms = 0) {
					if (established || closed) return Promise.resolve();
					return new Promise((r) => {
						const done = () => { if (t) clearTimeout(t); r(); };
						estWaiters.push(done);
						const t = ms > 0 ? setTimeout(done, ms) : null;
					});
				},
				waitWritable() { return Promise.resolve(); },
				close() { closed = true; wake(estWaiters); wake(readWaiters); s.onReadable?.(); },
				confirm() { established = true; wake(estWaiters); s.onReadable?.(); },
			};
			streams.push(s);
			return s;
		},
	});
	const readArg = (c, index) => mem.readU32((c.esp + 4 + index * 4) >>> 0);
	const returnStdcall = (c, retVal, argCount) => {
		const retAddr = mem.readU32(c.esp);
		c.esp = (c.esp + 4 + argCount * 4) >>> 0;
		c.eax = retVal >>> 0;
		c.eip = retAddr;
	};
	const call = async (fn, args = []) => {
		for (let i = args.length - 1; i >= 0; i--) cpu.push32(args[i] >>> 0);
		cpu.push32(0x0040_1234);
		cpu.eip = 0x0077_0000;
		assert.equal(await net.dispatch('ws2_32.dll', fn, cpu, mem, readArg, returnStdcall), true);
		return cpu.eax | 0;
	};

	const AF_INET = 2;
	const SOCK_STREAM = 1;
	const IPPROTO_TCP = 6;
	const FIONBIO = 0x8004_667e;

	// Socket 1: connect, establish, then close without closesocket().
	const s1 = await call('socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	const nb = mem.heapAlloc(4, true);
	mem.writeU32(nb, 1);
	await call('ioctlsocket', [s1, FIONBIO, nb]);
	const aiPtr = mem.heapAlloc(4, true);
	await call('getaddrinfo', [mem.allocStaticStringA('first.example'), mem.allocStaticStringA('443'), 0, aiPtr]);
	const sa1 = mem.readU32(mem.readU32(aiPtr) + 0x18);
	assert.equal(await call('connect', [s1, sa1, 16]), -1);
	streams[0].confirm();
	streams[0].close();
	assert.equal(await call('recv', [s1, mem.heapAlloc(8, true), 8, 0]), 0);

	// Socket 2: pending non-blocking connect.
	const s2 = await call('socket', [AF_INET, SOCK_STREAM, IPPROTO_TCP]);
	await call('ioctlsocket', [s2, FIONBIO, nb]);
	await call('getaddrinfo', [mem.allocStaticStringA('second.example'), mem.allocStaticStringA('443'), 0, aiPtr]);
	const sa2 = mem.readU32(mem.readU32(aiPtr) + 0x18);
	assert.equal(await call('connect', [s2, sa2, 16]), -1);
	assert.equal(net.hasActiveStreams(), true);

	// Must actually wait for s2 rather than returning immediately on closed s1.
	const t0 = performance.now();
	setTimeout(() => streams[1].confirm(), 25);
	const woke = await net.waitAnyActiveStream(150);
	const elapsed = performance.now() - t0;
	assert.equal(woke, true);
	assert.ok(elapsed >= 15, `expected waitAnyActiveStream to wait for s2 connect, got ${elapsed}ms`);

	// select(writefds=[s2]) must now report s2 writable.
	const wfds = mem.heapAlloc(68, true);
	mem.writeU32(wfds, 1);
	mem.writeU32(wfds + 4, s2);
	const tv = mem.heapAlloc(8, true);
	assert.equal(await call('select', [0, 0, wfds, 0, tv]), 1);
});
