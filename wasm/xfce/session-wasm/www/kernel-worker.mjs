// The process kernel lives here; the page services only the host-owned
// filesystem, Dusk process bridge, display and Worker construction.
import { ProcKernel, rootProgramResolver } from './proc-kernel.mjs';
import { createKernelRpc } from './kernel-host-rpc.mjs';
import { createKernelWorkerBroker } from './kernel-worker-broker.mjs';
import { createKernelIceService } from './kernel-ice-rpc.mjs';

const O_WRONLY = 1, O_RDWR = 2, O_NOCTTY = 0o400, OPOST = 1;
const summary = p=>({
	pid: p.pid, ppid: p.ppid, hostPpid: p.hostPpid, name: p.name, argv: p.argv,
	pgid: p.pgid, sid: p.sid, path: p.path, host: p.host, hostPath: p.hostPath,
	displayClient: !!p.display, runtime:p.runtime, program:p.program, desktopId:p.desktopId, pageManaged:!!p.pageManaged, exited: p.exited, placeholder: p.placeholder, status: p.status, nice:p.nice
});

export function createKernelWorkerRuntime(send, config) {
	const broker = createKernelWorkerBroker(send);
	const handlers = {};
	const rpc = createKernelRpc(send, handlers, { synchronous: true });
	const emit = (type, value)=>send({ type, ...value });
	const fire = (name, args)=>{ void rpc.call(name, args).catch(error=>emit('log', { text: 'kernel: FAIL ' + error.message })); };
	const files = {
		genBuffer: config.fs.genBuffer, slotBuffer: config.fs.slotBuffer,
		mounts: ()=>config.fs.mounts,
		hold: (...args)=>rpc.sync('fsHold', args),
		releaseAll: (...args)=>rpc.sync('fsReleaseAll', args),
		request: (...args)=>rpc.call('fsRequest', args),
		get quota() { return config.fs.quota; },
		get used() { return config.fs.quota == null ? undefined : rpc.sync('fsUsed'); }
	};
	const shellListeners = new Set();
	let windows = [];
	const pickViaPort = (method,args,signal)=>{
		if(signal?.aborted)return Promise.resolve(0);
		const {port1,port2}=new MessageChannel();
		const cancel=()=>port1.postMessage('cancel');
		signal?.addEventListener('abort',cancel,{once:true});
		return rpc.call(method,[...args,port2],[port2],null).finally(()=>{
			signal?.removeEventListener('abort',cancel);port1.close();
		});
	};
	const shell = {
		pickWindow: signal=>pickViaPort('shellPick',[],signal),
		windows: ()=>windows,
		subscribe(notify) {
			shellListeners.add(notify);
			if(shellListeners.size === 1)fire('shellSubscribe', []);
			else notify();
			return ()=>{
				shellListeners.delete(notify);
				if(!shellListeners.size)fire('shellUnsubscribe', []);
			};
		},
		activate: id=>fire('shellAction',['activate',id]),
		close: id=>fire('shellAction',['close',id]),
		setMinimized: (id,value)=>fire('shellAction',['setMinimized',id,value]),
		setMaximized: (id,value)=>fire('shellAction',['setMaximized',id,value])
	};
	const resolve = rootProgramResolver(config.rootfs);
	class WorkerKernel extends ProcKernel {
		onMessage(proc,msg) {
			super.onMessage(proc,msg);
			if(msg.type === 'inbox' && !proc.exited)emit('proc-inbox',{pid:proc.pid,memory:msg.memory});
		}
	}
	const kernel = new WorkerKernel({
		programs: config.programs, programImages: config.programImages, rootfs: config.rootfs, resolve, fs: files,
		log: text=>emit('log',{text}), allocPid: ()=>rpc.sync('allocPid'),
		workerUrl: config.workerUrl, pthreadUrl: config.pthreadUrl,
		workerFactory: broker.create,
		display: {
			createWorker(proc,init,onMessage) {
				const worker = broker.create(config.workerUrl, {}, `${proc.name}[${proc.pid}]`);
				worker.onmessage = ({data})=>onMessage(data);
				worker.onerror = error=>kernel.log('kernel: FAIL display worker ' + error.message);
				worker.postMessage(init);
				return worker;
			},
			onExit() {} // broker termination also removes the display client
		},
		dbusFdBroker: config.systemBusFds?{
			open:pid=>rpc.call('dbusFdOpen',[pid],[],null),
			mint:(pid,key,handles)=>rpc.call('dbusFdMint',[pid,key,handles],[],null),
			discard:(pid,key,tokens)=>rpc.call('dbusFdDiscard',[pid,key,tokens]),
			close:(pid,key)=>rpc.call('dbusFdClose',[pid,key]),
		}:null,
		dbusRouter: {
			openAsync: bus=>rpc.call('dbusOpen',[bus]),
			disconnect: key=>fire('dbusDisconnect',[key])
		},
		host: config.host ? {
			spawn: (proc,init)=>emit('host-spawn',{proc:summary(proc),init}),
			signal: (proc,signal)=>emit('host-signal',{pid:proc.pid,signal}),
			reaped: proc=>emit('host-reaped',{pid:proc.pid})
		} : null,
		system: {
			...config.system,
			display: ()=>rpc.sync('display'),
			hostProcesses: config.host ? ()=>rpc.sync('hostProcesses') : null,
			blockSnapshot:()=>rpc.sync('blockSnapshot'),
			diskSnapshot:()=>rpc.sync('diskSnapshot'),
			browserMemory:config.system.kernelCounters?()=>rpc.sync('browserMemory'):null,
			networkSnapshot:config.system.kernelCounters?()=>rpc.sync('networkSnapshot'):null,
			hostSignal: config.host ? (pid,sig)=>rpc.sync('hostSignal',[pid,sig]) : null,
			hostSetNice:config.host?(pid,nice)=>rpc.sync('hostSetNice',[pid,nice]):null
		},
		shellApi: ()=>config.shell ? shell : null
	});
	const ice = createKernelIceService(kernel);
	kernel.onTranscript = (transcript,dir,bytes)=>emit('transcript',{pty:transcript.pty,dir,bytes});
	kernel.subscribe(event=>queueMicrotask(()=>emit('kernel-event',{
		event, procs:[...kernel.procs.values()].filter(p=>!p.exited).map(summary)
	})));

	function spawnPage(options,io) {
		const fds = [];
		const close = [];
		const read = [];
		const data = (fd,bytes)=>emit('page-output',{pid:options.fixedPid,fd,bytes});
		if(io.tty) {
			let master;
			const pty = kernel.openpt({onData:bytes=>data(1,bytes),onEnd:()=>queueMicrotask(()=>kernel.pageClose(master))});
			master = pty.m.id;
			pty.termios.oflag &= ~OPOST;
			pty.winsize = {rows:io.tty.rows || 24,cols:io.tty.cols || 80,xpixel:0,ypixel:0};
			const slave = kernel.openSlave(kernel.page,pty,O_RDWR|O_NOCTTY);
			close.push(slave);
			read.push(master);
			for(const fd of [0,1,2])fds.push({fd,id:slave,flags:O_RDWR});
		} else if(io.pipe) {
			for(const fd of [1,2]) {
				const ids=kernel.openPipe({onData:bytes=>data(fd,bytes),onEnd:()=>queueMicrotask(()=>kernel.pageClose(ids.r))});
				close.push(ids.w);
				read.push(ids.r);
				fds.push({fd,id:ids.w,flags:O_WRONLY});
			}
		}
		let pid;
		try {
			pid = kernel.spawn({...options,fds,onOutput:io.output ? (fd,text)=>emit('page-output',{pid:options.fixedPid,fd,text}) : null});
			return pid;
		} finally {
			for(const id of close)kernel.pageClose(id);
			if(!(pid>0))for(const id of read)kernel.pageClose(id);
		}
	}
	Object.assign(handlers, ice.handlers, {
		spawnPage,
		setCliNames: names=>kernel.setCliHost({
			metadata:[{cliNames:names}],
			route:argv=>rpc.sync('cliRoute',[argv]),
			startCli:(init,port)=>rpc.call('cliStart',[init,port],[port],null)
		}),
		waitForExit:pid=>kernel.waitForExit(pid),
		openForeground:(...args)=>kernel.openForeground(...args),
		pageRead:(...args)=>kernel.pageRead(...args),
		pageWrite:(...args)=>kernel.pageWrite(...args),
		pageIoctl:(...args)=>kernel.pageIoctl(...args),
		pageClose:(...args)=>kernel.pageClose(...args),
		pageWaitWritable:(...args)=>kernel.pageWaitWritable(...args),
		async spawnCapture(spec,port) {
			const abort=new AbortController();
			port.onmessage=()=>abort.abort();
			try {
				const result=await kernel.spawnCapture(spec,abort.signal);
				return result;
			} finally {port.close();}
		},
		async pickWindow(pid,port) {
			const abort=new AbortController();
			port.onmessage=()=>abort.abort();
			try {return await kernel.pickWindow(pid,abort.signal);}
			finally {port.close();}
		},
		kill: (pid,sig)=>kernel.kill(pid,sig),
		setPriority:(...args)=>kernel.setPriority(...args),
		getPriority:(...args)=>kernel.getPriority(...args),
		procRead: (op,path,caller=0)=>kernel.procfs.readPage(op,path,caller),
		procAvailable:(path,field,caller=0)=>kernel.procfs.procAvailable(path,field,caller),
		addPageProcess: proc=>kernel.procfs.pageProcesses.push(proc),
		registerPageProcess: spec=>kernel.registerPageProcess(spec,{onSignal:signal=>emit('page-process-signal',{pid:spec.fixedPid,signal})}),
		writePageProcess:(pid,fd,bytes)=>kernel.writePageProcess(pid,fd,bytes),
		setPageProcessSignalDisposition:(pid,signal,disposition)=>kernel.setPageProcessSignalDisposition(pid,signal,disposition),
		unregisterPageProcess: (pid,code,signal)=>kernel.unregisterPageProcess(pid,code,signal),
		seedModule: (url,module)=>{ if(!kernel.modules.has(url))kernel.modules.set(url,Promise.resolve(module)); },
		hostCall: (pid,msg)=>kernel.hostCall(kernel.procs.get(pid) || {exited:true},msg),
		hostExit: (pid,code,signal,accounting)=>kernel.hostExit(kernel.procs.get(pid),code,signal,accounting),
		hostOutput: (pid,fd,text)=>{ const p=kernel.procs.get(pid); if(p && !p.exited)kernel.output(p,fd,text); }
	});
	return {
		receive(msg) {
			if(rpc.receive(msg))return;
			if(msg.type === 'shell-state') {
				windows=msg.windows;
				for(const notify of shellListeners)notify();
			} else broker.receive(msg);
		},
		close() { kernel.procfs.close();for(const proc of kernel.procs.values())if(proc.cli&&!proc.exited)kernel.reap(proc,0,9);ice.close();broker.close();rpc.close(); }
	};
}

if(typeof self !== 'undefined' && typeof self.postMessage === 'function') {
	let runtime;
	self.onmessage = ({data})=>{
		if(data.type === 'init') {
			try {
				runtime = createKernelWorkerRuntime((msg,transfer)=>self.postMessage(msg,transfer),data.config);
				self.postMessage({type:'ready'});
			} catch(error) { self.postMessage({type:'fatal',text:String(error.stack || error)}); }
		} else if(data.type === 'shutdown') {
			runtime?.close();
			self.close();
		} else runtime?.receive(data);
	};
}
