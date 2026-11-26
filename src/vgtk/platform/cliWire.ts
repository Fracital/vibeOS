// Wire v1: kernel owns the process and its file descriptors. This endpoint
// only implements one invocation's IO and lifetime on its transferred port.
import type {NativeCliInvocation,NativeCliResult} from './cli';
import {validateCliResult} from './cli';
export interface NativeCliFd {fd:number;isatty:boolean;terminalSize?:{rows:number;columns:number}}
export interface NativeCliInit {
	version:1;pid:number;ppid:number;pgid:number;sid:number;
	argv:readonly string[];cwd:string;env:Readonly<Record<string,string>>;fds:readonly NativeCliFd[];
}
type Reply={type:'reply';id:number;value:number;bytes?:Uint8Array};
type KernelMessage=Reply|{type:'signal';signal:number;terminalSizes?:readonly {fd:number;rows:number;columns:number}[]}|{type:'abort';signal?:number;reason?:string}|{type:'reaped'};
type Request =
	| {op:'read';fd:number;max:number;nonblock?:boolean}
	| {op:'write';fd:number;bytes:Uint8Array}
	| {op:'ioctl';fd:number;request:number;arg:number;bytes?:Uint8Array}
	| {op:'close';fd:number}
	| {op:'sigaction';signal:number;disposition:'default'|'ignore'|'catch'};
