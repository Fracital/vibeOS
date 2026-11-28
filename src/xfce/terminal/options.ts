// xfce4-terminal 1.2.0 bcc92696 terminal/terminal-options.c and
// terminal-options.h, with the GLib 2.86.0 g_shell_parse_argv
// (glib/gshell.c) and GTK 3.24 gdk_rgba_parse / Pango 1.56
// pango_color_parse that the option parser calls.
// Copyright (c) 2004-2008 os-cillation e.K., Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// Skipped: terminal_tab_attr_free and terminal_window_attr_free (garbage
// collected). The const objects stand in for the C enums so the file runs
// under Node type stripping.
import {namedColors} from './vte/pango-colors.ts';

// TerminalVisibility
export const Visibility={Default:0,Show:1,Hide:2} as const;
export type Visibility=typeof Visibility[keyof typeof Visibility];
// TerminalTitle (terminal-preferences.h)
export const TitleMode={Replace:0,Prepend:1,Append:2,Hide:3,Default:4} as const;
export type TitleMode=typeof TitleMode[keyof typeof TitleMode];
export const ZOOM_LEVEL_MINIMUM=-7,ZOOM_LEVEL_MAXIMUM=7,ZOOM_LEVEL_DEFAULT=0;

export interface TabAttr {
	command:string[]|null;directory:string|null;title:string|null;initial_title:string|null;
	color_text:string|null;color_bg:string|null;color_title:string|null;
	dynamic_title_mode:TitleMode;position:number;hold:boolean;active:boolean;
}
export interface WindowAttr {
	tabs:TabAttr[];display:string|null;geometry:string|null;role:string|null;workspace:number;
	startup_id:string|null;sm_client_id:string|null;icon:string|null;font:string|null;
	drop_down:boolean;fullscreen:boolean;maximize:boolean;minimize:boolean;reuse_last_window:boolean;
	menubar:Visibility;borders:Visibility;toolbar:Visibility;scrollbar:Visibility;zoom:number;
}
export interface TerminalOptions {show_help:boolean;show_version:boolean;show_colors:boolean;show_preferences:boolean;disable_server:boolean}

// GShellError codes; terminal_screen_get_child_command matches EMPTY_STRING.
export const ShellError={BadQuoting:0,EmptyString:1,Failed:2} as const;
export class ShellParseError extends Error {
	code:number;
	constructor(code:number,message:string){super(message);this.code=code;}
}

// --- g_shell_parse_argv (glib/gshell.c) ---

// unquote_string_inplace: str[start] is the opening quote
function unquoteString(str:string,start:number):{text:string;end:number} {
	const quote=str[start];let s=start+1,text='';
	if(quote!=='"'&&quote!=="'")throw new ShellParseError(ShellError.BadQuoting,'Quoted text doesn\u2019t begin with a quotation mark');
	if(quote==='"'){
		while(s<str.length){
			const c=str[s];
			if(c==='"')return {text,end:s+1};
			if(c==='\\'){
				s++;
				const n=str[s];
				if(n==='"'||n==='\\'||n==='`'||n==='$'||n==='\n'){text+=n;s++;}
				// not an escaped char: the backslash stays and the next char is read normally
				else text+='\\';
				continue;
			}
			text+=c;s++;
		}
	}else{
		while(s<str.length){
			if(str[s]==="'")return {text,end:s+1};
			text+=str[s++];
		}
	}
	throw new ShellParseError(ShellError.BadQuoting,'Unmatched quotation mark in command line or other shell-quoted text');
}
// g_shell_unquote
export function shellUnquote(quoted:string):string {
	let start=0,result='';
	while(start<quoted.length){
		while(start<quoted.length&&quoted[start]!=='"'&&quoted[start]!=="'"){
			if(quoted[start]==='\\'){
				start++;
				if(start<quoted.length){if(quoted[start]!=='\n')result+=quoted[start];start++;}
			}else result+=quoted[start++];
		}
		if(start<quoted.length){const u=unquoteString(quoted,start);result+=u.text;start=u.end;}
	}
	return result;
}
// tokenize_command_line
function tokenizeCommandLine(line:string):string[] {
	const tokens:string[]=[];let token:string|null=null,quote='',quoted=false;
	const delimit=()=>{if(token!==null){tokens.push(token);token=null;}};
	for(let p=0;p<line.length;p++){
		const c=line[p];
		if(quote==='\\'){
			// backslash-newline becomes nothing; otherwise both stay for unquoting
			if(c!=='\n')token=(token??'')+'\\'+c;
			quote='';
		}else if(quote==='#'){
			while(p<line.length&&line[p]!=='\n')p++;
			quote='';
			if(p>=line.length)break;
		}else if(quote){
			if(c===quote&&!(quote==='"'&&quoted))quote='';
			token=(token??'')+c;
		}else switch(c){
			case '\n':delimit();break;
			case ' ':case '\t':if(token!==null&&token.length>0)delimit();break;
			case "'":case '"':token=(token??'')+c;quote=c;break;
			case '\\':quote=c;break;
			case '#':
				// a comment starts only at the beginning or after a space or newline (not a tab)
				if(p===0||line[p-1]===' '||line[p-1]==='\n')quote=c;
				else token=(token??'')+c;
				break;
			default:token=(token??'')+c;
		}
		// consecutive backslashes mod 2, to detect escaped double quotes
		quoted=line[p]==='\\'?!quoted:false;
	}
	delimit();
	if(quote){
		if(quote==='\\')throw new ShellParseError(ShellError.BadQuoting,'Text ended just after a \u201c\\\u201d character. (The text was \u201c'+line+'\u201d)');
		if(quote==='#')throw new ShellParseError(ShellError.EmptyString,'Text was empty (or contained only whitespace)');
		throw new ShellParseError(ShellError.BadQuoting,'Text ended before matching quote was found for '+quote+'. (The text was \u201c'+line+'\u201d)');
	}
	if(!tokens.length)throw new ShellParseError(ShellError.EmptyString,'Text was empty (or contained only whitespace)');
	return tokens;
}
// g_shell_parse_argv
export function shellParseArgv(line:string):string[] {return tokenizeCommandLine(line).map(shellUnquote);}

