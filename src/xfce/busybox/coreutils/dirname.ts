// BusyBox 1.37.0, coreutils/dirname.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 Erik Andersen.
// dirname path manipulation follows musl src/misc/dirname.c.
import { bb_show_usage } from '../libbb/appletlib.ts';
import { puts, fflush } from '../runtime/stdio.ts';

export function dirname(path: string): string {
	let i = path.length - 1;
	while (i >= 0 && path[i] === '/') i--;
	if (i < 0) return path.length ? '/' : '.';
	while (i >= 0 && path[i] !== '/') i--;
	if (i < 0) return '.';
	while (i > 0 && path[i - 1] === '/') i--;
	return path.slice(0, i || 1);
}

export function dirname_main(_argc: number, argv: string[]): number {
	argv = argv.slice(argv[1] === '--' ? 2 : 1);
	if (argv.length !== 1) bb_show_usage();
	puts(dirname(argv[0]));
	return fflush(null);
}
