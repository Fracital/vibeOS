// Thunar 4.21.7 c5787ce8, thunar-gobject-extensions.c (202-263).
// GPL-2.0-or-later; see THUNAR.LICENSE.
import { normalizeUnicode, casefoldUnicode, stripCombiningCharacters } from './thunar-unicode';

export function utf8NormalizeForSearch(text:string,stripDiacritics:boolean,casefold:boolean):string|null{
	if([...text].some(c=>{const cp=c.codePointAt(0)!;return cp>=0xd800&&cp<=0xdfff})||text.includes('\0'))return null;
	const stripped=stripDiacritics?stripCombiningCharacters(normalizeUnicode(text,'NFD')):text;
	const normalized=normalizeUnicode(stripped,'NFKC');
	return casefold?casefoldUnicode(normalized):normalized;
}

// GLib g_pattern_spec_match_string: only * and ? are special; a question mark
// consumes one Unicode character, not one UTF-16 code unit. No regex syntax.
export function patternMatch(pattern:string,text:string):boolean{
	const p=Array.from(pattern),s=Array.from(text);
	let i=0,j=0,star=-1,retry=0;
	while(j<s.length){
		if(p[i]==='*'){star=i++;retry=j}
		else if(i<p.length&&(p[i]==='?'||p[i]===s[j])){i++;j++}
		else if(star>=0){i=star+1;j=++retry}
		else return false;
	}
	while(p[i]==='*')i++;
	return i===p.length;
}

// thunar_g_strescape (thunar-gobject-extensions.c:136): g_strescape over the
// UTF-8 bytes leaves spaces alone, so a backslash goes before each space for
// the chooser dialog's custom command entry to keep a path as one argument
export function gStrescape(source:string):string{
	const named:Record<number,string>={8:'b',12:'f',10:'n',13:'r',9:'t',11:'v',92:'\\',34:'"'};
	let escaped='';
	for(const byte of new TextEncoder().encode(source)){
		if(byte===0)break;
		if(named[byte]!==undefined)escaped+='\\'+named[byte];
		else if(byte<0x20||byte>=0o177)escaped+='\\'+(byte>>6&7)+(byte>>3&7)+(byte&7);
		else escaped+=String.fromCharCode(byte);
	}
	return escaped.replaceAll(' ','\\ ');
}
