// VTE 0.76.6 src/vterowdata.cc and vterowdata.hh.
// Copyright (C) 2002, 2009 Red Hat, Inc.
// SPDX-License-Identifier: LGPL-3.0-or-later
// Skipped: _vte_cells_for_cell_array / _vte_cells_realloc / _vte_cells_free
// raw pointer arithmetic and allocation replaced by managed array storage.
// expand intentionally retains stale slots just as the upstream allocation does.
import { Cell } from './cell.ts';

export class RowData {
	cells: Cell[] = [];
	len = 0;
	attr = { softWrapped: false, bidiFlags: 0 };

	get(col: number): Cell | undefined { return col >= 0 && col < this.len ? this.cells[col] : undefined; }
	getWritable(col: number): Cell | undefined { return this.get(col); }

	init(): void {
		this.cells = [];
		this.len = 0;
		this.attr = { softWrapped: false, bidiFlags: 0 };
	}

	clear(): void {
		const cells = this.cells;
		this.init();
		this.cells = cells;
	}

	fini(): void { this.cells = []; }

	private ensure(len: number): boolean {
		if (len <= this.cells.length && this.cells.length !== 0)
			return true;
		if (len >= 0xffff)
			return false;
		const allocLen = 2 ** (Math.floor(Math.log2(Math.max(len,80)))+1)-1;
		this.cells.length = allocLen;
		return true;
	}

	insert(col: number, cell: Cell): void {
		if (!this.ensure(this.len+1))
			return;
		for (let i=this.len; i>col; i--)
			this.cells[i] = this.cells[i-1].clone();
		this.cells[col] = cell.clone();
		this.len++;
	}

	append(cell: Cell): void {
		if (!this.ensure(this.len+1))
			return;
		this.cells[this.len] = cell.clone();
		this.len++;
	}

	remove(col: number): void {
		for (let i=col+1; i<this.len; i++)
			this.cells[i-1] = this.cells[i].clone();
		if (this.len)
			this.len--;
	}

	fill(cell: Cell, len: number): void {
		if (this.len < len) {
			if (!this.ensure(len))
				return;
			for (let i=this.len; i<len; i++)
				this.cells[i] = cell.clone();
			this.len = len;
		}
	}

	expand(len: number): void {
		if (this.len < len) {
			if (!this.ensure(len))
				return;
			this.len = len;
		}
	}

	shrink(maxLen: number): void {
		if (maxLen < this.len)
			this.len = maxLen;
	}

	copy(dst: RowData): void {
		dst.ensure(this.len);
		dst.len = this.len;
		dst.attr = { ...this.attr };
		for (let i=0; i<this.len; i++)
			dst.cells[i] = this.cells[i].clone();
	}

	nonemptyLength(): number {
		let len = this.len;
		for (; len>0; len--) {
			const cell = this.cells[len-1];
			if (cell.attr.fragment() || cell.c !== 0)
				break;
		}
		return len;
	}
}
