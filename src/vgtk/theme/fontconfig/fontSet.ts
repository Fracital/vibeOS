// Fontconfig 2.17.1: static SFNT scan, family substitutions and matching.
// Only the family/weight/slant/coverage subset used by the Pango font map.
import {SfntFace} from '../freetype/ttload.js';
import {TrueTypeCmap} from '../freetype/ttcmap.js';
import type {PangoFontDescription} from '../fontDescription.js';
export interface FontSource {file:string;bytes:Uint8Array;index?:number}
export interface ConfigSource {file:string;xml:string}
export interface FcFace {file:string;index:number;face:SfntFace;cmap:TrueTypeCmap;families:string[];weight:number;slant:number;fixed:boolean}
export interface FcMatch {font:FcFace;syntheticOblique:boolean;syntheticBold:boolean}
const norm=(s:string)=>s.trim().toLowerCase().replace(/\s+/g,' ');
const names=(xml:string)=>[...xml.matchAll(/<family>\s*([^<]+?)\s*<\/family>/g)].map(m=>norm(m[1]));
const generic=new Set(['sans-serif','serif','monospace']);
function readNames(face:SfntFace):string[]{
 const t=face.table('name'),start=t.u16(4),out:string[]=[];
 for(const id of [16,1])for(let i=0;i<t.u16(2);i++){
  const at=6+12*i,platform=t.u16(at),lang=t.u16(at+4);
  if(t.u16(at+6)!==id||!(platform===0||platform===3)||platform===3&&lang!==0x409)continue;
  const b=t.sub(start+t.u16(at+10),t.u16(at+8));let name='';
  for(let j=0;j+1<b.bytes.length;j+=2)name+=String.fromCharCode(b.u16(j));
  if(name&&!out.includes(name))out.push(name);
 }
 if(!out.length)throw Error('No Unicode SFNT family');return out;
}
export class FcFontSet {
 readonly fonts:FcFace[];
 private readonly aliases:{family:string;prefer:string[];accept:string[];fallback:string[]}[]=[];
 private readonly substitutions=new Map<string,string>();
 private appendSans=false;
 private oblique=false;
 private embolden=false;
 constructor(sources:readonly FontSource[],configs:readonly ConfigSource[]){
  this.fonts=sources.map(s=>{const face=new SfntFace(s.bytes,s.index??0),os2=face.table('OS/2'),post=face.table('post');return {file:s.file,index:s.index??0,face,cmap:new TrueTypeCmap(face),families:readNames(face),weight:os2.u16(4),slant:os2.u16(62)&1?100:0,fixed:post.u32(12)!==0};});
  if(!this.fonts.length)throw Error('Empty font set');
  for(const {xml} of [...configs].sort((a,b)=>a.file.localeCompare(b.file))){
   const x=xml.replace(/<!--[\s\S]*?-->/g,'');
   for(const m of x.matchAll(/<alias\b[^>]*>([\s\S]*?)<\/alias>/g)){
    const body=m[1],family=names(body.split(/<(?:prefer|accept|default)>/)[0])[0];if(!family)continue;
    const get=(tag:string)=>names(new RegExp('<'+tag+'>([\\s\\S]*?)</'+tag+'>').exec(body)?.[1]??'');
    this.aliases.push({family,prefer:get('prefer'),accept:get('accept'),fallback:get('default')});
   }
   for(const m of x.matchAll(/<match\b[^>]*>([\s\S]*?)<\/match>/g)){
    const body=m[1],tests=[...body.matchAll(/<test\b([^>]*)>([\s\S]*?)<\/test>/g)],edit=/<edit\b([^>]*)>([\s\S]*?)<\/edit>/.exec(body);
    if(!edit)continue;
    const attr=(s:string,k:string)=>new RegExp('\\b'+k+'="([^"]*)"').exec(s)?.[1];
    const value=(s:string)=>/<string>\s*([^<]+)\s*<\/string>/.exec(s)?.[1];
    if(attr(edit[1],'name')==='family'&&tests.length===1&&attr(tests[0][1],'name')==='family'&&attr(edit[1],'mode')==='assign'){
     const a=value(tests[0][2]),b=value(edit[2]);if(a&&b)this.substitutions.set(norm(a),norm(b));
    }
    if(attr(edit[1],'name')==='family'&&attr(edit[1],'mode')==='append_last'&&value(edit[2])==='sans-serif'&&tests.length===3)this.appendSans=true;
    if(attr(edit[1],'name')==='matrix'&&/<double>0\.2<\/double>/.test(edit[2]))this.oblique=true;
    if(attr(edit[1],'name')==='embolden'&&/<bool>true<\/bool>/.test(edit[2]))this.embolden=true;
   }
  }
 }
 familyList(desc:PangoFontDescription):string[]{
  let f=desc.families.map(x=>this.substitutions.get(norm(x))??norm(x));
  // FcConfigSubstituteWithPat: aliases are processed once in config order.
  for(const a of this.aliases){const i=f.indexOf(a.family);if(i<0)continue;
   f.splice(i,1,...a.prefer,a.family,...a.accept);f.push(...a.fallback);
  }
  if(this.appendSans&&!f.some(x=>generic.has(x)))f.push('sans-serif');
  // Default substitutions in 49 precede preferences in 60. Resolve the
  // preferred generic families once more for newly inserted generics.
  for(const g of generic){const i=f.indexOf(g);if(i<0)continue;for(const a of this.aliases.filter(x=>x.family===g)){for(const p of a.prefer)if(!f.includes(p))f.splice(f.indexOf(g),0,p);}}
  return [...new Set(f)];
 }
 // PangoFcFontMap keeps the FcFontSort result per pattern in its fontset
 // cache. The sort reads only families, style and weight, and the font set
 // and configuration are fixed after construction, so the result is reused:
 // re-sorting for every itemized run took about 1.2 s of opening xfce4-about
 // (2026-12-01).
 private readonly sortCache=new Map<string,readonly FcMatch[]>();
 sorted(desc:PangoFontDescription):readonly FcMatch[]{
  const key=JSON.stringify([desc.families,desc.style,desc.weight]);
  let list=this.sortCache.get(key);
  if(!list){list=Object.freeze(this.sortedUncached(desc));this.sortCache.set(key,list);}
  return list;
 }
 private sortedUncached(desc:PangoFontDescription):FcMatch[]{
  const families=this.familyList(desc),wantSlant=desc.style==='normal'?0:100;
  const rank=(f:FcFace)=>Math.min(...f.families.map(n=>{const i=families.indexOf(norm(n));return i<0?10000:i;}));
  const list=[...this.fonts].sort((a,b)=>rank(a)-rank(b)||Math.abs(a.slant-wantSlant)-Math.abs(b.slant-wantSlant)||Math.abs(a.weight-desc.weight)-Math.abs(b.weight-desc.weight)||a.file.localeCompare(b.file));
  return list.map(font=>({font,syntheticOblique:this.oblique&&wantSlant!==0&&font.slant===0,syntheticBold:this.embolden&&desc.weight>=700&&font.weight<=500}));
 }
 match(desc:PangoFontDescription,codepoints:readonly number[]=[]):FcMatch{
  const sorted=this.sorted(desc);return sorted.find(m=>codepoints.every(cp=>m.font.cmap.charIndex(cp)!==0))??sorted[0];
 }
}
