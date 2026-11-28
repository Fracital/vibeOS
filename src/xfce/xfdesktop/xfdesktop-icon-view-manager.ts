// xfdesktop src/xfdesktop-icon-view-manager.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Abstract base of the file and window icon managers, worker side.
// XfwScreen is the PlatformServices bundle (windows, display, workspace
// groups); XfceDesktop is the worker-side XfceDesktopHandle.
import { GObject } from '../../vgtk/object.ts';
import type { PlatformServices, XfconfChannel } from '../../vgtk/platform/index.ts';
import type { XfceDesktopHandle } from './xfce-desktop-handle.ts';
import type { GtkSortType } from './xfdesktop-icon-view-handle.ts';
import type { MenuItem } from './messages.ts';
import {
	GtkAccelMap, xfceGtkAccelGroupConnectActionEntries, xfceGtkAccelGroupDisconnectActionEntries,
	type GtkAccelGroup, type XfceGtkActionEntry,
} from './common/gtk-accel.ts';
import { getIconViewActions, XfdesktopIconViewActions } from './common/xfdesktop-keyboard-shortcuts.ts';
import { xfconfGPropertyBind, xfconfGPropertyUnbind } from './common/xfconf-binding.ts';

// xfdesktop-common.h
export const DEFAULT_ICONS_ON_PRIMARY = false;
export const DESKTOP_ICONS_ON_PRIMARY_PROP = '/desktop-icons/primary';
export const DESKTOP_ICONS_CONFIRM_SORTING_PROP = '/desktop-icons/confirm-sorting';

export const enum XfdesktopIconViewManagerSortFlags {
	None = 0,
	AllDesktops = 1 << 0,
}

/** A GtkMenu a manager built, as the view will show it. */
export interface XfdesktopContextMenu {
	items: MenuItem[];
	/** The widget gtk_menu_attach_to_widget used; the icon view's monitor. */
	menuParent: string | null;
}

/** Modal dialog runner: gtk_dialog_run, answered by the view. */
export interface XfdesktopDialogRunner {
	/** Arrange Icons confirmation. Resolves true on GTK_RESPONSE_ACCEPT. */
	confirmArrangeIcons(): Promise<{ accepted: boolean; doNotAskAgain: boolean }>;
}

export interface XfdesktopIconViewManagerProperties {
	screen: PlatformServices;
	desktops: XfceDesktopHandle[];
	channel: XfconfChannel;
	/** XfdesktopBackdropManager; typed by its owner module at integration. */
	backdropManager: object;
	accelGroup: GtkAccelGroup;
	dialogs: XfdesktopDialogRunner;
}

// setting_bindings
const settingBindings = [
	{ setting: DESKTOP_ICONS_ON_PRIMARY_PROP, type: 'boolean', property: 'icons-on-primary' },
	{ setting: DESKTOP_ICONS_CONFIRM_SORTING_PROP, type: 'boolean', property: 'confirm-sorting' },
] as const;

