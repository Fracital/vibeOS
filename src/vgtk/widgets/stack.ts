// GTK gtk/gtkstack.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Transition animations are not yet ported.
import { GtkContainer } from './container';
import type { GtkWidget, WidgetProperties } from './widget';
export class GtkStack extends GtkContainer {
	private readonly names = new Map<string, GtkWidget>();
	constructor(properties: WidgetProperties = {}) {
		super({ 'visible-child-name': '', 'transition-type': 'none', hhomogeneous:true,vhomogeneous:true, ...properties }, 'stack');
		this.update();
	}
	private update(): void {
		const visible = this.getProperty<string>('visible-child-name');
		for(const name of ['hhomogeneous','vhomogeneous'])this.element.setAttribute('data-vgtk-'+name,String(Boolean(this.getProperty(name))));
		// gtk_stack_size_allocate gives the visible child the complete
		// allocation. Keep inactive pages unmapped in the live view; the
		// requisition clone includes their visible contents.
		Object.assign(this.element.style,{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gridTemplateRows:'minmax(0,1fr)'});
		for (const [name, child] of this.names) {
			const active = name === visible;
			child.element.style.gridArea = '1 / 1';
			child.element.toggleAttribute('data-vgtk-inactive', !active);
			child.element.style.opacity = active ? '' : '0';
			child.element.style.pointerEvents = active ? '' : 'none';
		}
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['visible-child-name','hhomogeneous','vhomogeneous'].includes(name)) this.update();
	}
	addNamed(child: GtkWidget, name: string): void {
		if (this.names.has(name)) throw new Error('Duplicate stack child: ' + name);
		super.add(child);
		this.names.set(name, child);
		if (!this.getProperty('visible-child-name')) this.setVisibleChildName(name);
		this.update();
		this.emit('pages-changed');
	}
	getPages():{name:string;title:string|undefined;child:GtkWidget}[]{return [...this.names].map(([name,child])=>({name,title:child.element.getAttribute('aria-label')??undefined,child}));}
	addTitled(child: GtkWidget, name: string, title: string): void {
		child.element.setAttribute('aria-label', title);
		this.addNamed(child, name);
	}
	setVisibleChildName(name: string): void {
		if (this.names.has(name)) this.setProperty('visible-child-name', name);
	}
	override remove(child: GtkWidget): void {
		const entry = [...this.names].find(([, item]) => child === item);
		super.remove(child);
		if (!entry) return;
		this.names.delete(entry[0]);
		this.emit('pages-changed');
		child.element.removeAttribute('data-vgtk-inactive');
		child.element.style.removeProperty('grid-area');
		if (this.getProperty('visible-child-name') === entry[0]) this.setProperty('visible-child-name', this.names.keys().next().value ?? '');
	}
}
