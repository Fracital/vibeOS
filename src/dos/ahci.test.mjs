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

const {
	AHCI_DEFAULT_MMIO_BASE,
	AHCI_DEVICE_ID,
	AHCI_VENDOR_ID,
	AhciController,
} = await import('./ahci.ts');
const { DosMemory } = await import('./memory.ts');
const { MemoryIdeBlockDevice } = await import('./ide.ts');

function setupAhciRig(sectorCount = 64) {
	const memory = new DosMemory(4);
	const disk = new MemoryIdeBlockDevice(new Uint8Array(sectorCount * 512));
	const ahci = new AhciController();
	ahci.attachToMemory(memory);
	ahci.attachDrive(disk);
	return { memory, disk, ahci, base: AHCI_DEFAULT_MMIO_BASE };
}

function writeCmdSlot(memory, clb, ctba, cmd, lba, count, prdtBuf, prdtBytes, isWrite = false) {
	// Command Header (32 bytes): CFL=5 (20-byte H2D FIS), W bit 6, PRDTL=1 in upper 16 bits
	const flags = 5 | (isWrite ? 0x40 : 0) | (1 << 16);
	memory.write32(clb + 0, flags);
	memory.write32(clb + 4, 0); // PRDBC
	memory.write32(clb + 8, ctba);
	memory.write32(clb + 12, 0);

	// Register H2D FIS (0x27) at ctba
	memory.write8(ctba + 0, 0x27);
	memory.write8(ctba + 1, 0x80); // C=1 (command)
	memory.write8(ctba + 2, cmd);
	memory.write8(ctba + 3, 0);
	memory.write8(ctba + 4, lba & 0xff);
	memory.write8(ctba + 5, (lba >>> 8) & 0xff);
	memory.write8(ctba + 6, (lba >>> 16) & 0xff);
	memory.write8(ctba + 7, 0x40); // LBA mode
	memory.write8(ctba + 8, (lba >>> 24) & 0xff);
	memory.write8(ctba + 9, 0);
	memory.write8(ctba + 10, 0);
	memory.write8(ctba + 11, 0);
	memory.write8(ctba + 12, count & 0xff);
	memory.write8(ctba + 13, (count >>> 8) & 0xff);

	// PRDT entry 0 at ctba + 0x80
	memory.write32(ctba + 0x80, prdtBuf);
	memory.write32(ctba + 0x84, 0);
	memory.write32(ctba + 0x88, 0);
	memory.write32(ctba + 0x8c, (prdtBytes - 1) & 0x3fffff);
}

test('AHCI HBA registers, port signature, and HBA reset', () => {
	const { memory, base } = setupAhciRig();
	assert.equal(AHCI_VENDOR_ID, 0x8086);
	assert.equal(AHCI_DEVICE_ID, 0x2922);

	// PI bit 0 set, CAP sets SNCQ+SAM+PMD and leaves SPM/FBSS clear, port 0 reports ATA signature
	const cap = memory.read32(base + 0x00);
	assert.equal((cap >>> 30) & 1, 1); // SNCQ
	assert.equal((cap >>> 17) & 1, 0); // no port multiplier
	assert.equal((cap >>> 16) & 1, 0); // no FIS-based switching
	assert.equal((cap >>> 18) & 1, 1); // SAM enabled
	assert.equal((cap >>> 15) & 1, 1); // PMD enabled
	assert.equal(memory.read32(base + 0x0c) & 1, 1);
	assert.equal(memory.read32(base + 0x124), 0x00000101);
	assert.equal(memory.read32(base + 0x128) & 0x0f, 3);

	// HBA Reset (GHC.HR) self-clears
	memory.write32(base + 0x04, 0x00000001);
	assert.equal(memory.read32(base + 0x04) & 1, 0);
});

test('AHCI IDENTIFY DEVICE (0xEC) returns 512-byte identify payload', () => {
	const { memory, base } = setupAhciRig(128);
	const clb = 0x100000;
	const fb = 0x101000;
	const ctba = 0x102000;
	const dst = 0x104000;

	memory.write32(base + 0x04, 0x80000002); // AE | IE
	memory.write32(base + 0x100, clb);
	memory.write32(base + 0x108, fb);
	memory.write32(base + 0x114, 0xffffffff); // PxIE
	memory.write32(base + 0x118, 0x00000011); // ST | FRE

	writeCmdSlot(memory, clb, ctba, 0xec, 0, 1, dst, 512, false);
	memory.write32(base + 0x138, 1); // PxCI slot 0

	assert.equal(memory.read32(base + 0x138), 0);
	assert.equal(memory.read32(clb + 4), 512);
	// LBA48 sector count at words 100..101
	const sectorsLo = memory.read16(dst + 200) | (memory.read16(dst + 202) << 16);
	assert.equal(sectorsLo, 128);
});

test('AHCI WRITE DMA EXT (0x35) and READ DMA EXT (0x25) round-trip cleanly', () => {
	const { memory, base } = setupAhciRig(64);
	const clb = 0x100000;
	const fb = 0x101000;
	const ctba = 0x102000;
	const src = 0x104000;
	const dst = 0x106000;

	memory.write32(base + 0x04, 0x80000002);
	memory.write32(base + 0x100, clb);
	memory.write32(base + 0x108, fb);
	memory.write32(base + 0x118, 0x00000011);

	for (let i = 0; i < 1024; i++) {
		memory.write8(src + i, (i * 37 + 11) & 0xff);
	}

	writeCmdSlot(memory, clb, ctba, 0x35, 5, 2, src, 1024, true);
	memory.write32(base + 0x138, 1);
	assert.equal(memory.read32(base + 0x138), 0);

	writeCmdSlot(memory, clb, ctba, 0x25, 5, 2, dst, 1024, false);
	memory.write32(base + 0x138, 1);
	assert.equal(memory.read32(base + 0x138), 0);

	for (let i = 0; i < 1024; i++) {
		assert.equal(memory.read8(dst + i), (i * 37 + 11) & 0xff);
	}
});
