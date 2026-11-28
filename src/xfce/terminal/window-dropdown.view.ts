// xfce4-terminal 1.2.0 (bcc92696) terminal/terminal-window-dropdown.c and
// terminal-window-dropdown.h, page realm.
// Copyright (C) 2012 Nick Schermer <nick@xfce.org>
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The wasm terminal is built with -Dbroadway=enabled -Dx11=disabled
// -Dwayland=disabled -Dgtk-layer-shell=disabled, so WINDOWING_IS_X11 (),
// WINDOWING_IS_WAYLAND () and HAVE_GTK_LAYER_SHELL are all false: the
// status icon is never created and the plain gtk_window_move path runs.
// GDK Broadway reports a composited screen, so the opacity applies.
//
// Skipped:
// - monitor_changed, set_monitor_idle, set_monitor, move_to_active_changed,
//   monitor_added, monitor_removed_idle, monitor_removed,
//   prefs_dialog_hidden, focus_in_event: HAVE_GTK_LAYER_SHELL only.
// - terminal_window_dropdown_status_icon_press_event / _popup_menu: the
//   GtkStatusIcon is X11 only (PROP_DROPDOWN_STATUS_ICON returns early).
// - terminal_window_dropdown_class_init / _finalize: GType boilerplate;
//   the timers are cleared in destroy.
import type {ViewContext} from '../../vgtk/shell';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkToggleButton} from '../../vgtk/widgets/toggleButton';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkImage} from '../../vgtk/widgets/image';
import type {MonitorInfo} from '../../vgtk/display';
import type {WindowOpen} from './protocol.ts';
import {TerminalWindow,type TerminalViewShared,type TerminalWindowDeps} from './window.view.ts';
import type {TerminalScreen} from './screen.view.ts';
import {actionEntries} from './window.ts';
import {terminalUtilActivateWindow} from './util.view.ts';

// animation fps
export const ANIMATION_FPS=Math.trunc(1000/20);
export const ANIMATION_DIR_NONE=0,ANIMATION_DIR_UP=1,ANIMATION_DIR_DOWN=2;
const G_USEC_PER_SEC=1000000;
// gdk_broadway_screen_is_composited
const SCREEN_IS_COMPOSITED=true;
// the dropdown_props, in installation order
export const dropdownProperties=['dropdown-width','dropdown-height','dropdown-position','dropdown-position-vertical','dropdown-opacity',
	'dropdown-status-icon','dropdown-keep-above','dropdown-animation-time','dropdown-always-show-tabs','dropdown-show-borders'] as const;

export interface Rect {x:number;y:number;width:number;height:number}
export interface Relative {width:number;height:number;position:number;positionVertical:number}

