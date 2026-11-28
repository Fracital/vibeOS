// xfce4-panel e801d6e2, plugins/clock/clock-binary.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. XfceClockBinary properties, timeout, sizing and bit
// table in the worker; the view paints the rectangles binaryRects returns.
import { ClockWidget, type ClockOrientation, type ClockPropertySpec, type ClockValue } from './clock-widget.ts';
import { CLOCK_INTERVAL_MINUTE, CLOCK_INTERVAL_SECOND, ClockTimeTimeout, type ClockTime } from './clock-time.ts';
import type { ClockSleepMonitor } from './clock-sleep-monitor.ts';

export enum BinaryMode {
	Decimal, Sexagesimal, BinaryTime
}

export interface ClockFields {
	hour: number;
	minute: number;
	second: number;
}

export function algoValue(time: ClockFields, seconds: boolean): number {
	let n = time.hour * 100 + time.minute;
	if (seconds) n = n * 100 + time.second;
	return n;
}

export function drawTrueBinary(time: ClockFields, seconds: boolean, rows: number, cols: number): number {
	let table = 0;
	const n = algoValue(time, seconds);
	for (let row = 0, p = 1; row < rows; row++, p *= 100) {
		const ticks = Math.trunc(n / p) % 100;
		table |= ticks << (row * cols);
	}
	return table;
}

export function drawBinary(time: ClockFields, seconds: boolean, rows: number, cols: number): number {
	let table = 0;
	const n = algoValue(time, seconds);
	for (let col = 0, p = 1; col < cols; col++, p *= 10) {
		const ticks = Math.trunc(n / p) % 10;
		for (let row = 0; row < rows; row++) {
			if (ticks & (1 << row)) table |= 1 << (row * cols + col);
		}
	}
	return table;
}

export function drawBinaryTime(time: ClockFields, seconds: boolean): number {
	const n = time.hour * 60 * 60 + time.minute * 60 + time.second;
	let table = Math.trunc(n * 512 / 675);
	if (!seconds) table >>= 8;
	return table;
}

export function getCols(mode: BinaryMode, seconds: boolean): number {
	let cols = 1;
	switch (mode) {
		case BinaryMode.Decimal: cols = seconds ? 6 : 4; break;
		case BinaryMode.Sexagesimal: cols = 6; break;
		case BinaryMode.BinaryTime: cols = 4; break;
	}
	return cols;
}

export function getRows(mode: BinaryMode, seconds: boolean): number {
	let rows = 1;
	switch (mode) {
		case BinaryMode.Decimal: rows = 4; break;
		case BinaryMode.Sexagesimal: rows = seconds ? 3 : 2; break;
		case BinaryMode.BinaryTime: rows = seconds ? 4 : 2; break;
	}
	return rows;
}

export interface BinaryRect {x:number;y:number;width:number;height:number;alpha:number}
export function binaryRects(time:ClockFields,mode:BinaryMode,seconds:boolean,inactive:boolean,grid:boolean,width:number,height:number,padX=0,padY=0):BinaryRect[]{
	width-=1+2*padX;height-=1+2*padY;
	const cols=getCols(mode,seconds),rows=getRows(mode,seconds);
	const w0=Math.min(width,16*cols),h0=Math.min(height,16*rows);
	let x=padX+1+Math.trunc((width-w0)/2),y=padY+1+Math.trunc((height-h0)/2);
	width=w0-w0%cols;height=h0-h0%rows;
	x+=Math.trunc((w0-width)/2);y+=Math.trunc((h0-height)/2);
	const w=width/cols,h=height/rows,rects:BinaryRect[]=[];
	if(w<1||h<1)return rects;
	if(grid){
		for(let col=0;col<=cols;col++)rects.push({x:x-1+col*w,y:y-1,width:1,height:height+1,alpha:.4});
		for(let row=0;row<=rows;row++)rects.push({x:x-1,y:y-1+row*h,width:width+1,height:1,alpha:.4});
	}
	const table=mode===BinaryMode.Decimal?drawBinary(time,seconds,rows,cols):mode===BinaryMode.Sexagesimal?drawTrueBinary(time,seconds,rows,cols):drawBinaryTime(time,seconds);
	for(let col=0;col<cols;col++)for(let row=0;row<rows;row++){
		const active=Boolean(table&(1<<(row*cols+col)));
		if(active||inactive)rects.push({x:x+(cols-1-col)*w,y:y+(rows-1-row)*h,width:w-1,height:h-1,alpha:active?1:.2});
	}
	return rects;
}

