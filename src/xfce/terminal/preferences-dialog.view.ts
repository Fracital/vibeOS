// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-preferences-dialog.c and
// terminal-preferences-dialog.h, page realm.
// Copyright (c) 2004-2007 os-cillation e.K. Written by Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Also translated here, because the dialog cannot work without them:
// - GLib 2.84 gobject/gbinding.c g_object_bind_property (bindProperty):
//   SYNC_CREATE, BIDIRECTIONAL, INVERT_BOOLEAN and the is_frozen guard.
// - the transform functions terminal-preferences.c registers
//   (transform_color_to_string, transform_string_to_color) and GTK 3
//   gdk_rgba_to_string, used by the palette buttons.
// - libxfce4util 4.21.0 xfce-rc-simple.c (read-only XfceRc with locale
//   filtering), xfce-i18n.c xfce_locale_match and xfce-resource.c
//   xfce_resource_match / xfce_resource_lookup for the colorschemes.
//
// TerminalPreferencesView is the page-realm TerminalPreferences: the
// window feeds it the worker's 'preferences' and 'preference-changed'
// messages; a set sends 'preference-set' and notifies locally at once, as
// g_object_set notifies after xfconf_channel_set_property.
//
// monospace_filter is the GtkFontChooser filter the font button sets: here
// the font chooser is given only the families FontFamily.monospace marks
// (pango_font_family_is_monospace), which pango-families.ts computes.
//
// Skipped:
// - terminal_preferences_dialog_class_init / _init boilerplate: folded into
//   the constructor.
// - terminal_pango_attr_list_bold: the section label uses <b> markup.
// - gettext: untranslated C locale strings, the page has no catalogs.
import {GObject} from '../../vgtk/object';
import {GtkDialog,type GtkWindow} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkGrid} from '../../vgtk/widgets/grid';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkImage} from '../../vgtk/widgets/image';
import {GtkCheckButton} from '../../vgtk/widgets/checkButton';
import {GtkEntry} from '../../vgtk/widgets/entry';
import {GtkSpinButton} from '../../vgtk/widgets/spinButton';
import {GtkScale} from '../../vgtk/widgets/scale';
import {GtkFontButton} from '../../vgtk/widgets/fontButton';
import {GtkColorButton,type GdkRGBA} from '../../vgtk/widgets/colorButton';
import {GtkFileChooserButton,GtkFileChooserDialog,GtkFileFilter,GtkFontChooserDialog} from '../../vgtk/widgets/chooser';
import {GtkComboBoxText,GtkFrame,GtkNotebook} from '../../vgtk/widgets/misc';
import {GtkComboBox} from '../../vgtk/widgets/comboBox';
import {GtkTreeStore,type TreeIter} from '../../vgtk/widgets/treeStore';
import {GtkInfoBar} from '../../vgtk/widgets/extra';
import type {GtkWidget} from '../../vgtk/widgets/widget';
import type {FontFamily,GuestFileEntry} from '../../vgtk/platform/choosers';
import {XfceShortcutsEditor,type XfceShortcutsAccelMap} from '../libxfce4ui/xfce-shortcuts-editor';

// the plain section form the window builds from its action entries
export interface XfceShortcutsPlainEntry {path:string|null;label:string;defaultAccel:string;currentAccel?:string;hasCallback?:boolean}
import {gtkAcceleratorName,gtkAcceleratorParse} from '../../vgtk/widgets/gtkAccelerator';
import type {DesktopKeyboardGrab} from '../../vgtk/widgets/inputGrab';
import {preferenceSchema} from './preferences-data.ts';
import {parseRGBA} from './options.ts';
import {terminalEncodingModelNew,type EncodingRow} from './encoding-action.view.ts';
import {acceleratorName,parseAccelerator,type AccelMap} from './window.ts';
import {xfceDialogShowHelp,type DialogHost} from './util.view.ts';

// PRESET_COLUMN_*, GEOMETRY_* and the BACKGROUND_COMBO_SHOW_* ids
export const GEOMETRY_COLUMN=0,GEOMETRY_ROW=1,N_GEOMETRY_BUTTONS=2;
export const BACKGROUND_COMBO_SHOW_IMAGE_OPTIONS=1,BACKGROUND_COMBO_SHOW_OPACITY_OPTIONS=2;
export const N_PALETTE_BUTTONS=16;
// terminal-encoding-action.h ENCODING_COLUMN_* and the preset store columns
const ENCODING_COLUMN_TITLE=0,ENCODING_COLUMN_IS_CHARSET=1,ENCODING_COLUMN_VALUE=2;
const PRESET_COLUMN_TITLE=0,PRESET_COLUMN_IS_SEPARATOR=1,PRESET_COLUMN_PATH=2;
// GtkResponseType
const GTK_RESPONSE_CLOSE=-7,GTK_RESPONSE_HELP=-11,GTK_RESPONSE_ACCEPT=-3;

export type PreferenceValue=string|boolean|number|null;
type Schema=typeof preferenceSchema;
export type PreferenceName=keyof Schema;
type Spec=readonly ['string',string,string|null]|readonly ['boolean',string,boolean]|
	readonly ['enum',string,number,readonly string[]]|readonly ['uint'|'double',string,number,number,number];
const specOf=(name:string):Spec|undefined=>Object.hasOwn(preferenceSchema,name)?(preferenceSchema as Record<string,Spec>)[name]:undefined;

// g_param_spec default of a property (g_param_value_set_default)
export function preferenceDefault(name:string):PreferenceValue|undefined{return specOf(name)?.[2];}
// the blurb, which is also the terminalrc / colorscheme key
export function preferenceBlurb(name:string):string|undefined{return specOf(name)?.[1];}

// g_object_set_property validation: a value of the wrong type or outside
// the GParamSpec range is rejected with a warning and not stored.
export function preferenceValid(name:string,value:unknown):value is PreferenceValue{
	const s=specOf(name);if(!s)return false;
	switch(s[0]){
		case 'string':return typeof value==='string'||value===null;
		case 'boolean':return typeof value==='boolean';
		case 'enum':return typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<s[3].length;
		case 'uint':return typeof value==='number'&&Number.isInteger(value)&&value>=s[3]&&value<=s[4];
		case 'double':return typeof value==='number'&&Number.isFinite(value)&&value>=s[3]&&value<=s[4];
	}
}

// the shape of window.view.ts ViewPreferences
export interface PreferenceStore {
	get(name:string):unknown;
	set(name:string,value:string|number|boolean):void;
	connect(handler:(name:string)=>void):()=>void;
}
export class TerminalPreferencesView extends GObject {
	private readonly send:(name:string,value:PreferenceValue)=>void;
	private readonly unsubscribe?:()=>void;
	// Either a function that posts ViewToWorker 'preference-set' {name,value},
	// or the window's shared store (window.view.ts ViewPreferences), which
	// then stays the single page mirror and this object follows it.
	constructor(backend:((name:string,value:PreferenceValue)=>void)|PreferenceStore){
		super(Object.fromEntries(Object.entries(preferenceSchema).map(([name,spec])=>[name,(spec as Spec)[2]])));
		if(typeof backend==='function'){this.send=backend;return;}
		this.send=(name,value)=>backend.set(name,value as string|number|boolean);
		for(const name of Object.keys(preferenceSchema))this.changed(name,backend.get(name));
		this.unsubscribe=backend.connect(name=>this.changed(name,backend.get(name)));
	}
	override dispose():void{this.unsubscribe?.();super.dispose();}
	// worker 'preferences': the snapshot of every property
	load(values:Readonly<Record<string,unknown>>):void{
		this.freezeNotify();
		try{for(const [name,value] of Object.entries(values))this.changed(name,value);}
		finally{this.thawNotify();}
	}
	// worker 'preference-changed' (terminal_preferences_prop_changed)
	changed(name:string,value:unknown):void{
		if(!specOf(name))return;
		super.setProperty(name,value===undefined?preferenceDefault(name):value);
	}
	get(name:string):PreferenceValue{return this.getProperty<PreferenceValue>(name);}
	// g_object_set on the preferences: validate, store, notify, write xfconf
	set(name:string,value:unknown):boolean{
		if(!preferenceValid(name,value))return false;
		if(Object.is(this.getProperty(name),value))return true;
		super.setProperty(name,value);
		this.send(name,value);
		return true;
	}
	override setProperty(name:string,value:unknown):void{this.set(name,value);}
}

// terminal_preferences_get: one GObject view per page store
const views=new WeakMap<PreferenceStore,TerminalPreferencesView>();
export function terminalPreferencesViewFor(store:PreferenceStore):TerminalPreferencesView{
	let view=views.get(store);
	if(!view){view=new TerminalPreferencesView(store);views.set(store,view);}
	return view;
}

// GBindingFlags (gbinding.h)
export const G_BINDING_DEFAULT=0,G_BINDING_BIDIRECTIONAL=1<<0,G_BINDING_SYNC_CREATE=1<<1,G_BINDING_INVERT_BOOLEAN=1<<2;
// a transform returns undefined for FALSE (the value is not set)
export type BindingTransform=(value:unknown)=>{value:unknown}|undefined;

