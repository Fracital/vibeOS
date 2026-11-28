// GRegex as xfce_appfinder_actions_execute uses it: g_regex_new (pattern, 0, 0)
// and g_regex_match. GLib 2.86 compiles with PCRE2_UTF | PCRE2_UCP, newline
// convention ANY and \R as any Unicode newline (glib/gregex.c regex_compile).
// ECMAScript RegExp differs in $ before a final newline, which characters "."
// excludes, Unicode \w \d \s \b, possessive and atomic groups, unset-capture
// retention in loops, recursion, conditionals and verbs, so custom actions
// use this backtracking matcher instead. Results are checked against host
// GLib in tests/regex.test.cjs (fixture tests/regex-oracle.json).

export class RegexError extends Error {}

class LimitError extends Error {}
class PruneSignal { constructor(readonly skipTo = -1) {} }
class ThenSignal { constructor(readonly alt: number) {} }
const commitSignal = { commit: true };

type Newline = 'any' | 'anycrlf' | 'lf' | 'cr' | 'crlf' | 'nul';

interface Flags { i: boolean; m: boolean; s: boolean; x: boolean; xx: boolean; n: boolean; U: boolean; J: boolean }

type Pred = (cp: number) => boolean;

type Cond =
	| { kind: 'group'; index?: number; name?: string }
	| { kind: 'recursion'; index?: number; name?: string }
	| { kind: 'define' }
	| { kind: 'const'; value: boolean }
	| { kind: 'assert'; node: Look };

interface Look { t: 'look'; ahead: boolean; neg: boolean; atomic: boolean; body: Node }

type Node =
	| { t: 'empty' }
	| { t: 'char'; cp: number; i: boolean }
	| { t: 'set'; pred: Pred }
	| { t: 'dot'; all: boolean }
	| { t: 'seq'; items: Node[] }
	| { t: 'alt'; alts: Node[]; id: number }
	| { t: 'cap'; index: number; body: Node }
	| { t: 'group'; body: Node }
	| { t: 'atomic'; body: Node }
	| Look
	| { t: 'rep'; body: Node; min: number; max: number; mode: 'greedy' | 'lazy' | 'possessive' }
	| { t: 'assert'; kind: 'bol' | 'mbol' | 'eol' | 'meol' | 'A' | 'Z' | 'z' | 'G' | 'b' | 'B' }
	| { t: 'ref'; index?: number; name?: string; i: boolean }
	| { t: 'call'; index?: number; name?: string }
	| { t: 'cond'; cond: Cond; yes: Node; no: Node }
	| { t: 'K' } | { t: 'fail' } | { t: 'accept' } | { t: 'commit' } | { t: 'prune' } | { t: 'skip' }
	| { t: 'then'; alt: number }
	| { t: 'mark'; name: string } | { t: 'skipto'; name: string }
	| { t: 'R' } | { t: 'X' };

export interface RegexMatch {
	// Code point offsets, as g_match_info_fetch_pos reports them in characters.
	groups: ([number, number] | null)[];
	strings: (string | undefined)[] & { groups?: Record<string, string | undefined> };
}

const newlineChars = new Set([0x0a, 0x0b, 0x0c, 0x0d, 0x85, 0x2028, 0x2029]);
const hspace = new Set([0x09, 0x20, 0xa0, 0x1680, 0x180e, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005,
	0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x202f, 0x205f, 0x3000]);
const patternSpace = new Set([0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0x200e, 0x200f, 0x2028, 0x2029]);

const propertyCache = new Map<string, RegExp>();
function jsProperty(source: string): Pred {
	let re = propertyCache.get(source);
	if (!re) {
		re = new RegExp('^' + source + '$', 'u');
		propertyCache.set(source, re);
	}
	const compiled = re;
	return cp => compiled.test(String.fromCodePoint(cp));
}
// PCRE2 10.43 and later add Mn and Pc to \w in UCP mode.
const isWord = jsProperty('[\\p{L}\\p{N}\\p{Mn}\\p{Pc}]');
const isDigit = jsProperty('\\p{Nd}');
const isSpace = jsProperty('[\\p{Z}\\t\\n\\v\\f\\r]');
const graphBase = jsProperty('[\\p{L}\\p{M}\\p{N}\\p{P}\\p{S}\\p{Cf}]');
const isGraph: Pred = cp => graphBase(cp) && cp !== 0x061c && cp !== 0x180e && !(cp >= 0x2066 && cp <= 0x2069);
const isZs = jsProperty('\\p{Zs}');
const isPunctuation = jsProperty('\\p{P}');
const isSymbol = jsProperty('\\p{S}');
const isMark = jsProperty('\\p{M}');
// Unicode 15.1 Indic_Conjunct_Break=Linker.
const indicLinkers = new Set([0x094d, 0x09cd, 0x0acd, 0x0b4d, 0x0c4d, 0x0d4d]);

// PCRE2 10.44 with UCP maps these POSIX classes to Unicode properties
// (pcre2pattern, "POSIX character classes"); xdigit stays ASCII.
const posixClasses: Record<string, Pred> = {
	alnum: jsProperty('[\\p{L}\\p{N}]'),
	alpha: jsProperty('\\p{L}'),
	ascii: cp => cp < 0x80,
	blank: cp => hspace.has(cp),
	cntrl: jsProperty('\\p{Cc}'),
	digit: isDigit,
	graph: isGraph,
	lower: jsProperty('\\p{Ll}'),
	print: cp => isGraph(cp) || (isZs(cp) && cp !== 0x061c && cp !== 0x180e),
	punct: cp => isPunctuation(cp) || (cp < 0x100 && isSymbol(cp)),
	space: isSpace,
	upper: jsProperty('\\p{Lu}'),
	word: isWord,
	xdigit: cp => (cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x46) || (cp >= 0x61 && cp <= 0x66),
};

const caselessCache = new Map<number, RegExp>();
function caseEq(a: number, b: number): boolean {
	if (a === b) return true;
	let re = caselessCache.get(a);
	if (!re) {
		re = new RegExp('^[\\u{' + a.toString(16) + '}]$', 'iu');
		caselessCache.set(a, re);
	}
	return re.test(String.fromCodePoint(b));
}

const generalCategories = ['C', 'Cc', 'Cf', 'Cn', 'Co', 'Cs', 'L', 'Ll', 'Lm', 'Lo', 'Lt', 'Lu', 'M', 'Mc',
	'Me', 'Mn', 'N', 'Nd', 'Nl', 'No', 'P', 'Pc', 'Pd', 'Pe', 'Pf', 'Pi', 'Po', 'Ps', 'S', 'Sc', 'Sk', 'Sm', 'So',
	'Z', 'Zl', 'Zp', 'Zs'];

