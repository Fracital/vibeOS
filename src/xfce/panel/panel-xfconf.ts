// xfce4-panel e801d6e2, common/panel-xfconf.c.
// Copyright (C) 2009-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. xfconf_g_property_bind over a small object interface: the
// channel value is read into the object, and object changes are written back,
// for the worker models that keep their GObject properties in TS fields.
import type { XfconfChannel } from '../../vgtk/platform/index.ts';

// XFCE_PANEL_CHANNEL_NAME
export const XFCE_PANEL_CHANNEL_NAME = 'xfce4-panel';

// GType of a bound property: its D-Bus signature, or GDK_TYPE_RGBA
export type PanelPropertyType = 'b' | 'u' | 'i' | 'd' | 's' | 'rgba' | 'as';
export interface PanelProperty {
	property: string;
	type: PanelPropertyType;
}

// the GObject side of a binding
export interface PanelBindable {
	getProperty(name: string): unknown;
	setProperty(name: string, value: unknown): void;
	// "notify::name"; returns the disconnect
	connectNotify(name: string, callback: () => void): () => void;
}

type Channel = Pick<XfconfChannel, 'getProperty' | 'setProperty' | 'connect' | 'disconnect'>;

const bindings = new WeakMap<PanelBindable, (() => void)[]>();

// panel_properties_store_value: colors are an array of four doubles (bug #7117)
export async function panelPropertiesStoreValue(channel: Channel, xfconfProperty: string, type: PanelPropertyType, object: PanelBindable, objectProperty: string): Promise<void> {
	const value = object.getProperty(objectProperty);
	if (type !== 'rgba') {
		await channel.setProperty(xfconfProperty, value as Parameters<Channel['setProperty']>[1], type === 'as' ? 'as' : type);
		return;
	}
	const rgba = value as { red: number; green: number; blue: number; alpha: number };
	await channel.setProperty(xfconfProperty, [rgba.red, rgba.green, rgba.blue, rgba.alpha], 'av', 'd');
}

// panel_properties_get_channel: the services own the xfconf connection
export function panelPropertiesGetChannel(xfconf: { channel(name: string): XfconfChannel }): XfconfChannel {
	return xfconf.channel(XFCE_PANEL_CHANNEL_NAME);
}

const fromChannel = (type: PanelPropertyType, value: unknown): unknown => {
	if (type !== 'rgba' || !Array.isArray(value) || value.length !== 4) return value;
	const [red, green, blue, alpha] = value.map(Number);
	return { red, green, blue, alpha };
};

// panel_properties_bind
export async function panelPropertiesBind(channel: Channel, object: PanelBindable, propertyBase: string, properties: readonly PanelProperty[], saveProperties: boolean): Promise<void> {
	if (!propertyBase.startsWith('/')) return;
	const list = bindings.get(object) ?? [];
	bindings.set(object, list);
	for (const prop of properties) {
		const property = propertyBase + '/' + prop.property;
		if (saveProperties) await panelPropertiesStoreValue(channel, property, prop.type, object, prop.property);
		// xfconf_g_property_bind: the channel value first, then both directions
		let applying = false;
		const current = await channel.getProperty(property);
		if (current !== undefined) { applying = true; object.setProperty(prop.property, fromChannel(prop.type, current)); applying = false; }
		const handler = channel.connect('property-changed::' + property, (_channel: unknown, _path: unknown, value: unknown) => {
			if (value === undefined) return;
			applying = true;
			try { object.setProperty(prop.property, fromChannel(prop.type, value)); } finally { applying = false; }
		});
		const unnotify = object.connectNotify(prop.property, () => {
			if (!applying) void panelPropertiesStoreValue(channel, property, prop.type, object, prop.property).catch(error => console.error(error));
		});
		list.push(() => { channel.disconnect(handler); unnotify(); });
	}
}

// panel_properties_unbind: xfconf_g_property_unbind_all
export function panelPropertiesUnbind(object: PanelBindable): void {
	for (const unbind of bindings.get(object)?.splice(0) ?? []) unbind();
}
