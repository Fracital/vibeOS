// BusyBox 1.37.0, libbb/bb_cat.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III.
import { close } from '../runtime/libc.ts';
import { O_RDONLY } from '../runtime/syscalls.ts';
import { open_or_warn } from './xfuncs_printf.ts';
import { bb_copyfd_eof } from './copyfd.ts';

export function bb_cat(argv: string[]): number {
	let retval = 0;
	for (const name of argv.length ? argv : ['-']) {
		const fd = name === '-' ? 0 : open_or_warn(name, O_RDONLY);
		if (fd >= 0) {
			const r = bb_copyfd_eof(fd, 1);
			if (fd !== 0) close(fd);
			if (r >= 0) continue;
		}
		retval = 1;
	}
	return retval;
}
