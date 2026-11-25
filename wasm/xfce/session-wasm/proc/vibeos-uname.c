/* vibeOS process runtime: uname () from the kernel (VIBEOS_K_UNAME).
 *
 * Emscripten's uname () is a JS function that reports "Emscripten" and a
 * fixed version, the same in every browser. Programs that print the system
 * (fastfetch's Kernel line, uname -a) get the values the vibeOS kernel
 * reports everywhere instead: the ones dsh's uname prints
 * (src/dom/processTools.ts) and proc-kernel.mjs keeps in this.uname.
 * Defining uname () here keeps libc's uname.o (and its JS syscall) out of
 * the link. */
#define _GNU_SOURCE
#include "vibeos-proc.h"

#include <errno.h>
#include <string.h>
#include <sys/utsname.h>

int
uname (struct utsname *uts)
{
	char buf[6 * sizeof uts->sysname];
	char *fields[] = { uts->sysname, uts->nodename, uts->release, uts->version, uts->machine, uts->domainname };
	int len = 0, r, i;
	const char *p, *end;

	if (uts == NULL) {
		errno = EFAULT;
		return -1;
	}
	memset (uts, 0, sizeof *uts);
	r = vibeos_k_call (VIBEOS_K_UNAME, 0, 0, 0, 0, NULL, 0, buf, sizeof buf, &len, 0);
	if (r < 0) {
		errno = -r;
		return -1;
	}
	p = buf;
	end = buf + len;
	for (i = 0; i < 5 && p < end; i++) {
		size_t n = strnlen (p, end - p);

		memcpy (fields[i], p, n < sizeof uts->sysname - 1 ? n : sizeof uts->sysname - 1);
		p += n + 1;
	}
	memcpy (uts->domainname, "(none)", 7);
	return 0;
}
