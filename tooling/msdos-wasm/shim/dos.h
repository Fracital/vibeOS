#ifndef _MSDOS_SHIM_DOS_H
#define _MSDOS_SHIM_DOS_H

#include "msdos_preinc.h"

struct WORDREGS {
    unsigned short ax;
    unsigned short bx;
    unsigned short cx;
    unsigned short dx;
    unsigned short si;
    unsigned short di;
    unsigned short cflag;
    unsigned short flags;
};

struct BYTEREGS {
    unsigned char al, ah;
    unsigned char bl, bh;
    unsigned char cl, ch;
    unsigned char dl, dh;
};

union REGS {
    struct WORDREGS x;
    struct BYTEREGS h;
};

struct SREGS {
    unsigned short es;
    unsigned short cs;
    unsigned short ss;
    unsigned short ds;
};

struct find_t {
    char reserved[21];
    char attrib;
    unsigned short wr_time;
    unsigned short wr_date;
    long size;
    char name[13];
};

struct diskfree_t {
    unsigned short total_clusters;
    unsigned short avail_clusters;
    unsigned short sectors_per_cluster;
    unsigned short bytes_per_sector;
};

struct dosdate_t {
    unsigned char day;
    unsigned char month;
    unsigned short year;
    unsigned char dayofweek;
};

struct dostime_t {
    unsigned char hour;
    unsigned char minute;
    unsigned char second;
    unsigned char hsecond;
};

#define _A_NORMAL 0x00
#define _A_RDONLY 0x01
#define _A_HIDDEN 0x02
#define _A_SYSTEM 0x04
#define _A_VOLID  0x08
#define _A_SUBDIR 0x10
#define _A_ARCH   0x20

#define FA_NORMAL _A_NORMAL
#define FA_RDONLY _A_RDONLY
#define FA_HIDDEN _A_HIDDEN
#define FA_SYSTEM _A_SYSTEM
#define FA_LABEL  _A_VOLID
#define FA_DIREC  _A_SUBDIR
#define FA_ARCH   _A_ARCH

#define FP_SEG(fp) (*((unsigned short *)&(fp) + 1))
#define FP_OFF(fp) (*((unsigned short *)&(fp)))
#define MK_FP(seg, off) ((void *)((((unsigned long)(seg)) << 16) | ((unsigned long)(off) & 0xFFFFu)))

#define SEEK_SET 0
#define SEEK_CUR 1
#define SEEK_END 2

extern int _doserrno;
extern unsigned char _osmajor;
extern unsigned char _osminor;

int intdos(union REGS *inregs, union REGS *outregs);
int intdosx(union REGS *inregs, union REGS *outregs, struct SREGS *segregs);
int int86(int intno, union REGS *inregs, union REGS *outregs);
int int86x(int intno, union REGS *inregs, union REGS *outregs, struct SREGS *segregs);
int bdos(int dosfn, unsigned int dxarg, unsigned int alarg);
void segread(struct SREGS *segregs);
void movedata(unsigned srcseg, unsigned srcoff, unsigned dstseg, unsigned dstoff, unsigned int nbytes);

unsigned _dos_findfirst(const char *path, unsigned attr, struct find_t *fileinfo);
unsigned _dos_findnext(struct find_t *fileinfo);
unsigned _dos_getfileattr(const char *path, unsigned *attr);
unsigned _dos_setfileattr(const char *path, unsigned attr);
unsigned _dos_getdiskfree(unsigned drive, struct diskfree_t *diskspace);
void _dos_getdrive(unsigned *drive);
void _dos_setdrive(unsigned drive, unsigned *drives);
unsigned _dos_getdate(struct dosdate_t *date);
unsigned _dos_gettime(struct dostime_t *time);
unsigned _dos_allocmem(unsigned size, unsigned *seg);
unsigned _dos_freemem(unsigned seg);

int inp(unsigned port);
int outp(unsigned port, int value);
unsigned inpw(unsigned port);
unsigned outpw(unsigned port, unsigned value);
void _enable(void);
void _disable(void);
void sleep(unsigned seconds);

#endif
