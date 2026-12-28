/*
 * NT 5.1 (Windows XP) msvcrt.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/crts/:
 *   - crtw32/misc/ctype.c, crtw32/h/ctype.h: _ctype table flags, __pctype_func
 *   - crtw32/convert/_ctype.c:               isalpha, isupper, islower, isdigit,
 *                                            isxdigit, isspace, ispunct, isalnum,
 *                                            isprint, isgraph, iscntrl, __isascii,
 *                                            __toascii, __iscsym, __iscsymf
 *   - crtw32/convert/tolower.c, toupper.c:   tolower, toupper, _tolower, _toupper
 *   - crtw32/misc/abs.c, labs.c:             abs, _abs64, labs
 *   - crtw32/misc/div.c, ldiv.c:             div, ldiv
 *   - crtw32/misc/rand.c:                    srand, rand
 *   - crtw32/misc/rotl.c, rotr.c:            _rotl, _lrotl, _rotl64,
 *                                            _rotr, _lrotr, _rotr64
 *   - crtw32/convert/swab.c:                 _swab
 *   - crtw32/convert/atox.c:                 atoi, atol, _atoi64
 *   - crtw32/convert/strtol.c:               strtol, strtoul
 *   - crtw32/convert/xtoa.c:                 _itoa, _ltoa, _ultoa, _i64toa, _ui64toa
 *   - crtw32/string/mem*.c:                  memcpy, memmove, memset, memcmp,
 *                                            memchr, _memccpy, _memicmp
 *   - crtw32/string/str*.c:                  strlen, strcpy, strncpy, strcat,
 *                                            strncat, strcmp, strncmp, _stricmp,
 *                                            _strcmpi, _strnicmp, strchr, strrchr,
 *                                            strstr, strcspn, strspn, strpbrk,
 *                                            strtok, _strrev, _strset, _strnset,
 *                                            _strlwr, _strupr
 *   - crtw32/string/wcs*.c:                  wcslen, wcscpy, wcsncpy, wcscat,
 *                                            wcsncat, wcscmp, wcsncmp, wcschr,
 *                                            wcsrchr, wcsstr
 *   - crtw32/misc/bsearch.c, qsort.c, lfind.c: bsearch, qsort, _lfind
 *
 * Export names verified against base/crts/libw32/msvcrt.src.
 * Zero imports, plain ASCII only.
 */

#include <stdint.h>
#include <stddef.h>
#include <limits.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint16_t wchar_t_nt;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ============================================================================
 * 1. errno (crtw32/dos/dosmap.c / crtw32/h/errno.h)
 * ============================================================================ */

#define ERANGE 34

static int g_errno = 0;

WASM_EXPORT int *_errno(void)
{
    return &g_errno;
}

/* ============================================================================
 * 2. Character classification (crtw32/h/ctype.h, crtw32/misc/ctype.c,
 *    crtw32/convert/_ctype.c)
 * ============================================================================ */

#define _UPPER   0x0001u
#define _LOWER   0x0002u
#define _DIGIT   0x0004u
#define _SPACE   0x0008u
#define _PUNCT   0x0010u
#define _CONTROL 0x0020u
#define _BLANK   0x0040u
#define _HEX     0x0080u
#define _ALPHA   (0x0100u | _UPPER | _LOWER)

