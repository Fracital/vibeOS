/* vibeOS: ftw () for wasm32. Emscripten's libc has musl's nftw () but leaves
 * out musl's misc/ftw.c, and Docklike (AppInfos.cpp) walks the application
 * directories with ftw (). As in musl, ftw () is nftw () with FTW_PHYS;
 * the callback is called through a trampoline with its own three
 * arguments instead of through a cast function pointer, which a wasm
 * call_indirect would trap on.
 *
 * Copyright (C) 2026 vibeOS contributors. BSD-3-Clause (LICENSE.md). */

#define _XOPEN_SOURCE 700
#include <ftw.h>

static _Thread_local int (*ftw_callback) (const char *, const struct stat *, int);

static int
ftw_trampoline (const char *path, const struct stat *st, int type, struct FTW *ftw)
{
	(void) ftw;
	return ftw_callback (path, st, type);
}

int
ftw (const char *path, int (*fn) (const char *, const struct stat *, int), int fd_limit)
{
	int (*outer) (const char *, const struct stat *, int) = ftw_callback;
	int result;

	/* a callback may call ftw () again */
	ftw_callback = fn;
	result = nftw (path, ftw_trampoline, fd_limit, FTW_PHYS);
	ftw_callback = outer;
	return result;
}
