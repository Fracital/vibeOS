// Fast native JS Vi / Vim / View modal terminal editor for vibeOS.

import { ANSI, DiffRenderer, InputParser, type EditorIO, type KeyEvent } from './screen';
import { TextBuffer, visualColOf, charIdxOfVisualCol } from './buffer';
import { detectSyntax, renderLineSlice, type SelectionRange, type SyntaxLang } from './syntax';

export type ViVariant = 'vi' | 'vim' | 'view';

type ViMode = 'NORMAL' | 'INSERT' | 'VISUAL' | 'VISUAL_LINE' | 'COMMAND' | 'SEARCH_FWD' | 'SEARCH_BWD';

interface ViOptions {
	filename: string | null;
	startLine: number | null;
	startSearch: string | null;
	initCmds: string[];
	readOnly: boolean;
	showHelp: boolean;
	showVersion: boolean;
}

interface Register {
	text: string;
	linewise: boolean;
}

interface LastFind {
	kind: 'f' | 'F' | 't' | 'T';
	ch: string;
}

interface DotRecord {
	events: KeyEvent[];
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

function parseArgs(argv: readonly string[], variant: ViVariant): ViOptions | { error: string } {
	const opts: ViOptions = {
		filename: null,
		startLine: null,
		startSearch: null,
		initCmds: [],
		readOnly: variant === 'view',
		showHelp: false,
		showVersion: false,
	};

	let endOfOpts = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!endOfOpts && arg === '--') { endOfOpts = true; continue; }
		if (!endOfOpts && arg === '--help') { opts.showHelp = true; continue; }
		if (!endOfOpts && arg === '--version') { opts.showVersion = true; continue; }
		if (!endOfOpts && arg.startsWith('+')) {
			const rest = arg.slice(1);
			if (rest.startsWith('/')) {
				opts.startSearch = rest.slice(1);
			} else if (rest.length === 0) {
				opts.startLine = -1; // EOF
			} else {
				const n = parseInt(rest, 10);
				if (!Number.isNaN(n)) opts.startLine = Math.max(1, n);
				else opts.initCmds.push(rest);
			}
			continue;
		}
		if (!endOfOpts && arg.startsWith('-') && arg.length > 1) {
			for (let j = 1; j < arg.length; j++) {
				const flag = arg[j];
				if (flag === 'R') opts.readOnly = true;
				else if (flag === 'h') opts.showHelp = true;
				else if (flag === 'v' || flag === 'V') opts.showVersion = true;
				else if (flag === 'c') {
					const cmd = arg.slice(j + 1) || argv[++i] || '';
					if (cmd) opts.initCmds.push(cmd);
					break;
				} else if (flag === 'n' || flag === 'u' || flag === 'i') {
					// Accept common vim flags (-n no swap, -u vimrc, -i viminfo)
					if ((flag === 'u' || flag === 'i') && j + 1 === arg.length) i++;
				} else {
					return { error: `${variant}: unknown option: -${flag}\n` };
				}
			}
			continue;
		}
		if (opts.filename === null) opts.filename = arg;
	}
	return opts;
}

function isWordChar(code: number): boolean {
	return (
		(code >= 48 && code <= 57) ||
		(code >= 65 && code <= 90) ||
		(code >= 97 && code <= 122) ||
		code === 95
	);
}

function isSpace(code: number): boolean {
	return code === 32 || code === 9;
}

function charClass(code: number, bigWord: boolean): number {
	if (isSpace(code)) return 0;
	if (bigWord) return 1;
	return isWordChar(code) ? 1 : 2;
}

function firstNonBlank(line: string): number {
	let i = 0;
	while (i < line.length && isSpace(line.charCodeAt(i))) i++;
	return i < line.length ? i : Math.max(0, line.length - 1);
}

export interface ViSessionResult {
	status: number;
	renderer: DiffRenderer;
}

