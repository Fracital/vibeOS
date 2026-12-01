// BusyBox 1.37.0, coreutils/readlink.c (GPL-2.0-or-later).
// Copyright (C) 2000,2001 Matt Kraai.
// FEATURE_READLINK_FOLLOW is off in this configuration.
import { getopt_long, go } from '../runtime/getopt.ts';
import { fputs, stdout, fflush } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { xmalloc_readlink_or_warn } from '../libbb/xreadlink.ts';
import { LOGMODE_NONE, V } from '../libbb/verror_msg.ts';
import { bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';

export function readlink_main(argc: number, argv: string[]): number {
	let no_newline = false;
	go.optind = 0;
	for (;;) {
		const c = getopt_long(argc, argv, 'n', null);
		if (c === -1) break;
		if (c !== 110) bb_show_usage();
		no_newline = true;
	}
	if (argc - go.optind !== 1) bb_show_usage();
	V.logmode = LOGMODE_NONE;
	const buf = xmalloc_readlink_or_warn(argv[go.optind]);
	if (buf === null) return 1;
	fputs(buf + (no_newline ? '' : '\n'), stdout);
	if (fflush(stdout)) bb_simple_perror_msg_and_die('standard output');
	return 0;
}
