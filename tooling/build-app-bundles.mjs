#!/usr/bin/env node
// Builds the per-app launch bundles (.vab, src/nt/appBundles.ts) into public/app-bundles/
// from the launch traces in tooling/data/app-bundle-traces.json, which
// tooling/probe-app-launch-requests.mjs --trace records in a real browser.
//
// For each traced launch key the bundle holds:
//   - every catalog binary the launch resolved through ensureCatalogBinary (the bytes and
//     the catalog entry, resolved here by the same prefixManager code in Node), stored
//     brotli compressed, so the launch skips catalog.json.br and the cross-release
//     programs/<name>.vpack.br it would otherwise download whole;
//   - every other URL the launch fetched through the catalog client or fetchWithAppBundle
//     (snapshots, hives, portable app manifests and archives), as the URL serves it;
//   - the AOT wasm modules of each of those binaries (by sha256: every part its shard
//     catalogs/aot/shards/<xx>.json.br lists, else the single module public/catalogs/aot-index.json.br
//     names) as served, plus the part list as catalogs/aot/bundle-parts/<sha>.json, tagged for
//     the AOT loader's CacheStorage, so the page and session workers find them there without
//     a request. Shards and modules come from the edge, or from the local AOT build
//     (--aot-dir, default ~/.cache/vibeos-aot-full) for binaries the edge does not have yet.
// Bundles over 24 MiB are left out (Cloudflare Pages takes files up to 25 MiB); their launch
// uses the per-file paths. With --base, entries that two or more bundles of one Windows
// release share go to a base-<release> bundle that loads beside them.
//
// Downloads are cached under ~/.cache/vibeos-app-bundles/http, so a rebuild without new
// traces makes no network requests. Without network or traces it writes an empty index,
// and every launch falls back to the per-file paths.
//
// Usage: node tooling/build-app-bundles.mjs [--traces=tooling/data/app-bundle-traces.json]
//   [--out=public/app-bundles] [--keys=a,b] [--base] [--cache=~/.cache/vibeos-app-bundles]
//   [--aot-dir=~/.cache/vibeos-aot-full|none] [--force] [--dry-run] [--verify]

import { createHash } from 'node:crypto';
import {
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, brotliDecompressSync, constants as zc } from 'node:zlib';

const tStart = performance.now();
const scriptPath = fileURLToPath(import.meta.url);
const root = resolve(dirname(scriptPath), '..');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
	const hit = args.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};
const tracesPath = resolve(root, argValue('traces', 'tooling/data/app-bundle-traces.json'));
const outDir = resolve(root, argValue('out', 'public/app-bundles'));
const cacheDir = resolve(argValue('cache', join(homedir(), '.cache/vibeos-app-bundles')).replace(/^~/, homedir()));
const onlyKeys = argValue('keys', '') ? new Set(argValue('keys', '').split(',')) : null;
const useBase = args.includes('--base');
const force = args.includes('--force');
const dryRun = args.includes('--dry-run');
const verifyOnly = args.includes('--verify');
const aotDirArg = argValue('aot-dir', join(homedir(), '.cache/vibeos-aot-full')).replace(/^~/, homedir());
const aotDir = aotDirArg !== 'none' && existsSync(aotDirArg) ? aotDirArg : null;
const MAX_BUNDLE_BYTES = 24 * 1024 * 1024;
const CF_PAGES_MAX_FILE_BYTES = 25 * 1024 * 1024;
const CF_PAGES_MAX_FILES = 20000;
const AOT_BASE = 'https://pages.eli.gift/vibedos/catalogs/aot';
const AOT_CACHE = 'vibeos-aot-wasm-v1';
const ORIGIN = 'http://vibeos.invalid';

const CHUNKED_APP_BUNDLES = [
	{
		id: 'roblox-studio',
		sourceDir: resolve(
			(process.env.ROBLOX_STUDIO_BUNDLE_OUT || join(homedir(), '.cache', 'vibeos-roblox-studio', 'bundle')).replace(
				/^~/,
				homedir(),
			),
		),
	},
	{
		id: 'roblox-player',
		sourceDir: resolve(
			(process.env.ROBLOX_PLAYER_BUNDLE_OUT || join(homedir(), '.cache', 'vibeos-roblox-player', 'bundle')).replace(
				/^~/,
				homedir(),
			),
		),
	},
];

function linkOrCopyFile(srcPath, dstPath) {
	if (existsSync(dstPath)) {
		unlinkSync(dstPath);
	}
	try {
		linkSync(srcPath, dstPath);
	} catch (err) {
		if (err && (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'ENOTSUP' || err.code === 'EACCES')) {
			copyFileSync(srcPath, dstPath);
		} else {
			throw err;
		}
	}
}

