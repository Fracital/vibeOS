import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { OverlayBlockDevice, sectorsForDrive, vmResumeState } = await import('./vmSnapshotOverlay.ts');
const { MemoryBlockDevice } = await import('../storage/fs/blockDevice.ts');

const sector = (fill) => Buffer.alloc(512, fill).toString('base64');

test('the next start restores the suspended state, else the built-in one unless discarded', () => {
	const store = (suspended, discarded) => ({
		getSuspendedState: () => suspended,
		isSavedStateDiscarded: () => discarded,
	});
	const vm = { id: 'vibedos-winxp', stateImageUrl: '/vibedos-states/winxp.vds.br' };
	assert.equal(vmResumeState(vm, store({ stateBytes: new ArrayBuffer(4), savedAt: 7 }, false)).kind, 'suspended');
	assert.equal(vmResumeState(vm, store(undefined, false)).kind, 'builtin');
	assert.equal(vmResumeState(vm, store(undefined, true)).kind, 'none');
	assert.equal(vmResumeState({ id: 'x' }, store(undefined, false)).kind, 'none');
});

test('sector layers stack device dirty, IDE copy-on-write, then AHCI for drive 0x80', () => {
	const meta = {
		ide: {
			drives: [
				{ deviceDirtySectors: [{ lba: 1, dataB64: sector(1) }, { lba: 2, dataB64: sector(1) }], cowSectors: [{ lba: 2, dataB64: sector(2) }] },
				null,
			],
		},
		ahci: { cowSectors: [{ lba: 3, data: sector(3) }] },
		bios: { extraDiskDirtySectors: [{ drive: 0, sectors: [{ lba: 0, dataB64: sector(9) }] }] },
	};
	const hd = sectorsForDrive(meta, 0x80);
	assert.deepEqual([...hd.keys()].sort(), [1, 2, 3]);
	assert.equal(hd.get(2)[0], 2);
	assert.equal(hd.get(3)[0], 3);
	assert.equal(sectorsForDrive(meta, 0).get(0)[0], 9);
	assert.equal(sectorsForDrive(meta, 0x81).size, 0);
});

test('OverlayBlockDevice patches reads that cross written sectors and leaves the base intact', async () => {
	const base = new Uint8Array(4096);
	const dev = new OverlayBlockDevice(new MemoryBlockDevice(base), new Map([[2, new Uint8Array(512).fill(7)]]));
	const span = await dev.read(1000, 1000);
	assert.equal(span[1024 - 1000 - 1], 0);
	assert.equal(span[1024 - 1000], 7);
	assert.equal(span[1535 - 1000], 7);
	assert.equal(span[1536 - 1000], 0);
	assert.equal(base[1024], 0);
	const clean = await dev.read(0, 512);
	assert.equal(clean.every((b) => b === 0), true);
});
