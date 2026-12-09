// Fast native TypeScript Neovim 0.10.4 modal terminal editor for vibeOS.

import { ANSI, DiffRenderer, InputParser, type EditorIO, type KeyEvent } from './screen';
import { TextBuffer, visualColOf, charIdxOfVisualCol } from './buffer';
import { detectSyntax, renderLineSlice, type SelectionRange, type SyntaxLang } from './syntax';

export const NVIM_VERSION = '0.10.4';

type NvimMode =
	| 'NORMAL'
	| 'INSERT'
	| 'REPLACE'
	| 'VISUAL'
	| 'V-LINE'
	| 'V-BLOCK'
	| 'COMMAND'
	| 'SEARCH_FWD'
	| 'SEARCH_BWD';

type OperatorKind = '' | 'd' | 'c' | 'y' | '>' | '<' | '=' | 'gu' | 'gU' | 'g~' | 'gc';
type PrefixKind = '' | 'g' | 'r' | 'f' | 'F' | 't' | 'T' | 'm' | "'" | '`' | '"' | 'q' | '@' | 'z' | 'Ctrl-w';

interface RGB {
	r: number;
	g: number;
	b: number;
}

interface ModeBadgeStyle {
	bg: RGB;
	fg: RGB;
}

export interface ColorScheme {
	name: string;
	mode: Record<'NORMAL' | 'INSERT' | 'VISUAL' | 'V-LINE' | 'V-BLOCK' | 'COMMAND' | 'REPLACE', ModeBadgeStyle>;
	statusBg: RGB;
	statusFg: RGB;
	statusMidBg: RGB;
	statusMidFg: RGB;
	statusInactiveBg: RGB;
	statusInactiveFg: RGB;
	lineNrFg: RGB;
	curLineNrFg: RGB;
	cursorLineBg: RGB;
	signColFg: RGB;
	tildeFg: RGB;
	vertSplitFg: RGB;
	tabBg: RGB;
	tabFg: RGB;
	tabSelBg: RGB;
	tabSelFg: RGB;
	searchBg: RGB;
	searchFg: RGB;
	msgErrFg: RGB;
	msgInfoFg: RGB;
}

function rgb(r: number, g: number, b: number): RGB {
	return { r, g, b };
}

function fgRgb(c: RGB): string {
	return `\x1b[38;2;${c.r};${c.g};${c.b}m`;
}

function bgRgb(c: RGB): string {
	return `\x1b[48;2;${c.r};${c.g};${c.b}m`;
}

function fgBgRgb(fg: RGB, bg: RGB): string {
	return `\x1b[38;2;${fg.r};${fg.g};${fg.b};48;2;${bg.r};${bg.g};${bg.b}m`;
}

export const COLORSCHEMES: Record<string, ColorScheme> = {
	default: {
		name: 'default',
		mode: {
			NORMAL: { bg: rgb(166, 219, 255), fg: rgb(20, 22, 27) },
			INSERT: { bg: rgb(179, 246, 192), fg: rgb(20, 22, 27) },
			VISUAL: { bg: rgb(252, 224, 148), fg: rgb(20, 22, 27) },
			'V-LINE': { bg: rgb(252, 224, 148), fg: rgb(20, 22, 27) },
			'V-BLOCK': { bg: rgb(252, 224, 148), fg: rgb(20, 22, 27) },
			COMMAND: { bg: rgb(140, 248, 247), fg: rgb(20, 22, 27) },
			REPLACE: { bg: rgb(255, 192, 185), fg: rgb(20, 22, 27) },
		},
		statusBg: rgb(44, 46, 51),
		statusFg: rgb(224, 226, 234),
		statusMidBg: rgb(28, 30, 35),
		statusMidFg: rgb(155, 158, 164),
		statusInactiveBg: rgb(35, 37, 42),
		statusInactiveFg: rgb(120, 124, 132),
		lineNrFg: rgb(110, 114, 124),
		curLineNrFg: rgb(252, 224, 148),
		cursorLineBg: rgb(36, 38, 44),
		signColFg: rgb(140, 145, 156),
		tildeFg: rgb(79, 82, 88),
		vertSplitFg: rgb(79, 82, 88),
		tabBg: rgb(28, 30, 35),
		tabFg: rgb(155, 158, 164),
		tabSelBg: rgb(44, 46, 51),
		tabSelFg: rgb(224, 226, 234),
		searchBg: rgb(252, 224, 148),
		searchFg: rgb(20, 22, 27),
		msgErrFg: rgb(255, 192, 185),
		msgInfoFg: rgb(166, 219, 255),
	},
	habamax: {
		name: 'habamax',
		mode: {
			NORMAL: { bg: rgb(95, 135, 175), fg: rgb(28, 28, 28) },
			INSERT: { bg: rgb(135, 175, 135), fg: rgb(28, 28, 28) },
			VISUAL: { bg: rgb(175, 135, 175), fg: rgb(28, 28, 28) },
			'V-LINE': { bg: rgb(175, 135, 175), fg: rgb(28, 28, 28) },
			'V-BLOCK': { bg: rgb(175, 135, 175), fg: rgb(28, 28, 28) },
			COMMAND: { bg: rgb(215, 175, 135), fg: rgb(28, 28, 28) },
			REPLACE: { bg: rgb(215, 95, 135), fg: rgb(28, 28, 28) },
		},
		statusBg: rgb(68, 68, 68),
		statusFg: rgb(188, 188, 188),
		statusMidBg: rgb(38, 38, 38),
		statusMidFg: rgb(158, 158, 158),
		statusInactiveBg: rgb(48, 48, 48),
		statusInactiveFg: rgb(118, 118, 118),
		lineNrFg: rgb(118, 118, 118),
		curLineNrFg: rgb(215, 175, 135),
		cursorLineBg: rgb(48, 48, 48),
		signColFg: rgb(135, 175, 135),
		tildeFg: rgb(88, 88, 88),
		vertSplitFg: rgb(88, 88, 88),
		tabBg: rgb(38, 38, 38),
		tabFg: rgb(158, 158, 158),
		tabSelBg: rgb(95, 135, 175),
		tabSelFg: rgb(28, 28, 28),
		searchBg: rgb(175, 175, 135),
		searchFg: rgb(28, 28, 28),
		msgErrFg: rgb(215, 95, 135),
		msgInfoFg: rgb(135, 175, 175),
	},
	tokyonight: {
		name: 'tokyonight',
		mode: {
			NORMAL: { bg: rgb(122, 162, 247), fg: rgb(26, 27, 38) },
			INSERT: { bg: rgb(158, 206, 106), fg: rgb(26, 27, 38) },
			VISUAL: { bg: rgb(187, 154, 247), fg: rgb(26, 27, 38) },
			'V-LINE': { bg: rgb(187, 154, 247), fg: rgb(26, 27, 38) },
			'V-BLOCK': { bg: rgb(187, 154, 247), fg: rgb(26, 27, 38) },
			COMMAND: { bg: rgb(224, 175, 104), fg: rgb(26, 27, 38) },
			REPLACE: { bg: rgb(247, 118, 142), fg: rgb(26, 27, 38) },
		},
		statusBg: rgb(41, 46, 66),
		statusFg: rgb(192, 202, 245),
		statusMidBg: rgb(22, 22, 30),
		statusMidFg: rgb(169, 177, 214),
		statusInactiveBg: rgb(31, 35, 53),
		statusInactiveFg: rgb(86, 95, 137),
		lineNrFg: rgb(59, 66, 97),
		curLineNrFg: rgb(255, 158, 100),
		cursorLineBg: rgb(41, 46, 66),
		signColFg: rgb(122, 162, 247),
		tildeFg: rgb(59, 66, 97),
		vertSplitFg: rgb(22, 22, 30),
		tabBg: rgb(22, 22, 30),
		tabFg: rgb(169, 177, 214),
		tabSelBg: rgb(122, 162, 247),
		tabSelFg: rgb(26, 27, 38),
		searchBg: rgb(61, 89, 161),
		searchFg: rgb(192, 202, 245),
		msgErrFg: rgb(247, 118, 142),
		msgInfoFg: rgb(125, 207, 255),
	},
	catppuccin: {
		name: 'catppuccin',
		mode: {
			NORMAL: { bg: rgb(137, 180, 250), fg: rgb(30, 30, 46) },
			INSERT: { bg: rgb(166, 227, 161), fg: rgb(30, 30, 46) },
			VISUAL: { bg: rgb(203, 166, 247), fg: rgb(30, 30, 46) },
			'V-LINE': { bg: rgb(203, 166, 247), fg: rgb(30, 30, 46) },
			'V-BLOCK': { bg: rgb(203, 166, 247), fg: rgb(30, 30, 46) },
			COMMAND: { bg: rgb(250, 179, 135), fg: rgb(30, 30, 46) },
			REPLACE: { bg: rgb(243, 139, 168), fg: rgb(30, 30, 46) },
		},
		statusBg: rgb(49, 50, 68),
		statusFg: rgb(205, 214, 244),
		statusMidBg: rgb(24, 24, 37),
		statusMidFg: rgb(166, 173, 200),
		statusInactiveBg: rgb(30, 30, 46),
		statusInactiveFg: rgb(108, 112, 134),
		lineNrFg: rgb(88, 91, 112),
		curLineNrFg: rgb(180, 190, 254),
		cursorLineBg: rgb(42, 43, 60),
		signColFg: rgb(180, 190, 254),
		tildeFg: rgb(69, 71, 90),
		vertSplitFg: rgb(49, 50, 68),
		tabBg: rgb(24, 24, 37),
		tabFg: rgb(166, 173, 200),
		tabSelBg: rgb(137, 180, 250),
		tabSelFg: rgb(30, 30, 46),
		searchBg: rgb(249, 226, 175),
		searchFg: rgb(30, 30, 46),
		msgErrFg: rgb(243, 139, 168),
		msgInfoFg: rgb(137, 220, 235),
	},
	gruvbox: {
		name: 'gruvbox',
		mode: {
			NORMAL: { bg: rgb(168, 153, 132), fg: rgb(40, 40, 40) },
			INSERT: { bg: rgb(131, 165, 152), fg: rgb(40, 40, 40) },
			VISUAL: { bg: rgb(254, 128, 25), fg: rgb(40, 40, 40) },
			'V-LINE': { bg: rgb(254, 128, 25), fg: rgb(40, 40, 40) },
			'V-BLOCK': { bg: rgb(254, 128, 25), fg: rgb(40, 40, 40) },
			COMMAND: { bg: rgb(184, 187, 38), fg: rgb(40, 40, 40) },
			REPLACE: { bg: rgb(251, 73, 52), fg: rgb(40, 40, 40) },
		},
		statusBg: rgb(80, 73, 69),
		statusFg: rgb(235, 219, 178),
		statusMidBg: rgb(60, 56, 54),
		statusMidFg: rgb(168, 153, 132),
		statusInactiveBg: rgb(50, 48, 47),
		statusInactiveFg: rgb(146, 131, 116),
		lineNrFg: rgb(124, 111, 100),
		curLineNrFg: rgb(250, 189, 47),
		cursorLineBg: rgb(60, 56, 54),
		signColFg: rgb(184, 187, 38),
		tildeFg: rgb(102, 92, 84),
		vertSplitFg: rgb(80, 73, 69),
		tabBg: rgb(60, 56, 54),
		tabFg: rgb(168, 153, 132),
		tabSelBg: rgb(250, 189, 47),
		tabSelFg: rgb(40, 40, 40),
		searchBg: rgb(250, 189, 47),
		searchFg: rgb(40, 40, 40),
		msgErrFg: rgb(251, 73, 52),
		msgInfoFg: rgb(131, 165, 152),
	},
	nord: {
		name: 'nord',
		mode: {
			NORMAL: { bg: rgb(136, 192, 208), fg: rgb(46, 52, 64) },
			INSERT: { bg: rgb(163, 190, 140), fg: rgb(46, 52, 64) },
			VISUAL: { bg: rgb(180, 142, 173), fg: rgb(46, 52, 64) },
			'V-LINE': { bg: rgb(180, 142, 173), fg: rgb(46, 52, 64) },
			'V-BLOCK': { bg: rgb(180, 142, 173), fg: rgb(46, 52, 64) },
			COMMAND: { bg: rgb(235, 203, 139), fg: rgb(46, 52, 64) },
			REPLACE: { bg: rgb(191, 97, 106), fg: rgb(236, 239, 244) },
		},
		statusBg: rgb(67, 76, 94),
		statusFg: rgb(229, 233, 240),
		statusMidBg: rgb(59, 66, 82),
		statusMidFg: rgb(216, 222, 233),
		statusInactiveBg: rgb(46, 52, 64),
		statusInactiveFg: rgb(76, 86, 106),
		lineNrFg: rgb(76, 86, 106),
		curLineNrFg: rgb(235, 203, 139),
		cursorLineBg: rgb(59, 66, 82),
		signColFg: rgb(136, 192, 208),
		tildeFg: rgb(76, 86, 106),
		vertSplitFg: rgb(67, 76, 94),
		tabBg: rgb(59, 66, 82),
		tabFg: rgb(216, 222, 233),
		tabSelBg: rgb(136, 192, 208),
		tabSelFg: rgb(46, 52, 64),
		searchBg: rgb(136, 192, 208),
		searchFg: rgb(46, 52, 64),
		msgErrFg: rgb(191, 97, 106),
		msgInfoFg: rgb(129, 161, 193),
	},
};

const NVIM_INTRO_LINES = [
	`NVIM v${NVIM_VERSION}`,
	'',
	'Nvim is open source and freely distributable',
	'https://neovim.io/#chat',
	'',
	'type  :help nvim<Enter>       if you are new! ',
	'type  :checkhealth<Enter>     to optimize Nvim',
	'type  :q<Enter>               to exit         ',
	'type  :help<Enter>            for on-line help',
];

interface NvimCliOptions {
	filenames: string[];
	startLine: number | null;
	startSearch: string | null;
	initCmds: string[];
	readOnly: boolean;
	showHelp: boolean;
	showVersion: boolean;
}

interface EditorOptions {
	number: boolean;
	relativenumber: boolean;
	cursorline: boolean;
	tabstop: number;
	shiftwidth: number;
	expandtab: boolean;
	wrap: boolean;
	ignorecase: boolean;
	hlsearch: boolean;
	hlsActive: boolean;
}

interface Register {
	text: string;
	linewise: boolean;
	blockwise?: boolean;
	blockLines?: string[];
}

interface LastFind {
	kind: 'f' | 'F' | 't' | 'T';
	ch: string;
}

interface BufferState {
	id: number;
	buf: TextBuffer;
	filePath: string | null;
	displayName: string;
	lang: SyntaxLang | null;
	filetype: string;
	readOnly: boolean;
	scratch: boolean;
	marks: Map<string, { row: number; col: number }>;
	lastRow: number;
	lastCol: number;
	showIntro: boolean;
}

interface WindowState {
	id: number;
	bufId: number;
	row: number;
	col: number;
	desiredCol: number;
	topRow: number;
	leftCol: number;
}

type LayoutNode =
	| { type: 'leaf'; winId: number }
	| { type: 'hsplit' | 'vsplit'; children: LayoutNode[] };

interface Rect {
	winId: number;
	x: number;
	y: number;
	width: number;
	height: number;
}

interface TabPage {
	id: number;
	root: LayoutNode;
	activeWinId: number;
}

interface BlockEditState {
	minRow: number;
	maxRow: number;
	col: number;
	insertKind: 'I' | 'A' | 'c';
	typed: string;
}

export interface NvimSessionResult {
	status: number;
	renderer: DiffRenderer;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

function parseArgs(argv: readonly string[]): NvimCliOptions | { error: string } {
	const opts: NvimCliOptions = {
		filenames: [],
		startLine: null,
		startSearch: null,
		initCmds: [],
		readOnly: false,
		showHelp: false,
		showVersion: false,
	};

	let endOfOpts = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!endOfOpts && arg === '--') { endOfOpts = true; continue; }
		if (!endOfOpts && arg === '--help') { opts.showHelp = true; continue; }
		if (!endOfOpts && arg === '--version') { opts.showVersion = true; continue; }
		if (!endOfOpts && arg === '--clean') continue;
		if (!endOfOpts && arg.startsWith('+')) {
			const rest = arg.slice(1);
			if (rest.startsWith('/')) {
				opts.startSearch = rest.slice(1);
			} else if (rest.length === 0) {
				opts.startLine = -1;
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
				else if (flag === 'v') opts.showVersion = true;
				else if (flag === 'c') {
					const cmd = arg.slice(j + 1) || argv[++i] || '';
					if (cmd) opts.initCmds.push(cmd);
					break;
				} else if (flag === 'n' || flag === 'u' || flag === 'i') {
					if ((flag === 'u' || flag === 'i') && j + 1 === arg.length) i++;
				} else {
					return { error: `nvim: Unknown option argument: "-${flag}"\n` };
				}
			}
			continue;
		}
		opts.filenames.push(arg);
	}
	return opts;
}

