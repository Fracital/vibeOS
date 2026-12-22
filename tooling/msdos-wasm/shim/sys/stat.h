#ifndef _MSDOS_SHIM_SYS_STAT_H
#define _MSDOS_SHIM_SYS_STAT_H
#include "sys/types.h"
#define S_IREAD  0400
#define S_IWRITE 0200
#define S_IEXEC  0100
#define S_IFREG  0100000
#define S_IFDIR  0040000
struct stat {
    dev_t st_dev;
    ino_t st_ino;
    unsigned short st_mode;
    short st_nlink;
    short st_uid;
    short st_gid;
    dev_t st_rdev;
    off_t st_size;
    time_t st_atime;
    time_t st_mtime;
    time_t st_ctime;
};
int stat(const char *path, struct stat *buf);
int fstat(int fd, struct stat *buf);
#endif
