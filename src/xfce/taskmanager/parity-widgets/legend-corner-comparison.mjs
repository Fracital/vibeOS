// Compare the entire legend crop and its bottom-corner subsets against
// the frozen reference, retaining exact coordinate and RGBA deltas.
// No masks are applied to the full-window comparison; subregions only
// attribute the already-counted pixels. Failed captures remain diagnostic.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {cropPng} from '../../../vgtk/tests/pixel/diff.mjs';
const [beforeDir,afterDir,referenceDir]=process.argv.slice(2);
assert.ok(beforeDir&&afterDir&&referenceDir,'before candidate, after candidate, frozen reference');
function read(prefix,dpr,reference=false){
 const accepted=existsSync(prefix+'-main.json')&&!existsSync(prefix+'-failed-focus.json');
 assert.ok(!reference||accepted,'reference must be accepted');
 if(!accepted&&!existsSync(prefix+'-failed-focus.json'))return;
 const {state,provenance}=JSON.parse(readFileSync(prefix+(accepted?'-main.json':'-failed-focus.json')));
 return {accepted,provenance,content:state.content,frame:state.frame,client:cropPng(readFileSync(prefix+(accepted?'-main-viewport.png':'-error.png')),state.content,dpr)};
}
function diff(reference,candidate,dpr){
 assert.deepEqual(candidate.content,reference.content);
 assert.deepEqual(candidate.frame,reference.frame);
 const a=candidate.client,b=reference.client;
 assert.equal(a.width,400*dpr);assert.equal(a.height,600*dpr);
 const pixels=[];
 for(let y=570*dpr;y<600*dpr;y++)for(let x=0;x<400*dpr;x++){
  const i=(y*a.width+x)*4;
  const ref=b.data.readUInt32BE(i),actual=a.data.readUInt32BE(i);
  if(ref!==actual)pixels.push({x,y,reference:ref.toString(16).padStart(8,'0'),candidate:actual.toString(16).padStart(8,'0')});
 }
 const corner=p=>p.y>=590*dpr&&(p.x<12*dpr||p.x>=388*dpr);
 const left=p=>corner(p)&&p.x<12*dpr;
 const corners=pixels.filter(corner);
 return {accepted:candidate.accepted,legend:pixels.length,corners:corners.length,left:corners.filter(left).length,right:corners.filter(p=>!left(p)).length,nonCorner:pixels.length-corners.length,pixels};
}
const results=[];
for(const engine of ['chromium','firefox'])for(const dpr of [1,2]){
 const tag=engine+'-'+dpr+'x',after=read(join(afterDir,'candidate-'+tag),dpr);
 if(!after)continue;
 const ref=read(join(referenceDir,'reference-'+tag),dpr,true),before=read(join(beforeDir,'candidate-'+tag),dpr);
 assert.equal(ref.provenance.site,'/home/dev/src/vibeos/.parity/ref-aefc3ef');
 assert.ok(before,'missing pre-merge evidence');
 const old=diff(ref,before,dpr),current=diff(ref,after,dpr);
 results.push({engine,dpr,reference:ref.provenance,before:old,after:current,identicalResidual:JSON.stringify(old.pixels)===JSON.stringify(current.pixels)});
 console.log(tag,JSON.stringify({before:old.legend,after:current.legend,corner:current.corners,left:current.left,right:current.right,nonCorner:current.nonCorner,identicalResidual:results.at(-1).identicalResidual,accepted:current.accepted}));
}
writeFileSync(join(afterDir,'legend-corner-comparison.json'),JSON.stringify(results,null,2)+'\n');