/* Matches _ctype[] in base/crts/crtw32/misc/ctype.c (offset +1 for EOF = -1). */
static const unsigned short g_ctype[257] = {
    0,                              /* -1 EOF   */
    _CONTROL,                       /* 00 (NUL) */
    _CONTROL,                       /* 01 (SOH) */
    _CONTROL,                       /* 02 (STX) */
    _CONTROL,                       /* 03 (ETX) */
    _CONTROL,                       /* 04 (EOT) */
    _CONTROL,                       /* 05 (ENQ) */
    _CONTROL,                       /* 06 (ACK) */
    _CONTROL,                       /* 07 (BEL) */
    _CONTROL,                       /* 08 (BS)  */
    _SPACE | _CONTROL | _BLANK,     /* 09 (HT)  */
    _SPACE | _CONTROL,              /* 0A (LF)  */
    _SPACE | _CONTROL,              /* 0B (VT)  */
    _SPACE | _CONTROL,              /* 0C (FF)  */
    _SPACE | _CONTROL,              /* 0D (CR)  */
    _CONTROL,                       /* 0E (SI)  */
    _CONTROL,                       /* 0F (SO)  */
    _CONTROL,                       /* 10 (DLE) */
    _CONTROL,                       /* 11 (DC1) */
    _CONTROL,                       /* 12 (DC2) */
    _CONTROL,                       /* 13 (DC3) */
    _CONTROL,                       /* 14 (DC4) */
    _CONTROL,                       /* 15 (NAK) */
    _CONTROL,                       /* 16 (SYN) */
    _CONTROL,                       /* 17 (ETB) */
    _CONTROL,                       /* 18 (CAN) */
    _CONTROL,                       /* 19 (EM)  */
    _CONTROL,                       /* 1A (SUB) */
    _CONTROL,                       /* 1B (ESC) */
    _CONTROL,                       /* 1C (FS)  */
    _CONTROL,                       /* 1D (GS)  */
    _CONTROL,                       /* 1E (RS)  */
    _CONTROL,                       /* 1F (US)  */
    _SPACE | _BLANK,                /* 20 SPACE */
    _PUNCT,                         /* 21 !     */
    _PUNCT,                         /* 22 "     */
    _PUNCT,                         /* 23 #     */
    _PUNCT,                         /* 24 $     */
    _PUNCT,                         /* 25 %     */
    _PUNCT,                         /* 26 &     */
    _PUNCT,                         /* 27 '     */
    _PUNCT,                         /* 28 (     */
    _PUNCT,                         /* 29 )     */
    _PUNCT,                         /* 2A *     */
    _PUNCT,                         /* 2B +     */
    _PUNCT,                         /* 2C ,     */
    _PUNCT,                         /* 2D -     */
    _PUNCT,                         /* 2E .     */
    _PUNCT,                         /* 2F /     */
    _DIGIT | _HEX,                  /* 30 0     */
    _DIGIT | _HEX,                  /* 31 1     */
    _DIGIT | _HEX,                  /* 32 2     */
    _DIGIT | _HEX,                  /* 33 3     */
    _DIGIT | _HEX,                  /* 34 4     */
    _DIGIT | _HEX,                  /* 35 5     */
    _DIGIT | _HEX,                  /* 36 6     */
    _DIGIT | _HEX,                  /* 37 7     */
    _DIGIT | _HEX,                  /* 38 8     */
    _DIGIT | _HEX,                  /* 39 9     */
    _PUNCT,                         /* 3A :     */
    _PUNCT,                         /* 3B ;     */
    _PUNCT,                         /* 3C <     */
    _PUNCT,                         /* 3D =     */
    _PUNCT,                         /* 3E >     */
    _PUNCT,                         /* 3F ?     */
    _PUNCT,                         /* 40 @     */
    _UPPER | _HEX,                  /* 41 A     */
    _UPPER | _HEX,                  /* 42 B     */
    _UPPER | _HEX,                  /* 43 C     */
    _UPPER | _HEX,                  /* 44 D     */
    _UPPER | _HEX,                  /* 45 E     */
    _UPPER | _HEX,                  /* 46 F     */
    _UPPER,                         /* 47 G     */
    _UPPER,                         /* 48 H     */
    _UPPER,                         /* 49 I     */
    _UPPER,                         /* 4A J     */
    _UPPER,                         /* 4B K     */
    _UPPER,                         /* 4C L     */
    _UPPER,                         /* 4D M     */
    _UPPER,                         /* 4E N     */
    _UPPER,                         /* 4F O     */
    _UPPER,                         /* 50 P     */
    _UPPER,                         /* 51 Q     */
    _UPPER,                         /* 52 R     */
    _UPPER,                         /* 53 S     */
    _UPPER,                         /* 54 T     */
    _UPPER,                         /* 55 U     */
    _UPPER,                         /* 56 V     */
    _UPPER,                         /* 57 W     */
    _UPPER,                         /* 58 X     */
    _UPPER,                         /* 59 Y     */
    _UPPER,                         /* 5A Z     */
    _PUNCT,                         /* 5B [     */
    _PUNCT,                         /* 5C \     */
    _PUNCT,                         /* 5D ]     */
    _PUNCT,                         /* 5E ^     */
    _PUNCT,                         /* 5F _     */
    _PUNCT,                         /* 60 `     */
    _LOWER | _HEX,                  /* 61 a     */
    _LOWER | _HEX,                  /* 62 b     */
    _LOWER | _HEX,                  /* 63 c     */
    _LOWER | _HEX,                  /* 64 d     */
    _LOWER | _HEX,                  /* 65 e     */
    _LOWER | _HEX,                  /* 66 f     */
    _LOWER,                         /* 67 g     */
    _LOWER,                         /* 68 h     */
    _LOWER,                         /* 69 i     */
    _LOWER,                         /* 6A j     */
    _LOWER,                         /* 6B k     */
    _LOWER,                         /* 6C l     */
    _LOWER,                         /* 6D m     */
    _LOWER,                         /* 6E n     */
    _LOWER,                         /* 6F o     */
    _LOWER,                         /* 70 p     */
    _LOWER,                         /* 71 q     */
    _LOWER,                         /* 72 r     */
    _LOWER,                         /* 73 s     */
    _LOWER,                         /* 74 t     */
    _LOWER,                         /* 75 u     */
    _LOWER,                         /* 76 v     */
    _LOWER,                         /* 77 w     */
    _LOWER,                         /* 78 x     */
    _LOWER,                         /* 79 y     */
    _LOWER,                         /* 7A z     */
    _PUNCT,                         /* 7B {     */
    _PUNCT,                         /* 7C |     */
    _PUNCT,                         /* 7D }     */
    _PUNCT,                         /* 7E ~     */
    _CONTROL                        /* 7F (DEL) */
    /* 80..FF remain 0 in the "C" locale */
};

static const unsigned short *g_pctype = g_ctype + 1;

WASM_EXPORT const unsigned short *__pctype_func(void)
{
    return g_pctype;
}

static unsigned short ctype_lookup(int c)
{
    if (c < -1 || c > 255) {
        return 0;
    }
    return g_pctype[c];
}

