// libxfce4ui 4.21.9 libxfce4ui/xfce-dialogs.c: xfce_dialog_show_help and its
// helpers, as xfce4-screenshooter calls them (LGPL-2.0-or-later).
import { XfceRcSimple } from './xfceRc.ts';

// MANUAL_WEBSITE and xfce_version_string () (libxfce4util VERSION_SHORT)
export const MANUAL_WEBSITE = 'https://docs.xfce.org/help.php';
export const XFCE_VERSION_STRING = '4.21';
export const GTK_RESPONSE_YES = -8, GTK_RESPONSE_NO = -9;
export interface HelpServices {
	env: Readonly<Record<string, string>>;
	// xfce_rc_config_open (XFCE_RESOURCE_CONFIG, "xfce4/help.rc", ...)
	readRc(): Promise<string | null>;
	writeRc(text: string): Promise<void>;
	// the "Read the manual" question; always lists each toggle of the check button
	ask(): Promise<{response: number; always: boolean[]}>;
	findProgram(name: string): Promise<string | null>;
	spawn(argv: string[]): Promise<void>;
	showUri(uri: string): Promise<void>;
	error(primary: string, secondary: string | null): Promise<void>;
}
// setlocale (LC_MESSAGES, NULL) without the encoding
export function messagesLocale(env: Readonly<Record<string, string>>): string {
	const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || 'C';
	return locale.split('.')[0] || 'C';
}
export function helpUri(component: string | null, page: string | null, offset: string | null, env: Readonly<Record<string, string>>, version = XFCE_VERSION_STRING): string {
	let uri = MANUAL_WEBSITE + '?version=' + version + '&locale=' + messagesLocale(env);
	if (component !== null) uri += '&component=' + component;
	if (page !== null) uri += '&page=' + page;
	if (offset !== null) uri += '&offset=' + offset;
	return uri;
}
// xfce_dialog_show_help_auto_toggled
async function autoToggled(active: boolean, services: HelpServices): Promise<void> {
	const rc = new XfceRcSimple(await services.readRc(), false);
	rc.writeBoolEntry('auto-online', active);
	await services.writeRc(rc.serialize());
}
// xfce_dialog_show_help_uri
async function showHelpUri(uri: string, services: HelpServices): Promise<void> {
	try {
		const path = await services.findProgram('xfce-open');
		if (path !== null) await services.spawn([path, '--launch', 'WebBrowser', uri]);
		else await services.showUri(uri);
	} catch (error) {
		await services.error('Failed to open web browser for online documentation', String((error as Error)?.message ?? error));
	}
}
// xfce_dialog_show_help_with_version (parent, component, page, offset, NULL)
export async function xfceDialogShowHelp(component: string | null, page: string | null, offset: string | null, services: HelpServices): Promise<void> {
	const uri = helpUri(component, page, offset, services.env);
	const text = await services.readRc();
	if (text !== null && new XfceRcSimple(text, true).readBoolEntry('auto-online', false)) {
		await showHelpUri(uri, services);
		return;
	}
	const {response, always} = await services.ask();
	for (const active of always) await autoToggled(active, services);
	if (response === GTK_RESPONSE_YES) await showHelpUri(uri, services);
	// unset auto
	else await autoToggled(false, services);
}
