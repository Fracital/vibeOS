// gtk/gtkwindow.c: get_effective_position, center_window_on_monitor,
// clamp_window_to_rectangle and gtk_window_compute_configure_request.
import type {Allocation,MonitorInfo} from '../display';
import type {GtkWindowPosition} from '../platform/nativePorts';
export interface ClientPosition {x:number;y:number}
const half=(n:number)=>Math.trunc(n/2);
function clamp(base:number,extent:number,start:number,available:number):number{
 if(extent>available)return start+half(available)-half(extent);
 return Math.min(Math.max(base,start),start+available-extent);
}
function intersection(a:Allocation,b:Allocation):number{
 return Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
}
/** GDK Broadway has no get_workarea override: its monitor workarea is
 * the monitor geometry. The WM applies its separate panel/frame constraints. */
export function initialClientPosition(position:GtkWindowPosition|undefined,width:number,height:number,monitors:readonly MonitorInfo[],activeMonitor?:string,parent?:Allocation):ClientPosition|undefined{
 if(position==='center'){
  const area=monitors.find(m=>m.id===activeMonitor)??monitors[Math.trunc(monitors.length/2)];if(!area)return;
  return {x:Math.max(area.x,area.x+half(area.width-width)),y:Math.max(area.y,area.y+half(area.height-height))};
 }
 if(position==='center-on-parent'&&parent){
  const x=parent.x+half(parent.width-width),y=parent.y+half(parent.height-height);
  const area=monitors.reduce<MonitorInfo|undefined>((best,m)=>intersection(parent,m)>(best?intersection(parent,best):0)?m:best,undefined);
  return area?{x:clamp(x,width,area.x,area.width),y:clamp(y,height,area.y,area.height)}:{x,y};
 }
 // CENTER_ON_PARENT with an unmapped parent is effectively NONE.
 return undefined;
}
