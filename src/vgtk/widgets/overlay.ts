// GTK gtk/gtkoverlay.c, GTK 3.24 (/home/dev/src/xfce-demo/upstream/gtk3),
// LGPL-2.1-or-later. The main child fills the overlay in normal flow; each
// overlay child is absolutely positioned at the allocation that
// get-child-position returns, which replaces the per-child GdkWindow.
// Pass-through replaces gdk_window_set_pass_through: the overlay child
// takes no pointer input, its interactive descendants (which own GdkWindows
// in GTK) still do.
// Not ported: gtk_overlay_realize/unrealize/map/unmap (no GdkWindows) and
// the GtkBuildable "overlay" child type.
import {GtkBin} from './container';
import type {GtkWidget,WidgetProperties} from './widget';
import type {Allocation} from '../display';

interface GtkOverlayChild {widget:GtkWidget;passThrough:boolean}
type GtkAlign='fill'|'start'|'end'|'center'|'baseline';

const styled=new WeakSet<Document>();
function installOverlayStyles(doc:Document):void{
	if(styled.has(doc))return;
	styled.add(doc);
	const sheet=doc.createElement('style');
	sheet.textContent=`
		[data-vgtk-overlay-pass-through] { pointer-events: none; }
		[data-vgtk-overlay-pass-through] :is(button,input,select,textarea,a[href],[tabindex]) { pointer-events: auto; }
	`;
	doc.head.append(sheet);
}

// effective_align
function effectiveAlign(align:GtkAlign,rtl:boolean):GtkAlign{
	if(align==='start')return rtl?'end':'start';
	if(align==='end')return rtl?'start':'end';
	return align;
}
const half=(v:number)=>Math.trunc(v/2);

