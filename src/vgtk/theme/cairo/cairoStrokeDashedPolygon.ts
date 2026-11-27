// Cairo 1.18.7, src/cairo-path-stroke.c, external-edge dashed stroker.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
// Unlike the undashed contour stroker, this path retains a face across
// dash transitions and emits oriented edges for each subsegment.
import {cairoFixedFromDouble} from './cairoFixed';
import {createPen,activeCwVertices,activeCcwVertices,slopeCompare} from './cairoPen';
import {slope,samePoint,splineTangents,decomposeSpline,type SplineKnots,type Slope} from './cairoSpline';
import {CairoStrokeDash,type DashPattern} from './cairoStrokeDash';
import type {FixedPoint,FixedEdge} from './cairoPolygon';
import type {CairoFixedPath,CairoMatrix} from './cairoPathFixed';
import type {StrokeStyle} from './cairoStrokePolygon';

interface Face{point:FixedPoint;cw:FixedPoint;ccw:FixedPoint;devVector:Slope;usrVector:FixedPoint}
const add=(a:FixedPoint,b:FixedPoint):FixedPoint=>({x:(a.x+b.x)|0,y:(a.y+b.y)|0});
const neg=(p:FixedPoint):FixedPoint=>({x:-p.x,y:-p.y});
const dist=(m:CairoMatrix,p:FixedPoint):FixedPoint=>({x:m.xx*p.x+m.xy*p.y,y:m.yx*p.x+m.yy*p.y});
const fixed=(p:FixedPoint):FixedPoint=>({x:cairoFixedFromDouble(p.x),y:cairoFixedFromDouble(p.y)});
const reverse=(f:Face):Face=>({...f,cw:f.ccw,ccw:f.cw,devVector:{dx:-f.devVector.dx,dy:-f.devVector.dy},usrVector:neg(f.usrVector)});