// --- gdk_rgba_parse (gdk/gdkrgba.c) and pango_color_parse ---

export type RGBA={red:number;green:number;blue:number;alpha:number};
const isAsciiSpace=(c:string|undefined)=>c===' '||c==='\t'||c==='\n'||c==='\v'||c==='\f'||c==='\r';
// g_ascii_strtod: the C locale strtod; returns the value, the end offset
// and whether errno would be ERANGE.
export function asciiStrtod(s:string,from=0):{value:number;end:number;range:boolean} {
	let i=from;
	while(isAsciiSpace(s[i]))i++;
	let sign=1;
	if(s[i]==='+'||s[i]==='-'){if(s[i]==='-')sign=-1;i++;}
	const rest=s.slice(i);
	const inf=/^inf(inity)?/i.exec(rest);
	if(inf)return {value:sign*Infinity,end:i+inf[0].length,range:false};
	const nan=/^nan(\([0-9A-Za-z_]*\))?/i.exec(rest);
	if(nan)return {value:NaN,end:i+nan[0].length,range:false};
	const hex=/^0[xX](?:([0-9a-fA-F]+)(?:\.([0-9a-fA-F]*))?|\.([0-9a-fA-F]+))(?:[pP]([+-]?\d+))?/.exec(rest);
	let value:number,length:number,nonzero:boolean;
	if(hex){
		const whole=hex[1]??'',fraction=hex[2]??hex[3]??'',exponent=Number(hex[4]??0);
		const mantissa=whole+fraction;
		value=0;for(const d of mantissa)value=value*16+parseInt(d,16);
		value*=2**(exponent-4*fraction.length);
		length=hex[0].length;nonzero=/[1-9a-fA-F]/.test(mantissa);
	}else{
		const dec=/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
		if(!dec){
			// "0x" without hex digits parses as the leading 0
			return {value:0,end:from,range:false};
		}
		value=Number(dec[0]);length=dec[0].length;nonzero=/[1-9]/.test(dec[0].replace(/[eE].*$/,''));
	}
	const range=!Number.isFinite(value)||nonzero&&Math.abs(value)<2.2250738585072014e-308;
	return {value:sign*value,end:i+length,range};
}
// pango_color_parse (find_color skips ASCII spaces in the name, except
// trailing ones, and folds A-Z only)
export function pangoColorParse(spec:string):{red:number;green:number;blue:number}|undefined {
	if(spec[0]==='#'){
		const hex=spec.slice(1);
		if(![3,6,9,12].includes(hex.length)||!/^[0-9a-fA-F]*$/.test(hex))return;
		const len=hex.length/3;
		const component=(i:number)=>{
			let bits=len*4,v=parseInt(hex.slice(i*len,(i+1)*len),16)<<(16-bits);
			while(bits<16){v|=v>>bits;bits*=2;}
			return v;
		};
		return {red:component(0),green:component(1),blue:component(2)};
	}
	const name=spec.replace(/^ +/,'').replace(/ (?! *$)/g,'').replace(/[A-Z]/g,c=>c.toLowerCase());
	const v=Object.hasOwn(namedColors,name)?(namedColors as Record<string,number>)[name]:undefined;
	if(v===undefined)return;
	const scale=(c:number)=>Math.trunc(c*65535/255);
	return {red:scale(v>>16),green:scale((v>>8)&255),blue:scale(v&255)};
}
const clamp=(v:number)=>Math.min(1,Math.max(0,v));
// gdk_rgba_parse
export function parseRGBA(spec:string):RGBA|undefined {
	let hasAlpha:boolean,str=0;
	if(spec.startsWith('rgba')){hasAlpha=true;str=4;}
	else if(spec.startsWith('rgb')){hasAlpha=false;str=3;}
	else{
		const c=pangoColorParse(spec);
		return c&&{red:c.red/65535,green:c.green/65535,blue:c.blue/65535,alpha:1};
	}
	const skip=()=>{while(isAsciiSpace(spec[str]))str++;};
	// parse_rgb_value
	const rgbValue=():number|undefined=>{
		const n=asciiStrtod(spec,str);
		if(n.range||n.end===str||!Number.isFinite(n.value))return;
		str=n.end;skip();
		if(spec[str]==='%'){str++;return clamp(n.value/100);}
		return clamp(n.value/255);
	};
	skip();
	if(spec[str]!=='(')return;
	str++;
	const values:number[]=[];
	for(let i=0;i<3;i++){
		skip();
		const v=rgbValue();if(v===undefined)return;
		values.push(v);skip();
		if(i<2){if(spec[str]!==',')return;str++;}
	}
	let a=1;
	if(hasAlpha){
		if(spec[str]!==',')return;
		str++;skip();
		const n=asciiStrtod(spec,str);
		if(n.range||n.end===str||!Number.isFinite(n.value))return;
		a=n.value;str=n.end;skip();
	}
	if(spec[str]!==')')return;
	str++;skip();
	if(str!==spec.length)return;
	return {red:values[0],green:values[1],blue:values[2],alpha:clamp(a)};
}

