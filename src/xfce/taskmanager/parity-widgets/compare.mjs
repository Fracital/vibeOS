import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {decodePng} from '../../../../tooling/cdp-browser.mjs';
import {compareExact,encodePng} from '../../../vgtk/tests/pixel/diff.mjs';
const [candidate,reference,output]=process.argv.slice(2);
assert.ok(candidate&&reference&&output,'candidate, reference and output dirs required');
const out=path.resolve(output);fs.mkdirSync(out,{recursive:true});
const load=(f)=>decodePng(fs.readFileSync(f));
const crop=(im,[x,y,w,h],d)=>{
 x*=d;y*=d;w*=d;h*=d;
 assert.ok(Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&y>=0&&x+w<=im.width&&y+h<=im.height);
 const data=Buffer.alloc(w*h*4);
 for(let j=0;j<h;j++)Buffer.from(im.data.subarray(((y+j)*im.width+x)*4,((y+j)*im.width+x+w)*4)).copy(data,j*w*4);
 return {width:w,height:h,data};
};
const pixel=(im,x,y)=>im.data.subarray((y*im.width+x)*4,(y*im.width+x+1)*4);
function extent(im,[x,y,w,h],d,test){
 let xmin=Infinity,ymin=Infinity,xmax=-1,ymax=-1;
 for(let j=y*d;j<(y+h)*d;j++)for(let i=x*d;i<(x+w)*d;i++)if(test(i,j)){
  xmin=Math.min(xmin,i);ymin=Math.min(ymin,j);xmax=Math.max(xmax,i);ymax=Math.max(ymax,j);
 }
 return xmax<0?null:[xmin,ymin,xmax-xmin+1,ymax-ymin+1];
}
const bg=[246,245,244,255];
const changed=(im,x,y)=>pixel(im,x,y).some((v,i)=>v!==bg[i]);
const regions=[['toolbar',0,0,400,45],['toolbuttons',0,0,75,45],['search-union',75,0,325,45],['search-widget-union',156,6,239,34],['legend-start',13,577,16,17],['legend-change',134,577,16,17],['legend-stop',265,577,16,17],['legend-entire',0,570,400,30]];
const results=[];
for(const engine of ['chromium','firefox'])for(const d of [1,2]){
 const tag=engine+'-'+d+'x', c=path.join(candidate,'candidate-'+tag+'-main'),r=path.join(reference,'reference-'+tag+'-main');
 if(!fs.existsSync(c+'.png')||!fs.existsSync(r+'.png'))continue;
 const cm=JSON.parse(fs.readFileSync(c+'.json')),rm=JSON.parse(fs.readFileSync(r+'.json'));
 const a=load(r+'.png'),b=load(c+'.png');
 assert.deepEqual([a.width,a.height,b.width,b.height],[400*d,600*d,400*d,600*d]);
 const geometry=cm.state.layout.find(w=>w.class==='g-entry search'),toolbar=cm.state.layout.find(w=>w.class.includes('g-toolbar'));
 const report={engine,dpr:d,privateCommit:'4e13269d409772ad763bccc4bc01cdaae2afb9b6',privateTree:'3a4ef996aeccd8b81b4004404fb206ecf88e9071',ownedCommit:'8710e0278018f1e5ee3b4d00e6376816a35125bc',toolbarHeight:toolbar.h,candidateEntry:[geometry.x,geometry.y,geometry.w,geometry.h],referenceVisibleEntryPixels:extent(a,[75,0,325,45],d,(x,y)=>changed(a,x,y)),candidateVisibleEntryPixels:extent(b,[75,0,325,45],d,(x,y)=>changed(b,x,y)),regions:[]};
 for(const [name,x,y,w,h] of regions){
  const rect=[x,y,w,h], ac=crop(a,rect,d),bc=crop(b,rect,d),diff=compareExact(ac,bc);
  const differingBounds=extent(a,rect,d,(x,y)=>pixel(a,x,y).some((v,k)=>v!==pixel(b,x,y)[k]));
  const item={name,logicalBounds:rect,differingPixels:diff.report.differingPixels,totalPixels:w*h*d*d,differingBoundsDevice:differingBounds};
  if(name.startsWith('legend-')&&name!=='legend-entire'){
   item.referenceNonBackgroundDevice=extent(a,rect,d,(x,y)=>changed(a,x,y));
   item.candidateNonBackgroundDevice=extent(b,rect,d,(x,y)=>changed(b,x,y));
  }
  for(const [kind,img] of [['reference',ac],['candidate',bc],['diff',diff.image]])fs.writeFileSync(path.join(out,tag+'-'+name+'-'+kind+'.png'),encodePng(img));
  report.regions.push(item);
 }
 results.push(report);console.log(JSON.stringify(report));
}
fs.writeFileSync(path.join(out,'widget-comparison.json'),JSON.stringify(results,null,2)+'\n');
if(process.env.REQUIRE_EXACT==='1')assert.ok(results.length===4&&results.every(r=>r.regions.every(x=>x.differingPixels===0)),'widget-level exact RGBA failed');
