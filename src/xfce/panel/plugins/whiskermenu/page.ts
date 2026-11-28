// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/page.cpp, favorites-page.cpp,
// recent-page.cpp, and the view halves of search-page.cpp,
// applications-page.cpp and category.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The pages run in the view thread on GtkListStore and GtkTreeStore models;
// the widgets they drive come through PageFactory, so this file has no DOM
// (whiskermenu.view.ts supplies the factory). COLUMN_LAUNCHER holds an
// element key: 'launcher:<desktop id>', 'action:<n>', 'run', or null for a
// category row and a separator, which the worker resolves when it runs.
import type {GtkTreeStore,TreeIter,TreePath} from '../../../../vgtk/widgets/treeStore.ts';
import type {StringList} from './settings-values.ts';
import {DefaultCategory,ViewMode} from './settings.ts';
import type {WhiskerCategoryData,WhiskerLauncherData,WhiskerMenuData,WhiskerRow,WhiskerSearchRow,WhiskerSettingsData} from './whiskermenu-types.ts';

// LauncherView::Columns
export enum Column { COLUMN_ICON=0, COLUMN_TEXT, COLUMN_TOOLTIP, COLUMN_LAUNCHER, N_COLUMNS }
export const columnTypes=['string','string','string','string'];

export interface PointerLike {button:number;x:number;y:number;ctrlKey?:boolean;clientX?:number;clientY?:number}
export interface LauncherViewHandlers {
	activated(path:TreePath):void;
	buttonPress(event:PointerLike):boolean;
	buttonRelease(event:PointerLike):boolean;
	// the URI a drag of the pressed row offers as text/uri-list
	dragUri():string|null;
	// drag-data-get with info 1 (text/uri-list), asked by another program's drop
	dragDataGet():string|null;
	dragEnd():void;
	popupMenu():boolean;
	// a same-widget row move (GTK_TREE_MODEL_ROW) from one row to a position
	rowMoved(from:TreePath,to:number):void;
}
// LauncherView (launcher-view.h), implemented by LauncherTreeView and LauncherIconView
export interface LauncherViewLike {
	readonly iconView:boolean;
	handlers:LauncherViewHandlers|null;
	getModel():GtkTreeStore|null;
	setModel(model:GtkTreeStore):void;
	unsetModel():void;
	getCursor():TreePath|null;
	getPathAtPos(x:number,y:number):TreePath|null;
	getSelectedPath():TreePath|null;
	isPathSelected(path:TreePath):boolean;
	activatePath(path:TreePath):void;
	scrollToPath(path:TreePath):void;
	selectPath(path:TreePath):void;
	setCursor(path:TreePath):void;
	setFixedHeightMode(fixedHeight:boolean):void;
	setSelectionMode(mode:'single'|'browse'):void;
	hideTooltips():void;
	showTooltips():void;
	clearSelection():void;
	collapseAll():void;
	// set_drag_source/set_drag_dest with the targets of Page::set_reorderable
	setDragSource(reorderable:boolean):void;
	setDragDest():void;
	unsetDragSource():void;
	unsetDragDest():void;
	reloadIconSize(size:number):void;
	// gtk_adjustment_set_value (adjustment, lower) on the vertical adjustment
	scrollToTop():void;
	destroy():void;
}
export interface CategoryButtonLike {
	getActive():boolean;
	setActive(active:boolean):void;
	joinGroup(button:CategoryButtonLike):void;
	reloadIconSize(size:number,showName:boolean):void;
	onToggled(callback:()=>void):void;
	setVisible(visible:boolean):void;
	destroy():void;
}
export interface PageScroller {setView(view:LauncherViewLike):void;destroy():void}
export interface MenuItemSpec {label?:string;icon?:string;sensitive?:boolean;separator?:boolean;activate?:()=>void}
export interface PageFactory {
	createButton(icon:string,text:string):CategoryButtonLike;
	createView(iconView:boolean):LauncherViewLike;
	createScroller():PageScroller;
	// gtk_list_store_new or gtk_tree_store_new with the N_COLUMNS columns
	newStore(tree:boolean):GtkTreeStore;
	// gtk_menu_popup_at_pointer; selection-done drops the selected launcher
	popupMenu(items:MenuItemSpec[],event:PointerLike|null,done:()=>void):void;
}
// what the pages ask of Window
export interface PageWindow {
	readonly factory:PageFactory;
	settings():WhiskerSettingsData;
	send(event:string,value?:unknown):void;
	hide():void;
	setChildHasFocus():void;
	getActivePage():Page;
	getFavorites():FavoritesPage;
	getRecent():RecentPage;
	getApplications():ApplicationsPageView;
	getSearchText():string;
	setCategories(buttons:CategoryButtonLike[]):void;
	setItems():void;
	setLoaded():void;
	unsetItems():void;
	showFavorites():void;
	// the view's wm_settings->favorites and wm_settings->recent
	readonly favorites:StringList;
	readonly recent:StringList;
}

