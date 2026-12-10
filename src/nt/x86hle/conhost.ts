// Win32 Console Host (conhost) screen buffer, input queue, and line editor.
// Backs KERNEL32 console APIs for real Win32 CUI executables such as cmd.exe.

export const STD_INPUT_HANDLE = 0xffff_fff6; // (DWORD)-10
export const STD_OUTPUT_HANDLE = 0xffff_fff5; // (DWORD)-11
export const STD_ERROR_HANDLE = 0xffff_fff4; // (DWORD)-12

export const FILE_TYPE_UNKNOWN = 0x0000;
export const FILE_TYPE_DISK = 0x0001;
export const FILE_TYPE_CHAR = 0x0002;
export const FILE_TYPE_PIPE = 0x0003;

// Console input mode flags
export const ENABLE_PROCESSED_INPUT = 0x0001;
export const ENABLE_LINE_INPUT = 0x0002;
export const ENABLE_ECHO_INPUT = 0x0004;
export const ENABLE_WINDOW_INPUT = 0x0008;
export const ENABLE_MOUSE_INPUT = 0x0010;
export const ENABLE_INSERT_MODE = 0x0020;
export const ENABLE_QUICK_EDIT_MODE = 0x0040;
export const ENABLE_EXTENDED_FLAGS = 0x0080;
export const ENABLE_AUTO_POSITION = 0x0100;
export const ENABLE_VIRTUAL_TERMINAL_INPUT = 0x0200;

// Console output mode flags
export const ENABLE_PROCESSED_OUTPUT = 0x0001;
export const ENABLE_WRAP_AT_EOL_OUTPUT = 0x0002;
export const ENABLE_VIRTUAL_TERMINAL_PROCESSING = 0x0004;
export const DISABLE_NEWLINE_AUTO_RETURN = 0x0008;

// INPUT_RECORD EventType values
export const KEY_EVENT = 0x0001;
export const MOUSE_EVENT = 0x0002;
export const WINDOW_BUFFER_SIZE_EVENT = 0x0004;
export const MENU_EVENT = 0x0008;
export const FOCUS_EVENT = 0x0010;

// Control key state flags
export const RIGHT_ALT_PRESSED = 0x0001;
export const LEFT_ALT_PRESSED = 0x0002;
export const RIGHT_CTRL_PRESSED = 0x0004;
export const LEFT_CTRL_PRESSED = 0x0008;
export const SHIFT_PRESSED = 0x0010;

// Console control signals (SetConsoleCtrlHandler)
export const CTRL_C_EVENT = 0;
export const CTRL_BREAK_EVENT = 1;
export const CTRL_CLOSE_EVENT = 2;

// Classic Windows conhost 16-color VGA palette (indices 0..15)
export const VGA_PALETTE_16: readonly string[] = [
	'#000000', // 0: Black
	'#000080', // 1: Dark Blue
	'#008000', // 2: Dark Green
	'#008080', // 3: Dark Cyan
	'#800000', // 4: Dark Red
	'#800080', // 5: Dark Magenta
	'#808000', // 6: Dark Yellow (Brown)
	'#c0c0c0', // 7: Light Gray (default foreground)
	'#808080', // 8: Dark Gray
	'#0000ff', // 9: Bright Blue
	'#00ff00', // 10: Bright Green
	'#00ffff', // 11: Bright Cyan
	'#ff0000', // 12: Bright Red
	'#ff00ff', // 13: Bright Magenta
	'#ffff00', // 14: Bright Yellow
	'#ffffff', // 15: Bright White
];

// Modern Windows Terminal Campbell 16-color palette (Windows 10/11)
export const CAMPBELL_PALETTE_16: readonly string[] = [
	'#0c0c0c', // 0: Black
	'#0037da', // 1: Dark Blue
	'#13a10e', // 2: Dark Green
	'#3a96dd', // 3: Dark Cyan
	'#c50f1f', // 4: Dark Red
	'#881798', // 5: Dark Magenta
	'#c19c00', // 6: Dark Yellow
	'#cccccc', // 7: Light Gray
	'#767676', // 8: Dark Gray
	'#3b78ff', // 9: Bright Blue
	'#16c60c', // 10: Bright Green
	'#61d6d6', // 11: Bright Cyan
	'#e74856', // 12: Bright Red
	'#b4009e', // 13: Bright Magenta
	'#f9f1a5', // 14: Bright Yellow
	'#f2f2f2', // 15: Bright White
];

