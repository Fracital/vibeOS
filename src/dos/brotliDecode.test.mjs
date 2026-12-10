import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { brotliDecode, isVds1Snapshot } = await import('./brotliDecode.ts');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATES_DIR = path.resolve(__dirname, '../../public/vibedos-states');

function assertMatchesZlib(fileName) {
	const filePath = path.join(STATES_DIR, fileName);
	const compressed = fs.readFileSync(filePath);
	const expected = zlib.brotliDecompressSync(compressed);

	const t0 = performance.now();
	const actual = brotliDecode(new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength));
	const elapsedMs = performance.now() - t0;

	assert.equal(actual.byteLength, expected.byteLength, `${fileName}: decoded length mismatch`);
	assert.equal(isVds1Snapshot(actual), true, `${fileName}: missing VDS1 magic`);
	assert.equal(Buffer.compare(expected, actual), 0, `${fileName}: bit-for-bit mismatch against zlib`);
	assert.equal(actual.byteOffset, 0, `${fileName}: decoded Uint8Array must start at offset 0`);
	assert.equal(actual.buffer.byteLength, actual.byteLength, `${fileName}: decoded ArrayBuffer must be exact-sized`);

	const mb = actual.byteLength / (1024 * 1024);
	const mbps = mb / (elapsedMs / 1000);
	return { fileName, rawBytes: actual.byteLength, elapsedMs, mbps };
}

test('1. Representative .vds.br snapshots match zlib.brotliDecompressSync bit-for-bit', () => {
	const targets = ['win101.vds.br', 'msdos.vds.br', 'winnt4.vds.br', 'winxp.vds.br'];
	for (const fileName of targets) {
		const stats = assertMatchesZlib(fileName);
		console.log(
			`[brotliDecode] ${stats.fileName}: ${(stats.rawBytes / 1048576).toFixed(2)} MiB in ${stats.elapsedMs.toFixed(1)} ms (${stats.mbps.toFixed(1)} MiB/s)`
		);
	}
});

test('2. Every .vds.br snapshot in public/vibedos-states matches zlib bit-for-bit', () => {
	const files = fs
		.readdirSync(STATES_DIR)
		.filter((name) => name.endsWith('.vds.br'))
		.sort();
	assert.ok(files.length >= 14, `expected at least 14 .vds.br snapshots, found ${files.length}`);

	for (const fileName of files) {
		const stats = assertMatchesZlib(fileName);
		if (fileName === 'win2k.vds.br' || fileName === 'winxp.vds.br') {
			console.log(
				`[brotliDecode] ${stats.fileName}: ${(stats.rawBytes / 1048576).toFixed(2)} MiB in ${stats.elapsedMs.toFixed(1)} ms (${stats.mbps.toFixed(1)} MiB/s)`
			);
		}
	}
});

test('3. Handles non-zero byteOffset subarrays and rejects corrupt streams', () => {
	const payload = Buffer.from('VDS1' + 'hello vibeDOS snapshot '.repeat(200));
	const compressed = zlib.brotliCompressSync(payload);
	const padded = new Uint8Array(compressed.length + 19);
	padded.fill(0xaa);
	padded.set(compressed, 7);

	const slice = padded.subarray(7, 7 + compressed.length);
	const decoded = brotliDecode(slice);
	assert.equal(isVds1Snapshot(decoded), true);
	assert.equal(Buffer.compare(payload, decoded), 0);

	assert.throws(() => brotliDecode(new Uint8Array([0xff, 0xff, 0xff, 0xff])));
});
