#ifndef _MSDOS_SHIM_CONIO_H
#define _MSDOS_SHIM_CONIO_H
int kbhit(void);
int getch(void);
int getche(void);
int putch(int c);
int ungetch(int c);
int cputs(const char *s);
char *cgets(char *buf);
int cprintf(const char *fmt, ...);
int inp(unsigned port);
int outp(unsigned port, int value);
unsigned inpw(unsigned port);
unsigned outpw(unsigned port, unsigned value);
#endif
