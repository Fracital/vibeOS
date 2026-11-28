// GLib 2.86 glib/goption.c, the subset gtk_init_with_args uses for
// xfce4-screenshooter: parse, help text and error messages
// (LGPL-2.1-or-later). GTK 3.24 gdk/gdk.c gdk_args and gtk/gtkmain.c gtk_args
// supply the "gtk" group.
export type OptionArg = 'none' | 'int' | 'string' | 'filename' | 'callback';
export interface OptionHooks { stderr(text: string): void }
export interface OptionEntry {
	long: string;
	short?: string;
	inMain?: boolean;
	arg: OptionArg;
	description: string;
	argDescription?: string;
	// G_OPTION_ARG_CALLBACK: returns a GError message to stop parsing
	callback?(value: string, values: OptionValues, hooks: OptionHooks): string | null;
}
export interface OptionGroup { name: string; description: string; helpDescription: string; entries: readonly OptionEntry[] }
export interface OptionContext { prgname: string; main: readonly OptionEntry[]; groups: readonly OptionGroup[] }
export type OptionValues = Map<string, boolean | number | string | string[]>;
export type ParseResult = {kind: 'ok'; values: OptionValues; rest: string[]} | {kind: 'help'; text: string} | {kind: 'error'; message: string};

// glib-init.c g_parse_debug_string and debug_key_matches
export function parseDebugString(value: string, keys: readonly string[], hooks: OptionHooks): number {
	if (value.toLowerCase() === 'help') {
		hooks.stderr('Supported debug values:' + keys.map(k => ' ' + k).join('') + ' all help\n');
		return 0;
	}
	const norm = (t: string) => t.toLowerCase().replace(/_/g, '-');
	let result = 0, invert = false;
	for (const token of value.split(/[:;, \t]/)) {
		if (norm(token) === 'all') { invert = true; continue; }
		keys.forEach((key, i) => { if (norm(key) === norm(token)) result |= 1 << i; });
	}
	if (invert) result = ((1 << keys.length) - 1) & ~result;
	return result;
}
const gdkDebugKeys = ['events', 'misc', 'dnd', 'xim', 'nograbs', 'input', 'cursor', 'multihead', 'xinerama', 'draw', 'eventloop', 'frames', 'settings', 'opengl'];
const gtkDebugKeys = ['misc', 'plugsocket', 'text', 'tree', 'updates', 'keybindings', 'multihead', 'modules', 'geometry', 'icontheme', 'printing', 'builder', 'size-request', 'no-css-cache', 'baselines', 'pixel-cache', 'no-pixel-cache', 'interactive', 'touchscreen', 'actions', 'resize', 'layout'];
const gdkDebug = (option: string) => (value: string, _values: OptionValues, hooks: OptionHooks) =>
	parseDebugString(value, gdkDebugKeys, hooks) === 0 && value !== '' ? 'Error parsing option ' + option : null;
