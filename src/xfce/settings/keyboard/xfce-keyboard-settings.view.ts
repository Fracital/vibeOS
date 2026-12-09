// xfce4-settings/dialogs/keyboard-settings/xfce-keyboard-settings.c
// and common/resources/keyboard-dialog.glade, aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// (c) 2008 Jannis Pohlmann, Olivier Fourdan. GPL-2.0-or-later.
// Behavior and Application Shortcuts. XKB layout UI is not yet wired:
// browser host must provide real capabilities; no fabricated hardware effects.
import { GtkBox, GtkButton, GtkCheckButton, GtkDialog, GtkEntry, GtkFrame, GtkGrid, GtkLabel, GtkListStore, GtkMessageDialog, GtkNotebook, GtkScale, GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn, type ViewContext, type ViewProgram } from '../../../vgtk';
import { acceleratorGetLabel } from '../../../vgtk/widgets/gtkAccelerator';
import { XfceShortcutDialog } from '../../libxfce4ui/xfce-shortcut-dialog.view';
import { xfceMessageDialogNew, runXfceMessageDialog } from '../../libxfce4ui/xfce-dialogs.view';
import { GTK_RESPONSE_OK, type XfceMessageDialogSpec } from '../../libxfce4ui/xfce-dialogs';
import { xfceShortcutConflictDialog, GTK_RESPONSE_ACCEPT } from '../../libxfce4ui/xfce-shortcuts';
import type { GuestFileEntry } from '../../../vgtk/platform';
import { bindings, type Binding } from './xfce-keyboard-settings';
import { CommandDialog, type CommandResult } from './command-dialog';
import type { Shortcut } from './xfce-shortcuts-provider';

