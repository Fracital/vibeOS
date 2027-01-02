import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier === 'chrome-tabs' || specifier.startsWith('chrome-tabs/')) {
			return { shortCircuit: true, url: 'data:text/javascript,export default class {};' };
		}
		if (specifier.startsWith('.')) {
			const parentDir = context.parentURL ? dirname(fileURLToPath(context.parentURL)) : process.cwd();
			if (specifier.endsWith('.js')) {
				const tsPath = resolve(parentDir, specifier.slice(0, -3) + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier.slice(0, -3) + '.ts', context);
				}
			}
			if (!/\.[a-z]+$/i.test(specifier)) {
				const tsPath = resolve(parentDir, specifier + '.ts');
				if (existsSync(tsPath)) {
					return next(specifier + '.ts', context);
				}
				const indexTsPath = resolve(parentDir, specifier, 'index.ts');
				if (existsSync(indexTsPath)) {
					return next(specifier + '/index.ts', context);
				}
			}
		}
		return next(specifier, context);
	},
	load(url, context, next) {
		if (url.split('?')[0].endsWith('.css')) {
			return { format: 'module', shortCircuit: true, source: 'export default "";' };
		}
		return next(url, context);
	},
});

// Minimal browser globals for importing browser-oriented vibeBox modules under Node.
if (typeof globalThis.location === 'undefined') {
	globalThis.location = {
		href: 'http://localhost:4321/',
		origin: 'http://localhost:4321',
		protocol: 'http:',
		hostname: 'localhost',
		port: '4321',
		search: '',
		pathname: '/',
	};
}
if (typeof globalThis.window === 'undefined') {
	globalThis.window = globalThis;
}
if (typeof globalThis.localStorage === 'undefined') {
	const store = new Map();
	globalThis.localStorage = {
		getItem: (k) => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => {
			store.set(String(k), String(v));
		},
		removeItem: (k) => {
			store.delete(k);
		},
		clear: () => {
			store.clear();
		},
	};
}

const { shouldRestoreSavedState, shouldHoldSplashForBoot, shouldFetchInitialHdaChunks, selectBootDrive } = await import('./vibeDosBridge.ts');
const { rustEngineFallbackReason } = await import('./vibeRustEngine.ts');
const { buildNewVmConfig, vbOsIconFile } = await import('./wizard.ts');
const { createDefaultVms, vibeBoxStore } = await import('./model.ts');

function makeBootSector(bootable = true) {
	const buf = new Uint8Array(512);
	if (bootable) {
		buf[510] = 0x55;
		buf[511] = 0xaa;
	}
	return buf;
}

function makeElToritoIso(bootable = true) {
	const sectorSize = 2048;
	const buf = new Uint8Array(19 * sectorSize);
	const off = 17 * sectorSize;
	// ISO 9660 signature "CD001"
	buf[off] = 0x00;
	buf[off + 1] = 0x43;
	buf[off + 2] = 0x44;
	buf[off + 3] = 0x30;
	buf[off + 4] = 0x30;
	buf[off + 5] = 0x31;
	buf[off + 6] = 0x01;
	if (bootable) {
		const sig = 'EL TORITO SPECIFICATION';
		for (let i = 0; i < sig.length; i++) {
			buf[off + 7 + i] = sig.charCodeAt(i);
		}
	}
	return buf;
}

test('shouldRestoreSavedState skips snapshots on cold boot, bootMenu, discarded state, or missing URL', () => {
	const vm = { stateImageUrl: '/vibedos-states/win98.vds.br', bootMenu: false };
	assert.equal(shouldRestoreSavedState(vm, undefined, false), true);
	assert.equal(shouldRestoreSavedState(vm, { cold: false }, false), true);
	assert.equal(shouldRestoreSavedState(vm, { cold: true }, false), false);
	assert.equal(shouldRestoreSavedState(vm, { cold: false }, true), false);
	assert.equal(shouldRestoreSavedState({ ...vm, bootMenu: true }, { cold: false }, false), false);
	assert.equal(shouldRestoreSavedState({ stateImageUrl: undefined, bootMenu: false }, undefined, false), false);
	assert.equal(shouldRestoreSavedState({ stateImageUrl: '   ', bootMenu: false }, undefined, false), false);
});

test('shouldHoldSplashForBoot never hides BIOS/text output on cold boot, bootMenu, or non-Windows OS', () => {
	assert.equal(shouldHoldSplashForBoot({ osFamily: 'win7', bootMenu: false }, { cold: false }), true);
	assert.equal(shouldHoldSplashForBoot({ osFamily: 'win7', bootMenu: false }, { cold: true }), false);
	assert.equal(shouldHoldSplashForBoot({ osFamily: 'win7', bootMenu: true }, { cold: false }), false);
	for (const osFamily of ['dos', 'linux', 'archlinux', 'debian', 'freebsd', 'kolibri', 'reactos', 'other']) {
		assert.equal(
			shouldHoldSplashForBoot({ osFamily, bootMenu: false }, { cold: false }),
			false,
			`expected splashHold disabled for ${osFamily}`
		);
	}
});

