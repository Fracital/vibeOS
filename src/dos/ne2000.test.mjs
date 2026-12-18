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
const { Ne2000Nic, NE2000_PCI_IO_BASE, NE2000_ISA_IO_BASE, NE2000_ISR_PRX, NE2000_ISR_PTX, NE2000_ISR_RST } = await import('./ne2000.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');
const {
	WispNetworkStack,
	DEFAULT_WISP_URL,
	HTTP_PROXY_PORT,
	WISP_CONNECT,
	WISP_DATA,
	WISP_CONTINUE,
	WISP_STREAM_TCP,
	WISP_STREAM_UDP,
	GUEST_IP,
	GATEWAY_IP,
	DNS_IP,
	GATEWAY_MAC,
	ipv4Checksum,
	transportChecksum,
} = await import('./wispNet.ts');

function pciAddr(bus, slot, func, offset) {
	return (0x80000000 | ((bus & 0xFF) << 16) | ((slot & 0x1F) << 11) | ((func & 0x07) << 8) | (offset & 0xFC)) >>> 0;
}

function readPci32(mem, bus, slot, func, offset) {
	mem.out32(0xCF8, pciAddr(bus, slot, func, offset));
	return mem.in32(0xCFC);
}

function writePci32(mem, bus, slot, func, offset, val) {
	mem.out32(0xCF8, pciAddr(bus, slot, func, offset));
	mem.out32(0xCFC, val >>> 0);
}

function initNe2000(mem, base) {
	// Stop NIC, select Page 0
	mem.out8(base + 0x00, 0x21);
	mem.out8(base + 0x0E, 0x49); // DCR: 16-bit WTS=1, LS=1, FT1=1
	mem.out8(base + 0x0A, 0x00); // RBCR0
	mem.out8(base + 0x0B, 0x00); // RBCR1
	mem.out8(base + 0x0C, 0x04); // RCR: accept broadcast
	mem.out8(base + 0x0D, 0x00); // TCR: normal
	mem.out8(base + 0x01, 0x46); // PSTART
	mem.out8(base + 0x02, 0x80); // PSTOP
	mem.out8(base + 0x03, 0x46); // BNRY
	mem.out8(base + 0x07, 0xFF); // Clear ISR
	mem.out8(base + 0x0F, 0x03); // IMR: PRX + PTX
	// Page 1: set CURR = 0x47
	mem.out8(base + 0x00, 0x61);
	mem.out8(base + 0x07, 0x47);
	// Page 0: Start NIC
	mem.out8(base + 0x00, 0x22);
}

function readRxFrameFromNic(nic) {
	const pstart = nic.pstart;
	const pstop = nic.pstop;
	let page = nic.bnry + 1;
	if (page >= pstop) page = pstart;
	if (page === nic.curr) return null;

	const hdrOff = (page << 8) - 0x4000;
	const rsr = nic.sram[hdrOff];
	const nextPage = nic.sram[hdrOff + 1];
	const totalLen = nic.sram[hdrOff + 2] | (nic.sram[hdrOff + 3] << 8);
	const payloadLen = totalLen - 4;

	const ringStart = (pstart << 8) - 0x4000;
	const ringEnd = (pstop << 8) - 0x4000;
	const out = new Uint8Array(payloadLen);
	let src = hdrOff + 4;
	for (let i = 0; i < payloadLen; i++) {
		if (src >= ringEnd) src = ringStart;
		out[i] = nic.sram[src++];
	}

	let newBnry = nextPage - 1;
	if (newBnry < pstart) newBnry = pstop - 1;
	nic.bnry = newBnry;
	return { rsr, nextPage, totalLen, frame: out };
}

class MockWebSocket {
	constructor(url) {
		this.url = url;
		this.binaryType = '';
		this.readyState = 1; // OPEN
		this.onopen = null;
		this.onmessage = null;
		this.onerror = null;
		this.onclose = null;
		this.sent = [];
		this.closed = false;
	}
	send(data) {
		const view = data instanceof Uint8Array ? data : new Uint8Array(data);
		this.sent.push(view.slice());
	}
	close() {
		this.closed = true;
		this.readyState = 3;
	}
	emitMessage(bytes) {
		if (this.onmessage) {
			const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
			this.onmessage({ data: ab });
		}
	}
}

function buildIpv4Frame(srcMac, dstMac, srcIp, dstIp, proto, l4Bytes) {
	const totalIpLen = 20 + l4Bytes.length;
	const buf = new Uint8Array(14 + totalIpLen);
	const view = new DataView(buf.buffer);
	buf.set(dstMac, 0);
	buf.set(srcMac, 6);
	buf[12] = 0x08;
	buf[13] = 0x00;
	buf[14] = 0x45;
	view.setUint16(16, totalIpLen, false);
	view.setUint16(18, 0x1234, false);
	view.setUint16(20, 0x4000, false);
	buf[22] = 64;
	buf[23] = proto;
	view.setUint32(26, srcIp >>> 0, false);
	view.setUint32(30, dstIp >>> 0, false);
	view.setUint16(24, ipv4Checksum(buf, 14, 20), false);
	buf.set(l4Bytes, 34);
	return buf;
}

test('PCI 00:03.0 enumerates Realtek RTL8029AS (10EC:8029), BAR0 0xC101 (32B), IRQ 11, and relocates cleanly', () => {
	const machine = new VibeDosMachine({ memoryMb: 4 });
	const mem = machine.memory;

	const id = readPci32(mem, 0, 3, 0, 0x00);
	assert.equal(id & 0xFFFF, 0x10EC, 'Vendor ID should be Realtek 0x10EC');
	assert.equal((id >>> 16) & 0xFFFF, 0x8029, 'Device ID should be RTL8029AS 0x8029');

	const classReg = readPci32(mem, 0, 3, 0, 0x08);
	assert.equal((classReg >>> 24) & 0xFF, 0x02, 'Class code should be Network (0x02)');
	assert.equal((classReg >>> 16) & 0xFF, 0x00, 'Subclass should be Ethernet (0x00)');

	const bar0 = readPci32(mem, 0, 3, 0, 0x10);
	assert.equal(bar0, 0xC101, 'BAR0 should default to I/O 0xC101');

	// Probe BAR0 size
	writePci32(mem, 0, 3, 0, 0x10, 0xFFFFFFFF);
	const barMask = readPci32(mem, 0, 3, 0, 0x10);
	assert.equal((barMask & ~1) >>> 0, 0xFFFFFFE0, 'BAR0 size mask should decode 32 bytes');
	assert.equal(barMask & 1, 1, 'BAR0 should be an I/O BAR');

	// Relocate BAR0 to 0xD400
	writePci32(mem, 0, 3, 0, 0x10, 0xD401);
	assert.equal(readPci32(mem, 0, 3, 0, 0x10), 0xD401);
	assert.equal(machine.nic.pciIoBase, 0xD400);

	// Verify RTL8029AS ID readable at relocated PCI BAR0
	mem.out8(0xD400, 0x21);
	assert.equal(mem.in8(0xD40A), 0x50);
	assert.equal(mem.in8(0xD40B), 0x43);

	const irqReg = readPci32(mem, 0, 3, 0, 0x3C);
	assert.equal(irqReg & 0xFF, 11, 'Interrupt Line should be IRQ 11');
	assert.equal((irqReg >>> 8) & 0xFF, 1, 'Interrupt Pin should be INTA# (1)');
});

