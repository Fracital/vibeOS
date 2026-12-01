// GNU findutils 4.10.0, gl/lib/regcomp.c and gl/lib/regex.h (the glibc and
// gnulib regex compiler, LGPL-2.1-or-later) and lib/regextype.c
// (GPL-3.0-or-later; the combination is GPL-3.0-or-later, see COPYING).
// Copyright (C) 2002-2024 Free Software Foundation, Inc.
// regcomp.c written by Isamu Hasegawa; regextype.c by James Youngman.
//
// find calls re_compile_pattern and then re_match (re, path, len, 0, NULL)
// == len. This port keeps the compiler (peek_token, parse_reg_exp,
// parse_branch, parse_expression, parse_sub_exp, parse_dup_op,
// parse_bracket_exp) and replaces regexec.c with a JavaScript RegExp built
// from the parse tree. glibc runs that re_match as a POSIX longest match from
// offset 0, so "== len" holds exactly when some match spans the whole path,
// which a backtracking RegExp anchored at both ends decides as well.
// Two other engines over the same tree cover what a RegExp gets wrong:
// nfaMatch for loops it would backtrack through for minutes, and treeMatch
// for back references inside loops (see backrefInLoop).
//
// Differences forced by JavaScript, everything else follows the C, in the C
// locale (single byte, no collation rules, ASCII-only ctype):
// - Errors are thrown as RegError and caught in re_compile_pattern, where C
//   threads reg_errcode_t through every parser function.
// - The tree keeps "<re>{m,n}" as one node where glibc copies <re> m or n
//   times. Matching is the same except for a back reference to a group
//   inside such a copy, where glibc's matcher misses some matches; see
//   treeMatch.
// - Bracket parsing follows glibc 2.41, which /usr/bin/find links, where it
//   differs from findutils' gnulib copy (see peek_token_bracket).
// - RE_ICASE: glibc upper-cases the pattern before parsing and the subject
//   before matching (build_upper_buffer). matchWhole upper-cases the subject
//   the same way, so literals, brackets, ranges and back references compare
//   exactly as in glibc, and the RegExp never uses the 'i' flag (which would
//   also fold Latin-1 bytes such as 0xe0 and 0xc0).
// - The subject gets a sentinel U+0100 appended. No byte can equal it, so it
//   marks the end of the buffer for '$' and \', and it lets a back reference
//   test whether its group took part in the match (see the backref case in emit).
import { type Bytes } from './system';
import { quote } from './lib';

// regex.h syntax bits, with glibc's values.
const RE_BACKSLASH_ESCAPE_IN_LISTS = 1;
const RE_BK_PLUS_QM = RE_BACKSLASH_ESCAPE_IN_LISTS << 1;
const RE_CHAR_CLASSES = RE_BK_PLUS_QM << 1;
const RE_CONTEXT_INDEP_ANCHORS = RE_CHAR_CLASSES << 1;
const RE_CONTEXT_INDEP_OPS = RE_CONTEXT_INDEP_ANCHORS << 1;
const RE_CONTEXT_INVALID_OPS = RE_CONTEXT_INDEP_OPS << 1;
const RE_DOT_NEWLINE = RE_CONTEXT_INVALID_OPS << 1;
const RE_DOT_NOT_NULL = RE_DOT_NEWLINE << 1;
const RE_HAT_LISTS_NOT_NEWLINE = RE_DOT_NOT_NULL << 1;
const RE_INTERVALS = RE_HAT_LISTS_NOT_NEWLINE << 1;
const RE_LIMITED_OPS = RE_INTERVALS << 1;
const RE_NEWLINE_ALT = RE_LIMITED_OPS << 1;
const RE_NO_BK_BRACES = RE_NEWLINE_ALT << 1;
const RE_NO_BK_PARENS = RE_NO_BK_BRACES << 1;
const RE_NO_BK_REFS = RE_NO_BK_PARENS << 1;
const RE_NO_BK_VBAR = RE_NO_BK_REFS << 1;
const RE_NO_EMPTY_RANGES = RE_NO_BK_VBAR << 1;
const RE_UNMATCHED_RIGHT_PAREN_ORD = RE_NO_EMPTY_RANGES << 1;
const RE_NO_POSIX_BACKTRACKING = RE_UNMATCHED_RIGHT_PAREN_ORD << 1;
const RE_NO_GNU_OPS = RE_NO_POSIX_BACKTRACKING << 1;
const RE_DEBUG = RE_NO_GNU_OPS << 1;
const RE_INVALID_INTERVAL_ORD = RE_DEBUG << 1;
const RE_ICASE = RE_INVALID_INTERVAL_ORD << 1;
const RE_CARET_ANCHORS_HERE = RE_ICASE << 1;
const RE_CONTEXT_INVALID_DUP = RE_CARET_ANCHORS_HERE << 1;
const RE_NO_SUB = RE_CONTEXT_INVALID_DUP << 1;

const RE_SYNTAX_EMACS = 0;
const RE_SYNTAX_AWK = RE_BACKSLASH_ESCAPE_IN_LISTS | RE_DOT_NOT_NULL
	| RE_NO_BK_PARENS | RE_NO_BK_REFS
	| RE_NO_BK_VBAR | RE_NO_EMPTY_RANGES
	| RE_DOT_NEWLINE | RE_CONTEXT_INDEP_ANCHORS
	| RE_CHAR_CLASSES
	| RE_UNMATCHED_RIGHT_PAREN_ORD | RE_NO_GNU_OPS;
const _RE_SYNTAX_POSIX_COMMON = RE_CHAR_CLASSES | RE_DOT_NEWLINE | RE_DOT_NOT_NULL
	| RE_INTERVALS | RE_NO_EMPTY_RANGES;
const RE_SYNTAX_POSIX_BASIC = _RE_SYNTAX_POSIX_COMMON | RE_BK_PLUS_QM | RE_CONTEXT_INVALID_DUP;
const RE_SYNTAX_POSIX_MINIMAL_BASIC = _RE_SYNTAX_POSIX_COMMON | RE_LIMITED_OPS;
const RE_SYNTAX_POSIX_EXTENDED = _RE_SYNTAX_POSIX_COMMON | RE_CONTEXT_INDEP_ANCHORS
	| RE_CONTEXT_INDEP_OPS | RE_NO_BK_BRACES
	| RE_NO_BK_PARENS | RE_NO_BK_VBAR
	| RE_CONTEXT_INVALID_OPS | RE_UNMATCHED_RIGHT_PAREN_ORD;
const RE_SYNTAX_POSIX_MINIMAL_EXTENDED = _RE_SYNTAX_POSIX_COMMON | RE_CONTEXT_INDEP_ANCHORS
	| RE_CONTEXT_INVALID_OPS | RE_NO_BK_BRACES
	| RE_NO_BK_PARENS | RE_NO_BK_REFS
	| RE_NO_BK_VBAR | RE_UNMATCHED_RIGHT_PAREN_ORD;
const RE_SYNTAX_GNU_AWK = (RE_SYNTAX_POSIX_EXTENDED | RE_BACKSLASH_ESCAPE_IN_LISTS | RE_INVALID_INTERVAL_ORD)
	& ~(RE_DOT_NOT_NULL | RE_CONTEXT_INDEP_OPS | RE_CONTEXT_INVALID_OPS);
const RE_SYNTAX_POSIX_AWK = RE_SYNTAX_POSIX_EXTENDED | RE_BACKSLASH_ESCAPE_IN_LISTS
	| RE_INTERVALS | RE_NO_GNU_OPS | RE_INVALID_INTERVAL_ORD;
