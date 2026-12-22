#ifndef _MSDOS_SHIM_PROCESS_H
#define _MSDOS_SHIM_PROCESS_H
#define P_WAIT 0
#define P_NOWAIT 1
#define P_OVERLAY 2
void exit(int status);
void _exit(int status);
void abort(void);
int system(const char *cmd);
int spawnl(int mode, const char *path, const char *arg0, ...);
int spawnlp(int mode, const char *path, const char *arg0, ...);
int spawnv(int mode, const char *path, char *const argv[]);
int spawnvp(int mode, const char *path, char *const argv[]);
#endif
