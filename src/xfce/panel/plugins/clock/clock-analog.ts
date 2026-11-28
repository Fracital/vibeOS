// xfce4-panel e801d6e2, plugins/clock/clock-analog.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. XfceClockAnalog properties and timeout in the worker;
// drawing with the original Cairo geometry on the view's GtkDrawingArea.
import type { ClockFields } from './clock-binary.ts';
import { ClockWidget, type ClockOrientation, type ClockPropertySpec, type ClockValue } from './clock-widget.ts';
import { CLOCK_INTERVAL_MINUTE, CLOCK_INTERVAL_SECOND, ClockTimeTimeout, type ClockTime } from './clock-time.ts';
import type { ClockSleepMonitor } from './clock-sleep-monitor.ts';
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

const analogSpecs: Record<string, ClockPropertySpec> = {
	'show-seconds': { type: 'b', initial: false },
	'show-military': { type: 'b', initial: false },
};

// XfceClockAnalog (a GtkImage subclass upstream)
export class XfceClockAnalog extends ClockWidget {
	readonly specs = analogSpecs;
	showSeconds = false;
	// 24-hour clock
	showMilitary = false;

	// xfce_clock_analog_new; xfce_clock_analog_init sets the field defaults
	constructor(time: ClockTime, sleepMonitor: ClockSleepMonitor | undefined) {
		super(time);
		this.containerOrientation = 'horizontal';
		this.timeout = new ClockTimeTimeout(CLOCK_INTERVAL_MINUTE, this.time, sleepMonitor, () => this.update());
	}

	// xfce_clock_analog_set_property
	protected setPropertyValue(name: string, value: unknown): boolean {
		let known = true;
		switch (name) {
			case 'orientation': break;
			case 'container-orientation': this.containerOrientation = value as ClockOrientation; break;
			case 'show-seconds': this.showSeconds = value as boolean; break;
			case 'show-military': this.showMilitary = value as boolean; break;
			default: known = false;
		}

		// reschedule the timeout and redraw
		this.timeout.setInterval(this.showSeconds ? CLOCK_INTERVAL_SECOND : CLOCK_INTERVAL_MINUTE);
		this.update();
		return known;
	}

	// xfce_clock_analog_get_property
	get(name: string): ClockValue | undefined {
		switch (name) {
			case 'show-seconds': return this.showSeconds;
			case 'show-military': return this.showMilitary;
		}
		return undefined;
	}

	// xfce_clock_analog_get_preferred_width_for_height
	getPreferredWidthForHeight(height: number): { minimum: number; natural: number } {
		return { minimum: height, natural: height };
	}

	// xfce_clock_analog_get_preferred_height_for_width
	getPreferredHeightForWidth(width: number): { minimum: number; natural: number } {
		return { minimum: width, natural: width };
	}

	// xfce_clock_analog_get_request_mode
	getRequestMode(): 'width-for-height' | 'height-for-width' {
		return this.containerOrientation === 'horizontal' ? 'width-for-height' : 'height-for-width';
	}

	// xfce_clock_analog_update: update if the widget is visible
	update(): boolean {
		if (this.visible) this.queueDraw();
		return true;
	}
}