// terminal_window_dropdown_get_monitor_geometry
export function dropdownMonitorGeometry(monitors:readonly MonitorInfo[],monitorNum:number):Rect|undefined{
	const m=monitors[monitorNum];
	if(m&&m.width>0&&m.height>0)return {x:m.x,y:m.y,width:m.width,height:m.height};
	return;
}
// xfce_gdk_screen_get_active: the monitor number under the pointer, 0 without one
export function activeMonitorNumber(monitors:readonly MonitorInfo[],active:string|undefined):number{
	const i=monitors.findIndex(m=>m.id===active);
	return i<0?0:i;
}
// the calculations of terminal_window_dropdown_show
export function dropdownShowGeometry(monitor:Rect,rel:Relative,fullscreen:boolean,animationTime:number,visible:boolean,
	oldDirection:number,vboxHeight:number):{width:number;height:number;vboxHeight:number;x:number;y:number;animate:boolean}{
	// gint = gint * gdouble
	const w=fullscreen?monitor.width:Math.trunc(monitor.width*rel.width);
	const h=fullscreen?monitor.height:Math.trunc(monitor.height*rel.height);
	// vbox size if not animated
	let vbox=h;
	if(animationTime>0){
		// start animation collapsed, or pick up where we aborted
		if(!visible)vbox=0;
		else if(oldDirection===ANIMATION_DIR_UP)vbox=vboxHeight;
	}
	const x=Math.trunc(monitor.x+(monitor.width-w)*rel.position);
	const y=Math.trunc(monitor.y+(monitor.height-h)*rel.positionVertical);
	return {width:w,height:h,vboxHeight:vbox,x,y,animate:animationTime>0&&vbox<h};
}
// the step of terminal_window_dropdown_animate_down / _up
export function dropdownAnimationStep(monitor:Rect,rel:Relative,fullscreen:boolean,animationTime:number):{width:number;height:number;step:number}{
	const width=fullscreen?monitor.width:Math.trunc(monitor.width*rel.width);
	const height=fullscreen?monitor.height:Math.trunc(monitor.height*rel.height);
	// decrease each interval (integer arithmetic)
	let step=Math.trunc(height*ANIMATION_FPS/animationTime);
	if(step<1)step=1;
	return {width,height,step};
}
// terminal_window_dropdown_animate_down: the next vbox height and whether to continue
export function dropdownAnimateDown(current:number,target:{height:number;step:number}):{height:number;more:boolean}{
	let h=current+target.step;
	if(h>target.height)h=target.height;
	return {height:h,more:h<target.height};
}
// terminal_window_dropdown_animate_up: undefined when the window is hidden
export function dropdownAnimateUp(current:number,step:number,minSize:number):number|undefined{
	const h=current-step;
	return h<minSize?undefined:h;
}
// terminal_window_dropdown_get_size
export function dropdownGridSize(monitor:Rect,rel:Relative,geometry:{charWidth:number;charHeight:number;xpad:number;ypad:number},vboxHeight:number):{columns:number;rows:number}{
	const xpad=geometry.xpad+2,ypad=geometry.ypad+vboxHeight;
	return {columns:Math.trunc(Math.max(1,(monitor.width*rel.width-xpad)/geometry.charWidth)),
		rows:Math.trunc(Math.max(1,(monitor.height*rel.height-ypad)/geometry.charHeight))};
}
// terminal_window_dropdown_get_timestamp: strtoul (timestr, &end, 0) after "_TIME"
export function dropdownGetTimestamp(startupId:string|null):number{
	const GDK_CURRENT_TIME=0;
	if(startupId!=null){
		const at=startupId.lastIndexOf('_TIME');
		if(at>=0){
			const s=startupId.slice(at+5);
			const m=/^[ \t\n\v\f\r]*[+-]?(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9]\d*)/.exec(s);
			if(m){
				const raw=m[0].trim(),neg=raw.startsWith('-'),digits=raw.replace(/^[+-]/,'');
				const v=/^0[xX]/.test(digits)?parseInt(digits,16):digits.length>1&&digits[0]==='0'?parseInt(digits,8):parseInt(digits,10);
				// errno ERANGE above ULONG_MAX (wasm32: 32-bit unsigned long)
				if(v<=0xffffffff)return (neg?-v:v)>>>0;
			}
		}
	}
	return GDK_CURRENT_TIME;
}
// the visible-window branch of terminal_window_dropdown_toggle_real
export function dropdownToggleHides(toggleFocus:boolean,focusOutTime:number,now:number):boolean{
	return !toggleFocus||focusOutTime===0||(now-focusOutTime)<G_USEC_PER_SEC/10;
}

export class TerminalWindowDropdown extends TerminalWindow {
	// timeout for animation
	private animationTimeout?:ReturnType<typeof setInterval>;
	private animationTime=0;
	private animationDir=ANIMATION_DIR_NONE;
	// ui widgets
	readonly keepOpen:GtkToggleButton;
	readonly actionBox:GtkBox;
	// idle for detecting focus out during grabs (Alt+Tab)
	private grabTimeout?:ReturnType<typeof setInterval>;
	// measurements
	readonly rel:Relative={width:0.80,height:0.50,position:0.50,positionVertical:0.0};
	// last monitor; monitorNum -1 forces a new lookup
	private monitorNum=-1;
	private screenWatched=false;
	// server time of focus out with grab
	private focusOutTime=0;
	// used to not hide the terminal when dialogs are opened
	private ignoreNextFocusOutEvent=false;
	// the size request of the vbox (gtk_widget_get_preferred_size reads it back)
	private vboxRequest={width:-1,height:-1};
	private readonly unsubscribe:(()=>void)[]=[];

