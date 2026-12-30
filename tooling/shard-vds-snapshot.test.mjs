import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSnapshotManifest } from './build-snapshot-manifest.mjs';
import {
	MAX_CHUNK_BYTES,
	shardVdsSnapshot,
	verifyShardedSnapshot,
} from './shard-vds-snapshot.mjs';

const toolingDir = dirname(fileURLToPath(import.meta.url));
const shardScriptPath = resolve(toolingDir, 'shard-vds-snapshot.mjs');

const tempDirs = [];

function makeTempDir(prefix) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function sha256(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

function makePatternBuffer(length, seed = 1) {
	const buf = Buffer.allocUnsafe(length);
	let state = seed >>> 0;
	for (let i = 0; i < length; i += 1) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		buf[i] = (state >>> 24) & 0xff;
	}
	return buf;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('shard-vds-snapshot', () => {
	it('splits a snapshot into content-addressed chunks and reassembles identically', () => {
		const workDir = makeTempDir('vds-shard-basic-');
		const outDir = join(workDir, 'out');
		const inputPath = join(workDir, 'tiny7.vds.br');
		const chunkBytes = 1024;
		const payload = makePatternBuffer(chunkBytes * 3 + 317, 42);
		writeFileSync(inputPath, payload);

		const result = shardVdsSnapshot({
			inputPath,
			outDir,
			chunkBytes,
			verify: true,
		});

		assert.equal(result.chunksWritten, 4);
		assert.equal(result.chunksReused, 0);
		assert.equal(result.verified.ok, true);
		assert.equal(result.manifestPath, join(outDir, 'tiny7.vds.manifest.json'));

		const manifest = JSON.parse(readFileSync(result.manifestPath, 'utf8'));
		assert.equal(manifest.version, 1);
		assert.equal(manifest.kind, 'vds-brotli');
		assert.equal(manifest.id, 'tiny7');
		assert.equal(manifest.filename, 'tiny7.vds.br');
		assert.equal(manifest.codec, 'br');
		assert.equal(manifest.totalBytes, payload.byteLength);
		assert.equal(manifest.sha256, sha256(payload));
		assert.equal(manifest.chunkDir, 'chunks');
		assert.equal(manifest.chunkMaxBytes, chunkBytes);
		assert.equal(manifest.chunks.length, 4);

		const rebuilt = Buffer.allocUnsafe(manifest.totalBytes);
		let offset = 0;
		for (const chunk of manifest.chunks) {
			assert.equal(chunk.offset, offset);
			const chunkFile = join(outDir, manifest.chunkDir, `${chunk.hash}.bin`);
			assert.equal(existsSync(chunkFile), true);
			const chunkBuf = readFileSync(chunkFile);
			assert.equal(chunkBuf.byteLength, chunk.size);
			assert.equal(sha256(chunkBuf), chunk.hash);
			chunkBuf.copy(rebuilt, chunk.offset);
			offset += chunk.size;
		}
		assert.equal(offset, manifest.totalBytes);
		assert.equal(rebuilt.equals(payload), true);

		const chunkDirEntries = readdirSync(join(outDir, 'chunks'));
		assert.equal(
			chunkDirEntries.some((name) => name.includes('.tmp.')),
			false,
		);
		assert.equal(
			readdirSync(outDir).some((name) => name.includes('.tmp.')),
			false,
		);
	});

	it('deduplicates identical chunks across repeated runs and snapshots', () => {
		const workDir = makeTempDir('vds-shard-dedup-');
		const outDir = join(workDir, 'out');
		const chunkBytes = 512;
		const sharedBlock = makePatternBuffer(chunkBytes, 7);
		const uniqueA = makePatternBuffer(chunkBytes, 11);
		const uniqueB = makePatternBuffer(chunkBytes, 13);

		const inputA = join(workDir, 'win2k.vds.br');
		const inputB = join(workDir, 'win2k-smp.vds.br');
		writeFileSync(inputA, Buffer.concat([sharedBlock, uniqueA]));
		writeFileSync(inputB, Buffer.concat([sharedBlock, uniqueB]));

		const first = shardVdsSnapshot({ inputPath: inputA, outDir, chunkBytes });
		assert.equal(first.chunksWritten, 2);
		assert.equal(first.chunksReused, 0);

		const second = shardVdsSnapshot({ inputPath: inputA, outDir, chunkBytes });
		assert.equal(second.chunksWritten, 0);
		assert.equal(second.chunksReused, 2);

		const third = shardVdsSnapshot({ inputPath: inputB, outDir, chunkBytes, verify: true });
		assert.equal(third.chunksWritten, 1);
		assert.equal(third.chunksReused, 1);
		assert.equal(third.verified.ok, true);
	});

	it('detects corrupted and missing chunks during verify', () => {
		const workDir = makeTempDir('vds-shard-corrupt-');
		const outDir = join(workDir, 'out');
		const inputPath = join(workDir, 'tiny10.vds.br');
		writeFileSync(inputPath, makePatternBuffer(1500, 99));

		const result = shardVdsSnapshot({
			inputPath,
			outDir,
			chunkBytes: 1000,
			verify: true,
		});
		const chunkPath = join(outDir, 'chunks', `${result.manifest.chunks[0].hash}.bin`);
		const original = readFileSync(chunkPath);
		const flipped = Buffer.from(original);
		flipped[0] ^= 0xff;
		writeFileSync(chunkPath, flipped);

		assert.throws(() => verifyShardedSnapshot(result.manifestPath), /sha256 mismatch/i);

		rmSync(chunkPath);
		assert.throws(() => verifyShardedSnapshot(result.manifestPath), /Missing chunk/i);
	});

	it('handles empty files and exact chunk multiples and rejects oversized chunks', () => {
		const workDir = makeTempDir('vds-shard-edge-');
		const outDir = join(workDir, 'out');

		const emptyPath = join(workDir, 'empty.vds.br');
		writeFileSync(emptyPath, Buffer.alloc(0));
		const emptyRes = shardVdsSnapshot({ inputPath: emptyPath, outDir, chunkBytes: 256, verify: true });
		assert.equal(emptyRes.manifest.totalBytes, 0);
		assert.equal(emptyRes.manifest.chunks.length, 0);
		assert.equal(emptyRes.verified.ok, true);

		const exactPath = join(workDir, 'exact.vds.br');
		writeFileSync(exactPath, makePatternBuffer(512, 19));
		const exactRes = shardVdsSnapshot({ inputPath: exactPath, outDir, chunkBytes: 256, verify: true });
		assert.equal(exactRes.manifest.chunks.length, 2);
		assert.equal(exactRes.manifest.chunks[0].size, 256);
		assert.equal(exactRes.manifest.chunks[1].size, 256);

		assert.throws(
			() => shardVdsSnapshot({ inputPath: exactPath, outDir, chunkBytes: MAX_CHUNK_BYTES + 1 }),
			/chunkBytes/,
		);
	});

	it('runs end-to-end via CLI with --id, --out-dir, --chunk-bytes, --verify, and --help', () => {
		const workDir = makeTempDir('vds-shard-cli-');
		const outDir = join(workDir, 'states');
		const inputPath = join(workDir, 'raw-source.vds.br');
		const payload = makePatternBuffer(4096, 123);
		writeFileSync(inputPath, payload);

		const helpOut = execFileSync(process.execPath, [shardScriptPath, '--help'], {
			encoding: 'utf8',
		});
		assert.match(helpOut, /Usage: node tooling\/shard-vds-snapshot\.mjs/);

		const runOut = execFileSync(
			process.execPath,
			[
				shardScriptPath,
				inputPath,
				'--id',
				'tinyvista',
				'--out-dir',
				outDir,
				'--chunk-bytes',
				'1500',
				'--verify',
			],
			{ encoding: 'utf8' },
		);
		assert.match(runOut, /tinyvista .* 3 chunks, 3 written, 0 reused verified/);

		const manifestPath = join(outDir, 'tinyvista.vds.manifest.json');
		assert.equal(existsSync(manifestPath), true);
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
		assert.equal(manifest.id, 'tinyvista');
		assert.equal(manifest.sha256, sha256(payload));
	});
});

describe('buildSnapshotManifest chunked manifest preservation', () => {
	it('includes valid *.vds.manifest.json entries and ignores invalid ones', () => {
		const workDir = makeTempDir('vds-manifest-build-');
		const statesDir = join(workDir, 'states');
		const inputVds = join(workDir, 'tiny7.vds.br');
		const payload = makePatternBuffer(2048, 321);
		writeFileSync(inputVds, payload);

		shardVdsSnapshot({
			inputPath: inputVds,
			outDir: statesDir,
			chunkBytes: 1024,
			verify: true,
		});

		const singleBytes = makePatternBuffer(256, 55);
		writeFileSync(join(statesDir, 'msdos.vds.br'), singleBytes);

		// Invalid manifest should be skipped without failing manifest generation.
		writeFileSync(
			join(statesDir, 'broken.vds.manifest.json'),
			JSON.stringify({ version: 2, kind: 'other', sha256: 'not-a-hash' }),
		);

		const manifest = buildSnapshotManifest(statesDir, join(workDir, 'missing-remote.json'));
		assert.equal(manifest['/vibedos-states/msdos.vds.br'], sha256(singleBytes).slice(0, 12));
		assert.equal(manifest['/vibedos-states/tiny7.vds.manifest.json'], sha256(payload).slice(0, 12));
		assert.equal('/vibedos-states/broken.vds.manifest.json' in manifest, false);
	});
});