test('DP8390 PROM MAC read (doubled 16-bit), Reset Port, and TX/RX ring DMA + IRQ 11 + coalescing', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);

	// Reset port 0x1F sets ISR.RST on both PCI and legacy ISA bases
	mem.in8(NE2000_ISA_IO_BASE + 0x1F);
	assert.equal((mem.in8(NE2000_ISA_IO_BASE + 0x07) & NE2000_ISR_RST) !== 0, true);

	// Read 32-byte doubled PROM via 16-bit Remote DMA from PCI BAR0 (0xC100)
	const base = NE2000_PCI_IO_BASE;
	mem.out8(base + 0x00, 0x21); // STP, Page 0
	mem.out8(base + 0x0E, 0x49); // DCR WTS=1
	mem.out8(base + 0x08, 0x00); // RSAR0 = 0
	mem.out8(base + 0x09, 0x00); // RSAR1 = 0
	mem.out8(base + 0x0A, 0x20); // RBCR0 = 32
	mem.out8(base + 0x0B, 0x00); // RBCR1 = 0
	mem.out8(base + 0x00, 0x0A); // STA + Remote Read

	const words = [];
	for (let i = 0; i < 16; i++) {
		words.push(mem.in16(base + 0x10));
	}
	assert.deepEqual(
		words.slice(0, 6).map((w) => w & 0xFF),
		[0x52, 0x54, 0x00, 0x12, 0x34, 0x56],
		'Low bytes of doubled PROM words should equal MAC 52:54:00:12:34:56'
	);
	assert.deepEqual(
		words.slice(0, 6).map((w) => (w >>> 8) & 0xFF),
		[0x52, 0x54, 0x00, 0x12, 0x34, 0x56],
		'High bytes of doubled PROM words should equal MAC 52:54:00:12:34:56'
	);
	assert.equal(words[14], 0x5757, 'PROM word 14 should be 0x5757 NE2000 signature');
	assert.equal(words[15], 0x5757, 'PROM word 15 should be 0x5757 NE2000 signature');

	// TX test: write a 64-byte frame to SRAM 0x4000 via Remote DMA and trigger CR.TXP
	initNe2000(mem, base);
	let txCaptured = null;
	nic.onTxFrame = (f) => {
		txCaptured = f.slice();
	};

	const txPayload = new Uint8Array(64);
	for (let i = 0; i < 64; i++) txPayload[i] = (0xA0 + i) & 0xFF;

	mem.out8(base + 0x08, 0x00); // RSAR0
	mem.out8(base + 0x09, 0x40); // RSAR1 = 0x4000
	mem.out8(base + 0x0A, 64); // RBCR0
	mem.out8(base + 0x0B, 0x00); // RBCR1
	mem.out8(base + 0x00, 0x12); // STA + Remote Write
	for (let i = 0; i < 64; i += 2) {
		mem.out16(base + 0x10, txPayload[i] | (txPayload[i + 1] << 8));
	}
	mem.out8(base + 0x04, 0x40); // TPSR
	mem.out8(base + 0x05, 64); // TBCR0
	mem.out8(base + 0x06, 0x00); // TBCR1
	mem.picSlave.irr = 0;
	mem.picMaster.irr = 0;
	mem.out8(base + 0x00, 0x26); // STA + TXP + Abort DMA

	assert.ok(txCaptured, 'onTxFrame should fire on CR.TXP');
	assert.deepEqual(Array.from(txCaptured), Array.from(txPayload));
	assert.equal((mem.in8(base + 0x07) & NE2000_ISR_PTX) !== 0, true, 'ISR.PTX should be set');
	assert.equal((mem.picSlave.irr & (1 << 3)) !== 0, true, 'IRQ 11 (slave bit 3) should be raised on TX');
	assert.equal((mem.picMaster.irr & (1 << 2)) !== 0, true, 'Cascade IRQ 2 should be raised on master PIC');

	// Clear ISR and test coalesced RX burst
	mem.out8(base + 0x07, 0x7F);
	mem.picSlave.irr = 0;
	mem.picMaster.irr = 0;
	let rxIrqCount = 0;
	nic.onRxIrq = () => {
		rxIrqCount++;
	};

	const f1 = new Uint8Array(60).fill(0x11);
	const f2 = new Uint8Array(60).fill(0x22);
	assert.equal(nic.receiveFrame(f1, true), true);
	assert.equal(nic.receiveFrame(f2, true), true);
	assert.equal(rxIrqCount, 0, 'Coalesced RX burst must not raise IRQ before flushRxIrq');
	assert.equal(mem.picSlave.irr & (1 << 3), 0);

	nic.flushRxIrq();
	assert.equal(rxIrqCount, 1, 'flushRxIrq should raise IRQ 11 exactly once for the burst');
	assert.equal((mem.in8(base + 0x07) & NE2000_ISR_PRX) !== 0, true);
	assert.equal((mem.picSlave.irr & (1 << 3)) !== 0, true);

	const r1 = readRxFrameFromNic(nic);
	const r2 = readRxFrameFromNic(nic);
	assert.ok(r1 && r2);
	assert.equal(r1.rsr, 0x01);
	assert.equal(r1.frame[0], 0x11);
	assert.equal(r2.frame[0], 0x22);
});

test('WispNetworkStack: ARP reply for gateway/DNS and ICMP Echo Reply', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);

	const sockets = [];
	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => {
			const ws = new MockWebSocket(url);
			sockets.push(ws);
			return ws;
		},
	});

	// Build ARP request for 10.0.2.2
	const arpReq = new Uint8Array(42);
	const v = new DataView(arpReq.buffer);
	arpReq.fill(0xFF, 0, 6);
	arpReq.set(nic.mac, 6);
	arpReq[12] = 0x08; arpReq[13] = 0x06;
	v.setUint16(14, 1, false); // HTYPE
	v.setUint16(16, 0x0800, false); // PTYPE
	arpReq[18] = 6; arpReq[19] = 4;
	v.setUint16(20, 1, false); // OPER = Request
	arpReq.set(nic.mac, 22);
	v.setUint32(28, GUEST_IP, false);
	v.setUint32(38, GATEWAY_IP, false);

	stack.handleGuestFrame(arpReq);
	const rx = readRxFrameFromNic(nic);
	assert.ok(rx, 'ARP reply should be injected into NIC RX ring');
	const rv = new DataView(rx.frame.buffer, rx.frame.byteOffset, rx.frame.byteLength);
	assert.equal(rv.getUint16(12, false), 0x0806);
	assert.equal(rv.getUint16(20, false), 2, 'ARP opcode should be Reply (2)');
	assert.deepEqual(Array.from(rx.frame.subarray(22, 28)), Array.from(GATEWAY_MAC));
	assert.equal(rv.getUint32(28, false), GATEWAY_IP);
	assert.equal(rv.getUint32(38, false), GUEST_IP);
	assert.equal(sockets.length, 0, 'Local ARP must not open a WebSocket');

	// ICMP Echo Request to 10.0.2.3
	const icmp = new Uint8Array(12);
	icmp[0] = 8; // Echo Request
	icmp[4] = 0x12; icmp[5] = 0x34; // ID
	icmp[6] = 0x00; icmp[7] = 0x01; // Seq
	icmp[8] = 0x41; icmp[9] = 0x42; icmp[10] = 0x43; icmp[11] = 0x44;
	const pingFrame = buildIpv4Frame(nic.mac, GATEWAY_MAC, GUEST_IP, DNS_IP, 1, icmp);
	stack.handleGuestFrame(pingFrame);

	const pingRx = readRxFrameFromNic(nic);
	assert.ok(pingRx, 'ICMP Echo Reply should be injected');
	assert.equal(pingRx.frame[34], 0, 'ICMP type should be Echo Reply (0)');
	assert.equal(pingRx.frame[42], 0x41);
	assert.equal(ipv4Checksum(pingRx.frame, 14, 20), 0, 'IPv4 header checksum must verify to 0');

	stack.close();
});

