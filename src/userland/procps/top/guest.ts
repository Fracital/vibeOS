// procps-ng 4.0.4 top.c invocation boundary for the Dusk Node worker.
// Only caller-scoped guest IPC and guest Node filesystem APIs are used.
import {run_top,type TopRunHost} from './session-run.ts';
import {session_proc_reader} from './session-proc.ts';
import {child_terminal_endpoint,TopTerminal,type ChildTtyIpc} from './terminal-host.ts';
import {ProcUnavailable,parse_key_values} from './procfs.ts';
type GuestProcess={
	pid:number;argv:string[];env:Record<string,string|undefined>;
	on(name:string,listener:()=>void):void;removeListener?(name:string,listener:()=>void):void;
	stdout:{write(s:string):unknown};stderr:{write(s:string):unknown};exit(status:number):void;
};
type GuestFS={
	readFileSync(path:string):Uint8Array|string;writeFileSync(path:string,data:string):void;
	mkdirSync(path:string,options:{recursive:boolean;mode:number}):void;
};
type GuestChild={stdout?:{on(name:string,cb:(b:Uint8Array|string)=>void):void};on(name:string,cb:(value:unknown)=>void):void};
export interface GuestRuntime {
	process:GuestProcess;require(name:string):unknown;ipc:{send:ChildTtyIpc};
}
const encoder=new TextEncoder(),decoder=new TextDecoder();
const signals:Record<string,number>={HUP:1,INT:2,QUIT:3,ILL:4,TRAP:5,ABRT:6,BUS:7,FPE:8,KILL:9,USR1:10,SEGV:11,USR2:12,PIPE:13,ALRM:14,TERM:15,STKFLT:16,CHLD:17,CONT:18,STOP:19,TSTP:20,TTIN:21,TTOU:22,URG:23,XCPU:24,XFSZ:25,VTALRM:26,PROF:27,WINCH:28,IO:29,PWR:30,SYS:31};
const signalNumber=(s:string)=>/^\d+$/.test(s)&&Number(s)<=64?Number(s):signals[s.toUpperCase().replace(/^SIG/,'')]??null;
// The native process-kernel wire uses WASI errno numbers, not Linux errno
// numbers. top.c prints strerror(errno) for failed kill/setpriority calls.
const procErrnos:Record<number,string>={2:'EACCES',28:'EINVAL',29:'EIO',52:'ENOSYS',63:'EPERM',71:'ESRCH'};
const procErrors:Record<string,string>={EACCES:'Permission denied',EINVAL:'Invalid argument',EIO:'Input/output error',ENOSYS:'Function not implemented',EPERM:'Operation not permitted',ESRCH:'No such process'};
export function guest_proc_error(value:string|number):string{
	const code=typeof value==='number'?procErrnos[-value]:/^E[A-Z]+/.exec(value)?.[0];
	return (code&&procErrors[code])||(typeof value==='number'?'errno '+(-value):value);
}
// Unicode terminal column widths. Wide East Asian blocks and combining
// marks follow wcwidth semantics; the C locale still uses single bytes.
export function guest_wcwidth(cp:number):number{
	if(cp===0)return 0;
	if(cp<32||(cp>=0x7f&&cp<0xa0))return -1;
	if(/\p{Mark}/u.test(String.fromCodePoint(cp))||cp===0x200d||cp===0xfe0f)return 0;
	return cp>=0x1100&&(cp<=0x115f||cp===0x2329||cp===0x232a||
		(cp>=0x2e80&&cp<=0xa4cf&&cp!==0x303f)||(cp>=0xac00&&cp<=0xd7a3)||
		(cp>=0xf900&&cp<=0xfaff)||(cp>=0xfe10&&cp<=0xfe19)||(cp>=0xfe30&&cp<=0xfe6f)||
		(cp>=0xff00&&cp<=0xff60)||(cp>=0xffe0&&cp<=0xffe6)||(cp>=0x1f300&&cp<=0x1faff)||
		(cp>=0x20000&&cp<=0x3fffd))?2:1;
}
export async function run_guest(runtime:GuestRuntime):Promise<number>{
	const proc=runtime.process,fs=runtime.require('node:fs') as GuestFS;
	const send:ChildTtyIpc=m=>runtime.ipc.send(m);
	const call=(f:string,args:Record<string,unknown>={})=>{
		const r=send({f,...args});if(r.error)throw Error(r.error);return r.value;
	};
	const read=(path:string)=>{const v=fs.readFileSync(path);return typeof v==='string'?encoder.encode(v):Uint8Array.from(v);};
	const optional=(p:string)=>{try{return read(p);}catch(e){if(/ENOENT|not found|no such file/i.test(String(e)))return null;throw e;}};
	const entries=(p:string)=>{const b=optional(p);return b===null?[]:decoder.decode(b).split('\n').filter(l=>l&&l[0]!=='#').map(l=>l.split(':'));};
	const passwd=entries('/etc/passwd'),groups=entries('/etc/group');
	let batchSupported=true;
	const prefetchedAvail=new Map<string,boolean>();
	const prefetchedRead=new Map<string,Uint8Array|null>();
	const reader=session_proc_reader({
		procAvailable:(path,field)=>{
			const key=path+'\0'+(field??'');
			if(prefetchedAvail.has(key))return prefetchedAvail.get(key)!;
			return call('vibe.proc.available',{path,field})===true;
		},
		readProc:(op,path)=>{
			if(op==='read'&&prefetchedRead.has(path)){
				const hit=prefetchedRead.get(path);
				if(hit!==null&&hit!==undefined)return hit;
			}
			const v=call('vibe.proc.read',{op,path});
			return op==='read'&&Array.isArray(v)?Uint8Array.from(v):v;
		},
	},proc.pid,{userName:async uid=>passwd.find(p=>p[2]===String(uid))?.[0]??String(uid),
		groupName:async gid=>groups.find(p=>p[2]===String(gid))?.[0]??String(gid)});
	reader.prefetch=requests=>{
		prefetchedAvail.clear();
		prefetchedRead.clear();
		if(!batchSupported||!requests.length)return;
		for(let i=0;i<requests.length;i+=2048){
			const slice=requests.slice(i,i+2048);
			let res:unknown;
			try{
				const r=send({f:'vibe.proc.batch',ops:slice});
				if(r.error){batchSupported=false;return;}
				res=r.value;
			}catch{batchSupported=false;return;}
			if(!Array.isArray(res)||res.length!==slice.length){batchSupported=false;return;}
			for(let j=0;j<slice.length;j++){
				const req=slice[j],entry=res[j] as {ok?:boolean;value?:unknown};
				if(!entry?.ok)continue;
				if(req.op==='available'){
					prefetchedAvail.set(req.path+'\0'+(req.field??''),entry.value===true);
				}else if(req.op==='read'){
					const v=entry.value;
					if(Array.isArray(v))prefetchedRead.set(req.path,Uint8Array.from(v));
					else if(v instanceof Uint8Array)prefetchedRead.set(req.path,v);
				}
			}
		}
	};
	const status='/proc/self/status';
	const uid=async()=>{
		if(!await reader.available(status,'Uid'))throw new ProcUnavailable(status,'Uid');
		const s=parse_key_values(decoder.decode(await reader.read(status))).get('Uid');
		const v=Number(s?.split(/\s+/)[0]);if(!Number.isSafeInteger(v)||v<0)throw new ProcUnavailable(status,'Uid');return v;
	};
	const endpoint=child_terminal_endpoint(send);
	const terminal=new TopTerminal(endpoint,proc.env.TERM??'xterm-256color',guest_wcwidth);
	const argv=proc.argv[1]?.endsWith('/top')?proc.argv.slice(1):proc.argv;
	const kill=async(pid:number,signal:number)=>{
		let result:unknown;
		try{result=call('vibe.proc.kill',{pid,signal});}catch(e){throw Error(guest_proc_error((e as Error).message));}
		if(typeof result!=='number')throw Error('Invalid kill reply');
		if(result<0)throw Error(guest_proc_error(result));
	};
	const inspectRead=async(kind:'file'|'pipe',target:string):Promise<Uint8Array>=>{
		if(kind==='file')return read(target);
		const cp=runtime.require('node:child_process') as {spawn(path:string,args:string[],opts:Record<string,unknown>):GuestChild};
		return new Promise((resolve,reject)=>{
			const child=cp.spawn('/bin/sh',['-c',target],{stdio:['ignore','pipe','ignore']});
			const chunks:Uint8Array[]=[];let size=0;
			child.stdout?.on('data',b=>{const a=typeof b==='string'?encoder.encode(b):Uint8Array.from(b);chunks.push(a);size+=a.length;});
			child.on('error',reject);child.on('close',()=>{const b=new Uint8Array(size);let at=0;for(const a of chunks){b.set(a,at);at+=a.length;}resolve(b);});
		});
	};
	const host:TopRunHost={
		pid:proc.pid,argv,env:proc.env,reader,wcwidth:guest_wcwidth,
		async pidWidth(){
			const path='/proc/sys/kernel/pid_max';
			if(await reader.available(path,'pid_max'))return decoder.decode(await reader.read(path)).trim().length;
			// Linux top has a five-column minimum. Expand only for observed PIDs.
			return Math.max(5,...(await reader.list('/proc')).filter(s=>/^\d+$/.test(s)).map(s=>s.length));
		},
		async cpuCount(){return null;},readConfig:async p=>optional(p),
		mkdir:async(p,mode)=>fs.mkdirSync(p,{recursive:true,mode}),
		writeConfig:async(p,t)=>fs.writeFileSync(p,t),saveRc:async()=>{throw Error("Configuration path not initialized");},uid,passwdHome:async()=>{const id=String(await uid());return passwd.find(p=>p[2]===id)?.[5]??null;},
		getpwnam:n=>{const v=passwd.find(p=>p[0]===n)?.[2];return v===undefined?null:Number(v);},
		clock:()=>{const d=new Date();return [d.getHours(),d.getMinutes(),d.getSeconds()];},
		write:async s=>{proc.stdout.write(s);},error:async s=>{proc.stderr.write(s);},
		terminfo:terminal.terminfo,configureWindow:q=>terminal.configureWindow(q),size:async()=>await terminal.isatty()?terminal.size():{columns:Number(proc.env.COLUMNS)||80,rows:Number(proc.env.LINES)||24},isatty:terminal.isatty,
		enter:()=>terminal.enter(),restore:()=>terminal.restore(),showFrame:(...a)=>terminal.showFrame(...a),
		readKey:()=>terminal.readKey(),prompt:s=>terminal.prompt(s),promptKey:s=>terminal.promptKey(s),showText:(s,m)=>terminal.showText(s,m),showFields:(...a)=>terminal.showFields(...a),
		showInspection:p=>terminal.showInspection(p),inspectRead,
		waitInput:ms=>terminal.waitInput(ms),sleep:ms=>new Promise(r=>setTimeout(r,ms)),aborted:()=>false,
		invalidate:()=>terminal.invalidate(),interruptInput:()=>terminal.interruptInput(),
		kill,setpriority:async(pid,nice)=>{try{call('vibe.proc.setpriority',{pid,nice});}catch(e){throw Error(guest_proc_error((e as Error).message));}},signalNumber,
		onSignal(receive){
			const listeners:[string,()=>void][]=[];
			for(const sig of ['HUP','INT','QUIT','PIPE','ALRM','TERM','USR1','USR2','TSTP','TTIN','TTOU','CONT','WINCH']){
				const name='SIG'+sig,fn=()=>receive(signals[sig]);
				proc.on(name,fn);listeners.push([name,fn]);
			}
			return ()=>{for(const [name,fn] of listeners)proc.removeListener?.(name,fn);};
		},
		suspendSelf:async()=>{
			let resume!:()=>void;
			const continued=new Promise<void>(resolve=>{resume=resolve;});
			proc.on('SIGCONT',resume);
			try{await kill(proc.pid,19);await continued;}
			finally{proc.removeListener?.('SIGCONT',resume);}
		},
	};
	return run_top(host);
}
