#!/usr/bin/env node
// Asset tree parity auditor for vibeOS.
//
// Walks:
//   - public/icons/windows-real/
//   - public/sounds/windows-real/
//   - public/replays/
//   - replays/index.json (and its referenced cached replay files)
//
// Verifies:
//   1. 1:1 coverage across all 11 Windows editions and all 54+ apps.
//   2. Zero broken manifest references across all JSON manifests.
//   3. Zero corrupt PNG, JPEG, WAV, or JSON files (full PNG chunk + CRC-32,
//      WAV RIFF/fmt/data validation, JPEG SOI/EOI, JSON parse).
//   4. Exact SHA-256 and byte-length checks against every recorded digest.
//
// Output:
//   /tmp/vibeos-tree-audit/asset-tree.json + concise stdout summary.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const PUBLIC_ROOT = path.join(REPO_ROOT, 'public');

const OUT_DIR = '/tmp/vibeos-tree-audit';
const OUT_FILE = path.join(OUT_DIR, 'asset-tree.json');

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

const MIN_REQUIRED_APPS = 54;
const REQUIRED_APP_ICON_SIZES = ['16', '24', '32', '48'];

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Precompute IEEE 802.3 CRC-32 table for PNG chunk verification.
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
	let c = i;
	for (let k = 0; k < 8; k++) {
		c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
	}
	CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf, start, end) {
	let c = 0xffffffff;
	for (let i = start; i < end; i++) {
		c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	}
	return (c ^ 0xffffffff) >>> 0;
}

function sha256(buf) {
	return crypto.createHash('sha256').update(buf).digest('hex');
}

function relRepo(absPath) {
	const rel = path.relative(REPO_ROOT, absPath);
	return rel.startsWith('..') ? absPath : rel.replace(/\\/g, '/');
}

function resolvePublicUrl(urlPath) {
	if (typeof urlPath !== 'string' || !urlPath.startsWith('/')) return null;
	return path.join(PUBLIC_ROOT, urlPath.slice(1));
}

function walkFiles(dir, out = []) {
	if (!fs.existsSync(dir)) return out;
	const entries = fs.readdirSync(dir, { withFileTypes: true });
	entries.sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of entries) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			walkFiles(full, out);
		} else if (entry.isFile()) {
			out.push(full);
		}
	}
	return out;
}

function validatePng(buf) {
	if (buf.length < 33) {
		return { ok: false, error: `PNG too small (${buf.length} bytes)` };
	}
	if (!buf.subarray(0, 8).equals(PNG_SIG)) {
		return { ok: false, error: 'Invalid PNG signature' };
	}
	let offset = 8;
	let width = 0;
	let height = 0;
	let hasIhdr = false;
	let hasIdat = false;
	let hasIend = false;
	let chunkCount = 0;

	while (offset + 12 <= buf.length) {
		const length = buf.readUInt32BE(offset);
		const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
		const dataStart = offset + 8;
		const dataEnd = dataStart + length;
		const crcEnd = dataEnd + 4;
		if (crcEnd > buf.length) {
			return { ok: false, error: `Truncated PNG chunk ${type} at offset ${offset}` };
		}
		const expectedCrc = buf.readUInt32BE(dataEnd);
		const actualCrc = crc32(buf, offset + 4, dataEnd);
		if (actualCrc !== expectedCrc) {
			return {
				ok: false,
				error: `CRC-32 mismatch in PNG chunk ${type}: expected 0x${expectedCrc.toString(16)}, got 0x${actualCrc.toString(16)}`,
			};
		}
		if (chunkCount === 0) {
			if (type !== 'IHDR' || length !== 13) {
				return { ok: false, error: `First PNG chunk is ${type} (len ${length}), expected IHDR (len 13)` };
			}
			width = buf.readUInt32BE(dataStart);
			height = buf.readUInt32BE(dataStart + 4);
			if (width === 0 || height === 0) {
				return { ok: false, error: `Invalid PNG dimensions ${width}x${height}` };
			}
			hasIhdr = true;
		} else if (type === 'IDAT') {
			hasIdat = true;
		} else if (type === 'IEND') {
			if (length !== 0) {
				return { ok: false, error: `Non-zero IEND length (${length})` };
			}
			hasIend = true;
			offset = crcEnd;
			break;
		}
		chunkCount++;
		offset = crcEnd;
	}

	if (!hasIhdr) return { ok: false, error: 'Missing IHDR chunk' };
	if (!hasIdat) return { ok: false, error: 'Missing IDAT chunk' };
	if (!hasIend) return { ok: false, error: 'Missing IEND chunk' };
	return { ok: true, width, height, chunks: chunkCount + 1 };
}

