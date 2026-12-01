// GNU findutils 4.10.0, xargs/xargs.c (GPL-3.0-or-later).
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// Written by Mike Rendell and David MacKenzie, with modifications by James
// Youngman and Dmitry V. Levin. getopt_long below follows glibc 2.41
// posix/getopt.c (LGPL-2.1-or-later), Copyright (C) 1987-2025 Free Software
// Foundation, Inc. The System boundary replaces fork, exec and waitpid.
import { type Bytes, type Child, type Input, type SpawnResult, type System, errnoOf } from './system';
import { Exit, Stream, closeStdout, error, quote, quotearg, QuotingStyle, type Proc } from './lib';
import {
	BC_INIT_STATUS, bc_args_exceed_testing_limit, bc_clear_args, bc_do_exec, bc_do_insert, bc_init_controlinfo,
	bc_push_arg, bc_size_of_environment, bc_use_sensible_arg_max, cstr,
	type BuildcmdControl, type BuildcmdState,
} from './buildcmd';

const EOF = -1;
const EXIT_SUCCESS = 0, EXIT_FAILURE = 1;
// SIG_ATOMIC_MAX
const MAX_PROC_MAX = 2147483647;
const XARGS_POSIX_HEADROOM = 2048;

// xargs exits with status values with specific meanings (a POSIX
// requirement).
const XARGS_EXIT_CLIENT_EXIT_NONZERO = 123; // utility exited with nonzero status
const XARGS_EXIT_CLIENT_EXIT_255 = 124; // utility exited with status 255
const XARGS_EXIT_CLIENT_FATAL_SIG = 125; // utility died from a fatal signal
const XARGS_EXIT_COMMAND_CANNOT_BE_RUN = 126; // cannot run the command
const XARGS_EXIT_COMMAND_NOT_FOUND = 127; // cannot find the command
// Exit status values the child might use.
const CHILD_EXIT_PLEASE_STOP_IMMEDIATELY = 255;

// _exit (): ends the process without running the atexit handlers, unlike
// Exit, which exit () throws.
class ImmediateExit extends Error {
	status: number;
	constructor(status: number) {
		super('_exit ' + status);
		this.status = status;
	}
}

// A FILE opened for reading: getc over BUFSIZ reads. A read error ends the
// input like end of file, as getc returning EOF does.
class Reader {
	input: Input;
	buf = '';
	pos = 0;
	eof = false;
	// The errno of a failed read: ferror (stream).
	error: string | null = null;
	constructor(input: Input) {
		this.input = input;
	}
	async getc(): Promise<number> {
		if (this.pos < this.buf.length) return this.buf.charCodeAt(this.pos++);
		return this.fill();
	}
	// glibc 2.28 and later keep EOF sticky: once seen, getc does not read
	// again.
	async fill(): Promise<number> {
		if (this.eof) return EOF;
		let data: Bytes;
		try { data = await this.input.read(4096); }
		catch (e) {
			this.error = errnoOf(e);
			data = '';
		}
		if (!data) {
			this.eof = true;
			return EOF;
		}
		this.buf = data;
		this.pos = 1;
		return data.charCodeAt(0);
	}
}

// One entry of pids[]: a running child and, once it ended, its result.
interface ProcSlot {
	child: Child;
	argv0: Bytes;
	result: SpawnResult | null;
}

// The globals of xargs.c, one set per invocation of main.
interface Xargs {
	sys: System;
	proc: Proc;
	// environ: --process-slot-var unsets a variable in it.
	env: Record<Bytes, Bytes>;
	input_stream: Reader;
	// Buffer for reading arguments from input.
	linebuf: Bytes;
	keep_stdin: boolean;
	// Line number in stdin since the last command was executed.
	lineno: number;
	bc_state: BuildcmdState;
	bc_ctl: BuildcmdControl;
	// Did we already complain about NUL characters in the input?
	nullwarning_given: boolean;
	// If not null, when this string is read on stdin it is treated as EOF.
	eof_str: Bytes | null;
	// true when building up initial arguments in cmd_argv.
	initial_args: boolean;
	// If nonzero, the maximum number of child processes that can be running
	// at once.
	proc_max: number;
	// Did we fork a child yet?
	procs_executed: boolean;
	// The number of elements in pids.
	procs_executing: number;
	// Child processes currently executing; null marks a free slot.
	pids: (ProcSlot | null)[];
	// Children that ended and are not reaped yet, in the order they ended,
	// as waitpid (-1) returns them.
	ended: ProcSlot[];
	// Resolves a blocked waitpid when a child ends.
	wake: (() => void) | null;
	// If true, we've been signaled that we can start more child processes.
	stop_waiting: boolean;
	// Exit status; nonzero if any child process exited with a status of
	// 1-125.
	child_error: number;
	original_exit_value: number;
	// wait_for_proc_all's static guard against reentry.
	waiting: boolean;
	// If true, open /dev/tty in the child process before executing the
	// command (option -o).
	open_tty: boolean;
	// If true, print each command on stderr before executing it (-t).
	print_command: boolean;
	// If true, query the user before executing each command, and only
	// execute the command if the user responds affirmatively.
	query_before_executing: boolean;
	// The delimiter for input arguments, consulted only with -0 or -d.
	input_delimiter: number;
	// Name of the environment variable which says which 'slot' the child
	// process is in.
	slot_var_name: Bytes | null;
	read_line_eof: boolean;
	read_string_eof: boolean;
	tty_stream: Reader | null;
}

const isdigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9';
const ISBLANK = (c: number) => c === 0x20 || c === 0x09;
const ISSPACE = (c: number) => ISBLANK(c) || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x0b;
// Return true if S is the EOF string.
const EOF_STR = (x: Xargs, s: Bytes) => x.eof_str !== null && x.eof_str === cstr(s);

// strtoul (p, &endp, base) for an unsigned long, saturating on overflow.
function strtoul(s: Bytes, base: number): { val: bigint; end: number; erange: boolean } {
	let i = 0;
	while (i < s.length && ' \t\n\v\f\r'.includes(s[i])) i++;
	let neg = false;
	if (s[i] === '+' || s[i] === '-') neg = s[i++] === '-';
	if (base === 16 && s[i] === '0' && (s[i + 1] === 'x' || s[i + 1] === 'X') && /[0-9a-fA-F]/.test(s[i + 2] ?? '')) i += 2;
	const start = i;
	let val = 0n;
	const ULONG_MAX = (1n << 64n) - 1n;
	let erange = false;
	for (; i < s.length; i++) {
		const d = parseInt(s[i], base);
		if (Number.isNaN(d) || !/[0-9a-zA-Z]/.test(s[i])) break;
		val = val * BigInt(base) + BigInt(d);
		if (val > ULONG_MAX) erange = true;
	}
	if (i === start) return { val: 0n, end: 0, erange: false };
	if (erange) val = ULONG_MAX;
	else if (neg) val = (ULONG_MAX + 1n - val) & ULONG_MAX;
	return { val, end: i, erange };
}

