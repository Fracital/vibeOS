// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-encoding-action.c and
// terminal-encoding-action.h, page realm.
// Copyright (C) 2012 Nick Schermer <nick@xfce.org>
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Also translated here because the encoding menu depends on them in the
// wasm build: GLib 2.84 g_get_charset (gcharset.c, through the emscripten
// musl nl_langinfo (CODESET) and locale_map.c), and VTE 0.76.6
// Terminal::set_encoding built with -Dicu=false (vte.cc), which is what
// terminal_screen_set_encoding (terminal-screen.c) ends in.
//
// GtkAction is gone in vgtk: TerminalEncodingAction is a GObject with the
// "encoding-changed" signal that builds its own GtkMenuItem
// (terminal_encoding_action_create_menu_item).
//
// Skipped:
// - terminal_encoding_action_class_init / _init / _finalize: GType
//   boilerplate (signal registration and g_free of current), folded into
//   the class.
// - gettext _() and N_(): the page realm has no message catalogs, the
//   untranslated (C locale) strings are used.
import {GObject} from '../../vgtk/object';
import {GtkMenu,GtkMenuItem,GtkRadioMenuItem} from '../../vgtk/widgets/menu';
import type {GtkLabel} from '../../vgtk/widgets/label';

// group names for the charsets below, order matters!
export const terminalEncodingsNames:readonly string[]=[
	'Western European',
	'Central European',
	'Baltic',
	'South-Eastern Europe',
	'Turkish',
	'Cyrillic',
	'Chinese Traditional',
	'Chinese Simplified',
	'Korean',
	'Japanese',
	'Greek',
	'Arabic',
	'Hebrew',
	'Thai',
	'Vietnamese',
	'Nordic',
	'Celtic',
	'Romanian',
	'Armenian',
	'Georgian',
	'Unicode',
	'Other',
];

// charsets for the groups above, order matters!
export const terminalEncodingsCharsets:readonly (readonly string[])[]=[
	/* Western European */
	['ISO-8859-1','ISO-8859-15','WINDOWS-1252','IBM850'],
	/* Central European */
	['ISO-8859-2','ISO-8859-3','WINDOWS-1250','IBM852'],
	/* Baltic */
	['ISO-8859-4','ISO-8859-13','WINDOWS-1257'],
	/* South-Eastern Europe */
	['ISO-8859-16'],
	/* Turkish */
	['ISO-8859-9','WINDOWS-1254','IBM857'],
	/* Cyrillic */
	['CP866','KOI8-R','ISO-8859-5','WINDOWS-1251','KOI8-U','IBM855','ISO-IR-111'],
	/* Chinese Traditional */
	['BIG5','BIG5-HKSCS','EUC-TW'],
	/* Chinese Simplified */
	['GB18030','GBK','GB2312'],
	/* Korean */
	['EUC-KR','ISO-2022-KR','UHC'],
	/* Japanese */
	['SHIFT_JIS','JIS7','EUC-JP','ISO-2022-JP'],
	/* Greek */
	['ISO-8859-7','WINDOWS-1253'],
	/* Arabic */
	['ISO-8859-6','IBM864','WINDOWS-1256'],
	/* Hebrew */
	['ISO-8859-8','ISO-8859-8-I','IBM862','WINDOWS-1255'],
	/* Thai */
	['TIS-620','ISO-8859-11'],
	/* Vietnamese */
	['TCVN','VISCII','WINDOWS-1258'],
	/* Nordic */
	['ISO-8859-10'],
	/* Celtic */
	['ISO-8859-14'],
	/* Romanian */
	['ISO-8859-16'],
	/* Armenian */
	['ARMSCII-8'],
	/* Georgian */
	['GEORGIAN-PS'],
	/* Unicode */
	['UTF-8'],
	/* Other */
	['IBM874','TSCII'],
];

// the C array is [][8]: G_N_ELEMENTS (*terminal_encodings_charsets)
const CHARSETS_PER_GROUP=8;

// musl locale_impl.h
const LOCALE_NAME_MAX=23;

