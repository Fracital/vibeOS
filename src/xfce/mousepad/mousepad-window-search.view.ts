// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-window.c: the find and
// replace part (mousepad_window_search, mousepad_window_search_completed,
// the search.* actions, mousepad_window_hide_search_bar, the
// "search-widget-visible" property and the Escape key of
// mousepad_window_key_press_event) and mousepad_util_get_selection.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {GtkBox} from '../../vgtk/widgets/box';
import type {GtkTextView} from '../../vgtk/widgets/textView';
import type {ViewContext} from '../../vgtk/shell';
import type {CloneValue} from '../../vgtk/shell';
import type {GtkSourceBuffer} from './gtksourceview/gtksourcebuffer';
import {gRegexEscapeString} from './gtksourceview/gregex';
import {MousepadDocumentSearch,MousepadSearchResults,MOUSEPAD_SEARCH_FLAGS as F} from './mousepad-search';
import {MousepadSearchSettings,SEARCH_SETTING,type SearchSettingsSnapshot} from './mousepad-search-settings';
import {MousepadSearchBar} from './mousepad-search-bar.view';
import {MousepadReplaceDialog} from './mousepad-replace-dialog.view';

export interface SearchPage {buffer:GtkSourceBuffer;view:GtkTextView}
export interface WindowSearchHost {
	ctx:ViewContext;
	// the window's vertical box; the search bar goes after the notebook
	box:GtkBox;
	windowElement:HTMLElement;
	// notebook order
	pages():SearchPage[];
	active():SearchPage|undefined;
}
// mousepad-window.c PADDING
const PADDING=2;
const IN_ALL_DOCUMENTS=2;

