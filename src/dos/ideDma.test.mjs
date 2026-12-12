import test from 'node:test';
import assert from 'node:assert/strict';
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
const {
	IdeController,
	IDE_BUSMASTER_IO_BASE,
	BM_CMD_START,
	BM_CMD_READ,
	BM_ST_ACTIVE,
	BM_ST_ERROR,
	BM_ST_INTR,
} = await import('./ide.ts');
const { PciBus } = await import('./pci.ts');

const BM = IDE_BUSMASTER_IO_BASE;

function patternDisk(sectors) {
	const img = new Uint8Array(sectors * 512);
	for (let s = 0; s < sectors; s++) {
		for (let i = 0; i < 512; i++) img[s * 512 + i] = (s * 7 + i) & 0xff;
	}
	return img;
}

function rig(sectors = 4096) {
	const mem = new DosMemory({ memoryMb: 8 });
	const ide = new IdeController();
	let irqs = 0;
	ide.attachToMemory(mem);
	const img = patternDisk(sectors);
	ide.attachDrive(0, img);
	// count IRQ14 assertions without a PIC in the loop
	ide['onIrq'] = () => { irqs++; };
	return { mem, ide, img, irqs: () => irqs };
}

function writePrdTable(mem, at, entries) {
	entries.forEach((e, i) => {
		mem.writePhys32(at + i * 8, e.addr);
		const count = e.bytes === 0x10000 ? 0 : e.bytes;
		mem.writePhys32(at + i * 8 + 4, (count & 0xffff) | (i === entries.length - 1 && e.eot !== false ? 0x80000000 : 0));
	});
}

function issueLba28(mem, cmd, lba, count) {
	mem.out8(0x1f2, count & 0xff);
	mem.out8(0x1f3, lba & 0xff);
	mem.out8(0x1f4, (lba >>> 8) & 0xff);
	mem.out8(0x1f5, (lba >>> 16) & 0xff);
	mem.out8(0x1f6, 0xe0 | ((lba >>> 24) & 0x0f));
	mem.out8(0x1f7, cmd);
}

function issueLba48(mem, cmd, lba, count) {
	const hi = Math.floor(lba / 0x1000000);
	mem.out8(0x1f2, (count >>> 8) & 0xff);
	mem.out8(0x1f3, hi & 0xff);
	mem.out8(0x1f4, (hi >>> 8) & 0xff);
	mem.out8(0x1f5, (hi >>> 16) & 0xff);
	mem.out8(0x1f2, count & 0xff);
	mem.out8(0x1f3, lba & 0xff);
	mem.out8(0x1f4, (lba >>> 8) & 0xff);
	mem.out8(0x1f5, (lba >>> 16) & 0xff);
	mem.out8(0x1f6, 0x40);
	mem.out8(0x1f7, cmd);
}

function readGuest(mem, addr, len) {
	const out = new Uint8Array(len);
	for (let i = 0; i < len; i++) out[i] = mem.readPhys8(addr + i);
	return out;
}

function identify(mem) {
	mem.out8(0x1f6, 0xa0);
	mem.out8(0x1f7, 0xec);
	const w = new Uint16Array(256);
	for (let i = 0; i < 256; i++) w[i] = mem.in16(0x1f0);
	return w;
}

test('IDENTIFY advertises DMA, UDMA modes and 48-bit LBA', () => {
	const { mem } = rig(4096);
	const w = identify(mem);
	assert.equal(w[49] & 0x0100, 0x0100, 'DMA supported bit');
	assert.equal(w[53] & 0x0004, 0x0004, 'word 88 valid');
	assert.equal(w[63] & 0x0007, 0x0007, 'MWDMA 0..2');
	assert.equal(w[88] & 0x003f, 0x003f, 'UDMA 0..5');
	assert.equal(w[83] & 0x0400, 0x0400, '48-bit supported');
	assert.equal(w[86] & 0x0400, 0x0400, '48-bit enabled');
	assert.equal(w[100] | (w[101] << 16), 4096);

	// SET FEATURES transfer mode UDMA4 shows in word 88's high byte
	mem.out8(0x1f1, 0x03);
	mem.out8(0x1f2, 0x44);
	mem.out8(0x1f7, 0xef);
	assert.equal(mem.in8(0x1f7) & 0x01, 0);
	assert.equal(identify(mem)[88] >>> 8, 1 << 4);
	// UDMA7 does not exist on this drive
	mem.out8(0x1f1, 0x03);
	mem.out8(0x1f2, 0x47);
	mem.out8(0x1f7, 0xef);
	assert.equal(mem.in8(0x1f7) & 0x01, 1);
});

