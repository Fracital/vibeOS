// GTK gtk/gtknotebook.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// GTK+ is LGPL-2.1-or-later (src/vgtk/GTK.LICENSE).
// Insertion, page identity, switch_page, reorder, real_remove, tab-pos,
// scrollable arrows, action widgets and tab drag and drop.
// Tab labels may contain interactive widgets; a tab is not an HTML button.
// The tab DND runs on pointer events with the pointer captured by the tab
// (the GTK pointer grab) and feeds drag.ts drop targets through synthetic
// DragEvents, so GTK_NOTEBOOK_TAB destinations made with dragDestSet see
// the drop as they would a native one.
// Skipped: the popup menu (gtk_notebook_popup_enable, menu labels), focus
// chain handling (gtk_notebook_focus, focus_tabs_move), show-border's frame class, RTL tab reversal
// (update_node_ordering), the secondary steppers (theme style properties
// default to FALSE), the reorder animation drag window (tabs move in
// place instead), scroll_notebook_timer while reordering over the arrows.
// gtknotebook.c has no scroll-event handler, so the strip does not react
// to the wheel itself (xfce4-terminal connects its own).
import { GObject } from '../object';
import type { GtkWidget, WidgetProperties } from './widget';
import { GtkContainer } from './container';
import { GtkLabel } from './label';
import { GtkSettings } from './settings';
import { paintPixbuf, clearPixbuf } from '../theme/pixbufPaint';
import { dragSourceSet } from './drag';
import type { Unsubscribe } from '../platform/types';

export type NotebookTabPos = 'left' | 'right' | 'top' | 'bottom';
export type PackType = 'start' | 'end';
// GtkPositionType enum order
const positionNames:NotebookTabPos[]=['left','right','top','bottom'];
function tabPosition(value:unknown):NotebookTabPos{
	if(typeof value==='number')return positionNames[value]??'top';
	return positionNames.includes(value as NotebookTabPos)?value as NotebookTabPos:'top';
}
// gtknotebook.c timeouts and DND_THRESHOLD_MULTIPLIER
const TIMEOUT_INITIAL=500,TIMEOUT_REPEAT=50,TIMEOUT_EXPAND=500,DND_THRESHOLD_MULTIPLIER=4;
export const GTK_NOTEBOOK_TAB='GTK_NOTEBOOK_TAB';

interface NotebookTab {
	child:GtkWidget; label:GtkWidget; element:HTMLElement;
	reorderable:boolean; detachable:boolean; visibleSignal:number;
}
interface TabPress {record:NotebookTab;pointer:number;startX:number;startY:number;startIndex:number;active:boolean;detach?:TabDetach}
interface TabDetach {icon:HTMLElement;over?:Element;data:DataTransfer|FakeDataTransfer;source:DragAdapter;keys:AbortController;dropped:boolean;ended:boolean}
// gtk_drag_get_source_widget and the GTK_NOTEBOOK_TAB selection data
// (a GtkWidget pointer) of the drag in progress, per document
interface ActiveTabDrag {notebook:GtkNotebook;child:GtkWidget;token:string;data:DataTransfer|FakeDataTransfer}
const activeTabDrags=new WeakMap<Document,ActiveTabDrag>();
const notebookElements=new WeakMap<Element,GtkNotebook>();
let tokenSequence=0;

// gtk_selection_data_get_data for GTK_NOTEBOOK_TAB: drop.data.value of a
// tab drag names the page widget being dragged, in the same document
export function notebookTabDragPage(value:string,document:Document=globalThis.document):GtkWidget|undefined{
	const drag=activeTabDrags.get(document);
	return drag&&drag.token===value?drag.child:undefined;
}
export function notebookTabDragSource(value:string,document:Document=globalThis.document):GtkNotebook|undefined{
	const drag=activeTabDrags.get(document);
	return drag&&drag.token===value?drag.notebook:undefined;
}

// a stand-in DataTransfer where the constructor is missing
class FakeDataTransfer {
	dropEffect='none';effectAllowed='all';
	private readonly store=new Map<string,string>();
	setData(type:string,value:string):void{this.store.set(type,value);}
	getData(type:string):string{return this.store.get(type)??'';}
	get types():string[]{return [...this.store.keys()];}
}
// drag.ts dragSourceSet takes a GtkWidget; the notebook, not a tab
// label, is the GTK drag source, but its element must not turn draggable
interface DragAdapter extends GObject {element:HTMLElement}
function dragEvent(document:Document,type:string,x:number,y:number,data:DataTransfer|FakeDataTransfer,related?:Element|null):Event{
	const view=document.defaultView as (Window&{DragEvent?:typeof DragEvent})|null;
	try{
		if(view?.DragEvent&&data instanceof (view as unknown as {DataTransfer:typeof DataTransfer}).DataTransfer)
			return new view.DragEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,dataTransfer:data,relatedTarget:related??null});
	}catch{}
	const event=new Event(type,{bubbles:true,cancelable:true});
	Object.defineProperties(event,{clientX:{value:x},clientY:{value:y},dataTransfer:{value:data},relatedTarget:{value:related??null}});
	return event;
}
function newDataTransfer(document:Document):DataTransfer|FakeDataTransfer{
	const ctor=(document.defaultView as unknown as {DataTransfer?:typeof DataTransfer}|null)?.DataTransfer;
	try{if(ctor)return new ctor();}catch{}
	return new FakeDataTransfer();
}