test('WispNetworkStack: DHCP DISCOVER -> OFFER and REQUEST -> ACK lease', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);

	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => new MockWebSocket(url),
	});

	function makeDhcpFrame(msgType, xid) {
		const dhcp = new Uint8Array(244);
		const dv = new DataView(dhcp.buffer);
		dhcp[0] = 1; // BOOTREQUEST
		dhcp[1] = 1; // Ethernet
		dhcp[2] = 6; // HLEN
		dv.setUint32(4, xid, false);
		dhcp.set(nic.mac, 28);
		dhcp[236] = 99; dhcp[237] = 130; dhcp[238] = 83; dhcp[239] = 99;
		dhcp[240] = 53; dhcp[241] = 1; dhcp[242] = msgType;
		dhcp[243] = 255;

		const udp = new Uint8Array(8 + dhcp.length);
		const uv = new DataView(udp.buffer);
		uv.setUint16(0, 68, false);
		uv.setUint16(2, 67, false);
		uv.setUint16(4, udp.length, false);
		udp.set(dhcp, 8);
		return buildIpv4Frame(nic.mac, new Uint8Array(6).fill(0xFF), 0, 0xFFFFFFFF, 17, udp);
	}

	// DISCOVER -> OFFER
	stack.handleGuestFrame(makeDhcpFrame(1, 0xCAFEBABE));
	const offerRx = readRxFrameFromNic(nic);
	assert.ok(offerRx, 'DHCP OFFER should be delivered');
	const ov = new DataView(offerRx.frame.buffer, offerRx.frame.byteOffset, offerRx.frame.byteLength);
	assert.equal(ipv4Checksum(offerRx.frame, 14, 20), 0);
	const udpLen = ov.getUint16(38, false);
	assert.equal(transportChecksum(offerRx.frame, GATEWAY_IP, 0xFFFFFFFF, 17, 34, udpLen), 0);
	assert.equal(ov.getUint32(42 + 4, false), 0xCAFEBABE, 'XID must match');
	assert.equal(ov.getUint32(42 + 16, false), GUEST_IP, 'YIADDR must be 10.0.2.15');
	assert.equal(offerRx.frame[42 + 240], 53);
	assert.equal(offerRx.frame[42 + 242], 2, 'Option 53 must be OFFER (2)');

	// REQUEST -> ACK
	stack.handleGuestFrame(makeDhcpFrame(3, 0xCAFEBABE));
	const ackRx = readRxFrameFromNic(nic);
	assert.ok(ackRx, 'DHCP ACK should be delivered');
	const av = new DataView(ackRx.frame.buffer, ackRx.frame.byteOffset, ackRx.frame.byteLength);
	assert.equal(av.getUint32(42 + 16, false), GUEST_IP, 'ACK YIADDR must be 10.0.2.15');
	assert.equal(ackRx.frame[42 + 242], 5, 'Option 53 must be ACK (5)');

	stack.close();
});

test('WispNetworkStack: DNS over Wisp UDP + TTL cache hit avoids second Wisp round-trip', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);

	let mockWs = null;
	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => {
			mockWs = new MockWebSocket(url);
			return mockWs;
		},
		syntheticDns: false,
	});

	function makeDnsQueryFrame(txid, srcPort) {
		// Query for "example.com" A (type 1, class 1)
		const q = new Uint8Array([
			(txid >>> 8) & 0xFF, txid & 0xFF,
			0x01, 0x00, // standard query, RD=1
			0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
			7, 0x65, 0x78, 0x61, 0x6D, 0x70, 0x6C, 0x65,
			3, 0x63, 0x6F, 0x6D, 0x00,
			0x00, 0x01, 0x00, 0x01,
		]);
		const udp = new Uint8Array(8 + q.length);
		const uv = new DataView(udp.buffer);
		uv.setUint16(0, srcPort, false);
		uv.setUint16(2, 53, false);
		uv.setUint16(4, udp.length, false);
		udp.set(q, 8);
		return buildIpv4Frame(nic.mac, GATEWAY_MAC, GUEST_IP, DNS_IP, 17, udp);
	}

	stack.handleGuestFrame(makeDnsQueryFrame(0x1122, 50001));
	assert.ok(mockWs, 'DNS cache miss should open Wisp WebSocket');
	assert.equal(mockWs.binaryType, 'arraybuffer');
	assert.equal(mockWs.sent.length, 2, 'Should send Wisp CONNECT (UDP) + Wisp DATA');
	assert.equal(mockWs.sent[0][0], WISP_CONNECT);
	assert.equal(mockWs.sent[0][5], WISP_STREAM_UDP);
	const connectView = new DataView(mockWs.sent[0].buffer);
	const streamId = connectView.getUint32(1, true);
	assert.equal(connectView.getUint16(6, true), 53);
	const host = new TextDecoder().decode(mockWs.sent[0].subarray(8));
	assert.equal(host, '1.1.1.1', 'DNS to 10.0.2.3 should forward to 1.1.1.1:53');

	// Simulate Wisp UDP DNS response with TTL=120s and A record 93.184.216.34
	const dnsResp = new Uint8Array([
		0x11, 0x22, // txid
		0x81, 0x80, // standard response, no error
		0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
		7, 0x65, 0x78, 0x61, 0x6D, 0x70, 0x6C, 0x65,
		3, 0x63, 0x6F, 0x6D, 0x00,
		0x00, 0x01, 0x00, 0x01,
		// Answer: pointer 0xC00C, type A, class IN, TTL 120, RDLEN 4, 93.184.216.34
		0xC0, 0x0C, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x78, 0x00, 0x04, 93, 184, 216, 34,
	]);
	const wispResp = new Uint8Array(5 + dnsResp.length);
	wispResp[0] = WISP_DATA;
	new DataView(wispResp.buffer).setUint32(1, streamId, true);
	wispResp.set(dnsResp, 5);
	mockWs.emitMessage(wispResp);

	const rx1 = readRxFrameFromNic(nic);
	assert.ok(rx1, 'First DNS response should be delivered to guest');
	assert.equal(stack.dnsCacheSize, 1, 'DNS response should be cached');

	// Second query for same hostname with different txid (0x3344): must hit cache locally!
	const sentBefore = mockWs.sent.length;
	stack.handleGuestFrame(makeDnsQueryFrame(0x3344, 50002));
	assert.equal(mockWs.sent.length, sentBefore, 'DNS cache hit must send 0 Wisp packets');
	const rx2 = readRxFrameFromNic(nic);
	assert.ok(rx2, 'Cached DNS response should be delivered immediately');
	assert.equal(rx2.frame[42], 0x33, 'Cached DNS txid high byte must be patched');
	assert.equal(rx2.frame[43], 0x44, 'Cached DNS txid low byte must be patched');
	assert.equal(rx2.frame[42 + dnsResp.length - 4], 93);

	stack.close();
});

