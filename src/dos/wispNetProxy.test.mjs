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

const { DosMemory } = await import('./memory.ts');
const { Ne2000Nic, NE2000_PCI_IO_BASE } = await import('./ne2000.ts');
const {
	WispNetworkStack,
	GUEST_IP,
	DNS_IP,
	GATEWAY_MAC,
	SYNTHETIC_IP_BASE,
	WISP_CONNECT,
	ipv4Checksum,
	transportChecksum,
} = await import('./wispNet.ts');

const IE2 = 'Mozilla/1.22 (compatible; MSIE 2.0; Windows NT)';

function initNe2000(mem, base) {
	mem.out8(base + 0x00, 0x21);
	mem.out8(base + 0x0e, 0x49);
	mem.out8(base + 0x0c, 0x04);
	mem.out8(base + 0x0d, 0x00);
	mem.out8(base + 0x01, 0x46);
	mem.out8(base + 0x02, 0x80);
	mem.out8(base + 0x03, 0x46);
	mem.out8(base + 0x07, 0xff);
	mem.out8(base + 0x0f, 0x03);
	mem.out8(base + 0x00, 0x61);
	mem.out8(base + 0x07, 0x47);
	mem.out8(base + 0x00, 0x22);
}

function readRx(nic) {
	let page = nic.bnry + 1;
	if (page >= nic.pstop) page = nic.pstart;
	if (page === nic.curr) return null;
	const hdrOff = (page << 8) - 0x4000;
	const nextPage = nic.sram[hdrOff + 1];
	const len = (nic.sram[hdrOff + 2] | (nic.sram[hdrOff + 3] << 8)) - 4;
	const ringStart = (nic.pstart << 8) - 0x4000;
	const ringEnd = (nic.pstop << 8) - 0x4000;
	const out = new Uint8Array(len);
	let src = hdrOff + 4;
	for (let i = 0; i < len; i++) {
		if (src >= ringEnd) src = ringStart;
		out[i] = nic.sram[src++];
	}
	let bnry = nextPage - 1;
	if (bnry < nic.pstart) bnry = nic.pstop - 1;
	nic.bnry = bnry;
	return out;
}

function ipv4Frame(nic, dstIp, proto, l4) {
	const buf = new Uint8Array(34 + l4.length);
	const v = new DataView(buf.buffer);
	buf.set(GATEWAY_MAC, 0);
	buf.set(nic.mac, 6);
	buf[12] = 0x08;
	buf[14] = 0x45;
	v.setUint16(16, 20 + l4.length, false);
	buf[22] = 64;
	buf[23] = proto;
	v.setUint32(26, GUEST_IP, false);
	v.setUint32(30, dstIp >>> 0, false);
	v.setUint16(24, ipv4Checksum(buf, 14, 20), false);
	buf.set(l4, 34);
	return buf;
}

function dnsQuery(nic, name, qtype) {
	const labels = name.split('.').flatMap((l) => [l.length, ...Array.from(l, (c) => c.charCodeAt(0))]);
	const q = Uint8Array.from([0xab, 0xcd, 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, ...labels, 0, 0, qtype, 0, 1]);
	const udp = new Uint8Array(8 + q.length);
	const v = new DataView(udp.buffer);
	v.setUint16(0, 1026, false);
	v.setUint16(2, 53, false);
	v.setUint16(4, udp.length, false);
	udp.set(q, 8);
	return ipv4Frame(nic, DNS_IP, 17, udp);
}

function tcpFrame(nic, dstIp, dstPort, srcPort, seq, ack, flags, window, payload = new Uint8Array(0), mss = 0) {
	const optLen = mss ? 4 : 0;
	const tcp = new Uint8Array(20 + optLen + payload.length);
	const v = new DataView(tcp.buffer);
	v.setUint16(0, srcPort, false);
	v.setUint16(2, dstPort, false);
	v.setUint32(4, seq >>> 0, false);
	v.setUint32(8, ack >>> 0, false);
	tcp[12] = ((20 + optLen) / 4) << 4;
	tcp[13] = flags;
	v.setUint16(14, window, false);
	if (mss) {
		tcp[20] = 2;
		tcp[21] = 4;
		v.setUint16(22, mss, false);
	}
	tcp.set(payload, 20 + optLen);
	v.setUint16(16, transportChecksum(tcp, GUEST_IP, dstIp, 6, 0, tcp.length), false);
	return ipv4Frame(nic, dstIp, 6, tcp);
}

function parseTcp(frame) {
	const v = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
	const hdr = (frame[34 + 12] >>> 4) * 4;
	const len = v.getUint16(16, false) - 20 - hdr;
	return {
		seq: v.getUint32(38, false),
		ack: v.getUint32(42, false),
		flags: frame[47],
		payload: frame.slice(34 + hdr, 34 + hdr + len),
	};
}

function setup(httpFetcher) {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);
	const sockets = [];
	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => {
			const ws = {
				url,
				binaryType: '',
				readyState: 1,
				sent: [],
				onopen: null,
				onmessage: null,
				onerror: null,
				onclose: null,
				send(d) {
					this.sent.push(new Uint8Array(d).slice());
				},
				close() {},
			};
			sockets.push(ws);
			return ws;
		},
		httpFetcher,
	});
	return { nic, stack, sockets };
}

