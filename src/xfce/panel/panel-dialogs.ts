// xfce4-panel e801d6e2, panel/panel-dialogs.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. The dialog logic, DOM free; panel-dialogs.view.ts builds
// the widgets. gtk_dialog_run becomes a promise the view resolves.
import type { PanelApplication } from './panel-application.ts';

// meson.build: version, copyright_year, project_namespace; VERSION_FULL is
// VERSION "-" REVISION, and the wasm build's xfce-revision.h has REVISION "aefc3ef"
export const PACKAGE_NAME = 'xfce4-panel';
export const VERSION = '4.21.3-dev';
export const REVISION = 'aefc3ef';
export const VERSION_FULL = VERSION + '-' + REVISION;
export const COPYRIGHT_YEAR = '2026';
export const PACKAGE_BUGREPORT = 'https://gitlab.xfce.org/xfce/xfce4-panel/-/issues';
// xfce_version_string () of libxfce4util 4.21.0: VERSION_SHORT
export const XFCE_VERSION_STRING = '4.21';

// libxfce4util xfce-license.c xfce_builtin_license_GPL
export const XFCE_LICENSE_GPL = 'This program is free software; you can redistribute it and/or modify it\n' +
	'under the terms of the GNU General Public License as published by the Free\n' +
	'Software Foundation; either version 2 of the License, or (at your option)\n' +
	'any later version.\n' +
	'\n' +
	'This program is distributed in the hope that it will be useful, but WITHOUT\n' +
	'ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or\n' +
	'FITNESS FOR A PARTICULAR PURPOSE.  See the GNU General Public License for\n' +
	'more details.\n' +
	'\n' +
	'You should have received a copy of the GNU General Public License along with\n' +
	'this program; if not, write to the Free Software Foundation, Inc., 51 Franklin\n' +
	'Street, Fifth Floor, Boston, MA 02110-1301, USA.\n';

export interface AboutDialogModel {
	authors: string[];
	comments: string;
	copyright: string;
	license: string;
	programName: string;
	translatorCredits: string;
	version: string;
	website: string;
	logoIconName: string;
	// gtk_about_dialog_set_logo_icon_name's 128 px theme lookup, done in the
	// worker where the icon theme lives
	logoIconUrl?: string;
}

// the properties panel_dialogs_show_about sets on the GtkAboutDialog
export function panelDialogsAboutModel(): AboutDialogModel {
	return {
		authors: [
			'Nick Schermer <nick@xfce.org>',
			'Jasper Huijsmans <jasper@xfce.org>',
			'Andrzej Radecki <ndrwrdck@gmail.com>',
			'Simon Steinbeiß <simon@xfce.org>',
			'Gaël Bonithon <gael@xfce.org>',
			'Tic-Tac-Toe <tictactoe@xfce.org>',
		],
		comments: 'The panel of the Xfce Desktop Environment',
		copyright: 'Copyright © 2004-' + COPYRIGHT_YEAR + ' The Xfce development team',
		license: XFCE_LICENSE_GPL,
		programName: PACKAGE_NAME,
		// _("translator-credits") untranslated is hidden by GtkAboutDialog
		translatorCredits: 'translator-credits',
		version: VERSION_FULL,
		website: 'https://docs.xfce.org/xfce/xfce4-panel/start',
		logoIconName: 'org.xfce.panel',
	};
}

export interface AboutDialogActions {
	// panel_tic_tac_toe_show
	showTicTacToe(): void;
	// gtk_widget_hide on the about dialog
	hideDialog(): void;
	// gtk_show_uri_on_window
	showUri(uri: string): Promise<void>;
	showError(primary: string, message: string): void;
}

// panel_dialogs_show_about_email_hook ("activate-link")
export async function panelDialogsShowAboutEmailHook(uri: string, actions: AboutDialogActions): Promise<boolean> {
	if (uri === 'mailto:tictactoe%40xfce.org') {
		actions.showTicTacToe();
		// close the about dialog as its modality will otherwise prevent you from playing
		actions.hideDialog();
		return true;
	}
	try {
		await actions.showUri(uri);
	} catch (error) {
		actions.showError('Unable to open the e-mail address', error instanceof Error ? error.message : String(error));
		return false;
	}
	return true;
}

// CHOOSER_COLUMN_ID, CHOOSER_COLUMN_TEXT
export interface ChoosePanelRow {
	id: number;
	text: string;
}

// panel_dialogs_choose_panel_combo_get_id
export function panelDialogsChoosePanelComboGetId(rows: readonly ChoosePanelRow[], active: number): number {
	return active >= 0 && active < rows.length ? rows[active].id : -1;
}

// panel_dialogs_choose_panel_combo_changed
export function panelDialogsChoosePanelComboChanged(application: PanelApplication, rows: readonly ChoosePanelRow[], active: number): void {
	const panelId = panelDialogsChoosePanelComboGetId(rows, active);
	application.windowSelect(application.getWindow(panelId) ?? null);
}

// the dialog the view runs: "changed" calls back, the promise is gtk_dialog_run
// (true for GTK_RESPONSE_OK) with the final active row
export type ChoosePanelRun = (rows: ChoosePanelRow[], changed: (active: number) => void) => Promise<{ ok: boolean; active: number }>;

// panel_dialogs_choose_panel
export async function panelDialogsChoosePanel(application: PanelApplication, run: ChoosePanelRun): Promise<number> {
	const rows = application.getWindows().map(window => ({ id: window.id, text: 'Panel ' + window.id }));
	let panelId: number;
	try {
		// select first panel (changed will start marching ants)
		panelDialogsChoosePanelComboChanged(application, rows, 0);
		const result = await run(rows, active => panelDialogsChoosePanelComboChanged(application, rows, active));
		panelId = result.ok ? panelDialogsChoosePanelComboGetId(rows, result.active) : -1;
	} catch {
		panelId = -1;
	}
	// unset panel selections
	application.windowSelect(null);
	return panelId;
}

// panel_dialogs_kiosk_warning
export async function panelDialogsKioskWarning(application: PanelApplication, showWarning: (primary: string, text: string) => void): Promise<boolean> {
	const locked = await application.getLocked();
	if (locked)
		showWarning('Modifying the panel is not allowed', 'Because the panel is running in kiosk mode, you are not allowed to make changes to the panel configuration as a regular user');
	return locked;
}

// panel_application_remove_plugin_dialog texts
export function removePluginDialogText(pluginName: string | null): { title: string; primary: string; secondary: string } {
	const url = '<a href="https://gitlab.xfce.org/apps/xfce4-panel-profiles">xfce4-panel-profiles</a>';
	return {
		title: 'Plugin loading failure',
		// g_strdup_printf of a NULL %s prints "(null)"
		primary: 'Plugin "' + (pluginName ?? '(null)') + '" could not be loaded, do you want to remove it from xfce4-panel configuration?',
		secondary: 'This plugin is in the current xfce4-panel configuration but could not be loaded, probably due to an installation issue. If you know what you\'re doing, you can remove it permanently, otherwise you\'d better quit and make a backup of the current configuration using ' + url + ', before checking your installation and trying to start xfce4-panel again.',
	};
}
