// Mousepad 0.7.0 e9b6bebf, mousepad-window.c, mousepad-document.c.
// Partial view adapter: menu bar, notebook, text view, open/close dialogs.
// GtkMenuBar, title updates, exact text layout, settings and the
// remaining actions pending (the encoding dialog is
// mousepad-encoding-dialog.view.ts). No browser textarea or private GTK renderer.
import {GtkWindow} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkMenu,GtkMenuItem,GtkImageMenuItem,GtkCheckMenuItem,GtkRadioMenuItem,GtkSeparatorMenuItem} from '../../vgtk/widgets/menu';
import {GtkMenuBar} from '../../vgtk/widgets/menuBar';
import {GtkNotebook} from '../../vgtk/widgets/misc';
import {GtkScrolledWindow} from '../../vgtk/widgets/scrolledWindow';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkDialog,GtkMessageDialog} from '../../vgtk/widgets/window';
import {GtkFileChooserDialog} from '../../vgtk/widgets/chooser';
import {GtkSpinButton} from '../../vgtk/widgets/spinButton';
import {mousepadCursorOffset,mousepadCursorPosition,mousepadLineColumns} from './mousepad-cursor';
import {GtkTextView} from '../../vgtk/widgets/textView';
import type {ViewContext,ViewProgram,ProgramMessage,CloneValue} from '../../vgtk/shell';
import {MousepadEncodingDialogView} from './mousepad-encoding-dialog.view';
import type {GuestFileEntry} from '../../vgtk/platform/choosers';
import {changeCase,duplicate,deleteLine,clipboardEdit,moveLines,indentLines} from './mousepad-edit';
import {GtkSourceBuffer} from './gtksourceview/gtksourcebuffer';
import {MousepadSaveDialog,type SaveDialogRequest} from './mousepad-save-dialog.view';
import type {DocumentState} from './mousepad-document';
import {MousepadWindowSearch} from './mousepad-window-search.view';
import type {SearchSettingsSnapshot} from './mousepad-search-settings';
import {MousepadWindowBarsView,MOUSEPAD_BAR_CHECKS} from './mousepad-window-bars.view';
import {MOUSEPAD_LANGUAGES,applySyntaxHighlight,detectLanguage,languageById} from './mousepad-highlight';
interface Page {state:DocumentState;buffer:GtkSourceBuffer;view:GtkTextView;document:GtkScrolledWindow;label:GtkLabel;revision:number;initialCursor?:number;languageId:string|null;languageName:string|null;userSetLanguage?:boolean;hlTimer?:ReturnType<typeof setTimeout>}
const menus:Record<string,[string,string?][]>={
	File:[['New','new'],['New Window','new-window'],['New From Template'],['Open...','open'],['Open Recent'],['Save','save'],['Save As...','save-as'],['Save All','save-all'],['Reload','reload'],['Print...'],['Close Tab','close-tab'],['Close Window','close-window'],['Quit','quit']],
	Edit:[['Undo','undo'],['Redo','redo'],['Cut','cut'],['Copy','copy'],['Paste','paste'],['Delete Selection','delete-selection'],['Delete Line','delete-line'],['Select All','select-all'],['Convert','convert-menu'],['Duplicate Line / Selection','duplicate'],['Preferences...','preferences']],
	Search:[['Find','find'],['Find Next','find-next'],['Find Previous','find-previous'],['Find and Replace...','find-and-replace'],['Incremental Search','search-incremental'],['Highlight All','search-highlight-all'],['Go to...','go-to']],
	View:[['Font'],['Color Scheme'],['Line Numbers','line-numbers'],['Menubar','menubar'],['Toolbar','toolbar'],['Statusbar','statusbar'],['Fullscreen']],
	Document:[['Word Wrap','wrap'],['Auto Indent'],['Tab Size'],['Filetype','filetype-menu'],['Line Ending','line-ending-menu'],['Write Unicode BOM','write-bom'],['Previous Tab','previous-tab'],['Next Tab','next-tab']],
	Help:[['Contents'],['About']],
};
export function createView(ctx:ViewContext):ViewProgram{
	const window=new GtkWindow({title:'Mousepad',visible:true});
	window.addCssClass('mousepad');
	Object.assign(window.element.style,{width:'100%',height:'100%',minHeight:'0'});
	const box=new GtkBox({orientation:'vertical',visible:true});
	Object.assign(box.element.style,{height:'100%',minHeight:'0'});
	window.add(box);ctx.root.append(window.element);
	const bar=new GtkMenuBar({visible:true});
	box.packStart(bar,false,true);
	const notebook=new GtkNotebook({visible:true,'show-tabs':false,'show-border':false,scrollable:true});
	// mousepad_window_create_notebook: PADDING=2 on the vertical box.
	box.packStart(notebook,true,true,2);
	const pages=new Map<number,Page>(),popups:GtkMenu[]=[];
	let active:number|null=null,home='/',tabWidth=8,cycleTabs=false,sync=false,dead=false;
	let chooser:GtkFileChooserDialog|undefined,saveChooser:MousepadSaveDialog|undefined,dialog:GtkDialog|undefined,unmount:(()=>void)|undefined;
	const current=()=>active===null?undefined:pages.get(active);
	// mousepad-window.c find and replace: search bar, replace dialog, document search contexts
	const search=new MousepadWindowSearch({ctx,box,windowElement:window.element,active:current,
		pages:()=>[...pages.values()].sort((a,b)=>notebook.pageNum(a.document)-notebook.pageNum(b.document))});
	// menubar, statusbar, View toggles and the preferences dialog
	let filetypePopup:GtkMenu|undefined;
	const bars=new MousepadWindowBarsView(ctx,{
		box,menubar:bar,current,tabWidth:()=>tabWidth,
		onLineNumbers:show=>{for(const p of pages.values())p.view.setProperty('show-line-numbers',show);},
		onFiletypeClick:event=>{
			filetypePopup?.destroy();
			const menu=new GtkMenu({visible:false});filetypePopup=menu;
			const noneItem=new GtkMenuItem({label:'None',visible:true});
			noneItem.connect('activate',()=>{const p=current();if(p)setPageLanguage(p,null,true);});
			menu.append(noneItem);
			for(const lang of MOUSEPAD_LANGUAGES){
				const child=new GtkMenuItem({label:lang.name,visible:true});
				child.connect('activate',()=>{const p=current();if(p)setPageLanguage(p,lang.id,true);});
				menu.append(child);
			}
			menu.popupAtPointer(event,bars.statusbar.language);
		},
	});
	function closeDialog(){const old=dialog;dialog=undefined;chooser=undefined;saveChooser=undefined;unmount?.();unmount=undefined;old?.destroy();}
	function showDialog(d:GtkDialog){closeDialog();dialog=d;unmount=ctx.mountTransient?.(d);if(!unmount)throw Error('Mousepad dialog requires transient host');}
	// the encoding dialog and questions of mousepad-encoding-dialog.ts
	const encodingDialogs=new MousepadEncodingDialogView({send:(type,payload)=>ctx.send(type,payload as CloneValue),show:showDialog,close:d=>{if(dialog===d)closeDialog();else d.destroy();}});
	function question(data:{request:number;basename:string;path?:string},title:string,text:string,secondary:string,buttons:[string,string][],defaultChoice:string){
		const d=new GtkMessageDialog({title,modal:true,'message-type':'question',text,'secondary-text':secondary,visible:true});
		const choices=new Map<number,string>();
		for(const [i,[label,choice]] of buttons.entries()){const id=i+1;choices.set(id,choice);d.addButton(label,id);if(choice===defaultChoice)d.setDefaultResponse(id);}
		let answered=false;
		d.connect('response',(_d,id:number)=>{if(answered)return;answered=true;closeDialog();ctx.send('dialog-answer',{request:data.request,choice:choices.get(id)??'cancel'});});
		showDialog(d);d.present();
	}
	function saveAs(data:SaveDialogRequest){
		const d=new MousepadSaveDialog(data,(path,generation)=>ctx.send('directory',{request:data.request,path,generation}),answer=>{
			closeDialog();ctx.send('dialog-answer',{request:data.request,...answer});
		});
		showDialog(d);saveChooser=d;d.present();d.start();
	}
	function fileFormat(p:Page,change:{lineEnding?:number;writeBom?:boolean}){
		if(change.lineEnding===p.state.format.line_ending||change.writeBom===p.state.format.write_bom)return;
		// An unbuffered file-format change is not a text undo action. Clear
		// the undo history, as mousepad_file_set_modified_unbuffered does.
		sync=true;
		try{p.buffer.beginNotUndoableAction();p.buffer.setModified(true);p.buffer.endNotUndoableAction();}
		finally{sync=false;}
		p.revision++;p.label.setText('*'+p.state.basename);
		ctx.send('file-format',{id:p.state.id,revision:p.revision,text:p.buffer.getText(),...change});
	}
	function openDialog(){
		const d=new GtkFileChooserDialog({title:'Open File',action:'open',visible:true});
		d.connect('folder-requested',(_d,path:string,generation:number)=>ctx.send('directory',{path,generation}));
		d.connect('response',(_d,response:number)=>{const path=d.getFilename();closeDialog();if(response===-3&&path)ctx.send('open',{path});});
		showDialog(d);chooser=d;d.requestFolder(home);
	}
	// mousepad_dialogs_go_to: signed line/column spin buttons, visual tab
	// columns, and a column range that follows the selected line.
	function goTo(p:Page){
		const buffer=p.buffer,text=buffer.getText(),position=mousepadCursorPosition(text,buffer.getInsert().offset,tabWidth);
		const d=new GtkDialog({title:'Go To',modal:true,resizable:false,visible:true});
		const content=new GtkBox({orientation:'vertical',spacing:6,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6,visible:true});
		const line=new GtkSpinButton({lower:-position.lines,upper:position.lines,step:1,'snap-to-ticks':true,'width-chars':8,visible:true});
		const column=new GtkSpinButton({lower:0,upper:0,step:1,'snap-to-ticks':true,'width-chars':8,visible:true});
		const row=(label:string,spin:GtkSpinButton)=>{
			const h=new GtkBox({orientation:'horizontal',spacing:12,visible:true});
			const l=new GtkLabel({label,'use-underline':true,xalign:0,visible:true});
			l.setMnemonicWidget(spin);h.packStart(l,true,true);h.packStart(spin,false,false);content.packStart(h,true,true);
		};
		row('_Line number:',line);row('C_olumn number:',column);
		d.getContentArea().packStart(content,true,true);
		const updateRange=()=>{
			const n=line.getValueAsInt(),cols=mousepadLineColumns(buffer.getText(),n>0?n-1:n,tabWidth);
			column.setProperty('lower',-(cols+1));column.setProperty('upper',cols);
		};
		line.connect('value-changed',updateRange);
		line.setValue(position.line);updateRange();column.setValue(position.column);
		d.addButton('Cancel',-6);d.addButton('Jump to',1);d.setDefaultResponse(1);
		d.connect('response',(_d,id:number)=>{
			if(id===1){line.update();column.update();const n=line.getValueAsInt();buffer.placeCursor(buffer.getIterAtOffset(mousepadCursorOffset(buffer.getText(),n>0?n-1:n,column.getValueAsInt(),tabWidth)));}
			closeDialog();
			if(dead||current()!==p)return;
			p.view.grabFocus();if(id===1)p.view.scrollToIter(buffer.getIterAtMark(buffer.getInsert()));
		});
		showDialog(d);d.present();line.grabFocus();line.input.select();
	}
	let clipboardQueue:Promise<void>=Promise.resolve();
	function action(name:string){
		if(bars.action(name))return;
		const p=current();
		switch(name){
			case 'open':openDialog();break;
			case 'cut':case 'copy':case 'paste':
				// GTK sets the clipboard owner synchronously on Ctrl+C, so a
				// Ctrl+V right after it pastes the new text; the guest
				// clipboard is asynchronous, so each request waits for the
				// previous one instead of reading the old contents
				if(p&&ctx.clipboard){const clipboard=ctx.clipboard,operation=name;clipboardQueue=clipboardQueue.then(()=>dead?undefined:clipboardEdit(p.buffer,clipboard,operation,()=>!dead&&current()===p)).catch(error=>{
					if(!dead){const d=new GtkDialog({title:'Mousepad',modal:true,visible:true});d.getContentArea().packStart(new GtkLabel({label:String(error),visible:true}));d.addButton('Close',-7);d.connect('response',()=>closeDialog());showDialog(d);}
				});}
				break;
			case 'delete-selection':p?.buffer.deleteSelection(true,true);break;
			case 'delete-line':if(p)deleteLine(p.buffer);break;
			case 'duplicate':if(p)duplicate(p.buffer);break;
			case 'move-up':if(p)moveLines(p.buffer,-1);break;
			case 'move-down':if(p)moveLines(p.buffer,1);break;
			case 'indent-inc':if(p)indentLines(p.buffer,1,tabWidth);break;
			case 'indent-dec':if(p)indentLines(p.buffer,-1,tabWidth);break;
			case 'lower':case 'upper':case 'title':case 'toggle':if(p)changeCase(p.buffer,name);break;
			case 'go-to':if(p)goTo(p);break;
			case 'close-tab':case 'save':case 'save-as':ctx.send(name,{id:p?.state.id},true);break;
			case 'quit':case 'close-window':ctx.send(name,undefined,true);break;
			case 'new-window':case 'previous-tab':case 'next-tab':ctx.send(name);break;
			case 'undo':p?.buffer.undo();break;
			case 'redo':p?.buffer.redo();break;
			case 'select-all':if(p)p.buffer.selectRange(p.buffer.getEndIter(),p.buffer.getStartIter());break;
			case 'wrap':if(p)p.view.setProperty('wrap-mode',p.view.getProperty('wrap-mode')==='none'?'word':'none');break;
			case 'new':ctx.send(name);break;
			case 'save-all':ctx.send(name,undefined,true);break;
			case 'reload':if(p?.state.path){const {line,column}=mousepadCursorPosition(p.buffer.getText(),p.buffer.getInsert().offset,tabWidth);ctx.send(name,{id:p.state.id,line:line-1,column},true);}break;
			case 'write-bom':if(p)fileFormat(p,{writeBom:!p.state.format.write_bom});break;
			default:search.action(name);
		}
	}
	for(const [label,items] of Object.entries(menus)){
		const heading=new GtkMenuItem({label,visible:true});
		const menu=new GtkMenu({visible:false});popups.push(menu);
		const dynamic=new Map<GtkMenuItem,string>(),lineEndings:GtkRadioMenuItem[]=[];
		for(const [text,command] of items){
			const item=command==='write-bom'||search.toggleState(command??'')!==undefined||MOUSEPAD_BAR_CHECKS.has(command??'')?new GtkCheckMenuItem({label:text,visible:true}):new GtkMenuItem({label:text,visible:true,sensitive:!!command});
			if(command==='convert-menu'){
				const submenu=new GtkMenu({visible:false});
				for(const [label,kind] of [['To Lowercase','lower'],['To Uppercase','upper'],['To Title Case','title'],['To Opposite Case','toggle']]){
					const child=new GtkMenuItem({label,visible:true});child.connect('activate',()=>action(kind));submenu.append(child);
				}
				item.setSubmenu(submenu);
			}else if(command==='filetype-menu'){
				const submenu=new GtkMenu({visible:false});
				const noneItem=new GtkMenuItem({label:'None',visible:true});
				noneItem.connect('activate',()=>{const p=current();if(p)setPageLanguage(p,null,true);});
				submenu.append(noneItem);
				for(const lang of MOUSEPAD_LANGUAGES){
					const child=new GtkMenuItem({label:lang.name,visible:true});
					child.connect('activate',()=>{const p=current();if(p)setPageLanguage(p,lang.id,true);});
					submenu.append(child);
				}
				item.setSubmenu(submenu);
			}else if(command==='line-ending-menu'){
				const submenu=new GtkMenu({visible:false});
				for(const [i,label] of ['Unix (LF)','Mac (CR)','DOS / Windows (CR LF)'].entries()){
					const child=new GtkRadioMenuItem({label,visible:true,...(lineEndings.length?{group:lineEndings[0]}:{})});
					child.connect('activate',()=>{const p=current();if(p)fileFormat(p,{lineEnding:i});});lineEndings.push(child);submenu.append(child);
				}
				item.setSubmenu(submenu);
			}else if(command){item.connect('activate',()=>action(command));dynamic.set(item,command);}
			menu.append(item);
		}
		menu.connect('show',()=>{
			const p=current();
			if(p)lineEndings[p.state.format.line_ending]?.setActive(true);
			for(const [item,command] of dynamic){
				if(command==='write-bom'){(item as GtkCheckMenuItem).setActive(!!p?.state.format.write_bom);item.setSensitive(!!p);}
				else if(search.toggleState(command)!==undefined)(item as GtkCheckMenuItem).setActive(search.toggleState(command)!);
				else if(MOUSEPAD_BAR_CHECKS.has(command))(item as GtkCheckMenuItem).setActive(bars.active(command));
				else if(command==='save')item.setSensitive(!!p&&(!p.state.path||p.buffer.getModified()));
				else if(command==='save-as')item.setSensitive(!!p);
				else if(command==='reload')item.setSensitive(!!p?.state.path);
				else if(command==='save-all')item.setSensitive([...pages.values()].some(page=>page.buffer.getModified()));
				else if(command==='cut'||command==='copy')item.setSensitive(!!ctx.clipboard&&!!p?.buffer.getHasSelection());
				else if(command==='paste')item.setSensitive(!!ctx.clipboard&&!!p);
				else if(command==='delete-selection')item.setSensitive(!!p?.buffer.getHasSelection());
				else if(command==='undo')item.setSensitive(!!p?.buffer.canUndo());
				else if(command==='redo')item.setSensitive(!!p?.buffer.canRedo());
				else if(command==='previous-tab')item.setSensitive((cycleTabs&&pages.size>1)||notebook.getCurrentPage()>0);
				else if(command==='next-tab')item.setSensitive((cycleTabs&&pages.size>1)||notebook.getCurrentPage()<pages.size-1);
			}
		});
		heading.setSubmenu(menu);
		bar.append(heading);
	}
	function setPageLanguage(p:Page,langId:string|null,userSet=false):void{
		const lang=languageById(langId);
		p.languageId=lang?.id??null;
		p.languageName=lang?.name??null;
		if(userSet)p.userSetLanguage=true;
		applySyntaxHighlight(p.buffer,p.languageId);
		if(current()===p)bars.refresh();
	}
	function scheduleHighlight(p:Page):void{
		if(p.hlTimer!==undefined)clearTimeout(p.hlTimer);
		p.hlTimer=setTimeout(()=>{p.hlTimer=undefined;if(!dead&&pages.get(p.state.id)===p)applySyntaxHighlight(p.buffer,p.languageId);},60);
	}
	function addPage(state:DocumentState){
		const buffer=new GtkSourceBuffer();
		buffer.beginNotUndoableAction();buffer.setText(state.text);buffer.endNotUndoableAction();buffer.setModified(state.modified);
		buffer.placeCursor(buffer.getIterAtOffset(state.cursorOffset??0));
		const view=new GtkTextView({buffer,visible:true,monospace:true,'wrap-mode':'none','left-margin':2,'right-margin':2,'show-line-numbers':bars.active('line-numbers')});
		view.connect('populate-popup',(_v,menu:GtkMenu)=>{
			for(const child of [...menu.children])menu.remove(child);
			const hasSel=buffer.getHasSelection();
			const add=(label:string,icon:string|null,accel:string,sensitive:boolean,fn:()=>void)=>{
				const item=icon?new GtkImageMenuItem({label,'icon-name':icon,accelerator:accel,visible:true,sensitive}):new GtkMenuItem({label,accelerator:accel,visible:true,sensitive});
				item.connect('activate',()=>{view.grabFocus();fn();});
				menu.append(item);
			};
			add('Undo','edit-undo','Ctrl+Z',buffer.canUndo(),()=>action('undo'));
			add('Redo','edit-redo','Ctrl+Y',buffer.canRedo(),()=>action('redo'));
			menu.append(new GtkSeparatorMenuItem({visible:true}));
			add('Cut','edit-cut','Ctrl+X',hasSel,()=>action('cut'));
			add('Copy','edit-copy','Ctrl+C',hasSel,()=>action('copy'));
			add('Paste','edit-paste','Ctrl+V',true,()=>action('paste'));
			const pasteSpecial=new GtkMenuItem({label:'Paste Special',visible:true,sensitive:false});
			pasteSpecial.setSubmenu(new GtkMenu({visible:false}));
			menu.append(pasteSpecial);
			add('Delete Selection','edit-delete','Delete',hasSel,()=>action('delete-selection'));
			add('Delete Line',null,'Shift+Ctrl+Delete',true,()=>action('delete-line'));
			menu.append(new GtkSeparatorMenuItem({visible:true}));
			add('Select All','edit-select-all','Ctrl+A',buffer.getCharCount()>0,()=>action('select-all'));
			menu.append(new GtkSeparatorMenuItem({visible:true}));
			const convertItem=new GtkMenuItem({label:'Convert',visible:true});
			const convertSub=new GtkMenu({visible:false});
			for(const [lbl,kind] of [['To Lowercase','lower'],['To Uppercase','upper'],['To Title Case','title'],['To Opposite Case','toggle']]){
				const c=new GtkMenuItem({label:lbl,visible:true});c.connect('activate',()=>{view.grabFocus();action(kind);});convertSub.append(c);
			}
			convertItem.setSubmenu(convertSub);
			menu.append(convertItem);
			const moveItem=new GtkMenuItem({label:'Move',visible:true});
			const moveSub=new GtkMenu({visible:false});
			for(const [lbl,cmd] of [['Line Up','move-up'],['Line Down','move-down']]){
				const c=new GtkMenuItem({label:lbl,visible:true});c.connect('activate',()=>{view.grabFocus();action(cmd);});moveSub.append(c);
			}
			moveItem.setSubmenu(moveSub);
			menu.append(moveItem);
			add('Duplicate Line / Selection',null,'',true,()=>action('duplicate'));
			add('Increase Indent','format-indent-more','Ctrl+I',true,()=>action('indent-inc'));
			add('Decrease Indent','format-indent-less','Ctrl+U',true,()=>action('indent-dec'));
			menu.append(new GtkSeparatorMenuItem({visible:true}));
			const menubarCheck=new GtkCheckMenuItem({label:'Menubar',active:bars.active('menubar'),visible:true});
			menubarCheck.connect('activate',()=>action('menubar'));
			menu.append(menubarCheck);
		});
		view.textElement.style.tabSize=String(tabWidth);
		// mousepad_document_init: the document is itself a GtkScrolledWindow.
		const document=new GtkScrolledWindow({visible:true,'shadow-type':'etched-in','hscrollbar-policy':'automatic','vscrollbar-policy':'automatic'});
		// GtkTextView currently owns its DOM scrolling; allocate its viewport
		// within the scrolled-window frame until shared GtkScrollable binds
		// the text view's adjustments to the parent.
		Object.assign(document.element.style,{display:'flex',flexDirection:'column'});
		Object.assign(view.element.style,{flex:'1 1 auto',minHeight:'0',minWidth:'0'});
		document.add(view);
		const label=new GtkLabel({label:(state.modified?'*':'')+state.basename,visible:true});
		const detected=detectLanguage(state.path||state.basename,state.text);
		const p:Page={state,buffer,view,document,label,revision:state.revision,initialCursor:state.cursorOffset,languageId:detected?.id??null,languageName:detected?.name??null};pages.set(state.id,p);
		if(p.languageId)applySyntaxHighlight(buffer,p.languageId);
		const edit=()=>{
			if(sync||dead)return;
			p.revision++;
			ctx.send('edit',{id:state.id,text:buffer.getText(),modified:buffer.getModified(),revision:p.revision});
			label.setText((buffer.getModified()?'*':'')+p.state.basename);
			if(p.languageId)scheduleHighlight(p);
		};
		buffer.connect('changed',edit,{after:true});buffer.connect('modified-changed',edit);bars.track(buffer);
		notebook.appendPage(document,label);notebook.setTabReorderable(document,true);
		search.attach(p);
	}
	function removePage(id:number){
		const p=pages.get(id);if(!p)return;
		if(p.hlTimer!==undefined)clearTimeout(p.hlTimer);
		search.detach(p);
		notebook.removePage(notebook.pageNum(p.document));p.document.destroy();p.buffer.dispose();pages.delete(id);
	}
	notebook.connect('switch-page',(_n,document:GtkScrolledWindow)=>{if(sync)return;for(const [id,p] of pages)if(p.document===document){active=id;bars.refresh();ctx.send('select',{id});search.pageChanged();break;}});
	notebook.connect('page-reordered',(_n,document:GtkScrolledWindow,index:number)=>{
		if(sync)return;for(const [id,p] of pages)if(p.document===document){ctx.send('reorder-tab',{id,index});break;}
	});
	window.element.addEventListener('focusin',()=>{if(!dead)ctx.send('focus');});
	window.element.addEventListener('keydown',event=>{
		if(event.key==='F5'&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&!event.metaKey){event.preventDefault();action('reload');return;}
		if(event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&/^[1-9]$/.test(event.key)){
			event.preventDefault();ctx.send('go-to-tab',{index:Number(event.key)-1});return;
		}
		if(!event.ctrlKey&&!event.metaKey)return;
		if(!event.altKey&&!event.shiftKey&&(event.key==='PageUp'||event.key==='PageDown')){
			event.preventDefault();action(event.key==='PageUp'?'previous-tab':'next-tab');return;
		}
		// mousepad_application_set_accels: Ctrl+Y is redo, Ctrl+Shift+N and W are
		// window actions; Ctrl+Shift+Z is GtkSourceView's own redo binding
		const key=event.key.toLowerCase();
		if(event.altKey&&key==='u'){event.preventDefault();action('toggle');return;}
		if(event.altKey)return;
		if(event.shiftKey&&key==='delete'){event.preventDefault();action('delete-line');return;}
		// mousepad_window_enable_edit_actions: clipboard and select-all actions
		// act only in a focused text view, so a search entry keeps its keys
		const textFocus=!!current()?.view.element.contains(event.target as Node);
		if(!textFocus&&!event.shiftKey&&['x','c','v','a'].includes(key))return;
		if(!event.shiftKey&&ctx.clipboard&&['x','c','v'].includes(key)){event.preventDefault();action(({x:'cut',c:'copy',v:'paste'} as Record<string,string>)[key]);return;}
		const name=event.shiftKey?({n:'new-window',w:'close-window',z:'redo',s:'save-as',g:'find-previous'} as Record<string,string>)[key]:({z:'undo',y:'redo',n:'new',o:'open',s:'save',w:'close-tab',q:'quit',a:'select-all',l:'go-to',f:'find',g:'find-next',r:'find-and-replace',m:'menubar',i:'indent-inc',u:'indent-dec'} as Record<string,string>)[key];
		if(name){event.preventDefault();action(name);}
	});
	return {
		receive(message:ProgramMessage){
			if(dead)return;
			if(bars.receive(message))return;
			if(encodingDialogs.receive(message))return;
			if(message.type==='state'){
				const state=message.payload as unknown as {documents:DocumentState[];active:number|null;home:string;tabWidth?:number;alwaysShowTabs?:boolean;cycleTabs?:boolean};
				sync=true;
				try{
					tabWidth=state.tabWidth??8;cycleTabs=state.cycleTabs??false;
					for(const id of pages.keys())if(!state.documents.some(d=>d.id===id))removePage(id);
					for(const doc of state.documents){if(!pages.has(doc.id))addPage(doc);else {const p=pages.get(doc.id)!;if(doc.revision>=p.state.revision)p.state=doc;if(doc.revision===p.revision&&doc.modified!==p.buffer.getModified())p.buffer.setModified(doc.modified);p.view.textElement.style.tabSize=String(tabWidth);p.label.setText((p.buffer.getModified()?'*':'')+p.state.basename);}}
					// Insertion after the current tab and drag reorder must agree
					// with the primary's ordered document array.
					for(const [index,doc] of state.documents.entries()){
						const child=pages.get(doc.id)!.document;
						if(notebook.pageNum(child)!==index)notebook.reorderChild(child,index);
					}
					active=state.active;home=state.home;notebook.setProperty('show-tabs',!!state.alwaysShowTabs||pages.size>1);
					const p=current();if(p){notebook.setCurrentPage(notebook.pageNum(p.document));if(!dialog&&!search.hasDialog()&&!bars.ownsFocus())p.view.grabFocus();
						if(p.initialCursor!==undefined){const offset=p.initialCursor;p.initialCursor=undefined;p.view.scrollToIter(p.buffer.getIterAtOffset(offset));}
					}
				}finally{sync=false;}
				search.pageChanged();
				bars.refresh();
			}else if(message.type==='search-settings')search.receiveSettings(message.payload as unknown as SearchSettingsSnapshot);
			else if(message.type==='saved'){
				const data=message.payload as unknown as {id:number;revision:number;document:DocumentState};const p=pages.get(data.id);
				if(p){
					p.state=data.document;
					if(p.revision===data.revision){sync=true;try{
						if(data.document.text===p.buffer.getText()+'\n')p.buffer.insert(p.buffer.getEndIter(),'\n');
						p.buffer.setModified(false);
					}finally{sync=false;}}
					p.label.setText((p.buffer.getModified()?'*':'')+p.state.basename);
				}
				bars.refresh();
			}else if(message.type==='reloaded'){
				const data=message.payload as unknown as {previousRevision:number;document:DocumentState},doc=data.document,p=pages.get(doc.id);
				if(p&&p.revision===data.previousRevision){
					sync=true;try{
						p.state=doc;p.revision=doc.revision;
						p.buffer.beginNotUndoableAction();
						try{p.buffer.setText(doc.text);p.buffer.setModified(doc.modified);}
						finally{p.buffer.endNotUndoableAction();}
						p.buffer.placeCursor(p.buffer.getIterAtOffset(doc.cursorOffset??0));
						p.label.setText((doc.modified?'*':'')+doc.basename);
						if(current()===p){p.view.grabFocus();p.view.scrollToIter(p.buffer.getIterAtMark(p.buffer.getInsert()));}
					}finally{sync=false;}
				}
			}else if(message.type==='directory'){
				const data=message.payload as unknown as {path:string;entries:GuestFileEntry[];generation:number;request?:number;error?:string};
				if(data.request!==undefined){if(saveChooser?.request.request===data.request)saveChooser.setDirectory(data.path,data.generation,data.entries,data.error);}
				else chooser?.setDirectory(data.path,data.entries,data.generation);
			}else if(message.type==='save-as-dialog')saveAs(message.payload as unknown as SaveDialogRequest);
			else if(message.type==='confirm-close'){
				const data=message.payload as unknown as {request:number;basename:string;readOnly?:boolean};
				question(data,'Save Changes','Do you want to save the changes before closing?',data.readOnly?"If you don't save this read-only document as another file, all the changes will be lost.":"If you don't save the document, all the changes will be lost.",[['_Cancel','cancel'],["_Don't Save",'discard'],data.readOnly?['Save _As...','save-as']:['_Save','save']],data.readOnly?'save-as':'save');
			}else if(message.type==='reload-dialog'){
				const data=message.payload as unknown as {request:number;basename:string};
				question(data,'Save Changes','Do you want to save your changes before reloading?','If you revert the file, all unsaved changes will be lost.',[['_Cancel','cancel'],['Save _As...','save-as'],['Re_vert','reload']],'cancel');
			}else if(message.type==='replace-dialog'){
				const data=message.payload as unknown as {request:number;basename:string;path:string};
				question(data,'Confirm Replace','A file named "'+data.path.split('/').at(-1)+'" already exists. Do you want to replace it?','Replacing it will overwrite its contents.',[['_Cancel','cancel'],['_Replace','replace']],'cancel');
			}else if(message.type==='external-change-dialog'){
				const data=message.payload as unknown as {request:number;basename:string;path:string};
				question(data,'Externally Modified','The document has been modified externally.','Do you want to overwrite the changes or save it as another file?',[['_Cancel','cancel'],['Save _As...','save-as'],['_Save','replace']],'cancel');
			}else if(message.type==='readonly-save-dialog'){
				const data=message.payload as unknown as {request:number;basename:string;path:string};
				question(data,'Save Changes','The document is read-only, do you want to save it as another file?','',[['_Cancel','cancel'],['Save _As...','save-as']],'save-as');
			}
			else if(message.type==='present'){if(!dialog)current()?.view.grabFocus();ctx.send('focus');}
			else if(message.type==='error'){
				const d=new GtkDialog({title:'Mousepad',modal:true,visible:true});
				d.getContentArea().packStart(new GtkLabel({label:String(message.payload),visible:true}));d.addButton('Close',-7);d.connect('response',()=>closeDialog());showDialog(d);
			}
		},
		dispose(){dead=true;filetypePopup?.destroy();bars.dispose();closeDialog();search.dispose();for(const menu of popups)menu.destroy();for(const id of pages.keys())removePage(id);window.destroy();},
	};
}
