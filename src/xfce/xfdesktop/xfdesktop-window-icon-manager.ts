// xfdesktop src/xfdesktop-window-icon-manager.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Xfw monitor membership maps to intersections with the WM monitor bounds.
import type { MonitorInfo } from '../../vgtk/display.ts';
import type { WindowInfo, WindowList } from '../../vgtk/platform/index.ts';
import { windowWithState, type WindowStateProvider } from './window-state.ts';
import type { XfdesktopWindowIconModel, WindowModelItem } from './xfdesktop-window-icon-model.ts';

export class XfdesktopWindowIconManager {
	private monitorOverrides = new WeakMap<WindowModelItem, string>();

	constructor(private readonly model: XfdesktopWindowIconModel, private readonly windows: WindowList, private readonly provider?: WindowStateProvider) {}

	filterVisibleFunc(window: WindowInfo, monitor: MonitorInfo): boolean {
		window = windowWithState(window, this.provider);
		const activeWorkspace = this.windows.getWorkspace();
		const item = this.model.getItem(window.id);
		const override = item && this.monitorOverrides.get(item);
		const onMonitor = override !== undefined ? override === monitor.id
			: this.onMonitor(window, monitor);
		return !window.skipTaskbar && window.minimized && (window.workspace === activeWorkspace || window.sticky) && onMonitor;
	}

	getVisibleItems(monitor: MonitorInfo): WindowModelItem[] {
		return this.model.getItems().filter(item => this.filterVisibleFunc(item.window, monitor));
	}

	private onMonitor(window: WindowInfo, monitor: MonitorInfo): boolean {
		return window.x < monitor.x + monitor.width && window.x + window.width > monitor.x
			&& window.y < monitor.y + monitor.height && window.y + window.height > monitor.y;
	}

	clearMonitorOverride(monitorId: string): void {
		for (const item of this.model.getItems()) {
			if (this.monitorOverrides.get(item) === monitorId) this.monitorOverrides.delete(item);
		}
	}

	moveIcon(id: string, monitor: MonitorInfo | string, row: number, col: number, sourceMonitorId?: string): void {
		const item = this.model.getItem(id);
		if (!item) return;
		const monitorId = typeof monitor === 'string' ? monitor : monitor.id;
		if (sourceMonitorId !== monitorId) {
			if (typeof monitor !== 'string' && this.onMonitor(item.window, monitor)) {
				this.monitorOverrides.delete(item);
			} else {
				this.monitorOverrides.set(item, monitorId);
			}
		}
		this.model.setPosition(id, row, col);
	}

	async activate(id: string): Promise<void> {
		if (!this.model.getWindow(id)) return;
		await this.windows.unminimize(id);
		await this.windows.activate(id);
	}
}
