// GNU findutils 4.10.0, lib/buildcmd.c and lib/buildcmd.h (GPL-3.0-or-later).
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// Written by James Youngman. Shared by xargs and find -exec ... {} +.
//
// Differences forced by JavaScript, everything else follows the C:
// - exec_callback is async, so bc_push_arg, bc_do_insert and bc_do_exec are
//   async too.
// - Functions that read C globals take a leading parameter: proc (the
//   program name and streams error() uses) and sys (environ and
//   sysconf (_SC_ARG_MAX)).
// - Strings are byte strings and every length is a byte length. Lengths
//   passed to bc_push_arg count the terminating NUL, as in C. An argument
//   holding a NUL byte is cut there when stored, the way strcpy cuts it,
//   while its full LEN still counts against arg_max.
// - cmd_argv holds null where C holds the NULL terminator. argbuf is gone:
//   cmd_argv_chars still counts the bytes it would hold.
import { type Bytes } from './system';
import { error, type Proc } from './lib';

export interface BuildcmdState {
	// Number of valid elements in cmd_argv, including the terminating null.
	cmd_argc: number;
	// The list of args being built.
	cmd_argv: (Bytes | null)[];
	// Number of elements allocated for cmd_argv.
	cmd_argv_alloc: number;
	// Number of chars being used in cmd_argv.
	cmd_argv_chars: number;
	// Number of chars being used in cmd_argv for the initial args.
	cmd_initial_argv_chars: number;
	// User context information.
	usercontext: unknown;
	// to-do flag.
	todo: number;
	// Directory in which to perform the exec.
	dir_fd: number;
	// Summary of what we think the argv limits are.
	largest_successful_arg_count: number;
	smallest_failed_arg_count: number;
}

// argc is the C value: it counts a null that copy_args copied when the
// limit allowed it. argv stops before that null, as execvp sees it.
// Return nonzero on success, 0 for E2BIG (bc_do_exec then retries with
// fewer arguments).
export type ExecCallback = (ctl: BuildcmdControl, usercontext: unknown, argc: number, argv: Bytes[]) => Promise<number>;

export interface BuildcmdControl {
	// If true, exit if lines_per_exec or args_per_exec is exceeded.
	exit_if_size_exceeded: boolean;
	// POSIX limits on the argument length.
	posix_arg_size_max: number;
	posix_arg_size_min: number;
	// The maximum number of characters that can be used per command line.
	arg_max: number;
	// The maximum number of arguments that can be used.
	max_arg_count: number;
	// The length of replace_pat.
	rplen: number;
	// If not null, each initial arg has every occurrence of replace_pat
	// replaced by the arg read from input, instead of appending it.
	replace_pat: Bytes | null;
	// Number of initial arguments given on the command line.
	initial_argc: number;
	exec_callback: ExecCallback;
	// If nonzero, the maximum number of nonblank lines from stdin to use
	// per command line.
	lines_per_exec: number;
	// The maximum number of arguments to use per command line.
	args_per_exec: number;
}

// A plain object rather than an enum: Node's strip-only TypeScript mode,
// which the tests run in, rejects enums.
export const BC_INIT_STATUS = {
	BC_INIT_OK: 0,
	BC_INIT_ENV_TOO_BIG: 1,
	BC_INIT_CANNOT_ACCOMODATE_HEADROOM: 2,
} as const;
export type BC_INIT_STATUS = typeof BC_INIT_STATUS[keyof typeof BC_INIT_STATUS];

// What buildcmd reads from the process: environ and sysconf (_SC_ARG_MAX).
// A System satisfies it; xargs passes its own environment copy because
// --process-slot-var unsets a variable.
export interface BcSys {
	env: Record<Bytes, Bytes>;
	argMax: number;
}

// <limits.h> on LP64 Linux.
export const LONG_MAX = 9223372036854775807;
const _POSIX_ARG_MAX = 4096;
const SIZEOF_CHAR_P = 8;

// The C argument list ends at the first NUL; strcpy and strlen stop there.
export const cstr = (s: Bytes): Bytes => {
	const nul = s.indexOf('\0');
	return nul < 0 ? s : s.slice(0, nul);
};

// A unique marker: C compares the pointer special_terminating_arg, and any
// string value could be a real argument.
const special_terminating_arg: unique symbol = Symbol('do_not_care');

// Add a terminator to the argument list.
async function bc_args_complete(proc: Proc, ctl: BuildcmdControl, state: BuildcmdState): Promise<void> {
	await push_arg(proc, ctl, state, special_terminating_arg, 0, null, 0, false);
}

