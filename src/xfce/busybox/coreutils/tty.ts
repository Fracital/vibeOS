// BusyBox 1.37.0, coreutils/tty.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III <mjn3@codepoet.org>.
// INCLUDE_SUSv2 is off (no -s) and DESKTOP is off, so
// bb_warn_ignoring_args () is an empty macro and arguments are ignored
// silently.
import { puts } from '../runtime/stdio.ts';
import { G } from '../libbb/default_error_retval.ts';
import { xmalloc_ttyname } from '../libbb/xfuncs_printf.ts';
import { fflush_stdout_and_exit } from '../libbb/fflush_stdout_and_exit.ts';

export function tty_main(_argc: number, _argv: string[]): number {
	// SUSv3 requires > 1 for error
	G.xfunc_error_retval = 2;
	let retval = 0;
	let s = xmalloc_ttyname(0);
	if (s == null) {
		// the descriptor is good, so a failure means not a tty
		s = 'not a tty';
		retval = 1;
	}
	puts(s);
	return fflush_stdout_and_exit(retval);
}
