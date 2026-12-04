// xfce4-panel e801d6e2, panel/panel-itembar.c.
// Copyright (C) 2008-2011 Nick Schermer <nick@xfce.org>.
// Copyright (C) 2011 Andrzej <ndrwrdck@gmail.com>.
// GPL-2.0-or-later. The GtkContainer is a model keyed by plugin unique id:
// the view measures the plugin widgets, the model packs them, and drag and
// drop uses the same child list with a null entry as the drop highlight.

import type { Rectangle } from './panel-window.ts';

export enum ChildOption {
	None, Expand, Shrink, Small
}

export interface ItembarChild {
	id: number;
	option: ChildOption;
	visible: boolean;
	minimumLength: number;
	naturalLength: number;
	row: number;
	// last allocation, read back by get_drop_index
	alloc?: Rectangle;
}

export interface ItembarAllocation {
	children: { id: number; row: number; rect: Rectangle }[];
	highlight: { x: number; y: number; small: boolean } | null;
}

export type ItembarChildProperty = 'expand' | 'shrink' | 'small';

const highlightSize = 2;

// C round(): halves go away from zero, Math.round() rounds -0.5 up
const cRound = (value: number): number => value < 0 ? -Math.round(-value) : Math.round(value);

// g_slist_insert: a negative or too large position appends
function listInsert<T>(list: T[], item: T, position: number): void {
	if (position < 0 || position > list.length) list.push(item);
	else list.splice(position, 0, item);
}

const transpose = (area: Rectangle): Rectangle => ({ x: area.y, y: area.x, width: area.height, height: area.width });
const emptyArea: Rectangle = { x: 0, y: 0, width: 0, height: 0 };

export class PanelItembar {
	private list: (ItembarChild | null)[] = [];
	// panel_itembar_init defaults; panel_application_new_window binds the window's values
	mode = 0;
	size = 30;
	iconSize = 0;
	darkMode = false;
	nrows = 1;
	highlightIndex = -1;
	highlightX = 0;
	highlightY = 0;
	highlightLength = -1;
	highlightSmall = false;
	allocation: Rectangle = { ...emptyArea };
	private readonly changedHandlers = new Set<() => void>();

	get horizontal(): boolean {
		return this.mode === 0;
	}

	// the view re-measures and replaces the child list on every relayout;
	// keep the drop highlight entry where set_drop_highlight_item put it
	get children(): (ItembarChild | null)[] {
		return this.list;
	}
	set children(value: (ItembarChild | null)[]) {
		const list = [...value];
		if (this.highlightIndex !== -1 && !list.includes(null)) listInsert(list, null, this.highlightIndex);
		this.list = list;
	}

	// the "changed" signal
	connectChanged(handler: () => void): () => void {
		this.changedHandlers.add(handler);
		return () => { this.changedHandlers.delete(handler); };
	}
	private emitChanged(): void {
		for (const handler of [...this.changedHandlers]) handler();
	}

	// panel_itembar_set_property; the properties are write-only upstream
	setProperty(name: 'mode' | 'size' | 'icon-size' | 'dark-mode' | 'nrows', value: number | boolean): void {
		switch (name) {
			case 'mode': this.mode = Number(value); break;
			case 'size': this.size = Number(value); break;
			case 'icon-size': this.iconSize = Number(value); break;
			case 'dark-mode': this.darkMode = value === true; break;
			case 'nrows': this.nrows = Number(value); break;
		}
	}

