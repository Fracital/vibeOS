// xfdesktop src/xfdesktop-icon-view-holder.c, 37729c47 with
// wasm/xfce/patches/xfdesktop-37729c47-broadway.patch.
// Copyright (c) 2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// View half of XfdesktopIconViewHolder: the GtkFixed in the desktop window
// that holds the icon view widget at the workarea offset.
import type { IconViewHolderGeometry } from './xfdesktop-icon-view-holder.ts';

export class XfdesktopIconViewHolderView {
	// gtk_fixed_new
	readonly container = document.createElement('div');
	private iconView: HTMLElement | null = null;

	constructor(desktopWindow: HTMLElement) {
		this.container.className = 'xfdesktop-icon-view-holder';
		Object.assign(this.container.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
		// gtk_container_add (desktop, container) and gtk_widget_show
		desktopWindow.append(this.container);
	}

	/** gtk_container_add (container, icon_view) and gtk_widget_show (icon_view). */
	add(iconView: HTMLElement): void {
		this.iconView = iconView;
		iconView.style.position = 'absolute';
		iconView.style.pointerEvents = 'auto';
		this.container.append(iconView);
	}

	/** gtk_widget_set_size_request (icon_view) and gtk_fixed_move. */
	setGeometry(geometry: IconViewHolderGeometry): void {
		if (!this.iconView) return;
		Object.assign(this.iconView.style, {
			left: geometry.x + 'px', top: geometry.y + 'px', width: geometry.width + 'px', height: geometry.height + 'px',
		});
	}

	/** gtk_widget_destroy (holder->container) */
	destroy(): void {
		this.container.remove();
		this.iconView = null;
	}
}
