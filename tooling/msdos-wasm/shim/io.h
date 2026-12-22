#ifndef _MSDOS_SHIM_IO_H
#define _MSDOS_SHIM_IO_H
#include "msdos_preinc.h"
int open(const char *path, int oflag, ...);
int close(int fd);
int read(int fd, void *buf, unsigned int count);
int write(int fd, const void *buf, unsigned int count);
long lseek(int fd, long offset, int whence);
int isatty(int fd);
int access(const char *path, int mode);
int unlink(const char *path);
int chmod(const char *path, int pmode);
long filelength(int fd);
int dup(int fd);
int dup2(int fd1, int fd2);
#endif
