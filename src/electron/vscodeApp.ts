// Real guest-filesystem-backed VS Code Dark+ workbench running inside an Electron BrowserWindow.
import { assetUrl, type DesktopAPI } from '../dom/types';
import { getKernel, KERNEL_HOME, type VibeKernel } from '../dom/kernel';
import { openShellTerminal } from '../dom/terminal';
import { BrowserWindow } from './browserWindow';

const STYLE_ELEMENT_ID = 'vibeos-electron-vscode-styles';
const ROOT_DIR = KERNEL_HOME;
const MAX_HIGHLIGHT_CHARS = 120_000;
const MAX_SEARCH_FILES = 160;
const MAX_SEARCH_FILE_BYTES = 128 * 1024;

interface LanguageDef {
	id: string;
	name: string;
	extensions: string[];
	shebangs?: RegExp[];
}

const LANGUAGES: readonly LanguageDef[] = [
	{ id: 'typescript', name: 'TypeScript', extensions: ['.ts', '.tsx', '.mts', '.cts'] },
	{ id: 'javascript', name: 'JavaScript', extensions: ['.js', '.mjs', '.cjs', '.jsx'], shebangs: [/^#!.*\b(node|deno|bun)\b/] },
	{ id: 'json', name: 'JSON', extensions: ['.json', '.jsonc'] },
	{ id: 'html', name: 'HTML', extensions: ['.html', '.htm', '.xml', '.svg', '.astro', '.xhtml'] },
	{ id: 'css', name: 'CSS', extensions: ['.css', '.scss', '.less'] },
	{ id: 'python', name: 'Python', extensions: ['.py', '.pyw'], shebangs: [/^#!.*\bpython[23]?\b/] },
	{ id: 'shell', name: 'Shell Script', extensions: ['.sh', '.bash', '.zsh', '.profile', '.bashrc', '.dshrc'], shebangs: [/^#!.*\b(sh|bash|zsh|dash|ash|dsh)\b/] },
	{ id: 'c', name: 'C / C++', extensions: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp'] },
	{ id: 'rust', name: 'Rust', extensions: ['.rs'] },
	{ id: 'go', name: 'Go', extensions: ['.go'] },
	{ id: 'markdown', name: 'Markdown', extensions: ['.md', '.markdown'] },
	{ id: 'ini', name: 'INI / Config', extensions: ['.ini', '.conf', '.cfg', '.desktop', '.toml', '.env'] },
];

type TokenKind = 'comment' | 'string' | 'keyword' | 'control' | 'type' | 'number' | 'tag' | 'attr' | 'heading';

interface HighlightRule {
	kind: TokenKind;
	pattern: RegExp;
}

const JS_CONTROL = 'as|async|await|break|case|catch|continue|default|do|else|export|finally|for|from|if|import|return|switch|throw|try|while|yield';
const JS_KEYWORDS = 'class|const|debugger|delete|enum|extends|false|function|implements|in|instanceof|interface|let|new|null|of|package|private|protected|public|readonly|static|super|this|true|type|typeof|undefined|var|void|with';
const PY_CONTROL = 'as|assert|async|await|break|continue|elif|else|except|finally|for|from|if|import|pass|raise|return|try|while|with|yield';
const PY_KEYWORDS = 'False|None|True|and|class|def|del|global|in|is|lambda|nonlocal|not|or';
const SH_KEYWORDS = 'case|do|done|elif|else|esac|fi|for|function|if|in|local|readonly|return|select|then|until|while|export|unset|shift|exit|echo|printf|cd|test';
const C_KEYWORDS = 'auto|break|case|const|continue|default|do|else|enum|extern|false|for|goto|if|inline|namespace|new|nullptr|return|sizeof|static|struct|switch|template|this|true|typedef|typename|union|using|virtual|volatile|while|class|public|private|protected';
const C_TYPES = 'void|bool|char|short|int|long|float|double|signed|unsigned|size_t|ssize_t|uint8_t|uint16_t|uint32_t|uint64_t|int8_t|int16_t|int32_t|int64_t|std|string|vector';
const RUST_KEYWORDS = 'as|async|await|break|const|continue|crate|dyn|else|enum|extern|false|fn|for|if|impl|in|let|loop|match|mod|move|mut|pub|ref|return|self|Self|static|struct|super|trait|true|type|unsafe|use|where|while';
const RUST_TYPES = 'bool|char|str|u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize|f32|f64|Option|Result|String|Vec|Box|Arc|Rc';
const GO_KEYWORDS = 'break|case|chan|const|continue|default|defer|else|fallthrough|for|func|go|goto|if|import|interface|map|package|range|return|select|struct|switch|type|var|true|false|nil';
const GO_TYPES = 'bool|byte|complex64|complex128|error|float32|float64|int|int8|int16|int32|int64|rune|string|uint|uint8|uint16|uint32|uint64|uintptr|any';

function detectLanguage(filePath: string, text: string): LanguageDef | null {
	const lower = filePath.toLowerCase();
	for (const lang of LANGUAGES) {
		if (lang.extensions.some((ext) => lower.endsWith(ext))) return lang;
	}
	const base = lower.slice(lower.lastIndexOf('/') + 1);
	if (base === 'makefile' || base === 'dockerfile') {
		return LANGUAGES.find((l) => l.id === 'shell') ?? null;
	}
	const firstLine = text.slice(0, 120).split('\n', 1)[0] ?? '';
	if (firstLine.startsWith('#!')) {
		for (const lang of LANGUAGES) {
			if (lang.shebangs?.some((re) => re.test(firstLine))) return lang;
		}
	}
	if (/^\s*(?:<!doctype|<html|<\?xml)/i.test(firstLine)) {
		return LANGUAGES.find((l) => l.id === 'html') ?? null;
	}
	return null;
}

function rulesForLanguage(langId: string): HighlightRule[] {
	switch (langId) {
		case 'typescript':
		case 'javascript':
			return [
				{ kind: 'comment', pattern: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g },
				{ kind: 'string', pattern: /`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'control', pattern: new RegExp(`\\b(?:${JS_CONTROL})\\b`, 'g') },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${JS_KEYWORDS})\\b`, 'g') },
				{ kind: 'type', pattern: /\b(?:string|number|boolean|unknown|never|any|object|bigint|symbol|Promise|Record|Array|Map|Set|Uint8Array|HTMLElement|Error)\b/g },
				{ kind: 'number', pattern: /\b(?:0x[0-9a-fA-F]+|0b[01]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g },
			];
		case 'json':
			return [
				{ kind: 'attr', pattern: /"(?:\\.|[^"\\\n])*"(?=\s*:)/g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\\n])*"/g },
				{ kind: 'keyword', pattern: /\b(?:true|false|null)\b/g },
				{ kind: 'number', pattern: /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g },
			];
		case 'python':
			return [
				{ kind: 'comment', pattern: /#[^\n]*/g },
				{ kind: 'string', pattern: /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'control', pattern: new RegExp(`\\b(?:${PY_CONTROL})\\b`, 'g') },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${PY_KEYWORDS})\\b`, 'g') },
				{ kind: 'type', pattern: /\b(?:int|float|str|bool|list|dict|set|tuple|bytes|object|Exception)\b/g },
				{ kind: 'number', pattern: /\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/g },
			];
		case 'shell':
			return [
				{ kind: 'comment', pattern: /#[^\n]*/g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\])*"|'[^']*'/g },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${SH_KEYWORDS})\\b`, 'g') },
				{ kind: 'attr', pattern: /\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!])/g },
				{ kind: 'number', pattern: /\b\d+\b/g },
			];
		case 'html':
			return [
				{ kind: 'comment', pattern: /<!--[\s\S]*?-->/g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g },
				{ kind: 'tag', pattern: /<\/?[a-zA-Z][a-zA-Z0-9:-]*|\/?>/g },
				{ kind: 'attr', pattern: /\b[a-zA-Z_:][a-zA-Z0-9_.:-]*(?=\s*=)/g },
			];
		case 'css':
			return [
				{ kind: 'comment', pattern: /\/\*[\s\S]*?\*\//g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'control', pattern: /@[a-zA-Z-]+|!important\b/g },
				{ kind: 'attr', pattern: /[a-zA-Z-]+(?=\s*:)/g },
				{ kind: 'number', pattern: /#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|fr|s|ms|deg)?\b/g },
			];
		case 'c':
			return [
				{ kind: 'comment', pattern: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'control', pattern: /^\s*#\s*[a-zA-Z_]+[^\n]*/gm },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${C_KEYWORDS})\\b`, 'g') },
				{ kind: 'type', pattern: new RegExp(`\\b(?:${C_TYPES})\\b`, 'g') },
				{ kind: 'number', pattern: /\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?[uUlLfF]*)\b/g },
			];
		case 'rust':
			return [
				{ kind: 'comment', pattern: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\])*"/g },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${RUST_KEYWORDS})\\b`, 'g') },
				{ kind: 'type', pattern: new RegExp(`\\b(?:${RUST_TYPES})\\b`, 'g') },
				{ kind: 'number', pattern: /\b(?:0x[0-9a-fA-F_]+|\d[\d_]*(?:\.[\d_]+)?)\b/g },
			];
		case 'go':
			return [
				{ kind: 'comment', pattern: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g },
				{ kind: 'string', pattern: /`[^`]*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${GO_KEYWORDS})\\b`, 'g') },
				{ kind: 'type', pattern: new RegExp(`\\b(?:${GO_TYPES})\\b`, 'g') },
				{ kind: 'number', pattern: /\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/g },
			];
		case 'markdown':
			return [
				{ kind: 'heading', pattern: /^#{1,6}\s+[^\n]*/gm },
				{ kind: 'string', pattern: /`[^`\n]+`/g },
				{ kind: 'keyword', pattern: /\*\*[^*\n]+\*\*|__[^_\n]+__/g },
				{ kind: 'comment', pattern: /^>\s+[^\n]*/gm },
			];
		case 'ini':
			return [
				{ kind: 'comment', pattern: /^[#;][^\n]*/gm },
				{ kind: 'heading', pattern: /^\[[^\]\n]+\]/gm },
				{ kind: 'attr', pattern: /^[A-Za-z0-9_.-]+(?=\s*=)/gm },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\\n])*"/g },
				{ kind: 'keyword', pattern: /\b(?:true|false)\b/gi },
			];
		default:
			return [];
	}
}

