// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-util.c, page realm,
// plus the libxfce4ui 4.21.9 dialog helpers terminal-window.c calls
// (xfce_dialog_show_error, xfce_dialog_show_help, xfce_dialog_show_help_uri).
// Copyright (c) 2004-2008 os-cillation e.K. Written by Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Skipped from terminal-util.c:
// - is_active_changed and the layer-shell branch of activate_window: the
//   browser WM is not a wlr-layer-shell compositor.
// - the X11 _NET_ACTIVE_WINDOW branch of activate_window: the page has no X
//   server; the fallback branch (gtk_window_present) is what runs.
// - terminal_util_free_data: g_free for signal closure data, garbage
//   collected here.
// - terminal_util_get_process_cwd: reads /proc/<pid>/cwd, worker realm
//   (screen-get-working-directory in protocol.ts).
import type {ViewContext} from '../../vgtk/shell';
import {GtkWindow,GtkDialog,GtkMessageDialog} from '../../vgtk/widgets/window';
import {GtkCheckButton} from '../../vgtk/widgets/checkButton';
import {showAboutDialog,type GtkAboutDialog} from '../../vgtk/widgets/aboutDialog';

// libxfce4util 4.21.0 XFCE_LICENSE_GPL (xfce_builtin_license_GPL)
export const XFCE_LICENSE_GPL='This program is free software; you can redistribute it and/or modify it\n'+
	'under the terms of the GNU General Public License as published by the Free\n'+
	'Software Foundation; either version 2 of the License, or (at your option)\n'+
	'any later version.\n'+
	'\n'+
	'This program is distributed in the hope that it will be useful, but WITHOUT\n'+
	'ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or\n'+
	'FITNESS FOR A PARTICULAR PURPOSE.  See the GNU General Public License for\n'+
	'more details.\n'+
	'\n'+
	'You should have received a copy of the GNU General Public License along with\n'+
	'this program; if not, write to the Free Software Foundation, Inc., 51 Franklin\n'+
	'Street, Fifth Floor, Boston, MA 02110-1301, USA.\n';

// terminal_util_show_about_dialog arguments to gtk_show_about_dialog
export const aboutDialogProperties={
	authors:['Benedikt Meurer <benny@xfce.org>','Nick Schermer <nick@xfce.org>','Igor Zakharov <f2404@yandex.ru>',
		'Sergios - Anestis Kefalidis <sergioskefalidis@gmail.com>'],
	artists:['Francois Le Clainche <fleclainche@wanadoo.fr>'],
	comments:'Xfce Terminal Emulator',
	documenters:['Benedikt Meurer <benny@xfce.org>','Andrew Conkling <andrewski@fr.st>','Nick Schermer <nick@xfce.org>'],
	// meson.build copyright_year (COPYRIGHT_YEAR)
	copyright:'Copyright \u00a9 2003-2026 The Xfce development team',
	license:XFCE_LICENSE_GPL,
	'logo-icon-name':'org.xfce.terminal',
	'program-name':'xfce4-terminal',
	'translator-credits':'translator-credits',
	// VERSION_FULL is VERSION (xfce-revision.h.in)
	version:'1.2.0',
	website:'https://docs.xfce.org/apps/terminal/start',
	'website-label':'Visit Xfce Terminal website',
} as const;

export interface DialogHost {
	mountTransient?:ViewContext['mountTransient'];
	// xfce4/help.rc auto-online through the worker (help-auto-online)
	helpAutoOnline?:HelpAutoOnline;
}

// gtk_dialog_run replacement: GTK runs a nested main loop; the page resolves
// with the response and destroys the dialog afterwards, as the callers do.
export function runDialog(host:DialogHost,dialog:GtkDialog):Promise<number>{
	const mount=host.mountTransient;
	if(!mount){dialog.destroy();return Promise.reject(Error('Native terminal dialog requires ViewContext.mountTransient'));}
	return new Promise(resolve=>{
		let release:(()=>void)|undefined,done=false;
		const finish=(response:number)=>{
			if(done)return;done=true;
			resolve(response);
			release?.();dialog.destroy();
		};
		dialog.connect('response',(_d:unknown,response:unknown)=>finish(Number(response)));
		// GTK_RESPONSE_DELETE_EVENT when the WM closes the transient frame
		dialog.connect('destroy',()=>finish(-4));
		release=mount(dialog);
		dialog.present();
	});
}

