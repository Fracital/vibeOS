// xfce4-panel e801d6e2, panel/panel-window.c.
// Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
// Non-layer-shell autohide timeout, pointer events, lock and overlap logic.
import {AutohideBehavior,PanelWindow,SnapPosition,type Rectangle} from './panel-window.ts';

export enum AutohideState { Visible, Popdown, PopdownSlow, Hidden, Popup }
export const popupDelay=225, popdownDelay=350, autohideSize=3, defaultPopdownSpeed=25;
export type TimerHandle=ReturnType<typeof setTimeout>;
export interface AutohideTimers {schedule(fn:()=>void,delay:number):TimerHandle;cancel(id:TimerHandle):void}
const timers:AutohideTimers={schedule:(fn,delay)=>setTimeout(fn,delay),cancel:id=>clearTimeout(id)};
export function intersects(a:Rectangle,b:Rectangle):boolean{
	return a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
}
export function hiddenAllocation(panel:PanelWindow,size=autohideSize):Rectangle {
	let w=size,h=size;
	switch(panel.snapPosition){
		case SnapPosition.E:case SnapPosition.EC:case SnapPosition.W:case SnapPosition.WC:h=panel.alloc.height;break;
		case SnapPosition.N:case SnapPosition.NC:case SnapPosition.S:case SnapPosition.SC:w=panel.alloc.width;break;
		default:if(panel.horizontal)w=panel.alloc.width;else h=panel.alloc.height;
	}
	return panel.sizeAllocateSetXy(w,h);
}
export function slideDelta(panel:PanelWindow,progress:number,speed:number):{x:number;y:number}|undefined {
	if(speed<=0)return undefined;
	// panel_window_cubic_ease_out uses unsigned guint arithmetic.
	const f=(progress-1)>>>0;
	const amount=Math.trunc(((Math.imul(Math.imul(f,f),f)+1)>>>0)/speed);
	const snap=panel.snapPosition;
	if(panel.horizontal){
		if([SnapPosition.N,SnapPosition.NC,SnapPosition.NW,SnapPosition.NE].includes(snap))return{x:0,y:-amount};
		if([SnapPosition.S,SnapPosition.SC,SnapPosition.SW,SnapPosition.SE].includes(snap))return{x:0,y:amount};
	}else{
		if([SnapPosition.W,SnapPosition.WC,SnapPosition.NW,SnapPosition.SW].includes(snap))return{x:-amount,y:0};
		if([SnapPosition.E,SnapPosition.EC,SnapPosition.NE,SnapPosition.SE].includes(snap))return{x:amount,y:0};
	}
	return undefined;
}
export class PanelAutohide {
	state=AutohideState.Visible;
	block=0;
	outside=true;
	private active:Rectangle|undefined;
	private timeout:TimerHandle|undefined;
	private animation:TimerHandle|undefined;
	private opacityTimeout:TimerHandle|undefined;
	private progress=0;
	private offset={x:0,y:0};
	constructor(readonly panel:PanelWindow,private readonly changed:(state:AutohideState,offset?:{x:number;y:number})=>void,
		private readonly opacity:(enter:boolean)=>void,private readonly scheduler:AutohideTimers=timers,
		private readonly speed=defaultPopdownSpeed,private readonly delayIn=popupDelay,private readonly delayOut=popdownDelay){}
	private stop(){
		if(this.timeout!==undefined)this.scheduler.cancel(this.timeout);
		if(this.animation!==undefined)this.scheduler.cancel(this.animation);
		this.timeout=this.animation=undefined;
	}
	private opacityEnter(enter:boolean){
		if(this.opacityTimeout!==undefined)this.scheduler.cancel(this.opacityTimeout);
		this.opacityTimeout=undefined;
		if(enter)this.opacity(true);
		else this.opacityTimeout=this.scheduler.schedule(()=>{this.opacityTimeout=undefined;this.opacity(false);},popdownDelay);
	}
	queue(state:AutohideState){
		this.stop();this.state=state;
		if(state===AutohideState.Visible||state===AutohideState.Hidden){this.changed(state);return;}
		const delay=state===AutohideState.Popdown?this.delayOut:state===AutohideState.PopdownSlow?this.delayOut*4:this.delayIn;
		this.timeout=this.scheduler.schedule(()=>this.expire(),delay);
		this.changed(state);
	}
	private expire(){
		this.timeout=undefined;
		if(this.state===AutohideState.Popup){this.state=AutohideState.Visible;this.changed(this.state);return;}
		if(this.state!==AutohideState.Popdown&&this.state!==AutohideState.PopdownSlow)return;
		this.state=AutohideState.Hidden;
		const delta=slideDelta(this.panel,1,this.speed);
		if(!delta){this.changed(this.state);return;}
		this.progress=1;this.offset={x:0,y:0};
		this.changed(this.state,this.offset);
		const animate=()=>{
			const d=slideDelta(this.panel,this.progress++,this.speed);
			if(!d){this.animation=undefined;this.changed(this.state);return;}
			this.offset={x:this.offset.x+d.x,y:this.offset.y+d.y};
			const {width,height}=this.panel.alloc;
			if(Math.abs(this.offset.x)>=width||Math.abs(this.offset.y)>=height){this.animation=undefined;this.changed(this.state);return;}
			this.changed(this.state,this.offset);
			this.animation=this.scheduler.schedule(animate,25);
		};
		this.animation=this.scheduler.schedule(animate,25);
	}
	setBehavior(){
		this.queue(this.panel.autohideBehavior===AutohideBehavior.Always&&this.block===0?AutohideState.PopdownSlow:AutohideState.Visible);
	}
	enter(){
		this.outside=false;
		if(this.block>0)return;
		this.opacityEnter(true);
		if(this.panel.autohideBehavior!==AutohideBehavior.Never)this.queue(AutohideState.Visible);
	}
	leave(){
		this.outside=true;
		if(this.block>0)return;
		this.opacityEnter(false);
		if(this.panel.autohideBehavior===AutohideBehavior.Intelligently)this.activeWindowChanged(this.active);
		else if(this.panel.autohideBehavior===AutohideBehavior.Always)this.queue(AutohideState.PopdownSlow);
	}
	hiddenEnter(){if(this.state===AutohideState.Hidden)this.queue(AutohideState.Popup);}
	hiddenLeave(){if(this.state===AutohideState.Popup)this.queue(AutohideState.Hidden);}
	activeWindowChanged(window:Rectangle|undefined){
		this.active=window;
		if(this.panel.autohideBehavior!==AutohideBehavior.Intelligently||this.block>0||!window)return;
		const overlap=intersects(this.panel.alloc,window);
		if(this.state!==AutohideState.Hidden){if(overlap&&this.outside)this.queue(AutohideState.Popdown);}
		else if(!overlap)this.queue(AutohideState.Visible);
	}
	freeze(){
		if(++this.block!==1)return;
		this.opacityEnter(true);
		if(this.panel.autohideBehavior!==AutohideBehavior.Never)this.queue(AutohideState.Visible);
	}
	thaw(){
		if(this.block===0)return;
		if(--this.block!==0)return;
		if(this.outside)this.opacityEnter(false);
		if(this.panel.autohideBehavior===AutohideBehavior.Intelligently)this.activeWindowChanged(this.active);
		else if(this.panel.autohideBehavior===AutohideBehavior.Always&&this.outside)this.queue(AutohideState.Popdown);
	}
	dispose(){
		this.stop();if(this.opacityTimeout!==undefined)this.scheduler.cancel(this.opacityTimeout);
		this.opacityTimeout=undefined;
	}
}