function launcherRow(launcher:WhiskerLauncherData):unknown[]{return [launcher.icon,launcher.text,launcher.tooltip,'launcher:'+launcher.id];}
const launcherId=(key:unknown)=>typeof key==='string'&&key.startsWith('launcher:')?key.slice(9):null;

export class Page {
	private readonly button:CategoryButtonLike|null=null;
	private readonly widget:PageScroller;
	private view!:LauncherViewLike;
	protected selectedLauncher:WhiskerLauncherData|null=null;
	private dragEnabled=true;
	private launcherDragged=false;
	private reorderable=false;
	constructor(private readonly window:PageWindow,icon?:string,text?:string){
		// create button
		if(icon&&text)this.button=window.factory.createButton(icon,text);
		// create view and add scrolling to it
		this.widget=window.factory.createScroller();
		this.createView();
		this.widget.setView(this.view);
	}
	getWidget():PageScroller{return this.widget;}
	getButton():CategoryButtonLike{
		if(!this.button)throw Error('Page has no button');
		return this.button;
	}
	getView():LauncherViewLike{return this.view;}
	protected getWindow():PageWindow{return this.window;}
	resetSelection():void{
		this.view.collapseAll();
		// set keyboard focus on first item and scroll to top
		this.selectFirst();
		// clear selection
		this.view.clearSelection();
	}
	selectFirst():void{
		// select and set keyboard focus on first item
		const model=this.view.getModel();
		if(model&&model.getRows().length){
			const path=[0];
			this.view.setCursor(path);
			this.view.selectPath(path);
			this.view.scrollToPath(path);
		}
		// scroll to top
		this.view.scrollToTop();
	}
	updateView():void{
		const icons=this.window.settings().viewMode===ViewMode.ViewAsIcons;
		if(icons===this.view.iconView)return;
		const view=this.view;
		this.createView();
		const model=view.getModel();
		if(model)this.view.setModel(model);
		view.destroy();
		this.widget.setView(this.view);
		this.viewCreated();
	}
	protected viewCreated():void{}
	protected setReorderable(reorderable:boolean):void{
		this.reorderable=reorderable;
		if(this.reorderable){
			this.view.setDragSource(true);
			this.view.setDragDest();
		}else{
			this.view.setDragSource(false);
			this.view.unsetDragDest();
		}
	}
	private createView():void{
		this.view=this.window.factory.createView(this.window.settings().viewMode===ViewMode.ViewAsIcons);
		this.view.handlers={
			activated:path=>this.launcherActivated(path),
			buttonPress:event=>this.viewButtonPressEvent(event),
			buttonRelease:event=>this.viewButtonReleaseEvent(event),
			dragUri:()=>this.selectedLauncher?.uri||null,
			dragDataGet:()=>this.viewDragDataGet(),
			dragEnd:()=>this.viewDragEnd(),
			popupMenu:()=>this.viewPopupMenuEvent(),
			rowMoved:(from,to)=>this.rowMoved(from,to),
		};
		this.setReorderable(this.reorderable);
	}
	protected rememberLauncher(_launcher:WhiskerLauncherData):boolean{return true;}
	private element(path:TreePath):unknown{
		const model=this.view.getModel();
		const iter=model?.getIter(path);
		return model&&iter?model.get(iter,Column.COLUMN_LAUNCHER):null;
	}
	launcherActivated(path:TreePath):void{
		// find element
		const key=this.element(path);
		if(typeof key!=='string'||!key)return;
		// add to recent
		const launcher=this.window.getApplications().find(launcherId(key)??'');
		if(launcher&&this.rememberLauncher(launcher))this.window.getRecent().add(launcher);
		// hide window
		this.window.hide();
		// execute app
		this.window.send('run',{key});
	}
	private launcherActionActivated(index:number):void{
		const launcher=this.selectedLauncher;
		if(!launcher)return;
		// add to recent
		if(this.rememberLauncher(launcher))this.window.getRecent().add(launcher);
		// hide window
		this.window.hide();
		// execute app
		this.window.send('run',{key:'launcher:'+launcher.id,action:index});
	}
	private viewButtonPressEvent(event:PointerLike):boolean{
		this.launcherDragged=false;
		const path=this.view.getPathAtPos(event.x,event.y);
		if(!path)return false;
		// gdk_event_triggers_context_menu: the secondary button
		if(event.button===2){
			this.createContextMenu(path,event);
			return true;
		}else if(event.button!==0)return false;
		const launcher=this.window.getApplications().find(launcherId(this.element(path))??'');
		if(!(this.selectedLauncher=launcher??null)){
			this.dragEnabled=false;
			this.view.unsetDragSource();
			this.view.unsetDragDest();
		}else if(!this.dragEnabled){
			this.dragEnabled=true;
			this.setReorderable(this.reorderable);
		}
		this.window.setChildHasFocus();
		return false;
	}
	private viewButtonReleaseEvent(event:PointerLike):boolean{
		if(event.button!==0)return false;
		if(this.launcherDragged){
			this.window.hide();
			this.launcherDragged=false;
		}
		return false;
	}
	private viewDragDataGet():string|null{
		if(!this.selectedLauncher)return null;
		this.launcherDragged=true;
		return this.selectedLauncher.uri||null;
	}
	private viewDragEnd():void{
		if(this.launcherDragged){
			this.window.hide();
			this.launcherDragged=false;
		}
	}
	private viewPopupMenuEvent():boolean{
		const path=this.view.getCursor();
		if(!path)return false;
		this.createContextMenu(path,null);
		return true;
	}
	// gtk_tree_view and gtk_icon_view reorderable drops: the row is inserted
	// at the drop position, then the source row is deleted
	private rowMoved(from:TreePath,to:number):void{
		const model=this.view.getModel();
		const iter=model?.getIter(from);
		if(!model||!iter)return;
		const values=[0,1,2,3].map(column=>model.get(iter,column));
		model.insert(to,values);
		model.remove(iter);
	}
	createContextMenu(path:TreePath,event:PointerLike|null):void{
		// get selected launcher
		const launcher=this.window.getApplications().find(launcherId(this.element(path))??'');
		if(!(this.selectedLauncher=launcher??null)||!launcher)return;
		const items:MenuItemSpec[]=[];
		// add menu items
		items.push({label:launcher.displayName,sensitive:false});
		items.push({separator:true});
		if(launcher.actions.length){
			launcher.actions.forEach((action,i)=>items.push({label:action.name,icon:action.icon,activate:()=>this.launcherActionActivated(i)}));
			items.push({separator:true});
		}
		const favorites=this.window.getFavorites();
		if(!favorites.contains(launcher))items.push({label:'Add to Favorites',icon:'bookmark-new',activate:()=>favorites.add(launcher)});
		else items.push({label:'Remove from Favorites',icon:'list-remove',activate:()=>favorites.remove(launcher)});
		items.push({label:'Add to Desktop',icon:'list-add',activate:()=>this.addSelectedToDesktop(launcher)});
		items.push({label:'Add to Panel',icon:'list-add',activate:()=>this.addSelectedToPanel(launcher)});
		if(!launcher.autostart)items.push({label:'Add to Autostart',icon:'list-add',activate:()=>this.window.send('autostart',{id:launcher.id,enabled:true})});
		else items.push({label:'Remove from Autostart',icon:'list-remove',activate:()=>this.window.send('autostart',{id:launcher.id,enabled:false})});
		items.push({separator:true});
		items.push({label:'Edit Application...',icon:'gtk-edit',activate:()=>this.editSelected(launcher)});
		items.push({label:'Hide Application',icon:'edit-delete',activate:()=>{this.window.hide();this.window.send('hide-launcher',launcher.id);}});
		this.extendContextMenu(items);
		// show context menu
		this.window.setChildHasFocus();
		this.window.factory.popupMenu(items,event,()=>{this.selectedLauncher=null;});
		// keep selection
		this.view.selectPath(path);
	}
	protected extendContextMenu(_items:MenuItemSpec[]):void{}
	private addSelectedToDesktop(launcher:WhiskerLauncherData):void{this.window.send('add-desktop',launcher.id);}
	private addSelectedToPanel(launcher:WhiskerLauncherData):void{this.window.send('add-panel',launcher.id);}
	private editSelected(launcher:WhiskerLauncherData):void{
		this.window.hide();
		this.window.send('edit',launcher.id);
	}
	destroy():void{
		this.button?.destroy();
		this.view.destroy();
		this.widget.destroy();
	}
}

