// xfce4-panel e801d6e2, plugins/clock/clock-lcd.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. XfceClockLcd properties, timeout and sizing in the
// worker; the original segment polygons, clear stroke paths and digit
// sequence for the view's SVG painter.
import type { ClockFields } from './clock-binary.ts';
import { ClockWidget, type ClockOrientation, type ClockPropertySpec, type ClockValue } from './clock-widget.ts';
import { CLOCK_INTERVAL_MINUTE, CLOCK_INTERVAL_SECOND, ClockTimeTimeout, type ClockTime } from './clock-time.ts';
import type { ClockSleepMonitor } from './clock-sleep-monitor.ts';
export const segmentPoints=[
	[[0,0],[.5,0],[.4,.1],[.1,.1]],
	[[.4,.1],[.5,0],[.5,.5],[.4,.45]],
	[[.4,.55],[.5,.5],[.5,1],[.4,.9]],
	[[.1,.9],[.4,.9],[.5,1],[0,1]],
	[[0,.5],[.1,.55],[.1,.9],[0,1]],
	[[0,0],[.1,.1],[.1,.45],[0,.5]],
	[[0,.5],[.1,.45],[.4,.45],[.5,.5],[.4,.55],[.1,.55]],
];
export const clearPoints=[[0,0],[.25,.25],[.25,.375],[0,.5],[.25,.625],[.25,.75],[0,1]];
export const numbers=[[0,1,2,3,4,5],[1,2],[0,1,6,4,3],[0,1,6,2,3],[5,6,1,2],[0,5,6,2,3],[0,5,4,3,2,6],[0,1,2],[0,1,2,3,4,5,6],[3,2,1,0,5,6],[4,5,0,1,2,6],[4,5,0,1,6]];
export interface LcdOptions {seconds:boolean;military:boolean;meridiem:boolean;flash:boolean;inactive:boolean}
export interface LcdGlyph {type:'digit'|'dots';value:number;x:number;y:number;size:number;inactive:boolean}
export const lcdRatio=(seconds:boolean,meridiem:boolean)=>2.5+(seconds?1.4:0)+(meridiem?.6:0);
function rint(n:number){const i=Math.floor(n),f=n-i;return f===.5?i+(i%2):Math.round(n);}
export function lcdGlyphs(time:ClockFields,opts:LcdOptions,width:number,height:number):LcdGlyph[]{
	const ratio=lcdRatio(opts.seconds,opts.meridiem),size=Math.min(width/ratio,height,24);
	let x=Math.max(0,rint((width-size*ratio)/2));const y=Math.max(0,rint((height-size)/2));
	const glyphs:LcdGlyph[]=[];
	const digit=(value:number)=>{glyphs.push({type:'digit',value,x,y,size,inactive:opts.inactive});x+=size*.6;};
	const dots=()=>{glyphs.push({type:'dots',value:opts.flash&&time.second%2===1?0:1,x,y,size,inactive:opts.inactive});x+=size*.2;};
	const h=!opts.military&&time.hour>12?time.hour-12:time.hour;
	digit(opts.inactive&&h<10?-1:Math.trunc(h/10));digit(h%10);
	dots();digit(Math.trunc(time.minute/10));digit(time.minute%10);
	if(opts.seconds){dots();digit(Math.trunc(time.second/10));digit(time.second%10);}
	if(opts.meridiem)digit(time.hour>=12?11:10);
	return glyphs;
}

const MAX_HEIGHT = 24;
// the GParamSpec defaults; xfce_clock_lcd_init overrides three of them
const lcdSpecs: Record<string, ClockPropertySpec> = {
	'show-seconds': { type: 'b', initial: false },
	'show-military': { type: 'b', initial: false },
	'show-meridiem': { type: 'b', initial: true },
	'flash-separators': { type: 'b', initial: false },
	'show-inactive': { type: 'b', initial: true },
};

// xfce_clock_lcd_get_preferred_width_for_height
export function lcdWidthForHeight(seconds: boolean, meridiem: boolean, height: number): number {
	return Math.ceil(Math.min(height, MAX_HEIGHT) * lcdRatio(seconds, meridiem));
}

// xfce_clock_lcd_get_preferred_height_for_width
export function lcdHeightForWidth(seconds: boolean, meridiem: boolean, width: number): number {
	return Math.min(Math.ceil(width / lcdRatio(seconds, meridiem)), MAX_HEIGHT);
}

// XfceClockLcd (a GtkImage subclass upstream)
export class XfceClockLcd extends ClockWidget {
	readonly specs = lcdSpecs;
	showSeconds = false;
	showMeridiem = false;
	// 24-hour clock
	showMilitary = true;
	flashSeparators = false;
	showInactive = false;

	// xfce_clock_lcd_new; xfce_clock_lcd_init sets the field defaults
	constructor(time: ClockTime, sleepMonitor: ClockSleepMonitor | undefined) {
		super(time);
		this.containerOrientation = 'horizontal';
		this.timeout = new ClockTimeTimeout(CLOCK_INTERVAL_MINUTE, this.time, sleepMonitor, () => this.update());
	}

	// xfce_clock_lcd_set_property
	protected setPropertyValue(name: string, value: unknown): boolean {
		let known = true;
		switch (name) {
			case 'orientation': break;
			case 'container-orientation': this.containerOrientation = value as ClockOrientation; break;
			case 'show-seconds': this.showSeconds = value as boolean; break;
			case 'show-military': this.showMilitary = value as boolean; break;
			case 'show-meridiem': this.showMeridiem = value as boolean; break;
			case 'flash-separators': this.flashSeparators = value as boolean; break;
			case 'show-inactive': this.showInactive = value as boolean; break;
			default: known = false;
		}

		// reschedule the timeout and resize
		const seconds = this.showSeconds || this.flashSeparators;
		this.timeout.setInterval(seconds ? CLOCK_INTERVAL_SECOND : CLOCK_INTERVAL_MINUTE);
		this.queueResize();
		return known;
	}

	// xfce_clock_lcd_get_property
	get(name: string): ClockValue | undefined {
		switch (name) {
			case 'show-seconds': return this.showSeconds;
			case 'show-military': return this.showMilitary;
			case 'show-meridiem': return this.showMeridiem;
			case 'flash-separators': return this.flashSeparators;
			case 'show-inactive': return this.showInactive;
		}
		return undefined;
	}

	// xfce_clock_lcd_get_ratio
	getRatio(): number {
		return lcdRatio(this.showSeconds, this.showMeridiem);
	}

	getPreferredWidthForHeight(height: number): { minimum: number; natural: number } {
		const width = lcdWidthForHeight(this.showSeconds, this.showMeridiem, height);
		return { minimum: width, natural: width };
	}

	getPreferredHeightForWidth(width: number): { minimum: number; natural: number } {
		const height = lcdHeightForWidth(this.showSeconds, this.showMeridiem, width);
		return { minimum: height, natural: height };
	}

	// xfce_clock_lcd_get_request_mode
	getRequestMode(): 'width-for-height' | 'height-for-width' {
		return this.containerOrientation === 'horizontal' ? 'width-for-height' : 'height-for-width';
	}

	// xfce_clock_lcd_update: update if the widget is visible
	update(): boolean {
		if (this.visible) this.queueDraw();
		return true;
	}
}
