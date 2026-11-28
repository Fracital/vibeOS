// xfce4-panel e801d6e2, panel/panel-plugin-external.c (the GtkBox in the
// itembar), panel-plugin-external-wrapper-broadway.c (size_allocate, the
// panel window's configure-event, the synthetic crossing events) and
// panel_plugin_external_child_ask_restart_dialog.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later.
//
// The slot of an external plugin in the JS panel. wrapper-2.0 draws the
// plugin in a Broadway dock window of its own over the slot; this side only
// reserves the slot's size (SetRequisition) and reports where it is in
// Broadway root coordinates. The Broadway root is the vibeOS root when the
// native shell owns the display (src/dom/desktop.ts displayArea), and the
// dock mount holder of a panel window covers that root (src/dom/wmHost.ts),
// so the root origin of the panel window is its offset in the holder.
import type { CloneValue, DisplayHost, ProgramMessage, ViewContext } from '../../vgtk/index.ts';
import { GtkBox, GtkDialog, GtkMessageDialog } from '../../vgtk/index.ts';
import { ChildOption } from './panel-itembar.ts';
import type { PanelWindowView } from './panel-window.view.ts';
import type { ExternalPluginData } from './panel-plugin-external-host.ts';
import type { ExternalPanelWindow } from './panel-plugin-external.ts';

// GtkResponseType
const GTK_RESPONSE_REJECT = -2, GTK_RESPONSE_OK = -5;

// the itembar child properties of the plugin (expand, shrink, small) as the
// one child option of the JS itembar
export function externalChildOption(data: ExternalPluginData): ChildOption {
	if (data.expand) return ChildOption.Expand;
	if (data.shrink) return ChildOption.Shrink;
	if (data.small) return ChildOption.Small;
	return ChildOption.None;
}

export class ExternalSlotView extends GtkBox {
	// panel_plugin_external_set_mode orients the box with the panel
	constructor(readonly uniqueId: number, mode: number, requisition: { width: number; height: number }) {
		super({ visible: true, orientation: mode === 0 ? 'horizontal' : 'vertical' });
		this.addCssClass('xfce4-panel-external');
		this.element.dataset.panelExternal = String(uniqueId);
		this.setSizeRequest(requisition.width, requisition.height);
	}
}

interface Slot {
	widget: ExternalSlotView;
	panel: PanelWindowView;
	panelId: number;
	monitorId: string;
	last: string;
	handlers: [object, number][];
}

export class ExternalPluginsView {
	private readonly slots = new Map<number, Slot>();
	private readonly dialogs = new Set<GtkDialog>();

	constructor(
		private readonly context: Pick<ViewContext, 'send'>,
		private readonly display: DisplayHost,
		private readonly mountTransient?: (dialog: GtkDialog) => () => void,
	) {}

	// the external plugin's widget for the itembar (panel_application_plugin_insert)
	insert(panel: PanelWindowView, panelId: number, uniqueId: number, data: ExternalPluginData, mode: number, monitorId: string): ExternalSlotView {
		this.remove(uniqueId);
		const widget = new ExternalSlotView(uniqueId, mode, data.requisition);
		const slot: Slot = { widget, panel, panelId, monitorId, last: '', handlers: [] };
		// panel_plugin_external_wrapper_broadway_size_allocate
		slot.handlers.push([widget, widget.connect('size-allocate', () => this.report(slot, false))]);
		// panel_plugin_external_wrapper_broadway_window_configured, after the
		// panel window moved or was resized
		slot.handlers.push([panel, panel.connect('size-allocate', () => this.report(slot, true))]);
		// the autohide state change that panel_window_plugins_update
		// (PLUGIN_PROP_HIDDEN_EVENT) reports, here as the panel window
		// hiding and showing again
		slot.handlers.push([panel, panel.connect('notify::visible', () => {
			this.context.send('external-hidden', { id: uniqueId, hidden: !panel.getProperty<boolean>('visible') });
			this.report(slot, true);
		})]);
		// gtk_widget_set_sensitive () on the plugin
		slot.handlers.push([widget, widget.connect('notify::sensitive', () =>
			this.context.send('external-sensitive', { id: uniqueId, sensitive: widget.getProperty<boolean>('sensitive') }))]);
		widget.connect('destroy', () => { if (this.slots.get(uniqueId) === slot) this.remove(uniqueId); });
		this.slots.set(uniqueId, slot);
		return widget;
	}

	private remove(id: number): void {
		const slot = this.slots.get(id);
		if (!slot) return;
		this.slots.delete(id);
		for (const [object, handler] of slot.handlers) (object as GtkBox).disconnect(handler);
	}

