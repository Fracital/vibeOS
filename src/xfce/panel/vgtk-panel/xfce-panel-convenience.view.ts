// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-convenience.c.
// Copyright (C) 2006-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. View side: panel buttons and the GtkImage setter.
// The widget-local CSS provider ".xfce4-panel button { padding: 1px;
// min-height: 16px; min-width: 16px; }" is the panel-convenience-button rule
// installed by panel-window.view.ts.
import { GtkAboutDialog, GtkButton, GtkToggleButton, type AboutDialogHost, type AboutDialogProperties, type GtkImage } from '../../../vgtk/index.ts';
import type { PanelPixbufSource } from './xfce-panel-convenience.ts';

// xfce_panel_gtk_show_about_dialog: gtk_about_dialog_new, destroyed on any
// response, then g_object_set_valist and gtk_window_present. Each call makes
// its own dialog, so internal plugins do not share gtk_show_about_dialog's one.
export function xfcePanelGtkShowAboutDialog(properties: AboutDialogProperties, host: AboutDialogHost = {}): GtkAboutDialog {
	const dialog = new GtkAboutDialog(properties, host);
	dialog.connect('response', () => dialog.destroy());
	const unmount = host.mount?.(dialog);
	if (unmount) dialog.connect('destroy', unmount);
	dialog.present();
	return dialog;
}

// gtk_show_about_dialog (NULL, ...): one global dialog per process, created
// with the first call's properties and only presented again later; a
// response returns it to the About page and hides it (gtk_widget_hide_on_delete
// and close_cb). vgtk's showAboutDialog keeps a single global for the whole
// page, which every native port shares; the panel process and each plugin
// process of the wasm build (Docklike runs in wrapper-2.0) have their own,
// keyed here by the process object.
// the xfce4-panel process, which runs the internal plugins
export const panelProcess: object = {};
const processAboutDialogs = new WeakMap<object, { dialog: GtkAboutDialog; unmount?: () => void }>();
export function gtkShowAboutDialog(process: object, properties: AboutDialogProperties, host: AboutDialogHost = {}): GtkAboutDialog {
	let shown = processAboutDialogs.get(process);
	if (!shown) {
		const dialog = new GtkAboutDialog(properties, host);
		const entry: { dialog: GtkAboutDialog; unmount?: () => void } = { dialog };
		const unmap = () => { const release = entry.unmount; entry.unmount = undefined; release?.(); };
		dialog.connect('delete-event', () => { dialog.hide(); return true; });
		dialog.connect('response', () => { dialog.switchPage('main'); dialog.hide(); unmap(); });
		dialog.connect('destroy', () => {
			unmap();
			if (processAboutDialogs.get(process) === entry) processAboutDialogs.delete(process);
		});
		processAboutDialogs.set(process, entry);
		shown = entry;
	}
	if (!shown.unmount) {
		const unmount = host.mount?.(shown.dialog);
		if (unmount) shown.unmount = unmount;
	}
	shown.dialog.present();
	return shown.dialog;
}

function panelButton<T extends GtkButton>(button: T, name: string): T {
	// can-default, can-focus and focus-on-click are FALSE
	button.element.tabIndex = -1;
	button.element.addEventListener('mousedown', event => event.preventDefault());
	button.setProperty('relief', 'none');
	button.setProperty('name', name);
	button.addCssClass('panel-convenience-button');
	return button;
}

// xfce_panel_create_button
export function xfcePanelCreateButton(): GtkButton {
	return panelButton(new GtkButton({ visible: false }), 'xfce-panel-button');
}

// xfce_panel_create_toggle_button
export function xfcePanelCreateToggleButton(): GtkToggleButton {
	return panelButton(new GtkToggleButton({ visible: false }), 'xfce-panel-toggle-button');
}

// xfce_panel_set_image_from_source, view half: the worker resolved the
// pixbuf with xfcePanelPixbufFromSourceAtSizeAndScale. A cairo surface
// created with this scale has a logical size of pixels / scale.
export function xfcePanelSetImageFromSource(image: GtkImage, pixbuf: PanelPixbufSource | null, size: number, scale: number): void {
	if (pixbuf === null) return;
	const logical = pixbuf.width !== undefined && pixbuf.height !== undefined ? Math.max(pixbuf.width, pixbuf.height) / scale : size;
	image.setProperty('pixel-size', Math.round(logical));
	image.setProperty('src', pixbuf.url);
}
