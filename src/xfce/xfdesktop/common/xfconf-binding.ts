// xfconf 4.21.2 xfconf/xfconf-binding.c, the GObject property bindings
// (xfconf_g_property_bind, xfconf_g_property_bind_gdkrgba,
// xfconf_g_property_unbind, xfconf_g_property_unbind_by_property,
// xfconf_g_property_unbind_all), with the GValue transforms of GLib
// gobject/gvaluetransform.c and xfconf common/xfconf-types.c they rely on.
// SPDX-License-Identifier: LGPL-2.0-or-later
// vgtk GObjects have no GParamSpecs: the binding type stands for both the
// xfconf property type and the object property type unless objectType says
// otherwise, and the default a reset restores (g_param_value_set_default)
// is `defaultValue`, else the object's value when it was bound. A GdkRGBA
// object property holds [red, green, blue, alpha].
import type { GObject } from '../../../vgtk/object.ts';
import type { Variant, XfconfChannel } from '../../../vgtk/platform/index.ts';

export type XfconfBindingType = 'boolean' | 'int' | 'uint' | 'double' | 'string' | 'strv' | 'rgba' | 'enum' | 'int64' | 'uint64';

export interface XfconfBindingOptions {
	/** G_PARAM_SPEC_VALUE_TYPE (pspec), when it is not the xfconf type. */
	objectType?: XfconfBindingType;
	/** The pspec default a removed property resets the object property to. */
	defaultValue?: unknown;
}

// GTypes a channel value or an object property can have.
type GType = XfconfBindingType | 'char' | 'uchar' | 'int16' | 'uint16' | 'ptr-array' | 'invalid';

interface GValue {
	type: GType;
	value: unknown;
}

interface XfconfGBinding {
	channel: XfconfChannel | null;
	xfconfProperty: string;
	xfconfPropertyType: GType;
	channelHandler: number;
	object: GObject | null;
	objectProperty: string;
	objectPropertyType: GType;
	objectHandler: number;
	// g_signal_handler_block on the object handler while the channel value
	// is set on the object
	objectBlocked: number;
	// Writes whose property-changed emission is the blocked one of
	// xfconf_channel_set_property; the JS cache emits it after a lookup.
	pendingEchoes: string[];
	defaultValue: unknown;
}

// static GSList *__bindings, newest first
let bindings: XfconfGBinding[] = [];

const numericTypes = new Set<GType>(['char', 'uchar', 'int', 'uint', 'int64', 'uint64', 'int16', 'uint16']);

// gvaluetransform.c registrations (and xfconf-types.c register_transforms
// for the int16/uint16 types): which src -> dest pairs g_value_transform
// accepts.
function gValueTypeTransformable(src: GType, dest: GType): boolean {
	if (src === dest) return src !== 'invalid';
	if (src === 'int16' || src === 'uint16' || dest === 'int16' || dest === 'uint16') {
		const other = src === 'int16' || src === 'uint16' ? dest : src;
		return numericTypes.has(other) || ['boolean', 'enum', 'double', 'string'].includes(other);
	}
	if (dest === 'string') return numericTypes.has(src) || ['boolean', 'enum', 'double'].includes(src);
	if (numericTypes.has(src)) return numericTypes.has(dest) || ['boolean', 'enum', 'double'].includes(dest);
	if (src === 'boolean') return numericTypes.has(dest) || dest === 'enum';
	if (src === 'enum') return numericTypes.has(dest);
	if (src === 'double') return numericTypes.has(dest);
	return false;
}

function asNumber(value: unknown): number {
	if (typeof value === 'number') return value;
	if (typeof value === 'bigint') return Number(value);
	if (typeof value === 'boolean') return value ? 1 : 0;
	return 0;
}

