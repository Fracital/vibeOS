// VTE 0.76.6 fonts-pangocairo.cc: FontInfo measurement and layout fallback.
// SPDX-License-Identifier: LGPL-3.0-or-later
// The shared renderer owns the actual guest Pango/Cairo module. Cached
// cairo glyph-index batches from FontInfo::cache_ascii are still pending.
import {measureVteFont,type FontLayoutMeasurement} from './grid.ts';
import type {FontMetrics,FontRasterizer,FontStyle} from './drawing-cairo.ts';
import type {Rgb} from './palette.ts';

interface Rectangle {x:number;y:number;width:number;height:number}
interface Units extends FontLayoutMeasurement {ink:Rectangle;logical:Rectangle;missingGlyphs:number}
interface Layout {
	measureUnits(text:string,options?:{singleParagraph?:boolean}):Units;
	contextMetrics():{ascent:number;descent:number;height:number};
	draw(target:{pixels:Uint8Array;width:number;height:number;stride:number;scale:number},
		x:number,y:number,color:{red:number;green:number;blue:number;alpha:number}):void;
	drawCanvas?(ctx:CanvasRenderingContext2D,text:string,x:number,baseline:number,color:Rgb):void;
	dispose():void;
}
export interface GuestFontLayouts {
	createLayout(overrides?:{description:string}):Layout;
}
const ceil=(n:number)=>Math.ceil(n/1024);
const floor=(n:number)=>Math.floor(n/1024);
const styles:FontStyle[]=['normal','bold','italic','bold-italic'];

interface GlyphMask {
	canvas:HTMLCanvasElement|OffscreenCanvas;
	ox:number;oy:number;w:number;h:number;isColor:boolean;
}
type Canvas2D=CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D;
function createScratchCanvas(w:number,h:number):HTMLCanvasElement|OffscreenCanvas|null{
	if(typeof OffscreenCanvas!=='undefined')return new OffscreenCanvas(w,h);
	if(typeof document!=='undefined'){const c=document.createElement('canvas');c.width=w;c.height=h;return c;}
	return null;
}
function isPrintableAscii(text:string):boolean{
	for(let i=0;i<text.length;i++){const c=text.charCodeAt(i);if(c<0x20||c>0x7e)return false;}
	return true;
}

