// Pixman 0.44.2, pixman/pixman-combine32.c and pixman-combine32.h.
// Copyright 2000 Keith Packard, member of The XFree86 Project, Inc.
// Copyright 2005 Lars Knoll & Zack Rusin, Trolltech.
// MIT, see COPYING-pixman. Scalar translation of the packed UN8 macros.
// Pixel words are unsigned AARRGGBB; wasm32 stores them as BGRA bytes.

export const PixmanOperator={
	CLEAR:0, SRC:1, DST:2, OVER:3, OVER_REVERSE:4,
	IN:5, IN_REVERSE:6, OUT:7, OUT_REVERSE:8,
	ATOP:9, ATOP_REVERSE:10, XOR:11, ADD:12,
	MULTIPLY:0x30, SCREEN:0x31, OVERLAY:0x32,
	DARKEN:0x33, LIGHTEN:0x34, HARD_LIGHT:0x37,
	DIFFERENCE:0x39, EXCLUSION:0x3a,
} as const;
export type PixmanOperator32=typeof PixmanOperator[keyof typeof PixmanOperator];

// MUL_UN8 / DIV_ONE_UN8, pixman-combine32.h. Keep the two-step
// rounding; two independently rounded terms are not one rounded sum.
export function divOneUn8(value:number):number{
	const t=value+0x80;
	return (t+(t>>>8))>>>8;
}
export function mulUn8(a:number,b:number):number{return divOneUn8(a*b);}
const addUn8=(a:number,b:number)=>Math.min(255,a+b);
const alpha8=(v:number)=>v>>>24;
const pack=(a:number,r:number,g:number,b:number)=>((a<<24)|(r<<16)|(g<<8)|b)>>>0;

function un8x4MulUn8(x:number,a:number):number{
	return pack(mulUn8(x>>>24,a),mulUn8((x>>>16)&255,a),mulUn8((x>>>8)&255,a),mulUn8(x&255,a));
}
function un8x4MulUn8x4(x:number,a:number):number{
	return pack(mulUn8(x>>>24,a>>>24),mulUn8((x>>>16)&255,(a>>>16)&255),mulUn8((x>>>8)&255,(a>>>8)&255),mulUn8(x&255,a&255));
}
function un8x4AddUn8x4(x:number,y:number):number{
	return pack(addUn8(x>>>24,y>>>24),addUn8((x>>>16)&255,(y>>>16)&255),addUn8((x>>>8)&255,(y>>>8)&255),addUn8(x&255,y&255));
}
function un8x4MulUn8AddUn8x4(x:number,a:number,y:number):number{
	return un8x4AddUn8x4(un8x4MulUn8(x,a),y);
}
function un8x4MulUn8AddUn8x4MulUn8(x:number,a:number,y:number,b:number):number{
	return un8x4AddUn8x4(un8x4MulUn8(x,a),un8x4MulUn8(y,b));
}

// combine_mask: alpha-only mask, not a Cairo coverage clip.
// Cairo's masked SOURCE/CLEAR interpolation is a separate compositor path.
function combineMask(src:number,mask:number):number{
	return mask===255?src>>>0:un8x4MulUn8(src,mask);
}

// combine_{clear,src,dst,over,...}_u and combine_multiply_u.
export function combine32(op:PixmanOperator32,dest:number,src:number,maskAlpha=255):number{
	const s=combineMask(src,maskAlpha),d=dest>>>0;
	const sa=alpha8(s),da=alpha8(d),isa=255-sa,ida=255-da;
	switch(op){
		case PixmanOperator.CLEAR:return 0;
		case PixmanOperator.SRC:return s;
		case PixmanOperator.DST:return d;
		case PixmanOperator.OVER:return un8x4MulUn8AddUn8x4(d,isa,s);
		case PixmanOperator.OVER_REVERSE:return un8x4MulUn8AddUn8x4(s,ida,d);
		case PixmanOperator.IN:return un8x4MulUn8(s,da);
		case PixmanOperator.IN_REVERSE:return un8x4MulUn8(d,sa);
		case PixmanOperator.OUT:return un8x4MulUn8(s,ida);
		case PixmanOperator.OUT_REVERSE:return un8x4MulUn8(d,isa);
		case PixmanOperator.ATOP:return un8x4MulUn8AddUn8x4MulUn8(s,da,d,isa);
		case PixmanOperator.ATOP_REVERSE:return un8x4MulUn8AddUn8x4MulUn8(s,ida,d,sa);
		case PixmanOperator.XOR:return un8x4MulUn8AddUn8x4MulUn8(s,ida,d,isa);
		case PixmanOperator.ADD:return un8x4AddUn8x4(d,s);
		case PixmanOperator.MULTIPLY:{
			const ss=un8x4MulUn8AddUn8x4MulUn8(s,ida,d,isa);
			return un8x4AddUn8x4(un8x4MulUn8x4(d,s),ss);
		}
		default:return combineSeparable(op,d,s);
	}
}

// blend_screen, blend_overlay, blend_darken, blend_lighten,
// blend_hard_light, blend_difference, blend_exclusion in combine32.c.
function blend(op:PixmanOperator32,d:number,ad:number,s:number,as:number):number{
	switch(op){
		case PixmanOperator.SCREEN:return s*ad+d*as-s*d;
		case PixmanOperator.OVERLAY:return 2*d<ad?2*s*d:as*ad-2*(ad-d)*(as-s);
		case PixmanOperator.DARKEN:return Math.min(ad*s,as*d);
		case PixmanOperator.LIGHTEN:return Math.max(ad*s,as*d);
		case PixmanOperator.HARD_LIGHT:return 2*s<as?2*s*d:as*ad-2*(ad-d)*(as-s);
		case PixmanOperator.DIFFERENCE:return Math.abs(d*as-s*ad);
		case PixmanOperator.EXCLUSION:return s*ad+d*as-2*s*d;
		default:throw Error('Unported pixman combine32 operator '+op);
	}
}

// PDF_SEPARABLE_BLEND_MODE: clamp the summed integer numerator then
// DIV_ONE_UN8, unlike the independently rounded Porter-Duff terms.
function combineSeparable(op:PixmanOperator32,d:number,s:number):number{
	const sa=alpha8(s),da=alpha8(d),isa=255-sa,ida=255-da;
	const quantize=(v:number)=>divOneUn8(Math.min(65025,Math.max(0,v)));
	const component=(shift:number)=>{
		const dc=(d>>>shift)&255,sc=(s>>>shift)&255;
		return quantize(isa*dc+ida*sc+blend(op,dc,da,sc,sa));
	};
	return pack(quantize(da*255+sa*255-sa*da),component(16),component(8),component(0));
}

// combine_mask_ca and combine_over_ca. In LCD masks the RGB coverages
// differ, so both the source and destination factor are per-channel.
export function combineOverComponentAlpha(dest:number,src:number,mask:number):number{
	const sa=alpha8(src);
	const a=un8x4MulUn8(mask,sa);
	const s=un8x4MulUn8x4(src,mask);
	return un8x4AddUn8x4(un8x4MulUn8x4(dest,~a),s);
}
