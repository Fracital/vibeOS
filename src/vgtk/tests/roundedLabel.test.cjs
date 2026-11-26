const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {roundedLabelPixels}=require('../../../.parity/vgtk-tests/theme/roundedLabelPaint.js');
const oracle=require('./rounded-label-oracle.json');
test('GTK rounded label: three colors, native Cairo coverage and solid span compositing',()=>{
 const colors=[[174,213,129],[255,241,118],[229,115,115]];
 for(let d=1;d<=2;d++)for(let c=0;c<3;c++){
  const data=roundedLabelPixels(16,17,d,Array(4).fill([8,8.5]),[...colors[c].map(x=>x/255),1],[246/255,245/255,244/255,1]);
  assert.equal(createHash('sha256').update(data).digest('hex'),oracle[d+':'+c]);
 }
});