export class GBinding {
	private frozen=false;
	private readonly ids:{object:GObject;id:number}[]=[];
	readonly source:GObject;readonly sourceProperty:string;readonly target:GObject;readonly targetProperty:string;readonly flags:number;
	private readonly toTarget:BindingTransform;
	private readonly toSource:BindingTransform;
	constructor(source:GObject,sourceProperty:string,target:GObject,targetProperty:string,flags:number,toTarget?:BindingTransform,toSource?:BindingTransform){
		this.source=source;this.sourceProperty=sourceProperty;this.target=target;this.targetProperty=targetProperty;this.flags=flags;
		// default_invert_boolean_transform, or default_transform (the
		// widget property types match after the explicit transforms)
		const invert=(flags&G_BINDING_INVERT_BOOLEAN)!==0;
		this.toTarget=toTarget??(invert?(v:unknown)=>({value:!v}):(v:unknown)=>({value:v}));
		this.toSource=toSource??(invert?(v:unknown)=>({value:!v}):(v:unknown)=>({value:v}));
		this.ids.push({object:source,id:source.connect('notify::'+sourceProperty,()=>this.onSourceNotify())});
		if(flags&G_BINDING_BIDIRECTIONAL)this.ids.push({object:target,id:target.connect('notify::'+targetProperty,()=>this.onTargetNotify())});
		if(flags&G_BINDING_SYNC_CREATE)this.onSourceNotify();
	}
	// on_source_notify
	private onSourceNotify():void{
		if(this.frozen)return;
		const res=this.toTarget(this.source.getProperty(this.sourceProperty));
		if(!res)return;
		this.frozen=true;
		try{this.target.setProperty(this.targetProperty,res.value);}finally{this.frozen=false;}
	}
	// on_target_notify
	private onTargetNotify():void{
		if(this.frozen)return;
		const res=this.toSource(this.target.getProperty(this.targetProperty));
		if(!res)return;
		this.frozen=true;
		try{this.source.setProperty(this.sourceProperty,res.value);}finally{this.frozen=false;}
	}
	// g_binding_unbind
	unbind():void{for(const {object,id} of this.ids.splice(0))object.disconnect(id);}
}

// g_object_bind_property / g_object_bind_property_full
export function bindProperty(source:GObject,sourceProperty:string,target:GObject,targetProperty:string,flags:number,
	toTarget?:BindingTransform,toSource?:BindingTransform):GBinding{
	return new GBinding(source,sourceProperty,target,targetProperty,flags,toTarget,toSource);
}

// transform_string_to_color: gdk_rgba_parse into a zeroed GdkRGBA, so a
// failed parse (an empty cursor color) is transparent black
export function transformStringToColor(value:unknown):GdkRGBA{
	return (typeof value==='string'?parseRGBA(value):undefined)??{red:0,green:0,blue:0,alpha:0};
}
// transform_color_to_string: "#%04x%04x%04x" of (guint) (c * 65535)
export function transformColorToString(color:GdkRGBA):string{
	const hex=(c:number)=>(Math.trunc(c*65535)>>>0).toString(16).padStart(4,'0');
	return '#'+hex(color.red)+hex(color.green)+hex(color.blue);
}
// GTK 3 gdk_rgba_to_string
export function gdkRgbaToString(color:GdkRGBA):string{
	const c=(v:number)=>Math.trunc(0.5+Math.min(1,Math.max(0,v))*255);
	if(color.alpha>0.999)return 'rgb('+c(color.red)+','+c(color.green)+','+c(color.blue)+')';
	// g_ascii_formatd ("%g")
	const alpha=Number(Math.min(1,Math.max(0,color.alpha)).toPrecision(6)).toString();
	return 'rgba('+c(color.red)+','+c(color.green)+','+c(color.blue)+','+alpha+')';
}
// GLib value_transform_double_uint: a C cast truncates; GParamSpecUInt
// validation then rejects values outside the range (set returns false)
export const transformDoubleToUint:BindingTransform=v=>({value:Math.trunc(Number(v))});
const colorBinding:[BindingTransform,BindingTransform]=[v=>({value:transformStringToColor(v)}),v=>({value:transformColorToString(v as GdkRGBA)})];

// gtk_scale_new_with_range / gtk_spin_button_new_with_range digits
export function rangeDigits(step:number):number{
	if(Math.abs(step)>=1||step===0)return 0;
	return Math.min(5,Math.abs(Math.floor(Math.log10(Math.abs(step)))));
}
// atoi
export function atoi(text:string|undefined):number{
	const m=/^[ \t\n\v\f\r]*([+-]?\d+)/.exec(text??'');
	return m?Number.parseInt(m[1],10)|0:0;
}
// terminal_preferences_dialog_geometry_notify: g_strsplit ("x") and atoi
// of the first two fields; a missing field (upstream reads NULL) is skipped
export function geometrySplit(geometry:string|null):(number|undefined)[]|undefined{
	if(geometry==null)return;
	const split=geometry.split('x');
	return [0,1].map(i=>split[i]===undefined?undefined:atoi(split[i]));
}
// terminal_preferences_dialog_palette_notify: the parsed colors per button
export function paletteSplit(palette:string|null):(GdkRGBA|undefined)[]|undefined{
	if(palette==null)return;
	const colors=palette.split(';');
	const out:(GdkRGBA|undefined)[]=[];
	for(let i=0;i<N_PALETTE_BUTTONS&&colors[i]!==undefined;i++)out.push(parseRGBA(colors[i]));
	return out;
}
// terminal_preferences_dialog_palette_changed: the string for 16 buttons
export function paletteJoin(colors:readonly GdkRGBA[]):string{return colors.map(gdkRgbaToString).join(';');}

// the label text without its mnemonic markers
export const mnemonic=(text:string)=>text.replace(/_(_|.)/g,'$1');

// ---- libxfce4util XfceRc (simple, read-only) ----

