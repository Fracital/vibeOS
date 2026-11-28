// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-plugin.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. Size/orientation metrics for plugins that are not yet
// built on XfcePanelPlugin (xfce-panel-plugin.ts); both share one algorithm.
import { XfcePanelPluginMode } from './libxfce4panel-enums.ts';
import { panelPluginIconSize, panelPluginRealSize } from './xfce-panel-plugin.ts';

export { XfcePanelPluginMode as PanelPluginMode };

export class PanelPluginMetrics {
	constructor(
		public size: number,
		public nrows: number,
		public iconSize: number,
		public mode: XfcePanelPluginMode,
	) {}

	// xfce_panel_plugin_get_size
	getSize(): number {
		return panelPluginRealSize(this.size, this.nrows);
	}

	// xfce_panel_plugin_get_icon_size
	getIconSize(): number {
		return panelPluginIconSize(this.size, this.nrows, this.iconSize);
	}

	// xfce_panel_plugin_get_orientation
	getOrientation(): 'horizontal' | 'vertical' {
		return this.mode === XfcePanelPluginMode.Horizontal ? 'horizontal' : 'vertical';
	}
}
