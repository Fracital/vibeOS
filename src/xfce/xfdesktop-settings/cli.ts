// xfdesktop 4.21.1, settings/main.c 93-117 (37729c47): the option entries
// and gtk_init_with_args. The GOption help text, GTK option group and GError
// texts are S2's planGtkProgram (src/xfce/libxfce4ui/gtk-cli.ts); this module
// only holds the option_entries[] table and the error formatter main.c uses.
// SPDX-License-Identifier: GPL-2.0-or-later.
import { planGtkProgram, printUsageError, type GtkProgramSpec, type GtkProgramPlan } from '../libxfce4ui/gtk-cli';

export type { GtkProgramPlan } from '../libxfce4ui/gtk-cli';

// option_entries[] without the X11-only --socket-id (the wasm build has no
// ENABLE_X11); gtk_init_with_args (..., "", option_entries, PACKAGE, ...).
// main.c prints a parse error with g_printerr and the suffix "for usage.".
export const xfdesktop_settings_spec: GtkProgramSpec = {
	prgname: 'xfdesktop-settings',
	parameterString: '',
	entries: [
		{long: 'version', short: 'V', arg: 'none', description: 'Version information'},
		{long: 'enable-debug', short: 'e', arg: 'none', description: 'Enable debug messages'},
	],
	error: printUsageError('xfdesktop-settings', 'usage.', 'stderr'),
};

// gtk_init_with_args: parse argv against the spec, the GTK option group and
// the help options. Returns an exit plan (version help or a parse error) or
// a gui plan with the leftover args and the GTK settings.
export function xfdesktop_settings_plan(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): GtkProgramPlan {
	return planGtkProgram(argv, env, xfdesktop_settings_spec);
}