// The DEFINE_CAST, DEFINE_BOOL_CHECK and DEFINE_SPRINTF transforms: C casts.
function gValueTransform(src: GValue, destType: GType): GValue | null {
	if (!gValueTypeTransformable(src.type, destType)) return null;
	if (src.type === destType) return { type: destType, value: Array.isArray(src.value) ? structuredClone(src.value) : src.value };
	const n = asNumber(src.value);
	switch (destType) {
		case 'boolean': return { type: destType, value: n !== 0 };
		case 'char': return { type: destType, value: (Math.trunc(n) << 24) >> 24 };
		case 'uchar': return { type: destType, value: Math.trunc(n) & 0xff };
		case 'int16': return { type: destType, value: (Math.trunc(n) << 16) >> 16 };
		case 'uint16': return { type: destType, value: Math.trunc(n) & 0xffff };
		case 'int':
		case 'enum': return { type: destType, value: Math.trunc(n) | 0 };
		case 'uint': return { type: destType, value: Math.trunc(n) >>> 0 };
		case 'int64': return { type: destType, value: BigInt.asIntN(64, BigInt(Math.trunc(n))) };
		case 'uint64': return { type: destType, value: BigInt.asUintN(64, BigInt(Math.trunc(n))) };
		case 'double': return { type: destType, value: n };
		case 'string':
			if (src.type === 'boolean') return { type: destType, value: src.value ? 'TRUE' : 'FALSE' };
			if (src.type === 'double') return { type: destType, value: n.toFixed(6) };
			return { type: destType, value: String(typeof src.value === 'bigint' ? src.value : Math.trunc(n)) };
	}
	return null;
}

// xfconf's GVariant to GValue: D-Bus signature to GType.
function gvalueFromVariant(variant: Variant | undefined): GValue {
	if (!variant) return { type: 'invalid', value: undefined };
	const types: Record<string, GType> = {
		b: 'boolean', y: 'uchar', n: 'int16', q: 'uint16', i: 'int', u: 'uint', x: 'int64', t: 'uint64', d: 'double', s: 'string', as: 'strv', av: 'ptr-array',
	};
	const type = types[variant.signature] ?? 'invalid';
	if (type === 'ptr-array') return { type, value: (variant.value as Variant[]).map(item => gvalueFromVariant(item)) };
	return { type, value: structuredClone(variant.value) };
}

// The cached value without its signature: the JS type stands in for it.
function gvalueFromCached(value: unknown): GValue {
	if (value === undefined) return { type: 'invalid', value };
	if (typeof value === 'boolean') return { type: 'boolean', value };
	if (typeof value === 'string') return { type: 'string', value };
	if (typeof value === 'bigint') return { type: value < 0n ? 'int64' : 'uint64', value };
	if (typeof value === 'number') return { type: Number.isInteger(value) && value >= -2147483648 && value <= 2147483647 ? 'int' : 'double', value };
	if (Array.isArray(value)) {
		if (value.every(item => typeof item === 'string')) return { type: 'strv', value: [...value] };
		// numbers in an unsigned array are taken as the doubles a GdkRGBA has
		return { type: 'ptr-array', value: value.map(item => typeof item === 'number' ? { type: 'double', value: item } : gvalueFromCached(item)) };
	}
	return { type: 'invalid', value };
}

function signatureOf(type: GType): string | undefined {
	switch (type) {
		case 'boolean': return 'b';
		case 'uchar': return 'y';
		case 'int16': return 'n';
		case 'uint16': return 'q';
		case 'int': case 'enum': case 'char': return 'i';
		case 'uint': return 'u';
		case 'int64': return 'x';
		case 'uint64': return 't';
		case 'double': return 'd';
		case 'string': return 's';
		case 'strv': return 'as';
		default: return undefined;
	}
}

const echoKey = (value: unknown, signature: string | undefined, element?: string) =>
	JSON.stringify([signature ?? null, element ?? null, value], (_key, item) => typeof item === 'bigint' ? item.toString() + 'n' : item);

function variantEchoKey(variant: Variant | undefined): string {
	if (!variant) return 'reset';
	if (variant.signature === 'av') {
		const items = variant.value as Variant[];
		const element = items.length && items.every(item => item.signature === items[0].signature) ? items[0].signature : undefined;
		return echoKey(items.map(item => item.value), 'av', element);
	}
	return echoKey(variant.value, variant.signature);
}

