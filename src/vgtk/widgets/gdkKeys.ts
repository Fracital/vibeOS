// GTK 3.24.53 (f90db0289333) gdk/gdkkeys.c, gdk/gdkkeynames.c and gdk/gdkkeyuni.c:
// keyval names, case conversion and the keysym/Unicode tables as the
// Broadway GDK of the wasm build links them. Data is in gdkKeyTables.ts.
import {gdkKeysByKeyval,gdkKeysymToUnicodeTab,gdkUnicodeToKeysymTab} from './gdkKeyTables';

// gdk/gdktypes.h GdkModifierType
export const GDK_SHIFT_MASK=1<<0;
export const GDK_LOCK_MASK=1<<1;
export const GDK_CONTROL_MASK=1<<2;
export const GDK_MOD1_MASK=1<<3;
export const GDK_MOD2_MASK=1<<4;
export const GDK_MOD3_MASK=1<<5;
export const GDK_MOD4_MASK=1<<6;
export const GDK_MOD5_MASK=1<<7;
export const GDK_SUPER_MASK=1<<26;
export const GDK_HYPER_MASK=1<<27;
export const GDK_META_MASK=1<<28;
export const GDK_RELEASE_MASK=1<<30;
export const GDK_MODIFIER_MASK=0x5c001fff;
export const GDK_KEY_VoidSymbol=0xffffff;

interface GdkKey { keyval:number; name:string }
const pairs=(table:string):[number,string][]=>table.split(' ').map(entry=>{
	const colon=entry.indexOf(':');
	return [parseInt(entry.slice(0,colon),16),entry.slice(colon+1)];
});
const keysByKeyval:GdkKey[]=pairs(gdkKeysByKeyval).map(([keyval,name])=>({keyval,name}));
// keyname-table.h gdk_keys_by_name holds the same entries in strcmp order;
// the names are unique ASCII, so code unit order is strcmp order.
const keysByName:GdkKey[]=[...keysByKeyval].sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
const numberPairs=(table:string):[number,number][]=>pairs(table).map(([a,b])=>[a,parseInt(b,16)]);
const keysymToUnicode=numberPairs(gdkKeysymToUnicodeTab);
const unicodeToKeysym=numberPairs(gdkUnicodeToKeysymTab);

// The wasm32 libc is musl, whose bsearch() probes nel/2 and narrows from
// there. by_keyval ends with VoidSymbol (0xffffff) after larger keyvals,
// so the probe order decides which lookups succeed, as in the C build.
export function muslBsearch<T>(nel:number,at:(index:number)=>T,compare:(entry:T)=>number):number{
	let base=0;
	while(nel>0){
		const probe=base+Math.floor(nel/2);
		const sign=compare(at(probe));
		if(sign<0)nel=Math.floor(nel/2);
		else if(sign>0){base=probe+1;nel-=Math.floor(nel/2)+1;}
		else return probe;
	}
	return -1;
}

// gdkkeynames.c _gdk_keyval_name
export function gdkKeyvalName(keyval:number):string|undefined{
	keyval>>>=0;
	// Check for directly encoded 24-bit UCS characters:
	if(((keyval&0xff000000)>>>0)===0x01000000)return 'U+'+(keyval&0x00ffffff).toString(16).toUpperCase().padStart(4,'0');
	// gdk_keys_keyval_compare subtracts the two keyvals as int
	let found=muslBsearch(keysByKeyval.length,i=>keysByKeyval[i],entry=>(keyval|0)-(entry.keyval|0));
	if(found>=0){
		while(found>0&&keysByKeyval[found-1].keyval===keyval)found--;
		return keysByKeyval[found].name;
	}
	if(keyval!==0)return '0x'+keyval.toString(16);
	return undefined;
}

// gdkkeynames.c _gdk_keyval_from_name
export function gdkKeyvalFromName(keyvalName:string):number{
	if(keyvalName.startsWith('XF86'))keyvalName=keyvalName.slice(4);
	const found=muslBsearch(keysByName.length,i=>keysByName[i],entry=>keyvalName<entry.name?-1:keyvalName>entry.name?1:0);
	return found>=0?keysByName[found].keyval:GDK_KEY_VoidSymbol;
}

