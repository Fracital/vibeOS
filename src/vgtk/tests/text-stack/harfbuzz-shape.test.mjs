// Direct differential against pinned guest HarfBuzz, independently of Pango.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [oracle,compiled,root]=process.argv.slice(2);
const load=name=>import(pathToFileURL(resolve(compiled,name)).href);
const {SfntFace}=await load('freetype/ttload.js');
const {OpenTypeShaper}=await load('harfbuzz/otShape.js');
const e=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json'));
const sha=x=>createHash('sha256').update(x).digest('hex');
assert.equal(sha(manifest),e.provenance.rootfsManifestSha256);
const m=await (await import(pathToFileURL(resolve(oracle)).href)).default();
const call=(n,types,args)=>m.ccall('hb_test_'+n,'number',types,args);
const fd=openSync(resolve(root,'rootfs.data'),'r'),out=m._malloc(65536*4);
let count=0,fail=0;
const cases=new Map();
for(const {input} of e.records){
 if(input.layout.markup||!input.value||/[\t\n\r]/.test(input.value))continue;
 if(/^[\x20-\x7e\u0300-\u036f\u00e9]+$/u.test(input.value))cases.set(input.value,{script:'Latn',rtl:false,language:'en'});
}
for(const value of ['a\u0301\u0323b','a\u0323\u0301b','A\u0323\u0301','x\u0308','f\u0301','ffi','AVATAR','\u05e9\u05dc\u05d5\u05dd','\u0645\u0631\u062d\u0628\u0627','\u0644\u0627','\u0644\u064e\u0627','\u0915\u093f\u0930\u0923','\u754c\u4e16 \u{1f642} \u{10ffff}','\u2500\u2502\u2514\u2588\u2591 \u2192 \u00b1 \u03a9']){
 const script=/[\u0590-\u05ff]/u.test(value)?'Hebr':/[\u0600-\u06ff]/u.test(value)?'Arab':/[\u0900-\u097f]/u.test(value)?'Deva':/[\u4e00-\u9fff]/u.test(value)?'Hani':'Latn';
 cases.set(value,{script,rtl:script==='Hebr'||script==='Arab',language:script==='Hebr'?'he':script==='Arab'?'ar':'en'});
}
try{
 for(const [path,,start,end] of JSON.parse(manifest).files.filter(r=>r[0].endsWith('.ttf'))){
  const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),e.provenance.fontTree.find(r=>r.path===path).sha256);
  const addr=m._malloc(bytes.length);m.HEAPU8.set(bytes,addr);const f=call('font',['number','number','number'],[addr,bytes.length,0]);m._free(addr);
  try{
   const shaper=new OpenTypeShaper(new SfntFace(bytes));
   for(const [text,o] of cases)for(const scale of [8192,13653,27306,32768]){
    const n=call('shape',['number','string','number','number','string','string','number','number','number'],[f,text,Buffer.byteLength(text),scale,o.script,o.language,Number(o.rtl),out,65536]);
    assert(n>=0);const wanted=Array.from(m.HEAP32.subarray(out/4,out/4+n*6));
    let actual;
    try{actual=shaper.shape(text,{...o,scale}).flatMap(g=>[g.id,g.cluster,g.xAdvance,g.yAdvance,g.xOffset,g.yOffset]);}catch(err){actual=String(err);}
    if(JSON.stringify(actual)!==JSON.stringify(wanted)){if(fail++<100)console.log('MISMATCH',path.split('/').at(-1),JSON.stringify(text),o.script,scale,typeof actual==='string'?actual:actual.flatMap((v,i)=>v===wanted[i]?[]:[[i,v,wanted[i]]]).slice(0,18));}
    count++;
   }
  }finally{call('close',['number'],[f]);}
 }
 console.log('HarfBuzz cases',count,'differences',fail);assert.equal(count,3080);assert.equal(fail,0);
}finally{m._free(out);closeSync(fd);m.PThread.terminateAllThreads();}
