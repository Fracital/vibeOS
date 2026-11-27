// Cairo 1.18.7 cairo-image-source.c, cairo-pattern.c, cairo-matrix.c;
// Pixman 0.44.2 pixman-bits-image.c, pixman-matrix.c, pixman-inlines.h.
// LGPL-2.1-only OR MPL-1.1 (Cairo); MIT (Pixman).
// Default GOOD-filter image pattern with EXTEND_NONE, ARGB32.
import {cairoFixedFromDouble} from './cairoFixed';
import {matrixPoint,type CairoMatrix} from './cairoPathFixed';
import {bilinearInterpolation,pixmanFixedToBilinearWeight} from './pixmanInlines';
import {unormToFloat} from './pixmanCombineFloat';
import {boundedBySource,type CompositeSource} from './cairoImageComposite';
import type {CoverageBounds} from './cairoRectangularScanConverter';

export interface ImagePixels{
	width:number;height:number;pixels:Uint32Array;
}
const fixedView=new DataView(new ArrayBuffer(8));
// _cairo_fixed_16_16_from_double, ties-to-even.
export function fixed16(v:number):number{
	fixedView.setFloat64(0,v+103079215104,true);
	return fixedView.getInt32(0,true);
}
export function inverseMatrix(m:CairoMatrix):CairoMatrix{
	const det=m.xx*m.yy-m.xy*m.yx;
	if(det===0||!Number.isFinite(det))throw Error('Invalid Cairo matrix');
	const xx=m.yy/det,xy=-m.xy/det,yx=-m.yx/det,yy=m.xx/det;
	return {xx,xy,yx,yy,x0:-(xx*m.x0+xy*m.y0),y0:-(yx*m.x0+yy*m.y0)};
}
const near=(a:number,b:number)=>Math.abs(a-b)<1/256;
function unity(m:CairoMatrix):boolean{
	return near(m.xy,0)&&near(m.yx,0)&&near(Math.abs(m.xx),1)&&near(Math.abs(m.yy),1)||
		near(m.xx,0)&&near(m.yy,0)&&near(Math.abs(m.xy),1)&&near(Math.abs(m.yx),1);
}
const fixedInteger=(v:number)=>(cairoFixedFromDouble(v)&255)===0;
// cairo-pattern.c use_bilinear.
function useBilinear(x:number,y:number,t:number):boolean{
	const h=x*x+y*y;
	return h<1/(0.75*0.75)||(h>3.99&&h<4.01&&cairoFixedFromDouble(x*y)===0&&fixedInteger(t));
}
type Filter='nearest'|'bilinear'|'box';
export function analyzeGoodFilter(m:CairoMatrix):Filter{
	if(unity(m)&&fixedInteger(m.x0)&&fixedInteger(m.y0))return 'nearest';
	return useBilinear(m.xx,m.xy,m.x0)&&useBilinear(m.yx,m.yy,m.y0)?'bilinear':'box';
}
// pixman_transform_point_31_16_affine. The split integer/fractional
// representation avoids multiplication outside the exact JS integer range.
function fixedPoint(m:CairoMatrix,x:number,y:number):[number,number]{
	const ix=Math.floor(x/65536),iy=Math.floor(y/65536),fx=x-ix*65536,fy=y-iy*65536;
	return [m.xx*ix+m.xy*iy+m.x0+Math.floor((m.xx*fx+m.xy*fy+32768)/65536),
		m.yx*ix+m.yy*iy+m.y0+Math.floor((m.yx*fx+m.yy*fy+32768)/65536)];
}
export interface PixmanPatternMatrix{matrix:CairoMatrix;ix:number;iy:number;filter:Filter}
// _cairo_matrix_to_pixman_matrix_offset; balance translation bits and
// compensate quantization at the center of the composite rectangle.
export function patternMatrix(original:CairoMatrix,bounds:CoverageBounds):PixmanPatternMatrix{
	let filter=analyzeGoodFilter(original);
	const m={...original};
	if(m.xx===1&&m.yy===1&&m.xy===0&&m.yx===0){
		const tx=filter==='nearest'?Math.ceil(m.x0-.5):m.x0;
		const ty=filter==='nearest'?Math.ceil(m.y0-.5):m.y0;
		if(Number.isInteger(tx)&&Number.isInteger(ty)&&Math.abs(tx)<32768&&Math.abs(ty)<32768)
			return {matrix:{xx:65536,xy:0,yx:0,yy:65536,x0:0,y0:0},ix:tx,iy:ty,filter:'nearest'};
	}
	let ix=0,iy=0;
	if(m.x0!==0||m.y0!==0){
		let tx=m.x0,ty=m.y0,norm=Math.max(Math.abs(tx),Math.abs(ty));
		for(const i of [-1,1])for(const j of [-1,1]){
			const den=(m.xx+i)*(m.yy+j)-m.xy*m.yx;
			if(Math.abs(den)<Number.EPSILON)continue;
			const x=(m.y0*m.xy-m.x0*(m.yy+j))*(1/den);
			const y=(m.x0*m.yx-m.y0*(m.xx+i))*(1/den);
			const n=Math.max(Math.abs(x),Math.abs(y));
			if(norm>n){norm=n;tx=x;ty=y;}
		}
		tx=Math.floor(tx);ty=Math.floor(ty);ix=-tx;iy=-ty;
		m.x0+=m.xx*tx+m.xy*ty;m.y0+=m.yx*tx+m.yy*ty;
	}
	const fixed={xx:fixed16(m.xx),xy:fixed16(m.xy),yx:fixed16(m.yx),yy:fixed16(m.yy),x0:fixed16(m.x0),y0:fixed16(m.y0)};
	if(!unity(m)){
		const inv=inverseMatrix(m),xc=bounds.x+bounds.width/2,yc=bounds.y+bounds.height/2;
		for(let i=0;i<5;i++){
			const [px,py]=fixedPoint(fixed,fixed16(xc),fixed16(yc));
			const p=matrixPoint(inv,px/65536,py/65536),x=p.x-xc,y=p.y-yc;
			const dx=fixed16(m.xx*x+m.xy*y),dy=fixed16(m.yx*x+m.yy*y);
			fixed.x0-=dx;fixed.y0-=dy;
			if(dx===0&&dy===0)break;
		}
	}
	return {matrix:fixed,ix,iy,filter};
}
interface BoxFilter{width:number;shift:number;weights:Int32Array}
// cairo-image-source.c get_filter, box_kernel, create_separable_convolution.
function boxFilter(scale:number):BoxFilter{
	const r=Math.min(16,scale<1/.75?1:scale);
	const width=r<1?2:Math.ceil(r+1);
	let bits=0;while(r*2**bits<=128)bits++;
	const n=2**bits,weights=new Int32Array(n*width);
	for(let i=0;i<n;i++){
		const frac=(i+.5)/n,x1=Math.ceil(frac-width/2-.5)-frac+.5;
		let total=0,newTotal=0;
		for(let j=0;j<width;j++){
			const x=x1+j,v=Math.max(0,Math.min(r,1,(r+1)/2-x,(r+1)/2+x));
			total+=v;weights[i*width+j]=Math.trunc(v*65536);
		}
		total=1/total;
		for(let j=0;j<width;j++){const k=i*width+j;weights[k]=Math.trunc(weights[k]*total);newTotal+=weights[k];}
		weights[i*width+Math.floor(width/2)]+=65536-newTotal;
	}
	return {width,shift:16-bits,weights};
}
function phase(f:BoxFilter,v:number):{start:number;offset:number}{
	const half=2**(f.shift-1),x=Math.floor(v/2**f.shift)*2**f.shift+half;
	return {start:Math.floor((x-1-(f.width-1)*32768)/65536),offset:((x&65535)>>>f.shift)*f.width};
}
const floats=(v:number)=>[24,16,8,0].map(s=>unormToFloat((v>>>s)&255,8));
const f=Math.fround;

