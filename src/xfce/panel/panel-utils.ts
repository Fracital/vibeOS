// xfce4-panel e801d6e2, common/panel-utils.c: panel_utils_show_help with
// libxfce4ui's xfce_dialog_show_help_with_version, which it calls.
// Copyright (C) 2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. The GTK helpers of this file belong to the dialogs and
// plugins that call them; this is the part the panel core uses.
import { XfceRcSimple } from './panel-module.ts';
import { XFCE_VERSION_STRING } from './panel-dialogs.ts';

// libxfce4ui MANUAL_WEBSITE
export const MANUAL_WEBSITE = 'https://docs.xfce.org/help.php';

// the redirect uri of xfce_dialog_show_help_with_version
export function panelHelpRedirectUri(env: Readonly<Record<string, string>>, page: string | null, offset: string | null, version: string | null = null): string {
	// setlocale (LC_MESSAGES, NULL) without the encoding
	const locale = (env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C').split('.')[0];
	let uri = MANUAL_WEBSITE + '?version=' + (version ?? XFCE_VERSION_STRING) + '&locale=' + locale;
	uri += '&component=xfce4-panel';
	if (page !== null) uri += '&page=' + page;
	if (offset !== null) uri += '&offset=' + offset;
	return uri;
}

export interface ShowHelpDeps {
	env: Readonly<Record<string, string>>;
	readText(path: string): Promise<string | null>;
	// the "Read the manual" question: true for Read Online
	confirm(primary: string, text: string): Promise<boolean>;
	openUri(uri: string): Promise<void>;
}

// panel_utils_show_help (parent, page, offset)
export async function panelUtilsShowHelp(deps: ShowHelpDeps, page: string | null, offset: string | null): Promise<void> {
	const uri = panelHelpRedirectUri(deps.env, page, offset);
	// xfce_rc_config_open (XFCE_RESOURCE_CONFIG, "xfce4/help.rc", TRUE)
	const config = deps.env.XDG_CONFIG_HOME || (deps.env.HOME ?? '') + '/.config';
	const text = await deps.readText(config + '/xfce4/help.rc');
	if (text !== null && new XfceRcSimple(text, null).readBoolEntry('auto-online', false)) {
		await deps.openUri(uri);
		return;
	}
	// g_get_application_name () is the program name, so the generic text
	if (await deps.confirm('Do you want to read the manual online?', 'You will be redirected to the documentation website where the help pages are maintained and translated.'))
		await deps.openUri(uri);
}
