// xfce4-settings/xfce4-settings-manager/main.c option handling
// (gtk_init_with_args with option_entries), upstream
// aacc6077e924fc0947b906b5a45e1d86526bb6a1, and the parts of GLib 2.86
// goption.c g_option_context_parse it reaches for the main group.
// SPDX-License-Identifier: GPL-2.0-only
//
// The shared libxfce4ui CLI module (src/xfce/libxfce4ui/gtk-cli.ts,
// planGtkProgram) owns GOption help texts, the GTK option group and its
// parse errors. Until it lands, planManagerProgram parses the main group
// itself and pendingGtkProgram stands in for the rest; once it lands,
// planManagerProgram becomes planGtkProgram (argv, env, managerProgramSpec).

// The planGtkProgram interface of src/xfce/libxfce4ui/gtk-cli.ts.
export interface GtkProgramOption { long: string; short?: string; arg: 'none' | 'string' | 'int' | 'filename' | 'string-array'; argDescription?: string; description: string; hidden?: boolean }
export interface GtkProgramSpec { prgname: string; parameterString?: string; summary?: string; description?: string; entries: GtkProgramOption[] }
export type GtkProgramPlan =
	| { kind: 'exit'; code: number; stdout: string; stderr: string }
	| { kind: 'gui'; stderr: string; values: Record<string, string | number | boolean | string[]>; rest: string[]; gtk: { className?: string; name?: string; fatalWarnings: boolean } };

export const prgname = 'xfce4-settings-manager';

// main.c option_entries
export const managerProgramSpec: GtkProgramSpec = {
	prgname,
	entries: [
		{ long: 'version', short: 'V', arg: 'none', description: 'Version information' },
		{ long: 'dialog', short: 'd', arg: 'string', description: 'Settings dialog to show' },
	],
};

// main.c main: VERSION_FULL, xfce_version_string (), COPYRIGHT_YEAR and
// PACKAGE_BUGREPORT of the wasm build (meson.build:12, 270).
export const managerVersion = 'xfce4-settings-manager 4.21.3 (Xfce 4.21)\n\n'
	+ 'Copyright (c) 2008-2026\n'
	+ '\tThe Xfce development team. All rights reserved.\n\n'
	+ 'Please report bugs to <https://gitlab.xfce.org/xfce/xfce4-settings/-/issues>.\n';

// main.c, the gtk_init_with_args failure branch: g_print to stdout.
export function optionError(message: string): GtkProgramPlan {
	return { kind: 'exit', code: 1, stdout: prgname + ': ' + message + '.\nType \'' + prgname + ' --help\' for usage.\n', stderr: '' };
}

/**
 * Stand-in for planGtkProgram's help output (--help, -h, -?, --help-all,
 * --help-gtk) and the GTK option group (--class, --name, --gtk-module,
 * --g-fatal-warnings, --display, --gtk-<option> aliases). GOption exits 0
 * after printing help; the text comes from planGtkProgram.
 */
export function pendingGtkProgram(_argv: readonly string[], _env: Readonly<Record<string, string>>, _spec: GtkProgramSpec, request: { help: 'main' | 'all' | 'gtk' } | { option: string }): GtkProgramPlan {
	if ('help' in request) return { kind: 'exit', code: 0, stdout: '', stderr: '' };
	return optionError('Unknown option ' + request.option);
}

class OptionError extends Error {}

// goption.c g_option_context_parse over the main group: long options
// (parse_long_option), grouped short options (parse_short_option), "--"
// and positional arguments, which are left in argv and ignored by main.c.
export function planManagerProgram(argv: readonly string[], env: Readonly<Record<string, string>>): GtkProgramPlan {
	const spec = managerProgramSpec;
	const values: Record<string, string | boolean> = {};
	const rest: string[] = [];
	const apply = (entry: GtkProgramOption, value: string | undefined) => {
		values[entry.long] = entry.arg === 'none' ? true : value!;
	};
	try {
		let stop = false;
		for (let i = 1; i < argv.length; i++) {
			const arg = argv[i];
			if (stop || arg[0] !== '-' || arg.length === 1) {
				rest.push(arg);
				continue;
			}
			if (arg[1] === '-') {
				const name = arg.slice(2);
				if (!name) { stop = true; continue; }
				if (name === 'help') return pendingGtkProgram(argv, env, spec, { help: 'main' });
				if (name === 'help-all') return pendingGtkProgram(argv, env, spec, { help: 'all' });
				if (name === 'help-gtk') return pendingGtkProgram(argv, env, spec, { help: 'gtk' });
				let parsed = false;
				for (const entry of spec.entries) {
					if (entry.arg === 'none' && name === entry.long) { apply(entry, undefined); parsed = true; break; }
					const length = entry.long.length;
					if (!name.startsWith(entry.long) || (name.length !== length && name[length] !== '=')) continue;
					if (name[length] === '=') apply(entry, name.slice(length + 1));
					else if (i < argv.length - 1) apply(entry, argv[++i]);
					else throw new OptionError('Missing argument for --' + entry.long);
					parsed = true;
					break;
				}
				if (!parsed) return pendingGtkProgram(argv, env, spec, { option: arg });
				continue;
			}
			// grouped short options: an option with an argument takes the
			// next argv element, so "-dNAME" reads N, A, M, E as options
			let consumed = i, parsed = false;
			for (const c of arg.slice(1)) {
				if (c === '?' || c === 'h') return pendingGtkProgram(argv, env, spec, { help: 'main' });
				const entry = spec.entries.find(e => e.short === c);
				parsed = entry !== undefined;
				if (!entry) break;
				if (entry.arg === 'none') { apply(entry, undefined); continue; }
				if (consumed > i) throw new OptionError('Error parsing option -' + c);
				if (i < argv.length - 1) apply(entry, argv[consumed = i + 1]);
				else throw new OptionError('Missing argument for -' + c);
			}
			if (!parsed) return pendingGtkProgram(argv, env, spec, { option: arg });
			i = consumed;
		}
	} catch (error) {
		if (error instanceof OptionError) return optionError(error.message);
		throw error;
	}
	return { kind: 'gui', stderr: '', values, rest, gtk: { fatalWarnings: false } };
}
