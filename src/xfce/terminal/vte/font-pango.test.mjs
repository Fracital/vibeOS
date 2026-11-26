import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import create from '../../../../.parity/raw-pango-stack/runtime/native-text-rasterizer.mjs';
import {PangoTextRasterizer} from '../../../../.parity/raw-pango-stack/compiled/textRasterizer.js';
import {PangoFontRasterizer} from '../../../../.parity/ring-oracle/js/fonts-pangocairo.js';
import {DrawingMetrics} from '../../../../.parity/ring-oracle/js/drawing-cairo.js';
import {gridRequisition} from '../../../../.parity/ring-oracle/js/grid.js';
const base=process.env.VTE_FONT_ORACLE_ROOT??'/home/dev/src/vibeos/.parity/ref-aefc3ef/native/session';
const index=JSON.parse(readFileSync(base+'/rootfs.json')),data=readFileSync(base+'/rootfs.data');
const mod=await create();
const allowed=p=>['/etc/fonts','/usr/share/fonts','/usr/share/fontconfig'].some(r=>p===r||p.startsWith(r+'/'));
try{
 for(const dir of index.dirs){const p=typeof dir==='string'?dir:dir[0];if(allowed(p))mod.FS.mkdirTree(p);}
 for(const [p,mode,off,len] of index.files)if(allowed(p)){mod.FS.mkdirTree(dirname(p));mod.FS.writeFile(p,data.subarray(off,len));}
 for(const [p,target] of index.links)if(allowed(p)){mod.FS.mkdirTree(dirname(p));mod.FS.symlink(target,p);}
 const raster=new PangoTextRasterizer(mod,'/etc/fonts/fonts.conf');
 const options={description:'Inconsolata 10.5',language:'en-US',direction:0,dpi:96,antialias:2,hintStyle:2,hintMetrics:2,subpixelOrder:0};
 const desc={normal:'Inconsolata 10.5',bold:'Inconsolata Bold 10.5',italic:'Inconsolata Italic 10.5','bold-italic':'Inconsolata Bold Italic 10.5'};
 const font=new PangoFontRasterizer({createLayout:o=>raster.createLayout({...options,...o})},desc);
 const l=raster.createLayout(options),raw=l.measureUnits('M'),vertical=l.contextMetrics();
 assert.equal(font.measure('M','normal').width,Math.ceil(raw.logical.width/1024));
 let maxW=1,maxH=1;for(let i=33;i<127;i++){const q=l.measureUnits(String.fromCharCode(i));maxW=Math.max(maxW,Math.ceil(q.logical.width/1024));maxH=Math.max(maxH,Math.ceil(q.logical.height/1024));}
 const asc=Math.ceil(vertical.ascent/1024),height=Math.ceil(vertical.height/1024);
 assert.equal(font.metrics.normal.width,maxW);
 assert.equal(font.metrics.normal.ascent+font.metrics.normal.descent,Math.max(maxH,height));
 const cell=new DrawingMetrics(font.metrics.normal),grid=gridRequisition(cell,{left:1,right:1,top:1,bottom:1},100,40);
 const report={raw,vertical,styles:font.metrics,grid};
 for(const scale of [1,2]){
  // Exact Cairo target and physical backing conversion; compare against direct layout draw.
  const w=80*scale,h=30*scale,back=new Uint8ClampedArray(w*h*4);
  for(let i=0;i<back.length;i+=4){back[i]=back[i+1]=back[i+2]=21;back[i+3]=255;}
  const ctx={canvas:{width:w,height:h},getTransform:()=>({a:scale,b:0,c:0,d:scale,e:scale,f:scale}),
   getImageData:(x,y,width,height)=>{const data=new Uint8ClampedArray(width*height*4);for(let j=0;j<height;j++)data.set(back.subarray(((y+j)*w+x)*4,((y+j)*w+x+width)*4),j*width*4);return{data,width,height};},
   putImageData:(im,x,y)=>{for(let j=0;j<im.height;j++)back.set(im.data.subarray(j*im.width*4,(j+1)*im.width*4),((y+j)*w+x)*4);}};
  font.draw(ctx,'M',8,20,'normal',{red:0xffff,green:0xffff,blue:0xffff});
  assert.ok(back.some((v,i)=>i%4!==3&&v!==21));
  const direct=new Uint8Array(w*h*4);for(let i=0;i<direct.length;i+=4){direct[i]=direct[i+1]=direct[i+2]=21;direct[i+3]=255;}
  const q=l.measureUnits('M',{singleParagraph:true});l.draw({pixels:direct,width:w,height:h,stride:w*4,scale},9,21-q.baseline/1024,{red:1,green:1,blue:1,alpha:1});
  assert.deepEqual(Buffer.from(back),Buffer.from(direct),'cropped adapter equals full Cairo backing at '+scale+'x');
 }
 console.log(JSON.stringify(report,null,2));writeFileSync(new URL('../../../../.parity/raw-pango-stack/font-metrics.json',import.meta.url),JSON.stringify(report,null,2));
 font.dispose();l.dispose();raster.dispose();
}finally{mod.PThread.terminateAllThreads();}
