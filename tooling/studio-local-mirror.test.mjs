import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';

import {
	startStudioLocalMirror,
	verifyViewportProofPng,
} from './studio-local-mirror.mjs';

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) {
		c ^= buf[i];
		for (let k = 0; k < 8; k++) {
			c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
	}
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const typeBuf = Buffer.from(type, 'ascii');
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeRgbaPng(width, height, pixelFn) {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0; // compression
	ihdr[11] = 0; // filter
	ihdr[12] = 0; // interlace

	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0; // None filter
		for (let x = 0; x < width; x++) {
			const [r, g, b, a] = pixelFn(x, y);
			const off = y * (stride + 1) + 1 + x * 4;
			raw[off] = r;
			raw[off + 1] = g;
			raw[off + 2] = b;
			raw[off + 3] = a;
		}
	}
	const idat = zlib.deflateSync(raw);
	return Buffer.concat([
		sig,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', idat),
		pngChunk('IEND', Buffer.alloc(0)),
	]);
}

function rawHttpGet(port, reqPath) {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				hostname: '127.0.0.1',
				port,
				path: reqPath,
				method: 'GET',
			},
			res => {
				const chunks = [];
				res.on('data', c => chunks.push(c));
				res.on('end', () => {
					resolve({
						status: res.statusCode,
						headers: res.headers,
						body: Buffer.concat(chunks),
					});
				});
			},
		);
		req.on('error', reject);
		req.end();
	});
}

