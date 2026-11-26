// xfce4-session f6e8535b, xfsm-shutdown.c. Frozen Broadway guest only.
// The manager owns this helper for its lifetime; no host power operations.
import type { FileSystem, SessionActions, SessionAction } from '../../vgtk/platform/types';
import type { XfconfChannel } from '../../vgtk/platform/xfconfChannel';
import { XfsmInhibitor } from './xfsm-inhibitor.ts';
import { InhibitionFlag } from './xfsm-inhibition.ts';
import { fallbackAuth, fallbackCanSleep, fallbackTryAction, type FallbackAction } from './xfsm-shutdown-fallback.ts';

export interface KioskSettings {shutdown:boolean; saveSession:boolean}
type KioskFs=Pick<FileSystem,'readFile'>;
const kioskDir='/etc/xdg/xfce4/kiosk';
const decoder=new TextDecoder();
async function read(fs:KioskFs,path:string):Promise<string|undefined>{
	try{return decoder.decode(await fs.readFile(path));}catch{return undefined;}
}
function parseRc(text:string|undefined):Map<string,Map<string,string>>{
	const groups=new Map<string,Map<string,string>>();
	let name='';
	for(const raw of (text??'').split(/\r?\n/)){
		const line=raw.trim();
		if(!line||line.startsWith('#'))continue;
		const header=/^\[([^\]]+)\]$/.exec(line);
		if(header){name=header[1];continue;}
		const i=line.indexOf('=');
		if(i<1)continue;
		let group=groups.get(name);
		if(!group)groups.set(name,group=new Map());
		group.set(line.slice(0,i).trim(),line.slice(i+1).trim());
	}
	return groups;
}
export function kioskAllows(value:string,user:string,groups:readonly string[]):boolean{
	// libxfce4util 4.21.0 xfce_kiosk_query, including its literal ALL/NONE
	// checks and comma-separated, untrimmed user/group tokens.
	if(!user)return false;
	if(value.slice(0,3)==='ALL'&&(value.length===3||value[4]===' '))return true;
	if(value==='NONE'||value.startsWith('NONE '))return false;
	return value.split(',').some(s=>s===user||(s.startsWith('%')&&groups.includes(s.slice(1))));
}
export async function loadKioskSettings(fs:KioskFs):Promise<KioskSettings>{
	const [passwd,group,common,module]=await Promise.all([
		read(fs,'/etc/passwd'),read(fs,'/etc/group'),read(fs,kioskDir+'/kioskrc'),read(fs,kioskDir+'/xfce4-session.kioskrc'),
	]);
	// vibeos-user.c fixes getuid/getgid/getgroups to 1000 and one group.
	// Read guest identities rather than the host or caller's USER variable.
	const user=passwd?.split('\n').map(l=>l.split(':')).find(v=>v[2]==='1000')?.[0]??'';
	const groups=group?.split('\n').map(l=>l.split(':')).filter(v=>v[2]==='1000').map(v=>v[0])??[];
	const rc=parseRc(common),local=parseRc(module);
	const get=(key:string)=>local.get('')?.get(key)??rc.get('xfce4-session')?.get(key)??rc.get('General')?.get('Default')??'ALL';
	return {shutdown:kioskAllows(get('Shutdown'),user,groups),saveSession:kioskAllows(get('SaveSession'),user,groups)};
}

type SleepAction='suspend'|'hibernate'|'hybrid-sleep';
export class XfsmGuestShutdown implements SessionActions{
	private disposed=false;
	readonly virtual:SessionActions;
	readonly inhibitors:XfsmInhibitor;
	readonly kiosk:KioskSettings;
	readonly channel:Pick<XfconfChannel,'getProperty'>;
	constructor(virtual:SessionActions,inhibitors:XfsmInhibitor,kiosk:KioskSettings,channel:Pick<XfconfChannel,'getProperty'>){
		this.virtual=virtual;this.inhibitors=inhibitors;this.kiosk=kiosk;this.channel=channel;
	}
	kioskCanShutdown():boolean{return this.kiosk.shutdown;}
	canSaveSession():boolean{return this.kiosk.saveSession;}
	canLogout():boolean{return !this.inhibitors.hasFlags(InhibitionFlag.Logout);}
	canPower(action:'shutdown'|'restart'):boolean{
		return this.canLogout()&&this.kioskCanShutdown()&&fallbackAuth(action);
	}
	canSleep(action:SleepAction):boolean{
		return !this.inhibitors.hasFlags(InhibitionFlag.Suspend)&&this.kioskCanShutdown()&&fallbackCanSleep(action)&&fallbackAuth(action);
	}
	canSwitchUser():boolean{
		// No XDG_SEAT_PATH or DisplayManager provider in the frozen guest.
		return false;
	}
	hasUpdatePrepared():boolean{
		// LOGIND_RUNNING() is false: no PackageKit call.
		return false;
	}
	async capabilities(){
		const {lock,logout}=await this.virtual.capabilities();
		return {lock,logout:logout&&this.canLogout(),shutdown:this.canPower('shutdown'),restart:this.canPower('restart'),
			suspend:this.canSleep('suspend'),hibernate:this.canSleep('hibernate'),'switch-user':this.canSwitchUser()};
	}
	private async lockScreen():Promise<void>{
		if(await this.channel.getProperty('/shutdown/LockScreen',false)){
			try{await this.virtual.invoke('lock');}catch{throw Error('Failed to lock the screen.');}
		}
	}
	async tryType(action:FallbackAction|'switch-user'):Promise<void>{
		if(this.disposed)throw Error('Session shutdown helper disposed');
		switch(action){
			case 'shutdown':case 'restart':
				if(!this.kioskCanShutdown())throw Error('Shutdown is blocked by the kiosk settings');
				return fallbackTryAction(action);
			case 'suspend':case 'hibernate':case 'hybrid-sleep':
				await this.lockScreen();
				return fallbackTryAction(action);
			case 'switch-user':
				throw Error('Display manager seat is unavailable');
		}
	}
	async invoke(action:SessionAction):Promise<void>{
		if(this.disposed)throw Error('Session shutdown helper disposed');
		if(action==='lock'){await this.virtual.invoke(action);return;}
		if(action==='logout'){
			if(!(await this.capabilities()).logout)throw Error('Session action unavailable: logout');
			await this.virtual.invoke(action);return;
		}
		await this.tryType(action);
	}
	dispose():void{this.disposed=true;}
}
