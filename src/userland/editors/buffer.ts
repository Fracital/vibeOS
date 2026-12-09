// Fast O(1) line-indexed text buffer with incremental edits and undo/redo stack.

export interface UndoState {
	lines: string[];
	row: number;
	col: number;
	kind: string;
}

export function visualColOf(line: string, charIdx: number, tabSize: number): number {
	let col = 0;
	const end = Math.min(charIdx, line.length);
	for (let i = 0; i < end; i++) {
		if (line.charCodeAt(i) === 9) {
			col += tabSize - (col % tabSize);
		} else {
			col++;
		}
	}
	return col;
}

export function charIdxOfVisualCol(line: string, targetCol: number, tabSize: number): number {
	let col = 0;
	for (let i = 0; i < line.length; i++) {
		const step = line.charCodeAt(i) === 9 ? tabSize - (col % tabSize) : 1;
		if (col + step > targetCol) return i;
		col += step;
	}
	return line.length;
}

const MAX_UNDO = 200;

export class TextBuffer {
	public lines: string[] = [''];
	public modified = false;
	public trailingNewline = true;
	private undoStack: UndoState[] = [];
	private redoStack: UndoState[] = [];
	private lastUndoKind = '';
	private savedRevision = 0;
	private revision = 0;

	load(text: string): void {
		if (text.length === 0) {
			this.lines = [''];
			this.trailingNewline = true;
		} else {
			const normalized = text.indexOf('\r') >= 0 ? text.replace(/\r\n/g, '\n') : text;
			this.trailingNewline = normalized.endsWith('\n');
			const body = this.trailingNewline ? normalized.slice(0, -1) : normalized;
			this.lines = body.length === 0 ? [''] : body.split('\n');
		}
		this.modified = false;
		this.undoStack = [];
		this.redoStack = [];
		this.lastUndoKind = '';
		this.revision = 0;
		this.savedRevision = 0;
	}

	serialize(): string {
		if (this.lines.length === 1 && this.lines[0].length === 0 && !this.modified) return '';
		return this.lines.join('\n') + (this.trailingNewline ? '\n' : '');
	}

	markSaved(): void {
		this.savedRevision = this.revision;
		this.modified = false;
	}

	get lineCount(): number {
		return this.lines.length;
	}

	line(row: number): string {
		return this.lines[row] ?? '';
	}

	// Push an undo checkpoint before mutating. Consecutive checkpoints with the
	// same coalescible kind (e.g. 'insert-char') are coalesced into one undo step.
	checkpoint(row: number, col: number, kind = 'edit', coalesce = false): void {
		if (coalesce && kind === this.lastUndoKind && this.undoStack.length > 0) {
			return;
		}
		this.undoStack.push({
			lines: this.lines.slice(),
			row,
			col,
			kind,
		});
		if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
		this.redoStack.length = 0;
		this.lastUndoKind = kind;
	}

	breakUndoCoalesce(): void {
		this.lastUndoKind = '';
	}

	private touch(): void {
		this.revision++;
		this.modified = this.revision !== this.savedRevision;
	}

	insertText(row: number, col: number, text: string): { row: number; col: number } {
		const line = this.lines[row] ?? '';
		const safeCol = Math.max(0, Math.min(col, line.length));
		if (text.indexOf('\n') < 0) {
			this.lines[row] = line.slice(0, safeCol) + text + line.slice(safeCol);
			this.touch();
			return { row, col: safeCol + text.length };
		}
		const parts = text.split('\n');
		const before = line.slice(0, safeCol);
		const after = line.slice(safeCol);
		const newLines: string[] = [before + parts[0]];
		for (let i = 1; i < parts.length - 1; i++) newLines.push(parts[i]);
		const lastPart = parts[parts.length - 1];
		newLines.push(lastPart + after);
		this.lines.splice(row, 1, ...newLines);
		this.touch();
		return { row: row + parts.length - 1, col: lastPart.length };
	}

