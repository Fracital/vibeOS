// xfdesktop src/xfdesktop-icon-view-holder.c, 37729c47 with
// wasm/xfce/patches/xfdesktop-37729c47-broadway.patch.
// Copyright (c) 2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker half of XfdesktopIconViewHolder. The GtkFixed container lives in
// the desktop window's view (xfdesktop-icon-view-holder.view.ts); this side
// decides its geometry from the XfwMonitor and sends it there.
// Broadway takes the X11 path (init_for_x11, update_x11_icon_view_geometry).
// Out of scope (ENABLE_WAYLAND absent): forward_button_to_desktop,
// forward_popup_menu_to_desktop, forward_enter_leave_to_desktop,
// init_for_wayland.
import { GObject } from '../../vgtk/object.ts';
import type { CloneValue } from '../../vgtk/shell.ts';
import type { GtkAccelGroup } from './common/gtk-accel.ts';
import type { XfceDesktopHandle } from './xfce-desktop-handle.ts';
import type { XfdesktopIconViewHandle, XfdesktopIconViewHolderHandle } from './xfdesktop-icon-view-handle.ts';
import type { XfwMonitor, XfwScreen } from './xfw-screen.ts';

/** Sent to the desktop window's view: create the GtkFixed and add the icon view. */
export interface IconViewHolderInit {
	desktopId: string;
	iconViewId: string;
}
/** gtk_widget_set_size_request on the icon view and gtk_fixed_move inside the container. */
export interface IconViewHolderGeometry {
	desktopId: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

export type XfwWindowing = 'x11' | 'wayland' | 'broadway' | 'unknown';

export class XfdesktopIconViewHolder extends GObject implements XfdesktopIconViewHolderHandle {
	private screen!: XfwScreen;
	private desktop!: XfceDesktopHandle;
	private iconView!: XfdesktopIconViewHandle;
	private monitor!: XfwMonitor;
	private container: { desktopId: string } | null = null;
	private monitorHandlers: { monitor: XfwMonitor; id: number }[] = [];
	private desktopHandler = 0;

	// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_class_init
	// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_init
	private constructor() {
		super();
	}

	// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_new
	static create(screen: XfwScreen, desktop: XfceDesktopHandle, iconView: XfdesktopIconViewHandle, accelGroup: GtkAccelGroup, windowing: XfwWindowing = 'broadway'): XfdesktopIconViewHolder {
		const holder = new XfdesktopIconViewHolder();
		holder.screen = screen;
		holder.desktop = desktop;
		holder.iconView = iconView;
		holder.monitor = screen.monitorForInfo(desktop.getMonitor());
		void accelGroup;

		holder.desktopHandler = desktop.connect('notify::monitor', () => holder.desktopMonitorChanged());

		if (windowing === 'x11') {
			// ENABLE_X11 absent
			throw Error('X11 unsupported');
		} else if (windowing === 'wayland') {
			// ENABLE_WAYLAND absent
			throw Error('Wayland unsupported');
		} else if (windowing === 'broadway') {
			holder.initForX11();
		} else {
			throw Error('Unknown or unsupported windowing system');
		}

		return holder;
	}

	private connectWorkarea(): void {
		// g_signal_connect_object (G_CONNECT_AFTER | G_CONNECT_SWAPPED)
		const id = this.monitor.connect('notify::workarea', () => this.updateX11IconViewGeometry(), { after: true });
		this.monitorHandlers.push({ monitor: this.monitor, id });
	}

	private disconnectMonitor(monitor: XfwMonitor): void {
		this.monitorHandlers = this.monitorHandlers.filter(entry => {
			if (entry.monitor !== monitor) return true;
			monitor.disconnect(entry.id);
			return false;
		});
	}

	// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_finalize
	override dispose(): void {
		this.disconnectMonitor(this.monitor);
		if (this.desktopHandler) this.desktop.disconnect(this.desktopHandler);
		this.desktopHandler = 0;

		// gtk_widget_destroy (holder->container)
		if (this.container !== null) {
			// Destroying the GtkFixed destroys its child too. Release the
			// worker proxy and its xfconf bindings, not just the DOM holder.
			this.iconView.destroy();
			this.desktop.sendView?.('icon-view-holder-destroy', this.container.desktopId);
			this.container = null;
		}

		super.dispose();
	}

	// xfdesktop-icon-view-holder.c update_x11_icon_view_geometry
	private updateX11IconViewGeometry(): void {
		const newWorkarea = this.monitor.getWorkarea();
		const geom = this.monitor.getLogicalGeometry();

		if (newWorkarea.width > 0 && newWorkarea.height > 0) {
			const geometry: IconViewHolderGeometry = {
				desktopId: this.desktop.id,
				x: newWorkarea.x - geom.x,
				y: newWorkarea.y - geom.y,
				width: newWorkarea.width,
				height: newWorkarea.height,
			};
			this.desktop.sendView?.('icon-view-holder-geometry', geometry as unknown as CloneValue);
		}
	}

	// xfdesktop-icon-view-holder.c desktop_monitor_changed
	private desktopMonitorChanged(): void {
		const newMonitor = this.screen.monitorForInfo(this.desktop.getMonitor());
		if (this.monitor !== newMonitor) {
			this.disconnectMonitor(this.monitor);
			this.monitor = newMonitor;

			// ENABLE_X11 || ENABLE_BROADWAY, on Broadway
			this.connectWorkarea();

			// ENABLE_WAYLAND: gtk_layer_set_monitor, absent.
		}
	}

	// xfdesktop-icon-view-holder.c init_for_x11
	// Also the Broadway path: the icon view lives in a GtkFixed inside the
	// desktop window, sized to the monitor workarea.
	private initForX11(): void {
		this.container = { desktopId: this.desktop.id };

		// gtk_container_add (desktop, container); gtk_widget_show (container);
		// gtk_container_add (container, icon_view)
		const init: IconViewHolderInit = { desktopId: this.desktop.id, iconViewId: this.iconView.monitorId };
		this.desktop.sendView?.('icon-view-holder-init', init as unknown as CloneValue);
		this.updateX11IconViewGeometry();
		// gtk_widget_show (icon_view): the view shows it with the container.

		this.connectWorkarea();
	}

	// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_get_desktop
	getDesktop(): XfceDesktopHandle {
		return this.desktop;
	}

	// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_get_icon_view
	getIconView(): XfdesktopIconViewHandle {
		return this.iconView;
	}

	// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_get_menu_parent:
	// the Wayland layer-shell parent only; NULL on the Broadway (X11) path,
	// so do_menu_popup attaches the menu to the desktop.
	getMenuParent(): XfdesktopIconViewHandle | null {
		return null;
	}

	/** The XfwScreen the holder was made for. */
	getScreen(): XfwScreen {
		return this.screen;
	}

	destroy(): void {
		this.dispose();
	}
}

// xfdesktop-icon-view-holder.c xfdesktop_icon_view_holder_new
export function xfdesktopIconViewHolderNew(screen: XfwScreen, desktop: XfceDesktopHandle, iconView: XfdesktopIconViewHandle, accelGroup: GtkAccelGroup): XfdesktopIconViewHolder {
	return XfdesktopIconViewHolder.create(screen, desktop, iconView, accelGroup);
}