function unicodeProperty(raw: string): Pred {
	// PCRE2 matches property names loosely: case, spaces, hyphens and
	// underscores are ignored.
	const loose = raw.replace(/[ _-]/g, '');
	const lower = loose.toLowerCase();
	const special: Record<string, Pred> = {
		any: () => true,
		'l&': jsProperty('\\p{LC}'), lc: jsProperty('\\p{LC}'),
		xan: jsProperty('[\\p{L}\\p{N}]'),
		xps: isSpace, xsp: isSpace,
		xwd: isWord,
		xuc: cp => cp === 0x24 || cp === 0x40 || cp === 0x60 || (cp >= 0xa0 && cp <= 0xd7ff) || cp >= 0xe000,
	};
	if (special[lower]) return special[lower];
	const category = generalCategories.find(name => name.toLowerCase() === lower);
	if (category) return jsProperty('\\p{' + category + '}');
	const colon = raw.indexOf(':');
	const equals = raw.indexOf('=');
	const split = colon >= 0 ? colon : equals;
	const candidates: string[] = [];
	const title = (value: string) => value.split(/[ _-]+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1).toLowerCase()).join('_');
	if (split >= 0) {
		const key = raw.slice(0, split).replace(/[ _-]/g, '').toLowerCase();
		const value = raw.slice(split + 1);
		// ECMAScript has no Bidi_Class property, so bidi forms are not offered.
		const name = key === 'sc' || key === 'script' ? 'Script' : key === 'scx' || key === 'scriptextensions' ? 'Script_Extensions' : undefined;
		if (!name) throw new RegexError('unknown property name after \\P or \\p');
		candidates.push(name + '=' + value, name + '=' + title(value));
	} else {
		// PCRE2 10.40 and later: a bare script name matches Script_Extensions.
		candidates.push('Script_Extensions=' + loose, 'Script_Extensions=' + title(raw), loose, title(raw));
	}
	for (const candidate of candidates) {
		try {
			return jsProperty('\\p{' + candidate + '}');
		} catch {
			// try the next spelling
		}
	}
	throw new RegexError('unknown property name after \\P or \\p');
}

export interface Program {
	root: Node;
	capCount: number;
	names: Map<string, number[]>;
	capNodes: Map<number, Node>;
	newline: Newline;
	bsrAnycrlf: boolean;
	notEmpty: boolean;
	notEmptyAtStart: boolean;
	hasCrOrLf: boolean;
	first: Pred | undefined;
}

const isDecimal = (cp: number | undefined) => cp !== undefined && cp >= 0x30 && cp <= 0x39;

class Parser {
	p = 0;
	capCount = 0;
	totalCaps = 0;
	names = new Map<string, number[]>();
	capNodes = new Map<number, Node>();
	altIds = 0;
	thenTargets: number[] = [];
	newline: Newline = 'any';
	bsrAnycrlf = false;
	notEmpty = false;
	notEmptyAtStart = false;
	pendingRefs: { index?: number; name?: string }[] = [];
	lookaroundDepth = 0;
	hasCrOrLf = false;
	noStartOpt = false;

	constructor(readonly s: number[]) {}

	literal(cp: number, flags: Flags): Node {
		if (cp === 0x0a || cp === 0x0d) this.hasCrOrLf = true;
		return { t: 'char', cp, i: flags.i };
	}

	error(message: string): never {
		throw new RegexError(message + ' at char ' + this.p);
	}

	peek(offset = 0): number | undefined { return this.s[this.p + offset]; }
	is(ch: string, offset = 0): boolean { return this.s[this.p + offset] === ch.codePointAt(0); }
	eat(ch: string): boolean {
		if (!this.is(ch)) return false;
		this.p++;
		return true;
	}
	lookingAt(text: string): boolean {
		const cps = [...text].map(c => c.codePointAt(0)!);
		return cps.every((cp, i) => this.s[this.p + i] === cp);
	}
	readUntil(ch: string): string | undefined {
		const start = this.p;
		while (this.p < this.s.length && !this.is(ch)) this.p++;
		if (this.p >= this.s.length) {
			this.p = start;
			return undefined;
		}
		const text = String.fromCodePoint(...this.s.slice(start, this.p));
		this.p++;
		return text;
	}
	digits(): string {
		const begin = this.p;
		while (isDecimal(this.peek())) this.p++;
		return String.fromCodePoint(...this.s.slice(begin, this.p));
	}

	parse(): Program {
		this.prescan();
		this.startOptions();
		const flags: Flags = { i: false, m: false, s: false, x: false, xx: false, n: false, U: false, J: false };
		const root = this.alternation(flags, false);
		if (this.p < this.s.length) this.error('unmatched closing parenthesis');
		for (const ref of this.pendingRefs) {
			if (ref.name !== undefined && !this.names.has(ref.name)) this.error('reference to non-existent subpattern');
			if (ref.index !== undefined && ref.index > this.capCount) this.error('reference to non-existent subpattern');
		}
		return { root, capCount: this.capCount, names: this.names, capNodes: this.capNodes, newline: this.newline,
			bsrAnycrlf: this.bsrAnycrlf, notEmpty: this.notEmpty, notEmptyAtStart: this.notEmptyAtStart, hasCrOrLf: this.hasCrOrLf,
			first: !this.noStartOpt && hasVerb(root) ? firstPred(root) : undefined };
	}

	// A decimal escape is a back reference or an octal escape depending on
	// the number of capture groups in the whole pattern.
	prescan(): void {
		let inClass = false;
		for (let i = 0; i < this.s.length; i++) {
			const c = this.s[i];
			if (c === 0x5c) {
				if (this.s[i + 1] === 0x51) {
					const end = this.s.findIndex((v, j) => j > i + 1 && v === 0x5c && this.s[j + 1] === 0x45);
					i = end < 0 ? this.s.length : end + 1;
				} else i++;
				continue;
			}
			if (inClass) {
				if (c === 0x5d) inClass = false;
				continue;
			}
			if (c === 0x5b) {
				inClass = true;
				if (this.s[i + 1] === 0x5e) i++;
				if (this.s[i + 1] === 0x5d) i++;
				continue;
			}
			if (c !== 0x28) continue;
			if (this.s[i + 1] !== 0x3f && this.s[i + 1] !== 0x2a) this.totalCaps++;
			else if (this.s[i + 1] === 0x3f) {
				const next = this.s[i + 2];
				if (next === 0x27 || (next === 0x3c && this.s[i + 3] !== 0x3d && this.s[i + 3] !== 0x21 && this.s[i + 3] !== 0x2a)) this.totalCaps++;
				if (next === 0x50 && this.s[i + 3] === 0x3c) this.totalCaps++;
			}
		}
	}

	startOptions(): void {
		const newlines: Record<string, Newline> = { CR: 'cr', LF: 'lf', CRLF: 'crlf', ANYCRLF: 'anycrlf', ANY: 'any', NUL: 'nul' };
		for (;;) {
			if (!this.lookingAt('(*')) return;
			const start = this.p;
			this.p += 2;
			const name = this.readUntil(')');
			if (name === undefined || !/^[A-Z_]+(=\d+)?$/.test(name)) {
				this.p = start;
				return;
			}
			if (newlines[name]) this.newline = newlines[name];
			else if (name === 'BSR_ANYCRLF') this.bsrAnycrlf = true;
			else if (name === 'BSR_UNICODE') this.bsrAnycrlf = false;
			else if (name === 'NOTEMPTY') this.notEmpty = true;
			else if (name === 'NOTEMPTY_ATSTART') this.notEmptyAtStart = true;
			else if (name === 'NO_START_OPT') this.noStartOpt = true;
			else if (['UTF', 'UCP', 'NO_AUTO_POSSESS', 'NO_DOTSTAR_ANCHOR', 'NO_JIT', 'NO_START_OPT'].includes(name) ||
				/^LIMIT_(MATCH|DEPTH|HEAP|RECURSION)=\d+$/.test(name)) {
				// optimizations and limits that do not change these results
			} else {
				this.p = start;
				return;
			}
		}
	}

	skipExtended(flags: Flags): void {
		if (!flags.x) return;
		for (;;) {
			const c = this.peek();
			if (c !== undefined && patternSpace.has(c)) this.p++;
			else if (c === 0x23) {
				while (this.p < this.s.length && !newlineChars.has(this.s[this.p])) this.p++;
			} else return;
		}
	}

