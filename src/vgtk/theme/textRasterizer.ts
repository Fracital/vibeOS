import type {PangoFontWidthMetrics} from './fontMetrics';
// Thin lifetime and memory adapter for the guest Pango/Cairo WASM bridge.
// The platform stages the exact guest Fontconfig tree and font files before
// constructing this service. No DOM/Canvas text measurement fallback here.
export interface TextRasterizerModule {
	readonly HEAPU8: Uint8Array;
	readonly HEAP32: Int32Array;
	/** Present only in the private cursor oracle build. */
	_vgtk_text_cursor?:unknown;
	_malloc(bytes: number): number;
	_free(address: number): void;
	ccall(name: string, result: 'number' | null,
		types: readonly ('number' | 'string')[], args: readonly (number | string)[]): number;
}
export interface TextFontOptions {
	description: string;
	language: string;
	direction: number; // PangoDirection
	dpi: number;
	antialias: number; // cairo_antialias_t
	hintStyle: number; // cairo_hint_style_t
	hintMetrics: number; // cairo_hint_metrics_t
	subpixelOrder: number; // cairo_subpixel_order_t
}
export interface TextLayoutOptions {
	markup?: boolean;
	width?: number; // logical pixels, -1 unconstrained
	height?: number; // logical pixels, -1 unconstrained
	wrap?: number; // PangoWrapMode
	ellipsize?: number; // PangoEllipsizeMode
	singleParagraph?: boolean;
	alignment?: number; // PangoAlignment
}
export interface TextRectangle { x: number; y: number; width: number; height: number }
/** Cursor rectangles are raw Pango units (1024 units per logical pixel). */
export interface TextCursorPositions {strong:TextRectangle;weak:TextRectangle}
export interface TextLayoutMetrics {
	ink: TextRectangle;
	logical: TextRectangle;
	baseline: number;
	missingGlyphs: number;
}
/** Font metrics in raw Pango units (PANGO_SCALE = 1024). */
export interface TextContextMetrics {
	ascent: number;
	descent: number;
	height: number;
}
export interface TextTarget {
	// On wasm32 Cairo ARGB32 is little-endian premultiplied BGRA.
	// Supply an actual backdrop for exact compositing, not a PNG snapshot.
	pixels: Uint8Array;
	width: number;
	height: number;
	stride: number;
	scale: number;
}
export interface TextColor { red: number; green: number; blue: number; alpha: number }
const n='number' as const, s='string' as const;
function units(value:number|undefined):number {
	if(value===undefined||value===-1)return -1;
	if(!Number.isFinite(value)||value<0||value>0x7fffffff/1024)throw RangeError('Invalid Pango layout size');
	return Math.round(value*1024);
}
function cString(value:string):string {
	if(value.includes('\0'))throw Error('Embedded NUL in Pango input');
	return value;
}
export class PangoTextRasterizer {
	private map: number;
	private readonly layouts=new Set<PangoTextLayout>();
	constructor(private readonly module:TextRasterizerModule,configPath:string) {
		this.map=module.ccall('vgtk_text_font_map',n,[s],[cString(configPath)]);
		if(!this.map)throw Error('Could not load guest Fontconfig tree');
	}
	createLayout(options:TextFontOptions):PangoTextLayout {
		if(!this.map)throw Error('Disposed Pango font map');
		if(!Number.isFinite(options.dpi)||options.dpi<=0)throw RangeError('Invalid Pango DPI');
		const handle=this.module.ccall('vgtk_text_new',n,[n,s,s,n,n,n,n,n,n],[
			this.map,cString(options.description),cString(options.language),options.direction,
			options.dpi,options.antialias,options.hintStyle,options.hintMetrics,options.subpixelOrder,
		]);
		if(!handle)throw Error('Could not create Pango layout');
		const layout=new PangoTextLayout(this.module,handle,()=>this.layouts.delete(layout));
		this.layouts.add(layout);
		return layout;
	}
	dispose():void {
		if(!this.map)return;
		for(const layout of this.layouts)layout.dispose();
		this.module.ccall('vgtk_text_font_map_free',null,[n],[this.map]);
		this.map=0;
	}
}
export class PangoTextLayout {
	private ready=false;
	private emptyCursor?:TextCursorPositions;
	constructor(private readonly module:TextRasterizerModule,private handle:number,
		private readonly onDispose:()=>void) {}
	fontMetrics():PangoFontWidthMetrics {
		if(!this.handle)throw Error('Disposed Pango layout');
		const out=this.module._malloc(8);
		if(!out)throw Error('Pango font metrics allocation failed');
		try {
			if(!this.module.ccall('vgtk_text_font_metrics',n,[n,n],[this.handle,out]))throw Error('Pango font metrics unavailable');
			const [approximateCharWidth,approximateDigitWidth]=this.module.HEAP32.subarray(out/4,out/4+2);
			return {approximateCharWidth,approximateDigitWidth};
		}finally{this.module._free(out);}
	}
	/** Vertical font metrics from the layout's context, description and language. */
	contextMetrics():TextContextMetrics {
		if(!this.handle)throw Error('Disposed Pango layout');
		const out=this.module._malloc(12);
		if(!out)throw Error('Pango context metrics allocation failed');
		try {
			if(!this.module.ccall('vgtk_text_context_metrics',n,[n,n],[this.handle,out]))throw Error('Pango context metrics unavailable');
			const [ascent,descent,height]=this.module.HEAP32.subarray(out/4,out/4+3);
			return {ascent,descent,height};
		}finally{this.module._free(out);}
	}
	/** Ink/logical extents and baseline in logical pixels. */
	measure(text:string,options:TextLayoutOptions={}):TextLayoutMetrics {
		return this.measureWith('vgtk_text_layout',text,options);
	}
	/** Raw Pango ink/logical extents and baseline; options still use logical pixels.
	 * Like measure(), this sets the current layout for draw().
	 */
	measureUnits(text:string,options:TextLayoutOptions={}):TextLayoutMetrics {
		return this.measureWith('vgtk_text_layout_units',text,options);
	}
	private measureWith(entry:'vgtk_text_layout'|'vgtk_text_layout_units',text:string,options:TextLayoutOptions):TextLayoutMetrics {
		if(!this.handle)throw Error('Disposed Pango layout');
		this.ready=false;this.emptyCursor=undefined;
		const out=this.module._malloc(40);
		if(!out)throw Error('Pango metrics allocation failed');
		try {
			const ok=this.module.ccall(entry,n,[n,s,n,n,n,n,n,n,n,n],[
				this.handle,cString(text),Number(!!options.markup),units(options.width),units(options.height),
				options.wrap??2,options.ellipsize??0,Number(!!options.singleParagraph),options.alignment??0,out,
			]);
			if(!ok)throw Error('Invalid Pango layout or markup');
			const m=this.module.HEAP32.subarray(out/4,out/4+10);
			const rect=(i:number):TextRectangle=>({x:m[i],y:m[i+1],width:m[i+2],height:m[i+3]});
			this.ready=true;
			// Legacy bridge only has pixel extents. An empty unconstrained LTR
			// paragraph has no cluster ambiguity; use its measured logical
			// rectangle while the TS raw cursor implementation is integrated.
			if(text===''&&!options.markup&&(options.width===undefined||options.width===-1)){
				const logical=rect(4),r={x:logical.x*1024,y:logical.y*1024,width:0,height:logical.height*1024};
				this.emptyCursor={strong:r,weak:{...r}};
			}
			return {ink:rect(0),logical:rect(4),baseline:m[8],missingGlyphs:m[9]};
		}finally{this.module._free(out);}
	}
	// Shared adapter: TS Pango supplies raw strong/weak rectangles. The
	// optional C export is restricted to the private parity oracle.
	cursorPosition(byteIndex:number):TextCursorPositions|undefined{
		if(!this.handle||!this.ready||!Number.isSafeInteger(byteIndex)||byteIndex<0)throw Error('Invalid Pango cursor request');
		if(!this.module._vgtk_text_cursor)return byteIndex===0?this.emptyCursor:undefined;
		const out=this.module._malloc(32);
		if(!out)throw Error('Pango cursor allocation failed');
		try{
			if(!this.module.ccall('vgtk_text_cursor',n,[n,n,n],[this.handle,byteIndex,out]))return;
			const m=this.module.HEAP32.subarray(out/4,out/4+8);
			const rect=(i:number):TextRectangle=>({x:m[i],y:m[i+1],width:m[i+2],height:m[i+3]});
			return {strong:rect(0),weak:rect(4)};
		}finally{this.module._free(out);}
	}
	draw(target:TextTarget,x:number,y:number,color:TextColor):void {
		if(!this.handle||!this.ready)throw Error('Pango layout has not been measured');
		const {pixels,width,height,stride,scale}=target;
		const length=stride*height;
		if(![width,height,stride].every(Number.isSafeInteger)||width<=0||height<=0||
			stride<width*4||stride%4!==0||!Number.isSafeInteger(length)||length>0x7fffffff||
			pixels.length!==length||!Number.isFinite(scale)||scale<=0||
			!Number.isFinite(x)||!Number.isFinite(y)||
			![color.red,color.green,color.blue,color.alpha].every(v=>Number.isFinite(v)&&v>=0&&v<=1))
			throw RangeError('Invalid Cairo text target');
		const address=this.module._malloc(length);
		if(!address)throw Error('Cairo pixel allocation failed');
		try {
			this.module.HEAPU8.set(pixels,address);
			const ok=this.module.ccall('vgtk_text_draw',n,Array(12).fill(n),[
				this.handle,address,width,height,stride,scale,x,y,color.red,color.green,color.blue,color.alpha,
			]);
			if(!ok)throw Error('Cairo text draw failed');
			pixels.set(this.module.HEAPU8.subarray(address,address+length));
		}finally{this.module._free(address);}
	}
	dispose():void {
		if(!this.handle)return;
		this.module.ccall('vgtk_text_free',null,[n],[this.handle]);
		this.handle=0;
		this.ready=false;
		this.onDispose();
	}
}
