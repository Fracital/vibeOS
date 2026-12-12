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

const { E1000_DEVICE_ID, E1000_IO_SIZE, E1000_PCI_SLOT, E1000_ICR_RXT0, E1000_ICR_TXDW } = await import('./e1000.ts');
const { VibeDosMachine } = await import('./vibeDos.ts');
const { PIR_ROM_PHYS } = await import('./bios.ts');
const { probeBootDisk } = await import('./bootDiskProbe.ts');

const CTRL = 0x0000;
const STATUS = 0x0008;
const EECD = 0x0010;
const EERD = 0x0014;
const MDIC = 0x0020;
const ICR = 0x00c0;
const IMS = 0x00d0;
const RCTL = 0x0100;
const TCTL = 0x0400;
const RDBAL = 0x2800;
const RDLEN = 0x2808;
const RDH = 0x2810;
const RDT = 0x2818;
const TDBAL = 0x3800;
const TDLEN = 0x3808;
const TDH = 0x3810;
const TDT = 0x3818;
const GPRC = 0x4074;

const MAC = [0x52, 0x54, 0x00, 0x12, 0x34, 0x56];

function pciRead32(vm, slot, reg) {
	vm.memory.out32(0xcf8, (0x80000000 | (slot << 11) | reg) >>> 0);
	return vm.memory.in32(0xcfc) >>> 0;
}

function e1000Vm() {
	const vm = new VibeDosMachine({ memoryMb: 16, nicModel: 'e1000' });
	const irqs = [];
	const raise = vm.memory.raiseIrq.bind(vm.memory);
	vm.memory.raiseIrq = (irq) => {
		irqs.push(irq);
		raise(irq);
	};
	return { vm, nic: vm.e1000, irqs };
}

function frameTo(dst, len, seed) {
	const f = new Uint8Array(len);
	for (let i = 0; i < len; i++) f[i] = (i * 13 + seed) & 0xff;
	f.set(dst, 0);
	f.set([0x02, 0, 0, 0, 0, 1], 6);
	return f;
}

const view = (vm) => new DataView(vm.memory.ram.buffer, vm.memory.ram.byteOffset);

// n receive descriptors at ringPhys, buffers of 2048 bytes from bufPhys
function setupRx(vm, nic, n, ringPhys, bufPhys, available) {
	const v = view(vm);
	for (let i = 0; i < n; i++) {
		v.setUint32(ringPhys + i * 16, bufPhys + i * 2048, true);
		v.setUint32(ringPhys + i * 16 + 4, 0, true);
		v.setBigUint64(ringPhys + i * 16 + 8, 0n, true);
	}
	nic.write32(RDBAL, ringPhys);
	nic.write32(RDLEN, n * 16);
	nic.write32(RDH, 0);
	nic.write32(RDT, available);
	nic.write32(IMS, 0x9d);
	nic.write32(RCTL, (1 << 1) | (1 << 15)); // EN, BAM, 2048-byte buffers, FCS kept
}