	alternation(flags: Flags, inGroup: boolean, branchReset = false): Node {
		const id = ++this.altIds;
		this.thenTargets.push(id);
		const alts: Node[] = [];
		let items: Node[] = [];
		const base = this.capCount;
		let maxCaps = base;
		for (;;) {
			this.skipExtended(flags);
			const c = this.peek();
			if (c === undefined) {
				if (inGroup) this.error('missing closing parenthesis');
				break;
			}
			if (c === 0x29) {
				if (!inGroup) this.error('unmatched closing parenthesis');
				break;
			}
			if (c === 0x7c) {
				this.p++;
				alts.push(seq(items));
				items = [];
				if (branchReset) {
					maxCaps = Math.max(maxCaps, this.capCount);
					this.capCount = base;
				}
				continue;
			}
			const atom = this.atom(flags);
			if (atom === null || atom === 'comment') continue;
			this.skipExtended(flags);
			items.push(this.quantifier(atom, flags));
		}
		alts.push(seq(items));
		if (branchReset) this.capCount = Math.max(maxCaps, this.capCount);
		this.thenTargets.pop();
		if (alts.length === 1) return alts[0];
		return { t: 'alt', alts, id };
	}

	quantifier(atom: Node, flags: Flags): Node {
		const c = this.peek();
		let min: number, max: number;
		if (c === 0x2a) { min = 0; max = Infinity; this.p++; }
		else if (c === 0x2b) { min = 1; max = Infinity; this.p++; }
		else if (c === 0x3f) { min = 0; max = 1; this.p++; }
		else if (c === 0x7b) {
			const q = this.braces();
			if (!q) return atom;
			[min, max] = q;
		} else return atom;
		if (!repeatable(atom)) this.error('quantifier does not follow a repeatable item');
		let mode: 'greedy' | 'lazy' | 'possessive' = flags.U ? 'lazy' : 'greedy';
		if (this.eat('+')) mode = 'possessive';
		else if (this.eat('?')) mode = flags.U ? 'greedy' : 'lazy';
		// PCRE2 treats a repeated assertion as at most one iteration.
		if (atom.t === 'look') return min === 0 ? { t: 'empty' } : atom;
		return { t: 'rep', body: atom, min, max, mode };
	}

	// {n}, {n,}, {n,m} and, from PCRE2 10.43, {,m}, with optional spaces.
	braces(): [number, number] | undefined {
		const start = this.p;
		this.p++;
		const spaces = () => { while (this.is(' ') || this.is('\t')) this.p++; };
		const number = (): number | undefined => {
			const text = this.digits();
			if (!text) return undefined;
			const value = Number(text);
			if (value > 65535) this.error('number too big in {} quantifier');
			return value;
		};
		spaces();
		const min = number();
		spaces();
		let max: number | undefined = min;
		if (this.eat(',')) {
			spaces();
			max = number();
			spaces();
			if (max === undefined) {
				if (min === undefined) { this.p = start; return undefined; }
				max = Infinity;
			}
		} else if (min === undefined) { this.p = start; return undefined; }
		if (!this.eat('}')) { this.p = start; return undefined; }
		const low = min ?? 0;
		if (max! < low) this.error('numbers out of order in {} quantifier');
		return [low, max!];
	}

	atom(flags: Flags): Node | null | 'comment' {
		const c = this.peek()!;
		if (c === 0x28) return this.group(flags);
		if (c === 0x5b) return this.characterClass(flags);
		if (c === 0x7b) {
			if (this.braces()) this.error('quantifier does not follow a repeatable item');
			this.p++;
			return this.literal(c, flags);
		}
		this.p++;
		if (c === 0x2e) return { t: 'dot', all: flags.s };
		if (c === 0x5e) return { t: 'assert', kind: flags.m ? 'mbol' : 'bol' };
		if (c === 0x24) return { t: 'assert', kind: flags.m ? 'meol' : 'eol' };
		if (c === 0x2a || c === 0x2b || c === 0x3f) this.error('quantifier does not follow a repeatable item');
		if (c === 0x5c) return this.escape(flags);
		return this.literal(c, flags);
	}

	escape(flags: Flags): Node | null {
		const e = this.peek();
		if (e === undefined) this.error('\\ at end of pattern');
		const ch = String.fromCodePoint(e);
		this.p++;
		const char = (cp: number): Node => this.literal(cp, flags);
		switch (ch) {
			case 'd': return { t: 'set', pred: isDigit };
			case 'D': return { t: 'set', pred: cp => !isDigit(cp) };
			case 's': return { t: 'set', pred: isSpace };
			case 'S': return { t: 'set', pred: cp => !isSpace(cp) };
			case 'w': return { t: 'set', pred: isWord };
			case 'W': return { t: 'set', pred: cp => !isWord(cp) };
			case 'h': return { t: 'set', pred: cp => hspace.has(cp) };
			case 'H': return { t: 'set', pred: cp => !hspace.has(cp) };
			case 'v': return { t: 'set', pred: cp => newlineChars.has(cp) };
			case 'V': return { t: 'set', pred: cp => !newlineChars.has(cp) };
			case 'R': return { t: 'R' };
			case 'X': return { t: 'X' };
			case 'C': return { t: 'dot', all: true };
			case 'b': return { t: 'assert', kind: 'b' };
			case 'B': return { t: 'assert', kind: 'B' };
			case 'A': return { t: 'assert', kind: 'A' };
			case 'Z': return { t: 'assert', kind: 'Z' };
			case 'z': return { t: 'assert', kind: 'z' };
			case 'G': return { t: 'assert', kind: 'G' };
			case 'K':
				if (this.lookaroundDepth) this.error('\\K is not allowed in lookarounds');
				return { t: 'K' };
			case 'E': return null;
			case 'Q': {
				const items: Node[] = [];
				while (this.p < this.s.length && !this.lookingAt('\\E')) items.push(char(this.s[this.p++]));
				if (this.lookingAt('\\E')) this.p += 2;
				return items.length ? seq(items) : null;
			}
			case 'p': case 'P': return { t: 'set', pred: this.property(ch === 'P') };
			case 'N':
				if (this.eat('{')) {
					const text = this.readUntil('}');
					if (text === undefined || !/^U\+[0-9a-fA-F]+$/.test(text)) this.error('\\N{U+dddd} is supported only in Unicode (UTF) mode');
					return char(this.checkCodePoint(parseInt(text.slice(2), 16)));
				}
				return { t: 'dot', all: false };
			case 'g': return this.gReference(flags);
			case 'k': {
				const open = this.peek();
				const close = open === 0x3c ? '>' : open === 0x27 ? "'" : open === 0x7b ? '}' : undefined;
				if (!close) this.error('\\k is not followed by a braced, angle-bracketed, or quoted name');
				this.p++;
				const name = this.readUntil(close);
				if (!validName(name)) this.error('group name must start with a non-digit');
				this.pendingRefs.push({ name });
				return { t: 'ref', name, i: flags.i };
			}
		}
		if (e >= 0x31 && e <= 0x39) {
			const begin = this.p - 1;
			this.p = begin;
			const value = Number(this.digits());
			if (value < 10 || e === 0x38 || e === 0x39 || value <= this.totalCaps) {
				this.pendingRefs.push({ index: value });
				return { t: 'ref', index: value, i: flags.i };
			}
			this.p = begin;
			return char(this.octal(3));
		}
		const literal = this.characterEscape(ch, false);
		return char(literal ?? e);
	}

	property(negate: boolean): Pred {
		let name: string;
		if (this.eat('{')) {
			const text = this.readUntil('}');
			if (text === undefined) this.error('malformed \\P or \\p sequence');
			name = text;
		} else {
			const next = this.peek();
			if (next === undefined) this.error('malformed \\P or \\p sequence');
			name = String.fromCodePoint(next);
			this.p++;
		}
		let inverted = negate;
		if (name.startsWith('^')) { inverted = !inverted; name = name.slice(1); }
		const pred = unicodeProperty(name);
		return inverted ? cp => !pred(cp) : pred;
	}