const gtkDebug = (value: string, _values: OptionValues, hooks: OptionHooks) => { parseDebugString(value, gtkDebugKeys, hooks); return null; };
// gdk_args then gtk_args, as gtk_get_option_group adds them. The session's
// GTK is built with G_ENABLE_DEBUG, so the debug options are present.
export const gtkGroup: OptionGroup = {
	name: 'gtk', description: 'GTK+ Options', helpDescription: 'Show GTK+ Options',
	entries: [
		{long: 'class', arg: 'callback', description: 'Program class as used by the window manager', argDescription: 'CLASS', callback: () => null},
		{long: 'name', arg: 'callback', description: 'Program name as used by the window manager', argDescription: 'NAME', callback: () => null},
		{long: 'display', inMain: true, arg: 'string', description: 'X display to use', argDescription: 'DISPLAY'},
		{long: 'gdk-debug', arg: 'callback', description: 'GDK debugging flags to set', argDescription: 'FLAGS', callback: gdkDebug('--gdk-debug')},
		{long: 'gdk-no-debug', arg: 'callback', description: 'GDK debugging flags to unset', argDescription: 'FLAGS', callback: gdkDebug('--gdk-no-debug')},
		// gtk_arg_module_cb: an empty value adds nothing
		{long: 'gtk-module', arg: 'callback', description: 'Load additional GTK+ modules', argDescription: 'MODULES', callback: (value, values) => {
			if (value) values.set('gtk-module', [...(values.get('gtk-module') as string[] | undefined ?? []), value]);
			return null;
		}},
		{long: 'g-fatal-warnings', arg: 'none', description: 'Make all warnings fatal'},
		{long: 'gtk-debug', arg: 'callback', description: 'GTK+ debugging flags to set', argDescription: 'FLAGS', callback: gtkDebug},
		{long: 'gtk-no-debug', arg: 'callback', description: 'GTK+ debugging flags to unset', argDescription: 'FLAGS', callback: gtkDebug},
	],
};
const noArg = (entry: OptionEntry) => entry.arg === 'none';
// strtol (arg, &end, 0) on a 32-bit long, then the (int) range check.
function parseInt32(arg: string, name: string): number | string {
	const match = /^[ \t\n\v\f\r]*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.exec(arg);
	if (!arg || !match) return 'Cannot parse integer value “' + arg + '” for ' + name;
	const digits = match[2];
	const magnitude = /^0[xX]/.test(digits) ? BigInt(digits) : digits.length > 1 && digits[0] === '0' ? BigInt('0o' + digits.slice(1)) : BigInt(digits);
	const value = match[1] === '-' ? -magnitude : magnitude;
	if (value < -2147483648n || value > 2147483647n) return 'Integer value “' + arg + '” for ' + name + ' out of range';
	return Number(value);
}
function store(values: OptionValues, entry: OptionEntry, value: string | null, name: string, hooks: OptionHooks): string | null {
	if (entry.arg === 'none') { values.set(entry.long, true); return null; }
	if (entry.callback) return entry.callback(value!, values, hooks);
	if (entry.arg === 'int') {
		const parsed = parseInt32(value!, name);
		if (typeof parsed === 'string') return parsed;
		values.set(entry.long, parsed); return null;
	}
	values.set(entry.long, value!); return null;
}
export function parseOptions(context: OptionContext, argv: readonly string[], hooks: OptionHooks = {stderr() {}}): ParseResult {
	const values: OptionValues = new Map(), rest: string[] = [];
	const groups = context.groups;
	const all = [{name: '', entries: context.main}, ...groups];
	const hasH = all.some(group => group.entries.some(entry => entry.short === 'h'));
	let stop = false;
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg[0] !== '-' || arg.length < 2 || stop) { rest.push(arg); continue; }
		if (arg[1] === '-') {
			const name = arg.slice(2);
			if (!name) { stop = true; continue; }
			if (name === 'help') return {kind: 'help', text: getHelp(context, true, null)};
			if (name === 'help-all') return {kind: 'help', text: getHelp(context, false, null)};
			if (name.startsWith('help-')) {
				const group = groups.find(g => g.name === name.slice(5));
				if (group) return {kind: 'help', text: getHelp(context, false, group)};
			}
			let parsed = false;
			const tryGroup = (entries: readonly OptionEntry[], name: string): string | null => {
				for (const entry of entries) {
					if (noArg(entry) && name === entry.long) {
						parsed = true;
						return store(values, entry, null, '--' + entry.long, hooks);
					}
					const len = entry.long.length;
					if (name.startsWith(entry.long) && (name[len] === '=' || name.length === len)) {
						const option = '--' + entry.long;
						let value: string;
						if (name[len] === '=') value = name.slice(len + 1);
						else if (i < argv.length - 1) value = argv[++i];
						else return 'Missing argument for ' + option;
						const error = store(values, entry, value, option, hooks);
						if (error) return error;
						parsed = true;
					}
				}
				return null;
			};
			for (const group of all) {
				const error = tryGroup(group.entries, name);
				if (error) return {kind: 'error', message: error};
				if (parsed) break;
			}
			if (parsed) continue;
			// --<group>-<option>
			const dash = name.indexOf('-');
			if (dash > 0) {
				for (const group of groups) {
					// strncmp (group->name, arg, dash - arg): a group name prefix
					if (group.name.slice(0, dash) !== name.slice(0, dash)) continue;
					const error = tryGroup(group.entries, name.slice(dash + 1));
					if (error) return {kind: 'error', message: error};
					if (parsed) break;
				}
			}
			if (!parsed) return {kind: 'error', message: 'Unknown option ' + arg};
			continue;
		}
		let next = i, parsed = false;
		for (const c of arg.slice(1)) {
			if (c === '?' || (c === 'h' && !hasH)) return {kind: 'help', text: getHelp(context, true, null)};
			parsed = false;
			for (const group of all) {
				for (const entry of group.entries) {
					if (entry.short !== c) continue;
					const option = '-' + c;
					let value: string | null = null;
					if (!noArg(entry)) {
						if (next > i) return {kind: 'error', message: 'Error parsing option ' + option};
						if (i < argv.length - 1) { value = argv[i + 1]; next = i + 1; }
						else return {kind: 'error', message: 'Missing argument for ' + option};
					}
					const error = store(values, entry, value, option, hooks);
					if (error) return {kind: 'error', message: error};
					parsed = true;
				}
				if (parsed) break;
			}
			if (!parsed) break;
		}
		if (!parsed) return {kind: 'error', message: 'Unknown option ' + arg};
		i = next;
	}
	return {kind: 'ok', values, rest};
}
function entryWidth(entry: OptionEntry): number {
	let len = entry.long.length;
	if (entry.short) len += 4;
	if (!noArg(entry) && entry.argDescription) len += 1 + entry.argDescription.length;
	return len;
}
function printEntry(max: number, entry: OptionEntry): string {
	let str = entry.short ? '  -' + entry.short + ', --' + entry.long : '  --' + entry.long;
	if (entry.argDescription) str += '=' + entry.argDescription;
	return str + ' '.repeat(Math.max(0, max + 4 - str.length)) + ' ' + entry.description + '\n';
}
// g_option_context_get_help with no parameter string, summary or description.
export function getHelp(context: OptionContext, mainHelp: boolean, group: OptionGroup | null): string {
	let string = 'Usage:\n  ' + context.prgname + ' [OPTION…]\n\n';
	const groups = context.groups;
	let max = '-?, --help'.length;
	if (groups.length) max = Math.max(max, '--help-all'.length);
	for (const entry of context.main) max = Math.max(max, entryWidth(entry));
	for (const g of groups) {
		max = Math.max(max, '--help-'.length + g.name.length);
		for (const entry of g.entries) max = Math.max(max, entryWidth(entry));
	}
	max += 4;
	const visible = (g: OptionGroup) => g.entries.some(entry => !entry.inMain);
	const pad = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - text.length));
	if (!group) {
		const token = [context.main, ...groups.map(g => g.entries)].some(list => list.some(e => e.short === 'h')) ? '?' : 'h';
		string += 'Help Options:\n  -' + token + ', --' + pad('help', max - 4) + ' Show help options\n';
		if (groups.length) string += '  --' + pad('help-all', max) + ' Show all help options\n';
		for (const g of groups) if (visible(g)) string += '  --help-' + pad(g.name, max - 5) + ' ' + g.helpDescription + '\n';
		string += '\n';
	}
	if (group) {
		if (visible(group)) {
			string += group.description + '\n';
			for (const entry of group.entries) string += printEntry(max, entry);
			string += '\n';
		}
	} else if (!mainHelp) {
		for (const g of groups) {
			if (!visible(g)) continue;
			string += g.description + '\n';
			for (const entry of g.entries) if (!entry.inMain) string += printEntry(max, entry);
			string += '\n';
		}
	}
	if (mainHelp || !group) {
		string += (groups.length ? 'Application Options:' : 'Options:') + '\n';
		for (const entry of context.main) string += printEntry(max, entry);
		for (const g of groups) for (const entry of g.entries) if (entry.inMain) string += printEntry(max, entry);
		string += '\n';
	}
	return string;
}
