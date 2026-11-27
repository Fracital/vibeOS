/* vibeOS process runtime: the CPU time of a process.
 *
 * A browser has no clock of the CPU time a Worker used. Every thread of a
 * process blocks in emscripten_futex_wait () (musl's __wait () under
 * pthread mutexes and condition variables, poll (), the kernel replies of
 * vibeos-proc.c), so the time a thread spends outside it is the time it ran.
 * This wrap adds each such stretch, in microseconds, to
 * vibeos_cpu_busy_us (vibeos-proc.c), which the kernel reads from the
 * process's memory for utime in /proc/PID/stat and the cpu line of
 * /proc/stat (kernel-proc.mjs). A thread's time before its first wait is
 * not counted.
 *
 * The runtime thread (the Worker's own thread; main () runs on a pthread
 * under -sPROXY_TO_PTHREAD) is not counted either: between proxied calls it
 * idles in the browser's event loop, not in a futex wait, so the stretch
 * before its next wait was mostly idle time. Counting it made a process
 * that sat idle for 30 s show 30 s of CPU at once (xfce4-taskmanager showed
 * 305%).
 *
 * Linked with -Wl,--wrap=emscripten_futex_wait (build-vibeos-session-wasm.sh
 * puts this object and that wrap in every link of the session). */
#include "vibeos-cpu-live.h"
#include <stdatomic.h>
#include <stdint.h>
#include <emscripten/emscripten.h>
#include <emscripten/threading.h>

extern _Atomic uint64_t vibeos_cpu_busy_us;

int __real_emscripten_futex_wait (volatile void *addr, uint32_t val, double max_wait_ms);

/* when this thread last came back from a wait (performance.now () ms);
 * 0 before its first wait */
static _Thread_local double resumed;

static int
legacy_wait (volatile void *addr, uint32_t val, double max_wait_ms)
{
	double now;
	int ret;

	if (emscripten_is_main_runtime_thread ())
		return __real_emscripten_futex_wait (addr, val, max_wait_ms);
	now = emscripten_get_now ();
	if (resumed > 0 && now > resumed)
		atomic_fetch_add_explicit (&vibeos_cpu_busy_us, (uint64_t) ((now - resumed) * 1000.0), memory_order_relaxed);
	ret = __real_emscripten_futex_wait (addr, val, max_wait_ms);
	resumed = emscripten_get_now ();
	return ret;
}

/* Keep the original counter (including its main-runtime exclusion) for
 * default-off compatibility. Only the explicit new ABI pauses/resumes
 * the in-flight slots, including a non-proxy main. */
int
__wrap_emscripten_futex_wait (volatile void *addr, uint32_t val, double max_wait_ms)
{
	if (!(&vibeos_cpu_live_enabled && vibeos_cpu_live_enabled))
		return legacy_wait (addr, val, max_wait_ms);
	vibeos_cpu_live_pause ();
	int ret = legacy_wait (addr, val, max_wait_ms);
	vibeos_cpu_live_resume ();
	return ret;
}