	// Escapes that stand for one character both inside and outside a class.
	characterEscape(ch: string, inClass: boolean): number | undefined {
		switch (ch) {
			case 'a': return 0x07;
			case 'e': return 0x1b;
			case 'f': return 0x0c;
			case 'n': return 0x0a;
			case 'r': return 0x0d;
			case 't': return 0x09;
			case '0': this.p--; return this.octal(3);
			case 'o': {
				if (!this.eat('{')) this.error('missing opening brace after \\o');
				const text = this.readUntil('}');
				if (!text || !/^[0-7]+$/.test(text)) this.error('non-octal character in \\o{} (closing brace missing?)');
				return this.checkCodePoint(parseInt(text, 8));
			}
			case 'x': {
				if (this.eat('{')) {
					const text = this.readUntil('}');
					if (!text || !/^[0-9a-fA-F]+$/.test(text)) this.error('non-hex character in \\x{} (closing brace missing?)');
					return this.checkCodePoint(parseInt(text, 16));
				}
				let value = 0;
				for (let i = 0; i < 2 && this.peek() !== undefined && /[0-9a-fA-F]/.test(String.fromCodePoint(this.peek()!)); i++) {
					value = value * 16 + parseInt(String.fromCodePoint(this.s[this.p++]), 16);
				}
				return value;
			}
			case 'c': {
				const next = this.peek();
				if (next === undefined) this.error('\\c at end of pattern');
				if (next < 0x20 || next > 0x7e) this.error('\\c must be followed by a printable ASCII character');
				this.p++;
				const upper = next >= 0x61 && next <= 0x7a ? next - 0x20 : next;
				return upper ^ 0x40;
			}
		}
		if (inClass && ch === 'b') return 0x08;
		if (/^[A-Za-z0-9]$/.test(ch)) {
			if ('LlUu'.includes(ch)) this.error('PCRE2 does not support \\F, \\L, \\l, \\N{name}, \\U, or \\u');
			this.p--;
			this.error('unrecognized character follows \\');
		}
		return undefined;
	}

	octal(limit: number): number {
		let value = 0;
		for (let i = 0; i < limit && this.peek() !== undefined && this.peek()! >= 0x30 && this.peek()! <= 0x37; i++) {
			value = value * 8 + this.s[this.p++] - 0x30;
		}
		return value;
	}

	checkCodePoint(value: number): number {
		if (value > 0x10ffff) this.error('character code point value in \\x{} or \\o{} is too large');
		if (value >= 0xd800 && value <= 0xdfff) this.error('disallowed Unicode code point (>= 0xd800 && <= 0xdfff)');
		return value;
	}

	gReference(flags: Flags): Node {
		const open = this.peek();
		if (open === 0x3c || open === 0x27) {
			this.p++;
			const text = this.readUntil(open === 0x3c ? '>' : "'");
			if (!text) this.error('\\g is not followed by a braced, angle-bracketed, or quoted name/number or by a plain number');
			if (/^[+-]?\d+$/.test(text)) {
				const index = this.relative(text);
				this.pendingRefs.push({ index });
				return { t: 'call', index };
			}
			if (!validName(text)) this.error('group name must start with a non-digit');
			this.pendingRefs.push({ name: text });
			return { t: 'call', name: text };
		}
		let text: string | undefined;
		if (this.eat('{')) text = this.readUntil('}');
		else {
			const begin = this.p;
			if (this.is('-') || this.is('+')) this.p++;
			this.digits();
			text = String.fromCodePoint(...this.s.slice(begin, this.p));
		}
		if (!text) this.error('a numbered reference must not be zero');
		if (/^-?\d+$/.test(text)) {
			const index = this.relative(text);
			if (index === 0) this.error('a numbered reference must not be zero');
			this.pendingRefs.push({ index });
			return { t: 'ref', index, i: flags.i };
		}
		if (!validName(text)) this.error('group name must start with a non-digit');
		this.pendingRefs.push({ name: text });
		return { t: 'ref', name: text, i: flags.i };
	}

	relative(text: string): number {
		if (text.startsWith('-')) {
			const index = this.capCount - Number(text.slice(1)) + 1;
			if (index <= 0) this.error('reference to non-existent subpattern');
			return index;
		}
		if (text.startsWith('+')) return this.capCount + Number(text.slice(1));
		return Number(text);
	}

	characterClass(flags: Flags): Node {
		this.p++;
		const negate = this.eat('^');
		const ranges: [number, number][] = [];
		const preds: Pred[] = [];
		let first = true;
		const item = (): [number, number] | Pred | 'skip' => {
			if (this.lookingAt('[:') || this.lookingAt('[.') || this.lookingAt('[=')) {
				const kind = this.s[this.p + 1];
				const close = this.s.slice(this.p + 2).findIndex((v, i, all) => v === kind && all[i + 1] === 0x5d);
				if (close >= 0) {
					if (kind !== 0x3a) this.error('POSIX collating elements are not supported');
					let name = String.fromCodePoint(...this.s.slice(this.p + 2, this.p + 2 + close));
					this.p += close + 4;
					let invert = false;
					if (name.startsWith('^')) { invert = true; name = name.slice(1); }
					const pred = posixClasses[name];
					if (!pred) this.error('unknown POSIX class name');
					return invert ? cp => !pred(cp) : pred;
				}
			}
			const c = this.s[this.p++];
			if (c !== 0x5c) return [c, c];
			const e = this.peek();
			if (e === undefined) this.error('\\ at end of pattern');
			const ch = String.fromCodePoint(e);
			this.p++;
			switch (ch) {
				case 'd': return isDigit;
				case 'D': return cp => !isDigit(cp);
				case 's': return isSpace;
				case 'S': return cp => !isSpace(cp);
				case 'w': return isWord;
				case 'W': return cp => !isWord(cp);
				case 'h': return cp => hspace.has(cp);
				case 'H': return cp => !hspace.has(cp);
				case 'v': return cp => newlineChars.has(cp);
				case 'V': return cp => !newlineChars.has(cp);
				case 'p': case 'P': return this.property(ch === 'P');
				case 'E': return 'skip';
				case 'Q': {
					while (this.p < this.s.length && !this.lookingAt('\\E')) {
						const cp = this.s[this.p++];
						ranges.push([cp, cp]);
					}
					if (this.lookingAt('\\E')) this.p += 2;
					return 'skip';
				}
				case 'N': case 'R': case 'X': case 'B':
					this.error('escape sequence is invalid in character class');
			}
			if (e >= 0x31 && e <= 0x39) {
				if (e >= 0x38) this.error('escape sequence is invalid in character class');
				this.p--;
				const value = this.octal(3);
				return [value, value];
			}
			const literal = this.characterEscape(ch, true);
			const cp = literal ?? e;
			return [cp, cp];
		};
		for (;;) {
			if (this.p >= this.s.length) this.error('missing terminating ] for character class');
			if (this.is(']') && !first) { this.p++; break; }
			if (flags.xx && (this.is(' ') || this.is('\t'))) { this.p++; first = false; continue; }
			const before = ranges.length + preds.length;
			const start = item();
			// An empty \E or \Q\E leaves a following ] literal, as at the start.
			if (start === 'skip') {
				if (ranges.length + preds.length > before) first = false;
				continue;
			}
			first = false;
			if (typeof start !== 'function' && this.is('-') && !this.is(']', 1) && this.p + 1 < this.s.length) {
				const save = this.p;
				this.p++;
				const end = item();
				if (end === 'skip') { this.p = save; ranges.push(start); continue; }
				if (typeof end === 'function') this.error('invalid range in character class');
				if (end[0] < start[0]) this.error('range out of order in character class');
				ranges.push([start[0], end[0]]);
				continue;
			}
			// A class escape or POSIX class cannot start a range.
			if (typeof start === 'function' && this.is('-') && !this.is(']', 1) && this.p + 1 < this.s.length) this.error('invalid range in character class');
			if (typeof start === 'function') preds.push(start);
			else ranges.push(start);
		}
		if (ranges.some(([lo, hi]) => (lo <= 0x0a && hi >= 0x0a) || (lo <= 0x0d && hi >= 0x0d))) this.hasCrOrLf = true;
		// Caseless matching applies to characters and ranges, not to \p, \d,
		// POSIX classes or other types.
		let caselessRe: RegExp | undefined;
		if (flags.i && ranges.length) {
			caselessRe = new RegExp('^[' + ranges.map(([lo, hi]) => '\\u{' + lo.toString(16) + '}-\\u{' + hi.toString(16) + '}').join('') + ']$', 'iu');
		}
		const member: Pred = cp => {
			for (const [lo, hi] of ranges) if (cp >= lo && cp <= hi) return true;
			if (caselessRe && caselessRe.test(String.fromCodePoint(cp))) return true;
			for (const pred of preds) if (pred(cp)) return true;
			return false;
		};
		return { t: 'set', pred: negate ? cp => !member(cp) : member };
	}

