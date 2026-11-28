// Command line handling every XFCE program inherits from gtk_init_with_args:
// GLib 2.86.0 glib/goption.c (help text, g_option_context_parse and its
// error texts), glib/glib-init.c g_parse_debug_string, GTK 3.24.53
// gtk/gtkmain.c (gtk_get_option_group, pre and post parse hooks,
// gtk_init_with_args), gdk/gdk.c (gdk_args, gdk_pre_parse), gtk/gtkutils.c
// gtk_split_file_list and gtk/gtkmodules.c load_module. GLib and GTK are
// LGPL-2.1-or-later. Generalized from the xfce4-about port
// (src/xfce/about/cli.ts on branch claude/infallible-hamilton-a3a712), whose
// help bytes the tests keep.
//
// The wasm GTK is built with G_ENABLE_DEBUG and the Broadway backend only,
// with no X11 and no loadable GTK modules. Only the C locale is modelled:
// TRANSLATE() and _() return their msgid, so the help text is the English
// one with GLib's "[OPTION\u2026]" (U+2026). Skipped, since the wasm session
// never sets them: GDK_NATIVE_WINDOWS (a g_warning carrying a pid),
// GTK_TRACE, GDK_RENDERING, GTK_SLOWDOWN, the setugid check, and
// g_locale_to_utf8 failures on non-UTF-8 argv.

export type GtkProgramArg = 'none' | 'string' | 'int' | 'filename' | 'string-array' | 'filename-array';

export interface GtkProgramOption {
	long: string;
	short?: string;
	arg: GtkProgramArg;
	argDescription?: string;
	description: string;
	// G_OPTION_FLAG_HIDDEN
	hidden?: boolean;
	// G_OPTION_FLAG_REVERSE, for 'none' entries that store FALSE
	reverse?: boolean;
	// G_OPTION_FLAG_NOALIAS
	noAlias?: boolean;
}

export interface GtkProgramError {
	stdout: string;
	stderr: string;
	// main() returns EXIT_FAILURE in every XFCE program checked
	code?: number;
}

export interface GtkProgramSpec {
	// g_get_prgname() at parse time, the basename of argv[0]; empty takes
	// it from argv[0] as g_option_context_parse does
	prgname: string;
	// gtk_init_with_args parameter_string; g_option_context_new turns ""
	// into NULL, so "" and undefined both print no parameter
	parameterString?: string;
	// g_option_context_set_summary and _set_description, which
	// gtk_init_with_args never calls but GOptionContext users may
	summary?: string;
	description?: string;
	entries: GtkProgramOption[];
	// what main() prints when gtk_init_with_args fails with an error; see
	// printUsageError and printTryHelpError. Without it the plan exits 1
	// with no output.
	error?: (message: string) => GtkProgramError;
}

export interface GtkProgramGtk {
	// --class (gdk_set_program_class)
	className?: string;
	// --name (g_set_prgname)
	name?: string;
	// gdk_get_program_class(): --class, else the prgname gdk_pre_parse saw
	// with its first letter upper-cased
	programClass: string;
	// --g-fatal-warnings: g_log_set_always_fatal(WARNING | CRITICAL)
	fatalWarnings: boolean;
	// GDK_DEBUG plus --gdk-debug minus --gdk-no-debug, in table order
	gdkDebug: string[];
	// GTK_DEBUG plus --gtk-debug minus --gtk-no-debug, in table order
	gtkDebug: string[];
	// GTK3_MODULES, GTK_MODULES and every --gtk-module, split and trimmed
	modules: string[];
}

export type GtkProgramValue = string | number | boolean | string[];

export type GtkProgramPlan =
	| { kind: 'exit'; code: number; stdout: string; stderr: string }
	| { kind: 'gui'; stderr: string; values: Record<string, GtkProgramValue>; rest: string[]; prgname: string; gtk: GtkProgramGtk };

// xfce4-about, xfce4-settings-manager and xfdesktop-settings main() on a
// parse error: "<domain>: <message>.\nType '<domain> --help' for <usage>\n"
// with g_print (stdout) or g_printerr (stderr). <usage> is "usage." in
// xfce4-settings and xfdesktop, "usage information." in xfce4-about.
export function printUsageError(domain: string, usage: string, stream: 'stdout' | 'stderr' = 'stdout'): (message: string) => GtkProgramError {
	return message => {
		const text = domain + ': ' + message + '.\n' + 'Type \'' + domain + ' --help\' for ' + usage + '\n';
		return stream === 'stdout' ? { stdout: text, stderr: '' } : { stdout: '', stderr: text };
	};
}