const RE_SYNTAX_GREP = (RE_SYNTAX_POSIX_BASIC | RE_NEWLINE_ALT) & ~(RE_CONTEXT_INVALID_DUP | RE_DOT_NOT_NULL);
const RE_SYNTAX_EGREP = (RE_SYNTAX_POSIX_EXTENDED | RE_INVALID_INTERVAL_ORD | RE_NEWLINE_ALT)
	& ~(RE_CONTEXT_INVALID_OPS | RE_DOT_NOT_NULL);

export const RE_SYNTAX = {
	RE_BACKSLASH_ESCAPE_IN_LISTS, RE_BK_PLUS_QM, RE_CHAR_CLASSES, RE_CONTEXT_INDEP_ANCHORS,
	RE_CONTEXT_INDEP_OPS, RE_CONTEXT_INVALID_OPS, RE_DOT_NEWLINE, RE_DOT_NOT_NULL,
	RE_HAT_LISTS_NOT_NEWLINE, RE_INTERVALS, RE_LIMITED_OPS, RE_NEWLINE_ALT, RE_NO_BK_BRACES,
	RE_NO_BK_PARENS, RE_NO_BK_REFS, RE_NO_BK_VBAR, RE_NO_EMPTY_RANGES, RE_UNMATCHED_RIGHT_PAREN_ORD,
	RE_NO_POSIX_BACKTRACKING, RE_NO_GNU_OPS, RE_DEBUG, RE_INVALID_INTERVAL_ORD, RE_ICASE,
	RE_CARET_ANCHORS_HERE, RE_CONTEXT_INVALID_DUP, RE_NO_SUB,
	RE_SYNTAX_EMACS, RE_SYNTAX_AWK, RE_SYNTAX_GNU_AWK, RE_SYNTAX_POSIX_AWK, RE_SYNTAX_GREP,
	RE_SYNTAX_EGREP, RE_SYNTAX_POSIX_EGREP: RE_SYNTAX_EGREP, RE_SYNTAX_ED: RE_SYNTAX_POSIX_BASIC,
	RE_SYNTAX_SED: RE_SYNTAX_POSIX_BASIC, _RE_SYNTAX_POSIX_COMMON, RE_SYNTAX_POSIX_BASIC,
	RE_SYNTAX_POSIX_MINIMAL_BASIC, RE_SYNTAX_POSIX_EXTENDED, RE_SYNTAX_POSIX_MINIMAL_EXTENDED,
	RE_DUP_MAX: 0x7fff,
} as const;
const RE_DUP_MAX = RE_SYNTAX.RE_DUP_MAX;

// lib/regextype.c and regextype.h.
export const CONTEXT_FINDUTILS = 1, CONTEXT_GENERIC = 2, CONTEXT_ALL = CONTEXT_GENERIC | CONTEXT_FINDUTILS;

export interface RegexType { name: string; context: number; option_val: number }
export const regex_types: readonly RegexType[] = [
	{ name: 'findutils-default', context: CONTEXT_FINDUTILS, option_val: RE_SYNTAX_EMACS | RE_DOT_NEWLINE },
	{ name: 'ed', context: CONTEXT_GENERIC, option_val: RE_SYNTAX.RE_SYNTAX_ED },
	{ name: 'emacs', context: CONTEXT_ALL, option_val: RE_SYNTAX_EMACS },
	{ name: 'gnu-awk', context: CONTEXT_ALL, option_val: RE_SYNTAX_GNU_AWK },
	{ name: 'grep', context: CONTEXT_ALL, option_val: RE_SYNTAX_GREP },
	{ name: 'posix-awk', context: CONTEXT_ALL, option_val: RE_SYNTAX_POSIX_AWK },
	{ name: 'awk', context: CONTEXT_ALL, option_val: RE_SYNTAX_AWK },
	{ name: 'posix-basic', context: CONTEXT_ALL, option_val: RE_SYNTAX_POSIX_BASIC },
	{ name: 'posix-egrep', context: CONTEXT_ALL, option_val: RE_SYNTAX.RE_SYNTAX_POSIX_EGREP },
	{ name: 'egrep', context: CONTEXT_ALL, option_val: RE_SYNTAX_EGREP },
	{ name: 'posix-extended', context: CONTEXT_ALL, option_val: RE_SYNTAX_POSIX_EXTENDED },
	{ name: 'posix-minimal-basic', context: CONTEXT_GENERIC, option_val: RE_SYNTAX_POSIX_MINIMAL_BASIC },
	{ name: 'sed', context: CONTEXT_GENERIC, option_val: RE_SYNTAX.RE_SYNTAX_SED },
];

// get_regex_type without its error () call: null for an unknown name. The
// caller prints "Unknown regular expression type %s; valid types are %s."
// with quote (name) and regex_type_list ().
export function get_regex_type(s: Bytes): number | null {
	for (const t of regex_types) if (t.name === s) return t.option_val;
	return null;
}

// The "valid types are" list that get_regex_type builds: each name through
// quote (), joined with ", ".
export const regex_type_list = (): Bytes => regex_types.map(t => quote(t.name)).join(', ');

export const get_regex_type_name = (ix: number): string | null => regex_types[ix]?.name ?? null;
export const get_regex_type_flags = (ix: number): number => regex_types[ix]?.option_val ?? -1;
export const get_regex_type_context = (ix: number): number => regex_types[ix]?.context ?? 0;

// Stops before IX so that the same earlier entry is always named as the
// synonym, and skips entries the CONTEXT will not list.
export function get_regex_type_synonym(ix: number, context: number): number {
	if (ix < 0 || ix >= regex_types.length) return -1;
	const flags = regex_types[ix].option_val;
	for (let i = 0; i < ix; ++i) {
		if ((regex_types[i].context & context) === 0) continue;
		if (flags === regex_types[i].option_val) return i;
	}
	return -1;
}

// __re_error_msgid, indexed by reg_errcode_t.
const REG_NOERROR = 0, REG_NOMATCH = 1, REG_BADPAT = 2, REG_ECOLLATE = 3, REG_ECTYPE = 4, REG_EESCAPE = 5,
	REG_ESUBREG = 6, REG_EBRACK = 7, REG_EPAREN = 8, REG_EBRACE = 9, REG_BADBR = 10, REG_ERANGE = 11,
	REG_ESPACE = 12, REG_BADRPT = 13, REG_EEND = 14, REG_ESIZE = 15, REG_ERPAREN = 16;
export const re_error_msgid: readonly string[] = [
	'Success', 'No match', 'Invalid regular expression', 'Invalid collation character',
	'Invalid character class name', 'Trailing backslash', 'Invalid back reference',
	'Unmatched [, [^, [:, [., or [=', 'Unmatched ( or \\(', 'Unmatched \\{', 'Invalid content of \\{\\}',
	'Invalid range end', 'Memory exhausted', 'Invalid preceding regular expression',
	'Premature end of regular expression', 'Regular expression too big', 'Unmatched ) or \\)',
];
void REG_NOERROR; void REG_NOMATCH; void REG_EEND;

class RegError extends Error {
	code: number;
	constructor(code: number) { super(re_error_msgid[code]); this.code = code; }
}

