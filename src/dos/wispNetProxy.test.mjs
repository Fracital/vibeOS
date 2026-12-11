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
