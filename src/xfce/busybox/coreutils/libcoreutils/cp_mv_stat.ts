// BusyBox 1.37.0, coreutils/libcoreutils/cp_mv_stat.c (GPL-2.0-or-later).
// Copyright (C) 2003  Manuel Novoa III  <mjn3@codepoet.org>
// FEATURE_VERBOSE_CP_MESSAGE is off. FN_STAT receives the struct stat.
import { stat, errno, type Stat } from '../../runtime/libc.ts';
import { ENOENT } from '../../runtime/errno.ts';
import { S_IFMT, S_IFDIR } from '../../runtime/syscalls.ts';
import { bb_perror_msg } from '../../libbb/perror_msg.ts';

export type stat_func = (path: string) => Stat | null;

export function cp_mv_stat2(fn: string, fn_stat: { st: Stat | null }, sf: stat_func): number {
	fn_stat.st = sf(fn);
	if (fn_stat.st === null) {
		if (errno() !== ENOENT) {
			bb_perror_msg("can't stat '%s'", fn);
			return -1;
		}
		return 0;
	}
	if ((fn_stat.st.mode & S_IFMT) === S_IFDIR) return 3;
	return 1;
}

export function cp_mv_stat(fn: string, fn_stat: { st: Stat | null }): number {
	return cp_mv_stat2(fn, fn_stat, stat);
}
