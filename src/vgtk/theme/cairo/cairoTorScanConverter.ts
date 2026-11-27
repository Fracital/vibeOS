// Cairo 1.18.7 src/cairo-tor-scan-converter.c (Glitter paths).
// Copyright (c) 2008 M Joonas Pihlaja; Copyright (c) 2007 David Turner.
// MIT, see COPYING-tor. Grid X=256, Y=15. The C pool/list bookkeeping
// is replaced by arrays and Maps; the integer edge/area equations remain.
import {cairoFixedIntegerFloor,cairoFixedFractionalPart} from './cairoFixed';
import type {FixedEdge} from './cairoPolygon';

const GRID_X=256,GRID_Y=15;
export interface ScanBounds {x:number;y:number;width:number;height:number}
interface Quorem {quo:number;rem:bigint}
interface Edge {
	ytop:number;
	heightLeft:number;
	dir:number;
	cell:number;
	x:Quorem;
	dxdy:Quorem;
	dxdyFull:Quorem;
	dy:bigint;
}
interface Cell {coveredHeight:number;uncoveredArea:number}

function quorem(n:bigint,d:bigint):Quorem{
	return {quo:Number(n/d),rem:n%d};
}
function normalize(x:Quorem,dy:bigint):Quorem{
	if(x.rem<0n){x.quo--;x.rem+=dy;}
	else if(x.rem>=dy){x.quo++;x.rem-=dy;}
	return x;
}
function cellAt(x:Quorem,dy:bigint):number{
	return x.quo+Number(dy!==0n&&x.rem>=dy/2n);
}
// INPUT_TO_GRID_general, 64-bit multiply then arithmetic shift.
function inputToGridY(y:number):number{
	return Number((BigInt(y)*15n+128n)>>8n);
}

// polygon_add_edge: snap only y to the 15-row grid, then evaluate x
// at the half-subrow sample. Preserve the signed quotient/remainder
// of the slope and use the C normalization (not a floating x increment).
function polygonAddEdge(edge:FixedEdge,ymin:number,ymax:number):Edge|undefined{
	let {p1,p2}=edge,dir=edge.dir??1;
	if(p1.y===p2.y)return;
	if(p1.y>p2.y){[p1,p2]=[p2,p1];dir=-dir;}
	const ytop=Math.max(ymin,inputToGridY(edge.top??p1.y));
	const ybot=Math.min(ymax,inputToGridY(edge.bottom??p2.y));
	const heightLeft=ybot-ytop;
	if(heightLeft<=0)return;
	if(p1.x===p2.x)
		return {ytop,heightLeft,dir,cell:p1.x,x:{quo:p1.x,rem:0n},dxdy:{quo:0,rem:0n},dxdyFull:{quo:0,rem:0n},dy:0n};
	const ex=BigInt(p2.x-p1.x)*256n;
	const ey=BigInt(p2.y-p1.y)*15n*512n;
	const dxdy=quorem(ex*512n,ey);
	const tmp=((BigInt(2*ytop+1)<<8n)-BigInt(p1.y)*30n)*ex;
	const x=quorem(tmp,ey);
	x.quo+=p1.x;
	normalize(x,ey);
	const dxdyFull=heightLeft>=GRID_Y?quorem(ex*7680n,ey):{quo:0,rem:0n};
	return {ytop,heightLeft,dir,cell:cellAt(x,ey),x,dxdy,dxdyFull,dy:ey};
}

// step, full_step, can_do_full_row.
function nextPosition(edge:Edge,delta:Quorem):Quorem{
	if(edge.dy===0n)return {...edge.x};
	return normalize({quo:edge.x.quo+delta.quo,rem:edge.x.rem+delta.rem},edge.dy);
}
function step(edge:Edge,full:boolean):void{
	if(edge.dy===0n)return;
	edge.x=nextPosition(edge,full?edge.dxdyFull:edge.dxdy);
	edge.cell=cellAt(edge.x,edge.dy);
}
function canDoFullRow(active:readonly Edge[]):boolean{
	let prev=-Infinity;
	for(const edge of active){
		if(edge.heightLeft<GRID_Y)return false;
		const x=cellAt(nextPosition(edge,edge.dxdyFull),edge.dy);
		if(x<prev)return false;
		prev=x;
	}
	return true;
}

function addCell(cells:Map<number,Cell>,x:number,coveredHeight:number,uncoveredArea:number):void{
	const cell=cells.get(x);
	if(cell){cell.coveredHeight+=coveredHeight;cell.uncoveredArea+=uncoveredArea;}
	else cells.set(x,{coveredHeight,uncoveredArea});
}

