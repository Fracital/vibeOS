// xfdesktop src/xfdesktop-icon-view.c, 37729c473382ac6bd406b5e0742d7558060e7d43.
// Copyright (c) 2006-2009,2022-2024 Brian Tarricone, <brian@tarricone.org>
// SPDX-License-Identifier: GPL-2.0-or-later
// Partial port: grid allocation, placement, gravity and slot coordinates.
// Deferred: GTK rendering, model signals, selection, keyboard, drag and drop.
export enum Gravity {
	Horizontal = 1 << 0,
	Right = 1 << 1,
	Bottom = 1 << 2,
}
export interface GridParams {
	nrows: number;
	ncols: number;
	xspacing: number;
	yspacing: number;
	xmargin: number;
	ymargin: number;
	slotSize: number;
}
export interface Slot {
	row: number;
	col: number;
}
export interface ViewItem extends Slot {
	id: string;
	placed: boolean;
}
interface SlotRectangle { x: number; y: number; width: number; height: number }
export interface GridResizeHooks {
	invalidateAll?(): void;
	startGridResize?(rows: number, cols: number): void;
	endGridResize?(): void;
	resizeEvent?(): void;
}
type ReadModelPosition = (item: ViewItem) => Slot | null;

// g_utf8_collate in the guest C.UTF-8 locale compares compatibility-normalized
// Unicode code points, not the browser's language-sensitive localeCompare.
export function compareIconLabels(a: string, b: string): number {
	const left = Array.from(a.normalize('NFKC'), char => char.codePointAt(0)!);
	const right = Array.from(b.normalize('NFKC'), char => char.codePointAt(0)!);
	for (let i = 0; i < Math.min(left.length, right.length); i++) {
		if (left[i] !== right[i]) return left[i] - right[i];
	}
	return left.length - right.length;
}

const MIN_MARGIN = 8;

export function buildGridParams(width: number, height: number, slotSize: number): GridParams | null {
	if (!Number.isFinite(slotSize) || slotSize <= 0) return null;
	const nrows = Math.max(Math.trunc((height - MIN_MARGIN * 2) / slotSize), 0);
	const ncols = Math.max(Math.trunc((width - MIN_MARGIN * 2) / slotSize), 0);
	if (nrows <= 0 || ncols <= 0) return null;
	const xrest = Math.trunc(width - ncols * slotSize);
	const xspacing = ncols > 1 ? Math.trunc((xrest - MIN_MARGIN * 2) / (ncols - 1)) : 1;
	const xmargin = Math.trunc((xrest - (ncols - 1) * xspacing) / 2);
	const yrest = Math.trunc(height - nrows * slotSize);
	const yspacing = nrows > 1 ? Math.trunc((yrest - MIN_MARGIN * 2) / (nrows - 1)) : 1;
	const ymargin = Math.trunc((yrest - (nrows - 1) * yspacing) / 2);
	return { nrows, ncols, xspacing, yspacing, xmargin, ymargin, slotSize };
}

export class XfdesktopIconView {
	private gridLayout: Array<ViewItem | undefined>;
	private params: GridParams;

	constructor(grid: GridParams, public gravity = 0) {
		this.params = grid;
		this.gridLayout = new Array(grid.nrows * grid.ncols);
	}

	get grid(): GridParams { return this.params; }

	private valid(row: number, col: number): boolean {
		return Number.isInteger(row) && Number.isInteger(col)
			&& row >= 0 && row < this.grid.nrows && col >= 0 && col < this.grid.ncols;
	}

	placeItemInGridAt(item: ViewItem, row: number, col: number): boolean {
		if (!this.valid(row, col) || item.placed || this.itemInGridSlot(row, col)) return false;
		this.gridLayout[col * this.grid.nrows + row] = item;
		item.row = row;
		item.col = col;
		item.placed = true;
		return true;
	}

	// Model row and col are the initial requested position. The second
	// placement pass can fall back to the first free slot in gravity order.
	placeItem(item: ViewItem, honorModelPosition: boolean, readModelPosition?: ReadModelPosition): boolean {
		if (honorModelPosition) {
			const position = readModelPosition ? readModelPosition(item) : item;
			if (position && this.valid(position.row, position.col)) this.placeItemInGridAt(item, position.row, position.col);
		}
		if (!item.placed) {
			const slot = this.getNextFreeGridPosition(-1, -1);
			if (slot) this.placeItemInGridAt(item, slot.row, slot.col);
		}
		return item.placed;
	}

	unplaceItem(item: ViewItem): void {
		if (!item.placed) return;
		item.placed = false;
		if (this.itemInGridSlot(item.row, item.col) === item) {
			this.gridLayout[item.col * this.grid.nrows + item.row] = undefined;
		}
	}