// xfwm4 settings-dialogs main(): g_print of "%s: %s\nTry %s --help to see a
// full list of available command line options.\n" with PACKAGE and
// PACKAGE_NAME (both "xfwm4").
export function printTryHelpError(packageName: string, packageDisplayName = packageName): (message: string) => GtkProgramError {
	return message => ({ stdout: packageName + ': ' + message + '\nTry ' + packageDisplayName + ' --help to see a full list of available command line options.\n', stderr: '' });
}

// gmessages.c g_log_writer_format_fields for a G_LOG_LEVEL_MESSAGE record,
// with the colors the wasm build emits on its stderr.
export function gMessage(domain: string, text: string, now = new Date()): string {
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
	return domain + '-\x1b[1;32mMessage\x1b[0m: \x1b[34m' + time + '\x1b[0m: ' + text + '\n';
}

// gdk.c gdk_debug_keys and gdk_gl_keys, gtkmain.c gtk_debug_keys, in table order.
export const gdkDebugKeys: readonly string[] = ['events', 'misc', 'dnd', 'xim', 'nograbs', 'input', 'cursor', 'multihead', 'xinerama', 'draw', 'eventloop', 'frames', 'settings', 'opengl'];
export const gdkGlKeys: readonly string[] = ['disable', 'always', 'software-draw', 'software-draw-gl', 'software-draw-surface', 'texture-rectangle', 'legacy', 'gles'];
export const gtkDebugKeys: readonly string[] = ['misc', 'plugsocket', 'text', 'tree', 'updates', 'keybindings', 'multihead', 'modules', 'geometry', 'icontheme', 'printing', 'builder', 'size-request', 'no-css-cache', 'baselines', 'pixel-cache', 'no-pixel-cache', 'interactive', 'touchscreen', 'actions', 'resize', 'layout'];

// glib-init.c debug_key_matches
function debugKeyMatches(key: string, token: string): boolean {
	const fold = (text: string) => text.replace(/_/g, '-').replace(/[A-Z]/g, c => c.toLowerCase());
	return fold(key) === fold(token);
}

// glib-init.c g_parse_debug_string, returning the matched keys in table
// order where the C returns their bit mask.
export function parseDebugString(value: string | undefined, keys: readonly string[], stderr: (text: string) => void): string[] {
	if (value == null) return [];
	if (value.toLowerCase() === 'help') {
		stderr('Supported debug values:' + keys.map(key => ' ' + key).join('') + ' all help\n');
		return [];
	}
	const result = new Set<string>();
	let invert = false;
	for (const token of value.split(/[:;, \t]/)) {
		if (debugKeyMatches('all', token)) invert = true;
		else for (const key of keys) if (debugKeyMatches(key, token)) result.add(key);
	}
	return keys.filter(key => invert ? !result.has(key) : result.has(key));
}

// One GOptionEntry. 'callback' is G_OPTION_ARG_CALLBACK without
// G_OPTION_FLAG_NO_ARG or _OPTIONAL_ARG, the only callback form GTK and GDK
// register.
interface Entry {
	long: string;
	short: string;
	arg: GtkProgramArg | 'callback';
	argDescription?: string;
	description: string;
	hidden: boolean;
	inMain: boolean;
	noAlias: boolean;
	reverse: boolean;
	// arg_data: stores a parsed value, or for 'callback' returns false for
	// "Error parsing option" (or throws an OptionError with its own text)
	store: (value: GtkProgramValue, optionName: string) => boolean | void;
}

interface Group {
	name: string;
	description: string;
	helpDescription: string;
	entries: Entry[];
}

interface Context {
	prgname: string;
	parameterString?: string;
	summary?: string;
	description?: string;
	main: Group;
	groups: Group[];
}

class OptionError extends Error {}

