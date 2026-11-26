// Thunar 4.21.7 c5787ce8, thunar-window.c notebook page insertion,
// switch_page, page_removed, update_title, get_directories and tab actions.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The worker owns independent live views, not copies of their file rows.
// A GtkNotebook reflects this ordering; the shared session factory owns
// file/folder/preferences/metadata leases and the inherited history.
import type { StandardViewState, ThunarStandardView } from './thunar-standard-view';

export type TabBehavior='follow-preference'|'switch'|'stay';
export type TabView=Pick<ThunarStandardView,'snapshot'|'dispose'|'getCurrentDirectory'>;
export interface TabPage<V extends TabView> {id:number;view:V}
export interface TabTitle {label:string;tooltip:string;ellipsize:'start'|'end';loading:boolean}
export function tabTitle(state:StandardViewState,showFullPath:boolean):TabTitle{
	return {label:showFullPath?state.fullParsedPath:state.displayName,tooltip:state.fullParsedPath,
		ellipsize:showFullPath?'start':'end',loading:state.loading};
}

export class ThunarWindowTabs<V extends TabView>{
	private pages:TabPage<V>[]=[];
	private selected:TabPage<V>|undefined;
	private nextId=1;
	private disposed=false;
	private readonly onSwitch:(view:V|null)=>void;
	constructor(onSwitch:(view:V|null)=>void){this.onSwitch=onSwitch}
	getPages():readonly TabPage<V>[] {return [...this.pages]}
	getCurrentPage():number{return this.selected?this.pages.indexOf(this.selected):-1}
	getActiveView():V|null{return this.selected?.view??null}
	showTabs(alwaysShowTabs:boolean):boolean{return this.pages.length>1||alwaysShowTabs}
	private select(page:TabPage<V>|undefined):void{
		if(this.selected===page)return;
		this.selected=page;this.onSwitch(page?.view??null);
	}
	setCurrentPage(index:number):void{
		if(!Number.isInteger(index)||this.disposed)return;
		const page=this.pages[index<0?this.pages.length-1:index];
		if(page)this.select(page);
	}
	next():void{if(this.pages.length)this.setCurrentPage((this.getCurrentPage()+1)%this.pages.length)}
	previous():void{if(this.pages.length)this.setCurrentPage((this.getCurrentPage()-1)%this.pages.length)}
	// Called only after the new view's current-directory and inherited
	// history have been established by the real session factory.
	insertAfterCurrent(view:V,behavior:TabBehavior,switchPreference:boolean):TabPage<V>{
		if(this.disposed)throw Error('Window tabs disposed');
		if(this.pages.some(page=>page.view===view))throw Error('View already belongs to notebook');
		const page={id:this.nextId++,view};
		this.pages.splice(this.getCurrentPage()+1,0,page);
		if(!this.selected||behavior==='switch'||behavior==='follow-preference'&&switchPreference)this.select(page);
		return page;
	}
	reorder(id:number,position:number):boolean{
		if(this.disposed||!Number.isInteger(position))return false;
		const index=this.pages.findIndex(page=>page.id===id);
		if(index<0)return false;
		const dest=position<0?this.pages.length-1:Math.min(position,this.pages.length-1);
		if(index===dest)return false;
		const [page]=this.pages.splice(index,1);this.pages.splice(dest,0,page);
		return true;
	}
	// GTK removes the selected page in favor of its next neighbor, or
	// previous neighbor when it is last. Removing another page preserves
	// the active view object, even if its numeric page index changes.
	remove(id:number):boolean{
		if(this.disposed)return false;
		const index=this.pages.findIndex(page=>page.id===id);
		if(index<0)return false;
		const [page]=this.pages.splice(index,1);
		if(this.selected===page)this.select(this.pages[index]??this.pages[index-1]);
		page.view.dispose();return true;
	}
	getDirectories():{uris:string[];activePage:number}{
		const uris:string[]=[];
		for(const page of this.pages){const directory=page.view.getCurrentDirectory();if(directory)uris.push(directory.uri)}
		return {uris,activePage:this.getCurrentPage()};
	}
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;const pages=this.pages;this.pages=[];this.selected=undefined;
		for(const page of pages)page.view.dispose();
	}
}
