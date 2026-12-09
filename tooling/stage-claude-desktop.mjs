// Stages the real Claude Desktop ASAR (/usr/lib/claude-desktop/resources/app.asar,
// from patrickjaja/claude-desktop-extra) into public/electron-apps/claude/ as
// <=16 MiB binary chunks with an asar-manifest.json and a 128x128 RGBA icon.png
// so every staged file stays well below Cloudflare Pages' 25 MiB single-file limit.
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

const SOURCE_ASAR = process.env.CLAUDE_DESKTOP_ASAR || '/usr/lib/claude-desktop/resources/app.asar';
const SOURCE_RELEASE_JSON = '/usr/lib/claude-desktop/resources/cdb-release.json';
const ICON_CANDIDATES = [
	'/usr/share/icons/hicolor/128x128/apps/claude-desktop.png',
	'/usr/lib/claude-desktop/resources/icon.png',
];

const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MiB (16777216 bytes)
const MAX_ALLOWED_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB hard cap (< 25 MiB Cloudflare limit)

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const outDir = join(root, 'public', 'electron-apps', 'claude');
const outManifestPath = join(outDir, 'asar-manifest.json');
const outIconPath = join(outDir, 'icon.png');
const legacyFakeAsarPath = join(outDir, 'app.asar');

function sha256(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

function parseAsarHeaderPackageJson(buf) {
	if (buf.byteLength < 16) {
		throw new Error(`Invalid ASAR archive: too small (${buf.byteLength} bytes)`);
	}
	const headerSize = buf.readUInt32LE(4);
	const jsonLen = buf.readUInt32LE(12);
	const jsonEnd = 16 + jsonLen;
	const dataBase = 8 + headerSize;
	if (headerSize < 8 || jsonLen === 0 || jsonEnd > buf.byteLength || dataBase > buf.byteLength) {
		throw new Error(`Invalid ASAR header: headerSize=${headerSize}, jsonLen=${jsonLen}, total=${buf.byteLength}`);
	}
	const header = JSON.parse(buf.subarray(16, jsonEnd).toString('utf8'));
	const pkgNode = header?.files?.['package.json'];
	if (!pkgNode || pkgNode.unpacked || pkgNode.files) {
		return {};
	}
	const start = dataBase + Number(pkgNode.offset ?? 0);
	const end = start + Number(pkgNode.size ?? 0);
	return JSON.parse(buf.subarray(start, end).toString('utf8'));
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
	const width = buf.readUInt32BE(16);
	const height = buf.readUInt32BE(20);
	const bitDepth = buf[24];
	const colorType = buf[25];
	return { width, height, bitDepth, colorType };
}

function stageClaudeDesktop() {
	if (!existsSync(SOURCE_ASAR)) {
		if (existsSync(outManifestPath)) {
			const existing = JSON.parse(readFileSync(outManifestPath, 'utf8'));
			const chunksOk =
				Array.isArray(existing.chunks) &&
				existing.chunks.length > 0 &&
				existing.chunks.every((name) => existsSync(join(outDir, name)));
			if (chunksOk) {
				console.log(
					`[stage-claude-desktop] Source ${SOURCE_ASAR} not present; keeping existing staged chunks (${existing.chunks.length} parts, ${existing.totalSize} bytes).`
				);
				return;
			}
		}
		throw new Error(`Real Claude Desktop ASAR not found at ${SOURCE_ASAR}`);
	}

	mkdirSync(outDir, { recursive: true });

	const asarBytes = readFileSync(SOURCE_ASAR);
	const totalSize = asarBytes.byteLength;
	const asarSha256 = sha256(asarBytes);
	const pkg = parseAsarHeaderPackageJson(asarBytes);
	const releaseTag = readReleaseTag();

	// Remove the old fake 25 KB app.asar and any stale chunk files.
	if (existsSync(legacyFakeAsarPath)) {
		rmSync(legacyFakeAsarPath, { force: true });
	}
	for (const entry of readdirSync(outDir)) {
		if (/^app\.asar\.part\d+$/.test(entry)) {
			rmSync(join(outDir, entry), { force: true });
		}
	}

	const chunkCount = Math.ceil(totalSize / CHUNK_SIZE);
	const chunks = [];
	const reassemblyHash = createHash('sha256');

	for (let i = 0; i < chunkCount; i++) {
		const start = i * CHUNK_SIZE;
		const end = Math.min(start + CHUNK_SIZE, totalSize);
		const slice = asarBytes.subarray(start, end);
		const chunkName = `app.asar.part${String(i).padStart(2, '0')}`;
		const chunkPath = join(outDir, chunkName);
		writeFileSync(chunkPath, slice);
		reassemblyHash.update(slice);
		chunks.push(chunkName);
	}

	const reassembledSha = reassemblyHash.digest('hex');
	if (reassembledSha !== asarSha256) {
		throw new Error(`Chunk reassembly SHA-256 mismatch: expected ${asarSha256}, got ${reassembledSha}`);
	}

	const manifest = {
		version: 'claude-desktop-extra',
		appVersion: typeof pkg.version === 'string' ? pkg.version : 'unknown',
		releaseTag: releaseTag ?? undefined,
		main: typeof pkg.main === 'string' ? pkg.main : '.vite/build/launcher.js',
		totalSize,
		chunkSize: CHUNK_SIZE,
		sha256: asarSha256,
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

	// Verify every file in public/electron-apps/claude/ is strictly < 20 MiB
	// and that no fake app.asar remains.
	const stagedEntries = readdirSync(outDir).sort();
	for (const entry of stagedEntries) {
		if (entry === 'app.asar') {
			throw new Error('Legacy fake app.asar must not remain in public/electron-apps/claude/');
		}
		const fullPath = join(outDir, entry);
		const st = statSync(fullPath);
		if (st.size >= MAX_ALLOWED_FILE_BYTES) {
			throw new Error(
				`Staged file ${entry} is ${st.size} bytes (>= ${MAX_ALLOWED_FILE_BYTES} bytes cap)`
			);
		}
	}

	console.log(
		`[stage-claude-desktop] Staged ${pkg.productName ?? 'Claude'} v${manifest.appVersion}` +
			(releaseTag ? ` (${releaseTag})` : '') +
			`: ${totalSize} bytes into ${chunks.length} chunks (<= ${CHUNK_SIZE} bytes each), sha256=${asarSha256.slice(0, 12)}`
	);
	console.log(
		`[stage-claude-desktop] Icon: ${iconMeta.width}x${iconMeta.height} ${iconMeta.bitDepth}-bit colorType=${iconMeta.colorType} (from ${iconSource ?? 'existing'})`
	);
	for (const entry of stagedEntries) {
		const size = statSync(join(outDir, entry)).size;
		console.log(`  - ${entry}: ${(size / (1024 * 1024)).toFixed(2)} MiB (${size} bytes)`);
	}
}

stageClaudeDesktop();
