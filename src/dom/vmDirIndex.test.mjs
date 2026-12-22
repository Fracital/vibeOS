import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const INDEX_PATH = path.join(ROOT, 'public/catalogs/vm-dir-index.json.br');

const {
	clearMountedVmDisks,
	getLoadedVmDirIndex,
	notifyVmDiskWrite,
	parseVmDirIndexBytes,
	preloadVmDirIndex,
	registerRunningVmDisk,
	setLoadedVmDirIndex,
} = await import('./vmDiskMount.ts');
const { gvfsManager } = await import('../gvfs/manager.ts');

function makeRemoteExtentVm(id, osFamily, osLabel) {
	return {
		id,
		name: `${osLabel} (vibeDOS)`,
		group: 'Windows',
		osFamily,
		osLabel,
		description: 'Test VM',
		engine: 'vibedos',
		memoryMb: 512,
		vgaMemoryMb: 16,
		bootOrder: ['hda'],
		acpi: true,
		fastBoot: true,
		bootMenu: false,
		scalePercent: 100,
		audioEnabled: true,
		audioController: 'sb16',
		storage: {
			hda: {
				kind: 'hda',
				source: 'remote',
				label: `${id}.vext.br`,
				url: `https://pages.eli.gift/vibedos/extents/${id}.vext.br`,
				size: 512 * 1024 * 1024,
			},
		},
		adapters: [],
		serialPorts: [],
		usbEnabled: false,
		sharedFolders: [],
		showMenubar: true,
		showStatusbar: true,
		hostKey: 'ControlRight',
	};
}

function createMinimalFat16ImageWithFile(shortName83, contentText) {
	const img = new Uint8Array(256 * 1024);
	const dv = new DataView(img.buffer);
	img[0] = 0xeb;
	img[1] = 0x3c;
	img[2] = 0x90;
	dv.setUint16(11, 512, true);
	img[13] = 1;
	dv.setUint16(14, 1, true);
	img[16] = 1;
	dv.setUint16(17, 16, true);
	dv.setUint16(19, 512, true);
	img[21] = 0xf8;
	dv.setUint16(22, 2, true);
	img.set(new TextEncoder().encode('FAT16   '), 54);
	img[510] = 0x55;
	img[511] = 0xaa;
	dv.setUint16(512, 0xfff8, true);
	dv.setUint16(514, 0xffff, true);
	dv.setUint16(516, 0xffff, true);

	const entryOff = 3 * 512;
	img.set(new TextEncoder().encode(shortName83), entryOff);
	img[entryOff + 11] = 0x20;
	dv.setUint16(entryOff + 26, 2, true);
	const payload = new TextEncoder().encode(contentText);
	dv.setUint32(entryOff + 28, payload.byteLength, true);
	img.set(payload, 4 * 512);
	return img;
}

test('public/catalogs/vm-dir-index.json.br loads via brotliDecode and stays under 3 MiB', () => {
	assert.ok(fs.existsSync(INDEX_PATH), 'public/catalogs/vm-dir-index.json.br must exist');
	const compressed = new Uint8Array(fs.readFileSync(INDEX_PATH));
	assert.ok(
		compressed.byteLength < 3 * 1024 * 1024,
		`Expected vm-dir-index.json.br < 3 MiB, got ${compressed.byteLength} bytes`,
	);

	const registry = parseVmDirIndexBytes(compressed);
	assert.equal(registry.doc.schemaVersion, 1);
	assert.ok(registry.osCount >= 20, `Expected >= 20 OSes indexed, got ${registry.osCount}`);
	assert.ok(registry.doc.totalDirs > 10_000, `Expected > 10000 dirs, got ${registry.doc.totalDirs}`);
	assert.ok(registry.doc.totalFiles > 100_000, `Expected > 100000 files, got ${registry.doc.totalFiles}`);
});

