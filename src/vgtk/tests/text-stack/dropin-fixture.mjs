import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export const rect=r=>[r.x,r.y,r.width,r.height];
export const metrics=v=>[...rect(v.ink),...rect(v.logical),v.baseline,v.missingGlyphs];
export const configPath='/etc/fonts/fonts.conf';
export async function fixture(compiled,root){
 const load=n=>import(pathToFileURL(resolve(compiled,n)).href);
 const {TsTextRasterizerModule,createTsGuestTextModule,selectTextRasterizerModule,tsTextEnabled}=await load('ts/textRasterizerTs.js');
 const {PangoTextRasterizer}=await load('wrapper/textRasterizer.js');
 const {TsTextFontTree}=await load('ts/pango/fontTree.js');
 const {mirrorGuestFontTree,guestFontRoots,prepareGuestPageText}=await load('wrapper/guestText.js');
 const {cairoSolidArgb32}=await load('compositor/cairoColor.js');
 const {combine32,combineOverComponentAlpha,PixmanOperator}=await load('compositor/pixmanCombine32.js');
 const {CairoFixedPath}=await load('compositor/cairoPathFixed.js');
 const {cairoFixedFromDouble}=await load('compositor/cairoFixed.js');
 const {fillCoverage}=await load('compositor/cairoFillCoverage.js');
 const {appendArc}=await load('compositor/cairoArc.js');
 const {strokeCoverage}=await load('compositor/cairoStrokeCoverage.js');
 const {solidSource,compositeImage}=await load('compositor/cairoImageComposite.js');
 const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url))),manifest=readFileSync(resolve(root,'rootfs.json'));
 assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
 const fonts=[],configs=[],files=new Map(),fd=openSync(resolve(root,'rootfs.data'),'r');
 const {files:entries,dirs,links}=JSON.parse(manifest);
 const env={HOME:'/home/user',LANG:'C',XDG_DATA_DIRS:'/usr/local/share:/usr/share'};
 const roots=guestFontRoots(env),wanted=p=>roots.some(r=>p===r||p.startsWith(r+'/'));
 try{
  for(const [file,mode,start,end] of entries){
   if(!wanted(file))continue;
   const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);
   assert.equal(sha(bytes),expected.provenance.fontTree.find(r=>r.path===file).sha256);
   files.set(file,{mode,bytes});
   if(file.endsWith('.ttf'))fonts.push({file,bytes});else if(file.endsWith('.conf'))configs.push({file,xml:bytes.toString('utf8')});
  }
 }finally{closeSync(fd);}
 const compositor={solid:cairoSolidArgb32,
  add:(d,s)=>combine32(PixmanOperator.ADD,d,s),
  over:(d,s,a)=>combine32(PixmanOperator.OVER,d,s,a),
  overComponentAlpha:combineOverComponentAlpha,
  fillPath(target,paths,color,aa){ paintPath(target,paths,color,aa); },
  strokePath(target,paths,color,aa,lineWidth){paintPath(target,paths,color,aa,lineWidth);},
  fillCircle(target,x,y,r,color,aa){paintPath(target,[],color,aa,undefined,{x,y,r});}};
 function paintPath(target,paths,color,aa,lineWidth,circle){
   const {pixels,width,height,stride,scale}=target,path=new CairoFixedPath();
   for(const points of paths){
    if(!points.length)continue;
    const fixed=([x,y])=>({x:cairoFixedFromDouble(x*scale),y:cairoFixedFromDouble(y*scale)});
    path.moveTo(fixed(points[0]));for(const pt of points.slice(1))path.lineTo(fixed(pt));path.closePath();
   }
   if(circle){
    const fixed=(x,y)=>({x:cairoFixedFromDouble(x*scale),y:cairoFixedFromDouble(y*scale)});
    appendArc({lineTo:(x,y)=>path.lineTo(fixed(x,y)),curveTo:(x1,y1,x2,y2,x3,y3)=>path.curveTo(fixed(x1,y1),fixed(x2,y2),fixed(x3,y3))},{xx:1,xy:0,yx:0,yy:1,x0:0,y0:0},.1,circle.x,circle.y,circle.r,0,2*Math.PI);path.closePath();
   }
   const bounds={x:0,y:0,width,height};
   const coverage=lineWidth===undefined?fillCoverage(path,bounds,0,aa):strokeCoverage(path,{width:lineWidth,cap:0,join:0,miterLimit:2},{xx:scale,xy:0,yx:0,yy:scale,x0:0,y0:0},{dashes:[],offset:0},bounds,aa);
   const words=new Uint32Array(width*height),view=new DataView(pixels.buffer,pixels.byteOffset,pixels.byteLength);
   for(let j=0;j<height;j++)for(let i=0;i<width;i++)words[j*width+i]=view.getUint32(j*stride+i*4,true);
   compositeImage(words,solidSource(color),2,coverage,false,1,width,aa===1);
   for(let j=0;j<height;j++)for(let i=0;i<width;i++)view.setUint32(j*stride+i*4,words[j*width+i],true);
  }
 const directories=new Map(dirs.map(([p,mode])=>[p,{mode}]));
 const symlinks=new Map(links.map(([p,target])=>[p,{mode:0o120777,target}]));
 const guestRead=async(op,path)=>{
  const file=files.get(path),dir=directories.get(path),link=symlinks.get(path);
  if(op==='exists')return !!(file||dir||link);
  if(op==='stat'){const e=file||dir||link;assert(e,path);return {mode:e.mode,target:e.target};}
  if(op==='read'){assert(file,path);return new Uint8Array(file.bytes);}
  if(op==='list'){
   assert(dir,path);const prefix=path+'/';
   return [...new Set([...directories.keys(),...files.keys(),...symlinks.keys()].filter(p=>p.startsWith(prefix)).map(p=>p.slice(prefix.length).split('/')[0]))].sort();
  }
  throw Error('Unexpected guest read '+op);
 };
 const tree=new TsTextFontTree(env);
 await mirrorGuestFontTree(guestRead,tree,roots);
 const staged=tree.sources(configPath);
 assert.deepEqual(staged.fonts.map(f=>f.file).sort(),fonts.map(f=>f.file).sort());
 assert.deepEqual(staged.configs.map(f=>f.file).sort(),configs.map(f=>f.file).sort());
 const options=()=>({fontSources:path=>tree.sources(path),compositor});
 const native={ccall(){throw Error('unexpected native fallback');}};
 for(const search of ['?vgtk-text=wasm','?native-all=0']){
  assert(!tsTextEnabled(search));assert.equal(selectTextRasterizerModule(search,native,()=>{throw Error('wasm opt-out allocated TS');}),native);
 }
 for(const search of ['','?vgtk-text=js','?native-all=0&vgtk-text=js'])assert(tsTextEnabled(search));
 const makeModule=()=>selectTextRasterizerModule('',native,options);
 const makeRasterizer=()=>new PangoTextRasterizer(makeModule(),configPath);
 return {makeModule,makeRasterizer,PangoTextRasterizer,TsTextRasterizerModule,TsTextFontTree,createTsGuestTextModule,prepareGuestPageText,guestRead,env,fonts,configs,compositor,options};
}