export class FavoritesPage extends Page {
	constructor(window:PageWindow){
		super(window,'user-bookmarks','Favorites');
		this.viewCreated();
	}
	contains(launcher:WhiskerLauncherData|null):boolean{
		return launcher!==null&&this.getWindow().favorites.includes(launcher.id);
	}
	add(launcher:WhiskerLauncherData|null):void{
		if(!launcher||this.contains(launcher))return;
		// append to list of items
		this.getView().getModel()?.append(launcherRow(launcher));
	}
	remove(launcher:WhiskerLauncherData):void{
		const model=this.getView().getModel();
		if(!model)return;
		for(const iter of model.getRows()){
			if(model.get(iter,Column.COLUMN_LAUNCHER)==='launcher:'+launcher.id){model.remove(iter);break;}
		}
	}
	setMenuItems():void{
		const model=this.getWindow().getApplications().createLauncherModel(this.getWindow().favorites);
		this.getView().setModel(model);
		model.connect('row-changed',(_:unknown,path:TreePath,iter:TreeIter)=>this.onRowChanged(model,path,iter));
		model.connect('row-inserted',(_:unknown,path:TreePath,iter:TreeIter)=>this.onRowInserted(model,path,iter));
		model.connect('row-deleted',(_:unknown,path:TreePath)=>this.onRowDeleted(path));
	}
	unsetMenuItems():void{this.getView().unsetModel();}
	protected override extendContextMenu(items:MenuItemSpec[]):void{
		items.push({separator:true});
		items.push({label:'Sort Alphabetically A-Z',icon:'view-sort-ascending',activate:()=>this.sortAscending()});
		items.push({label:'Sort Alphabetically Z-A',icon:'view-sort-descending',activate:()=>this.sortDescending()});
	}
	protected override rememberLauncher(launcher:WhiskerLauncherData):boolean{
		return this.getWindow().settings().favoritesInRecent?true:!this.contains(launcher);
	}
	private onRowChanged(model:GtkTreeStore,path:TreePath,iter:TreeIter):void{
		const favorites=this.getWindow().favorites;
		const pos=path[0];
		if(pos>=favorites.size())return;
		const id=launcherId(model.get(iter,Column.COLUMN_LAUNCHER));
		if(id!==null)favorites.setAt(pos,id);
	}
	private onRowInserted(model:GtkTreeStore,path:TreePath,iter:TreeIter):void{
		const favorites=this.getWindow().favorites;
		const pos=path[0];
		const id=launcherId(model.get(iter,Column.COLUMN_LAUNCHER))??'';
		if(pos>=favorites.size())favorites.pushBack(id);
		else if(favorites.at(pos)!==id)favorites.insert(pos,id);
	}
	private onRowDeleted(path:TreePath):void{
		const favorites=this.getWindow().favorites;
		const pos=path[0];
		if(pos<favorites.size())favorites.erase(pos);
	}
	// std::sort with Element::less_than is the find_all () order
	private sort():WhiskerLauncherData[]{
		const applications=this.getWindow().getApplications();
		const items:WhiskerLauncherData[]=[];
		for(const favorite of this.getWindow().favorites.values()){
			const launcher=applications.find(favorite);
			if(launcher)items.push(launcher);
		}
		return items.sort((a,b)=>applications.sortIndex(a)-applications.sortIndex(b));
	}
	private sortAscending():void{
		const items=this.sort();
		const favorites=this.getWindow().favorites;
		favorites.clear();
		for(const launcher of items)favorites.pushBack(launcher.id);
		this.setMenuItems();
	}
	private sortDescending():void{
		const items=this.sort();
		const favorites=this.getWindow().favorites;
		favorites.clear();
		for(const launcher of items.reverse())favorites.pushBack(launcher.id);
		this.setMenuItems();
	}
	protected override viewCreated():void{this.setReorderable(true);}
	override destroy():void{this.unsetMenuItems();super.destroy();}
}

