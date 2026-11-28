// xfce4-notifyd-config/main.c main (), upstream 9031cd94, as built for
// vibeOS (wasm/xfce/patches/xfce4-notifyd-9031cd94-broadway.patch: no
// GtkPlug, --socket-id is accepted and ignored). gtk_init_with_args parses
// with GLib 2.86 GOption: help is printed during the parse, errors stop it,
// --version is handled after a successful parse.
// GPL-2.0-only, see ../COPYING.
import type { NativeCliDescriptor } from '../../../vgtk/platform/cli.ts';

// G_LOG_DOMAIN, and VERSION "-" REVISION: the vcs_tag fallback, as in the
// wasm build's .parity/notifyd-wasm/build/xfce-revision.h.
const domain = 'xfce4-notifyd-config';
const versionString = '0.9.7-UNKNOWN';
const bugReport = 'https://gitlab.xfce.org/apps/xfce4-notifyd/-/issues';

export type ConfigCommand =
	| { kind: 'gui'; socketId: number }
	| { kind: 'output'; stdout: string; stderr: string; code: number };

function basename(path: string): string { return path.slice(path.lastIndexOf('/') + 1) || domain; }

// g_option_context_get_help. The widest entry is "-s, --socket-id=SOCKET_ID"
// (23 columns): max_length is 27 and every entry is padded to 31 columns
// before the space that precedes its description. --display is the GDK
// entry flagged G_OPTION_FLAG_IN_MAIN. The wasm GTK is built with
// G_ENABLE_DEBUG, which adds the four debug flag entries to the gtk group.
const gtkEntries: [string, string][] = [
	['--class=CLASS', 'Program class as used by the window manager'],
	['--name=NAME', 'Program name as used by the window manager'],
	['--gdk-debug=FLAGS', 'GDK debugging flags to set'],
	['--gdk-no-debug=FLAGS', 'GDK debugging flags to unset'],
	['--gtk-module=MODULES', 'Load additional GTK+ modules'],
	['--g-fatal-warnings', 'Make all warnings fatal'],
	['--gtk-debug=FLAGS', 'GTK+ debugging flags to set'],
	['--gtk-no-debug=FLAGS', 'GTK+ debugging flags to unset'],
];
function help(prgname: string, which: 'help' | 'help-all' | 'help-gtk'): string {
	const row = (left: string, text: string) => left.padEnd(31) + ' ' + text + '\n';
	const usage = 'Usage:\n  ' + prgname + ' [OPTION\u2026]\n\n';
	const gtk = 'GTK+ Options\n' + gtkEntries.map(([left, text]) => row('  ' + left, text)).join('') + '\n';
	if (which === 'help-gtk') return usage + gtk;
	return usage +
		'Help Options:\n' + row('  -h, --help', 'Show help options') + row('  --help-all', 'Show all help options') +
		row('  --help-gtk', 'Show GTK+ Options') + '\n' + (which === 'help-all' ? gtk : '') +
		'Application Options:\n' + row('  -V, --version', 'Display version information') +
		row('  -s, --socket-id=SOCKET_ID', 'Settings manager socket') + row('  --display=DISPLAY', 'X display to use') + '\n';
}

function version(): string {
	return domain + ' ' + versionString + '\n' +
		'Copyright (c) 2008-2011,2023 Brian Tarricone <brian@tarricone.org>\n' +
		'Copyright (c) 2010 J\u00e9r\u00f4me Guelfucci <jeromeg@xfce.org>\n' +
		'Copyright (c) 2016 Ali Abdallah <ali@xfce.org>\n' +
		'Copyright (c) 2016 Simon Steinbei\u00df <simon@xfce.org>\n' +
		'Released under the terms of the GNU General Public License, version 2\n' +
		'Please report bugs to ' + bugReport + '.\n';
}

