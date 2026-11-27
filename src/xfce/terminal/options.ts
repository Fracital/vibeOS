// xfce4-terminal c99590fe terminal-options.c and terminal-options.h.
// Copyright (c) 2004-2008 os-cillation e.K., Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
import {parseColor} from './vte/palette.ts';

export enum Visibility {Default,Show,Hide}
export enum TitleMode {Replace,Prepend,Append,Hide,Default}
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
export function newTabAttr():TabAttr {
	return {command:null,directory:null,title:null,initial_title:null,color_text:null,color_bg:null,
		color_title:null,dynamic_title_mode:TitleMode.Default,position:-1,hold:false,active:false};
}
export function newWindowAttr():WindowAttr {
	return {tabs:[newTabAttr()],display:null,geometry:null,role:null,workspace:-1,startup_id:null,
		sm_client_id:null,icon:null,font:null,drop_down:false,fullscreen:false,maximize:false,minimize:false,
		reuse_last_window:false,menubar:0,borders:0,toolbar:0,scrollbar:0,zoom:0};
}
// GLib g_shell_parse_argv: shell tokenization, without expansion or execution.
export function shellParseArgv(s:string):string[] {
	const words:string[]=[];let word='',started=false,quote='';
	for(let i=0;i<s.length;i++){
		const c=s[i];
		if(quote==="'"){if(c==="'")quote='';else word+=c;continue;}
		if(c==='\\'){
			if(i+1===s.length){if(quote)throw new Error('Text ended before matching quote was found');throw new Error('Text ended just after a “\\” character. (The text was “'+s+'”)');}
			const next=s[++i];
			if(quote==='"'&&!['"','\\','`','$','\n'].includes(next)){word+='\\'+next;continue;}
			if(next!=='\n'){word+=next;started=true;}continue;
		}
		if(quote){if(c===quote)quote='';else word+=c;continue;}
		if(c==="'"||c==='"'){quote=c;started=true;continue;}
		if(c==='#'&&!started){while(i+1<s.length&&s[i+1]!=='\n')i++;continue;}
		if(/[ \t\n]/.test(c)){if(started){words.push(word);word='';started=false;}continue;}
		started=true;word+=c;
	}
	if(quote)throw new Error('Text ended before matching quote was found for '+quote+'. (The text was '+s+')');
	if(started)words.push(word);
	if(!words.length)throw new Error('Text was empty (or contained only whitespace)');
	return words;
}
export type RGBA={red:number;green:number;blue:number;alpha:number};
export function parseRGBA(s:string):RGBA|undefined {
	if(!s.startsWith('rgb')){
		const c=parseColor(s);return c?{red:c.red/65535,green:c.green/65535,blue:c.blue/65535,alpha:1}:undefined;
	}
	const match=/^(rgb|rgba)\s*\(([^)]*)\)\s*$/.exec(s);
	if(!match)return;
	const parts=match[2].split(',');
	if(parts.length!==(match[1]==='rgb'?3:4))return;
	const number=/^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*(%)?\s*$/;
	const values=parts.map((p,i)=>{
		const m=number.exec(p);if(!m||i===3&&m[2])return NaN;
		return Math.max(0,Math.min(1,Number(m[1])/(i===3?1:m[2]?100:255)));
	});
	if(values.some(Number.isNaN))return;
	return {red:values[0],green:values[1],blue:values[2],alpha:values[3]??1};
}
class OptionScanner {
	n=1;short=0;
	constructor(readonly argv:readonly string[]){}
	match(long:string|null,short:string|null,value=false):boolean|string|null|undefined {
		const arg=this.argv[this.n]??'';let offset=0,shortOption=false;
		if(long!==null&&arg[1]==='-'){
			if(!value)return arg.slice(2)===long;
			if(!arg.slice(2).startsWith(long))return undefined;
			offset=2+long.length;
		}else if(short!==null&&arg[1+this.short]===short){
			if(!value){if(arg[2+this.short]!==undefined){this.short++;this.n--;}else this.short=0;return true;}
			offset=2+this.short;this.short=0;shortOption=true;
		}else return value?undefined:false;
		if(arg[offset]===undefined)return this.argv[++this.n]??null;
		if(shortOption)return arg.slice(offset);
		if(arg[offset]==='=')return arg.slice(offset+1);
		return undefined;
	}
	flag(long:string,short:string|null=null):boolean{return this.match(long,short)===true;}
	value(long:string,short:string|null=null):string|null|undefined{return this.match(long,short,true) as string|null|undefined;}
}
export function parseOptions(argv:readonly string[]) {
	const result={show_help:false,show_version:false,show_colors:false,show_preferences:false,disable_server:false},scan=new OptionScanner(argv);
	for(;scan.n<argv.length;scan.n++){
		if(!argv[scan.n]?.startsWith('-'))continue;
		if(scan.flag('')||scan.flag('execute','x'))break;
		if(scan.flag('help','h')){result.show_help=true;break;}
		if(scan.flag('version','V')){result.show_version=true;break;}
		if(scan.flag('color-table')){result.show_colors=true;break;}
		if(scan.flag('preferences')){result.show_preferences=true;break;}
		if(scan.flag('disable-server'))result.disable_server=true;
	}return result;
}
function strtol(s:string):number {
	const m=/^\s*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/.exec(s);
	if(!m)return 0;
	const v=m[2];return (m[1]==='-'?-1:1)*parseInt(v,/^0x/i.test(v)?16:v.startsWith('0')?8:10);
}
export function parseWindowAttrs(argv:readonly string[],canReuse=false):WindowAttr[] {
	let win=newWindowAttr(),tab=win.tabs[0],defaultDirectory:string|null=null,defaultDisplay:string|null=null;
	const windows=[win],scan=new OptionScanner(argv);let ignoreWindow=true;
	const required=(s:string|null,option:string,what:string)=>{if(s===null)throw new Error('Option "'+option+'" requires specifying '+what+' as its parameter');return s;};
	for(;scan.n<argv.length;scan.n++){
		const arg=argv[scan.n];let s:string|null|undefined;
		if(!arg?.startsWith('-'))throw new Error('Unknown option "'+arg+'"');
		if(scan.flag(''))break;
		if((s=scan.value('default-display'))!==undefined)defaultDisplay=required(s,'--default-display','the default X display');
		else if((s=scan.value('default-working-directory'))!==undefined)defaultDirectory=required(s,'--default-working-directory','the default working directory');
		else if(scan.flag('execute','x')){
			if(scan.short>0||++scan.n>=argv.length)throw new Error('Option "--execute/-x" requires specifying the command to run on the rest of the command line separated from "--execute/-x"');
			tab.command=argv.slice(scan.n);break;
		}
		else if((s=scan.value('command','e'))!==undefined)tab.command=shellParseArgv(required(s,'--command/-e','the command to run'));
		else if((s=scan.value('working-directory'))!==undefined)tab.directory=required(s,'--working-directory','the working directory');
		else if((s=scan.value('title','T'))!==undefined)tab.title=required(s,'--title/-T','the title');
		else if((s=scan.value('dynamic-title-mode'))!==undefined){
			const mode=required(s,'--dynamic-title-mode','the dynamic title mode');
			const i=['replace','before','after','none'].indexOf(mode.toLowerCase());
			if(i<0)throw new Error('Invalid argument for option "--dynamic-title-mode": '+mode);
			tab.dynamic_title_mode=i;
		}
		else if((s=scan.value('initial-title'))!==undefined)tab.initial_title=required(s,'--initial-title','the initial title');
		else if(scan.flag('hold','H'))tab.hold=true;
		else if(scan.flag('active-tab'))tab.active=true;
		else if((s=scan.value('color-text'))!==undefined){
			const value=required(s,'--color-text','the color');if(!parseRGBA(value))throw new Error('Unable to parse color: '+value);tab.color_text=value;
		}
		else if((s=scan.value('color-bg'))!==undefined){
			const value=required(s,'--color-bg','the color');if(!parseRGBA(value))throw new Error('Unable to parse color: '+value);tab.color_bg=value;
		}
		else if((s=scan.value('display'))!==undefined)win.display=required(s,'--display','the X display');
		else if((s=scan.value('geometry'))!==undefined)win.geometry=required(s,'--geometry','the window geometry');
		else if((s=scan.value('role'))!==undefined)win.role=required(s,'--role','the window role');
		else if((s=scan.value('workspace'))!==undefined)win.workspace=strtol(required(s,'--workspace','the workspace number'))|0;
		else if((s=scan.value('sm-client-id'))!==undefined)win.sm_client_id=required(s,'--sm-client-id','the unique session id');
		else if((s=scan.value('startup-id'))!==undefined)win.startup_id=required(s,'--startup-id','the startup id');
		else if((s=scan.value('icon','I'))!==undefined)win.icon=required(s,'--icon/-I','an icon name or filename');
		else if(scan.flag('drop-down'))win.drop_down=true;
		else if(scan.flag('fullscreen'))win.fullscreen=true;
		else if(scan.flag('maximize'))win.maximize=true;
		else if(scan.flag('minimize'))win.minimize=true;
		else if(/^--(show|hide)-(menubar|borders|toolbar|scrollbar)$/.test(arg)){
			const [,show,key]=/^--(show|hide)-(menubar|borders|toolbar|scrollbar)$/.exec(arg)!;
			win[key as 'menubar'|'borders'|'toolbar'|'scrollbar']=show==='show'?Visibility.Show:Visibility.Hide;
		}
		else if(scan.flag('tab')){
			if(canReuse){win.reuse_last_window=true;canReuse=false;}else{tab=newTabAttr();win.tabs.push(tab);}
		}
		else if(scan.flag('window')){
			if(canReuse&&ignoreWindow){ignoreWindow=false;canReuse=false;continue;}
			canReuse=false;win=newWindowAttr();tab=win.tabs[0];windows.push(win);
		}
		else if((s=scan.value('font'))!==undefined)win.font=required(s,'--font','the font name');
		else if((s=scan.value('zoom'))!==undefined){
			if(s===null||strtol(s)<-7||strtol(s)>7)throw new Error('Option "--zoom" requires specifying the zoom (-7 .. 7) as its parameter');
			win.zoom=strtol(s);
		}
		else if((s=scan.value('class'))!==undefined)required(s,'--class','the class name');
		else if(scan.flag('disable-server')||scan.flag('sync')||scan.flag('g-fatal-warnings'))continue;
		else throw new Error('Unknown option "'+(scan.short>0?'-'+arg[1+scan.short]:arg)+'"');
	}
	for(const w of windows){w.display??=defaultDisplay;for(const t of w.tabs)t.directory??=defaultDirectory;}
	return windows;
}
