// xfce4-panel e801d6e2, libxfce4panel/xfce-panel-plugin.c.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. Size/orientation calculations only; GObject widget base,
// provider properties, signal emission, menu, focus and lifecycle remain pending.

export enum PanelPluginMode {
	Horizontal, Vertical, Deskbar
}

export class PanelPluginMetrics {
	constructor(
		public size: number,
		public nrows: number,
		public iconSize: number,
		public mode: PanelPluginMode,
	) {}

	getSize(): number {
		const realSize = this.size * this.nrows;
		return Math.max(16, realSize);
	}

	getIconSize(): number {
		const padding = 4;
		if (this.iconSize === 0) {
			const width = Math.trunc(this.getSize() / this.nrows);
			if (width < 16 + padding) return 12;
			if (width < 24 + padding) return 16;
			if (width < 32 + padding) return 24;
			if (width < 38 + padding) return 32;
			return width - padding;
		}
		return this.iconSize;
	}

	getOrientation(): 'horizontal' | 'vertical' {
		return this.mode === PanelPluginMode.Horizontal ? 'horizontal' : 'vertical';
	}
}