WASM_EXPORT int isalpha(int c)   { return (ctype_lookup(c) & _ALPHA) != 0; }
WASM_EXPORT int isupper(int c)   { return (ctype_lookup(c) & _UPPER) != 0; }
WASM_EXPORT int islower(int c)   { return (ctype_lookup(c) & _LOWER) != 0; }
WASM_EXPORT int isdigit(int c)   { return (ctype_lookup(c) & _DIGIT) != 0; }
WASM_EXPORT int isxdigit(int c)  { return (ctype_lookup(c) & _HEX) != 0; }
WASM_EXPORT int isspace(int c)   { return (ctype_lookup(c) & _SPACE) != 0; }
WASM_EXPORT int ispunct(int c)   { return (ctype_lookup(c) & _PUNCT) != 0; }
WASM_EXPORT int isalnum(int c)   { return (ctype_lookup(c) & (_ALPHA | _DIGIT)) != 0; }
WASM_EXPORT int isprint(int c)   { return (ctype_lookup(c) & (_BLANK | _PUNCT | _ALPHA | _DIGIT)) != 0; }
WASM_EXPORT int isgraph(int c)   { return (ctype_lookup(c) & (_PUNCT | _ALPHA | _DIGIT)) != 0; }
WASM_EXPORT int iscntrl(int c)   { return (ctype_lookup(c) & _CONTROL) != 0; }
WASM_EXPORT int __isascii(int c) { return (unsigned)c < 0x80u; }
WASM_EXPORT int __toascii(int c) { return c & 0x7f; }
WASM_EXPORT int __iscsymf(int c) { return isalpha(c) || c == '_'; }
WASM_EXPORT int __iscsym(int c)  { return isalnum(c) || c == '_'; }

WASM_EXPORT int tolower(int c)
{
    return (c >= 'A' && c <= 'Z') ? (c - 'A' + 'a') : c;
}

WASM_EXPORT int toupper(int c)
{
    return (c >= 'a' && c <= 'z') ? (c - 'a' + 'A') : c;
}

WASM_EXPORT int _tolower(int c) { return c - 'A' + 'a'; }
WASM_EXPORT int _toupper(int c) { return c - 'a' + 'A'; }

