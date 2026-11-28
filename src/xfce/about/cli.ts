// libxfce4ui 4.21.9, xfce4-about/main.c main(), GPL-2.0-or-later, with the
// option handling it inherits from gtk_init_with_args: GLib goption.c
// g_option_context_parse, GTK 3.24 gtk_get_option_group (gtkmain.c,
// gtkmodules.c) and gdk.c gdk_args. Help texts are the exact bytes the
// wasm build prints, since GLib computes them from these same tables.
// Skipped: GDK and GTK debug traces other than the backend probe message
// (GDK_NOTE output of a GDK that does not exist here).

export const aboutVersion = 'xfce4-about 4.21.9 (Xfce 4.21)\n\nCopyright (c) 2008-2026\n\tThe Xfce development team. All rights reserved.\n\nPlease report bugs to <https://gitlab.xfce.org/xfce/libxfce4ui/-/issues>.\n';

const usage = 'Usage:\n  xfce4-about [OPTION\u2026]\n\n';
const helpOptions = 'Help Options:\n  -h, --help               Show help options\n  --help-all               Show all help options\n  --help-gtk               Show GTK+ Options\n\n';
const appOptions = 'Application Options:\n  -V, --version            Version information\n  --display=DISPLAY        X display to use\n\n';
const gtkOptions = (display: boolean) => 'GTK+ Options\n  --class=CLASS            Program class as used by the window manager\n  --name=NAME              Program name as used by the window manager\n'
	+ (display ? '  --display=DISPLAY        X display to use\n' : '')
	+ '  --gdk-debug=FLAGS        GDK debugging flags to set\n  --gdk-no-debug=FLAGS     GDK debugging flags to unset\n  --gtk-module=MODULES     Load additional GTK+ modules\n  --g-fatal-warnings       Make all warnings fatal\n  --gtk-debug=FLAGS        GTK+ debugging flags to set\n  --gtk-no-debug=FLAGS     GTK+ debugging flags to unset\n\n';
export const aboutHelp = { main: usage + helpOptions + appOptions, all: usage + helpOptions + gtkOptions(false) + appOptions, gtk: usage + gtkOptions(true) };

// gdk.c gdk_debug_keys and gtkmain.c gtk_debug_keys, in table order.
const gdkDebugKeys = ['events', 'misc', 'dnd', 'xim', 'nograbs', 'input', 'cursor', 'multihead', 'xinerama', 'draw', 'eventloop', 'frames', 'settings', 'opengl'];
const gtkDebugKeys = ['misc', 'plugsocket', 'text', 'tree', 'updates', 'keybindings', 'multihead', 'modules', 'geometry', 'icontheme', 'printing', 'builder', 'size-request', 'no-css-cache', 'baselines', 'pixel-cache', 'no-pixel-cache', 'interactive', 'touchscreen', 'actions', 'resize', 'layout'];

// glib-init.c debug_key_matches: '_' equals '-', ASCII case-insensitive.
function keyMatches(key: string, token: string): boolean {
	const fold = (text: string) => text.replace(/_/g, '-').replace(/[A-Z]/g, c => c.toLowerCase());
	return fold(key) === fold(token);
}
// glib-init.c g_parse_debug_string, returning the set of matched keys.
export function parseDebugString(value: string, keys: readonly string[], stderr: (text: string) => void): Set<string> {
	const result = new Set<string>();
	if (value.toLowerCase() === 'help') {
		stderr('Supported debug values:' + keys.map(key => ' ' + key).join('') + ' all help\n');
		return result;
	}
	let invert = false;
	for (const token of value.split(/[:;, \t]/)) {
		if (keyMatches('all', token)) invert = true;
		else for (const key of keys) if (keyMatches(key, token)) result.add(key);
	}
	return invert ? new Set(keys.filter(key => !result.has(key))) : result;
}

// gmessages.c g_log_writer_format_fields for a G_LOG_LEVEL_MESSAGE record.
// GLib colors it only when stderr is a terminal (g_log_writer_supports_color).
export function gMessage(domain: string, text: string, now = new Date(), color = true): string {
	const pad = (n: number, width = 2) => String(n).padStart(width, '0');
	const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
	return color
		? domain + '-\x1b[1;32mMessage\x1b[0m: \x1b[34m' + time + '\x1b[0m: ' + text + '\n'
		: domain + '-Message: ' + time + ': ' + text + '\n';
}

export interface AboutOptions { version: boolean; fatalWarnings: boolean; className?: string; name?: string }
export type AboutPlan =
	| { kind: 'exit'; code: number; stdout: string; stderr: string }
	| { kind: 'gui'; stderr: string; options: AboutOptions };

interface Entry { long: string; short?: string; arg: boolean; group: 'main' | 'gtk' }
// Main group: opt_entries. Everything else is GTK's option group, named
// "gtk", so --gtk-<option> aliases resolve against it as well.
const entries: Entry[] = [
	{ long: 'version', short: 'V', arg: false, group: 'main' },
	{ long: 'class', arg: true, group: 'gtk' },
	{ long: 'name', arg: true, group: 'gtk' },
	{ long: 'display', arg: true, group: 'gtk' },
	{ long: 'gdk-debug', arg: true, group: 'gtk' },
	{ long: 'gdk-no-debug', arg: true, group: 'gtk' },
	{ long: 'gtk-module', arg: true, group: 'gtk' },
	{ long: 'g-fatal-warnings', arg: false, group: 'gtk' },
	{ long: 'gtk-debug', arg: true, group: 'gtk' },
	{ long: 'gtk-no-debug', arg: true, group: 'gtk' },
];
const mainEntries = entries.filter(entry => entry.group === 'main');
const gtkEntries = entries.filter(entry => entry.group === 'gtk');

