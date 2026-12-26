#ifndef _VIBE_WINCE_MTDLL_H_
#define _VIBE_WINCE_MTDLL_H_

#include <corecrt.h>

#ifndef _mlock
#define _mlock(l) ((void)0)
#endif
#ifndef _munlock
#define _munlock(l) ((void)0)
#endif
#ifndef _lock
#define _lock(l) ((void)0)
#endif
#ifndef _unlock
#define _unlock(l) ((void)0)
#endif

#endif