test('WispNetworkStack: TCP SYN -> Wisp CONNECT, CONTINUE flow control, and coalesced multi-segment Wisp DATA checksums', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);

	let mockWs = null;
	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => {
			mockWs = new MockWebSocket(url);
			return mockWs;
		},
		interceptHttp: false,
	});

	const remoteIp = 0x5DB8D822; // 93.184.216.34
	const guestPort = 49152;
	const remotePort = 80;

	function makeTcpFrame(seq, ack, flags, payload = new Uint8Array(0)) {
		const tcp = new Uint8Array(20 + payload.length);
		const tv = new DataView(tcp.buffer);
		tv.setUint16(0, guestPort, false);
		tv.setUint16(2, remotePort, false);
		tv.setUint32(4, seq >>> 0, false);
		tv.setUint32(8, ack >>> 0, false);
		tcp[12] = 0x50;
		tcp[13] = flags;
		tv.setUint16(14, 65535, false);
		tcp.set(payload, 20);
		return buildIpv4Frame(nic.mac, GATEWAY_MAC, GUEST_IP, remoteIp, 6, tcp);
	}

	// 1. Guest sends SYN
	stack.handleGuestFrame(makeTcpFrame(1000, 0, 0x02));
	assert.ok(mockWs);
	assert.equal(mockWs.sent.length, 1);
	assert.equal(mockWs.sent[0][0], WISP_CONNECT);
	assert.equal(mockWs.sent[0][5], WISP_STREAM_TCP);
	const cView = new DataView(mockWs.sent[0].buffer);
	const streamId = cView.getUint32(1, true);
	assert.equal(cView.getUint16(6, true), 80);
	assert.equal(new TextDecoder().decode(mockWs.sent[0].subarray(8)), '93.184.216.34');

	// Verify SYN+ACK with MSS=1460, window=65535, and valid checksums
	const synAckRx = readRxFrameFromNic(nic);
	assert.ok(synAckRx, 'SYN+ACK should be injected');
	const sv = new DataView(synAckRx.frame.buffer, synAckRx.frame.byteOffset, synAckRx.frame.byteLength);
	assert.equal(ipv4Checksum(synAckRx.frame, 14, 20), 0, 'SYN+ACK IPv4 checksum must be valid');
	const synAckIpLen = sv.getUint16(16, false);
	assert.equal(transportChecksum(synAckRx.frame, remoteIp, GUEST_IP, 6, 34, synAckIpLen - 20), 0, 'SYN+ACK TCP checksum must be valid');
	assert.equal(synAckRx.frame[34 + 13], 0x12, 'Flags must be SYN|ACK');
	assert.equal(sv.getUint16(34 + 14, false), 65535, 'TCP window must be 65535');
	assert.equal(sv.getUint16(34 + 22, false), 1460, 'MSS option must be 1460');
	const hostAckBase = (sv.getUint32(34 + 4, false) + 1) >>> 0;
	assert.equal(sv.getUint32(34 + 8, false), 1001, 'ACK must equal guest SYN seq + 1');

	// 2. Test Wisp CONTINUE flow-control credit: set stream credit to 1, send 2 guest TCP chunks
	const cont1 = new Uint8Array(9);
	cont1[0] = WISP_CONTINUE;
	new DataView(cont1.buffer).setUint32(1, streamId, true);
	new DataView(cont1.buffer).setUint32(5, 1, true);
	mockWs.emitMessage(cont1);

	const req1 = new TextEncoder().encode('GET / ');
	const req2 = new TextEncoder().encode('HTTP/1.0\r\n\r\n');
	stack.handleGuestFrame(makeTcpFrame(1001, hostAckBase, 0x18, req1));
	stack.handleGuestFrame(makeTcpFrame(1001 + req1.length, hostAckBase, 0x18, req2));
	// Only 1 DATA packet should be sent so far (second is queued awaiting CONTINUE)
	assert.equal(mockWs.sent.length, 2, 'Second chunk should wait for Wisp CONTINUE credit');
	assert.equal(mockWs.sent[1][0], WISP_DATA);

	// Drain ACKs from NIC ring
	assert.ok(readRxFrameFromNic(nic));
	assert.ok(readRxFrameFromNic(nic));

	// Send CONTINUE with credit=4 -> queued chunk flushes immediately
	const cont2 = new Uint8Array(9);
	cont2[0] = WISP_CONTINUE;
	new DataView(cont2.buffer).setUint32(1, streamId, true);
	new DataView(cont2.buffer).setUint32(5, 4, true);
	mockWs.emitMessage(cont2);
	assert.equal(mockWs.sent.length, 3, 'Queued Wisp DATA should flush on CONTINUE');
	assert.equal(new TextDecoder().decode(mockWs.sent[2].subarray(5)), 'HTTP/1.0\r\n\r\n');

	// 3. Incoming Wisp DATA > 1460 bytes (2000 bytes -> 2 coalesced TCP segments: 1460 + 540)
	mem.out8(NE2000_PCI_IO_BASE + 0x07, 0x7F);
	let rxIrqs = 0;
	nic.onRxIrq = () => {
		rxIrqs++;
	};
	const bigPayload = new Uint8Array(2000);
	for (let i = 0; i < bigPayload.length; i++) bigPayload[i] = i & 0xFF;
	const wispIn = new Uint8Array(5 + bigPayload.length);
	wispIn[0] = WISP_DATA;
	new DataView(wispIn.buffer).setUint32(1, streamId, true);
	wispIn.set(bigPayload, 5);
	mockWs.emitMessage(wispIn);

	assert.equal(rxIrqs, 1, 'Multi-segment Wisp DATA burst should coalesce into a single IRQ 11');

	const seg1 = readRxFrameFromNic(nic);
	const seg2 = readRxFrameFromNic(nic);
	assert.ok(seg1 && seg2, '2000-byte payload should split into 2 TCP segments');

	const v1 = new DataView(seg1.frame.buffer, seg1.frame.byteOffset, seg1.frame.byteLength);
	const v2 = new DataView(seg2.frame.buffer, seg2.frame.byteOffset, seg2.frame.byteLength);
	assert.equal(ipv4Checksum(seg1.frame, 14, 20), 0, 'Segment 1 IPv4 checksum must verify');
	assert.equal(transportChecksum(seg1.frame, remoteIp, GUEST_IP, 6, 34, v1.getUint16(16, false) - 20), 0, 'Segment 1 TCP checksum must verify');
	assert.equal(v1.getUint16(16, false) - 40, 1460, 'Segment 1 payload must be 1460 bytes');

	assert.equal(ipv4Checksum(seg2.frame, 14, 20), 0, 'Segment 2 IPv4 checksum must verify');
	assert.equal(transportChecksum(seg2.frame, remoteIp, GUEST_IP, 6, 34, v2.getUint16(16, false) - 20), 0, 'Segment 2 TCP checksum must verify');
	assert.equal(v2.getUint16(16, false) - 40, 540, 'Segment 2 payload must be 540 bytes');
	assert.equal(v2.getUint32(34 + 4, false), (hostAckBase + 1460) >>> 0, 'Segment 2 SEQ must advance by 1460');
	assert.equal(seg2.frame[34 + 13], 0x18, 'Last segment should have PSH|ACK set');

	stack.close();
});

