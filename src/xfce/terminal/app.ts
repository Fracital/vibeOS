// xfce4-terminal 1.2.0 bcc92696 terminal/terminal-app.c: TerminalApp, the
// process-wide owner of the windows, the accel map and the screens. The
// GtkAccelMap parts follow GTK 3.24 gtk/gtkaccelmap.c (gtk_accel_map_load_scanner,
// gtk_accel_map_save_fd, accel_map_print) and gtkaccelgroup.c
// (gtk_accelerator_parse, gtk_accelerator_name).
// Copyright (c) 2004-2007 os-cillation e.K., Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Skipped, with the reason:
// - terminal_app_save_yourself, the XfceSMClient connection in
//   terminal_app_process and the session "quit" handler: #ifdef ENABLE_X11,
//   which the wasm build does not define.
// - move_window_to_saved_workspace: its X11 ClientMessage is compiled out,
//   so --workspace only disconnects the handler.
// - terminal_app_find_display, terminal_app_find_screen and
//   terminal_app_find_screen_by_name: one GdkDisplay with one screen; the
//   drop-down display match always holds.
// - terminal_app_update_accels (gtk-menu-bar-accel) and
//   terminal_app_unset_urgent_bell (gtk_window_set_urgency_hint): GtkSettings
//   and the toplevel are page state; the view gets shortcuts-no-menukey
//   from 'preferences' / 'preference-changed'.
// - terminal_app_take_window's GtkWindowGroup: page state.
// - terminal_app_finalize: dispose () does its teardown.
import type {NativeViewOptions} from '../../vgtk/platform/nativePorts';
import type {FileSystem} from '../../vgtk/platform/types';
import {listGuestDirectory,guestPath,type FontFamily} from '../../vgtk/platform/choosers.ts';
import type {CloneValue,ProgramMessage} from '../../vgtk/shell';
import type {ScreenId,WindowId,WindowOpen,ScreenOpen,WorkerToView,ViewToWorker,TabRestore} from './protocol.ts';
import {parseWindowAttrs,newWindowAttr,newTabAttr,Visibility,TitleMode,type WindowAttr,type TabAttr} from './options.ts';
import {TerminalPreferences,preferenceNames,resourceLookup,resourceSaveLocation,resourceConfigDirs,rcParse,type PreferenceName,type PreferenceValue} from './preferences.ts';
import {TerminalScreen,type ScreenServices,type ScreenEvents} from './screen.ts';

export const PACKAGE_NAME='xfce4-terminal';
const ACCEL_MAP_PATH='xfce4/terminal/accels.scm';
// libxfce4ui xfce-dialogs.c
const HELP_RC='xfce4/help.rc';
// libxfce4util xfce-rc-simple.c simple_write_escaped
export function rcEscape(value:string):string {
	let out='',i=0;
	for(;value[i]===' ';i++)out+='\\ ';
	for(;i<value.length;i++){
		const c=value[i];
		if(c===' ')out+=/^[ \t\n\v\f\r]*$/.test(value.slice(i+1))?'\\ ':' ';
		else if(c==='\n')out+='\\n';
		else if(c==='\t')out+='\\t';
		else if(c==='\r')out+='\\r';
		else if(c==='\\')out+='\\\\';
		else out+=c;
	}
	return out;
}

// --- windows of this process ---

// One WM frame per TerminalWindow, backed by NativePortHost.openKeyedView.
export interface WindowHost {
	open(windowId:WindowId|string,options:NativeViewOptions):Promise<void>;
	send(windowId:WindowId|string,type:string,payload:CloneValue):void;
	close(windowId:WindowId|string):Promise<void>;
	// gtk_window_set_title on the WM frame (NativePortHost.setKeyedTitle)
	setTitle?(windowId:WindowId|string,title:string):Promise<void>;
}

export interface AppFiles {
	readFile(path:string):Promise<Uint8Array>;
	writeFile(path:string,data:Uint8Array):Promise<void>;
	mkdir(path:string,recursive?:boolean):Promise<void>;
	stat(path:string):Promise<{directory:boolean}>;
	readDir(path:string):Promise<string[]>;
}
export interface AppDependencies {
	windows:WindowHost;
	preferences:TerminalPreferences;
	files:AppFiles;
	env:Readonly<Record<string,string>>;
	screens:ScreenServices;
	// g_get_current_dir () of this process
	currentDir:string;
	openUri?(uri:string):Promise<void>;
	// g_spawn_async with G_SPAWN_SEARCH_PATH in this process's directory and environment
	spawnAsync?(argv:string[]):Promise<void>;
	// GtkFontChooser's pango_context_list_families on the guest fonts
	listFonts?():Promise<FontFamily[]>;
	// gtk_icon_theme_lookup_icon on the guest icon theme
	lookupIcon?(name:string,size:number,scale:number):Promise<{url:string;symbolic:boolean}|undefined>;
	// process values a window view cannot read: g_get_host_name,
	// setlocale (LC_MESSAGES, NULL) and xsettings /Gtk/MonospaceFontName
	windowProcess?():Promise<{hostName:string;locale:string|null;systemMonospaceFont:string|null}>;
	// time (NULL) and g_random_int () for the default window role
	now?():number;
	random?():number;
}

interface WindowRecord {
	id:WindowId;
	dropDown:boolean;
	screens:ScreenId[];
	focused:boolean;
	gridColumns:number;
	gridRows:number;
}

