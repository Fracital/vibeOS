// BusyBox 1.37.0, libbb/copyfd.c (GPL-2.0-or-later).
// Copyright (C) 1999-2005 Erik Andersen.
// EOF copy path only, without sendfile (disabled in the WASM config).
import { read, errno } from '../runtime/libc.ts';
import { EINTR } from '../runtime/errno.ts';
import { full_write } from './full_write.ts';
import { bb_simple_perror_msg } from './perror_msg.ts';

export function bb_copyfd_eof(src: number, dst: number): number {
	const buffer = new Uint8Array(4096);
	let total = 0;
	for (;;) {
		let rd: number;
		do rd = read(src, buffer);
		while (rd < 0 && errno() === EINTR);
		if (rd < 0) {
			bb_simple_perror_msg('read error');
			return -1;
		}
		if (!rd) return total;
		if (dst >= 0 && full_write(dst, buffer, rd) < rd) {
			bb_simple_perror_msg('write error');
			return -1;
		}
		total += rd;
	}
}
