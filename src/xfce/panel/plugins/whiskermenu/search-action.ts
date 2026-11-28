// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/search-action.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// GRegex (PCRE with G_REGEX_OPTIMIZE) becomes a JS RegExp: the default
// patterns use only the shared syntax; g_match_info_expand_references is
// translated below.
import {markupEscape} from '../launcher/launcher-exec.ts';
import {Element,type ElementContext} from './element.ts';
import {NO_MATCH,type Query} from './query.ts';
import {strStrip,uriEscapeString} from './whisker-util.ts';

// the parts of wm_settings a search result reads
export interface DisplaySettings {readonly launcherShowDescription:boolean;readonly viewMode:number}
export const ViewAsIcons=0;
const LRM='‎',RLM='‏';
const utf8Length=(text:string)=>new TextEncoder().encode(text).length;

// g_match_info_expand_references: null for an invalid escape
export function expandReferences(template:string,match:RegExpExecArray):string|null{
	let out='',mode:''|'L'|'U'='',once:''|'l'|'u'='';
	const add=(text:string)=>{
		for(const c of text){
			let ch=mode==='L'?c.toLowerCase():mode==='U'?c.toUpperCase():c;
			if(once){ch=once==='l'?ch.toLowerCase():ch.toUpperCase();once='';}
			out+=ch;
		}
	};
	for(let i=0;i<template.length;i++){
		const c=template[i];
		if(c!=='\\'){add(c);continue;}
		const e=template[++i];
		if(e===undefined)return null;
		switch(e){
			case 't':add('\t');break;
			case 'n':add('\n');break;
			case 'v':add('\v');break;
			case 'r':add('\r');break;
			case 'f':add('\f');break;
			case 'a':add('\x07');break;
			case 'b':add('\b');break;
			case '\\':add('\\');break;
			case 'l':case 'u':once=e;break;
			case 'L':case 'U':mode=e;once='';break;
			case 'E':mode='';once='';break;
			case 'x':{
				let hex='';
				if(template[i+1]==='{'){
					const end=template.indexOf('}',i+2);
					if(end<0)return null;
					hex=template.slice(i+2,end);i=end;
				}else{
					while(hex.length<2&&/[0-9a-fA-F]/.test(template[i+1]??''))hex+=template[++i];
				}
				if(!/^[0-9a-fA-F]+$/.test(hex))return null;
				add(String.fromCodePoint(parseInt(hex,16)));
				break;
			}
			case 'g':{
				if(template[i+1]!=='<')return null;
				const end=template.indexOf('>',i+2);
				if(end<0)return null;
				const name=template.slice(i+2,end);i=end;
				if(!name)return null;
				if(/^\d+$/.test(name))add(match[Number(name)]??'');
				else if(/^[A-Za-z_][A-Za-z0-9_]*$/.test(name))add(match.groups?.[name]??'');
				else return null;
				break;
			}
			case '0':{
				// \0 followed by octal digits is a character, alone it is the match
				let octal='';
				while(octal.length<3&&/[0-7]/.test(template[i+1]??''))octal+=template[++i];
				add(octal?String.fromCharCode(parseInt(octal,8)):match[0]);
				break;
			}
			default:
				if(/[1-9]/.test(e)){
					let digits=e;
					if(/\d/.test(template[i+1]??''))digits+=template[++i];
					add(match[Number(digits)]??'');
					break;
				}
				return null;
		}
	}
	return out;
}