async function get_char_oct_or_hex_escape(x: Xargs, s: Bytes): Promise<number> {
	let p: number;
	let base = 8;

	if (s[1] === 'x') {
		// hex
		p = 2;
		base = 16;
	} else if (isdigit(s[1])) {
		// octal
		p = 1;
		base = 8;
	} else {
		p = 0;
		await error(x.proc, EXIT_FAILURE, 0, `Invalid escape sequence ${s} in input delimiter specification.`);
	}
	const r = strtoul(s.slice(p), base);
	const endp = r.end === 0 ? p : p + r.end;

	if (r.erange || r.val > 255n) {
		if (base === 16)
			await error(x.proc, EXIT_FAILURE, 0, `Invalid escape sequence ${s} in input delimiter specification; character values must not exceed ff.`);
		else
			await error(x.proc, EXIT_FAILURE, 0, `Invalid escape sequence ${s} in input delimiter specification; character values must not exceed 377.`);
	}

	// check for trailing garbage
	if (endp < s.length)
		await error(x.proc, EXIT_FAILURE, 0, `Invalid escape sequence ${s} in input delimiter specification; trailing characters ${s.slice(endp)} not recognised.`);

	return Number(r.val);
}

async function get_input_delimiter(x: Xargs, s: Bytes): Promise<number> {
	if (s.length === 1) return s.charCodeAt(0);
	if (s[0] === '\\') {
		// an escape code
		switch (s[1]) {
		case 'a': return 0x07;
		case 'b': return 0x08;
		case 'f': return 0x0c;
		case 'n': return 0x0a;
		case 'r': return 0x0d;
		case 't': return 0x09;
		case 'v': return 0x0b;
		case '\\': return 0x5c;
		default: return get_char_oct_or_hex_escape(x, s);
		}
	}
	await error(x.proc, EXIT_FAILURE, 0, `Invalid input delimiter specification ${s}: the delimiter must be either a single character or an escape sequence starting with \\.`);
	return 0;
}

async function fail_due_to_env_size(x: Xargs): Promise<void> {
	await error(x.proc, EXIT_FAILURE, 0, 'environment is too large for exec');
}

async function warn_mutually_exclusive(x: Xargs, option: string, offending: string): Promise<void> {
	await error(x.proc, 0, 0, `warning: options ${offending} and ${option} are mutually exclusive, ignoring previous ${offending} value`);
}

// glibc getopt_long, REQUIRE_ORDER only: xargs's optstring starts with '+',
// so the scan stops at the first non-option and never permutes.
interface LongOption { name: string; has_arg: 0 | 1 | 2; val: string }
interface GetoptData { optind: number; optarg: Bytes | null; optopt: string; nextchar: Bytes | null; option_index: number }

async function process_long_option(x: Xargs, argv: Bytes[], longopts: LongOption[], d: GetoptData, prefix: string): Promise<string> {
	const argc = argv.length;
	const next = d.nextchar!;
	let nameend = next.indexOf('=');
	if (nameend < 0) nameend = next.length;
	const name = next.slice(0, nameend);
	let pfound: LongOption | null = null;
	let option_index = -1;

	// First look for an exact match.
	for (let i = 0; i < longopts.length; i++) {
		if (longopts[i].name === name) {
			pfound = longopts[i];
			option_index = i;
			break;
		}
	}

	if (pfound === null) {
		// Didn't find an exact match, so look for abbreviations.
		let ambig_set: boolean[] | null = null;
		let indfound = -1;
		for (let i = 0; i < longopts.length; i++) {
			const p = longopts[i];
			if (!p.name.startsWith(name)) continue;
			if (pfound === null) {
				// First nonexact match found.
				pfound = p;
				indfound = i;
			} else if (pfound.has_arg !== p.has_arg || pfound.val !== p.val) {
				// Second or later nonexact match found.
				if (!ambig_set) {
					ambig_set = new Array(longopts.length).fill(false);
					ambig_set[indfound] = true;
				}
				ambig_set[i] = true;
			}
		}
		if (ambig_set) {
			let msg = `${x.proc.programName}: option '${prefix}${next}' is ambiguous; possibilities:`;
			for (let i = 0; i < longopts.length; i++) if (ambig_set[i]) msg += ` '${prefix}${longopts[i].name}'`;
			await x.proc.stderr.put(msg + '\n');
			d.nextchar = null;
			d.optind++;
			d.optopt = '\0';
			return '?';
		}
		option_index = indfound;
	}

	if (pfound === null) {
		await x.proc.stderr.put(`${x.proc.programName}: unrecognized option '${prefix}${next}'\n`);
		d.nextchar = null;
		d.optind++;
		d.optopt = '\0';
		return '?';
	}

	// We have found a matching long option. Consume it.
	d.optind++;
	d.nextchar = null;
	if (nameend < next.length) {
		if (pfound.has_arg) {
			d.optarg = next.slice(nameend + 1);
		} else {
			await x.proc.stderr.put(`${x.proc.programName}: option '${prefix}${pfound.name}' doesn't allow an argument\n`);
			d.optopt = pfound.val;
			return '?';
		}
	} else if (pfound.has_arg === 1) {
		if (d.optind < argc) {
			d.optarg = argv[d.optind++];
		} else {
			await x.proc.stderr.put(`${x.proc.programName}: option '${prefix}${pfound.name}' requires an argument\n`);
			d.optopt = pfound.val;
			return '?';
		}
	}
	d.option_index = option_index;
	return pfound.val;
}