	// terminal_window_dropdown_init, terminal_window_dropdown_new
	constructor(ctx:ViewContext,shared:TerminalViewShared,deps:TerminalWindowDeps,open:WindowOpen){
		super(ctx,shared,deps,open);
		const prefs=shared.host.preferences;
		// shared setting to disable some functionality in TerminalWindow
		this.dropDown=true;
		// default window settings. The frame's decoration, stickiness and
		// skip-taskbar/pager hints are WM window options fixed at open time
		// (NativeViewOptions); only the client property is set here.
		this.gtkWindow.setProperty('decorated',false);
		this.gtkWindow.setProperty('gravity','static');
		// adjust notebook for drop-down usage
		this.notebook.setProperty('tab-pos','bottom');
		this.notebookShowTabs();

		// notebook buttons
		this.actionBox=new GtkBox({orientation:'horizontal',spacing:2});
		this.notebook.setActionWidget(this.actionBox,'end');
		this.keepOpen=new GtkToggleButton({'tooltip-text':'Keep window open when it loses focus',relief:'none','focus-on-click':false,visible:true});
		this.actionBox.packStart(this.keepOpen,false,false,0);
		this.keepOpen.setActive(Boolean(prefs.get('dropdown-keep-open-default')));
		this.keepOpen.add(new GtkImage({'icon-name':'go-bottom','icon-size':'menu',visible:true}));
		const entry=actionEntries.find(e=>e.name==='preferences')!;
		const prefsButton=new GtkButton({'tooltip-text':entry.tooltip??'',relief:'none','focus-on-click':false,visible:true});
		this.actionBox.packStart(prefsButton,false,false,0);
		prefsButton.connect('clicked',()=>this.showPrefsDialog());
		prefsButton.add(new GtkImage({'icon-name':entry.icon??'','icon-size':'menu',visible:true}));
		this.actionBox.showAll();

		// connect bindings: g_object_bind_property (preferences, name, dropdown, name, G_BINDING_SYNC_CREATE)
		this.unsubscribe.push(prefs.connect(name=>{
			// unidirectional preferences-dialog -> notebook (G_BINDING_DEFAULT)
			if(name==='dropdown-keep-open-default')this.keepOpen.setActive(Boolean(prefs.get(name)));
			if((dropdownProperties as readonly string[]).includes(name))this.setDropdownProperty(name,prefs.get(name));
		}));
		for(const name of dropdownProperties)this.setDropdownProperty(name,prefs.get(name));

		// setup full screen
		this.isFullscreen=open.fullscreen&&this.fullscreenSupported;

		const element=this.gtkWindow.element;
		element.addEventListener('focusin',e=>{if(!element.contains(e.relatedTarget as Node|null))this.dropdownFocusInEvent();});
		element.addEventListener('focusout',e=>{if(!element.contains(e.relatedTarget as Node|null))this.dropdownFocusOutEvent();});
		// the drop-down starts unmapped: terminal_app_open_window toggles it
		this.gtkWindow.hide();
	}
	private dropdownPref(name:string):unknown{return this.shared.host.preferences.get(name);}
	private monitors():readonly MonitorInfo[]{return this.ctx.display?.monitors()??[];}

	// show_prefs_dialog: the preferences action entry callback
	private showPrefsDialog():void{this.runCallback('terminal_window_action_prefs');}

	// terminal_window_dropdown_set_property
	private setDropdownProperty(name:string,value:unknown):void{
		switch(name){
			case 'dropdown-width':this.rel.width=Number(value)/100.0;break;
			case 'dropdown-height':this.rel.height=Number(value)/100.0;break;
			case 'dropdown-position':this.rel.position=Number(value)/100.0;break;
			case 'dropdown-position-vertical':this.rel.positionVertical=Number(value)/100.0;break;
			case 'dropdown-opacity':{
				const opacity=SCREEN_IS_COMPOSITED?Number(value)/100.0:1.00;
				// gtk_widget_set_opacity of a toplevel: only the client fades
				this.gtkWindow.element.style.opacity=String(opacity);
				return;
			}
			// GtkStatusIcon is X11 only
			case 'dropdown-status-icon':return;
			case 'dropdown-keep-above':
				this.gtkWindow.setKeepAbove(Boolean(value));
				if(this.hasPreferencesDialog())terminalUtilActivateWindow(this.gtkWindow);
				return;
			case 'dropdown-animation-time':this.animationTime=Number(value);return;
			case 'dropdown-always-show-tabs':this.notebookShowTabs();return;
			case 'dropdown-show-borders':this.notebook.setProperty('show-border',Boolean(value));return;
			default:return;
		}
		if(this.gtkWindow.getProperty('visible'))this.dropdownShow(0,true);
	}
	private hasPreferencesDialog():boolean{return this.hasChildren();}

