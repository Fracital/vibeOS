// GTK gtk/gtkscale.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Browser range input handles drag/keyboard; full GTK trough/slider theme mapping is pending.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';

export class GtkScale extends GtkWidget {
	readonly input: HTMLInputElement;
	private readonly valueLabel: HTMLElement;
	constructor(properties: WidgetProperties = {}) {
		super({ orientation: 'horizontal', min: 0, max: 100, step: 1, value: 0, 'draw-value': true, digits:1, ...properties }, 'scale');
		this.input = document.createElement('input');
		this.input.type = 'range';
		this.input.className = 'g-trough';
		this.valueLabel = document.createElement('span');
		this.valueLabel.className = 'g-value';
		this.element.append(this.input, this.valueLabel);
		this.listen('input', () => this.setValue(this.input.valueAsNumber), this.input);
		this.update();
	}
	private update(): void {
		this.input.min = String(this.getProperty('min'));
		this.input.max = String(this.getProperty('max'));
		this.input.step = String(this.getProperty('step'));
		this.input.value = String(this.getProperty('value'));
		const vertical = this.getProperty('orientation') === 'vertical';
		this.element.classList.toggle('vertical', vertical);
		this.input.style.writingMode = vertical ? 'vertical-lr' : '';
		this.valueLabel.hidden = !this.getProperty('draw-value');
		const value=this.getValue(),formatted=this.emit('format-value',value);
		this.valueLabel.textContent = typeof formatted==='string'?formatted:value.toFixed(Math.max(0,Math.min(64,this.getProperty<number>('digits'))));
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['orientation', 'min', 'max', 'step', 'value', 'draw-value','digits'].includes(name)) this.update();
		if (name === 'value') this.emit('value-changed');
	}
	override setProperty(name: string, value: unknown): void {
		if (name === 'value') value = Math.max(this.getProperty<number>('min'), Math.min(this.getProperty<number>('max'), Number(value)));
		super.setProperty(name, value);
	}
	refreshValue():void{this.update();}
	setValue(value: number): void { this.setProperty('value', value); }
	getValue(): number { return this.getProperty<number>('value'); }
}
