// The two constructors xfdesktop_application_set_icon_style calls:
// xfdesktop_window_icon_manager_new (src/xfdesktop-window-icon-manager.c)
// and xfdesktop_file_icon_manager_new (src/xfdesktop-file-icon-manager.c),
// 37729c47. SPDX-License-Identifier: GPL-2.0-or-later
// Until the translated managers land, both return an adapter over the
// existing worker icon code (xfdesktop.worker.ts), which keeps the live
// desktop's frames, actions and selection behavior. The adapter is a real
// XfdesktopIconViewManager, so the application drives it through the base
// API (desktop_added/removed, get_context_menu, sort_icons with its
// confirmation, reload). The integrator replaces the two function bodies.
import type { PlatformServices, XfconfChannel } from '../../vgtk/platform/index.ts';
import type { GtkAccelGroup } from './common/gtk-accel.ts';
import type { MenuItem } from './messages.ts';
import type { XfceDesktopHandle } from './xfce-desktop-handle.ts';
import type { GtkSortType, XfdesktopIconViewHandle, XfdesktopIconViewHolderHandle } from './xfdesktop-icon-view-handle.ts';
import {
	XfdesktopIconViewManager, XfdesktopIconViewManagerSortFlags,
	type XfdesktopContextMenu, type XfdesktopDialogRunner,
} from './xfdesktop-icon-view-manager.ts';
import { xfdesktopWindowIconManagerNew as translatedWindowIconManagerNew } from './xfdesktop-window-icon-manager.ts';
import type { MenuIconLookup } from './xfw-window-action-menu.ts';

/** The existing worker icon code, as the adapter needs it. */
export interface LegacyIconBackend {
	/** Rebuild frames for the application's current desktops. */
	queueRefresh(): void;
	/** Lay out the icons of these desktops in sort order and save positions. */
	arrange(desktops: readonly XfceDesktopHandle[]): void;
	/** Reload the icon models (the file or window list). */
	reload(): void;
	/** The menu this style shows for a desktop with no icon selection. */
	rootMenu(style: number): MenuItem[] | null;
	/** Run a menu item's callback. */
	activateMenuItem(action: string, desktop: XfceDesktopHandle, time: number): void;
}

export interface IconViewManagerConstruct {
	screen: PlatformServices;
	channel: XfconfChannel;
	accelGroup: GtkAccelGroup;
	backdropManager: object;
	desktops: readonly XfceDesktopHandle[];
	dialogs: XfdesktopDialogRunner;
	backend: LegacyIconBackend;
	/** g_object_new (XFDESKTOP_TYPE_ICON_VIEW, ...) for a desktop: the worker proxy. */
	createIconView(desktop: XfceDesktopHandle): XfdesktopIconViewHandle;
	/** xfdesktop_icon_view_holder_new */
	createIconViewHolder(desktop: XfceDesktopHandle, iconView: XfdesktopIconViewHandle): XfdesktopIconViewHolderHandle;
	/** GTK_ICON_SIZE_MENU icons for the window manager's menu items, from a worker cache. */
	menuIcon?: MenuIconLookup;
}

/** A context menu whose items run their callbacks through the manager. */
export interface ActivatableContextMenu extends XfdesktopContextMenu {
	activate(action: string, time: number): void;
}

/** A manager with the menu's arrange callback (both upstream managers have one). */
export interface MenuArrangeIcons {
	menuArrangeIcons(): Promise<void>;
}

export function hasMenuArrangeIcons(manager: object): manager is MenuArrangeIcons {
	return typeof (manager as Partial<MenuArrangeIcons>).menuArrangeIcons === 'function';
}

export function isActivatableContextMenu(menu: XfdesktopContextMenu): menu is ActivatableContextMenu {
	return typeof (menu as Partial<ActivatableContextMenu>).activate === 'function';
}

const ICON_STYLE_WINDOWS = 1;
const ICON_STYLE_FILES = 2;

class LegacyIconViewManager extends XfdesktopIconViewManager {
	constructor(properties: IconViewManagerConstruct, private readonly backend: LegacyIconBackend, private readonly style: number) {
		super({ ...properties, desktops: [...properties.desktops] });
		this.constructedBase();
		backend.queueRefresh();
	}

	protected desktopAddedImpl(_desktop: XfceDesktopHandle): void {
		this.backend.queueRefresh();
	}

	protected desktopRemovedImpl(_desktop: XfceDesktopHandle): void {
		this.backend.queueRefresh();
	}

	protected getFocusedDesktopImpl(): XfceDesktopHandle | null {
		return this.getDesktops().find(desktop => desktop.hasToplevelFocus()) ?? null;
	}

	protected override getContextMenuImpl(desktop: XfceDesktopHandle): ActivatableContextMenu | null {
		const items = this.backend.rootMenu(this.style);
		if (!items) return null;
		return {
			items, menuParent: desktop.id,
			activate: (action, time) => {
				if (action === 'arrange') void this.menuArrangeIcons();
				else this.backend.activateMenuItem(action, desktop, time);
			},
		};
	}

	// Selection lives in the view-side icon view of the existing code; it
	// handles these keys itself before they reach the accel group.
	activateIcons(): void {}
	toggleCursorIcon(): void {}
	override selectAllIcons(): void {}
	unselectAllIcons(): void {}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_sort_icons:
	// every desktop, or the first active one.
	protected override sortIconsImpl(_sortType: GtkSortType, flags: XfdesktopIconViewManagerSortFlags): void {
		const sortAll = (flags & XfdesktopIconViewManagerSortFlags.AllDesktops) !== 0;
		const desktops: XfceDesktopHandle[] = [];
		for (const desktop of this.getDesktops()) {
			if (sortAll || desktop.isActive()) {
				desktops.push(desktop);
				if (!sortAll) break;
			}
		}
		this.backend.arrange(desktops);
	}

	// xfdesktop-file-icon-manager.c xfdesktop_file_icon_menu_arrange_icons
	menuArrangeIcons(): Promise<void> {
		return this.sortIcons('ascending', XfdesktopIconViewManagerSortFlags.None);
	}

	protected override reloadImpl(): void {
		this.backend.reload();
	}
}

// xfdesktop-window-icon-manager.c xfdesktop_window_icon_manager_new: the
// translated manager over the icon view proxy (xfdesktop-window-icon-manager.ts).
// create_icon_view_holder takes the application's XfwScreen and accel group;
// the factory already closed over them, so they are dropped here.
export function xfdesktopWindowIconManagerNew(properties: IconViewManagerConstruct): XfdesktopIconViewManager {
	return translatedWindowIconManagerNew({
		screen: properties.screen,
		channel: properties.channel,
		accelGroup: properties.accelGroup,
		backdropManager: properties.backdropManager,
		desktops: [...properties.desktops],
		dialogs: properties.dialogs,
		createIconView: desktop => properties.createIconView(desktop),
		createIconViewHolder: (_screen, desktop, iconView) => properties.createIconViewHolder(desktop, iconView),
		menuIcon: properties.menuIcon,
	});
}

// xfdesktop-file-icon-manager.c xfdesktop_file_icon_manager_new. The
// existing code resolves the desktop folder itself; folder is the path
// g_get_user_special_dir (G_USER_DIRECTORY_DESKTOP) gave the application.
export function xfdesktopFileIconManagerNew(properties: IconViewManagerConstruct, _folder: string): XfdesktopIconViewManager {
	return new LegacyIconViewManager(properties, properties.backend, ICON_STYLE_FILES);
}