async function getopt_long(x: Xargs, argv: Bytes[], optstring: string, longopts: LongOption[], d: GetoptData): Promise<string | -1> {
	const argc = argv.length;
	d.optarg = null;
	if (optstring[0] === '+') optstring = optstring.slice(1);

	if (d.nextchar === null || d.nextchar === '') {
		// The special ARGV-element "--" means premature end of options.
		if (d.optind !== argc && argv[d.optind] === '--') {
			d.optind++;
			return -1;
		}
		if (d.optind === argc) return -1;
		// A non-option stops the scan in REQUIRE_ORDER.
		if (argv[d.optind][0] !== '-' || argv[d.optind].length === 1) return -1;
		if (argv[d.optind][1] === '-') {
			// "--foo" is always a long option.
			d.nextchar = argv[d.optind].slice(2);
			return process_long_option(x, argv, longopts, d, '--');
		}
		// It is not a long option. Skip the initial punctuation.
		d.nextchar = argv[d.optind].slice(1);
	}

	// Look at and handle the next short option-character.
	let c = d.nextchar[0];
	d.nextchar = d.nextchar.slice(1);
	const temp = optstring.indexOf(c);

	// Increment optind when we start to process its last character.
	if (d.nextchar === '') ++d.optind;

	if (temp < 0 || c === ':' || c === ';') {
		await x.proc.stderr.put(`${x.proc.programName}: invalid option -- '${c}'\n`);
		d.optopt = c;
		return '?';
	}
	if (optstring[temp + 1] === ':') {
		if (optstring[temp + 2] === ':') {
			// An option that accepts an argument optionally.
			if (d.nextchar !== '') {
				d.optarg = d.nextchar;
				d.optind++;
			} else {
				d.optarg = null;
			}
			d.nextchar = null;
		} else {
			// An option that requires an argument.
			if (d.nextchar !== '') {
				d.optarg = d.nextchar;
				d.optind++;
			} else if (d.optind === argc) {
				await x.proc.stderr.put(`${x.proc.programName}: option requires an argument -- '${c}'\n`);
				d.optopt = c;
				c = '?';
			} else {
				d.optarg = argv[d.optind++];
			}
			d.nextchar = null;
		}
	}
	return c;
}

const PROCESS_SLOT_VAR = 'process-slot-var';
const longopts: LongOption[] = [
	{ name: 'null', has_arg: 0, val: '0' },
	{ name: 'arg-file', has_arg: 1, val: 'a' },
	{ name: 'delimiter', has_arg: 1, val: 'd' },
	{ name: 'eof', has_arg: 2, val: 'e' },
	{ name: 'replace', has_arg: 2, val: 'I' },
	{ name: 'max-lines', has_arg: 2, val: 'l' },
	{ name: 'max-args', has_arg: 1, val: 'n' },
	{ name: 'open-tty', has_arg: 0, val: 'o' },
	{ name: 'interactive', has_arg: 0, val: 'p' },
	{ name: 'no-run-if-empty', has_arg: 0, val: 'r' },
	{ name: 'max-chars', has_arg: 1, val: 's' },
	{ name: 'verbose', has_arg: 0, val: 't' },
	{ name: 'show-limits', has_arg: 0, val: 'S' },
	{ name: 'exit', has_arg: 0, val: 'x' },
	{ name: 'max-procs', has_arg: 1, val: 'P' },
	{ name: 'process-slot-var', has_arg: 1, val: PROCESS_SLOT_VAR },
	{ name: 'version', has_arg: 0, val: 'v' },
	{ name: 'help', has_arg: 0, val: 'h' },
];

export async function main(argv: Bytes[], sys: System): Promise<number> {
	const proc: Proc = {
		programName: 'xargs',
		stdout: new Stream(sys.stdout, await sys.isatty(1) ? 'line' : 'full'),
		stderr: new Stream(sys.stderr, 'none'),
	};
	const x: Xargs = {
		sys, proc, env: { ...sys.env },
		input_stream: new Reader(sys.stdin), linebuf: '', keep_stdin: false, lineno: 0,
		bc_state: {
			cmd_argc: 0, cmd_argv: [], cmd_argv_alloc: 0, cmd_argv_chars: 0, cmd_initial_argv_chars: 0,
			usercontext: null, todo: 0, dir_fd: 0, largest_successful_arg_count: 0, smallest_failed_arg_count: 0,
		},
		bc_ctl: {} as BuildcmdControl,
		nullwarning_given: false, eof_str: null, initial_args: true,
		proc_max: 1, procs_executed: false, procs_executing: 0, pids: [], ended: [], wake: null,
		stop_waiting: false, child_error: EXIT_SUCCESS, original_exit_value: EXIT_SUCCESS, waiting: false,
		open_tty: false, print_command: false, query_before_executing: false, input_delimiter: 0,
		slot_var_name: null, read_line_eof: false, read_string_eof: false, tty_stream: null,
	};
	// atexit (close_stdin), atexit (wait_for_proc_all): run in reverse.
	const atexit: ((x: Xargs) => Promise<void>)[] = [close_stdin, wait_for_proc_all];
	const unregister: (() => void)[] = [];
	let status: number;
	try {
		status = await xargs_main(x, ['xargs', ...argv.map(cstr)], unregister);
	} catch (e) {
		if (e instanceof ImmediateExit) return finish(e.status);
		if (!(e instanceof Exit)) throw e;
		status = e.status;
	}
	// exit (): a handler that calls exit () again changes the status and
	// the remaining handlers still run; _exit () stops at once.
	while (atexit.length) {
		const handler = atexit.pop()!;
		try {
			await handler(x);
		} catch (e) {
			if (e instanceof ImmediateExit) return finish(e.status);
			if (!(e instanceof Exit)) throw e;
			status = e.status;
		}
	}
	return finish(status);

	function finish(code: number): number {
		for (const off of unregister) off();
		return code & 0xff;
	}
}