function validateJpeg(buf) {
	if (buf.length < 4) {
		return { ok: false, error: `JPEG too small (${buf.length} bytes)` };
	}
	if (buf[0] !== 0xff || buf[1] !== 0xd8) {
		return { ok: false, error: 'Invalid JPEG SOI marker' };
	}
	if (buf[buf.length - 2] !== 0xff || buf[buf.length - 1] !== 0xd9) {
		return { ok: false, error: 'Missing JPEG EOI marker' };
	}
	return { ok: true };
}

function validateWav(buf) {
	if (buf.length < 44) {
		return { ok: false, error: `WAV too small (${buf.length} bytes)` };
	}
	const riff = buf.subarray(0, 4).toString('ascii');
	const wave = buf.subarray(8, 12).toString('ascii');
	if (riff !== 'RIFF' || wave !== 'WAVE') {
		return { ok: false, error: `Invalid WAV header (${riff}/${wave})` };
	}
	let offset = 12;
	let hasFmt = false;
	let hasData = false;
	let channels = 0;
	let sampleRate = 0;
	let dataBytes = 0;

	while (offset + 8 <= buf.length) {
		const id = buf.subarray(offset, offset + 4).toString('ascii');
		const size = buf.readUInt32LE(offset + 4);
		const dataStart = offset + 8;
		const dataEnd = dataStart + size;
		if (dataEnd > buf.length) {
			return { ok: false, error: `Truncated WAV chunk ${id} (size ${size}, remaining ${buf.length - dataStart})` };
		}
		if (id === 'fmt ') {
			if (size < 16) {
				return { ok: false, error: `Invalid WAV fmt chunk size (${size})` };
			}
			channels = buf.readUInt16LE(dataStart + 2);
			sampleRate = buf.readUInt32LE(dataStart + 4);
			if (channels === 0 || sampleRate === 0) {
				return { ok: false, error: `Invalid WAV fmt parameters (channels=${channels}, sampleRate=${sampleRate})` };
			}
			hasFmt = true;
		} else if (id === 'data') {
			dataBytes = size;
			if (size === 0) {
				return { ok: false, error: 'Empty WAV data chunk' };
			}
			hasData = true;
		}
		offset = dataEnd + (size % 2);
	}

	if (!hasFmt) return { ok: false, error: 'Missing WAV fmt chunk' };
	if (!hasData) return { ok: false, error: 'Missing WAV data chunk' };
	return { ok: true, channels, sampleRate, dataBytes };
}

