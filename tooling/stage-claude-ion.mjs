// Stages the official Claude Desktop 3P offline React/Vite SPA
// (/usr/lib/claude-desktop/resources/ion-dist.asar, from patrickjaja/claude-desktop-extra)
// into public/electron-apps/claude/ by pruning non-en-US locales and heavy media,
// repacking into a clean ASAR, gzip-compressing, and chunking into <= 16 MiB parts
// (well under Cloudflare Pages' 25 MiB per-file limit).
import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const SOURCE_ION_ASAR =
	process.env.CLAUDE_ION_ASAR || '/usr/lib/claude-desktop/resources/ion-dist.asar';
const SOURCE_RELEASE_JSON = '/usr/lib/claude-desktop/resources/cdb-release.json';
const ICON_CANDIDATES = [
	'/usr/share/icons/hicolor/128x128/apps/claude-desktop.png',
	'/usr/lib/claude-desktop/resources/icon.png',
];

const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB
const MAX_ALLOWED_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB (< 25 MiB Cloudflare Pages cap)

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(root, 'public', 'electron-apps', 'claude');
const outManifestPath = join(outDir, 'ion-manifest.json');
const outIconPath = join(outDir, 'icon.png');
const outSourcePath = join(outDir, 'SOURCE');
const outLicensePath = join(outDir, 'LICENSE');