test('82540EM replaces the RTL8029 on the PCI bus and in the $PIR table', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	assert.equal(vm.nicModel, 'ne2k');
	assert.equal(pciRead32(vm, 3, 0) & 0xffff, 0x10ec);
	vm.setNicModel('e1000');
	assert.equal(E1000_PCI_SLOT, 3, 'the 82540EM takes the RTL8029 slot, as on QEMU');
	assert.equal(pciRead32(vm, E1000_PCI_SLOT, 0), ((E1000_DEVICE_ID << 16) | 0x8086) >>> 0);
	assert.equal(pciRead32(vm, E1000_PCI_SLOT, 0x2c), 0x11001af4, 'subsystem 1AF4:1100');
	assert.equal(pciRead32(vm, E1000_PCI_SLOT, 0x08) & 0xff, 0x03, 'revision 03');
	assert.equal(pciRead32(vm, E1000_PCI_SLOT, 0x08) >>> 8, 0x020000, 'ethernet class');
	const bar0 = pciRead32(vm, E1000_PCI_SLOT, 0x10);
	assert.equal(bar0 & 1, 0, 'BAR0 memory');
	assert.equal((bar0 & ~0xf) >>> 0, vm.e1000.mmioAddress);
	const bar1 = pciRead32(vm, E1000_PCI_SLOT, 0x14);
	assert.equal(bar1 & 1, 1, 'BAR1 I/O');
	vm.memory.out32(0xcf8, (0x80000000 | (E1000_PCI_SLOT << 11) | 0x14) >>> 0);
	vm.memory.out32(0xcfc, 0xffffffff);
	assert.equal((~(vm.memory.in32(0xcfc) & ~3) + 1) >>> 0, E1000_IO_SIZE, 'I/O BAR size');
	vm.memory.out32(0xcfc, bar1);

	// $PIR has a slot 3 entry whose INTA bitmap is the adapter's IRQ
	const ram = vm.memory.ram;
	const len = ram[PIR_ROM_PHYS + 6] | (ram[PIR_ROM_PHYS + 7] << 8);
	let found = false;
	for (let e = PIR_ROM_PHYS + 32; e < PIR_ROM_PHYS + len; e += 16) {
		if (ram[e + 1] >>> 3 !== E1000_PCI_SLOT) continue;
		found = true;
		assert.equal(ram[e + 3] | (ram[e + 4] << 8), 1 << vm.e1000.irq);
	}
	assert.ok(found, 'slot 3 routed');
	assert.equal(vm.e1000.irq, 11, 'GSI 11, what the DSDT _PRT gives slot 3 INTA');

	vm.setNicModel('ne2k');
	assert.equal(pciRead32(vm, 3, 0) & 0xffff, 0x10ec);
});

test('registers answer through MMIO and the IOADDR/IODATA window', () => {
	const { vm, nic } = e1000Vm();
	const base = nic.mmioAddress;
	assert.equal(nic.read32(STATUS) & 3, 3, 'full duplex, link up');
	vm.memory.out32(nic.ioAddress, STATUS);
	assert.equal(vm.memory.in32(nic.ioAddress + 4), nic.read32(STATUS));
	assert.ok(base >= 0xc0000000);
});

test('EEPROM reads through EERD and bit-banged EECD agree and checksum to 0xBABA', () => {
	const { nic } = e1000Vm();
	const words = [];
	for (let a = 0; a < 64; a++) {
		nic.write32(EERD, (a << 8) | 1);
		const v = nic.read32(EERD);
		assert.ok(v & 0x10, 'done');
		words.push(v >>> 16);
	}
	assert.deepEqual(words.slice(0, 3), [0x5452, 0x1200, 0x5634]);
	assert.equal(words.reduce((s, w) => (s + w) & 0xffff, 0), 0xbaba);

	// microwire: CS, start bit 1, opcode 10, 6-bit address, 16 bits out
	const readWord = (addr) => {
		const SK = 1;
		const CS = 2;
		const DI = 4;
		nic.write32(EECD, CS);
		const bits = [1, 1, 0, ...Array.from({ length: 6 }, (_, i) => (addr >> (5 - i)) & 1)];
		for (const b of bits) {
			nic.write32(EECD, CS | (b ? DI : 0));
			nic.write32(EECD, CS | SK | (b ? DI : 0));
			nic.write32(EECD, CS | (b ? DI : 0));
		}
		let w = 0;
		for (let i = 0; i < 16; i++) {
			nic.write32(EECD, CS | SK);
			w = (w << 1) | ((nic.read32(EECD) >>> 3) & 1);
			nic.write32(EECD, CS);
		}
		nic.write32(EECD, 0);
		return w;
	};
	assert.equal(readWord(0), words[0]);
	assert.equal(readWord(2), words[2]);
	assert.equal(readWord(0x3f), words[0x3f]);
});