// re_token_type_t. Only the parser's token types; the tree uses Node.
// Typed as number: the parser compares token.type after calls that change
// it, which literal types would wrongly narrow.
const CHARACTER: number = 1, END_OF_RE: number = 2, OP_BACK_REF: number = 4, OP_PERIOD: number = 5,
	OP_OPEN_SUBEXP: number = 8, OP_CLOSE_SUBEXP: number = 9, OP_OPEN_BRACKET: number = 20, OP_CLOSE_BRACKET: number = 21,
	OP_CHARSET_RANGE: number = 22, OP_OPEN_DUP_NUM: number = 23, OP_CLOSE_DUP_NUM: number = 24, OP_NON_MATCH_LIST: number = 25,
	OP_OPEN_COLL_ELEM: number = 26, OP_OPEN_EQUIV_CLASS: number = 27, OP_OPEN_CHAR_CLASS: number = 28,
	OP_DUP_ASTERISK: number = 11, OP_DUP_PLUS: number = 12, OP_DUP_QUESTION: number = 13, OP_ALT: number = 10, ANCHOR: number = 14,
	BACK_SLASH: number = 30, OP_WORD: number = 31, OP_NOTWORD: number = 32, OP_SPACE: number = 33, OP_NOTSPACE: number = 34;

// re_context_type, reduced to names: the emitter maps each to a RegExp
// assertion.
const WORD_FIRST = 1, WORD_LAST = 2, WORD_DELIM = 3, NOT_WORD_DELIM = 4,
	LINE_FIRST = 5, LINE_LAST = 6, BUF_FIRST = 7, BUF_LAST = 8, EPSILON = 9;

interface Token { type: number; c: number; ctx: number; idx: number }

// re_string_t for a single byte locale. mbs is the translated pattern
// (upper-cased under RE_ICASE), raw the original; the *_case accessors read
// raw, as glibc does for the byte after a backslash and for class names.
interface Input { raw: Bytes; mbs: Bytes; cur: number; len: number }
const peekByte = (s: Input, off: number): number => s.mbs.charCodeAt(s.cur + off);
const peekByteCase = (s: Input, off: number): number => s.raw.charCodeAt(s.cur + off);
const eoi = (s: Input): boolean => s.cur >= s.len;

type Node =
	| { t: 'char'; c: number }
	| { t: 'set'; bits: Uint8Array }
	| { t: 'anchor'; ctx: number }
	| { t: 'backref'; idx: number }
	| { t: 'cat'; l: Node; r: Node }
	| { t: 'alt'; l: Node | null; r: Node | null }
	| { t: 'subexp'; idx: number; body: Node | null }
	| { t: 'dup'; body: Node; min: number; max: number };

// C locale <ctype.h>, ASCII only: bytes 0x80 and up are in no class.
const isdigit = (c: number) => c >= 0x30 && c <= 0x39;
const isupper = (c: number) => c >= 0x41 && c <= 0x5a;
const islower = (c: number) => c >= 0x61 && c <= 0x7a;
const isalpha = (c: number) => isupper(c) || islower(c);
const isalnum = (c: number) => isalpha(c) || isdigit(c);
const isspace = (c: number) => c === 0x20 || (c >= 0x09 && c <= 0x0d);
const isblank = (c: number) => c === 0x20 || c === 0x09;
const iscntrl = (c: number) => c < 0x20 || c === 0x7f;
const isprint = (c: number) => c >= 0x20 && c < 0x7f;
const isgraph = (c: number) => c > 0x20 && c < 0x7f;
const ispunct = (c: number) => isgraph(c) && !isalnum(c);
const isxdigit = (c: number) => isdigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);
const ctype: Record<string, (c: number) => boolean> = {
	alnum: isalnum, cntrl: iscntrl, lower: islower, space: isspace, alpha: isalpha, digit: isdigit,
	print: isprint, upper: isupper, blank: isblank, graph: isgraph, punct: ispunct, xdigit: isxdigit,
};
const toupper = (s: Bytes): Bytes => s.replace(/[a-z]+/g, m => m.toUpperCase());

const SBC_MAX = 256;
const BRACKET_NAME_BUF_SIZE = 32;