	getPreferredLength(): { minimum: number; natural: number } {
		let totalLen = 0;
		let totalLenMin = 0;
		let rowMaxSize = 0;
		let rowMaxSizeMin = 0;
		let colCount = 0;
		for (const child of this.list) {
			if (child !== null) {
				if (!child.visible) continue;
				const childLenMin = child.minimumLength;
				const childLen = child.naturalLength;
				if (child.option === ChildOption.Small && this.nrows > 1) {
					if (childLen > rowMaxSize) {
						totalLen += childLen - rowMaxSize;
						totalLenMin += childLenMin - rowMaxSizeMin;
						rowMaxSize = childLen;
						rowMaxSizeMin = childLenMin;
					}
					if (++colCount >= this.nrows) {
						colCount = 0;
						rowMaxSize = 0;
						rowMaxSizeMin = 0;
					}
				} else {
					totalLen += childLen;
					totalLenMin += childLenMin;
					colCount = 0;
					rowMaxSize = 0;
					rowMaxSizeMin = 0;
				}
			} else {
				totalLen += highlightSize;
				totalLenMin += highlightSize;
			}
		}
		return { minimum: totalLenMin, natural: totalLen };
	}

	getPreferredWidth(): { minimum: number; natural: number } {
		if (this.horizontal) return this.getPreferredLength();
		const size = this.size * this.nrows;
		return { minimum: size, natural: size };
	}

	getPreferredHeight(): { minimum: number; natural: number } {
		if (!this.horizontal) return this.getPreferredLength();
		const size = this.size * this.nrows;
		return { minimum: size, natural: size };
	}

	sizeAllocate(allocation: Rectangle): ItembarAllocation {
		this.allocation = { ...allocation };
		const itembarLen = this.horizontal ? allocation.width : allocation.height;
		let expandLenAvail = itembarLen;
		let expandLenReq = 0;
		let shrinkLenAvail = 0;
		let shrinkLenReq = 0;
		let rowMaxSize = 0;
		let colCount = 0;

		for (const child of this.list) {
			if (child !== null) {
				if (!child.visible) continue;
				const childLen = Math.max(1, child.naturalLength);
				const childLenMin = Math.max(1, child.minimumLength);
				if (child.option === ChildOption.Small && this.nrows > 1) {
					if (childLen > rowMaxSize) {
						expandLenAvail -= childLen - rowMaxSize;
						rowMaxSize = childLen;
					}
					if (++colCount >= this.nrows) {
						colCount = 0;
						rowMaxSize = 0;
					}
				} else {
					colCount = 0;
					rowMaxSize = 0;
					if (child.option === ChildOption.Expand) expandLenReq += childLen;
					else {
						expandLenAvail -= childLen;
						if (childLenMin < childLen) shrinkLenAvail += childLen - childLenMin;
					}
				}
			} else expandLenAvail -= highlightSize;
		}

		const expandChildrenFit = expandLenReq === expandLenAvail;
		if (expandLenAvail < expandLenReq) {
			const shortage = expandLenReq - expandLenAvail;
			if (shrinkLenAvail > 0) {
				shrinkLenReq = Math.min(shrinkLenAvail, shortage);
				expandLenAvail += shrinkLenReq;
			}
		}

		let x = allocation.x;
		let y = allocation.y;
		const xInit = x;
		const yInit = y;
		rowMaxSize = 0;
		colCount = 0;
		const rowsSize = this.size * this.nrows;
		const result: ItembarAllocation = { children: [], highlight: null };

		const resetColumnCounters = () => {
			if (this.horizontal) {
				x += rowMaxSize;
				y = yInit;
			} else {
				y += rowMaxSize;
				x = xInit;
			}
			colCount = 0;
			rowMaxSize = 0;
		};

		for (let i = 0; i < this.list.length; i++) {
			const child = this.list[i];
			if (child === null) {
				const next = this.list[i + 1];
				this.highlightSmall = colCount > 0 && next != null && next.option === ChildOption.Small;
				if (this.highlightSmall) {
					this.highlightX = x - xInit;
					this.highlightY = y - yInit;
					if (this.horizontal) y += highlightSize;
					else x += highlightSize;
				} else if (this.horizontal) {
					this.highlightX = (colCount > 0 ? x + rowMaxSize : x) - xInit;
					this.highlightY = 0;
					x += highlightSize;
					expandLenAvail -= highlightSize;
				} else {
					this.highlightX = 0;
					this.highlightY = (colCount > 0 ? y + rowMaxSize : y) - yInit;
					y += highlightSize;
					expandLenAvail -= highlightSize;
				}
				result.highlight = { x: this.highlightX, y: this.highlightY, small: this.highlightSmall };
				continue;
			}
			if (!child.visible) continue;

			let childLen = child.naturalLength;
			let childLenMin = child.minimumLength;
			if (!expandChildrenFit && child.option === ChildOption.Expand) {
				let newLen = Math.trunc(expandLenAvail * childLen / expandLenReq);
				childLen = Math.max(1, childLen);
				childLenMin = Math.max(1, childLenMin);
				newLen = Math.max(1, newLen);
				expandLenReq -= childLen;
				expandLenAvail -= newLen;
				childLen = newLen;
			} else if (childLenMin < childLen && shrinkLenReq > 0) {
				const subLen = Math.min(Math.trunc(shrinkLenReq * (childLen - childLenMin) / shrinkLenAvail), childLen - childLenMin);
				let newLen = childLen - subLen;
				childLen = Math.max(1, childLen);
				childLenMin = Math.max(1, childLenMin);
				newLen = Math.max(1, newLen);
				shrinkLenReq -= subLen;
				shrinkLenAvail -= childLen - childLenMin;
				childLen = newLen;
			} else {
				childLen = Math.max(1, childLen);
				childLenMin = Math.max(1, childLenMin);
			}

			let rect: Rectangle;
			if (child.option === ChildOption.Small && this.nrows > 1) {
				if (rowMaxSize < childLen) rowMaxSize = childLen;
				if (this.horizontal) {
					rect = { x, y, height: this.size, width: childLen };
					y += this.size;
				} else {
					rect = { x, y, width: this.size, height: childLen };
					x += this.size;
				}
				child.row = colCount;
				if (++colCount >= this.nrows) resetColumnCounters();
			} else {
				if (colCount > 0) resetColumnCounters();
				child.row = colCount;
				if (this.horizontal) {
					rect = { x, y, height: rowsSize, width: childLen };
					x += childLen;
				} else {
					rect = { x, y, width: rowsSize, height: childLen };
					y += childLen;
				}
			}
			child.alloc = rect;
			result.children.push({ id: child.id, row: child.row, rect });
		}
		return result;
	}

