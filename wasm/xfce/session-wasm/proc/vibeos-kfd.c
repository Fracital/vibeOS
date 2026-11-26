/* vibeOS process runtime: kernel file descriptors, vfork () and execve ().
 *
 * A kernel file descriptor (kfd) is an fd of this process whose open file
 * lives in the page kernel (www/proc-kernel.mjs): a pty master or slave, or
 * an end of a pipe between processes. vibeos-kfd.js gives it an Emscripten
 * FS stream whose read, write and poll land here; the requests go to the
 * kernel through vibeos_k_call (). The kernel reports readiness changes
 * (FRAME_KSTATE), which poll () reads from the table below.
 *
 * The libc entry points that must know about kfds are wrapped at link time
 * (-Wl,--wrap=...; the wraps list in vibeos-proc-link.txt):
 * ioctl (terminal requests), fcntl (FD_CLOEXEC, which Emscripten does not
 * keep), dup/dup2/dup3, close, open and chdir (for vfork () children),
 * _exit/_Exit, sigaction (the kernel applies default and ignore
 * dispositions) and ptsname_r. execve () replaces Emscripten's weak stub.
 *
 * vfork () (vibeos-vfork.h): the child runs on the parent's stack in the
 * parent's memory until execve () or _exit (), like vfork (). Its file
 * descriptor table, signal dispositions, signal mask and working directory
 * are its own: a table captured at vfork () time that the wrapped calls
 * edit while the child runs on this thread. Its pid, session and process
 * group live in the kernel from the start (the kernel reserves the pid), so
 * setsid (), setpgid (), tcsetpgrp () and TIOCSCTTY act on the child. Other
 * threads of the parent are not affected at all.
 *
 * The shared file system (the home directory and /tmp, held by the page
 * kernel in www/kernel-fs.mjs) is an Emscripten FS mount in vibeos-kfd.js;
 * its requests go through vibeos_kfs_call (). An open file of it is a
 * kernel file handle: execve () and spawn pass the handle itself, so the
 * new program shares the open file description (offset and flags), as a
 * descriptor inherited across fork () and exec () does. */
#define _GNU_SOURCE
#include "vibeos-proc.h"
#include "vibeos-kfd-internal.h"

#include <emscripten.h>
#include <emscripten/threading.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <setjmp.h>
#include <signal.h>
#include <stdarg.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <termios.h>
#include <unistd.h>

extern struct sigaction __sig_actions[_NSIG];

/* ---- readiness of kernel endpoints ---------------------------------- */

#define STATE_SLOTS 512

static struct {
	_Atomic int id;
	_Atomic int mask;
} states[STATE_SLOTS];

void
vibeos_kfd_state (int id, int mask)
{
	unsigned h = (unsigned) id * 2654435761u;
	int i;

	for (i = 0; i < STATE_SLOTS; i++) {
		int slot = (int) ((h + (unsigned) i) % STATE_SLOTS);
		int cur = atomic_load (&states[slot].id);

		if (cur == id) {
			if (mask < 0) {
				atomic_store (&states[slot].mask, 0);
				atomic_store (&states[slot].id, -1);	/* tombstone */
			} else {
				atomic_store (&states[slot].mask, mask);
			}
			break;
		}
		if (cur == 0) {
			if (mask < 0)
				break;
			atomic_store (&states[slot].mask, mask);
			atomic_store (&states[slot].id, id);
			break;
		}
	}
	/* wake an async poll () waiting on the endpoint's node */
	if (mask >= 0)
		MAIN_THREAD_ASYNC_EM_ASM ({
			if (Module.vibeosK)
				Module.vibeosK.changed ($0);
		}, id);
}

EMSCRIPTEN_KEEPALIVE int
vibeos_kfd_mask (int id)
{
	unsigned h = (unsigned) id * 2654435761u;
	int i;

	for (i = 0; i < STATE_SLOTS; i++) {
		int slot = (int) ((h + (unsigned) i) % STATE_SLOTS);
		int cur = atomic_load (&states[slot].id);

		if (cur == id)
			return atomic_load (&states[slot].mask);
		if (cur == 0)
			return 0;
	}
	return 0;
}

/* ---- the shared file system ------------------------------------------ */

/* one request of vibeos-kfd.js's file system to the kernel (VIBEOS_K_FS):
 * operation OP with A, B and the payload IN/IN_LEN; the reply payload goes
 * to OUT (at most OUT_CAP bytes, *OUT_LEN gets its length). Always as this
 * process, also in a vfork () child, which uses the parent's FS streams.
 * Not interruptible: a file operation completes. Returns the reply value
 * (>= 0) or -errno. */
EMSCRIPTEN_KEEPALIVE int
vibeos_kfs_call (int op, int a, int b, const void *in, int in_len, void *out, int out_cap, int *out_len)
{
	return vibeos_k_call (VIBEOS_K_FS, 0, op, a, b, in, in_len, out, out_cap, out_len, 0);
}

/* ---- vfork () child state --------------------------------------------- */

#define VF_MAX 1024
#define VF_OWNED 64

