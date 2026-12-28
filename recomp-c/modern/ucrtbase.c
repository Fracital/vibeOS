/*
 * Modern Windows ucrtbase.dll (Universal C Runtime core) ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - ISO/IEC 9899:2011 (C11) standard library and Annex K bounds-checking
 *     interfaces (string, memory, ctype, stdlib, convert, stdio format, math,
 *     time, errno).
 *   - Microsoft Universal CRT (ucrtbase.dll) ABI specification:
 *       corecrt.h, corecrt_malloc.h, corecrt_memory.h, corecrt_wstring.h,
 *       corecrt_stdio_config.h, corecrt_wstdio.h, corecrt_wtime.h, ctype.h,
 *       stdlib.h, string.h, math.h, time.h, errno.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/base/crts/crtw32/:
 *       string/   (memchr.c, memcmp.c, memcpy.c, memicmp.c, memmove.c,
 *                  memset.c, memccpy.c, strcat.c, strchr.c, strcmp.c,
 *                  strcoll.c, strcspn.c, strdup.c, stricmp.c, strlen.c,
 *                  strlwr.c, strncat.c, strncmp.c, strncpy.c, strnicmp.c,
 *                  strpbrk.c, strrchr.c, strrev.c, strspn.c, strstr.c,
 *                  strtok.c, strupr.c, wcscat.c, wcschr.c, wcscmp.c,
 *                  wcscspn.c, wcslen.c, wcsncat.c, wcsncmp.c, wcsncpy.c,
 *                  wcspbrk.c, wcsrchr.c, wcsspn.c, wcsstr.c, wcstok.c)
 *       convert/  (_ctype.c, _wctype.c, atof.c, atox.c, isctype.c, iswctype.c,
 *                  strtod.c, strtol.c, strtoq.c, tolower.c, toupper.c,
 *                  towlower.c, towupper.c, wcstod.c, wcstol.c, xtoa.c)
 *       stdio/    (output.c formatting specification for vsnprintf/snprintf)
 *       time/     (gmtime.c, mktime.c, difftime.c, strftime.c)
 *       stdlib/   (bsearch.c, qsort.c, rand.c, div.c, ldiv.c, abs.c)
 *   - src/nt/x86hle/coverageUcrt.ts:
 *       _ldclass, _ldsign, lroundf, _strtod_l, _wcstod_l, _isctype_l,
 *       _seh_filter_exe, _seh_filter_dll, __std_type_info_destroy_list,
 *       __stdio_common_vsprintf conventions.
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit character parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdarg.h>
#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef uint32_t UINT;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;
typedef int32_t  errno_t;
typedef int32_t  ptrdiff_t_u;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Standard errno constants (errno.h / MSVCRT) ---- */

#define UCRT_EPERM     1
#define UCRT_ENOENT    2
#define UCRT_EIO       5
#define UCRT_ENOMEM    12
#define UCRT_EACCES    13
#define UCRT_EFAULT    14
#define UCRT_EINVAL    22
#define UCRT_ERANGE    34
#define UCRT_EILSEQ    42
#define UCRT_STRUNCATE 80

#define UCRT_TRUNCATE  ((size_t)-1)
#define UCRT_RAND_MAX  0x7FFF

/* ---- Numeric limits ---- */

#define UCRT_LONG_MIN   (-2147483647L - 1L)
#define UCRT_LONG_MAX   2147483647L
#define UCRT_ULONG_MAX  4294967295UL
#define UCRT_LLONG_MIN  (-9223372036854775807LL - 1LL)
#define UCRT_LLONG_MAX  9223372036854775807LL
#define UCRT_ULLONG_MAX 18446744073709551615ULL

/* ---- MSVCRT ctype bitmasks (ctype.h / _ctype.c) ---- */

#define UCRT_UPPER   0x0001
#define UCRT_LOWER   0x0002
#define UCRT_DIGIT   0x0004
#define UCRT_SPACE   0x0008
#define UCRT_PUNCT   0x0010
#define UCRT_CONTROL 0x0020
#define UCRT_BLANK   0x0040
#define UCRT_HEX     0x0080
#define UCRT_ALPHA   (UCRT_UPPER | UCRT_LOWER | 0x0100)

/* ---- Structures ---- */

typedef struct {
    int32_t quot;
    int32_t rem;
} ucrt_div_t;

typedef struct {
    int64_t quot;
    int64_t rem;
} ucrt_lldiv_t;

typedef struct {
    int32_t tm_sec;
    int32_t tm_min;
    int32_t tm_hour;
    int32_t tm_mday;
    int32_t tm_mon;
    int32_t tm_year;
    int32_t tm_wday;
    int32_t tm_yday;
    int32_t tm_isdst;
} ucrt_tm;

/* ---- Compiler barrier to prevent clang -O2 from synthesizing libc calls ---- */

static inline void ucrt_compiler_barrier(void *p) {
    __asm__ volatile("" : : "r"(p) : "memory");
}

/* ---- Global C-locale CRT state ---- */

static int32_t  g_errno = 0;
static uint64_t g_rand_state = 0x123456789ABCDEF0ULL;
static char    *g_strtok_ctx = NULL;
static WCHAR   *g_wcstok_ctx = NULL;

WASM_EXPORT int32_t *_errno(void) {
    return &g_errno;
}

WASM_EXPORT int32_t ucrt_get_errno(void) {
    return g_errno;
}

WASM_EXPORT void ucrt_set_errno(int32_t err) {
    g_errno = err;
}

WASM_EXPORT errno_t _get_errno(int32_t *out) {
    if (!out) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    *out = g_errno;
    return 0;
}

WASM_EXPORT errno_t _set_errno(int32_t value) {
    g_errno = value;
    return 0;
}

/* ---- Coalescing static arena allocator (2 MiB, 16-byte aligned) ---- */

#define UCRT_ARENA_SIZE  (2u * 1024u * 1024u)
#define UCRT_ALIGN       16u
#define UCRT_MAGIC       0x55435254u /* "UCRT" */
#define UCRT_FLAG_USED   1u

typedef struct ucrt_blk {
    uint32_t magic;
    uint32_t size;   /* payload bytes, always multiple of UCRT_ALIGN */
    uint32_t flags;  /* bit 0: UCRT_FLAG_USED */
    uint32_t pad;
    struct ucrt_blk *prev;
    struct ucrt_blk *next;
    uint32_t reserved[2]; /* keeps header size == 32 bytes (multiple of 16) */
} ucrt_blk_t;

static uint8_t     g_arena[UCRT_ARENA_SIZE] __attribute__((aligned(16)));
static ucrt_blk_t *g_heap_head = NULL;
static int32_t     g_heap_init = 0;

static size_t align_up_16(size_t n) {
    return (n + (UCRT_ALIGN - 1u)) & ~(size_t)(UCRT_ALIGN - 1u);
}

static void heap_ensure_init(void) {
    if (g_heap_init) {
        return;
    }
    ucrt_blk_t *b = (ucrt_blk_t *)g_arena;
    b->magic = UCRT_MAGIC;
    b->size = (uint32_t)(UCRT_ARENA_SIZE - sizeof(ucrt_blk_t));
    b->flags = 0u;
    b->pad = 0u;
    b->prev = NULL;
    b->next = NULL;
    b->reserved[0] = 0u;
    b->reserved[1] = 0u;
    g_heap_head = b;
    g_heap_init = 1;
}

static void *blk_payload(ucrt_blk_t *b) {
    return (void *)((uint8_t *)b + sizeof(ucrt_blk_t));
}

static ucrt_blk_t *ptr_to_blk(void *p) {
    if (!p) {
        return NULL;
    }
    uintptr_t addr = (uintptr_t)p;
    uintptr_t base = (uintptr_t)g_arena + sizeof(ucrt_blk_t);
    uintptr_t end  = (uintptr_t)g_arena + UCRT_ARENA_SIZE;
    if (addr < base || addr >= end) {
        return NULL;
    }
    ucrt_blk_t *b = (ucrt_blk_t *)(addr - sizeof(ucrt_blk_t));
    if (b->magic != UCRT_MAGIC) {
        return NULL;
    }
    return b;
}

static void blk_split(ucrt_blk_t *b, size_t need) {
    size_t min_split = sizeof(ucrt_blk_t) + UCRT_ALIGN;
    if (b->size >= need + min_split) {
        uint8_t *next_addr = (uint8_t *)b + sizeof(ucrt_blk_t) + need;
        ucrt_blk_t *nb = (ucrt_blk_t *)next_addr;
        nb->magic = UCRT_MAGIC;
        nb->size = (uint32_t)(b->size - need - sizeof(ucrt_blk_t));
        nb->flags = 0u;
        nb->pad = 0u;
        nb->prev = b;
        nb->next = b->next;
        nb->reserved[0] = 0u;
        nb->reserved[1] = 0u;
        if (b->next) {
            b->next->prev = nb;
        }
        b->next = nb;
        b->size = (uint32_t)need;
    }
}

static ucrt_blk_t *blk_coalesce_forward(ucrt_blk_t *b) {
    while (b->next && !(b->next->flags & UCRT_FLAG_USED)) {
        ucrt_blk_t *n = b->next;
        b->size += (uint32_t)sizeof(ucrt_blk_t) + n->size;
        b->next = n->next;
        if (n->next) {
            n->next->prev = b;
        }
        n->magic = 0u;
    }
    return b;
}

static void raw_zero(void *dst, size_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    for (size_t i = 0; i < n; i++) {
        d[i] = 0u;
    }
}