async function xargs_main(x: Xargs, argv: Bytes[], unregister: (() => void)[]): Promise<number> {
	const { proc, sys } = x;
	const bc_ctl = x.bc_ctl, bc_state = x.bc_state;
	let argc = argv.length;
	let show_limits = false; // --show-limits
	let always_run_command = true;
	let input_file: Bytes = '-'; // "-" is stdin
	let read_args = read_line;
	let act_on_init_result: (x: Xargs) => Promise<void> = async () => {};
	let catch_usr_signals = false;

	x.original_exit_value = EXIT_SUCCESS;

	// xargs is required by POSIX to allow 2048 bytes of headroom for extra
	// environment variables.
	const bcstatus = bc_init_controlinfo({ env: x.env, argMax: sys.argMax }, bc_ctl, XARGS_POSIX_HEADROOM);

	// A too large environment fails only after the options are parsed, so
	// "xargs --help" still works.
	if (bcstatus === BC_INIT_STATUS.BC_INIT_ENV_TOO_BIG) {
		act_on_init_result = fail_due_to_env_size;
	} else if (bcstatus === BC_INIT_STATUS.BC_INIT_CANNOT_ACCOMODATE_HEADROOM) {
		// Retrying with a smaller headroom would not be POSIX-compliant.
		act_on_init_result = fail_due_to_env_size;
	} else {
		// The combined argument and environment list shall not exceed
		// {ARG_MAX}-2048 bytes.
		const val = sys.argMax;
		if (val > 0) bc_ctl.arg_max = Math.min(bc_ctl.arg_max, val - XARGS_POSIX_HEADROOM);

		bc_ctl.exec_callback = (ctl, usercontext, argc, argv) => xargs_do_exec(x, ctl, usercontext, argc, argv);

		// Start with a reasonable default size, though this can be adjusted
		// via the -s option.
		bc_use_sensible_arg_max(bc_ctl);
	}

	const d: GetoptData = { optind: 1, optarg: null, optopt: '\0', nextchar: null, option_index: 0 };
	let optc: string | -1;
	while ((optc = await getopt_long(x, argv, '+0a:E:e::i::I:l::L:n:oprs:txP:d:', longopts, d)) !== -1) {
		const optarg = d.optarg;
		switch (optc) {
		case '0':
			read_args = read_string;
			x.input_delimiter = 0;
			break;

		case 'd':
			read_args = read_string;
			x.input_delimiter = await get_input_delimiter(x, optarg!);
			break;

		case 'E': // POSIX
		case 'e': // deprecated
			if (optarg !== null && optarg.length > 0) x.eof_str = optarg;
			else x.eof_str = null;
			break;

		case 'h':
			await usage(x, EXIT_SUCCESS);
			break;

		case 'I': // POSIX
		case 'i': // deprecated
			if (optarg !== null) bc_ctl.replace_pat = optarg;
			else bc_ctl.replace_pat = '{}';
			// -i excludes -n -l.
			if (bc_ctl.args_per_exec !== 0) {
				await warn_mutually_exclusive(x, '--replace/-I/-i', '--max-args');
				bc_ctl.args_per_exec = 0;
			}
			if (bc_ctl.lines_per_exec !== 0) {
				await warn_mutually_exclusive(x, '--replace/-I/-i', '--max-lines');
				bc_ctl.lines_per_exec = 0;
			}
			break;

		case 'L': // POSIX
			bc_ctl.lines_per_exec = await parse_num(x, optarg!, 'L', 1, -1, true);
			// -L excludes -i -n.
			if (bc_ctl.args_per_exec !== 0) {
				await warn_mutually_exclusive(x, '-L', '--max-args');
				bc_ctl.args_per_exec = 0;
			}
			if (bc_ctl.replace_pat !== null) {
				await warn_mutually_exclusive(x, '-L', '--replace');
				bc_ctl.replace_pat = null;
			}
			break;

		case 'l': // deprecated
			if (optarg !== null) bc_ctl.lines_per_exec = await parse_num(x, optarg, 'l', 1, -1, true);
			else bc_ctl.lines_per_exec = 1;
			// -l excludes -i -n.
			if (bc_ctl.args_per_exec !== 0) {
				await warn_mutually_exclusive(x, '--max-lines/-l', '--max-args');
				bc_ctl.args_per_exec = 0;
			}
			if (bc_ctl.replace_pat !== null) {
				await warn_mutually_exclusive(x, '--max-lines/-l', '--replace');
				bc_ctl.replace_pat = null;
			}
			break;

		case 'n':
			bc_ctl.args_per_exec = await parse_num(x, optarg!, 'n', 1, -1, true);
			// -n excludes -i -l.
			if (bc_ctl.lines_per_exec !== 0) {
				await warn_mutually_exclusive(x, '--max-args/-n', '--max-lines');
				bc_ctl.lines_per_exec = 0;
			}
			if (bc_ctl.replace_pat !== null) {
				if (bc_ctl.args_per_exec === 1) {
					// ignore -n1 in '-i -n1' - https://sv.gnu.org/patch/?1500
					bc_ctl.args_per_exec = 0;
				} else {
					await warn_mutually_exclusive(x, '--max-args/-n', '--replace');
					bc_ctl.replace_pat = null;
				}
			}
			break;

		// POSIX says it is not an error for -s to name a size the
		// implementation cannot support: the limit is used instead.
		case 's': {
			await act_on_init_result(x);
			let arg_size = await parse_num(x, optarg!, 's', 1, bc_ctl.posix_arg_size_max, false);
			if (arg_size > bc_ctl.posix_arg_size_max) {
				await error(proc, 0, 0, `warning: value ${arg_size} for -s option is too large, using ${bc_ctl.posix_arg_size_max} instead`);
				arg_size = bc_ctl.posix_arg_size_max;
			}
			bc_ctl.arg_max = arg_size;
			break;
		}

		case 'S':
			show_limits = true;
			break;

		case 't':
			x.print_command = true;
			break;

		case 'x':
			bc_ctl.exit_if_size_exceeded = true;
			break;

		case 'o':
			x.open_tty = true;
			break;

		case 'p':
			x.query_before_executing = true;
			x.print_command = true;
			break;

		case 'r':
			always_run_command = false;
			break;

		case 'P':
			// Allow only up to MAX_PROC_MAX child processes.
			x.proc_max = await parse_num(x, optarg!, 'P', 0, MAX_PROC_MAX, true);
			catch_usr_signals = true;
			break;

		case 'a':
			input_file = optarg!;
			break;

		case 'v':
			await display_findutils_version(x, 'xargs');
			return 0;

		case PROCESS_SLOT_VAR:
			if (optarg!.includes('='))
				await error(proc, EXIT_FAILURE, 0, `option --${longopts[d.option_index].name} may not be set to a value which includes \`='`);
			x.slot_var_name = optarg;
			// A failure here is fatal: otherwise two children could get the
			// same value for this variable (see set_slot_var).
			if (optarg === '')
				await error(proc, EXIT_FAILURE, 'EINVAL', `failed to unset environment variable ${optarg}`);
			delete x.env[optarg!];
			break;

		default:
			await usage(x, EXIT_FAILURE);
		}
	}
	let optind = d.optind;

	if (x.eof_str !== null && read_args === read_string)
		await error(proc, 0, 0, 'warning: the -E option has no effect if -0 or -d is used.\n');

	// Fail now if bc_init_controlinfo found the environment too large.
	await act_on_init_result(x);

	if (catch_usr_signals) {
		// Accept signals to increase or decrease the number of running
		// child processes. SA_RESTART: a blocked waitpid is not
		// interrupted, so the change shows when a child next exits.
		unregister.push(sys.onSignal(signal => {
			if (signal === 'SIGUSR1') increment_proc_max(x);
			else if (signal === 'SIGUSR2') decrement_proc_max(x);
		}));
	}

	if (input_file === '-') {
		x.input_stream = new Reader(sys.stdin);
	} else {
		x.keep_stdin = true; // see prep_child_for_exec ()
		try {
			x.input_stream = new Reader(await sys.openRead(input_file));
		} catch (e) {
			await error(proc, EXIT_FAILURE, errnoOf(e), `Cannot open input file ${quote(input_file)}`);
		}
	}

	if (bc_ctl.replace_pat !== null || bc_ctl.lines_per_exec) bc_ctl.exit_if_size_exceeded = true;

	if (optind === argc) {
		optind = 0;
		argc = 1;
		argv = ['echo'];
	}

	if (show_limits) {
		await proc.stderr.put(`Your environment variables take up ${bc_size_of_environment(x)} bytes\n`);
		await proc.stderr.put(`POSIX upper limit on argument length (this system): ${bc_ctl.posix_arg_size_max}\n`);
		await proc.stderr.put(`POSIX smallest allowable upper limit on argument length (all systems): ${bc_ctl.posix_arg_size_min}\n`);
		await proc.stderr.put(`Maximum length of command we could actually use: ${bc_ctl.posix_arg_size_max - bc_size_of_environment(x)}\n`);
		await proc.stderr.put(`Size of command buffer we are actually using: ${bc_ctl.arg_max}\n`);
		await proc.stderr.put(`Maximum parallelism (--max-procs must be no greater): ${MAX_PROC_MAX}\n`);

		if (await sys.isatty(0)) {
			await proc.stderr.put('\nExecution of xargs will continue now, and it will try to read its input and run commands; if this is not what you wanted to happen, please type the end-of-file keystroke.\n');
			if (always_run_command)
				await proc.stderr.put(`Warning: ${argv[optind]} will be run at least once.  If you do not want that to happen, then press the interrupt keystroke.\n`);
		}
	}

	if (bc_ctl.replace_pat === null) {
		for (; optind < argc; optind++)
			await bc_push_arg(proc, bc_ctl, bc_state, argv[optind], argv[optind].length + 1, null, 0, x.initial_args);
		x.initial_args = false;
		bc_ctl.initial_argc = bc_state.cmd_argc;
		bc_state.cmd_initial_argv_chars = bc_state.cmd_argv_chars;

		while (await read_args(x) !== -1) {
			if (bc_ctl.lines_per_exec && x.lineno >= bc_ctl.lines_per_exec) {
				await bc_do_exec(proc, bc_ctl, bc_state);
				x.lineno = 0;
			}
		}

		// SYSV xargs seems to do at least one exec, even if the input is
		// empty.
		if (bc_state.cmd_argc !== bc_ctl.initial_argc || (always_run_command && !x.procs_executed))
			await bc_do_exec(proc, bc_ctl, bc_state);
	} else {
		const arglen: number[] = [];
		for (let i = optind; i < argc; i++) arglen[i] = argv[i].length;
		bc_ctl.rplen = bc_ctl.replace_pat.length;
		let args: number;
		while ((args = await read_args(x)) !== -1) {
			let len = args;
			// Don't do insert on the command name.
			bc_clear_args(bc_ctl, bc_state);
			bc_state.cmd_argv_chars = 0; // begin at start of buffer

			await bc_push_arg(proc, bc_ctl, bc_state, argv[optind], arglen[optind] + 1, null, 0, x.initial_args);
			len--;
			x.initial_args = false;

			for (let i = optind + 1; i < argc; i++)
				await bc_do_insert(proc, bc_ctl, bc_state, argv[i], arglen[i], null, 0, x.linebuf, len, x.initial_args);
			await bc_do_exec(proc, bc_ctl, bc_state);
		}
	}

	x.original_exit_value = x.child_error;
	return x.child_error;
}

