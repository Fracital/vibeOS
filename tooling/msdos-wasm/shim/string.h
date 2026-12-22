#ifndef _MSDOS_SHIM_STRING_H
#define _MSDOS_SHIM_STRING_H

#include "msdos_preinc.h"

size_t strlen(const char *s);
char *strcpy(char *dst, const char *src);
char *strncpy(char *dst, const char *src, size_t n);
char *strcat(char *dst, const char *src);
char *strncat(char *dst, const char *src, size_t n);
int strcmp(const char *a, const char *b);
int strncmp(const char *a, const char *b, size_t n);
int strcmpi(const char *a, const char *b);
int stricmp(const char *a, const char *b);
int strnicmp(const char *a, const char *b, size_t n);
char *strchr(const char *s, int c);
char *strrchr(const char *s, int c);
char *strstr(const char *haystack, const char *needle);
char *strtok(char *str, const char *delim);
size_t strspn(const char *s, const char *accept);
size_t strcspn(const char *s, const char *reject);
char *strpbrk(const char *s, const char *accept);
char *strupr(char *s);
char *strlwr(char *s);
char *strrev(char *s);
char *strdup(const char *s);
char *strerror(int errnum);
void *memcpy(void *dst, const void *src, size_t n);
void *memmove(void *dst, const void *src, size_t n);
void *memset(void *dst, int c, size_t n);
int memcmp(const void *a, const void *b, size_t n);
void *memchr(const void *s, int c, size_t n);
void *memccpy(void *dst, const void *src, int c, size_t n);
int memicmp(const void *a, const void *b, size_t n);

#endif