export class GtkNotebook extends GtkContainer {
	private readonly tabs: HTMLElement;
	private readonly tabStrip:HTMLElement;
	private readonly pages: HTMLElement;
	private readonly records:NotebookTab[]=[];
	private selected?:GtkWidget;
	private syncingPage=false;
	private destroying=false;
	private removeInDetach=false;
	private drag?:TabPress;
	private readonly actionWidgets:{start?:GtkWidget;end?:GtkWidget}={};
	private arrows?:[HTMLElement,HTMLElement];
	private arrowTimer?:ReturnType<typeof setTimeout>;
	private firstTab=0;
	private switchTab?:{record:NotebookTab;timer:ReturnType<typeof setTimeout>};
	private dragAdapter?:{adapter:DragAdapter;release:Unsubscribe;endSignal:number};
	private readonly layoutObserver:ResizeObserver;
	private readonly listeners=new AbortController();
	constructor(properties: WidgetProperties = {}) {
		super({page: -1, 'show-tabs': true, 'show-border': true, 'tab-pos':'top', scrollable:false, 'group-name':undefined, ...properties}, 'notebook');
		this.element.style.display='flex';this.element.style.flexDirection='column';
		this.element.style.minHeight='0';this.element.style.minWidth='0';this.element.style.boxSizing='border-box';
		this.tabs = document.createElement('div'); this.tabs.className = 'g-header top';
		this.tabs.style.minWidth='0';this.tabs.style.overflow='hidden';this.tabs.style.boxSizing='border-box';
		this.tabStrip=document.createElement('div');this.tabStrip.className='g-tabs';this.tabStrip.style.display='flex';this.tabStrip.style.minWidth='0';this.tabStrip.style.overflow='hidden';this.tabs.append(this.tabStrip);
		this.tabs.style.flex='0 0 auto'; this.tabs.setAttribute('role','tablist');
		this.pages = document.createElement('div'); this.pages.className = 'g-stack';
		this.pages.addEventListener('focusin',event=>this.trackPageFocus(event));
		// gtk_notebook_measure_stack includes visible, unmapped pages.
		this.pages.style.display = 'grid';
		this.pages.style.gridTemplateAreas = '"page"';
		this.pages.style.gridTemplateRows='minmax(0,1fr)';
		this.pages.style.gridTemplateColumns='minmax(0,1fr)';
		this.pages.style.flex='1 1 auto';this.pages.style.minHeight='0';this.pages.style.minWidth='0';this.pages.style.overflowX='hidden';this.pages.style.overflowY='auto';
		this.element.append(this.tabs,this.pages);
		notebookElements.set(this.element,this);
		// switch-page is G_SIGNAL_RUN_LAST: handlers see the old page
		this.setDefaultHandler('switch-page',(_n,child:GtkWidget)=>this.realSwitchPage(child));
		this.layoutObserver=new ResizeObserver(()=>this.updateArrows());
		this.layoutObserver.observe(this.tabs);this.layoutObserver.observe(this.tabStrip);
		this.installDragDest();
		this.updateTabPos();
		this.update();
	}
	protected override childHost(): HTMLElement { return this.pages; }
	private record(child:GtkWidget):NotebookTab|undefined{return this.records.find(record=>record.child===child);}
	private labelWidget(label:GtkWidget|string):GtkWidget{
		const widget=typeof label==='string'?new GtkLabel({label,visible:true}):label;
		if(widget.parent||widget===this)throw Error('Notebook tab label already has a parent');
		return widget;
	}
	private interactive(event:Event,tab:HTMLElement):boolean{
		const target=event.target;
		return target instanceof Element&&target!==tab&&Boolean(target.closest('button,input,select,textarea,a,[role=button],[contenteditable=true]'));
	}
	private visible(child:GtkWidget):boolean{return child.getProperty<boolean>('visible');}
	private nextVisible(index:number):GtkWidget|undefined{
		return this.children.slice(index+1).find(child=>this.visible(child))??this.children.slice(0,index).reverse().find(child=>this.visible(child));
	}
	private horizontal():boolean{const pos=this.getTabPos();return pos==='top'||pos==='bottom';}
	private syncPage():void{
		this.syncingPage=true;
		try{this.setProperty('page',this.selected?this.pageNum(this.selected):-1);}finally{this.syncingPage=false;}
	}
	// gtk_notebook_switch_page; selecting nothing (no visible page left)
	// and the current page itself only resync the page property
	private select(child:GtkWidget|undefined):void{
		if(!child||child===this.selected||this.destroying){
			if(this.destroying&&child)this.selected=child;
			else if(!child)this.selected=undefined;
			this.syncPage();this.update();return;
		}
		this.emit('switch-page',child,this.pageNum(child));
	}
	// gtk_notebook_real_switch_page
	// GtkNotebookPage.last_focus_child, kept from focus-in inside each page
	private readonly lastFocus=new WeakMap<GtkWidget,HTMLElement>();
	private trackPageFocus(event:FocusEvent):void{
		const node=event.target as HTMLElement|null;
		if(!node||typeof node.focus!=='function')return;
		const page=this.children.find(c=>c.element.contains(node));
		if(page)this.lastFocus.set(page,node);
	}
	private realSwitchPage(child:GtkWidget):void{
		if(this.selected===child||!this.visible(child)||this.pageNum(child)<0)return;
		// gtk_notebook_real_switch_page: focus on the previous page moves to
		// the new page's last focus child, else its first focusable widget,
		// else the notebook. A hidden page otherwise drops DOM focus on the
		// body and keys go nowhere (xfce4-terminal Tabs > Previous Tab).
		const focus=this.element.ownerDocument.activeElement;
		const hadFocus=!!this.selected&&!!focus&&this.selected.element.contains(focus);
		this.selected=child;
		this.syncPage();this.update();this.updateArrows();
		if(!hadFocus)return;
		const last=this.lastFocus.get(child);
		const focusable=(e:HTMLElement)=>/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.tagName)?!e.hasAttribute('disabled'):(e.getAttribute('tabindex')??'-1')!=='-1';
		const target=last?.isConnected&&child.element.contains(last)?last
			:[child.element,...child.element.querySelectorAll<HTMLElement>('*')].find(focusable);
		(target??this.element).focus({preventScroll:true});
	}
	private makeTab(child:GtkWidget,label:GtkWidget):NotebookTab{
		const tab=document.createElement('div');tab.className='g-tab';tab.setAttribute('role','tab');tab.tabIndex=-1;
		Object.assign(tab.style,{display:'flex',alignItems:'center',justifyContent:'center',flexShrink:'0',whiteSpace:'nowrap'});
		label.parent=this;tab.append(label.element);label.showAll();
		const record:NotebookTab={child,label,element:tab,reorderable:false,detachable:false,visibleSignal:0};
		tab.addEventListener('click',event=>{
			if(!this.interactive(event,tab)&&!this.drag?.active)this.setCurrentPage(this.pageNum(child));
		});
		tab.addEventListener('keydown',event=>{
			if(event.target!==tab||this.interactive(event,tab))return;
			const visible=this.records.filter(r=>this.visible(r.child));
			let index=visible.indexOf(record);
			const next=this.horizontal()?'ArrowRight':'ArrowDown',prev=this.horizontal()?'ArrowLeft':'ArrowUp';
			if(event.key===next)index=(index+1)%visible.length;
			else if(event.key===prev)index=(index+visible.length-1)%visible.length;
			else if(event.key==='Home')index=0;
			else if(event.key==='End')index=visible.length-1;
			else if(event.key===' '||event.key==='Enter'){this.setCurrentPage(this.pageNum(child));event.preventDefault();return;}
			else return;
			if(visible[index]){this.setCurrentPage(this.pageNum(visible[index].child));visible[index].element.focus();event.preventDefault();}
		});
		// gtk_notebook_button_press switches the active tab immediately on press
		// and saves the press of a reorderable or detachable tab to begin a drag.
		tab.addEventListener('pointerdown',event=>{
			if(event.button!==0||this.interactive(event,tab))return;
			this.setCurrentPage(this.pageNum(child));
			if(record.reorderable||record.detachable)this.drag={record,pointer:event.pointerId,startX:event.clientX,startY:event.clientY,startIndex:this.records.indexOf(record),active:false};
		});
		tab.addEventListener('pointermove',event=>this.motionNotify(record,event));
		const finish=(event:PointerEvent)=>{
			const drag=this.drag;if(drag?.record!==record||drag.pointer!==event.pointerId)return;
			if(drag.detach){if(event.type==='pointerup')this.detachDrop(drag,event);else this.detachEnd(drag,false,event);return;}
			// gtk_notebook_stop_reorder: one page-reordered for the whole drag
			if(drag.active){
				const index=this.records.indexOf(record);
				if(index!==drag.startIndex)this.emit('page-reordered',child,index);
			}
			// Keep the active flag until the synthetic click from this pointerup.
			if(drag.active){event.preventDefault();setTimeout(()=>{if(this.drag===drag)this.drag=undefined;},0);}
			else this.drag=undefined;
		};
		tab.addEventListener('pointerup',finish);tab.addEventListener('pointercancel',finish);tab.addEventListener('lostpointercapture',finish);
		record.visibleSignal=child.connect('notify::visible',()=>{
			if(this.selected===child&&!this.visible(child))this.select(this.nextVisible(this.pageNum(child)));
			else if(!this.selected&&this.visible(child))this.select(child);
			else this.update();
		});
		return record;
	}
	// gtk_notebook_motion_notify for the pressed tab
	private motionNotify(record:NotebookTab,event:PointerEvent):void{
		const drag=this.drag;
		if(!drag||drag.record!==record||event.pointerId!==drag.pointer)return;
		if(drag.detach){this.detachMotion(drag,event);event.preventDefault();return;}
		const threshold=Number(GtkSettings.getDefault().getProperty('gtk-dnd-drag-threshold')??8);
		if(record.detachable&&this.checkThreshold(event.clientX,event.clientY,threshold)){this.detachBegin(drag,event);event.preventDefault();return;}
		if(!drag.active){
			if(Math.abs(event.clientX-drag.startX)+Math.abs(event.clientY-drag.startY)<threshold)return;
			drag.active=true;record.element.setPointerCapture(event.pointerId);this.setCurrentPage(this.pageNum(record.child));
		}
		if(!record.reorderable)return;
		const position=this.dropPosition(event.clientX,event.clientY,record);
		this.moveRecord(record,position>this.records.indexOf(record)?position-1:position);
		event.preventDefault();
	}
	// check_threshold: outside the header by gtk-dnd-drag-threshold * 4
	private checkThreshold(x:number,y:number,threshold:number):boolean{
		const r=this.tabs.getBoundingClientRect(),t=threshold*DND_THRESHOLD_MULTIPLIER;
		return x<r.left-t||x>r.right+t||y<r.top-t||y>r.bottom+t;
	}
	// get_drop_position: the first other visible tab whose middle lies
	// after the pointer, as an index into the current order
	dropPosition(x:number,y:number,skip?:NotebookTab):number{
		const horizontal=this.horizontal();
		let last=-1;
		for(const [i,r] of this.records.entries()){
			if(r===skip||!this.visible(r.child)||!r.label.element.isConnected||r.element.style.display==='none')continue;
			const rect=r.element.getBoundingClientRect();
			if(horizontal?rect.left+rect.width/2>x:rect.top+rect.height/2>y)return i;
			last=i+1;
		}
		return last<0?this.records.length:last;
	}
	private moveRecord(record:NotebookTab,position:number):void{
		const index=this.records.indexOf(record);
		position=Math.max(0,Math.min(this.records.length-1,position));
		if(index<0||index===position)return;
		this.records.splice(index,1);this.records.splice(position,0,record);
		this.children.splice(index,1);this.children.splice(position,0,record.child);
		// the moved tab stays in place in the DOM and its neighbours move
		// around it, so a tab holding the pointer capture keeps it
		let before:Element=record.element;
		for(let i=position-1;i>=0;i--){this.tabStrip.insertBefore(this.records[i].element,before);before=this.records[i].element;}
		let after:Element=record.element;
		for(let i=position+1;i<this.records.length;i++){this.tabStrip.insertBefore(this.records[i].element,after.nextSibling);after=this.records[i].element;}
		const next=this.records[position+1];
		this.pages.insertBefore(record.child.element,next?.child.element??null);
		this.syncPage();this.queueResize();
	}
	// gtk_notebook_drag_begin: the tab label becomes the drag icon
	private detachBegin(drag:TabPress,event:PointerEvent):void{
		const record=drag.record,document=this.element.ownerDocument;
		// the reorder only applies at gtk_notebook_stop_reorder, which a
		// DRAG_OPERATION_DETACH skips
		this.moveRecord(record,drag.startIndex);
		if(!record.element.hasPointerCapture?.(event.pointerId))record.element.setPointerCapture(event.pointerId);
		drag.active=true;
		this.setCurrentPage(this.pageNum(record.child));
		const icon=document.createElement('div');
		icon.className='g-window background popup vgtk-notebook-dnd';
		const rect=record.element.getBoundingClientRect();
		Object.assign(icon.style,{position:'fixed',zIndex:'10001',pointerEvents:'none',left:event.clientX+2+'px',top:event.clientY+2+'px',width:rect.width+'px',height:rect.height+'px',display:'flex',alignItems:'center'});
		icon.append(record.label.element);
		document.body.append(icon);
		const adapter=this.ensureDragAdapter();
		const data=newDataTransfer(document);
		const token='vgtk-notebook-tab-'+(++tokenSequence);
		activeTabDrags.set(document,{notebook:this,child:record.child,token,data});
		this.dragToken=token;
		adapter.element.dispatchEvent(dragEvent(document,'dragstart',event.clientX,event.clientY,data));
		const keys=new AbortController();
		document.addEventListener('keydown',key=>{if(key.key==='Escape'&&this.drag===drag){key.preventDefault();key.stopPropagation();this.cancelTabDrag();}},{capture:true,signal:keys.signal});
		drag.detach={icon,data,source:adapter,keys,dropped:false,ended:false};
		this.emit('drag-begin',record.child);
		this.detachMotion(drag,event);
	}
	private dragToken='';
	private adapterAccepted=false;
	private ensureDragAdapter():DragAdapter{
		if(this.dragAdapter)return this.dragAdapter.adapter;
		const adapter=Object.assign(new GObject({sensitive:true}),{element:this.element.ownerDocument.createElement('div')}) as DragAdapter;
		const release=dragSourceSet(adapter as unknown as GtkWidget,()=>({type:GTK_NOTEBOOK_TAB,value:this.dragToken}));
		const endSignal=adapter.connect('drag-end',(_a,accepted:boolean)=>{this.adapterAccepted=accepted;});
		this.dragAdapter={adapter,release,endSignal};
		return adapter;
	}
	private elementAt(x:number,y:number):Element|null{return this.element.ownerDocument.elementFromPoint(x,y);}
	// the X drag protocol's motion: dragleave, dragenter, dragover
	private detachMotion(drag:TabPress,event:PointerEvent):void{
		const detach=drag.detach!;const document=this.element.ownerDocument;
		detach.icon.style.left=event.clientX+2+'px';detach.icon.style.top=event.clientY+2+'px';
		const over=this.elementAt(event.clientX,event.clientY);
		if(over!==detach.over){
			detach.over?.dispatchEvent(dragEvent(document,'dragleave',event.clientX,event.clientY,detach.data,over));
			over?.dispatchEvent(dragEvent(document,'dragenter',event.clientX,event.clientY,detach.data,detach.over));
			detach.over=over??undefined;
		}
		over?.dispatchEvent(dragEvent(document,'dragover',event.clientX,event.clientY,detach.data));
	}
	// gtk_drag_drop: the destination under the pointer gets drag-drop if
	// it accepted the last motion
	private detachDrop(drag:TabPress,event:PointerEvent):void{
		const detach=drag.detach!;const document=this.element.ownerDocument;
		const over=this.elementAt(event.clientX,event.clientY);
		let accepted=false;
		if(over){
			const motion=dragEvent(document,'dragover',event.clientX,event.clientY,detach.data);
			over.dispatchEvent(motion);
			if(motion.defaultPrevented){
				// put the label back before any destination moves the page
				this.restoreLabel(drag.record,detach);
				const drop=dragEvent(document,'drop',event.clientX,event.clientY,detach.data);
				over.dispatchEvent(drop);
				accepted=drop.defaultPrevented;
			}
		}
		this.detachEnd(drag,accepted,event);
	}
	private restoreLabel(record:NotebookTab,detach:TabDetach):void{
		if(record.label.element.parentElement===detach.icon&&record.label.parent===this)record.element.append(record.label.element);
	}
	// gtk_notebook_drag_end and gtk_notebook_drag_failed
	private detachEnd(drag:TabPress,dropped:boolean,event:PointerEvent):void{
		const detach=drag.detach!;const document=this.element.ownerDocument;
		if(detach.ended)return;
		detach.ended=true;detach.keys.abort();
		if(this.drag===drag)this.drag=undefined;
		this.restoreLabel(drag.record,detach);
		detach.icon.remove();
		detach.over?.dispatchEvent(dragEvent(document,'dragleave',event.clientX,event.clientY,detach.data,null));
		this.adapterAccepted=false;
		detach.source.element.dispatchEvent(dragEvent(document,'dragend',event.clientX,event.clientY,detach.data));
		activeTabDrags.delete(document);
		const child=drag.record.child,ours=this.pageNum(child)>=0;
		const cancelled=event.type==='pointercancel'||event.type==='keydown';
		const success=dropped||detach.dropped||this.adapterAccepted;
		this.emit('drag-end',child);
		if(!success&&!cancelled&&ours){
			// GTK_DRAG_RESULT_NO_TARGET (and a root window drop): the
			// pointer position in root coordinates, the page viewport here
			const dest=this.emit('create-window',child,event.clientX,event.clientY);
			if(dest instanceof GtkNotebook)doDetachTab(this,dest,child,undefined);
		}else if(ours)this.setCurrentPage(this.pageNum(child));
	}
	// Escape during a tab drag is GTK_DRAG_RESULT_USER_CANCELLED
	cancelTabDrag():void{
		const drag=this.drag;if(!drag?.detach)return;
		this.detachEnd(drag,false,{type:'keydown',clientX:0,clientY:0} as unknown as PointerEvent);
	}
	// gtk_drag_dest_set (dst_notebook_targets) with drag_motion, drag_leave,
	// drag_drop and drag_data_received
	private installDragDest():void{
		const signal=this.listeners.signal,document=this.element.ownerDocument;
		const accept=(event:Event)=>{
			const drag=activeTabDrags.get(document),data=(event as DragEvent).dataTransfer;
			if(!drag||data!==drag.data||event.defaultPrevented)return undefined;
			const group=this.getGroupName();
			if(!group||group!==drag.notebook.getGroupName())return undefined;
			if(drag.child.element.contains(this.element))return undefined;
			return drag;
		};
		this.element.addEventListener('dragover',event=>{
			const drag=accept(event);if(!drag)return;
			event.preventDefault();
			const e=event as DragEvent;
			// over a tab, TIMEOUT_EXPAND switches to it
			const record=this.records.find(r=>r.element.contains(e.target as Node));
			if(record!==this.switchTab?.record)this.removeSwitchTabTimer();
			if(record&&!this.switchTab){
				const timer=setTimeout(()=>{this.switchTab=undefined;this.setCurrentPage(this.pageNum(record.child));},TIMEOUT_EXPAND);
				this.switchTab={record,timer};
			}
		},{signal});
		this.element.addEventListener('dragleave',event=>{
			if(!this.element.contains((event as DragEvent).relatedTarget as Node|null))this.removeSwitchTabTimer();
		},{signal});
		this.element.addEventListener('drop',event=>{
			const drag=accept(event);if(!drag)return;
			event.preventDefault();event.stopPropagation();
			this.removeSwitchTabTimer();
			const e=event as DragEvent,source=drag.notebook;
			if(source.drag?.detach)source.drag.detach.dropped=true;
			doDetachTab(source,this,drag.child,{x:e.clientX,y:e.clientY});
		},{signal});
	}
	private removeSwitchTabTimer():void{if(this.switchTab){clearTimeout(this.switchTab.timer);this.switchTab=undefined;}}
	appendPage(child: GtkWidget, label: GtkWidget | string): number {return this.insertPage(child,label,-1);}
	prependPage(child:GtkWidget,label:GtkWidget|string):number{return this.insertPage(child,label,0);}
	// gtk_notebook_real_insert_page
	insertPage(child:GtkWidget,label:GtkWidget|string,position:number):number{
		const widget=this.labelWidget(label);
		if(widget===child)throw Error('Notebook page cannot be its own tab label');
		position=position<0||position>this.children.length?this.children.length:Math.trunc(position);
		super.add(child);
		this.children.splice(this.children.length-1,1);this.children.splice(position,0,child);
		const record=this.makeTab(child,widget);
		this.records.splice(position,0,record);
		this.tabStrip.insertBefore(record.element,this.records[position+1]?.element??this.arrows?.[1]??null);
		this.pages.insertBefore(child.element,this.pages.children[position]??null);
		this.emit('page-added',child,position);
		if(!this.selected&&this.visible(child))this.select(child);
		else this.select(this.selected);
		this.updateArrows();
		// the page-added handler might have reordered the pages
		return this.pageNum(child);
	}
	getCurrentPage():number{return this.selected?this.pageNum(this.selected):-1;}
	getNPages():number{return this.children.length;}
	getNthPage(index:number):GtkWidget|undefined{return this.children[index<0?this.children.length-1:index];}
	pageNum(child:GtkWidget):number{return this.children.indexOf(child);}
	setCurrentPage(index:number):void {
		const child=this.getNthPage(index);
		if(child&&this.visible(child))this.select(child);
	}
	// gtk_notebook_next_page / gtk_notebook_prev_page: no wrap
	nextPage():void{const n=this.getCurrentPage();const next=this.children.slice(n+1).find(c=>this.visible(c));if(next)this.select(next);}
	prevPage():void{const n=this.getCurrentPage();if(n<=0)return;const prev=this.children.slice(0,n).reverse().find(c=>this.visible(c));if(prev)this.select(prev);}
	setTabReorderable(child:GtkWidget,reorderable:boolean):void{
		const record=this.record(child);if(!record)return;
		record.reorderable=Boolean(reorderable);record.element.toggleAttribute('data-reorderable',record.reorderable);
	}
	getTabReorderable(child:GtkWidget):boolean{return this.record(child)?.reorderable??false;}
	// gtk_notebook_set_tab_detachable: drags to notebooks of the same group
	setTabDetachable(child:GtkWidget,detachable:boolean):void{
		const record=this.record(child);if(!record)return;
		record.detachable=Boolean(detachable);record.element.toggleAttribute('data-detachable',record.detachable);
	}
	getTabDetachable(child:GtkWidget):boolean{return this.record(child)?.detachable??false;}
	// the tab-expand and tab-fill child properties: an expanding tab takes an
	// equal share of the strip's spare space (gtk_notebook_pages_allocate),
	// and a filling one gives all of it to its label instead of centring it
	setTabExpand(child:GtkWidget,expand:boolean):void{
		const record=this.record(child);if(!record)return;
		record.element.style.flexGrow=expand?'1':'';
		record.element.style.flexShrink=expand?'1':'0';
		record.element.style.minWidth=expand?'0':'';
		record.element.style.overflow=expand?'hidden':'';
	}
	setTabFill(child:GtkWidget,fill:boolean):void{
		const record=this.record(child);if(!record)return;
		Object.assign(record.element.style,{display:'flex',alignItems:'center',justifyContent:fill?'':'center'});
		record.label.element.style.flexGrow=fill?'1':'';
		record.label.element.style.minWidth=fill?'0':'';
	}
	setGroupName(name:string|null|undefined):void{this.setProperty('group-name',name??undefined);}
	getGroupName():string|undefined{return this.getProperty<string|undefined>('group-name')||undefined;}
	setTabPos(pos:NotebookTabPos):void{this.setProperty('tab-pos',pos);}
	getTabPos():NotebookTabPos{return tabPosition(this.getProperty('tab-pos'));}
	setScrollable(value:boolean):void{this.setProperty('scrollable',Boolean(value));}
	getScrollable():boolean{return Boolean(this.getProperty('scrollable'));}
	setShowTabs(value:boolean):void{this.setProperty('show-tabs',Boolean(value));}
	getShowTabs():boolean{return Boolean(this.getProperty('show-tabs'));}
	getTabLabel(child:GtkWidget):GtkWidget|undefined{return this.record(child)?.label;}
	setTabLabel(child:GtkWidget,label:GtkWidget|string):void{
		const record=this.record(child);if(!record||record.label===label)return;
		const widget=this.labelWidget(label);if(widget===child)throw Error('Notebook page cannot be its own tab label');
		record.label.parent=undefined;record.label.element.remove();
		record.label=widget;widget.parent=this;record.element.append(widget.element);widget.showAll();this.queueResize();
	}
	// gtk_notebook_set_action_widget: before (start) or after (end) the tabs
	setActionWidget(widget:GtkWidget|undefined,packType:PackType):void{
		if(widget?.parent)throw Error('Notebook action widget already has a parent');
		const old=this.actionWidgets[packType];
		if(old){old.parent=undefined;old.element.remove();}
		this.actionWidgets[packType]=widget;
		if(widget){
			widget.parent=this;
			widget.element.style.flex='0 0 auto';
			if(packType==='start')this.tabs.insertBefore(widget.element,this.tabStrip);
			else this.tabs.append(widget.element);
		}
		this.updateHeaderLayout();this.queueResize();
	}
	getActionWidget(packType:PackType):GtkWidget|undefined{return this.actionWidgets[packType];}
	// gtk_notebook_reorder_child
	reorderChild(child:GtkWidget,position:number):void{
		const index=this.pageNum(child);if(index<0)return;
		position=position<0||position>=this.children.length?this.children.length-1:Math.trunc(position);
		if(index===position)return;
		this.moveRecord(this.records[index],position);
		this.select(this.selected);this.emit('page-reordered',child,position);this.updateArrows();
	}
	// gtk_notebook_update_tab_pos: header classes, gadget order and
	// orientation; bottom and right put the header after the stack
	private updateTabPos():void{
		const pos=this.getTabPos(),horizontal=this.horizontal();
		for(const name of positionNames)this.tabs.classList.toggle(name,name===pos);
		this.element.style.flexDirection=horizontal?'column':'row';
		this.tabStrip.style.flexDirection=horizontal?'row':'column';
		if(pos==='top'||pos==='left')this.element.insertBefore(this.tabs,this.pages);
		else this.element.insertBefore(this.tabs,null);
		this.updateHeaderLayout();
		if(this.arrows)this.paintArrows();
		this.updateArrows();
	}
	// the header is a box gadget once it has action widgets; with only
	// the tabs it keeps the block layout the themes were checked with
	private updateHeaderLayout():void{
		const boxed=Boolean(this.actionWidgets.start||this.actionWidgets.end);
		this.tabs.style.display=boxed?'flex':'';
		this.tabs.style.flexDirection=boxed?(this.horizontal()?'row':'column'):'';
		this.tabs.style.alignItems=boxed?'stretch':'';
		const scrollable=this.getScrollable();
		this.tabStrip.style.flex=boxed||scrollable?'1 1 auto':'';
		this.tabStrip.style.minWidth='0';this.tabStrip.style.minHeight='0';
		this.tabStrip.style.overflow='hidden';
	}
	// gtk_notebook_show_arrows / gtk_notebook_calculate_shown_tabs: a
	// scrollable notebook shows only the tabs that fit, around the
	// current one, between the backward and forward steppers
	private updateArrows():void{
		const visible=this.records.filter(r=>this.visible(r.child));
		for(const r of this.records)if(r.element.style.display==='none')r.element.style.display='flex';
		if(!this.getScrollable()||!this.getProperty('show-tabs')||!this.tabStrip.isConnected){this.setArrows(false);return;}
		const horizontal=this.horizontal(),size=(e:Element)=>{const r=e.getBoundingClientRect();return horizontal?r.width:r.height;};
		const sizes=visible.map(r=>size(r.element)),total=sizes.reduce((a,b)=>a+b,0);
		const box=this.tabStrip.getBoundingClientRect(),available=horizontal?box.width:box.height;
		if(!available||total<=available){this.setArrows(false);return;}
		this.setArrows(true);
		const room=Math.max(0,available-this.arrows!.reduce((sum,a)=>sum+size(a),0));
		const current=Math.max(0,visible.findIndex(r=>r.child===this.selected));
		let first=Math.min(this.firstTab,visible.length-1);
		if(current<first)first=current;
		const fits=(from:number,to:number)=>sizes.slice(from,to+1).reduce((a,b)=>a+b,0)<=room||from===to;
		while(first<current&&!fits(first,current))first++;
		let last=first;
		while(last+1<visible.length&&fits(first,last+1))last++;
		while(first>0&&fits(first-1,last))first--;
		this.firstTab=first;
		visible.forEach((r,i)=>{if(i<first||i>last)r.element.style.display='none';});
		// update_arrow_state: a stepper with no page in its direction is insensitive
		const index=this.records.findIndex(r=>r.child===this.selected);
		this.arrows![0].setAttribute('aria-disabled',String(!this.records.slice(0,Math.max(0,index)).some(r=>this.visible(r.child))));
		this.arrows![1].setAttribute('aria-disabled',String(index<0||!this.records.slice(index+1).some(r=>this.visible(r.child))));
	}
	private setArrows(show:boolean):void{
		if(!show){
			if(this.arrows){for(const a of this.arrows){clearPixbuf(a);a.remove();}this.arrows=undefined;}
			return;
		}
		if(this.arrows)return;
		// update_arrow_nodes: "arrow.down" before the tabs, "arrow.up" after
		const make=(cls:string,step:number)=>{
			const a=this.element.ownerDocument.createElement('span');
			a.className='g-arrow vgtk-sort-arrow '+cls;a.setAttribute('role','button');
			Object.assign(a.style,{display:'block',flex:'0 0 auto',width:'16px',height:'16px',alignSelf:'center'});
			a.addEventListener('pointerdown',event=>this.arrowPress(event,step),{signal:this.listeners.signal});
			for(const type of ['pointerup','pointercancel','pointerleave'])a.addEventListener(type,()=>this.stopScrolling(),{signal:this.listeners.signal});
			return a;
		};
		this.arrows=[make('down',-1),make('up',1)];
		this.tabStrip.prepend(this.arrows[0]);this.tabStrip.append(this.arrows[1]);
		this.paintArrows();
	}
	// GTK_CSS_IMAGE_BUILTIN_ARROW_LEFT/RIGHT, UP/DOWN for left and right tabs
	private paintArrows():void{
		if(!this.arrows)return;
		const horizontal=this.horizontal();
		this.arrows[0].dataset.iconName=horizontal?'pan-start-symbolic':'pan-up-symbolic';
		this.arrows[1].dataset.iconName=horizontal?'pan-end-symbolic':'pan-down-symbolic';
		for(const a of this.arrows)paintPixbuf(a,'entry-icon');
	}
	// gtk_notebook_arrow_button_press and gtk_notebook_do_arrow
	private arrowPress(event:PointerEvent,step:number):void{
		event.preventDefault();event.stopPropagation();
		if(event.button===2){
			const list=this.records.filter(r=>this.visible(r.child));
			const target=step<0?list[0]:list[list.length-1];
			if(target)this.select(target.child);
			return;
		}
		if(event.button!==0)return;
		this.doArrow(step);
		this.stopScrolling();
		const repeat=()=>{this.doArrow(step);this.arrowTimer=setTimeout(repeat,TIMEOUT_REPEAT);};
		this.arrowTimer=setTimeout(repeat,TIMEOUT_INITIAL);
	}
	private stopScrolling():void{if(this.arrowTimer!==undefined){clearTimeout(this.arrowTimer);this.arrowTimer=undefined;}}
	// gtk_notebook_change_current_page by one, only when a page lies that way
	private doArrow(step:number):void{
		if(!this.getProperty('show-tabs'))return;
		const index=this.selected?this.pageNum(this.selected):-1;
		const list=step<0?this.children.slice(0,Math.max(0,index)).reverse():this.children.slice(index+1);
		const next=list.find(c=>this.visible(c));
		if(next)this.select(next);
	}
	private applyNotebookBorderWidth():void{
		const bw=this.getBorderWidth();
		if(!bw&&this.element.dataset.vgtkNotebookBorder===undefined)return;
		this.element.dataset.vgtkNotebookBorder='';
		const side=(prop:string)=>((Number(this.getProperty(prop))||0)+bw)+'px';
		this.element.style.marginTop=side('margin-top');
		this.element.style.marginBottom=side('margin-bottom');
		this.element.style.marginInlineStart=side('margin-start');
		this.element.style.marginInlineEnd=side('margin-end');
	}
	private update():void{
		this.tabs.hidden=!this.getProperty('show-tabs');
		this.element.classList.toggle('frame',this.getProperty('show-border')!==false);
		this.applyNotebookBorderWidth();
		for(const record of this.records){
			const {child,element:tab}=record,active=this.selected===child;
			child.element.style.gridArea='page';
			child.element.style.visibility=active?'':'hidden';
			child.element.style.opacity=active?'':'0';
			child.element.style.pointerEvents=active?'':'none';
			child.element.style.zIndex=active?'1':'0';
			child.element.toggleAttribute('inert',!active||!child.getProperty('sensitive'));
			child.element.setAttribute('aria-hidden',String(!active));
			tab.hidden=!this.visible(child);
			tab.classList.toggle('checked',active);tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;
		}
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='page'&&!this.syncingPage){
			const child=this.getNthPage(Number(value));this.select(child&&this.visible(child)?child:this.selected);
		}else if(name==='show-tabs'){this.update();this.updateArrows();}
		else if(name==='show-border'||name==='border-width'||name==='margin-top'||name==='margin-bottom'||name==='margin-start'||name==='margin-end')this.update();
		else if(name==='tab-pos')this.updateTabPos();
		else if(name==='scrollable'){this.updateHeaderLayout();this.updateArrows();}
	}
	removePage(position:number):void{const child=this.getNthPage(position);if(child)this.remove(child);}
	// gtk_notebook_detach_tab: a removal that is part of a tab DND
	detachTab(child:GtkWidget):void{this.removeInDetach=true;try{this.remove(child);}finally{this.removeInDetach=false;}}
	override remove(child:GtkWidget):void{
		const action=(['start','end'] as const).find(pack=>this.actionWidgets[pack]===child);
		if(action){this.setActionWidget(undefined,action);return;}
		const index=this.pageNum(child);
		if(index<0){
			const record=this.records.find(r=>r.label===child);
			if(record)this.setTabLabel(record.child,'');
			return;
		}
		const [record]=this.records.splice(index,1);
		// gtk_notebook_real_remove cancels a drag of this page unless the
		// removal is the drop itself
		if(this.drag?.record===record){
			if(this.drag.detach&&!this.removeInDetach)this.cancelTabDrag();
			this.drag=undefined;
		}
		const selected=this.selected===child?(this.destroying?undefined:this.nextVisible(index)):this.selected;
		child.disconnect(record.visibleSignal);
		child.element.style.removeProperty('grid-area');child.element.style.removeProperty('visibility');child.element.style.removeProperty('opacity');child.element.style.removeProperty('pointer-events');child.element.style.removeProperty('z-index');
		child.element.toggleAttribute('inert',!child.getProperty('sensitive'));child.element.removeAttribute('aria-hidden');
		record.label.parent=undefined;record.label.element.remove();record.element.remove();
		super.remove(child);
		if(this.selected===child)this.selected=undefined;
		this.select(selected);this.emit('page-removed',child,index);
		this.updateArrows();
	}
	override showAll():void{super.showAll();for(const {label} of this.records)label.showAll();this.actionWidgets.start?.showAll();this.actionWidgets.end?.showAll();}
	override destroy():void{
		this.destroying=true;
		const labels=this.records.map(r=>r.label);
		const actions=[this.actionWidgets.start,this.actionWidgets.end].filter((w):w is GtkWidget=>Boolean(w));
		super.destroy();
		for(const label of labels)label.destroy();
		for(const widget of actions)widget.destroy();
	}
	override dispose():void{
		this.layoutObserver.disconnect();this.listeners.abort();this.stopScrolling();this.removeSwitchTabTimer();
		if(this.dragAdapter){this.dragAdapter.release();this.dragAdapter.adapter.disconnect(this.dragAdapter.endSignal);}
		super.dispose();
	}
	// the GtkNotebook a notebook element belongs to
	static forElement(element:Element|null|undefined):GtkNotebook|undefined{
		for(let e=element;e;e=e.parentElement){const n=notebookElements.get(e);if(n)return n;}
		return undefined;
	}
}

// do_detach_tab: move a page with its tab label and reorderable and
// detachable flags; at is the drop point (client coordinates), or the
// destination's origin for create-window
function doDetachTab(from:GtkNotebook,to:GtkNotebook,child:GtkWidget,at:{x:number;y:number}|undefined):void{
	const label=from.getTabLabel(child);
	const reorderable=from.getTabReorderable(child),detachable=from.getTabDetachable(child);
	from.detachTab(child);
	const origin=to.element.getBoundingClientRect();
	const point=at??{x:origin.left,y:origin.top};
	const position=to.dropPosition(point.x,point.y);
	const pageNum=to.insertPage(child,label??'',position);
	to.setTabReorderable(child,reorderable);to.setTabDetachable(child,detachable);
	to.setCurrentPage(pageNum);
}