function escapeHtml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightToHtml(text: string, langId: string | null): string {
	if (!text) return '';
	if (!langId || text.length > MAX_HIGHLIGHT_CHARS) {
		return escapeHtml(text);
	}
	const rules = rulesForLanguage(langId);
	if (rules.length === 0) return escapeHtml(text);

	const occupied = new Uint8Array(text.length);
	const spans: Array<{ kind: TokenKind; start: number; end: number }> = [];

	for (const rule of rules) {
		rule.pattern.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = rule.pattern.exec(text)) !== null) {
			const s = match.index;
			const e = s + match[0].length;
			if (e <= s) {
				rule.pattern.lastIndex = s + 1;
				continue;
			}
			let clash = false;
			for (let i = s; i < e; i++) {
				if (occupied[i]) {
					clash = true;
					break;
				}
			}
			if (clash) continue;
			occupied.fill(1, s, e);
			spans.push({ kind: rule.kind, start: s, end: e });
		}
	}

	if (spans.length === 0) return escapeHtml(text);
	spans.sort((a, b) => a.start - b.start);

	let out = '';
	let cursor = 0;
	for (const span of spans) {
		if (span.start > cursor) {
			out += escapeHtml(text.slice(cursor, span.start));
		}
		out += `<span class="vsc-tok-${span.kind}">${escapeHtml(text.slice(span.start, span.end))}</span>`;
		cursor = span.end;
	}
	if (cursor < text.length) {
		out += escapeHtml(text.slice(cursor));
	}
	return out;
}