function main() {
	const strict = process.argv.includes('--strict');
	const startedAt = Date.now();
	const findings = [];
	const fileCache = new Map();

	function addFinding(category, target, message, severity = 'error') {
		findings.push({ severity, category, target, message });
	}

	function inspectFile(absPath) {
		const norm = path.resolve(absPath);
		if (fileCache.has(norm)) return fileCache.get(norm);

		if (!fs.existsSync(norm)) {
			const missing = { exists: false, absPath: norm, relPath: relRepo(norm) };
			fileCache.set(norm, missing);
			return missing;
		}

		const buf = fs.readFileSync(norm);
		const ext = path.extname(norm).toLowerCase();
		const digest = sha256(buf);
		const info = {
			exists: true,
			absPath: norm,
			relPath: relRepo(norm),
			ext,
			bytes: buf.length,
			sha256: digest,
			valid: true,
			meta: null,
			json: null,
		};

		if (ext === '.png') {
			const res = validatePng(buf);
			info.valid = res.ok;
			info.meta = res;
			if (!res.ok) addFinding('corrupt_png', info.relPath, res.error);
		} else if (ext === '.jpg' || ext === '.jpeg') {
			const res = validateJpeg(buf);
			info.valid = res.ok;
			info.meta = res;
			if (!res.ok) addFinding('corrupt_jpeg', info.relPath, res.error);
		} else if (ext === '.wav') {
			const res = validateWav(buf);
			info.valid = res.ok;
			info.meta = res;
			if (!res.ok) addFinding('corrupt_wav', info.relPath, res.error);
		} else if (ext === '.json') {
			try {
				info.json = JSON.parse(buf.toString('utf8'));
			} catch (err) {
				info.valid = false;
				addFinding('corrupt_json', info.relPath, `JSON parse error: ${err.message}`);
			}
		}

		fileCache.set(norm, info);
		return info;
	}

	// 1. Walk all target trees on disk and validate every file.
	const iconsRoot = path.join(PUBLIC_ROOT, 'icons', 'windows-real');
	const soundsRoot = path.join(PUBLIC_ROOT, 'sounds', 'windows-real');
	const publicReplaysRoot = path.join(PUBLIC_ROOT, 'replays');
	const rootReplaysIndexPath = path.join(REPO_ROOT, 'replays', 'index.json');

	const iconFiles = walkFiles(iconsRoot);
	const soundFiles = walkFiles(soundsRoot);
	const publicReplayFiles = walkFiles(publicReplaysRoot);

	for (const f of iconFiles) inspectFile(f);
	for (const f of soundFiles) inspectFile(f);
	for (const f of publicReplayFiles) inspectFile(f);
	inspectFile(rootReplaysIndexPath);

	let sha256ChecksPassed = 0;
	let sha256ChecksFailed = 0;
	let manifestRefsChecked = 0;
	let manifestRefsBroken = 0;

	function verifyRef(absPath, manifestLabel, expected = {}) {
		manifestRefsChecked++;
		if (!absPath) {
			manifestRefsBroken++;
			addFinding('broken_manifest_ref', manifestLabel, 'Empty or non-root-relative path');
			return null;
		}
		const info = inspectFile(absPath);
		if (!info.exists) {
			manifestRefsBroken++;
			addFinding('broken_manifest_ref', manifestLabel, `Missing file: ${relRepo(absPath)}`);
			return info;
		}
		if (typeof expected.bytes === 'number' && info.bytes !== expected.bytes) {
			addFinding(
				expected.sizeCategory || 'size_mismatch',
				info.relPath,
				`Byte size mismatch in ${manifestLabel}: expected ${expected.bytes}, got ${info.bytes}`,
				expected.sizeSeverity || 'error'
			);
		}
		if (typeof expected.sha256 === 'string') {
			if (info.sha256 === expected.sha256) {
				sha256ChecksPassed++;
			} else {
				sha256ChecksFailed++;
				addFinding(
					'sha256_mismatch',
					info.relPath,
					`SHA-256 mismatch in ${manifestLabel}: expected ${expected.sha256}, got ${info.sha256}`
				);
			}
		}
		if (typeof expected.width === 'number' && info.meta && info.meta.width && info.meta.width !== expected.width) {
			addFinding(
				'dimension_mismatch',
				info.relPath,
				`Width mismatch in ${manifestLabel}: expected ${expected.width}, got ${info.meta.width}`
			);
		}
		if (typeof expected.height === 'number' && info.meta && info.meta.height && info.meta.height !== expected.height) {
			addFinding(
				'dimension_mismatch',
				info.relPath,
				`Height mismatch in ${manifestLabel}: expected ${expected.height}, got ${info.meta.height}`
			);
		}
		return info;
	}

	// 2. Audit public/icons/windows-real/apps/manifest.json (54+ apps, 1:1 coverage).
	const appsDir = path.join(iconsRoot, 'apps');
	const appsManifestPath = path.join(appsDir, 'manifest.json');
	const appsManifestInfo = inspectFile(appsManifestPath);
	const referencedAppFiles = new Set([path.resolve(appsManifestPath)]);
	let appTotalEntries = 0;
	let appVappEntries = 0;
	let appCompleteMultiSize = 0;

	if (!appsManifestInfo.exists || !appsManifestInfo.json) {
		addFinding('missing_manifest', relRepo(appsManifestPath), 'Missing or invalid apps/manifest.json');
	} else {
		const entries = Object.entries(appsManifestInfo.json);
		appTotalEntries = entries.length;
		for (const [appId, entry] of entries) {
			if (appId.startsWith('vapp-')) appVappEntries++;
			const mainAbs = resolvePublicUrl(entry.path);
			if (mainAbs) referencedAppFiles.add(path.resolve(mainAbs));
			verifyRef(mainAbs, `apps/manifest.json:${appId}.path`);

			const sizes = entry.sizes || {};
			let allSizesOk = true;
			for (const sz of REQUIRED_APP_ICON_SIZES) {
				const szUrl = sizes[sz];
				const szAbs = resolvePublicUrl(szUrl);
				if (szAbs) referencedAppFiles.add(path.resolve(szAbs));
				const szNum = Number(sz);
				const res = verifyRef(szAbs, `apps/manifest.json:${appId}.sizes.${sz}`, {
					width: szNum,
					height: szNum,
				});
				if (!res || !res.exists || !res.valid) allSizesOk = false;
			}
			if (allSizesOk) appCompleteMultiSize++;
		}
		if (appVappEntries < MIN_REQUIRED_APPS) {
			addFinding(
				'app_coverage',
				relRepo(appsManifestPath),
				`Expected at least ${MIN_REQUIRED_APPS} vapp entries, found ${appVappEntries}`
			);
		}
		// Check for orphan files in public/icons/windows-real/apps/.
		for (const f of walkFiles(appsDir)) {
			if (!referencedAppFiles.has(path.resolve(f))) {
				addFinding('orphan_asset', relRepo(f), 'File in apps/ is not referenced by apps/manifest.json');
			}
		}
	}

	// 3. Audit per-edition icon directories and sources.json manifests.
	const editionCoverage = {};
	for (const ed of EDITIONS) {
		const edIconDir = path.join(iconsRoot, ed);
		const edFiles = walkFiles(edIconDir);
		const edPngs = edFiles.filter((f) => f.endsWith('.png'));
		if (!fs.existsSync(edIconDir) || edPngs.length === 0) {
			addFinding('edition_coverage', `public/icons/windows-real/${ed}`, `Missing or empty edition icon directory`);
		}
		const sourcesPath = path.join(edIconDir, 'sources.json');
		if (fs.existsSync(sourcesPath)) {
			const sInfo = inspectFile(sourcesPath);
			if (sInfo.json && sInfo.json.sources) {
				for (const fname of Object.keys(sInfo.json.sources)) {
					verifyRef(path.join(edIconDir, fname), `icons/${ed}/sources.json:${fname}`);
				}
			}
		}

		// Audit CPL edition sources.json and categories.json when present.
		const cplEdDir = path.join(iconsRoot, 'cpl', ed);
		const cplPngs = fs.existsSync(cplEdDir) ? walkFiles(cplEdDir).filter((f) => f.endsWith('.png')) : [];
		for (const manifestName of ['sources.json', 'categories.json']) {
			const cplManifestPath = path.join(cplEdDir, manifestName);
			if (fs.existsSync(cplManifestPath)) {
				const cInfo = inspectFile(cplManifestPath);
				if (cInfo.json && cInfo.json.sources) {
					for (const fname of Object.keys(cInfo.json.sources)) {
						verifyRef(path.join(cplEdDir, fname), `icons/cpl/${ed}/${manifestName}:${fname}`);
					}
				}
			}
		}

		editionCoverage[ed] = {
			iconPngCount: edPngs.length,
			cplPngCount: cplPngs.length,
			soundEvents: 0,
			publicReplayOk: false,
			cacheReplaysOk: false,
		};
	}

	// 4. Audit drive-sources.json, msstyles/manifest.json, thumbnails/manifest.json.
	const driveSourcesPath = path.join(iconsRoot, 'drive-sources.json');
	const driveInfo = inspectFile(driveSourcesPath);
	if (driveInfo.exists && driveInfo.json && driveInfo.json.sources) {
		for (const relName of Object.keys(driveInfo.json.sources)) {
			verifyRef(path.join(iconsRoot, relName), `drive-sources.json:${relName}`);
		}
	}

	const msstylesDir = path.join(iconsRoot, 'msstyles');
	const msstylesManifestPath = path.join(msstylesDir, 'manifest.json');
	const msstylesInfo = inspectFile(msstylesManifestPath);
	let msstylesPartCount = 0;
	if (msstylesInfo.exists && msstylesInfo.json && msstylesInfo.json.themes) {
		for (const [themeName, theme] of Object.entries(msstylesInfo.json.themes)) {
			const parts = theme.parts || {};
			for (const [partName, part] of Object.entries(parts)) {
				msstylesPartCount++;
				verifyRef(path.join(msstylesDir, part.file), `msstyles/manifest.json:${themeName}.${partName}`, {
					bytes: part.bytes,
					sha256: part.sha256,
					width: part.width,
					height: part.height,
				});
			}
		}
		if (typeof msstylesInfo.json.totalParts === 'number' && msstylesPartCount !== msstylesInfo.json.totalParts) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(msstylesManifestPath),
				`totalParts is ${msstylesInfo.json.totalParts}, counted ${msstylesPartCount}`
			);
		}
	}

	const thumbsDir = path.join(iconsRoot, 'thumbnails');
	const thumbsManifestPath = path.join(thumbsDir, 'manifest.json');
	const thumbsInfo = inspectFile(thumbsManifestPath);
	let thumbsChecked = 0;
	if (thumbsInfo.exists && thumbsInfo.json && thumbsInfo.json.entries) {
		let thumbBytesSum = 0;
		for (const [entryKey, entry] of Object.entries(thumbsInfo.json.entries)) {
			verifyRef(resolvePublicUrl(entry.source), `thumbnails/manifest.json:${entryKey}.source`, {
				bytes: entry.sourceBytes,
				sizeCategory: 'stale_thumbnail_source_bytes',
				sizeSeverity: 'warn',
			});
			const thumbnails = entry.thumbnails || {};
			for (const [sizeKey, t] of Object.entries(thumbnails)) {
				thumbsChecked++;
				if (typeof t.bytes === 'number') thumbBytesSum += t.bytes;
				verifyRef(resolvePublicUrl(t.path), `thumbnails/manifest.json:${entryKey}.thumbnails.${sizeKey}`, {
					bytes: t.bytes,
					width: t.format === 'png' ? t.width : undefined,
					height: t.format === 'png' ? t.height : undefined,
				});
			}
		}
		if (typeof thumbsInfo.json.count === 'number' && thumbsChecked !== thumbsInfo.json.count) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(thumbsManifestPath),
				`count is ${thumbsInfo.json.count}, counted ${thumbsChecked}`
			);
		}
		if (typeof thumbsInfo.json.totalBytes === 'number' && thumbBytesSum !== thumbsInfo.json.totalBytes) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(thumbsManifestPath),
				`totalBytes is ${thumbsInfo.json.totalBytes}, summed ${thumbBytesSum}`
			);
		}
	}

	// 5. Audit public/sounds/windows-real/manifest.json and all WAV files.
	const soundsManifestPath = path.join(soundsRoot, 'manifest.json');
	const soundsInfo = inspectFile(soundsManifestPath);
	let soundFilesVerified = 0;
	if (!soundsInfo.exists || !soundsInfo.json) {
		addFinding('missing_manifest', relRepo(soundsManifestPath), 'Missing or invalid sounds manifest.json');
	} else {
		const sm = soundsInfo.json;
		const manifestWavSet = new Set();
		let wavBytesSum = 0;
		for (const [relWav, meta] of Object.entries(sm.files || {})) {
			const absWav = path.join(soundsRoot, relWav);
			manifestWavSet.add(path.resolve(absWav));
			const res = verifyRef(absWav, `sounds/manifest.json:files.${relWav}`, {
				bytes: meta.bytes,
				sha256: meta.sha256,
			});
			if (res && res.exists && res.valid) {
				soundFilesVerified++;
				wavBytesSum += res.bytes;
			}
		}
		if (typeof sm.totalFiles === 'number' && Object.keys(sm.files || {}).length !== sm.totalFiles) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(soundsManifestPath),
				`totalFiles is ${sm.totalFiles}, manifest lists ${Object.keys(sm.files || {}).length}`
			);
		}
		if (typeof sm.totalBytes === 'number' && wavBytesSum !== sm.totalBytes) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(soundsManifestPath),
				`totalBytes is ${sm.totalBytes}, summed ${wavBytesSum}`
			);
		}
		// Verify all 11 editions have sound mappings and every mapped URL exists.
		const soundEditions = sm.editions || {};
		for (const ed of EDITIONS) {
			const mapping = soundEditions[ed];
			if (!mapping || Object.keys(mapping).length === 0) {
				addFinding('edition_coverage', relRepo(soundsManifestPath), `Missing sound mapping for edition ${ed}`);
				continue;
			}
			editionCoverage[ed].soundEvents = Object.keys(mapping).length;
			for (const [eventName, urlPath] of Object.entries(mapping)) {
				verifyRef(resolvePublicUrl(urlPath), `sounds/manifest.json:editions.${ed}.${eventName}`);
			}
		}
		// Check for orphan WAVs on disk.
		for (const f of soundFiles) {
			if (f.endsWith('.wav') && !manifestWavSet.has(path.resolve(f))) {
				addFinding('orphan_asset', relRepo(f), 'WAV file is not listed in sounds/manifest.json');
			}
		}
	}

	// 6. Audit public/replays/index.json and all 11 <edition>.snapshot.json files.
	const publicReplaysIndexPath = path.join(publicReplaysRoot, 'index.json');
	const publicReplaysInfo = inspectFile(publicReplaysIndexPath);
	let publicReplaySnapshotsOk = 0;
	if (!publicReplaysInfo.exists || !publicReplaysInfo.json) {
		addFinding('missing_manifest', relRepo(publicReplaysIndexPath), 'Missing or invalid public/replays/index.json');
	} else {
		const pri = publicReplaysInfo.json;
		const seenEditions = new Set();
		let totalBytesSum = 0;
		for (const entry of pri.editions || []) {
			seenEditions.add(entry.id);
			const snapAbs = resolvePublicUrl(entry.snapshotUrl);
			const res = verifyRef(snapAbs, `public/replays/index.json:${entry.id}`, {
				bytes: entry.bytes,
				sha256: entry.sha256,
			});
			if (res && res.exists && res.valid && res.json) {
				totalBytesSum += res.bytes;
				let snapOk = true;
				if (res.json.edition?.id !== entry.id) {
					snapOk = false;
					addFinding(
						'replay_mismatch',
						res.relPath,
						`Snapshot edition.id is ${res.json.edition?.id}, expected ${entry.id}`
					);
				}
				if (typeof entry.windowCount === 'number' && (res.json.windows?.length ?? -1) !== entry.windowCount) {
					snapOk = false;
					addFinding(
						'replay_mismatch',
						res.relPath,
						`Snapshot windowCount is ${res.json.windows?.length}, expected ${entry.windowCount}`
					);
				}
				if (
					typeof entry.hotResumeAppCount === 'number' &&
					(res.json.hotResumeApps?.length ?? -1) !== entry.hotResumeAppCount
				) {
					snapOk = false;
					addFinding(
						'replay_mismatch',
						res.relPath,
						`Snapshot hotResumeAppCount is ${res.json.hotResumeApps?.length}, expected ${entry.hotResumeAppCount}`
					);
				}
				if (snapOk) {
					publicReplaySnapshotsOk++;
					if (editionCoverage[entry.id]) editionCoverage[entry.id].publicReplayOk = true;
				}
			}
		}
		for (const ed of EDITIONS) {
			if (!seenEditions.has(ed)) {
				addFinding('edition_coverage', relRepo(publicReplaysIndexPath), `Missing edition ${ed} in public/replays/index.json`);
			}
		}
		if (typeof pri.editionCount === 'number' && pri.editionCount !== EDITIONS.length) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(publicReplaysIndexPath),
				`editionCount is ${pri.editionCount}, expected ${EDITIONS.length}`
			);
		}
		if (typeof pri.totalBytes === 'number' && totalBytesSum !== pri.totalBytes) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(publicReplaysIndexPath),
				`totalBytes is ${pri.totalBytes}, summed ${totalBytesSum}`
			);
		}
	}

	// 7. Audit replays/index.json and all referenced cached replay JSON files.
	const rootReplaysInfo = inspectFile(rootReplaysIndexPath);
	let cacheReplaysVerified = 0;
	if (!rootReplaysInfo.exists || !rootReplaysInfo.json) {
		addFinding('missing_manifest', relRepo(rootReplaysIndexPath), 'Missing or invalid replays/index.json');
	} else {
		const ri = rootReplaysInfo.json;
		const seenEditions = new Set();
		let totalBytesSum = 0;
		let totalFilesCounted = 0;
		for (const entry of ri.editions || []) {
			const ed = entry.edition;
			seenEditions.add(ed);
			const files = entry.files || {};
			let edOk = true;
			for (const reqName of ['boot-sequence.replay.json', 'interactive-session.replay.json']) {
				const meta = files[reqName];
				if (!meta) {
					edOk = false;
					addFinding('broken_manifest_ref', `replays/index.json:${ed}`, `Missing required entry ${reqName}`);
					continue;
				}
				totalFilesCounted++;
				const res = verifyRef(meta.path, `replays/index.json:${ed}.${reqName}`, {
					bytes: meta.bytes,
					sha256: meta.sha256,
				});
				if (res && res.exists && res.valid) {
					totalBytesSum += res.bytes;
					cacheReplaysVerified++;
				} else {
					edOk = false;
				}
			}
			if (edOk && editionCoverage[ed]) {
				editionCoverage[ed].cacheReplaysOk = true;
			}
		}
		for (const ed of EDITIONS) {
			if (!seenEditions.has(ed)) {
				addFinding('edition_coverage', relRepo(rootReplaysIndexPath), `Missing edition ${ed} in replays/index.json`);
			}
		}
		if (typeof ri.replayFileCount === 'number' && totalFilesCounted !== ri.replayFileCount) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(rootReplaysIndexPath),
				`replayFileCount is ${ri.replayFileCount}, counted ${totalFilesCounted}`
			);
		}
		if (typeof ri.totalBytes === 'number' && totalBytesSum !== ri.totalBytes) {
			addFinding(
				'manifest_count_mismatch',
				relRepo(rootReplaysIndexPath),
				`totalBytes is ${ri.totalBytes}, summed ${totalBytesSum}`
			);
		}
	}

	// Tally scanned file categories.
	const countsByExt = {};
	let validCount = 0;
	let invalidCount = 0;
	let totalBytesScanned = 0;
	for (const info of fileCache.values()) {
		if (!info.exists) continue;
		const ext = info.ext || '(none)';
		countsByExt[ext] = (countsByExt[ext] || 0) + 1;
		totalBytesScanned += info.bytes;
		if (info.valid) validCount++;
		else invalidCount++;
	}

	const errorCount = findings.filter((f) => f.severity === 'error').length;
	const warnCount = findings.filter((f) => f.severity === 'warn').length;
	const elapsedMs = Date.now() - startedAt;
	const report = {
		schemaVersion: 1,
		generatedAt: new Date().toISOString(),
		elapsedMs,
		passed: errorCount === 0,
		nodesScanned: validCount + invalidCount,
		totalBytesScanned,
		countsByExt,
		integrity: {
			validFiles: validCount,
			invalidFiles: invalidCount,
			manifestRefsChecked,
			manifestRefsBroken,
			sha256ChecksPassed,
			sha256ChecksFailed,
		},
		coverage: {
			editionsRequired: EDITIONS.length,
			editionsCovered: Object.values(editionCoverage).filter(
				(e) => e.iconPngCount > 0 && e.soundEvents > 0 && e.publicReplayOk && e.cacheReplaysOk
			).length,
			appsRequiredMinimum: MIN_REQUIRED_APPS,
			appsManifestEntries: appTotalEntries,
			vappEntries: appVappEntries,
			appsCompleteMultiSize: appCompleteMultiSize,
			msstylesPartsVerified: msstylesPartCount,
			thumbnailsVerified: thumbsChecked,
			soundWavsVerified: soundFilesVerified,
			publicReplaySnapshotsOk,
			cacheReplaysVerified,
			editions: editionCoverage,
		},
		findingCount: findings.length,
		errorCount,
		warnCount,
		findings,
	};

	fs.mkdirSync(OUT_DIR, { recursive: true });
	fs.writeFileSync(OUT_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

	console.log('=== vibeOS Asset Tree Parity Audit ===');
	console.log(`Nodes scanned:       ${report.nodesScanned} (${(totalBytesScanned / (1024 * 1024)).toFixed(2)} MiB)`);
	console.log(`File types:          ${JSON.stringify(countsByExt)}`);
	console.log(`Editions covered:    ${report.coverage.editionsCovered}/${EDITIONS.length}`);
	console.log(
		`Apps covered:        ${appTotalEntries} manifest entries (${appVappEntries} vapp-*, ${appCompleteMultiSize} complete 16/24/32/48px)`
	);
	console.log(`Manifest refs:       ${manifestRefsChecked} checked, ${manifestRefsBroken} broken`);
	console.log(`SHA-256 checks:      ${sha256ChecksPassed} passed, ${sha256ChecksFailed} failed`);
	console.log(`Findings:            ${findings.length} (${errorCount} errors, ${warnCount} warnings)`);
	console.log(`Elapsed:             ${elapsedMs} ms`);
	console.log(`Report:              ${OUT_FILE}`);

	if (findings.length > 0) {
		console.log('\nFindings:');
		for (const f of findings.slice(0, 20)) {
			console.log(`  [${f.severity}:${f.category}] ${f.target}: ${f.message}`);
		}
	}

	if (strict && findings.length > 0) {
		process.exitCode = 1;
	}
}

main();
