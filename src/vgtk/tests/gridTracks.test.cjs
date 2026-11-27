const assert=require('node:assert/strict');
const {test}=require('node:test');
const {compactGridAxis}=require('../../../.parity/vgtk-tests/widgets/grid.js');
test('GTK visible lines omit both leading and intermediate gaps',()=>{
 assert.deepEqual(compactGridAxis([{start:4,span:1},{start:1,span:1},{start:8,span:2}]),[1,0,2]);
 assert.deepEqual(compactGridAxis([]),[]);
});
test('GTK spanning children keep all occupied lines, including shared lines',()=>{
 assert.deepEqual(compactGridAxis([{start:3,span:3},{start:4,span:1},{start:7,span:1},{start:1,span:1},{start:5,span:2}]),[1,2,5,0,3]);
});
test('GTK sparse coordinates need no allocation proportional to empty tracks',()=>{
 assert.deepEqual(compactGridAxis([{start:0,span:2},{start:1000000,span:1}]),[0,2]);
});