type Pending={resolve(reply:Reply):void;reject(error:Error):void};
const integer=(n:unknown)=>Number.isSafeInteger(n);
const errorFor=(value:number,op:string,fd?:number)=>{
	const errno=-value;
	const names:Record<number,string>={6:'EAGAIN',8:'EBADF',27:'EINTR',28:'EINVAL',44:'ENOENT',48:'ENOMEM',63:'EPERM',64:'EPIPE',71:'ESRCH'};
	return Object.assign(Error(op+(fd===undefined?'':' fd '+fd)+': '+(names[errno]??'errno '+errno)),{errno,code:names[errno],syscall:op});
};
export function validateCliInit(value:NativeCliInit):void{
	if(value.version!==1||!integer(value.pid)||value.pid<=0||![value.ppid,value.pgid,value.sid].every(n=>integer(n)&&n>=0)||
		!Array.isArray(value.argv)||!value.argv.length||!value.argv.every(arg=>typeof arg==='string')||
		typeof value.cwd!=='string'||!value.cwd.startsWith('/')||
		!value.env||typeof value.env!=='object'||Array.isArray(value.env)||!Object.values(value.env).every(v=>typeof v==='string')||
		!Array.isArray(value.fds))throw Error('Invalid native CLI init');
	const fds=new Set<number>();
	for(const fd of value.fds){
		if(!integer(fd.fd)||fd.fd<0||fds.has(fd.fd)||typeof fd.isatty!=='boolean'||
			(fd.terminalSize&&(!integer(fd.terminalSize.rows)||fd.terminalSize.rows<0||!integer(fd.terminalSize.columns)||fd.terminalSize.columns<0)))throw Error('Invalid native CLI fd');
		fds.add(fd.fd);
	}
}
export interface NativeCliWireInvocation extends NativeCliInvocation {
	readonly ppid:number;readonly pgid:number;readonly sid:number;
	read(fd:number,max:number,nonblock?:boolean):Promise<Uint8Array>;
	write(fd:number,bytes:Uint8Array):Promise<number>;
	ioctl(fd:number,request:number,arg:number,bytes?:Uint8Array):Promise<{value:number;bytes?:Uint8Array}>;
	closeFd(fd:number):Promise<void>;
	setSignalDisposition(signal:number,disposition:'default'|'ignore'|'catch'):Promise<void>;
}
export function startCliWire(init:NativeCliInit,port:MessagePort,run:(io:NativeCliWireInvocation)=>Promise<NativeCliResult>,finished:()=>void,report:(error:unknown)=>void=console.error):()=>void{
	validateCliInit(init);
	let next=1,closed=false,exiting=false;
	const abort=new AbortController(),pending=new Map<number,Pending>(),handlers=new Set<(signal:number)=>void>();
	const fds=new Map(init.fds.map(fd=>[fd.fd,structuredClone(fd)]));
	const close=(reason:Error)=>{
		if(closed)return;
		closed=true;abort.abort(reason);
		for(const request of pending.values())request.reject(reason);
		pending.clear();handlers.clear();
		port.onmessage=null;port.onmessageerror=null;port.close();finished();
	};
	const ask=(request:Request):{id:number;reply:Promise<Reply>}=>{
		if(closed||exiting)return {id:0,reply:Promise.reject(Error('Native CLI invocation has exited'))};
		if(!Number.isSafeInteger(next))return {id:0,reply:Promise.reject(Error('Native CLI request ID exhausted'))};
		const id=next++;
		const reply=new Promise<Reply>((resolve,reject)=>{
			pending.set(id,{resolve,reject});
			const bytes='bytes' in request&&request.bytes?new Uint8Array(request.bytes):undefined;
			try{port.postMessage({type:'request',id,...request,...(bytes?{bytes}:{})},bytes?[bytes.buffer]:[]);}
			catch(error){pending.delete(id);reject(error);}
		}).then(value=>{if(value.value<0)throw errorFor(value.value,request.op,'fd' in request?request.fd:undefined);return value;});
		return {id,reply};
	};
	const readRequest=(fd:number,max:number,nonblock=false)=>{
		if(!fds.has(fd))return {id:0,reply:Promise.reject(errorFor(-8,'read',fd))};
		if(!integer(max)||max<0)return {id:0,reply:Promise.reject(errorFor(-28,'read',fd))};
		return ask({op:'read',fd,max,...(nonblock?{nonblock}:{})});
	};
	const readBytes=(reply:Reply,max:number):Uint8Array=>{
		if(reply.value>max||(reply.value!==0&&(!(reply.bytes instanceof Uint8Array)||reply.bytes.byteLength!==reply.value)))throw Error('Invalid native CLI read reply');
		return reply.value===0?new Uint8Array():reply.bytes!;
	};
	const read=async(fd:number,max:number,nonblock=false)=>readBytes(await readRequest(fd,max,nonblock).reply,max);
	const write=async(fd:number,bytes:Uint8Array):Promise<number>=>{
		if(!fds.has(fd))throw errorFor(-8,'write',fd);
		const {value}=await ask({op:'write',fd,bytes}).reply;
		if(value>bytes.byteLength)throw Error('Invalid native CLI write reply');
		return value;
	};
	const writeAll=async(fd:number,bytes:Uint8Array)=>{
		let offset=0;
		while(offset<bytes.byteLength){
			const count=await write(fd,bytes.subarray(offset));
			if(count===0)throw Error('Native CLI write made no progress');
			offset+=count;
		}
	};
	const stdin:AsyncIterable<Uint8Array>={[Symbol.asyncIterator](){
		let done=false,id=0,reading=false;
		return {
			async next(){
				if(done)return {done:true,value:undefined};
				if(reading)throw Error('Concurrent native stdin reads');
				reading=true;
				const req=readRequest(0,65536);id=req.id;
				try{
					const bytes=readBytes(await req.reply,65536);
					if(done||bytes.length===0){done=true;return {done:true,value:undefined};}
					return {done:false,value:bytes};
				}catch(error){if(done)return {done:true,value:undefined};throw error;}
				finally{id=0;reading=false;}
			},
			async return(){
				done=true;if(id&&pending.has(id)&&!closed)port.postMessage({type:'cancel',id});
				return {done:true,value:undefined};
			}
		};
	}};
	const io:NativeCliWireInvocation={
		pid:init.pid,ppid:init.ppid,pgid:init.pgid,sid:init.sid,argv:Object.freeze([...init.argv]),cwd:init.cwd,env:Object.freeze({...init.env}),
		stdin,stdout:bytes=>writeAll(1,bytes),stderr:bytes=>writeAll(2,bytes),read,write,
		isatty:fd=>fds.get(fd)?.isatty??false,
		terminalSize:fd=>{const size=fds.get(fd)?.terminalSize;return size&&{...size};},
		async ioctl(fd,request,arg,bytes){
			if(!fds.has(fd))throw errorFor(-8,'ioctl',fd);
			const reply=await ask({op:'ioctl',fd,request,arg,bytes}).reply;
			return {value:reply.value,bytes:reply.bytes};
		},
		async closeFd(fd){
			if(!fds.has(fd))throw errorFor(-8,'close',fd);
			await ask({op:'close',fd}).reply;fds.delete(fd);
		},
		signal:abort.signal,
		onSignal(handler){handlers.add(handler);return()=>handlers.delete(handler);},
		async setSignalDisposition(signal,disposition){
			if(!integer(signal)||signal<=0||signal>64||signal===9&&disposition!=='default'||!['default','ignore','catch'].includes(disposition))throw errorFor(-28,'sigaction');
			await ask({op:'sigaction',signal,disposition}).reply;
		},
	};
	port.onmessage=({data}:{data:KernelMessage})=>{
		if(closed||!data||typeof data!=='object')return;
		if(data.type==='reply'){
			const request=pending.get(data.id);if(!request)return;
			pending.delete(data.id);
			if(!integer(data.value))request.reject(Error('Invalid native CLI reply'));else request.resolve(data);
		}else if(data.type==='signal'){
			for(const size of data.terminalSizes??[]){const fd=fds.get(size.fd);if(fd)fd.terminalSize={rows:size.rows,columns:size.columns};}
			for(const callback of [...handlers])try{callback(data.signal);}catch(error){report(error);}
		}else if(data.type==='abort'||data.type==='reaped'){
			close(Error(data.type==='abort'?data.reason??'Native CLI aborted':'Native CLI reaped'));
		}
	};
	port.onmessageerror=()=>close(Error('Native CLI message error'));
	port.start();
	const exit=(result:NativeCliResult)=>{
		if(closed||exiting)return;
		exiting=true;
		for(const id of pending.keys())port.postMessage({type:'cancel',id});
		for(const request of pending.values())request.reject(Error('Native CLI command exited'));
		pending.clear();
		port.postMessage({type:'exit',...result});
	};
	// Acknowledgement means the endpoint is installed, not command completion.
	void Promise.resolve().then(()=>run(io)).then(result=>exit(validateCliResult(result))).catch(error=>{if(!closed){report(error);exit({code:1});}});
	return ()=>{try{exit({code:1});}finally{close(Error('Native CLI invocation disposed'));}};
}