function ensureStyles(): void {
	if (document.getElementById(STYLE_ELEMENT_ID)) return;
	const style = document.createElement('style');
	style.id = STYLE_ELEMENT_ID;
	style.textContent = `
.vsc-root {
	display: flex;
	flex-direction: column;
	width: 100%;
	height: 100%;
	background: #1e1e1e;
	color: #cccccc;
	font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "DejaVu Sans", sans-serif;
	font-size: 13px;
	user-select: none;
	position: relative;
	overflow: hidden;
}
.vsc-main {
	display: flex;
	flex: 1;
	min-height: 0;
	overflow: hidden;
}
.vsc-activitybar {
	width: 48px;
	flex: 0 0 48px;
	background: #333333;
	display: flex;
	flex-direction: column;
	align-items: center;
	padding-top: 4px;
	border-right: 1px solid #252526;
}
.vsc-act-btn {
	width: 48px;
	height: 44px;
	border: 0;
	background: transparent;
	color: #858585;
	display: flex;
	align-items: center;
	justify-content: center;
	cursor: pointer;
	position: relative;
	padding: 0;
}
.vsc-act-btn:hover {
	color: #ffffff;
}
.vsc-act-btn.active {
	color: #ffffff;
}
.vsc-act-btn.active::before {
	content: "";
	position: absolute;
	left: 0;
	top: 0;
	bottom: 0;
	width: 2px;
	background: #ffffff;
}
.vsc-act-spacer {
	flex: 1;
}
.vsc-sidebar {
	width: 240px;
	flex: 0 0 240px;
	background: #252526;
	border-right: 1px solid #1e1e1e;
	display: flex;
	flex-direction: column;
	min-height: 0;
}
.vsc-sidebar.collapsed {
	display: none;
}
.vsc-sidebar-header {
	height: 34px;
	flex: 0 0 34px;
	padding: 0 10px 0 14px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	font-size: 11px;
	letter-spacing: 0.06em;
	text-transform: uppercase;
	color: #bbbbbb;
	border-bottom: 1px solid #1e1e1e;
}
.vsc-sidebar-actions {
	display: flex;
	align-items: center;
	gap: 2px;
}
.vsc-icon-btn {
	border: 0;
	background: transparent;
	color: #cccccc;
	padding: 3px 5px;
	border-radius: 3px;
	cursor: pointer;
	font-size: 11px;
	line-height: 1;
	display: inline-flex;
	align-items: center;
	gap: 3px;
}
.vsc-icon-btn:hover {
	background: #383838;
	color: #ffffff;
}
.vsc-inline-create {
	display: flex;
	align-items: center;
	gap: 4px;
	padding: 6px 8px;
	background: #1f1f1f;
	border-bottom: 1px solid #3c3c3c;
}
.vsc-inline-create input {
	flex: 1;
	min-width: 0;
	background: #3c3c3c;
	color: #ffffff;
	border: 1px solid #007acc;
	border-radius: 2px;
	padding: 3px 6px;
	font-size: 12px;
	outline: none;
}
.vsc-tree {
	flex: 1;
	overflow: auto;
	padding: 4px 0;
}
.vsc-tree-row {
	display: flex;
	align-items: center;
	gap: 5px;
	height: 22px;
	padding-right: 8px;
	cursor: pointer;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	font-size: 13px;
	color: #cccccc;
}
.vsc-tree-row:hover {
	background: #2a2d2e;
}
.vsc-tree-row.selected {
	background: #094771;
	color: #ffffff;
}
.vsc-tree-chevron {
	width: 14px;
	text-align: center;
	font-size: 10px;
	color: #c5c5c5;
	flex: 0 0 14px;
}
.vsc-tree-icon {
	font-size: 11px;
	font-weight: 600;
	width: 18px;
	text-align: center;
	flex: 0 0 18px;
	color: #75beff;
}
.vsc-tree-icon.dir {
	color: #dcb67a;
}
.vsc-tree-name {
	overflow: hidden;
	text-overflow: ellipsis;
}
.vsc-search-panel {
	display: flex;
	flex-direction: column;
	flex: 1;
	min-height: 0;
}
.vsc-search-box {
	padding: 8px;
	border-bottom: 1px solid #1e1e1e;
}
.vsc-search-input {
	width: 100%;
	box-sizing: border-box;
	background: #3c3c3c;
	color: #f0f0f0;
	border: 1px solid #3c3c3c;
	border-radius: 2px;
	padding: 5px 8px;
	font-size: 12px;
	outline: none;
}
.vsc-search-input:focus {
	border-color: #007acc;
}
.vsc-search-results {
	flex: 1;
	overflow: auto;
	padding: 4px 0;
}
.vsc-search-item {
	padding: 4px 10px;
	cursor: pointer;
	border-bottom: 1px solid #2b2b2c;
}
.vsc-search-item:hover {
	background: #2a2d2e;
}
.vsc-search-file {
	font-size: 12px;
	color: #e0e0e0;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
}
.vsc-search-preview {
	font-size: 11px;
	color: #9e9e9e;
	font-family: "Cascadia Code", "Fira Code", "JetBrains Mono", "DejaVu Sans Mono", monospace;
	white-space: nowrap;
	overflow: hidden;
	text-overflow: ellipsis;
	margin-top: 2px;
}
.vsc-editor-area {
	flex: 1;
	min-width: 0;
	display: flex;
	flex-direction: column;
	background: #1e1e1e;
}
.vsc-tabs {
	height: 35px;
	flex: 0 0 35px;
	background: #252526;
	display: flex;
	align-items: stretch;
	overflow-x: auto;
	overflow-y: hidden;
	border-bottom: 1px solid #1e1e1e;
}
.vsc-tab {
	display: flex;
	align-items: center;
	gap: 6px;
	padding: 0 10px 0 12px;
	background: #2d2d2d;
	color: #969696;
	border-right: 1px solid #252526;
	cursor: pointer;
	font-size: 12.5px;
	white-space: nowrap;
	max-width: 210px;
	position: relative;
}
.vsc-tab:hover {
	background: #2b2b2b;
	color: #e0e0e0;
}
.vsc-tab.active {
	background: #1e1e1e;
	color: #ffffff;
	border-top: 1px solid #007acc;
}
.vsc-tab-label {
	overflow: hidden;
	text-overflow: ellipsis;
}
.vsc-tab-dot {
	color: #ffffff;
	font-size: 10px;
	line-height: 1;
}
.vsc-tab-close {
	border: 0;
	background: transparent;
	color: inherit;
	cursor: pointer;
	font-size: 14px;
	line-height: 1;
	padding: 1px 4px;
	border-radius: 3px;
}
.vsc-tab-close:hover {
	background: #3c3c3c;
	color: #ffffff;
}
.vsc-breadcrumb {
	height: 22px;
	flex: 0 0 22px;
	background: #1e1e1e;
	border-bottom: 1px solid #2b2b2b;
	padding: 0 12px;
	display: flex;
	align-items: center;
	gap: 5px;
	font-size: 12px;
	color: #9e9e9e;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}
.vsc-breadcrumb-sep {
	color: #666666;
}
.vsc-breadcrumb-cur {
	color: #e0e0e0;
}
.vsc-editor-host {
	flex: 1;
	min-height: 0;
	display: flex;
	position: relative;
	overflow: hidden;
}
.vsc-gutter {
	width: 52px;
	flex: 0 0 52px;
	background: #1e1e1e;
	color: #858585;
	border-right: 1px solid #2b2b2b;
	overflow: hidden;
	padding: 10px 8px 10px 0;
	box-sizing: border-box;
	text-align: right;
	font-family: "Cascadia Code", "Fira Code", "JetBrains Mono", "DejaVu Sans Mono", monospace;
	font-size: 13px;
	line-height: 20px;
}
.vsc-gutter-line {
	height: 20px;
}
.vsc-gutter-line.active {
	color: #c6c6c6;
}
.vsc-code-wrap {
	flex: 1;
	min-width: 0;
	position: relative;
	overflow: hidden;
	background: #1e1e1e;
}
.vsc-code-pre,
.vsc-code-input {
	position: absolute;
	inset: 0;
	margin: 0;
	padding: 10px 14px;
	box-sizing: border-box;
	font-family: "Cascadia Code", "Fira Code", "JetBrains Mono", "DejaVu Sans Mono", monospace;
	font-size: 13px;
	line-height: 20px;
	tab-size: 2;
	white-space: pre;
	overflow: auto;
	border: 0;
	outline: none;
	letter-spacing: 0;
	word-spacing: 0;
}
.vsc-code-pre {
	pointer-events: none;
	color: #d4d4d4;
	z-index: 1;
}
.vsc-code-input {
	background: transparent;
	color: transparent;
	caret-color: #aeafad;
	resize: none;
	z-index: 2;
	user-select: text;
}
.vsc-code-input::selection {
	background: rgba(38, 79, 120, 0.75);
}
.vsc-tok-comment { color: #6a9955; font-style: italic; }
.vsc-tok-string { color: #ce9178; }
.vsc-tok-keyword { color: #569cd6; }
.vsc-tok-control { color: #c586c0; }
.vsc-tok-type { color: #4ec9b0; }
.vsc-tok-number { color: #b5cea8; }
.vsc-tok-tag { color: #569cd6; }
.vsc-tok-attr { color: #9cdcfe; }
.vsc-tok-heading { color: #569cd6; font-weight: 600; }
.vsc-welcome {
	flex: 1;
	display: flex;
	flex-direction: column;
	align-items: center;
	justify-content: center;
	gap: 14px;
	padding: 28px;
	color: #9e9e9e;
	text-align: center;
}
.vsc-welcome h2 {
	margin: 0;
	color: #e0e0e0;
	font-weight: 400;
	font-size: 22px;
}
.vsc-welcome-actions {
	display: flex;
	flex-wrap: wrap;
	justify-content: center;
	gap: 8px;
}
.vsc-welcome-btn {
	background: #0e639c;
	color: #ffffff;
	border: 0;
	border-radius: 2px;
	padding: 7px 14px;
	cursor: pointer;
	font-size: 12.5px;
}
.vsc-welcome-btn:hover {
	background: #1177bb;
}
.vsc-welcome-btn.secondary {
	background: #3a3d41;
	color: #e0e0e0;
}
.vsc-welcome-btn.secondary:hover {
	background: #45494e;
}
.vsc-welcome-hints {
	font-size: 12px;
	color: #858585;
	line-height: 1.7;
}
.vsc-welcome-hints kbd {
	background: #2d2d2d;
	border: 1px solid #3c3c3c;
	border-radius: 3px;
	padding: 1px 5px;
	color: #cccccc;
	font-size: 11px;
}
.vsc-statusbar {
	height: 22px;
	flex: 0 0 22px;
	background: #007acc;
	color: #ffffff;
	display: flex;
	align-items: center;
	justify-content: space-between;
	padding: 0 10px;
	font-size: 11.5px;
	gap: 12px;
}
.vsc-status-left,
.vsc-status-right {
	display: flex;
	align-items: center;
	gap: 12px;
	min-width: 0;
}
.vsc-status-path {
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.vsc-status-badge {
	background: #16825d;
	padding: 0 7px;
	height: 22px;
	line-height: 22px;
	margin-left: -10px;
	font-weight: 500;
}
.vsc-quickopen-backdrop {
	position: absolute;
	inset: 0;
	background: rgba(0, 0, 0, 0.25);
	z-index: 20;
	display: flex;
	justify-content: center;
	align-items: flex-start;
	padding-top: 38px;
}
.vsc-quickopen {
	width: min(560px, 88%);
	background: #252526;
	border: 1px solid #454545;
	box-shadow: 0 8px 28px rgba(0, 0, 0, 0.55);
	border-radius: 3px;
	overflow: hidden;
	display: flex;
	flex-direction: column;
}
.vsc-quickopen-input {
	width: 100%;
	box-sizing: border-box;
	background: #3c3c3c;
	color: #ffffff;
	border: 0;
	border-bottom: 1px solid #007acc;
	padding: 8px 10px;
	font-size: 13px;
	outline: none;
}
.vsc-quickopen-list {
	max-height: 280px;
	overflow: auto;
}
.vsc-quickopen-item {
	padding: 6px 10px;
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 10px;
	cursor: pointer;
	font-size: 12.5px;
}
.vsc-quickopen-item.active,
.vsc-quickopen-item:hover {
	background: #04395e;
	color: #ffffff;
}
.vsc-quickopen-dir {
	font-size: 11px;
	color: #9e9e9e;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
.vsc-empty-note {
	padding: 10px 14px;
	color: #858585;
	font-size: 12px;
}
`;
	document.head.append(style);
}

