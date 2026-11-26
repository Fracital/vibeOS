// Transport for the real session PTY. Data is acknowledged before the next
// kernel read; exit and EOF are independent, and no stdout is synthesized.
import type {GuestPty,GuestPtyHandlers,GuestPtyOptions,GuestPtyService} from './types';
import {NativeRpc} from './rpc';

export function serveGuestPtys(rpc:NativeRpc,service:()=>GuestPtyService|undefined,live:(pid:number)=>boolean){
	type Entry={owner:number;job?:GuestPty;closed:boolean};
	const entries=new Map<number,Entry>();
	let dead=false;
	const close=async(id:number,entry:Entry)=>{
		if(entries.get(id)!==entry)return;
		entries.delete(id);entry.closed=true;
		await entry.job?.close();
	};
	const requireJob=(id:number,pid:number)=>{
		const e=entries.get(id);
		if(!e||e.owner!==pid||!live(pid)||!e.job)throw Error('Unknown guest PTY');
		return e.job;
	};
	rpc.handle('pty.spawn',async(id:number,pid:number,argv:string[],options:GuestPtyOptions)=>{
		const provider=service();
		if(dead||!provider||!Number.isSafeInteger(id)||id<=0||entries.has(id)||!live(pid)||
			!Array.isArray(argv)||!argv.length||argv.some(a=>typeof a!=='string')||
			!options||options.callerPid!==undefined&&options.callerPid!==pid||
			![options.rows,options.columns,options.pixelWidth,options.pixelHeight].every(n=>Number.isInteger(n)&&n>=0&&n<=65535)||
			options.rows===0||options.columns===0)throw Error('Invalid guest PTY spawn');
		const entry:Entry={owner:pid,closed:false};entries.set(id,entry);
		const active=()=>!dead&&!entry.closed&&entries.get(id)===entry&&live(pid);
		try{
			const job=await provider.spawn(argv,{...options,callerPid:pid},{
				async onData(bytes){if(active())await rpc.call('pty.data',[id,bytes],[],null);},
				onExit(status){if(active())rpc.emit('pty.exit',[id,status]);},
				onEnd(){if(active())rpc.emit('pty.end',[id]);},
				onWritable(){if(active())rpc.emit('pty.writable',[id]);},
			});
			entry.job=job;
			if(!active()){await job.close();throw Error('Guest PTY owner ended during spawn');}
			return job.pid;
		}catch(error){await close(id,entry);throw error;}
	});
	rpc.handle('pty.write',(id,pid,bytes:Uint8Array)=>{
		if(!(bytes instanceof Uint8Array))throw Error('Invalid PTY write');
		return requireJob(id,pid).write(bytes);
	});
	rpc.handle('pty.resize',(id,pid,rows,columns,pixelWidth,pixelHeight)=>requireJob(id,pid).resize(rows,columns,pixelWidth,pixelHeight));
	rpc.handle('pty.readEnabled',(id,pid,enabled)=>requireJob(id,pid).setReadEnabled(enabled===true));
	rpc.handle('pty.erase',(id,pid)=>requireJob(id,pid).getEraseChar());
	rpc.handle('pty.close',async(id:number,pid:number)=>{
		const e=entries.get(id);if(e?.owner===pid)await close(id,e);
	});
	return {
		async release(pid:number){await Promise.all([...entries].filter(([,e])=>e.owner===pid).map(([id,e])=>close(id,e)));},
		async dispose(){dead=true;await Promise.all([...entries].map(([id,e])=>close(id,e)));},
	};
}

export function guestPtyClient(rpc:NativeRpc){
	let next=1,dead=false;
	type Entry={owner:number;handlers:GuestPtyHandlers;closed:boolean};
	const entries=new Map<number,Entry>();
	const event=(id:number,fn:(handlers:GuestPtyHandlers)=>unknown)=>{
		const entry=entries.get(id);if(entry&&!entry.closed)return fn(entry.handlers);
	};
	rpc.handle('pty.data',(id:number,bytes:Uint8Array)=>event(id,h=>h.onData(bytes)));
	rpc.on('pty.exit',(id:number,status:number)=>event(id,h=>h.onExit(status)));
	rpc.on('pty.end',(id:number)=>event(id,h=>h.onEnd()));
	rpc.on('pty.writable',(id:number)=>event(id,h=>h.onWritable()));
	const close=async(id:number,e:Entry)=>{
		if(e.closed)return;
		e.closed=true;entries.delete(id);
		await rpc.call('pty.close',[id,e.owner]);
	};
	const scoped=(owner:number):GuestPtyService=>({
		async spawn(argv,options,handlers){
			if(dead||!Number.isSafeInteger(owner)||owner<=0||options.callerPid!==undefined&&options.callerPid!==owner)throw Error('Invalid guest PTY owner');
			const id=next++,entry={owner,handlers,closed:false};entries.set(id,entry);
			try{
				const pid=await rpc.call<number>('pty.spawn',[id,owner,[...argv],{...options,callerPid:owner}],[],null);
				if(entry.closed)throw Error('Guest PTY closed during spawn');
				const call=<T>(method:string,args:unknown[]=[])=>entry.closed?Promise.reject(Error('Guest PTY closed')):rpc.call<T>('pty.'+method,[id,owner,...args]);
				return {pid,write:bytes=>call<number>('write',[bytes]),resize:(...dims)=>call<void>('resize',dims),
					setReadEnabled:enabled=>call<void>('readEnabled',[enabled]),getEraseChar:()=>call<number|undefined>('erase'),
					close:()=>close(id,entry)};
			}catch(error){await close(id,entry).catch(()=>{});throw error;}
		},
	});
	return {scoped,async release(owner:number){await Promise.all([...entries].filter(([,e])=>e.owner===owner).map(([id,e])=>close(id,e)));},
		async dispose(){dead=true;await Promise.all([...entries].map(([id,e])=>close(id,e)));}};
}
