// BusyBox 1.37.0, coreutils/test.c (GPL-2.0-or-later).
// Copyright (c) 1988 Erik Baalbergen (public domain origin, ash),
// Kenneth Almquist, Erik Andersen, Vladimir Oleynik, Bernhard Reutner-Fischer.
// Configuration: TEST, TEST1 ([), TEST2 ([[, so BASH_TEST2 1), no
// FEATURE_TEST_64 (number_t is int, strtol). Ported in order: syntax,
// getn, newerf, olderf, equalf, check_operator, binop,
// initialize_group_array, is_a_group_member, test_eaccess, filstat, nexpr,
// aexpr, oexpr, primary, test_main. Excluded: TEST_DEBUG tracing.
// setjmp (leaving) is an exception here. argv is a JS array of C strings;
// "args" is an index into it.

import { bb_basename } from '../libbb/get_last_path_component.ts';
import { bb_error_msg, bb_simple_error_msg } from '../libbb/verror_msg.ts';
import { skip_whitespace } from '../libbb/skip_whitespace.ts';
import { index_in_strings } from '../libbb/compare_string_array.ts';
import { bb_getgroups } from '../libbb/bb_getgroups.ts';
import { strtol } from '../runtime/strtol.ts';
import { fnmatch } from '../runtime/fnmatch.ts';
import { regcomp, regexec, regfree, REG_EXTENDED } from '../runtime/regex.ts';
import * as L from '../runtime/libc.ts';
import * as S from '../runtime/syscalls.ts';

const EOI = 0, FILRD = 1, FILWR = 2, FILEX = 3, FILEXIST = 4, FILREG = 5, FILDIR = 6, FILCDEV = 7, FILBDEV = 8,
	FILFIFO = 9, FILSOCK = 10, FILSYM = 11, FILGZ = 12, FILTT = 13, FILSUID = 14, FILSGID = 15, FILSTCK = 16,
	FILNT = 17, FILOT = 18, FILEQ = 19, FILUID = 20, FILGID = 21, STREZ = 22, STRNZ = 23, STREQ = 24, STRNE = 25,
	STRLT = 26, STRGT = 27, REGEX = 28, INTEQ = 29, INTNE = 30, INTGE = 31, INTGT = 32, INTLE = 33, INTLT = 34,
	UNOT = 35, BAND = 36, BOR = 37, LPAREN = 38, RPAREN = 39, OPERAND = 40;
const is_int_op = (a: number) => ((a - INTEQ) & 0xff) <= 5;
const is_str_op = (a: number) => ((a - STREZ) & 0xff) <= 5;
const is_file_access = (a: number) => ((a - FILRD) & 0xff) <= 2;
const is_file_type = (a: number) => ((a - FILREG) & 0xff) <= 5;
const is_file_bit = (a: number) => ((a - FILSUID) & 0xff) <= 2;

const UNOP = 0, BINOP = 1, BUNOP = 2, BBINOP = 3, PAREN = 4;

interface Operator {
	op_num: number;
	op_type: number;
}

const ops_table: Operator[] = [
	[FILRD, UNOP], [FILWR, UNOP], [FILEX, UNOP], [FILEXIST, UNOP], [FILREG, UNOP], [FILDIR, UNOP],
	[FILCDEV, UNOP], [FILBDEV, UNOP], [FILFIFO, UNOP], [FILSUID, UNOP], [FILSGID, UNOP], [FILSTCK, UNOP],
	[FILGZ, UNOP], [FILTT, UNOP], [STREZ, UNOP], [STRNZ, UNOP], [FILSYM, UNOP], [FILUID, UNOP], [FILGID, UNOP],
	[FILSYM, UNOP], [FILSOCK, UNOP], [STREQ, BINOP], [STREQ, BINOP], [STRNE, BINOP], [STRLT, BINOP],
	[STRGT, BINOP], [REGEX, BINOP], [INTEQ, BINOP], [INTNE, BINOP], [INTGE, BINOP], [INTGT, BINOP],
	[INTLE, BINOP], [INTLT, BINOP], [FILNT, BINOP], [FILOT, BINOP], [FILEQ, BINOP], [UNOT, BUNOP],
	[BAND, BBINOP], [BOR, BBINOP], [BAND, BBINOP], [BOR, BBINOP], [LPAREN, PAREN], [RPAREN, PAREN],
].map(([op_num, op_type]) => ({ op_num, op_type }));