export class RecentPage extends Page {
	constructor(window:PageWindow){
		super(window,'document-open-recent','Recently Used');
		// prevent going over max
		const recent=window.recent,max=window.settings().recentItemsMax;
		if(recent.size()>max)recent.resize(max);
	}
	add(launcher:WhiskerLauncherData|null):void{
		const recent=this.getWindow().recent;
		if(!this.getWindow().settings().recentItemsMax||!launcher)return;
		const desktopId=launcher.id;
		if(!recent.empty()){
			const i=recent.indexOf(desktopId);
			// skip if already first launcher
			if(i===0)return;
			// move to front if already in list
			else if(i>=0){
				const model=this.getView().getModel();
				const iter=model?.getRows()[i];
				if(model&&iter)model.moveAfter(iter,undefined);
				recent.erase(i);
				recent.insert(0,desktopId);
				return;
			}
		}
		// prepend to list of items
		this.getView().getModel()?.insert(0,launcherRow(launcher));
		recent.insert(0,desktopId);
		// prevent going over max
		this.enforceItemCount();
	}
	enforceItemCount():void{
		const recent=this.getWindow().recent,max=this.getWindow().settings().recentItemsMax;
		if(recent.size()<=max)return;
		const store=this.getView().getModel();
		for(let i=recent.size()-1;i>=max;--i){
			const iter=store?.getRows()[i];
			if(store&&iter)store.remove(iter);
		}
		recent.resize(max);
	}
	setMenuItems():void{
		this.getView().setModel(this.getWindow().getApplications().createLauncherModel(this.getWindow().recent));
	}
	unsetMenuItems():void{this.getView().unsetModel();}
	protected override extendContextMenu(items:MenuItemSpec[]):void{
		items.push({separator:true});
		items.push({label:'Clear Recently Used',icon:'edit-clear',activate:()=>{
			this.getView().getModel()?.clear();
			this.getWindow().recent.clear();
		}});
	}
	override destroy():void{this.unsetMenuItems();super.destroy();}
}

