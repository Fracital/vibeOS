// BusyBox 1.37.0, coreutils/ls.c (GPL-2.0-or-later).
// Copyright (C) 1996 Brian Candler <B.Candler@pobox.com>
// Configuration: FEATURE_LS_FILETYPES, FOLLOWLINKS, RECURSIVE, WIDTH,
// SORTFILES, TIMESTAMPS, USERNAME, COLOR, COLOR_IS_DEFAULT,
// FEATURE_HUMAN_READABLE and LONG_OPTS on; SELINUX, DESKTOP (no "total"
// line), FTPD, UNICODE_SUPPORT, LOCALE_SUPPORT and FEATURE_CLEAN_UP off.
// HAVE_STRVERSCMP is 1 (musl), so -v sorts by version.
import { stat, lstat, isatty, getenv, readdir, closedir, time } from '../runtime/libc.ts';
import type { Stat } from '../runtime/libc.ts';
import { S_IFMT, S_IFDIR, S_IFREG, S_IFLNK, S_IFBLK, S_IFCHR } from '../runtime/syscalls.ts';
import { printf } from '../runtime/printf.ts';
import { putchar } from '../runtime/stdio.ts';
import { go } from '../runtime/getopt.ts';
import { qsort } from '../runtime/qsort.ts';
import { localtime, ctime, strftime } from '../runtime/time.ts';
import { strcmp, strverscmp, strchrnul } from '../runtime/string.ts';
import { getopt32long, g32 } from '../libbb/getopt32.ts';
import { printable_string2 } from '../libbb/printable_string.ts';
import type { UniStat } from '../libbb/printable_string.ts';
import { bb_mode_string } from '../libbb/mode_string.ts';
import { get_cached_username, get_cached_groupname } from '../libbb/procps.ts';
import { make_human_readable_str } from '../libbb/human_readable.ts';
import { xmalloc_readlink_or_warn } from '../libbb/xreadlink.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { warn_opendir, fputs_stdout, bb_putchar } from '../libbb/xfuncs_printf.ts';
import { concat_path_file } from '../libbb/executable.ts';
import { bb_basename } from '../libbb/get_last_path_component.ts';
import { get_terminal_width, is_TERM_dumb } from '../libbb/xfuncs.ts';
import { index_in_substrings } from '../libbb/compare_string_array.ts';

const TERMINAL_WIDTH = 80;
const SPLIT_FILE = 0, SPLIT_DIR = 1, SPLIT_SUBDIR = 2;

const ls_options = 'Cadi1lgnsxAk' + 'Fp' + 'R' + 'Q' + 'ctu' + 'SXrv' + 'LH' + 'h' + 'T:w:';

const OPT_a = 1 << 1, OPT_d = 1 << 2, OPT_i = 1 << 3, OPT_1 = 1 << 4, OPT_l = 1 << 5,
	OPT_g = 1 << 6, OPT_n = 1 << 7, OPT_s = 1 << 8, OPT_x = 1 << 9, OPT_A = 1 << 10, OPT_C = 1 << 0;
const OPT_F = 1 << 12, OPT_p = 1 << 13, OPT_R = 1 << 14, OPT_Q = 1 << 15, OPT_c = 1 << 16, OPT_t = 1 << 17,
	OPT_u = 1 << 18, OPT_S = 1 << 19, OPT_X = 1 << 20, OPT_r = 1 << 21, OPT_v = 1 << 22, OPT_L = 1 << 23,
	OPT_H = 1 << 24, OPT_h = 1 << 25, OPT_full_time = 1 << 28, OPT_dirs_first = 1 << 29, OPT_color = 1 << 30;
const OPT_Z = 0;

interface Dnode {
	name: string;
	fullname: string;
	dn_mode_lstat: number;
	dn_mode_stat: number;
	dn_mode: number;
	dn_size: number;
	dn_time: number;
	dn_ino: number;
	dn_blocks: number;
	dn_nlink: number;
	dn_uid: number;
	dn_gid: number;
	dn_rdev_maj: number;
	dn_rdev_min: number;
}

const G = { show_color: 0, exit_code: 0, show_dirname: 0, terminal_width: TERMINAL_WIDTH, current_time_t: 0 };

const ESC = '\x1b';

