// BusyBox 1.37.0, coreutils/env.c (GPL-2.0-or-later).
// Copyright (c) 1988, 1993, 1994 The Regents of the University of California.
// Modified for BusyBox by Erik Andersen <andersen@codepoet.org>.
import { clearenv, putenv, environ } from '../runtime/libc.ts';
import { printf } from '../runtime/printf.ts';
import { getopt32long, No_argument, Required_argument } from '../libbb/getopt32.ts';
import { go } from '../runtime/getopt.ts';
import { bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';
import { BB_EXECVP_or_die } from '../libbb/executable.ts';
import { fflush_stdout_and_exit_SUCCESS } from '../libbb/fflush_stdout_and_exit.ts';

export function env_main(_argc: number, argv: string[]): number {
	const unset_env = { v: [] as string[] };
	let opts = getopt32long(argv, '+i0u:*',
		'ignore-environment\0' + No_argument + 'i' +
		'null\0' + No_argument + '0' +
		'unset\0' + Required_argument + 'u',
		unset_env);
	argv = argv.slice(go.optind);
	if (argv[0] !== undefined && argv[0] === '-') {
		opts |= 1;
		argv = argv.slice(1);
	}
	if (opts & 1) clearenv();
	// llist_pop () takes the list from its head, in command line order.
	// putenv () of a name without '=' unsets it; -uVAR=VAL sets VAR.
	for (const v of unset_env.v) putenv(v);
	while (argv[0] !== undefined && argv[0].includes('=')) {
		if (putenv(argv[0]) < 0) bb_simple_perror_msg_and_die('putenv');
		argv = argv.slice(1);
	}
	if (argv[0] !== undefined) BB_EXECVP_or_die(argv);
	const sep = opts & 2 ? 0 : 10;
	for (const ep of environ) printf('%s%c', ep, sep);
	return fflush_stdout_and_exit_SUCCESS();
}
