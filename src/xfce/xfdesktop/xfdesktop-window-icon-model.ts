// xfdesktop src/xfdesktop-window-icon-model.c, 37729c47.
// Copyright(c) 2022-2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { WindowInfo, WindowList, WindowEvent } from '../../vgtk/platform/index.ts';

export interface WindowModelItem {
	window: WindowInfo;
	row: number;
	col: number;
}

export class XfdesktopWindowIconModel {
	private readonly items = new Map<string, WindowModelItem>();
	private unsubscribe?: () => void;

	constructor(private readonly screen: WindowList, private readonly changedCallback: () => void) {}

	constructed(): void {
		for (const window of this.screen.list()) this.windowOpened(window);
		this.unsubscribe = this.screen.subscribe(event => this.windowEvent(event));
	}

	finalize(): void {
		this.unsubscribe?.();
		this.items.clear();
	}

	private windowEvent(event: WindowEvent): void {
		switch (event.type) {
			case 'added':
				this.windowOpened(event.window);
				break;
			case 'changed':
				this.changed(event.window);
				break;
			case 'removed':
				this.windowClosed(event.id);
				break;
			case 'workspace-changed':
			case 'workspaces-changed':
				this.changedCallback();
				break;
		}
	}

	private windowClosed(id: string): void {
		if (this.items.delete(id)) this.changedCallback();
	}

	private windowOpened(window: WindowInfo): void {
		if (!this.items.has(window.id)) this.items.set(window.id, { window, row: -1, col: -1 });
		this.changedCallback();
	}

	changed(window: WindowInfo): void {
		const item = this.items.get(window.id);
		if (!item) {
			this.windowOpened(window);
			return;
		}
		item.window = window;
		this.changedCallback();
	}

	setPosition(id: string, row: number, col: number): void {
		const item = this.items.get(id);
		if (item && row >= -1 && col >= -1) {
			item.row = row;
			item.col = col;
		}
	}

	getWindow(id: string): WindowInfo | undefined {
		return this.items.get(id)?.window;
	}

	getItems(): WindowModelItem[] {
		return [...this.items.values()];
	}
}
