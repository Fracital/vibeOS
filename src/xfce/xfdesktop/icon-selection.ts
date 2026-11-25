// xfdesktop src/xfdesktop-icon-view.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Selection and cursor live on the view thread for immediate input feedback.
import type { DesktopIcon } from './messages.ts';

export class IconSelection {
	readonly selected = new Set<string>();
	cursor?: string;
	private firstClicked?: string;
	private icons: DesktopIcon[] = [];

	setItems(icons: DesktopIcon[]): void {
		this.icons = icons;
		const ids = new Set(icons.map(icon => icon.id));
		for (const id of this.selected) if (!ids.has(id)) this.selected.delete(id);
		if (this.cursor && !ids.has(this.cursor)) this.cursor = undefined;
		if (this.firstClicked && !ids.has(this.firstClicked)) this.firstClicked = undefined;
	}

	clear(): void {
		this.selected.clear();
		this.cursor = undefined;
		this.firstClicked = undefined;
	}

	selectAll(): void {
		for (const icon of this.icons) this.selected.add(icon.id);
	}

	private ordered(rowMajor = true): DesktopIcon[] {
		return [...this.icons].sort((a, b) => rowMajor ? a.row - b.row || a.col - b.col : a.col - b.col || a.row - b.row);
	}

	selectBetween(start: string, end: string): void {
		const items = this.ordered();
		const a = items.findIndex(icon => icon.id === start);
		const b = items.findIndex(icon => icon.id === end);
		if (a < 0 || b < 0) return;
		for (const icon of items.slice(Math.min(a, b), Math.max(a, b) + 1)) this.selected.add(icon.id);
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
		else this.selected.add(id);
	}

	// Preserve an existing multi-selection on press until the drag/click
	// distinction is known on release, as in button_press/button_release.
	press(id: string, control: boolean, shift: boolean, right: boolean): void {
		if (this.selected.has(id) && !shift) this.cursor = id;
		else this.click(id, control, shift, right);
	}

	moveCursor(direction: 'left' | 'right' | 'up' | 'down' | 'first' | 'last', control: boolean, shift: boolean): void {
		const step = direction === 'left' || direction === 'up' || direction === 'last' ? -1 : 1;
		const ordered = this.ordered(direction === 'left' || direction === 'right' || direction === 'first' || direction === 'last');
		if (!ordered.length) return;
		let target: DesktopIcon | undefined;
		if (direction === 'first' || direction === 'last') target = direction === 'first' ? ordered[0] : ordered.at(-1);
		else if (!this.cursor) {
			const rowMajor = this.ordered();
			target = step < 0 ? rowMajor.at(-1) : rowMajor[0];
		} else {
			const index = ordered.findIndex(icon => icon.id === this.cursor);
			target = ordered[Math.max(0, Math.min(ordered.length - 1, index + step))];
		}
		if (!target) return;
		if (!control && !shift) this.selected.clear();
		if (shift && this.cursor) this.selectBetween(this.cursor, target.id);
		this.cursor = target.id;
		this.selected.add(target.id);
	}

	toggleCursor(): void {
		if (!this.cursor) return;
		if (!this.selected.delete(this.cursor)) this.selected.add(this.cursor);
	}

	rubberBand(ids: string[], original: ReadonlySet<string>, control: boolean): void {
		this.selected.clear();
		if (control) for (const id of original) this.selected.add(id);
		for (const id of ids) {
			if (!(control && original.has(id))) this.selected.add(id);
			else this.selected.delete(id);
		}
	}
}
