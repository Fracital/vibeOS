// xfce4-panel e801d6e2, panel/panel-itembar.c.
// Copyright (C) 2008-2011 Nick Schermer <nick@xfce.org>.
// Copyright (C) 2011 Andrzej <ndrwrdck@gmail.com>.
// GPL-2.0-or-later. Worker layout portion; pending GTK container, child
// property callbacks, drag/drop index and highlight drawing.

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
}

export interface ItembarAllocation {
	children: { id: number; row: number; rect: Rectangle }[];
	highlight: { x: number; y: number; small: boolean } | null;
}

const highlightSize = 2;

export class PanelItembar {
	children: (ItembarChild | null)[] = [];
	mode = 0;
	size = 48;
	nrows = 1;

	get horizontal(): boolean {
		return this.mode === 0;
	}

	getPreferredLength(): { minimum: number; natural: number } {
		let totalLen = 0;
		let totalLenMin = 0;
		let rowMaxSize = 0;
		let rowMaxSizeMin = 0;
		let colCount = 0;
		for (const child of this.children) {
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
		const itembarLen = this.horizontal ? allocation.width : allocation.height;
		let expandLenAvail = itembarLen;
		let expandLenReq = 0;
		let shrinkLenAvail = 0;
		let shrinkLenReq = 0;
		let rowMaxSize = 0;
		let colCount = 0;

		for (const child of this.children) {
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
			if (shrinkLenAvail > 0) shrinkLenReq = expandLenReq - expandLenAvail;
			expandLenAvail = expandLenReq;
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

		for (let i = 0; i < this.children.length; i++) {
			const child = this.children[i];
			if (child === null) {
				const next = this.children[i + 1];
				const small = colCount > 0 && next != null && next.option === ChildOption.Small;
				if (small) {
					result.highlight = { x: x - xInit, y: y - yInit, small };
					if (this.horizontal) y += highlightSize;
					else x += highlightSize;
				} else if (this.horizontal) {
					result.highlight = { x: (colCount > 0 ? x + rowMaxSize : x) - xInit, y: 0, small };
					x += highlightSize;
					expandLenAvail -= highlightSize;
				} else {
					result.highlight = { x: 0, y: (colCount > 0 ? y + rowMaxSize : y) - yInit, small };
					y += highlightSize;
					expandLenAvail -= highlightSize;
				}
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
			result.children.push({ id: child.id, row: child.row, rect });
		}
		return result;
	}
}
