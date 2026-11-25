// xfce4-panel e801d6e2, plugins/actions/actions.c.
// GPL-2.0-or-later. SessionManager methods retain their upstream arguments.
import type { PlatformServices, SessionAction } from '../../../../vgtk/platform/index.ts';
import type { PanelProperties } from '../../panel-application.ts';

export const actionEntries = [
	['separator','','','','','',''],
	['logout-dialog','Log Out','_Log Out','Are you sure you want to log out?','Logging out in %d seconds.','xfsm-logout','system-log-out'],
	['logout','Log Out...','Log _Out...','','','xfsm-logout','system-log-out'],
	['switch-user','Switch User','_Switch User','','','xfsm-switch-user','system-users'],
	['lock-screen','Lock Screen','Loc_k Screen','','','xfsm-lock','system-lock-screen'],
	['hibernate','Hibernate','_Hibernate','Do you want to suspend to disk?','Hibernating computer in %d seconds.','xfsm-hibernate','system-hibernate'],
	['hybrid-sleep','Hybrid Sleep','_Hybrid Sleep','Do you want to hibernate and suspend the system?','Hibernating and Suspending computer in %d seconds.','xfsm-hibernate','system-hibernate'],
	['suspend','Suspend','Sus_pend','Do you want to suspend to RAM?','Suspending computer in %d seconds.','xfsm-suspend','system-suspend'],
	['restart','Restart','_Restart','Are you sure you want to restart?','Restarting computer in %d seconds.','xfsm-reboot','system-reboot'],
	['shutdown','Shut Down','Shut _Down','Are you sure you want to shut down?','Turning off computer in %d seconds.','xfsm-shutdown','system-shutdown'],
] as const;
export type ActionName = typeof actionEntries[number][0];
export const defaultArray = ['+lock-screen','+switch-user','+separator','+suspend','-hibernate','-hybrid-sleep','-separator','+shutdown','-restart','+separator','+logout'];
export interface ActionItem {name:ActionName;label:string;mnemonic:string;question:string;status:string;icon:string;allowed:boolean}
export interface ActionsState {appearance:number;title:string;items:ActionItem[]}
export interface ActionConfirmation {name:ActionName;title:string;question:string;status:string;remaining:number}

const sessionName='org.xfce.SessionManager';
const sessionPath='/org/xfce/SessionManager';
const capabilities:Partial<Record<ActionName,SessionAction>>={
	'logout-dialog':'logout',logout:'logout','switch-user':'switch-user','lock-screen':'lock',hibernate:'hibernate',suspend:'suspend',restart:'restart',shutdown:'shutdown',
};

export class ActionsPlugin {
	private pending:ActionItem|undefined;
	private timer:ReturnType<typeof setTimeout>|undefined;
	private state:ActionsState|undefined;

	constructor(private readonly services:Pick<PlatformServices,'session'|'bus'|'env'|'fs'|'icons'>,
		private readonly properties:PanelProperties, private readonly scale:number, private readonly iconSize:number,
		private readonly confirmation:(state:ActionConfirmation|null)=>void, private readonly reportError:(message:string)=>void) {}

	private async buttonTitle():Promise<string>{
		const type=Number(this.properties['button-title']??0);
		const user=this.services.env.USER||this.services.env.LOGNAME||'';
		if(type===3)return typeof this.properties['custom-title']==='string'?this.properties['custom-title']:'Session Menu';
		if(type===1)return user||'username';
		let record:string[]|undefined;
		try{
			const passwd=new TextDecoder().decode(await this.services.fs.readFile('/etc'+'/passwd'));
			record=passwd.split('\n').map(line=>line.split(':')).find(parts=>parts[0]===user);
		}catch{/* GLib identity fallback */}
		if(type===2)return record?.[2]??this.services.env.UID??'';
		const full=record?.[4]?.split(',')[0];
		return full&&full!=='Unknown'?full:user&&user!=='username'?user:'Little Mouse';
	}
	async snapshot():Promise<ActionsState>{
		const allowed=await this.services.session.capabilities();
		let hybrid=false;
		try{hybrid=(await this.services.bus.call(sessionName,sessionPath,sessionName,'CanHybridSleep','',[]))[0]===true;}catch{/* unsupported by host */}
		const items:ActionItem[]=[];
		const configured=Array.isArray(this.properties.items)?this.properties.items:defaultArray;
		for(const value of configured){
			if(typeof value!=='string'||!value.startsWith('+'))continue;
			const entry=actionEntries.find(e=>e[0]===value.slice(1));
			if(!entry)continue;
			const [name,label,mnemonic,question,status,icon,fallback]=entry;
			const capability=capabilities[name];
			const available=name==='separator'||(name==='hybrid-sleep'?hybrid:capability!==undefined&&allowed[capability]===true);
			const image=icon?(await this.services.icons.lookup(icon,this.iconSize,this.scale))?.url??(await this.services.icons.lookup(fallback,this.iconSize,this.scale))?.url??'':'';
			items.push({name,label,mnemonic,question,status,icon:image,allowed:available});
		}
		return this.state={appearance:Number(this.properties.appearance??1),title:await this.buttonTitle(),items};
	}

	async actionActivate(name:string):Promise<void>{
		const item=this.state?.items.find(i=>i.name===name&&i.allowed);
		if(!item||item.name==='separator'||this.pending)return;
		if(this.properties['ask-confirmation']!==false&&item.question&&item.status){
			this.pending=item;
			let remaining=30;
			const tick=()=>{
				if(this.pending!==item)return;
				if(remaining===0){void this.respond(true,true);return;}
				this.confirmation({name:item.name,title:item.label,question:item.question,status:item.status.replace('%d',String(remaining)),remaining});
				remaining--;this.timer=setTimeout(tick,1000);
			};
			tick();
		}else await this.invoke(item,false);
	}
	async respond(accept:boolean,unattended=false):Promise<void>{
		const item=this.pending;
		if(!item)return;
		clearTimeout(this.timer);this.timer=undefined;this.pending=undefined;
		this.confirmation(null);
		if(accept)await this.invoke(item,unattended);
	}
	private async invoke(item:ActionItem,unattended:boolean):Promise<void>{
		try{
			const allowSave=!unattended;
			const call=(method:string,signature:string,args:unknown[])=>this.services.bus.call(sessionName,sessionPath,sessionName,method,signature,args);
			switch(item.name){
				case 'logout-dialog':await call('Logout','bb',[false,allowSave]);break;
				case 'logout':await call('Logout','bb',[true,allowSave]);break;
				case 'restart':await call('Restart','b',[allowSave]);break;
				case 'shutdown':await call('Shutdown','b',[allowSave]);break;
				case 'hibernate':await call('Hibernate','',[]);break;
				case 'hybrid-sleep':await call('HybridSleep','',[]);break;
				case 'suspend':await call('Suspend','',[]);break;
				case 'switch-user':await call('SwitchUser','',[]);break;
				case 'lock-screen':await this.services.session.invoke('lock');break;
			}
		}catch(error){this.reportError('Failed to run action "'+item.label+'": '+String(error));}
	}
	dispose():void{clearTimeout(this.timer);this.pending=undefined;this.timer=undefined;}
}
