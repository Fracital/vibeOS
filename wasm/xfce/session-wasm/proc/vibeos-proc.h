/* vibeOS process runtime for wasm32 modules that run as processes in Web
 * Workers (see docs/VIBEOS_SESSION.md, docs/XFCE_SESSION_WASM.md and
 * docs/XFCE_TERMINAL_WASM.md).
 *
 * The one process runtime of vibeOS: the session port's runtime (spawn,
 * wait, signals, the ICE and D-Bus transports) merged with the terminal
 * port's kernel file descriptors (pseudo-terminals, pipes between
 * processes, process groups, sessions and controlling terminals, vfork ()
 * and execve ()) and the shared file system of the home directory and /tmp
 * (vibeos-kfd.js, www/kernel-fs.mjs).
 *
 * One Emscripten module instance is one process: its own linear memory,
 * file descriptors, environment and pid. The page (www/proc-kernel.mjs)
 * starts processes, owns the kernel objects (pty pairs with their line
 * discipline, pipes) and reports exits. This library is the process side:
 *
 *  - an inbox: a ring in this module's shared memory that only the page
 *    writes, drained by one pump thread. It carries bytes for local file
 *    descriptors (D-Bus and ICE connections), end of stream, signals, child
 *    exit statuses, replies (with payload bytes) and readiness changes of
 *    kernel file descriptors.
 *  - spawn (used by the patched GLib gspawn-posix.c), and the libc entry
 *    points wait4/waitpid, kill, getpid, getppid, setsid, setpgid, getpgid
 *    and getsid.
 *  - kernel file descriptors (vibeos-kfd.c, vibeos-kfd.js): an fd whose open
 *    file lives in the page kernel. read, write, poll and ioctl go to the
 *    kernel; the fd survives vfork ()/execve () into a child process.
 */
#ifndef VIBEOS_PROC_H
#define VIBEOS_PROC_H

#include <setjmp.h>
#include <stddef.h>
#include <sys/types.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Starts PATH (a program name or path; resolved by the page against the
 * programs it can run) with ARGV and ENVP (NULL: this process's
 * environment) in CWD (NULL: this process's working directory).
 * STDOUT_FD/STDERR_FD: -1 inherit (the page log), -2 discard, or a pipe
 * write end in this process that receives the output and reaches end of
 * stream when the child exits. A DETACHED child is reaped by the page and
 * never reported to waitpid (). Kernel file descriptors of this process
 * without FD_CLOEXEC are inherited at the same numbers. Returns the pid,
 * or -errno. */
pid_t vibeos_proc_spawn (const char *path, char *const argv[], char *const envp[],
                         const char *cwd, int detached, int stdout_fd, int stderr_fd);

/* Blocks the calling thread for up to MS milliseconds or until another
 * thread hands this one work (Emscripten proxying) or inbox activity. */
void vibeos_proc_idle_wait (double ms);

/* ---- kernel requests (vibeos-proc.c) ------------------------------- */

/* request codes, shared with www/proc-kernel.mjs */
enum {
	VIBEOS_K_READ = 1,	/* a = endpoint, b = max, c = nonblock */
	VIBEOS_K_WRITE = 2,	/* a = endpoint, c = nonblock, payload = bytes */
	VIBEOS_K_IOCTL = 3,	/* a = endpoint, b = request, payload = argument */
	VIBEOS_K_OPENPT = 4,	/* c = open flags; reply payload: master id, index */
	VIBEOS_K_OPENPTS = 5,	/* a = pty index or master endpoint, b = by master, c = open flags */
	VIBEOS_K_PIPE = 6,	/* reply payload: read id, write id */
	VIBEOS_K_SETSID = 7,
	VIBEOS_K_SETPGID = 8,	/* a = pid, b = pgid */
	VIBEOS_K_GETPGID = 9,	/* a = pid */
	VIBEOS_K_GETSID = 10,	/* a = pid */
	VIBEOS_K_VFORK = 11,	/* reply: reserved child pid */
	VIBEOS_K_EXEC = 12,	/* a = pid (vfork child or self), payload = JSON image */
	VIBEOS_K_CLOSE = 13,	/* a = endpoint: this process holds it no more */
	VIBEOS_K_VEXIT = 14,	/* a = vfork child pid, b = exit status */
	VIBEOS_K_KILL = 15,	/* a = pid (< 0: process group), b = signal */
	VIBEOS_K_SIGDISP = 16,	/* a = signal, b = 0 default, 1 ignore, 2 catch */
	VIBEOS_K_OPENTTY = 17,	/* c = open flags: this process's controlling terminal */
	VIBEOS_K_FS = 18,	/* a = file system operation, payload = its arguments (vibeos-kfd.js) */
	VIBEOS_K_SETPRIORITY = 22, /* a=which,b=who,c=nice */
	VIBEOS_K_GETPRIORITY = 23, /* reply nice+20 */
	VIBEOS_K_WAITED = 24, /* a=child PID consumed by wait4 */
	VIBEOS_K_PROC_AVAILABLE = 21, /* path NUL field NUL, reply 0 or 1 */
	VIBEOS_K_PICK_WINDOW = 20, /* positive PID, zero cancel, negative WASI errno */
	VIBEOS_K_UNAME = 19,	/* reply payload: the fields of struct utsname, each ending in NUL */
};

/* Sends request OP to the kernel as process AS (0: this process) and waits
 * for the reply. IN/IN_LEN is the payload, the reply payload goes to OUT
 * (at most OUT_CAP bytes, *OUT_LEN gets its length). INTERRUPTIBLE: a
 * caught signal cancels the request; the kernel then answers -EINTR unless
 * the request completed first. Returns the reply value (>= 0) or -errno. */
int vibeos_k_call (int op, pid_t as, int a, int b, int c, const void *in, int in_len,
                   void *out, int out_cap, int *out_len, int interruptible);

/* The desktop consumes the next picking click; this worker may block. */
static inline int vibeos_pick_window (void)
{
	return vibeos_k_call (VIBEOS_K_PICK_WINDOW, 0, 0, 0, 0, NULL, 0, NULL, 0, NULL, 1);
}

/* Returns 1 if measured, 0 if unavailable, or a negative WASI errno. */
int vibeos_proc_available(const char *path, const char *field);

/* Sends a request that has no reply (ordered with every other request). */
void vibeos_k_post (int op, pid_t as, int a, int b, int c);

/* Number of caught signals so far; with RESTARTABLE, those whose handler
 * has no SA_RESTART. */
unsigned vibeos_proc_signal_count (int restartable);

/* ---- vfork () ------------------------------------------------------ */

/* vfork () for wasm (vibeos-kfd.c). The child runs in the parent's memory
 * on the calling thread, as with vfork (), until execve () or _exit (); the
 * parent is suspended meanwhile. File descriptors, signal dispositions and
 * the signal mask are the child's own (a copy of the parent's), as with a
 * real vfork child; other threads of the parent see nothing of it. The
 * kernel reserves the child's pid at vfork () time, so getpid (), setsid ()
 * and setpgid () in the child act on the child. execve () then starts the
 * program at that pid with the child's descriptors; _exit () ends the
 * child with a status the parent reaps through waitpid ().
 *
 * vfork returns twice, so it is a macro around setjmp () in the caller's
 * frame (see vibeos-vfork.h). */
jmp_buf *vibeos_vfork_enter (void);
pid_t vibeos_vfork_child (void);
pid_t vibeos_vfork_parent (void);

#ifdef __cplusplus
}
#endif

#endif
