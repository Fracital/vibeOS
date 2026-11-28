// A GtkApplication process (one kernel PID) maps several toplevels and
// opens its own bus connections. Requires the compiled .parity/vgtk-tests.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { NativePortRegistry, NativePortRuntime } = require('../../../.parity/vgtk-tests/platform/nativePorts.js');

const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const cliIo=(pid,signal=new AbortController().signal)=>({pid,argv:['mousepad'],cwd:'/tmp',env:{LANG:'C'},signal,stdout:async()=>{},stderr:async()=>{}});
function fixture(run){
	const events=[];
	const peers=[];
	const adapter={
		services:{xfconf:{},env:{}},
		cliDisplayAvailable:true,
		async openView(id,options,port,pid){events.push(['open',id,options.title,port,pid]);},
		async closeView(id){events.push(['close',id]);},
		async setTitle(id,title){events.push(['title',id,title]);},
		send(id,message){events.push(['send',id,message.type]);},
		async connectDBus(){
			const peer={closed:false,calls:[],
				async busCall(member,signature,values){peer.calls.push(member);return [1];},
				onMessage(){return()=>{};},onSignal(){return()=>{};},close(){peer.closed=true;},
			};
			peers.push(peer);return peer;
		},
		readDBusBody:()=>[],
	};
	const registry=new NativePortRegistry([{id:'mousepad',replaces:['mousepad'],busNames:[],startup:'on-demand',instancePolicy:'per-launch',view:()=>{},start:()=>assert.fail('GUI registration'),cli:{names:['mousepad'],run}}]);
	return {runtime:new NativePortRuntime(registry,'?native-mousepad=1',adapter),adapter,events,peers};
}

test('a CLI process maps several windows with their own ids, titles, messages and close requests',async()=>{
	const quit=deferred(),received=[],closes=[];
	let windows;
	const {runtime,events}=fixture(async(io,_services,view)=>{
		const one=await view.openWindow({title:'Untitled 1'},m=>{received.push(['one',m.type]);},g=>{closes.push(['one',g?.width]);});
		const two=await view.openWindow({title:'Untitled 2'},m=>{received.push(['two',m.type]);},()=>{closes.push(['two']);two.close();});
		windows={one,two};
		await one.setTitle('*Untitled 1 - Mousepad');
		one.send('hello');
		await quit.promise;
		return {code:0};
	});
	const running=runtime.runCli(cliIo(50));
	while(!windows)await new Promise(r=>setTimeout(r,1));
	assert.equal(windows.one.id,'cli:50:1');assert.equal(windows.two.id,'cli:50:2');
	await runtime.receive('cli:50:2',{type:'key'});
	await runtime.receive('cli:50:1',{type:'click'});
	// the application keeps window one open: close only notifies it
	await runtime.viewClosed('cli:50:1',{width:640,height:480,maximized:false,fullscreen:false});
	await runtime.viewClosed('cli:50:2');
	await runtime.receive('cli:50:2',{type:'stale'});
	quit.resolve();
	assert.deepEqual(await running,{code:0});
	assert.deepEqual(received,[['two','key'],['one','click']]);
	assert.deepEqual(closes,[['one',640],['two']]);
	assert.deepEqual(events,[
		['open','cli:50:1','Untitled 1','mousepad',50],['open','cli:50:2','Untitled 2','mousepad',50],
		['title','cli:50:1','*Untitled 1 - Mousepad'],['send','cli:50:1','hello'],
		['close','cli:50:2'],['close','cli:50:1'],
	]);
	await assert.rejects(windows.one.setTitle('x'),/closed/);
	await runtime.dispose();
});

test('process bus connections close with the invocation, also on abort',async()=>{
	for(const mode of ['return','abort']){
		const controller=new AbortController(),opened=deferred();
		const {runtime,peers}=fixture(async(io,_services,view,process)=>{
			const a=await process.connectBus(),b=await process.connectBus();
			b.dispose();
			opened.resolve();
			if(mode==='abort')await new Promise(()=>{});
			assert.ok(view);
			return {code:4};
		});
		const running=runtime.runCli(cliIo(51,controller.signal)).then(v=>({v}),e=>({e}));
		await opened.promise;
		if(mode==='abort')controller.abort(Error('SIGTERM'));
		const result=await running;
		if(mode==='return')assert.deepEqual(result.v,{code:4});else assert.match(String(result.e),/SIGTERM/);
		assert.equal(peers.length,2);
		assert.ok(peers.every(peer=>peer.closed),mode);
		assert.ok(peers.every(peer=>peer.calls[0]==='AddMatch'));
		await runtime.dispose();
	}
});

test('without a display a CLI process still gets its own bus',async()=>{
	const {runtime,adapter,peers}=fixture(async(io,_services,view,process)=>{
		assert.equal(view,undefined);
		await process.connectBus();
		return {code:2};
	});
	adapter.cliDisplayAvailable=false;
	assert.deepEqual(await runtime.runCli(cliIo(52)),{code:2});
	assert.equal(peers.length,1);assert.ok(peers[0].closed);
	await runtime.dispose();
});