	groupName(close: string): string {
		const name = this.readUntil(close);
		if (name === undefined) this.error('syntax error in subpattern name (missing terminator?)');
		if (!validName(name)) this.error(/^\d/.test(name) ? 'subpattern name must not begin with a digit' : 'subpattern name expected');
		if (name.length > 128) this.error('subpattern name is too long (maximum 128 code units)');
		return name;
	}

	capture(index: number, name: string | undefined, flags: Flags): Node {
		if (name !== undefined) {
			const existing = this.names.get(name);
			if (existing && !flags.J && !existing.includes(index)) this.error('two named subpatterns have the same name (PCRE2_DUPNAMES not set)');
			this.names.set(name, [...(existing ?? []), index]);
		}
		const node: Node = { t: 'cap', index, body: { t: 'empty' } };
		if (!this.capNodes.has(index)) this.capNodes.set(index, node);
		node.body = this.groupBody(flags);
		return node;
	}

	groupBody(flags: Flags, branchReset = false): Node {
		const body = this.alternation({ ...flags }, true, branchReset);
		if (!this.eat(')')) this.error('missing closing parenthesis');
		return body;
	}

	look(ahead: boolean, neg: boolean, atomic: boolean, flags: Flags): Look {
		this.lookaroundDepth++;
		const body = this.groupBody(flags);
		this.lookaroundDepth--;
		if (!ahead) {
			for (const alt of body.t === 'alt' ? body.alts : [body]) {
				const [, max] = lengthRange(alt);
				if (max === Infinity) this.error('length of lookbehind assertion is not limited');
				if (max > 255) this.error('lookbehind is too complicated');
			}
		}
		return { t: 'look', ahead, neg, atomic, body };
	}

	group(flags: Flags): Node | null | 'comment' {
		this.p++;
		if (this.eat('*')) return this.verb(flags);
		if (!this.eat('?')) {
			if (flags.n) return { t: 'group', body: this.groupBody(flags) };
			return this.capture(++this.capCount, undefined, flags);
		}
		const c = this.peek();
		if (c === undefined) this.error('unrecognized character after (? or (?-');
		const ch = String.fromCodePoint(c);
		if (ch === '#') {
			if (this.readUntil(')') === undefined) this.error('missing ) after (?# comment');
			return 'comment';
		}
		this.p++;
		switch (ch) {
			case ':': return { t: 'group', body: this.groupBody(flags) };
			case '|': return { t: 'group', body: this.groupBody(flags, true) };
			case '>': return { t: 'atomic', body: this.groupBody(flags) };
			case '=': return this.look(true, false, true, flags);
			case '!': return this.look(true, true, true, flags);
			case '*': return this.look(true, false, false, flags);
			case '<':
				if (this.eat('=')) return this.look(false, false, true, flags);
				if (this.eat('!')) return this.look(false, true, true, flags);
				if (this.eat('*')) return this.look(false, false, false, flags);
				return this.capture(++this.capCount, this.groupName('>'), flags);
			case "'": return this.capture(++this.capCount, this.groupName("'"), flags);
			case 'P':
				if (this.eat('<')) return this.capture(++this.capCount, this.groupName('>'), flags);
				if (this.eat('=')) {
					const name = this.groupName(')');
					this.pendingRefs.push({ name });
					return { t: 'ref', name, i: flags.i };
				}
				if (this.eat('>')) {
					const name = this.groupName(')');
					this.pendingRefs.push({ name });
					return { t: 'call', name };
				}
				this.error('unrecognized character after (?P');
				break;
			case '&': {
				const name = this.groupName(')');
				this.pendingRefs.push({ name });
				return { t: 'call', name };
			}
			case 'R':
				if (!this.eat(')')) this.error('(?R (recursive pattern call) must be followed by )');
				return { t: 'call', index: 0 };
			case '(': return this.conditional(flags);
			case 'C': {
				// GLib sets no callout function, so callouts never fail.
				const delimiters = '"\'`^%#${';
				const next = this.peek();
				if (next !== undefined && delimiters.includes(String.fromCodePoint(next))) {
					const open = String.fromCodePoint(this.s[this.p++]);
					if (this.readUntil(open === '{' ? '}' : open) === undefined) this.error('missing terminating delimiter for callout with string argument');
				} else this.digits();
				if (!this.eat(')')) this.error('closing parenthesis for (?C expected');
				return { t: 'empty' };
			}
		}
		if (isDecimal(c) || ((ch === '+' || ch === '-') && isDecimal(this.peek()))) {
			this.p--;
			const begin = this.p;
			if (this.is('+') || this.is('-')) this.p++;
			this.digits();
			const text = String.fromCodePoint(...this.s.slice(begin, this.p));
			if (!this.eat(')')) this.error('digit expected after (?+ or (?-');
			const index = this.relative(text);
			this.pendingRefs.push({ index });
			return { t: 'call', index };
		}
		this.p--;
		return this.options(flags);
	}

	options(flags: Flags): Node | null {
		const next = { ...flags };
		let on = true;
		if (this.eat('^')) next.i = next.m = next.n = next.s = next.x = next.xx = false;
		for (;;) {
			const c = this.peek();
			if (c === undefined) this.error('missing closing parenthesis');
			const ch = String.fromCodePoint(c);
			this.p++;
			if (ch === ')') {
				// An option change carries on into later branches of the same group.
				Object.assign(flags, next);
				return null;
			}
			if (ch === ':') return { t: 'group', body: this.groupBody(next) };
			if (ch === '-') {
				if (!on) this.error('unrecognized character after (? or (?-');
				on = false;
				continue;
			}
			switch (ch) {
				case 'i': next.i = on; break;
				case 'm': next.m = on; break;
				case 's': next.s = on; break;
				case 'n': next.n = on; break;
				case 'x':
					if (on && this.is('x')) { this.p++; next.xx = true; } else if (!on) next.xx = false;
					next.x = on;
					break;
				case 'J': next.J = on; break;
				case 'U': next.U = on; break;
				default: this.p--; this.error('unrecognized character after (? or (?-');
			}
		}
	}