function publishChunkedBundles(targetOutDir, opts = {}) {
	const isDryRun = Boolean(opts.dryRun);
	const results = [];
	let totalPublishedFiles = 0;

	for (const spec of CHUNKED_APP_BUNDLES) {
		const srcManifestPath = join(spec.sourceDir, 'manifest.json');
		if (!existsSync(srcManifestPath)) {
			console.warn(`chunked bundle ${spec.id}: not staged at ${spec.sourceDir}, skipping`);
			continue;
		}
		const manifestText = readFileSync(srcManifestPath, 'utf8');
		const manifestBytes = Buffer.byteLength(manifestText, 'utf8');
		if (manifestBytes >= CF_PAGES_MAX_FILE_BYTES) {
			throw new Error(`chunked bundle ${spec.id}: manifest.json exceeds 25 MiB (${manifestBytes} bytes)`);
		}
		const manifest = JSON.parse(manifestText);
		if (manifest.version !== 1 || !Array.isArray(manifest.files)) {
			throw new Error(`chunked bundle ${spec.id}: unsupported manifest schema in ${srcManifestPath}`);
		}
		const chunkDirName = (typeof manifest.chunkDir === 'string' && manifest.chunkDir.trim() ? manifest.chunkDir : 'chunks').replace(
			/^\/+|\/+$/g,
			'',
		);
		const srcChunksDir = join(spec.sourceDir, chunkDirName);

		const chunkSizes = new Map();
		for (const file of manifest.files) {
			for (const ref of file.chunks ?? []) {
				if (!chunkSizes.has(ref.hash)) {
					chunkSizes.set(ref.hash, ref.size);
				}
			}
		}

		const dstBundleDir = join(targetOutDir, spec.id);
		const dstChunksDir = join(dstBundleDir, chunkDirName);
		if (!isDryRun) {
			mkdirSync(dstChunksDir, { recursive: true });
		}

		let totalChunkBytes = 0;
		let maxChunkBytes = 0;
		let syncedChunks = 0;
		let skippedChunks = 0;
		const expectedFilenames = new Set();

		for (const [hash, expectedSize] of chunkSizes) {
			const filename = `${hash}.bin`;
			expectedFilenames.add(filename);
			const srcChunkPath = join(srcChunksDir, filename);
			if (!existsSync(srcChunkPath)) {
				throw new Error(`chunked bundle ${spec.id}: missing source chunk ${srcChunkPath}`);
			}
			const st = statSync(srcChunkPath);
			if (st.size !== expectedSize) {
				throw new Error(`chunked bundle ${spec.id}: source chunk ${filename} size ${st.size} != manifest ${expectedSize}`);
			}
			if (st.size >= CF_PAGES_MAX_FILE_BYTES) {
				throw new Error(`chunked bundle ${spec.id}: chunk ${filename} exceeds 25 MiB (${st.size} bytes)`);
			}
			totalChunkBytes += st.size;
			if (st.size > maxChunkBytes) maxChunkBytes = st.size;

			if (!isDryRun) {
				const dstChunkPath = join(dstChunksDir, filename);
				let upToDate = false;
				if (existsSync(dstChunkPath)) {
					const dstSt = statSync(dstChunkPath);
					if (dstSt.size === st.size && (dstSt.ino === st.ino || dstSt.mtimeMs >= st.mtimeMs)) {
						upToDate = true;
					}
				}
				if (upToDate) {
					skippedChunks++;
				} else {
					linkOrCopyFile(srcChunkPath, dstChunkPath);
					syncedChunks++;
				}
			}
		}

		if (!isDryRun) {
			for (const existing of readdirSync(dstChunksDir)) {
				if (!expectedFilenames.has(existing)) {
					unlinkSync(join(dstChunksDir, existing));
				}
			}
			const dstManifestPath = join(dstBundleDir, 'manifest.json');
			let manifestUpToDate = false;
			if (existsSync(dstManifestPath)) {
				const dstManifestBytes = statSync(dstManifestPath).size;
				if (dstManifestBytes === manifestBytes && readFileSync(dstManifestPath, 'utf8') === manifestText) {
					manifestUpToDate = true;
				}
			}
			if (!manifestUpToDate) {
				writeFileSync(dstManifestPath, manifestText, 'utf8');
			}
		}

		totalPublishedFiles += chunkSizes.size + 1;
		if (totalPublishedFiles >= CF_PAGES_MAX_FILES) {
			throw new Error(`chunked bundles output file count ${totalPublishedFiles} exceeds Cloudflare Pages ${CF_PAGES_MAX_FILES} limit`);
		}

		results.push({
			id: spec.id,
			sourceDir: spec.sourceDir,
			outDir: dstBundleDir,
			sourceFiles: manifest.files.length,
			uniqueChunks: chunkSizes.size,
			totalChunkBytes,
			maxChunkBytes,
			syncedChunks,
			skippedChunks,
		});
	}

	return results;
}