	// terminal_window_dropdown_focus_in_event
	private dropdownFocusInEvent():void{
		// unset
		this.focusOutTime=0;
		// stop a possible grab test
		if(this.grabTimeout!==undefined){clearInterval(this.grabTimeout);this.grabTimeout=undefined;}
	}
	// terminal_window_dropdown_focus_out_event
	private dropdownFocusOutEvent():void{
		// ignore this event and reset the flag
		if(this.ignoreNextFocusOutEvent){this.ignoreNextFocusOutEvent=false;return;}
		// check if keep open is not enabled; gtk_grab_get_current () is NULL
		// (vgtk menus grab without a GTK grab stack)
		if(this.gtkWindow.getProperty('visible')&&!this.hasChildren()&&this.animationDir!==ANIMATION_DIR_UP){
			if(!this.keepOpen.getActive()){
				// check if the user is not pressing a key
				if(!this.canGrab()){this.dropdownHide();return;}
				else if(this.grabTimeout===undefined){
					// focus-out with keyboard grab
					this.grabTimeout=setInterval(()=>{if(!this.canGrab()){clearInterval(this.grabTimeout);this.grabTimeout=undefined;}},50);
				}
			}
			// focus out time (g_get_real_time, microseconds)
			this.focusOutTime=Date.now()*1000;
		}
	}
	// terminal_window_dropdown_can_grab: TRUE while another client holds the
	// keyboard. The page has no gdk_keyboard_grab; the grab always succeeds.
	private canGrab():boolean{return false;}

	// terminal_window_dropdown_hide
	private dropdownHide():void{
		if(this.animationTimeout!==undefined)this.animateDestroyed();
		if(this.animationTime>0){
			this.animationDir=ANIMATION_DIR_UP;
			this.animationTimeout=setInterval(()=>{if(!this.animateUp())this.animateDestroyed();},ANIMATION_FPS);
		}else{
			// gtk_widget_hide: hides the client; the vgtk WM has no unmap request
			this.gtkWindow.hide();
		}
	}
	// terminal_window_dropdown_animate_destroyed
	private animateDestroyed():void{
		if(this.animationTimeout!==undefined)clearInterval(this.animationTimeout);
		this.animationTimeout=undefined;this.animationDir=ANIMATION_DIR_NONE;
	}
	private setVboxRequest(width:number,height:number):void{
		this.vboxRequest={width,height};
		this.vbox.setSizeRequest(width,height);
	}
	// gtk_widget_get_preferred_size (vbox): its size request
	private vboxPreferred():{width:number;height:number}{
		const width=this.vboxRequest.width>=0?this.vboxRequest.width:this.vbox.getPreferredWidth().natural;
		const height=this.vboxRequest.height>=0?this.vboxRequest.height:this.vbox.getPreferredHeight().natural;
		return {width,height};
	}
	// terminal_window_dropdown_animate_down
	private animateDown():boolean{
		const monitor=dropdownMonitorGeometry(this.monitors(),this.monitorNum);
		if(!monitor)return false;
		const fullscreen=this.isFullscreen;
		const target=dropdownAnimationStep(monitor,this.rel,fullscreen,this.animationTime);
		const req=this.vboxPreferred();
		const next=dropdownAnimateDown(req.height,target);
		this.setVboxRequest(req.width,next.height);
		this.gtkWindow.resize(req.width,next.height);
		if(next.more)return true;
		// restore the fullscreen state: the WM has no fullscreen request
		return false;
	}
	// terminal_window_dropdown_animate_up
	private animateUp():boolean{
		const monitor=dropdownMonitorGeometry(this.monitors(),this.monitorNum);
		if(!monitor)return false;
		const target=dropdownAnimationStep(monitor,this.rel,this.isFullscreen,this.animationTime);
		const req=this.vboxPreferred();
		// sizes of the widgets that cannot be shrunk
		const bar=(w:{getProperty(n:string):unknown;getPreferredHeight():{natural:number}})=>w.getProperty('visible')?w.getPreferredHeight().natural:0;
		const minSize=this.notebook.getPreferredHeight().natural+bar(this.menubar)+bar(this.toolbar);
		const h=dropdownAnimateUp(req.height,target.step,minSize);
		if(h===undefined){this.gtkWindow.hide();return false;}
		this.setVboxRequest(target.width,h);
		this.gtkWindow.resize(target.width,h);
		return true;
	}

