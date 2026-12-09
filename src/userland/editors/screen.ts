// Fast terminal screen diff renderer, ANSI escape helpers, and key input parser
// for vibeOS native JS terminal editors (nano, vi, vim, view).

export const ANSI = {
	ALT_ON: '\x1b[?1049h',
	ALT_OFF: '\x1b[?1049l',
	MOUSE_ON: '\x1b[?1000h\x1b[?1006h',
	MOUSE_OFF: '\x1b[?1006l\x1b[?1000l',
	HIDE_CURSOR: '\x1b[?25l',
	SHOW_CURSOR: '\x1b[?25h',
	CLEAR_SCREEN: '\x1b[2J',
	CLEAR_EOL: '\x1b[K',
	HOME: '\x1b[H',
	RESET: '\x1b[0m',
	INVERSE: '\x1b[7m',
	BOLD: '\x1b[1m',
	DIM: '\x1b[2m',
	FG_BLUE: '\x1b[34m',
	FG_CYAN: '\x1b[36m',
	FG_GREEN: '\x1b[32m',
	FG_YELLOW: '\x1b[33m',
	FG_MAGENTA: '\x1b[35m',
	FG_RED: '\x1b[31m',
	FG_BRIGHT_BLACK: '\x1b[90m',
	FG_WHITE: '\x1b[37m',
	BG_RED_FG_WHITE: '\x1b[41;97m',
	BG_BLUE_FG_WHITE: '\x1b[44;97m',
	BG_YELLOW_FG_BLACK: '\x1b[43;30m',
	SYNC_BEGIN: '\x1b[?2026h',
	SYNC_END: '\x1b[?2026l',
} as const;

// Precomputed 1-based cursor row move prefixes for rows 0..127 to avoid
// template string allocation on common terminal sizes.
const ROW_HOME_CACHE: string[] = [];
for (let r = 0; r < 128; r++) ROW_HOME_CACHE[r] = `\x1b[${r + 1};1H`;

export function moveToRow(row: number): string {
	return row >= 0 && row < ROW_HOME_CACHE.length ? ROW_HOME_CACHE[row] : `\x1b[${row + 1};1H`;
}

export function moveTo(row: number, col: number): string {
	return `\x1b[${row + 1};${col + 1}H`;
}

export interface KeyEvent {
	key: string;
	ctrl: boolean;
	alt: boolean;
	shift: boolean;
	mouse?: {
		button: number;
		col: number;
		row: number;
		release: boolean;
	};
}

export interface FileStatInfo {
	isFile: boolean;
	isDirectory: boolean;
	size: number;
}

export interface EditorIO {
	cwd: string;
	env: Record<string, string>;
	signal: AbortSignal;
	isatty(): Promise<boolean>;
	setRawMode(raw: boolean): Promise<void>;
	getWinSize(): Promise<{ cols: number; rows: number }>;
	onResize(callback: () => void): () => void;
	read(): Promise<Uint8Array | null>;
	write(data: string | Uint8Array): Promise<void>;
	error(data: string | Uint8Array): Promise<void>;
	readFile(path: string): Promise<Uint8Array>;
	writeFile(path: string, data: Uint8Array): Promise<void>;
	stat(path: string): Promise<FileStatInfo | null>;
	resolvePath(path: string): string;
	exec?(cmd: string): Promise<{ output: string; status: number }>;
}

export interface RenderStats {
	dirtyLines: number;
	bytesWritten: number;
	totalFrames: number;
}

export class DiffRenderer {
	private prevRows: string[] = [];
	private lastCols = 0;
	private lastRows = 0;
	private mouseEnabled = false;
	private entered = false;
	public stats: RenderStats = { dirtyLines: 0, bytesWritten: 0, totalFrames: 0 };

	enter(enableMouse = false): string {
		this.entered = true;
		this.mouseEnabled = enableMouse;
		this.prevRows = [];
		this.lastCols = 0;
		this.lastRows = 0;
		return ANSI.ALT_ON + (enableMouse ? ANSI.MOUSE_ON : '') + ANSI.HIDE_CURSOR + ANSI.CLEAR_SCREEN + ANSI.HOME;
	}

	leave(): string {
		if (!this.entered) return '';
		this.entered = false;
		const mouseOff = this.mouseEnabled ? ANSI.MOUSE_OFF : '';
		this.mouseEnabled = false;
		this.prevRows = [];
		return ANSI.RESET + mouseOff + ANSI.SHOW_CURSOR + ANSI.ALT_OFF;
	}

	invalidate(): void {
		this.prevRows = [];
	}

