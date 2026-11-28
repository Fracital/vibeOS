// xfdesktop 4.21.1, settings/main.c 93-117 (37729c47): the option entries
// and gtk_init_with_args. The GOption help text, GTK option group and
// GError texts belong to S2's planGtkProgram (src/xfce/libxfce4ui/gtk-cli.ts);
// until it lands, xfdesktop_settings_plan_pending_s2 below stands in for it
// with the same plan shape and the exit codes of main.c, and prints no help
// text. Replace its body with planGtkProgram(argv, env, xfdesktop_settings_spec).
// SPDX-License-Identifier: GPL-2.0-or-later.

// The GtkProgramSpec / GtkProgramPlan shapes of SHARED-API.md (S2).
export interface GtkProgramOption { long: string; short?: string; arg: 'none' | 'string' | 'int' | 'filename' | 'string-array'; argDescription?: string; description: string; hidden?: boolean }
export interface GtkProgramSpec { prgname: string; parameterString?: string; summary?: string; description?: string; entries: GtkProgramOption[] }
export type GtkProgramPlan =
	| { kind: 'exit'; code: number; stdout: string; stderr: string }
	| { kind: 'gui'; stderr: string; values: Record<string, string | number | boolean | string[]>; rest: string[]; gtk: { className?: string; name?: string; fatalWarnings: boolean } };

// option_entries[] without the X11-only --socket-id; gtk_init_with_args
// gets the parameter string "" and translation domain PACKAGE.
export const xfdesktop_settings_spec: GtkProgramSpec = {
	prgname: 'xfdesktop-settings',
	parameterString: '',
	entries: [
		{long: 'version', short: 'V', arg: 'none', description: 'Version information'},
		{long: 'enable-debug', short: 'e', arg: 'none', description: 'Enable debug messages'},
	],
};

// G_LOG_DOMAIN of the settings program, which main.c prints, not prgname.
const G_LOG_DOMAIN = 'xfdesktop-settings';

// GTK and GDK option group entries; the value-taking ones accept
// "--x=VALUE" or "--x VALUE".
const gtk_value_options = new Set(['display', 'class', 'name', 'gtk-module', 'gtk-debug', 'gtk-no-debug', 'gdk-debug', 'gdk-no-debug']);
const gtk_flag_options = new Set(['g-fatal-warnings']);

// main.c 107-117 on a GError from gtk_init_with_args.
function parse_error(message: string): GtkProgramPlan {
	return {kind: 'exit', code: 1, stdout: '', stderr: G_LOG_DOMAIN + ': ' + message + '.\n' + "Type '" + G_LOG_DOMAIN + " --help' for usage." + '\n'};
}

// Stand-in for S2's planGtkProgram: recognizes the entries above, the help
// options, the GTK group, "--" and grouped short flags. Help prints nothing
// until S2 supplies the GOption text.
export function xfdesktop_settings_plan_pending_s2(argv: readonly string[]): GtkProgramPlan {
	const values: Record<string, boolean> = {};
	const rest: string[] = [argv[0] ?? G_LOG_DOMAIN];
	const gtk: { className?: string; name?: string; fatalWarnings: boolean } = {fatalWarnings: false};
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') { rest.push(...argv.slice(i + 1)); break; }
		if (arg.startsWith('--')) {
			const eq = arg.indexOf('=');
			const name = arg.slice(2, eq < 0 ? undefined : eq);
			if (name === 'help' || name === 'help-all' || name === 'help-gtk') return {kind: 'exit', code: 0, stdout: '', stderr: ''};
			const entry = xfdesktop_settings_spec.entries.find(e => e.long === name);
			if (entry) { values[entry.long] = true; continue; }
			if (gtk_value_options.has(name)) {
				const value: string | undefined = eq < 0 ? argv[++i] : arg.slice(eq + 1);
				if (value === undefined) return parse_error('Missing argument for ' + arg);
				if (name === 'class') gtk.className = value;
				if (name === 'name') gtk.name = value;
				continue;
			}
			if (gtk_flag_options.has(name)) { gtk.fatalWarnings = true; continue; }
			return parse_error('Unknown option ' + arg);
		}
		if (arg.startsWith('-') && arg.length > 1) {
			for (const c of arg.slice(1)) {
				if (c === 'h' || c === '?') return {kind: 'exit', code: 0, stdout: '', stderr: ''};
				const entry = xfdesktop_settings_spec.entries.find(e => e.short === c);
				if (!entry) return parse_error('Unknown option -' + c);
				values[entry.long] = true;
			}
			continue;
		}
		rest.push(arg);
	}
	return {kind: 'gui', stderr: '', values, rest, gtk};
}
