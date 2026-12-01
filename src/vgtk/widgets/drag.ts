// Local GDK-style typed drag transfer for widget rearrangement.
// Only a matching, live source in this document can complete a local move.
import type { GtkWidget } from './widget';
import type { Unsubscribe } from '../platform/types';
export interface LocalDragData { type:string; value:string }
export interface LocalDrop { data:LocalDragData; x:number; y:number }
// gtk_drag_source_set actions and gtk_drag_source_set_icon_pixbuf. The icon
// hot spot is where the pointer sits in the icon (GTK uses -2,-2 for a
// source icon).
export interface DragSourceOptions { actions?:'move'|'copy'; icon?:()=>{element:Element;x:number;y:number}|undefined }
interface ActiveDrag { source:GtkWidget; data:LocalDragData; token:string; accepted:boolean }
const active = new WeakMap<Document,ActiveDrag>();
const mime='application/x-vgtk-local-drag';
let sequence=0;
function lifetime(widget:GtkWidget,abort:AbortController,cleanup:()=>void):Unsubscribe{
	let live=true;
	const id=widget.connect('destroy',()=>release());
	function release(){if(!live)return;live=false;abort.abort();widget.disconnect(id);cleanup();}
	return release;
}
export function dragSourceSet(widget:GtkWidget,provide:()=>LocalDragData|undefined,options:DragSourceOptions={}):Unsubscribe{
	const element=widget.element,document=element.ownerDocument,abort=new AbortController();
	element.draggable=true;
	element.addEventListener('dragstart',event=>{
		if(!widget.getProperty('sensitive')||!event.dataTransfer){event.preventDefault();return;}
		const data=provide();
		if(!data||!data.type){event.preventDefault();return;}
		const token='vgtk-'+(++sequence);
		active.set(document,{source:widget,data:{...data},token,accepted:false});
		event.dataTransfer.effectAllowed=options.actions??'move';event.dataTransfer.setData(mime,token);
		const icon=options.icon?.();
		if(icon)event.dataTransfer.setDragImage(icon.element,icon.x,icon.y);
		widget.emit('drag-begin',data);
	},{signal:abort.signal});
	element.addEventListener('dragend',()=>{
		const drag=active.get(document);if(drag?.source!==widget)return;
		active.delete(document);widget.emit('drag-end',drag.accepted);
	},{signal:abort.signal});
	return lifetime(widget,abort,()=>{element.draggable=false;if(active.get(document)?.source===widget)active.delete(document);});
}
export function dragDestSet(widget:GtkWidget,types:readonly string[],drop:(value:LocalDrop)=>boolean):Unsubscribe{
	const element=widget.element,document=element.ownerDocument,abort=new AbortController();
	const match=()=>{const drag=active.get(document);return widget.getProperty('sensitive')&&drag&&types.includes(drag.data.type)?drag:undefined;};
	element.addEventListener('dragover',event=>{if(match()){event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect=event.dataTransfer.effectAllowed==='copy'?'copy':'move';element.classList.add('drop-active');}},{signal:abort.signal});
	element.addEventListener('dragleave',event=>{if(!element.contains(event.relatedTarget as Node|null))element.classList.remove('drop-active');},{signal:abort.signal});
	element.addEventListener('drop',event=>{
		element.classList.remove('drop-active');const drag=match();
		if(!drag||drag.accepted||event.dataTransfer?.getData(mime)!==drag.token)return;
		event.preventDefault();event.stopPropagation();
		const rect=element.getBoundingClientRect();
		drag.source.emit('drag-data-get',{...drag.data});
		drag.accepted=drop({data:{...drag.data},x:event.clientX-rect.left,y:event.clientY-rect.top});
	},{signal:abort.signal});
	return lifetime(widget,abort,()=>element.classList.remove('drop-active'));
}
