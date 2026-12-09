// Fast native JS GNU nano 8.2 terminal text editor for vibeOS.

import { ANSI, DiffRenderer, InputParser, type EditorIO, type KeyEvent } from './screen';
import { TextBuffer, visualColOf, charIdxOfVisualCol } from './buffer';
import { detectSyntax, renderLineSlice, type SyntaxLang } from './syntax';

const NANO_VERSION = '8.2';
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

interface NanoOptions {
	filename: string | null;
	startLine: number;
	startCol: number;
	lineNumbers: boolean;
	viewOnly: boolean;
	mouse: boolean;
	tabSize: number;
	autoIndent: boolean;
	showHelp: boolean;
	showVersion: boolean;
}

type PromptMode =
	| null
	| { kind: 'write'; input: string; exitAfter: boolean }
	| { kind: 'read'; input: string }
	| { kind: 'search'; input: string }
	| { kind: 'replace-find'; input: string }
	| { kind: 'replace-with'; find: string; input: string }
	| { kind: 'replace-confirm'; find: string; replace: string; row: number; col: number; count: number }
	| { kind: 'goto'; input: string }
	| { kind: 'save-confirm' }
	| { kind: 'help'; scroll: number };

const HELP_LINES: readonly string[] = [
	'Main nano help text',
	'',
	'The nano editor is designed to emulate the functionality and ease-of-use',
	'of the UW Pico text editor.',
	'',
	'The following function keys are available in the main editor window:',
	'',
	'^G          Display this help text',
	'^X          Close the current buffer / Exit from nano',
	'^O          Write the current buffer (or the marked region) to disk',
	'^R          Insert another file into current buffer',
	'^W          Search forward for a string',
	'M-W         Repeat the last search',
	'^\\          Replace a string',
	'^K          Cut current line into cutbuffer',
	'^U          Paste the contents of cutbuffer at current cursor position',
	'M-6         Copy current line into cutbuffer',
	'^C          Display the position of the cursor',
	'^_          Go to line and column number',
	'^A / Home   Go to beginning of current line',
	'^E / End    Go to end of current line',
	'^Y / PgUp   Scroll up one screen',
	'^V / PgDn   Scroll down one screen',
	'M-U         Undo the last operation',
	'M-E         Redo the last undone operation',
	'^L          Refresh (redraw) the current screen',
	'',
	'Press ^X or Escape to close help.',
];

function parseArgs(argv: readonly string[]): NanoOptions | { error: string } {
	const opts: NanoOptions = {
		filename: null,
		startLine: 1,
		startCol: 1,
		lineNumbers: false,
		viewOnly: false,
		mouse: false,
		tabSize: 8,
		autoIndent: false,
		showHelp: false,
		showVersion: false,
	};

	let endOfOpts = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!endOfOpts && arg === '--') {
			endOfOpts = true;
			continue;
		}
		if (!endOfOpts && arg.startsWith('+') && arg.length > 1) {
			const spec = arg.slice(1).split(',');
			const ln = parseInt(spec[0], 10);
			const col = spec.length > 1 ? parseInt(spec[1], 10) : 1;
			if (!Number.isNaN(ln) && ln >= 1) opts.startLine = ln;
			if (!Number.isNaN(col) && col >= 1) opts.startCol = col;
			continue;
		}
		if (!endOfOpts && arg.startsWith('--')) {
			if (arg === '--help') { opts.showHelp = true; continue; }
			if (arg === '--version') { opts.showVersion = true; continue; }
			if (arg === '--linenumbers') { opts.lineNumbers = true; continue; }
			if (arg === '--view') { opts.viewOnly = true; continue; }
			if (arg === '--mouse') { opts.mouse = true; continue; }
			if (arg === '--autoindent') { opts.autoIndent = true; continue; }
			if (arg.startsWith('--tabsize=')) {
				const n = parseInt(arg.slice(10), 10);
				if (Number.isNaN(n) || n < 1 || n > 32) return { error: `nano: Requested tab size "${arg.slice(10)}" is invalid\n` };
				opts.tabSize = n;
				continue;
			}
			if (arg === '--tabsize') {
				const val = argv[++i];
				const n = parseInt(val ?? '', 10);
				if (Number.isNaN(n) || n < 1 || n > 32) return { error: `nano: Requested tab size "${val ?? ''}" is invalid\n` };
				opts.tabSize = n;
				continue;
			}
			return { error: `nano: unrecognized option '${arg}'\n` };
		}
		if (!endOfOpts && arg.startsWith('-') && arg.length > 1) {
			for (let j = 1; j < arg.length; j++) {
				const flag = arg[j];
				if (flag === 'h') opts.showHelp = true;
				else if (flag === 'V') opts.showVersion = true;
				else if (flag === 'l') opts.lineNumbers = true;
				else if (flag === 'v') opts.viewOnly = true;
				else if (flag === 'm') opts.mouse = true;
				else if (flag === 'i') opts.autoIndent = true;
				else if (flag === 'T') {
					const rest = arg.slice(j + 1) || argv[++i] || '';
					const n = parseInt(rest, 10);
					if (Number.isNaN(n) || n < 1 || n > 32) return { error: `nano: Requested tab size "${rest}" is invalid\n` };
					opts.tabSize = n;
					break;
				} else {
					return { error: `nano: invalid option -- '${flag}'\n` };
				}
			}
			continue;
		}
		if (opts.filename === null) opts.filename = arg;
	}
	return opts;
}

