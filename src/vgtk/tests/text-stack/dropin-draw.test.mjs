// Draw through the unchanged public wrapper, including its heap copy and
// validation, not through PangoLayout or the glyph painter directly.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {fixture,sha,metrics} from './dropin-fixture.mjs';
import {targetFor} from './corpus.mjs';
const [compiled,root,inputFile,oracleFile]=process.argv.slice(2);
const {makeRasterizer}=await fixture(compiled,root),rasterizer=makeRasterizer();
const inputBytes=readFileSync(inputFile),inputs=JSON.parse(inputBytes),oracle=JSON.parse(readFileSync(oracleFile));
assert.equal(sha(inputBytes),oracle.provenance.inputSha256);
assert.equal(inputs.rows.length,oracle.records.length);
const counts={1:{exact:0,total:0},2:{exact:0,total:0}},errors=[];
try{
 for(const [i,input] of inputs.rows.entries()){
  const r=oracle.records[i];assert.equal(r.id,input.id);
  const l=rasterizer.createLayout(input.font);
  try{
   assert.deepEqual(Object.values(l.fontMetrics()),r.fontMetrics);
   assert.deepEqual(Object.values(l.contextMetrics()),r.contextMetrics);
   // Exercise both layout entry points and confirm they configure draw.
   for(const scale of [1,2]){
    const m=scale===1?l.measure(input.value,input.layout):l.measureUnits(input.value,input.layout);
    assert.deepEqual(metrics(m),scale===1?r.pixel:r.raw);
    const t=targetFor({scale,backdrop:0});
    const [red,green,blue,alpha]=t.color;
    l.draw(t,t.x,t.y,{red,green,blue,alpha});
    const hash=sha(t.pixels);counts[scale].total++;
    if(hash===r.hashes[scale-1])counts[scale].exact++;
    else errors.push({id:i,scale,actual:hash,expected:r.hashes[scale-1]});
   }
  }finally{l.dispose();}
 }
}finally{rasterizer.dispose();}
console.log(JSON.stringify(counts),'errors',errors.length);
for(const e of errors.slice(0,20))console.log(e);
if(process.env.DRAW_ERRORS)writeFileSync(process.env.DRAW_ERRORS,JSON.stringify(errors));
assert.equal(counts[1].total,926);assert.equal(counts[2].total,926);assert.equal(errors.length,0);