test('synthetic DNS: A queries get 198.18.x.x addresses mapped back to names, AAAA gets no records', () => {
	const { nic, stack, sockets } = setup(async () => {
		throw new Error('no fetch');
	});
	stack.handleGuestFrame(dnsQuery(nic, 'www.google.com', 1));
	const reply = readRx(nic);
	assert.ok(reply);
	const dns = reply.subarray(42);
	assert.equal(dns[0], 0xab, 'transaction id echoed');
	assert.equal(dns[3] & 0x0f, 0, 'NOERROR');
	assert.equal((dns[6] << 8) | dns[7], 1, 'one answer');
	const ip =
		((dns[dns.length - 4] << 24) |
			(dns[dns.length - 3] << 16) |
			(dns[dns.length - 2] << 8) |
			dns[dns.length - 1]) >>>
		0;
	assert.equal(ip, (SYNTHETIC_IP_BASE + 1) >>> 0);
	assert.equal(stack.syntheticHostForIp(ip), 'www.google.com');
	assert.equal(transportChecksum(reply, (10 << 24) | (2 << 8) | 3, GUEST_IP, 17, 34, reply.length - 34), 0);

	stack.handleGuestFrame(dnsQuery(nic, 'www.google.com', 1));
	const again = readRx(nic).subarray(42);
	assert.equal(again[again.length - 1], dns[dns.length - 1], 'same name, same address');

	stack.handleGuestFrame(dnsQuery(nic, 'www.google.com', 28));
	const aaaa = readRx(nic).subarray(42);
	assert.equal((aaaa[6] << 8) | aaaa[7], 0, 'AAAA has no answers');

	stack.handleGuestFrame(dnsQuery(nic, 'wpad', 1));
	const nx = readRx(nic).subarray(42);
	assert.equal(nx[3] & 0x0f, 3, 'single-label names are NXDOMAIN');
	assert.equal(sockets.length, 0, 'no relay traffic for any of these');

	// non-HTTP TCP to a synthetic address goes to the relay by name
	stack.handleGuestFrame(tcpFrame(nic, ip, 443, 1030, 5000, 0, 0x02, 8192));
	assert.equal(sockets.length, 1);
	assert.equal(sockets[0].sent[0][0], WISP_CONNECT);
	assert.equal(new TextDecoder().decode(sockets[0].sent[0].subarray(8)), 'www.google.com');
	stack.close();
});

test('port 80 interception: an HTTP/1.0 request without Host reaches the proxy and the retro rewrite', async () => {
	const fetched = [];
	const { nic, stack, sockets } = setup(async (req) => {
		fetched.push(req);
		return {
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'text/html; charset=utf-8' },
			body: new TextEncoder().encode('<script>x()</script><a href="https://example.test/b">b</a>'),
		};
	});
	stack.handleGuestFrame(dnsQuery(nic, 'example.test', 1));
	readRx(nic);
	const ip = (SYNTHETIC_IP_BASE + 1) >>> 0;

	stack.handleGuestFrame(tcpFrame(nic, ip, 80, 1031, 100, 0, 0x02, 8192, undefined, 1460));
	const synAck = parseTcp(readRx(nic));
	assert.equal(synAck.flags, 0x12);
	const req = new TextEncoder().encode(`GET /a HTTP/1.0\r\nUser-Agent: ${IE2}\r\n\r\n`);
	stack.handleGuestFrame(tcpFrame(nic, ip, 80, 1031, 101, synAck.seq + 1, 0x18, 8192, req));
	await new Promise((r) => setTimeout(r, 10));

	assert.equal(sockets.length, 0, 'intercepted HTTP never opens a relay socket of its own');
	assert.equal(fetched.length, 1);
	assert.equal(fetched[0].url, 'https://example.test/a', 'name recovered from the synthetic address');
	let text = '';
	let fin = false;
	for (let f = readRx(nic); f; f = readRx(nic)) {
		const seg = parseTcp(f);
		text += new TextDecoder('latin1').decode(seg.payload);
		if (seg.flags & 0x01) fin = true;
	}
	assert.ok(fin);
	assert.ok(text.startsWith('HTTP/1.1 200 OK'));
	assert.ok(text.includes('<a href="http://example.test/b">b</a>'));
	assert.equal(text.includes('<script'), false);
	stack.close();
});

