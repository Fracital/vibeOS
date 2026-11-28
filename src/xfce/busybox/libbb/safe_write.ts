// BusyBox 1.37.0, libbb/safe_write.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// All of it ported.

import { write, errno } from '../runtime/libc.ts';
import { EINTR } from '../runtime/errno.ts';

export function safe_write(fd: number, buf: Uint8Array, count = buf.length): number {
	let n;
	for (;;) {
		n = write(fd, buf, count);
		if (n >= 0 || errno() !== EINTR) break;
		// errno = 0; /* no, we can't do this, see full_write */
	}
	return n;
}
