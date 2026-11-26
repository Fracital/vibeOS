// GTK gtk/gtkbutton.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Native button focus and activation replace GtkButton's GDK input window.
import { GtkBin } from './container';
import { GtkLabel } from './label';
import {IntegerAlignment} from './integerAlignment';
import type { GtkWidget, WidgetProperties } from './widget';

export class GtkButton extends GtkBin {
	private labelWidget?: GtkLabel;
	private readonly integerAlignment:IntegerAlignment;
	constructor(properties: WidgetProperties = {}, node = 'button') {
		super({ label: '', relief: 'normal', ...properties }, node, 'button');
		this.integerAlignment=new IntegerAlignment(this.element);
		(this.element as HTMLButtonElement).type = 'button';
		this.listen('click', () => this.clicked());
		this.listen('pointerdown', () => this.emit('pressed'));
		this.listen('pointerup', () => this.emit('released'));
		this.updateLabel();
		this.updateRelief();
	}
	private updateLabel(): void {
		const label = this.getProperty<string>('label');
		if (!label) {
			if (this.labelWidget) {
				this.labelWidget.destroy();
				this.labelWidget = undefined;
			}
			this.element.classList.remove('text-button');
			return;
		}
		if (!this.labelWidget) {
			this.getChild()?.destroy();
			this.labelWidget = new GtkLabel({ visible: true, label });
			super.add(this.labelWidget);
			this.integerAlignment.set(this.labelWidget.element,true,true);
		} else this.labelWidget.setText(label);
		this.element.classList.add('text-button');
	}
	private updateRelief(): void {
		this.element.classList.toggle('flat', this.getProperty('relief') === 'none');
	}
	override add(child: GtkWidget): void {
		if (this.labelWidget) {
			this.labelWidget.destroy();
			this.labelWidget = undefined;
			this.element.classList.remove('text-button');
		}
		super.add(child);
		this.integerAlignment.set(child.element,true,true);
	}
	override remove(child:GtkWidget):void{this.integerAlignment.remove(child.element);super.remove(child);}
	override dispose():void{this.integerAlignment.dispose();super.dispose();}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'label') this.updateLabel();
		if (name === 'relief') this.updateRelief();
	}
	setLabel(label: string): void { this.setProperty('label', label); }
	clicked(): void { this.emit('clicked'); }
}
