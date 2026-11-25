// xfce4-panel e801d6e2, panel/main.c and panel/panel-dbus-service.c.
import type {NativePortHost,NativePortContext} from '../../vgtk/platform/nativePorts.ts';
import type {ProgramMessage} from '../../vgtk/shell.ts';
import {createWorker,type PanelWorker} from './panel.worker.ts';
import {SnWatcher} from './plugins/systray/sn-watcher.ts';
import {loadReal,type PanelProperties} from './panel-application.ts';

const service='org.xfce.Panel',path='/org/xfce/Panel';
export const methods={
	DisplayPreferencesDialog:{inSignature:'uu',outSignature:''},
	DisplayItemsDialog:{inSignature:'u',outSignature:''},
	Save:{inSignature:'',outSignature:''},
	AddNewItem:{inSignature:'sas',outSignature:''},
	PluginEvent:{inSignature:'ssv',outSignature:'b'},
	Terminate:{inSignature:'b',outSignature:''},
};
export function parsePanelEvent(text:string):[string,string,{signature:string;value:unknown}]{
	const [plugin,name,type,value,...rest]=text.split(':');
	if(!plugin||!name||rest.length||(type!==undefined&&value===undefined))throw Error('Invalid plugin event syntax specified. Use PLUGIN-NAME:NAME[:TYPE:VALUE].');
	switch(type){
		case undefined:return [plugin,name,{signature:'y',value:0}];
		case 'bool':return [plugin,name,{signature:'b',value:value==='true'}];
		case 'double':return [plugin,name,{signature:'d',value:Number.parseFloat(value)||0}];
		case 'int':case 'uint':return [plugin,name,{signature:type==='int'?'x':'t',value:(type==='int'?BigInt.asIntN:BigInt.asUintN)(64,BigInt(value||'0'))}];
		case 'string':return [plugin,name,{signature:'s',value}];
		default:throw Error('Invalid hint type "'+type+'". Valid types are bool, double, int, string and uint.');
	}
}
export async function start(host:NativePortHost,context:NativePortContext){
	let worker:PanelWorker|undefined;
	let watcher:SnWatcher|undefined;
	let active=true,owned=false,unexport:(()=>void)|undefined;
	let serial:Promise<unknown>=Promise.resolve();
	const run=<T>(fn:()=>Promise<T>):Promise<T>=>{
		const next=serial.catch(()=>{}).then(fn);serial=next;return next;
	};
	const ensureWorker=async()=>{
		if(worker)return worker;
		const config=loadReal(await context.services.xfconf.channel('xfce4-panel').getProperties('/') as PanelProperties);
		if(config.panels.some(panel=>panel.plugins.some(plugin=>plugin.name==='systray'))){
			watcher=new SnWatcher(context.services.bus);
			await watcher.start();
		}
		worker=await createWorker(context);
		await host.openView({kind:'dock'});
		await worker.receive({type:'ready'});
		return worker;
	};
	const stopWorker=async()=>{worker?.dispose();worker=undefined;await watcher?.dispose();watcher=undefined;await host.closeView();};
	const terminate=async(restart:boolean)=>{
		await worker?.save();await stopWorker();
		if(restart)await ensureWorker();
		else if(owned){unexport?.();unexport=undefined;await context.services.bus.releaseName(service);owned=false;}
	};
	const show=async(kind:'preferences'|'items',id:number)=>{(await ensureWorker()).showDialog(kind,id);};
	const remote=async(plugin:string,name:string,value:unknown)=>(await ensureWorker()).remoteEvent(plugin,name,value);
	const handlers={
		DisplayPreferencesDialog:(args:unknown[])=>run(async()=>{await show('preferences',Number(args[0]));return [];}),
		DisplayItemsDialog:(args:unknown[])=>run(async()=>{await show('items',Number(args[0]));return [];}),
		Save:()=>run(async()=>{await worker?.save();return [];}),
		AddNewItem:(args:unknown[])=>run(async()=>{await (await ensureWorker()).addNewItem(String(args[0]),Array.isArray(args[1])?args[1].map(String):[]);return [];}),
		PluginEvent:(args:unknown[])=>run(async()=>{const variant=args[2] as {value?:unknown}|undefined;return [await remote(String(args[0]),String(args[1]),variant?.value)];}),
		Terminate:(args:unknown[])=>run(async()=>{await terminate(args[0]===true);return [];}),
	};
	const own=async()=>{
		if(owned)return;
		unexport=context.services.bus.exportObject(path,service,handlers,{methods});
		try{await context.services.bus.requestName(service);owned=true;}
		catch(error){unexport();unexport=undefined;throw error;}
	};
	const launch=(argv:readonly string[])=>run(async()=>{
		let preferences:number|undefined,items:number|undefined,save=false,restart=false,quit=false,add:string|undefined,event:string|undefined;
		const args:string[]=[];
		for(let i=1;i<argv.length;i++){
			const arg=argv[i],eq=arg.indexOf('='),key=eq<0?arg:arg.slice(0,eq),value=eq<0?undefined:arg.slice(eq+1);
			const optionalId=()=>Math.max(0,Number.parseInt(value??(argv[i+1]&&!argv[i+1].startsWith('-')?argv[++i]:'0'),10)||0);
			switch(key){
				case '--preferences':case '-p':preferences=optionalId();break;
				case '--add-items':case '-a':items=optionalId();break;
				case '--save':case '-s':save=true;break;
				case '--restart':case '-r':restart=true;break;
				case '--quit':case '-q':quit=true;break;
				case '--add':add=value??argv[++i];break;
				case '--plugin-event':event=value??argv[++i];break;
				case '--socket-id':if(value===undefined)i++;break;
				case '--disable-wm-check':case '-d':break;
				default:args.push(arg);
			}
		}
		await own();await ensureWorker();
		if(preferences!==undefined)await show('preferences',preferences);
		else if(items!==undefined)await show('items',items);
		else if(save)await worker?.save();
		else if(add)await worker?.addNewItem(add,args);
		else if(restart||quit)await terminate(restart);
		else if(event){const [plugin,name,variant]=parsePanelEvent(event);await remote(plugin,name,variant.value);}
	});
	try{await launch(context.argv);}catch(error){await stopWorker();unexport?.();if(owned)await context.services.bus.releaseName(service);throw error;}
	return {
		receive(message:ProgramMessage){return run(async()=>{if(active)await worker?.receive(message);});},
		launch,
		async dispose(){active=false;await serial.catch(()=>{});await stopWorker();unexport?.();if(owned)await context.services.bus.releaseName(service);owned=false;},
	};
}
