/* Internal interfaces between vibeos-proc.c, vibeos-kfd.c, vibeos-kpipe.c,
 * vibeos-proc-poll.c and vibeos-kfd.js. Not for programs. */
#ifndef VIBEOS_KFD_INTERNAL_H
#define VIBEOS_KFD_INTERNAL_H

#include <stdint.h>
#include <sys/types.h>

/* endpoint kinds, shared with vibeos-kfd.js and www/proc-kernel.mjs */
enum {
	VIBEOS_KFD_PTM = 1,	/* pty master */
	VIBEOS_KFD_PTS = 2,	/* pty slave */
	VIBEOS_KFD_PIPE_R = 3,	/* pipe read end */
	VIBEOS_KFD_PIPE_W = 4,	/* pipe write end */
};

/* vibeos-proc.c */
uint32_t vibeos_proc_change_word (void);
void vibeos_proc_change_wait (uint32_t word, double ms);
void vibeos_proc_fd_changed (void);
pid_t vibeos_proc_self (void);
pid_t vibeos_proc_pgid (void);
int vibeos_proc_active (void);
int vibeos_proc_child_add (pid_t pid, pid_t pgid);
void vibeos_proc_catching_signals (void);
pid_t __syscall_getpgid (pid_t pid);

/* vibeos-kfd.c */
void vibeos_kfd_setup (void);
void vibeos_kfd_state (int id, int mask);
int vibeos_kfd_new_fd (int id, int kind, int flags);
int vibeos_vfork_active (void);
pid_t vibeos_vfork_pid (void);
void vibeos_vfork_exit (int status) __attribute__ ((noreturn));
/* the process a kernel request acts for: the vfork () child running on
 * this thread, or 0 for this process */
pid_t vibeos_proc_as (void);

/* vibeos-kfd.js (run on the module's main runtime thread) */
void vibeos_kfd_js_setup (void);
int vibeos_kfd_js_id (int fd, int *info);
int vibeos_kfd_js_create (int id, int kind, int flags, int index);
int vibeos_kfd_js_cloexec (int fd, int set);
int vibeos_kfd_js_snapshot (int *out, int max);
int vibeos_kfd_js_path (int fd, char *buf, int cap, double *pos, int *flags, int *kh);
int vibeos_kfs_call (int op, int a, int b, const void *in, int in_len, void *out, int out_cap, int *out_len);

#endif
