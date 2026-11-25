// xfce4-settings/xfce4-settings-manager/main.c
// Upstream aacc6077e924fc0947b906b5a45e1d86526bb6a1.
// Copyright (c) 2008 Brian Tarricone. SPDX-License-Identifier: GPL-2.0-only
// gtk_init, xfconf_init/shutdown and gtk_main are supplied by NativePortHost.
// GDK_CORE_DEVICE_EVENTS and the X11 SM-client-id workaround are not applicable.
// Version/help stdout is not yet exposed by the on-demand native port host.

import type { NativePortContext, NativePortHandle, NativePortHost } from '../../../vgtk/platform/nativePorts';
import { XfceSettingsManagerDialog, type WindowSize } from './xfce-settings-manager-dialog';

export function parseOptions(argv: readonly string[]): { dialog?: string; version: boolean } {
	let dialog: string | undefined;
	let version = false;
	for (let i = 1; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--version' || arg === '-V') version = true;
		else if (arg === '--dialog' || arg === '-d') {
			if (++i >= argv.length) throw Error('Missing argument for ' + arg);
			dialog = argv[i];
		} else if (arg.startsWith('--dialog=')) dialog = arg.slice('--dialog='.length);
		else throw Error('Unknown Settings Manager argument: ' + arg);
	}
	return { dialog, version };
}

export async function main(host: NativePortHost, context: NativePortContext): Promise<NativePortHandle> {
	const options = parseOptions(context.argv);
	if (options.version) throw Error('Settings Manager --version requires the guest CLI');
	const dialog = new XfceSettingsManagerDialog(context.services, context.send);
	try {
		await dialog.init();
		await host.openView({ title: 'Settings', width: dialog.width, height: dialog.height });
		dialog.publish();
		if (options.dialog !== undefined && !await dialog.showDialog(options.dialog)) {
			context.send('error', 'Dialog "' + options.dialog + '" not found.');
		}
	} catch (error) {
		dialog.finalize();
		throw error;
	}
	return {
		async receive({ type, payload }) {
			if (type === 'ready') dialog.publish();
			else if (type === 'filter' && typeof payload === 'string') dialog.entryChanged(payload);
			else if (type === 'entry-key' && typeof payload === 'string') await dialog.entryKeyPress(payload);
			else if (type === 'activate' && typeof payload === 'string') await dialog.itemActivated(payload);
			else if (type === 'help') await dialog.response(-11);
			else if (type === 'save-size' && payload && typeof payload === 'object') {
				const size = payload as WindowSize;
				if (Number.isFinite(size.width) && size.width > 0 && Number.isFinite(size.height) && size.height > 0 &&
					typeof size.maximized === 'boolean' && typeof size.fullscreen === 'boolean') await dialog.response(-7, size);
			}
		},
		async launch(argv) {
			const options = parseOptions(argv);
			if (options.version) throw Error('Settings Manager --version requires the guest CLI');
			await host.openView({ title: 'Settings', width: dialog.width, height: dialog.height });
			dialog.publish();
			if (options.dialog !== undefined && !await dialog.showDialog(options.dialog)) context.send('error', 'Dialog "' + options.dialog + '" not found.');
		},
		dispose() { dialog.finalize(); },
	};
}