// xfce_locale_match (xfce-i18n.c); XFCE_LOCALE_FULL_MATCH is 50
export const XFCE_LOCALE_NO_MATCH=0,XFCE_LOCALE_FULL_MATCH=50;
export function xfceLocaleMatch(locale1:string,locale2:string):number{
	let i=0;
	while(i<locale1.length&&i<locale2.length&&locale1[i]===locale2[i])i++;
	if(i===locale1.length){
		if(i===locale2.length)return XFCE_LOCALE_FULL_MATCH;
	}else if(i===locale2.length){
		switch(locale1[i]){
			case '@':return XFCE_LOCALE_NO_MATCH+3;
			case '.':return XFCE_LOCALE_NO_MATCH+2;
			case '_':return XFCE_LOCALE_NO_MATCH+1;
		}
	}
	return XFCE_LOCALE_NO_MATCH;
}
// _xfce_rc_init: LANGUAGE splits into languages, and the locale is
// setlocale (LC_MESSAGES, NULL) unless it is "C" or "POSIX". With musl the
// builtin C.UTF-8 reports "C" for LC_MESSAGES; any other name is kept.
export interface RcLocale {locale:string|null;languages:string[]|null}
export function xfceRcLocale(env:Readonly<Record<string,string|undefined>>):RcLocale{
	const languages=env.LANGUAGE!==undefined?env.LANGUAGE.split(':'):null;
	let val=env.LC_ALL||env.LC_MESSAGES||env.LANG||'C.UTF-8';
	let n=0;
	while(n<23&&n<val.length&&val[n]!=='/')n++;
	if(val[0]==='.'||n<val.length)val='C.UTF-8';
	const builtin=val==='C'||val==='C.UTF-8'||val==='POSIX';
	return {locale:builtin?null:val,languages:languages&&languages.length===1&&languages[0]===''?[]:languages};
}
interface RcEntry {key:string;value:string;localized:{locale:string;value:string}[]}
export class XfceRc {
	private readonly groups=new Map<string,RcEntry[]>();
	private group:RcEntry[];
	constructor(readonly rcLocale:RcLocale){this.group=this.addGroup('[NULL]');}
	private addGroup(name:string):RcEntry[]{let g=this.groups.get(name);if(!g){g=[];this.groups.set(name,g);}return g;}
	// xfce_locale_match_rc
	private matchRc(locale:string):number{
		const {languages,locale:own}=this.rcLocale;
		if(languages!=null){for(const l of languages){const m=xfceLocaleMatch(l,locale);if(m>XFCE_LOCALE_NO_MATCH)return m;}}
		else if(own!=null)return xfceLocaleMatch(own,locale);
		return XFCE_LOCALE_NO_MATCH;
	}
	// _xfce_rc_simple_parse for a read-only rc
	parse(text:string):void{
		for(const raw of text.split('\n')){
			const line=simpleParseLine(raw);if(!line)continue;
			if(line.section!==undefined){this.group=this.addGroup(line.section);continue;}
			if(line.locale===undefined){this.addEntry(line.key,line.value);continue;}
			if(this.rcLocale.locale==null&&this.rcLocale.languages==null)continue;
			if(this.matchRc(line.locale)>XFCE_LOCALE_NO_MATCH)this.addEntry(line.key,line.value,line.locale);
		}
	}
	// simple_add_entry: localized values are kept sorted by locale name
	private addEntry(key:string,value:string,locale?:string):void{
		let entry=this.group.find(e=>e.key===key);
		if(!entry){entry={key,value,localized:[]};this.group.push(entry);if(locale===undefined)return;}
		if(locale===undefined){entry.value=value;return;}
		const existing=entry.localized.find(l=>l.locale===locale);
		if(existing){existing.value=value;return;}
		let at=entry.localized.length;
		while(at>0&&entry.localized[at-1].locale>locale)at--;
		entry.localized.splice(at,0,{locale,value});
	}
	setGroup(name:string):void{this.group=this.addGroup(name);}
	// _xfce_rc_simple_read_entry
	private read(key:string,translated:boolean):string|undefined{
		const entry=this.group.find(e=>e.key===key);
		if(!entry)return;
		const {locale,languages}=this.rcLocale;
		if(translated&&(locale!=null||languages!=null)){
			for(const p of languages??[locale as string]){
				// return untranslated value if we encounter the C locale
				if(p==='C')break;
				let best=XFCE_LOCALE_NO_MATCH,bestValue:string|undefined;
				for(const l of entry.localized){
					const match=xfceLocaleMatch(p,l.locale);
					if(match===XFCE_LOCALE_FULL_MATCH)return l.value;
					if(match>best){best=match;bestValue=l.value;}
				}
				if(bestValue!==undefined)return bestValue;
			}
		}
		return entry.value;
	}
	readEntry(key:string,fallback:string|null=null):string|null{return this.read(key,true)??fallback;}
	readEntryUntranslated(key:string,fallback:string|null=null):string|null{return this.read(key,false)??fallback;}
}
const isSpace=(c:string|undefined)=>c===' '||c==='\t'||c==='\n'||c==='\v'||c==='\f'||c==='\r';
// simple_parse_line
export function simpleParseLine(line:string):{section:string}|{section?:undefined;key:string;value:string;locale?:string}|undefined{
	let p=0;
	while(isSpace(line[p]))p++;
	if(p>=line.length||line[p]==='#')return;
	if(line[p]==='['){
		const q=line.lastIndexOf(']');
		if(q>p)return {section:line.slice(p+1,q)};
		return;
	}
	const eq=line.indexOf('=',p+1);
	if(eq<0)return;
	let r=eq+1,q=eq-1;
	while(q>p&&isSpace(line[q]))q--;
	if(q===p)return;
	let key:string,locale:string|undefined;
	if(line[q]===']'){
		let s=q-1;
		while(line[s]!=='['&&s>p)s--;
		if(line[s]!=='[')return;
		key=line.slice(p,s);locale=line.slice(s+1,q);
		if(!key||!locale)return;
	}else key=line.slice(p,q+1);
	while(isSpace(line[r]))r++;
	let end=line.length;
	// "\ " at the end of the string will not be removed
	while(end>r&&((isSpace(line[end-1])&&line[end-2]!=='\\')||line[end-1]==='\r'))end--;
	const raw=line.slice(r,end);
	let value='';
	for(let i=0;i<raw.length;){
		if(raw[i]==='\\'){
			const n=raw[i+1];
			value+=n===' '?' ':n==='n'?'\n':n==='t'?'\t':n==='r'?'\r':n==='\\'?'\\':'\\'+(n??'');
			i+=2;
		}else value+=raw[i++];
	}
	return {key,value,locale};
}

// ---- libxfce4util xfce-resource.c ----

export const XFCE_RESOURCE_DATA=0,XFCE_RESOURCE_CONFIG=1;
// _res_init for DATA and CONFIG, with DATADIR /usr/share and SYSCONFDIR
// /etc of the guest libxfce4util; trailing slashes and duplicates removed
export function xfceResourceDirs(type:number,env:Readonly<Record<string,string|undefined>>):string[]{
	const home=env.HOME??'/';
	const getenv=(name:string,fallback:string)=>env[name]??(fallback[0]==='~'?home+fallback.slice(1):fallback);
	const list=type===XFCE_RESOURCE_DATA
		?[getenv('XDG_DATA_HOME','~/.local/share'),...getenv('XDG_DATA_DIRS','/usr/local/share:/usr/share').split(':'),'/usr/share']
		:[getenv('XDG_CONFIG_HOME','~/.config'),...getenv('XDG_CONFIG_DIRS','/etc/xdg').split(':'),'/etc/xdg'];
	const out:string[]=[];
	for(const dir of list.filter(d=>d!=='')){
		const trimmed=dir.replace(/\/+$/,'')||'/';
		if(!out.includes(trimmed))out.push(trimmed);
	}
	return out;
}
export type ListDirectory=(path:string)=>Promise<readonly Pick<GuestFileEntry,'name'|'directory'>[]>;
const joinPath=(a:string,b:string)=>a==='/'?'/'+b:a+'/'+b;
// xfce_resource_match (type, "<dir>/<dir>/*", TRUE) for a pattern whose
// leading components are literal and whose last one is "*"; then
// xfce_resource_lookup of each unique relative path. Returns full paths.
export async function xfceResourceMatchLookup(dirs:readonly string[],relativeDir:string,list:ListDirectory):Promise<string[]>{
	const found=new Map<string,string>();
	for(const dir of dirs){
		let entries:readonly Pick<GuestFileEntry,'name'|'directory'>[];
		// g_dir_open failure on any component: no matches in this dir
		try{entries=await list(joinPath(dir,relativeDir));}catch{continue;}
		for(const entry of entries){
			if(entry.name==='.'||entry.name==='..'||entry.directory)continue;
			const rel=relativeDir+'/'+entry.name;
			if(!found.has(rel))found.set(rel,joinPath(dir,rel));
		}
	}
	return [...found.values()];
}

// ---- colorschemes ----

export interface ColorPreset {title:string;path:string}
// the title column sort of the presets store (g_utf8_collate in the C locale)
const collate=(a:string,b:string)=>a<b?-1:a>b?1:0;
// terminal_preferences_dialog_presets_load without the combo: global
// (DATA) then user (CONFIG) schemes, each opened for its translated Name
export async function terminalPresetsLoad(env:Readonly<Record<string,string|undefined>>,list:ListDirectory,
	read:(path:string)=>Promise<Uint8Array>):Promise<ColorPreset[]>{
	const rel='xfce4/terminal/colorschemes';
	const paths=[...await xfceResourceMatchLookup(xfceResourceDirs(XFCE_RESOURCE_DATA,env),rel,list),
		...await xfceResourceMatchLookup(xfceResourceDirs(XFCE_RESOURCE_CONFIG,env),rel,list)];
	const presets:ColorPreset[]=[];
	for(const path of paths){
		let rc:XfceRc;
		try{rc=xfceRcSimpleOpen(await read(path),xfceRcLocale(env));}catch{continue;}
		rc.setGroup('Scheme');
		// translated name
		const title=rc.readEntry('Name');
		if(title!=null){
			let at=presets.length;
			while(at>0&&collate(presets[at-1].title,title)>0)at--;
			presets.splice(at,0,{title,path});
		}
	}
	return presets;
}
export function xfceRcSimpleOpen(bytes:Uint8Array,locale:RcLocale):XfceRc{
	const rc=new XfceRc(locale);
	rc.parse(new TextDecoder().decode(bytes));
	return rc;
}
// transform_string_to_boolean, _to_double, _to_uint, _to_enum of
// terminal-preferences.c for values read from a scheme file
export function transformStringToPreference(name:string,text:string):PreferenceValue|undefined{
	const s=specOf(name);if(!s)return;
	switch(s[0]){
		case 'string':return text;
		case 'boolean':return text!=='FALSE';
		case 'uint':{const m=/^[ \t\n\v\f\r]*([+-]?)(\d+)/.exec(text);if(!m)return 0;const v=Number(m[2]);return (m[1]==='-'?-v:v)>>>0;}
		case 'double':{const v=Number.parseFloat(text);return Number.isFinite(v)?v:0;}
		case 'enum':{const i=s[3].indexOf(text);return i<0?0:i;}
	}
}
// terminal_preferences_dialog_presets_changed without the combo: every
// property whose blurb contains "Color" is read from [Scheme]; a missing or
// empty entry resets the property to its default.
export function terminalPresetValues(rc:XfceRc):[PreferenceName,PreferenceValue][]{
	rc.setGroup('Scheme');
	const out:[PreferenceName,PreferenceValue][]=[];
	for(const name of Object.keys(preferenceSchema) as PreferenceName[]){
		const blurb=preferenceBlurb(name)!;
		if(!blurb.includes('Color'))continue;
		const str=rc.readEntryUntranslated(blurb);
		if(str==null||str==='')out.push([name,preferenceDefault(name)!]);
		else{const v=transformStringToPreference(name,str);if(v!==undefined)out.push([name,v]);}
	}
	return out;
}

