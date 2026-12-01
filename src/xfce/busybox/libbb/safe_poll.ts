// BusyBox 1.37.0, libbb/safe_poll.c (GPL-2.0-or-later).
// Copyright (C) 2007 Denys Vlasenko.
// All of it ported.

import { poll, errno, type Pollfd } from '../runtime/libc.ts';
import { EINTR, ENOMEM } from '../runtime/errno.ts';
import { bb_simple_perror_msg } from './perror_msg.ts';

// poll () that is not interrupted by signals
export function safe_poll(ufds: Pollfd[], timeout: number): number {
	for (;;) {
		const n = poll(ufds, timeout);
		if (n >= 0) return n;
		// make sure we inch towards completion
		if (timeout > 0) timeout--;
		// e.g. strace causes poll to return this
		if (errno() === EINTR) continue;
		// kernel is very low on memory, retry
		if (errno() === ENOMEM) continue;
		bb_simple_perror_msg('poll');
		return n;
	}
}
