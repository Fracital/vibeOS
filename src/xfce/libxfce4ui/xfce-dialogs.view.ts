// View side of libxfce4ui 4.21.9 libxfce4ui/xfce-dialogs.c:
// xfce_message_dialog_new_valist with resources/libxfce4ui-dialog-ui.ui,
// built on vgtk from the XfceMessageDialogSpec the worker sends
// (xfce-dialogs.ts), plus xfce-gtk-extensions.c xfce_gtk_button_new_mixed.
// LGPL-2.0-or-later.
//
// Assumed from S1 (src/vgtk, in progress): GtkButton and GtkCheckButton
// 'use-underline' with mnemonic activation. Until it lands the labels
// show their '_' mnemonic marker.

import { GtkBox, GtkCheckButton, GtkDialog, GtkImage, GtkLabel, type GtkWindow } from '../../vgtk/index';
import { GTK_RESPONSE_DELETE_EVENT, type XfceMessageDialogSpec } from './xfce-dialogs.ts';

// GTK_ICON_SIZE_DIALOG and GTK_ICON_SIZE_BUTTON in pixels
const dialogIconSize = 48;
const buttonIconSize = 16;

export interface XfceDialogOptions {
	// transient parent (gtk_window_set_transient_for)
	parent?: GtkWindow;
	// resolves a themed icon name at a pixel size to an image URL; vgtk
	// images need the worker's icon lookup
	iconSource?: (name: string, size: number) => string | undefined;
	// fired by the check button's "toggled"
	toggled?: (active: boolean) => void;
}

// g_markup_escape_text
function markupEscape(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;').replace(/"/g, '&quot;');
}

function iconImage(name: string, size: number, options: XfceDialogOptions): GtkImage {
	const src = options.iconSource?.(name, size);
	return new GtkImage({ visible: true, 'icon-name': name, 'pixel-size': size, ...(src ? { src } : {}) });
}

// xfce-dialogs.c xfce_message_dialog_new_valist, and for spec.check the
// check button xfce_dialog_show_help_with_version packs; spec.focusResponse
// is focused when the dialog is presented (gtk_widget_grab_focus).
export function xfceMessageDialogNew(spec: XfceMessageDialogSpec, options: XfceDialogOptions = {}): { dialog: GtkDialog; check?: GtkCheckButton } {
	// libxfce4ui-dialog-ui.ui: a GtkMessageDialog of type OTHER, which GTK
	// makes non-resizable; gtk_window_set_default_size (dialog, 500, -1)
	const dialog = new GtkDialog({ title: spec.title ?? '', modal: spec.modal, resizable: false, 'default-width': 500, 'message-type': 'other' });
	if (options.parent) dialog.setProperty('transient-for', options.parent);
	const content = dialog.getContentArea();

	// "box": the icon and the label box, halign start, margin_right 6,
	// packed expand, fill, padding 4
	const box = new GtkBox({ visible: true, orientation: 'horizontal', halign: 'start', 'margin-end': 6 });
	const labelBox = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
	if (spec.icon !== undefined) {
		// GtkImage "icon_stock_id" with xpad 24
		const image = iconImage(spec.icon, dialogIconSize, options);
		image.setProperty('margin-start', 24);
		image.setProperty('margin-end', 24);
		box.packStart(image, false, true, 0);
		dialog.setProperty('icon-name', spec.icon);
	}
	box.packStart(labelBox, true, true, 0);
	content.packStart(box, true, true, 4);

	if (spec.primary !== undefined) {
		// escape ampersand symbols, etc. (bug #12715)
		const primary = new GtkLabel({ visible: true, xalign: 0, vexpand: true, valign: 'start', wrap: true, 'max-width-chars': 50 });
		primary.setMarkup('<span weight=\'bold\' size=\'large\'>' + markupEscape(spec.primary) + '</span>');
		labelBox.packStart(primary, false, true, 0);
	}
	if (spec.secondary !== undefined) {
		const secondary = new GtkLabel({ visible: true, label: spec.secondary, wrap: true, xalign: 0, 'max-width-chars': 70, vexpand: true, valign: 'fill' });
		labelBox.packStart(secondary, false, true, 0);
	}

	// "dialog-action_area": homogeneous, layout expand
	const actions = dialog.getActionArea();
	actions.setProperty('homogeneous', true);
	actions.setLayout('expand');
	for (const button of spec.buttons) {
		const widget = dialog.addButton(button.label, button.response);
		widget.setProperty('use-underline', true);
		// xfce_gtk_button_new_mixed: an icon only when the name is not empty
		if (button.type === 'mixed' && button.icon) widget.setImage(iconImage(button.icon, buttonIconSize, options));
	}
	if (spec.defaultResponse !== undefined) dialog.setDefaultResponse(spec.defaultResponse);

	let check: GtkCheckButton | undefined;
	if (spec.check) {
		check = new GtkCheckButton({ visible: true, label: spec.check.label, 'use-underline': true, active: spec.check.active, halign: 'end', 'margin-start': 6, 'margin-end': 6, hexpand: true });
		content.packEnd(check, false, true, 0);
		const button = check;
		button.connect('toggled', () => options.toggled?.(button.getActive()));
	}
	return { dialog, check };
}

// Presents the dialog and resolves with the first response, GTK_RESPONSE_
// DELETE_EVENT (-4) when the window is closed; the dialog is destroyed
// afterwards, as xfce_dialog_show_help_response and xfce_message_dialog do.
// mount puts it on screen (ViewContext.mountTransient, or the port's own).
export function runXfceMessageDialog(dialog: GtkDialog, mount: (dialog: GtkDialog) => void): Promise<number> {
	return new Promise(resolve => {
		let answered = false;
		const answer = (id: number) => {
			if (answered) return;
			answered = true;
			dialog.hide();
			dialog.destroy();
			resolve(id);
		};
		dialog.connect('response', (_widget, id) => answer(Number(id)));
		dialog.connect('delete-event', () => {
			answer(GTK_RESPONSE_DELETE_EVENT);
			return true;
		});
		mount(dialog);
		dialog.present();
	});
}
