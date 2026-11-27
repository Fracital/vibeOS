/* Optional guest runnable elapsed-time accounting. The browser does not
 * expose physical CPU time. The kernel reads completed and active intervals
 * from shared WASM memory without messaging a busy Worker.
 * Linked with --wrap=pthread_create; direct main is bracketed by the
 * pinned Emscripten loader receiveInstance seam in proc-worker.js. */
#include "vibeos-cpu-live.h"
#include <emscripten/emscripten.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>

struct cpu_slot {
	_Atomic uint64_t seq, total, start, claim;
};
static struct {
	_Atomic uint64_t lost;
	struct cpu_slot slots[VIBEOS_CPU_SLOTS];
} telemetry;
_Static_assert(sizeof(struct cpu_slot)==32, "CPU telemetry ABI");
int vibeos_cpu_live_enabled;
static _Thread_local struct cpu_slot *slot;
static _Thread_local unsigned pause_depth;

void vibeos_cpu_live_enable(void) { vibeos_cpu_live_enabled=1; }
void *vibeos_cpu_live_address(void) { return &telemetry; }

static uint64_t now_us(void)
{
	return (uint64_t)(EM_ASM_DOUBLE({
		return performance.timeOrigin + performance.now();
	})*1000);
}

static void change(int running)
{
	uint64_t now, start;
	if(!slot)return;
	now=now_us();
	atomic_fetch_add(&slot->seq,1);
	start=atomic_load(&slot->start);
	if(start && now>=start)atomic_fetch_add(&slot->total,now-start);
	atomic_store(&slot->start,running?now:0);
	atomic_fetch_add(&slot->seq,1);
}

static int enter(void)
{
	if(slot)return 0;
	for(unsigned i=0;i<VIBEOS_CPU_SLOTS;i++){
		uint64_t free_slot=0;
		if(atomic_compare_exchange_strong(&telemetry.slots[i].claim,&free_slot,1)){
			slot=&telemetry.slots[i];
			pause_depth=0;
			change(1);
			return 1;
		}
	}
	/* Never report full coverage if a thread could not be measured. */
	atomic_store(&telemetry.lost,1);
	return 0;
}

static void leave(void *unused)
{
	(void)unused;
	if(!slot)return;
	change(0);
	atomic_store(&slot->claim,0);
	slot=NULL;
	pause_depth=0;
}

void vibeos_cpu_live_pause(void)
{
	if(slot && !pause_depth++)change(0);
}
void vibeos_cpu_live_resume(void)
{
	if(slot && pause_depth && !--pause_depth)change(1);
}

struct launch {
	void *(*entry)(void *);
	void *arg;
};
static void *tracked_entry(void *arg)
{
	struct launch launch=*(struct launch*)arg;
	void *result;
	free(arg);
	enter();
	pthread_cleanup_push(leave,NULL);
	result=launch.entry(launch.arg);
	pthread_cleanup_pop(1);
	return result;
}

int __real_pthread_create(pthread_t *,const pthread_attr_t *,void *(*)(void *),void *);
int __wrap_pthread_create(pthread_t *thread,const pthread_attr_t *attr,void *(*entry)(void *),void *arg)
{
	if(!vibeos_cpu_live_enabled)return __real_pthread_create(thread,attr,entry,arg);
	struct launch *launch=malloc(sizeof(*launch));
	if(!launch){
		/* preserve libc's behavior, but mark the missed coverage */
		atomic_store(&telemetry.lost,1);
		return __real_pthread_create(thread,attr,entry,arg);
	}
	*launch=(struct launch){entry,arg};
	int result=__real_pthread_create(thread,attr,tracked_entry,launch);
	if(result)free(launch);
	return result;
}

/* Emscripten exports __main_argc_argv directly to JS. A linker wrap of
 * main does not intercept that export. The process Worker brackets the
 * actual direct-main call with these two optional exports; proxy-main
 * already enters through the pthread trampoline. */
EMSCRIPTEN_KEEPALIVE int vibeos_cpu_live_main_enter(void)
{
	return vibeos_cpu_live_enabled?enter():0;
}
EMSCRIPTEN_KEEPALIVE void vibeos_cpu_live_main_leave(int owner)
{
	if(owner)leave(NULL);
}