// cell_list_add_subspan.
function cellListAddSubspan(cells:Map<number,Cell>,x1:number,x2:number):void{
	if(x1===x2)return;
	const ix1=cairoFixedIntegerFloor(x1),ix2=cairoFixedIntegerFloor(x2);
	const fx1=cairoFixedFractionalPart(x1),fx2=cairoFixedFractionalPart(x2);
	if(ix1!==ix2){
		addCell(cells,ix1,1,2*fx1);
		addCell(cells,ix2,-1,-2*fx2);
	}else addCell(cells,ix1,0,2*(fx1-fx2));
}

// cell_list_render_edge: analytically integrate a non-intersecting full
// row. Step back half a subrow using C signed integer division.
function cellListRenderEdge(cells:Map<number,Cell>,edge:Edge,sign:number):void{
	let x1={...edge.x};
	step(edge,true);
	let x2={...edge.x};
	if(edge.dy!==0n){
		for(const x of [x1,x2]){
			x.quo-=Math.trunc(edge.dxdy.quo/2);
			x.rem-=edge.dxdy.rem/2n;
			normalize(x,edge.dy);
		}
	}
	let ix1=cairoFixedIntegerFloor(x1.quo),ix2=cairoFixedIntegerFloor(x2.quo);
	let fx1=cairoFixedFractionalPart(x1.quo),fx2=cairoFixedFractionalPart(x2.quo);
	if(ix1===ix2){
		addCell(cells,ix1,sign*GRID_Y,sign*(fx1+fx2)*GRID_Y);
		return;
	}
	if(ix2<ix1){
		[ix1,ix2]=[ix2,ix1];[fx1,fx2]=[fx2,fx1];[x1,x2]=[x2,x1];
	}
	const dx=BigInt(x2.quo-x1.quo)*edge.dy+x2.rem-x1.rem;
	const tmp=(BigInt((ix1+1)*GRID_X)*edge.dy-BigInt(x1.quo)*edge.dy-x1.rem)*15n;
	const y=quorem(tmp,dx);
	addCell(cells,ix1,sign*y.quo,sign*y.quo*(GRID_X+fx1));
	let yLast=y.quo;
	if(ix1+1<ix2){
		const dydx=quorem(3840n*edge.dy,dx);
		for(let ix=ix1+1;ix<ix2;ix++){
			y.quo+=dydx.quo;y.rem+=dydx.rem;
			if(y.rem>=dx){y.quo++;y.rem-=dx;}
			const delta=y.quo-yLast;
			addCell(cells,ix,sign*delta,sign*delta*GRID_X);
			yLast=y.quo;
		}
	}
	addCell(cells,ix2,sign*(GRID_Y-yLast),sign*(GRID_Y-yLast)*fx2);
}

// merge_sorted_edges and sort_edges: preserve Cairo's alternating
// tie order. Equal cell positions can have different slopes, and
// selecting another edge changes the analytical full-row area.
function mergeEdges(a:Edge[],b:Edge[]):Edge[]{
	const out:Edge[]=[];
	let i=0,j=0;
	let first=a[0].cell<=b[0].cell;
	while(i<a.length&&j<b.length){
		if(first){const x=b[j].cell;while(i<a.length&&a[i].cell<=x)out.push(a[i++]);}
		else{const x=a[i].cell;while(j<b.length&&b[j].cell<=x)out.push(b[j++]);}
		first=!first;
	}
	return out.concat(a.slice(i),b.slice(j));
}
function sortEdges(list:Edge[],start:number,level:number):{sorted:Edge[];next:number}{
	if(start+1>=list.length)return {sorted:[list[start]],next:start+1};
	let sorted=list[start].cell<=list[start+1].cell?[list[start],list[start+1]]:[list[start+1],list[start]];
	let next=start+2;
	for(let i=0;i<level&&next<list.length;i++){
		const part=sortEdges(list,next,i);
		sorted=mergeEdges(sorted,part.sorted);next=part.next;
	}
	return {sorted,next};
}
// sub_row: step edges in old traversal order and insertion-sort
// backwards as Cairo does. The winding test sees pre-step xend and
// the next edge's as-yet-unstepped cell.
function subRow(active:Edge[],cells:Map<number,Cell>,mask:number):Edge[]{
	let winding=0,start:number|undefined,prevX=-Infinity;
	const next:Edge[]=[];
	for(let i=0;i<active.length;i++){
		const e=active[i],end=e.cell;
		if(--e.heightLeft){
			step(e,false);
			if(e.cell<prevX){
				let j=next.length;
				while(j&&e.cell<next[j-1].cell)j--;
				next.splice(j,0,e);
			}else{prevX=e.cell;next.push(e);}
		}
		winding+=e.dir;
		if((winding&mask)===0){
			if(active[i+1]?.cell!==end){
				if(start!==undefined)cellListAddSubspan(cells,start,end);
				start=undefined;
			}
		}else if(start===undefined)start=end;
	}
	return next;
}
// full_row: process the left and right boundary of each winding
// interval in native order, stepping internal edges once.
function fullRow(active:Edge[],cells:Map<number,Cell>,mask:number):Edge[]{
	let i=0;
	while(i<active.length){
		const left=active[i++];let winding=left.dir;
		while(i<active.length){
			const right=active[i++];winding+=right.dir;
			if((winding&mask)===0&&active[i]?.cell!==right.cell){
				cellListRenderEdge(cells,left,1);cellListRenderEdge(cells,right,-1);break;
			}
			step(right,true);
		}
	}
	for(const e of active)e.heightLeft-=GRID_Y;
	return active.filter(e=>e.heightLeft>0);
}

