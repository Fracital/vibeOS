// GDBus client service on the actual session bus. No synthetic name registry.
import type { DBusPeer, DBusMessage, DBusSignal } from './nativePorts';
import type { Bus, BusHandler, BusMatch, BusSignal, Unsubscribe } from './types';

const busName='org.freedesktop.DBus';
const stringField=(message:DBusMessage,code:number)=>String(message.fields.get(code)?.value??'');
const escapeXml=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
function splitSignature(signature:string):string[]{
	const result:string[]=[];
	const one=(i:number):number=>{
		const c=signature[i++];
		if(c==='a')return one(i);
		if(c==='('||c==='{'){
			const end=c==='('?')':'}';
			while(i<signature.length&&signature[i]!==end)i=one(i);
			if(signature[i]!==end)throw Error('Invalid D-Bus signature '+signature);
			return i+1;
		}
		if(!c||!'ybnqiuxtdsoghv'.includes(c))throw Error('Invalid D-Bus signature '+signature);
		return i;
	};
	for(let i=0;i<signature.length;){const end=one(i);result.push(signature.slice(i,end));i=end;}
	return result;
}
// g_dbus_connection's generic interfaces, which every exported path answers
const standardXml='<interface name="org.freedesktop.DBus.Properties"><method name="Get"><arg type="s" name="interface_name" direction="in"/><arg type="s" name="property_name" direction="in"/><arg type="v" name="value" direction="out"/></method><method name="GetAll"><arg type="s" name="interface_name" direction="in"/><arg type="a{sv}" name="properties" direction="out"/></method><method name="Set"><arg type="s" name="interface_name" direction="in"/><arg type="s" name="property_name" direction="in"/><arg type="v" name="value" direction="in"/></method><signal name="PropertiesChanged"><arg type="s" name="interface_name"/><arg type="a{sv}" name="changed_properties"/><arg type="as" name="invalidated_properties"/></signal></interface>'+
	'<interface name="org.freedesktop.DBus.Introspectable"><method name="Introspect"><arg type="s" name="xml_data" direction="out"/></method></interface>'+
	'<interface name="org.freedesktop.DBus.Peer"><method name="Ping"/><method name="GetMachineId"><arg type="s" name="machine_uuid" direction="out"/></method></interface>';
