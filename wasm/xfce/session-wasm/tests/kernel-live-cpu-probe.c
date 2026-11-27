/* Exercise the actual optional runtime ABI, both direct and proxy main. */
#include <emscripten/emscripten.h>
#include <emscripten/threading.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

static _Atomic uint32_t phase, wait_word, child_ready;
static void sleep_ms(double ms) { emscripten_futex_wait(&wait_word,0,ms); }
static void spin_ms(double ms)
{
	double end=emscripten_get_now()+ms;
	while(emscripten_get_now()<end){}
}
static void *cancelled(void *unused)
{
	(void)unused;
	atomic_store(&child_ready,1);
	for(;;){
		sleep_ms(1000);
		pthread_testcancel();
	}
}
static void *short_worker(void *unused)
{
	(void)unused;
	spin_ms(2);
	return NULL;
}
int main(int argc,char **argv)
{
	(void)argc;
	(void)argv;
	pthread_t thread;
	void *value;
	printf("LIVE_PROBE phase=%u\n",(unsigned)(uintptr_t)&phase);
	fflush(stdout);
	atomic_store(&phase,1);
	sleep_ms(1000);
	atomic_store(&phase,2);
	spin_ms(7000);
	atomic_store(&phase,3);
	sleep_ms(7000);
	atomic_store(&phase,4);
	if(pthread_create(&thread,NULL,cancelled,NULL))return 1;
	while(!atomic_load(&child_ready))sleep_ms(10);
	if(pthread_cancel(thread)||pthread_join(thread,&value)||value!=PTHREAD_CANCELED)return 2;
	/* More creations than ABI slots prove reuse, not lifetime allocation. */
	atomic_store(&phase,5);
	for(unsigned i=0;i<140;i++){
		if(pthread_create(&thread,NULL,short_worker,NULL)||pthread_join(thread,NULL))return 3;
	}
	atomic_store(&phase,6);
	sleep_ms(2000);
	puts("LIVE_PROBE PASS");
	return 0;
}
