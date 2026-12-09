// Lightweight, single-pass syntax highlighter for common languages.
// Renders only the visible column window [startCol, startCol + maxCols).

export type SyntaxLang = 'js' | 'py' | 'c' | 'sh' | 'json' | 'html' | 'css' | 'md';

const C_RESET = '\x1b[0m';
const C_KEYWORD = '\x1b[35m';   // magenta
const C_STRING = '\x1b[32m';    // green
const C_COMMENT = '\x1b[90m';   // bright black / gray
const C_NUMBER = '\x1b[33m';    // yellow
const C_TYPE = '\x1b[36m';      // cyan
const C_TAG = '\x1b[34m';       // blue
const C_HEADING = '\x1b[1;34m'; // bold blue
const C_SEL_ON = '\x1b[7m';     // reverse video for visual selection

const JS_KEYWORDS = new Set([
	'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
	'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally',
	'for', 'from', 'function', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
	'let', 'new', 'null', 'of', 'package', 'private', 'protected', 'public', 'readonly',
	'return', 'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type',
	'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
]);

const JS_TYPES = new Set([
	'Array', 'Boolean', 'Date', 'Error', 'Map', 'Number', 'Object', 'Promise', 'RegExp',
	'Set', 'String', 'Symbol', 'Uint8Array', 'boolean', 'never', 'number', 'string', 'unknown',
]);

const PY_KEYWORDS = new Set([
	'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class',
	'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global',
	'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
	'try', 'while', 'with', 'yield',
]);

const C_KEYWORDS = new Set([
	'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else',
	'enum', 'extern', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long', 'register',
	'restrict', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef',
	'union', 'unsigned', 'void', 'volatile', 'while', 'bool', 'true', 'false', 'NULL',
	'class', 'namespace', 'template', 'typename', 'public', 'private', 'protected', 'virtual',
]);

const SH_KEYWORDS = new Set([
	'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until',
	'case', 'esac', 'function', 'select', 'time', 'export', 'local', 'readonly', 'return',
	'exit', 'break', 'continue', 'shift', 'unset', 'trap', 'eval', 'exec', 'source',
]);

export function detectSyntax(filename: string | null): SyntaxLang | null {
	if (!filename) return null;
	const base = filename.slice(filename.lastIndexOf('/') + 1).toLowerCase();
	const dot = base.lastIndexOf('.');
	if (dot < 0) {
		if (base === 'bashrc' || base === 'profile' || base === 'makefile') return 'sh';
		return null;
	}
	const ext = base.slice(dot + 1);
	switch (ext) {
		case 'js': case 'mjs': case 'cjs': case 'ts': case 'tsx': case 'jsx': return 'js';
		case 'py': return 'py';
		case 'c': case 'h': case 'cpp': case 'cc': case 'cxx': case 'hpp': return 'c';
		case 'sh': case 'bash': case 'zsh': case 'dsh': return 'sh';
		case 'json': case 'jsonc': return 'json';
		case 'html': case 'htm': case 'xml': case 'svg': case 'astro': return 'html';
		case 'css': case 'scss': case 'less': return 'css';
		case 'md': case 'markdown': return 'md';
		default: return null;
	}
}