// goption.c _g_unichar_get_width and _g_utf8_strwidth: zero width marks
// count 0, East Asian wide and fullwidth characters 2, the rest 1.
function strwidth(text: string): number {
	let width = 0;
	for (const ch of text) {
		const c = ch.codePointAt(0) ?? 0;
		if (/\p{Mn}|\p{Me}|\p{Cf}/u.test(ch) || (c >= 0x1160 && c < 0x1200)) continue;
		if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) || (c >= 0xac00 && c <= 0xd7a3)
			|| (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6)
			|| (c >= 0x1f300 && c <= 0x1f64f) || (c >= 0x20000 && c <= 0x3fffd)) width += 2;
		else width++;
	}
	return width;
}

// goption.c NO_ARG
function noArg(entry: Entry): boolean {
	return entry.arg === 'none';
}

// goption.c calculate_max_length
function calculateMaxLength(group: Group, aliases: Map<Entry, string>): number {
	let maxLength = 0;
	for (const entry of group.entries) {
		if (entry.hidden) continue;
		let len = strwidth(aliases.get(entry) ?? entry.long);
		if (entry.short) len += 4;
		if (!noArg(entry) && entry.argDescription) len += 1 + strwidth(entry.argDescription);
		maxLength = Math.max(maxLength, len);
	}
	return maxLength;
}

// goption.c print_entry
function printEntry(maxLength: number, entry: Entry, shorts: Map<Entry, string>, aliases: Map<Entry, string>): string {
	if (entry.hidden || entry.long === '') return '';
	const longName = aliases.get(entry) ?? entry.long;
	const short = shorts.get(entry) ?? '';
	let str = short ? '  -' + short + ', --' + longName : '  --' + longName;
	if (entry.argDescription) str += '=' + entry.argDescription;
	return str + ' '.repeat(Math.max(0, maxLength + 4 - strwidth(str))) + ' ' + entry.description + '\n';
}

// goption.c group_has_visible_entries
function groupHasVisibleEntries(context: Context, group: Group, mainEntries: boolean): boolean {
	const mainGroup = group === context.main;
	for (const entry of group.entries) {
		if (mainEntries && !mainGroup && !entry.inMain) continue;
		if (entry.long === '') continue;
		if (!entry.hidden && (mainEntries || !entry.inMain)) return true;
	}
	return false;
}

// goption.c group_list_has_visible_entries
function groupListHasVisibleEntries(context: Context, groups: Group[], mainEntries: boolean): boolean {
	return groups.some(group => groupHasVisibleEntries(context, group, mainEntries));
}

// goption.c context_has_h_entry
function contextHasHEntry(context: Context): boolean {
	return [context.main, ...context.groups].some(group => group.entries.some(entry => entry.short === 'h'));
}

