const assert=require('node:assert/strict');
const {test}=require('node:test');
const {NativeRpc}=require('../../../.parity/vgtk-tests/platform/rpc.js');
const {serveWindowPicking,scopeWindowPicking}=require('../../../.parity/vgtk-tests/platform/windowPickRpc.js');
const {createWmClient}=require('../../../.parity/vgtk-tests/platform/wmClient.js');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
function fixture(provider){
	const {port1,port2}=new MessageChannel();port1.start();port2.start();
	const a=new NativeRpc(port1),b=new NativeRpc(port2),live=new Set([42]);
	const page=serveWindowPicking(a,provider,pid=>live.has(pid));
	const wm=createWmClient(b,{windows:[],workspaces:[],workspace:0,showingDesktop:false,monitors:[]});
	const scope=wm.scopePicking(42);
	return {page,wm,scope,b,live,dispose(){scope.dispose();page.dispose();wm.dispose();a.close();b.close();port1.close();port2.close();}};
}
test('window picker uses registered PID, preserves kernel result and is absent on shared window list',async()=>{
	const calls=[];
	const f=fixture(()=>async(pid,signal)=>{calls.push([pid,signal.aborted]);return 99;});
	try{
		assert.equal(f.wm.windows.pickWindow,undefined);
		assert.equal(await f.scope.windows.pickWindow(),99);
		assert.deepEqual(calls,[[42,false]]);
		const invalid=scopeWindowPicking(f.b,f.wm.windows,77);
		assert.equal(await invalid.windows.pickWindow(),-71);
		invalid.dispose();
		assert.equal(calls.length,1);
	}finally{f.dispose();}
});
test('window picker transports abort, rejects stale owners and releases on scope and page disposal',async()=>{
	let started=deferred(),aborted=0;
	const f=fixture(()=>async(pid,signal)=>{
		assert.equal(pid,42);started.resolve();
		return new Promise(resolve=>signal.addEventListener('abort',()=>{aborted++;resolve(99);},{once:true}));
	});
	try{
		const controller=new AbortController();
		let pick=f.scope.windows.pickWindow(controller.signal);
		await started.promise;controller.abort();assert.equal(await pick,0);
		assert.equal(await f.scope.windows.pickWindow(controller.signal),0);
		started=deferred();pick=f.scope.windows.pickWindow();await started.promise;
		f.live.delete(42);f.page.release(42);assert.equal(await pick,0);
		assert.equal(await f.scope.windows.pickWindow(),-71);
		f.live.add(42);started=deferred();pick=f.scope.windows.pickWindow();await started.promise;
		f.scope.dispose();assert.equal(await pick,0);
		assert.equal(await f.scope.windows.pickWindow(),0);
		const another=f.wm.scopePicking(42);started=deferred();pick=another.windows.pickWindow();await started.promise;
		f.page.dispose();assert.equal(await pick,0);another.dispose();
		assert.equal(aborted,4);
	}finally{f.dispose();}
});
test('window picker preserves negative kernel errno and unavailable provider',async()=>{
	let provider;
	const f=fixture(()=>provider);
	try{
		assert.equal(await f.scope.windows.pickWindow(),-52);
		provider=async()=>-10;assert.equal(await f.scope.windows.pickWindow(),-10);
		provider=async()=>{throw Error('failed')};assert.equal(await f.scope.windows.pickWindow(),-29);
	}finally{f.dispose();}
});
