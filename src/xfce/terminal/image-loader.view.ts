// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-image-loader.c and
// terminal-image-loader.h, page realm.
// Copyright (c) 2004-2007 os-cillation e.K. Copyright (c) 2003 Red Hat, Inc.
// Written by Benedikt Meurer.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The image bytes are a guest file: the worker reads them ('read-file').
// Upstream loads synchronously inside terminal_image_loader_load; here a
// changed path starts the read and decode, load() returns NULL until the
// pixbuf exists, and the loader emits "changed" so the screen queues a
// draw (terminal_screen_draw returns FALSE meanwhile, as for a bad file).
//
// GdkPixbuf in the wasm build has the builtin png and gif loaders and no
// others, so terminal_image_loader_check loads through the vgtk pixbufLoader
// (gdk_pixbuf_get_file_info + gdk_pixbuf_new_from_file): PNG at every bit
// depth and the first GIF frame. Any other format takes the "Unable to load
// background image file" path. gdk_pixbuf_composite and
// gdk_pixbuf_scale use the pixops filter shapes (box for shrinking, linear
// for growing) in floating point: geometry is exact, pixel rounding is not
// the fixed-point pixops.
//
// Skipped: terminal_image_loader_class_init / _init / _finalize (GType
// boilerplate and unrefs).
import {GObject} from '../../vgtk/object';
import type {Pixbuf} from '../../vgtk/theme/pixbufPaint';
import {scalePixbuf} from '../../vgtk/theme/pixops';
import {gdkPixbufGetFileInfo,gdkPixbufNewFromBytes} from '../../vgtk/theme/pixbufLoader';

// gdk_pixbuf_new_from_file_at_size with preserve-aspect: decode the PNG or
// GIF (the only wasm loaders) and scale with pixops, so the decode does not
// pull the GIF loader into the protected vgtk-pixops chunk.
async function decodeAtSize(bytes:Uint8Array,width:number,height:number):Promise<Pixbuf>{
	const p=await gdkPixbufNewFromBytes(bytes,{maxPixels:64*1024*1024});
	let w=p.width,h=p.height;
	if(width>0||height>0){
		if(width<0){w=Math.trunc(w*height/h);h=height;}
		else if(height<0){h=Math.trunc(h*width/w);w=width;}
		else if(h*width>w*height){w=Math.trunc(.5+w*height/h);h=height;}
		else{h=Math.trunc(.5+h*width/w);w=width;}
	}
	return scalePixbuf(p,Math.max(w,1),Math.max(h,1),'bilinear');
}
import {parseRGBA} from './options.ts';
import type {TerminalPreferencesView} from './preferences-dialog.view.ts';

// max image resolution is 8K
export const MAX_IMAGE_WIDTH=7680,MAX_IMAGE_HEIGHT=4320,CACHE_SIZE=10;
// TerminalBackgroundStyle
export const TERMINAL_BACKGROUND_STYLE_TILED=0,TERMINAL_BACKGROUND_STYLE_CENTERED=1,TERMINAL_BACKGROUND_STYLE_SCALED=2,
	TERMINAL_BACKGROUND_STYLE_STRETCHED=3,TERMINAL_BACKGROUND_STYLE_FILLED=4;
export type {Pixbuf};
interface Rgba {red:number;green:number;blue:number;alpha:number}
export interface Rect {x:number;y:number;width:number;height:number}

// C int arithmetic: (a) / 2 truncates toward zero, double to gint truncates
const idiv2=(n:number)=>Math.trunc(n/2);

// gdk_pixbuf_get_file_info for the builtin loaders: the size from the header
export function pixbufFileInfo(bytes:Uint8Array):{format:'png'|'gif';width:number;height:number}|undefined{
	if(bytes.length>=24&&[137,80,78,71,13,10,26,10].every((b,i)=>bytes[i]===b)){
		const dv=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
		return {format:'png',width:dv.getUint32(16),height:dv.getUint32(20)};
	}
	if(bytes.length>=10&&String.fromCharCode(...bytes.subarray(0,4))==='GIF8')
		return {format:'gif',width:bytes[6]|bytes[7]<<8,height:bytes[8]|bytes[9]<<8};
	return;
}

// the background fill of _center and _scale: guint32 0xRRGGBB00, so the
// alpha byte of an RGBA target is 0
export function backgroundFillPixel(color:Rgba):[number,number,number,number]{
	const c=(v:number)=>((Math.trunc(v*65535)>>>0)&0xff00)>>8;
	return [c(color.red),c(color.green),c(color.blue),0];
}

