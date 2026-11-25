// xfdesktop src/xfdesktop-window-icon-manager.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Xfw monitor membership maps to intersections with the WM monitor bounds.
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { WindowInfo, WindowList } from '../../vgtk/platform/index.ts';
import { windowWithState, type WindowStateProvider } from './window-state.ts';
import type { XfdesktopWindowIconModel, WindowModelItem } from './xfdesktop-window-icon-model.ts';

export class XfdesktopWindowIconManager {
	private monitorOverrides = new Map<string, string>();

	constructor(private readonly model: XfdesktopWindowIconModel, private readonly windows: WindowList, private readonly provider?: WindowStateProvider) {}

	filterVisibleFunc(window: WindowInfo, monitor: MonitorInfo): boolean {
		window = windowWithState(window, this.provider);
		const activeWorkspace = this.windows.getWorkspace();
		const override = this.monitorOverrides.get(window.id);
		const onMonitor = override !== undefined ? override === monitor.id
			: window.x < monitor.x + monitor.width && window.x + window.width > monitor.x
			&& window.y < monitor.y + monitor.height && window.y + window.height > monitor.y;
		return !window.skipTaskbar && window.minimized && (window.workspace === activeWorkspace || window.sticky) && onMonitor;
	}

	getVisibleItems(monitor: MonitorInfo): WindowModelItem[] {
		return this.model.getItems().filter(item => this.filterVisibleFunc(item.window, monitor));
	}

	moveIcon(id: string, monitorId: string, row: number, col: number): void {
		this.monitorOverrides.set(id, monitorId);
		this.model.setPosition(id, row, col);
	}

	async activate(id: string): Promise<void> {
		if (!this.model.getWindow(id)) return;
		await this.windows.unminimize(id);
		await this.windows.activate(id);
	}
}