function compile(pattern: Bytes, syntax: number): { tree: Node | null; re_nsub: number } {
	const icase = (syntax & RE_ICASE) !== 0;
	const input: Input = { raw: pattern, mbs: icase ? toupper(pattern) : pattern, cur: 0, len: pattern.length };
	let re_nsub = 0;
	let completed_bkref_map = 0;
	const tok = (): Token => ({ type: 0, c: 0, ctx: 0, idx: 0 });

	function peek_token(token: Token, syntax: number): number {
		if (eoi(input)) { token.type = END_OF_RE; return 0; }
		const c = peekByte(input, 0);
		token.c = c;
		if (c === 0x5c) {
			if (input.cur + 1 >= input.len) { token.type = BACK_SLASH; return 1; }
			const c2 = peekByteCase(input, 1);
			token.c = c2;
			token.type = CHARACTER;
			switch (String.fromCharCode(c2)) {
			case '|': if (!(syntax & RE_LIMITED_OPS) && !(syntax & RE_NO_BK_VBAR)) token.type = OP_ALT; break;
			case '1': case '2': case '3': case '4': case '5': case '6': case '7': case '8': case '9':
				if (!(syntax & RE_NO_BK_REFS)) { token.type = OP_BACK_REF; token.idx = c2 - 0x31; }
				break;
			case '<': if (!(syntax & RE_NO_GNU_OPS)) { token.type = ANCHOR; token.ctx = WORD_FIRST; } break;
			case '>': if (!(syntax & RE_NO_GNU_OPS)) { token.type = ANCHOR; token.ctx = WORD_LAST; } break;
			case 'b': if (!(syntax & RE_NO_GNU_OPS)) { token.type = ANCHOR; token.ctx = WORD_DELIM; } break;
			case 'B': if (!(syntax & RE_NO_GNU_OPS)) { token.type = ANCHOR; token.ctx = NOT_WORD_DELIM; } break;
			case 'w': if (!(syntax & RE_NO_GNU_OPS)) token.type = OP_WORD; break;
			case 'W': if (!(syntax & RE_NO_GNU_OPS)) token.type = OP_NOTWORD; break;
			case 's': if (!(syntax & RE_NO_GNU_OPS)) token.type = OP_SPACE; break;
			case 'S': if (!(syntax & RE_NO_GNU_OPS)) token.type = OP_NOTSPACE; break;
			case '`': if (!(syntax & RE_NO_GNU_OPS)) { token.type = ANCHOR; token.ctx = BUF_FIRST; } break;
			case '\'': if (!(syntax & RE_NO_GNU_OPS)) { token.type = ANCHOR; token.ctx = BUF_LAST; } break;
			case '(': if (!(syntax & RE_NO_BK_PARENS)) token.type = OP_OPEN_SUBEXP; break;
			case ')': if (!(syntax & RE_NO_BK_PARENS)) token.type = OP_CLOSE_SUBEXP; break;
			case '+': if (!(syntax & RE_LIMITED_OPS) && (syntax & RE_BK_PLUS_QM)) token.type = OP_DUP_PLUS; break;
			case '?': if (!(syntax & RE_LIMITED_OPS) && (syntax & RE_BK_PLUS_QM)) token.type = OP_DUP_QUESTION; break;
			case '{': if ((syntax & RE_INTERVALS) && !(syntax & RE_NO_BK_BRACES)) token.type = OP_OPEN_DUP_NUM; break;
			case '}': if ((syntax & RE_INTERVALS) && !(syntax & RE_NO_BK_BRACES)) token.type = OP_CLOSE_DUP_NUM; break;
			}
			return 2;
		}
		token.type = CHARACTER;
		switch (String.fromCharCode(c)) {
		case '\n': if (syntax & RE_NEWLINE_ALT) token.type = OP_ALT; break;
		case '|': if (!(syntax & RE_LIMITED_OPS) && (syntax & RE_NO_BK_VBAR)) token.type = OP_ALT; break;
		case '*': token.type = OP_DUP_ASTERISK; break;
		case '+': if (!(syntax & RE_LIMITED_OPS) && !(syntax & RE_BK_PLUS_QM)) token.type = OP_DUP_PLUS; break;
		case '?': if (!(syntax & RE_LIMITED_OPS) && !(syntax & RE_BK_PLUS_QM)) token.type = OP_DUP_QUESTION; break;
		case '{': if ((syntax & RE_INTERVALS) && (syntax & RE_NO_BK_BRACES)) token.type = OP_OPEN_DUP_NUM; break;
		case '}': if ((syntax & RE_INTERVALS) && (syntax & RE_NO_BK_BRACES)) token.type = OP_CLOSE_DUP_NUM; break;
		case '(': if (syntax & RE_NO_BK_PARENS) token.type = OP_OPEN_SUBEXP; break;
		case ')': if (syntax & RE_NO_BK_PARENS) token.type = OP_CLOSE_SUBEXP; break;
		case '[': token.type = OP_OPEN_BRACKET; break;
		case '.': token.type = OP_PERIOD; break;
		case '^':
			if (!(syntax & (RE_CONTEXT_INDEP_ANCHORS | RE_CARET_ANCHORS_HERE)) && input.cur !== 0) {
				const prev = peekByte(input, -1);
				if (!(syntax & RE_NEWLINE_ALT) || prev !== 0x0a) break;
			}
			token.type = ANCHOR;
			token.ctx = LINE_FIRST;
			break;
		case '$':
			if (!(syntax & RE_CONTEXT_INDEP_ANCHORS) && input.cur + 1 !== input.len) {
				const next = tok();
				input.cur += 1;
				peek_token(next, syntax);
				input.cur -= 1;
				if (next.type !== OP_ALT && next.type !== OP_CLOSE_SUBEXP) break;
			}
			token.type = ANCHOR;
			token.ctx = LINE_LAST;
			break;
		}
		return 1;
	}

	function fetch_token(token: Token, syntax: number): void {
		input.cur += peek_token(token, syntax);
	}

	function peek_token_bracket(token: Token, syntax: number): number {
		if (eoi(input)) { token.type = END_OF_RE; return 0; }
		const c = peekByte(input, 0);
		token.c = c;
		if (c === 0x5c && (syntax & RE_BACKSLASH_ESCAPE_IN_LISTS) && input.cur + 1 < input.len) {
			// The escape is consumed here, so the token itself is one byte long.
			input.cur += 1;
			token.c = peekByte(input, 0);
			token.type = CHARACTER;
			return 1;
		}
		if (c === 0x5b) {
			const c2 = input.cur + 1 < input.len ? peekByte(input, 1) : 0;
			token.c = c2;
			let token_len = 2;
			if (c2 === 0x2e) token.type = OP_OPEN_COLL_ELEM;
			else if (c2 === 0x3d) token.type = OP_OPEN_EQUIV_CLASS;
			else if (c2 === 0x3a && (syntax & RE_CHAR_CLASSES)) token.type = OP_OPEN_CHAR_CLASS;
			else { token.type = CHARACTER; token.c = c; token_len = 1; }
			return token_len;
		}
		if (c === 0x5d) token.type = OP_CLOSE_BRACKET;
		else if (c === 0x5e) token.type = OP_NON_MATCH_LIST;
		// gnulib's copy also reads "---" as one '-' (V7 grep, awk, mawk); glibc
		// 2.41, which /usr/bin/find links, has no such case, and find on the
		// guest has to match the find people run, so "[a---]" stays a range.
		else if (c === 0x2d) token.type = OP_CHARSET_RANGE;
		else token.type = CHARACTER;
		return 1;
	}

	function parse(): Node | null {
		const current = tok();
		fetch_token(current, syntax | RE_CARET_ANCHORS_HERE);
		return parse_reg_exp(current, 0);
	}

	function parse_reg_exp(token: Token, nest: number): Node | null {
		const initial_bkref_map = completed_bkref_map;
		let tree = parse_branch(token, nest);
		while (token.type === OP_ALT) {
			fetch_token(token, syntax | RE_CARET_ANCHORS_HERE);
			let branch: Node | null = null;
			if (token.type !== OP_ALT && token.type !== END_OF_RE && (nest === 0 || token.type !== OP_CLOSE_SUBEXP)) {
				const accumulated_bkref_map = completed_bkref_map;
				completed_bkref_map = initial_bkref_map;
				branch = parse_branch(token, nest);
				completed_bkref_map |= accumulated_bkref_map;
			}
			tree = { t: 'alt', l: tree, r: branch };
		}
		return tree;
	}

	function parse_branch(token: Token, nest: number): Node | null {
		let tree = parse_expression(token, nest);
		while (token.type !== OP_ALT && token.type !== END_OF_RE && (nest === 0 || token.type !== OP_CLOSE_SUBEXP)) {
			const expr = parse_expression(token, nest);
			if (tree !== null && expr !== null) tree = { t: 'cat', l: tree, r: expr };
			else if (tree === null) tree = expr;
		}
		return tree;
	}

	function charclass_op(name: string, extra: string, non_match: boolean): Node {
		const bits = new Uint8Array(SBC_MAX);
		build_charclass(bits, name, 0);
		for (const ch of extra) bits[ch.charCodeAt(0)] = 1;
		if (non_match) for (let i = 0; i < SBC_MAX; i++) bits[i] ^= 1;
		return { t: 'set', bits };
	}

	function parse_expression(token: Token, nest: number): Node | null {
		let tree: Node | null;
		switch (token.type) {
		case CHARACTER:
			tree = { t: 'char', c: token.c };
			break;
		case OP_OPEN_SUBEXP:
			tree = parse_sub_exp(token, nest + 1);
			break;
		case OP_OPEN_BRACKET:
			tree = parse_bracket_exp(token);
			break;
		case OP_BACK_REF:
			if (!(completed_bkref_map & (1 << token.idx))) throw new RegError(REG_ESUBREG);
			tree = { t: 'backref', idx: token.idx };
			break;
		case OP_OPEN_DUP_NUM:
		case OP_DUP_ASTERISK:
		case OP_DUP_PLUS:
		case OP_DUP_QUESTION:
		case OP_CLOSE_SUBEXP:
		case OP_CLOSE_DUP_NUM:
			if (token.type === OP_OPEN_DUP_NUM && (syntax & RE_CONTEXT_INVALID_DUP)) throw new RegError(REG_BADRPT);
			if (token.type !== OP_CLOSE_SUBEXP && token.type !== OP_CLOSE_DUP_NUM) {
				if (syntax & RE_CONTEXT_INVALID_OPS) throw new RegError(REG_BADRPT);
				if (syntax & RE_CONTEXT_INDEP_OPS) {
					fetch_token(token, syntax);
					return parse_expression(token, nest);
				}
			}
			if (token.type === OP_CLOSE_SUBEXP && !(syntax & RE_UNMATCHED_RIGHT_PAREN_ORD)) throw new RegError(REG_ERPAREN);
			// The operator is an ordinary character here.
			token.type = CHARACTER;
			tree = { t: 'char', c: token.c };
			break;
		case ANCHOR:
			tree = { t: 'anchor', ctx: token.ctx };
			// An anchor is never the operand of a repetition: "^*" is an
			// anchor and a literal or misplaced '*', so return before the
			// duplication loop.
			fetch_token(token, syntax);
			return tree;
		case OP_PERIOD: {
			const bits = new Uint8Array(SBC_MAX).fill(1);
			if (!(syntax & RE_DOT_NEWLINE)) bits[0x0a] = 0;
			if (syntax & RE_DOT_NOT_NULL) bits[0] = 0;
			tree = { t: 'set', bits };
			break;
		}
		case OP_WORD:
		case OP_NOTWORD:
			tree = charclass_op('alnum', '_', token.type === OP_NOTWORD);
			break;
		case OP_SPACE:
		case OP_NOTSPACE:
			tree = charclass_op('space', '', token.type === OP_NOTSPACE);
			break;
		case OP_ALT:
		case END_OF_RE:
			return null;
		case BACK_SLASH:
			throw new RegError(REG_EESCAPE);
		default:
			throw new Error(`regcomp: token ${token.type}`);
		}
		fetch_token(token, syntax);

		while (token.type === OP_DUP_ASTERISK || token.type === OP_DUP_PLUS
			|| token.type === OP_DUP_QUESTION || token.type === OP_OPEN_DUP_NUM) {
			tree = parse_dup_op(tree, token);
			// In BRE consecutive duplications are not allowed.
			if ((syntax & RE_CONTEXT_INVALID_DUP) && (token.type === OP_DUP_ASTERISK || token.type === OP_OPEN_DUP_NUM)) {
				throw new RegError(REG_BADRPT);
			}
		}
		return tree;
	}

	function parse_sub_exp(token: Token, nest: number): Node {
		const cur_nsub = re_nsub++;
		fetch_token(token, syntax | RE_CARET_ANCHORS_HERE);
		let tree: Node | null = null;
		// The subexpression may be a null string.
		if (token.type !== OP_CLOSE_SUBEXP) {
			tree = parse_reg_exp(token, nest);
			if (token.type !== OP_CLOSE_SUBEXP) throw new RegError(REG_EPAREN);
		}
		if (cur_nsub <= 8) completed_bkref_map |= 1 << cur_nsub;
		return { t: 'subexp', idx: cur_nsub, body: tree };
	}

	function fetch_number(token: Token): number {
		let num = -1;
		for (;;) {
			fetch_token(token, syntax);
			const c = token.c;
			if (token.type === END_OF_RE) return -2;
			if (token.type === OP_CLOSE_DUP_NUM || c === 0x2c) break;
			num = (token.type !== CHARACTER || c < 0x30 || 0x39 < c || num === -2)
				? -2
				: num === -1 ? c - 0x30 : Math.min(RE_DUP_MAX + 1, num * 10 + c - 0x30);
		}
		return num;
	}

	function parse_dup_op(elem: Node | null, token: Token): Node | null {
		let start: number, end: number;
		const start_idx = input.cur;
		const start_token = { ...token };
		if (token.type === OP_OPEN_DUP_NUM) {
			end = 0;
			start = fetch_number(token);
			if (start === -1) {
				// "{,m}" means "{0,m}"; "{}" is invalid.
				if (token.type === CHARACTER && token.c === 0x2c) start = 0;
				else throw new RegError(REG_BADBR);
			}
			if (start !== -2) {
				// "{n}" means "{n,n}".
				end = token.type === OP_CLOSE_DUP_NUM ? start
					: (token.type === CHARACTER && token.c === 0x2c) ? fetch_number(token) : -2;
			}
			if (start === -2 || end === -2) {
				if (!(syntax & RE_INVALID_INTERVAL_ORD)) throw new RegError(token.type === END_OF_RE ? REG_EBRACE : REG_BADBR);
				// RE_INVALID_INTERVAL_ORD: roll back and read the brace as a
				// literal.
				input.cur = start_idx;
				Object.assign(token, start_token);
				token.type = CHARACTER;
				return elem;
			}
			if ((end !== -1 && start > end) || token.type !== OP_CLOSE_DUP_NUM) throw new RegError(REG_BADBR);
			if (RE_DUP_MAX < (end === -1 ? start : end)) throw new RegError(REG_ESIZE);
		} else {
			start = token.type === OP_DUP_PLUS ? 1 : 0;
			end = token.type === OP_DUP_QUESTION ? 1 : -1;
		}
		fetch_token(token, syntax);
		if (elem === null) return null;
		// "<re>{0}" drops <re>, subexpressions included.
		if (start === 0 && end === 0) return null;
		return { t: 'dup', body: elem, min: start, max: end };
	}

	function build_range_exp(bits: Uint8Array, start_elem: BracketElem, end_elem: BracketElem): void {
		// Equivalence classes and character classes can't be a range start or end.
		if (start_elem.type === EQUIV_CLASS || start_elem.type === CHAR_CLASS
			|| end_elem.type === EQUIV_CLASS || end_elem.type === CHAR_CLASS) throw new RegError(REG_ERANGE);
		// lookup_collation_sequence_value with nrules == 0: the C locale's
		// collseqmb table is the identity, and a collating symbol counts only
		// when it is one byte long.
		const seq = (e: BracketElem): number => e.type === SB_CHAR ? e.ch
			: e.name.length === 1 ? e.name.charCodeAt(0) : -1;
		const start_collseq = seq(start_elem), end_collseq = seq(end_elem);
		if (start_collseq === -1 || end_collseq === -1) throw new RegError(REG_ECOLLATE);
		if ((syntax & RE_NO_EMPTY_RANGES) && start_collseq > end_collseq) throw new RegError(REG_ERANGE);
		for (let ch = 0; ch < SBC_MAX; ch++) if (start_collseq <= ch && ch <= end_collseq) bits[ch] = 1;
	}

	function build_charclass(bits: Uint8Array, class_name: string, syntax: number): void {
		let name = class_name;
		// Under RE_ICASE "upper" and "lower" match both cases.
		if ((syntax & RE_ICASE) && (name === 'upper' || name === 'lower')) name = 'alpha';
		const f = Object.hasOwn(ctype, name) ? ctype[name] : undefined;
		if (!f) throw new RegError(REG_ECTYPE);
		for (let i = 0; i < SBC_MAX; ++i) if (f(i)) bits[i] = 1;
	}

	function parse_bracket_exp(token: Token): Node {
		const bits = new Uint8Array(SBC_MAX);
		let non_match = false;
		let first_round = true;
		let token_len = peek_token_bracket(token, syntax);
		if (token.type === END_OF_RE) throw new RegError(REG_BADPAT);
		if (token.type === OP_NON_MATCH_LIST) {
			non_match = true;
			if (syntax & RE_HAT_LISTS_NOT_NEWLINE) bits[0x0a] = 1;
			input.cur += token_len;
			token_len = peek_token_bracket(token, syntax);
			if (token.type === END_OF_RE) throw new RegError(REG_BADPAT);
		}
		// The first ']' is an ordinary character.
		if (token.type === OP_CLOSE_BRACKET) token.type = CHARACTER;

		for (;;) {
			let is_range_exp = false;
			const token2 = tok();
			let token_len2 = 0;
			const start_elem = parse_bracket_element(token, token_len, first_round);
			first_round = false;
			token_len = peek_token_bracket(token, syntax);
			if (start_elem.type !== CHAR_CLASS && start_elem.type !== EQUIV_CLASS) {
				if (token.type === END_OF_RE) throw new RegError(REG_EBRACK);
				if (token.type === OP_CHARSET_RANGE) {
					input.cur += token_len; // Skip '-'.
					token_len2 = peek_token_bracket(token2, syntax);
					if (token2.type === END_OF_RE) throw new RegError(REG_EBRACK);
					if (token2.type === OP_CLOSE_BRACKET) {
						// A '-' before the closing bracket is an ordinary character.
						input.cur -= token_len;
						token.type = CHARACTER;
					} else is_range_exp = true;
				}
			}
			if (is_range_exp) {
				const end_elem = parse_bracket_element(token2, token_len2, true);
				token_len = peek_token_bracket(token, syntax);
				build_range_exp(bits, start_elem, end_elem);
			} else {
				switch (start_elem.type) {
				case SB_CHAR: bits[start_elem.ch] = 1; break;
				case EQUIV_CLASS:
				case COLL_SYM:
					// build_equiv_class and build_collating_symbol with
					// nrules == 0: only a single byte name is valid.
					if (start_elem.name.length !== 1) throw new RegError(REG_ECOLLATE);
					bits[start_elem.name.charCodeAt(0)] = 1;
					break;
				case CHAR_CLASS: build_charclass(bits, start_elem.name, syntax); break;
				}
			}
			if (token.type === END_OF_RE) throw new RegError(REG_EBRACK);
			if (token.type === OP_CLOSE_BRACKET) break;
		}
		input.cur += token_len; // Skip ']'.
		if (non_match) for (let i = 0; i < SBC_MAX; i++) bits[i] ^= 1;
		return { t: 'set', bits };
	}

	function parse_bracket_element(token: Token, token_len: number, accept_hyphen: boolean): BracketElem {
		input.cur += token_len;
		if (token.type === OP_OPEN_COLL_ELEM || token.type === OP_OPEN_CHAR_CLASS || token.type === OP_OPEN_EQUIV_CLASS) {
			return parse_bracket_symbol(token);
		}
		if (token.type === OP_CHARSET_RANGE && !accept_hyphen) {
			// A '-' that is not a range operator may only come right before
			// the closing bracket. POSIX leaves the error open; glibc picks
			// REG_ERANGE.
			const token2 = tok();
			peek_token_bracket(token2, syntax);
			if (token2.type !== OP_CLOSE_BRACKET) throw new RegError(REG_ERANGE);
		}
		return { type: SB_CHAR, ch: token.c, name: '' };
	}

	function parse_bracket_symbol(token: Token): BracketElem {
		const delim = token.c;
		let name = '';
		if (eoi(input)) throw new RegError(REG_EBRACK);
		for (let i = 0; ; ++i) {
			if (i >= BRACKET_NAME_BUF_SIZE) throw new RegError(REG_EBRACK);
			// Class names keep their case under RE_ICASE (fetch_byte_case);
			// collating and equivalence names are translated.
			const ch = token.type === OP_OPEN_CHAR_CLASS ? input.raw.charCodeAt(input.cur) : input.mbs.charCodeAt(input.cur);
			input.cur++;
			if (eoi(input)) throw new RegError(REG_EBRACK);
			if (ch === delim && peekByte(input, 0) === 0x5d) break;
			name += String.fromCharCode(ch);
		}
		input.cur += 1;
		const type = token.type === OP_OPEN_COLL_ELEM ? COLL_SYM : token.type === OP_OPEN_EQUIV_CLASS ? EQUIV_CLASS : CHAR_CLASS;
		return { type, ch: 0, name };
	}

	const tree = parse();
	return { tree, re_nsub };
}