// terminal_image_loader_tile: the gdk_pixbuf_copy_area rectangles
export function tileAreas(sourceWidth:number,sourceHeight:number,width:number,height:number):Rect[]{
	const out:Rect[]=[];
	for(let i=0;i*sourceWidth<width;++i)for(let j=0;j*sourceHeight<height;++j){
		const area={x:i*sourceWidth,y:j*sourceHeight,width:sourceWidth,height:sourceHeight};
		if(area.x+area.width>width)area.width=width-area.x;
		if(area.y+area.height>height)area.height=height-area.y;
		out.push(area);
	}
	return out;
}
// the gdk_pixbuf_composite / gdk_pixbuf_scale arguments of each style
export interface CompositeArgs {destX:number;destY:number;destWidth:number;destHeight:number;offsetX:number;offsetY:number;scaleX:number;scaleY:number}
// terminal_image_loader_center
export function centerGeometry(sourceWidth:number,sourceHeight:number,width:number,height:number):CompositeArgs{
	const dx=Math.max(idiv2(width-sourceWidth),0),dy=Math.max(idiv2(height-sourceHeight),0);
	const x0=Math.min(idiv2(width-sourceWidth),dx),y0=Math.min(idiv2(height-sourceHeight),dy);
	return {destX:dx,destY:dy,destWidth:Math.min(width,sourceWidth),destHeight:Math.min(height,sourceHeight),offsetX:x0,offsetY:y0,scaleX:1,scaleY:1};
}
// terminal_image_loader_scale
export function scaleGeometry(sourceWidth:number,sourceHeight:number,width:number,height:number):CompositeArgs{
	let xscale=width/sourceWidth,yscale=height/sourceHeight,x:number,y:number;
	if(xscale<yscale){yscale=xscale;x=0;y=Math.trunc((height-sourceHeight*yscale)/2);}
	else{xscale=yscale;x=Math.trunc((width-sourceWidth*xscale)/2);y=0;}
	return {destX:x,destY:y,destWidth:Math.trunc(sourceWidth*xscale),destHeight:Math.trunc(sourceHeight*yscale),offsetX:x,offsetY:y,scaleX:xscale,scaleY:yscale};
}
// terminal_image_loader_stretch
export function stretchGeometry(sourceWidth:number,sourceHeight:number,width:number,height:number):CompositeArgs{
	return {destX:0,destY:0,destWidth:width,destHeight:height,offsetX:0,offsetY:0,scaleX:width/sourceWidth,scaleY:height/sourceHeight};
}
// terminal_image_loader_fill
export function fillGeometry(sourceWidth:number,sourceHeight:number,width:number,height:number):CompositeArgs{
	const xscale=width/sourceWidth,yscale=height/sourceHeight;
	let xoff:number,yoff:number;
	if(xscale<yscale){const scale=yscale;xoff=((scale-xscale)*sourceWidth)*-0.5;yoff=0;}
	else{const scale=xscale;xoff=0;yoff=((scale-yscale)*sourceHeight)*-0.5;}
	const scale=Math.max(xscale,yscale);
	return {destX:0,destY:0,destWidth:width,destHeight:height,offsetX:xoff,offsetY:yoff,scaleX:scale,scaleY:scale};
}