const ops_texts = ['-r', '-w', '-x', '-e', '-f', '-d', '-c', '-b', '-p', '-u', '-g', '-k', '-s', '-t', '-z', '-n',
	'-h', '-O', '-G', '-L', '-S', '=', '==', '!=', '<', '>', '=~', '-eq', '-ne', '-ge', '-gt', '-le', '-lt', '-nt',
	'-ot', '-ef', '!', '-a', '-o', '&&', '||', '(', ')'].map((s) => s + '\0').join('') + '\0';

class Leaving {
	value: number;
	constructor(value: number) {
		this.value = value;
	}
}

interface Statics {
	argv: (string | null)[];
	args: number;
	last_operator: Operator;
	group_array: number[] | null;
	ngroups: number;
	bash_test2: boolean;
}

let S_: Statics;
const no_op: Operator = { op_num: 0xff, op_type: 0xff };
const arg = (i: number): string | null => S_.argv[i] ?? null;

function syntax(op: string | null, msg: string): never {
	if (op && op.length && op[0] !== '\0') bb_error_msg('%s: %s', op, msg);
	else bb_error_msg('%s', msg);
	throw new Leaving(2);
}

function getn(s: string): number {
	L.setErrno(0);
	const r = strtol(s, 10);
	if (L.errno() !== 0) syntax(s, 'out of range');
	if (r.end === 0 || skip_whitespace(s, r.end) < s.length) syntax(s, 'bad number');
	return r.value;
}

function newerf(f1: string, f2: string): boolean {
	const b1 = L.stat(f1), b2 = b1 ? L.stat(f2) : null;
	return b1 != null && b2 != null && b1.mtim.sec > b2.mtim.sec;
}

function olderf(f1: string, f2: string): boolean {
	const b1 = L.stat(f1), b2 = b1 ? L.stat(f2) : null;
	return b1 != null && b2 != null && b1.mtim.sec < b2.mtim.sec;
}

function equalf(f1: string, f2: string): boolean {
	const b1 = L.stat(f1), b2 = b1 ? L.stat(f2) : null;
	return b1 != null && b2 != null && b1.dev === b2.dev && b1.ino === b2.ino;
}
void newerf;
void olderf;
void equalf;

function check_operator(s: string | null): number {
	S_.last_operator = no_op;
	if (s == null) return EOI;
	const n = index_in_strings(ops_texts, s);
	if (n < 0) return OPERAND;
	if (ops_table[n].op_num === REGEX && !S_.bash_test2) return OPERAND;
	if (ops_table[n].op_num === BAND || ops_table[n].op_num === BOR) {
		if (S_.bash_test2 === (s[0] === '-')) return OPERAND;
	}
	S_.last_operator = ops_table[n];
	return ops_table[n].op_num;
}

// strcmp () of C strings
function strcmp(a: string, b: string): number {
	const na = a.indexOf('\0'), nb = b.indexOf('\0');
	if (na >= 0) a = a.slice(0, na);
	if (nb >= 0) b = b.slice(0, nb);
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) {
		const d = a.charCodeAt(i) - b.charCodeAt(i);
		if (d) return d;
	}
	return a.length - b.length;
}

