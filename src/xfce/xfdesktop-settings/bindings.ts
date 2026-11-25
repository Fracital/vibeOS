// Worker-side equivalent of the xfconf GObject bindings used by the settings
// dialog. The view owns widgets; messages carry values, not GObjects.
import type { XfconfChannel, XfconfValue } from '../../vgtk/platform';

export type SettingSignature = 'b' | 'i' | 'u' | 'd' | 's' | 'av';
export interface SettingBinding {
	widget: string;
	property: string;
	path: string;
	signature: SettingSignature;
	fallback: XfconfValue;
}
export type WidgetValue = (widget: string, property: string, value: XfconfValue) => void;
const key = (widget: string, property: string) => widget + ':' + property;

function valid(signature: SettingSignature, value: XfconfValue): boolean {
	switch (signature) {
		case 'b': return typeof value === 'boolean';
		case 's': return typeof value === 'string';
		case 'd': return typeof value === 'number' && Number.isFinite(value);
		case 'i': return typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647;
		case 'u': return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4294967295;
		case 'av': return Array.isArray(value) && value.length === 4 && value.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1);
	}
}

export class SettingsBindings {
	private readonly bindings = new Map<string, { binding: SettingBinding; signal: number }>();
	private readonly values = new Map<string, XfconfValue>();
	private readonly sensitivity = new Map<string, { target: string; property: string; transform: (v: XfconfValue) => boolean }[]>();
	private disposed = false;

	constructor(readonly channel: XfconfChannel, private readonly send: WidgetValue) {}

	// Install the signal before fetching the current value. XfconfChannel's
	// cache rejects a stale lookup that races a newer PropertyChanged.
	async bind(binding: SettingBinding): Promise<void> {
		const id = key(binding.widget, binding.property);
		this.unbind(binding.widget, binding.property);
		if (this.disposed) return;
		const apply = (v: XfconfValue | undefined) => {
			if (this.bindings.get(id)?.binding !== binding) return;
			this.setView(binding.widget, binding.property, v !== undefined && valid(binding.signature, v) ? v : binding.fallback);
		};
		const signal = this.channel.connect('property-changed::' + binding.path, (_channel, _path, value) => apply(value));
		this.bindings.set(id, { binding, signal });
		try {
			apply(await this.channel.getProperty(binding.path));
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

	async change(widget: string, property: string, value: XfconfValue): Promise<boolean> {
		const entry = this.bindings.get(key(widget, property));
		if (!entry || this.disposed || !valid(entry.binding.signature, value)) return false;
		const {binding} = entry;
		// RGBA values require explicitly typed double variants, even for 0/1.
		// Do not silently encode them as int variants with today's client.
		if (binding.signature === 'av') throw Error('Typed RGBA xfconf arrays require vgtk array element signatures');
		await this.channel.setProperty(binding.path, value, binding.signature);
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