function verifyPublishedChunkedBundles(targetOutDir) {
	const reports = [];
	let totalOutputFiles = 0;

	for (const spec of CHUNKED_APP_BUNDLES) {
		const bundleDir = join(targetOutDir, spec.id);
		const manifestPath = join(bundleDir, 'manifest.json');
		if (!existsSync(manifestPath)) {
			throw new Error(`Published chunked bundle missing: ${manifestPath}`);
		}
		const manifestStat = statSync(manifestPath);
		if (manifestStat.size >= CF_PAGES_MAX_FILE_BYTES) {
			throw new Error(`${manifestPath} exceeds 25 MiB (${manifestStat.size} bytes)`);
		}
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
		if (manifest.version !== 1 || !Array.isArray(manifest.files)) {
			throw new Error(`Invalid manifest schema in ${manifestPath}`);
		}
		const chunkDirName = (typeof manifest.chunkDir === 'string' && manifest.chunkDir.trim() ? manifest.chunkDir : 'chunks').replace(
			/^\/+|\/+$/g,
			'',
		);
		const chunksDir = join(bundleDir, chunkDirName);
		const verifiedChunks = new Set();
		let maxChunkBytes = 0;

		for (const file of manifest.files) {
			let offset = 0;
			const fileHasher = createHash('sha256');
			for (const ref of file.chunks) {
				if (ref.offset !== offset) {
					throw new Error(`Offset mismatch in ${spec.id}/${file.path}: expected ${offset}, got ${ref.offset}`);
				}
				const chunkPath = join(chunksDir, `${ref.hash}.bin`);
				if (!existsSync(chunkPath)) {
					throw new Error(`Missing published chunk ${chunkPath} referenced by ${file.path}`);
				}
				const data = readFileSync(chunkPath);
				if (data.length !== ref.size) {
					throw new Error(`Chunk size mismatch for ${chunkPath}: expected ${ref.size}, got ${data.length}`);
				}
				if (data.length >= CF_PAGES_MAX_FILE_BYTES) {
					throw new Error(`Chunk ${chunkPath} exceeds Cloudflare Pages 25 MiB limit (${data.length} bytes)`);
				}
				if (!verifiedChunks.has(ref.hash)) {
					const actual = createHash('sha256').update(data).digest('hex');
					if (actual !== ref.hash) {
						throw new Error(`Chunk SHA-256 mismatch for ${chunkPath}: expected ${ref.hash}, got ${actual}`);
					}
					verifiedChunks.add(ref.hash);
				}
				if (data.length > maxChunkBytes) maxChunkBytes = data.length;
				fileHasher.update(data);
				offset += data.length;
			}
			if (offset !== file.size) {
				throw new Error(`File size mismatch for ${spec.id}/${file.path}: expected ${file.size}, got ${offset}`);
			}
			const fullHash = fileHasher.digest('hex');
			if (fullHash !== file.sha256) {
				throw new Error(`File SHA-256 mismatch for ${spec.id}/${file.path}: expected ${file.sha256}, got ${fullHash}`);
			}
		}

		totalOutputFiles += verifiedChunks.size + 1;
		reports.push({
			id: spec.id,
			outDir: bundleDir,
			verifiedFiles: manifest.files.length,
			verifiedChunks: verifiedChunks.size,
			maxChunkBytes,
		});
	}

	if (totalOutputFiles >= CF_PAGES_MAX_FILES) {
		throw new Error(`Published chunked bundle file count ${totalOutputFiles} exceeds Cloudflare Pages ${CF_PAGES_MAX_FILES} limit`);
	}
	return { totalOutputFiles, bundles: reports };
}

if (verifyOnly) {
	const summary = verifyPublishedChunkedBundles(outDir);
	console.log(JSON.stringify({ mode: 'verify', outDir, ...summary }, null, 2));
	process.exit(0);
}

if (dryRun) {
	const planned = publishChunkedBundles(outDir, { dryRun: true });
	console.log(JSON.stringify({ mode: 'dry-run', outDir, chunkedBundles: planned }, null, 2));
	process.exit(0);
}

function computeInputHash() {
	const h = createHash('sha256');
	h.update(JSON.stringify({ useBase, onlyKeys: onlyKeys ? [...onlyKeys].sort() : null, aotDir: aotDir ?? 'none' }));
	const inputFiles = [
		scriptPath,
		tracesPath,
		join(root, 'public/catalogs/aot-index.json.br'),
		join(root, 'public/catalogs/apps-index.json.br'),
		join(root, 'src/nt/prefixManager.ts'),
		join(root, 'src/nt/windowsCatalog.ts'),
		join(root, 'src/nt/appPackageManager.ts'),
	];
	for (const p of inputFiles) {
		h.update('\0' + p + '\0');
		if (existsSync(p)) h.update(readFileSync(p));
		else h.update('MISSING');
	}
	return h.digest('hex');
}

