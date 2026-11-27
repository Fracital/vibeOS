import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [oracle,compiled,root]=process.argv.slice(2);
const load=name=>import(pathToFileURL(resolve(compiled,name)).href);
const {SfntFace}=await load('ttload.js');
const {afLatinMetrics,afLoadLightGlyph}=await load('aflatin.js');
const {ttLoadHintedGlyph}=await load('ttgload.js');
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const details=JSON.parse(readFileSync(new URL('./expected.details.json',import.meta.url)));
const glyphs=new Map();
for(const {details:d} of details)if(d)for(const l of d.lines)for(const r of l.runs){
 const ids=glyphs.get(r.file)??new Set();for(const g of r.glyphs)if(g[9])ids.add(g[0]);glyphs.set(r.file,ids);
}
const m=await (await import(pathToFileURL(resolve(oracle)).href)).default();
const call=(name,...args)=>m.ccall('ft_test_'+name,'number',args.map(()=> 'number'),args);
const fd=openSync(resolve(root,'rootfs.data'),'r');
const out=m._malloc(65536*4);
let count=0, skipped=0, fail=0, metricsFail=0;
try{
 assert.equal(call('init'),0);
 for(const [path,,start,end] of JSON.parse(manifest).files.filter(r=>r[0].endsWith('.ttf'))){
  const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);
  assert.equal(sha(bytes),expected.provenance.fontTree.find(row=>row.path===path).sha256);
  const addr=m._malloc(bytes.length);m.HEAPU8.set(bytes,addr);
  const face=call('open',addr,bytes.length);assert(face);
  try{
   const sfnt=new SfntFace(bytes);
   for(const size26 of [512,853,1024,1707,2048,4096,8192]){
    const metrics=afLatinMetrics(sfnt,size26);
    for(const id of glyphs.get(path)??[]){
     const n=call('autofit',face,id,size26,out,65536);
     if(n<0|| (m.HEAP32[out/4]&0x7fff)!==57){skipped++;continue;}
     const nativeMetric=Array.from(m.HEAP32.subarray(out/4+1,out/4+n));
     const actualMetric=[metrics.xScale,metrics.yScale,metrics.widths.length,metrics.blues.length,...metrics.widths,...metrics.blues.flatMap(z=>[z.ref,z.shoot,z.asc,z.desc,z.flags,z.refFit,z.shootFit])];
     if(JSON.stringify(actualMetric)!==JSON.stringify(nativeMetric)){if(metricsFail++<6)console.log('metric',path,size26,actualMetric,nativeMetric);}
     const nn=call('hinted',face,id,size26,1,out,65536);assert(nn>0);
     const native=Array.from(m.HEAP32.subarray(out/4,out/4+nn));
     const g=afLoadLightGlyph(sfnt,id,metrics);
     const minX=g.points.length?Math.min(...g.points.map(p=>p.x)):0;
     const actual=[g.advance,g.flags,g.points.length,g.contours.length,minX&-64,g.advance,...g.points.flatMap(p=>[p.x,p.y,p.tag]),...g.contours];
     if(JSON.stringify(actual)!==JSON.stringify(native)){if(fail++<20)console.log('glyph',path,size26,id,actual.flatMap((v,i)=>v===native[i]?[]:[[i,v,native[i]]]).slice(0,10));}
     count++;
    }
   }
  }finally{call('close',face);m._free(addr);}
 }
 console.log({count,skipped,fail,metricsFail});
 assert.equal(count,2730);assert.equal(skipped,525);assert.equal(fail,0);assert.equal(metricsFail,0);
}finally{m._free(out);closeSync(fd);m.PThread.terminateAllThreads();}