	tempUnplaceItems(items: readonly ViewItem[]): void {
		for (const item of items) {
			if (item.placed) this.unplaceItem(item);
		}
	}

	placeItems(items: readonly ViewItem[], readModelPosition?: ReadModelPosition): void {
		// First try the positions already set, then place remaining items.
		for (const item of items) {
			if (!item.placed && !this.placeItemInGridAt(item, item.row, item.col)) {
				item.row = -1;
				item.col = -1;
			}
		}
		for (const item of items) {
			if (!item.placed) this.placeItem(item, true, readModelPosition);
		}
	}

	// Priority buckets always sort ascending, even for descending labels.
	// GLib inserts a new equal label ahead of the existing equal entries.
	sortIcons(items: readonly ViewItem[], readModel: (item: ViewItem) => { label: string | null; priority: number } | null, descending = false): void {
		const buckets = new Map<number, Array<{ item: ViewItem; label: string; index: number }>>();
		for (const [index, item] of items.entries()) {
			this.unplaceItem(item);
			item.row = -1;
			item.col = -1;
			const row = readModel(item);
			if (!row) continue;
			const bucket = buckets.get(row.priority) ?? [];
			bucket.push({ item, label: row.label ?? '', index });
			buckets.set(row.priority, bucket);
		}
		this.clearGridLayout();
		for (const priority of [...buckets.keys()].sort((a, b) => a - b)) {
			const bucket = buckets.get(priority)!;
			bucket.sort((a, b) => (descending ? compareIconLabels(b.label, a.label) : compareIconLabels(a.label, b.label)) || b.index - a.index);
			for (const { item } of bucket) this.placeItem(item, false);
		}
	}

	// xfdesktop_icon_view_size_grid: the grid allocation only changes after
	// a valid allocation, and a spacing-only change never unplaces items.
	sizeGrid(width: number, height: number, slotSize: number, items: readonly ViewItem[],
		hooks: GridResizeHooks = {}, readModelPosition?: ReadModelPosition): boolean {
		const next = buildGridParams(width, height, slotSize);
		if (!next) return false;
		const old = this.params;
		const changed = old.nrows !== next.nrows || old.ncols !== next.ncols;
		if (changed || old.xmargin !== next.xmargin || old.ymargin !== next.ymargin
			|| old.xspacing !== next.xspacing || old.yspacing !== next.yspacing) hooks.invalidateAll?.();
		if (changed) {
			hooks.startGridResize?.(next.nrows, next.ncols);
			this.tempUnplaceItems(items);
			this.gridLayout = new Array(next.nrows * next.ncols);
		}
		this.params = next;
		if (changed) {
			hooks.endGridResize?.();
			this.placeItems(items, readModelPosition);
		}
		hooks.resizeEvent?.();
		return true;
	}

	nextPos(row: number, col: number): Slot | null {
		if ((row === -1) !== (col === -1)) return null;
		const { nrows, ncols } = this.grid;
		const bottom = (this.gravity & Gravity.Bottom) !== 0;
		const right = (this.gravity & Gravity.Right) !== 0;
		if (row === -1 && col === -1) {
			row = bottom ? nrows - 1 : 0;
			col = right ? ncols - 1 : 0;
		} else if ((this.gravity & Gravity.Horizontal) !== 0) {
			col += right ? -1 : 1;
			if (col < 0 || col >= ncols) {
				col = col < 0 ? ncols - 1 : 0;
				row += bottom ? -1 : 1;
				if (row < 0 || row >= nrows) return null;
			}
		} else {
			row += bottom ? -1 : 1;
			if (row < 0 || row >= nrows) {
				row = row < 0 ? nrows - 1 : 0;
				col += right ? -1 : 1;
				if (col < 0 || col >= ncols) return null;
			}
		}
		return { row, col };
	}

	getNextFreeGridPosition(row: number, col: number): Slot | null {
		if (!(row === -1 && col === -1) && !this.valid(row, col)) return null;
		let next = this.nextPos(row, col);
		while (next) {
			if (!this.itemInGridSlot(next.row, next.col)) return next;
			next = this.nextPos(next.row, next.col);
		}
		return null;
	}

	itemInGridSlot(row: number, col: number): ViewItem | undefined {
		if (!this.valid(row, col)) return undefined;
		return this.gridLayout[col * this.grid.nrows + row];
	}

	clearGridLayout(): void {
		for (const item of this.gridLayout) {
			if (item) item.placed = false;
		}
		this.gridLayout.fill(undefined);
	}

	widgetCoordsToItem(wx: number, wy: number): ViewItem | undefined {
		const slot = this.widgetCoordsToSlotCoords(wx, wy);
		return slot ? this.itemInGridSlot(slot.row, slot.col) : undefined;
	}