const S_ISDIR = (m: number): boolean => (m & S_IFMT) === S_IFDIR;
const S_ISREG = (m: number): boolean => (m & S_IFMT) === S_IFREG;
const S_ISLNK = (m: number): boolean => (m & S_IFMT) === S_IFLNK;
const TYPEINDEX = (mode: number): number => (mode >> 12) & 0x0f;
const APPCHAR = (mode: number): string => '\0|\0\0/\0\0\0\0\0@\0=\0\0\0'[TYPEINDEX(mode)];
const COLOR = (mode: number): number => [0o37, 0o43, 0o43, 0o45, 0o42, 0o45, 0o43, 0o43, 0o0, 0o45, 0o44, 0o45, 0o43, 0o45, 0o45, 0o40][TYPEINDEX(mode)];
const ATTR = (mode: number): number => [1, 0, 1, 7, 1, 7, 1, 7, 0, 7, 1, 7, 1, 7, 7, 1][TYPEINDEX(mode)];
const opt32 = (): number => g32.option_mask32;

function fgcolor(mode: number): number {
	if (S_ISREG(mode) && mode & 0o111) return COLOR(0xf000);
	return COLOR(mode);
}

function bold(mode: number): number {
	if (S_ISREG(mode) && mode & 0o111) return ATTR(0xf000);
	return ATTR(mode);
}

function append_char(mode: number): string {
	if (!(opt32() & (OPT_F | OPT_p))) return '\0';
	if (S_ISDIR(mode)) return '/';
	if (!(opt32() & OPT_F)) return '\0';
	if (S_ISREG(mode) && mode & 0o111) return '*';
	return APPCHAR(mode);
}

function calc_name_len(name: string): number {
	const uni_stat: UniStat = { byte_count: 0, unicode_count: 0, unicode_width: 0 };
	name = printable_string2(uni_stat, name);
	if (!(opt32() & OPT_Q)) return uni_stat.unicode_width;
	let len = 2 + uni_stat.unicode_width;
	for (const ch of name) if (ch === '"' || ch === '\\') len++;
	return len;
}

function print_name(name: string): number {
	const uni_stat: UniStat = { byte_count: 0, unicode_count: 0, unicode_width: 0 };
	name = printable_string2(uni_stat, name);
	if (!(opt32() & OPT_Q)) {
		fputs_stdout(name);
		return uni_stat.unicode_width;
	}
	let len = 2 + uni_stat.unicode_width;
	putchar(34);
	for (const ch of name) {
		if (ch === '"' || ch === '\\') {
			putchar(92);
			len++;
		}
		putchar(ch.charCodeAt(0));
	}
	putchar(34);
	return len;
}

