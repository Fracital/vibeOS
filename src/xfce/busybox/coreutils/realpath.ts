// BusyBox 1.37.0, coreutils/realpath.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III (output/error handling).
import { puts, fflush, stdout } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { xmalloc_realpath_coreutils } from '../libbb/xreadlink.ts';
import { bb_simple_perror_msg, bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';

export function realpath_main(argc: number, argv: string[]): number {
	if (argc < 2) bb_show_usage();
	let retval = 0;
	for (const name of argv.slice(1)) {
		const resolved = xmalloc_realpath_coreutils(name);
		if (resolved !== null) puts(resolved);
		else {
			retval = 1;
			bb_simple_perror_msg(name);
		}
	}
	if (fflush(stdout)) bb_simple_perror_msg_and_die('standard output');
	return retval;
}
