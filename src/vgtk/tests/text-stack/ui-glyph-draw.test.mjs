// Offline stage 2-4 glyph-to-BGRA check. The test uses the renderer owner's
// existing Cairo solid quantizer and Pixman combine32, not a second
// production compositor. For this observed corpus all masks are grayscale
// and render attributes are foreground alpha, bold and size.
import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {targetFor} from './corpus.mjs';
const [compiled,renderer,root,inputFile,oracleFile]=process.argv.slice(2);
const load=(base,n)=>import(pathToFileURL(resolve(base,n)).href);
const {FcFontSet}=await load(compiled,'fontconfig/fontSet.js'),{PangoFontMap,EMPTY,UNKNOWN}=await load(compiled,'pango/font.js'),{PangoLayout}=await load(compiled,'pango/layout.js'),{CairoFtFont}=await load(compiled,'freetype/cairoFont.js');
const {cairoSolidArgb32}=await load(renderer,'cairoColor.js'),{combine32,PixmanOperator}=await load(renderer,'pixmanCombine32.js');
const frozen=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url))),bytes=readFileSync(inputFile),inputs=JSON.parse(bytes),oracle=JSON.parse(readFileSync(oracleFile));
const sha=x=>createHash('sha256').update(x).digest('hex'),manifest=readFileSync(resolve(root,'rootfs.json'));
assert.equal(sha(manifest),frozen.provenance.rootfsManifestSha256);assert.equal(sha(bytes),oracle.provenance.inputSha256);
const fonts=[],configs=[],fd=openSync(resolve(root,'rootfs.data'),'r');
try{for(const [file,,start,end] of JSON.parse(manifest).files){if(!file.endsWith('.ttf')&&!(file.startsWith('/etc/fonts/')&&file.endsWith('.conf')))continue;const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),frozen.provenance.fontTree.find(r=>r.path===file).sha256);if(file.endsWith('.ttf'))fonts.push({file,bytes});else configs.push({file,xml:bytes.toString('utf8')});}}finally{closeSync(fd);}
const map=new PangoFontMap(new FcFontSet(fonts,configs)),sized=new WeakMap(),errors=[],counts={1:{exact:0,total:0},2:{exact:0,total:0}};
function fontFor(font,scale){
 let sizes=sized.get(font);if(!sizes){sizes=new Map();sized.set(font,sizes);}
 let ft=sizes.get(scale);if(!ft){ft=new CairoFtFont(font.match.font.face,{...font.ft.options,pixelSize:font.pixelSize*scale});sizes.set(scale,ft);}
 return ft;
}
const phase=x=>Math.floor(4*(x+.125))-4*Math.floor(x+.125);
function draw(layout,target){
 const {pixels,width,height,stride,scale,x,y,color}=target,view=new DataView(pixels.buffer,pixels.byteOffset,pixels.byteLength);
 for(const line of layout.lines){
  let runX=line.logical.x;
  for(const run of line.runs){
   const style=run.style;
   assert(!style?.foreground&&!style?.background&&!style?.underline&&!style?.strikethrough,'unsupported live style');
   const alpha=style?.foregroundAlpha?style.foregroundAlpha/65535:color[3];
   const solid=cairoSolidArgb32(color[0],color[1],color[2],alpha);
   const coverage=new Map(),ft=fontFor(run.font,scale);
   for(const g of run.glyphs){
    const gx=scale*(x+(runX+g.xOffset)/1024),gy=scale*(y+(line.baseline-(run.rise??0)+g.yOffset)/1024);
    runX+=g.width;
    if(g.id===EMPTY)continue;
    assert(!(g.id&UNKNOWN),'unexpected missing live glyph');
    const m=ft.mask(g.id,phase(gx),phase(gy));assert.equal(m.format,2);
    const px=Math.floor(gx+.125)-m.originX,py=Math.floor(gy+.125)-m.originY;
    for(let j=0;j<m.height;j++)for(let i=0;i<m.width;i++){
     const xx=px+i,yy=py+j;if(xx<0||yy<0||xx>=width||yy>=height)continue;
     const a=m.bytes[j*m.stride+i];if(!a)continue;
     const at=yy*stride+xx*4;
     // Pixman accumulates glyph coverage with ADD if extents overlap.
     const prior=coverage.get(at)??0;
     coverage.set(at,combine32(PixmanOperator.ADD,prior,a<<24));
    }
   }
   for(const [at,mask] of coverage)view.setUint32(at,combine32(PixmanOperator.OVER,view.getUint32(at,true),solid,mask>>>24),true);
  }
 }
}
assert.equal(inputs.rows.length,oracle.records.length);
for(const [i,input] of inputs.rows.entries()){
 const r=oracle.records[i];assert.equal(input.id,r.id);
 const l=new PangoLayout(map,input.font);l.measureUnits(input.value,input.layout);
 for(const scale of [1,2]){
  const t=targetFor({scale,backdrop:0});counts[scale].total++;
  draw(l,t);const hash=sha(t.pixels);
  if(hash===r.hashes[scale-1])counts[scale].exact++;
  else errors.push({id:i,scale,app:input.app,value:input.value,font:input.font.description,layout:input.layout,actual:hash,expected:r.hashes[scale-1]});
 }
}
console.log(JSON.stringify(counts));console.log('errors',errors.length);for(const e of errors.slice(0,20))console.log(JSON.stringify(e));
if(process.env.DRAW_ERRORS)writeFileSync(process.env.DRAW_ERRORS,JSON.stringify(errors));
assert.equal(errors.length,0);
