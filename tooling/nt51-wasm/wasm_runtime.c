#include <windows.h>
#include <stdlib.h>
#include <string.h>

extern unsigned char __heap_base;

static size_t g_heap_off = 0;
static DWORD g_last_err = 0;

typedef struct BlockHdr {
    size_t size;
    struct BlockHdr *next;
} BlockHdr;

static BlockHdr *g_free_list = NULL;

static size_t align8(size_t n) {
    return (n + 7u) & ~7u;
}

void *malloc(size_t size) {
    size = align8(size ? size : 8);
    BlockHdr **prev = &g_free_list;
    for (BlockHdr *cur = g_free_list; cur; prev = &cur->next, cur = cur->next) {
        if (cur->size >= size) {
            *prev = cur->next;
            cur->next = NULL;
            return (void *)(cur + 1);
        }
    }
    size_t total = sizeof(BlockHdr) + size;
    unsigned char *base = &__heap_base + g_heap_off;
    size_t mem_bytes = (size_t)__builtin_wasm_memory_size(0) * 65536u;
    size_t needed = (size_t)(base - (unsigned char *)0) + total;
    if (needed > mem_bytes) {
        size_t grow_pages = (needed - mem_bytes + 65535u) / 65536u;
        if (grow_pages < 4) grow_pages = 4;
        if (__builtin_wasm_memory_grow(0, grow_pages) == (size_t)-1) {
            return NULL;
        }
    }
    g_heap_off += total;
    BlockHdr *hdr = (BlockHdr *)base;
    hdr->size = size;
    hdr->next = NULL;
    return (void *)(hdr + 1);
}

void free(void *ptr) {
    if (!ptr) return;
    BlockHdr *hdr = ((BlockHdr *)ptr) - 1;
    hdr->next = g_free_list;
    g_free_list = hdr;
}

void *calloc(size_t count, size_t size) {
    size_t total = count * size;
    void *p = malloc(total);
    if (p) memset(p, 0, total);
    return p;
}

void *realloc(void *ptr, size_t size) {
    if (!ptr) return malloc(size);
    if (size == 0) {
        free(ptr);
        return NULL;
    }
    BlockHdr *hdr = ((BlockHdr *)ptr) - 1;
    if (hdr->size >= size) return ptr;
    void *np = malloc(size);
    if (!np) return NULL;
    memcpy(np, ptr, hdr->size);
    free(ptr);
    return np;
}

void *LocalAlloc(UINT flags, size_t bytes) {
    void *p = malloc(bytes);
    if (p && (flags & LMEM_ZEROINIT)) memset(p, 0, bytes);
    return p;
}

void *LocalFree(void *ptr) {
    free(ptr);
    return NULL;
}

void *LocalReAlloc(void *ptr, size_t bytes, UINT flags) {
    BlockHdr *hdr = ptr ? (((BlockHdr *)ptr) - 1) : NULL;
    size_t old_sz = hdr ? hdr->size : 0;
    void *np = realloc(ptr, bytes);
    if (np && (flags & LMEM_ZEROINIT) && bytes > old_sz) {
        memset((unsigned char *)np + old_sz, 0, bytes - old_sz);
    }
    return np;
}

void ZeroMemory(void *ptr, size_t bytes) { memset(ptr, 0, bytes); }
void CopyMemory(void *dst, const void *src, size_t bytes) { memcpy(dst, src, bytes); }
void MoveMemory(void *dst, const void *src, size_t bytes) { memmove(dst, src, bytes); }
DWORD GetLastError(void) { return g_last_err; }
void SetLastError(DWORD err) { g_last_err = err; }
void throw(DWORD err) { g_last_err = err; }
int toupper(int c) { return (c >= 'a' && c <= 'z') ? (c - 32) : c; }

uint16_t *_wcsrev(uint16_t *s) {
    size_t len = wcslen(s);
    for (size_t i = 0; i < len / 2; i++) {
        uint16_t tmp = s[i];
        s[i] = s[len - 1 - i];
        s[len - 1 - i] = tmp;
    }
    return s;
}

