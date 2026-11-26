import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Worker} from 'node:worker_threads';
import {readFileSync,existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {ProcKernel,createKernelDbusFdBroker} from '../www/proc-kernel.mjs';
import {KernelFs,OP} from '../www/kernel-fs.mjs';
import {startKernelWorker} from '../www/kernel-page.mjs';

const delay=()=>new Promise(resolve=>setTimeout(resolve,5));
async function until(predicate){
	for(let i=0;i<300;i++){const value=predicate();if(value)return value;await delay();}
	throw Error('state did not converge');
}
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
function fixture(){
	const peers=[],mints=[],released=[],identities=[];
	let next=0;
	const load=async()=> (_fs,pid)=>{
		const pending=new Map();let closed=false;
		const identity={pid,claimGrant(token){if(!pending.has(token)||closed)throw Error('Unknown grant');const lease=pending.get(token);pending.delete(token);return lease;}};
		const close=()=>{if(closed)return;closed=true;for(const lease of pending.values())lease.release();pending.clear();};
		identities.push({identity,pending,close});
		return {identity,close,async mint(handles){
			if(closed)throw Error('closed');
			mints.push({pid,handles});
			return handles.map(h=>{const token='grant-'+(++next);pending.set(token,{release:()=>released.push([pid,h])});return token;});
		}};
	};
	const router={connect(name,{guestIdentity}){
		assert.equal(name,'system');
		const {port1,port2}=new MessageChannel(),messages=[];
		port2.onmessage=({data})=>messages.push(data);
		peers.push({port:port2,identity:guestIdentity,messages});return port1;
	}};
	return {router,load,peers,mints,released,identities,close(){for(const p of peers)p.port.close();}};
}

test('grant contexts are scoped to actual PID and independent connection, including discard and shutdown',async()=>{
	const f=fixture(),broker=createKernelDbusFdBroker({},f.router,f.load);
	const a=await broker.open(17),b=await broker.open(18),c=await broker.open(17);
	try{
		assert.notEqual(a.key,c.key);assert.equal(f.peers[0].identity.pid,17);
		await assert.rejects(broker.mint(18,a.key,[42]),/Unknown/);
		const [token]=await broker.mint(17,a.key,[42]);
		assert.throws(()=>f.peers[1].identity.claimGrant(token),/Unknown/);
		assert.throws(()=>f.peers[2].identity.claimGrant(token),/Unknown/);
		broker.discard(18,a.key,[token]);broker.close(18,a.key);
		assert.equal(f.released.length,0);
		broker.discard(17,a.key,[token]);assert.deepEqual(f.released,[[17,42]]);
		await broker.mint(18,b.key,[43]);await broker.mint(17,c.key,[44]);
		broker.close(18,b.key);assert.deepEqual(f.released,[[17,42],[18,43]]);
		await assert.rejects(broker.mint(18,b.key,[43]),/Unknown/);
		broker.closeAll();assert.deepEqual(f.released,[[17,42],[18,43],[17,44]]);
		await assert.rejects(broker.open(17),/closed/);
	}finally{for(const x of [a,b,c])x.port.close();broker.closeAll();f.close();}
});

test('kernel system relay ACK follows mint and ordered frame; cancellation and close reject late transfer',async()=>{
	const f=fixture(),broker=createKernelDbusFdBroker({},f.router,f.load);
	const logs=[],kernel=new ProcKernel({programs:{},log:m=>logs.push(m),dbusFdBroker:broker});
	const replies=[],proc=kernel.newProc({pid:31,worker:{postMessage:m=>replies.push(m)}});
	const state=()=>new Int32Array(new SharedArrayBuffer(4));
	try{
		kernel.dbusConnect(proc,{id:2,bus:'system',fd:9,pid:999});
		await until(()=>replies.length);
		assert.deepEqual(replies,[{type:'dbus-relay',id:2}]);
		kernel.onMessage(proc,{type:'dbus-output',id:2,bytes:Uint8Array.of(1)});
		const ack=state(),mint=deferred(),originalMint=broker.mint.bind(broker);
		broker.mint=async(...args)=>{await mint.promise;return originalMint(...args);};
		const operation=kernel.dbusOutputWithFds(proc,{id:2,pid:999,ack:ack.buffer,handles:[91],bytes:Uint8Array.of(2)});
		await until(()=>f.peers[0].messages.length===1);assert.equal(Atomics.load(ack,0),0);
		mint.resolve();await operation;assert.equal(Atomics.load(ack,0),2);
		kernel.onMessage(proc,{type:'dbus-output',id:2,bytes:Uint8Array.of(3)});
		await until(()=>f.peers[0].messages.length===3);
		const [a,b,c]=f.peers[0].messages;
		assert.deepEqual([...new Uint8Array(a)],[1]);assert.deepEqual([...new Uint8Array(b.bytes)],[2]);assert.deepEqual([...new Uint8Array(c)],[3]);
		assert.deepEqual(f.mints,[{pid:31,handles:[91]}]);
		const lease=f.peers[0].identity.claimGrant(b.grants[0]);
		const bad=state();await kernel.dbusOutputWithFds(proc,{id:3,ack:bad.buffer,handles:[91],bytes:Uint8Array.of(4)});assert.equal(Atomics.load(bad,0),-1);
		const invalid=state();await kernel.dbusOutputWithFds(proc,{id:2,ack:invalid.buffer,handles:[-1],bytes:Uint8Array.of(4)});assert.equal(Atomics.load(invalid,0),-1);
		const pending=deferred();broker.mint=async(...args)=>{await pending.promise;return originalMint(...args);};
		const cancelled=state(),late=kernel.dbusOutputWithFds(proc,{id:2,ack:cancelled.buffer,handles:[92],bytes:Uint8Array.of(4)});
		Atomics.store(cancelled,0,-2);pending.resolve();await late;
		assert.equal(Atomics.load(cancelled,0),-2);assert.deepEqual(f.released,[[31,92]]);
		const closeRace=deferred();broker.mint=async(...args)=>{await closeRace.promise;return originalMint(...args);};
		const closing=state(),inFlight=kernel.dbusOutputWithFds(proc,{id:2,ack:closing.buffer,handles:[93],bytes:Uint8Array.of(5)});
		kernel.onMessage(proc,{type:'dbus-eof',id:2});closeRace.resolve();await inFlight;
		assert.equal(Atomics.load(closing,0),-1);assert.equal(proc.dbusFds.size,0);
		await until(()=>f.peers[0].messages.length===4);assert.equal(f.peers[0].messages[3],'eof');
		assert.deepEqual(f.released,[[31,92]]);lease.release();assert.deepEqual(f.released,[[31,92],[31,91]]);
	}finally{kernel.closeSystemDbusAll(proc);broker.closeAll();f.close();}
});

test('actual process Worker maps local descriptors, synchronizes shared offsets and waits for ACK', {timeout:10000},async()=>{
	const source=readFileSync(new URL('../www/proc-worker.js',import.meta.url),'utf8');
	const worker=new Worker(`
		const {parentPort,workerData}=require('node:worker_threads');
		let config;
		global.self={location:{href:'file:///tmp/proc-worker.js'},Test(init){
			config=init;
			const regular={kh:101,node:{mode:0o100600}},mod={ENV:{},FS:{streams:{7:regular,8:regular,9:{kh:102,node:{mode:0o10600}}}},vibeosFiles:{unlocal:h=>parentPort.postMessage({type:'unlocal',h})}};
			init.preRun[0](mod);
			init.dbusWasm.connect('system',1,5);init.dbusWasm.output(1,Uint8Array.of(1));
			return Promise.resolve();
		}};
		global.postMessage=(message,transfer)=>parentPort.postMessage(message,transfer);
		global.importScripts=()=>{};
		eval(workerData);
		parentPort.on('message',data=>{
			if(data.type==='export'){
				const code=config.dbusWasm.outputWithFds(1,Uint8Array.of(2),data.fds);
				parentPort.postMessage({type:'export-result',code});
				if(code===0)config.dbusWasm.output(1,Uint8Array.of(3));
			}else self.onmessage({data});
		});
	`,{eval:true,workerData:source});
	const messages=[];worker.on('message',m=>messages.push(m));
	try{
		worker.postMessage({script:'fake.js',factory:'Test',pid:42,argv:['fake'],env:{},systemBusFds:true});
		await until(()=>messages.find(m=>m.type==='dbus-connect'));
		worker.postMessage({type:'dbus-relay',id:1});
		await until(()=>messages.find(m=>m.type==='dbus-output'));
		worker.postMessage({type:'export',fds:[7,9]});
		await until(()=>messages.find(m=>m.type==='export-result'));
		assert.equal(messages.find(m=>m.type==='export-result').code,-1);
		assert.ok(!messages.some(m=>m.type==='dbus-output-with-fds'));
		worker.postMessage({type:'export',fds:[7,8]});
		const fd=await until(()=>messages.find(m=>m.type==='dbus-output-with-fds'));
		assert.deepEqual(fd.handles,[101,101]);assert.deepEqual([...fd.bytes],[2]);
		assert.deepEqual(messages.filter(m=>m.type==='unlocal'),[{type:'unlocal',h:101}]);
		await delay();assert.equal(messages.filter(m=>m.type==='export-result').length,1);
		const ack=new Int32Array(fd.ack);Atomics.store(ack,0,2);Atomics.notify(ack,0);
		await until(()=>messages.filter(m=>m.type==='dbus-output').length===2);
		assert.equal(messages.filter(m=>m.type==='export-result').at(-1).code,0);
		assert.deepEqual(messages.filter(m=>m.type==='dbus-output').map(m=>[...m.bytes]),[[1],[3]]);
	}finally{await worker.terminate();}
});

test('real process-kernel Worker RPC owns the page grant context and cleans it on reap', {timeout:10000},async()=>{
	const f=fixture(),spawned=[],logs=[];
	let thread;
	const workerFactory=(url,opts)=>{
		if(opts?.name!=='vibeos-kernel')return {postMessage(init,transfer){this.init=structuredClone(init,{transfer});spawned.push(this);},terminate(){this.init?.kernelPort.close();}};
		thread=new Worker(`const {parentPort,workerData}=require('node:worker_threads');global.self={postMessage:(m,t)=>parentPort.postMessage(m,t),close:()=>parentPort.close()};import(workerData).then(()=>parentPort.on('message',data=>self.onmessage({data}))); `,{eval:true,workerData:new URL('../www/kernel-worker.mjs',import.meta.url).href});
		const wrapper={postMessage:(m,t)=>thread.postMessage(m,t),terminate:()=>thread.terminate()};
		thread.on('message',data=>wrapper.onmessage?.({data}));thread.on('error',error=>wrapper.onerror?.(error));return wrapper;
	};
	const fs=new KernelFs();await fs.start();
	const facade=await startKernelWorker({programs:{probe:{script:'probe.js',factory:'Probe'}},rootfs:{buffer:new SharedArrayBuffer(8),index:{files:[]}},fs,log:m=>logs.push(m),dbusRouter:f.router,systemBusFds:true,loadFdGrants:f.load,system:{}},{workerFactory});
	try{
		const pid=facade.spawnPage({program:'probe',path:'/bin/probe',argv:['probe'],envp:[],cwd:'/'});
		const p=await until(()=>spawned.find(p=>p.init.pid===pid));
		assert.equal(p.init.systemBusFds,true);
		const port=p.init.kernelPort;
		const replies=[];port.onmessage=({data})=>replies.push(data);
		port.postMessage({type:'dbus-connect',bus:'system',id:3,fd:9,pid:999});
		await until(()=>replies.some(m=>m.type==='dbus-relay'));
		port.postMessage({type:'dbus-output',id:3,bytes:Uint8Array.of(1)});
		const ack=new Int32Array(new SharedArrayBuffer(4));
		port.postMessage({type:'dbus-output-with-fds',id:3,pid:999,handles:[11],bytes:Uint8Array.of(2),ack:ack.buffer});
		await until(()=>Atomics.load(ack,0)!==0);
		assert.equal(Atomics.load(ack,0),2);assert.deepEqual(f.mints,[{pid,handles:[11]}]);
		await until(()=>f.peers[0].messages.length===2);
		assert.deepEqual([...new Uint8Array(f.peers[0].messages[1].bytes)],[2]);
		port.postMessage({type:'proc-exit',code:0});assert.equal(await facade.exited(pid),0);
		await until(()=>f.released.length===1);
		assert.deepEqual(f.released,[[pid,11]]);
		assert.ok(logs.every(l=>!l.includes('FAIL')),logs.join('\n'));
	}finally{facade.close();f.close();await thread.terminate();}
});

// The bus owner supplies the actual implementation at integration time.
// Isolated kernel branches can run it explicitly with VIBEOS_DBUS_GRANTS_MODULE.
const defaultModule=new URL('../../dbus-wasm/dbus-fd-grants.mjs',import.meta.url);
const grantsModule=process.env.VIBEOS_DBUS_GRANTS_MODULE?pathToFileURL(process.env.VIBEOS_DBUS_GRANTS_MODULE):defaultModule;
test('real guest ADOPT grant survives process exit, rename, unlink and replacement',{skip:existsSync(grantsModule)?false:'bus-owner grant module not yet merged'},async()=>{
	const {createGuestFdGrants}=await import(grantsModule.href);
	const fs=new KernelFs();await fs.start();
	const f=fixture(),broker=createKernelDbusFdBroker(fs,f.router,async()=>createGuestFdGrants);
	const pid=75,path='/tmp/loop.img',original=new Uint8Array(8192).fill(13);
	fs.page('write',path,original);
	const ino=fs.page('stat',path).ino,h=fs.run(pid,OP.OPEN,0,2,{ino}).value;
	const a=await broker.open(pid),b=await broker.open(pid+1);
	try{
		await assert.rejects(broker.mint(pid+1,b.key,[h]),{errno:8});
		const [token]=await broker.mint(pid,a.key,[h]);
		assert.throws(()=>f.peers[1].identity.claimGrant(token),/Unknown/);
		const lease=f.peers[0].identity.claimGrant(token);
		assert.throws(()=>f.peers[0].identity.claimGrant(token),/Unknown/);
		broker.close(pid,a.key);fs.releaseAll(pid);
		fs.page('rename',path,path+'.old');fs.page('unlink',path+'.old');fs.page('write',path,new Uint8Array(8192).fill(21));
		assert.deepEqual(await lease.backing.read(0,8192),original);
		await lease.backing.write(512,Uint8Array.of(1,2,3,4));
		assert.deepEqual(await lease.backing.read(512,4),Uint8Array.of(1,2,3,4));
		assert.ok(fs.page('read',path).every(x=>x===21));
		lease.release();assert.equal(fs.handles.has(h),false);assert.equal(fs.inodes.has(ino),false);
	}finally{a.port.close();b.port.close();broker.closeAll();f.close();}
});