export interface ConhostKeyEvent {
	type: typeof KEY_EVENT;
	keyDown: boolean;
	repeatCount: number;
	virtualKeyCode: number;
	virtualScanCode: number;
	charCode: number;
	controlKeyState: number;
}

export interface ConhostWindowSizeEvent {
	type: typeof WINDOW_BUFFER_SIZE_EVENT;
	cols: number;
	rows: number;
}

export type ConhostInputRecord = ConhostKeyEvent | ConhostWindowSizeEvent;

export interface ConhostSmallRect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface ConhostScreenBufferInfo {
	width: number;
	height: number;
	cursorX: number;
	cursorY: number;
	attributes: number;
	window: ConhostSmallRect;
	maxWindowWidth: number;
	maxWindowHeight: number;
}

export interface ConhostSnapshot {
	cols: number;
	rows: number;
	bufferRows: number;
	windowTop: number;
	cursorX: number;
	cursorY: number;
	cursorSize: number;
	cursorVisible: boolean;
	attributes: number;
	title: string;
	version: number;
	chars: Uint16Array;
	attrs: Uint16Array;
}

export interface ConhostCallbacks {
	onUpdate?: (snapshot: ConhostSnapshot) => void;
	onTitleChange?: (title: string) => void;
	onBell?: () => void;
	onCtrlC?: () => void;
}

const DEFAULT_COLS = 80;
const DEFAULT_VISIBLE_ROWS = 25;
const DEFAULT_BUFFER_ROWS = 300;
const DEFAULT_ATTR = 0x07;

export class Win32Conhost {
	width: number;
	visibleRows: number;
	bufferRows: number;
	windowTop = 0;
	cursorX = 0;
	cursorY = 0;
	cursorSize = 25;
	cursorVisible = true;
	attributes = DEFAULT_ATTR;
	chars: Uint16Array;
	attrs: Uint16Array;

	allocated = true;
	consoleHwnd = 0;
	title = 'C:\\WINDOWS\\system32\\cmd.exe';
	inputMode =
		ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT | ENABLE_EXTENDED_FLAGS;
	outputMode = ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT;
	inputCP = 437;
	outputCP = 437;

	version = 1;
	readonly ctrlHandlers: number[] = [];
	readonly inputEvents: ConhostInputRecord[] = [];
	readonly history: string[] = [];
	private historyIndex = -1;
	private readonly readyLines: string[] = [];
	private partialLineRemainder = '';
	private pendingLine = '';
	private pendingLineStartX = 0;
	private pendingLineStartY = 0;
	private pendingCtrlC = false;
	private callbacks: ConhostCallbacks;

	constructor(
		cols = DEFAULT_COLS,
		visibleRows = DEFAULT_VISIBLE_ROWS,
		bufferRows = DEFAULT_BUFFER_ROWS,
		callbacks: ConhostCallbacks = {},
	) {
		this.width = Math.max(20, cols | 0);
		this.visibleRows = Math.max(5, visibleRows | 0);
		this.bufferRows = Math.max(this.visibleRows, bufferRows | 0);
		this.chars = new Uint16Array(this.width * this.bufferRows);
		this.attrs = new Uint16Array(this.width * this.bufferRows);
		this.chars.fill(0x20);
		this.attrs.fill(DEFAULT_ATTR);
		this.callbacks = callbacks;
	}

	setCallbacks(callbacks: ConhostCallbacks): void {
		this.callbacks = callbacks;
	}

	private touch(): void {
		this.version++;
		if (this.callbacks.onUpdate) {
			this.callbacks.onUpdate(this.getSnapshot());
		}
	}

	setTitle(title: string): void {
		if (this.title === title) return;
		this.title = title;
		this.callbacks.onTitleChange?.(title);
		this.touch();
	}

	private ensureCursorVisible(): void {
		if (this.cursorY < this.windowTop) {
			this.windowTop = this.cursorY;
		} else if (this.cursorY >= this.windowTop + this.visibleRows) {
			this.windowTop = Math.max(0, this.cursorY - this.visibleRows + 1);
		}
	}

