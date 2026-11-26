// Cairo 1.18.7 cairo-clip-boxes.c, cairo-boxes-intersect.c.
// Clip boxes are disjoint, fixed 24.8 rectangles in device coordinates.
// The clip's integer extents are outward-rounded, not its geometry.
import type {CairoFixedPath} from './cairoPathFixed';
import type {FixedBox,FixedEdge} from './cairoPolygon';
import {pathFillBoxes,tessellateRectilinear,type CoverageBounds} from './cairoRectangularScanConverter';
import {tessellateRectangular} from './cairoRectangularTessellator';

export function boundsBox(b:CoverageBounds):FixedBox{
	return {p1:{x:b.x*256,y:b.y*256},p2:{x:(b.x+b.width)*256,y:(b.y+b.height)*256}};
}
export function boxExtents(boxes:readonly FixedBox[]):CoverageBounds{
	if(!boxes.length)return {x:0,y:0,width:0,height:0};
	let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
	for(const box of boxes){l=Math.min(l,box.p1.x);t=Math.min(t,box.p1.y);r=Math.max(r,box.p2.x);b=Math.max(b,box.p2.y);}
	const x=Math.floor(l/256),y=Math.floor(t/256);
	return {x,y,width:Math.ceil(r/256)-x,height:Math.ceil(b/256)-y};
}
export function alignedBoxes(boxes:readonly FixedBox[]):boolean{
	return boxes.every(b=>!((b.p1.x|b.p1.y|b.p2.x|b.p2.y)&255));
}
export function containsBox(boxes:readonly FixedBox[],b:FixedBox):boolean{
	return boxes.some(a=>a.p1.x<=b.p1.x&&a.p1.y<=b.p1.y&&a.p2.x>=b.p2.x&&a.p2.y>=b.p2.y);
}
// _cairo_clip_intersect_rectangle_box and _cairo_boxes_intersect.
export function intersectBoxes(a:readonly FixedBox[],b:readonly FixedBox[]):FixedBox[]{
	const out:FixedBox[]=[];
	for(const p of a)for(const q of b){
		const x=Math.max(p.p1.x,q.p1.x),y=Math.max(p.p1.y,q.p1.y),r=Math.min(p.p2.x,q.p2.x),s=Math.min(p.p2.y,q.p2.y);
		if(x<r&&y<s)out.push({p1:{x,y},p2:{x:r,y:s}});
	}
	return out;
}
// _cairo_clip_intersect_rectilinear_path.
export function rectilinearPathBoxes(path:CairoFixedPath,bounds:CoverageBounds,rule:0|1,aa:number):FixedBox[]|undefined{
	if(path.commands().some(op=>op.type===2))return;
	const edges=path.fillEdges();
	if(edges.some(e=>e.p1.x!==e.p2.x))return;
	const boxes=pathFillBoxes(path.commands(),bounds,aa);
	return boxes?tessellateRectangular(boxes,rule):tessellateRectilinear(edges,bounds,rule,aa);
}
// _cairo_polygon_init_box_array.
export function boxEdges(boxes:readonly FixedBox[]):FixedEdge[]{
	return boxes.flatMap(b=>[
		{p1:b.p1,p2:{x:b.p1.x,y:b.p2.y}},
		{p1:b.p2,p2:{x:b.p2.x,y:b.p1.y}},
	]);
}
