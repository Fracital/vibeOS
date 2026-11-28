// xfce4-panel e801d6e2, plugins/clock/clock-{analog,binary,digital,fuzzy,lcd}.c.
// GPL-2.0-or-later. The GObject side the five clock widgets share: GLib
// property set and get, orientation properties and the draw or resize
// requests their update callbacks queue. The view renders the state.
import { GObject } from '../../../../vgtk/object.ts';
import type { ClockTime, ClockTimeTimeout } from './clock-time.ts';

export type ClockOrientation = 'horizontal' | 'vertical';
export type ClockValue = boolean | number | string;

export interface ClockPropertySpec {
	type: 'b' | 'u' | 's';
	initial: ClockValue;
	min?: number;
	max?: number;
}

// g_param_value_validate for the specs the clock installs
export function validClockValue(spec: ClockPropertySpec, value: unknown): value is ClockValue {
	if (spec.type === 'b') return typeof value === 'boolean';
	if (spec.type === 's') return typeof value === 'string';
	return typeof value === 'number' && Number.isInteger(value) && value >= (spec.min ?? 0) && value <= (spec.max ?? 0xffffffff);
}

export abstract class ClockWidget extends GObject {
	timeout!: ClockTimeTimeout;
	containerOrientation: ClockOrientation = 'horizontal';
	visible = true;

	constructor(readonly time: ClockTime) {
		super();
	}

	// the readable and writable properties, without the write-only
	// orientation pair
	abstract readonly specs: Readonly<Record<string, ClockPropertySpec>>;

	// the C set_property switch; false for an unknown property id
	protected abstract setPropertyValue(name: string, value: unknown): boolean;

	// the C get_property switch
	abstract get(name: string): ClockValue | undefined;

	// g_object_set: set_property runs for every set, then notify
	set(name: string, value: unknown): void {
		if (name !== 'orientation' && name !== 'container-orientation') {
			const spec = this.specs[name];
			if (!spec) {
				console.warn('invalid property id for ' + name);
				return;
			}
			if (!validClockValue(spec, value)) {
				console.warn('value ' + String(value) + ' is invalid for property ' + name);
				return;
			}
		}
		if (!this.setPropertyValue(name, value)) console.warn('invalid property id for ' + name);
		this.notify(name);
	}

	values(): Record<string, ClockValue> {
		const values: Record<string, ClockValue> = {};
		for (const name of Object.keys(this.specs)) {
			const value = this.get(name);
			if (value !== undefined) values[name] = value;
		}
		return values;
	}

	// gtk_widget_queue_draw and gtk_widget_queue_resize
	queueDraw(): void {
		this.emit('queue-draw');
	}

	queueResize(): void {
		this.emit('queue-resize');
	}

	// gtk_widget_destroy: finalize stops the timeout
	destroy(): void {
		this.timeout?.free();
		this.dispose();
	}
}
