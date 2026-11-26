const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spinTextRequest}=require('../../../.parity/vgtk-tests/widgets/spinButton.js');
test('GTK spin request uses measured formatted bounds and minimum',()=>{
 const measure=s=>s.length*8;
 assert.deepEqual(spinTextRequest(1,480,0,-1,-1,8,measure),{minimum:30,natural:30});
 assert.deepEqual(spinTextRequest(1,1000,0,-1,-1,8,measure),{minimum:32,natural:32});
 assert.deepEqual(spinTextRequest(1,100000,0,5,-1,8,measure),{minimum:40,natural:40});
 assert.deepEqual(spinTextRequest(1,100000,0,5,7,8,measure),{minimum:40,natural:56});
 const seen=[];spinTextRequest(-1e10,1e10,2,-1,-1,8,s=>{seen.push(s);return s.length*8;});
 assert.deepEqual(seen,['-10000000.00','10000000.00']);
 assert.equal(spinTextRequest(1,100,0,-1,-1,undefined,()=>undefined),undefined);
});