// g_get_charset in the wasm process. main.c runs setlocale (LC_ALL, ""),
// so LC_CTYPE comes from musl __get_locale: LC_ALL, LC_CTYPE, LANG, else
// "C.UTF-8". Only "C" and "POSIX" leave cat[LC_CTYPE] NULL, and musl's
// nl_langinfo (CODESET) is then "ASCII"; every other name (unknown ones
// get a C.UTF-8 map) answers "UTF-8". The emscripten GLib has no
// charset.alias, so _g_locale_charset_unalias returns the raw codeset.
// CHARSET overrides everything (g_utf8_get_charset_internal).
export function gGetCharset(env:Readonly<Record<string,string|undefined>>):{charset:string;isUtf8:boolean}{
	const override=env.CHARSET;
	if(override)return {charset:override,isUtf8:override.includes('UTF-8')};
	let val=env.LC_ALL||env.LC_CTYPE||env.LANG||'C.UTF-8';
	let n=0;
	while(n<LOCALE_NAME_MAX&&n<val.length&&val[n]!=='/')n++;
	if(val[0]==='.'||n<val.length)val='C.UTF-8';
	const ascii=val==='C'||val==='POSIX';
	const charset=ascii?'ASCII':'UTF-8';
	return {charset,isUtf8:charset.includes('UTF-8')};
}

// VTE 0.76.6 Terminal::set_encoding without ICU (vte.cc): only NULL or
// UTF-8 (g_ascii_strcasecmp) succeeds; anything else fails with
// G_CONVERT_ERROR_NO_CONVERSION and the encoding stays UTF-8.
export function vteTerminalSetEncodingNoIcu(codeset:string|null):{ok:true}|{ok:false;error:string}{
	if(codeset==null||codeset.replace(/[A-Z]/g,c=>c.toLowerCase())==='utf-8')return {ok:true};
	return {ok:false,error:'ICU support not available'};
}

// terminal_screen_set_encoding with the wasm VTE: an empty charset is
// g_get_charset, a failure is g_warning ("Failed to set encoding %s").
// vte_terminal_get_encoding afterwards is always "UTF-8" (vteinternal.hh
// encoding() for ECMA48_UTF8). Returns the warning text, if any, for the
// screen to print, and the encoding the window puts back into the action.
export function terminalScreenSetEncodingWasm(charset:string|null,defaultCharset:string):{encoding:'UTF-8';warning?:string}{
	const effective=charset!=null&&charset!==''?charset:defaultCharset;
	const result=vteTerminalSetEncodingNoIcu(effective);
	return result.ok?{encoding:'UTF-8'}:{encoding:'UTF-8',warning:'Failed to set encoding '+effective};
}

// One radio item of the rebuilt menu, as terminal_encoding_action_menu_shown
// creates it. charset null is the "Default" item (reset).
export interface EncodingMenuEntry {label:string;charset:string|null;active:boolean}
export interface EncodingMenuGroup {label:string;bold:boolean;items:EncodingMenuEntry[]}
export interface EncodingMenuModel {defaultItem:EncodingMenuEntry;groups:EncodingMenuGroup[]}

// The decisions of terminal_encoding_action_menu_shown, without widgets.
export function terminalEncodingMenuModel(current:string|null,defaultCharset:string):EncodingMenuModel{
	let found=current==null||defaultCharset===current;
	const defaultItem:EncodingMenuEntry={label:'Default ('+defaultCharset+')',charset:null,active:found};
	const groups:EncodingMenuGroup[]=[];
	let bold:EncodingMenuGroup|undefined;
	for(let n=0;n<terminalEncodingsNames.length;n++){
		const group:EncodingMenuGroup={label:terminalEncodingsNames[n],bold:false,items:[]};
		groups.push(group);
		const charsets=terminalEncodingsCharsets[n];
		for(let k=0;k<CHARSETS_PER_GROUP;k++){
			const charset=charsets[k];
			if(charset==null)break;
			const item:EncodingMenuEntry={label:charset,charset,active:false};
			if(!found&&current===charset){item.active=true;found=true;bold=group;}
			group.items.push(item);
		}
	}
	if(!found){
		// add an action with the unknown charset, appended to the submenu of the last group (Other)
		const other=groups[groups.length-1];
		other.items.push({label:current as string,charset:current,active:true});
		bold=other;
	}
	if(bold)bold.bold=true;
	return {defaultItem,groups};
}

const escapeMarkup=(text:string)=>text.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);

export class TerminalEncodingAction extends GObject {
	private current:string|null=null;
	private readonly menus=new Set<GtkMenu>();
	// defaultCharset is g_get_charset of the terminal process (gGetCharset)
	constructor(name:string,label:string,defaultCharset:string){
		// "hide-if-empty" FALSE: the item always has its (empty until shown) submenu
		super({name,label,'hide-if-empty':false,'default-charset':defaultCharset});
	}
	getCurrent():string|null{return this.current;}

