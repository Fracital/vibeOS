// xfdesktop src/xfdesktop-icon-view.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Selection and cursor live on the view thread for immediate input feedback.
import type { DesktopIcon } from './messages.ts';
import { rectangleIntersects, type Rectangle } from './icon-label-geometry.ts';

export class IconSelection {
	readonly selected = new Set<string>();
	cursor?: string;
	private firstClicked?: string;
	private mode: 'single' | 'multiple' = 'multiple';
	private band?: {startX: number; startY: number; rect: Rectangle};

	setSelectionMode(mode: 'single' | 'multiple'): void {
		this.mode = mode;
		if (mode === 'single') this.endRubberBand();
		if (mode === 'single' && this.selected.size > 1) {
			const last = [...this.selected].at(-1)!;
			this.selected.clear();
			this.selected.add(last);
		}
	}

	getSelectionMode(): 'single' | 'multiple' {
		return this.mode;
	}

	selectItem(id: string): boolean {
		if (this.selected.has(id) || !this.findPlacedItem(id)) return false;
		if (this.mode === 'single') this.unselectAll();
		this.selected.add(id);
		return true;
	}

	unselectItem(id: string): boolean {
		return this.selected.delete(id);
	}
	private icons: DesktopIcon[] = [];
	private keyboardNavigation: string[] | null = null;
	private keyboardTimer?: ReturnType<typeof setTimeout>;

	setItems(icons: DesktopIcon[]): void {
		this.icons = icons;
		const ids = new Set(icons.filter(icon => icon.row >= 0 && icon.col >= 0).map(icon => icon.id));
		for (const id of this.selected) if (!ids.has(id)) this.selected.delete(id);
		if (this.cursor && !ids.has(this.cursor)) this.cursor = undefined;
		if (this.firstClicked && !ids.has(this.firstClicked)) this.firstClicked = undefined;
	}

	unselectAll(): void {
		this.selected.clear();
	}

	clear(): void {
		this.cancelKeyboardNavigation();
		this.endRubberBand();
		this.unselectAll();
		this.cursor = undefined;
		this.firstClicked = undefined;
	}

	selectAll(): void {
		if (this.mode === 'multiple') for (const icon of this.icons) this.selectItem(icon.id);
	}

	private findPlacedItem(id: string): DesktopIcon | undefined {
		return this.icons.find(icon => icon.id === id && icon.row >= 0 && icon.col >= 0);
	}

	getCursor(): {id: string; row: number; col: number} | undefined {
		const item = this.cursor === undefined ? undefined : this.findPlacedItem(this.cursor);
		return item ? {id:item.id, row:item.row, col:item.col} : undefined;
	}

	// Gtk's selected_items list prepends newly selected rows.
	getSelectedItems(): string[] {
		return [...this.selected].reverse();
	}

	private ordered(rowMajor = true): DesktopIcon[] {
		return this.icons.filter(icon => icon.row >= 0 && icon.col >= 0).sort((a, b) => rowMajor ? a.row - b.row || a.col - b.col : a.col - b.col || a.row - b.row);
	}

	selectBetween(start: string, end: string): void {
		const items = this.ordered();
		const a = items.findIndex(icon => icon.id === start);
		const b = items.findIndex(icon => icon.id === end);
		if (a < 0 || b < 0) return;
		if (this.mode === 'single') this.selectItem(end);
		else for (const icon of items.slice(Math.min(a, b), Math.max(a, b) + 1)) this.selectItem(icon.id);
	}

	click(id: string, control: boolean, shift: boolean, right = false): void {
		if (!this.findPlacedItem(id)) return;
		const already = this.selected.has(id);
		if (already && right) {
			this.cursor = id;
			return;
		}
		if (this.mode === 'single' || !control) {
			this.unselectAll();
			if (!shift) this.firstClicked = undefined;
		}
		this.cursor = id;
		this.firstClicked ??= id;
		if (shift && this.mode === 'multiple') this.selectBetween(this.firstClicked, id);
		else if (control && already) this.selected.delete(id);
		else this.selectItem(id);
	}

	// Empty-background button press always clears cursor and shift anchor,
	// even if Control preserves the existing selected rows.
	pressBackground(control: boolean): void {
		this.cancelKeyboardNavigation();
		if (this.mode === 'single' || !control) this.unselectAll();
		this.cursor = undefined;
		this.firstClicked = undefined;
	}

	// button_press keeps an existing selection, including shift-click on an
	// already selected item. Control-click deselection happens on release.
	press(id: string, control: boolean, shift: boolean, right: boolean): void {
		this.cancelKeyboardNavigation();
		if (this.selected.has(id)) this.cursor = id;
		else this.click(id, control, shift, right);
	}

	release(id: string, controlClick: boolean, sameItem: boolean): void {
		if (controlClick && sameItem) this.selected.delete(id);
	}

