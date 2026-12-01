// BusyBox 1.37.0, coreutils/mv.c (GPL-2.0-or-later).
// Copyright (C) 2000 by Matt Kraai <kraai@alumni.carnegiemellon.edu>
// FEATURE_VERBOSE and SELINUX are off: -v is accepted and ignored.
import { stat, lstat, access, isatty, rename, unlink, errno, type Stat } from '../runtime/libc.ts';
import { S_IFMT, S_IFDIR, W_OK } from '../runtime/syscalls.ts';
import { EXDEV } from '../runtime/errno.ts';
import { go } from '../runtime/getopt.ts';
import { stderr } from '../runtime/stdio.ts';
import { fprintf } from '../runtime/printf.ts';
import { getopt32long, No_argument, Required_argument } from '../libbb/getopt32.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg, bb_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_perror_msg } from '../libbb/perror_msg.ts';
import { bb_ask_y_confirmation } from '../libbb/ask_confirmation.ts';
import { bb_get_last_path_component_strip } from '../libbb/get_last_path_component.ts';
import { concat_path_file } from '../libbb/executable.ts';
import { remove_file } from '../libbb/remove_file.ts';
import { copy_file, FILEUTILS_RECUR, FILEUTILS_PRESERVE_STATUS } from '../libbb/copy_file.ts';
import { cp_mv_stat, cp_mv_stat2 } from './libcoreutils/cp_mv_stat.ts';

const OPT_FORCE = 1 << 0, OPT_INTERACTIVE = 1 << 1, OPT_NOCLOBBER = 1 << 2, OPT_DESTNOTDIR = 1 << 3, OPT_DESTDIR = 1 << 4;
const mv_longopts =
	'interactive\0' + No_argument + 'i' +
	'force\0' + No_argument + 'f' +
	'no-clobber\0' + No_argument + 'n' +
	'no-target-directory\0' + No_argument + 'T' +
	'target-directory\0' + Required_argument + 't';

export function mv_main(_argc: number, argv: string[]): number {
	const statbuf = { st: null as Stat | null };
	const lastRef = { v: null as string | null };
	let status = 0;
	const flags = getopt32long(argv, '^finTt:v\0-1:f-in:i-fn:n-fi:t--T:T--t', mv_longopts, lastRef);
	const args = argv.slice(go.optind);
	const argc = args.length;
	let last = lastRef.v as string;
	let lastIndex = -1;
	let dest = '';
	let dest_exists = 0;
	// the C code enters its loop at DO_MOVE for "mv A B"
	let skipToMove = false;

	if (!(flags & OPT_DESTDIR)) {
		last = args[argc - 1];
		lastIndex = argc - 1;
		if (argc < 2) bb_show_usage();
		if (argc !== 2) {
			if (flags & OPT_DESTNOTDIR) bb_show_usage();
		} else {
			dest_exists = cp_mv_stat(last, statbuf);
			if (dest_exists < 0) return 1;
			if (!(dest_exists & 2)) {
				dest = last;
				skipToMove = true;
			} else if (flags & OPT_DESTNOTDIR) {
				const st = stat(args[0]);
				if (st !== null && (st.mode & S_IFMT) !== S_IFDIR) bb_error_msg_and_die("'%s' is a directory", last);
				dest = last;
				skipToMove = true;
			}
		}
	}

	for (let i = 0; ; ) {
		// 0: RET_0, 1: RET_1
		const one = (): number => {
			if (!skipToMove) {
				const stripped = bb_get_last_path_component_strip(args[i]);
				args[i] = stripped.path;
				dest = concat_path_file(last, stripped.last);
				dest_exists = cp_mv_stat(dest, statbuf);
				if (dest_exists < 0) return 1;
			}
			skipToMove = false;
			if (dest_exists) {
				if (flags & OPT_NOCLOBBER) return 0;
				if (!(flags & OPT_FORCE) && ((access(dest, W_OK) < 0 && isatty(0)) || (flags & OPT_INTERACTIVE))) {
					if (fprintf(stderr, "mv: overwrite '%s'? ", dest) < 0) return 1;
					if (!bb_ask_y_confirmation()) return 0;
				}
			}
			if (rename(args[i], dest) < 0) {
				let source_exists = 0;
				if (errno() !== EXDEV || (source_exists = cp_mv_stat2(args[i], statbuf, lstat)) < 1) {
					bb_perror_msg("can't rename '%s'", args[i]);
				} else {
					const fmt = "can't overwrite %sdirectory with %sdirectory";
					if (dest_exists) {
						if (dest_exists === 3) {
							if (source_exists !== 3) {
								bb_error_msg(fmt, '', 'non-');
								return 1;
							}
						} else if (source_exists === 3) {
							bb_error_msg(fmt, 'non-', '');
							return 1;
						}
						if (unlink(dest) < 0) {
							bb_perror_msg("can't remove '%s'", dest);
							return 1;
						}
					}
					const copy_flag = FILEUTILS_RECUR | FILEUTILS_PRESERVE_STATUS;
					if (copy_file(args[i], dest, copy_flag) >= 0
						&& remove_file(args[i], { force: true, interactive: false, recur: true }) >= 0)
						return 0;
				}
				return 1;
			}
			return 0;
		};
		if (one()) status = 1;
		if (++i >= argc || i === lastIndex) break;
	}
	return status;
}
