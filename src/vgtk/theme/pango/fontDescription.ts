// Pango 1.56.4 fonts.c: pango_font_description_from_string, field maps and
// pango_font_description_merge, plus the PangoContext default description
// (pango-context.c: "serif", 12 pt). A layout's description is merged onto
// the context default; context metrics use the parsed description as is.
import type {PangoFontDescription} from '../fontDescription.js';

export const MASK={FAMILY:1,STYLE:2,VARIANT:4,WEIGHT:8,STRETCH:16,SIZE:32,GRAVITY:64,VARIATIONS:128,FEATURES:256} as const;
export interface PangoDescriptionFields {
	/** Comma-separated family_name split as Fontconfig adds it, or null. */
	families:string[]|null;
	/** Pango units (PANGO_SCALE 1024), points unless absolute. */
	size:number;
	absolute:boolean;
	weight:number;
	style:number;
	stretch:number;
	variant:number;
	gravity:number;
	variations:string|null;
	features:string|null;
	mask:number;
}
type FieldMap=readonly (readonly [number,string])[];
const styleMap:FieldMap=[[0,''],[0,'Roman'],[1,'Oblique'],[2,'Italic']];
const variantMap:FieldMap=[[0,''],[1,'Small-Caps'],[2,'All-Small-Caps'],[3,'Petite-Caps'],[4,'All-Petite-Caps'],[5,'Unicase'],[6,'Title-Caps']];
const weightMap:FieldMap=[[100,'Thin'],[200,'Ultra-Light'],[200,'Extra-Light'],[300,'Light'],[350,'Semi-Light'],[350,'Demi-Light'],[380,'Book'],[400,''],[400,'Regular'],
	[500,'Medium'],[600,'Semi-Bold'],[600,'Demi-Bold'],[700,'Bold'],[800,'Ultra-Bold'],[800,'Extra-Bold'],[900,'Heavy'],[900,'Black'],[1000,'Ultra-Heavy'],[1000,'Extra-Heavy'],[1000,'Ultra-Black'],[1000,'Extra-Black']];
const stretchMap:FieldMap=[[0,'Ultra-Condensed'],[1,'Extra-Condensed'],[2,'Condensed'],[3,'Semi-Condensed'],[4,''],[5,'Semi-Expanded'],[6,'Expanded'],[7,'Extra-Expanded'],[8,'Ultra-Expanded']];
const gravityMap:FieldMap=[[0,'Not-Rotated'],[0,'South'],[2,'Upside-Down'],[2,'North'],[1,'Rotated-Left'],[1,'East'],[3,'Rotated-Right'],[3,'West']];
const stretchNames=['ultra-condensed','extra-condensed','condensed','semi-condensed','normal','semi-expanded','expanded','extra-expanded','ultra-expanded'];
const isSpace=(c:string)=>c===' '||c==='\t'||c==='\n'||c==='\v'||c==='\f'||c==='\r';
const lower=(c:string)=>c>='A'&&c<='Z'?String.fromCharCode(c.charCodeAt(0)+32):c;

