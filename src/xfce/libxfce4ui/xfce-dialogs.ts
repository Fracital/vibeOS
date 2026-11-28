// libxfce4ui 4.21.9 libxfce4ui/xfce-dialogs.c: xfce_dialog_show_help,
// xfce_dialog_show_help_with_version and their static helpers
// (xfce_dialog_show_help_auto_toggled, _uri, _response), with
// xfce_dialog_show_error and the button lists of xfce_message_dialog_new.
// LGPL-2.0-or-later. Worker side: no widgets here. The question and error
// dialogs go to the program's view as data (XfceMessageDialogSpec), which
// xfce-dialogs.view.ts builds on vgtk. Generalized from the Task Manager
// port (src/xfce/taskmanager/help.ts on branch claude/reverent-torvalds-454dab).
//
// The spawn path is xfce-spawn.c xfce_spawn_command_line (screen, cmd,
// FALSE, TRUE, TRUE, &error) with the broadway patch
// (wasm/xfce/patches/libxfce4ui-4.21.9-broadway.patch), which only changes
// the background child setup that this call (child_process TRUE) skips.

import { XfceRcConfig, messagesLocale, type RcFiles, type RcEnv } from './xfce-rc.ts';

// meson.build manual-website default, the build's -DMANUAL_WEBSITE
export const manualWebsite = 'https://docs.xfce.org/help.php';
// libxfce4util 4.21.0 xfce_version_string (): VERSION_SHORT
export const xfceVersionShort = '4.21';
export const helpRcResource = 'xfce4/help.rc';

// gtk/gtkdialog.h GtkResponseType
export const GTK_RESPONSE_NONE = -1;
export const GTK_RESPONSE_DELETE_EVENT = -4;
export const GTK_RESPONSE_OK = -5;
export const GTK_RESPONSE_CANCEL = -6;
export const GTK_RESPONSE_CLOSE = -7;
export const GTK_RESPONSE_YES = -8;
export const GTK_RESPONSE_NO = -9;

// One button of xfce_message_dialog_new: a stock button
// (gtk_dialog_add_button, label with mnemonic) or XFCE_BUTTON_TYPE_MIXED
// (xfce_gtk_button_new_mixed: mnemonic label, icon from the theme).
export interface XfceDialogButton {
	type: 'stock' | 'mixed';
	label: string;
	icon?: string;
	response: number;
}

// Everything xfce_message_dialog_new_valist and the caller put on the dialog.
export interface XfceMessageDialogSpec {
	// NULL leaves the window title unset
	title?: string;
	// icon_stock_id: dialog image (GTK_ICON_SIZE_DIALOG) and window icon
	icon?: string;
	primary?: string;
	secondary?: string;
	buttons: XfceDialogButton[];
	// gtk_window_set_modal; xfce_message_dialog (gtk_dialog_run) is modal
	modal: boolean;
	// gtk_dialog_set_default_response, and the button gtk_widget_grab_focus takes
	defaultResponse?: number;
	focusResponse?: number;
	// a check button packed at the end of the content area
	// (gtk_check_button_new_with_mnemonic, halign end, margins 6, hexpand)
	check?: { label: string; active: boolean };
}

export interface HelpRequest {
	// NULL targets the main page of the documentation website
	component?: string;
	page?: string;
	offset?: string;
	// NULL uses xfce_version_string ()
	version?: string;
	// g_get_application_name (); when it equals g_get_prgname () (no
	// g_set_application_name call) the generic primary text is used
	applicationName: string;
	prgname?: string;
	// whether the program passed a transient parent (the dialog is then modal)
	parent?: boolean;
}

export interface HelpHost extends RcFiles {
	env: RcEnv;
	// g_get_current_dir (), for relative PATH entries
	cwd?: string;
	// g_file_test (path, G_FILE_TEST_IS_EXECUTABLE) && !G_FILE_TEST_IS_DIR
	isExecutable(path: string): Promise<boolean>;
	// g_spawn_async with G_SPAWN_SEARCH_PATH; rejects with the GError text,
	// for example "Failed to execute child process \u201cx\u201d (No such file or directory)"
	spawn(argv: string[], env: Record<string, string>): Promise<void>;
	// gtk_show_uri_on_window, used only when xfce-open is not in PATH
	showUri(uri: string): Promise<void>;
	// present the question dialog without blocking; toggled fires on each
	// toggle of the check button; resolves with the response id (-4 when
	// the window is closed)
	question(spec: XfceMessageDialogSpec, toggled: (active: boolean) => void): Promise<number>;
	// xfce_message_dialog: run the dialog, resolve with its response id
	message(spec: XfceMessageDialogSpec): Promise<number>;
}

