// Cairo 1.18.7 src/cairo-polygon.c, cairo-fixed-private.h.
// Copyright 2002 University of Southern California, 2007 Mozilla
// Corporation. LGPL-2.1-only OR MPL-1.1, see adjacent license files.
export interface FixedPoint {x:number;y:number}
export interface FixedEdge {p1:FixedPoint;p2:FixedPoint;dir?:number;top?:number;bottom?:number}
export interface FixedBox {p1:FixedPoint;p2:FixedPoint}

// _cairo_fixed_mul_div_floor calls _cairo_int64_32_div, which on the
// pinned 64-bit integer build truncates toward zero despite its name.
function fixedMulDivFloor(a:number,b:number,c:number):number{
	return Number(BigInt(a)*BigInt(b)/BigInt(c));
}
// _cairo_edge_compute_intersection_y_for_x.
function intersectionY(p1:FixedPoint,p2:FixedPoint,x:number):number{
	if(x===p1.x)return p1.y;
	if(x===p2.x)return p2.y;
	const dx=p2.x-p1.x;
	return p1.y+(dx?fixedMulDivFloor(x-p1.x,p2.y-p1.y,dx):0);
}
// _cairo_edge_compute_intersection_x_for_y.
function intersectionX(p1:FixedPoint,p2:FixedPoint,y:number):number{
	if(y===p1.y)return p1.x;
	if(y===p2.y)return p2.x;
	const dy=p2.y-p1.y;
	return p1.x+(dy?fixedMulDivFloor(y-p1.y,p2.x-p1.x,dy):0);
}

// _cairo_polygon_add_edge and _add_clipped_edge. Retain the original
// line equation and restrict only top/bottom. Vertical clip-boundary
// edges preserve winding; clipping the endpoints would change coverage.
export function clipPolygonEdges(edges:readonly FixedEdge[],limits:readonly FixedBox[]):FixedEdge[]{
	const out:FixedEdge[]=[];
	for(const edge of edges){
		let {p1,p2}=edge,dir=edge.dir??1;
		if(p1.y===p2.y)continue;
		if(p1.y>p2.y){[p1,p2]=[p2,p1];dir=-dir;}
		const top=edge.top??p1.y,bottom=edge.bottom??p2.y;
		const add=(a:FixedPoint,b:FixedPoint,t:number,u:number)=>{
			if(t<u)out.push({p1:a,p2:b,dir,top:t,bottom:u});
		};
		if(!limits.length){add(p1,p2,top,bottom);continue;}
		for(const limit of limits){
			if(top>=limit.p2.y||bottom<=limit.p1.y)continue;
			const botLeft={x:limit.p1.x,y:limit.p2.y};
			const topRight={x:limit.p2.x,y:limit.p1.y};
			let topY=Math.max(top,limit.p1.y),botY=Math.min(bottom,limit.p2.y);
			const pleft=Math.min(p1.x,p2.x),pright=Math.max(p1.x,p2.x);
			if(limit.p1.x<=pleft&&pright<=limit.p2.x){
				add(p1,p2,topY,botY);
			}else if(pright<=limit.p1.x){
				add(limit.p1,botLeft,topY,botY);
			}else if(limit.p2.x<=pleft){
				add(topRight,limit.p2,topY,botY);
			}else{
				let leftY:number,rightY:number;
				const topLeftToBottomRight=(p1.x<=p2.x)===(p1.y<=p2.y);
				if(topLeftToBottomRight){
					if(pleft>=limit.p1.x)leftY=topY;
					else{
						leftY=intersectionY(p1,p2,limit.p1.x);
						if(intersectionX(p1,p2,leftY)<limit.p1.x)leftY++;
					}
					leftY=Math.min(leftY,botY);
					if(topY<leftY){add(limit.p1,botLeft,topY,leftY);topY=leftY;}
					if(pright<=limit.p2.x)rightY=botY;
					else{
						rightY=intersectionY(p1,p2,limit.p2.x);
						if(intersectionX(p1,p2,rightY)>limit.p2.x)rightY--;
					}
					rightY=Math.max(rightY,topY);
					if(botY>rightY){add(topRight,limit.p2,rightY,botY);botY=rightY;}
				}else{
					if(pright<=limit.p2.x)rightY=topY;
					else{
						rightY=intersectionY(p1,p2,limit.p2.x);
						if(intersectionX(p1,p2,rightY)>limit.p2.x)rightY++;
					}
					rightY=Math.min(rightY,botY);
					if(topY<rightY){add(topRight,limit.p2,topY,rightY);topY=rightY;}
					if(pleft>=limit.p1.x)leftY=botY;
					else{
						leftY=intersectionY(p1,p2,limit.p1.x);
						if(intersectionX(p1,p2,leftY)<limit.p1.x)leftY--;
					}
					leftY=Math.max(leftY,topY);
					if(botY>leftY){add(limit.p1,botLeft,leftY,botY);botY=leftY;}
				}
				if(topY!==botY)add(p1,p2,topY,botY);
			}
		}
	}
	return out;
}