// bracket_elem_type, without MB_CHAR (single byte locale only).
const SB_CHAR = 0, COLL_SYM = 2, EQUIV_CLASS = 3, CHAR_CLASS = 4;
interface BracketElem { type: number; ch: number; name: string }

// The RegExp source for a 256-entry byte set: a positive class of \xHH
// ranges, so it can never match the U+0100 sentinel. An empty set is "[]",
// which matches nothing, as an empty glibc bitset does.
function emitSet(bits: Uint8Array): string {
	let out = '';
	for (let i = 0; i < SBC_MAX;) {
		if (!bits[i]) { i++; continue; }
		let j = i;
		while (j + 1 < SBC_MAX && bits[j + 1]) j++;
		out += j === i ? hex(i) : j === i + 1 ? hex(i) + hex(j) : `${hex(i)}-${hex(j)}`;
		i = j + 1;
	}
	return `[${out}]`;
}
const hex = (c: number): string => '\\x' + c.toString(16).padStart(2, '0');

const SENTINEL = '\u0100';

function emit(root: Node | null): string {
	// Groups that some back reference names get a marker (see the backref case in emit).
	const referenced = new Set<number>();
	const scan = (n: Node | null): void => {
		if (!n) return;
		switch (n.t) {
		case 'backref': referenced.add(n.idx); break;
		case 'cat': case 'alt': scan(n.l); scan(n.r); break;
		case 'subexp': scan(n.body); break;
		case 'dup': scan(n.body); break;
		}
	};
	scan(root);
	let groups = 0;
	const jsGroup = new Map<number, number>();
	const marker = new Map<number, number>();

	const go = (n: Node | null): string => {
		if (!n) return '';
		switch (n.t) {
		case 'char': return hex(n.c);
		case 'set': return emitSet(n.bits);
		case 'anchor':
			switch (n.ctx) {
			// newline_anchor is 1 after re_compile_pattern, so '^' and '$'
			// also match next to a newline inside the name.
			case LINE_FIRST: return '(?<![^\\n])';
			case LINE_LAST: return `(?=[\\n${SENTINEL}])`;
			case BUF_FIRST: return '^';
			case BUF_LAST: return `(?=${SENTINEL})`;
			// RegExp \w without the 'u' flag is [A-Za-z0-9_], the C locale
			// word characters, so \b and \B agree with glibc's contexts.
			case WORD_FIRST: return '\\b(?=\\w)';
			case WORD_LAST: return '\\b(?<=\\w)';
			case WORD_DELIM: return '\\b';
			case NOT_WORD_DELIM: return '\\B';
			}
			throw new Error('regcomp: anchor');
		case 'backref': {
			const g = jsGroup.get(n.idx);
			// The group was dropped by "{0}": glibc never matches the
			// reference.
			if (g === undefined) return '[]';
			// A RegExp back reference to a group that did not take part
			// matches the empty string; glibc fails. The marker captures the
			// sentinel only when the group took part, and while it is unset
			// "\m" is empty, so the lookahead below finds a single sentinel
			// and rejects the reference.
			return `(?:(?![^]*\\${marker.get(n.idx)}${SENTINEL})\\${g})`;
		}
		case 'cat': return go(n.l) + go(n.r);
		case 'alt': return `(?:${go(n.l)}|${go(n.r)})`;
		case 'subexp': {
			const g = ++groups;
			const body = go(n.body);
			jsGroup.set(n.idx, g);
			if (!referenced.has(n.idx)) return `(${body})`;
			const m = ++groups;
			marker.set(n.idx, m);
			return `(${body}(?=[^]*(${SENTINEL})))`;
		}
		case 'dup': {
			const q = n.max === -1 ? (n.min === 0 ? '*' : n.min === 1 ? '+' : `{${n.min},}`)
				: n.min === 0 && n.max === 1 ? '?' : n.min === n.max ? `{${n.min}}` : `{${n.min},${n.max}}`;
			return `(?:${go(n.body)})${q}`;
		}
		}
	};
	return go(root);
}

