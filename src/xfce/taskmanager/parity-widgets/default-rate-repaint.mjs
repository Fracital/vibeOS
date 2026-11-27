// Compare actual successive F2 graph repaints in the same-data default-rate
// trace. This is post-capture attribution, never a mask or settle exception.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {join} from 'node:path';
import {decodePng} from '../../../../tooling/cdp-browser.mjs';
const dir=process.argv[2];
assert.ok(dir,'default-rate fixture trace directory');
function graphDeltas(mode,a,b){
 const path=join(dir,mode+'-firefox-2x-settle-frames');
 const images=[a,b].map(i=>decodePng(fs.readFileSync(join(path,'frame-'+String(i).padStart(3,'0')+'.png'))));
 assert.ok(images.every(im=>im.width===800&&im.height===1260));
 const out=[];
 for(let y=150;y<316;y++)for(let x=0;x<800;x++){
  const i=(y*images[0].width+x)*4,p=images[0].data.readUInt32BE(i),q=images[1].data.readUInt32BE(i);
  if(p!==q)out.push([x,y,p,q]);
 }
 return out;
}
const native=graphDeltas('candidate',1,2),reference=graphDeltas('reference',2,3);
assert.equal(native.length,85);assert.deepEqual(native,reference);
const proof={candidatePair:[1,2],referencePair:[2,3],candidateGraphPixels:native.length,referenceGraphPixels:reference.length,exactDeltaLists:true,native,reference};
fs.writeFileSync(join(dir,'matched-graph-repaint.json'),JSON.stringify(proof,null,2)+'\n');
console.log('85 graph repaint pixel coordinates and before/after RGBA values match exactly');
