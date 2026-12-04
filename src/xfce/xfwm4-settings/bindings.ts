// Shared worker-side xfconf binding adapter, after xfconf 4.21.2
// xfconf/xfconf-binding.c (xfconf_g_property_bind) and the xfconf-cache.c
// change suppression it relies on. No local persistence or WM writes.
export type SettingValue = string | boolean | number | string[];
export type SettingMap = Record<string, SettingValue>;
export interface Binding {
	key: string;
	signature: 'b' | 'i' | 's';
	// Widget value while the property is unset: the Glade or GTK default,
	// because xfconf_g_property_init leaves the widget alone then
	// (xfconf-binding.c:466-470). Its JS type is the type of the bound widget
	// property: boolean for a toggle "active", number for an adjustment or
	// spin "value", string for a font button "font-name".
	fallback: string | boolean | number;
	// Widget value after PropertyRemoved: g_param_value_set_default of the
	// widget property (xfconf-binding.c:377-397), clamped to the adjustment
	// as gtk_adjustment_set_value does. null leaves the widget as it is.
	// Absent: the fallback, which is what bindings declared before this
	// field get.
	removed?: string | boolean | number | null;
	// Read once by configure_widgets with xfconf_channel_get_* and never
	// followed: later channel changes do not reach the widget.
	once?: boolean;
	// GObject property name for the transform warning. Default by type:
	// "active", "value", "font-name".
	property?: string;
}
export interface SettingsChannel {
	getProperties(base?: string): Promise<Record<string, unknown>>;
	getProperty<T>(path: string, fallback?: T): Promise<T | undefined>;
	setProperty(path: string, value: SettingValue, signature?: string): Promise<void>;
	resetProperty(path: string, recursive?: boolean): Promise<void>;
	connect(name: string, callback: (channel: unknown, path: string, value: unknown) => void): number;
	disconnect(id: number): void;
}
export interface BindingOptions {
	// Run `changed` for the values start() applies, in binding order: a
	// toggled handler connected before xfconf_g_property_bind sees the bind
	// (tweaks-settings.c:287-326 before 330-483). xfwm4-settings connects its
	// handlers after binding (xfwm4-settings.c:620-628) and leaves this off.
	notifyStart?: boolean;
	// g_warning sink (log domain, message) for values the widget property
	// cannot take; console.warn without one.
	warn?: (domain: string, message: string) => void;
}
export type BindingChanged = (key: string, value: SettingValue, starting: boolean) => void | Promise<void>;
export const general = (key: string): string => '/general/' + key;

// gvaluetransform.c registers bool to int and string, int to bool, double
// and string, double to int and string; never string to anything else, nor
// bool and double to each other. An integral JS number arrived as an int.
export function typeName(value: unknown): string {
	if (value === undefined) return '<invalid>';
	if (typeof value === 'boolean') return 'gboolean';
	if (typeof value === 'number') return Number.isInteger(value) ? 'gint' : 'gdouble';
	if (typeof value === 'string') return 'gchararray';
	if (Array.isArray(value)) return 'GPtrArray';
	return 'GValue';
}
const objectTypeNames = {boolean: 'gboolean', number: 'gdouble', string: 'gchararray'} as const;
const objectProperties = {boolean: 'active', number: 'value', string: 'font-name'} as const;
type ObjectType = keyof typeof objectTypeNames;
function objectType(binding: Binding): ObjectType { return typeof binding.fallback as ObjectType; }

// g_value_transform from a channel value to the widget property type.
export function transformToObject(value: unknown, type: ObjectType): string | boolean | number | undefined {
	if (typeof value === 'boolean') {
		if (type === 'boolean') return value;
		if (type === 'string') return value ? 'TRUE' : 'FALSE';
		return undefined;
	}
	if (typeof value === 'number') {
		const integer = Number.isInteger(value);
		if (type === 'number') return value;
		if (type === 'boolean') return integer ? value !== 0 : undefined;
		// value_transform_int_string "%d", value_transform_double_string "%f"
		return integer ? String(value) : value.toFixed(6);
	}
	if (typeof value === 'string' && type === 'string') return value;
	return undefined;
}

// g_value_transform from the widget property to the channel type. double
// to int is a C cast, which truncates toward zero.
export function transformToChannel(value: string | boolean | number, signature: Binding['signature']): string | boolean | number | undefined {
	if (typeof value === 'boolean') return signature === 'b' ? value : signature === 'i' ? Number(value) : value ? 'TRUE' : 'FALSE';
	if (typeof value === 'number') {
		if (signature === 'i') return Math.trunc(value) + 0;
		if (signature === 's') return value.toFixed(6);
		return undefined;
	}
	return signature === 's' ? value : undefined;
}

function sameValue(a: unknown, b: unknown): boolean {
	if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => Object.is(item, b[i]));
	return Object.is(a, b);
}

export class SettingsBindings {
	private signal = 0;
	private disposed = false;
	private started = false;
	private readonly values: SettingMap = {};
	// What the channel holds as far as this process knows: XfconfCache
	// compares each PropertyChanged against it and emits nothing for an
	// equal value, which is how a binding never sees its own write.
	private readonly cache = new Map<string, unknown>();
	private readonly bound = new Set<string>();
	private readonly bindings: Map<string, Binding>;

