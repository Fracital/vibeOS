// Cairo 1.18.7 cairo-image-compositor.c, cairo-misc.c, cairo-gstate.c.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1. See adjacent license files.
import {cairoColorDoubleToShort,cairoSolidArgb32} from './cairoColor';
import {combine32,mulUn8,type PixmanOperator32} from './pixmanCombine32';
import {combineFloatChannels,contractFloat,unormToFloat} from './pixmanCombineFloat';

export type SolidRgba=readonly [number,number,number,number];
export const cairoToPixman=[0,1,3,5,7,9,2,4,6,8,10,11,12,13,
	0x30,0x31,0x32,0x33,0x34,0x35,0x36,0x37,0x38,0x39,0x3a,0x3b,0x3c,0x3d,0x3e] as const;
// _cairo_operator_bounded_by_mask/source.
export const boundedByMask=(op:number)=>op!==3&&op!==4&&op!==8&&op!==10;
export const boundedBySource=(op:number)=>op!==0&&op!==1&&boundedByMask(op);

// cairo-image-compositor.c mul8_8 and lerp8x4. The C span fast path
// uses 0x7f rather than pixman's UN8 rounding bias 0x80.
export function cairoMul8(a:number,b:number):number{
	const t=a*b+127;
	return (t+(t>>>8))>>>8;
}
export function lerpArgb32(dest:number,src:number,alpha:number,mul=mulUn8):number{
	if(alpha===255)return src>>>0;
	if(alpha===0)return dest>>>0;
	let out=0;
	for(const shift of [0,8,16,24]){
		out|=Math.min(255,mul((src>>>shift)&255,alpha)+mul((dest>>>shift)&255,255-alpha))<<shift;
	}
	return out>>>0;
}
const floatOp=(op:number)=>op===13||op===0x35||op===0x36||op===0x38||op>=0x3b;
const wordFloats=(word:number)=>[24,16,8,0].map(s=>unormToFloat((word>>>s)&255,8));
const solidFloats=(c:SolidRgba)=>[c[3],c[0]*c[3],c[1]*c[3],c[2]*c[3]].map(v=>unormToFloat(cairoColorDoubleToShort(v),16));

export interface CompositeSource{
	word(index:number):number;
	floats?(index:number):readonly number[];
	solid?:SolidRgba;
}
export function solidSource(rgba:SolidRgba):CompositeSource{
	const word=cairoSolidArgb32(...rgba),floats=solidFloats(rgba);
	return {word:()=>word,floats:()=>floats,solid:rgba};
}

// _cairo_gstate_mask reduces a solid opacity mask into the source
// before quantization for operators bounded by source.
export function solidWithPaintAlpha(source:CompositeSource,op:number,alpha:number):{source:CompositeSource;alpha:number}{
	if(source.solid&&boundedBySource(op)){
		const [r,g,b,a]=source.solid;
		return {source:solidSource([r,g,b,a*alpha]),alpha:1};
	}
	return {source,alpha};
}

// ARGB32 image span compositor, no additional path clip.
// 'clear' is the native surface is_clear bit, not a per-pixel test.
export function compositeImage(dest:Uint32Array,source:CompositeSource,op:number,coverage:Uint8Array|undefined,clear:boolean,opacity=1,rowWidth=dest.length,mono=false,maskless?:Uint8Array):void{
	if(op===6)return;
	const p=cairoToPixman[op],solid=source.solid;
	const solidOpaque=solid&&cairoColorDoubleToShort(solid[3])>=0xff00;
	const reduce=solid&&(op===0||op===1||(op===2&&solidOpaque)||(clear&&(op===2||op===12)));
	const opacity8=cairoColorDoubleToShort(opacity)>>>8;
	// pixman.c optimize_operator: opaque solid source and absent mask
	// reduce SATURATE to OVER_REVERSE. Native spans elide the mask for
	// mono runs, single full spans and full runs of at least eight pixels.
	const unmasked=new Uint8Array(dest.length);
	if(p===13&&solid&&solid[3]===1&&opacity8===255){
		if(!coverage)unmasked.fill(1);
		else if(maskless&&!mono)unmasked.set(maskless);
		else for(let row=0;row<dest.length;row+=rowWidth){
			const end=Math.min(row+rowWidth,dest.length);
			let first=row,last=end;
			while(first<end&&!coverage[first])first++;
			while(last>first&&!coverage[last-1])last--;
			for(let i=first;i<last;){
				if(coverage[i]!==255){i++;continue;}
				const start=i;
				while(i<last&&coverage[i]===255)i++;
				if(mono||i-start>=8||(start===first&&i===last))unmasked.fill(1,start,i);
			}
		}
	}
	for(let i=0;i<dest.length;i++){
		const m=coverage?.[i]??255;
		if(m===0&&boundedByMask(op))continue;
		const a=opacity8===255?m:cairoMul8(m,opacity8);
		const d=dest[i],s=op===0?0:source.word(i);
		if(reduce){dest[i]=lerpArgb32(d,s,a,cairoMul8);continue;}
		if(op===0||op===1){dest[i]=lerpArgb32(d,s,a);continue;}
		if(unmasked[i]){dest[i]=combine32(4,d,s);continue;}
		if(floatOp(p)){
			const mask=unormToFloat(a,8);
			dest[i]=contractFloat(combineFloatChannels(p,wordFloats(d),source.floats?.(i)??wordFloats(s),[mask,mask,mask,mask]));
		}else dest[i]=combine32(p as PixmanOperator32,d,s,a);
	}
}
