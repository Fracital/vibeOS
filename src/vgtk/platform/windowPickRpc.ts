import type {NativeRpc} from './rpc';
import type {WindowList} from './types';

type Picker=(pid:number,signal:AbortSignal)=>Promise<number>|number;
const ENOSYS=-52, ESRCH=-71, EIO=-29;

// The page owns each cancellation controller. The kernel still owns the
// actual pick, caller liveness, single-grab exclusion and target validation.
export function serveWindowPicking(rpc:NativeRpc,provider:()=>Picker|undefined,live:(pid:number)=>boolean){
	const pending=new Map<number,Set<AbortController>>();
	let dead=false;
	const release=(pid:number)=>{
		for(const abort of pending.get(pid)??[])abort.abort();
		pending.delete(pid);
	};
	rpc.handle('wm.pickWindow',async(pid:number,port:MessagePort)=>{
		if(!port||typeof port.close!=='function')return EIO;
		try{
			if(dead||!Number.isSafeInteger(pid)||pid<=0||!live(pid))return ESRCH;
			const pick=provider();
			if(!pick)return ENOSYS;
			const abort=new AbortController(),owners=pending.get(pid)??new Set<AbortController>();
			pending.set(pid,owners);owners.add(abort);
			port.onmessage=event=>{if(event.data==='cancel')abort.abort();};
			port.onmessageerror=()=>abort.abort();
			try{
				const result=await pick(pid,abort.signal);
				return abort.signal.aborted||!live(pid)?0:result;
			}catch(error){return abort.signal.aborted?0:EIO;}
			finally{owners.delete(abort);if(pending.get(pid)===owners&&!owners.size)pending.delete(pid);}
		}finally{port.close();}
	});
	return {release,dispose(){dead=true;for(const pid of pending.keys())release(pid);}};
}

// Do not expose a picker on the shared WindowList: the caller is always
// the process registered for this scope, not a PID supplied by the app.
export function scopeWindowPicking(rpc:NativeRpc,windows:WindowList,pid:number){
	const lifetime=new AbortController();
	const scoped:WindowList={...windows,async pickWindow(signal){
		if(lifetime.signal.aborted||signal?.aborted)return 0;
		const {port1,port2}=new MessageChannel();
		const cancel=()=>port1.postMessage('cancel');
		lifetime.signal.addEventListener('abort',cancel,{once:true});
		signal?.addEventListener('abort',cancel,{once:true});
		try{return await rpc.call<number>('wm.pickWindow',[pid,port2],[port2],null);}
		finally{
			lifetime.signal.removeEventListener('abort',cancel);
			signal?.removeEventListener('abort',cancel);
			port1.close();
		}
	}};
	return {windows:scoped,dispose(){lifetime.abort();}};
}