	// panel_itembar_draw: the red drop marker painted over the children
	draw(): (Rectangle & { color: string }) | null {
		if (this.highlightIndex === -1) return null;
		const rowSize = this.highlightSmall ? this.size : this.size * this.nrows;
		const length = this.highlightLength !== -1 ? this.highlightLength : rowSize;
		const across = (this.horizontal && !this.highlightSmall) || (!this.horizontal && this.highlightSmall);
		return across
			? { x: this.highlightX, y: this.highlightY, width: highlightSize, height: length, color: '#ff0000' }
			: { x: this.highlightX, y: this.highlightY, width: length, height: highlightSize, color: '#ff0000' };
	}

	add(child: ItembarChild): void {
		this.insert(child, -1);
	}

	remove(id: number): void {
		const child = this.getChild(id);
		if (child === null) return;
		this.list.splice(this.list.indexOf(child), 1);
		this.emitChanged();
	}

	forall(callback: (child: ItembarChild) => void): void {
		for (const child of [...this.list]) if (child !== null) callback(child);
	}

	setChildProperty(id: number, property: ItembarChildProperty, enable: boolean): void {
		const child = this.getChild(id);
		if (child === null) return;
		const option = property === 'expand' ? ChildOption.Expand : property === 'shrink' ? ChildOption.Shrink : ChildOption.Small;
		if (child.option !== ChildOption.None && child.option !== option)
			console.warn('Itembar child can only enable only of expand, shrink or small.');
		if ((!enable && child.option === ChildOption.None) || (enable && child.option === option)) return;
		child.option = enable ? option : ChildOption.None;
	}

