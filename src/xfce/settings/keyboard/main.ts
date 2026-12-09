// xfce4-settings/dialogs/keyboard-settings/main.c
// aacc6077e924fc0947b906b5a45e1d86526bb6a1, (c) 2008 Jannis Pohlmann.
// SPDX-License-Identifier: GPL-2.0-or-later
// GTK command-line parsing, version output and X11 plug are not ported here.
import { listGuestDirectory, type NativePortContext, type NativePortHandle, type NativePortHost } from '../../../vgtk/platform';
import { KeyboardSettings, type Binding } from './xfce-keyboard-settings';

export function parseShortcutsOption(argv:readonly string[]):{show:boolean;command?:string}{
	for(const arg of argv.slice(1)){
		if(arg==='--shortcuts')return {show:true};
		if(arg.startsWith('--shortcuts='))return {show:true,command:arg.slice(12)};
	}
	return {show:false};
}

export async function main(host:NativePortHost,context:NativePortContext):Promise<NativePortHandle>{
	const settings=new KeyboardSettings(context.services,context.send);
	const options=parseShortcutsOption(context.argv);
	let initialized=false;
	try{
		await Promise.all([
			settings.constructed(),
			host.openView({title:'Keyboard',width:460,height:490}),
		]);
		settings.publish();
	}catch(error){settings.dispose();throw error;}
	return {
		async receive({type,payload}){
			try{
				if(type==='ready'){
					settings.publish();
					if(!initialized&&options.show)context.send('show-shortcuts',{...options});
					initialized=true;
				}else if(type==='set-binding'){
					const p=payload as {path:Binding;value:boolean|number};await settings.setBinding(p.path,p.value);
				}else if(type==='command-folder'){
					const {path,generation}=payload as {path:string;generation:number};
					const entries=await listGuestDirectory(context.services.fs,path);
					context.send('command-directory',{path,generation,entries:entries.map(e=>({...e}))});
				}else if(type==='check-shortcut'){
					const {shortcut,request}=payload as {shortcut:string;request:number};
					const valid=!!shortcut&&shortcut!=='Return'&&shortcut!=='space';
					const info=valid?await settings.getShortcutInfo(shortcut):undefined;
					context.send('shortcut-check',{request,valid,conflict:info?{provider:info.provider.name,command:info.shortcut.command}:undefined});
				}else if(type==='save-shortcut'){
					const {old,shortcut,command,snotify,confirmed}=payload as {old?:string;shortcut:string;command:string;snotify:boolean;confirmed:boolean};
					if(!command)return;
					if(!await settings.validateShortcut(shortcut,async()=>confirmed))return;
					if(old)await settings.editShortcut(old,shortcut,command,snotify);
					else await settings.addShortcut(shortcut,command,snotify);
				}else if(type==='edit-command'){
					const {shortcut,command,snotify}=payload as {shortcut:string;command:string;snotify:boolean};
					if(command)await settings.editCommand(shortcut,command,snotify);
				}else if(type==='delete-shortcuts')await settings.deleteShortcuts(payload as string[]);
				else if(type==='reset-shortcuts')await settings.resetShortcuts(payload===true);
				else if(type==='help')await context.services.launcher.openUri('https://docs.xfce.org/xfce/xfce4-settings/keyboard');
			}catch(error){context.send('error',String(error));}
		},
		dispose(){settings.dispose();}
	};
}
