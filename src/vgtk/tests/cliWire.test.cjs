const {test}=require('node:test');
const assert=require('node:assert/strict');
const {MessageChannel}=require('node:worker_threads');
const {startCliWire}=require('../../../.parity/vgtk-tests/platform/cliWire.js');
const init={version:1,pid:88,ppid:1,pgid:88,sid:88,argv:['native','arg'],cwd:'/tmp',env:{HOME:'/home/guest'},fds:[{fd:0,isatty:true,terminalSize:{rows:24,columns:80}},{fd:1,isatty:false},{fd:2,isatty:false}]};
const setup=fn=>{
	const {port1,port2}=new MessageChannel();
	let finish;const finished=new Promise(resolve=>finish=resolve);
	const errors=[];const stop=startCliWire(init,port1,fn,finish,e=>errors.push(e));
	const inbox=[],waiters=[];
	port2.on('message',msg=>{const w=waiters.shift();if(w)w(msg);else inbox.push(msg);});
	return {port2,finished,errors,next:()=>inbox.length?Promise.resolve(inbox.shift()):new Promise(resolve=>waiters.push(resolve)),close(){stop();port2.close();}};
};
test('CLI reads bytes, writes partial results without detaching caller data, and reports code once',async()=>{
	const source=new Uint8Array([1,2,3,4]);
	const f=setup(async io=>{
		assert.equal(io.pid,88);assert.equal(io.isatty(0),true);assert.equal(io.isatty(1),false);
		assert.deepEqual(io.terminalSize(0),{rows:24,columns:80});
		const input=[];for await(const bytes of io.stdin)input.push(...bytes);
		assert.deepEqual(input,[10,11]);await io.stdout(source);await io.stderr(new Uint8Array([9]));return {code:7};
	});
	try{
		let msg=await f.next();assert.equal(msg.op,'read');assert.equal(msg.id,1);
		f.port2.postMessage({type:'reply',id:msg.id,value:2,bytes:new Uint8Array([10,11])});
		msg=await f.next();f.port2.postMessage({type:'reply',id:msg.id,value:0});
		msg=await f.next();assert.equal(msg.fd,1);assert.deepEqual(msg.bytes,source);f.port2.postMessage({type:'reply',id:msg.id,value:2});
		msg=await f.next();assert.deepEqual([...msg.bytes],[3,4]);f.port2.postMessage({type:'reply',id:msg.id,value:2});
		msg=await f.next();assert.equal(msg.fd,2);f.port2.postMessage({type:'reply',id:msg.id,value:1});
		assert.deepEqual(await f.next(),{type:'exit',code:7});assert.deepEqual([...source],[1,2,3,4]);
		f.port2.postMessage({type:'reaped'});await f.finished;assert.deepEqual(f.errors,[]);
	}finally{f.close();}
});
test('CLI acknowledges disposition, updates terminal size before signal callback, preserves errno and cancels stdin',async()=>{
	const f=setup(async io=>{
		let observed;io.onSignal(signal=>{observed=[signal,io.terminalSize(0)];});
		await io.setSignalDisposition(28,'catch');
		const iterator=io.stdin[Symbol.asyncIterator](),waiting=iterator.next();
		await new Promise(resolve=>setTimeout(resolve,0));await iterator.return();assert.equal((await waiting).done,true);
		await assert.rejects(io.ioctl(0,1,0),{errno:28,code:'EINVAL'});
		assert.deepEqual(observed,[28,{rows:40,columns:100}]);return {signal:15};
	});
	try{
		let msg=await f.next();assert.equal(msg.op,'sigaction');f.port2.postMessage({type:'reply',id:msg.id,value:0});
		msg=await f.next();assert.equal(msg.op,'read');const id=msg.id;
		f.port2.postMessage({type:'signal',signal:28,terminalSizes:[{fd:0,rows:40,columns:100}]});
		assert.deepEqual(await f.next(),{type:'cancel',id});
		f.port2.postMessage({type:'reply',id,value:-27});
		msg=await f.next();assert.equal(msg.op,'ioctl');f.port2.postMessage({type:'reply',id:msg.id,value:-28});
		assert.deepEqual(await f.next(),{type:'exit',signal:15});
		f.port2.postMessage({type:'reaped'});await f.finished;assert.deepEqual(f.errors,[]);
	}finally{f.close();}
});
test('kernel abort rejects blocking IO without an invented second exit',async()=>{
	let aborted=false;
	const f=setup(async io=>{
		io.signal.addEventListener('abort',()=>aborted=true);
		await io.read(0,10);return {code:0};
	});
	try{
		assert.equal((await f.next()).op,'read');f.port2.postMessage({type:'abort',signal:9,reason:'killed'});await f.finished;
		assert.equal(aborted,true);assert.deepEqual(f.errors,[]);
	}finally{f.close();}
});
