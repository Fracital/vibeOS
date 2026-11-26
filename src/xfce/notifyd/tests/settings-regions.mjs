// Diagnostic partition of the exact client difference, not an aligned/masked pass.
// Rectangles are measured from the frozen 730x600 GTK dialog in logical pixels.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { decodePng } from '../../../../tooling/cdp-browser.mjs';
import { cropPng, compareExact } from '../../../vgtk/tests/pixel/diff.mjs';
const dir=resolve(process.argv[2]);
const reports=JSON.parse(await readFile(join(dir,'summary.json'),'utf8'));
const rect=(x,y,w,h)=>({x,y,w,h});
const regions={
 general:[
  ['tabs',rect(0,0,730,75)],
  ['labels',rect(0,75,371,267)],
  ['combo',rect(371,101,359,40)],['combo',rect(371,201,359,40)],
  ['switch',rect(371,141,359,60)],['switch',rect(371,271,359,71)],
  ['actions',rect(0,560,730,40)],
 ],
 appearance:[
  ['tabs',rect(0,0,730,75)],
  ['labels',rect(0,75,371,348)],
  ['combo',rect(371,75,359,80)],['spin',rect(371,155,359,45)],
  ['scale',rect(371,200,359,38)],['spin',rect(371,238,359,37)],
  ['switch',rect(371,275,359,65)],['combo-entry',rect(371,340,359,44)],
  ['preview',rect(371,384,359,39)],['actions',rect(0,560,730,40)],
 ]
};
const results=[];
for(const r of reports){
 if(!r.general||!r.appearance)continue;
 const cell={engine:r.engine,dpr:r.dpr,reference:r.reference.bounds,candidate:r.candidate.bounds,pages:{}};
 for(const page of ['general','appearance']){
  const base=join(dir,r.engine+'-'+r.dpr+'-'+page);
  const a=decodePng(await readFile(base+'-gtk.png')),b=decodePng(await readFile(base+'-vgtk.png'));
  assert.equal(a.width,730*r.dpr);assert.equal(a.height,600*r.dpr);
  const counts={};
  const w=Math.max(a.width,b.width),h=Math.max(a.height,b.height);
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
   const logicalX=x/r.dpr,logicalY=y/r.dpr;
   const region=regions[page].find(([,p])=>logicalX>=p.x&&logicalX<p.x+p.w&&logicalY>=p.y&&logicalY<p.y+p.h)?.[0]??'other';
   const c=counts[region]??={pixels:0,different:0,geometryMissing:0,overlapDifferent:0};
   c.pixels++;
   if(x>=a.width||y>=a.height||x>=b.width||y>=b.height){c.geometryMissing++;c.different++;continue;}
   const ia=(y*a.width+x)*4,ib=(y*b.width+x)*4;
   if(a.data[ia]!==b.data[ib]||a.data[ia+1]!==b.data[ib+1]||a.data[ia+2]!==b.data[ib+2]||a.data[ia+3]!==b.data[ib+3]){c.different++;c.overlapDifferent++;}
  }
  assert.equal(Object.values(counts).reduce((s,c)=>s+c.different,0),r[page].differingPixels);
  cell.pages[page]=counts;
  // The 30px titlebar band is measured directly in the composited reference.
  // This deliberately includes rounded corners, not a masked frame.
  const refShot=await readFile(join(dir,r.engine+'-'+r.dpr+'-reference-'+page+'-desktop.png'));
  const candShot=await readFile(join(dir,r.engine+'-'+r.dpr+'-candidate-'+page+'-desktop.png'));
  const rb=r.reference.bounds,cb=r.candidate.bounds;
  if(rb.y>=30&&cb.y>=30){
   cell.pages[page].titlebar=compareExact(cropPng(refShot,{x:rb.x,y:rb.y-30,width:rb.width,height:30},r.dpr),cropPng(candShot,{x:cb.x,y:cb.y-30,width:cb.width,height:30},r.dpr)).report;
   cell.pages[page].fullFrame=compareExact(cropPng(refShot,{x:rb.x,y:rb.y-30,width:rb.width,height:rb.height+30},r.dpr),cropPng(candShot,{x:cb.x,y:cb.y-30,width:cb.width,height:cb.height+30},r.dpr)).report;
  }
 }
 results.push(cell);
}
await writeFile(join(dir,'regions.json'),JSON.stringify(results,null,2)+'\n');
for(const r of results)console.log(r.engine,r.dpr,JSON.stringify(r.pages));