function nanoHelpText(): string {
	return [
		'Usage: nano [OPTIONS] [[+LINE[,COLUMN]] FILE]...',
		'',
		'Options:',
		'  -T, --tabsize=N     Make a tab this number of columns wide',
		'  -i, --autoindent    Automatically indent new lines',
		'  -l, --linenumbers   Show line numbers in front of the text',
		'  -m, --mouse         Enable the use of the mouse',
		'  -v, --view          View mode (read-only)',
		'  -V, --version       Print version information and exit',
		'  -h, --help          Show this help text and exit',
		'',
	].join('\n');
}

function nanoVersionText(): string {
	return ` GNU nano, version ${NANO_VERSION}\n (C) 2024 Free Software Foundation, Inc. (vibeOS JS port)\n`;
}

function formatShortcutRow(items: readonly [string, string][], cols: number): string {
	const count = items.length;
	const cellWidth = Math.max(8, Math.floor(cols / count));
	let out = '';
	for (let i = 0; i < count; i++) {
		const [key, label] = items[i];
		const maxLabel = Math.max(0, cellWidth - key.length - 1);
		const trimmed = label.length > maxLabel ? label.slice(0, maxLabel) : label;
		const pad = i < count - 1 ? ' '.repeat(Math.max(1, cellWidth - key.length - trimmed.length)) : '';
		out += ANSI.INVERSE + key + ANSI.RESET + ' ' + trimmed + pad;
	}
	return out;
}

export interface NanoSessionResult {
	status: number;
	renderer: DiffRenderer;
}

