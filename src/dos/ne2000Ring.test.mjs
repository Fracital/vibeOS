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

const { Ne2000Nic, NE2000_PCI_IO_BASE, NE2000_ISR_PRX, NE2000_ISR_OVW, NE2000_ISR_RDC } = await import('./ne2000.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');
const { PIR_ROM_PHYS } = await import('./bios.ts');

const B = NE2000_PCI_IO_BASE;

function startedNic(pstart, pstop, bnry, curr, onTx) {
	const nic = new Ne2000Nic({ enableIsa: false, onTxFrame: onTx });
	nic.out8(B + 0x00, 0x21); // page 0, stop, abort DMA
	nic.out8(B + 0x0e, 0x49); // DCR: word transfers, FIFO 8
	nic.out8(B + 0x01, pstart);
	nic.out8(B + 0x02, pstop);
	nic.out8(B + 0x03, bnry);
	nic.out8(B + 0x00, 0x61); // page 1
	nic.out8(B + 0x07, curr);
	nic.out8(B + 0x00, 0x22); // page 0, start
	nic.out8(B + 0x07, 0xff);
	return nic;
}

function frameOf(len, seed) {
	const f = new Uint8Array(len);
	for (let i = 0; i < len; i++) f[i] = (i * 31 + seed) & 0xff;
	return f;
}

// reads count bytes from NIC memory over remote DMA, word at a time
function remoteRead(nic, addr, count) {
	nic.out8(B + 0x08, addr & 0xff);
	nic.out8(B + 0x09, addr >>> 8);
	nic.out8(B + 0x0a, count & 0xff);
	nic.out8(B + 0x0b, count >>> 8);
	nic.out8(B + 0x00, 0x0a); // remote read, start
	const out = new Uint8Array(count);
	for (let i = 0; i < count; i += 2) {
		const w = nic.in16(B + 0x10);
		out[i] = w & 0xff;
		if (i + 1 < count) out[i + 1] = w >>> 8;
	}
	return out;
}

function remoteWrite(nic, addr, data) {
	nic.out8(B + 0x08, addr & 0xff);
	nic.out8(B + 0x09, addr >>> 8);
	nic.out8(B + 0x0a, data.length & 0xff);
	nic.out8(B + 0x0b, data.length >>> 8);
	nic.out8(B + 0x00, 0x12); // remote write, start
	for (let i = 0; i < data.length; i += 2) nic.out16(B + 0x10, data[i] | ((data[i + 1] ?? 0) << 8));
}

test('RX packet straddling PSTOP wraps to PSTART and reads back intact over remote DMA', () => {
	const nic = startedNic(0x46, 0x50, 0x4e, 0x4f);
	const f = frameOf(600, 3);
	assert.equal(nic.receiveFrame(f), true);
	assert.equal(nic.curr, 0x48, 'next page wrapped: 0x4f + 3 pages -> 0x48');
	const hdr = remoteRead(nic, 0x4f00, 4);
	assert.equal(hdr[0] & 0x01, 0x01);
	assert.equal(hdr[1], 0x48);
	assert.equal(hdr[2] | (hdr[3] << 8), 604);
	const body = remoteRead(nic, 0x4f04, 600);
	assert.deepEqual(body, f);
	assert.equal(nic.isr & NE2000_ISR_RDC, NE2000_ISR_RDC);
});

test('a frame ending exactly at PSTOP leaves CURR at PSTART', () => {
	// 2 pages left before PSTOP: 512 - 4 header bytes = 508 byte frame fills them exactly
	// BNRY 0x47 so the write may land CURR on 0x46 (CURR reaching BNRY would mean a full ring)
	const nic = startedNic(0x46, 0x50, 0x47, 0x4e);
	assert.equal(nic.receiveFrame(frameOf(508, 9)), true);
	assert.equal(nic.curr, 0x46);
	assert.deepEqual(remoteRead(nic, 0x4e04, 508), frameOf(508, 9));
});

test('a full ring raises OVW, counts the miss in CNTR2 and keeps unread packets', () => {
	const nic = startedNic(0x46, 0x4c, 0x46, 0x47); // 6 pages
	const first = frameOf(200, 1);
	let accepted = 0;
	while (nic.receiveFrame(frameOf(200, accepted + 1))) accepted++;
	assert.equal(accepted, 4, 'pages 0x47..0x4b hold four one-page packets with BNRY at 0x46');
	assert.equal(nic.isr & NE2000_ISR_OVW, NE2000_ISR_OVW);
	assert.equal(nic.in8(B + 0x0f), 1, 'CNTR2 counted the dropped frame');
	assert.equal(nic.in8(B + 0x0f), 0, 'CNTR2 clears on read');
	assert.deepEqual(remoteRead(nic, 0x4704, 200), first);
	// the driver frees two pages; the next frame fits again
	nic.out8(B + 0x03, 0x48);
	assert.equal(nic.receiveFrame(frameOf(200, 99)), true);
	assert.notEqual(nic.isr & NE2000_ISR_PRX, 0);
});

