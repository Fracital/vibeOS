// Mousepad 0.7.0 e9b6bebf: the org.xfce.mousepad.state.search keys
// (gschema lines 514-615) as the search widgets of a window see them.
// SPDX-License-Identifier: GPL-2.0-or-later
// GSettings lives in the Mousepad process (the worker); the search bar,
// the replace dialog and the document search contexts live with the text
// buffers in the view. The worker sends every key with 'search-settings'
// and applies the view's writes ('search-setting') and history insertions
// ('search-history'), as MOUSEPAD_SETTING_BIND and mousepad_history_search_*
// do in the one C process.
import {GObject} from '../../vgtk/object';
import {mousepadHistorySearchInit,mousepadHistorySearchInsertText,mousepadHistorySearchResize,type SearchHistory} from './mousepad-history-search';

export const SEARCH_SETTING={
	DIRECTION:'state.search.direction',
	WRAP_AROUND:'state.search.wrap-around',
	MATCH_CASE:'state.search.match-case',
	ENABLE_REGEX:'state.search.enable-regex',
	MATCH_WHOLE_WORD:'state.search.match-whole-word',
	REPLACE_ALL:'state.search.replace-all',
	REPLACE_ALL_LOCATION:'state.search.replace-all-location',
	HIGHLIGHT_ALL:'state.search.highlight-all',
	INCREMENTAL:'state.search.incremental',
	HISTORY_SIZE:'state.search.history-size',
	SEARCH_HISTORY:'state.search.search-history',
	REPLACE_HISTORY:'state.search.replace-history',
} as const;
export type SearchSettingKey=typeof SEARCH_SETTING[keyof typeof SEARCH_SETTING];
const TYPES:Record<SearchSettingKey,'b'|'u'|'as'>={
	'state.search.direction':'u','state.search.wrap-around':'b','state.search.match-case':'b',
	'state.search.enable-regex':'b','state.search.match-whole-word':'b','state.search.replace-all':'b',
	'state.search.replace-all-location':'u','state.search.highlight-all':'b','state.search.incremental':'b',
	'state.search.history-size':'u','state.search.search-history':'as','state.search.replace-history':'as',
};
// gschema defaults, used until the first 'search-settings' message
const DEFAULTS:Record<SearchSettingKey,boolean|number|string[]>={
	'state.search.direction':1,'state.search.wrap-around':true,'state.search.match-case':false,
	'state.search.enable-regex':false,'state.search.match-whole-word':false,'state.search.replace-all':false,
	'state.search.replace-all-location':1,'state.search.highlight-all':false,'state.search.incremental':false,
	'state.search.history-size':20,'state.search.search-history':[],'state.search.replace-history':[],
};
export type SearchSettingsSnapshot=Partial<Record<SearchSettingKey,boolean|number|string[]>>;
// the 'search-history' payload
export interface SearchHistoryInsert {kind:'search'|'replace';text:string}

// G_SETTINGS_BIND flags
export const SEARCH_BIND_GET=1;
export const SEARCH_BIND_SET=2;
export const SEARCH_BIND_DEFAULT=SEARCH_BIND_GET|SEARCH_BIND_SET;

// View side: the keys of one window, with GSettings "changed::key" signals
export class MousepadSearchSettings extends GObject{
	// mousepad-history.c search_history and replace_history
	private searchHistory:SearchHistory=null;
	private replaceHistory:SearchHistory=null;
	constructor(private readonly write:(key:SearchSettingKey,value:boolean|number)=>void,private readonly insertHistory:(insert:SearchHistoryInsert)=>void){
		super({...DEFAULTS});
		this.syncHistory();
	}
	private syncHistory():void{
		const size=this.getUint(SEARCH_SETTING.HISTORY_SIZE);
		this.searchHistory=size>0?mousepadHistorySearchInit(this.getStrv(SEARCH_SETTING.SEARCH_HISTORY)):null;
		this.replaceHistory=size>0?mousepadHistorySearchInit(this.getStrv(SEARCH_SETTING.REPLACE_HISTORY)):null;
	}
	// a 'search-settings' message from the process
	update(snapshot:SearchSettingsSnapshot):void{
		const changed:SearchSettingKey[]=[];
		for(const [key,value] of Object.entries(snapshot) as [SearchSettingKey,boolean|number|string[]][]){
			if(!(key in TYPES))continue;
			const old=this.getProperty(key);
			if(Array.isArray(value)?JSON.stringify(old)===JSON.stringify(value):old===value)continue;
			super.setProperty(key,Array.isArray(value)?value.slice():value);
			changed.push(key);
		}
		if(changed.some(key=>key===SEARCH_SETTING.HISTORY_SIZE||key===SEARCH_SETTING.SEARCH_HISTORY||key===SEARCH_SETTING.REPLACE_HISTORY))this.syncHistory();
		for(const key of changed)this.emit('changed::'+key,key);
	}
	getBoolean(key:SearchSettingKey):boolean{return this.getProperty<boolean>(key)===true;}
	getUint(key:SearchSettingKey):number{return Number(this.getProperty(key))>>>0;}
	getStrv(key:SearchSettingKey):string[]{return (this.getProperty<string[]>(key)??[]).slice();}
	// g_settings_set_boolean/uint: applied here at once and in the process
	set(key:SearchSettingKey,value:boolean|number):void{
		const typed=TYPES[key]==='b'?!!value:Math.max(0,Math.trunc(Number(value)));
		if(this.getProperty(key)===typed)return;
		super.setProperty(key,typed);
		this.write(key,typed);
		this.emit('changed::'+key,key);
	}
	// g_settings_bind on a GObject property; returns g_settings_unbind
	bind(key:SearchSettingKey,object:GObject,property:string,flags=SEARCH_BIND_DEFAULT):()=>void{
		const get=()=>{const value=TYPES[key]==='b'?this.getBoolean(key):this.getUint(key);if(object.getProperty(property)!==value)object.setProperty(property,value);};
		get();
		const changed=flags&SEARCH_BIND_GET?this.connect('changed::'+key,get):0;
		const notify=flags&SEARCH_BIND_SET?object.connect('notify::'+property,()=>this.set(key,object.getProperty<boolean|number>(property))):0;
		return ()=>{if(changed)this.disconnect(changed);if(notify)object.disconnect(notify);};
	}
	// mousepad_setting_connect: returns a disconnect function
	watch(key:SearchSettingKey,callback:()=>void):()=>void{
		const id=this.connect('changed::'+key,()=>callback());
		return ()=>this.disconnect(id);
	}
	getSearchHistory(kind:'search'|'replace'):readonly string[]|null{return kind==='search'?this.searchHistory:this.replaceHistory;}
	// mousepad_history_search_insert_search_text and _replace_text
	insertHistoryText(kind:'search'|'replace',text:string):number{
		const history=kind==='search'?this.searchHistory:this.replaceHistory;
		const {index,stored}=mousepadHistorySearchInsertText(text,history,this.getUint(SEARCH_SETTING.HISTORY_SIZE));
		if(stored){
			super.setProperty(kind==='search'?SEARCH_SETTING.SEARCH_HISTORY:SEARCH_SETTING.REPLACE_HISTORY,stored);
			this.insertHistory({kind,text});
		}
		return index;
	}
}

