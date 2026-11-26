// Cairo 1.18.7 src/cairo-color.c, pixman 0.44.2 pixman-solid-fill.c.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1; pixman MIT, see adjacent license files.

// _cairo_color_double_to_short: C casts to uint16_t after adding 0.5.
export function cairoColorDoubleToShort(d:number):number{
	return Math.trunc(d*65535+0.5)&65535;
}

// _cairo_color_compute_shorts then pixman color_to_uint32.
// Multiply before quantization, never premultiply an 8-bit CSS color.
export function cairoSolidArgb32(red:number,green:number,blue:number,alpha:number):number{
	const r=cairoColorDoubleToShort(red*alpha),g=cairoColorDoubleToShort(green*alpha);
	const b=cairoColorDoubleToShort(blue*alpha),a=cairoColorDoubleToShort(alpha);
	return (((a>>>8)<<24)|((r>>>8)<<16)|(g&0xff00)|(b>>>8))>>>0;
}