const inputHash = computeInputHash();

if (!force) {
	const indexPath = join(outDir, 'index.json');
	if (existsSync(indexPath)) {
		try {
			const existing = JSON.parse(readFileSync(indexPath, 'utf8'));
			if (existing?.inputHash === inputHash && existing.bundles && typeof existing.bundles === 'object') {
				const entries = Object.values(existing.bundles);
				let allPresent = true;
				let existingBytes = 0;
				for (const entry of entries) {
					if (!entry || typeof entry.url !== 'string' || typeof entry.bytes !== 'number') {
						allPresent = false;
						break;
					}
					const vabPath = join(outDir, basename(entry.url));
					if (!existsSync(vabPath) || statSync(vabPath).size !== entry.bytes) {
						allPresent = false;
						break;
					}
					existingBytes += entry.bytes;
				}
				if (allPresent) {
					const chunked = publishChunkedBundles(outDir, { dryRun: false });
					const chunkedSummary = chunked
						.map((c) => `${c.id}: ${c.uniqueChunks} chunks (${(c.totalChunkBytes / 1048576).toFixed(1)} MiB, ${c.syncedChunks} synced)`)
						.join(', ');
					console.log(
						`app bundles: up to date (${entries.length} bundles, ${(existingBytes / 1048576).toFixed(1)} MiB in ${outDir}, ` +
							`${(performance.now() - tStart).toFixed(0)} ms; pass --force to rebuild)` +
							(chunkedSummary ? `; chunked: ${chunkedSummary}` : ''),
					);
					process.exit(0);
				}
			}
		} catch {
			// invalid or unreadable index: fall through and rebuild
		}
	}
}

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) return next(specifier + '.ts', context);
		return next(specifier, context);
	},
});

// --- disk-cached fetch, also serving same-origin paths from public/ ------------------------

mkdirSync(join(cacheDir, 'http'), { recursive: true });
const realFetch = globalThis.fetch.bind(globalThis);
let networkFetches = 0;
globalThis.fetch = async (input, init) => {
	const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
	if (url.startsWith('/') || url.startsWith(ORIGIN)) {
		const path = decodeURIComponent(new URL(url, ORIGIN).pathname);
		const local = join(root, 'public', path);
		return existsSync(local) ? new Response(readFileSync(local)) : new Response(null, { status: 404 });
	}
	if (!/^https?:/.test(url)) return realFetch(input, init);
	const key = createHash('sha256').update(url).digest('hex');
	const bodyPath = join(cacheDir, 'http', key);
	if (existsSync(bodyPath)) return new Response(readFileSync(bodyPath));
	// a miss is remembered for an hour: catalogs and AOT shards get uploaded between builds
	if (existsSync(`${bodyPath}.404`) && Date.now() - statSync(`${bodyPath}.404`).mtimeMs < 3600_000) return new Response(null, { status: 404 });
	networkFetches++;
	const res = await realFetch(url);
	if (res.status === 404) {
		writeFileSync(`${bodyPath}.404`, '');
		return new Response(null, { status: 404 });
	}
	if (!res.ok) return res;
	const bytes = new Uint8Array(await res.arrayBuffer());
	writeFileSync(bodyPath, bytes);
	return new Response(bytes);
};

