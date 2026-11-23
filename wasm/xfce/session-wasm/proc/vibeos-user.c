/* vibeOS process runtime: the user and group every native process runs as.
 *
 * Emscripten 7.0.1 answers getuid (), geteuid (), getgid () and getegid ()
 * from JavaScript (src/lib/libsyscall_shared.js: 0 in a browser) and
 * getresuid (), getresgid () and getgroups () from weak C stubs that also
 * say 0 (system/lib/libc/emscripten_syscall_stubs.c), so every program ran
 * as root: Thunar and Mousepad showed "you are using the root account" and
 * GLib looked up user 0. This file defines those syscalls (musl's
 * getuid () and the others call them) for the regular user of
 * session-wasm/rootfs/etc/passwd and /etc/group:
 *
 *   xfce:x:1000:1000:vibeOS User:/home/xfce:/bin/sh
 *
 * A wasm definition takes the place of the JavaScript library function
 * (Emscripten imports only what the module leaves undefined) and a strong
 * one replaces the weak stub, so no link flag is needed: every vibeOS
 * program links this object (docs/XFCE_SESSION_WASM.md, "User and group").
 * There is no setuid: the set*id () syscalls keep their stubs. */
#include <errno.h>
#include <sys/types.h>

#define VIBEOS_UID 1000
#define VIBEOS_GID 1000

uid_t
__syscall_getuid32 (void)
{
	return VIBEOS_UID;
}

uid_t
__syscall_geteuid32 (void)
{
	return VIBEOS_UID;
}

gid_t
__syscall_getgid32 (void)
{
	return VIBEOS_GID;
}

gid_t
__syscall_getegid32 (void)
{
	return VIBEOS_GID;
}

int
__syscall_getresuid32 (uid_t *ruid, uid_t *euid, uid_t *suid)
{
	*ruid = *euid = *suid = VIBEOS_UID;
	return 0;
}

int
__syscall_getresgid32 (gid_t *rgid, gid_t *egid, gid_t *sgid)
{
	*rgid = *egid = *sgid = VIBEOS_GID;
	return 0;
}

/* getgroups (): the process belongs to one group, its gid. The stub is weak
 * and answers EINVAL to getgroups (0, NULL), the POSIX query for the number
 * of groups, which libxfce4util's kiosk takes as a broken setup and then
 * denies every kiosk capability */
int
__syscall_getgroups32 (int count, gid_t list[])
{
	if (count == 0)
		return 1;
	if (count < 0)
		return -EINVAL;
	list[0] = VIBEOS_GID;
	return 1;
}
