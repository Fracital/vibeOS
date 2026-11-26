// Cairo 1.18.7 cairo-polygon-intersect.c.
// Copyright 2006, 2007 Red Hat, Inc.; 2008 Chris Wilson.
// LGPL-2.1-only OR MPL-1.1. See adjacent license files.
// Bentley-Ottmann intersection sweep. Retain native edge endpoints,
// rounded intersection ordinates and deferred trapezoid continuation.
import {clipPolygonEdges,type FixedEdge,type FixedPoint} from './cairoPolygon';
import type {Trapezoid} from './pixmanTrapezoid';

interface Edge{
	p1:FixedPoint;p2:FixedPoint;dir:number;top:number;bottom:number;group:0|1;
	other?:Edge;deferredTop:number;
}
interface Event{
	type:-1|0|1;x:number;y:number;approx:number;id:number;e1:Edge;e2?:Edge;
}
const sign=(n:bigint)=>n<0n?-1:n>0n?1:0;
const cross=(a:number,b:number,c:number,d:number)=>BigInt(a)*BigInt(d)-BigInt(b)*BigInt(c);
const dx=(e:Edge)=>e.p2.x-e.p1.x;
const dy=(e:Edge)=>e.p2.y-e.p1.y;
const slopeCompare=(a:Edge,b:Edge)=>sign(cross(dx(a),dy(a),dx(b),dy(b)));
const lineEqual=(a:Edge,b:Edge)=>a.p1.x===b.p1.x&&a.p1.y===b.p1.y&&a.p2.x===b.p2.x&&a.p2.y===b.p2.y;
const xAt=(e:Edge,y:number)=>BigInt(e.p1.x)+BigInt(y-e.p1.y)*BigInt(dx(e))/BigInt(dy(e));
const xCompare=(a:Edge,b:Edge,y:number)=>sign(
	BigInt(a.p1.x-b.p1.x)*BigInt(dy(a))*BigInt(dy(b))+
	BigInt(y-a.p1.y)*BigInt(dx(a))*BigInt(dy(b))-
	BigInt(y-b.p1.y)*BigInt(dx(b))*BigInt(dy(a)));
const collinear=(a:Edge,b:Edge)=>lineEqual(a,b)||!slopeCompare(a,b)&&!xCompare(a,b,Math.max(a.p1.y,b.p1.y));

// round_to_nearest: retain the exact/excess/default event ordering
// used when a crossing is rounded onto an endpoint.
function round(n:bigint,d:bigint):[number,number]{
	let q=n/d,r=2n*(n%d);
	if(r< -d){q--;r=-r;}else if(r>=d){q++;r=-r;}
	return [Number(q),sign(r)];
}
// intersect_lines and _cairo_bo_edge_contains_intersect_point.
function crossing(a:Edge,b:Edge,traps=false):{x:number;y:number;approx:number}|undefined{
	if(lineEqual(a,b)||slopeCompare(a,b)<=0)return;
	const x1=-dx(a),y1=-dy(a),x2=-dx(b),y2=-dy(b);
	const den=cross(x1,y1,x2,y2);
	if(den<=0n)return;
	if(den<=cross(x2,y2,b.p1.x-a.p1.x,b.p1.y-a.p1.y))return;
	if(den<=cross(y1,x1,a.p1.y-b.p1.y,a.p1.x-b.p1.x))return;
	const da=cross(a.p1.x,a.p1.y,a.p2.x,a.p2.y),db=cross(b.p1.x,b.p1.y,b.p2.x,b.p2.y);
	if(traps){
		// cairo-bentley-ottmann.c uses its older EXACT/INEXACT
		// representation (including the sign-of-quotient rounding).
		const ordinate=(n:bigint):[number,number]=>{
			let q=n/den,r=n%den;if(r<0n)r=-r;
			if(r*2n>=den){q+=q<0n?-1n:1n;r=0n;}
			return [Number(q),r===0n?0:1];
		};
		const [x,ex]=ordinate(da*BigInt(x2)-db*BigInt(x1));
		const [y,ey]=ordinate(da*BigInt(y2)-db*BigInt(y1));
		const contains=(e:Edge)=>{
			const t=y-e.top||ey,b=y-e.bottom||ey;
			if(t<0||b>0)return false;
			if(t>0&&b<0)return true;
			return t===0?(x-Number(xAt(e,e.top))||ex)>0:(x-Number(xAt(e,e.bottom))||ex)<0;
		};
		return contains(a)&&contains(b)?{x,y,approx:0}:undefined;
	}
	const [x]=round(da*BigInt(x2)-db*BigInt(x1),den);
	const [y,approx]=round(da*BigInt(y2)-db*BigInt(y1),den);
	if(y>a.bottom||y===a.bottom&&approx>=0||y>b.bottom||y===b.bottom&&approx>=0)return;
	return {x,y,approx};
}
function cmp(a:Event,b:Event):number{return a.y-b.y||a.approx-b.approx||a.x-b.x||a.type-b.type||a.id-b.id;}