static void raw_copy(void *dst, const void *src, size_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    const volatile uint8_t *s = (const volatile uint8_t *)src;
    if (d == s || n == 0u) {
        return;
    }
    if (d < s) {
        for (size_t i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (size_t i = n; i > 0u; i--) {
            d[i - 1u] = s[i - 1u];
        }
    }
}

WASM_EXPORT void ucrt_heap_reset(void) {
    g_heap_init = 0;
    heap_ensure_init();
}

WASM_EXPORT void *ucrt_malloc(size_t size) {
    heap_ensure_init();
    size_t need = (size == 0u) ? UCRT_ALIGN : align_up_16(size);
    if (need < size || need > UCRT_ARENA_SIZE) {
        g_errno = UCRT_ENOMEM;
        return NULL;
    }
    for (ucrt_blk_t *b = g_heap_head; b != NULL; b = b->next) {
        if (!(b->flags & UCRT_FLAG_USED) && b->size >= need) {
            blk_split(b, need);
            b->flags |= UCRT_FLAG_USED;
            return blk_payload(b);
        }
    }
    g_errno = UCRT_ENOMEM;
    return NULL;
}

WASM_EXPORT void *ucrt_calloc(size_t count, size_t size) {
    if (count != 0u && size > ((size_t)-1) / count) {
        g_errno = UCRT_ENOMEM;
        return NULL;
    }
    size_t total = count * size;
    void *p = ucrt_malloc(total);
    if (!p) {
        return NULL;
    }
    raw_zero(p, total);
    return p;
}

WASM_EXPORT void ucrt_free(void *ptr) {
    if (!ptr) {
        return;
    }
    heap_ensure_init();
    ucrt_blk_t *b = ptr_to_blk(ptr);
    if (!b || !(b->flags & UCRT_FLAG_USED)) {
        return;
    }
    b->flags &= ~UCRT_FLAG_USED;
    b = blk_coalesce_forward(b);
    if (b->prev && !(b->prev->flags & UCRT_FLAG_USED)) {
        blk_coalesce_forward(b->prev);
    }
}

WASM_EXPORT void *ucrt_realloc(void *ptr, size_t size) {
    if (!ptr) {
        return ucrt_malloc(size);
    }
    if (size == 0u) {
        ucrt_free(ptr);
        return NULL;
    }
    heap_ensure_init();
    ucrt_blk_t *b = ptr_to_blk(ptr);
    if (!b) {
        g_errno = UCRT_EINVAL;
        return NULL;
    }
    size_t need = align_up_16(size);
    if (need < size) {
        g_errno = UCRT_ENOMEM;
        return NULL;
    }
    if (b->size >= need) {
        blk_split(b, need);
        return ptr;
    }
    /* Try in-place expansion into immediately following free blocks. */
    if (b->next && !(b->next->flags & UCRT_FLAG_USED)) {
        size_t avail = b->size;
        ucrt_blk_t *cur = b->next;
        while (cur && !(cur->flags & UCRT_FLAG_USED)) {
            avail += sizeof(ucrt_blk_t) + cur->size;
            if (avail >= need) {
                blk_coalesce_forward(b);
                blk_split(b, need);
                return ptr;
            }
            cur = cur->next;
        }
    }
    void *np = ucrt_malloc(need);
    if (!np) {
        return NULL;
    }
    raw_copy(np, ptr, b->size);
    ucrt_free(ptr);
    return np;
}

WASM_EXPORT size_t ucrt_msize(void *ptr) {
    if (!ptr) {
        return 0u;
    }
    heap_ensure_init();
    ucrt_blk_t *b = ptr_to_blk(ptr);
    if (!b || !(b->flags & UCRT_FLAG_USED)) {
        return 0u;
    }
    return b->size;
}

WASM_EXPORT void ucrt_heap_stats(uint32_t *out_total, uint32_t *out_used,
                                 uint32_t *out_free, uint32_t *out_blocks,
                                 uint32_t *out_free_blocks) {
    heap_ensure_init();
    uint32_t used = 0u, fre = 0u, blocks = 0u, fblocks = 0u;
    for (ucrt_blk_t *b = g_heap_head; b != NULL; b = b->next) {
        blocks++;
        if (b->flags & UCRT_FLAG_USED) {
            used += b->size;
        } else {
            fre += b->size;
            fblocks++;
        }
    }
    if (out_total)       *out_total = UCRT_ARENA_SIZE;
    if (out_used)        *out_used = used;
    if (out_free)        *out_free = fre;
    if (out_blocks)      *out_blocks = blocks;
    if (out_free_blocks) *out_free_blocks = fblocks;
}

WASM_EXPORT void ucrt_reset(void) {
    g_errno = 0;
    g_rand_state = 0x123456789ABCDEF0ULL;
    g_strtok_ctx = NULL;
    g_wcstok_ctx = NULL;
    ucrt_heap_reset();
}

/* ---- C-locale ctype table (256 entries, ASCII + control) ---- */

static const uint16_t g_ctype_tbl[256] = {
    /* 00-07 */ UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL,
                UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL,
    /* 08-0F */ UCRT_CONTROL, UCRT_CONTROL | UCRT_SPACE | UCRT_BLANK,
                UCRT_CONTROL | UCRT_SPACE, UCRT_CONTROL | UCRT_SPACE,
                UCRT_CONTROL | UCRT_SPACE, UCRT_CONTROL | UCRT_SPACE,
                UCRT_CONTROL, UCRT_CONTROL,
    /* 10-17 */ UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL,
                UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL,
    /* 18-1F */ UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL,
                UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL, UCRT_CONTROL,
    /* 20-27 */ UCRT_SPACE | UCRT_BLANK, UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT,
                UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT,
    /* 28-2F */ UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT,
                UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT,
    /* 30-37 */ UCRT_DIGIT | UCRT_HEX, UCRT_DIGIT | UCRT_HEX,
                UCRT_DIGIT | UCRT_HEX, UCRT_DIGIT | UCRT_HEX,
                UCRT_DIGIT | UCRT_HEX, UCRT_DIGIT | UCRT_HEX,
                UCRT_DIGIT | UCRT_HEX, UCRT_DIGIT | UCRT_HEX,
    /* 38-3F */ UCRT_DIGIT | UCRT_HEX, UCRT_DIGIT | UCRT_HEX,
                UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT,
                UCRT_PUNCT, UCRT_PUNCT,
    /* 40-47 */ UCRT_PUNCT, UCRT_UPPER | UCRT_HEX, UCRT_UPPER | UCRT_HEX,
                UCRT_UPPER | UCRT_HEX, UCRT_UPPER | UCRT_HEX,
                UCRT_UPPER | UCRT_HEX, UCRT_UPPER | UCRT_HEX, UCRT_UPPER,
    /* 48-4F */ UCRT_UPPER, UCRT_UPPER, UCRT_UPPER, UCRT_UPPER,
                UCRT_UPPER, UCRT_UPPER, UCRT_UPPER, UCRT_UPPER,
    /* 50-57 */ UCRT_UPPER, UCRT_UPPER, UCRT_UPPER, UCRT_UPPER,
                UCRT_UPPER, UCRT_UPPER, UCRT_UPPER, UCRT_UPPER,
    /* 58-5F */ UCRT_UPPER, UCRT_UPPER, UCRT_UPPER, UCRT_PUNCT,
                UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT,
    /* 60-67 */ UCRT_PUNCT, UCRT_LOWER | UCRT_HEX, UCRT_LOWER | UCRT_HEX,
                UCRT_LOWER | UCRT_HEX, UCRT_LOWER | UCRT_HEX,
                UCRT_LOWER | UCRT_HEX, UCRT_LOWER | UCRT_HEX, UCRT_LOWER,
    /* 68-6F */ UCRT_LOWER, UCRT_LOWER, UCRT_LOWER, UCRT_LOWER,
                UCRT_LOWER, UCRT_LOWER, UCRT_LOWER, UCRT_LOWER,
    /* 70-77 */ UCRT_LOWER, UCRT_LOWER, UCRT_LOWER, UCRT_LOWER,
                UCRT_LOWER, UCRT_LOWER, UCRT_LOWER, UCRT_LOWER,
    /* 78-7F */ UCRT_LOWER, UCRT_LOWER, UCRT_LOWER, UCRT_PUNCT,
                UCRT_PUNCT, UCRT_PUNCT, UCRT_PUNCT, UCRT_CONTROL
    /* 80-FF are zero-initialized (C locale) */
};

WASM_EXPORT INT _isctype(BYTE c, INT mask) {
    return (g_ctype_tbl[c] & (uint16_t)mask) != 0;
}

WASM_EXPORT INT _isctype_l(BYTE c, INT mask, void *locale) {
    (void)locale;
    return _isctype(c, mask);
}

WASM_EXPORT INT isalpha(BYTE c)  { return (g_ctype_tbl[c] & (UCRT_UPPER | UCRT_LOWER)) != 0; }
WASM_EXPORT INT isupper(BYTE c)  { return (g_ctype_tbl[c] & UCRT_UPPER) != 0; }
WASM_EXPORT INT islower(BYTE c)  { return (g_ctype_tbl[c] & UCRT_LOWER) != 0; }
WASM_EXPORT INT isdigit(BYTE c)  { return (g_ctype_tbl[c] & UCRT_DIGIT) != 0; }
WASM_EXPORT INT isxdigit(BYTE c) { return (g_ctype_tbl[c] & UCRT_HEX) != 0; }
WASM_EXPORT INT isspace(BYTE c)  { return (g_ctype_tbl[c] & UCRT_SPACE) != 0; }
WASM_EXPORT INT ispunct(BYTE c)  { return (g_ctype_tbl[c] & UCRT_PUNCT) != 0; }
WASM_EXPORT INT isalnum(BYTE c)  { return (g_ctype_tbl[c] & (UCRT_UPPER | UCRT_LOWER | UCRT_DIGIT)) != 0; }
WASM_EXPORT INT iscntrl(BYTE c)  { return (g_ctype_tbl[c] & UCRT_CONTROL) != 0; }
WASM_EXPORT INT isblank(BYTE c)  { return (g_ctype_tbl[c] & UCRT_BLANK) != 0; }
WASM_EXPORT INT isgraph(BYTE c)  { return c >= 0x21u && c <= 0x7Eu; }
WASM_EXPORT INT isprint(BYTE c)  { return c >= 0x20u && c <= 0x7Eu; }
WASM_EXPORT INT isascii(BYTE c)  { return c <= 0x7Fu; }

WASM_EXPORT BYTE tolower(BYTE c) {
    return (c >= 'A' && c <= 'Z') ? (BYTE)(c + 32u) : c;
}

WASM_EXPORT BYTE toupper(BYTE c) {
    return (c >= 'a' && c <= 'z') ? (BYTE)(c - 32u) : c;
}

WASM_EXPORT INT iswalpha(WCHAR c)  { return c < 128u ? isalpha((BYTE)c) : 0; }
WASM_EXPORT INT iswupper(WCHAR c)  { return c < 128u ? isupper((BYTE)c) : 0; }
WASM_EXPORT INT iswlower(WCHAR c)  { return c < 128u ? islower((BYTE)c) : 0; }
WASM_EXPORT INT iswdigit(WCHAR c)  { return c < 128u ? isdigit((BYTE)c) : 0; }
WASM_EXPORT INT iswxdigit(WCHAR c) { return c < 128u ? isxdigit((BYTE)c) : 0; }
WASM_EXPORT INT iswspace(WCHAR c)  { return c < 128u ? isspace((BYTE)c) : 0; }
WASM_EXPORT INT iswpunct(WCHAR c)  { return c < 128u ? ispunct((BYTE)c) : 0; }
WASM_EXPORT INT iswalnum(WCHAR c)  { return c < 128u ? isalnum((BYTE)c) : 0; }
WASM_EXPORT INT iswcntrl(WCHAR c)  { return c < 128u ? iscntrl((BYTE)c) : 0; }
WASM_EXPORT INT iswblank(WCHAR c)  { return c < 128u ? isblank((BYTE)c) : 0; }
WASM_EXPORT INT iswgraph(WCHAR c)  { return c >= 0x21u && c <= 0x7Eu; }
WASM_EXPORT INT iswprint(WCHAR c)  { return c >= 0x20u && c <= 0x7Eu; }

WASM_EXPORT WCHAR towlower(WCHAR c) {
    return (c >= 'A' && c <= 'Z') ? (WCHAR)(c + 32u) : c;
}

WASM_EXPORT WCHAR towupper(WCHAR c) {
    return (c >= 'a' && c <= 'z') ? (WCHAR)(c - 32u) : c;
}

/* ---- Memory routines (string/) ---- */

WASM_EXPORT void *memcpy(void *dst, const void *src, size_t n) {
    raw_copy(dst, src, n);
    ucrt_compiler_barrier(dst);
    return dst;
}

WASM_EXPORT void *memmove(void *dst, const void *src, size_t n) {
    raw_copy(dst, src, n);
    ucrt_compiler_barrier(dst);
    return dst;
}

WASM_EXPORT void *memset(void *dst, BYTE c, size_t n) {
    volatile uint8_t *d = (volatile uint8_t *)dst;
    for (size_t i = 0; i < n; i++) {
        d[i] = c;
    }
    ucrt_compiler_barrier(dst);
    return dst;
}

WASM_EXPORT INT memcmp(const void *a, const void *b, size_t n) {
    const uint8_t *pa = (const uint8_t *)a;
    const uint8_t *pb = (const uint8_t *)b;
    for (size_t i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (INT)pa[i] - (INT)pb[i];
        }
    }
    return 0;
}

WASM_EXPORT INT _memicmp(const void *a, const void *b, size_t n) {
    const uint8_t *pa = (const uint8_t *)a;
    const uint8_t *pb = (const uint8_t *)b;
    for (size_t i = 0; i < n; i++) {
        BYTE ca = tolower(pa[i]);
        BYTE cb = tolower(pb[i]);
        if (ca != cb) {
            return (INT)ca - (INT)cb;
        }
    }
    return 0;
}

WASM_EXPORT void *memchr(const void *ptr, BYTE c, size_t n) {
    const uint8_t *p = (const uint8_t *)ptr;
    for (size_t i = 0; i < n; i++) {
        if (p[i] == c) {
            return (void *)(p + i);
        }
    }
    return NULL;
}

WASM_EXPORT void *memccpy(void *dst, const void *src, BYTE c, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    for (size_t i = 0; i < n; i++) {
        BYTE ch = s[i];
        d[i] = ch;
        if (ch == c) {
            return (void *)(d + i + 1u);
        }
    }
    return NULL;
}

WASM_EXPORT errno_t memcpy_s(void *dst, size_t dst_size, const void *src, size_t count) {
    if (count == 0u) {
        return 0;
    }
    if (!dst) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (!src || dst_size < count) {
        raw_zero(dst, dst_size);
        g_errno = src ? UCRT_ERANGE : UCRT_EINVAL;
        return g_errno;
    }
    raw_copy(dst, src, count);
    return 0;
}

WASM_EXPORT errno_t memmove_s(void *dst, size_t dst_size, const void *src, size_t count) {
    return memcpy_s(dst, dst_size, src, count);
}

/* ---- Narrow string routines (string/) ---- */

