// Cairo 1.18.7 src/cairo-mono-scan-converter.c.
// Copyright (c) 2011 Intel Corporation. MIT, see COPYING-mono.
// The linked list and repeated vertical rows become arrays and explicit
// row emission. Keep native round-down sample and signed integer DDA.
import {cairoFixedIntegerRoundDown} from './cairoFixed';
import type {FixedEdge} from './cairoPolygon';
import type {ScanBounds} from './cairoTorScanConverter';

interface Quorem {quo:number;rem:bigint}
interface Edge {ytop:number;heightLeft:number;dir:number;dy:bigint;x:Quorem;dxdy:Quorem}

// floored_muldivrem; denominator positive for oriented edges.
function flooredMuldivrem(x:number,a:number,b:number):Quorem{
	const xa=BigInt(x)*BigInt(a),den=BigInt(b);
	let quo=xa/den,rem=xa%den;
	if(xa<0n&&rem!==0n){quo--;rem+=den;}
	return {quo:Number(quo),rem};
}
function polygonAddEdge(edge:FixedEdge,ymin:number,ymax:number):Edge|undefined{
	let {p1,p2}=edge,dir=edge.dir??1;
	if(p1.y===p2.y)return;
	if(p1.y>p2.y){[p1,p2]=[p2,p1];dir=-dir;}
	const ytop=Math.max(cairoFixedIntegerRoundDown(edge.top??p1.y),ymin);
	const ybot=Math.min(cairoFixedIntegerRoundDown(edge.bottom??p2.y),ymax);
	if(ybot<=ytop)return;
	const dx=p2.x-p1.x,dy=p2.y-p1.y;
	const x=dx?flooredMuldivrem(ytop*256+127-p1.y,dx,dy):{quo:0,rem:0n};
	x.quo+=p1.x;x.rem-=BigInt(dy);
	const dxdy=dx?flooredMuldivrem(dx,256,dy):{quo:0,rem:0n};
	return {ytop,heightLeft:ybot-ytop,dir,dy:dx?BigInt(dy):0n,x,dxdy};
}

// row: use the pre-step x, round down and merge adjacent spans as C
// does (the next rounded crossing must be strictly beyond xend+1).
function row(active:readonly Edge[],out:Uint8Array,xmin:number,mask:number):void{
	let winding=0,xstart:number|undefined;
	const xmax=xmin+out.length;
	for(let i=0;i<active.length;i++){
		const edge=active[i],xend=cairoFixedIntegerRoundDown(edge.x.quo);
		winding+=edge.dir;
		if((winding&mask)===0){
			const next=active[i+1];
			if(!next||cairoFixedIntegerRoundDown(next.x.quo)>xend+1){
				if(xstart!==undefined){
					const a=Math.max(xmin,xstart),b=Math.min(xmax,xend);
					if(b>a)out.fill(255,a-xmin,b-xmin);
				}
				xstart=undefined;
			}
		}else if(xstart===undefined)xstart=xend;
	}
}

// mono_scan_converter_render.
export function monoScanConvert(edges:readonly FixedEdge[],bounds:ScanBounds,fillRule:0|1=0):Uint8Array{
	const {x,y,width,height}=bounds;
	if(![x,y,width,height].every(Number.isSafeInteger)||width<0||height<0||width*height>16777216)
		throw RangeError('Invalid scan converter bounds');
	const pixels=new Uint8Array(width*height),buckets=new Map<number,Edge[]>();
	for(const edge of edges){
		const e=polygonAddEdge(edge,y,y+height);
		if(!e)continue;
		const bucket=buckets.get(e.ytop);
		if(bucket)bucket.unshift(e);else buckets.set(e.ytop,[e]);
	}
	let active:Edge[]=[];
	const mask=fillRule===0?~0:1;
	for(let i=0;i<height;i++){
		const bucket=buckets.get(y+i);
		if(bucket)active=active.concat(bucket).sort((a,b)=>a.x.quo-b.x.quo);
		row(active,pixels.subarray(i*width,(i+1)*width),x,mask);
		for(const edge of active){
			if(--edge.heightLeft&&edge.dy!==0n){
				edge.x.quo+=edge.dxdy.quo;edge.x.rem+=edge.dxdy.rem;
				if(edge.x.rem>=0n){edge.x.quo++;edge.x.rem-=edge.dy;}
			}
		}
		active=active.filter(e=>e.heightLeft>0).sort((a,b)=>a.x.quo-b.x.quo);
	}
	return pixels;
}
