import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ProcKernel} from '../www/proc-kernel.mjs';
import {IOC} from '../www/kernel-tty.mjs';

const next=port=>new Promise(resolve=>port.onmessage=({data})=>resolve(data));
const req=(port,id,op,fields={})=>{
	const answer=next(port);
	port.postMessage({type:'request',id,op,...fields});
	return answer;
};
test('CLI wire v1 inherits real descriptors, cancels reads and reaps the same PID', {timeout:5000}, async()=>{
	const starts=[];
	const kernel=new ProcKernel({programs:{cli:{script:'never.js'}},log:()=>{},workerFactory:()=>{throw Error('unexpected wasm fallback');}});
	kernel.setCliHost({metadata:[{cliNames:['cli']}],route:()=> 'cli',startCli(init,port){starts.push({init,port});}});
	const input=kernel.openPipe({}),output=[];
	const out=kernel.openPipe({onData:bytes=>output.push(...bytes)});
	const pid=kernel.spawn({path:'/bin/cli',argv:['cli','x'],envp:['HOME=/tmp'],cwd:'/tmp',fds:[{fd:0,id:input.r,flags:0},{fd:1,id:out.w,flags:1},{fd:2,id:out.w,flags:1}]});
	const {init,port}=starts[0];
	try {
		assert.equal(init.pid,pid);
		assert.equal(init.version,1);
		assert.equal(kernel.procs.get(pid).runtime,'js');
		assert.deepEqual(init.fds.map(d=>d.isatty),[false,false,false]);
		assert.equal((await req(port,1,'read',{fd:7,max:9})).value,-8);
		assert.equal((await req(port,2,'read',{fd:0,max:9,nonblock:true})).value,-6);
		const read=req(port,3,'read',{fd:0,max:9});
		kernel.pageWrite(input.w,Uint8Array.of(1,2,3));
		assert.deepEqual(await read,{type:'reply',id:3,value:3,bytes:Uint8Array.of(1,2,3)});
		const blocked=req(port,4,'read',{fd:0,max:9});
		port.postMessage({type:'cancel',id:4});
		assert.equal((await blocked).value,-27);
		assert.equal((await req(port,5,'close',{fd:1})).value,0);
		assert.equal((await req(port,6,'write',{fd:2,bytes:Uint8Array.of(0,255,7)})).value,3);
		assert.deepEqual(output,[0,255,7]);
		assert.equal((await req(port,7,'sigaction',{signal:9,disposition:'catch'})).value,-28);
		assert.equal((await req(port,8,'sigaction',{signal:2,disposition:'catch'})).value,0);
		const caught=next(port);kernel.kill(pid,2);
		assert.deepEqual(await caught,{type:'signal',signal:2});
		const waiting=kernel.waitForExit(pid),reaped=next(port);
		port.postMessage({type:'exit',code:7});
		assert.equal(await waiting,7<<8);
		assert.deepEqual(await reaped,{type:'reaped'});
		assert.equal(await kernel.waitForExit(pid),7<<8);
		assert.equal(kernel.events.filter(e=>e.kind==='exit'&&e.pid===pid).length,1);
	} finally {port.close();for(const id of [input.r,input.w,out.r,out.w])kernel.pageClose(id);}
});
test('CLI SIGWINCH metadata and default SIGKILL abort use the real PTY', {timeout:5000}, async()=>{
	let start;
	const k=new ProcKernel({programs:{cli:{}},log:()=>{}});
	k.setCliHost({metadata:[{cliNames:['cli']}],route:()=> 'cli',startCli(init,port){start={init,port};}});
	const pty=k.openpt(),slave=k.openSlave(k.page,pty,0o402);
	const pid=k.spawn({path:'/bin/cli',argv:['cli'],envp:[],fds:[{fd:0,id:slave,flags:2},{fd:1,id:slave,flags:2}]});
	const {init,port}=start;
	try {
		k.acquireCtty(k.procs.get(pid),pty);
		assert.deepEqual(init.fds[0].terminalSize,{rows:24,columns:80});
		assert.equal((await req(port,1,'sigaction',{signal:28,disposition:'catch'})).value,0);
		const changed=next(port);
		k.pageIoctl(pty.m.id,IOC.TIOCSWINSZ,0,new Uint8Array(new Uint16Array([40,100,0,0]).buffer));
		assert.deepEqual(await changed,{type:'signal',signal:28,terminalSizes:[{fd:0,rows:40,columns:100},{fd:1,rows:40,columns:100}]});
		const killed=next(port);k.kill(pid,9);
		assert.equal(await k.waitForExit(pid),9);
		assert.equal((await killed).type,'abort');
	} finally {port.close();k.pageClose(slave);k.pageClose(pty.m.id);}
});
test('disabled or nonmatching CLI route retains WASM; native start failure does not fall back', async()=>{
	let n=0;
	const k=new ProcKernel({programs:{cli:{script:'test.js'}},log:()=>{},workerFactory:()=>({postMessage(){n++;},terminate(){}})});
	k.setCliHost({metadata:[{cliNames:['cli']}],route:argv=>argv.includes('--native')?'cli':'wasm',startCli(){throw Error('failed');}});
	const wasm=k.spawn({path:'/bin/cli',argv:['cli'],envp:[]});
	assert.equal(k.procs.get(wasm).runtime,'wasm');
	const native=k.spawn({path:'/bin/cli',argv:['cli','--native'],envp:[]});
	assert.equal(await k.waitForExit(native),127<<8);
	assert.equal(n,1);
	k.kill(wasm,9);
});
