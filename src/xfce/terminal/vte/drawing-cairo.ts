// VTE 0.76.6 drawing-context.cc and drawing-cairo.cc, GTK3 drawing operations.
// SPDX-License-Identifier: LGPL-3.0-or-later
import { BOLD,ITALIC } from './attr.ts';
import { appendToString } from './vteunistr.ts';
import { mirrorChar,type BidiEngine } from './bidi.ts';
import { isLocalGraphic,drawGraphic } from './minifont.ts';
import type { Rgb } from './palette.ts';

export type FontStyle='normal'|'bold'|'italic'|'bold-italic';
export interface FontRasterizer {
	measure(text:string,style:FontStyle):{width:number;inkX:number;inkY:number;inkWidth:number;inkHeight:number;ascent:number;descent:number};
	draw(ctx:CanvasRenderingContext2D,text:string,x:number,y:number,style:FontStyle,color:Rgb):void;
}
export interface FontMetrics {width:number;ascent:number;descent:number}
export interface TextRequest {c:number;columns:number;x:number;y:number;mirror:boolean;boxMirror:boolean}
export class DrawingMetrics {
	readonly cellWidth:number;
	readonly cellHeight:number;
	readonly charHeight:number;
	readonly padding:{left:number;right:number;top:number;bottom:number};
	readonly thickness:number;
	readonly underline:number;
	readonly doubleUnderline:number;
	readonly undercurl:number;
	readonly strikethrough:number;
	readonly overline:number;
	readonly regexUnderline:number;
	readonly curlRadius:number;
	readonly curlHeight:number;
	constructor(readonly font:FontMetrics,widthScale=1,heightScale=1) {
		const div=(a:number,b:number)=>Math.trunc(a/b);
		this.charHeight=font.ascent+font.descent;
		this.cellWidth=Math.trunc(font.width*widthScale);
		this.cellHeight=Math.trunc(this.charHeight*heightScale);
		this.padding={left:div(this.cellWidth-font.width,2),right:div(this.cellWidth-font.width+1,2),
			top:div(this.cellHeight-this.charHeight+1,2),bottom:div(this.cellHeight-this.charHeight,2)};
		this.thickness=Math.max(Math.min(div(font.descent,2),div(this.charHeight,14)),1);
		const y=this.padding.top+font.ascent+this.thickness;
		this.underline=Math.min(y,this.cellHeight-this.thickness);
		this.doubleUnderline=Math.min(y,this.cellHeight-3*this.thickness);
		this.curlRadius=this.cellWidth/(2*Math.SQRT2);
		this.curlHeight=2*this.curlRadius*(1-1/Math.SQRT2)+this.thickness;
		this.undercurl=Math.min(y,this.cellHeight-this.curlHeight);
		this.strikethrough=this.padding.top+font.ascent-div(this.charHeight,4);
		this.overline=this.padding.top;
		this.regexUnderline=this.padding.top+this.charHeight-1;
	}
}
export interface DrawingSurface {
	metrics:DrawingMetrics;
	clear(x:number,y:number,w:number,h:number,c:Rgb,alpha?:number):void;
	fillRectangle(x:number,y:number,w:number,h:number,c:Rgb,alpha?:number):void;
	drawRectangle(x:number,y:number,w:number,h:number,c:Rgb):void;
	drawLine(x:number,y:number,xp:number,yp:number,width:number,c:Rgb):void;
	drawUndercurl(x:number,y:number,lineWidth:number,count:number,c:Rgb):void;
	getCharEdges(c:number,columns:number,attr:number):{left:number;right:number};
	drawText(items:readonly TextRequest[],attr:number,c:Rgb):void;
}
export class DrawingCairo implements DrawingSurface {
	private readonly colorCache=new Map<string,string>();
	private readonly edgeCache=new Map<string,{left:number;right:number}>();
	private readonly asciiMonoWidthCache=new Map<FontStyle,boolean>();
	constructor(readonly context:CanvasRenderingContext2D,readonly metrics:DrawingMetrics,
		readonly rasterizer:FontRasterizer,readonly engine?:BidiEngine,readonly styles?:Readonly<Partial<Record<FontStyle,FontMetrics>>>){}
	cssColor(c:Rgb):string {
		const key=c.red+','+c.green+','+c.blue;
		let hit=this.colorCache.get(key);
		if(hit===undefined){
			hit=`rgb(${c.red/655.35}% ${c.green/655.35}% ${c.blue/655.35}%)`;
			if(this.colorCache.size<4096)this.colorCache.set(key,hit);
		}
		return hit;
	}
	private style(attr:number):FontStyle {
		const italic=Boolean(attr&ITALIC),bold=Boolean(attr&BOLD);
		const regular=italic?'italic':'normal',heavy=italic?'bold-italic':'bold';
		if(!bold)return regular;
		const normalWidth=this.styles?.[regular]?.width??this.metrics.font.width,heavyWidth=this.styles?.[heavy]?.width??normalWidth;
		return Math.abs(Math.trunc(heavyWidth*100/normalWidth)-100)>10?regular:heavy;
	}
	clear(x:number,y:number,w:number,h:number,c:Rgb,alpha=1):void {
		const ctx=this.context;
		if(alpha<1){ctx.globalAlpha=1;ctx.clearRect(x,y,w,h);}
		this.fillRectangle(x,y,w,h,c,alpha);
	}
	fillRectangle(x:number,y:number,w:number,h:number,c:Rgb,alpha=1):void {
		const ctx=this.context;
		if(ctx.globalCompositeOperation!=='source-over')ctx.globalCompositeOperation='source-over';
		ctx.globalAlpha=alpha;
		ctx.fillStyle=this.cssColor(c);
		ctx.fillRect(Math.trunc(x),Math.trunc(y),Math.trunc(w),Math.trunc(h));
		if(alpha!==1)ctx.globalAlpha=1;
	}
	drawRectangle(x:number,y:number,w:number,h:number,c:Rgb):void {
		const ctx=this.context;ctx.save();ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;ctx.strokeStyle=this.cssColor(c);
		ctx.lineWidth=1;ctx.setLineDash([]);ctx.strokeRect(x+.5,y+.5,w-1,h-1);ctx.restore();
	}
	drawLine(x:number,y:number,xp:number,yp:number,width:number,c:Rgb):void {
		this.fillRectangle(x,y,Math.max(width,xp-x+1),Math.max(width,yp-y+1),c);
	}
	drawUndercurl(x:number,y:number,lineWidth:number,count:number,c:Rgb):void {
		// Same arc geometry as Cairo's cached alpha mask. Rasterizer differences
		// and overlapping antialias coverage must still be checked against GTK.
		const ctx=this.context,w=this.metrics.cellWidth,r=this.metrics.curlRadius,center=y+this.metrics.curlHeight/2;
		ctx.save();ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;ctx.strokeStyle=this.cssColor(c);
		ctx.lineWidth=lineWidth;ctx.lineCap='butt';ctx.setLineDash([]);
		for(let i=0;i<count;i++){
			const left=x+i*w;ctx.beginPath();
			ctx.arc(left+w/4,center+w/4,r,Math.PI*5/4,Math.PI*7/4);
			ctx.arc(left+w*3/4,center-w/4,r,Math.PI*3/4,Math.PI/4,true);ctx.stroke();
		}ctx.restore();
	}
	private getCharEdgesForStyle(c:number,columns:number,style:FontStyle):{left:number;right:number} {
		const m=this.metrics;
		if(isLocalGraphic(c))return {left:0,right:m.cellWidth*columns};
		const key=style+':'+columns+':'+c;
		const hit=this.edgeCache.get(key);
		if(hit)return hit;
		const width=this.rasterizer.measure(appendToString(c),style).width;
		const normal=m.font.width*columns,fits=m.cellWidth*columns;
		const left=width<=normal?m.padding.left+(columns===2?m.padding.right:0):width<=fits?Math.trunc((fits-width)/2):0;
		const res={left,right:left+width};
		if(this.edgeCache.size<4096)this.edgeCache.set(key,res);
		return res;
	}
	getCharEdges(c:number,columns:number,attr:number):{left:number;right:number} {
		return this.getCharEdgesForStyle(c,columns,this.style(attr));
	}
	private canBatchAscii(style:FontStyle):boolean {
		let hit=this.asciiMonoWidthCache.get(style);
		if(hit!==undefined)return hit;
		const m=this.metrics;
		if(m.cellWidth!==m.font.width||m.padding.left!==0){
			this.asciiMonoWidthCache.set(style,false);
			return false;
		}
		const wM=this.rasterizer.measure('M',style).width;
		const wi=this.rasterizer.measure('i',style).width;
		const w2=this.rasterizer.measure('Mi',style).width;
		hit=wM===m.cellWidth&&wi===m.cellWidth&&w2===m.cellWidth*2;
		this.asciiMonoWidthCache.set(style,hit);
		return hit;
	}
	drawText(items:readonly TextRequest[],attr:number,color:Rgb):void {
		const ctx=this.context,m=this.metrics,style=this.style(attr);
		const baselineOff=m.padding.top+m.font.ascent;
		const fontWidth=this.styles?.[style]?.width??m.font.width;
		const batchAscii=this.canBatchAscii(style);
		if(ctx.globalCompositeOperation!=='source-over')ctx.globalCompositeOperation='source-over';
		ctx.globalAlpha=1;
		for(let i=0;i<items.length;){
			const item=items[i];
			const c=item.mirror?mirrorChar(item.c,item.boxMirror,this.engine):item.c;
			if(isLocalGraphic(c)){
				drawGraphic(this,c,color,item.x,item.y,fontWidth,item.columns);
				i++;
				continue;
			}
			if(batchAscii&&!item.mirror&&item.columns===1&&c>=0x20&&c<=0x7e){
				let str=String.fromCharCode(c);
				let expectedX=item.x+m.cellWidth;
				let j=i+1;
				while(j<items.length){
					const next=items[j];
					if(next.y!==item.y||next.x!==expectedX||next.mirror||next.columns!==1||next.c<0x20||next.c>0x7e)break;
					str+=String.fromCharCode(next.c);
					expectedX+=m.cellWidth;
					j++;
				}
				this.rasterizer.draw(ctx,str,item.x,item.y+baselineOff,style,color);
				i=j;
				continue;
			}
			const {left}=this.getCharEdgesForStyle(c,item.columns,style);
			this.rasterizer.draw(ctx,appendToString(c),item.x+left,item.y+baselineOff,style,color);
			i++;
		}
	}
}
