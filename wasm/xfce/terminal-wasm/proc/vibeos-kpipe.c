/* vibeOS process runtime: pipe () and pipe2 () as kernel pipes.
 *
 * Linked (with -Wl,--wrap=pipe,--wrap=pipe2) only into programs whose pipes
 * must reach other processes: the shell, whose pipelines connect the
 * programs it starts. Both ends are kernel file descriptors, so a child
 * started with vfork ()/execve () gets them at the numbers the shell put
 * them. GTK programs keep Emscripten's local pipes (GLib's wakeup pipes
 * never leave the process). */
#define _GNU_SOURCE
#include "vibeos-proc.h"
#include "vibeos-kfd-internal.h"

#include <emscripten/syscalls.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>

/* Outside a vibeOS process the pipe is Emscripten's own (PIPEFS), from
 * the syscall that libc's pipe2 () makes. Not __real_pipe2 (): wasm-ld
 * (Emscripten 7.0.1) does not extract a lazy archive member for a
 * __real_ reference and emits a call to function 0 instead, and libc's
 * pipe2 (fd, 0) calls pipe (), which is wrapped back to here. */
static int
local_pipe2 (int fd[2], int flags)
{
	int res = __syscall_pipe2 (fd, flags);

	if (res < 0) {
		errno = -res;
		return -1;
	}
	return 0;
}

int
__wrap_pipe2 (int fd[2], int flags)
{
	int ids[2] = { 0, 0 };
	int got = 0, r, w, res;

	if (!vibeos_proc_active ())
		return local_pipe2 (fd, flags);
	res = vibeos_k_call (VIBEOS_K_PIPE, vibeos_proc_as (), 0, 0, 0, NULL, 0, ids, sizeof ids, &got, 0);
	if (res < 0) {
		errno = -res;
		return -1;
	}
	r = vibeos_kfd_new_fd (ids[0], VIBEOS_KFD_PIPE_R, O_RDONLY | (flags & (O_NONBLOCK | O_CLOEXEC)));
	if (r < 0) {
		vibeos_k_post (VIBEOS_K_CLOSE, vibeos_proc_as (), ids[0], 0, 0);
		vibeos_k_post (VIBEOS_K_CLOSE, vibeos_proc_as (), ids[1], 0, 0);
		errno = -r;
		return -1;
	}
	w = vibeos_kfd_new_fd (ids[1], VIBEOS_KFD_PIPE_W, O_WRONLY | (flags & (O_NONBLOCK | O_CLOEXEC)));
	if (w < 0) {
		close (r);
		vibeos_k_post (VIBEOS_K_CLOSE, vibeos_proc_as (), ids[1], 0, 0);
		errno = -w;
		return -1;
	}
	fd[0] = r;
	fd[1] = w;
	return 0;
}

int
__wrap_pipe (int fd[2])
{
	return __wrap_pipe2 (fd, 0);
}
