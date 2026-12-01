// xfconf 4.21.2, xfconf-query/main.c, GPL-2.0-only.
// Copyright (c) 2008 Stephan Arts, 2008 Brian Tarricone.
// GOption parsing and GMainLoop are adapted to argv and AbortSignal.
// Skipped: GLib allocation/free, gettext setup (C locale only), xfconf_init
// and xfconf_shutdown (the shared vgtk client owns its transport).
import { xfconfGtypeFromString, xfconfGvalueFromString, xfconfStringFromGvalue, xfconfBasicGvariantToGtype, gTypeName } from './xfconf-gvaluefuncs.ts';
import type { Variant } from './xfconf-gvaluefuncs.ts';

// Structural contract requested from port-vgtk. No alternate bus or daemon.
export interface QueryChannel {
	getPropertyVariant(path: string): Promise<Variant | undefined>;
	getPropertiesVariants(base?: string): Promise<Record<string, Variant>>;
	setPropertyVariant(path: string, value: Variant): Promise<void>;
	resetProperty(path: string, recursive?: boolean): Promise<void>;
	hasProperty(path: string): Promise<boolean>;
	connect(signal: 'property-changed-variant', callback: (channel: QueryChannel, path: string, value: Variant | undefined) => void): number;
	disconnect(id: number): void;
}
export interface QueryClient {
	channel(name: string): QueryChannel;
	listChannels(): Promise<string[]>;
}
export interface QueryIO {
	stdout(text: string): void;
	stderr(text: string): void;
	signal: AbortSignal;
	// The kernel process id, for GLib log lines.
	pid?: number;
}
export interface QueryOptions {
	version: boolean; list: boolean; verbose: boolean; create: boolean; reset: boolean;
	recursive: boolean; forceArray: boolean; monitor: boolean; toggle: boolean;
	channelName?: string; propertyName?: string; setValue: string[]; type: string[];
}

export function xfconfQueryMonitor(options: QueryOptions, io: QueryIO, changedProperty: string, propertyValue: Variant | undefined): void {
	if (options.propertyName && !changedProperty.startsWith(options.propertyName)) return;
	if (propertyValue) {
		io.stdout(options.verbose
			? 'set: ' + changedProperty + ' (' + (xfconfStringFromGvalue(propertyValue) ?? '(null)') + ')\n'
			: 'set: ' + changedProperty + '\n');
	} else io.stdout('reset: ' + changedProperty + '\n');
}

const bytes = (str: string) => new TextEncoder().encode(str).length;
export function xfconfQueryGetPropnameSize(key: string, size: number): number {
	return Math.max(bytes(key), size);
}
export function xfconfQueryListSorted(contents: string[]): string[] {
	// C locale g_utf8_collate orders by code point, not browser locale.
	return contents.sort(xfconfQueryCompareFunc);
}
export function xfconfQueryListContents(sortedContents: string[], channelContents: Record<string, Variant>, size: number, options: QueryOptions, io: QueryIO): void {
	for (const key of sortedContents) {
		if (options.verbose) {
			const propertyValue = channelContents[key];
			const string = propertyValue.signature !== 'av'
				? xfconfStringFromGvalue(propertyValue) ?? '(null)'
				: '[' + (propertyValue.value as Variant[]).map(item => xfconfStringFromGvalue(item) ?? '').join(',') + ']';
			io.stdout(key + ' '.repeat(size + 2 - bytes(key)) + string + '\n');
		} else io.stdout(key + '\n');
	}
}
export function xfconfQueryPrinterr(io: QueryIO, message: string): number {
	io.stderr(message + '.\n');
	return 1;
}
// gmessages.c g_log_default_handler with stderr not a terminal: a blank line,
// then "(prgname:pid): domain-LEVEL **: HH:MM:SS.mmm: message".
export function gLog(io: QueryIO, domain: string, level: 'WARNING' | 'CRITICAL', message: string): void {
	const now = new Date();
	const two = (n: number) => String(n).padStart(2, '0');
	const time = two(now.getHours()) + ':' + two(now.getMinutes()) + ':' + two(now.getSeconds()) + '.' + String(now.getMilliseconds()).padStart(3, '0');
	io.stderr('\n(xfconf-query:' + (io.pid ?? 0) + '): ' + domain + '-' + level + ' **: ' + time + ': ' + message + '\n');
}

// common/xfconf-gvaluefuncs.c xfconf_basic_gvalue_to_gvariant. GDBus
// converts a 16-bit GVariant type with g_value_get_int or g_value_get_uint,
// which fail their type assertion on XfconfInt16 and XfconfUInt16 and give 0,
// so upstream stores 0 for every int16 and uint16 set. gfloat has no GVariant
// type and is dropped with a warning.
export function xfconfBasicGvalueToGvariant(gtype: string, value: Variant, io: QueryIO): Variant | undefined {
	if (gtype === 'int16') {
		gLog(io, 'GLib-GObject', 'CRITICAL', "g_value_get_int: assertion 'G_VALUE_HOLDS_INT (value)' failed");
		return { signature: 'n', value: 0 };
	}
	if (gtype === 'uint16') {
		gLog(io, 'GLib-GObject', 'CRITICAL', "g_value_get_uint: assertion 'G_VALUE_HOLDS_UINT (value)' failed");
		return { signature: 'q', value: 0 };
	}
	if (gtype === 'float') {
		gLog(io, 'xfconf-common', 'WARNING', "Unable to convert GType 'float' to GVariant");
		return undefined;
	}
	return value;
}

