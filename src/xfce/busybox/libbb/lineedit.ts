// BusyBox 1.37.0 libbb/lineedit.c, non-Unicode, non-vi configuration.
// Written by Vladimir Oleynik; copyright (c) 1986-2003, BSD or GPL.
// Translated subset: cursor movement, redraw, history, decoded key switch.
// Prompt expansion, read_key.c, termios, completion and signal handling
// belong to the surrounding read_line_input port, not this state object.

import {KEYCODE} from './read_key.ts';

export const MAX_HISTORY = 255;
export const MAX_LINELEN = 1024;
const ascii = (s: string) => new TextEncoder().encode(s);
const space = (c: number) => c === 32 || (c >= 9 && c <= 13);
const same = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((c, i) => c === b[i]);

export function sizeFromHistfilesize(hp?: string): number {
	if (hp === undefined) return MAX_HISTORY;
	const n = parseInt(hp, 10) || 0;
	return Math.min(MAX_HISTORY, Math.max(1, n));
}

export class LineInput {
	readonly history: (Uint8Array | undefined)[] = [];
	cntHistory = 0;
	curHistory = 0;
	maxHistory = MAX_HISTORY;

	readonly doHistory: boolean;
	constructor(doHistory = true) { this.doHistory = doHistory; }

	rememberInHistory(str: Uint8Array): void {
		if (!this.doHistory || !str.length) return;
		let i = this.cntHistory;
		if (i && this.history[i - 1] && same(this.history[i - 1]!, str)) return;
		this.history.length = i;
		if (i >= this.maxHistory) {
			this.history.shift();
			i--;
		}
		this.history[i++] = str.slice();
		this.curHistory = this.cntHistory = i;
	}
}

export type EditingKey = number | 'up' | 'down' | 'left' | 'right' | 'home' | 'end' | 'delete';

export class LineEditor {
	command = new Uint8Array(0);
	cursor = 0;
	x = 0;
	y = 0;
	// Separate fd because the upstream right-margin workaround uses puts().
	readonly state: LineInput;
	readonly width: number;
	readonly prompt: Uint8Array;
	readonly lastPromptLine: Uint8Array;
	readonly promptLength: number;
	readonly write: (fd: 1 | 2, bytes: Uint8Array) => void;
	readonly maxsize: number;
	constructor(state: LineInput, width: number,
		prompt: Uint8Array, lastPromptLine: Uint8Array,
		promptLength: number, write: (fd: 1 | 2, bytes: Uint8Array) => void,
		maxsize = MAX_LINELEN) {
		this.state = state;
		this.width = width;
		this.prompt = prompt;
		this.lastPromptLine = lastPromptLine;
		this.promptLength = promptLength;
		this.write = write;
		this.maxsize = maxsize;
		if (width < 1) throw new RangeError('terminal width');
		state.curHistory = state.cntHistory;
	}
	private out(s: string): void { this.write(2, ascii(s)); }
	private beep(): void { this.out('\x07'); }

	putCurGlyphAndIncCursor(): void {
		let c = this.command[this.cursor] ?? 0;
		if (!c) c = 32;
		else { this.cursor++; this.x++; }
		this.write(2, Uint8Array.of(c));
		if (this.x >= this.width) {
			this.write(1, ascii('\r\n'));
			this.y++;
			this.x = 0;
		}
	}
	putTillEndAndAdvCursor(): void {
		while (this.cursor < this.command.length) this.putCurGlyphAndIncCursor();
	}
	gotoNewLine(): void {
		this.putTillEndAndAdvCursor();
		if (this.cursor === 0 || this.x !== 0) this.out('\n');
	}
	putPromptCustom(full: boolean): void {
		this.write(2, full ? this.prompt : this.lastPromptLine);
		this.cursor = 0;
		this.y = Math.floor(this.promptLength / this.width);
		this.x = this.promptLength % this.width;
	}
	inputBackward(num: number): void {
		num = Math.min(num, this.cursor);
		if (!num) return;
		this.cursor -= num;
		if (this.x >= num) {
			this.x -= num;
			this.out(num <= 4 ? '\b'.repeat(num) : '\x1b[' + num + 'D');
			return;
		}
		num -= this.x;
		const linesUp = 1 + Math.floor((num - 1) / this.width);
		this.x = (this.width * this.y - num) % this.width;
		this.y -= linesUp;
		this.out('\r\x1b[' + linesUp + 'A');
		if (this.x) this.out('\x1b[' + this.x + 'C');
	}
	drawCustom(y: number, backCursor: number, full: boolean): void {
		if (y > 0) this.out('\x1b[' + y + 'A');
		this.out('\r');
		this.putPromptCustom(full);
		this.putTillEndAndAdvCursor();
		this.out('\x1b[J');
		this.inputBackward(backCursor);
	}
	inputDelete(): void {
		const j = this.cursor;
		if (j === this.command.length) return;
		const next = new Uint8Array(this.command.length - 1);
		next.set(this.command.subarray(0, j));
		next.set(this.command.subarray(j + 1), j);
		this.command = next;
		this.putTillEndAndAdvCursor();
		this.out('\x1b[J');
		this.inputBackward(this.cursor - j);
	}
	inputBackspace(): void {
		if (this.cursor > 0) { this.inputBackward(1); this.inputDelete(); }
	}
	inputForward(): void {
		if (this.cursor < this.command.length) this.putCurGlyphAndIncCursor();
	}

