// xfce4-taskmanager 1.6.0, src/settings-dialog.c and settings-dialog.ui.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// GPL-2.0-or-later; see COPYING.
// GtkBuilder bindings are explicit vgtk widgets. X11-only toggles are omitted.

import type { Settings, SettingKey } from './settings.ts';
import { GtkAboutDialog, GtkDialog, GtkBox, GtkNotebook, GtkLabel, GtkFrame, GtkCheckButton, GtkComboBoxText } from '../../vgtk/index';

import {refreshRates,interfaceOptions,columnOptions,settingsActions,aboutInfo,refreshRateId,refreshRateValue} from './settings-ui.ts';
export {refreshRates} from './settings-ui.ts';

export class XtmSettingsDialog {
	dialog: GtkDialog;
	private toggles = new Map<SettingKey, GtkCheckButton>();
	private refreshRate: GtkComboBoxText;
	private updating = false;
	private aboutDialog?: GtkAboutDialog;
	private aboutUnmount?: () => void;

	constructor(
		root: HTMLElement,
		settings: Settings,
		setting: (key: SettingKey, value: boolean | number) => void,
		help: () => void,
		onClose: () => void,
		private readonly mountTransient?: (dialog: GtkDialog) => () => void,
	) {
		this.dialog = new GtkDialog({ title: 'Task Manager Settings', modal: true, 'default-width': 380, 'default-height': 400 });
		this.dialog.getActionArea().element.style.padding = '6px 12px 12px 12px';
		const content = this.dialog.getContentArea();
		Object.assign(content.element.style, { minWidth: '0', minHeight: '0' });
		const notebook = new GtkNotebook();
		Object.assign(notebook.element.style, { minWidth: '0', minHeight: '0' });
		content.packStart(notebook, true, true, 0);
		const general = new GtkBox({ orientation:'vertical',spacing:12,'border-width':12 });
		Object.assign(general.element.style, { minWidth: '0', minHeight: '0', overflowY: 'auto', overflowX: 'hidden' });
		const interfaceFrame = new GtkFrame({ 'shadow-type':'none','label-xalign':0 });
		interfaceFrame.setLabelWidget(new GtkLabel({label:'<b>Interface</b>','use-markup':true}));
		const interfaceBox = new GtkBox({orientation:'vertical',spacing:6,'margin-start':12,'margin-top':6});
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
		this.refreshRate.setProperty('active-id', refreshRateId(settings['refresh-rate']) ?? '');
		this.refreshRate.connect('changed', () => {
			const rate = refreshRateValue(this.refreshRate.getActiveText());
			if (!this.updating && rate!==undefined) setting('refresh-rate', rate);
		});
		rateBox.packStart(this.refreshRate, false, false, 0);
		interfaceBox.packStart(rateBox, false, false, 0);

		const miscFrame = new GtkFrame({'shadow-type':'none','label-xalign':0});
		miscFrame.setLabelWidget(new GtkLabel({label:'<b>Miscellaneous</b>','use-markup':true}));
		const miscBox = new GtkBox({orientation:'vertical',spacing:6,'margin-start':12,'margin-top':6});
		miscFrame.add(miscBox);
		bindToggle(miscBox, 'prompt-terminate-task', 'Prompt for terminating tasks');
		general.packStart(miscFrame, false, true, 0);
		notebook.appendPage(general, new GtkLabel({ label: 'General' }));
		const columnBox = new GtkBox({orientation:'vertical','border-width':12});
		Object.assign(columnBox.element.style, { minWidth: '0', minHeight: '0', overflowY: 'auto', overflowX: 'hidden' });
		for (const [key, label] of columnOptions) bindToggle(columnBox, key, label);
		notebook.appendPage(columnBox, new GtkLabel({ label: 'Columns' }));

		for(const action of settingsActions)this.dialog.addButton(action.label,action.response);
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

	private closeAboutDialog(): void {
		const dialog = this.aboutDialog;
		this.aboutDialog = undefined;
		this.aboutUnmount?.();
		this.aboutUnmount = undefined;
		dialog?.destroy();
	}

	private showAboutDialog(root: HTMLElement): void {
		if (this.aboutDialog) { this.aboutDialog.present(); return; }
		const dialog = new GtkAboutDialog({
			'program-name': aboutInfo.name,
			version: aboutInfo.version,
			copyright: aboutInfo.copyright,
			comments: aboutInfo.comments,
			license: aboutInfo.license,
			'wrap-license': true,
			website: aboutInfo.website,
			authors: aboutInfo.authors,
			'translator-credits': aboutInfo.translatorCredits,
			'logo-icon-name': aboutInfo.logo,
			modal: true,
			'transient-for': this.dialog,
		}, {
			mount: this.mountTransient ? (d) => this.mountTransient!(d) : undefined,
		});
		this.aboutDialog = dialog;
		dialog.connect('response', () => this.closeAboutDialog());
		dialog.connect('delete-event', () => { this.closeAboutDialog(); return true; });
		if (this.mountTransient) this.aboutUnmount = this.mountTransient(dialog);
		else root.append(dialog.element);
		dialog.showAll();
		dialog.present();
	}

	update(settings: Settings): void {
		this.updating = true;
		try {
			for (const [key, button] of this.toggles) button.setActive(settings[key] === true);
			this.refreshRate.setProperty('active-id', refreshRateId(settings['refresh-rate']) ?? '');
		} finally {
			this.updating = false;
		}
	}

	dispose(): void { this.closeAboutDialog(); this.dialog.destroy(); }
}