// _cairo_polygon_intersect first reduces even-odd inputs via
// cairo-polygon-reduce.c, then intersects winding edges.
// An array-backed active list replaces native doubly-linked nodes.
export function intersectPolygons(a:readonly FixedEdge[],b:readonly FixedEdge[],ruleA:0|1=0,ruleB:0|1=0):FixedEdge[]{
	if(ruleA)a=sweep(a,[],true);
	if(ruleB)b=sweep(b,[],true);
	return sweep(a,b,false);
}

// cairo-bentley-ottmann.c uses a winding sweep with deferred stopped
// edges, distinct from polygon intersection and even-odd reduction.
export function tessellateTrapezoids(edges:readonly FixedEdge[],rule:0|1):Trapezoid[]{
	const pairs=sweep(edges,[],true,rule);
	const out:Trapezoid[]=[];
	for(let i=0;i<pairs.length;i+=2){
		const left=pairs[i],right=pairs[i+1];
		out.push({left,right,top:left.top!,bottom:left.bottom!});
	}
	return out;
}
function sweep(a:readonly FixedEdge[],b:readonly FixedEdge[],reduce:boolean,trapRule?:0|1):FixedEdge[]{
	const events:Event[]=[],active:Edge[]=[],out:FixedEdge[]=[],stopped:Edge[]=[];
	let serial=0,y=-2147483648,cursor:Edge|undefined;
	for(const group of [0,1] as const){
		for(const e of clipPolygonEdges(group===0?a:b,[])){
			const edge:Edge={p1:e.p1,p2:e.p2,top:e.top!,bottom:e.bottom!,dir:e.dir!,group,deferredTop:0};
			events.push({type:1,x:Number(xAt(edge,edge.top)),y:edge.top,approx:0,id:serial++,e1:edge});
		}
	}
	const end=(left:Edge,bot:number)=>{
		const right=left.other!;
		if(left.deferredTop<bot){
			out.push({p1:left.p1,p2:left.p2,top:left.deferredTop,bottom:bot,dir:1},
				{p1:right.p1,p2:right.p2,top:left.deferredTop,bottom:bot,dir:-1});
		}
		left.other=undefined;
	};
	const start=(left:Edge,right:Edge,top:number)=>{
		if(left.other===right)return;
		if(left.other){
			if(collinear(left.other,right)){
				const old=left.other;
				if(!reduce){
					if(old.p1.y<right.p1.y)right.p1=old.p1;
					if(old.p2.y>right.p2.y)right.p2=old.p2;
				}
				left.other=right;return;
			}
			end(left,top);
		}
		if(!collinear(left,right)){left.deferredTop=top;left.other=right;}
	};
	const isInside=(w:number[])=>!!w[0]&&!!w[1];
	const emit=()=>{
		if(trapRule!==undefined){
			// _active_edges_to_traps: maintain a deferred pair across
			// collinear transitions on either boundary.
			let winding=0,left=active[0];
			for(let i=0;i<active.length;i++){
				const e=active[i];
				if(e!==left&&e.other){
					if(!left.other&&collinear(left,e)){
						left.other=e.other;left.deferredTop=e.deferredTop;e.other=undefined;
					}else end(e,y);
				}
				winding+=e.dir;
				if(!(trapRule?winding&1:winding)&&(i===active.length-1||!collinear(e,active[i+1]))){
					start(left,e,y);left=active[i+1];
				}
			}
			return;
		}
		if(reduce){
			// cairo-polygon-reduce.c _active_edges_to_polygon.
			for(let i=0;i<active.length;){
				const left=active[i];let winding=left.dir;
				if(!left.other){
					let k=i+1;
					while(k<active.length&&!active[k].other)k++;
					if(k<active.length&&collinear(left,active[k])){
						left.other=active[k].other;left.deferredTop=active[k].deferredTop;active[k].other=undefined;
					}
				}
				let j=i+1;
				for(;j<active.length;j++){
					const right=active[j];if(right.other)end(right,y);
					winding+=right.dir;
					if(!(winding&1)&&(j===active.length-1||!collinear(right,active[j+1])))break;
				}
				if(j<active.length)start(left,active[j],y);
				else if(left.other)end(left,y);
				i=j+1;
			}
			return;
		}
		const w=[0,0];
		let i=0;
		while(i<active.length){
			let left:Edge|undefined;
			for(;i<active.length;i++){
				const e=active[i];w[e.group]+=e.dir;
				if(isInside(w)){left=e;i++;break;}
				if(e.other)end(e,y);
			}
			if(!left)break;
			for(;i<active.length;i++){
				const right=active[i];
				if(right.other)end(right,y);
				w[right.group]+=right.dir;
				if(!isInside(w)&&(i===active.length-1||!collinear(right,active[i+1]))){
					start(left,right,y);i++;break;
				}
			}
		}
	};
	const enqueue=(left:Edge|undefined,right:Edge|undefined)=>{
		if(!left||!right)return;
		const p=crossing(left,right,trapRule!==undefined);
		if(p)events.push({...p,type:0,id:serial++,e1:left,e2:right});
	};
	// sweep_line_insert uses a cursor and exact x/slope comparison.
	const edgeCmp=(a:Edge,b:Edge)=>xCompare(a,b,y)||slopeCompare(a,b)||b.bottom-a.bottom;
	while(events.length){
		events.sort(cmp);
		const ev=events.shift()!;
		if(ev.y!==y){
			for(const e of stopped)if(e.other)end(e,e.bottom);stopped.length=0;
			emit();y=ev.y;
		}
		const e=ev.e1;
		if(ev.type===1){
			let i=cursor?active.indexOf(cursor):-1;
			if(i<0)i=0;
			else{
				const c=edgeCmp(active[i],e);
				if(c<0){i++;while(i<active.length&&edgeCmp(active[i],e)<0)i++;}
				else if(c>0){while(i>0&&edgeCmp(active[i-1],e)>0)i--;}
				else i++;
			}
			active.splice(i,0,e);cursor=e;
			if(trapRule!==undefined){
				const j=stopped.findIndex(old=>e.top<=old.bottom&&collinear(e,old));
				if(j>=0){const old=stopped.splice(j,1)[0];e.other=old.other;e.deferredTop=old.deferredTop;}
			}
			events.push({type:-1,x:Number(xAt(e,e.bottom)),y:e.bottom,approx:0,id:serial++,e1:e});
			enqueue(active[i-1],e);enqueue(e,active[i+1]);
		}else if(ev.type===-1){
			const i=active.indexOf(e);
			if(i<0)continue;
			if(e.other){if(trapRule!==undefined)stopped.unshift(e);else end(e,y);}
			if(cursor===e)cursor=active[i-1]??active[i+1];
			active.splice(i,1);enqueue(active[i-1],active[i]);
		}else{
			const i=active.indexOf(e),r=ev.e2!;
			if(i<0||active[i+1]!==r)continue;
			if(!reduce){if(e.other)end(e,y);if(r.other)end(r,y);}
			active[i]=r;active[i+1]=e;
			enqueue(active[i-1],r);enqueue(e,active[i+2]);
		}
	}
	for(const e of stopped)if(e.other)end(e,e.bottom);
	return out;
}
