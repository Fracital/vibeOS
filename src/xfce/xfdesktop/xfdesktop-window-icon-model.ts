// xfdesktop src/xfdesktop-window-icon-model.c, 37729c47.
// Copyright(c) 2022-2024 Brian Tarricone.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker side. XfwScreen and XfwWindow are the adapters in xfw-screen.ts.
// A GtkTreeIter is the row key, the XfwWindow's id.
import { GObject } from '../../vgtk/object.ts';
import type { WindowInfo, WindowList } from '../../vgtk/platform/index.ts';
import { XfdesktopIconViewModelColumn, type XfdesktopIconViewModelSource, type XfdesktopIconViewRow } from './xfdesktop-icon-view-handle.ts';
import { XfwScreen, XfwWindow, XfwWindowState } from './xfw-screen.ts';

/**
 * The XfdesktopIconViewModel API this model uses (xfdesktop-icon-view-model.c,
 * translated by the fileicons owner). Until that module lands, the local
 * base below implements it; at integration this class extends the real
 * XfdesktopIconViewModel instead and the local base is deleted.
 */
export interface XfdesktopIconViewModelApi<Key, Item> extends XfdesktopIconViewModelSource {
	append(key: Key, modelItem: Item): string;
	remove(key: Key): void;
	changed(key: Key): void;
	clear(): void;
	getModelItem(iter: string): Item | null;
	getIterForKey(key: Key): string | null;
}

// Minimal stand-in for XfdesktopIconViewModel: an ordered list of model
// items, a key to row map and the GtkTreeModel row signals
// (`row-inserted` (iter), `row-changed` (iter), `row-deleted` (iter)).
abstract class XfdesktopIconViewModelBase<Key, Item> extends GObject implements XfdesktopIconViewModelApi<Key, Item> {
	private readonly items = new Map<string, Item>();
	private readonly modelItems = new Map<Key, string>();

	protected abstract iterForKey(key: Key): string;
	protected abstract modelItemFree(item: Item): void;
	abstract getValue(iter: string, column: XfdesktopIconViewModelColumn): unknown;

	append(key: Key, modelItem: Item): string {
		const iter = this.iterForKey(key);
		this.items.set(iter, modelItem);
		this.modelItems.set(key, iter);
		this.emit('row-inserted', iter);
		return iter;
	}

	remove(key: Key): void {
		const iter = this.modelItems.get(key);
		if (iter === undefined) return;
		const item = this.items.get(iter)!;
		this.modelItems.delete(key);
		this.modelItemFree(item);
		this.items.delete(iter);
		this.emit('row-deleted', iter);
	}

	changed(key: Key): void {
		const iter = this.modelItems.get(key);
		if (iter !== undefined) this.emit('row-changed', iter);
	}

	/** gtk_tree_model_row_changed for a row the caller holds an iter of. */
	rowChanged(iter: string): void {
		if (this.items.has(iter)) this.emit('row-changed', iter);
	}

	clear(): void {
		for (const key of [...this.modelItems.keys()]) this.remove(key);
	}

	getModelItem(iter: string): Item | null {
		return this.items.get(iter) ?? null;
	}

	getIterForKey(key: Key): string | null {
		return this.modelItems.get(key) ?? null;
	}

	keys(): string[] {
		return [...this.items.keys()];
	}

	row(iter: string): XfdesktopIconViewRow | null {
		if (!this.items.has(iter)) return null;
		const value = <T>(column: XfdesktopIconViewModelColumn, fallback: T): T => (this.getValue(iter, column) as T | undefined) ?? fallback;
		return {
			key: iter,
			image: value<string | null>(XfdesktopIconViewModelColumn.Image, null),
			imageOpacity: value(XfdesktopIconViewModelColumn.ImageOpacity, 1),
			label: value(XfdesktopIconViewModelColumn.Label, ''),
			row: value(XfdesktopIconViewModelColumn.Row, -1),
			col: value(XfdesktopIconViewModelColumn.Col, -1),
			sortPriority: 0,
			tooltipImage: value<string | null>(XfdesktopIconViewModelColumn.TooltipImage, null),
			tooltipText: value<string | null>(XfdesktopIconViewModelColumn.TooltipText, null),
			sensitive: true,
		};
	}