// gtk_accelerator_get_label, as the shortcut column and the dialogs show it
const shortcutLabel=acceleratorGetLabel;
type CheckResult={request:number;valid:boolean;conflict?:{provider:string;command:string}};
export function createKeyboardView(context:ViewContext):ViewProgram{
	const dialog=new GtkDialog({title:'Keyboard',visible:true,decorated:false});
	dialog.addCssClass('xfce4-keyboard-dialog');
	Object.assign(dialog.element.style,{width:'100%',height:'100%',minWidth:'0',minHeight:'0'});
	const css=dialog.element.ownerDocument.createElement('style');
	css.textContent='.xfce4-keyboard-dialog .dialog-action-area{padding:6px 12px 12px 12px !important;gap:8px;box-sizing:border-box}'
		+'.xfce4-keyboard-dialog .dialog-action-area>button{min-width:72px;flex:0 0 auto}'
		+'.xfce4-keyboard-dialog .g-grid{min-width:0;max-width:100%}';
	dialog.element.append(css);
	const contentArea=dialog.getContentArea();
	Object.assign(contentArea.element.style,{minWidth:'0',minHeight:'0'});
	const notebook=new GtkNotebook({visible:true,'margin-top':6,'margin-start':6,'margin-end':6,'margin-bottom':6});
	Object.assign(notebook.element.style,{minWidth:'0',minHeight:'0'});
	contentArea.packStart(notebook,true,true);
	dialog.addButton('Help',-11);dialog.addButton('Close',-7);
	dialog.connect('response',(_,r)=>r===-11?context.send('help'):context.requestClose());
	let applying=false;
	const apply=new Map<Binding,(v:boolean|number)=>void>();
	function set(path:Binding,value:boolean|number){if(!applying)context.send('set-binding',{path,value});}
	const behavior=new GtkBox({orientation:'vertical',spacing:12,visible:true,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
	Object.assign(behavior.element.style,{minWidth:'0',minHeight:'0',overflowY:'auto',overflowX:'hidden'});
	notebook.appendPage(behavior,'Behavior');
	function section(title:string):GtkBox{
		const lbl=new GtkLabel({label:title,visible:true,xalign:0});lbl.element.style.fontWeight='700';
		const f=new GtkFrame({'label-widget':lbl,'shadow-type':'none',visible:true});
		const b=new GtkBox({orientation:'vertical',spacing:6,visible:true,'margin-start':12,'margin-top':6});
		f.add(b);behavior.packStart(f,false,true);return b;
	}
	function check(parent:GtkBox,path:Binding,label:string,dependent?:GtkGrid):GtkCheckButton{
		const c=new GtkCheckButton({label,active:bindings[path].fallback,visible:true});
		c.connect('toggled',()=>{dependent?.setSensitive(c.getActive());set(path,c.getActive());});
		parent.packStart(c,false,true);apply.set(path,v=>{c.setActive(v===true);dependent?.setSensitive(v===true);});return c;
	}
	function scale(grid:GtkGrid,path:Binding,row:number,label:string,min:number,max:number){
		grid.attach(new GtkLabel({label,visible:true,xalign:0}),0,row);
		const s=new GtkScale({visible:true,hexpand:true,min,max,step:1,digits:0,value:bindings[path].fallback});
		s.connect('value-changed',()=>set(path,s.getValue()));grid.attach(s,1,row);apply.set(path,v=>s.setValue(Number(v)));
	}
	check(section('General'),'/Default/RestoreNumlock','Restore num lock state on startup');
	const typing=section('Typing Settings'),repeat=new GtkGrid({visible:true,'row-spacing':6,'column-spacing':12});
	check(typing,'/Default/KeyRepeat','Enable key repeat',repeat);typing.packStart(repeat,false,true);
	scale(repeat,'/Default/KeyRepeat/Delay',0,'Repeat delay:',10,1000);
	scale(repeat,'/Default/KeyRepeat/Rate',1,'Repeat speed:',1,250);
	const cursor=section('Cursor'),blink=new GtkGrid({visible:true,'row-spacing':6,'column-spacing':12,sensitive:false});
	check(cursor,'/Net/CursorBlink','Show blinking',blink);cursor.packStart(blink,false,true);
	scale(blink,'/Net/CursorBlinkTime',0,'Blink delay:',100,2000);
	const test=new GtkGrid({visible:true,'column-spacing':12});
	test.attach(new GtkLabel({label:'Test area:',visible:true,xalign:0}),0,0);test.attach(new GtkEntry({visible:true,hexpand:true}),1,0);behavior.packStart(test,false,true);

	const shortcuts=new GtkBox({orientation:'vertical',spacing:6,visible:true,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
	Object.assign(shortcuts.element.style,{minWidth:'0',minHeight:'0'});
	notebook.appendPage(shortcuts,'Application Shortcuts');
	shortcuts.packStart(new GtkLabel({label:'Define shortcuts for launching applications:',visible:true,xalign:0}),false,true);
	const model=new GtkListStore(['string','string','boolean','string']);
	const tree=new GtkTreeView({model,visible:true,'selection-mode':'multiple','tooltip-column':0});
	const commandColumn=new GtkTreeViewColumn({title:'Command',textColumn:0,expand:true,sortable:true});
	const shortcutColumn=new GtkTreeViewColumn({title:'Shortcut',textColumn:3,sortable:true});
	tree.appendColumn(commandColumn);tree.appendColumn(shortcutColumn);
	const scroll=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic'});
	Object.assign(scroll.element.style,{minWidth:'0',minHeight:'0'});
	scroll.add(tree);shortcuts.packStart(scroll,true,true);
	const buttons=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
	Object.assign(buttons.element.style,{flexWrap:'wrap',rowGap:'6px'});
	shortcuts.packStart(buttons,false,true);
	const add=new GtkButton({label:'Add',visible:true}),edit=new GtkButton({label:'Edit',visible:true,sensitive:false}),remove=new GtkButton({label:'Remove',visible:true,sensitive:false}),reset=new GtkButton({label:'Reset to Defaults',visible:true});
	for(const b of [add,edit,remove])buttons.packStart(b,false,true);buttons.packEnd(reset,false,true);
	let rows:Shortcut[]=[];let sortKey:'command'|'shortcut'='command',descending=false;
	function selected():Shortcut[]{return tree.getSelectedPaths().map(path=>model.getIter(path)).filter(i=>i!==undefined).map(i=>rows.find(r=>r.shortcut===model.get(i!,1))).filter((r):r is Shortcut=>!!r);}
	function refresh(){
		const selection=new Set(selected().map(r=>r.shortcut));
		model.clear();
		const ordered=[...rows].sort((a,b)=>(descending?-1:1)*(sortKey==='command'?a.command.localeCompare(b.command):shortcutLabel(a.shortcut).localeCompare(shortcutLabel(b.shortcut))));
		for(const row of ordered){const iter=model.append([row.command,row.shortcut,row.snotify,shortcutLabel(row.shortcut)]);if(selection.has(row.shortcut))tree.selectPath(model.getPath(iter));}
		sensitivity();
	}
	function sensitivity(){const active=selected().length>0;edit.setSensitive(active);remove.setSensitive(active);}
	tree.connect('selection-changed',sensitivity);
	for(const [col,key] of [[commandColumn,'command'],[shortcutColumn,'shortcut']] as const)col.connect('clicked',()=>{descending=sortKey===key?!descending:false;sortKey=key;refresh();});
	const children=new Map<GtkDialog,()=>void>();
	function mount(child:GtkDialog):()=>void{
		const unmount=context.mountTransient?.(child);if(!unmount)context.root.append(child.element);
		let closed=false;const release=()=>{if(closed)return;closed=true;children.delete(child);unmount?.();child.destroy();};
		children.set(child,release);child.present();return release;
	}
	function message(text:string,secondary:string,buttons:'close'|'yes-no',done?:(yes:boolean)=>void){
		const child=new GtkMessageDialog({modal:true,text,'secondary-text':secondary,buttons,visible:true});let release=()=>{};
		child.connect('response',(_,r)=>{release();done?.(r===-8);});release=mount(child);
	}
	let commandDialog:CommandDialog|undefined,captureDialog:XfceShortcutDialog|undefined;
	let nextRequest=0;
	const pending=new Map<number,(r:CheckResult)=>void>();
	function checkShortcut(shortcut:string):Promise<CheckResult>{
		const request=++nextRequest;
		return new Promise(resolve=>{pending.set(request,resolve);context.send('check-shortcut',{request,shortcut});});
	}
	// xfce_message_dialog run transient to the capture dialog; it destroys the
	// dialog itself, so the mount is released on destroy
	function runConflictDialog(spec:XfceMessageDialogSpec,parent:GtkDialog):Promise<number>{
		const {dialog:child}=xfceMessageDialogNew(spec,{parent});
		return runXfceMessageDialog(child,widget=>{const release=mount(widget);widget.connect('destroy',()=>release());});
	}
	// xfce-keyboard-settings.c xfce_keyboard_settings_add_button_clicked and
	// _edit_shortcut: xfce_shortcut_dialog_new ("commands", command, command)
	// with xfce_keyboard_settings_validate_shortcut on "validate-shortcut"
	async function capture(action:CommandResult,old?:string,after?:()=>void){
		let confirmed=false;
		const shortcutDialog=new XfceShortcutDialog('commands',action.command,action.command,{
			label:acceleratorGetLabel,
			async validate(key){
				confirmed=false;
				const result=await checkShortcut(key);
				if(!result.valid)return false;
				if(!result.conflict)return true;
				const response=await xfceShortcutConflictDialog(spec=>runConflictDialog(spec,shortcutDialog.dialog),
					{owner:'commands',other:result.conflict.provider,shortcut:key,ownerAction:action.command,otherAction:result.conflict.command,ignoreSameProvider:false,label:acceleratorGetLabel});
				confirmed=response===GTK_RESPONSE_ACCEPT;
				return confirmed;
			},
		});
		captureDialog=shortcutDialog;
		try{
			const grab=context.keyboardGrab;
			const response=await shortcutDialog.run(grab,widget=>mount(widget));
			const shortcut=shortcutDialog.getShortcut();
			if(response===GTK_RESPONSE_OK&&shortcut)context.send('save-shortcut',{old,shortcut,...action,confirmed});
		}finally{captureDialog=undefined;after?.();}
	}
	function editOne(row?:Shortcut,both=true,initial='',after?:()=>void){
		commandDialog?.dispose();
		commandDialog=new CommandDialog(context,row?shortcutLabel(row.shortcut):undefined,row?.command??initial,row?.snotify??false,result=>{
			commandDialog=undefined;
			if(!result){after?.();return;}
			if(both)void capture(result,row?.shortcut,after);
			else if(row){context.send('edit-command',{shortcut:row.shortcut,...result});after?.();}
		});
	}
	add.connect('clicked',()=>editOne());
	edit.connect('clicked',()=>{const queue=selected();const next=()=>{const row=queue.shift();if(row)editOne(row,true,'',next);};next();});
	remove.connect('clicked',()=>context.send('delete-shortcuts',selected().map(r=>r.shortcut)));
	reset.connect('clicked',()=>message('Reset all shortcuts to their default values?','This will remove all custom application shortcuts.','yes-no',yes=>{if(yes)context.send('reset-shortcuts',true);}));
	tree.connect('row-activated',(_,path,column)=>{const iter=model.getIter(path);const row=iter&&rows.find(r=>r.shortcut===model.get(iter,1));if(!row)return;if(column===shortcutColumn)void capture(row,row.shortcut);else editOne(row,false);});
	context.root.append(dialog.element);dialog.show();context.send('ready');
	return {
		receive({type,payload}){
			if(type==='binding'){const {path,value}=payload as {path:Binding;value:boolean|number};applying=true;try{apply.get(path)?.(value);}finally{applying=false;}}
			else if(type==='shortcuts'){rows=payload as Shortcut[];refresh();}
			else if(type==='command-directory'){const {path,entries,generation}=payload as unknown as {path:string;entries:GuestFileEntry[];generation:number};commandDialog?.setDirectory(path,entries,generation);}
			else if(type==='shortcut-check'){const r=payload as CheckResult;pending.get(r.request)?.(r);pending.delete(r.request);}
			else if(type==='show-shortcuts'){notebook.setCurrentPage(1);const {command}=payload as {command?:string};if(command!==undefined)editOne(undefined,true,command);}
			else if(type==='error')message('Keyboard',String(payload),'close');
		},
		dispose(){captureDialog?.dialog.response(-6);for(const [request,resolve] of pending)resolve({request,valid:false});pending.clear();commandDialog?.dispose();for(const release of [...children.values()])release();dialog.destroy();model.dispose();}
	};
}
