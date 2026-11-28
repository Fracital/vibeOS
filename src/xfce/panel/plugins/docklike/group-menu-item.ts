// xfce4-docklike-plugin 0.5.1, src/GroupMenuItem.cpp, the worker half: the
// label markup, the icon and the active_menu_item class. The GtkEventBox,
// its grid, the close button and their input callbacks are in
// docklike.view.ts (DockMenuItemView). GPL-3.0-or-later.
import type { DocklikeContext } from './docklike.ts';
import type { GroupWindow } from './group-window.ts';
import { Timeout } from './helpers.ts';
import { XfwWindowState } from './xfw.ts';

// the markup of updateLabel: <b> for the active window, <i> when minimized
export type MenuItemLabelStyle = 'plain' | 'bold' | 'italic';

export class GroupMenuItem {
	readonly mGroupWindow: GroupWindow;
	activeMenuItem = false;
	labelText = '';
	labelStyle: MenuItemLabelStyle = 'plain';
	// xfw_window_get_icon (window, 16, scale): the published window icon,
	// or the application icon name, or the fallback themed icon
	iconUrl: string | null = null;
	iconName: string | null = null;
	readonly mPreviewTimeout = new Timeout();

	constructor(private readonly ctx: DocklikeContext, groupWindow: GroupWindow) {
		this.mGroupWindow = groupWindow;

		if (ctx.xfw.getActiveWindow() === groupWindow.mXfwWindow)
			this.activeMenuItem = true;

		let sleepMS = 1000;
		if (ctx.settings.previewSleep.get())
			sleepMS = ctx.settings.previewSleep.get();

		this.mPreviewTimeout.setup(sleepMS, () => {
			this.updatePreview();
			return true;
		});
	}

	// ~GroupMenuItem
	destroy(): void {
		this.mPreviewTimeout.stop();
	}

	// Help::Gtk::cssClassAdd/Remove (mItem, "active_menu_item") in Xfw.cpp
	setActiveClass(active: boolean): void {
		this.activeMenuItem = active;
	}

	updateLabel(): void {
		const winName = this.mGroupWindow.mXfwWindow.getName();
		this.labelText = winName;

		if (this.ctx.xfw.getActiveWindow() === this.mGroupWindow.mXfwWindow)
			this.labelStyle = 'bold';
		else if (this.mGroupWindow.getState(XfwWindowState.Minimized))
			this.labelStyle = 'italic';
		else
			this.labelStyle = 'plain';
		this.ctx.changed();
	}

	updateIcon(): void {
		const window = this.mGroupWindow.mXfwWindow;
		this.iconUrl = window.info.icon ?? null;
		this.iconName = this.iconUrl === null ? this.ctx.xfw.windowIconName(window) ?? 'window-maximize-symbolic' : null;
		this.ctx.changed();
	}

	// the thumbnail is taken with gdk_x11_window_foreign_new_for_display
	// under #ifdef ENABLE_X11, which the wasm build (-Dx11=disabled) does not
	// define: the preview image stays empty there, and here
	updatePreview(): void {
		if (this.mGroupWindow.getState(XfwWindowState.Minimized))
			return; // minimized windows never need a new thumbnail
	}
}