	// xfdesktop_icon_view_move_cursor_direction, then
	// xfdesktop_icon_view_move_cursor_begin_end. Shift and control both add
	// visited items for arrows; only Home/End select a row-major range.
	moveCursor(direction: 'left' | 'right' | 'up' | 'down' | 'first' | 'last', control: boolean, shift: boolean, count = 1): void {
		this.cancelKeyboardNavigation();
		if (count <= 0) return;
		const rowMajor = this.ordered();
		if (!rowMajor.length) return;
		const old = this.cursor;
		if (direction === 'first' || direction === 'last') {
			const target = direction === 'first' ? rowMajor[0] : rowMajor[rowMajor.length - 1];
			this.cursor = target.id;
			if (!old || (!control && !shift)) {
				this.unselectAll();
				this.selectItem(target.id);
			} else if (shift) this.selectBetween(old, target.id);
			else this.selectItem(target.id);
			return;
		}
		const step = direction === 'left' || direction === 'up' ? -1 : 1;
		if (!old) {
			const target = step < 0 ? rowMajor[rowMajor.length - 1] : rowMajor[0];
			if (!control) this.unselectAll();
			this.cursor = target.id;
			this.selectItem(target.id);
			return;
		}
		const ordered = this.ordered(direction === 'left' || direction === 'right');
		const index = ordered.findIndex(icon => icon.id === old);
		if (index < 0) return;
		if (!control && !shift) this.unselectAll();
		let remaining = count;
		for (let i = index + step; i >= 0 && i < ordered.length && remaining > 0; i += step) {
			const item = ordered[i];
			this.cursor = item.id;
			if (shift || control || remaining === 1) this.selectItem(item.id);
			remaining--;
		}
		if (this.selected.size === 0) {
			const target = step < 0 ? rowMajor[0] : rowMajor[rowMajor.length - 1];
			this.cursor = target.id;
			this.selectItem(target.id);
		}
	}

	// xfdesktop_icon_view_cancel_keyboard_navigation and
	// xfdesktop_icon_view_keyboard_navigate.
	cancelKeyboardNavigation(): void {
		clearTimeout(this.keyboardTimer);
		this.keyboardTimer = undefined;
		this.keyboardNavigation = null;
	}

	keyboardNavigate(character: string): boolean {
		const chars = [...character];
		if (chars.length !== 1 || /[\uD800-\uDFFF]/u.test(chars[0])) return false;
		if (!this.keyboardNavigation) {
			this.keyboardNavigation = [];
			this.unselectAll();
		}
		clearTimeout(this.keyboardTimer);
		this.keyboardTimer = setTimeout(() => this.cancelKeyboardNavigation(), 1500);
		this.keyboardNavigation.push([...character.toLowerCase()][0]);
		for (const icon of this.icons) {
			if (icon.row < 0 || icon.col < 0 || typeof icon.label !== 'string') continue;
			const chars = [...icon.label];
			// g_utf8_validate rejects lone surrogate code points.
			if (chars.some(char => /[\uD800-\uDFFF]/u.test(char))) continue;
			if (this.keyboardNavigation.every((key, index) => key === [...(chars[index] ?? '').toLowerCase()][0])) {
				this.unselectAll();
				this.cursor = icon.id;
				this.selectItem(icon.id);
				return true;
			}
		}
		return false;
	}

	toggleCursor(): void {
		if (!this.cursor) return;
		if (!this.unselectItem(this.cursor)) this.selectItem(this.cursor);
	}

	// xfdesktop_icon_view_motion_notify: the initial rectangle is one pixel;
	// growing selects intersections, shrinking removes former intersections.
	// Control preserves selection at press, not XOR on every motion.
	beginRubberBand(x: number, y: number, control: boolean): boolean {
		this.pressBackground(control);
		if (this.mode !== 'multiple') return false;
		const startX = Math.trunc(x), startY = Math.trunc(y);
		this.band = {startX, startY, rect:{x:startX,y:startY,width:1,height:1}};
		return true;
	}

	updateRubberBand(x: number, y: number, regions: ReadonlyMap<string, readonly Rectangle[]>): Rectangle | null {
		const band = this.band;
		if (!band) return null;
		const old = band.rect;
		const rect = {
			x:Math.trunc(Math.min(band.startX,x)), y:Math.trunc(Math.min(band.startY,y)),
			width:Math.trunc(Math.abs(x-band.startX)+1), height:Math.trunc(Math.abs(y-band.startY)+1),
		};
		const intersects = (id: string, area: Rectangle) =>
			(regions.get(id) ?? []).some(part => rectangleIntersects(part, area));
		if (old.width > rect.width || old.height > rect.height) {
			for (const id of this.selected) {
				if (intersects(id,old) && !intersects(id,rect)) this.unselectItem(id);
			}
		}
		if (old.width < rect.width || old.height < rect.height) {
			for (const icon of this.icons) {
				if (!this.selected.has(icon.id) && intersects(icon.id,rect)) this.selectItem(icon.id);
			}
		}
		band.rect = rect;
		return rect;
	}

	endRubberBand(): void {
		this.band = undefined;
	}

	// Legacy view adapter, until the owner passes actual motion rectangles.
	rubberBand(ids: string[], original: ReadonlySet<string>, control: boolean): void {
		if (this.mode === 'single') return;
		this.selected.clear();
		if (control) for (const id of original) this.selected.add(id);
		for (const id of ids) {
			if (!(control && original.has(id))) this.selected.add(id);
			else this.selected.delete(id);
		}
	}
}
