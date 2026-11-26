const {test}=require('node:test');
const assert=require('node:assert/strict');
const {treeCellYOffset}=require('../../../.parity/vgtk-tests/widgets/treeView.js');
test('GTK cell renderer offsets truncate odd surplus toward zero',()=>{
 assert.equal(treeCellYOffset(26,21),2);
 assert.equal(treeCellYOffset(26,26),0);
 assert.equal(treeCellYOffset(17,21),0);
 assert.equal(treeCellYOffset(26,21,0),0);
 assert.equal(treeCellYOffset(26,21,1),5);
});