// _cairo_path_fixed_stroke_dashed_to_polygon.
export function strokeDashedPolygon(path:CairoFixedPath,style:StrokeStyle,m:CairoMatrix,pattern:DashPattern,tol=0.1):FixedEdge[]{
	const edges:FixedEdge[]=[],half=style.width/2,det=m.xx*m.yy-m.xy*m.yx;
	if(half<=0)return edges;
	const pen=createPen(half,tol,m),dash=new CairoStrokeDash(pattern);
	if(!dash.dashed)throw Error('Expected nonempty Cairo dash pattern');
	let first:Face|undefined,current:Face|undefined,point={x:0,y:0},firstPoint=point,initial=false;
	let joinStyle=style.join;
	// _compute_normalized_device_slope: inverse device vector, then normalize.
	const userSlope=(v:Slope)=>{
		const x=m.yy/det*(v.dx/256)-m.xy/det*(v.dy/256),y=-m.yx/det*(v.dx/256)+m.xx/det*(v.dy/256);
		const mag=!x?Math.abs(y):!y?Math.abs(x):Math.hypot(x,y);
		return {u:mag?{x:x/mag,y:y/mag}:{x:0,y:0},mag};
	};
	// _compute_face.
	const face=(p:FixedPoint,v:Slope,u:FixedPoint):Face=>{
		const offset=fixed(dist(m,det>=0?{x:-u.y*half,y:u.x*half}:{x:u.y*half,y:-u.x*half}));
		return {point:p,devVector:v,usrVector:u,cw:add(p,neg(offset)),ccw:add(p,offset)};
	};
	const edge=(a:FixedPoint,b:FixedPoint)=>{if(a.y!==b.y)edges.push({p1:a,p2:b});};
	// _tessellate_fan, external-edge branches only.
	const fan=(input:Slope,output:Slope,mid:FixedPoint,a:FixedPoint,b:FixedPoint,clockwise:boolean)=>{
		let [i,end]=clockwise?activeCcwVertices(pen,input,output):activeCwVertices(pen,input,output);
		let last=a;
		while(i!==end){
			const p=add(mid,pen[i].point);
			if(clockwise)edge(last,p);else edge(p,last);
			last=p;i=(i+pen.length+(clockwise?-1:1))%pen.length;
		}
		if(clockwise)edge(last,b);else edge(b,last);
	};
	// _cairo_stroker_join: outside orientation uses fixed face normals
	// and the miter limit uses user-space vectors in this older stroker.
	const join=(a:Face,b:Face)=>{
		if(samePoint(a.cw,b.cw)&&samePoint(a.ccw,b.ccw))return;
		const clockwise=slopeCompare(slope(b.point,b.cw),slope(a.point,a.cw))<0;
		let p:FixedPoint,q:FixedPoint;
		if(clockwise){edge(b.cw,a.point);edge(a.point,a.cw);p=a.ccw;q=b.ccw;}
		else{edge(a.ccw,a.point);edge(a.point,b.ccw);p=a.cw;q=b.cw;}
		if(joinStyle===1){fan(a.devVector,b.devVector,a.point,p,q,clockwise);return;}
		if(joinStyle===0){
			const d=-a.usrVector.x*b.usrVector.x-a.usrVector.y*b.usrVector.y;
			if(2<=style.miterLimit*style.miterLimit*(1-d)){
				const x1=p.x/256,y1=p.y/256,x2=q.x/256,y2=q.y/256;
				const {x:dx1,y:dy1}=dist(m,a.usrVector),{x:dx2,y:dy2}=dist(m,b.usrVector);
				const my=((x2-x1)*dy1*dy2-y2*dx2*dy1+y1*dx1*dy2)/(dx1*dy2-dx2*dy1);
				const mx=Math.abs(dy1)>=Math.abs(dy2)?(my-y1)*dx1/dy1+x1:(my-y2)*dx2/dy2+x2;
				const ix=a.point.x/256,iy=a.point.y/256;
				const sign=(x:number,y:number)=>{const v=x*(my-iy)-(mx-ix)*y;return v>0?1:v<0?-1:0;};
				if(sign(x1-ix,y1-iy)!==sign(x2-ix,y2-iy)){
					const pt=fixed({x:mx,y:my});
					if(clockwise){edge(p,pt);edge(pt,q);}else{edge(q,pt);edge(pt,p);}
					return;
				}
			}
		}
		if(clockwise)edge(p,q);else edge(q,p);
	};
	// _cairo_stroker_add_cap and leading/trailing cap.
	const cap=(f:Face)=>{
		if(style.cap===1)fan(f.devVector,{dx:-f.devVector.dx,dy:-f.devVector.dy},f.point,f.cw,f.ccw,false);
		else if(style.cap===2){
			const v=fixed(dist(m,{x:f.usrVector.x*half,y:f.usrVector.y*half})),a=add(f.ccw,v),b=add(f.cw,v);
			edge(f.ccw,a);edge(a,b);edge(b,f.cw);
		}else edge(f.ccw,f.cw);
	};
	const leading=(f:Face)=>cap(reverse(f));
	const caps=()=>{
		if(initial&&!first&&!current&&style.cap===1){
			const v={dx:256,dy:0},f=face(firstPoint,v,userSlope(v).u);leading(f);cap(f);
		}
		if(first)leading(first);
		if(current)cap(current);
	};
	// _cairo_stroker_add_sub_edge.
	const subEdge=(p:FixedPoint,q:FixedPoint,v:Slope,u:FixedPoint):[Face,Face]=>{
		const start=face(p,v,u),delta={x:q.x-p.x,y:q.y-p.y};
		const end={...start,point:q,cw:add(start.cw,delta),ccw:add(start.ccw,delta)};
		edge(end.cw,start.cw);edge(start.ccw,end.ccw);
		return [start,end];
	};
	// _cairo_stroker_line_to_dashed. The fixed endpoints are computed
	// from the original segment origin, never from rounded dash deltas.
	const lineTo=(q:FixedPoint)=>{
		initial=dash.startsOn;
		if(samePoint(point,q))return;
		const v=slope(point,q),{u,mag}=userSlope(v);
		if(!mag)return;
		let remain=mag,p=point;
		while(remain){
			const step=Math.min(dash.remain,remain);
			remain-=step;
			const b=add(point,fixed(dist(m,{x:u.x*(mag-remain),y:u.y*(mag-remain)})));
			if(dash.on){
				const [start,end]=subEdge(p,b,v,u);
				if(current){join(current,start);current=undefined;}
				else if(!first&&dash.startsOn)first=start;
				else leading(start);
				if(remain)cap(end);else current=end;
			}else if(current){cap(current);current=undefined;}
			dash.step(step);p=b;
		}
		if(dash.on&&!current){current=face(q,v,u);leading(current);}
		point=q;
	};
	// _cairo_stroker_curve_to: temporarily round joins while decomposing
	// the curve, with explicit initial and final tangent faces.
	const curveTo=(b:FixedPoint,c:FixedPoint,d:FixedPoint)=>{
		const knots:SplineKnots=[point,b,c,d],t=splineTangents(knots);
		if(!t){lineTo(d);return;}
		if(pen.length<=1)return;
		if(dash.on){
			const f=face(point,t.initial,userSlope(t.initial).u);
			if(current)join(current,f);else if(!first)first=f;
			current=f;
		}
		const save=joinStyle;joinStyle=1;
		decomposeSpline(knots,tol,lineTo);
		if(dash.on){
			const f=face(point,t.final,userSlope(t.final).u);
			if(current)join(current,f);
			current=f;
		}
		joinStyle=save;
	};
	for(const op of path.commands()){
		if(op.type===0){dash.start();caps();first=current=undefined;point=firstPoint=op.point;initial=false;}
		else if(op.type===1)lineTo(op.point);
		else if(op.type===2)curveTo(...op.points);
		else{lineTo(firstPoint);if(first&&current)join(current,first);else caps();initial=false;first=current=undefined;}
	}
	caps();return edges;
}