enum {
	VFD_CLOSED = 0,
	VFD_KFD = 1,	/* id, flags */
	VFD_FILE = 2,	/* a file of this process's FS: reopened by path in the child */
	VFD_LOCAL = 3,	/* a local pipe or socket: cannot reach another process */
};

typedef struct {
	int kind;
	int cloexec;
	int id;
	int flags;
	int real_fd;	/* VFD_FILE, VFD_LOCAL: the parent's fd it came from */
} VFd;

typedef struct {
	jmp_buf jb;
	pid_t pid;
	int active;
	VFd fds[VF_MAX];
	int owned[VF_OWNED];	/* fds the child opened in the parent's table */
	int n_owned;
	struct sigaction actions[_NSIG];
	sigset_t mask;
	char cwd[PATH_MAX];
} Vfork;

static __thread Vfork *vf;

int
vibeos_vfork_active (void)
{
	return vf != NULL && vf->active;
}

pid_t
vibeos_vfork_pid (void)
{
	return vibeos_vfork_active () ? vf->pid : 0;
}

pid_t
vibeos_proc_as (void)
{
	return vibeos_vfork_active () ? vf->pid : 0;
}

static VFd *
vfd (int fd)
{
	if (fd < 0 || fd >= VF_MAX || vf->fds[fd].kind == VFD_CLOSED)
		return NULL;
	return &vf->fds[fd];
}

static int
vfd_free (int min)
{
	int fd;

	for (fd = min < 0 ? 0 : min; fd < VF_MAX; fd++)
		if (vf->fds[fd].kind == VFD_CLOSED)
			return fd;
	return -EMFILE;
}

/* ---- kfd lookup and creation -------------------------------------- */

/* the endpoint behind FD (0: none); INFO[0] kind, [1] flags. In a vfork ()
 * child, its own table. */
static int
kfd_lookup (int fd, int info[2])
{
	if (vibeos_vfork_active ()) {
		VFd *e = vfd (fd);

		if (e == NULL || e->kind != VFD_KFD)
			return 0;
		info[0] = 0;
		info[1] = e->flags;
		return e->id;
	}
	if (!vibeos_proc_active ())
		return 0;
	return vibeos_kfd_js_id (fd, info);
}

/* a new fd for endpoint ID that the kernel gave this process (or the vfork
 * child); returns the fd or -errno */
int
vibeos_kfd_new_fd (int id, int kind, int flags)
{
	if (vibeos_vfork_active ()) {
		int fd = vfd_free (0);

		if (fd < 0)
			return fd;
		vf->fds[fd] = (VFd) { VFD_KFD, (flags & O_CLOEXEC) != 0, id, flags & ~O_CLOEXEC, -1 };
		return fd;
	}
	return vibeos_kfd_js_create (id, kind, flags, -1);
}

/* ---- read and write (called by vibeos-kfd.js) -------------------------- */

#define IO_CHUNK 32768

EMSCRIPTEN_KEEPALIVE int
vibeos_kfd_read (int id, uint8_t *buf, int len, int nonblock)
{
	if (len == 0)
		return 0;
	if (len > IO_CHUNK)
		len = IO_CHUNK;
	for (;;) {
		unsigned norestart = vibeos_proc_signal_count (1);
		int got = 0;
		int n = vibeos_k_call (VIBEOS_K_READ, vibeos_proc_as (), id, len, nonblock, NULL, 0,
		                       buf, len, &got, !nonblock);

		/* only SA_RESTART handlers ran: read again, as the kernel would */
		if (n == -EINTR && vibeos_proc_signal_count (1) == norestart)
			continue;
		return n < 0 ? n : got;
	}
}

EMSCRIPTEN_KEEPALIVE int
vibeos_kfd_write (int id, const uint8_t *buf, int len, int nonblock)
{
	int done = 0;

	while (done < len) {
		unsigned norestart = vibeos_proc_signal_count (1);
		int chunk = len - done > IO_CHUNK ? IO_CHUNK : len - done;
		int n = vibeos_k_call (VIBEOS_K_WRITE, vibeos_proc_as (), id, 0, nonblock, buf + done, chunk,
		                       NULL, 0, NULL, !nonblock);

		if (n == -EINTR && vibeos_proc_signal_count (1) == norestart)
			continue;
		if (n < 0)
			return done > 0 ? done : n;
		done += n;
		if (nonblock && n < chunk)
			break;
	}
	return done;
}

EMSCRIPTEN_KEEPALIVE void
vibeos_kfd_release (int id)
{
	vibeos_k_post (VIBEOS_K_CLOSE, 0, id, 0, 0);
}

/* rows and columns for isatty ()/TIOCGWINSZ through Emscripten's own
 * ioctl syscall, which libc calls directly */
EMSCRIPTEN_KEEPALIVE int
vibeos_kfd_winsize (int id, struct winsize *ws)
{
	return vibeos_k_call (VIBEOS_K_IOCTL, vibeos_proc_as (), id, TIOCGWINSZ, 0, NULL, 0,
	                      ws, sizeof *ws, NULL, 0);
}