// the view half of SearchPage: the worker matches, this page shows the rows
export class SearchPageView extends Page {
	private requested:string|null=null;
	private shown:string|null=null;
	private pendingActivate=false;
	private messageVisible=false;
	constructor(window:PageWindow,private readonly message:(visible:boolean)=>void){
		super(window);
		this.viewCreated();
	}
	isMessageVisible():boolean{return this.messageVisible;}
	// set_filter: the worker matches the query against the menu
	setFilter(filter:string|null):void{
		this.message(this.messageVisible=false);
		const window=this.getWindow();
		if(filter===null){
			this.requested=null;
			this.shown=null;
		}else if(this.requested===filter)return;
		else this.requested=filter;
		window.send('search',{text:filter,
			favorites:{data:[...window.favorites.values()],orderUnchanged:window.favorites.isOrderUnchanged()},
			recent:{data:[...window.recent.values()],orderUnchanged:window.recent.isOrderUnchanged()}});
	}
	// the search entry "activate": activate the selected result once the
	// results for the entry text are shown
	activateSelected():void{
		const text=this.getWindow().getSearchText()||null;
		this.setFilter(text);
		if(text!==null&&this.shown!==text){this.pendingActivate=true;return;}
		this.activateActive();
	}
	private activateActive():void{
		const view=this.getWindow().getActivePage().getView();
		const path=view.getSelectedPath();
		if(path)view.activatePath(path);
	}
	// the "Show search results" half of set_filter
	results(text:string|null,rows:readonly WhiskerSearchRow[],message:boolean,favoritesUnchanged:boolean,recentUnchanged:boolean):void{
		const window=this.getWindow();
		window.favorites.setOrderUnchanged(favoritesUnchanged);
		window.recent.setOrderUnchanged(recentUnchanged);
		if(text===null||text!==this.requested)return;
		this.shown=text;
		this.message(this.messageVisible=message);
		const store=window.factory.newStore(false);
		for(const row of rows)store.append([row.icon,row.text,row.tooltip,row.key]);
		this.getView().setModel(store);
		// find first result
		this.selectFirst();
		if(this.pendingActivate){this.pendingActivate=false;this.activateActive();}
	}
	setMenuItems():void{
		this.getView().unsetModel();
		this.requested=null;this.shown=null;
	}
	unsetMenuItems():void{
		this.getView().unsetModel();
		this.requested=null;this.shown=null;
	}
	protected override viewCreated():void{this.getView().setSelectionMode('browse');}
	override destroy():void{this.unsetMenuItems();super.destroy();}
}

