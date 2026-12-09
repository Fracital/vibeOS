// xfce4-settings/dialogs/mouse-settings/main.c, aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2004-2026 The Xfce development team. GPL-2.0-or-later.
// Worker slice: GTK formatting and bindings. X11/Wayland device discovery,
// Xcursor theme rendering, widget callbacks and main dialog are pending.
// Do not invent physical pointer devices in a browser.
import type { PlatformServices, XfconfChannel } from '../../../vgtk/platform';
import type { CloneValue } from '../../../vgtk/shell';

export function mouseSettingsFormatValuePx(value:number):string { return value+' px'; }
export function mouseSettingsFormatValueMs(value:number):string { return value+' ms'; }
export function mouseSettingsFormatValueS(value:number):string { return value.toFixed(1)+' s'; }

// C 1900-2023. Defaults from common/resources/mouse-dialog.glade.
export const bindings = {
	'/DisableTouchpadWhileTyping':{channel:'pointers',signature:'b',fallback:false},
	'/DisableTouchpadDuration':{channel:'pointers',signature:'d',fallback:2},
	'/Gtk/CursorThemeSize':{channel:'xsettings',signature:'i',fallback:24},
	'/Net/DndDragThreshold':{channel:'xsettings',signature:'i',fallback:8},
	'/Net/DoubleClickTime':{channel:'xsettings',signature:'i',fallback:250},
	'/Net/DoubleClickDistance':{channel:'xsettings',signature:'i',fallback:4},
	'/Gtk/EnablePrimaryPaste':{channel:'xsettings',signature:'b',fallback:true},
} as const;
export type BindingPath=keyof typeof bindings;
type Send=(type:string,payload?:CloneValue)=>void;

export class MouseSettings {
	private readonly channels:Record<'xsettings'|'pointers',XfconfChannel>;
	private readonly signals:[XfconfChannel,number][]=[];
	private readonly values=new Map<BindingPath,number|boolean>();
	private disposed=false;
	constructor(services:Pick<PlatformServices,'xfconf'>,private readonly send:Send){
		this.channels={xsettings:services.xfconf.channel('xsettings'),pointers:services.xfconf.channel('pointers')};
	}
	async init():Promise<void>{
		await Promise.all((Object.keys(bindings) as BindingPath[]).map(async path=>{
			const binding=bindings[path],channel=this.channels[binding.channel];
			const apply=(value:unknown)=>{
				if(this.disposed)return;
				const actual=typeof value===typeof binding.fallback?value as number|boolean:binding.fallback;
				this.values.set(path,actual);
				this.send('property',{path,value:actual});
			};
			this.signals.push([channel,channel.connect('property-changed::'+path,(_,__,value)=>apply(value))]);
			apply(await channel.getProperty<number|boolean>(path,binding.fallback));
		}));
	}
	publish():void{for(const [path,value] of this.values)this.send('property',{path,value});}
	async setBinding(path:BindingPath,value:number|boolean):Promise<void>{
		if(!Object.hasOwn(bindings,path))throw Error('Unknown mouse setting: '+path);
		const binding=bindings[path];
		if(binding.signature==='b'?typeof value!=='boolean':
			typeof value!=='number'||!Number.isFinite(value)||binding.signature==='i'&&!Number.isInteger(value))throw TypeError(path);
		await this.channels[binding.channel].setProperty(path,value,binding.signature);
	}
	dispose():void{
		this.disposed=true;
		for(const [channel,id] of this.signals.splice(0))channel.disconnect(id);
	}
}

// C 431-610: populate from actual cursor directories, not browser CSS themes.
// Xcursor surface decoding and device-specific XInput controls remain pending.
import {ini} from '../../../vgtk/platform/guestIcons';
import type {NativePortContext,NativePortHost,NativePortHandle} from '../../../vgtk/platform';
export interface CursorTheme {id:string;name:string;comment:string;path:string}
export async function cursorThemes(services:Pick<PlatformServices,'fs'|'env'>):Promise<CursorTheme[]>{
	const {fs,env}=services,home=env.HOME||'/home/user';
	const roots=(env.XCURSOR_PATH||home+'/.icons:/usr/share/icons:/usr/share/pixmaps:/usr/X11R6/lib/X11/icons').split(':').map(p=>p.startsWith('~/')?home+p.slice(1):p);
	const result:CursorTheme[]=[{id:'default',name:'Default',comment:'',path:''}];
	const locale=(env.LC_ALL||env.LC_MESSAGES||env.LANG||'C').replace(/\.[^@]+/,'');
	const listings=await Promise.all(roots.map(root=>fs.readDir(root).then(names=>({root,names}),()=>({root,names:[] as string[]}))));
	const candidates=listings.flatMap(({root,names})=>names.map(name=>({root,name})));
	const resolved=await Promise.all(candidates.map(async({root,name})=>{
		const path=root+'/'+name+'/cursors';
		try{if(!(await fs.stat(path)).directory)return undefined;}catch{return undefined;}
		let displayName=name,comment='';
		try{
			const group=ini(new TextDecoder().decode(await fs.readFile(root+'/'+name+'/index.theme'))).get('Icon Theme');
			const localized=(key:string)=>group?.get(key+'['+locale+']')??group?.get(key+'['+locale.split(/[_@]/)[0]+']')??group?.get(key);
			displayName=localized('Name')??name;comment=localized('Comment')??'';
		}catch{}
		return {id:name,name:displayName,comment,path} satisfies CursorTheme;
	}));
	for(const item of resolved)if(item)result.push(item);
	return result;
}

export async function main(host:NativePortHost,context:NativePortContext):Promise<NativePortHandle>{
	const settings=new MouseSettings(context.services,context.send),channel=context.services.xfconf.channel('xsettings');
	let themes:CursorTheme[]=[];
	const publishThemes=async()=>context.send('themes',{themes:themes.map(t=>({...t})),selected:await channel.getProperty<string>('/Gtk/CursorThemeName','default')});
	const signal=channel.connect('property-changed::/Gtk/CursorThemeName',()=>{void publishThemes().catch(e=>context.send('error',String(e)));});
	try{
		[themes]=await Promise.all([
			cursorThemes(context.services),
			settings.init(),
			host.openView({title:'Mouse and Touchpad',width:500,height:450}),
		]);
	}
	catch(error){channel.disconnect(signal);settings.dispose();throw error;}
	return {async receive({type,payload}){
		try{
			if(type==='ready'){settings.publish();await publishThemes();}
			else if(type==='set-binding'){const {path,value}=payload as {path:BindingPath;value:number|boolean};await settings.setBinding(path,value);}
			else if(type==='set-theme'&&typeof payload==='string'&&themes.some(t=>t.id===payload))await channel.setProperty('/Gtk/CursorThemeName',payload,'s');
			else if(type==='help')await context.services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-settings/mouse');
		}catch(error){context.send('error',String(error));}
	},dispose(){channel.disconnect(signal);settings.dispose();}};
}
