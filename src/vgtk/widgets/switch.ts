// GTK gtk/gtkswitch.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// The slider state follows active unless a state-set handler consumes it.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';

export class GtkSwitch extends GtkWidget {
	readonly slider: HTMLElement;
	constructor(properties: WidgetProperties = {}) {
		super({ active: false, state: properties.active ?? false, ...properties }, 'switch', 'button');
		(this.element as HTMLButtonElement).type = 'button';
		this.element.setAttribute('role', 'switch');
		this.slider = document.createElement('span');
		this.slider.className = 'g-slider';
		this.element.append(this.slider);
		this.listen('click', () => this.setActive(!this.getActive()));
		this.update();
	}
	private update(): void {
		this.element.classList.toggle('checked', this.getProperty<boolean>('state'));
		this.element.setAttribute('aria-checked', String(this.getActive()));
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'active') {
			if (this.emit('state-set', value) !== true) super.setProperty('state', value);
			this.update();
		}
		if (name === 'state') this.update();
	}
	setActive(active: boolean): void { this.setProperty('active', active); }
	getActive(): boolean { return this.getProperty<boolean>('active'); }
}