export class MousepadWindowSearch{
	readonly settings:MousepadSearchSettings;
	private readonly documents=new Map<GtkSourceBuffer,MousepadDocumentSearch>();
	private searchBar:MousepadSearchBar|null=null;
	private replaceDialog:MousepadReplaceDialog|null=null;
	private unmountDialog:(()=>void)|undefined;
	// connected to the notebook "switch-page" signal
	private barSwitchPage=false;
	private dialogSwitchPage=false;
	private lastActive:SearchPage|undefined;
	private searchWidgetVisible=false;
	private readonly results=new MousepadSearchResults();
	private readonly keyHandler:(event:KeyboardEvent)=>void;
	constructor(private readonly host:WindowSearchHost){
		this.settings=new MousepadSearchSettings(
			(key,value)=>host.ctx.send('search-setting',{key,value}),
			insert=>host.ctx.send('search-history',insert as unknown as CloneValue),
		);
		// mousepad_window_key_press_event: Escape hides a visible search bar
		// before any widget sees the key
		this.keyHandler=event=>{
			if(event.key!=='Escape'||!this.searchBar?.getProperty('visible'))return;
			if((event.target as Element|null)?.closest?.('.g-menu'))return;
			event.preventDefault();event.stopPropagation();
			this.hideSearchBar();
		};
		host.windowElement.addEventListener('keydown',this.keyHandler,true);
	}
	// a 'search-settings' message
	receiveSettings(snapshot:SearchSettingsSnapshot):void{this.settings.update(snapshot);}
	// mousepad_document_init and _hierarchy_changed for a new page
	attach(page:SearchPage):void{
		const search=new MousepadDocumentSearch(page.buffer,this.settings,this.searchWidgetVisible);
		search.connect('search-completed',(_s,cur:number,n:number,string:string|null,flags:number)=>this.searchCompleted(page,cur,n,string,flags));
		this.documents.set(page.buffer,search);
	}
	detach(page:SearchPage):void{
		this.documents.get(page.buffer)?.dispose();
		this.documents.delete(page.buffer);
		if(this.lastActive===page)this.lastActive=undefined;
	}
	private setSearchWidgetVisible(visible:boolean):void{
		if(this.searchWidgetVisible===visible)return;
		this.searchWidgetVisible=visible;
		for(const search of this.documents.values())search.searchWidgetVisible(visible);
	}
	// "switch-page": call after the active page may have changed
	pageChanged():void{
		const active=this.host.active();
		if(!active||active===this.lastActive)return;
		this.lastActive=active;
		if(this.barSwitchPage)this.searchBarSwitchPage();
		if(this.dialogSwitchPage)this.replaceDialog?.pageSwitched(active.buffer);
	}
	// mousepad_window_search
	private search(flags:number,string:string|null,replacement:string|null):void{
		if(flags&F.AREA_ALL_DOCUMENTS){
			for(const page of this.host.pages())this.documents.get(page.buffer)?.search(string,replacement,flags);
		}else{
			const active=this.host.active();
			if(active)this.documents.get(active.buffer)?.search(string,replacement,flags);
		}
	}
	// the window "search-completed" signal
	private emitSearchCompleted(cur:number,n:number,string:string|null,flags:number):void{
		this.searchBar?.searchCompleted(cur,n,string,flags);
		this.replaceDialog?.searchCompleted(cur,n,string,flags);
	}
	// mousepad_window_search_completed
	private searchCompleted(page:SearchPage,cur:number,n:number,string:string|null,flags:number):void{
		const active=this.host.active();
		if(page===active)this.emitSearchCompleted(cur,n,string,flags&~F.AREA_ALL_DOCUMENTS);
		// multi-document mode: collect the results of every document
		if(this.replaceDialog&&this.settings.getBoolean(SEARCH_SETTING.REPLACE_ALL)&&this.settings.getUint(SEARCH_SETTING.REPLACE_ALL_LOCATION)===IN_ALL_DOCUMENTS){
			const total=this.results.collect(page,n,string,flags,this.host.pages());
			if(total!==null)this.emitSearchCompleted(0,total,string,flags|F.AREA_ALL_DOCUMENTS);
		}
		// make sure the selection is visible whenever idle
		if(!(flags&F.ACTION_NONE)&&n>0)setTimeout(()=>{
			const now=this.host.active();
			if(now)now.view.scrollToIter(now.buffer.getIterAtMark(now.buffer.getInsert()));
		},0);
	}
	// mousepad_util_get_selection
	private selection():string|null{
		const buffer=this.host.active()?.buffer;
		const bounds=buffer?.getSelectionBounds();
		if(!buffer||!bounds)return null;
		const text=buffer.getText(bounds[0],bounds[1],false);
		return this.settings.getBoolean(SEARCH_SETTING.ENABLE_REGEX)?gRegexEscapeString(text):text;
	}
	private dialogVisible():boolean{return !!this.replaceDialog?.getProperty('visible');}
	private barVisible():boolean{return !!this.searchBar?.getProperty('visible');}
	// mousepad_window_search_bar_switch_page
	private searchBarSwitchPage():void{
		const active=this.host.active();
		if(!active||!this.searchBar)return;
		this.searchBar.pageSwitched(active.buffer,!this.dialogVisible());
	}
	// mousepad_window_hide_search_bar
	private hideSearchBar():void{
		if(!this.searchBar)return;
		this.barSwitchPage=false;
		this.searchBar.hide();
		if(!this.dialogVisible())this.setSearchWidgetVisible(false);
		this.host.active()?.view.grabFocus();
	}
	// mousepad_window_action_find
	private find():void{
		if(!this.host.active())return;
		if(!this.searchBar){
			const bar=new MousepadSearchBar(this.settings);this.searchBar=bar;
			this.host.box.packStart(bar,false,false,PADDING);
			bar.connect('hide-bar',()=>this.hideSearchBar());
			bar.connect('search',(_b,flags:number,string:string,replace:string|null)=>this.search(flags,string,replace));
		}
		const selection=this.selection();
		if(selection!==null)this.searchBar.setText(selection);
		if(!this.barVisible()){
			this.barSwitchPage=true;
			this.lastActive=this.host.active();
			this.searchBarSwitchPage();
			this.searchBar.show();
			if(!this.dialogVisible())this.setSearchWidgetVisible(true);
		}
		this.searchBar.focusEntry();
	}
	// mousepad_window_replace_dialog_destroy
	private replaceDialogDestroy():void{
		this.dialogSwitchPage=false;
		this.replaceDialog=null;
		const unmount=this.unmountDialog;this.unmountDialog=undefined;unmount?.();
		if(!this.barVisible())this.setSearchWidgetVisible(false);
	}
	// mousepad_window_action_replace
	private replace():void{
		const active=this.host.active();
		if(!active)return;
		if(!this.replaceDialog){
			const dialog=new MousepadReplaceDialog(this.settings);this.replaceDialog=dialog;
			dialog.connect('destroy',()=>{if(this.replaceDialog===dialog)this.replaceDialogDestroy();});
			dialog.connect('search',(_d,flags:number,string:string,replace:string)=>this.search(flags,string,replace));
			this.unmountDialog=this.host.ctx.mountTransient?.(dialog);
			if(!this.unmountDialog)throw Error('Mousepad dialog requires transient host');
			dialog.present();
			dialog.searchEntry.grabFocus();
			this.dialogSwitchPage=true;
			this.lastActive=active;
			dialog.pageSwitched(active.buffer);
			if(!this.barVisible())this.setSearchWidgetVisible(true);
		}else this.replaceDialog.present();
		const selection=this.selection();
		if(selection!==null)this.replaceDialog.setText(selection);
	}
	// the search.* window actions and the app.state.search.* toggles
	action(name:string):boolean{
		switch(name){
			case 'find':this.find();return true;
			case 'find-next':if(this.host.active())this.searchBar?.findNext();return true;
			case 'find-previous':if(this.host.active())this.searchBar?.findPrevious();return true;
			case 'find-and-replace':this.replace();return true;
			case 'search-incremental':this.settings.set(SEARCH_SETTING.INCREMENTAL,!this.settings.getBoolean(SEARCH_SETTING.INCREMENTAL));return true;
			case 'search-highlight-all':this.settings.set(SEARCH_SETTING.HIGHLIGHT_ALL,!this.settings.getBoolean(SEARCH_SETTING.HIGHLIGHT_ALL));return true;
		}
		return false;
	}
	toggleState(name:string):boolean|undefined{
		if(name==='search-incremental')return this.settings.getBoolean(SEARCH_SETTING.INCREMENTAL);
		if(name==='search-highlight-all')return this.settings.getBoolean(SEARCH_SETTING.HIGHLIGHT_ALL);
		return undefined;
	}
	hasDialog():boolean{return this.replaceDialog!==null;}
	dispose():void{
		this.host.windowElement.removeEventListener('keydown',this.keyHandler,true);
		this.replaceDialog?.destroy();
		this.searchBar?.destroy();this.searchBar=null;
		for(const search of this.documents.values())search.dispose();
		this.documents.clear();
		this.settings.dispose();
	}
}
