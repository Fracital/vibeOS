const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createWmClient}=require('../../../.parity/vgtk-tests/platform/wmClient.js');
const {installWindowStateProvider,getWindowStateProvider}=require('../../../.parity/vgtk-tests/platform/windowState.js');
test('window state is absent without authority and cloned from fixture authority with removals',()=>{
	const events=new Map();
	const rpc={on(name,fn){events.set(name,fn);return()=>events.delete(name);}};
	const snapshot={windows:[],workspaces:[],workspace:0,showingDesktop:false,monitors:[]};
	const absent=createWmClient(rpc,snapshot);assert.equal(absent.windowState,undefined);absent.dispose();
	const initial={id:'wm-1',group:'group-1',capabilities:['close'],stackingIndex:0,skipPager:false,skipTaskbar:false,shaded:false,minimized:false,maximized:false,fullscreen:false,workspace:1};
	const client=createWmClient(rpc,{...snapshot,windowStates:[initial]});
	const release=installWindowStateProvider(client.windowState);assert.equal(getWindowStateProvider(),client.windowState);
	const seen=[];client.windowState.subscribe(e=>seen.push(e));
	const copy=client.windowState.get('wm-1');copy.group='wrong';assert.equal(client.windowState.get('wm-1').group,'group-1');
	events.get('wm.state')({type:'changed',state:{...initial,shaded:true}});
	assert.equal(client.windowState.get('wm-1').shaded,true);
	events.get('wm.state')({type:'removed',id:'wm-1'});assert.equal(client.windowState.get('wm-1'),undefined);assert.equal(seen.length,2);
	release();assert.equal(getWindowStateProvider(),undefined);client.dispose();assert.equal(events.size,0);
});