	private scrollUpOneLine(): void {
		const w = this.width;
		const total = w * this.bufferRows;
		this.chars.copyWithin(0, w, total);
		this.attrs.copyWithin(0, w, total);
		const lastRowStart = total - w;
		this.chars.fill(0x20, lastRowStart, total);
		this.attrs.fill(this.attributes, lastRowStart, total);
		if (this.pendingLineStartY > 0) {
			this.pendingLineStartY--;
		}
	}

	private newline(): void {
		this.cursorX = 0;
		this.cursorY++;
		if (this.cursorY >= this.bufferRows) {
			this.scrollUpOneLine();
			this.cursorY = this.bufferRows - 1;
		}
		this.ensureCursorVisible();
	}

	writeText(text: string): number {
		if (text.length === 0) return 0;
		const processed = (this.outputMode & ENABLE_PROCESSED_OUTPUT) !== 0;
		const wrap = (this.outputMode & ENABLE_WRAP_AT_EOL_OUTPUT) !== 0;

		for (let i = 0; i < text.length; i++) {
			const code = text.charCodeAt(i);
			if (processed) {
				if (code === 0x0d) {
					// CR
					this.cursorX = 0;
					continue;
				}
				if (code === 0x0a) {
					// LF
					this.newline();
					continue;
				}
				if (code === 0x08) {
					// Backspace
					if (this.cursorX > 0) {
						this.cursorX--;
					} else if (this.cursorY > 0) {
						this.cursorY--;
						this.cursorX = this.width - 1;
					}
					continue;
				}
				if (code === 0x09) {
					// Tab to next 8-column stop
					const nextStop = Math.min(this.width, ((this.cursorX >> 3) + 1) << 3);
					const spaces = nextStop - this.cursorX;
					for (let s = 0; s < spaces; s++) {
						this.putCharAtCursor(0x20, wrap);
					}
					continue;
				}
				if (code === 0x07) {
					// Bell
					this.callbacks.onBell?.();
					continue;
				}
			}
			this.putCharAtCursor(code === 0 ? 0x20 : code, wrap);
		}
		this.ensureCursorVisible();
		this.touch();
		return text.length;
	}

	private putCharAtCursor(code: number, wrap: boolean): void {
		if (this.cursorY < 0) this.cursorY = 0;
		if (this.cursorY >= this.bufferRows) this.cursorY = this.bufferRows - 1;
		if (this.cursorX < 0) this.cursorX = 0;
		if (this.cursorX >= this.width) {
			if (wrap) {
				this.newline();
			} else {
				this.cursorX = this.width - 1;
			}
		}
		const idx = this.cursorY * this.width + this.cursorX;
		this.chars[idx] = code & 0xffff;
		this.attrs[idx] = this.attributes & 0xffff;
		this.cursorX++;
		if (this.cursorX >= this.width && wrap) {
			this.newline();
		}
	}

	setCursorPosition(x: number, y: number): boolean {
		const cx = x | 0;
		const cy = y | 0;
		if (cx < 0 || cy < 0 || cx >= this.width || cy >= this.bufferRows) {
			return false;
		}
		this.cursorX = cx;
		this.cursorY = cy;
		this.ensureCursorVisible();
		this.touch();
		return true;
	}

	setTextAttribute(attr: number): void {
		this.attributes = attr & 0xffff;
	}

	fillOutputCharacter(charCode: number, length: number, startX: number, startY: number): number {
		const n = Math.max(0, length | 0);
		if (n === 0) return 0;
		let idx = (startY | 0) * this.width + (startX | 0);
		if (idx < 0) return 0;
		const total = this.width * this.bufferRows;
		const count = Math.min(n, total - idx);
		if (count <= 0) return 0;
		const ch = (charCode & 0xffff) || 0x20;
		this.chars.fill(ch, idx, idx + count);
		this.touch();
		return count;
	}

	fillOutputAttribute(attr: number, length: number, startX: number, startY: number): number {
		const n = Math.max(0, length | 0);
		if (n === 0) return 0;
		let idx = (startY | 0) * this.width + (startX | 0);
		if (idx < 0) return 0;
		const total = this.width * this.bufferRows;
		const count = Math.min(n, total - idx);
		if (count <= 0) return 0;
		this.attrs.fill(attr & 0xffff, idx, idx + count);
		this.touch();
		return count;
	}

