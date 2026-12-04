// Unit test for the real Electron ASAR reader against Vencord/Vesktop v1.7.2 app.asar.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAsar } from './asar.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const asarPath = path.resolve(here, '../../public/electron-apps/vesktop/app.asar');

const raw = fs.readFileSync(asarPath);
const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
const archive = parseAsar(bytes);

// 1. package.json verification
assert.equal(archive.exists('package.json'), true, 'package.json must exist');
const pkg = JSON.parse(archive.readText('package.json'));
assert.equal(pkg.name, 'vesktop', `expected name='vesktop', got '${pkg.name}'`);
assert.equal(pkg.version, '1.7.2', `expected version='1.7.2', got '${pkg.version}'`);
assert.equal(pkg.main, 'dist/js/main.js', `expected main='dist/js/main.js', got '${pkg.main}'`);

// 2. dist/js/main.js verification (> 300KB)
assert.equal(archive.exists('dist/js/main.js'), true, 'dist/js/main.js must exist');
const mainStat = archive.stat('dist/js/main.js');
assert.equal(mainStat.isFile(), true, 'dist/js/main.js must be a file');
assert.ok(mainStat.size > 300_000, `expected dist/js/main.js size > 300KB, got ${mainStat.size}`);
const mainBytes = archive.readFile('dist/js/main.js');
assert.equal(mainBytes.byteLength, mainStat.size, 'readFile byteLength must match stat.size');

// 3. dist/js/preload.js verification
assert.equal(archive.exists('dist/js/preload.js'), true, 'dist/js/preload.js must exist');
assert.ok(archive.readText('dist/js/preload.js').length > 0, 'dist/js/preload.js must be non-empty');

// 4. static/tray.png PNG header verification
assert.equal(archive.exists('static/tray.png'), true, 'static/tray.png must exist');
const png = archive.readFile('static/tray.png');
const pngMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
for (let i = 0; i < pngMagic.length; i++) {
	assert.equal(png[i], pngMagic[i], `PNG magic byte ${i} mismatch`);
}

// 5. readdir / listFiles / missing path checks
const distJsEntries = archive.readdir('dist/js');
assert.ok(distJsEntries.includes('main.js'), 'readdir(dist/js) must include main.js');
assert.ok(distJsEntries.includes('preload.js'), 'readdir(dist/js) must include preload.js');
const allFiles = archive.listFiles();
assert.ok(allFiles.length >= 40, `expected >= 40 files in ASAR, got ${allFiles.length}`);
assert.equal(archive.exists('does/not/exist.txt'), false, 'missing file must return false');
assert.throws(() => archive.readFile('does/not/exist.txt'), /ENOENT/);

console.log(
	`PASS: parsed vesktop@${pkg.version} app.asar (${allFiles.length} files, main.js=${mainStat.size} bytes, tray.png=${png.byteLength} bytes)`
);
