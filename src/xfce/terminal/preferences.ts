// xfce4-terminal 1.2.0 bcc92696 terminal/terminal-preferences.c, with the
// libxfce4util 4.21.0 xfce_resource_lookup / xfce_resource_save_location
// (xfce-resource.c) and the XfceRcSimple reader (xfce-rc-simple.c) that
// terminal_preferences_load_rc_file and terminal_app_accel_map_* use.
// Copyright (c) 2004-2007 os-cillation e.K., Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Skipped: terminal_preferences_class_init (the GParamSpecs are the
// generated preferences-data.ts), terminal_preferences_finalize
// (xfconf_shutdown is the platform's), transform_color_to_string and
// transform_string_to_color (no GdkRGBA property exists in bcc92696).
// Localized XfceRc entries (Key[de]=...) are dropped: the wasm program's
// rc->locale is the C locale, so xfce_rc_read_entry never returns them.
import {preferenceSchema} from './preferences-data.ts';
import {parseRGBA,asciiStrtod,type RGBA} from './options.ts';

export type PreferenceName=keyof typeof preferenceSchema;
export type PreferenceValue=string|boolean|number|null;
export const preferenceNames=Object.keys(preferenceSchema) as PreferenceName[];
type Spec=readonly ['string',string,string|null]|readonly ['boolean',string,boolean]|
	readonly ['enum',string,number,readonly string[]]|readonly ['uint'|'double',string,number,number,number];
export interface PreferenceChannel{
	getProperty<T=unknown>(path:string,fallback?:T):Promise<T|undefined>;
	setProperty(path:string,value:string|boolean|number,signature?:string):Promise<void>;
	connect(signal:string,callback:(channel:unknown,path:string,value:unknown)=>void):number;
	disconnect(id:number):void;
}
export interface PreferenceFiles {
	readFile(path:string):Promise<Uint8Array>;
	stat(path:string):Promise<{directory:boolean}>;
}
const spec=(name:PreferenceName):Spec=>preferenceSchema[name] as Spec;
export const TERMINALRC='xfce4/terminal/terminalrc',TERMINALRC_OLD='Terminal/terminalrc';

// --- xfce-resource.c, XFCE_RESOURCE_CONFIG only ---

// _res_init: XDG_CONFIG_HOME (~/.config), then XDG_CONFIG_DIRS (/etc/xdg)
// and SYSCONFDIR "/xdg", duplicates removed
export function resourceConfigDirs(env:Readonly<Record<string,string>>):string[] {
	const home=env.HOME??'/';
	const dirs=[env.XDG_CONFIG_HOME??home+'/.config',...(env.XDG_CONFIG_DIRS??'/etc/xdg').split(':').filter(Boolean),'/etc/xdg'];
	return dirs.filter((d,i)=>dirs.indexOf(d)===i);
}
const buildFilename=(dir:string,rel:string)=>(dir.replace(/\/+$/,'')+'/'+rel.replace(/^\/+/,'')).replace(/\/{2,}/g,'/');
// xfce_resource_lookup: the first G_FILE_TEST_IS_REGULAR match
export async function resourceLookup(fs:PreferenceFiles,env:Readonly<Record<string,string>>,relpath:string):Promise<string|null> {
	for(const dir of resourceConfigDirs(env)){
		const path=buildFilename(dir,relpath);
		try{if(!(await fs.stat(path)).directory)return path;}catch{}
	}
	return null;
}
// xfce_resource_save_location (create is done by the writer, xfce_mkdirhier)
export function resourceSaveLocation(env:Readonly<Record<string,string>>,relpath:string):string {
	return buildFilename(resourceConfigDirs(env)[0],relpath);
}

// --- xfce-rc-simple.c ---