test('selectBootDrive respects bootOrder and skips empty or non-bootable floppy/CD', () => {
	const bootHda = makeBootSector(true);
	const bootFda = makeBootSector(true);
	const dataFda = makeBootSector(false);
	const bootIso = makeElToritoIso(true);
	const dataIso = makeElToritoIso(false);

	// Empty floppy in ['fda', 'hda', 'cdrom'] boots hard disk 0x80 cleanly.
	assert.equal(
		selectBootDrive(['fda', 'hda', 'cdrom'], { fdaBytes: null, hdaBootSector: bootHda, hasHda: true }),
		0x80
	);

	// Non-bootable data floppy in ['fda', 'hda', 'cdrom'] skips floppy and boots hard disk 0x80.
	assert.equal(
		selectBootDrive(['fda', 'hda', 'cdrom'], { fdaBytes: dataFda, hdaBootSector: bootHda, hasHda: true }),
		0x80
	);

	// Bootable floppy first in ['fda', 'hda', 'cdrom'] boots floppy 0x00.
	assert.equal(
		selectBootDrive(['fda', 'hda', 'cdrom'], { fdaBytes: bootFda, hdaBootSector: bootHda, hasHda: true }),
		0x00
	);

	// Hard disk first in ['hda', 'cdrom', 'fda'] boots hard disk 0x80 even when floppy and ISO are bootable.
	assert.equal(
		selectBootDrive(['hda', 'cdrom', 'fda'], {
			fdaBytes: bootFda,
			hdaBootSector: bootHda,
			hasHda: true,
			cdromBytes: bootIso,
		}),
		0x80
	);

	// Bootable El Torito ISO first in ['cdrom', 'hda', 'fda'] boots CD-ROM 0xe0.
	assert.equal(
		selectBootDrive(['cdrom', 'hda', 'fda'], { hdaBootSector: bootHda, hasHda: true, cdromBytes: bootIso }),
		0xe0
	);

	// Non-bootable data ISO first in ['cdrom', 'hda', 'fda'] skips CD-ROM and boots hard disk 0x80.
	assert.equal(
		selectBootDrive(['cdrom', 'hda', 'fda'], { hdaBootSector: bootHda, hasHda: true, cdromBytes: dataIso }),
		0x80
	);

	// Empty bootOrder falls back to bootable hard disk.
	assert.equal(
		selectBootDrive([], { fdaBytes: dataFda, hdaBootSector: bootHda, hasHda: true }),
		0x80
	);
});

test('rustEngineFallbackReason falls back cleanly to TS on cold boot, missing/discarded snapshot, and partfile disks', () => {
	const baseVm = buildNewVmConfig({
		id: 'test-rust-fallback-vm',
		name: 'Test DOS',
		osFamily: 'dos',
	});
	baseVm.stateImageUrl = '/vibedos-states/msdos.vds.br';
	baseVm.presetKey = 'vibedos-msdos';

	assert.equal(rustEngineFallbackReason(baseVm, { cold: false }), null);
	assert.ok(rustEngineFallbackReason(baseVm, { cold: true }));
	assert.ok(rustEngineFallbackReason({ ...baseVm, bootMenu: true }, { cold: false }));
	assert.ok(rustEngineFallbackReason({ ...baseVm, stateImageUrl: undefined }, { cold: false }));
	assert.ok(
		rustEngineFallbackReason(
			{
				...baseVm,
				storage: {
					hda: {
						kind: 'hda',
						source: 'remote',
						label: 'xp.img',
						url: 'https://pixelsuft.github.io/SandboXP/xp_out/xp.img',
						useParts: true,
					},
				},
			},
			{ cold: false }
		)
	);
});

