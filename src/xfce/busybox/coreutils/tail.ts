// BusyBox 1.37.0, coreutils/tail.c (GPL-2.0-or-later).
// Copyright (C) 2001 by Matt Kraai <kraai@alumni.carnegiemellon.edu>.
// FEATURE_FANCY_TAIL is on (-q, -s, -v, -F and the legacy "-N"/"+N"
// first argument); FEATURE_CLEAN_UP is off. BUFSIZ is musl's 1024. The
// tail buffer is a byte array grown the way upstream's xrealloc grows it,
// so every read is as long as upstream's.
import { lseek, fstat, open, sleep, stat } from '../runtime/libc.ts';
import { dprintf } from '../runtime/printf.ts';
import { BUFSIZ } from '../runtime/stdio.ts';
import { O_RDONLY, S_IFMT, S_IFIFO } from '../runtime/syscalls.ts';
import { getopt32 } from '../libbb/getopt32.ts';
import { go } from '../runtime/getopt.ts';
import { xatou_sfx, bkm_suffixes } from '../libbb/xatonum.ts';
import { full_read } from '../libbb/read.ts';
import { bb_copyfd_size } from '../libbb/copyfd.ts';
import { open_or_warn_stdin, STDIN_NAME } from '../libbb/wfopen_input.ts';
import { xlseek, xwrite, xmove_fd } from '../libbb/xfuncs_printf.ts';
import { bb_perror_msg, bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { bb_error_msg, bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_perror_nomsg_and_die } from '../libbb/perror_nomsg_and_die.ts';
import { bb_msg_read_error } from '../libbb/messages.ts';

const SEEK_SET = 0, SEEK_CUR = 1, SEEK_END = 2;
const INT_MAX = 0x7fffffff;
const UINT_MAX = 0xffffffff;
const header_fmt_str = '\n==> %s <==\n';

export function tail_main(argc: number, argv: string[]): number {
	// struct globals: zero at the start of the process
	const G = { from_top: false, exitcode: 0 };

	const tail_xprint_header = (fmt: string, filename: string): void => {
		if (dprintf(1, fmt, filename) < 0) bb_perror_nomsg_and_die();
	};

	const tail_read = (fd: number, buf: Uint8Array, count: number): number => {
		const r = full_read(fd, buf, count);
		if (r < 0) {
			bb_simple_perror_msg(bb_msg_read_error);
			G.exitcode = 1;
		}
		return r;
	};

	const eat_num = (p: string): number => {
		if (p[0] === '-') p = p.slice(1);
		else if (p[0] === '+') {
			p = p.slice(1);
			G.from_top = true;
		}
		return xatou_sfx(p, bkm_suffixes);
	};

	let count = 10;
	const sleep_period = { v: 1 };
	const str_c = { v: null as string | null };
	const str_n = { v: null as string | null };
	let header_threshold = 1;

	// the legacy initial numeric option without -n
	if (argv[1] !== undefined && (argv[1][0] === '+' || argv[1][0] === '-') && (((argv[1].charCodeAt(1) || 0) - 48) & 0xff) <= 9) {
		count = eat_num(argv[1]);
		argv = argv.slice(1);
		argc--;
	}

	// -s NUM; -F implies -f
	let opt = getopt32(argv, '^fc:n:qs:+vF\0Ff', str_c, str_n, sleep_period);
	if (opt & 0x2) count = eat_num(str_c.v!);
	if (opt & 0x4) count = eat_num(str_n.v!);
	// -q: nfiles can never exceed header_threshold
	if (opt & 0x8) header_threshold = UINT_MAX;
	if (opt & 0x20) header_threshold = 0;
	const FOLLOW_RETRY = opt & 0x40;
	const COUNT_BYTES = opt & 0x2;
	argc -= go.optind;
	argv = argv.slice(go.optind);

	// open all the files
	const fds: number[] = [];
	if (argv[0] === undefined) {
		const statbuf = fstat(0);
		if (statbuf && (statbuf.mode & S_IFMT) === S_IFIFO) {
			// clear FOLLOW
			opt &= ~1;
		}
		argv[0] = STDIN_NAME;
	}
	const FOLLOW = (): number => opt & 0x1;
	let nfiles = 0;
	let i = 0;
	do {
		const fd = open_or_warn_stdin(argv[i]);
		if (fd < 0 && !FOLLOW_RETRY) {
			G.exitcode = 1;
			continue;
		}
		fds[nfiles] = fd;
		argv[nfiles++] = argv[i];
	} while (++i < argc);

	if (!nfiles) bb_simple_error_msg_and_die('no files');

	// prepare the buffer (size_t arithmetic: count + BUFSIZ wraps)
	let tailbufsize = BUFSIZ;
	if (!G.from_top && COUNT_BYTES) {
		if (tailbufsize < ((count + BUFSIZ) >>> 0)) tailbufsize = (count + BUFSIZ) >>> 0;
	}
	// allocated on first use: tail -c1024m of a regular file needs none
	let tailbuf: Uint8Array | null = null;

	// no leading newline in the header of the first output
	let fmt: string | null = header_fmt_str.slice(1);
	i = 0;
	do {
		const fd = fds[i];
		// may happen with -F
		if (fd < 0) continue;
		if (nfiles > header_threshold) {
			tail_xprint_header(fmt!, String(argv[i]));
			fmt = header_fmt_str;
		}
		if (!G.from_top) {
			let current = lseek(fd, 0, SEEK_END);
			if (current > 0) {
				if (COUNT_BYTES) {
					// seekable: back up COUNT bytes (not past the start);
					// files of size 0 (/proc) are read instead
					if (count === 0) continue;
					current -= count;
					if (current < 0) current = 0;
					xlseek(fd, current, SEEK_SET);
					bb_copyfd_size(fd, 1, count);
					continue;
				}
				// seekable lines: assume lines under 64k
				let off = (count | 0xf) >>> 0;
				if (off > Math.trunc(INT_MAX / (64 * 1024))) off = Math.trunc(INT_MAX / (64 * 1024));
				current -= off * (64 * 1024);
				if (current < 0) current = 0;
				xlseek(fd, current, SEEK_SET);
			}
		}

		if (!tailbuf) tailbuf = new Uint8Array(tailbufsize);
		let buf = 0;
		let taillen = 0;
		// "saw the first line/byte", for +N (1-based)
		let seen = 1;
		let newlines_seen = 0;
		let nread: number;
		while ((nread = tail_read(fd, tailbuf.subarray(buf), tailbufsize - taillen)) > 0) {
			if (G.from_top) {
				let nwrite = nread;
				if (seen < count) {
					// skip a few more bytes or lines
					if (COUNT_BYTES) {
						nwrite = (nwrite - ((count - seen) >>> 0)) | 0;
						seen = (seen + nread) >>> 0;
					} else {
						let s = buf;
						do {
							--nwrite;
							if (tailbuf[s++] === 10 && (seen = (seen + 1) >>> 0) === count) break;
						} while (nwrite);
					}
				}
				if (nwrite > 0) xwrite(1, tailbuf.subarray(buf + nread - nwrite), nwrite);
			} else if (count) {
				if (COUNT_BYTES) {
					taillen += nread;
					if (taillen > (count | 0)) {
						tailbuf.copyWithin(0, taillen - count, taillen);
						taillen = count;
					}
				} else {
					let k = nread;
					let newlines_in_buf = 0;
					// count '\n' in the last read
					do {
						k--;
						if (tailbuf[buf + k] === 10) newlines_in_buf++;
					} while (k);
					if (newlines_seen + newlines_in_buf < (count | 0)) {
						newlines_seen += newlines_in_buf;
						taillen += nread;
					} else {
						const extra = tailbuf[buf + nread - 1] !== 10 ? 1 : 0;
						k = (newlines_seen + newlines_in_buf + extra - count) | 0;
						let s = 0;
						while (k) {
							if (tailbuf[s] === 10) k--;
							s++;
						}
						taillen += nread - s;
						tailbuf.copyWithin(0, s, s + taillen);
						newlines_seen = (count - extra) | 0;
					}
					if (tailbufsize < taillen + BUFSIZ) {
						tailbufsize = taillen + BUFSIZ;
						const grown = new Uint8Array(tailbufsize);
						grown.set(tailbuf.subarray(0, Math.min(tailbuf.length, tailbufsize)));
						tailbuf = grown;
					}
				}
				buf = taillen;
			}
		}
		if (!G.from_top) xwrite(1, tailbuf, taillen);
	} while (++i < nfiles);
	let prev_fd = fds[i - 1];

	tailbuf = new Uint8Array(BUFSIZ);
	fmt = null;

	if (FOLLOW()) for (;;) {
		sleep(sleep_period.v);
		i = 0;
		do {
			// STDIN_NAME is a String object; the C code passes its text
			const filename = String(argv[i]);
			let fd = fds[i];
			let new_fd = -1;
			if (FOLLOW_RETRY) {
				const fsbuf = fd < 0 ? null : fstat(fd);
				const sbuf = fsbuf ? stat(filename) : null;
				if (!fsbuf || !sbuf || fsbuf.dev !== sbuf.dev || fsbuf.ino !== sbuf.ino) {
					// created, renamed or deleted
					new_fd = open(filename, O_RDONLY, 0);
					if (new_fd >= 0) {
						bb_error_msg('%s has %s; following end of new file', filename, fd < 0 ? 'appeared' : 'been replaced');
						if (fd < 0) {
							// no fd for this file yet: use new_fd now
							fds[i] = fd = new_fd;
							new_fd = -1;
						}
					} else if (fd >= 0) {
						bb_perror_msg('%s has been renamed or deleted', filename);
					}
				}
			}
			if (fd < 0) continue;
			if (nfiles > header_threshold) fmt = header_fmt_str;
			for (;;) {
				// tail -f keeps following truncated files; /proc files
				// report st_size 0 and are not seeked
				const sbuf = fstat(fd);
				if (sbuf && sbuf.size > 0) {
					const current = lseek(fd, 0, SEEK_CUR);
					if (sbuf.size < current) xlseek(fd, 0, SEEK_SET);
				}
				const nread = tail_read(fd, tailbuf, BUFSIZ);
				if (nread <= 0) {
					if (new_fd < 0) break;
					// switch to tail -F of the new file
					xmove_fd(new_fd, fd);
					new_fd = -1;
					continue;
				}
				if (fmt && fd !== prev_fd) {
					tail_xprint_header(fmt, filename);
					fmt = null;
					prev_fd = fd;
				}
				xwrite(1, tailbuf, nread);
			}
		} while (++i < nfiles);
	}
	return G.exitcode;
}