function createMemoryFs() {
	const files = new Map();
	const dirs = new Set(['/']);
	const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
	const addParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		for (let i = 1; i < parts.length; i++) dirs.add('/' + parts.slice(0, i).join('/'));
	};
	return {
		async readFile(p) {
			if (!files.has(p)) throw enoent(p);
			return new TextDecoder().decode(files.get(p));
		},
		async writeFile(p, d) {
			addParents(p);
			files.set(p, new TextEncoder().encode(d));
		},
		async readFileBytes(p) {
			if (!files.has(p)) throw enoent(p);
			return files.get(p);
		},
		async writeFileBytes(p, d) {
			addParents(p);
			files.set(p, new Uint8Array(d));
		},
		async mkdir(p) {
			addParents(p + '/x');
		},
		async readdir() {
			return [];
		},
		async stat(p) {
			if (dirs.has(p)) return { size: 0, isDirectory: true, isFile: false, mtimeMs: 0 };
			if (files.has(p)) return { size: files.get(p).byteLength, isDirectory: false, isFile: true, mtimeMs: 0 };
			throw enoent(p);
		},
		async exists(p) {
			return files.has(p) || dirs.has(p);
		},
		async unlink(p) {
			files.delete(p);
		},
	};
}

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');
const brotli = (bytes) =>
	new Uint8Array(
		brotliCompressSync(bytes, {
			params: { [zc.BROTLI_PARAM_QUALITY]: 9, [zc.BROTLI_PARAM_LGWIN]: 24, [zc.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength },
		}),
	);

// --- inputs ---------------------------------------------------------------------------------

const traces = existsSync(tracesPath) ? JSON.parse(readFileSync(tracesPath, 'utf8')) : { launches: {} };
const aotIndexPath = join(root, 'public/catalogs/aot-index.json.br');
const aotIndex = existsSync(aotIndexPath) ? JSON.parse(brotliDecompressSync(readFileSync(aotIndexPath)).toString('utf8')) : { modules: {} };
const { ensureCatalogBinary } = await import(join(root, 'src/nt/prefixManager.ts'));
const { resolveCatalogAppForOs } = await import(join(root, 'src/nt/windowsCatalog.ts'));
const { selectPortableAppVersion } = await import(join(root, 'src/nt/appPackageManager.ts'));

async function fetchBody(url) {
	const res = await fetch(url);
	if (!res.ok) return null;
	return new Uint8Array(await res.arrayBuffer());
}

// The catalogs list every file of a release but serve bytes only for packaged ones; the page
// reads the rest from the release's VM disk image (prefixManager readVmPresetFile), which Node
// cannot mount. The portable app archives hold many of them (PINBALL.DAT, table.bmp), found by
// the sha256 the catalog entry gives.
const portableIndex = JSON.parse(brotliDecompressSync(readFileSync(join(root, 'public/catalogs/apps-index.json.br'))).toString('utf8'));
const portableArchives = new Map();
// A file the catalog does not list at all (the page found it on the VM image by name) is
// matched by file name in a portable app version of the same release.
async function binFromPortableApps(req) {
	let resolved = null;
	try {
		resolved = await resolveCatalogAppForOs(req.osId, req.name, req.preferArch ? { preferArch: req.preferArch } : {});
	} catch {
		// not listed: match by name below
	}
	const sha = resolved?.entry?.sha256 || null;
	const osId = resolved?.sourceOsId ?? req.osId;
	const base = req.name.replace(/^.*[/\\]/, '').toLowerCase();
	for (const app of Object.values(portableIndex.apps)) {
		if (!app.osIds?.includes(osId)) continue;
		const manifestBody = await fetchBody(app.manifestUrl ?? `${portableIndex.baseUrl}/${app.appId}.manifest.json.br`);
		if (!manifestBody) continue;
		const manifest = JSON.parse(brotliDecompressSync(manifestBody).toString('utf8'));
		let file = null;
		for (const v of manifest.versions ?? []) {
			if (sha) {
				file = (v.files ?? []).find((f) => f.sha256 === sha);
			} else if (v.osId === osId) {
				const f = (v.files ?? []).find((x) => x.relPath.replace(/^.*[/\\]/, '').toLowerCase() === base);
				if (f) {
					const rel = (f.targetPath ?? `${v.installDir}/${f.relPath}`).replace(/\\/g, '/').replace(/^\/+/, '');
					file = f;
					resolved = { sourceOsId: osId, entry: { name: req.name.replace(/^.*[/\\]/, ''), path: rel, arch: 'data', sha256: f.sha256 } };
				}
			}
			if (file) break;
		}
		if (!file) continue;
		let archive = portableArchives.get(app.appId);
		if (!archive) {
			const body = await fetchBody(manifest.vappUrl ?? app.vappUrl);
			if (!body) continue;
			archive = new Uint8Array(brotliDecompressSync(body));
			portableArchives.clear();
			portableArchives.set(app.appId, archive);
		}
		const bytes = archive.slice(file.vappOffset, file.vappOffset + file.size);
		if (sha256Hex(bytes) !== file.sha256) continue;
		if (bytes[0] === 0x4d && bytes[1] === 0x5a && resolved.entry.arch === 'data') resolved.entry.arch = 'x86';
		return { bytes, resolved };
	}
	return null;
}

const aotAbs = (url) => (url.startsWith('http') ? url : `${AOT_BASE}/${url}`);

// an AOT file by its edge URL (the AotWasmLoader CacheStorage key), from the edge or the local build
async function aotBody(url) {
	const body = await fetchBody(url);
	if (body) return body;
	if (!aotDir) return null;
	const local = join(aotDir, url.slice(AOT_BASE.length + 1));
	return existsSync(local) ? new Uint8Array(readFileSync(local)) : null;
}

// the shard and module URLs (with bodies) the loader resolves for one binary
const shardCache = new Map();
async function aotFilesFor(sha) {
	const shardUrl = `${AOT_BASE}/shards/${sha.slice(0, 2)}.json.br`;
	if (!shardCache.has(shardUrl)) {
		const body = await aotBody(shardUrl);
		let parsed = null;
		try {
			parsed = body ? JSON.parse(brotliDecompressSync(body).toString('utf8')) : null;
		} catch {
			parsed = null;
		}
		shardCache.set(shardUrl, { body, parsed });
	}
	const shard = shardCache.get(shardUrl);
	const entry = aotIndex.modules?.[sha];
	const parts =
		shard.parsed?.modules?.[sha]?.parts ?? (entry ? [{ part: 0, url: entry.url, rvaStart: 0, rvaEnd: 0xffffffff, blocks: entry.blockCount }] : null);
	if (!parts?.length) return [];
	// the part list the loader reads from CacheStorage before any manifest, shard or index
	// lookup (bundle-parts/<sha>.json), in the page and in a program's session worker alike
	const list = { parts: parts.map(({ part, url, rvaStart, rvaEnd, blocks }) => ({ part, url, rvaStart, rvaEnd, blocks })) };
	const files = [{ url: `${AOT_BASE}/bundle-parts/${sha}.json`, body: new TextEncoder().encode(JSON.stringify(list)) }];
	for (const part of parts) {
		const url = aotAbs(part.url);
		const body = await aotBody(url);
		if (!body) return [];
		files.push({ url, body });
	}
	return files;
}

// A portable app launch reads <app>.manifest.json.br and the whole multi-release
// <app>.vapp.br (mspaint: 13 releases, 5.3 MB) for one version. The bundle holds that version
// alone: a manifest listing only it and an archive of only its files, under the same URLs
// with #v=<key version> (openPortableVapp asks for those, with bypassCache, so the cut-down
// manifest never replaces the full one in the session's manifest cache).
function reducePortableArchive(key, entries) {
	const keyVersion = key.slice(key.indexOf('@') + 1);
	const find = (re) => [...entries.values()].find((e) => e.meta.kind === 'url' && !e.meta.cache && re.test(e.meta.url));
	const manifestEntry = find(/\.manifest\.json\.br$/);
	const vappEntry = find(/\.vapp\.br$/);
	if (!manifestEntry || !vappEntry) return;
	const manifest = JSON.parse(brotliDecompressSync(manifestEntry.stored).toString('utf8'));
	const archive = new Uint8Array(brotliDecompressSync(vappEntry.stored));
	const ver = selectPortableAppVersion(manifest, keyVersion, keyVersion);
	const chunks = [];
	const offsets = new Map();
	let size = 0;
	const files = ver.files.map((f) => {
		if (!offsets.has(f.sha256)) {
			offsets.set(f.sha256, size);
			chunks.push(archive.subarray(f.vappOffset, f.vappOffset + f.size));
			size += f.size;
		}
		return { ...f, vappOffset: offsets.get(f.sha256) };
	});
	const reduced = new Uint8Array(size);
	let at = 0;
	for (const c of chunks) {
		reduced.set(c, at);
		at += c.byteLength;
	}
	const storedArchive = brotli(reduced);
	const oneVersion = { ...manifest, versions: [{ ...ver, files }], vappRawBytes: size, vappBrBytes: storedArchive.byteLength, uniqueFileCount: offsets.size };
	entries.delete(manifestEntry.id);
	entries.delete(vappEntry.id);
	const mUrl = `${manifestEntry.meta.url}#v=${keyVersion}`;
	const vUrl = `${vappEntry.meta.url}#v=${keyVersion}`;
	entries.set(`url:${mUrl}`, { id: `url:${mUrl}`, stored: brotli(new TextEncoder().encode(JSON.stringify(oneVersion))), meta: { kind: 'url', url: mUrl } });
	entries.set(`url:${vUrl}`, { id: `url:${vUrl}`, stored: storedArchive, meta: { kind: 'url', url: vUrl } });
}

// Each entry: { id, meta, stored } where id dedupes across bundles (for --base).
async function collectEntries(key, launch) {
	const entries = new Map();
	const peShas = new Set();
	for (const req of launch.bins ?? []) {
		const id = `bin:${req.osId}:${req.name.toLowerCase()}:${req.preferArch ?? ''}`;
		if (entries.has(id)) continue;
		let bin = null;
		try {
			bin = await ensureCatalogBinary(req.osId, req.name, createMemoryFs(), req.preferArch ? { preferArch: req.preferArch } : {});
		} catch (err) {
			bin = { error: String(err?.message ?? err).slice(0, 120) };
		}
		if (!bin?.bytes) {
			const fromArchive = await binFromPortableApps(req);
			if (!fromArchive) {
				console.warn(`  ${key}: ${req.osId}/${req.name}: ${bin?.error ?? 'not in the catalog'}`);
				continue;
			}
			bin = fromArchive;
		}
		if (bin.bytes.byteLength < 64) continue;
		if (req.preferArch && /^(x86|x64|arm64)$/.test(bin.resolved.entry.arch) && bin.resolved.entry.arch !== req.preferArch) continue;
		const sha = bin.resolved.entry.sha256 || sha256Hex(bin.bytes);
		if (bin.bytes[0] === 0x4d && bin.bytes[1] === 0x5a) peShas.add(sha);
		entries.set(id, {
			id,
			stored: brotli(bin.bytes),
			meta: {
				kind: 'bin',
				osId: req.osId,
				name: req.name.replace(/^.*[/\\]/, ''),
				arch: bin.resolved.entry.arch,
				path: bin.resolved.entry.path,
				sha256: sha,
				sourceOsId: bin.resolved.sourceOsId,
				rawSize: bin.bytes.byteLength,
				encoding: 'br',
			},
		});
	}
	// the catalog files a binary lookup reads (release catalog.json, the cross-release program
	// pack) are what the bin entries replace; a launch that needs them for anything else
	// fetches them past the bundle, and the --trace-add pass lists them in extraUrls
	const binLookupUrl = (u) => /\/catalogs\/(programs\/[^/]+\.vpack|[a-z0-9]+\/catalog\.json|index\.json)(\.br)?$/.test(new URL(u, ORIGIN).pathname);
	const urls = [...(launch.urls ?? []).filter((u) => !(launch.bins?.length && binLookupUrl(u))), ...(launch.extraUrls ?? [])];
	for (const url of urls) {
		const abs = new URL(url, ORIGIN).href.replace(ORIGIN, '');
		const id = `url:${abs}`;
		if (entries.has(id)) continue;
		const body = await fetchBody(abs.startsWith('/') ? ORIGIN + abs : abs);
		if (!body) {
			console.warn(`  ${key}: no body for ${abs}`);
			continue;
		}
		const isBr = /\.br$/i.test(new URL(abs, ORIGIN).pathname);
		const packed = isBr ? null : brotli(body);
		const useBr = packed && packed.byteLength < body.byteLength * 0.95;
		entries.set(id, { id, stored: useBr ? packed : body, meta: { kind: 'url', url: abs, ...(useBr ? { encoding: 'br' } : {}) } });
		// a companion DLL (catalogs/companions/<name>.dll.br) gets its AOT module too
		if (/\.(dll|exe)\.br$/i.test(abs)) {
			try {
				const pe = brotliDecompressSync(body);
				if (pe[0] === 0x4d && pe[1] === 0x5a) peShas.add(sha256Hex(pe));
			} catch {
				// not brotli
			}
		}
		// a portable app archive: its PE files get their AOT modules too, and ensure its
		// companion .vapp.br archive is fetched if the trace omitted it
		if (/\.manifest\.json\.br$/.test(abs)) {
			try {
				const manifest = JSON.parse(brotliDecompressSync(body).toString('utf8'));
				const versionHint = key.split('@')[1] ?? '';
				const versions = manifest.versions ?? [];
				const ver = versions.find((v) => v.versionId === versionHint) ?? versions.filter((v) => v.osId === versionHint).at(-1) ?? versions.at(-1);
				for (const f of ver?.files ?? []) if ((f.role === 'exe' || f.role === 'dll') && f.sha256) peShas.add(f.sha256);
				if (key.startsWith('vapp-') && manifest.vappUrl) {
					const vappAbs = new URL(manifest.vappUrl, ORIGIN).href.replace(ORIGIN, '');
					const vappId = `url:${vappAbs}`;
					if (!entries.has(vappId) && !urls.includes(manifest.vappUrl)) {
						const vappBody = await fetchBody(vappAbs.startsWith('/') ? ORIGIN + vappAbs : vappAbs);
						if (vappBody) {
							entries.set(vappId, { id: vappId, stored: vappBody, meta: { kind: 'url', url: vappAbs } });
						}
					}
				}
			} catch {
				// not a manifest after all
			}
		}
	}
	// a program pack the launch reads (programs/desk-cpl.vpack.br for the desktop's Display
	// applet): the PE files a bundled release catalog places in it get their AOT modules too
	const packUrls = new Set(urls.filter((u) => /\.vpack\.br$/.test(u)));
	for (const u of urls.filter((x) => /\/catalog\.json\.br$/.test(x))) {
		try {
			const catalog = JSON.parse(brotliDecompressSync(await fetchBody(u)).toString('utf8'));
			for (const e of catalog.entries ?? []) {
				if (packUrls.has(e.packUrl) && e.sha256 && /^(x86|x64)$/.test(e.arch ?? '')) peShas.add(e.sha256);
			}
		} catch {
			// not a release catalog
		}
	}
	if (key.startsWith('vapp-')) reducePortableArchive(key, entries);
	for (const sha of peShas) {
		for (const { url, body } of await aotFilesFor(sha)) {
			const id = `aot:${url}`;
			if (!entries.has(id)) entries.set(id, { id, stored: body, meta: { kind: 'url', url, cache: AOT_CACHE } });
		}
	}
	return [...entries.values()];
}

function writeBundle(key, entries) {
	let offset = 0;
	const headerEntries = entries.map((e) => {
		const meta = { ...e.meta, offset, size: e.stored.byteLength };
		offset += e.stored.byteLength;
		return meta;
	});
	const header = new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, key, entries: headerEntries }));
	const out = new Uint8Array(8 + header.byteLength + offset);
	out.set([0x56, 0x41, 0x42, 0x31], 0);
	new DataView(out.buffer).setUint32(4, header.byteLength, true);
	out.set(header, 8);
	let at = 8 + header.byteLength;
	for (const e of entries) {
		out.set(e.stored, at);
		at += e.stored.byteLength;
	}
	const sha = sha256Hex(out);
	const name = `${key.toLowerCase().replace(/[^a-z0-9._-]+/g, '.')}.${sha.slice(0, 12)}.vab`;
	writeFileSync(join(outDir, name), out);
	return { url: `/app-bundles/${name}`, bytes: out.byteLength, sha256: sha, entries: entries.length };
}

