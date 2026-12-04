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

export class FontInfo {
	readonly metrics:FontMetrics;
	constructor(readonly layout:Layout){
		this.metrics=measureVteFont({measure:text=>layout.measureUnits(text,{singleParagraph:true}),metrics:()=>layout.contextMetrics()});
	}
	measure(text:string){
		const m=this.layout.measureUnits(text,{singleParagraph:true});
		return {width:ceil(m.logical.width),inkX:floor(m.ink.x),inkY:floor(m.ink.y),
			inkWidth:ceil(m.ink.x+m.ink.width)-floor(m.ink.x),inkHeight:ceil(m.ink.y+m.ink.height)-floor(m.ink.y),
			ascent:this.metrics.ascent,descent:this.metrics.descent};
	}
	// Draw the current layout against the actual pixels, aligning its
	// Pango baseline to the normal font ascent as DrawingCairo requires.
	draw(ctx:CanvasRenderingContext2D,text:string,x:number,baseline:number,color:Rgb):void{
		if(this.layout.drawCanvas){this.layout.drawCanvas(ctx,text,x,baseline,color);return;}
		const m=this.layout.measureUnits(text,{singleParagraph:true});
		const y=baseline-m.baseline/1024;
		const t=ctx.getTransform(),scale=t.a;
		if(!Number.isFinite(scale)||scale<=0||t.b!==0||t.c!==0||t.d!==scale)throw Error('VTE requires uniform logical backing scale');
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
	dispose():void{this.layout.dispose();}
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