export class GtkOverlay extends GtkBin {
	private overlays:GtkOverlayChild[]=[];
	private readonly observer:ResizeObserver;
	private frame?:number;
	constructor(properties:WidgetProperties={}){
		super(properties,'overlay');
		installOverlayStyles(this.element.ownerDocument);
		this.element.style.position='relative';
		this.element.style.display='grid';
		this.setDefaultHandler('get-child-position',(_overlay,widget,alloc)=>this.defaultGetChildPosition(widget as GtkWidget,alloc as Allocation),'last');
		this.observer=new ResizeObserver(()=>this.queueAllocate());
		this.observer.observe(this.element);
		// a child's gtk_widget_queue_resize reaches the overlay through parent
		this.connect('queue-resize',()=>this.queueAllocate());
	}
	// the main child is painted below every overlay child
	override add(child:GtkWidget):void{
		super.add(child);
		this.element.prepend(child.element);
	}
	// gtk_overlay_add_overlay
	addOverlay(widget:GtkWidget):void{
		if(widget===this||widget.parent)throw new Error('Widget already has a parent');
		const child:GtkOverlayChild={widget,passThrough:false};
		this.overlays.push(child);
		widget.parent=this;
		this.element.append(widget.element);
		this.emit('add',widget);
		widget.emit('child-notify::index','index');
		this.queueResize();
	}
	// gtk_overlay_remove
	override remove(widget:GtkWidget):void{
		const index=this.overlays.findIndex(c=>c.widget===widget);
		if(index<0){super.remove(widget);return;}
		this.overlays.splice(index,1);
		widget.parent=undefined;
		widget.element.removeAttribute('data-vgtk-overlay-pass-through');
		widget.element.remove();
		for(const later of this.overlays.slice(index))later.widget.emit('child-notify::index','index');
		this.emit('remove',widget);
		this.queueResize();
	}
	// gtk_overlay_reorder_overlay
	reorderOverlay(widget:GtkWidget,index:number):void{
		const old=this.overlays.findIndex(c=>c.widget===widget);
		if(old<0)throw new Error('gtk_overlay_reorder_overlay: not an overlay child');
		const last=this.overlays.length-1,target=index<0?last:Math.min(index,last);
		if(target===old)return;
		const [child]=this.overlays.splice(old,1);
		// g_slist_insert_before the old nth link: index_ counts the list
		// with the child still in it
		const before=index<0?undefined:[...this.overlays.slice(0,old),child,...this.overlays.slice(old)][index];
		const at=before&&before!==child?this.overlays.indexOf(before):this.overlays.length;
		this.overlays.splice(at,0,child);
		const next=this.overlays[at+1]?.widget.element;
		if(next)this.element.insertBefore(widget.element,next);else this.element.append(widget.element);
		this.overlays.forEach((c,i)=>{if((i<target&&i<old)||(i>target&&i>old))return;c.widget.emit('child-notify::index','index');});
		if(widget.getProperty('visible')&&this.getProperty('visible'))this.queueResize();
	}
	getOverlayChildren():GtkWidget[]{return this.overlays.map(c=>c.widget);}
	// gtk_overlay_set_overlay_pass_through
	setOverlayPassThrough(widget:GtkWidget,passThrough:boolean):void{this.childSetProperty(widget,'pass-through',passThrough);}
	getOverlayPassThrough(widget:GtkWidget):boolean{return Boolean(this.childGetProperty(widget,'pass-through'));}
	// gtk_overlay_set_child_property / get_child_property
	childSetProperty(widget:GtkWidget,name:'pass-through'|'index',value:unknown):void{
		const child=this.overlays.find(c=>c.widget===widget);
		if(name==='index'){if(child)this.reorderOverlay(widget,Number(value));return;}
		if(!child)return;
		const passThrough=Boolean(value);
		if(child.passThrough===passThrough)return;
		child.passThrough=passThrough;
		widget.element.toggleAttribute('data-vgtk-overlay-pass-through',passThrough);
		widget.emit('child-notify::pass-through','pass-through');
	}
	childGetProperty(widget:GtkWidget,name:'pass-through'|'index'):boolean|number{
		const index=this.overlays.findIndex(c=>c.widget===widget);
		if(name==='index')return index;
		return index>=0&&this.overlays[index].passThrough;
	}
	// gtk_overlay_forall: main child first, then overlays in order
	override getChildren():GtkWidget[]{return [...super.getChildren(),...this.overlays.map(c=>c.widget)];}
	protected override computeChildExpand(axis:'horizontal'|'vertical'):boolean{return this.getChildren().some(child=>child.computeExpand(axis));}
	override showAll():void{
		if(this.getProperty<boolean>('no-show-all'))return;
		for(const c of this.overlays)c.widget.showAll();
		super.showAll();
	}
	private rtl(widget:GtkWidget):boolean{return Boolean(widget.element.closest('[dir="rtl"]'));}
	// gtk_overlay_get_main_widget_allocation, with the scrolled window case
	getMainWidgetAllocation():Allocation{
		const main=this.getChild() as (GtkWidget&{getChild?():GtkWidget|undefined})|undefined;
		const grandchild=main?.element.classList.contains('g-scrolledwindow')?main.getChild?.():undefined;
		if(main&&grandchild){
			const m=main.element.getBoundingClientRect(),g=grandchild.element.getBoundingClientRect();
			return {x:Math.round(g.left-m.left),y:Math.round(g.top-m.top),width:Math.round(g.width),height:Math.round(g.height)};
		}
		const box=this.element.getBoundingClientRect();
		return {x:0,y:0,width:Math.round(box.width),height:Math.round(box.height)};
	}
	// gtk_widget_get_preferred_size includes the widget margins
	private preferredSize(widget:GtkWidget):{min:{width:number;height:number};nat:{width:number;height:number}}{
		const w=widget.getPreferredWidth(),h=widget.getPreferredHeight();
		const mx=widget.getProperty<number>('margin-start')+widget.getProperty<number>('margin-end');
		const my=widget.getProperty<number>('margin-top')+widget.getProperty<number>('margin-bottom');
		return {min:{width:w.minimum+mx,height:h.minimum+my},nat:{width:w.natural+mx,height:h.natural+my}};
	}
	// gtk_overlay_get_child_position, the class handler
	private defaultGetChildPosition(widget:GtkWidget,alloc:Allocation):boolean{
		if(!Number.isNaN(alloc.x))return true;
		const main=this.getMainWidgetAllocation(),{min,nat}=this.preferredSize(widget);
		alloc.x=main.x;
		alloc.width=Math.max(min.width,Math.min(main.width,nat.width));
		switch(effectiveAlign(widget.getProperty<GtkAlign>('halign'),this.rtl(widget))){
			case 'fill':alloc.width=Math.max(alloc.width,main.width);break;
			case 'center':alloc.x+=half(main.width)-half(alloc.width);break;
			case 'end':alloc.x+=main.width-alloc.width;break;
		}
		alloc.y=main.y;
		alloc.height=Math.max(min.height,Math.min(main.height,nat.height));
		switch(widget.getProperty<GtkAlign>('valign')){
			case 'fill':alloc.height=Math.max(alloc.height,main.height);break;
			case 'center':alloc.y+=half(main.height)-half(alloc.height);break;
			case 'end':alloc.y+=main.height-alloc.height;break;
		}
		return true;
	}
	/** GtkOverlay::get-child-position. A handler that returns true must
	 * fill all four fields of the allocation it receives; the class
	 * handler then leaves them as they are. */
	getChildPosition(widget:GtkWidget):Allocation{
		const alloc:Allocation={x:NaN,y:NaN,width:NaN,height:NaN};
		this.emit('get-child-position',widget,alloc);
		return alloc;
	}
	// gtk_overlay_compute_child_allocation: the margins lie outside the
	// child window
	computeChildAllocation(widget:GtkWidget):Allocation{
		const alloc=this.getChildPosition(widget);
		const left=widget.getProperty<number>('margin-start'),right=widget.getProperty<number>('margin-end');
		const top=widget.getProperty<number>('margin-top'),bottom=widget.getProperty<number>('margin-bottom');
		return {x:alloc.x+left,y:alloc.y+top,width:alloc.width-(left+right),height:alloc.height-(top+bottom)};
	}
	// gtk_overlay_child_update_style_classes
	private updateStyleClasses(widget:GtkWidget,window:Allocation):void{
		const main=this.getMainWidgetAllocation(),classes=widget.element.classList;
		const halign=effectiveAlign(widget.getProperty<GtkAlign>('halign'),this.rtl(widget)),valign=widget.getProperty<GtkAlign>('valign');
		classes.toggle('left',halign==='start'&&window.x===main.x);
		classes.toggle('right',halign==='end'&&window.x+window.width===main.x+main.width);
		classes.toggle('top',valign==='start'&&window.y===main.y);
		classes.toggle('bottom',valign==='end'&&window.y+window.height===main.y+main.height);
	}
	// gtk_overlay_size_allocate for the overlay children. The CSS margins
	// of the child element place it inside its window allocation.
	allocateChildren():void{
		if(this.frame!==undefined){cancelAnimationFrame(this.frame);this.frame=undefined;}
		for(const {widget} of this.overlays){
			if(!widget.getProperty('visible'))continue;
			const window=this.computeChildAllocation(widget);
			this.updateStyleClasses(widget,window);
			widget.sizeAllocate({x:window.x-widget.getProperty<number>('margin-start'),y:window.y-widget.getProperty<number>('margin-top'),width:window.width,height:window.height});
		}
	}
	private queueAllocate():void{
		if(this.frame!==undefined||!this.overlays.length)return;
		this.frame=requestAnimationFrame(()=>{this.frame=undefined;this.allocateChildren();});
	}
	override dispose():void{
		this.observer.disconnect();
		if(this.frame!==undefined)cancelAnimationFrame(this.frame);
		super.dispose();
	}
}