test('TCP send window: the stack never overruns the guest window and resends after loss', async () => {
	const big = new Uint8Array(20000).fill(0x41);
	const { nic, stack } = setup(async () => ({
		status: 200,
		statusText: 'OK',
		headers: { 'content-type': 'application/octet-stream' },
		body: big,
	}));
	const ip = (10 << 24) | (2 << 8) | 2; // explicit proxy on 10.0.2.2:8080
	stack.handleGuestFrame(tcpFrame(nic, ip, 8080, 1040, 1000, 0, 0x02, 2920, undefined, 1460));
	const synAck = parseTcp(readRx(nic));
	const base = (synAck.seq + 1) >>> 0;
	const req = new TextEncoder().encode('GET http://bin.test/x HTTP/1.0\r\n\r\n');
	stack.handleGuestFrame(tcpFrame(nic, ip, 8080, 1040, 1001, base, 0x18, 2920, req));
	await new Promise((r) => setTimeout(r, 10));

	const first = [];
	for (let f = readRx(nic); f; f = readRx(nic)) first.push(parseTcp(f));
	const dataSegs = first.filter((s) => s.payload.length > 0);
	const sent = dataSegs.reduce((n, s) => n + s.payload.length, 0);
	assert.equal(sent, 2920, 'exactly one 2920-byte window is in flight');

	// guest acks the first segment only and closes its window: nothing more may be sent
	const afterFirst = (base + dataSegs[0].payload.length) >>> 0;
	stack.handleGuestFrame(tcpFrame(nic, ip, 8080, 1040, 1001 + req.length, afterFirst, 0x10, 0));
	assert.equal(readRx(nic), null, 'zero window stops the sender');

	// window reopens: transmission resumes at the first unsent byte
	stack.handleGuestFrame(tcpFrame(nic, ip, 8080, 1040, 1001 + req.length, afterFirst, 0x10, 2920));
	const resumed = [];
	for (let f = readRx(nic); f; f = readRx(nic)) resumed.push(parseTcp(f));
	assert.ok(resumed.length > 0);
	assert.equal(
		resumed[0].seq,
		(afterFirst + 1460) >>> 0,
		'second segment was still in flight, so the next new byte follows it'
	);

	// three duplicate ACKs for afterFirst: go back and resend from the oldest unacked byte
	for (let i = 0; i < 3; i++) {
		stack.handleGuestFrame(tcpFrame(nic, ip, 8080, 1040, 1001 + req.length, afterFirst, 0x10, 2920));
	}
	const resent = [];
	for (let f = readRx(nic); f; f = readRx(nic)) resent.push(parseTcp(f));
	assert.ok(
		resent.some((s) => s.seq === afterFirst && s.payload.length > 0),
		'fast retransmit from SND.UNA'
	);
	stack.close();
});

function withFakeBroadcastChannel(fn) {
	const prev = globalThis.BroadcastChannel;
	const channelsByName = new Map();
	const messages = [];

	class FakeBroadcastChannel {
		constructor(name) {
			this.name = name;
			this.onmessage = null;
			this.closed = false;
			let set = channelsByName.get(name);
			if (!set) {
				set = new Set();
				channelsByName.set(name, set);
			}
			set.add(this);
		}
		postMessage(data) {
			if (this.closed) return;
			messages.push({ channel: this.name, data });
			const set = channelsByName.get(this.name);
			if (!set) return;
			for (const peer of set) {
				if (peer === this || peer.closed || !peer.onmessage) continue;
				peer.onmessage({ data });
			}
		}
		close() {
			this.closed = true;
			const set = channelsByName.get(this.name);
			if (set) {
				set.delete(this);
				if (set.size === 0) channelsByName.delete(this.name);
			}
		}
	}

	globalThis.BroadcastChannel = FakeBroadcastChannel;
	try {
		return fn(messages);
	} finally {
		if (prev === undefined) delete globalThis.BroadcastChannel;
		else globalThis.BroadcastChannel = prev;
	}
}

function setupGuest(options = {}) {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);
	if (options.guestMac) {
		nic.mac.set(options.guestMac);
	}
	const sockets = [];
	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => {
			const ws = {
				url,
				binaryType: '',
				readyState: 1,
				sent: [],
				onopen: null,
				onmessage: null,
				onerror: null,
				onclose: null,
				send(d) {
					this.sent.push(new Uint8Array(d).slice());
				},
				close() {},
			};
			sockets.push(ws);
			return ws;
		},
		httpFetcher: async () => {
			throw new Error('no fetch');
		},
		...options,
	});
	return { nic, stack, sockets };
}

function arpRequest(srcMac, srcIp, targetIp) {
	const buf = new Uint8Array(42);
	const v = new DataView(buf.buffer);
	buf.set([0xff, 0xff, 0xff, 0xff, 0xff, 0xff], 0);
	buf.set(srcMac, 6);
	buf[12] = 0x08;
	buf[13] = 0x06;
	v.setUint16(14, 1, false);
	v.setUint16(16, 0x0800, false);
	buf[18] = 6;
	buf[19] = 4;
	v.setUint16(20, 1, false);
	buf.set(srcMac, 22);
	v.setUint32(28, srcIp >>> 0, false);
	v.setUint32(38, targetIp >>> 0, false);
	return buf;
}

function ipv4FromTo(srcMac, dstMac, srcIp, dstIp, proto, l4) {
	const buf = new Uint8Array(34 + l4.length);
	const v = new DataView(buf.buffer);
	buf.set(dstMac, 0);
	buf.set(srcMac, 6);
	buf[12] = 0x08;
	buf[14] = 0x45;
	v.setUint16(16, 20 + l4.length, false);
	buf[22] = 64;
	buf[23] = proto;
	v.setUint32(26, srcIp >>> 0, false);
	v.setUint32(30, dstIp >>> 0, false);
	v.setUint16(24, ipv4Checksum(buf, 14, 20), false);
	buf.set(l4, 34);
	return buf;
}

