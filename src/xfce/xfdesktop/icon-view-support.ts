// xfdesktop src/xfdesktop-icon-view.c support types, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// The view-side GtkTreeModel stand-in the widget displays, the cairo region
// subset ViewItem uses, and a GtkCellRendererPixbuf subset. DOM-free.
import { GObject } from '../../vgtk/object.ts';
import { XfdesktopIconViewModelColumn, type XfdesktopIconViewRow } from './xfdesktop-icon-view-handle.ts';
import type { Rectangle } from './icon-label-geometry.ts';

export type ModelColumnType = 'icon' | 'double' | 'string' | 'int';

// GType names g_warning prints in validate_column_type.
export const columnTypeNames: Record<ModelColumnType, string> = {
	icon: 'GIcon', double: 'gdouble', string: 'gchararray', int: 'gint',
};

/**
 * The rows the worker-side model mirrored to the view, in model order.
 * Keys stand in for GtkTreeRowReference: a key stays valid while its row
 * exists, wherever it moves, as a row reference into a GtkTreeModelFilter
 * does (filters do not set GTK_TREE_MODEL_ITERS_PERSIST).
 * Signals: row-inserted (index, key), row-changed (index, key), row-deleted (index).
 */
export class XfdesktopIconViewListModel extends GObject {
	private rows: XfdesktopIconViewRow[] = [];

	constructor(rows: readonly XfdesktopIconViewRow[] = []) {
		super();
		this.rows = rows.map(row => ({ ...row }));
	}

	// gtk_tree_model_get_flags: no GTK_TREE_MODEL_ITERS_PERSIST.
	itersPersist(): boolean { return false; }

	get length(): number { return this.rows.length; }

	keys(): string[] { return this.rows.map(row => row.key); }

	/** gtk_tree_model_get_iter on a one-level path. */
	iterAt(index: number): string | null {
		return this.rows[index]?.key ?? null;
	}

	/** gtk_tree_model_get_path: the row index, or -1 once the row is gone. */
	getPath(key: string): number {
		return this.rows.findIndex(row => row.key === key);
	}

	row(key: string): XfdesktopIconViewRow | null {
		return this.rows.find(row => row.key === key) ?? null;
	}

	// gtk_tree_model_get_column_type
	getColumnType(column: number): ModelColumnType {
		switch (column) {
			case XfdesktopIconViewModelColumn.Image:
			case XfdesktopIconViewModelColumn.TooltipImage: return 'icon';
			case XfdesktopIconViewModelColumn.ImageOpacity: return 'double';
			case XfdesktopIconViewModelColumn.Label:
			case XfdesktopIconViewModelColumn.TooltipText: return 'string';
			default: return 'int';
		}
	}

	// gtk_tree_model_get for one column.
	get(key: string, column: number): unknown {
		const row = this.row(key);
		if (!row) return null;
		switch (column) {
			case XfdesktopIconViewModelColumn.Image: return row.image;
			case XfdesktopIconViewModelColumn.ImageOpacity: return row.imageOpacity;
			case XfdesktopIconViewModelColumn.Label: return row.label;
			case XfdesktopIconViewModelColumn.Row: return row.row;
			case XfdesktopIconViewModelColumn.Col: return row.col;
			case XfdesktopIconViewModelColumn.SortPriority: return row.sortPriority;
			case XfdesktopIconViewModelColumn.TooltipImage: return row.tooltipImage;
			case XfdesktopIconViewModelColumn.TooltipText: return row.tooltipText;
			default: return null;
		}
	}

	insert(index: number, row: XfdesktopIconViewRow): void {
		const at = Math.max(0, Math.min(index, this.rows.length));
		this.rows.splice(at, 0, { ...row });
		this.emit('row-inserted', at, row.key);
	}

	change(index: number, row: XfdesktopIconViewRow): void {
		if (index < 0 || index >= this.rows.length) return;
		this.rows[index] = { ...row };
		this.emit('row-changed', index, row.key);
	}

	delete(index: number): void {
		if (index < 0 || index >= this.rows.length) return;
		this.rows.splice(index, 1);
		this.emit('row-deleted', index);
	}
}

/** cairo_region_t as the union of the rectangles added to it. */
export class CairoRegion {
	readonly rects: Rectangle[] = [];

	static create(): CairoRegion { return new CairoRegion(); }

	static createRectangle(rect: Rectangle): CairoRegion {
		const region = new CairoRegion();
		region.unionRectangle(rect);
		return region;
	}

	isEmpty(): boolean { return this.rects.length === 0; }

	unionRectangle(rect: Rectangle): void {
		if (rect.width > 0 && rect.height > 0) this.rects.push({ ...rect });
	}

