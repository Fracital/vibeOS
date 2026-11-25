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
		for(const path of Object.keys(bindings) as BindingPath[]){
			const binding=bindings[path],channel=this.channels[binding.channel];
			const apply=(value:unknown)=>{
				if(this.disposed)return;
				const actual=typeof value===typeof binding.fallback?value as number|boolean:binding.fallback;
				this.values.set(path,actual);
				this.send('property',{path,value:actual});
			};
			this.signals.push([channel,channel.connect('property-changed::'+path,(_,__,value)=>apply(value))]);
			apply(await channel.getProperty<number|boolean>(path,binding.fallback));
		}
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