test('ISA NE2000 (0x300): 8-bit & 16-bit PIO Remote DMA, loopback self-test, and Crynwr packet driver TX/RX', () => {
	assert.equal(
		DEFAULT_WISP_URL,
		'wss://vibeos.fracit.al/wisp/',
		'Default Wisp relay should be the primary endpoint wss://vibeos.fracit.al/wisp/'
	);

	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic({ irq: 5 });
	nic.attachToMemory(mem);

	const base = NE2000_ISA_IO_BASE; // 0x300
	assert.equal(base, 0x300);

	// 1. Crynwr NE2000.COM reset probe at 0x31F stops DP8390 and asserts ISR.RST
	mem.in8(base + 0x1F);
	mem.out8(base + 0x1F, 0x00);
	assert.equal((mem.in8(base + 0x00) & 0x01) !== 0, true, 'CR.STP should be set after reset port read');
	assert.equal((mem.in8(base + 0x07) & NE2000_ISR_RST) !== 0, true, 'ISR.RST should be set after reset');

	// 2. 8-bit PIO Remote DMA PROM read at 0x310 (Crynwr 16-bit detection checks doubled bytes)
	mem.out8(base + 0x00, 0x21); // STP, Page 0
	mem.out8(base + 0x0E, 0x48); // DCR WTS=0 (8-bit mode during probe)
	mem.out8(base + 0x08, 0x00); // RSAR0 = 0
	mem.out8(base + 0x09, 0x00); // RSAR1 = 0
	mem.out8(base + 0x0A, 0x20); // RBCR0 = 32
	mem.out8(base + 0x0B, 0x00); // RBCR1 = 0
	mem.out8(base + 0x00, 0x0A); // STA + Remote Read
	const promBytes = new Uint8Array(32);
	for (let i = 0; i < 32; i++) {
		promBytes[i] = mem.in8(base + 0x10);
	}
	for (let i = 0; i < 6; i++) {
		assert.equal(promBytes[i * 2], nic.mac[i], `PROM even byte ${i * 2} should match MAC`);
		assert.equal(promBytes[i * 2 + 1], nic.mac[i], `PROM odd byte ${i * 2 + 1} should double MAC`);
	}
	assert.equal(promBytes[28], 0x57);
	assert.equal(promBytes[31], 0x57);

	// 3. Init at ISA 0x300 and run DP8390 loopback self-test (TCR = 0x02)
	initNe2000(mem, base);
	mem.out8(base + 0x0D, 0x02); // TCR loopback mode 1
	let wireTxCount = 0;
	nic.onTxFrame = () => {
		wireTxCount++;
	};
	const loopFrame = new Uint8Array(64).fill(0x5A);
	mem.out8(base + 0x08, 0x00);
	mem.out8(base + 0x09, 0x40);
	mem.out8(base + 0x0A, 64);
	mem.out8(base + 0x0B, 0x00);
	mem.out8(base + 0x00, 0x12); // Remote Write
	for (let i = 0; i < 64; i++) {
		mem.out8(base + 0x10, loopFrame[i]); // 8-bit PIO remote write
	}
	mem.out8(base + 0x04, 0x40);
	mem.out8(base + 0x05, 64);
	mem.out8(base + 0x06, 0x00);
	mem.out8(base + 0x00, 0x26); // STA + TXP
	assert.equal(wireTxCount, 0, 'Loopback TX must not emit to Wisp wire');
	const looped = readRxFrameFromNic(nic);
	assert.ok(looped, 'Loopback frame must arrive in RX ring');
	assert.equal(looped.frame[0], 0x5A);

	// 4. Normal mode TX/RX via ISA 0x300 (16-bit PIO DMA) with WispNetworkStack ARP reply + IRQ 5
	mem.out8(base + 0x0D, 0x00); // TCR normal
	mem.out8(base + 0x07, 0x7F); // Clear ISR
	mem.picMaster.irr = 0;

	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => new MockWebSocket(url),
	});

	// Build ARP request for gateway 10.0.2.2 and transmit via ISA 0x300 16-bit PIO
	const arpReq = new Uint8Array(42);
	const av = new DataView(arpReq.buffer);
	arpReq.fill(0xFF, 0, 6);
	arpReq.set(nic.mac, 6);
	arpReq[12] = 0x08;
	arpReq[13] = 0x06;
	av.setUint16(14, 1, false);
	av.setUint16(16, 0x0800, false);
	arpReq[18] = 6;
	arpReq[19] = 4;
	av.setUint16(20, 1, false);
	arpReq.set(nic.mac, 22);
	av.setUint32(28, GUEST_IP, false);
	av.setUint32(38, GATEWAY_IP, false);

	mem.out8(base + 0x08, 0x00);
	mem.out8(base + 0x09, 0x40);
	mem.out8(base + 0x0A, arpReq.length);
	mem.out8(base + 0x0B, 0x00);
	mem.out8(base + 0x00, 0x12); // Remote Write
	for (let i = 0; i < arpReq.length; i += 2) {
		mem.out16(base + 0x10, arpReq[i] | (arpReq[i + 1] << 8));
	}
	mem.out8(base + 0x04, 0x40);
	mem.out8(base + 0x05, arpReq.length);
	mem.out8(base + 0x06, 0x00);
	mem.out8(base + 0x00, 0x26); // STA + TXP

	assert.equal((mem.picMaster.irr & (1 << 5)) !== 0, true, 'ISA NE2000 should assert configured IRQ 5 on master PIC');
	const arpReply = readRxFrameFromNic(nic);
	assert.ok(arpReply, 'ARP reply should be received on ISA 0x300 NIC');
	assert.equal((arpReply.frame[12] << 8) | arpReply.frame[13], 0x0806);
	assert.deepEqual(Array.from(arpReply.frame.subarray(22, 28)), Array.from(GATEWAY_MAC));

	stack.close();
});