const space=(c:string|undefined)=>c===' '||c==='\t'||c==='\n'||c==='\v'||c==='\f'||c==='\r';
// simple_parse_line
export function rcParseLine(line:string):{section:string}|{key:string;value:string;locale:string|null}|null {
	let p=0;
	while(space(line[p]))p++;
	if(p>=line.length||line[p]==='#')return null;
	if(line[p]==='['){
		const q=line.lastIndexOf(']');
		return q>p?{section:line.slice(p+1,q)}:null;
	}
	let q=line.indexOf('=',p+1);
	if(q<0)return null;
	let r=q+1,key:string,locale:string|null=null;
	for(--q;space(line[q]);--q);
	// a one character key is rejected (q == p)
	if(q===p)return null;
	if(line[q]===']'){
		let s=q-1;
		for(;line[s]!=='['&&s>p;--s);
		if(line[s]!=='[')return null;
		key=line.slice(p,s);locale=line.slice(s+1,q);
		if(!key||!locale)return null;
	}else key=line.slice(p,q+1);
	while(space(line[r]))r++;
	let end=line.length;
	// "\ " at the end of the string is not removed
	while(end>r&&(space(line[end-1])&&line[end-2]!=='\\'||line[end-1]==='\r'))end--;
	const raw=line.slice(r,end);let value='';
	for(let i=0;i<raw.length;){
		if(raw[i]==='\\'){
			const n=raw[i+1];
			value+=n===' '?' ':n==='n'?'\n':n==='t'?'\t':n==='r'?'\r':n==='\\'?'\\':'\\'+(n??'');
			i+=2;
		}else value+=raw[i++];
	}
	return {key,value,locale};
}
// _xfce_rc_simple_parse: groups by name, the last value of a key wins
export function rcParse(text:string):Map<string|null,Map<string,string>> {
	const groups=new Map<string|null,Map<string,string>>([[null,new Map()]]);
	let group=groups.get(null)!;
	for(const line of text.split(/(?<=\n)/)){
		const parsed=rcParseLine(line);
		if(!parsed)continue;
		if('section' in parsed){
			let g=groups.get(parsed.section);
			if(!g)groups.set(parsed.section,g=new Map());
			group=g;continue;
		}
		if(parsed.locale===null)group.set(parsed.key,parsed.value);
	}
	return groups;
}

// --- GValue transforms registered in terminal_preferences_class_init ---

// strtoul (s, NULL, 10) with the wasm32 32-bit unsigned long
function strtoul10(s:string):number {
	const m=/^[ \t\n\v\f\r]*([+-]?)(\d+)/.exec(s);
	if(!m)return 0;
	const v=BigInt(m[2]);
	if(v>0xffffffffn)return 0xffffffff;
	return Number(m[1]==='-'?(-v)&0xffffffffn:v);
}
// transform_string_to_double: strtod, then g_ascii_strtod when it stops early
function stringToDouble(s:string):number {return asciiStrtod(s).value;}
export function defaultPreference(name:PreferenceName):PreferenceValue{return spec(name)[2];}
// the value terminal_preferences_get_property returns for a stored xfconf value
export function transformPreference(name:PreferenceName,raw:unknown):PreferenceValue {
	const s=spec(name);
	if(raw===undefined||raw===null)return s[2];
	switch(s[0]){
		case 'string':return typeof raw==='string'?raw:typeof raw==='boolean'?(raw?'TRUE':'FALSE'):typeof raw==='number'?String(raw):s[2];
		// transform_string_to_boolean
		case 'boolean':return typeof raw==='string'?raw!=='FALSE':Boolean(raw);
		// transform_string_to_enum: an unknown name is the first value
		case 'enum':return typeof raw==='string'?Math.max(0,s[3].indexOf(raw)):typeof raw==='number'?Math.trunc(raw):0;
		case 'uint':return typeof raw==='string'?strtoul10(raw):typeof raw==='number'?raw>>>0:0;
		case 'double':return typeof raw==='string'?stringToDouble(raw):typeof raw==='number'?raw:0;
	}
}

