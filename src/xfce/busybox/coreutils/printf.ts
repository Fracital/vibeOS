// BusyBox 1.37.0, coreutils/printf.c (GPL-2.0-or-later).
// Copyright 1999 Dave Cinege.
// Portions copyright (C) 1990-1996 Free Software Foundation, Inc.
// HUSH_PRINTF is on, so the "usage: printf" branch of printf_main is kept;
// it only runs for a builtin, whose applet_name does not start with 'p'.
// wasm32: char * (4 bytes) is narrower than long long, so %s takes the
// string branch of print_direc. ARGV positions are indices: past the end
// is NULL.
import { errnoState } from '../runtime/module.ts';
import { fcntl } from '../runtime/libc.ts';
import { F_GETFL } from '../runtime/syscalls.ts';
import { printf } from '../runtime/printf.ts';
import { putchar } from '../runtime/stdio.ts';
import { strtod_errno } from '../runtime/strtod.ts';
import { ERANGE } from '../runtime/errno.ts';
import { app, bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg, bb_simple_error_msg } from '../libbb/verror_msg.ts';
import { bb_putchar } from '../libbb/xfuncs_printf.ts';
import { utoa } from '../libbb/xfuncs.ts';
import { skip_whitespace } from '../libbb/skip_whitespace.ts';
import { bb_process_escape_sequence } from '../libbb/process_escape_sequence.ts';
import { bb_strtoull, bb_strtoll, bb_strtoi } from '../libbb/bb_strtonum.ts';
import { skip_dash_dash } from '../libbb/single_argv.ts';

const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);
const isdigit = (c: number): boolean => ((c - 48) & 0xff) <= 9;
// the C string from index I (up to its NUL)
const cstr = (s: string, i: number): string => {
	const nul = s.indexOf('\0', i);
	return nul < 0 ? s.slice(i) : s.slice(i, nul);
};

type Converter<T> = (arg: string) => T;

function multiconvert<T>(arg: string, result: { v: T }, convert: Converter<T>): number {
	if (at(arg, 0) === 34 || at(arg, 0) === 39) arg = utoa(at(arg, 1));
	errnoState.errno = 0;
	result.v = convert(arg);
	if (errnoState.errno) {
		bb_error_msg("invalid number '%s'", arg);
		return 1;
	}
	return 0;
}

function conv_strtoull(arg: string): bigint {
	// bb_strtoull () alone does not take a leading '+'
	if (at(arg, 0) === 43) arg = arg.slice(1);
	let result = bb_strtoull(arg, 0).value;
	// coreutils 6.10 and bash 3.2 print '%x' -2 as fffffffffffffffe
	if (errnoState.errno) result = BigInt.asUintN(64, bb_strtoll(arg, 0).value);
	return result;
}

function conv_strtoll(arg: string): bigint {
	if (at(arg, 0) === 43) arg = arg.slice(1);
	return bb_strtoll(arg, 0).value;
}

function conv_strtod(arg: string): number {
	// leading whitespace and a lone "-" are accepted, as upstream does
	const r = strtod_errno(arg);
	if (at(arg, r.end)) {
		errnoState.errno = ERANGE;
		return 0;
	}
	return r.value;
}

// callers check errno to detect errors
function my_xstrtoull(arg: string): bigint {
	const result = { v: 0n };
	if (multiconvert(arg, result, conv_strtoull)) result.v = 0n;
	return result.v;
}
function my_xstrtoll(arg: string): bigint {
	const result = { v: 0n };
	if (multiconvert(arg, result, conv_strtoll)) result.v = 0n;
	return result.v;
}
function my_xstrtod(arg: string): number {
	const result = { v: 0 };
	multiconvert(arg, result, conv_strtod);
	return result.v;
}

// %b; 1 when \c cuts the output short
function print_esc_string(str: string): number {
	let i = 0;
	let c: number;
	while ((c = at(str, i)) !== 0) {
		i++;
		if (c === 92) {
			// %b also takes 4-digit octals of the form \0###
			if (at(str, i) === 48) {
				if (((at(str, i + 1) - 48) & 0xff) < 8) i++;
			} else if (at(str, i) === 99) {
				return 1;
			}
			const r = bb_process_escape_sequence(str, i);
			c = r.c;
			i = r.ptr;
		}
		putchar(c);
	}
	return 0;
}

function print_direc(format: string, field_width: number, precision: number, argument: string): void {
	const fmt_length = format.length;
	const have_prec = format.indexOf('.*');
	let have_width = format.indexOf('*');
	if (have_width >= 0 && have_width - 1 === have_prec) have_width = -1;
	// multiconvert sets errno = 0, but %s needs it cleared
	errnoState.errno = 0;
	let llv: bigint;
	const print_long = (): void => {
		if (have_width < 0) {
			if (have_prec < 0) printf(format, llv);
			else printf(format, precision, llv);
		} else {
			if (have_prec < 0) printf(format, field_width, llv);
			else printf(format, field_width, precision, llv);
		}
	};
	switch (format[fmt_length - 1]) {
		case 'c':
			printf(format, (at(argument, 0) << 24) >> 24);
			break;
		case 'd':
		case 'i':
			llv = my_xstrtoll(argument.slice(skip_whitespace(argument)));
			print_long();
			break;
		case 'o':
		case 'u':
		case 'x':
		case 'X':
			llv = my_xstrtoull(argument.slice(skip_whitespace(argument)));
			print_long();
			break;
		case 's':
			if (have_width < 0) {
				if (have_prec < 0) printf(format, argument, argument, argument);
				else printf(format, precision, argument, argument);
			} else {
				if (have_prec < 0) printf(format, field_width, argument, argument);
				else printf(format, field_width, precision, argument);
			}
			break;
		case 'f':
		case 'e':
		case 'E':
		case 'g':
		case 'G': {
			const dv = my_xstrtod(argument);
			if (have_width < 0) {
				if (have_prec < 0) printf(format, dv);
				else printf(format, precision, dv);
			} else {
				if (have_prec < 0) printf(format, field_width, dv);
				else printf(format, field_width, precision, dv);
			}
			break;
		}
	}
}

