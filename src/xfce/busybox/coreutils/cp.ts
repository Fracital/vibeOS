// BusyBox 1.37.0, coreutils/cp.c (GPL-2.0-or-later).
// Copyright (C) 2000 by Matt Kraai <kraai@alumni.carnegiemellon.edu>
// FEATURE_CP_LONG_OPTIONS and SELINUX are off: plain getopt32 with no
// long options and no "i-n:n-i" exclusion.
import { stat, lstat, type Stat } from '../runtime/libc.ts';
import { go } from '../runtime/getopt.ts';
import { getopt32 } from '../libbb/getopt32.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_get_last_path_component_strip } from '../libbb/get_last_path_component.ts';
import { concat_path_file } from '../libbb/executable.ts';
import {
	copy_file, FILEUTILS_CP_OPTSTR, FILEUTILS_DEREFERENCE, FILEUTILS_DEREF_SOFTLINK, FILEUTILS_TARGET_DIR,
	FILEUTILS_NO_TARGET_DIR, FILEUTILS_RECUR,
} from '../libbb/copy_file.ts';
import { cp_mv_stat, cp_mv_stat2 } from './libcoreutils/cp_mv_stat.ts';

export function cp_main(_argc: number, argv: string[]): number {
	const source_stat = { st: null as Stat | null };
	const dest_stat = { st: null as Stat | null };
	const lastRef = { v: null as string | null };
	let flags = getopt32(argv, '^' + FILEUTILS_CP_OPTSTR + '\0-1:l--s:s--l:Pd:rRd:Rd:apdR', lastRef);
	const args = argv.slice(go.optind);
	const argc = args.length;
	flags ^= FILEUTILS_DEREFERENCE;
	if (flags & FILEUTILS_DEREF_SOFTLINK) flags |= FILEUTILS_DEREFERENCE;

	let status = 0;
	let last = lastRef.v as string;
	// index of LAST in ARGS: the loop below stops there (C compares pointers)
	let lastIndex = -1;
	if (!(flags & FILEUTILS_TARGET_DIR)) {
		last = args[argc - 1];
		lastIndex = argc - 1;
		if (argc < 2) bb_show_usage();
		if (argc !== 2) {
			if (flags & FILEUTILS_NO_TARGET_DIR) bb_show_usage();
		} else {
			const s_flags = cp_mv_stat2(args[0], source_stat, flags & FILEUTILS_DEREFERENCE ? stat : lstat);
			if (s_flags < 0) return 1;
			const d_flags = cp_mv_stat(last, dest_stat);
			if (d_flags < 0) return 1;
			if (flags & FILEUTILS_NO_TARGET_DIR) {
				if (!(s_flags & 2) && (d_flags & 2)) bb_error_msg_and_die("'%s' is a directory", last);
			}
			if (!((s_flags | d_flags) & 2)
				|| ((flags & FILEUTILS_RECUR) && (s_flags & 2) && !d_flags)
				|| (flags & FILEUTILS_NO_TARGET_DIR)) {
				if (copy_file(args[0], last, flags) < 0) status = 1;
				return status;
			}
		}
	}
	for (let i = 0; ; ) {
		const { path, last: base } = bb_get_last_path_component_strip(args[i]);
		const dest = concat_path_file(last, base);
		if (copy_file(path, dest, flags) < 0) status = 1;
		if (++i >= argc || i === lastIndex) break;
	}
	return status;
}
