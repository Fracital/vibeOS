// xfdesktop src/xfce-desktop.h, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker-side contract for XfceDesktop. Upstream's XfceDesktop is a GtkWindow
// per monitor; its window and drawing live in the view, while its backdrop
// fetching, workspace tracking and properties live in the worker object that
// implements this interface. Managers and XfdesktopApplication use only this.
import type { GObject } from '../../vgtk/object.ts';
import type { MonitorInfo } from '../../vgtk/display.ts';

/**
 * Properties: `screen`, `monitor`, `channel`, `property-prefix`,
 * `backdrop-manager` (construct only, as upstream).
 * Signals the application connects: `button-press-event`,
 * `button-release-event`, `popup-menu`, `delete-event`, `scroll-event`,
 * `destroy`, with the view's event serialized by the implementation.
 */
export interface XfceDesktopHandle extends GObject {
	/** Stable id of the view-side window (the monitor id). */
	readonly id: string;
	// xfce_desktop_get_monitor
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
	// xfce_desktop_arrange_icons
	arrangeIcons(): void;
	/** gtk_window_has_toplevel_focus on the desktop window. */
	hasToplevelFocus(): boolean;
	/** gtk_widget_destroy. */
	destroy(): void;
}
