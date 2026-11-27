// GTK gtk/gtkcontainer.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// JS ownership replaces GObject references and GdkWindow reparenting.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';

export class GtkContainer extends GtkWidget {
	protected readonly children: GtkWidget[] = [];

	constructor(properties: WidgetProperties = {}, node = 'container', tag = 'div') {
		super({'border-width':0,...properties}, node, tag);
		// These containers opt into gtk_container_class_handle_border_width.
		// Specialized gadgets (dialog, toolitem, etc.) retain their own handler.
		if(['container','box','grid'].includes(node))this.applyContainerBorderWidth();
	}

	private applyContainerBorderWidth():void{
		const width=this.getBorderWidth();
		if(width||this.element.dataset.vgtkContainerBorder!==undefined){
			this.element.dataset.vgtkContainerBorder='';
			this.element.style.padding=width+'px';
		}
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(name==='border-width'&&['g-container','g-box','g-grid'].some(c=>this.element.classList.contains(c))){
			this.applyContainerBorderWidth();this.queueResize();
		}
	}
	setBorderWidth(value:number):void{this.setProperty('border-width',Math.max(0,Math.trunc(value)||0));}
	getBorderWidth():number{return Math.max(0,Math.trunc(this.getProperty<number>('border-width'))||0);}
	protected childHost(): HTMLElement { return this.element; }
	add(child: GtkWidget): void {
		if (child === this || child.parent) throw new Error('Widget already has a parent');
		for (let ancestor: GtkWidget | undefined = this; ancestor; ancestor = ancestor.parent) {
			if (ancestor === child) throw new Error('Widget hierarchy cycle');
		}
		child.parent = this;
		this.children.push(child);
		this.childHost().append(child.element);
		this.emit('add', child);
		this.queueResize();
	}

	remove(child: GtkWidget): void {
		const index = this.children.indexOf(child);
		if (index < 0) return;
		this.children.splice(index, 1);
		child.parent = undefined;
		child.element.remove();
		this.emit('remove', child);
		this.queueResize();
	}

	protected override computeChildExpand(axis:'horizontal'|'vertical'):boolean{return this.children.some(child=>child.computeExpand(axis));}
	getChildren(): GtkWidget[] { return [...this.children]; }
	override showAll(): void {
		if (this.getProperty<boolean>('no-show-all')) return;
		for (const child of this.children) child.showAll();
		super.showAll();
	}
	override destroy(): void {
		for (const child of this.getChildren()) child.destroy();
		super.destroy();
	}
}

export class GtkBin extends GtkContainer {
	private readonly plainBin:boolean;
	constructor(properties:WidgetProperties={},node='container',tag='div'){
		super(properties,node,tag);
		this.plainBin=node==='container';
		// GtkBin's plain allocation has no CSS gadget. Its only child
		// receives the bin's inner allocation, honoring widget margins.
		if(this.plainBin)this.element.style.display='grid';
	}
	override setToolItemChildMargin(enabled:boolean):void{
		super.setToolItemChildMargin(enabled&&!this.plainBin);
	}
	override add(child: GtkWidget): void {
		if (this.children.length) throw new Error('GtkBin already has a child');
		super.add(child);
	}
	getChild(): GtkWidget | undefined { return this.children[0]; }
}
