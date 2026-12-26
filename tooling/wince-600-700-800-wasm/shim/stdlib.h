#ifndef _VIBE_WINCE_STDLIB_H_
#define _VIBE_WINCE_STDLIB_H_

#include <corecrt.h>

int __cdecl abs(int x);
long __cdecl labs(long x);
div_t __cdecl div(int numer, int denom);
ldiv_t __cdecl ldiv(long numer, long denom);
unsigned int __cdecl _rotl(unsigned int value, int shift);
unsigned int __cdecl _rotr(unsigned int value, int shift);
unsigned __int64 __cdecl _rotl64(unsigned __int64 value, int shift);
unsigned __int64 __cdecl _rotr64(unsigned __int64 value, int shift);
unsigned short __cdecl _byteswap_ushort(unsigned short value);
unsigned long __cdecl _byteswap_ulong(unsigned long value);
unsigned __int64 __cdecl _byteswap_uint64(unsigned __int64 value);
void __cdecl _swab(char *src, char *dest, int nbytes);
void __cdecl qsort(void *base, size_t num, size_t width, int (__cdecl *compare)(const void *, const void *));
void __cdecl qsort_s(void *base, size_t num, size_t width, int (__cdecl *compare)(void *, const void *, const void *), void *context);
void * __cdecl bsearch(const void *key, const void *base, size_t num, size_t width, int (__cdecl *compare)(const void *, const void *));
void * __cdecl bsearch_s(const void *key, const void *base, size_t num, size_t width, int (__cdecl *compare)(void *, const void *, const void *), void *context);
long __cdecl strtol(const char *nptr, char **endptr, int base);
unsigned long __cdecl strtoul(const char *nptr, char **endptr, int base);
__int64 __cdecl _strtoi64(const char *nptr, char **endptr, int base);
unsigned __int64 __cdecl _strtoui64(const char *nptr, char **endptr, int base);
long __cdecl wcstol(const wchar_t *nptr, wchar_t **endptr, int base);
unsigned long __cdecl wcstoul(const wchar_t *nptr, wchar_t **endptr, int base);
__int64 __cdecl _wcstoi64(const wchar_t *nptr, wchar_t **endptr, int base);
unsigned __int64 __cdecl _wcstoui64(const wchar_t *nptr, wchar_t **endptr, int base);
int __cdecl _wchartodigit(wchar_t ch);
long long __cdecl llabs(long long x);
lldiv_t __cdecl lldiv(long long numer, long long denom);
long __cdecl atol(const char *nptr);
int __cdecl atoi(const char *nptr);
__int64 __cdecl _atoi64(const char *nptr);
long __cdecl _wtol(const wchar_t *nptr);
__int64 __cdecl _wtoll(const wchar_t *nptr);
__int64 __cdecl _wtoi64(const wchar_t *nptr);
char * __cdecl _itoa(int val, char *buf, int radix);
char * __cdecl _ltoa(long val, char *buf, int radix);
char * __cdecl _ultoa(unsigned long val, char *buf, int radix);
wchar_t * __cdecl _itow(int val, wchar_t *buf, int radix);
wchar_t * __cdecl _ltow(long val, wchar_t *buf, int radix);
wchar_t * __cdecl _ultow(unsigned long val, wchar_t *buf, int radix);
int __cdecl tolower(int c);
int __cdecl toupper(int c);
wchar_t __cdecl towlower(wchar_t c);
wchar_t __cdecl towupper(wchar_t c);

#endif