// glib g_unichar_tolower and g_unichar_toupper use the one-character
// mapping: an uppercase with no single character (U+00DF) keeps the input;
// lowercase U+0130 takes the first character of its special casing.
// Only letters of the source case (Ll for toupper, Lu for tolower) and
// titlecase letters are mapped; a circled letter (So) stays as it is.
export function unicharCase(c:number,upper:boolean):number{
	if(c>0x10ffff||c>=0xd800&&c<=0xdfff)return c;
	const s=String.fromCodePoint(c);
	if(!(upper?/^[\p{Ll}\p{Lt}]$/u:/^[\p{Lu}\p{Lt}]$/u).test(s))return c;
	const mapped=upper?s.toUpperCase():s.toLowerCase();
	const chars=[...mapped];
	if(chars.length!==1&&upper){
		// Greek with ypogegrammeni: the full uppercase is two characters,
		// the simple one (UnicodeData) is the prosgegrammeni capital.
		if(c>=0x1f80&&c<=0x1fa7&&(c&0xf)<8)return c+8;
		if(c===0x1fb3||c===0x1fc3||c===0x1ff3)return c+9;
		return c;
	}
	return chars[0]?.codePointAt(0)??c;
}

// gdkkeys.c gdk_keyval_convert_case
export function gdkKeyvalConvertCase(symbol:number):{lower:number;upper:number}{
	symbol>>>=0;
	let xlower=symbol,xupper=symbol;
	// Check for directly encoded 24-bit UCS characters:
	if(((symbol&0xff000000)>>>0)===0x01000000){
		return {lower:gdkUnicodeToKeyval(unicharCase(symbol&0x00ffffff,false)),upper:gdkUnicodeToKeyval(unicharCase(symbol&0x00ffffff,true))};
	}
	switch(symbol>>>8){
		case 0: // Latin 1
			if(symbol>=0x41&&symbol<=0x5a)xlower+=0x61-0x41;
			else if(symbol>=0x61&&symbol<=0x7a)xupper-=0x61-0x41;
			else if(symbol>=0xc0&&symbol<=0xd6)xlower+=0xe0-0xc0;
			else if(symbol>=0xe0&&symbol<=0xf6)xupper-=0xe0-0xc0;
			else if(symbol>=0xd8&&symbol<=0xde)xlower+=0xf8-0xd8;
			else if(symbol>=0xf8&&symbol<=0xfe)xupper-=0xf8-0xd8;
			break;
		case 1: // Latin 2
			// Assume the KeySym is a legal value (ignore discontinuities)
			if(symbol===0x1a1)xlower=0x1b1;
			else if(symbol>=0x1a3&&symbol<=0x1a6)xlower+=0x1b3-0x1a3;
			else if(symbol>=0x1a9&&symbol<=0x1ac)xlower+=0x1b9-0x1a9;
			else if(symbol>=0x1ae&&symbol<=0x1af)xlower+=0x1be-0x1ae;
			else if(symbol===0x1b1)xupper=0x1a1;
			else if(symbol>=0x1b3&&symbol<=0x1b6)xupper-=0x1b3-0x1a3;
			else if(symbol>=0x1b9&&symbol<=0x1bc)xupper-=0x1b9-0x1a9;
			else if(symbol>=0x1be&&symbol<=0x1bf)xupper-=0x1be-0x1ae;
			else if(symbol>=0x1c0&&symbol<=0x1de)xlower+=0x1e0-0x1c0;
			else if(symbol>=0x1e0&&symbol<=0x1fe)xupper-=0x1e0-0x1c0;
			break;
		case 2: // Latin 3
			// Assume the KeySym is a legal value (ignore discontinuities)
			if(symbol>=0x2a1&&symbol<=0x2a6)xlower+=0x2b1-0x2a1;
			else if(symbol>=0x2ab&&symbol<=0x2ac)xlower+=0x2bb-0x2ab;
			else if(symbol>=0x2b1&&symbol<=0x2b6)xupper-=0x2b1-0x2a1;
			else if(symbol>=0x2bb&&symbol<=0x2bc)xupper-=0x2bb-0x2ab;
			else if(symbol>=0x2c5&&symbol<=0x2de)xlower+=0x2e5-0x2c5;
			else if(symbol>=0x2e5&&symbol<=0x2fe)xupper-=0x2e5-0x2c5;
			break;
		case 3: // Latin 4
			// Assume the KeySym is a legal value (ignore discontinuities)
			if(symbol>=0x3a3&&symbol<=0x3ac)xlower+=0x3b3-0x3a3;
			else if(symbol>=0x3b3&&symbol<=0x3bc)xupper-=0x3b3-0x3a3;
			else if(symbol===0x3bd)xlower=0x3bf;
			else if(symbol===0x3bf)xupper=0x3bd;
			else if(symbol>=0x3c0&&symbol<=0x3de)xlower+=0x3e0-0x3c0;
			else if(symbol>=0x3e0&&symbol<=0x3fe)xupper-=0x3e0-0x3c0;
			break;
		case 6: // Cyrillic
			// Assume the KeySym is a legal value (ignore discontinuities)
			if(symbol>=0x6b1&&symbol<=0x6bf)xlower-=0x6b1-0x6a1;
			else if(symbol>=0x6a1&&symbol<=0x6af)xupper+=0x6b1-0x6a1;
			else if(symbol>=0x6e0&&symbol<=0x6ff)xlower-=0x6e0-0x6c0;
			else if(symbol>=0x6c0&&symbol<=0x6df)xupper+=0x6e0-0x6c0;
			break;
		case 7: // Greek
			// Assume the KeySym is a legal value (ignore discontinuities)
			if(symbol>=0x7a1&&symbol<=0x7ab)xlower+=0x7b1-0x7a1;
			else if(symbol>=0x7b1&&symbol<=0x7bb&&symbol!==0x7b6&&symbol!==0x7ba)xupper-=0x7b1-0x7a1;
			else if(symbol>=0x7c1&&symbol<=0x7d9)xlower+=0x7e1-0x7c1;
			else if(symbol>=0x7e1&&symbol<=0x7f9&&symbol!==0x7f3)xupper-=0x7e1-0x7c1;
			break;
	}
	return {lower:xlower,upper:xupper};
}