function readDnsAnswerIp(reply) {
	const dns = reply.subarray(42);
	assert.equal(dns[3] & 0x0f, 0, 'NOERROR');
	assert.equal((dns[6] << 8) | dns[7], 1, 'one answer');
	return (
		((dns[dns.length - 4] << 24) |
			(dns[dns.length - 3] << 16) |
			(dns[dns.length - 2] << 8) |
			dns[dns.length - 1]) >>>
		0
	);
}

test('VLAN DNS resolves host.wisp to 10.0.2.2 and peer <name>.wisp to peer 10.0.2.x', () => {
	withFakeBroadcastChannel(() => {
		const ipA = 0x0a00020f; // 10.0.2.15
		const ipB = 0x0a000210; // 10.0.2.16
		const a = setupGuest({ guestIp: ipA, guestName: 'Win95', guestMac: Uint8Array.from([0x52, 0x54, 0x00, 0x00, 0x00, 0x01]) });
		const b = setupGuest({ guestIp: ipB, guestName: 'WinXP', guestMac: Uint8Array.from([0x52, 0x54, 0x00, 0x00, 0x00, 0x02]) });

		for (const name of ['host', 'host.wisp', 'host.local', 'gateway.wisp']) {
			a.stack.handleGuestFrame(dnsQuery(a.nic, name, 1));
			const reply = readRx(a.nic);
			assert.ok(reply, `expected reply for ${name}`);
			assert.equal(readDnsAnswerIp(reply), 0x0a000202, `${name} should resolve to 10.0.2.2`);
		}

		a.stack.handleGuestFrame(dnsQuery(a.nic, 'winxp.wisp', 1));
		assert.equal(readDnsAnswerIp(readRx(a.nic)), ipB, 'peer winxp.wisp resolves to 10.0.2.16');

		b.stack.handleGuestFrame(dnsQuery(b.nic, 'win95.wisp', 1));
		assert.equal(readDnsAnswerIp(readRx(b.nic)), ipA, 'peer win95.wisp resolves to 10.0.2.15');

		assert.equal(a.sockets.length, 0);
		assert.equal(b.sockets.length, 0);
		a.stack.close();
		b.stack.close();
	});
});

test('VLAN peer switching delivers ARP, unique DHCP IP, unicast peer frames, and non-DHCP broadcasts', () => {
	withFakeBroadcastChannel(() => {
		const macA = Uint8Array.from([0x52, 0x54, 0x00, 0x00, 0x00, 0x11]);
		const macB = Uint8Array.from([0x52, 0x54, 0x00, 0x00, 0x00, 0x22]);
		const ipA = 0x0a000211; // 10.0.2.17
		const ipB = 0x0a000212; // 10.0.2.18
		const a = setupGuest({ guestIp: ipA, guestName: 'alpha', guestMac: macA });
		const b = setupGuest({ guestIp: ipB, guestName: 'beta', guestMac: macB });

		// DHCP assigns B's unique guestIp (10.0.2.18).
		const dhcp = new Uint8Array(244);
		dhcp[0] = 1; // BOOTREQUEST
		dhcp[1] = 1;
		dhcp[2] = 6;
		dhcp.set(macB, 28);
		dhcp.set([99, 130, 83, 99, 53, 1, 1, 255], 236);
		const dhcpUdp = new Uint8Array(8 + dhcp.length);
		const dv = new DataView(dhcpUdp.buffer);
		dv.setUint16(0, 68, false);
		dv.setUint16(2, 67, false);
		dv.setUint16(4, dhcpUdp.length, false);
		dhcpUdp.set(dhcp, 8);
		b.stack.handleGuestFrame(ipv4FromTo(macB, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff], 0, 0xffffffff, 17, dhcpUdp));
		const offer = readRx(b.nic);
		assert.ok(offer);
		const offerView = new DataView(offer.buffer, offer.byteOffset, offer.byteLength);
		assert.equal(offerView.getUint32(42 + 16, false), ipB, 'DHCP YIADDR uses configured guestIp');
		assert.equal(readRx(a.nic), null, 'DHCP broadcast does not leak to peer A');

		// ARP WHO-HAS for peer B returns B's MAC.
		a.stack.handleGuestFrame(arpRequest(macA, ipA, ipB));
		const arpReply = readRx(a.nic);
		assert.ok(arpReply);
		assert.deepEqual(Array.from(arpReply.subarray(22, 28)), Array.from(macB), 'ARP SHA is peer B MAC');

		// Unicast UDP frame from A to B is switched over BroadcastChannel and never hits relay.
		const payload = new TextEncoder().encode('hello-peer');
		const udp = new Uint8Array(8 + payload.length);
		const uv = new DataView(udp.buffer);
		uv.setUint16(0, 4000, false);
		uv.setUint16(2, 5000, false);
		uv.setUint16(4, udp.length, false);
		udp.set(payload, 8);
		a.stack.handleGuestFrame(ipv4FromTo(macA, macB, ipA, ipB, 17, udp));
		const rxB = readRx(b.nic);
		assert.ok(rxB, 'peer B receives unicast frame');
		assert.equal(new TextDecoder().decode(rxB.subarray(42, 42 + payload.length)), 'hello-peer');
		assert.equal(a.sockets.length, 0);

		// Non-DHCP broadcast UDP frame from A is delivered to B.
		a.stack.handleGuestFrame(ipv4FromTo(macA, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff], ipA, 0xffffffff, 17, udp));
		const bcastB = readRx(b.nic);
		assert.ok(bcastB, 'peer B receives non-DHCP broadcast frame');
		assert.equal(new TextDecoder().decode(bcastB.subarray(42, 42 + payload.length)), 'hello-peer');

		a.stack.close();
		b.stack.close();
	});
});