// goption.c g_option_context_get_help, with help_enabled TRUE as
// gtk_init_with_args leaves it.
function optionContextGetHelp(context: Context, mainHelp: boolean, group?: Group): string {
	let string = '';
	const rest = context.main.entries.find(entry => entry.long === '');
	string += 'Usage:\n  ' + context.prgname + ' [OPTION\u2026]';
	if (rest?.argDescription) string += ' ' + rest.argDescription;
	if (context.parameterString) string += ' ' + context.parameterString;
	string += '\n\n';
	if (context.summary) string += context.summary + '\n\n';

	// the shadow map: a group entry whose long name an earlier entry took
	// prints as --<group>-<name>, and a repeated short name is not printed
	const shadow = new Set<string>();
	const seen = new Set<string>();
	const shorts = new Map<Entry, string>();
	const aliases = new Map<Entry, string>();
	for (const entry of context.main.entries) {
		shadow.add(entry.long);
		if (seen.has(entry.short)) continue;
		seen.add(entry.short);
		shorts.set(entry, entry.short);
	}
	for (const g of context.groups) {
		for (const entry of g.entries) {
			if (shadow.has(entry.long) && !entry.noAlias) aliases.set(entry, g.name + '-' + entry.long);
			else shadow.add(entry.long);
			if (seen.has(entry.short) && !entry.noAlias) continue;
			seen.add(entry.short);
			shorts.set(entry, entry.short);
		}
	}

	let maxLength = strwidth('-?, --help');
	if (context.groups.length) maxLength = Math.max(maxLength, strwidth('--help-all'));
	maxLength = Math.max(maxLength, calculateMaxLength(context.main, aliases));
	for (const g of context.groups) {
		maxLength = Math.max(maxLength, strwidth('--help-') + strwidth(g.name));
		maxLength = Math.max(maxLength, calculateMaxLength(g, aliases));
	}
	maxLength += 4;

	if (!group) {
		const token = contextHasHEntry(context) ? '?' : 'h';
		string += 'Help Options:\n  -' + token + ', --' + 'help'.padEnd(maxLength - 4) + ' Show help options\n';
		if (context.groups.length) string += '  --' + 'help-all'.padEnd(maxLength) + ' Show all help options\n';
		for (const g of context.groups) {
			if (groupHasVisibleEntries(context, g, false)) string += '  --help-' + g.name.padEnd(maxLength - 5) + ' ' + g.helpDescription + '\n';
		}
		string += '\n';
	}

	if (group) {
		if (groupHasVisibleEntries(context, group, false)) {
			string += group.description + '\n';
			for (const entry of group.entries) string += printEntry(maxLength, entry, shorts, aliases);
			string += '\n';
		}
	} else if (!mainHelp) {
		for (const g of context.groups) {
			if (!groupHasVisibleEntries(context, g, false)) continue;
			string += g.description + '\n';
			for (const entry of g.entries) if (!entry.inMain) string += printEntry(maxLength, entry, shorts, aliases);
			string += '\n';
		}
	}

	if ((mainHelp || !group) && (groupHasVisibleEntries(context, context.main, true) || groupListHasVisibleEntries(context, context.groups, true))) {
		string += 'Application Options:\n';
		for (const entry of context.main.entries) string += printEntry(maxLength, entry, shorts, aliases);
		for (const g of context.groups) for (const entry of g.entries) if (entry.inMain) string += printEntry(maxLength, entry, shorts, aliases);
		string += '\n';
	}

	if (context.description) string += context.description + '\n';
	return string;
}

// C strtol(arg, &end, 0) on wasm32, where long is 32 bits: the value
// (clamped as on ERANGE), whether it consumed the whole string, and ERANGE.
function strtol(arg: string): { value: number; end: boolean; range: boolean } {
	let i = 0;
	while (i < arg.length && ' \t\n\v\f\r'.includes(arg[i])) i++;
	let negative = false;
	if (arg[i] === '+' || arg[i] === '-') negative = arg[i++] === '-';
	let base = 10;
	if (arg[i] === '0' && (arg[i + 1] === 'x' || arg[i + 1] === 'X') && /[0-9a-fA-F]/.test(arg[i + 2] ?? '')) {
		base = 16;
		i += 2;
	} else if (arg[i] === '0') base = 8;
	const start = i;
	let value = 0n;
	for (; i < arg.length; i++) {
		const digit = parseInt(arg[i], 36);
		if (Number.isNaN(digit) || digit >= base) break;
		value = value * BigInt(base) + BigInt(digit);
	}
	// no digits: strtol points end at the start of the string
	if (i === start) return { value: 0, end: arg.length === 0, range: false };
	if (negative) value = -value;
	const range = value > 2147483647n || value < -2147483648n;
	if (range) value = value > 0n ? 2147483647n : -2147483648n;
	return { value: Number(value), end: i === arg.length, range };
}

// goption.c parse_int
function parseInt32(argName: string, arg: string): number {
	const result = strtol(arg);
	if (arg === '' || !result.end) throw new OptionError('Cannot parse integer value \u201c' + arg + '\u201d for ' + argName);
	if (result.range) throw new OptionError('Integer value \u201c' + arg + '\u201d for ' + argName + ' out of range');
	return result.value;
}

// gtkutils.c gtk_split_file_list: ':' separated, trimmed, empty entries
// dropped, a leading "~/" or a lone "~" expanded to the home directory.
function gtkSplitFileList(text: string, home: string): string[] {
	const files: string[] = [];
	for (const part of text.split(':')) {
		let file = part.replace(/^[ \t\n\v\f\r]+|[ \t\n\v\f\r]+$/g, '');
		if (file === '') continue;
		if (file === '~' || file.startsWith('~/')) file = home + file.slice(1);
		files.push(file);
	}
	return files;
}

