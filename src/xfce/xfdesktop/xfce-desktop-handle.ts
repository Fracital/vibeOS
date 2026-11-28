// xfdesktop src/xfce-desktop.h, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker-side contract for XfceDesktop. Upstream's XfceDesktop is a GtkWindow
// per monitor; its window and drawing live in the view, while its backdrop
// fetching, workspace tracking and properties live in the worker object that
// implements this interface (xfce-desktop.ts). Managers and
// XfdesktopApplication use only this.
import type { GObject } from '../../vgtk/object.ts';
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { CloneValue } from '../../vgtk/shell.ts';

/**
 * Properties: `screen`, `monitor`, `channel`, `property-prefix`,
 * `backdrop-manager` (construct only, as upstream), `single-workspace-mode`,
 * `single-workspace-number`, `active` (read only).
 * Signals the application connects: `button-press-event`,
 * `button-release-event`, `popup-menu`, `delete-event`, `scroll-event`,
 * `destroy`, `notify::monitor`, `notify::active`, with the view's event
 * serialized as XfceDesktopEvent.
 */
export interface XfceDesktopHandle extends GObject {
	/** Stable id of the view-side window (the monitor id at creation). */
	readonly id: string;
	// xfce_desktop_get_monitor, as the monitor's MonitorInfo.
	// XfwScreen.monitorForInfo (xfw-screen.ts) gives the XfwMonitor, the
	// object to compare by identity.
	getMonitor(): MonitorInfo;
	// xfce_desktop_monitor_changed
	monitorChanged(monitor: MonitorInfo): void;
	// xfce_desktop_set_is_active / xfce_desktop_is_active
	setIsActive(active: boolean): void;
	isActive(): boolean;
	// xfce_desktop_refresh
	refresh(): void;
	// xfce_desktop_cycle_backdrop
	cycleBackdrop(): void;
	/** gtk_window_has_toplevel_focus on the desktop window, mirrored from the view. */
	hasToplevelFocus(): boolean;
	/** gtk_widget_get_scale_factor. */
	getScaleFactor?(): number;
	/** gtk_widget_get_realized. */
	getRealized?(): boolean;
	/**
	 * Sends a message to this desktop window's view half. View-side children
	 * of the window (XfdesktopIconViewHolder's container) use it.
	 */
	sendView?(type: string, payload?: CloneValue): void;
	/** Declared in xfce-desktop.h; xfce-desktop.c defines no body. */
	arrangeIcons?(): void;
	/** gtk_widget_destroy. */
	destroy(): void;
}

/** GdkEventButton, GdkEventKey and GdkEventAny fields the handlers read. */
export interface XfceDesktopEvent {
	type: 'button-press' | '2button-press' | '3button-press' | 'button-release' | 'key-press' | 'delete' | 'scroll';
	button?: number;
	/** GdkModifierType bits. */
	state?: number;
	x?: number;
	y?: number;
	time?: number;
	/** gdk_keyval_name of the key, for key-press. */
	key?: string;
}

// GdkModifierType bits the button handlers test.
export const GDK_SHIFT_MASK = 1 << 0;
export const GDK_CONTROL_MASK = 1 << 2;
