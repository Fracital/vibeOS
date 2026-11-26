import type {Allocation,MonitorInfo} from '../display';
type RectSource={getBoundingClientRect():Pick<DOMRect,'x'|'y'|'width'|'height'>;isConnected:boolean};
function mappedRect(source:RectSource|undefined):Allocation|undefined{
 if(!source?.isConnected)return;
 const {x,y,width,height}=source.getBoundingClientRect();
 if(width>0&&height>0)return {x,y,width,height};
}
// A non-window parent uses the actual mounted full-monitor desktop holder.
// Never center on the icon workarea or the hidden controller root.
export function desktopParentAllocation(root:RectSource,mounts:ReadonlyMap<string,RectSource>|undefined,monitors:readonly MonitorInfo[],active?:string):Allocation|undefined{
 const rect=mappedRect(root);
 if(rect)return rect;
 if(!mounts?.size)return;
 const id=active&&mounts.has(active)?active:mounts.keys().next().value;
 if(!id)return;
 const holder=mappedRect(mounts.get(id));
 if(!holder)return;
 const monitor=monitors.find(m=>m.id===id);
 return monitor?{x:monitor.x,y:monitor.y,width:monitor.width,height:monitor.height}:holder;
}