test('VLAN dismantle/close unregisters peer and vlanEnabled:false drops traffic', () => {
	withFakeBroadcastChannel((messages) => {
		const macA = Uint8Array.from([0x52, 0x54, 0x00, 0x00, 0x00, 0x31]);
		const macB = Uint8Array.from([0x52, 0x54, 0x00, 0x00, 0x00, 0x32]);
		const macC = Uint8Array.from([0x52, 0x54, 0x00, 0x00, 0x00, 0x33]);
		const ipA = 0x0a000221;
		const ipB = 0x0a000222;
		const ipC = 0x0a000223;
		const a = setupGuest({ guestIp: ipA, guestName: 'nodea', guestMac: macA });
		const b = setupGuest({ guestIp: ipB, guestName: 'nodeb', guestMac: macB });
		const c = setupGuest({ guestIp: ipC, guestName: 'nodec', guestMac: macC, vlanEnabled: false });

		assert.equal(a.stack.getLocalVlanPeers().length, 1, 'dismantled guest C did not join VLAN');
		assert.equal(messages.some((m) => m.data?.type === 'join' && m.data?.name === 'nodec'), false);

		// Frames fed to dismantled guest C are dropped.
		c.stack.handleGuestFrame(dnsQuery(c.nic, 'host.wisp', 1));
		assert.equal(readRx(c.nic), null, 'dismantled guest drops DNS frame');

		// Dismantle B: sends leave, A drops B from peers, DNS and ARP no longer resolve B.
		b.stack.dismantle();
		assert.equal(messages.some((m) => m.data?.type === 'leave'), true, 'dismantle posts leave');
		assert.equal(a.stack.getLocalVlanPeers().length, 0);

		a.stack.handleGuestFrame(dnsQuery(a.nic, 'nodeb.wisp', 1));
		const nx = readRx(a.nic).subarray(42);
		assert.notEqual(
			((nx[nx.length - 4] << 24) | (nx[nx.length - 3] << 16) | (nx[nx.length - 2] << 8) | nx[nx.length - 1]) >>> 0,
			ipB,
			'departed peer no longer resolves to its old VLAN IP'
		);

		a.stack.handleGuestFrame(arpRequest(macA, ipA, ipB));
		assert.equal(readRx(a.nic), null, 'departed peer no longer answers ARP');

		// Frames fed directly after close() are dropped.
		b.stack.handleGuestFrame(dnsQuery(b.nic, 'host.wisp', 1));
		assert.equal(readRx(b.nic), null, 'closed stack drops outbound frames');

		a.stack.close();
		c.stack.close();
	});
});