export async function runVi(argv: readonly string[], io: EditorIO, variant: ViVariant = 'vim'): Promise<ViSessionResult> {
	const parsed = parseArgs(argv, variant);
	const renderer = new DiffRenderer();
	if ('error' in parsed) {
		await io.error(parsed.error);
		return { status: 1, renderer };
	}
	if (parsed.showHelp) {
		await io.write(
			`Usage: ${variant} [options] [+line | +/pattern] [file]\n` +
			'Options:\n' +
			'  -R           Read-only mode (like "view")\n' +
			'  -c <cmd>     Execute Ex command after loading file\n' +
			'  --version    Print version information and exit\n' +
			'  --help       Show this help text and exit\n',
		);
		return { status: 0, renderer };
	}
	if (parsed.showVersion) {
		const ver = variant === 'vi' ? 'vi (vibeOS native JS vi)' : 'VIM - Vi IMproved 9.1 (vibeOS native JS port)';
		await io.write(ver + '\n');
		return { status: 0, renderer };
	}

	const isVim = variant !== 'vi';
	const buf = new TextBuffer();
	let filename: string | null = parsed.filename;
	let readOnly = parsed.readOnly;
	let showLineNumbers = false;
	let tabSize = 4;
	let expandTab = false;
	let syntaxEnabled = isVim;
	let syntax: SyntaxLang | null = syntaxEnabled ? detectSyntax(filename) : null;

	let mode: ViMode = 'NORMAL';
	let row = 0;
	let col = 0;
	let topRow = 0;
	let leftCol = 0;
	let desiredVisualCol = 0;

	let visualAnchorRow = 0;
	let visualAnchorCol = 0;

	let cmdInput = '';
	let statusMsg = '';
	let statusIsError = false;
	let lastSearch = '';
	let lastSearchDir: 1 | -1 = 1;
	let register: Register = { text: '', linewise: false };
	let lastFind: LastFind | null = null;

	// Normal mode pending state
	let countBuf = '';
	let pendingOp: '' | 'd' | 'c' | 'y' | '>' | '<' = '';
	let pendingChar: '' | 'g' | 'r' | 'f' | 'F' | 't' | 'T' | 'Z' = '';

	// Dot-repeat recording
	let lastDot: DotRecord | null = null;
	let recordingDot: KeyEvent[] | null = null;
	let replayingDot = false;

	let running = true;
	let exitCode = 0;

	let { cols, rows } = await io.getWinSize();
	cols = Math.max(20, cols || 80);
	rows = Math.max(4, rows || 24);

	const loadFile = async (target: string): Promise<void> => {
		const resolved = io.resolvePath(target);
		filename = target;
		syntax = syntaxEnabled ? detectSyntax(filename) : null;
		try {
			const st = await io.stat(resolved);
			if (st && st.isDirectory) {
				buf.load('');
				statusMsg = `"${target}" is a directory`;
				statusIsError = true;
			} else if (st) {
				const bytes = await io.readFile(resolved);
				buf.load(textDecoder.decode(bytes));
				const roTag = readOnly ? ' [readonly]' : '';
				statusMsg = `"${target}"${roTag} ${buf.lineCount}L, ${bytes.length}B`;
				statusIsError = false;
			} else {
				buf.load('');
				statusMsg = `"${target}" [New]`;
				statusIsError = false;
			}
		} catch (e) {
			buf.load('');
			statusMsg = `E212: Can't open file ${target}: ${(e as Error).message}`;
			statusIsError = true;
		}
		row = 0;
		col = 0;
		topRow = 0;
		leftCol = 0;
		desiredVisualCol = 0;
	};

	if (filename !== null) {
		await loadFile(filename);
	}

	const viewportHeight = (): number => Math.max(1, rows - (isVim ? 2 : 1));
	const gutterWidth = (): number => {
		if (!showLineNumbers) return 0;
		return Math.max(4, String(buf.lineCount).length + 1) + 1;
	};
	const textCols = (): number => Math.max(1, cols - gutterWidth());

	const clampCursor = (): void => {
		row = Math.max(0, Math.min(buf.lineCount - 1, row));
		const lineLen = buf.line(row).length;
		const maxCol = mode === 'INSERT' ? lineLen : Math.max(0, lineLen - 1);
		col = Math.max(0, Math.min(maxCol, col));
	};

	const ensureVisible = (): void => {
		const vh = viewportHeight();
		if (row < topRow) topRow = row;
		else if (row >= topRow + vh) topRow = row - vh + 1;

		const vCol = visualColOf(buf.line(row), col, tabSize);
		const tc = textCols();
		if (vCol < leftCol) leftCol = vCol;
		else if (vCol >= leftCol + tc) leftCol = vCol - tc + 1;
	};

	const searchMatch = (pattern: string, dir: 1 | -1, startRow: number, startCol: number): { row: number; col: number } | null => {
		if (!pattern) return null;
		let re: RegExp | null = null;
		try {
			re = new RegExp(pattern, 'g');
		} catch {
			re = null;
		}
		const n = buf.lineCount;
		for (let step = 0; step <= n; step++) {
			const r = ((startRow + step * dir) % n + n) % n;
			const line = buf.line(r);
			if (dir === 1) {
				const from = step === 0 ? startCol : 0;
				if (re) {
					re.lastIndex = from;
					const m = re.exec(line);
					if (m) return { row: r, col: m.index };
				} else {
					const idx = line.indexOf(pattern, from);
					if (idx >= 0) return { row: r, col: idx };
				}
			} else {
				const limit = step === 0 ? startCol : line.length;
				if (re) {
					re.lastIndex = 0;
					let best = -1;
					let m: RegExpExecArray | null;
					while ((m = re.exec(line)) !== null) {
						if (m.index <= limit) best = m.index;
						else break;
						if (m[0].length === 0) re.lastIndex++;
					}
					if (best >= 0) return { row: r, col: best };
				} else {
					const idx = line.lastIndexOf(pattern, limit);
					if (idx >= 0) return { row: r, col: idx };
				}
			}
		}
		return null;
	};

	const writeFileToDisk = async (target: string | null, force: boolean): Promise<boolean> => {
		const dest = target || filename;
		if (!dest) {
			statusMsg = 'E32: No file name';
			statusIsError = true;
			return false;
		}
		if (readOnly && !force && dest === filename) {
			statusMsg = "E45: 'readonly' option is set (add ! to override)";
			statusIsError = true;
			return false;
		}
		try {
			const resolved = io.resolvePath(dest);
			const data = textEncoder.encode(buf.serialize());
			await io.writeFile(resolved, data);
			filename = dest;
			syntax = syntaxEnabled ? detectSyntax(filename) : null;
			buf.markSaved();
			statusMsg = `"${dest}" ${buf.lineCount}L, ${data.length}B written`;
			statusIsError = false;
			return true;
		} catch (e) {
			statusMsg = `E212: Can't open file for writing: ${(e as Error).message}`;
			statusIsError = true;
			return false;
		}
	};

	const execExCommand = async (rawCmd: string): Promise<void> => {
		const cmd = rawCmd.trim();
		if (!cmd) return;

		// Line number jump: :42
		if (/^\d+$/.test(cmd)) {
			row = Math.max(0, Math.min(buf.lineCount - 1, parseInt(cmd, 10) - 1));
			col = firstNonBlank(buf.line(row));
			desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
			return;
		}

		// Substitute: :[range]s/pat/rep/[flags]
		const subMatch = /^(%|(\d+)(?:,(\d+|\$))?)?s([^\w\s])(.*)/.exec(cmd);
		if (subMatch) {
			const rangeSpec = subMatch[1] ?? '';
			const delim = subMatch[4];
			const body = subMatch[5];
			const parts: string[] = [];
			let cur = '';
			for (let i = 0; i < body.length; i++) {
				if (body[i] === '\\' && i + 1 < body.length && body[i + 1] === delim) {
					cur += delim;
					i++;
				} else if (body[i] === delim) {
					parts.push(cur);
					cur = '';
				} else {
					cur += body[i];
				}
			}
			parts.push(cur);
			const pat = parts[0] || lastSearch;
			const rep = parts[1] ?? '';
			const flags = parts[2] ?? '';
			if (!pat) {
				statusMsg = 'E35: No previous regular expression';
				statusIsError = true;
				return;
			}
			let startR = row;
			let endR = row;
			if (rangeSpec === '%') {
				startR = 0;
				endR = buf.lineCount - 1;
			} else if (subMatch[2]) {
				startR = Math.max(0, Math.min(buf.lineCount - 1, parseInt(subMatch[2], 10) - 1));
				endR = subMatch[3] === '$'
					? buf.lineCount - 1
					: subMatch[3]
						? Math.max(startR, Math.min(buf.lineCount - 1, parseInt(subMatch[3], 10) - 1))
						: startR;
			}
			let re: RegExp;
			try {
				const reFlags = (flags.includes('g') ? 'g' : '') + (flags.includes('i') ? 'i' : '');
				re = new RegExp(pat, reFlags);
			} catch {
				statusMsg = `E475: Invalid pattern: ${pat}`;
				statusIsError = true;
				return;
			}
			buf.checkpoint(row, col, 'sub', false);
			let totalSubs = 0;
			let linesChanged = 0;
			for (let r = startR; r <= endR; r++) {
				const orig = buf.lines[r];
				let lineSubs = 0;
				const next = orig.replace(re, () => { lineSubs++; return rep; });
				if (lineSubs > 0) {
					buf.lines[r] = next;
					totalSubs += lineSubs;
					linesChanged++;
				}
			}
			if (totalSubs > 0) {
				buf.modified = true;
				statusMsg = `${totalSubs} substitution${totalSubs === 1 ? '' : 's'} on ${linesChanged} line${linesChanged === 1 ? '' : 's'}`;
				statusIsError = false;
			} else {
				statusMsg = `E486: Pattern not found: ${pat}`;
				statusIsError = true;
			}
			clampCursor();
			return;
		}

		const spaceIdx = cmd.search(/\s/);
		const verb = spaceIdx >= 0 ? cmd.slice(0, spaceIdx) : cmd;
		const rest = spaceIdx >= 0 ? cmd.slice(spaceIdx).trim() : '';

		switch (verb) {
			case 'q': {
				if (buf.modified) {
					statusMsg = 'E37: No write since last change (add ! to override)';
					statusIsError = true;
				} else {
					running = false;
				}
				return;
			}
			case 'q!':
			case 'qa!': {
				running = false;
				return;
			}
			case 'w': {
				await writeFileToDisk(rest || null, false);
				return;
			}
			case 'w!': {
				await writeFileToDisk(rest || null, true);
				return;
			}
			case 'wq':
			case 'x': {
				if (verb === 'x' && !buf.modified) {
					running = false;
					return;
				}
				if (await writeFileToDisk(rest || null, false)) running = false;
				return;
			}
			case 'wq!':
			case 'x!': {
				if (await writeFileToDisk(rest || null, true)) running = false;
				return;
			}
			case 'e':
			case 'e!': {
				if (verb === 'e' && buf.modified) {
					statusMsg = 'E37: No write since last change (add ! to override)';
					statusIsError = true;
					return;
				}
				const target = rest || filename;
				if (!target) {
					statusMsg = 'E32: No file name';
					statusIsError = true;
					return;
				}
				await loadFile(target);
				return;
			}
			case 'noh':
			case 'nohlsearch': {
				statusMsg = '';
				return;
			}
			case 'syntax': {
				if (rest === 'on') {
					syntaxEnabled = true;
					syntax = detectSyntax(filename);
				} else if (rest === 'off') {
					syntaxEnabled = false;
					syntax = null;
				}
				return;
			}
			case 'set':
			case 'se': {
				for (const opt of rest.split(/\s+/).filter(Boolean)) {
					if (opt === 'number' || opt === 'nu') showLineNumbers = true;
					else if (opt === 'nonumber' || opt === 'nonu') showLineNumbers = false;
					else if (opt === 'expandtab' || opt === 'et') expandTab = true;
					else if (opt === 'noexpandtab' || opt === 'noet') expandTab = false;
					else if (opt === 'readonly' || opt === 'ro') readOnly = true;
					else if (opt === 'noreadonly' || opt === 'noro') readOnly = false;
					else if (opt === 'syntax' || opt === 'syntax=on') { syntaxEnabled = true; syntax = detectSyntax(filename); }
					else if (opt === 'nosyntax' || opt === 'syntax=off') { syntaxEnabled = false; syntax = null; }
					else if (opt.startsWith('tabstop=') || opt.startsWith('ts=')) {
						const n = parseInt(opt.split('=')[1] ?? '', 10);
						if (!Number.isNaN(n) && n >= 1 && n <= 32) tabSize = n;
					} else {
						statusMsg = `E518: Unknown option: ${opt}`;
						statusIsError = true;
					}
				}
				return;
			}
			default: {
				statusMsg = `E492: Not an editor command: ${cmd}`;
				statusIsError = true;
			}
		}
	};

	// Apply startup +line, +/pattern, and -c commands
	if (parsed.startLine !== null) {
		row = parsed.startLine === -1 ? buf.lineCount - 1 : Math.max(0, Math.min(buf.lineCount - 1, parsed.startLine - 1));
		col = firstNonBlank(buf.line(row));
	}
	if (parsed.startSearch !== null) {
		lastSearch = parsed.startSearch;
		const hit = searchMatch(lastSearch, 1, 0, 0);
		if (hit) { row = hit.row; col = hit.col; }
	}
	for (const initCmd of parsed.initCmds) {
		await execExCommand(initCmd);
	}
	clampCursor();

	// Compute motion destination from (row, col)
	const computeMotion = (
		key: string,
		count: number,
		forOperator: boolean,
	): { row: number; col: number; linewise: boolean; inclusive: boolean } | null => {
		const n = Math.max(1, count);
		const curLine = buf.line(row);

		switch (key) {
			case 'h': case 'Left':
				return { row, col: Math.max(0, col - n), linewise: false, inclusive: false };
			case 'l': case 'Right':
				return {
					row,
					col: Math.min(forOperator ? curLine.length : Math.max(0, curLine.length - 1), col + n),
					linewise: false,
					inclusive: false,
				};
			case 'j': case 'Down': {
				const r = Math.min(buf.lineCount - 1, row + n);
				return { row: r, col: charIdxOfVisualCol(buf.line(r), desiredVisualCol, tabSize), linewise: true, inclusive: true };
			}
			case 'k': case 'Up': {
				const r = Math.max(0, row - n);
				return { row: r, col: charIdxOfVisualCol(buf.line(r), desiredVisualCol, tabSize), linewise: true, inclusive: true };
			}
			case '0': case 'Home':
				return { row, col: 0, linewise: false, inclusive: false };
			case '^':
				return { row, col: firstNonBlank(curLine), linewise: false, inclusive: false };
			case '$': case 'End':
				return { row, col: forOperator ? curLine.length : Math.max(0, curLine.length - 1), linewise: false, inclusive: true };
			case 'G': {
				const target = count > 0 ? Math.max(0, Math.min(buf.lineCount - 1, count - 1)) : buf.lineCount - 1;
				return { row: target, col: firstNonBlank(buf.line(target)), linewise: true, inclusive: true };
			}
			case 'w': case 'W': {
				const big = key === 'W';
				let r = row;
				let c = col;
				for (let step = 0; step < n; step++) {
					const line = buf.line(r);
					if (c >= line.length) {
						if (r + 1 < buf.lineCount) { r++; c = 0; continue; }
						break;
					}
					const cls = charClass(line.charCodeAt(c), big);
					if (cls !== 0) {
						while (c < line.length && charClass(line.charCodeAt(c), big) === cls) c++;
					}
					while (c < line.length && isSpace(line.charCodeAt(c))) c++;
					if (c >= line.length) {
						if (forOperator && step === n - 1) break;
						if (r + 1 < buf.lineCount) {
							r++;
							c = 0;
							const nextLine = buf.line(r);
							while (c < nextLine.length && isSpace(nextLine.charCodeAt(c))) c++;
						}
					}
				}
				return { row: r, col: c, linewise: false, inclusive: false };
			}
			case 'b': case 'B': {
				const big = key === 'B';
				let r = row;
				let c = col;
				for (let step = 0; step < n; step++) {
					if (c === 0) {
						if (r === 0) break;
						r--;
						c = buf.line(r).length;
					}
					const line = buf.line(r);
					if (c > 0) c--;
					while (c > 0 && isSpace(line.charCodeAt(c))) c--;
					const cls = charClass(line.charCodeAt(c), big);
					while (c > 0 && charClass(line.charCodeAt(c - 1), big) === cls) c--;
				}
				return { row: r, col: c, linewise: false, inclusive: false };
			}
			case 'e': case 'E': {
				const big = key === 'E';
				let r = row;
				let c = col;
				for (let step = 0; step < n; step++) {
					let line = buf.line(r);
					if (c + 1 < line.length) c++;
					else if (r + 1 < buf.lineCount) { r++; c = 0; line = buf.line(r); }
					else break;
					while (c < line.length && isSpace(line.charCodeAt(c))) c++;
					if (c >= line.length) {
						if (r + 1 < buf.lineCount) {
							r++; c = 0; line = buf.line(r);
							while (c < line.length && isSpace(line.charCodeAt(c))) c++;
						} else break;
					}
					const cls = charClass(line.charCodeAt(c), big);
					while (c + 1 < line.length && charClass(line.charCodeAt(c + 1), big) === cls) c++;
				}
				return { row: r, col: c, linewise: false, inclusive: true };
			}
			case '{': {
				let r = row;
				for (let step = 0; step < n && r > 0; step++) {
					r--;
					while (r > 0 && buf.line(r).trim() === '') r--;
					while (r > 0 && buf.line(r - 1).trim() !== '') r--;
				}
				return { row: r, col: 0, linewise: true, inclusive: true };
			}
			case '}': {
				let r = row;
				for (let step = 0; step < n && r + 1 < buf.lineCount; step++) {
					r++;
					while (r + 1 < buf.lineCount && buf.line(r).trim() === '') r++;
					while (r + 1 < buf.lineCount && buf.line(r).trim() !== '') r++;
				}
				return { row: r, col: 0, linewise: true, inclusive: true };
			}
			case '%': {
				const pairs: Record<string, [string, 1 | -1]> = {
					'(': [')', 1], '[': [']', 1], '{': ['}', 1],
					')': ['(', -1], ']': ['[', -1], '}': ['{', -1],
				};
				let startC = col;
				while (startC < curLine.length && !pairs[curLine[startC]]) startC++;
				if (startC >= curLine.length) return null;
				const openCh = curLine[startC];
				const [closeCh, dir] = pairs[openCh];
				let depth = 0;
				let r = row;
				let c = startC;
				while (r >= 0 && r < buf.lineCount) {
					const line = buf.line(r);
					while (c >= 0 && c < line.length) {
						if (line[c] === openCh) depth++;
						else if (line[c] === closeCh) {
							depth--;
							if (depth === 0) return { row: r, col: c, linewise: false, inclusive: true };
						}
						c += dir;
					}
					r += dir;
					if (r >= 0 && r < buf.lineCount) c = dir === 1 ? 0 : buf.line(r).length - 1;
				}
				return null;
			}
			default:
				return null;
		}
	};

	const findInLine = (kind: 'f' | 'F' | 't' | 'T', ch: string, count: number): number | null => {
		const line = buf.line(row);
		const dir = kind === 'f' || kind === 't' ? 1 : -1;
		let pos = col;
		for (let step = 0; step < Math.max(1, count); step++) {
			let idx = pos + dir;
			while (idx >= 0 && idx < line.length && line[idx] !== ch) idx += dir;
			if (idx < 0 || idx >= line.length) return null;
			pos = idx;
		}
		if (kind === 't') return pos - 1;
		if (kind === 'T') return pos + 1;
		return pos;
	};

	const applyOperatorRange = (
		op: 'd' | 'c' | 'y' | '>' | '<',
		startRow: number,
		startCol: number,
		endRow: number,
		endCol: number,
		linewise: boolean,
	): void => {
		if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
			[startRow, startCol, endRow, endCol] = [endRow, endCol, startRow, startCol];
		}

		if (op === '>' || op === '<') {
			buf.checkpoint(row, col, 'indent', false);
			const indentUnit = expandTab ? ' '.repeat(tabSize) : '\t';
			for (let r = startRow; r <= endRow; r++) {
				const line = buf.lines[r];
				if (op === '>') {
					if (line.length > 0) buf.lines[r] = indentUnit + line;
				} else {
					if (line.startsWith('\t')) buf.lines[r] = line.slice(1);
					else {
						let sp = 0;
						while (sp < tabSize && sp < line.length && line.charCodeAt(sp) === 32) sp++;
						if (sp > 0) buf.lines[r] = line.slice(sp);
					}
				}
			}
			buf.modified = true;
			row = startRow;
			col = firstNonBlank(buf.line(row));
			return;
		}

		if (linewise) {
			const slice = buf.lines.slice(startRow, endRow + 1).join('\n');
			register = { text: slice, linewise: true };
			if (op === 'y') {
				const cnt = endRow - startRow + 1;
				statusMsg = `${cnt} line${cnt === 1 ? '' : 's'} yanked`;
				row = startRow;
				clampCursor();
				return;
			}
			buf.checkpoint(row, col, op, false);
			if (op === 'c') {
				buf.lines.splice(startRow, endRow - startRow + 1, '');
				buf.modified = true;
				row = startRow;
				col = 0;
				mode = 'INSERT';
			} else {
				const count = endRow - startRow + 1;
				if (count >= buf.lineCount) buf.lines = [''];
				else buf.lines.splice(startRow, count);
				buf.modified = true;
				row = Math.min(startRow, buf.lineCount - 1);
				col = firstNonBlank(buf.line(row));
			}
			return;
		}

		// Characterwise
		if (op === 'y') {
			let text: string;
			if (startRow === endRow) text = buf.line(startRow).slice(startCol, endCol);
			else {
				const parts = [buf.line(startRow).slice(startCol)];
				for (let r = startRow + 1; r < endRow; r++) parts.push(buf.line(r));
				parts.push(buf.line(endRow).slice(0, endCol));
				text = parts.join('\n');
			}
			register = { text, linewise: false };
			row = startRow;
			col = startCol;
			clampCursor();
			return;
		}

		buf.checkpoint(row, col, op, false);
		const removed = buf.deleteRange(startRow, startCol, endRow, endCol);
		register = { text: removed, linewise: false };
		row = startRow;
		col = startCol;
		if (op === 'c') {
			mode = 'INSERT';
		} else {
			clampCursor();
		}
	};

	const startDotCapture = (ev: KeyEvent): void => {
		if (!replayingDot) recordingDot = [ev];
	};
	const finishDotCapture = (): void => {
		if (!replayingDot && recordingDot) {
			lastDot = { events: recordingDot };
			recordingDot = null;
		}
	};

	const handleKey = async (ev: KeyEvent): Promise<void> => {
		if (!replayingDot && recordingDot) {
			recordingDot.push(ev);
		}

		// Command / Search line input
		if (mode === 'COMMAND' || mode === 'SEARCH_FWD' || mode === 'SEARCH_BWD') {
			if (ev.key === 'Escape' || (ev.ctrl && ev.key === 'c')) {
				mode = 'NORMAL';
				cmdInput = '';
				return;
			}
			if (ev.key === 'Backspace') {
				if (cmdInput.length === 0) mode = 'NORMAL';
				else cmdInput = cmdInput.slice(0, -1);
				return;
			}
			if (ev.key === 'Enter') {
				const input = cmdInput;
				const curMode = mode;
				cmdInput = '';
				mode = 'NORMAL';
				if (curMode === 'COMMAND') {
					await execExCommand(input);
				} else {
					const dir: 1 | -1 = curMode === 'SEARCH_FWD' ? 1 : -1;
					const q = input || lastSearch;
					if (!q) return;
					lastSearch = q;
					lastSearchDir = dir;
					const hit = searchMatch(q, dir, row, col + dir);
					if (hit) {
						row = hit.row;
						col = hit.col;
						desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
						statusMsg = '';
					} else {
						statusMsg = `E486: Pattern not found: ${q}`;
						statusIsError = true;
					}
				}
				return;
			}
			if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
				cmdInput += ev.key;
			}
			return;
		}

		// INSERT mode
		if (mode === 'INSERT') {
			if (ev.key === 'Escape' || (ev.ctrl && (ev.key === 'c' || ev.key === '['))) {
				mode = 'NORMAL';
				if (col > 0) col--;
				clampCursor();
				desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
				buf.breakUndoCoalesce();
				finishDotCapture();
				return;
			}
			switch (ev.key) {
				case 'Up':
					if (row > 0) { row--; col = Math.min(buf.line(row).length, charIdxOfVisualCol(buf.line(row), desiredVisualCol, tabSize)); }
					return;
				case 'Down':
					if (row + 1 < buf.lineCount) { row++; col = Math.min(buf.line(row).length, charIdxOfVisualCol(buf.line(row), desiredVisualCol, tabSize)); }
					return;
				case 'Left':
					if (col > 0) col--;
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
					return;
				case 'Right':
					if (col < buf.line(row).length) col++;
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
					return;
				case 'Home':
					col = 0; desiredVisualCol = 0; return;
				case 'End':
					col = buf.line(row).length; desiredVisualCol = visualColOf(buf.line(row), col, tabSize); return;
				case 'Backspace': {
					buf.checkpoint(row, col, 'insert-bs', true);
					const res = buf.deleteBackward(row, col);
					row = res.row; col = res.col;
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
					return;
				}
				case 'Delete': {
					buf.checkpoint(row, col, 'insert-del', true);
					const res = buf.deleteForward(row, col);
					row = res.row; col = res.col;
					return;
				}
				case 'Enter': {
					buf.checkpoint(row, col, 'insert-nl', false);
					const res = buf.insertNewline(row, col, true);
					row = res.row; col = res.col;
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
					return;
				}
				case 'Tab': {
					buf.checkpoint(row, col, 'insert-char', true);
					const ins = expandTab ? ' '.repeat(tabSize - (visualColOf(buf.line(row), col, tabSize) % tabSize)) : '\t';
					const res = buf.insertText(row, col, ins);
					row = res.row; col = res.col;
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
					return;
				}
				default: {
					if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
						buf.checkpoint(row, col, 'insert-char', true);
						const res = buf.insertText(row, col, ev.key);
						row = res.row; col = res.col;
						desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
					}
				}
			}
			return;
		}

		// VISUAL / VISUAL_LINE modes
		if (mode === 'VISUAL' || mode === 'VISUAL_LINE') {
			if (ev.key === 'Escape' || (ev.ctrl && ev.key === 'c') || (ev.key === 'v' && mode === 'VISUAL') || (ev.key === 'V' && mode === 'VISUAL_LINE')) {
				mode = 'NORMAL';
				return;
			}
			if (ev.key === 'V' && mode === 'VISUAL') { mode = 'VISUAL_LINE'; return; }
			if (ev.key === 'v' && mode === 'VISUAL_LINE') { mode = 'VISUAL'; return; }

			if (ev.key === 'd' || ev.key === 'x' || ev.key === 'c' || ev.key === 'y' || ev.key === '>' || ev.key === '<') {
				const op = ev.key === 'x' ? 'd' : ev.key;
				const linewise = mode === 'VISUAL_LINE';
				let sR = visualAnchorRow, sC = visualAnchorCol, eR = row, eC = col;
				if (sR > eR || (sR === eR && sC > eC)) {
					[sR, sC, eR, eC] = [eR, eC, sR, sC];
				}
				mode = 'NORMAL';
				applyOperatorRange(op, sR, sC, eR, Math.min(buf.line(eR).length, eC + 1), linewise);
				desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
				return;
			}

			// Visual motions
			const motion = computeMotion(ev.key, 1, false);
			if (motion) {
				row = motion.row;
				col = motion.col;
				clampCursor();
				if (ev.key !== 'j' && ev.key !== 'k' && ev.key !== 'Down' && ev.key !== 'Up') {
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
				}
			}
			return;
		}

		// NORMAL mode
		statusMsg = '';
		statusIsError = false;

		if (ev.key === 'Escape' || (ev.ctrl && ev.key === 'c')) {
			countBuf = '';
			pendingOp = '';
			pendingChar = '';
			recordingDot = null;
			return;
		}

		// Pending two-char sequences: r, f, F, t, T, g, Z
		if (pendingChar) {
			const pc = pendingChar;
			pendingChar = '';
			const count = countBuf ? parseInt(countBuf, 10) : 1;
			countBuf = '';

			if (pc === 'r') {
				if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
					const line = buf.line(row);
					if (col < line.length) {
						startDotCapture({ key: 'r', ctrl: false, alt: false, shift: false });
						if (recordingDot) recordingDot.push(ev);
						buf.checkpoint(row, col, 'replace-char', false);
						const n = Math.min(count, line.length - col);
						buf.lines[row] = line.slice(0, col) + ev.key.repeat(n) + line.slice(col + n);
						buf.modified = true;
						col = Math.min(line.length - 1, col + n - 1);
						finishDotCapture();
					}
				}
				pendingOp = '';
				return;
			}
			if (pc === 'f' || pc === 'F' || pc === 't' || pc === 'T') {
				if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
					lastFind = { kind: pc, ch: ev.key };
					const targetCol = findInLine(pc, ev.key, count);
					if (targetCol !== null) {
						if (pendingOp) {
							const op = pendingOp;
							pendingOp = '';
							const sC = Math.min(col, targetCol);
							const eC = Math.max(col, targetCol) + (pc === 'f' || pc === 't' ? 1 : 0);
							applyOperatorRange(op, row, sC, row, eC, false);
						} else {
							col = targetCol;
							desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
						}
					}
				}
				pendingOp = '';
				return;
			}
			if (pc === 'g') {
				if (ev.key === 'g') {
					const targetRow = count > 1 ? Math.min(buf.lineCount - 1, count - 1) : 0;
					if (pendingOp) {
						const op = pendingOp;
						pendingOp = '';
						applyOperatorRange(op, row, 0, targetRow, 0, true);
					} else {
						row = targetRow;
						col = firstNonBlank(buf.line(row));
						desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
					}
				}
				pendingOp = '';
				return;
			}
			if (pc === 'Z') {
				if (ev.key === 'Z') {
					if (await writeFileToDisk(null, false)) running = false;
				} else if (ev.key === 'Q') {
					running = false;
				}
				return;
			}
			return;
		}

		// Control keys in NORMAL mode
		if (ev.ctrl && !ev.alt) {
			const vh = viewportHeight();
			const half = Math.max(1, Math.floor(vh / 2));
			switch (ev.key) {
				case 'd':
					row = Math.min(buf.lineCount - 1, row + half);
					topRow = Math.min(Math.max(0, buf.lineCount - vh), topRow + half);
					col = firstNonBlank(buf.line(row));
					return;
				case 'u':
					row = Math.max(0, row - half);
					topRow = Math.max(0, topRow - half);
					col = firstNonBlank(buf.line(row));
					return;
				case 'f':
					row = Math.min(buf.lineCount - 1, row + vh);
					topRow = Math.min(Math.max(0, buf.lineCount - vh), topRow + vh);
					col = firstNonBlank(buf.line(row));
					return;
				case 'b':
					row = Math.max(0, row - vh);
					topRow = Math.max(0, topRow - vh);
					col = firstNonBlank(buf.line(row));
					return;
				case 'r': {
					const pos = buf.redo(row, col);
					if (pos) {
						row = pos.row; col = pos.col; clampCursor();
						statusMsg = 'Redone';
					} else {
						statusMsg = 'Already at newest change';
					}
					return;
				}
				case 'l':
					renderer.invalidate();
					return;
				case 'g': {
					const nameStr = filename ? `"${filename}"` : '[No Name]';
					const pct = Math.round(((row + 1) / buf.lineCount) * 100);
					statusMsg = `${nameStr} ${buf.modified ? '[Modified] ' : ''}${buf.lineCount} lines --${pct}%--`;
					return;
				}
			}
			return;
		}

		// Numeric count prefix ('1'-'9', or '0' when countBuf is non-empty)
		if (!ev.ctrl && !ev.alt && ev.key >= '0' && ev.key <= '9' && (ev.key !== '0' || countBuf.length > 0)) {
			countBuf += ev.key;
			return;
		}

		const hasCount = countBuf.length > 0;
		const count = hasCount ? parseInt(countBuf, 10) : 1;

		// Operators (or doubled linewise operators dd, yy, cc, >>, <<)
		if (ev.key === 'd' || ev.key === 'c' || ev.key === 'y' || ev.key === '>' || ev.key === '<') {
			if (pendingOp === ev.key) {
				const op = pendingOp;
				pendingOp = '';
				countBuf = '';
				const endR = Math.min(buf.lineCount - 1, row + count - 1);
				if (op !== 'y') {
					startDotCapture({ key: op, ctrl: false, alt: false, shift: false });
					if (recordingDot) recordingDot.push(ev);
				}
				applyOperatorRange(op, row, 0, endR, 0, true);
				if (op !== 'y' && op !== 'c') finishDotCapture();
				desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
				return;
			}
			pendingOp = ev.key;
			return;
		}

		// Two-char prefix starters
		if (ev.key === 'g' || ev.key === 'r' || ev.key === 'f' || ev.key === 'F' || ev.key === 't' || ev.key === 'T' || ev.key === 'Z') {
			pendingChar = ev.key;
			return;
		}

		// Repeat last f/F/t/T with ; and ,
		if ((ev.key === ';' || ev.key === ',') && lastFind) {
			countBuf = '';
			let kind = lastFind.kind;
			if (ev.key === ',') {
				kind = kind === 'f' ? 'F' : kind === 'F' ? 'f' : kind === 't' ? 'T' : 't';
			}
			const targetCol = findInLine(kind, lastFind.ch, count);
			if (targetCol !== null) {
				if (pendingOp) {
					const op = pendingOp;
					pendingOp = '';
					applyOperatorRange(op, row, Math.min(col, targetCol), row, Math.max(col, targetCol) + (kind === 'f' || kind === 't' ? 1 : 0), false);
				} else {
					col = targetCol;
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
				}
			}
			pendingOp = '';
			return;
		}

		// Motions (either standalone or completing pendingOp)
		const motion = computeMotion(ev.key, hasCount ? count : 0, pendingOp !== '');
		if (motion) {
			countBuf = '';
			if (pendingOp) {
				const op = pendingOp;
				pendingOp = '';
				let sR = row, sC = col, eR = motion.row, eC = motion.col;
				if (!motion.linewise) {
					if (sR > eR || (sR === eR && sC > eC)) {
						[sR, sC, eR, eC] = [eR, eC, sR, sC];
					}
					if (motion.inclusive && eC < buf.line(eR).length) eC++;
				}
				applyOperatorRange(op, sR, sC, eR, eC, motion.linewise);
				desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
			} else {
				row = motion.row;
				col = motion.col;
				clampCursor();
				if (ev.key !== 'j' && ev.key !== 'k' && ev.key !== 'Down' && ev.key !== 'Up') {
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
				}
			}
			return;
		}

		// PageUp / PageDown
		if (ev.key === 'PageUp' || ev.key === 'PageDown') {
			countBuf = '';
			pendingOp = '';
			const vh = viewportHeight();
			const delta = ev.key === 'PageDown' ? vh : -vh;
			row = Math.max(0, Math.min(buf.lineCount - 1, row + delta));
			topRow = Math.max(0, Math.min(Math.max(0, buf.lineCount - vh), topRow + delta));
			col = firstNonBlank(buf.line(row));
			return;
		}

		// Clear pending op/count for non-motion commands
		pendingOp = '';
		countBuf = '';

		switch (ev.key) {
			case ':':
				mode = 'COMMAND';
				cmdInput = '';
				return;
			case '/':
				mode = 'SEARCH_FWD';
				cmdInput = '';
				return;
			case '?':
				mode = 'SEARCH_BWD';
				cmdInput = '';
				return;
			case 'n':
			case 'N': {
				if (!lastSearch) { statusMsg = 'E35: No previous regular expression'; statusIsError = true; return; }
				const dir: 1 | -1 = ev.key === 'n' ? lastSearchDir : (lastSearchDir === 1 ? -1 : 1);
				const hit = searchMatch(lastSearch, dir, row, col + dir);
				if (hit) {
					row = hit.row; col = hit.col;
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
				} else {
					statusMsg = `E486: Pattern not found: ${lastSearch}`;
					statusIsError = true;
				}
				return;
			}
			case '*': {
				const line = buf.line(row);
				if (col < line.length && isWordChar(line.charCodeAt(col))) {
					let s = col;
					let e = col;
					while (s > 0 && isWordChar(line.charCodeAt(s - 1))) s--;
					while (e < line.length && isWordChar(line.charCodeAt(e))) e++;
					const word = line.slice(s, e);
					lastSearch = `\\b${word}\\b`;
					lastSearchDir = 1;
					const hit = searchMatch(lastSearch, 1, row, e);
					if (hit) { row = hit.row; col = hit.col; desiredVisualCol = visualColOf(buf.line(row), col, tabSize); }
				}
				return;
			}
			case 'v':
				mode = 'VISUAL';
				visualAnchorRow = row;
				visualAnchorCol = col;
				return;
			case 'V':
				mode = 'VISUAL_LINE';
				visualAnchorRow = row;
				visualAnchorCol = col;
				return;
			case 'i':
				startDotCapture(ev);
				mode = 'INSERT';
				return;
			case 'I':
				startDotCapture(ev);
				col = firstNonBlank(buf.line(row));
				mode = 'INSERT';
				return;
			case 'a':
				startDotCapture(ev);
				if (buf.line(row).length > 0) col = Math.min(buf.line(row).length, col + 1);
				mode = 'INSERT';
				return;
			case 'A':
				startDotCapture(ev);
				col = buf.line(row).length;
				mode = 'INSERT';
				return;
			case 'o': {
				startDotCapture(ev);
				buf.checkpoint(row, col, 'open-below', false);
				const line = buf.line(row);
				let ind = 0;
				while (ind < line.length && isSpace(line.charCodeAt(ind))) ind++;
				const indent = line.slice(0, ind);
				buf.lines.splice(row + 1, 0, indent);
				buf.modified = true;
				row++;
				col = indent.length;
				mode = 'INSERT';
				return;
			}
			case 'O': {
				startDotCapture(ev);
				buf.checkpoint(row, col, 'open-above', false);
				const line = buf.line(row);
				let ind = 0;
				while (ind < line.length && isSpace(line.charCodeAt(ind))) ind++;
				const indent = line.slice(0, ind);
				buf.lines.splice(row, 0, indent);
				buf.modified = true;
				col = indent.length;
				mode = 'INSERT';
				return;
			}
			case 's': {
				startDotCapture(ev);
				const line = buf.line(row);
				if (col < line.length) {
					buf.checkpoint(row, col, 'subst', false);
					const n = Math.min(count, line.length - col);
					register = { text: buf.deleteRange(row, col, row, col + n), linewise: false };
				}
				mode = 'INSERT';
				return;
			}
			case 'S': {
				startDotCapture(ev);
				applyOperatorRange('c', row, 0, Math.min(buf.lineCount - 1, row + count - 1), 0, true);
				return;
			}
			case 'D': {
				startDotCapture(ev);
				applyOperatorRange('d', row, col, row, buf.line(row).length, false);
				finishDotCapture();
				return;
			}
			case 'C': {
				startDotCapture(ev);
				applyOperatorRange('c', row, col, row, buf.line(row).length, false);
				return;
			}
			case 'Y': {
				applyOperatorRange('y', row, 0, Math.min(buf.lineCount - 1, row + count - 1), 0, true);
				return;
			}
			case 'x': {
				const line = buf.line(row);
				if (line.length > 0) {
					startDotCapture(ev);
					buf.checkpoint(row, col, 'del-x', false);
					const n = Math.min(count, line.length - col);
					register = { text: buf.deleteRange(row, col, row, col + n), linewise: false };
					clampCursor();
					finishDotCapture();
				}
				return;
			}
			case 'X': {
				if (col > 0) {
					startDotCapture(ev);
					buf.checkpoint(row, col, 'del-X', false);
					const n = Math.min(count, col);
					register = { text: buf.deleteRange(row, col - n, row, col), linewise: false };
					col -= n;
					clampCursor();
					finishDotCapture();
				}
				return;
			}
			case '~': {
				const line = buf.line(row);
				if (col < line.length) {
					startDotCapture(ev);
					buf.checkpoint(row, col, 'tilde', false);
					const end = Math.min(line.length, col + count);
					let swapped = '';
					for (let i = col; i < end; i++) {
						const ch = line[i];
						swapped += ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
					}
					buf.lines[row] = line.slice(0, col) + swapped + line.slice(end);
					buf.modified = true;
					col = Math.min(line.length - 1, end);
					finishDotCapture();
				}
				return;
			}
			case 'J': {
				if (row + 1 < buf.lineCount) {
					startDotCapture(ev);
					buf.checkpoint(row, col, 'join', false);
					const joins = Math.min(count, buf.lineCount - 1 - row);
					for (let i = 0; i < joins; i++) {
						const cur = buf.lines[row];
						const next = buf.lines[row + 1].replace(/^[ \t]+/, '');
						const sep = cur.length > 0 && next.length > 0 && !cur.endsWith(' ') ? ' ' : '';
						col = cur.length;
						buf.lines[row] = cur + sep + next;
						buf.lines.splice(row + 1, 1);
					}
					buf.modified = true;
					finishDotCapture();
				}
				return;
			}
			case 'p':
			case 'P': {
				if (!register.text && !register.linewise) return;
				startDotCapture(ev);
				buf.checkpoint(row, col, 'put', false);
				if (register.linewise) {
					const linesToInsert = register.text.split('\n');
					const insertAt = ev.key === 'p' ? row + 1 : row;
					for (let k = 0; k < count; k++) {
						buf.lines.splice(insertAt + k * linesToInsert.length, 0, ...linesToInsert);
					}
					buf.modified = true;
					row = insertAt;
					col = firstNonBlank(buf.line(row));
				} else {
					const line = buf.line(row);
					const insertCol = ev.key === 'p' ? Math.min(line.length, col + (line.length > 0 ? 1 : 0)) : col;
					const repeated = register.text.repeat(count);
					const res = buf.insertText(row, insertCol, repeated);
					row = res.row;
					col = Math.max(0, res.col - 1);
					clampCursor();
				}
				desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
				finishDotCapture();
				return;
			}
			case 'u': {
				const pos = buf.undo(row, col);
				if (pos) {
					row = pos.row; col = pos.col; clampCursor();
					desiredVisualCol = visualColOf(buf.line(row), col, tabSize);
					statusMsg = 'Undone';
				} else {
					statusMsg = 'Already at oldest change';
				}
				return;
			}
			case '.': {
				if (lastDot && !replayingDot) {
					replayingDot = true;
					try {
						for (const recEv of lastDot.events) {
							await handleKey(recEv);
						}
					} finally {
						replayingDot = false;
					}
				}
				return;
			}
		}
	};

	const visualSelectionForLine = (lineIdx: number, lineLen: number): SelectionRange | null => {
		if (mode !== 'VISUAL' && mode !== 'VISUAL_LINE') return null;
		let sR = visualAnchorRow, sC = visualAnchorCol, eR = row, eC = col;
		if (sR > eR || (sR === eR && sC > eC)) {
			[sR, sC, eR, eC] = [eR, eC, sR, sC];
		}
		if (lineIdx < sR || lineIdx > eR) return null;
		if (mode === 'VISUAL_LINE') return { startChar: 0, endChar: Math.max(1, lineLen) };
		const startChar = lineIdx === sR ? sC : 0;
		const endChar = lineIdx === eR ? Math.min(lineLen, eC + 1) : lineLen;
		return { startChar, endChar };
	};

	const buildFrame = (): { lines: string[]; curRow: number; curCol: number } => {
		ensureVisible();
		const frame: string[] = new Array(rows);
		const vh = viewportHeight();
		const gw = gutterWidth();
		const tc = textCols();

		for (let i = 0; i < vh; i++) {
			const lineIdx = topRow + i;
			if (lineIdx >= buf.lineCount) {
				frame[i] = ANSI.FG_BLUE + '~' + ANSI.RESET;
				continue;
			}
			let prefix = '';
			if (gw > 0) {
				prefix = ANSI.FG_YELLOW + String(lineIdx + 1).padStart(gw - 1, ' ') + ' ' + ANSI.RESET;
			}
			const rawLine = buf.line(lineIdx);
			const sel = visualSelectionForLine(lineIdx, rawLine.length);
			const rendered = renderLineSlice(rawLine, leftCol, tc, tabSize, syntaxEnabled ? syntax : null, sel);
			frame[i] = prefix + rendered.text;
		}

		// Ruler string
		const pctStr =
			buf.lineCount <= vh ? 'All' :
			topRow === 0 ? 'Top' :
			topRow + vh >= buf.lineCount ? 'Bot' :
			`${Math.round((topRow / Math.max(1, buf.lineCount - vh)) * 100)}%`;
		const vCol = visualColOf(buf.line(row), col, tabSize) + 1;
		const ruler = `${row + 1},${vCol}   ${pctStr}`;

		if (isVim) {
			// Statusline at rows - 2
			const leftInfo = ` ${filename ?? '[No Name]'}${buf.modified ? ' [+]' : ''}${readOnly ? ' [RO]' : ''}`;
			const rightInfo = `${ruler} `;
			const gap = Math.max(1, cols - leftInfo.length - rightInfo.length);
			let bar = leftInfo + ' '.repeat(gap) + rightInfo;
			if (bar.length > cols) bar = bar.slice(0, cols);
			frame[rows - 2] = ANSI.INVERSE + bar + ANSI.RESET;
		}

		// Bottom command / message line at rows - 1
		let curRow = row - topRow;
		let curCol = gw + Math.max(0, visualColOf(buf.line(row), col, tabSize) - leftCol);

		if (mode === 'COMMAND' || mode === 'SEARCH_FWD' || mode === 'SEARCH_BWD') {
			const prefix = mode === 'COMMAND' ? ':' : mode === 'SEARCH_FWD' ? '/' : '?';
			const text = prefix + cmdInput;
			frame[rows - 1] = text.length > cols ? text.slice(text.length - cols) : text;
			curRow = rows - 1;
			curCol = Math.min(cols - 1, text.length);
		} else {
			let leftMsg = '';
			if (mode === 'INSERT') leftMsg = ANSI.BOLD + '-- INSERT --' + ANSI.RESET;
			else if (mode === 'VISUAL') leftMsg = ANSI.BOLD + '-- VISUAL --' + ANSI.RESET;
			else if (mode === 'VISUAL_LINE') leftMsg = ANSI.BOLD + '-- VISUAL LINE --' + ANSI.RESET;
			else if (statusMsg) {
				leftMsg = statusIsError ? ANSI.BG_RED_FG_WHITE + statusMsg + ANSI.RESET : statusMsg;
			}
			if (!isVim) {
				const plainLen = mode !== 'NORMAL' ? 14 : statusMsg.length;
				const pad = Math.max(1, cols - plainLen - ruler.length - 1);
				frame[rows - 1] = leftMsg + (plainLen + ruler.length + 1 < cols ? ' '.repeat(pad) + ruler : '');
			} else {
				frame[rows - 1] = leftMsg;
			}
		}

		return { lines: frame, curRow, curCol };
	};

	const flushFrame = async (): Promise<void> => {
		const { lines, curRow, curCol } = buildFrame();
		const diff = renderer.render(lines, cols, rows, curRow, curCol, true);
		if (diff.length > 0) await io.write(diff);
	};

	const parser = new InputParser();

	const stopResize = io.onResize(() => {
		void io.getWinSize().then(sz => {
			cols = Math.max(20, sz.cols || 80);
			rows = Math.max(4, sz.rows || 24);
			renderer.invalidate();
			if (running) void flushFrame();
		}).catch(() => {});
	});

	await io.setRawMode(true);
	try {
		await io.write(renderer.enter(false));
		await flushFrame();

		while (running && !io.signal.aborted) {
			const chunk = await io.read();
			if (chunk === null) break;
			if (chunk.length === 0) continue;

			// Coalesce all key events in this chunk before rendering ONE diff frame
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
