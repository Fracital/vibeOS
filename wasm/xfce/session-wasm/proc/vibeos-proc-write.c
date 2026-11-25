/* vibeOS process runtime: write () and writev () wake the threads that
 * wait in poll () (vibeos_proc_fd_changed (), vibeos-proc.c), so a reader
 * on another thread sees new bytes at once instead of after its poll
 * backoff. Linked with -Wl,--wrap=write -Wl,--wrap=writev by the session
 * build (wasm/xfce/vibeos-session-wasm/build-vibeos-session-wasm.sh). */
#include <sys/types.h>
#include <sys/uio.h>

#include "vibeos-kfd-internal.h"

ssize_t __real_write (int fd, const void *buf, size_t len);
ssize_t __real_writev (int fd, const struct iovec *iov, int iovcnt);

ssize_t
__wrap_write (int fd, const void *buf, size_t len)
{
	ssize_t res = __real_write (fd, buf, len);

	if (res > 0)
		vibeos_proc_fd_changed ();
	return res;
}

ssize_t
__wrap_writev (int fd, const struct iovec *iov, int iovcnt)
{
	ssize_t res = __real_writev (fd, iov, iovcnt);

	if (res > 0)
		vibeos_proc_fd_changed ();
	return res;
}
