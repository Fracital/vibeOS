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
const {CairoFtFont}=await load('cairoFont.js');
const fonts=new Map();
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
	if (!detail) continue;
	for (const l of detail.lines) for (const r of l.runs) {
		const face=faces.get(r.file);assert(face,r.file);
		const size=Math.abs(Number(r.description.split(' ').at(-1))-Number(f.description.split(' ').at(-1)))<.002?Number(f.description.split(' ').at(-1)):Number(r.description.split(' ').at(-1));
		const size26=Math.round(size*f.dpi/72*input.scale*64);
		const options={pixelSize:size*f.dpi/72*input.scale,antialias:f.antialias,hintStyle:f.hintStyle,hintMetrics:f.hintMetrics,subpixelOrder:f.subpixelOrder,syntheticOblique:r.description.includes('Oblique')};
        const fk=r.file+JSON.stringify(options);let font=fonts.get(fk);if(!font){font=new CairoFtFont(face,options);fonts.set(fk,font);}
		for (const g of r.glyphs) {
			if (!g[9]) continue;
			const mask=font.mask(g[0],g[7],g[8]);const advance=font.deviceAdvance(g[0]);
			const actual=[mask.format,Number(mask.componentAlpha),mask.width,mask.height,mask.stride,mask.originX,mask.originY,advance.x,advance.y];
			const wanted=g[9];
			const key=[f.hintStyle,f.antialias,f.subpixelOrder,f.hintMetrics,input.scale,f.dpi].join('/');
			const group=groups.get(key)??{pass:0,fail:0};
			const equal=JSON.stringify(actual)===JSON.stringify(wanted.slice(0,9))&&sha(mask.bytes)===wanted[9];
			if (!equal) {
				if (differences<10) console.log('MISMATCH',id,g[0],key,size26,actual,wanted.slice(0,9),sha(mask.bytes),wanted[9]);
				differences++;group.fail++;
			} else group.pass++;
			groups.set(key,group);
			count++;
		}
	}
}
console.log('Cairo sized-font mask and advance checks',count,'differences',differences);
assert.equal(count,44852);
for (const [key,g] of groups) if (g.fail) console.log(key,g);
assert.equal(differences,0);
