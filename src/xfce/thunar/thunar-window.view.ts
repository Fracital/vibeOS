// Thunar 4.21.7 c5787ce8, thunar/thunar-window.c, thunar-location-entry.c,
// thunar-shortcuts-view.c and thunar-statusbar.c. GPL-2.0-or-later.
// Single details window diagnostic. GtkMenuBar, GtkToolItem, GtkStatusbar and
// GtkEntry icon-source APIs are pending in vgtk; use available widgets without
// asserting geometry parity. Unsupported actions remain disabled.
import { ThunarIconView } from './thunar-icon-view.view';
import { ThunarCompactView } from './thunar-compact-view.view';
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkButton } from '../../vgtk/widgets/button';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkMenu, GtkMenuItem, GtkCheckMenuItem } from '../../vgtk/widgets/menu';
import { GtkPaned } from '../../vgtk/widgets/paned';
import { GtkScrolledWindow } from '../../vgtk/widgets/scrolledWindow';
import { GtkTreeView, GtkTreeViewColumn } from '../../vgtk/widgets/treeView';
import { GtkListStore } from '../../vgtk/widgets/treeStore';
import type { GtkWidget } from '../../vgtk/widgets/widget';
import type { ViewContext, ViewProgram, ProgramMessage } from '../../vgtk/shell';
import type { StandardViewState } from './thunar-standard-view';
import type { WindowSettings } from './thunar-window';
import type { Shortcut } from './thunar-shortcuts-model';
import type { HistoryMenuEntry } from './thunar-history';
import { showHistoryMenu } from './thunar-history.view';
import { ThunarDetailsView } from './thunar-details-view.view';
import { ThunarPathEntryView } from './thunar-path-entry.view';
import { ThunarLocationButtonsView } from './thunar-location-buttons.view';
import type { PathEntryResult } from './thunar-path-entry';
import { showCreateFileDialog, showCopyConflictDialog, showSelectPatternDialog, showErrorDialog } from './thunar-dialogs.view';
type MenuAction=[label:string,action?:string];
const menus:Record<string,MenuAction[]>={
	File:[['New Tab'],['New Window'],['Create Folder...','request-create-folder'],['Create Document: Empty File','request-create-file'],['Open'],['Properties...'],['Close Window','close']],
	Edit:[['Undo'],['Redo'],['Cut','cut-files'],['Copy','copy-files'],['Paste','paste-files'],['Paste as Link','paste-link'],['Select All','select-all'],['Unselect All','select-none'],['Select by Pattern...','request-select-pattern'],['Invert Selection','invert-selection'],['Preferences...']],
	View:[['Show Hidden Files','toggle-show-hidden'],['Show Menubar','toggle-menubar'],['Show Statusbar','toggle-statusbar'],['Pathbar Style','location-style-buttons'],['Toolbar Style','location-style-entry'],['Reload','reload'],['Icon View','view-as-icons'],['Detailed List','view-as-detailed-list'],['Compact List','view-as-compact-list'],['Zoom In','zoom-in'],['Zoom Out','zoom-out'],['Normal Size','zoom-reset']],
	Go:[['Back','back'],['Forward','forward'],['Open Parent','up'],['Home','home'],['File System','open-root'],['Open Location...','location']],
	Bookmarks:[['Add Bookmark']],
	Help:[['Contents'],['About']],
};
const actions:Record<string,[string,string?]> = {
	back:['Back','back'],forward:['Forward','forward'],'open-parent':['Open Parent','up'],'open-home':['Home','home'],
	search:['Search'],reload:['Reload','reload'],'show-hidden':['Show Hidden Files','toggle-show-hidden'],
	'new-tab':['New Tab'],'new-window':['New Window'],'toggle-split-view':['Split View'],
	undo:['Undo'],redo:['Redo'],'zoom-out':['Zoom Out','zoom-out'],'zoom-in':['Zoom In','zoom-in'],'zoom-reset':['Normal Size','zoom-reset'],
	'view-as-icons':['Icon View','view-as-icons'],'view-as-detailed-list':['Detailed List','view-as-detailed-list'],'view-as-compact-list':['Compact List','view-as-compact-list'],
	'view-switcher':['View as'],menu:['Menu'],
};
const escapeMarkup=(text:string)=>text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
export function createThunarWindowView(context:ViewContext):ViewProgram{
	const root=new GtkBox({orientation:'vertical',visible:true,hexpand:true,vexpand:true});
	root.element.classList.add('thunar','g-window');root.element.style.height='100%';root.element.style.minHeight='0';
	const menubar=new GtkBox({orientation:'horizontal',visible:true});menubar.element.classList.add('g-menubar');
	const toolbar=new GtkBox({orientation:'horizontal',visible:true});toolbar.element.classList.add('g-toolbar');
	const pane=new GtkPaned({orientation:'horizontal',position:170,visible:true,vexpand:true,hexpand:true});
	const side=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','vscrollbar-policy':'automatic'});
	const tree=new GtkTreeView({'headers-visible':false,'selection-mode':'single','activate-on-single-click':true,visible:true});
	const col=new GtkTreeViewColumn({markupColumn:0,iconColumn:1,iconSize:24,spacing:4});tree.appendColumn(col);
	side.add(tree);pane.pack1(side,false,false);
	const content=new GtkBox({orientation:'vertical',visible:true,hexpand:true,vexpand:true});
	const details=new ThunarDetailsView((type,payload)=>context.send(type,payload));
	const icons=new ThunarIconView((type,payload)=>context.send(type,payload));
	const compact=new ThunarCompactView((type,payload)=>context.send(type,payload));
	// One active view in the current single-tab notebook page. The upstream
	// notebook replaces the view widget on view-type changes.
	const viewPage=new GtkBox({orientation:'vertical',hexpand:true,vexpand:true,visible:true});
	let activeView=details.scrolledWindow;
	viewPage.packStart(activeView,true,true);
	const status=new GtkLabel({visible:true,xalign:0,label:'  '});status.element.classList.add('g-statusbar');
	content.packStart(viewPage,true,true);content.packEnd(status,false,true);pane.pack2(content,true,false);
	root.packStart(menubar);root.packStart(toolbar);root.packStart(pane,true,true);
	context.root.append(root.element);
	const pathEntry=new ThunarPathEntryView((type,payload)=>context.send(type,payload));
	const location=pathEntry.entry;
	const locationBar=new GtkBox({orientation:'horizontal',visible:true,hexpand:true});
	const locationButtons=new ThunarLocationButtonsView((type,payload)=>context.send(type,payload),requestEntry);
	let temporaryEntry=false,locationChild:GtkWidget=location;
	locationBar.packStart(location,true,true);
	function installLocation():void{
		const child=!temporaryEntry&&settings?.locationStyle==='ThunarLocationButtons'?locationButtons.root:location;
		if(child!==locationChild){locationBar.remove(locationChild);locationChild=child;locationBar.packStart(child,true,true)}
		child.show();toolbar.setVisible(temporaryEntry||settings?.locationStyle!=='void');
	}
	function requestEntry():void{temporaryEntry=settings?.locationStyle!=='ThunarLocationEntry';installLocation();pathEntry.acceptFocus()}
	function endTemporaryEntry():void{if(temporaryEntry){temporaryEntry=false;installLocation()}}
	location.connect('focus-out-event',()=>endTemporaryEntry());
	const toolButtons=new Map<string,{button:GtkButton;image:GtkImage}>();
	let settings:WindowSettings|undefined,state:StandardViewState|undefined,shortcutRows:Shortcut[]=[];
	let store=new GtkListStore(),applying=false,disposed=false,popup:GtkMenu|undefined,toolbarSpec='';
	let historyPointer:{clientX:number;clientY:number}|undefined;
	let path='';
	let fileActions={create:false,folder:false,copy:false,cut:false,paste:false,pasteLink:false},closeDialog:(()=>void)|undefined;
	const actionSensitive=(action:string)=>action==='request-create-file'?fileActions.create&&!!context.mountTransient:action==='request-create-folder'?fileActions.folder&&!!context.mountTransient:action==='copy-files'?fileActions.copy:action==='cut-files'?fileActions.cut:action==='paste-files'?fileActions.paste:action==='paste-link'?fileActions.pasteLink:action==='request-select-pattern'?!!context.mountTransient:true;

	const run=(action:string)=>{
		if(!actionSensitive(action))return;
		if(action==='close')context.requestClose();
		else if(action==='location'){requestEntry()}
		else if(action==='location-style-buttons')context.send('location-style','ThunarLocationButtons');
		else if(action==='location-style-entry')context.send('location-style','ThunarLocationEntry');
		else if(action==='view-as-icons')context.send('view-type','ThunarIconView');
		else if(action==='view-as-detailed-list')context.send('view-type','ThunarDetailsView');
		else if(action==='view-as-compact-list')context.send('view-type','ThunarCompactView');
		else context.send(action);
	};
	function openMenu(parent:GtkWidget,entries:MenuAction[]):void{
		popup?.popdown();const menu=new GtkMenu();popup=menu;
		for(const [label,action] of entries){
			const checked=action==='toggle-show-hidden'?settings?.showHidden:action==='toggle-menubar'?settings?.menubar:action==='toggle-statusbar'?settings?.statusbar:action==='location-style-buttons'?settings?.locationStyle==='ThunarLocationButtons':action==='location-style-entry'?settings?.locationStyle==='ThunarLocationEntry':undefined;
			const item=checked===undefined?new GtkMenuItem({label,sensitive:!!action&&actionSensitive(action)}):new GtkCheckMenuItem({label,active:checked});
			if(action)item.connect('activate',()=>run(action));
			menu.append(item);
		}
		menu.connect('deactivate',()=>queueMicrotask(()=>{if(popup===menu)popup=undefined;menu.destroy()}));
		menu.popupAtWidget(parent);
	}
	for(const [label,entries] of Object.entries(menus)){
		const item=new GtkMenuItem({label,visible:true});menubar.packStart(item);
		item.connect('activate',()=>openMenu(item,entries));
	}
	function makeTool(id:string):GtkButton{
		const old=toolButtons.get(id);if(old)return old.button;
		const [label,action]=actions[id]??[id];
		const button=new GtkButton({visible:true,relief:'none','tooltip-text':label,sensitive:!!action||id==='menu'});
		const image=new GtkImage({visible:true,'pixel-size':24});button.add(image);
		button.connect('clicked',()=>{if(action)run(action);else if(id==='menu')openMenu(button,Object.values(menus).flat())});
		if(id==='back'||id==='forward')button.connect('popup-menu',(_sender,event:MouseEvent)=>{
			historyPointer={clientX:event.clientX,clientY:event.clientY};context.send('history-menu',id);return true;
		});
		toolButtons.set(id,{button,image});return button;
	}
	function applySettings(next:WindowSettings):void{
		settings=next;applying=true;
		try{
			menubar.setVisible(next.menubar);status.setVisible(next.statusbar);pane.setProperty('position',next.separator);
			if(toolbarSpec!==next.toolbar+'|'+next.menubar){
				toolbarSpec=next.toolbar+'|'+next.menubar;
				for(const child of toolbar.getChildren())toolbar.remove(child);
				for(const item of next.toolbar.split(',')){
					const [id,on]=item.split(':');if(on!=='1')continue;
					if(id==='location-bar')toolbar.packStart(locationBar,true,true);
					else if(id in actions)toolbar.packStart(makeTool(id));
				}
				if(!next.menubar&&!toolbar.getChildren().includes(makeTool('menu')))toolbar.packStart(makeTool('menu'));
			}
			for(const [id,{button,image}] of toolButtons){
				image.setProperty('src',next.icons[id]??'');image.setProperty('pixel-size',next.smallIcons?16:24);
				if(id==='back')button.setSensitive(state?.canBack??false);
				else if(id==='forward')button.setSensitive(state?.canForward??false);
				else if(id==='open-parent')button.setSensitive(state?.directory!=='file:///');
			}
			pathEntry.setDirectoryIcon(next.locationIcon);locationButtons.setIcons(next.icons);locationButtons.applyRows(next.locationButtons);installLocation();
		}finally{applying=false}
	}
	function applyShortcuts(rows:Shortcut[]):void{
		shortcutRows=rows;applying=true;
		try{
			const next=new GtkListStore();
			for(const row of rows)next.append([row.uri===null?'<b>'+escapeMarkup(row.label)+'</b>':escapeMarkup(row.label),row.iconUrl,row.uri]);
			tree.setModel(next);store.dispose();store=next;
			const index=rows.findIndex(row=>row.uri!==null&&row.uri===state?.directory);
			if(index>=0)tree.selectPath([index]);
		}finally{applying=false}
	}
	function applyState(next:StandardViewState):void{
		const directoryChanged=state?.directory!==next.directory;state=next;
		if(next.viewType==='ThunarIconView')icons.applyState(next);
		else if(next.viewType==='ThunarCompactView')compact.applyState(next);
		else details.applyState(next);
		const nextView=next.viewType==='ThunarIconView'?icons.scrolledWindow:next.viewType==='ThunarCompactView'?compact.scrolledWindow:details.scrolledWindow;
		if(nextView!==activeView){
			viewPage.remove(activeView);activeView=nextView;viewPage.packStart(activeView,true,true);activeView.showAll();
		}
		status.setText(next.statusbarText);
		if(directoryChanged){
			path=next.fullParsedPath;
			if(next.directory?.startsWith('file:')&&path&&!path.endsWith('/'))path+='/';
			pathEntry.setDirectory(path);applyShortcuts(shortcutRows);
		}
		toolButtons.get('back')?.button.setSensitive(next.canBack);
		toolButtons.get('forward')?.button.setSensitive(next.canForward);
		toolButtons.get('open-parent')?.button.setSensitive(next.directory!=='file:///');
	}
	tree.connect('row-activated',(_sender,indices:number[])=>{if(!applying){const row=shortcutRows[indices[0]];if(row?.uri)context.send('open',row.uri)}});
	pane.connect('notify::position',()=>{if(!applying)context.send('paned-position',pane.getProperty<number>('position'))});
	root.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
		let action:string|undefined;
		if(event.altKey&&event.key==='Left'||event.altKey&&event.key==='ArrowLeft')action='back';
		else if(event.altKey&&event.key==='ArrowRight')action='forward';
		else if(event.altKey&&event.key==='ArrowUp')action='up';
		else if(event.altKey&&event.key==='Home')action='home';
		else if(event.ctrlKey&&event.key.toLowerCase()==='l')action='location';
		else if(event.ctrlKey&&event.key.toLowerCase()==='h')action='toggle-show-hidden';
		else if(event.ctrlKey&&event.key.toLowerCase()==='m')action='toggle-menubar';
		else if(event.key==='F5'||event.ctrlKey&&event.key.toLowerCase()==='r')action='reload';
		else if(event.ctrlKey&&event.key==='1')action='view-as-icons';
		else if(event.ctrlKey&&event.key==='2')action='view-as-detailed-list';
		else if(event.ctrlKey&&event.key==='3')action='view-as-compact-list';
		else if(event.ctrlKey&&(event.key==='+'||event.key==='='))action='zoom-in';
		else if(event.ctrlKey&&event.key==='-')action='zoom-out';
		else if(event.ctrlKey&&event.key==='0')action='zoom-reset';
		else if(event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='n')action='request-create-folder';
		else if(event.ctrlKey&&event.key.toLowerCase()==='x'&&event.target!==location.input)action='cut-files';
		else if(event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='v'&&event.target!==location.input)action='paste-link';
		else if(event.ctrlKey&&event.key.toLowerCase()==='c'&&event.target!==location.input)action='copy-files';
		else if(event.ctrlKey&&event.key.toLowerCase()==='v'&&event.target!==location.input)action='paste-files';
		else if(event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='i'&&event.target!==location.input)action='invert-selection';
		else if(event.ctrlKey&&event.key.toLowerCase()==='s'&&event.target!==location.input)action='request-select-pattern';
		else if(event.ctrlKey&&event.key.toLowerCase()==='a'&&event.target!==location.input)action='select-all';
		if(action){run(action);return true}
	});
	root.showAll();context.send('window-init');
	return {
		receive(message:ProgramMessage){
			if(disposed)return;
			switch(message.type){
				case 'state':applyState(message.payload as unknown as StandardViewState);break;
				case 'window-settings':applySettings(message.payload as unknown as WindowSettings);break;
				case 'shortcuts':applyShortcuts(message.payload as unknown as Shortcut[]);break;
				case 'history-menu':{
					const data=message.payload as unknown as {type:'back'|'forward';entries:HistoryMenuEntry[]};
					const parent=toolButtons.get(data.type)?.button;if(parent){popup?.popdown();popup=showHistoryMenu(data.entries,parent,id=>context.send('history-activate',{type:data.type,id}),historyPointer)}
					historyPointer=undefined;break;
				}
				case 'path-entry-result':pathEntry.applyResult(message.payload as unknown as PathEntryResult&{id:number;append:boolean;tab:boolean});break;
				case 'location-reset':path=String(message.payload??'');pathEntry.setDirectory(path);endTemporaryEntry();break;
				case 'focus-current-view':
					if(state?.viewType==='ThunarIconView')icons.iconView.grabFocus();
					else if(state?.viewType==='ThunarCompactView')compact.iconView.grabFocus();
					else details.treeView.grabFocus();
					break;
				case 'file-actions':fileActions=message.payload as unknown as typeof fileActions;break;
				case 'select-pattern-dialog':{
					const data=message.payload as unknown as {id:number;iconUrl:string};
					closeDialog?.();closeDialog=showSelectPatternDialog(context,data.iconUrl,result=>{closeDialog=undefined;if(!disposed)context.send('select-pattern-response',{id:data.id,...result})});break;
				}
				case 'create-file-dialog':{
					const data=message.payload as unknown as {id:number;name:string;iconUrl:string;folder?:boolean};
					closeDialog?.();closeDialog=showCreateFileDialog(context,data.name,data.iconUrl,name=>{closeDialog=undefined;if(!disposed)context.send('create-file-response',{id:data.id,name})},data.folder===true);break;
				}
				case 'copy-conflict':{
					const data=message.payload as unknown as {id:number;source:string;destination:string};
					closeDialog?.();closeDialog=showCopyConflictDialog(context,data.source,data.destination,response=>{closeDialog=undefined;if(!disposed)context.send('copy-conflict-response',{id:data.id,response})});break;
				}
				case 'operation-error':{
					if(context.mountTransient){closeDialog?.();closeDialog=showErrorDialog(context,'Error while processing file operation',String(message.payload),()=>{closeDialog=undefined})}
					else status.setText(String(message.payload));break;
				}
				case 'error':status.setText(String(message.payload));break;
			}
		},
		dispose(){disposed=true;closeDialog?.();popup?.destroy();pathEntry.dispose();locationButtons.dispose();details.dispose();icons.dispose();compact.dispose();store.dispose();root.destroy()},
	};
}
