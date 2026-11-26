// VTE 0.76.6 src/bidi.cc and bidi.hh, row mapping and paragraph extraction.
// Copyright (C) 2018-2019 Egmont Koblinger
// SPDX-License-Identifier: LGPL-3.0-or-later
import type { RowData } from './vterowdata.ts';
import { appendToGunichars, getBase, replaceBase } from './vteunistr.ts';
export const PARAGRAPH_LENGTH_MAX=500;
export const BIDI_IMPLICIT=1,BIDI_RTL=2,BIDI_AUTO=4,BIDI_BOX_MIRROR=8;

// Dependency contract for the same FriBidi Unicode data and shaping as VTE.
// map holds visual-to-logical indices, with -1 for combining continuation
// entries. Reordering must operate on the provided per-line offsets.
export interface BidiEngine {
	isArabic(codepoint:number):boolean;
	paragraph(chars:Uint32Array,map:Int32Array,lines:readonly number[],rtl:boolean,auto:boolean,shape:boolean):
		{chars:Uint32Array;map:Int32Array;levels:Uint8Array;rtl:boolean;maxLevel:number}|undefined;
	mirror(codepoint:number):number;
}
const mirrored2500=[
	0x00,0x01,0x02,0x03,0x04,0x05,0x06,0x07,0x08,0x09,0x0a,0x0b,0x10,0x11,0x12,0x13,
	0x0c,0x0d,0x0e,0x0f,0x18,0x19,0x1a,0x1b,0x14,0x15,0x16,0x17,0x24,0x25,0x26,0x27,
	0x28,0x29,0x2a,0x2b,0x1c,0x1d,0x1e,0x1f,0x20,0x21,0x22,0x23,0x2c,0x2e,0x2d,0x2f,
	0x30,0x32,0x31,0x33,0x34,0x36,0x35,0x37,0x38,0x3a,0x39,0x3b,0x3c,0x3e,0x3d,0x3f,
	0x40,0x41,0x42,0x44,0x43,0x46,0x45,0x47,0x48,0x4a,0x49,0x4b,0x4c,0x4d,0x4e,0x4f,
	0x50,0x51,0x55,0x56,0x57,0x52,0x53,0x54,0x5b,0x5c,0x5d,0x58,0x59,0x5a,0x61,0x62,
	0x63,0x5e,0x5f,0x60,0x64,0x65,0x66,0x67,0x68,0x69,0x6a,0x6b,0x6c,0x6e,0x6d,0x70,
	0x6f,0x72,0x71,0x73,0x76,0x75,0x74,0x77,0x7a,0x79,0x78,0x7b,0x7e,0x7d,0x7c,0x7f];
