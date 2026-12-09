// VTE 0.76.6 vte.cc draw_cells, draw_rows, paint_cursor.
// SPDX-License-Identifier: LGPL-3.0-or-later
import { BOLD,ITALIC,UNDERLINE,STRIKETHROUGH,OVERLINE,REVERSE,BLINK,INVISIBLE,BOXED } from './attr.ts';
import { DEFAULT_BG,DEFAULT_FG } from './color-triple.ts';
import { RingView } from './ringview.ts';
import { BIDI_BOX_MIRROR,type BidiEngine } from './bidi.ts';
import { appendUnistr,getBase } from './vteunistr.ts';
import type { DrawingSurface,TextRequest } from './drawing-cairo.ts';
import type { Cell } from './cell.ts';
import type { Terminal } from './vte.ts';
type CursorShape='block'|'underline'|'ibeam';
type Run={attr:number;fore:number;back:number;deco:number;hyperlink:boolean;hilite:boolean;items:TextRequest[]};
export interface PaintOptions {
	usableHeight:number;bottomPadding?:number;backgroundAlpha?:number;skipClear?:boolean;
	allowBold?:boolean;textBlinkState?:boolean;cursorBlinkState?:boolean;imPreeditActive?:boolean;
	cursorShape?:CursorShape;cursorAspectRatio?:number;hyperlinkHover?:number;
	regexMatch?:(row:number,col:number)=>boolean;
}
const markCache=new Map<number,boolean>();
const isMark=(c:number)=>{
	if(c<0x300||(c>=0x2500&&c<=0x2bff))return false;
	const base=getBase(c);
	if(base<0x300||(base>=0x2500&&base<=0x2bff))return false;
	let hit=markCache.get(base);
	if(hit===undefined){
		hit=/\p{M}/u.test(String.fromCodePoint(base));
		if(markCache.size<4096)markCache.set(base,hit);
	}
	return hit;
};
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));
const runMask=BOLD|ITALIC|UNDERLINE|STRIKETHROUGH|OVERLINE|BLINK|INVISIBLE;
export class TerminalPainter {
	readonly ringView:RingView;
	textToBlink=false;
	constructor(readonly terminal:Terminal,readonly draw:DrawingSurface,engine?:BidiEngine){this.ringView=new RingView(engine);}
	private colors(cell:Cell|undefined,row:number,col:number,cursor=false):[number,number,number]{
		const t=this.terminal;return t.palette.determineColors(cell?.attr,t.selection.cellIsSelectedLog(col,row),cursor,t.modesPrivate.enabled('DEC_REVERSE_IMAGE'),t.boldIsBright);
	}
	private rowToPixel(row:number):number{return row*this.draw.metrics.cellHeight-Math.round(this.terminal.screen.scrollDelta*this.draw.metrics.cellHeight);}
	private prepare(start:number,end:number):void {
		const t=this.terminal;this.ringView.setRing(t.screen.rowData);this.ringView.setWidth(t.columns);
		this.ringView.setRows(start,Math.max(1,end-start));this.ringView.invalidate();this.ringView.update();
	}
	private drawCells(run:Run,options:PaintOptions,clear=false):void {
		const d=this.draw,m=d.metrics,p=this.terminal.palette;
		const fg=p.rgbFromIndex(run.fore),bg=p.rgbFromIndex(run.back),dc=run.deco===DEFAULT_FG?fg:p.rgbFromIndex(run.deco,4,5,4);
		const runs=(fn:(xl:number,xr:number,y:number,columns:number)=>void)=>{
			let i=0;
			while(i<run.items.length){
				const first=run.items[i++];let xl=first.x,xr=xl+first.columns*m.cellWidth,cols=first.columns;
				while(i<run.items.length&&run.items[i].y===first.y){
					const it=run.items[i],width=it.columns*m.cellWidth;
					if(it.x===xr)xr+=width;else if(it.x+width===xl)xl=it.x;else break;
					cols+=it.columns;i++;
				}fn(xl,xr,first.y,cols);
			}
		};
		if(clear&&run.back!==DEFAULT_BG)runs((xl,xr,y)=>d.fillRectangle(xl,y,xr-xl,m.cellHeight,bg));
		if(run.attr&BLINK){this.textToBlink=true;if(options.textBlinkState===false)return;}
		const a=run.attr,th=m.thickness,w=m.cellWidth;
		if(a&(UNDERLINE|STRIKETHROUGH|OVERLINE|BOXED)||run.hyperlink||run.hilite)runs((xl,xr,y,cols)=>{
			const line=(x:number,pos:number,end:number,thickness:number,color=dc)=>d.drawLine(x,y+pos,end,y+pos+thickness-1,1,color);
			switch((a&UNDERLINE)>>>7){
			case 1:line(xl,m.underline,xr-1,th);break;
			case 2:line(xl,m.doubleUnderline,xr-1,th);line(xl,m.doubleUnderline+2*th,xr-1,th);break;
			case 3:d.drawUndercurl(xl,y+m.undercurl,th,cols,dc);break;
			case 4:for(let j=0;j<cols;j++)for(let k=0;k<w-th;k+=2*th)line(xl+j*w+k,m.underline,xl+j*w+k+th-1,th);break;
			case 5:for(let j=0;j<cols;j++){
				line(xl+j*w,m.underline,xl+j*w+Math.max(Math.trunc(w/4),1)-1,th);
				line(xl+j*w+Math.max(Math.trunc(w*3/4),1)-1,m.underline,xl+(j+1)*w-1,th);
			}break;
			}
			if(a&STRIKETHROUGH)line(xl,m.strikethrough,xr-1,th,fg);
			if(a&OVERLINE)line(xl,m.overline,xr-1,th,fg);
			if(run.hilite)line(xl,m.regexUnderline,xr-1,1,fg);
			else if(run.hyperlink)for(let j=1/6;j<cols;j+=.5)d.fillRectangle(Math.trunc(xl+j*w),y+m.regexUnderline,Math.trunc(Math.max(w/6,1)),1,fg);
			if(a&BOXED)d.drawRectangle(xl,y,xr-xl,m.cellHeight,fg);
		});
		d.drawText(run.items,a,fg);
	}
	paint(options:PaintOptions):void {
		const t=this.terminal,d=this.draw,m=d.metrics,p=t.palette;
		const start=Math.floor(Math.round(t.screen.scrollDelta*m.cellHeight)/m.cellHeight);
		const end=Math.min(t.screen.insertDelta+t.rows,start+Math.ceil((options.usableHeight-this.rowToPixel(start))/m.cellHeight));
		if(!options.skipClear)d.clear(0,0,t.columns*m.cellWidth,options.usableHeight,p.rgbFromIndex(DEFAULT_BG),options.backgroundAlpha??1);
		this.textToBlink=false;this.prepare(start,end);
		const reverseImage=t.modesPrivate.enabled('DEC_REVERSE_IMAGE');
		const hasSelection=t.selection.resolved;
		const cellBg=(cell:Cell|undefined,row:number,col:number):number=>{
			if(!reverseImage&&!hasSelection){
				if(!cell)return DEFAULT_BG;
				if(!(cell.attr.attr&REVERSE))return cell.attr.back();
			}
			return this.colors(cell,row,col)[1];
		};
		for(let row=start;row<end;row++){
			const data=this.ringView.getRow(row),bidi=this.ringView.getBidiRow(row),y=this.rowToPixel(row);
			if(!data&&!reverseImage&&!hasSelection)continue;
			let col=0;
			while(col<t.columns){
				const logical=bidi.vis2log(col),bg=cellBg(data?.get(logical),row,logical);
				let j=col+1;
				for(;j<t.columns;j++){const l=bidi.vis2log(j);if(cellBg(data?.get(l),row,l)!==bg)break;}
				if(bg!==DEFAULT_BG)d.fillRectangle(col*m.cellWidth,y,(j-col)*m.cellWidth,m.cellHeight,p.rgbFromIndex(bg));
				col=j;
			}
		}
		for(let row=start;row<end;row++){
			const data=this.ringView.getRow(row);if(!data)continue;
			const bidi=this.ringView.getBidiRow(row),y=this.rowToPixel(row);
			let run:Run|undefined;
			const flush=()=>{if(run){this.drawCells(run,options);run=undefined;}};
			for(let lcol=0;lcol<Math.min(t.columns,data.len);){
				const cell=data.get(lcol)!;
				const hyperlink=t.sequences.allowHyperlink&&cell.attr.hyperlinkIdx!==0;
				const hilite=hyperlink?cell.attr.hyperlinkIdx===options.hyperlinkHover:Boolean(options.regexMatch?.(row,lcol));
				if(!cell.c||((cell.c===32||cell.c===9)&&!(cell.attr.attr&(UNDERLINE|STRIKETHROUGH|OVERLINE))&&!hyperlink&&!hilite)||cell.attr.fragment()||cell.attr.invisible()){lcol++;continue;}
				const [fore,back,deco]=this.colors(cell,row,lcol);
				const attr=(options.allowBold??t.allowBold)===false?cell.attr.attr&~BOLD:cell.attr.attr;
				if(run&&(((run.attr^attr)&runMask)||run.fore!==fore||run.back!==back||run.deco!==deco||run.hyperlink!==hyperlink||run.hilite!==hilite))flush();
				run??={attr,fore,back,deco,hyperlink,hilite,items:[]};
				const vcol=bidi.log2vis(lcol);let c=cell.c,j=lcol+cell.attr.columns();
				if(lcol===0&&isMark(c)){c=appendUnistr(0xa0,c);lcol=-1;}
				while(j<Math.min(t.columns,data.len)){
					const next=data.get(j)!;if(next.attr.fragment()||!isMark(next.c))break;c=appendUnistr(c,next.c);j+=next.attr.columns();
				}
				const columns=j-lcol,rtl=bidi.visIsRtl(vcol);
				run.items.push({c:bidi.shapedChar(vcol,c),columns,x:(vcol-(rtl?columns-1:0))*m.cellWidth,y,mirror:rtl,boxMirror:Boolean(data.attr.bidiFlags&BIDI_BOX_MIRROR)});
				lcol=j;
			}flush();
		}
		const cursorRow=t.screen.cursor.row;
		this.paintCursor(options,cursorRow>=start&&cursorRow<end);
	}
	paintCursor(options:PaintOptions,prepared=false):void {
		const t=this.terminal,d=this.draw,m=d.metrics,p=t.palette;
		if(!t.modesPrivate.enabled('DEC_TEXT_CURSOR')||options.imPreeditActive||t.focused&&options.cursorBlinkState===false)return;
		let {col:lcol,row}=t.screen.cursor;const y=this.rowToPixel(row),w=m.cellWidth,h=m.cellHeight;
		if(lcol<0||lcol>=t.columns||y-1>=options.usableHeight+Math.min(options.bottomPadding??0,1))return;
		if(!prepared)this.prepare(row,row+1);
		const data=this.ringView.getRow(row),bidi=this.ringView.getBidiRow(row);
		let cell=data?.get(lcol);
		while(cell?.attr.fragment()&&cell.c!==9&&lcol>0)cell=data?.get(--lcol);
		const vcol=bidi.log2vis(lcol),rtl=bidi.visIsRtl(vcol),c=cell?.c?bidi.shapedChar(vcol,cell.c):32;
		const columns=c===9?1:cell?.attr.columns()??1;
		let x=(vcol-(cell&&rtl?cell.attr.columns()-1:0))*w;
		const item:TextRequest={c,columns,x,y,mirror:rtl,boxMirror:Boolean((data?.attr.bidiFlags??0)&BIDI_BOX_MIRROR)};
		const attr=cell?.c?cell.attr.attr:0,[fore,back,deco]=this.colors(cell,row,lcol,true),bg=p.rgbFromIndex(back);
		// decscusr_cursor_shape(): DECSCUSR wins over vte_terminal_set_cursor_shape
		const shape=t.cursorStyle===0?options.cursorShape??(['block','ibeam','underline'] as const)[t.cursorShape]??'block':t.cursorStyle<=2?'block':t.cursorStyle<=4?'underline':'ibeam';
		const nonempty=Boolean(cell?.c&&cell.c!==32&&cell.c!==9);
		const line=Math.trunc(Math.fround(m.charHeight)*Math.fround(options.cursorAspectRatio??.04)+.5);
		switch(shape){
		case 'ibeam':{
			const stem=clamp(line,1,w);if(rtl)x+=columns*w-stem;
			d.fillRectangle(x,y+m.padding.top,stem,m.charHeight,bg);
			if(t.focused&&bidi.hasForeign)d.fillRectangle(rtl?x-stem:x+stem,y+m.padding.top,stem,stem,bg);
			break;
		}
		case 'underline':{
			const lineHeight=clamp(line,1,m.charHeight);let left=m.padding.left,right=columns*w-m.padding.right;
			if(nonempty){const e=d.getCharEdges(cell!.c,cell!.attr.columns(),attr);left=Math.min(left,e.left);right=Math.max(right,e.right);}
			d.fillRectangle(x+left,y+h-m.padding.bottom-lineHeight,right-left,lineHeight,bg);break;
		}
		case 'block':{
			let width=columns*w;if(nonempty)width=Math.max(width,d.getCharEdges(cell!.c,cell!.attr.columns(),attr).right);
			if(t.focused){
				d.fillRectangle(x,y,width,h,bg);
				if(nonempty)this.drawCells({items:[item],attr:(options.allowBold??t.allowBold)===false?attr&~BOLD:attr,fore,back,deco,hyperlink:t.sequences.allowHyperlink&&cell!.attr.hyperlinkIdx!==0,hilite:false},options,true);
			}else d.drawRectangle(x-1,y-1,width+2,h+2,bg);
			break;
		}
		}
	}
}