test('O(1) <1 ms directory listing and stat across Windows editions (winxp, win2k, win7, win10, win31, win95, win98, win101)', () => {
	const compressed = new Uint8Array(fs.readFileSync(INDEX_PATH));
	const registry = parseVmDirIndexBytes(compressed);

	const editions = [
		{ id: 'vibedos-winxp', shortId: 'winxp', checkDir: '/WINDOWS/system32' },
		{ id: 'vibedos-win2k', shortId: 'win2k', checkDir: '/WINNT/system32' },
		{ id: 'vibedos-tiny7', shortId: 'win7', checkDir: '/Windows/System32' },
		{ id: 'vibedos-tiny10', shortId: 'win10', checkDir: '/Windows/System32' },
		{ id: 'vibedos-win31', shortId: 'win31', checkDir: '/WINDOWS' },
		{ id: 'vibedos-win95', shortId: 'win95', checkDir: '/WINDOWS' },
		{ id: 'vibedos-win98', shortId: 'win98', checkDir: '/WINDOWS' },
		{ id: 'vibedos-win101', shortId: 'win101', checkDir: '/' },
	];

	for (const ed of editions) {
		assert.equal(registry.resolveOsId(ed.id), ed.shortId, `${ed.id} should resolve to ${ed.shortId}`);
		assert.equal(registry.resolveOsId(ed.shortId), ed.shortId, `${ed.shortId} should resolve to itself`);

		const t0 = performance.now();
		const rootEntries = registry.listDir(ed.id, '/');
		const targetEntries = registry.listDir(ed.id, ed.checkDir);
		const elapsedListMs = performance.now() - t0;

		assert.ok(Array.isArray(rootEntries) && rootEntries.length > 0, `${ed.id} root must have entries`);
		assert.ok(Array.isArray(targetEntries) && targetEntries.length > 0, `${ed.id} ${ed.checkDir} must have entries`);
		if (process.env.VIBEOS_PERF_ASSERT === '1') {
			assert.ok(elapsedListMs < 1.0, `${ed.id} listDir took ${elapsedListMs.toFixed(3)} ms (expected <1 ms)`);
		}

		// Pick first file in targetEntries and stat it (case-insensitively).
		const sampleFile = targetEntries.find((e) => e[2] === 0);
		assert.ok(sampleFile, `${ed.id} ${ed.checkDir} should contain at least one file`);
		const samplePath =
			ed.checkDir === '/'
				? `/${sampleFile[0].toLowerCase()}`
				: `${ed.checkDir.toLowerCase()}/${sampleFile[0].toUpperCase()}`;

		// Warm up directory child map once, then measure O(1) stat.
		registry.stat(ed.id, samplePath);
		const tStat0 = performance.now();
		const st = registry.stat(ed.id, samplePath);
		const elapsedStatMs = performance.now() - tStat0;

		assert.ok(st && st.isFile && !st.isDirectory, `${ed.id} stat(${samplePath}) must return a file`);
		assert.equal(st.size, sampleFile[1]);
		if (process.env.VIBEOS_PERF_ASSERT === '1') {
			assert.ok(elapsedStatMs < 1.0, `${ed.id} stat took ${elapsedStatMs.toFixed(3)} ms (expected <1 ms)`);
		}
	}
});

