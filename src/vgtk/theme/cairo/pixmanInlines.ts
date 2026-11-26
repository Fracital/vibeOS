// Pixman 0.44.2, pixman/pixman-inlines.h, pixman-private.h.
// MIT, see COPYING-pixman. Scalar wasm32 bilinear interpolation branch.
// Sampling phase and transform are 16.16 fixed; fraction is quantized
// to 7 bits (BILINEAR_INTERPOLATION_BITS), not CSS floating interpolation.
export const BILINEAR_INTERPOLATION_BITS=7;

// pixman_fixed_to_bilinear_weight.
export function pixmanFixedToBilinearWeight(value:number):number{
	return (value>>(16-BILINEAR_INTERPOLATION_BITS))&127;
}

// bilinear_interpolation (SIZEOF_LONG == 4), separate byte lanes.
// The C packed multiplication keeps the high byte of each sum.
export function bilinearInterpolation(tl:number,tr:number,bl:number,br:number,distx:number,disty:number):number{
	distx<<=8-BILINEAR_INTERPOLATION_BITS;
	disty<<=8-BILINEAR_INTERPOLATION_BITS;
	const distxy=distx*disty;
	const distxiy=(distx<<8)-distxy;
	const distixy=(disty<<8)-distxy;
	const distixiy=65536-(disty<<8)-(distx<<8)+distxy;
	const lane=(shift:number)=>(
		((tl>>>shift)&255)*distixiy+((tr>>>shift)&255)*distxiy+
		((bl>>>shift)&255)*distixy+((br>>>shift)&255)*distxy
	)>>>16;
	return ((lane(24)<<24)|(lane(16)<<16)|(lane(8)<<8)|lane(0))>>>0;
}
