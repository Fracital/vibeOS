// Mousepad 0.7.0 e9b6bebf, mousepad-window.c, mousepad-document.c.
// Partial view adapter: menu bar, notebook, text view, open/close dialogs.
// GtkMenuBar, title updates, exact text layout, settings, encoding and
// remaining actions pending. No browser textarea or private GTK renderer.
import {GtkWindow} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkMenu,GtkMenuItem} from '../../vgtk/widgets/menu';
import {GtkNotebook} from '../../vgtk/widgets/misc';
import {GtkScrolledWindow} from '../../vgtk/widgets/scrolledWindow';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkDialog} from '../../vgtk/widgets/window';
import {GtkFileChooserDialog} from '../../vgtk/widgets/chooser';
import {GtkTextView} from '../../vgtk/widgets/textView';
import type {ViewContext,ViewProgram,ProgramMessage} from '../../vgtk/shell';
import type {GuestFileEntry} from '../../vgtk/platform/choosers';
import {GtkSourceBuffer} from './gtksourceview/gtksourcebuffer';
import type {DocumentState} from './mousepad-document';
interface Page {state:DocumentState;buffer:GtkSourceBuffer;view:GtkTextView;document:GtkScrolledWindow;label:GtkLabel;revision:number}
const menus:Record<string,[string,string?][]>={
	File:[['New','new'],['New Window','new-window'],['New From Template'],['Open...','open'],['Open Recent'],['Save','save'],['Save As...'],['Save All'],['Reload'],['Print...'],['Close Tab','close-tab'],['Close Window','close-window'],['Quit','quit']],
	Edit:[['Undo','undo'],['Redo','redo'],['Cut'],['Copy'],['Paste'],['Select All','select-all'],['Preferences']],
	Search:[['Find...'],['Find Next'],['Find Previous'],['Replace...'],['Go to...']],
	View:[['Font'],['Color Scheme'],['Line Numbers'],['Menubar'],['Toolbar'],['Statusbar'],['Fullscreen']],
	Document:[['Word Wrap','wrap'],['Auto Indent'],['Tab Size'],['Filetype'],['Line Ending']],
	Help:[['Contents'],['About']],
};
export function createView(ctx:ViewContext):ViewProgram{
	const window=new GtkWindow({title:'Mousepad',visible:true});
	window.addCssClass('mousepad');
	Object.assign(window.element.style,{width:'100%',height:'100%',minHeight:'0'});
	const box=new GtkBox({orientation:'vertical',visible:true});
	Object.assign(box.element.style,{height:'100%',minHeight:'0'});
	window.add(box);ctx.root.append(window.element);
	const bar=new GtkBox({orientation:'horizontal',visible:true});
	bar.element.classList.add('g-menubar');box.packStart(bar,false,true);
	const notebook=new GtkNotebook({visible:true,'show-tabs':false,'show-border':false,scrollable:true});
	// mousepad_window_create_notebook: PADDING=2 on the vertical box.
	box.packStart(notebook,true,true,2);
	const pages=new Map<number,Page>(),popups:GtkMenu[]=[];
	let active:number|null=null,home='/',sync=false,dead=false;
	let chooser:GtkFileChooserDialog|undefined,dialog:GtkDialog|undefined,unmount:(()=>void)|undefined;
	const current=()=>active===null?undefined:pages.get(active);
	function closeDialog(){const old=dialog;dialog=undefined;chooser=undefined;unmount?.();unmount=undefined;old?.destroy();}
	function showDialog(d:GtkDialog){closeDialog();dialog=d;unmount=ctx.mountTransient?.(d);if(!unmount)throw Error('Mousepad dialog requires transient host');}
	function ask(answer:(discard:boolean)=>void){
		const d=new GtkDialog({title:'Save changes?',modal:true,visible:true});
		d.getContentArea().packStart(new GtkLabel({label:'The document has unsaved changes.',visible:true}));
		d.addButton('Cancel',-6);d.addButton('Discard',-2);
		let answered=false;
		d.connect('response',(_d,id:number)=>{if(answered)return;answered=true;closeDialog();answer(id===-2);});
		showDialog(d);
	}
	function confirm(action:'close-tab'){
		const p=current();
		if(!p?.buffer.getModified()){ctx.send(action,{id:p?.state.id});return;}
		ask(discard=>{if(discard)ctx.send(action,{id:p.state.id,discard:true});});
	}
	function openDialog(){
		const d=new GtkFileChooserDialog({title:'Open File',action:'open',visible:true});
		d.connect('folder-requested',(_d,path:string,generation:number)=>ctx.send('directory',{path,generation}));
		d.connect('response',(_d,response:number)=>{const path=d.getFilename();closeDialog();if(response===-3&&path)ctx.send('open',{path});});
		showDialog(d);chooser=d;d.requestFolder(home);
	}
	function action(name:string){
		const p=current();
		switch(name){
			case 'open':openDialog();break;
			case 'close-tab':confirm(name);break;
			case 'quit':case 'close-window':case 'new-window':ctx.send(name);break;
			case 'undo':p?.buffer.undo();break;
			case 'redo':p?.buffer.redo();break;
			case 'select-all':if(p)p.buffer.selectRange(p.buffer.getEndIter(),p.buffer.getStartIter());break;
			case 'wrap':if(p)p.view.setProperty('wrap-mode',p.view.getProperty('wrap-mode')==='none'?'word':'none');break;
			case 'new':case 'save':ctx.send(name,{id:p?.state.id});break;
		}
	}
	for(const [label,items] of Object.entries(menus)){
		const heading=new GtkMenuItem({label,visible:true});
		const menu=new GtkMenu({visible:false});popups.push(menu);
		for(const [text,command] of items){
			const item=new GtkMenuItem({label:text,visible:true,sensitive:!!command});
			if(command)item.connect('activate',()=>action(command));menu.append(item);
		}
		heading.connect('activate',()=>{for(const other of popups)if(other!==menu)other.popdown();menu.popupAtWidget(heading);});
		bar.packStart(heading,false,false);
	}
	function addPage(state:DocumentState){
		const buffer=new GtkSourceBuffer();
		buffer.beginNotUndoableAction();buffer.setText(state.text);buffer.endNotUndoableAction();buffer.setModified(state.modified);
		buffer.placeCursor(buffer.getStartIter());
		const view=new GtkTextView({buffer,visible:true,monospace:true,'wrap-mode':'none','left-margin':2,'right-margin':2});
		// mousepad_document_init: the document is itself a GtkScrolledWindow.
		const document=new GtkScrolledWindow({visible:true,'shadow-type':'etched-in','hscrollbar-policy':'automatic','vscrollbar-policy':'automatic'});
		// GtkTextView currently owns its DOM scrolling; allocate its viewport
		// within the scrolled-window frame until shared GtkScrollable binds
		// the text view's adjustments to the parent.
		Object.assign(document.element.style,{display:'flex',flexDirection:'column'});
		Object.assign(view.element.style,{flex:'1 1 auto',minHeight:'0',minWidth:'0'});
		document.add(view);
		const label=new GtkLabel({label:state.basename,visible:true});
		const p:Page={state,buffer,view,document,label,revision:state.revision};pages.set(state.id,p);
		const edit=()=>{
			if(sync||dead)return;
			p.revision++;
			ctx.send('edit',{id:state.id,text:buffer.getText(),modified:buffer.getModified(),revision:p.revision});
			label.setText((buffer.getModified()?'*':'')+p.state.basename);
		};
		buffer.connect('changed',edit,{after:true});buffer.connect('modified-changed',edit);
		notebook.appendPage(document,label);notebook.setTabReorderable(document,true);
	}
	function removePage(id:number){
		const p=pages.get(id);if(!p)return;
		notebook.removePage(notebook.pageNum(p.document));p.document.destroy();p.buffer.dispose();pages.delete(id);
	}
	notebook.connect('switch-page',(_n,document:GtkScrolledWindow)=>{if(sync)return;for(const [id,p] of pages)if(p.document===document){active=id;ctx.send('select',{id});break;}});
	window.element.addEventListener('focusin',()=>{if(!dead)ctx.send('focus');});
	window.element.addEventListener('keydown',event=>{
		if(!event.ctrlKey&&!event.metaKey)return;
		// mousepad_application_set_accels: Ctrl+Y is redo, Ctrl+Shift+N and W are
		// window actions; Ctrl+Shift+Z is GtkSourceView's own redo binding
		const key=event.key.toLowerCase(),name=event.shiftKey?({n:'new-window',w:'close-window',z:'redo'} as Record<string,string>)[key]:({z:'undo',y:'redo',n:'new',o:'open',s:'save',w:'close-tab',q:'quit',a:'select-all'} as Record<string,string>)[key];
		if(name){event.preventDefault();action(name);}
	});
	return {
		receive(message:ProgramMessage){
			if(dead)return;
			if(message.type==='state'){
				const state=message.payload as unknown as {documents:DocumentState[];active:number|null;home:string};
				sync=true;
				try{
					for(const id of pages.keys())if(!state.documents.some(d=>d.id===id))removePage(id);
					for(const doc of state.documents){if(!pages.has(doc.id))addPage(doc);else pages.get(doc.id)!.state=doc;}
					active=state.active;home=state.home;notebook.setProperty('show-tabs',pages.size>1);
					const p=current();if(p){notebook.setCurrentPage(notebook.pageNum(p.document));p.view.grabFocus();}
				}finally{sync=false;}
			}else if(message.type==='saved'){
				const data=message.payload as {id:number;revision:number};const p=pages.get(data.id);
				if(p&&p.revision===data.revision){sync=true;try{p.buffer.setModified(false);p.label.setText(p.state.basename);}finally{sync=false;}}
			}else if(message.type==='directory'){
				const data=message.payload as unknown as {path:string;entries:GuestFileEntry[];generation:number};
				chooser?.setDirectory(data.path,data.entries,data.generation);
			}else if(message.type==='confirm-close')ask(discard=>ctx.send('close-answer',{discard}));
			else if(message.type==='present'){current()?.view.grabFocus();ctx.send('focus');}
			else if(message.type==='error'){
				const d=new GtkDialog({title:'Mousepad',modal:true,visible:true});
				d.getContentArea().packStart(new GtkLabel({label:String(message.payload),visible:true}));d.addButton('Close',-7);d.connect('response',()=>closeDialog());showDialog(d);
			}
		},
		dispose(){dead=true;closeDialog();for(const menu of popups)menu.destroy();for(const id of pages.keys())removePage(id);window.destroy();},
	};
}