interface TreeNode {
	name: string;
	path: string;
	isDirectory: boolean;
	children?: TreeNode[];
	loaded?: boolean;
}

interface OpenTab {
	path: string;
	name: string;
	content: string;
	savedContent: string;
	language: LanguageDef | null;
	cursorStart: number;
	cursorEnd: number;
	scrollTop: number;
	scrollLeft: number;
}

function baseName(path: string): string {
	const idx = path.lastIndexOf('/');
	return idx >= 0 ? path.slice(idx + 1) : path;
}

function parentDir(path: string): string {
	const idx = path.lastIndexOf('/');
	return idx > 0 ? path.slice(0, idx) : '/';
}

function joinPath(dir: string, child: string): string {
	const cleanChild = child.replace(/^\/+/, '');
	if (!dir || dir === '/') return '/' + cleanChild;
	return dir.replace(/\/+$/, '') + '/' + cleanChild;
}

function fileBadge(name: string, isDirectory: boolean): string {
	if (isDirectory) return 'DIR';
	const lower = name.toLowerCase();
	if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'TS';
	if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.jsx')) return 'JS';
	if (lower.endsWith('.json')) return '{}';
	if (lower.endsWith('.py')) return 'PY';
	if (lower.endsWith('.html') || lower.endsWith('.htm')) return '<>';
	if (lower.endsWith('.css') || lower.endsWith('.scss')) return '#';
	if (lower.endsWith('.sh') || lower.endsWith('.bash')) return '$';
	if (lower.endsWith('.md')) return 'MD';
	return 'F';
}

function svgIcon(paths: string): SVGSVGElement {
	const ns = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('width', '22');
	svg.setAttribute('height', '22');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.7');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.innerHTML = paths;
	return svg;
}

