// Cairo 1.18.7, src/cairo-pen.c, cairo-slope.c, cairo-matrix.c.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
import {cairoFixedFromDouble} from './cairoFixed';
import {slope,type Slope} from './cairoSpline';
import type {FixedPoint} from './cairoPolygon';
import type {CairoMatrix} from './cairoPathFixed';

export interface PenVertex{point:FixedPoint;cw:Slope;ccw:Slope}
// _cairo_matrix_has_unity_scale and transformed_circle_major_axis.
export function circleMajorAxis(m:CairoMatrix,radius:number):number{
	const near=(a:number,b:number)=>Math.abs(a-b)<1/256;
	if((near(m.xy,0)&&near(m.yx,0)&&near(Math.abs(m.xx),1)&&near(Math.abs(m.yy),1))||
		(near(m.xx,0)&&near(m.yy,0)&&near(Math.abs(m.xy),1)&&near(Math.abs(m.yx),1)))return radius;
	const i=m.xx*m.xx+m.yx*m.yx,j=m.xy*m.xy+m.yy*m.yy;
	return radius*Math.sqrt(0.5*(i+j)+Math.hypot(0.5*(i-j),m.xx*m.xy+m.yx*m.yy));
}
// _cairo_pen_vertices_needed.
export function penVerticesNeeded(tolerance:number,radius:number,m:CairoMatrix):number{
	const major=circleMajorAxis(m,radius);
	if(tolerance>=4*major)return 1;
	if(tolerance>=major)return 4;
	const divisor=Math.acos(1-tolerance/major);
	if(divisor===0)return 4;
	const n=Math.ceil(2*Math.PI/divisor);
	return Math.max(4,n+(n&1));
}
// _cairo_pen_init, _cairo_pen_compute_slopes.
export function createPen(radius:number,tolerance:number,m:CairoMatrix):PenVertex[]{
	const n=penVerticesNeeded(tolerance,radius,m),reflect=m.xx*m.yy-m.xy*m.yx<0;
	const points:FixedPoint[]=[];
	for(let i=0;i<n;i++){
		let theta=2*Math.PI*i/n;if(reflect)theta=-theta;
		const x=radius*Math.cos(theta),y=radius*Math.sin(theta);
		points.push({x:cairoFixedFromDouble(m.xx*x+m.xy*y),y:cairoFixedFromDouble(m.yx*x+m.yy*y)});
	}
	return points.map((point,i)=>({point,cw:slope(points[(i+n-1)%n],point),ccw:slope(point,points[(i+1)%n])}));
}
// _cairo_slope_compare: signed 64-bit cross products and opposite-angle ties.
export function slopeCompare(a:Slope,b:Slope):number{
	const ab=BigInt(a.dy)*BigInt(b.dx),ba=BigInt(b.dy)*BigInt(a.dx);
	if(ab!==ba)return ab<ba?-1:1;
	const az=a.dx===0&&a.dy===0,bz=b.dx===0&&b.dy===0;
	if(az)return bz?0:1;if(bz)return -1;
	if((a.dx^b.dx)<0||(a.dy^b.dy)<0)return a.dx>0||(a.dx===0&&a.dy>0)?-1:1;
	return 0;
}
// _cairo_pen_find_active_cw_vertex_index.
export function activeCwVertex(pen:readonly PenVertex[],s:Slope):number{
	for(let i=0;i<pen.length;i++)if(slopeCompare(s,pen[i].ccw)<0&&slopeCompare(s,pen[i].cw)>=0)return i;
	return 0;
}
// _cairo_pen_find_active_ccw_vertex_index.
export function activeCcwVertex(pen:readonly PenVertex[],s:Slope):number{
	const rev={dx:-s.dx|0,dy:-s.dy|0};
	for(let i=pen.length-1;i>=0;i--)if(slopeCompare(pen[i].ccw,rev)>=0&&slopeCompare(pen[i].cw,rev)<0)return i;
	return pen.length-1;
}
// _cairo_pen_find_active_cw_vertices.
export function activeCwVertices(pen:readonly PenVertex[],input:Slope,output:Slope):[number,number]{
	const n=pen.length;let lo=0,hi=n,i=(lo+hi)>>1;
	do{if(slopeCompare(pen[i].cw,input)<0)lo=i;else hi=i;i=(lo+hi)>>1;}while(hi-lo>1);
	if(slopeCompare(pen[i].cw,input)<0)i=(i+1)%n;
	const start=i;
	if(slopeCompare(output,pen[i].ccw)>=0){
		lo=i;hi=i+n;i=(lo+hi)>>1;
		do{if(slopeCompare(pen[i%n].cw,output)>0)hi=i;else lo=i;i=(lo+hi)>>1;}while(hi-lo>1);
		i%=n;
	}
	return [start,i];
}
// _cairo_pen_find_active_ccw_vertices.
export function activeCcwVertices(pen:readonly PenVertex[],input:Slope,output:Slope):[number,number]{
	const n=pen.length;let lo=0,hi=n,i=(lo+hi)>>1;
	do{if(slopeCompare(input,pen[i].ccw)<0)lo=i;else hi=i;i=(lo+hi)>>1;}while(hi-lo>1);
	if(slopeCompare(input,pen[i].ccw)<0)i=(i+1)%n;
	const start=i;
	if(slopeCompare(pen[i].cw,output)<=0){
		lo=i;hi=i+n;i=(lo+hi)>>1;
		do{if(slopeCompare(output,pen[i%n].ccw)>0)hi=i;else lo=i;i=(lo+hi)>>1;}while(hi-lo>1);
		i%=n;
	}
	return [start,i];
}