function display_single(dn: Dnode): number {
	let column = 0;
	let append = append_char(dn.dn_mode);
	const opt = opt32();
	let lpath: string | null = null;
	if (opt & OPT_l) if (S_ISLNK(dn.dn_mode)) lpath = xmalloc_readlink_or_warn(dn.fullname);

	if (opt & OPT_i) column += printf('%7llu ', dn.dn_ino);
	if (opt & OPT_s) {
		if (opt & OPT_h) column += printf('%7s ', make_human_readable_str(dn.dn_blocks * 512, 1, 0));
		else column += printf('%6llu ', Math.floor(dn.dn_blocks / 2));
	}
	if (opt & OPT_l) {
		column += printf('%-10s ', bb_mode_string(dn.dn_mode));
		column += printf('%4lu ', dn.dn_nlink);
		if (opt & OPT_n) {
			if (opt & OPT_g) column += printf('%-8u ', dn.dn_gid);
			else column += printf('%-8u %-8u ', dn.dn_uid, dn.dn_gid);
		} else {
			if (opt & OPT_g) column += printf('%-8s ', get_cached_groupname(dn.dn_gid));
			else column += printf('%-8s %-8s ', get_cached_username(dn.dn_uid), get_cached_groupname(dn.dn_gid));
		}
		const type = dn.dn_mode & S_IFMT;
		if (type === S_IFBLK || type === S_IFCHR) {
			column += printf('%4u, %3u ', dn.dn_rdev_maj, dn.dn_rdev_min);
		} else if (opt & OPT_h) {
			column += printf('%7s ', make_human_readable_str(dn.dn_size, 1, 0));
		} else {
			column += printf('%9llu ', dn.dn_size);
		}
		if (opt & OPT_full_time) {
			const tm = localtime(dn.dn_time);
			const buf = tm ? strftime(29, '%Y-%m-%d %H:%M:%S %z', tm).s : '';
			column += printf('%s ', buf);
		} else {
			const filetime = ctime(dn.dn_time) ?? '';
			const age = G.current_time_t - dn.dn_time;
			if (age < (3600 * 24 * 365) / 2 && age > -15 * 60) {
				printf('%.12s ', filetime.slice(4));
			} else {
				const nl = filetime.indexOf('\n', 20);
				const ft = nl < 0 ? filetime : filetime.slice(0, nl) + ' ' + filetime.slice(nl + 1);
				printf('%.7s%6s', ft.slice(4), ft.slice(20));
			}
			column += 13;
		}
	}

	if (G.show_color) {
		let mode = dn.dn_mode_lstat;
		if (!mode) {
			const st = lstat(dn.fullname);
			if (st) mode = st.mode;
		}
		printf(ESC + '[%u;%um', bold(mode), fgcolor(mode));
	}
	column += print_name(dn.name);
	if (G.show_color) printf(ESC + '[m');

	if (lpath != null) {
		printf(' -> ');
		if (opt & (OPT_F | OPT_p) || G.show_color) {
			let mode = dn.dn_mode_stat;
			if (!mode) {
				const st = stat(dn.fullname);
				if (st) mode = st.mode;
			}
			append = append_char(mode);
			if (G.show_color) printf(ESC + '[%u;%um', bold(mode), fgcolor(mode));
		}
		column += print_name(lpath) + 4;
		if (G.show_color) printf(ESC + '[m');
	}
	if (opt & (OPT_F | OPT_p)) {
		if (append !== '\0') {
			putchar(append.charCodeAt(0));
			column++;
		}
	}
	return column >>> 0;
}

function display_files(dn: Dnode[], nfiles: number): void {
	let ncols: number, nrows: number;
	let column_width = 0;
	if (opt32() & (OPT_l | OPT_1)) {
		ncols = 1;
	} else {
		for (let i = 0; i < dn.length; i++) {
			const len = calc_name_len(dn[i].name);
			if (column_width < len) column_width = len;
		}
		column_width += 2 + (opt32() & OPT_Z ? 33 : 0) + (opt32() & OPT_i ? 8 : 0) + (opt32() & OPT_s ? 5 : 0);
		ncols = Math.floor((G.terminal_width >>> 0) / column_width);
	}
	if (ncols > 1) {
		nrows = Math.floor(nfiles / ncols);
		if (nrows * ncols < nfiles) nrows++;
	} else {
		nrows = nfiles;
		ncols = 1;
	}
	let column = 0;
	let nexttab = 0;
	for (let row = 0; row < nrows; row++) {
		for (let nc = 0; nc < ncols; nc++) {
			const i = opt32() & OPT_x ? row * ncols + nc : nc * nrows + row;
			if (i < nfiles) {
				if (column > 0) {
					// unsigned: a column past the tab stop wraps, and printf's
					// negative width then pads on the left as many spaces
					nexttab = (nexttab - column) >>> 0;
					printf('%*s', nexttab | 0, '');
					column = (column + nexttab) >>> 0;
				}
				nexttab = (column + column_width) >>> 0;
				column = (column + display_single(dn[i])) >>> 0;
			}
		}
		putchar(10);
		column = 0;
	}
}

// major ()/minor () of musl for Emscripten's 32-bit dev_t
const major = (x: number): number => (x >>> 8) & 0xfff;
const minor = (x: number): number => ((x >>> 12) & 0xffffff00) | (x & 0xff);