void *memcpy(void *dst, const void *src, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    for (size_t i = 0; i < n; i++) d[i] = s[i];
    return dst;
}

void *memmove(void *dst, const void *src, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    if (d < s) {
        for (size_t i = 0; i < n; i++) d[i] = s[i];
    } else if (d > s) {
        for (size_t i = n; i > 0; i--) d[i - 1] = s[i - 1];
    }
    return dst;
}

void *memset(void *dst, int c, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    for (size_t i = 0; i < n; i++) d[i] = (unsigned char)c;
    return dst;
}

int memcmp(const void *a, const void *b, size_t n) {
    const unsigned char *pa = (const unsigned char *)a;
    const unsigned char *pb = (const unsigned char *)b;
    for (size_t i = 0; i < n; i++) {
        if (pa[i] != pb[i]) return (int)pa[i] - (int)pb[i];
    }
    return 0;
}

int abs(int x) { return x < 0 ? -x : x; }
long labs(long x) { return x < 0 ? -x : x; }

size_t strlen(const char *s) {
    size_t n = 0;
    while (s[n]) n++;
    return n;
}

size_t wcslen(const uint16_t *s) {
    size_t n = 0;
    while (s[n]) n++;
    return n;
}

int lstrlenW(const WCHAR *s) { return (int)wcslen(s); }

uint16_t *wcscpy(uint16_t *dst, const uint16_t *src) {
    uint16_t *d = dst;
    while ((*d++ = *src++)) {}
    return dst;
}

WCHAR *lstrcpyW(WCHAR *dst, const WCHAR *src) { return wcscpy(dst, src); }

uint16_t *wcsncpy(uint16_t *dst, const uint16_t *src, size_t n) {
    size_t i = 0;
    for (; i < n && src[i]; i++) dst[i] = src[i];
    for (; i < n; i++) dst[i] = 0;
    return dst;
}

uint16_t *wcscat(uint16_t *dst, const uint16_t *src) {
    wcscpy(dst + wcslen(dst), src);
    return dst;
}

WCHAR *lstrcatW(WCHAR *dst, const WCHAR *src) { return wcscat(dst, src); }

int wcscmp(const uint16_t *a, const uint16_t *b) {
    while (*a && *a == *b) { a++; b++; }
    return (int)*a - (int)*b;
}

int lstrcmpW(const WCHAR *a, const WCHAR *b) { return wcscmp(a, b); }

uint16_t *wcschr(const uint16_t *s, uint16_t ch) {
    for (; *s; s++) if (*s == ch) return (uint16_t *)s;
    return ch == 0 ? (uint16_t *)s : NULL;
}

uint16_t *wcsrchr(const uint16_t *s, uint16_t ch) {
    uint16_t *last = NULL;
    for (; *s; s++) if (*s == ch) last = (uint16_t *)s;
    return ch == 0 ? (uint16_t *)s : last;
}

char *strcpy(char *dst, const char *src) {
    char *d = dst;
    while ((*d++ = *src++)) {}
    return dst;
}

char *strncpy(char *dst, const char *src, size_t n) {
    size_t i = 0;
    for (; i < n && src[i]; i++) dst[i] = src[i];
    for (; i < n; i++) dst[i] = 0;
    return dst;
}

char *strcat(char *dst, const char *src) {
    strcpy(dst + strlen(dst), src);
    return dst;
}

int strcmp(const char *a, const char *b) {
    while (*a && *a == *b) { a++; b++; }
    return (int)(unsigned char)*a - (int)(unsigned char)*b;
}

char *strchr(const char *s, int ch) {
    for (; *s; s++) if (*s == (char)ch) return (char *)s;
    return ch == 0 ? (char *)s : NULL;
}