	// terminal_encoding_action_create_menu_item
	createMenuItem():GtkMenuItem{
		const item=new GtkMenuItem({label:String(this.getProperty('label')).replace(/_(.)/g,'$1'),visible:true});
		// associate an empty submenu with the item (will be filled when shown)
		const menu=new GtkMenu();
		menu.connect('show',()=>this.menuShown(menu));
		item.setSubmenu(menu);
		this.menus.add(menu);
		menu.connect('destroy',()=>this.menus.delete(menu));
		return item;
	}

	// terminal_encoding_action_activated
	private activated(item:GtkRadioMenuItem,charset:string|null):void{
		if(!item.getActive())return;
		// menu charset or null to reset
		this.emit('encoding-changed',charset);
	}

	// terminal_encoding_action_menu_shown
	menuShown(menu:GtkMenu):void{
		// drop all existing children of the menu first
		for(const child of menu.getChildren())child.destroy();
		const model=terminalEncodingMenuModel(this.current,String(this.getProperty('default-charset')));
		// action to reset to the default
		const first=new GtkRadioMenuItem({label:model.defaultItem.label,visible:true});
		menu.append(first);
		first.setActive(model.defaultItem.active);
		first.connect('activate',()=>this.activated(first,null));
		for(const group of model.groups){
			// category item
			const item=new GtkMenuItem({label:group.label,visible:true});
			menu.append(item);
			const submenu=new GtkMenu();
			item.setSubmenu(submenu);
			// submenu with charset
			for(const entry of group.items){
				const item2=new GtkRadioMenuItem({label:entry.label,group:first,visible:true});
				submenu.append(item2);
				if(entry.active)item2.setActive(true);
				item2.connect('activate',()=>this.activated(item2,entry.charset));
			}
			if(group.bold){
				const label=item.getChild() as GtkLabel|undefined;
				label?.setMarkup('<b>'+escapeMarkup(group.label)+'</b>');
			}
		}
		menu.showAll();
	}
	setCharset(charset:string|null):void{this.current=charset;}
	override dispose():void{for(const menu of this.menus)menu.destroy();this.menus.clear();super.dispose();}
}

// terminal_encoding_action_new
export function terminalEncodingActionNew(name:string,label:string,defaultCharset:string):TerminalEncodingAction{
	return new TerminalEncodingAction(name,label,defaultCharset);
}

// terminal_encoding_action_set_charset
export function terminalEncodingActionSetCharset(action:TerminalEncodingAction,charset:string|null):void{
	action.setCharset(charset);
}

// ENCODING_COLUMN_TITLE / IS_CHARSET / VALUE of the GtkTreeStore
export interface EncodingRow {title:string;isCharset:boolean;value:string|null;children:EncodingRow[];parent:EncodingRow|null}

// terminal_encoding_model_new: returns the tree and the row of current
export function terminalEncodingModelNew(current:string|null,defaultCharset:string):{rows:EncodingRow[];current:EncodingRow}{
	const rows:EncodingRow[]=[];
	// default
	const def:EncodingRow={title:'Default ('+defaultCharset+')',value:null,isCharset:true,children:[],parent:null};
	rows.push(def);
	let found=current==null||current===''||current===defaultCharset;
	let currentRow:EncodingRow|undefined=found?def:undefined;
	let parent:EncodingRow|undefined;
	for(let n=0;n<terminalEncodingsNames.length;n++){
		// category item
		parent={title:terminalEncodingsNames[n],value:null,isCharset:false,children:[],parent:null};
		rows.push(parent);
		// submenu with charset
		const charsets=terminalEncodingsCharsets[n];
		for(let k=0;k<CHARSETS_PER_GROUP;k++){
			const charset=charsets[k];
			if(charset==null)break;
			const row:EncodingRow={title:charset,value:charset,isCharset:false,children:[],parent};
			parent.children.push(row);
			if(!found&&charset===current){currentRow=row;found=true;}
		}
	}
	if(!found){
		// add custom in other menu
		const row:EncodingRow={title:current as string,isCharset:true,value:current,children:[],parent:parent!};
		parent!.children.push(row);
		currentRow=row;
	}
	return {rows,current:currentRow!};
}
