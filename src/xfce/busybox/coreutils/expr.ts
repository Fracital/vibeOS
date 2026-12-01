// BusyBox 1.37.0, coreutils/expr.c (GPL-2.0-or-later).
// Copyright (C) 86, 1991-1997, 1999 Free Software Foundation, Inc.
// Copyright (c) 2000 Edward Betts <edward@debian.org>.
// Copyright (C) 2003-2005 Vladimir Oleynik <dzo@simtreas.ru>.
// EXPR_MATH_SUPPORT_64 is off: arith_t is long, 32 bits on wasm32, and
// STRTOL is strtol. Integer arithmetic wraps at 32 bits as the wasm build
// does. The ':' and match operators need regcomp/regexec (musl TRE in
// runtime/regex.ts, not ported yet).
import { _exit } from '../runtime/libc.ts';
import { strtol } from '../runtime/strtol.ts';
import { strcmp } from '../runtime/string.ts';
import { printf } from '../runtime/printf.ts';
import { puts } from '../runtime/stdio.ts';
import { regexec, regfree, REG_NOMATCH, type Regmatch } from '../runtime/regex.ts';
import { G as XG } from '../libbb/default_error_retval.ts';
import { bb_error_msg, bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { index_in_strings } from '../libbb/compare_string_array.ts';
import { xregcomp } from '../libbb/xregcomp.ts';
import { fflush_stdout_and_exit } from '../libbb/fflush_stdout_and_exit.ts';

const INTEGER = 0, STRING = 1;

interface VALUE {
	type: number;
	i: number;
	s: string;
}

const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);
// strlen () of a C string
const strlen = (s: string): number => {
	const nul = s.indexOf('\0');
	return nul < 0 ? s.length : nul;
};

const int_value = (i: number): VALUE => ({ type: INTEGER, i: i | 0, s: '' });
const str_value = (s: string): VALUE => ({ type: STRING, i: 0, s: s.slice(0, strlen(s)) });

// nonzero if V is a null string or a zero number
function nullv(v: VALUE): boolean {
	if (v.type === INTEGER) return v.i === 0;
	return v.s === '' || v.s === '0';
}

function tostring(v: VALUE): void {
	if (v.type === INTEGER) {
		v.s = String(v.i);
		v.type = STRING;
	}
}

// coerce V to an integer; false when it is not one
function toarith(v: VALUE): boolean {
	if (v.type === STRING) {
		// the empty string is not an integer; overflow is not checked
		const r = strtol(v.s, 10);
		if (r.end === 0 || at(v.s, r.end)) return false;
		v.i = r.value;
		v.type = INTEGER;
	}
	return true;
}

