// BusyBox 1.37.0, libbb/fflush_stdout_and_exit.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III <mjn3@codepoet.org>.
import { fflush, stdout } from '../runtime/stdio.ts';
import { G } from './default_error_retval.ts';
import { xfunc_die } from './xfunc_die.ts';
import { bb_simple_perror_msg_and_die } from './perror_msg.ts';
import { bb_msg_standard_output } from './messages.ts';

export function fflush_stdout_and_exit(retval: number): never {
	if (fflush(stdout)) bb_simple_perror_msg_and_die(bb_msg_standard_output);
	G.xfunc_error_retval = retval & 0xff;
	// a NOFORK applet must not exit () directly
	return xfunc_die();
}

export const fflush_stdout_and_exit_SUCCESS = (): never => fflush_stdout_and_exit(0);
