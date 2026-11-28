// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/category.h and category.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The worker half: a category's elements and the rows of its model. The
// CategoryButton half (get_button, set_button) is in page.ts and
// category-button.view.ts.
import type {MenuTree} from '../../../../vgtk/platform/types.ts';
import {markupEscape} from '../launcher/launcher-exec.ts';
import {Element,type ElementIcon} from './element.ts';
import {Launcher} from './launcher.ts';

// one GtkTreeStore or GtkListStore row of LauncherView::Columns: a launcher
// row refers to its desktop id, an empty row is a separator
export type CategoryRow =
	| {kind:'launcher';id:string}
	| {kind:'category';icon:ElementIcon|undefined;text:string;tooltip:string|null;children:CategoryRow[]}
	| {kind:'separator'};
export interface CategoryModel {tree:boolean;rows:CategoryRow[]}

export class Category extends Element {
	private items:(Element|null)[]=[];
	private model:CategoryModel|null=null;
	private hasSeparatorsFlag=false;
	private hasSubcategories=false;
	constructor(menu:Pick<MenuTree,'name'|'icon'>&{comment?:string}|null){
		super();
		let icon:string|undefined,text:string|undefined,tooltip:string|undefined;
		if(menu){icon=menu.icon;text=menu.name;tooltip=menu.comment;}
		else text='All Applications';
		this.setIcon(icon?icon:'applications-other');
		this.setText(text??'');
		this.setTooltip(tooltip??'');
	}
	getModel():CategoryModel{
		if(!this.model){
			const rows:CategoryRow[]=[];
			if(this.hasSubcategories)this.insertTreeItems(rows);
			else this.insertListItems(rows);
			this.model={tree:this.hasSubcategories,rows};
		}
		return this.model;
	}
	hasSeparators():boolean{return this.hasSeparatorsFlag;}
	appendCategory(category:Category):void{this.unsetModel();this.hasSubcategories=true;this.items.push(category);}
	appendItem(launcher:Launcher):void{this.unsetModel();this.items.push(launcher);}
	appendItems(launchers:readonly Launcher[]):void{this.unsetModel();this.items.push(...launchers);}
	appendSeparator():void{
		if(this.items.length&&this.items[this.items.length-1]){
			this.unsetModel();
			this.items.push(null);
			this.hasSeparatorsFlag=true;
		}
	}
	// std::sort with Element::less_than; a separator (nullptr) never reaches
	// it, since only flat categories are sorted
	sort():void{
		this.unsetModel();
		this.items.sort((a,b)=>a&&b?Element.compare(a,b):0);
	}
	getItems():readonly (Element|null)[]{return this.items;}
	private insertTreeItems(rows:CategoryRow[]):void{
		if(this.items.length&&!this.items[this.items.length-1])this.items.pop();
		for(const element of this.items){
			if(element instanceof Category){
				const children:CategoryRow[]=[];
				rows.push({kind:'category',icon:element.getIcon(),text:markupEscape(element.getText()??''),tooltip:element.getTooltip(),children});
				element.insertTreeItems(children);
			}else if(element instanceof Launcher)rows.push({kind:'launcher',id:element.getDesktopId()});
			else rows.push({kind:'separator'});
		}
	}
	private insertListItems(rows:CategoryRow[]):void{
		if(this.items.length&&!this.items[this.items.length-1])this.items.pop();
		for(const element of this.items){
			if(element instanceof Launcher)rows.push({kind:'launcher',id:element.getDesktopId()});
			else rows.push({kind:'separator'});
		}
	}
	private unsetModel():void{this.model=null;}
}
