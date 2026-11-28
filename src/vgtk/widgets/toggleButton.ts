// GTK gtk/gtktogglebutton.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// clicked is RUN_FIRST; toggled precedes normal clicked handlers.
import { GtkButton } from './button';
import type { WidgetProperties } from './widget';
import { widgetCanFocus } from './mnemonic';

export class GtkToggleButton extends GtkButton {
	constructor(properties: WidgetProperties = {}, node = 'button') {
		super({ active: false, ...properties }, node);
		this.setDefaultHandler('clicked', () => this.toggle(), 'first');
		this.updateActive();
	}
	protected toggle(): void { this.setActiveInternal(!this.getActive()); }
	protected setActiveInternal(active: boolean): void {
		super.setProperty('active', active);
	}
	protected updateActive(): void {
		const active = this.getActive();
		this.element.classList.toggle('checked', active);
		this.element.setAttribute('aria-pressed', String(active));
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'active') {
			this.updateActive();
			this.emit('toggled');
		}
	}
	override setProperty(name: string, value: unknown): void {
		if (name === 'active') this.setActive(Boolean(value));
		else super.setProperty(name, value);
	}
	// gtk_toggle_button_mnemonic_activate focuses even without a conflict;
	// CheckButton and RadioButton inherit it.
	mnemonicActivate(groupCycling:boolean):boolean{
		if(widgetCanFocus(this))this.grabFocus();
		if(!groupCycling)this.activate();
		return true;
	}
	setActive(active: boolean): void {
		if (this.getActive() !== active) this.clicked();
	}
	getActive(): boolean { return this.getProperty<boolean>('active'); }
}
