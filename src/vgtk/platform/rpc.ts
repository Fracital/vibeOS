// A single bidirectional channel between the native shell Worker and page.
// Request IDs are local to each endpoint. Errors retain their name (D-Bus,
// filesystem) and transferred guest ports are never relayed by this channel.
type Wire =
	| { kind: 'request'; id: number; method: string; args: unknown[] }
	| { kind: 'response'; id: number; value?: unknown; error?: {name:string;message:string;stack?:string;code?:string|number;errno?:string|number;syscall?:string;path?:string} }
	| { kind: 'event'; method:string; args:unknown[] };
interface Endpoint {
	postMessage(value: unknown, transfer?: Transferable[]): void;
	addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
	removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}
export class RpcTransfer {
	constructor(readonly value: unknown, readonly transfer: Transferable[]) {}
}
type Handler = (...args: any[]) => unknown;
export class NativeRpc {
	private next = 1;
	private dead = false;
	private readonly handlers = new Map<string, Handler>();
	private readonly events = new Map<string, Set<Handler>>();
	private readonly pending = new Map<number, {resolve(value:unknown):void;reject(error:Error):void;timer?:ReturnType<typeof setTimeout>}>();
	private readonly listener = (event:MessageEvent) => { void this.receive(event.data as Wire); };
	constructor(private readonly endpoint:Endpoint, private readonly timeout=60000) {
		endpoint.addEventListener('message',this.listener);
	}
	handle(method:string, handler:Handler):void {
		if(this.handlers.has(method))throw Error('Duplicate native RPC: '+method);
		this.handlers.set(method,handler);
	}
	on(method:string, handler:Handler):()=>void {
		let handlers=this.events.get(method);
		if(!handlers)this.events.set(method,handlers=new Set());
		handlers.add(handler);
		return ()=>handlers.delete(handler);
	}
	emit(method:string,args:unknown[]=[],transfer:Transferable[]=[]):void {
		if(!this.dead)this.endpoint.postMessage({kind:'event',method,args},transfer);
	}
	call<T>(method:string,args:unknown[]=[],transfer:Transferable[]=[],timeout:number|null=this.timeout):Promise<T> {
		if(this.dead)return Promise.reject(Error('Native shell RPC closed'));
		const id=this.next++;
		return new Promise<T>((resolve,reject)=>{
			const timer=timeout===null?undefined:setTimeout(()=>{this.pending.delete(id);reject(Error('Native RPC timeout: '+method));},timeout);
			this.pending.set(id,{resolve:value=>resolve(value as T),reject,timer});
			try{this.endpoint.postMessage({kind:'request',id,method,args},transfer);}
			catch(error){clearTimeout(timer);this.pending.delete(id);reject(error);}
		});
	}
	private async receive(message:Wire):Promise<void> {
		if(this.dead||!message||typeof message!=='object')return;
		if(message.kind==='response'){
			const pending=this.pending.get(message.id);
			if(!pending)return;
			this.pending.delete(message.id);clearTimeout(pending.timer);
			if(message.error){const error=Error(message.error.message);error.name=message.error.name;if(message.error.stack)error.stack=message.error.stack;if(message.error.code!==undefined)Object.assign(error,{code:message.error.code});if(message.error.errno!==undefined)Object.assign(error,{errno:message.error.errno});if(message.error.syscall!==undefined)Object.assign(error,{syscall:message.error.syscall});if(message.error.path!==undefined)Object.assign(error,{path:message.error.path});pending.reject(error);}
			else pending.resolve(message.value);
		}else if(message.kind==='request'){
			try{
				const handler=this.handlers.get(message.method);
				if(!handler)throw Error('Unsupported native RPC: '+message.method);
				const result=await handler(...message.args);
				if(this.dead)return;
				this.endpoint.postMessage({kind:'response',id:message.id,value:result instanceof RpcTransfer?result.value:result},result instanceof RpcTransfer?result.transfer:[]);
			}catch(cause){
				const detail=cause as {code?:unknown;errno?:unknown;syscall?:unknown;path?:unknown}|null;
				const scalar=(value:unknown)=>typeof value==='number'||typeof value==='string'?value:undefined;
				if(!this.dead)this.endpoint.postMessage({kind:'response',id:message.id,error:{name:cause instanceof Error?cause.name:'Error',message:cause instanceof Error?cause.message:String(cause),stack:cause instanceof Error&&typeof cause.stack==='string'?cause.stack:undefined,code:scalar(detail?.code),errno:scalar(detail?.errno),syscall:typeof detail?.syscall==='string'?detail.syscall:undefined,path:typeof detail?.path==='string'?detail.path:undefined}});
			}
		}else if(message.kind==='event'){
			for(const handler of [...(this.events.get(message.method)??[])])try{await handler(...message.args);}catch(error){console.error('Native RPC event',message.method,error);}
		}
	}
	close():void{
		if(this.dead)return;
		this.dead=true;this.endpoint.removeEventListener('message',this.listener);
		for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(Error('Native shell RPC closed'));}
		this.pending.clear();this.handlers.clear();this.events.clear();
	}
}