// A back reference to a group inside a repetition needs POSIX capture
// rules that RegExp lacks: glibc keeps a group's text from an earlier
// iteration when a later one skips the group ("\(\(a\)\|b\)*\2" matches
// "aba"), and lets a final empty iteration set it to "" ("\(a*\)*b\1"
// matches "ab"), while RegExp clears captures at every iteration and
// refuses empty ones. Such patterns run on treeMatch instead.
function backrefInLoop(root: Node | null): boolean {
	const referenced = new Set<number>();
	const looped = new Set<number>();
	const scan = (n: Node | null, inLoop: boolean): void => {
		if (!n) return;
		switch (n.t) {
		case 'backref': referenced.add(n.idx); break;
		case 'cat': case 'alt': scan(n.l, inLoop); scan(n.r, inLoop); break;
		case 'subexp': if (inLoop) looped.add(n.idx); scan(n.body, inLoop); break;
		case 'dup': scan(n.body, true); break;
		}
	};
	scan(root, false);
	for (const idx of referenced) if (looped.has(idx)) return true;
	return false;
}

const isWord = (c: number): boolean => isalnum(c) || c === 0x5f;

// Whether the zero-width assertion CTX holds at offset I of S, by glibc's
// contexts: newline_anchor is set, and both ends of the buffer count as
// non-word characters.
function anchorAt(ctx: number, s: Bytes, i: number): boolean {
	const n = s.length;
	const word = (j: number): boolean => j >= 0 && j < n && isWord(s.charCodeAt(j));
	switch (ctx) {
	case LINE_FIRST: return i === 0 || s.charCodeAt(i - 1) === 0x0a;
	case LINE_LAST: return i === n || s.charCodeAt(i) === 0x0a;
	case BUF_FIRST: return i === 0;
	case BUF_LAST: return i === n;
	case WORD_FIRST: return !word(i - 1) && word(i);
	case WORD_LAST: return word(i - 1) && !word(i);
	case WORD_DELIM: return word(i - 1) !== word(i);
	case NOT_WORD_DELIM: return word(i - 1) === word(i);
	case EPSILON: return true;
	}
	return false;
}

