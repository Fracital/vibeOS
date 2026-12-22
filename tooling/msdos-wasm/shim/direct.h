#ifndef _MSDOS_SHIM_DIRECT_H
#define _MSDOS_SHIM_DIRECT_H
char *getcwd(char *buf, int size);
int chdir(const char *path);
int mkdir(const char *path);
int rmdir(const char *path);
int chdrive(int drive);
int getdrive(void);
#endif
