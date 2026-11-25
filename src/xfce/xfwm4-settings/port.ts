// On-demand native port seam. Registration is pending real guest adapters,
// remaining vgtk/libxfce4ui extensions and pixel parity.
// Do not register this descriptor until all three dialogs pass parity.
import type { NativePortDescriptor, NativePortContext, NativePortHost, NativePortHandle } from '../../vgtk/platform/nativePorts.ts';
import type { ViewContext, ViewProgram } from '../../vgtk/shell.ts';
import { dialogs, dialogName, createWorker, type DialogName } from './worker.ts';
import { TweaksSettingsView } from './tweaks-settings.view.ts';
import { XfwmSettingsView } from './xfwm4-settings.view.ts';
import { WorkspaceSettingsView } from './workspace-settings.view.ts';
import type { SettingsWidgetExtensions } from './widget-extensions.ts';
import type { SettingMap } from './bindings.ts';
import type { Theme, ShortcutRow } from './xfwm4-settings.ts';

export function createView(context: ViewContext, extensions?: SettingsWidgetExtensions): ViewProgram {
	let view: TweaksSettingsView | XfwmSettingsView | WorkspaceSettingsView | undefined;
	return {
		async receive(message) {
			if (message.type === 'dialog') {
				const dialog = message.payload as DialogName;
				view?.dispose();
				view = undefined;
				if (dialog === 'xfwm4-tweaks-settings') view = new TweaksSettingsView(context);
				else if (dialog === 'xfwm4-workspace-settings') view = new WorkspaceSettingsView(context);
				else {
					if (!extensions) throw Error('XFWM settings requires shared vgtk widget extensions');
					if (dialog === 'xfwm4-settings') view = new XfwmSettingsView(context, extensions);
					else throw Error('Unknown settings dialog');
				}
			} else if (message.type === 'settings') view?.apply(message.payload as SettingMap);
			else if (view instanceof XfwmSettingsView) {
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

async function start(host: NativePortHost, context: NativePortContext, allWidgets: boolean): Promise<NativePortHandle> {
	const dialog = dialogName(context.argv);
	if (dialog === 'xfwm4-settings' && !allWidgets) throw Error('XFWM settings widget extensions not installed');
	await host.openView({title: dialogs[dialog].title});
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

export function createPort(extensions?: SettingsWidgetExtensions): NativePortDescriptor {
	return {
		id: 'xfwm4-settings',
		// The incomplete main dialog must not intercept its wasm executable.
		replaces: Object.keys(dialogs).filter(name => extensions || name !== 'xfwm4-settings'),
		busNames: [],
		startup: 'on-demand',
		instancePolicy: 'per-launch',
		view: context => createView(context, extensions),
		start: (host, context) => start(host, context, !!extensions),
	};
}
export const port = createPort();
export default port;
