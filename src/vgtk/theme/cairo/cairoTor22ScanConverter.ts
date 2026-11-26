// Cairo 1.18.7 src/cairo-tor22-scan-converter.c (Glitter paths).
// Copyright (c) 2008 M Joonas Pihlaja; Copyright (c) 2007 David Turner.
// MIT, see COPYING-tor. FAST uses a different 4x4 raster grid, not TOR
// with a reduced tolerance. The C vertical full-row optimization
// produces the same cells as four identical subrows, emitted here.
import type {FixedEdge} from './cairoPolygon';
import type {ScanBounds} from './cairoTorScanConverter';

const GRID_X=4,GRID_Y=4;
interface Quorem {quo:number;rem:bigint}
interface Edge {ytop:number;heightLeft:number;dir:number;dy:bigint;x:Quorem;dxdy:Quorem}
interface Cell {coveredHeight:number;uncoveredArea:number}

// floored_divrem/floored_muldivrem.
function flooredMuldivrem(x:number,a:number,b:number):Quorem{
	const xa=BigInt(x)*BigInt(a),den=BigInt(b);
	let quo=xa/den,rem=xa%den;
	if(xa<0n&&rem!==0n){quo--;rem+=den;}
	return {quo:Number(quo),rem};
}

// glitter_scan_converter_add_edge then polygon_add_edge. Both x and y
// are truncated to the 2-bit grid before the line slope is computed.
function polygonAddEdge(edge:FixedEdge,ymin:number,ymax:number):Edge|undefined{
	let {p1,p2}=edge,dir=edge.dir??1;
	if(p1.y===p2.y)return;
	if(p1.y>p2.y){[p1,p2]=[p2,p1];dir=-dir;}
	const top=(edge.top??p1.y)>>6,bottom=(edge.bottom??p2.y)>>6;
	if(top>=bottom||top>=ymax||bottom<=ymin)return;
	const ytop=Math.max(top,ymin),ybot=Math.min(bottom,ymax);
	const x1=p1.x>>6,x2=p2.x>>6,y1=p1.y>>6;
	let y2=p2.y>>6;
	if(y1===y2)y2++;
	const dx=x2-x1,dy=y2-y1;
	const x=dx?flooredMuldivrem(ytop-y1,dx,dy):{quo:0,rem:0n};
	x.quo+=x1;x.rem-=BigInt(dy);
	const dxdy=dx?flooredMuldivrem(dx,1,dy):{quo:0,rem:0n};
	return {ytop,heightLeft:ybot-ytop,dir,dy:BigInt(dy),x,dxdy};
}
function addCell(cells:Map<number,Cell>,x:number,coveredHeight:number,uncoveredArea:number):void{
	const cell=cells.get(x);
	if(cell){cell.coveredHeight+=coveredHeight;cell.uncoveredArea+=uncoveredArea;}
	else cells.set(x,{coveredHeight,uncoveredArea});
}
// cell_list_add_subspan.
function cellListAddSubspan(cells:Map<number,Cell>,x1:number,x2:number):void{
	if(x1===x2)return;
	const ix1=x1>>2,ix2=x2>>2,fx1=x1&3,fx2=x2&3;
	if(ix1!==ix2){
		addCell(cells,ix1,1,2*fx1);
		addCell(cells,ix2,-1,-2*fx2);
	}else addCell(cells,ix1,0,2*(fx1-fx2));
}
// sub_row: pre-step integer edge x is the sample location, unlike TOR.
function subRow(active:readonly Edge[],cells:Map<number,Cell>,mask:number):void{
	let winding=0,xstart:number|undefined;
	for(let i=0;i<active.length;i++){
		const edge=active[i],xend=edge.x.quo;
		winding+=edge.dir;
		if((winding&mask)===0){
			if(active[i+1]?.x.quo!==xend){
				if(xstart!==undefined)cellListAddSubspan(cells,xstart,xend);
				xstart=undefined;
			}
		}else if(xstart===undefined)xstart=xend;
	}
	for(const e of active){
		if(--e.heightLeft){
			e.x.quo+=e.dxdy.quo;e.x.rem+=e.dxdy.rem;
			if(e.x.rem>=0n){e.x.quo++;e.x.rem-=e.dy;}
		}
	}
}
// GRID_AREA_TO_ALPHA when GRID_XY == 32, cast to uint8_t by span.
export function tor22GridAreaToAlpha(area:number):number{
	return ((area<<3)|-((area&0x20)>>5))&255;
}
function blitA8(cells:Map<number,Cell>,row:Uint8Array,xmin:number,maskless?:Uint8Array):void{
	let cover=0,prev=xmin;
	// blit_a8 compares raw grid areas, not quantized alpha bytes.
	// Adjacent equally quantized spans may not be merged by Cairo.
	const spans:{x:number;alpha:number}[]=[];
	let lastArea=0;
	const emit=(x:number,area:number)=>{
		if(maskless&&area!==lastArea){spans.push({x,alpha:tor22GridAreaToAlpha(area)});lastArea=area;}
	};
	const xmax=xmin+row.length;
	for(const [x,cell] of [...cells].sort((a,b)=>a[0]-b[0])){
		if(x<xmin){cover+=cell.coveredHeight*GRID_X*2;continue;}
		if(x>=xmax)break;
		if(x>prev)emit(prev,cover);
		if(x>prev)row.fill(tor22GridAreaToAlpha(cover),prev-xmin,x-xmin);
		cover+=cell.coveredHeight*GRID_X*2;
		emit(x,cover-cell.uncoveredArea);
		row[x-xmin]=tor22GridAreaToAlpha(cover-cell.uncoveredArea);
		prev=x+1;
	}
	if(prev<xmax)row.fill(tor22GridAreaToAlpha(cover),prev-xmin);
	if(maskless){
		if(prev<=xmax)emit(prev,cover);
		if(lastArea&&spans[spans.length-1].x<xmax)spans.push({x:xmax,alpha:0});
		for(let i=0;i+1<spans.length;i++){
			const a=spans[i],b=spans[i+1];
			if(a.alpha===255&&(spans.length===2||b.x-a.x>=8))maskless.fill(1,a.x-xmin,b.x-xmin);
		}
	}
}
export function tor22ScanConvert(edges:readonly FixedEdge[],bounds:ScanBounds,fillRule:0|1=0,maskless?:Uint8Array):Uint8Array{
	const {x,y,width,height}=bounds;
	if(![x,y,width,height].every(Number.isSafeInteger)||width<0||height<0||width*height>16777216)
		throw RangeError('Invalid scan converter bounds');
	const pixels=new Uint8Array(width*height),buckets=new Map<number,Edge[]>();
	for(const edge of edges){
		const e=polygonAddEdge(edge,y*GRID_Y,(y+height)*GRID_Y);
		if(!e)continue;
		const bucket=buckets.get(e.ytop);
		if(bucket)bucket.push(e);else buckets.set(e.ytop,[e]);
	}
	let active:Edge[]=[];
	const mask=fillRule===0?~0:1;
	for(let i=0;i<height;i++){
		const cells=new Map<number,Cell>();
		for(let sub=0;sub<GRID_Y;sub++){
			const bucket=buckets.get((y+i)*GRID_Y+sub);
			if(bucket)active=active.concat(bucket).sort((a,b)=>a.x.quo-b.x.quo);
			subRow(active,cells,mask);
			active=active.filter(e=>e.heightLeft>0).sort((a,b)=>a.x.quo-b.x.quo);
		}
		blitA8(cells,pixels.subarray(i*width,(i+1)*width),x,maskless?.subarray(i*width,(i+1)*width));
	}
	return pixels;
}
