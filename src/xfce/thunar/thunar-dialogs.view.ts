// Thunar 4.21.7 c5787ce8, thunar-dialogs.c show_create and conflict response.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Filename input, real transient and response mapping. XfceFilenameInput
// warning text/locale and the full overwrite dialog remain to be ported.
import { GtkDialog, GtkMessageDialog } from '../../vgtk/widgets/window';
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkEntry } from '../../vgtk/widgets/entry';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkLabel } from '../../vgtk/widgets/label';
import type { ViewContext } from '../../vgtk/shell';
import { filenameExtension } from './thunar-util';
import type { ConflictResponse } from './thunar-transfer-job';

export function showCreateFileDialog(context:ViewContext,name:string,iconUrl:string,respond:(name:string|undefined)=>void):()=>void {
	if(!context.mountTransient){respond(undefined);return()=>{}}
	const dialog=new GtkDialog({title:'New Empty File...',modal:true,resizable:false,'default-width':300});
	const cancel=dialog.addButton('Cancel',-6);
	const create=dialog.addButton('Create',-5);
	dialog.setDefaultResponse(-5);
	const row=new GtkBox({orientation:'horizontal',spacing:6,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});
	const image=new GtkImage({src:iconUrl,'pixel-size':48});
	const content=new GtkBox({orientation:'vertical',spacing:3,hexpand:true});
	const label=new GtkLabel({label:'Enter the name:',xalign:0});
	const entry=new GtkEntry({text:name,hexpand:true});
	content.packStart(label);content.packStart(entry);row.packStart(image);row.packStart(content,true,true);dialog.getContentArea().packStart(row,true,true);
	const valid=()=>{const value=entry.getText();return !!value&&value!=='.'&&value!=='..'&&!value.includes('/')&&!value.includes('\0')&&new TextEncoder().encode(value).length<=255};
	const update=()=>create.setSensitive(valid());
	entry.connect('changed',update);update();
	let finished=false,release:()=>void=()=>{};
	const close=(result:string|undefined)=>{
		if(finished)return;finished=true;release();dialog.destroy();respond(result);
	};
	dialog.connect('response',(_sender,id:number)=>{if(id===-5){if(valid())close(entry.getText())}else close(undefined)});
	try{release=context.mountTransient(dialog);dialog.present();entry.grabFocus();entry.input.setSelectionRange(0,name.length-filenameExtension(name).length)}
	catch(error){close(undefined);throw error}
	void cancel;
	return()=>close(undefined);
}
export function showCopyConflictDialog(context:ViewContext,source:string,destination:string,respond:(response:ConflictResponse)=>void):()=>void{
	if(!context.mountTransient){respond('cancel');return()=>{}}
	const dialog=new GtkMessageDialog({title:'File already exists',modal:true,'message-type':'question',text:'The file "'+destination.slice(destination.lastIndexOf('/')+1)+'" already exists', 'secondary-text':'Copying "'+source+'" to "'+destination+'".'});
	dialog.addButton('Cancel',-6);dialog.addButton('Skip',1);dialog.addButton('Rename',2);
	dialog.setDefaultResponse(-6);
	let finished=false,release:()=>void=()=>{};
	const close=(response:ConflictResponse)=>{if(finished)return;finished=true;release();dialog.destroy();respond(response)};
	dialog.connect('response',(_sender,id:number)=>close(id===1?'skip':id===2?'rename':'cancel'));
	try{release=context.mountTransient(dialog);dialog.present()}
	catch(error){close('cancel');throw error}
	return()=>close('cancel');
}