test('oversize RX frames are dropped whole; a VLAN-tagged 1522 byte frame is kept whole', () => {
	const nic = startedNic(0x46, 0x80, 0x46, 0x47);
	const before = nic.curr;
	assert.equal(nic.receiveFrame(frameOf(1600, 5)), false);
	assert.equal(nic.curr, before, 'nothing written for the giant');
	assert.equal(nic.in8(B + 0x0f), 1);
	assert.equal(nic.receiveFrame(frameOf(1522, 6)), true);
	const hdr = remoteRead(nic, before << 8, 4);
	assert.equal(hdr[2] | (hdr[3] << 8), 1526);
	assert.deepEqual(remoteRead(nic, (before << 8) + 4, 1522), frameOf(1522, 6));
});

test('TX sends max-size and jumbo-ish frames whole', () => {
	const sent = [];
	const nic = startedNic(0x4c, 0x80, 0x4c, 0x4d, (f) => sent.push(new Uint8Array(f)));
	for (const len of [1514, 1600, 4000]) {
		const f = frameOf(len, len & 0xff);
		remoteWrite(nic, 0x4000, f);
		nic.out8(B + 0x04, 0x40);
		nic.out8(B + 0x05, len & 0xff);
		nic.out8(B + 0x06, len >>> 8);
		nic.out8(B + 0x00, 0x26); // start + transmit
		const got = sent[sent.length - 1];
		assert.equal(got.length, len, `tx ${len}`);
		assert.deepEqual(got, f);
		nic.out8(B + 0x07, 0xff);
	}
});

test('live machine: NIC BAR0, interrupt line, $PIR link and PIRQ route all agree', () => {
	const vm = new VibeDosMachine({ memoryMb: 16, cpuCount: 1 });
	const cfg = (off) => {
		vm.memory.out32(0xcf8, 0x80000000 | (3 << 11) | off);
		return vm.memory.in32(0xcfc);
	};
	assert.equal(cfg(0x00), 0x802910ec);
	const bar0 = cfg(0x10);
	assert.equal(bar0 & 1, 1, 'I/O BAR');
	assert.equal(bar0 & 0xffe0, vm.nic.pciIoBase);
	const intLine = cfg(0x3c) & 0xff;
	const intPin = (cfg(0x3c) >>> 8) & 0xff;
	assert.equal(intLine, vm.nic.irq);
	assert.equal(intPin, 1);

	const size = vm.memory.read8(PIR_ROM_PHYS + 6) | (vm.memory.read8(PIR_ROM_PHYS + 7) << 8);
	let entry = -1;
	for (let o = 32; o < size; o += 16) {
		if (vm.memory.read8(PIR_ROM_PHYS + o + 1) === 3 << 3) entry = PIR_ROM_PHYS + o;
	}
	assert.ok(entry > 0, '$PIR lists slot 3');
	const link = vm.memory.read8(entry + 2);
	const bitmap = vm.memory.read8(entry + 3) | (vm.memory.read8(entry + 4) << 8);
	assert.equal(bitmap, 1 << intLine);
	vm.memory.out32(0xcf8, 0x80000800 | (link & 0xfc));
	const route = (vm.memory.in32(0xcfc) >>> ((link & 3) * 8)) & 0xff;
	assert.equal(route, intLine, 'PIIX3 PIRQ route register matches');

	// the NIC answers at its BAR and interrupts on that line
	assert.equal(vm.memory.in8(vm.nic.pciIoBase + 0x0a) & 0xff, 0x50, 'RTL8029 ID0 through the BAR');
	const raised = [];
	const orig = vm.memory.raiseIrq.bind(vm.memory);
	vm.memory.raiseIrq = (irq) => { raised.push(irq); orig(irq); };
	const p = vm.nic.pciIoBase;
	vm.memory.out8(p + 0x00, 0x21);
	vm.memory.out8(p + 0x01, 0x46);
	vm.memory.out8(p + 0x02, 0x80);
	vm.memory.out8(p + 0x03, 0x46);
	vm.memory.out8(p + 0x00, 0x61);
	vm.memory.out8(p + 0x07, 0x47);
	vm.memory.out8(p + 0x00, 0x22);
	vm.memory.out8(p + 0x0f, 0x01); // IMR: PRX
	vm.nic.receiveFrame(frameOf(64, 1));
	assert.ok(raised.includes(intLine), `IRQ ${intLine} raised, saw ${raised}`);
});
