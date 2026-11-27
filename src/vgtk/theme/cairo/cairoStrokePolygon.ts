// Cairo 1.18.7 src/cairo-path-stroke-polygon.c, undashed contour stroker.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1; see adjacent license files.
import {cairoFixedFromDouble} from './cairoFixed';
import {createPen,activeCwVertices,activeCcwVertices,slopeCompare} from './cairoPen';
import {slope,samePoint,splineTangents,decomposeSpline,type SplineKnots,type Slope} from './cairoSpline';
import type {FixedPoint,FixedEdge} from './cairoPolygon';
import type {CairoMatrix,CairoFixedPath} from './cairoPathFixed';

export interface StrokeStyle{width:number;cap:0|1|2;join:0|1|2;miterLimit:number}
interface Face{point:FixedPoint;cw:FixedPoint;ccw:FixedPoint;devVector:Slope;devSlope:FixedPoint;usrVector:FixedPoint}
const add=(a:FixedPoint,b:FixedPoint):FixedPoint=>({x:(a.x+b.x)|0,y:(a.y+b.y)|0});
const neg=(p:FixedPoint):FixedPoint=>({x:-p.x,y:-p.y});
const rev=(s:Slope):Slope=>({dx:-s.dx,dy:-s.dy});
const dot=(a:FixedPoint,b:FixedPoint)=>a.x*b.x+a.y*b.y;
const normalize=(x:number,y:number):FixedPoint=>{
	if(!x)return {x:0,y:Math.sign(y)};
	if(!y)return {x:Math.sign(x),y:0};
	const mag=Math.hypot(x,y);return {x:x/mag,y:y/mag};
};
const distance=(m:CairoMatrix,p:FixedPoint):FixedPoint=>({x:m.xx*p.x+m.xy*p.y,y:m.yx*p.x+m.yy*p.y});

// compute_face: normalize in device then inverse user space, rotate
// with determinant sign, transform back and round the offset once.
function faceAt(point:FixedPoint,v:Slope,m:CairoMatrix,half:number):Face{
	const devSlope=normalize(v.dx/256,v.dy/256),det=m.xx*m.yy-m.xy*m.yx;
	let u=devSlope,offset:FixedPoint;
	if(m.xx!==1||m.yy!==1||m.xy!==0||m.yx!==0){
		u=normalize(m.yy/det*u.x-m.xy/det*u.y,-m.yx/det*u.x+m.xx/det*u.y);
		const sign=det>=0?1:-1;
		offset=distance(m,{x:-u.y*half*sign,y:u.x*half*sign});
	}else offset={x:-u.y*half,y:u.x*half};
	offset={x:cairoFixedFromDouble(offset.x),y:cairoFixedFromDouble(offset.y)};
	return {point,devVector:v,devSlope,usrVector:u,ccw:add(point,offset),cw:add(point,neg(offset))};
}
function reverseFace(f:Face):Face{return {...f,cw:f.ccw,ccw:f.cw,usrVector:neg(f.usrVector),devVector:rev(f.devVector)};}

