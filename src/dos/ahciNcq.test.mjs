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

const { AHCI_DEFAULT_MMIO_BASE, AhciController } = await import('./ahci.ts');
const { DosMemory } = await import('./memory.ts');
const { MemoryIdeBlockDevice } = await import('./ide.ts');

const BASE = AHCI_DEFAULT_MMIO_BASE;
const CLB = 0x100000;
const FB = 0x101000;
const CT = 0x110000; // one 0x100-byte command table per slot

function rig(sectors = 256, readOnly = false) {
	const memory = new DosMemory({ memoryMb: 8 });
	const img = new Uint8Array(sectors * 512);
	for (let i = 0; i < img.length; i++) img[i] = (i * 11 + (i >>> 9)) & 0xff;
	const disk = new MemoryIdeBlockDevice(img, readOnly);
	const ahci = new AhciController();
	ahci.attachToMemory(memory);
	ahci.attachDrive(disk, { readOnly });
	memory.write32(BASE + 0x04, 0x80000002);
	memory.write32(BASE + 0x100, CLB);
	memory.write32(BASE + 0x108, FB);
	memory.write32(BASE + 0x114, 0xffffffff);
	memory.write32(BASE + 0x118, 0x11);
	return { memory, img, ahci };
}

function slot(memory, s, fis, prds, write) {
	const ct = CT + s * 0x100;
	const hdr = CLB + s * 32;
	memory.write32(hdr, 5 | (write ? 0x40 : 0) | (prds.length << 16));
	memory.write32(hdr + 4, 0);
	memory.write32(hdr + 8, ct);
	memory.write32(hdr + 12, 0);
	for (let i = 0; i < 20; i++) memory.write8(ct + i, fis[i] ?? 0);
	prds.forEach((p, i) => {
		memory.write32(ct + 0x80 + i * 16, p.addr);
		memory.write32(ct + 0x84 + i * 16, 0);
		memory.write32(ct + 0x88 + i * 16, 0);
		memory.write32(ct + 0x8c + i * 16, p.bytes - 1);
	});
}

function fpdma(cmd, tag, lba, count) {
	return [
		0x27, 0x80, cmd, count & 0xff,
		lba & 0xff, (lba >>> 8) & 0xff, (lba >>> 16) & 0xff, 0x40,
		(lba >>> 24) & 0xff, 0, 0, (count >>> 8) & 0xff,
		tag << 3, 0, 0, 0,
	];
}

function h2d(cmd, lba, count, features = 0) {
	return [
		0x27, 0x80, cmd, features,
		lba & 0xff, (lba >>> 8) & 0xff, (lba >>> 16) & 0xff, 0x40,
		(lba >>> 24) & 0xff, 0, 0, 0,
		count & 0xff, (count >>> 8) & 0xff, 0, 0,
	];
}

function readMem(memory, addr, len) {
	const out = new Uint8Array(len);
	for (let i = 0; i < len; i++) out[i] = memory.read8(addr + i);
	return out;
}

test('NCQ: three queued reads complete through Set Device Bits and clear their PxSACT tags', () => {
	const { memory, img } = rig();
	const jobs = [
		{ s: 0, tag: 0, lba: 7, n: 2, dst: 0x200000 },
		{ s: 5, tag: 5, lba: 40, n: 1, dst: 0x210000 },
		{ s: 31, tag: 31, lba: 100, n: 8, dst: 0x220000 },
	];
	let mask = 0;
	for (const j of jobs) {
		slot(memory, j.s, fpdma(0x60, j.tag, j.lba, j.n), [{ addr: j.dst, bytes: j.n * 512 }], false);
		mask = (mask | (1 << j.s)) >>> 0;
	}
	memory.write32(BASE + 0x134, mask); // PxSACT first, as the AHCI spec requires
	assert.equal(memory.read32(BASE + 0x134) >>> 0, mask);
	memory.write32(BASE + 0x138, mask);
	assert.equal(memory.read32(BASE + 0x138), 0, 'PxCI cleared');
	assert.equal(memory.read32(BASE + 0x134), 0, 'every tag completed');
	assert.equal(memory.read32(BASE + 0x110) & 0x08, 0x08, 'PxIS.SDBS');
	assert.equal(memory.read8(FB + 0x58), 0xa1, 'SDB FIS type');
	for (const j of jobs) {
		assert.deepEqual(readMem(memory, j.dst, j.n * 512), img.subarray(j.lba * 512, (j.lba + j.n) * 512));
		assert.equal(memory.read32(CLB + j.s * 32 + 4), j.n * 512, 'PRDBC');
	}
});

