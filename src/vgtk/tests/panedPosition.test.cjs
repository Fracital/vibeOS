const {test}=require('node:test');
const assert=require('node:assert/strict');
const {computePanedPosition}=require('../../../.parity/vgtk-tests/widgets/paned.js');
test('gtk_paned_compute_position uses resize, shrink, requisitions and last allocation',()=>{
 const expand={resize:true,shrink:true},fixed={resize:false,shrink:true},minimum={resize:false,shrink:false};
 assert.equal(computePanedPosition(387,40,0,expand,fixed),387);
 assert.equal(computePanedPosition(387,40,0,fixed,expand),40);
 assert.equal(computePanedPosition(387,100,200,expand,expand),129);
 assert.equal(computePanedPosition(387,0,0,expand,expand),194);
 assert.equal(computePanedPosition(387,100,200,minimum,minimum,10),100);
 assert.equal(computePanedPosition(387,100,200,expand,minimum,300),187);
 assert.equal(computePanedPosition(500,100,0,expand,fixed,387,387),500);
 assert.equal(computePanedPosition(500,100,0,fixed,expand,100,387),100);
 assert.equal(computePanedPosition(500,100,0,expand,expand,100,400),125);
});
