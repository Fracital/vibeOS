// Guest Cairo image surfaces, using the same Cairo/pixman archive as GTK.
// No browser path rasterization or bitmap replay is involved.
import type {TextRasterizerModule} from './textRasterizer';
import {TsCairoRasterizer} from './cairoRasterizerTs';
import {textBackendFromSearch,type TextBackend} from './textBackend';

export type CairoBackend=TextBackend;
export interface CairoSurface extends Omit<CairoImageSurface,'setSourceSurface'>{
	setSourceSurface(source:CairoSurface,x?:number,y?:number):void;
}
export interface CairoSurfaceFactory{
	createSurface(width:number,height:number,deviceScale?:number):CairoSurface;
	dispose():void;
}
export function cairoBackendFromSearch(search:string):CairoBackend{
	return textBackendFromSearch(search);
}
export function createCairoRasterizer(module:TextRasterizerModule,backend:CairoBackend='wasm'):CairoSurfaceFactory{
	return backend==='js'?new TsCairoRasterizer(module):new CairoRasterizer(module);
}

const n='number' as const;
const maxPixels=16777216;
const finite=(values:readonly number[])=>{
	if(!values.every(Number.isFinite))throw RangeError('Invalid Cairo coordinate');
};
const enumValue=(value:number,min:number,max:number)=>{
	if(!Number.isInteger(value)||value<min||value>max)throw RangeError('Invalid Cairo enum');
};
const unit=(value:number)=>{
	if(!Number.isFinite(value)||value<0||value>1)throw RangeError('Invalid Cairo color or alpha');
};

export class CairoRasterizer {
	private readonly surfaces=new Set<CairoImageSurface>();
	private disposed=false;
	constructor(private readonly module:TextRasterizerModule){}
	createSurface(width:number,height:number,deviceScale=1):CairoImageSurface{
		if(this.disposed)throw Error('Disposed Cairo rasterizer');
		finite([width,height,deviceScale]);
		const w=Math.round(width*deviceScale),h=Math.round(height*deviceScale);
		if(width<=0||height<=0||deviceScale<=0||!Number.isSafeInteger(w*h)||w<=0||h<=0||w*h>maxPixels)
			throw RangeError('Invalid Cairo image dimensions');
		const handle=this.module.ccall('vgtk_cairo_image_new',n,[n,n,n],[w,h,deviceScale]);
		if(!handle)throw Error('Could not allocate Cairo image');
		const surface=new CairoImageSurface(this.module,handle,width,height,deviceScale,w,h,()=>this.surfaces.delete(surface));
		this.surfaces.add(surface);
		return surface;
	}
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;
		for(const surface of this.surfaces)surface.dispose();
	}
}

/** A fresh transparent ARGB32 image with a Cairo context.
 * All drawing coordinates are logical pixels, with native Cairo state.
 * readPixels() returns tightly packed premultiplied BGRA bytes (wasm32).
 */