export function xfconfQueryCompareFunc(a: string, b: string): number {
	const aa = Array.from(a, c => c.codePointAt(0)!);
	const bb = Array.from(b, c => c.codePointAt(0)!);
	for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
		if (aa[i] !== bb[i]) return aa[i] - bb[i];
	}
	return aa.length - bb.length;
}

const entries = [
	['version', 'V', 'version', 'Version information'],
	['channel', 'c', 'channelName', 'The channel to query/modify', true],
	['property', 'p', 'propertyName', 'The property to query/modify', true],
	['set', 's', 'setValue', 'The new value to set for the property', true],
	['list', 'l', 'list', 'List properties (or channels if -c is not specified)'],
	['verbose', 'v', 'verbose', 'Print property and value in combination with -l or -m'],
	['create', 'n', 'create', 'Create a new property if it does not already exist'],
	['type', 't', 'type', 'Specify the property value type', true],
	['reset', 'r', 'reset', 'Reset property'],
	['recursive', 'R', 'recursive', 'Recursive (use with -r)'],
	['force-array', 'a', 'forceArray', 'Force array even if only one element'],
	['toggle', 'T', 'toggle', 'Invert an existing boolean property'],
	['monitor', 'm', 'monitor', 'Monitor a channel for property changes'],
] as const;

// goption.c g_option_context_parse: help options act where they appear, a
// short group stops at its first unknown letter and reports the whole
// argument, and an option that takes a value consumes the next argument
// whatever it starts with.
function parseOptions(argv: readonly string[]): QueryOptions | 'help' {
	const options: QueryOptions = { version: false, list: false, verbose: false, create: false,
		reset: false, recursive: false, forceArray: false, monitor: false, toggle: false, setValue: [], type: [] };
	const apply = (key: typeof entries[number][2], value?: string) => {
		if (key === 'setValue' || key === 'type') options[key].push(value!);
		else if (key === 'channelName' || key === 'propertyName') options[key] = value;
		else options[key] = true;
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') break;
		if (arg[0] !== '-' || arg.length === 1) continue;
		if (arg[1] === '-') {
			const name = arg.slice(2);
			if (name === 'help' || name === 'help-all') return 'help';
			const entry = entries.find(e => name === e[0] || (name.startsWith(e[0]) && name[e[0].length] === '='));
			if (!entry) throw Error('Unknown option ' + arg);
			if (!entry[4]) { apply(entry[2]); continue; }
			if (name[entry[0].length] === '=') apply(entry[2], name.slice(entry[0].length + 1));
			else if (i < argv.length - 1) apply(entry[2], argv[++i]);
			else throw Error('Missing argument for --' + entry[0]);
			continue;
		}
		let parsed = false, consumed = i;
		for (const c of arg.slice(1)) {
			if (c === '?' || c === 'h') return 'help';
			const entry = entries.find(e => e[1] === c);
			parsed = Boolean(entry);
			if (!entry) break;
			if (!entry[4]) { apply(entry[2]); continue; }
			if (consumed > i) throw Error('Error parsing option -' + c);
			if (i >= argv.length - 1) throw Error('Missing argument for -' + c);
			consumed = i + 1;
			apply(entry[2], argv[consumed]);
		}
		if (!parsed) throw Error('Unknown option ' + arg);
		i = consumed;
	}
	return options;
}

function printHelp(io: QueryIO): void {
	io.stdout('Usage:\n  xfconf-query [OPTION\u2026] - Xfconf commandline utility\n\nHelp Options:\n  -h, --help            Show help options\n\nApplication Options:\n');
	for (const [name, short, , description] of entries) io.stdout(('  -' + short + ', --' + name).padEnd(24) + description + '\n');
	io.stdout('\n');
}