// Pixman pixel fetches, narrow and wide. Coordinates are destination
// pixel centers in 16.16; no extension outside source image bounds.
// _cairo_pattern_get_extents: image source bounds in target space.
// Preserve the native filter-dependent expansion before inverse mapping.
export function imagePatternBounds(image:ImagePixels,m:CairoMatrix,bounds:CoverageBounds):CoverageBounds{
	const filter=analyzeGoodFilter(m);
	let x1=0,y1=0,x2=image.width,y2=image.height,rx=false,ry=false;
	if(filter==='nearest'){
		x1-=.004;y1-=.004;x2+=.004;y2+=.004;rx=ry=true;
	}else{
		if(Math.hypot(m.xx,m.yx)<1){x1-=.5;x2+=.5;rx=true;}
		if(Math.hypot(m.xy,m.yy)<1){y1-=.5;y2+=.5;ry=true;}
	}
	const inv=inverseMatrix(m),p=[matrixPoint(inv,x1,y1),matrixPoint(inv,x2,y1),matrixPoint(inv,x1,y2),matrixPoint(inv,x2,y2)];
	const round=(v:number)=>v<0?-Math.floor(-v+.5):Math.floor(v+.5);
	const l=Math.max(bounds.x,round(Math.min(...p.map(v=>v.x))-(rx?0:.5)));
	const t=Math.max(bounds.y,round(Math.min(...p.map(v=>v.y))-(ry?0:.5)));
	const r=Math.min(bounds.x+bounds.width,round(Math.max(...p.map(v=>v.x))+(rx?0:.5)));
	const b=Math.min(bounds.y+bounds.height,round(Math.max(...p.map(v=>v.y))+(ry?0:.5)));
	return {x:l,y:t,width:Math.max(0,r-l),height:Math.max(0,b-t)};
}
export function imagePattern(image:ImagePixels,m:CairoMatrix,bounds:CoverageBounds,op=1,extents=bounds):CompositeSource{
	const region=boundedBySource(op)?imagePatternBounds(image,m,extents):extents;
	const transform=patternMatrix(m,region);
	const inside=(i:number)=>{
		const x=i%bounds.width+bounds.x,y=Math.floor(i/bounds.width)+bounds.y;
		return x>=region.x&&x<region.x+region.width&&y>=region.y&&y<region.y+region.height;
	};
	const pixel=(x:number,y:number)=>x<0||y<0||x>=image.width||y>=image.height?0:image.pixels[y*image.width+x];
	const coords=(i:number)=>{
		const x=i%bounds.width+bounds.x,y=Math.floor(i/bounds.width)+bounds.y;
		return fixedPoint(transform.matrix,(x+transform.ix)*65536+32768,(y+transform.iy)*65536+32768);
	};
	const taps=(x:number,y:number)=>{
		const x0=Math.floor((x-32768)/65536),y0=Math.floor((y-32768)/65536);
		return [pixel(x0,y0),pixel(x0+1,y0),pixel(x0,y0+1),pixel(x0+1,y0+1)];
	};
	const xf=transform.filter==='box'?boxFilter(Math.hypot(m.xx,m.xy)):undefined;
	const yf=transform.filter==='box'?boxFilter(Math.hypot(m.yx,m.yy)):undefined;
	function convolution(x:number,y:number,wide:boolean):number[]{
		const px=phase(xf!,x),py=phase(yf!,y),totals=[0,0,0,0];
		for(let j=0;j<yf!.width;j++){
			const wy=yf!.weights[py.offset+j];if(!wy)continue;
			for(let k=0;k<xf!.width;k++){
				const wx=xf!.weights[px.offset+k];if(!wx)continue;
				const w=Math.floor((wx*wy+32768)/65536);
				const value=pixel(px.start+k,py.start+j);
				for(let c=0;c<4;c++){
					const v=(value>>>(24-8*c))&255;
					totals[c]=wide?Math.trunc(f(totals[c]+f(unormToFloat(v,8)*w))):totals[c]+v*w;
				}
			}
		}
		return totals.map(v=>wide?Math.max(0,Math.min(1,f(v/65536))):Math.max(0,Math.min(255,Math.trunc((v+32768)/65536))));
	}
	const word=(i:number):number=>{
		if(!inside(i))return 0;
		const [x,y]=coords(i);
		if(transform.filter==='nearest')return pixel(Math.floor((x-1)/65536),Math.floor((y-1)/65536));
		if(transform.filter==='bilinear'){
			const [tl,tr,bl,br]=taps(x,y);
			return bilinearInterpolation(tl,tr,bl,br,pixmanFixedToBilinearWeight(x-32768),pixmanFixedToBilinearWeight(y-32768));
		}
		const [a,r,g,b]=convolution(x,y,false);
		return ((a<<24)|(r<<16)|(g<<8)|b)>>>0;
	};
	const wide=(i:number):number[]=>{
		if(!inside(i))return [0,0,0,0];
		const [x,y]=coords(i);
		if(transform.filter==='nearest')return floats(pixel(Math.floor((x-1)/65536),Math.floor((y-1)/65536)));
		if(transform.filter==='box')return convolution(x,y,true);
		const values=taps(x,y).map(floats),dx=((x-32768)&65535)/65536,dy=((y-32768)&65535)/65536;
		const w=[f(f(1-dx)*f(1-dy)),f(dx*f(1-dy)),f(f(1-dx)*dy),f(dx*dy)];
		return [0,1,2,3].map(c=>f(f(f(f(values[0][c]*w[0])+f(values[1][c]*w[1]))+f(values[2][c]*w[2]))+f(values[3][c]*w[3])));
	};
	return {word,floats:wide};
}