function writeChannel(binding: XfconfGBinding, value: unknown, signature: string | undefined, element?: string): void {
	const channel = binding.channel!;
	const key = echoKey(value, signature, element);
	binding.pendingEchoes.push(key);
	const settle = () => {
		const index = binding.pendingEchoes.indexOf(key);
		if (index >= 0) binding.pendingEchoes.splice(index, 1);
	};
	void channel.setProperty(binding.xfconfProperty, value as never, signature, element).then(settle, error => {
		settle();
		console.warn(String(error));
	});
}

// xfconf-binding.c xfconf_g_property_object_notify_gdkrgba
function xfconfGPropertyObjectNotifyGdkrgba(binding: XfconfGBinding): void {
	const color = binding.object!.getProperty<unknown>(binding.objectProperty);
	if (!Array.isArray(color)) {
		console.warn('Weird, returned GdkRGBA is NULL');
		return;
	}
	writeChannel(binding, color.slice(0, 4).map(asNumber), 'av', 'd');
}

// xfconf-binding.c xfconf_g_property_object_notify
function xfconfGPropertyObjectNotify(binding: XfconfGBinding): void {
	if (binding.objectBlocked) return;
	if (!binding.object || !binding.channel) return;
	if (binding.objectPropertyType === 'rgba') {
		// we need to handle this in a different way
		xfconfGPropertyObjectNotifyGdkrgba(binding);
		return;
	}
	// this can do auto-conversion for us, but we can't easily tell if the conversion worked
	const src: GValue = { type: binding.objectPropertyType, value: binding.object.getProperty<unknown>(binding.objectProperty) };
	const dst = gValueTransform(src, binding.xfconfPropertyType);
	if (dst) writeChannel(binding, dst.value, signatureOf(binding.xfconfPropertyType));
}

// xfconf-binding.c xfconf_g_property_object_disconnect
function xfconfGPropertyObjectDisconnect(binding: XfconfGBinding): void {
	// remove the binding from the internal list
	bindings = bindings.filter(item => item !== binding);
	binding.object = null;
	if (binding.channel) {
		binding.channel.disconnect(binding.channelHandler);
		xfconfGPropertyChannelDisconnect(binding);
	}
}

// xfconf-binding.c xfconf_g_property_real_update_property_value and
// xfconf_g_property_update_property_value: g_main_context_invoke on the
// owning context runs it at once.
function xfconfGPropertyUpdatePropertyValue(binding: XfconfGBinding, value: unknown): void {
	const object = binding.object;
	if (!object) return;
	binding.objectBlocked++;
	try {
		object.setProperty(binding.objectProperty, value);
	} finally {
		binding.objectBlocked--;
	}
}

// xfconf-binding.c xfconf_g_property_channel_notify_gdkrgba
function xfconfGPropertyChannelNotifyGdkrgba(binding: XfconfGBinding, value: GValue): void {
	if (value.type === 'invalid') return;
	if (value.type !== 'ptr-array') return;
	const arr = value.value as GValue[];
	if (arr.length < 4) return;
	// g_value_get_double on a non-double element is 0
	const color = arr.slice(0, 4).map(item => item.type === 'double' ? asNumber(item.value) : 0);
	xfconfGPropertyUpdatePropertyValue(binding, color);
}

// xfconf-binding.c xfconf_g_property_channel_notify
function xfconfGPropertyChannelNotify(binding: XfconfGBinding, value: GValue): void {
	if (!binding.object) return;
	if (binding.xfconfPropertyType === 'rgba') {
		// we need to handle this in a different way
		xfconfGPropertyChannelNotifyGdkrgba(binding, value);
		return;
	}
	let dst: unknown;
	if (value.type === 'invalid') {
		// try to reset to the object property to the default value. boxed
		// types don't have default, so bail if that's the case.
		if (binding.objectPropertyType === 'strv') return;
		dst = binding.defaultValue;
	} else {
		const transformed = gValueTransform(value, binding.objectPropertyType);
		if (!transformed) {
			console.warn('Unable to transform the value of property "' + binding.objectProperty + '" from type "'
				+ gTypeName(value.type) + '" to "' + gTypeName(binding.objectPropertyType) + '".');
			return;
		}
		dst = transformed.value;
	}
	xfconfGPropertyUpdatePropertyValue(binding, dst);
}