// Read a line of arguments from the input and add them to the list of
// arguments to pass to the command. Ignore blank lines and initial blanks.
// Single and double quotes and backslashes quote metacharacters and blanks
// as they do in the shell. Return -1 if eof (either physical or logical) is
// reached, otherwise the length of the last string read (including the
// null).
const NORM = 0, SPACE = 1, QUOTE = 2, BACKSLASH = 3;
async function read_line(x: Xargs): Promise<number> {
	const { bc_ctl, bc_state, proc } = x;
	const input = x.input_stream;
	// Start out in mode SPACE to always strip leading spaces (even with -i).
	let state = SPACE; // The type of character we last read.
	let prevc: number; // The previous value of c.
	let quotc = 0; // The last quote character read.
	let c = EOF;
	let first = true; // true if reading first arg on line.
	let seen_arg = false; // true if we have seen any arg (or part of one) yet
	let len: number;
	let p = '';
	// Including the NUL, the args must not grow past this point.
	const endbuf = bc_ctl.arg_max - bc_state.cmd_initial_argv_chars - 1;

	if (x.read_line_eof) return -1;
	for (;;) {
		prevc = c;
		c = input.pos < input.buf.length ? input.buf.charCodeAt(input.pos++) : await input.fill();

		if (c === EOF) {
			// COMPAT: SYSV seems to ignore stuff on a line that ends without
			// a \n; we don't.
			x.read_line_eof = true;
			if (p.length === 0) return -1;
			p += '\0';
			x.linebuf = p;
			len = p.length;
			if (state === QUOTE) {
				await exec_if_possible(x);
				await error(proc, EXIT_FAILURE, 0, `unmatched ${quotc === 0x22 ? 'double' : 'single'} quote; by default quotes are special to xargs unless you use the -0 option`);
			}
			if (first && EOF_STR(x, p)) return -1;
			if (bc_ctl.replace_pat === null) await bc_push_arg(proc, bc_ctl, bc_state, p, len, null, 0, x.initial_args);
			return len;
		}
		switch (state) {
		case SPACE:
			if (ISSPACE(c)) continue;
			state = NORM;
			// fallthrough
		case NORM:
			if (c === 0x0a) {
				if (!ISBLANK(prevc)) x.lineno++; // For -l.
				if (p.length === 0) {
					if (!seen_arg) {
						// Blank line.
						state = SPACE;
						continue;
					}
					// An empty argument, add it to the list as normal.
				}
				p += '\0';
				x.linebuf = p;
				len = p.length;
				if (EOF_STR(x, p)) {
					x.read_line_eof = true;
					return first ? -1 : len;
				}
				if (bc_ctl.replace_pat === null) await bc_push_arg(proc, bc_ctl, bc_state, p, len, null, 0, x.initial_args);
				return len;
			}
			seen_arg = true;

			// POSIX: In the POSIX locale, the separators are <SPC> and
			// <TAB>, but not <FF> or <VT>.
			if (bc_ctl.replace_pat === null && ISBLANK(c)) {
				p += '\0';
				x.linebuf = p;
				len = p.length;
				if (EOF_STR(x, p)) {
					x.read_line_eof = true;
					return first ? -1 : len;
				}
				await bc_push_arg(proc, bc_ctl, bc_state, p, len, null, 0, x.initial_args);
				p = '';
				state = SPACE;
				first = false;
				continue;
			}
			if (c === 0x5c) { // '\\'
				state = BACKSLASH;
				continue;
			}
			if (c === 0x27 || c === 0x22) { // '\'' '"'
				state = QUOTE;
				quotc = c;
				continue;
			}
			break;

		case QUOTE:
			if (c === 0x0a) {
				await exec_if_possible(x);
				await error(proc, EXIT_FAILURE, 0, `unmatched ${quotc === 0x22 ? 'double' : 'single'} quote; by default quotes are special to xargs unless you use the -0 option`);
			}
			if (c === quotc) {
				state = NORM;
				seen_arg = true; // Makes a difference for e.g. just '' or "" as the first arg on a line
				continue;
			}
			break;

		case BACKSLASH:
			state = NORM;
			break;
		}

		if (c === 0 && !x.nullwarning_given) {
			// This is just a warning message, issued once.
			await error(proc, 0, 0, 'WARNING: a NUL character occurred in the input.  It cannot be passed through in the argument list.  Did you mean to use the --null option?');
			x.nullwarning_given = true;
		}

		if (p.length >= endbuf) {
			await exec_if_possible(x);
			await error(proc, EXIT_FAILURE, 0, 'argument line too long');
		}
		p += String.fromCharCode(c);
	}
}

