const assert=require('node:assert/strict');
const {test}=require('node:test');
const {entryLayoutY}=require('../../../.parity/vgtk-tests/theme/paintText.js');
test('GTK entry baseline uses integer Pango units and fits line in content',()=>{
 assert.equal(entryLayoutY(17,13*1024,4*1024,-13*1024,17*1024),0);
 assert.equal(entryLayoutY(25,13*1024,4*1024,-13*1024,17*1024),4);
 assert.equal(entryLayoutY(16,13*1024,4*1024,-13*1024,20*1024),-2);
 assert.equal(entryLayoutY(20,13*1024,4*1024,-20*1024,12*1024),0);
 assert.equal(entryLayoutY(20,13*1024,4*1024,-2*1024,12*1024),8);
 assert.equal(entryLayoutY(20,13*1024,4*1024,-13*1024,17*1024),1);
});