test('MDIC reads the M88E1011 PHY with link up', () => {
	const { nic } = e1000Vm();
	nic.write32(MDIC, (2 << 26) | (1 << 21) | (2 << 16));
	let v = nic.read32(MDIC);
	assert.ok(v & 0x10000000, 'ready');
	assert.equal(v & 0xffff, 0x0141);
	nic.write32(MDIC, (2 << 26) | (1 << 21) | (1 << 16));
	assert.ok(nic.read32(MDIC) & 0x04, 'link status');
	nic.write32(MDIC, (2 << 26) | (2 << 21) | (1 << 16));
	v = nic.read32(MDIC);
	assert.ok(v & 0x40000000, 'error for a missing PHY address');
});

test('receive fills descriptors, counts FCS, advances RDH and interrupts', () => {
	const { vm, nic, irqs } = e1000Vm();
	setupRx(vm, nic, 8, 0x10000, 0x20000, 7);
	const frame = frameTo(MAC, 100, 7);
	assert.equal(nic.receiveFrame(frame), true);
	const v = view(vm);
	assert.equal(v.getUint16(0x10000 + 8, true), 104, 'length includes the 4 FCS bytes');
	assert.equal(vm.memory.ram[0x10000 + 12] & 0x03, 0x03, 'DD and EOP');
	assert.deepEqual(vm.memory.ram.subarray(0x20000, 0x20000 + 100), frame);
	assert.equal(nic.read32(RDH), 1);
	assert.ok(irqs.includes(nic.irq));
	assert.equal(nic.read32(ICR) & E1000_ICR_RXT0, E1000_ICR_RXT0);
	assert.equal(nic.read32(ICR), 0, 'ICR clears on read');
	assert.equal(nic.read32(GPRC), 1);
	assert.equal(nic.read32(GPRC), 0, 'statistics clear on read');

	// other unicast addresses are filtered, broadcast passes with BAM
	assert.equal(nic.receiveFrame(frameTo([2, 2, 2, 2, 2, 2], 64, 1)), true);
	assert.equal(nic.read32(RDH), 1, 'filtered frame took no descriptor');
	assert.equal(nic.receiveFrame(frameTo([0xff, 0xff, 0xff, 0xff, 0xff, 0xff], 64, 1)), true);
	assert.equal(nic.read32(RDH), 2);
});

test('a full receive ring refuses frames until RDT moves', () => {
	const { vm, nic } = e1000Vm();
	setupRx(vm, nic, 8, 0x10000, 0x20000, 2);
	let freed = 0;
	nic.onRxRingFreed = () => freed++;
	assert.equal(nic.receiveFrame(frameTo(MAC, 64, 1)), true);
	assert.equal(nic.receiveFrame(frameTo(MAC, 64, 2)), true);
	assert.equal(nic.receiveFrame(frameTo(MAC, 64, 3)), false);
	nic.write32(RDT, 5);
	assert.equal(freed, 1);
	assert.equal(nic.receiveFrame(frameTo(MAC, 64, 3)), true);
});

test('deferred receive interrupts arrive once on flushRxIrq', () => {
	const { vm, nic, irqs } = e1000Vm();
	setupRx(vm, nic, 8, 0x10000, 0x20000, 7);
	let woke = 0;
	nic.onRxIrq = () => woke++;
	nic.receiveFrame(frameTo(MAC, 64, 1), true);
	nic.receiveFrame(frameTo(MAC, 64, 2), true);
	assert.equal(irqs.length, 0);
	nic.flushRxIrq();
	assert.equal(irqs.length, 1);
	assert.equal(woke, 1);
});

