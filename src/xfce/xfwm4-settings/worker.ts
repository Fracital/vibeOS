// Worker-side launch and signal bridge for the three xfwm4 4.20 dialogs.
// No UI objects or direct WM writes cross this boundary.
import type { ProgramMessage, WorkerContext, WorkerProgram } from '../../vgtk/shell.ts';
import type { SettingMap, SettingValue } from './bindings.ts';
import { XfwmSettings } from './xfwm4-settings.ts';
import { TweaksSettings } from './tweaks-settings.ts';
import { WorkspaceSettings } from './workspace-settings.ts';
import { GuestFontService } from '../../vgtk/platform/choosers.ts';
import { DialogBridge, Help, helpHost } from './help.ts';
import { dialogs, type DialogName, type SettingsProcess } from './cli.ts';
import { GTK_RESPONSE_NO, GTK_RESPONSE_YES, type XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs.ts';

// The launch table lives with the mains in cli.ts; re-exported for the
// modules that imported it from here.
export { dialogs, dialogName, type DialogName, type SettingsProcess } from './cli.ts';

// xfwm4-settings.c xfwm_settings_shortcut_reset_clicked: xfce_dialog_confirm
// (NULL, "gtk-yes", NULL, secondary, "Reset to Defaults"). No title, icon
// dialog-question, "No" (GTK_RESPONSE_NO) and a mixed "Yes" with gtk-yes
// (GTK_RESPONSE_YES).
const resetConfirmSpec: XfceMessageDialogSpec = {
	icon: 'dialog-question',
	primary: 'Reset to Defaults',
	secondary: 'This will reset all shortcuts to their default values. Do you really want to do this?',
	buttons: [
		{ type: 'stock', label: 'No', response: GTK_RESPONSE_NO },
		{ type: 'mixed', icon: 'gtk-yes', label: 'Yes', response: GTK_RESPONSE_YES },
	],
	modal: true,
};

export async function createWorker(context: WorkerContext, dialog: DialogName, process?: SettingsProcess): Promise<WorkerProgram> {
	const {services} = context;
	const channel = services.xfconf.channel('xfwm4');
	const bridge = new DialogBridge((type, payload) => context.send(type, payload as never), services.icons);
	const help = new Help(helpHost(services.fs, services.launcher, services.env, bridge, process?.log),
		dialogs[dialog].help, process?.prgname ?? dialog);
	const publish = (values: SettingMap) => context.send('settings', values);
	const warn = process ? (domain: string, message: string) => process.warn(domain, message) : undefined;
	let model: XfwmSettings | TweaksSettings | WorkspaceSettings;
	if (dialog === 'xfwm4-settings') {
		model = new XfwmSettings(channel, services.xfconf.channel('xfce4-keyboard-shortcuts'), services.fs, services.env,
			publish, themes => context.send('themes', themes.map(theme => ({...theme}))),
			rows => context.send('shortcuts', rows.map(row => ({...row}))));
		await model.constructed();
	} else if (dialog === 'xfwm4-tweaks-settings') {
		model = new TweaksSettings(channel, publish, warn);
		await model.wmTweaksDialogConfigureWidgets();
	} else {
		model = new WorkspaceSettings(channel, publish, rows => context.send('workspace-rows', rows.map(row => [...row])), warn);
		await model.workspaceDialogConfigureWidgets();
	}
	const settings = (): XfwmSettings => {
		if (!(model instanceof XfwmSettings)) throw Error('Not the window manager dialog');
		return model;
	};
	return {
		async receive(message: ProgramMessage) {
			switch (message.type) {
				case 'set': {
					const {key, value} = message.payload as {key: string; value: SettingValue};
					await model.set(key, value);
					break;
				}
				case 'rename': {
					if (!(model instanceof WorkspaceSettings)) throw Error('Not the workspace dialog');
					const {index, name} = message.payload as {index: number; name: string};
					await model.treeviewWsNamesCellEdited(index, name);
					break;
				}
				case 'font-list': {
					settings();
					const home = services.env.HOME;
					const fonts = services.fonts ?? new GuestFontService(services.fs, ['/usr/share/fonts', '/usr/local/share/fonts',
						...(home ? [home + '/.fonts', (services.env.XDG_DATA_HOME ?? home + '/.local/share') + '/fonts'] : [])]);
					context.send('fonts', (await fonts.list()).map(family => ({name: family.name, faces: family.faces.map(face => ({...face}))})));
					break;
				}
				case 'shortcut-clear':
					await settings().shortcutClearClicked(message.payload as string[]);
					break;
				// xfwm_settings_shortcut_reset_clicked: confirm through the shared
				// message dialog, then reset on GTK_RESPONSE_YES.
				case 'shortcut-reset': {
					const model = settings();
					const response = await bridge.run(resetConfirmSpec);
					await model.shortcutResetClicked(response === GTK_RESPONSE_YES);
					break;
				}
				case 'shortcut-validate': {
					const {feature, shortcut} = message.payload as {feature: string; shortcut: string};
					const conflict = await settings().validateShortcut(shortcut, feature);
					context.send('shortcut-validation', {feature, shortcut, conflict: conflict ? {...conflict} : null});
					break;
				}
				case 'shortcut-edit': {
					const {feature, shortcut, replace} = message.payload as {feature: string; shortcut: string; replace: boolean};
					await settings().shortcutRowActivated(feature, shortcut, replace);
					break;
				}
				// libxfce4kbd-private g_warning from the view's capture dialog
				// (xfce_shortcut_dialog_run "Could not grab the keyboard.").
				case 'warn': {
					const {domain, message: text} = message.payload as {domain: string; message: string};
					if (process) process.warn(domain, text);
					else console.warn(text);
					break;
				}
				// The question and error dialogs wait for an 'xfce-dialog-response',
				// which arrives as a later message: it must not hold this queue.
				case 'help':
					void help.show().catch(console.error);
					break;
				case 'xfce-dialog-toggled': {
					const {id, active} = message.payload as {id: number; active: boolean};
					bridge.toggled(id, active);
					break;
				}
				case 'xfce-dialog-response': {
					const {id, response} = message.payload as {id: number; response: number};
					bridge.response(id, response);
					break;
				}
				default: throw Error('Unknown settings message: ' + message.type);
			}
		},
		dispose: () => { bridge.dispose(); model.dispose(); },
	};
}