// --- gtk_accelerator_parse / gtk_accelerator_name (GTK 3.24) ---

const modifierNames:readonly [RegExp,string][]=[
	[/^<release>/i,'release'],[/^<primary>/i,'control'],[/^<control>/i,'control'],[/^<ctrl>/i,'control'],[/^<ctl>/i,'control'],
	[/^<shift>/i,'shift'],[/^<shft>/i,'shift'],[/^<mod1>/i,'mod1'],[/^<alt>/i,'mod1'],[/^<mod2>/i,'mod2'],[/^<mod3>/i,'mod3'],
	[/^<mod4>/i,'mod4'],[/^<mod5>/i,'mod5'],[/^<meta>/i,'meta'],[/^<hyper>/i,'hyper'],[/^<super>/i,'super'],
];
// the canonical gtk_accelerator_name text of a parsed accelerator, '' for
// key 0 (the keyval is kept as its name; single letters fold to lower case
// as gdk_keyval_to_lower does)
export function acceleratorNormalize(accelerator:string):string {
	const mods=new Set<string>();let rest=accelerator;
	while(rest.startsWith('<')){
		const m=modifierNames.find(([re])=>re.test(rest));
		if(m){mods.add(m[1]);rest=rest.replace(m[0],'');continue;}
		const end=rest.indexOf('>');
		// an unknown <...> token is skipped by gtk_accelerator_parse
		if(end<0)return '';
		rest=rest.slice(end+1);
	}
	if(!rest||!/^[A-Za-z0-9_]+$/.test(rest)&&[...rest].length!==1)return '';
	const key=/^[A-Z]$/.test(rest)?rest.toLowerCase():rest;
	const order:[string,string][]=[['release','<Release>'],['control','<Primary>'],['shift','<Shift>'],['mod1','<Alt>'],['mod2','<Mod2>'],
		['mod3','<Mod3>'],['mod4','<Mod4>'],['mod5','<Mod5>'],['meta','<Meta>'],['hyper','<Hyper>'],['super','<Super>']];
	return order.filter(([m])=>mods.has(m)).map(([,text])=>text).join('')+key;
}
// _gtk_accel_path_is_valid
export function accelPathIsValid(path:string):boolean {
	if(path[0]!=='<'||path[1]==='<'||path[1]==='>'||path.length<2)return false;
	const p=path.indexOf('>');
	return p>=0&&(p+1===path.length||path[p+1]==='/');
}
// g_strescape over the UTF-8 bytes
export function strescape(s:string):string {
	let out='';
	for(const b of new TextEncoder().encode(s)){
		const special:Record<number,string>={8:'\\b',12:'\\f',10:'\\n',13:'\\r',9:'\\t',11:'\\v',92:'\\\\',34:'\\"'};
		if(special[b])out+=special[b];
		else if(b<0x20||b>=0x7f)out+='\\'+b.toString(8).padStart(3,'0');
		else out+=String.fromCharCode(b);
	}
	return out;
}

// GScanner tokens of the accel map file: '(' ')' symbols and strings, with
// ';' to newline comments (cpair_comment_single ";\n")
type Token={kind:'char';value:string}|{kind:'string';value:string}|{kind:'symbol';value:string}|{kind:'eof'};
function scanAccelMap(text:string):Token[] {
	const tokens:Token[]=[];let i=0;
	const bytes:number[]=[];
	while(i<text.length){
		const c=text[i];
		if(c===' '||c==='\t'||c==='\n'||c==='\r'||c==='\f'||c==='\v'){i++;continue;}
		if(c===';'){while(i<text.length&&text[i]!=='\n')i++;continue;}
		if(c==='"'){
			// scan_string_dq: \\ \" \n \t \r \b \f and octal escapes
			let value='';i++;bytes.length=0;
			const flush=()=>{if(bytes.length){value+=new TextDecoder().decode(Uint8Array.from(bytes));bytes.length=0;}};
			let closed=false;
			while(i<text.length){
				const d=text[i++];
				if(d==='"'){closed=true;break;}
				if(d==='\\'){
					const e=text[i++];
					const simple:Record<string,string>={'\\':'\\','"':'"',n:'\n',t:'\t',r:'\r',b:'\b',f:'\f'};
					if(e!==undefined&&simple[e]!==undefined){flush();value+=simple[e];}
					else if(e!==undefined&&/[0-7]/.test(e)){
						let oct=e;
						while(oct.length<3&&/[0-7]/.test(text[i]??''))oct+=text[i++];
						bytes.push(parseInt(oct,8)&255);
					}else{flush();value+='\\'+(e??'');}
					continue;
				}
				flush();value+=d;
			}
			flush();
			if(!closed){tokens.push({kind:'eof'});return tokens;}
			tokens.push({kind:'string',value});continue;
		}
		if(c==="'"){
			const end=text.indexOf("'",i+1);
			if(end<0){tokens.push({kind:'eof'});return tokens;}
			tokens.push({kind:'string',value:text.slice(i+1,end)});i=end+1;continue;
		}
		if(/[A-Za-z_]/.test(c)){
			let j=i+1;while(j<text.length&&/[A-Za-z0-9_-]/.test(text[j]))j++;
			tokens.push({kind:'symbol',value:text.slice(i,j)});i=j;continue;
		}
		tokens.push({kind:'char',value:c});i++;
	}
	tokens.push({kind:'eof'});
	return tokens;
}
// gtk_accel_map_load_scanner: the (gtk_accel_path "path" "accel") statements
export function parseAccelMap(text:string):[string,string][] {
	const tokens=scanAccelMap(text),result:[string,string][]=[];let t=0;
	const next=()=>tokens[Math.min(t++,tokens.length-1)];
	const peek=()=>tokens[Math.min(t,tokens.length-1)];
	const isChar=(tok:Token,c:string)=>tok.kind==='char'&&tok.value===c;
	while(isChar(peek(),'(')){
		next();
		let token=next(),ok=false;
		// accel_map_parse_statement / accel_map_parse_accel_path
		if(token.kind==='symbol'&&token.value==='gtk_accel_path'){
			token=next();
			if(token.kind==='string'){
				const path=token.value;
				if(peek().kind==='string'){
					const accel=(next() as {value:string}).value;
					if(accelPathIsValid(path))result.push([path,accel]);
					token=next();
					ok=isChar(token,')');
				}else token=next();
			}
		}
		// skip the rest of a bad statement
		if(!ok){
			let level=1;
			if(isChar(token,')'))level--;
			if(isChar(token,'('))level++;
			while(peek().kind!=='eof'&&level>0){
				const tok=next();
				if(isChar(tok,'('))level++;
				else if(isChar(tok,')'))level--;
			}
		}
	}
	return result;
}