// terminal_encoding_model_new as a GtkTreeStore (TITLE, IS_CHARSET, VALUE)
// plus the iter of the current encoding, for gtk_combo_box_set_active_iter
export function buildEncodingStore(current:string|null,defaultCharset:string):[GtkTreeStore,TreeIter|null]{
	const model=terminalEncodingModelNew(current,defaultCharset);
	const store=new GtkTreeStore(['string','boolean','string']);
	let currentIter:TreeIter|null=null;
	const add=(r:EncodingRow,parent?:TreeIter):void=>{
		const iter=store.append([r.title,r.isCharset,r.value],parent);
		if(r===model.current)currentIter=iter;
		for(const child of r.children)add(child,iter);
	};
	for(const r of model.rows)add(r);
	return [store,currentIter];
}

// ---- the dialog ----

// What the owning window supplies. DialogHost (util.view.ts) carries the
// mountTransient of the window the dialog is presented for.
export interface TerminalPreferencesDialogHost extends DialogHost {
	preferences:TerminalPreferencesView;
	// guest environment of the terminal process (XDG dirs, locale)
	env:Readonly<Record<string,string|undefined>>;
	// g_get_charset of the process (encoding-action.view.ts gGetCharset)
	defaultCharset:string;
	// ViewToWorker 'read-file' and 'list-directory'
	readFile(path:string):Promise<Uint8Array>;
	listDirectory(path:string):Promise<GuestFileEntry[]>;
	// ViewToWorker 'open-uri' (xfce_dialog_show_help_uri)
	openUri(uri:string):Promise<void>;
	// ViewToWorker 'list-fonts' (GtkFontChooser catalog of the guest)
	listFonts?():Promise<FontFamily[]>;
	// GtkColorChooserDialog of GtkColorButton; vgtk has none yet
	chooseColor?(parent:GtkWindow,title:string,rgba:GdkRGBA,useAlpha:boolean):Promise<GdkRGBA|undefined>;
	// libxfce4kbd-private xfce_shortcuts_editor_new (7, "Window", window
	// entries, "Terminal", widget entries): the action-entry sections, an
	// XfceShortcutsAccelMap over the terminal GtkAccelMap (window.view.ts
	// builds it with terminalShortcutsAccelMap) and ViewContext.keyboardGrab
	// for the shortcut-capture dialog
	shortcuts?:{
		sections:readonly {name:string|null;entries:readonly XfceShortcutsPlainEntry[]}[];
		accelMap:XfceShortcutsAccelMap;
		keyboardGrab?:DesktopKeyboardGrab;
	};
}

// gtk_accel_map_change_entry on the terminal's one unlocked accel group,
// as the XfceShortcutsAccelMap the Preferences shortcuts editor drives. The
// terminal GtkAccelMap (window.ts AccelMap) stores named keyvals while the
// editor speaks numeric keyvals, so each value crosses gtk_accelerator_name.
// changeEntry returns FALSE when the accelerator is unchanged and, on a real
// change with replace, first steals the accelerator from any other action
// that holds it; then it writes the terminal map and reports the
// gtk_accelerator_name so accels.scm is saved and every window's menus update.
export function terminalShortcutsAccelMap(map:AccelMap,paths:readonly string[],onChanged:(path:string,accel:string)=>void):XfceShortcutsAccelMap{
	const toNumeric=(path:string):{key:number;mods:number}|undefined=>{
		const k=map.lookupEntry(path);
		return k?gtkAcceleratorParse(acceleratorName(k)):undefined;
	};
	const write=(path:string,key:number,mods:number):void=>{
		const parsed=parseAccelerator(gtkAcceleratorName(key,mods));
		map.changeEntry(path,parsed);
		onChanged(path,acceleratorName(parsed));
	};
	return {
		lookupEntry:path=>toNumeric(path),
		foreachUnfiltered:func=>{for(const path of paths){const n=toNumeric(path);if(n)func(path,n.key,n.mods,false);}},
		changeEntry:(path,key,mods,replace)=>{
			const current=map.lookupEntry(path);
			const next=parseAccelerator(gtkAcceleratorName(key,mods));
			// an unchanged accelerator is not a change (returns FALSE)
			if(current&&current.key===next.key&&current.mods===next.mods)return false;
			// the actions in the group that already hold the accelerator
			const held:string[]=[];
			if(key)for(const p of paths){
				if(p===path)continue;
				const o=map.lookupEntry(p);
				if(o&&o.key===next.key&&o.mods===next.mods)held.push(p);
			}
			if(held.length&&!replace)return false;
			for(const p of held)write(p,0,0);
			write(path,key,mods);
			return true;
		},
	};
}

// the "Preferences" source of every g_object_bind_property of the dialog,
// kept so tests can compare them with upstream
export interface DialogBinding {property:string;target:string;flags:number;widget:GObject}

export class TerminalPreferencesDialog extends GtkDialog {
	readonly preferences:TerminalPreferencesView;
	readonly bindings:DialogBinding[]=[];
	private readonly host:TerminalPreferencesDialogHost;
	readonly paletteButton:GtkColorButton[]=[];
	readonly geometryButton:GtkSpinButton[]=[];
	readonly dropdownLabel:GtkLabel;
	readonly dropdownVbox:GtkBox;
	readonly dropdownNotebook:GtkNotebook;
	readonly fileChooser:GtkFileChooserButton;
	readonly encodingCombo:GtkComboBox;
	readonly presetsCombo:GtkComboBox;
	nPresets=0;
	private readonly handlers:number[]=[];
	private readonly gBindings:GBinding[]=[];
	// g_signal_handler_block of the set and notify handlers
	private paletteSetBlocked=false;
	private paletteNotifyBlocked=false;
	private geometrySetBlocked=false;
	private geometryNotifyBlocked=false;
	private bgImageBlocked=false;
	private mountedHost?:TerminalPreferencesDialogHost;
	private release?:()=>void;
	private finalized=false;

	private bind(property:string,target:GObject,targetProperty:string,flags:number,toTarget?:BindingTransform,toSource?:BindingTransform):void{
		this.bindings.push({property,target:targetProperty,flags,widget:target});
		this.gBindings.push(bindProperty(this.preferences,property,target,targetProperty,flags,toTarget,toSource));
	}
	private watch(property:string,callback:()=>void):number{
		const id=this.preferences.connect('notify::'+property,callback);
		this.handlers.push(id);return id;
	}

