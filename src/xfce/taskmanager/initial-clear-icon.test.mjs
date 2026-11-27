import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyInitialClearIcon} from './toolbar-icons.ts';
test('initial clear asset applies once, not per snapshot; scale/theme/representation changes update',()=>{
 const calls=[],apply=(url,symbolic)=>calls.push([url,symbolic]);
 const one={url:'one',symbolic:false},two={url:'two',symbolic:false};
 let last=applyInitialClearIcon(undefined,undefined,1,apply);
 assert.equal(last,undefined);assert.deepEqual(calls,[]);
 last=applyInitialClearIcon(last,[one,two],1,apply);
 for(let i=0;i<20;i++)last=applyInitialClearIcon(last,[{...one},{...two}],1,apply);
 assert.deepEqual(calls,[['one',false]]);
 last=applyInitialClearIcon(last,[one,two],2,apply);
 last=applyInitialClearIcon(last,[one,undefined],2,apply);
 last=applyInitialClearIcon(last,[{url:'one',symbolic:true}],2,apply);
 last=applyInitialClearIcon(last,[{url:'new-theme',symbolic:true}],2,apply);
 last=applyInitialClearIcon(last,[undefined,undefined],2,apply);
 assert.deepEqual(calls,[['one',false],['two',false],['one',false],['one',true],['new-theme',true]]);
 assert.deepEqual(last,{url:'new-theme',symbolic:true});
});