// field_matches: case-insensitive, a '-' in the map entry may be skipped.
function fieldMatches(s1:string,s2:string):boolean{
	let i=0,j=0,n=s2.length;
	while(n&&i<s1.length&&j<s2.length){
		const c1=lower(s1[i]),c2=lower(s2[j]);
		if(c1!==c2){if(c1==='-'){i++;continue;}return false;}
		i++;j++;n--;
	}
	return n===0&&i===s1.length;
}
// strtol base 10 over the whole word, value in [0, INT_MAX].
function parseInt32(word:string):number|undefined{
	const m=/^[\t\n\v\f\r ]*([+-]?)(\d+)$/.exec(word);
	if(!m)return;
	const v=Number((m[1]==='-'?'-':'')+m[2]);
	return v>=0&&v<=0x7fffffff?v:undefined;
}
function findField(what:string,map:FieldMap,word:string):number|undefined{
	let had=false;
	if(word.length>what.length&&word.startsWith(what)&&word[what.length]==='='){word=word.slice(what.length+1);had=true;}
	for(const [value,name] of map)if(name&&fieldMatches(name,word))return value;
	return had?parseInt32(word):undefined;
}
function findFieldAny(word:string,desc:PangoDescriptionFields):boolean{
	if(fieldMatches('Normal',word))return true;
	const fields:[string,FieldMap,'weight'|'style'|'stretch'|'variant'|'gravity',number][]=[['weight',weightMap,'weight',MASK.WEIGHT],['style',styleMap,'style',MASK.STYLE],
		['stretch',stretchMap,'stretch',MASK.STRETCH],['variant',variantMap,'variant',MASK.VARIANT],['gravity',gravityMap,'gravity',MASK.GRAVITY]];
	for(const [what,map,key,mask] of fields){
		const v=findField(what,map,word);
		if(v!==undefined){desc[key]=v;desc.mask|=mask;return true;}
	}
	return false;
}
// g_ascii_strtod: the C-locale prefix strtod accepts (decimal with
// exponent, hexadecimal, inf, infinity, nan). Returns value and length.
export function asciiStrtod(word:string):[number,number]{
	const m=/^[\t\n\v\f\r ]*([+-]?)(?:(0[xX](?:[0-9a-fA-F]+\.?[0-9a-fA-F]*|\.[0-9a-fA-F]+)(?:[pP][+-]?\d+)?)|((?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)|(inf(?:inity)?)|(nan(?:\([0-9A-Za-z_]*\))?))/i.exec(word);
	if(!m)return [0,0];
	const sign=m[1]==='-'?-1:1;
	if(m[3]!==undefined)return [sign*Number(m[3]),m[0].length];
	if(m[4]!==undefined)return [sign*Infinity,m[0].length];
	if(m[5]!==undefined)return [NaN,m[0].length];
	const hex=/^0[xX]([0-9a-fA-F]*)\.?([0-9a-fA-F]*)(?:[pP]([+-]?\d+))?$/.exec(m[2])!;
	let v=0;for(const c of hex[1])v=v*16+parseInt(c,16);
	let f=1/16;for(const c of hex[2]){v+=parseInt(c,16)*f;f/=16;}
	return [sign*v*Math.pow(2,Number(hex[3]??0)),m[0].length];
}
function parseSize(word:string):{size:number;absolute:boolean}|undefined{
	const [size,used]=asciiStrtod(word);
	if(used&&(used===word.length||used+2===word.length&&word.slice(used)==='px')&&size>=0&&size<=1000000)
		return {size:Math.trunc(size*1024+0.5),absolute:used<word.length};
}
// getword: the last word of str[0..last), stopping at spaces and stop chars.
function getword(str:string,last:number,stop:string):[number,number]{
	while(last>0&&isSpace(str[last-1]))last--;
	let start=last;
	while(start>0&&!isSpace(str[start-1])&&!stop.includes(str[start-1]))start--;
	return [start,last-start];
}
export function emptyDescription():PangoDescriptionFields{
	return {families:null,size:0,absolute:false,weight:400,style:0,stretch:4,variant:0,gravity:0,variations:null,features:null,mask:0};
}
export function fontDescriptionFromString(str:string):PangoDescriptionFields{
	const desc=emptyDescription();
	desc.mask=MASK.STYLE|MASK.WEIGHT|MASK.VARIANT|MASK.STRETCH;
	let last=str.length,[p,len]=getword(str,last,'');
	if(len){
		if(str[p]==='#'){desc.features=str.slice(p+1,p+len);desc.mask|=MASK.FEATURES;last=p;}
		else if(str[p]==='@'){desc.variations=str.slice(p+1,p+len);desc.mask|=MASK.VARIATIONS;last=p;}
	}
	[p,len]=getword(str,last,',');
	if(len){
		if(!(desc.mask&MASK.FEATURES)&&str[p]==='#'){desc.features=str.slice(p+1,p+len);desc.mask|=MASK.FEATURES;last=p;}
		else if(!(desc.mask&MASK.VARIATIONS)&&str[p]==='@'){desc.variations=str.slice(p+1,p+len);desc.mask|=MASK.VARIATIONS;last=p;}
	}
	[p,len]=getword(str,last,',');
	if(len){
		const size=parseSize(str.slice(p,p+len));
		if(size){desc.size=size.size;desc.absolute=size.absolute;desc.mask|=MASK.SIZE;last=p;}
	}
	[p,len]=getword(str,last,',');
	while(len){
		if(!findFieldAny(str.slice(p,p+len),desc))break;
		last=p;[p,len]=getword(str,last,',');
	}
	while(last>0&&isSpace(str[last-1]))last--;
	if(last>0&&str[last-1]===',')last--;
	while(last>0&&isSpace(str[last-1]))last--;
	let start=0;
	while(start<last&&isSpace(str[start]))start++;
	if(start!==last){
		// g_strstrip trims ASCII whitespace around each family.
		desc.families=str.slice(start,last).split(',').map(f=>f.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g,''));
		desc.mask|=MASK.FAMILY;
	}
	return desc;
}
/** pango_font_description_merge (and merge_static) by set-field mask. */
export function mergeDescription(desc:PangoDescriptionFields,merge:PangoDescriptionFields,replace:boolean):PangoDescriptionFields{
	const out={...desc};
	const take=replace?merge.mask:merge.mask&~desc.mask;
	if(take&MASK.FAMILY&&merge.families)out.families=merge.families.slice();
	if(take&MASK.STYLE)out.style=merge.style;
	if(take&MASK.VARIANT)out.variant=merge.variant;
	if(take&MASK.WEIGHT)out.weight=merge.weight;
	if(take&MASK.STRETCH)out.stretch=merge.stretch;
	if(take&MASK.SIZE){out.size=merge.size;out.absolute=merge.absolute;}
	if(take&MASK.GRAVITY)out.gravity=merge.gravity;
	if(take&MASK.VARIATIONS&&merge.variations!==null)out.variations=merge.variations;
	if(take&MASK.FEATURES&&merge.features!==null)out.features=merge.features;
	out.mask=desc.mask|merge.mask;
	return out;
}
/** pango_context_init's font description. */
export function contextDefaultDescription():PangoDescriptionFields{
	return {...emptyDescription(),families:['serif'],size:12*1024,mask:MASK.FAMILY|MASK.STYLE|MASK.VARIANT|MASK.WEIGHT|MASK.STRETCH|MASK.SIZE};
}
/** The font map's view: families, logical size and the matching fields. */
export function resolvedDescription(d:PangoDescriptionFields):PangoFontDescription{
	return {families:d.families?d.families.slice():[],size:d.size/1024,absolute:d.absolute,weight:d.weight,
		style:d.style===2?'italic':d.style===1?'oblique':'normal',stretch:stretchNames[d.stretch]??'normal',unsupported:[]};
}
/** Layout font: the parsed description merged onto the context default. */
export function layoutDescription(description:string):PangoFontDescription{
	return resolvedDescription(mergeDescription(contextDefaultDescription(),fontDescriptionFromString(description),true));
}
/** pango_context_get_metrics(context, layout desc): no context merge. */
export function metricsDescription(description:string):PangoFontDescription{
	return resolvedDescription(fontDescriptionFromString(description));
}
