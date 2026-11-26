// Compare captured frozen-reference and candidate images. Raw RGBA counts
// are the gate; named regions are diagnostics only and never remove pixels.
// Usage: node tooling/compare-coreutils-rgba.mjs <capture-root> [--report-only]
// Default exit status is nonzero unless every raw comparison is exact.
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {decodePng} from './cdp-browser.mjs';
import {compareExact} from '../src/vgtk/tests/pixel/diff.mjs';

const root=process.argv[2];
assert.ok(root,'capture root required');
const reportOnly=process.argv.includes('--report-only');let failed=false;
const read=(file)=>decodePng(readFileSync(file));
const differs=(a,p,b,q)=>a[p]!==b[q]||a[p+1]!==b[q+1]||a[p+2]!==b[q+2]||a[p+3]!==b[q+3];
function count(a,b,{x,y,w,h},dx=0,dy=0){
 assert.ok(x>=0&&y>=0&&x+w<=a.width&&y+h<=a.height);
 assert.ok(x+dx>=0&&y+dy>=0&&x+dx+w<=b.width&&y+dy+h<=b.height);
 let n=0;
 for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)
  if(differs(a.data,4*(j*a.width+i),b.data,4*((j+dy)*b.width+i+dx)))n++;
 return n;
}
// Actual ink spans in the black terminal client. Exclude the scrollbar,
// frame and all pixels beyond the left 380 CSS pixels; those areas are
// nevertheless included in the raw gate and outside-text diagnostic.
function inkBands(a,b,scale){
 const bands=[];let current;
 for(let y=55*scale;y<114*scale;y++){
  let ink=false;
  for(let x=0;x<380*scale&&!ink;x++){
   const p=4*(y*a.width+x);
   ink=!!(a.data[p]||a.data[p+1]||a.data[p+2]||b.data[p]||b.data[p+1]||b.data[p+2]);
  }
  if(ink){
   if(!current)current={y,h:1};else current.h++;
  }else if(current){bands.push(current);current=undefined;}
 }
 if(current)bands.push(current);
 return bands;
}
function outsideBands(a,b,rect){
 const bands=[];let band;
 for(let y=0;y<a.height;y++){
  let n=0,xmin=a.width,xmax=-1;
  for(let x=0;x<a.width;x++){
   if(x>=rect.x&&x<rect.x+rect.w&&y>=rect.y&&y<rect.y+rect.h)continue;
   const p=4*(y*a.width+x);
   if(differs(a.data,p,b.data,p)){n++;xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);}
  }
  if(n){
   if(!band)band={x:xmin,y,w:xmax-xmin+1,h:1,pixels:n};
   else{
    const right=Math.max(band.x+band.w,xmax+1);
    band.x=Math.min(band.x,xmin);band.w=right-band.x;band.h++;band.pixels+=n;
   }
  }else if(band){bands.push(band);band=undefined;}
 }
 if(band)bands.push(band);
 return bands;
}
for(const browser of ['chrome','firefox'])for(const scale of [1,2]){
 const prefix=browser+'-native-'+scale;
 const file=(target,kind)=>join(root,target,prefix+'-'+kind+'.png');
 if(!['ref','candidate'].every(t=>['terminal','viewport'].every(k=>existsSync(file(t,k))))){
  console.log(JSON.stringify({browser,scale,missing:true}));failed=true;continue;
 }
 const settled=t=>{
  const line=readFileSync(join(root,t+'-'+browser+'-'+scale+'.log'),'utf8').split('\n').find(s=>s.startsWith('SETTLED '));
  assert.ok(line,'settled capture record required');return JSON.parse(line.slice(8));
 };
 const r=settled('ref'),c=settled('candidate');
 const a=read(file('ref','terminal')),b=read(file('candidate','terminal'));
 const v=read(file('ref','viewport')),w=read(file('candidate','viewport'));
 const terminal=compareExact(a,b).report,viewport=compareExact(v,w).report;
 const geometry=['x','y','width','height'].every(k=>r[k]===c[k]);
 const result={browser,scale,ref:r,candidate:c,geometry,terminal,viewport};
 if(r.settling==='full-viewport'||c.settling==='full-viewport'){
  // Matched state is a capture precondition, not a pixel mask. Keep the
  // raw report even on a mismatched capture, but fail its gate.
  const matched=r.settling==='full-viewport'&&c.settling==='full-viewport'&&
   ['shown','hidden'].includes(r.dock)&&r.dock===c.dock&&
   JSON.stringify(r.pointer)===JSON.stringify([100,100])&&
   JSON.stringify(c.pointer)===JSON.stringify([100,100])&&
   JSON.stringify(r.panel)===JSON.stringify(c.panel);
  result.matchedDock=matched;
  if(!matched)failed=true;
 }
 if(!geometry||!terminal.identical||!viewport.identical)failed=true;
 // This exact terminal fixture is 813x513 CSS px, client begins at
 // y=55, VTE cell height 19 and width 10. Ref's 5-cell dsh$ prompt
 // differs from candidate's 17-cell prompt. Only compute the row
 // diagnostics when both images match the expected fixture geometry.
 if(geometry&&r.width===813&&r.height===513&&a.width===813*scale&&a.height===513*scale){
  const s=scale,rect=(x,y,w,h)=>({x:x*s,y:y*s,w:w*s,h:h*s});
  const first=count(a,b,rect(0,55,813,19)),output=count(a,b,rect(0,74,813,19)),last=count(a,b,rect(0,93,813,21));
  const outside=count(a,b,rect(0,0,813,55))+count(a,b,rect(0,114,813,399));
  assert.equal(first+output+last+outside,terminal.differingPixels,'terminal regions must account for every differing pixel');
  result.regions={first,output,last,outside,translatedEcho:count(a,b,rect(50,55,170,19),120*s),translatedCursor:count(a,b,rect(50,93,10,21),120*s)};
  const ink=inkBands(a,b,s);
  if(ink.length===3){
   const actual=ink.map(({y,h})=>({x:0,y,w:a.width,h}));
   const glyphDiffs=actual.map(rect=>count(a,b,rect));
   const outsideInk=terminal.differingPixels-glyphDiffs.reduce((sum,n)=>sum+n,0);
   assert.ok(outsideInk>=0);
   result.ink={bands:ink,first:glyphDiffs[0],output:glyphDiffs[1],last:glyphDiffs[2],outside:outsideInk,
    translatedEcho:count(a,b,{x:50*s,y:ink[0].y,w:170*s,h:ink[0].h},120*s),
    translatedCursor:count(a,b,{x:50*s,y:ink[2].y,w:11*s,h:ink[2].h},120*s)};
  }else result.ink={bands:ink,unclassified:true};
  if(viewport.geometryEqual){
   const bands=outsideBands(v,w,rect(r.x,r.y,r.width,r.height));
   assert.equal(bands.reduce((sum,v)=>sum+v.pixels,0)+terminal.differingPixels,viewport.differingPixels,'viewport regions must account for every differing pixel');
   result.outsideBands=bands;
  }
 }
 console.log(JSON.stringify(result));
}

if(failed&&!reportOnly)process.exitCode=1;