test('DNS + HTTP/HTTPS proxy flow for google.com across IE 4 (Win95) and IE 6 (WinXP)', async () => {
	const fetched = [];
	const { stack, nic, sockets } = setup(async (req) => {
		fetched.push(req);
		if (req.url === 'https://www.google.com/images/logo.gif') {
			return {
				status: 200,
				statusText: 'OK',
				headers: { 'content-type': 'image/gif' },
				body: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
			};
		}
		if (req.url.startsWith('https://html.duckduckgo.com/html/')) {
			return {
				status: 200,
				statusText: 'OK',
				headers: { 'content-type': 'text/html; charset=utf-8' },
				body: new TextEncoder().encode(
					'<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F">Example</a><a class="result__snippet">Test snippet</a></div>'
				),
			};
		}
		return {
			status: 200,
			statusText: 'OK',
			headers: { 'content-type': 'text/html; charset=utf-8' },
			body: new TextEncoder().encode('<html><body><a href="https://example.com/next">Next</a></body></html>'),
		};
	});

	// 1. DNS lookup for google.com returns synthetic IPv4 without opening a Wisp socket.
	stack.handleGuestFrame(dnsQuery(nic, 'google.com', 1));
	const dnsReply = readRx(nic);
	assert.ok(dnsReply);
	const googleIp = readDnsAnswerIp(dnsReply);
	assert.equal((googleIp >>> 16) & 0xffff, 0xc612, 'google.com resolves inside 198.18.0.0/16');
	assert.equal(sockets.length, 0, 'synthetic DNS should not require a Wisp UDP socket');

	const runGet = async (dstIp, port, rawReq) => {
		const guestPort = 40000 + Math.floor(Math.random() * 10000);
		stack.handleGuestFrame(tcpFrame(nic, dstIp, port, guestPort, 1000, 0, 0x02, 8192));
		const synAck = parseTcp(readRx(nic));
		assert.equal(synAck.flags, 0x12);
		stack.handleGuestFrame(tcpFrame(nic, dstIp, port, guestPort, 1001, (synAck.seq + 1) >>> 0, 0x10, 8192));
		const reqBytes = new TextEncoder().encode(rawReq);
		stack.handleGuestFrame(tcpFrame(nic, dstIp, port, guestPort, 1001, (synAck.seq + 1) >>> 0, 0x18, 8192, reqBytes));
		await new Promise((r) => setImmediate(r));
		await new Promise((r) => setTimeout(r, 10));
		let out = '';
		let ack = (synAck.seq + 1) >>> 0;
		for (let i = 0; i < 10; i++) {
			const f = readRx(nic);
			if (!f) break;
			const seg = parseTcp(f);
			if (seg.payload.length > 0) {
				out += new TextDecoder('latin1').decode(seg.payload);
				ack = (seg.seq + seg.payload.length) >>> 0;
			}
			if (seg.flags & 0x01) ack = (ack + 1) >>> 0;
			stack.handleGuestFrame(tcpFrame(nic, dstIp, port, guestPort, 1001 + reqBytes.length, ack, 0x10, 8192));
		}
		return out;
	};

	// 2. IE 6 on Windows XP requests http://google.com/ -> HTML 3.2 homepage served locally.
	const homeResp = await runGet(
		googleIp,
		80,
		'GET / HTTP/1.1\r\nHost: google.com\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)\r\n\r\n'
	);
	assert.match(homeResp, /^HTTP\/1\.1 200 OK/);
	assert.ok(homeResp.includes('<base href="http://www.google.com/">'));
	assert.ok(homeResp.includes('/images/logo.gif'));
	assert.equal(fetched.length, 0, 'Google homepage uses local retro HTML without upstream fetch');

	// 3. Bare apex logo asset canonicalizes to https://www.google.com/images/logo.gif via httpFetcher.
	const logoResp = await runGet(
		googleIp,
		80,
		'GET /images/logo.gif HTTP/1.0\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 4.01; Windows 95)\r\n\r\n'
	);
	assert.match(logoResp, /^HTTP\/1\.1 200 OK/);
	assert.equal(fetched[0]?.url, 'https://www.google.com/images/logo.gif');
	assert.ok(logoResp.includes('GIF89a'));

	// 4. Google search routes to DuckDuckGo HTML endpoint over HTTPS and rewrites result links to http://.
	const searchResp = await runGet(
		googleIp,
		80,
		'GET /search?q=vibeos HTTP/1.1\r\nHost: www.google.com\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)\r\n\r\n'
	);
	assert.match(searchResp, /^HTTP\/1\.1 200 OK/);
	assert.ok(fetched[1]?.url.startsWith('https://html.duckduckgo.com/html/'));
	assert.ok(searchResp.includes('http://example.com/'));
	assert.equal(searchResp.includes('https://example.com/'), false);

	// 5. Generic site upgrades http:// to https:// and rewrites https:// links back to http://.
	stack.handleGuestFrame(dnsQuery(nic, 'example.com', 1));
	const exampleIp = readDnsAnswerIp(readRx(nic));
	const exResp = await runGet(
		exampleIp,
		80,
		'GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 4.01; Windows 95)\r\n\r\n'
	);
	assert.match(exResp, /^HTTP\/1\.1 200 OK/);
	assert.equal(fetched[2]?.url, 'https://example.com/');
	assert.ok(exResp.includes('href="http://example.com/next"'));

	stack.close();
});

test('VibeRustSession worker and engine wire http-proxy-request to host proxy fetcher', async () => {
	const { readFile } = await import('node:fs/promises');
	const workerSrc = await readFile(new URL('../dom/vibebox/vibeRustWorker.ts', import.meta.url), 'utf8');
	const engineSrc = await readFile(new URL('../dom/vibebox/vibeRustEngine.ts', import.meta.url), 'utf8');
	const protoSrc = await readFile(new URL('../dom/vibebox/vibeRustProtocol.ts', import.meta.url), 'utf8');
	assert.ok(workerSrc.includes('httpFetcher: hostHttpFetch'), 'vibeRustWorker passes hostHttpFetch to WispNetworkStack');
	assert.ok(workerSrc.includes("case 'http-proxy-response':"), 'vibeRustWorker handles http-proxy-response');
	assert.ok(engineSrc.includes("case 'http-proxy-request':"), 'vibeRustEngine handles http-proxy-request');
	assert.ok(engineSrc.includes('__vibeosWispProxyFetch'), 'vibeRustEngine uses __vibeosWispProxyFetch / stompFetch');
	assert.ok(protoSrc.includes("type: 'http-proxy-request'"), 'protocol declares http-proxy-request');
	assert.ok(protoSrc.includes("type: 'http-proxy-response'"), 'protocol declares http-proxy-response');
});

