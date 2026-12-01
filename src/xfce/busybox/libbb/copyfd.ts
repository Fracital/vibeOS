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

import { safe_read } from './read.ts';
import { bb_msg_read_error, bb_msg_write_error } from './messages.ts';

// bb_full_fd_action () for SIZE != 0 (bb_copyfd_size): FEATURE_USE_SENDFILE
// is off and FEATURE_COPYBUF_KB is 4, so the buffer is 4 KiB. SIZE < 0
// ignores write errors. The total copied, or -1.
export function bb_full_fd_action(src_fd: number, dst_fd: number, size: number): number {
	let status = -1;
	let total = 0;
	let continue_on_write_error = false;
	const buffer = new Uint8Array(4 * 1024);
	if (size < 0) {
		size = -size;
		continue_on_write_error = true;
	}
	if (src_fd < 0) return -1;
	if (!size) {
		size = 16 * 1024 * 1024;
		// copy until EOF
		status = 1;
	}
	for (;;) {
		const rd = safe_read(src_fd, buffer, size > buffer.length ? buffer.length : size);
		if (rd < 0) {
			bb_simple_perror_msg(bb_msg_read_error);
			break;
		}
		if (!rd) {
			status = 0;
			break;
		}
		if (dst_fd >= 0) {
			const wr = full_write(dst_fd, buffer, rd);
			if (wr < rd) {
				if (!continue_on_write_error) {
					bb_simple_perror_msg(bb_msg_write_error);
					break;
				}
				dst_fd = -1;
			}
		}
		total += rd;
		if (status < 0) {
			size -= rd;
			if (!size) {
				status = 0;
				break;
			}
		}
	}
	return status ? -1 : total;
}

export function bb_copyfd_size(fd1: number, fd2: number, size: number): number {
	if (size) return bb_full_fd_action(fd1, fd2, size);
	return 0;
}
