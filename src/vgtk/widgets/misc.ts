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
export class GtkNotebook extends GtkContainer {
	private readonly tabs: HTMLElement;
	private readonly tabStrip:HTMLElement;
	private readonly pages: HTMLElement;
	private readonly labels: GtkWidget[] = [];
	constructor(properties: WidgetProperties = {}) {
		super({page: -1, 'show-tabs': true, ...properties}, 'notebook');
		this.element.style.display='flex';this.element.style.flexDirection='column';
		this.element.style.minHeight='0';this.element.style.minWidth='0';
		this.tabs = document.createElement('div'); this.tabs.className = 'g-header top';
		this.tabStrip=document.createElement('div');this.tabStrip.className='g-tabs';this.tabStrip.style.display='flex';this.tabs.append(this.tabStrip);
		this.tabs.style.flex='0 0 auto'; this.tabs.setAttribute('role','tablist');
		this.pages = document.createElement('div'); this.pages.className = 'g-stack';
		// gtk_notebook_measure_stack includes every visible page, even unmapped.
		this.pages.style.display = 'grid';
		this.pages.style.gridTemplateAreas = '"page"';
		this.pages.style.gridTemplateRows='minmax(0,1fr)';
		this.pages.style.gridTemplateColumns='minmax(0,1fr)';
		this.pages.style.flex='1 1 auto';this.pages.style.minHeight='0';this.pages.style.minWidth='0';
		this.element.append(this.tabs,this.pages);
	}
	protected override childHost(): HTMLElement { return this.pages; }
	appendPage(child: GtkWidget, label: GtkWidget | string): number {
		super.add(child);
		const widget = typeof label === 'string' ? new GtkLabel({label, visible:true}) : label;
		this.labels.push(widget);
		const tab = document.createElement('button'); tab.type = 'button'; tab.className = 'g-tab'; tab.setAttribute('role','tab');
		tab.append(widget.element); widget.showAll();
		tab.onclick = () => this.setCurrentPage(this.labels.indexOf(widget));
		this.tabStrip.append(tab);
		if (this.getProperty<number>('page') < 0) this.setCurrentPage(0);
		this.update();
		return this.children.length - 1;
	}
	setCurrentPage(index: number): void {
		if (index < 0) index = this.children.length - 1;
		if (index >= 0 && index < this.children.length) this.setProperty('page', index);
	}
	private update(): void {
		const index = this.getProperty<number>('page');
		this.tabs.hidden = !this.getProperty('show-tabs');
		for (const [i, child] of this.children.entries()) {
			child.element.style.gridArea = 'page';
			child.element.style.visibility = i === index ? '' : 'hidden';
			child.element.toggleAttribute('inert', i !== index);
			child.element.setAttribute('aria-hidden', String(i !== index));
			this.tabStrip.children[i]?.classList.toggle('checked', i === index);
			this.tabStrip.children[i]?.setAttribute('aria-selected', String(i === index));
		}
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name,value);
		if (name === 'page' || name === 'show-tabs') this.update();
		if (name === 'page') this.emit('switch-page', this.children[Number(value)], Number(value));
	}
	override remove(child: GtkWidget): void {
		const index = this.children.indexOf(child);
		if (index < 0) return;
		child.element.style.gridArea = ''; child.element.style.visibility = '';
		child.element.removeAttribute('inert'); child.element.removeAttribute('aria-hidden');
		this.labels[index]?.destroy(); this.labels.splice(index,1); this.tabStrip.children[index]?.remove();
		super.remove(child);
		if (this.getProperty<number>('page') >= this.children.length) this.setProperty('page', this.children.length-1);
		this.update();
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
