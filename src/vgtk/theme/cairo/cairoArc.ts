// Cairo 1.18.7, src/cairo-arc.c, cairo.c and cairo-default-context.c.
// Copyright 2002 University of Southern California.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
import type {CairoMatrix} from './cairoPathFixed';
const errors=[0.0185185185185185036127,0.000272567143730179811158,
	2.38647043651461047433e-05,4.2455377443222443279e-06,1.11281001494389081528e-06,
	3.72662000942734705475e-07,1.47783685574284411325e-07,6.63240432022601149057e-08,
	3.2715520137536980553e-08,1.73863223499021216974e-08,9.81410988043554039085e-09];

// _arc_error_normalized and _arc_max_angle_for_tolerance_normalized.
function maxAngle(tolerance:number):number{
	for(let i=0;i<errors.length;i++)if(errors[i]<tolerance)return Math.PI/(i+1);
	let i=errors.length+1,angle:number,error:number;
	do{angle=Math.PI/i++;error=2/27*Math.pow(Math.sin(angle/4),6)/Math.pow(Math.cos(angle/4),2);}
	while(error>tolerance&&i<1000);
	return angle;
}
// _cairo_matrix_transformed_circle_major_axis.
function majorAxis(m:CairoMatrix,radius:number):number{
	const i=m.xx*m.xx+m.yx*m.yx,j=m.xy*m.xy+m.yy*m.yy;
	return radius*Math.sqrt(0.5*(i+j)+Math.hypot(0.5*(i-j),m.xx*m.xy+m.yx*m.yy));
}
interface ArcSink{lineTo(x:number,y:number):void;curveTo(x1:number,y1:number,x2:number,y2:number,x3:number,y3:number):void}

// cairo_arc, cairo_arc_negative, _cairo_default_context_arc,
// _cairo_arc_in_direction and _cairo_arc_segment. CTM excludes surface
// device scale, as cairo_get_matrix does. Sink transforms each point.
export function appendArc(sink:ArcSink,ctm:CairoMatrix,tolerance:number,x:number,y:number,r:number,a:number,b:number,forward=true):void{
	const circle=2*Math.PI;
	if(forward&&b<a){b=(b-a)%circle;if(b<0)b+=circle;b+=a;}
	if(!forward&&b>a){b=(b-a)%circle;if(b>0)b-=circle;b+=a;}
	if(r<=0){sink.lineTo(x,y);sink.lineTo(x,y);return;}
	const line=(angle:number)=>sink.lineTo(x+r*Math.cos(angle),y+r*Math.sin(angle));
	line(a);
	const segment=(a:number,b:number)=>{
		const sa=r*Math.sin(a),ca=r*Math.cos(a),sb=r*Math.sin(b),cb=r*Math.cos(b);
		const h=4/3*Math.tan((b-a)/4);
		sink.curveTo(x+ca-h*sa,y+sa+h*ca,x+cb+h*sb,y+sb-h*cb,x+cb,y+sb);
	};
	const visit=(min:number,max:number)=>{
		if(!Number.isFinite(min)||!Number.isFinite(max))return;
		if(max-min>circle*65536){max=(max-min)%circle;min%=circle;max+=min+circle*65536;}
		if(max-min>Math.PI){
			const mid=min+(max-min)/2;
			if(forward){visit(min,mid);visit(mid,max);}
			else{visit(mid,max);visit(min,mid);}
		}else if(max!==min){
			const count=Math.ceil(Math.abs(max-min)/maxAngle(tolerance/majorAxis(ctm,r)));
			let step=(max-min)/count;
			if(!forward){[min,max]=[max,min];step=-step;}
			line(min);
			for(let i=0;i<count-1;i++,min+=step)segment(min,min+step);
			segment(min,max);
		}else line(min);
	};
	visit(forward?a:b,forward?b:a);
}
