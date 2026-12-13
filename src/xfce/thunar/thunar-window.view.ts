import { installThunarApplicationCss } from './thunar-application-css';
import { packThunarSidepane } from './thunar-sidepane-layout';
// Thunar 4.21.7 c5787ce8, thunar/thunar-window.c, thunar-location-entry.c,
// thunar-shortcuts-view.c and thunar-statusbar.c. GPL-2.0-or-later.
// Shared-resource multi-tab window. GTK packed shortcut renderers, toolbar
// items and statusbar use the shared toolkit. Unsupported actions remain disabled.
import { ThunarIconView } from './thunar-icon-view.view';
import { ThunarCompactView } from './thunar-compact-view.view';
import { GtkNotebook, GtkToolbar, GtkToolButton, GtkToolItem, GtkStatusbar } from '../../vgtk/widgets/misc';
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkBin } from '../../vgtk/widgets/container';
import { GtkButton } from '../../vgtk/widgets/button';
import { GtkEntry } from '../../vgtk/widgets/entry';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkMenu, GtkMenuItem, GtkImageMenuItem, GtkCheckMenuItem, GtkSeparatorMenuItem } from '../../vgtk/widgets/menu';
import { GtkMenuBar } from '../../vgtk/widgets/menuBar';
import { GtkPaned } from '../../vgtk/widgets/paned';
import { GtkHeaderBar, type HeaderBarToplevelState } from '../../vgtk/widgets/headerBar';
import { thunarWindowCsdPlacement, type ThunarCsdWidget } from './thunar-window-csd';
import { GtkScrolledWindow } from '../../vgtk/widgets/scrolledWindow';
import { GtkTreeView, GtkTreeViewColumn, type TreeCellRenderer } from '../../vgtk/widgets/treeView';
import { GtkListStore } from '../../vgtk/widgets/treeStore';
import type { GtkWidget } from '../../vgtk/widgets/widget';
import type { CloneValue, ViewContext, ViewProgram, ProgramMessage } from '../../vgtk/shell';
import { columns } from './thunar-enum-types';
import type { StandardViewState } from './thunar-standard-view';
import type { WindowSettings, WindowTabsState } from './thunar-window';
import type { Shortcut } from './thunar-shortcuts-model';
import { sameHistoryMenuRequest, type HistoryMenuEntry, type HistoryMenuRequest } from './thunar-history';
import { showHistoryMenu } from './thunar-history.view';
import { ThunarDetailsView } from './thunar-details-view.view';
import { ThunarTypeaheadPopup, isEditableTarget, type TypeaheadViewTarget } from './thunar-typeahead';
import { ThunarPathEntryView } from './thunar-path-entry.view';
import { ThunarLocationButtonsView } from './thunar-location-buttons.view';
import type { PathEntryResult } from './thunar-path-entry';
import { createPreferencesDialogHost } from './thunar-preferences-dialog.view';
import { ThunarPropertiesDialogsView } from './thunar-properties-dialog.view';
import { ThunarChooserDialogsView } from './thunar-chooser-dialog.view';
import { ThunarRenamerDialogsView } from './thunar-renamer-dialog.view';
import { showThunarMenu, suppressDomContextMenu, isContextMenuKey, type MenuNodeView, type MenuPointer } from './thunar-menu.view';
import { showCreateFileDialog, showCopyConflictDialog, showSelectPatternDialog, showErrorDialog, showRenameFileDialog, showOpenFoldersDialog, showAppMessageDialog, showAboutDialog, showGoogleDriveDialog, showVmMountPropertiesDialog, type AppMessageDialogSpec } from './thunar-dialogs.view';
import { googleDrive, subscribeGoogleDrive, type GoogleDriveStatus } from '../../dom/googleDriveSync';
import { gvfsManager } from '../../gvfs/manager';
const VIBEBOX_VM_MOUNTS_EVENT = 'vibeos:vm-mounts-changed';
const VIBEBOX_VM_MOUNTS_LEGACY_EVENT = 'vibebox-vm-mounts';
type MenuAction=null|[label:string,action?:string,accel?:string];
const menus:Record<string,MenuAction[]>={
	File:[['New Tab','new-tab','Ctrl+T'],['New Window','new-window','Ctrl+N'],null,['Create Folder...','request-create-folder','Ctrl+Shift+N'],['Create Document: Empty File','request-create-file'],null,['Open','open-selected','Ctrl+O'],['Open in New Tab','open-in-new-tabs','Ctrl+Shift+P'],['Open in New Window','open-in-new-windows','Ctrl+Shift+O'],['Open With','open-with-menu'],null,['Properties...','request-properties','Alt+Return'],null,['Close Tab','close-tab','Ctrl+W'],['Close Window','close','Ctrl+Q']],
	Edit:[['Undo'],['Redo'],null,['Cut','cut-files','Ctrl+X'],['Copy','copy-files','Ctrl+C'],['Paste','paste-files','Ctrl+V'],['Paste as Link','paste-link','Ctrl+Shift+V'],null,['Rename...','request-rename','F2'],null,['Select All','select-all','Ctrl+A'],['Unselect All','select-none'],['Select by Pattern...','request-select-pattern','Ctrl+S'],['Invert Selection','invert-selection','Ctrl+Shift+I'],null,['Preferences...','request-preferences']],
	View:[['Show Hidden Files','toggle-show-hidden','Ctrl+H'],['Show Menubar','toggle-menubar','Ctrl+M'],['Show Statusbar','toggle-statusbar'],null,['Pathbar Style','location-style-buttons'],['Toolbar Style','location-style-entry'],null,['Reload','reload','F5'],null,['Icon View','view-as-icons','Ctrl+1'],['Detailed List','view-as-detailed-list','Ctrl+2'],['Compact List','view-as-compact-list','Ctrl+3'],null,['Zoom In','zoom-in','Ctrl++'],['Zoom Out','zoom-out','Ctrl+-'],['Normal Size','zoom-reset','Ctrl+0']],
	Go:[['Previous Tab','previous-tab','Ctrl+Page Up'],['Next Tab','next-tab','Ctrl+Page Down'],null,['Back','back','Alt+Left'],['Forward','forward','Alt+Right'],['Open Parent','up','Alt+Up'],null,['Home','home','Alt+Home'],['Desktop','open-desktop'],['File System','open-root'],null,['Open Location...','location','Ctrl+L'],['Search for Files...','search','Ctrl+F']],
	Bookmarks:[['Add Bookmark','add-bookmark','Ctrl+D']],
	Help:[['Contents'],['About','about']],
};
const actions:Record<string,[string,string?]> = {
	back:['Back','back'],forward:['Forward','forward'],'open-parent':['Open Parent','up'],'open-home':['Home','home'],
	search:['Search','search'],reload:['Reload','reload'],'show-hidden':['Show Hidden Files','toggle-show-hidden'],
	'new-tab':['New Tab','new-tab'],'new-window':['New Window','new-window'],'toggle-split-view':['Split View'],
	undo:['Undo'],redo:['Redo'],'zoom-out':['Zoom Out','zoom-out'],'zoom-in':['Zoom In','zoom-in'],'zoom-reset':['Normal Size','zoom-reset'],
	'view-as-icons':['Icon View','view-as-icons'],'view-as-detailed-list':['Detailed List','view-as-detailed-list'],'view-as-compact-list':['Compact List','view-as-compact-list'],
	'view-switcher':['View as','cycle-view'],menu:['Menu'],
};
export function createThunarWindowView(context:ViewContext):ViewProgram{
	const root=new GtkBox({orientation:'vertical',visible:true,hexpand:true,vexpand:true});
	const removeApplicationCss=installThunarApplicationCss(root.element.ownerDocument);
	root.element.classList.add('thunar','g-window');root.element.style.height='100%';root.element.style.minHeight='0';
	const menubar=new GtkMenuBar({visible:true});
	const toolbar=new GtkToolbar({'toolbar-style':'icons','icon-size':'small-toolbar',hexpand:true,visible:true});
	const pane=new GtkPaned({orientation:'horizontal',position:170,visible:true,vexpand:true,hexpand:true});
	const side=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','vscrollbar-policy':'automatic'});
	side.setShadowType('in');
	side.addCssClass('shortcuts-pane');
	side.addCssClass('sidebar');
	const tree=new GtkTreeView({'headers-visible':false,'selection-mode':'single','activate-on-single-click':true,visible:true});
	// thunar-shortcuts-view.c:359-417: GtkListStore (not hierarchy),
	// item-only empty GtkCellRendererText xpad=6, then icon and name.
	const col=new GtkTreeViewColumn({expand:true,spacing:2});
	const shortcutIcon:TreeCellRenderer={kind:'pixbuf',iconColumn:1,visibleColumn:3,sensitiveColumn:5,size:24,xpad:0,ypad:0};
	const shortcutEject:TreeCellRenderer={kind:'pixbuf',iconColumn:6,visibleColumn:7,size:16,xpad:2,ypad:0,activatable:true,symbolic:true};
	col.packEnd({kind:'text',textColumn:0,visibleColumn:4,weight:700,xpad:6,ypad:4,ellipsize:'end'},false);
	col.packEnd(shortcutEject,false);
	col.packStart({kind:'text',text:'',visibleColumn:3,xpad:6},false);
	col.packStart(shortcutIcon,false);
	col.packStart({kind:'text',textColumn:0,visibleColumn:3,sensitiveColumn:5,ellipsize:'end'},true);
	tree.appendColumn(col);
	col.connect('renderer-activated',(_sender,renderer:TreeCellRenderer,indices:number[])=>{
		if(applying||renderer!==shortcutEject)return;
		const row=shortcutRows[indices[0]];
		if(row?.deviceId==='gdrive'&&row.mounted)googleDrive.unmountDrive();
		else if(row?.deviceId?.startsWith('gvfs:')&&row.mounted)void gvfsManager.unmount(row.deviceId.slice(5));
	});
	tree.setSelectionFunc(path=>shortcutRows[path[0]]?.uri!=null);
	side.add(tree);
	const sidepaneBox=new GtkBox({orientation:'vertical',spacing:0,visible:true});
	packThunarSidepane(pane,sidepaneBox,side);
	const content=new GtkBox({orientation:'vertical',visible:true,hexpand:true,vexpand:true});
	const notebook=new GtkNotebook({visible:true,hexpand:true,vexpand:true,'show-tabs':false});
	notebook.element.style.position='relative';
	const notebookHeader=notebook.element.querySelector<HTMLElement>('.g-header');
	const notebookTabStrip=notebook.element.querySelector<HTMLElement>('.g-tabs');
	if(notebookHeader)Object.assign(notebookHeader.style,{overflow:'hidden',minWidth:'0'});
	if(notebookTabStrip)Object.assign(notebookTabStrip.style,{overflow:'hidden',minWidth:'0',flex:'1 1 auto'});
	// thunar_window_notebook_button_press_event: double-click on empty tab bar opens a new tab
	notebookHeader?.addEventListener('dblclick',event=>{
		if(event.button!==0)return;
		const target=event.target;
		if(target instanceof Element&&target.closest('.g-tab'))return;
		event.preventDefault();
		context.send('new-tab');
	});
	let activeId:number|null=null,applyingTabs=false;
	const pages=new Map<number,{
		page:GtkPaned;labelBox:GtkBox;label:GtkLabel;close:GtkButton;closeIcon:GtkImage;
		details:ThunarDetailsView;icons:ThunarIconView;compact:ThunarCompactView;widget:GtkWidget;state?:StandardViewState;
	}>();
	const createPage=(id:number)=>{
		const send=(type:string,payload?:CloneValue)=>{
			if(disposed||!pages.has(id))return;
			// A hidden page must not report a synthetic visible range. Its
			// last mapped position is retained by its independent session.
			if(type==='visible-range'&&activeId!==id)return;
			context.send('tab-event',{id,type,payload});
		};
		const details=new ThunarDetailsView(send),icons=new ThunarIconView(send),compact=new ThunarCompactView(send);
		// thunar_standard_view_context_menu with the selection the view shows
		details.contextMenu=pointer=>requestContextMenu({kind:'view',tab:id,selected:details.getSelectedFiles()},pointer?{pointer,anchor:details.treeView}:{anchor:details.treeView,anchorRect:details.keyboardAnchor()});
		details.middleClick=uri=>context.send('open-uri-in-new-tab',uri);
		for(const iconView of [icons,compact]){
			iconView.contextMenu=pointer=>requestContextMenu({kind:'view',tab:id,selected:iconView.getSelectedItems()},pointer?{pointer,anchor:iconView.iconView}:{anchor:iconView.iconView,anchorRect:iconView.keyboardAnchor()});
			iconView.middleClick=uri=>context.send('open-uri-in-new-tab',uri);
		}
		// thunar-window.c:3106-3142, built without VTE: every tab has a
		// vertical paned with a non-resizing empty placeholder. showAll()
		// deliberately shows the placeholder again, as in the frozen build.
		const page=new GtkPaned({orientation:'vertical'});
		page.pack1(details.scrolledWindow,true,true);
		const placeholder=new GtkBox({orientation:'horizontal',spacing:0});
		page.pack2(placeholder,false,true);
		placeholder.hide();
		const labelBox=new GtkBox({orientation:'horizontal',spacing:0,visible:true});
		Object.assign(labelBox.element.style,{minWidth:'0',overflow:'hidden',flex:'1 1 auto',alignItems:'center'});
		const label=new GtkLabel({xalign:0,hexpand:true,'single-line-mode':true,'margin-start':3,'margin-end':3,'margin-top':3,'margin-bottom':3,visible:true});
		Object.assign(label.element.style,{minWidth:'0',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',flex:'1 1 auto'});
		const close=new GtkButton({relief:'none','tooltip-text':'Close tab','focus-on-click':false,visible:true});
		Object.assign(close.element.style,{flexShrink:'0'});
		const closeIcon=new GtkImage({'pixel-size':16,visible:true});
		close.add(closeIcon);close.connect('clicked',()=>context.send('close-tab',id));
		labelBox.packStart(label,true,true);labelBox.packEnd(close,false,false);
		// thunar_window_notebook_button_press_event, button 3: the clicked tab
		// becomes current, then thunar_window_notebook_popup_menu
		labelBox.connect('button-press-event',(_sender,event:PointerEvent)=>{
			if(event.button!==2)return false;
			const page=pages.get(id);if(!page)return true;
			notebook.setCurrentPage(notebook.pageNum(page.page));
			requestContextMenu({kind:'tab'},{pointer:{clientX:event.clientX,clientY:event.clientY},anchor:labelBox});
			return true;
		});
		suppressDomContextMenu(labelBox.element);
		if(settings?.icons['close-tab'])closeIcon.setProperty('src',settings.icons['close-tab']);
		const result={page,labelBox,label,close,closeIcon,details,icons,compact,widget:details.scrolledWindow as GtkWidget,state:undefined as StandardViewState|undefined};
		pages.set(id,result);return result;
	};
	const disposePage=(id:number)=>{
		const p=pages.get(id);if(!p)return;
		pages.delete(id);notebook.remove(p.page);
		p.details.dispose();p.icons.dispose();p.compact.dispose();p.page.destroy();p.labelBox.destroy();
	};
	const status=new GtkStatusbar({visible:true,'margin-top':0,'margin-bottom':0,hexpand:true});
	const mainStatus=status.getContextId('Main text');
	const setStatus=(text:string)=>{status.pop(mainStatus);status.push(mainStatus,text)};
	const nameColumn=columns.indexOf('THUNAR_COLUMN_NAME');
	let searchOpen=false,searchQuery='';
	const searchBar=new GtkBox({orientation:'horizontal',spacing:4,visible:false,'no-show-all':true});
	searchBar.addCssClass('thunar-search-bar');
	const searchLabel=new GtkLabel({label:'Filter:',visible:true});
	const searchEntry=new GtkEntry({hexpand:true,'placeholder-text':'Filter files by name...',visible:true});
	const searchCount=new GtkLabel({visible:true});
	searchCount.addCssClass('thunar-search-count');
	const searchClose=new GtkButton({relief:'none',label:'x','tooltip-text':'Close filter bar (Escape)','focus-on-click':false,visible:true});
	searchBar.packStart(searchLabel,false,false);
	searchBar.packStart(searchEntry,true,true);
	searchBar.packStart(searchCount,false,false);
	searchBar.packEnd(searchClose,false,false);
	const getActiveViewTarget=():TypeaheadViewTarget|undefined=>{
		const p=activeId===null?undefined:pages.get(activeId);
		if(!p)return undefined;
		if(p.state?.viewType==='ThunarIconView')return p.icons;
		if(p.state?.viewType==='ThunarCompactView')return p.compact;
		return p.details;
	};
	const typeahead=new ThunarTypeaheadPopup({container:notebook.element,getTarget:getActiveViewTarget});
	const focusCurrentView=()=>{
		getActiveViewTarget()?.grabFocus();
	};
	const filterViewState=(next:StandardViewState):StandardViewState=>{
		if(!searchQuery)return next;
		const rows=next.rows.filter(row=>(row.values[nameColumn]??'').toLowerCase().includes(searchQuery));
		const visibleUris=new Set(rows.map(row=>row.uri));
		return {...next,rows,selected:next.selected.filter(uri=>visibleUris.has(uri))};
	};
	const updateSearchCount=(next?:StandardViewState)=>{
		if(!searchQuery||!next){searchCount.setText('');return}
		const matched=next.rows.filter(row=>(row.values[nameColumn]??'').toLowerCase().includes(searchQuery)).length;
		searchCount.setText(`${matched} of ${next.rows.length}`);
	};
	const refreshActiveFilter=()=>{
		const p=activeId===null?undefined:pages.get(activeId);
		if(p?.state)applyPageState(activeId!,p.state);
		else updateSearchCount(undefined);
	};
	const closeSearch=()=>{
		if(!searchOpen&&!searchQuery)return;
		searchOpen=false;searchQuery='';
		if(searchEntry.getText())searchEntry.setText('');
		searchCount.setText('');
		searchBar.hide();
		refreshActiveFilter();
		focusCurrentView();
	};
	const openSearch=()=>{
		typeahead.close(false);
		searchOpen=true;
		searchBar.show();
		searchEntry.grabFocus();
		searchEntry.input.select();
	};
	searchEntry.connect('changed',()=>{
		const next=searchEntry.getText().trim().toLowerCase();
		if(next===searchQuery)return;
		searchQuery=next;
		refreshActiveFilter();
	});
	searchEntry.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
		if(event.key==='Escape'){closeSearch();return true}
		return false;
	});
	searchClose.connect('clicked',closeSearch);
	content.packStart(searchBar,false,true);
	content.packStart(notebook,true,true);content.packEnd(status,false,true);pane.pack2(content,true,false);
	notebook.connect('switch-page',(_sender,child:GtkWidget)=>{
		if(applyingTabs)return;
		const found=[...pages].find(([,p])=>p.page===child);
		if(found){if(activeId!==found[0]){cancelHistoryMenu();typeahead.close(false)}activeId=found[0];context.send('switch-tab',found[0]);if(found[1].state){applyPageState(found[0],found[1].state);applyState(found[1].state)}}
	});
	notebook.connect('page-reordered',(_sender,child:GtkWidget,position:number)=>{
		if(applyingTabs)return;
		const found=[...pages].find(([,p])=>p.page===child);if(found)context.send('reorder-tab',{id:found[0],position});
	});
	function applyTabs(next:WindowTabsState):void{
		const changed=activeId!==next.activeId;if(changed){cancelHistoryMenu();typeahead.close(false)}
		applyingTabs=true;
		try{
			const desired=new Set(next.pages.map(p=>p.id));
			for(const id of pages.keys())if(!desired.has(id))disposePage(id);
			for(const [index,entry] of next.pages.entries()){
				let p=pages.get(entry.id);
				if(!p){
					p=createPage(entry.id);
					notebook.insertPage(p.page,p.labelBox,index);
					notebook.setTabReorderable(p.page,true);
					p.page.showAll();
					const tabNode=p.labelBox.element.parentElement??p.labelBox.element;
					Object.assign(tabNode.style,{flex:'1 1 0',minWidth:'0',overflow:'hidden'});
					// thunar_window_notebook_button_press_event: middle click closes the tab
					const tabId=entry.id;
					let middleHandled=false;
					tabNode.addEventListener('mousedown',event=>{
						if(event.button!==1)return;
						event.preventDefault();event.stopPropagation();
						middleHandled=true;
						context.send('close-tab',tabId);
					});
					tabNode.addEventListener('auxclick',event=>{
						if(event.button!==1)return;
						event.preventDefault();event.stopPropagation();
						if(middleHandled){middleHandled=false;return;}
						context.send('close-tab',tabId);
					});
				}
				else if(notebook.pageNum(p.page)!==index)notebook.reorderChild(p.page,index);
				p.label.setText(entry.title.label);p.label.setProperty('tooltip-text',entry.title.tooltip);
				p.label.setProperty('ellipsize',entry.title.ellipsize);
				p.label.element.setAttribute('aria-busy',String(entry.title.loading));
			}
			activeId=next.activeId;
			const p=activeId===null?undefined:pages.get(activeId);
			if(p)notebook.setCurrentPage(notebook.pageNum(p.page));
			notebook.setProperty('show-tabs',next.showTabs);
			if(changed&&p?.state){applyPageState(activeId!,p.state);applyState(p.state)}
		}finally{applyingTabs=false}
	}
	function applyPageState(id:number,next:StandardViewState):void{
		const p=pages.get(id);if(!p)return;
		p.state=next;
		if(id!==activeId)return;
		const selected=next.viewType==='ThunarIconView'?p.icons:next.viewType==='ThunarCompactView'?p.compact:p.details;
		if(selected.scrolledWindow!==p.widget){p.page.remove(p.widget);p.widget=selected.scrolledWindow;p.page.pack1(p.widget,true,true);p.widget.showAll()}
		updateSearchCount(next);
		selected.applyState(filterViewState(next));
		if(!next.loading&&next.directory!==null&&(next.rows.length===0||next.rows.slice(0,48).every(row=>Boolean(row.iconUrl)))){
			folderReady=true;
			markContentReady();
		}
	}
	// thunar-window.c:1218-1232: misc-use-csd when the window was created
	// gives it a GtkHeaderBar titlebar with the window buttons
	const headerBar=context.clientDecorated?new GtkHeaderBar({'show-close-button':true,visible:true}):undefined;
	if(headerBar){
		root.element.classList.add('csd');root.packStart(headerBar);
		headerBar.connect('toplevel-state',(_sender,state:HeaderBarToplevelState)=>root.element.classList.toggle('maximized',state.maximized));
	}else{root.packStart(menubar);root.packStart(toolbar);}
	root.packStart(pane,true,true);
	const pathEntry=new ThunarPathEntryView((type,payload)=>context.send(type,payload),()=>endTemporaryEntry());
	const location=pathEntry.entry;
	// ThunarLocationBar derives from GtkBin, not GtkBox (thunar-location-bar.c).
	const locationBar=new GtkBin({visible:true,hexpand:true,'margin-start':5,'margin-end':5});
	locationBar.element.style.display='flex';
	locationBar.element.style.alignItems='center';
	locationBar.element.style.flex='1 1 auto';
	locationBar.element.style.width='100%';
	locationBar.element.style.minWidth='0';
	const locationItem=new GtkToolItem({visible:true,expand:true});locationItem.add(locationBar);
	const locationButtons=new ThunarLocationButtonsView((type,payload)=>context.send(type,payload),requestEntry);
	let temporaryEntry=false,locationChild:GtkWidget=location;
	locationBar.add(location);
	function installLocation():void{
		const child=!temporaryEntry&&settings?.locationStyle==='ThunarLocationButtons'?locationButtons.root:location;
		if(child!==locationChild){locationBar.remove(locationChild);locationChild=child;locationBar.add(child)}
		child.show();locationItem.setVisible(temporaryEntry||settings?.locationStyle!=='void');
	}
	function requestEntry():void{temporaryEntry=settings?.locationStyle!=='ThunarLocationEntry';installLocation();pathEntry.acceptFocus()}
	function endTemporaryEntry():void{if(temporaryEntry){temporaryEntry=false;installLocation()}}
	location.connect('focus-out-event',()=>endTemporaryEntry());
	let csdMenubar:boolean|undefined;
	// thunar_window_csd_update
	function csdUpdate(menubarVisible:boolean):void{
		if(!headerBar||csdMenubar===menubarVisible)return;
		csdMenubar=menubarVisible;
		const placement=thunarWindowCsdPlacement(menubarVisible);
		const widget=(name:ThunarCsdWidget):GtkWidget=>name==='menubar'?menubar:toolbar;
		const inHeaderBar=widget(placement.inHeaderBar),below=widget(placement.belowHeaderBar);
		if(inHeaderBar.parent===root)root.remove(inHeaderBar);
		headerBar.setCustomTitle(null);
		locationBar.setProperty('margin-start',placement.locationBarMargin);locationBar.setProperty('margin-end',placement.locationBarMargin);
		headerBar.setCustomTitle(inHeaderBar);
		if(below.parent!==root){root.packStart(below);root.reorderChild(below,1);}
	}
	// the menubar starts visible, as before the first window-settings
	csdUpdate(true);
	context.root.append(root.element);
	headerBar?.bindToplevelFrame();
	const toolButtons=new Map<string,{button:GtkToolButton;image:GtkImage}>();
	let settings:WindowSettings|undefined,state:StandardViewState|undefined,shortcutRows:Shortcut[]=[];
	let settingsReady=false,shortcutsReady=false,folderReady=false,contentReady=false;
	const markContentReady=()=>{
		if(contentReady||!settingsReady||!shortcutsReady||!folderReady)return;
		contentReady=true;
		context.root.dataset.vgtkContentReady='1';
		const frame=context.root.closest<HTMLElement>('.vo-window');
		if(frame)frame.dataset.vgtkContentReady='1';
	};
	let store=new GtkListStore(),applying=false,disposed=false,popup:GtkMenu|undefined,toolbarSpec='';
	let menuActions:{menu:GtkMenu;items:Map<GtkMenuItem,string>}|undefined;
	let associationSerial=0,associationMenu:{id:number;item:GtkMenuItem;menu:GtkMenu;parent:GtkMenu}|undefined;
	let historySerial=0,historyPopup:GtkMenu|undefined;
	let pendingHistory:{request:HistoryMenuRequest;pointer?:{clientX:number;clientY:number}}|undefined;
	function cancelHistoryMenu():void{
		pendingHistory=undefined;
		const menu=historyPopup;historyPopup=undefined;
		if(menu){if(popup===menu)popup=undefined;menu.popdown()}
	}
	function requestHistoryMenu(type:'back'|'forward',pointer?:{clientX:number;clientY:number}):void{
		if(activeId===null||!state?.directory||!(type==='back'?state.canBack:state.canForward))return;
		cancelHistoryMenu();popup?.popdown();
		const request:HistoryMenuRequest={requestId:++historySerial,tab:activeId,directory:state.directory,type};
		pendingHistory={request,pointer};context.send('history-menu',request as unknown as CloneValue);
	}
	// a context menu the worker builds (thunar-menu.ts); the reply pops up
	// where the request was made
	type MenuPlacement={pointer?:MenuPointer;anchor:GtkWidget;anchorRect?:DOMRect};
	let menuSerial=0,pendingMenu:{serial:number;placement:MenuPlacement}|undefined;
	const menuStatus=status.getContextId('Menu tooltip');
	function requestContextMenu(request:Record<string,CloneValue>,placement:MenuPlacement):void{
		if(disposed)return;
		cancelHistoryMenu();popup?.popdown();
		const serial=++menuSerial;pendingMenu={serial,placement};
		context.send('context-menu-request',{...request,serial});
	}
	function showContextMenu(data:{serial:number;items:MenuNodeView[];redirect:boolean}):void{
		const pending=pendingMenu;
		if(pending?.serial!==data.serial)return;
		pendingMenu=undefined;popup?.popdown();
		const menu=showThunarMenu(data.items,{...pending.placement,
			activate:path=>context.send('context-menu-activate',{serial:data.serial,path}),
			// thunar_window_redirect_menu_tooltips_to_statusbar
			statusbar:data.redirect?{push:text=>{status.pop(menuStatus);status.push(menuStatus,text)},pop:()=>status.pop(menuStatus)}:undefined,
		});
		if(menu){popup=menu;menu.connect('deactivate',()=>{if(popup===menu)popup=undefined})}
	}
	// thunar_window_toolbar_button_press_event and thunar_statusbar_button_press_event:
	// button 3 anywhere the children leave it (the entry has its own menu)
	toolbar.connect('button-press-event',(_sender,event:PointerEvent)=>{
		if(event.button!==2||event.target instanceof Node&&location.element.contains(event.target))return false;
		requestContextMenu({kind:'toolbar'},{pointer:{clientX:event.clientX,clientY:event.clientY},anchor:toolbar});return true;
	});
	status.connect('button-press-event',(_sender,event:PointerEvent)=>{
		if(event.button!==2)return false;
		requestContextMenu({kind:'statusbar'},{pointer:{clientX:event.clientX,clientY:event.clientY},anchor:status});return true;
	});
	suppressDomContextMenu(status.element);
	toolbar.element.addEventListener('contextmenu',event=>{if(!(event.target instanceof Node&&location.element.contains(event.target)))event.preventDefault()});
	locationButtons.contextMenu=(uri,button,pointer)=>requestContextMenu({kind:'location-button',uri},pointer?{pointer,anchor:button}:{anchor:button});
	const openGoogleDriveDialog=()=>{
		closeDialog?.();
		closeDialog=showGoogleDriveDialog(
			context,
			()=>{if(!disposed)context.send('open','file:///mnt/gdrive')},
			()=>{closeDialog=undefined}
		);
	};
	const showGoogleDriveMenu=(row:Shortcut,placement:MenuPlacement)=>{
		const gStatus=googleDrive.getStatus();
		const items:MenuNodeView[]=[];
		const handlers:(()=>void)[]=[];
		const addItem=(node:MenuNodeView,handler:()=>void)=>{items.push(node);handlers.push(handler)};
		const addSep=()=>{items.push({kind:'separator'});handlers.push(()=>{})};
		if(row.mounted&&gStatus.mounted){
			addItem({kind:'image',label:'_Open',tooltip:'Open Google Drive (/mnt/gdrive)',accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'document-open'},action:'gdrive-open'},()=>context.send('open','file:///mnt/gdrive'));
			addItem({kind:'image',label:'Open in New _Tab',tooltip:'Open Google Drive in a new tab',accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'tab-new'},action:'gdrive-open-tab'},()=>context.send('open-uri-in-new-tab','file:///mnt/gdrive'));
			addSep();
			addItem({kind:'image',label:gStatus.syncStatus==='syncing'?'Syncing /home/user...':'_Sync /home/user Now',tooltip:'Sync /home/user with vibeOS/ on Google Drive',accel:'',useUnderline:true,sensitive:gStatus.syncStatus!=='syncing',icon:{kind:'name',name:'view-refresh'},action:'gdrive-sync'},()=>{
				void googleDrive.syncHomeNow().catch(err=>setStatus(err instanceof Error?err.message:String(err)));
			});
			addItem({kind:'item',label:'Google Drive _Settings...',tooltip:'Configure Google Drive account and /home/user sync',accel:'',useUnderline:true,sensitive:true,icon:null,action:'gdrive-settings'},openGoogleDriveDialog);
			addSep();
			addItem({kind:'image',label:'_Unmount',tooltip:'Unmount Google Drive (/mnt/gdrive)',accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'media-eject'},action:'gdrive-unmount'},()=>googleDrive.unmountDrive());
			addItem({kind:'image',label:'_Disconnect Google Drive',tooltip:'Sign out and remove saved Google Drive credentials',accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'list-remove'},action:'gdrive-disconnect'},()=>googleDrive.disconnectDrive());
		}else{
			addItem({kind:'image',label:gStatus.connected?'_Mount Google Drive':'_Connect Google Drive...',tooltip:'Mount Google Drive at /mnt/gdrive',accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'drive-harddisk'},action:'gdrive-mount'},()=>{
				if(gStatus.connected)void googleDrive.mountDrive().then(ok=>{if(ok&&!disposed)context.send('open','file:///mnt/gdrive')});
				else openGoogleDriveDialog();
			});
			if(gStatus.connected){
				addItem({kind:'item',label:'Google Drive _Settings...',tooltip:'Configure Google Drive account and /home/user sync',accel:'',useUnderline:true,sensitive:true,icon:null,action:'gdrive-settings'},openGoogleDriveDialog);
				addSep();
				addItem({kind:'image',label:'_Disconnect Google Drive',tooltip:'Sign out and remove saved Google Drive credentials',accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'list-remove'},action:'gdrive-disconnect'},()=>googleDrive.disconnectDrive());
			}
		}
		popup?.popdown();
		const menu=showThunarMenu(items,{
			...placement,
			activate:path=>{handlers[path[0]]?.()},
			statusbar:{push:text=>{status.pop(menuStatus);status.push(menuStatus,text)},pop:()=>status.pop(menuStatus)},
		});
		if(menu){popup=menu;menu.connect('deactivate',()=>{if(popup===menu)popup=undefined})}
	};
	const openVmPropertiesDialog=(mountKey:string)=>{
		const mount=gvfsManager.getMount(mountKey);
		if(!mount)return;
		closeDialog?.();
		closeDialog=showVmMountPropertiesDialog(context,mount,{
			onOpen:(uri)=>{if(!disposed)context.send('open',uri)},
			onMount:()=>gvfsManager.remount(mount.key),
			onUnmount:()=>gvfsManager.unmount(mount.key),
			finished:()=>{closeDialog=undefined},
		});
	};
	const showGVfsDeviceMenu=(row:Shortcut,placement:MenuPlacement)=>{
		const key=row.deviceId?.slice(5)??'';
		const mount=gvfsManager.getMount(key);
		if(!mount)return;
		const items:MenuNodeView[]=[];
		const handlers:Array<(()=>void)|undefined>=[];
		const addItem=(item:MenuNodeView,fn:()=>void)=>{items.push(item);handlers.push(fn)};
		const addSep=()=>{items.push({kind:'separator'});handlers.push(undefined)};
		if(mount.mounted){
			const targetPath=mount.friendlyPath??mount.mountPath;
			const openUri=row.uri||'file://'+encodeURI(targetPath);
			addItem({kind:'image',label:'_Open',tooltip:`Open ${mount.label}`,accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'document-open'},action:'gvfs-open'},()=>context.send('open',openUri));
			addItem({kind:'image',label:'Open in New _Tab',tooltip:`Open ${mount.label} in a new tab`,accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'tab-new'},action:'gvfs-open-tab'},()=>context.send('open-uri-in-new-tab',openUri));
			if(mount.canEject){
				addSep();
				addItem({kind:'image',label:mount.removable?'_Eject':'_Unmount',tooltip:`Unmount ${mount.label}`,accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'media-eject'},action:'gvfs-unmount'},()=>void gvfsManager.unmount(mount.key));
			}
			addSep();
			addItem({kind:'image',label:'_Properties...',tooltip:`View properties of ${mount.label}`,accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'document-properties'},action:'gvfs-properties'},()=>{
				if(mount.scheme==='vm')openVmPropertiesDialog(mount.key);
				else context.send('request-properties-uri',openUri);
			});
		}else{
			addItem({kind:'image',label:'_Mount',tooltip:`Mount ${mount.label}`,accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'drive-harddisk'},action:'gvfs-mount'},()=>{
				void gvfsManager.remount(mount.key).then(ok=>{
					if(ok&&!disposed){
						const targetPath=mount.friendlyPath??mount.mountPath;
						context.send('open','file://'+encodeURI(targetPath));
					}
				});
			});
			addSep();
			addItem({kind:'image',label:'_Properties...',tooltip:`View properties of ${mount.label}`,accel:'',useUnderline:true,sensitive:true,icon:{kind:'name',name:'document-properties'},action:'gvfs-properties'},()=>openVmPropertiesDialog(mount.key));
		}
		popup?.popdown();
		const menu=showThunarMenu(items,{
			...placement,
			activate:path=>{handlers[path[0]]?.()},
			statusbar:{push:text=>{status.pop(menuStatus);status.push(menuStatus,text)},pop:()=>status.pop(menuStatus)},
		});
		if(menu){popup=menu;menu.connect('deactivate',()=>{if(popup===menu)popup=undefined})}
	};
	// thunar_shortcuts_view_button_press_event, button 3: an item row opens
	// thunar_shortcuts_view_context_menu, a header or the empty area the
	// visibility menu; thunar_shortcuts_view_popup_menu for the keyboard
	const shortcutMenu=(row:Shortcut|undefined,placement:MenuPlacement)=>{
		if(row?.deviceId==='gdrive'){showGoogleDriveMenu(row,placement);return}
		if(row?.deviceId?.startsWith('gvfs:')){showGVfsDeviceMenu(row,placement);return}
		if(row?.uri&&row.group)requestContextMenu({kind:'shortcut',uri:row.uri,group:row.group},placement);
		else requestContextMenu({kind:'shortcut-visibility'},placement);
	};
	tree.connect('button-press-event',(_sender,event:PointerEvent)=>{
		if(event.button===1){
			const rect=tree.element.getBoundingClientRect(),path=tree.getPathAtPos(event.clientX-rect.left,event.clientY-rect.top);
			const row=path?shortcutRows[path[0]]:undefined;
			if(row?.uri){event.preventDefault();context.send('open-uri-in-new-tab',row.uri);return true;}
			return false;
		}
		if(event.button!==2)return false;
		const rect=tree.element.getBoundingClientRect(),path=tree.getPathAtPos(event.clientX-rect.left,event.clientY-rect.top);
		tree.grabFocus();
		shortcutMenu(path?shortcutRows[path[0]]:undefined,{pointer:{clientX:event.clientX,clientY:event.clientY},anchor:tree});
		return true;
	});
	tree.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
		if(!isContextMenuKey(event))return false;
		const path=tree.getSelectedPaths()[0];
		if(!path)return false;
		const cell=tree.element.querySelectorAll('[aria-selected="true"]')[0]?.getBoundingClientRect();
		shortcutMenu(shortcutRows[path[0]],{anchor:tree,anchorRect:cell});
		return true;
	});
	suppressDomContextMenu(side.element);
	const preferencesDialogs=createPreferencesDialogHost(context);
	let path='';
	let fileActions={create:false,folder:false,rename:false,copy:false,cut:false,paste:false,pasteLink:false},closeDialog:(()=>void)|undefined;
	const foldersSelected=()=>!!state?.selected.length&&state.selected.every(uri=>state?.rows.some(row=>row.uri===uri&&row.directory));
	const actionSensitive=(action:string)=>action==='open-in-new-tabs'||action==='open-in-new-windows'?foldersSelected():action==='open-selected'||action==='open-with-menu'?!!state?.selected.length:action==='request-create-file'?fileActions.create&&!!context.mountTransient:action==='request-create-folder'?fileActions.folder&&!!context.mountTransient:action==='request-rename'?fileActions.rename&&!!context.mountTransient:action==='copy-files'?fileActions.copy:action==='cut-files'?fileActions.cut:action==='paste-files'?fileActions.paste:action==='paste-link'?fileActions.pasteLink:action==='request-select-pattern'||action==='request-preferences'||action==='request-properties'||action==='about'?!!context.mountTransient:action==='add-bookmark'?!!state?.directory:true;

	const updateMenuSensitivity=()=>{if(menuActions?.menu!==popup)return;for(const [item,action] of menuActions?.items??[])item.setSensitive(actionSensitive(action));};
	const run=(action:string)=>{
		if(!actionSensitive(action))return;
		if(action==='close')context.requestClose();
		else if(action==='location'){requestEntry()}
		else if(action==='search'){if(searchOpen)closeSearch();else openSearch()}
		else if(action==='search-shortcut'){if(searchOpen&&searchEntry.input===root.element.ownerDocument.activeElement)closeSearch();else openSearch()}
		else if(action==='cycle-view'){
			const next=state?.viewType==='ThunarIconView'?'ThunarDetailsView':state?.viewType==='ThunarDetailsView'?'ThunarCompactView':'ThunarIconView';
			context.send('view-type',next);
		}
		else if(action==='about'){closeDialog?.();closeDialog=showAboutDialog(context,settings?.icons['about']??'',()=>{closeDialog=undefined})}
		else if(action==='location-style-buttons')context.send('location-style','ThunarLocationButtons');
		else if(action==='location-style-entry')context.send('location-style','ThunarLocationEntry');
		else if(action==='view-as-icons')context.send('view-type','ThunarIconView');
		else if(action==='view-as-detailed-list')context.send('view-type','ThunarDetailsView');
		else if(action==='view-as-compact-list')context.send('view-type','ThunarCompactView');
		else context.send(action);
	};
	function populateMenu(menu:GtkMenu,entries:MenuAction[]):void{
		for(const child of menu.getChildren()){menu.remove(child);child.destroy()}
		popup=menu;const items=new Map<GtkMenuItem,string>();menuActions={menu,items};
		for(const entry of entries){
			if(entry===null){
				menu.append(new GtkSeparatorMenuItem({visible:true}));
				continue;
			}
			const [label,action,accel]=entry;
			if((action==='open-in-new-tabs'||action==='open-in-new-windows')&&!foldersSelected())continue;
			const checked=action==='toggle-show-hidden'?settings?.showHidden:action==='toggle-menubar'?settings?.menubar:action==='toggle-statusbar'?settings?.statusbar:action==='location-style-buttons'?settings?.locationStyle==='ThunarLocationButtons':action==='location-style-entry'?settings?.locationStyle==='ThunarLocationEntry':undefined;
			// THUNAR_ACTION_MANAGER_ACTION_RENAME is "Bulk _Rename..." for several files
			const text=action==='request-rename'&&(state?.selected.length??0)>1?'Bulk Rename...':label;
			const props={label:text,visible:true,...(accel?{accelerator:accel}:{})};
			const item=checked===undefined?new GtkMenuItem({...props,sensitive:!!action&&actionSensitive(action)}):new GtkCheckMenuItem({...props,active:checked});
			if(action==='open-with-menu'){
				const submenu=new GtkMenu(),id=++associationSerial;item.setSubmenu(submenu);item.setSensitive(false);
				associationMenu={id,item,menu:submenu,parent:menu};if(state?.selected.length)context.send('request-open-with',id);
			}else if(action){items.set(item,action);item.connect('activate',()=>{
				// A menu restores its previous focus on popdown. Transfer focus to
				// the temporary location entry or search bar only after that restoration.
				if(action==='location'||action==='search')queueMicrotask(()=>{if(!disposed)run(action)});
				else run(action);
			});}
			menu.append(item);
		}
		// thunar-window.c:3608 (thunar_window_update_bookmarks_menu): list GTK bookmarks below Add Bookmark.
		if(entries===menus.Bookmarks){
			const bookmarks=shortcutRows.filter((row):row is Shortcut&{uri:string}=>row.group==='places-bookmarks'&&typeof row.uri==='string'&&row.uri.length>0);
			if(bookmarks.length>0){
				menu.append(new GtkSeparatorMenuItem({visible:true}));
				for(const row of bookmarks){
					const tooltip=row.tooltip||`Open "${row.label}"`;
					const item=row.iconUrl
						?new GtkImageMenuItem({label:row.label,visible:true,'pixel-size':16,src:row.iconUrl,'tooltip-text':tooltip})
						:new GtkMenuItem({label:row.label,visible:true,'tooltip-text':tooltip});
					item.connect('activate',()=>context.send('open',row.uri));
					menu.append(item);
				}
			}
		}
	}
	function openMenu(parent:GtkWidget,entries:MenuAction[]):void{
		cancelHistoryMenu();popup?.popdown();const menu=new GtkMenu();
		populateMenu(menu,entries);
		menu.connect('deactivate',()=>queueMicrotask(()=>{if(popup===menu)popup=undefined;if(associationMenu?.parent===menu)associationMenu=undefined;if(menuActions?.menu===menu)menuActions=undefined;menu.destroy()}));
		menu.popupAtWidget(parent);
	}
	const menubarMenus:GtkMenu[]=[];
	for(const [label,entries] of Object.entries(menus)){
		const heading=new GtkMenuItem({label:'_'+label,'use-underline':true,visible:true});
		const menu=new GtkMenu({visible:false});
		menubarMenus.push(menu);
		menu.connect('show',()=>{cancelHistoryMenu();populateMenu(menu,entries)});
		menu.connect('deactivate',()=>{if(popup===menu)popup=undefined;if(associationMenu?.parent===menu)associationMenu=undefined;if(menuActions?.menu===menu)menuActions=undefined});
		heading.setSubmenu(menu);
		menubar.append(heading);
	}
	function makeTool(id:string):GtkToolButton{
		const old=toolButtons.get(id);if(old)return old.button;
		const [label,action]=actions[id]??[id];
		const image=new GtkImage({visible:true,'icon-size':16,'pixel-size':16});
		const button=new GtkToolButton({visible:true,label,'tooltip-text':label,sensitive:!!action||id==='menu'});button.setIconWidget(image);
		button.connect('clicked',()=>{if(action)run(action);else if(id==='menu')openMenu(button,Object.values(menus).flat())});
		if(id==='back'||id==='forward'){
			// thunar_window_history_clicked handles button 3 on press, and
			// popup-menu handles the keyboard equivalent. Suppress the later
			// browser contextmenu after the same right-button press.
			button.connect('button-press-event',(_sender,event:PointerEvent)=>{
				if(event.button!==2)return false;
				requestHistoryMenu(id,{clientX:event.clientX,clientY:event.clientY});return true;
			});
			button.connect('popup-menu',(_sender,event:MouseEvent)=>{
				if(event.button!==2)requestHistoryMenu(id);return true;
			});
			button.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
				if(event.key==='ContextMenu'||event.key==='F10'&&event.shiftKey){requestHistoryMenu(id);return true}
				return false;
			});
		}
		toolButtons.set(id,{button,image});return button;
	}
	function applySettings(next:WindowSettings):void{
		settings=next;applying=true;
		try{
			menubar.setVisible(next.menubar);csdUpdate(next.menubar);status.setVisible(next.statusbar);
			headerBar?.setWindowIcons({minimize:next.icons['window-minimize'],maximize:next.icons['window-maximize'],restore:next.icons['window-restore'],close:next.icons['window-close']});pane.setProperty('position',next.separator);
			toolbar.setIconSize('small-toolbar');
			if(shortcutIcon.size!==next.shortcutIconSize){shortcutIcon.size=next.shortcutIconSize;col.queueResize()}
			if(toolbarSpec!==next.toolbar+'|'+next.menubar){
				toolbarSpec=next.toolbar+'|'+next.menubar;
				for(const child of toolbar.getChildren())toolbar.remove(child);
				for(const item of next.toolbar.split(',')){
					const [id,on]=item.split(':');if(on!=='1')continue;
					if(id==='location-bar')toolbar.insert(locationItem,-1);
					else if(id in actions)toolbar.insert(makeTool(id),-1);
				}
				if(!next.menubar&&!toolbar.getChildren().includes(makeTool('menu')))toolbar.insert(makeTool('menu'),-1);
			}
			for(const [id,{button,image}] of toolButtons){
				image.setProperty('icon-size',16);
				image.setProperty('pixel-size',16);
				image.setProperty('icon-surface',next.toolbarIconSurfaces[id]);
				image.setProperty('symbolic',next.toolbarIconSymbolic[id]);
				image.setProperty('src',next.icons[id]??'');
				if(id==='back')button.setSensitive(state?.canBack??false);
				else if(id==='forward')button.setSensitive(state?.canForward??false);
				else if(id==='open-parent')button.setSensitive(state?.directory!=='file:///');
			}
			for(const p of pages.values())p.closeIcon.setProperty('src',next.icons['close-tab']??'');
			pathEntry.setDirectoryIcon(next.locationIcon);locationButtons.setIcons(next.icons);locationButtons.applyRows(next.locationButtons);installLocation();
		}finally{applying=false}
	}
	let preferredShortcutUri:string|null=null;
	let preferredShortcutIndex:number|null=null;
	function applyShortcuts(rows:Shortcut[]):void{
		shortcutRows=rows;applying=true;
		try{
			const next=new GtkListStore();
			for(const row of rows)next.append([row.label,row.iconUrl,row.uri,row.uri!==null,row.uri===null,row.mounted!==false,row.ejectIconUrl??'',Boolean(row.ejectIconUrl)]);
			tree.setModel(next);store.dispose();store=next;
			const dir=state?.directory;
			let index=-1;
			if(preferredShortcutIndex!==null&&rows[preferredShortcutIndex]?.uri!==null&&rows[preferredShortcutIndex]?.uri===dir&&preferredShortcutUri===dir){
				index=preferredShortcutIndex;
			}else{
				index=rows.findIndex(row=>row.uri!==null&&row.uri===dir);
			}
			if(index>=0)tree.selectPath([index]);
		}finally{applying=false}
	}
	function applyState(next:StandardViewState):void{
		const directoryChanged=state?.directory!==next.directory;state=next;

		setStatus(next.statusbarText);
		if(directoryChanged){
			cancelHistoryMenu();
			typeahead.close(false);
			path=next.fullParsedPath;
			if(next.directory?.startsWith('file:')&&path&&!path.endsWith('/'))path+='/';
			pathEntry.setDirectory(path);applyShortcuts(shortcutRows);
		}
		toolButtons.get('back')?.button.setSensitive(next.canBack);
		toolButtons.get('forward')?.button.setSensitive(next.canForward);
		toolButtons.get('open-parent')?.button.setSensitive(next.directory!=='file:///');
		const switcher=toolButtons.get('view-switcher');
		if(switcher){
			const label=next.viewType==='ThunarIconView'?'View as Icons (click to switch)':next.viewType==='ThunarDetailsView'?'View as Detailed List (click to switch)':'View as Compact List (click to switch)';
			switcher.button.setProperty('tooltip-text',label);
			const iconKey=next.viewType==='ThunarIconView'?'view-as-icons':next.viewType==='ThunarDetailsView'?'view-as-detailed-list':'view-as-compact-list';
			if(settings?.icons[iconKey])switcher.image.setProperty('src',settings.icons[iconKey]);
		}
	}
	tree.connect('row-activated',(_sender,indices:number[])=>{
		if(applying)return;
		const row=shortcutRows[indices[0]];
		preferredShortcutIndex=indices[0]??null;
		preferredShortcutUri=row?.uri??null;
		if(row?.deviceId==='gdrive'){
			if(row.mounted===false){
				if(googleDrive.getStatus().connected){
					void googleDrive.mountDrive().then(ok=>{if(ok&&!disposed)context.send('open','file:///mnt/gdrive')});
				}else{
					openGoogleDriveDialog();
				}
			}else{
				context.send('open','file:///mnt/gdrive');
			}
			return;
		}
		if(row?.deviceId?.startsWith('gvfs:')){
			const key=row.deviceId.slice(5);
			const mount=gvfsManager.getMount(key);
			if(mount&&!mount.mounted){
				void gvfsManager.remount(key).then(ok=>{
					if(ok&&!disposed){
						const targetPath=mount.friendlyPath??mount.mountPath;
						context.send('open','file://'+encodeURI(targetPath));
					}
				});
				return;
			}
			if(row.uri){context.send('open',row.uri);return}
		}
		if(row?.uri)context.send('open',row.uri);
	});
	pane.connect('notify::position',()=>{if(!applying)context.send('paned-position',pane.getProperty<number>('position'))});
	root.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
		if(menubar.windowActivateMenubar(event)||menubar.windowMnemonicActivate(event))return true;
		const inInput=event.target===location.input||event.target===searchEntry.input||isEditableTarget(event.target);
		let action:string|undefined;
		if(event.altKey&&event.key==='Left'||event.altKey&&event.key==='ArrowLeft')action='back';
		else if(event.altKey&&event.key==='ArrowRight')action='forward';
		else if(event.altKey&&event.key==='ArrowUp')action='up';
		else if(event.altKey&&event.key==='Home')action='home';
		else if(event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='n')action='new-window';
		else if(event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='p'&&!inInput)action='open-in-new-tabs';
		else if(event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='o'&&!inInput)action='open-in-new-windows';
		else if(event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='o'&&!inInput)action='open-selected';
		else if(event.ctrlKey&&event.key.toLowerCase()==='t')action='new-tab';
		else if(event.ctrlKey&&event.key.toLowerCase()==='w')action='close-tab';
		else if(event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='q')action='close';
		else if(event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='f')action='search-shortcut';
		else if(event.ctrlKey&&!event.shiftKey&&event.key.toLowerCase()==='d')action='add-bookmark';
		else if(event.ctrlKey&&(event.key==='PageDown'||event.key==='Tab'&&!event.shiftKey))action='next-tab';
		else if(event.ctrlKey&&(event.key==='PageUp'||event.key==='Tab'&&event.shiftKey))action='previous-tab';
		else if(event.ctrlKey&&event.key.toLowerCase()==='l')action='location';
		else if(event.ctrlKey&&event.key.toLowerCase()==='h')action='toggle-show-hidden';
		else if(event.ctrlKey&&event.key.toLowerCase()==='m')action='toggle-menubar';
		else if(event.key==='F2'&&!inInput)action='request-rename';
		// <Alt>Return: thunar-action-manager.c THUNAR_ACTION_MANAGER_ACTION_PROPERTIES
		else if(event.altKey&&!event.ctrlKey&&event.key==='Enter')action='request-properties';
		else if(event.key==='F5'||event.ctrlKey&&event.key.toLowerCase()==='r')action='reload';
		else if(event.ctrlKey&&event.key==='1')action='view-as-icons';
		else if(event.ctrlKey&&event.key==='2')action='view-as-detailed-list';
		else if(event.ctrlKey&&event.key==='3')action='view-as-compact-list';
		else if(event.ctrlKey&&(event.key==='+'||event.key==='='))action='zoom-in';
		else if(event.ctrlKey&&event.key==='-')action='zoom-out';
		else if(event.ctrlKey&&event.key==='0')action='zoom-reset';
		else if(event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='n')action='request-create-folder';
		else if(event.ctrlKey&&event.key.toLowerCase()==='x'&&!inInput)action='cut-files';
		else if(event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='v'&&!inInput)action='paste-link';
		else if(event.ctrlKey&&event.key.toLowerCase()==='c'&&!inInput)action='copy-files';
		else if(event.ctrlKey&&event.key.toLowerCase()==='v'&&!inInput)action='paste-files';
		else if(event.ctrlKey&&event.shiftKey&&event.key.toLowerCase()==='i'&&!inInput)action='invert-selection';
		else if(event.ctrlKey&&event.key.toLowerCase()==='s'&&!inInput)action='request-select-pattern';
		else if(event.ctrlKey&&event.key.toLowerCase()==='a'&&!inInput)action='select-all';
		if(action){run(action);return true}
		if(!inInput&&!popup&&!closeDialog&&typeahead.handleKeyDown(event))return true;
	});
	const propertiesDialogs=new ThunarPropertiesDialogsView(context);
	const chooserDialogs=new ThunarChooserDialogsView(context);
	const renamerDialogs=new ThunarRenamerDialogsView(context);
	const pushGoogleDriveState=(s:GoogleDriveStatus)=>{
		if(disposed)return;
		context.send('gdrive-state',{mounted:s.mounted,email:s.email,syncEnabled:s.syncEnabled,syncing:s.syncStatus==='syncing'});
	};
	const stopGoogleDriveSub=subscribeGoogleDrive(pushGoogleDriveState);
	const pushGVfsMounts=()=>{
		if(disposed)return;
		context.send('gvfs-mounts',gvfsManager.listMountInfos() as unknown as CloneValue);
	};
	const stopGVfsSub=gvfsManager.subscribeMounts(()=>pushGVfsMounts());
	const onVmMountsChanged=()=>pushGVfsMounts();
	if(typeof window!=='undefined'&&typeof window.addEventListener==='function'){
		window.addEventListener(VIBEBOX_VM_MOUNTS_EVENT,onVmMountsChanged);
		window.addEventListener(VIBEBOX_VM_MOUNTS_LEGACY_EVENT,onVmMountsChanged);
	}
	const pushDiskVolumes=()=>{
		if(disposed)return;
		context.send('disk-volumes',gvfsManager.getVolumes() as unknown as CloneValue);
	};
	const stopVolumeSub=gvfsManager.subscribeVolumes(()=>pushDiskVolumes());
	const syncLive = (globalThis as { __vibeosSyncLiveVmMounts?: () => void }).__vibeosSyncLiveVmMounts;
	if (typeof syncLive === 'function') syncLive();
	root.showAll();context.send('window-init');pushGoogleDriveState(googleDrive.getStatus());pushGVfsMounts();pushDiskVolumes();
	return {
		receive(message:ProgramMessage){
			if(disposed||preferencesDialogs.receive(message))return;
			if(propertiesDialogs.receive(message)||chooserDialogs.receive(message))return;
			if(renamerDialogs.receive(message))return;
			switch(message.type){
				case 'tabs':applyTabs(message.payload as unknown as WindowTabsState);break;
				case 'tab-state':{
					const data=message.payload as unknown as {id:number;state:StandardViewState};
					applyPageState(data.id,data.state);if(data.id===activeId)applyState(data.state);break;
				}
				case 'close-window':context.requestClose();break;
				case 'window-settings':applySettings(message.payload as unknown as WindowSettings);settingsReady=true;markContentReady();break;
				case 'shortcuts':applyShortcuts(message.payload as unknown as Shortcut[]);shortcutsReady=true;markContentReady();break;
				case 'history-menu':{
					const data=message.payload as unknown as HistoryMenuRequest&{entries:HistoryMenuEntry[]},pending=pendingHistory;
					if(!pending||!sameHistoryMenuRequest(pending.request,data)||data.tab!==activeId||data.directory!==state?.directory)break;
					const parent=toolButtons.get(data.type)?.button;
					if(!parent?.getProperty('sensitive')||!data.entries.length){pendingHistory=undefined;break}
					popup?.popdown();
					const menu=showHistoryMenu(data.entries,parent.getChildren()[0]??parent,id=>{
						if(sameHistoryMenuRequest(pendingHistory?.request,pending.request)&&activeId===data.tab&&state?.directory===data.directory){pendingHistory=undefined;context.send('history-activate',{request:pending.request,id} as unknown as CloneValue)}
					},pending.pointer);
					if(menu){popup=historyPopup=menu;menu.connect('deactivate',()=>{if(popup===menu)popup=undefined;if(historyPopup===menu)historyPopup=undefined;if(sameHistoryMenuRequest(pendingHistory?.request,pending.request))pendingHistory=undefined})}
					else pendingHistory=undefined;
					break;
				}
				case 'path-entry-result':pathEntry.applyResult(message.payload as unknown as PathEntryResult&{id:number;append:boolean;tab:boolean});break;
				case 'location-reset':path=String(message.payload??'');pathEntry.setDirectory(path);endTemporaryEntry();break;
				case 'focus-current-view':focusCurrentView();break;
				case 'open-with-applications':{
					const data=message.payload as unknown as {id:number;apps:{id:string;label:string}[];single?:boolean},pending=associationMenu;
					if(pending?.id!==data.id||popup!==pending.parent)break;
					for(const app of data.apps){const item=new GtkMenuItem({label:app.label});item.connect('activate',()=>context.send('open-with-app',{id:data.id,appId:app.id}));pending.menu.append(item)}
					// thunar_action_manager_build_application_submenu for one file
					if(data.single){
						const other=new GtkMenuItem({label:'Ope_n With Other Application...','use-underline':true,'tooltip-text':'Choose another application with which to open the selected file'});
						other.connect('activate',()=>context.send('open-with-other'));
						const preferred=new GtkMenuItem({label:'Set Defa_ult Application...','use-underline':true,'tooltip-text':'Choose an application which should be used by default to open the selected file'});
						preferred.connect('activate',()=>context.send('set-default-app'));
						pending.menu.append(new GtkSeparatorMenuItem());pending.menu.append(other);pending.menu.append(new GtkSeparatorMenuItem());pending.menu.append(preferred);
					}
					pending.item.setSensitive(data.apps.length>0||data.single===true);break;
				}
				case 'context-menu':showContextMenu(message.payload as unknown as {serial:number;items:MenuNodeView[];redirect:boolean});break;
				case 'menu-action-missing':{
					// an item upstream shows whose action the port lacks
					const data=message.payload as unknown as {label:string;text:string};
					if(context.mountTransient){closeDialog?.();closeDialog=showErrorDialog(context,'"'+data.label+'" is not available in this port',data.text,()=>{closeDialog=undefined})}
					else setStatus('Not available in this port: '+data.text);
					break;
				}
				// only a window of the application host trashes and deletes
				case 'app-trash-files':case 'app-unlink-files':setStatus('Not available in this port: '+(message.type==='app-trash-files'?'Move to Trash':'Delete')+' without the Thunar application');break;
				case 'file-actions':fileActions=message.payload as unknown as typeof fileActions;updateMenuSensitivity();break;
				case 'select-pattern-dialog':{
					const data=message.payload as unknown as {id:number;iconUrl:string};
					closeDialog?.();closeDialog=showSelectPatternDialog(context,data.iconUrl,result=>{closeDialog=undefined;if(!disposed)context.send('select-pattern-response',{id:data.id,...result})});break;
				}
				case 'app-message-dialog':{
					// application-modal: it does not replace this window's own dialog
					const data=message.payload as unknown as {id:number;spec:AppMessageDialogSpec};
					showAppMessageDialog(context,data.spec,response=>{if(!disposed)context.send('app-message-dialog-response',{id:data.id,response})});break;
				}
				case 'open-folders-dialog':{
					const data=message.payload as unknown as {id:number;count:number};
					closeDialog?.();closeDialog=showOpenFoldersDialog(context,data.count,accepted=>{closeDialog=undefined;if(!disposed)context.send('open-folders-response',{id:data.id,accepted})});break;
				}
				case 'rename-dialog':{
					const data=message.payload as unknown as {id:number;name:string;directory:boolean;iconUrl:string};
					closeDialog?.();closeDialog=showRenameFileDialog(context,data.name,data.iconUrl,data.directory,name=>{closeDialog=undefined;if(!disposed)context.send('rename-response',{id:data.id,name})});break;
				}
				case 'rename-dismiss':closeDialog?.();break;
				case 'create-file-dialog':{
					const data=message.payload as unknown as {id:number;name:string;iconUrl:string;folder?:boolean;title?:string};
					closeDialog?.();closeDialog=showCreateFileDialog(context,data.name,data.iconUrl,name=>{closeDialog=undefined;if(!disposed)context.send('create-file-response',{id:data.id,name})},data.folder===true,data.title);break;
				}
				case 'copy-conflict':{
					const data=message.payload as unknown as {id:number;source:string;destination:string};
					closeDialog?.();closeDialog=showCopyConflictDialog(context,data.source,data.destination,response=>{closeDialog=undefined;if(!disposed)context.send('copy-conflict-response',{id:data.id,response})});break;
				}
				case 'operation-error':{
					if(context.mountTransient){closeDialog?.();closeDialog=showErrorDialog(context,'Error while processing file operation',String(message.payload),()=>{closeDialog=undefined})}
					else setStatus(String(message.payload));break;
				}
				case 'error':setStatus(String(message.payload));break;
			}
		},
		dispose(){disposed=true;typeahead.dispose();stopGoogleDriveSub();stopGVfsSub();if(typeof window!=='undefined'&&typeof window.removeEventListener==='function'){window.removeEventListener(VIBEBOX_VM_MOUNTS_EVENT,onVmMountsChanged);window.removeEventListener(VIBEBOX_VM_MOUNTS_LEGACY_EVENT,onVmMountsChanged);}stopVolumeSub();cancelHistoryMenu();closeDialog?.();preferencesDialogs.dispose();propertiesDialogs.dispose();chooserDialogs.dispose();renamerDialogs.dispose();for(const menu of menubarMenus)menu.destroy();if(popup&&!menubarMenus.includes(popup))popup.destroy();pathEntry.dispose();locationButtons.dispose();for(const id of [...pages.keys()])disposePage(id);store.dispose();root.destroy();removeApplicationCss()},
	};
}
