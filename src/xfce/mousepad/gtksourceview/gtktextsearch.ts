// GTK 3.24 gtk/gtktextiter.c: gtk_text_iter_forward_search with
// GTK_TEXT_SEARCH_TEXT_ONLY | GTK_TEXT_SEARCH_VISIBLE_ONLY and optionally
// GTK_TEXT_SEARCH_CASE_INSENSITIVE, the literal search of
// GtkSourceSearchContext (basic_forward_search).
// Copyright (C) 2000 Red Hat, Inc.
// SPDX-License-Identifier: LGPL-2.1-or-later
// Works on the visible characters of a buffer range, one string per
// Unicode scalar value, with GtkTextBuffer line breaks (\n, \r, \r\n, U+2029).
import {textParagraphs,type TextParagraph} from '../../../vgtk/widgets/textBuffer';
import {caselessNormalize,gUnicharIsMark} from './gunicode';

const length=(text:string)=>{let n=0;for(const _ of text)n++;return n;};

// strbreakup: split after each "\n", keeping it; casefold and NFD when caseless
function strbreakup(text:string,caseInsensitive:boolean):string[]{
	const lines:string[]=[];
	let rest=text;
	for(let at=rest.indexOf('\n');at>=0;at=rest.indexOf('\n')){
		lines.push(rest.slice(0,at+1));
		rest=rest.slice(at+1);
	}
	if(rest)lines.push(rest);
	return caseInsensitive?lines.map(caselessNormalize):lines;
}
// exact_prefix_cmp: the prefix must not end inside a base character and its marks
function exactPrefixCmp(text:string,at:number,prefix:string):boolean{
	if(!text.startsWith(prefix,at))return false;
	const next=text.codePointAt(at+prefix.length);
	return next===undefined||!gUnicharIsMark(String.fromCodePoint(next));
}
// pointer_from_offset_skipping_decomp: offset into the caseless form back to
// a character offset of the original
function offsetSkippingDecomp(chars:readonly string[],offset:number):number{
	let p=0;
	while(offset>0){offset-=length(caselessNormalize(chars[p]));p++;}
	return p;
}
// utf8_strcasestr: character offset of the first caseless occurrence, or -1
function utf8Strcasestr(haystack:readonly string[],needle:string):number{
	const caseless=caselessNormalize(haystack.join(''));
	const needleLength=length(needle);
	if(needleLength===0)return 0;
	if(length(caseless)<needleLength)return -1;
	let i=0;
	for(let at=0;at<caseless.length;i++){
		if(exactPrefixCmp(caseless,at,needle))return offsetSkippingDecomp(haystack,i);
		at+=caseless.codePointAt(at)!>0xffff?2:1;
	}
	return -1;
}
// utf8_caselessnmatch: whether the normalized s2 starts the normalized s1
function utf8Caselessnmatch(s1:string,s2:string):boolean{
	return caselessNormalize(s1).startsWith(caselessNormalize(s2));
}

export class GtkTextSearch{
	private readonly paragraphs:TextParagraph[];
	private readonly lines:string[];
	constructor(private readonly chars:readonly string[],needle:string,private readonly caseInsensitive:boolean){
		this.paragraphs=textParagraphs(chars);
		this.lines=strbreakup(needle,caseInsensitive);
	}
	// gtk_text_iter_forward_line: the start of the next line, or undefined
	// at the last line (where GTK moves to the end and returns FALSE)
	private nextLine(at:number):number{
		let lo=0,hi=this.paragraphs.length-1;
		while(lo<hi){const mid=(lo+hi+1)>>1;if(this.paragraphs[mid].start<=at)lo=mid;else hi=mid-1;}
		return lo+1<this.paragraphs.length?this.paragraphs[lo+1].start:this.chars.length;
	}
	// forward_chars_with_skipping with skip_decomp: a caseless needle line
	// counts the characters of each decomposition
	private forwardSkipping(at:number,count:number,skipDecomp:boolean):number{
		let i=count;
		while(i>0){
			if(at>=this.chars.length)return at;
			if(skipDecomp)i-=length(caselessNormalize(this.chars[at]))-1;
			at++;i--;
		}
		return at;
	}
	// lines_match
	private linesMatch(start:number,k:number,first:boolean):[number,number]|null{
		const needle=this.lines[k];
		if(needle===undefined||needle==='')return [start,start];
		const next=this.nextLine(start);
		if(next===start)return null;
		const line=this.chars.slice(start,next);
		const text=line.join('');
		let offset:number;
		if(first){
			if(!this.caseInsensitive){const at=text.indexOf(needle);offset=at<0?-1:length(text.slice(0,at));}
			else offset=utf8Strcasestr(line,needle);
		}else{
			const matches=this.caseInsensitive?utf8Caselessnmatch(text,needle):text.startsWith(needle);
			offset=matches?0:-1;
		}
		if(offset<0)return null;
		const matchStart=start+offset;
		const matchEnd=this.forwardSkipping(matchStart,length(needle),this.caseInsensitive);
		const rest=this.linesMatch(matchEnd,k+1,false);
		return rest?[matchStart,rest[1]]:null;
	}
	// gtk_text_iter_forward_search: [start, end) of the first match whose
	// start is at or after `from` and whose end is not after `limit`
	forward(from:number,limit=this.chars.length):[number,number]|null{
		if(from>=limit||!this.lines.length)return null;
		let search=from;
		for(;;){
			if(search>=limit)return null;
			const match=this.linesMatch(search,0,true);
			if(match)return match[1]<=limit?match:null;
			const next=this.nextLine(search);
			if(next>=this.chars.length)return null;
			search=next;
		}
	}
}
