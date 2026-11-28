// Local GDK-style typed drag transfer for widget rearrangement.
// Only a matching, live source in this document can complete a local move.
// The external source translates GTK 3.24 gtk/gtkdragsource.c
// gtk_drag_source_set, gtk/gtkdnd.c gtk_drag_set_icon_* and gtk/gtkselection.c
// gtk_selection_data_set_uris onto an HTML5 drag, so drop targets anywhere on
// the page (xfdesktop, browser text fields) read the advertised targets.
import type { GtkWidget } from './widget';
import type { Unsubscribe } from '../platform/types';
export interface LocalDragData { type:string; value:string }
// gtk_drag_source_set actions and gtk_drag_source_set_icon_pixbuf. The icon
// hot spot is where the pointer sits in the icon (GTK uses -2,-2 for a
// source icon).
export interface DragSourceOptions { actions?:'move'|'copy'; icon?:()=>{element:Element;x:number;y:number}|undefined }
export interface LocalDrop { data:LocalDragData; x:number; y:number }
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

export type GdkDragAction='default'|'copy'|'move'|'link'|'private'|'ask';
export interface GtkTargetEntry { target:string; flags?:number; info?:number }
// A cairo surface reaches the view as a resolved image URL; width and
// height are its logical (device-independent) size.
export interface DragIconSurface { url:string; width?:number; height?:number }
interface DragIcon { url?:string; image?:HTMLImageElement; width?:number; height?:number; hotX:number; hotY:number }
const icons=new WeakMap<GdkDragContext,DragIcon>();
const siteIcons=new WeakMap<GtkWidget,{name:string;url?:string}>();
// GTK_ICON_SIZE_DND
const dndIconSize=32;

export class GtkSelectionData {
	private value?:{type:string;data:string};
	constructor(readonly target:string){}
	set(type:string,data:string):void{this.value={type,data};}
	getData():string|undefined{return this.value?.data;}
	getDataType():string|undefined{return this.value?.type;}
	// Each URI is followed by CRLF and the list must convert to ASCII;
	// any other target is refused.
	setUris(uris:readonly string[]):boolean{
		if(this.target!=='text/uri-list')return false;
		const list=uris.map(uri=>uri+'\r\n').join('');
		if(/[^\x00-\x7f]/.test(list))return false;
		this.set('text/uri-list',list);
		return true;
	}
	// gtk_selection_data_set_text accepts the UTF-8 text targets only.
	setText(text:string):boolean{
		if(!['text/plain','text/plain;charset=utf-8','UTF8_STRING','TEXT','STRING'].includes(this.target))return false;
		this.set(this.target,text);
		return true;
	}
}

export class GdkDragContext {
	selectedAction?:GdkDragAction;
	constructor(readonly source:GtkWidget,readonly targets:readonly string[],readonly actions:readonly GdkDragAction[]){}
	listTargets():string[]{return [...this.targets];}
	getActions():GdkDragAction[]{return [...this.actions];}
	getSelectedAction():GdkDragAction|undefined{return this.selectedAction;}
	getSourceWidget():GtkWidget{return this.source;}
}

// gtk_drag_set_icon_surface: an unoffset surface puts its top left corner
// at the pointer.
export function dragSetIconSurface(context:GdkDragContext,surface:DragIconSurface|HTMLImageElement):void{
	if(typeof HTMLImageElement!=='undefined'&&surface instanceof HTMLImageElement)icons.set(context,{image:surface,hotX:0,hotY:0});
	else{const {url,width,height}=surface as DragIconSurface;icons.set(context,{url,width,height,hotX:0,hotY:0});}
}
// gtk_drag_set_icon_name draws the icon at GTK_ICON_SIZE_DND. Icon lookup
// runs in the worker, so the caller passes the resolved URL; without one
// the drag shows no icon.
export function dragSetIconName(context:GdkDragContext,_iconName:string,hotX:number,hotY:number,url?:string):void{
	icons.set(context,{url,width:dndIconSize,height:dndIconSize,hotX,hotY});
}
export function dragSetIconDefault(context:GdkDragContext,url?:string):void{dragSetIconName(context,'text-x-generic',-2,-2,url);}
// gtk_drag_source_set_icon_name: the icon used when no drag-begin handler
// sets one.
export function dragSourceSetIconName(widget:GtkWidget,iconName:string,url?:string):void{siteIcons.set(widget,{name:iconName,url});}

function effectAllowed(actions:readonly GdkDragAction[]):DataTransfer['effectAllowed']{
	const copy=actions.includes('copy'),move=actions.includes('move'),link=actions.includes('link');
	if(copy&&move&&link)return 'all';
	if(copy&&move)return 'copyMove';
	if(copy&&link)return 'copyLink';
	if(move&&link)return 'linkMove';
	return copy?'copy':move?'move':link?'link':'none';
}