/* opening /dev/ptmx, /dev/pts/N and /dev/tty (device nodes of
 * vibeos-kfd.js). Returns the endpoint id; OUT[0] its pty index. */
EMSCRIPTEN_KEEPALIVE int
vibeos_kfd_open_device (int which, int index, int flags, int *out)
{
	int reply[2] = { 0, 0 };
	int got = 0;
	int value;

	switch (which) {
	case 0:
		value = vibeos_k_call (VIBEOS_K_OPENPT, vibeos_proc_as (), 0, 0, flags, NULL, 0,
		                       reply, sizeof reply, &got, 0);
		break;
	case 1:
		value = vibeos_k_call (VIBEOS_K_OPENPTS, vibeos_proc_as (), index, 0, flags, NULL, 0,
		                       reply, sizeof reply, &got, 0);
		break;
	default:
		value = vibeos_k_call (VIBEOS_K_OPENTTY, vibeos_proc_as (), 0, 0, flags, NULL, 0,
		                       reply, sizeof reply, &got, 0);
		break;
	}
	if (value < 0)
		return value;
	out[0] = reply[1];
	return reply[0];
}

/* ---- setup at process start ---------------------------------------- */

void
vibeos_kfd_setup (void)
{
	int sig;

	/* vibeos-kfd.js: device nodes and the inherited descriptors */
	vibeos_kfd_js_setup ();
	/* signals the parent ignored stay ignored across execve () */
	for (sig = 1; sig < _NSIG; sig++) {
		int ignored = EM_ASM_INT ({
			const list = Module.vibeosProc.sigign || [];
			return list.indexOf ($0) >= 0;
		}, sig);

		if (ignored) {
			struct sigaction sa;

			memset (&sa, 0, sizeof sa);
			sa.sa_handler = SIG_IGN;
			__sig_actions[sig] = sa;
		}
	}
}

/* ---- sigaction: tell the kernel the disposition ---------------------- */

int __real___sigaction (int sig, const struct sigaction *sa, struct sigaction *old);

static int
disposition (const struct sigaction *sa)
{
	if (sa->sa_flags & SA_SIGINFO)
		return 2;
	if (sa->sa_handler == SIG_DFL)
		return 0;
	if (sa->sa_handler == SIG_IGN)
		return 1;
	return 2;
}

int
__wrap___sigaction (int sig, const struct sigaction *sa, struct sigaction *old)
{
	int before = sig > 0 && sig < _NSIG ? disposition (&__sig_actions[sig]) : -1;
	int res = __real___sigaction (sig, sa, old);

	/* a vfork () child's dispositions are its own; execve () passes the
	 * ignored ones on */
	if (res == 0 && sa != NULL && !vibeos_vfork_active () && vibeos_proc_active ()) {
		int after = disposition (&__sig_actions[sig]);

		if (after == 2)
			vibeos_proc_catching_signals ();
		if (after != before)
			vibeos_k_post (VIBEOS_K_SIGDISP, 0, sig, after, 0);
	}
	return res;
}

int
__wrap_sigaction (int sig, const struct sigaction *sa, struct sigaction *old)
{
	return __wrap___sigaction (sig, sa, old);
}

/* ---- ioctl ----------------------------------------------------------- */

int __real_ioctl (int fd, int req, ...);
extern int vibeos_kfd_js_block_ioctl(int, int, void *);

extern int vibeos_kfd_js_shared_sync(int);
extern int vibeos_kfd_js_allocate(int,int,double,double);
extern int __real_fsync(int);
extern int __real_fdatasync(int);
extern int __real_fallocate(int,int,off_t,off_t);
extern int __real_posix_fallocate(int,off_t,off_t);
int __wrap_fsync(int fd) {
	int r=vibeos_kfd_js_shared_sync(fd);
	if(r==-52)return __real_fsync(fd);
	if(r<0){errno=-r;return -1;}return r;
}
int __wrap_fdatasync(int fd) {
	int r=vibeos_kfd_js_shared_sync(fd);
	if(r==-52)return __real_fdatasync(fd);
	if(r<0){errno=-r;return -1;}return r;
}
int __wrap_fallocate(int fd,int mode,off_t off,off_t len) {
	int r=vibeos_kfd_js_allocate(fd,mode,(double)off,(double)len);
	if(r==-52)return __real_fallocate(fd,mode,off,len);
	if(r<0){errno=-r;return -1;}return r;
}
int __wrap_posix_fallocate(int fd,off_t off,off_t len) {
	int r=vibeos_kfd_js_allocate(fd,0,(double)off,(double)len);
	return r==-52?__real_posix_fallocate(fd,off,len):-r;
}

