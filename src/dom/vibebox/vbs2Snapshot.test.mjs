import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(`${specifier}.ts`, context);
		}
		return next(specifier, context);
	},
});

const {
	VBS2_CODEC_BROTLI_11,
	VBS2_CODEC_RAW,
	VBS2_HEADER_SIZE,
	VBS2_HEAP_FLAG_DIRTY,
	VBS2_HEAP_FLAG_FIRST_PARTY,
	VBS2_HEAP_FLAG_KERNEL_HEAP,
	VBS2_HEAP_FLAG_THIRD_PARTY,
	VBS2_MAGIC,
	VBS2_REGION_KERNEL_REGISTRY,
	VBS2_REGION_SHELL_DESKTOP,
	VBS2_REGION_USER_ENV_IDENTITY,
	VBS2_VERSION,
	decodeVbs2Snapshot,
	editionIdFromSlug,
	editionSlugFromId,
	encodeVbs2InnerPayload,
	encodeVbs2Snapshot,
	formatHwndHex,
	ieeeCrc32,
	isVbs2Snapshot,
	parseHwndHex,
	parseVbs2Header,
	resumeFullOsAndAppsFromVbs2,
	vbs2SnapshotFromJson,
} = await import('./vbs2Snapshot.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const REPLAYS_DIR = path.join(REPO_ROOT, 'public', 'replays');

const EDITIONS = [
	'win31',
	'win95',
	'win98',
	'winme',
	'winnt4',
	'win2k',
	'winxp',
	'win7',
	'win81',
	'win10',
	'win11',
];

function brotli11Compress(inner) {
	const buf = zlib.brotliCompressSync(inner, {
		params: {
			[zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_GENERIC,
			[zlib.constants.BROTLI_PARAM_QUALITY]: 11,
			[zlib.constants.BROTLI_PARAM_SIZE_HINT]: inner.byteLength,
		},
	});
	return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

test('IEEE CRC-32 matches standard check vectors', () => {
	const check = new TextEncoder().encode('123456789');
	assert.equal(ieeeCrc32(check), 0xcbf43926);
	assert.equal(ieeeCrc32(new Uint8Array(0)), 0x00000000);
});

const REQUIRED_FIRST_PARTY_HEAPS = [
	'kernel.registry',
	'explorer.shell',
	'user.env.identity',
	'explorer',
	'settings',
	'browser',
	'notepad',
	'calc',
	'mspaint',
	'taskmgr',
	'cmd',
	'regedit',
	'wordpad',
	'powershell',
	'control_panel',
	'edge_fluent',
	'ms_terminal',
	'uwp_notepad',
	'uwp_taskbar_settings',
];

const REQUIRED_THIRD_PARTY_HEAPS = [
	'audacity',
	'notepadpp',
	'devcpp',
	'idafree',
	'winrar',
	'everything',
	'foxit',
	'blender',
	'inkscape',
	'wmp',
	'photo_viewer',
	'outlook_express',
	'hypertrm',
];

test('all 11 .vbs2 files on disk round-trip byte-for-byte with HWNDs and full heap memory regions', () => {
	const manifest = JSON.parse(
		fs.readFileSync(path.join(REPLAYS_DIR, 'vbs2-manifest.json'), 'utf8'),
	);
	assert.equal(manifest.format, 'VBS2');
	assert.equal(manifest.version, VBS2_VERSION);
	assert.equal(manifest.editionCount, EDITIONS.length);
	assert.equal(manifest.totalHeapRegions, EDITIONS.length * 32);

	const utf8 = new TextDecoder('utf-8');

	for (const slug of EDITIONS) {
		const jsonPath = path.join(REPLAYS_DIR, `${slug}.snapshot.json`);
		const vbs2Path = path.join(REPLAYS_DIR, `${slug}.vbs2`);
		const json = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
		const diskBuf = fs.readFileSync(vbs2Path);
		const diskBytes = new Uint8Array(diskBuf.buffer, diskBuf.byteOffset, diskBuf.byteLength);

		assert.equal(isVbs2Snapshot(diskBytes), true, `${slug}: must have VBS2 magic`);

		const header = parseVbs2Header(diskBytes);
		assert.equal(header.version, VBS2_VERSION);
		assert.equal(header.codec, VBS2_CODEC_BROTLI_11);
		assert.equal(header.editionId, editionIdFromSlug(slug));
		assert.equal(editionSlugFromId(header.editionId), slug);
		assert.equal(header.compressedLen, diskBytes.byteLength - VBS2_HEADER_SIZE);

		// Decode and hydrate full OS + app HWNDs + heap regions in one shot
		const resumed = resumeFullOsAndAppsFromVbs2(diskBytes);
		const decoded = resumed.snapshot;

		// Verify exact equality against JSON snapshot metadata & shell HWNDs
		assert.equal(decoded.edition.id, json.edition.id);
		assert.equal(decoded.edition.name, json.edition.name);
		assert.equal(decoded.edition.family, json.edition.family);
		assert.equal(decoded.edition.version, json.edition.version);
		assert.equal(decoded.edition.build, json.edition.build);
		assert.equal(decoded.edition.themeName, json.edition.themeName);
		assert.equal(decoded.edition.fontSmoothingMode, json.edition.fontSmoothingMode);
		assert.equal(decoded.edition.viewportW, json.edition.viewport.width);
		assert.equal(decoded.edition.viewportH, json.edition.viewport.height);
		assert.equal(decoded.edition.taskbarH, json.edition.taskbarHeight);
		assert.equal(decoded.edition.titlebarH, json.edition.titlebarHeight);
		assert.equal(decoded.edition.wallpaperId, json.edition.wallpaperPreview.id);
		assert.equal(decoded.edition.wallpaperName, json.edition.wallpaperPreview.name);
		assert.equal(decoded.edition.eraFrame, json.edition.wallpaperPreview.eraFrame);
		assert.equal(decoded.edition.dwmEnabled, json.edition.build >= 6000);
		assert.equal(decoded.edition.uxthemeEnabled, json.edition.build >= 2600);

		assert.equal(formatHwndHex(decoded.nextHwnd), json.nextHwnd);
		assert.deepEqual(
			{
				trayHwnd: formatHwndHex(decoded.shellHandles.tray),
				startBtnHwnd: formatHwndHex(decoded.shellHandles.startBtn),
				taskBandHwnd: formatHwndHex(decoded.shellHandles.taskBand),
				trayNotifyHwnd: formatHwndHex(decoded.shellHandles.trayNotify),
				trayClockHwnd: formatHwndHex(decoded.shellHandles.trayClock),
				progmanHwnd: formatHwndHex(decoded.shellHandles.progman),
				defViewHwnd: formatHwndHex(decoded.shellHandles.defView),
				listViewHwnd: formatHwndHex(decoded.shellHandles.listView),
			},
			json.shellHandles,
		);

		assert.equal(decoded.windows.length, json.windows.length);
		for (let i = 0; i < json.windows.length; i++) {
			const actual = decoded.windows[i];
			const expected = json.windows[i];
			assert.equal(formatHwndHex(actual.hwnd), expected.hwnd);
			assert.equal(formatHwndHex(actual.parentHwnd), expected.parentHwnd);
			assert.equal(actual.pid, expected.pid);
			assert.equal(actual.tid, expected.tid);
			assert.equal(actual.order, expected.order);
			assert.equal(actual.x, expected.x);
			assert.equal(actual.y, expected.y);
			assert.equal(actual.w, expected.w);
			assert.equal(actual.h, expected.h);
			assert.equal(actual.className, expected.className);
			assert.equal(actual.title, expected.title);
			assert.equal(resumed.windowsByHwnd.get(actual.hwnd), actual);
		}

		// Every original JSON hot-resume app must be preserved with its exact HWND
		assert.equal(decoded.hotResumeApps.length, 29);
		for (let i = 0; i < json.hotResumeApps.length; i++) {
			const actual = decoded.hotResumeApps[i];
			const expected = json.hotResumeApps[i];
			assert.equal(formatHwndHex(actual.defaultHwnd), expected.defaultHwnd);
			assert.equal(actual.appId, expected.appId);
			assert.equal(actual.sourcePe, expected.sourcePe);
			assert.equal(actual.className, expected.className);
			assert.equal(actual.title, expected.title);
		}

		// Verify every hot-resume app has a unique HWND and a matching heap region indexed by ownerHwnd
		const seenAppHwnds = new Set();
		for (const app of decoded.hotResumeApps) {
			assert.equal(seenAppHwnds.has(app.defaultHwnd), false, `${slug}: duplicate app HWND`);
			seenAppHwnds.add(app.defaultHwnd);
			assert.equal(resumed.appsById.get(app.appId), app);
			assert.equal(resumed.appsByHwnd.get(app.defaultHwnd), app);
			const appHeap = resumed.heapByOwnerHwnd.get(app.defaultHwnd);
			assert.ok(appHeap, `${slug}: missing heap region for ${app.appId}`);
			assert.ok(appHeap.data.byteLength > 8, `${slug}: empty heap payload for ${app.appId}`);
			assert.equal(utf8.decode(appHeap.data.subarray(0, 4)), 'HEAP');
			const dv = new DataView(
				appHeap.data.buffer,
				appHeap.data.byteOffset,
				appHeap.data.byteLength,
			);
			assert.equal(dv.getUint32(4, true), app.defaultHwnd);
		}

		// Verify OS/kernel/shell heaps and every required 1st-party and 3rd-party heap region
		assert.equal(decoded.heapRegions.length, 32);
		assert.equal(resumed.heapByOwnerHwnd.size, 32);
		assert.equal(resumed.heapByName.size, 32);
		assert.equal(resumed.heapByRegionId.size, 32);
		assert.equal(resumed.kernelHeapCount, 2);
		assert.equal(resumed.firstPartyHeapCount, REQUIRED_FIRST_PARTY_HEAPS.length);
		assert.equal(resumed.thirdPartyHeapCount, REQUIRED_THIRD_PARTY_HEAPS.length);

		const regHeap = resumed.heapByRegionId.get(VBS2_REGION_KERNEL_REGISTRY);
		assert.ok(regHeap && regHeap.name === 'kernel.registry');
		assert.ok((regHeap.flags & VBS2_HEAP_FLAG_KERNEL_HEAP) !== 0);
		assert.ok((regHeap.flags & VBS2_HEAP_FLAG_DIRTY) !== 0);
		assert.ok(utf8.decode(regHeap.data).includes(`EditionId=${slug}`));

		const shellHeap = resumed.heapByRegionId.get(VBS2_REGION_SHELL_DESKTOP);
		assert.ok(shellHeap && shellHeap.name === 'explorer.shell');
		assert.equal(shellHeap.ownerHwnd, decoded.shellHandles.tray);
		assert.ok(utf8.decode(shellHeap.data).includes(`wallpaper=${json.edition.wallpaperPreview.id}:`));

		const envHeap = resumed.heapByRegionId.get(VBS2_REGION_USER_ENV_IDENTITY);
		assert.ok(envHeap && envHeap.name === 'user.env.identity');
		assert.equal(envHeap.ownerHwnd, decoded.shellHandles.listView);
		assert.ok(utf8.decode(envHeap.data).includes(`VIBEOS_EDITION=${slug}`));

		for (const name of REQUIRED_FIRST_PARTY_HEAPS) {
			const region = resumed.heapByName.get(name);
			assert.ok(region, `${slug}: missing 1st-party heap ${name}`);
			assert.ok((region.flags & VBS2_HEAP_FLAG_FIRST_PARTY) !== 0, `${slug}: ${name} must have FIRST_PARTY flag`);
		}
		for (const name of REQUIRED_THIRD_PARTY_HEAPS) {
			const region = resumed.heapByName.get(name);
			assert.ok(region, `${slug}: missing 3rd-party heap ${name}`);
			assert.ok((region.flags & VBS2_HEAP_FLAG_THIRD_PARTY) !== 0, `${slug}: ${name} must have THIRD_PARTY flag`);
		}

		// Byte-exact re-encode check (TS encoder must match Node CLI .vbs2 byte-for-byte)
		const reencoded = encodeVbs2Snapshot(decoded, brotli11Compress);
		assert.equal(
			Buffer.compare(Buffer.from(reencoded), diskBuf),
			0,
			`${slug}: TS re-encoded .vbs2 must match disk .vbs2 byte-for-byte`,
		);

		// Raw codec round-trip check
		const rawEncoded = encodeVbs2Snapshot(decoded);
		const rawHeader = parseVbs2Header(rawEncoded);
		assert.equal(rawHeader.codec, VBS2_CODEC_RAW);
		assert.equal(rawHeader.payloadCrc32, header.payloadCrc32);
		assert.deepEqual(decodeVbs2Snapshot(rawEncoded), decoded);

		// Manifest SHA-256, heap count, and CRC-32 consistency
		const manifestEntry = manifest.editions.find((e) => e.id === slug);
		assert.ok(manifestEntry, `${slug}: missing in vbs2-manifest.json`);
		assert.equal(manifestEntry.vbs2Bytes, diskBytes.byteLength);
		assert.equal(manifestEntry.heapRegionCount, decoded.heapRegions.length);
		assert.equal(manifestEntry.heapDataBytes, resumed.totalHeapBytes);
		assert.equal(
			manifestEntry.payloadCrc32,
			`0x${header.payloadCrc32.toString(16).padStart(8, '0')}`,
		);
		const sha256 = crypto.createHash('sha256').update(diskBuf).digest('hex');
		assert.equal(manifestEntry.sha256, sha256);
	}
});

test('CRC-32 corruption and invalid header detection', () => {
	const winxpJson = JSON.parse(
		fs.readFileSync(path.join(REPLAYS_DIR, 'winxp.snapshot.json'), 'utf8'),
	);
	const snap = vbs2SnapshotFromJson(winxpJson);
	assert.equal(parseHwndHex('0x00010016'), snap.nextHwnd);

	// 1. Corrupt raw payload byte -> CRC-32 mismatch
	const raw = encodeVbs2Snapshot(snap);
	const rawCorrupt = raw.slice();
	rawCorrupt[rawCorrupt.length - 1] ^= 0xff;
	assert.throws(() => decodeVbs2Snapshot(rawCorrupt), /CRC-32 mismatch/);

	// 2. Corrupt declared CRC-32 in Brotli-11 file on disk -> CRC-32 mismatch
	const diskBytes = new Uint8Array(fs.readFileSync(path.join(REPLAYS_DIR, 'winxp.vbs2')));
	const crcCorrupt = diskBytes.slice();
	crcCorrupt[24] ^= 0x01;
	assert.throws(() => decodeVbs2Snapshot(crcCorrupt), /CRC-32 mismatch/);

	// 3. Corrupt magic
	const badMagic = raw.slice();
	badMagic[0] = 0x00;
	assert.equal(isVbs2Snapshot(badMagic), false);
	assert.throws(() => parseVbs2Header(badMagic), /invalid magic/);

	// 4. Unsupported version
	const badVersion = raw.slice();
	badVersion[4] = 99;
	assert.throws(() => parseVbs2Header(badVersion), /unsupported version/);

	// 5. Unsupported codec
	const badCodec = raw.slice();
	badCodec[6] = 7;
	assert.throws(() => parseVbs2Header(badCodec), /unsupported codec/);

	// 6. Truncated header
	assert.throws(() => parseVbs2Header(new Uint8Array(8)), /header truncated/);

	// 7. Inner payload deterministic byte length
	const inner = encodeVbs2InnerPayload(snap);
	const header = parseVbs2Header(raw);
	assert.equal(inner.byteLength, header.uncompressedLen);
	assert.equal(new DataView(raw.buffer).getUint32(0, true), VBS2_MAGIC);
});

test('decode benchmark: VBS2 Brotli-11 and raw VBS2 vs JSON.parse across all 11 editions', () => {
	const items = EDITIONS.map((slug) => {
		const jsonText = fs.readFileSync(path.join(REPLAYS_DIR, `${slug}.snapshot.json`), 'utf8');
		const vbs2Buf = fs.readFileSync(path.join(REPLAYS_DIR, `${slug}.vbs2`));
		const vbs2Bytes = new Uint8Array(vbs2Buf.buffer, vbs2Buf.byteOffset, vbs2Buf.byteLength);
		const snap = decodeVbs2Snapshot(vbs2Bytes);
		const rawBytes = encodeVbs2Snapshot(snap);
		return { slug, jsonText, vbs2Bytes, rawBytes };
	});

	// Warmup
	for (const item of items) {
		JSON.parse(item.jsonText);
		decodeVbs2Snapshot(item.vbs2Bytes);
		decodeVbs2Snapshot(item.rawBytes);
	}

	const iterations = 100;
	const tJson0 = performance.now();
	for (let i = 0; i < iterations; i++) {
		for (const item of items) JSON.parse(item.jsonText);
	}
	const jsonMs = performance.now() - tJson0;

	const tBrotli0 = performance.now();
	for (let i = 0; i < iterations; i++) {
		for (const item of items) decodeVbs2Snapshot(item.vbs2Bytes);
	}
	const brotliMs = performance.now() - tBrotli0;

	const tRaw0 = performance.now();
	for (let i = 0; i < iterations; i++) {
		for (const item of items) decodeVbs2Snapshot(item.rawBytes);
	}
	const rawMs = performance.now() - tRaw0;

	const totalOps = iterations * items.length;
	const jsonUs = (jsonMs * 1000) / totalOps;
	const brotliUs = (brotliMs * 1000) / totalOps;
	const rawUs = (rawMs * 1000) / totalOps;

	console.log(
		`[VBS2 bench] JSON.parse=${jsonUs.toFixed(2)} us | VBS2(raw)=${rawUs.toFixed(2)} us | VBS2(brotliDecode.ts)=${brotliUs.toFixed(2)} us (${totalOps} decodes)`,
	);

	assert.ok(jsonUs > 0 && rawUs > 0 && brotliUs > 0);
});