	insertNewline(row: number, col: number, autoIndent = false): { row: number; col: number } {
		const line = this.lines[row] ?? '';
		const safeCol = Math.max(0, Math.min(col, line.length));
		const before = line.slice(0, safeCol);
		const after = line.slice(safeCol);
		let indent = '';
		if (autoIndent) {
			let i = 0;
			while (i < before.length && (before.charCodeAt(i) === 32 || before.charCodeAt(i) === 9)) i++;
			indent = before.slice(0, i);
		}
		this.lines[row] = before;
		this.lines.splice(row + 1, 0, indent + after);
		this.touch();
		return { row: row + 1, col: indent.length };
	}

	deleteBackward(row: number, col: number): { row: number; col: number; changed: boolean } {
		if (col > 0) {
			const line = this.lines[row];
			this.lines[row] = line.slice(0, col - 1) + line.slice(col);
			this.touch();
			return { row, col: col - 1, changed: true };
		}
		if (row > 0) {
			const prev = this.lines[row - 1];
			const curr = this.lines[row];
			this.lines[row - 1] = prev + curr;
			this.lines.splice(row, 1);
			this.touch();
			return { row: row - 1, col: prev.length, changed: true };
		}
		return { row, col, changed: false };
	}

	deleteForward(row: number, col: number): { row: number; col: number; changed: boolean } {
		const line = this.lines[row] ?? '';
		if (col < line.length) {
			this.lines[row] = line.slice(0, col) + line.slice(col + 1);
			this.touch();
			return { row, col, changed: true };
		}
		if (row + 1 < this.lines.length) {
			this.lines[row] = line + this.lines[row + 1];
			this.lines.splice(row + 1, 1);
			this.touch();
			return { row, col, changed: true };
		}
		return { row, col, changed: false };
	}

	deleteLine(row: number): string {
		const removed = this.lines[row] ?? '';
		if (this.lines.length === 1) {
			this.lines[0] = '';
		} else {
			this.lines.splice(row, 1);
		}
		this.touch();
		return removed;
	}

	deleteRange(startRow: number, startCol: number, endRow: number, endCol: number): string {
		if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
			[startRow, startCol, endRow, endCol] = [endRow, endCol, startRow, startCol];
		}
		if (startRow === endRow) {
			const line = this.lines[startRow];
			const removed = line.slice(startCol, endCol);
			this.lines[startRow] = line.slice(0, startCol) + line.slice(endCol);
			this.touch();
			return removed;
		}
		const first = this.lines[startRow];
		const last = this.lines[endRow];
		const removedParts = [first.slice(startCol)];
		for (let r = startRow + 1; r < endRow; r++) removedParts.push(this.lines[r]);
		removedParts.push(last.slice(0, endCol));
		this.lines.splice(startRow, endRow - startRow + 1, first.slice(0, startCol) + last.slice(endCol));
		this.touch();
		return removedParts.join('\n');
	}

	undo(curRow: number, curCol: number): { row: number; col: number } | null {
		const prev = this.undoStack.pop();
		if (!prev) return null;
		this.redoStack.push({
			lines: this.lines.slice(),
			row: curRow,
			col: curCol,
			kind: prev.kind,
		});
		this.lines = prev.lines;
		this.lastUndoKind = '';
		this.revision--;
		this.modified = this.revision !== this.savedRevision;
		return { row: prev.row, col: prev.col };
	}

	redo(curRow: number, curCol: number): { row: number; col: number } | null {
		const next = this.redoStack.pop();
		if (!next) return null;
		this.undoStack.push({
			lines: this.lines.slice(),
			row: curRow,
			col: curCol,
			kind: next.kind,
		});
		this.lines = next.lines;
		this.lastUndoKind = '';
		this.revision++;
		this.modified = this.revision !== this.savedRevision;
		return { row: next.row, col: next.col };
	}

	charOffset(row: number, col: number): { offset: number; total: number } {
		let total = 0;
		let offset = 0;
		for (let i = 0; i < this.lines.length; i++) {
			const len = this.lines[i].length + (i + 1 < this.lines.length || this.trailingNewline ? 1 : 0);
			if (i < row) offset += len;
			else if (i === row) offset += Math.min(col, this.lines[i].length);
			total += len;
		}
		return { offset, total };
	}
}
