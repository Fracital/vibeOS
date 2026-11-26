// Direct differential test against the guest FreeType archive. No system fonts.
// Usage: node freetype-load.test.mjs ORACLE.mjs COMPILED_DIR ROOTFS_DIR
import assert from 'node:assert/strict';
import {readFileSync, openSync, readSync, closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

const [oracle, compiled, root] = process.argv.slice(2);
const load = path => import(pathToFileURL(resolve(compiled, path)).href);
const {SfntFace} = await load('ttload.js');
const {TrueTypeCmap} = await load('ttcmap.js');
const {ttLoadGlyph, ttNominalScale} = await load('ttgload.js');
const {TrueTypeKern} = await load('ttkern.js');
const {ftMonoRender} = await load('ftraster.js');
const {ftSmoothRender} = await load('ftsmooth.js');
const {ftMulFix, ftDivFix} = await load('ftcalc.js');
const expected = JSON.parse(readFileSync(new URL('./expected.json', import.meta.url)));
const details = JSON.parse(readFileSync(new URL('./expected.details.json', import.meta.url)));
const manifest = readFileSync(resolve(root, 'rootfs.json'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(manifest), expected.provenance.rootfsManifestSha256);
const files = JSON.parse(manifest).files;
const glyphs = new Map();
for (const {details: detail} of details) {
	if (!detail) continue;
	for (const line of detail.lines) for (const run of line.runs) {
		const ids = glyphs.get(run.file) ?? new Set();
		for (const g of run.glyphs) if (g[9]) ids.add(g[0]);
		glyphs.set(run.file, ids);
	}
}
const codes = new Set([0, 0xffff, 0x10ffff, 0x1f642]);
for (const {input} of expected.records) for (const c of input.value) codes.add(c.codePointAt(0));
const m = await (await import(pathToFileURL(resolve(oracle)).href)).default();
const call = (name, ...args) => m.ccall('ft_test_' + name, 'number', args.map(() => 'number'), args);
const fd = openSync(resolve(root, 'rootfs.data'), 'r');
let out = 0;
let outlines = 0, mappings = 0, arithmetic = 0, scaled = 0, kerning = 0, masks = 0;
try {
	assert.equal(call('init'), 0);
	assert.equal(call('interpreter'), 40, 'guest TrueType interpreter version');
	out = m._malloc(65536 * 4);
	assert(out);
	for (const [path, ids] of glyphs) {
		const [, , start, end] = files.find(row => row[0] === path);
		const bytes = Buffer.alloc(end - start);
		assert.equal(readSync(fd, bytes, 0, bytes.length, start), bytes.length);
		assert.equal(sha(bytes), expected.provenance.fontTree.find(row => row.path === path).sha256);
		const sfnt = new SfntFace(bytes);
		const cmap = new TrueTypeCmap(sfnt);
		const kern = new TrueTypeKern(sfnt);
		const addr = m._malloc(bytes.length);
		assert(addr);
		m.HEAPU8.set(bytes, addr);
		const face = call('open', addr, bytes.length);
		assert(face, path);
		try {
			assert.equal(call('face', face, out), 1);
			assert.deepEqual([sfnt.numGlyphs, sfnt.unitsPerEm, sfnt.locaFormat, sfnt.ascender,
				sfnt.descender, sfnt.lineGap, sfnt.hMetrics, sfnt.typoAscender, sfnt.typoDescender,
				sfnt.typoLineGap], Array.from(m.HEAP32.subarray(out / 4, out / 4 + 10)), path + ' face metrics');
			for (const cp of codes) {
				assert.equal(cmap.charIndex(cp), call('char', face, cp), path + ' U+' + cp.toString(16));
				mappings++;
			}
			for (const id of ids) {
				for (const size26 of [0, 512, 853, 1024, 1707, 2048, 4096, 8192]) {
				const n = call('outline', face, id, size26, out, 65536);
				assert(n > 0, path + ' native outline ' + id);
				const native = Array.from(m.HEAP32.subarray(out / 4, out / 4 + n));
				const g = ttLoadGlyph(sfnt, id, size26 ? ttNominalScale(sfnt, size26) : 65536);
				const minX = g.points.length ? Math.min(...g.points.map(p => p.x)) : 0;
				const actual = [g.advance, Number(g.overlap), g.points.length, g.contours.length, minX,
					...g.points.flatMap(p => [p.x,p.y,p.tag]), ...g.contours];
				assert.deepEqual(actual, native, path + ' glyph ' + id + ' size26 ' + size26);
				if (size26) scaled++; else outlines++;
				}
				for (const size26 of [512,853,1707,4096]) {
					const outline = ttLoadGlyph(sfnt, id, ttNominalScale(sfnt, size26));
					for (const [dx,dy] of [[0,0],[16,-32],[48,-16]]) for (const [mode, render] of [[0,'gray'],[3,'lcd'],[4,'lcd-v'],[2,'mono']]) {
						assert.equal(call('bitmap', face, id, size26, dx, dy, mode, out), 0, 'native mask');
						const native = Array.from(m.HEAP32.subarray(out / 4, out / 4 + 7));
						const actual = render === 'mono' ? ftMonoRender(outline, Math.round(size26/64)<24, dx, dy) : ftSmoothRender(outline, render, dx, dy);
						const label = path + ' glyph ' + id + ' size26 ' + size26 + ' ' + render + ' shift ' + dx + ',' + dy;
						assert.deepEqual([actual.width,actual.rows,actual.pitch,actual.left,actual.top,actual.pixelMode], native.slice(0,6), label + ' bitmap metadata');
						assert.deepEqual(actual.bytes, m.HEAPU8.slice(native[6],native[6]+native[1]*native[2]), label + ' bitmap bytes');
						masks++;
					}
				}
				for (const right of ids) {
					assert.equal(kern.getKerning(id, right), call('kern', face, id, right), path + ' kern ' + id + ',' + right);
					kerning++;
				}
			}
			console.log(path + ': ' + ids.size + ' exact outlines; ' + codes.size + ' exact cmap lookups');
		} finally {
			call('close', face);
			m._free(addr);
		}
	}
	const values = [-0x80000000,-65537,-65536,-32768,-33,-1,0,1,31,32,63,64,32768,65536,65537,0x7fffffff];
	for (const a of values) for (const b of values) {
		assert.equal(ftMulFix(a,b),call('mulfix',a,b),'FT_MulFix ' + a + ',' + b);
		assert.equal(ftDivFix(a,b),call('divfix',a,b),'FT_DivFix ' + a + ',' + b);
		arithmetic += 2;
	}
	console.log(outlines + ' exact outlines, ' + scaled + ' scaled outlines, ' + kerning + ' kerning pairs, ' + mappings + ' cmap mappings, ' + arithmetic + ' arithmetic comparisons, ' + masks + ' masks; interpreter v40');
} finally {
	if (out) m._free(out);
	closeSync(fd);
	m.PThread.terminateAllThreads();
}
