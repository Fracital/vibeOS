// libxfce4ui 4.21.9, libxfce4kbd-private/xfce-shortcuts-editor.c and
// xfce-shortcut-dialog.c. SPDX-License-Identifier: GPL-2.0-or-later.
// GTK grid, section labels, linked edit/clear buttons, reset and capture.
// Native keyboard grab and exact key-release semantics still require parity.
import { GtkBox,GtkButton,GtkGrid,GtkLabel,GtkScrolledWindow,GtkDialog,GtkImage,captureShortcut,type ViewContext } from '../../vgtk';
import type { ShortcutEntry } from './xfdesktop-keyboard-shortcuts';
export type EditorSection={name:string;entries:(ShortcutEntry&{accelerator:string})[]};
function displayLabel(accel:string):string{
	return accel?accel.replace(/<Primary>|<Control>/gi,'Ctrl+').replace(/<Shift>/gi,'Shift+').replace(/<Alt>/gi,'Alt+').replace(/<Super>/gi,'Super+').replace(/\b[a-z]$/,m=>m.toUpperCase()):'...';
}
export class ShortcutsEditorView{
	readonly root=new GtkBox({orientation:'vertical',visible:true,vexpand:true});
	private grid=new GtkGrid({'column-spacing':12,'row-spacing':6,'margin-top':6,'margin-start':12,'margin-end':16,visible:true});
	private buttons=new Map<string,GtkButton>();
	private capture?:{dialog:GtkDialog;release:()=>void;unmount:()=>void;path:string;label:string};
	constructor(private context:ViewContext){
		Object.assign(this.root.element.style,{minHeight:'0',minWidth:'0'});
		Object.assign(this.grid.element.style,{gridTemplateColumns:'minmax(0,1fr) max-content',minWidth:'0'});
		const scroll=new GtkScrolledWindow({visible:true,hexpand:true,vexpand:true});scroll.add(this.grid);this.root.packStart(scroll,true,true);
	}
	xfce_shortcuts_editor_create_contents(sections:EditorSection[],icons:Record<string,string>):void{
		// The editor is built once; later accel map changes from accels.scm
		// do not relabel its buttons.
		if(this.buttons.size)return;
		let row=0;
		for(const [index,section] of sections.entries()){
			if(index)this.grid.attach(new GtkLabel({label:'',visible:true}),0,row++,2);
			this.grid.attach(new GtkLabel({label:'<b>'+section.name+'</b>','use-markup':true,visible:true,hexpand:true,halign:'start'}),0,row++);
			for(const entry of section.entries){
				const label=(entry.label??'').replace(/_/g,'');
				this.grid.attach(new GtkLabel({label,visible:true,hexpand:true,halign:'start','margin-start':10,'tooltip-text':label,ellipsize:'end'}),0,row);
				const box=new GtkBox({orientation:'horizontal',spacing:4,visible:true});
				const linked=new GtkBox({orientation:'horizontal',spacing:0,visible:true});linked.addCssClass('linked');
				const shortcut=new GtkButton({label:displayLabel(entry.accelerator),visible:true,'tooltip-text':'The current shortcut. Click to edit...'});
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
	private stop():void{const c=this.capture;if(!c)return;this.capture=undefined;c.release();c.unmount();c.dialog.destroy();}
	xfce_shortcuts_editor_shortcut_clicked(path:string,label:string):void{
		this.stop();
		if(!this.context.mountTransient||!this.context.keyboardGrab){this.warning('Keyboard capture requires the native WM keyboard grab.');return;}
		const dialog=new GtkDialog({title:'Shortcut',modal:true,visible:true,'default-width':380,'default-height':180});
		const box=new GtkBox({orientation:'vertical',spacing:18,visible:true,valign:'center'});
		box.packStart(new GtkLabel({label:"Press keyboard keys to trigger the action '"+label+"'.",visible:true,wrap:true}),false,true);
		const prompt=new GtkLabel({label:"<span size='x-large'><b>Please press a key</b></span>",'use-markup':true,visible:true});
		box.packStart(prompt,true,true);dialog.getContentArea().packStart(box,true,true);dialog.addButton('Cancel',-6);
		dialog.connect('response',()=>this.stop());
		const unmount=this.context.mountTransient(dialog);
		const c={dialog,unmount,release:()=>{},path,label};this.capture=c;
		c.release=captureShortcut(dialog,this.context.keyboardGrab,{accept:shortcut=>{prompt.setText(displayLabel(shortcut));this.context.send('shortcut-edit',{path,shortcut});},cancel:()=>this.stop()});
	}
	// A rejected shortcut (empty, unparsable, or equal to the current one,
	// where gtk_accel_map_change_entry returns FALSE) leaves the capture
	// prompting again.
	result(path:string,conflict?:string,rejected=false):void{
		const c=this.capture;if(c?.path===path){const label=c.label;this.stop();if(conflict)this.warning("This keyboard shortcut is currently used by: '"+conflict+"'",()=>this.xfce_shortcuts_editor_shortcut_clicked(path,label));else if(rejected)this.xfce_shortcuts_editor_shortcut_clicked(path,label);}
		else if(conflict)this.warning("This keyboard shortcut is currently used by: '"+conflict+"'");
	}
	// gtk_button_set_label after an accepted edit, a clear or a reset.
	setLabel(path:string,accelerator:string):void{this.buttons.get(path)?.setLabel(displayLabel(accelerator));}
	private warning(message:string,after?:()=>void):void{
		if(!this.context.mountTransient)return;
		const dialog=new GtkDialog({title:'Keyboard shortcut already in use',modal:true,visible:true,'default-width':350});
		dialog.getContentArea().add(new GtkLabel({label:message,visible:true,wrap:true}));dialog.addButton('Close',-7);
		const unmount=this.context.mountTransient(dialog);dialog.connect('response',()=>{unmount();dialog.destroy();after?.();});
	}
	dispose():void{this.stop();this.root.destroy();}
}
