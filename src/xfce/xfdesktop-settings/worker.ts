// xfdesktop 4.21.1, settings/main.c and xfdesktop-settings.h, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later.
// GTK widget signals cross the native shell message boundary; all guest
// filesystem and xfconf access remains in the worker.
import type { CloneValue, ProgramMessage } from '../../vgtk';
import { listGuestDirectory, type NativePortContext, type NativePortHandle, type NativePortHost, type NativeCloseGeometry, type XfconfValue } from '../../vgtk/platform';
import { SettingsBindings } from './bindings';
import { BackgroundSettings, cb_xfdesktop_chk_cycle_backdrop_toggled, cb_combo_backdrop_cycle_period_change, cb_xfdesktop_combo_image_style_changed, cb_xfdesktop_combo_color_changed } from './xfdesktop-background-settings';
import { xfdesktop_menu_settings_init } from './xfdesktop-menu-settings';
import { xfdesktop_icon_settings_init, cb_xfdesktop_spin_icon_size_changed, type IconSizeTimer } from './xfdesktop-icon-settings';
import { xfdesktop_file_icon_settings_init, cb_special_icon_toggled, type SpecialIconRow } from './xfdesktop-file-icon-settings';
import { DesktopAccelerators } from './xfdesktop-keyboard-shortcuts';
import { xfdesktop_keyboard_shortcut_settings_init } from './xfdesktop-keyboard-shortcuts-settings';
import { xfce_shortcuts_editor_validate_shortcut, xfce_shortcuts_editor_shortcut_clear_clicked, xfce_shortcuts_editor_shortcut_reset_clicked } from './xfce-shortcuts-editor';
import { xfdesktop_settings_default_size, xfdesktop_settings_response } from './main';

export async function start(host:NativePortHost,ctx:NativePortContext):Promise<NativePortHandle>{
	const channel=ctx.services.xfconf.channel('xfce4-desktop');
	await channel.prefetch('/');
	const send=(type:string,payload:unknown)=>ctx.send(type,payload as CloneValue);
	const error=(message:string)=>send('error',message);
	let background:BackgroundSettings|undefined;
	const bindings=new SettingsBindings(channel,(widget,property,value)=>{
		send('setting',{widget,property,value});
		if(!background||property!=='active')return;
		if(widget==='combo_style')cb_xfdesktop_combo_image_style_changed(background);
		else if(widget==='combo_colors')cb_xfdesktop_combo_color_changed(background);
		else if(widget==='chk_cycle_backdrop')cb_xfdesktop_chk_cycle_backdrop_toggled(background);
		else if(widget==='combo_cycle_backdrop_period')cb_combo_backdrop_cycle_period_change(background);
	});
	const size=await xfdesktop_settings_default_size(channel);
	await host.openView({title:'Desktop',width:size.width>0?size.width:653,height:size.height>0?size.height:563,resizable:true});
	let dead=false,shortcutsReady=false;
	let tree:SpecialIconRow[]=[];
	const iconTimer:IconSizeTimer={value:48};
	const iconUrls:Record<string,string>={};
	const accelerators=new DesktopAccelerators(ctx.services.fs,ctx.services.env,()=>publishShortcuts());
	function publishShortcuts(){if(!dead&&shortcutsReady)send('shortcuts',{sections:xfdesktop_keyboard_shortcut_settings_init(accelerators),icons:iconUrls});}
	try{
		await accelerators.xfdesktop_keyboard_shortcuts_init();
		background=new BackgroundSettings(bindings,ctx.services,ctx.id,snapshot=>send('background',snapshot),error);
		await background.xfdesktop_background_settings_init();
		await xfdesktop_menu_settings_init(bindings);
		await xfdesktop_icon_settings_init(bindings);
		tree=await xfdesktop_file_icon_settings_init(bindings,ctx.services.icons);
		send('special-icons',tree);
		for(const name of ['edit-clear','edit-undo','help-browser','window-close']){
			const icon=await ctx.services.icons.lookup(name,16);
			if(icon)iconUrls[name]=icon.url;
		}
		shortcutsReady=true;publishShortcuts();
	}catch(e){error(String(e));}
	const dispose=async()=>{
		if(dead)return;dead=true;
		if(iconTimer.timer!==undefined)clearTimeout(iconTimer.timer);
		await background?.xfdesktop_background_settings_destroy();
		bindings.dispose();await accelerators.xfdesktop_keyboard_shortcuts_shutdown();
	};
	return {
		async receive(message:ProgramMessage){
			if(dead)return;
			try{
				switch(message.type){
					case 'setting':{
						const {widget,property,value}=message.payload as {widget:string;property:string;value:XfconfValue};
						if(widget==='chk_apply_to_all'&&typeof value==='boolean'){await background?.apply_to_all(value);break;}
						if(widget==='spin_icon_size'&&typeof value==='number'){cb_xfdesktop_spin_icon_size_changed(bindings,iconTimer,value,e=>error(String(e)));break;}
						const changed=await bindings.change(widget,property,value);
						if(changed&&widget==='combo_orientation')send('arrange-confirm','Would you like to arrange all existing\nicons according to the selected orientation?');
						break;
					}
					case 'arrange':await ctx.services.launcher.spawn(['xfdesktop','--arrange']);break;
					case 'folder':await background?.cb_folder_selection_changed(String(message.payload));break;
					case 'folder-list':{
						const {path,generation}=message.payload as {path:string;generation:number};
						try{send('folder-list',{path,generation,entries:await listGuestDirectory(ctx.services.fs,path,{foldersOnly:true})});}
						catch(e){send('folder-list',{path,generation,entries:[]});error(String(e));}
						break;
					}
					case 'image':await background?.select(String(message.payload));break;
					case 'folder-apply':await background?.cb_folder_apply_clicked();break;
					case 'special-toggle':await cb_special_icon_toggled(channel,tree,message.payload as number[]);send('special-icons',tree);break;
					case 'shortcut-edit':{
						const {path,shortcut}=message.payload as {path:string;shortcut:string};
						const conflict=await xfce_shortcuts_editor_validate_shortcut(accelerators,path,shortcut);
						send('shortcut-result',{path,conflict});publishShortcuts();break;
					}
					case 'shortcut-clear':await xfce_shortcuts_editor_shortcut_clear_clicked(accelerators,String(message.payload));publishShortcuts();break;
					case 'shortcut-reset':{
						const path=String(message.payload);const conflict=await xfce_shortcuts_editor_shortcut_reset_clicked(accelerators,path);
						send('shortcut-result',{path,conflict});publishShortcuts();break;
					}
					case 'help':await ctx.services.launcher.spawn(['xfce4-help','xfdesktop','start']);break;
				}
			}catch(e){error(String(e));}
		},
		beforeClose:async(geometry:NativeCloseGeometry)=>xfdesktop_settings_response(channel,geometry),
		dispose,
	};
}