interface AccelEntry {std:string;accel:string;changed:boolean}
// the GtkAccelMap entries this process registered or loaded
export class AccelMap {
	readonly entries=new Map<string,AccelEntry>();
	// gtk_accel_map_add_entry
	addEntry(path:string,accel:string):void {
		if(!accelPathIsValid(path))return;
		const name=acceleratorNormalize(accel),entry=this.entries.get(path);
		if(!entry){this.entries.set(path,{std:name,accel:name,changed:false});return;}
		if(!entry.std&&name){
			entry.std=name;
			if(!entry.changed)entry.accel=name;
		}
	}
	// gtk_accel_map_change_entry (replace TRUE)
	changeEntry(path:string,accel:string):boolean {
		const entry=this.entries.get(path);
		if(!entry)return false;
		const name=acceleratorNormalize(accel);
		if(entry.accel===name)return true;
		entry.accel=name;entry.changed=true;
		return true;
	}
	// gtk_accel_map_load_scanner
	load(text:string):void {
		for(const [path,accel] of parseAccelMap(text)){this.addEntry(path,'');this.changeEntry(path,accel);}
	}
	// gtk_accel_map_save_fd; the entries come in registration order, where
	// GTK walks its GHashTable
	save(prgname:string|null):string {
		let out='; '+(prgname??'')+' GtkAccelMap rc-file         -*- scheme -*-\n; this file is an automated accelerator map dump\n;\n';
		for(const [path,entry] of this.entries){
			// accel_map_print: an entry still at its default is written commented out
			out+=(entry.accel!==entry.std?'':'; ')+'(gtk_accel_path "'+strescape(path)+'" "'+strescape(entry.accel)+'")\n';
		}
		return out;
	}
	map():Record<string,string>{return Object.fromEntries([...this.entries].map(([path,e])=>[path,e.accel]));}
}

// --- gtk_XParseGeometry (the non-X11 parse_geometry) ---
export const NoValue=0,XValue=1,YValue=2,WidthValue=4,HeightValue=8,XNegative=16,YNegative=32;
function readInt(s:string,i:number):{value:number;next:number} {
	let sign=1,result=0;
	if(s[i]==='+')i++;
	else if(s[i]==='-'){i++;sign=-1;}
	for(;s[i]>='0'&&s[i]<='9';i++)result=(result*10+(s.charCodeAt(i)-48))|0;
	return {value:sign*result,next:i};
}
export function parseGeometry(string:string|null):{mask:number;x:number;y:number;width:number;height:number} {
	const out={mask:NoValue,x:0,y:0,width:0,height:0};
	if(!string)return out;
	let i=string[0]==='='?1:0,mask=NoValue,w=0,h=0,x=0,y=0;
	const fail=()=>({...out,mask:0});
	if(string[i]!=='+'&&string[i]!=='-'&&string[i]!=='x'){
		const r=readInt(string,i);if(r.next===i)return fail();
		w=r.value>>>0;i=r.next;mask|=WidthValue;
	}
	if(string[i]==='x'||string[i]==='X'){
		i++;const r=readInt(string,i);if(r.next===i)return fail();
		h=r.value>>>0;i=r.next;mask|=HeightValue;
	}
	if(string[i]==='+'||string[i]==='-'){
		const negative=string[i]==='-';i++;
		const r=readInt(string,i);if(r.next===i)return fail();
		x=negative?-r.value:r.value;i=r.next;if(negative)mask|=XNegative;
		mask|=XValue;
		if(string[i]==='+'||string[i]==='-'){
			const neg=string[i]==='-';i++;
			const q=readInt(string,i);if(q.next===i)return fail();
			y=neg?-q.value:q.value;i=q.next;if(neg)mask|=YNegative;
			mask|=YValue;
		}
	}
	if(i!==string.length)return fail();
	return {mask,x:mask&XValue?x:0,y:mask&YValue?y:0,width:mask&WidthValue?w:0,height:mask&HeightValue?h:0};
}