static int
ioctl_sizes (int req, int *in, int *out)
{
	*in = *out = 0;
	switch (req) {
	case TCGETS:
		*out = sizeof (struct termios);
		return 1;
	case TCSETS:
	case TCSETSW:
	case TCSETSF:
		*in = sizeof (struct termios);
		return 1;
	case TIOCGWINSZ:
		*out = sizeof (struct winsize);
		return 1;
	case TIOCSWINSZ:
		*in = sizeof (struct winsize);
		return 1;
	case TIOCGPGRP:
	case TIOCGSID:
	case TIOCGPTN:
	case FIONREAD:
	case TIOCOUTQ:
		*out = sizeof (int);
		return 1;
	case TIOCSPGRP:
	case TIOCSPTLCK:
	case TIOCPKT:
		*in = sizeof (int);
		return 1;
	case TIOCSCTTY:
	case TIOCNOTTY:
	case TCFLSH:
	case TCXONC:
	case TCSBRK:
	case TIOCEXCL:
	case TIOCNXCL:
		return 1;	/* the argument is a value, not a pointer */
	default:
		return 0;
	}
}

int
__wrap_ioctl (int fd, int req, ...)
{
	va_list ap;
	void *arg;
	int info[2] = { 0, 0 };
	int id, in, out, value;

	va_start (ap, req);
	arg = va_arg (ap, void *);
	va_end (ap);

	id = kfd_lookup (fd, info);
	if (id <= 0) {
		if (vibeos_vfork_active ()) {
			VFd *e = vfd (fd);

			if (e == NULL) {
				errno = EBADF;
				return -1;
			}
			return __real_ioctl (e->real_fd, req, arg);
		}
		value = vibeos_kfd_js_block_ioctl(fd, req, arg);
		if (value != -52) {
			if (value < 0) { errno = -value; return -1; }
			return value;
		}
		return __real_ioctl (fd, req, arg);
	}

	switch (req) {
	case FIONBIO: {
		int on = arg != NULL && *(int *) arg;

		if (vibeos_vfork_active ()) {
			VFd *e = vfd (fd);
			e->flags = on ? e->flags | O_NONBLOCK : e->flags & ~O_NONBLOCK;
			return 0;
		}
		return fcntl (fd, F_SETFL, on ? info[1] | O_NONBLOCK : info[1] & ~O_NONBLOCK);
	}
	case FIOCLEX:
	case FIONCLEX:
		return fcntl (fd, F_SETFD, req == FIOCLEX ? FD_CLOEXEC : 0);
	case TIOCGPTPEER: {
		int peer[2] = { 0, 0 };
		int got = 0, flags = (int) (intptr_t) arg;

		value = vibeos_k_call (VIBEOS_K_OPENPTS, vibeos_proc_as (), id, 1, flags, NULL, 0,
		                       peer, sizeof peer, &got, 0);
		if (value < 0) {
			errno = -value;
			return -1;
		}
		value = vibeos_kfd_new_fd (peer[0], VIBEOS_KFD_PTS, flags);
		if (value < 0) {
			vibeos_k_post (VIBEOS_K_CLOSE, vibeos_proc_as (), peer[0], 0, 0);
			errno = -value;
			return -1;
		}
		return value;
	}
	default:
		break;
	}
	if (!ioctl_sizes (req, &in, &out)) {
		errno = ENOTTY;
		return -1;
	}
	if (in == 0 && out == 0) {
		value = vibeos_k_call (VIBEOS_K_IOCTL, vibeos_proc_as (), id, req, (int) (intptr_t) arg,
		                       NULL, 0, NULL, 0, NULL, 0);
	} else {
		value = vibeos_k_call (VIBEOS_K_IOCTL, vibeos_proc_as (), id, req, 0, in ? arg : NULL, in,
		                       out ? arg : NULL, out, NULL, req == TCSETSW || req == TCSETSF);
	}
	if (value < 0) {
		errno = -value;
		return -1;
	}
	return value;
}

int __real___ptsname_r (int fd, char *buf, size_t len);

int
__wrap___ptsname_r (int fd, char *buf, size_t len)
{
	int info[2];
	int n;

	if (kfd_lookup (fd, info) <= 0)
		return __real___ptsname_r (fd, buf, len);
	if (ioctl (fd, TIOCGPTN, &n) < 0)
		return errno;
	if ((size_t) snprintf (buf, len, "/dev/pts/%d", n) >= len)
		return ERANGE;
	return 0;
}

int
__wrap_ptsname_r (int fd, char *buf, size_t len)
{
	return __wrap___ptsname_r (fd, buf, len);
}

/* ---- fcntl, dup, close, open, chdir ------------------------------------ */

int __real_fcntl (int fd, int cmd, ...);
int __real_dup (int fd);
int __real_dup2 (int fd, int to);
int __real_dup3 (int fd, int to, int flags);
int __real_close (int fd);
int __real_open (const char *path, int flags, ...);
int __real_chdir (const char *path);

static int
vfd_dup (int fd, int to, int cloexec)
{
	VFd *e = vfd (fd);

	if (e == NULL || to < 0 || to >= VF_MAX) {
		errno = EBADF;
		return -1;
	}
	if (to == fd)
		return to;
	vf->fds[to] = *e;
	vf->fds[to].cloexec = cloexec;
	return to;
}