export function mirrorChar(c:number,box:boolean,engine?:BidiEngine):number {
	const b=getBase(c);
	const mirrored=b>=0x2500&&b<0x2580?(box?0x2500+mirrored2500[b-0x2500]:b):engine?.mirror(b)??b;
	return mirrored===b?c:replaceBase(c,mirrored);
}
export class BidiRow {
	private width=0;
	private logToVis=new Uint16Array(0);
	visToLog=new Uint16Array(0);
	visRtl=new Uint8Array(0);
	shapedBase=new Uint32Array(0);
	baseRtl=false;hasForeign=false;
	setWidth(width:number):void {
		this.width=Math.min(65535,width);
		if(this.width<=this.visToLog.length)return;
		let alloc=Math.max(this.visToLog.length,width,80);
		this.logToVis=new Uint16Array(alloc);this.visToLog=new Uint16Array(alloc);
		this.visRtl=new Uint8Array(alloc);this.shapedBase=new Uint32Array(alloc);
	}
	log2vis(col:number):number {return col>=0&&col<this.width?this.logToVis[col]:this.baseRtl?this.width-1-col:col;}
	vis2log(col:number):number {return col>=0&&col<this.width?this.visToLog[col]:this.baseRtl?this.width-1-col:col;}
	logIsRtl(col:number):boolean {return this.visIsRtl(this.log2vis(col));}
	visIsRtl(col:number):boolean {return col>=0&&col<this.width?Boolean(this.visRtl[col]):this.baseRtl;}
	shapedChar(col:number,c:number):number {return col>=0&&col<this.width&&this.shapedBase[col]!==0?replaceBase(c,this.shapedBase[col]):c;}
	finish():void {for(let i=0;i<this.width;i++)this.logToVis[this.visToLog[i]]=i;}
	explicit(width:number,rtl:boolean):void {
		this.baseRtl=rtl;this.hasForeign=false;this.setWidth(rtl?width:0);
		for(let i=0;i<this.width;i++){this.visToLog[i]=width-1-i;this.visRtl[i]=1;this.shapedBase[i]=0;}
		this.finish();
	}
	ensureExpanded(width:number):void {
		if(this.width!==0)return;
		this.setWidth(width);
		for(let k=0;k<width;k++){this.visToLog[k]=k;this.visRtl[k]=0;this.shapedBase[k]=0;}
		this.finish();
	}
}
export class BidiRunner {
	constructor(readonly width:number,readonly engine?:BidiEngine){}
	explicitLine(data:RowData,target:BidiRow,rtl:boolean,shape:boolean):void {
		target.explicit(this.width,rtl);
		if(!shape||!this.engine)return;
		let i=this.width-1;
		while(i>=0){
			const c=data.get(target.vis2log(i))?.c??0;
			if(!this.engine.isArabic(getBase(c))){i--;continue;}
			let j=i;
			const chars:number[]=[];
			while(j>=0){
				const c=data.get(target.vis2log(j))?.c??0;
				if(!this.engine.isArabic(getBase(c)))break;
				appendToGunichars(c,chars);j--;
			}
			const result=this.engine.paragraph(Uint32Array.from(chars),Int32Array.from(chars,(_,k)=>k),[0,chars.length],true,false,true);
			if(result){
				target.ensureExpanded(this.width);
				let k=0,vis=i;
				while(k<chars.length){
					const c=data.get(target.vis2log(vis))!.c,base=getBase(c);
					if(result.chars[k]!==base)target.shapedBase[vis]=result.chars[k];
					const codepoints:number[]=[];appendToGunichars(c,codepoints);k+=codepoints.length;vis--;
				}
			}
			i=j-1;
		}
	}
	paragraph(rows:readonly RowData[],targets:readonly BidiRow[],doBidi:boolean,shape:boolean):boolean {
		const flags=rows[0]?.attr.bidiFlags??0,rtl=Boolean(flags&BIDI_RTL);
		const explicit=(dir:boolean,sh:boolean)=>rows.forEach((row,i)=>this.explicitLine(row,targets[i],dir,sh));
		if(this.width>65535){explicit(false,false);return true;}
		if(!doBidi){explicit(false,shape);return !!this.engine||!shape||this.ascii(rows);}
		if((flags&BIDI_IMPLICIT)&&rows.length<=PARAGRAPH_LENGTH_MAX){
			if(this.engine&&this.implicitParagraph(rows,targets,shape))return true;
			if(!this.engine&&!rtl&&this.ascii(rows)){explicit(false,false);return true;}
		}
		explicit(rtl,shape);
		// The upstream explicit fallback is valid for long paragraphs or
		// when implicit mode is disabled. Missing FriBidi is not parity.
		return !!this.engine||(!(flags&BIDI_IMPLICIT)||rows.length>PARAGRAPH_LENGTH_MAX)&&(!shape||this.ascii(rows));
	}
	private ascii(rows:readonly RowData[]):boolean {
		for(const row of rows)for(let col=0;col<row.len;col++)if(row.cells[col].c>127)return false;
		return true;
	}
	implicitParagraph(rows:readonly RowData[],targets:readonly BidiRow[],shape:boolean):boolean {
		const chars:number[]=[],map:number[]=[],toTerm:number[]=[],lines=[0];
		const flags=rows[0].attr.bidiFlags;
		for(const row of rows){
			for(let tl=0;tl<row.len;tl++){
				const cell=row.cells[tl];if(cell.attr.fragment())continue;
				const old=chars.length;appendToGunichars(cell.c||32,chars);
				map.push(old);toTerm.push(tl);
				for(let k=old+1;k<chars.length;k++){map.push(-1);toTerm.push(-1);}
			}
			lines.push(chars.length);
		}
		const r=this.engine!.paragraph(Uint32Array.from(chars),Int32Array.from(map),lines,Boolean(flags&BIDI_RTL),Boolean(flags&BIDI_AUTO),shape);
		if(!r)return false;
		if(!r.rtl&&r.maxLevel===0){rows.forEach((row,i)=>this.explicitLine(row,targets[i],false,false));return true;}
		const foreign=!r.rtl||r.maxLevel>1||r.levels.some(level=>level!==1);
		for(let line=0;line<rows.length;line++){
			const row=rows[line],target=targets[line];target.baseRtl=r.rtl;target.hasForeign=foreign;target.setWidth(this.width);
			let tv=0;
			const put=(tl:number,rtl:boolean,base:number)=>{target.visToLog[tv]=tl;target.visRtl[tv]=Number(rtl);target.shapedBase[tv]=base;tv++;};
			if(r.rtl)for(;tv<this.width-row.len;)put(this.width-1-tv,true,0);
			for(let fv=lines[line];fv<lines[line+1];fv++){
				const fl=r.map[fv];if(fl===-1)continue;
				const tl=toTerm[fl],cell=row.get(tl)!;
				const rtl=Boolean(r.levels[fl]&1),columns=cell.attr.columns();
				for(let col=0;col<columns;col++)put(tl+(rtl?columns-1-col:col),rtl,r.chars[fl]);
			}
			if(!r.rtl)for(;tv<this.width;)put(tv,false,0);
			if(tv!==this.width)throw new Error('invalid FriBidi cell mapping');
			target.finish();
		}
		return true;
	}
}
