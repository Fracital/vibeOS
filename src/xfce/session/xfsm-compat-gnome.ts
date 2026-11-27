// xfsm-compat-gnome.c, f6e8535b (GPL-2.0-or-later).
// The X11 SM proxy is not compiled in the Broadway reference.
export interface KeyringPipe {
	readFd: number;
	closeRead(): void;
	closeWrite(): void;
}
export interface KeyringProvider {
	pipe(): Promise<KeyringPipe>;
	spawn(argv: string[], lifetimeFd: number, env: Record<string,string>): Promise<{status:number;stdout:string|null}>;
	setenv(name:string,value:string): void;
	kill(pid:number,signal:number): Promise<void>;
}
export function childSetup(readFd:number): Record<string,string> {
	// The provider must inherit only stdin/out/err and the lifetime read FD.
	return {GNOME_KEYRING_LIFETIME_FD:String(readFd)};
}
export class GnomeCompatibility {
	private started = false;
	private pid = 0;
	private pipe?: KeyringPipe;
	private readonly provider:KeyringProvider;
	private readonly warn:(message:string)=>void;
	constructor(provider:KeyringProvider,warn:(message:string)=>void){this.provider=provider;this.warn=warn;}
	async keyringStartup():Promise<void> {
		try { this.pipe=await this.provider.pipe(); }
		catch(error){this.warn('Failed to set up pipe for gnome-keyring: '+String(error));return;}
		const pipe=this.pipe;
		try {
			const result=await this.provider.spawn(['gnome-keyring-daemon','--start'],pipe.readFd,childSetup(pipe.readFd));
			if((result.status&127)===0 && (result.status>>>8&255)===0 && result.stdout!==null){
				for(const line of result.stdout.split('\n')){
					const eq=line.indexOf('=');
					if(eq<0)continue;
					const name=line.slice(0,eq),value=line.slice(eq+1);
					this.provider.setenv(name,value);
					if(name==='GNOME_KEYRING_PID'){
						const parsed=/^\s*[+-]?\d+/.exec(value);
						if(parsed)this.pid=Number(parsed[0]);
					}
				}
			}else this.warn('gnome-keyring-daemon failed to start correctly, exit code: '+(result.status>>>8&255));
		}catch(error){this.warn('Failed to run gnome-keyring-daemon: '+String(error));}
		finally{pipe.closeRead();}
	}
	async keyringShutdown():Promise<void>{
		if(this.pid!==0){const pid=this.pid;this.pid=0;await this.provider.kill(pid,15);}
	}
	async startup():Promise<void>{if(this.started)return;await this.keyringStartup();this.started=true;}
	async shutdown():Promise<void>{if(!this.started)return;await this.keyringShutdown();this.started=false;}
	dispose():void{this.pipe?.closeWrite();this.pipe=undefined;}
}
