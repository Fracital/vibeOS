#ifndef MSDOS_WASM_PREINC_H
#define MSDOS_WASM_PREINC_H

#ifndef far
#define far
#endif
#ifndef near
#define near
#endif
#ifndef huge
#define huge
#endif
#ifndef pascal
#define pascal
#endif
#ifndef cdecl
#define cdecl
#endif
#ifndef _far
#define _far
#endif
#ifndef _near
#define _near
#endif
#ifndef _huge
#define _huge
#endif
#ifndef _pascal
#define _pascal
#endif
#ifndef _cdecl
#define _cdecl
#endif
#ifndef interrupt
#define interrupt
#endif
#ifndef _loadds
#define _loadds
#endif
#ifndef _saveregs
#define _saveregs
#endif
#ifndef _fastcall
#define _fastcall
#endif

#ifndef TRUE
#define TRUE 1
#endif
#ifndef FALSE
#define FALSE 0
#endif

#ifndef NULL
#define NULL ((void *)0)
#endif

/* Ensure MS-DOS K&R headers can use standard size/pointer types. */
typedef unsigned int size_t;
typedef int ptrdiff_t;

#endif