// strtol (s, &end, 0) with the wasm32 32-bit long: range clamps to LONG_MIN/MAX
export function strtol(s:string):number {
	const m=/^[ \t\n\v\f\r]*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/.exec(s);
	if(!m)return 0;
	const v=m[2],digits=/^0[xX]/.test(v)?BigInt(v):v.length>1&&v[0]==='0'?BigInt('0o'+v.slice(1)):BigInt(v);
	const n=m[1]==='-'?-digits:digits;
	if(n>2147483647n)return 2147483647;
	if(n<-2147483648n)return -2147483648;
	return Number(n);
}

// terminal_option_cmp: argv offset and the grouped short option offset
// live in the scanner, as the C code passes them by pointer.
class OptionScanner {
	n=1;short=0;argv:readonly string[];
	constructor(argv:readonly string[]){this.argv=argv;}
	// returns undefined for no match, null for a missing value
	cmp(long:string|null,short:string|null,value:boolean):boolean|string|null|undefined {
		const arg=this.argv[this.n]??'';let offset:number,shortOption=false;
		if(long!==null&&arg[1]==='-'){
			if(!value)return arg.slice(2)===long?true:undefined;
			if(!arg.slice(2).startsWith(long))return undefined;
			offset=2+long.length;
		}else if(short!==null&&arg[1+this.short]===short){
			if(!value){
				if(arg[2+this.short]!==undefined){this.short++;this.n--;}
				else this.short=0;
				return true;
			}
			offset=2+this.short;this.short=0;shortOption=true;
		}else return undefined;
		if(arg[offset]===undefined)return this.argv[++this.n]??null;
		if(shortOption)return arg.slice(offset);
		if(arg[offset]==='=')return arg.slice(offset+1);
		return undefined;
	}
	flag(long:string,short:string|null=null):boolean{return this.cmp(long,short,false)===true;}
	value(long:string,short:string|null=null):string|null|undefined{return this.cmp(long,short,true) as string|null|undefined;}
	// terminal_option_show_hide_cmp
	showHide(long:string):Visibility|undefined {
		const arg=this.argv[this.n]??'';
		if((arg.startsWith('--show-')||arg.startsWith('--hide-'))&&arg.slice(7)===long)return arg[2]==='s'?Visibility.Show:Visibility.Hide;
	}
}