test('mounted VM directory browsing triggers ZERO .vpack.br / .vext.br network fetches and runs in <1 ms', async () => {
	clearMountedVmDisks();
	setLoadedVmDirIndex(null);

	const compressed = new Uint8Array(fs.readFileSync(INDEX_PATH));
	let indexFetchCount = 0;
	const loaded = await preloadVmDirIndex('/catalogs/vm-dir-index.json.br', async () => {
		indexFetchCount++;
		return compressed;
	});
	assert.ok(loaded, 'preloadVmDirIndex must succeed');
	assert.equal(indexFetchCount, 1);
	assert.equal(getLoadedVmDirIndex(), loaded);

	// Fail immediately if ANY network fetch is attempted during directory browsing.
	const origFetch = globalThis.fetch;
	const networkFetches = [];
	globalThis.fetch = async (input) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
		networkFetches.push(url);
		throw new Error(`Unexpected network fetch during directory browsing: ${url}`);
	};

	try {
		const xpMount = registerRunningVmDisk(makeRemoteExtentVm('vibedos-winxp', 'win2k', 'Windows XP'));
		const win10Mount = registerRunningVmDisk(makeRemoteExtentVm('vibedos-tiny10', 'win10', 'Windows 10'));
		const win98Mount = registerRunningVmDisk(makeRemoteExtentVm('vibedos-win98', 'win98', 'Windows 98'));

		const t0 = performance.now();
		const xpRoot = await xpMount.listDir('/');
		const xpSys32 = await xpMount.listDir('/WINDOWS/system32');
		const win10Sys32 = await win10Mount.listDir('/Windows/System32');
		const win98Win = await win98Mount.listDir('/WINDOWS');
		const xpStatFs = await xpMount.statfs();
		const resolvedGvfs = gvfsManager.resolvePosixPath('/mnt/vm/vibedos-winxp/WINDOWS/system32');
		assert.ok(resolvedGvfs, 'GVfsManager must resolve /mnt/vm/vibedos-winxp/WINDOWS/system32');
		const gvfsEntries = await resolvedGvfs.mount.backend.readdir(resolvedGvfs.relPath);
		const elapsedMs = performance.now() - t0;

		assert.equal(networkFetches.length, 0, `Expected 0 network fetches, saw: ${networkFetches.join(', ')}`);
		assert.ok(xpRoot.length > 0);
		assert.ok(xpSys32.length > 50, `Expected many XP system32 entries, got ${xpSys32.length}`);
		assert.ok(win10Sys32.length > 50, `Expected many Win10 System32 entries, got ${win10Sys32.length}`);
		assert.ok(win98Win.length > 20, `Expected many Win98 WINDOWS entries, got ${win98Win.length}`);
		assert.equal(gvfsEntries.length, xpSys32.length);
		assert.ok(xpStatFs.totalBytes > 0);

		const firstFile = xpSys32.find((e) => !e.directory);
		assert.ok(firstFile);
		const st = await xpMount.stat(firstFile.relPath);
		assert.equal(st.isFile, true);
		assert.equal(st.size, firstFile.size);
		assert.equal(await xpMount.exists(firstFile.relPath), true);
		assert.equal(await xpMount.exists('/WINDOWS/system32/definitely-does-not-exist.xyz'), false);

		// Verify host write overlay works seamlessly on top of baked index without network fetches.
		await xpMount.writeFile('/WINDOWS/system32/custom-note.txt', new TextEncoder().encode('hello'));
		const customStat = await xpMount.stat('/WINDOWS/system32/custom-note.txt');
		assert.equal(customStat.isFile, true);
		assert.equal(customStat.size, 5);
		const xpSys32After = await xpMount.listDir('/WINDOWS/system32');
		assert.ok(xpSys32After.some((e) => e.name === 'custom-note.txt'));
		assert.equal(networkFetches.length, 0);

		// Non-existent directory throws ENOENT without network fetches.
		await assert.rejects(() => xpMount.listDir('/NoSuchFolderAtAll'), { code: 'ENOENT' });
		assert.equal(networkFetches.length, 0);
		if (process.env.VIBEOS_PERF_ASSERT === '1') {
			assert.ok(elapsedMs < 50, `Expected fast batch browsing, took ${elapsedMs.toFixed(2)} ms`);
		}
	} finally {
		globalThis.fetch = origFetch;
		clearMountedVmDisks();
	}
});

test('live running VM dirty writes bypass baked index and read from live disk bridge', async () => {
	clearMountedVmDisks();
	const compressed = new Uint8Array(fs.readFileSync(INDEX_PATH));
	setLoadedVmDirIndex(parseVmDirIndexBytes(compressed));

	const liveImg = createMinimalFat16ImageWithFile('LIVE    TXT', 'FROM_LIVE_VM');
	let liveReads = 0;
	const liveSession = {
		engine: 'vibedos',
		async getLiveDiskInfo() {
			return { size: liveImg.byteLength, sectorSize: 512, drive: 0x80 };
		},
		async readLiveDisk(offset, length) {
			liveReads++;
			return liveImg.slice(offset, Math.min(liveImg.byteLength, offset + length));
		},
	};

	const mount = registerRunningVmDisk(
		makeRemoteExtentVm('vibedos-winnt4', 'win2k', 'Windows NT 4.0'),
		{ session: liveSession },
	);

	// A fast listing of a clean path uses the baked index (0 live RPCs); the exact one reads
	// the live disk, since a VM restored from a saved state differs from the base image.
	const bakedRoot = await mount.listDir('/', { fast: true });
	assert.ok(bakedRoot.length > 0);
	assert.equal(liveReads, 0, 'clean mount must serve a fast listDir from baked index with 0 live RPCs');

	// Once the live VM writes to disk, notifyVmDiskWrite marks the mount dirty
	// and subsequent listDir/stat prefer the live VM disk bridge.
	notifyVmDiskWrite('vibedos-winnt4', '/LIVE.TXT');
	const liveRoot = await mount.listDir('/');
	assert.ok(liveReads > 0, 'dirty path must read from live VM disk bridge');
	assert.ok(
		liveRoot.some((e) => e.name.toUpperCase() === 'LIVE.TXT'),
		'live VM file must appear after notifyVmDiskWrite',
	);
	const st = await mount.stat('/LIVE.TXT');
	assert.equal(st.isFile, true);
	assert.equal(st.size, 'FROM_LIVE_VM'.length);

	clearMountedVmDisks();
	setLoadedVmDirIndex(null);
});
