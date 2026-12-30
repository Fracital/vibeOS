// Generate public/vibedos-wasm/manifest.json mapping each compiled *.wasm module
// and *.shards.json manifest to the first 12 hex chars of its SHA-256 digest.
// Used by src/nt/x86hle/wasmManifest.ts to append ?h=<hash> so deploys bust
// browser and CDN caches cleanly.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HASH_PREFIX_LEN = 12;
const MAX_WALK_DEPTH = 8;
const WASM_FILE_RE = /(\.wasm|\.shards\.json)$/i;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wasmDir = join(repoRoot, 'public', 'vibedos-wasm');
const manifestPath = join(wasmDir, 'manifest.json');

function walkWasmFiles(
	baseDir,
	currentDir = baseDir,
	relPrefix = '',
	visitedDirs = new Set(),
	depth = 0,
	maxDepth = MAX_WALK_DEPTH,
) {
	const results = [];
	if (depth > maxDepth) {
		return results;
	}
	let realCurrent;
	try {
		realCurrent = realpathSync(currentDir);
	} catch {
		return results;
	}
	if (visitedDirs.has(realCurrent)) {
		return results;
	}
	visitedDirs.add(realCurrent);

	for (const entry of readdirSync(currentDir)) {
		const fullPath = join(currentDir, entry);
		let st;
		try {
			st = lstatSync(fullPath);
		} catch {
			continue;
		}
		if (st.isSymbolicLink()) {
			continue;
		}
		const relPath = relPrefix ? `${relPrefix}/${entry}` : entry;
		if (st.isDirectory()) {
			results.push(...walkWasmFiles(baseDir, fullPath, relPath, visitedDirs, depth + 1, maxDepth));
		} else if (st.isFile() && WASM_FILE_RE.test(entry)) {
			results.push({ fullPath, relPath });
		}
	}
	return results;
}

export function buildWasmManifest(dir = wasmDir) {
	const entries = new Map();

	if (existsSync(dir)) {
		for (const { fullPath, relPath } of walkWasmFiles(dir)) {
			const bytes = readFileSync(fullPath);
			const hash = createHash('sha256').update(bytes).digest('hex').slice(0, HASH_PREFIX_LEN);
			entries.set(`/vibedos-wasm/${relPath}`, hash);
		}
	}

	const manifest = {};
	const sortedKeys = Array.from(entries.keys()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	for (const key of sortedKeys) {
		manifest[key] = entries.get(key);
	}
	return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const manifest = buildWasmManifest(wasmDir);
	const json = JSON.stringify(manifest, null, '\t') + '\n';
	const existing = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : null;
	if (existing !== json) {
		writeFileSync(manifestPath, json, 'utf8');
	}
	const count = Object.keys(manifest).length;
	console.log(`build-wasm-manifest: ${count} entries -> public/vibedos-wasm/manifest.json`);
}
