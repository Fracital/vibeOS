// xfce4-settings/dialogs/keyboard-settings/xfce-keyboard-settings.c
// and common/resources/keyboard-dialog.glade, aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// (c) 2008 Jannis Pohlmann, Olivier Fourdan. GPL-2.0-or-later.
// Behavior and Application Shortcuts. XKB layout UI is not yet wired:
// browser host must provide real capabilities; no fabricated hardware effects.
import { GtkBox, GtkButton, GtkCheckButton, GtkDialog, GtkEntry, GtkFrame, GtkGrid, GtkLabel, GtkListStore, GtkMessageDialog, GtkNotebook, GtkScale, GtkScrolledWindow, GtkTreeView, GtkTreeViewColumn, captureShortcut, type ViewContext, type ViewProgram } from '../../../vgtk';
import type { GuestFileEntry } from '../../../vgtk/platform';
import { bindings, type Binding } from './xfce-keyboard-settings';
import { CommandDialog, type CommandResult } from './command-dialog';
import type { Shortcut } from './xfce-shortcuts-provider';

function shortcutLabel(shortcut:string):string{
	return shortcut.replace(/<Primary>|<Control>|<Ctrl>/gi,'Ctrl+').replace(/<Shift>/gi,'Shift+').replace(/<Alt>/gi,'Alt+').replace(/<Super>/gi,'Super+').replace(/<Meta>/gi,'Meta+').replace(/<Hyper>/gi,'Hyper+');
}
type CheckResult={request:number;valid:boolean;conflict?:{provider:string;command:string}};
export function createKeyboardView(context:ViewContext):ViewProgram{
	const dialog=new GtkDialog({title:'Keyboard',visible:true,decorated:false});
	dialog.element.style.width='100%';dialog.element.style.height='100%';
	const notebook=new GtkNotebook({visible:true,'margin-top':6,'margin-start':6,'margin-end':6,'margin-bottom':6});
	dialog.getContentArea().packStart(notebook,true,true);
	dialog.addButton('Help',-11);dialog.addButton('Close',-7);
	dialog.connect('response',(_,r)=>r===-11?context.send('help'):context.requestClose());
	let applying=false;
	const apply=new Map<Binding,(v:boolean|number)=>void>();
	function set(path:Binding,value:boolean|number){if(!applying)context.send('set-binding',{path,value});}
	const behavior=new GtkBox({orientation:'vertical',spacing:12,visible:true,'margin-start':12,'margin-end':12,'margin-top':12,'margin-bottom':12});
	notebook.appendPage(behavior,'Behavior');
	function section(title:string):GtkBox{
		const f=new GtkFrame({label:title,'shadow-type':'none',visible:true});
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
	notebook.appendPage(shortcuts,'Application Shortcuts');
	shortcuts.packStart(new GtkLabel({label:'Define shortcuts for launching applications:',visible:true,xalign:0}),false,true);
	const model=new GtkListStore(['string','string','boolean','string']);
	const tree=new GtkTreeView({model,visible:true,'selection-mode':'multiple','tooltip-column':0});
	const commandColumn=new GtkTreeViewColumn({title:'Command',textColumn:0,expand:true,sortable:true});
	const shortcutColumn=new GtkTreeViewColumn({title:'Shortcut',textColumn:3,sortable:true});
	tree.appendColumn(commandColumn);tree.appendColumn(shortcutColumn);
	const scroll=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic'});scroll.add(tree);shortcuts.packStart(scroll,true,true);
	const buttons=new GtkBox({orientation:'horizontal',spacing:6,visible:true});shortcuts.packStart(buttons,false,true);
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
	let commandDialog:CommandDialog|undefined,releaseCapture:(()=>void)|undefined;
	let nextRequest=0;
	const pending=new Map<number,(r:CheckResult)=>void>();
	function checkShortcut(shortcut:string):Promise<CheckResult>{
		const request=++nextRequest;
		return new Promise(resolve=>{pending.set(request,resolve);context.send('check-shortcut',{request,shortcut});});
	}
	function capture(action:CommandResult,old?:string,after?:()=>void){
		if(!context.keyboardGrab){message('Keyboard shortcut capture is unavailable.','The desktop keyboard-grab service is not connected.','close');after?.();return;}
		const child=new GtkDialog({title:'Shortcut',modal:true,visible:true,'keep-above':true});
		const content=child.getContentArea();content.add(new GtkLabel({label:'Press the keys you want to use for the shortcut.',visible:true,wrap:true}));
		content.add(new GtkLabel({label:action.command,visible:true,wrap:true}));const preview=new GtkLabel({label:'',visible:true});content.add(preview);
		child.addButton('Cancel',-6);const release=mount(child);
		let confirmed=false,closed=false;
		function finish(){if(closed)return;closed=true;releaseCapture?.();releaseCapture=undefined;release();after?.();}
		child.connect('response',finish);
		try{
			releaseCapture=captureShortcut(child,context.keyboardGrab,{
				preview:key=>preview.setText(key?shortcutLabel(key):''),
				async validate(key){
					const result=await checkShortcut(key);
					if(closed||!result.valid)return false;
					confirmed=false;
					if(!result.conflict)return true;
					// The capture grab intercepts keystrokes, so the confirmation
					// dialog must be resolved by pointer until the grab is released.
					return new Promise(resolve=>message('The shortcut is already being used.',result.conflict!.command+' already uses '+shortcutLabel(key)+'. Use the new action instead?','yes-no',yes=>{confirmed=yes;resolve(yes);}));
				},
				accept(key){context.send('save-shortcut',{old,shortcut:key,...action,confirmed});finish();},
				cancel:finish,
				validationError:error=>message('Failed to validate shortcut',String(error),'close')
			});
		}catch(error){finish();message('Failed to grab keyboard',String(error),'close');}
	}
	function editOne(row?:Shortcut,both=true,initial='',after?:()=>void){
		commandDialog?.dispose();
		commandDialog=new CommandDialog(context,row?shortcutLabel(row.shortcut):undefined,row?.command??initial,row?.snotify??false,result=>{
			commandDialog=undefined;
			if(!result){after?.();return;}
			if(both)capture(result,row?.shortcut,after);
			else if(row){context.send('edit-command',{shortcut:row.shortcut,...result});after?.();}
		});
	}
	add.connect('clicked',()=>editOne());
	edit.connect('clicked',()=>{const queue=selected();const next=()=>{const row=queue.shift();if(row)editOne(row,true,'',next);};next();});
	remove.connect('clicked',()=>context.send('delete-shortcuts',selected().map(r=>r.shortcut)));
	reset.connect('clicked',()=>message('Reset all shortcuts to their default values?','This will remove all custom application shortcuts.','yes-no',yes=>{if(yes)context.send('reset-shortcuts',true);}));
	tree.connect('row-activated',(_,path,column)=>{const iter=model.getIter(path);const row=iter&&rows.find(r=>r.shortcut===model.get(iter,1));if(!row)return;if(column===shortcutColumn)capture(row,row.shortcut);else editOne(row,false);});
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
		dispose(){releaseCapture?.();for(const [request,resolve] of pending)resolve({request,valid:false});pending.clear();commandDialog?.dispose();for(const release of [...children.values()])release();dialog.destroy();model.dispose();}
	};
}
