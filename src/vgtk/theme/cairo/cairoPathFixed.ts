// Cairo 1.18.7, src/cairo-path-fixed.c, cairo-slope-private.h,
// cairo-default-context.c and cairo-matrix.c.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
import {cairoFixedFromDouble} from './cairoFixed';
import {decomposeSpline,samePoint,slope} from './cairoSpline';
import type {FixedEdge,FixedPoint} from './cairoPolygon';

export type FixedPathOp=
	|{type:0|1;point:FixedPoint}
	|{type:2;points:readonly [FixedPoint,FixedPoint,FixedPoint]}
	|{type:3};
const zero={x:0,y:0};

export class CairoFixedPath{
	private readonly ops:FixedPathOp[]=[];
	private current=zero;
	private lastMove=zero;
	private hasCurrent=false;
	private needsMove=true;
	// _cairo_path_fixed_new_sub_path, _cairo_path_fixed_move_to.
	newSubPath():void{this.needsMove=true;this.hasCurrent=false;}
	moveTo(point:FixedPoint):void{
		this.newSubPath();this.hasCurrent=true;this.current=point;this.lastMove=point;
	}
	// _cairo_path_fixed_move_to_apply.
	private applyMove():void{
		if(!this.needsMove)return;
		this.needsMove=false;this.lastMove=this.current;
		this.ops.push({type:0,point:this.current});
	}
	// _cairo_path_fixed_penultimate_point.
	private penultimate():FixedPoint{
		const prev=this.ops[this.ops.length-2];
		if(prev.type===2)return prev.points[2];
		if(prev.type===0||prev.type===1)return prev.point;
		throw Error('Invalid preceding path op');
	}
	// _cairo_path_fixed_line_to; signed 64-bit slope comparisons.
	lineTo(point:FixedPoint):void{
		if(!this.hasCurrent){this.moveTo(point);return;}
		this.applyMove();
		const last=this.ops[this.ops.length-1];
		if(last.type!==0&&samePoint(point,this.current))return;
		if(last.type===1){
			const p=this.penultimate();
			const a=slope(p,this.current),b=slope(this.current,point);
			if(samePoint(p,this.current)||
				(BigInt(a.dy)*BigInt(b.dx)===BigInt(b.dy)*BigInt(a.dx)&&
				BigInt(a.dx)*BigInt(b.dx)+BigInt(a.dy)*BigInt(b.dy)>=0n))this.ops.pop();
		}
		this.current=point;this.ops.push({type:1,point});
	}
	// _cairo_path_fixed_curve_to.
	curveTo(a:FixedPoint,b:FixedPoint,c:FixedPoint):void{
		if(samePoint(this.current,c)&&samePoint(a,c)&&samePoint(b,c)){this.lineTo(c);return;}
		if(!this.hasCurrent)this.moveTo(a);
		this.applyMove();
		if(this.ops[this.ops.length-1].type===1&&samePoint(this.penultimate(),this.current))this.ops.pop();
		this.current=c;this.ops.push({type:2,points:[a,b,c]});
	}
	// _cairo_path_fixed_close_path.
	closePath():void{
		if(!this.hasCurrent)return;
		this.lineTo(this.lastMove);
		if(this.ops[this.ops.length-1]?.type===1)this.ops.pop();
		this.needsMove=true;this.ops.push({type:3});
	}
	// _cairo_path_fixed_init.
	clear():void{
		this.ops.length=0;this.current=zero;this.lastMove=zero;
		this.hasCurrent=false;this.needsMove=true;
	}
	// _cairo_path_fixed_interpret, including a deferred final move.
	commands():FixedPathOp[]{
		const out=this.ops.slice();
		if(this.needsMove&&this.hasCurrent)out.push({type:0,point:this.current});
		return out;
	}
	// _cairo_path_fixed_interpret_flat and _cpf_curve_to.
	flatten(tolerance=0.1):FixedPathOp[]{
		const out:FixedPathOp[]=[];
		let current=zero;
		for(const op of this.commands()){
			if(op.type===0||op.type===1){out.push(op);current=op.point;}
			else if(op.type===2){
				const line=(point:FixedPoint)=>{out.push({type:1,point});current=point;};
				if(!decomposeSpline([current,...op.points],Math.max(tolerance,1/256),line))line(op.points[2]);
			}else out.push(op);
		}
		return out;
	}
	// cairo-path-fill.c _cairo_filler_{move_to,line_to,close,curve_to}.
	// Fill closes open subpaths independently of the stored stroke path.
	fillEdges(tolerance=0.1):FixedEdge[]{
		const edges:FixedEdge[]=[];
		let start=zero,current=zero;
		const line=(p:FixedPoint)=>{if(current.y!==p.y)edges.push({p1:current,p2:p});current=p;};
		for(const op of this.flatten(tolerance)){
			if(op.type===0){line(start);start=current=op.point;}
			else if(op.type===1)line(op.point);
			else if(op.type===3)line(start);
		}
		line(start);return edges;
	}
}

export interface CairoMatrix{xx:number;yx:number;xy:number;yy:number;x0:number;y0:number}
export const identityMatrix=():CairoMatrix=>({xx:1,yx:0,xy:0,yy:1,x0:0,y0:0});
// cairo_matrix_transform_point, _do_cairo_gstate_user_to_backend.
export function matrixPoint(m:CairoMatrix,x:number,y:number):FixedPoint{
	return {x:m.xx*x+m.xy*y+m.x0,y:m.yx*x+m.yy*y+m.y0};
}
// cairo_matrix_multiply: applying a, then b.
export function multiplyMatrix(a:CairoMatrix,b:CairoMatrix):CairoMatrix{
	return {xx:a.xx*b.xx+a.yx*b.xy,yx:a.xx*b.yx+a.yx*b.yy,
		xy:a.xy*b.xx+a.yy*b.xy,yy:a.xy*b.yx+a.yy*b.yy,
		x0:a.x0*b.xx+a.y0*b.xy+b.x0,y0:a.x0*b.yx+a.y0*b.yy+b.y0};
}
// _cairo_default_context_move_to/line_to/curve_to; fixed clamp uses line width.
export function backendPoint(ctm:CairoMatrix,device:CairoMatrix,x:number,y:number,lineWidth=2):FixedPoint{
	const p=matrixPoint(ctm,x,y),q=matrixPoint(device,p.x,p.y);
	const clamp=(v:number)=>cairoFixedFromDouble(Math.max(-8388608+lineWidth,Math.min(8388607+255/256-lineWidth,v)));
	return {x:clamp(q.x),y:clamp(q.y)};
}