	writeOutputCharacter(text: string, startX: number, startY: number): number {
		if (text.length === 0) return 0;
		let idx = (startY | 0) * this.width + (startX | 0);
		if (idx < 0) return 0;
		const total = this.width * this.bufferRows;
		const count = Math.min(text.length, total - idx);
		for (let i = 0; i < count; i++) {
			this.chars[idx + i] = text.charCodeAt(i) || 0x20;
		}
		if (count > 0) this.touch();
		return count;
	}

	writeOutputAttribute(attrs: Uint16Array, startX: number, startY: number): number {
		if (attrs.length === 0) return 0;
		let idx = (startY | 0) * this.width + (startX | 0);
		if (idx < 0) return 0;
		const total = this.width * this.bufferRows;
		const count = Math.min(attrs.length, total - idx);
		for (let i = 0; i < count; i++) {
			this.attrs[idx + i] = attrs[i];
		}
		if (count > 0) this.touch();
		return count;
	}

	writeOutput(
		cells: ReadonlyArray<{ charCode: number; attr: number }>,
		bufW: number,
		bufH: number,
		srcX: number,
		srcY: number,
		region: ConhostSmallRect,
	): ConhostSmallRect {
		const left = Math.max(0, region.left | 0);
		const top = Math.max(0, region.top | 0);
		const right = Math.min(this.width - 1, region.right | 0);
		const bottom = Math.min(this.bufferRows - 1, region.bottom | 0);
		for (let y = top; y <= bottom; y++) {
			const sy = srcY + (y - top);
			if (sy < 0 || sy >= bufH) continue;
			for (let x = left; x <= right; x++) {
				const sx = srcX + (x - left);
				if (sx < 0 || sx >= bufW) continue;
				const cell = cells[sy * bufW + sx];
				if (!cell) continue;
				const idx = y * this.width + x;
				this.chars[idx] = cell.charCode || 0x20;
				this.attrs[idx] = cell.attr & 0xffff;
			}
		}
		this.touch();
		return { left, top, right, bottom };
	}

	scrollScreenBuffer(
		scrollRect: ConhostSmallRect,
		clipRect: ConhostSmallRect | null,
		destX: number,
		destY: number,
		fillChar: number,
		fillAttr: number,
	): void {
		const sLeft = Math.max(0, scrollRect.left | 0);
		const sTop = Math.max(0, scrollRect.top | 0);
		const sRight = Math.min(this.width - 1, scrollRect.right | 0);
		const sBottom = Math.min(this.bufferRows - 1, scrollRect.bottom | 0);
		if (sRight < sLeft || sBottom < sTop) return;

		const cLeft = clipRect ? Math.max(0, clipRect.left | 0) : 0;
		const cTop = clipRect ? Math.max(0, clipRect.top | 0) : 0;
		const cRight = clipRect ? Math.min(this.width - 1, clipRect.right | 0) : this.width - 1;
		const cBottom = clipRect ? Math.min(this.bufferRows - 1, clipRect.bottom | 0) : this.bufferRows - 1;

		const rw = sRight - sLeft + 1;
		const rh = sBottom - sTop + 1;
		const tmpChars = new Uint16Array(rw * rh);
		const tmpAttrs = new Uint16Array(rw * rh);
		const chFill = (fillChar & 0xffff) || 0x20;
		const atFill = fillAttr & 0xffff;

		for (let y = 0; y < rh; y++) {
			for (let x = 0; x < rw; x++) {
				const sx = sLeft + x;
				const sy = sTop + y;
				const srcIdx = sy * this.width + sx;
				tmpChars[y * rw + x] = this.chars[srcIdx];
				tmpAttrs[y * rw + x] = this.attrs[srcIdx];
				if (sx >= cLeft && sx <= cRight && sy >= cTop && sy <= cBottom) {
					this.chars[srcIdx] = chFill;
					this.attrs[srcIdx] = atFill;
				}
			}
		}

		for (let y = 0; y < rh; y++) {
			const dy = destY + y;
			if (dy < cTop || dy > cBottom) continue;
			for (let x = 0; x < rw; x++) {
				const dx = destX + x;
				if (dx < cLeft || dx > cRight) continue;
				const dstIdx = dy * this.width + dx;
				this.chars[dstIdx] = tmpChars[y * rw + x];
				this.attrs[dstIdx] = tmpAttrs[y * rw + x];
			}
		}
		this.touch();
	}

