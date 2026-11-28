// libxfce4ui 4.21.9 libxfce4kbd-private/xfce-shortcut-dialog.c: the
// XfceShortcutDialog that captures one shortcut for an action, on vgtk
// (texts in xfce-shortcut-dialog.ts). LGPL-2.0-or-later. The keyboard part (xfce_shortcut_dialog_key_pressed,
// _key_released, the seat grab) is vgtk's captureShortcut from
// src/vgtk/widgets/inputGrab.ts, used with its master signature; S1 is
// making its press and release rules those of the C (every press shown,
// bare modifiers and Escape as shortcuts). XfceTitledDialog is a GtkDialog
// here: vgtk has no titled dialog.
//
// Replaces src/xfce/xfwm4-settings/shortcut-dialog.ts DialogPresenter.capture
// and the capture dialog of src/xfce/xfdesktop-settings/xfce-shortcuts-editor.view.ts.

import { GtkBox, GtkDialog, GtkImage, GtkLabel, captureShortcut, type GtkWindow } from '../../vgtk/index';
import type { DesktopKeyboardGrab } from '../../vgtk/widgets/inputGrab';
import { GTK_RESPONSE_CANCEL, GTK_RESPONSE_NO, GTK_RESPONSE_OK } from './xfce-dialogs.ts';
import { GTK_RESPONSE_REJECT, defaultAcceleratorLabel } from './xfce-shortcuts.ts';
import { shortcutDialogTexts, shortcutKeycaps, type ShortcutDialogTexts } from './xfce-shortcut-dialog.ts';

export interface ShortcutDialogOptions {
	// gtk_accelerator_get_label of the pressed shortcut; S1's
	// acceleratorGetLabel once it lands
	label?: (accelerator: string) => string;
	// themed icon name to image URL at a pixel size, from the worker's lookup
	iconSource?: (name: string, size: number) => string | undefined;
	// the "validate-shortcut" signal; no handler means FALSE (never accepted)
	validate?: (shortcut: string) => boolean | Promise<boolean>;
	// g_warning from libxfce4kbd-private, for the host to print
	warning?: (domain: string, text: string) => void;
}

export class XfceShortcutDialog {
	readonly dialog: GtkDialog;
	readonly texts: ShortcutDialogTexts;
	private readonly shortcutLabel: GtkLabel;
	private readonly keyBox: GtkBox;
	private readonly actionName: string;
	private readonly action: string;
	private readonly options: ShortcutDialogOptions;
	private shortcut: string | undefined;

	// xfce-shortcut-dialog.c xfce_shortcut_dialog_new
	constructor(provider: string, actionName: string, action: string, options: ShortcutDialogOptions = {}) {
		this.actionName = actionName;
		this.action = action;
		this.options = options;
		this.texts = shortcutDialogTexts(provider, actionName);

		// xfce_shortcut_dialog_create_contents
		this.dialog = new GtkDialog({ title: this.texts.title, 'icon-name': this.texts.iconName });
		if (this.texts.clear) {
			const clear = this.dialog.addButton('Clear', GTK_RESPONSE_REJECT);
			const src = options.iconSource?.('edit-clear-symbolic', 16);
			clear.setImage(new GtkImage({ visible: true, 'icon-name': 'edit-clear-symbolic', 'pixel-size': 16, ...(src ? { src } : {}) }));
		}
		this.dialog.addButton('_Cancel', GTK_RESPONSE_CANCEL).setProperty('use-underline', true);

		const contentBox = new GtkBox({ visible: true, orientation: 'vertical', spacing: 18, valign: 'center', vexpand: true, 'border-width': 6 });
		this.dialog.getContentArea().add(contentBox);
		contentBox.add(new GtkLabel({ visible: true, label: this.texts.explanation, yalign: 0.5, wrap: true }));

		// box and labels for the shortcut being grabbed, updated on key presses
		const box = new GtkBox({ visible: true, orientation: 'horizontal', spacing: 12 });
		contentBox.add(box);
		this.keyBox = new GtkBox({ visible: false, orientation: 'horizontal', spacing: 12, halign: 'center', hexpand: true });
		box.add(this.keyBox);
		this.shortcutLabel = new GtkLabel({ visible: true, xalign: 0.5, yalign: 0.5, hexpand: true });
		this.shortcutLabel.setMarkup(this.texts.prompt);
		box.add(this.shortcutLabel);
	}