// terminal_util_show_about_dialog: gtk_show_about_dialog (vgtk
// showAboutDialog), mapped as a transient of the window; links go to the
// worker (gtk_show_uri_on_window, open-uri)
export function terminalUtilShowAboutDialog(parent:GtkWindow,host:DialogHost,showUri:(uri:string)=>Promise<void>):GtkAboutDialog{
	const mount=host.mountTransient;
	if(!mount)throw Error('Native terminal dialog requires ViewContext.mountTransient');
	return showAboutDialog(parent,aboutDialogProperties,{mount:dialog=>mount(dialog),showUri});
}

// terminal_util_activate_window: not X11 and not layer shell, so
// gtk_window_present after the is-active check.
export function terminalUtilActivateWindow(window:GtkWindow):void{
	const element=window.element,doc=element.ownerDocument;
	if(!element.isConnected)throw Error('terminal_util_activate_window: window not realized');
	if(element.contains(doc.activeElement))return;
	window.present();
}

// xfce_message_dialog with one button, as xfce_dialog_show_error builds it
export function xfceDialogShowError(host:DialogHost,parent:GtkWindow|null,error:string|null,primary:string):Promise<number>{
	const dialog=new GtkMessageDialog({'message-type':'error',title:'',text:primary,'secondary-text':error??'',modal:parent!=null,'transient-for':parent??undefined});
	dialog.addButton('Close',-7);
	return runDialog(host,dialog);
}

// libxfce4util 4.21.0 xfce_version_string (VERSION_SHORT), libxfce4ui
// MANUAL_WEBSITE, and g_get_application_name set by main.c
const XFCE_VERSION_SHORT='4.21',MANUAL_WEBSITE='https://docs.xfce.org/help.php',APPLICATION_NAME='Xfce Terminal';

// xfce_dialog_show_help_with_version: the redirect URI. locale is
// setlocale (LC_MESSAGES) of the process, cut at the encoding.
export function xfceHelpUri(component:string|null,page:string|null,offset:string|null,locale:string|null,version=XFCE_VERSION_SHORT):string{
	let uri=MANUAL_WEBSITE+'?version='+version+'&locale='+(locale?locale.split('.')[0]:'C');
	if(component!=null)uri+='&component='+component;
	if(page!=null)uri+='&page='+page;
	if(offset!=null)uri+='&offset='+offset;
	return uri;
}

// xfce_dialog_show_help_uri: the worker spawns xfce-open --launch
// WebBrowser (open-uri) and replies with the error when that fails.
export async function xfceDialogShowHelpUri(host:DialogHost,parent:GtkWindow|null,uri:string,openUri:(uri:string)=>Promise<void>):Promise<void>{
	try{await openUri(uri);}
	catch(error){await xfceDialogShowError(host,parent,error instanceof Error?error.message:String(error),'Failed to open web browser for online documentation');}
}

// libxfce4ui xfce4/help.rc "auto-online", read and written by the worker
export interface HelpAutoOnline {
	read():Promise<boolean>;
	write(active:boolean):Promise<void>;
}
// xfce_dialog_show_help_with_version
export async function xfceDialogShowHelp(host:DialogHost,parent:GtkWindow|null,component:string|null,page:string|null,offset:string|null,
	locale:string|null,openUri:(uri:string)=>Promise<void>,autoOnline:HelpAutoOnline|undefined=host.helpAutoOnline):Promise<void>{
	const uri=xfceHelpUri(component,page,offset,locale);
	// check if we should automatically go online; without a worker channel
	// the rc file is unreadable, as xfce_rc_config_open returning NULL
	if(autoOnline&&await autoOnline.read()){await xfceDialogShowHelpUri(host,parent,uri,openUri);return;}
	const primary='Do you want to read the '+APPLICATION_NAME+' manual online?';
	const text='You will be redirected to the documentation website where the help pages are maintained and translated.';
	const dialog=new GtkMessageDialog({title:'Read the manual','message-type':'question',text:primary,'secondary-text':text,
		modal:parent!=null,'transient-for':parent??undefined,'icon-name':'dialog-question'});
	dialog.addButton('Cancel',-9);
	const yes=dialog.addButton('Read Online',-8);
	const button=new GtkCheckButton({label:'Always go directly to the online documentation',visible:true,halign:'end','margin-start':6,'margin-end':6,hexpand:true});
	dialog.getContentArea().packEnd(button,false,true);
	// xfce_dialog_show_help_auto_toggled
	button.connect('toggled',()=>void autoOnline?.write(button.getActive()).catch(error=>console.error('xfce_dialog_show_help:',error)));
	// don't focus the checkbutton
	dialog.setDefaultResponse(-8);
	yes.grabFocus();
	const response=await runDialog(host,dialog);
	// xfce_dialog_show_help_response: anything but Read Online unsets auto
	if(response===-8)await xfceDialogShowHelpUri(host,parent,uri,openUri);
	else await autoOnline?.write(false);
}