function ipv4TcpPacket(payloadLen) {
	const hdr = 14 + 20 + 20;
	const p = new Uint8Array(hdr + payloadLen);
	p.set([0x02, 0, 0, 0, 0, 9], 0);
	p.set(MAC, 6);
	p[12] = 0x08;
	p[13] = 0x00;
	p[14] = 0x45;
	p[16] = (20 + 20 + payloadLen) >> 8;
	p[17] = (20 + 20 + payloadLen) & 0xff;
	p[18] = 0x12;
	p[19] = 0x34; // id
	p[22] = 64;
	p[23] = 6;
	p.set([10, 0, 2, 15], 26);
	p.set([93, 184, 216, 34], 30);
	p[34] = 0x04;
	p[35] = 0x00; // sport 1024
	p[36] = 0x00;
	p[37] = 0x50; // dport 80
	p.set([0x10, 0x00, 0x00, 0x00], 38); // seq 0x10000000
	p[46] = 0x50; // data offset 5
	p[47] = 0x18; // ACK PSH
	p[48] = 0xff;
	p[49] = 0xff;
	for (let i = 0; i < payloadLen; i++) p[hdr + i] = (i * 7) & 0xff;
	return p;
}

function onesSum(b, start, end) {
	let s = 0;
	for (let i = start; i < end; i += 2) s += (b[i] << 8) | (i + 1 < end ? b[i + 1] : 0);
	while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
	return s;
}

function tcpChecksumOk(f) {
	const ipLen = (f[16] << 8) | f[17];
	const tcpLen = ipLen - 20;
	let s = onesSum(f, 26, 34) + 6 + tcpLen + onesSum(f, 34, 34 + tcpLen);
	while (s > 0xffff) s = (s & 0xffff) + (s >>> 16);
	return s === 0xffff;
}

function setupTx(vm, nic, ringPhys) {
	nic.write32(TDBAL, ringPhys);
	nic.write32(TDLEN, 16 * 16);
	nic.write32(TDH, 0);
	nic.write32(TDT, 0);
	nic.write32(IMS, 0x9d);
	nic.write32(TCTL, 1 << 1);
}

test('legacy transmit sends the frame, writes DD and raises TXDW', () => {
	const { vm, nic, irqs } = e1000Vm();
	const sent = [];
	nic.onTxFrame = (f) => sent.push(f.slice());
	setupTx(vm, nic, 0x30000);
	const pkt = frameTo([0x02, 0, 0, 0, 0, 9], 90, 3);
	vm.memory.ram.set(pkt, 0x40000);
	const v = view(vm);
	v.setUint32(0x30000, 0x40000, true);
	v.setUint32(0x30004, 0, true);
	v.setUint16(0x30008, 90, true);
	vm.memory.ram[0x3000b] = 0x01 | 0x08; // EOP RS
	nic.write32(TDT, 1);
	assert.equal(sent.length, 1);
	assert.deepEqual(sent[0], pkt);
	assert.equal(vm.memory.ram[0x3000c] & 1, 1, 'DD');
	assert.equal(nic.read32(TDH), 1);
	assert.ok(irqs.length > 0);
	assert.equal(nic.read32(ICR) & E1000_ICR_TXDW, E1000_ICR_TXDW);
});