// terminal_options_parse
export function parseOptions(argv:readonly string[]):TerminalOptions {
	const options={show_help:false,show_version:false,show_colors:false,show_preferences:false,disable_server:false},scan=new OptionScanner(argv);
	for(;scan.n<argv.length;scan.n++){
		if(!argv[scan.n]?.startsWith('-'))continue;
		if(scan.flag(''))break;
		if(scan.flag('execute','x'))break;
		if(scan.flag('help','h')){options.show_help=true;break;}
		if(scan.flag('version','V')){options.show_version=true;break;}
		if(scan.flag('color-table')){options.show_colors=true;break;}
		if(scan.flag('preferences')){options.show_preferences=true;break;}
		if(scan.flag('disable-server'))options.disable_server=true;
	}
	return options;
}

// terminal_window_attr_parse; throws the GError message on failure
export function parseWindowAttrs(argv:readonly string[],canReuseWindow=false):WindowAttr[] {
	let win=newWindowAttr(),tab=win.tabs[0],defaultDirectory:string|null=null,defaultDisplay:string|null=null;
	let ignoreWindowOption=true;
	const attrs=[win],scan=new OptionScanner(argv);
	const fail=(message:string):never=>{throw new ShellParseError(ShellError.Failed,message);};
	const need=(s:string|null,message:string):string=>s===null?fail(message):s;
	// the unknown_option label
	const unknown=(arg:string):never=>fail(scan.short>0?'Unknown option "-'+arg[1+scan.short]+'"':'Unknown option "'+arg+'"');
	for(;scan.n<argv.length;scan.n++){
		const arg=argv[scan.n];let s:string|null|undefined,visible:Visibility|undefined;
		if(!arg.startsWith('-'))unknown(arg);
		if(scan.flag(''))break;
		if((s=scan.value('default-display'))!==undefined){
			defaultDisplay=need(s,'Option "--default-display" requires specifying the default X display as its parameter');continue;
		}else if((s=scan.value('default-working-directory'))!==undefined){
			defaultDirectory=need(s,'Option "--default-working-directory" requires specifying the default working directory as its parameter');continue;
		}else if(scan.flag('execute','x')){
			if(scan.short>0||++scan.n>=argv.length)fail('Option "--execute/-x" requires specifying the command to run on the rest of the command line separated from "--execute/-x"');
			tab.command=argv.slice(scan.n);
			break;
		}else if((s=scan.value('command','e'))!==undefined){
			tab.command=null;
			tab.command=shellParseArgv(need(s,'Option "--command/-e" requires specifying the command to run as its parameter'));
		}else if((s=scan.value('working-directory'))!==undefined){
			tab.directory=need(s,'Option "--working-directory" requires specifying the working directory as its parameter');
		}else if((s=scan.value('title','T'))!==undefined){
			tab.title=need(s,'Option "--title/-T" requires specifying the title as its parameter');
		}else if((s=scan.value('dynamic-title-mode'))!==undefined){
			const mode=need(s,'Option "--dynamic-title-mode" requires specifying the dynamic title mode as its parameter');
			// g_ascii_strcasecmp folds A-Z only
			const i=['replace','before','after','none'].indexOf(mode.replace(/[A-Z]/g,c=>c.toLowerCase()));
			if(i<0)fail('Invalid argument for option "--dynamic-title-mode": '+mode);
			tab.dynamic_title_mode=i as TitleMode;
		}else if((s=scan.value('initial-title'))!==undefined){
			tab.initial_title=need(s,'Option "--initial-title" requires specifying the initial title as its parameter');
		}else if(scan.flag('hold','H')){
			tab.hold=true;
		}else if(scan.flag('active-tab')){
			tab.active=true;
		}else if((s=scan.value('color-text'))!==undefined){
			const color=need(s,'Option "--color-text" requires specifying the color as its parameter');
			if(!parseRGBA(color))fail('Unable to parse color: '+color);
			tab.color_text=color;
		}else if((s=scan.value('color-bg'))!==undefined){
			const color=need(s,'Option "--color-bg" requires specifying the color as its parameter');
			if(!parseRGBA(color))fail('Unable to parse color: '+color);
			tab.color_bg=color;
		}else if((s=scan.value('display'))!==undefined){
			win.display=need(s,'Option "--display" requires specifying the X display as its parameter');
		}else if((s=scan.value('geometry'))!==undefined){
			win.geometry=need(s,'Option "--geometry" requires specifying the window geometry as its parameter');
		}else if((s=scan.value('role'))!==undefined){
			win.role=need(s,'Option "--role" requires specifying the window role as its parameter');
		}else if((s=scan.value('workspace'))!==undefined){
			win.workspace=strtol(need(s,'Option "--workspace" requires specifying the workspace number as its parameter'));
		}else if((s=scan.value('sm-client-id'))!==undefined){
			win.sm_client_id=need(s,'Option "--sm-client-id" requires specifying the unique session id as its parameter');
		}else if((s=scan.value('startup-id'))!==undefined){
			win.startup_id=need(s,'Option "--startup-id" requires specifying the startup id as its parameter');continue;
		}else if((s=scan.value('icon','I'))!==undefined){
			win.icon=need(s,'Option "--icon/-I" requires specifying an icon name or filename as its parameter');
		}else if(scan.flag('drop-down')){
			win.drop_down=true;
		}else if((visible=scan.showHide('menubar'))!==undefined){
			win.menubar=visible;
		}else if(scan.flag('fullscreen')){
			win.fullscreen=true;
		}else if(scan.flag('maximize')){
			win.maximize=true;
		}else if(scan.flag('minimize')){
			win.minimize=true;
		}else if((visible=scan.showHide('borders'))!==undefined){
			win.borders=visible;
		}else if((visible=scan.showHide('toolbar'))!==undefined){
			win.toolbar=visible;
		}else if((visible=scan.showHide('scrollbar'))!==undefined){
			win.scrollbar=visible;
		}else if(scan.flag('tab')){
			if(canReuseWindow){
				// add tabs in the existing active window, until a --window option
				win.reuse_last_window=true;canReuseWindow=false;
			}else{tab=newTabAttr();win.tabs.push(tab);}
		}else if(scan.flag('window')){
			// --window is ignored if no tab has been added to the active window or no other window has been created
			if(canReuseWindow&&ignoreWindowOption){ignoreWindowOption=false;canReuseWindow=false;continue;}
			canReuseWindow=false;
			win=newWindowAttr();tab=win.tabs[0];attrs.push(win);
		}else if((s=scan.value('font'))!==undefined){
			win.font=need(s,'Option "--font" requires specifying the font name as its parameter');continue;
		}else if((s=scan.value('zoom'))!==undefined){
			if(s===null||strtol(s)<ZOOM_LEVEL_MINIMUM||strtol(s)>ZOOM_LEVEL_MAXIMUM)
				fail('Option "--zoom" requires specifying the zoom ('+ZOOM_LEVEL_MINIMUM+' .. '+ZOOM_LEVEL_MAXIMUM+') as its parameter');
			win.zoom=strtol(s!);continue;
		}else if((s=scan.value('class'))!==undefined){
			// handled elsewhere (gtk_init); only the missing value fails here
			need(s,'Option "--class" requires specifying the class name as its parameter');
		}else if(scan.flag('disable-server')||scan.flag('sync')||scan.flag('g-fatal-warnings')){
			continue;
		}else unknown(arg);
	}
	// substitute the default working directory and display
	for(const w of attrs){
		for(const t of w.tabs)if(t.directory===null&&defaultDirectory!==null)t.directory=defaultDirectory;
		if(w.display===null&&defaultDisplay!==null)w.display=defaultDisplay;
	}
	return attrs;
}

// terminal_window_attr_new
export function newWindowAttr():WindowAttr {
	return {tabs:[newTabAttr()],display:null,geometry:null,role:null,workspace:-1,startup_id:null,
		sm_client_id:null,icon:null,font:null,drop_down:false,fullscreen:false,maximize:false,minimize:false,
		reuse_last_window:false,menubar:Visibility.Default,borders:Visibility.Default,toolbar:Visibility.Default,
		scrollbar:Visibility.Default,zoom:ZOOM_LEVEL_DEFAULT};
}
// terminal_tab_attr_new
export function newTabAttr():TabAttr {
	return {command:null,directory:null,title:null,initial_title:null,color_text:null,color_bg:null,
		color_title:null,dynamic_title_mode:TitleMode.Default,position:-1,hold:false,active:false};
}