	conditional(flags: Flags): Node {
		let cond: Cond;
		if (this.lookingAt('?=') || this.lookingAt('?!') || this.lookingAt('?<=') || this.lookingAt('?<!')) {
			this.p++;
			const ahead = !this.eat('<');
			const neg = this.is('!');
			this.p++;
			cond = { kind: 'assert', node: this.look(ahead, neg, true, flags) };
		} else {
			const text = this.readUntil(')');
			if (text === undefined) this.error('malformed number or name after (?(');
			if (/^[+-]?\d+$/.test(text)) {
				const index = this.relative(text);
				this.pendingRefs.push({ index });
				cond = { kind: 'group', index };
			} else if (/^<[^>]+>$/.test(text) || /^'[^']+'$/.test(text)) {
				const name = text.slice(1, -1);
				this.pendingRefs.push({ name });
				cond = { kind: 'group', name };
			} else if (text === 'R') cond = { kind: 'recursion' };
			else if (/^R\d+$/.test(text)) {
				cond = { kind: 'recursion', index: Number(text.slice(1)) };
				this.pendingRefs.push({ index: cond.index });
			} else if (/^R&\w+$/.test(text)) {
				cond = { kind: 'recursion', name: text.slice(2) };
				this.pendingRefs.push({ name: cond.name });
			}
			else if (text === 'DEFINE') cond = { kind: 'define' };
			else if (/^VERSION>?=\d+(\.\d+)?$/.test(text)) {
				const [major, minor = '0'] = text.replace(/^VERSION>?=/, '').split('.');
				const want = Number(major) * 100 + Number(minor);
				cond = { kind: 'const', value: text.includes('>') ? 1044 >= want : want === 1044 };
			} else if (validName(text)) {
				this.pendingRefs.push({ name: text });
				cond = { kind: 'group', name: text };
			} else this.error('malformed number or name after (?(');
		}
		const body = this.groupBody(flags);
		const alts = body.t === 'alt' ? body.alts : [body];
		if (alts.length > 2) this.error('conditional subpattern contains more than two branches');
		if (cond.kind === 'define' && alts.length > 1) this.error('DEFINE subpattern contains more than one branch');
		return { t: 'cond', cond, yes: alts[0], no: alts[1] ?? { t: 'empty' } };
	}

	verb(flags: Flags): Node {
		const start = this.p;
		const text = this.readUntil(')');
		if (text === undefined) this.error('(*VERB) not recognized or malformed');
		const colon = text.indexOf(':');
		const name = colon < 0 ? text : text.slice(0, colon);
		const groups: Record<string, [boolean, boolean, boolean]> = {
			pla: [true, false, true], positive_lookahead: [true, false, true],
			nla: [true, true, true], negative_lookahead: [true, true, true],
			plb: [false, false, true], positive_lookbehind: [false, false, true],
			nlb: [false, true, true], negative_lookbehind: [false, true, true],
			napla: [true, false, false], non_atomic_positive_lookahead: [true, false, false],
			naplb: [false, false, false], non_atomic_positive_lookbehind: [false, false, false],
		};
		if (colon >= 0 && (groups[name] || name === 'atomic')) {
			// (*alpha:...) groups: reparse from after the colon as a group body.
			this.p = start + [...name].length + 1;
			if (name === 'atomic') return { t: 'atomic', body: this.groupBody(flags) };
			const [ahead, neg, atomic] = groups[name];
			return this.look(ahead, neg, atomic, flags);
		}
		switch (name) {
			case 'ACCEPT': return { t: 'accept' };
			case 'FAIL': case 'F': return { t: 'fail' };
			case 'COMMIT': return { t: 'commit' };
			case 'PRUNE': return colon < 0 ? { t: 'prune' } : seq([{ t: 'mark', name: text.slice(colon + 1) }, { t: 'prune' }]);
			// (*SKIP:NAME) moves to the latest (*MARK:NAME); with none it is ignored.
			case 'SKIP': return colon < 0 ? { t: 'skip' } : { t: 'skipto', name: text.slice(colon + 1) };
			case 'THEN': {
				const then: Node = { t: 'then', alt: this.thenTargets[this.thenTargets.length - 1] };
				return colon < 0 ? then : seq([{ t: 'mark', name: text.slice(colon + 1) }, then]);
			}
			case 'MARK': case '':
				if (colon < 0) break;
				return { t: 'mark', name: text.slice(colon + 1) };
		}
		this.error('(*VERB) not recognized or malformed');
	}
}

function validName(name: string | undefined): name is string {
	return !!name && /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name);
}

function seq(items: Node[]): Node {
	if (items.length === 0) return { t: 'empty' };
	if (items.length === 1) return items[0];
	return { t: 'seq', items };
}

function repeatable(node: Node): boolean {
	// (*ACCEPT) is the one verb PCRE2 lets a quantifier follow.
	return !['assert', 'K', 'fail', 'commit', 'prune', 'skip', 'then', 'mark', 'skipto'].includes(node.t);
}

// The literal first code unit of every match (pcre2_compile's firstcu), if
// there is one. Leading verbs and marks match nothing, so they are passed
// over; the start bitmap of pcre2_study gives up on verbs, so classes count
// as unknown.
function firstPred(node: Node): Pred | undefined {
	const literal = (n: Extract<Node, { t: 'char' }>): Pred => n.i ? cp => caseEq(n.cp, cp) : cp => cp === n.cp;
	const one = (n: Node): Extract<Node, { t: 'char' }> | undefined | 'empty' => {
		switch (n.t) {
			case 'char': return n;
			case 'seq': {
				for (const item of n.items) {
					const r = one(item);
					if (r !== 'empty') return r;
				}
				return 'empty';
			}
			case 'cap': case 'group': case 'atomic': return one(n.body);
			case 'alt': {
				let first: Extract<Node, { t: 'char' }> | undefined;
				for (const alt of n.alts) {
					const r = one(alt);
					if (r === undefined || r === 'empty') return undefined;
					if (first && (first.cp !== r.cp || first.i !== r.i)) return undefined;
					first = r;
				}
				return first;
			}
			case 'rep': return n.min > 0 ? one(n.body) : undefined;
			case 'commit': case 'prune': case 'skip': case 'then': case 'mark': case 'skipto': return 'empty';
			default: return undefined;
		}
	};
	const r = one(node);
	return r === 'empty' || r === undefined ? undefined : literal(r);
}

function hasVerb(node: Node): boolean {
	switch (node.t) {
		case 'commit': case 'prune': case 'skip': case 'then': case 'skipto': return true;
		case 'seq': return node.items.some(hasVerb);
		case 'alt': return node.alts.some(hasVerb);
		case 'cap': case 'group': case 'atomic': case 'look': case 'rep': return hasVerb(node.body);
		case 'cond': return hasVerb(node.yes) || hasVerb(node.no);
		default: return false;
	}
}

// Lookbehind branches need a bounded length (PCRE2 10.43 variable lookbehind).
function lengthRange(node: Node, depth = 0): [number, number] {
	if (depth > 50) return [0, Infinity];
	switch (node.t) {
		case 'char': case 'set': case 'dot': return [1, 1];
		case 'X': return [1, Infinity];
		case 'R': return [1, 2];
		case 'seq': return node.items.reduce<[number, number]>((acc, item) => {
			const [a, b] = lengthRange(item, depth + 1);
			return [acc[0] + a, acc[1] + b];
		}, [0, 0]);
		case 'alt': return node.alts.reduce<[number, number]>((acc, alt) => {
			const [a, b] = lengthRange(alt, depth + 1);
			return [Math.min(acc[0], a), Math.max(acc[1], b)];
		}, [Infinity, 0]);
		case 'cap': case 'group': case 'atomic': return lengthRange(node.body, depth + 1);
		case 'rep': {
			const [a, b] = lengthRange(node.body, depth + 1);
			return [a * node.min, node.max === Infinity ? (b === 0 ? 0 : Infinity) : b * node.max];
		}
		case 'cond': {
			const [a, b] = lengthRange(node.yes, depth + 1);
			const [c, d] = lengthRange(node.no, depth + 1);
			return [Math.min(a, c), Math.max(b, d)];
		}
		case 'ref': case 'call': return [0, Infinity];
		default: return [0, 0];
	}
}