// Replace all instances of replace_pat in ARG with LINEBUF, and add the
// resulting string to the list of arguments for the command to execute.
// ARGLEN is the length of ARG, not including the null. LBLEN is the length
// of LINEBUF, not including the null. PFXLEN is the length of PREFIX.
// Substitution is not performed on the prefix. The prefix is used if the
// argument contains replace_pat.
export async function bc_do_insert(proc: Proc, ctl: BuildcmdControl, state: BuildcmdState,
	arg: Bytes, arglen: number, prefix: Bytes | null, pfxlen: number,
	linebuf: Bytes, lblen: number, initial_args: boolean): Promise<void> {
	// Temporary copy of each arg with the replace pattern replaced by the
	// real arg.
	let insertbuf = '';
	let bytes_left = ctl.arg_max - 1; // Bytes left on the command line.
	const pat = ctl.replace_pat ?? '';
	arg = cstr(arg);
	let a = 0; // arg as an offset into the C string.

	do {
		let len: number; // Length in ARG before replace_pat.
		const s = arg.indexOf(pat, a);
		if (s >= 0) len = s - a;
		else len = arglen;

		if (bytes_left <= len) break;
		else bytes_left -= len;

		insertbuf += arg.substr(a, len);
		a += len;
		arglen -= len;

		if (s >= 0) {
			if (bytes_left <= lblen + pfxlen) break;
			else bytes_left -= lblen + pfxlen;

			// strcpy stops at a NUL in PREFIX or LINEBUF but the pointer
			// still advances by the full length; the bytes after the NUL
			// are never seen, because the stored argument ends at the
			// first NUL.
			if (prefix !== null) insertbuf += prefix.slice(0, pfxlen).padEnd(pfxlen, '\0');
			insertbuf += linebuf.slice(0, lblen).padEnd(lblen, '\0');

			a += ctl.rplen;
			arglen -= ctl.rplen;
		}
	} while (a < arg.length);
	if (a < arg.length) await error(proc, 1, 0, 'command too long');
	await bc_push_arg(proc, ctl, state, insertbuf, insertbuf.length + 1, null, 0, initial_args);
}

// Update our best guess as to how many arguments we should pass to the
// next invocation of the command.
function update_limit(ctl: BuildcmdControl, state: BuildcmdState, success: boolean, limit: number): number {
	if (success) {
		if (limit > state.largest_successful_arg_count) state.largest_successful_arg_count = limit;
	} else {
		if (limit < state.smallest_failed_arg_count || state.smallest_failed_arg_count === 0)
			state.smallest_failed_arg_count = limit;
	}

	if (state.largest_successful_arg_count === 0
		|| state.smallest_failed_arg_count <= state.largest_successful_arg_count) {
		// No success yet, or running on a system which has limits on total
		// argv length, but not arg count.
		if (success) ++limit;
		else limit = Math.floor(limit / 2);
	} else { // We can use bisection.
		const shift = Math.floor((state.smallest_failed_arg_count - state.largest_successful_arg_count) / 2);
		if (success) {
			if (shift) limit += shift;
			else ++limit;
		} else {
			if (shift) limit -= shift;
			else --limit;
		}
	}

	// Make sure the returned value is such that progress is actually
	// possible.
	if (ctl.initial_argc && limit <= ctl.initial_argc + 1) limit = ctl.initial_argc + 1;
	if (limit === 0) limit = 1;
	return limit;
}

// Copy all the initial arguments, plus up to LIMIT additional arguments.
function copy_args(ctl: BuildcmdControl, state: BuildcmdState, working_args: (Bytes | null)[], limit: number, done: number): number {
	let dst_pos = 0;
	let src_pos = 0;

	while (src_pos < ctl.initial_argc) working_args[dst_pos++] = state.cmd_argv[src_pos++];
	src_pos += done;
	while (src_pos < state.cmd_argc && dst_pos < limit) working_args[dst_pos++] = state.cmd_argv[src_pos++];
	working_args[dst_pos] = null;
	working_args.length = dst_pos + 1;
	return dst_pos;
}

// Execute the program with the currently-built list of arguments.
export async function bc_do_exec(proc: Proc, ctl: BuildcmdControl, state: BuildcmdState): Promise<void> {
	// Terminate the args.
	await bc_args_complete(proc, ctl, state);

	const working_args: (Bytes | null)[] = [];
	let done = 0;
	let limit = state.cmd_argc;

	do {
		const dst_pos = copy_args(ctl, state, working_args, limit, done);
		const end = working_args.indexOf(null);
		const argv = working_args.slice(0, end) as Bytes[];
		if (await ctl.exec_callback(ctl, state.usercontext, dst_pos, argv)) {
			limit = update_limit(ctl, state, true, limit);
			done += dst_pos - ctl.initial_argc;
		} else { // got E2BIG, adjust arguments
			if (limit <= ctl.initial_argc + 1) {
				// No room to reduce the length of the argument list.
				await error(proc, 1, 0, "can't call exec() due to argument size restrictions");
			} else {
				// Try fewer arguments.
				limit = update_limit(ctl, state, false, limit);
			}
		}
	} while (done + 1 < state.cmd_argc - ctl.initial_argc);
	// (cmd_argc - initial_argc) includes the terminating null, which is why
	// 1 is added to done in the test above.

	bc_clear_args(ctl, state);
}

