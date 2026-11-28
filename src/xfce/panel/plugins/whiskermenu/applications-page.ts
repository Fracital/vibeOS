// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/applications-page.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The worker half of ApplicationsPage: the garcon menus, their categories
// and launchers, and the load status. The GTask thread is the worker's
// async load; load_contents hands the result to the view, which owns the
// category buttons and the views (page.ts, ApplicationsPageView).
import type {MenuNode,MenuTree,PlatformServices} from '../../../../vgtk/platform/index.ts';
import {Category} from './category.ts';
import {Element} from './element.ts';
import {Launcher,type LauncherSettings} from './launcher.ts';
import {ViewMode} from './settings.ts';
import {findProgramInPath,resourceLookup} from './whisker-util.ts';

export enum LoadStatus { Invalid, Loading, ReloadRequired, Done }
// SETTINGS_MENUFILE of the wasm build (build-xfce-panel-wasm.sh)
export const SETTINGS_MENUFILE='/etc/xdg/menus/xfce-settings-manager.menu';

export interface ApplicationsSettings extends LauncherSettings {
	readonly customMenuFile:string;
	readonly sortCategories:boolean;
}
export interface ApplicationsHost {
	readonly services:Pick<PlatformServices,'garcon'|'fs'|'env'>;
	readonly rtl:boolean;
	settings():ApplicationsSettings;
	// load_contents: the menu is ready (or missing) for the view
	contents(loaded:boolean):void;
}

export class ApplicationsModel {
	private categories:Category[]=[];
	private readonly items=new Map<string,Launcher>();
	private garconMenu:MenuTree|null=null;
	private status=LoadStatus.Invalid;
	private task:Promise<void>|null=null;
	constructor(private readonly host:ApplicationsHost){}
	getStatus():LoadStatus{return this.status;}
	getCategories():readonly Category[]{return this.categories;}
	find(desktopId:string):Launcher|undefined{return this.items.get(desktopId);}
	findAll():Launcher[]{return [...this.items.values()].sort(Element.compare);}
	invalidate():void{
		if(this.status===LoadStatus.Done)this.status=LoadStatus.Invalid;
		else if(this.status===LoadStatus.Loading)this.status=LoadStatus.ReloadRequired;
	}
	// true when already loaded; otherwise starts loading and returns false
	load():boolean{
		// check if already loaded
		if(this.status===LoadStatus.Done)return true;
		// check if currently loading
		else if(this.status!==LoadStatus.Invalid)return false;
		this.status=LoadStatus.Loading;
		// load menu
		this.clear();
		// load contents in thread if possible
		this.task=this.loadGarconMenu().catch(error=>{
			console.error('Whisker Menu: loading the applications menu failed:',error);
			this.garconMenu=null;
		}).then(()=>{this.task=null;this.loadContents();});
		return false;
	}
	// resolves once a running load has delivered its contents
	whenLoaded():Promise<void>{return this.task??Promise.resolve();}
	clear():void{
		// free categories and menu items; the view unsets its models
		this.categories=[];
		this.items.clear();
		this.garconMenu=null;
	}
	private async loadGarconMenu():Promise<void>{
		const {garcon,fs,env}=this.host.services;
		const settings=this.host.settings();
		// create and load menu; a menu that fails to load is no menu
		try{this.garconMenu=await garcon.load(settings.customMenuFile||undefined);}
		catch{this.garconMenu=null;}
		if(!this.garconMenu)return;
		const visible=await this.visibleItems(this.garconMenu);
		this.loadMenu(this.garconMenu,null,settings.viewMode===ViewMode.ViewAsTree,visible);
		// create and load settings menu
		const path=await resourceLookup(fs,env,'config','menus/xfce-settings-manager.menu');
		let settingsMenu:MenuTree|null=null;
		try{settingsMenu=await garcon.load(path??SETTINGS_MENUFILE);}catch{settingsMenu=null;}
		if(settingsMenu){
			const category=new Category(null);
			this.loadMenu(settingsMenu,category,false,await this.visibleItems(settingsMenu));
		}
		// sort items and categories
		if(settings.viewMode!==ViewMode.ViewAsTree)for(const category of this.categories)category.sort();
		if(settings.sortCategories)this.categories.sort(Element.compare);
		// create all items category
		const category=new Category(null);
		category.appendItems(this.findAll());
		this.categories.unshift(category);
	}
	// garcon_menu_element_get_visible: the platform garcon already drops
	// NoDisplay, Hidden and OnlyShowIn/NotShowIn; TryExec needs PATH
	private async visibleItems(menu:MenuTree):Promise<Set<string>>{
		const entries:MenuNode[]=[];
		const walk=(nodes:readonly MenuNode[])=>{for(const node of nodes){if(node.kind==='item')entries.push(node);else if(node.kind==='menu')walk(node.children);}};
		walk(menu.children);
		const visible=new Set<string>();
		const {fs,env}=this.host.services;
		await Promise.all(entries.map(async node=>{
			if(node.kind!=='item')return;
			const tryExec=node.entry.tryExec;
			if(!tryExec||await findProgramInPath(fs,env,tryExec))visible.add(node.entry.path);
		}));
		return visible;
	}
	private loadContents():void{
		if(!this.garconMenu){
			this.host.contents(false);
			this.status=LoadStatus.Invalid;
			return;
		}
		const done=this.status===LoadStatus.Loading;
		this.status=done?LoadStatus.Done:LoadStatus.Invalid;
		this.host.contents(true);
	}
	private loadMenu(menu:MenuTree,parentCategory:Category|null,loadHierarchy:boolean,visible:ReadonlySet<string>):boolean{
		let hasChildren=false;
		const settings=this.host.settings();
		for(const node of menu.children){
			// add menu item
			if(node.kind==='item'){
				// skip hidden items
				if(!visible.has(node.entry.path))continue;
				// create launcher
				const desktopId=node.entry.id;
				let launcher=this.items.get(desktopId);
				if(!launcher){launcher=new Launcher(node.entry,settings,this.host.rtl);this.items.set(desktopId,launcher);}
				// add launcher to current category
				parentCategory?.appendItem(launcher);
				hasChildren=true;
			}
			// add separator
			else if(node.kind==='separator'&&loadHierarchy&&parentCategory)parentCategory.appendSeparator();
			// add submenu; the platform garcon gives a hidden directory no children
			else if(node.kind==='menu'){
				// create category
				const category=!loadHierarchy&&parentCategory?parentCategory:new Category(node);
				// populate category
				if(this.loadMenu(node,category,loadHierarchy,visible)){
					if(!parentCategory)this.categories.push(category);
					else if(category!==parentCategory)parentCategory.appendCategory(category);
					hasChildren=true;
				}
			}
		}
		return hasChildren;
	}
}