	union(other: CairoRegion): void {
		for (const rect of other.rects) this.unionRectangle(rect);
	}

	containsPoint(x: number, y: number): boolean {
		const px = Math.trunc(x), py = Math.trunc(y);
		return this.rects.some(rect => px >= rect.x && py >= rect.y && px < rect.x + rect.width && py < rect.y + rect.height);
	}

	/** cairo_region_contains_rectangle(...) != CAIRO_REGION_OVERLAP_OUT */
	overlaps(rect: Rectangle): boolean {
		return this.rects.some(part => gdkRectangleIntersect(part, rect) !== null);
	}

	getExtents(): Rectangle {
		if (!this.rects.length) return { x: 0, y: 0, width: 0, height: 0 };
		const x = Math.min(...this.rects.map(rect => rect.x));
		const y = Math.min(...this.rects.map(rect => rect.y));
		const right = Math.max(...this.rects.map(rect => rect.x + rect.width));
		const bottom = Math.max(...this.rects.map(rect => rect.y + rect.height));
		return { x, y, width: right - x, height: bottom - y };
	}
}

// gdk_rectangle_intersect
export function gdkRectangleIntersect(a: Rectangle, b: Rectangle): Rectangle | null {
	const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
	const right = Math.min(a.x + a.width, b.x + b.width), bottom = Math.min(a.y + a.height, b.y + b.height);
	if (right <= x || bottom <= y) return null;
	return { x, y, width: right - x, height: bottom - y };
}

/**
 * A loaded icon as cairo_surface_t: the image URL drawn at width x height
 * logical pixels (pixel size over the device scale), with the lucent
 * opacity and the state effects update_icon_surface_for_state composited.
 */
export interface IconSurface {
	url: string;
	width: number;
	height: number;
	deviceScale: number;
	/** xfce_gdk_pixbuf_lucent percentage over 100, or 1. */
	opacity: number;
	effects: { insensitive: boolean; selected: boolean; prelit: boolean };
	/** Intermediate stage-1 thumbnail dimensions (physical px) for two-stage scaling. */
	stage1?: { width: number; height: number };
	/** Whether the icon is a GTK symbolic icon requiring foreground tint compositing. */
	symbolic?: boolean;
}

/** GtkCellRendererPixbuf with a surface, the subset the icon view uses. */
export class GtkCellRendererPixbuf extends GObject {
	surface: IconSurface | null = null;
	readonly xalign = 0.5;
	readonly yalign = 0.5;
	readonly xpad = 0;
	readonly ypad = 0;

	constructor() {
		super({ surface: null, visible: true });
	}

	protected override propertyChanged(name: string, value: unknown): void {
		if (name === 'surface') this.surface = value as IconSurface | null;
	}

	getVisible(): boolean { return this.getProperty<boolean>('visible') !== false; }

	// gtk_cell_renderer_pixbuf_get_size
	getSize(cellArea: Rectangle | null, rtl: boolean): { x: number; y: number; width: number; height: number } {
		const pixbufWidth = this.surface ? Math.ceil(this.surface.width) : 0;
		const pixbufHeight = this.surface ? Math.ceil(this.surface.height) : 0;
		const calcWidth = this.xpad * 2 + pixbufWidth;
		const calcHeight = this.ypad * 2 + pixbufHeight;
		let x = 0, y = 0;
		if (cellArea && pixbufWidth > 0 && pixbufHeight > 0) {
			x = Math.max(Math.trunc((rtl ? 1 - this.xalign : this.xalign) * (cellArea.width - calcWidth)), 0);
			y = Math.max(Math.trunc(this.yalign * (cellArea.height - calcHeight)), 0);
		}
		return { x, y, width: calcWidth, height: calcHeight };
	}

	// gtk_cell_renderer_get_preferred_size: width and height do not interact.
	getPreferredSize(): { width: number; height: number } {
		const { width, height } = this.getSize(null, false);
		return { width, height };
	}

	// gtk_cell_renderer_pixbuf_render: where the surface lands, clipped to the cell.
	render(cellArea: Rectangle, rtl: boolean): { surface: IconSurface; rect: Rectangle; clip: Rectangle } | null {
		const pix = this.getSize(cellArea, rtl);
		const rect = { x: pix.x + cellArea.x + this.xpad, y: pix.y + cellArea.y + this.ypad, width: pix.width - this.xpad * 2, height: pix.height - this.ypad * 2 };
		const clip = gdkRectangleIntersect(cellArea, rect);
		if (!clip || !this.surface) return null;
		return { surface: this.surface, rect, clip };
	}
}
