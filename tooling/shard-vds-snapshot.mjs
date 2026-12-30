// Split a .vds.br snapshot into content-addressed chunks (default 16 MiB) plus a
// <id>.vds.manifest.json file compatible with Cloudflare Pages' 25 MiB file cap.
// Reads the source file in a single streaming pass with constant memory overhead
// and writes chunks and manifests atomically.
import { createHash } from 'node:crypto';
import {
	closeSync,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_CHUNK_BYTES = 16 * 1024 * 1024;
export const MAX_CHUNK_BYTES = 24 * 1024 * 1024;
export const DEFAULT_OUT_DIR = 'public/vibedos-states';
export const DEFAULT_CHUNK_DIR = 'chunks';
export const MANIFEST_VERSION = 1;
export const MANIFEST_KIND = 'vds-brotli';

const HEX64_RE = /^[0-9a-f]{64}$/;
let tmpSeq = 0;

function sha256Hex(buffer) {
	return createHash('sha256').update(buffer).digest('hex');
}

function writeFileAtomic(destPath, data) {
	mkdirSync(dirname(destPath), { recursive: true });
	tmpSeq += 1;
	const tmpPath = `${destPath}.tmp.${process.pid}.${tmpSeq}`;
	try {
		writeFileSync(tmpPath, data);
		renameSync(tmpPath, destPath);
	} catch (err) {
		try {
			if (existsSync(tmpPath)) {
				unlinkSync(tmpPath);
			}
		} catch {
			// Preserve the original write or rename error.
		}
		throw err;
	}
}

export function deriveSnapshotId(inputPath) {
	const name = basename(inputPath);
	const stripped = name
		.replace(/\.vds\.br$/i, '')
		.replace(/\.vds$/i, '')
		.replace(/\.br$/i, '');
	if (!stripped) {
		throw new Error(`Cannot derive snapshot id from input path: ${inputPath}`);
	}
	return stripped;
}

export function validateChunkDir(chunkDir) {
	if (typeof chunkDir !== 'string' || !chunkDir.trim()) {
		throw new Error('chunkDir must be a non-empty relative path');
	}
	const trimmed = chunkDir.trim();
	if (isAbsolute(trimmed)) {
		throw new Error(`chunkDir must be relative, got: ${chunkDir}`);
	}
	const normalized = normalize(trimmed).replace(/\\/g, '/').replace(/\/+$/, '');
	if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
		throw new Error(`chunkDir must stay inside outDir, got: ${chunkDir}`);
	}
	return normalized;
}

export function validateManifest(manifest) {
	if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
		throw new Error('Manifest must be a JSON object');
	}
	if (manifest.version !== MANIFEST_VERSION) {
		throw new Error(`Unsupported manifest version: ${manifest.version}`);
	}
	if (manifest.kind !== MANIFEST_KIND) {
		throw new Error(`Unsupported manifest kind: ${manifest.kind}`);
	}
	if (typeof manifest.id !== 'string' || !manifest.id.trim()) {
		throw new Error('Manifest id must be a non-empty string');
	}
	if (typeof manifest.filename !== 'string' || !manifest.filename.trim()) {
		throw new Error('Manifest filename must be a non-empty string');
	}
	if (manifest.codec !== 'br') {
		throw new Error(`Unsupported manifest codec: ${manifest.codec}`);
	}
	if (!Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0) {
		throw new Error(`Invalid totalBytes: ${manifest.totalBytes}`);
	}
	if (typeof manifest.sha256 !== 'string' || !HEX64_RE.test(manifest.sha256)) {
		throw new Error(`Invalid manifest sha256: ${manifest.sha256}`);
	}
	validateChunkDir(manifest.chunkDir);
	if (
		!Number.isSafeInteger(manifest.chunkMaxBytes) ||
		manifest.chunkMaxBytes <= 0 ||
		manifest.chunkMaxBytes > MAX_CHUNK_BYTES
	) {
		throw new Error(`Invalid chunkMaxBytes: ${manifest.chunkMaxBytes}`);
	}
	if (!Array.isArray(manifest.chunks)) {
		throw new Error('Manifest chunks must be an array');
	}

	let expectedOffset = 0;
	for (let i = 0; i < manifest.chunks.length; i += 1) {
		const chunk = manifest.chunks[i];
		if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) {
			throw new Error(`Manifest chunk[${i}] must be an object`);
		}
		if (typeof chunk.hash !== 'string' || !HEX64_RE.test(chunk.hash)) {
			throw new Error(`Manifest chunk[${i}] has invalid hash: ${chunk.hash}`);
		}
		if (!Number.isSafeInteger(chunk.offset) || chunk.offset !== expectedOffset) {
			throw new Error(
				`Manifest chunk[${i}] offset mismatch: expected ${expectedOffset}, got ${chunk.offset}`,
			);
		}
		if (
			!Number.isSafeInteger(chunk.size) ||
			chunk.size <= 0 ||
			chunk.size > manifest.chunkMaxBytes
		) {
			throw new Error(`Manifest chunk[${i}] has invalid size: ${chunk.size}`);
		}
		expectedOffset += chunk.size;
	}

	if (expectedOffset !== manifest.totalBytes) {
		throw new Error(
			`Manifest chunk sizes sum to ${expectedOffset}, expected totalBytes ${manifest.totalBytes}`,
		);
	}
}

