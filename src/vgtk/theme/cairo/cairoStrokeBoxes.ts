// Cairo 1.18.7, src/cairo-path-stroke-boxes.c and cairo-boxes.c.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
import {cairoFixedFromDouble,cairoFixedIntegerRoundDown} from './cairoFixed';
import {CairoStrokeDash,type DashPattern} from './cairoStrokeDash';
import {tessellateRectangular} from './cairoRectangularTessellator';
import {samePoint} from './cairoSpline';
import type {CairoFixedPath,CairoMatrix} from './cairoPathFixed';
import type {FixedPoint,FixedBox} from './cairoPolygon';
import type {CoverageBounds} from './cairoRectangularScanConverter';
import type {StrokeStyle} from './cairoStrokePolygon';

const HORIZONTAL=1,FORWARDS=2,JOIN=4;
interface Segment{p1:FixedPoint;p2:FixedPoint;flags:number}

// _cairo_path_fixed_stroke_rectilinear_to_boxes, including the
// native miter/scale restrictions and independent dash state.
export function strokeBoxes(path:CairoFixedPath,style:StrokeStyle,m:CairoMatrix,pattern:DashPattern,aa:number,bounds:CoverageBounds):FixedBox[]|undefined{
	if(style.join!==0||style.miterLimit<Math.SQRT2||style.cap===1||m.xy!==0||m.yx!==0)return;
	const commands=path.commands();
	let point={x:0,y:0},first=point;
	for(const op of commands){
		if(op.type===2)return;
		if(op.type===0)point=first=op.point;
		else{
			const next=op.type===1?op.point:first;
			if(point.x!==next.x&&point.y!==next.y)return;
			point=next;
		}
	}
	const hx=cairoFixedFromDouble(Math.abs(m.xx)*style.width/2),hy=cairoFixedFromDouble(Math.abs(m.yy)*style.width/2);
	const dash=new CairoStrokeDash(pattern),boxes:FixedBox[]=[],segments:Segment[]=[];
	const round=(v:number)=>aa===1?cairoFixedIntegerRoundDown(v)*256:v;
	// _cairo_boxes_add: snap first, then limit to surface extents.
	const box=(x1:number,y1:number,x2:number,y2:number)=>{
		x1=Math.max(bounds.x*256,round(x1));x2=Math.min((bounds.x+bounds.width)*256,round(x2));
		y1=Math.max(bounds.y*256,round(y1));y2=Math.min((bounds.y+bounds.height)*256,round(y2));
		if(x1<x2&&y1<y2)boxes.push({p1:{x:x1,y:y1},p2:{x:x2,y:y2}});
	};
	// _cairo_path_fixed_is_stroke_box, four nonoverlapping edge boxes.
	const ops=commands.length===6&&commands[5].type===0?commands.slice(0,-1):commands;
	if(!dash.dashed&&ops.length===5&&ops[0].type===0&&ops[1].type===1&&ops[2].type===1&&ops[3].type===1&&ops[4].type===3){
		const a=ops[0].point,b=ops[1].point,c=ops[2].point,d=ops[3].point;
		if((a.y===b.y&&b.x===c.x&&c.y===d.y&&d.x===a.x)||(a.x===b.x&&b.y===c.y&&c.x===d.x&&d.y===a.y)){
			const x1=Math.min(a.x,c.x),x2=Math.max(a.x,c.x),y1=Math.min(a.y,c.y),y2=Math.max(a.y,c.y);
			if(x2-x1>2*hx&&y2-y1>2*hy){
				box(x1-hx,y1-hy,x2+hx,y1+hy);
				box(x1-hx,y1+hy,x1+hx,y2-hy);
				box(x2-hx,y1+hy,x2+hx,y2-hy);
				box(x1-hx,y2-hy,x2+hx,y2+hy);
				return boxes;
			}
		}
	}
	let open=false;
	const segment=(a:FixedPoint,b:FixedPoint,flags:number)=>segments.push({p1:{...a},p2:{...b},flags});
	// _cairo_rectilinear_stroker_emit_segments and _dashed.
	const emit=()=>{
		const n=segments.length;
		for(let i=0;i<n;i++){
			const {p1:a,p2:b,flags}=segments[i],horizontal=!!(flags&HORIZONTAL);
			if(dash.dashed){
				if(style.cap===0&&(flags&JOIN)&&(i!==n-1||(!open&&dash.startsOn))){
					const j=segments[(i+1)%n],dx=j.p2.x-j.p1.x,dy=j.p2.y-j.p1.y;
					const forwards=!!(flags&FORWARDS),x=b.x,y=b.y;
					if(horizontal)box(x-(forwards?0:hx),y-(dy>0?hy:0),x+(forwards?hx:0),y+(dy>0?0:hy));
					else box(x-(dx>0?hx:0),y-(forwards?0:hy),x+(dx>0?0:hx),y+(forwards?hy:0));
				}
				if(horizontal){
					if(style.cap===2){const s=a.x<=b.x?1:-1;a.x-=s*hx;b.x+=s*hx;}
					a.y+=hy;b.y-=hy;
				}else{
					if(style.cap===2){const s=a.y<=b.y?1:-1;a.y-=s*hy;b.y+=s*hy;}
					a.x+=hx;b.x-=hx;
				}
			}else{
				let start=!!((flags^segments[(i+n-1)%n].flags)&HORIZONTAL);
				let end=!!((flags^segments[(i+1)%n].flags)&HORIZONTAL);
				if(open){if(i===0)start=style.cap!==0;if(i===n-1)end=style.cap!==0;}
				if(horizontal){const s=a.x<b.x?1:-1;if(start)a.x-=s*hx;if(end)b.x+=s*hx;a.y-=hy;b.y+=hy;}
				else{const s=a.y<b.y?1:-1;if(start)a.y-=s*hy;if(end)b.y+=s*hy;a.x-=hx;b.x+=hx;}
			}
			box(Math.min(a.x,b.x),Math.min(a.y,b.y),Math.max(a.x,b.x),Math.max(a.y,b.y));
		}
		segments.length=0;
	};
	// _cairo_rectilinear_stroker_line_to[_dashed].
	const lineTo=(b:FixedPoint)=>{
		const a=point;
		if(samePoint(a,b))return;
		const horizontal=a.y===b.y;
		if(!dash.dashed)segment(a,b,Number(horizontal)|JOIN);
		else{
			const mag=horizontal?b.x-a.x:b.y-a.y,sf=Math.abs(horizontal?m.xx:m.yy);
			let remain=Math.abs(mag)/256,p=a,on=false;
			const flags=Number(horizontal)|(mag>=0?FORWARDS:0),sign=mag<0?1:-1;
			while(remain>0){
				const step=Math.min(sf*dash.remain,remain);remain-=step;
				const d=cairoFixedFromDouble(sign*remain);
				const q=horizontal?{x:b.x+d,y:b.y}:{x:b.x,y:b.y+d};
				if(dash.on){segment(p,q,flags|(remain<=0?JOIN:0));on=true;}else on=false;
				dash.step(step/sf);p=q;
			}
			if(dash.on&&!on)segment(p,p,flags|JOIN);
		}
		point=b;open=true;
	};
	for(const op of commands){
		if(op.type===0){emit();dash.start();point=first=op.point;}
		else if(op.type===1)lineTo(op.point);
		else if(op.type===3&&open){lineTo(first);open=false;emit();}
	}
	emit();return tessellateRectangular(boxes,0);
}
