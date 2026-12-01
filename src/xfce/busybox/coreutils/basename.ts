// BusyBox 1.37.0, coreutils/basename.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 Erik Andersen.
import { getopt_long, go } from '../runtime/getopt.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_get_last_path_component_strip } from '../libbb/get_last_path_component.ts';
import { full_write } from '../libbb/full_write.ts';

export function basename_main(argc: number, argv: string[]): number {
	let opts = 0;
	let suffix: string | null = null;
	go.optind = 0;
	for (;;) {
		const c = getopt_long(argc, argv, '+as:', null);
		if (c === -1) break;
		if (c === 97) opts |= 1;
		else if (c === 115) {
			opts |= 2;
			suffix = go.optarg;
		} else bb_show_usage();
	}
	argv = argv.slice(go.optind);
	if (!argv.length) bb_show_usage();
	let i = 0;
	do {
		let s = bb_get_last_path_component_strip(argv[i++]).last;
		if (!opts && i < argv.length) {
			suffix = argv[i];
			if (i + 1 < argv.length) bb_show_usage();
		}
		if (suffix !== null && s.length > suffix.length && s.endsWith(suffix))
			s = s.slice(0, s.length - suffix.length);
		s += '\n';
		if (full_write(1, s) !== s.length) return 1;
	} while (opts && i < argv.length);
	return 0;
}
