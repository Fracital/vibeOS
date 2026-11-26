// Stage-0 persisted Cairo cache masks, restricted to explicit no-hint
// regular DejaVu Sans, all antialias modes including packed A1.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [compiled, root] = process.argv.slice(2);
const load = name => import(pathToFileURL(resolve(compiled,name)).href);
const {SfntFace} = await load('ttload.js');
const {ttLoadGlyph,ttNominalScale} = await load('ttgload.js');
const {cairoSmoothMask} = await load('cairoMask.js');
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const details=JSON.parse(readFileSync(new URL('./expected.details.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json'));
const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const files=JSON.parse(manifest).files;
const path='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const [,,start,end]=files.find(row=>row[0]===path);
const fd=openSync(resolve(root,'rootfs.data'),'r');
const bytes=Buffer.alloc(end-start);
try {assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);} finally {closeSync(fd);}
assert.equal(sha(bytes),expected.provenance.fontTree.find(row=>row.path===path).sha256);
const face=new SfntFace(bytes);
let count=0, differences=0;
const groups=new Map();
for (const {id,details:detail} of details) {
	const {input}=expected.records[id];
	const f=input.font;
	if (!detail || f.hintStyle!==1) continue;
	for (const l of detail.lines) for (const r of l.runs) {
		assert.equal(r.file,path);
		const size=Number(f.description.split(' ').at(-1));
		const size26=Math.round(size*f.dpi/72*input.scale*64);
		for (const g of r.glyphs) {
			if (!g[9]) continue;
			const mask=cairoSmoothMask(ttLoadGlyph(face,g[0],ttNominalScale(face,size26)),f.antialias,f.subpixelOrder,g[7],g[8],Math.round(size26/64)<24);
			const actual=[mask.format,Number(mask.componentAlpha),mask.width,mask.height,mask.stride,mask.originX,mask.originY];
			const wanted=g[9];
			const key=[f.antialias,f.subpixelOrder,f.hintMetrics,input.scale,f.dpi].join('/');
			const group=groups.get(key)??{pass:0,fail:0};
			const equal=JSON.stringify(actual)===JSON.stringify(wanted.slice(0,7))&&sha(mask.bytes)===wanted[9];
			if (!equal) {
				if (differences<10) console.log('MISMATCH',id,g[0],key,size26,actual,wanted.slice(0,7),sha(mask.bytes),wanted[9]);
				differences++;group.fail++;
			} else group.pass++;
			groups.set(key,group);
			count++;
		}
	}
}
console.log('Cairo unhinted mask checks',count,'differences',differences);
for (const [key,g] of groups) if (g.fail) console.log(key,g);
assert.equal(differences,0);