test('studio-local-mirror serves staged files and rejects path traversal', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-mirror-test-'));
	const bundleDir = path.join(tmpDir, 'public', 'app-bundles', 'roblox-studio');
	const runtimeDir = path.join(tmpDir, 'dist', 'vibestudio-runtime');
	const wasmDir = path.join(tmpDir, 'public', 'vibedos-wasm');
	const stageDir = path.join(tmpDir, 'stage');
	const transDir = path.join(stageDir, 'content', 'translations');

	fs.mkdirSync(path.join(bundleDir, 'chunks'), { recursive: true });
	fs.mkdirSync(runtimeDir, { recursive: true });
	fs.mkdirSync(wasmDir, { recursive: true });
	fs.mkdirSync(transDir, { recursive: true });

	const manifestJson = JSON.stringify({ ok: true, fixture: 'local-mirror' });
	fs.writeFileSync(path.join(bundleDir, 'manifest.json'), manifestJson, 'utf8');
	fs.writeFileSync(path.join(runtimeDir, 'vibestudio-runtime.js'), 'export const x = 1;\n', 'utf8');
	fs.writeFileSync(path.join(wasmDir, 'test.wasm'), Buffer.from([0x00, 0x61, 0x73, 0x6d]));
	fs.writeFileSync(path.join(stageDir, 'RobloxStudioRibbon.xml'), '<Ribbon/>\n', 'utf8');
	fs.writeFileSync(path.join(transDir, 'CoreScriptLocalization.csv'), 'Key,en-us\n', 'utf8');
	fs.writeFileSync(path.join(tmpDir, 'secret.txt'), 'do-not-serve', 'utf8');

	const mirror = await startStudioLocalMirror({
		host: '127.0.0.1',
		port: 0,
		rootDir: tmpDir,
		stageDir,
	});

	try {
		const resManifest = await rawHttpGet(mirror.port, '/roblox-studio/manifest.json');
		assert.equal(resManifest.status, 200);
		assert.equal(resManifest.body.toString('utf8'), manifestJson);
		assert.match(String(resManifest.headers['content-type']), /application\/json/);

		const resRuntime = await rawHttpGet(mirror.port, '/vibestudio-runtime/vibestudio-runtime.js');
		assert.equal(resRuntime.status, 200);
		assert.match(String(resRuntime.headers['content-type']), /javascript/);

		const resWasm = await rawHttpGet(mirror.port, '/vibedos-wasm/test.wasm');
		assert.equal(resWasm.status, 200);
		assert.equal(resWasm.headers['content-type'], 'application/wasm');

		const resRibbon = await rawHttpGet(mirror.port, '/RobloxStudioRibbon.xml');
		assert.equal(resRibbon.status, 200);
		assert.equal(resRibbon.body.toString('utf8'), '<Ribbon/>\n');

		const resCsv = await rawHttpGet(mirror.port, '/content/translations/CoreScriptLocalization.csv');
		assert.equal(resCsv.status, 200);
		assert.equal(resCsv.body.toString('utf8'), 'Key,en-us\n');

		// Path traversal rejections (literal and percent-encoded).
		const resTrav1 = await rawHttpGet(mirror.port, '/roblox-studio/../../../secret.txt');
		assert.equal(resTrav1.status, 403);

		const resTrav2 = await rawHttpGet(mirror.port, '/content/%2e%2e/%2e%2e/secret.txt');
		assert.equal(resTrav2.status, 403);

		const resTrav3 = await rawHttpGet(mirror.port, '/vibedos-wasm/..%2f..%2fsecret.txt');
		assert.equal(resTrav3.status, 403);
	} finally {
		await mirror.close();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('studio-local-mirror cross-checks /translations/ hits against manifest.json case-insensitively', async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-mirror-trans-test-'));
	const bundleDir = path.join(tmpDir, 'public', 'app-bundles', 'roblox-studio');
	const stageDir = path.join(tmpDir, 'stage');
	const contentTransDir = path.join(stageDir, 'content', 'translations');
	const extraTransDir = path.join(stageDir, 'ExtraContent', 'translations');

	fs.mkdirSync(bundleDir, { recursive: true });
	fs.mkdirSync(contentTransDir, { recursive: true });
	fs.mkdirSync(extraTransDir, { recursive: true });

	fs.writeFileSync(
		path.join(bundleDir, 'manifest.json'),
		JSON.stringify({
			version: 1,
			files: [
				{ path: 'Content\\Translations\\corescriptlocalization.csv' },
				{ path: 'extracontent/translations/extraui.csv' },
			],
		}),
		'utf8',
	);
	fs.writeFileSync(path.join(contentTransDir, 'CoreScriptLocalization.csv'), 'Key,en-us\n', 'utf8');
	fs.writeFileSync(path.join(extraTransDir, 'ExtraUi.csv'), 'Key,en-us\nextra,1\n', 'utf8');
	fs.writeFileSync(path.join(contentTransDir, 'Unmanifested.csv'), 'Key,en-us\nmissing,1\n', 'utf8');

	const mirror = await startStudioLocalMirror({
		host: '127.0.0.1',
		port: 0,
		rootDir: tmpDir,
		stageDir,
	});

	try {
		// Manifested via mixed-case backslash entry -> 200.
		const resContentOk = await rawHttpGet(mirror.port, '/translations/CoreScriptLocalization.csv');
		assert.equal(resContentOk.status, 200);
		assert.equal(resContentOk.body.toString('utf8'), 'Key,en-us\n');

		// Manifested via ExtraContent lowercase forward-slash entry -> 200.
		const resExtraOk = await rawHttpGet(mirror.port, '/translations/ExtraUi.csv');
		assert.equal(resExtraOk.status, 200);
		assert.equal(resExtraOk.body.toString('utf8'), 'Key,en-us\nextra,1\n');

		// Disk file exists but missing from manifest.json -> 500 JSON error + counter increment.
		const resMissingManifest = await rawHttpGet(mirror.port, '/translations/Unmanifested.csv');
		assert.equal(resMissingManifest.status, 500);
		assert.match(String(resMissingManifest.headers['content-type']), /application\/json/);
		const errBody = JSON.parse(resMissingManifest.body.toString('utf8'));
		assert.equal(errBody.error, 'unmanifested_translation_file');
		assert.equal(errBody.manifestKey, 'content/translations/unmanifested.csv');
		assert.equal(mirror.stats.unmanifestedTranslationHits, 1);
		assert.deepEqual(mirror.stats.unmanifestedTranslationKeys, [
			'content/translations/unmanifested.csv',
		]);

		// Missing on disk -> 404 without incrementing unmanifested counter.
		const resNotFound = await rawHttpGet(mirror.port, '/translations/DoesNotExist.csv');
		assert.equal(resNotFound.status, 404);
		assert.equal(mirror.stats.unmanifestedTranslationHits, 1);
	} finally {
		await mirror.close();
	}

	// Non-enforcing mode still counts unmanifested hits while serving 200.
	const permissiveMirror = await startStudioLocalMirror({
		host: '127.0.0.1',
		port: 0,
		rootDir: tmpDir,
		stageDir,
		enforceTranslationManifest: false,
	});
	try {
		const resPermissive = await rawHttpGet(permissiveMirror.port, '/translations/Unmanifested.csv');
		assert.equal(resPermissive.status, 200);
		assert.equal(resPermissive.body.toString('utf8'), 'Key,en-us\nmissing,1\n');
		assert.equal(permissiveMirror.stats.unmanifestedTranslationHits, 1);
	} finally {
		await permissiveMirror.close();
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test('verifyViewportProofPng rejects identical SHA-256 and uniform center, accepts distinct non-uniform PNG', () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-proof-test-'));
	const startPng = path.join(tmpDir, 'start.png');
	const uniformPng = path.join(tmpDir, 'uniform.png');
	const distinctPng = path.join(tmpDir, 'distinct.png');

	try {
		fs.writeFileSync(
			startPng,
			makeRgbaPng(16, 16, (x, y) => [x * 16, y * 16, 128, 255]),
		);
		fs.writeFileSync(
			uniformPng,
			makeRgbaPng(16, 16, () => [0, 0, 0, 255]),
		);
		fs.writeFileSync(
			distinctPng,
			makeRgbaPng(16, 16, (x, y) => [32 + x * 8, 64 + y * 8, (x ^ y) * 12, 255]),
		);

		assert.throws(
			() => verifyViewportProofPng(startPng, startPng),
			/SHA-256/,
		);
		assert.throws(
			() => verifyViewportProofPng(uniformPng, startPng),
			/uniform/,
		);

		const result = verifyViewportProofPng(distinctPng, startPng);
		assert.equal(result.ok, true);
		assert.equal(result.width, 16);
		assert.equal(result.height, 16);
		assert.notEqual(result.sha256, result.startPageSha256);
		assert.ok(result.uniqueColorsCapped >= 2);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});
