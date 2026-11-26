// GTK gtk/gtkadjustment.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Value animation and legacy update policies are not ported.
import { GObject } from '../object';
export class GtkAdjustment extends GObject {
	constructor(properties: Record<string, unknown> = {}) {
		super({ value: 0, lower: 0, upper: 0, 'step-increment': 0, 'page-increment': 0, 'page-size': 0, ...properties });
		super.setProperty('value', this.clamp(this.getValue()));
	}
	private clamp(value: number): number {
		const lower = this.getProperty<number>('lower');
		return Math.max(lower, Math.min(value, this.getProperty<number>('upper') - this.getProperty<number>('page-size')));
	}
	override setProperty(name: string, value: unknown): void {
		super.setProperty(name, name === 'value' ? this.clamp(Number(value)) : value);
	}
	protected override propertyChanged(name: string): void {
		if (name === 'value') this.emit('value-changed');
		else {
			this.setValue(this.getValue());
			this.emit('changed');
		}
	}
	setValue(value: number): void { this.setProperty('value', value); }
	getValue(): number { return this.getProperty<number>('value'); }
}
