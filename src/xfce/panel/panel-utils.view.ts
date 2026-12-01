// xfce4-panel e801d6e2, common/panel-utils.c: the autohide half of
// panel_utils_builder_new, which every internal plugin's properties dialog
// goes through. Copyright (C) 2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. View side; panel-utils.ts has panel_utils_show_help.
import type { GObject } from '../../vgtk/object.ts';
import { XfcePanelPluginProviderSignal } from './vgtk-panel/provider.ts';

// the XfcePanelPlugin call the helpers make
export interface PanelUtilsPlugin {
	blockAutohide(blocked: boolean): void;
}

// panel_utils_block_autohide
function panelUtilsBlockAutohide(plugin: PanelUtilsPlugin): void {
	plugin.blockAutohide(true);
}

// panel_utils_unblock_autohide
function panelUtilsUnblockAutohide(plugin: PanelUtilsPlugin): void {
	plugin.blockAutohide(false);
}

// the "show" and "hide" handlers panel_utils_builder_new connects on the
// dialog. A vgtk dialog built visible never emits "show", and vgtk destroy
// does not hide first as gtk_widget_dispose does, so a dialog that is
// already shown blocks now and destroy counts as hide.
export function panelUtilsBuilderConnectAutohide(plugin: PanelUtilsPlugin, dialog: GObject): void {
	let blocked = false;
	const show = () => {
		if (blocked) return;
		blocked = true;
		panelUtilsBlockAutohide(plugin);
	};
	const hide = () => {
		if (!blocked) return;
		blocked = false;
		panelUtilsUnblockAutohide(plugin);
	};
	dialog.connect('show', show);
	dialog.connect('hide', hide);
	dialog.connect('destroy', hide);
	if (dialog.getProperty<boolean>('visible')) show();
}

// xfce_panel_plugin_block_autohide for the plugin dialogs. The dialogs
// outlive the panel view's re-renders, which build a new XfcePanelPlugin
// each time, so their lock counter is kept per plugin id here and sends
// LOCK_PANEL and UNLOCK_PANEL at the same edges as the plugin's own counter.
export class PanelDialogAutohideLocks {
	private readonly counts = new Map<number, number>();
	constructor(private readonly emit: (id: number, signal: XfcePanelPluginProviderSignal) => void) {}

	plugin(id: number): PanelUtilsPlugin {
		return { blockAutohide: blocked => this.blockAutohide(id, blocked) };
	}

	private blockAutohide(id: number, blocked: boolean): void {
		const count = this.counts.get(id) ?? 0;
		if (blocked) {
			// increase the counter, tell panel it needs to lock
			this.counts.set(id, count + 1);
			if (count === 0) this.emit(id, XfcePanelPluginProviderSignal.LockPanel);
			return;
		}
		// decrease the counter; at 0 the panel may autohide again
		if (count <= 0) return;
		if (count === 1) {
			this.counts.delete(id);
			this.emit(id, XfcePanelPluginProviderSignal.UnlockPanel);
		} else this.counts.set(id, count - 1);
	}
}

// panel_utils_set_atk_info: the accessible name and description, here the
// ARIA name and description of the widget's element. NULL keeps the old value.
export function panelUtilsSetAtkInfo(widget: { element: HTMLElement }, name: string | null, description: string | null): void {
	if (name !== null) widget.element.setAttribute('aria-label', name);
	if (description !== null) widget.element.setAttribute('aria-description', description);
}

// destroy_later, the G_PRIORITY_HIGH idle of panel_utils_destroy_later: the
// menu that emitted "deactivate" is destroyed after its handlers return,
// before the activated item's callbacks that run later in the same cycle
// would see a destroyed widget.
export function panelUtilsDestroyLater(widget: { destroy(): void }): void {
	queueMicrotask(() => widget.destroy());
}

// panel_utils_device_grab: xfce_gdk_device_grab on the effective toplevel,
// which retries gdk_seat_grab up to 2500 times 100 microseconds apart. A
// page has one pointer and keyboard and no other client can hold them, so
// the first try succeeds unless the grab callback refuses.
export function panelUtilsDeviceGrab(grab: () => boolean = () => true): boolean {
	for (let i = 0; i < 2500; i++) if (grab()) return true;
	return false;
}