// Return nonzero if there would not be enough room for an additional
// argument. Only the number of arguments is checked, not their size.
function bc_argc_limit_reached(initial_args: boolean, ctl: BuildcmdControl, state: BuildcmdState): boolean {
	// About to exceed a limit set by xargs' -n option?
	if (!initial_args && ctl.args_per_exec && state.cmd_argc - ctl.initial_argc === ctl.args_per_exec) return true;

	// Equality rather than >= so that a caller which skips this check for
	// some argument fails visibly.
	return state.cmd_argc === ctl.max_arg_count;
}

// Add ARG to the end of the list of arguments cmd_argv to pass to the
// command. LEN is the length of ARG, including the terminating null. If
// this brings the list up to its maximum size, execute the command.
export async function bc_push_arg(proc: Proc, ctl: BuildcmdControl, state: BuildcmdState,
	arg: Bytes, len: number, prefix: Bytes | null, pfxlen: number, initial_args: boolean): Promise<void> {
	await push_arg(proc, ctl, state, arg, len, prefix, pfxlen, initial_args);
}

async function push_arg(proc: Proc, ctl: BuildcmdControl, state: BuildcmdState,
	arg: Bytes | typeof special_terminating_arg, len: number, prefix: Bytes | null, pfxlen: number,
	initial_args: boolean): Promise<void> {
	const terminate = arg === special_terminating_arg;

	if (!terminate) {
		if (state.cmd_argv_chars + len + pfxlen > ctl.arg_max) {
			if (initial_args || state.cmd_argc === ctl.initial_argc)
				await error(proc, 1, 0, 'cannot fit single argument within argument list size limit');

			// xargs option -i (replace_pat) implies -x (exit_if_size_exceeded)
			if (ctl.replace_pat !== null || (ctl.exit_if_size_exceeded && (ctl.lines_per_exec || ctl.args_per_exec)))
				await error(proc, 1, 0, 'argument list too long');
			await bc_do_exec(proc, ctl, state);
		}
		if (bc_argc_limit_reached(initial_args, ctl, state)) await bc_do_exec(proc, ctl, state);
	}

	if (!initial_args) state.todo = 1;

	if (state.cmd_argc >= state.cmd_argv_alloc) {
		if (!state.cmd_argv_alloc) state.cmd_argv_alloc = 64;
		else state.cmd_argv_alloc *= 2;
	}

	if (terminate) {
		state.cmd_argv[state.cmd_argc++] = null;
	} else {
		state.cmd_argv[state.cmd_argc++] = cstr((prefix !== null ? prefix : '') + arg);
		if (prefix !== null) state.cmd_argv_chars += pfxlen;
		state.cmd_argv_chars += len;

		// If we have now collected enough arguments, do the exec
		// immediately.
		if (bc_argc_limit_reached(initial_args, ctl, state)) await bc_do_exec(proc, ctl, state);
	}

	// If this is an initial argument, set the high-water mark.
	if (initial_args) state.cmd_initial_argv_chars = state.cmd_argv_chars;
}

export function bc_get_arg_max(sys: BcSys): number {
	const val = sys.argMax;
	if (val > 0) return val;
	// The system will not say what its limit is: allow the user to specify
	// more or less whatever value they like with -s.
	return LONG_MAX;
}

async function cb_exec_noop(): Promise<number> {
	return 0;
}

// Return how much of ARG_MAX is used by the environment.
export function bc_size_of_environment(sys: Pick<BcSys, 'env'>): number {
	let len = 0;
	for (const [name, value] of Object.entries(sys.env)) len += name.length + 1 + value.length + 1;
	return len;
}

