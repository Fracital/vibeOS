// libxfce4ui 4.21.9, libxfce4ui/xfce-dialogs.c xfce_message_dialog_new_valist
// with libxfce4ui/resources/libxfce4ui-dialog-ui.ui and
// xfce-gtk-extensions.c xfce_gtk_button_new_mixed, as the dialogs of this
// program use them. SPDX-License-Identifier: LGPL-2.0-or-later.
import { GtkBox, GtkButton, GtkDialog, GtkImage, GtkLabel } from '../../vgtk';
import type { MessageDialogButton, MessageDialogSpec } from './worker';

// g_markup_escape_text
export const g_markup_escape_text = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&#39;').replace(/"/g, '&quot;');

// Mnemonic labels (gtk_button_new_with_mnemonic) show their text without
// the underscore until S1's GtkButton use-underline lands in vgtk.
export const mnemonic_text = (label: string) => label.replace(/_(.)/g, '$1');

// xfce_gtk_button_new_mixed, or a gtk_dialog_add_button stock button.
export function xfce_gtk_button_new_mixed(button: MessageDialogButton): GtkButton {
	const widget = new GtkButton({label: mnemonic_text(button.label), visible: true});
	if (button.stock_id) widget.setImage(new GtkImage({visible: true, 'icon-name': button.stock_id, 'pixel-size': 16, src: button.iconUrl ?? ''}));
	return widget;
}

// xfce_message_dialog_new_valist
export function xfce_message_dialog_new(spec: MessageDialogSpec): GtkDialog {
	// GtkMessageDialog: not resizable; gtk_window_set_default_size (500, -1).
	const dialog = new GtkDialog({visible: true, modal: true, resizable: false, 'default-width': 500, title: spec.title ?? ''});
	const box = new GtkBox({orientation: 'horizontal', visible: true, halign: 'start', 'margin-end': 6});
	const image = new GtkImage({visible: true, 'icon-name': spec.icon, 'pixel-size': 48, src: spec.iconUrl ?? ''});
	// GtkMisc xpad 24 on the icon.
	image.element.style.paddingInline = '24px';
	box.packStart(image, false, true);
	const label_box = new GtkBox({orientation: 'vertical', spacing: 6, visible: true});
	if (spec.primary) {
		label_box.add(new GtkLabel({visible: true, 'use-markup': true, label: "<span weight='bold' size='large'>" + g_markup_escape_text(spec.primary) + '</span>',
			xalign: 0, vexpand: true, valign: 'end', wrap: true, 'max-width-chars': 50}));
	}
	if (spec.secondary !== null) {
		label_box.add(new GtkLabel({visible: true, label: spec.secondary, wrap: true, xalign: 0, 'max-width-chars': 70, vexpand: true, valign: 'start'}));
	}
	box.packStart(label_box, true, true);
	box.element.style.margin = '4px 6px 4px 0';
	dialog.getContentArea().packStart(box, true, true);
	const actions = dialog.getActionArea();
	actions.setProperty('homogeneous', true);
	actions.setLayout('expand');
	for (const button of spec.buttons) {
		const widget = xfce_gtk_button_new_mixed(button);
		widget.connect('clicked', () => dialog.response(button.response));
		actions.packStart(widget);
	}
	return dialog;
}
