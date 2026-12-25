#!/usr/bin/env node
// Packages a staged Roblox Studio directory (default:
// /tmp/roblox-studio-build/stage/RobloxStudio/) plus sibling Places/ into
// content-addressed SHA-256 chunks strictly under Cloudflare Pages' 25 MiB
// per-file limit, plus a manifest.json for on-demand streaming into vibe-win
// and vibebox. No ISO files are created and nothing is written into git.

import { createHash } from 'node:crypto';
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';

const CF_PAGES_MAX_FILE_BYTES = 25 * 1024 * 1024;
const CF_PAGES_MAX_FILES = 20000;
const DEFAULT_CHUNK_BYTES = 16 * 1024 * 1024; // 16 MiB (headroom under 25 MiB)
const DEFAULT_SOURCE_DIR =
	process.env.ROBLOX_STUDIO_STAGE || '/tmp/roblox-studio-build/stage/RobloxStudio';
const DEFAULT_OUT_DIR =
	process.env.ROBLOX_STUDIO_BUNDLE_OUT ||
	join(process.env.HOME || '/tmp', '.cache', 'vibeos-roblox-studio', 'bundle');

function parseArgs(argv) {
	const opts = {
		source: DEFAULT_SOURCE_DIR,
		placesDir: '',
		out: DEFAULT_OUT_DIR,
		chunkBytes: DEFAULT_CHUNK_BYTES,
		dryRun: false,
		verify: false,
		keepPlaces: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--source' && argv[i + 1]) {
			opts.source = resolve(argv[++i]);
		} else if (arg === '--places' && argv[i + 1]) {
			opts.placesDir = resolve(argv[++i]);
		} else if (arg === '--out' && argv[i + 1]) {
			opts.out = resolve(argv[++i]);
		} else if (arg === '--chunk-bytes' && argv[i + 1]) {
			opts.chunkBytes = Number(argv[++i]);
		} else if (arg === '--dry-run') {
			opts.dryRun = true;
		} else if (arg === '--verify') {
			opts.verify = true;
		} else if (arg === '--keep-places') {
			opts.keepPlaces = true;
		} else if (arg === '--help' || arg === '-h') {
			console.log(
				[
					'Usage: node tooling/stage-roblox-studio.mjs [options]',
					'',
					'Options:',
					`  --source <dir>       Staged RobloxStudio directory (default: ${DEFAULT_SOURCE_DIR})`,
					'  --places <dir>       Optional Places directory (default: sibling ../Places)',
					`  --out <dir>          Output bundle directory (default: ${DEFAULT_OUT_DIR})`,
					`  --chunk-bytes <n>    Max chunk size in bytes, < 25 MiB (default: ${DEFAULT_CHUNK_BYTES})`,
					'  --keep-places        Preserve existing Places/ entries from out/manifest.json',
					'  --dry-run            Compute manifest stats without writing chunk files',
					'  --verify             Verify every chunk SHA-256 and size against manifest.json',
				].join('\n'),
			);
			process.exit(0);
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	if (!Number.isInteger(opts.chunkBytes) || opts.chunkBytes <= 0 || opts.chunkBytes >= CF_PAGES_MAX_FILE_BYTES) {
		throw new Error(
			`--chunk-bytes must be an integer between 1 and ${CF_PAGES_MAX_FILE_BYTES - 1}, got ${opts.chunkBytes}`,
		);
	}
	return opts;
}

function sha256(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

function collectFiles(rootDir, prefix = '') {
	const results = [];
	const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name),
	);
	for (const entry of entries) {
		const fullPath = join(rootDir, entry.name);
		const relPath = (prefix ? `${prefix}/${entry.name}` : entry.name).split(sep).join('/');
		if (entry.isDirectory()) {
			results.push(...collectFiles(fullPath, relPath));
		} else if (entry.isFile()) {
			// Skip ISO images and IDA databases to keep bundle Cloudflare Pages safe.
			if (/\.(iso|i64)$/i.test(entry.name)) continue;
			const st = statSync(fullPath);
			results.push({ fullPath, relPath, size: st.size });
		}
	}
	return results;
}