	widgetCoordsToSlotCoords(wx: number, wy: number): Slot | null {
		const row = Math.trunc((wy - this.grid.ymargin) / (this.grid.slotSize + this.grid.yspacing));
		const col = Math.trunc((wx - this.grid.xmargin) / (this.grid.slotSize + this.grid.xspacing));
		return this.valid(row, col) ? { row: row || 0, col: col || 0 } : null;
	}

	// xfdesktop_icon_view_shift_to_slot_area, including truncation only
	// after the entire expression with the fractional SLOT_SIZE is evaluated.
	shiftToSlotArea(item: Slot, rect: SlotRectangle): SlotRectangle | null {
		const {row, col} = item;
		if (!this.valid(row, col)) return null;
		return {
			x: Math.trunc(this.grid.xmargin + col * this.grid.slotSize + col * this.grid.xspacing + rect.x),
			y: Math.trunc(this.grid.ymargin + row * this.grid.slotSize + row * this.grid.yspacing + rect.y),
			width: rect.width,
			height: rect.height,
		};
	}

	slotCoordsToWidgetCoords(row: number, col: number): { x: number; y: number } | null {
		const rect = this.shiftToSlotArea({row, col}, {x:0, y:0, width:0, height:0});
		return rect ? {x:rect.x, y:rect.y} : null;
	}
}

export interface DraggedIcon extends Slot { id: string }

// xfdesktop_icon_view_drag_data_received: compute destinations against a
// temporary grid, without mutating either view or emitting move signals.
export function planIconDrop(grid: GridParams, gravity: number, occupants: readonly DraggedIcon[],
	dragged: readonly DraggedIcon[], target: Slot, sameView: boolean, cursor?: Slot): DraggedIcon[] | null {
	const view = new XfdesktopIconView(grid, gravity);
	if (!view.slotCoordsToWidgetCoords(target.row, target.col) || dragged.length === 0) return null;
	if (occupants.some(item => item.row === target.row && item.col === target.col)) return null;
	const moved = new Set(dragged.map(item => item.id));
	for (const item of occupants) {
		if (sameView && moved.has(item.id)) continue;
		view.placeItemInGridAt({ ...item, placed: false }, item.row, item.col);
	}
	const anchor = cursor ?? dragged[0];
	const rowOffset = target.row - anchor.row;
	// Preserve the upstream cursorless branch, which uses the drop row
	// rather than the drop column for its column offset.
	const colOffset = (cursor ? target.col : target.row) - anchor.col;
	const candidates = dragged.map(item => ({
		item: { id: item.id, row: -1, col: -1, placed: false },
		row: item.row + rowOffset, col: item.col + colOffset,
	}));
	for (const {item, row, col} of candidates) view.placeItemInGridAt(item, row, col);
	for (const {item, row, col} of candidates) {
		if (item.placed) continue;
		const slot = view.getNextFreeGridPosition(row, col);
		if (slot) view.placeItemInGridAt(item, slot.row, slot.col);
	}
	return candidates.map(({item: {id, row, col}}) => ({id, row, col}));
}

// find_slot_for_coords and grid_geometry_for_metrics, used only for
// migrating the pre-4.19 screen-wide position files.
interface Workarea { x: number; y: number; width: number; height: number }

function findSlotForCoords(grid: GridParams, x: number, y: number): Slot {
	return {
		row: Math.trunc((y - grid.ymargin) / (grid.slotSize + grid.yspacing)) || 0,
		col: Math.trunc((x - grid.xmargin) / (grid.slotSize + grid.xspacing)) || 0,
	};
}

export function gridGeometryForMetrics(total: Workarea, monitor: Workarea, slotSize: number): { first: Slot; last: Slot } | null {
	const grid = buildGridParams(total.width, total.height, slotSize);
	if (!grid) return null;
	const xleftoff = monitor.x === total.x ? grid.xmargin : 0;
	const ytopoff = monitor.y === total.y ? grid.ymargin : 0;
	const first = findSlotForCoords(grid, monitor.x + xleftoff, monitor.y + ytopoff);
	const xrightoff = monitor.x + monitor.width === total.x + total.width ? grid.xmargin : 0;
	const ybottomoff = monitor.y + monitor.height === total.y + total.height ? grid.ymargin : 0;
	const last = findSlotForCoords(grid,
		Math.trunc(monitor.x + monitor.width - xrightoff - slotSize + 1),
		Math.trunc(monitor.y + monitor.height - ybottomoff - slotSize + 1));
	if (first.row < 0 || first.row >= grid.nrows || first.col < 0 || first.col >= grid.ncols
		|| last.row < 0 || last.row >= grid.nrows || last.col < 0 || last.col >= grid.ncols
		|| first.row > last.row || first.col > last.col) return null;
	return { first, last };
}
