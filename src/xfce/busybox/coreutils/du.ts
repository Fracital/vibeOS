// BusyBox 1.37.0, coreutils/du.c (GPL-2.0-or-later).
// Copyright (C) 1999,2000,2001 by Lineo, inc. and John Beppu
// Copyright (C) 1999,2000,2001 by John Beppu <beppu@codepoet.org>
// Copyright (C) 2002  Edward Betts <edward@debian.org>
// FEATURE_HUMAN_READABLE on; FEATURE_DU_DEFAULT_BLOCKSIZE_1K, DESKTOP and
// FEATURE_CLEAN_UP off (no rounding up in print (), the inode table is
// left as it is at exit).
import { stat, lstat, readdir, closedir, getenv, type Stat } from '../runtime/libc.ts';
import { S_IFMT, S_IFDIR, S_IFLNK } from '../runtime/syscalls.ts';
import { go } from '../runtime/getopt.ts';
import { printf } from '../runtime/printf.ts';
import { getopt32, g32 } from '../libbb/getopt32.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { is_in_ino_dev_hashtable, add_to_ino_dev_hashtable } from '../libbb/inode_hash.ts';
import { concat_subpath_file } from '../libbb/concat_subpath_file.ts';
import { make_human_readable_str } from '../libbb/human_readable.ts';
import { warn_opendir } from '../libbb/xfuncs_printf.ts';
import { fflush_stdout_and_exit } from '../libbb/fflush_stdout_and_exit.ts';

const OPT_a_files_too = 1 << 0, OPT_H_follow_links = 1 << 1, OPT_k_kbytes = 1 << 2, OPT_L_follow_links = 1 << 3,
	OPT_s_total_norecurse = 1 << 4, OPT_x_one_FS = 1 << 5, OPT_l_hardlinks = 1 << 7,
	OPT_c_total = 1 << 8, OPT_b = 1 << 9, OPT_h_for_humans = 1 << 10, OPT_m_mbytes = 1 << 11;
const INT_MAX = 0x7fffffff;

interface Globals {
	disp_unit: number;
	max_print_depth: { v: number };
	status: number;
	slink_depth: number;
	du_depth: number;
	dir_dev: number;
}
let G: Globals;

const isType = (st: Stat, t: number): boolean => (st.mode & S_IFMT) === t;

function print(size: number, filename: string): void {
	printf('%s\t%s\n', make_human_readable_str(size, g32.option_mask32 & OPT_b ? 1 : 512, G.disp_unit), filename);
}

function du(filename: string): number {
	let statbuf = lstat(filename);
	if (statbuf === null) {
		bb_simple_perror_msg(filename);
		G.status = 1;
		return 0;
	}
	if (g32.option_mask32 & OPT_x_one_FS) {
		if (G.du_depth === 0) {
			G.dir_dev = statbuf.dev;
		} else if (G.dir_dev !== statbuf.dev) {
			return 0;
		}
	}
	let sum = g32.option_mask32 & OPT_b ? statbuf.size : statbuf.blocks;
	if (isType(statbuf, S_IFLNK)) {
		if (G.slink_depth > G.du_depth) {
			statbuf = stat(filename);
			if (statbuf === null) {
				bb_simple_perror_msg(filename);
				G.status = 1;
				return 0;
			}
			sum = g32.option_mask32 & OPT_b ? statbuf.size : statbuf.blocks;
			// -H becomes -L below the command line
			if (G.slink_depth === 1) G.slink_depth = INT_MAX;
		}
	}
	if (!(g32.option_mask32 & OPT_l_hardlinks) && statbuf.nlink > 1) {
		// a file or directory with several links counts once
		if (is_in_ino_dev_hashtable(statbuf) !== null) return 0;
		add_to_ino_dev_hashtable(statbuf, null);
	}
	if (isType(statbuf, S_IFDIR)) {
		const dir = warn_opendir(filename);
		if (!dir) {
			G.status = 1;
			return sum;
		}
		for (let entry; (entry = readdir(dir)) !== null; ) {
			const newfile = concat_subpath_file(filename, entry.d_name);
			if (newfile === null) continue;
			++G.du_depth;
			sum += du(newfile);
			--G.du_depth;
		}
		closedir(dir);
	} else {
		if (!(g32.option_mask32 & OPT_a_files_too) && G.du_depth !== 0) return sum;
	}
	if (G.du_depth <= G.max_print_depth.v) print(sum, filename);
	return sum;
}

export function du_main(_argc: number, argv: string[]): number {
	G = { disp_unit: 512, max_print_depth: { v: INT_MAX }, status: 0, slink_depth: 0, du_depth: 0, dir_dev: 0 };
	if (getenv('POSIXLY_CORRECT') !== null) G.disp_unit = 512;
	const opt = getopt32(argv, '^aHkLsxd:+lcbhm\0h-km:k-hm:m-hk:H-L:L-H:s-d:d-s', G.max_print_depth);
	const args = argv.slice(go.optind);
	if (opt & OPT_b) G.disp_unit = 1;
	if (opt & OPT_h_for_humans) G.disp_unit = 0;
	if (opt & OPT_m_mbytes) G.disp_unit = 1024 * 1024;
	if (opt & OPT_k_kbytes) G.disp_unit = 1024;
	if (opt & OPT_H_follow_links) G.slink_depth = 1;
	if (opt & OPT_L_follow_links) G.slink_depth = INT_MAX;
	if (opt & OPT_s_total_norecurse) G.max_print_depth.v = 0;
	if (!args.length) {
		args.push('.');
		if (G.slink_depth === 1) G.slink_depth = 0;
	}
	const slink_depth_save = G.slink_depth;
	let total = 0;
	for (const arg of args) {
		total += du(arg);
		G.slink_depth = slink_depth_save;
	}
	if (opt & OPT_c_total) print(total, 'total');
	return fflush_stdout_and_exit(G.status);
}
