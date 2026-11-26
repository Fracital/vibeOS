// GTK gtk/gtkbox.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Common layout uses flexbox; exact size allocation beyond natural sizes is pending.
import { GtkContainer } from './container';
import {IntegerAlignment} from './integerAlignment';
import type { GtkWidget, WidgetProperties, Orientation } from './widget';

interface Packing { end: boolean; expand: boolean; fill: boolean; padding: number }
export class GtkBox extends GtkContainer {
	private readonly packing = new Map<GtkWidget, Packing>();
	private readonly integerAlignment:IntegerAlignment;
	private readonly alignSignals=new Map<GtkWidget,number[]>();

	constructor(properties: WidgetProperties = {}) {
		super({ orientation: 'horizontal', spacing: 0, homogeneous: false, ...properties }, 'box');
		this.integerAlignment=new IntegerAlignment(this.element);
		this.element.style.display = 'flex';
		this.layout();
	}
	private layout(): void {
		const vertical = this.getProperty<Orientation>('orientation') === 'vertical';
		const homogeneous = this.getProperty<boolean>('homogeneous');
		// gtk_box_get_size: a homogeneous box requests the largest child
		// requisition times the number of visible children. Fractional grid
		// tracks implement this intrinsic sizing as well as equal allocation.
		this.element.style.display = homogeneous ? 'grid' : 'flex';
		this.element.classList.toggle('g-homogeneous',homogeneous);
		this.element.style.gridAutoFlow = homogeneous ? (vertical ? 'row' : 'column') : '';
		this.element.style.gridAutoRows = homogeneous && vertical ? '1fr' : '';
		this.element.style.gridAutoColumns = homogeneous && !vertical ? '1fr' : '';
		this.element.style.flexDirection = vertical ? 'column' : 'row';
		this.element.style.gap = this.getProperty<number>('spacing') + 'px';
		this.element.classList.toggle('vertical', vertical);
		this.element.classList.toggle('horizontal', !vertical);
		const start = this.children.filter(child => !this.packing.get(child)?.end);
		const end = this.children.filter(child => this.packing.get(child)?.end).reverse();
		const ordered = [...start, ...end];
		for (const child of ordered) {
			const pack = this.packing.get(child) ?? { end: false, expand: false, fill: true, padding: 0 };
			const style = child.element.style;
			style.flexGrow = homogeneous || pack.expand ? '1' : '0';
			// GTK distributes below-natural allocations down to the children's
			// minima before giving any extra space to expand children. Preserve
			// the explicit minima of paned/scrolled children in constrained boxes.
			style.flexShrink = pack.expand || homogeneous ? '1' : '0';
			style.flexBasis = homogeneous ? '0px' : 'auto';
			const alignment = (axis: 'halign'|'valign') => {
				const align = child.getProperty<string>(axis);
				// pack.fill affects only the packing (main) axis.
				const main=vertical?axis==='valign':axis==='halign';
				return align === 'fill' ? (main&&!pack.fill&&homogeneous?'center':'stretch') : align;
			};
			style.alignSelf = alignment(vertical && !homogeneous ? 'halign' : 'valign');
			if(homogeneous)style.justifySelf = alignment('halign');
			else style.justifySelf = child.getProperty<string>('halign') === 'fill' ? 'stretch' : child.getProperty<string>('halign');
			style.marginInlineStart = child.getProperty<number>('margin-start') + (vertical ? 0 : pack.padding) + 'px';
			style.marginInlineEnd = child.getProperty<number>('margin-end') + (vertical ? 0 : pack.padding) + 'px';
			style.marginTop = child.getProperty<number>('margin-top') + (vertical ? pack.padding : 0) + 'px';
			style.marginBottom = child.getProperty<number>('margin-bottom') + (vertical ? pack.padding : 0) + 'px';
			this.element.append(child.element);
			this.integerAlignment.set(child.element,vertical?alignment('halign')==='center':homogeneous&&alignment('halign')==='center',!vertical?alignment('valign')==='center':homogeneous&&alignment('valign')==='center');
		}
		if (end.length && !homogeneous && !ordered.some(child => this.packing.get(child)?.expand)) {
			if (vertical) end[0].element.style.marginTop = 'auto';
			else end[0].element.style.marginInlineStart = 'auto';
		}
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['orientation', 'spacing', 'homogeneous'].includes(name)) this.layout();
	}
	private pack(child: GtkWidget, end: boolean, expand: boolean, fill: boolean, padding: number): void {
		super.add(child);
		this.packing.set(child, { end, expand, fill, padding });
		this.alignSignals.set(child,['halign','valign'].map(axis=>child.connect('notify::'+axis,()=>this.layout())));
		this.layout();
	}
	setChildPacking(child:GtkWidget,expand:boolean,fill:boolean,padding?:number):void{const pack=this.packing.get(child);if(!pack)return;this.packing.set(child,{...pack,expand,fill,padding:padding??pack.padding});this.layout();}
	packStart(child: GtkWidget, expand = false, fill = true, padding = 0): void { this.pack(child, false, expand, fill, padding); }
	packEnd(child: GtkWidget, expand = false, fill = true, padding = 0): void { this.pack(child, true, expand, fill, padding); }
	override add(child: GtkWidget): void { this.packStart(child); }
	override remove(child: GtkWidget): void { this.integerAlignment.remove(child.element);for(const id of this.alignSignals.get(child)??[])child.disconnect(id);this.alignSignals.delete(child);super.remove(child); this.packing.delete(child); this.layout(); }
	override dispose():void{this.integerAlignment.dispose();super.dispose();}
	reorderChild(child: GtkWidget, position: number): void {
		const index = this.children.indexOf(child);
		if (index < 0) return;
		this.children.splice(index, 1);
		this.children.splice(position < 0 ? this.children.length : position, 0, child);
		this.layout();
	}
}
