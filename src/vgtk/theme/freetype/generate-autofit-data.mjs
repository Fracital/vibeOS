// Generate afData.ts from the pinned FreeType 2.13.3 autofit sources:
// each script's coverage ranges, its writing system and blue stringset, the
// blue strings themselves, and non-base ranges. af_glyph_styles assigns the
// first covering script in af_script_classes order; a glyph covered by no
// script gets the dummy writing system and no hinting.
// Usage: node generate-autofit-data.mjs FREETYPE_AUTOFIT_DIR > afData.ts
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
const A=process.argv[2]??'/home/dev/src/vibeos/.parity/xfce-gtk3-build/fontconfig-chain/freetype/freetype-2.13.3/src/autofit';
const read=f=>readFileSync(resolve(A,f),'utf8');
const script=read('afscript.h'),styles=read('afstyles.h'),ranges=read('afranges.c'),blueC=read('afblue.c'),blueH=read('afblue.h');

// Decode a C string literal body ("\xNN" and plain chars) to UTF-8 text.
const cstr=(body)=>{
	const bytes=[];
	for(const m of body.matchAll(/\\x([0-9A-Fa-f]{2})|\\(.)|([^\\"])/g)){
		if(m[1]!==undefined)bytes.push(parseInt(m[1],16));
		else if(m[2]!==undefined)bytes.push({n:10,t:9,'0':0}[m[2]]??m[2].charCodeAt(0));
		else bytes.push(m[3].charCodeAt(0));
	}
	return Buffer.from(bytes).toString('utf8');
};

// Script order (af_script_classes order == afscript.h SCRIPT order) and each
// script's standard characters (the last SCRIPT() argument).
const scriptOrder=[],standard={};
for(const m of script.matchAll(/^ {2}SCRIPT\(\s*(\w+),[\s\S]*?HINTING_\w+,\s*((?:"(?:[^"\\]|\\.)*"\s*)+)\)/gm)){
	scriptOrder.push(m[1]);
	standard[m[1]]=[...m[2].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(s=>cstr(s[1])).join('').replace(/\s+/g,'');
}

// Per script tag: writing system and blue stringset. Most scripts are
// declared through META_STYLE_LATIN (expanded by the preprocessor, so the
// _dflt STYLE is not textually present); their default style always uses
// AF_BLUE_STRINGSET_<SCRIPT> and the Latin writing system. The handful with
// an explicit STYLE( <tag>_dflt, ...) (hani is CJK; indic scripts) are read
// directly. The default style's blue stringset name is the uppercase tag.
const meta={};
for(const m of styles.matchAll(/STYLE\(\s*(\w+?)_dflt,\s+\w+,\s*"[^"]*",\s*AF_WRITING_SYSTEM_(\w+),\s*AF_SCRIPT_\w+,\s*AF_BLUE_STRINGSET_(\w+),/g))
	meta[m[1]]={ws:m[2],blue:m[3]};
for(const m of styles.matchAll(/META_STYLE_LATIN\(\s*(\w+),/g))
	meta[m[1]]??={ws:'LATIN',blue:m[1].toUpperCase()};

const rangeArray=(name)=>{
	const m=new RegExp('af_'+name+'\\[\\]\\s*=\\s*\\{([\\s\\S]*?)\\};').exec(ranges);
	if(!m)return [];
	return [...m[1].matchAll(/AF_UNIRANGE_REC\(\s*0x([0-9A-Fa-f]+),\s*0x([0-9A-Fa-f]+)\s*\)/g)]
		.map(r=>[parseInt(r[1],16),parseInt(r[2],16)]).filter(([a,b])=>a||b);
};

// Blue strings: enum name -> UTF-8 codepoint string (afblue.c af_blue_strings
// is a flat char array; afblue.h gives each string's byte offset).
const offsets={};
for(const m of blueH.matchAll(/(AF_BLUE_STRING_\w+)\s*=\s*(\d+)/g))offsets[m[1]]=Number(m[2]);
const flat=blueC.match(/af_blue_strings\[\]\s*=\s*\{([\s\S]*?)\};/)[1];
// af_blue_strings is a flat char array of 'x' / '\xNN' / '\0' literals.
// Parse them in order; byte offsets in afblue.h index into it.
const bytes=[];
for(const m of flat.matchAll(/'(\\x[0-9A-Fa-f]{2}|\\0|\\.|[^'\\])'/g)){
	const t=m[1];
	if(t.startsWith('\\x'))bytes.push(parseInt(t.slice(2),16));
	else if(t==='\\0')bytes.push(0);
	else if(t==='\\n')bytes.push(10);
	else if(t==='\\t')bytes.push(9);
	else if(t==='\\\\')bytes.push(92);
	else bytes.push(t.charCodeAt(t.length-1));
}
const blueString=(name)=>{
	const start=offsets[name];if(start===undefined)return undefined;
	let end=start;while(end<bytes.length&&bytes[end]!==0)end++;
	return Buffer.from(bytes.slice(start,end)).toString('utf8');
};

// Blue stringsets: AF_BLUE_STRINGSET_X -> ordered [stringEnum, properties].
const setOffsets={};
for(const m of blueH.matchAll(/(AF_BLUE_STRINGSET_\w+)\s*=\s*(\d+)/g))setOffsets[m[1]]=Number(m[2]);
const setList=[...blueC.match(/af_blue_stringsets\[\]\s*=\s*\{([\s\S]*?)\};/)[1]
	.matchAll(/\{\s*(AF_BLUE_STRING_\w+),\s*([^}]*?)\}/g)].map(m=>({str:m[1],props:m[2]}));
const propFlags={TOP:1,SUB_TOP:2,NEUTRAL:4,X_HEIGHT:8,LONG:16};
const stringset=(name)=>{
	const start=setOffsets['AF_BLUE_STRINGSET_'+name];if(start===undefined)return [];
	const out=[];
	for(let i=start;i<setList.length;i++){
		if(setList[i].str==='AF_BLUE_STRING_MAX')break;
		let flags=0;for(const [k,v] of Object.entries(propFlags))if(new RegExp('AF_BLUE_PROPERTY_LATIN_'+k+'\\b').test(setList[i].props))flags|=v;
		out.push([blueString(setList[i].str)??'',flags]);
	}
	return out;
};

// Only scripts FreeType can actually hint here: latin and cjk writing systems
// (dummy and indic produce no latin blue zones).
const out=[];
for(const tag of scriptOrder){
	const info=meta[tag];if(!info)continue;
	if(info.ws!=='LATIN'&&info.ws!=='CJK')continue;
	out.push({tag,ws:info.ws,ranges:rangeArray(tag+'_uniranges'),nonbase:rangeArray(tag+'_nonbase_uniranges'),blues:info.ws==='LATIN'?stringset(info.blue):[]});
}
const esc=s=>JSON.stringify(s);
let ts='// Generated by generate-autofit-data.mjs from FreeType 2.13.3 autofit\n';
ts+='// sources (afscript.h, afstyles.h, afranges.c, afblue.c). Do not edit by\n';
ts+='// hand; rerun the generator against the pinned FreeType tree.\n';
ts+='// Blue flags use the shipped aflatin.ts encoding (TOP=2, NEUTRAL=8,\n';
ts+='// X_HEIGHT/adjustment=16, SUB_TOP=32), not the raw afblue property bits.\n';
ts+='export interface AfBlueZone {chars:string;flags:number}\n';
ts+='export interface AfScriptData {tag:string;cjk:boolean;standard:string;ranges:readonly (readonly [number,number])[];nonbase:readonly (readonly [number,number])[];blues:readonly AfBlueZone[]}\n';
ts+='// Scripts in af_script_classes order; the first covering a codepoint wins.\n';
ts+='export const afScripts:readonly AfScriptData[]=[\n';
// afblue property bits -> shipped aflatin flag encoding.
const flag=f=>(f&1?2:0)|(f&4?8:0)|(f&8?16:0)|(f&2?32:0);
for(const s of out){
	ts+=' {tag:'+esc(s.tag)+',cjk:'+(s.ws==='CJK')+',standard:'+esc(standard[s.tag]??'')+',ranges:['+s.ranges.map(r=>'['+r[0]+','+r[1]+']').join(',')+'],';
	ts+='nonbase:['+s.nonbase.map(r=>'['+r[0]+','+r[1]+']').join(',')+'],';
	ts+='blues:['+s.blues.map(([chars,f])=>'{chars:'+esc(chars.replace(/\s+/g,''))+',flags:'+flag(f)+'}').join(',')+']},\n';
}
ts+='];\n';
process.stdout.write(ts);
