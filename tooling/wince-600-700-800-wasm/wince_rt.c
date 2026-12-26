/* Minimal freestanding runtime for Windows CE 6.0 / 7.0 / 8.0 WASM32 modules.
 * Compiled together with verbatim C sources from /home/dev/src/WINCE{600,700,800}.
 */
#include <windows.h>

#ifndef VIBE_WINCE_SOURCE_VERSION
#define VIBE_WINCE_SOURCE_VERSION 600
#endif

#ifndef VIBE_WINCE_COMPILED_MODULES
#define VIBE_WINCE_COMPILED_MODULES 0
#endif

static int g_errno = 0;
static DWORD g_last_error = 0;
static DWORD g_tick_count = 1;
static char *g_strtok_ctx = 0;
static wchar_t *g_wcstok_ctx = 0;
static unsigned char g_scratch[65536];

int *__cdecl _errno(void) {
    return &g_errno;
}

char **__cdecl __crt_get_storage_strtok(void) {
    return &g_strtok_ctx;
}

wchar_t **__cdecl __crt_get_storage_wcstok(void) {
    return &g_wcstok_ctx;
}

DWORD WINAPI GetLastError(void) {
    return g_last_error;
}

VOID WINAPI SetLastError(DWORD dwErrCode) {
    g_last_error = dwErrCode;
}

DWORD WINAPI GetTickCount(void) {
    return g_tick_count++;
}

unsigned int wince_abi_version(void) {
    return 1u;
}

unsigned int wince_source_version(void) {
    return (unsigned int)VIBE_WINCE_SOURCE_VERSION;
}

unsigned int wince_module_count(void) {
    return (unsigned int)VIBE_WINCE_COMPILED_MODULES;
}

unsigned char *wince_scratch_ptr(void) {
    return g_scratch;
}

unsigned int wince_scratch_cap(void) {
    return (unsigned int)sizeof(g_scratch);
}

void * __cdecl memcpy(void *dst, const void *src, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    while (n--) {
        *d++ = *s++;
    }
    return dst;
}

void * __cdecl memmove(void *dst, const void *src, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    if (d < s) {
        while (n--) {
            *d++ = *s++;
        }
    } else if (d > s) {
        d += n;
        s += n;
        while (n--) {
            *--d = *--s;
        }
    }
    return dst;
}

void * __cdecl memset(void *dst, int c, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    unsigned char v = (unsigned char)c;
    while (n--) {
        *d++ = v;
    }
    return dst;
}

int __cdecl memcmp(const void *a, const void *b, size_t n) {
    const unsigned char *pa = (const unsigned char *)a;
    const unsigned char *pb = (const unsigned char *)b;
    while (n--) {
        if (*pa != *pb) {
            return (int)*pa - (int)*pb;
        }
        pa++;
        pb++;
    }
    return 0;
}

void __cdecl _invalid_parameter_noinfo(void) {
    g_errno = EINVAL;
}

void __cdecl _invalid_parameter(const wchar_t *expr, const wchar_t *func, const wchar_t *file, unsigned int line, uintptr_t reserved) {
    (void)expr;
    (void)func;
    (void)file;
    (void)line;
    (void)reserved;
    g_errno = EINVAL;
}

void __cdecl _invoke_watson(const wchar_t *expr, const wchar_t *func, const wchar_t *file, unsigned int line, uintptr_t reserved) {
    (void)expr;
    (void)func;
    (void)file;
    (void)line;
    (void)reserved;
    g_errno = EINVAL;
}

int __cdecl tolower(int c) {
    return (c >= 'A' && c <= 'Z') ? (c + ('a' - 'A')) : c;
}

int __cdecl _tolower(int c) {
    return tolower(c);
}

int __cdecl toupper(int c) {
    return (c >= 'a' && c <= 'z') ? (c - ('a' - 'A')) : c;
}

int __cdecl _toupper(int c) {
    return toupper(c);
}

wchar_t __cdecl towlower(wchar_t c) {
    return (c >= L'A' && c <= L'Z') ? (wchar_t)(c + (L'a' - L'A')) : c;
}

wchar_t __cdecl towupper(wchar_t c) {
    return (c >= L'a' && c <= L'z') ? (wchar_t)(c - (L'a' - L'A')) : c;
}

int __cdecl isspace(int c) {
    return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f';
}

int __cdecl iswspace(wint_t c) {
    return c == L' ' || c == L'\t' || c == L'\n' || c == L'\r' || c == L'\v' || c == L'\f';
}

LPWSTR WINAPI CharLowerW(LPWSTR lpsz) {
    if ((uintptr_t)lpsz < 0x10000u) {
        wchar_t ch = (wchar_t)(uintptr_t)lpsz;
        return (LPWSTR)(uintptr_t)towlower(ch);
    }
    LPWSTR p = lpsz;
    while (*p) {
        *p = towlower(*p);
        p++;
    }
    return lpsz;
}

LPWSTR WINAPI CharUpperW(LPWSTR lpsz) {
    if ((uintptr_t)lpsz < 0x10000u) {
        wchar_t ch = (wchar_t)(uintptr_t)lpsz;
        return (LPWSTR)(uintptr_t)towupper(ch);
    }
    LPWSTR p = lpsz;
    while (*p) {
        *p = towupper(*p);
        p++;
    }
    return lpsz;
}
