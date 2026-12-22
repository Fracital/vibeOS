#ifndef _MSDOS_SHIM_STDDEF_H
#define _MSDOS_SHIM_STDDEF_H
#include "msdos_preinc.h"
#define offsetof(t, m) __builtin_offsetof(t, m)
#endif
