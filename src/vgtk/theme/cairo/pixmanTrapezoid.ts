// pixman 0.44.2 pixman-trap.c, pixman-edge.c, pixman-edge-imp.h.
// Copyright 2002, 2004 Keith Packard. See adjacent COPYING-pixman.
import type {FixedEdge} from './cairoPolygon';
import type {CoverageBounds} from './cairoRectangularScanConverter';

export interface Trapezoid{left:FixedEdge;right:FixedEdge;top:number;bottom:number}

// pixman_edge_init and pixman_edge_step in 16.16. Reconstruct the
// walker at each sample without accumulating floating-point error.
function sampleX(e:FixedEdge,y:number,ox:number):number{
	const x0=BigInt(e.p1.x*256-ox*65536),dy=BigInt((e.p2.y-e.p1.y)*256);
	const dx=BigInt((e.p2.x-e.p1.x)*256),n=BigInt(y-e.p1.y*256);
	const sign=dx<0n?-1n:1n,abs=dx*sign;
	const stepx=abs/dy*sign,rem=abs%dy;
	let x=x0+n*stepx,error=(dx<0n?0n:-dy)+n*rem;
	if(n>=0n){
		if(error>0n)x+=(error+dy-1n)/dy*sign;
	}else if(error<=-dy)x-=(-error/dy)*sign;
	return Number(x);
}

// pixman_rasterize_trapezoid. A8 uses fifteen y samples and seventeen
// x samples; A1 samples the pixel center with the native NW tie bias.
export function rasterizeTrapezoids(traps:readonly Trapezoid[],b:CoverageBounds,mono=false):Uint8Array{
	const out=new Uint8Array(b.width*b.height);
	const ny=mono?1:15,nx=mono?1:17,sy=Math.floor(65536/ny),sx=Math.floor(65536/nx);
	const firstY=Math.floor((65536-(ny-1)*sy)/2),firstX=Math.floor((65536-(nx-1)*sx)/2);
	for(const t of traps){
		const top=t.top*256,bottom=t.bottom*256;
		for(let row=Math.max(0,Math.floor(t.top/256)-b.y);row<Math.min(b.height,Math.ceil(t.bottom/256)-b.y);row++){
			const start=(row+b.y)*65536;
			for(let i=0;i<ny;i++){
				const y=start+firstY+i*sy;if(y<top||y>=bottom)continue;
				let l=sampleX(t.left,y,b.x),r=sampleX(t.right,y,b.x);
				if(mono){l+=32767;r+=32767;}
				l=Math.max(0,l);r=Math.min(b.width*65536-(mono?0:1),r);
				if(r<=l)continue;
				const lx=Math.floor(l/65536),rx=Math.floor(r/65536),offset=row*b.width;
				if(mono){out.fill(255,offset+lx,offset+rx);continue;}
				const ls=Math.floor(((l&65535)+firstX)/sx),rs=Math.floor(((r&65535)+firstX)/sx);
				const add=(x:number,a:number)=>{out[offset+x]=Math.min(255,out[offset+x]+a);};
				if(lx===rx)add(lx,rs-ls);
				else{add(lx,nx-ls);for(let x=lx+1;x<rx;x++)add(x,nx);add(rx,rs);}
			}
		}
	}
	return out;
}