	resize(cols: number, visibleRows: number): void {
		const newW = Math.max(20, cols | 0);
		const newVis = Math.max(5, visibleRows | 0);
		const newBufRows = Math.max(newVis, this.bufferRows);
		if (newW === this.width && newVis === this.visibleRows && newBufRows === this.bufferRows) {
			return;
		}
		const newChars = new Uint16Array(newW * newBufRows);
		const newAttrs = new Uint16Array(newW * newBufRows);
		newChars.fill(0x20);
		newAttrs.fill(DEFAULT_ATTR);
		const copyRows = Math.min(this.bufferRows, newBufRows);
		const copyCols = Math.min(this.width, newW);
		for (let y = 0; y < copyRows; y++) {
			for (let x = 0; x < copyCols; x++) {
				newChars[y * newW + x] = this.chars[y * this.width + x];
				newAttrs[y * newW + x] = this.attrs[y * this.width + x];
			}
		}
		this.width = newW;
		this.visibleRows = newVis;
		this.bufferRows = newBufRows;
		this.chars = newChars;
		this.attrs = newAttrs;
		this.cursorX = Math.min(this.cursorX, newW - 1);
		this.cursorY = Math.min(this.cursorY, newBufRows - 1);
		this.ensureCursorVisible();
		if ((this.inputMode & ENABLE_WINDOW_INPUT) !== 0) {
			this.inputEvents.push({
				type: WINDOW_BUFFER_SIZE_EVENT,
				cols: newW,
				rows: newBufRows,
			});
		}
		this.touch();
	}

	getScreenBufferInfo(): ConhostScreenBufferInfo {
		return {
			width: this.width,
			height: this.bufferRows,
			cursorX: this.cursorX,
			cursorY: this.cursorY,
			attributes: this.attributes,
			window: {
				left: 0,
				top: this.windowTop,
				right: this.width - 1,
				bottom: Math.min(this.bufferRows - 1, this.windowTop + this.visibleRows - 1),
			},
			maxWindowWidth: this.width,
			maxWindowHeight: this.visibleRows,
		};
	}

	getSnapshot(): ConhostSnapshot {
		return {
			cols: this.width,
			rows: this.visibleRows,
			bufferRows: this.bufferRows,
			windowTop: this.windowTop,
			cursorX: this.cursorX,
			cursorY: this.cursorY,
			cursorSize: this.cursorSize,
			cursorVisible: this.cursorVisible,
			attributes: this.attributes,
			title: this.title,
			version: this.version,
			chars: this.chars,
			attrs: this.attrs,
		};
	}

	getVisibleText(): string {
		const lines: string[] = [];
		const endRow = Math.min(this.bufferRows, this.windowTop + this.visibleRows);
		for (let y = this.windowTop; y < endRow; y++) {
			let line = '';
			const rowStart = y * this.width;
			for (let x = 0; x < this.width; x++) {
				line += String.fromCharCode(this.chars[rowStart + x]);
			}
			lines.push(line.replace(/\s+$/, ''));
		}
		while (lines.length > 0 && lines[lines.length - 1] === '') {
			lines.pop();
		}
		return lines.join('\n');
	}

	getBufferText(): string {
		const lines: string[] = [];
		for (let y = 0; y <= this.cursorY && y < this.bufferRows; y++) {
			let line = '';
			const rowStart = y * this.width;
			for (let x = 0; x < this.width; x++) {
				line += String.fromCharCode(this.chars[rowStart + x]);
			}
			lines.push(line.replace(/\s+$/, ''));
		}
		return lines.join('\n');
	}

	// ---- Input queue & interactive line editing ----

	setCtrlHandler(handlerPtr: number, add: boolean): boolean {
		if (handlerPtr === 0) return true;
		const ptr = handlerPtr >>> 0;
		const idx = this.ctrlHandlers.indexOf(ptr);
		if (add) {
			if (idx === -1) this.ctrlHandlers.push(ptr);
		} else if (idx !== -1) {
			this.ctrlHandlers.splice(idx, 1);
		}
		return true;
	}

	flushInputBuffer(): void {
		this.inputEvents.length = 0;
		this.readyLines.length = 0;
		this.partialLineRemainder = '';
		this.pendingLine = '';
		this.pendingCtrlC = false;
	}