	render(rows: readonly string[], cols: number, height: number, cursorRow: number, cursorCol: number, showCursor = true): string {
		const resized = cols !== this.lastCols || height !== this.lastRows;
		if (resized) {
			this.prevRows = [];
			this.lastCols = cols;
			this.lastRows = height;
		}

		let out = ANSI.HIDE_CURSOR;
		if (resized) out += ANSI.CLEAR_SCREEN;

		let dirty = 0;
		const count = Math.min(rows.length, height);
		for (let r = 0; r < count; r++) {
			const next = rows[r];
			if (this.prevRows[r] !== next) {
				out += moveToRow(r) + next + ANSI.RESET + ANSI.CLEAR_EOL;
				this.prevRows[r] = next;
				dirty++;
			}
		}
		for (let r = count; r < height; r++) {
			if (this.prevRows[r] !== '') {
				out += moveToRow(r) + ANSI.RESET + ANSI.CLEAR_EOL;
				this.prevRows[r] = '';
				dirty++;
			}
		}

		const clampedRow = Math.max(0, Math.min(height - 1, cursorRow));
		const clampedCol = Math.max(0, Math.min(cols - 1, cursorCol));
		out += moveTo(clampedRow, clampedCol);
		if (showCursor) out += ANSI.SHOW_CURSOR;

		this.stats.dirtyLines = dirty;
		this.stats.bytesWritten = out.length;
		this.stats.totalFrames++;
		return out;
	}
}

const textDecoder = new TextDecoder('utf-8', { fatal: false });

function decodeModifier(mod: number): { shift: boolean; alt: boolean; ctrl: boolean } {
	const m = Math.max(0, mod - 1);
	return {
		shift: (m & 1) !== 0,
		alt: (m & 2) !== 0,
		ctrl: (m & 4) !== 0,
	};
}

// Parses raw terminal input bytes into coalesced KeyEvents in a single pass.
export class InputParser {
	private carry: number[] = [];

	parse(chunk: Uint8Array): KeyEvent[] {
		let bytes: Uint8Array;
		if (this.carry.length > 0) {
			bytes = new Uint8Array(this.carry.length + chunk.length);
			bytes.set(this.carry, 0);
			bytes.set(chunk, this.carry.length);
			this.carry.length = 0;
		} else {
			bytes = chunk;
		}

		const events: KeyEvent[] = [];
		const len = bytes.length;
		let i = 0;

		while (i < len) {
			const b = bytes[i];

			if (b === 0x1b) {
				// Standalone Escape
				if (i + 1 >= len) {
					events.push({ key: 'Escape', ctrl: false, alt: false, shift: false });
					i++;
					continue;
				}
				const next = bytes[i + 1];

				// CSI sequence: ESC [
				if (next === 0x5b) {
					let j = i + 2;
					// SGR mouse: ESC [ < Cb ; Cx ; Cy M/m
					if (j < len && bytes[j] === 0x3c) {
						j++;
						const start = j;
						while (j < len && bytes[j] !== 0x4d && bytes[j] !== 0x6d) j++;
						if (j >= len) {
							for (let k = i; k < len; k++) this.carry.push(bytes[k]);
							break;
						}
						const params = textDecoder.decode(bytes.subarray(start, j)).split(';');
						const release = bytes[j] === 0x6d;
						const button = Number(params[0] ?? 0);
						const col = Math.max(0, Number(params[1] ?? 1) - 1);
						const row = Math.max(0, Number(params[2] ?? 1) - 1);
						events.push({
							key: 'Mouse',
							ctrl: (button & 16) !== 0,
							alt: (button & 8) !== 0,
							shift: (button & 4) !== 0,
							mouse: { button, col, row, release },
						});
						i = j + 1;
						continue;
					}

					while (j < len && bytes[j] >= 0x20 && bytes[j] <= 0x3f) j++;
					if (j >= len) {
						for (let k = i; k < len; k++) this.carry.push(bytes[k]);
						break;
					}
					const finalByte = bytes[j];
					const paramStr = textDecoder.decode(bytes.subarray(i + 2, j));
					const parts = paramStr ? paramStr.split(';') : [];
					const p1 = parts.length > 0 ? Number(parts[0]) : 0;
					const p2 = parts.length > 1 ? Number(parts[1]) : 1;
					const mod = decodeModifier(p2);

					const ev = mapCsiKey(finalByte, p1, mod);
					if (ev) events.push(ev);
					i = j + 1;
					continue;
				}

				// SS3 sequence: ESC O <final>
				if (next === 0x4f) {
					if (i + 2 >= len) {
						for (let k = i; k < len; k++) this.carry.push(bytes[k]);
						break;
					}
					const code = bytes[i + 2];
					const ev = mapSs3Key(code);
					if (ev) events.push(ev);
					i += 3;
					continue;
				}

				// Alt + Escape
				if (next === 0x1b) {
					events.push({ key: 'Escape', ctrl: false, alt: false, shift: false });
					i++;
					continue;
				}

				// Alt + ASCII / Ctrl
				if (next >= 0x01 && next <= 0x1a) {
					const ch = String.fromCharCode(next + 96);
					events.push({ key: ch, ctrl: true, alt: true, shift: false });
					i += 2;
					continue;
				}
				if (next >= 0x20 && next <= 0x7e) {
					const ch = String.fromCharCode(next);
					events.push({
						key: ch.length === 1 && ch >= 'A' && ch <= 'Z' ? ch.toLowerCase() : ch,
						ctrl: false,
						alt: true,
						shift: ch >= 'A' && ch <= 'Z',
					});
					i += 2;
					continue;
				}
				events.push({ key: 'Escape', ctrl: false, alt: false, shift: false });
				i++;
				continue;
			}

			// Enter / CR / LF
			if (b === 0x0d || b === 0x0a) {
				events.push({ key: 'Enter', ctrl: false, alt: false, shift: false });
				i++;
				continue;
			}
			// Tab
			if (b === 0x09) {
				events.push({ key: 'Tab', ctrl: false, alt: false, shift: false });
				i++;
				continue;
			}
			// Backspace (DEL 0x7f or BS 0x08)
			if (b === 0x7f || b === 0x08) {
				events.push({ key: 'Backspace', ctrl: false, alt: false, shift: false });
				i++;
				continue;
			}
			// Ctrl+Space / NUL
			if (b === 0x00) {
				events.push({ key: ' ', ctrl: true, alt: false, shift: false });
				i++;
				continue;
			}
			// Ctrl+\ (0x1c), Ctrl+] (0x1d), Ctrl+^ (0x1e), Ctrl+_ (0x1f)
			if (b === 0x1c) {
				events.push({ key: '\\', ctrl: true, alt: false, shift: false });
				i++;
				continue;
			}
			if (b === 0x1d) {
				events.push({ key: ']', ctrl: true, alt: false, shift: false });
				i++;
				continue;
			}
			if (b === 0x1e) {
				events.push({ key: '^', ctrl: true, alt: false, shift: false });
				i++;
				continue;
			}
			if (b === 0x1f) {
				events.push({ key: '_', ctrl: true, alt: false, shift: false });
				i++;
				continue;
			}
			// Ctrl+A .. Ctrl+Z (0x01 .. 0x1a)
			if (b >= 0x01 && b <= 0x1a) {
				const ch = String.fromCharCode(b + 96);
				events.push({ key: ch, ctrl: true, alt: false, shift: false });
				i++;
				continue;
			}
			// Printable ASCII
			if (b >= 0x20 && b < 0x7f) {
				events.push({
					key: String.fromCharCode(b),
					ctrl: false,
					alt: false,
					shift: b >= 0x41 && b <= 0x5a,
				});
				i++;
				continue;
			}
			// UTF-8 multibyte sequence
			const seqLen = b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
			if (i + seqLen > len) {
				for (let k = i; k < len; k++) this.carry.push(bytes[k]);
				break;
			}
			const ch = textDecoder.decode(bytes.subarray(i, i + seqLen));
			events.push({ key: ch, ctrl: false, alt: false, shift: false });
			i += seqLen;
		}

		return events;
	}
}

