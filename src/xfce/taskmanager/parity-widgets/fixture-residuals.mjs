// Same-data, same-settings Task Manager parity diagnostic. The labelled
// reference is the pinned 8fc540a WASM executable, not a replacement for
// ref-aefc3ef. All pixels counted; subregions assign ownership only.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {cropPng} from '../../../vgtk/tests/pixel/diff.mjs';
const dir=process.argv[2];
assert.ok(dir,'fixture capture directory');
const results=[];
for(const engine of ['chromium','firefox'])for(const dpr of [1,2]){
 const tag=engine+'-'+dpr+'x';
 const load=mode=>{
  const prefix=join(dir,mode+'-'+tag),j=JSON.parse(readFileSync(prefix+'-main.json'));
  assert.equal(j.provenance.variant,'fixture');
  assert.equal(j.provenance.pinFirstRefresh,true);
  assert.ok(j.settle.identicalConsecutiveFrames&&j.settle.excludedFromSettle.length===0);
  const fixture=JSON.parse(readFileSync(prefix+'-fixture-proof.json'));
  const settings=JSON.parse(readFileSync(prefix+'-first-refresh-settings.json'));
  assert.equal(settings.refresh.value,'60000');assert.equal(settings.blink.value,'false');
  assert.ok(settings.elapsedSinceLaunchMs<60000);
  if(mode==='candidate')assert.equal(settings.nativeBlink.value,'0');
  return {j,fixture,settings,client:cropPng(readFileSync(prefix+'-main-viewport.png'),j.state.content,dpr)};
 };
 const r=load('reference'),c=load('candidate');
 for(const key of ['fixtureSha256','fixtureKernelOverlaySha256','shippingManifestSha256','nativeBase'])assert.equal(r.j.provenance[key],c.j.provenance[key]);
 assert.deepEqual(r.fixture.pids,c.fixture.pids);
 assert.equal(r.fixture.files,c.fixture.files);
 assert.deepEqual(r.j.state.content,c.j.state.content);
 assert.deepEqual(r.j.state.frame,c.j.state.frame);
 assert.deepEqual([r.client.width,r.client.height,c.client.width,c.client.height],[400*dpr,600*dpr,400*dpr,600*dpr]);
 const classify=(x,y)=>{
  if(y>=590*dpr&&(x<12*dpr||x>=388*dpr))return 'rounded-client-clip';
  if(y>=570*dpr)return 'legend-other';
  if(y>=420*dpr)return 'empty';
  if(y>=171*dpr)return 'rows';
  if(y>=145*dpr)return 'header';
  if(y>=128*dpr)return 'status';
  if(y>=45*dpr)return x<200*dpr?'cpu-graph':'memory-graph';
  return 'toolbar';
 };
 const pixels=[],regions={};
 for(let y=0;y<c.client.height;y++)for(let x=0;x<c.client.width;x++){
  const i=(y*c.client.width+x)*4,a=r.client.data.readUInt32BE(i),b=c.client.data.readUInt32BE(i);
  if(a===b)continue;
  const region=classify(x,y);
  (regions[region]??=[]).push({x,y,reference:a.toString(16).padStart(8,'0'),candidate:b.toString(16).padStart(8,'0')});
  pixels.push({x,y,region});
 }
 results.push({engine,dpr,reference:{provenance:r.j.provenance,settle:r.j.settle,settings:r.settings,fixture:r.fixture},candidate:{provenance:c.j.provenance,settle:c.j.settle,settings:c.settings,fixture:c.fixture},differingPixels:pixels.length,totalPixels:c.client.width*c.client.height,regions});
 console.log(tag,pixels.length,Object.fromEntries(Object.entries(regions).map(([k,v])=>[k,v.length])));
}
writeFileSync(join(dir,'fixture-residuals.json'),JSON.stringify(results,null,2)+'\n');
