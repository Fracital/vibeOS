/* vibeOS process runtime: inbox, kernel requests, spawn, wait, signals,
 * process groups and sessions. See vibeos-proc.h.
 *
 * The session port's runtime merged with the terminal port's: replies carry
 * payload bytes, the kernel reports readiness of kernel file descriptors
 * (FRAME_KSTATE), signals are delivered according to the dispositions the
 * process reported, and wait4 () knows process groups. */
#include "vibeos-proc.h"
#include "vibeos-cpu-live.h"

#include <emscripten.h>
#include <emscripten/console.h>
#include <emscripten/heap.h>
#include <emscripten/proxying.h>
#include <emscripten/threading.h>
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

#include "vibeos-kfd-internal.h"

/* Page to process ring, shared with www/proc-kernel.mjs. The page is the
 * only producer: it writes a whole frame, then advances head, increments
 * seq and notifies seq. The pump thread is the only consumer. */
typedef struct {
	_Atomic uint32_t seq;
	_Atomic uint32_t head;
	_Atomic uint32_t tail;
	_Atomic uint32_t closed;
	uint32_t cap;
	uint32_t reserved[3];
	uint8_t data[];
} VibeosRing;

#define INBOX_CAP (1u << 20)

/* frame: type, a, b, length, then length bytes padded to 4 */
enum {
	FRAME_DATA = 1,		/* a = fd: write the bytes */
	FRAME_CLOSE = 2,	/* a = fd: close it (end of stream) */
	FRAME_SIGNAL = 3,	/* a = signal number */
	FRAME_CHILD = 4,	/* a = pid, b = wait status */
	FRAME_REPLY = 5,	/* a = token, b = value, payload = reply bytes */
	FRAME_KSTATE = 6,	/* a = endpoint, b = poll mask (-1: forget it) */
	FRAME_PGID = 7,		/* a = child pid, b = its new process group */
};

#define MAX_CHILDREN 256
#define MAX_REPLIES 64

typedef struct {
	pid_t pid;
	pid_t pgid;
	int state;		/* 0 free, 1 running, 2 exited, not yet waited */
	int status;
} Child;

typedef struct {
	int token;
	int done;
	int value;
	uint8_t *payload;
	uint32_t len;
} Reply;

static VibeosRing *inbox;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static Child children[MAX_CHILDREN];
static Reply replies[MAX_REPLIES];
static _Atomic uint32_t change_word;	/* futex: children, replies, kstate or signals changed */
static _Atomic int next_token = 1;
static _Atomic unsigned caught_signals;
static _Atomic unsigned caught_norestart;
static pid_t self_pid = -1;
static pid_t parent_pid = 1;
static pid_t self_pgid = -1;
static pid_t self_sid = -1;

extern struct sigaction __sig_actions[_NSIG];

/* Without vibeos-kfd.c. The standalone browser links of xfce4-panel,
 * xfce4-about and xfdesktop (build-xfce-panel-wasm.sh,
 * build-xfdesktop-wasm.sh) take this object without the kernel file
 * descriptors, so wasm-ld found these undefined and both links failed.
 * There a process has no vfork () child and no kernel descriptors; where
 * vibeos-kfd.o is linked (the session), its definitions win. */
__attribute__ ((weak)) int
vibeos_vfork_active (void)
{
	return 0;
}

__attribute__ ((weak)) pid_t
vibeos_vfork_pid (void)
{
	return 0;
}

__attribute__ ((weak)) pid_t
vibeos_proc_as (void)
{
	return 0;
}

__attribute__ ((weak, noreturn)) void
vibeos_vfork_exit (int status)
{
	(void) status;
	/* only called while vibeos_vfork_active (), which is never true here */
	abort ();
}

__attribute__ ((weak)) void
vibeos_kfd_setup (void)
{
}

__attribute__ ((weak)) void
vibeos_kfd_state (int id, int mask)
{
	(void) id;
	(void) mask;
}

