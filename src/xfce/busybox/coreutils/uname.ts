// BusyBox 1.37.0, coreutils/uname.c (GPL-2.0-or-later).
// Copyright (C) 1989-1999 Free Software Foundation, Inc.
// BB_ARCH, FEDORA_COMPAT and sparc-specific handling are disabled.
import { uname } from '../runtime/libc.ts';
import { getopt_long, go, no_argument } from '../runtime/getopt.ts';
import { puts, fflush, stdout } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';

const options = 'snrvmpioa';
const longopts = [
	['all', 'a'], ['kernel-name', 's'], ['nodename', 'n'],
	['kernel-release', 'r'], ['release', 'r'], ['kernel-version', 'v'],
	['machine', 'm'], ['processor', 'p'], ['hardware-platform', 'i'],
	['operating-system', 'o'],
].map(([name, c]) => ({ name, has_arg: no_argument, val: c.charCodeAt(0) }));

export function uname_main(argc: number, argv: string[]): number {
	let toprint = 0;
	let unknown = 'unknown';
	go.optind = 0;
	for (;;) {
		const c = getopt_long(argc, argv, options, longopts);
		if (c === -1) break;
		const bit = options.indexOf(String.fromCharCode(c));
		if (bit < 0) bb_show_usage();
		toprint |= 1 << bit;
	}
	if (argv[go.optind] !== undefined) bb_show_usage();
	if (toprint & 256) {
		toprint = 255;
		unknown = '';
	}
	if (!toprint) toprint = 1;
	const u = uname();
	if (!u) bb_simple_perror_msg_and_die('uname');
	const fields = [u.sysname, u.nodename, u.release, u.version, u.machine, unknown, unknown, ''];
	puts(fields.filter((field, i) => field && (toprint & (1 << i))).join(' '));
	if (fflush(stdout)) bb_simple_perror_msg_and_die('standard output');
	return 0;
}
