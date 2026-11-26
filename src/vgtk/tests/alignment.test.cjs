const {test}=require('node:test');
const assert=require('node:assert/strict');
const {alignmentAxis}=require('../../../.parity/vgtk-tests/widgets/alignment.js');
test('GtkAlignment allocates natural size plus scaled surplus and truncates',()=>{
	assert.deepEqual(alignmentAxis(200,100,1,.4),{offset:60,size:140});
	assert.deepEqual(alignmentAxis(201,100,.5,.4),{offset:30,size:140});
	assert.deepEqual(alignmentAxis(80,100,.5,.4),{offset:0,size:80});
	assert.deepEqual(alignmentAxis(200,100,0,0),{offset:0,size:100});
	assert.deepEqual(alignmentAxis(200,100,1,1),{offset:0,size:200});
});
