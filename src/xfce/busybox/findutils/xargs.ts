// BusyBox 1.37.0, findutils/xargs.c (GPL-2.0-or-later).
// Copyright (C) 2002,2003 by Vladimir Oleynik <dzo@simtreas.ru>
// Every FEATURE_XARGS_SUPPORT_* option is off (allnoconfig), so this is
// "+trn:s:e::E:o": no quotes, -0, -I, -p, -x, -P or -a; and
// FEATURE_CLEAN_UP is off. BUF is the C buffer as byte codes; its
// indices stand for the C char pointers into it.
import { dup, errno } from '../runtime/libc.ts';
import { O_RDONLY } from '../runtime/syscalls.ts';
import { ENOENT } from '../runtime/errno.ts';
import { stderr, getchar, EOF } from '../runtime/stdio.ts';
import { fprintf } from '../runtime/printf.ts';
import { go } from '../runtime/getopt.ts';
import { getopt32long, No_argument } from '../libbb/getopt32.ts';
import { xatou_range } from '../libbb/xatonum.ts';
import { xopen, xdup2 } from '../libbb/xfuncs_printf.ts';
import { close_on_exec_on, bb_putchar_stderr } from '../libbb/xfuncs.ts';
import { bb_arg_max } from '../libbb/sysconf.ts';
import { spawn_and_wait } from '../libbb/vfork_daemon_rexec.ts';
import { bb_error_msg, bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';

const CURRENT_TTY = '/dev/tty';
const INT_MAX = 0x7fffffff;

const G = {
	args: [] as (string | null)[],
	eof_str: null as string | null,
	idx: 0,
	fd_tty: 0,
	fd_stdin: 0,
	xargs_exitcode: 0,
};

const OPT_VERBOSE = 1 << 0, OPT_NO_EMPTY = 1 << 1, OPT_UPTO_NUMBER = 1 << 2, OPT_UPTO_SIZE = 1 << 3,
	OPT_EOF_STRING1 = 1 << 5, OPT_STDIN_TTY = 1 << 6;
// CONFIRMATION is off
const OPT_INTERACTIVE = 0;
const OPTION_STR = '+trn:s:e::E:o';

let opt = 0;

// Returns 0 if xargs should continue (but may set G.xargs_exitcode to
// 123). Else sets G.xargs_exitcode to error code and returns nonzero.
function xargs_exec(): number {
	if (opt & OPT_STDIN_TTY) xdup2(G.fd_tty, 0);

	const args: string[] = [];
	for (let i = 0; G.args[i] != null; i++) args.push(G.args[i]!);
	let status = spawn_and_wait(args);
	// 0 if it succeeds; 123 if any invocation of the command exited with
	// status 1-125; 124 if the command exited with status 255; 125 if the
	// command is killed by a signal; 126 if the command cannot be run;
	// 127 if the command is not found; 1 if some other error occurred.
	ret: {
		if (status < 0) {
			bb_simple_perror_msg(args[0]);
			status = errno() === ENOENT ? 127 : 126;
		} else if (status >= 0x180) {
			bb_error_msg("'%s' terminated by signal %u", args[0], status - 0x180);
			status = 125;
		} else if (status !== 0) {
			if (status === 255) {
				bb_error_msg('%s: exited with status 255; aborting', args[0]);
				status = 124;
				break ret;
			}
			// "123 if any invocation of the command exited with status
			// 1-125": a nonzero exit code is remembered, but does not
			// cause xargs to stop: we return 0.
			G.xargs_exitcode = 123;
			status = 0;
		}
	}
	if (status !== 0) G.xargs_exitcode = status;
	if (opt & OPT_STDIN_TTY) xdup2(G.fd_stdin, 0);
	return status;
}

// In POSIX/C locale isspace is only these chars: "\t\n\v\f\r" and space.
const ISSPACE = (a: number): boolean => {
	const x = (a - 9) & 0xff;
	return x === 32 - 9 || x <= 13 - 9;
};

function store_param(s: string | null): void {
	G.args[G.idx++] = s;
}

const strlen = (b: number[], from: number): number => {
	let i = from;
	while (b[i]) i++;
	return i - from;
};
const cstrAt = (b: number[], from: number): string => {
	let s = '';
	for (let i = from; b[i]; i++) s += String.fromCharCode(b[i]);
	return s;
};

// process_stdin without FEATURE_XARGS_SUPPORT_QUOTES: reads characters
// into buf[n_max_chars+1], and when a parameter delimiter is seen, stores
// the new parameter in args[]. If the last chars do not form a complete
// parameter, the index of the first such "tail character" is returned;
// otherwise it indexes a NUL byte. On entry, buf[] may contain some
// "seed chars" which are to become the beginning of the first parameter.
function process_stdin(n_max_chars: number, n_max_arg: number, buf: number[]): number {
	let s = 0; // start of the word
	let p = s + strlen(buf, 0); // end of the word
	const end = n_max_chars; // past buffer's end

	ret: for (;;) {
		let c = getchar();
		if (c === EOF) {
			if (p === s) break ret;
		}
		if (c === EOF || ISSPACE(c)) {
			if (p === s) continue;
			c = EOF;
		}
		buf[p++] = c === EOF ? 0 : c;
		if (c === EOF) { // word's delimiter or EOF detected
			// A full word is loaded
			if (G.eof_str != null) {
				if (cstrAt(buf, s) === G.eof_str) {
					while (getchar() !== EOF) continue;
					p = s;
					break ret;
				}
			}
			store_param(cstrAt(buf, s));
			s = p;
			n_max_arg--;
			if (n_max_arg === 0) break ret;
		}
		if (p === end) break ret;
	}
	buf[p] = 0;
	// store_param(NULL) - caller will do it
	return s;
}

export function xargs_main(_argc: number, argv: string[]): number {
	G.args = [];
	G.eof_str = null;
	G.idx = 0;
	G.xargs_exitcode = 0;

	const max_args = { v: null as string | null };
	const max_chars = { v: null as string | null };
	const eof_str = { v: null as string | null };
	opt = getopt32long(argv, OPTION_STR, 'no-run-if-empty\0' + No_argument + 'r', max_args, max_chars, eof_str, eof_str);
	G.eof_str = eof_str.v;

	// -E "" exists for portability: old xargs was using "_" as default
	// for -E / -e, so scripts pass an empty -E to turn that off
	if (opt & OPT_EOF_STRING1 && G.eof_str!.length === 0) G.eof_str = null;

	let args = argv.slice(go.optind);
	if (!args.length) {
		// default behavior is to echo all the filenames
		args = ['echo'];
	}

	// "The xargs utility shall limit the command line length such that
	// when the command line is invoked, the combined argument and
	// environment lists shall not exceed {ARG_MAX}-2048 bytes".
	let n_max_chars = bb_arg_max();
	if (n_max_chars > 32 * 1024) n_max_chars = 32 * 1024;
	// POSIX suggests substracting 2048 bytes from sysconf(_SC_ARG_MAX) so
	// that the process may safely modify its environment.
	n_max_chars -= 2048;

	if (opt & OPT_UPTO_SIZE) n_max_chars = xatou_range(max_chars.v!, 1, INT_MAX);
	// Account for prepended fixed arguments
	{
		let n_chars = 0;
		for (const a of args) n_chars += a.length + 1;
		n_max_chars = (n_max_chars - n_chars) | 0;
	}
	// Sanity check
	if (n_max_chars <= 0) bb_simple_error_msg_and_die("can't fit single argument within argument list size limit");

	// xzalloc (n_max_chars + 1): unwritten bytes read as 0
	const buf: number[] = [];

	let n_max_arg = n_max_chars;
	if (opt & OPT_UPTO_NUMBER) n_max_arg = xatou_range(max_args.v!, 1, INT_MAX);

	// Store the command to be executed, part 1.
	for (const a of args) store_param(a);

	if (opt & OPT_STDIN_TTY) {
		G.fd_tty = xopen(CURRENT_TTY, O_RDONLY);
		close_on_exec_on(G.fd_tty);
		G.fd_stdin = dup(0);
		close_on_exec_on(G.fd_stdin);
	}

	const initial_idx = G.idx;
	for (;;) {
		G.idx = initial_idx;
		const rem = process_stdin(n_max_chars, n_max_arg, buf);
		store_param(null);

		if (G.args[initial_idx] == null) { // not even one ARG was added?
			if (buf[rem]) bb_simple_error_msg_and_die('argument line too long');
			if (opt & OPT_NO_EMPTY) break;
		}
		opt |= OPT_NO_EMPTY;

		if (opt & (OPT_INTERACTIVE | OPT_VERBOSE)) {
			let fmt = '%s';
			for (let i = 0; G.args[i] != null; i++) {
				fprintf(stderr, fmt, G.args[i]);
				fmt = ' %s';
			}
			if (!(opt & OPT_INTERACTIVE)) bb_putchar_stderr(10);
		}

		if (xargs_exec() !== 0) break; // G.xargs_exitcode is set by xargs_exec()

		// overlapping_strcpy (buf, rem)
		const tail = cstrAt(buf, rem);
		for (let i = 0; i < tail.length; i++) buf[i] = tail.charCodeAt(i);
		buf[tail.length] = 0;
	}

	return G.xargs_exitcode;
}