export function verifyShardedSnapshot(manifestPath) {
	const resolvedManifestPath = resolve(manifestPath);
	const rawText = readFileSync(resolvedManifestPath, 'utf8');
	const manifest = JSON.parse(rawText);
	validateManifest(manifest);

	const chunkBaseDir = join(dirname(resolvedManifestPath), manifest.chunkDir);
	const fullHash = createHash('sha256');
	let totalBytes = 0;

	for (let i = 0; i < manifest.chunks.length; i += 1) {
		const chunk = manifest.chunks[i];
		const chunkPath = join(chunkBaseDir, `${chunk.hash}.bin`);
		if (!existsSync(chunkPath)) {
			throw new Error(`Missing chunk[${i}]: ${chunkPath}`);
		}
		const bytes = readFileSync(chunkPath);
		if (bytes.byteLength !== chunk.size) {
			throw new Error(
				`Chunk[${i}] size mismatch at ${chunkPath}: expected ${chunk.size}, got ${bytes.byteLength}`,
			);
		}
		const actualHash = sha256Hex(bytes);
		if (actualHash !== chunk.hash) {
			throw new Error(
				`Chunk[${i}] sha256 mismatch at ${chunkPath}: expected ${chunk.hash}, got ${actualHash}`,
			);
		}
		fullHash.update(bytes);
		totalBytes += bytes.byteLength;
	}

	if (totalBytes !== manifest.totalBytes) {
		throw new Error(
			`Reassembled size mismatch: expected ${manifest.totalBytes}, got ${totalBytes}`,
		);
	}

	const actualFullHash = fullHash.digest('hex');
	if (actualFullHash !== manifest.sha256) {
		throw new Error(
			`Reassembled sha256 mismatch: expected ${manifest.sha256}, got ${actualFullHash}`,
		);
	}

	return {
		ok: true,
		id: manifest.id,
		totalBytes,
		chunkCount: manifest.chunks.length,
		sha256: actualFullHash,
	};
}

export function shardVdsSnapshot(options) {
	const {
		inputPath,
		id = deriveSnapshotId(inputPath),
		outDir = DEFAULT_OUT_DIR,
		chunkBytes = DEFAULT_CHUNK_BYTES,
		chunkDir = DEFAULT_CHUNK_DIR,
		verify = false,
	} = options;

	if (!inputPath || typeof inputPath !== 'string') {
		throw new Error('inputPath is required');
	}
	if (!Number.isSafeInteger(chunkBytes) || chunkBytes <= 0 || chunkBytes > MAX_CHUNK_BYTES) {
		throw new Error(`chunkBytes must be an integer between 1 and ${MAX_CHUNK_BYTES}, got ${chunkBytes}`);
	}
	const safeChunkDir = validateChunkDir(chunkDir);
	const resolvedInput = resolve(inputPath);
	const resolvedOutDir = resolve(outDir);
	const chunkBaseDir = join(resolvedOutDir, safeChunkDir);

	mkdirSync(chunkBaseDir, { recursive: true });

	const fd = openSync(resolvedInput, 'r');
	const fullHash = createHash('sha256');
	const chunks = [];
	let chunksWritten = 0;
	let chunksReused = 0;
	let offset = 0;
	let fileSize = 0;

	try {
		const stat = fstatSync(fd);
		if (!stat.isFile()) {
			throw new Error(`Input path is not a regular file: ${resolvedInput}`);
		}
		fileSize = stat.size;

		const readBuf = Buffer.allocUnsafe(Math.min(chunkBytes, Math.max(1, fileSize)));
		while (offset < fileSize) {
			const want = Math.min(chunkBytes, fileSize - offset);
			let filled = 0;
			while (filled < want) {
				const n = readSync(fd, readBuf, filled, want - filled, offset + filled);
				if (n === 0) {
					break;
				}
				filled += n;
			}
			if (filled === 0) {
				break;
			}

			const slice = readBuf.subarray(0, filled);
			const chunkHash = sha256Hex(slice);
			fullHash.update(slice);

			const chunkPath = join(chunkBaseDir, `${chunkHash}.bin`);
			if (existsSync(chunkPath)) {
				const existingStat = statSync(chunkPath);
				if (!existingStat.isFile() || existingStat.size !== filled) {
					throw new Error(
						`Existing chunk collision or corruption at ${chunkPath}: expected ${filled} bytes, got ${existingStat.size}`,
					);
				}
				chunksReused += 1;
			} else {
				writeFileAtomic(chunkPath, slice);
				chunksWritten += 1;
			}

			chunks.push({
				hash: chunkHash,
				offset,
				size: filled,
			});
			offset += filled;
		}
	} finally {
		closeSync(fd);
	}

	if (offset !== fileSize) {
		throw new Error(`Short read on ${resolvedInput}: read ${offset} of ${fileSize} bytes`);
	}

	const manifest = {
		version: MANIFEST_VERSION,
		kind: MANIFEST_KIND,
		id: String(id).trim(),
		filename: basename(resolvedInput),
		codec: 'br',
		totalBytes: offset,
		sha256: fullHash.digest('hex'),
		chunkDir: safeChunkDir,
		chunkMaxBytes: chunkBytes,
		chunks,
	};
	validateManifest(manifest);

	const manifestPath = join(resolvedOutDir, `${manifest.id}.vds.manifest.json`);
	writeFileAtomic(manifestPath, JSON.stringify(manifest, null, '\t') + '\n');

	const verified = verify ? verifyShardedSnapshot(manifestPath) : null;
	return {
		manifestPath,
		manifest,
		chunksWritten,
		chunksReused,
		verified,
	};
}

