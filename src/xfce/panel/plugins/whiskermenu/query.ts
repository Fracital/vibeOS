// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/query.cpp and launcher.cpp.
// Matching scores in the same order as upstream. GLib Unicode casefold differs
// from JS lowercasing for a small set of Unicode characters.
import type {DesktopEntry} from '../../../../vgtk/platform/types.ts';
export const NO_MATCH=0xffffffff;
export const normalize=(text:string)=>text.normalize('NFD').toLowerCase().replace(/ß/g,'ss').replace(/ς/g,'σ');
const boundary=(s:string,pos:number)=>pos===0||/\s/u.test(s[pos-1]??'');
export class Query {
	readonly normalized:string;
	readonly words:string[];
	constructor(readonly raw:string){this.normalized=normalize(raw);this.words=this.normalized.split(/\s+/u).filter(Boolean);}
	match(haystack:string):number{
		const q=this.normalized;
		if(!q||q.length>haystack.length)return NO_MATCH;
		const pos=haystack.indexOf(q);
		if(pos===0)return haystack.length===q.length?4:8;
		if(pos>=0&&boundary(haystack,pos))return 0x10;
		if(this.words.length>1){
			let start=0,found=true;
			for(const word of this.words){start=haystack.indexOf(word,start);if(start<0||!boundary(haystack,start)){found=false;break;}}
			if(found)return 0x20;
			if(this.words.every(word=>{const p=haystack.indexOf(word);return p>=0&&boundary(haystack,p);}))return 0x40;
		}
		return pos>=0?0x80:NO_MATCH;
	}
	matchAsCharacters(haystack:string):number{
		if(!this.normalized||this.normalized.length>haystack.length)return NO_MATCH;
		const chars=[...this.normalized];let initials=0,all=0,start=true;
		for(const c of haystack){
			if(start){if(c===chars[initials])initials++;start=false;}
			else if(/\s/u.test(c))start=true;
			if(c===chars[all])all++;
		}
		return initials===chars.length?0x100:all===chars.length?0x200:NO_MATCH;
	}
}
export function launcherScore(entry:DesktopEntry,query:Query,showName=true):number{
	const name=normalize(!showName&&entry.genericName?entry.genericName:entry.name);
	const generic=normalize(!showName&&entry.genericName?entry.name:entry.genericName??'');
	const nameScore=query.match(name);
	if(nameScore!==NO_MATCH)return nameScore|0x400;
	const chars=query.matchAsCharacters(name);
	if(chars!==NO_MATCH)return chars|0x400;
	for(const [value,flag] of [[generic,0x800],[normalize(entry.comment??generic),0x1000]] as const){
		const score=query.match(value);if(score!==NO_MATCH)return score|flag;
	}
	for(const keyword of entry.keywords){const score=query.match(normalize(keyword));if(score!==NO_MATCH)return score|0x2000;}
	const command=query.match(normalize(entry.exec??''));
	return command===NO_MATCH?NO_MATCH:command|0x4000;
}