test('WispNetworkStack: 10.0.2.2:8080 HTTP/1.1 TLS-Offloading Proxy (GET upgrade, local status page, CONNECT tunnel)', async () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_ISA_IO_BASE);

	let mockWs = null;
	const fetchedRequests = [];
	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => {
			mockWs = new MockWebSocket(url);
			return mockWs;
		},
		httpFetcher: async (req) => {
			fetchedRequests.push(req);
			return {
				status: 200,
				statusText: 'OK',
				headers: {
					'content-type': 'text/html; charset=utf-8',
					'transfer-encoding': 'chunked',
					'strict-transport-security': 'max-age=31536000',
					location: 'https://example.com/welcome',
				},
				body: new TextEncoder().encode('<html><body><h1>Hello Retro Browser</h1></body></html>'),
			};
		},
	});

	function makeProxyTcpFrame(guestPort, seq, ack, flags, payload = new Uint8Array(0)) {
		const tcp = new Uint8Array(20 + payload.length);
		const tv = new DataView(tcp.buffer);
		tv.setUint16(0, guestPort, false);
		tv.setUint16(2, HTTP_PROXY_PORT, false);
		tv.setUint32(4, seq >>> 0, false);
		tv.setUint32(8, ack >>> 0, false);
		tcp[12] = 0x50;
		tcp[13] = flags;
		tv.setUint16(14, 16384, false);
		tcp.set(payload, 20);
		tv.setUint16(16, transportChecksum(tcp, GUEST_IP, GATEWAY_IP, 6, 0, tcp.length), false);
		return buildIpv4Frame(nic.mac, GATEWAY_MAC, GUEST_IP, GATEWAY_IP, 6, tcp);
	}

	function drainTcpPayloads(nicRef) {
		const chunks = [];
		let sawFin = false;
		let rx = readRxFrameFromNic(nicRef);
		while (rx) {
			const v = new DataView(rx.frame.buffer, rx.frame.byteOffset, rx.frame.byteLength);
			const ipLen = v.getUint16(16, false);
			const tcpHdrLen = ((rx.frame[34 + 12] >>> 4) & 0x0F) * 4;
			const flags = rx.frame[34 + 13];
			if ((flags & 0x01) !== 0) sawFin = true;
			const payloadLen = ipLen - 20 - tcpHdrLen;
			if (payloadLen > 0) {
				chunks.push(rx.frame.slice(34 + tcpHdrLen, 34 + tcpHdrLen + payloadLen));
			}
			rx = readRxFrameFromNic(nicRef);
		}
		const total = chunks.reduce((acc, c) => acc + c.length, 0);
		const joined = new Uint8Array(total);
		let off = 0;
		for (const c of chunks) {
			joined.set(c, off);
			off += c.length;
		}
		return { text: new TextDecoder().decode(joined), sawFin };
	}

	// 1. Plain HTTP GET http://example.com/ -> automatically upgraded to https://example.com/
	stack.handleGuestFrame(makeProxyTcpFrame(40100, 1000, 0, 0x02)); // SYN
	const synAck1 = readRxFrameFromNic(nic);
	assert.ok(synAck1, 'Proxy should answer SYN with SYN|ACK');
	assert.equal(mockWs, null, 'Local HTTP proxy GET must not open raw Wisp socket to 10.0.2.2');
	const hostSeq1 = (new DataView(synAck1.frame.buffer, synAck1.frame.byteOffset).getUint32(34 + 4, false) + 1) >>> 0;

	const httpGet = new TextEncoder().encode('GET http://example.com/ HTTP/1.0\r\nHost: example.com\r\nUser-Agent: Netscape/4.08\r\n\r\n');
	stack.handleGuestFrame(makeProxyTcpFrame(40100, 1001, hostSeq1, 0x18, httpGet));

	// Wait a microtask tick for async httpFetcher resolution
	await new Promise((r) => setTimeout(r, 10));

	assert.equal(fetchedRequests.length, 1, 'httpFetcher should be invoked once');
	assert.equal(fetchedRequests[0].url, 'https://example.com/', 'Plain http:// URL should upgrade to https://');
	const resp1 = drainTcpPayloads(nic);
	assert.equal(resp1.sawFin, true, 'Proxy should send FIN|ACK after completing HTTP/1.1 response');
	assert.ok(resp1.text.startsWith('HTTP/1.1 200 OK\r\n'), 'Response should be clean HTTP/1.1 200 OK');
	assert.ok(resp1.text.includes('<h1>Hello Retro Browser</h1>'), 'Response should include HTML body');
	assert.ok(resp1.text.includes('location: http://example.com/welcome'), 'HTTPS Location header should rewrite to http://');
	assert.equal(resp1.text.toLowerCase().includes('transfer-encoding:'), false, 'Hop-by-hop Transfer-Encoding must be stripped');
	assert.equal(resp1.text.toLowerCase().includes('strict-transport-security:'), false, 'HSTS header must be stripped');

	// 2. Local gateway landing page at http://10.0.2.2:8080/
	stack.handleGuestFrame(makeProxyTcpFrame(40101, 2000, 0, 0x02));
	const synAck2 = readRxFrameFromNic(nic);
	assert.ok(synAck2);
	const hostSeq2 = (new DataView(synAck2.frame.buffer, synAck2.frame.byteOffset).getUint32(34 + 4, false) + 1) >>> 0;
	const localGet = new TextEncoder().encode('GET / HTTP/1.0\r\nHost: 10.0.2.2:8080\r\n\r\n');
	stack.handleGuestFrame(makeProxyTcpFrame(40101, 2001, hostSeq2, 0x18, localGet));
	const resp2 = drainTcpPayloads(nic);
	assert.ok(resp2.text.includes('vibeDOS Wisp HTTP/1.1 TLS-Offloading Proxy'), 'Local gateway page should render');
	assert.equal(fetchedRequests.length, 1, 'Local landing page must not trigger upstream fetch');

	// 3. CONNECT tunnel (e.g. RetroZilla / Mypal HTTPS over proxy)
	stack.handleGuestFrame(makeProxyTcpFrame(40102, 3000, 0, 0x02));
	const synAck3 = readRxFrameFromNic(nic);
	assert.ok(synAck3);
	const hostSeq3 = (new DataView(synAck3.frame.buffer, synAck3.frame.byteOffset).getUint32(34 + 4, false) + 1) >>> 0;
	const connectReq = new TextEncoder().encode('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
	stack.handleGuestFrame(makeProxyTcpFrame(40102, 3001, hostSeq3, 0x18, connectReq));

	assert.ok(mockWs, 'CONNECT should open Wisp WebSocket');
	assert.equal(mockWs.sent.length, 1, 'CONNECT should emit WISP_CONNECT');
	assert.equal(mockWs.sent[0][0], WISP_CONNECT);
	assert.equal(mockWs.sent[0][5], WISP_STREAM_TCP);
	assert.equal(new DataView(mockWs.sent[0].buffer).getUint16(6, true), 443);
	assert.equal(new TextDecoder().decode(mockWs.sent[0].subarray(8)), 'example.com');
	const tunnelStreamId = new DataView(mockWs.sent[0].buffer).getUint32(1, true);

	const resp3 = drainTcpPayloads(nic);
	assert.ok(resp3.text.includes('HTTP/1.1 200 Connection Established'), 'CONNECT must reply 200 Connection Established');

	// Send tunnel payload after CONNECT and receive Wisp DATA back
	const tlsClientHello = new Uint8Array([0x16, 0x03, 0x01, 0x00, 0x05, 0x01, 0x02, 0x03, 0x04, 0x05]);
	stack.handleGuestFrame(makeProxyTcpFrame(40102, 3001 + connectReq.length, hostSeq3, 0x18, tlsClientHello));
	assert.equal(mockWs.sent.length, 2, 'Post-CONNECT bytes must forward over Wisp DATA');
	assert.equal(mockWs.sent[1][0], WISP_DATA);
	assert.deepEqual(Array.from(mockWs.sent[1].subarray(5)), Array.from(tlsClientHello));

	// Drain ACK and inject Wisp DATA from server
	drainTcpPayloads(nic);
	const serverReply = new Uint8Array(5 + 4);
	serverReply[0] = WISP_DATA;
	new DataView(serverReply.buffer).setUint32(1, tunnelStreamId, true);
	serverReply.set([0x16, 0x03, 0x03, 0xAA], 5);
	mockWs.emitMessage(serverReply);
	const rxTunnel = readRxFrameFromNic(nic);
	assert.ok(rxTunnel, 'Wisp DATA on CONNECT tunnel should deliver to guest');
	const tv = new DataView(rxTunnel.frame.buffer, rxTunnel.frame.byteOffset, rxTunnel.frame.byteLength);
	const tcpOff = 34 + (((rxTunnel.frame[34 + 12] >>> 4) & 0x0F) * 4);
	const ipLen = tv.getUint16(16, false);
	assert.deepEqual(Array.from(rxTunnel.frame.subarray(tcpOff, 14 + ipLen)), [0x16, 0x03, 0x03, 0xAA]);

	stack.close();
});