	/**
	 * Inject raw text (e.g. from headless tests or clipboard paste).
	 * Splits on CR/LF into completed lines when ENABLE_LINE_INPUT is active.
	 */
	feedInput(text: string): void {
		if (text.length === 0) return;
		const lineMode = (this.inputMode & ENABLE_LINE_INPUT) !== 0;
		const echo = (this.inputMode & ENABLE_ECHO_INPUT) !== 0;

		if (!lineMode) {
			for (let i = 0; i < text.length; i++) {
				const ch = text.charCodeAt(i);
				this.pushKeyEvent(ch, ch, 0);
			}
			this.readyLines.push(text);
			return;
		}

		let cur = this.pendingLine;
		for (let i = 0; i < text.length; i++) {
			const ch = text[i];
			if (ch === '\r') {
				if (i + 1 < text.length && text[i + 1] === '\n') {
					i++;
				}
				if (echo) this.writeText('\r\n');
				if (cur.length > 0 && this.history[this.history.length - 1] !== cur) {
					this.history.push(cur);
					if (this.history.length > 200) this.history.shift();
				}
				this.historyIndex = -1;
				this.readyLines.push(cur + '\r\n');
				cur = '';
			} else if (ch === '\n') {
				if (echo) this.writeText('\r\n');
				if (cur.length > 0 && this.history[this.history.length - 1] !== cur) {
					this.history.push(cur);
					if (this.history.length > 200) this.history.shift();
				}
				this.historyIndex = -1;
				this.readyLines.push(cur + '\r\n');
				cur = '';
			} else if (ch === '\b') {
				if (cur.length > 0) {
					cur = cur.slice(0, -1);
					if (echo) this.writeText('\b \b');
				}
			} else {
				if (cur.length === 0) {
					this.pendingLineStartX = this.cursorX;
					this.pendingLineStartY = this.cursorY;
				}
				cur += ch;
				if (echo) this.writeText(ch);
			}
		}
		this.pendingLine = cur;
	}

	private pushKeyEvent(vk: number, charCode: number, controlKeyState: number): void {
		this.inputEvents.push({
			type: KEY_EVENT,
			keyDown: true,
			repeatCount: 1,
			virtualKeyCode: vk & 0xffff,
			virtualScanCode: 0,
			charCode: charCode & 0xffff,
			controlKeyState,
		});
		this.inputEvents.push({
			type: KEY_EVENT,
			keyDown: false,
			repeatCount: 1,
			virtualKeyCode: vk & 0xffff,
			virtualScanCode: 0,
			charCode: charCode & 0xffff,
			controlKeyState,
		});
	}

	private replacePendingLineOnScreen(nextLine: string): void {
		const echo = (this.inputMode & ENABLE_ECHO_INPUT) !== 0;
		if (echo) {
			const oldLen = this.pendingLine.length;
			this.cursorX = this.pendingLineStartX;
			this.cursorY = this.pendingLineStartY;
			if (oldLen > 0) {
				this.fillOutputCharacter(0x20, oldLen, this.pendingLineStartX, this.pendingLineStartY);
			}
			if (nextLine.length > 0) {
				this.writeText(nextLine);
			} else {
				this.touch();
			}
		}
		this.pendingLine = nextLine;
	}