function my_stat(fullname: string, name: string, force_follow: boolean): Dnode | null {
	let statbuf: Stat | null;
	let dn_mode_stat = 0, dn_mode_lstat = 0;
	if (opt32() & OPT_L || force_follow) {
		statbuf = stat(fullname);
		if (!statbuf) {
			bb_simple_perror_msg(fullname);
			G.exit_code = 1;
			return null;
		}
		dn_mode_stat = statbuf.mode;
	} else {
		statbuf = lstat(fullname);
		if (!statbuf) {
			bb_simple_perror_msg(fullname);
			G.exit_code = 1;
			return null;
		}
		dn_mode_lstat = statbuf.mode;
	}
	let dn_time = statbuf.mtim.sec;
	if (opt32() & OPT_u) dn_time = statbuf.atim.sec;
	if (opt32() & OPT_c) dn_time = statbuf.ctim.sec;
	return {
		name, fullname, dn_mode_lstat, dn_mode_stat, dn_mode: statbuf.mode, dn_size: statbuf.size, dn_time,
		dn_ino: statbuf.ino, dn_blocks: statbuf.blocks, dn_nlink: statbuf.nlink, dn_uid: statbuf.uid, dn_gid: statbuf.gid,
		dn_rdev_maj: major(statbuf.rdev >>> 0), dn_rdev_min: minor(statbuf.rdev >>> 0),
	};
}

const isDotOrDotDot = (name: string): boolean => name === '.' || name === '..';

function count_dirs(dn: Dnode[] | null, which: number): number {
	if (!dn) return 0;
	let dirs = 0, all = 0;
	for (const d of dn) {
		all++;
		if (!S_ISDIR(d.dn_mode)) continue;
		if (which !== SPLIT_SUBDIR || !isDotOrDotDot(d.name)) dirs++;
	}
	return which !== SPLIT_FILE ? dirs : all - dirs;
}

function splitdnarray(dn: Dnode[] | null, which: number): Dnode[] | null {
	if (dn == null) return null;
	const dnp: Dnode[] = [];
	for (const d of dn) {
		if (S_ISDIR(d.dn_mode)) {
			if (which === SPLIT_FILE) continue;
			if (which & SPLIT_DIR || !isDotOrDotDot(d.name)) dnp.push(d);
		} else if (which === SPLIT_FILE) {
			dnp.push(d);
		}
	}
	return dnp;
}

// off_t difference squeezed into an int: its high 32 bits, low bit set
function squeeze(dif: number): number {
	return Number(BigInt.asIntN(32, BigInt.asUintN(64, BigInt(dif)) >> 32n)) | 1;
}

function sortcmp(d1: Dnode, d2: Dnode): number {
	const opt = opt32();
	let dif = 0;
	if (opt & OPT_dirs_first) {
		dif = Number(S_ISDIR(d2.dn_mode)) - Number(S_ISDIR(d1.dn_mode));
		if (dif !== 0) return opt & OPT_r ? -dif : dif;
	}
	if (opt & OPT_S) dif = d2.dn_size - d1.dn_size;
	else if (opt & OPT_t) dif = d2.dn_time - d1.dn_time;
	else if (opt & OPT_v) dif = strverscmp(d1.name, d2.name);
	else if (opt & OPT_X) dif = strcmp(strchrnul(d1.name, '.'), strchrnul(d2.name, '.'));
	if (dif === 0) dif = strcmp(d1.name, d2.name);
	else dif = squeeze(dif);
	return opt & OPT_r ? -dif : dif;
}

function dnsort(dn: Dnode[], size: number): void {
	qsort(dn, size, sortcmp);
}

function sort_and_display_files(dn: Dnode[], nfiles: number): void {
	dnsort(dn, nfiles);
	display_files(dn, nfiles);
}

function scan_one_dir(path: string): Dnode[] | null {
	const dir = warn_opendir(path);
	if (dir == null) {
		G.exit_code = 1;
		return null;
	}
	// the C list is built by prepending, so the array is in reverse readdir order
	const dn: Dnode[] = [];
	for (let entry = readdir(dir); entry != null; entry = readdir(dir)) {
		const d = entry.d_name;
		if (d[0] === '.') {
			if (!(opt32() & (OPT_a | OPT_A))) continue;
			if (!(opt32() & OPT_a) && (d.length === 1 || (d[1] === '.' && d.length === 2))) continue;
		}
		const fullname = concat_path_file(path, d);
		const cur = my_stat(fullname, bb_basename(fullname), false);
		if (!cur) continue;
		dn.unshift(cur);
	}
	closedir(dir);
	if (!dn.length) return null;
	return dn;
}