test('WispNetworkStack: guest TCP data past the relay credit is queued, never dropped, and counted', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);
	let mockWs = null;
	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url) => {
			mockWs = new MockWebSocket(url);
			return mockWs;
		},
		interceptHttp: false,
	});
	const remoteIp = 0x5DB8D822;
	const frame = (seq, ack, flags, payload = new Uint8Array(0)) => {
		const tcp = new Uint8Array(20 + payload.length);
		const tv = new DataView(tcp.buffer);
		tv.setUint16(0, 49200, false);
		tv.setUint16(2, 443, false);
		tv.setUint32(4, seq >>> 0, false);
		tv.setUint32(8, ack >>> 0, false);
		tcp[12] = 0x50;
		tcp[13] = flags;
		tv.setUint16(14, 65535, false);
		tcp.set(payload, 20);
		return buildIpv4Frame(nic.mac, GATEWAY_MAC, GUEST_IP, remoteIp, 6, tcp);
	};
	stack.handleGuestFrame(frame(5000, 0, 0x02));
	const streamId = new DataView(mockWs.sent[0].buffer).getUint32(1, true);
	const synAck = readRxFrameFromNic(nic);
	const hostAck = (new DataView(synAck.frame.buffer, synAck.frame.byteOffset).getUint32(34 + 4, false) + 1) >>> 0;
	const cont = (credit) => {
		const c = new Uint8Array(9);
		c[0] = WISP_CONTINUE;
		new DataView(c.buffer).setUint32(1, streamId, true);
		new DataView(c.buffer).setUint32(5, credit, true);
		mockWs.emitMessage(c);
	};
	cont(0);
	const seg = new Uint8Array(1000).fill(0x41);
	for (let i = 0; i < 300; i++) {
		stack.handleGuestFrame(frame(5001 + i * 1000, hostAck, 0x18, seg));
		while (readRxFrameFromNic(nic)) { /* drain the guest ACKs */ }
	}
	assert.equal(mockWs.sent.length, 1, 'no DATA goes out without relay credit');
	cont(1000);
	const data = mockWs.sent.filter((p) => p[0] === WISP_DATA);
	assert.equal(data.length, 300, 'all 300 segments reach the relay, none dropped at 256');
	const st = stack.getStats();
	assert.equal(st.bytesToRelay, 300_000);
	assert.equal(st.tcpActive, 1);
	assert.equal(st.connectsTotal, 1);
	assert.ok(st.framesFromGuest >= 301 && st.framesToGuest >= 301);
});

