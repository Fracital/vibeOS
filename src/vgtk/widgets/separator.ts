// GTK gtk/gtkseparator.c, f90db0289333c52b86b08060d6c5ee49742adb28.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';
export class GtkSeparator extends GtkWidget {
	constructor(properties: WidgetProperties = {}) {
		super({ orientation: 'horizontal', ...properties }, 'separator');
		this.element.setAttribute('role', 'separator');
		this.update();
	}
	private update(): void {
		const vertical = this.getProperty('orientation') === 'vertical';
		this.element.classList.toggle('vertical', vertical);
		this.element.classList.toggle('horizontal', !vertical);
		this.element.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'orientation') this.update();
	}
}
