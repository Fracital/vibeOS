// musl src/regex/regcomp.c (MIT), as busybox.wasm links it.
// Also src/regex/regexec.c, tre.h and regerror.c (MIT). TRE is
// Copyright (c) 2001-2009 Ville Laurikari <vl@iki.fi>; the musl changes
// are Copyright (c) Rich Felker et al.
// Ported function by function in source order. BusyBox never calls
// setlocale (), so mbtowc () runs in musl's C locale: a byte >= 0x80 is one
// character, CODEUNIT (0xdf00 | byte), and never an error. Strings are byte
// strings, one char per byte; a NUL char or the end of the string ends the
// C string. tre-mem.c is the JS heap: its only behavior of its own is
// REG_ESPACE when malloc fails, which the wasm build reaches only on memory
// exhaustion. The explicit limits that do give REG_ESPACE (the 1024000
// item compile stack, 1 << 15 bracket literals, 64 negated classes, the
// SIZE_MAX checks of the parallel matcher) are kept.
import { qsort } from './qsort.ts';
import { towlower, towupper } from './towctrans.ts';

export const REG_EXTENDED = 1, REG_ICASE = 2, REG_NEWLINE = 4, REG_NOSUB = 8;
export const REG_NOTBOL = 1, REG_NOTEOL = 2;
export const REG_OK = 0, REG_NOMATCH = 1, REG_BADPAT = 2, REG_ECOLLATE = 3, REG_ECTYPE = 4;
export const REG_EESCAPE = 5, REG_ESUBREG = 6, REG_EBRACK = 7, REG_EPAREN = 8, REG_EBRACE = 9;
export const REG_BADBR = 10, REG_ERANGE = 11, REG_ESPACE = 12, REG_BADRPT = 13;

export interface Regex {
	re_nsub: number;
	__opaque?: Tnfa | null;
}

export interface Regmatch {
	rm_so: number;
	rm_eo: number;
}

const TRE_CHAR_MAX = 0x10ffff;
const CHARCLASS_NAME_MAX = 14;
const RE_DUP_MAX = 255;

// the byte at I of a C string, 0 past its end
const at = (s: string, i: number): number => (i >= 0 && i < s.length ? s.charCodeAt(i) & 0xff : 0);

// mbtowc () in the C locale: the character and its length (0 for NUL)
let mb_wc = 0;
function mbtowc(s: string, i: number): number {
	const b = at(s, i);
	if (b < 0x80) {
		mb_wc = b;
		return b ? 1 : 0;
	}
	mb_wc = 0xdf00 | b;
	return 1;
}

const isdigit = (c: number): boolean => c - 48 >= 0 && c - 48 < 10;

// wctype () of musl's src/ctype/iswctype.c
const WCTYPE_NAMES = ['alnum', 'alpha', 'blank', 'cntrl', 'digit', 'graph', 'lower', 'print', 'punct', 'space', 'upper', 'xdigit'];
function wctype(s: string): number {
	const i = WCTYPE_NAMES.indexOf(s);
	return i < 0 ? 0 : i + 1;
}

const iswupper = (c: number): boolean => towlower(c) !== c;
const iswlower = (c: number): boolean => towupper(c) !== c;

