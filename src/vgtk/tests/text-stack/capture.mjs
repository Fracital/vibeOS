// Node driver for the real guest WASM bridge, not host Pango or browser text.
// Usage: node capture.mjs MODULE.mjs ROOTFS_DIR OUTPUT.json [EXPECTED.json]
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, openSync, readSync, closeSync, writeFileSync, mkdirSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {corpus, targetFor} from './corpus.mjs';
import {capturePaths} from './paths.mjs';
import {captureDetails} from './details.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const [modulePath, rootfs, output, expectedPath] = process.argv.slice(2);
if (!modulePath || !rootfs || !output) throw Error('MODULE.mjs ROOTFS_DIR OUTPUT.json [EXPECTED.json]');
const manifest = readFileSync(resolve(rootfs, 'rootfs.json'));
const {files, dirs, links} = JSON.parse(manifest);
const root = ['/etc/fonts', '/usr/share/fontconfig', '/usr/share/fonts', '/usr/local/share/fonts'];
const wanted = path => root.some(base => path === base || path.startsWith(base + '/'));
const expected = expectedPath ? JSON.parse(readFileSync(expectedPath)) : null;
const create = (await import(pathToFileURL(resolve(modulePath)).href)).default;
const module = await create();
const provenance = {bridge: '98b5ebb3fcdfb5ed1d15ee812d7acbf1fb3a8229',
	rootfsManifestSha256: sha(manifest), wasmSha256: sha(readFileSync(modulePath.replace(/\.mjs$/, '.wasm'))),
	fontTree: []};
const records = [];
const detailRecords = [];
const withDetails = typeof module._vgtk_test_text_details === 'function';
const failures = [];
const n = 'number', s = 'string';
const call = (name, args, types = args.map(() => n)) => module.ccall(name, n, types, args);
const units = value => value === -1 ? -1 : Math.round(value * 1024);
let map = 0;
let out = 0;
try {
	Object.assign(module.ENV, {HOME: '/home/user', LANG: 'en_US.UTF-8', XDG_DATA_DIRS: '/usr/local/share:/usr/share',
		XDG_CACHE_HOME: '/tmp/vgtk-text-corpus-cache'});
	const fd = openSync(resolve(rootfs, 'rootfs.data'), 'r');
	try {
		for (const row of dirs) {
			const path = Array.isArray(row) ? row[0] : row;
			if (wanted(path)) module.FS.mkdirTree(path);
		}
		for (const [path, mode, start, end] of files) {
			if (!wanted(path)) continue;
			assert.equal(mode & 0o170000, 0o100000);
			const bytes = Buffer.alloc(end - start);
			assert.equal(readSync(fd, bytes, 0, bytes.length, start), bytes.length);
			module.FS.mkdirTree(dirname(path));
			module.FS.writeFile(path, bytes);
			provenance.fontTree.push({path, sha256: sha(bytes)});
		}
		for (const [path, target] of links) {
			if (!wanted(path)) continue;
			module.FS.mkdirTree(dirname(path));
			module.FS.symlink(target, path);
			provenance.fontTree.push({path, target});
		}
	} finally {
		closeSync(fd);
	}
	assert(provenance.fontTree.some(row => row.path === '/etc/fonts/fonts.conf'));
	assert(provenance.fontTree.some(row => /\.ttf$/.test(row.path)));
	map = call('vgtk_text_font_map', ['/etc/fonts/fonts.conf'], [s]);
	assert(map, 'guest Fontconfig font map');
	out = module._malloc(40);
	assert(out);
	if (expected) assert.deepEqual(provenance, expected.provenance, 'oracle provenance');
	for (const input of corpus()) {
		const f = input.font;
		const text = call('vgtk_text_new', [map, f.description, f.language, f.direction, f.dpi,
			f.antialias, f.hintStyle, f.hintMetrics, f.subpixelOrder], [n,s,s,n,n,n,n,n,n]);
		assert(text, 'layout ' + input.id);
		const read = count => Array.from(module.HEAP32.subarray(out / 4, out / 4 + count));
		const record = {input};
		let pixels;
		try {
			assert.equal(call('vgtk_text_font_metrics', [text, out]), 1);
			record.fontMetrics = read(2);
			assert.equal(call('vgtk_text_context_metrics', [text, out]), 1);
			record.contextMetrics = read(3);
			assert(record.contextMetrics[0] > 0, 'nonzero ascent');
			const l = input.layout;
			const args = [text, input.value, Number(l.markup), units(l.width), units(l.height),
				l.wrap, l.ellipsize, Number(l.singleParagraph), l.alignment, out];
			const types = [n,s,n,n,n,n,n,n,n,n];
			for (const [key, entry] of [['raw','vgtk_text_layout_units'], ['pixel','vgtk_text_layout']]) {
				const ok = call(entry, args, types);
				assert.equal(ok, input.value === '<span>' ? 0 : 1);
				record[key] = ok ? read(10) : null;
				if (!ok) continue;
				const target = targetFor(input);
				const address = module._malloc(target.pixels.length);
				assert(address);
				try {
					module.HEAPU8.set(target.pixels, address);
					assert.equal(call('vgtk_text_draw', [text, address, target.width, target.height,
						target.stride, target.scale, target.x, target.y, ...target.color]), 1);
					pixels = module.HEAPU8.slice(address, address + target.pixels.length);
					record[key + 'Sha256'] = sha(pixels);
					for (let y = 0; y < target.height; y++) {
						assert(pixels.subarray(y * target.stride + target.width * 4, (y + 1) * target.stride)
							.every(byte => byte === 0x5a), 'stride padding');
					}
				} finally {
					module._free(address);
				}
			}
			assert.equal(record.rawSha256, record.pixelSha256, 'raw vs pixel layout drawing ' + input.id);
			if (withDetails) detailRecords.push({id: input.id,
				details: record.raw ? captureDetails(module, text, targetFor(input)) : null});
			if (expected && JSON.stringify(record) !== JSON.stringify(expected.records[input.id])) {
				failures.push(input.id);
				if (pixels) {
					const path = resolve(dirname(output), 'failures', input.id + '.bgra');
					mkdirSync(dirname(path), {recursive: true});
					writeFileSync(path, pixels);
				}
			}
			records.push(record);
		} finally {
			call('vgtk_text_free', [text]);
		}
	}
	if (expected) assert.equal(records.length, expected.records.length);
	const paths = capturePaths(module);
	if (expected) assert.deepEqual(paths, expected.paths, 'Cairo path corpus');
	if (withDetails) {
		const detailPath = output.replace(/\.json$/, '.details.json');
		mkdirSync(dirname(resolve(detailPath)), {recursive: true});
		writeFileSync(detailPath, JSON.stringify(detailRecords) + '\n');
		if (expected) {
			const prior = JSON.parse(readFileSync(expectedPath.replace(/\.json$/, '.details.json')));
			assert.deepEqual(detailRecords, prior, 'native glyph/line details');
		}
	}
	mkdirSync(dirname(resolve(output)), {recursive: true});
	writeFileSync(output, JSON.stringify({provenance, records, paths}, null, 0) + '\n');
	console.log(records.length + ' text + ' + paths.length + ' path cases, ' + failures.length + ' replay differences; ' + output);
	assert.equal(failures.length, 0, 'mismatched case IDs: ' + failures.join(','));
} finally {
	if (out) module._free(out);
	if (map) call('vgtk_text_font_map_free', [map]);
	module.PThread.terminateAllThreads();
}