static int ascii_isdigit(int c) { return c >= '0' && c <= '9'; }
static int ascii_isalpha(int c) { return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'); }
static int ascii_toupper(int c) { return (c >= 'a' && c <= 'z') ? (c - 'a' + 'A') : c; }
static int ascii_tolower(int c) { return (c >= 'A' && c <= 'Z') ? (c - 'A' + 'a') : c; }

/* ============================================================================
 * 3. Integer math, PRNG, rotates, byte swap
 * ============================================================================ */

typedef struct {
    int quot;
    int rem;
} div_t_nt;

typedef struct {
    long quot;
    long rem;
} ldiv_t_nt;

/* crtw32/misc/abs.c */
WASM_EXPORT int abs(int number)
{
    return (number >= 0) ? number : -number;
}

WASM_EXPORT int64_t _abs64(int64_t num)
{
    return (num >= 0) ? num : -num;
}

/* crtw32/misc/labs.c */
WASM_EXPORT long labs(long lnumber)
{
    return (lnumber >= 0L) ? lnumber : -lnumber;
}

/* crtw32/misc/div.c */
WASM_EXPORT div_t_nt div(int numer, int denom)
{
    div_t_nt result;
    result.quot = numer / denom;
    result.rem = numer % denom;
    if (numer < 0 && result.rem > 0) {
        ++result.quot;
        result.rem -= denom;
    }
    return result;
}

/* crtw32/misc/ldiv.c */
WASM_EXPORT ldiv_t_nt ldiv(long numer, long denom)
{
    ldiv_t_nt result;
    result.quot = numer / denom;
    result.rem = numer % denom;
    if (numer < 0 && result.rem > 0) {
        ++result.quot;
        result.rem -= denom;
    }
    return result;
}

/* crtw32/misc/rand.c */
static uint32_t g_holdrand = 1u;

WASM_EXPORT void srand(unsigned int seed)
{
    g_holdrand = seed;
}

WASM_EXPORT int rand(void)
{
    g_holdrand = g_holdrand * 214013u + 2531011u;
    return (int)((g_holdrand >> 16) & 0x7fffu);
}

/* crtw32/misc/rotl.c and rotr.c (guarded against shift==0 UB in C) */
WASM_EXPORT unsigned long _lrotl(unsigned long val, int shift)
{
    unsigned int s = (unsigned int)shift & 0x1fu;
    return s ? ((val >> (32u - s)) | (val << s)) : val;
}

WASM_EXPORT unsigned int _rotl(unsigned int val, int shift)
{
    unsigned int s = (unsigned int)shift & 0x1fu;
    return s ? ((val >> (32u - s)) | (val << s)) : val;
}

WASM_EXPORT uint64_t _rotl64(uint64_t val, int shift)
{
    unsigned int s = (unsigned int)shift & 0x3fu;
    return s ? ((val >> (64u - s)) | (val << s)) : val;
}

WASM_EXPORT unsigned long _lrotr(unsigned long val, int shift)
{
    unsigned int s = (unsigned int)shift & 0x1fu;
    return s ? ((val << (32u - s)) | (val >> s)) : val;
}

WASM_EXPORT unsigned int _rotr(unsigned int val, int shift)
{
    unsigned int s = (unsigned int)shift & 0x1fu;
    return s ? ((val << (32u - s)) | (val >> s)) : val;
}

WASM_EXPORT uint64_t _rotr64(uint64_t val, int shift)
{
    unsigned int s = (unsigned int)shift & 0x3fu;
    return s ? ((val << (64u - s)) | (val >> s)) : val;
}

/* crtw32/convert/swab.c */
WASM_EXPORT void _swab(char *src, char *dest, int nbytes)
{
    while (nbytes > 1) {
        char b1 = *src++;
        char b2 = *src++;
        *dest++ = b2;
        *dest++ = b1;
        nbytes -= 2;
    }
}

/* ============================================================================
 * 4. Number / string conversions (atox.c, strtol.c, xtoa.c)
 * ============================================================================ */

WASM_EXPORT long atol(const char *nptr)
{
    int c;
    unsigned long total;
    int sign;

    if (!nptr) {
        return 0L;
    }

    while (isspace((int)(unsigned char)*nptr)) {
        ++nptr;
    }

    c = (int)(unsigned char)*nptr++;
    sign = c;
    if (c == '-' || c == '+') {
        c = (int)(unsigned char)*nptr++;
    }

    total = 0;
    while (c >= '0' && c <= '9') {
        total = 10ul * total + (unsigned long)(c - '0');
        c = (int)(unsigned char)*nptr++;
    }

    return (sign == '-') ? -(long)total : (long)total;
}

WASM_EXPORT int atoi(const char *nptr)
{
    return (int)atol(nptr);
}

WASM_EXPORT int64_t _atoi64(const char *nptr)
{
    int c;
    uint64_t total;
    int sign;

    if (!nptr) {
        return 0;
    }

    while (isspace((int)(unsigned char)*nptr)) {
        ++nptr;
    }

    c = (int)(unsigned char)*nptr++;
    sign = c;
    if (c == '-' || c == '+') {
        c = (int)(unsigned char)*nptr++;
    }

    total = 0;
    while (c >= '0' && c <= '9') {
        total = 10ull * total + (uint64_t)(c - '0');
        c = (int)(unsigned char)*nptr++;
    }

    return (sign == '-') ? -(int64_t)total : (int64_t)total;
}

#define FL_UNSIGNED  1
#define FL_NEG       2
#define FL_OVERFLOW  4
#define FL_READDIGIT 8

static unsigned long strtoxl(const char *nptr, const char **endptr, int ibase, int flags)
{
    const char *p = nptr;
    char c;
    unsigned long number = 0;
    unsigned digval;
    unsigned long maxval;

    c = *p++;
    while (isspace((int)(unsigned char)c)) {
        c = *p++;
    }

    if (c == '-') {
        flags |= FL_NEG;
        c = *p++;
    } else if (c == '+') {
        c = *p++;
    }

    if (ibase < 0 || ibase == 1 || ibase > 36) {
        if (endptr) {
            *endptr = nptr;
        }
        return 0ul;
    } else if (ibase == 0) {
        if (c != '0') {
            ibase = 10;
        } else if (*p == 'x' || *p == 'X') {
            ibase = 16;
        } else {
            ibase = 8;
        }
    }

    if (ibase == 16) {
        if (c == '0' && (*p == 'x' || *p == 'X')) {
            ++p;
            c = *p++;
        }
    }

    maxval = ULONG_MAX / (unsigned long)ibase;

    for (;;) {
        if (ascii_isdigit((int)(unsigned char)c)) {
            digval = (unsigned)(c - '0');
        } else if (ascii_isalpha((int)(unsigned char)c)) {
            digval = (unsigned)(ascii_toupper((int)(unsigned char)c) - 'A' + 10);
        } else {
            break;
        }
        if (digval >= (unsigned)ibase) {
            break;
        }

        flags |= FL_READDIGIT;

        if (number < maxval ||
            (number == maxval && (unsigned long)digval <= ULONG_MAX % (unsigned long)ibase)) {
            number = number * (unsigned long)ibase + digval;
        } else {
            flags |= FL_OVERFLOW;
        }

        c = *p++;
    }

    --p;

    if (!(flags & FL_READDIGIT)) {
        if (endptr) {
            p = nptr;
        }
        number = 0ul;
    } else if ((flags & FL_OVERFLOW) ||
               (!(flags & FL_UNSIGNED) &&
                (((flags & FL_NEG) && (number > (unsigned long)LONG_MAX + 1ul)) ||
                 (!(flags & FL_NEG) && (number > (unsigned long)LONG_MAX))))) {
        g_errno = ERANGE;
        if (flags & FL_UNSIGNED) {
            number = ULONG_MAX;
        } else if (flags & FL_NEG) {
            number = (unsigned long)LONG_MAX + 1ul;
        } else {
            number = (unsigned long)LONG_MAX;
        }
    }

    if (endptr != NULL) {
        *endptr = p;
    }

    if (flags & FL_NEG) {
        number = (unsigned long)(0ul - number);
    }

    return number;
}

WASM_EXPORT long strtol(const char *nptr, char **endptr, int ibase)
{
    return (long)strtoxl(nptr, (const char **)endptr, ibase, 0);
}

WASM_EXPORT unsigned long strtoul(const char *nptr, char **endptr, int ibase)
{
    return strtoxl(nptr, (const char **)endptr, ibase, FL_UNSIGNED);
}

static void xtoa_helper(unsigned long val, char *buf, unsigned radix, int is_neg)
{
    char *p = buf;
    char *firstdig;
    char temp;
    unsigned digval;

    if (is_neg) {
        *p++ = '-';
        val = (unsigned long)(0ul - val);
    }

    firstdig = p;

    do {
        digval = (unsigned)(val % radix);
        val /= radix;
        if (digval > 9) {
            *p++ = (char)(digval - 10 + 'a');
        } else {
            *p++ = (char)(digval + '0');
        }
    } while (val > 0);

    *p-- = '\0';

    while (firstdig < p) {
        temp = *p;
        *p = *firstdig;
        *firstdig = temp;
        --p;
        ++firstdig;
    }
}

WASM_EXPORT char *_itoa(int val, char *buf, int radix)
{
    if (radix == 10 && val < 0) {
        xtoa_helper((unsigned long)(unsigned int)val, buf, (unsigned)radix, 1);
    } else {
        xtoa_helper((unsigned long)(unsigned int)val, buf, (unsigned)radix, 0);
    }
    return buf;
}

WASM_EXPORT char *_ltoa(long val, char *buf, int radix)
{
    xtoa_helper((unsigned long)val, buf, (unsigned)radix, (radix == 10 && val < 0));
    return buf;
}

WASM_EXPORT char *_ultoa(unsigned long val, char *buf, int radix)
{
    xtoa_helper(val, buf, (unsigned)radix, 0);
    return buf;
}

static void x64toa_helper(uint64_t val, char *buf, unsigned radix, int is_neg)
{
    char *p = buf;
    char *firstdig;
    char temp;
    unsigned digval;

    if (is_neg) {
        *p++ = '-';
        val = 0ull - val;
    }

    firstdig = p;

    do {
        digval = (unsigned)(val % radix);
        val /= radix;
        if (digval > 9) {
            *p++ = (char)(digval - 10 + 'a');
        } else {
            *p++ = (char)(digval + '0');
        }
    } while (val > 0);

    *p-- = '\0';

    while (firstdig < p) {
        temp = *p;
        *p = *firstdig;
        *firstdig = temp;
        --p;
        ++firstdig;
    }
}

WASM_EXPORT char *_i64toa(int64_t val, char *buf, int radix)
{
    x64toa_helper((uint64_t)val, buf, (unsigned)radix, (radix == 10 && val < 0));
    return buf;
}

WASM_EXPORT char *_ui64toa(uint64_t val, char *buf, int radix)
{
    x64toa_helper(val, buf, (unsigned)radix, 0);
    return buf;
}

/* ============================================================================
 * 5. Memory routines (crtw32/string/mem*.c)
 * ============================================================================ */

WASM_EXPORT void *memcpy(void *dst, const void *src, size_t count)
{
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    while (count--) {
        *d++ = *s++;
    }
    return dst;
}

WASM_EXPORT void *memmove(void *dst, const void *src, size_t count)
{
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    if (d <= s || d >= s + count) {
        while (count--) {
            *d++ = *s++;
        }
    } else {
        d += count - 1;
        s += count - 1;
        while (count--) {
            *d-- = *s--;
        }
    }
    return dst;
}

WASM_EXPORT void *memset(void *dst, int val, size_t count)
{
    unsigned char *d = (unsigned char *)dst;
    while (count--) {
        *d++ = (unsigned char)val;
    }
    return dst;
}

WASM_EXPORT int memcmp(const void *buf1, const void *buf2, size_t count)
{
    const unsigned char *p1 = (const unsigned char *)buf1;
    const unsigned char *p2 = (const unsigned char *)buf2;
    if (!count) {
        return 0;
    }
    while (--count && *p1 == *p2) {
        p1++;
        p2++;
    }
    return (int)(*p1) - (int)(*p2);
}

WASM_EXPORT void *memchr(const void *buf, int chr, size_t cnt)
{
    const unsigned char *p = (const unsigned char *)buf;
    while (cnt && *p != (unsigned char)chr) {
        p++;
        cnt--;
    }
    return cnt ? (void *)p : NULL;
}

WASM_EXPORT void *_memccpy(void *dest, const void *src, int c, unsigned int count)
{
    unsigned char *d = (unsigned char *)dest;
    const unsigned char *s = (const unsigned char *)src;
    while (count && (*d++ = *s++) != (unsigned char)c) {
        count--;
    }
    return count ? (void *)d : NULL;
}

WASM_EXPORT int _memicmp(const void *first, const void *last, unsigned int count)
{
    const unsigned char *f = (const unsigned char *)first;
    const unsigned char *l = (const unsigned char *)last;
    int cf = 0;
    int cl = 0;
    while (count--) {
        if (*f == *l) {
            f++;
            l++;
            continue;
        }
        cf = ascii_tolower(*f++);
        cl = ascii_tolower(*l++);
        if (cf != cl) {
            return cf - cl;
        }
    }
    return 0;
}

/* ============================================================================
 * 6. Narrow string routines (crtw32/string/str*.c)
 * ============================================================================ */

WASM_EXPORT size_t strlen(const char *str)
{
    const char *eos = str;
    while (*eos++) {
    }
    return (size_t)(eos - str - 1);
}

WASM_EXPORT char *strcpy(char *dst, const char *src)
{
    char *cp = dst;
    while ((*cp++ = *src++) != '\0') {
    }
    return dst;
}

WASM_EXPORT char *strncpy(char *dest, const char *source, size_t count)
{
    char *start = dest;
    while (count && (*dest++ = *source++) != '\0') {
        count--;
    }
    if (count) {
        while (--count) {
            *dest++ = '\0';
        }
    }
    return start;
}

WASM_EXPORT char *strcat(char *dst, const char *src)
{
    char *cp = dst;
    while (*cp) {
        cp++;
    }
    while ((*cp++ = *src++) != '\0') {
    }
    return dst;
}

WASM_EXPORT char *strncat(char *front, const char *back, size_t count)
{
    char *start = front;
    while (*front++) {
    }
    front--;
    while (count--) {
        if ((*front++ = *back++) == '\0') {
            return start;
        }
    }
    *front = '\0';
    return start;
}

WASM_EXPORT int strcmp(const char *src, const char *dst)
{
    int ret = 0;
    const unsigned char *s = (const unsigned char *)src;
    const unsigned char *d = (const unsigned char *)dst;
    while (!(ret = (int)*s - (int)*d) && *d) {
        ++s;
        ++d;
    }
    if (ret < 0) {
        ret = -1;
    } else if (ret > 0) {
        ret = 1;
    }
    return ret;
}

WASM_EXPORT int strncmp(const char *first, const char *last, size_t count)
{
    const unsigned char *f = (const unsigned char *)first;
    const unsigned char *l = (const unsigned char *)last;
    if (!count) {
        return 0;
    }
    while (--count && *f && *f == *l) {
        f++;
        l++;
    }
    return (int)*f - (int)*l;
}

WASM_EXPORT int _stricmp(const char *dst, const char *src)
{
    int f, l;
    do {
        f = ascii_tolower((unsigned char)*dst++);
        l = ascii_tolower((unsigned char)*src++);
    } while (f && (f == l));
    return f - l;
}

WASM_EXPORT int _strcmpi(const char *dst, const char *src)
{
    return _stricmp(dst, src);
}

WASM_EXPORT int _strnicmp(const char *dst, const char *src, size_t count)
{
    int f, l;
    if (count) {
        do {
            f = ascii_tolower((unsigned char)*dst++);
            l = ascii_tolower((unsigned char)*src++);
        } while (--count && f && (f == l));
        return f - l;
    }
    return 0;
}

WASM_EXPORT char *strchr(const char *string, int ch)
{
    while (*string && *string != (char)ch) {
        string++;
    }
    if (*string == (char)ch) {
        return (char *)string;
    }
    return NULL;
}

WASM_EXPORT char *strrchr(const char *string, int ch)
{
    const char *start = string;
    while (*string++) {
    }
    while (--string != start && *string != (char)ch) {
    }
    if (*string == (char)ch) {
        return (char *)string;
    }
    return NULL;
}

WASM_EXPORT char *strstr(const char *str1, const char *str2)
{
    char *cp = (char *)str1;
    char *s1, *s2;

    if (!*str2) {
        return (char *)str1;
    }

    while (*cp) {
        s1 = cp;
        s2 = (char *)str2;
        while (*s1 && *s2 && !(*s1 - *s2)) {
            s1++;
            s2++;
        }
        if (!*s2) {
            return cp;
        }
        cp++;
    }
    return NULL;
}

WASM_EXPORT size_t strcspn(const char *string, const char *control)
{
    const unsigned char *str = (const unsigned char *)string;
    const unsigned char *ctrl = (const unsigned char *)control;
    unsigned char map[32];
    int count;

    for (count = 0; count < 32; count++) {
        map[count] = 0;
    }
    while (*ctrl) {
        map[*ctrl >> 3] |= (unsigned char)(1u << (*ctrl & 7));
        ctrl++;
    }
    map[0] |= 1u;

    count = 0;
    while (!(map[*str >> 3] & (1u << (*str & 7)))) {
        count++;
        str++;
    }
    return (size_t)count;
}

WASM_EXPORT size_t strspn(const char *string, const char *control)
{
    const unsigned char *str = (const unsigned char *)string;
    const unsigned char *ctrl = (const unsigned char *)control;
    unsigned char map[32];
    int count;

    for (count = 0; count < 32; count++) {
        map[count] = 0;
    }
    while (*ctrl) {
        map[*ctrl >> 3] |= (unsigned char)(1u << (*ctrl & 7));
        ctrl++;
    }

    if (*str) {
        count = 0;
        while (map[*str >> 3] & (1u << (*str & 7))) {
            count++;
            str++;
        }
        return (size_t)count;
    }
    return 0;
}

WASM_EXPORT char *strpbrk(const char *string, const char *control)
{
    const unsigned char *str = (const unsigned char *)string;
    const unsigned char *ctrl = (const unsigned char *)control;
    unsigned char map[32];
    int count;

    for (count = 0; count < 32; count++) {
        map[count] = 0;
    }
    while (*ctrl) {
        map[*ctrl >> 3] |= (unsigned char)(1u << (*ctrl & 7));
        ctrl++;
    }
    while (*str) {
        if (map[*str >> 3] & (1u << (*str & 7))) {
            return (char *)str;
        }
        str++;
    }
    return NULL;
}

static unsigned char *g_strtok_next = NULL;

WASM_EXPORT char *strtok(char *string, const char *control)
{
    unsigned char *str;
    const unsigned char *ctrl = (const unsigned char *)control;
    unsigned char map[32];
    int count;

    for (count = 0; count < 32; count++) {
        map[count] = 0;
    }
    do {
        map[*ctrl >> 3] |= (unsigned char)(1u << (*ctrl & 7));
    } while (*ctrl++);

    if (string) {
        str = (unsigned char *)string;
    } else {
        str = g_strtok_next;
    }

    if (!str) {
        return NULL;
    }

    while ((map[*str >> 3] & (1u << (*str & 7))) && *str) {
        str++;
    }

    string = (char *)str;

    for (; *str; str++) {
        if (map[*str >> 3] & (1u << (*str & 7))) {
            *str++ = '\0';
            break;
        }
    }

    g_strtok_next = str;

    if (string == (char *)str) {
        return NULL;
    }
    return string;
}

WASM_EXPORT char *_strrev(char *string)
{
    char *start = string;
    char *left = string;
    char ch;

    while (*string++) {
    }
    string -= 2;

    while (left < string) {
        ch = *left;
        *left++ = *string;
        *string-- = ch;
    }
    return start;
}

WASM_EXPORT char *_strset(char *string, int val)
{
    char *start = string;
    while (*string) {
        *string++ = (char)val;
    }
    return start;
}

WASM_EXPORT char *_strnset(char *string, int val, size_t count)
{
    char *start = string;
    while (count-- && *string) {
        *string++ = (char)val;
    }
    return start;
}

WASM_EXPORT char *_strlwr(char *string)
{
    char *cp;
    for (cp = string; *cp; ++cp) {
        if (*cp >= 'A' && *cp <= 'Z') {
            *cp = (char)(*cp - 'A' + 'a');
        }
    }
    return string;
}

WASM_EXPORT char *_strupr(char *string)
{
    char *cp;
    for (cp = string; *cp; ++cp) {
        if (*cp >= 'a' && *cp <= 'z') {
            *cp = (char)(*cp - 'a' + 'A');
        }
    }
    return string;
}

/* ============================================================================
 * 7. Wide string routines (crtw32/string/wcs*.c)
 * ============================================================================ */

WASM_EXPORT size_t wcslen(const wchar_t_nt *wcs)
{
    const wchar_t_nt *eos = wcs;
    while (*eos++) {
    }
    return (size_t)(eos - wcs - 1);
}

WASM_EXPORT wchar_t_nt *wcscpy(wchar_t_nt *dst, const wchar_t_nt *src)
{
    wchar_t_nt *cp = dst;
    while ((*cp++ = *src++) != 0) {
    }
    return dst;
}

WASM_EXPORT wchar_t_nt *wcsncpy(wchar_t_nt *dest, const wchar_t_nt *source, size_t count)
{
    wchar_t_nt *start = dest;
    while (count && (*dest++ = *source++) != 0) {
        count--;
    }
    if (count) {
        while (--count) {
            *dest++ = 0;
        }
    }
    return start;
}

WASM_EXPORT wchar_t_nt *wcscat(wchar_t_nt *dst, const wchar_t_nt *src)
{
    wchar_t_nt *cp = dst;
    while (*cp) {
        cp++;
    }
    while ((*cp++ = *src++) != 0) {
    }
    return dst;
}

WASM_EXPORT wchar_t_nt *wcsncat(wchar_t_nt *front, const wchar_t_nt *back, size_t count)
{
    wchar_t_nt *start = front;
    while (*front++) {
    }
    front--;
    while (count--) {
        if ((*front++ = *back++) == 0) {
            return start;
        }
    }
    *front = 0;
    return start;
}

WASM_EXPORT int wcscmp(const wchar_t_nt *src, const wchar_t_nt *dst)
{
    int ret = 0;
    while (!(ret = (int)(*src - *dst)) && *dst) {
        ++src;
        ++dst;
    }
    if (ret < 0) {
        ret = -1;
    } else if (ret > 0) {
        ret = 1;
    }
    return ret;
}

WASM_EXPORT int wcsncmp(const wchar_t_nt *first, const wchar_t_nt *last, size_t count)
{
    if (!count) {
        return 0;
    }
    while (--count && *first && *first == *last) {
        first++;
        last++;
    }
    return (int)(*first - *last);
}

WASM_EXPORT wchar_t_nt *wcschr(const wchar_t_nt *string, wchar_t_nt ch)
{
    while (*string && *string != ch) {
        string++;
    }
    if (*string == ch) {
        return (wchar_t_nt *)string;
    }
    return NULL;
}

WASM_EXPORT wchar_t_nt *wcsrchr(const wchar_t_nt *string, wchar_t_nt ch)
{
    const wchar_t_nt *start = string;
    while (*string++) {
    }
    while (--string != start && *string != ch) {
    }
    if (*string == ch) {
        return (wchar_t_nt *)string;
    }
    return NULL;
}

WASM_EXPORT wchar_t_nt *wcsstr(const wchar_t_nt *wcs1, const wchar_t_nt *wcs2)
{
    wchar_t_nt *cp = (wchar_t_nt *)wcs1;
    wchar_t_nt *s1, *s2;

    if (!*wcs2) {
        return (wchar_t_nt *)wcs1;
    }

    while (*cp) {
        s1 = cp;
        s2 = (wchar_t_nt *)wcs2;
        while (*s1 && *s2 && !(*s1 - *s2)) {
            s1++;
            s2++;
        }
        if (!*s2) {
            return cp;
        }
        cp++;
    }
    return NULL;
}

/* ============================================================================
 * 8. Search and sort (crtw32/misc/bsearch.c, qsort.c, lfind.c)
 * ============================================================================ */

WASM_EXPORT void *bsearch(
    const void *key,
    const void *base,
    size_t num,
    size_t width,
    int (*compare)(const void *, const void *))
{
    char *lo = (char *)base;
    char *hi = (char *)base + (num - 1) * width;
    char *mid;
    size_t half;
    int result;

    if (num == 0 || width == 0) {
        return NULL;
    }

    while (lo <= hi) {
        half = num / 2;
        if (half) {
            mid = lo + (num & 1 ? half : (half - 1)) * width;
            result = (*compare)(key, mid);
            if (!result) {
                return mid;
            } else if (result < 0) {
                hi = mid - width;
                num = (num & 1) ? half : (half - 1);
            } else {
                lo = mid + width;
                num = half;
            }
        } else if (num) {
            return (*compare)(key, lo) ? NULL : lo;
        } else {
            break;
        }
    }
    return NULL;
}

WASM_EXPORT void *_lfind(
    const void *key,
    const void *base,
    unsigned int *num,
    unsigned int width,
    int (*compare)(const void *, const void *))
{
    unsigned int place = 0;
    while (place < *num) {
        if ((*compare)(key, base) == 0) {
            return (void *)base;
        }
        base = (const char *)base + width;
        place++;
    }
    return NULL;
}

#define QSORT_CUTOFF 8
#define QSORT_STKSIZ (8 * sizeof(void *) - 2)

static void qsort_swap(char *a, char *b, size_t width)
{
    char tmp;
    if (a != b) {
        while (width--) {
            tmp = *a;
            *a++ = *b;
            *b++ = tmp;
        }
    }
}

static void qsort_shortsort(
    char *lo,
    char *hi,
    size_t width,
    int (*comp)(const void *, const void *))
{
    char *p, *max;
    while (hi > lo) {
        max = lo;
        for (p = lo + width; p <= hi; p += width) {
            if (comp(p, max) > 0) {
                max = p;
            }
        }
        qsort_swap(max, hi, width);
        hi -= width;
    }
}

WASM_EXPORT void qsort(
    void *base,
    size_t num,
    size_t width,
    int (*comp)(const void *, const void *))
{
    char *lo, *hi;
    char *mid;
    char *loguy, *higuy;
    size_t size;
    char *lostk[QSORT_STKSIZ], *histk[QSORT_STKSIZ];
    int stkptr;

    if (num < 2 || width == 0) {
        return;
    }

    stkptr = 0;
    lo = (char *)base;
    hi = (char *)base + width * (num - 1);

recurse:
    size = (size_t)(hi - lo) / width + 1;

    if (size <= QSORT_CUTOFF) {
        qsort_shortsort(lo, hi, width, comp);
    } else {
        mid = lo + (size / 2) * width;

        if (comp(lo, mid) > 0) {
            qsort_swap(lo, mid, width);
        }
        if (comp(lo, hi) > 0) {
            qsort_swap(lo, hi, width);
        }
        if (comp(mid, hi) > 0) {
            qsort_swap(mid, hi, width);
        }

        loguy = lo;
        higuy = hi;

        for (;;) {
            if (mid > loguy) {
                do {
                    loguy += width;
                } while (loguy < mid && comp(loguy, mid) <= 0);
            }
            if (mid <= loguy) {
                do {
                    loguy += width;
                } while (loguy <= hi && comp(loguy, mid) <= 0);
            }

            do {
                higuy -= width;
            } while (higuy > mid && comp(higuy, mid) > 0);

            if (higuy < loguy) {
                break;
            }

            qsort_swap(loguy, higuy, width);

            if (mid == higuy) {
                mid = loguy;
            }
        }

        higuy += width;
        if (mid < higuy) {
            do {
                higuy -= width;
            } while (higuy > mid && comp(higuy, mid) == 0);
        }
        if (mid >= higuy) {
            do {
                higuy -= width;
            } while (higuy > lo && comp(higuy, mid) == 0);
        }

        if (higuy - lo >= hi - loguy) {
            if (lo < higuy) {
                lostk[stkptr] = lo;
                histk[stkptr] = higuy;
                ++stkptr;
            }
            if (loguy < hi) {
                lo = loguy;
                goto recurse;
            }
        } else {
            if (loguy < hi) {
                lostk[stkptr] = loguy;
                histk[stkptr] = hi;
                ++stkptr;
            }
            if (lo < higuy) {
                hi = higuy;
                goto recurse;
            }
        }
    }

    --stkptr;
    if (stkptr >= 0) {
        lo = lostk[stkptr];
        hi = histk[stkptr];
        goto recurse;
    }
}
