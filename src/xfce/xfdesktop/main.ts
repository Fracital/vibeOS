// xfdesktop src/main.c, 37729c47.
// Copyright (c) 2004-2009 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// The application object is built by the worker program, which owns its
// platform wiring; main runs it.
import type { XfdesktopApplication } from './xfdesktop-application.ts';
import { xfceSessionClientGetOptionGroup } from './xfce-session-client.ts';

// main.c main. Returns the exit status, or -1 while the application runs
// (g_application_run returns only after quit; the port lifecycle observes it).
export function main(app: XfdesktopApplication, argv: readonly string[], pid?: number): number {
	// xfce_textdomain: the guest runs in C.UTF-8, gettext returns the msgid.
	// gtk_init: the view initializes GTK.
	// ENABLE_FILE_ICONS: xfdesktop_monitor_chooser_ui_register_resource, the
	// GResource the file icon manager's monitor chooser loads its UI from;
	// that dialog is the file icon manager owner's.
	app.addOptionGroup(xfceSessionClientGetOptionGroup(argv, pid));
	const ret = app.run(argv);

	// g_object_unref (app) happens when the run ends (quit).
	return ret;
}
