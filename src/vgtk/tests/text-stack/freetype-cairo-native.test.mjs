// Compare native and no-hint FreeType paths with saved Cairo masks.
// Default/slight non-mono requires autofit and is tested separately.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [compiled, root] = process.argv.slice(2);
const load = name => import(pathToFileURL(resolve(compiled,name)).href);
const {SfntFace} = await load('ttload.js');
const {ttLoadGlyph,ttNominalScale,ttLoadHintedGlyph} = await load('ttgload.js');
const {ftMulFix}=await load('ftcalc.js');
const {TTInterpreter}=await load('ttinterp.js');
const {cairoSmoothMask} = await load('cairoMask.js');
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const details=JSON.parse(readFileSync(new URL('./expected.details.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json'));
const sha = bytes=>createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const files=JSON.parse(manifest).files;
const faces=new Map();
const fd=openSync(resolve(root,'rootfs.data'),'r');
try {
 for(const [path,,start,end] of files.filter(r=>r[0].endsWith('.ttf'))){
  const bytes=Buffer.alloc(end-start);
  assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);
  assert.equal(sha(bytes),expected.provenance.fontTree.find(row=>row.path===path).sha256);
  faces.set(path,new SfntFace(bytes));
 }
} finally {closeSync(fd);}
let count=0, differences=0;
const groups=new Map();
for (const {id,details:detail} of details) {
	const {input}=expected.records[id];
	const f=input.font;
	if (!detail || (f.antialias!==1 && [0,2].includes(f.hintStyle))) continue;
	for (const l of detail.lines) for (const r of l.runs) {
		const face=faces.get(r.file);assert(face,r.file);
		const size=Math.abs(Number(r.description.split(' ').at(-1))-Number(f.description.split(' ').at(-1)))<.002?Number(f.description.split(' ').at(-1)):Number(r.description.split(' ').at(-1));
		const size26=Math.round(size*f.dpi/72*input.scale*64);
		const mode=f.antialias===1?2:f.hintStyle===4&&f.antialias===3?(f.subpixelOrder>=3?4:3):0;
		const vm=new TTInterpreter(face);vm.prepare(size26,mode);
		for (const g of r.glyphs) {
			if (!g[9]) continue;
			const o=f.hintStyle===1?ttLoadGlyph(face,g[0],ttNominalScale(face,size26)):ttLoadHintedGlyph(face,g[0],vm);if(r.description.includes('Oblique'))for(const p of o.points)p.x+=ftMulFix(p.y,13107);const drop=o.flags===undefined?1:o.flags&8?2:(o.flags&16?4:0)|(o.flags&32?0:1);
			const mask=cairoSmoothMask(o,f.antialias,f.subpixelOrder,g[7],g[8],o.flags===undefined?Math.round(size26/64)<24:!!(o.flags&256),drop);
			const actual=[mask.format,Number(mask.componentAlpha),mask.width,mask.height,mask.stride,mask.originX,mask.originY];
			const wanted=g[9];
			const key=[f.hintStyle,f.antialias,f.subpixelOrder,f.hintMetrics,input.scale,f.dpi].join('/');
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
console.log('Cairo native/no-hint mask checks',count,'differences',differences);
assert.equal(count,37652);
for (const [key,g] of groups) if (g.fail) console.log(key,g);
assert.equal(differences,0);
