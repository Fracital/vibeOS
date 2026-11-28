// xfdesktop src/xfdesktop-icon-view.h and xfdesktop-icon-view-holder.h, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Worker-side contract for the view-side XfdesktopIconView widget. Managers
// in the worker call these methods where upstream calls the widget. Getters
// answer from state the view mirrors back after each change, so upstream's
// synchronous call sites stay synchronous. GtkTreeIter is the model key.
import type { GObject } from '../../vgtk/object.ts';

export const enum XfdesktopIconViewGravity {
	Horizontal = 1 << 0,
	Right = 1 << 1,
	Bottom = 1 << 2,
}

export type GtkSelectionMode = 'none' | 'single' | 'browse' | 'multiple';
export type GtkSortType = 'ascending' | 'descending';
export type GdkDragAction = 'default' | 'copy' | 'move' | 'link' | 'private' | 'ask';
export type Rgba = readonly [number, number, number, number];

export interface GtkTargetEntry {
	target: string;
	flags: number;
	info: number;
}

/** XfdesktopIconViewModelColumn, in upstream order. */
export const enum XfdesktopIconViewModelColumn {
	Image,
	ImageOpacity,
	Label,
	Row,
	Col,
	SortPriority,
	TooltipImage,
	TooltipText,
	NColumns,
}

/** One row as the view needs it: the GtkTreeModel columns, serialized. */
export interface XfdesktopIconViewRow {
	key: string;
	/** Image column: icon URL from the shared icon service, or null. */
	image: string | null;
	imageOpacity: number;
	label: string;
	row: number;
	col: number;
	sortPriority: number;
	tooltipImage: string | null;
	tooltipText: string | null;
	sensitive: boolean;
	/**
	 * The image column holds a GFileIcon (usually a thumbnail), which
	 * xfdesktop_icon_view_get_surface_for_item may draw wider than icon-size.
	 * Absent means a themed icon.
	 */
	imageIsFile?: boolean;
}

export interface XfdesktopIconViewGridGeometry {
	firstRow: number;
	firstCol: number;
	lastRow: number;
	lastCol: number;
}

/**
 * Signals, with the arguments the worker-side handle re-emits:
 * - `icon-selection-changed` ()
 * - `icon-activated` ()
 * - `icon-moved` (sourceIconView: XfdesktopIconViewHandle, sourceKey: string, destRow: number, destCol: number)
 * - `query-icon-tooltip` (key: string, x: number, y: number, keyboardTooltip: boolean) => tooltip or null
 * - `start-grid-resize` (newRows: number, newCols: number)
 * - `end-grid-resize` ()
 * - GtkWidget drag signals the managers connect, with GTK's argument order
 *   after the emitting handle (see XfdesktopIconViewDragContext):
 *   `drag-data-get` (context, selectionData: GtkSelectionData, info, time),
 *   `drag-motion` (context, x, y, time) => boolean,
 *   `drag-leave` (context, time),
 *   `drag-drop` (context, x, y, time) => boolean,
 *   `drag-data-received` (context, x, y, selectionData: GtkSelectionData, info, time).
 *   As in GTK, drag-motion and drag-drop handlers run before the icon
 *   view's own class handler, which runs only when every handler returned
 *   false; drag-data-received and drag-leave handlers run before it too.
 */
export interface XfdesktopIconViewHandle extends GObject {
	/** Unique per icon view (a monitor can get a new one when the icon style changes). */
	readonly id: string;
	readonly monitorId: string;

	// xfdesktop_icon_view_set_model / get_model
	setModel(model: XfdesktopIconViewModelSource | null): void;
	getModel(): XfdesktopIconViewModelSource | null;

	setPixbufColumn(column: number): void;
	setIconOpacityColumn(column: number): void;
	setTextColumn(column: number): void;
	setSearchColumn(column: number): void;
	setSortPriorityColumn(column: number): void;
	setTooltipIconColumn(column: number): void;
	setTooltipTextColumn(column: number): void;
	setRowColumn(column: number): void;
	setColColumn(column: number): void;

	setSelectionMode(mode: GtkSelectionMode): void;
	getSelectionMode(): GtkSelectionMode;

	enableDragSource(startButtonMask: number, targets: readonly GtkTargetEntry[], actions: number): void;
	enableDragDest(targets: readonly GtkTargetEntry[], actions: number): void;
	unsetDragSource(): void;
	unsetDragDest(): void;
	/**
	 * gtk_drag_dest_unset on the icon view widget: no drops at all, not even
	 * internal icon moves (unsetDragDest keeps those).
	 */
	gtkDragDestUnset(): void;
	/** xfdesktop_icon_view_get_drag_dest_targets, in GtkTargetList order. */
	getDragDestTargets(): readonly GtkTargetEntry[];
	drawHighlight(row: number, col: number): void;
	unsetHighlight(): void;