int
__wrap_fcntl (int fd, int cmd, ...)
{
	va_list ap;
	unsigned long arg;

	va_start (ap, cmd);
	arg = va_arg (ap, unsigned long);
	va_end (ap);

	if (vibeos_vfork_active ()) {
		VFd *e = vfd (fd);
		int to;

		if (e == NULL) {
			errno = EBADF;
			return -1;
		}
		switch (cmd) {
		case F_GETFD:
			return e->cloexec ? FD_CLOEXEC : 0;
		case F_SETFD:
			e->cloexec = (arg & FD_CLOEXEC) != 0;
			return 0;
		case F_DUPFD:
		case F_DUPFD_CLOEXEC:
			to = vfd_free ((int) arg);
			if (to < 0) {
				errno = -to;
				return -1;
			}
			return vfd_dup (fd, to, cmd == F_DUPFD_CLOEXEC);
		case F_GETFL:
			if (e->kind == VFD_KFD)
				return e->flags;
			return __real_fcntl (e->real_fd, cmd);
		case F_SETFL:
			if (e->kind == VFD_KFD) {
				e->flags = (e->flags & ~O_NONBLOCK) | ((int) arg & O_NONBLOCK);
				return 0;
			}
			return __real_fcntl (e->real_fd, cmd, arg);
		default:
			if (e->kind == VFD_KFD) {
				errno = EINVAL;
				return -1;
			}
			return __real_fcntl (e->real_fd, cmd, arg);
		}
	}
	if (vibeos_proc_active ()) {
		int res;

		switch (cmd) {
		case F_GETFD:
			res = vibeos_kfd_js_cloexec (fd, -1);
			if (res < 0) {
				errno = -res;
				return -1;
			}
			return res ? FD_CLOEXEC : 0;
		case F_SETFD:
			res = vibeos_kfd_js_cloexec (fd, (arg & FD_CLOEXEC) != 0);
			if (res < 0) {
				errno = -res;
				return -1;
			}
			return 0;
		case F_DUPFD_CLOEXEC:
			res = __real_fcntl (fd, F_DUPFD, arg);
			if (res >= 0)
				vibeos_kfd_js_cloexec (res, 1);
			return res;
		case F_DUPFD:
			res = __real_fcntl (fd, F_DUPFD, arg);
			if (res >= 0)
				vibeos_kfd_js_cloexec (res, 0);
			return res;
		default:
			break;
		}
	}
	return __real_fcntl (fd, cmd, arg);
}

int
__wrap_dup (int fd)
{
	int res;

	if (vibeos_vfork_active ()) {
		int to = vfd_free (0);

		if (to < 0) {
			errno = -to;
			return -1;
		}
		return vfd_dup (fd, to, 0);
	}
	res = __real_dup (fd);
	if (res >= 0 && vibeos_proc_active ())
		vibeos_kfd_js_cloexec (res, 0);
	return res;
}

int
__wrap_dup3 (int fd, int to, int flags)
{
	int res;

	if (vibeos_vfork_active ()) {
		if (fd == to) {
			errno = EINVAL;
			return -1;
		}
		return vfd_dup (fd, to, (flags & O_CLOEXEC) != 0);
	}
	res = __real_dup3 (fd, to, flags);
	if (res >= 0 && vibeos_proc_active ())
		vibeos_kfd_js_cloexec (res, (flags & O_CLOEXEC) != 0);
	return res;
}

int
__wrap_dup2 (int fd, int to)
{
	int res;

	if (vibeos_vfork_active ())
		return vfd_dup (fd, to, 0);
	res = __real_dup2 (fd, to);
	if (res >= 0 && res != fd && vibeos_proc_active ())
		vibeos_kfd_js_cloexec (res, 0);
	return res;
}

int
__wrap_close (int fd)
{
	if (vibeos_vfork_active ()) {
		VFd *e = vfd (fd);

		if (e == NULL) {
			errno = EBADF;
			return -1;
		}
		e->kind = VFD_CLOSED;
		return 0;
	}
	if (__real_close (fd) != 0)
		return -1;
	/* the other end of a pipe now reads end of stream */
	vibeos_proc_fd_changed ();
	return 0;
}

int
__wrap_open (const char *path, int flags, ...)
{
	va_list ap;
	mode_t mode = 0;
	int real, to;

	va_start (ap, flags);
	if (flags & (O_CREAT | O_TMPFILE))
		mode = va_arg (ap, mode_t);
	va_end (ap);

	if (!vibeos_vfork_active ())
		return __real_open (path, flags, mode);

	/* the terminal devices open for the child itself (its session and
	 * controlling terminal) and give it a descriptor of its own */
	{
		char full[PATH_MAX];
		int which = -1, index = 0, id, out[1] = { 0 };

		if (path[0] != '/' && snprintf (full, sizeof full, "%s/%s", vf->cwd, path) < (int) sizeof full)
			path = full;
		if (strcmp (path, "/dev/ptmx") == 0)
			which = 0;
		else if (strncmp (path, "/dev/pts/", 9) == 0 && sscanf (path + 9, "%d", &index) == 1)
			which = 1;
		else if (strcmp (path, "/dev/tty") == 0)
			which = 2;
		if (which >= 0) {
			id = vibeos_kfd_open_device (which, index, flags, out);
			if (id < 0) {
				errno = -id;
				return -1;
			}
			to = vibeos_kfd_new_fd (id, which == 0 ? VIBEOS_KFD_PTM : VIBEOS_KFD_PTS, flags);
			if (to < 0) {
				vibeos_k_post (VIBEOS_K_CLOSE, vf->pid, id, 0, 0);
				errno = -to;
				return -1;
			}
			return to;
		}

		/* any other file: a real open in the parent's table, which the
		 * child owns (closed in the parent when the child execs or
		 * exits); the child reopens it by path */
		real = __real_open (path, flags & ~O_CLOEXEC, mode);
		if (real < 0)
			return -1;
		to = vfd_free (0);
		if (to < 0 || vf->n_owned == VF_OWNED) {
			__real_close (real);
			errno = EMFILE;
			return -1;
		}
		vf->owned[vf->n_owned++] = real;
		vf->fds[to] = (VFd) { VFD_FILE, (flags & O_CLOEXEC) != 0, 0, flags, real };
		return to;
	}
}