static void
notify_change (void)
{
	atomic_fetch_add (&change_word, 1);
	emscripten_futex_wake ((void *) &change_word, INT32_MAX);
}

void
vibeos_proc_idle_wait (double ms)
{
	uint32_t word = atomic_load (&change_word);

	/* returns early when another thread proxies a call to this one */
	emscripten_futex_wait ((void *) &change_word, word, ms);
}

unsigned
vibeos_proc_signal_count (int restartable)
{
	return restartable ? atomic_load (&caught_norestart) : atomic_load (&caught_signals);
}

uint32_t
vibeos_proc_change_word (void)
{
	return atomic_load (&change_word);
}

/* A write or close can make a descriptor readable (or hung up) for a
 * thread that sleeps in poll (). Every file descriptor operation runs on
 * the main runtime thread, so a pthread's poll () cannot block on the
 * descriptors themselves: it probes and waits on change_word, and this
 * wakes it as soon as data arrives instead of after its backoff. Called by
 * close () (vibeos-kfd.c) and, in the session, every write ()
 * (vibeos-proc-write.c). */
void
vibeos_proc_fd_changed (void)
{
	notify_change ();
}

void
vibeos_proc_change_wait (uint32_t word, double ms)
{
	emscripten_futex_wait ((void *) &change_word, word, ms);
}

pid_t
vibeos_proc_self (void)
{
	return self_pid;
}

int
vibeos_proc_active (void)
{
	return self_pid > 0;
}

static void
write_all (int fd, const uint8_t *p, uint32_t len)
{
	while (len > 0) {
		ssize_t n = write (fd, p, len);

		if (n < 0) {
			if (errno == EINTR || errno == EAGAIN)
				continue;
			return;	/* the reader went away */
		}
		p += n;
		len -= (uint32_t) n;
	}
}

/* The inbox pump writes into and closes the process's own descriptors
 * (pipes of D-Bus connections, the stdout of a child the page started).
 * Those are Emscripten file descriptors, which live on the main runtime
 * thread, so from the pump thread every write () and close () is a call
 * proxied to that thread. The pump must not wait for one: the main runtime
 * thread may itself be waiting for a kernel reply (a file system request of
 * vibeos-kfd.js) inside a call proxied from another thread, and while it
 * runs such a call Emscripten does not run the next one from the queue, so
 * the pump would never deliver the reply it waits for. So the pump hands
 * them over without waiting, in order (one FIFO queue), and goes on. */
typedef struct {
	int fd;
	int close;
	uint32_t len;
	uint8_t data[];
} FdTask;

static void
fd_task_run (void *arg)
{
	FdTask *t = arg;

	if (t->close)
		close (t->fd);
	else
		write_all (t->fd, t->data, t->len);
	free (t);
}

static void
fd_task (int fd, int close_it, const uint8_t *data, uint32_t len)
{
	FdTask *t = malloc (sizeof *t + (close_it ? 0 : len));

	if (t == NULL) {
		fprintf (stderr, "vibeos-proc: out of memory for a write to fd %d\n", fd);
		return;
	}
	t->fd = fd;
	t->close = close_it;
	t->len = close_it ? 0 : len;
	if (!close_it && len > 0)
		memcpy (t->data, data, len);
	if (emscripten_is_main_runtime_thread () ||
	    !emscripten_proxy_async (emscripten_proxy_get_system_queue (), emscripten_main_runtime_thread_id (), fd_task_run, t))
		fd_task_run (t);
}

static void
ring_read (uint32_t *tail, void *dst, uint32_t len)
{
	uint8_t *out = dst;

	while (len > 0) {
		uint32_t at = *tail % inbox->cap;
		uint32_t n = inbox->cap - at < len ? inbox->cap - at : len;

		memcpy (out, inbox->data + at, n);
		out += n;
		*tail += n;
		len -= n;
	}
}

