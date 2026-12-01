// BusyBox 1.37.0, coreutils/pwd.c (GPL-2.0-or-later).
// Copyright (C) 1995, 1996 Bruce Perens.
// ENABLE_DESKTOP is off, so logical_getcwd and option parsing are omitted.
import { getcwd } from '../runtime/libc.ts';
import { puts, fflush } from '../runtime/stdio.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';

export function pwd_main(_argc: number, _argv: string[]): number {
	const buf = getcwd();
	if (buf !== null) {
		puts(buf);
		return fflush(null);
	}
	bb_simple_perror_msg('getcwd');
	return 1;
}
