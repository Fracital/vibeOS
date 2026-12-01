// BusyBox 1.37.0, libbb/read.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// Ported: safe_read, full_read. BUF is filled from index 0.
import { read, setErrno, errno } from '../runtime/libc.ts';
import { EINTR } from '../runtime/errno.ts';

export function safe_read(fd: number, buf: Uint8Array, count = buf.length): number {
	let n: number;
	for (;;) {
		n = read(fd, buf, count);
		if (n >= 0 || errno() !== EINTR) break;
		// callers that set errno = 0 must not see the retried EINTR
		setErrno(0);
	}
	return n;
}

// the amount read (short only at end of file), or -1 on an error before
// anything was read
export function full_read(fd: number, buf: Uint8Array, len = buf.length): number {
	let total = 0;
	while (len) {
		const cc = safe_read(fd, buf.subarray(total), len);
		if (cc < 0) {
			// the caller reads again to learn the error code
			if (total) return total;
			return cc;
		}
		if (cc === 0) break;
		total += cc;
		len -= cc;
	}
	return total;
}
