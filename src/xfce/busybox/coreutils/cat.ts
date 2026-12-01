// BusyBox 1.37.0, coreutils/cat.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III; catv (C) 2006 Rob Landley.
// Configured FEATURE_CATN and FEATURE_CATV, no FEATURE_CLEAN_UP.
import { read } from '../runtime/libc.ts';
import { O_RDONLY } from '../runtime/syscalls.ts';
import { getopt_long, go } from '../runtime/getopt.ts';
import { fputs, fflush, stdout } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_cat } from '../libbb/bb_cat.ts';
import { visible } from '../libbb/printable.ts';
import { open_or_warn } from '../libbb/xfuncs_printf.ts';
import { print_numbered_lines, type NumberState } from '../libbb/print_numbered_lines.ts';
import { bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';

const CAT_OPT_e = 1, CAT_OPT_t = 2, CAT_OPT_v = 4;
const CAT_OPT_n = 16, CAT_OPT_b = 32;

function fflush_stdout_and_exit(retval: number): number {
	if (fflush(stdout)) bb_simple_perror_msg_and_die('standard output');
	return retval;
}

function catv(opts: number, argv: string[]): number {
	let retval = 0;
	let eol_seen = !!(opts & (CAT_OPT_n | CAT_OPT_b));
	const eol_char = eol_seen ? 10 : 0x100;
	const skip_num_on = opts & CAT_OPT_b ? 10 : 0x100;
	let lineno = 0;
	const buffer = new Uint8Array(1024);
	for (const name of argv) {
		const fd = name === '-' ? 0 : open_or_warn(name, O_RDONLY);
		if (fd < 0) {
			retval = 1;
			continue;
		}
		for (;;) {
			const res = read(fd, buffer);
			if (res < 0) retval = 1;
			if (res <= 0) break;
			for (let i = 0; i < res; i++) {
				const c = buffer[i];
				if (eol_seen && c !== skip_num_on) {
					lineno = (lineno + 1) >>> 0;
					fputs(String(lineno).padStart(6) + '  ', stdout);
				}
				eol_seen = c === eol_char;
				fputs(visible(c, opts), stdout);
			}
		}
	}
	return fflush_stdout_and_exit(retval);
}

export function cat_main(argc: number, argv: string[]): number {
	let opts = 0;
	go.optind = 0;
	for (;;) {
		const c = getopt_long(argc, argv, 'etvAnbu', null);
		if (c === -1) break;
		const i = 'etvAnbu'.indexOf(String.fromCharCode(c));
		if (i < 0) bb_show_usage();
		opts |= i === 3 ? CAT_OPT_e | CAT_OPT_t | CAT_OPT_v : 1 << i;
	}
	argv = argv.slice(go.optind);
	if (!argv.length) argv = ['-'];
	if (opts & 7) return catv(opts, argv);
	if (opts & (CAT_OPT_n | CAT_OPT_b)) {
		const ns: NumberState = {
			width: 6, start: 1, inc: 1, sep: '\t', empty_str: null,
			all: !(opts & CAT_OPT_b), nonempty: !!(opts & CAT_OPT_b),
		};
		let exitcode = 0;
		for (const name of argv) exitcode |= print_numbered_lines(ns, name);
		return fflush_stdout_and_exit(exitcode);
	}
	return bb_cat(argv);
}