function detectFiletype(filename: string | null, lang: SyntaxLang | null): string {
	if (!filename) return '';
	const base = filename.slice(filename.lastIndexOf('/') + 1).toLowerCase();
	const dot = base.lastIndexOf('.');
	if (dot >= 0) {
		const ext = base.slice(dot + 1);
		switch (ext) {
			case 'ts': case 'tsx': return 'typescript';
			case 'js': case 'mjs': case 'cjs': case 'jsx': return 'javascript';
			case 'py': return 'python';
			case 'c': case 'h': return 'c';
			case 'cpp': case 'cc': case 'cxx': case 'hpp': return 'cpp';
			case 'sh': case 'bash': case 'zsh': case 'dsh': return 'sh';
			case 'json': case 'jsonc': return 'json';
			case 'html': case 'htm': return 'html';
			case 'astro': return 'astro';
			case 'css': case 'scss': case 'less': return 'css';
			case 'md': case 'markdown': return 'markdown';
			case 'txt': return 'text';
		}
	}
	return lang ?? '';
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

function findMatchingBracket(buf: TextBuffer, row: number, col: number): { row: number; col: number } | null {
	const line = buf.line(row);
	const pairs: Record<string, { match: string; dir: 1 | -1 }> = {
		'(': { match: ')', dir: 1 },
		'[': { match: ']', dir: 1 },
		'{': { match: '}', dir: 1 },
		')': { match: '(', dir: -1 },
		']': { match: '[', dir: -1 },
		'}': { match: '{', dir: -1 },
	};
	let startCol = -1;
	for (let c = col; c < line.length; c++) {
		if (pairs[line[c]]) { startCol = c; break; }
	}
	if (startCol < 0) return null;
	const openCh = line[startCol];
	const info = pairs[openCh];
	let depth = 0;
	if (info.dir === 1) {
		for (let r = row; r < buf.lineCount; r++) {
			const l = buf.line(r);
			const c0 = r === row ? startCol : 0;
			for (let c = c0; c < l.length; c++) {
				if (l[c] === openCh) depth++;
				else if (l[c] === info.match) {
					depth--;
					if (depth === 0) return { row: r, col: c };
				}
			}
		}
	} else {
		for (let r = row; r >= 0; r--) {
			const l = buf.line(r);
			const c0 = r === row ? startCol : l.length - 1;
			for (let c = c0; c >= 0; c--) {
				if (l[c] === openCh) depth++;
				else if (l[c] === info.match) {
					depth--;
					if (depth === 0) return { row: r, col: c };
				}
			}
		}
	}
	return null;
}

interface TextRange {
	startRow: number;
	startCol: number;
	endRow: number;
	endCol: number; // exclusive
}

function findTextObject(
	buf: TextBuffer,
	row: number,
	col: number,
	kind: 'i' | 'a',
	obj: string,
): TextRange | null {
	const line = buf.line(row);

	// Word text objects: iw / aw
	if (obj === 'w' || obj === 'W') {
		if (line.length === 0) return null;
		const big = obj === 'W';
		const c = Math.min(col, line.length - 1);
		const cls = charClass(line.charCodeAt(c), big);
		let s = c;
		let e = c + 1;
		while (s > 0 && charClass(line.charCodeAt(s - 1), big) === cls) s--;
		while (e < line.length && charClass(line.charCodeAt(e), big) === cls) e++;
		if (kind === 'a') {
			if (cls !== 0) {
				let e2 = e;
				while (e2 < line.length && isSpace(line.charCodeAt(e2))) e2++;
				if (e2 > e) {
					e = e2;
				} else {
					while (s > 0 && isSpace(line.charCodeAt(s - 1))) s--;
				}
			}
		}
		return { startRow: row, startCol: s, endRow: row, endCol: e };
	}

	// Quote text objects: i", a", i', a', i`, a`
	if (obj === '"' || obj === "'" || obj === '`') {
		const quotes: number[] = [];
		for (let i = 0; i < line.length; i++) {
			if (line[i] === obj && (i === 0 || line[i - 1] !== '\\')) quotes.push(i);
		}
		if (quotes.length < 2) return null;
		let openIdx = -1;
		let closeIdx = -1;
		for (let i = 0; i + 1 < quotes.length; i += 2) {
			if (col >= quotes[i] && col <= quotes[i + 1]) {
				openIdx = quotes[i];
				closeIdx = quotes[i + 1];
				break;
			}
		}
		// If cursor is before a quote pair on the same line, jump to next pair
		if (openIdx < 0) {
			for (let i = 0; i + 1 < quotes.length; i += 2) {
				if (quotes[i] > col) {
					openIdx = quotes[i];
					closeIdx = quotes[i + 1];
					break;
				}
			}
		}
		if (openIdx < 0 || closeIdx < 0) return null;
		if (kind === 'i') {
			return { startRow: row, startCol: openIdx + 1, endRow: row, endCol: closeIdx };
		}
		return { startRow: row, startCol: openIdx, endRow: row, endCol: closeIdx + 1 };
	}

	// Delimiter pairs: (), [], {}
	const pairMap: Record<string, [string, string]> = {
		'(': ['(', ')'], ')': ['(', ')'], b: ['(', ')'],
		'[': ['[', ']'], ']': ['[', ']'],
		'{': ['{', '}'], '}': ['{', '}'], B: ['{', '}'],
	};
	if (pairMap[obj]) {
		const [openCh, closeCh] = pairMap[obj];
		// Scan backward from cursor for unmatched openCh
		let depth = 0;
		let openPos: { row: number; col: number } | null = null;
		for (let r = row; r >= 0 && !openPos; r--) {
			const l = buf.line(r);
			const c0 = r === row ? Math.min(col, l.length - 1) : l.length - 1;
			for (let c = c0; c >= 0; c--) {
				if (l[c] === closeCh && !(r === row && c === col)) depth++;
				else if (l[c] === openCh) {
					if (depth === 0) { openPos = { row: r, col: c }; break; }
					depth--;
				}
			}
		}
		if (!openPos) {
			// Check if openCh is ahead on current line
			const idx = line.indexOf(openCh, col);
			if (idx >= 0) openPos = { row, col: idx };
		}
		if (!openPos) return null;
		const closePos = findMatchingBracket(buf, openPos.row, openPos.col);
		if (!closePos) return null;
		if (kind === 'i') {
			return {
				startRow: openPos.row,
				startCol: openPos.col + 1,
				endRow: closePos.row,
				endCol: closePos.col,
			};
		}
		return {
			startRow: openPos.row,
			startCol: openPos.col,
			endRow: closePos.row,
			endCol: closePos.col + 1,
		};
	}

	// HTML/XML tag text object: it / at
	if (obj === 't') {
		const openTagRe = /<([A-Za-z][A-Za-z0-9:-]*)(?:\s[^>]*)?>/g;
		const stack: { tag: string; startCol: number; innerStart: number }[] = [];
		let best: { startCol: number; innerStart: number; innerEnd: number; endCol: number } | null = null;
		const allRe = /<\/?([A-Za-z][A-Za-z0-9:-]*)(?:\s[^>]*)?\/?>/g;
		let m: RegExpExecArray | null;
		while ((m = allRe.exec(line)) !== null) {
			const full = m[0];
			const tag = m[1].toLowerCase();
			if (full.endsWith('/>')) continue;
			if (full.startsWith('</')) {
				for (let k = stack.length - 1; k >= 0; k--) {
					if (stack[k].tag === tag) {
						const opened = stack.splice(k, 1)[0];
						const endCol = m.index + full.length;
						if (col >= opened.startCol && col < endCol) {
							best = {
								startCol: opened.startCol,
								innerStart: opened.innerStart,
								innerEnd: m.index,
								endCol,
							};
						}
						break;
					}
				}
			} else if (openTagRe.test(full)) {
				openTagRe.lastIndex = 0;
				stack.push({ tag, startCol: m.index, innerStart: m.index + full.length });
			}
		}
		if (!best) return null;
		if (kind === 'i') {
			return { startRow: row, startCol: best.innerStart, endRow: row, endCol: best.innerEnd };
		}
		return { startRow: row, startCol: best.startCol, endRow: row, endCol: best.endCol };
	}

	return null;
}

function commentPrefixFor(lang: SyntaxLang | null): string {
	if (lang === 'py' || lang === 'sh') return '#';
	return '//';
}

function computeLayout(node: LayoutNode, x: number, y: number, width: number, height: number, out: Rect[]): void {
	if (node.type === 'leaf') {
		out.push({ winId: node.winId, x, y, width: Math.max(1, width), height: Math.max(2, height) });
		return;
	}
	const n = node.children.length;
	if (n === 0) return;
	if (node.type === 'hsplit') {
		let cy = y;
		for (let i = 0; i < n; i++) {
			const h = i === n - 1 ? (y + height - cy) : Math.max(2, Math.floor(height / n));
			computeLayout(node.children[i], x, cy, width, h, out);
			cy += h;
		}
	} else {
		// vsplit: 1-column separator between adjacent vertical panes
		const avail = Math.max(n, width - (n - 1));
		let cx = x;
		for (let i = 0; i < n; i++) {
			const w = i === n - 1 ? (x + width - cx) : Math.max(1, Math.floor(avail / n));
			computeLayout(node.children[i], cx, y, w, height, out);
			cx += w + 1;
		}
	}
}

function splitLayoutNode(node: LayoutNode, targetWinId: number, dir: 'hsplit' | 'vsplit', newWinId: number): LayoutNode {
	if (node.type === 'leaf') {
		if (node.winId !== targetWinId) return node;
		return { type: dir, children: [node, { type: 'leaf', winId: newWinId }] };
	}
	if (node.type === dir) {
		const idx = node.children.findIndex(c => c.type === 'leaf' && c.winId === targetWinId);
		if (idx >= 0) {
			const next = node.children.slice();
			next.splice(idx + 1, 0, { type: 'leaf', winId: newWinId });
			return { type: dir, children: next };
		}
	}
	return {
		type: node.type,
		children: node.children.map(c => splitLayoutNode(c, targetWinId, dir, newWinId)),
	};
}

function removeWindowFromLayout(node: LayoutNode, targetWinId: number): LayoutNode | null {
	if (node.type === 'leaf') {
		return node.winId === targetWinId ? null : node;
	}
	const kept: LayoutNode[] = [];
	for (const child of node.children) {
		const res = removeWindowFromLayout(child, targetWinId);
		if (res) kept.push(res);
	}
	if (kept.length === 0) return null;
	if (kept.length === 1) return kept[0];
	return { type: node.type, children: kept };
}

function listLayoutWindows(node: LayoutNode, out: number[] = []): number[] {
	if (node.type === 'leaf') {
		out.push(node.winId);
	} else {
		for (const c of node.children) listLayoutWindows(c, out);
	}
	return out;
}

function padOrTrunc(s: string, width: number): string {
	if (width <= 0) return '';
	if (s.length >= width) return s.slice(0, width);
	return s + ' '.repeat(width - s.length);
}

function nvimVersionText(): string {
	return [
		`NVIM v${NVIM_VERSION}`,
		'Build type: Release',
		'LuaJIT 2.1.1713484068',
		'Run "nvim -V1 -v" for more info',
		'',
	].join('\n');
}

function nvimHelpText(): string {
	return [
		'Usage:',
		'  nvim [options] [file ...]',
		'',
		'Options:',
		'  -c <cmd>              Execute <cmd> after loading the first file',
		'  -h, --help            Print this help message',
		'  -R                    Read-only mode',
		'  -v, --version         Print version information',
		'  +<line>               Start at <line>',
		'  +/<pattern>           Start at first occurrence of <pattern>',
		'',
	].join('\n');
}

function buildCheckhealthLines(themeName: string, cols: number, rows: number, bufCount: number): string[] {
	return [
		'==============================================================================',
		`nvim: health#nvim#check                                           NVIM v${NVIM_VERSION}`,
		'==============================================================================',
		'',
		'Configuration ~',
		'- OK vibeOS native TypeScript runtime active',
		`- OK colorscheme: ${themeName}`,
		`- OK terminal dimensions: ${cols}x${rows} (truecolor 24-bit RGB enabled)`,
		'',
		'Performance ~',
		'- OK DiffRenderer dirty-line differential updates enabled',
		'- OK single-pass syntax engine (syntax.ts) active',
		`- OK open buffers: ${bufCount}`,
		'',
		'Features ~',
		'- OK modal editing: NORMAL, INSERT, VISUAL, V-LINE, V-BLOCK, REPLACE, COMMAND',
		'- OK text objects, registers, marks, macros, splits, tabs, :%s substitute',
		'',
		'Type :q to close this health report.',
	];
}

function buildHelpBufferLines(topic: string): string[] {
	const header = topic ? `*${topic}*  Neovim Help (${topic})` : '*help.txt*  Neovim Reference Manual';
	return [
		header,
		`NVIM v${NVIM_VERSION} - vibeOS Native Edition`,
		'',
		'MOVING AROUND:',
		'  h j k l          Move left, down, up, right',
		'  w b e W B E      Word / WORD motions',
		'  0 ^ $            Line start, first non-blank, line end',
		'  gg G             Top / bottom of file (or [N]G for line N)',
		'  f F t T ; ,      Find character on line and repeat',
		'  %                Jump to matching bracket () [] {}',
		'  { }              Jump to previous / next paragraph',
		'  H M L            Top / middle / bottom of window',
		'  Ctrl-d Ctrl-u    Half-page down / up',
		'  Ctrl-f Ctrl-b    Full-page down / up',
		'',
		'EDITING & OPERATORS:',
		'  i a I A o O      Enter INSERT mode',
		'  R                Enter REPLACE mode',
		'  v V Ctrl-v       Enter VISUAL, V-LINE, V-BLOCK mode',
		'  d c y > < =      Operators (delete, change, yank, indent, format)',
		'  gu gU ~ gc       Lowercase, uppercase, toggle case, comment toggle',
		'  iw aw i" a" i( a( i{ a{ i[ a[ it   Text objects',
		'  u Ctrl-r .       Undo, redo, dot-repeat',
		'  "<reg>           Select register; q<reg> / @<reg> / @@ macros',
		'  m<a-z> \'<a-z>    Set and jump to mark',
		'',
		'COMMANDS:',
		'  :e <file>        Edit file         :w [file]   Write file',
		'  :q :q! :wq :x    Quit / save       :ls :bn :bp :bd  Buffers',
		'  :sp :vsp         Horizontal / vertical split (Ctrl-w h/j/k/l/w/q)',
		'  :tabnew gt gT    Tabs              :%s/pat/rep/g    Substitute',
		'  :colorscheme <name>  default|habamax|tokyonight|catppuccin|gruvbox|nord',
		'  :set nu rnu cul ts=N sw=N et wrap ic hls',
		'  :checkhealth     Run diagnostics   :!cmd       Run shell command',
		'',
		'Type :q to close help.',
	];
}

export async function runNvim(argv: readonly string[], io: EditorIO): Promise<NvimSessionResult> {
	const renderer = new DiffRenderer();
	const parsed = parseArgs(argv);
	if ('error' in parsed) {
		await io.error(parsed.error);
		return { status: 1, renderer };
	}
	if (parsed.showHelp) {
		await io.write(nvimHelpText());
		return { status: 0, renderer };
	}
	if (parsed.showVersion) {
		await io.write(nvimVersionText());
		return { status: 0, renderer };
	}

	const options: EditorOptions = {
		number: false,
		relativenumber: false,
		cursorline: false,
		tabstop: 8,
		shiftwidth: 4,
		expandtab: false,
		wrap: false,
		ignorecase: false,
		hlsearch: true,
		hlsActive: false,
	};

	let theme: ColorScheme = COLORSCHEMES.default;
	let nextBufId = 1;
	let nextWinId = 1;
	let nextTabId = 1;

	const buffers = new Map<number, BufferState>();
	const windows = new Map<number, WindowState>();
	const tabs: TabPage[] = [];
	let activeTabIdx = 0;

	let mode: NvimMode = 'NORMAL';
	let visualAnchorRow = 0;
	let visualAnchorCol = 0;
	let blockEdit: BlockEditState | null = null;
	let replaceOrigStack: { row: number; col: number; prev: string | null }[] = [];

	let countStr = '';
	let pendingOp: OperatorKind = '';
	let pendingPrefix: PrefixKind = '';
	let pendingTextObj: '' | 'i' | 'a' = '';
	let selectedRegister = '"';

	const registers = new Map<string, Register>();
	const macros = new Map<string, KeyEvent[]>();
	let recordingMacroReg: string | null = null;
	let recordingMacroEvents: KeyEvent[] = [];
	let lastPlayedMacroReg: string | null = null;
	let macroDepth = 0;

	let lastSearch = '';
	let lastSearchDir: 1 | -1 = 1;
	let lastFind: LastFind | null = null;

	let cmdBuffer = '';
	let cmdCursor = 0;
	const cmdHistory: string[] = [];
	let cmdHistIdx = -1;

	let statusMsg = '';
	let statusMsgIsError = false;
	let running = true;
	let exitCode = 0;

	// Dot-repeat tracking
	let recordingDot = false;
	let replayingDot = false;
	let currentDotEvents: KeyEvent[] = [];
	let lastDotEvents: KeyEvent[] = [];

	// Viewport dimensions
	let { cols, rows } = await io.getWinSize();

	function currentTab(): TabPage {
		return tabs[activeTabIdx];
	}

	function activeWin(): WindowState {
		return windows.get(currentTab().activeWinId)!;
	}

	function activeBuf(): BufferState {
		return buffers.get(activeWin().bufId)!;
	}

	function setMsg(msg: string, isError = false): void {
		statusMsg = msg;
		statusMsgIsError = isError;
	}

	function getRegister(name: string): Register | undefined {
		return registers.get(name) ?? registers.get('"');
	}

	function setRegister(name: string, reg: Register): void {
		if (name === '_') return; // black hole
		if (name >= 'A' && name <= 'Z') {
			const lower = name.toLowerCase();
			const existing = registers.get(lower);
			if (existing) {
				registers.set(lower, {
					text: existing.text + (existing.linewise ? '\n' : '') + reg.text,
					linewise: existing.linewise || reg.linewise,
				});
			} else {
				registers.set(lower, reg);
			}
			registers.set('"', registers.get(lower)!);
			return;
		}
		registers.set(name, reg);
		if (name !== '"') registers.set('"', reg);
	}

	async function loadOrCreateBuffer(filename: string | null, readOnly = false): Promise<BufferState> {
		if (filename) {
			const resolved = io.resolvePath(filename);
			for (const b of buffers.values()) {
				if (b.filePath === resolved) return b;
			}
			const tb = new TextBuffer();
			let loadMsg = '';
			const info = await io.stat(resolved);
			if (info && info.isDirectory) {
				loadMsg = `"${filename}" is a directory`;
			} else if (info) {
				try {
					const raw = await io.readFile(resolved);
					tb.load(textDecoder.decode(raw));
					loadMsg = `"${filename}" ${tb.lineCount}L, ${raw.length}B`;
				} catch (e) {
					loadMsg = `Error reading "${filename}": ${(e as Error).message}`;
				}
			} else {
				tb.load('');
				loadMsg = `"${filename}" [New]`;
			}
			const lang = detectSyntax(filename);
			const b: BufferState = {
				id: nextBufId++,
				buf: tb,
				filePath: resolved,
				displayName: filename,
				lang,
				filetype: detectFiletype(filename, lang),
				readOnly,
				scratch: false,
				marks: new Map(),
				lastRow: 0,
				lastCol: 0,
				showIntro: false,
			};
			buffers.set(b.id, b);
			if (loadMsg) setMsg(loadMsg, false);
			return b;
		}

		const tb = new TextBuffer();
		tb.load('');
		const b: BufferState = {
			id: nextBufId++,
			buf: tb,
			filePath: null,
			displayName: '[No Name]',
			lang: null,
			filetype: '',
			readOnly,
			scratch: false,
			marks: new Map(),
			lastRow: 0,
			lastCol: 0,
			showIntro: buffers.size === 0,
		};
		buffers.set(b.id, b);
		return b;
	}

	function createScratchBuffer(name: string, filetype: string, lines: string[]): BufferState {
		const tb = new TextBuffer();
		tb.load(lines.join('\n') + '\n');
		const b: BufferState = {
			id: nextBufId++,
			buf: tb,
			filePath: null,
			displayName: name,
			lang: null,
			filetype,
			readOnly: true,
			scratch: true,
			marks: new Map(),
			lastRow: 0,
			lastCol: 0,
			showIntro: false,
		};
		buffers.set(b.id, b);
		return b;
	}

	function createWindow(bufId: number): WindowState {
		const w: WindowState = {
			id: nextWinId++,
			bufId,
			row: 0,
			col: 0,
			desiredCol: 0,
			topRow: 0,
			leftCol: 0,
		};
		windows.set(w.id, w);
		return w;
	}

	function getTabRects(): Rect[] {
		const tablineRows = tabs.length > 1 ? 1 : 0;
		const winAreaHeight = Math.max(2, rows - 1 - tablineRows);
		const rects: Rect[] = [];
		computeLayout(currentTab().root, 0, tablineRows, cols, winAreaHeight, rects);
		return rects;
	}

	function getWindowRect(winId: number): Rect {
		const rects = getTabRects();
		return rects.find(r => r.winId === winId) ?? { winId, x: 0, y: 0, width: cols, height: Math.max(2, rows - 1) };
	}

	function gutterWidth(b: BufferState): number {
		const signW = 2;
		if (!options.number && !options.relativenumber) return signW;
		const numW = Math.max(3, String(b.buf.lineCount).length) + 1;
		return signW + numW;
	}

	function clampCursor(w: WindowState, allowPastEol = false): void {
		const b = buffers.get(w.bufId)!;
		w.row = Math.max(0, Math.min(b.buf.lineCount - 1, w.row));
		const lineLen = b.buf.line(w.row).length;
		const maxCol = allowPastEol ? lineLen : Math.max(0, lineLen - 1);
		w.col = Math.max(0, Math.min(maxCol, w.col));
	}

	function ensureVisible(w: WindowState): void {
		const b = buffers.get(w.bufId)!;
		const rect = getWindowRect(w.id);
		const textH = Math.max(1, rect.height - 1);
		const textW = Math.max(1, rect.width - gutterWidth(b));
		if (w.row < w.topRow) w.topRow = w.row;
		else if (w.row >= w.topRow + textH) w.topRow = w.row - textH + 1;

		if (!options.wrap) {
			const vCol = visualColOf(b.buf.line(w.row), w.col, options.tabstop);
			if (vCol < w.leftCol) w.leftCol = vCol;
			else if (vCol >= w.leftCol + textW) w.leftCol = vCol - textW + 1;
		} else {
			w.leftCol = 0;
		}
	}

	function consumeCount(defaultVal = 1): number {
		if (!countStr) return defaultVal;
		const n = parseInt(countStr, 10);
		countStr = '';
		return Number.isFinite(n) && n > 0 ? n : defaultVal;
	}

	function resetPending(): void {
		countStr = '';
		pendingOp = '';
		pendingPrefix = '';
		pendingTextObj = '';
		selectedRegister = '"';
	}

	function startDotRecord(ev?: KeyEvent): void {
		if (replayingDot) return;
		recordingDot = true;
		currentDotEvents = ev ? [ev] : [];
	}

	function finishDotRecord(): void {
		if (replayingDot || !recordingDot) return;
		recordingDot = false;
		if (currentDotEvents.length > 0) {
			lastDotEvents = currentDotEvents.slice();
		}
	}

	function findWordMotion(buf: TextBuffer, row: number, col: number, kind: 'w' | 'b' | 'e', bigWord: boolean): { row: number; col: number } {
		let r = row;
		let c = col;
		if (kind === 'w') {
			let line = buf.line(r);
			if (c < line.length) {
				const cls = charClass(line.charCodeAt(c), bigWord);
				while (c < line.length && charClass(line.charCodeAt(c), bigWord) === cls) c++;
			}
			for (;;) {
				line = buf.line(r);
				while (c < line.length && isSpace(line.charCodeAt(c))) c++;
				if (c < line.length) return { row: r, col: c };
				if (r + 1 >= buf.lineCount) return { row: r, col: Math.max(0, line.length - 1) };
				r++;
				c = 0;
				if (buf.line(r).length === 0) return { row: r, col: 0 };
			}
		}
		if (kind === 'e') {
			let line = buf.line(r);
			c++;
			for (;;) {
				line = buf.line(r);
				while (c < line.length && isSpace(line.charCodeAt(c))) c++;
				if (c < line.length) {
					const cls = charClass(line.charCodeAt(c), bigWord);
					while (c + 1 < line.length && charClass(line.charCodeAt(c + 1), bigWord) === cls) c++;
					return { row: r, col: c };
				}
				if (r + 1 >= buf.lineCount) return { row: r, col: Math.max(0, line.length - 1) };
				r++;
				c = 0;
			}
		}
		// 'b'
		c--;
		for (;;) {
			if (c < 0) {
				if (r === 0) return { row: 0, col: 0 };
				r--;
				c = buf.line(r).length - 1;
				if (c < 0) return { row: r, col: 0 };
			}
			const line = buf.line(r);
			while (c >= 0 && isSpace(line.charCodeAt(c))) c--;
			if (c >= 0) {
				const cls = charClass(line.charCodeAt(c), bigWord);
				while (c > 0 && charClass(line.charCodeAt(c - 1), bigWord) === cls) c--;
				return { row: r, col: c };
			}
		}
	}

	function findCharOnLine(line: string, col: number, kind: 'f' | 'F' | 't' | 'T', ch: string, count: number): number | null {
		let pos = col;
		for (let n = 0; n < count; n++) {
			if (kind === 'f' || kind === 't') {
				const start = kind === 't' && n === 0 ? pos + 2 : pos + 1;
				const idx = line.indexOf(ch, start);
				if (idx < 0) return null;
				pos = kind === 't' ? idx - 1 : idx;
			} else {
				const start = kind === 'T' && n === 0 ? pos - 2 : pos - 1;
				if (start < 0) return null;
				const idx = line.lastIndexOf(ch, start);
				if (idx < 0) return null;
				pos = kind === 'T' ? idx + 1 : idx;
			}
		}
		return pos;
	}

	function findParagraph(buf: TextBuffer, row: number, dir: 1 | -1): number {
		let r = row;
		const isBlank = (idx: number) => buf.line(idx).trim().length === 0;
		if (dir === 1) {
			while (r + 1 < buf.lineCount && isBlank(r)) r++;
			while (r + 1 < buf.lineCount && !isBlank(r)) r++;
			return r;
		}
		while (r > 0 && isBlank(r)) r--;
		while (r > 0 && !isBlank(r)) r--;
		return r;
	}

	function searchPattern(pattern: string, dir: 1 | -1, startRow: number, startCol: number): boolean {
		if (!pattern) return false;
		const b = activeBuf();
		const w = activeWin();
		const flags = options.ignorecase ? 'gi' : 'g';
		let re: RegExp;
		try {
			re = new RegExp(pattern, flags);
		} catch {
			// Fallback to literal escaped search
			const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			re = new RegExp(escaped, flags);
		}

		const total = b.buf.lineCount;
		if (dir === 1) {
			for (let offset = 0; offset <= total; offset++) {
				const r = (startRow + offset) % total;
				const line = b.buf.line(r);
				re.lastIndex = 0;
				let m: RegExpExecArray | null;
				while ((m = re.exec(line)) !== null) {
					if (m[0].length === 0) { re.lastIndex++; continue; }
					if (offset === 0 && m.index <= startCol) continue;
					if (offset === total && m.index > startCol) break;
					w.row = r;
					w.col = m.index;
					w.desiredCol = visualColOf(line, w.col, options.tabstop);
					options.hlsActive = true;
					if (offset > 0 && r < startRow) setMsg('search hit BOTTOM, continuing at TOP', false);
					return true;
				}
			}
		} else {
			for (let offset = 0; offset <= total; offset++) {
				const r = (startRow - offset + total * 2) % total;
				const line = b.buf.line(r);
				re.lastIndex = 0;
				let best = -1;
				let m: RegExpExecArray | null;
				while ((m = re.exec(line)) !== null) {
					if (m[0].length === 0) { re.lastIndex++; continue; }
					if (offset === 0 && m.index >= startCol) break;
					if (offset === total && m.index < startCol) continue;
					best = m.index;
				}
				if (best >= 0) {
					w.row = r;
					w.col = best;
					w.desiredCol = visualColOf(line, w.col, options.tabstop);
					options.hlsActive = true;
					if (offset > 0 && r > startRow) setMsg('search hit TOP, continuing at BOTTOM', false);
					return true;
				}
			}
		}
		setMsg(`E486: Pattern not found: ${pattern}`, true);
		return false;
	}

	function wordUnderCursor(line: string, col: number): string {
		if (line.length === 0) return '';
		let c = Math.min(col, line.length - 1);
		while (c < line.length && !isWordChar(line.charCodeAt(c))) c++;
		if (c >= line.length) return '';
		let s = c;
		let e = c;
		while (s > 0 && isWordChar(line.charCodeAt(s - 1))) s--;
		while (e < line.length && isWordChar(line.charCodeAt(e))) e++;
		return line.slice(s, e);
	}

	function indentUnit(): string {
		return options.expandtab ? ' '.repeat(options.shiftwidth) : '\t';
	}

	function indentLines(b: BufferState, r1: number, r2: number, dir: 1 | -1): void {
		const unit = indentUnit();
		for (let r = r1; r <= r2; r++) {
			const line = b.buf.line(r);
			if (dir === 1) {
				if (line.length > 0) b.buf.lines[r] = unit + line;
			} else {
				if (line.startsWith('\t')) {
					b.buf.lines[r] = line.slice(1);
				} else {
					let remove = 0;
					while (remove < options.shiftwidth && remove < line.length && line[remove] === ' ') remove++;
					if (remove > 0) b.buf.lines[r] = line.slice(remove);
				}
			}
		}
		b.buf.modified = true;
		b.showIntro = false;
	}

	function autoIndentLines(b: BufferState, r1: number, r2: number): void {
		const unit = indentUnit();
		let depth = 0;
		for (let r = 0; r < r1; r++) {
			const trimmed = b.buf.line(r).trim();
			if (trimmed.endsWith('{') || trimmed.endsWith('(') || trimmed.endsWith('[')) depth++;
			if (trimmed.startsWith('}') || trimmed.startsWith(')') || trimmed.startsWith(']')) depth = Math.max(0, depth - 1);
		}
		for (let r = r1; r <= r2; r++) {
			const trimmed = b.buf.line(r).trim();
			if (!trimmed) { b.buf.lines[r] = ''; continue; }
			if (trimmed.startsWith('}') || trimmed.startsWith(')') || trimmed.startsWith(']')) depth = Math.max(0, depth - 1);
			b.buf.lines[r] = unit.repeat(depth) + trimmed;
			if (trimmed.endsWith('{') || trimmed.endsWith('(') || trimmed.endsWith('[')) depth++;
		}
		b.buf.modified = true;
		b.showIntro = false;
	}

	function toggleComments(b: BufferState, r1: number, r2: number): void {
		const prefix = commentPrefixFor(b.lang);
		let allCommented = true;
		let minIndent = Infinity;
		for (let r = r1; r <= r2; r++) {
			const line = b.buf.line(r);
			if (line.trim().length === 0) continue;
			const indent = line.length - line.trimStart().length;
			if (indent < minIndent) minIndent = indent;
			if (!line.trimStart().startsWith(prefix)) allCommented = false;
		}
		if (minIndent === Infinity) return;

		for (let r = r1; r <= r2; r++) {
			const line = b.buf.line(r);
			if (line.trim().length === 0) continue;
			if (allCommented) {
				const lead = line.length - line.trimStart().length;
				const rest = line.slice(lead + prefix.length);
				b.buf.lines[r] = line.slice(0, lead) + (rest.startsWith(' ') ? rest.slice(1) : rest);
			} else {
				b.buf.lines[r] = line.slice(0, minIndent) + prefix + ' ' + line.slice(minIndent);
			}
		}
		b.buf.modified = true;
		b.showIntro = false;
	}

	function transformRangeCase(b: BufferState, r1: number, c1: number, r2: number, c2: number, kind: 'gu' | 'gU' | 'g~'): void {
		const conv = (s: string) => {
			if (kind === 'gu') return s.toLowerCase();
			if (kind === 'gU') return s.toUpperCase();
			let out = '';
			for (let i = 0; i < s.length; i++) {
				const ch = s[i];
				const lo = ch.toLowerCase();
				out += ch === lo ? ch.toUpperCase() : lo;
			}
			return out;
		};
		for (let r = r1; r <= r2; r++) {
			const line = b.buf.line(r);
			const s = r === r1 ? Math.max(0, Math.min(c1, line.length)) : 0;
			const e = r === r2 ? Math.max(0, Math.min(c2, line.length)) : line.length;
			b.buf.lines[r] = line.slice(0, s) + conv(line.slice(s, e)) + line.slice(e);
		}
		b.buf.modified = true;
		b.showIntro = false;
	}

	function applyOperatorOnLines(op: OperatorKind, r1: number, r2: number): void {
		const b = activeBuf();
		const w = activeWin();
		const start = Math.max(0, Math.min(r1, r2));
		const end = Math.min(b.buf.lineCount - 1, Math.max(r1, r2));

		if (op === 'y') {
			const yanked = b.buf.lines.slice(start, end + 1).join('\n');
			setRegister(selectedRegister, { text: yanked, linewise: true });
			setMsg(`${end - start + 1} lines yanked`);
			return;
		}
		b.showIntro = false;
		b.buf.checkpoint(w.row, w.col, `op-${op}`);
		if (op === 'd') {
			const removed: string[] = [];
			for (let r = start; r <= end; r++) removed.push(b.buf.deleteLine(start));
			setRegister(selectedRegister, { text: removed.join('\n'), linewise: true });
			w.row = Math.min(start, b.buf.lineCount - 1);
			w.col = firstNonBlank(b.buf.line(w.row));
			return;
		}
		if (op === 'c') {
			const removed: string[] = [];
			for (let r = start; r < end; r++) removed.push(b.buf.deleteLine(start));
			removed.push(b.buf.line(start));
			setRegister(selectedRegister, { text: removed.join('\n'), linewise: true });
			const indent = b.buf.line(start).match(/^[ \t]*/)?.[0] ?? '';
			b.buf.lines[start] = indent;
			b.buf.modified = true;
			w.row = start;
			w.col = indent.length;
			mode = 'INSERT';
			return;
		}
		if (op === '>') {
			indentLines(b, start, end, 1);
			w.row = start;
			w.col = firstNonBlank(b.buf.line(start));
			return;
		}
		if (op === '<') {
			indentLines(b, start, end, -1);
			w.row = start;
			w.col = firstNonBlank(b.buf.line(start));
			return;
		}
		if (op === '=') {
			autoIndentLines(b, start, end);
			w.row = start;
			w.col = firstNonBlank(b.buf.line(start));
			return;
		}
		if (op === 'gc') {
			toggleComments(b, start, end);
			w.row = start;
			w.col = firstNonBlank(b.buf.line(start));
			return;
		}
		if (op === 'gu' || op === 'gU' || op === 'g~') {
			transformRangeCase(b, start, 0, end, b.buf.line(end).length, op);
			w.row = start;
			w.col = 0;
		}
	}

	function applyOperatorOnRange(op: OperatorKind, range: TextRange): void {
		const b = activeBuf();
		const w = activeWin();
		let { startRow, startCol, endRow, endCol } = range;
		if (startRow > endRow || (startRow === endRow && startCol > endCol)) {
			[startRow, startCol, endRow, endCol] = [endRow, endCol, startRow, startCol];
		}

		if (op === '>' || op === '<' || op === '=' || op === 'gc') {
			applyOperatorOnLines(op, startRow, endRow);
			return;
		}
		if (op === 'y') {
			let text = '';
			if (startRow === endRow) {
				text = b.buf.line(startRow).slice(startCol, endCol);
			} else {
				const parts = [b.buf.line(startRow).slice(startCol)];
				for (let r = startRow + 1; r < endRow; r++) parts.push(b.buf.line(r));
				parts.push(b.buf.line(endRow).slice(0, endCol));
				text = parts.join('\n');
			}
			setRegister(selectedRegister, { text, linewise: false });
			w.row = startRow;
			w.col = startCol;
			return;
		}
		b.showIntro = false;
		b.buf.checkpoint(w.row, w.col, `op-${op}`);
		if (op === 'd' || op === 'c') {
			const removed = b.buf.deleteRange(startRow, startCol, endRow, endCol);
			setRegister(selectedRegister, { text: removed, linewise: false });
			w.row = startRow;
			w.col = startCol;
			if (op === 'c') {
				mode = 'INSERT';
			} else {
				clampCursor(w, false);
			}
			return;
		}
		if (op === 'gu' || op === 'gU' || op === 'g~') {
			transformRangeCase(b, startRow, startCol, endRow, endCol, op);
			w.row = startRow;
			w.col = startCol;
		}
	}

	function pasteRegister(after: boolean, count: number): void {
		const reg = getRegister(selectedRegister);
		if (!reg) return;
		const b = activeBuf();
		const w = activeWin();
		b.showIntro = false;
		b.buf.checkpoint(w.row, w.col, 'paste');

		if (reg.blockwise && reg.blockLines) {
			const insertCol = after ? Math.min(w.col + 1, b.buf.line(w.row).length) : w.col;
			for (let n = 0; n < count; n++) {
				for (let i = 0; i < reg.blockLines.length; i++) {
					const r = w.row + i;
					while (r >= b.buf.lineCount) b.buf.lines.push('');
					const l = b.buf.line(r);
					const pad = insertCol > l.length ? ' '.repeat(insertCol - l.length) : '';
					b.buf.lines[r] = l.slice(0, insertCol) + pad + reg.blockLines[i] + l.slice(insertCol);
				}
			}
			b.buf.modified = true;
			w.col = insertCol;
			return;
		}

		if (reg.linewise) {
			const pasteLines = reg.text.split('\n');
			const insertAt = after ? w.row + 1 : w.row;
			for (let n = 0; n < count; n++) {
				b.buf.lines.splice(insertAt + n * pasteLines.length, 0, ...pasteLines);
			}
			b.buf.modified = true;
			w.row = insertAt;
			w.col = firstNonBlank(b.buf.line(w.row));
			return;
		}

		const line = b.buf.line(w.row);
		const col = after && line.length > 0 ? Math.min(w.col + 1, line.length) : w.col;
		const text = reg.text.repeat(count);
		const pos = b.buf.insertText(w.row, col, text);
		w.row = pos.row;
		w.col = Math.max(0, pos.col - 1);
	}

	async function writeBuffer(b: BufferState, targetName?: string, force = false): Promise<boolean> {
		if (b.readOnly && !force) {
			setMsg("E45: 'readonly' option is set (add ! to override)", true);
			return false;
		}
		let path = b.filePath;
		let disp = b.displayName;
		if (targetName) {
			path = io.resolvePath(targetName);
			disp = targetName;
		}
		if (!path) {
			setMsg('E32: No file name', true);
			return false;
		}
		const content = b.buf.serialize();
		const bytes = textEncoder.encode(content);
		try {
			await io.writeFile(path, bytes);
			b.filePath = path;
			b.displayName = disp;
			b.lang = detectSyntax(disp);
			b.filetype = detectFiletype(disp, b.lang);
			b.scratch = false;
			b.buf.markSaved();
			setMsg(`"${disp}" ${b.buf.lineCount}L, ${bytes.length}B written`, false);
			return true;
		} catch (e) {
			setMsg(`E212: Can't open file for writing: ${(e as Error).message}`, true);
			return false;
		}
	}

	function closeCurrentWindow(force: boolean): void {
		const tab = currentTab();
		const win = activeWin();
		const buf = activeBuf();
		const tabWins = listLayoutWindows(tab.root);
		const totalWins = windows.size;

		if (totalWins <= 1) {
			// Closing last window exits nvim
			if (!force) {
				for (const b of buffers.values()) {
					if (!b.scratch && b.buf.modified) {
						setMsg('E37: No write since last change (add ! to override)', true);
						return;
					}
				}
			}
			running = false;
			return;
		}

		// Check if buffer is shown in another window
		let refs = 0;
		for (const w of windows.values()) {
			if (w.bufId === buf.id) refs++;
		}
		if (refs === 1 && !force && !buf.scratch && buf.buf.modified && totalWins === 1) {
			setMsg('E37: No write since last change (add ! to override)', true);
			return;
		}

		windows.delete(win.id);
		if (tabWins.length <= 1) {
			tabs.splice(activeTabIdx, 1);
			if (activeTabIdx >= tabs.length) activeTabIdx = tabs.length - 1;
		} else {
			const nextRoot = removeWindowFromLayout(tab.root, win.id);
			if (nextRoot) {
				tab.root = nextRoot;
				const remaining = listLayoutWindows(tab.root);
				tab.activeWinId = remaining[0];
			}
		}
	}

	function splitWindow(dir: 'hsplit' | 'vsplit', bufId: number): void {
		const tab = currentTab();
		const cur = activeWin();
		const nw = createWindow(bufId);
		nw.row = cur.row;
		nw.col = cur.col;
		nw.topRow = cur.topRow;
		tab.root = splitLayoutNode(tab.root, cur.id, dir, nw.id);
		tab.activeWinId = nw.id;
		clampCursor(nw, false);
	}

	function navigateWindow(dir: 'h' | 'j' | 'k' | 'l' | 'w' | 'W'): void {
		const tab = currentTab();
		const winIds = listLayoutWindows(tab.root);
		if (winIds.length <= 1) return;
		if (dir === 'w' || dir === 'W') {
			const idx = winIds.indexOf(tab.activeWinId);
			const next = dir === 'w' ? (idx + 1) % winIds.length : (idx - 1 + winIds.length) % winIds.length;
			tab.activeWinId = winIds[next];
			return;
		}
		const rects = getTabRects();
		const cur = rects.find(r => r.winId === tab.activeWinId);
		if (!cur) return;
		let best: Rect | null = null;
		let bestDist = Infinity;
		const cx = cur.x + cur.width / 2;
		const cy = cur.y + cur.height / 2;
		for (const r of rects) {
			if (r.winId === cur.winId) continue;
			const rx = r.x + r.width / 2;
			const ry = r.y + r.height / 2;
			if (dir === 'h' && r.x + r.width <= cur.x + 1) {
				const d = (cur.x - (r.x + r.width)) + Math.abs(cy - ry) * 0.2;
				if (d < bestDist) { bestDist = d; best = r; }
			} else if (dir === 'l' && r.x >= cur.x + cur.width) {
				const d = (r.x - (cur.x + cur.width)) + Math.abs(cy - ry) * 0.2;
				if (d < bestDist) { bestDist = d; best = r; }
			} else if (dir === 'k' && r.y + r.height <= cur.y + 1) {
				const d = (cur.y - (r.y + r.height)) + Math.abs(cx - rx) * 0.2;
				if (d < bestDist) { bestDist = d; best = r; }
			} else if (dir === 'j' && r.y >= cur.y + cur.height) {
				const d = (r.y - (cur.y + cur.height)) + Math.abs(cx - rx) * 0.2;
				if (d < bestDist) { bestDist = d; best = r; }
			}
		}
		if (best) tab.activeWinId = best.winId;
	}

	function handleSetCommand(args: string): void {
		const tokens = args.trim().split(/\s+/).filter(Boolean);
		if (tokens.length === 0) {
			setMsg(
				`nu=${options.number} rnu=${options.relativenumber} cul=${options.cursorline} ts=${options.tabstop} sw=${options.shiftwidth} et=${options.expandtab} wrap=${options.wrap} ic=${options.ignorecase} hls=${options.hlsearch}`,
			);
			return;
		}
		for (const raw of tokens) {
			const eqIdx = raw.indexOf('=');
			if (eqIdx >= 0) {
				const k = raw.slice(0, eqIdx);
				const v = raw.slice(eqIdx + 1);
				const n = parseInt(v, 10);
				if ((k === 'ts' || k === 'tabstop') && n >= 1 && n <= 32) {
					options.tabstop = n;
				} else if ((k === 'sw' || k === 'shiftwidth') && n >= 1 && n <= 32) {
					options.shiftwidth = n;
				} else {
					setMsg(`E518: Unknown option: ${raw}`, true);
					return;
				}
				continue;
			}
			const isQuery = raw.endsWith('?');
			const isNo = raw.startsWith('no') && !isQuery;
			const key = isQuery ? raw.slice(0, -1) : isNo ? raw.slice(2) : raw;
			const val = !isNo;

			switch (key) {
				case 'nu': case 'number':
					if (isQuery) { setMsg(options.number ? '  number' : 'nonumber'); return; }
					options.number = val;
					break;
				case 'rnu': case 'relativenumber':
					if (isQuery) { setMsg(options.relativenumber ? '  relativenumber' : 'norelativenumber'); return; }
					options.relativenumber = val;
					break;
				case 'cul': case 'cursorline':
					if (isQuery) { setMsg(options.cursorline ? '  cursorline' : 'nocursorline'); return; }
					options.cursorline = val;
					break;
				case 'et': case 'expandtab':
					if (isQuery) { setMsg(options.expandtab ? '  expandtab' : 'noexpandtab'); return; }
					options.expandtab = val;
					break;
				case 'wrap':
					if (isQuery) { setMsg(options.wrap ? '  wrap' : 'nowrap'); return; }
					options.wrap = val;
					break;
				case 'ic': case 'ignorecase':
					if (isQuery) { setMsg(options.ignorecase ? '  ignorecase' : 'noignorecase'); return; }
					options.ignorecase = val;
					break;
				case 'hls': case 'hlsearch':
					if (isQuery) { setMsg(options.hlsearch ? '  hlsearch' : 'nohlsearch'); return; }
					options.hlsearch = val;
					if (!val) options.hlsActive = false;
					break;
				case 'ts': case 'tabstop':
					if (isQuery) { setMsg(`  tabstop=${options.tabstop}`); return; }
					break;
				case 'sw': case 'shiftwidth':
					if (isQuery) { setMsg(`  shiftwidth=${options.shiftwidth}`); return; }
					break;
				default:
					setMsg(`E518: Unknown option: ${raw}`, true);
					return;
			}
		}
	}

	function executeSubstitute(rawCmd: string): boolean {
		const m = rawCmd.match(/^(%|'<'?,'>'|\d+(?:,\d+)?|\.)?s([^A-Za-z0-9\s\\])((?:\\.|[^])*?)\2((?:\\.|[^])*?)(?:\2([gi]*))?$/);
		if (!m) return false;
		const rangeSpec = m[1] ?? '.';
		const pat = m[3];
		const rep = m[4];
		const flags = m[5] ?? '';
		const b = activeBuf();
		const w = activeWin();

		let r1 = w.row;
		let r2 = w.row;
		if (rangeSpec === '%') {
			r1 = 0;
			r2 = b.buf.lineCount - 1;
		} else if (rangeSpec.includes("'<")) {
			r1 = Math.min(visualAnchorRow, w.row);
			r2 = Math.max(visualAnchorRow, w.row);
		} else if (rangeSpec.includes(',')) {
			const [a, c] = rangeSpec.split(',');
			r1 = Math.max(0, Math.min(b.buf.lineCount - 1, parseInt(a, 10) - 1));
			r2 = Math.max(0, Math.min(b.buf.lineCount - 1, parseInt(c, 10) - 1));
		} else if (/^\d+$/.test(rangeSpec)) {
			r1 = r2 = Math.max(0, Math.min(b.buf.lineCount - 1, parseInt(rangeSpec, 10) - 1));
		}

		const reFlags = (flags.includes('g') ? 'g' : '') + (flags.includes('i') || options.ignorecase ? 'i' : '');
		let re: RegExp;
		try {
			re = new RegExp(pat, reFlags);
		} catch (e) {
			setMsg(`E55: Invalid regex: ${(e as Error).message}`, true);
			return true;
		}

		let totalSubs = 0;
		let linesChanged = 0;
		b.buf.checkpoint(w.row, w.col, 'substitute');
		for (let r = r1; r <= r2; r++) {
			const orig = b.buf.line(r);
			let countInLine = 0;
			const next = orig.replace(re, (...args) => {
				countInLine++;
				const match = args[0] as string;
				return rep.replace(/&/g, match);
			});
			if (countInLine > 0) {
				b.buf.lines[r] = next;
				totalSubs += countInLine;
				linesChanged++;
			}
		}
		if (totalSubs > 0) {
			b.buf.modified = true;
			b.showIntro = false;
			setMsg(`${totalSubs} substitutions on ${linesChanged} lines`);
		} else {
			setMsg(`E486: Pattern not found: ${pat}`, true);
		}
		return true;
	}

	async function executeExCommand(rawInput: string): Promise<void> {
		const trimmed = rawInput.trim();
		if (!trimmed) return;

		// Shell command: :!cmd
		if (trimmed.startsWith('!')) {
			const shellCmd = trimmed.slice(1).trim();
			if (!shellCmd) {
				setMsg('E34: No previous command', true);
				return;
			}
			if (io.exec) {
				try {
					const res = await io.exec(shellCmd);
					const firstLine = res.output.trim().split('\n')[0] ?? '';
					if (res.status === 0) {
						setMsg(firstLine ? `!${shellCmd}: ${firstLine}` : `!${shellCmd} (exit 0)`);
					} else {
						setMsg(`!${shellCmd} returned ${res.status}${firstLine ? ': ' + firstLine : ''}`, true);
					}
				} catch (e) {
					setMsg(`shell error: ${(e as Error).message}`, true);
				}
			} else {
				setMsg(`:!${shellCmd} (shell exec unavailable in this environment)`);
			}
			return;
		}

		// Line number jump: :42
		if (/^\d+$/.test(trimmed)) {
			const w = activeWin();
			const b = activeBuf();
			const target = Math.max(0, Math.min(b.buf.lineCount - 1, parseInt(trimmed, 10) - 1));
			w.row = target;
			w.col = firstNonBlank(b.buf.line(target));
			return;
		}

		// Substitute: :%s/a/b/g
		if (executeSubstitute(trimmed)) return;

		// Split command name and args
		const spaceIdx = trimmed.indexOf(' ');
		const cmdToken = spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed;
		const argStr = spaceIdx >= 0 ? trimmed.slice(spaceIdx + 1).trim() : '';
		const force = cmdToken.endsWith('!');
		const cmd = force ? cmdToken.slice(0, -1) : cmdToken;

		switch (cmd) {
			case 'q': case 'quit':
				closeCurrentWindow(force);
				return;
			case 'qa': case 'qall':
				if (!force) {
					for (const b of buffers.values()) {
						if (!b.scratch && b.buf.modified) {
							setMsg('E37: No write since last change (add ! to override)', true);
							return;
						}
					}
				}
				running = false;
				return;
			case 'w': case 'write':
				await writeBuffer(activeBuf(), argStr || undefined, force);
				return;
			case 'wq': case 'x': case 'xit': {
				const b = activeBuf();
				if (cmd === 'wq' || b.buf.modified || argStr) {
					const ok = await writeBuffer(b, argStr || undefined, force);
					if (!ok) return;
				}
				closeCurrentWindow(force);
				return;
			}
			case 'wqa': case 'wqall': case 'xa': {
				for (const b of buffers.values()) {
					if (!b.scratch && b.buf.modified) {
						const ok = await writeBuffer(b, undefined, force);
						if (!ok) return;
					}
				}
				running = false;
				return;
			}
			case 'e': case 'edit': {
				if (!argStr) {
					const cur = activeBuf();
					if (cur.filePath && (force || !cur.buf.modified)) {
						const raw = await io.readFile(cur.filePath);
						cur.buf.load(textDecoder.decode(raw));
						setMsg(`"${cur.displayName}" reloaded`);
					} else if (!force && cur.buf.modified) {
						setMsg('E37: No write since last change (add ! to override)', true);
					}
					return;
				}
				const b = await loadOrCreateBuffer(argStr, false);
				const w = activeWin();
				w.bufId = b.id;
				w.row = b.lastRow;
				w.col = b.lastCol;
				w.topRow = 0;
				w.leftCol = 0;
				clampCursor(w, false);
				return;
			}
			case 'sp': case 'split': {
				const b = argStr ? await loadOrCreateBuffer(argStr, false) : activeBuf();
				splitWindow('hsplit', b.id);
				return;
			}
			case 'vsp': case 'vsplit': {
				const b = argStr ? await loadOrCreateBuffer(argStr, false) : activeBuf();
				splitWindow('vsplit', b.id);
				return;
			}
			case 'only': case 'on': {
				const tab = currentTab();
				const curId = tab.activeWinId;
				for (const wid of listLayoutWindows(tab.root)) {
					if (wid !== curId) windows.delete(wid);
				}
				tab.root = { type: 'leaf', winId: curId };
				return;
			}
			case 'bn': case 'bnext': {
				const ids = [...buffers.keys()];
				if (ids.length <= 1) return;
				const w = activeWin();
				const idx = ids.indexOf(w.bufId);
				const nextId = ids[(idx + 1) % ids.length];
				w.bufId = nextId;
				w.row = buffers.get(nextId)!.lastRow;
				w.col = buffers.get(nextId)!.lastCol;
				clampCursor(w, false);
				return;
			}
			case 'bp': case 'bprev': case 'bprevious': {
				const ids = [...buffers.keys()];
				if (ids.length <= 1) return;
				const w = activeWin();
				const idx = ids.indexOf(w.bufId);
				const prevId = ids[(idx - 1 + ids.length) % ids.length];
				w.bufId = prevId;
				w.row = buffers.get(prevId)!.lastRow;
				w.col = buffers.get(prevId)!.lastCol;
				clampCursor(w, false);
				return;
			}
			case 'b': case 'buffer': {
				if (!argStr) return;
				let target: BufferState | undefined;
				if (/^\d+$/.test(argStr)) {
					target = buffers.get(parseInt(argStr, 10));
				} else {
					for (const b of buffers.values()) {
						if (b.displayName.includes(argStr)) { target = b; break; }
					}
				}
				if (!target) {
					setMsg(`E86: Buffer ${argStr} does not exist`, true);
					return;
				}
				const w = activeWin();
				w.bufId = target.id;
				w.row = target.lastRow;
				w.col = target.lastCol;
				clampCursor(w, false);
				return;
			}
			case 'bd': case 'bdelete': {
				const cur = activeBuf();
				if (!force && !cur.scratch && cur.buf.modified) {
					setMsg('E89: No write since last change for buffer (add ! to override)', true);
					return;
				}
				const ids = [...buffers.keys()];
				if (ids.length <= 1) {
					const fresh = await loadOrCreateBuffer(null, false);
					for (const w of windows.values()) {
						if (w.bufId === cur.id) { w.bufId = fresh.id; w.row = 0; w.col = 0; w.topRow = 0; }
					}
					buffers.delete(cur.id);
					return;
				}
				const idx = ids.indexOf(cur.id);
				const fallbackId = ids[(idx + 1) % ids.length];
				for (const w of windows.values()) {
					if (w.bufId === cur.id) { w.bufId = fallbackId; w.row = 0; w.col = 0; w.topRow = 0; }
				}
				buffers.delete(cur.id);
				return;
			}
			case 'ls': case 'buffers': {
				const curId = activeBuf().id;
				const summary = [...buffers.values()]
					.map(b => `${b.id}${b.id === curId ? '%a' : ' '}${b.buf.modified ? '+' : ' '} "${b.displayName}"`)
					.join(' | ');
				setMsg(summary);
				return;
			}
			case 'tabnew': case 'tabe': case 'tabedit': {
				const b = await loadOrCreateBuffer(argStr || null, false);
				const w = createWindow(b.id);
				tabs.push({ id: nextTabId++, root: { type: 'leaf', winId: w.id }, activeWinId: w.id });
				activeTabIdx = tabs.length - 1;
				return;
			}
			case 'tabc': case 'tabclose': {
				if (tabs.length <= 1) {
					setMsg('E784: Cannot close last tab page', true);
					return;
				}
				const tab = tabs.splice(activeTabIdx, 1)[0];
				for (const wid of listLayoutWindows(tab.root)) windows.delete(wid);
				if (activeTabIdx >= tabs.length) activeTabIdx = tabs.length - 1;
				return;
			}
			case 'tabn': case 'tabnext':
				activeTabIdx = (activeTabIdx + 1) % tabs.length;
				return;
			case 'tabp': case 'tabprevious':
				activeTabIdx = (activeTabIdx - 1 + tabs.length) % tabs.length;
				return;
			case 'colorscheme': case 'colo': {
				if (!argStr) {
					setMsg(theme.name);
					return;
				}
				const next = COLORSCHEMES[argStr.toLowerCase()];
				if (!next) {
					setMsg(`E185: Cannot find color scheme '${argStr}'`, true);
					return;
				}
				theme = next;
				renderer.invalidate();
				setMsg(`colorscheme ${theme.name}`);
				return;
			}
			case 'set': case 'se':
				handleSetCommand(argStr);
				return;
			case 'noh': case 'nohlsearch':
				options.hlsActive = false;
				return;
			case 'checkhealth': {
				const healthBuf = createScratchBuffer(
					'[Health]',
					'checkhealth',
					buildCheckhealthLines(theme.name, cols, rows, buffers.size),
				);
				splitWindow('hsplit', healthBuf.id);
				return;
			}
			case 'h': case 'help': {
				const helpBuf = createScratchBuffer(
					'[Help]',
					'help',
					buildHelpBufferLines(argStr),
				);
				splitWindow('hsplit', helpBuf.id);
				return;
			}
			default:
				setMsg(`E492: Not an editor command: ${trimmed}`, true);
		}
	}

	async function handleKey(ev: KeyEvent): Promise<void> {
		// Record macro keystrokes
		if (recordingMacroReg && !(mode === 'NORMAL' && !pendingPrefix && ev.key === 'q' && !ev.ctrl && !ev.alt)) {
			recordingMacroEvents.push(ev);
		}
		// Record dot-repeat keystrokes while active
		if (recordingDot && !replayingDot) {
			currentDotEvents.push(ev);
		}

		// Mouse click / scroll support
		if (ev.key === 'Mouse' && ev.mouse) {
			if (ev.mouse.release) return;
			const btn = ev.mouse.button;
			const w = activeWin();
			const b = activeBuf();
			if (btn === 64) {
				w.topRow = Math.max(0, w.topRow - 3);
				w.row = Math.max(w.topRow, Math.min(w.row, w.topRow + Math.max(1, getWindowRect(w.id).height - 2)));
				return;
			}
			if (btn === 65) {
				w.topRow = Math.min(Math.max(0, b.buf.lineCount - 1), w.topRow + 3);
				w.row = Math.max(w.topRow, Math.min(b.buf.lineCount - 1, w.row));
				return;
			}
			if ((btn & 3) === 0) {
				const rects = getTabRects();
				for (const r of rects) {
					if (ev.mouse.col >= r.x && ev.mouse.col < r.x + r.width && ev.mouse.row >= r.y && ev.mouse.row < r.y + r.height - 1) {
						currentTab().activeWinId = r.winId;
						const tw = windows.get(r.winId)!;
						const tb = buffers.get(tw.bufId)!;
						const gw = gutterWidth(tb);
						tw.row = Math.max(0, Math.min(tb.buf.lineCount - 1, tw.topRow + (ev.mouse.row - r.y)));
						const clickVCol = Math.max(0, ev.mouse.col - r.x - gw + tw.leftCol);
						tw.col = charIdxOfVisualCol(tb.buf.line(tw.row), clickVCol, options.tabstop);
						clampCursor(tw, mode === 'INSERT');
						break;
					}
				}
			}
			return;
		}

		if (mode === 'COMMAND' || mode === 'SEARCH_FWD' || mode === 'SEARCH_BWD') {
			await handleCommandKey(ev);
			return;
		}
		if (mode === 'INSERT') {
			handleInsertKey(ev);
			return;
		}
		if (mode === 'REPLACE') {
			handleReplaceKey(ev);
			return;
		}
		if (mode === 'VISUAL' || mode === 'V-LINE' || mode === 'V-BLOCK') {
			await handleVisualKey(ev);
			return;
		}
		await handleNormalKey(ev);
	}

	async function handleCommandKey(ev: KeyEvent): Promise<void> {
		if (ev.key === 'Escape' || (ev.ctrl && (ev.key === 'c' || ev.key === '['))) {
			mode = 'NORMAL';
			cmdBuffer = '';
			cmdCursor = 0;
			setMsg('');
			return;
		}
		if (ev.key === 'Enter') {
			const input = cmdBuffer;
			const curMode = mode;
			mode = 'NORMAL';
			cmdBuffer = '';
			cmdCursor = 0;
			if (input) {
				cmdHistory.push(input);
				cmdHistIdx = -1;
			}
			if (curMode === 'COMMAND') {
				await executeExCommand(input);
			} else {
				const dir: 1 | -1 = curMode === 'SEARCH_FWD' ? 1 : -1;
				if (input) lastSearch = input;
				lastSearchDir = dir;
				const w = activeWin();
				searchPattern(lastSearch, dir, w.row, w.col);
			}
			return;
		}
		if (ev.key === 'Backspace') {
			if (cmdCursor > 0) {
				cmdBuffer = cmdBuffer.slice(0, cmdCursor - 1) + cmdBuffer.slice(cmdCursor);
				cmdCursor--;
			} else if (cmdBuffer.length === 0) {
				mode = 'NORMAL';
			}
			return;
		}
		if (ev.key === 'Left') { cmdCursor = Math.max(0, cmdCursor - 1); return; }
		if (ev.key === 'Right') { cmdCursor = Math.min(cmdBuffer.length, cmdCursor + 1); return; }
		if (ev.key === 'Home' || (ev.ctrl && ev.key === 'a')) { cmdCursor = 0; return; }
		if (ev.key === 'End' || (ev.ctrl && ev.key === 'e')) { cmdCursor = cmdBuffer.length; return; }
		if (ev.key === 'Up' && cmdHistory.length > 0) {
			if (cmdHistIdx < 0) cmdHistIdx = cmdHistory.length - 1;
			else if (cmdHistIdx > 0) cmdHistIdx--;
			cmdBuffer = cmdHistory[cmdHistIdx];
			cmdCursor = cmdBuffer.length;
			return;
		}
		if (ev.key === 'Down' && cmdHistIdx >= 0) {
			if (cmdHistIdx + 1 < cmdHistory.length) {
				cmdHistIdx++;
				cmdBuffer = cmdHistory[cmdHistIdx];
			} else {
				cmdHistIdx = -1;
				cmdBuffer = '';
			}
			cmdCursor = cmdBuffer.length;
			return;
		}
		if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
			cmdBuffer = cmdBuffer.slice(0, cmdCursor) + ev.key + cmdBuffer.slice(cmdCursor);
			cmdCursor++;
		}
	}

	function handleInsertKey(ev: KeyEvent): void {
		const b = activeBuf();
		const w = activeWin();
		if (ev.key === 'Escape' || (ev.ctrl && (ev.key === 'c' || ev.key === '['))) {
			mode = 'NORMAL';
			if (blockEdit && blockEdit.typed.length > 0) {
				for (let r = blockEdit.minRow + 1; r <= blockEdit.maxRow; r++) {
					const l = b.buf.line(r);
					const c = Math.min(blockEdit.col, l.length);
					b.buf.lines[r] = l.slice(0, c) + blockEdit.typed + l.slice(c);
				}
				b.buf.modified = true;
			}
			blockEdit = null;
			if (w.col > 0) w.col--;
			clampCursor(w, false);
			b.buf.breakUndoCoalesce();
			finishDotRecord();
			return;
		}
		b.showIntro = false;
		if (ev.key === 'Enter') {
			b.buf.checkpoint(w.row, w.col, 'insert-nl');
			const pos = b.buf.insertNewline(w.row, w.col, true);
			w.row = pos.row;
			w.col = pos.col;
			return;
		}
		if (ev.key === 'Backspace') {
			b.buf.checkpoint(w.row, w.col, 'insert-bs', true);
			const pos = b.buf.deleteBackward(w.row, w.col);
			w.row = pos.row;
			w.col = pos.col;
			if (blockEdit && blockEdit.typed.length > 0) blockEdit.typed = blockEdit.typed.slice(0, -1);
			return;
		}
		if (ev.key === 'Delete') {
			b.buf.checkpoint(w.row, w.col, 'insert-del', true);
			b.buf.deleteForward(w.row, w.col);
			return;
		}
		if (ev.key === 'Tab') {
			b.buf.checkpoint(w.row, w.col, 'insert-char', true);
			const text = options.expandtab ? ' '.repeat(options.tabstop) : '\t';
			const pos = b.buf.insertText(w.row, w.col, text);
			w.row = pos.row;
			w.col = pos.col;
			if (blockEdit) blockEdit.typed += text;
			return;
		}
		if (ev.key === 'Left') { w.col = Math.max(0, w.col - 1); return; }
		if (ev.key === 'Right') { w.col = Math.min(b.buf.line(w.row).length, w.col + 1); return; }
		if (ev.key === 'Up') { w.row = Math.max(0, w.row - 1); clampCursor(w, true); return; }
		if (ev.key === 'Down') { w.row = Math.min(b.buf.lineCount - 1, w.row + 1); clampCursor(w, true); return; }
		if (ev.key === 'Home') { w.col = 0; return; }
		if (ev.key === 'End') { w.col = b.buf.line(w.row).length; return; }

		if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
			b.buf.checkpoint(w.row, w.col, 'insert-char', true);
			const pos = b.buf.insertText(w.row, w.col, ev.key);
			w.row = pos.row;
			w.col = pos.col;
			if (blockEdit) blockEdit.typed += ev.key;
		}
	}

	function handleReplaceKey(ev: KeyEvent): void {
		const b = activeBuf();
		const w = activeWin();
		if (ev.key === 'Escape' || (ev.ctrl && (ev.key === 'c' || ev.key === '['))) {
			mode = 'NORMAL';
			replaceOrigStack = [];
			if (w.col > 0) w.col--;
			clampCursor(w, false);
			b.buf.breakUndoCoalesce();
			finishDotRecord();
			return;
		}
		b.showIntro = false;
		if (ev.key === 'Backspace') {
			const prev = replaceOrigStack.pop();
			if (prev) {
				const line = b.buf.line(prev.row);
				if (prev.prev === null) {
					b.buf.lines[prev.row] = line.slice(0, prev.col) + line.slice(prev.col + 1);
				} else {
					b.buf.lines[prev.row] = line.slice(0, prev.col) + prev.prev + line.slice(prev.col + 1);
				}
				b.buf.modified = true;
				w.row = prev.row;
				w.col = prev.col;
			} else if (w.col > 0) {
				w.col--;
			}
			return;
		}
		if (ev.key === 'Enter') {
			b.buf.checkpoint(w.row, w.col, 'replace-nl');
			const pos = b.buf.insertNewline(w.row, w.col, false);
			w.row = pos.row;
			w.col = pos.col;
			return;
		}
		if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
			b.buf.checkpoint(w.row, w.col, 'replace-char', true);
			const line = b.buf.line(w.row);
			if (w.col < line.length) {
				replaceOrigStack.push({ row: w.row, col: w.col, prev: line[w.col] });
				b.buf.lines[w.row] = line.slice(0, w.col) + ev.key + line.slice(w.col + 1);
				b.buf.modified = true;
				w.col++;
			} else {
				replaceOrigStack.push({ row: w.row, col: w.col, prev: null });
				const pos = b.buf.insertText(w.row, w.col, ev.key);
				w.row = pos.row;
				w.col = pos.col;
			}
		}
	}

	function getVisualBounds(): { r1: number; c1: number; r2: number; c2: number } {
		const w = activeWin();
		if (mode === 'V-BLOCK') {
			return {
				r1: Math.min(visualAnchorRow, w.row),
				c1: Math.min(visualAnchorCol, w.col),
				r2: Math.max(visualAnchorRow, w.row),
				c2: Math.max(visualAnchorCol, w.col),
			};
		}
		if (visualAnchorRow < w.row || (visualAnchorRow === w.row && visualAnchorCol <= w.col)) {
			return { r1: visualAnchorRow, c1: visualAnchorCol, r2: w.row, c2: w.col };
		}
		return { r1: w.row, c1: w.col, r2: visualAnchorRow, c2: visualAnchorCol };
	}

	async function handleVisualKey(ev: KeyEvent): Promise<void> {
		const b = activeBuf();
		const w = activeWin();

		if (ev.key === 'Escape' || (ev.ctrl && (ev.key === 'c' || ev.key === '['))) {
			mode = 'NORMAL';
			resetPending();
			return;
		}

		// Text object selection in Visual mode (viw, va", etc.)
		if (pendingTextObj) {
			const objKind = pendingTextObj;
			pendingTextObj = '';
			const range = findTextObject(b.buf, w.row, w.col, objKind, ev.key);
			if (range) {
				visualAnchorRow = range.startRow;
				visualAnchorCol = range.startCol;
				w.row = range.endRow;
				w.col = Math.max(0, range.endCol - 1);
			}
			return;
		}

		if (pendingPrefix === 'g') {
			pendingPrefix = '';
			if (ev.key === 'g') { w.row = 0; w.col = 0; return; }
			if (ev.key === 'c') {
				const bounds = getVisualBounds();
				applyOperatorOnLines('gc', bounds.r1, bounds.r2);
				mode = 'NORMAL';
				return;
			}
			if (ev.key === 'u' || ev.key === 'U' || ev.key === '~') {
				const op = ev.key === 'u' ? 'gu' : ev.key === 'U' ? 'gU' : 'g~';
				const bounds = getVisualBounds();
				if (mode === 'V-LINE') {
					applyOperatorOnLines(op, bounds.r1, bounds.r2);
				} else {
					applyOperatorOnRange(op, { startRow: bounds.r1, startCol: bounds.c1, endRow: bounds.r2, endCol: bounds.c2 + 1 });
				}
				mode = 'NORMAL';
				return;
			}
			return;
		}

		if (ev.key === 'i' || ev.key === 'a') {
			if (mode !== 'V-BLOCK') {
				pendingTextObj = ev.key;
				return;
			}
		}

		if (ev.key === 'g' && !ev.ctrl) { pendingPrefix = 'g'; return; }
		if (ev.key === ':' && !ev.ctrl) {
			mode = 'COMMAND';
			cmdBuffer = "'<,'>";
			cmdCursor = cmdBuffer.length;
			return;
		}

		// Mode switches
		if (ev.key === 'v' && !ev.ctrl) { mode = mode === 'VISUAL' ? 'NORMAL' : 'VISUAL'; return; }
		if (ev.key === 'V' && !ev.ctrl) { mode = mode === 'V-LINE' ? 'NORMAL' : 'V-LINE'; return; }
		if (ev.ctrl && ev.key === 'v') { mode = mode === 'V-BLOCK' ? 'NORMAL' : 'V-BLOCK'; return; }

		// Operators on visual selection
		if (ev.key === 'd' || ev.key === 'x' || ev.key === 'c' || ev.key === 'y' || ev.key === '>' || ev.key === '<' || ev.key === '=' || ev.key === '~' || ev.key === 'u' || ev.key === 'U' || (mode === 'V-BLOCK' && (ev.key === 'I' || ev.key === 'A'))) {
			const bounds = getVisualBounds();
			if (mode === 'V-BLOCK') {
				if (ev.key === 'I' || ev.key === 'A') {
					b.showIntro = false;
					b.buf.checkpoint(w.row, w.col, 'vblock-edit');
					const targetCol = ev.key === 'A' ? bounds.c2 + 1 : bounds.c1;
					blockEdit = { minRow: bounds.r1, maxRow: bounds.r2, col: targetCol, insertKind: ev.key, typed: '' };
					w.row = bounds.r1;
					w.col = Math.min(targetCol, b.buf.line(bounds.r1).length);
					mode = 'INSERT';
					return;
				}
				if (ev.key === 'y') {
					const blockLines: string[] = [];
					for (let r = bounds.r1; r <= bounds.r2; r++) {
						blockLines.push(b.buf.line(r).slice(bounds.c1, bounds.c2 + 1));
					}
					setRegister(selectedRegister, { text: blockLines.join('\n'), linewise: false, blockwise: true, blockLines });
					setMsg(`block of ${blockLines.length} lines yanked`);
					mode = 'NORMAL';
					return;
				}
				if (ev.key === 'd' || ev.key === 'x' || ev.key === 'c') {
					b.showIntro = false;
					b.buf.checkpoint(w.row, w.col, 'vblock-del');
					const blockLines: string[] = [];
					for (let r = bounds.r1; r <= bounds.r2; r++) {
						const l = b.buf.line(r);
						blockLines.push(l.slice(bounds.c1, bounds.c2 + 1));
						b.buf.lines[r] = l.slice(0, bounds.c1) + l.slice(bounds.c2 + 1);
					}
					b.buf.modified = true;
					setRegister(selectedRegister, { text: blockLines.join('\n'), linewise: false, blockwise: true, blockLines });
					w.row = bounds.r1;
					w.col = Math.min(bounds.c1, b.buf.line(bounds.r1).length);
					if (ev.key === 'c') {
						blockEdit = { minRow: bounds.r1, maxRow: bounds.r2, col: bounds.c1, insertKind: 'c', typed: '' };
						mode = 'INSERT';
					} else {
						clampCursor(w, false);
						mode = 'NORMAL';
					}
					return;
				}
			}

			const op: OperatorKind =
				ev.key === 'x' ? 'd' :
				ev.key === '~' ? 'g~' :
				ev.key === 'u' ? 'gu' :
				ev.key === 'U' ? 'gU' :
				(ev.key as OperatorKind);

			if (mode === 'V-LINE') {
				applyOperatorOnLines(op, bounds.r1, bounds.r2);
			} else {
				applyOperatorOnRange(op, {
					startRow: bounds.r1,
					startCol: bounds.c1,
					endRow: bounds.r2,
					endCol: bounds.c2 + 1,
				});
			}
			if (op !== 'c') mode = 'NORMAL';
			return;
		}

		// Motions inside Visual mode
		executeMotion(ev);
	}

	function executeMotion(ev: KeyEvent): boolean {
		const b = activeBuf();
		const w = activeWin();
		const rect = getWindowRect(w.id);
		const textH = Math.max(1, rect.height - 1);
		const count = consumeCount(1);

		if (ev.ctrl) {
			if (ev.key === 'd') {
				const step = Math.max(1, Math.floor(textH / 2)) * count;
				w.row = Math.min(b.buf.lineCount - 1, w.row + step);
				w.topRow = Math.min(Math.max(0, b.buf.lineCount - 1), w.topRow + step);
				w.col = firstNonBlank(b.buf.line(w.row));
				return true;
			}
			if (ev.key === 'u') {
				const step = Math.max(1, Math.floor(textH / 2)) * count;
				w.row = Math.max(0, w.row - step);
				w.topRow = Math.max(0, w.topRow - step);
				w.col = firstNonBlank(b.buf.line(w.row));
				return true;
			}
			if (ev.key === 'f') {
				const step = Math.max(1, textH - 2) * count;
				w.row = Math.min(b.buf.lineCount - 1, w.row + step);
				w.topRow = Math.min(Math.max(0, b.buf.lineCount - 1), w.topRow + step);
				w.col = firstNonBlank(b.buf.line(w.row));
				return true;
			}
			if (ev.key === 'b') {
				const step = Math.max(1, textH - 2) * count;
				w.row = Math.max(0, w.row - step);
				w.topRow = Math.max(0, w.topRow - step);
				w.col = firstNonBlank(b.buf.line(w.row));
				return true;
			}
			return false;
		}

		switch (ev.key) {
			case 'h': case 'Left':
				w.col = Math.max(0, w.col - count);
				w.desiredCol = visualColOf(b.buf.line(w.row), w.col, options.tabstop);
				return true;
			case 'l': case 'Right':
				w.col = Math.min(Math.max(0, b.buf.line(w.row).length - 1), w.col + count);
				w.desiredCol = visualColOf(b.buf.line(w.row), w.col, options.tabstop);
				return true;
			case 'j': case 'Down':
				w.row = Math.min(b.buf.lineCount - 1, w.row + count);
				w.col = charIdxOfVisualCol(b.buf.line(w.row), w.desiredCol, options.tabstop);
				clampCursor(w, false);
				return true;
			case 'k': case 'Up':
				w.row = Math.max(0, w.row - count);
				w.col = charIdxOfVisualCol(b.buf.line(w.row), w.desiredCol, options.tabstop);
				clampCursor(w, false);
				return true;
			case '0': case 'Home':
				w.col = 0;
				w.desiredCol = 0;
				return true;
			case '^':
				w.col = firstNonBlank(b.buf.line(w.row));
				w.desiredCol = visualColOf(b.buf.line(w.row), w.col, options.tabstop);
				return true;
			case '$': case 'End':
				w.col = Math.max(0, b.buf.line(w.row).length - 1);
				w.desiredCol = 1e9;
				return true;
			case 'w': case 'W':
			case 'b': case 'B':
			case 'e': case 'E': {
				const big = ev.key === 'W' || ev.key === 'B' || ev.key === 'E';
				const kind = ev.key.toLowerCase() as 'w' | 'b' | 'e';
				let pos = { row: w.row, col: w.col };
				for (let n = 0; n < count; n++) pos = findWordMotion(b.buf, pos.row, pos.col, kind, big);
				w.row = pos.row;
				w.col = pos.col;
				w.desiredCol = visualColOf(b.buf.line(w.row), w.col, options.tabstop);
				return true;
			}
			case 'G':
				w.row = countStr ? Math.min(b.buf.lineCount - 1, Math.max(0, count - 1)) : b.buf.lineCount - 1;
				w.col = firstNonBlank(b.buf.line(w.row));
				return true;
			case 'H':
				w.row = Math.min(b.buf.lineCount - 1, w.topRow + count - 1);
				w.col = firstNonBlank(b.buf.line(w.row));
				return true;
			case 'M':
				w.row = Math.min(b.buf.lineCount - 1, w.topRow + Math.floor(Math.min(textH, b.buf.lineCount - w.topRow) / 2));
				w.col = firstNonBlank(b.buf.line(w.row));
				return true;
			case 'L':
				w.row = Math.max(w.topRow, Math.min(b.buf.lineCount - 1, w.topRow + textH - count));
				w.col = firstNonBlank(b.buf.line(w.row));
				return true;
			case '%': {
				const match = findMatchingBracket(b.buf, w.row, w.col);
				if (match) {
					w.row = match.row;
					w.col = match.col;
					w.desiredCol = visualColOf(b.buf.line(w.row), w.col, options.tabstop);
				}
				return true;
			}
			case '{':
				for (let n = 0; n < count; n++) w.row = findParagraph(b.buf, w.row, -1);
				w.col = 0;
				return true;
			case '}':
				for (let n = 0; n < count; n++) w.row = findParagraph(b.buf, w.row, 1);
				w.col = 0;
				return true;
			case ';':
			case ',':
				if (lastFind) {
					let kind = lastFind.kind;
					if (ev.key === ',') {
						kind = kind === 'f' ? 'F' : kind === 'F' ? 'f' : kind === 't' ? 'T' : 't';
					}
					const nextCol = findCharOnLine(b.buf.line(w.row), w.col, kind, lastFind.ch, count);
					if (nextCol !== null) {
						w.col = nextCol;
						w.desiredCol = visualColOf(b.buf.line(w.row), w.col, options.tabstop);
					}
				}
				return true;
			case 'PageDown': {
				const step = Math.max(1, textH - 2) * count;
				w.row = Math.min(b.buf.lineCount - 1, w.row + step);
				w.topRow = Math.min(Math.max(0, b.buf.lineCount - 1), w.topRow + step);
				clampCursor(w, false);
				return true;
			}
			case 'PageUp': {
				const step = Math.max(1, textH - 2) * count;
				w.row = Math.max(0, w.row - step);
				w.topRow = Math.max(0, w.topRow - step);
				clampCursor(w, false);
				return true;
			}
			default:
				return false;
		}
	}

	async function handleNormalKey(ev: KeyEvent): Promise<void> {
		const b = activeBuf();
		const w = activeWin();

		if (ev.key === 'Escape' || (ev.ctrl && ev.key === 'c')) {
			resetPending();
			setMsg('');
			return;
		}

		// Handle pending single-char prefixes first
		if (pendingPrefix) {
			const pref = pendingPrefix;
			pendingPrefix = '';

			if (pref === 'Ctrl-w') {
				if (ev.key === 'h' || ev.key === 'j' || ev.key === 'k' || ev.key === 'l' || ev.key === 'w' || ev.key === 'W') {
					navigateWindow(ev.key);
				} else if (ev.key === 'q' || ev.key === 'c') {
					closeCurrentWindow(false);
				} else if (ev.key === 's' || (ev.ctrl && ev.key === 's')) {
					splitWindow('hsplit', b.id);
				} else if (ev.key === 'v' || (ev.ctrl && ev.key === 'v')) {
					splitWindow('vsplit', b.id);
				} else if (ev.key === 'o') {
					await executeExCommand('only');
				}
				return;
			}

			if (pref === '"') {
				if (ev.key.length === 1) selectedRegister = ev.key;
				return;
			}

			if (pref === 'm') {
				if (ev.key >= 'a' && ev.key <= 'z') {
					b.marks.set(ev.key, { row: w.row, col: w.col });
				}
				return;
			}

			if (pref === "'" || pref === '`') {
				const mark = b.marks.get(ev.key);
				if (mark) {
					w.row = Math.min(b.buf.lineCount - 1, mark.row);
					w.col = pref === "'" ? firstNonBlank(b.buf.line(w.row)) : Math.min(Math.max(0, b.buf.line(w.row).length - 1), mark.col);
				} else {
					setMsg(`E20: Mark not set: ${ev.key}`, true);
				}
				return;
			}

			if (pref === 'q') {
				if (ev.key >= 'a' && ev.key <= 'z') {
					recordingMacroReg = ev.key;
					recordingMacroEvents = [];
					setMsg(`recording @${ev.key}`);
				}
				return;
			}

			if (pref === '@') {
				const reg = ev.key === '@' ? lastPlayedMacroReg : ev.key;
				if (!reg) return;
				const seq = macros.get(reg);
				if (!seq || seq.length === 0) return;
				if (macroDepth >= 8) { setMsg('Macro recursion limit reached', true); return; }
				lastPlayedMacroReg = reg;
				const count = consumeCount(1);
				macroDepth++;
				try {
					for (let n = 0; n < count; n++) {
						for (const mev of seq) await handleKey(mev);
					}
				} finally {
					macroDepth--;
				}
				return;
			}

			if (pref === 'r') {
				if (!ev.ctrl && !ev.alt && ev.key.length === 1) {
					const count = consumeCount(1);
					const line = b.buf.line(w.row);
					if (w.col + count <= line.length) {
						startDotRecord({ key: 'r', ctrl: false, alt: false, shift: false });
						if (!replayingDot) currentDotEvents.push(ev);
						b.showIntro = false;
						b.buf.checkpoint(w.row, w.col, 'replace');
						b.buf.lines[w.row] = line.slice(0, w.col) + ev.key.repeat(count) + line.slice(w.col + count);
						b.buf.modified = true;
						w.col = w.col + count - 1;
						finishDotRecord();
					}
				}
				return;
			}

			if (pref === 'f' || pref === 'F' || pref === 't' || pref === 'T') {
				if (ev.key.length === 1) {
					const count = consumeCount(1);
					lastFind = { kind: pref, ch: ev.key };
					const nextCol = findCharOnLine(b.buf.line(w.row), w.col, pref, ev.key, count);
					if (nextCol !== null) {
						if (pendingOp) {
							const op = pendingOp;
							pendingOp = '';
							const s = Math.min(w.col, nextCol);
							const e = Math.max(w.col, nextCol) + (pref === 'f' || pref === 't' ? 1 : 0);
							applyOperatorOnRange(op, { startRow: w.row, startCol: s, endRow: w.row, endCol: e });
						} else {
							w.col = nextCol;
							w.desiredCol = visualColOf(b.buf.line(w.row), w.col, options.tabstop);
						}
					} else {
						pendingOp = '';
					}
				}
				return;
			}

			if (pref === 'z') {
				const rect = getWindowRect(w.id);
				const textH = Math.max(1, rect.height - 1);
				if (ev.key === 'z') w.topRow = Math.max(0, w.row - Math.floor(textH / 2));
				else if (ev.key === 't') w.topRow = w.row;
				else if (ev.key === 'b') w.topRow = Math.max(0, w.row - textH + 1);
				return;
			}

			if (pref === 'g') {
				if (ev.key === 'g') {
					const n = countStr ? parseInt(countStr, 10) : 1;
					countStr = '';
					const targetRow = Math.max(0, Math.min(b.buf.lineCount - 1, n - 1));
					if (pendingOp) {
						const op = pendingOp;
						pendingOp = '';
						applyOperatorOnLines(op, w.row, targetRow);
					} else {
						w.row = targetRow;
						w.col = firstNonBlank(b.buf.line(w.row));
					}
					return;
				}
				if (ev.key === 't') {
					activeTabIdx = (activeTabIdx + 1) % tabs.length;
					return;
				}
				if (ev.key === 'T') {
					activeTabIdx = (activeTabIdx - 1 + tabs.length) % tabs.length;
					return;
				}
				if (ev.key === 'c') {
					if (pendingOp === 'gc') {
						const count = consumeCount(1);
						pendingOp = '';
						applyOperatorOnLines('gc', w.row, Math.min(b.buf.lineCount - 1, w.row + count - 1));
					} else {
						pendingOp = 'gc';
					}
					return;
				}
				if (ev.key === 'u') {
					if (pendingOp === 'gu') {
						const count = consumeCount(1);
						pendingOp = '';
						applyOperatorOnLines('gu', w.row, Math.min(b.buf.lineCount - 1, w.row + count - 1));
					} else {
						pendingOp = 'gu';
					}
					return;
				}
				if (ev.key === 'U') {
					if (pendingOp === 'gU') {
						const count = consumeCount(1);
						pendingOp = '';
						applyOperatorOnLines('gU', w.row, Math.min(b.buf.lineCount - 1, w.row + count - 1));
					} else {
						pendingOp = 'gU';
					}
					return;
				}
				if (ev.key === '~') {
					if (pendingOp === 'g~') {
						const count = consumeCount(1);
						pendingOp = '';
						applyOperatorOnLines('g~', w.row, Math.min(b.buf.lineCount - 1, w.row + count - 1));
					} else {
						pendingOp = 'g~';
					}
					return;
				}
				return;
			}
		}

		// Handle pending text object after operator (e.g. diw, ci", ya(, gci{)
		if (pendingTextObj && pendingOp) {
			const objKind = pendingTextObj;
			const op = pendingOp;
			pendingTextObj = '';
			pendingOp = '';
			countStr = '';
			const range = findTextObject(b.buf, w.row, w.col, objKind, ev.key);
			if (range) {
				if (!replayingDot) {
					lastDotEvents = [
						...(op.length === 2 ? [{ key: op[0], ctrl: false, alt: false, shift: false }, { key: op[1], ctrl: false, alt: false, shift: false }] : [{ key: op, ctrl: false, alt: false, shift: false }]),
						{ key: objKind, ctrl: false, alt: false, shift: false },
						ev,
					];
					if (op === 'c') {
						recordingDot = true;
						currentDotEvents = lastDotEvents.slice();
					}
				}
				applyOperatorOnRange(op, range);
			}
			return;
		}

		// Accumulate count digits (0 is motion when no count yet)
		if (!ev.ctrl && !ev.alt && ev.key >= '0' && ev.key <= '9') {
			if (ev.key !== '0' || countStr.length > 0) {
				if (countStr.length < 6) countStr += ev.key;
				return;
			}
		}

		// Operator-pending mode
		if (pendingOp) {
			const op = pendingOp;
			// Linewise doubled operator: dd, cc, yy, >>, <<, ==, gcc, guu, gUU
			if (
				ev.key === op ||
				(op === 'gc' && ev.key === 'c') ||
				(op === 'gu' && ev.key === 'u') ||
				(op === 'gU' && ev.key === 'U') ||
				(op === 'g~' && ev.key === '~')
			) {
				const count = consumeCount(1);
				pendingOp = '';
				if (!replayingDot) {
					lastDotEvents = op.length === 2
						? [{ key: op[0], ctrl: false, alt: false, shift: false }, { key: op[1], ctrl: false, alt: false, shift: false }, ev]
						: [{ key: op, ctrl: false, alt: false, shift: false }, ev];
					if (op === 'c') {
						recordingDot = true;
						currentDotEvents = lastDotEvents.slice();
					}
				}
				applyOperatorOnLines(op, w.row, Math.min(b.buf.lineCount - 1, w.row + count - 1));
				return;
			}
			// Text object starter: i / a
			if (ev.key === 'i' || ev.key === 'a') {
				pendingTextObj = ev.key;
				return;
			}
			if (ev.key === 'f' || ev.key === 'F' || ev.key === 't' || ev.key === 'T' || ev.key === 'g') {
				pendingPrefix = ev.key;
				return;
			}

			// Operator + motion
			const startRow = w.row;
			const startCol = w.col;
			const isLinewiseMotion = ev.key === 'j' || ev.key === 'k' || ev.key === 'G' || ev.key === '{' || ev.key === '}';
			const isInclusive = ev.key === 'e' || ev.key === 'E' || ev.key === '$' || ev.key === '%';
			const moved = executeMotion(ev);
			pendingOp = '';
			if (!moved) return;

			if (isLinewiseMotion) {
				applyOperatorOnLines(op, startRow, w.row);
			} else {
				let r1 = startRow, c1 = startCol, r2 = w.row, c2 = w.col;
				if (r1 > r2 || (r1 === r2 && c1 > c2)) {
					[r1, c1, r2, c2] = [r2, c2, r1, c1];
				}
				if (isInclusive) c2 = Math.min(b.buf.line(r2).length, c2 + 1);
				applyOperatorOnRange(op, { startRow: r1, startCol: c1, endRow: r2, endCol: c2 });
			}
			return;
		}

		// Ctrl commands in Normal mode
		if (ev.ctrl) {
			if (ev.key === 'w') { pendingPrefix = 'Ctrl-w'; return; }
			if (ev.key === 'v') {
				mode = 'V-BLOCK';
				visualAnchorRow = w.row;
				visualAnchorCol = w.col;
				resetPending();
				return;
			}
			if (ev.key === 'r') {
				const count = consumeCount(1);
				for (let n = 0; n < count; n++) {
					const pos = b.buf.redo(w.row, w.col);
					if (pos) { w.row = pos.row; w.col = pos.col; }
				}
				clampCursor(w, false);
				return;
			}
			executeMotion(ev);
			return;
		}

		// Standard Normal mode commands
		switch (ev.key) {
			case ':':
				mode = 'COMMAND';
				cmdBuffer = '';
				cmdCursor = 0;
				resetPending();
				return;
			case '/':
				mode = 'SEARCH_FWD';
				cmdBuffer = '';
				cmdCursor = 0;
				resetPending();
				return;
			case '?':
				mode = 'SEARCH_BWD';
				cmdBuffer = '';
				cmdCursor = 0;
				resetPending();
				return;
			case 'v':
				mode = 'VISUAL';
				visualAnchorRow = w.row;
				visualAnchorCol = w.col;
				resetPending();
				return;
			case 'V':
				mode = 'V-LINE';
				visualAnchorRow = w.row;
				visualAnchorCol = w.col;
				resetPending();
				return;
			case 'q':
				if (recordingMacroReg) {
					macros.set(recordingMacroReg, recordingMacroEvents.slice());
					setMsg(`macro @${recordingMacroReg} recorded (${recordingMacroEvents.length} keys)`);
					recordingMacroReg = null;
					recordingMacroEvents = [];
				} else {
					pendingPrefix = 'q';
				}
				return;
			case '@':
			case '"':
			case 'm':
			case "'":
			case '`':
			case 'g':
			case 'r':
			case 'f':
			case 'F':
			case 't':
			case 'T':
			case 'z':
				pendingPrefix = ev.key;
				return;
			case 'd':
			case 'c':
			case 'y':
			case '>':
			case '<':
			case '=':
				pendingOp = ev.key;
				return;
			case 'i':
				startDotRecord(ev);
				b.buf.checkpoint(w.row, w.col, 'insert');
				mode = 'INSERT';
				return;
			case 'I':
				startDotRecord(ev);
				b.buf.checkpoint(w.row, w.col, 'insert');
				w.col = firstNonBlank(b.buf.line(w.row));
				mode = 'INSERT';
				return;
			case 'a':
				startDotRecord(ev);
				b.buf.checkpoint(w.row, w.col, 'insert');
				if (b.buf.line(w.row).length > 0) w.col = Math.min(b.buf.line(w.row).length, w.col + 1);
				mode = 'INSERT';
				return;
			case 'A':
				startDotRecord(ev);
				b.buf.checkpoint(w.row, w.col, 'insert');
				w.col = b.buf.line(w.row).length;
				mode = 'INSERT';
				return;
			case 'o': {
				startDotRecord(ev);
				b.showIntro = false;
				b.buf.checkpoint(w.row, w.col, 'open-below');
				const pos = b.buf.insertNewline(w.row, b.buf.line(w.row).length, true);
				w.row = pos.row;
				w.col = pos.col;
				mode = 'INSERT';
				return;
			}
			case 'O': {
				startDotRecord(ev);
				b.showIntro = false;
				b.buf.checkpoint(w.row, w.col, 'open-above');
				const indent = b.buf.line(w.row).match(/^[ \t]*/)?.[0] ?? '';
				b.buf.lines.splice(w.row, 0, indent);
				b.buf.modified = true;
				w.col = indent.length;
				mode = 'INSERT';
				return;
			}
			case 'R':
				startDotRecord(ev);
				b.buf.checkpoint(w.row, w.col, 'replace-mode');
				replaceOrigStack = [];
				mode = 'REPLACE';
				return;
			case 'x': {
				const count = consumeCount(1);
				const line = b.buf.line(w.row);
				if (line.length > 0) {
					startDotRecord(ev);
					b.showIntro = false;
					b.buf.checkpoint(w.row, w.col, 'delete-char');
					const end = Math.min(line.length, w.col + count);
					const removed = b.buf.deleteRange(w.row, w.col, w.row, end);
					setRegister(selectedRegister, { text: removed, linewise: false });
					clampCursor(w, false);
					finishDotRecord();
				}
				return;
			}
			case 'X': {
				const count = consumeCount(1);
				if (w.col > 0) {
					startDotRecord(ev);
					b.showIntro = false;
					b.buf.checkpoint(w.row, w.col, 'delete-char-back');
					const start = Math.max(0, w.col - count);
					const removed = b.buf.deleteRange(w.row, start, w.row, w.col);
					setRegister(selectedRegister, { text: removed, linewise: false });
					w.col = start;
					finishDotRecord();
				}
				return;
			}
			case 's': {
				const count = consumeCount(1);
				startDotRecord(ev);
				b.showIntro = false;
				b.buf.checkpoint(w.row, w.col, 'subst-char');
				const end = Math.min(b.buf.line(w.row).length, w.col + count);
				const removed = b.buf.deleteRange(w.row, w.col, w.row, end);
				setRegister(selectedRegister, { text: removed, linewise: false });
				mode = 'INSERT';
				return;
			}
			case 'S': {
				const count = consumeCount(1);
				startDotRecord(ev);
				applyOperatorOnLines('c', w.row, Math.min(b.buf.lineCount - 1, w.row + count - 1));
				return;
			}
			case 'D': {
				startDotRecord(ev);
				const line = b.buf.line(w.row);
				applyOperatorOnRange('d', { startRow: w.row, startCol: w.col, endRow: w.row, endCol: line.length });
				finishDotRecord();
				return;
			}
			case 'C': {
				startDotRecord(ev);
				const line = b.buf.line(w.row);
				applyOperatorOnRange('c', { startRow: w.row, startCol: w.col, endRow: w.row, endCol: line.length });
				return;
			}
			case 'Y': {
				// Neovim default: Y is mapped to y$
				const line = b.buf.line(w.row);
				applyOperatorOnRange('y', { startRow: w.row, startCol: w.col, endRow: w.row, endCol: line.length });
				return;
			}
			case '~': {
				const count = consumeCount(1);
				const line = b.buf.line(w.row);
				if (line.length > 0) {
					startDotRecord(ev);
					b.buf.checkpoint(w.row, w.col, 'toggle-case');
					const end = Math.min(line.length, w.col + count);
					transformRangeCase(b, w.row, w.col, w.row, end, 'g~');
					w.col = Math.min(Math.max(0, line.length - 1), end);
					finishDotRecord();
				}
				return;
			}
			case 'J': {
				const count = consumeCount(1);
				if (w.row + 1 < b.buf.lineCount) {
					startDotRecord(ev);
					b.showIntro = false;
					b.buf.checkpoint(w.row, w.col, 'join');
					for (let n = 0; n < count && w.row + 1 < b.buf.lineCount; n++) {
						const cur = b.buf.line(w.row);
						const next = b.buf.line(w.row + 1).trimStart();
						const joinCol = cur.length;
						const sep = cur.length > 0 && next.length > 0 && !cur.endsWith(' ') ? ' ' : '';
						b.buf.lines[w.row] = cur + sep + next;
						b.buf.lines.splice(w.row + 1, 1);
						b.buf.modified = true;
						w.col = joinCol;
					}
					finishDotRecord();
				}
				return;
			}
			case 'p':
			case 'P': {
				const count = consumeCount(1);
				startDotRecord(ev);
				pasteRegister(ev.key === 'p', count);
				selectedRegister = '"';
				finishDotRecord();
				return;
			}
			case 'u': {
				const count = consumeCount(1);
				for (let n = 0; n < count; n++) {
					const pos = b.buf.undo(w.row, w.col);
					if (pos) { w.row = pos.row; w.col = pos.col; }
				}
				clampCursor(w, false);
				return;
			}
			case '.': {
				if (lastDotEvents.length === 0 || replayingDot) return;
				const count = consumeCount(1);
				replayingDot = true;
				try {
					for (let n = 0; n < count; n++) {
						for (const dev of lastDotEvents) await handleKey(dev);
					}
				} finally {
					replayingDot = false;
				}
				return;
			}
			case '*':
			case '#': {
				const word = wordUnderCursor(b.buf.line(w.row), w.col);
				if (word) {
					lastSearch = `\\b${word}\\b`;
					lastSearchDir = ev.key === '*' ? 1 : -1;
					searchPattern(lastSearch, lastSearchDir, w.row, w.col);
				}
				return;
			}
			case 'n':
				if (lastSearch) searchPattern(lastSearch, lastSearchDir, w.row, w.col);
				return;
			case 'N':
				if (lastSearch) searchPattern(lastSearch, (lastSearchDir * -1) as 1 | -1, w.row, w.col);
				return;
			default:
				executeMotion(ev);
		}
	}

	function renderWindow(rect: Rect, isActive: boolean): string[] {
		const w = windows.get(rect.winId)!;
		const b = buffers.get(w.bufId)!;
		ensureVisible(w);

		const contentH = Math.max(1, rect.height - 1);
		const gw = gutterWidth(b);
		const textW = Math.max(1, rect.width - gw);
		const out: string[] = [];

		// Check if intro screen should be rendered
		const showIntro = b.showIntro && b.buf.lineCount === 1 && b.buf.line(0).length === 0 && contentH >= 12 && rect.width >= 50;
		const introStartRow = Math.max(1, Math.floor((contentH - NVIM_INTRO_LINES.length) / 2));

		// Precompute visual bounds if active window is in visual mode
		const inVisual = isActive && (mode === 'VISUAL' || mode === 'V-LINE' || mode === 'V-BLOCK');
		const vBounds = inVisual ? getVisualBounds() : null;

		// Precompute search regex if hlsearch is active
		let searchRe: RegExp | null = null;
		if (options.hlsearch && options.hlsActive && lastSearch) {
			try {
				searchRe = new RegExp(lastSearch, options.ignorecase ? 'gi' : 'g');
			} catch {
				searchRe = null;
			}
		}

		// Collect mark rows for sign column
		const markRowMap = new Map<number, string>();
		for (const [mName, pos] of b.marks.entries()) {
			if (!markRowMap.has(pos.row)) markRowMap.set(pos.row, mName);
		}

		for (let i = 0; i < contentH; i++) {
			const bufRow = w.topRow + i;

			if (showIntro && i >= introStartRow && i < introStartRow + NVIM_INTRO_LINES.length) {
				const introText = NVIM_INTRO_LINES[i - introStartRow];
				const padLeft = Math.max(0, Math.floor((rect.width - introText.length) / 2));
				const prefix = i === 0 ? '' : `${fgRgb(theme.tildeFg)}~${ANSI.RESET}`;
				const used = i === 0 ? 0 : 1;
				const spaces = ' '.repeat(Math.max(0, padLeft - used));
				const colored = i - introStartRow === 0
					? `${ANSI.BOLD}${fgRgb(theme.msgInfoFg)}${introText}${ANSI.RESET}`
					: introText;
				const trail = Math.max(0, rect.width - used - spaces.length - introText.length);
				out.push(prefix + spaces + colored + ' '.repeat(trail));
				continue;
			}

			if (bufRow >= b.buf.lineCount) {
				const tilde = `${fgRgb(theme.tildeFg)}~${ANSI.RESET}`;
				out.push(tilde + ' '.repeat(Math.max(0, rect.width - 1)));
				continue;
			}

			const isCurLine = isActive && bufRow === w.row;
			const lineBg = isCurLine && options.cursorline ? bgRgb(theme.cursorLineBg) : '';

			// Sign column (2 chars)
			const markCh = markRowMap.get(bufRow);
			const signStr = markCh
				? `${lineBg}${fgRgb(theme.signColFg)}${markCh} ${ANSI.RESET}`
				: `${lineBg}  `;

			// Line number column
			let numStr = '';
			if (options.number || options.relativenumber) {
				const numW = Math.max(3, String(b.buf.lineCount).length);
				let numVal: number;
				if (options.relativenumber && !isCurLine) {
					numVal = Math.abs(bufRow - w.row);
				} else if (options.relativenumber && !options.number) {
					numVal = 0;
				} else {
					numVal = bufRow + 1;
				}
				const nrColor = isCurLine ? fgRgb(theme.curLineNrFg) : fgRgb(theme.lineNrFg);
				numStr = `${lineBg}${nrColor}${String(numVal).padStart(numW, ' ')} ${ANSI.RESET}`;
			}

			// Compute selection range for this row
			let sel: SelectionRange | null = null;
			const line = b.buf.line(bufRow);
			if (vBounds && bufRow >= vBounds.r1 && bufRow <= vBounds.r2) {
				if (mode === 'V-LINE') {
					sel = { startChar: 0, endChar: Math.max(1, line.length) };
				} else if (mode === 'V-BLOCK') {
					sel = { startChar: vBounds.c1, endChar: vBounds.c2 + 1 };
				} else {
					const s = bufRow === vBounds.r1 ? vBounds.c1 : 0;
					const e = bufRow === vBounds.r2 ? vBounds.c2 + 1 : line.length;
					sel = { startChar: s, endChar: e };
				}
			} else if (searchRe) {
				searchRe.lastIndex = 0;
				const m = searchRe.exec(line);
				if (m && m[0].length > 0) {
					sel = { startChar: m.index, endChar: m.index + m[0].length };
				}
			}

			const sliced = renderLineSlice(line, w.leftCol, textW, options.tabstop, b.lang, sel);
			const visibleLen = Math.min(textW, Math.max(0, visualColOf(line, line.length, options.tabstop) - w.leftCol));
			const padRight = ' '.repeat(Math.max(0, textW - visibleLen));

			out.push(signStr + numStr + lineBg + sliced.text + (lineBg ? lineBg : '') + padRight + ANSI.RESET);
		}

		// Truecolor statusline for this window
		const badgeMode: keyof ColorScheme['mode'] =
			mode === 'COMMAND' || mode === 'SEARCH_FWD' || mode === 'SEARCH_BWD' ? 'COMMAND' : mode;
		const badgeStyle = theme.mode[badgeMode];

		const modFlag = b.buf.modified ? ' [+]' : '';
		const roFlag = b.readOnly ? ' [RO]' : '';
		const leftLabel = isActive ? ` ${badgeMode} ` : '';
		const filePart = ` ${b.displayName}${modFlag}${roFlag} `;

		const totalLines = b.buf.lineCount;
		let pct: string;
		if (totalLines <= contentH) pct = 'All';
		else if (w.topRow === 0) pct = 'Top';
		else if (w.topRow + contentH >= totalLines) pct = 'Bot';
		else pct = `${Math.round(((w.row + 1) / totalLines) * 100)}%`;

		const ftPart = b.filetype ? `${b.filetype} | ` : '';
		const rightPart = ` ${ftPart}utf-8 | ${w.row + 1}:${w.col + 1} | ${pct} `;

		if (isActive) {
			const badgeAnsi = `${ANSI.BOLD}${fgBgRgb(badgeStyle.fg, badgeStyle.bg)}${leftLabel}${ANSI.RESET}`;
			const fileAnsi = `${fgBgRgb(theme.statusFg, theme.statusBg)}${filePart}${ANSI.RESET}`;
			const rightAnsi = `${fgBgRgb(theme.statusFg, theme.statusBg)}${rightPart}${ANSI.RESET}`;
			const midLen = Math.max(0, rect.width - leftLabel.length - filePart.length - rightPart.length);
			const midAnsi = `${fgBgRgb(theme.statusMidFg, theme.statusMidBg)}${' '.repeat(midLen)}${ANSI.RESET}`;
			if (leftLabel.length + filePart.length + rightPart.length <= rect.width) {
				out.push(badgeAnsi + fileAnsi + midAnsi + rightAnsi);
			} else {
				const compact = padOrTrunc(`${leftLabel}${filePart}${rightPart}`, rect.width);
				out.push(`${fgBgRgb(theme.statusFg, theme.statusBg)}${compact}${ANSI.RESET}`);
			}
		} else {
			const text = padOrTrunc(` ${b.displayName}${modFlag}${roFlag}  ${w.row + 1}:${w.col + 1}`, rect.width);
			out.push(`${fgBgRgb(theme.statusInactiveFg, theme.statusInactiveBg)}${text}${ANSI.RESET}`);
		}

		return out;
	}

	function renderFrame(): string {
		const screenRows: string[] = new Array(rows).fill('');
		const tablineRows = tabs.length > 1 ? 1 : 0;

		// Tabline when multiple tabs are open
		if (tablineRows === 1) {
			let line = '';
			let used = 0;
			for (let i = 0; i < tabs.length; i++) {
				const tWin = windows.get(tabs[i].activeWinId);
				const tBuf = tWin ? buffers.get(tWin.bufId) : undefined;
				const label = ` ${i + 1} ${tBuf?.displayName ?? '[No Name]'} `;
				if (i === activeTabIdx) {
					line += `${ANSI.BOLD}${fgBgRgb(theme.tabSelFg, theme.tabSelBg)}${label}${ANSI.RESET}`;
				} else {
					line += `${fgBgRgb(theme.tabFg, theme.tabBg)}${label}${ANSI.RESET}`;
				}
				used += label.length;
			}
			line += `${fgBgRgb(theme.tabFg, theme.tabBg)}${' '.repeat(Math.max(0, cols - used))}${ANSI.RESET}`;
			screenRows[0] = line;
		}

		const rects = getTabRects();
		const activeId = currentTab().activeWinId;

		if (rects.length === 1 && rects[0].x === 0 && rects[0].width === cols) {
			// Fast path: single window (or no horizontal compositing needed)
			const r = rects[0];
			const rendered = renderWindow(r, true);
			for (let i = 0; i < rendered.length && r.y + i < rows - 1; i++) {
				screenRows[r.y + i] = rendered[i];
			}
		} else {
			// Multi-window compositing (handles both horizontal and vertical splits)
			const renderedByWin = new Map<number, string[]>();
			for (const r of rects) {
				renderedByWin.set(r.winId, renderWindow(r, r.winId === activeId));
			}
			const sep = `${fgRgb(theme.vertSplitFg)}│${ANSI.RESET}`;
			for (let y = tablineRows; y < rows - 1; y++) {
				const rowRects = rects.filter(r => y >= r.y && y < r.y + r.height).sort((a, b) => a.x - b.x);
				let composed = '';
				for (let idx = 0; idx < rowRects.length; idx++) {
					const r = rowRects[idx];
					const winLines = renderedByWin.get(r.winId)!;
					if (idx > 0) composed += sep;
					composed += winLines[y - r.y] ?? ' '.repeat(r.width);
				}
				screenRows[y] = composed;
			}
		}

		// Bottom command / message line
		let cursorRow = rows - 1;
		let cursorCol = 0;
		if (mode === 'COMMAND' || mode === 'SEARCH_FWD' || mode === 'SEARCH_BWD') {
			const prefix = mode === 'COMMAND' ? ':' : mode === 'SEARCH_FWD' ? '/' : '?';
			screenRows[rows - 1] = padOrTrunc(prefix + cmdBuffer, cols);
			cursorRow = rows - 1;
			cursorCol = Math.min(cols - 1, 1 + cmdCursor);
		} else {
			const rightPending = countStr + pendingOp + pendingPrefix + pendingTextObj;
			let leftMsg = statusMsg;
			if (!leftMsg && recordingMacroReg) leftMsg = `recording @${recordingMacroReg}`;
			const msgColor = statusMsgIsError ? fgRgb(theme.msgErrFg) : '';
			const avail = Math.max(0, cols - rightPending.length - 1);
			const clippedMsg = leftMsg.slice(0, avail);
			const pad = ' '.repeat(Math.max(0, cols - clippedMsg.length - rightPending.length));
			screenRows[rows - 1] = `${msgColor}${clippedMsg}${msgColor ? ANSI.RESET : ''}${pad}${rightPending}`;

			const aRect = getWindowRect(activeId);
			const aw = activeWin();
			const ab = activeBuf();
			const gw = gutterWidth(ab);
			cursorRow = aRect.y + Math.max(0, aw.row - aw.topRow);
			const vCol = visualColOf(ab.buf.line(aw.row), aw.col, options.tabstop);
			cursorCol = aRect.x + gw + Math.max(0, vCol - aw.leftCol);
		}

		return renderer.render(screenRows, cols, rows, cursorRow, cursorCol, true);
	}

	// Initialize initial buffers, window, and tab
	if (parsed.filenames.length === 0) {
		const b = await loadOrCreateBuffer(null, parsed.readOnly);
		const w = createWindow(b.id);
		tabs.push({ id: nextTabId++, root: { type: 'leaf', winId: w.id }, activeWinId: w.id });
	} else {
		let firstBuf: BufferState | null = null;
		for (const fname of parsed.filenames) {
			const b = await loadOrCreateBuffer(fname, parsed.readOnly);
			if (!firstBuf) firstBuf = b;
		}
		const w = createWindow(firstBuf!.id);
		tabs.push({ id: nextTabId++, root: { type: 'leaf', winId: w.id }, activeWinId: w.id });
	}

	if (parsed.startLine !== null) {
		const w = activeWin();
		const b = activeBuf();
		w.row = parsed.startLine === -1 ? b.buf.lineCount - 1 : Math.min(b.buf.lineCount - 1, parsed.startLine - 1);
		w.col = firstNonBlank(b.buf.line(w.row));
	}
	if (parsed.startSearch !== null) {
		lastSearch = parsed.startSearch;
		searchPattern(lastSearch, 1, 0, -1);
	}
	for (const initCmd of parsed.initCmds) {
		await executeExCommand(initCmd);
	}

	const inputParser = new InputParser();
	await io.setRawMode(true);
	let unsubResize: (() => void) | null = null;

	try {
		await io.write(renderer.enter(true));
		unsubResize = io.onResize(() => {
			void io.getWinSize().then(size => {
				cols = size.cols;
				rows = size.rows;
				renderer.invalidate();
				if (running) void io.write(renderFrame());
			});
		});

		if (running) {
			await io.write(renderFrame());
		}

		while (running && !io.signal.aborted) {
			const chunk = await io.read();
			if (chunk === null) break;
			if (chunk.length === 0) continue;

			const events = inputParser.parse(chunk);
			for (const ev of events) {
				if (!running) break;
				await handleKey(ev);
			}

			if (running) {
				await io.write(renderFrame());
			}
		}
	} finally {
		if (unsubResize) unsubResize();
		await io.write(renderer.leave());
		await io.setRawMode(false);
	}

	return { status: exitCode, renderer };
}
