// xfce4-settings/dialogs/keyboard-settings/command-dialog.c
// aacc6077e924fc0947b906b5a45e1d86526bb6a1, (c) 2008 Jannis Pohlmann.
// SPDX-License-Identifier: GPL-2.0-or-later
import { GtkBox, GtkButton, GtkCheckButton, GtkDialog, GtkEntry, GtkGrid, GtkLabel, GtkMessageDialog, GtkFileChooserDialog } from '../../../vgtk';
import type { ViewContext } from '../../../vgtk/shell';
import type { GuestFileEntry } from '../../../vgtk/platform';

export type CommandResult = {command:string;snotify:boolean};
// C command_dialog_create_contents and command_dialog_run. Actual guest
// directory listing is supplied by the worker. GTK chooser filter selector
// and document-open themed icon still need matching vgtk support.
export class CommandDialog {
	readonly dialog:GtkDialog;
	private readonly entry:GtkEntry;
	private readonly startup:GtkCheckButton;
	private chooser?:GtkFileChooserDialog;
	private releaseChooser?:()=>void;
	private release?:()=>void;
	private releaseError?:()=>void;
	private error?:GtkDialog;
	constructor(private readonly context:ViewContext,shortcut:string|undefined,action:string,snotify:boolean,done:(value:CommandResult|undefined)=>void) {
		const dialog=this.dialog=new GtkDialog({title:'Shortcut Command',modal:true,visible:true,'default-width':380,'default-height':180});
		dialog.getActionArea().element.style.padding='6px 12px 12px 12px';
		dialog.addButton('Cancel',-6);
		dialog.addButton('OK',-5);
		dialog.setDefaultResponse(-5);
		const box=new GtkBox({orientation:'vertical',spacing:6,visible:true,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
		Object.assign(box.element.style,{minWidth:'0',minHeight:'0'});
		dialog.getContentArea().add(box);
		if(!shortcut)box.packStart(new GtkLabel({label:'<i>Enter the command you want to trigger with a shortcut.</i>','use-markup':true,visible:true,wrap:true}),false,false);
		const grid=new GtkGrid({'row-spacing':6,'column-spacing':12,'margin-top':6,visible:true});
		Object.assign(grid.element.style,{minWidth:'0',width:'100%'});
		box.add(grid);
		if(shortcut){
			grid.attach(new GtkLabel({label:'Shortcut:',visible:true,xalign:0}),0,0);
			const keys=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
			for(const key of shortcut.split('+')){
				const label=new GtkLabel({label:key,visible:true});label.element.classList.add('keycap');keys.packStart(label,false,false);
			}
			grid.attach(keys,1,0);
		}
		grid.attach(new GtkLabel({label:'Command:',visible:true,xalign:0}),0,1);
		const row=new GtkBox({orientation:'horizontal',spacing:6,hexpand:true,visible:true});
		Object.assign(row.element.style,{minWidth:'0',maxWidth:'100%'});
		this.entry=new GtkEntry({text:action,visible:true,hexpand:true});
		Object.assign(this.entry.element.style,{minWidth:'0',flex:'1 1 auto'});
		this.entry.connect('activate',()=>dialog.response(-5));
		row.packStart(this.entry,true,true);
		const browse=new GtkButton({label:'Browse...',visible:true});
		browse.connect('clicked',()=>this.buttonClicked());
		row.packEnd(browse,false,true);grid.attach(row,1,1);
		this.startup=new GtkCheckButton({label:'Use startup notification',active:snotify,visible:true});grid.attach(this.startup,0,2,2,1);
		dialog.connect('response',(_,response)=>{
			if(response===-5&&!this.getCommand()){
				if(this.error)return;
				const error=this.error=new GtkMessageDialog({modal:true,'message-type':'error',text:'The command may not be empty.',buttons:'close',visible:true});
				error.connect('response',()=>{this.releaseError?.();error.destroy();this.error=undefined;this.releaseError=undefined;this.entry.grabFocus();});
				this.releaseError=context.mountTransient?.(error);
				if(!this.releaseError)context.root.append(error.element);error.present();
				return;
			}
			const result=response===-5?{command:this.getCommand(),snotify:this.getSnotify()}:undefined;
			this.dispose();done(result);
		});
		this.release=context.mountTransient?.(dialog);
		if(!this.release)context.root.append(dialog.element);
		dialog.present();this.entry.grabFocus();
	}
	getCommand():string{return this.entry.getText();}
	getSnotify():boolean{return this.startup.getActive();}
	private buttonClicked():void{
		if(this.chooser)return;
		const chooser=this.chooser=new GtkFileChooserDialog({title:'Select command',modal:true,visible:true});
		chooser.connect('folder-requested',(_,path,generation)=>this.context.send('command-folder',{path,generation}));
		chooser.connect('response',(_,response)=>{
			if(response===-3){const path=chooser.getFilename();if(path)this.entry.setText(path);}
			this.releaseChooser?.();chooser.destroy();this.chooser=undefined;this.releaseChooser=undefined;this.entry.grabFocus();
		});
		this.releaseChooser=this.context.mountTransient?.(chooser);
		if(!this.releaseChooser)this.context.root.append(chooser.element);
		chooser.present();chooser.requestFolder('/usr/bin');
	}
	setDirectory(path:string,entries:GuestFileEntry[],generation:number):void{this.chooser?.setDirectory(path,entries,generation);}
	dispose():void{
		this.releaseError?.();this.error?.destroy();this.error=undefined;
		this.releaseChooser?.();this.chooser?.destroy();this.chooser=undefined;
		this.release?.();this.release=undefined;this.dialog.destroy();
	}
}
