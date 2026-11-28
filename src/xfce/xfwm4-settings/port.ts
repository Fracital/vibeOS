// Native port of the three xfwm4 4.20.0 settings dialogs, behind
// native-xfwm4-settings=1. Every launch of xfwm4-settings,
// xfwm4-tweaks-settings and xfwm4-workspace-settings is a kernel process
// (cli.ts runSettingsProgram, the mains of the three programs); its window
// is the view below.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts.ts';
import type { ViewContext, ViewProgram } from '../../vgtk/shell.ts';
import { dialogs, runSettingsProgram, type DialogName, type DialogChrome } from './cli.ts';
import { createWorker } from './worker.ts';
import type { MessageDialogRequest } from './dialog-view.ts';
import { TweaksSettingsView } from './tweaks-settings.view.ts';
import { XfwmSettingsView, xfwm4SettingsIcons } from './xfwm4-settings.view.ts';
import { WorkspaceSettingsView } from './workspace-settings.view.ts';
import type { FontFamily } from '../../vgtk/platform/choosers.ts';
import type { SettingMap } from './bindings.ts';
import type { Theme, ShortcutRow } from './xfwm4-settings.ts';
import type { WorkspaceRow } from './workspace-settings.ts';

// The 'dialog' message: a bare dialog name (the old GUI launch) or the
// dialog with what the process read before showing it.
export interface DialogMessage { dialog: DialogName; chrome?: DialogChrome }

export function createView(context: ViewContext): ViewProgram {
	let view: TweaksSettingsView | XfwmSettingsView | WorkspaceSettingsView | undefined;
	return {
		async receive(message) {
			if (message.type === 'dialog') {
				const payload = typeof message.payload === 'string' ? {dialog: message.payload as DialogName} : message.payload as unknown as DialogMessage;
				const dialog = payload.dialog;
				view?.dispose();
				view = undefined;
				if (dialog === 'xfwm4-tweaks-settings') view = new TweaksSettingsView(context);
				else if (dialog === 'xfwm4-workspace-settings') view = new WorkspaceSettingsView(context);
				else if (dialog === 'xfwm4-settings') view = new XfwmSettingsView(context);
				else throw Error('Unknown settings dialog');
				if (payload.chrome) view.configureChrome(payload.chrome);
			} else if (message.type === 'settings') view?.apply(message.payload as SettingMap);
			// xfce_dialog_show_help's question and error, and the shortcut reset
			// confirmation: one XfceMessageDialogSpec the worker sends.
			else if (message.type === 'xfce-dialog') view?.showMessageDialog(message.payload as unknown as MessageDialogRequest);
			else if (message.type === 'workspace-rows' && view instanceof WorkspaceSettingsView) view.setRows(message.payload as unknown as WorkspaceRow[]);
			else if (view instanceof XfwmSettingsView) {
				if (message.type === 'icons') view.setIcons(message.payload as Record<string, string>);
				if (message.type === 'fonts') view.setFonts(message.payload as unknown as FontFamily[]);
				if (message.type === 'themes') view.setThemes(message.payload as unknown as Theme[]);
				if (message.type === 'shortcuts') view.setShortcuts(message.payload as unknown as ShortcutRow[]);
				if (message.type === 'shortcut-validation') {
					const {feature, shortcut, conflict} = message.payload as {feature: string; shortcut: string; conflict: {command: string} | null};
					await view.shortcutValidated(feature, shortcut, conflict);
				}
			}
		},
		dispose: () => view?.dispose(),
	};
}

export function createPort(): NativePortDescriptor {
	return {
		id: 'xfwm4-settings',
		replaces: Object.keys(dialogs),
		busNames: [],
		startup: 'on-demand',
		instancePolicy: 'per-launch',
		view: createView,
		cli: {names: Object.keys(dialogs), run: (io, services, view) => runSettingsProgram(io, services, view, createWorker, {'xfwm4-settings': xfwm4SettingsIcons})},
		// The registry routes every launch of the three names to cli.run.
		start() { throw Error('xfwm4 settings dialogs require a kernel CLI invocation'); },
	};
}
export const port = createPort();
export default port;