static void
child_exited (pid_t pid, int status)
{
	int i;

	pthread_mutex_lock (&lock);
	for (i = 0; i < MAX_CHILDREN; i++)
		if (children[i].state == 1 && children[i].pid == pid) {
			children[i].state = 2;
			children[i].status = status;
			break;
		}
	pthread_mutex_unlock (&lock);
	notify_change ();
	/* the kernel sends SIGCHLD itself when this process catches it */
}

static void
child_pgid (pid_t pid, pid_t pgid)
{
	int i;

	pthread_mutex_lock (&lock);
	for (i = 0; i < MAX_CHILDREN; i++)
		if (children[i].state != 0 && children[i].pid == pid)
			children[i].pgid = pgid;
	pthread_mutex_unlock (&lock);
}

static void
reply_arrived (int token, int value, const uint8_t *payload, uint32_t len)
{
	int i;

	pthread_mutex_lock (&lock);
	for (i = 0; i < MAX_REPLIES; i++)
		if (replies[i].token == token) {
			replies[i].value = value;
			if (len > 0) {
				replies[i].payload = malloc (len);
				if (replies[i].payload != NULL) {
					memcpy (replies[i].payload, payload, len);
					replies[i].len = len;
				}
			}
			replies[i].done = 1;
			break;
		}
	pthread_mutex_unlock (&lock);
	notify_change ();
}

/* a signal the kernel delivers because this process catches it (the kernel
 * applies default and ignore dispositions itself). The handler runs on the
 * signal thread; blocking calls of the other threads see the count change
 * and return EINTR (or restart, with SA_RESTART). */
static void
run_signal (int sig)
{
	int restart = 0;

	if (sig > 0 && sig < _NSIG) {
		struct sigaction *sa = &__sig_actions[sig];

		restart = (sa->sa_flags & SA_RESTART) != 0;
		if (!(sa->sa_flags & SA_SIGINFO) && sa->sa_handler == SIG_IGN)
			return;
	}
	raise (sig);
	atomic_fetch_add (&caught_signals, 1);
	if (!restart)
		atomic_fetch_add (&caught_norestart, 1);
	notify_change ();
}

/* Handlers run on their own thread, not on the pump thread. A handler may
 * block in a call that Emscripten proxies to the main runtime thread (GLib's
 * SIGCHLD handler writes its wakeup pipe). While that thread runs another
 * proxied call, say a read () waiting in reply_wait (), it runs no further
 * proxied calls (proxying.c skips a queue that is processing), and the
 * reply it waits for is in the inbox behind the signal. With the handler on
 * the pump thread neither thread moved again: xfce4-terminal froze for good
 * when its shell exited. Here the pump goes on delivering replies while a
 * handler waits.
 *
 * The pump itself must make no proxied call either, and pthread_create ()
 * from a pthread is one (pthreadCreateProxied): started from the pump, the
 * thread hung the same way. So the first sigaction () that installs a
 * handler starts it (vibeos-kfd.c), before the kernel learns the
 * disposition; a process that never catches a signal has no extra thread. */
#define MAX_SIGNALS 256

static pthread_mutex_t signal_lock = PTHREAD_MUTEX_INITIALIZER;
static int signal_queue[MAX_SIGNALS];
static unsigned signal_head, signal_tail;	/* under signal_lock */
static _Atomic uint32_t signal_word;		/* futex: a signal was queued */
static _Atomic int signal_thread;		/* 0 none yet, 2 starting, 1 runs, -1 failed */

static void *
signal_main (void *data)
{
	(void) data;
	for (;;) {
		uint32_t word = atomic_load (&signal_word);
		int sig = 0;

		pthread_mutex_lock (&signal_lock);
		if (signal_tail != signal_head)
			sig = signal_queue[signal_tail++ % MAX_SIGNALS];
		pthread_mutex_unlock (&signal_lock);
		if (sig > 0)
			run_signal (sig);
		else
			emscripten_futex_wait ((void *) &signal_word, word, INFINITY);
	}
	return NULL;
}