	private readonly channel: SettingsChannel;
	private readonly publish: (values: SettingMap) => void;
	private readonly changed?: BindingChanged;
	private readonly options: BindingOptions;
	constructor(channel: SettingsChannel, bindings: readonly Binding[], publish: (values: SettingMap) => void,
		changed?: BindingChanged, options: BindingOptions = {}) {
		this.channel = channel;
		this.publish = publish;
		this.changed = changed;
		this.options = options;
		this.bindings = new Map(bindings.map(binding => [general(binding.key), binding]));
		for (const binding of bindings) this.values[binding.key] = binding.fallback;
	}

	async start(): Promise<void> {
		// Changes that arrive while the snapshot is in flight are newer than it.
		let pending: Map<string, unknown> | undefined = new Map<string, unknown>();
		this.signal = this.channel.connect('property-changed', (_channel, path, value) => {
			if (!this.bindings.has(path) || this.disposed) return;
			if (pending) pending.set(path, value);
			else this.propertyChanged(path, value);
		});
		try {
			const properties = await this.channel.getProperties('/general');
			const current = new Map<string, unknown>(Object.entries(properties));
			for (const [path, value] of pending) {
				if (value === undefined) current.delete(path);
				else current.set(path, value);
			}
			pending = undefined;
			// xfconf_g_property_bind runs once per binding, in source order.
			for (const [path, binding] of this.bindings) {
				if (this.disposed) return;
				this.bound.add(binding.key);
				if (!current.has(path)) continue;
				const value = current.get(path);
				this.cache.set(path, value);
				const next = this.toObject(binding, value);
				if (next === undefined || Object.is(this.values[binding.key], next)) continue;
				this.values[binding.key] = next;
				if (this.options.notifyStart) await this.changed?.(binding.key, next, true);
			}
			this.started = true;
			if (this.started && !this.disposed) this.publish(this.snapshot());
		} catch (error) {
			this.dispose();
			throw error;
		}
	}

	private toObject(binding: Binding, value: unknown): string | boolean | number | undefined {
		const type = objectType(binding);
		const next = transformToObject(value, type);
		if (next === undefined) {
			// xfconf-binding.c:398-406 warns and leaves the widget unchanged.
			const message = 'Unable to transform the value of property "' + (binding.property ?? objectProperties[type]) +
				'" from type "' + typeName(value) + '" to "' + objectTypeNames[type] + '".';
			if (this.options.warn) this.options.warn('xfconf', message);
			else console.warn(message);
		}
		return next;
	}

	// xfconf_g_property_channel_notify
	private propertyChanged(path: string, value: unknown): void {
		const binding = this.bindings.get(path)!;
		if (binding.once) return;
		if (this.cache.has(path) ? sameValue(this.cache.get(path), value) : value === undefined) return;
		if (value === undefined) this.cache.delete(path);
		else this.cache.set(path, value);
		let next: string | boolean | number | null | undefined;
		if (value === undefined) next = binding.removed === undefined ? binding.fallback : binding.removed;
		else next = this.toObject(binding, value);
		if (next == null || Object.is(this.values[binding.key], next)) return;
		this.values[binding.key] = next;
		const result = this.changed?.(binding.key, next, false);
		if (result) void result.catch(console.error);
		this.publish(this.snapshot());
	}

	snapshot(): SettingMap { return {...this.values}; }

	private async write(binding: Binding, value: string | boolean | number): Promise<void> {
		const written = transformToChannel(value, binding.signature);
		if (written === undefined) return;
		const path = general(binding.key);
		this.cache.set(path, written);
		await this.channel.setProperty(path, written, binding.signature);
	}

	// xfconf_g_property_object_notify for a change the user made in the
	// widget. A scale drag ends between integers; the widget keeps the
	// fraction and the channel gets it truncated. `toggled` runs the
	// widget's own signal handlers, which GTK emits after the state changes
	// and before notify::active (gtk_toggle_button_clicked).
	async set(key: string, value: SettingValue, toggled?: () => Promise<void>): Promise<void> {
		const binding = this.bindings.get(general(key));
		const type = binding && objectType(binding);
		// A check bound as an int (cycle_tabwin_mode) arrives as 0 or 1.
		const object = type === 'boolean' && typeof value === 'number' ? value !== 0 : value;
		if (!binding || typeof object !== type || (typeof object === 'number' && !Number.isFinite(object))) throw Error('Invalid setting: ' + key);
		this.values[key] = object as string | boolean | number;
		await toggled?.();
		await this.write(binding, object as string | boolean | number);
		if (this.started && !this.disposed) this.publish(this.snapshot());
	}

	// A handler changing another widget (gtk_toggle_button_set_active):
	// nothing happens when the widget already has the value, and a widget
	// whose binding is not made yet changes without a write.
	async setActive(key: string, value: string | boolean | number): Promise<void> {
		const binding = this.bindings.get(general(key));
		if (!binding || typeof value !== objectType(binding)) throw Error('Invalid setting: ' + key);
		if (Object.is(this.values[key], value)) return;
		this.values[key] = value;
		if (this.bound.has(key)) await this.write(binding, value);
		if (this.started && !this.disposed) this.publish(this.snapshot());
	}

	dispose(): void {
		this.disposed = true;
		if (this.signal) this.channel.disconnect(this.signal);
		this.signal = 0;
	}
}