// A backtracking matcher over the parse tree for the patterns backrefInLoop
// selects: it reports whether some parse covers all of S, where a back
// reference matches the text its group captured most recently along that
// parse and fails while the group is unset. That agrees with glibc for
// groups under *, ? and \{0,1\}, and under +, \{m\} and \{m,\} when the group
// cannot match the empty string. Not with the copies glibc makes for other
// intervals and for a nullable group under + (2026-12-01, glibc 2.41):
// - \{m,n\} with n >= m + 2 nests optional copies, and glibc fails when an
//   inner copy is skipped after an outer one was taken: "\(a\)\{0,2\}\1"
//   matches "aaa" but not "aa"; "\(a\)\{1,3\}\1" misses "aaa".
// - A group that can match "" fails once a second copy takes part:
//   "\(a*\)\{2\}\1" matches nothing, "\(a*\)\+\1" misses "a" and "aaa".
// Both look like glibc bugs; reproducing them would mean porting regexec.c.
function treeMatch(root: Node | null, s: Bytes): boolean {
	const n = s.length;
	type Caps = readonly ([number, number] | undefined)[];
	type K = (i: number, caps: Caps) => boolean;
	const anchor = (ctx: number, i: number): boolean => anchorAt(ctx, s, i);
	const one = (node: Node, c: number): boolean => node.t === 'char' ? node.c === c : node.t === 'set' && node.bits[c] === 1;
	const m = (node: Node | null, i: number, caps: Caps, k: K): boolean => {
		if (!node) return k(i, caps);
		switch (node.t) {
		case 'char': case 'set': return i < n && one(node, s.charCodeAt(i)) && k(i + 1, caps);
		case 'anchor': return anchor(node.ctx, i) && k(i, caps);
		case 'backref': {
			const cap = caps[node.idx];
			if (!cap) return false;
			const len = cap[1] - cap[0];
			return s.startsWith(s.slice(cap[0], cap[1]), i) && k(i + len, caps);
		}
		case 'cat': return m(node.l, i, caps, (j, c) => m(node.r, j, c, k));
		case 'alt': return m(node.l, i, caps, k) || m(node.r, i, caps, k);
		case 'subexp': return m(node.body, i, caps, (j, c) => {
			const next = c.slice();
			next[node.idx] = [i, j];
			return k(j, next);
		});
		case 'dup': {
			const { body, min, max } = node;
			// Single byte bodies (".*", "[a-z]+") loop without recursion, so
			// long paths do not exhaust the stack.
			if (body.t === 'char' || body.t === 'set') {
				let run = 0;
				while (i + run < n && (max === -1 || run < max) && one(body, s.charCodeAt(i + run))) run++;
				for (let r = run; r >= min; r--) if (k(i + r, caps)) return true;
				return false;
			}
			const rec = (count: number, j: number, c: Caps): boolean => {
				if (count >= min && k(j, c)) return true;
				if (max !== -1 && count >= max) return false;
				// One empty iteration may still set captures; more would
				// repeat it, so an empty iteration ends the loop once MIN is
				// reached.
				return m(body, j, c, (p, c2) => p === j && count + 1 >= min ? k(p, c2) : rec(count + 1, p, c2));
			};
			return rec(0, i, caps);
		}
		}
	};
	return m(root, 0, [], i => i === n);
}

// A Thompson NFA over the parse tree, simulated one byte at a time like
// glibc's DFA, for patterns without back references whose RegExp could
// backtrack for minutes on one long path ("\(a*\)*b", ".*x.*x.*x.*y").
// Captures do not matter without back references, so subexpressions are
// plain concatenation here.
const NFA_BYTE = 0, NFA_SPLIT = 1, NFA_ASSERT = 2, NFA_MATCH = 3;
// glibc expands "<re>{n,m}" into copies as well; past this many states the
// RegExp, which counts instead of copying, is the better engine.
const NFA_MAX_STATES = 1 << 20;

// seen and stamp persist across nfaMatch calls so that matching a path
// allocates nothing proportional to the NFA.
interface Nfa {
	op: number[]; bits: (Uint8Array | null)[]; ctx: number[]; out: number[]; out1: number[]; start: number;
	seen: Int32Array; stamp: number;
}

