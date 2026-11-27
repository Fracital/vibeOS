// Pixman 0.44.2, pixman-combine-float.c and pixman-utils.c.
// Copyright 2010, 2012 Soren Sandmann Pedersen; 2010, 2012 Red Hat, Inc.
// Copyright 2024 Filip Wasil, Samsung Electronics. MIT, COPYING-pixman.
// Keep every C float operation rounded to binary32, including conversion
// of the input UN8 channels and intermediate expressions.
const f=Math.fround;
const add=(a:number,b:number)=>f(a+b);
const sub=(a:number,b:number)=>f(a-b);
const mul=(a:number,b:number)=>f(a*b);
const div=(a:number,b:number)=>f(a/b);
const clamp=(v:number)=>Math.max(0,Math.min(1,v));
const zero=(v:number)=>Math.abs(v)<2**-126;

// pixman_unorm_to_float and pixman_float_to_unorm.
export function unormToFloat(value:number,bits:number):number{
	const max=(1<<bits)-1;
	return mul(value&max,f(1/max));
}
export function floatToUnorm(value:number,bits:number):number{
	const u=Math.trunc(mul(clamp(value),1<<bits));
	return u-(u>>>bits);
}
type Rgb=[number,number,number];

// blend_color_dodge, blend_color_burn, blend_soft_light.
function blend(op:number,sa:number,s:number,da:number,d:number):number{
	switch(op){
		case 0x35:{
			if(zero(d))return 0;
			const a=mul(sa,da),den=sub(sa,s);
			return mul(d,sa)>=sub(a,mul(s,da))||zero(den)?a:div(mul(mul(sa,sa),d),den);
		}
		case 0x36:
			if(d>=da)return mul(sa,da);
			if(mul(sa,sub(da,d))>=mul(s,da)||zero(s))return 0;
			return mul(sa,sub(da,div(mul(sa,sub(da,d)),s)));
		case 0x38:{
			const ds=mul(d,sa),twoS=mul(2,s);
			if(zero(da))return ds;
			if(twoS<=sa)return sub(ds,div(mul(mul(d,sub(da,d)),sub(sa,twoS)),da));
			if(mul(4,d)<=da){
				const t=add(div(mul(sub(div(mul(16,d),da),12),d),da),3);
				return add(ds,mul(mul(sub(twoS,sa),d),t));
			}
			return add(ds,mul(sub(f(Math.sqrt(mul(d,da))),d),sub(twoS,sa)));
		}
		default:throw Error('Unported pixman float blend '+op);
	}
}
// get_lum, get_sat, clip_color, set_lum and set_sat.
const lum=(c:Rgb)=>add(add(mul(c[0],f(0.3)),mul(c[1],f(0.59))),mul(c[2],f(0.11)));
const sat=(c:Rgb)=>sub(Math.max(...c),Math.min(...c));
function clipColor(c:Rgb,a:number):Rgb{
	const l=lum(c),n=Math.min(...c),x=Math.max(...c);
	if(n<0){
		const t=sub(l,n);
		c=zero(t)?[0,0,0]:c.map(v=>add(l,div(mul(sub(v,l),l),t))) as Rgb;
	}
	if(x>a){
		const t=sub(x,l);
		c=zero(t)?[a,a,a]:c.map(v=>add(l,div(mul(sub(v,l),sub(a,l)),t))) as Rgb;
	}
	return c;
}
function setLum(c:Rgb,a:number,l:number):Rgb{
	const d=sub(l,lum(c));
	return clipColor(c.map(v=>add(v,d)) as Rgb,a);
}
function setSat(c:Rgb,s:number):Rgb{
	const [r,g,b]=c;
	let max:number,mid:number,min:number;
	if(r>g){
		if(r>b){max=0;[mid,min]=g>b?[1,2]:[2,1];}
		else [max,mid,min]=[2,0,1];
	}else if(r>b)[max,mid,min]=[1,0,2];
	else{min=0;[max,mid]=g>b?[1,2]:[2,1];}
	const t=sub(c[max],c[min]),out:Rgb=[0,0,0];
	if(!zero(t)){out[mid]=div(mul(sub(c[mid],c[min]),s),t);out[max]=s;}
	return out;
}
const scale=(c:Rgb,a:number)=>c.map(v=>mul(v,a)) as Rgb;
// blend_hsl_{hue,saturation,color,luminosity}.
function hsl(op:number,s:Rgb,sa:number,d:Rgb,da:number):Rgb{
	const a=mul(sa,da);
	switch(op){
		case 0x3b:return setLum(setSat(scale(s,da),mul(sat(d),sa)),a,mul(lum(d),sa));
		case 0x3c:return setLum(setSat(scale(d,sa),mul(sat(s),da)),a,mul(lum(d),sa));
		case 0x3d:return setLum(scale(s,da),a,mul(lum(d),sa));
		case 0x3e:return setLum(scale(d,sa),a,mul(lum(s),da));
		default:throw Error('Unported pixman HSL blend '+op);
	}
}
const channels=(v:number):[number,number,number,number]=>[v>>>24,(v>>>16)&255,(v>>>8)&255,v&255].map(n=>unormToFloat(n,8)) as [number,number,number,number];

// combine_inner, MAKE_PD_COMBINERS, MAKE_SEPARABLE_PDF_COMBINERS and
// MAKE_NON_SEPARABLE_PDF_COMBINERS. Only float ops exposed by Cairo's
// public operator enum are included; disjoint/conjoint are Pixman-only.
// Inputs are expanded ARGB floats, so solid sources may retain UN16
// precision rather than contracting early to 8 bits.
export function combineFloatChannels(op:number,d:readonly number[],s:readonly number[],mask:readonly number[]|undefined,component=false):number[]{
	const da=d[0],ma=mask?.[0]??1,sa=mul(s[0],ma);
	if(op>=0x3b&&op<=0x3e){
		if(component)return [...d]; // native HSL component-alpha is DST
		const sc=scale([s[1],s[2],s[3]],ma),dc:Rgb=[d[1],d[2],d[3]];
		const rc=hsl(op,sc,sa,dc,da);
		return [sub(add(sa,da),mul(sa,da)),...rc.map((v,i)=>add(add(mul(sub(1,sa),dc[i]),mul(sub(1,da),sc[i])),v))];
	}
	return d.map((dc,i)=>{
		const a=component?mul(s[0],mask?.[i]??1):sa,sc=mul(s[i],component?mask?.[i]??1:ma);
		if(op===13){
			const factor=zero(a)?1:clamp(div(sub(1,da),a));
			return Math.min(1,add(mul(sc,factor),dc));
		}
		if(i===0)return sub(add(da,a),mul(da,a));
		return add(add(mul(sub(1,a),dc),mul(sub(1,da),sc)),blend(op,a,sc,da,dc));
	});
}
// pixman_contract_from_float.
export function contractFloat(argb:readonly number[]):number{
	const [a,r,g,b]=argb.map(v=>floatToUnorm(v,8));
	return ((a<<24)|(r<<16)|(g<<8)|b)>>>0;
}
export function combineFloat32(op:number,dest:number,src:number,maskAlpha=255):number{
	const mask=unormToFloat(maskAlpha,8);
	return contractFloat(combineFloatChannels(op,channels(dest),channels(src),[mask,mask,mask,mask]));
}