// hosts that printed the startup notification g_message (a g_once per process)
const startupNoticeShown = new WeakSet<object>();

// glib/gutils.c g_find_program_for_path (program, NULL, NULL)
export async function findProgramInPath(host: Pick<HelpHost, 'env' | 'cwd' | 'isExecutable'>, program: string): Promise<string | undefined> {
	const cwd = host.cwd ?? '/';
	const absolute = (path: string) => path.startsWith('/') ? path : cwd.replace(/\/+$/, '') + '/' + path;
	if (program.includes('/')) {
		if (await host.isExecutable(program)) return absolute(program);
		if (program.startsWith('/')) return undefined;
	}
	for (const dir of (host.env.PATH ?? '/bin:/usr/bin:.').split(':')) {
		const path = dir === '' ? program : dir + '/' + program;
		if (await host.isExecutable(path)) return absolute(path);
	}
	return undefined;
}

// glib/gshell.c g_shell_parse_argv for the command xfce_dialog_show_help_uri
// builds: words split on blanks, '...' quoted literally, "..." with \", \\,
// \$, \` and \newline escapes, a backslash outside quotes escaping the next
// character, and "#" starting a comment at the start of a word.
export function shellParseArgv(command: string): string[] {
	const argv: string[] = [];
	let word: string | undefined;
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (c === ' ' || c === '\t' || c === '\n') {
			if (word !== undefined) argv.push(word);
			word = undefined;
		} else if (c === '#' && word === undefined) {
			while (i < command.length && command[i] !== '\n') i++;
		} else if (c === '\'') {
			const end = command.indexOf('\'', i + 1);
			if (end < 0) throw new Error('Text ended before matching quote was found for \'. (The text was \u201c' + command + '\u201d)');
			word = (word ?? '') + command.slice(i + 1, end);
			i = end;
		} else if (c === '"') {
			let text = '';
			let j = i + 1;
			for (; j < command.length && command[j] !== '"'; j++) {
				if (command[j] === '\\' && '"\\$`\n'.includes(command[j + 1] ?? '')) {
					if (command[j + 1] !== '\n') text += command[j + 1];
					j++;
				} else text += command[j];
			}
			if (j >= command.length) throw new Error('Text ended before matching quote was found for ". (The text was \u201c' + command + '\u201d)');
			word = (word ?? '') + text;
			i = j;
		} else if (c === '\\') {
			if (i + 1 >= command.length) throw new Error('Text ended just after a \u201c\\\u201d character. (The text was \u201c' + command + '\u201d)');
			if (command[i + 1] !== '\n') word = (word ?? '') + command[i + 1];
			i++;
		} else word = (word ?? '') + c;
	}
	if (word !== undefined) argv.push(word);
	if (!argv.length) throw new Error('Text was empty (or contained only whitespace)');
	return argv;
}

// the redirect uri xfce_dialog_show_help_with_version builds
export function helpUri(env: RcEnv, request: Pick<HelpRequest, 'component' | 'page' | 'offset' | 'version'>): string {
	// the user's locale without encoding: g_strdelimit (locale, ".", '\0')
	const locale = messagesLocale(env).split('.')[0];
	let uri = manualWebsite + '?version=' + (request.version ?? xfceVersionShort) + '&locale=' + locale;
	if (request.component != null) uri += '&component=' + request.component;
	if (request.page != null) uri += '&page=' + request.page;
	if (request.offset != null) uri += '&offset=' + request.offset;
	return uri;
}

