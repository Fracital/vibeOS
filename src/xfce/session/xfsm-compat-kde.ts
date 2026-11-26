// xfsm-compat-kde.c, f6e8535b (GPL-2.0-or-later).
import {shellArgv,type GuestSyncLauncher} from './guest-spawn.ts';
const truncate=(s:string,size:number)=>new TextDecoder().decode(new TextEncoder().encode(s).slice(0,size-1));
export class KdeCompatibility {
	private started=false;
	private readonly launcher:GuestSyncLauncher;
	private readonly warn:(message:string)=>void;
	constructor(launcher:GuestSyncLauncher,warn:(message:string)=>void){this.launcher=launcher;this.warn=warn;}
	async runTimeout(pid:number):Promise<void>{
		try{
			if(!this.launcher.waitForExit)throw Error('Guest child wait is unavailable');
			await this.launcher.waitForExit(pid);
		}catch(error){this.warn('Failed to wait for process '+pid+': '+String(error));}
	}
	async run(command:string):Promise<void>{
		const buffer=truncate('env DYLD_FORCE_FLAT_NAMESPACE= LD_BIND_NOW=true SESSION_MANAGER= '+command,2048);
		let argv:string[];
		try{argv=shellArgv(buffer);}
		catch(error){this.warn('Unable to parse "'+buffer+'": '+String(error));return;}
		try{
			if(!this.launcher.waitForExit)throw Error('Guest child wait is unavailable');
			const pid=await this.launcher.spawn(argv);
			if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Guest child did not start');
			await this.runTimeout(pid);
		}catch(error){this.warn('Unable to exec "'+buffer+'": '+String(error));}
	}
	async startup(networkId:string,screens:number):Promise<void>{
		if(this.started)return;
		await this.run('kdeinit4');
		await this.run(truncate('qdbus org.kde.klauncher /KLauncher setLaunchEnv SESSION_MANAGER "'+networkId+'"',256));
		if(screens>1)await this.run('qdbus org.kde.klauncher /KLauncher setLaunchEnv KDE_MULTIHEAD "true"');
		this.started=true;
	}
	async shutdown():Promise<void>{
		if(!this.started)return;
		await this.run('kdeinit4_shutdown');
		this.started=false;
	}
}