uint16_t *_ltow(long val, uint16_t *buf, int radix) {
    if (radix < 2 || radix > 36) { buf[0] = 0; return buf; }
    unsigned long v;
    int neg = 0;
    if (val < 0 && radix == 10) {
        neg = 1;
        v = (unsigned long)(-(val + 1)) + 1u;
    } else {
        v = (unsigned long)val;
    }
    uint16_t tmp[40];
    int n = 0;
    do {
        unsigned long d = v % (unsigned long)radix;
        tmp[n++] = (uint16_t)(d < 10 ? ('0' + d) : ('a' + d - 10));
        v /= (unsigned long)radix;
    } while (v > 0 && n < 39);
    int i = 0;
    if (neg) buf[i++] = '-';
    while (n > 0) buf[i++] = tmp[--n];
    buf[i] = 0;
    return buf;
}

char *_ltoa(long val, char *buf, int radix) {
    uint16_t tmp[40];
    _ltow(val, tmp, radix);
    int i = 0;
    while (tmp[i]) { buf[i] = (char)tmp[i]; i++; }
    buf[i] = 0;
    return buf;
}

long wcstol(const uint16_t *s, uint16_t **endptr, int base) {
    while (*s == ' ' || *s == '\t') s++;
    int neg = 0;
    if (*s == '-') { neg = 1; s++; }
    else if (*s == '+') s++;
    if (base == 0) {
        if (s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) { base = 16; s += 2; }
        else if (s[0] == '0') base = 8;
        else base = 10;
    }
    long res = 0;
    while (*s) {
        int d;
        if (*s >= '0' && *s <= '9') d = *s - '0';
        else if (*s >= 'a' && *s <= 'z') d = *s - 'a' + 10;
        else if (*s >= 'A' && *s <= 'Z') d = *s - 'A' + 10;
        else break;
        if (d >= base) break;
        res = res * base + d;
        s++;
    }
    if (endptr) *endptr = (uint16_t *)s;
    return neg ? -res : res;
}

long strtol(const char *s, char **endptr, int base) {
    uint16_t tmp[64];
    int i = 0;
    while (s[i] && i < 63) { tmp[i] = (uint16_t)(unsigned char)s[i]; i++; }
    tmp[i] = 0;
    uint16_t *endw = tmp;
    long r = wcstol(tmp, &endw, base);
    if (endptr) *endptr = (char *)(s + (endw - tmp));
    return r;
}

int swprintf(uint16_t *buf, const uint16_t *fmt, ...) {
    __builtin_va_list ap;
    __builtin_va_start(ap, fmt);
    int out = 0;
    for (int i = 0; fmt[i]; i++) {
        if (fmt[i] == '%' && fmt[i + 1]) {
            i++;
            if (fmt[i] == 'l' && (fmt[i + 1] == 'd' || fmt[i + 1] == 'i')) {
                i++;
                long v = __builtin_va_arg(ap, long);
                uint16_t num[40];
                _ltow(v, num, 10);
                for (int k = 0; num[k]; k++) buf[out++] = num[k];
            } else if (fmt[i] == 'd' || fmt[i] == 'i') {
                int v = __builtin_va_arg(ap, int);
                uint16_t num[40];
                _ltow(v, num, 10);
                for (int k = 0; num[k]; k++) buf[out++] = num[k];
            } else if (fmt[i] == 's') {
                const uint16_t *sv = __builtin_va_arg(ap, const uint16_t *);
                if (sv) for (int k = 0; sv[k]; k++) buf[out++] = sv[k];
            } else {
                buf[out++] = fmt[i];
            }
        } else {
            buf[out++] = fmt[i];
        }
    }
    buf[out] = 0;
    __builtin_va_end(ap);
    return out;
}

#include <stdio.h>

int sprintf(char *buf, const char *fmt, ...) {
    buf[0] = 0;
    (void)fmt;
    return 0;
}

struct FILE { int unused; };
static struct FILE g_stderr_file = { 0 };
FILE *stderr = &g_stderr_file;

int fprintf(FILE *stream, const char *fmt, ...) {
    (void)stream;
    (void)fmt;
    return 0;
}