export abstract class XfdesktopIconViewManager extends GObject {
	private readonly screen: PlatformServices;
	private desktops: XfceDesktopHandle[];
	private readonly channel: XfconfChannel;
	private readonly backdropManager: object;
	private readonly accelGroup: GtkAccelGroup;
	protected readonly dialogs: XfdesktopDialogRunner;
	private iconsOnPrimary = DEFAULT_ICONS_ON_PRIMARY;
	private confirmSorting = true;
	private readonly bindings: number[] = [];
	private accelMapSignal = 0;
	private constructed = false;

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_class_init
	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_init
	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_set_property
	constructor(properties: XfdesktopIconViewManagerProperties) {
		super({ 'icons-on-primary': DEFAULT_ICONS_ON_PRIMARY, 'confirm-sorting': true });
		this.screen = properties.screen;
		// g_list_copy of the construct-only list.
		this.desktops = [...properties.desktops];
		this.channel = properties.channel;
		this.backdropManager = properties.backdropManager;
		this.accelGroup = properties.accelGroup;
		this.dialogs = properties.dialogs;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_constructed
	// Subclasses call this at the end of their own construction, where
	// g_object_new would run the constructed chain.
	protected constructedBase(): void {
		if (this.constructed) return;
		this.constructed = true;
		this.accelMapChanged();
		// G_CONNECT_SWAPPED | G_CONNECT_AFTER
		this.accelMapSignal = GtkAccelMap.get().connect('changed', () => this.accelMapChanged(), { after: true });
		for (const binding of settingBindings) {
			this.bindings.push(xfconfGPropertyBind(this.channel, binding.setting, binding.type, this, binding.property));
		}
	}

	// get_property and set_property for the two bound settings.
	protected override propertyChanged(name: string, value: unknown): void {
		switch (name) {
			case 'icons-on-primary': this.setShowIconsOnPrimary(value === true); break;
			case 'confirm-sorting': this.confirmSorting = value === true; break;
		}
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_finalize
	override dispose(): void {
		GtkAccelMap.get().disconnect(this.accelMapSignal);
		const actions = getIconViewActions(iconViewActionFixup);
		xfceGtkAccelGroupDisconnectActionEntries(this.accelGroup, actions);
		for (const id of this.bindings.splice(0)) xfconfGPropertyUnbind(id);
		this.desktops = [];
		super.dispose();
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_set_show_icons_on_primary
	private setShowIconsOnPrimary(iconsOnPrimary: boolean): void {
		if (this.iconsOnPrimary !== iconsOnPrimary) {
			this.iconsOnPrimary = iconsOnPrimary;
			// The GObject property already holds the value; notify ran in setProperty.
		}
	}

	// xfdesktop-icon-view-manager.c accel_map_changed
	private accelMapChanged(): void {
		const actions = getIconViewActions(iconViewActionFixup);
		xfceGtkAccelGroupDisconnectActionEntries(this.accelGroup, actions);
		xfceGtkAccelGroupConnectActionEntries(this.accelGroup, actions, this);
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_get_screen
	getScreen(): PlatformServices {
		return this.screen;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_get_desktops
	getDesktops(): readonly XfceDesktopHandle[] {
		return this.desktops;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_get_channel
	getChannel(): XfconfChannel {
		return this.channel;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_get_backdrop_manager
	getBackdropManager(): object {
		return this.backdropManager;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_get_accel_group
	getAccelGroup(): GtkAccelGroup {
		return this.accelGroup;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_get_show_icons_on_primary
	getShowIconsOnPrimary(): boolean {
		return this.iconsOnPrimary;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_desktop_added
	desktopAdded(desktop: XfceDesktopHandle): void {
		this.desktops = [...this.desktops, desktop];
		this.desktopAddedImpl(desktop);
		this.notify('desktops');
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_desktop_removed
	desktopRemoved(desktop: XfceDesktopHandle): void {
		this.desktops = this.desktops.filter(item => item !== desktop);
		this.desktopRemovedImpl(desktop);
		this.notify('desktops');
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_get_focused_desktop
	getFocusedDesktop(): XfceDesktopHandle | null {
		return this.getFocusedDesktopImpl();
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_get_context_menu
	getContextMenu(desktop: XfceDesktopHandle, popupX: number, popupY: number): XfdesktopContextMenu | null {
		return this.getContextMenuImpl?.(desktop, popupX, popupY) ?? null;
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_sort_icons
	// gtk_dialog_run becomes an awaited dialog; the default response and the
	// "Do not ask me again" write match upstream.
	async sortIcons(sortType: GtkSortType, flags: XfdesktopIconViewManagerSortFlags): Promise<void> {
		if (!this.sortIconsImpl) return;
		if (this.confirmSorting) {
			const response = await this.dialogs.confirmArrangeIcons();
			if (response.accepted) {
				this.confirmSorting = !response.doNotAskAgain;
				if (!this.confirmSorting) await this.channel.setProperty(DESKTOP_ICONS_CONFIRM_SORTING_PROP, false, 'b');
				this.sortIconsImpl(sortType, flags);
			}
		} else {
			this.sortIconsImpl(sortType, flags);
		}
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_reload
	reload(): void {
		this.reloadImpl?.();
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_freeze
	freeze(): void {
		this.freezeImpl?.();
	}

	// xfdesktop-icon-view-manager.c xfdesktop_icon_view_manager_thaw
	thaw(): void {
		this.thawImpl?.();
	}

	// XfdesktopIconViewManagerClass virtual functions. Optional ones are
	// NULL in a subclass that does not set them.
	protected freezeImpl?(): void;
	protected thawImpl?(): void;
	protected abstract desktopAddedImpl(desktop: XfceDesktopHandle): void;
	protected abstract desktopRemovedImpl(desktop: XfceDesktopHandle): void;
	protected abstract getFocusedDesktopImpl(): XfceDesktopHandle | null;
	protected getContextMenuImpl?(desktop: XfceDesktopHandle, popupX: number, popupY: number): XfdesktopContextMenu | null;
	abstract activateIcons(): void;
	abstract toggleCursorIcon(): void;
	selectAllIcons?(): void;
	abstract unselectAllIcons(): void;
	protected sortIconsImpl?(sortType: GtkSortType, flags: XfdesktopIconViewManagerSortFlags): void;
	protected reloadImpl?(): void;

	/** XFDESKTOP_ICON_VIEW_MANAGER_GET_CLASS(manager)->sort_icons(...) */
	static classSortIcons(manager: XfdesktopIconViewManager, sortType: GtkSortType, flags: XfdesktopIconViewManagerSortFlags): void {
		manager.sortIconsImpl?.(sortType, flags);
	}
}

// xfdesktop-icon-view-manager.c icon_view_action_activate
function iconViewActionActivate(manager: unknown): void {
	(manager as XfdesktopIconViewManager).activateIcons();
}

// xfdesktop-icon-view-manager.c icon_view_action_toggle_cursor
function iconViewActionToggleCursor(manager: unknown): void {
	(manager as XfdesktopIconViewManager).toggleCursorIcon();
}

// xfdesktop-icon-view-manager.c icon_view_action_select_all
function iconViewActionSelectAll(manager: unknown): void {
	(manager as XfdesktopIconViewManager).selectAllIcons?.();
}

// xfdesktop-icon-view-manager.c icon_view_action_unselect_all
function iconViewActionUnselectAll(manager: unknown): void {
	(manager as XfdesktopIconViewManager).unselectAllIcons();
}

// xfdesktop-icon-view-manager.c icon_view_action_arrange_icons
// Calls the class vfunc directly, without the confirmation dialog.
function iconViewActionArrangeIcons(manager: unknown): void {
	XfdesktopIconViewManager.classSortIcons(manager as XfdesktopIconViewManager, 'ascending', XfdesktopIconViewManagerSortFlags.None);
}

// xfdesktop-icon-view-manager.c icon_view_action_fixup
export function iconViewActionFixup(entry: XfceGtkActionEntry): void {
	switch (entry.id) {
		case XfdesktopIconViewActions.Activate:
		case XfdesktopIconViewActions.ActivateAlt1:
		case XfdesktopIconViewActions.ActivateAlt2:
		case XfdesktopIconViewActions.ActivateAlt3:
		case XfdesktopIconViewActions.ActivateAlt4:
			entry.callback = iconViewActionActivate;
			break;
		case XfdesktopIconViewActions.ToggleCursor:
		case XfdesktopIconViewActions.ToggleCursorAlt1:
			entry.callback = iconViewActionToggleCursor;
			break;
		case XfdesktopIconViewActions.SelectAll:
			entry.callback = iconViewActionSelectAll;
			break;
		case XfdesktopIconViewActions.UnselectAll:
			entry.callback = iconViewActionUnselectAll;
			break;
		case XfdesktopIconViewActions.ArrangeIcons:
			entry.callback = iconViewActionArrangeIcons;
			break;
		default:
			throw Error('g_assert_not_reached: icon view action ' + entry.id);
	}
}
