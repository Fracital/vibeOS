// xfce4-panel e801d6e2, plugins/clock/clock-lcd.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Original segment polygons and clear stroke paths.
import type { ClockFields } from './clock-binary.ts';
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
