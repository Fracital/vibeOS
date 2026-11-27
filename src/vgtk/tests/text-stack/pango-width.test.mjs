import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [compiled,root]=process.argv.slice(2),load=n=>import(pathToFileURL(resolve(compiled,n)).href);
const {FcFontSet}=await load('fontconfig/fontSet.js'),{PangoFontMap}=await load('pango/font.js');
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json')),sha=x=>createHash('sha256').update(x).digest('hex');assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const fonts=[],configs=[],fd=openSync(resolve(root,'rootfs.data'),'r');
try{for(const [file,,start,end] of JSON.parse(manifest).files){if(!file.endsWith('.ttf')&&!(file.startsWith('/etc/fonts/')&&file.endsWith('.conf')))continue;const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),expected.provenance.fontTree.find(r=>r.path===file).sha256);if(file.endsWith('.ttf'))fonts.push({file,bytes});else configs.push({file,xml:bytes.toString('utf8')});}}finally{closeSync(fd);}
const {PangoLayout}=await load('pango/layout.js');
const fm=new PangoFontMap(new FcFontSet(fonts,configs));let count=0,charBad=0,digitBad=0,zeroDigit=0;const stats={};
for(const r of expected.records){
 const l=new PangoLayout(fm,r.input.font),m=l.fontMetrics(),want=r.fontMetrics;
 const a=m.approximateCharWidth!==want[0],b=m.approximateDigitWidth!==want[1];
 if(a||b){const k=[r.input.group,r.input.font.language,r.input.font.dpi,r.input.font.hintMetrics].join('/');stats[k]??=[0,0];stats[k][0]+=Number(a);stats[k][1]+=Number(b);if((a&&charBad<20)||(b&&digitBad<20))console.log('DIFF',r.input.id,r.input.font.description,r.input.font.language,r.input.font.dpi,r.input.font.hintMetrics,Object.values(m),want);}
 charBad+=Number(a);digitBad+=Number(b);count++;zeroDigit+=Number(m.approximateDigitWidth===0);
 assert.deepEqual(Object.values(l.contextMetrics()),r.contextMetrics,'context metrics ' + r.input.id);
 if(r.raw){const v=l.measureUnits(r.input.value,r.input.layout);const rect=r=>[r.x,r.y,r.width,r.height];assert.deepEqual([...rect(v.ink),...rect(v.logical),v.baseline,v.missingGlyphs],r.raw,'layout after metrics ' + r.input.id); }
 else assert.throws(()=>l.measureUnits(r.input.value,r.input.layout));
}
console.log({count,charBad,digitBad,zeroDigit,stats});assert.equal(count,4398);assert.equal(zeroDigit,124);assert.equal(charBad,0);assert.equal(digitBad,0);
