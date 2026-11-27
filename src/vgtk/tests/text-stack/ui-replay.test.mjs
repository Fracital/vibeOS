import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [compiled,root,inputFile,oracleFile]=process.argv.slice(2),load=n=>import(pathToFileURL(resolve(compiled,n)).href);
const {FcFontSet}=await load('fontconfig/fontSet.js'),{PangoFontMap}=await load('pango/font.js'),{PangoLayout,pixelMetrics}=await load('pango/layout.js');
const frozen=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url))),bytes=readFileSync(inputFile),inputs=JSON.parse(bytes),oracle=JSON.parse(readFileSync(oracleFile));
const sha=x=>createHash('sha256').update(x).digest('hex'),manifest=readFileSync(resolve(root,'rootfs.json'));
assert.equal(sha(manifest),frozen.provenance.rootfsManifestSha256);assert.equal(sha(bytes),oracle.provenance.inputSha256);
const fonts=[],configs=[],fd=openSync(resolve(root,'rootfs.data'),'r');
try{for(const [file,,start,end] of JSON.parse(manifest).files){if(!file.endsWith('.ttf')&&!(file.startsWith('/etc/fonts/')&&file.endsWith('.conf')))continue;const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),frozen.provenance.fontTree.find(r=>r.path===file).sha256);if(file.endsWith('.ttf'))fonts.push({file,bytes});else configs.push({file,xml:bytes.toString('utf8')});}}finally{closeSync(fd);}
const map=new PangoFontMap(new FcFontSet(fonts,configs)),stats={},errors=[];
const rect=r=>[r.x,r.y,r.width,r.height],eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
assert.equal(inputs.rows.length,oracle.records.length);
for(const [i,input] of inputs.rows.entries()){
 const r=oracle.records[i];assert.equal(input.id,r.id);
 const l=new PangoLayout(map,input.font),m=l.fontMetrics(),c=l.contextMetrics(),row=stats[input.app]??={total:0,raw:0,pixel:0,width:0,context:0,reject:0};
 row.total++;
 if(eq(Object.values(m),r.fontMetrics))row.width++;else errors.push({id:i,kind:'font',actual:Object.values(m),expected:r.fontMetrics});
 if(eq(Object.values(c),r.contextMetrics))row.context++;else errors.push({id:i,kind:'context',actual:Object.values(c),expected:r.contextMetrics});
 try{
  const v=l.measureUnits(input.value,input.layout),a=[...rect(v.ink),...rect(v.logical),v.baseline,v.missingGlyphs];
  if(eq(a,r.raw))row.raw++;else errors.push({id:i,kind:'raw',actual:a,expected:r.raw});
  const pm=pixelMetrics(v),b=[...rect(pm.ink),...rect(pm.logical),pm.baseline,pm.missingGlyphs];
  if(eq(b,r.pixel))row.pixel++;else errors.push({id:i,kind:'pixel',actual:b,expected:r.pixel});
 }catch(e){if(r.raw===null){row.raw++;row.pixel++;row.reject++;}else errors.push({id:i,kind:'throw',actual:String(e),expected:r.raw});}
}
console.log(JSON.stringify(stats,null,2));
for(const e of errors.slice(0,60)){const r=inputs.rows[e.id];console.log(JSON.stringify({...e,app:r.app,value:r.value,font:r.font.description,layout:r.layout}));}
console.log('errors',errors.length);
if(process.env.UI_ERRORS) (await import('node:fs')).writeFileSync(process.env.UI_ERRORS,JSON.stringify(errors));
assert.equal(errors.length,0);
