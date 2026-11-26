// Stage-0 glyph IDs, UTF-8 clusters and Pango geometry on saved runs.
// Item boundaries here are oracle inputs, not a claim of itemization.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [compiled,root]=process.argv.slice(2);
const load=name=>import(pathToFileURL(resolve(compiled,name)).href);
const {SfntFace}=await load('freetype/ttload.js');
const {OpenTypeShaper}=await load('harfbuzz/otShape.js');
const e=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const details=JSON.parse(readFileSync(new URL('./expected.details.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json'));
const sha=x=>createHash('sha256').update(x).digest('hex');assert.equal(sha(manifest),e.provenance.rootfsManifestSha256);
const fd=openSync(resolve(root,'rootfs.data'),'r'),faces=new Map();
try{for(const [path,,start,end] of JSON.parse(manifest).files.filter(r=>r[0].endsWith('.ttf'))){
 const b=Buffer.alloc(end-start);assert.equal(readSync(fd,b,0,b.length,start),b.length);assert.equal(sha(b),e.provenance.fontTree.find(r=>r.path===path).sha256);faces.set(path,new OpenTypeShaper(new SfntFace(b)));
}}finally{closeSync(fd);}
let runs=0,glyphs=0,skipped=0,fail=0;
for(const {id,details:d} of details){
 const {input}=e.records[id];if(!d)continue;
 const f=input.font,text=Buffer.from(input.value);
 for(const line of d.lines)for(const r of line.runs){
  if(input.layout.markup||r.glyphs.some(g=>!g[9])||r.flags&7){skipped++;continue;}
  const s=text.subarray(r.start,r.start+r.length).toString('utf8');
  if(/[\n\t\r]/.test(s)){skipped++;continue;}
  const script=/\p{Script=Arabic}/u.test(s)?'Arab':/\p{Script=Hebrew}/u.test(s)?'Hebr':/\p{Script=Greek}/u.test(s)?'Grek':'Latn';
  const size=Number(f.description.split(' ').at(-1));
  const font=faces.get(r.file);assert(font);
  const actual=font.shape(s,{scale:Math.trunc(size*f.dpi/72*1024),script,language:f.language,rtl:!!(r.level&1)}).map(g=>[g.id,g.cluster+r.start,(g.xAdvance+512)&-1024,g.xOffset,-g.yOffset||0]);
  const expected=r.glyphs.map(g=>g.slice(0,5));
  if(JSON.stringify(actual)!==JSON.stringify(expected)){if(fail++<18)console.log('MISMATCH',id,input.group,s,r.flags,r.description,actual,expected);}
  runs++;glyphs+=expected.length;
 }
}
console.log({runs,glyphs,skipped,fail});assert.equal(runs,4736);assert.equal(glyphs,41348);assert.equal(skipped,1108);assert.equal(fail,0);
