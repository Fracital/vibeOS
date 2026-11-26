// Raw diagnostic comparison: the frozen Broadway taskmanager deliberately
// lacks the button that the owner requested for live wasm. No masked regions.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {decodePng} from '../../../../tooling/cdp-browser.mjs';
import {cropPng,encodePng,compareExact} from '../../../vgtk/tests/pixel/diff.mjs';
const [reference,candidate]=process.argv.slice(2);
assert.ok(reference&&candidate,'reference and patched-wasm capture directories required');
const rows=[];
for(const [engine,dpr] of [['chromium',1],['chromium',2],['firefox',1],['firefox',2]]){
 const stem='reference-'+engine+'-'+dpr+'x-main';
 const load=(dir,suffix)=>fs.readFileSync(path.join(dir,stem+suffix));
 const rm=JSON.parse(load(reference,'.json')),cm=JSON.parse(load(candidate,'.json'));
 assert.equal(rm.provenance.site,'/home/dev/src/vibeos/.parity/ref-aefc3ef');
 assert.equal(cm.provenance.variant,'patched-wasm');
 assert.ok(cm.state.wasm&&!cm.state.native);
 assert.deepEqual(cm.state.frame,rm.state.frame);
 assert.deepEqual(cm.state.content,rm.state.content);
 const a=load(reference,'-viewport.png'),b=load(candidate,'-viewport.png');
 const c=load(reference,'.png'),d=load(candidate,'.png');
 const rect=cm.state.content;
 const areas={
  viewport:[decodePng(a),decodePng(b)],
  frame:[cropPng(a,rm.state.frame,dpr),cropPng(b,cm.state.frame,dpr)],
  client:[decodePng(c),decodePng(d)],
  toolbar:[cropPng(a,{x:rect.x,y:rect.y,width:rect.width,height:45},dpr),cropPng(b,{x:rect.x,y:rect.y,width:rect.width,height:45},dpr)],
 };
 const reports={};
 for(const [name,[x,y]] of Object.entries(areas)){
  const result=compareExact(x,y);reports[name]=result.report;
  fs.writeFileSync(path.join(candidate,'frozen-'+engine+'-'+dpr+'x-'+name+'-diff.png'),encodePng(result.image));
 }
 rows.push({engine,dpr,reference:rm.provenance,candidate:cm.provenance,frame:cm.state.frame,content:cm.state.content,raw:reports});
}
fs.writeFileSync(path.join(candidate,'raw-frozen-comparison.json'),JSON.stringify(rows,null,2)+'\n');
for(const r of rows)console.log(r.engine,r.dpr,Object.fromEntries(Object.entries(r.raw).map(([k,v])=>[k,v.differingPixels])));
