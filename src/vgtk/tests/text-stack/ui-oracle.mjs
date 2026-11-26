// Read the pinned guest rootfs and an existing native Pango WASM bridge.
// Capture the inputs' raw geometry and the reference BGRA at both DPRs.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync,writeFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {targetFor} from './corpus.mjs';
const [modulePath,root,inputFile,outputFile]=process.argv.slice(2);
const sha=x=>createHash('sha256').update(x).digest('hex');
const frozen=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url))),manifest=readFileSync(resolve(root,'rootfs.json'));
assert.equal(sha(manifest),frozen.provenance.rootfsManifestSha256);
const {files,dirs,links}=JSON.parse(manifest);
const wanted=p=>['/etc/fonts','/usr/share/fontconfig','/usr/share/fonts','/usr/local/share/fonts'].some(s=>p===s||p.startsWith(s+'/'));
const create=(await import(pathToFileURL(resolve(modulePath)).href)).default,m=await create();
Object.assign(m.ENV,{HOME:'/home/user',LANG:'en_US.UTF-8',XDG_DATA_DIRS:'/usr/local/share:/usr/share',XDG_CACHE_HOME:'/tmp/vgtk-ui-oracle'});
for(const row of dirs){const p=Array.isArray(row)?row[0]:row;if(wanted(p))m.FS.mkdirTree(p);}
const fd=openSync(resolve(root,'rootfs.data'),'r');
try{for(const [file,,start,end] of files){if(!wanted(file))continue;const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),frozen.provenance.fontTree.find(r=>r.path===file).sha256);m.FS.mkdirTree(dirname(file));m.FS.writeFile(file,bytes);}}finally{closeSync(fd);}
for(const [file,target] of links)if(wanted(file)){m.FS.mkdirTree(dirname(file));m.FS.symlink(target,file);}
const call=(name,args,types=args.map(()=> 'number'))=>m.ccall(name,'number',types,args),n='number',s='string';
const map=call('vgtk_text_font_map',['/etc/fonts/fonts.conf'],[s]),out=m._malloc(40);
assert(map&&out);const read=k=>Array.from(m.HEAP32.subarray(out/4,out/4+k));
const unit=x=>x===-1?-1:Math.round(x*1024);
const bytes=readFileSync(inputFile),inputs=JSON.parse(bytes),records=[];
try{
 for(const input of inputs.rows){
  const f=input.font,l=input.layout;
  const h=call('vgtk_text_new',[map,f.description,f.language,f.direction,f.dpi,f.antialias,f.hintStyle,f.hintMetrics,f.subpixelOrder],[n,s,s,n,n,n,n,n,n]);assert(h);
  try{
   assert(call('vgtk_text_font_metrics',[h,out]));const fontMetrics=read(2);
   assert(call('vgtk_text_context_metrics',[h,out]));const contextMetrics=read(3);
   const args=[h,input.value,Number(l.markup),unit(l.width),unit(l.height),l.wrap,l.ellipsize,Number(l.singleParagraph),l.alignment,out],types=[n,s,n,n,n,n,n,n,n,n];
   const ok=call('vgtk_text_layout_units',args,types),raw=ok?read(10):null;
   const pixel=call('vgtk_text_layout',args,types)?read(10):null;
   assert.equal(!!raw,!!pixel);
   if(input.observed){
    if('raw' in input.observed)assert.deepEqual(raw,input.observed.raw,'live native raw '+input.id);
    if('pixel' in input.observed)assert.deepEqual(pixel,input.observed.pixel,'live native pixel '+input.id);
   }
   const hashes=[];
   if(raw)for(const scale of [1,2]){
    const t=targetFor({scale,backdrop:0}),addr=m._malloc(t.pixels.length);assert(addr);
    try{m.HEAPU8.set(t.pixels,addr);assert(call('vgtk_text_draw',[h,addr,t.width,t.height,t.stride,scale,t.x,t.y,...t.color]));hashes.push(sha(m.HEAPU8.subarray(addr,addr+t.pixels.length)));}finally{m._free(addr);}
   }
   records.push({id:input.id,fontMetrics,contextMetrics,raw,pixel,hashes});
  }finally{call('vgtk_text_free',[h]);}
 }
}finally{m._free(out);call('vgtk_text_font_map_free',[map]);}
writeFileSync(outputFile,JSON.stringify({provenance:{inputSha256:sha(bytes),moduleSha256:sha(readFileSync(modulePath.replace(/\.mjs$/,'.wasm'))),rootfsManifestSha256:sha(manifest)},records}));
console.log('native',records.length,'valid',records.filter(r=>r.raw).length,'invalid',records.filter(r=>!r.raw).length,'BGRA hashes',records.reduce((n,r)=>n+r.hashes.length,0));
