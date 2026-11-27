/* Focused experiment only, not linked into any shipped factory.
 * Measure elapsed runnable intervals, not host CPU time. Shared slots
 * make an in-flight interval readable while its Worker is blocked in
 * a tight WASM loop and cannot dispatch a message.
 */
#include <emscripten/emscripten.h>
#include <emscripten/threading.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#include <math.h>

#define NSLOTS 8
struct sample {
	_Atomic uint64_t seq, total, start;
};
struct probe {
	_Atomic uint64_t phase;
	struct sample slots[NSLOTS];
};
static struct probe telemetry;
static _Atomic unsigned next_slot;
static _Thread_local struct sample *slot;
static _Thread_local unsigned depth;

extern _Atomic uint64_t vibeos_cpu_busy_us;
int probe_old_wait(volatile void *, uint32_t, double);

/* timeOrigin + now has the same epoch in all Worker realms. */
static uint64_t now_us(void)
{
	return (uint64_t)(EM_ASM_DOUBLE({
		return performance.timeOrigin + performance.now();
	}) * 1000);
}

static void change(int running)
{
	uint64_t now, start;
	if(!slot) return;
	now = now_us();
	atomic_fetch_add(&slot->seq, 1);
	start = atomic_load(&slot->start);
	if(start && now >= start)
		atomic_fetch_add(&slot->total, now - start);
	atomic_store(&slot->start, running ? now : 0);
	atomic_fetch_add(&slot->seq, 1);
}

static void enter(void)
{
	unsigned id = atomic_fetch_add(&next_slot, 1);
	if(id >= NSLOTS) abort();
	slot = &telemetry.slots[id];
	change(1);
}

static void leave(void *unused)
{
	(void)unused;
	change(0);
	slot = NULL;
}

int __wrap_emscripten_futex_wait(volatile void *addr, uint32_t val, double ms)
{
	int result;
	if(!depth++) change(0);
	result = probe_old_wait(addr, val, ms);
	if(!--depth) change(1);
	return result;
}

struct launch {
	void *(*entry)(void *);
	void *arg;
};

static void *tracked_entry(void *arg)
{
	struct launch launch = *(struct launch *)arg;
	void *result;
	free(arg);
	enter();
	pthread_cleanup_push(leave, NULL);
	result = launch.entry(launch.arg);
	pthread_cleanup_pop(1);
	return result;
}

int __real_pthread_create(pthread_t *, const pthread_attr_t *, void *(*)(void *), void *);
int __wrap_pthread_create(pthread_t *thread, const pthread_attr_t *attr, void *(*entry)(void *), void *arg)
{
	struct launch *launch = malloc(sizeof(*launch));
	int result;
	if(!launch) abort();
	*launch = (struct launch){entry, arg};
	result = __real_pthread_create(thread, attr, tracked_entry, launch);
	if(result) free(launch);
	return result;
}

static _Atomic uint32_t wait_word;
static void wait_ms(double ms)
{
	emscripten_futex_wait(&wait_word, 0, ms);
}

static void spin_ms(double ms)
{
	double end = emscripten_get_now() + ms;
	while(emscripten_get_now() < end) {}
}

static void *exercise(void *unused)
{
	(void)unused;
	atomic_store(&telemetry.phase, 1);
	wait_ms(1000);
	atomic_store(&telemetry.phase, 2);
	spin_ms(7000);
	atomic_store(&telemetry.phase, 3);
	wait_ms(7000);
	atomic_store(&telemetry.phase, 4);
	spin_ms(2000);
	atomic_store(&telemetry.phase, 5);
	return NULL;
}

int main(void)
{
	pthread_t child;
	printf("COUNTER_ABI ptr=%u slots=%u stride=%zu legacy=%u\n",
		(unsigned)(uintptr_t)&telemetry, NSLOTS, sizeof(struct sample),
		(unsigned)(uintptr_t)&vibeos_cpu_busy_us);
	fflush(stdout);
	if(pthread_create(&child, NULL, exercise, NULL)) return 1;
	if(pthread_join(child, NULL)) return 2;
	puts("COUNTER_ABI PASS");
	return 0;
}
