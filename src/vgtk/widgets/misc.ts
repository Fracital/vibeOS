// GTK gtk/gtkcomboboxtext.c, gtk/gtkframe.c, gtk/gtktoolbar.c,
// gtk/gtknotebook.c, gtk/gtkdrawingarea.c, gtk/gtkpopover.c, gtk/gtktooltip.c.
import { GObject } from '../object';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkBin, GtkContainer } from './container';
import { GtkBox } from './box';
import { GtkLabel } from './label';
import { GtkMenu, type MenuAnchor } from './menu';

export class GtkComboBoxText extends GtkWidget {
	readonly select: HTMLSelectElement;
	constructor(properties: WidgetProperties = {}) {
		super({active: -1, 'active-id': undefined, ...properties}, 'combobox', 'select');
		this.select = this.element as HTMLSelectElement;
		this.listen('change', () => this.setProperty('active', this.select.selectedIndex));
	}
	append(id: string, text: string): void {
		const option = document.createElement('option');
		option.value = id; option.textContent = text; this.select.append(option);
		this.select.selectedIndex = this.getProperty<number>('active');
		if (this.getProperty('active-id') === id) this.setProperty('active', option.index);
	}
	appendText(text: string): void { this.append(text, text); }
	removeAll(): void { this.select.replaceChildren(); this.setProperty('active', -1); }
	getActiveText(): string | undefined { return this.select.selectedOptions[0]?.textContent ?? undefined; }
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'active') {
			this.select.selectedIndex = Number(value);
			const id = this.select.selectedOptions[0]?.value;
			if (this.getProperty('active-id') !== id) super.setProperty('active-id', id);
			this.emit('changed');
		} else if (name === 'active-id') {
			const index = [...this.select.options].findIndex(option => option.value === value);
			if (index !== this.getProperty('active')) this.setProperty('active', index);
		}
	}
}
export class GtkFrame extends GtkBin {
	private readonly labelElement: HTMLElement;
	private labelWidget?:GtkWidget;
	constructor(properties: WidgetProperties = {}) {
		super({label: '', 'label-xalign':0, 'shadow-type': 'etched-in', ...properties}, 'frame', 'fieldset');
		this.labelElement = document.createElement('legend');
		this.labelElement.className = 'g-label';
		this.element.prepend(this.labelElement);
		this.update();
	}
	private update(): void {
		if(!this.labelWidget)this.labelElement.textContent = this.getProperty<string>('label');
		this.labelElement.hidden = !this.labelWidget&&!this.labelElement.textContent;
		const align=this.getProperty<number>('label-xalign');
		this.labelElement.style.marginInlineStart=align===0?'0':'auto';
		this.labelElement.style.marginInlineEnd=align===1?'0':'auto';
		const flat=this.getProperty('shadow-type')==='none';
		this.element.style.border=flat?'0':'';
		this.element.style.padding=flat?'0':'';
		this.element.style.minWidth='0';
		this.element.classList.toggle('flat', this.getProperty('shadow-type') === 'none');
	}
	setLabelWidget(widget?:GtkWidget):void{
		if(this.labelWidget===widget)return;
		if(widget?.parent)throw Error('Frame label already parented');
		if(this.labelWidget){this.labelWidget.parent=undefined;this.labelWidget.element.remove();}
		this.labelWidget=widget;
		this.labelElement.replaceChildren();
		if(widget){widget.parent=this;this.labelElement.append(widget.element);}
		this.update();
	}
	getLabelWidget():GtkWidget|undefined{return this.labelWidget;}
	override remove(child:GtkWidget):void{if(child===this.labelWidget)this.setLabelWidget(undefined);else super.remove(child);}
	override showAll():void{super.showAll();this.labelWidget?.showAll();}
	override dispose():void{this.labelWidget?.destroy();super.dispose();}
	protected override propertyChanged(name: string, value: unknown): void { super.propertyChanged(name,value); if (name === 'label' || name === 'shadow-type' || name==='label-xalign') this.update(); }
}
export class GtkToolbar extends GtkBox {
	constructor(properties: WidgetProperties = {}) { super({orientation: 'horizontal', 'toolbar-style': 'both', ...properties}); this.element.classList.add('g-toolbar'); }
	insert(child: GtkWidget, position: number): void { this.packStart(child, Boolean(child.getProperty('hexpand')), true); this.reorderChild(child, position); }
}
// gtknotebook.c: insertion, page identity, reorder and real_remove.
// Tab labels may contain interactive widgets; a tab is not an HTML button.
interface NotebookTab {
	child:GtkWidget; label:GtkWidget; element:HTMLElement;
	reorderable:boolean; visibleSignal:number;
}
export class GtkNotebook extends GtkContainer {
	private readonly tabs: HTMLElement;
	private readonly tabStrip:HTMLElement;
	private readonly pages: HTMLElement;
	private readonly records:NotebookTab[]=[];
	private selected?:GtkWidget;
	private syncingPage=false;
	private destroying=false;
	private drag?:{record:NotebookTab;pointer:number;startX:number;startY:number;active:boolean};
	constructor(properties: WidgetProperties = {}) {
		super({page: -1, 'show-tabs': true, ...properties}, 'notebook');
		this.element.style.display='flex';this.element.style.flexDirection='column';
		this.element.style.minHeight='0';this.element.style.minWidth='0';
		this.tabs = document.createElement('div'); this.tabs.className = 'g-header top';
		this.tabStrip=document.createElement('div');this.tabStrip.className='g-tabs';this.tabStrip.style.display='flex';this.tabs.append(this.tabStrip);
		this.tabs.style.flex='0 0 auto'; this.tabs.setAttribute('role','tablist');
		this.pages = document.createElement('div'); this.pages.className = 'g-stack';
		// gtk_notebook_measure_stack includes visible, unmapped pages.
		this.pages.style.display = 'grid';
		this.pages.style.gridTemplateAreas = '"page"';
		this.pages.style.gridTemplateRows='minmax(0,1fr)';
		this.pages.style.gridTemplateColumns='minmax(0,1fr)';
		this.pages.style.flex='1 1 auto';this.pages.style.minHeight='0';this.pages.style.minWidth='0';
		this.element.append(this.tabs,this.pages);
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
	private select(child:GtkWidget|undefined):void{
		const previous=this.selected;this.selected=child;
		this.syncingPage=true;
		try{this.setProperty('page',child?this.pageNum(child):-1);}finally{this.syncingPage=false;}
		this.update();
		if(previous!==child&&child&&!this.destroying)this.emit('switch-page',child,this.pageNum(child));
	}
	private makeTab(child:GtkWidget,label:GtkWidget):NotebookTab{
		const tab=document.createElement('div');tab.className='g-tab';tab.setAttribute('role','tab');tab.tabIndex=-1;
		label.parent=this;tab.append(label.element);label.showAll();
		const record:NotebookTab={child,label,element:tab,reorderable:false,visibleSignal:0};
		tab.addEventListener('click',event=>{
			if(!this.interactive(event,tab)&&!this.drag?.active)this.setCurrentPage(this.pageNum(child));
		});
		tab.addEventListener('keydown',event=>{
			if(event.target!==tab||this.interactive(event,tab))return;
			const visible=this.records.filter(r=>this.visible(r.child));
			let index=visible.indexOf(record);
			if(event.key==='ArrowRight')index=(index+1)%visible.length;
			else if(event.key==='ArrowLeft')index=(index+visible.length-1)%visible.length;
			else if(event.key==='Home')index=0;
			else if(event.key==='End')index=visible.length-1;
			else if(event.key===' '||event.key==='Enter'){this.setCurrentPage(this.pageNum(child));event.preventDefault();return;}
			else return;
			if(visible[index]){this.setCurrentPage(this.pageNum(visible[index].child));visible[index].element.focus();event.preventDefault();}
		});
		tab.addEventListener('pointerdown',event=>{
			if(event.button!==0||!record.reorderable||this.interactive(event,tab))return;
			this.drag={record,pointer:event.pointerId,startX:event.clientX,startY:event.clientY,active:false};
		});
		tab.addEventListener('pointermove',event=>{
			const drag=this.drag;
			if(!drag||drag.record!==record||event.pointerId!==drag.pointer)return;
			if(!drag.active){
				if(Math.abs(event.clientX-drag.startX)+Math.abs(event.clientY-drag.startY)<8)return;
				drag.active=true;tab.setPointerCapture(event.pointerId);this.setCurrentPage(this.pageNum(child));
			}
			const others=this.records.filter(r=>r!==record&&this.visible(r.child));
			const target=others.find(r=>event.clientX<r.element.getBoundingClientRect().left+r.element.getBoundingClientRect().width/2);
			let position=target?this.records.indexOf(target):this.records.length;
			if(position>this.records.indexOf(record))position--;
			this.reorderChild(child,position);event.preventDefault();
		});
		const finish=(event:PointerEvent)=>{
			const drag=this.drag;if(drag?.record!==record||drag.pointer!==event.pointerId)return;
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
	appendPage(child: GtkWidget, label: GtkWidget | string): number {return this.insertPage(child,label,-1);}
	insertPage(child:GtkWidget,label:GtkWidget|string,position:number):number{
		const widget=this.labelWidget(label);
		if(widget===child)throw Error('Notebook page cannot be its own tab label');
		position=position<0||position>this.children.length?this.children.length:Math.trunc(position);
		super.add(child);
		this.children.splice(this.children.length-1,1);this.children.splice(position,0,child);
		const record=this.makeTab(child,widget);
		this.records.splice(position,0,record);
		this.tabStrip.insertBefore(record.element,this.tabStrip.children[position]??null);
		this.pages.insertBefore(child.element,this.pages.children[position]??null);
		this.emit('page-added',child,position);
		this.select(this.selected??(this.visible(child)?child:undefined));
		return position;
	}
	getCurrentPage():number{return this.selected?this.pageNum(this.selected):-1;}
	getNPages():number{return this.children.length;}
	getNthPage(index:number):GtkWidget|undefined{return this.children[index<0?this.children.length-1:index];}
	pageNum(child:GtkWidget):number{return this.children.indexOf(child);}
	setCurrentPage(index:number):void {
		const child=this.getNthPage(index);
		if(child&&this.visible(child))this.select(child);
	}
	setTabReorderable(child:GtkWidget,reorderable:boolean):void{
		const record=this.record(child);if(!record)return;
		record.reorderable=Boolean(reorderable);record.element.toggleAttribute('data-reorderable',record.reorderable);
	}
	getTabReorderable(child:GtkWidget):boolean{return this.record(child)?.reorderable??false;}
	getTabLabel(child:GtkWidget):GtkWidget|undefined{return this.record(child)?.label;}
	setTabLabel(child:GtkWidget,label:GtkWidget|string):void{
		const record=this.record(child);if(!record||record.label===label)return;
		const widget=this.labelWidget(label);if(widget===child)throw Error('Notebook page cannot be its own tab label');
		record.label.parent=undefined;record.label.element.remove();
		record.label=widget;widget.parent=this;record.element.append(widget.element);widget.showAll();this.queueResize();
	}
	reorderChild(child:GtkWidget,position:number):void{
		const index=this.pageNum(child);if(index<0)return;
		position=position<0||position>=this.children.length?this.children.length-1:Math.trunc(position);
		if(index===position)return;
		const [record]=this.records.splice(index,1);this.records.splice(position,0,record);
		this.children.splice(index,1);this.children.splice(position,0,child);
		const next=this.records[position+1];
		this.tabStrip.insertBefore(record.element,next?.element??null);
		this.pages.insertBefore(child.element,next?.child.element??null);
		this.select(this.selected);this.emit('page-reordered',child,position);this.queueResize();
	}
	private update():void{
		this.tabs.hidden=!this.getProperty('show-tabs');
		for(const record of this.records){
			const {child,element:tab}=record,active=this.selected===child;
			child.element.style.gridArea='page';
			child.element.style.visibility=active?'':'hidden';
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
		}else if(name==='show-tabs')this.update();
	}
	removePage(position:number):void{const child=this.getNthPage(position);if(child)this.remove(child);}
	override remove(child:GtkWidget):void{
		const index=this.pageNum(child);
		if(index<0){
			const record=this.records.find(r=>r.label===child);
			if(record)this.setTabLabel(record.child,'');
			return;
		}
		const [record]=this.records.splice(index,1);
		const selected=this.selected===child?(this.destroying?undefined:this.nextVisible(index)):this.selected;
		child.disconnect(record.visibleSignal);
		child.element.style.removeProperty('grid-area');child.element.style.removeProperty('visibility');
		child.element.toggleAttribute('inert',!child.getProperty('sensitive'));child.element.removeAttribute('aria-hidden');
		record.label.parent=undefined;record.label.element.remove();record.element.remove();
		if(this.drag?.record===record)this.drag=undefined;
		super.remove(child);
		this.select(selected);this.emit('page-removed',child,index);
	}
	override showAll():void{super.showAll();for(const {label} of this.records)label.showAll();}
	override destroy():void{
		this.destroying=true;
		const labels=this.records.map(r=>r.label);super.destroy();
		for(const label of labels)label.destroy();
	}
}
export class GtkDrawingArea extends GtkWidget {
	readonly canvas: HTMLCanvasElement;
	private readonly observer: ResizeObserver;
	private frame?: number;
	constructor(properties: WidgetProperties = {}) {
		super(properties,'drawingarea','canvas');
		this.canvas = this.element as HTMLCanvasElement;
		this.canvas.style.display = 'block';
		this.canvas.style.width = '100%'; this.canvas.style.height = '100%';
		this.observer = new ResizeObserver(() => this.queueDraw());
		this.observer.observe(this.canvas);
	}
	queueDraw(): void {
		if (this.frame !== undefined) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = undefined;
			const width = this.canvas.clientWidth, height = this.canvas.clientHeight;
			if (!width || !height) return;
			const scale = this.canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
			if (this.canvas.width !== Math.round(width*scale)) this.canvas.width = Math.round(width*scale);
			if (this.canvas.height !== Math.round(height*scale)) this.canvas.height = Math.round(height*scale);
			const context = this.canvas.getContext('2d');
			if (!context) return;
			context.setTransform(scale,0,0,scale,0,0);
			this.emit('draw',context,width,height);
		});
	}
	override dispose(): void { this.observer.disconnect(); if (this.frame !== undefined) cancelAnimationFrame(this.frame); super.dispose(); }
}
export class GtkPopover extends GtkMenu {
	constructor(properties: WidgetProperties = {}) { super({position:'bottom',...properties}); this.element.classList.add('g-popover'); }
	popup(): void {
		const relative = this.getProperty<GtkWidget>('relative-to');
		if (!relative) throw Error('GtkPopover requires relative-to');
		const pairs: Record<string,[MenuAnchor,MenuAnchor]> = { top:['north','south'], bottom:['south','north'], left:['west','east'], right:['east','west'] };
		this.popupAtWidget(relative, ...pairs[this.getProperty<string>('position')] ?? ['south','north']);
	}
	override popdown(): void { const visible = this.getProperty('visible'); super.popdown(); if (visible) this.emit('closed'); }
}
export class GtkTooltip extends GObject {
	constructor(properties: Record<string,unknown> = {}) { super({text:'',markup:'',...properties}); }
	setText(text: string): void { this.setProperty('text',text); this.setProperty('markup',''); }
	setMarkup(markup: string): void { this.setProperty('markup',markup); }
}
export class GtkSettings extends GObject {
	private static instance?:GtkSettings;
	static getDefault():GtkSettings{return this.instance??=new GtkSettings();}
	constructor(properties: Record<string,unknown> = {}) { super({'gtk-theme-name':'Arc','gtk-icon-theme-name':'Adwaita','gtk-font-name':'Sans 10','gtk-alternative-button-order':false,...properties}); }
}