/* sigaction () installed a handler: start the signal thread once */
void
vibeos_proc_catching_signals (void)
{
	int none = 0;
	pthread_t thread;

	if (self_pid < 0 || !atomic_compare_exchange_strong (&signal_thread, &none, 2))
		return;
	if (pthread_create (&thread, NULL, signal_main, NULL) == 0) {
		pthread_detach (thread);
		atomic_store (&signal_thread, 1);
	} else {
		fprintf (stderr, "vibeos-proc: cannot start the signal thread; handlers run on the inbox thread\n");
		atomic_store (&signal_thread, -1);
	}
}

/* called by the pump thread */
static void
deliver_signal (int sig)
{
	int queued = 0;

	if (atomic_load (&signal_thread) != 1) {
		run_signal (sig);
		return;
	}
	pthread_mutex_lock (&signal_lock);
	if (signal_head - signal_tail < MAX_SIGNALS) {
		signal_queue[signal_head++ % MAX_SIGNALS] = sig;
		queued = 1;
	}
	pthread_mutex_unlock (&signal_lock);
	if (!queued) {
		/* not stderr: a write () from the pump is a proxied call too */
		emscripten_console_errorf ("vibeos-proc: signal %d dropped, %d signals wait for their handlers", sig, MAX_SIGNALS);
		return;
	}
	atomic_fetch_add (&signal_word, 1);
	emscripten_futex_wake ((void *) &signal_word, 1);
}

static void *
pump_main (void *data)
{
	uint8_t *payload = NULL;
	uint32_t payload_cap = 0;

	(void) data;
	for (;;) {
		uint32_t seq = atomic_load (&inbox->seq);
		uint32_t head = atomic_load (&inbox->head);
		uint32_t tail = atomic_load (&inbox->tail);

		while (tail != head) {
			uint32_t frame[4];
			uint32_t len, padded;

			ring_read (&tail, frame, sizeof frame);
			len = frame[3];
			padded = (len + 3u) & ~3u;
			if (padded > payload_cap) {
				payload_cap = padded;
				payload = realloc (payload, payload_cap);
			}
			ring_read (&tail, payload, padded);
			atomic_store (&inbox->tail, tail);

			switch (frame[0]) {
			case FRAME_DATA:
				fd_task ((int) frame[1], 0, payload, len);
				break;
			case FRAME_CLOSE:
				fd_task ((int) frame[1], 1, NULL, 0);
				break;
			case FRAME_SIGNAL:
				deliver_signal ((int) frame[1]);
				break;
			case FRAME_CHILD:
				child_exited ((pid_t) frame[1], (int) frame[2]);
				break;
			case FRAME_REPLY:
				reply_arrived ((int) frame[1], (int) frame[2], payload, len);
				break;
			case FRAME_KSTATE:
				vibeos_kfd_state ((int) frame[1], (int) frame[2]);
				notify_change ();
				break;
			case FRAME_PGID:
				child_pgid ((pid_t) frame[1], (pid_t) frame[2]);
				break;
			default:
				fprintf (stderr, "vibeos-proc: unknown inbox frame %u\n", frame[0]);
				break;
			}
		}
		emscripten_futex_wait ((void *) &inbox->seq, seq, INFINITY);
	}
	return NULL;
}

/* The end of the process. Every program links with -Wl,--wrap=exit.
 *
 * C runs the atexit () handlers on the thread that calls exit (). With
 * -sPROXY_TO_PTHREAD, Emscripten instead proxies exit () from the main ()
 * pthread to the module's main runtime thread and runs them there
 * (exitRuntime ()). That thread also serves every proxied syscall, so a
 * handler that waits for another thread deadlocks. So the wrapper runs the
 * handlers here first (musl's __funcs_on_exit () consumes each one,
 * Emscripten's later call finds none) and tells the worker, which reports
 * the exit to the kernel a moment later.
 *
 * In a vfork () child, exit () ends the child, not the parent: the atexit
 * handlers belong to the parent, so it is _exit () there. */
