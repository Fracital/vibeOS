// xfce4-panel e801d6e2, plugins/tasklist/tasklist-widget.c:
// xfce_tasklist_get_preferred_length, xfce_tasklist_size_sort_window,
// xfce_tasklist_size_layout and xfce_tasklist_size_allocate as pure
// functions over the children's visibility, type and requisition, so the
// view allocates exactly as the C does and the maths is unit tested.
// GPL-2.0-or-later.
import { ChildType } from './tasklist-widget.ts';

export const ARROW_BUTTON_SIZE = 20;
// common/panel-private.h
export const OFFSCREEN = -9999;

export interface TasklistLayoutParams {
	size: number;
	nrows: number;
	// XfcePanelPluginMode: 0 horizontal, 1 vertical, 2 deskbar
	mode: number;
	showLabels: boolean;
	maxButtonSize: number;
	minButtonLength: number;
	maxButtonLength: number;
	rtl?: boolean;
}

export interface TasklistLayoutChild {
	type: number;
	visible: boolean;
	lastFocused: number;
	// gtk_widget_get_preferred_size natural requisition
	width: number;
	height: number;
}

export interface Allocation { x: number; y: number; width: number; height: number }

const trunc = Math.trunc;
const horizontal = (p: TasklistLayoutParams) => p.mode === 0;
const deskbar = (p: TasklistLayoutParams) => p.mode === 2;

// xfce_tasklist_get_preferred_length; nWindows is the tasklist->n_windows
// that size_layout reads later
export function preferredLength(p: TasklistLayoutParams, children: readonly TasklistLayoutChild[]): { minimum: number; natural: number; nWindows: number } {
	let childSize = trunc(p.size / p.nrows);
	let childLength = 0;
	let nWindows = 0;
	let length = 0;
	for (const child of children) {
		if (!child.visible) continue;
		childLength = Math.max(childLength, horizontal(p) ? child.width : child.height);
		if (child.type === ChildType.GroupMenu) continue;
		nWindows++;
	}
	if (nWindows !== 0) {
		let rows = Math.max(p.nrows, 1);
		if (p.showLabels) {
			rows = Math.max(rows, trunc(p.size / p.maxButtonSize));
			childSize = Math.min(childSize, p.maxButtonSize);
			childLength = Math.min(Math.max(childLength, p.minButtonLength), p.maxButtonLength);
		}
		let cols = trunc(nWindows / rows);
		if (cols * rows < nWindows) cols++;
		if (p.showLabels) length = deskbar(p) ? childSize * nWindows : cols * childLength;
		else length = trunc(p.size / rows) * cols;
	}
	return { natural: length, minimum: nWindows === 0 ? 0 : ARROW_BUTTON_SIZE, nWindows };
}

// xfce_tasklist_size_sort_window
export function sizeSortWindow(a: TasklistLayoutChild, b: TasklistLayoutChild): number {
	return Math.min(1, Math.max(-1, a.lastFocused - b.lastFocused));
}