	getChildProperty(id: number, property: ItembarChildProperty): boolean {
		const child = this.getChild(id);
		if (child === null) return false;
		if (property === 'expand') return child.option === ChildOption.Expand;
		if (property === 'shrink') return child.option === ChildOption.Shrink;
		return child.option === ChildOption.Small;
	}

	getChild(id: number): ItembarChild | null {
		return this.list.find(child => child !== null && child.id === id) ?? null;
	}

	insert(child: ItembarChild, position: number): void {
		if (this.getChild(child.id) !== null) throw Error('Duplicate panel plugin ' + child.id);
		listInsert(this.list, child, position);
		this.emitChanged();
	}

	reorderChild(id: number, position: number): void {
		const child = this.getChild(id);
		if (child === null) return;
		this.list.splice(this.list.indexOf(child), 1);
		listInsert(this.list, child, position);
		this.emitChanged();
	}

	getChildIndex(id: number): number {
		let idx = 0;
		for (const child of this.list) {
			if (child !== null && child.id === id) return idx;
			idx++;
		}
		return -1;
	}

	getNChildren(): number {
		let n = this.list.length;
		if (this.highlightIndex !== -1) n--;
		return n;
	}

	// gtk_container_get_children order, used by panel_application_save_window
	getChildIds(): number[] {
		return this.list.flatMap(child => child === null ? [] : [child.id]);
	}

	// x and y are in the coordinates of this.allocation
	getDropIndex(x: number, y: number): number {
		let alloc = { ...this.allocation };
		if (!this.horizontal) {
			[x, y] = [y, x];
			alloc = transpose(alloc);
		}
		if (x < alloc.x || y < alloc.y || x >= alloc.x + alloc.width || y >= alloc.y + alloc.height)
			return this.list.length;

		let colWidth = -1;
		this.highlightLength = -1;
		let idx = 0;
		let colStartIdx = 0;
		let colEndIdx = 0;
		for (let i = 0; i < this.list.length; i++) {
			const child = this.list[i];
			if (child === null) continue;
			let area = child.alloc ?? emptyArea;
			if (!this.horizontal) area = transpose(area);
			const xr = x - area.x;
			const yr = y - area.y;
			if (child.option === ChildOption.Small) {
				if (child.row === 0) {
					colStartIdx = idx;
					colEndIdx = idx + 1;
					colWidth = area.width;
					for (let j = i + 1; j < this.list.length; j++) {
						const child2 = this.list[j];
						if (child2 === null) continue;
						if (child2.row === 0) break;
						colEndIdx++;
						const other = child2.alloc ?? emptyArea;
						colWidth = Math.max(colWidth, this.horizontal ? other.width : other.height);
					}
				}
				const aspect = area.height > 0 && colWidth > 0 ? colWidth / area.height : 1.0;
				if (xr < 0 || (xr < cRound(yr * aspect) && xr < cRound((area.height - yr) * aspect))) {
					idx = colStartIdx;
					break;
				}
				if (xr < colWidth && xr >= cRound(yr * aspect) && colWidth - xr >= cRound(yr * aspect)) {
					if (child.row !== 0) this.highlightLength = colWidth;
					break;
				}
				if (xr < colWidth && xr >= cRound((area.height - yr) * aspect) && xr >= cRound(yr * aspect)) {
					idx = colEndIdx;
					break;
				}
			} else if (xr < Math.trunc(area.width / 2)) break;
			idx++;
		}
		return idx;
	}

	setDropHighlightItem(idx: number): void {
		if (idx === this.highlightIndex) return;
		if (this.highlightIndex !== -1) this.list = this.list.filter(child => child !== null);
		if (idx !== -1) listInsert(this.list, null, idx);
		this.highlightIndex = idx;
	}
}
