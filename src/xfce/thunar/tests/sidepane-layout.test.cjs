const {test}=require('node:test');
const assert=require('node:assert/strict');
const {packThunarSidepane}=require('../thunar-sidepane-layout.ts');

test('shortcuts pane requests zero width and expands inside the non-shrinking sidepane box',()=>{
	const calls=[];
	const sidepane={setSizeRequest:(...args)=>calls.push(['request',...args])};
	const box={packStart:(...args)=>calls.push(['box',...args])};
	const paned={pack1:(...args)=>calls.push(['paned',...args])};
	packThunarSidepane(paned,box,sidepane);
	assert.deepEqual(calls,[['request',0,-1],['box',sidepane,true,true,0],['paned',box,false,false]]);
});
