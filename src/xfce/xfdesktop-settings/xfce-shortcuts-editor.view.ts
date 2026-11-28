// libxfce4ui 4.21.9, libxfce4kbd-private/xfce-shortcuts-editor.c and
// xfce-shortcut-dialog.c. SPDX-License-Identifier: GPL-2.0-or-later.
// GTK grid, section labels, linked edit/clear buttons, reset and capture.
// The capture dialog and the conflict warning are the shared libxfce4ui
// XfceShortcutDialog and xfce_dialog_show_warning; the editor keeps the
// xfdesktop section/action model and the worker's accel-map writes.
import { GtkBox,GtkButton,GtkGrid,GtkLabel,GtkScrolledWindow,GtkImage,acceleratorGetLabel,type GtkDialog,type ViewContext } from '../../vgtk';
import type { ShortcutEntry } from './xfdesktop-keyboard-shortcuts';
import { XfceShortcutDialog } from '../libxfce4ui/xfce-shortcut-dialog.view';
import { xfceMessageDialogNew, runXfceMessageDialog } from '../libxfce4ui/xfce-dialogs.view';
import { warningDialogSpec } from '../libxfce4ui/xfce-shortcuts';
export type EditorSection={name:string;entries:(ShortcutEntry&{accelerator:string})[]};
// gtk_accel_map_lookup_entry then gtk_accelerator_get_label, or "..." for an
// empty accelerator; the same label rules relabel the button after an
// accepted edit, a clear or a reset (gtk_accelerator_get_label elsewhere).
const labelFor=(accel:string):string=>accel?acceleratorGetLabel(accel):'...';
export class ShortcutsEditorView{
	readonly root=new GtkBox({orientation:'vertical',visible:true,vexpand:true});
	private grid=new GtkGrid({'column-spacing':12,'row-spacing':6,'margin-top':6,'margin-start':12,'margin-end':16,visible:true});
	private buttons=new Map<string,GtkButton>();
	private icons:Record<string,string>={};
	private captureDialog?:XfceShortcutDialog;
	// the pending "validate-shortcut" round trip to the worker, resolved by result()
	private validation?:{path:string;resolve:(valid:boolean)=>void};
	constructor(private context:ViewContext){
		Object.assign(this.root.element.style,{minHeight:'0',minWidth:'0'});
		Object.assign(this.grid.element.style,{gridTemplateColumns:'minmax(0,1fr) max-content',minWidth:'0'});
		const scroll=new GtkScrolledWindow({visible:true,hexpand:true,vexpand:true});scroll.add(this.grid);this.root.packStart(scroll,true,true);
	}
	// gtk_image_new_from_icon_name resolution for the vgtk images the capture
	// and warning dialogs build; the worker looks the names up (create_contents).
	private readonly iconSource=(name:string,_size:number):string|undefined=>this.icons[name];
	xfce_shortcuts_editor_create_contents(sections:EditorSection[],icons:Record<string,string>):void{
		// The editor is built once; later accel map changes from accels.scm
		// do not relabel its buttons.
		if(this.buttons.size)return;
		this.icons=icons;
		let row=0;
		for(const [index,section] of sections.entries()){
			if(index)this.grid.attach(new GtkLabel({label:'',visible:true}),0,row++,2);
			this.grid.attach(new GtkLabel({label:'<b>'+section.name+'</b>','use-markup':true,visible:true,hexpand:true,halign:'start'}),0,row++);
			for(const entry of section.entries){
				const label=(entry.label??'').replace(/_/g,'');
				this.grid.attach(new GtkLabel({label,visible:true,hexpand:true,halign:'start','margin-start':10,'tooltip-text':label,ellipsize:'end'}),0,row);
				const box=new GtkBox({orientation:'horizontal',spacing:4,visible:true});
				const linked=new GtkBox({orientation:'horizontal',spacing:0,visible:true});linked.addCssClass('linked');
				const shortcut=new GtkButton({label:labelFor(entry.accelerator),visible:true,'tooltip-text':'The current shortcut. Click to edit...'});
				this.buttons.set(entry.path,shortcut);
				shortcut.connect('clicked',()=>this.xfce_shortcuts_editor_shortcut_clicked(entry.path,label));
				const button=(icon:string,tip:string,action:()=>void)=>{
					const b=new GtkButton({visible:true,'tooltip-text':tip});
					b.add(new GtkImage({visible:true,'icon-name':icon,'pixel-size':16,src:icons[icon]}));b.connect('clicked',action);return b;
				};
				linked.packStart(shortcut,true,true);linked.packEnd(button('edit-clear','Clear the shortcut',()=>this.context.send('shortcut-clear',entry.path)),false,true);
				box.packStart(linked,true,true);box.packEnd(button('edit-undo','Restore the default shortcut',()=>this.context.send('shortcut-reset',entry.path)),false,false);
				this.grid.attach(box,1,row++);
			}
		}
	}
	// xfce_shortcuts_editor_shortcut_clicked: xfce_shortcut_dialog_new ("",
	// displayed_label, "") with the editor's validate-shortcut handler, run
	// transient to the settings window. The xfdesktop capture dialog has no
	// Clear button (provider "").
	private xfce_shortcuts_editor_shortcut_clicked(path:string,label:string):void{
		if(this.captureDialog)return;
		const dialog=new XfceShortcutDialog('',label,'',{
			label:acceleratorGetLabel,
			iconSource:this.iconSource,
			warning:(domain,text)=>this.context.send('warn',{domain,message:text}),
			// The worker runs xfce_shortcuts_editor_validate_shortcut and writes
			// the accel map; result() resolves this with whether to accept.
			validate:candidate=>new Promise<boolean>(resolve=>{
				this.validation={path,resolve};
				this.context.send('shortcut-edit',{path,shortcut:candidate});
			}),
		});
		this.captureDialog=dialog;
		void dialog.run(this.context.keyboardGrab,w=>this.mountDialog(w)).then(()=>{
			this.captureDialog=undefined;
			const pending=this.validation;
			if(pending&&pending.path===path){this.validation=undefined;pending.resolve(false);}
		});
	}
	// The worker's answer to shortcut-edit (validate), shortcut-clear or
	// shortcut-reset. A conflict shows xfce_dialog_show_warning on top of the
	// open capture dialog; the capture stays open and prompts again. A reset
	// conflict has no capture open, so the warning is a top-level dialog.
	result(path:string,conflict?:string,rejected=false):void{
		const pending=this.validation;
		if(pending&&pending.path===path){
			this.validation=undefined;
			// Keep the capture's validating state up (keys ignored) until the
			// warning closes, as the C's nested gtk_dialog_run does.
			if(conflict!==undefined)void this.showConflict(conflict).then(()=>pending.resolve(false));
			else pending.resolve(!rejected);
		}else if(conflict!==undefined)void this.showConflict(conflict);
	}
	// gtk_button_set_label after an accepted edit, a clear or a reset.
	setLabel(path:string,accelerator:string):void{this.buttons.get(path)?.setLabel(labelFor(accelerator));}
	// xfce_dialog_show_warning (toplevel, "This keyboard shortcut is currently
	// used by: '<name>'", "Keyboard shortcut already in use"): transient to the
	// capture dialog when one is open.
	private showConflict(command:string):Promise<number>{
		const parent=this.captureDialog?.dialog;
		const spec=warningDialogSpec('Keyboard shortcut already in use','This keyboard shortcut is currently used by: \''+command+'\'');
		const {dialog}=xfceMessageDialogNew(spec,{parent,iconSource:this.iconSource});
		return runXfceMessageDialog(dialog,w=>{const release=this.mountDialog(w);w.connect('destroy',()=>release());});
	}
	// ViewContext.mountTransient puts a child dialog on screen with the shared
	// WM frame; without it the dialog is an inert overlay in the native window
	// until that adapter lands. Returns an idempotent unmount.
	private mountDialog(dialog:GtkDialog):()=>void{
		if(this.context.mountTransient){
			const release=this.context.mountTransient(dialog);
			let done=false;
			return ()=>{if(!done){done=true;release();}};
		}
		const parent=this.context.root;
		const previous=parent.ownerDocument.activeElement as HTMLElement|null;
		const children=[...parent.children] as HTMLElement[];
		const inert=children.map(child=>child.inert);
		for(const child of children)child.inert=true;
		parent.append(dialog.element);
		let done=false;
		return ()=>{
			if(done)return;
			done=true;
			children.forEach((child,i)=>{child.inert=inert[i];});
			if(previous?.isConnected)previous.focus({preventScroll:true});
		};
	}
	dispose():void{
		// gtk_dialog_response (CANCEL) ends an open capture (xfce_shortcut_dialog_run).
		this.captureDialog?.dialog.response(-6);
		this.captureDialog=undefined;
		this.validation?.resolve(false);
		this.validation=undefined;
		this.root.destroy();
	}
}
