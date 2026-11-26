// Read-only audit of the pinned guest settings and all captured text scopes.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync,readdirSync} from 'node:fs';
import {resolve,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const root=resolve(process.argv[2]),here=fileURLToPath(new URL('.',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const expected=JSON.parse(readFileSync(join(here,'expected.json')));
const manifest=readFileSync(join(root,'rootfs.json'));
assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const entries=JSON.parse(manifest).files,fd=openSync(join(root,'rootfs.data'),'r');
const config={
 '/etc/fonts/conf.d/10-yes-antialias.conf':/<edit name="antialias"[^>]*>\s*<bool>true<\/bool>/,
 '/etc/fonts/conf.d/10-sub-pixel-none.conf':/<edit name="rgba"[^>]*>\s*<const>none<\/const>/,
 '/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml':/name="RGBA"[^>]*value="none"/,
};
try{
 for(const [path,pattern] of Object.entries(config)){
  const [, ,start,end]=entries.find(e=>e[0]===path)??[];
  assert(Number.isInteger(start)&&Number.isInteger(end),path);
  const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);
  assert.match(bytes.toString(),pattern,path);
  if(path.endsWith('/xsettings.xml'))assert.match(bytes.toString(),/name="Antialias"[^>]*value="-1"/);
  console.log(path,sha(bytes));
 }
}finally{closeSync(fd);}
function* walk(dir){for(const e of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const path=join(dir,e.name);if(e.isDirectory())yield* walk(path);else if(e.name.endsWith('.jsonl.gz'))yield path;}}
const traces=join(here,'live-traces'),counts={};
for(const path of walk(traces)){
 let count=0;for(const line of gunzipSync(readFileSync(path)).toString().split('\n')){
  if(!line.trim())continue;const e=JSON.parse(line);if(!e.font)continue;
  assert.equal(e.font.antialias,0,path);assert.equal(e.font.subpixelOrder,0,path);count++;
 }
 counts[relative(traces,path)]=count;
}
assert.equal(Object.keys(counts).length,10);
const fontEvents=Object.values(counts).reduce((a,b)=>a+b,0);
assert.equal(fontEvents,173565);
const corpus={};
for(const [name,aa,count] of [['ui-live-inputs',0,926],['ui-inputs',2,2517],['ui-model-inputs',2,707]]){
 const {rows}=JSON.parse(readFileSync(join(here,name+'.json')));assert.equal(rows.length,count);
 for(const r of rows){assert.equal(r.font.antialias,aa,name);assert.equal(r.font.subpixelOrder,0,name);}
 corpus[name]={rows:rows.length,antialias:aa,subpixelOrder:0,apps:[...new Set(rows.map(r=>r.app))].sort()};
}
console.log(JSON.stringify({counts,fontEvents,corpus,a1:0,lcd:0},null,2));