test('Host: *:80 normalization, HTTP/2 redirect statusText + :443 stripping, chunked decoding, and CONNECT tunnel', async () => {
	const fetched = [];
	const { stack, nic, sockets } = setup(async (req) => {
		fetched.push(req);
		if (req.url === 'https://www.google.com/images/logo.gif') {
			return {
				status: 200,
				statusText: '',
				headers: { 'content-type': 'image/gif' },
				body: new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),
			};
		}
		if (req.url === 'https://example.test/redir301') {
			return {
				status: 301,
				statusText: '',
				headers: { location: 'https://www.google.com:443/preferences?hl=en' },
				body: new Uint8Array(0),
			};
		}
		if (req.url === 'https://example.test/redir302') {
			return {
				status: 302,
				statusText: '',
				headers: { location: '//www.google.com:443/ncr' },
				body: new Uint8Array(0),
			};
		}
		if (req.url === 'https://example.test/chunked') {
			return {
				status: 200,
				statusText: 'OK',
				headers: { 'content-type': 'text/plain', 'transfer-encoding': 'chunked' },
				body: new TextEncoder().encode('5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n'),
			};
		}
		if (req.url === 'https://example.test/dechunked') {
			return {
				status: 200,
				statusText: 'OK',
				headers: { 'content-type': 'text/plain', 'transfer-encoding': 'chunked' },
				body: new TextEncoder().encode('already decoded'),
			};
		}
		return { status: 404, statusText: '', headers: {}, body: new Uint8Array(0) };
	});

	const runGet = async (dstIp, port, rawReq) => {
		const guestPort = 41000 + Math.floor(Math.random() * 10000);
		stack.handleGuestFrame(tcpFrame(nic, dstIp, port, guestPort, 1000, 0, 0x02, 8192));
		const synAck = parseTcp(readRx(nic));
		assert.equal(synAck.flags, 0x12);
		stack.handleGuestFrame(tcpFrame(nic, dstIp, port, guestPort, 1001, (synAck.seq + 1) >>> 0, 0x10, 8192));
		const reqBytes = new TextEncoder().encode(rawReq);
		stack.handleGuestFrame(tcpFrame(nic, dstIp, port, guestPort, 1001, (synAck.seq + 1) >>> 0, 0x18, 8192, reqBytes));
		await new Promise((r) => setImmediate(r));
		await new Promise((r) => setTimeout(r, 10));
		let out = '';
		let ack = (synAck.seq + 1) >>> 0;
		for (let i = 0; i < 10; i++) {
			const f = readRx(nic);
			if (!f) break;
			const seg = parseTcp(f);
			if (seg.payload.length > 0) {
				out += new TextDecoder('latin1').decode(seg.payload);
				ack = (seg.seq + seg.payload.length) >>> 0;
			}
			if (seg.flags & 0x01) ack = (ack + 1) >>> 0;
			stack.handleGuestFrame(tcpFrame(nic, dstIp, port, guestPort, 1001 + reqBytes.length, ack, 0x10, 8192));
		}
		return out;
	};

	stack.handleGuestFrame(dnsQuery(nic, 'google.com', 1));
	const googleIp = readDnsAnswerIp(readRx(nic));
	stack.handleGuestFrame(dnsQuery(nic, 'example.test', 1));
	const exampleIp = readDnsAnswerIp(readRx(nic));

	// 1. Host: www.google.com:80 must not turn into https://www.google.com:80/
	const logoResp = await runGet(
		googleIp,
		80,
		'GET /images/logo.gif HTTP/1.0\r\nHost: www.google.com:80\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)\r\n\r\n'
	);
	assert.match(logoResp, /^HTTP\/1\.1 200 OK/);
	assert.equal(fetched[0]?.url, 'https://www.google.com/images/logo.gif');

	// 2. Empty statusText on 301/302 uses standard reason phrases and strips :443 from downgraded Location
	const r301 = await runGet(
		exampleIp,
		80,
		'GET /redir301 HTTP/1.0\r\nHost: example.test\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 5.5; Windows 98)\r\n\r\n'
	);
	assert.match(r301, /^HTTP\/1\.1 301 Moved Permanently/);
	assert.ok(r301.includes('location: http://www.google.com/preferences?hl=en'));
	assert.equal(r301.includes(':443'), false);

	const r302 = await runGet(
		exampleIp,
		80,
		'GET /redir302 HTTP/1.0\r\nHost: example.test\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 8.0; Windows NT 5.1)\r\n\r\n'
	);
	assert.match(r302, /^HTTP\/1\.1 302 Found/);
	assert.ok(r302.includes('location: http://www.google.com/ncr'));
	assert.equal(r302.includes(':443'), false);

	// 3. Raw chunked response body is decoded and Content-Length matches decoded bytes
	const chunked = await runGet(
		exampleIp,
		80,
		'GET /chunked HTTP/1.0\r\nHost: example.test\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 4.01; Windows 95)\r\n\r\n'
	);
	assert.match(chunked, /^HTTP\/1\.1 200 OK/);
	assert.equal(/transfer-encoding:/i.test(chunked), false);
	assert.ok(chunked.includes('Content-Length: 11'));
	assert.ok(chunked.endsWith('\r\n\r\nhello world'));

	// 4. Already-dechunked body with leftover Transfer-Encoding header is left untouched
	const dechunked = await runGet(
		exampleIp,
		80,
		'GET /dechunked HTTP/1.0\r\nHost: example.test\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 4.01; Windows 95)\r\n\r\n'
	);
	assert.ok(dechunked.includes('Content-Length: 15'));
	assert.ok(dechunked.endsWith('\r\n\r\nalready decoded'));

	// 5. Explicit proxy CONNECT www.google.com:443 opens a Wisp TCP tunnel to port 443
	const proxyIp = (10 << 24) | (2 << 8) | 2;
	const connectResp = await runGet(
		proxyIp,
		8080,
		'CONNECT www.google.com:443 HTTP/1.0\r\nHost: www.google.com:443\r\nUser-Agent: Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)\r\n\r\n'
	);
	assert.match(connectResp, /^HTTP\/1\.1 200 Connection Established/);
	assert.equal(sockets.length, 1);
	assert.equal(sockets[0].sent[0][0], WISP_CONNECT);
	assert.equal(new DataView(sockets[0].sent[0].buffer).getUint16(6, true), 443);
	assert.equal(new TextDecoder().decode(sockets[0].sent[0].subarray(8)), 'www.google.com');

	stack.close();
});

