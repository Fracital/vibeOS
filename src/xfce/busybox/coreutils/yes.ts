// BusyBox 1.37.0, coreutils/yes.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III <mjn3@codepoet.org>.
import { putchar, EOF } from '../runtime/stdio.ts';
import { fputs_stdout } from '../libbb/xfuncs_printf.ts';
import { bb_perror_nomsg_and_die } from '../libbb/perror_nomsg_and_die.ts';

export function yes_main(_argc: number, argv: string[]): number {
	argv = argv.slice();
	argv[0] = 'y';
	let first = 0;
	if (argv[1] !== undefined) ++first;
	do {
		let pp = first;
		for (;;) {
			fputs_stdout(argv[pp]);
			if (argv[++pp] === undefined) break;
			putchar(32);
		}
	} while (putchar(10) !== EOF);
	return bb_perror_nomsg_and_die();
}
