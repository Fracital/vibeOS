const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createViewClipboard}=require('../../../.parity/vgtk-tests/platform/textClipboard.js');
test('view clipboard delegates to shared selection broker, not a window-local store',async()=>{
 const calls=[],store={claim:(sel,owner)=>calls.push(['claim',sel,owner]),releaseOwner:owner=>calls.push(['release',owner])};
 const page={copyText:async text=>{calls.push(['copy',text]);return false;},pasteText:async()=>{calls.push(['paste']);return 'shared clipboard';}};
 const module={clipboardStore:store,staticSelection:(id,ts,values)=>({id,values}),selectionText:(text,type)=>({text,type}),readSelectionText:async(s,sel)=>{assert.equal(s,store);calls.push(['read',sel]);return 'shared primary';}};
 assert.equal(createViewClipboard(undefined,module,'native:a'),undefined);
 const view=createViewClipboard(page,module,'native:a');
 await view.clipboard.writeText('clipboard','clip');
 await view.clipboard.writeText('primary','pri');
 assert.equal(await view.clipboard.readText('clipboard'),'shared clipboard');assert.equal(await view.clipboard.readText('primary'),'shared primary');
 assert.deepEqual(calls,[['copy','clip'],['claim','PRIMARY',{id:'native:a',values:new Map([['text/plain',{text:'pri',type:'text/plain'}]])}],['paste'],['read','PRIMARY']]);
 view.dispose();view.dispose();assert.deepEqual(calls.at(-1),['release','native:a']);assert.equal(calls.filter(c=>c[0]==='release').length,1);
 await assert.rejects(view.clipboard.readText('primary'),/disposed/);
});
