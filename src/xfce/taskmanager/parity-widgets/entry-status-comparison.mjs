// Fixed logical crops, exact RGBA, no mask or translation. The frozen
// live-data matrix and the recorded-process status fixture remain separate.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {cropPng,compareExact,encodePng} from '../../../vgtk/tests/pixel/diff.mjs';
const [variant,dir,ref]=process.argv.slice(2);
assert.ok(['entry','status'].includes(variant)&&dir&&ref,'entry|status candidate-dir reference-dir');
const cells=[];
const regions=variant==='entry'?
 [['toolbar',0,0,400,45],['entry',156,6,239,34],['primary',165,15,16,16],['secondary',370,15,16,16],['settings',17,14,16,16]]:
 [['status',0,128,400,17],['cpu',0,128,95,17],['processes',95,128,102,17],['memory',203,128,197,17]];
for(const [engine,dpr] of [['chromium',1],['chromium',2],['firefox',1],['firefox',2]]){
 const tag=engine+'-'+dpr+'x',p=dir+'/candidate-'+tag,rp=ref+'/reference-'+tag;
 const accepted=fs.existsSync(p+'-main.json')&&!fs.existsSync(p+'-failed-focus.json');
 if(!accepted&&!fs.existsSync(p+'-failed-focus.json'))continue;
 const c=JSON.parse(fs.readFileSync(p+(accepted?'-main.json':'-failed-focus.json'))),r=JSON.parse(fs.readFileSync(rp+'-main.json'));
 assert.deepEqual(c.state.content,r.state.content);
 if(variant==='entry')assert.equal(r.provenance.site,'/home/dev/src/vibeos/.parity/ref-aefc3ef');
 else{
  assert.equal(c.provenance.fixtureSha256,r.provenance.fixtureSha256);
  assert.equal(c.provenance.shippingManifestSha256,r.provenance.shippingManifestSha256);
 }
 const a=fs.readFileSync(rp+'-main-viewport.png'),b=fs.readFileSync(p+(accepted?'-main-viewport.png':'-error.png'));
 const crops={};
 for(const [name,x,y,w,h] of regions){
  const rect=o=>({x:o.x+x,y:o.y+y,width:w,height:h});
  const aa=cropPng(a,rect(r.state.content),dpr),bb=cropPng(b,rect(c.state.content),dpr),diff=compareExact(aa,bb);
  fs.writeFileSync(dir+'/'+tag+'-'+name+'-exact-diff.png',encodePng(diff.image));
  crops[name]=diff.report;
 }
 const proof=fs.existsSync(p+'-entry-icon-proof.json')?JSON.parse(fs.readFileSync(p+'-entry-icon-proof.json')):null;
 cells.push({engine,dpr,accepted,focus:c.settle?.focus??c.focus,geometry:{ref:r.state.content,candidate:c.state.content},provenance:c.provenance,reference:r.provenance,crops,paint:proof,statusText:c.state.text?.split('\n').slice(0,3)});
 console.log(tag,accepted,Object.fromEntries(Object.entries(crops).map(([k,v])=>[k,v.differingPixels])));
}
fs.writeFileSync(dir+'/'+variant+'-crops.json',JSON.stringify(cells,null,2)+'\n');
