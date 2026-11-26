const {test}=require('node:test');
const assert=require('node:assert/strict');
const {scrollChildRequest}=require('../../../.parity/vgtk-tests/widgets/scrolledWindow.js');
test('GTK scrollable child requisition obeys policy and propagation',()=>{
	const child={minimum:40,natural:200};
	assert.deepEqual(scrollChildRequest(child,'automatic',false,-1,-1),{minimum:0,natural:0});
	assert.deepEqual(scrollChildRequest(child,'automatic',true,30,100),{minimum:30,natural:100});
	assert.deepEqual(scrollChildRequest(child,'never',false,-1,-1),{minimum:40,natural:40});
	assert.deepEqual(scrollChildRequest(child,'never',true,-1,-1),child);
});
