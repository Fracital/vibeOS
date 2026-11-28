// xfce4-panel e801d6e2 with wasm/xfce/patches/xfce4-panel-e801d6e2-external-plugins.patch,
// panel/panel-plugin-external-wrapper-broadway.c.
// Copyright (C) 2022 Gael Bonithon <gael@xfce.org>.
// Copyright (C) 2026 vibeOS contributors (Broadway port of the Wayland wrapper).
// GPL-2.0-or-later.
//
// Broadway has no window embedding, so wrapper-2.0 shows the plugin in an
// undecorated dock window of its own (wrapper/wrapper-plug-broadway.c),
// which this side keeps at the root geometry of the plugin's slot in the
// panel. The JS panel's slot is a DOM box in a dock mount of the vibeOS
// root; the view reports its allocation and the panel window's root origin
// (panel-plugin-external.view.ts), which stand in for size_allocate and the
// panel window's configure-event.
import type { Bus, Unsubscribe } from '../../vgtk/platform/index.ts';
import {
	OFFSCREEN, PluginArgv, ProviderPropType,
	type ExternalPanelWindow, type ExternalPluginHost, type ExternalScheduler, type PanelModuleInfo,
} from './panel-plugin-external.ts';
import {
	PanelPluginExternalWrapper, PANEL_DBUS_EXTERNAL_INTERFACE, panelDbusPluginName, panelDbusPluginPath,
} from './panel-plugin-external-wrapper.ts';

// What the Broadway wrapper asks of the panel window around the slot.
export interface ExternalBroadwayView {
	// gtk_widget_set_size_request on the external plugin
	setSizeRequest(width: number, height: number): void;
	// the toplevel's enter_notify_event and leave_notify_event
	pointerEnter(): void;
	pointerLeave(): void;
}

export class PanelPluginExternalWrapperBroadway extends PanelPluginExternalWrapper {
	private readonly proxy: Unsubscribe[] = [];
	private monitor: number | null = null;
	private readonly geometry = { x: 0, y: 0, width: 0, height: 0 };
	private panelWindow: ExternalPanelWindow | null = null;
	// the last requisition from SetRequisition, which the panel keeps across
	// views of the same plugin
	requisition: { width: number; height: number } = { width: -1, height: -1 };

	// panel_plugin_external_wrapper_broadway_class_init, _init and _constructed
	constructor(module: PanelModuleInfo, uniqueId: number, args: readonly string[] | null, host: ExternalPluginHost, bus: Bus, private readonly view: ExternalBroadwayView, scheduler?: ExternalScheduler) {
		// first let ExternalWrapper do its part of the D-Bus job
		super(module, uniqueId, args, host, bus, scheduler);
		if (!this.exported) return;
		const name = panelDbusPluginName(uniqueId), path = panelDbusPluginPath(uniqueId);
		try {
			const on = (member: string, callback: (args: unknown[]) => void) =>
				this.proxy.push(bus.subscribe({ sender: name, path, interfaceName: PANEL_DBUS_EXTERNAL_INTERFACE, member }, signal => callback(signal.args)));
			// PluginExternal gives WrapperPlug its geometry (position and size), which in turn
			// gives it its requisition (size only)
			on('SetRequisition', args => this.proxySetRequisition(args));
			// when the plug is ready to receive its geometry, in particular
			on('Embedded', () => this.proxyEmbedded());
			// forward pointer events from the plug to the panel
			on('PointerEnter', () => this.proxyPointerEnter());
			on('PointerLeave', () => this.proxyPointerLeave());
			this.host.debug?.('Created D-BUS proxy at path ' + path);
		} catch (error) {
			for (const unsubscribe of this.proxy.splice(0)) unsubscribe();
			this.host.critical?.('Failed to create D-BUS proxy at path ' + path + ': ' + (error instanceof Error ? error.message : String(error)));
		}
	}

	// panel_plugin_external_wrapper_broadway_finalize
	override dispose(): void {
		if (this.isDisposed()) return;
		for (const unsubscribe of this.proxy.splice(0)) unsubscribe();
		super.dispose();
	}

	// panel_plugin_external_wrapper_broadway_window_configured
	windowConfigured(window: ExternalPanelWindow): boolean {
		this.setGeometryImpl(window);
		return false;
	}