	/**
	 * Handle a browser keyboard event. Returns true if the input queue now has data
	 * that should wake a blocked ReadConsole / ReadFile / ReadConsoleInput call.
	 */
	handleKeyDown(
		key: string,
		vk: number,
		ctrl: boolean,
		alt: boolean,
		shift: boolean,
	): boolean {
		let ctrlState = 0;
		if (ctrl) ctrlState |= LEFT_CTRL_PRESSED;
		if (alt) ctrlState |= LEFT_ALT_PRESSED;
		if (shift) ctrlState |= SHIFT_PRESSED;

		const lineMode = (this.inputMode & ENABLE_LINE_INPUT) !== 0;
		const echo = (this.inputMode & ENABLE_ECHO_INPUT) !== 0;
		const processedInput = (this.inputMode & ENABLE_PROCESSED_INPUT) !== 0;

		// Ctrl+C handling
		if (ctrl && !alt && (key === 'c' || key === 'C')) {
			if (processedInput) {
				if (echo) this.writeText('^C\r\n');
				this.pendingLine = '';
				this.historyIndex = -1;
				this.pendingCtrlC = true;
				this.callbacks.onCtrlC?.();
				return true;
			}
			this.pushKeyEvent(0x43, 0x03, ctrlState);
			if (!lineMode) {
				this.readyLines.push('\x03');
				return true;
			}
			return false;
		}

		// Determine character code
		let charCode = 0;
		if (key === 'Enter') charCode = 0x0d;
		else if (key === 'Backspace') charCode = 0x08;
		else if (key === 'Tab') charCode = 0x09;
		else if (key === 'Escape') charCode = 0x1b;
		else if (key.length === 1 && !ctrl && !alt) charCode = key.charCodeAt(0);

		this.pushKeyEvent(vk, charCode, ctrlState);

		if (!lineMode) {
			if (charCode !== 0) {
				this.readyLines.push(String.fromCharCode(charCode));
				if (echo && charCode >= 0x20) {
					this.writeText(String.fromCharCode(charCode));
				}
			}
			return true;
		}

		// Line editing mode
		if (key === 'Enter') {
			if (echo) this.writeText('\r\n');
			const line = this.pendingLine;
			if (line.length > 0 && this.history[this.history.length - 1] !== line) {
				this.history.push(line);
				if (this.history.length > 200) this.history.shift();
			}
			this.historyIndex = -1;
			this.pendingLine = '';
			this.readyLines.push(line + '\r\n');
			return true;
		}

		if (key === 'Backspace') {
			if (this.pendingLine.length > 0) {
				this.pendingLine = this.pendingLine.slice(0, -1);
				if (echo) this.writeText('\b \b');
			}
			return false;
		}

		if (key === 'Escape') {
			if (this.pendingLine.length > 0) {
				this.replacePendingLineOnScreen('');
			}
			return false;
		}

		if (key === 'ArrowUp') {
			if (this.history.length === 0) return false;
			if (this.pendingLine.length === 0 && this.historyIndex === -1) {
				this.pendingLineStartX = this.cursorX;
				this.pendingLineStartY = this.cursorY;
			}
			if (this.historyIndex === -1) {
				this.historyIndex = this.history.length - 1;
			} else if (this.historyIndex > 0) {
				this.historyIndex--;
			}
			this.replacePendingLineOnScreen(this.history[this.historyIndex] ?? '');
			return false;
		}

		if (key === 'ArrowDown') {
			if (this.historyIndex === -1) return false;
			if (this.historyIndex < this.history.length - 1) {
				this.historyIndex++;
				this.replacePendingLineOnScreen(this.history[this.historyIndex] ?? '');
			} else {
				this.historyIndex = -1;
				this.replacePendingLineOnScreen('');
			}
			return false;
		}

		if (charCode >= 0x20 || charCode === 0x09) {
			if (this.pendingLine.length === 0) {
				this.pendingLineStartX = this.cursorX;
				this.pendingLineStartY = this.cursorY;
			}
			const ch = String.fromCharCode(charCode);
			this.pendingLine += ch;
			if (echo) this.writeText(ch);
		}
		return false;
	}

	hasReadyInput(): boolean {
		return this.partialLineRemainder.length > 0 || this.readyLines.length > 0 || this.pendingCtrlC;
	}

	consumeCtrlC(): boolean {
		if (!this.pendingCtrlC) return false;
		this.pendingCtrlC = false;
		return true;
	}

	/**
	 * Read up to maxChars from the completed line/raw input queue.
	 * Returns null if no input is ready (caller should yield and wait).
	 */
	readChars(maxChars: number): string | null {
		const limit = Math.max(1, maxChars | 0);
		if (this.partialLineRemainder.length > 0) {
			const take = this.partialLineRemainder.slice(0, limit);
			this.partialLineRemainder = this.partialLineRemainder.slice(limit);
			return take;
		}
		if (this.readyLines.length === 0) {
			return null;
		}
		const line = this.readyLines.shift()!;
		if (line.length <= limit) {
			return line;
		}
		this.partialLineRemainder = line.slice(limit);
		return line.slice(0, limit);
	}

	readInputRecords(maxCount: number, peek: boolean): ConhostInputRecord[] {
		const n = Math.min(Math.max(0, maxCount | 0), this.inputEvents.length);
		if (n === 0) return [];
		if (peek) {
			return this.inputEvents.slice(0, n);
		}
		return this.inputEvents.splice(0, n);
	}
}
