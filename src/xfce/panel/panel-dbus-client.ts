// xfce4-panel e801d6e2, panel/panel-dbus-client.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. The generated proxy becomes Bus.call on the session bus.
// The functions reject with the D-Bus error (its name in error.name) where
// upstream returns FALSE with a GError.
import type { Bus, Variant } from '../../vgtk/platform/index.ts';
import { PANEL_DBUS_INTERFACE, PANEL_DBUS_NAME, PANEL_DBUS_PATH } from './panel-dbus-service.ts';

type ClientBus = Pick<Bus, 'call'>;

// G_OPTION_ERROR_BAD_VALUE, raised before the call
export class PanelOptionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'GOptionError.BadValue';
	}
}

// panel_dbus_client_get_proxy: a call through the proxy of the panel name
function panelDBusClientGetProxy(bus: ClientBus) {
	return (method: string, signature: string, args: unknown[]) =>
		bus.call(PANEL_DBUS_NAME, PANEL_DBUS_PATH, PANEL_DBUS_INTERFACE, method, signature, args);
}

export async function panelDBusClientDisplayPreferencesDialog(bus: ClientBus, active: number, socketId: number): Promise<void> {
	await panelDBusClientGetProxy(bus)('DisplayPreferencesDialog', 'uu', [active >>> 0, socketId >>> 0]);
}

export async function panelDBusClientDisplayItemsDialog(bus: ClientBus, active: number): Promise<void> {
	await panelDBusClientGetProxy(bus)('DisplayItemsDialog', 'u', [active >>> 0]);
}

export async function panelDBusClientSave(bus: ClientBus): Promise<void> {
	await panelDBusClientGetProxy(bus)('Save', '', []);
}

// arguments are the remaining command line arguments; none sends { "" }
export async function panelDBusClientAddNewItem(bus: ClientBus, pluginName: string, args: readonly string[] | null): Promise<void> {
	await panelDBusClientGetProxy(bus)('AddNewItem', 'sas', [pluginName, args !== null && args.length ? [...args] : ['']]);
}

export type HintType = 'bool' | 'double' | 'int' | 'string' | 'uint';

// panel_dbus_client_gtype_from_string; null is G_TYPE_NONE
export function panelDBusClientGtypeFromString(str: string): HintType | null {
	return str === 'bool' || str === 'double' || str === 'int' || str === 'string' || str === 'uint' ? str : null;
}

// g_ascii_strtoll (value, NULL, 0): optional sign, 0x hex, leading 0 octal,
// stops at the first invalid digit and saturates at the 64-bit range
function asciiStrtoll(text: string): bigint {
	const match = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)/.exec(text);
	if (!match) return 0n;
	const digits = match[2];
	let value = digits.length > 1 && /^0[xX]/.test(digits) ? BigInt(digits) : digits.length > 1 && digits[0] === '0' ? BigInt('0o' + digits.slice(1)) : BigInt(digits);
	if (match[1] === '-') value = -value;
	const max = (1n << 63n) - 1n, min = -(1n << 63n);
	return value > max ? max : value < min ? min : value;
}

// g_ascii_strtod (value, NULL): the longest valid prefix, 0 when none
function asciiStrtod(text: string): number {
	const match = /^\s*[+-]?(?:inf(?:inity)?|nan|0[xX][0-9a-fA-F]*\.?[0-9a-fA-F]*(?:[pP][+-]?\d+)?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/i.exec(text);
	if (!match) return 0;
	const token = match[0].trim().toLowerCase();
	const sign = token.startsWith('-') ? -1 : 1;
	const body = token.replace(/^[+-]/, '');
	if (body.startsWith('inf')) return sign * Infinity;
	if (body === 'nan') return NaN;
	if (body.startsWith('0x')) {
		const [mantissa, exponent = '0'] = body.slice(2).split('p');
		const [whole, fraction = ''] = mantissa.split('.');
		const value = parseInt(whole || '0', 16) + (fraction ? parseInt(fraction, 16) / 16 ** fraction.length : 0);
		return sign * value * 2 ** Number(exponent);
	}
	return Number(token);
}

// the variant panel_dbus_client_plugin_event builds from PLUGIN-NAME:NAME[:TYPE:VALUE]
export function parsePanelEvent(text: string): [string, string, Variant] {
	const tokens = text.split(':');
	if (!(tokens.length === 2 || tokens.length === 4) || !tokens[0] || !tokens[1])
		throw new PanelOptionError('Invalid plugin event syntax specified. Use PLUGIN-NAME:NAME[:TYPE:VALUE].');
	if (tokens.length === 2) return [tokens[0], tokens[1], { signature: 'y', value: 0 }];
	const type = panelDBusClientGtypeFromString(tokens[2]);
	const value = tokens[3];
	switch (type) {
		case 'bool': return [tokens[0], tokens[1], { signature: 'b', value: value === 'true' }];
		case 'double': return [tokens[0], tokens[1], { signature: 'd', value: asciiStrtod(value) }];
		case 'int': return [tokens[0], tokens[1], { signature: 'x', value: asciiStrtoll(value) }];
		case 'string': return [tokens[0], tokens[1], { signature: 's', value }];
		// g_variant_new_uint64 (g_ascii_strtoll ()): a negative value wraps
		case 'uint': return [tokens[0], tokens[1], { signature: 't', value: BigInt.asUintN(64, asciiStrtoll(value)) }];
		default: throw new PanelOptionError('Invalid hint type "' + tokens[2] + '". Valid types are bool, double, int, string and uint.');
	}
}

// panel_dbus_client_plugin_event: resolves with the remote "succeed" result
export async function panelDBusClientPluginEvent(bus: ClientBus, pluginEvent: string): Promise<boolean> {
	const proxy = panelDBusClientGetProxy(bus);
	const [pluginName, name, variant] = parsePanelEvent(pluginEvent);
	const [succeed] = await proxy('PluginEvent', 'ssv', [pluginName, name, variant]);
	return succeed === true;
}

export async function panelDBusClientTerminate(bus: ClientBus, restart: boolean): Promise<void> {
	await panelDBusClientGetProxy(bus)('Terminate', 'b', [restart]);
}