// Read a string (terminated by the delimiter, which may be NUL) from the
// input and add it to the list of arguments to pass to the command. Return
// the length of the added argument, including its terminating NUL, or -1
// when physical EOF came before any character. Characters read before EOF
// without a delimiter form the final argument.
async function read_string(x: Xargs): Promise<number> {
	const { bc_ctl, bc_state, proc } = x;
	const input = x.input_stream;
	let len: number;
	let p = '';
	// Including the NUL, the args must not grow past this point.
	const endbuf = bc_ctl.arg_max - bc_state.cmd_initial_argv_chars - 1;

	if (x.read_string_eof) return -1;
	for (;;) {
		const c = input.pos < input.buf.length ? input.buf.charCodeAt(input.pos++) : await input.fill();
		if (c === EOF) {
			x.read_string_eof = true;
			if (p.length === 0) return -1;
			p += '\0';
			x.linebuf = p;
			len = p.length;
			if (bc_ctl.replace_pat === null) await bc_push_arg(proc, bc_ctl, bc_state, p, len, null, 0, x.initial_args);
			return len;
		}
		if (c === x.input_delimiter) {
			x.lineno++; // For -l.
			p += '\0';
			x.linebuf = p;
			len = p.length;
			if (bc_ctl.replace_pat === null) await bc_push_arg(proc, bc_ctl, bc_state, p, len, null, 0, x.initial_args);
			return len;
		}
		if (p.length >= endbuf) {
			await exec_if_possible(x);
			await error(proc, EXIT_FAILURE, 0, 'argument line too long');
		}
		p += String.fromCharCode(c);
	}
}

// Print the arguments of the command to execute. If ASK is true, prompt
// the user for a response, and return true if the user responds
// affirmatively.
async function print_args(x: Xargs, ask: boolean): Promise<boolean> {
	const { proc, bc_state } = x;
	for (let i = 0; i < bc_state.cmd_argc - 1; i++) {
		await proc.stderr.put((i === 0 ? '' : ' ') + quotearg(bc_state.cmd_argv[i] ?? '', QuotingStyle.shell_escape));
		if (proc.stderr.error !== null) await error(proc, EXIT_FAILURE, proc.stderr.error, 'Failed to write to stderr');
	}

	if (ask) {
		if (!x.tty_stream) {
			try {
				x.tty_stream = new Reader(await x.sys.openRead('/dev/tty'));
			} catch (e) {
				await error(proc, EXIT_FAILURE, errnoOf(e), 'failed to open /dev/tty for reading');
			}
		}
		await proc.stderr.put('?...');
		if (!await proc.stderr.flush()) await error(proc, EXIT_FAILURE, proc.stderr.error!, 'Failed to write to stderr');

		const tty = x.tty_stream!;
		let c: number, savec: number;
		c = savec = await tty.getc();
		while (c !== EOF && c !== 0x0a) c = await tty.getc();
		if (c === EOF) await error(proc, EXIT_FAILURE, 0, 'Failed to read from stdin');
		if (savec === 0x79 || savec === 0x59) return true; // 'y' 'Y'
	} else {
		await proc.stderr.put('\n');
	}
	return false;
}

// The first free slot in pids: add_proc (0) in the C child, which gives the
// slot the parent's add_proc then fills.
function free_slot(x: Xargs): number {
	let i = 0;
	while (i < x.pids.length && x.pids[i]) i++;
	return i;
}

// The C child runs error (EXIT_FAILURE, ...) after fork; exit () then runs
// the inherited wait_for_proc_all, whose assertion fails in the child and
// aborts it. The parent reaps that as a child killed by SIGABRT.
async function child_aborts(x: Xargs, argv0: Bytes): Promise<void> {
	await x.proc.stderr.put(`${x.proc.programName}: xargs.c:1648: wait_for_proc_all: Assertion \`getpid () == parent' failed.\n`);
	add_proc(x, { pid: 0, wait: Promise.resolve({ signal: 6 }) }, argv0);
}

