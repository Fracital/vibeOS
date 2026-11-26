// Cairo 1.18.7, src/cairo-fixed-private.h, cairo-fixed-type-private.h.
// Copyright 2007 Mozilla Corporation. LGPL-2.1-only OR MPL-1.1.
// See COPYING-LGPL-2.1 and COPYING-MPL-1.1.
export const CAIRO_FIXED_FRAC_BITS=8;
export const CAIRO_FIXED_ONE=1<<CAIRO_FIXED_FRAC_BITS;
export const CAIRO_FIXED_FRAC_MASK=CAIRO_FIXED_ONE-1;

// _cairo_fixed_from_double: IEEE754 magic number, low signed word.
// This exactly preserves round-to-nearest-even (including negative ties).
const conversion=new DataView(new ArrayBuffer(8));
export function cairoFixedFromDouble(d:number):number{
	conversion.setFloat64(0,d+1.5*2**(52-CAIRO_FIXED_FRAC_BITS),true);
	return conversion.getInt32(0,true);
}
export function cairoFixedToDouble(f:number):number{return f/CAIRO_FIXED_ONE;}
export function cairoFixedIntegerPart(f:number):number{return f>>CAIRO_FIXED_FRAC_BITS;}
export function cairoFixedFractionalPart(f:number):number{return f&CAIRO_FIXED_FRAC_MASK;}
export function cairoFixedIntegerFloor(f:number):number{return f>>CAIRO_FIXED_FRAC_BITS;}
export function cairoFixedIntegerCeil(f:number):number{
	return (f>>CAIRO_FIXED_FRAC_BITS)+Number((f&CAIRO_FIXED_FRAC_MASK)!==0);
}
export function cairoFixedIntegerRound(f:number):number{
	return (f+(CAIRO_FIXED_ONE>>1))>>CAIRO_FIXED_FRAC_BITS;
}
export function cairoFixedIntegerRoundDown(f:number):number{
	return (f+(CAIRO_FIXED_FRAC_MASK>>1))>>CAIRO_FIXED_FRAC_BITS;
}