const compileCache = new Map<string, Program>();

export function compileRegex(pattern: string): Program {
	let program = compileCache.get(pattern);
	if (!program) {
		program = new Parser(Array.from(pattern, c => c.codePointAt(0)!)).parse();
		compileCache.set(pattern, program);
	}
	return program;
}

interface Frame { k: (pos: number) => boolean; openBase: number }

// PCRE2's default match limit; GRegex reports no match when it is reached.
const matchLimit = 10000000;

export function execRegex(program: Program, text: string): RegexMatch | null {
	const s = Array.from(text, c => c.codePointAt(0)!);
	const n = s.length;
	const caps: number[] = new Array((program.capCount + 1) * 2).fill(-1);
	const open: { index: number; start: number }[] = [];
	let frames: Frame[] = [];
	const recursion: { index: number; pos: number }[] = [];
	let steps = 0;
	let matchStart = 0;
	let graphemes: Intl.Segmenter | undefined;
	const marks = new Map<string, number>();
	const { newline } = program;
	const restore = (saved: number[]) => { for (let i = 0; i < saved.length; i++) caps[i] = saved[i]; };

	const nlAt = (pos: number): number => {
		const c = s[pos];
		if (c === undefined) return 0;
		switch (newline) {
			case 'any': return c === 0x0d ? (s[pos + 1] === 0x0a ? 2 : 1) : newlineChars.has(c) ? 1 : 0;
			case 'anycrlf': return c === 0x0d ? (s[pos + 1] === 0x0a ? 2 : 1) : c === 0x0a ? 1 : 0;
			case 'lf': return c === 0x0a ? 1 : 0;
			case 'cr': return c === 0x0d ? 1 : 0;
			case 'crlf': return c === 0x0d && s[pos + 1] === 0x0a ? 2 : 0;
			case 'nul': return c === 0 ? 1 : 0;
		}
	};
	const wasNl = (pos: number): boolean => {
		if (pos <= 0) return false;
		const c = s[pos - 1];
		switch (newline) {
			case 'any': return newlineChars.has(c);
			case 'anycrlf': return c === 0x0a || c === 0x0d;
			case 'lf': return c === 0x0a;
			case 'cr': return c === 0x0d;
			case 'crlf': return c === 0x0a && s[pos - 2] === 0x0d;
			case 'nul': return c === 0;
		}
	};
	const wordAt = (pos: number) => pos >= 0 && pos < n && isWord(s[pos]);
	const single = (node: Node, pos: number): boolean => {
		if (pos >= n) return false;
		if (node.t === 'char') return s[pos] === node.cp || (node.i && caseEq(node.cp, s[pos]));
		if (node.t === 'set') return node.pred(s[pos]);
		if (node.t === 'dot') return node.all || nlAt(pos) === 0;
		return false;
	};
	const groupSet = (index: number) => caps[index * 2] !== -1;
	const resolve = (index: number | undefined, name: string | undefined): number | undefined => {
		if (name === undefined) return index;
		const indices = program.names.get(name) ?? [];
		return indices.find(groupSet) ?? indices[0];
	};

	function m(node: Node, pos: number, k: (pos: number) => boolean): boolean {
		if (++steps > matchLimit) throw new LimitError();
		switch (node.t) {
			case 'empty': return k(pos);
			case 'char': case 'set': case 'dot': return single(node, pos) && k(pos + 1);
			case 'seq': {
				const items = node.items;
				const step = (i: number, p: number): boolean => i === items.length ? k(p) : m(items[i], p, q => step(i + 1, q));
				return step(0, pos);
			}
			case 'alt': {
				for (const alt of node.alts) {
					const openLength = open.length;
					const saved = caps.slice();
					try {
						if (m(alt, pos, k)) return true;
					} catch (signal) {
						if (!(signal instanceof ThenSignal) || signal.alt !== node.id) throw signal;
						open.length = openLength;
						restore(saved);
					}
				}
				return false;
			}
			case 'cap': {
				const i = node.index;
				const entry = { index: i, start: pos };
				open.push(entry);
				const r = m(node.body, pos, p => {
					open.pop();
					const oldStart = caps[i * 2], oldEnd = caps[i * 2 + 1];
					caps[i * 2] = pos;
					caps[i * 2 + 1] = p;
					if (k(p)) return true;
					caps[i * 2] = oldStart;
					caps[i * 2 + 1] = oldEnd;
					open.push(entry);
					return false;
				});
				if (!r) open.pop();
				return r;
			}
			case 'group': return m(node.body, pos, k);
			case 'atomic': {
				const saved = caps.slice();
				let end = -1;
				if (!m(node.body, pos, p => { end = p; return true; })) return false;
				if (k(end)) return true;
				restore(saved);
				return false;
			}
			case 'look': return look(node, pos, k);
			case 'rep': return repeat(node, pos, k);
			case 'assert': {
				let ok: boolean;
				switch (node.kind) {
					case 'bol': ok = pos === 0; break;
					case 'mbol': ok = pos === 0 || (pos < n && wasNl(pos)); break;
					case 'eol': case 'Z': {
						const length = nlAt(pos);
						ok = pos === n || (length > 0 && pos + length === n);
						break;
					}
					case 'meol': ok = pos === n || nlAt(pos) > 0; break;
					case 'A': case 'G': ok = pos === 0; break;
					case 'z': ok = pos === n; break;
					case 'b': ok = wordAt(pos - 1) !== wordAt(pos); break;
					case 'B': ok = wordAt(pos - 1) === wordAt(pos); break;
				}
				return ok && k(pos);
			}
			case 'ref': {
				const index = resolve(node.index, node.name);
				if (index === undefined || !groupSet(index)) return false;
				const start = caps[index * 2], length = caps[index * 2 + 1] - start;
				if (pos + length > n) return false;
				for (let j = 0; j < length; j++) {
					const a = s[start + j], b = s[pos + j];
					if (a !== b && !(node.i && caseEq(a, b))) return false;
				}
				return k(pos + length);
			}
			case 'call': {
				const index = resolve(node.index, node.name) ?? 0;
				// A recursion that has not moved can only loop.
				if (recursion.some(r => r.index === index && r.pos === pos)) return false;
				const target = index === 0 ? program.root : program.capNodes.get(index);
				if (!target) return false;
				// Captures set inside a subroutine call revert when it returns.
				const outer = caps.slice();
				const after = (p: number): boolean => {
					const inner = caps.slice();
					restore(outer);
					const popped = frames.pop()!;
					const call = recursion.pop()!;
					if (k(p)) return true;
					frames.push(popped);
					recursion.push(call);
					restore(inner);
					return false;
				};
				recursion.push({ index, pos });
				frames.push({ k: after, openBase: open.length });
				const r = m(target, pos, after);
				if (!r) {
					frames.pop();
					recursion.pop();
				}
				return r;
			}
			case 'cond': {
				let ok: boolean;
				const cond = node.cond;
				switch (cond.kind) {
					case 'group': {
						const indices = cond.name !== undefined ? program.names.get(cond.name) ?? [] : [cond.index!];
						ok = indices.some(groupSet);
						break;
					}
					case 'recursion': {
						const top = recursion[recursion.length - 1];
						if (cond.index === undefined && cond.name === undefined) ok = recursion.length > 0;
						else ok = top !== undefined && top.index === resolve(cond.index, cond.name);
						break;
					}
					case 'define': ok = false; break;
					case 'const': ok = cond.value; break;
					case 'assert': {
						let result = false;
						look(cond.node, pos, () => { result = true; return true; });
						ok = result;
						break;
					}
				}
				return m(ok ? node.yes : node.no, pos, k);
			}
			case 'K': {
				const old = matchStart;
				matchStart = pos;
				if (k(pos)) return true;
				matchStart = old;
				return false;
			}
			case 'fail': return false;
			case 'accept': {
				// Close the capture groups opened in this frame and end it.
				const frame = frames[frames.length - 1];
				const closed = open.splice(frame.openBase);
				const saved = caps.slice();
				for (const entry of closed) {
					caps[entry.index * 2] = entry.start;
					caps[entry.index * 2 + 1] = pos;
				}
				if (frame.k(pos)) return true;
				restore(saved);
				open.push(...closed);
				return false;
			}
			case 'commit':
				if (k(pos)) return true;
				throw commitSignal;
			case 'prune':
				if (k(pos)) return true;
				throw new PruneSignal();
			case 'skip':
				if (k(pos)) return true;
				throw new PruneSignal(pos);
			case 'then':
				if (k(pos)) return true;
				throw new ThenSignal(node.alt);
			case 'mark': {
				const old = marks.get(node.name);
				marks.set(node.name, pos);
				if (k(pos)) return true;
				if (old === undefined) marks.delete(node.name);
				else marks.set(node.name, old);
				return false;
			}
			case 'skipto': {
				if (k(pos)) return true;
				const at = marks.get(node.name);
				if (at === undefined) return false;
				throw new PruneSignal(at);
			}
			case 'R': {
				if (pos >= n) return false;
				const c = s[pos];
				if (c === 0x0d) return k(pos + (s[pos + 1] === 0x0a ? 2 : 1));
				if (program.bsrAnycrlf ? c === 0x0a : newlineChars.has(c)) return k(pos + 1);
				return false;
			}
			case 'X': {
				if (pos >= n) return false;
				graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
				const first = graphemes.segment(String.fromCodePoint(...s.slice(pos, pos + 64)))[Symbol.iterator]().next().value;
				const cluster = first ? Array.from(first.segment, c => c.codePointAt(0)!) : [s[pos]];
				// PCRE2 10.44 has no GB9c conjunct rule: a cluster ends after an
				// Indic linker and its marks, before the next consonant.
				let length = cluster.length;
				for (let j = 0; j < cluster.length; j++) {
					if (!indicLinkers.has(cluster[j])) continue;
					let next = j + 1;
					while (next < cluster.length && (isMark(cluster[next]) || cluster[next] === 0x200d)) next++;
					if (next < cluster.length) { length = next; break; }
				}
				return k(pos + length);
			}
		}
	}

	function look(node: Look, pos: number, k: (pos: number) => boolean): boolean {
		const saved = caps.slice();
		const attempt = (inner: (p: number) => boolean): boolean => {
			frames.push({ k: inner, openBase: open.length });
			try {
				if (node.ahead) return m(node.body, pos, inner);
				// PCRE2 moves back by each branch's longest length first.
				for (const alt of node.body.t === 'alt' ? node.body.alts : [node.body]) {
					const [min, max] = lengthRange(alt);
					for (let length = max; length >= min; length--) {
						const start = pos - length;
						if (start < 0) continue;
						if (m(alt, start, p => p === pos && inner(p))) return true;
					}
				}
				return false;
			} finally {
				frames.pop();
			}
		};
		if (!node.atomic) return attempt(() => k(pos));
		const matched = attempt(() => true);
		if (node.neg) {
			restore(saved);
			return !matched && k(pos);
		}
		if (!matched) return false;
		if (k(pos)) return true;
		restore(saved);
		return false;
	}

	function repeat(node: Extract<Node, { t: 'rep' }>, pos: number, k: (pos: number) => boolean): boolean {
		const { body, min, max, mode } = node;
		if (body.t === 'char' || body.t === 'set' || body.t === 'dot') {
			if (mode === 'lazy') {
				for (let j = 0; j < min; j++) if (!single(body, pos + j)) return false;
				for (let j = min; ; j++) {
					if (++steps > matchLimit) throw new LimitError();
					if (k(pos + j)) return true;
					if (j >= max || !single(body, pos + j)) return false;
				}
			}
			let count = 0;
			while (count < max && single(body, pos + count)) count++;
			if (count < min) return false;
			if (mode === 'possessive') return k(pos + count);
			for (let j = count; j >= min; j--) {
				if (++steps > matchLimit) throw new LimitError();
				if (k(pos + j)) return true;
			}
			return false;
		}
		if (mode === 'possessive') {
			const saved = caps.slice();
			let end = -1;
			if (!repeat({ ...node, mode: 'greedy' }, pos, p => { end = p; return true; })) return false;
			if (k(end)) return true;
			restore(saved);
			return false;
		}
		// An iteration that matches the empty string ends the loop and moves
		// on to the next item (pcre2pattern, "infinite loops").
		const greedy = (p: number, count: number): boolean => {
			if (count < max && m(body, p, q => q === p ? (count + 1 >= min ? k(q) : greedy(q, count + 1)) : greedy(q, count + 1))) return true;
			return count >= min && k(p);
		};
		const lazy = (p: number, count: number): boolean => {
			if (count >= min && k(p)) return true;
			if (count >= max) return false;
			return m(body, p, q => q === p ? (count + 1 >= min ? (count >= min ? false : k(q)) : lazy(q, count + 1)) : lazy(q, count + 1));
		};
		return mode === 'greedy' ? greedy(pos, 0) : lazy(pos, 0);
	}

	let result: RegexMatch | null = null;
	let attemptStart = 0;
	const final = (p: number): boolean => {
		if (program.notEmpty && p === matchStart) return false;
		if (program.notEmptyAtStart && p === matchStart && attemptStart === 0) return false;
		const groups: ([number, number] | null)[] = [[matchStart, p]];
		let last = 0;
		for (let i = 1; i <= program.capCount; i++) {
			if (caps[i * 2] !== -1) {
				groups[i] = [caps[i * 2], caps[i * 2 + 1]];
				last = i;
			} else groups[i] = null;
		}
		// pcre2_match returns one more than the highest set group.
		groups.length = last + 1;
		const slice = (range: [number, number] | null | undefined) => range ? String.fromCodePoint(...s.slice(range[0], range[1])) : undefined;
		const strings = groups.map(slice) as RegexMatch['strings'];
		const named: Record<string, string | undefined> = {};
		for (const [name, indices] of program.names) {
			const index = indices.find(i => groups[i] != null) ?? indices[0];
			named[name] = slice(groups[index]);
		}
		strings.groups = named;
		result = { groups, strings };
		return true;
	};
	try {
		for (attemptStart = 0; attemptStart <= n; attemptStart++) {
			caps.fill(-1);
			open.length = 0;
			recursion.length = 0;
			marks.clear();
			frames = [{ k: final, openBase: 0 }];
			// PCRE2's start-of-match optimization never tries a start that cannot
			// begin a match, which (*COMMIT) and friends make observable.
			if (program.first && !(attemptStart < n && program.first(s[attemptStart]))) continue;
			matchStart = attemptStart;
			try {
				if (m(program.root, attemptStart, final)) return result;
			} catch (signal) {
				if (signal instanceof PruneSignal) {
					if (signal.skipTo > attemptStart) attemptStart = signal.skipTo - 1;
					continue;
				}
				if (signal instanceof ThenSignal) continue;
				throw signal;
			}
			// pcre2_match: after a failed start at CR before LF, skip the LF
			// when the pattern has no literal CR or LF.
			if (s[attemptStart] === 0x0d && s[attemptStart + 1] === 0x0a && !program.hasCrOrLf &&
				(newline === 'any' || newline === 'anycrlf' || newline === 'crlf')) attemptStart++;
		}
	} catch (signal) {
		if (signal === commitSignal || signal instanceof LimitError || signal instanceof RangeError) return null;
		throw signal;
	}
	return null;
}