// pixops filter for one axis (bilinear mode): linear when growing, box
// overlap when shrinking; returns the first tap and the weights
function axisTaps(pos:number,scale:number):{start:number;weights:number[]}{
	if(scale>1){
		const p=pos+0.5*(1/scale-1),start=Math.floor(p),x=p-start;
		return {start,weights:[1-x,x]};
	}
	const start=Math.floor(pos),x=pos-start,a=x+1/scale,weights:number[]=[];
	for(let i=0;i<Math.ceil(1/scale+1);i++)weights.push(Math.max(0,Math.min(i+1,a)-Math.max(i,x))*scale);
	return {start,weights};
}
// sample the source at destination pixel (i,j) of the render grid
function sample(src:Pixbuf,i:number,j:number,sx:number,sy:number):[number,number,number,number]{
	const tx=axisTaps(i/sx,sx),ty=axisTaps(j/sy,sy);
	let r=0,g=0,b=0,a=0,w=0;
	const alpha=src.hasAlpha!==false;
	for(let y=0;y<ty.weights.length;y++){
		const row=Math.min(src.height-1,Math.max(0,ty.start+y))*src.width;
		for(let x=0;x<tx.weights.length;x++){
			const wt=tx.weights[x]*ty.weights[y];if(!wt)continue;
			const q=(row+Math.min(src.width-1,Math.max(0,tx.start+x)))*4,pa=alpha?src.data[q+3]:255;
			r+=wt*pa*src.data[q];g+=wt*pa*src.data[q+1];b+=wt*pa*src.data[q+2];a+=wt*pa;w+=wt;
		}
	}
	if(!a)return [0,0,0,0];
	return [r/a,g/a,b/a,a/w];
}
// gdk_pixbuf_composite (overall_alpha 255) and gdk_pixbuf_scale
export function pixbufRender(src:Pixbuf,dest:Pixbuf,args:CompositeArgs,composite:boolean):void{
	const x0=Math.max(0,Math.trunc(args.destX)),y0=Math.max(0,Math.trunc(args.destY));
	const x1=Math.min(dest.width,Math.trunc(args.destX)+Math.trunc(args.destWidth)),y1=Math.min(dest.height,Math.trunc(args.destY)+Math.trunc(args.destHeight));
	for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
		const [r,g,b,a]=sample(src,x-args.offsetX,y-args.offsetY,args.scaleX,args.scaleY);
		const p=(y*dest.width+x)*4,d=dest.data;
		if(!composite){d[p]=Math.round(r);d[p+1]=Math.round(g);d[p+2]=Math.round(b);d[p+3]=dest.hasAlpha===false?255:Math.round(a);continue;}
		// pixops composite: over the destination, weighted by its alpha
		const da=dest.hasAlpha===false?255:d[p+3],wa=a,wd=da*(255-wa)/255,t=wa+wd;
		if(t===0)continue;
		d[p]=Math.round((r*wa+d[p]*wd)/t);d[p+1]=Math.round((g*wa+d[p+1]*wd)/t);d[p+2]=Math.round((b*wa+d[p+2]*wd)/t);
		if(dest.hasAlpha!==false)d[p+3]=Math.round(t);
	}
}
const newPixbuf=(hasAlpha:boolean,width:number,height:number):Pixbuf=>({width,height,data:new Uint8Array(width*height*4),hasAlpha});
function fill(target:Pixbuf,pixel:[number,number,number,number]):void{
	for(let i=0;i<target.data.length;i+=4){target.data.set(pixel,i);if(target.hasAlpha===false)target.data[i+3]=255;}
}

