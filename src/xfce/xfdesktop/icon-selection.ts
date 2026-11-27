// xfdesktop src/xfdesktop-icon-view.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Selection and cursor live on the view thread for immediate input feedback.
import type { DesktopIcon } from './messages.ts';

export class IconSelection {
	readonly selected = new Set<string>();
	cursor?: string;
	private firstClicked?: string;
	private mode: 'single' | 'multiple' = 'multiple';

	setSelectionMode(mode: 'single' | 'multiple'): void {
		this.mode = mode;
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
		if (this.selected.has(id) || !this.icons.some(icon => icon.id === id && icon.row >= 0 && icon.col >= 0)) return false;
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
		const ids = new Set(icons.map(icon => icon.id));
		for (const id of this.selected) if (!ids.has(id)) this.selected.delete(id);
		if (this.cursor && !ids.has(this.cursor)) this.cursor = undefined;
		if (this.firstClicked && !ids.has(this.firstClicked)) this.firstClicked = undefined;
	}

	unselectAll(): void {
		this.selected.clear();
	}

	clear(): void {
		this.cancelKeyboardNavigation();
		this.unselectAll();
		this.cursor = undefined;
		this.firstClicked = undefined;
	}

	selectAll(): void {
		if (this.mode === 'multiple') for (const icon of this.icons) this.selectItem(icon.id);
	}

	private ordered(rowMajor = true): DesktopIcon[] {
		return [...this.icons].sort((a, b) => rowMajor ? a.row - b.row || a.col - b.col : a.col - b.col || a.row - b.row);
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
		if (!this.icons.some(icon => icon.id === id)) return;
		const already = this.selected.has(id);
		if (already && right) {
			this.cursor = id;
			return;
		}
		if (!control) this.selected.clear();
		if (!shift && !control) this.firstClicked = id;
		this.cursor = id;
		this.firstClicked ??= id;
		if (shift) this.selectBetween(this.firstClicked, id);
		else if (control && already) this.selected.delete(id);
		else this.selectItem(id);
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
		if (!this.keyboardNavigation) {
			this.keyboardNavigation = [];
			this.unselectAll();
		}
		clearTimeout(this.keyboardTimer);
		this.keyboardTimer = setTimeout(() => this.cancelKeyboardNavigation(), 1500);
		this.keyboardNavigation.push([...character.toLowerCase()][0]);
		for (const icon of this.icons) {
			const chars = [...icon.label];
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
