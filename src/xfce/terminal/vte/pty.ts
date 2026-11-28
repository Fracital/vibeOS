// VTE PTY adapter: use the shared native guest service, never a private kernel.
export interface GuestPty {
	pid:number;
	write(bytes:Uint8Array):Promise<number>;
	resize(rows:number,columns:number,pixelWidth:number,pixelHeight:number):Promise<void>;
	close():Promise<void>;
}
export interface PtySize {rows:number;columns:number;pixelWidth:number;pixelHeight:number}
export interface PtySpawnOptions extends PtySize {executable?:string;cwd?:string;env?:Record<string,string>;callerPid?:number;signal?:AbortSignal}
export interface PtyHandlers {onData(bytes:Uint8Array):void|Promise<void>;onExit(status:number):void;onEnd():void;onWritable():void}
export interface GuestPtyService {
	spawn(argv:readonly string[],options:PtySpawnOptions,handlers:PtyHandlers):Promise<GuestPty>;
}
export interface PtyEvents {data(bytes:Uint8Array):void|Promise<void>;exit(status:number):void;end():void;error?(error:unknown):void}
const EAGAIN=6,EINTR=27;
export class TerminalPty {
	private pty?:GuestPty;
	private opening?:Promise<void>;
	private pending:Uint8Array[]=[];
	private draining=false;
	private writableEpoch=0;
	private closed=false;
	private ended=false;
	private pendingSize?:PtySize;
	private resizing=false;
	readonly service:GuestPtyService;
	readonly events:PtyEvents;
	// plain fields, not parameter properties: node --test strips types only
	constructor(service:GuestPtyService,events:PtyEvents){this.service=service;this.events=events;}
	get pid():number|undefined{return this.pty?.pid;}
	open(argv:readonly string[],options:PtySpawnOptions):Promise<void>{
		if(this.closed||this.opening||this.pty)throw new Error('PTY already opened or closed');
		const handlers:PtyHandlers={
			onData:bytes=>{if(!this.closed&&!this.ended)return this.events.data(bytes);},
			onExit:status=>{if(!this.closed)this.events.exit(status);},
			onEnd:()=>{if(!this.closed&&!this.ended){this.ended=true;this.pending=[];this.events.end();}},
			onWritable:()=>{this.writableEpoch++;void this.drain();}
		};
		this.opening=this.service.spawn(argv,options,handlers).then(async pty=>{
			if(this.closed){await pty.close();return;}
			this.pty=pty;void this.drain();void this.resizePending();
		},e=>{this.pending=[];this.events.error?.(e);throw e;});
		return this.opening;
	}
	write(bytes:Uint8Array):void{
		if(this.closed||this.ended||!bytes.length)return;
		this.pending.push(bytes.slice());void this.drain();
	}
	private async drain():Promise<void>{
		if(this.draining||!this.pty||this.closed||this.ended)return;
		this.draining=true;
		try{
			while(!this.closed&&!this.ended&&this.pending.length){
				const bytes=this.pending[0],epoch=this.writableEpoch;
				const n=await this.pty.write(bytes).catch(error=>{
					if(typeof error==='object'&&error!==null){
						if('errno' in error&&(error.errno===EAGAIN||error.errno===EINTR))return -Number(error.errno);
						if('code' in error&&error.code==='EAGAIN')return -EAGAIN;
						if('code' in error&&error.code==='EINTR')return -EINTR;
					}
					throw error;
				});
				if(this.closed||this.ended)return;
				if(n===-EINTR)continue;
				if(n===-EAGAIN||n===0){if(this.writableEpoch!==epoch)continue;return;}
				if(!Number.isInteger(n)||n<0||n>bytes.length)throw new Error('PTY write failed: '+n);
				if(n===bytes.length)this.pending.shift();else {
					this.pending[0]=bytes.subarray(n);
					// Provider registers onWritable after a short write too.
					if(this.writableEpoch===epoch)return;
				}
			}
		}catch(e){this.pending=[];this.events.error?.(e);}
		finally{this.draining=false;}
	}
	resize(size:PtySize):void{
		if(this.closed||this.ended)return;
		this.pendingSize={...size};void this.resizePending();
	}
	private async resizePending():Promise<void>{
		if(!this.pty||this.resizing||this.closed||this.ended)return;
		this.resizing=true;
		try{
			while(this.pendingSize&&!this.closed&&!this.ended){
				const {rows,columns,pixelWidth,pixelHeight}=this.pendingSize;this.pendingSize=undefined;
				await this.pty.resize(rows,columns,pixelWidth,pixelHeight);
			}
		}catch(e){this.events.error?.(e);}
		finally{this.resizing=false;}
	}
	async close():Promise<void>{
		if(this.closed)return;
		this.closed=true;this.pending=[];this.pendingSize=undefined;
		try{await this.opening;}catch{}
		await this.pty?.close();this.pty=undefined;
	}
}