// Execute the command that has been built in cmd_argv. This may involve
// waiting for processes that were previously executed.
async function xargs_do_exec(x: Xargs, ctl: BuildcmdControl, usercontext: unknown, argc: number, argv: Bytes[]): Promise<number> {
	void ctl;
	void usercontext;
	void argc;
	const { proc, sys } = x;

	if (x.proc_max) {
		while (x.procs_executing >= x.proc_max) await wait_for_proc(x, false, 1);
	}

	if (!x.query_before_executing || await print_args(x, true)) {
		if (!x.query_before_executing && x.print_command) await print_args(x, false);

		// Before forking, reap any already-exited child, so none stays
		// unreaped while we build a new command line.
		await wait_for_proc(x, false, 0);

		// prep_child_for_exec (): the slot variable and the child's stdin.
		const env = { ...x.env };
		if (x.slot_var_name !== null) env[x.slot_var_name] = String(free_slot(x));
		let stdin: 'inherit' | 'null' | 'tty' = 'inherit';
		if (!x.keep_stdin || x.open_tty) {
			stdin = x.open_tty ? 'tty' : 'null';
			if (x.open_tty) {
				// Failing to open /dev/tty is fatal to the child.
				try {
					await (await sys.openRead('/dev/tty')).close();
				} catch (e) {
					await error(proc, 0, errnoOf(e), quote('/dev/tty'));
					await child_aborts(x, argv[0]);
					return 1;
				}
			}
		}

		let errno: string | null = null;
		let child: Child | null = null;
		let exceeded: boolean;
		try {
			exceeded = await bc_args_exceed_testing_limit(proc, { env }, argv);
		} catch (e) {
			if (!(e instanceof Exit)) throw e;
			await child_aborts(x, argv[0]);
			return 1;
		}
		if (exceeded) {
			errno = 'E2BIG';
		} else if (argv[0] === '') {
			// execvp ("") fails with ENOENT; spawn adapters reject an empty
			// file name with errors of their own.
			errno = 'ENOENT';
		} else {
			await proc.stdout.flush();
			await proc.stderr.flush();
			try {
				child = await sys.spawn(argv, { cwd: sys.cwd, env, stdin });
			} catch (e) {
				errno = errnoOf(e);
			}
			// pid 0: the System could not start the program. C learns that
			// through the close-on-exec pipe before going on; here wait
			// carries the errno.
			if (child && child.pid === 0) {
				const r = await child.wait;
				if (r.errno !== undefined) {
					errno = r.errno;
					child = null;
				}
			}
		}

		if (errno !== null) {
			// What the C child prints before _exit.
			if (errno !== 'E2BIG') await error(proc, 0, errno, argv[0]);
			// What the C parent does with the errno it read from the pipe.
			if (errno === 'E2BIG') return 0; // Failure; caller should pass fewer args
			else if (errno === 'ENOENT') throw new Exit(XARGS_EXIT_COMMAND_NOT_FOUND); // command cannot be found
			else throw new Exit(XARGS_EXIT_COMMAND_CANNOT_BE_RUN); // command cannot be run
		}
		add_proc(x, child!, argv[0]);
	}
	return 1; // Success
}

// Execute the command if possible.
async function exec_if_possible(x: Xargs): Promise<void> {
	const { bc_ctl, bc_state } = x;
	if (bc_ctl.replace_pat !== null || x.initial_args || bc_state.cmd_argc === bc_ctl.initial_argc || bc_ctl.exit_if_size_exceeded)
		return;
	await bc_do_exec(x.proc, bc_ctl, bc_state);
}

// Add the process CHILD to the list of processes that have been executed.
function add_proc(x: Xargs, child: Child, argv0: Bytes): number {
	// Find an empty slot.
	const i = free_slot(x);
	const slot: ProcSlot = { child, argv0, result: null };
	x.pids[i] = slot;
	x.procs_executing++;
	x.procs_executed = true;
	child.wait.then(result => {
		slot.result = result;
		x.ended.push(slot);
		x.wake?.();
	});
	return i;
}

// waitpid (-1, &status, nohang ? WNOHANG : 0): an ended child, 0 when
// WNOHANG finds none, -1 (ECHILD) when there is no child at all.
async function waitpid(x: Xargs, nohang: boolean): Promise<ProcSlot | 0 | -1> {
	for (;;) {
		const slot = x.ended.shift();
		if (slot) return slot;
		if (nohang) return 0;
		if (!x.pids.some(s => s && s.result === null)) return -1;
		await new Promise<void>(resolve => { x.wake = resolve; });
		x.wake = null;
	}
}

// If ALL is true, wait for all child processes to finish; otherwise, wait
// for one child process to finish, or for another signal that tells us
// that we can run more child processes. Remove the processes that finish
// from the list of executing processes.
async function wait_for_proc(x: Xargs, all: boolean, minreap: number): Promise<void> {
	const { proc } = x;
	let reaped = 0;
	let deferred_exit_status = 0;

	while (x.procs_executing) {
		let nohang = false;
		if (!all) {
			// Reaped enough: reap any dead children anyway, but do not
			// wait for any currently executing children to exit.
			if (reaped >= minreap) nohang = true;
		}

		x.stop_waiting = false;
		const slot = await waitpid(x, nohang);
		if (slot === -1) await error(proc, EXIT_FAILURE, 'ECHILD', 'error waiting for child process');
		if (slot === 0 || slot === -1) {
			// Nothing remained to be reaped: procs_executing is wrong.
			if (!nohang) await error(proc, 0, 0, `WARNING: Lost track of ${x.procs_executing} child processes`);
			break;
		}

		// Remove the child from the list.
		x.pids[x.pids.indexOf(slot)] = null;
		x.procs_executing--;
		reaped++;

		const set_deferred_exit_status = (n: number) => {
			if (deferred_exit_status < n) deferred_exit_status = n;
		};
		const r = slot.result!;
		const cmd = x.bc_state.cmd_argv[0] ?? '';
		if (r.errno !== undefined) {
			// A System that reports an exec failure only through wait: do
			// now what the C child and parent do right after the fork.
			if (r.errno !== 'E2BIG') await error(proc, 0, r.errno, slot.argv0);
			throw new Exit(r.errno === 'ENOENT' ? XARGS_EXIT_COMMAND_NOT_FOUND : XARGS_EXIT_COMMAND_CANNOT_BE_RUN);
		}
		const exitstatus = r.signal !== undefined ? 0 : (r.status ?? 0) & 0xff;
		if (exitstatus === CHILD_EXIT_PLEASE_STOP_IMMEDIATELY) {
			await error(proc, 0, 0, `${cmd}: exited with status 255; aborting`);
			set_deferred_exit_status(XARGS_EXIT_CLIENT_EXIT_255);
		}
		if (r.signal !== undefined) {
			await error(proc, 0, 0, `${cmd}: terminated by signal ${r.signal}`);
			set_deferred_exit_status(XARGS_EXIT_CLIENT_FATAL_SIG);
		}
		if (exitstatus !== 0) x.child_error = XARGS_EXIT_CLIENT_EXIT_NONZERO;
		if (deferred_exit_status && !all) break;
	}
	if (deferred_exit_status) {
		x.child_error = deferred_exit_status > x.child_error ? deferred_exit_status : x.child_error;
		throw new Exit(x.child_error);
	}
}

// Wait for all child processes to finish (an atexit handler).
async function wait_for_proc_all(x: Xargs): Promise<void> {
	if (x.waiting) return;

	x.waiting = true;
	await wait_for_proc(x, true, 0);
	x.waiting = false;

	if (x.original_exit_value !== x.child_error) {
		// wait_for_proc () changed child_error after exit () was called
		// with the old value; calling exit () twice is undefined, so
		// _exit () with the new one.
		throw new ImmediateExit(x.child_error);
	}
}

