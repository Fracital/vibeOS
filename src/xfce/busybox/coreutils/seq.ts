// BusyBox 1.37.0, coreutils/seq.c (GPL-2.0-or-later).
// Copyright (C) 2004, Glenn McGrath.
// LOCALE_SUPPORT is off: no setlocale (LC_NUMERIC) calls.
import { errnoState } from '../runtime/module.ts';
import { strtod_errno } from '../runtime/strtod.ts';
import { printf } from '../runtime/printf.ts';
import { getopt32 } from '../libbb/getopt32.ts';
import { go } from '../runtime/getopt.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_putchar, fflush_all } from '../libbb/xfuncs_printf.ts';

const OPT_w = 1 << 0;

export function seq_main(argc: number, argv: string[]): number {
	const opt_s = { v: '\n' as string | null };
	// A negative number argument ends the options: getopt32 sees argv
	// cut at the first one (a NULL in upstream's argv).
	let n = 0;
	for (;;) {
		const saved = argv[++n];
		if (saved === undefined) break;
		if (saved[0] !== '-') continue;
		const c = saved.charCodeAt(1);
		if (c === 46 || (c >= 48 && c <= 57)) break;
	}
	const opt = getopt32(argv.slice(0, n), '+ws:', opt_s);
	argc -= go.optind;
	argv = argv.slice(go.optind);
	let first = 1, increment = 1, last = 0;
	errnoState.errno = 0;
	// the case labels fall through as upstream's switch does
	let ok = false;
	if (argc >= 1 && argc <= 3) {
		let pp: { value: number; end: number };
		let a: string;
		if (argc === 3) {
			a = argv[1];
			pp = strtod_errno(a);
			increment = pp.value;
			errnoState.errno |= a.charCodeAt(pp.end) || 0;
		}
		if (argc >= 2) {
			a = argv[0];
			pp = strtod_errno(a);
			first = pp.value;
			errnoState.errno |= a.charCodeAt(pp.end) || 0;
		}
		a = argv[argc - 1];
		pp = strtod_errno(a);
		last = pp.value;
		ok = !errnoState.errno && pp.end >= a.length;
	}
	if (!ok) bb_show_usage();
	let width = 0, frac_part = 0;
	for (let i = 0; ; ) {
		const dot = argv[i].indexOf('.');
		const w = dot < 0 ? argv[i].length : dot;
		const f = dot < 0 ? 0 : argv[i].length - dot;
		if (width < w) width = w;
		i++;
		if (argv[i] === undefined) break;
		// coreutils ignores the fraction digits of the last argument
		if (frac_part < f) frac_part = f;
	}
	if (frac_part) {
		frac_part--;
		if (frac_part) width += frac_part + 1;
	}
	if (!(opt & OPT_w)) width = 0;
	let sep = '';
	let v = first;
	n = 0;
	while (increment >= 0 ? v <= last : v >= last) {
		if (printf('%s%0*.*f', sep, width, frac_part, v) < 0) break;
		sep = opt_s.v!;
		// v += increment would accumulate rounding errors
		n = (n + 1) >>> 0;
		v = first + n * increment;
	}
	if (n) bb_putchar(10);
	return fflush_all();
}
