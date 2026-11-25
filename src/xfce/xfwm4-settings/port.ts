// On-demand native port, opt-in via native-xfwm4-settings=1.
// Production adapter/registration and pixel parity remain release gates.
import type { NativePortDescriptor, NativePortContext, NativePortHost, NativePortHandle } from '../../vgtk/platform/nativePorts.ts';
import type { ViewContext, ViewProgram } from '../../vgtk/shell.ts';
import { dialogs, dialogName, createWorker, type DialogName } from './worker.ts';
import { TweaksSettingsView } from './tweaks-settings.view.ts';
import { XfwmSettingsView } from './xfwm4-settings.view.ts';
import { WorkspaceSettingsView } from './workspace-settings.view.ts';
import type { FontFamily } from '../../vgtk/platform/choosers.ts';
import type { SettingMap } from './bindings.ts';
import type { Theme, ShortcutRow } from './xfwm4-settings.ts';

export function createView(context: ViewContext): ViewProgram {
	let view: TweaksSettingsView | XfwmSettingsView | WorkspaceSettingsView | undefined;
	return {
		async receive(message) {
			if (message.type === 'dialog') {
				const dialog = message.payload as DialogName;
				view?.dispose();
				view = undefined;
				if (dialog === 'xfwm4-tweaks-settings') view = new TweaksSettingsView(context);
				else if (dialog === 'xfwm4-workspace-settings') view = new WorkspaceSettingsView(context);
				else if (dialog === 'xfwm4-settings') view = new XfwmSettingsView(context);
				else throw Error('Unknown settings dialog');
			} else if (message.type === 'settings') view?.apply(message.payload as SettingMap);
			else if (message.type === 'help-confirm') view?.showHelp((message.payload as {icon:string}).icon);
			else if (message.type === 'help-error') view?.showHelpError(String(message.payload));
			else if (view instanceof XfwmSettingsView) {
				if (message.type === 'shortcut-reset-confirm') view.showReset((message.payload as {icon:string}).icon);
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

async function start(host: NativePortHost, context: NativePortContext): Promise<NativePortHandle> {
	const dialog = dialogName(context.argv);
	// Only Tweaks declares a default height in the upstream Glade.
	await host.openView({title: dialogs[dialog].title,
		...(dialog === 'xfwm4-tweaks-settings' ? {height:480} : {})});
	try {
		context.send('dialog', dialog);
		const worker = await createWorker(context, dialog);
		return {
			receive: message => worker.receive(message),
			dispose: () => worker.dispose?.(),
		};
	} catch (error) {
		await host.closeView();
		throw error;
	}
}

export function createPort(): NativePortDescriptor {
	return {
		id: 'xfwm4-settings',
		replaces: Object.keys(dialogs),
		busNames: [],
		startup: 'on-demand',
		instancePolicy: 'per-launch',
		view: createView,
		start,
	};
}
export const port = createPort();
export default port;