function chunkFile(fileEntry, chunkBytes, chunksDir, knownChunks, dryRun) {
	const fileHash = createHash('sha256');
	const chunks = [];
	const fd = openSync(fileEntry.fullPath, 'r');
	const buf = Buffer.allocUnsafe(Math.min(Math.max(fileEntry.size, 1), chunkBytes));
	let offset = 0;
	try {
		if (fileEntry.size === 0) {
			const emptyHash = sha256(Buffer.alloc(0));
			if (!knownChunks.has(emptyHash)) {
				knownChunks.set(emptyHash, 0);
				if (!dryRun) {
					writeFileSync(join(chunksDir, `${emptyHash}.bin`), Buffer.alloc(0));
				}
			}
			chunks.push({ hash: emptyHash, offset: 0, size: 0 });
		} else {
			while (offset < fileEntry.size) {
				const toRead = Math.min(chunkBytes, fileEntry.size - offset);
				let bytesRead = 0;
				while (bytesRead < toRead) {
					const n = readSync(fd, buf, bytesRead, toRead - bytesRead, offset + bytesRead);
					if (n === 0) break;
					bytesRead += n;
				}
				if (bytesRead === 0) break;
				const slice = buf.subarray(0, bytesRead);
				fileHash.update(slice);
				const chunkHash = sha256(slice);
				if (!knownChunks.has(chunkHash)) {
					knownChunks.set(chunkHash, bytesRead);
					if (!dryRun) {
						writeFileSync(join(chunksDir, `${chunkHash}.bin`), slice);
					}
				}
				chunks.push({ hash: chunkHash, offset, size: bytesRead });
				offset += bytesRead;
			}
		}
	} finally {
		closeSync(fd);
	}
	return {
		path: fileEntry.relPath,
		size: fileEntry.size,
		sha256: fileHash.digest('hex'),
		chunks,
	};
}

