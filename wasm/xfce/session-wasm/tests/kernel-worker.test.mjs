import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { startKernelWorker } from '../www/kernel-page.mjs';

test('Worker kernel facade runs real ProcKernel and preserves page and host spawn, ICE, bus and exit', {timeout:10000}, async ()=>{
	const spawned=[];
	const logs=[];
	const released=[];
	const hostProcs=[];
	const busPorts=[];
	const realWorkerUrl=new URL('../www/kernel-worker.mjs',import.meta.url).href;
	let worker;
	const fake=()=>{
		const proc={terminate(){this.terminated=true;this.init?.kernelPort.close();}};
		proc.postMessage=(message,transfer)=>{
			proc.init=structuredClone(message,{transfer});
			spawned.push(proc);
		};
		return proc;
	};
	const workerFactory=(url,opts)=>{
		if(opts?.name!=='vibeos-kernel')return fake();
		worker=new Worker(`
			const { parentPort,workerData } = require('node:worker_threads');
			globalThis.self={postMessage:(msg,transfer)=>parentPort.postMessage(msg,transfer),close:()=>parentPort.close()};
			import(workerData).then(()=>parentPort.on('message',data=>self.onmessage({data}))).catch(error=>{throw error;});
		`,{eval:true,workerData:realWorkerUrl});
		const wrapper={postMessage:(msg,transfer)=>worker.postMessage(msg,transfer),terminate:()=>worker.terminate()};
		worker.on('message',data=>wrapper.onmessage?.({data}));
		worker.on('error',error=>wrapper.onerror?.(error));
		return wrapper;
	};
	let pid=100;
	let pick;
	const facade=await startKernelWorker({
		programs:{test:{script:'test.js',factory:'Test'},gui:{script:'test.js',factory:'Test',display:true},host:{host:true,runtimes:{host:'wasm'}}},
		log:text=>logs.push(text),
		rootfs:{buffer:new SharedArrayBuffer(16),index:{files:[]}},
		fs:{genBuffer:new SharedArrayBuffer(4),mounts:()=>[],hold:()=>true,releaseAll:p=>released.push(p),request:()=>({value:42})},
		dbusRouter:{connectDirect() {
			const {port1,port2}=new MessageChannel();
			busPorts.push(port2);
			port2.onmessage=({data})=>port2.postMessage(data);
			return {key:1,port:port1};
		},disconnect(){}},
		system:{bootTime:Date.now(),display:()=>({width:800,height:600}),hostProcesses:()=>[{pid:88,ppid:0,pgid:88,argv:['dsh','-i'],execPath:'/bin/dsh',startTime:1,runtime:'js'}],hostSignal:()=>false},
		host:{spawn(proc,init){hostProcs.push({proc,init});},signal(){},reaped(){}},
		allocPid:()=>++pid,
		pthreadUrl:'pthread-port.js'
	},{workerFactory,shellApi:()=>({pickWindow(signal){
		return new Promise(resolve=>{
			pick={signal,resolve};
			signal.addEventListener('abort',()=>resolve(0),{once:true});
		});
	}}),spawnDisplay(name,init,relay){
		const p=fake();
		p.onmessage=({data})=>{if(data.type==='exit')p.terminate();else relay(data);};
		p.postMessage(init,[init.kernelPort]);
		return {worker:p};
	}});
	const until=async (predicate)=>{
		for(let i=0;i<200;i++){
			const result=predicate();
			if(result)return result;
			await new Promise(resolve=>setTimeout(resolve,5));
		}
		throw new Error('state did not converge: '+logs.join('\n'));
	};
	const spec=program=>({program,path:'/bin/'+program,argv:[program],envp:[],cwd:'/'});
	try {
		const read=async(path,caller=0)=>new TextDecoder().decode(await facade.readProc('read',path,caller));
		const exited=[];
		const task=await facade.registerPageProcess({argv:['xfce4-taskmanager'],path:'/usr/bin/xfce4-taskmanager',runtime:'js'},{onExit:(code,signal)=>exited.push([code,signal])});
		assert.ok(task > 100);
		assert.equal(facade.procs.get(task).runtime,'js');
		const picked=facade.pickWindow(task);
		await until(()=>pick);
		pick.resolve(task);
		assert.equal(await picked,task);
		pick=undefined;
		const cancel=new AbortController();
		const pending=facade.pickWindow(task,cancel.signal);
		await until(()=>pick);
		cancel.abort();
		assert.equal(await pending,0);
		assert.equal(pick.signal.aborted,true);
		pick=undefined;
		assert.equal(await facade.setPriority(task,5,task),0);
		assert.equal(await facade.getPriority(task,task),25);
		assert.equal(await facade.setPriority(task,0,task),-2);
		assert.equal(facade.procs.get(task).nice,5);
		assert.match(await read('/proc/self/status',task),/^VibeosRuntime:\tjs$/m);
		assert.equal(await read('/proc/'+task+'/comm'),'xfce4-taskmanag\n');
		assert.equal(await read('/proc/'+task+'/cmdline'),'xfce4-taskmanager\0');
		assert.match(await read('/proc/'+task+'/stat'),/^\d+ \(xfce4-taskmanag\)/);
		assert.equal(await facade.readProc('readlink','/proc/'+task+'/exe'),'/usr/bin/xfce4-taskmanager');
		assert.match(await read('/proc/88/status'),/^VibeosRuntime:\tjs$/m);
		assert.equal(await facade.setPageProcessSignalDisposition(task,13,'ignore'),0);
		assert.equal(await facade.killAcknowledged(task,13),0);
		assert.equal(await facade.writePageProcess(task,1,new TextEncoder().encode('boot stream\n')),12);
		await until(()=>logs.includes('xfce4-taskmanager['+task+']: boot stream'));
		assert.equal(await facade.killAcknowledged(task,15),0);
		assert.equal(await facade.exited(task),15);
		assert.deepEqual(exited,[[0,15]]);
		assert.equal(await facade.unregisterPageProcess(task),false);
		await assert.rejects(read('/proc/'+task+'/status'),/errno 44/);
		const lines=[];
		const first=facade.spawnPage(spec('test'),{onOutput:(fd,text)=>lines.push({fd,text})});
		assert.equal(first,102);
		assert.equal(facade.procs.get(first).runtime,'wasm');
		assert.match(await read('/proc/'+first+'/status'),/^VibeosRuntime:\twasm$/m);
		assert.equal(facade.procs.get(first).name,'test');
		const p=await until(()=>spawned.find(p=>p.init.pid===first));
		const port=p.init.kernelPort;
		port.postMessage({type:'output',fd:1,text:'hello'});
		await until(()=>lines.length===1);
		assert.deepEqual(lines,[{fd:1,text:'hello'}]);
		const memory=new WebAssembly.Memory({initial:1,maximum:1,shared:true});
		const header=new Int32Array(memory.buffer,0,8);
		header[4]=4096;
		port.postMessage({type:'inbox',memory,ptr:0,cap:4096});
		await until(()=>facade.procs.get(first).inbox);
		let accepted;
		const off=await facade.listenNativeIce('/tmp/.ICE-wasm/test',info=>accepted=info);
		port.postMessage({type:'ice-connect',path:'/tmp/.ICE-wasm/test',id:19,fd:8});
		await until(()=>accepted);
		assert.equal(accepted.pid,first);
		accepted.port.postMessage({type:'data',bytes:Uint8Array.of(7)});
		await until(()=>Atomics.load(header,1)>0);
		assert.deepEqual([...new Uint32Array(memory.buffer,32,4)],[1,8,0,1]);
		assert.equal(new Uint8Array(memory.buffer)[48],7);
		off();
		accepted.port.close();
		const dbus=new Promise(resolve=>{port.onmessage=({data})=>{if(data.type==='dbus-port')resolve(data.port);};});
		port.postMessage({type:'dbus-connect',bus:'session',id:2,fd:9});
		const direct=await dbus;
		const reply=new Promise(resolve=>{direct.onmessage=({data})=>resolve(data);});
		direct.postMessage('bus data');
		assert.equal(await reply,'bus data');
		direct.close();
		port.postMessage({type:'proc-exit',code:3});
		assert.equal(await facade.exited(first),3<<8);
		await until(()=>p.terminated && released.includes(first));
		const gui=facade.spawnPage(spec('gui'));
		const gp=await until(()=>spawned.find(p=>p.init.pid===gui));
		assert.ok(facade.procs.get(gui).displayClient);
		assert.equal(facade.kill(gui,9),0);
		assert.equal(await facade.exited(gui),9);
		await until(()=>gp.terminated);
		const hp=facade.spawnPage(spec('host'));
		const entry=await until(()=>hostProcs.find(h=>h.proc.pid===hp));
		assert.equal(entry.proc,facade.procs.get(hp));
		assert.match(await read('/proc/'+hp+'/status'),/^VibeosRuntime:\twasm$/m);
		assert.deepEqual((await facade.hostCall(entry.proc,{op:19})).value,0);
		facade.hostExit(entry.proc,0);
		assert.equal(await facade.exited(hp),0);
		await facade.setCliHost({metadata:[{cliNames:['test']}],route:argv=>argv.includes('--cli')?'cli':'wasm',startCli(init,port){
			assert.equal(facade.procs.get(init.pid).runtime,'js');
			assert.equal(init.version,1);
			port.onmessage=({data})=>{
				if(data.type==='reply'){assert.equal(data.value,4);port.postMessage({type:'exit',code:5});}
				if(data.type==='reaped')port.close();
			};
			port.postMessage({type:'request',id:1,op:'write',fd:1,bytes:new Uint8Array([97,98,99,10])});
		}});
		const cliLines=[];
		const cliPid=facade.spawnPage({...spec('test'),argv:['test','--cli']},{onOutput:(fd,text)=>cliLines.push(text)});
		assert.equal(await facade.waitForExit(cliPid),5<<8);
		assert.deepEqual(cliLines,['abc']);
		assert.equal(facade.procs.get(cliPid).runtime,'js');
		assert.ok(!spawned.some(p=>p.init.pid===cliPid));
		const captured=await facade.spawnCapture({...spec('test'),argv:['test','--cli']});
		assert.deepEqual(captured,{stdout:new Uint8Array([97,98,99,10]),stderr:new Uint8Array(),status:5<<8});
		assert.equal(facade.kill(9999,9),-71);
		assert.ok(logs.every(l=>!l.includes('FAIL')),logs.join('\n'));
	} finally {
		facade.close();
		for(const p of busPorts)p.close();
		await worker.terminate();
	}
});