int
__wrap_chdir (const char *path)
{
	char full[PATH_MAX];
	struct stat st;

	if (!vibeos_vfork_active ())
		return __real_chdir (path);
	if (path[0] != '/') {
		if (snprintf (full, sizeof full, "%s/%s", vf->cwd, path) >= (int) sizeof full) {
			errno = ENAMETOOLONG;
			return -1;
		}
		path = full;
	}
	if (stat (path, &st) < 0)
		return -1;
	if (!S_ISDIR (st.st_mode)) {
		errno = ENOTDIR;
		return -1;
	}
	if (realpath (path, vf->cwd) == NULL)
		return -1;
	return 0;
}

/* ---- vfork () ------------------------------------------------------- */

jmp_buf *
vibeos_vfork_enter (void)
{
	int snap[VF_MAX * 4];
	int n, i;
	pid_t pid;

	if (!vibeos_proc_active ()) {
		errno = ENOSYS;
		return NULL;
	}
	if (vibeos_vfork_active ()) {
		/* a vfork () child may not vfork () again here */
		errno = EAGAIN;
		return NULL;
	}
	pid = vibeos_k_call (VIBEOS_K_VFORK, 0, 0, 0, 0, NULL, 0, NULL, 0, NULL, 0);
	if (pid < 0) {
		errno = -pid;
		return NULL;
	}
	if (vf == NULL && (vf = calloc (1, sizeof *vf)) == NULL) {
		vibeos_k_post (VIBEOS_K_VEXIT, 0, pid, 127 << 8, 0);
		errno = ENOMEM;
		return NULL;
	}
	memset (vf->fds, 0, sizeof vf->fds);
	vf->n_owned = 0;
	vf->pid = pid;
	/* the parent's descriptors: [fd, kind, id, flags | cloexec << 30] */
	n = vibeos_kfd_js_snapshot (snap, VF_MAX);
	for (i = 0; i < n; i++) {
		int fd = snap[i * 4];

		if (fd < 0 || fd >= VF_MAX)
			continue;
		vf->fds[fd].kind = snap[i * 4 + 1];
		vf->fds[fd].id = snap[i * 4 + 2];
		vf->fds[fd].flags = snap[i * 4 + 3] & ~(1 << 30);
		vf->fds[fd].cloexec = (snap[i * 4 + 3] >> 30) & 1;
		vf->fds[fd].real_fd = fd;
	}
	memcpy (vf->actions, __sig_actions, sizeof vf->actions);
	pthread_sigmask (SIG_SETMASK, NULL, &vf->mask);
	if (getcwd (vf->cwd, sizeof vf->cwd) == NULL)
		strcpy (vf->cwd, "/");
	vibeos_proc_child_add (pid, vibeos_proc_pgid ());
	vf->active = 1;
	return &vf->jb;
}

pid_t
vibeos_vfork_child (void)
{
	return 0;
}

pid_t
vibeos_vfork_parent (void)
{
	return vf->pid;
}

/* back to the parent: its own signal state, and the descriptors the child
 * opened in its table are closed (the child has its own references) */
static void __attribute__ ((noreturn))
vfork_return (void)
{
	int i;

	vf->active = 0;
	memcpy (__sig_actions, vf->actions, sizeof vf->actions);
	for (i = 0; i < vf->n_owned; i++)
		__real_close (vf->owned[i]);
	vf->n_owned = 0;
	pthread_sigmask (SIG_SETMASK, &vf->mask, NULL);
	longjmp (vf->jb, 1);
}

void
vibeos_vfork_exit (int status)
{
	vibeos_k_post (VIBEOS_K_VEXIT, 0, vf->pid, (status & 0xff) << 8, 0);
	vfork_return ();
}

static void report_immediate_exit(int status)
{
	MAIN_THREAD_EM_ASM({
		if (Module.vibeosProc && Module.vibeosProc.exiting)
			Module.vibeosProc.exiting($0);
	}, status);
}
void __real_quick_exit(int status) __attribute__((noreturn));
void __wrap_quick_exit(int status)
{
	if (vibeos_vfork_active ()) vibeos_vfork_exit(status);
	// musl runs registered quick-exit handlers before calling _Exit.
	__real_quick_exit(status);
}
void __real__exit (int status) __attribute__ ((noreturn));
void __real__Exit (int status) __attribute__ ((noreturn));

