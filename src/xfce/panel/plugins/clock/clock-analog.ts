// xfce4-panel e801d6e2, plugins/clock/clock-analog.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Draw using the analog clock's original Cairo geometry.
import type { ClockFields } from './clock-binary.ts';
const scale=0.08;
const ticks=(x:number)=>Math.PI-Math.PI/30*x;
const hours24=(x:number,y:number)=>Math.PI-Math.PI/12*(x+y/60);
export function analogAngles(time:ClockFields,military:boolean){
	return {second:ticks(time.second),minute:ticks(time.minute+time.second/60),hour:military?hours24(time.hour,time.minute):Math.PI-Math.PI/6*((time.hour>12?time.hour-12:time.hour)+time.minute/60)};
}
export function drawTicks(cr:CanvasRenderingContext2D,xc:number,yc:number,radius:number,military:boolean):void{
	cr.beginPath();
	const r=radius*scale;
	for(let i=0;i<24;i++){
		const a=hours24(i,0),s=Math.sin(a),c=Math.cos(a);
		let x=xc+s*radius*(1-scale),y=yc+c*radius*(1-scale);
		if(i===0){
			cr.moveTo(x+r*1.2,y-r);cr.lineTo(x,y+r*3);cr.lineTo(x-r*1.2,y-r);cr.closePath();
		}else if(i%6===0){
			x+=c*r*.6+s*r;y+=s*r*.6+c*r;cr.moveTo(x,y);
			x-=s*r*3;y-=c*r*3;cr.lineTo(x,y);
			x-=c*r*1.2;y-=s*r*1.2;cr.lineTo(x,y);
			x+=s*r*3;y+=c*r*3;cr.lineTo(x,y);cr.closePath();
		}else if(i%2===0||military){
			const dot=i%2===0?r:r*.5;cr.moveTo(x,y);cr.arc(x,y,dot,0,Math.PI*2);cr.closePath();
		}
	}
	cr.fill();
}
export function drawPointer(cr:CanvasRenderingContext2D,xc:number,yc:number,radius:number,angle:number,length:number,line:boolean):void{
	const xt=xc+Math.sin(angle)*radius*length,yt=yc+Math.cos(angle)*radius*length;
	cr.beginPath();
	if(line){cr.moveTo(xc,yc);cr.lineTo(xt,yt);cr.stroke();}
	else{
		const r=radius*scale;
		cr.moveTo(xc+Math.sin(angle-Math.PI/2)*r,yc+Math.cos(angle-Math.PI/2)*r);
		cr.arc(xc,yc,r,-angle+Math.PI,-angle);cr.lineTo(xt,yt);cr.closePath();cr.fill();
	}
}
export function drawAnalog(cr:CanvasRenderingContext2D,width:number,height:number,time:ClockFields,seconds:boolean,military:boolean,color:string):void{
	const xc=width/2,yc=height/2,r=Math.min(xc,yc),angle=analogAngles(time,military);
	cr.clearRect(0,0,width,height);cr.lineWidth=1;cr.strokeStyle=color;cr.fillStyle=color;
	drawTicks(cr,xc,yc,r,military);
	if(seconds)drawPointer(cr,xc,yc,r,angle.second,.7,true);
	drawPointer(cr,xc,yc,r,angle.minute,.8,false);
	drawPointer(cr,xc,yc,r,angle.hour,.5,false);
}
