// VTE 0.76.6 src/ring.cc and ring.hh, writable ring path.
// Copyright (C) 2002, 2009, 2010 Red Hat, Inc.
// SPDX-License-Identifier: LGPL-3.0-or-later
// Untranslated: freezeRow, thawRow, frozenRowColumnToTextOffset,
// frozenRowTextOffsetToColumn, rewrap, stream-backed writeContents.
// The normal screen stream path must not be enabled until those land.
import { RowData } from './vterowdata.ts';
import { basicCell } from './cell.ts';

export const DEFAULT_MAX_ROWS = 512;
const HYPERLINK_COUNT_MAX = (1 << 20) - 2;
export class Ring {
	private max: number;
	private start = 0;
	private end = 0;
	private writable = 0;
	private mask = 31;
	private array = Array.from({length: 32}, () => new RowData());
	private visibleRows = 0;
	private hyperlinks = [''];
	private hyperlinkHighestUsedIdx = 0;
	private hyperlinkCurrentIdx = 0;
	private hyperlinkHoverIdx = 0;
	private hyperlinkMaybeGcCounter = 0;
	private lastAttr = basicCell.attr.clone();

	constructor(maxRows = DEFAULT_MAX_ROWS, hasStreams = false) {
		if (hasStreams)
			throw new Error('stream-backed ring is not translated yet');
		this.max = Math.max(maxRows,3);
	}
	contains(position: number): boolean { return position >= this.start && position < this.end; }
	delta(): number { return this.start; }
	length(): number { return this.end-this.start; }
	next(): number { return this.end; }
	private getWritableIndex(position: number): RowData { return this.array[position & this.mask]; }

	private hyperlinkGc(): void {
		this.hyperlinkMaybeGcCounter = 0;
		if (this.hyperlinkHighestUsedIdx === 0)
			return;
		const used = new Set([this.hyperlinkCurrentIdx,this.hyperlinkHoverIdx,this.lastAttr.hyperlinkIdx]);
		for (let i=this.writable; i<this.end; i++) {
			const row = this.getWritableIndex(i);
			for (let j=0; j<row.len; j++)
				used.add(row.cells[j].attr.hyperlinkIdx);
		}
		for (let idx=1; idx<=this.hyperlinkHighestUsedIdx; idx++) {
			if (!used.has(idx) && this.hyperlinks[idx] !== '')
				this.hyperlinks[idx] = '';
		}
		while (this.hyperlinkHighestUsedIdx >= 1 && this.hyperlinks[this.hyperlinkHighestUsedIdx] === '')
			this.hyperlinkHighestUsedIdx--;
	}

	hyperlinkMaybeGc(increment: number): void {
		this.hyperlinkMaybeGcCounter += increment;
		if (this.hyperlinkMaybeGcCounter >= 65536)
			this.hyperlinkGc();
	}

	private getHyperlinkIdxNoUpdateCurrent(hyperlink?: string): number {
		if (!hyperlink)
			return 0;
		for (let idx=1; idx<=this.hyperlinkHighestUsedIdx; idx++) {
			if (this.hyperlinks[idx] === hyperlink)
				return idx;
		}
		this.hyperlinkGc();
		for (let idx=1; idx<this.hyperlinks.length; idx++) {
			if (this.hyperlinks[idx] === '') {
				this.hyperlinks[idx] = hyperlink;
				this.hyperlinkHighestUsedIdx = Math.max(this.hyperlinkHighestUsedIdx,idx);
				return idx;
			}
		}
		if (this.hyperlinkHighestUsedIdx === HYPERLINK_COUNT_MAX)
			return 0;
		const idx = ++this.hyperlinkHighestUsedIdx;
		this.hyperlinks.push(hyperlink);
		return idx;
	}

	getHyperlinkIdx(hyperlink?: string): number {
		this.hyperlinkCurrentIdx = 0;
		this.hyperlinkGc();
		this.hyperlinkCurrentIdx = this.getHyperlinkIdxNoUpdateCurrent(hyperlink);
		return this.hyperlinkCurrentIdx;
	}

	private resetStreams(_position: number): void {
		this.lastAttr = basicCell.attr.clone();
	}

	reset(): number {
		this.resetStreams(this.end);
		this.start = this.writable = this.end;
		return this.end;
	}

	index(position: number): RowData | undefined {
		// Callers must request a retained row. No native pointer underflow.
		return this.contains(position) ? this.getWritableIndex(position) : undefined;
	}