// GRID_AREA_TO_ALPHA with GRID_XY = 2*256*15.
export function torGridAreaToAlpha(area:number):number{
	return (area+(area<<4)+256)>>9;
}

// blit_a8. Convert cell deltas to coverage over the clipped row.
function blitA8(cells:Map<number,Cell>,row:Uint8Array,xmin:number,maskless?:Uint8Array):void{
	let cover=0,prev=xmin;
	// blit_a8 compares raw grid areas, not quantized alpha bytes.
	// Adjacent equally quantized spans may not be merged by Cairo.
	const spans:{x:number;alpha:number}[]=[];
	let lastArea=0;
	const emit=(x:number,area:number)=>{
		if(maskless&&area!==lastArea){spans.push({x,alpha:torGridAreaToAlpha(area)});lastArea=area;}
	};
	const xmax=xmin+row.length;
	for(const [x,cell] of [...cells].sort((a,b)=>a[0]-b[0])){
		if(x<xmin){cover+=cell.coveredHeight*GRID_X*2;continue;}
		if(x>=xmax)break;
		if(x>prev)emit(prev,cover);
		if(x>prev)row.fill(torGridAreaToAlpha(cover),prev-xmin,x-xmin);
		cover+=cell.coveredHeight*GRID_X*2;
		emit(x,cover-cell.uncoveredArea);
		row[x-xmin]=torGridAreaToAlpha(cover-cell.uncoveredArea);
		prev=x+1;
	}
	if(prev<xmax)row.fill(torGridAreaToAlpha(cover),prev-xmin);
	if(maskless){
		if(prev<=xmax)emit(prev,cover);
		if(lastArea&&spans[spans.length-1].x<xmax)spans.push({x:xmax,alpha:0});
		for(let i=0;i+1<spans.length;i++){
			const a=spans[i],b=spans[i+1];
			if(a.alpha===255&&(spans.length===2||b.x-a.x>=8))maskless.fill(1,a.x-xmin,b.x-xmin);
		}
	}
}

// glitter_scan_converter_render: activate edges in y buckets, select
// full row only when no edge starts/ends midrow and order is preserved.
// Native optimizes vertical runs across identical rows; here each row
// is emitted explicitly, with the same integer coverage.
export function torScanConvert(edges:readonly FixedEdge[],bounds:ScanBounds,fillRule:0|1=0,maskless?:Uint8Array):Uint8Array{
	const {x,y,width,height}=bounds;
	if(![x,y,width,height].every(Number.isSafeInteger)||width<0||height<0||width*height>16777216)
		throw RangeError('Invalid scan converter bounds');
	const pixels=new Uint8Array(width*height);
	const buckets=new Map<number,Edge[]>();
	for(const edge of edges){
		const e=polygonAddEdge(edge,y*GRID_Y,(y+height)*GRID_Y);
		if(!e)continue;
		const bucket=buckets.get(e.ytop);
		if(bucket)bucket.push(e);else buckets.set(e.ytop,[e]);
	}
	let active:Edge[]=[];
	const mask=fillRule===0?~0:1;
	const activate=(gridY:number)=>{
		const bucket=buckets.get(gridY);
		if(bucket){const sorted=sortEdges(bucket,0,0xffffffff).sorted;active=active.length?mergeEdges(active,sorted):sorted;}
	};
	for(let row=0;row<height;row++){
		const gridY=(y+row)*GRID_Y;
		const cells=new Map<number,Cell>();
		activate(gridY);
		let midrow=false;
		for(let sub=1;sub<GRID_Y;sub++)if(buckets.has(gridY+sub)){midrow=true;break;}
		if(!midrow&&canDoFullRow(active))active=fullRow(active,cells,mask);
		else for(let sub=0;sub<GRID_Y;sub++){
			if(sub)activate(gridY+sub);
			active=subRow(active,cells,mask);
		}
		blitA8(cells,pixels.subarray(row*width,(row+1)*width),x,maskless?.subarray(row*width,(row+1)*width));
	}
	return pixels;
}
