/* vibeOS process runtime: poll () for worker processes without a display.
 * A caught signal ends the wait with EINTR, as poll () is never restarted
 * after a handler.
 *
 * Linked only into processes that do not link the Broadway client host,
 * which brings its own poll () with the same rules (broadway-wasm-host.c).
 *
 * File descriptors live on the module's main runtime thread (the worker
 * that runs main ()). Emscripten's poll () there never sleeps, and a
 * blocking poll () from another thread is proxied to the main runtime
 * thread and completed asynchronously, which needs that worker's event loop;
 * a process that sleeps in main () never returns to it. So:
 *  - on the main runtime thread poll () probes and then sleeps in
 *    emscripten_futex_wait (), which returns as soon as another thread
 *    proxies a call to this one (every pipe write from the inbox pump or a
 *    GLib thread is such a call), and probes again;
 *  - other threads probe, synchronously proxied, and wait between probes on
 *    the process's change word, which every write () and close () in this
 *    process and every inbox frame advance (vibeos_proc_fd_changed ()), so
 *    new data ends the wait at once. The wait is capped by a backoff from
 *    1 ms to 250 ms, for a change that does not advance the word.
 * Entries with a negative fd are ignored, as POSIX requires: Emscripten
 * 7.0.1 reports POLLNVAL for them (pollOne () in libsyscall.js), and
 * g_spawn_sync () polls { stdout, -1 } when it captures only stdout, which
 * then never sleeps.
 * This definition replaces libc's poll.o at link time. */
#include "vibeos-proc.h"
#include "vibeos-kfd-internal.h"

#include <emscripten.h>
#include <emscripten/threading.h>
#include <errno.h>
#include <math.h>
#include <poll.h>
#include <time.h>

int __syscall_poll_nonblocking (struct pollfd *fds, nfds_t nfds);

static double
now_ms (void)
{
	struct timespec ts;

	clock_gettime (CLOCK_MONOTONIC, &ts);
	return ts.tv_sec * 1000.0 + ts.tv_nsec / 1e6;
}

/* probes without blocking; negative fds are skipped */
static int
probe (struct pollfd *fds, nfds_t nfds)
{
	struct pollfd live[64];
	nfds_t map[64];
	nfds_t n = 0, i;
	int res;

	for (i = 0; i < nfds; i++) {
		fds[i].revents = 0;
		if (fds[i].fd < 0)
			continue;
		if (n == 64)
			return __syscall_poll_nonblocking (fds, nfds);
		live[n] = fds[i];
		map[n++] = i;
	}
	if (n == nfds)
		return __syscall_poll_nonblocking (fds, nfds);
	res = __syscall_poll_nonblocking (live, n);
	for (i = 0; i < n; i++)
		fds[map[i]].revents = live[i].revents;
	return res;
}

int
poll (struct pollfd *fds, nfds_t nfds, int timeout)
{
	double deadline = timeout < 0 ? INFINITY : now_ms () + timeout;
	int main_thread = emscripten_is_main_runtime_thread ();
	unsigned signals = vibeos_proc_signal_count (0);
	double backoff = 1;
	int res;

	for (;;) {
		double left;
		uint32_t word = vibeos_proc_change_word ();

		res = probe (fds, nfds);
		if (res != 0 || timeout == 0)
			break;
		left = deadline - now_ms ();
		if (left <= 0)
			break;
		if (vibeos_proc_signal_count (0) != signals) {
			errno = EINTR;
			return -1;
		}
		if (main_thread) {
			vibeos_proc_idle_wait (left);
		} else {
			vibeos_proc_change_wait (word, backoff < left ? backoff : left);
			backoff = backoff * 2 < 250 ? backoff * 2 : 250;
		}
	}
	if (res < 0) {
		errno = -res;
		return -1;
	}
	return res;
}