void __real_exit (int status) __attribute__ ((noreturn));
void __funcs_on_exit (void);

void
__wrap_exit (int status)
{
	if (vibeos_vfork_active ())
		vibeos_vfork_exit (status);
	__funcs_on_exit ();
	MAIN_THREAD_EM_ASM ({
		if (Module.vibeosProc && Module.vibeosProc.exiting)
			Module.vibeosProc.exiting ($0);
	}, status);
	__real_exit (status);
}

/* the time this process's threads ran, in microseconds: vibeos-cpu.c adds
 * to it where that object is linked (the session's programs); the kernel
 * reads it for /proc (kernel-proc.mjs), so it is 8-byte aligned and
 * stays where it is */
_Atomic uint64_t vibeos_cpu_busy_us __attribute__ ((aligned (8)));

/* Runs before main (), on the module's main runtime thread, after the file
 * system and the standard streams exist. */
__attribute__ ((constructor)) static void
vibeos_proc_init (void)
{
	pthread_t thread;
	int ok;

	inbox = aligned_alloc (16, sizeof (VibeosRing) + INBOX_CAP);
	if (inbox == NULL)
		abort ();
	memset (inbox, 0, sizeof (VibeosRing));
	inbox->cap = INBOX_CAP;

	/* the heap limit goes with the inbox: /proc/meminfo has no other
	 * total to report in a browser without navigator.deviceMemory; so does
	 * where the CPU time counter is */
	ok = EM_ASM_INT ({
		if (!Module.vibeosProc)
			return 0;
		Module.vibeosProc.inbox ($0, $1, wasmMemory, $6, $7, Module.vibeosProc.counters ? $8 : 0, $9);
		HEAP32[$2 >> 2] = Module.vibeosProc.pid;
		HEAP32[$3 >> 2] = Module.vibeosProc.ppid;
		HEAP32[$4 >> 2] = Module.vibeosProc.pgid || Module.vibeosProc.pid;
		HEAP32[$5 >> 2] = Module.vibeosProc.sid || Module.vibeosProc.pid;
		return Module.vibeosProc.counters ? 2 : 1;
	}, inbox, INBOX_CAP, &self_pid, &parent_pid, &self_pgid, &self_sid, (double) emscripten_get_heap_max (),
		(void *) &vibeos_cpu_busy_us, vibeos_cpu_live_address ? vibeos_cpu_live_address () : NULL, VIBEOS_CPU_SLOTS);
	if (!ok) {
		self_pid = getpid ();
		return;
	}
	if (ok == 2 && vibeos_cpu_live_enable) vibeos_cpu_live_enable ();
	if (pthread_create (&thread, NULL, pump_main, NULL) != 0) {
		fprintf (stderr, "vibeos-proc: cannot start the inbox thread\n");
		abort ();
	}
	pthread_detach (thread);
	/* the descriptors and ignored signals this process inherited */
	vibeos_kfd_setup ();
}

static int
reply_slot (void)
{
	int token = atomic_fetch_add (&next_token, 1);
	int i;

	for (;;) {
		pthread_mutex_lock (&lock);
		for (i = 0; i < MAX_REPLIES; i++)
			if (replies[i].token == 0) {
				replies[i].token = token;
				replies[i].done = 0;
				replies[i].payload = NULL;
				replies[i].len = 0;
				pthread_mutex_unlock (&lock);
				return i;
			}
		pthread_mutex_unlock (&lock);
		vibeos_proc_idle_wait (10);
	}
}

/* waits for the reply in SLOT; with INTERRUPTIBLE, a caught signal makes it
 * ask the kernel to cancel the request (the kernel answers once, either
 * with the result or with -EINTR) */