export class CairoImageSurface {
	constructor(private readonly module:TextRasterizerModule,private handle:number,
		readonly width:number,readonly height:number,readonly deviceScale:number,
		readonly pixelWidth:number,readonly pixelHeight:number,private readonly onDispose:()=>void){}
	private address():number{
		if(!this.handle)throw Error('Disposed Cairo image');
		return this.handle;
	}
	private call(name:string,...args:number[]):void{
		finite(args);
		if(!this.module.ccall('vgtk_cairo_'+name,n,Array(args.length+1).fill(n),[this.address(),...args]))
			throw Error('Cairo '+name+' failed');
	}
	moveTo(x:number,y:number):void{this.call('move_to',x,y);}
	lineTo(x:number,y:number):void{this.call('line_to',x,y);}
	curveTo(x1:number,y1:number,x2:number,y2:number,x3:number,y3:number):void{this.call('curve_to',x1,y1,x2,y2,x3,y3);}
	rectangle(x:number,y:number,width:number,height:number):void{this.call('rectangle',x,y,width,height);}
	arc(x:number,y:number,radius:number,angle1:number,angle2:number):void{
		if(radius<0)throw RangeError('Invalid Cairo arc radius');
		this.call('arc',x,y,radius,angle1,angle2);
	}
	newPath():void{this.call('new_path');}
	closePath():void{this.call('close_path');}
	translate(x:number,y:number):void{this.call('translate',x,y);}
	scale(x:number,y:number):void{
		if(x===0||y===0)throw RangeError('Invalid Cairo scale');
		this.call('scale',x,y);
	}
	save():void{this.call('save');}
	restore():void{this.call('restore');}
	clip():void{this.call('clip');}
	setSourceRgb(red:number,green:number,blue:number):void{this.setSourceRgba(red,green,blue,1);}
	setSourceRgba(red:number,green:number,blue:number,alpha:number):void{
		[red,green,blue,alpha].forEach(unit);
		this.call('set_source_rgba',red,green,blue,alpha);
	}
	setLineWidth(width:number):void{
		if(width<0)throw RangeError('Invalid Cairo line width');
		this.call('set_line_width',width);
	}
	setMiterLimit(limit:number):void{
		if(limit<0)throw RangeError('Invalid Cairo miter limit');
		this.call('set_miter_limit',limit);
	}
	setLineCap(cap:number):void{enumValue(cap,0,2);this.call('set_line_cap',cap);}
	setLineJoin(join:number):void{enumValue(join,0,2);this.call('set_line_join',join);}
	setAntialias(mode:number):void{enumValue(mode,0,6);this.call('set_antialias',mode);}
	setOperator(operator:number):void{enumValue(operator,0,28);this.call('set_operator',operator);}
	setFillRule(rule:number):void{enumValue(rule,0,1);this.call('set_fill_rule',rule);}
	setDash(dashes:readonly number[],offset=0):void{
		this.address();
		finite([...dashes,offset]);
		if(dashes.some(value=>value<0)||dashes.length>0&&!dashes.some(value=>value>0)||dashes.length>65536)
			throw RangeError('Invalid Cairo dash pattern');
		if(!dashes.length){this.call('set_dash',0,0,offset);return;}
		const bytes=dashes.length*8,ptr=this.module._malloc(bytes);
		if(!ptr)throw Error('Cairo dash allocation failed');
		try{
			const heap=this.module.HEAPU8;
			const view=new DataView(heap.buffer,heap.byteOffset+ptr,bytes);
			dashes.forEach((value,i)=>view.setFloat64(i*8,value,true));
			this.call('set_dash',ptr,dashes.length,offset);
		}finally{this.module._free(ptr);}
	}
	fill():void{this.call('fill');}
	fillPreserve():void{this.call('fill_preserve');}
	stroke():void{this.call('stroke');}
	strokePreserve():void{this.call('stroke_preserve');}
	setSourceSurface(source:CairoSurface,x=0,y=0):void{
		if(!(source instanceof CairoImageSurface)||source.module!==this.module)throw Error('Cairo source belongs to a different module');
		// Cairo's pattern holds its own reference after this call. The
		// caller can dispose the source handle before painting.
		this.call('set_source_surface',source.address(),x,y);
	}
	paint():void{this.call('paint');}
	paintWithAlpha(alpha:number):void{unit(alpha);this.call('paint_with_alpha',alpha);}
	readPixels():Uint8Array{
		const handle=this.address();
		const stride=this.module.ccall('vgtk_cairo_image_stride',n,[n],[handle]);
		const ptr=this.module.ccall('vgtk_cairo_image_pixels',n,[n],[handle]);
		const rowBytes=this.pixelWidth*4;
		if(!ptr||stride<rowBytes)throw Error('Cairo image read failed');
		const heap=this.module.HEAPU8;
		if(ptr<0||ptr+stride*this.pixelHeight>heap.length)throw Error('Invalid Cairo image buffer');
		const result=new Uint8Array(rowBytes*this.pixelHeight);
		for(let y=0;y<this.pixelHeight;y++)result.set(heap.subarray(ptr+y*stride,ptr+y*stride+rowBytes),y*rowBytes);
		return result;
	}
	/** Straight RGBA suitable for ImageData. Opaque pixels are lossless.
	 * Keep compositing in Cairo when exact translucent blends are needed.
	 */
	readRgba():Uint8ClampedArray<ArrayBuffer>{
		const bgra=this.readPixels(),rgba=new Uint8ClampedArray(bgra.length);
		for(let i=0;i<bgra.length;i+=4){
			const a=bgra[i+3],factor=a===0?0:255/a;
			rgba[i]=Math.round(bgra[i+2]*factor);
			rgba[i+1]=Math.round(bgra[i+1]*factor);
			rgba[i+2]=Math.round(bgra[i]*factor);
			rgba[i+3]=a;
		}
		return rgba;
	}
	dispose():void{
		if(!this.handle)return;
		this.module.ccall('vgtk_cairo_image_free',null,[n],[this.handle]);
		this.handle=0;
		this.onDispose();
	}
}
