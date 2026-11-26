// Cairo 1.18.7 cairo-clip-polygon.c, cairo-clip.c.
import type {CairoFixedPath} from './cairoPathFixed';
import {clipPolygonEdges,type FixedEdge,type FixedBox} from './cairoPolygon';
import {intersectPolygons} from './cairoPolygonIntersect';
import {boxEdges,boundsBox,boxExtents} from './cairoClipBoxes';

export interface ClipPath{
	edges:readonly FixedEdge[];
	rule:0|1;
	aa:number;
}
export function pathClipBounds(path:CairoFixedPath):FixedBox[]{
	const points=path.commands().flatMap(op=>op.type===2?op.points:op.type===3?[]:[op.point]);
	if(!points.length)return [];
	let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
	for(const p of points){l=Math.min(l,p.x);t=Math.min(t,p.y);r=Math.max(r,p.x);b=Math.max(b,p.y);}
	return l<r&&t<b?[boundsBox(boxExtents([{p1:{x:l,y:t},p2:{x:r,y:b}}]))]:[];
}

// _cairo_clip_get_polygon: newest path first. Same-antialias paths
// intersect geometrically rather than multiplying coverage masks.
export function clipPolygon(paths:readonly ClipPath[],boxes:readonly FixedBox[]):{edges:FixedEdge[];rule:0|1;aa:number}{
	if(!paths.length||!boxes.length)return {edges:[],rule:0,aa:0};
	const first=paths[0];
	if(paths.some(p=>p.aa!==first.aa))throw Error('Cairo TypeScript mixed-antialias clip is not yet supported');
	let edges=clipPolygonEdges(first.edges,boxes.length===1?boxes:[]);
	let rule=first.rule;
	if(boxes.length>1){edges=intersectPolygons(edges,boxEdges(boxes),rule,0);rule=0;}
	for(const p of paths.slice(1)){
		edges=intersectPolygons(edges,p.edges,rule,p.rule);rule=0;
	}
	return {edges,rule,aa:first.aa};
}

// _add_edge's extents use the clipped line's abscissa at top and bottom.
export function polygonBox(edges:readonly FixedEdge[]):FixedBox[]{
	let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
	for(const e of clipPolygonEdges(edges,[])){
		const top=e.top!,bottom=e.bottom!;
		const x=(y:number)=>e.p1.x+Number(BigInt(y-e.p1.y)*BigInt(e.p2.x-e.p1.x)/BigInt(e.p2.y-e.p1.y));
		l=Math.min(l,x(top),x(bottom));r=Math.max(r,x(top),x(bottom));t=Math.min(t,top);b=Math.max(b,bottom);
	}
	return l<r&&t<b?[{p1:{x:l,y:t},p2:{x:r,y:b}}]:[];
}
