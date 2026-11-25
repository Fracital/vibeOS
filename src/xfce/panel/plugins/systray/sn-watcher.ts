// xfce4-panel e801d6e2 plugins/systray/sn-backend.c, sn-watcher.xml.
// The watcher is hosted by the panel; the StatusIcons adapter is a bus client.
import type {Bus, Variant, Unsubscribe} from '../../../../vgtk/platform/types.ts';

export const watcherName = 'org.kde.StatusNotifierWatcher';
export const watcherPath = '/StatusNotifierWatcher';
const propertiesName = 'org.freedesktop.DBus.Properties';
const daemon = 'org.freedesktop.DBus';
const daemonPath = '/org/freedesktop/DBus';
const xml = '<interface name="'+watcherName+'">'+
	'<method name="RegisterStatusNotifierItem"><arg name="service" type="s" direction="in"/></method>'+
	'<method name="RegisterStatusNotifierHost"><arg name="service" type="s" direction="in"/></method>'+
	'<property name="RegisteredStatusNotifierItems" type="as" access="read"/>'+
	'<property name="IsStatusNotifierHostRegistered" type="b" access="read"/>'+
	'<property name="ProtocolVersion" type="i" access="read"/>'+
	'<signal name="StatusNotifierItemRegistered"><arg type="s" name="service"/></signal>'+
	'<signal name="StatusNotifierItemUnregistered"><arg type="s" name="service"/></signal>'+
	'<signal name="StatusNotifierHostRegistered"/></interface>';
const propertiesXml = '<interface name="'+propertiesName+'">'+
	'<method name="Get"><arg type="s" direction="in"/><arg type="s" direction="in"/><arg type="v" direction="out"/></method>'+
	'<method name="GetAll"><arg type="s" direction="in"/><arg type="a{sv}" direction="out"/></method>'+
	'<signal name="PropertiesChanged"><arg type="s"/><arg type="a{sv}"/><arg type="as"/></signal></interface>';
const invalid = (message:string) => Object.assign(new Error(message),{name:'org.freedesktop.DBus.Error.InvalidArgs'});
function validName(name:string):boolean{
	return name.length<=255 && (name.startsWith(':') ? /^:[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(name) : /^[A-Za-z_-][A-Za-z0-9_-]*(?:\.[A-Za-z_-][A-Za-z0-9_-]*)+$/.test(name));
}
const validPath=(path:string)=>/^\/(?:[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*)?$/.test(path);

export class SnWatcher {
	private items = new Map<string,string>();
	private cleanup:Unsubscribe[]=[];
	private owned=false;
	constructor(private readonly bus:Bus){}
	private properties():Record<string,Variant>{
		return {
			RegisteredStatusNotifierItems:{signature:'as',value:[...this.items.keys()]},
			IsStatusNotifierHostRegistered:{signature:'b',value:true},
			ProtocolVersion:{signature:'i',value:0},
		};
	}
	private changed():void{
		this.bus.emitSignal(watcherPath,propertiesName,'PropertiesChanged','sa{sv}as',[watcherName,Object.entries({RegisteredStatusNotifierItems:this.properties().RegisteredStatusNotifierItems}),[]]);
	}
	private register(service:unknown,sender?:string):void{
		if(typeof service!=='string')throw invalid('Invalid service');
		const busName=service.startsWith('/')?sender??'':service;
		const path=service.startsWith('/')?service:'/StatusNotifierItem';
		if(!validName(busName)||!validPath(path))throw invalid('Invalid bus name or object path');
		const key=busName+path;
		this.items.set(key,busName);
		this.changed();
		this.bus.emitSignal(watcherPath,watcherName,'StatusNotifierItemRegistered','s',[key]);
	}
	async start():Promise<void>{
		if(this.owned)return;
		try{
			this.cleanup.push(this.bus.exportObject(watcherPath,watcherName,{
				RegisterStatusNotifierItem:([service],sender)=>{this.register(service,sender);return [];},
				RegisterStatusNotifierHost:()=>[],
			},{methods:{RegisterStatusNotifierItem:{inSignature:'s',outSignature:''},RegisterStatusNotifierHost:{inSignature:'s',outSignature:''}},introspectionXml:xml}));
			this.cleanup.push(this.bus.exportObject(watcherPath,propertiesName,{
				Get:([iface,name])=>{
					const props=this.properties();
					if(iface!==watcherName||typeof name!=='string'||!Object.hasOwn(props,name))throw invalid('Unknown property');
					return [props[name]];
				},
				GetAll:([iface])=>[iface===watcherName?Object.entries(this.properties()):[]],
			},{methods:{Get:{inSignature:'ss',outSignature:'v'},GetAll:{inSignature:'s',outSignature:'a{sv}'}},introspectionXml:propertiesXml}));
			this.cleanup.push(this.bus.subscribe({sender:daemon,path:daemonPath,interfaceName:daemon,member:'NameOwnerChanged'},({args:[name,,owner]})=>{
				if(typeof name!=='string'||owner!=='')return;
				for(const [key,service] of this.items){
					if(service!==name)continue;
					this.items.delete(key);this.changed();
					this.bus.emitSignal(watcherPath,watcherName,'StatusNotifierItemUnregistered','s',[key]);
				}
			}));
			await this.bus.requestName(watcherName);
			this.owned=true;
		}catch(error){await this.dispose();throw error;}
	}
	async dispose():Promise<void>{
		for(const stop of this.cleanup.splice(0).reverse())stop();
		this.items.clear();
		if(this.owned){this.owned=false;await this.bus.releaseName(watcherName);}
	}
}