test('READ DMA walks a multi-entry PRD table, sets INTR and clears ACTIVE on an exact fit', () => {
	const { mem, img, irqs } = rig();
	// three regions: 512 bytes, 1024 bytes ending at a 64 KiB boundary, 2560 bytes above 1 MiB
	const prdt = 0x9000;
	const regions = [
		{ addr: 0x20000, bytes: 512 },
		{ addr: 0x2fc00, bytes: 1024 },
		{ addr: 0x150000, bytes: 2560 },
	];
	writePrdTable(mem, prdt, regions);
	mem.out32(BM + 4, prdt);
	mem.out8(BM + 0, BM_CMD_READ);
	issueLba28(mem, 0xc8, 10, 8);
	// the drive holds DRQ until the engine starts
	assert.equal(mem.in8(0x3f6) & 0x08, 0x08);
	assert.equal(irqs(), 0);
	mem.out8(BM + 0, BM_CMD_READ | BM_CMD_START);
	assert.equal(irqs(), 1);
	const st = mem.in8(BM + 2);
	assert.equal(st & BM_ST_INTR, BM_ST_INTR);
	assert.equal(st & BM_ST_ACTIVE, 0, 'exact fit clears ACTIVE');
	assert.equal(st & BM_ST_ERROR, 0);
	assert.equal(mem.in8(0x1f7), 0x50);
	let off = 10 * 512;
	for (const r of regions) {
		assert.deepEqual(readGuest(mem, r.addr, r.bytes), img.subarray(off, off + r.bytes));
		off += r.bytes;
	}
	// write-1-to-clear INTR, stop the engine
	mem.out8(BM + 2, BM_ST_INTR);
	assert.equal(mem.in8(BM + 2) & BM_ST_INTR, 0);
	mem.out8(BM + 0, 0);
});

test('start bit before the command and a 64 KiB (count 0) PRD entry', () => {
	const { mem, img } = rig();
	const prdt = 0x9000;
	writePrdTable(mem, prdt, [{ addr: 0x200000, bytes: 0x10000 }]);
	mem.out32(BM + 4, prdt);
	mem.out8(BM + 0, BM_CMD_READ | BM_CMD_START);
	issueLba28(mem, 0xc8, 0, 128);
	assert.deepEqual(readGuest(mem, 0x200000, 0x10000), img.subarray(0, 0x10000));
	assert.equal(mem.in8(BM + 2) & (BM_ST_ACTIVE | BM_ST_INTR), BM_ST_INTR);
});

test('PRD table larger than the transfer leaves ACTIVE set; shorter sets ERROR and ERR', () => {
	const { mem } = rig();
	const prdt = 0x9000;
	writePrdTable(mem, prdt, [{ addr: 0x30000, bytes: 4096 }]);
	mem.out32(BM + 4, prdt);
	mem.out8(BM + 0, BM_CMD_READ | BM_CMD_START);
	issueLba28(mem, 0xc8, 0, 2);
	assert.equal(mem.in8(BM + 2) & (BM_ST_ACTIVE | BM_ST_INTR), BM_ST_ACTIVE | BM_ST_INTR);
	mem.out8(BM + 0, 0);
	mem.out8(BM + 2, BM_ST_INTR | BM_ST_ERROR);

	writePrdTable(mem, prdt, [{ addr: 0x30000, bytes: 512 }]);
	mem.out8(BM + 0, BM_CMD_READ | BM_CMD_START);
	issueLba28(mem, 0xc8, 0, 4);
	assert.equal(mem.in8(BM + 2) & BM_ST_ERROR, BM_ST_ERROR);
	assert.equal(mem.in8(0x1f7) & 0x01, 0x01);
	assert.equal(mem.in8(0x1f1), 0x04);
});