// xfce_tasklist_size_layout; alloc is the transposed area. Returns the
// children it puts in the overflow menu
export function sizeLayout(p: TasklistLayoutParams, nWindows: number, children: readonly TasklistLayoutChild[], alloc: { width: number; height: number }): { rows: number; cols: number; arrowPosition: number; overflow: Set<number> } {
	let rows: number;
	if (deskbar(p) && p.showLabels) rows = 1;
	else if (p.showLabels) rows = Math.max(p.nrows, trunc(p.size / p.maxButtonSize));
	else rows = p.nrows;
	if (rows < 1) rows = 1;
	let cols = trunc(nWindows / rows);
	if (cols * rows < nWindows) cols++;
	let minButtonLength: number;
	if (deskbar(p) && p.showLabels) minButtonLength = Math.min(trunc(alloc.height / p.nrows), p.maxButtonSize);
	else if (!p.showLabels) minButtonLength = trunc(alloc.height / p.nrows);
	else minButtonLength = Math.min(p.minButtonLength, trunc(p.maxButtonLength / 4));
	let arrowPosition = -1;
	const overflow = new Set<number>();
	if (minButtonLength * cols <= alloc.width) return { rows, cols, arrowPosition, overflow };
	// the windows most suitable for the overflow menu first: g_slist_insert_sorted
	// puts a new item before the first one that does not compare greater
	const scored: number[] = [];
	children.forEach((child, i) => {
		if (child.type !== ChildType.Window || !child.visible) return;
		let at = 0;
		while (at < scored.length && sizeSortWindow(child, children[scored[at]]) > 0) at++;
		scored.splice(at, 0, i);
	});
	const maxButtonLength = deskbar(p) || !p.showLabels ? minButtonLength : p.maxButtonLength;
	let nButtons = nWindows;
	const nButtonsTarget = minButtonLength > 0 ? trunc((alloc.width - ARROW_BUTTON_SIZE) / minButtonLength) * rows : 0;
	if (nButtons > nButtonsTarget) {
		for (const i of scored) {
			if (nButtons <= nButtonsTarget) break;
			overflow.add(i);
			nButtons--;
		}
		// at the end of the area, or just after the buttons when they
		// cannot expand that far
		arrowPosition = Math.min(alloc.width - ARROW_BUTTON_SIZE, trunc(nButtonsTarget * maxButtonLength / rows));
	}
	cols = trunc(nButtons / rows);
	if (cols * rows < nButtons) cols++;
	return { rows, cols, arrowPosition, overflow };
}

const transpose = (a: Allocation): Allocation => ({ x: a.y, y: a.x, width: a.height, height: a.width });

// xfce_tasklist_size_allocate
export function sizeAllocate(p: TasklistLayoutParams, nWindows: number, children: readonly TasklistLayoutChild[], allocation: Allocation): { arrow: Allocation; children: (Allocation | null)[]; overflow: Set<number> } | null {
	let area: Allocation = { ...allocation };
	if (!horizontal(p)) area = transpose(area);
	// panel size has not been sent yet
	if (p.size === 0) return null;
	const { rows, cols: layoutCols, arrowPosition, overflow } = sizeLayout(p, nWindows, children, area);
	let cols = layoutCols;
	let arrow: Allocation = { x: OFFSCREEN, y: OFFSCREEN, width: ARROW_BUTTON_SIZE, height: area.height };
	if (arrowPosition !== -1) {
		arrow = { x: area.x + (!p.rtl ? arrowPosition : area.width - arrowPosition), y: area.y, width: ARROW_BUTTON_SIZE, height: area.height };
		area.width = arrowPosition;
		if (!horizontal(p)) arrow = transpose(arrow);
	}
	let areaX = area.x;
	let areaWidth = area.width;
	const h = trunc(area.height / rows);
	let w = 0, x = 0, y = 0, i = 0;
	const result: (Allocation | null)[] = children.map((child, index) => {
		if (!child.visible) return null;
		const type = overflow.has(index) ? ChildType.OverflowMenu : child.type;
		if (type === ChildType.Window || type === ChildType.Group) {
			if (i % rows === 0) {
				x = areaX;
				y = area.y;
				if (deskbar(p) && p.showLabels) {
					// fixed width is OK because area.width == w * cols
					w = Math.min(trunc(area.height / p.nrows), p.maxButtonSize);
				} else if (p.showLabels) {
					if (cols < 1) cols = 1;
					w = trunc(areaWidth / cols--);
					if (w > p.maxButtonLength) w = p.maxButtonLength;
				} else {
					w = h;
				}
				areaWidth -= w;
				areaX += w;
			}
			let alloc: Allocation = { x, y, width: Math.max(w, 1), height: h };
			y += h;
			if (p.rtl) alloc.x = area.x + area.width - (alloc.x - area.x) - alloc.width;
			if (!horizontal(p)) alloc = transpose(alloc);
			i++;
			return alloc;
		}
		// move the button offscreen
		return { x: OFFSCREEN, y: OFFSCREEN, width: child.width, height: child.height };
	});
	return { arrow, children: result, overflow };
}
