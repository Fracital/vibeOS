// Mousepad 0.7.0 e9b6bebf, mousepad-window.c, mousepad-document.c.
// Partial view adapter: menu bar, notebook, text view, open/close dialogs.
// GtkMenuBar, title updates, exact text layout, settings and the
// remaining actions pending (the encoding dialog is
// mousepad-encoding-dialog.view.ts). No browser textarea or private GTK renderer.
import {GtkWindow} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkMenu,GtkMenuItem,GtkImageMenuItem,GtkCheckMenuItem,GtkRadioMenuItem,GtkSeparatorMenuItem} from '../../vgtk/widgets/menu';
import {GtkMenuBar} from '../../vgtk/widgets/menuBar';
import {GtkNotebook,GtkToolbar,GtkToolButton,GtkToolItem} from '../../vgtk/widgets/misc';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkImage} from '../../vgtk/widgets/image';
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
import {MOUSEPAD_LANGUAGES,MOUSEPAD_COLOR_SCHEMES,applySyntaxHighlight,detectLanguage,languageById,type MousepadColorScheme} from './mousepad-highlight';
interface Page {state:DocumentState;buffer:GtkSourceBuffer;view:GtkTextView;document:GtkScrolledWindow;label:GtkLabel;tabNode:HTMLElement;revision:number;initialCursor?:number;languageId:string|null;languageName:string|null;userSetLanguage?:boolean;hlTimer?:ReturnType<typeof setTimeout>}
const TAB_SIZES=[2,4,8] as const;
const DEFAULT_FONT_SIZE_PX=14;
const RECENT_FILES_KEY='vibeos.mousepad.recent.v1';
const MAX_RECENT_FILES=10;
function loadRecentFiles():string[]{
	try{
		const raw=localStorage.getItem(RECENT_FILES_KEY);
		if(!raw)return [];
		const parsed=JSON.parse(raw);
		return Array.isArray(parsed)?parsed.filter((v):v is string=>typeof v==='string'&&v.length>0).slice(0,MAX_RECENT_FILES):[];
	}catch{return [];}
}
function saveRecentFiles(list:string[]):void{
	try{localStorage.setItem(RECENT_FILES_KEY,JSON.stringify(list.slice(0,MAX_RECENT_FILES)));}catch{}
}
function recordRecentFile(filePath:string|undefined):void{
	if(!filePath)return;
	const next=[filePath,...loadRecentFiles().filter(p=>p!==filePath)].slice(0,MAX_RECENT_FILES);
	saveRecentFiles(next);
}
const menus:Record<string,(null|[string,string?,string?])[]>={
	File:[
		['New','new','Ctrl+N'],
		['New Window','new-window','Ctrl+Shift+N'],
		['New From Template'],
		null,
		['Open...','open','Ctrl+O'],
		['Open Recent','open-recent-menu'],
		null,
		['Save','save','Ctrl+S'],
		['Save As...','save-as','Ctrl+Shift+S'],
		['Save All','save-all'],
		['Reload','reload','F5'],
		null,
		['Print...','print','Ctrl+P'],
		null,
		['Close Tab','close-tab','Ctrl+W'],
		['Close Window','close-window','Ctrl+Shift+W'],
		['Quit','quit','Ctrl+Q'],
	],
	Edit:[
		['Undo','undo','Ctrl+Z'],
		['Redo','redo','Ctrl+Y'],
		null,
		['Cut','cut','Ctrl+X'],
		['Copy','copy','Ctrl+C'],
		['Paste','paste','Ctrl+V'],
		['Delete Selection','delete-selection'],
		['Delete Line','delete-line','Ctrl+Shift+Delete'],
		null,
		['Select All','select-all','Ctrl+A'],
		null,
		['Convert','convert-menu'],
		['Duplicate Line / Selection','duplicate'],
		null,
		['Preferences...','preferences'],
	],
	Search:[
		['Find','find','Ctrl+F'],
		['Find Next','find-next','Ctrl+G'],
		['Find Previous','find-previous','Ctrl+Shift+G'],
		['Find and Replace...','find-and-replace','Ctrl+R'],
		['Incremental Search','search-incremental'],
		['Highlight All','search-highlight-all'],
		null,
		['Go to...','go-to','Ctrl+L'],
	],
	View:[
		['Font','font-menu'],
		['Color Scheme','color-scheme-menu'],
		null,
		['Line Numbers','line-numbers'],
		null,
		['Menubar','menubar','Ctrl+M'],
		['Toolbar','toolbar'],
		['Statusbar','statusbar'],
		null,
		['Fullscreen','fullscreen','F11'],
	],
	Document:[
		['Word Wrap','wrap'],
		['Auto Indent','auto-indent'],
		['Tab Size','tab-size-menu'],
		['Filetype','filetype-menu'],
		['Line Ending','line-ending-menu'],
		['Write Unicode BOM','write-bom'],
		null,
		['Previous Tab','previous-tab','Ctrl+PageUp'],
		['Next Tab','next-tab','Ctrl+PageDown'],
	],
	Help:[
		['Contents'],
		['About','about'],
	],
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
	const toolbar=new GtkToolbar({orientation:'horizontal','toolbar-style':'icons','icon-size':'small-toolbar',visible:false});
	toolbar.addCssClass('mousepad-toolbar');
	Object.assign(toolbar.element.style,{padding:'2px 4px',gap:'2px',borderBottom:'1px solid rgba(0,0,0,0.12)'});
	box.packStart(toolbar,false,true);
	const notebook=new GtkNotebook({visible:true,'show-tabs':false,'show-border':false,scrollable:true});
	const notebookHeader=notebook.element.querySelector<HTMLElement>('.g-header');
	const notebookTabStrip=notebook.element.querySelector<HTMLElement>('.g-tabs');
	if(notebookHeader)Object.assign(notebookHeader.style,{overflow:'hidden',minWidth:'0'});
	if(notebookTabStrip)Object.assign(notebookTabStrip.style,{overflow:'hidden',minWidth:'0',flex:'1 1 auto'});
	// mousepad_window_notebook_button_press_event: double-click on empty tab bar opens a new tab
	notebookHeader?.addEventListener('dblclick',event=>{
		if(event.button!==0)return;
		const target=event.target;
		if(target instanceof Element&&target.closest('.g-tab'))return;
		event.preventDefault();
		action('new');
	});
	// mousepad_window_create_notebook: PADDING=2 on the vertical box.
	box.packStart(notebook,true,true,2);
	const pages=new Map<number,Page>(),popups:GtkMenu[]=[];
	let active:number|null=null,home='/',tabWidth=8,cycleTabs=false,expandTabs=true,sync=false,dead=false;
	const applyTabLayout=(tabNode:HTMLElement)=>{
		Object.assign(tabNode.style,{flex:expandTabs?'1 1 0':'0 1 auto',minWidth:'0',overflow:'hidden'});
	};
	const updateTabHeader=(p:Page,modified=p.buffer.getModified())=>{
		const tooltip=p.state.path??p.state.basename;
		p.label.setText((modified?'*':'')+p.state.basename);
		p.label.setProperty('tooltip-text',tooltip);
		p.tabNode.title=tooltip;
	};
	let colorScheme:MousepadColorScheme='classic',zoomDelta=0,autoIndent=false;
	let chooser:GtkFileChooserDialog|undefined,saveChooser:MousepadSaveDialog|undefined,dialog:GtkDialog|undefined,unmount:(()=>void)|undefined;
	const current=()=>active===null?undefined:pages.get(active);
	const toolbarButtons=new Map<string,GtkToolButton>();
	const toolbarSpec:(null|[string,string,string,string])[]=[
		['new','New','document-new','New (Ctrl+N)'],
		['open','Open','document-open','Open (Ctrl+O)'],
		['save','Save','document-save','Save (Ctrl+S)'],
		['save-as','Save As','document-save-as','Save As (Ctrl+Shift+S)'],
		null,
		['undo','Undo','edit-undo','Undo (Ctrl+Z)'],
		['redo','Redo','edit-redo','Redo (Ctrl+Y)'],
		['cut','Cut','edit-cut','Cut (Ctrl+X)'],
		['copy','Copy','edit-copy','Copy (Ctrl+C)'],
		['paste','Paste','edit-paste','Paste (Ctrl+V)'],
		null,
		['find','Find','edit-find','Find (Ctrl+F)'],
		['find-and-replace','Replace','edit-find-replace','Find and Replace (Ctrl+R)'],
	];
	for(const entry of toolbarSpec){
		if(entry===null){
			const sep=new GtkToolItem({visible:true});
			const line=document.createElement('div');
			Object.assign(line.style,{width:'1px',margin:'4px 3px',backgroundColor:'currentColor',opacity:'0.22',alignSelf:'stretch'});
			sep.element.append(line);
			toolbar.insert(sep,-1);
			continue;
		}
		const [cmd,label,iconName,tooltip]=entry;
		const btn=new GtkToolButton(new GtkImage({'icon-name':iconName,'pixel-size':16,visible:true}),label);
		btn.setProperty('tooltip-text',tooltip);
		btn.setProperty('visible',true);
		btn.connect('clicked',()=>{if(btn.getProperty('sensitive'))action(cmd);});
		toolbar.insert(btn,-1);
		toolbarButtons.set(cmd,btn);
	}
	function updateToolbarSensitivity():void{
		const p=current();
		toolbarButtons.get('save')?.setSensitive(!!p&&(!p.state.path||p.buffer.getModified()));
		toolbarButtons.get('save-as')?.setSensitive(!!p);
		toolbarButtons.get('undo')?.setSensitive(!!p?.buffer.canUndo());
		toolbarButtons.get('redo')?.setSensitive(!!p?.buffer.canRedo());
		toolbarButtons.get('cut')?.setSensitive(!!ctx.clipboard&&!!p?.buffer.getHasSelection());
		toolbarButtons.get('copy')?.setSensitive(!!ctx.clipboard&&!!p?.buffer.getHasSelection());
		toolbarButtons.get('paste')?.setSensitive(!!ctx.clipboard&&!!p);
	}
	// mousepad-window.c find and replace: search bar, replace dialog, document search contexts
	const search=new MousepadWindowSearch({ctx,box,windowElement:window.element,active:current,
		pages:()=>[...pages.values()].sort((a,b)=>notebook.pageNum(a.document)-notebook.pageNum(b.document))});
	// menubar, toolbar, statusbar, View toggles and the preferences dialog
	let filetypePopup:GtkMenu|undefined,tabPopup:GtkMenu|undefined;
	const bars=new MousepadWindowBarsView(ctx,{
		box,menubar:bar,toolbar,current,tabWidth:()=>tabWidth,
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
		p.revision++;updateTabHeader(p,true);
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
		const d=new GtkDialog({title:'Go To',modal:true,resizable:false,'default-width':280,visible:true});
		Object.assign(d.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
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
	function aboutDialog(){
		const d=new GtkDialog({title:'About Mousepad',modal:true,resizable:false,'default-width':360,visible:true});
		Object.assign(d.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		const content=new GtkBox({orientation:'vertical',spacing:8,'margin-start':20,'margin-end':20,'margin-top':16,'margin-bottom':12,visible:true});
		content.element.style.alignItems='center';
		const icon=new GtkImage({'icon-name':'org.xfce.mousepad','pixel-size':48,visible:true});
		const title=new GtkLabel({label:'Mousepad',visible:true});
		Object.assign(title.element.style,{fontWeight:'700',fontSize:'1.25em'});
		const version=new GtkLabel({label:'0.7.0',visible:true});
		version.addCssClass('dim-label');
		const desc=new GtkLabel({label:'Simple Text Editor for the Xfce Desktop Environment',visible:true,wrap:true,justify:'center'});
		const license=new GtkLabel({label:'Copyright (c) Xfce Development Team\nLicensed under the GNU General Public License v2+',visible:true,justify:'center'});
		license.addCssClass('dim-label');
		license.element.style.fontSize='0.85em';
		content.packStart(icon,false,false);
		content.packStart(title,false,false);
		content.packStart(version,false,false);
		content.packStart(desc,false,false);
		content.packStart(license,false,false);
		d.getContentArea().packStart(content,true,true);
		d.addButton('Close',-7);
		d.setDefaultResponse(-7);
		d.connect('response',()=>closeDialog());
		showDialog(d);d.present();
	}
	function applyColorSchemeToPage(p:Page):void{
		const scheme=MOUSEPAD_COLOR_SCHEMES.find(s=>s.id===colorScheme)??MOUSEPAD_COLOR_SCHEMES[0];
		p.view.element.style.backgroundColor=scheme.background;
		p.view.textElement.style.backgroundColor=scheme.background;
		p.view.textElement.style.color=scheme.foreground;
		p.view.textElement.style.caretColor=scheme.caretColor;
		p.view.gutter.style.backgroundColor=scheme.gutterBackground;
		p.view.gutter.style.color=scheme.gutterForeground;
		p.view.gutter.style.borderRightColor=scheme.gutterBorder;
		applySyntaxHighlight(p.buffer,p.languageId,colorScheme);
	}
	function setColorScheme(scheme:MousepadColorScheme):void{
		colorScheme=scheme;
		for(const p of pages.values())applyColorSchemeToPage(p);
	}
	function applyFontSizeToPage(p:Page):void{
		const cssSize=`${Math.max(8,Math.min(36,DEFAULT_FONT_SIZE_PX+zoomDelta*2))}px`;
		p.view.textElement.style.fontSize=cssSize;
		p.view.textElement.style.lineHeight='1.45';
		p.view.gutter.style.fontSize=cssSize;
		p.view.gutter.style.lineHeight='1.45';
	}
	function adjustZoom(delta:number|'reset'):void{
		zoomDelta=delta==='reset'?0:Math.max(-3,Math.min(11,zoomDelta+delta));
		for(const p of pages.values())applyFontSizeToPage(p);
	}
	function setTabSize(size:number):void{
		tabWidth=size;
		for(const p of pages.values())p.view.textElement.style.tabSize=String(tabWidth);
		bars.refresh();
		ctx.send('set-tab-width',{tabWidth:size});
	}
	function toggleFullscreen():void{
		const hostFrame=ctx.root.closest<HTMLElement>('.vo-window');
		if(hostFrame){
			hostFrame.dispatchEvent(new CustomEvent('vibeos:toggle-fullscreen',{bubbles:true}));
		}
		if(document.fullscreenElement){
			void document.exitFullscreen().catch(()=>{});
		}else{
			const target=hostFrame??window.element;
			if(typeof target.requestFullscreen==='function'){
				void target.requestFullscreen().catch(()=>{});
			}
		}
	}
	function isFullscreen():boolean{
		const hostFrame=ctx.root.closest<HTMLElement>('.vo-window');
		return Boolean(hostFrame?.classList.contains('is-fullscreen')||document.fullscreenElement===hostFrame||document.fullscreenElement===window.element);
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
			case 'auto-indent':autoIndent=!autoIndent;break;
			case 'zoom-in':adjustZoom(1);break;
			case 'zoom-out':adjustZoom(-1);break;
			case 'zoom-reset':adjustZoom('reset');break;
			case 'about':aboutDialog();break;
			case 'new':ctx.send(name);break;
			case 'save-all':ctx.send(name,undefined,true);break;
			case 'reload':if(p?.state.path){const {line,column}=mousepadCursorPosition(p.buffer.getText(),p.buffer.getInsert().offset,tabWidth);ctx.send(name,{id:p.state.id,line:line-1,column},true);}break;
			case 'write-bom':if(p)fileFormat(p,{writeBom:!p.state.format.write_bom});break;
			case 'fullscreen':toggleFullscreen();break;
			case 'print':globalThis.print?.();break;
			default:search.action(name);
		}
	}
	for(const [label,items] of Object.entries(menus)){
		const heading=new GtkMenuItem({label,visible:true});
		const menu=new GtkMenu({visible:false});popups.push(menu);
		const dynamic=new Map<GtkMenuItem,string>(),lineEndings:GtkRadioMenuItem[]=[];
		const colorSchemeItems=new Map<MousepadColorScheme,GtkRadioMenuItem>();
		const tabSizeItems=new Map<number,GtkRadioMenuItem>();
		let recentSubmenu:GtkMenu|undefined;
		const documentTabItems:GtkWidget[]=[];
		for(const entry of items){
			if(entry===null){
				menu.append(new GtkSeparatorMenuItem({visible:true}));
				continue;
			}
			const [text,command,accel]=entry;
			const isCheck=command==='write-bom'||command==='auto-indent'||command==='fullscreen'||command==='wrap'||search.toggleState(command??'')!==undefined||MOUSEPAD_BAR_CHECKS.has(command??'');
			const itemProps={label:text,visible:true,...(accel?{accelerator:accel}:{})};
			const item=isCheck?new GtkCheckMenuItem(itemProps):new GtkMenuItem({...itemProps,sensitive:!!command});
			if(command==='open-recent-menu'){
				recentSubmenu=new GtkMenu({visible:false});
				item.setSubmenu(recentSubmenu);
			}else if(command==='convert-menu'){
				const submenu=new GtkMenu({visible:false});
				for(const [label,kind] of [['To Lowercase','lower'],['To Uppercase','upper'],['To Title Case','title'],['To Opposite Case','toggle']]){
					const child=new GtkMenuItem({label,visible:true});child.connect('activate',()=>action(kind));submenu.append(child);
				}
				item.setSubmenu(submenu);
			}else if(command==='font-menu'){
				const submenu=new GtkMenu({visible:false});
				const zoomIn=new GtkMenuItem({label:'Zoom In',accelerator:'Ctrl++',visible:true});
				zoomIn.connect('activate',()=>action('zoom-in'));
				const zoomOut=new GtkMenuItem({label:'Zoom Out',accelerator:'Ctrl+-',visible:true});
				zoomOut.connect('activate',()=>action('zoom-out'));
				const zoomReset=new GtkMenuItem({label:'Reset Zoom',accelerator:'Ctrl+0',visible:true});
				zoomReset.connect('activate',()=>action('zoom-reset'));
				submenu.append(zoomIn);submenu.append(zoomOut);submenu.append(new GtkSeparatorMenuItem({visible:true}));submenu.append(zoomReset);
				item.setSubmenu(submenu);
			}else if(command==='color-scheme-menu'){
				const submenu=new GtkMenu({visible:false});
				let first:GtkRadioMenuItem|undefined;
				for(const scheme of MOUSEPAD_COLOR_SCHEMES){
					const child=new GtkRadioMenuItem({label:scheme.name,visible:true,...(first?{group:first}:{})});
					if(!first)first=child;
					child.connect('activate',()=>setColorScheme(scheme.id));
					colorSchemeItems.set(scheme.id,child);
					submenu.append(child);
				}
				item.setSubmenu(submenu);
			}else if(command==='tab-size-menu'){
				const submenu=new GtkMenu({visible:false});
				let first:GtkRadioMenuItem|undefined;
				for(const size of TAB_SIZES){
					const child=new GtkRadioMenuItem({label:String(size),visible:true,...(first?{group:first}:{})});
					if(!first)first=child;
					child.connect('activate',()=>setTabSize(size));
					tabSizeItems.set(size,child);
					submenu.append(child);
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
			colorSchemeItems.get(colorScheme)?.setActive(true);
			tabSizeItems.get(tabWidth)?.setActive(true);
			if(recentSubmenu){
				for(const child of [...recentSubmenu.children]){recentSubmenu.remove(child);child.destroy();}
				const recent=loadRecentFiles();
				if(recent.length===0){
					recentSubmenu.append(new GtkMenuItem({label:'No items found',visible:true,sensitive:false}));
				}else{
					for(const filePath of recent){
						const base=filePath.split('/').pop()||filePath;
						const child=new GtkMenuItem({label:base,visible:true,'tooltip-text':filePath});
						child.connect('activate',()=>ctx.send('open',{path:filePath}));
						recentSubmenu.append(child);
					}
					recentSubmenu.append(new GtkSeparatorMenuItem({visible:true}));
					const clearItem=new GtkMenuItem({label:'Clear History',visible:true});
					clearItem.connect('activate',()=>saveRecentFiles([]));
					recentSubmenu.append(clearItem);
				}
			}
			if(label==='Document'){
				for(const old of documentTabItems.splice(0)){menu.remove(old);old.destroy();}
				const ordered=[...pages.values()].sort((a,b)=>notebook.pageNum(a.document)-notebook.pageNum(b.document));
				if(ordered.length>0){
					const sep=new GtkSeparatorMenuItem({visible:true});
					menu.append(sep);documentTabItems.push(sep);
					let firstTab:GtkRadioMenuItem|undefined;
					ordered.forEach((page,idx)=>{
						const tabLabel=(page.buffer.getModified()?'*':'')+page.state.basename;
						const tabItem=new GtkRadioMenuItem({label:tabLabel,visible:true,active:page.state.id===active,...(firstTab?{group:firstTab}:{})});
						if(!firstTab)firstTab=tabItem;
						tabItem.connect('activate',()=>{if(tabItem.getActive())ctx.send('go-to-tab',{index:idx});});
						menu.append(tabItem);documentTabItems.push(tabItem);
					});
				}
			}
			for(const [item,command] of dynamic){
				if(command==='write-bom'){(item as GtkCheckMenuItem).setActive(!!p?.state.format.write_bom);item.setSensitive(!!p);}
				else if(command==='wrap'){(item as GtkCheckMenuItem).setActive(!!p&&p.view.getProperty('wrap-mode')!=='none');item.setSensitive(!!p);}
				else if(command==='auto-indent')(item as GtkCheckMenuItem).setActive(autoIndent);
				else if(command==='fullscreen')(item as GtkCheckMenuItem).setActive(isFullscreen());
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
		applySyntaxHighlight(p.buffer,p.languageId,colorScheme);
		if(current()===p)bars.refresh();
	}
	function scheduleHighlight(p:Page):void{
		if(p.hlTimer!==undefined)clearTimeout(p.hlTimer);
		p.hlTimer=setTimeout(()=>{p.hlTimer=undefined;if(!dead&&pages.get(p.state.id)===p)applySyntaxHighlight(p.buffer,p.languageId,colorScheme);},60);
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
		view.textElement.addEventListener('keydown',event=>{
			if(!autoIndent||event.key!=='Enter'||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||event.isComposing)return;
			if(!view.getProperty('editable'))return;
			const bounds=buffer.getSelectionBounds();
			const insertOffset=bounds?bounds[0].getOffset():buffer.getInsert().offset;
			const chars=Array.from(buffer.getText());
			let lineStart=insertOffset;
			while(lineStart>0&&chars[lineStart-1]!=='\n'&&chars[lineStart-1]!=='\r')lineStart--;
			let indent='';
			for(let i=lineStart;i<insertOffset;i++){
				if(chars[i]===' '||chars[i]==='\t')indent+=chars[i];
				else break;
			}
			if(!indent)return;
			event.preventDefault();
			buffer.beginUserAction();
			try{
				if(bounds)buffer.delete(bounds[0],bounds[1]);
				const iter=buffer.getIterAtMark(buffer.getInsert());
				buffer.insert(iter,'\n'+indent);
				buffer.placeCursor(iter);
			}finally{buffer.endUserAction();}
			view.scrollToIter(buffer.getIterAtMark(buffer.getInsert()));
		});
		// mousepad_document_init: the document is itself a GtkScrolledWindow.
		const document=new GtkScrolledWindow({visible:true,'shadow-type':'etched-in','hscrollbar-policy':'automatic','vscrollbar-policy':'automatic'});
		// GtkTextView currently owns its DOM scrolling; allocate its viewport
		// within the scrolled-window frame until shared GtkScrollable binds
		// the text view's adjustments to the parent.
		Object.assign(document.element.style,{display:'flex',flexDirection:'column'});
		Object.assign(view.element.style,{flex:'1 1 auto',minHeight:'0',minWidth:'0'});
		document.add(view);
		const tabBox=new GtkBox({orientation:'horizontal',spacing:4,visible:true});
		Object.assign(tabBox.element.style,{alignItems:'center',minWidth:'0',overflow:'hidden',flex:'1 1 auto'});
		const tabTooltip=state.path??state.basename;
		const label=new GtkLabel({label:(state.modified?'*':'')+state.basename,'tooltip-text':tabTooltip,visible:true});
		Object.assign(label.element.style,{minWidth:'0',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',flex:'1 1 auto'});
		const closeBtn=new GtkButton({
			image:new GtkImage({'icon-name':'window-close-symbolic','pixel-size':12,visible:true}),
			relief:'none','can-focus':false,'focus-on-click':false,'tooltip-text':'Close Tab',visible:true,
		});
		Object.assign(closeBtn.element.style,{padding:'1px 2px',minWidth:'16px',minHeight:'16px',lineHeight:'1',flexShrink:'0'});
		tabBox.packStart(label,true,true);
		tabBox.packStart(closeBtn,false,false);
		const detected=detectLanguage(state.path||state.basename,state.text);
		notebook.appendPage(document,tabBox);notebook.setTabReorderable(document,true);
		const tabNode=tabBox.element.parentElement??tabBox.element;
		applyTabLayout(tabNode);
		tabNode.title=tabTooltip;
		const p:Page={state,buffer,view,document,label,tabNode,revision:state.revision,initialCursor:state.cursorOffset,languageId:detected?.id??null,languageName:detected?.name??null};pages.set(state.id,p);
		closeBtn.connect('clicked',()=>ctx.send('close-tab',{id:p.state.id},true));
		applyColorSchemeToPage(p);
		applyFontSizeToPage(p);
		const edit=()=>{
			if(sync||dead)return;
			p.revision++;
			ctx.send('edit',{id:state.id,text:buffer.getText(),modified:buffer.getModified(),revision:p.revision});
			updateTabHeader(p);
			if(p.languageId)scheduleHighlight(p);
			if(current()===p)updateToolbarSensitivity();
		};
		buffer.connect('changed',edit,{after:true});buffer.connect('modified-changed',edit);
		buffer.connect('mark-set',()=>{if(current()===p)updateToolbarSensitivity();});
		bars.track(buffer);
		// mousepad_window_notebook_button_press_event: middle click closes the tab
		let middleHandled=false;
		tabNode.addEventListener('mousedown',event=>{
			if(event.button!==1)return;
			event.preventDefault();event.stopPropagation();
			middleHandled=true;
			ctx.send('close-tab',{id:p.state.id},true);
		});
		tabNode.addEventListener('auxclick',event=>{
			if(event.button!==1)return;
			event.preventDefault();event.stopPropagation();
			if(middleHandled){middleHandled=false;return;}
			ctx.send('close-tab',{id:p.state.id},true);
		});
		tabNode.addEventListener('contextmenu',event=>{
			event.preventDefault();event.stopPropagation();
			tabPopup?.destroy();
			const menu=new GtkMenu({visible:false});tabPopup=menu;
			const closeItem=new GtkImageMenuItem({label:'Close Tab','icon-name':'window-close-symbolic',visible:true});
			closeItem.connect('activate',()=>ctx.send('close-tab',{id:p.state.id},true));
			menu.append(closeItem);
			const closeOthers=new GtkMenuItem({label:'Close Other Tabs',visible:true,sensitive:pages.size>1});
			closeOthers.connect('activate',()=>ctx.send('close-other-tabs',{id:p.state.id},true));
			menu.append(closeOthers);
			menu.popupAtPointer(event,tabBox);
		});
		search.attach(p);
	}
	function removePage(id:number){
		const p=pages.get(id);if(!p)return;
		if(p.hlTimer!==undefined)clearTimeout(p.hlTimer);
		search.detach(p);
		notebook.removePage(notebook.pageNum(p.document));p.document.destroy();p.buffer.dispose();pages.delete(id);
	}
	notebook.connect('switch-page',(_n,document:GtkScrolledWindow)=>{if(sync)return;for(const [id,p] of pages)if(p.document===document){active=id;bars.refresh();updateToolbarSensitivity();ctx.send('select',{id});search.pageChanged();break;}});
	notebook.connect('page-reordered',(_n,document:GtkScrolledWindow,index:number)=>{
		if(sync)return;for(const [id,p] of pages)if(p.document===document){ctx.send('reorder-tab',{id,index});break;}
	});
	window.element.addEventListener('focusin',()=>{if(!dead)ctx.send('focus');});
	window.element.addEventListener('keydown',event=>{
		if(event.key==='F5'&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&!event.metaKey){event.preventDefault();action('reload');return;}
		if(event.key==='F11'&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&!event.metaKey){event.preventDefault();action('fullscreen');return;}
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
		if(event.key==='+'||event.key==='='){event.preventDefault();action('zoom-in');return;}
		if(event.key==='-'||event.key==='_'){event.preventDefault();action('zoom-out');return;}
		if(event.key==='0'&&!event.shiftKey){event.preventDefault();action('zoom-reset');return;}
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
				const state=message.payload as unknown as {documents:DocumentState[];active:number|null;home:string;tabWidth?:number;alwaysShowTabs?:boolean;expandTabs?:boolean;cycleTabs?:boolean};
				sync=true;
				try{
					tabWidth=state.tabWidth??8;cycleTabs=state.cycleTabs??false;
					const nextExpand=state.expandTabs??true;
					if(nextExpand!==expandTabs){expandTabs=nextExpand;for(const p of pages.values())applyTabLayout(p.tabNode);}
					for(const id of pages.keys())if(!state.documents.some(d=>d.id===id))removePage(id);
					for(const doc of state.documents){if(doc.path)recordRecentFile(doc.path);if(!pages.has(doc.id))addPage(doc);else {const p=pages.get(doc.id)!;if(doc.revision>=p.state.revision)p.state=doc;if(doc.revision===p.revision&&doc.modified!==p.buffer.getModified())p.buffer.setModified(doc.modified);p.view.textElement.style.tabSize=String(tabWidth);updateTabHeader(p);}}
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
				updateToolbarSensitivity();
			}else if(message.type==='search-settings')search.receiveSettings(message.payload as unknown as SearchSettingsSnapshot);
			else if(message.type==='saved'){
				const data=message.payload as unknown as {id:number;revision:number;document:DocumentState};const p=pages.get(data.id);
				if(data.document.path)recordRecentFile(data.document.path);
				if(p){
					p.state=data.document;
					if(p.revision===data.revision){sync=true;try{
						if(data.document.text===p.buffer.getText()+'\n')p.buffer.insert(p.buffer.getEndIter(),'\n');
						p.buffer.setModified(false);
					}finally{sync=false;}}
					updateTabHeader(p);
				}
				bars.refresh();
				updateToolbarSensitivity();
			}else if(message.type==='reloaded'){
				const data=message.payload as unknown as {previousRevision:number;document:DocumentState},doc=data.document,p=pages.get(doc.id);
				if(p&&p.revision===data.previousRevision){
					sync=true;try{
						p.state=doc;p.revision=doc.revision;
						p.buffer.beginNotUndoableAction();
						try{p.buffer.setText(doc.text);p.buffer.setModified(doc.modified);}
						finally{p.buffer.endNotUndoableAction();}
						p.buffer.placeCursor(p.buffer.getIterAtOffset(doc.cursorOffset??0));
						updateTabHeader(p,doc.modified);
						if(current()===p){p.view.grabFocus();p.view.scrollToIter(p.buffer.getIterAtMark(p.buffer.getInsert()));}
					}finally{sync=false;}
				}
				updateToolbarSensitivity();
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
		dispose(){dead=true;filetypePopup?.destroy();tabPopup?.destroy();bars.dispose();closeDialog();search.dispose();for(const menu of popups)menu.destroy();for(const id of pages.keys())removePage(id);window.destroy();},
	};
}