function parsePositiveInt(value, flagName) {
	if (!/^\d+$/.test(value)) {
		throw new Error(`${flagName} must be a positive integer, got: ${value}`);
	}
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed) || parsed <= 0) {
		throw new Error(`${flagName} is out of range: ${value}`);
	}
	return parsed;
}

export function parseArgs(argv) {
	const opts = {
		inputPath: null,
		id: undefined,
		outDir: DEFAULT_OUT_DIR,
		chunkBytes: DEFAULT_CHUNK_BYTES,
		chunkDir: DEFAULT_CHUNK_DIR,
		verify: false,
		help: false,
	};

	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--help' || arg === '-h') {
			opts.help = true;
			return opts;
		}
		if (arg === '--verify') {
			opts.verify = true;
			continue;
		}
		if (arg === '--id' || arg.startsWith('--id=')) {
			const val = arg === '--id' ? argv[++i] : arg.slice('--id='.length);
			if (!val) throw new Error('Missing value for --id');
			opts.id = val;
			continue;
		}
		if (arg === '--out-dir' || arg.startsWith('--out-dir=')) {
			const val = arg === '--out-dir' ? argv[++i] : arg.slice('--out-dir='.length);
			if (!val) throw new Error('Missing value for --out-dir');
			opts.outDir = val;
			continue;
		}
		if (arg === '--chunk-bytes' || arg.startsWith('--chunk-bytes=')) {
			const val = arg === '--chunk-bytes' ? argv[++i] : arg.slice('--chunk-bytes='.length);
			if (!val) throw new Error('Missing value for --chunk-bytes');
			opts.chunkBytes = parsePositiveInt(val, '--chunk-bytes');
			continue;
		}
		if (arg === '--chunk-dir' || arg.startsWith('--chunk-dir=')) {
			const val = arg === '--chunk-dir' ? argv[++i] : arg.slice('--chunk-dir='.length);
			if (!val) throw new Error('Missing value for --chunk-dir');
			opts.chunkDir = val;
			continue;
		}
		if (arg.startsWith('-')) {
			throw new Error(`Unknown option: ${arg}`);
		}
		if (opts.inputPath !== null) {
			throw new Error(`Unexpected extra positional argument: ${arg}`);
		}
		opts.inputPath = arg;
	}

	return opts;
}

function printUsage() {
	console.log(
		[
			'Usage: node tooling/shard-vds-snapshot.mjs <input.vds.br> [options]',
			'',
			'Options:',
			'  --id STEM              Override snapshot id (derived from filename by default)',
			`  --out-dir DIR          Output directory (default: ${DEFAULT_OUT_DIR})`,
			`  --chunk-bytes N        Max bytes per chunk, <= ${MAX_CHUNK_BYTES} (default: ${DEFAULT_CHUNK_BYTES})`,
			`  --chunk-dir DIR        Relative chunk directory inside out-dir (default: ${DEFAULT_CHUNK_DIR})`,
			'  --verify               Re-read all chunks and verify sizes and SHA-256 digests',
			'  -h, --help             Show this help message',
		].join('\n'),
	);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const opts = parseArgs(process.argv.slice(2));
		if (opts.help) {
			printUsage();
			process.exit(0);
		}
		if (!opts.inputPath) {
			printUsage();
			process.exit(1);
		}
		const result = shardVdsSnapshot(opts);
		const verifyTag = result.verified ? ' verified' : '';
		console.log(
			`shard-vds-snapshot: ${result.manifest.id} (${result.manifest.totalBytes} bytes, ` +
				`${result.manifest.chunks.length} chunks, ${result.chunksWritten} written, ` +
				`${result.chunksReused} reused${verifyTag}) -> ${result.manifestPath}`,
		);
	} catch (err) {
		console.error(`shard-vds-snapshot: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(1);
	}
}
