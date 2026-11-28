// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-settings.c and the setting names
// of mousepad/mousepad-settings.h.
// SPDX-License-Identifier: GPL-2.0-or-later
import type {GObject} from '../../vgtk/object';
import {G_SETTINGS_BIND_DEFAULT,type GSettings,type GVariant,type Warn} from './gsettings-keyfile';
import {MousepadSettingsStore,type MousepadSettingsStoreOptions} from './mousepad-settings-store';

// MOUSEPAD_SETTING_<NAME> in C is MOUSEPAD_SETTING.<NAME> here
export const MOUSEPAD_SETTING={
	DEFAULT_ENCODING:'preferences.file.default-encoding',
	ADD_LAST_EOL:'preferences.file.add-last-end-of-line',
	MAKE_BACKUP:'preferences.file.make-backup',
	MONITOR_CHANGES:'preferences.file.monitor-changes',
	MONITOR_DISABLING_TIMER:'preferences.file.monitor-disabling-timer',
	AUTO_RELOAD:'preferences.file.auto-reload',
	SESSION_RESTORE:'preferences.file.session-restore',
	AUTOSAVE_TIMER:'preferences.file.autosave-timer',

	AUTO_INDENT:'preferences.view.auto-indent',
	FONT:'preferences.view.font-name',
	USE_DEFAULT_FONT:'preferences.view.use-default-monospace-font',
	SHOW_WHITESPACE:'preferences.view.show-whitespace',
	SHOW_WHITESPACE_LEADING:'preferences.view.show-whitespace.leading',
	SHOW_WHITESPACE_INSIDE:'preferences.view.show-whitespace.inside',
	SHOW_WHITESPACE_TRAILING:'preferences.view.show-whitespace.trailing',
	SHOW_LINE_ENDINGS:'preferences.view.show-line-endings',
	HIGHLIGHT_CURRENT_LINE:'preferences.view.highlight-current-line',
	INDENT_ON_TAB:'preferences.view.indent-on-tab',
	INDENT_WIDTH:'preferences.view.indent-width',
	INSERT_SPACES:'preferences.view.insert-spaces',
	RIGHT_MARGIN_POSITION:'preferences.view.right-margin-position',
	SHOW_LINE_MARKS:'preferences.view.show-line-marks',
	SHOW_LINE_NUMBERS:'preferences.view.show-line-numbers',
	SHOW_RIGHT_MARGIN:'preferences.view.show-right-margin',
	SMART_BACKSPACE:'preferences.view.smart-backspace',
	SMART_HOME_END:'preferences.view.smart-home-end',
	TAB_WIDTH:'preferences.view.tab-width',
	WORD_WRAP:'preferences.view.word-wrap',
	MATCH_BRACES:'preferences.view.match-braces',
	COLOR_SCHEME:'preferences.view.color-scheme',

	TOOLBAR_STYLE:'preferences.window.toolbar-style',
	TOOLBAR_ICON_SIZE:'preferences.window.toolbar-icon-size',
	ALWAYS_SHOW_TABS:'preferences.window.always-show-tabs',
	EXPAND_TABS:'preferences.window.expand-tabs',
	CYCLE_TABS:'preferences.window.cycle-tabs',
	OPENING_MODE:'preferences.window.opening-mode',
	DEFAULT_TAB_SIZES:'preferences.window.default-tab-sizes',
	PATH_IN_TITLE:'preferences.window.path-in-title',
	APP_NAME_IN_TITLE:'preferences.window.app-name-in-title',
	RECENT_MENU_ITEMS:'preferences.window.recent-menu-items',
	REMEMBER_SIZE:'preferences.window.remember-size',
	REMEMBER_POSITION:'preferences.window.remember-position',
	REMEMBER_STATE:'preferences.window.remember-state',
	MENUBAR_VISIBLE:'preferences.window.menubar-visible',
	TOOLBAR_VISIBLE:'preferences.window.toolbar-visible',
	STATUSBAR_VISIBLE:'preferences.window.statusbar-visible',
	MENUBAR_VISIBLE_FULLSCREEN:'preferences.window.menubar-visible-in-fullscreen',
	TOOLBAR_VISIBLE_FULLSCREEN:'preferences.window.toolbar-visible-in-fullscreen',
	STATUSBAR_VISIBLE_FULLSCREEN:'preferences.window.statusbar-visible-in-fullscreen',
	OLD_STYLE_MENU:'preferences.window.old-style-menu',
	CLIENT_SIDE_DECORATIONS:'preferences.window.client-side-decorations',

	ENABLED_PLUGINS:'state.application.enabled-plugins',
	SESSION:'state.application.session',

	SEARCH_DIRECTION:'state.search.direction',
	SEARCH_WRAP_AROUND:'state.search.wrap-around',
	SEARCH_MATCH_CASE:'state.search.match-case',
	SEARCH_ENABLE_REGEX:'state.search.enable-regex',
	SEARCH_MATCH_WHOLE_WORD:'state.search.match-whole-word',
	SEARCH_REPLACE_ALL:'state.search.replace-all',
	SEARCH_REPLACE_ALL_LOCATION:'state.search.replace-all-location',
	SEARCH_HIGHLIGHT_ALL:'state.search.highlight-all',
	SEARCH_INCREMENTAL:'state.search.incremental',
	SEARCH_HISTORY_SIZE:'state.search.history-size',
	SEARCH_SEARCH_HISTORY:'state.search.search-history',
	SEARCH_REPLACE_HISTORY:'state.search.replace-history',

	WINDOW_HEIGHT:'state.window.height',
	WINDOW_WIDTH:'state.window.width',
	WINDOW_TOP:'state.window.top',
	WINDOW_LEFT:'state.window.left',
	WINDOW_MAXIMIZED:'state.window.maximized',
	WINDOW_FULLSCREEN:'state.window.fullscreen',
} as const;
export type MousepadSettingName=typeof MOUSEPAD_SETTING[keyof typeof MOUSEPAD_SETTING];