test('TCP segmentation splits by MSS with per-segment lengths, IDs, sequence numbers and checksums', () => {
	const { vm, nic } = e1000Vm();
	const sent = [];
	nic.onTxFrame = (f) => sent.push(f.slice());
	setupTx(vm, nic, 0x30000);
	const payload = 3000;
	const mss = 1200;
	const pkt = ipv4TcpPacket(payload);
	// pseudo-header sum without the length, as the stack seeds it for segmentation
	const seed = onesSum(pkt, 26, 34) + 6;
	const folded = (seed & 0xffff) + (seed >>> 16);
	pkt[50] = folded >> 8;
	pkt[51] = folded & 0xff;
	pkt[24] = 0;
	pkt[25] = 0;
	vm.memory.ram.set(pkt, 0x40000);
	const v = view(vm);
	// context descriptor
	vm.memory.ram[0x30000] = 14; // IPCSS
	vm.memory.ram[0x30001] = 24; // IPCSO
	v.setUint16(0x30002, 33, true); // IPCSE
	vm.memory.ram[0x30004] = 34; // TUCSS
	vm.memory.ram[0x30005] = 50; // TUCSO
	v.setUint16(0x30006, 0, true);
	v.setUint32(0x30008, payload | (0 << 20) | ((0x20 | 0x04 | 0x02 | 0x01) << 24), true); // DEXT TSE IP TCP
	vm.memory.ram[0x3000d] = 54; // HDRLEN
	v.setUint16(0x3000e, mss, true);
	// two data descriptors: header plus part of the payload, then the rest
	const first = 54 + 1000;
	v.setUint32(0x30010, 0x40000, true);
	v.setUint32(0x30018, first | (1 << 20) | ((0x20 | 0x04) << 24), true);
	vm.memory.ram[0x3001d] = 0x03; // POPTS IXSM TXSM
	v.setUint32(0x30020, 0x40000 + first, true);
	v.setUint32(0x30028, (pkt.length - first) | (1 << 20) | ((0x20 | 0x04 | 0x01 | 0x08) << 24), true);
	nic.write32(TDT, 3);

	assert.equal(sent.length, 3);
	let seq = 0x10000000;
	sent.forEach((f, i) => {
		const n = i < 2 ? mss : payload - 2 * mss;
		assert.equal(f.length, 54 + n);
		assert.equal((f[16] << 8) | f[17], 40 + n, 'IP total length');
		assert.equal((f[18] << 8) | f[19], 0x1234 + i, 'IP id');
		assert.equal(onesSum(f, 14, 34), 0xffff, 'IP header checksum');
		assert.equal(((f[38] << 24) | (f[39] << 16) | (f[40] << 8) | f[41]) >>> 0, seq);
		assert.equal(f[47], i < 2 ? 0x10 : 0x18, 'PSH on the last segment only');
		assert.ok(tcpChecksumOk(f), `TCP checksum of segment ${i}`);
		assert.deepEqual(f.subarray(54), pkt.subarray(54 + i * mss, 54 + i * mss + n));
		seq += n;
	});
	assert.equal(vm.memory.ram[0x3002c] & 1, 1, 'DD on the RS descriptor');
});

test('snapshot round trip keeps the adapter, its rings and its registers', () => {
	const { vm, nic } = e1000Vm();
	setupRx(vm, nic, 8, 0x10000, 0x20000, 7);
	nic.receiveFrame(frameTo(MAC, 64, 1));
	const snap = vm.saveState();
	const vm2 = new VibeDosMachine({ memoryMb: 16 });
	assert.equal(vm2.nicModel, 'ne2k');
	vm2.restoreState(snap);
	assert.equal(vm2.nicModel, 'e1000');
	assert.equal(pciRead32(vm2, E1000_PCI_SLOT, 0) & 0xffff, 0x8086);
	assert.equal(vm2.e1000.read32(RDH), 1);
	assert.equal(vm2.e1000.read32(RCTL), nic.read32(RCTL));
	assert.equal(vm2.e1000.receiveFrame(frameTo(MAC, 64, 2)), true);
	assert.equal(vm2.e1000.read32(RDH), 2);

	// and an NE2000 snapshot switches a machine back
	const vm3 = new VibeDosMachine({ memoryMb: 16 });
	vm2.restoreState(vm3.saveState());
	assert.equal(vm2.nicModel, 'ne2k');
	assert.equal(pciRead32(vm2, 3, 0) & 0xffff, 0x10ec);
});

test('CTRL.RST restores power-on registers', () => {
	const { nic } = e1000Vm();
	nic.write32(RCTL, 2);
	nic.write32(CTRL, 1 << 26);
	assert.equal(nic.read32(RCTL), 0);
	assert.equal(nic.read32(STATUS) & 2, 2);
});

function diskWithVbr(loaderName, fsOem) {
	const disk = new Uint8Array(512 * 2100);
	// MBR: one active partition at LBA 2048
	disk[446] = 0x80;
	disk[446 + 4] = 0x07;
	disk[446 + 8] = 0x00;
	disk[446 + 9] = 0x08;
	disk[510] = 0x55;
	disk[511] = 0xaa;
	const vbr = 2048 * 512;
	disk[vbr] = 0xeb;
	disk[vbr + 1] = 0x52;
	disk[vbr + 2] = 0x90;
	for (let i = 0; i < 8; i++) disk[vbr + 3 + i] = fsOem.charCodeAt(i);
	disk[vbr + 11] = 0x00;
	disk[vbr + 12] = 0x02;
	disk[vbr + 510] = 0x55;
	disk[vbr + 511] = 0xaa;
	// the loader name sits in the boot code, here in UTF-16 in the second sector
	for (let i = 0; i < loaderName.length; i++) disk[vbr + 512 + 40 + i * 2] = loaderName.charCodeAt(i);
	return disk;
}