	isSoftWrapped(position: number): boolean {
		if (!this.contains(position))
			return false;
		return this.getWritableIndex(position).attr.softWrapped;
	}

	containsPromptBeginning(position: number): boolean {
		let row = this.index(position);
		if (!row || row.len === 0)
			return false;
		let col = 0;
		while (col < row.len && row.cells[col].attr.shellintegration() === 1)
			col++;
		while (col < row.len && row.cells[col].attr.shellintegration() !== 1)
			col++;
		if (col < row.len)
			return true;
		if (row.cells[0].attr.shellintegration() === 1) {
			row = this.index(position-1);
			if (!row || !row.attr.softWrapped ||
				(row.len >= 1 && row.cells[row.len-1].attr.shellintegration() !== 1))
				return true;
		}
		return false;
	}

	getHyperlinkAtPosition(position: number, col: number, updateHoverIdx: boolean): {idx: number; hyperlink?: string} {
		let idx = 0;
		let hyperlink: string | undefined;
		if (this.contains(position) && col >= 0) {
			const row = this.getWritableIndex(position);
			if (col < row.len) {
				idx = row.cells[col].attr.hyperlinkIdx;
				hyperlink = this.hyperlinks[idx] || undefined;
			}
		}
		if (updateHoverIdx)
			this.hyperlinkHoverIdx = idx;
		return {idx,hyperlink};
	}

	private discardOneRow(): void {
		this.start++;
		if (this.start === this.writable)
			this.resetStreams(this.writable);
		else
			this.writable = this.start;
	}

	private maybeFreezeOneRow(): void {
		// Without streams, visibleRows is set to the full alternate screen;
		// never freeze a row. Grow the writable array if needed.
		this.ensureWritableRoom();
	}

	private maybeDiscardOneRow(): void {
		if (this.length() === this.max)
			this.discardOneRow();
	}

	private ensureWritableRoom(): void {
		if (this.mask >= this.visibleRows+1 && this.writable+this.mask+1 > this.end)
			return;
		const oldMask = this.mask;
		const oldArray = this.array;
		do {
			this.mask = (this.mask << 1)+1;
		} while (this.mask < this.visibleRows+1 || this.writable+this.mask+1 <= this.end);
		this.array = Array.from({length: this.mask+1}, () => new RowData());
		const end = this.writable+oldMask+1;
		for (let i=this.writable; i<end; i++)
			this.array[i & this.mask] = oldArray[i & oldMask];
	}

	resize(maxRows: number): void {
		if (this.length() > maxRows) {
			this.start = this.end-maxRows;
			if (this.start >= this.writable) {
				this.resetStreams(this.writable);
				this.writable = this.start;
			}
		}
		this.max = maxRows;
	}

	shrink(maxLen: number): void {
		if (this.length() <= maxLen)
			return;
		this.end = this.start+maxLen;
	}

	insert(position: number, bidiFlags: number): RowData {
		this.maybeDiscardOneRow();
		if (position < this.writable || position > this.end)
			throw new RangeError('ring insertion outside writable range');
		this.ensureWritableRoom();
		const tmp = this.getWritableIndex(this.end);
		for (let i=this.end; i>position; i--)
			this.array[i & this.mask] = this.getWritableIndex(i-1);
		this.array[position & this.mask] = tmp;
		const row = this.getWritableIndex(position);
		row.clear();
		row.attr.bidiFlags = bidiFlags & 15;
		this.end++;
		this.maybeFreezeOneRow();
		return row;
	}

	remove(position: number): void {
		if (!this.contains(position))
			return;
		const tmp = this.getWritableIndex(position);
		for (let i=position; i<this.end-1; i++)
			this.array[i & this.mask] = this.getWritableIndex(i+1);
		this.array[(this.end-1) & this.mask] = tmp;
		if (this.end > this.writable)
			this.end--;
	}

	append(bidiFlags: number): RowData { return this.insert(this.next(),bidiFlags); }

	dropScrollback(position: number): void {
		this.start = this.writable = position;
		this.resetStreams(position);
	}
	setVisibleRows(rows: number): void { this.visibleRows = rows; }
	indexWritable(position: number): RowData {
		if (!this.contains(position))
			throw new RangeError('ring row outside retained range');
		return this.getWritableIndex(position);
	}
}
