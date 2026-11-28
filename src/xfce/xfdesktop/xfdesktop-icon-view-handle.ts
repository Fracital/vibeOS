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
 * - GtkWidget drag signals the managers connect: `drag-data-get`,
 *   `drag-motion`, `drag-data-received`, `drag-drop`, `drag-leave`, with
 *   the view's drag context serialized by the implementation.
 */
export interface XfdesktopIconViewHandle extends GObject {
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
	/** The widget menus attach to; on Broadway the icon view itself. */
	getMenuParent(): XfdesktopIconViewHandle;
	destroy(): void;
}
