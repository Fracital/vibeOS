// xfconf 4.20 xfconf/xfconf-binding.c, the GObject property subset
// (xfconf_g_property_bind, xfconf_g_property_unbind,
// xfconf_g_property_unbind_all). SPDX-License-Identifier: LGPL-2.0-or-later
// GdkRGBA bindings (xfconf_g_property_bind_gdkrgba) store four doubles;
// the object property holds the same [r, g, b, a] array.
import type { GObject } from '../../../vgtk/object.ts';
import type { XfconfChannel } from '../../../vgtk/platform/index.ts';

export type XfconfBindingType = 'boolean' | 'int' | 'uint' | 'double' | 'string' | 'strv' | 'rgba';

interface Binding {
	id: number;
	channel: XfconfChannel;
	path: string;
	type: XfconfBindingType;
	object: GObject;
	property: string;
	channelSignal: number;
	objectSignal: number;
	writing: boolean;
}

const bindings = new Map<number, Binding>();
let nextId = 1;

// xfconf_g_property_bind's GValue transform: a value of the wrong type
// leaves the object property alone, as g_value_transform fails.
function convert(type: XfconfBindingType, value: unknown): { ok: boolean; value?: unknown } {
	switch (type) {
		case 'boolean': return typeof value === 'boolean' ? { ok: true, value } : { ok: false };
		case 'int':
		case 'uint': return typeof value === 'number' && Number.isFinite(value) ? { ok: true, value: Math.trunc(value) } : { ok: false };
		case 'double': return typeof value === 'number' ? { ok: true, value } : { ok: false };
		case 'string': return typeof value === 'string' ? { ok: true, value } : { ok: false };
		case 'strv': return Array.isArray(value) && value.every(item => typeof item === 'string') ? { ok: true, value: [...value] } : { ok: false };
		case 'rgba':
			return Array.isArray(value) && value.length === 4 && value.every(item => typeof item === 'number')
				? { ok: true, value: [...value] } : { ok: false };
	}
}

function signature(type: XfconfBindingType): { signature?: string; element?: string } {
	switch (type) {
		case 'boolean': return { signature: 'b' };
		case 'int': return { signature: 'i' };
		case 'uint': return { signature: 'u' };
		case 'double': return { signature: 'd' };
		case 'string': return { signature: 's' };
		case 'strv': return { signature: 'as', element: 's' };
		case 'rgba': return { signature: 'av', element: 'd' };
	}
}

function writeChannel(binding: Binding): void {
	const value = binding.object.getProperty<unknown>(binding.property);
	if (value === undefined || value === null) return;
	const { signature: sig, element } = signature(binding.type);
	binding.writing = true;
	void binding.channel.setProperty(binding.path, value as never, sig, element).catch(() => undefined)
		.finally(() => { binding.writing = false; });
}

/**
 * xfconf_g_property_bind. The object property takes the channel's cached
 * value when there is one; after that, either side's change updates the
 * other. Returns the binding id for xfconf_g_property_unbind.
 */
export function xfconfGPropertyBind(channel: XfconfChannel, path: string, type: XfconfBindingType, object: GObject, property: string): number {
	const id = nextId++;
	const binding: Binding = { id, channel, path, type, object, property, channelSignal: 0, objectSignal: 0, writing: false };
	const cached = channel.getCached<unknown>(path);
	if (cached !== undefined) {
		const converted = convert(type, cached);
		if (converted.ok) object.setProperty(property, converted.value);
	}
	binding.channelSignal = channel.connect('property-changed::' + path, (_channel, _path, value) => {
		// A reset property leaves the object as it is, as xfconf does.
		if (value === undefined) return;
		const converted = convert(type, value);
		if (converted.ok) object.setProperty(property, converted.value);
	});
	binding.objectSignal = object.connect('notify::' + property, () => {
		const current = channel.getCached<unknown>(path);
		const value = object.getProperty<unknown>(property);
		if (JSON.stringify(current) === JSON.stringify(value)) return;
		writeChannel(binding);
	});
	bindings.set(id, binding);
	return id;
}

// xfconf_g_property_bind_gdkrgba
export function xfconfGPropertyBindGdkrgba(channel: XfconfChannel, path: string, object: GObject, property: string): number {
	return xfconfGPropertyBind(channel, path, 'rgba', object, property);
}

// xfconf_g_property_unbind
export function xfconfGPropertyUnbind(id: number): void {
	const binding = bindings.get(id);
	if (!binding) return;
	binding.channel.disconnect(binding.channelSignal);
	binding.object.disconnect(binding.objectSignal);
	bindings.delete(id);
}

// xfconf_g_property_unbind_all
export function xfconfGPropertyUnbindAll(object: GObject): void {
	for (const binding of [...bindings.values()]) if (binding.object === object) xfconfGPropertyUnbind(binding.id);
}
