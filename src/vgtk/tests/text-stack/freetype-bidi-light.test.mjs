// Directed guest FreeType outline oracle for the bidi cursor draw corpus.
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixture} from './dropin-fixture.mjs';
const [oracle,compiled,root]=process.argv.slice(2);
const load=name=>import(pathToFileURL(resolve(compiled,'ts',name)).href);
const {FcFontSet}=await load('fontconfig/fontSet.js');
const {PangoFontMap}=await load('pango/font.js');
const {PangoLayout}=await load('pango/layout.js');
const {CairoFtFont}=await load('freetype/cairoFont.js');
const {afLatinScript,afLatinMetrics}=await load('freetype/aflatin.js');
const {fonts,configs}=await fixture(compiled,root);
const map=new PangoFontMap(new FcFontSet(fonts,configs));
const m=await (await import(pathToFileURL(resolve(oracle)).href)).default();
const call=(name,...args)=>m.ccall('ft_test_'+name,'number',args.map(()=> 'number'),args),ptr=m._malloc(65536*4);
const faces=new Map(),seen=new Set(),counts={1:0,2:0};
let bad=0;
try{
 assert.equal(call('init'),0);
 for(const f of fonts){const a=m._malloc(f.bytes.length);m.HEAPU8.set(f.bytes,a);const handle=call('open',a,f.bytes.length);assert(handle);faces.set(f.file,{handle,a});}
 const font={description:'Sans 10',language:'C',direction:0,dpi:96,antialias:0,hintStyle:0,hintMetrics:2,subpixelOrder:0};
 for(const value of ['abc שלום xyz','שלום abc','سلام','אaב','a\u0301\u0323b','שָׁלוֹם','abc سلام xyz']){
  const l=new PangoLayout(map,font);l.measureUnits(value,{});
  for(const r of l.lines[0].runs)for(const g of r.glyphs){
   const file=r.font.match.font.file,face=r.font.match.font.face;
   for(const scale of [1,2]){
    const key=file+':'+g.id+':'+scale;
    if(seen.has(key)||g.id>=0xfffffff)continue;seen.add(key);
    const ft=new CairoFtFont(face,{...r.font.ft.options,pixelSize:r.font.ft.options.pixelSize*scale});
    const handle=faces.get(file).handle,sz=ft.size26;
    const n=call('autofit',handle,g.id,sz,ptr,65536);assert(n>0);
    const wanted=Array.from(m.HEAP32.subarray(ptr/4,ptr/4+n));
    const script=afLatinScript(face,g.id);
    assert.equal(wanted[0]&0x3fff,{arab:1,hebr:42,latn:57}[script]);
    const mm=afLatinMetrics(face,sz,script);
    const got=[mm.xScale,mm.yScale,mm.widths.length,mm.blues.length,...mm.widths,...mm.blues.flatMap(z=>[z.ref,z.shoot,z.asc,z.desc,z.flags,z.refFit,z.shootFit])];
    if(JSON.stringify(got)!==JSON.stringify(wanted.slice(1))){console.log('metrics',key,got,wanted.slice(1));bad++;}
    const nn=call('hinted',handle,g.id,sz,1,ptr,65536);assert(nn>0);
    const native=Array.from(m.HEAP32.subarray(ptr/4,ptr/4+nn)),a=ft.outline(g.id);
    const actual=[a.advance,a.flags,a.points.length,a.contours.length,(a.points.length?Math.min(...a.points.map(p=>p.x)):0)&-64,a.advance,...a.points.flatMap(p=>[p.x,p.y,p.tag]),...a.contours];
    if(JSON.stringify(actual)!==JSON.stringify(native)){console.log('outline',key,actual.flatMap((v,i)=>v===native[i]?[]:[[i,v,native[i]]]).slice(0,12));bad++;}
    counts[scale]++;
   }
  }
 }
 console.log({counts,bad});assert.equal(bad,0);
}finally{for(const {handle,a} of faces.values()){call('close',handle);m._free(a);}m._free(ptr);m.PThread?.terminateAllThreads();}