export class TerminalPreferences {
	private readonly handlers=new Set<(name:PreferenceName)=>void>();
	private signal?:number;
	private frozen:Set<PreferenceName>|null=null;
	readonly channel?:PreferenceChannel;
	// terminal_preferences_init: without a channel every get is the default
	constructor(channel?:PreferenceChannel){
		this.channel=channel;
		if(channel)this.signal=channel.connect('property-changed',(_,path)=>this.propChanged(path));
	}
	// terminal_preferences_prop_changed
	private propChanged(path:string):void {
		const name=path.slice(1) as PreferenceName;
		if(Object.hasOwn(preferenceSchema,name))this.notify(name);
	}
	private notify(name:PreferenceName):void {
		if(this.frozen){this.frozen.add(name);return;}
		for(const f of [...this.handlers])f(name);
	}
	subscribe(handler:(name:PreferenceName)=>void):()=>void{
		this.handlers.add(handler);return ()=>this.handlers.delete(handler);
	}
	// terminal_preferences_get_property
	async get(name:PreferenceName):Promise<PreferenceValue>{
		if(!this.channel)return defaultPreference(name);
		return transformPreference(name,await this.channel.getProperty('/'+name));
	}
	// g_object_set_property validation, then terminal_preferences_set_property;
	// returns false when GLib would refuse the value
	async set(name:PreferenceName,value:PreferenceValue):Promise<boolean>{
		const s=spec(name);
		if(s[0]==='enum'){
			if(typeof value!=='number'||!Number.isInteger(value)||!s[3][value])return false;
			// enums are stored as their value name
			await this.channel?.setProperty('/'+name,s[3][value],'s');return true;
		}
		if(s[0]==='uint'||s[0]==='double'){
			if(typeof value!=='number'||!Number.isFinite(value)||value<s[3]||value>s[4]||s[0]==='uint'&&!Number.isInteger(value))return false;
			await this.channel?.setProperty('/'+name,value,s[0]==='uint'?'u':'d');return true;
		}
		if(s[0]==='boolean'&&typeof value==='boolean'){await this.channel?.setProperty('/'+name,value,'b');return true;}
		if(s[0]==='string'&&typeof value==='string'){await this.channel?.setProperty('/'+name,value,'s');return true;}
		return false;
	}
	// terminal_preferences_get_color
	async color(name:PreferenceName):Promise<RGBA|undefined>{const s=await this.get(name);return typeof s==='string'?parseRGBA(s):undefined;}
	async snapshot():Promise<Record<PreferenceName,PreferenceValue>>{
		return Object.fromEntries(await Promise.all(preferenceNames.map(async name=>[name,await this.get(name)]))) as Record<PreferenceName,PreferenceValue>;
	}
	// the part of terminal_preferences_init that migrates terminalrc when
	// the xfce4-terminal channel does not exist yet
	async init(listChannels:(()=>Promise<string[]>)|undefined,fs:PreferenceFiles,env:Readonly<Record<string,string>>):Promise<string|null>{
		if(!this.channel||!listChannels)return null;
		const channels=await listChannels();
		if(channels.includes('xfce4-terminal'))return null;
		return this.loadRcFile(fs,env);
	}
	// terminal_preferences_load_rc_file; returns the migrated file name
	async loadRcFile(fs:PreferenceFiles,env:Readonly<Record<string,string>>):Promise<string|null>{
		let migrateColors=false;
		let filename=await resourceLookup(fs,env,TERMINALRC);
		if(filename===null){
			// old location of the Terminal days
			filename=await resourceLookup(fs,env,TERMINALRC_OLD);
			migrateColors=true;
			if(filename===null)return null;
		}
		let text:string;
		try{text=new TextDecoder().decode(await fs.readFile(filename));}catch{return null;}
		const entries=rcParse(text).get('Configuration')??new Map<string,string>();
		this.frozen=new Set();
		try{
			for(const name of preferenceNames){
				const s=spec(name),string=entries.get(s[1]);
				if(string===undefined){this.notify(name);continue;}
				if(s[0]==='string'){await this.set(name,string);continue;}
				if(!await this.set(name,transformPreference(name,string)))console.warn('value "'+string+'" is invalid or out of range for property "'+name+'"');
			}
			// migrate the old terminal color properties into one string
			if(migrateColors){
				let array='',n=1;
				for(;n<=16;n++){
					const string=entries.get('ColorPalette'+n);
					if(string===undefined)break;
					array+=string;
					if(n!==16)array+=';';
				}
				if(n>=16)await this.set('color-palette',array);
			}
		}finally{
			const pending=this.frozen;this.frozen=null;
			for(const name of pending)this.notify(name);
		}
		console.info('Your Terminal settings have been migrated to Xfconf. The config file "'+filename+'" is not used anymore.');
		return filename;
	}
	dispose():void{if(this.signal!==undefined)this.channel?.disconnect(this.signal);this.signal=undefined;this.handlers.clear();}
}
