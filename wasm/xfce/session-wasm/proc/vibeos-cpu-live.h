#ifndef VIBEOS_CPU_LIVE_H
#define VIBEOS_CPU_LIVE_H
#include <stdint.h>

/* ABI v1, all words are 64-bit atomics. One header word (lost coverage),
 * then slots of seq/total/start/claim. Total survives thread slot reuse. */
#define VIBEOS_CPU_SLOTS 128
#define VIBEOS_CPU_STRIDE 4
extern int vibeos_cpu_live_enabled __attribute__((weak));
void vibeos_cpu_live_enable(void) __attribute__((weak));
void *vibeos_cpu_live_address(void) __attribute__((weak));
void vibeos_cpu_live_pause(void) __attribute__((weak));
void vibeos_cpu_live_resume(void) __attribute__((weak));
#endif
