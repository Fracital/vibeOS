/* vfork () for wasm32 processes of the vibeOS runtime (vibeos-proc.h).
 *
 * vfork () returns twice: 0 in the child, which then runs on the caller's
 * stack, and the child's pid in the parent once the child called execve ()
 * or _exit (). A wasm function cannot return twice, so vfork () is a
 * setjmp () in the caller's own frame: vibeos_vfork_enter () reserves the
 * child (pid, descriptors, signal state) and returns its jump buffer; the
 * child's execve () or _exit () jumps back to it, and the parent continues
 * with the pid. This is the setjmp ()/longjmp () pair the C library would
 * use for vfork () on a machine without fork (), and it gives the vfork ()
 * contract of POSIX.1-2001: the child may only assign the result, call
 * execve () or _exit () and the async-signal-safe calls that set up its
 * descriptors, signals, session and process group.
 *
 * Include this header after <unistd.h> (it includes it), for example with
 * -include. It defines vfork () as a function-like macro, so unistd.h's
 * declaration is left alone. A build that wants fork () semantics must not
 * use it: fork () itself still fails with ENOSYS. */
#ifndef VIBEOS_VFORK_H
#define VIBEOS_VFORK_H
/* force-included into a whole build, so assembler sources skip it */
#ifndef __ASSEMBLER__

#include <unistd.h>
#include <setjmp.h>
#include "vibeos-proc.h"

#define vibeos_vfork()                                                  \
	(__extension__ ({                                               \
		pid_t vibeos_vfork_pid__;                               \
		jmp_buf *vibeos_vfork_jb__ = vibeos_vfork_enter ();     \
		if (vibeos_vfork_jb__ == NULL)                          \
			vibeos_vfork_pid__ = -1;                        \
		else if (setjmp (*vibeos_vfork_jb__) == 0)              \
			vibeos_vfork_pid__ = vibeos_vfork_child ();     \
		else                                                    \
			vibeos_vfork_pid__ = vibeos_vfork_parent ();    \
		vibeos_vfork_pid__;                                     \
	}))

#ifndef VIBEOS_VFORK_NO_MACRO
#undef vfork
#define vfork() vibeos_vfork ()
#endif

#endif /* __ASSEMBLER__ */
#endif
