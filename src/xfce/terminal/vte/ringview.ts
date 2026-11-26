// VTE 0.76.6 src/ringview.cc/hh: copy rows with context, run paragraph BiDi.
// Copyright (C) 2018-2019 Egmont Koblinger
// SPDX-License-Identifier: LGPL-3.0-or-later
import { BidiRow,BidiRunner,PARAGRAPH_LENGTH_MAX,type BidiEngine } from './bidi.ts';
import { RowData } from './vterowdata.ts';
import type { Ring } from './ring.ts';
export class RingView {
	private rows:RowData[]=[];
	private bidirows:BidiRow[]=[];
	private top=0;
	private start=0;
	private len=1;
	private width=80;
	private ring?:Ring;
	private invalid=true;
	private enableBidi=true;
	private enableShaping=true;
	completeBidi=true;
	constructor(readonly engine?:BidiEngine){}
	pause():void {this.rows=[];this.bidirows=[];this.invalid=true;}
	setRing(ring:Ring):void {if(this.ring!==ring){this.ring=ring;this.invalidate();}}
	setWidth(width:number):void {if(this.width!==width){this.width=width;this.invalidate();}}
	setRows(start:number,len:number):void {if(this.start!==start||this.len!==len){this.start=start;this.len=len;this.invalidate();}}
	setEnableBidi(enable:boolean):void {if(this.enableBidi!==enable){this.enableBidi=enable;this.invalidate();}}
	setEnableShaping(enable:boolean):void {if(this.enableShaping!==enable){this.enableShaping=enable;this.invalidate();}}
	invalidate():void {this.invalid=true;}
	getRow(row:number):RowData|undefined {return this.rows[row-this.top];}
	getBidiRow(row:number):BidiRow {const b=this.bidirows[row-this.top];if(!b)throw new RangeError('row outside ring view');return b;}
	update():void {
		if(!this.invalid)return;
		const ring=this.ring;if(!ring)throw new Error('RingView requires Ring');
		let row=this.start;
		for(let i=0;i<PARAGRAPH_LENGTH_MAX&&ring.isSoftWrapped(row-1);i++)row--;
		this.top=row;this.rows=[];this.bidirows=[];
		while(row<this.start+this.len+PARAGRAPH_LENGTH_MAX){
			const data=ring.contains(row)?ring.index(row):undefined,copy=new RowData();
			if(data){
				data.copy(copy);
				if(copy.len>this.width){let j=this.width;while(j>0&&copy.get(j)?.attr.fragment())j--;copy.shrink(j);}
			}
			this.rows.push(copy);this.bidirows.push(new BidiRow());row++;
			if(row>=this.start+this.len&&!data?.attr.softWrapped)break;
		}
		const runner=new BidiRunner(this.width,this.engine);
		let top=0;this.completeBidi=true;
		for(let row=0;row<this.rows.length;row++)if(!this.rows[row].attr.softWrapped||row===this.rows.length-1){
			this.completeBidi=runner.paragraph(this.rows.slice(top,row+1),this.bidirows.slice(top,row+1),this.enableBidi,this.enableShaping)&&this.completeBidi;
			top=row+1;
		}
		this.invalid=false;
	}
}
