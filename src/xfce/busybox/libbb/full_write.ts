// BusyBox 1.37.0, libbb/full_write.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// All of it ported. BUF is bytes or a C string.

import { safe_write } from './safe_write.ts';
import { bytesOf } from '../runtime/cstr.ts';

// returns the count written, or -1 with errno when nothing was written
export function full_write(fd: number, buf: Uint8Array | string, len?: number): number {
	let b = typeof buf === 'string' ? bytesOf(buf) : buf;
	if (len == null) len = b.length;
	let total = 0;
	while (len) {
		const cc = safe_write(fd, b, len);
		if (cc < 0) {
			if (total) {
				// we already wrote some!
				// user can do another write to know the error code
				return total;
			}
			return cc;
		}
		total += cc;
		b = b.subarray(cc);
		len -= cc;
	}
	return total;
}