function sha256(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

function readReleaseTag() {
	try {
		if (existsSync(SOURCE_RELEASE_JSON)) {
			const parsed = JSON.parse(readFileSync(SOURCE_RELEASE_JSON, 'utf8'));
			if (parsed && typeof parsed.tag === 'string') {
				return parsed.tag;
			}
		}
	} catch {
		// Optional release metadata.
	}
	return null;
}

function verifyPngSignature(buf, label) {
	const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
	if (buf.length < 24 || !sig.every((b, idx) => buf[idx] === b)) {
		throw new Error(`${label} is not a valid PNG`);
	}
	return {
		width: buf.readUInt32BE(16),
		height: buf.readUInt32BE(20),
		bitDepth: buf[24],
		colorType: buf[25],
	};
}

function shouldDropEntry(relPath) {
	// Keep en-US locales; prune all other i18n JSON bundles (~44.8 MB).
	if (relPath.startsWith('i18n/') && relPath.endsWith('.json') && !relPath.endsWith('en-US.json')) {
		return true;
	}
	// Prune large audio/video clips not needed for core UI.
	if (/\.(mov|webm|mp3)$/i.test(relPath)) {
		return true;
	}
	return false;
}

function pruneAndPackAsar(srcBytes) {
	if (srcBytes.byteLength < 16) {
		throw new Error(`Invalid ion-dist.asar: too small (${srcBytes.byteLength} bytes)`);
	}
	const headerSize = srcBytes.readUInt32LE(4);
	const jsonLen = srcBytes.readUInt32LE(12);
	const jsonEnd = 16 + jsonLen;
	const dataBase = 8 + headerSize;
	if (headerSize < 8 || jsonLen === 0 || jsonEnd > srcBytes.byteLength || dataBase > srcBytes.byteLength) {
		throw new Error(
			`Invalid ion-dist.asar header: headerSize=${headerSize}, jsonLen=${jsonLen}, total=${srcBytes.byteLength}`
		);
	}

	const header = JSON.parse(srcBytes.subarray(16, jsonEnd).toString('utf8'));
	const payloadSlices = [];
	let nextOffset = 0;
	let keptFiles = 0;
	let keptBytes = 0;
	let droppedFiles = 0;
	let droppedBytes = 0;

	function walk(node, prefix) {
		const out = { files: {} };
		for (const [name, child] of Object.entries(node.files || {})) {
			const rel = prefix ? `${prefix}/${name}` : name;
			if (child.files) {
				const sub = walk(child, rel);
				if (Object.keys(sub.files).length > 0) {
					out.files[name] = sub;
				}
			} else if (child.unpacked) {
				droppedFiles++;
			} else if (child.link) {
				out.files[name] = { link: child.link };
			} else {
				const size = Number(child.size || 0);
				if (shouldDropEntry(rel)) {
					droppedFiles++;
					droppedBytes += size;
					continue;
				}
				const srcStart = dataBase + Number(child.offset || 0);
				const srcEnd = srcStart + size;
				if (srcStart < dataBase || srcEnd > srcBytes.byteLength) {
					throw new Error(`Entry ${rel} out of bounds in ion-dist.asar`);
				}
				payloadSlices.push(srcBytes.subarray(srcStart, srcEnd));
				out.files[name] = {
					size,
					offset: String(nextOffset),
				};
				nextOffset += size;
				keptFiles++;
				keptBytes += size;
			}
		}
		return out;
	}

	const newHeader = walk(header, '');
	const headerBuf = Buffer.from(JSON.stringify(newHeader), 'utf8');
	const pad = (4 - (headerBuf.length % 4)) % 4;
	const headerPayloadSize = 4 + headerBuf.length + pad;
	const pickle = Buffer.alloc(16 + headerBuf.length + pad);
	pickle.writeUInt32LE(4, 0);
	pickle.writeUInt32LE(headerPayloadSize + 4, 4);
	pickle.writeUInt32LE(headerPayloadSize, 8);
	pickle.writeUInt32LE(headerBuf.length, 12);
	headerBuf.copy(pickle, 16);

	const asarBytes = Buffer.concat([pickle, ...payloadSlices]);
	return {
		asarBytes,
		keptFiles,
		keptBytes,
		droppedFiles,
		droppedBytes,
	};
}

function stageClaudeIon() {
	if (!existsSync(SOURCE_ION_ASAR)) {
		if (existsSync(outManifestPath)) {
			const existing = JSON.parse(readFileSync(outManifestPath, 'utf8'));
			const chunksOk =
				Array.isArray(existing.chunks) &&
				existing.chunks.length > 0 &&
				existing.chunks.every((name) => existsSync(join(outDir, name)));
			if (chunksOk) {
				console.log(
					`[stage-claude-ion] Source ${SOURCE_ION_ASAR} not present; keeping existing staged chunks (${existing.chunks.length} parts, ${existing.compressedSize} bytes).`
				);
				return;
			}
		}
		throw new Error(`Claude Desktop ion-dist.asar not found at ${SOURCE_ION_ASAR}`);
	}

	mkdirSync(outDir, { recursive: true });

	const srcBytes = readFileSync(SOURCE_ION_ASAR);
	const releaseTag = readReleaseTag();
	const { asarBytes, keptFiles, keptBytes, droppedFiles, droppedBytes } = pruneAndPackAsar(srcBytes);
	const uncompressedSha256 = sha256(asarBytes);

	// Remove old unused app.asar chunks, legacy asar-manifest.json, and stale ion-dist chunks.
	for (const entry of readdirSync(outDir)) {
		if (
			entry === 'app.asar' ||
			entry === 'asar-manifest.json' ||
			/^app\.asar\.part\d+$/.test(entry) ||
			/^ion-dist\.asar\.gz\.part\d+$/.test(entry) ||
			/^ion-dist\.part\d+\.gz$/.test(entry)
		) {
			rmSync(join(outDir, entry), { force: true });
		}
	}

	// Split raw ASAR first and gzip each part independently so every file is a valid
	// standalone gzip stream (satisfies estrogen canary scan and enables parallel gunzip).
	const RAW_SLICE_SIZE = 40 * 1024 * 1024;
	const chunkCount = Math.ceil(asarBytes.byteLength / RAW_SLICE_SIZE);
	const chunks = [];
	const reassemblyHash = createHash('sha256');
	let totalCompressedSize = 0;

	for (let i = 0; i < chunkCount; i++) {
		const start = i * RAW_SLICE_SIZE;
		const end = Math.min(start + RAW_SLICE_SIZE, asarBytes.byteLength);
		const rawSlice = asarBytes.subarray(start, end);
		const gzPart = gzipSync(rawSlice, { level: 6 });
		if (gzPart.byteLength > 24 * 1024 * 1024) {
			throw new Error(`Compressed chunk ${i} exceeds 24 MiB (${gzPart.byteLength} bytes)`);
		}
		const chunkName = `ion-dist.part${String(i).padStart(2, '0')}.gz`;
		writeFileSync(join(outDir, chunkName), gzPart);
		reassemblyHash.update(rawSlice);
		totalCompressedSize += gzPart.byteLength;
		chunks.push(chunkName);
	}

	const reassembledSha = reassemblyHash.digest('hex');
	if (reassembledSha !== uncompressedSha256) {
		throw new Error(`Chunk reassembly SHA-256 mismatch: expected ${uncompressedSha256}, got ${reassembledSha}`);
	}

	const manifest = {
		version: 'claude-desktop-ion-3p',
		releaseTag: releaseTag ?? undefined,
		encoding: 'gzip-chunks',
		entry: 'index.html',
		fileCount: keptFiles,
		compressedSize: totalCompressedSize,
		uncompressedSize: asarBytes.byteLength,
		chunkSize: RAW_SLICE_SIZE,
		sha256: uncompressedSha256,
		uncompressedSha256,
		chunks,
	};
	writeFileSync(outManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

	const iconSource = ICON_CANDIDATES.find((candidate) => existsSync(candidate));
	if (iconSource) {
		copyFileSync(iconSource, outIconPath);
	} else if (!existsSync(outIconPath)) {
		throw new Error(`Claude Desktop icon not found in: ${ICON_CANDIDATES.join(', ')}`);
	}
	const iconMeta = verifyPngSignature(readFileSync(outIconPath), outIconPath);

	writeFileSync(
		outSourcePath,
		[
			'Product: Claude Desktop 3P offline SPA (ion-dist)',
			`Release: ${releaseTag ?? 'unknown'}`,
			`Extracted from: ${SOURCE_ION_ASAR}`,
			`Pruned entries: ${keptFiles} kept (${keptBytes} bytes), ${droppedFiles} dropped (${droppedBytes} bytes)`,
			`Compressed total: ${totalCompressedSize} bytes (${chunks.length} standalone gzip parts)`,
			`Archive SHA-256 (raw ASAR): ${uncompressedSha256}`,
			'Upstream packaging: https://github.com/patrickjaja/claude-desktop-extra',
			'',
		].join('\n'),
		'utf8'
	);

	writeFileSync(
		outLicensePath,
		[
			'Claude Desktop (ion-dist web frontend)',
			'Copyright Anthropic, PBC. All rights reserved.',
			'Staged locally from the installed Claude Desktop 3P bundle for offline/same-origin execution in vibeOS.',
			'Third-party notices are included inside the archive at third-party-notices.txt.',
			'See https://www.anthropic.com/legal/consumer-terms for terms of service.',
			'',
		].join('\n'),
		'utf8'
	);

	// Verify every top-level file in public/electron-apps/claude/ is strictly < 20 MiB.
	const stagedEntries = readdirSync(outDir).sort();
	for (const entry of stagedEntries) {
		const fullPath = join(outDir, entry);
		const st = statSync(fullPath);
		if (st.isFile() && st.size >= MAX_ALLOWED_FILE_BYTES) {
			throw new Error(
				`Staged file ${entry} is ${st.size} bytes (>= ${MAX_ALLOWED_FILE_BYTES} bytes cap)`
			);
		}
	}

	console.log(
		`[stage-claude-ion] Staged Claude Desktop ion-dist (${releaseTag ?? 'unknown'}): ` +
			`${keptFiles} files (${(asarBytes.byteLength / 1048576).toFixed(2)} MiB raw -> ` +
			`${(totalCompressedSize / 1048576).toFixed(2)} MiB gzip across ${chunks.length} chunks), ` +
			`dropped ${droppedFiles} files (${(droppedBytes / 1048576).toFixed(2)} MiB)`
	);
	console.log(
		`[stage-claude-ion] Icon: ${iconMeta.width}x${iconMeta.height} ${iconMeta.bitDepth}-bit colorType=${iconMeta.colorType}`
	);
	for (const entry of stagedEntries) {
		const fullPath = join(outDir, entry);
		const st = statSync(fullPath);
		if (st.isFile()) {
			console.log(`  - ${entry}: ${(st.size / 1048576).toFixed(2)} MiB (${st.size} bytes)`);
		}
	}
}

stageClaudeIon();