// the view half of Category: its button and model
class CategoryView {
	private button:CategoryButtonLike|null=null;
	private ownsButton=true;
	private model:GtkTreeStore|null=null;
	constructor(private readonly window:PageWindow,readonly data:WhiskerCategoryData,private readonly launchers:ReadonlyMap<string,WhiskerLauncherData>){}
	getButton():CategoryButtonLike{
		this.button??=this.window.factory.createButton(this.data.icon,this.data.text);
		return this.button;
	}
	setButton(button:CategoryButtonLike):void{
		if(this.ownsButton)this.button?.destroy();
		this.ownsButton=false;
		this.button=button;
	}
	hasSeparators():boolean{return this.data.hasSeparators;}
	getModel():GtkTreeStore{
		if(!this.model){
			const model=this.window.factory.newStore(this.data.tree);
			const insert=(rows:readonly WhiskerRow[],parent?:TreeIter)=>{
				for(const row of rows){
					if(row.kind==='category')insert(row.children,model.append([row.icon,row.text,row.tooltip,null],parent));
					else if(row.kind==='launcher'){
						const launcher=this.launchers.get(row.id);
						if(launcher)model.append(launcherRow(launcher),parent);
					}else model.append(['','',null,null],parent);
				}
			};
			insert(this.data.rows);
			this.model=model;
		}
		return this.model;
	}
	destroy():void{
		this.model=null;
		if(this.ownsButton)this.button?.destroy();
	}
}

