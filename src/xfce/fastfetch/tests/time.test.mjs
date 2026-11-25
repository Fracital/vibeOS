import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {ffTimeGetNow,ffTimeToShortStr,ffTimeGetAge}=require('../../../../.parity/fastfetch-js/common/impl/time.js');
test('Emscripten realtime converts binary64 nanoseconds to truncated milliseconds',()=>{
 assert.equal(ffTimeGetNow(1795647824538),1795647824537);
 assert.equal(ffTimeGetNow(1795647826999),1795647826999);
 assert.equal(ffTimeGetNow(123),123);
});
test('short timestamp and age calculation use session timezone',()=>{
 assert.equal(ffTimeToShortStr(Date.UTC(2026,10,25,23,3,25),-300),'2026-11-25 18:03:25');
 const birth=Date.UTC(2024,0,1),now=Date.UTC(2025,0,1);
 assert.deepEqual(ffTimeGetAge(birth,now,()=>0),{years:1,daysOfYear:0,yearsFraction:1});
});