function binop(): number {
	const opnd1 = arg(S_.args)!;
	check_operator(arg(++S_.args));
	const op = S_.last_operator;
	const opnd2 = arg(++S_.args);
	if (opnd2 == null) syntax(arg(S_.args - 1), 'argument expected');
	if (is_int_op(op.op_num)) {
		const val1 = getn(opnd1);
		const val2 = getn(opnd2);
		if (op.op_num === INTEQ) return +(val1 === val2);
		if (op.op_num === INTNE) return +(val1 !== val2);
		if (op.op_num === INTGE) return +(val1 >= val2);
		if (op.op_num === INTGT) return +(val1 > val2);
		if (op.op_num === INTLE) return +(val1 <= val2);
		return +(val1 < val2);
	}
	if (S_.bash_test2) {
		if (op.op_num === STREQ) return +(fnmatch(opnd2, opnd1, 0) === 0);
		if (op.op_num === STRNE) return +(fnmatch(opnd2, opnd1, 0) !== 0);
		if (op.op_num === REGEX) {
			const re = regcomp(opnd2, REG_EXTENDED);
			if (re.err) throw new Leaving(2);
			const val1 = regexec(re.re!, opnd1, 0, null, 0);
			regfree(re.re!);
			return +(val1 === 0);
		}
	}
	if (is_str_op(op.op_num)) {
		const val1 = strcmp(opnd1, opnd2);
		if (op.op_num === STREQ) return +(val1 === 0);
		if (op.op_num === STRNE) return +(val1 !== 0);
		if (op.op_num === STRLT) return +(val1 < 0);
		return +(val1 > 0);
	}
	const b1 = L.stat(opnd1);
	const b2 = b1 ? L.stat(opnd2) : null;
	if (!b1 || !b2) return 0;
	if (op.op_num === FILNT) return +(b1.mtim.sec > b2.mtim.sec);
	if (op.op_num === FILOT) return +(b1.mtim.sec < b2.mtim.sec);
	return +(b1.dev === b2.dev && b1.ino === b2.ino);
}

function initialize_group_array(): void {
	const r = bb_getgroups();
	S_.group_array = r;
	S_.ngroups = r.length;
}

function is_a_group_member(gid: number): boolean {
	if (gid === L.getgid() || gid === L.getegid()) return true;
	if (S_.ngroups === 0) initialize_group_array();
	for (let i = 0; i < S_.ngroups; i++) if (gid === S_.group_array![i]) return true;
	return false;
}

function test_eaccess(st: L.Stat, mode: number): number {
	const euid = L.geteuid();
	if (euid === 0) {
		if (mode !== S.X_OK) return 0;
		if (st.mode & (0o100 | 0o010 | 0o001)) return 0;
	}
	if (st.uid === euid) mode <<= 6;
	else if (is_a_group_member(st.gid)) mode <<= 3;
	if (st.mode & mode) return 0;
	return -1;
}

function filstat(nm: string, mode: number): number {
	let i = 0;
	if (mode === FILSYM) {
		const s = L.lstat(nm);
		if (s) return +((s.mode & S.S_IFMT) === S.S_IFLNK);
		return 0;
	}
	const s = L.stat(nm);
	if (s == null) return 0;
	if (mode === FILEXIST) return 1;
	if (is_file_access(mode)) {
		if (mode === FILRD) i = S.R_OK;
		if (mode === FILWR) i = S.W_OK;
		if (mode === FILEX) i = S.X_OK;
		return +(test_eaccess(s, i) === 0);
	}
	if (is_file_type(mode)) {
		if (mode === FILREG) i = S.S_IFREG;
		if (mode === FILDIR) i = S.S_IFDIR;
		if (mode === FILCDEV) i = S.S_IFCHR;
		if (mode === FILBDEV) i = S.S_IFBLK;
		if (mode === FILFIFO) i = S.S_IFIFO;
		if (mode === FILSOCK) i = S.S_IFSOCK;
		return +((s.mode & S.S_IFMT) === i);
	}
	if (is_file_bit(mode)) {
		if (mode === FILSUID) i = 0o4000;
		if (mode === FILSGID) i = 0o2000;
		if (mode === FILSTCK) i = 0o1000;
		return +((s.mode & i) !== 0);
	}
	if (mode === FILGZ) return +(s.size > 0);
	if (mode === FILUID) return +(s.uid === L.geteuid());
	if (mode === FILGID) return +(s.gid === L.getegid());
	return 1;
}

function nexpr(n: number): number {
	if (n === UNOT) {
		n = check_operator(arg(++S_.args));
		if (n === EOI) {
			S_.args--;
			return 1;
		}
		return +!nexpr(n);
	}
	return primary(n);
}