test('buildNewVmConfig sets cpuCount >= 2, authentic OS icon/group, sane RAM/VRAM, and cold-boot ISO setup', () => {
	const win11 = buildNewVmConfig({
		id: 'custom-win11',
		name: 'My Windows 11',
		osFamily: 'win11',
	});
	assert.ok((win11.cpuCount ?? 0) >= 2);
	assert.equal(win11.group, 'Windows');
	assert.ok(win11.memoryMb >= 1024);
	assert.ok(win11.vgaMemoryMb >= 16);
	assert.equal(win11.vramMb, win11.vgaMemoryMb);
	assert.equal(win11.acpi, true);
	assert.match(vbOsIconFile(win11.osFamily), /^os_win/i);

	const reactos = buildNewVmConfig({
		id: 'custom-reactos',
		name: 'My ReactOS',
		osFamily: 'reactos',
		uploadedSlot: {
			kind: 'cdrom',
			source: 'upload',
			label: 'ReactOS-LiveCD.iso',
			size: 120 * 1024 * 1024,
			uploadId: 'upload-test-iso',
		},
		selectedPreset: {
			...win11,
			stateImageUrl: '/vibedos-states/should-be-skipped.vds.br',
		},
	});
	assert.ok((reactos.cpuCount ?? 0) >= 2);
	assert.equal(reactos.stateImageUrl, undefined);
	assert.deepEqual(reactos.bootOrder, ['cdrom', 'hda', 'fda']);
	assert.equal(reactos.storage.cdrom?.label, 'ReactOS-LiveCD.iso');
});

test('vibeBoxStore persists settings roundtrip for CPU, RAM, VRAM, 3D, audio, network, USB, bootOrder, and storage', () => {
	const vm = buildNewVmConfig({
		id: 'settings-roundtrip-vm',
		name: 'Roundtrip VM',
		osFamily: 'win7',
	});
	vm.cpuCount = 4;
	vm.memoryMb = 1024;
	vm.vgaMemoryMb = 32;
	vm.vramMb = 32;
	vm.enable3d = false;
	vm.audioEnabled = false;
	vm.usbEnabled = true;
	vm.bootOrder = ['hda', 'cdrom'];
	vm.adapters[0].attachment = 'none';
	vm.adapters[0].enabled = false;
	vm.adapters[0].cableConnected = false;
	vm.storage.cdrom = {
		kind: 'cdrom',
		source: 'remote',
		label: 'install.iso',
		url: 'https://example.invalid/install.iso',
	};

	vibeBoxStore.upsertVm(vm);
	const saved = vibeBoxStore.getVm('settings-roundtrip-vm');
	assert.ok(saved);
	assert.equal(saved.cpuCount, 4);
	assert.equal(saved.memoryMb, 1024);
	assert.equal(saved.vgaMemoryMb, 32);
	assert.equal(saved.vramMb, 32);
	assert.equal(saved.enable3d, false);
	assert.equal(saved.audioEnabled, false);
	assert.equal(saved.usbEnabled, true);
	assert.deepEqual(saved.bootOrder, ['hda', 'cdrom']);
	assert.equal(saved.adapters[0].attachment, 'none');
	assert.equal(saved.adapters[0].enabled, false);
	assert.equal(saved.adapters[0].cableConnected, false);
	assert.equal(saved.storage.cdrom?.url, 'https://example.invalid/install.iso');

	// Eject optical drive and verify persistence.
	delete saved.storage.cdrom;
	vibeBoxStore.upsertVm(saved);
	const afterEject = vibeBoxStore.getVm('settings-roundtrip-vm');
	assert.equal(afterEject?.storage.cdrom, undefined);

	vibeBoxStore.removeVm('settings-roundtrip-vm');
});

test('createDefaultVms preserves cpuCount=1 on 1-vCPU presets', () => {
	const defaults = createDefaultVms();
	const byId = new Map(defaults.map((vm) => [vm.id, vm]));
	for (const id of [
		'vibedos-wince211',
		'vibedos-wince3',
		'vibedos-wince500',
		'vibedos-wince600',
		'vibedos-wince800',
		'vibedos-winnt31',
		'vibedos-winxp-x64',
		'vibedos-win101',
	]) {
		const vm = byId.get(id);
		assert.ok(vm, `missing preset ${id}`);
		assert.equal(vm.cpuCount, 1, `expected ${id}.cpuCount === 1, got ${vm.cpuCount}`);
	}
});

test('shouldFetchInitialHdaChunks skips chunk 0 on resume with known size and keeps it on cold boot', () => {
	assert.equal(shouldFetchInitialHdaChunks(true, 4294967296), false);
	assert.equal(shouldFetchInitialHdaChunks(true, 1), false);
	assert.equal(shouldFetchInitialHdaChunks(true, 0), true);
	assert.equal(shouldFetchInitialHdaChunks(false, 4294967296), true);
	assert.equal(shouldFetchInitialHdaChunks(false, 0), true);
	// Without a prefetched boot sector, selectBootDrive still chooses hda on resume.
	assert.equal(
		selectBootDrive(['hda', 'fda', 'cdrom'], { fdaBytes: null, hdaBootSector: null, hasHda: true }),
		0x80
	);
	const winnt4 = createDefaultVms().find((vm) => vm.id === 'vibedos-winnt4');
	assert.ok(winnt4, 'missing preset vibedos-winnt4');
	assert.equal(winnt4.storage.hda?.size, 4294967296);
});
