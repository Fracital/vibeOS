import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [compiled,root]=process.argv.slice(2),load=n=>import(pathToFileURL(resolve(compiled,n)).href);
const {FcFontSet}=await load('fontconfig/fontSet.js'),{PangoFontMap,roundUnits}=await load('pango/font.js');
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const detail=JSON.parse(readFileSync(new URL('./expected.details.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json')),sha=x=>createHash('sha256').update(x).digest('hex');assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const fonts=[],configs=[],fd=openSync(resolve(root,'rootfs.data'),'r');
try{for(const [file,,start,end] of JSON.parse(manifest).files){if(!file.endsWith('.ttf')&&!(file.startsWith('/etc/fonts/')&&file.endsWith('.conf')))continue;const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),expected.provenance.fontTree.find(r=>r.path===file).sha256);if(file.endsWith('.ttf'))fonts.push({file,bytes});else configs.push({file,xml:bytes.toString('utf8')});}}finally{closeSync(fd);}
const {PangoLayout}=await load('pango/layout.js');
const fm=new PangoFontMap(new FcFontSet(fonts,configs));let count=0,bad=0,runBad=0;const failures={};
const rect=r=>[r.x,r.y,r.width,r.height];
for(const r of expected.records){
 const o=r.input.layout;
 if(!r.raw){assert.throws(()=>new PangoLayout(fm,r.input.font).measureUnits(r.input.value,o));continue;}
 const l=new PangoLayout(fm,r.input.font);const m=l.measureUnits(r.input.value,o);
 const actual=[...rect(m.ink),...rect(m.logical),m.baseline,m.missingGlyphs];
 if(JSON.stringify(actual)!==JSON.stringify(r.raw)){if(bad++<30)console.log('metric',r.input.id,r.input.value,r.input.font,actual,r.raw);let key=r.input.group;failures[key]=(failures[key]??0)+1;}
 const a=l.lines.map(line=>[line.start,line.length,line.baseline,rect(line.ink),rect(line.logical),line.runs.map(r=>[r.start,r.length,r.level,r.flags,r.font.match.font.file,r.glyphs.map(g=>[g.id,g.cluster,g.width,g.xOffset,g.yOffset])])]);
 const b=detail[r.input.id].details.lines.map(line=>[line.start,line.length,line.baseline,line.ink,line.logical,line.runs.map(r=>[r.start,r.length,r.level,r.flags,r.file,r.glyphs.map(g=>g.slice(0,5))])]);
 if(JSON.stringify(a)!==JSON.stringify(b)){if(runBad++<20)console.log('runs',r.input.id,r.input.value,JSON.stringify(a),JSON.stringify(b));}
 count++;
}
console.log({count,bad,runBad,failures});assert.equal(count,4396);assert.equal(bad,0);assert.equal(runBad,0);