	override dispose(): void {
		// xfdesktop_icon_view_model_finalize frees every model item.
		for (const item of this.items.values()) this.modelItemFree(item);
		this.items.clear();
		this.modelItems.clear();
		super.dispose();
	}
}

interface ModelItem {
	window: XfwWindow;
	row: number;
	col: number;
	/** Handler ids on the window, for g_signal_handlers_disconnect_by_data. */
	handlers: number[];
}

/** Compatibility snapshot of a row for xfdesktop.worker.ts. */
export interface WindowModelItem {
	window: WindowInfo;
	row: number;
	col: number;
}

/** @deprecated Use XfdesktopIconViewModelColumn from xfdesktop-icon-view-handle.ts. */
export enum WindowIconColumn {
	Image, ImageOpacity, Label, Row, Col, SortPriority, TooltipImage, TooltipText,
}

// xfdesktop-window-icon-model.c model_item_new
function modelItemNew(window: XfwWindow): ModelItem {
	return { window, row: -1, col: -1, handlers: [] };
}

// xfdesktop-window-icon-model.c model_item_free
// The item holds no reference beyond the JS object; its signal handlers
// are released by xfdesktop_window_icon_model_item_free.
function modelItemFree(_item: ModelItem): void {}

export class XfdesktopWindowIconModel extends XfdesktopIconViewModelBase<XfwWindow, ModelItem> {
	private screen: XfwScreen;
	private screenSignal = 0;
	private readonly legacy?: { windows: WindowList; changedCallback: () => void; signals: number[]; unsubscribe?: () => void };

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_class_init
	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_init
	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_set_property
	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_tree_model_init
	// The second form is the compatibility constructor xfdesktop.worker.ts
	// uses: it owns a private XfwScreen over the WindowList and reports
	// every row change and workspace change through changedCallback.
	constructor(screen: XfwScreen);
	constructor(screen: WindowList, changedCallback: () => void);
	constructor(screen: XfwScreen | WindowList, changedCallback?: () => void) {
		super();
		if (screen instanceof XfwScreen) {
			this.screen = screen;
		} else {
			this.legacy = { windows: screen, changedCallback: changedCallback ?? (() => undefined), signals: [] };
			this.screen = undefined as unknown as XfwScreen;
		}
	}