	// terminal_preferences_dialog_init
	constructor(host:TerminalPreferencesDialogHost){
		// configure the dialog properties
		super({'icon-name':'org.xfce.terminal',resizable:false,'default-width':657,'default-height':715,title:'Terminal Preferences'});
		Object.assign(this.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
		this.host=host;
		// grab a reference on the preferences
		this.preferences=host.preferences;
		const u=G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE;
		// gtk_label_new_with_mnemonic and gtk_check_button_new_with_mnemonic
		const label=(text:string)=>new GtkLabel({label:text,'use-underline':true,xalign:0,visible:true});
		const check=(text:string,tooltip?:string)=>new GtkCheckButton({label:text,'use-underline':true,visible:true,...(tooltip?{'tooltip-text':tooltip}:{})});
		const combo=(items:string[])=>{const c=new GtkComboBoxText({visible:true});Object.assign(c.element.style,{minWidth:'0',maxWidth:'100%'});for(const t of items)c.appendText(t);return c;};
		const scale=(min:number,max:number,step:number)=>new GtkScale({min,max,step,digits:rangeDigits(step),'value-pos':'right',hexpand:true,visible:true});
		const spin=(min:number,max:number,step:number)=>new GtkSpinButton({lower:min,upper:max,step,digits:rangeDigits(step),halign:'start',visible:true});
		const color=()=>{const b=new GtkColorButton({halign:'start',visible:true});b.connect('choose-color',()=>this.chooseColor(b));return b;};
		let row=0,vbox:GtkBox,grid:GtkGrid,frame:GtkFrame;
		const section=(header:string)=>{({frame,grid}=this.newSection(vbox,header));row=0;};
		const page=(title:string,visible=true)=>{
			const tab=new GtkLabel({label:title,visible,'no-show-all':!visible});
			vbox=new GtkBox({orientation:'vertical','border-width':12,spacing:18,visible,'no-show-all':!visible});
			Object.assign(vbox.element.style,{minWidth:'0',minHeight:'0',overflowY:'auto',boxSizing:'border-box'});
			notebook.appendPage(vbox,tab);
			return tab;
		};

		// add the "Close" button
		const close=this.addButton('_Close',GTK_RESPONSE_CLOSE);
		close.setImage(new GtkImage({'icon-name':'window-close','icon-size':'button',visible:true}));
		// add the "Help" button
		const help=this.addButton('_Help',GTK_RESPONSE_HELP);
		help.setImage(new GtkImage({'icon-name':'help-browser','icon-size':'button',visible:true}));
		this.connect('response',(_d:unknown,response:unknown)=>this.onResponse(Number(response)));

		const notebook=new GtkNotebook({'border-width':6,'show-border':true,visible:true});
		notebook.addCssClass('frame');
		Object.assign(notebook.element.style,{minWidth:'0',minHeight:'0'});
		this.getContentArea().packStart(notebook,true,true,0);
		this.dropdownNotebook=notebook;

		/*
		 * General
		 */
		page('General');

		/* section: Title */
		section('Title');
		grid!.attach(label('_Initial title:'),0,row,1,1);
		let entry=new GtkEntry({hexpand:true,visible:true});
		this.bind('title-initial',entry,'text',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(entry,1,row,1,1);
		row++;
		let l=label('Dynamically-set title:');grid!.attach(l,0,row,1,1);
		let c=combo(['Replaces initial title','Goes before initial title','Goes after initial title',"Isn't displayed"]);
		this.bind('title-mode',c,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		c.setProperty('hexpand',true);grid!.attach(c,1,row,1,1);labelFor(l,c);

		/* section: Command */
		section('Command');
		let button:GtkWidget=check('_Run command as login shell','Select this option to force Terminal to run your shell'
			+' as a login shell when you open new terminals. See the'
			+' documentation of your shell for details about differences'
			+' between running it as interactive shell and running it as'
			+' login shell.');
		this.bind('command-login-shell',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,2,1);
		row++;
		button=check('_Run a custom command instead of my shell','Select this option to force Terminal to run a custom command'
			+' instead of your shell when you open new terminals');
		this.bind('run-custom-command',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,2,1);
		row++;
		l=label('Custom command:');grid!.attach(l,0,row,1,1);
		// it should not be reactive to input if run-custom-command is disabled
		this.bind('run-custom-command',l,'sensitive',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		entry=new GtkEntry({halign:'fill',hexpand:true,visible:true});
		this.bind('custom-command',entry,'text',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		// it should not be reactive to input if run-custom-command is disabled
		this.bind('run-custom-command',entry,'sensitive',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(entry,1,row,1,1);
		row++;
		button=check('_Working directory:','Select this option to make new terminals (tabs or windows) use custom'
			+' working directory. Otherwise, current working directory will be used.');
		this.bind('use-default-working-dir',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		button.setProperty('halign','start');grid!.attach(button,0,row,1,1);
		entry=new GtkEntry({halign:'fill',hexpand:true,visible:true});
		this.bind('default-working-dir',entry,'text',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		// it should not be reactive to input if use-default-working-dir is disabled
		this.bind('use-default-working-dir',entry,'sensitive',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(entry,1,row,1,1);

		/* section: Scrolling */
		section('Scrolling');
		button=check('_Scroll on output','This option controls whether the terminal will scroll down automatically'
			+' whenever new output is generated by the commands running inside the terminal.');
		this.bind('scrolling-on-output',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		button.setProperty('hexpand',true);grid!.attach(button,0,row,1,1);
		button=check('_Scroll on keystroke','Enables you to press any key on the keyboard to scroll down the terminal'
			+' to the command prompt.');
		this.bind('scrolling-on-keystroke',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		button.setProperty('hexpand',true);grid!.attach(button,1,row,1,1);
		// VTE 0.76.6 is newer than 0.69.90
		button=check('_Enable kinetic scrolling','This controls whether scrolling "coasts" to a stop when releasing a touchpad or touchscreen.');
		this.bind('kinetic-scrolling',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		button.setProperty('hexpand',true);grid!.attach(button,2,row,1,1);
		row++;
		l=label('Scrollbar is:');grid!.attach(l,0,row,1,1);
		c=combo(['Disabled','On the left side','On the right side']);
		this.bind('scrolling-bar',c,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		c.setProperty('hexpand',true);grid!.attach(c,1,row,2,1);labelFor(l,c);
		row++;
		grid!.attach(label('Scrollback:'),0,row,1,1);
		let sb=spin(0,1024*1024,1);
		this.bind('scrolling-lines',sb,'value',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE,undefined,transformDoubleToUint);
		this.bind('scrolling-unlimited',sb,'sensitive',G_BINDING_INVERT_BOOLEAN|G_BINDING_SYNC_CREATE);
		grid!.attach(sb,1,row,1,1);
		button=check('_Unlimited Scrollback','This controls whether the terminal will have no limits on scrollback.');
		this.bind('scrolling-unlimited',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,2,row,1,1);
		row++;
		button=check('_Enable overlay scrolling (Requires restart)','This controls whether scrollbar is drawn as an overlay (auto-hide) or not.');
		this.bind('overlay-scrolling',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		button.setProperty('hexpand',true);grid!.attach(button,0,row,3,1);

		/* section: Cursor */
		section('Cursor');
		l=label('Cursor shape:');grid!.attach(l,0,row,1,1);
		c=combo(['Block','I-Beam','Underline']);
		this.bind('misc-cursor-shape',c,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		c.setProperty('hexpand',true);grid!.attach(c,1,row,1,1);labelFor(l,c);
		button=check('Cursor blinks','This option controls whether the cursor will be blinking or not.');
		this.bind('misc-cursor-blinks',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		button.setProperty('halign','end');grid!.attach(button,2,row,1,1);

		/* section: Clipboard */
		section('Clipboard');
		button=check('Automatically copy selection to clipboard');
		this.bind('misc-copy-on-select',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,1,1);
		button=check('Show unsafe paste dialog','Show a dialog that allows one to edit text that is considered unsafe for pasting');
		this.bind('misc-show-unsafe-paste-dialog',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,1,row,1,1);

		/*
		 * Drop-down
		 */
		// shown only by terminal_preferences_dialog_new (show_drop_down)
		this.dropdownLabel=page('Drop-down',false);
		this.dropdownVbox=vbox!;

		/* section: Behavior */
		section('Behavior');
		button=check('_Keep window open when it loses focus');
		this.bind('dropdown-keep-open-default',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,1,1);
		row++;
		button=check('_Use app shortcut to focus the window',"If enabled, the app shortcut for 'xfce4-terminal --drop-down',"
			+' which normally opens and closes the window, will give it focus'
			+' if the option to keep the window open is checked.');
		this.bind('dropdown-toggle-focus',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		// visibility follows the binding, not gtk_widget_show_all
		button.setProperty('no-show-all',true);
		grid!.attach(button,0,row,1,1);
		this.bind('dropdown-keep-open-default',button,'visible',G_BINDING_SYNC_CREATE);
		row++;
		button=check('_Always keep window above');
		this.bind('dropdown-keep-above',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,1,1);
		// WINDOWING_IS_X11 () is FALSE on Broadway: no "_Show status icon in
		// notification area" row (see terminal_window_dropdown_set_property)

		/* section: Appearance & Animation */
		section('Appearance and Animation');
		const percentRow=(text:string,property:string,min:number,max:number,unit:string)=>{
			grid.attach(label(text),0,row,1,1);
			const s=scale(min,max,1);
			this.bind(property,s,'value',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE,undefined,transformDoubleToUint);
			grid.attach(s,1,row,1,1);
			grid.attach(new GtkLabel({label:unit,halign:'start',visible:true}),2,row,1,1);
			row++;
			return s;
		};
		percentRow('Width:','dropdown-width',10,100,'%');
		percentRow('Height:','dropdown-height',10,100,'%');
		percentRow('Opacity:','dropdown-opacity',0,100,'%');
		percentRow('Duration:','dropdown-animation-time',0,500,'ms');
		button=check('_Always show tabs');
		this.bind('dropdown-always-show-tabs',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,3,1);
		row++;
		button=check('_Show window borders');
		this.bind('dropdown-show-borders',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,3,1);

		/* section: Position */
		section('Position');
		const positionRow=(left:string,right:string,property:string,marks:boolean)=>{
			grid.attach(label(left),0,row,1,1);
			const s=scale(0,100,1);
			// gtk_scale_add_mark (0, 25, 50, 75, 100) at GTK_POS_BOTTOM, only
			// on the Left/Right scale as terminal-preferences-dialog.c does
			if(marks)for(const v of [0,25,50,75,100])s.addMark(v,'bottom');
			this.bind(property,s,'value',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE,undefined,transformDoubleToUint);
			grid.attach(s,1,row,1,1);
			grid.attach(new GtkLabel({label:right,'use-underline':true,halign:'start',visible:true}),2,row,1,1);
			row++;
		};
		positionRow('Left','Right','dropdown-position',true);
		positionRow('Up','Down','dropdown-position-vertical',false);
		button=check('_Move to monitor with pointer');
		this.bind('dropdown-move-to-active',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,3,1);

		/*
		 * Appearance
		 */
		page('Appearance');

		/* section: Font */
		section('Font');
		button=check('_Use system font','Enable this to use system-wide monospace font.');
		this.bind('font-use-system',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,1,1);
		const font=new GtkFontButton({'use-font':true,visible:true});
		this.bind('font-name',font,'font-name',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE,v=>typeof v==='string'?{value:v}:undefined);
		this.bind('font-use-system',font,'sensitive',G_BINDING_INVERT_BOOLEAN|G_BINDING_SYNC_CREATE);
		font.connect('choose-font',()=>this.chooseFont(font));
		grid!.attach(font,1,row,5,1);
		row++;
		button=check('_Allow bold text','Enable this to allow applications running inside the terminal windows to use bold font.');
		this.bind('font-allow-bold',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,6,1);
		row++;
		const blinkText="Controls whether text in the terminal is allowed to blink when '\\e[5m' escape codes are used.";
		l=new GtkLabel({label:'Text blinks:',xalign:0,'tooltip-text':blinkText,visible:true});
		grid!.attach(l,0,row,1,1);
		c=combo(['Never','When focused','When unfocused','Always']);
		this.bind('text-blink-mode',c,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		c.setProperty('hexpand',true);c.setProperty('tooltip-text',blinkText);
		grid!.attach(c,1,row,5,1);labelFor(l,c);
		row++;
		grid!.attach(label('Cell spacing:'),0,row,1,1);
		sb=spin(1.0,2.0,0.1);
		this.bind('cell-width-scale',sb,'value',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(sb,1,row,1,1);
		grid!.attach(label('x width'),2,row,1,1);
		sb=spin(1.0,2.0,0.1);
		this.bind('cell-height-scale',sb,'value',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(sb,3,row,1,1);
		grid!.attach(label('x height'),4,row,1,1);
		let reset=new GtkButton({label:'Reset',halign:'start',visible:true});
		reset.connect('clicked',()=>this.resetCellScale());
		grid!.attach(reset,5,row,1,1);

		/* section: Background */
		section('Background');
		const backgroundCombo=combo(['None (use solid color)','Background image','Transparent Background']);
		this.bind('background-mode',backgroundCombo,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		backgroundCombo.setProperty('hexpand',true);
		grid!.attach(backgroundCombo,0,row,2,1);
		row++;
		const backgroundGrid=grid!;
		const optionsGrid=(show:number)=>{
			const f=new GtkFrame({'border-width':0,'shadow-type':'none','no-show-all':true});
			grid=new GtkGrid({'column-spacing':12,'row-spacing':6,'margin-top':6,'margin-start':12,visible:true});
			f.add(grid);row=0;
			backgroundGrid.attach(f,0,1,1,1);
			this.gBindings.push(bindProperty(backgroundCombo,'active',f,'visible',G_BINDING_SYNC_CREATE,v=>({value:v===show})));
		};
		/* opacity options */
		optionsGrid(BACKGROUND_COMBO_SHOW_OPACITY_OPTIONS);
		grid!.attach(label('Opacity:'),0,row,1,1);
		let s=scale(0.0,1.0,0.01);
		this.bind('background-darkness',s,'value',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(s,1,row,1,1);
		/* image options */
		optionsGrid(BACKGROUND_COMBO_SHOW_IMAGE_OPTIONS);
		grid!.attach(label('File:'),0,row,1,1);
		this.fileChooser=new GtkFileChooserButton({title:'Select a Background Image',action:'open',visible:true});
		this.watch('background-image-file',()=>{if(!this.bgImageBlocked)this.backgroundNotify();});
		this.backgroundNotify();
		this.fileChooser.connect('file-set',()=>this.backgroundSet());
		this.fileChooser.connect('choose-file',()=>this.chooseBackground());
		// add file filters
		const all=new GtkFileFilter();
		all.setName('All Files');
		all.addPattern('*');
		this.fileChooser.addFilter(all);
		// add "Image Files" filter
		const images=new GtkFileFilter();
		images.setName('Image Files');
		images.addPixbufFormats();
		this.fileChooser.addFilter(images);
		this.fileChooser.setFilter(images);
		grid!.attach(this.fileChooser,1,row,1,1);
		row++;
		grid!.attach(label('Adjustment:'),0,row,1,1);
		c=combo(['Tiled','Centered','Scaled','Stretched','Filled']);
		this.bind('background-image-style',c,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		c.setProperty('hexpand',true);grid!.attach(c,1,row,1,1);
		row++;
		grid!.attach(label('Shading:'),0,row,1,1);
		s=scale(0.0,1.0,0.01);
		this.bind('background-image-shading',s,'value',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(s,1,row,1,1);

		/* section: Opening new windows */
		section('Opening New Windows');
		const windowCheck=(text:string,property:string,tooltip:string)=>{
			const b=check(text,tooltip);
			this.bind(property,b,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
			grid.attach(b,0,row,5,1);row++;
		};
		windowCheck('_Display menubar in new windows','misc-menubar-default','Enable this option to show menubars in newly created terminal windows.');
		windowCheck('_Display toolbar in new windows','misc-toolbar-default','Enable this option to show toolbar in newly created terminal windows.');
		windowCheck('_Display borders around new windows','misc-borders-default','Enable this option to show window decorations around newly created terminal windows.');
		windowCheck('_Maximize new windows','misc-maximize-default','Enable this option to maximize newly created terminal windows.');
		grid!.attach(label('Default geometry'),0,row,1,1);
		sb=spin(10,4000,1);
		this.bind('misc-maximize-default',sb,'sensitive',G_BINDING_INVERT_BOOLEAN|G_BINDING_SYNC_CREATE);
		sb.connect('value-changed',()=>{if(!this.geometrySetBlocked)this.geometryChanged();});
		grid!.attach(sb,1,row,1,1);
		this.geometryButton[GEOMETRY_COLUMN]=sb;
		grid!.attach(label('columns'),2,row,1,1);
		sb=spin(10,3000,1);
		this.bind('misc-maximize-default',sb,'sensitive',G_BINDING_INVERT_BOOLEAN|G_BINDING_SYNC_CREATE);
		sb.connect('value-changed',()=>{if(!this.geometrySetBlocked)this.geometryChanged();});
		grid!.attach(sb,3,row,1,1);
		this.geometryButton[GEOMETRY_ROW]=sb;
		grid!.attach(label('rows'),4,row,1,1);
		this.watch('misc-default-geometry',()=>{if(!this.geometryNotifyBlocked)this.geometryNotify();});
		this.geometryNotify();

		/* section: Tabs */
		section('Tabs');
		grid!.attach(label('Reset tab activity indicator after'),0,row,1,1);
		sb=spin(0,30,1);
		this.bind('tab-activity-timeout',sb,'value',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE,undefined,transformDoubleToUint);
		grid!.attach(sb,1,row,1,1);
		grid!.attach(label('seconds'),2,row,1,1);
		row++;
		button=check('_Use custom styling to make tabs slim (restart required)');
		this.bind('misc-slim-tabs',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,3,1);

		/*
		 * Colors
		 */
		page('Colors');

		/* section: General */
		section('General');
		const colorCell=(text:string,property:string,column:number)=>{
			grid.attach(new GtkLabel({label:text,visible:true}),column,row,1,1);
			const b=color();
			this.bind(property,b,'rgba',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE,...colorBinding);
			this.bind('color-use-theme',b,'sensitive',G_BINDING_INVERT_BOOLEAN|G_BINDING_SYNC_CREATE);
			grid.attach(b,column+1,row,1,1);
		};
		colorCell('Text Color:','color-foreground',0);
		colorCell('Background Color:','color-background',2);
		colorCell('Tab activity color:','tab-activity-color',4);
		row++;
		button=check('_Use system theme colors for text and background');
		this.bind('color-use-theme',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,6,1);
		row++;
		button=check('_Vary the background color for each tab','The random color is based on the selected background color, keeping the same brightness.');
		this.bind('color-background-vary',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,6,1);
		// vte_get_feature_flags () of VTE 0.76.6 never has
		// VTE_FEATURE_FLAG_SIXEL: no "_Enable sixel graphics" row

		/* section: Custom colors */
		section('Custom Colors');
		const customRow=(text:string,useDefault:string,tooltip:string,colors:string[])=>{
			const b=check(text,tooltip);
			this.bind(useDefault,b,'active',G_BINDING_INVERT_BOOLEAN|G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
			grid.attach(b,0,row,1,1);
			colors.forEach((property,i)=>{
				const cb=color();
				this.bind(useDefault,cb,'sensitive',G_BINDING_INVERT_BOOLEAN|G_BINDING_SYNC_CREATE);
				this.bind(property,cb,'rgba',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE,...colorBinding);
				grid.attach(cb,1+i,row,1,1);
			});
			row++;
		};
		customRow('_Cursor color:','color-cursor-use-default','Enable this option to set custom text and background colors for cursor.'
			+' If disabled the background and text colors will be reversed.',['color-cursor-foreground','color-cursor']);
		customRow('_Text selection color:','color-selection-use-default','Enable this option to set custom text and background colors for cursor.'
			+' If disabled the background and text colors will be reversed.',['color-selection','color-selection-background']);
		customRow('_Bold selection color:','color-bold-use-default','Enable this option to set a custom bold color. If disabled the text color will be used.',['color-bold']);

		/* section: Palette */
		section('Palette');
		for(let i=0;i<N_PALETTE_BUTTONS;i++){
			row=Math.trunc(i/(N_PALETTE_BUTTONS/2));
			const b=color();
			b.connect('color-set',()=>{if(!this.paletteSetBlocked)this.paletteChanged();});
			grid!.attach(b,i%(N_PALETTE_BUTTONS/2),row,1,1);
			this.paletteButton[i]=b;
		}
		this.watch('color-palette',()=>{if(!this.paletteNotifyBlocked)this.paletteNotify();});
		this.paletteNotify();
		row++;
		button=check('_Show bold text in bright colors:',"Enable this option to allow escape sequences such as '\\e[1;35m' to switch text "
			+'bright colors in addition to bold. If disabled, text color will remain intact.');
		this.bind('color-bold-is-bright',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,8,1);

		/* section: Presets */
		section('Presets');
		// the schemes are guest files: the frame stays hidden until
		// terminal_preferences_dialog_presets_load finds one
		const presetsFrame=frame!;
		presetsFrame.setProperty('no-show-all',true);presetsFrame.hide();
		const presets=new GtkComboBox({'text-column':PRESET_COLUMN_TITLE,halign:'start','no-show-all':true});
		this.presetsCombo=presets;
		grid!.attach(presets,0,row,1,1);
		void this.presetsLoad(presets).then(()=>{
			if(this.finalized)return;
			if(this.nPresets===0)presetsFrame.hide();
			else{presets.show();presetsFrame.setProperty('no-show-all',false);presetsFrame.show();}
		},error=>console.warn('xfce4-terminal: colorschemes:',error));

		/*
		 * Compatibility
		 */
		page('Compatibility');
		section('Compatibility');
		const infobar=new GtkInfoBar({'border-width':1,'message-type':'warning',visible:true});
		infobar.getContentArea().add(new GtkLabel({label:'These options may cause some applications to behave incorrectly.\n'
			+'They are only here to allow you to work around certain applications\n'
			+'and operating systems that expect different terminal behavior.','use-markup':true,wrap:true,visible:true}));
		grid!.attach(infobar,0,row,2,1);
		row++;
		const bindingRow=(text:string,property:string,items:string[])=>{
			const lb=label(text);grid.attach(lb,0,row,1,1);
			const cb=combo(items);
			if(property==='binding-ambiguous-width')cb.setProperty('active',0);
			this.bind(property,cb,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
			cb.setProperty('hexpand',true);grid.attach(cb,1,row,1,1);labelFor(lb,cb);
			row++;
		};
		const erase=['Auto-detect','ASCII Del','Escape sequence','Control-H','Erase TTY'];
		bindingRow('Backspace key generates:','binding-backspace',erase);
		bindingRow('Delete key generates:','binding-delete',erase);
		bindingRow('Ambiguous-width characters:','binding-ambiguous-width',['Narrow','Wide']);
		reset=new GtkButton({label:'Reset compatibility options to defaults',visible:true});
		reset.connect('clicked',()=>this.resetCompatibilityOptions());
		grid!.attach(reset,0,row,2,1);

		/*
		 * Advanced
		 */
		page('Advanced');

		/* section: Double Click */
		section('Double Click');
		const wordCharsLabel=label('Consider the following characters part of a word when double clicking:');
		wordCharsLabel.setProperty('wrap',true);
		grid!.attach(wordCharsLabel,0,row,1,1);
		row++;
		entry=new GtkEntry({hexpand:true,visible:true});
		this.bind('word-chars',entry,'text',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(entry,0,row,1,1);
		reset=new GtkButton({label:'Reset',visible:true});
		reset.connect('clicked',()=>this.resetDoubleClickSelect());
		grid!.attach(reset,1,row,1,1);

		/* section: Encoding */
		section('Encoding');
		l=label('Default character encoding');grid!.attach(l,0,row,1,1);
		// terminal_encoding_model_new: a GtkComboBox over the GtkTreeStore of
		// charset groups (non-leaf rows) and their charsets
		const encoding=new GtkComboBox({'text-column':ENCODING_COLUMN_TITLE,hexpand:true,visible:true});
		const [encodingStore,currentIter]=buildEncodingStore(this.preferences.get('encoding') as string|null,host.defaultCharset);
		encoding.setModel(encodingStore);
		encoding.setActiveIter(currentIter);
		encoding.connect('changed',()=>this.encodingChanged(encoding,encodingStore));
		grid!.attach(encoding,1,row,1,1);labelFor(l,encoding);
		this.encodingCombo=encoding;

		/* section: Shortcuts */
		section('Shortcuts');
		button=check('_Disable all menu access keys (such as Alt + f)');
		this.bind('shortcuts-no-mnemonics',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,1,1);
		row++;
		button=check('_Disable menu shortcut key (F10 by default)');
		this.bind('shortcuts-no-menukey',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,1,1);

		/* section: Misc */
		section('Misc');
		const miscCheck=(text:string,property:string,tooltip?:string)=>{
			const b=check(text,tooltip);
			this.bind(property,b,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
			grid.attach(b,0,row,2,1);row++;
			return b;
		};
		miscCheck('_Use middle mouse click to close tabs','misc-tab-close-middle-click');
		miscCheck('Underline urls on mouseover','misc-highlight-urls');
		button=check('_Use middle mouse click to open urls');
		this.bind('misc-middle-click-opens-uri',button,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		button.setProperty('no-show-all',true);
		this.bind('misc-highlight-urls',button,'visible',G_BINDING_DEFAULT|G_BINDING_SYNC_CREATE);
		grid!.attach(button,0,row,2,1);
		row++;
		miscCheck('Enable OSC 8 Hyperlinks','misc-hyperlinks-enabled',"These are the links displayed when you run the 'ls --hyperlink' command, or by any other means using the OSC 8 escape sequence.");
		miscCheck('_Auto-hide mouse pointer','misc-mouse-autohide');
		miscCheck('_Open new tab to the right of the active tab','misc-new-tab-adjacent');
		miscCheck('_Audible bell','misc-bell');
		miscCheck('_Visual bell','misc-bell-urgent');
		l=label('Right click action:');grid!.attach(l,0,row,1,1);
		c=combo(['Context Menu','Paste clipboard','Paste selection']);
		this.bind('misc-right-click-action',c,'active',G_BINDING_BIDIRECTIONAL|G_BINDING_SYNC_CREATE);
		c.setProperty('hexpand',true);grid!.attach(c,1,row,1,1);labelFor(l,c);

		/*
		 * Shortcuts
		 */
		page('Shortcuts');
		frame=new GtkFrame({'border-width':0,'shadow-type':'in',visible:true});
		vbox!.packStart(frame,false,true,0);
		// xfce_shortcuts_editor_new (7, "Window", window entries, "Terminal",
		// widget entries): the host carries the sections, the accel map over
		// the terminal GtkAccelMap and ViewContext.keyboardGrab
		const shortcuts=host.shortcuts;
		if(shortcuts){
			const editor=new XfceShortcutsEditor(shortcuts.sections.map(s=>({sectionName:s.name,entries:s.entries.map(e=>({accelPath:e.path,menuItemLabelText:e.label,defaultAccelerator:e.defaultAccel,hasCallback:e.hasCallback??true}))})),shortcuts.accelMap,{mountTransient:host.mountTransient,keyboardGrab:shortcuts.keyboardGrab});
			editor.show();frame.add(editor);
		}
	}

	// terminal_preferences_dialog_new_section
	private newSection(vbox:GtkBox,header:string):{frame:GtkFrame;grid:GtkGrid}{
		const frame=new GtkFrame({'border-width':0,'shadow-type':'none',visible:true});
		vbox.packStart(frame,false,true,0);
		// For bold text
		const label=new GtkLabel({visible:true});
		label.setMarkup('<b>'+header.replace(/&/g,'&amp;').replace(/</g,'&lt;')+'</b>');
		frame.setLabelWidget(label);
		const grid=new GtkGrid({'column-spacing':12,'row-spacing':6,'margin-top':6,'margin-start':12,visible:true});
		Object.assign(grid.element.style,{minWidth:'0',maxWidth:'100%',boxSizing:'border-box'});
		frame.add(grid);
		return {frame,grid};
	}

	// terminal_preferences_dialog_background_notify
	private backgroundNotify():void{
		const buttonFile=this.fileChooser.getFilename()??null;
		const propFile=this.preferences.get('background-image-file') as string|null;
		// gtk_file_chooser_set_filename (NULL) is a g_return_if_fail no-op
		if(buttonFile!==propFile&&propFile!=null)this.fileChooser.setFilename(propFile);
	}
	// terminal_preferences_dialog_background_set
	private backgroundSet():void{
		const filename=this.fileChooser.getFilename()??null;
		this.bgImageBlocked=true;
		try{this.preferences.set('background-image-file',filename);}finally{this.bgImageBlocked=false;}
	}
	// GtkFileChooserButton opening its GtkFileChooserDialog
	private chooseBackground():void{
		const dialog=new GtkFileChooserDialog({title:String(this.fileChooser.getProperty('title')),action:'open',modal:true});
		this.fileChooser.attachDialog(dialog);
		dialog.connect('folder-requested',(_d:unknown,path:unknown,generation:unknown)=>{
			this.host.listDirectory(String(path)).then(entries=>dialog.setDirectory(String(path),entries,Number(generation)),
				error=>console.warn('xfce4-terminal: file chooser:',error));
		});
		const current=this.fileChooser.getFilename();
		const folder=current?current.slice(0,current.lastIndexOf('/'))||'/':this.host.env.HOME??'/';
		this.runChild(dialog,response=>{
			const file=response===GTK_RESPONSE_ACCEPT?dialog.getFilename():undefined;
			if(file)this.fileChooser.chooseFile(file);
		});
		dialog.requestFolder(folder);
	}
	// GtkFontButton opening its GtkFontChooserDialog
	private chooseFont(button:GtkFontButton):void{
		const list=this.host.listFonts;
		if(!list){console.warn('xfce4-terminal: no guest font catalog (list-fonts) for the font chooser');return;}
		const dialog=new GtkFontChooserDialog({title:String(button.getProperty('title'))});
		// monospace_filter: gtk_font_chooser_set_filter_func keeps only the
		// families pango_font_family_is_monospace accepts (FontFamily.monospace)
		list().then(families=>dialog.setFonts(families.filter(f=>f.monospace)),error=>console.warn('xfce4-terminal: font chooser:',error));
		this.runChild(dialog,response=>{
			const name=response===GTK_RESPONSE_ACCEPT?dialog.getFont():undefined;
			if(name)button.chooseFont(name);
		});
	}
	// GtkColorButton opening its GtkColorChooserDialog
	private chooseColor(button:GtkColorButton):void{
		const choose=this.host.chooseColor;
		if(!choose){console.warn('xfce4-terminal: vgtk has no GtkColorChooserDialog');return;}
		choose(this,String(button.getProperty('title')),button.getRgba(),button.getUseAlpha()).then(rgba=>{
			if(rgba)button.chooseRgba(rgba);
		},error=>console.warn('xfce4-terminal: color chooser:',error));
	}
	private runChild(dialog:GtkDialog,done:(response:number)=>void):void{
		const mount=this.mountedHost?.mountTransient;
		if(!mount){dialog.destroy();throw Error('Terminal preferences: no mountTransient for the chooser');}
		let release:(()=>void)|undefined,finished=false;
		const finish=(response:number)=>{if(finished)return;finished=true;release?.();dialog.destroy();done(response);};
		dialog.connect('response',(_d:unknown,r:unknown)=>finish(Number(r)));
		dialog.connect('destroy',()=>finish(-4));
		release=mount(dialog);
		dialog.present();
	}

	// terminal_preferences_dialog_geometry_notify
	private geometryNotify():void{
		const split=geometrySplit(this.preferences.get('misc-default-geometry') as string|null);
		if(!split)return;
		// apply values to buttons; setting the value should not trigger an update in the preference
		for(let i=0;i<N_GEOMETRY_BUTTONS;i++){
			const v=split[i];if(v===undefined)continue;
			this.geometrySetBlocked=true;
			try{this.geometryButton[i].setValue(v);}finally{this.geometrySetBlocked=false;}
		}
	}
	// terminal_preferences_dialog_geometry_changed
	private geometryChanged():void{
		const cols=this.geometryButton[GEOMETRY_COLUMN].getValueAsInt();
		const rows=this.geometryButton[GEOMETRY_ROW].getValueAsInt();
		// setting the property should not trigger an update on the buttons
		this.geometryNotifyBlocked=true;
		try{this.preferences.set('misc-default-geometry',cols+'x'+rows);}finally{this.geometryNotifyBlocked=false;}
	}
	// terminal_preferences_dialog_palette_notify
	private paletteNotify():void{
		const colors=paletteSplit(this.preferences.get('color-palette') as string|null);
		if(!colors)return;
		colors.forEach((color,i)=>{
			// setting the color should not trigger an update in the preference
			this.paletteSetBlocked=true;
			try{if(color)this.paletteButton[i].setRgba(color);}finally{this.paletteSetBlocked=false;}
		});
	}
	// terminal_preferences_dialog_palette_changed
	private paletteChanged():void{
		const value=paletteJoin(this.paletteButton.map(b=>b.getRgba()));
		this.paletteNotifyBlocked=true;
		try{this.preferences.set('color-palette',value);}finally{this.paletteNotifyBlocked=false;}
	}
	// terminal_preferences_dialog_presets_changed
	private async presetsChanged(combo:GtkComboBox,store:GtkTreeStore):Promise<void>{
		const iter=combo.getActiveIter();
		if(!iter)return;
		// "Select Preset" and the separator have no path
		const path=store.get<string|null>(iter,PRESET_COLUMN_PATH)??null;
		if(path==null)return;
		let rc:XfceRc;
		// load file
		try{rc=xfceRcSimpleOpen(await this.host.readFile(path),xfceRcLocale(this.host.env));}catch{return;}
		for(const [name,value] of terminalPresetValues(rc)){
			if(!this.preferences.set(name,value))console.warn('Unable to convert scheme property "'+name+'"');
		}
	}
	// terminal_preferences_dialog_presets_load
	private async presetsLoad(combo:GtkComboBox):Promise<void>{
		const presets=await terminalPresetsLoad(this.host.env,path=>this.host.listDirectory(path),path=>this.host.readFile(path));
		if(this.finalized)return;
		// the schemes sorted by title, then "Select Preset" at 0 and a separator at 1
		const store=new GtkTreeStore(['string','boolean','string']);
		const first=store.append(['Select Preset',false,null]);
		store.append([null,true,null]);
		for(const preset of presets)store.append([preset.title,false,preset.path]);
		combo.setModel(store);
		combo.setActiveIter(first);
		combo.setRowSeparatorFunc((model,iter)=>model.get<boolean>(iter,PRESET_COLUMN_IS_SEPARATOR)===true);
		combo.connect('changed',()=>void this.presetsChanged(combo,store));
		this.nPresets=presets.length;
	}
	// terminal_preferences_dialog_reset_properties
	private resetProperties(properties:readonly string[]):void{
		for(const name of properties){const value=preferenceDefault(name);if(value!==undefined)this.preferences.set(name,value);}
	}
	// terminal_preferences_dialog_reset_cell_scale
	resetCellScale():void{this.resetProperties(['cell-width-scale','cell-height-scale']);}
	// terminal_preferences_dialog_reset_compatibility_options
	resetCompatibilityOptions():void{this.resetProperties(['binding-backspace','binding-delete','binding-ambiguous-width']);}
	// terminal_preferences_dialog_reset_double_click_select
	resetDoubleClickSelect():void{this.resetProperties(['word-chars']);}
	// terminal_preferences_dialog_encoding_changed
	private encodingChanged(combo:GtkComboBox,store:GtkTreeStore):void{
		const iter=combo.getActiveIter();
		if(!iter)return;
		const isCharset=store.get<boolean>(iter,ENCODING_COLUMN_IS_CHARSET);
		const value=store.get<string|null>(iter,ENCODING_COLUMN_VALUE)??null;
		// select the child if a menu header is clicked
		if(value==null&&!isCharset){
			const children=store.getRows(iter);
			if(children.length)combo.setActiveIter(children[0]);
			return;
		}
		// save new default
		this.preferences.set('encoding',value);
	}

	// terminal_preferences_dialog_response
	private onResponse(response:number):void{
		if(response===GTK_RESPONSE_HELP){
			// open the preferences section of the user manual
			const host=this.mountedHost??this.host;
			void xfceDialogShowHelp(host,this,'xfce4-terminal','preferences',null,xfceRcLocale(this.host.env).locale,uri=>this.host.openUri(uri));
		}else{
			// close the preferences dialog
			this.destroy();
		}
	}

	// gtk_window_set_transient_for (window) + gtk_window_present from
	// terminal_window_action_prefs: one dialog, moved to the asking window
	presentFor(host:TerminalPreferencesDialogHost):void{
		if(this.mountedHost!==host||!this.release){
			this.release?.();this.release=undefined;
			const mount=host.mountTransient;
			if(!mount)throw Error('Terminal preferences need ViewContext.mountTransient');
			this.mountedHost=host;
			this.release=mount(this);
		}
		this.present();
	}

	// terminal_preferences_dialog_finalize
	override destroy():void{
		if(this.finalized)return;
		this.finalized=true;
		// disconnect signals
		for(const id of this.handlers.splice(0))this.preferences.disconnect(id);
		for(const b of this.gBindings.splice(0))b.unbind();
		if(singleton===this)singleton=undefined;
		const release=this.release;this.release=undefined;
		super.destroy();
		release?.();
	}
}

// terminal_gtk_label_set_a11y_relation: ATK_RELATION_LABEL_FOR as ARIA
let labelIds=0;
function labelFor(label:GtkLabel,widget:GtkWidget):void{
	label.element.id||=('vgtk-terminal-pref-label-'+(++labelIds));
	widget.element.setAttribute('aria-labelledby',label.element.id);
}

let singleton:TerminalPreferencesDialog|undefined;
// terminal_preferences_dialog_new: one dialog for the whole application
export function terminalPreferencesDialogNew(host:TerminalPreferencesDialogHost,showDropDown:boolean,dropDownMode:boolean):TerminalPreferencesDialog{
	singleton??=new TerminalPreferencesDialog(host);
	const dialog=singleton;
	dialog.dropdownLabel.setProperty('no-show-all',!showDropDown);
	dialog.dropdownVbox.setProperty('no-show-all',!showDropDown);
	dialog.dropdownLabel.setVisible(showDropDown);
	dialog.dropdownVbox.setVisible(showDropDown);
	if(dropDownMode)dialog.dropdownNotebook.setCurrentPage(1);
	return dialog;
}
