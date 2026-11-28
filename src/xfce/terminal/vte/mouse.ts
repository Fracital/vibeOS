// VTE 0.76.6 vte.cc mouse reporting, selection, smooth scroll and click paths.
// SPDX-License-Identifier: LGPL-3.0-or-later
import type {Terminal} from './vte.ts';
import type {HalfPosition} from './selection.ts';
import {RingView} from './ringview.ts';
import type {BidiEngine} from './bidi.ts';
import {keymapMap,SHIFT,ALT,CONTROL} from './keymap.ts';
export interface MousePoint {x:number;y:number;modifiers:number}
export interface MousePress extends MousePoint {button:1|2|3;count:1|2|3}
export interface MouseRelease extends MousePoint {button:1|2|3}
export interface MouseGeometry {cellWidth:number;cellHeight:number;usableHeight:number}
export interface MouseOptions {
	geometry:()=>MouseGeometry;dragThreshold?:number;engine?:BidiEngine;inputEnabled?:()=>boolean;
	primaryPasteEnabled?:()=>boolean;pastePrimary:()=>void;copyPrimary:(text:string)=>void;
	focus:()=>void;contextMenu:(event:MousePoint)=>boolean;selectionReading?:(enabled:boolean)=>void;
	hover?:(idx:number,uri?:string)=>void;
}
const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));
const cmp=(a:HalfPosition,b:HalfPosition)=>a.row-b.row||a.col-b.col||a.half-b.half;
const swap=(a:number,b:number,n:number)=>(n<=a&&a<b)||(n>=a&&a>b);
export class TerminalMouse {
	private pending?:MousePoint;
	private block=false;
	private handled=0;
	private pressed=0;
	private last:MousePoint={x:0,y:0,modifiers:0};
	private autoScroll?:ReturnType<typeof setInterval>;
	constructor(readonly t:Terminal,readonly options:MouseOptions){}
	private get inputEnabled():boolean{return this.options.inputEnabled?.()!==false;}
	private get tracking():number{
		const m=this.t.modesPrivate;
		return m.enabled('XTERM_MOUSE_ANY_EVENT')?5:m.enabled('XTERM_MOUSE_BUTTON_EVENT')?4:m.enabled('XTERM_MOUSE_VT220_HIGHLIGHT')?3:m.enabled('XTERM_MOUSE_VT220')?2:m.enabled('XTERM_MOUSE_X10')?1:0;
	}
	private firstRow():number{
		const h=this.options.geometry().cellHeight;return Math.floor(Math.round(this.t.screen.scrollDelta*h)/h);
	}
	private lastRow():number{
		const {cellHeight:h,usableHeight}=this.options.geometry(),s=this.t.screen;
		return Math.min(s.insertDelta+this.t.rows-1,Math.floor((Math.round(s.scrollDelta*h)+Math.max(0,usableHeight-1))/h));
	}
	private rowAt(y:number):number{
		const h=this.options.geometry().cellHeight;return Math.floor((Math.round(this.t.screen.scrollDelta*h)+y)/h);
	}
	private coords(p:MousePoint):{row:number;col:number}{
		return {row:clamp(this.rowAt(p.y),this.firstRow(),this.lastRow()),col:clamp(Math.floor(p.x/this.options.geometry().cellWidth),0,this.t.columns-1)};
	}
	private rowView(row:number):RingView{
		const rv=new RingView(this.options.engine);rv.setRing(this.t.screen.rowData);rv.setWidth(this.t.columns);rv.setRows(row,1);rv.update();return rv;
	}
	private halfCoords(p:MousePoint,block=this.block):HalfPosition{
		const w=this.options.geometry().cellWidth,row=this.rowAt(p.y);
		let col=p.x<0?-1:p.x>=this.t.columns*w?this.t.columns:Math.floor(p.x/w);
		let half:0|1=p.x<0?1:p.x>=this.t.columns*w?0:Math.floor(p.x*2/w)%2 as 0|1;
		if(!block){
			const confined=clamp(row,this.firstRow(),this.lastRow()),b=this.rowView(confined).getBidiRow(confined);
			if(b.visIsRtl(col))half=half===0?1:0;
			col=b.vis2log(col);
		}
		return {row,col,half};
	}
	private confine(p:MousePoint):MousePoint{
		let {x,y}=p;const {cellWidth:w,cellHeight:h,usableHeight}=this.options.geometry(),s=this.t.screen;
		const yStop=Math.min(usableHeight,(s.insertDelta+this.t.rows)*h-Math.round(s.scrollDelta*h));
		if(y<0){y=0;if(!this.block)x=0;}
		else if(y>=yStop){y=yStop-1;if(!this.block)x=this.t.columns*w-1;}
		return {...p,x:clamp(x,0,this.t.columns*w-1),y};
	}
	private feed(p:MousePoint,button:number,drag=false,release=false):boolean{
		const {row,col}=this.coords(p),s=this.t.screen,m=this.t.modesPrivate;
		if(row<s.insertDelta)return false;
		let cb=button===0?3:button<=3?button-1:button===4?64:65;
		const sgr=m.enabled('XTERM_MOUSE_EXT_SGR');
		if(release&&!sgr)cb=3;
		if(this.tracking>=2){
			if(p.modifiers&SHIFT)cb|=4;if(p.modifiers&ALT)cb|=8;if(p.modifiers&CONTROL)cb|=16;
		}
		if(drag)cb|=32;
		const cx=col+1,cy=row-s.insertDelta+1;
		if(sgr)this.t.send('\x1b[<'+cb+';'+cx+';'+cy+(release?'m':'M'));
		else if(cx<=223&&cy<=223)this.t.events.send?.(Uint8Array.of(27,91,77,32+cb,32+cx,32+cy));
		return true;
	}
	private updateHover(p:MousePoint):void{
		if(!this.options.hover){const {row,col}=this.coords(p);this.t.hyperlinkHiliteUpdate(this.t.selection.selecting?undefined:{row,col:this.rowView(row).getBidiRow(row).vis2log(col)});return;}
		const {row,col}=this.coords(p),b=this.rowView(row).getBidiRow(row),logical=b.vis2log(col);
		// hyperlink_hilite_update: no highlight while selecting or autohidden
		this.t.hyperlinkHiliteUpdate(this.t.selection.selecting?undefined:{row,col:logical});
		const {idx,hyperlink}=this.t.allowHyperlink?{idx:this.t.hyperlinkHoverIdx,hyperlink:this.t.hyperlinkHoverUri}:{idx:0,hyperlink:undefined};
		this.options.hover(idx,hyperlink);this.t.events.changed?.();
	}
	private start(p:MousePoint,type:'char'|'word'|'line'):void{
		this.pending=undefined;this.t.selection.startSelection(this.halfCoords(p),type,this.block);
		this.options.selectionReading?.(false);this.t.events.changed?.();
	}
	private extend(p:MousePoint):void{
		const sel=this.t.selection,n=this.halfCoords(p),a=sel.origin,b=sel.last;
		if(!a||!b)return;
		if(this.block){
			if(swap(a.row,b.row,n.row))[a.row,b.row]=[b.row,a.row];
			if(swap(a.col*2+a.half,b.col*2+b.half,n.col*2+n.half)){
				[a.col,b.col]=[b.col,a.col];[a.half,b.half]=[b.half,a.half];
			}
		}else if((cmp(n,a)<=0&&cmp(a,b)<0)||(cmp(n,a)>=0&&cmp(a,b)>0))[sel.origin,sel.last]=[b,a];
		sel.selecting=true;this.options.selectionReading?.(false);sel.modifySelection(n);this.t.events.changed?.();
	}
	press(event:MousePress):boolean{
		const {button,count,modifiers}=event,mask=1<<(button-1),sel=this.t.selection,shift=Boolean(modifiers&SHIFT);
		let handled=false;
		if(count===1){
			if(button===1){
				this.options.focus();
				if(this.tracking===0||shift){
					if(this.tracking===0&&shift&&sel.resolved){this.block=sel.block;this.extend(event);}
					else{sel.deselectAll();this.pending=event;this.block=Boolean(modifiers&CONTROL);}
					handled=true;this.t.events.changed?.();
				}
			}else if(button===2&&(shift||this.tracking===0)&&this.options.primaryPasteEnabled?.()!==false){this.options.pastePrimary();handled=true;}
			else if(button===3&&(modifiers&7)===SHIFT)handled=this.options.contextMenu(event);
			if(handled)this.handled|=mask;else this.handled&=~mask;
			if(!handled&&this.tracking>=1&&this.inputEnabled)handled=this.feed(event,button);
		}else if(button===1&&(this.handled&1)!==0){this.start(event,count===2?'word':'line');handled=true;}
		if(!handled&&button===3&&(modifiers&7)===0&&(this.pressed&3)===0)handled=this.options.contextMenu(event);
		this.pressed|=mask;this.last=event;this.updateHover(event);return handled;
	}
	motion(event:MousePoint):boolean{
		const sel=this.t.selection;
		if(this.pending){
			const d=this.options.dragThreshold??8;
			if(Math.abs(event.x-this.pending.x)<=d&&Math.abs(event.y-this.pending.y)<=d)return true;
			this.start(this.pending,'char');
		}
		let handled=false;
		if(sel.selecting&&(this.handled&1)!==0){
			sel.modifySelection(this.halfCoords(this.confine(event)));handled=true;this.t.events.changed?.();
			const height=this.options.geometry().usableHeight;
			this.stopAutoScroll();
			if(event.y<0||event.y>=height){this.last=event;this.autoScrollStep();this.autoScroll=setInterval(()=>this.autoScrollStep(),50);}
		}else if(this.inputEnabled&&this.tracking>=4){
			const old=this.coords(this.last),n=this.coords(event);
			if(this.tracking>=5||this.pressed!==0&&(old.row!==n.row||old.col!==n.col)){
				const button=this.pressed&1?1:this.pressed&2?2:this.pressed&4?3:0;
				handled=this.feed(event,button,true);
			}
		}
		this.last=event;this.updateHover(event);return handled;
	}
	release(event:MouseRelease):boolean{
		const {button}=event,mask=1<<(button-1);let handled=false;
		this.stopAutoScroll();
		if(button===1&&(this.handled&1)!==0){
			const sel=this.t.selection;
			if(sel.selecting){
				if(sel.resolved&&sel.hadDelta)this.options.copyPrimary(sel.getSelectedText());
				sel.maybeEndSelection();this.options.selectionReading?.(true);handled=true;
			}else handled=this.pending!==undefined;
			this.pending=undefined;
		}else if(button===2){handled=Boolean(this.handled&2);this.handled&=~2;}
		if(!handled&&this.inputEnabled&&this.tracking>=2)handled=this.feed(event,button,false,true);
		this.pressed&=~mask;this.last=event;this.t.events.changed?.();this.updateHover(event);return handled;
	}
	scroll(dy:number,event:MousePoint):boolean{
		this.t.mouseSmoothScrollDelta+=dy;
		if(this.tracking!==0){
			const count=Math.trunc(this.t.mouseSmoothScrollDelta);this.t.mouseSmoothScrollDelta-=count;
			for(let i=0;i<Math.abs(count);i++)this.feed({...this.last,modifiers:event.modifiers},count>0?5:4);
			return true;
		}
		const v=Math.max(1,Math.ceil(this.t.rows/10)),m=this.t.modesPrivate;
		if(this.t.screen===this.t.alternate&&m.enabled('XTERM_ALTBUF_SCROLL')){
			const count=Math.trunc(v*this.t.mouseSmoothScrollDelta);this.t.mouseSmoothScrollDelta-=count/v;
			const code=keymapMap(count>0?'Down':'Up',event.modifiers,m.enabled('DEC_APPLICATION_CURSOR_KEYS'),m.enabled('DEC_APPLICATION_KEYPAD'));
			if(code)for(let i=0;i<Math.abs(count);i++)this.t.send(code);
			return true;
		}
		this.t.setScrollValue(this.t.screen.scrollDelta+v*this.t.mouseSmoothScrollDelta);this.t.mouseSmoothScrollDelta=0;return true;
	}
	private autoScrollStep():void{
		const {y}=this.last,delta=y<0?-1:y>=this.options.geometry().usableHeight?1:0;
		if(delta){this.t.setScrollValue(this.t.screen.scrollDelta+delta);this.t.selection.modifySelection(this.halfCoords(this.confine(this.last)));this.t.events.changed?.();}
	}
	private stopAutoScroll():void{if(this.autoScroll!==undefined){clearInterval(this.autoScroll);this.autoScroll=undefined;}}
	dispose():void{this.stopAutoScroll();if(this.t.selection.selecting){this.t.selection.maybeEndSelection();this.options.selectionReading?.(true);}}
}