	saveCommandPsAtCurHistory(): void {
		if (this.command.length) this.state.history[this.state.curHistory] = this.command.slice();
	}
	getPreviousHistory(): boolean {
		if (this.state.doHistory && this.state.curHistory) {
			this.saveCommandPsAtCurHistory();
			this.state.curHistory--;
			return true;
		}
		this.beep();
		return false;
	}
	getNextHistory(): number {
		if (this.state.doHistory && this.state.curHistory < this.state.cntHistory) {
			this.saveCommandPsAtCurHistory();
			return ++this.state.curHistory;
		}
		this.beep();
		return 0;
	}
	private rewriteLine(): void {
		this.command = (this.state.history[this.state.curHistory] ?? new Uint8Array()).slice(0, this.maxsize - 1);
		this.drawCustom(this.y, 0, false);
	}
	// Returns the completed command with LF for Enter; other keys edit in place.
	// Unported controls (including Tab and signals) must be dispatched by
	// the surrounding read_line_input implementation. Reverse search is
	// compiled out in the shipped BusyBox config.
	key(ic: EditingKey): Uint8Array | undefined {
		switch (ic) {
			case 10: case 13: {
				this.gotoNewLine();
				this.state.rememberInHistory(this.command);
				const line = new Uint8Array(this.command.length + 1);
				line.set(this.command);
				line[line.length - 1] = 10;
				return line;
			}
			case 1: case KEYCODE.home: case 'home': this.inputBackward(this.cursor); break;
			case 2: case KEYCODE.left: case 'left': this.inputBackward(1); break;
			case 5: case KEYCODE.end: case 'end': this.putTillEndAndAdvCursor(); break;
			case 6: case KEYCODE.right: case 'right': this.inputForward(); break;
			case 8: case 127: this.inputBackspace(); break;
			case KEYCODE.delete: case 'delete': this.inputDelete(); break;
			case 11:
				this.command = this.command.slice(0, this.cursor);
				this.out('\x1b[J');
				break;
			case 12:
				this.out('\x1b[H\x1b[J');
				this.drawCustom(0, this.command.length - this.cursor, true);
				break;
			case 14: case KEYCODE.down: case 'down':
				if (this.getNextHistory()) this.rewriteLine();
				break;
			case 16: case KEYCODE.up: case 'up':
				if (this.getPreviousHistory()) this.rewriteLine();
				else if (ic === 'up' || ic === KEYCODE.up) this.beep();
				break;
			case 21:
				if (this.cursor) {
					this.command = this.command.slice(this.cursor);
					this.drawCustom(this.y, this.command.length, false);
				}
				break;
			case 23:
				while (this.cursor > 0 && space(this.command[this.cursor - 1])) this.inputBackspace();
				while (this.cursor > 0 && !space(this.command[this.cursor - 1])) this.inputBackspace();
				break;
			default: {
				if (typeof ic !== 'number' || ic < 32 || ic >= 256 || this.command.length >= this.maxsize - 2) break;
				const sc = this.cursor;
				const next = new Uint8Array(this.command.length + 1);
				next.set(this.command.subarray(0, sc));
				next[sc] = ic;
				next.set(this.command.subarray(sc), sc + 1);
				this.command = next;
				if (sc === next.length - 1) this.putCurGlyphAndIncCursor();
				else {
					this.putTillEndAndAdvCursor();
					this.inputBackward(this.cursor - sc - 1);
				}
			}
		}
	}
}