export async function main(argv: readonly string[], client: QueryClient, io: QueryIO): Promise<number> {
	let options: QueryOptions | 'help';
	try { options = parseOptions(argv); }
	catch (error) { return xfconfQueryPrinterr(io, 'Option parsing failed: ' + (error as Error).message); }
	if (options === 'help') { printHelp(io); return 0; }
	const { version, list, verbose, create, reset, recursive, forceArray, monitor, toggle, channelName, propertyName, setValue, type } = options;
	const fail = (message: string) => xfconfQueryPrinterr(io, message);
	if (version) {
		io.stdout('xfconf-query 4.21.2\n\nCopyright (c) 2008-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/xfconf/-/issues>.\n');
		return 0;
	}
	if (propertyName === undefined && !list && !monitor) return fail('No property specified');
	if (create && reset) return fail('--create and --reset options can not be used together');
	if ((create || reset) && list) return fail('--create and --reset options can not be used together with --list');
	if (channelName === undefined) {
		io.stdout('Channels:\n');
		try { for (const name of (await client.listChannels()).sort(xfconfQueryCompareFunc)) io.stdout('  ' + name + '\n'); }
		catch { return 1; }
		return 0;
	}
	const channel = client.channel(channelName);
	if (monitor) {
		const id = channel.connect('property-changed-variant', (_channel, path, value) => xfconfQueryMonitor(options, io, path, value));
		io.stdout('Start monitoring channel "' + channelName + '":\n\n');
		try {
			await new Promise<void>(resolve => {
				if (io.signal.aborted) resolve();
				else io.signal.addEventListener('abort', () => resolve(), { once: true });
			});
		} finally { channel.disconnect(id); }
		return 130;
	}
	if (propertyName !== undefined && !list) {
		const missing = 'Property "' + propertyName + '" does not exist on channel "' + channelName + '"';
		const set = async (value: Variant) => {
			try { await channel.setPropertyVariant(propertyName, value); return true; }
			catch { return false; }
		};
		if (reset) {
			// C reset returns void, even when the daemon reports an error.
			try { await channel.resetProperty(propertyName, recursive); } catch { /* libxfconf logs separately */ }
		} else if (setValue.length === 0) {
			// xfconf_channel_get_property returns FALSE on any daemon error, an
			// invalid property name included.
			const value = await channel.getPropertyVariant(propertyName).catch(() => undefined);
			if (!value) return fail(missing);
			if (toggle) {
				if (value.signature !== 'b') return fail('--toggle only works with boolean values');
				return await set({ signature: 'b', value: !value.value }) ? 0 : fail('Failed to set property');
			}
			if (value.signature !== 'av') io.stdout((xfconfStringFromGvalue(value) ?? '(unknown)') + '\n');
			else {
				const arr = value.value as Variant[];
				io.stdout('Value is an array with ' + arr.length + ' items:\n\n');
				for (const item of arr) if (item) io.stdout((xfconfStringFromGvalue(item) ?? '(unknown)') + '\n');
			}
		} else {
			const propExists = await channel.hasProperty(propertyName).catch(() => false);
			if (!propExists && !create) return fail(missing + '. If a new property should be created, use the --create option');
			if (!propExists && !type.length) return fail('When creating a new property, the value type must be specified');
			const value = propExists && !type.length ? await channel.getPropertyVariant(propertyName).catch(() => undefined) : undefined;
			if (propExists && !type.length && !value) return fail('Failed to get the existing type for the value');
			if (setValue.length === 1 && !forceArray) {
				const gtype = type.length ? xfconfGtypeFromString(type[0]) : value && xfconfBasicGvariantToGtype(value);
				if (!gtype || gtype === 'empty') return fail('Unable to determine the type of the value');
				if (gtype === 'array') return fail('A value type must be specified to change an array into a single value');
				const converted = xfconfGvalueFromString(gtype, setValue[0]);
				if (!converted) return fail('Unable to convert "' + setValue[0] + '" to type "' + gTypeName(gtype) + '"');
				const variant = xfconfBasicGvalueToGvariant(gtype, converted, io);
				if (!variant || !await set(variant)) return fail('Failed to set property');
			} else {
				const arrOld = !type.length && value?.signature === 'av' ? value.value as Variant[] : undefined;
				const newValues = setValue.length;
				const newTypes = type.length || arrOld?.length || 0;
				if (newValues !== newTypes) return fail('There are ' + newValues + ' new values, but only ' + newTypes + ' types could be determined');
				const arrNew: Variant[] = [];
				for (let i = 0; i < newValues; i++) {
					const gtype = arrOld ? xfconfBasicGvariantToGtype(arrOld[i]) : xfconfGtypeFromString(type[i]);
					if (!gtype || gtype === 'empty') return fail('Unable to determine type of value at index ' + i);
					const converted = xfconfGvalueFromString(gtype, setValue[i]);
					if (!converted) return fail('Unable to convert "' + setValue[i] + '" to type "' + gTypeName(gtype) + '"');
					// xfconf_gvalue_to_gvariant drops an element it cannot convert.
					const variant = converted.signature === 'av' ? undefined : xfconfBasicGvalueToGvariant(gtype, converted, io);
					if (variant) arrNew.push(variant);
				}
				if (!await set({ signature: 'av', value: arrNew })) return fail('Failed to set property');
			}
		}
	}
	if (list) {
		let contents: Record<string, Variant> | undefined;
		// xfconf_channel_get_properties (4.21.2) returns an empty hash, never
		// NULL, when the daemon call fails, so a missing prefix prints nothing.
		try { contents = await channel.getPropertiesVariants(propertyName); } catch { contents = {}; }
		contents ??= {};
		if (contents) {
			const keys = Object.keys(contents);
			const size = verbose ? keys.reduce((size, key) => xfconfQueryGetPropnameSize(key, size), 0) : 0;
			xfconfQueryListContents(xfconfQueryListSorted(keys), contents, size, options, io);
		} else io.stdout('Channel "' + channelName + '" contains no properties.\n');
	}
	return 0;
}
