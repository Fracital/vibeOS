// Lightweight syntax highlighter and language detector for Mousepad's
// GtkSourceBuffer + GtkTextView. Applies GtkTextTags so GtkTextView renders
// colored spans natively in DOM without any external parser dependency.
import type { GtkTextBuffer } from '../../vgtk/widgets/textBuffer';

export interface HighlightLanguage {
	readonly id: string;
	readonly name: string;
	readonly extensions: readonly string[];
	readonly shebangs?: readonly RegExp[];
}

export const MOUSEPAD_LANGUAGES: readonly HighlightLanguage[] = [
	{ id: 'javascript', name: 'JavaScript', extensions: ['.js', '.mjs', '.cjs', '.jsx'], shebangs: [/^#!.*\b(node|deno|bun)\b/] },
	{ id: 'typescript', name: 'TypeScript', extensions: ['.ts', '.tsx', '.mts', '.cts'] },
	{ id: 'html', name: 'HTML / XML', extensions: ['.html', '.htm', '.xml', '.svg', '.astro', '.xhtml'] },
	{ id: 'css', name: 'CSS', extensions: ['.css', '.scss', '.less'] },
	{ id: 'json', name: 'JSON', extensions: ['.json', '.jsonc'] },
	{ id: 'sh', name: 'Shell', extensions: ['.sh', '.bash', '.zsh', '.profile', '.bashrc'], shebangs: [/^#!.*\b(sh|bash|zsh|dash|ash|dsh)\b/] },
	{ id: 'python', name: 'Python', extensions: ['.py', '.pyw'], shebangs: [/^#!.*\bpython[23]?\b/] },
	{ id: 'c', name: 'C / C++', extensions: ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh'] },
	{ id: 'rust', name: 'Rust', extensions: ['.rs'] },
	{ id: 'go', name: 'Go', extensions: ['.go'] },
	{ id: 'markdown', name: 'Markdown', extensions: ['.md', '.markdown'] },
	{ id: 'ini', name: 'INI / Config', extensions: ['.ini', '.conf', '.cfg', '.desktop', '.toml', '.env', '.service'] },
];

export function detectLanguage(filename: string | null | undefined, text: string): HighlightLanguage | null {
	const name = (filename ?? '').trim().toLowerCase();
	if (name) {
		for (const lang of MOUSEPAD_LANGUAGES) {
			if (lang.extensions.some(ext => name.endsWith(ext))) return lang;
		}
		if (name.endsWith('makefile') || name.endsWith('dockerfile')) return MOUSEPAD_LANGUAGES.find(l => l.id === 'sh') ?? null;
	}
	const firstLine = text.slice(0, 120).split('\n', 1)[0] ?? '';
	if (firstLine.startsWith('#!')) {
		for (const lang of MOUSEPAD_LANGUAGES) {
			if (lang.shebangs?.some(re => re.test(firstLine))) return lang;
		}
	}
	if (firstLine.trimStart().startsWith('<!DOCTYPE') || firstLine.trimStart().startsWith('<html') || firstLine.trimStart().startsWith('<?xml')) {
		return MOUSEPAD_LANGUAGES.find(l => l.id === 'html') ?? null;
	}
	return null;
}

export function languageById(id: string | null): HighlightLanguage | null {
	if (!id) return null;
	return MOUSEPAD_LANGUAGES.find(l => l.id === id) ?? null;
}

type TokenKind = 'comment' | 'string' | 'keyword' | 'type' | 'number' | 'tag' | 'attr' | 'heading';

const TAG_PREFIX = 'mousepad-hl-';
const ALL_KINDS: readonly TokenKind[] = ['comment', 'string', 'keyword', 'type', 'number', 'tag', 'attr', 'heading'];

// Classic GtkSourceView / Tango palette (crisp on light editor background).
const PALETTE: Record<TokenKind, Record<string, unknown>> = {
	comment: { foreground: '#5c6a72', style: 'italic' },
	string: { foreground: '#a31515' },
	keyword: { foreground: '#0000ff', weight: 600 },
	type: { foreground: '#267f99', weight: 600 },
	number: { foreground: '#098658' },
	tag: { foreground: '#800000', weight: 600 },
	attr: { foreground: '#795e26' },
	heading: { foreground: '#1a5fb4', weight: 700 },
};

const JS_KEYWORDS = 'async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|enum|export|extends|false|finally|for|from|function|if|implements|import|in|instanceof|interface|let|new|null|of|package|private|protected|public|readonly|return|static|super|switch|this|throw|true|try|type|typeof|undefined|var|void|while|with|yield';
const PY_KEYWORDS = 'False|None|True|and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield';
const C_KEYWORDS = 'auto|break|case|const|continue|default|do|else|enum|extern|false|for|goto|if|inline|namespace|new|nullptr|return|sizeof|static|struct|switch|template|this|true|typedef|typename|union|using|virtual|volatile|while|class|public|private|protected';
const C_TYPES = 'void|bool|char|short|int|long|float|double|signed|unsigned|size_t|ssize_t|uint8_t|uint16_t|uint32_t|uint64_t|int8_t|int16_t|int32_t|int64_t|std|string|vector';
const RUST_KEYWORDS = 'as|async|await|break|const|continue|crate|dyn|else|enum|extern|false|fn|for|if|impl|in|let|loop|match|mod|move|mut|pub|ref|return|self|Self|static|struct|super|trait|true|type|unsafe|use|where|while';
const RUST_TYPES = 'bool|char|str|u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize|f32|f64|Option|Result|String|Vec|Box|Arc|Rc';
const GO_KEYWORDS = 'break|case|chan|const|continue|default|defer|else|fallthrough|for|func|go|goto|if|import|interface|map|package|range|return|select|struct|switch|type|var|true|false|nil';
const GO_TYPES = 'bool|byte|complex64|complex128|error|float32|float64|int|int8|int16|int32|int64|rune|string|uint|uint8|uint16|uint32|uint64|uintptr|any';
const SH_KEYWORDS = 'case|do|done|elif|else|esac|fi|for|function|if|in|local|readonly|return|select|then|until|while|export|unset|shift|exit|echo|printf|cd|test';

interface Rule { kind: TokenKind; pattern: RegExp }

function rulesFor(langId: string): Rule[] {
	switch (langId) {
		case 'javascript':
		case 'typescript':
			return [
				{ kind: 'comment', pattern: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g },
				{ kind: 'string', pattern: /`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${JS_KEYWORDS})\\b`, 'g') },
				{ kind: 'type', pattern: /\b(?:string|number|boolean|unknown|never|any|object|bigint|symbol|Promise|Record|Array|Map|Set|Uint8Array|HTMLElement)\b/g },
				{ kind: 'number', pattern: /\b(?:0x[0-9a-fA-F]+|0b[01]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/g },
			];
		case 'python':
			return [
				{ kind: 'comment', pattern: /#[^\n]*/g },
				{ kind: 'string', pattern: /"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${PY_KEYWORDS})\\b`, 'g') },
				{ kind: 'type', pattern: /\b(?:int|float|str|bool|list|dict|set|tuple|bytes|object|Exception)\b/g },
				{ kind: 'number', pattern: /\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b/g },
			];
		case 'c':
			return [
				{ kind: 'comment', pattern: /\/\/[^\n]*|\/\*[\s\S]*?\*\//g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'heading', pattern: /^\s*#\s*[a-zA-Z_]+[^\n]*/gm },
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
		case 'sh':
			return [
				{ kind: 'comment', pattern: /#[^\n]*/g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\])*"|'[^']*'/g },
				{ kind: 'keyword', pattern: new RegExp(`\\b(?:${SH_KEYWORDS})\\b`, 'g') },
				{ kind: 'attr', pattern: /\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!])/g },
				{ kind: 'number', pattern: /\b\d+\b/g },
			];
		case 'json':
			return [
				{ kind: 'attr', pattern: /"(?:\\.|[^"\\\n])*"(?=\s*:)/g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\\n])*"/g },
				{ kind: 'keyword', pattern: /\b(?:true|false|null)\b/g },
				{ kind: 'number', pattern: /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/g },
			];
		case 'css':
			return [
				{ kind: 'comment', pattern: /\/\*[\s\S]*?\*\//g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g },
				{ kind: 'keyword', pattern: /@[a-zA-Z-]+|!important\b/g },
				{ kind: 'attr', pattern: /[a-zA-Z-]+(?=\s*:)/g },
				{ kind: 'number', pattern: /#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|fr|s|ms|deg)?\b/g },
			];
		case 'html':
			return [
				{ kind: 'comment', pattern: /<!--[\s\S]*?-->/g },
				{ kind: 'string', pattern: /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g },
				{ kind: 'tag', pattern: /<\/?[a-zA-Z][a-zA-Z0-9:-]*|\/?>/g },
				{ kind: 'attr', pattern: /\b[a-zA-Z_:][a-zA-Z0-9_.:-]*(?=\s*=)/g },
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

export function applySyntaxHighlight(buffer: GtkTextBuffer, langId: string | null): void {
	const start = buffer.getStartIter();
	const end = buffer.getEndIter();
	for (const kind of ALL_KINDS) {
		const name = TAG_PREFIX + kind;
		if (buffer.tagTable.lookup(name)) buffer.removeTagByName(name, start, end);
	}
	if (!langId) return;
	const text = buffer.getText();
	// Guard against huge files freezing the main thread.
	if (!text || text.length > 120_000) return;
	const rules = rulesFor(langId);
	if (!rules.length) return;

	// Build a UTF-16 -> codepoint offset map only if non-ASCII chars exist.
	const hasAstral = /[\uD800-\uDFFF]/.test(text);
	const toOffset = (utf16: number): number => {
		if (!hasAstral) return utf16;
		return Array.from(text.slice(0, utf16)).length;
	};

	const occupied = new Uint8Array(text.length);
	const spans: { kind: TokenKind; start: number; end: number }[] = [];
	for (const rule of rules) {
		rule.pattern.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = rule.pattern.exec(text)) !== null) {
			const s = match.index;
			const e = s + match[0].length;
			if (e <= s) { rule.pattern.lastIndex = s + 1; continue; }
			let clash = false;
			for (let i = s; i < e; i++) {
				if (occupied[i]) { clash = true; break; }
			}
			if (clash) continue;
			occupied.fill(1, s, e);
			spans.push({ kind: rule.kind, start: toOffset(s), end: toOffset(e) });
		}
	}

	for (const kind of ALL_KINDS) {
		const name = TAG_PREFIX + kind;
		if (!buffer.tagTable.lookup(name)) buffer.createTag(name, PALETTE[kind]);
	}
	for (const span of spans) {
		buffer.applyTagByName(TAG_PREFIX + span.kind, buffer.getIterAtOffset(span.start), buffer.getIterAtOffset(span.end));
	}
}