// --- build ----------------------------------------------------------------------------------

const t0 = performance.now();
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const collected = new Map();
for (const [key, launch] of Object.entries(traces.launches ?? {})) {
	if (onlyKeys && !onlyKeys.has(key)) continue;
	try {
		collected.set(key, await collectEntries(key, launch));
	} catch (err) {
		console.warn(`${key}: skipped, ${String(err?.message ?? err).slice(0, 160)}`);
	}
}

// --base: an entry that two or more bundles of one release carry moves to base-<release>
const releaseOf = (key) => key.split('@')[1]?.replace(/^.*?-(?=win)/, '') ?? key.replace(/-hle-desktop$/, '');
const bases = new Map();
if (useBase) {
	const counts = new Map();
	for (const [key, entries] of collected) {
		for (const e of entries) {
			const k = `${releaseOf(key)}|${e.id}`;
			counts.set(k, (counts.get(k) ?? 0) + 1);
		}
	}
	for (const [key, entries] of collected) {
		const rel = releaseOf(key);
		const keep = [];
		for (const e of entries) {
			if ((counts.get(`${rel}|${e.id}`) ?? 0) >= 2) {
				const base = bases.get(rel) ?? new Map();
				base.set(e.id, e);
				bases.set(rel, base);
			} else keep.push(e);
		}
		collected.set(key, keep);
	}
}