test('NCQ write then read back with the sector count in the features field', () => {
	const { memory } = rig();
	const src = 0x230000;
	for (let i = 0; i < 1536; i++) memory.write8(src + i, (i * 7 + 3) & 0xff);
	slot(memory, 2, fpdma(0x61, 2, 20, 3), [{ addr: src, bytes: 1536 }], true);
	memory.write32(BASE + 0x134, 1 << 2);
	memory.write32(BASE + 0x138, 1 << 2);
	assert.equal(memory.read32(BASE + 0x134), 0);
	slot(memory, 3, fpdma(0x60, 3, 20, 3), [{ addr: 0x240000, bytes: 1536 }], false);
	memory.write32(BASE + 0x134, 1 << 3);
	memory.write32(BASE + 0x138, 1 << 3);
	for (let i = 0; i < 1536; i++) assert.equal(memory.read8(0x240000 + i), (i * 7 + 3) & 0xff);
});

test('NCQ error: TFES halts the port, READ LOG EXT 10h names the tag, restart recovers', () => {
	const { memory } = rig(64);
	slot(memory, 4, fpdma(0x60, 4, 63, 2), [{ addr: 0x200000, bytes: 1024 }], false);
	memory.write32(BASE + 0x134, 1 << 4);
	memory.write32(BASE + 0x138, 1 << 4);
	assert.notEqual(memory.read32(BASE + 0x110) & 0x40000000, 0, 'TFES');
	assert.equal(memory.read32(BASE + 0x120) & 0x01, 0x01, 'TFD ERR');
	assert.equal(memory.read32(BASE + 0x134), 1 << 4, 'failed tag still outstanding');

	// error handling: stop the engine (clears PxSACT), clear PxIS, restart, read log 10h
	memory.write32(BASE + 0x118, 0x10);
	assert.equal(memory.read32(BASE + 0x134), 0);
	memory.write32(BASE + 0x110, 0xffffffff);
	memory.write32(BASE + 0x118, 0x11);
	slot(memory, 0, h2d(0x2f, 0x10, 1), [{ addr: 0x250000, bytes: 512 }], false);
	memory.write32(BASE + 0x138, 1);
	assert.equal(memory.read32(BASE + 0x138), 0);
	const log = readMem(memory, 0x250000, 512);
	assert.equal(log[0], 4, 'failed tag, NQ clear');
	assert.equal(log[3], 0x10, 'IDNF');
	assert.equal(log.reduce((a, b) => a + b, 0) & 0xff, 0, 'checksum');
});

test('non-queued out-of-range read reports IDNF with TFES instead of returning zeros', () => {
	const { memory } = rig(16);
	slot(memory, 0, h2d(0x25, 15, 4), [{ addr: 0x200000, bytes: 2048 }], false);
	memory.write32(BASE + 0x138, 1);
	assert.equal(memory.read32(BASE + 0x120), 0x1051);
	assert.notEqual(memory.read32(BASE + 0x110) & 0x40000000, 0);
});

test('writes to a read-only disk go to a copy-on-write overlay that reads and snapshots see', () => {
	const { memory, img, ahci } = rig(64, true);
	const original = img.slice(10 * 512, 11 * 512);
	const src = 0x230000;
	for (let i = 0; i < 512; i++) memory.write8(src + i, 0xa5);
	slot(memory, 0, h2d(0x35, 10, 1), [{ addr: src, bytes: 512 }], true);
	memory.write32(BASE + 0x138, 1);
	assert.deepEqual(img.subarray(10 * 512, 11 * 512), original, 'base image untouched');
	slot(memory, 1, h2d(0x25, 10, 1), [{ addr: 0x240000, bytes: 512 }], false);
	memory.write32(BASE + 0x138, 2);
	assert.equal(memory.read8(0x240000), 0xa5);
	assert.equal(memory.read8(0x2401ff), 0xa5);

	const st = JSON.parse(JSON.stringify(ahci.exportState()));
	assert.equal(st.cowSectors.length, 1);
	const again = rig(64, true);
	again.ahci.importState(st, again.memory);
	slot(again.memory, 0, h2d(0x25, 10, 1), [{ addr: 0x240000, bytes: 512 }], false);
	again.memory.write32(BASE + 0x138, 1);
	assert.equal(again.memory.read8(0x240100), 0xa5, 'overlay survives a snapshot round trip');
});

test('PxFBS and PxSNTF read zero; PxCI written while stopped runs when ST is set', () => {
	const { memory, img } = rig();
	assert.equal(memory.read32(BASE + 0x140), 0);
	assert.equal(memory.read32(BASE + 0x13c), 0);
	memory.write32(BASE + 0x118, 0x10); // stop
	slot(memory, 0, h2d(0xc8, 3, 1), [{ addr: 0x200000, bytes: 512 }], false);
	memory.write32(BASE + 0x138, 1);
	assert.equal(memory.read32(BASE + 0x138), 1, 'held while stopped');
	memory.write32(BASE + 0x118, 0x11);
	assert.equal(memory.read32(BASE + 0x138), 0);
	assert.deepEqual(readMem(memory, 0x200000, 512), img.subarray(3 * 512, 4 * 512));
});