function verifyBundle(outDir) {
	const manifestPath = join(outDir, 'manifest.json');
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	const chunksDir = join(outDir, manifest.chunkDir || 'chunks');
	const checkedChunks = new Set();
	let maxChunkSeen = 0;

	for (const file of manifest.files) {
		let total = 0;
		const fileHasher = createHash('sha256');
		for (const ref of file.chunks) {
			if (ref.offset !== total) {
				throw new Error(`Offset mismatch in ${file.path}: expected ${total}, got ${ref.offset}`);
			}
			const chunkPath = join(chunksDir, `${ref.hash}.bin`);
			if (!existsSync(chunkPath)) {
				throw new Error(`Missing chunk ${ref.hash}.bin referenced by ${file.path}`);
			}
			const data = readFileSync(chunkPath);
			if (data.length !== ref.size) {
				throw new Error(`Chunk size mismatch for ${ref.hash}.bin: expected ${ref.size}, got ${data.length}`);
			}
			if (data.length >= CF_PAGES_MAX_FILE_BYTES) {
				throw new Error(`Chunk ${ref.hash}.bin exceeds Cloudflare Pages 25 MiB limit (${data.length} bytes)`);
			}
			if (!checkedChunks.has(ref.hash)) {
				const actual = sha256(data);
				if (actual !== ref.hash) {
					throw new Error(`Chunk SHA-256 mismatch for ${ref.hash}.bin: got ${actual}`);
				}
				checkedChunks.add(ref.hash);
			}
			if (data.length > maxChunkSeen) maxChunkSeen = data.length;
			fileHasher.update(data);
			total += data.length;
		}
		if (total !== file.size) {
			throw new Error(`File size mismatch for ${file.path}: expected ${file.size}, got ${total}`);
		}
		const fullHash = fileHasher.digest('hex');
		if (fullHash !== file.sha256) {
			throw new Error(`File SHA-256 mismatch for ${file.path}: expected ${file.sha256}, got ${fullHash}`);
		}
	}

	const totalOutputFiles = checkedChunks.size + 1;
	if (totalOutputFiles >= CF_PAGES_MAX_FILES) {
		throw new Error(`Bundle output file count ${totalOutputFiles} exceeds Cloudflare Pages ${CF_PAGES_MAX_FILES} limit`);
	}
	return {
		verifiedFiles: manifest.files.length,
		verifiedChunks: checkedChunks.size,
		maxChunkBytes: maxChunkSeen,
		totalOutputFiles,
	};
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (!existsSync(opts.source)) {
		throw new Error(`Source directory does not exist: ${opts.source}`);
	}
	const exePath = join(opts.source, 'RobloxStudioBeta.exe');
	if (!existsSync(exePath)) {
		throw new Error(`Missing required binary: ${exePath}`);
	}

	const sourceFiles = collectFiles(opts.source);
	const siblingPlaces = opts.placesDir || join(resolve(opts.source, '..'), 'Places');
	const placeFiles = existsSync(siblingPlaces) ? collectFiles(siblingPlaces, 'Places') : [];
	const bootCmd = join(resolve(opts.source, '..'), 'studio-boot.cmd');
	const extraFiles = existsSync(bootCmd)
		? [{ fullPath: bootCmd, relPath: basename(bootCmd), size: statSync(bootCmd).size }]
		: [];

	const allFiles = [...sourceFiles, ...placeFiles, ...extraFiles];
	const chunksDir = join(opts.out, 'chunks');
	if (!opts.dryRun) {
		mkdirSync(chunksDir, { recursive: true });
	}

	const knownChunks = new Map();
	const manifestFiles = [];
	const seenPaths = new Set();
	let totalBytes = 0;

	for (const entry of allFiles) {
		totalBytes += entry.size;
		seenPaths.add(entry.relPath);
		manifestFiles.push(chunkFile(entry, opts.chunkBytes, chunksDir, knownChunks, opts.dryRun));
	}

	let keptPlaces = 0;
	if (opts.keepPlaces) {
		const existingManifestPath = join(opts.out, 'manifest.json');
		if (existsSync(existingManifestPath)) {
			const existingManifest = JSON.parse(readFileSync(existingManifestPath, 'utf8'));
			const existingChunksDir = join(opts.out, existingManifest.chunkDir || 'chunks');
			for (const entry of existingManifest.files || []) {
				if (!entry || typeof entry.path !== 'string' || !entry.path.startsWith('Places/')) continue;
				if (seenPaths.has(entry.path)) continue;
				for (const ref of entry.chunks || []) {
					if (!knownChunks.has(ref.hash)) {
						const chunkPath = join(existingChunksDir, `${ref.hash}.bin`);
						if (!existsSync(chunkPath)) {
							throw new Error(
								`Missing chunk ${ref.hash}.bin required to preserve ${entry.path}`,
							);
						}
						knownChunks.set(ref.hash, ref.size);
					}
				}
				seenPaths.add(entry.path);
				manifestFiles.push(entry);
				totalBytes += entry.size;
				keptPlaces++;
			}
		}
	}

	let uniqueChunkBytes = 0;
	let maxChunkBytes = 0;
	for (const size of knownChunks.values()) {
		uniqueChunkBytes += size;
		if (size > maxChunkBytes) maxChunkBytes = size;
	}

	if (maxChunkBytes >= CF_PAGES_MAX_FILE_BYTES) {
		throw new Error(`Chunk size ${maxChunkBytes} exceeds Cloudflare Pages 25 MiB limit`);
	}
	const totalOutputFiles = knownChunks.size + 1;
	if (totalOutputFiles >= CF_PAGES_MAX_FILES) {
		throw new Error(`Output file count ${totalOutputFiles} exceeds Cloudflare Pages ${CF_PAGES_MAX_FILES} limit`);
	}

	const manifest = {
		version: 1,
		id: 'roblox-studio',
		entryExe: 'RobloxStudioBeta.exe',
		baseUrl: 'https://roblox.in.net',
		defaultArgs: ['-baseUrl', 'https://roblox.in.net'],
		chunkDir: 'chunks',
		chunkMaxBytes: opts.chunkBytes,
		cfPagesMaxFileBytes: CF_PAGES_MAX_FILE_BYTES,
		totalSourceFiles: manifestFiles.length,
		totalSourceBytes: totalBytes,
		uniqueChunks: knownChunks.size,
		uniqueChunkBytes,
		maxChunkBytes,
		hasAppSettings: manifestFiles.some((f) => f.path === 'AppSettings.xml'),
		hasCrossroadsPlace: manifestFiles.some((f) => f.path === 'Places/Crossroads.rbxl'),
		sourceRoot: relative(resolve(opts.source, '..'), opts.source) || '.',
		files: manifestFiles,
	};

	const manifestJson = JSON.stringify(manifest, null, '\t');
	if (Buffer.byteLength(manifestJson, 'utf8') >= CF_PAGES_MAX_FILE_BYTES) {
		throw new Error('manifest.json exceeds Cloudflare Pages 25 MiB limit');
	}

	if (!opts.dryRun) {
		writeFileSync(join(opts.out, 'manifest.json'), manifestJson, 'utf8');
	}

	console.log(
		JSON.stringify(
			{
				mode: opts.dryRun ? 'dry-run' : 'write',
				out: opts.out,
				sourceFiles: manifest.totalSourceFiles,
				totalSourceBytes: manifest.totalSourceBytes,
				uniqueChunks: manifest.uniqueChunks,
				uniqueChunkBytes: manifest.uniqueChunkBytes,
				maxChunkBytes: manifest.maxChunkBytes,
				dedupSavedBytes: manifest.totalSourceBytes - manifest.uniqueChunkBytes,
				manifestBytes: Buffer.byteLength(manifestJson, 'utf8'),
				hasAppSettings: manifest.hasAppSettings,
				hasCrossroadsPlace: manifest.hasCrossroadsPlace,
				keptPlaces,
			},
			null,
			2,
		),
	);

	if (opts.verify && !opts.dryRun) {
		const verified = verifyBundle(opts.out);
		console.log(JSON.stringify({ verify: 'ok', ...verified }, null, 2));
	}
}

main();
