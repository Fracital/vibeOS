// xfconf 4.21.2 xfconf/xfconf-binding.c (xfconf_g_property_bind) for the
// settings dialog's widgets, with GLib 2.86.0 gobject/gvaluetransform.c
// for g_value_transform. LGPL-2.0-only.
// The view owns the widgets, so messages carry values, not GObjects. The
// widget property type follows from the binding: "active" of a check
// button is gboolean, "active" of a combo box is gint, "value" of an
// adjustment or spin button is gdouble, "rgba" is the GdkRGBA special case.
import type { Variant, XfconfChannel, XfconfValue } from '../../vgtk/platform';

export type SettingSignature = 'b' | 'i' | 'u' | 'd' | 's' | 'av';
export interface SettingBinding {
	widget: string;
	property: string;
	path: string;
	signature: SettingSignature;
	// The widget's value when the property has no stored value at bind
	// time: the glade default, or the value the C sets just before binding.
	fallback: XfconfValue;
}
export type WidgetValue = (widget: string, property: string, value: XfconfValue) => void;
const key = (widget: string, property: string) => widget + ':' + property;

type PropertyType = 'gboolean' | 'gint' | 'gdouble' | 'GdkRGBA';
function property_type(binding: SettingBinding): PropertyType {
	if (binding.signature === 'av') return 'GdkRGBA';
	if (binding.property === 'active') return binding.signature === 'b' ? 'gboolean' : 'gint';
	return 'gdouble';
}

// GValue type names of the xfconf D-Bus signatures, for the warning text.
const gtype_names: Record<string, string> = {b: 'gboolean', i: 'gint', u: 'guint', x: 'gint64', t: 'guint64', d: 'gdouble', s: 'gchararray', y: 'guchar', av: 'GPtrArray'};

// g_value_transform from the stored GValue to the widget property type,
// or undefined where GLib registers no transform function.
export function g_value_transform(value: Variant, to: Exclude<PropertyType, 'GdkRGBA'>): XfconfValue | undefined {
	const integral = ['i', 'u', 'x', 't', 'y'].includes(value.signature);
	const n = typeof value.value === 'bigint' ? Number(value.value) : Number(value.value);
	switch (to) {
		case 'gboolean':
			// int, uint, int64, uint64, uchar -> bool test != 0; double -> bool
			// is skipped in gvaluetransform.c.
			if (value.signature === 'b') return Boolean(value.value);
			return integral ? n !== 0 : undefined;
		case 'gint':
			// DEFINE_CAST to gint: C conversion, wrapping for the integer types
			// and truncation for double.
			if (value.signature === 'b') return value.value ? 1 : 0;
			if (integral) return Number(BigInt.asIntN(32, BigInt(Math.trunc(n))));
			if (value.signature === 'd') return Number.isFinite(n) ? Number(BigInt.asIntN(32, BigInt(Math.trunc(n)))) : undefined;
			return undefined;
		case 'gdouble':
			// bool -> double is not registered.
			if (integral || value.signature === 'd') return n;
			return undefined;
	}
}

// xfconf_g_property_channel_notify_gdkrgba: fewer than four elements is
// ignored; a non-double element reads as 0 (g_value_get_double).
function rgba_from_variant(value: Variant): number[] | undefined {
	if (value.signature !== 'av' || !Array.isArray(value.value)) return undefined;
	const array = value.value as Variant[];
	if (array.length < 4) return undefined;
	return array.slice(0, 4).map(item => item.signature === 'd' && typeof item.value === 'number' ? item.value : 0);
}

export class SettingsBindings {
	private readonly bindings = new Map<string, { binding: SettingBinding; signal: number }>();
	private readonly values = new Map<string, XfconfValue>();
	private readonly sensitivity = new Map<string, { target: string; property: string; transform: (v: XfconfValue) => boolean }[]>();
	private disposed = false;

	constructor(readonly channel: XfconfChannel, private readonly send: WidgetValue, private readonly warn: (message: string) => void = () => {}) {}

