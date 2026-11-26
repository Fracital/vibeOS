// Cairo 1.18.7, src/cairo-rectangular-scan-converter.c,
// cairo-path-fill.c, cairo-bentley-ottmann-rectilinear.c, cairo-boxes.c.
// Copyright 2009 Intel Corporation; 2002 University of Southern California.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
import {cairoFixedIntegerRoundDown} from './cairoFixed';
import type {FixedBox,FixedEdge} from './cairoPolygon';

export interface CoverageBounds{x:number;y:number;width:number;height:number}

// _cairo_path_fixed_fill_rectilinear_to_polygon, followed by
// _cairo_bentley_ottmann_tessellate_rectilinear_polygon_to_boxes.
// Sweep the sorted vertical-edge events, grouping coincident x crossings.
// The emitted bands are non-overlapping just like the C tessellated boxes;
// replace the C priority queue/linked lists with per-band active arrays.
export function tessellateRectilinear(edges:readonly FixedEdge[],bounds:CoverageBounds,fillRule:number,aa:number):FixedBox[]{
	const events=new Map<number,{x:number;dir:number;delta:number}[]>();
	const xmin=bounds.x*256,xmax=(bounds.x+bounds.width)*256;
	const ymin=bounds.y*256,ymax=(bounds.y+bounds.height)*256;
	const add=(y:number,x:number,dir:number,delta:number)=>{
		let list=events.get(y);
		if(!list){list=[];events.set(y,list);}
		list.push({x,dir,delta});
	};
	const round=(v:number)=>aa===1?cairoFixedIntegerRoundDown(v)*256:v;
	for(const e of edges){
		const {p1,p2}=e;
		if(p1.y===p2.y)continue;
		if(p1.x!==p2.x)throw Error('Non-rectilinear edge');
		const x=Math.max(xmin,Math.min(xmax,round(p1.x)));
		const y1=Math.max(ymin,round(e.top??Math.min(p1.y,p2.y)));
		const y2=Math.min(ymax,round(e.bottom??Math.max(p1.y,p2.y)));
		if(y2<=y1)continue;
		const dir=(p2.y>p1.y?1:-1)*(e.dir??1);
		add(y1,x,dir,1);add(y2,x,dir,-1);
	}
	const active=new Map<number,number>(),boxes:FixedBox[]=[];
	let previous=new Map<string,FixedBox>();
	const ys=[...events.keys()].sort((a,b)=>a-b);
	for(let i=0;i+1<ys.length;i++){
		const y=ys[i],next=ys[i+1];
		for(const e of events.get(y)!){
			const n=(active.get(e.x)??0)+e.dir*e.delta;
			if(n)active.set(e.x,n);else active.delete(e.x);
		}
		let winding=0,start=0;
		const current=new Map<string,FixedBox>();
		const inside=(v:number)=>fillRule===1?(v&1)!==0:v!==0;
		for(const x of [...active.keys()].sort((a,b)=>a-b)){
			const before=inside(winding);
			winding+=active.get(x)!;
			const after=inside(winding);
			if(!before&&after)start=x;
			else if(before&&!after&&start<x){
				const key=start+':'+x,prior=previous.get(key);
				if(prior&&prior.p2.y===y){prior.p2.y=next;current.set(key,prior);}
				else{const box={p1:{x:start,y},p2:{x,y:next}};boxes.push(box);current.set(key,box);}
			}
		}
		previous=current;
	}
	return boxes;
}

// generate_box, generate_row, _active_edges_to_spans.
// Native coverage uses the exact 16-bit fixed area, then >> 8 and
// c - (c >> 8). Disjoint boxes' covered areas sum before conversion.
export function rectangularScanConvert(boxes:readonly FixedBox[],bounds:CoverageBounds):Uint8Array{
	const {x,y,width,height}=bounds;
	const area=new Uint32Array(width*height);
	for(const b of boxes){
		const l=Math.max(x*256,b.p1.x),r=Math.min((x+width)*256,b.p2.x);
		const t=Math.max(y*256,b.p1.y),bottom=Math.min((y+height)*256,b.p2.y);
		if(r<=l||bottom<=t)continue;
		for(let py=t>>8;py<Math.ceil(bottom/256);py++){
			const h=Math.min(bottom,(py+1)*256)-Math.max(t,py*256);
			for(let px=l>>8;px<Math.ceil(r/256);px++){
				const w=Math.min(r,(px+1)*256)-Math.max(l,px*256);
				area[(py-y)*width+px-x]+=h*w;
			}
		}
	}
	const out=new Uint8Array(area.length);
	for(let i=0;i<area.length;i++){const c=area[i]>>8;out[i]=c-(c>>8);}
	return out;
}

// _cairo_path_fixed_iter_is_fill_box, _cairo_path_fixed_fill_rectilinear_to_boxes.
// Extract oriented boxes in original command order; undefined selects
// the rectilinear polygon path instead of the rectangular sweep.
export function pathFillBoxes(commands:readonly import('./cairoPathFixed').FixedPathOp[],bounds:CoverageBounds,aa:number):FixedBox[]|undefined{
	const boxes:FixedBox[]=[];
	let i=0;
	const round=(v:number)=>aa===1?cairoFixedIntegerRoundDown(v)*256:v;
	while(i<commands.length){
		const move=commands[i++];
		if(move.type!==0)return;
		const points=[move.point];
		while(i<commands.length){
			const op=commands[i];
			if(op.type===0)break;
			i++;
			if(op.type===3)break;
			if(op.type!==1)return;
			points.push(op.point);
		}
		if(points.length===1||points.length===2)continue;
		if(points.length===5&&points[0].x===points[4].x&&points[0].y===points[4].y)points.pop();
		if(points.length!==4)return;
		const [a,b,c,d]=points;
		let p1,p2;
		if(a.y===b.y&&b.x===c.x&&c.y===d.y&&d.x===a.x){p1=a;p2=c;}
		else if(a.x===b.x&&b.y===c.y&&c.x===d.x&&d.y===a.y){p1=b;p2=d;}
		else return;
		if(p1.y>p2.y)[p1,p2]=[p2,p1];
		const reversed=p1.x>p2.x;
		const x1=Math.max(bounds.x*256,round(Math.min(p1.x,p2.x)));
		const x2=Math.min((bounds.x+bounds.width)*256,round(Math.max(p1.x,p2.x)));
		const y1=Math.max(bounds.y*256,round(p1.y)),y2=Math.min((bounds.y+bounds.height)*256,round(p2.y));
		if(x1<x2&&y1<y2)boxes.push({p1:{x:reversed?x2:x1,y:y1},p2:{x:reversed?x1:x2,y:y2}});
	}
	return boxes;
}
