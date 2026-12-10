// The page keeps its synchronous session API and owns the bridges to the
// desktop. Process state and pty diagnostics are read-only mirrors; the
// kernel Worker is the sole owner of signals, descriptors and ICE streams.
import { ProcKernel, createKernelDbusFdBroker } from './proc-kernel.mjs';
import { E, transcriptCap } from './kernel-tty.mjs';
import { createKernelRpc, rpcTransfer } from './kernel-host-rpc.mjs';
import { createPageWorkerBroker } from './kernel-worker-broker.mjs';
import { createPageIceClient } from './kernel-ice-rpc.mjs';

export async function startKernelWorker(options, {
	workerFactory = (url,opts)=>new Worker(url,opts),
	spawnDisplay, shellApi = ()=>null
} = {}) {
	const { programs, log, fs, rootfs, host, allocPid, dbusRouter, system, pthreadUrl } = options;
	const workerUrl = options.workerUrl || 'proc-worker.js';
	const worker = workerFactory(options.kernelUrl || 'kernel-worker.mjs', {type:'module',name:'vibeos-kernel'});
	const fdBroker=options.systemBusFds?createKernelDbusFdBroker(fs,dbusRouter,options.loadFdGrants):null;
	let nextPid = 100;
	let closed = false;
	const newPid = allocPid || (()=>nextPid++);
	const send = (msg,transfer)=>worker.postMessage(msg,transfer);
	const procs = new Map();
	const output = new Map();
	const pageCallbacks = new Map();
	const waiters = new Map();
	const listeners = new Set();
	const events = [];
	const transcripts = [];
	const transcriptById = new Map();
	const modules = new Map();
	let shellOff = null;
	let cliHost = null;
	let readyResolve, readyReject;
	const ready = new Promise((resolve,reject)=>{readyResolve=resolve;readyReject=reject;});
	const rpc = createKernelRpc(send, {
		allocPid: newPid,
		cliRoute:argv=>cliHost?.route(argv) || 'wasm',
		cliStart:(init,port)=>{if(!cliHost){port.close();throw Error('CLI host unavailable');}updateProc({pid:init.pid,ppid:init.ppid,pgid:init.pgid,sid:init.sid,argv:init.argv,name:procs.get(init.pid)?.name || init.argv[0].split('/').pop(),runtime:'js',host:false,exited:false});return cliHost.startCli(init,port);},
		fsHold: (...args)=>fs.hold(...args),
		fsReleaseAll: (...args)=>fs.releaseAll(...args),
		fsRequest: (...args)=>fs.request(...args),
		fsUsed: ()=>fs.used,
		display: ()=>system.display?.() ?? null,
		hostProcesses: ()=>system.hostProcesses?.() ?? [],
		blockSnapshot:()=>system.blockSnapshot?.() ?? null,
		diskSnapshot:()=>system.diskSnapshot?.() ?? null,
		browserMemory:()=>system.browserMemory?.() ?? null,
		networkSnapshot:()=>system.networkSnapshot?.() ?? null,
		hostSignal: (pid,sig)=>system.hostSignal?.(pid,sig) ?? false,
		hostSetNice: (pid,nice)=>system.hostSetNice?.(pid,nice)??false,
		dbusOpen(bus) {
			const direct=dbusRouter?.connectDirect?.(bus);
			if(direct)return rpcTransfer(direct,[direct.port]);
			const port=dbusRouter?.connect?.(bus);
			return port ? rpcTransfer({relay:true,port},[port]) : null;
		},
		dbusDisconnect: key=>dbusRouter?.disconnect?.(key),
		async dbusFdOpen(pid){
			if(!fdBroker)throw Error('System D-Bus FD broker unavailable');
			const value=await fdBroker.open(pid);
			return rpcTransfer(value,[value.port]);
		},
		dbusFdMint:(pid,key,handles)=>fdBroker.mint(pid,key,handles),
		dbusFdDiscard:(pid,key,tokens)=>fdBroker?.discard(pid,key,tokens),
		dbusFdClose:(pid,key)=>fdBroker?.close(pid,key),
		shellSubscribe() {
			shellOff?.();
			const api=shellApi();
			const notify=()=>send({type:'shell-state',windows:api?.windows() ?? []});
			shellOff=api?.subscribe(notify) ?? null;
			if(!api)notify();
		},
		shellUnsubscribe() { shellOff?.();shellOff=null; },
		async shellPick(port) {
			const abort=new AbortController();
			port.onmessage=()=>abort.abort();
			try {return await (shellApi()?.pickWindow?.(abort.signal) ?? -52);}
			finally {port.close();}
		},
		shellAction(name,...args) {
			if(['activate','close','setMinimized','setMaximized'].includes(name))shellApi()?.[name](...args);
		}
	});
	const ice=createPageIceClient(rpc);
	const broker=createPageWorkerBroker({send,spawnDisplay,workerFactory});
	const fire=(name,args)=>{void rpc.call(name,args).catch(error=>log('kernel: FAIL '+error.message));};

	function updateProc(snapshot) {
		let proc=procs.get(snapshot.pid);
		if(!proc) {
			proc={pid:snapshot.pid,worker:{terminate:()=>facade.kill(snapshot.pid,9)}};
			procs.set(proc.pid,proc);
		}
		Object.assign(proc,snapshot);
		return proc;
	}
	function finish(pid,code,signal,name) {
		const proc=procs.get(pid);
		if(!proc || proc.exited)return;
		proc.exited=true;
		proc.status=signal ? signal&255 : (code&255)<<8;
		proc.inbox=null;
		output.delete(pid);
		const callbacks=pageCallbacks.get(pid);
		pageCallbacks.delete(pid);
		try {callbacks?.onExit?.(code,signal);} catch(error) {log('kernel: FAIL page process exit '+error.message);}
		for(const resolve of waiters.get(pid) || [])resolve(proc.status);
		waiters.delete(pid);
	}
	function event(entry,snapshots=[]) {
		for(const snapshot of snapshots)updateProc(snapshot);
		if(entry.kind==='exit')finish(entry.pid,entry.code,entry.signal,entry.name);
		if(entry.kind==='openpt') {
			const transcript={pty:entry.pty,input:[],output:[],inputBytes:0,outputBytes:0};
			transcripts.push(transcript);
			transcriptById.set(entry.pty,transcript);
			if(transcripts.length>16) {
				const old=transcripts.shift();
				if(transcriptById.get(old.pty)===old)transcriptById.delete(old.pty);
			}
		}
		events.push(entry);
		if(events.length>5000)events.splice(0,1000);
		for(const cb of listeners)cb(entry);
	}
	function transcript(msg) {
		const t=transcriptById.get(msg.pty);
		if(!t)return;
		const list=t[msg.dir], key=msg.dir+'Bytes';
		list.push(msg.bytes);
		t[key]+=msg.bytes.length;
		while(t[key]>transcriptCap && list.length>1)t[key]-=list.shift().length;
	}
	function fail(error) {
		log('kernel: FAIL '+error.message);
		readyReject(error);
		close();
	}
	function close() {
		if(closed)return;
		closed=true;
		ice.close();
		fdBroker?.closeAll();
		shellOff?.();
		shellOff=null;
		broker.close();
		rpc.close();
		worker.terminate();
		for(const proc of procs.values())if(!proc.exited)finish(proc.pid,127,0,proc.name);
	}
	const facade={
		procs,events,transcripts,modules,newPid,
		transcriptText: ProcKernel.prototype.transcriptText,
		async setCliHost(host) {
			cliHost=host;
			await rpc.call('setCliNames',[host?.metadata?.flatMap(p=>p.cliNames || []) || []]);
		},
		waitForExit:pid=>rpc.call('waitForExit',[pid],[],null),
		openForeground:(...args)=>rpc.call('openForeground',args,[],null),
		pageRead:(...args)=>rpc.call('pageRead',args,[],null),
		pageWrite:(...args)=>rpc.call('pageWrite',args),
		pageIoctl:(...args)=>rpc.call('pageIoctl',args,[],null),
		pageClose:(...args)=>rpc.call('pageClose',args),
		pageWaitWritable:(...args)=>rpc.call('pageWaitWritable',args,[],null),
		async spawnCapture(spec,signal) {
			if(signal?.aborted)throw new DOMException('Capture aborted','AbortError');
			const {port1,port2}=new MessageChannel();
			const cancel=()=>port1.postMessage('cancel');
			signal?.addEventListener('abort',cancel,{once:true});
			try {return await rpc.call('spawnCapture',[spec,port2],[port2],null);}
			catch(error){if(signal?.aborted)throw new DOMException('Capture aborted','AbortError');throw error;}
			finally {signal?.removeEventListener('abort',cancel);port1.close();}
		},
		pickWindow(pid,signal) {
			if(signal?.aborted)return Promise.resolve(0);
			const {port1,port2}=new MessageChannel();
			const cancel=()=>port1.postMessage('cancel');
			signal?.addEventListener('abort',cancel,{once:true});
			return rpc.call('pickWindow',[pid,port2],[port2],null).finally(()=>{
				signal?.removeEventListener('abort',cancel);port1.close();
			});
		},
		procfs:{pageProcesses:{push:proc=>{fire('addPageProcess',[proc]);}}},
		async registerPageProcess(spec,callbacks={}) {
			const pid=spec.fixedPid || newPid();
			if(procs.has(pid))throw new Error('page process PID already used');
			pageCallbacks.set(pid,callbacks);
			try {
				return await rpc.call('registerPageProcess',[{...spec,fixedPid:pid}]);
			} catch(error) {pageCallbacks.delete(pid);throw error;}
		},
		writePageProcess:(pid,fd,bytes)=>rpc.call('writePageProcess',[pid,fd,bytes]),
		setPageProcessSignalDisposition:(pid,signal,disposition)=>rpc.call('setPageProcessSignalDisposition',[pid,signal,disposition]),
		unregisterPageProcess: (pid,code=0,signal=0)=>rpc.call('unregisterPageProcess',[pid,code,signal]),
		subscribe(cb) { listeners.add(cb);return ()=>listeners.delete(cb); },
		listenNativeIce: ice.listenNativeIce,
		readProc: (op,path,caller=0)=>rpc.call('procRead',[op,path,caller]),
		procAvailable:(path,field,caller=0)=>rpc.call('procAvailable',[path,field,caller]),
		killAcknowledged: (pid,sig)=>rpc.call('kill',[pid,sig]),
		setPriority:(pid,nice,caller=0,which=0)=>rpc.call('setPriority',[pid,nice,caller,which]),
		getPriority:(pid,caller=0,which=0)=>rpc.call('getPriority',[pid,caller,which]),
		spawnPage(spec,{tty=null,pipe=null,onOutput=null}={}) {
			if(closed)throw new Error('kernel Worker is closed');
			const pid=spec.fixedPid && !procs.has(spec.fixedPid) ? spec.fixedPid : newPid();
			const program=programs[spec.program];
			if(!program) return -E.ENOENT;
			const name=program.host ? spec.path.split('/').pop() : spec.program;
			const cli=cliHost?.metadata?.some(p=>p.cliNames?.includes(spec.argv[0].split('/').pop())) && cliHost.route(spec.argv)==='cli';
			updateProc({pid,ppid:0,hostPpid:spec.hostPpid,name,argv:spec.argv,program:program.host?spec.path:spec.program,desktopId:spec.desktopId,pgid:pid,sid:pid,exited:false,host:!cli&&!!program.host,displayClient:!cli&&!!program.display,runtime:cli?'js':program.host ? (program.runtimes?.[name] || 'js') : (program.runtime || 'wasm')});
			output.set(pid,{tty,pipe,onOutput});
			void rpc.call('spawnPage',[{...spec,fixedPid:pid},{tty:tty && {rows:tty.rows,cols:tty.cols},pipe:!!pipe,output:!!onOutput}]).then(actual=>{
				if(actual===pid)return;
				throw new Error('spawn '+name+' returned '+actual+' instead of reserved PID '+pid);
			}).catch(error=>{
				log('kernel: FAIL '+error.message);
				if(!procs.get(pid)?.exited)event({kind:'exit',pid,name,code:127,signal:0,t:performance.now()});
			});
			return pid;
		},
		exited(pid) {
			const p=procs.get(pid);
			if(!p || p.exited)return Promise.resolve(p?.status ?? null);
			return new Promise(resolve=>{
				if(!waiters.has(pid))waiters.set(pid,[]);
				waiters.get(pid).push(resolve);
			});
		},
		kill(pid,sig) {
			if(closed)return -E.ESRCH;
			// The page cannot synchronously wait on a Worker. The local PID
			// mirror answers existence; the Worker applies the actual signal.
			const present=p=>p && !p.exited;
			const exists=pid===-1 || (pid < -1 ? [...procs.values()].some(p=>present(p)&&p.pgid===-pid) : present(procs.get(pid)) || system.hostProcesses?.().some(p=>p.pid===pid));
			if(!exists)return -E.ESRCH;
			if(sig)fire('kill',[pid,sig]);
			return 0;
		},
		hostCall: (proc,msg)=>rpc.call('hostCall',[proc.pid,msg],[],null),
		hostExit: (proc,code,signal=0,accounting)=>fire('hostExit',[proc.pid,code,signal,accounting]),
		output: (proc,fd,text)=>fire('hostOutput',[proc.pid,fd,text]),
		close
	};
	// Boot-time compile promises stay on the page. Forward the compiled
	// module, not the uncloneable Promise, to the Worker's cache.
	const set=modules.set.bind(modules);
	modules.set=(url,promise)=>{
		set(url,promise);
		Promise.resolve(promise).then(module=>{
			if(!closed && modules.get(url)===promise)fire('seedModule',[url,module]);
		},()=>{ if(modules.get(url)===promise)modules.delete(url); });
		return modules;
	};
	worker.onmessage=({data:msg})=>{
		try {
			if(rpc.receive(msg) || broker.receive(msg))return;
			switch(msg.type) {
			case 'ready': readyResolve(facade);break;
			case 'fatal': fail(new Error(msg.text));break;
			case 'log': log(msg.text);break;
			case 'kernel-event': event(msg.event,msg.procs);break;
			case 'proc-inbox': {
				const p=procs.get(msg.pid);
				if(p && !p.exited)p.inbox={memory:msg.memory};
				break;
			}
			case 'transcript': transcript(msg);break;
			case 'page-output': {
				const cb=output.get(msg.pid);
				if(msg.bytes) {
					if(cb?.tty)cb.tty.onData(msg.bytes);
					else cb?.pipe?.(msg.fd,msg.bytes);
				} else cb?.onOutput?.(msg.fd,msg.text);
				break;
			}
			case 'page-process-signal': pageCallbacks.get(msg.pid)?.onSignal?.(msg.signal);break;
			case 'host-spawn': host?.spawn(updateProc(msg.proc),msg.init);break;
			case 'host-signal': host?.signal(procs.get(msg.pid),msg.signal);break;
			case 'host-reaped': host?.reaped(procs.get(msg.pid));break;
			}
		} catch(error) { log('kernel: FAIL page message '+error.stack); }
	};
	worker.onerror=error=>{error.preventDefault?.();fail(new Error(error.message || 'kernel Worker error'));};
	worker.postMessage({type:'init',config:{
		programs,programImages:options.programImages||null,rootfs,workerUrl,pthreadUrl,host:!!host,shell:true,systemBusFds:!!fdBroker,
		fs:{genBuffer:fs.genBuffer,slotBuffer:fs.slotBuffer,mounts:fs.mounts(),quota:fs.quota},
		system:{bootTime:system.bootTime,uname:system.uname,kernelCounters:system.kernelCounters===true}
	}});
	return ready;
}