static int
reply_wait (int slot, int interruptible, void *out, int out_cap, int *out_len)
{
	unsigned signals = vibeos_proc_signal_count (0);
	int cancelled = 0;

	for (;;) {
		uint32_t word = atomic_load (&change_word);
		int value;

		pthread_mutex_lock (&lock);
		if (replies[slot].done) {
			uint32_t n = replies[slot].len;

			value = replies[slot].value;
			if (out_len != NULL)
				*out_len = 0;
			if (replies[slot].payload != NULL) {
				if (out != NULL) {
					if ((int) n > out_cap)
						n = (uint32_t) out_cap;
					memcpy (out, replies[slot].payload, n);
					if (out_len != NULL)
						*out_len = (int) n;
				}
				free (replies[slot].payload);
			}
			replies[slot].payload = NULL;
			replies[slot].token = 0;
			pthread_mutex_unlock (&lock);
			return value;
		}
		pthread_mutex_unlock (&lock);
		if (interruptible && !cancelled && vibeos_proc_signal_count (0) != signals) {
			cancelled = 1;
			MAIN_THREAD_EM_ASM ({
				Module.vibeosProc.k ({ op: 'cancel', token: $0 });
			}, replies[slot].token);
		}
		emscripten_futex_wait ((void *) &change_word, word, 1000);
	}
}

int
vibeos_k_call (int op, pid_t as, int a, int b, int c, const void *in, int in_len,
               void *out, int out_cap, int *out_len, int interruptible)
{
	int slot, token;

	if (self_pid < 0)
		return -ENOSYS;
	slot = reply_slot ();
	token = replies[slot].token;
	MAIN_THREAD_EM_ASM ({
		Module.vibeosProc.k ({
			op: $0, token: $1, as: $2, a: $3, b: $4, c: $5,
			bytes: $7 > 0 ? HEAPU8.slice ($6, $6 + $7) : null
		});
	}, op, token, as, a, b, c, in, in_len);
	return reply_wait (slot, interruptible, out, out_cap, out_len);
}

int
vibeos_proc_available(const char *path, const char *field)
{
	size_t a,b;
	char buf[4096];
	if(!path)return -EINVAL;
	if(!field)field="";
	a=strlen(path)+1;b=strlen(field)+1;
	if(a>sizeof buf||b>sizeof buf-a)return -EINVAL;
	memcpy(buf,path,a);memcpy(buf+a,field,b);
	return vibeos_k_call(VIBEOS_K_PROC_AVAILABLE,0,0,0,0,buf,(int)(a+b),NULL,0,NULL,0);
}

int __wrap_setpriority(int which,id_t who,int priority)
{
	int r=vibeos_k_call(VIBEOS_K_SETPRIORITY,vibeos_proc_as(),which,who,priority,NULL,0,NULL,0,NULL,0);
	if(r<0){errno=-r;return -1;}
	return 0;
}

int __wrap_getpriority(int which,id_t who)
{
	int r=vibeos_k_call(VIBEOS_K_GETPRIORITY,vibeos_proc_as(),which,who,0,NULL,0,NULL,0,NULL,0);
	if(r<0){errno=-r;return -1;}
	return r-20;
}

void
vibeos_k_post (int op, pid_t as, int a, int b, int c)
{
	if (self_pid < 0)
		return;
	MAIN_THREAD_EM_ASM ({
		Module.vibeosProc.k ({ op: $0, token: 0, as: $1, a: $2, b: $3, c: $4, bytes: null });
	}, op, as, a, b, c);
}

int
vibeos_proc_child_add (pid_t pid, pid_t pgid)
{
	int i;

	pthread_mutex_lock (&lock);
	for (i = 0; i < MAX_CHILDREN; i++)
		if (children[i].state == 0) {
			children[i].state = 1;
			children[i].pid = pid;
			children[i].pgid = pgid;
			pthread_mutex_unlock (&lock);
			return i;
		}
	pthread_mutex_unlock (&lock);
	fprintf (stderr, "vibeos-proc: child table full, pid %d cannot be waited for\n", pid);
	return -1;
}