	// terminal_window_dropdown_show
	private dropdownShow(timestamp:number,activate:boolean):void{
		void timestamp;
		const visible=Boolean(this.gtkWindow.getProperty('visible'));
		let oldDirection=ANIMATION_DIR_NONE;
		if(this.animationTimeout!==undefined){oldDirection=this.animationDir;this.animateDestroyed();}
		const moveToActive=Boolean(this.dropdownPref('dropdown-move-to-active'));
		// target screen, either the last one or the active screen
		if(moveToActive||this.monitorNum===-1){
			this.monitorNum=activeMonitorNumber(this.monitors(),this.ctx.display?.activeMonitor());
			// watch for screen size changes to update terminal geometry accordingly
			if(!this.screenWatched&&this.ctx.display){
				this.screenWatched=true;
				this.unsubscribe.push(this.ctx.display.subscribe(()=>this.screenSizeChanged()));
			}
		}
		// get the active monitor size
		const monitor=dropdownMonitorGeometry(this.monitors(),this.monitorNum);
		if(!monitor)return;
		const g=dropdownShowGeometry(monitor,this.rel,this.isFullscreen,this.animationTime,visible,oldDirection,this.vboxPreferred().height);
		// resize
		this.setVboxRequest(g.width,g.vboxHeight);
		// move; show window; move window after showing (bugzilla 10713)
		this.gtkWindow.move(g.x,g.y);
		if(!visible)this.gtkWindow.present();
		this.gtkWindow.move(g.x,g.y);
		// force focus to the window
		if(activate)terminalUtilActivateWindow(this.gtkWindow);
		if(g.animate){
			this.animationDir=ANIMATION_DIR_DOWN;
			this.animationTimeout=setInterval(()=>{if(!this.animateDown())this.animateDestroyed();},ANIMATION_FPS);
		}else{
			this.gtkWindow.setKeepAbove(Boolean(this.dropdownPref('dropdown-keep-above')));
			// make sure all the content fits
			this.gtkWindow.resize(g.width,g.height);
		}
	}
	// terminal_window_dropdown_toggle_real
	private toggleReal(timestamp:number,forceShow:boolean):void{
		if(!forceShow&&this.gtkWindow.getProperty('visible')&&this.animationDir!==ANIMATION_DIR_UP){
			// if the focus was lost for 0.1 second and toggle-focus is used, we had
			// focus until the shortcut was pressed, and then we hide the window
			if(dropdownToggleHides(Boolean(this.dropdownPref('dropdown-toggle-focus')),this.focusOutTime,Date.now()*1000))this.dropdownHide();
			else this.dropdownShow(timestamp,true);
		}else{
			// popup
			this.dropdownShow(timestamp,true);
		}
	}
	// terminal_dropdown_window_screen_size_changed
	private screenSizeChanged():void{if(this.gtkWindow.getProperty('visible'))this.dropdownShow(0,false);}

	// terminal_window_dropdown_toggle (startup notification completes in the worker)
	override dropdownToggle(startupId:string|null,forceShow:boolean):void{
		this.toggleReal(dropdownGetTimestamp(startupId),forceShow);
	}
	// terminal_window_dropdown_get_size
	override dropdownGetSize(screen:TerminalScreen):{columns:number;rows:number}{
		const monitors=this.monitors();
		const monitor=dropdownMonitorGeometry(monitors,activeMonitorNumber(monitors,this.ctx.display?.activeMonitor()));
		if(!monitor)return screen.getSize();
		return dropdownGridSize(monitor,this.rel,screen.getGeometry(),this.vbox.getPreferredHeight().natural);
	}
	// terminal_window_dropdown_update_geometry
	override dropdownUpdateGeometry():void{
		// update geometry if toolbar or menu is shown
		if(this.gtkWindow.getProperty('visible')&&this.animationDir===ANIMATION_DIR_NONE)this.dropdownShow(0,true);
	}
	// terminal_window_dropdown_ignore_next_focus_out_event
	override dropdownIgnoreNextFocusOutEvent():void{this.ignoreNextFocusOutEvent=true;}

	override destroy():void{
		if(this.grabTimeout!==undefined)clearInterval(this.grabTimeout);
		this.animateDestroyed();
		for(const u of this.unsubscribe.splice(0))u();
		this.actionBox.destroy();
		super.destroy();
	}
}

// terminal_window_dropdown_new, as TerminalWindowDeps.createDropdownWindow
export function terminalWindowDropdownNew(ctx:ViewContext,shared:TerminalViewShared,deps:TerminalWindowDeps,open:WindowOpen):TerminalWindow{
	return new TerminalWindowDropdown(ctx,shared,deps,open);
}