// main (): "%s: %s.\n" with the GError message, then the usage hint.
function failure(message: string): ConfigCommand {
	return { kind: 'output', stdout: '', code: 1, stderr: domain + ': ' + message + '.\n' + "Type '" + domain + " --help' for usage.\n" };
}

// GOption parse_int: strtol base 0 over the whole value, int32 range.
function parseInt32(value: string, option: string): number | string {
	const match = /^\s*([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.exec(value);
	if (!value || !match) return 'Cannot parse integer value \u201c' + value + '\u201d for ' + option;
	const digits = match[2];
	const magnitude = /^0[xX]/.test(digits) ? BigInt(digits) : digits.length > 1 && digits.startsWith('0') ? BigInt('0o' + digits.slice(1)) : BigInt(digits);
	const n = match[1] === '-' ? -magnitude : magnitude;
	if (n > 2147483647n || n < -2147483648n) return 'Integer value \u201c' + value + '\u201d for ' + option + ' out of range.';
	return Number(n);
}

// Long options of the main group and the GTK/GDK group; true when the
// option takes a value.
const longOptions: Record<string, boolean> = {
	'version': false, 'socket-id': true, 'display': true, 'class': true, 'name': true,
	'gdk-debug': true, 'gdk-no-debug': true, 'gtk-module': true, 'g-fatal-warnings': false,
	'gtk-debug': true, 'gtk-no-debug': true,
};

export function parseConfigArgs(argv: readonly string[]): ConfigCommand {
	const prgname = basename(argv[0] ?? domain);
	let showVersion = false, socketId = 0;
	const take = (option: string, value: string | undefined): string | undefined => {
		if (option === 'socket-id' || option === 's') {
			const parsed = parseInt32(value ?? '', option === 's' ? '-s' : '--socket-id');
			if (typeof parsed === 'string') return parsed;
			socketId = parsed;
		}
		return undefined;
	};
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') break;
		if (arg.startsWith('--')) {
			const body = arg.slice(2), eq = body.indexOf('=');
			const name = eq === -1 ? body : body.slice(0, eq);
			if (eq === -1 && (name === 'help' || name === 'help-all' || name === 'help-gtk'))
				return { kind: 'output', stdout: help(prgname, name), stderr: '', code: 0 };
			if (!Object.hasOwn(longOptions, name) || (!longOptions[name] && eq !== -1)) return failure('Unknown option ' + arg);
			if (name === 'version') { showVersion = true; continue; }
			if (!longOptions[name]) continue;
			let value: string | undefined;
			if (eq !== -1) value = body.slice(eq + 1);
			else if (i + 1 < argv.length) value = argv[++i];
			else return failure('Missing argument for --' + name);
			const error = take(name, value);
			if (error) return failure(error);
			continue;
		}
		if (arg.startsWith('-') && arg.length > 1) {
			for (const c of arg.slice(1)) {
				if (c === 'h' || c === '?') return { kind: 'output', stdout: help(prgname, 'help'), stderr: '', code: 0 };
				if (c === 'V') { showVersion = true; continue; }
				if (c !== 's') return failure('Unknown option -' + c);
				if (i + 1 >= argv.length) return failure('Missing argument for -s');
				const error = take('s', argv[++i]);
				if (error) return failure(error);
			}
		}
	}
	if (showVersion) return { kind: 'output', stdout: version(), stderr: '', code: 0 };
	return { kind: 'gui', socketId };
}

// Kernel-invoked runs that end before the dialog opens.
export const configCli: NativeCliDescriptor = {
	names: [domain],
	matches: argv => parseConfigArgs(argv).kind === 'output',
	async run(io) {
		const result = parseConfigArgs(io.argv);
		if (result.kind !== 'output') return { code: 1 };
		const encoder = new TextEncoder();
		if (result.stdout) await io.stdout(encoder.encode(result.stdout));
		if (result.stderr) await io.stderr(encoder.encode(result.stderr));
		return { code: result.code };
	},
};