void
__wrap__exit (int status)
{
	if (vibeos_vfork_active ())
		vibeos_vfork_exit (status);
	report_immediate_exit(status);
	__real__exit (status);
}

void
__wrap__Exit (int status)
{
	if (vibeos_vfork_active ())
		vibeos_vfork_exit (status);
	report_immediate_exit(status);
	__real__Exit (status);
}

/* ---- execve () ------------------------------------------------------ */

/* a growing JSON text */
typedef struct {
	char *p;
	size_t len, cap;
	int failed;
} Json;

static void
json_raw (Json *j, const char *s, size_t n)
{
	if (j->failed)
		return;
	if (j->len + n + 1 > j->cap) {
		size_t cap = (j->cap ? j->cap * 2 : 4096) + n;
		char *p = realloc (j->p, cap);

		if (p == NULL) {
			j->failed = 1;
			return;
		}
		j->p = p;
		j->cap = cap;
	}
	memcpy (j->p + j->len, s, n);
	j->len += n;
	j->p[j->len] = 0;
}

static void
json_lit (Json *j, const char *s)
{
	json_raw (j, s, strlen (s));
}

static void
json_str (Json *j, const char *s)
{
	char esc[8];

	json_raw (j, "\"", 1);
	for (; *s; s++) {
		unsigned char c = (unsigned char) *s;

		if (c == '"' || c == '\\') {
			esc[0] = '\\';
			esc[1] = (char) c;
			json_raw (j, esc, 2);
		} else if (c < 0x20) {
			snprintf (esc, sizeof esc, "\\u%04x", c);
			json_raw (j, esc, 6);
		} else {
			json_raw (j, (const char *) &c, 1);
		}
	}
	json_raw (j, "\"", 1);
}

static void
json_int (Json *j, long long v)
{
	char buf[32];

	snprintf (buf, sizeof buf, "%lld", v);
	json_lit (j, buf);
}

static void
json_strv (Json *j, char *const v[])
{
	int i;

	json_raw (j, "[", 1);
	for (i = 0; v != NULL && v[i] != NULL; i++) {
		if (i)
			json_raw (j, ",", 1);
		json_str (j, v[i]);
	}
	json_raw (j, "]", 1);
}

/* what PATH starts: a program descriptor "#!vibeos-wasm NAME" (the
 * executable format of this system: NAME is a program the kernel can
 * start), or an interpreter script "#!INTERP [ARG]" whose interpreter is a
 * program descriptor. Returns 0 and fills NAME (and INTERP/ARG for a
 * script), or -errno as execve () reports it. */
static int
read_header (const char *path, char *line, size_t cap)
{
	struct stat st;
	int fd;
	ssize_t n;
	char *nl;

	if (stat (path, &st) < 0)
		return -errno;
	if (S_ISDIR (st.st_mode))
		return -EACCES;
	if (!(st.st_mode & 0111))
		return -EACCES;
	fd = __real_open (path, O_RDONLY);
	if (fd < 0)
		return -errno;
	n = read (fd, line, cap - 1);
	__real_close (fd);
	if (n < 0)
		return -EIO;
	line[n] = 0;
	nl = strchr (line, '\n');
	if (nl != NULL)
		*nl = 0;
	if (line[0] != '#' || line[1] != '!')
		return -ENOEXEC;
	return 0;
}

static int
resolve (const char *path, char *prog, size_t prog_cap, char *interp, char *interp_arg)
{
	char line[512];
	char *p, *arg;
	int res = read_header (path, line, sizeof line);

	interp[0] = interp_arg[0] = 0;
	if (res < 0)
		return res;
	p = line + 2;
	while (*p == ' ' || *p == '\t')
		p++;
	if (strncmp (p, "vibeos-wasm ", 12) == 0) {
		p += 12;
		while (*p == ' ')
			p++;
		snprintf (prog, prog_cap, "%s", p);
		return prog[0] ? 0 : -ENOEXEC;
	}
	/* an interpreter script */
	arg = p + strcspn (p, " \t");
	if (*arg) {
		*arg++ = 0;
		while (*arg == ' ' || *arg == '\t')
			arg++;
	}
	snprintf (interp, PATH_MAX, "%s", p);
	snprintf (interp_arg, PATH_MAX, "%s", arg);
	res = read_header (interp, line, sizeof line);
	if (res < 0)
		return res == -ENOEXEC ? -ENOEXEC : res;
	p = line + 2;
	while (*p == ' ')
		p++;
	if (strncmp (p, "vibeos-wasm ", 12) != 0)
		return -ENOEXEC;	/* one level of interpreter, as Linux allows more but needs none here */
	p += 12;
	snprintf (prog, prog_cap, "%s", p);
	return prog[0] ? 0 : -ENOEXEC;
}