test('boot disk probe tells BOOTMGR from NTLDR, and a cold boot picks the adapter', () => {
	const reader = (d) => (lba, count) => d.subarray(lba * 512, (lba + count) * 512);
	const vista = diskWithVbr('BOOTMGR', 'NTFS    ');
	assert.deepEqual(probeBootDisk(reader(vista)), { loader: 'bootmgr', partitionLba: 2048, fileSystem: 'ntfs' });
	const xp = diskWithVbr('NTLDR', 'NTFS    ');
	assert.equal(probeBootDisk(reader(xp)).loader, 'ntldr');
	assert.equal(probeBootDisk(reader(new Uint8Array(1024))).loader, 'unknown');

	const vm = new VibeDosMachine({ memoryMb: 16 });
	assert.equal(vm.bootDiskImage(vista, 0x80), true);
	assert.equal(vm.nicModel, 'e1000');
	assert.equal(vm.netNic, vm.e1000);
	const vm2 = new VibeDosMachine({ memoryMb: 16 });
	assert.equal(vm2.bootDiskImage(xp, 0x80), true);
	assert.equal(vm2.nicModel, 'ne2k');
	assert.equal(vm2.netNic, vm2.nic);
	const vm3 = new VibeDosMachine({ memoryMb: 16, nicModel: 'ne2k' });
	vm3.bootDiskImage(vista, 0x80);
	assert.equal(vm3.nicModel, 'ne2k', 'an explicit model wins');
});

test('NT cold boots present QEMU subsystem IDs, older bridges for NTLDR disks', () => {
	const vm = new VibeDosMachine({ memoryMb: 16 });
	assert.equal(pciRead32(vm, 1, 0x2c) >>> 0, 0x70008086, 'power-on default is vendor:device');
	vm.bootDiskImage(diskWithVbr('NTLDR', 'NTFS    '), 0x80);
	assert.equal(pciRead32(vm, 0, 0x2c), 0, 'i440FX 0000:0000');
	assert.equal(pciRead32(vm, 1, 0x2c), 0, 'PIIX3 ISA 0000:0000');
	assert.equal(pciRead32(vm, 1, 0x2c | 0x100) >>> 0, 0x11001af4, 'PIIX3 IDE 1AF4:1100');
	assert.equal(pciRead32(vm, 2, 0x2c) >>> 0, 0x11001af4, 'VGA 1AF4:1100');
	assert.equal(pciRead32(vm, 3, 0x2c) >>> 0, 0x11001af4, 'RTL8029 1AF4:1100');

	const vm2 = new VibeDosMachine({ memoryMb: 16 });
	vm2.bootDiskImage(diskWithVbr('BOOTMGR', 'NTFS    '), 0x80);
	assert.equal(pciRead32(vm2, 0, 0x2c) >>> 0, 0x11001af4, 'newer QEMU gives the bridges 1AF4:1100 too');
	assert.equal(pciRead32(vm2, 3, 0) >>> 0, 0x100e8086, '82540EM');
	assert.equal(pciRead32(vm2, 3, 0x2c) >>> 0, 0x11001af4);

	const vm3 = new VibeDosMachine({ memoryMb: 16 });
	const dos = new Uint8Array(512 * 4);
	dos[510] = 0x55; dos[511] = 0xaa;
	vm3.bootDiskImage(dos, 0x80);
	assert.equal(pciRead32(vm3, 2, 0x2c) >>> 0, 0x11111234, 'a non-NT disk keeps the default IDs');
});