	// xfce_shortcut_dialog_key_pressed after the accelerator is known
	private keyPressed(shortcut: string): void {
		this.shortcut = shortcut;
		for (const child of [...this.keyBox.getChildren()]) child.destroy();
		this.shortcutLabel.hide();
		this.keyBox.show();
		for (const text of shortcutKeycaps((this.options.label ?? defaultAcceleratorLabel)(shortcut))) {
			const keyLabel = new GtkLabel({ visible: true });
			keyLabel.setMarkup(text);
			keyLabel.addCssClass('keycap');
			this.keyBox.add(keyLabel);
		}
	}

	// xfce_shortcut_dialog_key_released when the shortcut is not accepted
	private rejected(): void {
		this.shortcutLabel.show();
		this.keyBox.hide();
	}

	// xfce-shortcut-dialog.c xfce_shortcut_dialog_run: grabs the keyboard,
	// runs the dialog and returns its response: GTK_RESPONSE_OK with an
	// accepted shortcut, GTK_RESPONSE_CANCEL, GTK_RESPONSE_REJECT (Clear) or
	// -4 when closed. Without a grab it warns and returns CANCEL without
	// showing the dialog. mount puts the dialog on screen as a transient of
	// parent (ViewContext.mountTransient); the dialog is destroyed after.
	run(grab: DesktopKeyboardGrab | undefined, mount: (dialog: GtkDialog) => void | (() => void), parent?: GtkWindow): Promise<number> {
		if (parent) this.dialog.setProperty('transient-for', parent);
		this.dialog.setProperty('destroy-with-parent', true);
		this.dialog.setProperty('modal', true);
		let release: (() => void) | undefined;
		let unmount: void | (() => void);
		return new Promise(resolve => {
			let done = false;
			const finish = (response: number) => {
				if (done) return;
				done = true;
				// clear shortcut if requested by the user
				if (response === GTK_RESPONSE_NO) this.shortcut = '';
				release?.();
				if (typeof unmount === 'function') unmount();
				this.dialog.hide();
				this.dialog.destroy();
				resolve(response);
			};
			// take control of the keyboard
			try {
				if (!grab) throw new Error('no keyboard grab');
				release = captureShortcut(this.dialog, grab, {
					preview: shortcut => {
						if (shortcut === undefined) this.rejected();
						else this.keyPressed(shortcut);
					},
					// the "validate-shortcut" emission on key release
					validate: shortcut => this.options.validate ? this.options.validate(shortcut) : false,
					validationError: () => this.rejected(),
					accept: shortcut => {
						this.shortcut = shortcut;
						finish(GTK_RESPONSE_OK);
					},
					cancel: () => finish(GTK_RESPONSE_CANCEL),
				});
			} catch {
				this.options.warning?.('libxfce4kbd-private', 'Could not grab the keyboard.');
				done = true;
				this.dialog.destroy();
				resolve(GTK_RESPONSE_CANCEL);
				return;
			}
			this.dialog.connect('response', (_widget, id) => finish(Number(id)));
			this.dialog.connect('delete-event', () => {
				finish(-4);
				return true;
			});
			unmount = mount(this.dialog);
			this.dialog.present();
		});
	}

	// xfce_shortcut_dialog_get_shortcut: the last pressed shortcut, "" after
	// GTK_RESPONSE_NO, undefined before any key press
	getShortcut(): string | undefined {
		return this.shortcut;
	}

	// xfce_shortcut_dialog_get_action
	getAction(): string {
		return this.action;
	}

	// xfce_shortcut_dialog_get_action_name
	getActionName(): string {
		return this.actionName;
	}
}