// iswctype (): exact for ASCII. Only characters of the subject string
// (and their towlower/towupper, which stay in the same set) reach it, so
// the other values are the C locale's CODEUNIT 0xdf80-0xdfff, surrogates
// that musl puts in no class (checked against emscripten's musl);
// lower and upper go through the case tables anyway.
function iswctype(c: number, type: number): boolean {
	if (type === 7) return iswlower(c);
	if (type === 11) return iswupper(c);
	if (c >= 0x80) return false;
	const digit = c >= 48 && c <= 57;
	const alpha = (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
	switch (type) {
		case 1: return alpha || digit;
		case 2: return alpha;
		case 3: return c === 32 || c === 9;
		case 4: return c < 32 || c === 127;
		case 5: return digit;
		case 6: return c > 32 && c < 127;
		case 8: return c >= 32 && c < 127;
		case 9: return c > 32 && c < 127 && !alpha && !digit;
		case 10: return c === 32 || (c >= 9 && c <= 13);
		case 12: return digit || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
	}
	return false;
}
const iswalnum = (c: number): boolean => iswctype(c, 1);

// Assertions.
const ASSERT_AT_BOL = 1, ASSERT_AT_EOL = 2, ASSERT_CHAR_CLASS = 4, ASSERT_CHAR_CLASS_NEG = 8;
const ASSERT_AT_BOW = 16, ASSERT_AT_EOW = 32, ASSERT_AT_WB = 64, ASSERT_AT_WB_NEG = 128;
const ASSERT_BACKREF = 256;

const TRE_TAG_MINIMIZE = 0, TRE_TAG_MAXIMIZE = 1;

// TNFA transition; `state` is an index into tnfa.transitions, -1 for NULL
class Trans {
	code_min = 0;
	code_max = 0;
	state = -1;
	state_id = 0;
	tags: number[] | null = null;
	assertions = 0;
	// the union of class and backref
	u = 0;
	neg_classes: number[] | null = null;
}

interface SubmatchData {
	so_tag: number;
	eo_tag: number;
	parents: number[] | null;
}

export interface Tnfa {
	transitions: Trans[];
	num_transitions: number;
	initial: Trans[];
	final: number;
	submatch_data: SubmatchData[] | null;
	num_submatches: number;
	tag_directions: number[] | null;
	minimal_tags: number[] | null;
	num_tags: number;
	num_minimals: number;
	end_tag: number;
	num_states: number;
	cflags: number;
	have_backrefs: number;
}

// from tre-compile.h
interface PosAndTags {
	position: number;
	code_min: number;
	code_max: number;
	tags: number[] | null;
	assertions: number;
	class: number;
	neg_classes: number[] | null;
	backref: number;
}

const newPos = (): PosAndTags => ({ position: 0, code_min: 0, code_max: 0, tags: null, assertions: 0, class: 0, neg_classes: null, backref: 0 });

// from tre-ast.c and tre-ast.h
const LITERAL = 0, CATENATION = 1, ITERATION = 2, UNION = 3;
const EMPTY = -1, ASSERTION = -2, TAG = -3, BACKREF = -4;

interface Literal {
	code_min: number;
	code_max: number;
	position: number;
	class: number;
	neg_classes: number[] | null;
}
interface Catenation {
	left: Node | null;
	right: Node | null;
}
interface Iteration {
	arg: Node;
	min: number;
	max: number;
	minimal: number;
}
type Union = Catenation;

interface Node {
	type: number;
	obj: Literal | Catenation | Iteration;
	nullable: number;
	submatch_id: number;
	num_submatches: number;
	num_tags: number;
	firstpos: PosAndTags[] | null;
	lastpos: PosAndTags[] | null;
}

const IS_SPECIAL = (x: Literal): boolean => x.code_min < 0;
const IS_TAG = (x: Literal): boolean => x.code_min === TAG;
const IS_BACKREF = (x: Literal): boolean => x.code_min === BACKREF;

const lit_ = (n: Node): Literal => n.obj as Literal;
const cat_ = (n: Node): Catenation => n.obj as Catenation;
const iter_ = (n: Node): Iteration => n.obj as Iteration;

function tre_ast_new_node(type: number, obj: Literal | Catenation | Iteration): Node {
	return { type, obj, nullable: -1, submatch_id: -1, num_submatches: 0, num_tags: 0, firstpos: null, lastpos: null };
}

const newLit = (): Literal => ({ code_min: 0, code_max: 0, position: 0, class: 0, neg_classes: null });

function tre_ast_new_literal(code_min: number, code_max: number, position: number): Node {
	const lit = newLit();
	const node = tre_ast_new_node(LITERAL, lit);
	lit.code_min = code_min;
	lit.code_max = code_max;
	lit.position = position;
	return node;
}

function tre_ast_new_iter(arg: Node, min: number, max: number, minimal: number): Node {
	const iter: Iteration = { arg, min, max, minimal };
	const node = tre_ast_new_node(ITERATION, iter);
	node.num_submatches = arg.num_submatches;
	return node;
}

function tre_ast_new_union(left: Node | null, right: Node): Node {
	if (!left) return right;
	const node = tre_ast_new_node(UNION, { left, right });
	node.num_submatches = left.num_submatches + right.num_submatches;
	return node;
}

function tre_ast_new_catenation(left: Node | null, right: Node): Node {
	if (!left) return right;
	const node = tre_ast_new_node(CATENATION, { left, right });
	node.num_submatches = left.num_submatches + right.num_submatches;
	return node;
}

// from tre-stack.c: realloc () grows it by `increment' up to `max_size'
// items, so a push fails exactly when max_size items are on it
type StackItem = unknown;
class Stack {
	ptr = 0;
	stack: StackItem[] = [];
	max_size: number;
	constructor(max_size: number) {
		this.max_size = max_size;
	}
}

function tre_stack_push(s: Stack, value: StackItem): number {
	if (s.ptr >= s.max_size) return REG_ESPACE;
	s.stack[s.ptr++] = value;
	return REG_OK;
}
const tre_stack_pop_int = (s: Stack): number => s.stack[--s.ptr] as number;
const tre_stack_pop_voidptr = <T>(s: Stack): T => s.stack[--s.ptr] as T;

// from tre-parse.c. Positions in the pattern are indices; `str' is the
// string they index (the pattern, or a \w style macro expansion).
interface ParseCtx {
	stack: Stack;
	n: Node | null;
	s: number;
	pattern: string;
	start: number;
	submatch_id: number;
	position: number;
	max_backref: number;
	cflags: number;
}

const tre_macros: [number, string][] = [
	[116, '\t'], [110, '\n'], [114, '\r'],
	[102, '\f'], [97, '\x07'], [101, '\x1b'],
	[119, '[[:alnum:]_]'], [87, '[^[:alnum:]_]'], [115, '[[:space:]]'],
	[83, '[^[:space:]]'], [100, '[[:digit:]]'], [68, '[^[:digit:]]'],
];

function tre_expand_macro(c: number): string | null {
	for (const m of tre_macros) if (m[0] === c) return m[1];
	return null;
}

const tre_compare_lit = (la: Literal, lb: Literal): number => la.code_min - lb.code_min;

interface Literals {
	a: Literal[];
	len: number;
	cap: number;
}

function tre_new_lit(p: Literals): Literal | null {
	if (p.len >= p.cap) {
		if (p.cap >= 1 << 15) return null;
		p.cap *= 2;
	}
	const a = newLit();
	p.a[p.len++] = a;
	return a;
}

function add_icase_literals(ls: Literals, min: number, max: number): number {
	let b, e, c;
	for (c = min; c <= max;) {
		// islower (c) and isupper (c) are exclusive and toupper (c) != c if
		// islower (c); multiple opposite case characters are not supported
		if (iswlower(c)) {
			b = e = towupper(c);
			for (c++, e++; c <= max; c++, e++) if (towupper(c) !== e) break;
		} else if (iswupper(c)) {
			b = e = towlower(c);
			for (c++, e++; c <= max; c++, e++) if (towlower(c) !== e) break;
		} else {
			c++;
			continue;
		}
		const lit = tre_new_lit(ls);
		if (!lit) return -1;
		lit.code_min = b;
		lit.code_max = e - 1;
		lit.position = -1;
	}
	return 0;
}

// Maximum number of character classes in a negated bracket expression.
const MAX_NEG_CLASSES = 64;

interface Neg {
	negate: boolean;
	len: number;
	a: number[];
}

function parse_bracket_terms(ctx: ParseCtx, str: string, s: number, ls: Literals, neg: Neg): number {
	const start = s;
	let cls, min, max, len;
	for (;;) {
		cls = 0;
		len = mbtowc(str, s);
		if (len <= 0) return at(str, s) ? REG_BADPAT : REG_EBRACK;
		if (at(str, s) === 93 && s !== start) {
			ctx.s = s + 1;
			return REG_OK;
		}
		// extension: [a-z--@] is accepted as [a-z]|[--@]
		if (at(str, s) === 45 && s !== start && at(str, s + 1) !== 93 &&
			(at(str, s + 1) !== 45 || at(str, s + 2) === 93))
			return REG_ERANGE;
		// collating symbols and equivalence classes are not supported
		if (at(str, s) === 91 && (at(str, s + 1) === 46 || at(str, s + 1) === 61)) return REG_ECOLLATE;
		if (at(str, s) === 91 && at(str, s + 1) === 58) {
			s += 2;
			for (len = 0; len < CHARCLASS_NAME_MAX && at(str, s + len); len++) {
				if (at(str, s + len) === 58) {
					cls = wctype(str.slice(s, s + len));
					break;
				}
			}
			if (!cls || at(str, s + len + 1) !== 93) return REG_ECTYPE;
			min = 0;
			max = TRE_CHAR_MAX;
			s += len + 2;
		} else {
			min = max = mb_wc;
			s += len;
			if (at(str, s) === 45 && at(str, s + 1) !== 93) {
				s++;
				len = mbtowc(str, s);
				max = mb_wc;
				// XXX - Should use collation order instead of encoding values
				if (len <= 0 || min > max) return REG_ERANGE;
				s += len;
			}
		}

		if (cls && neg.negate) {
			if (neg.len >= MAX_NEG_CLASSES) return REG_ESPACE;
			neg.a[neg.len++] = cls;
		} else {
			const lit = tre_new_lit(ls);
			if (!lit) return REG_ESPACE;
			lit.code_min = min;
			lit.code_max = max;
			lit.class = cls;
			lit.position = -1;
			// REG_ICASE adds the opposite-case code points; negation then
			// happens after the case folding
			if (ctx.cflags & REG_ICASE && !cls)
				if (add_icase_literals(ls, min, max)) return REG_ESPACE;
		}
	}
}

function parse_bracket(ctx: ParseCtx, str: string, s: number): number {
	let min, max, negmax, negmin;
	let node: Node | null = null;
	let nc: number[] | null = null;
	let lit: Literal | null;
	const ls: Literals = { a: [], len: 0, cap: 32 };
	const neg: Neg = { negate: at(str, s) === 94, len: 0, a: [] };
	let err;
	if (neg.negate) s++;

	done: {
		err = parse_bracket_terms(ctx, str, s, ls, neg);
		if (err !== REG_OK) break done;

		if (neg.negate) {
			// with REG_NEWLINE, no non-matching list matches a newline
			if (ctx.cflags & REG_NEWLINE) {
				lit = tre_new_lit(ls);
				if (!lit) {
					err = REG_ESPACE;
					break done;
				}
				lit.code_min = 10;
				lit.code_max = 10;
				lit.position = -1;
			}
			// Sort the array if we need to negate it.
			const sorted = ls.a.slice(0, ls.len);
			qsort(sorted, ls.len, tre_compare_lit);
			for (let i = 0; i < ls.len; i++) ls.a[i] = sorted[i];
			// extra lit for the last negated range
			lit = tre_new_lit(ls);
			if (!lit) {
				err = REG_ESPACE;
				break done;
			}
			lit.code_min = TRE_CHAR_MAX + 1;
			lit.code_max = TRE_CHAR_MAX + 1;
			lit.position = -1;
			// negated classes
			if (neg.len) {
				nc = neg.a.slice(0, neg.len);
				nc.push(0);
			}
		}

		// Build a union of the items in the array, negated if necessary.
		negmax = negmin = 0;
		for (let i = 0; i < ls.len; i++) {
			lit = ls.a[i];
			min = lit.code_min;
			max = lit.code_max;
			if (neg.negate) {
				if (min <= negmin) {
					// Overlap.
					negmin = Math.max(max + 1, negmin);
					continue;
				}
				negmax = min - 1;
				lit.code_min = negmin;
				lit.code_max = negmax;
				negmin = max + 1;
			}
			lit.position = ctx.position;
			lit.neg_classes = nc;
			const n = tre_ast_new_node(LITERAL, lit);
			node = tre_ast_new_union(node, n);
		}
	}
	ctx.position++;
	ctx.n = node;
	return err;
}

const dupOut = { n: 0 };
function parse_dup_count(str: string, s: number): number {
	dupOut.n = -1;
	if (!isdigit(at(str, s))) return s;
	dupOut.n = 0;
	for (;;) {
		dupOut.n = 10 * dupOut.n + (at(str, s) - 48);
		s++;
		if (!isdigit(at(str, s)) || dupOut.n > RE_DUP_MAX) break;
	}
	return s;
}

// the index after the interval, or -1 (C's NULL)
function parse_dup(str: string, s: number, ere: number, out: { min: number; max: number }): number {
	let min, max;
	s = parse_dup_count(str, s);
	min = dupOut.n;
	if (at(str, s) === 44) {
		s = parse_dup_count(str, s + 1);
		max = dupOut.n;
	} else {
		max = min;
	}
	if ((max < min && max >= 0) || max > RE_DUP_MAX || min > RE_DUP_MAX || min < 0) return -1;
	if (!ere && at(str, s++) !== 92) return -1;
	if (at(str, s++) !== 125) return -1;
	out.min = min;
	out.max = max;
	return s;
}

function hexval(c: number): number {
	if (c - 48 >= 0 && c - 48 < 10) return c - 48;
	c |= 32;
	if (c - 97 >= 0 && c - 97 < 6) return c - 97 + 10;
	return -1;
}

function marksub(ctx: ParseCtx, node: Node, subid: number): number {
	if (node.submatch_id >= 0) {
		let n = tre_ast_new_literal(EMPTY, -1, -1);
		n = tre_ast_new_catenation(n, node);
		n.num_submatches = node.num_submatches;
		node = n;
	}
	node.submatch_id = subid;
	node.num_submatches++;
	ctx.n = node;
	return REG_OK;
}

function parse_atom(ctx: ParseCtx, str: string, s: number): number {
	const ere = ctx.cflags & REG_EXTENDED;
	let len, node: Node;
	let c = at(str, s);
	literal: {
		switch (c) {
			case 91: // '['
				return parse_bracket(ctx, str, s + 1);
			case 92: { // '\\'
				const p = tre_expand_macro(at(str, s + 1));
				if (p != null) {
					// assume \X expansion is a single atom
					const err = parse_atom(ctx, p, 0);
					ctx.s = s + 2;
					return err;
				}
				// extensions: \b, \B, \<, \>, \xHH \x{HHHH}
				c = at(str, ++s);
				switch (c) {
					case 0:
						return REG_EESCAPE;
					case 98: // 'b'
						node = tre_ast_new_literal(ASSERTION, ASSERT_AT_WB, -1);
						break;
					case 66: // 'B'
						node = tre_ast_new_literal(ASSERTION, ASSERT_AT_WB_NEG, -1);
						break;
					case 60: // '<'
						node = tre_ast_new_literal(ASSERTION, ASSERT_AT_BOW, -1);
						break;
					case 62: // '>'
						node = tre_ast_new_literal(ASSERTION, ASSERT_AT_EOW, -1);
						break;
					case 120: { // 'x'
						s++;
						let i, v = 0;
						len = 2;
						if (at(str, s) === 123) {
							len = 8;
							s++;
						}
						for (i = 0; i < len && v < 0x110000; i++) {
							const h = hexval(at(str, s + i));
							if (h < 0) break;
							v = 16 * v + h;
						}
						s += i;
						if (len === 8) {
							if (at(str, s) !== 125) return REG_EBRACE;
							s++;
						}
						node = tre_ast_new_literal(v, v, ctx.position++);
						s--;
						break;
					}
					default: {
						let fall = c === 123 || c === 43 || c === 63 || c === 124;
						if (c === 123 || c === 43 || c === 63) {
							// extension: \+, \? are repetitions in BRE;
							// reject repetitions after an empty expression
							if (!ere) return REG_BADRPT;
						}
						if (fall) {
							// extension: \| is alternation in BRE
							if (!ere) {
								node = tre_ast_new_literal(EMPTY, -1, -1);
								s--;
								ctx.n = node;
								ctx.s = s;
								return REG_OK;
							}
						}
						fall = false;
						if (!ere && (c - 49) >>> 0 < 9) {
							// back reference
							const val = c - 48;
							node = tre_ast_new_literal(BACKREF, val, ctx.position++);
							ctx.max_backref = Math.max(val, ctx.max_backref);
						} else {
							// extension: an unknown escaped char is a literal
							break literal;
						}
					}
				}
				s++;
				break;
			}
			case 46: // '.'
				if (ctx.cflags & REG_NEWLINE) {
					const tmp1 = tre_ast_new_literal(0, 10 - 1, ctx.position++);
					const tmp2 = tre_ast_new_literal(10 + 1, TRE_CHAR_MAX, ctx.position++);
					node = tre_ast_new_union(tmp1, tmp2);
				} else {
					node = tre_ast_new_literal(0, TRE_CHAR_MAX, ctx.position++);
				}
				s++;
				break;
			case 94: // '^' is special everywhere in EREs, and at the start of a BRE
				if (!ere && !(str === ctx.pattern && s === ctx.start)) break literal;
				node = tre_ast_new_literal(ASSERTION, ASSERT_AT_BOL, -1);
				s++;
				break;
			case 36: // '$' is special everywhere in EREs, and at the end of a BRE subexpression
				if (!ere && at(str, s + 1) && (at(str, s + 1) !== 92 || (at(str, s + 2) !== 41 && at(str, s + 2) !== 124)))
					break literal;
				node = tre_ast_new_literal(ASSERTION, ASSERT_AT_EOL, -1);
				s++;
				break;
			case 42: case 123: case 43: case 63: case 124: case 0:
				if (c !== 124 && c !== 0) {
					// reject repetitions after an empty expression in ERE
					if (ere) return REG_BADRPT;
				}
				if (c !== 0) {
					if (!ere) break literal;
				}
				node = tre_ast_new_literal(EMPTY, -1, -1);
				break;
			default:
				break literal;
		}
		ctx.n = node;
		ctx.s = s;
		return REG_OK;
	}
	// parse_literal:
	len = mbtowc(str, s);
	const wc = mb_wc;
	if (ctx.cflags & REG_ICASE && (iswupper(wc) || iswlower(wc))) {
		// multiple opposite case characters are not supported
		const tmp1 = tre_ast_new_literal(towupper(wc), towupper(wc), ctx.position);
		const tmp2 = tre_ast_new_literal(towlower(wc), towlower(wc), ctx.position);
		node = tre_ast_new_union(tmp1, tmp2);
	} else {
		node = tre_ast_new_literal(wc, wc, ctx.position);
	}
	ctx.position++;
	s += len;
	ctx.n = node;
	ctx.s = s;
	return REG_OK;
}

function tre_parse(ctx: ParseCtx): number {
	let nbranch: Node | null = null, nunion: Node | null = null;
	const ere = ctx.cflags & REG_EXTENDED;
	const str = ctx.pattern;
	let s = ctx.start;
	let subid = 0;
	let depth = 0;
	let err;
	const stack = ctx.stack;
	const dup = { min: 0, max: 0 };

	if ((err = tre_stack_push(stack, subid++)) !== REG_OK) return err;
	for (;;) {
		if ((!ere && at(str, s) === 92 && at(str, s + 1) === 40) || (ere && at(str, s) === 40)) {
			if ((err = tre_stack_push(stack, nunion)) !== REG_OK) return err;
			if ((err = tre_stack_push(stack, nbranch)) !== REG_OK) return err;
			if ((err = tre_stack_push(stack, subid++)) !== REG_OK) return err;
			s++;
			if (!ere) s++;
			depth++;
			nbranch = nunion = null;
			ctx.start = s;
			continue;
		}
		if ((!ere && at(str, s) === 92 && at(str, s + 1) === 41) || (ere && at(str, s) === 41 && depth)) {
			ctx.n = tre_ast_new_literal(EMPTY, -1, -1);
		} else {
			err = parse_atom(ctx, str, s);
			if (err !== REG_OK) return err;
			s = ctx.s;
		}

		// parse_iter:
		for (;;) {
			for (;;) {
				let c = at(str, s);
				if (c !== 92 && c !== 42) {
					if (!ere) break;
					if (c !== 43 && c !== 63 && c !== 123) break;
				}
				if (c === 92 && ere) break;
				// extension: \+, \? are repetitions in BRE
				if (c === 92 && at(str, s + 1) !== 43 && at(str, s + 1) !== 63 && at(str, s + 1) !== 123) break;
				if (c === 92) s++;

				// handle ^* at the start of a BRE
				if (!ere && s === ctx.start + 1 && at(str, s - 1) === 94) break;

				// extension: a++ is accepted, as (a+)+ has to be
				c = at(str, s);
				let min, max;
				if (c === 123) {
					s = parse_dup(str, s + 1, ere, dup);
					if (s < 0) return REG_BADBR;
					min = dup.min;
					max = dup.max;
				} else {
					min = 0;
					max = -1;
					if (c === 43) min = 1;
					if (c === 63) max = 1;
					s++;
				}
				if (max === 0) ctx.n = tre_ast_new_literal(EMPTY, -1, -1);
				else ctx.n = tre_ast_new_iter(ctx.n!, min, max, 0);
			}

			nbranch = tre_ast_new_catenation(nbranch, ctx.n!);
			const c = at(str, s);
			if ((ere && c === 124) || (ere && c === 41 && depth) ||
				(!ere && c === 92 && at(str, s + 1) === 41) ||
				// extension: \| is alternation in BRE
				(!ere && c === 92 && at(str, s + 1) === 124) ||
				!c) {
				// extension: an empty branch (), (|a), (a|) matches the empty string
				nunion = tre_ast_new_union(nunion, nbranch);
				nbranch = null;

				if (c === 92 && at(str, s + 1) === 124) {
					s += 2;
					ctx.start = s;
				} else if (c === 124) {
					s++;
					ctx.start = s;
				} else {
					if (c === 92) {
						if (!depth) return REG_EPAREN;
						s += 2;
					} else if (c === 41) {
						s++;
					}
					depth--;
					err = marksub(ctx, nunion, tre_stack_pop_int(stack));
					if (err !== REG_OK) return err;
					if (!c && depth < 0) {
						ctx.submatch_id = subid;
						return REG_OK;
					}
					if (!c || depth < 0) return REG_EPAREN;
					nbranch = tre_stack_pop_voidptr<Node | null>(stack);
					nunion = tre_stack_pop_voidptr<Node | null>(stack);
					continue; // goto parse_iter
				}
			}
			break;
		}
	}
}

// from tre-compile.c

// tre_add_tag_left (): NODE becomes a catenation of a new tag TAG_ID and
// a node holding the old contents
function tre_add_tag_left(node: Node, tag_id: number): number {
	const c: Catenation = { left: null, right: null };
	c.left = tre_ast_new_literal(TAG, tag_id, -1);
	c.right = { obj: node.obj, type: node.type, nullable: -1, submatch_id: -1, firstpos: null, lastpos: null, num_tags: 0, num_submatches: 0 };
	node.obj = c;
	node.type = CATENATION;
	return REG_OK;
}

function tre_add_tag_right(node: Node, tag_id: number): number {
	const c: Catenation = { left: null, right: null };
	c.right = tre_ast_new_literal(TAG, tag_id, -1);
	c.left = { obj: node.obj, type: node.type, nullable: -1, submatch_id: -1, firstpos: null, lastpos: null, num_tags: 0, num_submatches: 0 };
	node.obj = c;
	node.type = CATENATION;
	return REG_OK;
}

const ADDTAGS_RECURSE = 0, ADDTAGS_AFTER_ITERATION = 1, ADDTAGS_AFTER_UNION_LEFT = 2,
	ADDTAGS_AFTER_UNION_RIGHT = 3, ADDTAGS_AFTER_CAT_LEFT = 4, ADDTAGS_AFTER_CAT_RIGHT = 5,
	ADDTAGS_SET_SUBMATCH_END = 6;

// `regset' is the int pointer R + RS
function tre_purge_regset(R: number[], rs: number, tnfa: Tnfa, tag: number): void {
	for (let i = 0; R[rs + i] >= 0; i++) {
		const id = (R[rs + i] / 2) | 0;
		const start = !(R[rs + i] % 2);
		if (start) tnfa.submatch_data![id].so_tag = tag;
		else tnfa.submatch_data![id].eo_tag = tag;
	}
	R[rs] = -1;
}

// first pass (FIRST_PASS true) counts the tags, the second adds them
function tre_add_tags(first_pass: boolean, stack: Stack, tree: Node, tnfa: Tnfa): number {
	let status = REG_OK;
	let symbol;
	let node = tree;
	const bottom = stack.ptr;
	const R: number[] = [];
	let rs = 0;
	let num_tags = 0;
	let num_minimals = 0;
	let tag = 0;
	let next_tag = 1;
	const parents: number[] = [];
	let minimal_tag = -1;
	let direction = TRE_TAG_MINIMIZE;
	if (!first_pass) {
		tnfa.end_tag = 0;
		tnfa.minimal_tags![0] = -1;
	}
	R[0] = -1;
	parents[0] = -1;

	const addMinimal = (): void => {
		let i;
		const mt = tnfa.minimal_tags!;
		for (i = 0; mt[i] >= 0; i++);
		mt[i] = tag;
		mt[i + 1] = minimal_tag;
		mt[i + 2] = -1;
		minimal_tag = -1;
		num_minimals++;
	};
	const push = (v: StackItem): boolean => (status = tre_stack_push(stack, v)) === REG_OK;

	status = tre_stack_push(stack, node);
	if (status === REG_OK) status = tre_stack_push(stack, ADDTAGS_RECURSE);

	while (stack.ptr > bottom) {
		if (status !== REG_OK) break;
		symbol = tre_stack_pop_int(stack);
		switch (symbol) {
			case ADDTAGS_SET_SUBMATCH_END: {
				const id = tre_stack_pop_int(stack);
				let i;
				// Add end of this submatch to regset.
				for (i = 0; R[rs + i] >= 0; i++);
				R[rs + i] = id * 2 + 1;
				R[rs + i + 1] = -1;
				// Pop this submatch from the parents stack.
				for (i = 0; parents[i] >= 0; i++);
				parents[i - 1] = -1;
				break;
			}

			case ADDTAGS_RECURSE: {
				node = tre_stack_pop_voidptr<Node>(stack);
				recurse: {
					if (node.submatch_id >= 0) {
						const id = node.submatch_id;
						let i;
						// Add start of this submatch to regset.
						for (i = 0; R[rs + i] >= 0; i++);
						R[rs + i] = id * 2;
						R[rs + i + 1] = -1;
						if (!first_pass) {
							for (i = 0; parents[i] >= 0; i++);
							tnfa.submatch_data![id].parents = null;
							if (i > 0) {
								const p: number[] = [];
								tnfa.submatch_data![id].parents = p;
								for (i = 0; parents[i] >= 0; i++) p[i] = parents[i];
								p[i] = -1;
							}
						}
						// Add end of this submatch to regset after this node.
						if (!push(node.submatch_id)) break recurse;
						if (!push(ADDTAGS_SET_SUBMATCH_END)) break recurse;
					}

					switch (node.type) {
						case LITERAL: {
							const lit = lit_(node);
							if (!IS_SPECIAL(lit) || IS_BACKREF(lit)) {
								if (R[rs] >= 0) {
									// Regset is not empty: a tag before the literal or backref.
									if (!first_pass) {
										status = tre_add_tag_left(node, tag);
										tnfa.tag_directions![tag] = direction;
										if (minimal_tag >= 0) addMinimal();
										tre_purge_regset(R, rs, tnfa, tag);
									} else {
										node.num_tags = 1;
									}
									R[rs] = -1;
									tag = next_tag;
									num_tags++;
									next_tag++;
								}
							}
							break;
						}
						case CATENATION: {
							const cat = cat_(node);
							const left = cat.left!;
							const right = cat.right!;
							let reserved_tag = -1;
							// After processing right child.
							if (!push(node)) break;
							if (!push(ADDTAGS_AFTER_CAT_RIGHT)) break;
							// Process right child.
							if (!push(right)) break;
							if (!push(ADDTAGS_RECURSE)) break;
							// After processing left child.
							if (!push(next_tag + left.num_tags)) break;
							if (left.num_tags > 0 && right.num_tags > 0) {
								// Reserve the next tag to the right child.
								reserved_tag = next_tag;
								next_tag++;
							}
							if (!push(reserved_tag)) break;
							if (!push(ADDTAGS_AFTER_CAT_LEFT)) break;
							// Process left child.
							if (!push(left)) break;
							if (!push(ADDTAGS_RECURSE)) break;
							break;
						}
						case ITERATION: {
							const iter = iter_(node);
							if (first_pass) {
								if (!push(+(R[rs] >= 0 || !!iter.minimal))) break;
							} else {
								if (!push(tag)) break;
								if (!push(iter.minimal)) break;
							}
							if (!push(node)) break;
							if (!push(ADDTAGS_AFTER_ITERATION)) break;
							if (!push(iter.arg)) break;
							if (!push(ADDTAGS_RECURSE)) break;
							// Regset is not empty, so add a tag here.
							if (R[rs] >= 0 || iter.minimal) {
								if (!first_pass) {
									status = tre_add_tag_left(node, tag);
									if (iter.minimal) tnfa.tag_directions![tag] = TRE_TAG_MAXIMIZE;
									else tnfa.tag_directions![tag] = direction;
									if (minimal_tag >= 0) addMinimal();
									tre_purge_regset(R, rs, tnfa, tag);
								}
								R[rs] = -1;
								tag = next_tag;
								num_tags++;
								next_tag++;
							}
							direction = TRE_TAG_MINIMIZE;
							break;
						}
						case UNION: {
							const uni = cat_(node);
							const left = uni.left!;
							const right = uni.right!;
							let left_tag, right_tag;
							if (R[rs] >= 0) {
								left_tag = next_tag;
								right_tag = next_tag + 1;
							} else {
								left_tag = tag;
								right_tag = next_tag;
							}
							// After processing right child.
							if (!push(right_tag)) break;
							if (!push(left_tag)) break;
							if (!push(rs)) break;
							if (!push(+(R[rs] >= 0))) break;
							if (!push(node)) break;
							if (!push(right)) break;
							if (!push(left)) break;
							if (!push(ADDTAGS_AFTER_UNION_RIGHT)) break;
							// Process right child.
							if (!push(right)) break;
							if (!push(ADDTAGS_RECURSE)) break;
							// After processing left child.
							if (!push(ADDTAGS_AFTER_UNION_LEFT)) break;
							// Process left child.
							if (!push(left)) break;
							if (!push(ADDTAGS_RECURSE)) break;
							// Regset is not empty, so add a tag here.
							if (R[rs] >= 0) {
								if (!first_pass) {
									status = tre_add_tag_left(node, tag);
									tnfa.tag_directions![tag] = direction;
									if (minimal_tag >= 0) addMinimal();
									tre_purge_regset(R, rs, tnfa, tag);
								}
								R[rs] = -1;
								tag = next_tag;
								num_tags++;
								next_tag++;
							}
							if (node.num_submatches > 0) {
								// The next two tags are reserved for markers.
								next_tag++;
								tag = next_tag;
								next_tag++;
							}
							break;
						}
					}
				}

				if (node.submatch_id >= 0) {
					let i;
					// Push this submatch on the parents stack.
					for (i = 0; parents[i] >= 0; i++);
					parents[i] = node.submatch_id;
					parents[i + 1] = -1;
				}
				break;
			}

			case ADDTAGS_AFTER_ITERATION: {
				let minimal = 0;
				let enter_tag;
				node = tre_stack_pop_voidptr<Node>(stack);
				if (first_pass) {
					node.num_tags = iter_(node).arg.num_tags + tre_stack_pop_int(stack);
					minimal_tag = -1;
				} else {
					minimal = tre_stack_pop_int(stack);
					enter_tag = tre_stack_pop_int(stack);
					if (minimal) minimal_tag = enter_tag;
				}
				if (!first_pass) {
					if (minimal) direction = TRE_TAG_MINIMIZE;
					else direction = TRE_TAG_MAXIMIZE;
				}
				break;
			}

			case ADDTAGS_AFTER_CAT_LEFT: {
				const new_tag = tre_stack_pop_int(stack);
				next_tag = tre_stack_pop_int(stack);
				if (new_tag >= 0) tag = new_tag;
				break;
			}

			case ADDTAGS_AFTER_CAT_RIGHT:
				node = tre_stack_pop_voidptr<Node>(stack);
				if (first_pass) node.num_tags = cat_(node).left!.num_tags + cat_(node).right!.num_tags;
				break;

			case ADDTAGS_AFTER_UNION_LEFT:
				// Lift the bottom of `regset' so the right operand does not see
				// the items now in it; ADDTAGS_AFTER_UNION_RIGHT restores it.
				while (R[rs] >= 0) rs++;
				break;

			case ADDTAGS_AFTER_UNION_RIGHT: {
				const left = tre_stack_pop_voidptr<Node>(stack);
				const right = tre_stack_pop_voidptr<Node>(stack);
				node = tre_stack_pop_voidptr<Node>(stack);
				const added_tags = tre_stack_pop_int(stack);
				if (first_pass) {
					node.num_tags = cat_(node).left!.num_tags + cat_(node).right!.num_tags + added_tags +
						(node.num_submatches > 0 ? 2 : 0);
				}
				rs = tre_stack_pop_int(stack);
				const tag_left = tre_stack_pop_int(stack);
				const tag_right = tre_stack_pop_int(stack);
				// Tags after both children, the left one smaller, so the
				// left child is preferred over the right child.
				if (node.num_submatches > 0) {
					if (!first_pass) {
						status = tre_add_tag_right(left, tag_left);
						tnfa.tag_directions![tag_left] = TRE_TAG_MAXIMIZE;
						if (status === REG_OK) status = tre_add_tag_right(right, tag_right);
						tnfa.tag_directions![tag_right] = TRE_TAG_MAXIMIZE;
					}
					num_tags += 2;
				}
				direction = TRE_TAG_MAXIMIZE;
				break;
			}
		}
	}

	if (!first_pass) tre_purge_regset(R, rs, tnfa, tag);

	if (!first_pass && minimal_tag >= 0) addMinimal();

	tnfa.end_tag = num_tags;
	tnfa.num_tags = num_tags;
	tnfa.num_minimals = num_minimals;
	return status;
}

// AST to TNFA compilation routines.

const COPY_RECURSE = 0, COPY_SET_RESULT_PTR = 1;
const COPY_REMOVE_TAGS = 1, COPY_MAXIMIZE_FIRST_TAG = 2;

// a `tre_ast_node_t **': field K of object O
interface Slot {
	o: Record<string, unknown>;
	k: string;
}

function tre_copy_ast(stack: Stack, ast: Node, flags: number, pos_add: { v: number }, tag_directions: number[] | null,
	copy: Slot, max_pos: { v: number }): number {
	let status = REG_OK;
	const bottom = stack.ptr;
	let num_copied = 0;
	let first_tag = 1;
	let result = copy;
	const push = (v: StackItem): boolean => (status = tre_stack_push(stack, v)) === REG_OK;

	status = tre_stack_push(stack, ast);
	if (status === REG_OK) status = tre_stack_push(stack, COPY_RECURSE);

	while (status === REG_OK && stack.ptr > bottom) {
		const symbol = tre_stack_pop_int(stack);
		switch (symbol) {
			case COPY_SET_RESULT_PTR:
				result = tre_stack_pop_voidptr<Slot>(stack);
				break;
			case COPY_RECURSE: {
				const node = tre_stack_pop_voidptr<Node>(stack);
				switch (node.type) {
					case LITERAL: {
						const lit = lit_(node);
						let pos = lit.position;
						let min = lit.code_min;
						let max = lit.code_max;
						if (!IS_SPECIAL(lit) || IS_BACKREF(lit)) {
							// [ab] has one position but two nodes: holes in the
							// state space, not fatal
							pos += pos_add.v;
							num_copied++;
						} else if (IS_TAG(lit) && flags & COPY_REMOVE_TAGS) {
							// Change this tag to empty.
							min = EMPTY;
							max = pos = -1;
						} else if (IS_TAG(lit) && flags & COPY_MAXIMIZE_FIRST_TAG && first_tag) {
							// Maximize the first tag.
							tag_directions![max] = TRE_TAG_MAXIMIZE;
							first_tag = 0;
						}
						const n = tre_ast_new_literal(min, max, pos);
						result.o[result.k] = n;
						const p = lit_(n);
						p.class = lit.class;
						p.neg_classes = lit.neg_classes;
						if (pos > max_pos.v) max_pos.v = pos;
						break;
					}
					case UNION: {
						const uni = cat_(node);
						const n = tre_ast_new_union(uni.left, uni.right!);
						result.o[result.k] = n;
						const tmp = cat_(n);
						result = { o: tmp as unknown as Record<string, unknown>, k: 'left' };
						if (!push(uni.right)) break;
						if (!push(COPY_RECURSE)) break;
						if (!push({ o: tmp, k: 'right' })) break;
						if (!push(COPY_SET_RESULT_PTR)) break;
						if (!push(uni.left)) break;
						if (!push(COPY_RECURSE)) break;
						break;
					}
					case CATENATION: {
						const cat = cat_(node);
						const n = tre_ast_new_catenation(cat.left, cat.right!);
						result.o[result.k] = n;
						const tmp = cat_(n);
						tmp.left = null;
						tmp.right = null;
						result = { o: tmp as unknown as Record<string, unknown>, k: 'left' };
						if (!push(cat.right)) break;
						if (!push(COPY_RECURSE)) break;
						if (!push({ o: tmp, k: 'right' })) break;
						if (!push(COPY_SET_RESULT_PTR)) break;
						if (!push(cat.left)) break;
						if (!push(COPY_RECURSE)) break;
						break;
					}
					case ITERATION: {
						let iter = iter_(node);
						if (!push(iter.arg)) break;
						if (!push(COPY_RECURSE)) break;
						const n = tre_ast_new_iter(iter.arg, iter.min, iter.max, iter.minimal);
						result.o[result.k] = n;
						iter = iter_(n);
						result = { o: iter as unknown as Record<string, unknown>, k: 'arg' };
						break;
					}
				}
				break;
			}
		}
	}
	pos_add.v += num_copied;
	return status;
}

const EXPAND_RECURSE = 0, EXPAND_AFTER_ITER = 1;

// Expands each iteration node that has a finite nonzero minimum or maximum
// iteration count to a catenated sequence of copies of the node.
function tre_expand_ast(stack: Stack, ast: Node, position: { v: number }, tag_directions: number[] | null): number {
	let status = REG_OK;
	const bottom = stack.ptr;
	const pos_add = { v: 0 };
	let pos_add_total = 0;
	const max_pos = { v: 0 };
	let iter_depth = 0;
	const push = (v: StackItem): boolean => (status = tre_stack_push(stack, v)) === REG_OK;

	if ((status = tre_stack_push(stack, ast)) !== REG_OK) return status;
	if ((status = tre_stack_push(stack, EXPAND_RECURSE)) !== REG_OK) return status;
	while (status === REG_OK && stack.ptr > bottom) {
		const symbol = tre_stack_pop_int(stack);
		const node = tre_stack_pop_voidptr<Node>(stack);
		switch (symbol) {
			case EXPAND_RECURSE:
				switch (node.type) {
					case LITERAL: {
						const lit = lit_(node);
						if (!IS_SPECIAL(lit) || IS_BACKREF(lit)) {
							lit.position += pos_add.v;
							if (lit.position > max_pos.v) max_pos.v = lit.position;
						}
						break;
					}
					case UNION:
					case CATENATION: {
						const uni = cat_(node);
						if (!push(uni.right)) break;
						if (!push(EXPAND_RECURSE)) break;
						if (!push(uni.left)) break;
						if (!push(EXPAND_RECURSE)) break;
						break;
					}
					case ITERATION: {
						const iter = iter_(node);
						if (!push(pos_add.v)) break;
						if (!push(node)) break;
						if (!push(EXPAND_AFTER_ITER)) break;
						if (!push(iter.arg)) break;
						if (!push(EXPAND_RECURSE)) break;
						// an iteration expanded at EXPAND_AFTER_ITER gets its
						// positions moved there
						if (iter.min > 1 || iter.max > 1) pos_add.v = 0;
						iter_depth++;
						break;
					}
				}
				break;
			case EXPAND_AFTER_ITER: {
				const iter = iter_(node);
				pos_add.v = tre_stack_pop_int(stack);
				const pos_add_last = pos_add.v;
				if (iter.min > 1 || iter.max > 1) {
					let seq1: Node | null = null, seq2: Node | null = null;
					let pos_add_save = pos_add.v;
					const slot = { v: null as Node | null };
					const out: Slot = { o: slot, k: 'v' };

					// Create a catenated sequence of copies of the node.
					for (let j = 0; j < iter.min; j++) {
						// Remove tags from all but the last copy.
						const flags = j + 1 < iter.min ? COPY_REMOVE_TAGS : COPY_MAXIMIZE_FIRST_TAG;
						pos_add_save = pos_add.v;
						status = tre_copy_ast(stack, iter.arg, flags, pos_add, tag_directions, out, max_pos);
						if (status !== REG_OK) return status;
						if (seq1 != null) seq1 = tre_ast_new_catenation(seq1, slot.v!);
						else seq1 = slot.v;
					}

					if (iter.max === -1) {
						// No upper limit.
						pos_add_save = pos_add.v;
						status = tre_copy_ast(stack, iter.arg, 0, pos_add, null, out, max_pos);
						if (status !== REG_OK) return status;
						seq2 = tre_ast_new_iter(slot.v!, 0, -1, 0);
					} else {
						for (let j = iter.min; j < iter.max; j++) {
							pos_add_save = pos_add.v;
							status = tre_copy_ast(stack, iter.arg, 0, pos_add, null, out, max_pos);
							if (status !== REG_OK) return status;
							if (seq2 != null) seq2 = tre_ast_new_catenation(slot.v!, seq2);
							else seq2 = slot.v;
							const tmp = tre_ast_new_literal(EMPTY, -1, -1);
							seq2 = tre_ast_new_union(tmp, seq2!);
						}
					}

					pos_add.v = pos_add_save;
					if (seq1 == null) seq1 = seq2;
					else if (seq2 != null) seq1 = tre_ast_new_catenation(seq1, seq2);
					node.obj = seq1!.obj;
					node.type = seq1!.type;
				}

				iter_depth--;
				pos_add_total += pos_add.v - pos_add_last;
				if (iter_depth === 0) pos_add.v = pos_add_total;
				break;
			}
		}
	}

	position.v += pos_add_total;
	// a safeguard in TRE: enough positions for the transition table
	if (max_pos.v > position.v) position.v = max_pos.v;
	return status;
}

function tre_set_empty(): PosAndTags[] {
	const s = newPos();
	s.position = -1;
	s.code_min = -1;
	s.code_max = -1;
	return [s];
}

function tre_set_one(position: number, code_min: number, code_max: number, cls: number, neg_classes: number[] | null, backref: number): PosAndTags[] {
	const a = newPos(), b = newPos();
	a.position = position;
	a.code_min = code_min;
	a.code_max = code_max;
	a.class = cls;
	a.neg_classes = neg_classes;
	a.backref = backref;
	b.position = -1;
	b.code_min = -1;
	b.code_max = -1;
	return [a, b];
}

function tre_set_union(set1: PosAndTags[], set2: PosAndTags[], tags: number[] | null, assertions: number): PosAndTags[] {
	let s1, s2, i, j, num_tags;
	for (num_tags = 0; tags != null && tags[num_tags] >= 0; num_tags++);
	const new_set: PosAndTags[] = [];

	for (s1 = 0; set1[s1].position >= 0; s1++) {
		const n = newPos();
		new_set[s1] = n;
		n.position = set1[s1].position;
		n.code_min = set1[s1].code_min;
		n.code_max = set1[s1].code_max;
		n.assertions = set1[s1].assertions | assertions;
		n.class = set1[s1].class;
		n.neg_classes = set1[s1].neg_classes;
		n.backref = set1[s1].backref;
		const t1 = set1[s1].tags;
		if (t1 == null && tags == null) {
			n.tags = null;
		} else {
			const new_tags: number[] = [];
			for (i = 0; t1 != null && t1[i] >= 0; i++);
			for (j = 0; j < i; j++) new_tags[j] = t1![j];
			for (i = 0; i < num_tags; i++) new_tags[j + i] = tags![i];
			new_tags[j + i] = -1;
			n.tags = new_tags;
		}
	}

	for (s2 = 0; set2[s2].position >= 0; s2++) {
		const n = newPos();
		new_set[s1 + s2] = n;
		n.position = set2[s2].position;
		n.code_min = set2[s2].code_min;
		n.code_max = set2[s2].code_max;
		// XXX - why not | assertions here as well?
		n.assertions = set2[s2].assertions;
		n.class = set2[s2].class;
		n.neg_classes = set2[s2].neg_classes;
		n.backref = set2[s2].backref;
		const t2 = set2[s2].tags;
		if (t2 == null) {
			n.tags = null;
		} else {
			const new_tags: number[] = [];
			for (i = 0; t2[i] >= 0; i++);
			for (j = 0; j < i; j++) new_tags[j] = t2[j];
			new_tags[j] = -1;
			n.tags = new_tags;
		}
	}
	const end = newPos();
	end.position = -1;
	new_set[s1 + s2] = end;
	return new_set;
}

// Finds the empty path through NODE that POSIX.2 prefers and adds its tags
// to TAGS (may be null); OUT.num_tags_seen and OUT.assertions collect.
function tre_match_empty(stack: Stack, node: Node, tags: number[] | null, out: { assertions: number; num_tags_seen: number }): number {
	const bottom = stack.ptr;
	let status = REG_OK;
	let i;
	out.num_tags_seen = 0;
	status = tre_stack_push(stack, node);

	while (status === REG_OK && stack.ptr > bottom) {
		node = tre_stack_pop_voidptr<Node>(stack);
		switch (node.type) {
			case LITERAL: {
				const lit = lit_(node);
				switch (lit.code_min) {
					case TAG:
						if (lit.code_max >= 0) {
							if (tags != null) {
								// Add the tag to `tags'.
								for (i = 0; tags[i] >= 0; i++) if (tags[i] === lit.code_max) break;
								if (tags[i] < 0) {
									tags[i] = lit.code_max;
									tags[i + 1] = -1;
								}
							}
							out.num_tags_seen++;
						}
						break;
					case ASSERTION:
						out.assertions |= lit.code_max;
						break;
				}
				break;
			}
			case UNION: {
				// Subexpressions starting earlier take priority: the left one
				const uni = cat_(node);
				if (uni.left!.nullable) status = tre_stack_push(stack, uni.left);
				else if (uni.right!.nullable) status = tre_stack_push(stack, uni.right);
				break;
			}
			case CATENATION: {
				// The path must go through both children.
				const cat = cat_(node);
				status = tre_stack_push(stack, cat.left);
				if (status !== REG_OK) break;
				status = tre_stack_push(stack, cat.right);
				break;
			}
			case ITERATION: {
				// An empty match beats no match: go through the argument
				const iter = iter_(node);
				if (iter.arg.nullable) status = tre_stack_push(stack, iter.arg);
				break;
			}
		}
	}
	return status;
}

const NFL_RECURSE = 0, NFL_POST_UNION = 1, NFL_POST_CATENATION = 2, NFL_POST_ITERATION = 3;

// Computes `nullable', `firstpos' and `lastpos' for the nodes of TREE.
function tre_compute_nfl(stack: Stack, tree: Node): number {
	const bottom = stack.ptr;
	let st;
	if ((st = tre_stack_push(stack, tree)) !== REG_OK) return st;
	if ((st = tre_stack_push(stack, NFL_RECURSE)) !== REG_OK) return st;

	while (stack.ptr > bottom) {
		const symbol = tre_stack_pop_int(stack);
		const node = tre_stack_pop_voidptr<Node>(stack);
		switch (symbol) {
			case NFL_RECURSE:
				switch (node.type) {
					case LITERAL: {
						const lit = lit_(node);
						if (IS_BACKREF(lit)) {
							// Back references: not nullable, firstpos = lastpos = {i}
							node.nullable = 0;
							node.firstpos = tre_set_one(lit.position, 0, TRE_CHAR_MAX, 0, null, -1);
							node.lastpos = tre_set_one(lit.position, 0, TRE_CHAR_MAX, 0, null, lit.code_max);
						} else if (lit.code_min < 0) {
							// Tags, empty strings and assertions: nullable, empty sets
							node.nullable = 1;
							node.firstpos = tre_set_empty();
							node.lastpos = tre_set_empty();
						} else {
							// Literal at position i: firstpos = lastpos = {i}
							node.nullable = 0;
							node.firstpos = tre_set_one(lit.position, lit.code_min, lit.code_max, 0, null, -1);
							node.lastpos = tre_set_one(lit.position, lit.code_min, lit.code_max, lit.class, lit.neg_classes, -1);
						}
						break;
					}
					case UNION:
					case CATENATION:
						if ((st = tre_stack_push(stack, node)) !== REG_OK) return st;
						if ((st = tre_stack_push(stack, node.type === UNION ? NFL_POST_UNION : NFL_POST_CATENATION)) !== REG_OK) return st;
						if ((st = tre_stack_push(stack, cat_(node).right)) !== REG_OK) return st;
						if ((st = tre_stack_push(stack, NFL_RECURSE)) !== REG_OK) return st;
						if ((st = tre_stack_push(stack, cat_(node).left)) !== REG_OK) return st;
						if ((st = tre_stack_push(stack, NFL_RECURSE)) !== REG_OK) return st;
						break;
					case ITERATION:
						if ((st = tre_stack_push(stack, node)) !== REG_OK) return st;
						if ((st = tre_stack_push(stack, NFL_POST_ITERATION)) !== REG_OK) return st;
						if ((st = tre_stack_push(stack, iter_(node).arg)) !== REG_OK) return st;
						if ((st = tre_stack_push(stack, NFL_RECURSE)) !== REG_OK) return st;
						break;
				}
				break;

			case NFL_POST_UNION: {
				const uni = cat_(node);
				node.nullable = uni.left!.nullable || uni.right!.nullable ? 1 : 0;
				node.firstpos = tre_set_union(uni.left!.firstpos!, uni.right!.firstpos!, null, 0);
				node.lastpos = tre_set_union(uni.left!.lastpos!, uni.right!.lastpos!, null, 0);
				break;
			}

			case NFL_POST_ITERATION: {
				const iter = iter_(node);
				if (iter.min === 0 || iter.arg.nullable) node.nullable = 1;
				else node.nullable = 0;
				node.firstpos = iter.arg.firstpos;
				node.lastpos = iter.arg.lastpos;
				break;
			}

			case NFL_POST_CATENATION: {
				const cat = cat_(node);
				const left = cat.left!, right = cat.right!;
				const out = { assertions: 0, num_tags_seen: 0 };
				node.nullable = left.nullable && right.nullable ? 1 : 0;

				// Compute firstpos.
				if (left.nullable) {
					// two passes of tre_match_empty (): count, then collect
					let status = tre_match_empty(stack, left, null, out);
					if (status !== REG_OK) return status;
					const tags = [-1];
					out.assertions = 0;
					status = tre_match_empty(stack, left, tags, out);
					if (status !== REG_OK) return status;
					node.firstpos = tre_set_union(right.firstpos!, left.firstpos!, tags, out.assertions);
				} else {
					node.firstpos = left.firstpos;
				}

				// Compute lastpos.
				if (right.nullable) {
					let status = tre_match_empty(stack, right, null, out);
					if (status !== REG_OK) return status;
					const tags = [-1];
					out.assertions = 0;
					status = tre_match_empty(stack, right, tags, out);
					if (status !== REG_OK) return status;
					node.lastpos = tre_set_union(left.lastpos!, right.lastpos!, tags, out.assertions);
				} else {
					node.lastpos = right.lastpos;
				}
				break;
			}
		}
	}
	return REG_OK;
}

// Adds a transition from each position in P1 to each position in P2;
// with TRANSITIONS null, counts them per source position instead.
function tre_make_trans(p1s: PosAndTags[], p2s: PosAndTags[], transitions: Trans[] | null, counts: number[], offs: number[] | null): number {
	let i, j, k, l, dup, prev_p2_pos;
	if (transitions != null) {
		for (let a = 0; p1s[a].position >= 0; a++) {
			const p1 = p1s[a];
			prev_p2_pos = -1;
			for (let b = 0; p2s[b].position >= 0; b++) {
				const p2 = p2s[b];
				// Optimization: if this position was already handled, skip it.
				if (p2.position === prev_p2_pos) continue;
				prev_p2_pos = p2.position;
				// the next unused transition from position p1.position
				let t = offs![p1.position];
				while (transitions[t].state !== -1) t++;
				const trans = transitions[t];
				if (trans.state === -1) transitions[t + 1].state = -1;
				// the character ranges, assertions, etc. come from p1
				trans.code_min = p1.code_min;
				trans.code_max = p1.code_max;
				trans.state = offs![p2.position];
				trans.state_id = p2.position;
				trans.assertions = p1.assertions | p2.assertions |
					(p1.class ? ASSERT_CHAR_CLASS : 0) |
					(p1.neg_classes != null ? ASSERT_CHAR_CLASS_NEG : 0);
				if (p1.backref >= 0) {
					trans.u = p1.backref;
					trans.assertions |= ASSERT_BACKREF;
				} else {
					trans.u = p1.class;
				}
				if (p1.neg_classes != null) {
					const nc: number[] = [];
					for (i = 0; p1.neg_classes[i] !== 0; i++) nc[i] = p1.neg_classes[i];
					nc[i] = 0;
					trans.neg_classes = nc;
				} else {
					trans.neg_classes = null;
				}

				// Find out how many tags this transition has.
				i = 0;
				if (p1.tags != null) while (p1.tags[i] >= 0) i++;
				j = 0;
				if (p2.tags != null) while (p2.tags[j] >= 0) j++;

				trans.tags = null;
				if (i + j > 0) {
					const tt: number[] = [];
					trans.tags = tt;
					i = 0;
					if (p1.tags != null) {
						while (p1.tags[i] >= 0) {
							tt[i] = p1.tags[i];
							i++;
						}
					}
					l = i;
					j = 0;
					if (p2.tags != null) {
						while (p2.tags[j] >= 0) {
							// Don't add duplicates.
							dup = 0;
							for (k = 0; k < i; k++) {
								if (tt[k] === p2.tags[j]) {
									dup = 1;
									break;
								}
							}
							if (!dup) tt[l++] = p2.tags[j];
							j++;
						}
					}
					tt[l] = -1;
				}
			}
		}
	} else {
		// a maximum for the number of transitions leaving each state
		for (let a = 0; p1s[a].position >= 0; a++)
			for (let b = 0; p2s[b].position >= 0; b++) counts[p1s[a].position]++;
	}
	return REG_OK;
}

// Converts the syntax tree to a TNFA (recursive, as in TRE).
function tre_ast_to_tnfa(node: Node, transitions: Trans[] | null, counts: number[], offs: number[] | null): number {
	let errcode = REG_OK;
	switch (node.type) {
		case LITERAL:
			break;
		case UNION: {
			const uni = cat_(node);
			errcode = tre_ast_to_tnfa(uni.left!, transitions, counts, offs);
			if (errcode !== REG_OK) return errcode;
			errcode = tre_ast_to_tnfa(uni.right!, transitions, counts, offs);
			break;
		}
		case CATENATION: {
			const cat = cat_(node);
			// from each position in left.lastpos to each in right.firstpos
			errcode = tre_make_trans(cat.left!.lastpos!, cat.right!.firstpos!, transitions, counts, offs);
			if (errcode !== REG_OK) return errcode;
			errcode = tre_ast_to_tnfa(cat.left!, transitions, counts, offs);
			if (errcode !== REG_OK) return errcode;
			errcode = tre_ast_to_tnfa(cat.right!, transitions, counts, offs);
			break;
		}
		case ITERATION: {
			const iter = iter_(node);
			if (iter.max === -1) {
				// from each last position of the iterated expression to each first one
				errcode = tre_make_trans(iter.arg.lastpos!, iter.arg.firstpos!, transitions, counts, offs);
				if (errcode !== REG_OK) return errcode;
			}
			errcode = tre_ast_to_tnfa(iter.arg, transitions, counts, offs);
			break;
		}
	}
	return errcode;
}

// regcomp (): ERR is 0 and RE the compiled expression, or ERR the error
// code (RE is then null: no BusyBox caller reads a failed regex_t)
export function regcomp(regex: string, cflags: number): { err: number; re: Regex | null } {
	const preg: Regex = { re_nsub: 0, __opaque: null };
	const fail = (err: number): { err: number; re: Regex | null } => ({ err, re: null });
	let errcode;
	let tree: Node;

	// the stack used throughout the compilation
	const stack = new Stack(1024000);

	// Parse the regexp.
	const parse_ctx: ParseCtx = {
		stack, n: null, s: 0, pattern: regex, start: 0, submatch_id: 0, position: 0, max_backref: -1, cflags,
	};
	errcode = tre_parse(parse_ctx);
	if (errcode !== REG_OK) return fail(errcode);
	preg.re_nsub = parse_ctx.submatch_id - 1;
	tree = parse_ctx.n!;

	// Referring to nonexistent subexpressions is illegal.
	if (parse_ctx.max_backref > preg.re_nsub) return fail(REG_ESUBREG);

	const tnfa: Tnfa = {
		transitions: [], num_transitions: 0, initial: [], final: -1, submatch_data: null, num_submatches: 0,
		tag_directions: null, minimal_tags: null, num_tags: 0, num_minimals: 0, end_tag: 0, num_states: 0,
		cflags: 0, have_backrefs: 0,
	};
	tnfa.have_backrefs = parse_ctx.max_backref >= 0 ? 1 : 0;
	tnfa.num_submatches = parse_ctx.submatch_id;

	// Tags for submatch addressing; skipped with REG_NOSUB and no back references.
	if (tnfa.have_backrefs || !(cflags & REG_NOSUB)) {
		// Figure out how many tags we will need.
		errcode = tre_add_tags(true, stack, tree, tnfa);
		if (errcode !== REG_OK) return fail(errcode);

		if (tnfa.num_tags > 0) {
			// memset (-1): a direction neither tre_tag_order () branch names
			tnfa.tag_directions = new Array<number>(tnfa.num_tags + 1).fill(-1);
		}
		tnfa.minimal_tags = new Array<number>(tnfa.num_tags * 2 + 1).fill(0);

		const submatch_data: SubmatchData[] = [];
		for (let i = 0; i < parse_ctx.submatch_id; i++) submatch_data.push({ so_tag: 0, eo_tag: 0, parents: null });
		tnfa.submatch_data = submatch_data;

		errcode = tre_add_tags(false, stack, tree, tnfa);
		if (errcode !== REG_OK) return fail(errcode);
	}

	// Expand iteration nodes.
	const position = { v: parse_ctx.position };
	errcode = tre_expand_ast(stack, tree, position, tnfa.tag_directions);
	if (errcode !== REG_OK) return fail(errcode);

	// a dummy node for the final state
	const tmp_ast_l = tree;
	const tmp_ast_r = tre_ast_new_literal(0, 0, position.v++);
	tree = tre_ast_new_catenation(tmp_ast_l, tmp_ast_r);

	errcode = tre_compute_nfl(stack, tree);
	if (errcode !== REG_OK) return fail(errcode);

	const counts: number[] = new Array<number>(position.v).fill(0);
	const offs: number[] = new Array<number>(position.v).fill(0);
	tre_ast_to_tnfa(tree, null, counts, null);

	let add = 0;
	for (let i = 0; i < position.v; i++) {
		offs[i] = add;
		add += counts[i] + 1;
		counts[i] = 0;
	}
	const transitions: Trans[] = [];
	for (let i = 0; i < add + 1; i++) transitions.push(new Trans());
	tnfa.transitions = transitions;
	tnfa.num_transitions = add;

	errcode = tre_ast_to_tnfa(tree, transitions, counts, offs);
	if (errcode !== REG_OK) return fail(errcode);

	const fp = tree.firstpos!;
	const initial: Trans[] = [];
	for (let i = 0; fp[i].position >= 0; i++) {
		const p = fp[i];
		const t = new Trans();
		t.state = offs[p.position];
		t.state_id = p.position;
		t.tags = p.tags ? p.tags.slice(0, p.tags.indexOf(-1) + 1) : null;
		t.assertions = p.assertions;
		initial.push(t);
	}
	initial.push(new Trans());
	tnfa.initial = initial;

	tnfa.num_transitions = add;
	tnfa.final = offs[tree.lastpos![0].position];
	tnfa.num_states = position.v;
	tnfa.cflags = cflags;

	preg.__opaque = tnfa;
	return { err: REG_OK, re: preg };
}

export function regfree(preg: Regex): void {
	preg.__opaque = null;
}

// Error message strings for the error codes of regex.h.
const messages = [
	'No error',
	'No match',
	'Invalid regexp',
	'Unknown collating element',
	'Unknown character class name',
	'Trailing backslash',
	'Invalid back reference',
	"Missing ']'",
	"Missing ')'",
	"Missing '}'",
	'Invalid contents of {}',
	'Invalid character range',
	'Out of memory',
	'Repetition not preceded by valid expression',
	'',
	'Unknown error',
];

// regerror (): the message text of E (the C function copies it to a buffer)
export function regerror(e: number, preg: Regex | null): string {
	void preg;
	let s = 0;
	for (; e && messages[s] !== ''; e--, s++);
	if (messages[s] === '') s++;
	return messages[s];
}

// regexec.c, from tre-match-utils.h

const IS_WORD_CHAR = (c: number): boolean => c === 95 || iswalnum(c);

function CHECK_ASSERTIONS(assertions: number, pos: number, prev_c: number, next_c: number,
	reg_notbol: number, reg_noteol: number, reg_newline: number): boolean {
	return ((assertions & ASSERT_AT_BOL) !== 0 && (pos > 0 || reg_notbol !== 0) && (prev_c !== 10 || !reg_newline)) ||
		((assertions & ASSERT_AT_EOL) !== 0 && (next_c !== 0 || reg_noteol !== 0) && (next_c !== 10 || !reg_newline)) ||
		((assertions & ASSERT_AT_BOW) !== 0 && (IS_WORD_CHAR(prev_c) || !IS_WORD_CHAR(next_c))) ||
		((assertions & ASSERT_AT_EOW) !== 0 && (!IS_WORD_CHAR(prev_c) || IS_WORD_CHAR(next_c))) ||
		((assertions & ASSERT_AT_WB) !== 0 && pos !== 0 && next_c !== 0 && IS_WORD_CHAR(prev_c) === IS_WORD_CHAR(next_c)) ||
		((assertions & ASSERT_AT_WB_NEG) !== 0 && (pos === 0 || next_c === 0 || IS_WORD_CHAR(prev_c) !== IS_WORD_CHAR(next_c)));
}

function CHECK_CHAR_CLASSES(trans_i: Trans, tnfa: Tnfa, prev_c: number): boolean {
	const icase = tnfa.cflags & REG_ICASE;
	return ((trans_i.assertions & ASSERT_CHAR_CLASS) !== 0 && !icase && !iswctype(prev_c, trans_i.u)) ||
		((trans_i.assertions & ASSERT_CHAR_CLASS) !== 0 && icase !== 0 &&
			!iswctype(towlower(prev_c), trans_i.u) && !iswctype(towupper(prev_c), trans_i.u)) ||
		((trans_i.assertions & ASSERT_CHAR_CLASS_NEG) !== 0 && tre_neg_char_classes_match(trans_i.neg_classes!, prev_c, icase));
}

// Returns 1 if `t1' wins `t2', 0 otherwise.
function tre_tag_order(num_tags: number, tag_directions: number[] | null, t1: Int32Array, t2: Int32Array): number {
	for (let i = 0; i < num_tags; i++) {
		if (tag_directions![i] === TRE_TAG_MINIMIZE) {
			if (t1[i] < t2[i]) return 1;
			if (t1[i] > t2[i]) return 0;
		} else {
			if (t1[i] > t2[i]) return 1;
			if (t1[i] < t2[i]) return 0;
		}
	}
	return 0;
}

function tre_neg_char_classes_match(classes: number[], wc: number, icase: number): boolean {
	for (let k = 0; classes[k] !== 0; k++) {
		if ((!icase && iswctype(wc, classes[k])) ||
			(icase && (iswctype(towupper(wc), classes[k]) || iswctype(towlower(wc), classes[k]))))
			return true;
	}
	return false;
}

// from tre-match-parallel.c: all paths of the TNFA in parallel, the
// winner at each state chosen by tag order; no back references.

interface Reach {
	state: number;
	tags: Int32Array;
}

const SIZE_MAX = 0xffffffff;

function tre_tnfa_run_parallel(tnfa: Tnfa, string: string, match_tags: Int32Array | null, eflags: number, out: { eo: number }): number {
	// State variables of GET_NEXT_WCHAR.
	let prev_c = 0, next_c = 0;
	let str_byte = 0;
	let pos = -1;
	let pos_add_next = 1;
	const reg_notbol = eflags & REG_NOTBOL;
	const reg_noteol = eflags & REG_NOTEOL;
	const reg_newline = tnfa.cflags & REG_NEWLINE;
	const T = tnfa.transitions;
	let trans_i: Trans;
	let i;
	let match_eo = -1;
	let new_match = 0;
	const num_tags = match_tags ? tnfa.num_tags : 0;

	// the size checks of the single calloc () block
	if (num_tags > Math.floor(SIZE_MAX / (8 * 4 * tnfa.num_states))) return REG_ESPACE;
	if (tnfa.num_states + 1 > Math.floor(SIZE_MAX / (8 * 8))) return REG_ESPACE;
	if (tnfa.num_states > Math.floor(SIZE_MAX / (8 * 8))) return REG_ESPACE;

	let tmp_tags: Int32Array = new Int32Array(num_tags);
	let reach_next: Reach[] = [], reach: Reach[] = [];
	const reach_pos_pos: number[] = [];
	// `reach_pos[id].tags': the reach entry whose tags it points to
	const reach_pos_tags: Reach[] = [];
	for (i = 0; i <= tnfa.num_states; i++) {
		reach.push({ state: -1, tags: new Int32Array(num_tags) });
		reach_next.push({ state: -1, tags: new Int32Array(num_tags) });
	}
	for (i = 0; i < tnfa.num_states; i++) reach_pos_pos[i] = -1;

	const GET_NEXT_WCHAR = (): void => {
		prev_c = next_c;
		pos += pos_add_next;
		if ((pos_add_next = mbtowc(string, str_byte)) <= 0) pos_add_next++;
		next_c = mb_wc;
		str_byte += pos_add_next;
	};

	GET_NEXT_WCHAR();
	pos = 0;

	let rn = 0; // reach_next_i
	for (;;) {
		// If no match found yet, add the initial states to `reach_next'.
		if (match_eo < 0) {
			for (let t = 0; tnfa.initial[t].state !== -1; t++) {
				trans_i = tnfa.initial[t];
				if (reach_pos_pos[trans_i.state_id] < pos) {
					if (trans_i.assertions && CHECK_ASSERTIONS(trans_i.assertions, pos, prev_c, next_c, reg_notbol, reg_noteol, reg_newline))
						continue;
					const r = reach_next[rn];
					r.state = trans_i.state;
					for (i = 0; i < num_tags; i++) r.tags[i] = -1;
					const tag_i = trans_i.tags;
					if (tag_i) for (let k = 0; tag_i[k] >= 0; k++) if (tag_i[k] < num_tags) r.tags[tag_i[k]] = pos;
					if (r.state === tnfa.final) {
						match_eo = pos;
						new_match = 1;
						for (i = 0; i < num_tags; i++) match_tags![i] = r.tags[i];
					}
					reach_pos_pos[trans_i.state_id] = pos;
					reach_pos_tags[trans_i.state_id] = r;
					rn++;
				}
			}
			reach_next[rn].state = -1;
		} else {
			// We have found a match.
			if (num_tags === 0 || rn === 0) break;
		}

		// Check for end of string.
		if (!next_c) break;

		GET_NEXT_WCHAR();

		// Swap `reach' and `reach_next'.
		let swap = reach;
		reach = reach_next;
		reach_next = swap;

		// weed out states that do not fulfill the minimal matching conditions
		if (tnfa.num_minimals && new_match) {
			new_match = 0;
			rn = 0;
			for (let ri = 0; reach[ri].state !== -1; ri++) {
				const reach_i = reach[ri];
				let skip = 0;
				const mt = tnfa.minimal_tags!;
				for (i = 0; mt[i] >= 0; i += 2) {
					const end = mt[i];
					const start = mt[i + 1];
					if (end >= num_tags) {
						skip = 1;
						break;
					} else if (reach_i.tags[start] === match_tags![start] && reach_i.tags[end] < match_tags![end]) {
						skip = 1;
						break;
					}
				}
				if (!skip) {
					const r = reach_next[rn];
					r.state = reach_i.state;
					const tmp_iptr = r.tags;
					r.tags = reach_i.tags;
					reach_i.tags = tmp_iptr;
					rn++;
				}
			}
			reach_next[rn].state = -1;
			swap = reach;
			reach = reach_next;
			reach_next = swap;
		}

		// For each state in `reach', the transitions on the current input
		// symbol to states not yet in `reach_next'.
		rn = 0;
		for (let ri = 0; reach[ri].state !== -1; ri++) {
			const reach_i = reach[ri];
			for (let t = reach_i.state; T[t].state !== -1; t++) {
				trans_i = T[t];
				// Does this transition match the input symbol?
				if (trans_i.code_min <= prev_c && trans_i.code_max >= prev_c) {
					if (trans_i.assertions &&
						(CHECK_ASSERTIONS(trans_i.assertions, pos, prev_c, next_c, reg_notbol, reg_noteol, reg_newline) ||
							CHECK_CHAR_CLASSES(trans_i, tnfa, prev_c)))
						continue;

					// Compute the tags after this transition.
					for (i = 0; i < num_tags; i++) tmp_tags[i] = reach_i.tags[i];
					const tag_i = trans_i.tags;
					if (tag_i != null) for (let k = 0; tag_i[k] >= 0; k++) if (tag_i[k] < num_tags) tmp_tags[tag_i[k]] = pos;

					if (reach_pos_pos[trans_i.state_id] < pos) {
						// Found an unvisited node.
						const r = reach_next[rn];
						r.state = trans_i.state;
						const tmp_iptr = r.tags;
						r.tags = tmp_tags;
						tmp_tags = tmp_iptr;
						reach_pos_pos[trans_i.state_id] = pos;
						reach_pos_tags[trans_i.state_id] = r;

						if (r.state === tnfa.final && (match_eo === -1 || (num_tags > 0 && r.tags[0] <= match_tags![0]))) {
							match_eo = pos;
							new_match = 1;
							for (i = 0; i < num_tags; i++) match_tags![i] = r.tags[i];
						}
						rn++;
					} else {
						// Another path reached this state too: the tag values
						// choose the winner.
						const other = reach_pos_tags[trans_i.state_id];
						if (tre_tag_order(num_tags, tnfa.tag_directions, tmp_tags, other.tags)) {
							// The new path wins.
							const tmp_iptr = other.tags;
							other.tags = tmp_tags;
							if (trans_i.state === tnfa.final) {
								match_eo = pos;
								new_match = 1;
								for (i = 0; i < num_tags; i++) match_tags![i] = tmp_tags[i];
							}
							tmp_tags = tmp_iptr;
						}
					}
				}
			}
		}
		reach_next[rn].state = -1;
	}

	out.eo = match_eo;
	return match_eo >= 0 ? REG_OK : REG_NOMATCH;
}

// from tre-match-backtrack.c: for regexps with back references, every
// path of the TNFA, keeping the best (leftmost and longest) match.

interface BtItem {
	pos: number;
	str_byte: number;
	state: number;
	state_id: number;
	next_c: number;
	tags: Int32Array;
}
interface BtNode {
	item: BtItem;
	prev: BtNode | null;
	next: BtNode | null;
}

function tre_tnfa_run_backtrack(tnfa: Tnfa, string: string, match_tags: Int32Array | null, eflags: number, out: { eo: number }): number {
	// State variables of GET_NEXT_WCHAR.
	let prev_c = 0, next_c = 0;
	let str_byte = 0;
	let pos = 0;
	let pos_add_next = 1;
	const reg_notbol = eflags & REG_NOTBOL;
	const reg_noteol = eflags & REG_NOTEOL;
	const reg_newline = tnfa.cflags & REG_NEWLINE;
	const T = tnfa.transitions;
	const nt = tnfa.num_tags;

	// where the current search started
	let next_c_start = 0;
	let str_byte_start = 0;
	let pos_start = -1;

	// End offset of best match so far, or -1 if no match found yet.
	let match_eo = -1;
	let next_tags: number[] | null;
	const tags = new Int32Array(nt);
	let state: number;
	const pmatch: Regmatch[] = [];
	for (let i = 0; i < tnfa.num_submatches; i++) pmatch.push({ rm_so: 0, rm_eo: 0 });
	const states_seen = new Int32Array(tnfa.num_states);

	// The backtracking stack.
	let stack: BtNode = { item: { pos: 0, str_byte: 0, state: -1, state_id: 0, next_c: 0, tags: new Int32Array(nt) }, prev: null, next: null };

	const GET_NEXT_WCHAR = (): void => {
		prev_c = next_c;
		pos += pos_add_next;
		if ((pos_add_next = mbtowc(string, str_byte)) <= 0) pos_add_next++;
		next_c = mb_wc;
		str_byte += pos_add_next;
	};
	const BT_STACK_PUSH = (_state: number, _state_id: number): void => {
		if (!stack.next) {
			const s: BtNode = { item: { pos: 0, str_byte: 0, state: -1, state_id: 0, next_c: 0, tags: new Int32Array(nt) }, prev: stack, next: null };
			stack.next = s;
			stack = s;
		} else {
			stack = stack.next;
		}
		stack.item.pos = pos;
		stack.item.str_byte = str_byte;
		stack.item.state = _state;
		stack.item.state_id = _state_id;
		stack.item.next_c = next_c;
		for (let i = 0; i < nt; i++) stack.item.tags[i] = tags[i];
	};
	const BT_STACK_POP = (): void => {
		pos = stack.item.pos;
		str_byte = stack.item.str_byte;
		state = stack.item.state;
		next_c = stack.item.next_c;
		for (let i = 0; i < nt; i++) tags[i] = stack.item.tags[i];
		stack = stack.prev!;
	};

	retry: for (;;) {
		for (let i = 0; i < nt; i++) {
			tags[i] = -1;
			if (match_tags) match_tags[i] = -1;
		}
		for (let i = 0; i < tnfa.num_states; i++) states_seen[i] = 0;

		state = -1;
		pos = pos_start;
		GET_NEXT_WCHAR();
		pos_start = pos;
		next_c_start = next_c;
		str_byte_start = str_byte;

		// Handle initial states.
		next_tags = null;
		for (let t = 0; tnfa.initial[t].state !== -1; t++) {
			const trans_i = tnfa.initial[t];
			if (trans_i.assertions && CHECK_ASSERTIONS(trans_i.assertions, pos, prev_c, next_c, reg_notbol, reg_noteol, reg_newline))
				continue;
			if (state === -1) {
				// Start from this state.
				state = trans_i.state;
				next_tags = trans_i.tags;
			} else {
				// Backtrack to this state.
				BT_STACK_PUSH(trans_i.state, trans_i.state_id);
				const tmp = trans_i.tags;
				if (tmp) for (let k = 0; tmp[k] >= 0; k++) stack.item.tags[tmp[k]] = pos;
			}
		}

		if (next_tags) for (let k = 0; next_tags[k] >= 0; k++) tags[next_tags[k]] = pos;

		let backtrack = state === -1;
		for (;;) {
			if (!backtrack) {
				if (state === tnfa.final) {
					if (match_eo < pos || (match_eo === pos && match_tags && tre_tag_order(nt, tnfa.tag_directions, tags, match_tags))) {
						// This match wins the previous match.
						match_eo = pos;
						if (match_tags) for (let i = 0; i < nt; i++) match_tags[i] = tags[i];
					}
					// no transitions leave the final state
					backtrack = true;
				}
			}
			if (!backtrack) {
				// Go to the next character in the input string.
				let empty_br_match = 0;
				const st = T[state];
				if (st.state !== -1 && st.assertions & ASSERT_BACKREF) {
					// a back reference state: all its transitions have the
					// same back reference, matched instead of one character
					const bt = st.u;
					// the substring to match, with REG_NOSUB off
					tre_fill_pmatch(bt + 1, pmatch, tnfa.cflags & ~REG_NOSUB, tnfa, tags, pos);
					const so = pmatch[bt].rm_so;
					const eo = pmatch[bt].rm_eo;
					const bt_len = eo - so;
					// strncmp ((const char *)string + so, str_byte - 1, bt_len)
					let result = 0;
					for (let k = 0; k < bt_len; k++) {
						const a = at(string, so + k), b = at(string, str_byte - 1 + k);
						if (a !== b || !a) {
							result = a - b;
							break;
						}
					}
					if (result === 0) {
						// Back reference matched.  Check for infinite loop.
						if (bt_len === 0) empty_br_match = 1;
						if (empty_br_match && states_seen[st.state_id]) {
							backtrack = true;
						} else {
							states_seen[st.state_id] = empty_br_match;
							// Advance in input string and resync prev_c, next_c and pos.
							str_byte += bt_len - 1;
							pos += bt_len - 1;
							GET_NEXT_WCHAR();
						}
					} else {
						backtrack = true;
					}
				} else {
					// Check for end of string.
					if (next_c === 0) backtrack = true;
					// Read the next character.
					else GET_NEXT_WCHAR();
				}
			}
			if (!backtrack) {
				let next_state = -1;
				for (let t = state; T[t].state !== -1; t++) {
					const trans_i = T[t];
					if (trans_i.code_min <= prev_c && trans_i.code_max >= prev_c) {
						if (trans_i.assertions &&
							(CHECK_ASSERTIONS(trans_i.assertions, pos, prev_c, next_c, reg_notbol, reg_noteol, reg_newline) ||
								CHECK_CHAR_CLASSES(trans_i, tnfa, prev_c)))
							continue;
						if (next_state === -1) {
							// First matching transition.
							next_state = trans_i.state;
							next_tags = trans_i.tags;
						} else {
							// Second matching transition: pushed so a backtrack
							// can take it instead of the first one
							BT_STACK_PUSH(trans_i.state, trans_i.state_id);
							const tmp = trans_i.tags;
							for (let k = 0; tmp && tmp[k] >= 0; k++) stack.item.tags[tmp[k]] = pos;
						}
					}
				}
				if (next_state !== -1) {
					// Matching transitions were found.  Take the first one.
					state = next_state;
					// Update the tag values.
					if (next_tags) for (let k = 0; next_tags[k] >= 0; k++) tags[next_tags[k]] = pos;
					continue;
				}
			}
			// backtrack: no matching transition
			backtrack = false;
			if (stack.prev) {
				if (T[stack.item.state].assertions & ASSERT_BACKREF) states_seen[stack.item.state_id] = 0;
				BT_STACK_POP();
			} else if (match_eo < 0) {
				// Try starting from a later position in the input string.
				if (next_c === 0) break retry;
				next_c = next_c_start;
				str_byte = str_byte_start;
				continue retry;
			} else {
				break retry;
			}
		}
	}

	out.eo = match_eo;
	return match_eo >= 0 ? REG_OK : REG_NOMATCH;
}

// from regexec.c: the regmatch_t array from the tag values and match end
function tre_fill_pmatch(nmatch: number, pmatch: Regmatch[] | null, cflags: number, tnfa: Tnfa, tags: Int32Array | null, match_eo: number): void {
	let i = 0;
	if (match_eo >= 0 && !(cflags & REG_NOSUB)) {
		// Construct submatch offsets from the tags.
		const submatch_data = tnfa.submatch_data!;
		while (i < tnfa.num_submatches && i < nmatch) {
			const pm = pmatch![i];
			if (submatch_data[i].so_tag === tnfa.end_tag) pm.rm_so = match_eo;
			else pm.rm_so = tags![submatch_data[i].so_tag];
			if (submatch_data[i].eo_tag === tnfa.end_tag) pm.rm_eo = match_eo;
			else pm.rm_eo = tags![submatch_data[i].eo_tag];
			// an unused endpoint: the submatch was not part of the match
			if (pm.rm_so === -1 || pm.rm_eo === -1) pm.rm_so = pm.rm_eo = -1;
			i++;
		}
		// Reset the submatches not within all of their parent submatches.
		i = 0;
		while (i < tnfa.num_submatches && i < nmatch) {
			const parents = submatch_data[i].parents;
			if (parents != null) {
				for (let j = 0; parents[j] >= 0; j++) {
					if (pmatch![i].rm_so < pmatch![parents[j]].rm_so || pmatch![i].rm_eo > pmatch![parents[j]].rm_eo)
						pmatch![i].rm_so = pmatch![i].rm_eo = -1;
				}
			}
			i++;
		}
	}
	while (i < nmatch) {
		pmatch![i].rm_so = -1;
		pmatch![i].rm_eo = -1;
		i++;
	}
}

// regexec (): PMATCH holds at least NMATCH entries
export function regexec(preg: Regex, string: string, nmatch: number, pmatch: Regmatch[] | null, eflags: number): number {
	const tnfa = preg.__opaque!;
	let status;
	let tags: Int32Array | null = null;
	const out = { eo: -1 };
	if (tnfa.cflags & REG_NOSUB) nmatch = 0;
	if (tnfa.num_tags > 0 && nmatch > 0) tags = new Int32Array(tnfa.num_tags);

	// Dispatch to the appropriate matcher.
	if (tnfa.have_backrefs) status = tre_tnfa_run_backtrack(tnfa, string, tags, eflags, out);
	else status = tre_tnfa_run_parallel(tnfa, string, tags, eflags, out);

	// A match was found, so fill the submatch registers.
	if (status === REG_OK) tre_fill_pmatch(nmatch, pmatch, tnfa.cflags, tnfa, tags, out.eo);
	return status;
}