export function launchVSCode(api: DesktopAPI): BrowserWindow {
	ensureStyles();

	const bw = new BrowserWindow({
		api,
		title: 'Visual Studio Code',
		appId: 'vscode',
		icon: assetUrl('/stomp-bookmarks/icons/vscode.svg'),
		width: 1080,
		height: 700,
		minWidth: 640,
		minHeight: 420,
		backgroundColor: '#1e1e1e',
	});

	bw.mountView((container) => {
		let disposed = false;
		let kernel: VibeKernel | null = null;
		let activePanel: 'explorer' | 'search' = 'explorer';
		let sidebarVisible = true;
		let selectedPath = ROOT_DIR;
		let saveStatus = 'Ready';
		let activeLineNumber = 1;
		let activeColumnNumber = 1;

		const expandedDirs = new Set<string>([ROOT_DIR, ROOT_DIR + '/workspace']);
		const rootChildren: TreeNode[] = [];
		const tabs: OpenTab[] = [];
		let activeTabPath: string | null = null;
		let createMode: 'file' | 'folder' | null = null;
		let quickOpenEl: HTMLElement | null = null;

		const root = document.createElement('div');
		root.className = 'vsc-root';
		root.tabIndex = -1;

		const main = document.createElement('div');
		main.className = 'vsc-main';

		// Activity Bar
		const activityBar = document.createElement('div');
		activityBar.className = 'vsc-activitybar';

		const explorerBtn = document.createElement('button');
		explorerBtn.type = 'button';
		explorerBtn.className = 'vsc-act-btn active';
		explorerBtn.title = 'Explorer (Ctrl+B)';
		explorerBtn.append(svgIcon('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>'));

		const searchBtn = document.createElement('button');
		searchBtn.type = 'button';
		searchBtn.className = 'vsc-act-btn';
		searchBtn.title = 'Search in /home/user';
		searchBtn.append(svgIcon('<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>'));

		const actSpacer = document.createElement('div');
		actSpacer.className = 'vsc-act-spacer';

		const terminalBtn = document.createElement('button');
		terminalBtn.type = 'button';
		terminalBtn.className = 'vsc-act-btn';
		terminalBtn.title = 'Open Terminal';
		terminalBtn.append(svgIcon('<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>'));

		activityBar.append(explorerBtn, searchBtn, actSpacer, terminalBtn);

		// Sidebar
		const sidebar = document.createElement('div');
		sidebar.className = 'vsc-sidebar';

		const sidebarHeader = document.createElement('div');
		sidebarHeader.className = 'vsc-sidebar-header';
		const sidebarTitle = document.createElement('span');
		sidebarTitle.textContent = 'EXPLORER: USER';
		const sidebarActions = document.createElement('div');
		sidebarActions.className = 'vsc-sidebar-actions';

		const newFileBtn = document.createElement('button');
		newFileBtn.type = 'button';
		newFileBtn.className = 'vsc-icon-btn';
		newFileBtn.title = 'New File';
		newFileBtn.textContent = '+ File';

		const newFolderBtn = document.createElement('button');
		newFolderBtn.type = 'button';
		newFolderBtn.className = 'vsc-icon-btn';
		newFolderBtn.title = 'New Folder';
		newFolderBtn.textContent = '+ Dir';

		const refreshBtn = document.createElement('button');
		refreshBtn.type = 'button';
		refreshBtn.className = 'vsc-icon-btn';
		refreshBtn.title = 'Refresh Explorer';
		refreshBtn.textContent = 'Ref';

		sidebarActions.append(newFileBtn, newFolderBtn, refreshBtn);
		sidebarHeader.append(sidebarTitle, sidebarActions);

		const inlineCreateHost = document.createElement('div');
		const treeContainer = document.createElement('div');
		treeContainer.className = 'vsc-tree';

		const searchPanel = document.createElement('div');
		searchPanel.className = 'vsc-search-panel';
		searchPanel.style.display = 'none';

		const searchBox = document.createElement('div');
		searchBox.className = 'vsc-search-box';
		const searchInput = document.createElement('input');
		searchInput.type = 'text';
		searchInput.className = 'vsc-search-input';
		searchInput.placeholder = 'Search files in /home/user...';
		searchBox.append(searchInput);

		const searchResults = document.createElement('div');
		searchResults.className = 'vsc-search-results';
		searchPanel.append(searchBox, searchResults);

		sidebar.append(sidebarHeader, inlineCreateHost, treeContainer, searchPanel);

		// Editor area
		const editorArea = document.createElement('div');
		editorArea.className = 'vsc-editor-area';

		const tabBar = document.createElement('div');
		tabBar.className = 'vsc-tabs';

		const breadcrumbBar = document.createElement('div');
		breadcrumbBar.className = 'vsc-breadcrumb';

		const editorHost = document.createElement('div');
		editorHost.className = 'vsc-editor-host';

		const gutter = document.createElement('div');
		gutter.className = 'vsc-gutter';

		const codeWrap = document.createElement('div');
		codeWrap.className = 'vsc-code-wrap';

		const codePre = document.createElement('pre');
		codePre.className = 'vsc-code-pre';
		codePre.setAttribute('aria-hidden', 'true');

		const codeInput = document.createElement('textarea');
		codeInput.className = 'vsc-code-input';
		codeInput.spellcheck = false;
		codeInput.wrap = 'off';
		codeInput.autocomplete = 'off';

		codeWrap.append(codePre, codeInput);
		editorHost.append(gutter, codeWrap);

		const welcomeView = document.createElement('div');
		welcomeView.className = 'vsc-welcome';
		const welcomeHeading = document.createElement('h2');
		welcomeHeading.textContent = 'Visual Studio Code';
		const welcomeSub = document.createElement('div');
		welcomeSub.textContent = 'Connected to vibeOS guest filesystem (/home/user)';
		const welcomeBtns = document.createElement('div');
		welcomeBtns.className = 'vsc-welcome-actions';
		const welcomeNewBtn = document.createElement('button');
		welcomeNewBtn.type = 'button';
		welcomeNewBtn.className = 'vsc-welcome-btn';
		welcomeNewBtn.textContent = 'New File';
		const welcomeQuickBtn = document.createElement('button');
		welcomeQuickBtn.type = 'button';
		welcomeQuickBtn.className = 'vsc-welcome-btn secondary';
		welcomeQuickBtn.textContent = 'Quick Open (Ctrl+P)';
		const welcomeTermBtn = document.createElement('button');
		welcomeTermBtn.type = 'button';
		welcomeTermBtn.className = 'vsc-welcome-btn secondary';
		welcomeTermBtn.textContent = 'Open Terminal';
		welcomeBtns.append(welcomeNewBtn, welcomeQuickBtn, welcomeTermBtn);

		const welcomeHints = document.createElement('div');
		welcomeHints.className = 'vsc-welcome-hints';
		welcomeHints.innerHTML =
			'<kbd>Ctrl+P</kbd> Quick Open &nbsp; <kbd>Ctrl+S</kbd> Save to Guest FS &nbsp; <kbd>Ctrl+B</kbd> Toggle Sidebar';
		welcomeView.append(welcomeHeading, welcomeSub, welcomeBtns, welcomeHints);

		editorArea.append(tabBar, breadcrumbBar, editorHost, welcomeView);
		main.append(activityBar, sidebar, editorArea);

		// Status bar
		const statusBar = document.createElement('div');
		statusBar.className = 'vsc-statusbar';

		const statusLeft = document.createElement('div');
		statusLeft.className = 'vsc-status-left';
		const statusBadge = document.createElement('span');
		statusBadge.className = 'vsc-status-badge';
		statusBadge.textContent = 'vibeOS';
		const statusPath = document.createElement('span');
		statusPath.className = 'vsc-status-path';
		statusPath.textContent = ROOT_DIR;
		const statusSave = document.createElement('span');
		statusSave.textContent = saveStatus;
		statusLeft.append(statusBadge, statusPath, statusSave);

		const statusRight = document.createElement('div');
		statusRight.className = 'vsc-status-right';
		const statusPos = document.createElement('span');
		statusPos.textContent = 'Ln 1, Col 1';
		const statusIndent = document.createElement('span');
		statusIndent.textContent = 'Spaces: 2';
		const statusEncoding = document.createElement('span');
		statusEncoding.textContent = 'UTF-8';
		const statusLang = document.createElement('span');
		statusLang.textContent = 'Plain Text';
		statusRight.append(statusPos, statusIndent, statusEncoding, statusLang);

		statusBar.append(statusLeft, statusRight);
		root.append(main, statusBar);
		container.replaceChildren(root);

		const getActiveTab = (): OpenTab | null =>
			activeTabPath ? tabs.find((t) => t.path === activeTabPath) ?? null : null;

		const isTabModified = (tab: OpenTab): boolean => tab.content !== tab.savedContent;

		const updateStatusBar = (): void => {
			const tab = getActiveTab();
			statusPath.textContent = tab ? tab.path : ROOT_DIR;
			statusSave.textContent = tab ? (isTabModified(tab) ? 'Modified' : saveStatus) : saveStatus;
			statusPos.textContent = `Ln ${activeLineNumber}, Col ${activeColumnNumber}`;
			statusLang.textContent = tab?.language?.name ?? 'Plain Text';
			bw.setTitle(tab ? `${isTabModified(tab) ? '* ' : ''}${tab.name} - Visual Studio Code` : 'Visual Studio Code');
		};

		const updateCursorMetrics = (): void => {
			const tab = getActiveTab();
			if (!tab) return;
			const pos = codeInput.selectionStart ?? 0;
			tab.cursorStart = pos;
			tab.cursorEnd = codeInput.selectionEnd ?? pos;
			const before = codeInput.value.slice(0, pos);
			const lines = before.split('\n');
			activeLineNumber = lines.length;
			activeColumnNumber = (lines[lines.length - 1]?.length ?? 0) + 1;
			renderGutter(codeInput.value);
			updateStatusBar();
		};

		const renderGutter = (text: string): void => {
			const count = text.split('\n').length;
			const frag = document.createDocumentFragment();
			for (let i = 1; i <= count; i++) {
				const line = document.createElement('div');
				line.className = i === activeLineNumber ? 'vsc-gutter-line active' : 'vsc-gutter-line';
				line.textContent = String(i);
				frag.append(line);
			}
			gutter.replaceChildren(frag);
			gutter.scrollTop = codeInput.scrollTop;
		};

		const renderHighlight = (tab: OpenTab): void => {
			codePre.innerHTML = highlightToHtml(tab.content, tab.language?.id ?? null) + '\n';
			codePre.scrollTop = codeInput.scrollTop;
			codePre.scrollLeft = codeInput.scrollLeft;
		};

		const renderBreadcrumbs = (tab: OpenTab | null): void => {
			breadcrumbBar.replaceChildren();
			if (!tab) {
				breadcrumbBar.style.display = 'none';
				return;
			}
			breadcrumbBar.style.display = 'flex';
			const parts = tab.path.split('/').filter(Boolean);
			parts.forEach((part, idx) => {
				if (idx > 0) {
					const sep = document.createElement('span');
					sep.className = 'vsc-breadcrumb-sep';
					sep.textContent = '>';
					breadcrumbBar.append(sep);
				}
				const seg = document.createElement('span');
				seg.textContent = part;
				if (idx === parts.length - 1) seg.className = 'vsc-breadcrumb-cur';
				breadcrumbBar.append(seg);
			});
		};

		const renderTabs = (): void => {
			tabBar.replaceChildren();
			for (const tab of tabs) {
				const el = document.createElement('div');
				el.className = tab.path === activeTabPath ? 'vsc-tab active' : 'vsc-tab';
				el.title = tab.path;
				el.addEventListener('click', () => activateTab(tab.path));

				const label = document.createElement('span');
				label.className = 'vsc-tab-label';
				label.textContent = tab.name;
				el.append(label);

				if (isTabModified(tab)) {
					const dot = document.createElement('span');
					dot.className = 'vsc-tab-dot';
					dot.textContent = '●';
					dot.title = 'Unsaved changes';
					el.append(dot);
				}

				const closeBtn = document.createElement('button');
				closeBtn.type = 'button';
				closeBtn.className = 'vsc-tab-close';
				closeBtn.textContent = '×';
				closeBtn.title = 'Close';
				closeBtn.addEventListener('click', (ev) => {
					ev.stopPropagation();
					closeTab(tab.path);
				});
				el.append(closeBtn);
				tabBar.append(el);
			}
		};

		const syncEditorVisibility = (): void => {
			const tab = getActiveTab();
			if (!tab) {
				editorHost.style.display = 'none';
				welcomeView.style.display = 'flex';
				renderBreadcrumbs(null);
				updateStatusBar();
				return;
			}
			welcomeView.style.display = 'none';
			editorHost.style.display = 'flex';
			codeInput.value = tab.content;
			codeInput.selectionStart = tab.cursorStart;
			codeInput.selectionEnd = tab.cursorEnd;
			codeInput.scrollTop = tab.scrollTop;
			codeInput.scrollLeft = tab.scrollLeft;
			renderBreadcrumbs(tab);
			renderHighlight(tab);
			updateCursorMetrics();
		};

		const activateTab = (path: string): void => {
			const current = getActiveTab();
			if (current) {
				current.scrollTop = codeInput.scrollTop;
				current.scrollLeft = codeInput.scrollLeft;
			}
			activeTabPath = path;
			selectedPath = path;
			renderTabs();
			syncEditorVisibility();
			renderTree();
			codeInput.focus();
		};

		const closeTab = (path: string): void => {
			const idx = tabs.findIndex((t) => t.path === path);
			if (idx < 0) return;
			tabs.splice(idx, 1);
			if (activeTabPath === path) {
				const next = tabs[idx] ?? tabs[idx - 1] ?? null;
				activeTabPath = next ? next.path : null;
			}
			renderTabs();
			syncEditorVisibility();
		};

		const openFile = async (filePath: string, jumpToLine?: number): Promise<void> => {
			if (!kernel || disposed) return;
			const existing = tabs.find((t) => t.path === filePath);
			if (existing) {
				activateTab(filePath);
				if (jumpToLine && jumpToLine > 0) jumpEditorToLine(jumpToLine);
				return;
			}
			try {
				const content = await kernel.fs.readFile(filePath);
				if (disposed) return;
				const tab: OpenTab = {
					path: filePath,
					name: baseName(filePath),
					content,
					savedContent: content,
					language: detectLanguage(filePath, content),
					cursorStart: 0,
					cursorEnd: 0,
					scrollTop: 0,
					scrollLeft: 0,
				};
				tabs.push(tab);
				saveStatus = 'Saved';
				activateTab(filePath);
				if (jumpToLine && jumpToLine > 0) jumpEditorToLine(jumpToLine);
			} catch (err) {
				saveStatus = err instanceof Error ? err.message : 'Failed to open file';
				updateStatusBar();
			}
		};

		const jumpEditorToLine = (lineNumber: number): void => {
			const lines = codeInput.value.split('\n');
			const clamped = Math.max(1, Math.min(lineNumber, lines.length));
			let offset = 0;
			for (let i = 0; i < clamped - 1; i++) {
				offset += (lines[i]?.length ?? 0) + 1;
			}
			codeInput.focus();
			codeInput.setSelectionRange(offset, offset);
			codeInput.scrollTop = Math.max(0, (clamped - 4) * 20);
			codePre.scrollTop = codeInput.scrollTop;
			gutter.scrollTop = codeInput.scrollTop;
			updateCursorMetrics();
		};

		const saveActiveTab = async (): Promise<void> => {
			const tab = getActiveTab();
			if (!tab || !kernel) return;
			saveStatus = 'Saving...';
			updateStatusBar();
			try {
				await kernel.fs.writeFile(tab.path, tab.content);
				tab.savedContent = tab.content;
				saveStatus = 'Saved';
				renderTabs();
				updateStatusBar();
			} catch (err) {
				saveStatus = err instanceof Error ? `Save failed: ${err.message}` : 'Save failed';
				updateStatusBar();
			}
		};

		const readDirectoryChildren = async (dirPath: string): Promise<TreeNode[]> => {
			if (!kernel) return [];
			let names: string[];
			try {
				names = await kernel.fs.readdir(dirPath);
			} catch {
				return [];
			}
			const nodes: TreeNode[] = [];
			for (const name of names) {
				const childPath = joinPath(dirPath, name);
				let isDirectory = false;
				try {
					const stat = await kernel.fs.stat(childPath);
					isDirectory = stat.isDirectory;
				} catch {
					// Skip unreadable entries.
					continue;
				}
				const node: TreeNode = {
					name,
					path: childPath,
					isDirectory,
				};
				if (isDirectory && expandedDirs.has(childPath)) {
					node.children = await readDirectoryChildren(childPath);
					node.loaded = true;
				}
				nodes.push(node);
			}
			nodes.sort((a, b) => {
				if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
				return a.name.localeCompare(b.name);
			});
			return nodes;
		};

		const refreshTree = async (): Promise<void> => {
			if (!kernel || disposed) return;
			const loaded = await readDirectoryChildren(ROOT_DIR);
			if (disposed) return;
			rootChildren.length = 0;
			rootChildren.push(...loaded);
			renderTree();
		};

		const renderTreeNodes = (nodes: TreeNode[], depth: number, frag: DocumentFragment): void => {
			for (const node of nodes) {
				const row = document.createElement('div');
				row.className = node.path === selectedPath ? 'vsc-tree-row selected' : 'vsc-tree-row';
				row.style.paddingLeft = `${8 + depth * 14}px`;
				row.title = node.path;

				const chevron = document.createElement('span');
				chevron.className = 'vsc-tree-chevron';
				chevron.textContent = node.isDirectory ? (expandedDirs.has(node.path) ? 'v' : '>') : '';

				const icon = document.createElement('span');
				icon.className = node.isDirectory ? 'vsc-tree-icon dir' : 'vsc-tree-icon';
				icon.textContent = fileBadge(node.name, node.isDirectory);

				const name = document.createElement('span');
				name.className = 'vsc-tree-name';
				name.textContent = node.name;

				row.append(chevron, icon, name);
				row.addEventListener('click', () => {
					selectedPath = node.path;
					if (node.isDirectory) {
						if (expandedDirs.has(node.path)) {
							expandedDirs.delete(node.path);
							renderTree();
						} else {
							expandedDirs.add(node.path);
							void (async () => {
								node.children = await readDirectoryChildren(node.path);
								node.loaded = true;
								renderTree();
							})();
						}
					} else {
						void openFile(node.path);
					}
				});

				frag.append(row);
				if (node.isDirectory && expandedDirs.has(node.path) && node.children) {
					renderTreeNodes(node.children, depth + 1, frag);
				}
			}
		};

		const renderTree = (): void => {
			if (!kernel) {
				treeContainer.innerHTML = '<div class="vsc-empty-note">Booting guest filesystem...</div>';
				return;
			}
			if (rootChildren.length === 0) {
				treeContainer.innerHTML = '<div class="vsc-empty-note">Empty folder (/home/user)</div>';
				return;
			}
			const frag = document.createDocumentFragment();
			renderTreeNodes(rootChildren, 0, frag);
			treeContainer.replaceChildren(frag);
		};

		const activeDirectoryForCreate = async (): Promise<string> => {
			if (!kernel) return ROOT_DIR;
			if (!selectedPath || selectedPath === ROOT_DIR) return ROOT_DIR;
			try {
				const st = await kernel.fs.stat(selectedPath);
				return st.isDirectory ? selectedPath : parentDir(selectedPath);
			} catch {
				return ROOT_DIR;
			}
		};

		const showInlineCreate = (mode: 'file' | 'folder'): void => {
			createMode = mode;
			if (!sidebarVisible || activePanel !== 'explorer') {
				sidebarVisible = true;
				activePanel = 'explorer';
				syncSidebarState();
			}
			inlineCreateHost.replaceChildren();
			const bar = document.createElement('div');
			bar.className = 'vsc-inline-create';
			const input = document.createElement('input');
			input.type = 'text';
			input.placeholder = mode === 'file' ? 'new-file.ts (Enter)' : 'new-folder (Enter)';
			const cancel = (): void => {
				createMode = null;
				inlineCreateHost.replaceChildren();
			};
			input.addEventListener('keydown', (ev) => {
				if (ev.key === 'Escape') {
					ev.preventDefault();
					cancel();
					return;
				}
				if (ev.key === 'Enter') {
					ev.preventDefault();
					const raw = input.value.trim();
					if (!raw || !kernel) {
						cancel();
						return;
					}
					const kind = createMode;
					cancel();
					void (async () => {
						const baseDir = await activeDirectoryForCreate();
						const target = raw.startsWith('/') ? raw : joinPath(baseDir, raw);
						try {
							if (kind === 'folder') {
								await kernel!.fs.mkdir(target, { recursive: true });
								expandedDirs.add(baseDir);
								expandedDirs.add(target);
								selectedPath = target;
								saveStatus = `Created ${baseName(target)}/`;
								await refreshTree();
								updateStatusBar();
							} else {
								await kernel!.fs.writeFile(target, '');
								expandedDirs.add(baseDir);
								selectedPath = target;
								await refreshTree();
								await openFile(target);
							}
						} catch (err) {
							saveStatus = err instanceof Error ? err.message : 'Create failed';
							updateStatusBar();
						}
					})();
				}
			});
			bar.append(input);
			inlineCreateHost.append(bar);
			input.focus();
		};

		const collectAllFiles = async (dir: string, out: string[] = []): Promise<string[]> => {
			if (!kernel || out.length >= MAX_SEARCH_FILES) return out;
			let entries: string[];
			try {
				entries = await kernel.fs.readdir(dir);
			} catch {
				return out;
			}
			for (const name of entries) {
				if (out.length >= MAX_SEARCH_FILES) break;
				if (name === '.git' || name === 'node_modules') continue;
				const full = joinPath(dir, name);
				try {
					const st = await kernel.fs.stat(full);
					if (st.isDirectory) {
						await collectAllFiles(full, out);
					} else if (st.isFile) {
						out.push(full);
					}
				} catch {
					// Ignore unreadable entry.
				}
			}
			return out;
		};

		let searchSeq = 0;
		const runSearch = async (query: string): Promise<void> => {
			const seq = ++searchSeq;
			const needle = query.trim().toLowerCase();
			if (!needle || !kernel) {
				searchResults.innerHTML = '<div class="vsc-empty-note">Type to search files under /home/user</div>';
				return;
			}
			searchResults.innerHTML = '<div class="vsc-empty-note">Searching...</div>';
			const files = await collectAllFiles(ROOT_DIR);
			if (seq !== searchSeq || disposed) return;

			const frag = document.createDocumentFragment();
			let matches = 0;
			for (const filePath of files) {
				if (matches >= 80) break;
				try {
					const st = await kernel.fs.stat(filePath);
					if (st.size > MAX_SEARCH_FILE_BYTES) continue;
					const text = await kernel.fs.readFile(filePath);
					const lines = text.split('\n');
					for (let i = 0; i < lines.length; i++) {
						if (lines[i]!.toLowerCase().includes(needle)) {
							matches++;
							const item = document.createElement('div');
							item.className = 'vsc-search-item';
							const fileLabel = document.createElement('div');
							fileLabel.className = 'vsc-search-file';
							fileLabel.textContent = `${filePath.replace(ROOT_DIR + '/', '')}:${i + 1}`;
							const preview = document.createElement('div');
							preview.className = 'vsc-search-preview';
							preview.textContent = lines[i]!.trim().slice(0, 120);
							item.append(fileLabel, preview);
							const lineNum = i + 1;
							item.addEventListener('click', () => {
								void openFile(filePath, lineNum);
							});
							frag.append(item);
							if (matches >= 80) break;
						}
					}
				} catch {
					// Skip binary or unreadable files.
				}
			}
			if (seq !== searchSeq || disposed) return;
			if (matches === 0) {
				searchResults.innerHTML = '<div class="vsc-empty-note">No matches found</div>';
			} else {
				searchResults.replaceChildren(frag);
			}
		};

		const closeQuickOpen = (): void => {
			quickOpenEl?.remove();
			quickOpenEl = null;
			if (getActiveTab()) codeInput.focus();
		};

		const openQuickOpen = async (): Promise<void> => {
			if (quickOpenEl) {
				closeQuickOpen();
				return;
			}
			const backdrop = document.createElement('div');
			backdrop.className = 'vsc-quickopen-backdrop';
			const box = document.createElement('div');
			box.className = 'vsc-quickopen';
			const input = document.createElement('input');
			input.type = 'text';
			input.className = 'vsc-quickopen-input';
			input.placeholder = 'Go to file in /home/user...';
			const list = document.createElement('div');
			list.className = 'vsc-quickopen-list';
			box.append(input, list);
			backdrop.append(box);
			root.append(backdrop);
			quickOpenEl = backdrop;

			backdrop.addEventListener('click', (ev) => {
				if (ev.target === backdrop) closeQuickOpen();
			});

			let allFiles: string[] = [];
			let filtered: string[] = [];
			let activeIdx = 0;

			const renderList = (): void => {
				const q = input.value.trim().toLowerCase();
				filtered = q
					? allFiles.filter((p) => p.toLowerCase().includes(q))
					: allFiles.slice(0, 40);
				if (activeIdx >= filtered.length) activeIdx = 0;
				list.replaceChildren();
				if (filtered.length === 0) {
					list.innerHTML = '<div class="vsc-empty-note">No matching files</div>';
					return;
				}
				filtered.slice(0, 40).forEach((filePath, idx) => {
					const row = document.createElement('div');
					row.className = idx === activeIdx ? 'vsc-quickopen-item active' : 'vsc-quickopen-item';
					const nameEl = document.createElement('span');
					nameEl.textContent = baseName(filePath);
					const dirEl = document.createElement('span');
					dirEl.className = 'vsc-quickopen-dir';
					dirEl.textContent = parentDir(filePath);
					row.append(nameEl, dirEl);
					row.addEventListener('click', () => {
						closeQuickOpen();
						void openFile(filePath);
					});
					list.append(row);
				});
			};

			input.addEventListener('input', () => {
				activeIdx = 0;
				renderList();
			});
			input.addEventListener('keydown', (ev) => {
				if (ev.key === 'Escape') {
					ev.preventDefault();
					closeQuickOpen();
					return;
				}
				if (ev.key === 'ArrowDown') {
					ev.preventDefault();
					if (filtered.length > 0) {
						activeIdx = (activeIdx + 1) % Math.min(filtered.length, 40);
						renderList();
					}
					return;
				}
				if (ev.key === 'ArrowUp') {
					ev.preventDefault();
					const len = Math.min(filtered.length, 40);
					if (len > 0) {
						activeIdx = (activeIdx - 1 + len) % len;
						renderList();
					}
					return;
				}
				if (ev.key === 'Enter') {
					ev.preventDefault();
					const chosen = filtered[activeIdx];
					closeQuickOpen();
					if (chosen) void openFile(chosen);
				}
			});

			input.focus();
			list.innerHTML = '<div class="vsc-empty-note">Indexing /home/user...</div>';
			allFiles = await collectAllFiles(ROOT_DIR);
			if (!disposed && quickOpenEl === backdrop) {
				renderList();
			}
		};

		const syncSidebarState = (): void => {
			sidebar.classList.toggle('collapsed', !sidebarVisible);
			explorerBtn.classList.toggle('active', sidebarVisible && activePanel === 'explorer');
			searchBtn.classList.toggle('active', sidebarVisible && activePanel === 'search');
			const isExplorer = activePanel === 'explorer';
			sidebarTitle.textContent = isExplorer ? 'EXPLORER: USER' : 'SEARCH';
			sidebarActions.style.display = isExplorer ? 'flex' : 'none';
			inlineCreateHost.style.display = isExplorer ? 'block' : 'none';
			treeContainer.style.display = isExplorer ? 'block' : 'none';
			searchPanel.style.display = isExplorer ? 'none' : 'flex';
		};

		explorerBtn.addEventListener('click', () => {
			if (sidebarVisible && activePanel === 'explorer') {
				sidebarVisible = false;
			} else {
				sidebarVisible = true;
				activePanel = 'explorer';
			}
			syncSidebarState();
		});

		searchBtn.addEventListener('click', () => {
			if (sidebarVisible && activePanel === 'search') {
				sidebarVisible = false;
			} else {
				sidebarVisible = true;
				activePanel = 'search';
			}
			syncSidebarState();
			if (sidebarVisible && activePanel === 'search') {
				searchInput.focus();
			}
		});

		terminalBtn.addEventListener('click', () => {
			void (async () => {
				const cwd = await activeDirectoryForCreate();
				openShellTerminal(api, cwd);
			})();
		});

		newFileBtn.addEventListener('click', () => showInlineCreate('file'));
		newFolderBtn.addEventListener('click', () => showInlineCreate('folder'));
		refreshBtn.addEventListener('click', () => void refreshTree());
		welcomeNewBtn.addEventListener('click', () => showInlineCreate('file'));
		welcomeQuickBtn.addEventListener('click', () => void openQuickOpen());
		welcomeTermBtn.addEventListener('click', () => openShellTerminal(api, ROOT_DIR));

		let searchDebounce: number | null = null;
		searchInput.addEventListener('input', () => {
			if (searchDebounce !== null) window.clearTimeout(searchDebounce);
			searchDebounce = window.setTimeout(() => {
				void runSearch(searchInput.value);
			}, 160);
		});

		codeInput.addEventListener('input', () => {
			const tab = getActiveTab();
			if (!tab) return;
			tab.content = codeInput.value;
			if (!tab.language) {
				tab.language = detectLanguage(tab.path, tab.content);
			}
			renderHighlight(tab);
			renderTabs();
			updateCursorMetrics();
		});

		codeInput.addEventListener('scroll', () => {
			codePre.scrollTop = codeInput.scrollTop;
			codePre.scrollLeft = codeInput.scrollLeft;
			gutter.scrollTop = codeInput.scrollTop;
		});

		codeInput.addEventListener('click', updateCursorMetrics);
		codeInput.addEventListener('keyup', updateCursorMetrics);

		codeInput.addEventListener('keydown', (ev) => {
			if (ev.key === 'Tab') {
				ev.preventDefault();
				const tab = getActiveTab();
				if (!tab) return;
				const start = codeInput.selectionStart;
				const end = codeInput.selectionEnd;
				const value = codeInput.value;
				if (!ev.shiftKey) {
					codeInput.value = value.slice(0, start) + '  ' + value.slice(end);
					codeInput.selectionStart = codeInput.selectionEnd = start + 2;
				} else if (start >= 2 && value.slice(start - 2, start) === '  ') {
					codeInput.value = value.slice(0, start - 2) + value.slice(end);
					codeInput.selectionStart = codeInput.selectionEnd = start - 2;
				}
				tab.content = codeInput.value;
				renderHighlight(tab);
				renderTabs();
				updateCursorMetrics();
			}
		});

		const onRootKeyDown = (ev: KeyboardEvent): void => {
			const mod = ev.ctrlKey || ev.metaKey;
			if (!mod) return;
			const key = ev.key.toLowerCase();
			if (key === 's') {
				ev.preventDefault();
				ev.stopPropagation();
				void saveActiveTab();
			} else if (key === 'p') {
				ev.preventDefault();
				ev.stopPropagation();
				void openQuickOpen();
			} else if (key === 'b') {
				ev.preventDefault();
				ev.stopPropagation();
				sidebarVisible = !sidebarVisible;
				syncSidebarState();
			}
		};
		root.addEventListener('keydown', onRootKeyDown, true);

		syncSidebarState();
		syncEditorVisibility();
		renderTree();

		void getKernel()
			.then(async (k) => {
				if (disposed) return;
				kernel = k;
				saveStatus = 'Saved';
				await refreshTree();
				updateStatusBar();
			})
			.catch((err: unknown) => {
				if (disposed) return;
				saveStatus = err instanceof Error ? err.message : 'Kernel unavailable';
				treeContainer.innerHTML = `<div class="vsc-empty-note">${escapeHtml(saveStatus)}</div>`;
				updateStatusBar();
			});

		return () => {
			disposed = true;
			if (searchDebounce !== null) window.clearTimeout(searchDebounce);
			root.removeEventListener('keydown', onRootKeyDown, true);
		};
	});

	return bw;
}