export class SearchAction extends Element {
	private name:string;
	private pattern:string;
	private command:string;
	private isRegex:boolean;
	private showDescription=true;
	private expandedCommand='';
	private regex:RegExp|null=null;
	constructor(private readonly settings:DisplaySettings,private readonly modified:()=>void,
		name:string|null='',pattern:string|null='',command:string|null='',isRegex=false,private readonly rtl=false){
		super();
		this.name=name??'';this.pattern=pattern??'';this.command=command??'';this.isRegex=isRegex;
		this.setIcon('folder-saved-search');
		this.updateText();
	}
	getName():string{return this.name;}
	getPattern():string{return this.pattern;}
	getCommand():string{return this.command;}
	getIsRegex():boolean{return this.isRegex;}
	getExpandedCommand():string{return this.expandedCommand;}
	override search(query:Query):number{
		// upstream returns false, a relevancy of 0, for an incomplete action
		if(!this.pattern||!this.command)return 0;
		this.expandedCommand='';
		const haystack=query.raw;
		const found=!this.isRegex?this.matchPrefix(haystack):this.matchRegex(haystack);
		const showDescription=this.settings.launcherShowDescription&&this.settings.viewMode!==ViewAsIcons;
		if(found!==NO_MATCH&&this.showDescription!==showDescription){
			this.showDescription=showDescription;
			this.updateText();
		}
		return found;
	}
	private matchPrefix(haystack:string):number{
		if(!haystack.startsWith(this.pattern))return NO_MATCH;
		const trimmed=strStrip(haystack.slice(this.pattern.length));
		let uri:string|null=null;
		let expanded=this.command;
		// lastpos is fixed before the loop, as upstream computes it once
		let pos=0;const lastpos=expanded.length-1;
		while((pos=expanded.indexOf('%',pos))>=0){
			if(pos===lastpos)break;
			switch(expanded[pos+1]){
				case 's':
					expanded=expanded.slice(0,pos)+trimmed+expanded.slice(pos+2);
					pos+=trimmed.length+1;
					break;
				case 'S':
					expanded=expanded.slice(0,pos)+haystack+expanded.slice(pos+2);
					pos+=haystack.length+1;
					break;
				case 'u':
					uri??=uriEscapeString(trimmed);
					expanded=expanded.slice(0,pos)+uri+expanded.slice(pos+2);
					pos+=uri.length+1;
					break;
				case '%':
					expanded=expanded.slice(0,pos)+expanded.slice(pos+1);
					pos+=1;
					break;
				default:
					expanded=expanded.slice(0,pos)+expanded.slice(pos+2);
					break;
			}
		}
		this.expandedCommand=expanded;
		return utf8Length(this.pattern);
	}
	private matchRegex(haystack:string):number{
		let found=NO_MATCH;
		if(!this.regex){
			this.regex=compileRegex(this.pattern);
			if(!this.regex)return found;
		}
		this.regex.lastIndex=0;
		const match=this.regex.exec(haystack);
		if(match){
			const expanded=expandReferences(this.command,match);
			if(expanded!==null){
				this.expandedCommand=expanded;
				found=utf8Length(this.pattern);
			}
		}
		return found;
	}
	override async run(ctx:ElementContext):Promise<void>{
		await this.spawn(ctx,this.expandedCommand,null,false,null);
	}
	setName(name:string|null):void{
		if(name===null||this.name===name)return;
		this.name=name;
		this.modified();
		this.showDescription=this.settings.launcherShowDescription&&this.settings.viewMode!==ViewAsIcons;
		this.updateText();
	}
	setPattern(pattern:string|null):void{
		if(pattern===null||this.pattern===pattern)return;
		this.pattern=pattern;
		this.modified();
		this.regex=null;
	}
	setCommand(command:string|null):void{
		if(command===null||this.command===command)return;
		this.command=command;
		this.modified();
	}
	setIsRegex(isRegex:boolean):void{
		if(this.isRegex===isRegex)return;
		this.isRegex=isRegex;
		this.modified();
	}
	// operator==: the name is not compared
	equals(action:SearchAction):boolean{
		return this.pattern===action.pattern&&this.command===action.command&&this.isRegex===action.isRegex;
	}
	private updateText():void{
		const direction=this.rtl?RLM:LRM;
		const description='Search Action';
		if(this.showDescription)this.setText(direction+'<b>'+markupEscape(this.name)+'</b>\n'+direction+markupEscape(description));
		else this.setText(direction+markupEscape(this.name));
		this.setTooltip(description);
	}
}

// g_regex_new: a pattern JS cannot compile is a failed GRegex
function compileRegex(pattern:string):RegExp|null{
	try{return new RegExp(pattern,'u');}catch{/* try without Unicode escapes rules */}
	try{return new RegExp(pattern);}catch{return null;}
}