	widgetCoordsToItem(wx: number, wy: number): string | null;
	widgetCoordsToSlotCoords(wx: number, wy: number): { row: number; col: number } | null;
	slotCoordsToWidgetCoords(row: number, col: number): { x: number; y: number } | null;
	getCursor(): { key: string; row: number; col: number } | null;
	getSelectedItems(): string[];
	selectItem(key: string): void;
	toggleCursor(): void;
	selectAll(): void;
	unselectItem(key: string): void;
	unselectAll(): void;
	setItemSensitive(key: string, sensitive: boolean): void;

	setIconSize(iconSize: number): void;
	getIconSize(): number;
	setShowIconsOnPrimary(primary: boolean): void;
	setFontSize(fontSizePoints: number): void;
	getFontSize(): number;
	setUseFontSize(useFontSize: boolean): void;
	setCenterText(centerText: boolean): void;
	setIconLabelFgColor(color: Rgba): void;
	setUseIconLabelFgColor(use: boolean): void;
	setIconLabelBgColor(color: Rgba): void;
	setUseIconLabelBgColor(use: boolean): void;
	getSingleClick(): boolean;
	setSingleClick(singleClick: boolean): void;
	setSingleClickUnderlineHover(underline: boolean): void;
	setGravity(gravity: XfdesktopIconViewGravity): void;
	setShowTooltips(showTooltips: boolean): void;
	getTooltipIconSize(): number;

	sortIcons(sortType: GtkSortType): void;
	getNextFreeGridPosition(row: number, col: number): { row: number; col: number } | null;
	gridGeometryForMetrics(totalWorkarea: Rect, monitorWorkarea: Rect): XfdesktopIconViewGridGeometry | null;

	/** gtk_widget_destroy on the holder's icon view. */
	destroy(): void;
}

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/**
 * The GtkTreeModel an icon view displays. A worker-side model (for example a
 * GtkTreeModelFilter over XfdesktopFileIconModel) implements this; the handle
 * forwards its row signals to the view.
 * Signals: `row-inserted` (key), `row-changed` (key), `row-deleted` (key),
 * `rows-reordered` ().
 */
export interface XfdesktopIconViewModelSource extends GObject {
	/** Keys in model order (gtk_tree_model_iter_next from the first row). */
	keys(): string[];
	/** Serialized row for the key, or null once the row is gone. */
	row(key: string): XfdesktopIconViewRow | null;
}

/** xfdesktop-icon-view-holder.h, worker side. */
export interface XfdesktopIconViewHolderHandle {
	getDesktop(): import('./xfce-desktop-handle.ts').XfceDesktopHandle;
	getIconView(): XfdesktopIconViewHandle;
	/**
	 * The widget menus attach to. On Broadway (the init_for_x11 path)
	 * xfdesktop_icon_view_holder_get_menu_parent returns NULL.
	 */
	getMenuParent(): XfdesktopIconViewHandle | null;
	destroy(): void;
}

// xfdesktop-icon-view.c XFDESKTOP_ICON_NAME and TARGET_XFDESKTOP_ICON
export const XFDESKTOP_ICON_NAME = 'XFDESKTOP_ICON';
export const TARGET_XFDESKTOP_ICON = 9999;

// GtkTargetFlags
export const enum GtkTargetFlags {
	SameApp = 1 << 0,
	SameWidget = 1 << 1,
	OtherApp = 1 << 2,
	OtherWidget = 1 << 3,
}

// GdkDragAction as the bit mask GDK uses; GdkDragAction above names one bit.
export const enum GdkDragActionMask {
	Default = 1 << 0,
	Copy = 1 << 1,
	Move = 1 << 2,
	Link = 1 << 3,
	Private = 1 << 4,
	Ask = 1 << 5,
}

// xfdesktop-icon-view.c icon_view_targets
export const iconViewTargets: readonly GtkTargetEntry[] = [
	{ target: XFDESKTOP_ICON_NAME, flags: GtkTargetFlags.SameApp, info: TARGET_XFDESKTOP_ICON },
];

// xfdesktop-icon-view.c xfdesktop_icon_view_get_icon_drag_info
export function xfdesktopIconViewGetIconDragInfo(): number {
	return TARGET_XFDESKTOP_ICON;
}

// xfdesktop-icon-view.c xfdesktop_icon_view_get_icon_drag_target
export function xfdesktopIconViewGetIconDragTarget(): string {
	return XFDESKTOP_ICON_NAME;
}

/**
 * The structured-clone form of a GdkDragContext the view sends with each
 * drag signal. Internal drags (from any xfdesktop icon view in this
 * document) carry the source view; external ones (files from the shell or
 * another app) have sourceIconViewId null.
 */