// Process side, given the mousepad-settings accessors
export interface SearchSettingsAccess {
	getBoolean(key:string):boolean;
	getUint(key:string):number;
	getStrv(key:string):string[]|null;
	setBoolean(key:string,value:boolean):boolean;
	setUint(key:string,value:number):boolean;
	setStrv(key:string,value:readonly string[]|null):boolean;
	reset(key:string):void;
	connect(key:string,callback:()=>void):()=>void;
}
export class MousepadSearchSettingsHost{
	private searchHistory:SearchHistory=null;
	private replaceHistory:SearchHistory=null;
	private readonly disconnects:(()=>void)[]=[];
	constructor(private readonly access:SearchSettingsAccess,changed:()=>void){
		// mousepad_history_search_init
		this.sizeChanged();
		this.disconnects.push(access.connect(SEARCH_SETTING.HISTORY_SIZE,()=>this.sizeChanged()));
		for(const key of Object.values(SEARCH_SETTING))this.disconnects.push(access.connect(key,changed));
	}
	// mousepad_history_search_size_changed
	private sizeChanged():void{
		const size=this.access.getUint(SEARCH_SETTING.HISTORY_SIZE);
		if(size>0&&this.searchHistory===null){
			this.searchHistory=mousepadHistorySearchInit(this.access.getStrv(SEARCH_SETTING.SEARCH_HISTORY)??[]);
			this.replaceHistory=mousepadHistorySearchInit(this.access.getStrv(SEARCH_SETTING.REPLACE_HISTORY)??[]);
		}else if(size>0){
			const search=mousepadHistorySearchResize(this.searchHistory!,size);
			if(search)this.access.setStrv(SEARCH_SETTING.SEARCH_HISTORY,search);
			const replace=mousepadHistorySearchResize(this.replaceHistory!,size);
			if(replace)this.access.setStrv(SEARCH_SETTING.REPLACE_HISTORY,replace);
		}else{
			this.access.reset(SEARCH_SETTING.SEARCH_HISTORY);
			this.access.reset(SEARCH_SETTING.REPLACE_HISTORY);
			this.searchHistory=null;this.replaceHistory=null;
		}
	}
	snapshot():SearchSettingsSnapshot{
		const out:SearchSettingsSnapshot={};
		for(const key of Object.values(SEARCH_SETTING)){
			const type=TYPES[key];
			out[key]=type==='b'?this.access.getBoolean(key):type==='u'?this.access.getUint(key):this.access.getStrv(key)??[];
		}
		return out;
	}
	// a 'search-setting' message: only boolean and uint keys are written by the widgets
	set(key:unknown,value:unknown):void{
		if(typeof key!=='string'||!(key in TYPES))return;
		const type=TYPES[key as SearchSettingKey];
		if(type==='b'&&typeof value==='boolean')this.access.setBoolean(key,value);
		else if(type==='u'&&typeof value==='number'&&Number.isInteger(value)&&value>=0)this.access.setUint(key,value);
	}
	// a 'search-history' message
	insert(payload:unknown):void{
		const p=payload as Partial<SearchHistoryInsert>|undefined;
		if(!p||typeof p.text!=='string'||(p.kind!=='search'&&p.kind!=='replace'))return;
		const history=p.kind==='search'?this.searchHistory:this.replaceHistory;
		const {stored}=mousepadHistorySearchInsertText(p.text,history,this.access.getUint(SEARCH_SETTING.HISTORY_SIZE));
		if(stored)this.access.setStrv(p.kind==='search'?SEARCH_SETTING.SEARCH_HISTORY:SEARCH_SETTING.REPLACE_HISTORY,stored);
	}
	dispose():void{for(const disconnect of this.disconnects.splice(0))disconnect();}
}