export function expr_main(_argc: number, argv: string[]): number {
	let args = 1;

	// str[0] + str[1] when the next token is exactly STR
	const nextarg = (str: string): number => {
		if (argv[args] === undefined || strcmp(argv[args], str) !== 0) return 0;
		return at(str, 0) + at(str, 1);
	};

	const cmp_common = (l: VALUE, r: VALUE, op: number): boolean => {
		let ll = l.i, rr = r.i;
		if (l.type === STRING || r.type === STRING) {
			tostring(l);
			tostring(r);
			ll = strcmp(l.s, r.s);
			rr = 0;
		}
		// ll - rr could overflow, so compare instead
		if (op === 60) return ll < rr;
		if (op === 60 + 61) return ll <= rr;
		if (op === 61 || op === 61 + 61) return ll === rr;
		if (op === 33 + 61) return ll !== rr;
		if (op === 62) return ll > rr;
		return ll >= rr;
	};

	const arithmetic_common = (l: VALUE, r: VALUE, op: number): number => {
		if (!toarith(l) || !toarith(r)) bb_simple_error_msg_and_die('non-numeric argument');
		const li = l.i, ri = r.i;
		if (op === 43) return (li + ri) | 0;
		if (op === 45) return (li - ri) | 0;
		if (op === 42) return Math.imul(li, ri);
		if (ri === 0) bb_simple_error_msg_and_die('division by zero');
		// LONG_MIN / -1 is undefined in C; the wasm build's i32.div_s traps
		// there, and the trap ends the process with status 1 without exit
		// handlers or a message (both reference artifacts)
		if (op === 47 && li === -0x80000000 && ri === -1) _exit(1);
		if (op === 47) return (li / ri) | 0;
		return li % ri | 0;
	};

	// the ':' operator: SV the string, PV the pattern
	const docolon = (sv: VALUE, pv: VALUE): VALUE => {
		const NMATCH = 2;
		let v: VALUE;
		tostring(sv);
		tostring(pv);
		if (pv.s[0] === '^') {
			bb_error_msg("warning: '%s': using '^' as the first character\n" +
				'of a basic regular expression is not portable; it is ignored', pv.s);
		}
		const re_regs: Regmatch[] = [];
		for (let k = 0; k < NMATCH; k++) re_regs.push({ rm_so: 0, rm_eo: 0 });
		const re_buffer = xregcomp(pv.s, 0);
		// expr anchors the match: it must start at offset 0
		if (regexec(re_buffer, sv.s, NMATCH, re_regs, 0) !== REG_NOMATCH && re_regs[0].rm_so === 0) {
			// were \(...\) used
			if (re_buffer.re_nsub > 0 && re_regs[1].rm_so >= 0) {
				v = str_value(sv.s.slice(re_regs[1].rm_so, re_regs[1].rm_eo));
			} else {
				v = int_value(re_regs[0].rm_eo);
			}
		} else {
			// no match: the right kind of null
			if (re_buffer.re_nsub > 0) v = str_value('');
			else v = int_value(0);
		}
		regfree(re_buffer);
		return v;
	};

	// bare operands and ( expr )
	const eval7 = (): VALUE => {
		if (argv[args] === undefined) bb_simple_error_msg_and_die('syntax error');
		if (nextarg('(')) {
			args++;
			const v = evalv();
			if (!nextarg(')')) bb_simple_error_msg_and_die('syntax error');
			args++;
			return v;
		}
		if (nextarg(')')) bb_simple_error_msg_and_die('syntax error');
		return str_value(argv[args++]);
	};

	// match, substr, index, length and quote
	const eval6 = (): VALUE => {
		const keywords = 'quote\0length\0match\0index\0substr\0';
		let l: VALUE = int_value(0);
		let v: VALUE = int_value(0);
		const key = argv[args] !== undefined ? index_in_strings(keywords, argv[args]) + 1 : 0;
		if (key === 0) return eval7();
		args++;
		if (key === 1) {
			if (argv[args] === undefined) bb_simple_error_msg_and_die('syntax error');
			return str_value(argv[args++]);
		}
		if (key === 2) {
			const r = eval6();
			tostring(r);
			v = int_value(strlen(r.s));
		} else l = eval6();
		if (key === 3) {
			const r = eval6();
			v = docolon(l, r);
		}
		if (key === 4) {
			const r = eval6();
			tostring(l);
			tostring(r);
			// strcspn () + 1, 0 when no byte of R is in L
			let n = 0;
			while (n < l.s.length && !r.s.includes(l.s[n])) n++;
			v = int_value(n + 1);
			if (v.i === strlen(l.s) + 1) v.i = 0;
		}
		if (key === 5) {
			const i1 = eval6();
			const i2 = eval6();
			tostring(l);
			if (!toarith(i1) || !toarith(i2) || i1.i > strlen(l.s) || i1.i <= 0 || i2.i <= 0) v = str_value('');
			else v = { type: STRING, i: 0, s: l.s.slice(i1.i - 1, i1.i - 1 + i2.i) };
		}
		return v;
	};

	// ':'
	const eval5 = (): VALUE => {
		let l = eval6();
		while (nextarg(':')) {
			args++;
			const r = eval6();
			l = docolon(l, r);
		}
		return l;
	};

	// *, / and %
	const eval4 = (): VALUE => {
		let l = eval5();
		for (;;) {
			let op = nextarg('*');
			if (!op) {
				op = nextarg('/');
				if (!op) {
					op = nextarg('%');
					if (!op) return l;
				}
			}
			args++;
			const r = eval5();
			l = int_value(arithmetic_common(l, r, op));
		}
	};

	// + and -
	const eval3 = (): VALUE => {
		let l = eval4();
		for (;;) {
			let op = nextarg('+');
			if (!op) {
				op = nextarg('-');
				if (!op) return l;
			}
			args++;
			const r = eval4();
			l = int_value(arithmetic_common(l, r, op));
		}
	};

	// comparisons
	const eval2 = (): VALUE => {
		let l = eval3();
		for (;;) {
			let op = 0;
			for (const o of ['<', '<=', '=', '==', '!=', '>=', '>']) {
				op = nextarg(o);
				if (op) break;
			}
			if (!op) return l;
			args++;
			const r = eval3();
			toarith(l);
			toarith(r);
			l = int_value(cmp_common(l, r, op) ? 1 : 0);
		}
	};

	// &
	const eval1 = (): VALUE => {
		let l = eval2();
		while (nextarg('&')) {
			args++;
			const r = eval2();
			if (nullv(l) || nullv(r)) l = int_value(0);
		}
		return l;
	};

	// |
	const evalv = (): VALUE => {
		let l = eval1();
		while (nextarg('|')) {
			args++;
			const r = eval1();
			if (nullv(l)) l = r;
		}
		return l;
	};

	// coreutils compat
	XG.xfunc_error_retval = 2;
	if (argv[args] === undefined) bb_simple_error_msg_and_die('too few arguments');
	const v = evalv();
	if (argv[args] !== undefined) bb_simple_error_msg_and_die('syntax error');
	if (v.type === INTEGER) printf('%ld\n', v.i);
	else puts(v.s);
	return fflush_stdout_and_exit(nullv(v) ? 1 : 0);
}