pid_t
vibeos_proc_spawn (const char *path, char *const argv[], char *const envp[],
                   const char *cwd, int detached, int stdout_fd, int stderr_fd)
{
	extern char **environ;
	char cwd_buf[1024];
	int out_fd = stdout_fd, err_fd = stderr_fd;
	int slot, token, value;
	int pgid = 0, got = 0;

	if (self_pid < 0)
		return -ENOSYS;
	if (cwd == NULL)
		cwd = getcwd (cwd_buf, sizeof cwd_buf);
	if (envp == NULL)
		envp = environ;
	/* the caller closes its copy of a pipe write end after the spawn, as
	 * after fork (); the page keeps writing to a duplicate of its own */
	if (out_fd >= 0 && (out_fd = dup (out_fd)) < 0)
		return -errno;
	if (err_fd >= 0 && (err_fd = dup (err_fd)) < 0) {
		int saved = errno;
		if (out_fd >= 0)
			close (out_fd);
		return -saved;
	}

	slot = reply_slot ();
	token = replies[slot].token;
	MAIN_THREAD_EM_ASM ({
		const strings = (p) => {
			const list = [];
			for (let i = 0;; i++) {
				const s = HEAPU32[(p >> 2) + i];
				if (!s)
					return list;
				list.push (UTF8ToString (s));
			}
		};
		Module.vibeosProc.spawn ({
			token: $0,
			path: UTF8ToString ($1),
			argv: strings ($2),
			envp: strings ($3),
			cwd: $4 ? UTF8ToString ($4) : '/',
			detached: !!$5,
			stdoutFd: $6,
			stderrFd: $7,
			/* kernel descriptors without FD_CLOEXEC, at the same numbers */
			fds: Module.vibeosK ? Module.vibeosK.inheritable () : [],
			sigign: Module.vibeosK ? Module.vibeosK.ignored () : []
		});
	}, token, path, argv, envp, cwd, detached, out_fd, err_fd);
	value = reply_wait (slot, 0, &pgid, sizeof pgid, &got);

	if (value <= 0) {
		if (out_fd >= 0)
			close (out_fd);
		if (err_fd >= 0)
			close (err_fd);
		return value < 0 ? value : -EAGAIN;
	}
	if (!detached)
		vibeos_proc_child_add (value, got == sizeof pgid ? pgid : self_pgid);
	return value;
}

/* wait4 () and through it waitpid () and wait (); libc's stub is weak.
 * PID > 0 one child, -1 any child, 0 any child in this process group,
 * < -1 any child in group -PID. There are no stopped children (the kernel
 * has no job control stops), so WUNTRACED and WCONTINUED report nothing
 * extra. */
pid_t
__syscall_wait4 (pid_t pid, int *wstatus, int options, struct rusage *rusage)
{
	unsigned signals = vibeos_proc_signal_count (1);
	pid_t group = pid == 0 ? vibeos_proc_pgid () : pid < -1 ? -pid : 0;

	if (rusage != NULL)
		memset (rusage, 0, sizeof *rusage);
	for (;;) {
		uint32_t word = atomic_load (&change_word);
		int have_child = 0;
		int i;

		pthread_mutex_lock (&lock);
		for (i = 0; i < MAX_CHILDREN; i++) {
			if (children[i].state == 0)
				continue;
			if (pid > 0 && children[i].pid != pid)
				continue;
			if (group > 0 && children[i].pgid != group)
				continue;
			have_child = 1;
			if (children[i].state == 2) {
				pid_t found = children[i].pid;

				if (wstatus != NULL)
					*wstatus = children[i].status;
				children[i].state = 0;
				pthread_mutex_unlock (&lock);
				vibeos_k_post(VIBEOS_K_WAITED,vibeos_proc_as(),found,0,0);
				return found;
			}
		}
		pthread_mutex_unlock (&lock);
		if (!have_child)
			return -ECHILD;
		if (options & WNOHANG)
			return 0;
		/* a caught signal without SA_RESTART interrupts waitpid () */
		if (vibeos_proc_signal_count (1) != signals)
			return -EINTR;
		emscripten_futex_wait ((void *) &change_word, word, 1000);
	}
}