// the view half of ApplicationsPage: categories, buttons and the view
export class ApplicationsPageView extends Page {
	private categories:CategoryView[]=[];
	private readonly items=new Map<string,WhiskerLauncherData>();
	private readonly order=new Map<string,number>();
	private loaded=false;
	private loading=false;
	constructor(window:PageWindow){
		super(window,'applications-other','All Applications');
		this.getButton().onToggled(()=>this.showCategory(this.getButton(),0));
	}
	// create_launcher_model: missing launchers are removed from the list
	createLauncherModel(desktopIds:StringList):GtkTreeStore{
		const store=this.getWindow().factory.newStore(false);
		for(let i=0;i<desktopIds.size();++i){
			const desktopId=desktopIds.at(i);
			if(!desktopId)continue;
			const launcher=this.find(desktopId);
			if(launcher)store.append(launcherRow(launcher));
			else{desktopIds.erase(i);--i;}
		}
		return store;
	}
	find(desktopId:string):WhiskerLauncherData|undefined{return this.items.get(desktopId);}
	findAll():WhiskerLauncherData[]{return [...this.items.values()];}
	// the find_all () position, which is the Element::less_than order
	sortIndex(launcher:WhiskerLauncherData):number{return this.order.get(launcher.id)??0;}
	setAutostart(id:string,value:boolean):void{
		const launcher=this.items.get(id);
		if(launcher)launcher.autostart=value;
	}
	invalidate():void{this.loaded=false;}
	// load: true when loaded; otherwise asks the worker and returns false
	load():boolean{
		if(this.loaded)return true;
		if(!this.loading){this.loading=true;this.getWindow().send('load');}
		return false;
	}
	reloadCategoryIconSize(size:number,showName:boolean):void{
		for(const category of this.categories)category.getButton().reloadIconSize(size,showName);
	}
	private showCategory(button:CategoryButtonLike,index:number):void{
		// only apply filter for active button and valid category
		if(!button.getActive()||!this.categories.length)return;
		const category=this.categories[index];
		this.getView().unsetModel();
		this.getView().setFixedHeightMode(!category.hasSeparators());
		this.getView().setModel(category.getModel());
	}
	clear():void{
		// free categories
		for(const category of this.categories)category.destroy();
		this.categories=[];
		// free menu items
		this.getWindow().unsetItems();
		this.getView().unsetModel();
		this.items.clear();
		this.order.clear();
	}
	// load_contents with the worker's menu
	loadContents(menu:WhiskerMenuData):void{
		const window=this.getWindow();
		this.loading=false;
		this.clear();
		window.favorites.replace(menu.favorites,false);
		window.recent.replace(menu.recent,false);
		if(!menu.categories.length){
			window.setLoaded();
			this.loaded=false;
			return;
		}
		menu.launchers.forEach((launcher,i)=>{this.items.set(launcher.id,launcher);this.order.set(launcher.id,i);});
		this.categories=menu.categories.map(data=>new CategoryView(window,data,this.items));
		this.categories[0].setButton(this.getButton());
		// set all applications category
		this.getView().setFixedHeightMode(true);
		this.getView().setModel(this.categories[0].getModel());
		// add buttons for categories
		const buttons:CategoryButtonLike[]=[];
		for(let i=1;i<this.categories.length;++i){
			const button=this.categories[i].getButton();
			button.onToggled(()=>this.showCategory(button,i));
			buttons.push(button);
		}
		// add category buttons to window
		window.setCategories(buttons);
		// update menu items of other panels
		window.setItems();
		window.setLoaded();
		this.loaded=menu.valid;
	}
	override destroy():void{this.clear();super.destroy();}
}

// Window::reset_default_button: the default button and the order of the
// first three category buttons
export function defaultButtonOrder(defaultCategory:number):['favorites'|'recent'|'applications','favorites'|'recent'|'applications','favorites'|'recent'|'applications']{
	switch(defaultCategory){
		case DefaultCategory.CategoryRecent:return ['recent','favorites','applications'];
		case DefaultCategory.CategoryAll:return ['applications','favorites','recent'];
		default:return ['favorites','recent','applications'];
	}
}