export class TerminalImageLoader extends GObject {
	private readonly preferences:TerminalPreferencesView;
	private readonly readFile:(path:string)=>Promise<Uint8Array>;
	// the cached image data
	private path:string|null=null;
	private cache:Pixbuf[]=[];
	private bgcolor:Rgba={red:0,green:0,blue:0,alpha:0};
	private pixbuf:Pixbuf|null=null;
	private style=TERMINAL_BACKGROUND_STYLE_TILED;
	private generation=0;
	constructor(preferences:TerminalPreferencesView,readFile:(path:string)=>Promise<Uint8Array>){
		super();
		this.preferences=preferences;this.readFile=readFile;
	}
	// terminal_image_loader_check
	private check():void{
		const selectedPath=this.preferences.get('background-image-file') as string|null;
		const selectedStyle=Number(this.preferences.get('background-image-style'));
		const spec=this.preferences.get('color-background');
		let invalidate=false;
		if(selectedPath!==this.path){
			this.path=selectedPath;
			this.pixbuf=null;
			void this.open(selectedPath,++this.generation);
			invalidate=true;
		}
		if(selectedStyle!==this.style){this.style=selectedStyle;invalidate=true;}
		// gdk_rgba_parse leaves the old color on failure
		const color=typeof spec==='string'?parseRGBA(spec)??this.bgcolor:this.bgcolor;
		const c=this.bgcolor;
		if(color.red!==c.red||color.green!==c.green||color.blue!==c.blue||color.alpha!==c.alpha){this.bgcolor=color;invalidate=true;}
		if(invalidate)this.cache=[];
	}
	// gdk_pixbuf_get_file_info + gdk_pixbuf_new_from_file(_at_size)
	private async open(path:string|null,generation:number):Promise<void>{
		let pixbuf:Pixbuf|null=null;
		try{
			if(path==null)throw Error('no file');
			const bytes=await this.readFile(path);
			// the wasm GdkPixbuf has only the png and gif builtin loaders:
			// png at every bit depth and the first gif frame decode here
			const info=gdkPixbufGetFileInfo(bytes);
			if(!info)throw Error('unknown image format');
			if(info.width<=MAX_IMAGE_WIDTH&&info.height<=MAX_IMAGE_HEIGHT)
				pixbuf=await gdkPixbufNewFromBytes(bytes,{maxPixels:64*1024*1024});
			// upstream passes MAX_IMAGE_WIDTH for both bounds
			else pixbuf=await decodeAtSize(bytes,MAX_IMAGE_WIDTH,MAX_IMAGE_WIDTH);
		}catch(error){
			if(generation===this.generation)console.warn('Unable to load background image file "'+path+'"',error);
		}
		if(generation!==this.generation)return;
		this.pixbuf=pixbuf;this.cache=[];
		if(pixbuf)this.emit('changed');
	}
	// terminal_image_loader_load: width and height in device pixels
	load(width:number,height:number):Pixbuf|null{
		if(!(width>0)||!(height>0))return null;
		this.check();
		const source=this.pixbuf;
		if(source==null||width<=1||height<=1)return null;
		// check for a cached version
		for(const pixbuf of this.cache){
			if((pixbuf.width===width&&pixbuf.height===height)
				||(pixbuf.width>=width&&pixbuf.height>=height&&this.style===TERMINAL_BACKGROUND_STYLE_TILED))return pixbuf;
		}
		const pixbuf=newPixbuf(source.hasAlpha!==false,width,height);
		const sw=source.width,sh=source.height;
		switch(this.style){
			case TERMINAL_BACKGROUND_STYLE_TILED:
				for(const area of tileAreas(sw,sh,width,height))
					for(let y=0;y<area.height;y++)pixbuf.data.set(source.data.subarray(y*sw*4,(y*sw+area.width)*4),((area.y+y)*width+area.x)*4);
				break;
			case TERMINAL_BACKGROUND_STYLE_CENTERED:
				fill(pixbuf,backgroundFillPixel(this.bgcolor));
				pixbufRender(source,pixbuf,centerGeometry(sw,sh,width,height),true);
				break;
			case TERMINAL_BACKGROUND_STYLE_SCALED:
				fill(pixbuf,backgroundFillPixel(this.bgcolor));
				pixbufRender(source,pixbuf,scaleGeometry(sw,sh,width,height),true);
				break;
			case TERMINAL_BACKGROUND_STYLE_STRETCHED:
				pixbufRender(source,pixbuf,stretchGeometry(sw,sh,width,height),true);
				break;
			case TERMINAL_BACKGROUND_STYLE_FILLED:
				pixbufRender(source,pixbuf,fillGeometry(sw,sh,width,height),false);
				break;
			default:throw Error('g_assert_not_reached: background style '+this.style);
		}
		// g_slist_prepend, then drop the CACHE_SIZE-th element (9 remain)
		this.cache.unshift(pixbuf);
		if(this.cache.length>=CACHE_SIZE)this.cache.splice(CACHE_SIZE-1,1);
		return pixbuf;
	}
	cacheLength():number{return this.cache.length;}
}

const loaders=new WeakMap<TerminalPreferencesView,TerminalImageLoader>();
// terminal_image_loader_get: one loader per preferences object (the app)
export function terminalImageLoaderGet(preferences:TerminalPreferencesView,readFile:(path:string)=>Promise<Uint8Array>):TerminalImageLoader{
	let loader=loaders.get(preferences);
	if(!loader){loader=new TerminalImageLoader(preferences,readFile);loaders.set(preferences,loader);}
	return loader;
}

// terminal_screen_draw paints the pixbuf with CAIRO_OPERATOR_SOURCE at
// device scale; the screen agent can put this ImageData at (0,0)
export function pixbufToImageData(pixbuf:Pixbuf):ImageData{
	const rgba=new Uint8ClampedArray(pixbuf.width*pixbuf.height*4);
	rgba.set(pixbuf.data);
	if(pixbuf.hasAlpha===false)for(let i=3;i<rgba.length;i+=4)rgba[i]=255;
	return new ImageData(rgba,pixbuf.width,pixbuf.height);
}
