// BusyBox 1.37.0, coreutils/sleep.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III. FANCY_SLEEP enabled, FLOAT_DURATION off.
import { sleep } from '../runtime/libc.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { parse_duration_str } from '../libbb/duration.ts';

export function sleep_main(_argc: number, argv: string[]): number {
	argv = argv.slice(argv[1] === '--' ? 2 : 1);
	if (!argv.length) bb_show_usage();
	if (argv[0].slice(0, 3).toLowerCase() === 'inf')
		for (;;) sleep(0x7fffffff);
	let duration = 0;
	for (const arg of argv) duration = (duration + parse_duration_str(arg)) >>> 0;
	sleep(duration);
	return 0;
}
