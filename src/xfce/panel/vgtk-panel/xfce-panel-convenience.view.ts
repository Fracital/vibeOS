// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-convenience.c.
// Copyright (C) 2006-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. View side: panel buttons and the GtkImage setter.
// The widget-local CSS provider ".xfce4-panel button { padding: 1px;
// min-height: 16px; min-width: 16px; }" is the panel-convenience-button rule
// installed by panel-window.view.ts.
import { GtkButton, GtkToggleButton, type GtkImage } from '../../../vgtk/index.ts';
import type { PanelPixbufSource } from './xfce-panel-convenience.ts';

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