function gTypeName(type: GType): string {
	const names: Record<GType, string> = {
		boolean: 'gboolean', int: 'gint', uint: 'guint', double: 'gdouble', string: 'gchararray', strv: 'GStrv', rgba: 'GdkRGBA',
		enum: 'GEnum', int64: 'gint64', uint64: 'guint64', char: 'gchar', uchar: 'guchar', int16: 'gint16', uint16: 'guint16',
		'ptr-array': 'GPtrArray', invalid: '(null)',
	};
	return names[type];
}

// xfconf-binding.c xfconf_g_property_channel_disconnect
function xfconfGPropertyChannelDisconnect(binding: XfconfGBinding): void {
	binding.channel = null;
	if (binding.object) {
		binding.object.disconnect(binding.objectHandler);
		xfconfGPropertyObjectDisconnect(binding);
	}
}

// xfconf-binding.c xfconf_g_property_init
function xfconfGPropertyInit(channel: XfconfChannel, xfconfProperty: string, xfconfPropertyType: GType, object: GObject, objectProperty: string, objectPropertyType: GType, defaultValue: unknown): number {
	const binding: XfconfGBinding = {
		channel, xfconfProperty, xfconfPropertyType, channelHandler: 0, object, objectProperty, objectPropertyType,
		objectHandler: 0, objectBlocked: 0, pendingEchoes: [],
		defaultValue: defaultValue !== undefined ? defaultValue : object.getProperty<unknown>(objectProperty),
	};

	// monitor object for property changes
	binding.objectHandler = object.connect('notify::' + objectProperty, () => xfconfGPropertyObjectNotify(binding));

	// transfer channel property to the object. The cache answers scalars at
	// once; arrays need their signature, and an uncached property needs the
	// bus, so those arrive a turn later unless the channel spoke first.
	// A channel stand-in without variants (tests' fakes) answers values only.
	const typed = typeof (channel as Partial<XfconfChannel>).getPropertyVariant === 'function';
	const cached = channel.getCached<unknown>(xfconfProperty);
	let heard = false;
	if (cached !== undefined && (!Array.isArray(cached) || !typed)) {
		xfconfGPropertyChannelNotify(binding, gvalueFromCached(cached));
	} else if (typed) {
		void channel.getPropertyVariant(xfconfProperty).then(variant => {
			if (heard || !binding.object || !binding.channel || variant === undefined) return;
			xfconfGPropertyChannelNotify(binding, gvalueFromVariant(variant));
		}, () => undefined);
	}

	// monitor channel for property changes
	const changed = (gvalue: GValue, key: string) => {
		heard = true;
		const echo = binding.pendingEchoes.indexOf(key);
		if (echo >= 0) {
			binding.pendingEchoes.splice(echo, 1);
			return;
		}
		xfconfGPropertyChannelNotify(binding, gvalue);
	};
	binding.channelHandler = typed
		? channel.connect(`property-changed-variant::${xfconfProperty}`, (_channel: XfconfChannel, _path: string, variant: Variant | undefined) =>
			changed(gvalueFromVariant(variant), variantEchoKey(variant)))
		: channel.connect('property-changed::' + xfconfProperty, (_channel: XfconfChannel, _path: string, value: unknown) => {
			const gvalue = gvalueFromCached(value);
			changed(gvalue, value === undefined ? 'reset' : echoKey(value, signatureOf(gvalue.type)));
		});

	// add binding to internal list
	bindings.unshift(binding);

	// we use the channel signal id as binding id
	return binding.channelHandler;
}

/**
 * xfconf_g_property_bind. The object property takes the channel's value;
 * after that either side's change updates the other. Returns the binding
 * id for xfconf_g_property_unbind, or 0.
 */
