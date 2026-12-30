// Generate public/vibedos-states/manifest.json mapping each local snapshot
// (*.vds.br and *.aot.br) and checked-in remote snapshot URL to the first 12
// hex chars of its SHA-256 digest. Used by src/dom/vibebox/vibeDosBridge.ts to
// append ?h=<hash> and evict stale CacheStorage entries whenever a snapshot is rebuilt.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HASH_PREFIX_LEN = 12;
const SNAPSHOT_FILE_RE = /\.(?:vds|aot)\.br$/i;
const SHARD_MANIFEST_FILE_RE = /\.vds\.manifest\.json$/i;
const HASH_HEX_RE = /^[0-9a-f]{12,64}$/i;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const statesDir = join(repoRoot, 'public', 'vibedos-states');
const remoteHashesPath = join(repoRoot, 'tooling', 'data', 'remote-state-hashes.json');
const manifestPath = join(statesDir, 'manifest.json');

export function buildSnapshotManifest(dir = statesDir, remotePath = remoteHashesPath) {
	const entries = new Map();

	if (existsSync(dir)) {
		const dirEntries = readdirSync(dir);
		const names = dirEntries
			.filter((name) => SNAPSHOT_FILE_RE.test(name))
			.filter((name) => {
				try {
					return statSync(join(dir, name)).isFile();
				} catch {
					return false;
				}
			});
		for (const name of names) {
			const bytes = readFileSync(join(dir, name));
			const hash = createHash('sha256').update(bytes).digest('hex').slice(0, HASH_PREFIX_LEN);
			entries.set(`/vibedos-states/${name}`, hash);
		}

		// Preserve chunked *.vds.manifest.json entries using their full-file sha256 prefix
		// so both TS loadSnapshotManifest and Rust parse_manifest_hashes stay compatible.
		const shardManifestNames = dirEntries
			.filter((name) => SHARD_MANIFEST_FILE_RE.test(name))
			.filter((name) => {
				try {
					return statSync(join(dir, name)).isFile();
				} catch {
					return false;
				}
			});
		for (const name of shardManifestNames) {
			try {
				const raw = JSON.parse(readFileSync(join(dir, name), 'utf8'));
				if (
					raw &&
					typeof raw === 'object' &&
					!Array.isArray(raw) &&
					raw.version === 1 &&
					raw.kind === 'vds-brotli' &&
					typeof raw.sha256 === 'string' &&
					HASH_HEX_RE.test(raw.sha256.trim())
				) {
					entries.set(
						`/vibedos-states/${name}`,
						raw.sha256.trim().toLowerCase().slice(0, HASH_PREFIX_LEN),
					);
				}
			} catch {
				// Ignore unreadable or malformed shard manifests.
			}
		}
	}

	if (remotePath && existsSync(remotePath)) {
		const raw = JSON.parse(readFileSync(remotePath, 'utf8'));
		if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
			for (const [url, value] of Object.entries(raw)) {
				if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
				if (typeof value !== 'string' || !HASH_HEX_RE.test(value.trim())) continue;
				entries.set(url.trim(), value.trim().toLowerCase().slice(0, HASH_PREFIX_LEN));
			}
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
	const manifest = buildSnapshotManifest(statesDir, remoteHashesPath);
	const json = JSON.stringify(manifest, null, '\t') + '\n';
	const existing = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : null;
	if (existing !== json) {
		writeFileSync(manifestPath, json, 'utf8');
	}
	const count = Object.keys(manifest).length;
	console.log(`build-snapshot-manifest: ${count} entries -> public/vibedos-states/manifest.json`);
}