test('Windows NCSI DNS and HTTP probes are answered locally', async () => {
	const mem = new DosMemory(1);
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);
	let fetchCalls = 0;
	const stack = new WispNetworkStack(nic, {
		wispUrl: 'wss://relay.test/',
		webSocketFactory: () => {
			throw new Error('NCSI probes must not open a relay socket');
		},
		httpFetcher: async () => {
			fetchCalls++;
			throw new Error('NCSI HTTP probes must not fetch externally');
		},
	});

	// 1. dns.msftncsi.com -> 131.107.255.255 (0x836BFFFF)
	stack.handleGuestFrame(dnsQuery(nic, 'dns.msftncsi.com', 1));
	const dnsReply = readRx(nic);
	assert.ok(dnsReply, 'expected DNS reply for dns.msftncsi.com');
	const dnsView = new DataView(dnsReply.buffer, dnsReply.byteOffset, dnsReply.byteLength);
	const dnsIp = dnsView.getUint32(dnsReply.length - 4, false);
	assert.equal(dnsIp, 0x836bffff);

	// 2. HTTP probes for Vista/7/8.1 (ncsi.txt) and 10/11 (connecttest.txt)
	const runGet = async (dstIp, raw) => {
		const port = 52000 + Math.floor(Math.random() * 5000);
		stack.handleGuestFrame(tcpFrame(nic, dstIp, 80, port, 1000, 0, 0x02, 4096, new Uint8Array(0), 1460));
		const synAck = parseTcp(readRx(nic));
		assert.equal(synAck.flags & 0x12, 0x12);
		const req = new TextEncoder().encode(raw);
		stack.handleGuestFrame(tcpFrame(nic, dstIp, 80, port, 1001, (synAck.seq + 1) >>> 0, 0x18, 4096, req));
		await new Promise((r) => setTimeout(r, 10));
		let out = new Uint8Array(0);
		let nextAck = (synAck.seq + 1) >>> 0;
		for (;;) {
			const f = readRx(nic);
			if (!f) break;
			const seg = parseTcp(f);
			if (seg.payload.length > 0) {
				const merged = new Uint8Array(out.length + seg.payload.length);
				merged.set(out);
				merged.set(seg.payload, out.length);
				out = merged;
				nextAck = (seg.seq + seg.payload.length) >>> 0;
				stack.handleGuestFrame(tcpFrame(nic, dstIp, 80, port, (1001 + req.length) >>> 0, nextAck, 0x10, 4096));
			}
		}
		return new TextDecoder().decode(out);
	};

	const ncsiResp = await runGet(
		SYNTHETIC_IP_BASE + 1,
		'GET /ncsi.txt HTTP/1.1\r\nHost: www.msftncsi.com\r\n\r\n'
	);
	assert.match(ncsiResp, /^HTTP\/1\.1 200 OK/);
	assert.ok(ncsiResp.toLowerCase().includes('content-type: text/plain'));
	assert.ok(ncsiResp.endsWith('\r\n\r\nMicrosoft NCSI'));

	const win10Resp = await runGet(
		SYNTHETIC_IP_BASE + 2,
		'GET /connecttest.txt HTTP/1.1\r\nHost: www.msftconnecttest.com\r\n\r\n'
	);
	assert.match(win10Resp, /^HTTP\/1\.1 200 OK/);
	assert.ok(win10Resp.toLowerCase().includes('content-type: text/plain'));
	assert.ok(win10Resp.endsWith('\r\n\r\nMicrosoft Connect Test'));
	assert.equal(fetchCalls, 0);

	stack.close();
});