	protected iterForKey(window: XfwWindow): string {
		return window.id;
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_constructed
	constructed(): void {
		if (this.legacy) {
			// One changedCallback per WindowList event, as before the
			// translation, however many row signals the event raises; every
			// workspace event counts, because visibility depends on it.
			const legacy = this.legacy;
			this.screen = new XfwScreen({ windows: legacy.windows, subscribe: false });
			let inEvent = false;
			let pending = false;
			const changed = () => {
				if (inEvent) pending = true;
				else legacy.changedCallback();
			};
			for (const signal of ['row-inserted', 'row-changed', 'row-deleted']) legacy.signals.push(this.connect(signal, changed));
			legacy.unsubscribe = legacy.windows.subscribe(event => {
				inEvent = true;
				pending = event.type === 'workspace-changed' || event.type === 'workspaces-changed';
				try {
					this.screen.dispatchWindowEvent(event);
				} finally {
					inEvent = false;
				}
				if (pending) legacy.changedCallback();
			});
		}
		for (const window of this.screen.getWindows()) this.windowOpened(this.screen, window);
		this.screenSignal = this.screen.connect('window-opened', (screen, window: XfwWindow) => this.windowOpened(screen as XfwScreen, window));
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_get_property
	getScreen(): XfwScreen {
		return this.screen;
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_finalize
	// The parent finalize frees every ModelItem while the screen still lives.
	finalize(): void {
		const screen = this.screen;
		if (screen && this.screenSignal) screen.disconnect(this.screenSignal);
		this.screenSignal = 0;
		this.dispose();
		if (this.legacy) {
			this.legacy.unsubscribe?.();
			this.legacy.unsubscribe = undefined;
			screen?.dispose();
		}
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_get_value
	getValue(iter: string, column: XfdesktopIconViewModelColumn | WindowIconColumn): string | number | undefined {
		const item = this.getModelItem(iter);
		if (item === null) return undefined;
		switch (column as number) {
			case XfdesktopIconViewModelColumn.Image: {
				const icon = item.window.getGicon();
				return icon ?? undefined;
			}
			case XfdesktopIconViewModelColumn.ImageOpacity:
				return 0.65;
			case XfdesktopIconViewModelColumn.Label: {
				const label = item.window.getName();
				return label ?? undefined;
			}
			case XfdesktopIconViewModelColumn.TooltipImage: {
				const icon = item.window.getGicon();
				return icon ?? undefined;
			}
			case XfdesktopIconViewModelColumn.TooltipText: {
				const tipText = item.window.getName();
				return tipText ?? undefined;
			}
			case XfdesktopIconViewModelColumn.Row:
				return item.row;
			case XfdesktopIconViewModelColumn.Col:
				return item.col;
			default:
				console.warn('Invalid XfdesktopWindowIconManager column ' + column);
				return undefined;
		}
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_item_free
	protected modelItemFree(item: ModelItem): void {
		for (const id of item.handlers.splice(0)) item.window.disconnect(id);
		modelItemFree(item);
	}

	// xfdesktop-window-icon-model.c window_monitors_changed
	private windowMonitorsChanged(window: XfwWindow): void {
		this.changed(window);
	}

	// xfdesktop-window-icon-model.c window_state_changed
	private windowStateChanged(window: XfwWindow, changedMask: number): void {
		if ((changedMask & (XfwWindowState.SkipTasklist | XfwWindowState.Minimized)) !== 0) {
			this.changed(window);
		}
	}

	// xfdesktop-window-icon-model.c window_closed
	private windowClosed(window: XfwWindow): void {
		this.remove(window);
	}

	// xfdesktop-window-icon-model.c window_opened
	private windowOpened(_screen: XfwScreen, window: XfwWindow): void {
		const handlers = [
			window.connect('name-changed', () => this.changed(window)),
			window.connect('icon-changed', () => this.changed(window)),
			window.connect('workspace-changed', () => this.changed(window)),
			window.connect('notify::monitors', () => this.windowMonitorsChanged(window)),
			window.connect('state-changed', (_window, changedMask: number) => this.windowStateChanged(window, changedMask)),
			window.connect('closed', () => this.windowClosed(window)),
		];
		const modelItem = modelItemNew(window);
		modelItem.handlers = handlers;
		this.append(window, modelItem);
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_changed
	override changed(window: XfwWindow): void {
		super.changed(window);
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_set_position
	setPosition(iter: string, row: number, col: number): void {
		if (!(row >= -1 && col >= -1)) {
			console.warn('xfdesktop_window_icon_model_set_position: assertion \'row >= -1 && col >= -1\' failed');
			return;
		}
		const modelItem = this.getModelItem(iter);
		if (modelItem !== null) {
			modelItem.row = row;
			modelItem.col = col;
		}
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_get_window
	// NULL is undefined, which the worker's existing callers test for.
	getWindow(iter: string): XfwWindow | undefined {
		const modelItem = this.getModelItem(iter);
		if (modelItem !== null) return modelItem.window;
		return undefined;
	}

	// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_get_window_iter
	// Also takes a WindowInfo, by id, for the pre-translation callers.
	getWindowIter(window: XfwWindow | { id: string }): string | undefined {
		const key = window instanceof XfwWindow ? window : this.screen.getWindow(window.id);
		return key ? this.getIterForKey(key) ?? undefined : undefined;
	}

	/** The XfwWindow of a row id, for the compatibility manager. */
	getXfwWindow(iter: string): XfwWindow | undefined {
		return this.getWindow(iter);
	}

	/** Compatibility snapshot for xfdesktop.worker.ts. */
	getItem(iter: string): WindowModelItem | undefined {
		const item = this.getModelItem(iter);
		return item ? { window: item.window.getInfo(), row: item.row, col: item.col } : undefined;
	}

	/** Compatibility snapshots in model order, for xfdesktop.worker.ts. */
	getItems(): WindowModelItem[] {
		return this.keys().map(iter => this.getItem(iter)!);
	}
}

// xfdesktop-window-icon-model.c xfdesktop_window_icon_model_new
export function xfdesktopWindowIconModelNew(screen: XfwScreen): XfdesktopWindowIconModel {
	const model = new XfdesktopWindowIconModel(screen);
	model.constructed();
	return model;
}