// GConnectFlags
export const G_CONNECT_AFTER=1;
export const G_CONNECT_SWAPPED=2;
// called as (settings, key, userData), or (userData, key, settings) with G_CONNECT_SWAPPED
export type MousepadSettingCallback=(a:any,key:string,b:any)=>void;
interface Handler {settings:GSettings;id:number;callback:MousepadSettingCallback;userData:unknown}

let settingsStore:MousepadSettingsStore|null=null;
let handlers:Handler[]=[];
let warn:Warn=console.warn;
// g_warn_if_reached on a setting name that is not in the store
const unknown=(setting:string):void=>warn('mousepad-settings: unknown setting '+setting);
const lookup=(setting:string)=>{
	const key=settingsStore?.lookup(setting)??null;
	if(!key)unknown(setting);
	return key;
};

export async function mousepadSettingsInit(options:MousepadSettingsStoreOptions):Promise<void>{
	if(options.warn)warn=options.warn;
	if(settingsStore==null)settingsStore=await MousepadSettingsStore.create(options);
}
// g_settings_sync (): waits for the queued writes of the settings file
export async function mousepadSettingsSync():Promise<void>{
	await settingsStore?.backend.sync();
}
export async function mousepadSettingsFinalize():Promise<void>{
	await mousepadSettingsSync();
	if(settingsStore!=null){
		settingsStore.finalize();
		settingsStore=null;
	}
	handlers=[];
}
export function mousepadSettingsStore():MousepadSettingsStore|null{
	return settingsStore;
}
export function mousepadSettingsAddRoot(schemaId:string):void{
	settingsStore?.addRoot(schemaId);
}
// returns a function that removes the binding (g_settings_unbind)
export function mousepadSettingBind(setting:string,object:GObject,prop:string,flags=G_SETTINGS_BIND_DEFAULT):()=>void{
	const key=lookup(setting);
	return key?key.settings.bind(key.name,object,prop,flags):()=>{};
}
export function mousepadSettingConnect(setting:string,callback:MousepadSettingCallback,userData?:unknown,connectFlags=0):number{
	const key=lookup(setting);
	if(!key)return 0;
	const swapped=!!(connectFlags&G_CONNECT_SWAPPED);
	const id=key.settings.connect('changed::'+key.name,(settings,name)=>{
		if(swapped)callback(userData,name,settings);
		else callback(settings,name,userData);
	},{after:!!(connectFlags&G_CONNECT_AFTER)});
	handlers.push({settings:key.settings,id,callback,userData});
	return id;
}
// g_signal_connect_object: the GObject is the user data; vgtk objects have no
// finalize notification, so the caller disconnects when it is done
export function mousepadSettingConnectObject(setting:string,callback:MousepadSettingCallback,gobject:GObject,connectFlags=0):number{
	return mousepadSettingConnect(setting,callback,gobject,connectFlags);
}
// mousepad_disconnect_by_func: every handler with this callback and user data
export function mousepadSettingDisconnect(setting:string,callback:MousepadSettingCallback,userData?:unknown):void{
	const settings=settingsStore?.lookupSettings(setting)??null;
	if(!settings){
		unknown(setting);
		return;
	}
	handlers=handlers.filter(h=>{
		if(h.settings!==settings||h.callback!==callback||h.userData!==userData)return true;
		settings.disconnect(h.id);
		return false;
	});
}
export function mousepadSettingReset(setting:string):void{
	const key=lookup(setting);
	if(key)key.settings.reset(key.name);
}
// mousepad_setting_get with a format string naming the whole value type
// ("b", "i", "u", "s", "as"); "&s" reads as "s"
export function mousepadSettingGet(setting:string,format:string):unknown{
	const key=lookup(setting);
	if(!key)return undefined;
	const variant=key.settings.getValue(key.name);
	const type=format.replace(/&/g,'');
	if(variant.signature!==type){
		warn('g_variant_get: format \''+format+'\' does not match type \''+variant.signature+'\'');
		return undefined;
	}
	return variant.value;
}
// returns what g_settings_set_value returns; the C wrapper drops it
export function mousepadSettingSet(setting:string,format:string,value:unknown):boolean{
	const key=lookup(setting);
	return key?key.settings.setValue(key.name,{signature:format,value}):false;
}
// a C string ends at its first NUL
const cString=(value:string):string=>{
	const i=value.indexOf('\0');
	return i<0?value:value.slice(0,i);
};
// a lone surrogate has no UTF-8 form, where g_variant_new_string fails in C
const validUtf16=(value:string):boolean=>!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);
export function mousepadSettingGetBoolean(setting:string):boolean{
	return (mousepadSettingGet(setting,'b') as boolean|undefined)??false;
}
export function mousepadSettingSetBoolean(setting:string,value:boolean):boolean{
	return mousepadSettingSet(setting,'b',!!value);
}
export function mousepadSettingGetInt(setting:string):number{
	return (mousepadSettingGet(setting,'i') as number|undefined)??0;
}
// the gint and guint parameters wrap like the C conversions do
export function mousepadSettingSetInt(setting:string,value:number):boolean{
	return mousepadSettingSet(setting,'i',value|0);
}
export function mousepadSettingGetUint(setting:string):number{
	return (mousepadSettingGet(setting,'u') as number|undefined)??0;
}
export function mousepadSettingSetUint(setting:string,value:number):boolean{
	return mousepadSettingSet(setting,'u',value>>>0);
}
export function mousepadSettingGetString(setting:string):string|null{
	return (mousepadSettingGet(setting,'s') as string|undefined)??null;
}
export function mousepadSettingSetString(setting:string,value:string|null):boolean{
	const text=cString(value??'');
	if(!validUtf16(text)){
		warn('g_variant_new_string: assertion \'g_utf8_validate (string, -1, NULL)\' failed');
		return false;
	}
	return mousepadSettingSet(setting,'s',text);
}
export function mousepadSettingGetStrv(setting:string):string[]|null{
	const key=lookup(setting);
	return key?key.settings.getStrv(key.name):null;
}
export function mousepadSettingSetStrv(setting:string,value:readonly string[]|null):boolean{
	const key=lookup(setting);
	if(!key)return false;
	const items=(value??[]).map(cString);
	if(!items.every(validUtf16)){
		warn('g_variant_new_strv: invalid UTF-8');
		return false;
	}
	return key.settings.setStrv(key.name,items);
}
export function mousepadSettingGetEnum(setting:string):number{
	const key=lookup(setting);
	return key?key.settings.getEnum(key.name):0;
}
export function mousepadSettingSetEnum(setting:string,value:number):boolean{
	const key=lookup(setting);
	return key?key.settings.setEnum(key.name,value|0):false;
}
export function mousepadSettingGetVariant(setting:string):GVariant|null{
	const key=lookup(setting);
	return key?key.settings.getValue(key.name):null;
}
export function mousepadSettingSetVariant(setting:string,variant:GVariant):boolean{
	const key=lookup(setting);
	return key?key.settings.setValue(key.name,variant):false;
}