// gnulib closein.c close_stdin, an atexit handler. A read error on stdin
// fails close_stream, which reports it with errno 0. Unread buffered input
// is not given back to a seekable stdin: the System has no lseek.
async function close_stdin(x: Xargs): Promise<void> {
	const fail = x.input_stream.input === x.sys.stdin && x.input_stream.error !== null;
	if (fail) await error(x.proc, 0, 0, 'error closing file');
	const failed = await closeStdout(x.proc);
	if (failed !== null) throw new ImmediateExit(failed);
	if (fail) throw new ImmediateExit(EXIT_FAILURE);
}

// Increment or decrement the number of processes we can start
// simultaneously, when we receive a signal from the outside world. Take
// care around proc_max == 0 (unlimited children) and proc_max == 1 (don't
// decrement to zero).
function increment_proc_max(x: Xargs): void {
	// If user increments from 0 to 1, we'll take it and serialize.
	if (x.proc_max < MAX_PROC_MAX) x.proc_max++;
	// If we're waiting for a process to die before doing something, no
	// need to wait any more.
	x.stop_waiting = true;
}

function decrement_proc_max(x: Xargs): void {
	if (x.proc_max > 1) x.proc_max--;
}

// strtol (str, &eptr, 10) for a 64-bit long.
function strtol(str: Bytes): { val: bigint; end: number } {
	let i = 0;
	while (i < str.length && ' \t\n\v\f\r'.includes(str[i])) i++;
	let neg = false;
	if (str[i] === '+' || str[i] === '-') neg = str[i++] === '-';
	const start = i;
	while (i < str.length && str[i] >= '0' && str[i] <= '9') i++;
	if (i === start) return { val: 0n, end: 0 };
	let val = BigInt(str.slice(start, i));
	if (neg) val = -val;
	const LONG_MAX = (1n << 63n) - 1n, LONG_MIN = -(1n << 63n);
	if (val > LONG_MAX) val = LONG_MAX;
	if (val < LONG_MIN) val = LONG_MIN;
	return { val, end: i };
}

// Return the value of the number represented in STR. OPTION is the command
// line option to which STR is the argument. If the value does not fall
// within the boundaries MIN and MAX, print an error message mentioning
// OPTION, and exit too if FATAL is true.
async function parse_num(x: Xargs, str: Bytes, option: string, min: number, max: number, fatal: boolean): Promise<number> {
	const { val, end } = strtol(str);
	let result = Number(val);
	if (end === 0 || end < str.length) {
		await x.proc.stderr.put(`${x.proc.programName}: invalid number "${str}" for -${option} option\n`);
		await usage(x, EXIT_FAILURE);
	} else if (val < BigInt(min)) {
		await x.proc.stderr.put(`${x.proc.programName}: value ${str} for -${option} option should be >= ${min}\n`);
		if (fatal) await usage(x, EXIT_FAILURE);
		result = min;
	} else if (max >= 0 && val > BigInt(max)) {
		await x.proc.stderr.put(`${x.proc.programName}: value ${str} for -${option} option should be <= ${max}\n`);
		if (fatal) await usage(x, EXIT_FAILURE);
		result = max;
	}
	return result;
}

async function display_findutils_version(x: Xargs, official_name: string): Promise<void> {
	await x.proc.stderr.flush();
	await x.proc.stdout.put(`${official_name} (GNU findutils) 4.10.0
Copyright (C) 2024 Free Software Foundation, Inc.
License GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.
This is free software: you are free to change and redistribute it.
There is NO WARRANTY, to the extent permitted by law.

Written by Eric B. Decker, James Youngman, and Kevin Dalley.
`);
}

async function usage(x: Xargs, status: number): Promise<never> {
	const program_name = x.proc.programName;
	if (status !== EXIT_SUCCESS) {
		await x.proc.stderr.put(`Try '${program_name} --help' for more information.\n`);
		throw new Exit(status);
	}

	await x.proc.stdout.put(`Usage: ${program_name} [OPTION]... COMMAND [INITIAL-ARGS]...
Run COMMAND with arguments INITIAL-ARGS and more arguments read from input.

Mandatory and optional arguments to long options are also
mandatory or optional for the corresponding short option.
  -0, --null                   items are separated by a null, not whitespace;
                                 disables quote and backslash processing and
                                 logical EOF processing
  -a, --arg-file=FILE          read arguments from FILE, not standard input
  -d, --delimiter=CHARACTER    items in input stream are separated by CHARACTER,
                                 not by whitespace; disables quote and backslash
                                 processing and logical EOF processing
  -E END                       set logical EOF string; if END occurs as a line
                                 of input, the rest of the input is ignored
                                 (ignored if -0 or -d was specified)
  -e, --eof[=END]              equivalent to -E END if END is specified;
                                 otherwise, there is no end-of-file string
  -I R                         same as --replace=R
  -i, --replace[=R]            replace R in INITIAL-ARGS with names read
                                 from standard input, split at newlines;
                                 if R is unspecified, assume {}
  -L, --max-lines=MAX-LINES    use at most MAX-LINES non-blank input lines per
                                 command line
  -l[MAX-LINES]                similar to -L but defaults to at most one non-
                                 blank input line if MAX-LINES is not specified
  -n, --max-args=MAX-ARGS      use at most MAX-ARGS arguments per command line
  -o, --open-tty               Reopen stdin as /dev/tty in the child process
                                 before executing the command; useful to run an
                                 interactive application.
  -P, --max-procs=MAX-PROCS    run at most MAX-PROCS processes at a time
  -p, --interactive            prompt before running commands
      --process-slot-var=VAR   set environment variable VAR in child processes
  -r, --no-run-if-empty        if there are no arguments, then do not run COMMAND;
                                 if this option is not given, COMMAND will be
                                 run at least once
  -s, --max-chars=MAX-CHARS    limit length of command line to MAX-CHARS
      --show-limits            show limits on command-line length
  -t, --verbose                print commands before executing them
  -x, --exit                   exit if the size (see -s) is exceeded
      --help                   display this help and exit
      --version                output version information and exit

Please see also the documentation at https://www.gnu.org/software/findutils/.
You can report (and track progress on fixing) bugs in the "${program_name}"
program via the GNU findutils bug-reporting page at
https://savannah.gnu.org/bugs/?group=findutils or, if
you have no web access, by sending email to <bug-findutils@gnu.org>.
`);
	throw new Exit(status);
}
