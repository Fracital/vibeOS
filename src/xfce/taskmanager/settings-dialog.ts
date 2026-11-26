// xfce4-taskmanager 1.6.0, src/settings-dialog.c and settings-dialog.ui.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// GPL-2.0-or-later; see COPYING.
// GtkBuilder bindings are explicit vgtk widgets. X11-only toggles are omitted.

import type { Settings, SettingKey } from './settings.ts';
import { GtkDialog, GtkBox, GtkNotebook, GtkLabel, GtkFrame, GtkCheckButton, GtkComboBoxText } from '../../vgtk/index';

export const refreshRates = [500, 750, 1000, 2000, 5000, 10000];
const interfaceOptions = [
	['show-all-processes', 'Show all processes'],
	['full-command-line', 'Show full command lines'],
	['process-tree', 'Show processes as tree'],
	['show-legend', 'Show legend'],
	['more-precision', 'Show values with more precision'],
] as const;
const columnOptions = [
	['column-pid', 'PID'], ['column-ppid', 'PPID'], ['column-state', 'State'],
	['column-vsz', 'Virtual Bytes'], ['column-group-vsz', 'Group Virtual Bytes'],
	['column-rss', 'Resident Bytes'], ['column-group-rss', 'Group Resident Bytes'],
	['column-uid', 'UID'], ['column-cpu', 'CPU'], ['column-group-cpu', 'Group CPU'],
	['column-priority', 'Priority'],
] as const;

export class XtmSettingsDialog {
	dialog: GtkDialog;
	private toggles = new Map<SettingKey, GtkCheckButton>();
	private refreshRate: GtkComboBoxText;
	private updating = false;

	constructor(
		root: HTMLElement,
		settings: Settings,
		setting: (key: SettingKey, value: boolean | number) => void,
		help: () => void,
		onClose: () => void,
		private readonly mountTransient?: (dialog: GtkDialog) => () => void,
	) {
		this.dialog = new GtkDialog({ title: 'Task Manager Settings', modal: true });
		const content = this.dialog.getContentArea();
		const notebook = new GtkNotebook();
		content.packStart(notebook, true, true, 0);
		const general = new GtkBox({ orientation: 'vertical', spacing: 6, 'margin-top': 6, 'margin-bottom': 6, 'margin-start': 6, 'margin-end': 6 });
		const interfaceFrame = new GtkFrame({ label: 'Interface' });
		const interfaceBox = new GtkBox({ orientation: 'vertical', spacing: 6 });
		interfaceFrame.add(interfaceBox);
		general.packStart(interfaceFrame, false, true, 0);

		const bindToggle = (box: GtkBox, key: SettingKey, label: string): void => {
			const button = new GtkCheckButton({ label, active: settings[key] === true });
			button.connect('toggled', () => {
				if (!this.updating) setting(key, button.getActive());
			});
			this.toggles.set(key, button);
			box.packStart(button, false, true, 0);
		};
		for (const [key, label] of interfaceOptions) bindToggle(interfaceBox, key, label);
		const rateBox = new GtkBox({ orientation: 'horizontal', spacing: 6 });
		rateBox.packStart(new GtkLabel({ label: 'Refresh rate (ms):' }), false, false, 0);
		this.refreshRate = new GtkComboBoxText();
		for (const rate of refreshRates) this.refreshRate.append(String(rate), String(rate));
		this.refreshRate.setProperty('active-id', String(settings['refresh-rate']));
		this.refreshRate.connect('changed', () => {
			const rate = Number(this.refreshRate.getActiveText());
			if (!this.updating && refreshRates.includes(rate)) setting('refresh-rate', rate);
		});
		rateBox.packStart(this.refreshRate, false, false, 0);
		interfaceBox.packStart(rateBox, false, true, 0);

		const miscFrame = new GtkFrame({ label: 'Miscellaneous' });
		const miscBox = new GtkBox({ orientation: 'vertical', spacing: 6 });
		miscFrame.add(miscBox);
		bindToggle(miscBox, 'prompt-terminate-task', 'Prompt for terminating tasks');
		general.packStart(miscFrame, false, true, 0);
		notebook.appendPage(general, new GtkLabel({ label: 'General' }));
		const columnBox = new GtkBox({ orientation: 'vertical', spacing: 6, 'margin-top': 6, 'margin-bottom': 6, 'margin-start': 6, 'margin-end': 6 });
		for (const [key, label] of columnOptions) bindToggle(columnBox, key, label);
		notebook.appendPage(columnBox, new GtkLabel({ label: 'Columns' }));

		this.dialog.addButton('Help', 1);
		this.dialog.addButton('About', 2);
		this.dialog.addButton('Close', 0);
		this.dialog.connect('response', (_dialog, response) => {
			if (response === 1) help();
			else if (response === 2) this.showAboutDialog(root);
			else onClose();
		});
		this.dialog.connect('delete-event', () => { onClose(); return true; });
		if (this.mountTransient) this.mountTransient(this.dialog);
		else root.append(this.dialog.element);
		this.dialog.present();
	}

	private showAboutDialog(root: HTMLElement): void {
		const dialog = new GtkDialog({ title: 'About Task Manager', modal: true });
		dialog.getContentArea().packStart(new GtkLabel({
			label: 'Task Manager 1.6.0\nEasy to use task manager\nCopyright 2005-2026 The Xfce development team\nGPL-2.0-or-later',
			wrap: true,
		}), true, true, 0);
		dialog.addButton('Close', 0);
		dialog.connect('response', () => dialog.destroy());
		if (this.mountTransient) this.mountTransient(dialog);
		else root.append(dialog.element);
		dialog.present();
	}

	update(settings: Settings): void {
		this.updating = true;
		try {
			for (const [key, button] of this.toggles) button.setActive(settings[key] === true);
			this.refreshRate.setProperty('active-id', String(settings['refresh-rate']));
		} finally {
			this.updating = false;
		}
	}

	dispose(): void { this.dialog.destroy(); }
}