const tabRestoreToAttr=(r:TabRestore):TabAttr=>({command:r.command?[...r.command]:null,directory:r.directory,title:r.title,initial_title:r.initialTitle,
	color_text:r.colorText,color_bg:r.colorBg,color_title:r.colorTitle,dynamic_title_mode:r.dynamicTitleMode as TitleMode,position:r.position,hold:r.hold,active:r.active});

export class TerminalApp {
	readonly preferences:TerminalPreferences;
	readonly accelMap=new AccelMap();
	// app->windows: newest first, as g_slist_prepend leaves it
	private readonly windows:WindowRecord[]=[];
	private readonly screens=new Map<ScreenId,TerminalScreen>();
	private nextWindow=1;
	private nextScreen=1;
	private accelLoaded=false;
	private accelLoad:Promise<void>;
	private accelSaveTimer?:ReturnType<typeof setTimeout>;
	private readonly unsubscribe:()=>void;
	private disposed=false;
	private readonly deps:AppDependencies;
	private readonly screenEvents:ScreenEvents;
	// terminal_app_init
	constructor(deps:AppDependencies){
		this.deps=deps;
		this.preferences=deps.preferences;
		this.unsubscribe=this.preferences.subscribe(name=>{void this.preferenceChanged(name);});
		this.screenEvents={
			ptyReady:(screen,pid,erase)=>this.sendScreen(screen,'screen-pty-ready',{screenId:screen.id,pid,...(erase===undefined?{}:{erase})}),
			data:(screen,bytes)=>this.sendScreen(screen,'screen-data',{screenId:screen.id,bytes}),
			childExited:(screen,status)=>this.sendScreen(screen,'screen-child-exit',{screenId:screen.id,status}),
			eof:screen=>this.sendScreen(screen,'screen-eof',{screenId:screen.id}),
			error:(screen,detail)=>this.sendScreen(screen,'screen-error',{screenId:screen.id,message:detail??''}),
		};
		// the accel map loads in a low priority idle, after the first windows exist
		this.accelLoad=new Promise<void>(resolve=>setTimeout(resolve,0)).then(()=>this.accelMapLoad()).then(()=>this.updateWindowsAccels());
	}
	get windowCount():number{return this.windows.length;}
	windowIds():WindowId[]{return this.windows.map(w=>w.id);}
	screen(id:ScreenId):TerminalScreen|undefined{return this.screens.get(id);}
	private send<K extends keyof WorkerToView>(windowId:WindowId|string,type:K,payload:WorkerToView[K]):void {
		if(!this.disposed)this.deps.windows.send(windowId,type,payload as unknown as CloneValue);
	}
	private sendScreen<K extends keyof WorkerToView>(screen:TerminalScreen,type:K,payload:WorkerToView[K]):void {this.send(screen.windowId,type,payload);}
	private async preferenceChanged(name:PreferenceName):Promise<void> {
		const value=await this.preferences.get(name);
		for(const w of this.windows)this.send(w.id,'preference-changed',{name,value});
	}
	// the xsettings /Gtk/MonospaceFontName value changed: every window reads
	// it at its next terminal_screen_update_font
	systemMonospaceFontChanged(value:string|null):void {
		for(const w of this.windows)this.send(w.id,'system-monospace-font',{value});
	}
	// terminal_app_update_windows_accels (terminal_window_update_goto_accels is the view's)
	private updateWindowsAccels():void {
		this.accelLoaded=true;
		const map=this.accelMap.map();
		for(const w of this.windows)this.send(w.id,'accels',{map});
	}
	// terminal_app_accel_map_save
	async accelMapSave():Promise<void> {
		this.accelSaveTimer=undefined;
		const path=resourceSaveLocation(this.deps.env,ACCEL_MAP_PATH);
		await this.deps.files.mkdir(path.slice(0,path.lastIndexOf('/')),true);
		await this.deps.files.writeFile(path,new TextEncoder().encode(this.accelMap.save(PACKAGE_NAME)));
	}
	// terminal_app_accel_map_changed: save 10 s after the last change
	private accelMapChanged():void {
		if(this.accelSaveTimer!==undefined)clearTimeout(this.accelSaveTimer);
		this.accelSaveTimer=setTimeout(()=>{void this.accelMapSave().catch(error=>console.warn('xfce4-terminal: accel map save failed',error));},10000);
		this.updateWindowsAccels();
	}
	// terminal_app_accel_map_load
	async accelMapLoad():Promise<void> {
		const path=await resourceLookup(this.deps.files,this.deps.env,ACCEL_MAP_PATH);
		if(path===null)return;
		let text:string;
		// gtk_accel_map_load: an unreadable file is ignored
		try{text=new TextDecoder().decode(await this.deps.files.readFile(path));}catch{return;}
		this.accelMap.load(text);
	}
	// terminal_app_load_accels: main () --preferences runs it at once
	async loadAccels():Promise<void>{await this.accelLoad;}
	// xfce_gtk_accel_map_add_entries for the view's action entries
	addAccelDefaults(entries:Readonly<Record<string,string>>):void {
		for(const [path,accel] of Object.entries(entries))this.accelMap.addEntry(path,accel);
		if(this.accelLoaded)this.updateWindowsAccels();
	}
	// terminal_app_take_window and terminal_app_create_window / _create_drop_down
	private async createWindow(open:Omit<WindowOpen,'windowId'>,grid:{columns:number;rows:number}):Promise<WindowRecord> {
		const id=this.nextWindow++;
		const record:WindowRecord={id,dropDown:open.dropDown,screens:[],focused:false,gridColumns:grid.columns,gridRows:grid.rows};
		this.windows.unshift(record);
		const icon=open.icon!==null&&!open.icon.startsWith('/')?open.icon:'org.xfce.terminal';
		let process:{hostName:string;locale:string|null;systemMonospaceFont:string|null}|undefined;
		let prefValues:Record<PreferenceName,PreferenceValue>;
		try{
			[,process,prefValues]=await Promise.all([
				this.deps.windows.open(id,{title:'Terminal',desktopId:'xfce4-terminal.desktop',iconName:icon,maximized:open.maximize,resizable:true}),
				this.deps.windowProcess?.()??Promise.resolve(undefined),
				this.preferences.snapshot(),
			]);
		// no fullscreen request: gdk_broadway_window_fullscreen is a no-op, so the
		// wasm terminal maps --fullscreen windows at their normal size; the view
		// keeps the GTK-side is_fullscreen state from WindowOpen.fullscreen
		}catch(error){
			this.windows.splice(this.windows.indexOf(record),1);
			throw error;
		}
		this.send(id,'window-open',{windowId:id,...open,env:{...this.deps.env},
			...(process?{hostName:process.hostName,locale:process.locale,systemMonospaceFont:process.systemMonospaceFont}:{})});
		this.send(id,'preferences',{values:prefValues as Record<string,CloneValue>});
		if(this.accelLoaded)this.send(id,'accels',{map:this.accelMap.map()});
		return record;
	}
	private defaultRole():string {
		const now=Math.floor((this.deps.now?.()??Date.now())/1000)>>>0;
		const random=(this.deps.random?.()??Math.floor(Math.random()*0x100000000))>>>0;
		return PACKAGE_NAME+'-'+now+'-'+random;
	}
	// terminal_screen_new, terminal_window_add and terminal_screen_launch_child
	// (the child starts on the view's first 'screen-size')
	private addScreen(window:WindowRecord,attr:TabAttr,columns:number,rows:number,position=-1):TerminalScreen {
		const screen=new TerminalScreen(this.nextScreen++,window.id,attr,this.deps.currentDir,this.deps.screens,this.screenEvents);
		this.screens.set(screen.id,screen);
		window.screens.push(screen.id);
		const open:ScreenOpen={screenId:screen.id,windowId:window.id,position,active:attr.active,title:attr.title,initialTitle:attr.initial_title,
			dynamicTitleMode:attr.dynamic_title_mode===TitleMode.Default?null:attr.dynamic_title_mode,workingDirectory:screen.workingDirectory,
			hold:attr.hold,colorText:attr.color_text,colorBg:attr.color_bg,colorTitle:attr.color_title,customCommand:attr.command,
			sessionId:screen.sessionId,columns,rows};
		this.send(window.id,'screen-open',open);
		return screen;
	}
	// terminal_app_open_window
	async openWindow(attr:WindowAttr):Promise<void> {
		let window:WindowRecord|undefined,reuseWindow=false;
		let width=80,height=24,mask=NoValue,x=0,y=0;
		if(attr.drop_down){
			// look for an existing drop-down window (one display: the screen always matches)
			const existing=this.windows.find(w=>w.dropDown);
			if(existing){
				const parametersOnce=await this.preferences.get('dropdown-parameters-once');
				if(attr.reuse_last_window&&!parametersOnce){window=existing;reuseWindow=true;}
				else{
					// toggle the state of the visible window
					this.send(existing.id,'window-dropdown-toggle',{windowId:existing.id,startupId:attr.startup_id,reuse:false});
					return;
				}
			}else{
				// the drop-down window can be maximized
				window=await this.createWindow(this.windowOpen(attr,attr.role,attr.maximize,false),{columns:width,rows:height});
			}
		}else if(attr.reuse_last_window&&this.windows.length){
			// open tabs in the existing window, the focused one if any (bug #13891)
			window=this.windows.find(w=>w.focused)??this.windows[0];
			reuseWindow=true;
		}
		if(!attr.drop_down){
			// try to apply the geometry to the window
			const [defaultGeometry,maximizeDefault]=await Promise.all([
				this.preferences.get('misc-default-geometry'),
				!window?this.preferences.get('misc-maximize-default'):Promise.resolve(false),
			]);
			let geometry=String(defaultGeometry??'');
			let g=parseGeometry(geometry);
			mask=g.mask;
			if(g.mask&WidthValue)width=g.width;
			if(g.mask&HeightValue)height=g.height;
			x=g.x;y=g.y;
			if(attr.geometry!==null){
				geometry=attr.geometry;
				g=parseGeometry(geometry);
				mask=g.mask;
				if(mask&WidthValue)width=g.width;
				if(mask&HeightValue)height=g.height;
				if(mask&XValue)x=g.x;
				if(mask&YValue)y=g.y;
			}
			if(!(mask&WidthValue)&&!(mask&XValue))console.warn('Invalid geometry string "'+geometry+'"');
			if(!window){
				window=await this.createWindow(this.windowOpen(attr,attr.role??this.defaultRole(),Boolean(maximizeDefault)||attr.maximize,attr.minimize),{columns:width,rows:height});
			}
		}
		if(!window)return;
		this.send(window.id,'window-scrollbar',{windowId:window.id,visibility:attr.scrollbar});
		// special handling for --active-tab when adding tabs to an existing window
		const existingTabs=window.screens.length;
		let activeTab=-1;
		attr.tabs.forEach((tab,i)=>{
			this.addScreen(window!,tab,width,height);
			if(tab.active)activeTab=i;
		});
		if(activeTab>-1)this.send(window.id,'window-current-page',{windowId:window.id,page:existingTabs+activeTab});
		if(attr.drop_down){
			this.send(window.id,'window-dropdown-toggle',{windowId:window.id,startupId:attr.startup_id,reuse:reuseWindow});
			return;
		}
		// save the window geometry to prevent overriding
		window.gridColumns=width;window.gridRows=height;
		const moved=(mask&XValue)!==0||(mask&YValue)!==0;
		this.send(window.id,'window-show',{windowId:window.id,columns:width,rows:height,x:moved?x:null,y:moved?y:null,
			xNegative:moved&&(mask&XNegative)!==0,yNegative:moved&&(mask&YNegative)!==0,present:reuseWindow});
	}
	private windowOpen(attr:WindowAttr,role:string|null,maximize:boolean,minimize:boolean):Omit<WindowOpen,'windowId'> {
		return {role,startupId:attr.drop_down?null:attr.startup_id,icon:attr.icon,fullscreen:attr.fullscreen,maximize,minimize,
			menubar:attr.menubar,toolbar:attr.toolbar,borders:attr.drop_down?Visibility.Default:attr.borders,scrollbar:attr.scrollbar,
			geometry:attr.geometry,font:attr.font,zoom:attr.zoom,dropDown:attr.drop_down,reuseLastWindow:false,activeTab:-1};
	}
	// terminal_app_process
	async process(argv:readonly string[]):Promise<void> {
		const attrs=parseWindowAttrs(argv,this.windows.length>0);
		for(const attr of attrs)await this.openWindow(attr);
	}
	// terminal_window_get_working_directory, for a view that did not resolve it
	private async windowWorkingDirectory(inheritFrom:ScreenId|null):Promise<string|null> {
		const useDefault=await this.preferences.get('use-default-working-dir');
		const defaultDir=await this.preferences.get('default-working-dir');
		if(useDefault&&typeof defaultDir==='string'&&defaultDir!=='')return defaultDir;
		const screen=inheritFrom===null?undefined:this.screens.get(inheritFrom);
		return screen?screen.getWorkingDirectory():null;
	}
	// terminal_app_new_window
	async newWindow(workingDirectory:string,source:{font?:string|null;zoom?:number;columns?:number;rows?:number}):Promise<void> {
		const attr=newWindowAttr();
		attr.tabs[0].directory=workingDirectory;
		if(source.font)attr.font=source.font;
		attr.zoom=source.zoom??attr.zoom;
		// inherit the parent geometry
		if(await this.preferences.get('misc-inherit-geometry')&&source.columns!==undefined&&source.rows!==undefined)
			attr.geometry=source.columns+'x'+source.rows;
		await this.openWindow(attr);
	}
	// terminal_app_new_window_with_terminal
	async newWindowWithTerminal(screenId:ScreenId,x:number,y:number,fromDropDown:boolean,columns:number,rows:number):Promise<void> {
		const screen=this.screens.get(screenId);
		if(!screen)return;
		const window=await this.createWindow({role:this.defaultRole(),startupId:null,icon:null,fullscreen:false,maximize:false,minimize:false,
			menubar:Visibility.Default,toolbar:Visibility.Default,borders:Visibility.Default,scrollbar:Visibility.Default,geometry:null,font:null,
			zoom:0,dropDown:false,reuseLastWindow:false,activeTab:-1},{columns,rows});
		let w=columns,h=rows;
		if(fromDropDown){
			// resize the new window to the default geometry
			const g=parseGeometry(String(await this.preferences.get('misc-default-geometry')??''));
			w=g.width;h=g.height;
		}
		this.moveScreen(screenId,window.id);
		this.send(window.id,'window-adopt-screen',{windowId:window.id,screenId,x,y,columns:w,rows:h});
	}
	private moveScreen(screenId:ScreenId,windowId:WindowId):void {
		const screen=this.screens.get(screenId),target=this.windows.find(w=>w.id===windowId);
		if(!screen||!target)return;
		const source=this.windows.find(w=>w.id===screen.windowId);
		if(source)source.screens=source.screens.filter(id=>id!==screenId);
		if(!target.screens.includes(screenId))target.screens.push(screenId);
		screen.windowId=windowId;
	}
	private async closeScreen(screenId:ScreenId):Promise<void> {
		const screen=this.screens.get(screenId);
		if(!screen)return;
		this.screens.delete(screenId);
		const window=this.windows.find(w=>w.id===screen.windowId);
		if(window)window.screens=window.screens.filter(id=>id!==screenId);
		await screen.close();
	}
	// terminal_app_window_destroyed: the WM frame is gone with its screens
	async windowDestroyed(windowId:WindowId):Promise<void> {
		const i=this.windows.findIndex(w=>w.id===windowId);
		if(i<0)return;
		const [window]=this.windows.splice(i,1);
		// the runtime ends the process when the last keyed view is gone (gtk_main_quit)
		await Promise.all(window.screens.map(id=>this.closeScreen(id)));
	}
	// the view messages of one window (or of the --preferences dialog view)
	async receive(windowId:WindowId|string,message:ProgramMessage):Promise<void> {
		if(this.disposed)return;
		const type=message.type as keyof ViewToWorker,p=message.payload as never;
		switch(type){
			case 'screen-size':{
				const s=p as ViewToWorker['screen-size'];
				if(![s.rows,s.columns,s.pixelWidth,s.pixelHeight].every(Number.isSafeInteger)||s.rows<1||s.columns<1||s.pixelWidth<0||s.pixelHeight<0)throw Error('Invalid VTE allocation');
				await this.screens.get(s.screenId)?.resize({rows:s.rows,columns:s.columns,pixelWidth:s.pixelWidth,pixelHeight:s.pixelHeight});
				return;
			}
			case 'screen-input':{
				const s=p as ViewToWorker['screen-input'];
				if(s.bytes instanceof Uint8Array)this.screens.get(s.screenId)?.write(s.bytes);
				return;
			}
			case 'screen-read-enabled':{const s=p as ViewToWorker['screen-read-enabled'];await this.screens.get(s.screenId)?.setReadEnabled(s.enabled===true);return;}
			case 'screen-moved':{const s=p as ViewToWorker['screen-moved'];this.moveScreen(s.screenId,s.windowId);return;}
			case 'screen-close':{const s=p as ViewToWorker['screen-close'];await this.closeScreen(s.screenId);return;}
			case 'screen-relaunch':{const s=p as ViewToWorker['screen-relaunch'];await this.screens.get(s.screenId)?.launchChild();return;}
			case 'screen-has-foreground-process':{
				const s=p as ViewToWorker['screen-has-foreground-process'];
				const foreground=await this.screens.get(s.screenId)?.hasForegroundProcess()??false;
				this.send(windowId,'screen-foreground-process',{screenId:s.screenId,request:s.request,foreground});
				return;
			}
			case 'screen-send-signal':{
				const s=p as ViewToWorker['screen-send-signal'];
				// g_return_if_fail: an invalid request is dropped; a failed kill () is ignored upstream
				await this.screens.get(s.screenId)?.sendSignal(s.signum).catch(()=>undefined);
				return;
			}
			case 'screen-get-working-directory':{
				const s=p as ViewToWorker['screen-get-working-directory'];
				const screen=this.screens.get(s.screenId);
				const path=screen?await screen.getWorkingDirectory(s.currentDirectory):null;
				this.send(windowId,'screen-working-directory',{screenId:s.screenId,request:s.request,path});
				return;
			}
			case 'new-tab':{
				const s=p as ViewToWorker['new-tab'];
				const window=this.windows.find(w=>w.id===s.windowId);
				if(!window)return;
				if(s.restore){
					// terminal_window_action_undo_close_tab
					this.addScreen(window,tabRestoreToAttr(s.restore.attr),s.restore.columns,s.restore.rows,s.restore.attr.position);
					return;
				}
				// terminal_window_action_new_tab: a default VTE grid, the window's working directory
				const attr=newTabAttr();
				attr.active=true;
				const directory=s.directory!==undefined?s.directory:await this.windowWorkingDirectory(s.inheritFrom);
				if(directory!==null)attr.directory=directory;
				this.addScreen(window,attr,80,24);
				return;
			}
			case 'new-window':{
				const s=p as ViewToWorker['new-window'];
				if(s.screen!==undefined){
					await this.newWindowWithTerminal(s.screen,s.x??-1,s.y??-1,s.fromDropDown===true,s.columns??80,s.rows??24);
					return;
				}
				// terminal_window_action_new_window emits only with a directory
				const directory=s.directory!==undefined?s.directory:await this.windowWorkingDirectory(s.inheritFrom);
				if(directory!==null)await this.newWindow(directory,s);
				return;
			}
			case 'window-closed':{const s=p as ViewToWorker['window-closed'];await this.windowDestroyed(s.windowId);return;}
			case 'window-focus':{
				const s=p as ViewToWorker['window-focus'];
				for(const w of this.windows)if(w.id===s.windowId)w.focused=s.focused===true;else if(s.focused)w.focused=false;
				return;
			}
			case 'preference-set':{
				const s=p as ViewToWorker['preference-set'];
				if(preferenceNames.includes(s.name as PreferenceName))await this.preferences.set(s.name as PreferenceName,s.value as PreferenceValue);
				return;
			}
			case 'accel-defaults':{const s=p as ViewToWorker['accel-defaults'];this.addAccelDefaults(s.entries);return;}
			case 'accel-changed':{
				const s=p as ViewToWorker['accel-changed'];
				if(!this.accelMap.entries.has(s.path))this.accelMap.addEntry(s.path,'');
				if(this.accelMap.changeEntry(s.path,s.accel))this.accelMapChanged();
				return;
			}
			case 'open-uri':{
				const s=p as ViewToWorker['open-uri'];
				await this.reply(windowId,s.request,async()=>{
					if(!this.deps.openUri)throw Error('No URI launcher in this session');
					await this.deps.openUri(s.uri);
				});
				return;
			}
			case 'open-folder':{
				const s=p as ViewToWorker['open-folder'];
				await this.reply(windowId,s.request,async()=>{
					if(typeof s.directory!=='string')throw Error('Invalid directory');
					if(!this.deps.spawnAsync)throw Error('Failed to execute child process "xdg-open" (No such file or directory)');
					// g_shell_quote and g_shell_parse_argv give back the directory as one argument
					await this.deps.spawnAsync(['xdg-open',s.directory]);
				});
				return;
			}
			case 'icon-lookup':{
				const s=p as ViewToWorker['icon-lookup'];
				await this.reply(windowId,s.request,async()=>{
					const lookup=this.deps.lookupIcon;if(!lookup)return [];
					const found=await Promise.all(s.names.map(async name=>{const icon=await lookup(name,s.size,s.scale,{gicon:true}).catch(()=>undefined);return icon?[name,icon.url,icon.symbolic]:null;}));
					return found.filter(Boolean) as CloneValue;
				});
				return;
			}
			case 'list-fonts':{
				const s=p as ViewToWorker['list-fonts'];
				await this.reply(windowId,s.request,async()=>{
					if(!this.deps.listFonts)throw Error('No guest font catalog in this session');
					return await this.deps.listFonts();
				});
				return;
			}
			case 'save-contents':{
				const s=p as ViewToWorker['save-contents'];
				await this.reply(windowId,s.request,()=>this.deps.files.writeFile(s.path,s.bytes));
				return;
			}
			case 'read-file':{const s=p as ViewToWorker['read-file'];await this.reply(windowId,s.request,()=>this.deps.files.readFile(s.path));return;}
			// GtkFileChooserDialog folders with GFileInfo type and content type
			case 'list-directory':{const s=p as ViewToWorker['list-directory'];await this.reply(windowId,s.request,()=>listGuestDirectory(this.deps.files as unknown as FileSystem,s.path));return;}
			// _gtk_file_system_get_info: null for G_IO_ERROR_NOT_FOUND
			case 'query-info':{
				const s=p as ViewToWorker['query-info'];
				await this.reply(windowId,s.request,async()=>{
					const path=guestPath(s.path);
					try{
						const info=await this.deps.files.stat(path);
						return {...info,name:path==='/'?'/':path.slice(path.lastIndexOf('/')+1),path};
					}catch(error){
						if((error as {code?:string}|null)?.code==='ENOENT')return null;
						throw error;
					}
				});
				return;
			}
			// g_file_make_directory: no parents, an existing path fails
			case 'make-directory':{const s=p as ViewToWorker['make-directory'];await this.reply(windowId,s.request,()=>this.deps.files.mkdir(guestPath(s.path),false));return;}
			// terminal_window_notify_title: the WM frame title of the window
			case 'window-title':{
				const s=p as ViewToWorker['window-title'];
				if(!this.deps.windows.setTitle)throw Error('xfce4-terminal window titles need NativePortHost.setKeyedTitle');
				await this.deps.windows.setTitle(s.windowId,String(s.title));
				return;
			}
			// xfce_dialog_show_help_with_version reads, xfce_dialog_show_help_auto_toggled writes
			case 'help-auto-online':{
				const s=p as ViewToWorker['help-auto-online'];
				await this.reply(windowId,s.request,async()=>{
					if(s.autoOnline!==undefined)await this.writeHelpAutoOnline(s.autoOnline===true);
					return this.readHelpAutoOnline();
				});
				return;
			}
		}
	}
	// xfce_rc_config_open (XFCE_RESOURCE_CONFIG, "xfce4/help.rc", TRUE) and
	// xfce_rc_read_bool_entry (rc, "auto-online", FALSE): the user file
	// overrides the system ones, true/on/yes (any case) are TRUE
	async readHelpAutoOnline():Promise<boolean> {
		for(const dir of resourceConfigDirs(this.deps.env)){
			let text:string;
			try{text=new TextDecoder().decode(await this.deps.files.readFile(dir.replace(/\/+$/,'')+'/'+HELP_RC));}catch{continue;}
			const value=rcParse(text).get(null)?.get('auto-online');
			if(value!==undefined)return ['true','on','yes'].includes(value.toLowerCase());
		}
		return false;
	}
	// xfce_dialog_show_help_auto_toggled: xfce_rc_write_bool_entry and the
	// flush of the user file (simple_write: NULL group first, no header)
	async writeHelpAutoOnline(active:boolean):Promise<void> {
		const path=resourceSaveLocation(this.deps.env,HELP_RC);
		let groups=new Map<string|null,Map<string,string>>([[null,new Map()]]);
		try{groups=rcParse(new TextDecoder().decode(await this.deps.files.readFile(path)));}catch{}
		groups.get(null)!.set('auto-online',active?'true':'false');
		let out='';
		for(const [name,entries] of groups){
			if(!entries.size)continue;
			if(name!==null)out+='['+name+']\n';
			for(const [key,value] of entries)out+=key+'='+rcEscape(value)+'\n';
			out+='\n';
		}
		await this.deps.files.mkdir(path.slice(0,path.lastIndexOf('/')),true);
		await this.deps.files.writeFile(path,new TextEncoder().encode(out));
	}
	private async reply(windowId:WindowId|string,request:number,task:()=>Promise<unknown>):Promise<void> {
		try{
			const value=await task();
			this.send(windowId,'reply',value===undefined?{request}:{request,value:value as CloneValue});
		}catch(error){this.send(windowId,'reply',{request,error:error instanceof Error?error.message:String(error)});}
	}
	async dispose():Promise<void> {
		if(this.disposed)return;
		this.disposed=true;
		this.unsubscribe();
		// terminal_app_finalize writes a pending accel map save
		if(this.accelSaveTimer!==undefined){clearTimeout(this.accelSaveTimer);await this.accelMapSave().catch(()=>undefined);}
		await Promise.all([...this.screens.keys()].map(id=>this.closeScreen(id)));
		this.windows.length=0;
	}
}