// the primary text, title, buttons and check of the question dialog
export function helpQuestionSpec(request: Pick<HelpRequest, 'applicationName' | 'prgname' | 'parent'>): XfceMessageDialogSpec {
	// try to get a translated name of the application
	const name = request.applicationName === (request.prgname ?? request.applicationName) ? undefined : request.applicationName;
	const primary = name !== undefined ? 'Do you want to read the ' + name + ' manual online?' : 'Do you want to read the manual online?';
	return {
		title: 'Read the manual',
		icon: 'dialog-question',
		primary,
		secondary: 'You will be redirected to the documentation website where the help pages are maintained and translated.',
		buttons: [
			{ type: 'stock', label: '_Cancel', response: GTK_RESPONSE_NO },
			{ type: 'stock', label: '_Read Online', response: GTK_RESPONSE_YES },
		],
		modal: request.parent ?? true,
		defaultResponse: GTK_RESPONSE_YES,
		focusResponse: GTK_RESPONSE_YES,
		check: { label: '_Always go directly to the online documentation', active: false },
	};
}

// xfce-dialogs.c xfce_dialog_show_error
export function errorDialogSpec(primary: string, error?: string): XfceMessageDialogSpec {
	return {
		icon: 'dialog-error',
		primary,
		secondary: error,
		buttons: [{ type: 'mixed', icon: 'window-close-symbolic', label: 'Close', response: GTK_RESPONSE_CLOSE }],
		modal: true,
	};
}

// xfce-dialogs.c xfce_dialog_show_help_auto_toggled
async function showHelpAutoToggled(host: HelpHost, active: boolean): Promise<void> {
	const rc = await XfceRcConfig.open(host, host.env, helpRcResource, false);
	rc.writeBoolEntry('auto-online', active);
	await rc.close();
}

// xfce-dialogs.c xfce_dialog_show_help_uri
export async function showHelpUri(host: HelpHost, uri: string): Promise<void> {
	let error: string | undefined;
	const path = await findProgramInPath(host, 'xfce-open');
	if (path !== undefined) {
		const cmd = path + ' --launch WebBrowser \'' + uri + '\'';
		try {
			// xfce-spawn.c _xfce_spawn_command_line and xfce_spawn_process
			const argv = shellParseArgv(cmd);
			if (!startupNoticeShown.has(host)) {
				startupNoticeShown.add(host);
				// startup notification is X11 only; Broadway is not X11
				host.log?.('message', 'libxfce4ui', 'startup notification not supported for wayland sessions');
			}
			// the child environment without $DESKTOP_STARTUP_ID ($DISPLAY stays off X11)
			const env: Record<string, string> = {};
			for (const [key, value] of Object.entries(host.env)) if (value !== undefined && key !== 'DESKTOP_STARTUP_ID') env[key] = value;
			await host.spawn(argv, env);
		} catch (failure) {
			error = failure instanceof Error ? failure.message : String(failure);
		}
	} else {
		// should never happen, but better safe than worry
		try {
			await host.showUri(uri);
		} catch (failure) {
			error = failure instanceof Error ? failure.message : String(failure);
		}
	}
	if (error !== undefined) await host.message(errorDialogSpec('Failed to open web browser for online documentation', error));
}

// xfce-dialogs.c xfce_dialog_show_help
export function showHelp(host: HelpHost, request: Omit<HelpRequest, 'version'>): Promise<void> {
	return showHelpWithVersion(host, { ...request, version: undefined });
}

// xfce-dialogs.c xfce_dialog_show_help_with_version. Resolves once the
// question is answered and its effects are done (the C returns at once and
// handles the response from the main loop).
export async function showHelpWithVersion(host: HelpHost, request: HelpRequest): Promise<void> {
	// build the redirect uri
	const uri = helpUri(host.env, request);

	// check if we should automatically go online
	const rc = await XfceRcConfig.open(host, host.env, helpRcResource, true);
	const autoOnline = rc.readBoolEntry('auto-online', false);
	await rc.close();
	if (autoOnline) {
		await showHelpUri(host, uri);
		return;
	}

	// each toggle opens, writes and closes help.rc; keep the writes in order
	let writes = Promise.resolve();
	const toggled = (active: boolean) => {
		writes = writes.then(() => showHelpAutoToggled(host, active));
	};
	const response = await host.question(helpQuestionSpec(request), toggled);
	await writes;

	// xfce-dialogs.c xfce_dialog_show_help_response
	if (response === GTK_RESPONSE_YES) await showHelpUri(host, uri);
	// unset auto
	else await showHelpAutoToggled(host, false);
}