// setDragImage snapshots a rendered element synchronously, so the sized icon
// is mounted off screen for the dragstart task only. An image URL that this
// document already shows is completely available at once.
function applyIcon(context:GdkDragContext,transfer:DataTransfer,document:Document):void{
	let icon=icons.get(context);
	if(!icon){
		const site=siteIcons.get(context.source);
		icon={url:site?.url,width:dndIconSize,height:dndIconSize,hotX:site?0:-2,hotY:site?0:-2};
	}
	if(icon.image){transfer.setDragImage(icon.image,icon.hotX,icon.hotY);return;}
	const node=document.createElement(icon.url?'img':'div');
	if(icon.url)Object.assign(node,{alt:'',src:icon.url});
	Object.assign(node.style,{position:'fixed',left:'-10000px',top:'0',pointerEvents:'none',
		width:icon.width!==undefined?icon.width+'px':'',height:icon.height!==undefined?icon.height+'px':''});
	(document.body??document.documentElement).append(node);
	transfer.setDragImage(node,icon.hotX,icon.hotY);
	setTimeout(()=>node.remove(),0);
}

// A nested draggable (a tree view column header) owns its own drag.
function ownsDrag(element:HTMLElement,target:EventTarget|null):boolean{
	const node=target as Element|null;
	return typeof node?.closest!=='function'||node.closest('[draggable="true"]')===element;
}

function externalSource(widget:GtkWidget,targets:readonly (GtkTargetEntry|string)[],actions:readonly GdkDragAction[]):Unsubscribe{
	const element=widget.element,abort=new AbortController();
	const entries=targets.map(target=>typeof target==='string'?{target,info:0}:target);
	let context:GdkDragContext|undefined;
	element.draggable=true;
	element.addEventListener('dragstart',event=>{
		if(!ownsDrag(element,event.target))return;
		const transfer=event.dataTransfer;
		if(!widget.getProperty('sensitive')||!transfer||!entries.length){event.preventDefault();return;}
		// Drop the browser's own image or text payload for the pressed node.
		transfer.clearData();
		const drag=new GdkDragContext(widget,entries.map(entry=>entry.target),actions);
		context=drag;
		widget.emit('drag-begin',drag);
		// GTK asks for one target when the drop site requests it; an HTML5
		// drag needs every payload before dragstart returns.
		const time=Math.trunc(event.timeStamp);
		let uris:string|undefined;
		for(const entry of entries){
			const selection=new GtkSelectionData(entry.target);
			widget.emit('drag-data-get',drag,selection,entry.info??0,time);
			const data=selection.getData();
			if(data===undefined)continue;
			transfer.setData(entry.target,data);
			if(entry.target==='text/uri-list')uris=data;
		}
		// Page drop targets outside vgtk (text fields, the address bar) only
		// read text/plain; GTK drop sites ask for the advertised targets.
		if(uris!==undefined&&!entries.some(entry=>entry.target==='text/plain'))transfer.setData('text/plain',uris.replace(/\r\n$/,'').replaceAll('\r\n','\n'));
		transfer.effectAllowed=effectAllowed(actions);
		applyIcon(drag,transfer,element.ownerDocument);
	},{signal:abort.signal});
	element.addEventListener('dragend',event=>{
		const drag=context;
		if(!drag||!ownsDrag(element,event.target))return;
		context=undefined;
		const effect=event.dataTransfer?.dropEffect;
		drag.selectedAction=effect==='copy'||effect==='move'||effect==='link'?effect:undefined;
		// The DOM does not say whether the user cancelled or nothing accepted.
		if(!drag.selectedAction)widget.emit('drag-failed',drag,'error');
		else if(drag.selectedAction==='move')widget.emit('drag-data-delete',drag);
		widget.emit('drag-end',drag);
	},{signal:abort.signal});
	return lifetime(widget,abort,()=>{element.draggable=false;context=undefined;});
}

function localSource(widget:GtkWidget,provide:()=>LocalDragData|undefined,options:DragSourceOptions):Unsubscribe{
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

// With a provider this is the local typed move; with a target list it is
// gtk_drag_source_set. The browser starts drags from the primary button only,
// which is GDK_BUTTON1_MASK.
export function dragSourceSet(widget:GtkWidget,provide:()=>LocalDragData|undefined,options?:DragSourceOptions):Unsubscribe;
export function dragSourceSet(widget:GtkWidget,targets:readonly (GtkTargetEntry|string)[],actions:readonly GdkDragAction[]):Unsubscribe;
export function dragSourceSet(widget:GtkWidget,source:(()=>LocalDragData|undefined)|readonly (GtkTargetEntry|string)[],actions:readonly GdkDragAction[]|DragSourceOptions=[]):Unsubscribe{
	return typeof source==='function'?localSource(widget,source,Array.isArray(actions)?{}:actions as DragSourceOptions):externalSource(widget,source,actions as readonly GdkDragAction[]);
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
