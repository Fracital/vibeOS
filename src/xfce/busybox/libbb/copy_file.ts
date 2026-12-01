// BusyBox 1.37.0, libbb/copy_file.c and the FILEUTILS_* flags of
// include/libbb.h (GPL-2.0-or-later).
// Copyright (C) 2001 by Matt Kraai <kraai@alumni.carnegiemellon.edu>
// FEATURE_NON_POSIX_CP on; SELINUX, FEATURE_VERBOSE (so FILEUTILS_VERBOSE
// is 0), FEATURE_VERBOSE_CP_MESSAGE, FEATURE_CP_LONG_OPTIONS,
// FEATURE_CP_REFLINK and FEATURE_PRESERVE_HARDLINKS off.
import {
	stat, lstat, umask, mkdir, chmod, chown, lchown, opendir, readdir, closedir, open, close, unlink, link,
	symlink, mknod, utimensat, errno, setErrno, type Stat,
} from '../runtime/libc.ts';
import { S_IFMT, S_IFDIR, S_IFREG, S_IFLNK, S_IFBLK, S_IFCHR, S_IFSOCK, S_IFIFO, O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, AT_FDCWD } from '../runtime/syscalls.ts';
import { ENOENT, EEXIST } from '../runtime/errno.ts';
import { stderr } from '../runtime/stdio.ts';
import { fprintf, printf } from '../runtime/printf.ts';
import { app } from './appletlib.ts';
import { bb_error_msg } from './verror_msg.ts';
import { bb_perror_msg } from './perror_msg.ts';
import { bb_ask_y_confirmation } from './ask_confirmation.ts';
import { is_in_ino_dev_hashtable, add_to_ino_dev_hashtable } from './inode_hash.ts';
import { concat_subpath_file } from './concat_subpath_file.ts';
import { concat_path_file } from './executable.ts';
import { open_or_warn, open3_or_warn } from './xfuncs_printf.ts';
import { bb_copyfd_eof } from './copyfd.ts';
import { xmalloc_readlink_or_warn } from './xreadlink.ts';

export const FILEUTILS_PRESERVE_STATUS = 1 << 0, FILEUTILS_DEREFERENCE = 1 << 1, FILEUTILS_RECUR = 1 << 2,
	FILEUTILS_FORCE = 1 << 3, FILEUTILS_INTERACTIVE = 1 << 4, FILEUTILS_NO_OVERWRITE = 1 << 5,
	FILEUTILS_MAKE_HARDLINK = 1 << 6, FILEUTILS_MAKE_SOFTLINK = 1 << 7, FILEUTILS_DEREF_SOFTLINK = 1 << 8,
	FILEUTILS_DEREFERENCE_L0 = 1 << 9, FILEUTILS_VERBOSE = 0, FILEUTILS_UPDATE = 1 << 14,
	FILEUTILS_NO_TARGET_DIR = 1 << 15, FILEUTILS_TARGET_DIR = 1 << 16;
export const FILEUTILS_CP_OPTSTR = 'pdRfinlsLHarPvuTt:';

const S_ISUID = 0o4000, S_ISGID = 0o2000, S_IRWXU = 0o700;
const isType = (st: Stat, t: number): boolean => (st.mode & S_IFMT) === t;

function ask_and_unlink(dest: string, flags: number): number {
	const e = errno();
	if (flags & FILEUTILS_INTERACTIVE) {
		fprintf(stderr, "%s: overwrite '%s'? ", app.applet_name, dest);
		if (!bb_ask_y_confirmation()) return 0;
	}
	if (unlink(dest) < 0) {
		setErrno(e);
		bb_perror_msg("can't create '%s'", dest);
		return -1;
	}
	return 1;
}

