// GLib 2.86.0 gunidecomp.c and Unicode 16.0.0 tables. Canonical decomposition,
// ordering, Hangul and composition, with full casefold from CaseFolding.txt.
// Algorithm: Copyright (C) 1999, 2000 Tom Tromey; 2000 Red Hat, Inc.
// LGPL-2.1-or-later; data license in UNICODE.LICENSE.
import { combiningClasses, canonicalDecomposition, compatibilityDecomposition, caseFolding, compositionPairs } from './thunar-unicode-data';

const numberTable = (records:string) => new Map(records.split(' ').map(record=>{
	const [key,value]=record.split(':');return [parseInt(key,16),parseInt(value,16)] as const;
}));
const sequenceTable = (records:string) => new Map(records.split(' ').map(record=>{
	const [key,value]=record.split(':');return [parseInt(key,16),value.split('.').map(x=>parseInt(x,16))] as const;
}));
const ccc=numberTable(combiningClasses), canonical=sequenceTable(canonicalDecomposition);
const compatibility=sequenceTable(compatibilityDecomposition), folding=sequenceTable(caseFolding), compositions=numberTable(compositionPairs);
const cc=(cp:number)=>ccc.get(cp)??0;
const SBase=0xac00,LBase=0x1100,VBase=0x1161,TBase=0x11a7,LCount=19,VCount=21,TCount=28,NCount=VCount*TCount,SCount=LCount*NCount;
const codepoints=(text:string)=>Array.from(text,c=>c.codePointAt(0)!);
function fromCodepoints(points:readonly number[]):string {
	let result='';
	for(let i=0;i<points.length;i+=1024)result+=String.fromCodePoint(...points.slice(i,i+1024));
	return result;
}
function combine(a:number,b:number):number|undefined {
	const l=a-LBase,v=b-VBase,s=a-SBase,t=b-TBase;
	if(l>=0&&l<LCount&&v>=0&&v<VCount)return SBase+(l*VCount+v)*TCount;
	if(s>=0&&s<SCount&&s%TCount===0&&t>0&&t<TCount)return a+t;
	return compositions.get(a*0x110000+b);
}
export function normalizeUnicode(text:string,mode:'NFD'|'NFKD'|'NFC'|'NFKC'):string {
	const compat=mode==='NFKD'||mode==='NFKC',compose=mode==='NFC'||mode==='NFKC';
	const points:number[]=[];
	for(const cp of codepoints(text)){
		let values:readonly number[];
		const s=cp-SBase;
		if(s>=0&&s<SCount){
			const tail=s%TCount;
			values=[LBase+Math.floor(s/NCount),VBase+Math.floor((s%NCount)/TCount),...(tail?[TBase+tail]:[])];
		}else values=(compat?compatibility.get(cp):undefined)??canonical.get(cp)??[cp];
		for(const value of values){
			points.push(value);
			const cls=cc(value);
			if(cls===0)continue;
			// Canonical ordering: stable, never moves across a starter.
			for(let i=points.length-1;i>0&&cc(points[i-1])>cls;i--){
				points[i]=points[i-1];points[i-1]=value;
			}
		}
	}
	if(!compose||points.length===0)return fromCodepoints(points);
	const output:number[]=[points[0]];
	let starter=0,lastClass=cc(points[0]);
	for(let i=1;i<points.length;i++){
		const value=points[i],cls=cc(value);
		const composed=(lastClass===0||lastClass<cls)?combine(output[starter],value):undefined;
		if(composed!==undefined){output[starter]=composed;continue}
		if(cls===0)starter=output.length;
		output.push(value);lastClass=cls;
	}
	return fromCodepoints(output);
}
export function casefoldUnicode(text:string):string{
	return fromCodepoints(codepoints(text).flatMap(cp=>folding.get(cp)??[cp]));
}
export function stripCombiningCharacters(text:string):string{
	return fromCodepoints(codepoints(text).filter(cp=>cc(cp)===0));
}