export function bc_init_controlinfo(sys: BcSys, ctl: BuildcmdControl, headroom: number): BC_INIT_STATUS {
	const size_of_environment = bc_size_of_environment(sys);

	// POSIX requires that _POSIX_ARG_MAX is 4096, the lowest possible value
	// for ARG_MAX on a POSIX compliant system.
	ctl.posix_arg_size_min = _POSIX_ARG_MAX;
	ctl.posix_arg_size_max = bc_get_arg_max(sys);

	ctl.exit_if_size_exceeded = false;

	// Take the size of the environment into account.
	if (size_of_environment > ctl.posix_arg_size_max) {
		return BC_INIT_STATUS.BC_INIT_ENV_TOO_BIG;
	} else if (headroom + size_of_environment >= ctl.posix_arg_size_max) {
		// A runtime check rather than an assertion, because the caller may
		// not be xargs and may retry with less headroom.
		return BC_INIT_STATUS.BC_INIT_CANNOT_ACCOMODATE_HEADROOM;
	} else {
		ctl.posix_arg_size_max -= size_of_environment;
		ctl.posix_arg_size_max -= headroom;
	}

	// need to subtract 2 on the following line - for Linux/PPC
	ctl.max_arg_count = Math.floor(ctl.posix_arg_size_max / SIZEOF_CHAR_P) - 2;
	ctl.rplen = 0;
	ctl.replace_pat = null;
	ctl.initial_argc = 0;
	ctl.exec_callback = cb_exec_noop;
	ctl.lines_per_exec = 0;
	ctl.args_per_exec = 0;

	// Set the initial value of arg_max to the largest value we can
	// tolerate.
	ctl.arg_max = ctl.posix_arg_size_max;

	return BC_INIT_STATUS.BC_INIT_OK;
}

export function bc_use_sensible_arg_max(ctl: BuildcmdControl): void {
	const arg_size = 128 * 1024;

	// Check against the upper and lower limits.
	if (arg_size > ctl.posix_arg_size_max) ctl.arg_max = ctl.posix_arg_size_max;
	else if (arg_size < ctl.posix_arg_size_min) ctl.arg_max = ctl.posix_arg_size_min;
	else ctl.arg_max = arg_size;
}

export function bc_init_state(ctl: BuildcmdControl, state: BuildcmdState, context: unknown): void {
	state.cmd_argc = 0;
	state.cmd_argv_chars = 0;
	state.cmd_argv = [];
	state.cmd_argv_alloc = 0;
	state.largest_successful_arg_count = 0;
	state.smallest_failed_arg_count = 0;
	state.cmd_argv_chars = state.cmd_initial_argv_chars = 0;
	state.todo = 0;
	state.dir_fd = -1;
	state.usercontext = context;
}

export function bc_clear_args(ctl: BuildcmdControl, state: BuildcmdState): void {
	state.cmd_argc = ctl.initial_argc;
	state.cmd_argv_chars = state.cmd_initial_argv_chars;
	state.todo = 0;
	state.dir_fd = -1;
}

// gnulib xstrtoul (s, &tmp, 10, &val, NULL): any suffix is allowed, a minus
// sign or no digits is invalid, overflow saturates with ERANGE.
function xstrtoul(s: Bytes): { status: 'ok' | 'invalid' | 'overflow'; value: bigint } {
	let i = 0;
	while (i < s.length && ' \t\n\v\f\r'.includes(s[i])) i++;
	if (s[i] === '-') return { status: 'invalid', value: 0n };
	if (s[i] === '+') i++;
	const start = i;
	while (i < s.length && s[i] >= '0' && s[i] <= '9') i++;
	if (i === start) return { status: 'invalid', value: 0n };
	const value = BigInt(s.slice(start, i));
	const ULONG_MAX = (1n << 64n) - 1n;
	if (value > ULONG_MAX) return { status: 'overflow', value: ULONG_MAX };
	return { status: 'ok', value };
}

// Return nonzero if the value stored in the environment variable
// ENV_VAR_NAME exceeds QUANTITY.
async function exceeds(proc: Proc, sys: Pick<BcSys, 'env'>, env_var_name: Bytes, quantity: number): Promise<boolean> {
	const val = Object.hasOwn(sys.env, env_var_name) ? sys.env[env_var_name] : undefined;
	if (val !== undefined) {
		const r = xstrtoul(cstr(val));
		if (r.status === 'ok') {
			if (BigInt(quantity) > r.value) return true;
		} else {
			await error(proc, 1, r.status === 'overflow' ? 'ERANGE' : 0,
				`Environment variable ${env_var_name} is not set to a valid decimal number`);
		}
	}
	return false;
}

// Return true if the argument list exceeds a testing limit
// (__GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT, __GNU_FINDUTILS_EXEC_ARG_LENGTH_LIMIT).
// C runs this in the forked child, where error() ends the child only.
export async function bc_args_exceed_testing_limit(proc: Proc, sys: Pick<BcSys, 'env'>, argv: Bytes[]): Promise<boolean> {
	let chars = 0, args = 0;
	for (const arg of argv) {
		++args;
		chars += arg.length;
	}
	return await exceeds(proc, sys, '__GNU_FINDUTILS_EXEC_ARG_COUNT_LIMIT', args)
		|| await exceeds(proc, sys, '__GNU_FINDUTILS_EXEC_ARG_LENGTH_LIMIT', chars);
}
