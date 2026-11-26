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
const fm=new PangoFontMap(new FcFontSet(fonts,configs));let ctxBad=0,inkBad=0,count=0,widthBad=0;const failures={};
for(const r of expected.records){
 if(!r.raw)continue;const f=fm.load(r.input.font);
 const ctx=Object.values(f.context);
 if(JSON.stringify(ctx)!==JSON.stringify(r.contextMetrics)){if(ctxBad++<10)console.log('context',r.input.id,r.input.font,ctx,r.contextMetrics);}
 const d=detail[r.input.id].details;
 if(d.lines.length!==1||d.lines[0].runs.length!==1||r.input.layout.markup||r.input.layout.width!==-1)continue;
 const line=d.lines[0],run=line.runs[0];if(run.file!==f.match.font.file||run.glyphs.some(g=>!g[9]))continue;
 const rects=[];let x=0;
 for(const g of run.glyphs){const ink=f.ink(g[0]);if(ink.width&&ink.height)rects.push([x+g[3]+ink.x,g[4]+ink.y+line.baseline,ink.width,ink.height]);x+=g[2];}
 const left=Math.min(...rects.map(a=>a[0])),top=Math.min(...rects.map(a=>a[1]));
 const ink=rects.length?[left,top,Math.max(...rects.map(a=>a[0]+a[2]))-left,Math.max(...rects.map(a=>a[1]+a[3]))-top]:[0,line.baseline,0,0];
 if(JSON.stringify(ink)!==JSON.stringify(line.ink)){if(inkBad++<20)console.log('ink',r.input.id,r.input.font,r.input.value,ink,line.ink);let key=[r.input.font.hintMetrics,r.input.font.hintStyle,r.input.font.antialias].join(',');failures[key]=(failures[key]??0)+1;}
 count++;
}
console.log({count,ctxBad,inkBad,failures});assert.equal(ctxBad,0);assert.equal(inkBad,0);
