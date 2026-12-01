// BusyBox 1.37.0, coreutils/od.c (GPL-2.0-or-later).
// Copyright (C) 1990 The Regents of the University of California.
// DESKTOP is off, so this is the small od on libbb/dump.c, not
// od_bloaty.c. wasm32: ULONG_MAX is 0xffffffff, so -I, -L and -l are -i.
import { getopt, go } from '../runtime/getopt.ts';
import { strtol } from '../runtime/strtol.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { alloc_dumper, bb_dump_add, bb_dump_dump, ALL } from '../libbb/dump.ts';
import type { dumper_t } from '../libbb/dump.ts';

const isdigit = (c: string | undefined): boolean => c !== undefined && c >= '0' && c <= '9';
const isxdigit = (c: string | undefined): boolean => c !== undefined && /[0-9a-fA-F]/.test(c);

// ARGV[ARGI] is **argvp; the new ARGI is returned
function odoffset(dumper: dumper_t, argc: number, argv: string[], argi: number): number {
	// The offset syntax of od(1) was genuinely bizarre.  First, if it
	// started with a plus it had to be an offset.  Otherwise, if there
	// were at least two arguments, a number or lower-case 'x' followed by
	// a number makes it an offset.  By default it was octal; if it started
	// with 'x' or '0x' it was hex.  If it ended in a '.', it was decimal.
	// If a 'b' or 'B' was appended, it multiplied the number by 512 or
	// 1024 byte units.  There was no way to assign a block count to a hex
	// offset.
	// We assumes it's a file if the offset is bad.
	const s = argv[argi];
	if (s == null) return argi; // hey someone is probably piping to us ...

	if (s[0] !== '+' && (argc < 2 || (!isdigit(s[0]) && (s[0] !== 'x' || !isxdigit(s[1]))))) return argi;

	let base = 0;
	let p = 0;
	// skip over leading '+', 'x[0-9a-fA-f]' or '0x', and set base.
	if (s[p] === '+') ++p;
	if (s[p] === 'x' && isxdigit(s[p + 1])) {
		++p;
		base = 16;
	} else if (s[p] === '0' && s[p + 1] === 'x') {
		p += 2;
		base = 16;
	}

	// skip over the number
	const num = p;
	if (base === 16) while (isxdigit(s[p])) ++p;
	else while (isdigit(s[p])) ++p;

	// check for no number
	if (num === p) return argi;

	// if terminates with a '.', base is decimal
	if (s[p] === '.') {
		if (base) return argi;
		base = 10;
	}

	const r = strtol(s.slice(num), base ? base : 8);
	dumper.dump_skip = BigInt(r.value);

	// if end isn't the same as p, we got a non-octal digit
	if (num + r.end !== p) {
		dumper.dump_skip = 0n;
	} else {
		if (p < s.length) {
			if (s[p] === 'b') {
				dumper.dump_skip *= 512n;
				++p;
			} else if (s[p] === 'B') {
				dumper.dump_skip *= 1024n;
				++p;
			}
		}
		if (p < s.length) {
			dumper.dump_skip = 0n;
		} else {
			++argi;
			// If the offset uses a non-octal base, the base of the offset
			// is changed as well.  This isn't pretty, but it's easy.
			const TYPE_OFFSET = 7;
			let x_or_d = '';
			if (base === 16) x_or_d = 'x';
			if (base === 10) x_or_d = 'd';
			if (x_or_d) {
				const fu1 = dumper.fshead!.nextfs!.nextfu!;
				fu1.fmt = fu1.fmt.slice(0, TYPE_OFFSET) + x_or_d + fu1.fmt.slice(TYPE_OFFSET + 1);
				const fu0 = dumper.fshead!.nextfu!;
				fu0.fmt = fu0.fmt.slice(0, TYPE_OFFSET) + x_or_d + fu0.fmt.slice(TYPE_OFFSET + 1);
			}
		}
	}
	return argi;
}

// bb_dump_add ():
// A format string contains format units separated by [optional] whitespace.
// A format unit contains up to three items: an iteration count, a byte
// count, and a format. The iteration count is an optional integer
// (default 1). Each format is applied iteration count times. The byte
// count is an optional integer. It defines the number of bytes to be
// interpreted by each iteration of the format. If an iteration count
// and/or a byte count is specified, a slash must be placed after the
// iteration count and/or before the byte count to disambiguate them. The
// printf-style format is required and must be surrounded by " "s.
// (Below, each string contains two format units)
const add_strings = [
	'16/1 " %3_u"' + '"\n"', // 0: a
	'8/2 " %06o"' + '"\n"', // 1: B (undocumented in od), o
	'16/1 " %03o"' + '"\n"', // 2: b
	'16/1 " %3_c"' + '"\n"', // 3: c
	'8/2 " %5u"' + '"\n"', // 4: d
	'4/4 " %10u"' + '"\n"', // 5: D
	'2/8 " %24.14e"' + '"\n"', // 6: e (undocumented in od), F
	'4/4 " %15.7e"' + '"\n"', // 7: f
	'4/4 " %08x"' + '"\n"', // 8: H, X
	'8/2 " %04x"' + '"\n"', // 9: h, x
	'4/4 " %11d"' + '"\n"', // 10: i
	'4/4 " %011o"' + '"\n"', // 11: O
	'8/2 " %6d"' + '"\n"', // 12: s
];
// -I,L,l: depend on word width of the arch (what is "long"?); 32-bit
// arch: -I,L,l are the same as -i
const L_ = 10;

const od_opts = 'aBbcDdeFfHhIiLlOoXxsv';

const od_o2si = [
	0, 1, 2, 3, 5, // aBbcD
	4, 6, 6, 7, 8, // deFfH
	9, L_, 10, L_, L_, // hIiLl
	11, 1, 8, 9, 12, // OoXxs
];

export function od_main(argc: number, argv: string[]): number {
	let ch: number;
	let first = 1;
	const dumper = alloc_dumper();

	go.optind = 0;
	while ((ch = getopt(argc, argv, od_opts)) > 0) {
		const p = od_opts.indexOf(String.fromCharCode(ch));
		if (ch === 118) { // v
			dumper.dump_vflag = ALL;
		} else if (p >= 0) {
			if (first) {
				first = 0;
				bb_dump_add(dumper, '"%07.7_Ao\n"');
				bb_dump_add(dumper, '"%07.7_ao"');
			} else {
				bb_dump_add(dumper, '"       "');
			}
			bb_dump_add(dumper, add_strings[od_o2si[p]]);
		} else { // P, p, w, or other unhandled
			bb_show_usage();
		}
	}
	if (!dumper.fshead) {
		bb_dump_add(dumper, '"%07.7_Ao\n"');
		bb_dump_add(dumper, '"%07.7_ao"');
		bb_dump_add(dumper, add_strings[1]); // -o format is default
	}
	dumper.od_eofstring = '\n';

	argc -= go.optind;
	const argi = odoffset(dumper, argc, argv, go.optind);

	return bb_dump_dump(dumper, argv, argi);
}