export function copy_file(source: string, dest: string, flags: number): number {
	let retval = 0;
	let dest_exists = false;
	let ovr: number;
	const FLAGS_DEREF = flags & (FILEUTILS_DEREFERENCE + FILEUTILS_DEREFERENCE_L0);

	const make_links = (): number => {
		const lf = flags & FILEUTILS_MAKE_SOFTLINK ? symlink : link;
		if (lf(source, dest) < 0) {
			ovr = ask_and_unlink(dest, flags);
			if (ovr <= 0) return ovr;
			if (lf(source, dest) < 0) {
				bb_perror_msg("can't create link '%s'", dest);
				return -1;
			}
		}
		return 0;
	};

	const source_stat = (FLAGS_DEREF ? stat : lstat)(source);
	if (source_stat === null) {
		if (flags & (FILEUTILS_MAKE_SOFTLINK | FILEUTILS_MAKE_HARDLINK)) return make_links();
		bb_perror_msg("can't stat '%s'", source);
		return -1;
	}

	let dest_stat = lstat(dest);
	if (dest_stat === null) {
		if (errno() !== ENOENT) {
			bb_perror_msg("can't stat '%s'", dest);
			return -1;
		}
	} else {
		if (source_stat.dev === dest_stat.dev && source_stat.ino === dest_stat.ino) {
			bb_error_msg("'%s' and '%s' are the same file", source, dest);
			return -1;
		}
		if (flags & FILEUTILS_NO_OVERWRITE) return 0;
		dest_exists = true;
	}

	const preserve_mode_ugid_time = (): number => {
		if (flags & FILEUTILS_PRESERVE_STATUS) {
			// utimes () with whole seconds, as musl turns it into utimensat ()
			const t = { sec: source_stat.mtim.sec, nsec: 0 };
			if (utimensat(AT_FDCWD, dest, [t, { ...t }], 0) < 0)
				bb_perror_msg("can't preserve %s of '%s'", 'times', dest);
			if (chown(dest, source_stat.uid, source_stat.gid) < 0) {
				source_stat.mode &= ~(S_ISUID | S_ISGID);
				bb_perror_msg("can't preserve %s of '%s'", 'ownership', dest);
			}
			if (chmod(dest, source_stat.mode) < 0)
				bb_perror_msg("can't preserve %s of '%s'", 'permissions', dest);
		}
		return verb_and_exit();
	};
	const verb_and_exit = (): number => {
		if (flags & FILEUTILS_VERBOSE) printf("'%s' -> '%s'\n", source, dest);
		return retval;
	};

	if (isType(source_stat, S_IFDIR)) {
		let saved_umask = 0;
		if (!(flags & FILEUTILS_RECUR)) {
			bb_error_msg("omitting directory '%s'", source);
			return -1;
		}
		if (is_in_ino_dev_hashtable(source_stat) !== null) {
			bb_error_msg('recursion detected, omitting directory \'%s\'', source);
			return -1;
		}
		if (dest_exists) {
			if (!isType(dest_stat!, S_IFDIR)) {
				bb_error_msg("target '%s' is not a directory", dest);
				return -1;
			}
		} else {
			saved_umask = umask(0);
			let mode = source_stat.mode;
			if (!(flags & FILEUTILS_PRESERVE_STATUS)) mode = source_stat.mode & ~saved_umask;
			mode |= S_IRWXU;
			if (mkdir(dest, mode) < 0) {
				umask(saved_umask);
				bb_perror_msg("can't create directory '%s'", dest);
				return -1;
			}
			umask(saved_umask);
			dest_stat = lstat(dest);
			if (dest_stat === null) {
				bb_perror_msg("can't stat '%s'", dest);
				return -1;
			}
		}
		add_to_ino_dev_hashtable(dest_stat!, null);

		const dp = opendir(source);
		if (dp === null) {
			retval = -1;
			return preserve_mode_ugid_time();
		}
		for (let d; (d = readdir(dp)) !== null; ) {
			const new_source = concat_subpath_file(source, d.d_name);
			if (new_source === null) continue;
			const new_dest = concat_path_file(dest, d.d_name);
			if (copy_file(new_source, new_dest, flags & ~FILEUTILS_DEREFERENCE_L0) < 0) retval = -1;
		}
		closedir(dp);

		if (!dest_exists && chmod(dest, source_stat.mode & ~saved_umask) < 0)
			bb_perror_msg("can't preserve %s of '%s'", 'permissions', dest);
		return preserve_mode_ugid_time();
	}

	if (dest_exists) {
		if (flags & FILEUTILS_UPDATE) {
			if (source_stat.mtim.sec <= dest_stat!.mtim.sec) return 0;
		}
	}

	if (flags & (FILEUTILS_MAKE_SOFTLINK | FILEUTILS_MAKE_HARDLINK)) return make_links();

	if (!(flags & FILEUTILS_RECUR) || isType(source_stat, S_IFREG)) {
		if (!(!FLAGS_DEREF && isType(source_stat, S_IFLNK))) {
			const src_fd = open_or_warn(source, O_RDONLY);
			if (src_fd < 0) return -1;
			let new_mode = source_stat.mode;
			if (!isType(source_stat, S_IFREG)) new_mode = 0o666;
			let dst_fd = open(dest, O_WRONLY | O_CREAT | O_EXCL, new_mode);
			if (dst_fd === -1) {
				ovr = ask_and_unlink(dest, flags);
				if (ovr <= 0) {
					close(src_fd);
					return ovr;
				}
				dst_fd = open3_or_warn(dest, O_WRONLY | O_CREAT | O_EXCL, new_mode);
				if (dst_fd < 0) {
					close(src_fd);
					return -1;
				}
			}
			if (bb_copyfd_eof(src_fd, dst_fd) === -1) retval = -1;
			if (close(dst_fd) < 0) {
				bb_perror_msg("error writing to '%s'", dest);
				retval = -1;
			}
			close(src_fd);
			if (!isType(source_stat, S_IFREG)) return retval;
			return preserve_mode_ugid_time();
		}
	}

	// dont_cat: the source is a symlink or a special file
	if (dest_exists) {
		setErrno(EEXIST);
		ovr = ask_and_unlink(dest, flags);
		if (ovr <= 0) return ovr;
	}
	if (isType(source_stat, S_IFLNK)) {
		const lpath = xmalloc_readlink_or_warn(source);
		if (lpath !== null) {
			if (symlink(lpath, dest) < 0) {
				bb_perror_msg("can't create %slink '%s' to '%s'", 'sym', dest, lpath);
				return -1;
			}
			if (flags & FILEUTILS_PRESERVE_STATUS)
				if (lchown(dest, source_stat.uid, source_stat.gid) < 0)
					bb_perror_msg("can't preserve %s of '%s'", 'ownership', dest);
		}
		return verb_and_exit();
	}
	if (isType(source_stat, S_IFBLK) || isType(source_stat, S_IFCHR) || isType(source_stat, S_IFSOCK) || isType(source_stat, S_IFIFO)) {
		if (mknod(dest, source_stat.mode, source_stat.rdev) < 0) {
			bb_perror_msg("can't create '%s'", dest);
			return -1;
		}
	} else {
		bb_error_msg("unrecognized file '%s' with mode %x", source, source_stat.mode);
		return -1;
	}
	return preserve_mode_ugid_time();
}