function aexpr(n: number): number {
	let res = nexpr(n);
	if (check_operator(arg(++S_.args)) === BAND) {
		res = +(aexpr(check_operator(arg(++S_.args))) && res);
		return res;
	}
	S_.args--;
	return res;
}

function oexpr(n: number): number {
	let res = aexpr(n);
	if (check_operator(arg(++S_.args)) === BOR) {
		res = +(oexpr(check_operator(arg(++S_.args))) || res);
		return res;
	}
	S_.args--;
	return res;
}

const first = (s: string | null): string => (s != null && s.length ? s[0] : '\0');

function primary(n: number): number {
	if (n === EOI) syntax(null, 'argument expected');
	if (n === LPAREN) {
		const res = oexpr(check_operator(arg(++S_.args)));
		if (check_operator(arg(++S_.args)) !== RPAREN) syntax(null, 'closing paren expected');
		return res;
	}
	const args0_op = S_.last_operator;
	if (check_operator(arg(S_.args + 1)) !== EOI) {
		if (arg(S_.args + 2) != null) {
			if (S_.last_operator.op_type === BINOP) return binop();
		}
	}
	if (args0_op.op_type === UNOP) {
		if (arg(S_.args + 1) != null) {
			S_.args++;
			if (n === STREZ) return +(first(arg(S_.args)) === '\0');
			if (n === STRNZ) return +(first(arg(S_.args)) !== '\0');
			if (n === FILTT) return L.isatty(getn(arg(S_.args)!));
			return filstat(arg(S_.args)!, n);
		}
	} else if (S_.last_operator.op_type === BINOP) {
		return binop();
	}
	return +(first(arg(S_.args)) !== '\0');
}

const LONE_CHAR = (s: string | null, c: string): boolean => s != null && s[0] === c && (s.length === 1 || s[1] === '\0');

export function test_main(argc: number, argv0: string[]): number {
	let res: number;
	let bt2 = false;
	const argv: (string | null)[] = argv0.slice();
	const arg0 = bb_basename(argv[0]!);
	if (arg0[0] === '[') {
		--argc;
		if (arg0.length === 1 || arg0[1] === '\0') {
			if (!LONE_CHAR(argv[argc], ']')) {
				bb_simple_error_msg('missing ]');
				return 2;
			}
		} else {
			if (strcmp(argv[argc] ?? '', ']]') !== 0) {
				bb_simple_error_msg('missing ]]');
				return 2;
			}
			bt2 = true;
		}
		argv[argc] = null;
		argv.length = argc;
	}
	S_ = { argv, args: 0, last_operator: no_op, group_array: null, ngroups: 0, bash_test2: bt2 };
	try {
		let a = 1;
		S_.args = a;
		let negate = 0;
		const at = (i: number) => argv[a + i] ?? null;
		for (;;) {
			if (at(0) == null) {
				return 1 ^ negate;
			}
			if (at(1) == null) {
				return +(first(at(0)) === '\0') ^ negate;
			}
			if (at(2) != null) {
				if (at(3) == null) {
					check_operator(at(1));
					if (S_.last_operator.op_type === BINOP) {
						S_.args = a;
						res = +(binop() === 0);
						return res ^ negate;
					}
				} else if (at(4) == null) {
					if (LONE_CHAR(at(0), '(') && LONE_CHAR(at(3), ')')) {
						argv[a + 3] = null;
						a++;
					}
				}
			}
			if (LONE_CHAR(at(0), '!')) {
				a++;
				negate ^= 1;
				continue;
			}
			break;
		}
		// args was set to the first argument before the special cases,
		// which move argv only: the general parser starts there again
		S_.args = 1;
		res = +!oexpr(check_operator(arg(S_.args)));
		if (arg(S_.args) != null && arg(++S_.args) != null) {
			bb_error_msg('%s: unknown operand', arg(S_.args));
			res = 2;
		}
		return res;
	} catch (e) {
		if (e instanceof Leaving) return e.value;
		throw e;
	}
}