export async function runNano(argv: readonly string[], io: EditorIO): Promise<NanoSessionResult> {
	const parsed = parseArgs(argv);
	const renderer = new DiffRenderer();
	if ('error' in parsed) {
		await io.error(parsed.error);
		return { status: 1, renderer };
	}
	if (parsed.showHelp) {
		await io.write(nanoHelpText());
		return { status: 0, renderer };
	}
	if (parsed.showVersion) {
		await io.write(nanoVersionText());
		return { status: 0, renderer };
	}

	const buf = new TextBuffer();
	let filename: string | null = parsed.filename;
	let syntax: SyntaxLang | null = detectSyntax(filename);
	let statusMsg = '';

	if (filename !== null) {
		const resolved = io.resolvePath(filename);
		try {
			const st = await io.stat(resolved);
			if (st && st.isDirectory) {
				statusMsg = `"${filename}" is a directory`;
			} else if (st) {
				const bytes = await io.readFile(resolved);
				buf.load(textDecoder.decode(bytes));
				statusMsg = `Read ${buf.lineCount} line${buf.lineCount === 1 ? '' : 's'}`;
			} else {
				statusMsg = 'New File';
			}
		} catch (e) {
			statusMsg = `Error reading ${filename}: ${(e as Error).message}`;
		}
	}

	let row = Math.max(0, Math.min(buf.lineCount - 1, parsed.startLine - 1));
	let col = Math.max(0, Math.min(buf.line(row).length, parsed.startCol - 1));
	let topRow = 0;
	let leftCol = 0;
	let desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
	let cutBuffer: string[] = [];
	let lastActionWasCut = false;
	let lastSearch = '';
	let prompt: PromptMode = null;
	let running = true;
	let exitCode = 0;

	let { cols, rows } = await io.getWinSize();
	cols = Math.max(20, cols || 80);
	rows = Math.max(6, rows || 24);

	const parser = new InputParser();

	const viewportHeight = (): number => Math.max(1, rows - 4);
	const gutterWidth = (): number => {
		if (!parsed.lineNumbers) return 0;
		return Math.max(4, String(buf.lineCount).length + 1) + 1;
	};
	const textCols = (): number => Math.max(1, cols - gutterWidth());

	const ensureVisible = (): void => {
		const vh = viewportHeight();
		if (row < topRow) topRow = row;
		else if (row >= topRow + vh) topRow = row - vh + 1;

		const vCol = visualColOf(buf.line(row), col, parsed.tabSize);
		const tc = textCols();
		const margin = tc > 4 ? 2 : 0;
		if (vCol < leftCol) leftCol = Math.max(0, vCol - margin);
		else if (vCol >= leftCol + tc - (leftCol > 0 ? 1 : 0)) {
			leftCol = Math.max(0, vCol - tc + margin + 1);
		}
	};

	const findNext = (query: string, fromRow: number, fromCol: number): { row: number; col: number } | null => {
		if (!query) return null;
		const lower = query.toLowerCase();
		const n = buf.lineCount;
		for (let offset = 0; offset <= n; offset++) {
			const r = (fromRow + offset) % n;
			const lineLower = buf.line(r).toLowerCase();
			const start = offset === 0 ? fromCol : 0;
			const idx = lineLower.indexOf(lower, start);
			if (idx >= 0) return { row: r, col: idx };
		}
		return null;
	};

	const writeFileToDisk = async (targetName: string): Promise<boolean> => {
		try {
			const resolved = io.resolvePath(targetName);
			await io.writeFile(resolved, textEncoder.encode(buf.serialize()));
			filename = targetName;
			syntax = detectSyntax(filename);
			buf.markSaved();
			statusMsg = `Wrote ${buf.lineCount} line${buf.lineCount === 1 ? '' : 's'}`;
			return true;
		} catch (e) {
			statusMsg = `Error writing ${targetName}: ${(e as Error).message}`;
			return false;
		}
	};

	const buildFrame = (): { lines: string[]; curRow: number; curCol: number } => {
		ensureVisible();
		const frame: string[] = new Array(rows);

		// Row 0: Top header bar (inverted)
		const leftTitle = `  GNU nano ${NANO_VERSION}`;
		const centerTitle = filename ? filename : 'New Buffer';
		const rightTitle = parsed.viewOnly ? 'View  ' : buf.modified ? 'Modified  ' : '  ';
		const centerStart = Math.max(leftTitle.length + 1, Math.floor((cols - centerTitle.length) / 2));
		let header = leftTitle;
		if (header.length < centerStart) header += ' '.repeat(centerStart - header.length);
		header += centerTitle;
		const rightStart = Math.max(header.length + 1, cols - rightTitle.length);
		if (header.length < rightStart) header += ' '.repeat(rightStart - header.length);
		header += rightTitle;
		if (header.length > cols) header = header.slice(0, cols);
		else if (header.length < cols) header += ' '.repeat(cols - header.length);
		frame[0] = ANSI.INVERSE + header + ANSI.RESET;

		const vh = viewportHeight();

		if (prompt && prompt.kind === 'help') {
			for (let i = 0; i < vh; i++) {
				const h = HELP_LINES[prompt.scroll + i] ?? '';
				frame[1 + i] = h.length > cols ? h.slice(0, cols) : h;
			}
			frame[rows - 3] = '';
			frame[rows - 2] = formatShortcutRow([['^X', 'Close'], ['^Y', 'Prev Pg'], ['^V', 'Next Pg']], cols);
			frame[rows - 1] = '';
			return { lines: frame, curRow: 1, curCol: 0 };
		}

		const gw = gutterWidth();
		const tc = textCols();
		for (let i = 0; i < vh; i++) {
			const lineIdx = topRow + i;
			if (lineIdx >= buf.lineCount) {
				frame[1 + i] = '';
				continue;
			}
			let prefix = '';
			if (gw > 0) {
				prefix = ANSI.FG_BRIGHT_BLACK + String(lineIdx + 1).padStart(gw - 1, ' ') + ' ' + ANSI.RESET;
			}
			const rawLine = buf.line(lineIdx);
			const sliceStart = leftCol > 0 ? leftCol + 1 : 0;
			const sliceCols = leftCol > 0 ? Math.max(1, tc - 1) : tc;
			const rendered = renderLineSlice(rawLine, sliceStart, sliceCols, parsed.tabSize, syntax);
			let text = rendered.text;
			if (leftCol > 0) text = ANSI.INVERSE + '$' + ANSI.RESET + text;
			if (rendered.truncatedRight && sliceCols > 1) {
				// Replace rightmost indicator visually by appending $ if room
				text += ANSI.INVERSE + '$' + ANSI.RESET;
			}
			frame[1 + i] = prefix + text;
		}

		// Row rows - 3: Status / prompt bar
		let curRow = 1 + (row - topRow);
		let curCol = gw + Math.max(0, visualColOf(buf.line(row), col, parsed.tabSize) - leftCol);

		if (prompt) {
			let label = '';
			let inputVal = '';
			let isTextPrompt = false;
			if (prompt.kind === 'write') {
				label = 'File Name to Write: ';
				inputVal = prompt.input;
				isTextPrompt = true;
			} else if (prompt.kind === 'read') {
				label = 'File to insert [from ./]: ';
				inputVal = prompt.input;
				isTextPrompt = true;
			} else if (prompt.kind === 'search') {
				label = lastSearch ? `Search [${lastSearch}]: ` : 'Search: ';
				inputVal = prompt.input;
				isTextPrompt = true;
			} else if (prompt.kind === 'replace-find') {
				label = lastSearch ? `Search (to replace) [${lastSearch}]: ` : 'Search (to replace): ';
				inputVal = prompt.input;
				isTextPrompt = true;
			} else if (prompt.kind === 'replace-with') {
				label = `Replace with: `;
				inputVal = prompt.input;
				isTextPrompt = true;
			} else if (prompt.kind === 'replace-confirm') {
				label = 'Replace this instance? (Y/N/A/^C) ';
			} else if (prompt.kind === 'goto') {
				label = 'Enter line number, column number: ';
				inputVal = prompt.input;
				isTextPrompt = true;
			} else if (prompt.kind === 'save-confirm') {
				label = 'Save modified buffer? ';
			}

			const full = label + inputVal;
			const padLen = Math.max(0, cols - full.length);
			frame[rows - 3] = ANSI.INVERSE + (full.length > cols ? full.slice(0, cols) : full + ' '.repeat(padLen)) + ANSI.RESET;
			if (isTextPrompt) {
				curRow = rows - 3;
				curCol = Math.min(cols - 1, full.length);
			} else if (prompt.kind === 'save-confirm') {
				curRow = rows - 3;
				curCol = Math.min(cols - 1, label.length);
			}

			// Prompt shortcut rows
			if (prompt.kind === 'save-confirm') {
				frame[rows - 2] = formatShortcutRow([[' Y', 'Yes'], [' N', 'No'], ['^C', 'Cancel']], cols);
				frame[rows - 1] = '';
			} else if (prompt.kind === 'replace-confirm') {
				frame[rows - 2] = formatShortcutRow([[' Y', 'Yes'], [' N', 'No'], [' A', 'All'], ['^C', 'Cancel']], cols);
				frame[rows - 1] = '';
			} else {
				frame[rows - 2] = formatShortcutRow([['^G', 'Help'], ['^C', 'Cancel']], cols);
				frame[rows - 1] = '';
			}
		} else {
			if (statusMsg) {
				const msg = `[ ${statusMsg} ]`;
				const padLeft = Math.max(0, Math.floor((cols - msg.length) / 2));
				frame[rows - 3] = ' '.repeat(padLeft) + ANSI.INVERSE + msg.slice(0, cols) + ANSI.RESET;
			} else {
				frame[rows - 3] = '';
			}
			frame[rows - 2] = formatShortcutRow(
				[
					['^G', 'Help'],
					['^O', 'Write Out'],
					['^W', 'Where Is'],
					['^K', 'Cut'],
					['^C', 'Location'],
					['M-U', 'Undo'],
				],
				cols,
			);
			frame[rows - 1] = formatShortcutRow(
				[
					['^X', 'Exit'],
					['^R', 'Read File'],
					['^\\', 'Replace'],
					['^U', 'Paste'],
					['^_', 'Go To Line'],
					['M-E', 'Redo'],
				],
				cols,
			);
		}

		return { lines: frame, curRow, curCol };
	};

	const flushFrame = async (): Promise<void> => {
		const { lines, curRow, curCol } = buildFrame();
		const diff = renderer.render(lines, cols, rows, curRow, curCol, true);
		if (diff.length > 0) await io.write(diff);
	};

	const handlePromptKey = async (ev: KeyEvent): Promise<void> => {
		if (!prompt) return;

		if (prompt.kind === 'help') {
			if ((ev.ctrl && (ev.key === 'x' || ev.key === 'c')) || ev.key === 'Escape') {
				prompt = null;
			} else if (ev.key === 'Down' || ev.key === 'PageDown' || (ev.ctrl && ev.key === 'v')) {
				const step = ev.key === 'Down' ? 1 : viewportHeight();
				prompt.scroll = Math.min(Math.max(0, HELP_LINES.length - viewportHeight()), prompt.scroll + step);
			} else if (ev.key === 'Up' || ev.key === 'PageUp' || (ev.ctrl && ev.key === 'y')) {
				const step = ev.key === 'Up' ? 1 : viewportHeight();
				prompt.scroll = Math.max(0, prompt.scroll - step);
			}
			return;
		}

		if (ev.ctrl && ev.key === 'c' || ev.key === 'Escape') {
			prompt = null;
			statusMsg = 'Cancelled';
			return;
		}

		if (prompt.kind === 'save-confirm') {
			const k = ev.key.toLowerCase();
			if (k === 'n') {
				prompt = null;
				running = false;
			} else if (k === 'y') {
				prompt = { kind: 'write', input: filename ?? '', exitAfter: true };
			}
			return;
		}

		if (prompt.kind === 'replace-confirm') {
			const k = ev.key.toLowerCase();
			const { find, replace } = prompt;
			if (k === 'y') {
				buf.checkpoint(row, col, 'replace', false);
				const line = buf.line(prompt.row);
				buf.lines[prompt.row] = line.slice(0, prompt.col) + replace + line.slice(prompt.col + find.length);
				buf.modified = true;
				prompt.count++;
				const next = findNext(find, prompt.row, prompt.col + replace.length);
				if (next) {
					row = next.row;
					col = next.col;
					prompt.row = next.row;
					prompt.col = next.col;
				} else {
					statusMsg = `Replaced ${prompt.count} occurrence${prompt.count === 1 ? '' : 's'}`;
					prompt = null;
				}
			} else if (k === 'n') {
				const next = findNext(find, prompt.row, prompt.col + 1);
				if (next && !(next.row === prompt.row && next.col === prompt.col)) {
					row = next.row;
					col = next.col;
					prompt.row = next.row;
					prompt.col = next.col;
				} else {
					statusMsg = `Replaced ${prompt.count} occurrence${prompt.count === 1 ? '' : 's'}`;
					prompt = null;
				}
			} else if (k === 'a') {
				buf.checkpoint(row, col, 'replace-all', false);
				let replaced = prompt.count;
				const lowerFind = find.toLowerCase();
				for (let r = 0; r < buf.lineCount; r++) {
					let line = buf.lines[r];
					let pos = 0;
					let out = '';
					let changed = false;
					while (pos <= line.length) {
						const idx = line.toLowerCase().indexOf(lowerFind, pos);
						if (idx < 0) {
							out += line.slice(pos);
							break;
						}
						out += line.slice(pos, idx) + replace;
						pos = idx + find.length;
						replaced++;
						changed = true;
					}
					if (changed) buf.lines[r] = out;
				}
				if (replaced > 0) buf.modified = true;
				statusMsg = `Replaced ${replaced} occurrence${replaced === 1 ? '' : 's'}`;
				prompt = null;
			}
			return;
		}

		// Text-input prompts
		if (ev.key === 'Backspace') {
			prompt.input = prompt.input.slice(0, -1);
			return;
		}
		if (ev.key === 'Enter') {
			const val = prompt.input;
			const cur = prompt;
			prompt = null;

			if (cur.kind === 'write') {
				const target = val.trim() || filename;
				if (!target) {
					statusMsg = 'Cancelled';
					return;
				}
				const ok = await writeFileToDisk(target);
				if (ok && cur.exitAfter) running = false;
				return;
			}
			if (cur.kind === 'read') {
				if (!val.trim()) { statusMsg = 'Cancelled'; return; }
				try {
					const bytes = await io.readFile(io.resolvePath(val.trim()));
					const text = textDecoder.decode(bytes);
					buf.checkpoint(row, col, 'read-file', false);
					const next = buf.insertText(row, col, text);
					row = next.row;
					col = next.col;
					statusMsg = `Read ${text.split('\n').length} lines`;
				} catch (e) {
					statusMsg = `Error reading ${val.trim()}: ${(e as Error).message}`;
				}
				return;
			}
			if (cur.kind === 'search') {
				const q = val || lastSearch;
				if (!q) { statusMsg = 'Cancelled'; return; }
				lastSearch = q;
				const hit = findNext(q, row, col + 1);
				if (hit) {
					row = hit.row;
					col = hit.col;
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					statusMsg = '';
				} else {
					statusMsg = `"${q}" not found`;
				}
				return;
			}
			if (cur.kind === 'replace-find') {
				const q = val || lastSearch;
				if (!q) { statusMsg = 'Cancelled'; return; }
				lastSearch = q;
				prompt = { kind: 'replace-with', find: q, input: '' };
				return;
			}
			if (cur.kind === 'replace-with') {
				const hit = findNext(cur.find, row, col);
				if (hit) {
					row = hit.row;
					col = hit.col;
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					prompt = { kind: 'replace-confirm', find: cur.find, replace: val, row: hit.row, col: hit.col, count: 0 };
				} else {
					statusMsg = `"${cur.find}" not found`;
				}
				return;
			}
			if (cur.kind === 'goto') {
				const parts = val.trim().split(/[\s,]+/);
				const targetLine = parseInt(parts[0] ?? '', 10);
				const targetCol = parts.length > 1 ? parseInt(parts[1], 10) : 1;
				if (Number.isNaN(targetLine)) {
					statusMsg = 'Invalid line or column number';
					return;
				}
				row = Math.max(0, Math.min(buf.lineCount - 1, targetLine - 1));
				col = Math.max(0, Math.min(buf.line(row).length, (Number.isNaN(targetCol) ? 1 : targetCol) - 1));
				desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				statusMsg = '';
				return;
			}
			return;
		}
		if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
			prompt.input += ev.key;
		}
	};

	const handleKey = async (ev: KeyEvent): Promise<void> => {
		if (prompt) {
			await handlePromptKey(ev);
			return;
		}

		statusMsg = '';

		// Mouse events (when -m enabled)
		if (ev.key === 'Mouse' && ev.mouse) {
			if (ev.mouse.release) return;
			const btn = ev.mouse.button;
			if (btn === 64) {
				// Wheel up
				topRow = Math.max(0, topRow - 3);
				row = Math.max(0, row - 3);
				col = charIdxOfVisualCol(buf.line(row), desiredVisualCol, parsed.tabSize);
			} else if (btn === 65) {
				// Wheel down
				row = Math.min(buf.lineCount - 1, row + 3);
				col = charIdxOfVisualCol(buf.line(row), desiredVisualCol, parsed.tabSize);
			} else if ((btn & 3) === 0) {
				// Left click in viewport
				const vRow = ev.mouse.row - 1;
				if (vRow >= 0 && vRow < viewportHeight()) {
					row = Math.max(0, Math.min(buf.lineCount - 1, topRow + vRow));
					const clickCol = Math.max(0, ev.mouse.col - gutterWidth() + leftCol);
					col = charIdxOfVisualCol(buf.line(row), clickCol, parsed.tabSize);
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				}
			}
			lastActionWasCut = false;
			return;
		}

		// Control commands
		if (ev.ctrl && !ev.alt) {
			switch (ev.key) {
				case 'x': {
					if (buf.modified && !parsed.viewOnly) {
						prompt = { kind: 'save-confirm' };
					} else {
						running = false;
					}
					return;
				}
				case 'o': {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					prompt = { kind: 'write', input: filename ?? '', exitAfter: false };
					return;
				}
				case 'r': {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					prompt = { kind: 'read', input: '' };
					return;
				}
				case 'w': {
					prompt = { kind: 'search', input: '' };
					return;
				}
				case '\\': {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					prompt = { kind: 'replace-find', input: '' };
					return;
				}
				case 'g': {
					prompt = { kind: 'help', scroll: 0 };
					return;
				}
				case '_': {
					prompt = { kind: 'goto', input: '' };
					return;
				}
				case 'c': {
					const { offset, total } = buf.charOffset(row, col);
					const linePct = Math.round(((row + 1) / buf.lineCount) * 100);
					const vCol = visualColOf(buf.line(row), col, parsed.tabSize) + 1;
					const maxVCol = visualColOf(buf.line(row), buf.line(row).length, parsed.tabSize) + 1;
					const charPct = total > 0 ? Math.round((offset / total) * 100) : 0;
					statusMsg = `line ${row + 1}/${buf.lineCount} (${linePct}%), col ${vCol}/${maxVCol}, char ${offset}/${total} (${charPct}%)`;
					return;
				}
				case 'a': {
					col = 0;
					desiredVisualCol = 0;
					lastActionWasCut = false;
					return;
				}
				case 'e': {
					col = buf.line(row).length;
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					lastActionWasCut = false;
					return;
				}
				case 'k': {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					buf.checkpoint(row, col, 'cut', false);
					const cutLine = buf.deleteLine(row);
					if (lastActionWasCut) cutBuffer.push(cutLine);
					else cutBuffer = [cutLine];
					lastActionWasCut = true;
					row = Math.min(row, buf.lineCount - 1);
					col = 0;
					desiredVisualCol = 0;
					return;
				}
				case 'u': {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					if (cutBuffer.length === 0) return;
					buf.checkpoint(row, col, 'paste', false);
					buf.lines.splice(row, 0, ...cutBuffer);
					buf.modified = true;
					row += cutBuffer.length;
					if (row >= buf.lineCount) row = buf.lineCount - 1;
					col = 0;
					desiredVisualCol = 0;
					lastActionWasCut = false;
					return;
				}
				case 'y': {
					const step = Math.max(1, viewportHeight() - 2);
					row = Math.max(0, row - step);
					topRow = Math.max(0, topRow - step);
					col = charIdxOfVisualCol(buf.line(row), desiredVisualCol, parsed.tabSize);
					lastActionWasCut = false;
					return;
				}
				case 'v': {
					const step = Math.max(1, viewportHeight() - 2);
					row = Math.min(buf.lineCount - 1, row + step);
					topRow = Math.min(Math.max(0, buf.lineCount - viewportHeight()), topRow + step);
					col = charIdxOfVisualCol(buf.line(row), desiredVisualCol, parsed.tabSize);
					lastActionWasCut = false;
					return;
				}
				case 'd': {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					buf.checkpoint(row, col, 'delete', true);
					const res = buf.deleteForward(row, col);
					row = res.row;
					col = res.col;
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					lastActionWasCut = false;
					return;
				}
				case 'l': {
					renderer.invalidate();
					return;
				}
				case 'Right': {
					const line = buf.line(row);
					let c = col;
					while (c < line.length && !/\s/.test(line[c])) c++;
					while (c < line.length && /\s/.test(line[c])) c++;
					if (c >= line.length && row + 1 < buf.lineCount) { row++; col = 0; }
					else col = c;
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					lastActionWasCut = false;
					return;
				}
				case 'Left': {
					if (col === 0 && row > 0) { row--; col = buf.line(row).length; }
					else {
						const line = buf.line(row);
						let c = col;
						while (c > 0 && /\s/.test(line[c - 1])) c--;
						while (c > 0 && !/\s/.test(line[c - 1])) c--;
						col = c;
					}
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					lastActionWasCut = false;
					return;
				}
				case 'Home': {
					row = 0;
					col = 0;
					desiredVisualCol = 0;
					lastActionWasCut = false;
					return;
				}
				case 'End': {
					row = buf.lineCount - 1;
					col = buf.line(row).length;
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					lastActionWasCut = false;
					return;
				}
			}
			return;
		}

		// Alt / Meta commands
		if (ev.alt && !ev.ctrl) {
			switch (ev.key) {
				case 'u': {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					const pos = buf.undo(row, col);
					if (pos) {
						row = Math.min(pos.row, buf.lineCount - 1);
						col = Math.min(pos.col, buf.line(row).length);
						desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
						statusMsg = 'Undid last action';
					} else {
						statusMsg = 'Nothing to undo';
					}
					lastActionWasCut = false;
					return;
				}
				case 'e': {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					const pos = buf.redo(row, col);
					if (pos) {
						row = Math.min(pos.row, buf.lineCount - 1);
						col = Math.min(pos.col, buf.line(row).length);
						desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
						statusMsg = 'Redid last action';
					} else {
						statusMsg = 'Nothing to redo';
					}
					lastActionWasCut = false;
					return;
				}
				case 'w': {
					if (!lastSearch) { statusMsg = 'No current search pattern'; return; }
					const hit = findNext(lastSearch, row, col + 1);
					if (hit) {
						row = hit.row;
						col = hit.col;
						desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					} else {
						statusMsg = `"${lastSearch}" not found`;
					}
					return;
				}
				case '6': {
					cutBuffer = [buf.line(row)];
					lastActionWasCut = false;
					statusMsg = 'Copied 1 line';
					return;
				}
				case '\\': {
					row = 0;
					col = 0;
					desiredVisualCol = 0;
					return;
				}
				case '/': {
					row = buf.lineCount - 1;
					col = buf.line(row).length;
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
					return;
				}
			}
			return;
		}

		// Navigation keys
		lastActionWasCut = false;
		switch (ev.key) {
			case 'Up':
				if (row > 0) {
					row--;
					col = charIdxOfVisualCol(buf.line(row), desiredVisualCol, parsed.tabSize);
				}
				buf.breakUndoCoalesce();
				return;
			case 'Down':
				if (row + 1 < buf.lineCount) {
					row++;
					col = charIdxOfVisualCol(buf.line(row), desiredVisualCol, parsed.tabSize);
				}
				buf.breakUndoCoalesce();
				return;
			case 'Left':
				if (col > 0) col--;
				else if (row > 0) { row--; col = buf.line(row).length; }
				desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				buf.breakUndoCoalesce();
				return;
			case 'Right':
				if (col < buf.line(row).length) col++;
				else if (row + 1 < buf.lineCount) { row++; col = 0; }
				desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				buf.breakUndoCoalesce();
				return;
			case 'Home':
				col = 0;
				desiredVisualCol = 0;
				buf.breakUndoCoalesce();
				return;
			case 'End':
				col = buf.line(row).length;
				desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				buf.breakUndoCoalesce();
				return;
			case 'PageUp': {
				const step = Math.max(1, viewportHeight() - 2);
				row = Math.max(0, row - step);
				topRow = Math.max(0, topRow - step);
				col = charIdxOfVisualCol(buf.line(row), desiredVisualCol, parsed.tabSize);
				buf.breakUndoCoalesce();
				return;
			}
			case 'PageDown': {
				const step = Math.max(1, viewportHeight() - 2);
				row = Math.min(buf.lineCount - 1, row + step);
				topRow = Math.min(Math.max(0, buf.lineCount - viewportHeight()), topRow + step);
				col = charIdxOfVisualCol(buf.line(row), desiredVisualCol, parsed.tabSize);
				buf.breakUndoCoalesce();
				return;
			}
			case 'Enter': {
				if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
				buf.checkpoint(row, col, 'newline', false);
				const next = buf.insertNewline(row, col, parsed.autoIndent);
				row = next.row;
				col = next.col;
				desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				return;
			}
			case 'Backspace': {
				if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
				buf.checkpoint(row, col, 'backspace', true);
				const next = buf.deleteBackward(row, col);
				row = next.row;
				col = next.col;
				desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				return;
			}
			case 'Delete': {
				if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
				buf.checkpoint(row, col, 'delete', true);
				const next = buf.deleteForward(row, col);
				row = next.row;
				col = next.col;
				desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				return;
			}
			case 'Tab': {
				if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
				buf.checkpoint(row, col, 'insert-char', true);
				const next = buf.insertText(row, col, '\t');
				row = next.row;
				col = next.col;
				desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				return;
			}
			default: {
				if (ev.key.length === 1) {
					if (parsed.viewOnly) { statusMsg = 'Key is invalid in view mode'; return; }
					buf.checkpoint(row, col, 'insert-char', true);
					const next = buf.insertText(row, col, ev.key);
					row = next.row;
					col = next.col;
					desiredVisualCol = visualColOf(buf.line(row), col, parsed.tabSize);
				}
			}
		}
	};

	const stopResize = io.onResize(() => {
		void io.getWinSize().then(sz => {
			cols = Math.max(20, sz.cols || 80);
			rows = Math.max(6, sz.rows || 24);
			renderer.invalidate();
			if (running) void flushFrame();
		}).catch(() => {});
	});

	await io.setRawMode(true);
	try {
		await io.write(renderer.enter(parsed.mouse));
		await flushFrame();

		while (running && !io.signal.aborted) {
			const chunk = await io.read();
			if (chunk === null) break;
			if (chunk.length === 0) continue;

			// Coalesce all key events in this chunk before rendering a single diff frame
			const events = parser.parse(chunk);
			for (let i = 0; i < events.length && running; i++) {
				await handleKey(events[i]);
			}
			if (running) await flushFrame();
		}
	} finally {
		stopResize();
		try { await io.write(renderer.leave()); } catch { /* ignore on exit */ }
		try { await io.setRawMode(false); } catch { /* ignore on exit */ }
	}

	return { status: exitCode, renderer };
}