function isIdentStart(code: number): boolean {
	return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

function isIdentChar(code: number): boolean {
	return isIdentStart(code) || (code >= 48 && code <= 57);
}

function isDigit(code: number): boolean {
	return code >= 48 && code <= 57;
}

export interface SelectionRange {
	startChar: number; // inclusive
	endChar: number;   // exclusive
}

// Expand a line into a visible slice [startCol, startCol + maxCols) with optional
// syntax colors and optional visual selection range.
export function renderLineSlice(
	line: string,
	startCol: number,
	maxCols: number,
	tabSize: number,
	lang: SyntaxLang | null,
	selection?: SelectionRange | null,
): { text: string; truncatedRight: boolean } {
	if (maxCols <= 0) return { text: '', truncatedRight: line.length > 0 };

	// Fast path: no syntax highlighting and no selection
	if (!lang && !selection) {
		let col = 0;
		let out = '';
		const endCol = startCol + maxCols;
		let truncatedRight = false;
		for (let i = 0; i < line.length; i++) {
			const code = line.charCodeAt(i);
			if (code === 9) {
				const spaces = tabSize - (col % tabSize);
				for (let s = 0; s < spaces; s++) {
					if (col >= endCol) { truncatedRight = true; break; }
					if (col >= startCol) out += ' ';
					col++;
				}
				if (truncatedRight) break;
			} else if (code < 32 || code === 127) {
				if (col >= endCol) { truncatedRight = true; break; }
				if (col >= startCol) out += '^';
				col++;
			} else {
				if (col >= endCol) { truncatedRight = true; break; }
				if (col >= startCol) out += line[i];
				col++;
			}
		}
		return { text: out, truncatedRight };
	}

	// Tokenize per-character color codes only when lang is active
	const colors: (string | null)[] | null = lang ? tokenizeLine(lang, line) : null;

	let col = 0;
	let out = '';
	const endCol = startCol + maxCols;
	let truncatedRight = false;
	let activeColor = '';
	let activeSel = false;

	const selStart = selection ? selection.startChar : -1;
	const selEnd = selection ? selection.endChar : -1;

	for (let i = 0; i < line.length; i++) {
		const code = line.charCodeAt(i);
		const wantColor = colors ? (colors[i] ?? '') : '';
		const wantSel = selStart >= 0 && i >= selStart && i < selEnd;

		const emitChar = (ch: string) => {
			if (col >= endCol) {
				truncatedRight = true;
				return false;
			}
			if (col >= startCol) {
				if (wantSel !== activeSel || wantColor !== activeColor) {
					if (activeSel || activeColor) out += C_RESET;
					if (wantColor) out += wantColor;
					if (wantSel) out += C_SEL_ON;
					activeColor = wantColor;
					activeSel = wantSel;
				}
				out += ch;
			}
			col++;
			return true;
		};

		if (code === 9) {
			const spaces = tabSize - (col % tabSize);
			for (let s = 0; s < spaces; s++) {
				if (!emitChar(' ')) break;
			}
			if (truncatedRight) break;
		} else if (code < 32 || code === 127) {
			if (!emitChar('^')) break;
		} else {
			if (!emitChar(line[i])) break;
		}
	}

	if (activeSel || activeColor) out += C_RESET;
	return { text: out, truncatedRight };
}

function tokenizeLine(lang: SyntaxLang, line: string): (string | null)[] {
	const len = line.length;
	const out: (string | null)[] = new Array(len).fill(null);
	if (len === 0) return out;

	if (lang === 'md') {
		let lead = 0;
		while (lead < len && line.charCodeAt(lead) === 32) lead++;
		if (lead < len && line.charCodeAt(lead) === 35) {
			out.fill(C_HEADING);
			return out;
		}
		if (line.startsWith('```', lead)) {
			out.fill(C_COMMENT);
			return out;
		}
		for (let i = 0; i < len; i++) {
			if (line.charCodeAt(i) === 96) {
				const end = line.indexOf('`', i + 1);
				if (end > i) {
					for (let k = i; k <= end; k++) out[k] = C_STRING;
					i = end;
				}
			}
		}
		return out;
	}

	if (lang === 'html') {
		let i = 0;
		while (i < len) {
			if (line.startsWith('<!--', i)) {
				const end = line.indexOf('-->', i + 4);
				const stop = end >= 0 ? end + 3 : len;
				for (let k = i; k < stop; k++) out[k] = C_COMMENT;
				i = stop;
				continue;
			}
			if (line.charCodeAt(i) === 60) {
				out[i] = C_TAG;
				i++;
				while (i < len && line.charCodeAt(i) !== 62) {
					const c = line.charCodeAt(i);
					if (c === 34 || c === 39) {
						const q = c;
						out[i++] = C_STRING;
						while (i < len && line.charCodeAt(i) !== q) out[i++] = C_STRING;
						if (i < len) out[i++] = C_STRING;
					} else {
						out[i++] = C_TAG;
					}
				}
				if (i < len) out[i++] = C_TAG;
				continue;
			}
			i++;
		}
		return out;
	}

	if (lang === 'css') {
		let i = 0;
		while (i < len) {
			if (line.charCodeAt(i) === 47 && line.charCodeAt(i + 1) === 42) {
				const end = line.indexOf('*/', i + 2);
				const stop = end >= 0 ? end + 2 : len;
				for (let k = i; k < stop; k++) out[k] = C_COMMENT;
				i = stop;
				continue;
			}
			const c = line.charCodeAt(i);
			if (c === 34 || c === 39) {
				const q = c;
				out[i++] = C_STRING;
				while (i < len && line.charCodeAt(i) !== q) {
					if (line.charCodeAt(i) === 92 && i + 1 < len) { out[i++] = C_STRING; }
					out[i++] = C_STRING;
				}
				if (i < len) out[i++] = C_STRING;
				continue;
			}
			if (c === 35 || c === 46) {
				// #id / #hex or .class
				const start = i++;
				while (i < len && (isIdentChar(line.charCodeAt(i)) || line.charCodeAt(i) === 45)) i++;
				if (i > start + 1) {
					for (let k = start; k < i; k++) out[k] = C_TYPE;
				}
				continue;
			}
			if (isDigit(c)) {
				const start = i++;
				while (i < len && (isDigit(line.charCodeAt(i)) || line.charCodeAt(i) === 46 || isIdentStart(line.charCodeAt(i)) || line.charCodeAt(i) === 37)) i++;
				for (let k = start; k < i; k++) out[k] = C_NUMBER;
				continue;
			}
			i++;
		}
		return out;
	}

	const keywords =
		lang === 'js' ? JS_KEYWORDS :
		lang === 'py' ? PY_KEYWORDS :
		lang === 'c' ? C_KEYWORDS :
		lang === 'sh' ? SH_KEYWORDS : null;
	const slashComment = lang === 'js' || lang === 'c' || lang === 'json';
	const hashComment = lang === 'py' || lang === 'sh';

	let i = 0;
	while (i < len) {
		const c = line.charCodeAt(i);

		// C preprocessor
		if (lang === 'c' && c === 35 && i === 0) {
			for (let k = 0; k < len; k++) out[k] = C_KEYWORD;
			return out;
		}
		// Comments
		if (slashComment && c === 47 && line.charCodeAt(i + 1) === 47) {
			for (let k = i; k < len; k++) out[k] = C_COMMENT;
			return out;
		}
		if (slashComment && c === 47 && line.charCodeAt(i + 1) === 42) {
			const end = line.indexOf('*/', i + 2);
			const stop = end >= 0 ? end + 2 : len;
			for (let k = i; k < stop; k++) out[k] = C_COMMENT;
			i = stop;
			continue;
		}
		if (hashComment && c === 35) {
			for (let k = i; k < len; k++) out[k] = C_COMMENT;
			return out;
		}
		// Strings
		if (c === 34 || c === 39 || (lang === 'js' && c === 96)) {
			const q = c;
			const start = i++;
			while (i < len && line.charCodeAt(i) !== q) {
				if (line.charCodeAt(i) === 92 && i + 1 < len) i++;
				i++;
			}
			if (i < len) i++;
			// JSON object keys in cyan
			let color = C_STRING;
			if (lang === 'json' && q === 34) {
				let look = i;
				while (look < len && line.charCodeAt(look) === 32) look++;
				if (look < len && line.charCodeAt(look) === 58) color = C_TYPE;
			}
			for (let k = start; k < i; k++) out[k] = color;
			continue;
		}
		// Numbers
		if (isDigit(c) && (i === 0 || !isIdentChar(line.charCodeAt(i - 1)))) {
			const start = i++;
			while (i < len && (isDigit(line.charCodeAt(i)) || line.charCodeAt(i) === 46 || line.charCodeAt(i) === 120 || line.charCodeAt(i) === 88 || (line.charCodeAt(i) >= 97 && line.charCodeAt(i) <= 102) || (line.charCodeAt(i) >= 65 && line.charCodeAt(i) <= 70))) i++;
			for (let k = start; k < i; k++) out[k] = C_NUMBER;
			continue;
		}
		// Identifiers & keywords
		if (isIdentStart(c)) {
			const start = i++;
			while (i < len && isIdentChar(line.charCodeAt(i))) i++;
			const word = line.slice(start, i);
			let color: string | null = null;
			if (lang === 'json') {
				if (word === 'true' || word === 'false' || word === 'null') color = C_KEYWORD;
			} else if (keywords && keywords.has(word)) {
				color = C_KEYWORD;
			} else if (lang === 'js' && JS_TYPES.has(word)) {
				color = C_TYPE;
			}
			if (color) {
				for (let k = start; k < i; k++) out[k] = color;
			}
			continue;
		}
		i++;
	}

	return out;
}
