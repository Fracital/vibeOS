// Direct native FreeType oracle for the one-stem LIGHT fallback subset.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [oracle,compiled,root]=process.argv.slice(2),load=n=>import(pathToFileURL(resolve(compiled,'freetype',n)).href);
const {SfntFace}=await load('ttload.js'),{TrueTypeCmap}=await load('ttcmap.js'),{afCjkSimpleLight}=await load('afcjkSimple.js');
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url))),manifest=readFileSync(resolve(root,'rootfs.json')),sha=x=>createHash('sha256').update(x).digest('hex');
assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const m=await (await import(pathToFileURL(resolve(oracle)).href)).default();
const call=(name,...args)=>m.ccall('ft_test_'+name,'number',args.map(()=> 'number'),args),fd=openSync(resolve(root,'rootfs.data'),'r'),out=m._malloc(65536*4);
let count=0,bad=0;
try{
 assert.equal(call('init'),0);
 for(const [file,,start,end] of JSON.parse(manifest).files.filter(r=>r[0].endsWith('.ttf'))){
  const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),expected.provenance.fontTree.find(r=>r.path===file).sha256);
  const sfnt=new SfntFace(bytes),cmap=new TrueTypeCmap(sfnt),addr=m._malloc(bytes.length);m.HEAPU8.set(bytes,addr);const face=call('open',addr,bytes.length);assert(face);
  try{
   const ids=new Map([...cmap.entries()].map(([cp,id])=>[id,cp]));
   for(const [id,cp] of ids)for(const size26 of [512,853,1024,1707,2048]){
    const g=afCjkSimpleLight(sfnt,id,size26);if(!g)break;
    const n=call('hinted',face,id,size26,1,out,65536);assert(n>0);const native=Array.from(m.HEAP32.subarray(out/4,out/4+n));
    const actual=[g.advance,g.flags,g.points.length,g.contours.length,Math.min(...g.points.map(p=>p.x))&-64,g.advance,...g.points.flatMap(p=>[p.x,p.y,p.tag]),...g.contours];
    count++;
    if(JSON.stringify(actual)!==JSON.stringify(native)){if(bad++<15)console.log('diff',file,cp.toString(16),id,size26,actual.flatMap((v,i)=>v===native[i]?[]:[[i,v,native[i]]]).slice(0,10));}
   }
  }finally{call('close',face);m._free(addr);}
 }
 console.log({count,bad});assert(count>0);assert.equal(bad,0);
}finally{m._free(out);closeSync(fd);m.PThread.terminateAllThreads();}
