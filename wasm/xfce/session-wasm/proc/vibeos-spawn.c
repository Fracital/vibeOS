/* vibeOS process runtime: posix_spawn () and posix_spawnp () on the
 * runtime's vfork () and execve () (vibeos-vfork.h, vibeos-kfd.c).
 *
 * Emscripten's libc leaves out musl's posix_spawn.c (it clones) and has a
 * weak posix_spawn () that fails with ENOSYS. Programs that start helpers
 * with posix_spawnp () (fastfetch runs "xfce4-session --version" and
 * "dsh --version" this way) need the real thing: a child that applies the
 * file actions and the attributes, then runs the program at its own pid.
 *
 * This is the vfork ()/execve () implementation FreeBSD and illumos use.
 * The child runs in the caller's memory until execve () succeeds or fails,
 * so an exec failure reaches the parent through a variable instead of the
 * pipe musl's clone-based version needs. musl's posix_spawnp () (kept in
 * Emscripten's libc) calls this posix_spawn () with attr->__fn set to
 * __execvpe, so both entry points are covered.
 *
 * Link with the runtime and with -Wl,--wrap for close, dup2, open and
 * chdir (the runtime's lists), so the child's descriptor changes are the
 * child's own (vibeos-kfd.c keeps the vfork child's table). */
#define _GNU_SOURCE
#include "vibeos-vfork.h"

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

/* musl src/process/fdop.h (Emscripten 7.0.1): the list
 * posix_spawn_file_actions_add* () builds in fa->__actions */
#define FDOP_CLOSE 1
#define FDOP_DUP2 2
#define FDOP_OPEN 3
#define FDOP_CHDIR 4
#define FDOP_FCHDIR 5

struct fdop {
	struct fdop *next, *prev;
	int cmd, fd, srcfd, oflag;
	mode_t mode;
	char path[];
};

typedef int (*exec_fn) (const char *, char *const *, char *const *);

extern char **__environ;

/* the child's side, between vfork () and execve (); returns an errno */
static int
child_setup (const posix_spawn_file_actions_t *fa, const posix_spawnattr_t *attr)
{
	int flags = attr ? attr->__flags : 0;

	if (flags & POSIX_SPAWN_SETSIGDEF) {
		struct sigaction sa = { 0 };
		int sig;

		sa.sa_handler = SIG_DFL;
		for (sig = 1; sig < _NSIG; sig++)
			if (sigismember (&attr->__def, sig) == 1)
				sigaction (sig, &sa, NULL);
	}
	if ((flags & POSIX_SPAWN_SETSID) && setsid () < 0)
		return errno;
	if ((flags & POSIX_SPAWN_SETPGROUP) && setpgid (0, attr->__pgrp) < 0)
		return errno;
	if (fa != NULL && fa->__actions != NULL) {
		struct fdop *op;
		int fd;

		/* the list is newest first; actions apply in the order they
		 * were added */
		for (op = fa->__actions; op->next != NULL; op = op->next)
			;
		for (; op != NULL; op = op->prev) {
			switch (op->cmd) {
			case FDOP_CLOSE:
				close (op->fd);
				break;
			case FDOP_DUP2:
				if (op->srcfd != op->fd) {
					if (dup2 (op->srcfd, op->fd) < 0)
						return errno;
				} else if (fcntl (op->fd, F_SETFD, 0) < 0) {
					return errno;
				}
				break;
			case FDOP_OPEN:
				fd = open (op->path, op->oflag, op->mode);
				if (fd < 0)
					return errno;
				if (fd != op->fd) {
					if (dup2 (fd, op->fd) < 0)
						return errno;
					close (fd);
				}
				break;
			case FDOP_CHDIR:
				if (chdir (op->path) < 0)
					return errno;
				break;
			case FDOP_FCHDIR:
				return ENOSYS;
			}
		}
	}
	if (flags & POSIX_SPAWN_SETSIGMASK)
		pthread_sigmask (SIG_SETMASK, &attr->__mask, NULL);
	return 0;
}

int
posix_spawn (pid_t *restrict res, const char *restrict path, const posix_spawn_file_actions_t *fa,
             const posix_spawnattr_t *restrict attr, char *const argv[restrict], char *const envp[restrict])
{
	/* written by the child, read by the parent after vfork () returns
	 * there: both run in this memory */
	static volatile int child_error;
	exec_fn fn = attr != NULL && attr->__fn != NULL ? (exec_fn) attr->__fn : execve;
	pid_t pid;

	child_error = 0;
	pid = vfork ();
	if (pid < 0)
		return errno;
	if (pid == 0) {
		int err = child_setup (fa, attr);

		if (err == 0) {
			fn (path, argv, envp != NULL ? envp : __environ);
			err = errno;
		}
		child_error = err;
		_exit (127);
	}
	if (child_error != 0) {
		int err = child_error;

		waitpid (pid, NULL, 0);
		return err;
	}
	if (res != NULL)
		*res = pid;
	return 0;
}