export interface XfdesktopDragContextData {
	/** One id per drag operation, stable from drag-motion to drag-leave. */
	dragId: number;
	/** gdk_drag_context_list_targets, in the source's order. */
	targets: string[];
	/** gdk_drag_context_get_actions, GdkDragActionMask bits. */
	actions: number;
	/** gdk_drag_context_get_suggested_action. */
	suggestedAction: number;
	/** gdk_drag_context_get_selected_action. */
	selectedAction: number;
	/** gtk_drag_get_source_widget: the source icon view's handle id, or null. */
	sourceIconViewId: string | null;
}

/**
 * gtk_selection_data_* on the data a drag-data-get handler fills or a
 * drag-data-received handler reads. data holds the bytes as a string
 * (text/uri-list is CRLF-separated URIs); for the XFDESKTOP_ICON target the
 * received form has iconList set instead.
 */
export interface GtkSelectionData {
	target: string;
	type: string | null;
	format: number;
	data: string | null;
	/** XfdesktopDraggedIconList for TARGET_XFDESKTOP_ICON. */
	iconList?: XfdesktopDraggedIconList;
	/** gtk_selection_data_get_length; -1 before anything was set. */
	getLength(): number;
	/** gtk_selection_data_set */
	set(type: string, format: number, data: string): void;
	/** gtk_selection_data_set_text: stores the text with the requested target as its type. */
	setText(text: string, length: number): void;
	/** gtk_selection_data_set_uris */
	setUris(uris: readonly string[]): boolean;
	/** gtk_selection_data_get_uris */
	getUris(): string[];
}

/** xfdesktop-icon-view.h XfdesktopDraggedIconList, worker side. */
export interface XfdesktopDraggedIconList {
	sourceIconView: XfdesktopIconViewHandle;
	/** The dragged icons as source-model keys (their GtkTreeIter), in drag order. */
	draggedIcons: string[];
}

/**
 * The worker-side GdkDragContext the handle passes to drag-* handlers.
 * status, finish and getData are recorded and sent back to the view,
 * which applies them to the browser drag in the same order.
 */
export interface XfdesktopIconViewDragContext {
	readonly data: Readonly<XfdesktopDragContextData>;
	listTargets(): readonly string[];
	getActions(): number;
	getSuggestedAction(): number;
	getSelectedAction(): number;
	/** gtk_drag_get_source_widget */
	getSourceWidget(): XfdesktopIconViewHandle | null;
	/** gdk_drag_status */
	status(action: number, time: number): void;
	/** gtk_drag_finish */
	finish(success: boolean, del: boolean, time: number): void;
	/** gtk_drag_get_data: the view answers with drag-data-received. */
	getData(target: string, time: number): void;
}

// gtk_drag_dest_find_target: the first destination target the source offers
// whose GtkTargetFlags allow this source, or null (GDK_NONE).
export function gtkDragDestFindTarget(widgetId: string, context: Readonly<XfdesktopDragContextData>,
	targetList: readonly GtkTargetEntry[] | null): string | null {
	if (targetList === null) return null;
	const sourceWidget = context.sourceIconViewId;
	for (const pair of targetList) {
		for (const source of context.targets) {
			if (source !== pair.target) continue;
			if ((!(pair.flags & GtkTargetFlags.SameApp) || sourceWidget !== null)
				&& (!(pair.flags & GtkTargetFlags.SameWidget) || sourceWidget === widgetId)
				&& (!(pair.flags & GtkTargetFlags.OtherApp) || sourceWidget === null)
				&& (!(pair.flags & GtkTargetFlags.OtherWidget) || sourceWidget !== widgetId)) return pair.target;
			break;
		}
	}
	return null;
}

// gtk_target_list_new followed by gtk_target_list_add_table: the table is
// prepended in its own order, so its entries come first.
export function gtkTargetListWithTable(targets: readonly GtkTargetEntry[] | null, table: readonly GtkTargetEntry[]): GtkTargetEntry[] {
	return [...table.map(entry => ({ ...entry })), ...(targets ?? []).map(entry => ({ ...entry }))];
}

/** A GtkSelectionData for drag-data-get handlers to fill. */
export function gtkSelectionDataNew(target: string): GtkSelectionData {
	const selection: GtkSelectionData = {
		target, type: null, format: 0, data: null,
		getLength() { return selection.data === null ? -1 : new TextEncoder().encode(selection.data).length; },
		set(type, format, data) { selection.type = type; selection.format = format; selection.data = data; },
		setText(text) { selection.set(selection.target, 8, text); },
		setUris(uris) {
			if (target !== 'text/uri-list') return false;
			selection.set('text/uri-list', 8, uris.map(uri => uri + '\r\n').join(''));
			return true;
		},
		getUris() {
			if (selection.data === null) return [];
			return selection.data.split(/\r?\n/).filter(line => line !== '' && !line.startsWith('#'));
		},
	};
	return selection;
}