// gtkmain.c gtk_init_with_args(&argc, &argv, parameter_string, entries,
// domain, &error) plus the main() branch that prints the error and returns
// EXIT_FAILURE. 'gui' means gtk_init_with_args returned TRUE; the port then
// handles its own options (--version and so on) as its main() does.
export function planGtkProgram(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, spec: GtkProgramSpec, now: () => Date = () => new Date()): GtkProgramPlan {
	let stderr = '';
	const err = (text: string) => { stderr += text; };
	const values: Record<string, GtkProgramValue> = {};
	const gtk: GtkProgramGtk = { programClass: '', fatalWarnings: false, gdkDebug: [], gtkDebug: [], modules: [] };
	let gdkDebug: string[] = [];
	let gtkDebug: string[] = [];
	let display: string | undefined;
	let modules = '';
	let modulesSet = false;
	const addModules = (text: string) => {
		modules = modulesSet ? modules + ':' + text : text;
		modulesSet = true;
	};

	// goption.c g_option_context_parse sets the prgname from argv[0]
	const basename = (path: string) => path.replace(/\/+$/, '').split('/').pop() || (path ? '/' : '.');
	const context: Context = {
		prgname: spec.prgname || (argv.length ? basename(argv[0]) : '<unknown>'),
		parameterString: spec.parameterString,
		summary: spec.summary,
		description: spec.description,
		main: { name: '', description: '', helpDescription: '', entries: [] },
		groups: [],
	};

	const gtkEntry = (long: string, arg: Entry['arg'], description: string, argDescription: string | undefined, store: Entry['store'], inMain = false): Entry =>
		({ long, short: '', arg, description, argDescription, hidden: false, inMain, noAlias: false, reverse: false, store });

	// gtkmain.c gtk_get_option_group(FALSE): gdk.c gdk_args (class, name,
	// display, gdk-debug, gdk-no-debug), then gtkmain.c gtk_args.
	const gtkGroup: Group = {
		name: 'gtk',
		description: 'GTK+ Options',
		helpDescription: 'Show GTK+ Options',
		entries: [
			// gdk.c gdk_arg_class_cb
			gtkEntry('class', 'callback', 'Program class as used by the window manager', 'CLASS', value => {
				gtk.className = String(value);
				return true;
			}),
			// gdk.c gdk_arg_name_cb
			gtkEntry('name', 'callback', 'Program name as used by the window manager', 'NAME', value => {
				gtk.name = String(value);
				context.prgname = gtk.name;
				return true;
			}),
			gtkEntry('display', 'string', 'X display to use', 'DISPLAY', value => { display = String(value); }, true),
			// gdk.c gdk_arg_debug_cb
			gtkEntry('gdk-debug', 'callback', 'GDK debugging flags to set', 'FLAGS', value => {
				const flags = parseDebugString(String(value), gdkDebugKeys, err);
				if (!flags.length && value !== '') throw new OptionError('Error parsing option --gdk-debug');
				gdkDebug = gdkDebugKeys.filter(key => gdkDebug.includes(key) || flags.includes(key));
				return true;
			}),
			// gdk.c gdk_arg_no_debug_cb
			gtkEntry('gdk-no-debug', 'callback', 'GDK debugging flags to unset', 'FLAGS', value => {
				const flags = parseDebugString(String(value), gdkDebugKeys, err);
				if (!flags.length && value !== '') throw new OptionError('Error parsing option --gdk-no-debug');
				gdkDebug = gdkDebug.filter(key => !flags.includes(key));
				return true;
			}),
			// gtkmain.c gtk_arg_module_cb
			gtkEntry('gtk-module', 'callback', 'Load additional GTK+ modules', 'MODULES', value => {
				if (value) addModules(String(value));
				return true;
			}),
			gtkEntry('g-fatal-warnings', 'none', 'Make all warnings fatal', undefined, value => { gtk.fatalWarnings = Boolean(value); }),
			// gtkmain.c gtk_arg_debug_cb
			gtkEntry('gtk-debug', 'callback', 'GTK+ debugging flags to set', 'FLAGS', value => {
				const flags = parseDebugString(String(value), gtkDebugKeys, err);
				gtkDebug = gtkDebugKeys.filter(key => gtkDebug.includes(key) || flags.includes(key));
				return true;
			}),
			// gtkmain.c gtk_arg_no_debug_cb
			gtkEntry('gtk-no-debug', 'callback', 'GTK+ debugging flags to unset', 'FLAGS', value => {
				const flags = parseDebugString(String(value), gtkDebugKeys, err);
				gtkDebug = gtkDebug.filter(key => !flags.includes(key));
				return true;
			}),
		],
	};

	// gtk_init_with_args: g_option_context_add_group (gtk group), then
	// g_option_context_add_main_entries (the program's entries).
	context.groups.push(gtkGroup);
	context.main.entries = spec.entries.map(option => ({
		long: option.long,
		short: option.short ?? '',
		arg: option.arg,
		argDescription: option.argDescription,
		description: option.description,
		hidden: Boolean(option.hidden),
		inMain: false,
		noAlias: Boolean(option.noAlias),
		reverse: Boolean(option.reverse),
		store: value => { values[option.long] = value; },
	}));
	// the static defaults of the arg_data variables these programs declare
	for (const option of spec.entries) if (option.arg === 'none') values[option.long] = Boolean(option.reverse);

	// goption.c parse_arg
	const parseArg = (e: Entry, value: string | undefined, optionName: string) => {
		switch (e.arg) {
		case 'none':
			e.store(!e.reverse, optionName);
			return;
		case 'string': case 'filename':
			e.store(value ?? '', optionName);
			return;
		case 'string-array': case 'filename-array': {
			const list = values[e.long];
			e.store([...(Array.isArray(list) ? list : []), value ?? ''], optionName);
			return;
		}
		case 'int':
			e.store(parseInt32(optionName, value ?? ''), optionName);
			return;
		case 'callback':
			if (!e.store(value ?? '', optionName)) throw new OptionError('Error parsing option ' + optionName);
		}
	};

	// argv slots g_option_context_parse nulls out (add_pending_null)
	const consumed = new Set<number>();
	const help = (mainHelp: boolean, group?: Group): GtkProgramPlan => ({ kind: 'exit', code: 0, stdout: optionContextGetHelp(context, mainHelp, group), stderr });

	// goption.c parse_short_option; returns [parsed, new_idx]
	const parseShortOption = (group: Group, idx: number, newIdx: number, arg: string): [boolean, number] => {
		let parsed = false;
		for (const e of group.entries) {
			if (arg !== e.short) continue;
			const optionName = '-' + e.short;
			let value: string | undefined;
			if (!noArg(e)) {
				if (newIdx > idx) throw new OptionError('Error parsing option ' + optionName);
				if (idx >= argv.length - 1) throw new OptionError('Missing argument for ' + optionName);
				value = argv[idx + 1];
				consumed.add(idx + 1);
				newIdx = idx + 1;
			}
			parseArg(e, value, optionName);
			parsed = true;
		}
		return [parsed, newIdx];
	};

	// goption.c parse_long_option; returns [parsed, idx]. An entry that takes
	// an argument does not end the loop, as in the C.
	const parseLongOption = (group: Group, idx: number, arg: string, aliased: boolean): [boolean, number] => {
		let parsed = false;
		for (const e of group.entries) {
			if (idx >= argv.length) return [parsed, idx];
			if (aliased && e.noAlias) continue;
			if (noArg(e) && arg === e.long) {
				parseArg(e, undefined, '--' + e.long);
				consumed.add(idx);
				return [true, idx];
			}
			const len = e.long.length;
			if (!arg.startsWith(e.long) || (arg.length !== len && arg[len] !== '=')) continue;
			consumed.add(idx);
			const optionName = '--' + e.long;
			let value: string;
			if (arg[len] === '=') value = arg.slice(len + 1);
			else if (idx < argv.length - 1) {
				value = argv[idx + 1];
				consumed.add(idx + 1);
				idx++;
			} else throw new OptionError('Missing argument for ' + optionName);
			parseArg(e, value, optionName);
			parsed = true;
		}
		return [parsed, idx];
	};

	try {
		// gtkmain.c pre_parse_hook: do_pre_parse_initialization, which runs
		// gdk.c gdk_pre_parse first
		gtk.programClass = context.prgname ? context.prgname[0].toUpperCase() + context.prgname.slice(1) : context.prgname;
		if (env.GDK_DEBUG != null) gdkDebug = parseDebugString(env.GDK_DEBUG, gdkDebugKeys, err);
		if (env.GDK_GL != null) parseDebugString(env.GDK_GL, gdkGlKeys, err);
		if (env.GTK_DEBUG != null) gtkDebug = parseDebugString(env.GTK_DEBUG, gtkDebugKeys, err);
		if (env.GTK3_MODULES != null) addModules(env.GTK3_MODULES);
		if (env.GTK_MODULES != null) addModules(env.GTK_MODULES);

		// goption.c g_option_context_parse
		let stopParsing = false;
		let separatorPos = 0;
		for (let i = 1; i < argv.length; i++) {
			const current = argv[i];
			if (current[0] !== '-' || current.length < 2 || stopParsing) {
				if (current[0] === '-') separatorPos = 0;
				continue;
			}
			let parsed = false;
			if (current[1] === '-') {
				const arg = current.slice(2);
				if (arg === '') {
					separatorPos = i;
					stopParsing = true;
					continue;
				}
				if (arg === 'help') return help(true);
				if (arg === 'help-all') return help(false);
				if (arg.startsWith('help-')) {
					const group = context.groups.find(g => arg.slice(5) === g.name);
					if (group) return help(false, group);
				}
				[parsed, i] = parseLongOption(context.main, i, arg, false);
				if (parsed) continue;
				for (const group of context.groups) {
					[parsed, i] = parseLongOption(group, i, arg, false);
					if (parsed) break;
				}
				if (parsed) continue;
				const dash = arg.indexOf('-');
				if (dash > 0) {
					for (const group of context.groups) {
						if (!group.name.startsWith(arg.slice(0, dash))) continue;
						[parsed, i] = parseLongOption(group, i, arg.slice(dash + 1), true);
						if (parsed) break;
					}
				}
			} else {
				let newI = i;
				const hasHEntry = contextHasHEntry(context);
				for (const c of current.slice(1)) {
					if (c === '?' || (c === 'h' && !hasHEntry)) return help(true);
					[parsed, newI] = parseShortOption(context.main, i, newI, c);
					if (!parsed) {
						for (const group of context.groups) {
							[parsed, newI] = parseShortOption(group, i, newI, c);
							if (parsed) break;
						}
					}
					if (!parsed) break;
				}
				if (parsed) {
					consumed.add(i);
					i = newI;
				}
			}
			if (!parsed) throw new OptionError('Unknown option ' + argv[i]);
		}
		if (separatorPos > 0) consumed.add(separatorPos);

		// gtkmain.c post_parse_hook: do_post_parse_initialization loads the
		// modules. gtkmodules.c load_module finds no module file in this
		// build; gail and atk-bridge fail silently (module_is_blacklisted).
		gtk.modules = modulesSet ? gtkSplitFileList(modules, env.HOME ?? '') : [];
		for (const name of gtk.modules) {
			if (name === 'gail' || name === 'atk-bridge') continue;
			err(gMessage('Gtk', 'Failed to load module "' + name + '": \'gtk_module_display_init\': undefined symbol: gtk_module_display_init', now()));
		}

		// gtk_init_with_args done: opens the default display, and
		// gdkdisplaymanager.c notes each backend it tries under GDK_DEBUG=misc
		if (gdkDebug.includes('misc')) err(gMessage('Gdk', 'Trying broadway backend', now()));
		// the Broadway build opens only its own session display, never a named one
		if (display !== undefined) throw new OptionError('Cannot open display: ' + display);
	} catch (error) {
		if (!(error instanceof OptionError)) throw error;
		const printed = spec.error?.(error.message) ?? { stdout: '', stderr: '' };
		return { kind: 'exit', code: printed.code ?? 1, stdout: printed.stdout, stderr: stderr + printed.stderr };
	}
	if (gtk.className !== undefined) gtk.programClass = gtk.className;
	gtk.gdkDebug = gdkDebug;
	gtk.gtkDebug = gtkDebug;
	const rest = argv.slice(1).filter((_arg, index) => !consumed.has(index + 1));
	return { kind: 'gui', stderr, values, rest, prgname: context.prgname, gtk };
}
