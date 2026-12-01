// BusyBox 1.37.0, coreutils/stat.c (GPL-2.0-or-later).
// Copyright (C) 2001, 2002, 2003, 2004, 2005 Free Software Foundation.
// Copyright (C) 2005 by Erik Andersen <andersen@codepoet.org>
// Copyright (C) 2005 by Mike Frysinger <vapier@gentoo.org>
// Copyright (C) 2006 by Yoshinori Sato <ysato@users.sourceforge.jp>
// FEATURE_STAT_FORMAT, FEATURE_STAT_FILESYSTEM and SELINUX are off: only
// -t and -L, and the fixed printf layouts of do_stat.
import { stat, lstat, getpwuid, getgrgid, type Stat } from '../runtime/libc.ts';
import { S_IFMT, S_IFREG, S_IFDIR, S_IFBLK, S_IFCHR, S_IFIFO, S_IFLNK, S_IFSOCK, type Timespec } from '../runtime/syscalls.ts';
import { go } from '../runtime/getopt.ts';
import { printf, sprintf } from '../runtime/printf.ts';
import { localtime, strftime } from '../runtime/time.ts';
import { getopt32, g32 } from '../libbb/getopt32.ts';
import { bb_perror_msg } from '../libbb/perror_msg.ts';
import { bb_mode_string } from '../libbb/mode_string.ts';
import { xmalloc_readlink_or_warn } from '../libbb/xreadlink.ts';
import { bb_putchar } from '../libbb/xfuncs_printf.ts';

const OPT_TERSE = 1 << 0, OPT_DEREFERENCE = 1 << 1;
// COMMON_BUFSIZE of the build: the bb_common_bufsiz1 human_time fills
const COMMON_BUFSIZE = 1024;

const isType = (st: Stat, t: number): boolean => (st.mode & S_IFMT) === t;
// musl's major () and minor () of a 32-bit dev_t
const major = (x: number): number => (x >>> 8) & 0xfff;
const minor = (x: number): number => (((x >>> 12) & 0xffffff00) | (x & 0xff)) >>> 0;

function file_type(st: Stat): string {
	if (isType(st, S_IFREG)) return st.size === 0 ? 'regular empty file' : 'regular file';
	if (isType(st, S_IFDIR)) return 'directory';
	if (isType(st, S_IFBLK)) return 'block special file';
	if (isType(st, S_IFCHR)) return 'character special file';
	if (isType(st, S_IFIFO)) return 'fifo';
	if (isType(st, S_IFLNK)) return 'symbolic link';
	if (isType(st, S_IFSOCK)) return 'socket';
	return 'weird file';
}

function human_time(ts: Timespec): string {
	const fmt = '%Y-%m-%d %H:%M:%S' + sprintf('.%09u %%z', ts.nsec >>> 0);
	// localtime () never fails for the times a stat can hold here; C
	// would pass its NULL to strftime ()
	const tm = localtime(ts.sec);
	return tm ? strftime(COMMON_BUFSIZE, fmt, tm).s : '';
}

function do_stat(filename: string): boolean {
	const statbuf = (g32.option_mask32 & OPT_DEREFERENCE ? stat : lstat)(filename);
	if (statbuf === null) {
		bb_perror_msg("can't stat '%s'", filename);
		return false;
	}
	if (g32.option_mask32 & OPT_TERSE) {
		printf('%s %llu %llu %lx %lu %lu %llx %llu %lu %lx %lx %lu %lu %lu %lu\n',
			filename, statbuf.size, statbuf.blocks, statbuf.mode >>> 0, statbuf.uid >>> 0, statbuf.gid >>> 0,
			statbuf.dev, statbuf.ino, statbuf.nlink >>> 0, major(statbuf.rdev), minor(statbuf.rdev),
			statbuf.atim.sec >>> 0, statbuf.mtim.sec >>> 0, statbuf.ctim.sec >>> 0, statbuf.blksize >>> 0);
	} else {
		let linkname: string | null = null;
		const gw_ent = getgrgid(statbuf.gid);
		const pw_ent = getpwuid(statbuf.uid);
		if (isType(statbuf, S_IFLNK)) linkname = xmalloc_readlink_or_warn(filename);
		if (linkname !== null) printf("  File: '%s' -> '%s'\n", filename, linkname);
		else printf("  File: '%s'\n", filename);
		printf('  Size: %-10llu\tBlocks: %-10llu IO Block: %-6lu %s\n' +
			'Device: %llxh/%llud\tInode: %-10llu  Links: %-5lu',
			statbuf.size, statbuf.blocks, statbuf.blksize >>> 0, file_type(statbuf),
			statbuf.dev, statbuf.dev, statbuf.ino, statbuf.nlink >>> 0);
		if (isType(statbuf, S_IFBLK) || isType(statbuf, S_IFCHR))
			printf(' Device type: %lx,%lx\n', major(statbuf.rdev), minor(statbuf.rdev));
		else
			bb_putchar(10);
		printf('Access: (%04lo/%10.10s)  Uid: (%5lu/%8s)   Gid: (%5lu/%8s)\n',
			statbuf.mode & 0o7777, bb_mode_string(statbuf.mode), statbuf.uid >>> 0,
			pw_ent !== null ? pw_ent.pw_name : 'UNKNOWN', statbuf.gid >>> 0,
			gw_ent !== null ? gw_ent.gr_name : 'UNKNOWN');
		printf('Access: %s\n', human_time(statbuf.atim));
		printf('Modify: %s\n', human_time(statbuf.mtim));
		printf('Change: %s\n', human_time(statbuf.ctim));
	}
	return true;
}

export function stat_main(_argc: number, argv: string[]): number {
	getopt32(argv, '^tL\0-1');
	let ok = true;
	for (const name of argv.slice(go.optind)) ok = do_stat(name) && ok;
	return ok ? 0 : 1;
}