// gdkkeys.c gdk_keyval_to_upper
export function gdkKeyvalToUpper(keyval:number):number{return gdkKeyvalConvertCase(keyval).upper;}

// gdkkeys.c gdk_keyval_to_lower
export function gdkKeyvalToLower(keyval:number):number{return gdkKeyvalConvertCase(keyval).lower;}

// gdkkeyuni.c gdk_keyval_to_unicode
export function gdkKeyvalToUnicode(keyval:number):number{
	keyval>>>=0;
	// First check for Latin-1 characters (1:1 mapping)
	if(keyval>=0x0020&&keyval<=0x007e||keyval>=0x00a0&&keyval<=0x00ff)return keyval;
	// Also check for directly encoded 24-bit UCS characters:
	if(((keyval&0xff000000)>>>0)===0x01000000)return keyval&0x00ffffff;
	// binary search in table
	let min=0,max=keysymToUnicode.length-1;
	while(max>=min){
		const mid=(min+max)>>1;
		if(keysymToUnicode[mid][0]<keyval)min=mid+1;
		else if(keysymToUnicode[mid][0]>keyval)max=mid-1;
		else return keysymToUnicode[mid][1];
	}
	// No matching Unicode value found
	return 0;
}

// gdkkeyuni.c gdk_unicode_to_keyval
export function gdkUnicodeToKeyval(wc:number):number{
	wc>>>=0;
	// First check for Latin-1 characters (1:1 mapping)
	if(wc>=0x0020&&wc<=0x007e||wc>=0x00a0&&wc<=0x00ff)return wc;
	// Binary search in table
	let min=0,max=unicodeToKeysym.length-1;
	while(max>=min){
		const mid=(min+max)>>1;
		if(unicodeToKeysym[mid][1]<wc)min=mid+1;
		else if(unicodeToKeysym[mid][1]>wc)max=mid-1;
		else return unicodeToKeysym[mid][0];
	}
	// No matching keysym value found, return Unicode value plus 0x01000000
	// (a convention introduced in the UTF-8 work on xterm).
	return (wc|0x01000000)>>>0;
}
