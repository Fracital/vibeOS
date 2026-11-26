// xfdesktop src/xfdesktop-window-icon-model.c, 37729c47.
// Copyright(c) 2022-2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
import type { WindowInfo, WindowList, WindowEvent } from '../../vgtk/platform/index.ts';

export interface WindowModelItem {
	window: WindowInfo;
	row: number;
	col: number;
}

// GtkTreeModel column numbers from xfdesktop-icon-view-model.h.
export enum WindowIconColumn {
	Image, ImageOpacity, Label, Row, Col, SortPriority, TooltipImage, TooltipText,
}

function modelItemNew(window: WindowInfo): WindowModelItem {
	return { window, row: -1, col: -1 };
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
		this.unsubscribe = undefined;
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
		if (this.items.has(window.id)) return;
		this.items.set(window.id, modelItemNew(window));
		this.changedCallback();
	}

	changed(window: WindowInfo): void {
		const item = this.items.get(window.id);
		if (!item) return;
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

	getItem(id: string): WindowModelItem | undefined {
		return this.items.get(id);
	}

	getWindow(id: string): WindowInfo | undefined {
		return this.items.get(id)?.window;
	}

	getWindowIter(window: WindowInfo): string | undefined {
		return this.items.has(window.id) ? window.id : undefined;
	}

	getValue(id: string, column: WindowIconColumn): string | number | undefined {
		const item = this.items.get(id);
		if (!item) return undefined;
		switch (column) {
			case WindowIconColumn.Image:
			case WindowIconColumn.TooltipImage:
				return item.window.icon;
			case WindowIconColumn.ImageOpacity:
				return 0.65;
			case WindowIconColumn.Label:
			case WindowIconColumn.TooltipText:
				return item.window.title;
			case WindowIconColumn.Row:
				return item.row;
			case WindowIconColumn.Col:
				return item.col;
			default:
				return undefined;
		}
	}

	getItems(): WindowModelItem[] {
		return [...this.items.values()];
	}
}