const MAX_HEIGHT = 16;
const binarySpecs: Record<string, ClockPropertySpec> = {
	'show-seconds': { type: 'b', initial: false },
	'binary-mode': { type: 'u', initial: BinaryMode.Decimal, min: BinaryMode.Decimal, max: BinaryMode.BinaryTime },
	'show-inactive': { type: 'b', initial: true },
	'show-grid': { type: 'b', initial: false },
};

// xfce_clock_binary_get_preferred_width_for_height
export function binaryWidthForHeight(mode: BinaryMode, seconds: boolean, height: number): number {
	const cell = Math.trunc(Math.min(height / getRows(mode, seconds), MAX_HEIGHT));
	return Math.ceil(cell * getCols(mode, seconds));
}

// xfce_clock_binary_get_preferred_height_for_width
export function binaryHeightForWidth(mode: BinaryMode, seconds: boolean, width: number): number {
	const cell = Math.trunc(Math.min(width / getCols(mode, seconds), MAX_HEIGHT));
	return Math.ceil(cell * getRows(mode, seconds));
}

// XfceClockBinary (a GtkImage subclass upstream)
export class XfceClockBinary extends ClockWidget {
	readonly specs = binarySpecs;
	showSeconds = false;
	mode = BinaryMode.Decimal;
	showInactive = true;
	showGrid = false;

	// xfce_clock_binary_new; xfce_clock_binary_init sets the field defaults
	constructor(time: ClockTime, sleepMonitor: ClockSleepMonitor | undefined) {
		super(time);
		this.containerOrientation = 'horizontal';
		this.timeout = new ClockTimeTimeout(CLOCK_INTERVAL_MINUTE, this.time, sleepMonitor, () => this.update());
	}

	// xfce_clock_binary_set_property
	protected setPropertyValue(name: string, value: unknown): boolean {
		let known = true;
		switch (name) {
			case 'orientation': break;
			case 'container-orientation': this.containerOrientation = value as ClockOrientation; break;
			case 'show-seconds': this.showSeconds = value as boolean; this.queueResize(); break;
			case 'binary-mode': this.mode = value as BinaryMode; this.queueResize(); break;
			case 'show-inactive': this.showInactive = value as boolean; break;
			case 'show-grid': this.showGrid = value as boolean; break;
			default: known = false;
		}

		// reschedule the timeout and resize
		this.timeout.setInterval(this.showSeconds ? CLOCK_INTERVAL_SECOND : CLOCK_INTERVAL_MINUTE);
		this.queueResize();
		return known;
	}

	// xfce_clock_binary_get_property
	get(name: string): ClockValue | undefined {
		switch (name) {
			case 'show-seconds': return this.showSeconds;
			case 'binary-mode': return this.mode;
			case 'show-inactive': return this.showInactive;
			case 'show-grid': return this.showGrid;
		}
		return undefined;
	}

	getPreferredWidthForHeight(height: number): { minimum: number; natural: number } {
		const width = binaryWidthForHeight(this.mode, this.showSeconds, height);
		return { minimum: width, natural: width };
	}

	getPreferredHeightForWidth(width: number): { minimum: number; natural: number } {
		const height = binaryHeightForWidth(this.mode, this.showSeconds, width);
		return { minimum: height, natural: height };
	}

	// xfce_clock_binary_get_request_mode
	getRequestMode(): 'width-for-height' | 'height-for-width' {
		return this.containerOrientation === 'horizontal' ? 'width-for-height' : 'height-for-width';
	}

	// xfce_clock_binary_update: update if the widget is visible
	update(): boolean {
		if (this.visible) this.queueDraw();
		return true;
	}
}