test('WispNetworkStack: Wisp v2 INFO handshake, upload credit and the 0xE6 virtual LAN', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const nic = new Ne2000Nic();
	nic.attachToMemory(mem);
	initNe2000(mem, NE2000_PCI_IO_BASE);
	let ws = null;
	let offered = null;
	const events = [];
	const stack = new WispNetworkStack(nic, {
		webSocketFactory: (url, protocols) => {
			offered = protocols;
			ws = new MockWebSocket(url);
			ws.protocol = 'wisp-v2';
			return ws;
		},
		vlan: { room: '', name: 'tester', clientKey: new Uint8Array(16).fill(7) },
		onVlanEvent: (ev) => events.push(ev.op),
	});
	const pkt = (type, id, body) => {
		const p = new Uint8Array(5 + body.length);
		p[0] = type;
		new DataView(p.buffer).setUint32(1, id >>> 0, true);
		p.set(body, 5);
		return p;
	};
	const ext = (id, meta) => {
		const e = new Uint8Array(5 + meta.length);
		e[0] = id;
		new DataView(e.buffer).setUint32(1, meta.length, true);
		e.set(meta, 5);
		return e;
	};
	const le = (n, bytes) => {
		const b = new Uint8Array(bytes);
		const v = new DataView(b.buffer);
		if (bytes === 2) v.setUint16(0, n, true);
		else if (bytes === 4) v.setUint32(0, n, true);
		else v.setBigUint64(0, BigInt(n), true);
		return b;
	};
	const cat = (...a) => {
		const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0));
		let o = 0;
		for (const x of a) {
			out.set(x, o);
			o += x.length;
		}
		return out;
	};
	const tcp = (srcIp, dstIp, sport, dport, seq, ack, flags, payload = new Uint8Array(0)) => {
		const t = new Uint8Array(20 + payload.length);
		const v = new DataView(t.buffer);
		v.setUint16(0, sport);
		v.setUint16(2, dport);
		v.setUint32(4, seq >>> 0);
		v.setUint32(8, ack >>> 0);
		t[12] = 0x50;
		t[13] = flags;
		v.setUint16(14, 65535);
		t.set(payload, 20);
		return buildIpv4Frame(nic.mac, GATEWAY_MAC, srcIp, dstIp, 6, t);
	};
	const peerVip = 0x0A420009; // 10.66.0.9

	// a guest SYN to a room member before the handshake: its CONNECT waits
	stack.handleGuestFrame(tcp(GUEST_IP, peerVip, 40000, 25565, 100, 0, 0x02));
	assert.deepEqual(offered, ['wisp-v2']);
	assert.equal(ws.sent.length, 0);
	const synAck = readRxFrameFromNic(nic).frame;
	const hostIss = new DataView(synAck.buffer, synAck.byteOffset).getUint32(34 + 4);

	// server INFO offers UDP, 0xE2, 0xE3, 0xE4 (window 1500) and the vLAN on 10.66.0.0/16
	ws.emitMessage(cat(new Uint8Array([0x05, 0, 0, 0, 0, 2, 1]), ext(0x01, new Uint8Array(0)), ext(0xE2, new Uint8Array(0)),
		ext(0xE3, le(2048, 4)), ext(0xE4, le(1500, 4)), ext(0xE6, new Uint8Array([1, 1, 10, 66, 0, 0, 16]))));
	assert.equal(ws.sent.length, 1);
	const info = ws.sent[0];
	assert.equal(info[0], 0x05);
	const named = [];
	for (let p = 7; p < info.length; ) {
		const len = new DataView(info.buffer).getUint32(p + 1, true);
		named.push([info[p], [...info.subarray(p + 5, p + 5 + len)]]);
		p += 5 + len;
	}
	assert.deepEqual(named, [[0x01, []], [0xE3, []], [0xE2, [0, 0, 16, 0]], [0xE4, []], [0xE6, [1, 1]]]);

	// stream-0 CONTINUE ends the handshake: JOIN first, then the queued CONNECT
	ws.emitMessage(pkt(0x03, 0, le(64, 4)));
	assert.equal(ws.sent[1][0], 0xE6);
	assert.equal(ws.sent[1][5], 0x01);
	assert.equal(ws.sent[1][6], 0); // lobby
	assert.equal(new TextDecoder().decode(ws.sent[1].subarray(8, 14)), 'tester');
	assert.equal(ws.sent[2][0], 0x01);
	assert.equal(new TextDecoder().decode(ws.sent[2].subarray(8)), '10.66.0.9');
	const outId = new DataView(ws.sent[2].buffer).getUint32(1, true);

	// ASSIGN, a PEER, a SERVICE and SYNCED fill the room state
	ws.emitMessage(pkt(0xE6, 0, cat(new Uint8Array([0x81, 10, 66, 0, 5]), le(1, 4), new Uint8Array(8).fill(1), le(64, 2))));
	ws.emitMessage(pkt(0xE6, 0, cat(new Uint8Array([0x83, 1]), le(2, 4), new Uint8Array([10, 66, 0, 9]), new Uint8Array(8), new Uint8Array([4]), new TextEncoder().encode('host'))));
	ws.emitMessage(pkt(0xE6, 0, cat(new Uint8Array([0x84, 1]), le(2, 4), le(1, 2), new Uint8Array([1]), le(25565, 2), new Uint8Array([5]), new TextEncoder().encode('world'), le(0, 2))));
	ws.emitMessage(pkt(0xE6, 0, new Uint8Array([0x86])));
	const vs = stack.getVlanState();
	assert.equal(vs.vip, 0x0A420005);
	assert.equal(vs.members.get(2).name, 'host');
	assert.equal(vs.services.get('2:1').port, 25565);
	assert.equal(vs.synced, true);
	assert.deepEqual(events, ['assign', 'peer', 'service', 'synced']);

	// upload credit counts bytes: two 1000 byte segments start under 1500, the third waits
	stack.handleGuestFrame(tcp(GUEST_IP, peerVip, 40000, 25565, 101, hostIss + 1, 0x10));
	const seg = new Uint8Array(1000).fill(0x61);
	for (let i = 0; i < 3; i++) stack.handleGuestFrame(tcp(GUEST_IP, peerVip, 40000, 25565, 101 + i * 1000, hostIss + 1, 0x18, seg));
	const dataOut = () => ws.sent.filter((p) => p[0] === 0x02 && new DataView(p.buffer).getUint32(1, true) === outId).length;
	assert.equal(dataOut(), 2);
	ws.emitMessage(pkt(0xE4, outId, le(10000, 8)));
	assert.equal(dataOut(), 3);
	while (readRxFrameFromNic(nic)) { /* guest ACKs */ }

	// ACCEPT on a server stream: the bridge opens the connection toward the guest's port 8080
	const accId = 0x80000001;
	stack.vlanListen(1, 8080);
	assert.deepEqual([...ws.sent[ws.sent.length - 1].subarray(5)], [0x03, 1, 0x90, 0x1F]);
	ws.emitMessage(pkt(0xE6, accId, cat(new Uint8Array([0x85, 1, 10, 66, 0, 9]), le(50000, 2), new Uint8Array([10, 66, 0, 5]), le(8080, 2))));
	const syn = readRxFrameFromNic(nic).frame;
	const sv = new DataView(syn.buffer, syn.byteOffset);
	assert.equal(sv.getUint32(26), peerVip);
	assert.equal(sv.getUint16(34), 50000);
	assert.equal(sv.getUint16(36), 8080);
	assert.equal(syn[34 + 13], 0x02);
	const bridgeIss = sv.getUint32(38);
	stack.handleGuestFrame(tcp(GUEST_IP, peerVip, 8080, 50000, 9000, bridgeIss + 1, 0x12));
	const ack = readRxFrameFromNic(nic).frame;
	assert.equal(ack[34 + 13], 0x10);
	assert.equal(new DataView(ack.buffer, ack.byteOffset).getUint32(42), 9001);
	ws.emitMessage(pkt(0x02, accId, new TextEncoder().encode('hello guest')));
	const data = readRxFrameFromNic(nic).frame;
	assert.equal(new TextDecoder().decode(data.subarray(54)), 'hello guest');

	// a broadcast from the guest reaches the room; the answer names its member
	const udp = new Uint8Array(8 + 3);
	const uv = new DataView(udp.buffer);
	uv.setUint16(0, 4445);
	uv.setUint16(2, 4445);
	uv.setUint16(4, 11);
	udp.set([1, 2, 3], 8);
	stack.handleGuestFrame(buildIpv4Frame(nic.mac, new Uint8Array(6).fill(0xFF), GUEST_IP, 0xFFFFFFFF, 17, udp));
	const bc = ws.sent.find((p) => p[0] === 0x01 && p[5] === 0x02);
	assert.equal(new TextDecoder().decode(bc.subarray(8)), '255.255.255.255');
	const bcId = new DataView(bc.buffer).getUint32(1, true);
	ws.emitMessage(pkt(0x02, bcId, cat(new Uint8Array([10, 66, 0, 9]), le(4445, 2), new Uint8Array([9, 9]))));
	const ans = readRxFrameFromNic(nic).frame;
	assert.equal(new DataView(ans.buffer, ans.byteOffset).getUint32(26), peerVip);
	assert.deepEqual([...ans.subarray(42, 44)], [9, 9]); // the frame is padded to 60 bytes
	stack.close();
});
