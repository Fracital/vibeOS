import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {decodePng} from '../../../../tooling/cdp-browser.mjs';

// Analyze consecutive screenshots of the actual frame, including all
// pixels. Coordinates are frame-local device pixels; no spatial alignment.
const dir=process.argv[2];
assert.ok(dir,'settle-frame directory required');
const {engine,dpr,settle,frames,provenance}=JSON.parse(fs.readFileSync(path.join(dir,'frames.json'),'utf8'));
assert.ok(frames.length>0,'at least one observed frame');
const regions=[
 ['titlebar',0,0,400,30],
 ['settings-icon',17,44,16,16],
 ['settings-other',0,30,75,45],
 ['primary-icon',165,45,16,16],
 ['secondary-icon',370,45,16,16],
 ['caret',187,44,1,17],
 ['search-other',75,30,325,45],
 ['cpu-graph',0,75,197,83],
 ['memory-graph',203,75,197,83],
 ['status',0,158,400,17],
 ['header',0,175,400,26],
 ['rows',0,201,400,249],
 ['empty',0,450,400,150],
 ['legend',0,600,400,30],
].map(([name,x,y,w,h])=>({name,x:x*dpr,y:y*dpr,w:w*dpr,h:h*dpr}));
function classify(x,y){return regions.find(r=>x>=r.x&&x<r.x+r.w&&y>=r.y&&y<r.y+r.h)?.name??'other';}
const load=f=>decodePng(fs.readFileSync(path.join(dir,f.file)));
let prev=load(frames[0]);const pairs=[];
for(let i=1;i<frames.length;i++){
 const a=frames[i-1],b=frames[i],next=load(b);
 assert.equal(b.index,a.index+1);assert.deepEqual([prev.width,prev.height,next.width,next.height],[400*dpr,630*dpr,400*dpr,630*dpr]);
 const changes={};let total=0;
 for(let y=0;y<next.height;y++)for(let x=0;x<next.width;x++){
  const o=(y*next.width+x)*4;
  if(prev.data[o]===next.data[o]&&prev.data[o+1]===next.data[o+1]&&prev.data[o+2]===next.data[o+2]&&prev.data[o+3]===next.data[o+3])continue;
  total++;const name=classify(x,y),r=changes[name]??={pixels:0,bounds:[x,y,x,y]};
  r.pixels++;r.bounds=[Math.min(r.bounds[0],x),Math.min(r.bounds[1],y),Math.max(r.bounds[2],x),Math.max(r.bounds[3],y)];
 }
 const aa=a.observation??{},bb=b.observation??{};
 const observationChanged=Object.fromEntries(['caret','input','icons','graphs','status'].map(k=>[k,JSON.stringify(aa[k])!==JSON.stringify(bb[k])]));
 pairs.push({from:a.index,to:b.index,elapsedMs:[a.elapsedMs,b.elapsedMs],intervalMs:b.elapsedMs-a.elapsedMs,total,regions:changes,observationChanged,caretHidden:[aa.caret?.hidden??null,bb.caret?.hidden??null],sameGeometry:JSON.stringify(a.frame)===JSON.stringify(b.frame)});
 prev=next;
}
const report={engine,dpr,provenance,settled:!!settle,frames:frames.length,pairs};
fs.writeFileSync(path.join(dir,'consecutive-diffs.json'),JSON.stringify(report,null,2)+'\n');
for(const p of pairs)console.log(p.from+'->'+p.to,p.intervalMs+'ms',p.total,JSON.stringify(p.regions),JSON.stringify(p.observationChanged));
