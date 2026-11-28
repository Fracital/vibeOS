// xfce4-settings/xfce4-settings-manager/main.c option handling
// (gtk_init_with_args (&argc, &argv, NULL, option_entries,
// GETTEXT_PACKAGE, &error)), upstream aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// SPDX-License-Identifier: GPL-2.0-only
//
// GOption parsing, help texts, the GTK option group and their errors are
// libxfce4ui's planGtkProgram (src/xfce/libxfce4ui/gtk-cli.ts).
import { planGtkProgram, printUsageError, type GtkProgramPlan, type GtkProgramSpec } from '../../libxfce4ui/gtk-cli.ts';

export type { GtkProgramPlan } from '../../libxfce4ui/gtk-cli.ts';

export const prgname = 'xfce4-settings-manager';

// main.c: g_print ("%s: %s.\n", G_LOG_DOMAIN, error->message) and
// "Type '%s --help' for usage." on stdout.
export const optionError = printUsageError(prgname, 'usage.');

// main.c option_entries
export const managerProgramSpec: GtkProgramSpec = {
	prgname,
	entries: [
		{ long: 'version', short: 'V', arg: 'none', description: 'Version information' },
		{ long: 'dialog', short: 'd', arg: 'string', description: 'Settings dialog to show' },
	],
	error: optionError,
};

// main.c main: VERSION_FULL, xfce_version_string (), COPYRIGHT_YEAR and
// PACKAGE_BUGREPORT of the wasm build (meson.build:12, 270).
export const managerVersion = 'xfce4-settings-manager 4.21.3 (Xfce 4.21)\n\n'
	+ 'Copyright (c) 2008-2026\n'
	+ '\tThe Xfce development team. All rights reserved.\n\n'
	+ 'Please report bugs to <https://gitlab.xfce.org/xfce/xfce4-settings/-/issues>.\n';

// main.c gtk_init_with_args
export function planManagerProgram(argv: readonly string[], env: Readonly<Record<string, string | undefined>>, now?: () => Date): GtkProgramPlan {
	return planGtkProgram(argv, env, managerProgramSpec, now);
}