WASM_EXPORT size_t strlen(const char *s) {
    size_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

WASM_EXPORT size_t strnlen(const char *s, size_t max_len) {
    size_t n = 0u;
    while (n < max_len && s[n] != '\0') {
        n++;
    }
    return n;
}

WASM_EXPORT char *strcpy(char *dst, const char *src) {
    char *d = dst;
    while ((*d++ = *src++) != '\0') {
    }
    return dst;
}

WASM_EXPORT errno_t strcpy_s(char *dst, size_t dst_size, const char *src) {
    if (!dst || dst_size == 0u) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (!src) {
        dst[0] = '\0';
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t i = 0u;
    while (i < dst_size) {
        dst[i] = src[i];
        if (src[i] == '\0') {
            return 0;
        }
        i++;
    }
    dst[0] = '\0';
    g_errno = UCRT_ERANGE;
    return UCRT_ERANGE;
}

WASM_EXPORT char *strncpy(char *dst, const char *src, size_t n) {
    size_t i = 0u;
    while (i < n && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    while (i < n) {
        dst[i] = '\0';
        i++;
    }
    return dst;
}

WASM_EXPORT errno_t strncpy_s(char *dst, size_t dst_size, const char *src, size_t count) {
    if (!dst || dst_size == 0u) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (count == 0u) {
        dst[0] = '\0';
        return 0;
    }
    if (!src) {
        dst[0] = '\0';
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t i = 0u;
    if (count == UCRT_TRUNCATE) {
        while (i + 1u < dst_size && src[i] != '\0') {
            dst[i] = src[i];
            i++;
        }
        dst[i] = '\0';
        if (src[i] != '\0') {
            return UCRT_STRUNCATE;
        }
        return 0;
    }
    size_t limit = (count < dst_size) ? count : dst_size;
    while (i < limit && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    if (i < dst_size && (i == count || src[i] == '\0')) {
        dst[i] = '\0';
        return 0;
    }
    dst[0] = '\0';
    g_errno = UCRT_ERANGE;
    return UCRT_ERANGE;
}

WASM_EXPORT char *strcat(char *dst, const char *src) {
    char *d = dst + strlen(dst);
    while ((*d++ = *src++) != '\0') {
    }
    return dst;
}

WASM_EXPORT errno_t strcat_s(char *dst, size_t dst_size, const char *src) {
    if (!dst || dst_size == 0u) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (!src) {
        dst[0] = '\0';
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t dlen = strnlen(dst, dst_size);
    if (dlen >= dst_size) {
        dst[0] = '\0';
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t i = 0u;
    while (dlen + i < dst_size) {
        dst[dlen + i] = src[i];
        if (src[i] == '\0') {
            return 0;
        }
        i++;
    }
    dst[0] = '\0';
    g_errno = UCRT_ERANGE;
    return UCRT_ERANGE;
}

WASM_EXPORT char *strncat(char *dst, const char *src, size_t n) {
    char *d = dst + strlen(dst);
    size_t i = 0u;
    while (i < n && src[i] != '\0') {
        d[i] = src[i];
        i++;
    }
    d[i] = '\0';
    return dst;
}

WASM_EXPORT errno_t strncat_s(char *dst, size_t dst_size, const char *src, size_t count) {
    if (!dst || dst_size == 0u) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (!src && count != 0u) {
        dst[0] = '\0';
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t dlen = strnlen(dst, dst_size);
    if (dlen >= dst_size) {
        dst[0] = '\0';
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (count == 0u) {
        return 0;
    }
    size_t i = 0u;
    size_t avail = dst_size - dlen;
    if (count == UCRT_TRUNCATE) {
        while (i + 1u < avail && src[i] != '\0') {
            dst[dlen + i] = src[i];
            i++;
        }
        dst[dlen + i] = '\0';
        return (src[i] != '\0') ? UCRT_STRUNCATE : 0;
    }
    size_t limit = (count < avail) ? count : avail;
    while (i < limit && src[i] != '\0') {
        dst[dlen + i] = src[i];
        i++;
    }
    if (i < avail && (i == count || src[i] == '\0')) {
        dst[dlen + i] = '\0';
        return 0;
    }
    dst[0] = '\0';
    g_errno = UCRT_ERANGE;
    return UCRT_ERANGE;
}

WASM_EXPORT INT strcmp(const char *a, const char *b) {
    while (*a != '\0' && *a == *b) {
        a++;
        b++;
    }
    return (INT)(BYTE)*a - (INT)(BYTE)*b;
}

WASM_EXPORT INT strncmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0u; i < n; i++) {
        if (a[i] != b[i] || a[i] == '\0') {
            return (INT)(BYTE)a[i] - (INT)(BYTE)b[i];
        }
    }
    return 0;
}

WASM_EXPORT INT strcasecmp(const char *a, const char *b) {
    for (;;) {
        BYTE ca = tolower((BYTE)*a);
        BYTE cb = tolower((BYTE)*b);
        if (ca != cb || ca == '\0') {
            return (INT)ca - (INT)cb;
        }
        a++;
        b++;
    }
}

WASM_EXPORT INT _stricmp(const char *a, const char *b) {
    return strcasecmp(a, b);
}

WASM_EXPORT INT strncasecmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0u; i < n; i++) {
        BYTE ca = tolower((BYTE)a[i]);
        BYTE cb = tolower((BYTE)b[i]);
        if (ca != cb || ca == '\0') {
            return (INT)ca - (INT)cb;
        }
    }
    return 0;
}

WASM_EXPORT INT _strnicmp(const char *a, const char *b, size_t n) {
    return strncasecmp(a, b, n);
}

WASM_EXPORT INT strcoll(const char *a, const char *b) {
    return strcmp(a, b);
}

WASM_EXPORT size_t strxfrm(char *dst, const char *src, size_t n) {
    size_t len = strlen(src);
    if (dst && n > 0u) {
        size_t copy = (len < n) ? len : (n - 1u);
        raw_copy(dst, src, copy);
        dst[copy] = '\0';
    }
    return len;
}

WASM_EXPORT char *strchr(const char *s, BYTE c) {
    for (;;) {
        if ((BYTE)*s == c) {
            return (char *)s;
        }
        if (*s == '\0') {
            return NULL;
        }
        s++;
    }
}

WASM_EXPORT char *strrchr(const char *s, BYTE c) {
    const char *last = NULL;
    for (;;) {
        if ((BYTE)*s == c) {
            last = s;
        }
        if (*s == '\0') {
            return (char *)last;
        }
        s++;
    }
}

WASM_EXPORT char *strstr(const char *hay, const char *needle) {
    if (*needle == '\0') {
        return (char *)hay;
    }
    for (; *hay != '\0'; hay++) {
        if (*hay == *needle) {
            size_t i = 1u;
            while (needle[i] != '\0' && hay[i] == needle[i]) {
                i++;
            }
            if (needle[i] == '\0') {
                return (char *)hay;
            }
        }
    }
    return NULL;
}

WASM_EXPORT size_t strspn(const char *s, const char *accept) {
    size_t n = 0u;
    while (s[n] != '\0' && strchr(accept, (BYTE)s[n]) != NULL) {
        n++;
    }
    return n;
}

WASM_EXPORT size_t strcspn(const char *s, const char *reject) {
    size_t n = 0u;
    while (s[n] != '\0' && strchr(reject, (BYTE)s[n]) == NULL) {
        n++;
    }
    return n;
}

WASM_EXPORT char *strpbrk(const char *s, const char *accept) {
    for (; *s != '\0'; s++) {
        if (strchr(accept, (BYTE)*s) != NULL) {
            return (char *)s;
        }
    }
    return NULL;
}

WASM_EXPORT char *strtok_r(char *str, const char *delim, char **saveptr) {
    if (!saveptr || !delim) {
        return NULL;
    }
    char *s = str ? str : *saveptr;
    if (!s) {
        return NULL;
    }
    s += strspn(s, delim);
    if (*s == '\0') {
        *saveptr = NULL;
        return NULL;
    }
    char *tok = s;
    s += strcspn(s, delim);
    if (*s != '\0') {
        *s++ = '\0';
        *saveptr = s;
    } else {
        *saveptr = NULL;
    }
    return tok;
}

WASM_EXPORT char *strtok_s(char *str, const char *delim, char **ctx) {
    if (!delim || !ctx || (!str && !*ctx)) {
        g_errno = UCRT_EINVAL;
        return NULL;
    }
    return strtok_r(str, delim, ctx);
}

WASM_EXPORT char *strtok(char *str, const char *delim) {
    return strtok_r(str, delim, &g_strtok_ctx);
}

WASM_EXPORT char *strdup(const char *s) {
    if (!s) {
        return NULL;
    }
    size_t n = strlen(s) + 1u;
    char *p = (char *)ucrt_malloc(n);
    if (!p) {
        return NULL;
    }
    raw_copy(p, s, n);
    return p;
}

WASM_EXPORT char *strndup(const char *s, size_t max_len) {
    if (!s) {
        return NULL;
    }
    size_t n = strnlen(s, max_len);
    char *p = (char *)ucrt_malloc(n + 1u);
    if (!p) {
        return NULL;
    }
    raw_copy(p, s, n);
    p[n] = '\0';
    return p;
}

WASM_EXPORT char *_strlwr(char *s) {
    for (char *p = s; *p != '\0'; p++) {
        *p = (char)tolower((BYTE)*p);
    }
    return s;
}

WASM_EXPORT char *_strupr(char *s) {
    for (char *p = s; *p != '\0'; p++) {
        *p = (char)toupper((BYTE)*p);
    }
    return s;
}

WASM_EXPORT char *_strrev(char *s) {
    size_t len = strlen(s);
    if (len < 2u) {
        return s;
    }
    size_t i = 0u, j = len - 1u;
    while (i < j) {
        char t = s[i];
        s[i] = s[j];
        s[j] = t;
        i++;
        j--;
    }
    return s;
}

/* ---- Wide string routines (string/) ---- */

WASM_EXPORT size_t wcslen(const WCHAR *s) {
    size_t n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

WASM_EXPORT size_t wcsnlen(const WCHAR *s, size_t max_len) {
    size_t n = 0u;
    while (n < max_len && s[n] != 0u) {
        n++;
    }
    return n;
}

WASM_EXPORT WCHAR *wcscpy(WCHAR *dst, const WCHAR *src) {
    WCHAR *d = dst;
    while ((*d++ = *src++) != 0u) {
    }
    return dst;
}

WASM_EXPORT errno_t wcscpy_s(WCHAR *dst, size_t dst_count, const WCHAR *src) {
    if (!dst || dst_count == 0u) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (!src) {
        dst[0] = 0u;
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t i = 0u;
    while (i < dst_count) {
        dst[i] = src[i];
        if (src[i] == 0u) {
            return 0;
        }
        i++;
    }
    dst[0] = 0u;
    g_errno = UCRT_ERANGE;
    return UCRT_ERANGE;
}

WASM_EXPORT WCHAR *wcsncpy(WCHAR *dst, const WCHAR *src, size_t n) {
    size_t i = 0u;
    while (i < n && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    while (i < n) {
        dst[i] = 0u;
        i++;
    }
    return dst;
}

WASM_EXPORT errno_t wcsncpy_s(WCHAR *dst, size_t dst_count, const WCHAR *src, size_t count) {
    if (!dst || dst_count == 0u) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (count == 0u) {
        dst[0] = 0u;
        return 0;
    }
    if (!src) {
        dst[0] = 0u;
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t i = 0u;
    if (count == UCRT_TRUNCATE) {
        while (i + 1u < dst_count && src[i] != 0u) {
            dst[i] = src[i];
            i++;
        }
        dst[i] = 0u;
        return (src[i] != 0u) ? UCRT_STRUNCATE : 0;
    }
    size_t limit = (count < dst_count) ? count : dst_count;
    while (i < limit && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    if (i < dst_count && (i == count || src[i] == 0u)) {
        dst[i] = 0u;
        return 0;
    }
    dst[0] = 0u;
    g_errno = UCRT_ERANGE;
    return UCRT_ERANGE;
}

WASM_EXPORT WCHAR *wcscat(WCHAR *dst, const WCHAR *src) {
    WCHAR *d = dst + wcslen(dst);
    while ((*d++ = *src++) != 0u) {
    }
    return dst;
}

WASM_EXPORT errno_t wcscat_s(WCHAR *dst, size_t dst_count, const WCHAR *src) {
    if (!dst || dst_count == 0u) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (!src) {
        dst[0] = 0u;
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t dlen = wcsnlen(dst, dst_count);
    if (dlen >= dst_count) {
        dst[0] = 0u;
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    size_t i = 0u;
    while (dlen + i < dst_count) {
        dst[dlen + i] = src[i];
        if (src[i] == 0u) {
            return 0;
        }
        i++;
    }
    dst[0] = 0u;
    g_errno = UCRT_ERANGE;
    return UCRT_ERANGE;
}

WASM_EXPORT WCHAR *wcsncat(WCHAR *dst, const WCHAR *src, size_t n) {
    WCHAR *d = dst + wcslen(dst);
    size_t i = 0u;
    while (i < n && src[i] != 0u) {
        d[i] = src[i];
        i++;
    }
    d[i] = 0u;
    return dst;
}

WASM_EXPORT INT wcscmp(const WCHAR *a, const WCHAR *b) {
    while (*a != 0u && *a == *b) {
        a++;
        b++;
    }
    return (INT)*a - (INT)*b;
}

WASM_EXPORT INT wcsncmp(const WCHAR *a, const WCHAR *b, size_t n) {
    for (size_t i = 0u; i < n; i++) {
        if (a[i] != b[i] || a[i] == 0u) {
            return (INT)a[i] - (INT)b[i];
        }
    }
    return 0;
}

WASM_EXPORT INT _wcsicmp(const WCHAR *a, const WCHAR *b) {
    for (;;) {
        WCHAR ca = towlower(*a);
        WCHAR cb = towlower(*b);
        if (ca != cb || ca == 0u) {
            return (INT)ca - (INT)cb;
        }
        a++;
        b++;
    }
}

WASM_EXPORT INT _wcsnicmp(const WCHAR *a, const WCHAR *b, size_t n) {
    for (size_t i = 0u; i < n; i++) {
        WCHAR ca = towlower(a[i]);
        WCHAR cb = towlower(b[i]);
        if (ca != cb || ca == 0u) {
            return (INT)ca - (INT)cb;
        }
    }
    return 0;
}

WASM_EXPORT WCHAR *wcschr(const WCHAR *s, WCHAR c) {
    for (;;) {
        if (*s == c) {
            return (WCHAR *)s;
        }
        if (*s == 0u) {
            return NULL;
        }
        s++;
    }
}

WASM_EXPORT WCHAR *wcsrchr(const WCHAR *s, WCHAR c) {
    const WCHAR *last = NULL;
    for (;;) {
        if (*s == c) {
            last = s;
        }
        if (*s == 0u) {
            return (WCHAR *)last;
        }
        s++;
    }
}

WASM_EXPORT WCHAR *wcsstr(const WCHAR *hay, const WCHAR *needle) {
    if (*needle == 0u) {
        return (WCHAR *)hay;
    }
    for (; *hay != 0u; hay++) {
        if (*hay == *needle) {
            size_t i = 1u;
            while (needle[i] != 0u && hay[i] == needle[i]) {
                i++;
            }
            if (needle[i] == 0u) {
                return (WCHAR *)hay;
            }
        }
    }
    return NULL;
}

WASM_EXPORT size_t wcsspn(const WCHAR *s, const WCHAR *accept) {
    size_t n = 0u;
    while (s[n] != 0u && wcschr(accept, s[n]) != NULL) {
        n++;
    }
    return n;
}

WASM_EXPORT size_t wcscspn(const WCHAR *s, const WCHAR *reject) {
    size_t n = 0u;
    while (s[n] != 0u && wcschr(reject, s[n]) == NULL) {
        n++;
    }
    return n;
}

WASM_EXPORT WCHAR *wcspbrk(const WCHAR *s, const WCHAR *accept) {
    for (; *s != 0u; s++) {
        if (wcschr(accept, *s) != NULL) {
            return (WCHAR *)s;
        }
    }
    return NULL;
}

WASM_EXPORT WCHAR *wcstok_s(WCHAR *str, const WCHAR *delim, WCHAR **ctx) {
    if (!delim || !ctx || (!str && !*ctx)) {
        g_errno = UCRT_EINVAL;
        return NULL;
    }
    WCHAR *s = str ? str : *ctx;
    s += wcsspn(s, delim);
    if (*s == 0u) {
        *ctx = NULL;
        return NULL;
    }
    WCHAR *tok = s;
    s += wcscspn(s, delim);
    if (*s != 0u) {
        *s++ = 0u;
        *ctx = s;
    } else {
        *ctx = NULL;
    }
    return tok;
}

WASM_EXPORT WCHAR *wcsdup(const WCHAR *s) {
    if (!s) {
        return NULL;
    }
    size_t n = (wcslen(s) + 1u) * sizeof(WCHAR);
    WCHAR *p = (WCHAR *)ucrt_malloc(n);
    if (!p) {
        return NULL;
    }
    raw_copy(p, s, n);
    return p;
}

/* ---- IEEE-754 double bit helpers & math (no libm dependency) ---- */

static uint64_t dbl_to_u64(double x) {
    union { double d; uint64_t u; } v;
    v.d = x;
    return v.u;
}

static double u64_to_dbl(uint64_t u) {
    union { double d; uint64_t u; } v;
    v.u = u;
    return v.d;
}

static uint32_t flt_to_u32(float x) {
    union { float f; uint32_t u; } v;
    v.f = x;
    return v.u;
}

static double ucrt_pos_inf(void) {
    return u64_to_dbl(0x7FF0000000000000ULL);
}

static double ucrt_nan(void) {
    return u64_to_dbl(0x7FF8000000000000ULL);
}

/* Matches src/nt/x86hle/coverageUcrt.ts: 2=NaN, 1=Inf, -2=Subnormal, 0=Zero, -1=Normal */
WASM_EXPORT INT _ldclass(uint32_t lo, uint32_t hi) {
    uint32_t exp = (hi >> 20) & 0x7FFu;
    uint32_t mant = (hi & 0xFFFFFu) | lo;
    if (exp == 0x7FFu) {
        return mant ? 2 : 1;
    }
    if (exp == 0u) {
        return mant ? -2 : 0;
    }
    return -1;
}

WASM_EXPORT INT _ldsign(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi & 0x80000000u) ? 0x8000 : 0;
}

WASM_EXPORT INT ucrt_isnan(double x) {
    uint64_t u = dbl_to_u64(x);
    return ((u & 0x7FF0000000000000ULL) == 0x7FF0000000000000ULL) &&
           ((u & 0x000FFFFFFFFFFFFFULL) != 0ULL);
}

WASM_EXPORT INT ucrt_isinf(double x) {
    uint64_t u = dbl_to_u64(x);
    return (u & 0x7FFFFFFFFFFFFFFFULL) == 0x7FF0000000000000ULL;
}

WASM_EXPORT INT ucrt_isfinite(double x) {
    uint64_t u = dbl_to_u64(x);
    return (u & 0x7FF0000000000000ULL) != 0x7FF0000000000000ULL;
}

WASM_EXPORT INT ucrt_signbit(double x) {
    return (dbl_to_u64(x) >> 63) != 0ULL;
}

WASM_EXPORT double fabs(double x) {
    return u64_to_dbl(dbl_to_u64(x) & 0x7FFFFFFFFFFFFFFFULL);
}

WASM_EXPORT float fabsf(float x) {
    union { float f; uint32_t u; } v;
    v.f = x;
    v.u &= 0x7FFFFFFFu;
    return v.f;
}

WASM_EXPORT double copysign(double x, double y) {
    uint64_t ux = dbl_to_u64(x) & 0x7FFFFFFFFFFFFFFFULL;
    uint64_t uy = dbl_to_u64(y) & 0x8000000000000000ULL;
    return u64_to_dbl(ux | uy);
}

WASM_EXPORT double fmin(double x, double y) {
    if (ucrt_isnan(x)) return y;
    if (ucrt_isnan(y)) return x;
    if (x == 0.0 && y == 0.0) return ucrt_signbit(x) ? x : y;
    return x < y ? x : y;
}

WASM_EXPORT double fmax(double x, double y) {
    if (ucrt_isnan(x)) return y;
    if (ucrt_isnan(y)) return x;
    if (x == 0.0 && y == 0.0) return ucrt_signbit(x) ? y : x;
    return x > y ? x : y;
}

WASM_EXPORT double trunc(double x) {
    uint64_t u = dbl_to_u64(x);
    int32_t exp = (int32_t)((u >> 52) & 0x7FFu) - 1023;
    if (exp < 0) {
        return u64_to_dbl(u & 0x8000000000000000ULL);
    }
    if (exp >= 52) {
        return x;
    }
    uint64_t mask = (1ULL << (52 - exp)) - 1ULL;
    return u64_to_dbl(u & ~mask);
}

WASM_EXPORT double floor(double x) {
    double t = trunc(x);
    if (x < 0.0 && t != x) {
        return t - 1.0;
    }
    return t;
}

WASM_EXPORT double ceil(double x) {
    double t = trunc(x);
    if (x > 0.0 && t != x) {
        return t + 1.0;
    }
    return t;
}

WASM_EXPORT double round(double x) {
    if (!ucrt_isfinite(x) || x == 0.0) {
        return x;
    }
    if (x > 0.0) {
        return floor(x + 0.5);
    }
    return ceil(x - 0.5);
}

WASM_EXPORT LONG lround(double x) {
    if (!ucrt_isfinite(x)) {
        return UCRT_LONG_MIN;
    }
    double r = round(x);
    if (r < (double)UCRT_LONG_MIN || r > (double)UCRT_LONG_MAX) {
        return UCRT_LONG_MIN;
    }
    return (LONG)r;
}

WASM_EXPORT LONG lroundf(float x) {
    uint32_t u = flt_to_u32(x);
    if ((u & 0x7F800000u) == 0x7F800000u) {
        return UCRT_LONG_MIN;
    }
    return lround((double)x);
}

WASM_EXPORT double ldexp(double x, INT exp) {
    if (!ucrt_isfinite(x) || x == 0.0 || exp == 0) {
        return x;
    }
    /* Scale in bounded chunks of 2^512 to avoid intermediate overflow/underflow. */
    while (exp > 512) {
        x *= u64_to_dbl((uint64_t)(1023 + 512) << 52);
        exp -= 512;
        if (!ucrt_isfinite(x)) return x;
    }
    while (exp < -512) {
        x *= u64_to_dbl((uint64_t)(1023 - 512) << 52);
        exp += 512;
        if (x == 0.0) return x;
    }
    return x * u64_to_dbl((uint64_t)(1023 + exp) << 52);
}

WASM_EXPORT double frexp(double x, INT *out_exp) {
    if (!ucrt_isfinite(x) || x == 0.0) {
        if (out_exp) *out_exp = 0;
        return x;
    }
    uint64_t u = dbl_to_u64(x);
    uint64_t sign = u & 0x8000000000000000ULL;
    int32_t e = (int32_t)((u >> 52) & 0x7FFu);
    if (e == 0) {
        /* Subnormal: normalize by scaling up 2^64. */
        double scaled = x * u64_to_dbl((uint64_t)(1023 + 64) << 52);
        u = dbl_to_u64(scaled);
        e = (int32_t)((u >> 52) & 0x7FFu) - 64;
    }
    if (out_exp) *out_exp = e - 1022;
    return u64_to_dbl(sign | (u & 0x000FFFFFFFFFFFFFULL) | ((uint64_t)1022 << 52));
}

WASM_EXPORT double sqrt(double x) {
    if (ucrt_isnan(x) || x == 0.0) {
        return x;
    }
    if (x < 0.0) {
        g_errno = UCRT_EINVAL;
        return ucrt_nan();
    }
    if (ucrt_isinf(x)) {
        return x;
    }
    INT e = 0;
    double m = frexp(x, &e);
    if (e & 1) {
        m *= 2.0;
        e--;
    }
    /* Initial estimate for m in [0.5, 2.0). */
    double y = 0.41731 + 0.59016 * m;
    for (int i = 0; i < 6; i++) {
        y = 0.5 * (y + m / y);
    }
    return ldexp(y, e / 2);
}

WASM_EXPORT double fmod(double x, double y) {
    if (!ucrt_isfinite(x) || ucrt_isnan(y) || y == 0.0) {
        return ucrt_nan();
    }
    if (ucrt_isinf(y) || x == 0.0) {
        return x;
    }
    double ax = fabs(x);
    double ay = fabs(y);
    if (ax < ay) {
        return x;
    }
    double q = trunc(ax / ay);
    double r = ax - q * ay;
    while (r >= ay) r -= ay;
    while (r < 0.0) r += ay;
    return copysign(r, x);
}

/* ---- Numeric conversion routines (convert/) ---- */

static INT digit_val(BYTE c) {
    if (c >= '0' && c <= '9') return (INT)(c - '0');
    if (c >= 'a' && c <= 'z') return (INT)(c - 'a' + 10);
    if (c >= 'A' && c <= 'Z') return (INT)(c - 'A' + 10);
    return -1;
}

WASM_EXPORT ULONGLONG strtoull(const char *nptr, char **endptr, INT base) {
    const char *s = nptr;
    while (isspace((BYTE)*s)) {
        s++;
    }
    INT neg = 0;
    if (*s == '-') {
        neg = 1;
        s++;
    } else if (*s == '+') {
        s++;
    }
    if (base < 0 || base == 1 || base > 36) {
        if (endptr) *endptr = (char *)nptr;
        g_errno = UCRT_EINVAL;
        return 0ULL;
    }
    if ((base == 0 || base == 16) && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) {
        if (digit_val((BYTE)s[2]) >= 0 && digit_val((BYTE)s[2]) < 16) {
            s += 2;
            base = 16;
        }
    }
    if (base == 0) {
        base = (*s == '0') ? 8 : 10;
    }
    ULONGLONG cutoff = UCRT_ULLONG_MAX / (ULONGLONG)base;
    ULONGLONG cutlim = UCRT_ULLONG_MAX % (ULONGLONG)base;
    ULONGLONG acc = 0ULL;
    INT any = 0;
    INT ovf = 0;
    for (;;) {
        INT d = digit_val((BYTE)*s);
        if (d < 0 || d >= base) {
            break;
        }
        any = 1;
        if (acc > cutoff || (acc == cutoff && (ULONGLONG)d > cutlim)) {
            ovf = 1;
        } else {
            acc = acc * (ULONGLONG)base + (ULONGLONG)d;
        }
        s++;
    }
    if (endptr) {
        *endptr = (char *)(any ? s : nptr);
    }
    if (ovf) {
        g_errno = UCRT_ERANGE;
        return UCRT_ULLONG_MAX;
    }
    if (neg && acc != 0ULL) {
        acc = (ULONGLONG)(-(LONGLONG)acc);
    }
    return acc;
}

WASM_EXPORT LONGLONG strtoll(const char *nptr, char **endptr, INT base) {
    const char *s = nptr;
    while (isspace((BYTE)*s)) {
        s++;
    }
    INT neg = 0;
    if (*s == '-') {
        neg = 1;
        s++;
    } else if (*s == '+') {
        s++;
    }
    if (base < 0 || base == 1 || base > 36) {
        if (endptr) *endptr = (char *)nptr;
        g_errno = UCRT_EINVAL;
        return 0LL;
    }
    if ((base == 0 || base == 16) && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) {
        if (digit_val((BYTE)s[2]) >= 0 && digit_val((BYTE)s[2]) < 16) {
            s += 2;
            base = 16;
        }
    }
    if (base == 0) {
        base = (*s == '0') ? 8 : 10;
    }
    ULONGLONG limit = neg ? ((ULONGLONG)UCRT_LLONG_MAX + 1ULL) : (ULONGLONG)UCRT_LLONG_MAX;
    ULONGLONG cutoff = limit / (ULONGLONG)base;
    ULONGLONG cutlim = limit % (ULONGLONG)base;
    ULONGLONG acc = 0ULL;
    INT any = 0;
    INT ovf = 0;
    for (;;) {
        INT d = digit_val((BYTE)*s);
        if (d < 0 || d >= base) {
            break;
        }
        any = 1;
        if (acc > cutoff || (acc == cutoff && (ULONGLONG)d > cutlim)) {
            ovf = 1;
        } else {
            acc = acc * (ULONGLONG)base + (ULONGLONG)d;
        }
        s++;
    }
    if (endptr) {
        *endptr = (char *)(any ? s : nptr);
    }
    if (ovf) {
        g_errno = UCRT_ERANGE;
        return neg ? UCRT_LLONG_MIN : UCRT_LLONG_MAX;
    }
    return neg ? (LONGLONG)(0ULL - acc) : (LONGLONG)acc;
}

WASM_EXPORT LONG strtol(const char *nptr, char **endptr, INT base) {
    LONGLONG v = strtoll(nptr, endptr, base);
    if (v > (LONGLONG)UCRT_LONG_MAX) {
        g_errno = UCRT_ERANGE;
        return UCRT_LONG_MAX;
    }
    if (v < (LONGLONG)UCRT_LONG_MIN) {
        g_errno = UCRT_ERANGE;
        return UCRT_LONG_MIN;
    }
    return (LONG)v;
}

WASM_EXPORT ULONG strtoul(const char *nptr, char **endptr, INT base) {
    const char *s = nptr;
    while (isspace((BYTE)*s)) {
        s++;
    }
    INT neg = 0;
    if (*s == '-') {
        neg = 1;
        s++;
    } else if (*s == '+') {
        s++;
    }
    if (base < 0 || base == 1 || base > 36) {
        if (endptr) *endptr = (char *)nptr;
        g_errno = UCRT_EINVAL;
        return 0UL;
    }
    if ((base == 0 || base == 16) && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) {
        if (digit_val((BYTE)s[2]) >= 0 && digit_val((BYTE)s[2]) < 16) {
            s += 2;
            base = 16;
        }
    }
    if (base == 0) {
        base = (*s == '0') ? 8 : 10;
    }
    ULONG cutoff = UCRT_ULONG_MAX / (ULONG)base;
    ULONG cutlim = UCRT_ULONG_MAX % (ULONG)base;
    ULONG acc = 0UL;
    INT any = 0;
    INT ovf = 0;
    for (;;) {
        INT d = digit_val((BYTE)*s);
        if (d < 0 || d >= base) {
            break;
        }
        any = 1;
        if (acc > cutoff || (acc == cutoff && (ULONG)d > cutlim)) {
            ovf = 1;
        } else {
            acc = acc * (ULONG)base + (ULONG)d;
        }
        s++;
    }
    if (endptr) {
        *endptr = (char *)(any ? s : nptr);
    }
    if (ovf) {
        g_errno = UCRT_ERANGE;
        return UCRT_ULONG_MAX;
    }
    return neg ? (0UL - acc) : acc;
}

static double pow10_pos(int32_t exp) {
    double res = 1.0;
    double base = 10.0;
    while (exp > 0) {
        if (exp & 1) {
            res *= base;
        }
        exp >>= 1;
        if (exp > 0) {
            base *= base;
        }
    }
    return res;
}

WASM_EXPORT double strtod(const char *nptr, char **endptr) {
    const char *s = nptr;
    while (isspace((BYTE)*s)) {
        s++;
    }
    INT neg = 0;
    if (*s == '-') {
        neg = 1;
        s++;
    } else if (*s == '+') {
        s++;
    }
    /* Special values: inf / infinity / nan */
    if (strncasecmp(s, "inf", 3u) == 0) {
        s += 3;
        if (strncasecmp(s, "inity", 5u) == 0) {
            s += 5;
        }
        if (endptr) *endptr = (char *)s;
        return neg ? -ucrt_pos_inf() : ucrt_pos_inf();
    }
    if (strncasecmp(s, "nan", 3u) == 0) {
        s += 3;
        if (*s == '(') {
            const char *p = s + 1;
            while (*p != '\0' && *p != ')') p++;
            if (*p == ')') s = p + 1;
        }
        if (endptr) *endptr = (char *)s;
        return neg ? -ucrt_nan() : ucrt_nan();
    }
    /* Hex float: 0x[hex][.hex][p[+-]dec] */
    if (s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) {
        const char *p = s + 2;
        double val = 0.0;
        INT any = 0;
        INT frac_bits = 0;
        while (isxdigit((BYTE)*p)) {
            val = val * 16.0 + (double)digit_val((BYTE)*p);
            any = 1;
            p++;
        }
        if (*p == '.') {
            p++;
            while (isxdigit((BYTE)*p)) {
                val = val * 16.0 + (double)digit_val((BYTE)*p);
                frac_bits += 4;
                any = 1;
                p++;
            }
        }
        if (any) {
            int32_t bexp = -frac_bits;
            if (*p == 'p' || *p == 'P') {
                const char *ep = p + 1;
                INT eneg = 0;
                if (*ep == '-') { eneg = 1; ep++; }
                else if (*ep == '+') { ep++; }
                if (isdigit((BYTE)*ep)) {
                    int32_t e = 0;
                    while (isdigit((BYTE)*ep)) {
                        if (e < 100000) e = e * 10 + (int32_t)(*ep - '0');
                        ep++;
                    }
                    bexp += eneg ? -e : e;
                    p = ep;
                }
            }
            if (endptr) *endptr = (char *)p;
            double r = ldexp(val, bexp);
            if (ucrt_isinf(r)) g_errno = UCRT_ERANGE;
            return neg ? -r : r;
        }
    }
    /* Decimal float */
    double val = 0.0;
    INT any = 0;
    int32_t exp10 = 0;
    int32_t sig_digits = 0;
    while (isdigit((BYTE)*s)) {
        INT d = *s - '0';
        any = 1;
        if (sig_digits < 18) {
            val = val * 10.0 + (double)d;
            if (sig_digits > 0 || d != 0) sig_digits++;
        } else {
            exp10++;
        }
        s++;
    }
    if (*s == '.') {
        s++;
        while (isdigit((BYTE)*s)) {
            INT d = *s - '0';
            any = 1;
            if (sig_digits < 18) {
                val = val * 10.0 + (double)d;
                if (sig_digits > 0 || d != 0) sig_digits++;
                exp10--;
            }
            s++;
        }
    }
    if (!any) {
        if (endptr) *endptr = (char *)nptr;
        return 0.0;
    }
    if (*s == 'e' || *s == 'E') {
        const char *ep = s + 1;
        INT eneg = 0;
        if (*ep == '-') { eneg = 1; ep++; }
        else if (*ep == '+') { ep++; }
        if (isdigit((BYTE)*ep)) {
            int32_t e = 0;
            while (isdigit((BYTE)*ep)) {
                if (e < 100000) e = e * 10 + (int32_t)(*ep - '0');
                ep++;
            }
            exp10 += eneg ? -e : e;
            s = ep;
        }
    }
    if (endptr) *endptr = (char *)s;
    if (val == 0.0) {
        return neg ? -0.0 : 0.0;
    }
    if (exp10 > 308) {
        g_errno = UCRT_ERANGE;
        return neg ? -ucrt_pos_inf() : ucrt_pos_inf();
    }
    if (exp10 < -340) {
        g_errno = UCRT_ERANGE;
        return neg ? -0.0 : 0.0;
    }
    if (exp10 > 0) {
        while (exp10 > 308) {
            val *= 1e308;
            exp10 -= 308;
        }
        val *= pow10_pos(exp10);
    } else if (exp10 < 0) {
        int32_t e = -exp10;
        while (e > 308) {
            val /= 1e308;
            e -= 308;
        }
        val /= pow10_pos(e);
    }
    if (ucrt_isinf(val)) {
        g_errno = UCRT_ERANGE;
    } else if (val == 0.0) {
        g_errno = UCRT_ERANGE;
    }
    return neg ? -val : val;
}

WASM_EXPORT double _strtod_l(const char *nptr, char **endptr, void *locale) {
    (void)locale;
    return strtod(nptr, endptr);
}

WASM_EXPORT float strtof(const char *nptr, char **endptr) {
    return (float)strtod(nptr, endptr);
}

WASM_EXPORT INT atoi(const char *s) {
    return (INT)strtol(s, NULL, 10);
}

WASM_EXPORT LONG atol(const char *s) {
    return strtol(s, NULL, 10);
}

WASM_EXPORT LONGLONG atoll(const char *s) {
    return strtoll(s, NULL, 10);
}

WASM_EXPORT double atof(const char *s) {
    return strtod(s, NULL);
}

WASM_EXPORT errno_t _ui64toa_s(ULONGLONG value, char *buf, size_t size, INT radix) {
    if (!buf || size == 0u || radix < 2 || radix > 36) {
        if (buf && size > 0u) buf[0] = '\0';
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    static const char digits[] = "0123456789abcdefghijklmnopqrstuvwxyz";
    char tmp[66];
    size_t pos = 0u;
    do {
        tmp[pos++] = digits[value % (ULONGLONG)radix];
        value /= (ULONGLONG)radix;
    } while (value != 0ULL && pos < sizeof(tmp));
    if (pos + 1u > size) {
        buf[0] = '\0';
        g_errno = UCRT_ERANGE;
        return UCRT_ERANGE;
    }
    for (size_t i = 0u; i < pos; i++) {
        buf[i] = tmp[pos - 1u - i];
    }
    buf[pos] = '\0';
    return 0;
}

WASM_EXPORT errno_t _i64toa_s(LONGLONG value, char *buf, size_t size, INT radix) {
    if (!buf || size == 0u || radix < 2 || radix > 36) {
        if (buf && size > 0u) buf[0] = '\0';
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    if (radix == 10 && value < 0LL) {
        if (size < 2u) {
            buf[0] = '\0';
            g_errno = UCRT_ERANGE;
            return UCRT_ERANGE;
        }
        buf[0] = '-';
        ULONGLONG uval = (ULONGLONG)(-(value + 1LL)) + 1ULL;
        errno_t e = _ui64toa_s(uval, buf + 1, size - 1u, radix);
        if (e != 0) buf[0] = '\0';
        return e;
    }
    return _ui64toa_s((ULONGLONG)value, buf, size, radix);
}

WASM_EXPORT errno_t _itoa_s(INT value, char *buf, size_t size, INT radix) {
    if (radix == 10) {
        return _i64toa_s((LONGLONG)value, buf, size, radix);
    }
    return _ui64toa_s((ULONGLONG)(uint32_t)value, buf, size, radix);
}

WASM_EXPORT char *_itoa(INT value, char *buf, INT radix) {
    _itoa_s(value, buf, 34u, radix);
    return buf;
}

WASM_EXPORT char *_ltoa(LONG value, char *buf, INT radix) {
    _itoa_s((INT)value, buf, 34u, radix);
    return buf;
}

WASM_EXPORT char *_ultoa(ULONG value, char *buf, INT radix) {
    _ui64toa_s((ULONGLONG)value, buf, 34u, radix);
    return buf;
}

WASM_EXPORT char *_i64toa(LONGLONG value, char *buf, INT radix) {
    _i64toa_s(value, buf, 66u, radix);
    return buf;
}

WASM_EXPORT char *_ui64toa(ULONGLONG value, char *buf, INT radix) {
    _ui64toa_s(value, buf, 66u, radix);
    return buf;
}

WASM_EXPORT LONG wcstol(const WCHAR *nptr, WCHAR **endptr, INT base) {
    char tmp[128];
    size_t i = 0u;
    while (i + 1u < sizeof(tmp) && nptr[i] != 0u && nptr[i] < 128u) {
        tmp[i] = (char)nptr[i];
        i++;
    }
    tmp[i] = '\0';
    char *ep = tmp;
    LONG v = strtol(tmp, &ep, base);
    if (endptr) {
        *endptr = (WCHAR *)(nptr + (size_t)(ep - tmp));
    }
    return v;
}

WASM_EXPORT ULONG wcstoul(const WCHAR *nptr, WCHAR **endptr, INT base) {
    char tmp[128];
    size_t i = 0u;
    while (i + 1u < sizeof(tmp) && nptr[i] != 0u && nptr[i] < 128u) {
        tmp[i] = (char)nptr[i];
        i++;
    }
    tmp[i] = '\0';
    char *ep = tmp;
    ULONG v = strtoul(tmp, &ep, base);
    if (endptr) {
        *endptr = (WCHAR *)(nptr + (size_t)(ep - tmp));
    }
    return v;
}

WASM_EXPORT double wcstod(const WCHAR *nptr, WCHAR **endptr) {
    char tmp[128];
    size_t i = 0u;
    while (i + 1u < sizeof(tmp) && nptr[i] != 0u && nptr[i] < 128u) {
        tmp[i] = (char)nptr[i];
        i++;
    }
    tmp[i] = '\0';
    char *ep = tmp;
    double v = strtod(tmp, &ep);
    if (endptr) {
        *endptr = (WCHAR *)(nptr + (size_t)(ep - tmp));
    }
    return v;
}

WASM_EXPORT double _wcstod_l(const WCHAR *nptr, WCHAR **endptr, void *locale) {
    (void)locale;
    return wcstod(nptr, endptr);
}

/* ---- Stdlib utilities: abs/div/bsearch/qsort/rand_s ---- */

WASM_EXPORT INT abs(INT x) {
    return x < 0 ? -x : x;
}

WASM_EXPORT LONG labs(LONG x) {
    return x < 0 ? -x : x;
}

WASM_EXPORT LONGLONG llabs(LONGLONG x) {
    return x < 0 ? -x : x;
}

WASM_EXPORT ucrt_div_t div(INT numer, INT denom) {
    ucrt_div_t r;
    r.quot = numer / denom;
    r.rem = numer % denom;
    return r;
}

WASM_EXPORT ucrt_div_t ldiv(LONG numer, LONG denom) {
    ucrt_div_t r;
    r.quot = numer / denom;
    r.rem = numer % denom;
    return r;
}

WASM_EXPORT ucrt_lldiv_t lldiv(LONGLONG numer, LONGLONG denom) {
    ucrt_lldiv_t r;
    r.quot = numer / denom;
    r.rem = numer % denom;
    return r;
}

WASM_EXPORT void div_out(INT numer, INT denom, ucrt_div_t *out) {
    if (out) {
        out->quot = numer / denom;
        out->rem = numer % denom;
    }
}

WASM_EXPORT void lldiv_out(LONGLONG numer, LONGLONG denom, ucrt_lldiv_t *out) {
    if (out) {
        out->quot = numer / denom;
        out->rem = numer % denom;
    }
}

WASM_EXPORT void srand(UINT seed) {
    g_rand_state = (uint64_t)seed;
}

static uint32_t lcg_next32(void) {
    /* 64-bit Knuth/PCG-style LCG with xorshift output whitening. */
    g_rand_state = g_rand_state * 6364136223846793005ULL + 1442695040888963407ULL;
    uint64_t x = g_rand_state;
    return (uint32_t)(((x >> 18) ^ x) >> 27);
}

WASM_EXPORT INT rand(void) {
    return (INT)(lcg_next32() & (uint32_t)UCRT_RAND_MAX);
}

WASM_EXPORT errno_t rand_s(UINT *out) {
    if (!out) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    *out = lcg_next32();
    return 0;
}

typedef INT (*ucrt_cmp_fn)(const void *, const void *);

WASM_EXPORT void *bsearch(const void *key, const void *base, size_t nmemb,
                          size_t size, ucrt_cmp_fn cmp) {
    if (!key || (!base && nmemb > 0u) || size == 0u || !cmp) {
        return NULL;
    }
    size_t lo = 0u;
    size_t hi = nmemb;
    const uint8_t *b = (const uint8_t *)base;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2u;
        const void *elem = b + mid * size;
        INT c = cmp(key, elem);
        if (c == 0) {
            return (void *)elem;
        }
        if (c < 0) {
            hi = mid;
        } else {
            lo = mid + 1u;
        }
    }
    return NULL;
}

static void swap_bytes(uint8_t *a, uint8_t *b, size_t size) {
    if (a == b) {
        return;
    }
    for (size_t i = 0u; i < size; i++) {
        uint8_t t = a[i];
        a[i] = b[i];
        b[i] = t;
    }
}

static void sift_down(uint8_t *base, size_t start, size_t end,
                      size_t size, ucrt_cmp_fn cmp) {
    size_t root = start;
    while (root * 2u + 1u < end) {
        size_t child = root * 2u + 1u;
        if (child + 1u < end &&
            cmp(base + child * size, base + (child + 1u) * size) < 0) {
            child++;
        }
        if (cmp(base + root * size, base + child * size) < 0) {
            swap_bytes(base + root * size, base + child * size, size);
            root = child;
        } else {
            return;
        }
    }
}

/* Iterative heapsort: O(N log N) worst-case, O(1) extra stack space. */
WASM_EXPORT void qsort(void *base, size_t nmemb, size_t size, ucrt_cmp_fn cmp) {
    if (!base || nmemb < 2u || size == 0u || !cmp) {
        return;
    }
    uint8_t *b = (uint8_t *)base;
    for (size_t start = nmemb / 2u; start > 0u; start--) {
        sift_down(b, start - 1u, nmemb, size, cmp);
    }
    for (size_t end = nmemb; end > 1u; end--) {
        swap_bytes(b, b + (end - 1u) * size, size);
        sift_down(b, 0u, end - 1u, size, cmp);
    }
}

/* ---- Core printf/vsnprintf formatter (stdio/output.c) ---- */

typedef struct {
    char  *buf;
    size_t cap;
    size_t len;
} fmt_out_t;

static void fmt_putc(fmt_out_t *o, char c) {
    if (o->buf && o->cap > 0u && o->len + 1u < o->cap) {
        o->buf[o->len] = c;
    }
    o->len++;
}

static void fmt_pad(fmt_out_t *o, char c, INT count) {
    for (INT i = 0; i < count; i++) {
        fmt_putc(o, c);
    }
}

static void fmt_emit_uint(fmt_out_t *o, ULONGLONG val, INT base, INT upper,
                          INT neg, char sign_char, INT alt_form,
                          INT flags_left, INT flags_zero,
                          INT width, INT prec, INT has_prec) {
    static const char d_lo[] = "0123456789abcdef";
    static const char d_hi[] = "0123456789ABCDEF";
    const char *digits = upper ? d_hi : d_lo;
    char tmp[72];
    INT n = 0;
    if (!(has_prec && prec == 0 && val == 0ULL)) {
        do {
            tmp[n++] = digits[val % (ULONGLONG)base];
            val /= (ULONGLONG)base;
        } while (val != 0ULL && n < 70);
    }
    char prefix[3];
    INT plen = 0;
    if (neg) {
        prefix[plen++] = '-';
    } else if (sign_char != '\0') {
        prefix[plen++] = sign_char;
    }
    if (alt_form && base == 16 && (n > 0 && !(n == 1 && tmp[0] == '0'))) {
        prefix[plen++] = '0';
        prefix[plen++] = upper ? 'X' : 'x';
    } else if (alt_form && base == 8 && (n == 0 || tmp[n - 1] != '0')) {
        prefix[plen++] = '0';
    }
    INT zeroes = 0;
    if (has_prec && prec > n) {
        zeroes = prec - n;
    }
    INT total = plen + zeroes + n;
    INT pad = (width > total) ? (width - total) : 0;
    if (!flags_left && (!flags_zero || has_prec)) {
        fmt_pad(o, ' ', pad);
    }
    for (INT i = 0; i < plen; i++) {
        fmt_putc(o, prefix[i]);
    }
    if (!flags_left && flags_zero && !has_prec) {
        fmt_pad(o, '0', pad);
    }
    fmt_pad(o, '0', zeroes);
    for (INT i = n - 1; i >= 0; i--) {
        fmt_putc(o, tmp[i]);
    }
    if (flags_left) {
        fmt_pad(o, ' ', pad);
    }
}

static void fmt_emit_float(fmt_out_t *o, double val, char spec,
                           char sign_char, INT alt_form,
                           INT flags_left, INT flags_zero,
                           INT width, INT prec, INT has_prec) {
    INT upper = (spec == 'F' || spec == 'E' || spec == 'G');
    INT neg = ucrt_signbit(val);
    if (ucrt_isnan(val) || ucrt_isinf(val)) {
        const char *s = ucrt_isnan(val) ? (upper ? "NAN" : "nan")
                                        : (upper ? "INF" : "inf");
        INT plen = (neg || sign_char != '\0') ? 1 : 0;
        INT total = plen + 3;
        INT pad = (width > total) ? (width - total) : 0;
        if (!flags_left) fmt_pad(o, ' ', pad);
        if (neg) fmt_putc(o, '-');
        else if (sign_char != '\0') fmt_putc(o, sign_char);
        for (INT i = 0; i < 3; i++) fmt_putc(o, s[i]);
        if (flags_left) fmt_pad(o, ' ', pad);
        return;
    }
    if (!has_prec) prec = 6;
    if (prec < 0) prec = 0;
    if (prec > 15) prec = 15;
    double aval = fabs(val);
    INT use_exp = (spec == 'e' || spec == 'E');
    INT is_g = (spec == 'g' || spec == 'G');
    int32_t exp10 = 0;
    if (use_exp || is_g) {
        if (aval != 0.0) {
            double t = aval;
            while (t >= 10.0 && exp10 < 400) { t /= 10.0; exp10++; }
            while (t < 1.0 && exp10 > -400) { t *= 10.0; exp10--; }
        }
        if (is_g) {
            if (prec == 0) prec = 1;
            if (exp10 < -4 || exp10 >= prec) {
                use_exp = 1;
                prec = prec - 1;
            } else {
                use_exp = 0;
                prec = prec - (exp10 + 1);
                if (prec < 0) prec = 0;
            }
        }
    }
    double scaled = aval;
    if (use_exp && aval != 0.0) {
        if (exp10 > 0) scaled = aval / pow10_pos(exp10);
        else if (exp10 < 0) scaled = aval * pow10_pos(-exp10);
    }
    /* Round at requested fractional precision. */
    double mult = pow10_pos(prec);
    double r = floor(scaled * mult + 0.5);
    double int_part = floor(r / mult);
    double frac_part = r - int_part * mult;
    if (use_exp && int_part >= 10.0) {
        int_part /= 10.0;
        exp10++;
    }
    char ibuf[32];
    INT ilen = 0;
    ULONGLONG iv = (ULONGLONG)int_part;
    if (int_part > 1e18) {
        /* Fallback for very large %f magnitudes. */
        double tmp = int_part;
        char rev[32];
        while (tmp >= 1.0 && ilen < 30) {
            double q = floor(tmp / 10.0);
            INT d = (INT)(tmp - q * 10.0);
            if (d < 0) d = 0;
            if (d > 9) d = 9;
            rev[ilen++] = (char)('0' + d);
            tmp = q;
        }
        if (ilen == 0) rev[ilen++] = '0';
        for (INT i = 0; i < ilen; i++) ibuf[i] = rev[ilen - 1 - i];
    } else {
        char rev[32];
        do {
            rev[ilen++] = (char)('0' + (iv % 10ULL));
            iv /= 10ULL;
        } while (iv != 0ULL && ilen < 30);
        for (INT i = 0; i < ilen; i++) ibuf[i] = rev[ilen - 1 - i];
    }
    char fbuf[20];
    INT flen = prec;
    ULONGLONG fv = (ULONGLONG)floor(frac_part + 0.5);
    for (INT i = flen - 1; i >= 0; i--) {
        fbuf[i] = (char)('0' + (fv % 10ULL));
        fv /= 10ULL;
    }
    if (is_g && !alt_form) {
        while (flen > 0 && fbuf[flen - 1] == '0') {
            flen--;
        }
    }
    INT show_dot = (flen > 0 || alt_form);
    char ebuf[12];
    INT elen = 0;
    if (use_exp) {
        ebuf[elen++] = upper ? 'E' : 'e';
        ebuf[elen++] = (exp10 < 0) ? '-' : '+';
        int32_t ae = (exp10 < 0) ? -exp10 : exp10;
        if (ae >= 100) {
            ebuf[elen++] = (char)('0' + (ae / 100) % 10);
        }
        ebuf[elen++] = (char)('0' + (ae / 10) % 10);
        ebuf[elen++] = (char)('0' + (ae % 10));
    }
    INT plen = (neg || sign_char != '\0') ? 1 : 0;
    INT total = plen + ilen + (show_dot ? 1 : 0) + flen + elen;
    INT pad = (width > total) ? (width - total) : 0;
    if (!flags_left && !flags_zero) {
        fmt_pad(o, ' ', pad);
    }
    if (neg) fmt_putc(o, '-');
    else if (sign_char != '\0') fmt_putc(o, sign_char);
    if (!flags_left && flags_zero) {
        fmt_pad(o, '0', pad);
    }
    for (INT i = 0; i < ilen; i++) fmt_putc(o, ibuf[i]);
    if (show_dot) fmt_putc(o, '.');
    for (INT i = 0; i < flen; i++) fmt_putc(o, fbuf[i]);
    for (INT i = 0; i < elen; i++) fmt_putc(o, ebuf[i]);
    if (flags_left) fmt_pad(o, ' ', pad);
}

WASM_EXPORT INT vsnprintf(char *buf, size_t size, const char *fmt, va_list ap) {
    fmt_out_t o;
    o.buf = buf;
    o.cap = size;
    o.len = 0u;
    if (!fmt) {
        g_errno = UCRT_EINVAL;
        return -1;
    }
    for (const char *p = fmt; *p != '\0'; p++) {
        if (*p != '%') {
            fmt_putc(&o, *p);
            continue;
        }
        p++;
        if (*p == '%') {
            fmt_putc(&o, '%');
            continue;
        }
        INT flags_left = 0;
        INT flags_zero = 0;
        INT alt_form = 0;
        char sign_char = '\0';
        for (;;) {
            if (*p == '-') flags_left = 1;
            else if (*p == '0') flags_zero = 1;
            else if (*p == '+') sign_char = '+';
            else if (*p == ' ') { if (sign_char != '+') sign_char = ' '; }
            else if (*p == '#') alt_form = 1;
            else break;
            p++;
        }
        INT width = 0;
        if (*p == '*') {
            width = va_arg(ap, INT);
            if (width < 0) {
                flags_left = 1;
                width = -width;
            }
            p++;
        } else {
            while (isdigit((BYTE)*p)) {
                width = width * 10 + (*p - '0');
                p++;
            }
        }
        INT has_prec = 0;
        INT prec = 0;
        if (*p == '.') {
            has_prec = 1;
            p++;
            if (*p == '*') {
                prec = va_arg(ap, INT);
                if (prec < 0) {
                    has_prec = 0;
                    prec = 0;
                }
                p++;
            } else {
                while (isdigit((BYTE)*p)) {
                    prec = prec * 10 + (*p - '0');
                    p++;
                }
            }
        }
        /* Length modifiers */
        INT len_mod = 0; /* -2=hh, -1=h, 0=none, 1=l, 2=ll/I64/j, 3=z/t/I32 */
        if (p[0] == 'h' && p[1] == 'h') { len_mod = -2; p += 2; }
        else if (p[0] == 'h') { len_mod = -1; p += 1; }
        else if (p[0] == 'l' && p[1] == 'l') { len_mod = 2; p += 2; }
        else if (p[0] == 'l') { len_mod = 1; p += 1; }
        else if (p[0] == 'z' || p[0] == 't') { len_mod = 3; p += 1; }
        else if (p[0] == 'j') { len_mod = 2; p += 1; }
        else if (p[0] == 'I' && p[1] == '6' && p[2] == '4') { len_mod = 2; p += 3; }
        else if (p[0] == 'I' && p[1] == '3' && p[2] == '2') { len_mod = 3; p += 3; }
        else if (p[0] == 'I') { len_mod = 3; p += 1; }

        char spec = *p;
        if (spec == '\0') {
            break;
        }
        switch (spec) {
            case 'd':
            case 'i': {
                LONGLONG sv;
                if (len_mod == 2) sv = va_arg(ap, LONGLONG);
                else if (len_mod == 1) sv = (LONGLONG)va_arg(ap, LONG);
                else if (len_mod == 3) sv = (LONGLONG)va_arg(ap, int32_t);
                else if (len_mod == -1) sv = (LONGLONG)(int16_t)va_arg(ap, INT);
                else if (len_mod == -2) sv = (LONGLONG)(int8_t)va_arg(ap, INT);
                else sv = (LONGLONG)va_arg(ap, INT);
                INT neg = (sv < 0LL);
                ULONGLONG uv = neg ? ((ULONGLONG)(-(sv + 1LL)) + 1ULL) : (ULONGLONG)sv;
                fmt_emit_uint(&o, uv, 10, 0, neg, sign_char, 0,
                              flags_left, flags_zero, width, prec, has_prec);
                break;
            }
            case 'u':
            case 'o':
            case 'x':
            case 'X': {
                ULONGLONG uv;
                if (len_mod == 2) uv = va_arg(ap, ULONGLONG);
                else if (len_mod == 1) uv = (ULONGLONG)va_arg(ap, ULONG);
                else if (len_mod == 3) uv = (ULONGLONG)va_arg(ap, size_t);
                else if (len_mod == -1) uv = (ULONGLONG)(uint16_t)va_arg(ap, UINT);
                else if (len_mod == -2) uv = (ULONGLONG)(uint8_t)va_arg(ap, UINT);
                else uv = (ULONGLONG)va_arg(ap, UINT);
                INT base = (spec == 'o') ? 8 : (spec == 'u' ? 10 : 16);
                INT upper = (spec == 'X');
                fmt_emit_uint(&o, uv, base, upper, 0, '\0', alt_form,
                              flags_left, flags_zero, width, prec, has_prec);
                break;
            }
            case 'p': {
                uintptr_t pv = (uintptr_t)va_arg(ap, void *);
                fmt_emit_uint(&o, (ULONGLONG)pv, 16, 1, 0, '\0', 0,
                              flags_left, 1, (width > 0 ? width : 8), 8, 1);
                break;
            }
            case 'c': {
                char ch = (char)(BYTE)va_arg(ap, INT);
                INT pad = (width > 1) ? (width - 1) : 0;
                if (!flags_left) fmt_pad(&o, ' ', pad);
                fmt_putc(&o, ch);
                if (flags_left) fmt_pad(&o, ' ', pad);
                break;
            }
            case 's': {
                const char *s = va_arg(ap, const char *);
                if (!s) s = "(null)";
                size_t slen = has_prec ? strnlen(s, (size_t)prec) : strlen(s);
                INT pad = (width > (INT)slen) ? (width - (INT)slen) : 0;
                if (!flags_left) fmt_pad(&o, ' ', pad);
                for (size_t i = 0u; i < slen; i++) fmt_putc(&o, s[i]);
                if (flags_left) fmt_pad(&o, ' ', pad);
                break;
            }
            case 'f':
            case 'F':
            case 'e':
            case 'E':
            case 'g':
            case 'G': {
                double dv = va_arg(ap, double);
                fmt_emit_float(&o, dv, spec, sign_char, alt_form,
                               flags_left, flags_zero, width, prec, has_prec);
                break;
            }
            case 'n': {
                INT *np = va_arg(ap, INT *);
                if (np) *np = (INT)o.len;
                break;
            }
            default:
                fmt_putc(&o, '%');
                fmt_putc(&o, spec);
                break;
        }
    }
    if (buf && size > 0u) {
        size_t nul = (o.len < size) ? o.len : (size - 1u);
        buf[nul] = '\0';
    }
    return (INT)o.len;
}

WASM_EXPORT INT _vsnprintf(char *buf, size_t size, const char *fmt, va_list ap) {
    return vsnprintf(buf, size, fmt, ap);
}

WASM_EXPORT INT snprintf(char *buf, size_t size, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    INT r = vsnprintf(buf, size, fmt, ap);
    va_end(ap);
    return r;
}

WASM_EXPORT INT _snprintf(char *buf, size_t size, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    INT r = vsnprintf(buf, size, fmt, ap);
    va_end(ap);
    return r;
}

WASM_EXPORT INT __stdio_common_vsprintf(ULONGLONG options, char *buf, size_t count,
                                        const char *fmt, void *locale, va_list ap) {
    (void)options;
    (void)locale;
    return vsnprintf(buf, count, fmt, ap);
}

/* ---- SEH / runtime helpers from coverageUcrt.ts ---- */

WASM_EXPORT INT _seh_filter_exe(ULONG code, void *info) {
    (void)code;
    (void)info;
    return 0;
}

WASM_EXPORT INT _seh_filter_dll(ULONG code, void *info) {
    (void)code;
    (void)info;
    return 0;
}

WASM_EXPORT void __std_type_info_destroy_list(void *head) {
    if (!head) {
        return;
    }
    uint32_t *hdr = (uint32_t *)head;
    uint32_t node = hdr[0];
    for (uint32_t i = 0u; node != 0u && i < 100000u; i++) {
        uint32_t *np = (uint32_t *)(uintptr_t)node;
        uint32_t next = np[0];
        ucrt_free(np);
        node = next;
    }
    hdr[0] = 0u;
    hdr[1] = 0u;
}

/* ---- Time / calendar routines (time/, UTC locale-neutral) ---- */

static INT is_leap_year(int32_t y) {
    return (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
}

static int32_t days_in_month(int32_t y, int32_t m) {
    static const int8_t mdays[12] = { 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31 };
    if (m == 1 && is_leap_year(y)) {
        return 29;
    }
    return mdays[m];
}

static int64_t days_from_civil(int64_t y, uint32_t m, uint32_t d) {
    y -= (m <= 2u);
    int64_t era = (y >= 0 ? y : y - 399) / 400;
    uint32_t yoe = (uint32_t)(y - era * 400);
    uint32_t doy = (153u * (m + (m > 2u ? (uint32_t)-3 : 9u)) + 2u) / 5u + d - 1u;
    uint32_t doe = yoe * 365u + yoe / 4u - yoe / 100u + doy;
    return era * 146097 + (int64_t)doe - 719468;
}

WASM_EXPORT errno_t _gmtime64_s(ucrt_tm *out, const int64_t *timer) {
    if (!out || !timer) {
        g_errno = UCRT_EINVAL;
        return UCRT_EINVAL;
    }
    int64_t t = *timer;
    int64_t days = t / 86400;
    int64_t rem = t % 86400;
    if (rem < 0) {
        rem += 86400;
        days--;
    }
    out->tm_hour = (int32_t)(rem / 3600);
    rem %= 3600;
    out->tm_min = (int32_t)(rem / 60);
    out->tm_sec = (int32_t)(rem % 60);

    int32_t wday = (int32_t)((days + 4) % 7);
    if (wday < 0) wday += 7;
    out->tm_wday = wday;

    /* Civil date from Unix epoch days (Howard Hinnant algorithm). */
    int64_t z = days + 719468;
    int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    uint32_t doe = (uint32_t)(z - era * 146097);
    uint32_t yoe = (doe - doe / 1460u + doe / 36524u - doe / 146096u) / 365u;
    int64_t y = (int64_t)yoe + era * 400;
    uint32_t doy = doe - (365u * yoe + yoe / 4u - yoe / 100u);
    uint32_t mp = (5u * doy + 2u) / 153u;
    uint32_t d = doy - (153u * mp + 2u) / 5u + 1u;
    uint32_t m = mp + (mp < 10u ? 3u : (uint32_t)-9);
    y += (m <= 2u);

    out->tm_year = (int32_t)(y - 1900);
    out->tm_mon = (int32_t)(m - 1u);
    out->tm_mday = (int32_t)d;
    int32_t yday = 0;
    for (int32_t i = 0; i < out->tm_mon; i++) {
        yday += days_in_month((int32_t)y, i);
    }
    out->tm_yday = yday + out->tm_mday - 1;
    out->tm_isdst = 0;
    return 0;
}

WASM_EXPORT int64_t _mkgmtime64(ucrt_tm *tm) {
    if (!tm) {
        g_errno = UCRT_EINVAL;
        return -1;
    }
    int64_t y = (int64_t)tm->tm_year + 1900;
    int64_t m = (int64_t)tm->tm_mon;
    if (m >= 12 || m < 0) {
        y += m / 12;
        m %= 12;
        if (m < 0) {
            m += 12;
            y--;
        }
    }
    int64_t days = days_from_civil(y, (uint32_t)(m + 1), 1u) + (int64_t)(tm->tm_mday - 1);
    int64_t secs = days * 86400
                 + (int64_t)tm->tm_hour * 3600
                 + (int64_t)tm->tm_min * 60
                 + (int64_t)tm->tm_sec;
    _gmtime64_s(tm, &secs);
    return secs;
}

WASM_EXPORT double _difftime64(int64_t end, int64_t start) {
    return (double)(end - start);
}

WASM_EXPORT size_t strftime(char *dst, size_t max_size, const char *fmt, const ucrt_tm *tm) {
    static const char *const wday_s[7] = { "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat" };
    static const char *const wday_l[7] = {
        "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"
    };
    static const char *const mon_s[12] = {
        "Jan", "Feb", "Mar", "Apr", "May", "Jun",
        "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
    };
    static const char *const mon_l[12] = {
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December"
    };
    if (!dst || max_size == 0u || !fmt || !tm) {
        return 0u;
    }
    fmt_out_t o;
    o.buf = dst;
    o.cap = max_size;
    o.len = 0u;
    for (const char *p = fmt; *p != '\0'; p++) {
        if (*p != '%') {
            fmt_putc(&o, *p);
            continue;
        }
        p++;
        if (*p == '\0') break;
        char sub[32];
        size_t slen = 0u;
        const char *str = NULL;
        switch (*p) {
            case '%': fmt_putc(&o, '%'); continue;
            case 'n': fmt_putc(&o, '\n'); continue;
            case 't': fmt_putc(&o, '\t'); continue;
            case 'Z': str = "UTC"; break;
            case 'a': str = (tm->tm_wday >= 0 && tm->tm_wday < 7) ? wday_s[tm->tm_wday] : "?"; break;
            case 'A': str = (tm->tm_wday >= 0 && tm->tm_wday < 7) ? wday_l[tm->tm_wday] : "?"; break;
            case 'b':
            case 'h': str = (tm->tm_mon >= 0 && tm->tm_mon < 12) ? mon_s[tm->tm_mon] : "?"; break;
            case 'B': str = (tm->tm_mon >= 0 && tm->tm_mon < 12) ? mon_l[tm->tm_mon] : "?"; break;
            case 'p': str = (tm->tm_hour < 12) ? "AM" : "PM"; break;
            case 'Y': slen = (size_t)snprintf(sub, sizeof(sub), "%04d", tm->tm_year + 1900); str = sub; break;
            case 'y': slen = (size_t)snprintf(sub, sizeof(sub), "%02d", (tm->tm_year + 1900) % 100); str = sub; break;
            case 'm': slen = (size_t)snprintf(sub, sizeof(sub), "%02d", tm->tm_mon + 1); str = sub; break;
            case 'd': slen = (size_t)snprintf(sub, sizeof(sub), "%02d", tm->tm_mday); str = sub; break;
            case 'e': slen = (size_t)snprintf(sub, sizeof(sub), "%2d", tm->tm_mday); str = sub; break;
            case 'H': slen = (size_t)snprintf(sub, sizeof(sub), "%02d", tm->tm_hour); str = sub; break;
            case 'I': {
                INT h12 = tm->tm_hour % 12;
                if (h12 == 0) h12 = 12;
                slen = (size_t)snprintf(sub, sizeof(sub), "%02d", h12);
                str = sub;
                break;
            }
            case 'M': slen = (size_t)snprintf(sub, sizeof(sub), "%02d", tm->tm_min); str = sub; break;
            case 'S': slen = (size_t)snprintf(sub, sizeof(sub), "%02d", tm->tm_sec); str = sub; break;
            case 'j': slen = (size_t)snprintf(sub, sizeof(sub), "%03d", tm->tm_yday + 1); str = sub; break;
            case 'w': slen = (size_t)snprintf(sub, sizeof(sub), "%d", tm->tm_wday); str = sub; break;
            case 'u': slen = (size_t)snprintf(sub, sizeof(sub), "%d", tm->tm_wday == 0 ? 7 : tm->tm_wday); str = sub; break;
            case 'F':
                slen = (size_t)snprintf(sub, sizeof(sub), "%04d-%02d-%02d",
                                        tm->tm_year + 1900, tm->tm_mon + 1, tm->tm_mday);
                str = sub;
                break;
            case 'T':
                slen = (size_t)snprintf(sub, sizeof(sub), "%02d:%02d:%02d",
                                        tm->tm_hour, tm->tm_min, tm->tm_sec);
                str = sub;
                break;
            case 'R':
                slen = (size_t)snprintf(sub, sizeof(sub), "%02d:%02d", tm->tm_hour, tm->tm_min);
                str = sub;
                break;
            default:
                fmt_putc(&o, '%');
                fmt_putc(&o, *p);
                continue;
        }
        if (str) {
            if (slen == 0u) slen = strlen(str);
            for (size_t i = 0u; i < slen; i++) {
                fmt_putc(&o, str[i]);
            }
        }
    }
    if (o.len >= max_size) {
        dst[0] = '\0';
        return 0u;
    }
    dst[o.len] = '\0';
    return o.len;
}

/* ---- UTF-8 <-> UTF-16LE encoding helpers ---- */

WASM_EXPORT size_t ucrt_utf8_to_utf16(const BYTE *src, size_t src_len,
                                      WCHAR *dst, size_t dst_cap) {
    size_t i = 0u;
    size_t out = 0u;
    while (i < src_len) {
        uint32_t cp;
        BYTE c0 = src[i];
        if (c0 < 0x80u) {
            cp = c0;
            i += 1u;
        } else if ((c0 & 0xE0u) == 0xC0u && i + 1u < src_len &&
                   (src[i + 1u] & 0xC0u) == 0x80u) {
            cp = ((uint32_t)(c0 & 0x1Fu) << 6) | (uint32_t)(src[i + 1u] & 0x3Fu);
            if (cp < 0x80u) cp = 0xFFFDu;
            i += 2u;
        } else if ((c0 & 0xF0u) == 0xE0u && i + 2u < src_len &&
                   (src[i + 1u] & 0xC0u) == 0x80u &&
                   (src[i + 2u] & 0xC0u) == 0x80u) {
            cp = ((uint32_t)(c0 & 0x0Fu) << 12) |
                 ((uint32_t)(src[i + 1u] & 0x3Fu) << 6) |
                 (uint32_t)(src[i + 2u] & 0x3Fu);
            if (cp < 0x800u || (cp >= 0xD800u && cp <= 0xDFFFu)) cp = 0xFFFDu;
            i += 3u;
        } else if ((c0 & 0xF8u) == 0xF0u && i + 3u < src_len &&
                   (src[i + 1u] & 0xC0u) == 0x80u &&
                   (src[i + 2u] & 0xC0u) == 0x80u &&
                   (src[i + 3u] & 0xC0u) == 0x80u) {
            cp = ((uint32_t)(c0 & 0x07u) << 18) |
                 ((uint32_t)(src[i + 1u] & 0x3Fu) << 12) |
                 ((uint32_t)(src[i + 2u] & 0x3Fu) << 6) |
                 (uint32_t)(src[i + 3u] & 0x3Fu);
            if (cp < 0x10000u || cp > 0x10FFFFu) cp = 0xFFFDu;
            i += 4u;
        } else {
            cp = 0xFFFDu;
            i += 1u;
        }
        if (cp <= 0xFFFFu) {
            if (dst && out < dst_cap) dst[out] = (WCHAR)cp;
            out++;
        } else {
            cp -= 0x10000u;
            if (dst && out + 1u < dst_cap) {
                dst[out]      = (WCHAR)(0xD800u + (cp >> 10));
                dst[out + 1u] = (WCHAR)(0xDC00u + (cp & 0x3FFu));
            }
            out += 2u;
        }
    }
    return out;
}

WASM_EXPORT size_t ucrt_utf16_to_utf8(const WCHAR *src, size_t src_len,
                                      BYTE *dst, size_t dst_cap) {
    size_t i = 0u;
    size_t out = 0u;
    while (i < src_len) {
        uint32_t cp = src[i++];
        if (cp >= 0xD800u && cp <= 0xDBFFu) {
            if (i < src_len && src[i] >= 0xDC00u && src[i] <= 0xDFFFu) {
                uint32_t lo = src[i++];
                cp = 0x10000u + (((cp - 0xD800u) << 10) | (lo - 0xDC00u));
            } else {
                cp = 0xFFFDu;
            }
        } else if (cp >= 0xDC00u && cp <= 0xDFFFu) {
            cp = 0xFFFDu;
        }
        if (cp < 0x80u) {
            if (dst && out < dst_cap) dst[out] = (BYTE)cp;
            out += 1u;
        } else if (cp < 0x800u) {
            if (dst && out + 1u < dst_cap) {
                dst[out]      = (BYTE)(0xC0u | (cp >> 6));
                dst[out + 1u] = (BYTE)(0x80u | (cp & 0x3Fu));
            }
            out += 2u;
        } else if (cp < 0x10000u) {
            if (dst && out + 2u < dst_cap) {
                dst[out]      = (BYTE)(0xE0u | (cp >> 12));
                dst[out + 1u] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
                dst[out + 2u] = (BYTE)(0x80u | (cp & 0x3Fu));
            }
            out += 3u;
        } else {
            if (dst && out + 3u < dst_cap) {
                dst[out]      = (BYTE)(0xF0u | (cp >> 18));
                dst[out + 1u] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
                dst[out + 2u] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
                dst[out + 3u] = (BYTE)(0x80u | (cp & 0x3Fu));
            }
            out += 4u;
        }
    }
    return out;
}
