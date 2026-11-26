const {test}=require('node:test');const assert=require('node:assert/strict');const {createHash}=require('node:crypto');
const {entryBorderPixels}=require('../../../.parity/vgtk-tests/theme/entryBorderPaint.js');
test('focused Adwaita entry CSS layer matches native GTK at both device scales',()=>{
 const color=[53/255,132/255,228/255,1];
 const style={corners:[[5,5],[5,5],[5,5],[5,5]],background:[1,1,1,1],backdrop:[246/255,245/255,244/255,1],border:color,borderWidth:1,backgroundClip:'border-box',inset:{spread:1,color}};
 for(const [d,digest] of [[1,'84c3818d415d60d90ce999e2bdf0822e0a2b99c6e98e288cd41229a67ba26fc1'],[2,'d07f91a24b0e8cf297c60ec1056c1a75395ac23b8100cceac72c1b1f766e4d06']]){
  assert.equal(createHash('sha256').update(entryBorderPixels(239,34,d,style)).digest('hex'),digest);
 }
});
