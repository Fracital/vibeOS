#ifndef _MSDOS_SHIM_MALLOC_H
#define _MSDOS_SHIM_MALLOC_H
#include "stdlib.h"
#define _fmalloc malloc
#define _ffree free
#define _fcalloc calloc
#define _frealloc realloc
#define farmalloc malloc
#define farfree free
#define halloc(n, s) calloc((n), (s))
#define hfree free
#endif