interface Exported {handlers:Record<string,BusHandler>;methods:Record<string,{inSignature:string;outSignature:string}>;xml?:string}
export class NativeBus implements Bus {
	private readonly objects=new Map<string,Map<string,Exported>>();
	private readonly owners=new Map<string,string>();
	private readonly subscriptions=new Set<{match:BusMatch;callback:(signal:BusSignal)=>void}>();
	private readonly rules=new Map<string,number>();
	private readonly unsub:Unsubscribe[];
	private readonly names=new Set<string>();
	constructor(private readonly peer:DBusPeer,private readonly readBody:(message:DBusMessage)=>unknown[]){
		this.unsub=[peer.onMessage(message=>{if(message.type===1)void this.dispatch(message);}),peer.onSignal(signal=>this.signal(signal))];
	}
	async initialize():Promise<void>{
		await this.peer.busCall('AddMatch','s',["type='signal',sender='org.freedesktop.DBus',interface='org.freedesktop.DBus',member='NameOwnerChanged'"]);
	}
	call(destination:string,path:string,interfaceName:string,method:string,signature:string,args:unknown[]):Promise<unknown[]>{
		return this.peer.call({destination,path,interface:interfaceName,member:method,signature,values:args});
	}
	private signal(signal:DBusSignal):void{
		if(signal.interface===busName&&signal.member==='NameOwnerChanged'){
			const [name,,owner]=signal.values??[];
			if(typeof name==='string'&&typeof owner==='string'){if(owner)this.owners.set(name,owner);else this.owners.delete(name);}
		}
		for(const {match,callback} of [...this.subscriptions]){
			if(match.sender&&signal.sender!==match.sender&&signal.sender!==this.owners.get(match.sender))continue;
			if(match.path&&match.path!==signal.path||match.interfaceName&&match.interfaceName!==signal.interface||match.member&&match.member!==signal.member)continue;
			callback({sender:signal.sender,path:signal.path,interfaceName:signal.interface,member:signal.member,signature:signal.signature??'',args:signal.values??[]});
		}
	}
	subscribe(match:BusMatch,callback:(signal:BusSignal)=>void):Unsubscribe{
		const record={match:{...match},callback};
		const fields=[['sender',match.sender],['path',match.path],['interface',match.interfaceName],['member',match.member]];
		for(const [,value] of fields)if(value&&/['\\\0]/.test(value))throw Error('Invalid D-Bus match');
		this.subscriptions.add(record);
		const rule=["type='signal'",...fields.filter(([,v])=>v).map(([k,v])=>k+"='"+v+"'")].join(',');
		const count=this.rules.get(rule)??0;this.rules.set(rule,count+1);
		if(!count)void this.peer.busCall('AddMatch','s',[rule]).catch(error=>console.error('D-Bus AddMatch failed',error));
		if(match.sender&&!match.sender.startsWith(':'))void this.peer.busCall('GetNameOwner','s',[match.sender]).then(([owner])=>{
			if(typeof owner==='string')this.owners.set(match.sender!,owner);
		},()=>{});
		return ()=>{
			if(!this.subscriptions.delete(record))return;
			const n=(this.rules.get(rule)??1)-1;
			if(n)this.rules.set(rule,n);else{this.rules.delete(rule);void this.peer.busCall('RemoveMatch','s',[rule]).catch(error=>console.error('D-Bus RemoveMatch failed',error));}
		};
	}
	exportObject(path:string,interfaceName:string,handlers:Record<string,BusHandler>,options?:{methods:Record<string,{inSignature:string;outSignature:string}>;introspectionXml?:string}):Unsubscribe{
		if(!options)throw Error('Native D-Bus object requires method signatures');
		for(const method of Object.keys(handlers)){
			const sig=options.methods[method];if(!sig)throw Error('Missing D-Bus signature: '+method);
			splitSignature(sig.inSignature);splitSignature(sig.outSignature);
		}
		let interfaces=this.objects.get(path);if(!interfaces)this.objects.set(path,interfaces=new Map());
		if(interfaces.has(interfaceName))throw Error('Duplicate D-Bus interface: '+path+' '+interfaceName);
		const exported={handlers,methods:options.methods,xml:options.introspectionXml};interfaces.set(interfaceName,exported);
		return ()=>{if(interfaces!.get(interfaceName)===exported)interfaces!.delete(interfaceName);if(!interfaces!.size)this.objects.delete(path);};
	}
	private async dispatch(message:DBusMessage):Promise<void>{
		const path=stringField(message,1),iface=stringField(message,2),member=stringField(message,3),sender=stringField(message,7);
		const objects=this.objects.get(path);
		const reply=(signature='',values:unknown[]=[],error?:string)=>{if(!(message.flags&1))this.peer.reply(message,signature,values,error);};
		if(iface==='org.freedesktop.DBus.Peer'&&member==='Ping'){reply();return;}
		if(objects&&iface==='org.freedesktop.DBus.Introspectable'&&member==='Introspect'){
			const xml=[...objects.entries()].map(([name,object])=>object.xml??('<interface name="'+escapeXml(name)+'">'+Object.entries(object.methods).map(([method,sig])=>'<method name="'+escapeXml(method)+'">'+splitSignature(sig.inSignature).map(type=>'<arg type="'+escapeXml(type)+'" direction="in"/>').join('')+splitSignature(sig.outSignature).map(type=>'<arg type="'+escapeXml(type)+'" direction="out"/>').join('')+'</method>').join('')+'</interface>')).join('');
			reply('s',['<node>'+standardXml+xml+'</node>']);return;
		}
		// the errors and texts of gdbusconnection.c obj_message_func and
		// distribute_method_call, so callers see what a GDBus peer answers
		const unknown=(text:string)=>reply('s',[text],'org.freedesktop.DBus.Error.UnknownMethod');
		if(!objects){unknown('Object does not exist at path \u201c'+path+'\u201d');return;}
		const object=objects.get(iface);
		if(!object){unknown('No such interface \u201c'+iface+'\u201d on object at path '+path);return;}
		const handler=object.handlers[member],signature=object.methods[member];
		if(!handler||!signature){unknown('No such method \u201c'+member+'\u201d');return;}
		if(stringField(message,8)!==signature.inSignature){reply('s',['Type of message, \u201c('+stringField(message,8)+')\u201d, does not match expected type \u201c('+signature.inSignature+')\u201d'],'org.freedesktop.DBus.Error.InvalidArgs');return;}
		try{reply(signature.outSignature,await handler(this.readBody(message),sender));}
		catch(error){reply('s',[error instanceof Error?error.message:String(error)],error instanceof Error&&/^[\w]+(?:\.[\w]+)+$/.test(error.name)?error.name:'org.freedesktop.DBus.Error.Failed');}
	}
	emitSignal(path:string,interfaceName:string,member:string,signature:string,args:unknown[]):void{
		this.peer.signal({path,interface:interfaceName,member,signature,values:args});
	}
	async requestName(name:string):Promise<void>{
		const [result]=await this.peer.busCall('RequestName','su',[name,4]); // DO_NOT_QUEUE
		if(result!==1&&result!==4)throw Error('Could not own D-Bus name: '+name);
		this.names.add(name);
	}
	async releaseName(name:string):Promise<void>{
		if(!this.names.has(name))return;
		const [result]=await this.peer.busCall('ReleaseName','s',[name]);
		if(result!==1&&result!==2&&result!==3)throw Error('D-Bus ReleaseName failed: '+name);
		this.names.delete(name);
	}
	dispose():void{for(const unsubscribe of this.unsub)unsubscribe();this.peer.close();this.objects.clear();this.subscriptions.clear();this.names.clear();}
}