// the arguments of "%*.*f"; negative numbers are accepted (compat)
function get_width_prec(str: string): number {
	let v = bb_strtoi(str, 10).value;
	if (errnoState.errno) {
		bb_error_msg("invalid number '%s'", str);
		v = 0;
	}
	return v;
}

// Prints the text of FORMAT.s with ARGV from index AI for the
// directives; returns the advanced index (AI itself after \c, AI - 1 on
// a bad directive). The "lLhz" removal edits FORMAT.s in place, as
// upstream's overlapping_strcpy () edits argv[0] for the next round.
function print_formatted(format: { s: string }, argv: string[], ai: number, conv_err: { v: number }): number {
	const saved_argv = ai;
	for (let f = 0; at(format.s, f); ++f) {
		switch (at(format.s, f)) {
			case 37: {
				let direc_start = f++;
				let direc_length = 1;
				let field_width = 0, precision = 0;
				if (at(format.s, f) === 37) {
					bb_putchar(37);
					break;
				}
				if (at(format.s, f) === 98) {
					if (argv[ai] !== undefined) {
						// causes main () to exit
						if (print_esc_string(argv[ai])) return saved_argv;
						++ai;
					}
					break;
				}
				while (at(format.s, f) && '-+ #0'.includes(format.s[f])) {
					++f;
					++direc_length;
				}
				if (at(format.s, f) === 42) {
					++f;
					++direc_length;
					if (argv[ai] !== undefined) field_width = get_width_prec(argv[ai++]);
				} else {
					while (isdigit(at(format.s, f))) {
						++f;
						++direc_length;
					}
				}
				if (at(format.s, f) === 46) {
					++f;
					++direc_length;
					if (at(format.s, f) === 42) {
						++f;
						++direc_length;
						if (argv[ai] !== undefined) precision = get_width_prec(argv[ai++]);
					} else {
						while (isdigit(at(format.s, f))) {
							++f;
							++direc_length;
						}
					}
				}
				// coreutils takes even "%Llllhhzhhzd", so the size
				// modifiers go, repeatedly
				while ((at(format.s, f) | 0x20) === 108 || at(format.s, f) === 104 || at(format.s, f) === 122) {
					format.s = format.s.slice(0, f) + format.s.slice(f + 1);
				}
				const format_chars = 'diouxXfeEgGcs';
				const ch = at(format.s, f);
				const p = ch ? format_chars.indexOf(String.fromCharCode(ch)) : -1;
				// "printf %" needs the NUL check
				if (p < 0) {
					bb_error_msg('%s: invalid format', cstr(format.s, direc_start));
					// causes main () to exit with an error
					return saved_argv - 1;
				}
				++direc_length;
				let direc = format.s.slice(direc_start, direc_start + direc_length);
				// one of "diouxX": print it as long long
				if (p <= 5) direc = direc.slice(0, -1) + 'll' + direc[direc.length - 1];
				if (argv[ai] !== undefined) print_direc(direc, field_width, precision, argv[ai++]);
				else print_direc(direc, field_width, precision, '');
				conv_err.v |= errnoState.errno;
				break;
			}
			case 92: {
				if (at(format.s, ++f) === 99) return saved_argv;
				const r = bb_process_escape_sequence(format.s, f);
				bb_putchar(r.c);
				f = r.ptr;
				f--;
				break;
			}
			default:
				putchar(at(format.s, f));
		}
	}
	return ai;
}

export function printf_main(_argc: number, argv: string[]): number {
	// A closed stdout fails here, before stdio buffers anything it could
	// write out later (coreutils 6.10 compatible, no message)
	if (fcntl(1, F_GETFL) === -1) return 1;
	// "printf '-%s-\n' foo" works, as in coreutils
	argv = skip_dash_dash(argv);
	if (argv[0] === undefined) {
		if (app.applet_name[0] !== 'p') {
			bb_simple_error_msg('usage: printf FORMAT [ARGUMENT...]');
			// bash compat
			return 2;
		}
		bb_show_usage();
	}
	const format = { s: argv[0] };
	let argv2 = 1;
	let ai: number;
	const conv_err = { v: 0 };
	do {
		ai = argv2;
		argv2 = print_formatted(format, argv, ai, conv_err);
	} while (argv2 > ai && argv[argv2] !== undefined);
	// argv2 < ai: print_formatted failed; conv_err: an invalid number
	return argv2 < ai || conv_err.v ? 1 : 0;
}
