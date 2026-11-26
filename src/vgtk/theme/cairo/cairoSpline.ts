// Cairo 1.18.7, src/cairo-spline.c.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
import {cairoFixedToDouble} from './cairoFixed';
import type {FixedPoint} from './cairoPolygon';

export type SplineKnots=readonly [FixedPoint,FixedPoint,FixedPoint,FixedPoint];
export type Slope={dx:number;dy:number};
export const samePoint=(a:FixedPoint,b:FixedPoint):boolean=>a.x===b.x&&a.y===b.y;
export const slope=(a:FixedPoint,b:FixedPoint):Slope=>({dx:(b.x-a.x)|0,dy:(b.y-a.y)|0});

// _cairo_spline_init: reject curves the C implementation treats as lines.
export function splineTangents([a,b,c,d]:SplineKnots):{initial:Slope;final:Slope}|undefined{
	if(samePoint(a,b)&&samePoint(c,d))return;
	const initial=!samePoint(a,b)?slope(a,b):!samePoint(a,c)?slope(a,c):!samePoint(a,d)?slope(a,d):undefined;
	const final=!samePoint(c,d)?slope(c,d):!samePoint(b,d)?slope(b,d):undefined;
	if(initial&&final)return {initial,final};
}

// _lerp_half: signed fixed-point midpoint, not floating lerp.
function lerpHalf(a:FixedPoint,b:FixedPoint):FixedPoint{
	return {x:(a.x+((b.x-a.x)>>1))|0,y:(a.y+((b.y-a.y)>>1))|0};
}
// _de_casteljau.
function split([a,b,c,d]:SplineKnots):[SplineKnots,SplineKnots]{
	const ab=lerpHalf(a,b),bc=lerpHalf(b,c),cd=lerpHalf(c,d);
	const abbc=lerpHalf(ab,bc),bccd=lerpHalf(bc,cd),end=lerpHalf(abbc,bccd);
	return [[a,ab,abbc,end],[end,bccd,cd,d]];
}

// _cairo_spline_error_squared: maximum squared distance to chord segment.
function errorSquared([a,b,c,d]:SplineKnots):number{
	let bx=cairoFixedToDouble((b.x-a.x)|0),by=cairoFixedToDouble((b.y-a.y)|0);
	let cx=cairoFixedToDouble((c.x-a.x)|0),cy=cairoFixedToDouble((c.y-a.y)|0);
	if(!samePoint(a,d)){
		const dx=cairoFixedToDouble((d.x-a.x)|0),dy=cairoFixedToDouble((d.y-a.y)|0);
		const v=dx*dx+dy*dy;
		let u=bx*dx+by*dy;
		if(u>=v){bx-=dx;by-=dy;}
		else if(u>0){bx-=u/v*dx;by-=u/v*dy;}
		u=cx*dx+cy*dy;
		if(u>=v){cx-=dx;cy-=dy;}
		else if(u>0){cx-=u/v*dx;cy-=u/v*dy;}
	}
	return Math.max(bx*bx+by*by,cx*cx+cy*cy);
}

// _cairo_spline_decompose, _cairo_spline_decompose_into, _cairo_spline_add_point.
// Emit the original C tangents alongside the points for the stroke port.
export function decomposeSpline(knots:SplineKnots,tolerance:number,add:(p:FixedPoint,tangent:Slope)=>void):boolean{
	const tangents=splineTangents(knots);
	if(!tangents)return false;
	let last=knots[0];
	const squared=tolerance*tolerance;
	const visit=(k:SplineKnots)=>{
		if(errorSquared(k)<squared){
			if(!samePoint(last,k[0])){last=k[0];add(last,slope(k[0],k[1]));}
			return;
		}
		const [a,b]=split(k);
		visit(a);visit(b);
	};
	visit(knots);
	add(knots[3],tangents.final);
	return true;
}
