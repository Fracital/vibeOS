// GTK gtk/gtkgrid.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// CSS grid replaces Gdk allocation; negative tracks and baseline rows are pending.
import { GtkContainer } from './container';
import type { GtkWidget, WidgetProperties } from './widget';
export class GtkGrid extends GtkContainer {
	constructor(properties: WidgetProperties = {}) {
		super({ 'row-spacing': 0, 'column-spacing': 0, 'row-homogeneous': false, 'column-homogeneous': false, ...properties }, 'grid');
		this.element.style.display = 'grid';
		this.layout();
	}
	private layout(): void {
		this.element.style.rowGap = this.getProperty<number>('row-spacing') + 'px';
		this.element.style.columnGap = this.getProperty<number>('column-spacing') + 'px';
		this.element.style.gridAutoRows = this.getProperty<boolean>('row-homogeneous') ? '1fr' : 'auto';
		this.element.style.gridAutoColumns = this.getProperty<boolean>('column-homogeneous') ? '1fr' : 'auto';
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['row-spacing', 'column-spacing', 'row-homogeneous', 'column-homogeneous'].includes(name)) this.layout();
	}
	attach(child: GtkWidget, left: number, top: number, width = 1, height = 1): void {
		if (left < 0 || top < 0 || width < 1 || height < 1) throw new RangeError('Unsupported grid attachment');
		super.add(child);
		child.element.style.gridColumn = (left + 1) + ' / span ' + width;
		child.element.style.gridRow = (top + 1) + ' / span ' + height;
	}
}
