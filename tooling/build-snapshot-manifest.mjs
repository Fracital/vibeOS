// Generate public/vibedos-states/manifest.json mapping each local snapshot
// (*.vds.br and *.aot.br) to the first 12 hex chars of its SHA-256 digest.
// Used by src/dom/vibebox/vibeDosBridge.ts to append ?h=<hash> and evict
// stale CacheStorage entries whenever a snapshot is rebuilt.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HASH_PREFIX_LEN = 12;
const SNAPSHOT_FILE_RE = /\.(?:vds|aot)\.br$/i;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const statesDir = join(repoRoot, 'public', 'vibedos-states');
const manifestPath = join(statesDir, 'manifest.json');

export function buildSnapshotManifest(dir = statesDir) {
	if (!existsSync(dir)) return {};
	const names = readdirSync(dir)
		.filter((name) => SNAPSHOT_FILE_RE.test(name))
		.filter((name) => {
			try {
				return statSync(join(dir, name)).isFile();
			} catch {
				return false;
			}
		})
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

	const manifest = {};
	for (const name of names) {
		const bytes = readFileSync(join(dir, name));
		const hash = createHash('sha256').update(bytes).digest('hex').slice(0, HASH_PREFIX_LEN);
		manifest[`/vibedos-states/${name}`] = hash;
	}
	return manifest;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const manifest = buildSnapshotManifest(statesDir);
	const json = JSON.stringify(manifest, null, '\t') + '\n';
	const existing = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : null;
	if (existing !== json) {
		writeFileSync(manifestPath, json, 'utf8');
	}
	const count = Object.keys(manifest).length;
	console.log(`build-snapshot-manifest: ${count} entries -> public/vibedos-states/manifest.json`);
}
