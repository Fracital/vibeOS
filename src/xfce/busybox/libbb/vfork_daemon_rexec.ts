// BusyBox 1.37.0, libbb/vfork_daemon_rexec.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>
// Ported: spawn, spawn_and_wait. FEATURE_PREFER_APPLETS is off, so
// BB_EXECVP is execvp () and spawn_and_wait () always spawns.
// The vfork () child runs as a closure on this process's state (kfd.ts),
// as the C child runs on the parent's stack, so FAILED is shared the same
// way the C volatile is.
import { vfork, _exit, errno, setErrno } from '../runtime/libc.ts';
import { execvp } from '../runtime/execvp.ts';
import { fflush_all } from './xfuncs_printf.ts';
import { safe_waitpid, wait4pid } from './xfuncs.ts';

export function spawn(argv: string[]): number {
	let failed = 0;
	fflush_all();
	const pid = vfork(() => {
		// This macro is ok - it doesn't do NOEXEC/NOFORK tricks
		execvp(argv[0], argv);
		// We are (maybe) sharing a stack with blocked parent, let parent
		// know we failed and then exit to unblock parent (but don't run
		// atexit() stuff, which would screw up parent.)
		failed = errno();
		_exit(111);
	});
	if (pid < 0) return pid; // error
	// Interested party can wait on pid and learn exit code. If 111 - then
	// it (most probably) failed to exec
	if (failed) {
		safe_waitpid(pid, null, 0); // prevent zombie
		setErrno(failed);
		return -1;
	}
	return pid;
}

export function spawn_and_wait(argv: string[]): number {
	const rc = spawn(argv);
	return wait4pid(rc);
}
