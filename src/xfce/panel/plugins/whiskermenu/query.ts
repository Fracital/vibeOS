// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/query.cpp and launcher.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// Matching scores in the same order as upstream. GLib Unicode casefold differs
// from JS lowercasing for a small set of Unicode characters. Lengths compare
// UTF-16 code units where upstream compares UTF-8 bytes; both only reject a
// query longer than the haystack early, the substring search decides the rest.
import type {DesktopEntry} from '../../../../vgtk/platform/types.ts';
export const NO_MATCH=0xffffffff;
// g_utf8_normalize (G_NORMALIZE_DEFAULT) then g_utf8_casefold
export const normalize=(text:string)=>text.normalize('NFD').toLowerCase().replace(/ß/g,'ss').replace(/ς/g,'σ');
// is_start_word: g_unichar_isspace of the previous character
const isSpace=(c:string|undefined)=>c!==undefined&&/\s/u.test(c);
const boundary=(s:string,pos:number)=>pos===0||isSpace([...s.slice(0,pos)].pop());
export class Query {
	private rawText='';
	private text='';
	private queryWords:string[]=[];
	constructor(raw=''){this.set(raw);}
	get raw():string{return this.rawText;}
	get normalized():string{return this.text;}
	get words():readonly string[]{return this.queryWords;}
	empty():boolean{return !this.text;}
	match(haystack:string):number{
		const q=this.text;
		// make sure haystack is longer than query
		if(!q||q.length>haystack.length)return NO_MATCH;
		// check if haystack begins with or is query
		const pos=haystack.indexOf(q);
		if(pos===0)return haystack.length===q.length?0x4:0x8;
		// check if haystack contains query starting at a word boundary
		else if(pos>=0&&boundary(haystack,pos))return 0x10;
		if(this.queryWords.length>1){
			// check if haystack contains query as words
			let searchPos=0,found=true;
			for(const word of this.queryWords){
				searchPos=haystack.indexOf(word,searchPos);
				if(searchPos<0||!boundary(haystack,searchPos)){found=false;break;}
			}
			if(found)return 0x20;
			// check if haystack contains query as words in any order
			let foundWords=0;
			for(const word of this.queryWords){
				const p=haystack.indexOf(word);
				if(p>=0&&boundary(haystack,p))++foundWords;
				else break;
			}
			if(foundWords===this.queryWords.length)return 0x40;
		}
		// check if haystack contains query
		return pos>=0?0x80:NO_MATCH;
	}
	matchAsCharacters(haystack:string):number{
		if(!this.text||this.text.length>haystack.length)return NO_MATCH;
		const chars=[...this.text];let initials=0,all=0,start=true;
		for(const c of haystack){
			// check if individual letters of query start words in haystack
			if(start){if(c===chars[initials])initials++;start=false;}
			else if(isSpace(c))start=true;
			// check if individual letters of query are in haystack
			if(c===chars[all])all++;
		}
		return initials>=chars.length?0x100:all>=chars.length?0x200:NO_MATCH;
	}
	clear():void{this.rawText='';this.text='';this.queryWords=[];}
	set(query:string):void{
		this.text='';this.queryWords=[];
		this.rawText=query;
		if(!this.rawText)return;
		this.text=normalize(this.rawText);
		// std::stringstream >> splits on the C locale isspace set
		this.queryWords=this.text.split(/[ \t\n\v\f\r]+/).filter(Boolean);
	}
}

// the normalized strings Launcher::Launcher stores for Launcher::search
export interface LauncherSearchFields {name:string;genericName:string;comment:string;keywords:string[];command:string}
export function launcherSearchFields(entry:DesktopEntry,showName=true):LauncherSearchFields{
	let name=entry.name??'',generic=entry.genericName??'';
	if(!showName&&generic)[name,generic]=[generic,name];
	const details=entry.comment??generic;
	return {name:normalize(name),genericName:normalize(generic),comment:normalize(details),
		keywords:entry.keywords.filter(Boolean).map(normalize),command:entry.exec?normalize(entry.exec):''};
}
// Launcher::search
export function searchLauncherFields(fields:LauncherSearchFields,query:Query):number{
	// sort matches in names first
	let match=query.match(fields.name);
	if(match!==NO_MATCH)return (match|0x400)>>>0;
	match=query.matchAsCharacters(fields.name);
	if(match!==NO_MATCH)return (match|0x400)>>>0;
	match=query.match(fields.genericName);
	if(match!==NO_MATCH)return (match|0x800)>>>0;
	// sort matches in comments next
	match=query.match(fields.comment);
	if(match!==NO_MATCH)return (match|0x1000)>>>0;
	// sort matches in keywords next
	for(const keyword of fields.keywords){
		match=query.match(keyword);
		if(match!==NO_MATCH)return (match|0x2000)>>>0;
	}
	// sort matches in executables last
	match=query.match(fields.command);
	if(match!==NO_MATCH)return (match|0x4000)>>>0;
	return NO_MATCH;
}
export function launcherScore(entry:DesktopEntry,query:Query,showName=true):number{
	return searchLauncherFields(launcherSearchFields(entry,showName),query);
}