int
kill (pid_t pid, int sig)
{
	int value;

	if (self_pid < 0) {
		if (pid != getpid () && pid != 0) {
			errno = EPERM;
			return -1;
		}
		return raise (sig);
	}
	if (pid == 0)
		pid = -vibeos_proc_pgid ();
	value = vibeos_k_call (VIBEOS_K_KILL, vibeos_proc_as (), pid, sig, 0, NULL, 0, NULL, 0, NULL, 0);
	if (value < 0) {
		errno = -value;
		return -1;
	}
	return 0;
}

pid_t
getpid (void)
{
	if (vibeos_vfork_active ())
		return vibeos_vfork_pid ();
	return self_pid > 0 ? self_pid : 42;
}

pid_t
getppid (void)
{
	if (vibeos_vfork_active ())
		return self_pid;
	return parent_pid;
}

pid_t
vibeos_proc_pgid (void)
{
	if (vibeos_vfork_active ())
		return __syscall_getpgid (0);
	return self_pgid;
}

/* sigsuspend (): Emscripten's libc has none. It waits, with MASK as the
 * signal mask, until a caught signal has been delivered (the inbox thread
 * runs the handler), then returns EINTR as POSIX specifies. */
int
sigsuspend (const sigset_t *mask)
{
	unsigned before = vibeos_proc_signal_count (0);
	sigset_t old;

	pthread_sigmask (SIG_SETMASK, mask, &old);
	while (vibeos_proc_signal_count (0) == before)
		vibeos_proc_idle_wait (1000);
	pthread_sigmask (SIG_SETMASK, &old, NULL);
	errno = EINTR;
	return -1;
}

/* ---- sessions and process groups ------------------------------------ */

pid_t
__syscall_setsid (void)
{
	int value;

	if (self_pid < 0)
		return -ENOSYS;
	value = vibeos_k_call (VIBEOS_K_SETSID, vibeos_proc_as (), 0, 0, 0, NULL, 0, NULL, 0, NULL, 0);
	if (value > 0 && !vibeos_vfork_active ())
		self_sid = self_pgid = value;
	return value;
}

int
__syscall_setpgid (pid_t pid, pid_t pgid)
{
	pid_t as = vibeos_proc_as ();
	int value;

	if (self_pid < 0)
		return -ENOSYS;
	if (pid == 0)
		pid = as ? as : self_pid;
	if (pgid == 0)
		pgid = pid;
	value = vibeos_k_call (VIBEOS_K_SETPGID, as, pid, pgid, 0, NULL, 0, NULL, 0, NULL, 0);
	if (value < 0)
		return value;
	if (pid == self_pid && !vibeos_vfork_active ())
		self_pgid = pgid;
	/* a parent moving its child (the shells do it on both sides) */
	child_pgid (pid, pgid);
	return 0;
}

pid_t
__syscall_getpgid (pid_t pid)
{
	if (self_pid < 0)
		return -ENOSYS;
	if (pid == 0 && !vibeos_vfork_active ())
		return self_pgid;
	return vibeos_k_call (VIBEOS_K_GETPGID, vibeos_proc_as (), pid, 0, 0, NULL, 0, NULL, 0, NULL, 0);
}

pid_t
__syscall_getsid (pid_t pid)
{
	if (self_pid < 0)
		return -ENOSYS;
	if (pid == 0 && !vibeos_vfork_active ())
		return self_sid;
	return vibeos_k_call (VIBEOS_K_GETSID, vibeos_proc_as (), pid, 0, 0, NULL, 0, NULL, 0, NULL, 0);
}