class OptionError extends Error {}

export function planAbout(argv: readonly string[], env: Readonly<Record<string, string>>, now: () => Date = () => new Date(), color = true): AboutPlan {
	let stderr = '';
	const err = (text: string) => { stderr += text; };
	const options: AboutOptions = { version: false, fatalWarnings: false };
	let display: string | undefined;
	let gdkDebug = new Set<string>();
	// gtkmain.c do_pre_parse_initialization seeds the module list from GTK_MODULES.
	const modules: string[] = env.GTK_MODULES ? [env.GTK_MODULES] : [];
	const apply = (entry: Entry, value: string | undefined) => {
		switch (entry.long) {
		case 'version': options.version = true; break;
		case 'g-fatal-warnings': options.fatalWarnings = true; break;
		case 'class': options.className = value; break;
		case 'name': options.name = value; break;
		case 'display': display = value; break;
		case 'gtk-module': if (value) modules.push(value); break;
		case 'gtk-debug': case 'gtk-no-debug': parseDebugString(value ?? '', gtkDebugKeys, err); break;
		case 'gdk-debug': case 'gdk-no-debug': {
			const flags = parseDebugString(value ?? '', gdkDebugKeys, err);
			if (!flags.size && value) throw new OptionError('Error parsing option --' + entry.long);
			if (entry.long === 'gdk-debug') gdkDebug = new Set([...gdkDebug, ...flags]);
			else for (const flag of flags) gdkDebug.delete(flag);
			break;
		}
		}
	};
	// goption.c parse_long_option over one group; returns the last argv
	// index consumed, or undefined when no entry of the group matches.
	const parseLong = (group: Entry[], name: string, index: number): number | undefined => {
		for (const entry of group) {
			if (!entry.arg && name === entry.long) { apply(entry, undefined); return index; }
			if (!name.startsWith(entry.long) || (name.length !== entry.long.length && name[entry.long.length] !== '=')) continue;
			if (name[entry.long.length] === '=') { apply(entry, name.slice(entry.long.length + 1)); return index; }
			if (index < argv.length - 1) { apply(entry, argv[index + 1]); return index + 1; }
			throw new OptionError('Missing argument for --' + entry.long);
		}
		return undefined;
	};
	const help = (text: string): AboutPlan => ({ kind: 'exit', code: 0, stdout: text, stderr });
	try {
		let stop = false;
		for (let i = 1; i < argv.length; i++) {
			const arg = argv[i];
			if (stop || arg[0] !== '-' || arg.length === 1) continue;
			if (arg[1] === '-') {
				const name = arg.slice(2);
				if (!name) { stop = true; continue; }
				if (name === 'help') return help(aboutHelp.main);
				if (name === 'help-all') return help(aboutHelp.all);
				if (name === 'help-gtk') return help(aboutHelp.gtk);
				let next = parseLong(mainEntries, name, i) ?? parseLong(gtkEntries, name, i);
				const dash = name.indexOf('-');
				if (next === undefined && dash > 0 && 'gtk'.startsWith(name.slice(0, dash))) next = parseLong(gtkEntries, name.slice(dash + 1), i);
				if (next === undefined) throw new OptionError('Unknown option ' + arg);
				i = next;
				continue;
			}
			let parsed = false;
			for (const c of arg.slice(1)) {
				if (c === '?' || c === 'h') return help(aboutHelp.main);
				const entry = entries.find(e => e.short === c);
				parsed = Boolean(entry);
				if (!entry) break;
				apply(entry, undefined);
			}
			if (!parsed) throw new OptionError('Unknown option ' + arg);
		}
		// gtkmain.c post_parse_hook opens the default display;
		// gdkdisplaymanager.c notes each backend it tries under GDK_DEBUG=misc.
		if (gdkDebug.has('misc')) err(gMessage('Gdk', 'Trying broadway backend', now(), color));
		// The Broadway build opens only its own session display, never a named one.
		if (display !== undefined) throw new OptionError('Cannot open display: ' + display);
	} catch (error) {
		if (!(error instanceof OptionError)) throw error;
		return { kind: 'exit', code: 1, stdout: 'xfce4-about: ' + error.message + '.\nType \'xfce4-about --help\' for usage information.\n', stderr };
	}
	// gtkmodules.c load_module: the one module this build links in is
	// xfce4-settings' xfsettingsd-gtk-settings-sync (gtk-settings-sync-loader.c,
	// set in GTK_MODULES by vibeos-session.mjs); gail and atk-bridge are
	// skipped without a message; any other name fails to load.
	for (const name of modules.join(':').split(':').filter(Boolean)) {
		if (name === 'gail' || name === 'atk-bridge' || name === 'xfsettingsd-gtk-settings-sync') continue;
		err(gMessage('Gtk', 'Failed to load module "' + name + '": \'gtk_module_display_init\': undefined symbol: gtk_module_display_init', now(), color));
	}
	if (options.version) return { kind: 'exit', code: 0, stdout: aboutVersion, stderr };
	return { kind: 'gui', stderr, options };
}
