// GTK gtk/gtkiconview.c 3.24: _gtk_icon_view_get_item_at_coords, find_item,
// find_item_page_up_down, gtk_icon_view_select_all_between, the move-cursor
// bindings of gtk_icon_view_class_init and the item choice of the
// gtk_icon_view_move_cursor_* handlers, over IconLayout allocations.
import type { IconAllocation } from './iconLayout';

export type IconMovementStep = 'logical-positions' | 'visual-positions' | 'display-lines' | 'pages' | 'buffer-ends';
export type IconDirection = 'up' | 'down' | 'left' | 'right';
export interface IconHit { index: number; cell?: number }
export interface IconCursorTarget { item?: number; bell: boolean; keynavFailed?: IconDirection }

// Items are tested in model order and the first one whose spacing-extended
// area contains the point wins, even when only_in_cell then rejects it.
export function iconItemAtCoords(items: readonly IconAllocation[], x: number, y: number, rowSpacing: number, columnSpacing: number, onlyInCell: boolean): IconHit | undefined {
	const cs = Math.trunc(columnSpacing / 2), rs = Math.trunc(rowSpacing / 2);
	for (const [index, a] of items.entries()) {
		if (x < a.x - cs || x > a.x + a.width + cs || y < a.y - rs || y > a.y + a.height + rs) continue;
		let cell: number | undefined;
		if (x >= a.x && x <= a.x + a.width && y >= a.y && y <= a.y + a.height) {
			// gtk_cell_area_get_cell_at_position: half-open renderer
			// allocations, the first renderer in packing order wins.
			const found = a.cells.findIndex(c => x >= a.x + c.x && x < a.x + c.x + c.width && y >= a.y + c.y && y < a.y + c.y + c.height);
			if (found >= 0) cell = found;
		}
		if (onlyInCell && cell === undefined) return undefined;
		return { index, cell };
	}
	return undefined;
}

export function iconFindItem(items: readonly IconAllocation[], current: number, rowOffset: number, colOffset: number): number | undefined {
	const row = items[current].row + rowOffset, col = items[current].col + colOffset;
	const index = items.findIndex(item => item.row === row && item.col === col);
	return index < 0 ? undefined : index;
}

export function iconFindItemPageUpDown(items: readonly IconAllocation[], current: number, count: number, pageSize: number): number {
	const col = items[current].col, y = items[current].y + count * pageSize;
	let item = current;
	for (;;) {
		let next = item + (count > 0 ? 1 : -1);
		while (next >= 0 && next < items.length && items[next].col !== col) next += count > 0 ? 1 : -1;
		if (next < 0 || next >= items.length || (count > 0 ? items[next].y > y : items[next].y < y)) return item;
		item = next;
	}
}

export function iconItemsBetween(items: readonly IconAllocation[], anchor: number, cursor: number): number[] {
	const a = items[anchor], c = items[cursor];
	const row1 = Math.min(a.row, c.row), row2 = Math.max(a.row, c.row);
	const col1 = Math.min(a.col, c.col), col2 = Math.max(a.col, c.col);
	return items.flatMap((item, index) => row1 <= item.row && item.row <= row2 && col1 <= item.col && item.col <= col2 ? [index] : []);
}

// The renderers vgtk packs (pixbuf, text) are never activatable, so
// gtk_cell_area_box_focus drops focus on the cursor item and takes the first
// cell of the next item: every step moves exactly one item.
export function iconCursorTarget(items: readonly IconAllocation[], cursor: number | undefined, step: IconMovementStep, count: number, pageSize: number): IconCursorTarget {
	const last = items.length ? items.length - 1 : undefined;
	const edge = count > 0 ? (items.length ? 0 : undefined) : last;
	switch (step) {
		case 'logical-positions':
		case 'visual-positions':
		case 'display-lines': {
			const lines = step === 'display-lines';
			const direction: IconDirection = lines ? (count < 0 ? 'up' : 'down') : (count < 0 ? 'left' : 'right');
			const sign = count > 0 ? 1 : -1;
			const item = cursor === undefined ? edge : iconFindItem(items, cursor, lines ? sign : 0, lines ? 0 : sign);
			return item === undefined ? { bell: false, keynavFailed: direction } : { item, bell: false };
		}
		case 'pages': {
			const item = cursor === undefined ? edge : iconFindItemPageUpDown(items, cursor, count, pageSize);
			return { item, bell: item === cursor };
		}
		case 'buffer-ends': {
			const item = count < 0 ? (items.length ? 0 : undefined) : last;
			return { item, bell: item === cursor };
		}
	}
}

// gtk_icon_view_add_move_binding registers each key with no modifier, Shift,
// Ctrl and Ctrl+Shift; the Ctrl+p and Ctrl+n entries only with Ctrl.
export function iconMoveBinding(key: string, ctrl: boolean, shift: boolean, alt: boolean, meta: boolean): { step: IconMovementStep; count: number } | undefined {
	if (alt || meta) return undefined;
	if (ctrl && !shift && (key === 'p' || key === 'n')) return { step: 'display-lines', count: key === 'p' ? -1 : 1 };
	switch (key) {
		case 'ArrowUp': return { step: 'display-lines', count: -1 };
		case 'ArrowDown': return { step: 'display-lines', count: 1 };
		case 'Home': return { step: 'buffer-ends', count: -1 };
		case 'End': return { step: 'buffer-ends', count: 1 };
		case 'PageUp': return { step: 'pages', count: -1 };
		case 'PageDown': return { step: 'pages', count: 1 };
		case 'ArrowRight': return { step: 'visual-positions', count: 1 };
		case 'ArrowLeft': return { step: 'visual-positions', count: -1 };
	}
	return undefined;
}