// _cairo_path_fixed_stroke_to_polygon (non-dashed).
export function strokePolygon(path:CairoFixedPath,style:StrokeStyle,m:CairoMatrix,tolerance=0.1):FixedEdge[]{
	const commands=path.commands(),edges:FixedEdge[]=[],cw:FixedPoint[]=[],ccw:FixedPoint[]=[];
	const half=style.width/2;
	if(half<=0)return edges;
	const pen=commands.some(op=>op.type===2)||style.join===1||style.cap===1?createPen(half,tolerance,m):[];
	if(pen.length===1)return edges;
	const scaled=Math.hypot(half*m.xx,half*m.yx);
	const cusp=scaled<=tolerance?-1:2*(1-tolerance/scaled)**2-1;
	let first:Face|undefined,current:Face|undefined,point={x:0,y:0},firstPoint=point,initial=false;
	// within_tolerance in this upstream build always returns FALSE.
	const emit=(c:FixedPoint[],dir:number)=>{
		for(let i=1;i<c.length;i++)if(c[i-1].y!==c[i].y)edges.push({p1:c[i-1],p2:c[i],dir});
		c.length=0;
	};
	// add_fan: native pen bounds are half-open, clockwise increments.
	const fan=(a:Slope,b:Slope,p:FixedPoint,clockwise:boolean,c:FixedPoint[])=>{
		if(!pen.length)throw Error('Missing Cairo stroke pen');
		let [i,end]=clockwise?activeCwVertices(pen,a,b):activeCcwVertices(pen,a,b);
		while(i!==end){c.push(add(p,pen[i].point));i=(i+pen.length+(clockwise?1:-1))%pen.length;}
	};
	// inner_join and inner_close.
	const inner=(a:Face,b:Face,clockwise:boolean,close:boolean)=>{
		const c=clockwise?ccw:cw;c.push(a.point,clockwise?b.ccw:b.cw);
		if(close)c[0]=c[c.length-1];
	};
	// outer_join/outer_close: replace the endpoint with the miter
	// intersection, only if the intersection lies between both faces.
	const outer=(a:Face,b:Face,clockwise:boolean,close:boolean,join=style.join)=>{
		if(samePoint(a.cw,b.cw)&&samePoint(a.ccw,b.ccw))return;
		const p=clockwise?a.cw:a.ccw,q=clockwise?b.cw:b.ccw,c=clockwise?cw:ccw;
		const d=dot(a.devSlope,b.devSlope);
		if(join===1){
			if(d<cusp)fan(a.devVector,b.devVector,a.point,clockwise,c);
		}else if(join===0&&2<=style.miterLimit*style.miterLimit*(1+d)){
			const x1=p.x/256,y1=p.y/256,x2=q.x/256,y2=q.y/256;
			const {x:dx1,y:dy1}=a.devSlope,{x:dx2,y:dy2}=b.devSlope;
			const my=((x2-x1)*dy1*dy2-y2*dx2*dy1+y1*dx1*dy2)/(dx1*dy2-dx2*dy1);
			const mx=Math.abs(dy1)>=Math.abs(dy2)?(my-y1)*dx1/dy1+x1:(my-y2)*dx2/dy2+x2;
			const ix=a.point.x/256,iy=a.point.y/256;
			const sign=(x:number,y:number)=>{const v=x*(my-iy)-(mx-ix)*y;return v>0?1:v<0?-1:0;};
			if(sign(x1-ix,y1-iy)!==sign(x2-ix,y2-iy)){
				const v={x:cairoFixedFromDouble(mx),y:cairoFixedFromDouble(my)};
				c[c.length-1]=v;if(close)c[0]=v;return;
			}
		}
		c.push(q);
	};
	// add_cap and add_leading_cap.
	const cap=(f:Face,c:FixedPoint[])=>{
		if(style.cap===1)fan(f.devVector,rev(f.devVector),f.point,false,c);
		else if(style.cap===2){
			const d=distance(m,{x:f.usrVector.x*half,y:f.usrVector.y*half});
			const v={x:cairoFixedFromDouble(d.x),y:cairoFixedFromDouble(d.y)};
			c.push(add(f.ccw,v),add(f.cw,v));
		}
		c.push(f.cw);
	};
	const caps=()=>{
		if(initial&&!first&&!current&&style.cap===1){
			const f=faceAt(firstPoint,{dx:256,dy:0},m,half);
			cap(reverseFace(f),ccw);cap(f,ccw);ccw.push(ccw[0]);emit(ccw,-1);
		}else{
			if(current)cap(current,ccw);emit(ccw,-1);
			if(first){ccw.push(first.cw);cap(reverseFace(first),ccw);emit(ccw,-1);}
			emit(cw,1);
		}
	};
	const begin=(f:Face)=>{if(!first)first=f;cw.push(f.cw);ccw.push(f.ccw);};
	// line_to.
	const lineTo=(p:FixedPoint)=>{
		initial=true;if(samePoint(point,p))return;
		const v=slope(point,p),f=faceAt(point,v,m,half);
		if(current){const order=slopeCompare(current.devVector,v);if(order){outer(current,f,order<0,false);inner(current,f,order<0,false);}}
		else begin(f);
		const delta={x:v.dx,y:v.dy};
		current={...f,point:p,cw:add(f.cw,delta),ccw:add(f.ccw,delta)};
		point=p;cw.push(current.cw);ccw.push(current.ccw);
	};
	// spline_to: retain the tangent, not a polyline segment normal.
	const splineTo=(p:FixedPoint,v:Slope)=>{
		const prev=current!;
		let f:Face;
		if(!(v.dx|v.dy)){
			f=reverseFace(prev);
			const clockwise=slopeCompare(prev.devVector,f.devVector)<0;
			fan(prev.devVector,f.devVector,prev.point,clockwise,clockwise?cw:ccw);
		}else{
			f=faceAt(p,v,m,half);
			if(dot(f.devSlope,prev.devSlope)<cusp){
				const clockwise=slopeCompare(prev.devVector,f.devVector)<0,delta={x:f.point.x-prev.point.x,y:f.point.y-prev.point.y};
				cw.push(add(prev.cw,delta));ccw.push(add(prev.ccw,delta));
				fan(prev.devVector,f.devVector,prev.point,clockwise,clockwise?cw:ccw);
			}
			cw.push(f.cw);ccw.push(f.ccw);
		}
		current=f;point=f.point;
	};
	// curve_to and close_path.
	for(const op of commands){
		if(op.type===0){caps();first=current=undefined;initial=false;point=firstPoint=op.point;}
		else if(op.type===1)lineTo(op.point);
		else if(op.type===2){
			const knots:SplineKnots=[point,...op.points],t=splineTangents(knots);
			if(!t){lineTo(op.points[2]);continue;}
			const f=faceAt(point,t.initial,m,half);
			if(current){const clockwise=slopeCompare(current.devVector,f.devVector)<0;outer(current,f,clockwise,false);inner(current,f,clockwise,false);}
			else begin(f);
			current=f;decomposeSpline(knots,tolerance,splineTo);
		}else{
			lineTo(firstPoint);
			if(first&&current){const clockwise=slopeCompare(current.devVector,first.devVector)<0;outer(current,first,clockwise,true);inner(current,first,clockwise,true);emit(cw,1);emit(ccw,-1);}
			else caps();
			first=current=undefined;initial=false;
		}
	}
	caps();return edges;
}
