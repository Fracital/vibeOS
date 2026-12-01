// BusyBox 1.37.0, util-linux/hexdump.c (GPL-2.0-or-later).
// Copyright (C) 1989 The Regents of the University of California.
// HD is off, so this is hexdump only.
import { getopt, go } from '../runtime/getopt.ts';
import { fclose } from '../runtime/stdio.ts';
import { sprintf } from '../runtime/printf.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { alloc_dumper, bb_dump_add, bb_dump_dump, ALL } from '../libbb/dump.ts';
import type { dumper_t } from '../libbb/dump.ts';
import { xfopen_for_read } from '../libbb/wfopen.ts';
import { xmalloc_fgetline } from '../libbb/get_line_from_file.ts';
import { skip_whitespace } from '../libbb/skip_whitespace.ts';
import { xatoi_positive, xstrtoull_range_sfx, bkm_suffixes } from '../libbb/xatonum.ts';

const OFF_T_MAX = 0x7fffffffffffffffn;

function bb_dump_addfile(dumper: dumper_t, name: string): void {
	const fp = xfopen_for_read(name);
	let buf: string | null;
	while ((buf = xmalloc_fgetline(fp)) != null) {
		const nul = buf.indexOf('\0');
		if (nul >= 0) buf = buf.slice(0, nul);
		const p = skip_whitespace(buf);
		if (p < buf.length && buf[p] !== '#') bb_dump_add(dumper, buf.slice(p));
	}
	fclose(fp);
}

const add_strings = [
	'16/1 " %03o', // b
	'16/1 " %3_c', // c
	'8/2 "   %05u', // d
	'8/2 "  %06o', // o
	'8/2 "    %04x', // x
];

function add_format(dumper: dumper_t, fmt: string): void {
	const fmtbuf = sprintf('"%%07_ax"' + '%s"' + '"\n"', fmt);
	bb_dump_add(dumper, '"%07_Ax\n"');
	bb_dump_add(dumper, fmtbuf);
}

const hexdump_opts = 'bcdoxCe:f:n:s:v';

export function hexdump_main(argc: number, argv: string[]): number {
	const dumper = alloc_dumper();
	let ch: number;

	// We cannot use getopt32: in hexdump options are cumulative.
	// E.g. "hexdump -C -C file" should dump each line twice
	go.optind = 0;
	while ((ch = getopt(argc, argv, hexdump_opts)) > 0) {
		const p = hexdump_opts.indexOf(String.fromCharCode(ch));
		if (p < 0) bb_show_usage();
		if (p < 5) add_format(dumper, add_strings[p]);
		// Save a little bit of space below by omitting the 'else's.
		if (ch === 67) { // C
			bb_dump_add(dumper, '"%08_Ax\n"'); // final address line after dump
			// "address "   8 * " xx"  " "  8 * " xx"
			bb_dump_add(dumper, '"%08_ax "8/1 " %02x"" "8/1 " %02x"');
			// "  |ASCII...........|\n"
			bb_dump_add(dumper, '"  |"16/1 "%_p""|\n"');
		}
		if (ch === 101) bb_dump_add(dumper, go.optarg!); // e
		if (ch === 102) bb_dump_addfile(dumper, go.optarg!); // f
		if (ch === 110) dumper.dump_length = xatoi_positive(go.optarg!); // n
		if (ch === 115) { // s; compat: -s accepts hex numbers too
			dumper.dump_skip = xstrtoull_range_sfx(go.optarg!, 0, 0n, OFF_T_MAX, bkm_suffixes);
		}
		if (ch === 118) dumper.dump_vflag = ALL; // v
	}

	if (!dumper.fshead) add_format(dumper, '8/2 " %04x');

	return bb_dump_dump(dumper, argv, go.optind);
}
