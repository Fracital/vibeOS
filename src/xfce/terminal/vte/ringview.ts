// VTE 0.76.6 src/ringview.cc/hh: copy rows with context, run paragraph BiDi.
// Copyright (C) 2018-2019 Egmont Koblinger
// SPDX-License-Identifier: LGPL-3.0-or-later
import { BidiRow,BidiRunner,PARAGRAPH_LENGTH_MAX,type BidiEngine } from './bidi.ts';
import { RowData } from './vterowdata.ts';
import type { Ring } from './ring.ts';
const EMPTY_ROW=new RowData();
export class RingView {
	private rows:RowData[]=[];
	private rowPool:RowData[]=[];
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
	pause():void {this.rows=[];this.rowPool=[];this.bidirows=[];this.invalid=true;}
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
		this.top=row;this.rows.length=0;
		let count=0;
		while(row<this.start+this.len+PARAGRAPH_LENGTH_MAX){
			const data=ring.contains(row)?ring.index(row):undefined;
			let entry:RowData;
			if(!data){
				entry=EMPTY_ROW;
			}else{
				// Ring.index() returns a single reusable cachedRow for frozen rows
				// (such as scrollback and all rows after ring.rewrap on resize), so
				// each RingView slot must hold its own copy.
				let copy=this.rowPool[count];
				if(!copy){copy=new RowData();this.rowPool[count]=copy;}
				data.copy(copy);
				if(copy.len>this.width){
					let j=this.width;while(j>0&&copy.get(j)?.attr.fragment())j--;copy.shrink(j);
				}
				entry=copy;
			}
			this.rows.push(entry);
			if(count>=this.bidirows.length)this.bidirows.push(new BidiRow());
			count++;row++;
			if(row>=this.start+this.len&&!data?.attr.softWrapped)break;
		}
		this.bidirows.length=count;
		const runner=new BidiRunner(this.width,this.engine);
		let top=0;this.completeBidi=true;
		for(let r=0;r<this.rows.length;r++)if(!this.rows[r].attr.softWrapped||r===this.rows.length-1){
			this.completeBidi=runner.paragraph(this.rows.slice(top,r+1),this.bidirows.slice(top,r+1),this.enableBidi,this.enableShaping)&&this.completeBidi;
			top=r+1;
		}
		this.invalid=false;
	}
}