	// xfconf_g_property_channel_notify for one binding; at bind time an
	// absent or untransformable value leaves the widget at its fallback.
	private notify(binding: SettingBinding, value: Variant | undefined, binding_time: boolean): void {
		const type = property_type(binding);
		if (type === 'GdkRGBA') {
			const rgba = value && rgba_from_variant(value);
			if (rgba) this.setView(binding.widget, binding.property, rgba);
			else if (binding_time) this.setView(binding.widget, binding.property, binding.fallback);
			return;
		}
		if (value === undefined) {
			// try to reset the object property to the GParamSpec default
			this.setView(binding.widget, binding.property, binding_time ? binding.fallback : type === 'gboolean' ? false : type === 'gint' ? -1 : 0);
			return;
		}
		const transformed = g_value_transform(value, type);
		if (transformed === undefined) {
			this.warn('Unable to transform the value of property "' + binding.property + '" from type "' + (gtype_names[value.signature] ?? value.signature) + '" to "' + type + '".');
			if (binding_time) this.setView(binding.widget, binding.property, binding.fallback);
			return;
		}
		this.setView(binding.widget, binding.property, transformed);
	}

	// xfconf_g_property_init. The signal is installed before the value is
	// fetched; XfconfChannel's cache rejects a stale lookup that races a
	// newer PropertyChanged.
	async bind(binding: SettingBinding): Promise<void> {
		const id = key(binding.widget, binding.property);
		this.unbind(binding.widget, binding.property);
		if (this.disposed) return;
		let fetched = false;
		const signal = this.channel.connect(`property-changed-variant::${binding.path}` as `property-changed-variant::${string}`, (_channel, _path, value) => {
			if (this.bindings.get(id)?.binding !== binding) return;
			this.notify(binding, value, !fetched);
		});
		this.bindings.set(id, { binding, signal });
		try {
			const value = await this.channel.getPropertyVariant(binding.path);
			if (this.bindings.get(id)?.binding !== binding) return;
			fetched = true;
			this.notify(binding, value, true);
		} catch (error) {
			if (this.bindings.get(id)?.binding === binding) this.unbind(binding.widget, binding.property);
			throw error;
		}
	}

	async boolean(widget: string, path: string, fallback: boolean): Promise<void> {
		await this.bind({widget, property: 'active', path, signature: 'b', fallback});
	}

	// G_BINDING_SYNC_CREATE, including parent controls that disable suboptions.
	bindSensitive(source: string, target: string, transform: (v: XfconfValue) => boolean = Boolean, property = 'sensitive'): void {
		const id = key(source, 'active');
		const list = this.sensitivity.get(id) ?? [];
		list.push({target, property, transform});
		this.sensitivity.set(id, list);
		const value = this.values.get(id);
		if (value !== undefined) this.setView(target, property, transform(value));
	}

	setView(widget: string, property: string, value: XfconfValue): void {
		if (this.disposed) return;
		const id = key(widget, property);
		this.values.set(id, structuredClone(value));
		this.send(widget, property, structuredClone(value));
		for (const {target, property: targetProperty, transform} of this.sensitivity.get(id) ?? []) {
			this.setView(target, targetProperty, transform(value));
		}
	}

	get(widget: string, property = 'active'): XfconfValue | undefined {
		return this.values.get(key(widget, property));
	}

	// xfconf_g_property_object_notify: the widget's new value is written with
	// the bound type; GdkRGBA as an array of four doubles.
	async change(widget: string, property: string, value: XfconfValue): Promise<boolean> {
		const entry = this.bindings.get(key(widget, property));
		if (!entry || this.disposed || !valid(entry.binding.signature, value)) return false;
		const {binding} = entry;
		await this.channel.setProperty(binding.path, value, binding.signature, binding.signature === 'av' ? 'd' : undefined);
		return true;
	}

	unbind(widget: string, property: string): void {
		const id = key(widget, property);
		const entry = this.bindings.get(id);
		if (entry) this.channel.disconnect(entry.signal);
		this.bindings.delete(id);
	}

	dispose(): void {
		this.disposed = true;
		for (const entry of this.bindings.values()) this.channel.disconnect(entry.signal);
		this.bindings.clear();
		this.sensitivity.clear();
		this.values.clear();
	}
}

// The widget values the view may send for a bound property type.
function valid(signature: SettingSignature, value: XfconfValue): boolean {
	switch (signature) {
		case 'b': return typeof value === 'boolean';
		case 's': return typeof value === 'string';
		case 'd': return typeof value === 'number' && Number.isFinite(value);
		case 'i': return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
		case 'u': return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4294967295;
		case 'av': return Array.isArray(value) && value.length === 4 && value.every(v => typeof v === 'number' && Number.isFinite(v));
	}
}