	// panel_plugin_external_wrapper_broadway_size_allocate. The view gives
	// the new allocation in window; a new panel window replaces the
	// configure-event connection, here the window record itself.
	sizeAllocate(window: ExternalPanelWindow | null): void {
		if (window !== this.panelWindow) this.panelWindow = window;
		if (window !== null) this.setGeometryImpl(window);
	}

	// panel_plugin_external_wrapper_broadway_spawn: g_spawn_async with
	// G_SPAWN_DO_NOT_REAP_CHILD, the child watch reaps it
	protected spawnImpl(argv: string[]): Promise<number> {
		return this.host.spawn(argv);
	}

	// panel_plugin_external_wrapper_broadway_get_argv
	protected override getArgv(args: readonly string[] | null): string[] | null {
		const argv = super.getArgv(args);
		if (argv !== null) argv[PluginArgv.SocketId] = '0';
		return argv;
	}

	// panel_plugin_external_wrapper_broadway_set_background_color
	protected setBackgroundColorImpl(): void {
		// X11 only
	}

	// panel_plugin_external_wrapper_broadway_set_background_image
	protected setBackgroundImageImpl(): void {
		// X11 only
	}

	// panel_plugin_external_wrapper_broadway_set_geometry
	protected setGeometryImpl(window: ExternalPanelWindow): void {
		const geom = this.geometry;
		const monitor = window.monitor;
		if (monitor !== this.monitor) {
			this.monitor = monitor;
			// gdk_display_get_monitor_at_window gives no monitor before the
			// plugin is realized; the loop then ends at n_monitors
			this.queueAdd(ProviderPropType.SetMonitor, { type: 'int', value: monitor ?? window.monitors });
		}
		const alloc = window.allocation;
		let x: number, y: number;
		if (window.visible && window.origin !== null) {
			x = alloc.x + window.origin.x;
			y = alloc.y + window.origin.y;
		} else {
			x = y = OFFSCREEN;
		}
		if (x !== geom.x || y !== geom.y || alloc.width !== geom.width || alloc.height !== geom.height) {
			geom.x = x;
			geom.y = y;
			geom.width = alloc.width;
			geom.height = alloc.height;
			this.queueAdd(ProviderPropType.SetGeometry, { type: 'variant', value: { signature: '(iiii)', value: [x, y, alloc.width, alloc.height] } });
		}
	}

	// panel_plugin_external_wrapper_broadway_proxy_set_requisition
	proxySetRequisition(args: unknown[]): void {
		const [size] = args as [[number, number]];
		if (!Array.isArray(size)) return;
		const [width, height] = size;
		this.requisition = { width: Number(width), height: Number(height) };
		this.view.setSizeRequest(this.requisition.width, this.requisition.height);
	}

	// panel_plugin_external_wrapper_broadway_proxy_embedded
	proxyEmbedded(): void {
		// reset geometry when child is respawned
		this.monitor = null;
		this.geometry.x = 0;
		this.geometry.y = 0;
		this.geometry.width = 0;
		this.geometry.height = 0;
		this.setEmbedded(true);
		// the panel window allocated the slot before the plug was ready, and
		// GTK allocates again when the plug's requisition arrives; send the
		// slot geometry from the last allocation now, the reset above having
		// made it differ
		if (this.panelWindow !== null) this.setGeometryImpl(this.panelWindow);
	}

	// panel_plugin_external_wrapper_broadway_proxy_pointer_enter
	proxyPointerEnter(): void {
		this.view.pointerEnter();
	}

	// panel_plugin_external_wrapper_broadway_proxy_pointer_leave
	proxyPointerLeave(): void {
		this.view.pointerLeave();
	}

	// panel_plugin_external_wrapper_broadway_pointer_is_outside
	protected async pointerIsOutsideImpl(): Promise<boolean> {
		try {
			const [outside] = await this.bus.call(panelDbusPluginName(this.uniqueId), panelDbusPluginPath(this.uniqueId), PANEL_DBUS_EXTERNAL_INTERFACE, 'PointerIsOutside', '', []);
			return outside === true;
		} catch (error) {
			this.host.warning?.('PointerIsOutside call failed: ' + (error instanceof Error ? error.message : String(error)));
			return false;
		}
	}
}
