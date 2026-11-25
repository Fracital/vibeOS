// libxfce4ui 4.21.9, libxfce4ui/xfce-dialogs.c: help response path.
// Uses the actual guest xfce4/help.rc, not page preferences.
import type {FileSystem, Launcher} from '../../vgtk/platform/types.ts';
export class Help {
	private readonly fs:FileSystem;
	private readonly launcher:Launcher;
	private readonly env:Readonly<Record<string,string>>;
	private readonly page:string;
	constructor(fs:FileSystem,launcher:Launcher,env:Readonly<Record<string,string>>,page:string){this.fs=fs;this.launcher=launcher;this.env=env;this.page=page;}
	private configHome():string {return this.env.XDG_CONFIG_HOME||this.env.HOME+'/.config';}
	private path():string {return this.configHome()+'/xfce4/help.rc';}
	private async read(path:string):Promise<string|undefined>{
		try{return new TextDecoder().decode(await this.fs.readFile(path));}
		catch(error){if(/ENOENT|not found|no such file/i.test(String(error)))return undefined;throw error;}
	}
	async autoOnline():Promise<boolean>{
		const dirs=[this.configHome(),...(this.env.XDG_CONFIG_DIRS||'/etc/xdg').split(':').filter(Boolean)];
		for(const dir of dirs){const rc=await this.read(dir+'/xfce4/help.rc');if(rc!==undefined)return /^auto-online\s*=\s*true\s*$/im.test(rc);}
		return false;
	}
	async autoToggled(active:boolean):Promise<void>{
		const rc=await this.read(this.path())??'';
		const entry='auto-online='+String(active);
		const next=/^auto-online\s*=.*$/m.test(rc)?rc.replace(/^auto-online\s*=.*$/m,entry):entry+'\n'+rc;
		await this.fs.mkdir(this.configHome()+'/xfce4',true);
		await this.fs.writeFileAtomic(this.path(),new TextEncoder().encode(next));
	}
	uri():string{
		const locale=(this.env.LC_ALL||this.env.LC_MESSAGES||this.env.LANG||'C').split('.')[0];
		// xfce_version_string from pinned libxfce4util 4.21.0 returns VERSION_SHORT.
		return 'https://docs.xfce.org/help.php?version=4.21&locale='+locale+'&component=xfwm4&page='+this.page;
	}
	async open():Promise<void>{await this.launcher.openUri(this.uri());}
	async response(accepted:boolean):Promise<void>{if(accepted)await this.open();else await this.autoToggled(false);}
}
