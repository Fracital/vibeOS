// StatusNotifier host client. The panel owns the watcher and its registration
// lifetime; this service reads its actual item list and item interfaces.
import type {Bus,StatusIcon,StatusIcons,Unsubscribe,Variant} from './types';
const watcher='org.kde.StatusNotifierWatcher',watcherPath='/StatusNotifierWatcher';
const itemInterface='org.kde.StatusNotifierItem',properties='org.freedesktop.DBus.Properties';
const daemon='org.freedesktop.DBus',daemonPath='/org/freedesktop/DBus';
const missing=(error:unknown)=>error instanceof Error&&[
	'org.freedesktop.DBus.Error.NameHasNoOwner','org.freedesktop.DBus.Error.ServiceUnknown',
	'org.freedesktop.DBus.Error.UnknownObject','org.freedesktop.DBus.Error.UnknownMethod',
].includes(error.name);
function address(id:string):{service:string;path:string}|undefined{
	const i=id.indexOf('/');
	const service=i<0?id:id.slice(0,i),path=i<0?'/StatusNotifierItem':id.slice(i);
	if(!service||!/^[:A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(service)||!/^\/(?:[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*)?$/.test(path))return;
	return {service,path};
}
function dictionary(input:unknown):Map<string,Variant>{
	if(!Array.isArray(input))throw Error('Invalid SNI properties dictionary');
	return new Map(input as [string,Variant][]);
}
export class GuestStatusIcons implements StatusIcons {
	private items:StatusIcon[]=[];
	private listeners=new Set<(items:StatusIcon[])=>void>();
	private watcherStops:Unsubscribe[]=[];
	private itemStops=new Map<string,Unsubscribe[]>();
	private generation=0;
	private dirty=false;
	private running=false;
	private disposed=false;
	constructor(private readonly bus:Bus,private readonly report:(error:unknown)=>void=console.error){}
	list():StatusIcon[]{return structuredClone(this.items);}
	subscribe(callback:(items:StatusIcon[])=>void):Unsubscribe{
		if(this.disposed)throw Error('StatusNotifier client disposed');
		this.listeners.add(callback);
		if(this.listeners.size===1){
			this.watcherStops.push(this.bus.subscribe({sender:watcher,path:watcherPath,interfaceName:watcher},()=>this.refresh()));
			this.watcherStops.push(this.bus.subscribe({sender:watcher,path:watcherPath,interfaceName:properties,member:'PropertiesChanged'},()=>this.refresh()));
			this.watcherStops.push(this.bus.subscribe({sender:daemon,path:daemonPath,interfaceName:daemon,member:'NameOwnerChanged'},signal=>{
				if(signal.args[0]===watcher||this.items.some(item=>item.service===signal.args[0]))this.refresh();
			}));
			this.refresh();
		}
		return ()=>{this.listeners.delete(callback);if(!this.listeners.size)this.stop();};
	}
	private stop():void{
		this.generation++;
		for(const stop of this.watcherStops.splice(0))stop();
		for(const stops of this.itemStops.values())for(const stop of stops)stop();
		this.itemStops.clear();this.items=[];this.dirty=false;
	}
	private refresh():void{
		if(this.disposed||!this.listeners.size)return;
		this.dirty=true;
		if(this.running)return;
		this.running=true;
		void (async()=>{
			while(this.dirty&&!this.disposed&&this.listeners.size){
				this.dirty=false;const generation=this.generation;
				try{await this.read(generation);}catch(error){this.report(error);}
			}
		})().finally(()=>{this.running=false;if(this.dirty)this.refresh();});
	}
	private async read(generation:number):Promise<void>{
		let ids:string[];
		try{
			const [result]=await this.bus.call(watcher,watcherPath,properties,'Get','ss',[watcher,'RegisteredStatusNotifierItems']);
			const value=(result as Variant)?.value;
			if(!Array.isArray(value)||!value.every(id=>typeof id==='string'))throw Error('Invalid watcher registration list');
			ids=[...new Set(value as string[])];
		}catch(error){if(!missing(error))throw error;ids=[];}
		if(generation!==this.generation)return;
		for(const [id,stops] of this.itemStops)if(!ids.includes(id)){for(const stop of stops)stop();this.itemStops.delete(id);}
		for(const id of ids){
			const target=address(id);if(!target||this.itemStops.has(id))continue;
			const match={sender:target.service,path:target.path};
			this.itemStops.set(id,[
				this.bus.subscribe({...match,interfaceName:itemInterface},()=>this.refresh()),
				this.bus.subscribe({...match,interfaceName:properties,member:'PropertiesChanged'},()=>this.refresh()),
			]);
		}
		const items:StatusIcon[]=[];
		for(const id of ids){
			const target=address(id);if(!target)continue;
			try{
				const [raw]=await this.bus.call(target.service,target.path,properties,'GetAll','s',[itemInterface]);
				const props=dictionary(raw);
				const str=(name:string)=>{const value=props.get(name)?.value;return typeof value==='string'?value:undefined;};
				const tooltip=props.get('ToolTip')?.value;
				items.push({id,...target,title:str('Title')??'',status:str('Status')??'Passive',iconName:str('IconName'),
					attentionIconName:str('AttentionIconName'),menuPath:str('Menu'),itemIsMenu:props.get('ItemIsMenu')?.value===true,
					tooltip:Array.isArray(tooltip)?[tooltip[2],tooltip[3]].filter(v=>typeof v==='string'&&v).join('\n'):undefined,
				});
			}catch(error){if(!missing(error))this.report(error);}
		}
		if(generation!==this.generation||this.disposed)return;
		if(JSON.stringify(this.items)===JSON.stringify(items))return;
		this.items=items;
		for(const callback of [...this.listeners])try{callback(this.list());}catch(error){this.report(error);}
	}
	private async invoke(id:string,method:string,signature:string,args:unknown[]):Promise<void>{
		const item=this.items.find(item=>item.id===id);
		if(!item)throw Error('StatusNotifier item no longer registered: '+id);
		await this.bus.call(item.service,item.path,itemInterface,method,signature,args);
	}
	activate(id:string,x:number,y:number):Promise<void>{return this.invoke(id,'Activate','ii',[Math.trunc(x),Math.trunc(y)]);}
	secondaryActivate(id:string,x:number,y:number):Promise<void>{return this.invoke(id,'SecondaryActivate','ii',[Math.trunc(x),Math.trunc(y)]);}
	contextMenu(id:string,x:number,y:number):Promise<void>{return this.invoke(id,'ContextMenu','ii',[Math.trunc(x),Math.trunc(y)]);}
	scroll(id:string,delta:number,orientation:'horizontal'|'vertical'):Promise<void>{return this.invoke(id,'Scroll','is',[Math.trunc(delta),orientation]);}
	dispose():void{if(this.disposed)return;this.disposed=true;this.listeners.clear();this.stop();}
}