static void
json_fd_file (Json *j, int fd, int real_fd)
{
	char path[PATH_MAX];
	double pos = 0;
	int flags = 0, kh = 0;

	if (vibeos_kfd_js_path (real_fd, path, sizeof path, &pos, &flags, &kh) <= 0)
		return;
	json_lit (j, "{\"fd\":");
	json_int (j, fd);
	if (kh > 0) {
		/* a file of the shared file system: the open file description */
		json_lit (j, ",\"kh\":");
		json_int (j, kh);
	}
	json_lit (j, ",\"path\":");
	json_str (j, path);
	json_lit (j, ",\"flags\":");
	json_int (j, flags & ~(O_CREAT | O_TRUNC | O_EXCL | O_CLOEXEC));
	json_lit (j, ",\"pos\":");
	json_int (j, (long long) pos);
	json_lit (j, "},");
}

int
execve (const char *path, char *const argv[], char *const envp[])
{
	char full[PATH_MAX], prog[256], interp[PATH_MAX], interp_arg[PATH_MAX], cwd[PATH_MAX];
	Json j = { 0 };
	int res, sig, fd, child = vibeos_vfork_active ();
	pid_t pid = child ? vf->pid : vibeos_proc_self ();

	if (!vibeos_proc_active ()) {
		errno = ENOSYS;
		return -1;
	}
	if (path[0] != '/') {
		const char *base = child ? vf->cwd : getcwd (cwd, sizeof cwd);

		if (base == NULL || snprintf (full, sizeof full, "%s/%s", base, path) >= (int) sizeof full) {
			errno = ENAMETOOLONG;
			return -1;
		}
		path = full;
	}
	res = resolve (path, prog, sizeof prog, interp, interp_arg);
	if (res < 0) {
		errno = -res;
		return -1;
	}

	json_lit (&j, "{\"program\":");
	json_str (&j, prog);
	json_lit (&j, ",\"path\":");
	json_str (&j, path);
	json_lit (&j, ",\"argv\":");
	if (interp[0]) {
		/* #!INTERP [ARG] PATH ARGV[1...] */
		int i;

		json_lit (&j, "[");
		json_str (&j, interp);
		if (interp_arg[0]) {
			json_lit (&j, ",");
			json_str (&j, interp_arg);
		}
		json_lit (&j, ",");
		json_str (&j, path);
		for (i = 1; argv != NULL && argv[0] != NULL && argv[i] != NULL; i++) {
			json_lit (&j, ",");
			json_str (&j, argv[i]);
		}
		json_lit (&j, "]");
	} else {
		json_strv (&j, argv);
	}
	json_lit (&j, ",\"envp\":");
	json_strv (&j, envp);
	json_lit (&j, ",\"cwd\":");
	json_str (&j, child ? vf->cwd : (getcwd (cwd, sizeof cwd) ? cwd : "/"));

	/* the signals that stay ignored */
	json_lit (&j, ",\"sigign\":[");
	for (sig = 1; sig < _NSIG; sig++)
		if (!(__sig_actions[sig].sa_flags & SA_SIGINFO) && __sig_actions[sig].sa_handler == SIG_IGN) {
			json_int (&j, sig);
			json_lit (&j, ",");
		}
	json_lit (&j, "0],\"fds\":[");
	if (child) {
		for (fd = 0; fd < VF_MAX; fd++) {
			VFd *e = &vf->fds[fd];

			if (e->kind == VFD_CLOSED || e->cloexec)
				continue;
			if (e->kind == VFD_KFD) {
				json_lit (&j, "{\"fd\":");
				json_int (&j, fd);
				json_lit (&j, ",\"id\":");
				json_int (&j, e->id);
				json_lit (&j, ",\"flags\":");
				json_int (&j, e->flags);
				json_lit (&j, "},");
			} else if (e->kind == VFD_FILE) {
				json_fd_file (&j, fd, e->real_fd);
			}
		}
	} else {
		int snap[VF_MAX * 4];
		int n = vibeos_kfd_js_snapshot (snap, VF_MAX), i;

		for (i = 0; i < n; i++) {
			int flags = snap[i * 4 + 3];

			if ((flags >> 30) & 1)
				continue;
			if (snap[i * 4 + 1] == VFD_KFD) {
				json_lit (&j, "{\"fd\":");
				json_int (&j, snap[i * 4]);
				json_lit (&j, ",\"id\":");
				json_int (&j, snap[i * 4 + 2]);
				json_lit (&j, ",\"flags\":");
				json_int (&j, flags & ~(1 << 30));
				json_lit (&j, "},");
			} else if (snap[i * 4 + 1] == VFD_FILE) {
				json_fd_file (&j, snap[i * 4], snap[i * 4]);
			}
		}
	}
	json_lit (&j, "null]}");
	if (j.failed) {
		free (j.p);
		errno = ENOMEM;
		return -1;
	}
	/* for this process itself the kernel answers only when it fails: on
	 * success it ends this worker and starts the program at this pid */
	res = vibeos_k_call (VIBEOS_K_EXEC, child ? pid : 0, pid, 0, 0, j.p, (int) j.len,
	                     NULL, 0, NULL, 0);
	free (j.p);
	if (res < 0) {
		errno = -res;
		return -1;
	}
	if (child)
		vfork_return ();
	for (;;)
		vibeos_proc_idle_wait (1000);
}
