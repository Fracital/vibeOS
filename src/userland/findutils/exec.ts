// GNU findutils 4.10.0, find/exec.c: -exec, -execdir, -ok and -okdir.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import { type Bytes, type Stat, errnoOf } from './system';
import { error, quotearg } from './lib';
import { bc_push_arg, bc_do_insert, bc_do_exec, bc_args_exceed_testing_limit, type BuildcmdControl } from './buildcmd';
import { type Find, type Predicate, type ExecVal, DebugExec } from './defs';
import { is_exec_in_local_dir, safely_quote_err_filename } from './util';
import { base_name, mdir_name } from './pred';

// The directory for an -execdir or -okdir command: the one holding the
// current file.
function record_exec_dir(f: Find, execp: ExecVal): void {
	if (!execp.state.todo) {
		const sys = f.state.rel_sys;
		execp.wd_for_exec = sys.includes('/') ? mdir_name(sys) : '.';
	}
}

export async function impl_pred_exec(f: Find, pathname: Bytes, stat_buf: Stat, pred_ptr: Predicate): Promise<boolean> {
	const execp = pred_ptr.args.exec_vec!;
	let target: Bytes;
	let prefix: Bytes | null;
	let result: boolean;
	const local = is_exec_in_local_dir(pred_ptr.pred_func);
	if (local) {
		// The parser left wd_for_exec unset for the *dir variants.
		record_exec_dir(f, execp);
		target = base_name(f.state.rel_pathname);
		// find / -execdir ls -d {} \;
		prefix = target[0] === '/' ? null : './';
	} else {
		// -exec and -ok run in find's initial working directory.
		target = pathname;
		prefix = null;
	}
	const pfxlen = prefix === null ? 0 : prefix.length;
	if (execp.multiple) {
		// Push the argument; the command may or may not run now.
		await bc_push_arg(f.proc, execp.ctl, execp.state, target, target.length + 1, prefix, pfxlen, false);
		// remember that there are pending execdirs.
		if (execp.state.todo) f.state.execdirs_outstanding = true;
		// POSIX: a {} + primary always evaluates as true.
		result = true;
	} else {
		for (let i = 0; i < execp.num_args; ++i) {
			await bc_do_insert(f.proc, execp.ctl, execp.state, execp.replace_vec[i], execp.replace_vec[i].length,
				prefix, pfxlen, target, target.length, false);
		}
		// Actually invoke the command.
		await bc_do_exec(f.proc, execp.ctl, execp.state);
		const s = execp.last_child_status;
		result = s.status === 0;
		if (local) execp.wd_for_exec = null;
	}
	return result;
}

// fork, exec the command in the right directory, wait for it. Returns
// nonzero (the command ran, or failed in a way not worth retrying), or 0
// when the argument list was too long.
export async function launch(f: Find, ctl: BuildcmdControl, usercontext: unknown, argc: number, argv: Bytes[]): Promise<number> {
	const execp = usercontext as ExecVal;
	const { proc, sys } = f;
	if (f.options.debug_options & DebugExec) {
		let s = 'DebugExec: launching process (argc=' + (execp.state.cmd_argc - 1) + '):';
		for (let i = 0; i < execp.state.cmd_argc - 1; ++i) s += ' ' + safely_quote_err_filename(f, String(execp.state.cmd_argv[i]));
		await proc.stderr.put(s + '\n');
	}
	// Make sure output of command doesn't get mixed with find output.
	await proc.stdout.flush();
	await proc.stderr.flush();
	for (const file of f.shared_files) await file.stream.flush();
	const wd = execp.wd_for_exec ?? f.initial_wd;
	const cwd = wd.startsWith('/') ? wd : (f.initial_wd === '/' ? '' : f.initial_wd) + '/' + wd;
	// What the C child does between fork and exec: the testing limit
	// variable, then execvp; a failure prints the error and exits 1.
	let errno: string | null = null;
	if (await bc_args_exceed_testing_limit(proc, sys, argv)) errno = 'E2BIG';
	else if (argv[0] === '') errno = 'ENOENT';
	let r: { status?: number; signal?: number; errno?: string } = {};
	let pid = 0;
	if (errno === null) {
		try {
			const child = await sys.spawn(argv, { cwd, env: sys.env, stdin: execp.close_stdin ? 'closed' : 'inherit' });
			pid = child.pid;
			r = await child.wait;
		} catch (e) {
			r = { errno: errnoOf(e) };
		}
		if (r.errno !== undefined) errno = r.errno;
	}
	if (errno !== null) {
		await error(proc, 0, errno, safely_quote_err_filename(f, argv[0]));
		r = { status: 1 };
	}
	execp.last_child_status = { status: r.status, signal: r.signal };
	if (r.signal !== undefined) {
		await error(proc, 0, 0, quotearg(argv[0], f.options.err_quoting_style) + ' terminated by signal ' + r.signal);
		// -exec \; just returns false; -exec {} + sets the exit status.
		if (execp.multiple) f.state.exit_status = 1;
		return 1;
	}
	const ex = r.status ?? 1;
	if (f.options.debug_options & DebugExec)
		await proc.stderr.put('DebugExec: process (PID=' + pid + ') terminated with exit status: ' + ex + '\n');
	if (ex !== 0 && execp.multiple) f.state.exit_status = 1;
	return 1;
}