function scan_and_display_dirs_recur(dn: Dnode[], first: boolean): void {
	for (const d of dn) {
		if (G.show_dirname || opt32() & OPT_R) {
			if (!first) bb_putchar(10);
			first = false;
			printf('%s:\n', d.fullname);
		}
		const subdnp = scan_one_dir(d.fullname);
		const nfiles = subdnp ? subdnp.length : 0;
		if (nfiles > 0) {
			sort_and_display_files(subdnp!, nfiles);
			if (opt32() & OPT_R) {
				const dnd = splitdnarray(subdnp, SPLIT_SUBDIR)!;
				const dndirs = count_dirs(subdnp, SPLIT_SUBDIR);
				if (dndirs > 0) {
					dnsort(dnd, dndirs);
					scan_and_display_dirs_recur(dnd, false);
				}
			}
		}
	}
}

export function ls_main(_argc: number, argv: string[]): number {
	const color_str = 'always\0yes\0force\0auto\0tty\0if-tty\0';
	const color_opt = { v: 'always' as string | null };
	const ls_longopts = 'full-time\0\0\xff' + 'group-directories-first\0\0\xfe' + 'color\0\x02\xfd' + '\0';

	G.show_color = 0;
	G.exit_code = 0;
	G.show_dirname = 0;
	G.terminal_width = TERMINAL_WIDTH;
	G.current_time_t = time();

	G.terminal_width = get_terminal_width(0);
	G.terminal_width = (G.terminal_width - 1) >>> 0;

	const width = { v: G.terminal_width };
	const opt = getopt32long(argv, '^' + ls_options + '\0' +
		'nl:gl' + ':\xffl' + ':t-S:S-t' + ':H-L:L-H' + ':C-xl:x-Cl:l-xC' + ':C-1:1-C' + ':x-1:1-x' + ':c-u:u-c' + ':w+',
		ls_longopts, { v: null }, width, color_opt);
	G.terminal_width = width.v >>> 0;

	if (!is_TERM_dumb()) {
		const p = getenv('LS_COLORS');
		if (p == null || (p.length && strcmp(p, 'none') !== 0)) {
			if (isatty(1)) G.show_color = 1;
		}
	}
	if (opt & OPT_color) {
		const co = color_opt.v ?? '';
		if (co[0] === 'n') G.show_color = 0;
		else {
			switch (index_in_substrings(color_str, co)) {
				case 3:
				case 4:
				case 5:
					if (!is_TERM_dumb() && isatty(1)) G.show_color = 1;
					break;
				case 0:
				case 1:
				case 2:
					G.show_color = 1;
			}
		}
	}

	if (opt & OPT_d) g32.option_mask32 = (g32.option_mask32 & ~OPT_R) >>> 0;
	if (!(opt & OPT_l)) {
		if (opt & (OPT_c | OPT_u)) g32.option_mask32 = (g32.option_mask32 | OPT_t) >>> 0;
	}
	if (!(opt32() & (OPT_l | OPT_1 | OPT_x | OPT_C))) g32.option_mask32 = (g32.option_mask32 | (isatty(1) ? OPT_C : OPT_1)) >>> 0;

	let args = argv.slice(go.optind);
	if (!args.length) args = ['.'];
	if (args.length > 1) G.show_dirname = 1;

	const list: Dnode[] = [];
	for (const arg of args) {
		const cur = my_stat(arg, arg, !(opt32() & (OPT_l | OPT_i | OPT_s | OPT_F)) || !!(opt32() & OPT_H));
		if (!cur) continue;
		list.unshift(cur);
	}
	const nfiles = list.length;
	if (nfiles === 0) return G.exit_code;
	const dnp = list;

	if (opt32() & OPT_d) {
		sort_and_display_files(dnp, nfiles);
	} else {
		const dnd = splitdnarray(dnp, SPLIT_DIR)!;
		const dnf = splitdnarray(dnp, SPLIT_FILE)!;
		const dndirs = count_dirs(dnp, SPLIT_DIR);
		const dnfiles = nfiles - dndirs;
		if (dnfiles > 0) sort_and_display_files(dnf, dnfiles);
		if (dndirs > 0) {
			dnsort(dnd, dndirs);
			scan_and_display_dirs_recur(dnd, dnfiles === 0);
		}
	}
	return G.exit_code;
}