function buildNfa(root: Node | null): Nfa | null {
	const nfa: Nfa = { op: [], bits: [], ctx: [], out: [], out1: [], start: 0, seen: new Int32Array(0), stamp: 0 };
	// A fragment's dangling exits, each a state number times 2 plus 1 when
	// the exit is out1.
	interface Frag { start: number; outs: number[] }
	const state = (op: number, bits: Uint8Array | null, ctx: number): number => {
		if (nfa.op.length >= NFA_MAX_STATES) throw new RangeError('nfa');
		nfa.op.push(op); nfa.bits.push(bits); nfa.ctx.push(ctx); nfa.out.push(-1); nfa.out1.push(-1);
		return nfa.op.length - 1;
	};
	const patch = (outs: number[], to: number): void => {
		for (const o of outs) (o & 1 ? nfa.out1 : nfa.out)[o >> 1] = to;
	};
	const eps = (): Frag => { const st = state(NFA_ASSERT, null, EPSILON); return { start: st, outs: [st * 2] }; };
	const cat = (a: Frag, b: Frag): Frag => { patch(a.outs, b.start); return { start: a.start, outs: b.outs }; };
	const build = (n: Node | null): Frag => {
		if (!n) return eps();
		switch (n.t) {
		case 'char': { const bits = new Uint8Array(SBC_MAX); bits[n.c] = 1; const st = state(NFA_BYTE, bits, 0); return { start: st, outs: [st * 2] }; }
		case 'set': { const st = state(NFA_BYTE, n.bits, 0); return { start: st, outs: [st * 2] }; }
		case 'anchor': { const st = state(NFA_ASSERT, null, n.ctx); return { start: st, outs: [st * 2] }; }
		case 'cat': return cat(build(n.l), build(n.r));
		case 'alt': {
			const l = build(n.l), r = build(n.r);
			const st = state(NFA_SPLIT, null, 0);
			nfa.out[st] = l.start; nfa.out1[st] = r.start;
			return { start: st, outs: [...l.outs, ...r.outs] };
		}
		case 'subexp': return build(n.body);
		case 'dup': {
			let f = eps();
			for (let i = 0; i < n.min; i++) f = cat(f, build(n.body));
			if (n.max === -1) {
				const b = build(n.body);
				const st = state(NFA_SPLIT, null, 0);
				nfa.out[st] = b.start;
				patch(b.outs, st);
				return cat(f, { start: st, outs: [st * 2 + 1] });
			}
			for (let i = n.min; i < n.max; i++) {
				const b = build(n.body);
				const st = state(NFA_SPLIT, null, 0);
				nfa.out[st] = b.start;
				f = cat(f, { start: st, outs: [...b.outs, st * 2 + 1] });
			}
			return f;
		}
		case 'backref': throw new Error('regcomp: back reference in the NFA');
		}
	};
	try {
		const f = build(root);
		const m = state(NFA_MATCH, null, 0);
		patch(f.outs, m);
		nfa.start = f.start;
		nfa.seen = new Int32Array(nfa.op.length);
	} catch (e) {
		if (e instanceof RangeError) return null;
		throw e;
	}
	return nfa;
}

function nfaMatch(nfa: Nfa, s: Bytes): boolean {
	const n = s.length;
	const seen = nfa.seen;
	let list: number[] = [], next: number[] = [];
	// The epsilon closure of ST at offset I, which is also where the
	// assertions are checked. SEEN holds a fresh stamp per offset, so loops
	// that can match the empty string end.
	const add = (into: number[], st: number, i: number, stamp: number): void => {
		const stack = [st];
		while (stack.length) {
			const x = stack.pop() as number;
			if (seen[x] === stamp) continue;
			seen[x] = stamp;
			switch (nfa.op[x]) {
			case NFA_SPLIT: stack.push(nfa.out1[x], nfa.out[x]); break;
			case NFA_ASSERT: if (anchorAt(nfa.ctx[x], s, i)) stack.push(nfa.out[x]); break;
			default: into.push(x);
			}
		}
	};
	const fresh = (): number => {
		if (nfa.stamp === 0x7fffffff) { seen.fill(0); nfa.stamp = 0; }
		return ++nfa.stamp;
	};
	add(list, nfa.start, 0, fresh());
	for (let i = 0; i < n && list.length; i++) {
		const c = s.charCodeAt(i);
		const stamp = fresh();
		next.length = 0;
		for (const x of list) if (nfa.op[x] === NFA_BYTE && (nfa.bits[x] as Uint8Array)[c]) add(next, nfa.out[x], i + 1, stamp);
		[list, next] = [next, list];
	}
	return list.some(x => nfa.op[x] === NFA_MATCH);
}

// Patterns the RegExp backtracks through quickly: no back references, at
// most two loops that can repeat more than once, and each such loop over a
// single byte (".*", "[^/]*", "x\{2,5\}"). Everything else without back
// references runs on the NFA.
function regexpIsSafe(root: Node | null): boolean {
	let loops = 0, safe = true;
	const scan = (n: Node | null): void => {
		if (!n || !safe) return;
		switch (n.t) {
		case 'backref': safe = false; break;
		case 'cat': case 'alt': scan(n.l); scan(n.r); break;
		case 'subexp': scan(n.body); break;
		case 'dup':
			if (n.max === -1 || n.max > 1) {
				loops++;
				if (n.body.t !== 'char' && n.body.t !== 'set') safe = false;
			}
			scan(n.body);
			break;
		}
	};
	scan(root);
	return safe && loops <= 2;
}

const hasBackref = (n: Node | null): boolean => !!n && (n.t === 'backref'
	|| ((n.t === 'cat' || n.t === 'alt') && (hasBackref(n.l) || hasBackref(n.r)))
	|| ((n.t === 'subexp' || n.t === 'dup') && hasBackref(n.body)));

export interface CompiledRegex {
	// The syntax bits the pattern was compiled with.
	syntax: number;
	// Number of parenthesized subexpressions (re_nsub).
	re_nsub: number;
	// Which matcher matchWhole runs: the RegExp, the NFA (no back
	// references, but loops a RegExp could backtrack through for too long)
	// or the tree matcher (a back reference to a group inside a repetition).
	engine: 'regexp' | 'nfa' | 'tree';
	// The RegExp built from the parse tree, null for the tree engine. It
	// expects the subject upper-cased (ASCII only) under RE_ICASE and
	// followed by U+0100.
	regexp: RegExp | null;
	// pred_regex: re_match (re, s, len, 0, NULL) == len.
	matchWhole(s: Bytes): boolean;
}

// re_compile_pattern: SYNTAX is what find passes to re_set_syntax and stores
// in re->syntax. Returns glibc's message for a pattern it rejects.
export function re_compile_pattern(pattern: Bytes, syntax: number): { error: string } | { re: CompiledRegex } {
	let parsed: { tree: Node | null; re_nsub: number };
	try {
		parsed = compile(pattern, syntax);
	} catch (e) {
		if (e instanceof RegError) return { error: e.message };
		throw e;
	}
	const { tree } = parsed;
	const icase = (syntax & RE_ICASE) !== 0;
	const subject = (s: Bytes): Bytes => icase ? toupper(s) : s;
	const base = { syntax, re_nsub: parsed.re_nsub };
	if (backrefInLoop(tree)) return { re: { ...base, engine: 'tree', regexp: null, matchWhole: (s: Bytes) => treeMatch(tree, subject(s)) } };
	const regexp = new RegExp(`^(?:${emit(tree)})${SENTINEL}$`);
	const nfa = hasBackref(tree) || regexpIsSafe(tree) ? null : buildNfa(tree);
	if (nfa) return { re: { ...base, engine: 'nfa', regexp, matchWhole: (s: Bytes) => nfaMatch(nfa, subject(s)) } };
	return { re: { ...base, engine: 'regexp', regexp, matchWhole: (s: Bytes) => regexp.test(subject(s) + SENTINEL) } };
}

// Every engine that applies to PATTERN, for the tests to check each one
// against GNU find: regexp is null where its capture rules differ from
// glibc's (a back reference inside a loop), nfa is null with back
// references, tree always applies.
export function compile_engines(pattern: Bytes, syntax: number): { error: string } | Record<'regexp' | 'nfa' | 'tree', ((s: Bytes) => boolean) | null> {
	let tree: Node | null;
	try {
		tree = compile(pattern, syntax).tree;
	} catch (e) {
		if (e instanceof RegError) return { error: e.message };
		throw e;
	}
	const subject = (s: Bytes): Bytes => syntax & RE_ICASE ? toupper(s) : s;
	const regexp = backrefInLoop(tree) ? null : new RegExp(`^(?:${emit(tree)})${SENTINEL}$`);
	const nfa = hasBackref(tree) ? null : buildNfa(tree);
	return {
		regexp: regexp && ((s: Bytes) => regexp.test(subject(s) + SENTINEL)),
		nfa: nfa && ((s: Bytes) => nfaMatch(nfa, subject(s))),
		tree: (s: Bytes) => treeMatch(tree, subject(s)),
	};
}