export class FontInfo {
	readonly metrics:FontMetrics;
	private readonly measureCache=new Map<string,{width:number;inkX:number;inkY:number;inkWidth:number;inkHeight:number;ascent:number;descent:number}>();
	private readonly maskCache=new Map<string,GlyphMask|null>();
	private readonly tintedCache=new Map<string,HTMLCanvasElement|OffscreenCanvas>();
	private scratchCanvas?:HTMLCanvasElement|OffscreenCanvas;
	private scratchCtx?:Canvas2D;
	private asciiMono?:boolean;
	constructor(readonly layout:Layout){
		this.metrics=measureVteFont({measure:text=>layout.measureUnits(text,{singleParagraph:true}),metrics:()=>layout.contextMetrics()});
	}
	measure(text:string){
		const hit=this.measureCache.get(text);
		if(hit)return hit;
		const m=this.layout.measureUnits(text,{singleParagraph:true});
		const res={width:ceil(m.logical.width),inkX:floor(m.ink.x),inkY:floor(m.ink.y),
			inkWidth:ceil(m.ink.x+m.ink.width)-floor(m.ink.x),inkHeight:ceil(m.ink.y+m.ink.height)-floor(m.ink.y),
			ascent:this.metrics.ascent,descent:this.metrics.descent};
		if(this.measureCache.size<2048)this.measureCache.set(text,res);
		return res;
	}
	private isAsciiMono():boolean{
		if(this.asciiMono!==undefined)return this.asciiMono;
		const w=this.metrics.width;
		this.asciiMono=this.measure('M').width===w&&this.measure('i').width===w&&this.measure('Mi').width===w*2;
		return this.asciiMono;
	}
	private getGlyphMask(text:string,scale:number):GlyphMask|null|undefined{
		const key=scale+':'+text;
		if(this.maskCache.has(key))return this.maskCache.get(key)!;
		const m=this.layout.measureUnits(text,{singleParagraph:true});
		const yOff=-m.baseline/1024;
		const ox=Math.floor((m.ink.x/1024)*scale)-1;
		const oy=Math.floor((yOff+m.ink.y/1024)*scale)-1;
		const rx=Math.ceil(((m.ink.x+m.ink.width)/1024)*scale)+1;
		const by=Math.ceil((yOff+(m.ink.y+m.ink.height)/1024)*scale)+1;
		const w=rx-ox,h=by-oy;
		if(w<=0||h<=0){
			if(this.maskCache.size<2048)this.maskCache.set(key,null);
			return null;
		}
		const canvas=createScratchCanvas(w,h);
		const cctx=canvas?.getContext('2d') as Canvas2D|null|undefined;
		if(!canvas||!cctx)return undefined;
		const pixels=new Uint8Array(w*h*4);
		this.layout.draw({pixels,width:w,height:h,stride:w*4,scale},-ox/scale,yOff-oy/scale,{red:1,green:1,blue:1,alpha:1});
		const image=cctx.createImageData(w,h),rgba=image.data;
		let isColor=false;
		for(let i=0;i<rgba.length;i+=4){
			const a=pixels[i+3];
			if(a===0)continue;
			const factor=255/a;
			const r=Math.min(255,Math.round(pixels[i+2]*factor));
			const g=Math.min(255,Math.round(pixels[i+1]*factor));
			const b=Math.min(255,Math.round(pixels[i]*factor));
			rgba[i]=r;rgba[i+1]=g;rgba[i+2]=b;rgba[i+3]=a;
			if(r!==g||g!==b)isColor=true;
		}
		cctx.putImageData(image,0,0);
		const mask:GlyphMask={canvas,ox,oy,w,h,isColor};
		if(this.maskCache.size<2048)this.maskCache.set(key,mask);
		return mask;
	}
	private drawCachedGlyph(ctx:CanvasRenderingContext2D,text:string,x:number,baseline:number,scale:number,colorKey:string,cssColor:string):boolean{
		const mask=this.getGlyphMask(text,scale);
		if(mask===undefined)return false;
		if(mask===null)return true;
		const dx=x+mask.ox/scale,dy=baseline+mask.oy/scale,dw=mask.w/scale,dh=mask.h/scale;
		if(mask.isColor){ctx.drawImage(mask.canvas,0,0,mask.w,mask.h,dx,dy,dw,dh);return true;}
		const tintedKey=scale+':'+colorKey+':'+text;
		let tinted=this.tintedCache.get(tintedKey);
		if(!tinted){
			if(this.tintedCache.size<2048){
				const c=createScratchCanvas(mask.w,mask.h);
				const tctx=c?.getContext('2d') as Canvas2D|null|undefined;
				if(!c||!tctx)return false;
				tctx.drawImage(mask.canvas,0,0);
				tctx.globalCompositeOperation='source-in';
				tctx.fillStyle=cssColor;
				tctx.fillRect(0,0,mask.w,mask.h);
				this.tintedCache.set(tintedKey,c);
				tinted=c;
			}else{
				if(!this.scratchCanvas||this.scratchCanvas.width<mask.w||this.scratchCanvas.height<mask.h){
					const sw=Math.max(mask.w,this.scratchCanvas?.width??64);
					const sh=Math.max(mask.h,this.scratchCanvas?.height??64);
					const c=createScratchCanvas(sw,sh);
					const sctx=c?.getContext('2d') as Canvas2D|null|undefined;
					if(!c||!sctx)return false;
					this.scratchCanvas=c;this.scratchCtx=sctx;
				}
				const sctx=this.scratchCtx!;
				sctx.globalCompositeOperation='copy';
				sctx.drawImage(mask.canvas,0,0);
				sctx.globalCompositeOperation='source-in';
				sctx.fillStyle=cssColor;
				sctx.fillRect(0,0,mask.w,mask.h);
				ctx.drawImage(this.scratchCanvas,0,0,mask.w,mask.h,dx,dy,dw,dh);
				return true;
			}
		}
		ctx.drawImage(tinted,0,0,mask.w,mask.h,dx,dy,dw,dh);
		return true;
	}
	// Draw the current layout against the actual pixels, aligning its
	// Pango baseline to the normal font ascent as DrawingCairo requires.
	draw(ctx:CanvasRenderingContext2D,text:string,x:number,baseline:number,color:Rgb):void{
		if(this.layout.drawCanvas){this.layout.drawCanvas(ctx,text,x,baseline,color);return;}
		const t=ctx.getTransform(),scale=t.a;
		if(!Number.isFinite(scale)||scale<=0||t.b!==0||t.c!==0||t.d!==scale)throw Error('VTE requires uniform logical backing scale');
		if(typeof ctx.drawImage==='function'){
			const r8=Math.round(color.red/257),g8=Math.round(color.green/257),b8=Math.round(color.blue/257);
			const colorKey=r8+','+g8+','+b8,cssColor=`rgb(${r8},${g8},${b8})`;
			if(text.length>1&&this.isAsciiMono()&&isPrintableAscii(text)){
				const step=this.metrics.width;
				let ok=true;
				for(let i=0;i<text.length;i++){
					const ch=text[i];
					if(ch===' ')continue;
					if(!this.drawCachedGlyph(ctx,ch,x+i*step,baseline,scale,colorKey,cssColor)){ok=false;break;}
				}
				if(ok)return;
			}else if(this.drawCachedGlyph(ctx,text,x,baseline,scale,colorKey,cssColor))return;
		}
		const m=this.layout.measureUnits(text,{singleParagraph:true});
		const y=baseline-m.baseline/1024;
		// Limit the copy to the glyph's ink extent, including a one-device-
		// pixel antialias margin. Cairo receives a physical pixel surface.
		const l=Math.max(0,Math.floor((x+m.ink.x/1024)*scale+t.e)-1);
		const top=Math.max(0,Math.floor((y+m.ink.y/1024)*scale+t.f)-1);
		const r=Math.min(ctx.canvas.width,Math.ceil((x+(m.ink.x+m.ink.width)/1024)*scale+t.e)+1);
		const b=Math.min(ctx.canvas.height,Math.ceil((y+(m.ink.y+m.ink.height)/1024)*scale+t.f)+1);
		if(r<=l||b<=top)return;
		const image=ctx.getImageData(l,top,r-l,b-top),rgba=image.data,pixels=new Uint8Array(rgba.length);
		for(let i=0;i<rgba.length;i+=4){
			const a=rgba[i+3];pixels[i]=Math.round(rgba[i+2]*a/255);pixels[i+1]=Math.round(rgba[i+1]*a/255);
			pixels[i+2]=Math.round(rgba[i]*a/255);pixels[i+3]=a;
		}
		this.layout.draw({pixels,width:r-l,height:b-top,stride:(r-l)*4,scale},
			x+(t.e-l)/scale,y+(t.f-top)/scale,{red:color.red/65535,green:color.green/65535,blue:color.blue/65535,alpha:1});
		for(let i=0;i<rgba.length;i+=4){
			const a=pixels[i+3],factor=a?255/a:0;
			rgba[i]=Math.round(pixels[i+2]*factor);rgba[i+1]=Math.round(pixels[i+1]*factor);
			rgba[i+2]=Math.round(pixels[i]*factor);rgba[i+3]=a;
		}
		ctx.putImageData(image,l,top);
	}
	dispose():void{
		this.measureCache.clear();this.maskCache.clear();this.tintedCache.clear();
		this.scratchCanvas=undefined;this.scratchCtx=undefined;
		this.layout.dispose();
	}
}
export class PangoFontRasterizer implements FontRasterizer {
	readonly fonts:Record<FontStyle,FontInfo>;
	readonly metrics:Record<FontStyle,FontMetrics>;
	constructor(service:GuestFontLayouts,descriptions:Record<FontStyle,string>){
		const fonts={} as Record<FontStyle,FontInfo>;
		try{for(const style of styles)fonts[style]=new FontInfo(service.createLayout({description:descriptions[style]}));}
		catch(e){for(const f of Object.values(fonts))f.dispose();throw e;}
		this.fonts=fonts;this.metrics=Object.fromEntries(styles.map(style=>[style,fonts[style].metrics])) as Record<FontStyle,FontMetrics>;
	}
	measure(text:string,style:FontStyle){return this.fonts[style].measure(text);}
	draw(ctx:CanvasRenderingContext2D,text:string,x:number,y:number,style:FontStyle,color:Rgb):void{this.fonts[style].draw(ctx,text,x,y,color);}
	dispose():void{for(const f of Object.values(this.fonts))f.dispose();}
}
