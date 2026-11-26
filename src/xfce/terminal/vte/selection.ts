// VTE 0.76.6 src/vte.cc: logical selection endpoints and text extraction.
// SPDX-License-Identifier: LGPL-3.0-or-later
// Visual/logical BiDi mapping and pointer integration belong to RingView/view.
import type { Terminal } from './vte.ts';
import type { VisualPosition } from './ring.ts';
import { appendToString,getBase } from './vteunistr.ts';
export type HalfPosition=VisualPosition&{half:0|1};
export type SelectionType='char'|'word'|'line';
export type Span={start:VisualPosition;end:VisualPosition};
const compare=(a:VisualPosition,b:VisualPosition)=>a.row-b.row||a.col-b.col;
const compareHalf=(a:HalfPosition,b:HalfPosition)=>compare(a,b)||a.half-b.half;
export class Selection {
	type: SelectionType='char';
	block=false;
	origin?: HalfPosition;
	last?: HalfPosition;
	resolved?: Span;
	selecting=false;
	hadDelta=false;
	wordCharExceptions='-#%&+,./=?@\\_~·';
	private primary='';
	constructor(readonly t: Terminal){}
	deselectAll(): void {this.resolved=undefined;this.origin=undefined;this.last=undefined;}
	private row(row:number){return this.t.screen.rowData.index(row);}
	private cell(col:number,row:number){return this.row(row)?.get(col);}
	private isWordChar(c:number):boolean{
		const s=String.fromCodePoint(c);
		if(/[\p{L}\p{N}]/u.test(s))return true;
		if(/[\p{Cc}\p{Cf}\p{Cn}\p{Cs}\p{Z}]/u.test(s))return false;
		return this.wordCharExceptions.includes(s);
	}
	private isSameClass(ac:number,ar:number,bc:number,br:number):boolean{
		const a=this.cell(ac,ar);
		if(!a||!a.c)return false;
		if(ar===br){
			let a2=ac,b2=bc;
			while(a2>0&&this.cell(a2,ar)?.attr.fragment())a2--;
			while(b2>0&&this.cell(b2,br)?.attr.fragment())b2--;
			if(a2===b2)return true;
		}
		if(!this.isWordChar(getBase(a.c)))return false;
		const b=this.cell(bc,br);
		return !!b?.c&&this.isWordChar(getBase(b.c));
	}
	resolveSelectionEndpoint(pos:HalfPosition,after:boolean):VisualPosition{
		let {row,col,half}=pos;
		const t=this.t;
		if(this.block)return {row,col:Math.max(0,Math.min(t.columns,col+half))};
		switch(this.type){
			case 'char':{
				if(col<0)col=0;
				else if(col>=t.columns){col=0;row++;}
				else{
					let begin=col,end=col+1;
					const data=this.row(row),len=data?.nonemptyLength()??0;
					if(data&&col<len){
						while(begin>0&&data.get(begin)?.attr.fragment())begin--;
						end=begin+data.get(begin)!.attr.columns();
					}
					col=col*2+half<begin+end?begin:end;
					if(col>len){col=0;row++;}
				}
				break;
			}
			case 'word':{
				let data=this.row(row),len=data?.nonemptyLength()??0;
				if(col<0){
					data=this.row(row-1);len=data?.nonemptyLength()??0;
					if(row>0&&data?.attr.softWrapped&&len>0&&this.isSameClass(len-1,row-1,0,row)){
						if(!after){col=len-1;row--;}else col=0;
					}else return {row,col:0};
				}else if(col>=len){
					if(data?.attr.softWrapped){
						if(len>0&&this.isSameClass(len-1,row,0,row+1)){
							if(!after)col=len-1;else{col=0;row++;}
						}else return {row:row+1,col:0};
					}else return after?{row:row+1,col:0}:{row,col:len};
				}
				if(!after){
					while(true){
						for(;col>0;col--)if(!this.isSameClass(col-1,row,col,row))break;
						if(col>0||row===0)break;
						data=this.row(row-1);if(!data?.attr.softWrapped)break;
						len=data.nonemptyLength();
						if(!this.isSameClass(len-1,row-1,col,row))break;
						col=len-1;row--;
					}
				}else{
					while(true){
						data=this.row(row);if(!data)break;
						len=data.nonemptyLength();const soft=data.attr.softWrapped;
						for(;col<len-1;col++)if(!this.isSameClass(col,row,col+1,row))break;
						if(col<len-1||!soft||!this.isSameClass(col,row,0,row+1))break;
						col=0;row++;
					}
					col++;
				}
				break;
			}
			case 'line':
				if(!after){while(row>0&&t.screen.rowData.isSoftWrapped(row-1))row--;}
				else{while(t.screen.rowData.contains(row)&&t.screen.rowData.isSoftWrapped(row))row++;row++;}
				col=0;break;
		}
		return {row,col};
	}
	resolveSelection():void{
		if(!this.origin||!this.last||this.origin.row<0||this.last.row<0){this.resolved=undefined;return;}
		const a=this.origin,b=this.last;
		let start:VisualPosition,end:VisualPosition;
		if(this.block){
			const left=a.col*2+a.half<=b.col*2+b.half?a:b,right=left===a?b:a;
			start=this.resolveSelectionEndpoint({...left,row:Math.min(a.row,b.row)},false);
			end=this.resolveSelectionEndpoint({...right,row:Math.max(a.row,b.row)},true);
			if(start.col===end.col){this.resolved=undefined;return;}
		}else{
			const first=compareHalf(a,b)<=0?a:b,last=first===a?b:a;
			start=this.resolveSelectionEndpoint(first,false);end=this.resolveSelectionEndpoint(last,true);
			if(compare(start,end)>=0){this.resolved=undefined;return;}
		}
		this.resolved={start,end};this.hadDelta=true;
	}
	startSelection(pos:HalfPosition,type:SelectionType,block=false):void{
		this.block=block;this.type=block?'char':type;this.origin=this.last={...pos};
		this.selecting=true;this.hadDelta=false;this.resolveSelection();
	}
	modifySelection(pos:HalfPosition):void{
		if(!this.selecting||!this.last||compareHalf(pos,this.last)===0)return;
		this.last={...pos};this.resolveSelection();
	}
	maybeEndSelection():boolean{
		if(!this.selecting)return false;
		if(this.resolved&&this.hadDelta)this.primary=this.getSelectedText();
		this.selecting=false;return true;
	}
	selectAll():void{
		this.deselectAll();this.block=false;this.hadDelta=true;
		const ring=this.t.screen.rowData;
		this.resolved={start:{row:ring.delta(),col:0},end:{row:ring.next(),col:0}};
		this.primary=this.getSelectedText();
	}
	selectText(start:VisualPosition,end:VisualPosition):void{
		this.deselectAll();this.type='char';this.block=false;this.hadDelta=true;
		if(compare(start,end)<0)this.resolved={start:{...start},end:{...end}};
		this.primary=this.getSelectedText();
	}
	cellIsSelectedLog(col:number,row:number):boolean{
		const s=this.resolved;if(!s)return false;
		if(this.block){
			while(col>0&&this.cell(col,row)?.attr.fragment())col--;
			return row>=s.start.row&&row<=s.end.row&&col>=s.start.col&&col<s.end.col;
		}
		const p={row,col};return compare(p,s.start)>=0&&compare(p,s.end)<0;
	}
	getText(start:VisualPosition,end:VisualPosition,block:boolean,preserveEmpty=false):string{
		const t=this.t;
		let text='';
		let col=block?0:Math.max(start.col,0);
		for(let row=start.row;row<=end.row;row++,col=0){
			const data=this.row(row),lineLast=!block&&row===end.row?end.col:t.columns;
			let lastEmpty=text.length,lastNonempty=text.length,lastEmptyCol=-1;
			if(data){
				for(;col<lineLast&&col<data.len;col++){
					if(block&&(col<start.col||col>=end.col))continue;
					const cell=data.get(col)!;
					if(cell.attr.fragment())continue;
					if(cell.c===0){text+=preserveEmpty?'\0':' ';lastEmpty=text.length;lastEmptyCol=col;}
					else{text+=appendToString(cell.c);lastNonempty=text.length;}
				}
			}
			if(lastEmpty>lastNonempty&&data){
				let c=lastEmptyCol+1;
				for(;c<data.len;c++){const cell=data.get(c)!;if(!cell.attr.fragment()&&cell.c!==0)break;}
				if(c===data.len)text=text.slice(0,lastNonempty);
			}
			if(block||(row<end.row&&!t.screen.rowData.isSoftWrapped(row)))text+='\n';
		}
		return text;
	}
	getSelectedText():string{
		const s=this.resolved;return s?this.getText(s.start,s.end,this.block):'';
	}
	deselectIfChanged():void{
		if(this.resolved&&this.getSelectedText()!==this.primary)this.deselectAll();
	}
}