function mapCsiKey(
	finalByte: number,
	p1: number,
	mod: { shift: boolean; alt: boolean; ctrl: boolean },
): KeyEvent | null {
	switch (finalByte) {
		case 0x41: return { key: 'Up', ...mod };
		case 0x42: return { key: 'Down', ...mod };
		case 0x43: return { key: 'Right', ...mod };
		case 0x44: return { key: 'Left', ...mod };
		case 0x46: return { key: 'End', ...mod };
		case 0x48: return { key: 'Home', ...mod };
		case 0x5a: return { key: 'Tab', ctrl: mod.ctrl, alt: mod.alt, shift: true };
		case 0x7e: {
			switch (p1) {
				case 1: case 7: return { key: 'Home', ...mod };
				case 2: return { key: 'Insert', ...mod };
				case 3: return { key: 'Delete', ...mod };
				case 4: case 8: return { key: 'End', ...mod };
				case 5: return { key: 'PageUp', ...mod };
				case 6: return { key: 'PageDown', ...mod };
				default: return null;
			}
		}
		default: return null;
	}
}

function mapSs3Key(code: number): KeyEvent | null {
	switch (code) {
		case 0x41: return { key: 'Up', ctrl: false, alt: false, shift: false };
		case 0x42: return { key: 'Down', ctrl: false, alt: false, shift: false };
		case 0x43: return { key: 'Right', ctrl: false, alt: false, shift: false };
		case 0x44: return { key: 'Left', ctrl: false, alt: false, shift: false };
		case 0x46: return { key: 'End', ctrl: false, alt: false, shift: false };
		case 0x48: return { key: 'Home', ctrl: false, alt: false, shift: false };
		default: return null;
	}
}
