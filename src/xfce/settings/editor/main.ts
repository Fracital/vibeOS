// xfce4-settings/xfce4-settings-editor/main.c
// aacc6077e924fc0947b906b5a45e1d86526bb6a1; (c) 2008-2012 Xfce.
// GPL-2.0-only. GTK CLI version and X11 plug branch remain unported.
import type { NativePortContext, NativePortHandle, NativePortHost, Variant } from '../../../vgtk/platform';
import { SettingsEditorBox } from './xfce-settings-editor-box';
import { propertyValue, type PropertyType } from './xfce-settings-prop-dialog';
export async function main(host:NativePortHost,context:NativePortContext):Promise<NativePortHandle>{
	const settings=context.services.xfconf.channel('xfce4-settings-editor');
	const editor=new SettingsEditorBox(context.services,context.send);
	let paned=180;
	try{
		const [panedVal,widthVal,heightVal]=await Promise.all([
			settings.getProperty<number>('/last/paned-position',180),
			settings.getProperty<number>('/last/window-width',640),
			settings.getProperty<number>('/last/window-height',500),
		]);
		paned=panedVal??180;
		const width=widthVal??640;
		const height=heightVal??500;
		await host.openView({title:'Settings Editor',width,height});
	}catch(error){editor.dispose();throw error;}
	return {
		async receive({type,payload}){
			try{
				if(type==='ready'){context.send('paned',paned);await editor.loadChannels();}
				else if(type==='select-channel'&&typeof payload==='string')await editor.selectChannel(payload);
				else if(type==='search'&&typeof payload==='string')editor.filter(payload);
				else if(type==='paned'&&typeof payload==='number'&&Number.isInteger(payload))paned=payload;
				else if(type==='set-property'){
					const {path,signature,value}=payload as {path:string;signature:PropertyType;value:string|boolean};
					const v=propertyValue(signature,value);if(v)await editor.setProperty(path,v);
				}else if(type==='set-inline'){
					const {path,signature,text}=payload as {path:string;signature:PropertyType;text:string};
					const v=propertyValue(signature,text);if(v)await editor.setProperty(path,v);
				}else if(type==='reset-property')await editor.resetProperty((payload as {path:string}).path,(payload as {confirmed:boolean}).confirmed);
				else if(type==='reset-channel')await editor.resetChannel(payload===true);
				else if(type==='refresh')await editor.loadChannels();
				else if(type==='monitor-start'){const {id,name}=payload as {id:number;name:string};editor.startMonitor(id,name);}
				else if(type==='monitor-stop'&&typeof payload==='number')editor.stopMonitor(payload);
				else if(type==='help')await context.services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-settings/editor');
			}catch(error){context.send('error',String(error));}
		},
		async beforeClose(geometry){
			if(!geometry.maximized&&!geometry.fullscreen){
				await settings.setProperty('/last/window-width',geometry.width,'i');
				await settings.setProperty('/last/window-height',geometry.height,'i');
				await settings.setProperty('/last/paned-position',paned,'i');
			}
		},
		dispose(){editor.dispose();}
	};
}