// xfconf-binding.c xfconf_g_property_bind
export function xfconfGPropertyBind(channel: XfconfChannel, xfconfProperty: string, xfconfPropertyType: XfconfBindingType, object: GObject, objectProperty: string, options: XfconfBindingOptions = {}): number {
	if (!xfconfProperty.startsWith('/')) {
		console.error('xfconf_g_property_bind: assertion \'xfconf_property && *xfconf_property == \'/\'\' failed');
		return 0;
	}
	if (!objectProperty) {
		console.error('xfconf_g_property_bind: assertion \'object_property && *object_property != \'\\0\'\' failed');
		return 0;
	}
	const pspecType: GType = options.objectType ?? xfconfPropertyType;
	if (xfconfPropertyType === 'rgba' || pspecType === 'rgba') {
		if (xfconfPropertyType === 'rgba' && pspecType === 'rgba') return xfconfGPropertyBindGdkrgba(channel, xfconfProperty, object, objectProperty);
		console.warn('Converting from type "' + gTypeName(xfconfPropertyType) + '" to type "' + gTypeName(pspecType) + '" is not supported');
		return 0;
	}
	if (!gValueTypeTransformable(xfconfPropertyType, pspecType) || !gValueTypeTransformable(pspecType, xfconfPropertyType)) {
		if (!gValueTypeTransformable(xfconfPropertyType, pspecType)) {
			console.warn('Converting from type "' + gTypeName(xfconfPropertyType) + '" to type "' + gTypeName(pspecType) + '" is not supported');
		} else {
			console.warn('Converting from type "' + gTypeName(pspecType) + '" to type "' + gTypeName(xfconfPropertyType) + '" is not supported');
		}
		return 0;
	}
	return xfconfGPropertyInit(channel, xfconfProperty, xfconfPropertyType, object, objectProperty, pspecType, options.defaultValue);
}

// xfconf-binding.c xfconf_g_property_bind_gdkrgba
export function xfconfGPropertyBindGdkrgba(channel: XfconfChannel, xfconfProperty: string, object: GObject, objectProperty: string): number {
	if (!xfconfProperty.startsWith('/') || !objectProperty) {
		console.error('xfconf_g_property_bind_gdkrgba: assertion failed');
		return 0;
	}
	return xfconfGPropertyInit(channel, xfconfProperty, 'rgba', object, objectProperty, 'rgba', undefined);
}

// xfconf-binding.c xfconf_g_property_unbind
export function xfconfGPropertyUnbind(id: number): void {
	const binding = bindings.find(item => item.channelHandler === id);
	if (binding) {
		binding.object!.disconnect(binding.objectHandler);
		xfconfGPropertyObjectDisconnect(binding);
	} else {
		console.warn('No binding with id ' + id + ' was found');
	}
}

// xfconf-binding.c xfconf_g_property_unbind_by_property
export function xfconfGPropertyUnbindByProperty(channel: XfconfChannel, xfconfProperty: string, object: GObject, objectProperty: string): void {
	const binding = bindings.find(item => item.object === object && item.channel === channel
		&& item.xfconfProperty === xfconfProperty && item.objectProperty === objectProperty);
	if (binding) {
		binding.object!.disconnect(binding.objectHandler);
		xfconfGPropertyObjectDisconnect(binding);
	} else {
		console.warn('No binding with the given properties was found');
	}
}

// xfconf-binding.c xfconf_g_property_unbind_all
export function xfconfGPropertyUnbindAll(channelOrObject: GObject | XfconfChannel): void {
	const matches = bindings.filter(item => item.object === channelOrObject || item.channel === channelOrObject);
	for (const binding of matches) {
		if (binding.object) binding.object.disconnect(binding.objectHandler);
		xfconfGPropertyObjectDisconnect(binding);
	}
	if (!matches.length) {
		const isChannel = typeof (channelOrObject as XfconfChannel).getCached === 'function';
		console.warn('No bindings were found on the ' + (isChannel ? 'channel' : 'object'));
	}
}
