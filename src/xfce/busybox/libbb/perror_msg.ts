// BusyBox 1.37.0, libbb/perror_msg.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// All of it ported.

import { errno, strerror } from '../runtime/libc.ts';
import type { Arg } from '../runtime/printf.ts';
import { bb_verror_msg } from './verror_msg.ts';
import { xfunc_die } from './xfunc_die.ts';

export function bb_perror_msg(s: string, ...p: Arg[]): void {
	// Guard against "<error message>: Success"
	bb_verror_msg(s, p, errno() ? strerror(errno()) : null);
}

export function bb_perror_msg_and_die(s: string, ...p: Arg[]): never {
	bb_verror_msg(s, p, errno() ? strerror(errno()) : null);
	return xfunc_die();
}

export function bb_simple_perror_msg(s: string): void {
	bb_perror_msg('%s', s);
}

export function bb_simple_perror_msg_and_die(s: string): never {
	return bb_perror_msg_and_die('%s', s);
}