const index = { schemaVersion: 1, generatedAt: new Date().toISOString(), inputHash, bundles: {} };
let totalBytes = 0;
for (const [rel, base] of bases) {
	const info = writeBundle(`base-${rel}`, [...base.values()]);
	index.bundles[`base-${rel}`] = info;
	totalBytes += info.bytes;
}
for (const [key, entries] of collected) {
	if (entries.length === 0) continue;
	const size = entries.reduce((s, e) => s + e.stored.byteLength, 0);
	if (size > MAX_BUNDLE_BYTES) {
		console.warn(`${key}: ${(size / 1048576).toFixed(1)} MiB is over the 24 MiB bundle limit, left out`);
		continue;
	}
	const info = writeBundle(key, entries);
	if (useBase && bases.has(releaseOf(key))) info.base = `base-${releaseOf(key)}`;
	index.bundles[key] = info;
	totalBytes += info.bytes;
	console.log(`${key.padEnd(28)} ${String(info.entries).padStart(3)} entries ${(info.bytes / 1024).toFixed(0).padStart(7)} KiB`);
}
writeFileSync(join(outDir, 'index.json'), JSON.stringify(index));
const chunked = publishChunkedBundles(outDir, { dryRun: false });
const chunkedSummary = chunked
	.map((c) => `${c.id}: ${c.uniqueChunks} chunks (${(c.totalChunkBytes / 1048576).toFixed(1)} MiB)`)
	.join(', ');
const files = readdirSync(outDir).length;
console.log(
	`app bundles: ${Object.keys(index.bundles).length} bundles, ${files} entries, ${(totalBytes / 1048576).toFixed(1)} MiB in ${outDir}, ` +
		`${networkFetches} network fetches, ${((performance.now() - t0) / 1000).toFixed(1)} s` +
		(chunkedSummary ? `; chunked: ${chunkedSummary}` : ''),
);