	// the allocation of the slot in the panel window and the window's root origin
	geometry(slot: Slot): ExternalPanelWindow {
		const panel = slot.panel.element, holder = panel.parentElement;
		const slotRect = slot.widget.element.getBoundingClientRect(), panelRect = panel.getBoundingClientRect();
		const monitors = this.display.monitors();
		const monitor = monitors.findIndex(m => m.id === slot.monitorId);
		const rootRect = holder?.getBoundingClientRect();
		return {
			allocation: {
				x: Math.round(slotRect.left - panelRect.left), y: Math.round(slotRect.top - panelRect.top),
				width: Math.round(slotRect.width), height: Math.round(slotRect.height),
			},
			origin: panel.isConnected && rootRect ? { x: Math.round(panelRect.left - rootRect.left), y: Math.round(panelRect.top - rootRect.top) } : null,
			visible: slot.panel.getProperty<boolean>('visible') && !panel.hidden && panel.isConnected,
			monitor: monitor < 0 ? null : monitor,
			monitors: monitors.length,
		};
	}

	private report(slot: Slot, configure: boolean): void {
		if (this.slots.get(slot.widget.uniqueId) !== slot) return;
		const window = this.geometry(slot), text = JSON.stringify(window);
		// the wrapper compares with its own copy too; this only saves messages
		if (text === slot.last) return;
		slot.last = text;
		this.context.send('external-geometry', { id: slot.widget.uniqueId, window, configure } as unknown as CloneValue);
	}

	// worker messages; true when the message was the external plugins'
	receive(message: ProgramMessage): boolean {
		if (!message.type.startsWith('external-')) return false;
		const p = message.payload as Record<string, unknown> | undefined;
		const id = typeof p?.id === 'number' ? p.id : -1;
		const slot = this.slots.get(id);
		switch (message.type) {
			case 'external-requisition':
				// panel_plugin_external_wrapper_broadway_proxy_set_requisition
				if (slot && typeof p?.width === 'number' && typeof p.height === 'number') slot.widget.setSizeRequest(p.width, p.height);
				break;
			case 'external-pointer':
				// the toplevel's enter_notify_event or leave_notify_event
				slot?.panel.element.dispatchEvent(new PointerEvent(p?.inside === true ? 'pointerenter' : 'pointerleave'));
				break;
			case 'external-autohide':
				// panel_window_freeze_autohide and panel_window_thaw_autohide
				if (p?.freeze === true) slot?.panel.model.freezeAutohide();
				else slot?.panel.model.thawAutohide();
				break;
			case 'external-focus':
				// panel_window_focus
				slot?.panel.model.focus();
				break;
			case 'external-move':
				console.info('Native panel: moving plugin ' + id + ' by drag is not implemented');
				break;
			case 'external-restart':
				if (typeof p?.serial === 'number' && typeof p.primary === 'string' && typeof p.secondary === 'string')
					this.askRestart(id, p.serial, p.primary, p.secondary);
				break;
		}
		return true;
	}

	// panel_plugin_external_child_ask_restart_dialog
	private askRestart(id: number, serial: number, primary: string, secondary: string): void {
		const answer = (execute: boolean) => this.context.send('external-restart-response', { id, serial, execute });
		if (!this.mountTransient) { answer(true); return; }
		const dialog = new GtkMessageDialog({ title: 'Plugin Restart', 'message-type': 'question', buttons: 'none', text: primary, 'secondary-text': secondary, 'window-position': 'center', visible: true });
		dialog.addButton('Execute', GTK_RESPONSE_OK);
		dialog.addButton('Remove', GTK_RESPONSE_REJECT);
		dialog.setDefaultResponse(GTK_RESPONSE_OK);
		let answered = false;
		dialog.connect('response', (_, response) => {
			if (answered) return;
			answered = true;
			answer(response !== GTK_RESPONSE_REJECT);
			dialog.destroy();
		});
		const unmount = this.mountTransient(dialog);
		this.dialogs.add(dialog);
		dialog.connect('destroy', () => {
			this.dialogs.delete(dialog);
			unmount();
			// a dialog closed without a button: gtk_dialog_run returns
			// GTK_RESPONSE_DELETE_EVENT, which is not REJECT
			if (!answered) { answered = true; answer(true); }
		});
		dialog.present();
	}

	// the panels are rebuilt from a snapshot
	clear(): void {
		for (const id of [...this.slots.keys()]) this.remove(id);
	}

	dispose(): void {
		this.clear();
		for (const dialog of [...this.dialogs]) dialog.destroy();
	}
}