test('WRITE DMA EXT gathers from several regions into a 48-bit LBA and reads back over PIO EXT', () => {
	const { mem, ide } = rig(70000);
	const prdt = 0x9000;
	const regions = [
		{ addr: 0x40000, bytes: 1536 },
		{ addr: 0x180000, bytes: 512 },
	];
	for (let i = 0; i < 2048; i++) {
		const r = i < 1536 ? regions[0].addr + i : regions[1].addr + (i - 1536);
		mem.writePhys8(r, (i * 13 + 5) & 0xff);
	}
	writePrdTable(mem, prdt, regions);
	mem.out32(BM + 4, prdt);
	const lba = 0x10005; // above 16 bits, exercises the HOB registers
	issueLba48(mem, 0x35, lba, 4);
	mem.out8(BM + 0, BM_CMD_START);
	assert.equal(mem.in8(BM + 2) & (BM_ST_ACTIVE | BM_ST_INTR | BM_ST_ERROR), BM_ST_INTR);
	mem.out8(BM + 0, 0);

	issueLba48(mem, 0x24, lba, 4);
	const back = new Uint8Array(2048);
	for (let i = 0; i < 1024; i++) {
		const w = mem.in16(0x1f0);
		back[i * 2] = w & 0xff;
		back[i * 2 + 1] = w >>> 8;
	}
	for (let i = 0; i < 2048; i++) assert.equal(back[i], (i * 13 + 5) & 0xff, `byte ${i}`);
	assert.equal(mem.in8(0x1f7), 0x50);
	assert.ok(ide.exportState().busMaster);
});

test('HOB readback, READ NATIVE MAX EXT and out-of-range DMA abort', () => {
	const { mem } = rig(70000);
	mem.out8(0x1f6, 0x40);
	mem.out8(0x1f7, 0x27);
	mem.out8(0x3f6, 0x80); // HOB
	const hi = mem.in8(0x1f3);
	mem.out8(0x3f6, 0x00);
	const lo = mem.in8(0x1f3) | (mem.in8(0x1f4) << 8) | (mem.in8(0x1f5) << 16);
	assert.equal(lo + hi * 0x1000000, 69999);

	issueLba28(mem, 0xc8, 69999, 2);
	assert.equal(mem.in8(0x1f7) & 0x01, 1);
	assert.equal(mem.in8(0x1f1), 0x10, 'IDNF');
});

test('READ DMA EXT of 1024 sectors spans several internal chunks', () => {
	const { mem, img } = rig(4096);
	const prdt = 0x9000;
	const regions = [];
	for (let i = 0; i < 8; i++) regions.push({ addr: 0x100000 + i * 0x10000, bytes: 0x10000 });
	writePrdTable(mem, prdt, regions);
	mem.out32(BM + 4, prdt);
	mem.out8(BM + 0, BM_CMD_READ | BM_CMD_START);
	issueLba48(mem, 0x25, 100, 1024);
	assert.equal(mem.in8(BM + 2) & (BM_ST_ACTIVE | BM_ST_ERROR | BM_ST_INTR), BM_ST_INTR);
	assert.deepEqual(readGuest(mem, 0x100000, 1024 * 512), img.subarray(100 * 512, 1124 * 512));
});

test('PIIX3 IDE BAR4 relocation moves the BMIDE window', () => {
	const mem = new DosMemory({ memoryMb: 4 });
	const ide = new IdeController();
	ide.attachToMemory(mem);
	const pci = new PciBus({
		ideBusMasterIoBase: ide.busMasterIoBase,
		onIdeBar4Relocate: (b) => ide.relocateBusMaster(mem, b),
	});
	pci.attachToMemory(mem);
	mem.out32(0xcf8, 0x80000900 | 0x20);
	assert.equal(mem.in32(0xcfc), BM | 1);
	mem.out32(0xcfc, 0xd001);
	mem.out32(0xd004, 0x12340);
	assert.equal(mem.in32(0xd004), 0x12340);
	assert.equal(mem.in8(BM + 4), 0xff, 'old window no longer decodes');
});
