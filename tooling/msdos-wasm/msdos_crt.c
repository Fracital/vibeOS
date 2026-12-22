#include "dos.h"
#include "stdio.h"
#include "stdlib.h"
#include "string.h"
#include "ctype.h"
#include "io.h"
#include "direct.h"
#include "conio.h"
#include "errno.h"
#include "sys/stat.h"

extern unsigned char __heap_base;
extern int __msdos_get_regs_ds(void);
extern int __msdos_get_regs_es(void);
extern int __msdos_get_version(void);

int errno = 0;
int _doserrno = 0;
unsigned char _osmajor = 4;
unsigned char _osminor = 0;

static size_t g_heap_off = 0;
static unsigned int g_rand_state = 1;
static unsigned int g_cur_drive = 3; /* C: */
static int g_exit_code = 0;
static int g_exited = 0;

/* Ring buffer for captured stdout/stderr so tests can inspect DOS output. */
#define MSDOS_OUT_CAP 4096
static char g_out_buf[MSDOS_OUT_CAP];
static size_t g_out_len = 0;

void __msdos_reset_stdout(void) {
    g_out_len = 0;
    g_out_buf[0] = '\0';
}

const char *__msdos_get_stdout_ptr(void) {
    return g_out_buf;
}

size_t __msdos_get_stdout_len(void) {
    return g_out_len;
}

int __msdos_get_exit_code(void) {
    return g_exit_code;
}

static void out_char(int c) {
    if (g_out_len + 1 < MSDOS_OUT_CAP) {
        g_out_buf[g_out_len++] = (char)c;
        g_out_buf[g_out_len] = '\0';
    }
}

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

void *calloc(size_t nmemb, size_t size) {
    size_t total = nmemb * size;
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

void exit(int status) { g_exit_code = status; g_exited = 1; }
void _exit(int status) { g_exit_code = status; g_exited = 1; }
void abort(void) { g_exit_code = 134; g_exited = 1; }

/* ctype */
int isalpha(int c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
int isupper(int c) { return c >= 'A' && c <= 'Z'; }
int islower(int c) { return c >= 'a' && c <= 'z'; }
int isdigit(int c) { return c >= '0' && c <= '9'; }
int isxdigit(int c) { return isdigit(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'); }
int isspace(int c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\v' || c == '\f'; }
int isalnum(int c) { return isalpha(c) || isdigit(c); }
int iscntrl(int c) { return (c >= 0 && c < 32) || c == 127; }
int isprint(int c) { return c >= 32 && c < 127; }
int isgraph(int c) { return c > 32 && c < 127; }
int ispunct(int c) { return isgraph(c) && !isalnum(c); }
int isascii(int c) { return (unsigned)c <= 127u; }
int toascii(int c) { return c & 127; }
__attribute__((weak)) int toupper(int c) { return (c >= 'a' && c <= 'z') ? (c - 32) : c; }
int tolower(int c) { return (c >= 'A' && c <= 'Z') ? (c + 32) : c; }

/* memory & string */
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

int memicmp(const void *a, const void *b, size_t n) {
    const unsigned char *pa = (const unsigned char *)a;
    const unsigned char *pb = (const unsigned char *)b;
    for (size_t i = 0; i < n; i++) {
        int ca = tolower(pa[i]), cb = tolower(pb[i]);
        if (ca != cb) return ca - cb;
    }
    return 0;
}

void *memchr(const void *s, int c, size_t n) {
    const unsigned char *p = (const unsigned char *)s;
    for (size_t i = 0; i < n; i++) {
        if (p[i] == (unsigned char)c) return (void *)(p + i);
    }
    return NULL;
}

void *memccpy(void *dst, const void *src, int c, size_t n) {
    unsigned char *d = (unsigned char *)dst;
    const unsigned char *s = (const unsigned char *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
        if (s[i] == (unsigned char)c) return d + i + 1;
    }
    return NULL;
}

size_t strlen(const char *s) {
    size_t n = 0;
    while (s[n]) n++;
    return n;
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

char *strncat(char *dst, const char *src, size_t n) {
    size_t len = strlen(dst);
    size_t i = 0;
    for (; i < n && src[i]; i++) dst[len + i] = src[i];
    dst[len + i] = 0;
    return dst;
}

int strcmp(const char *a, const char *b) {
    while (*a && *a == *b) { a++; b++; }
    return (int)(unsigned char)*a - (int)(unsigned char)*b;
}

int strncmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0; i < n; i++) {
        if (a[i] != b[i] || !a[i]) return (int)(unsigned char)a[i] - (int)(unsigned char)b[i];
    }
    return 0;
}

int stricmp(const char *a, const char *b) {
    while (*a && tolower((unsigned char)*a) == tolower((unsigned char)*b)) { a++; b++; }
    return tolower((unsigned char)*a) - tolower((unsigned char)*b);
}

__attribute__((weak)) int strcmpi(const char *a, const char *b) { return stricmp(a, b); }

int strnicmp(const char *a, const char *b, size_t n) {
    for (size_t i = 0; i < n; i++) {
        int ca = tolower((unsigned char)a[i]);
        int cb = tolower((unsigned char)b[i]);
        if (ca != cb || !a[i]) return ca - cb;
    }
    return 0;
}

char *strchr(const char *s, int c) {
    for (; *s; s++) if (*s == (char)c) return (char *)s;
    return c == 0 ? (char *)s : NULL;
}

char *strrchr(const char *s, int c) {
    char *last = NULL;
    for (; *s; s++) if (*s == (char)c) last = (char *)s;
    return c == 0 ? (char *)s : last;
}

char *strstr(const char *haystack, const char *needle) {
    if (!*needle) return (char *)haystack;
    size_t nlen = strlen(needle);
    for (; *haystack; haystack++) {
        if (strncmp(haystack, needle, nlen) == 0) return (char *)haystack;
    }
    return NULL;
}

size_t strspn(const char *s, const char *accept) {
    size_t n = 0;
    while (s[n] && strchr(accept, s[n])) n++;
    return n;
}

size_t strcspn(const char *s, const char *reject) {
    size_t n = 0;
    while (s[n] && !strchr(reject, s[n])) n++;
    return n;
}

__attribute__((weak)) char *strpbrk(const char *s, const char *accept) {
    for (; *s; s++) if (strchr(accept, *s)) return (char *)s;
    return NULL;
}

char *strtok(char *str, const char *delim) {
    static char *save = NULL;
    if (str) save = str;
    if (!save) return NULL;
    save += strspn(save, delim);
    if (!*save) return NULL;
    char *start = save;
    save += strcspn(save, delim);
    if (*save) *save++ = '\0';
    return start;
}

__attribute__((weak)) char *strupr(char *s) {
    for (char *p = s; *p; p++) *p = (char)toupper((unsigned char)*p);
    return s;
}

char *strlwr(char *s) {
    for (char *p = s; *p; p++) *p = (char)tolower((unsigned char)*p);
    return s;
}

char *strrev(char *s) {
    size_t len = strlen(s);
    for (size_t i = 0; i < len / 2; i++) {
        char tmp = s[i];
        s[i] = s[len - 1 - i];
        s[len - 1 - i] = tmp;
    }
    return s;
}

char *strdup(const char *s) {
    size_t n = strlen(s) + 1;
    char *p = (char *)malloc(n);
    if (p) memcpy(p, s, n);
    return p;
}

char *strerror(int errnum) {
    (void)errnum;
    return "error";
}

/* stdlib conversions */
int abs(int x) { return x < 0 ? -x : x; }
long labs(long x) { return x < 0 ? -x : x; }
int rand(void) { g_rand_state = g_rand_state * 1103515245u + 12345u; return (int)((g_rand_state >> 16) & 0x7fff); }
void srand(unsigned int seed) { g_rand_state = seed; }

long strtol(const char *s, char **endptr, int base) {
    while (isspace((unsigned char)*s)) s++;
    int neg = 0;
    if (*s == '-') { neg = 1; s++; }
    else if (*s == '+') s++;
    if (base == 0) {
        if (s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) { base = 16; s += 2; }
        else if (s[0] == '0') base = 8;
        else base = 10;
    } else if (base == 16 && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) {
        s += 2;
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
    if (endptr) *endptr = (char *)s;
    return neg ? -res : res;
}

unsigned long strtoul(const char *s, char **endptr, int base) {
    return (unsigned long)strtol(s, endptr, base);
}

int atoi(const char *s) { return (int)strtol(s, NULL, 10); }
long atol(const char *s) { return strtol(s, NULL, 10); }

char *ultoa(unsigned long val, char *buf, int radix) {
    if (radix < 2 || radix > 36) { buf[0] = 0; return buf; }
    char tmp[40];
    int n = 0;
    do {
        unsigned long d = val % (unsigned long)radix;
        tmp[n++] = (char)(d < 10 ? ('0' + d) : ('a' + d - 10));
        val /= (unsigned long)radix;
    } while (val > 0 && n < 39);
    int i = 0;
    while (n > 0) buf[i++] = tmp[--n];
    buf[i] = 0;
    return buf;
}

char *ltoa(long val, char *buf, int radix) {
    if (val < 0 && radix == 10) {
        buf[0] = '-';
        ultoa((unsigned long)(-(val + 1)) + 1u, buf + 1, radix);
        return buf;
    }
    return ultoa((unsigned long)val, buf, radix);
}

char *itoa(int val, char *buf, int radix) { return ltoa((long)val, buf, radix); }

void qsort(void *base, size_t nmemb, size_t size, int (*compar)(const void *, const void *)) {
    unsigned char *b = (unsigned char *)base;
    if (nmemb < 2 || size == 0) return;
    unsigned char tmp[64];
    for (size_t i = 0; i < nmemb - 1; i++) {
        for (size_t j = i + 1; j < nmemb; j++) {
            if (compar(b + i * size, b + j * size) > 0) {
                for (size_t k = 0; k < size; k += 64) {
                    size_t chunk = (size - k < 64) ? (size - k) : 64;
                    memcpy(tmp, b + i * size + k, chunk);
                    memcpy(b + i * size + k, b + j * size + k, chunk);
                    memcpy(b + j * size + k, tmp, chunk);
                }
            }
        }
    }
}

void *bsearch(const void *key, const void *base, size_t nmemb, size_t size, int (*compar)(const void *, const void *)) {
    const unsigned char *b = (const unsigned char *)base;
    size_t lo = 0, hi = nmemb;
    while (lo < hi) {
        size_t mid = lo + (hi - lo) / 2;
        int cmp = compar(key, b + mid * size);
        if (cmp == 0) return (void *)(b + mid * size);
        if (cmp < 0) hi = mid;
        else lo = mid + 1;
    }
    return NULL;
}

char *getenv(const char *name) { (void)name; return NULL; }
int putenv(const char *s) { (void)s; return 0; }
int system(const char *cmd) { (void)cmd; return -1; }

void _splitpath(const char *path, char *drive, char *dir, char *fname, char *ext) {
    if (drive) drive[0] = 0;
    if (dir) dir[0] = 0;
    if (fname) fname[0] = 0;
    if (ext) ext[0] = 0;
    if (!path) return;
    if (path[0] && path[1] == ':') {
        if (drive) { drive[0] = path[0]; drive[1] = ':'; drive[2] = 0; }
        path += 2;
    }
    const char *slash = strrchr(path, '\\');
    const char *fslash = strrchr(path, '/');
    if (fslash && (!slash || fslash > slash)) slash = fslash;
    if (slash) {
        size_t dlen = (size_t)(slash - path + 1);
        if (dir) { memcpy(dir, path, dlen); dir[dlen] = 0; }
        path = slash + 1;
    }
    const char *dot = strrchr(path, '.');
    if (dot) {
        size_t flen = (size_t)(dot - path);
        if (fname) { memcpy(fname, path, flen); fname[flen] = 0; }
        if (ext) strcpy(ext, dot);
    } else if (fname) {
        strcpy(fname, path);
    }
}

void _makepath(char *path, const char *drive, const char *dir, const char *fname, const char *ext) {
    path[0] = 0;
    if (drive && drive[0]) strcat(path, drive);
    if (dir && dir[0]) strcat(path, dir);
    if (fname && fname[0]) strcat(path, fname);
    if (ext && ext[0]) strcat(path, ext);
}

/* stdio */
static FILE g_stdin = { 0, 1, 0, 0, NULL, 0, 0 };
static FILE g_stdout = { 1, 0, 0, 1, NULL, 0, 0 };
static FILE g_stderr = { 2, 0, 0, 1, NULL, 0, 0 };
FILE *stdin = &g_stdin;
FILE *stdout = &g_stdout;
FILE *stderr = &g_stderr;

FILE *fopen(const char *path, const char *mode) { (void)path; (void)mode; errno = ENOENT; return NULL; }
FILE *freopen(const char *path, const char *mode, FILE *stream) { (void)path; (void)mode; (void)stream; return NULL; }
int fclose(FILE *stream) { (void)stream; return 0; }
int fflush(FILE *stream) { (void)stream; return 0; }
size_t fread(void *ptr, size_t size, size_t nmemb, FILE *stream) { (void)ptr; (void)size; (void)nmemb; if (stream) stream->eof = 1; return 0; }
size_t fwrite(const void *ptr, size_t size, size_t nmemb, FILE *stream) {
    size_t total = size * nmemb;
    if (stream == stdout || stream == stderr) {
        const unsigned char *p = (const unsigned char *)ptr;
        for (size_t i = 0; i < total; i++) out_char(p[i]);
    }
    return nmemb;
}
int fgetc(FILE *stream) { if (stream) stream->eof = 1; return EOF; }
int getc(FILE *stream) { return fgetc(stream); }
int getchar(void) { return EOF; }
int fputc(int c, FILE *stream) { if (stream == stdout || stream == stderr) out_char(c); return c; }
int putc(int c, FILE *stream) { return fputc(c, stream); }
int putchar(int c) { out_char(c); return c; }
char *fgets(char *s, int size, FILE *stream) { (void)s; (void)size; if (stream) stream->eof = 1; return NULL; }
int fputs(const char *s, FILE *stream) {
    if (!s) return 0;
    if (stream == stdout || stream == stderr) {
        while (*s) out_char(*s++);
    }
    return 0;
}
int puts(const char *s) { fputs(s, stdout); out_char('\n'); return 0; }
int ungetc(int c, FILE *stream) { (void)stream; return c; }
int fseek(FILE *stream, long offset, int whence) { (void)stream; (void)offset; (void)whence; return 0; }
long ftell(FILE *stream) { (void)stream; return 0; }
void rewind(FILE *stream) { (void)stream; }
int feof(FILE *stream) { return stream ? stream->eof : 1; }
int ferror(FILE *stream) { return stream ? stream->err : 0; }
void clearerr(FILE *stream) { if (stream) { stream->eof = 0; stream->err = 0; } }
int remove(const char *path) { (void)path; return -1; }
int unlink(const char *path) { (void)path; return -1; }
int rename(const char *oldpath, const char *newpath) { (void)oldpath; (void)newpath; return -1; }
void perror(const char *s) { if (s) { fputs(s, stderr); fputs(": error\n", stderr); } }
int fileno(FILE *stream) { return stream ? stream->fd : -1; }

static void emit_ch(void (*sink)(char, void *), void *ctx, char c, int *count) {
    sink(c, ctx);
    (*count)++;
}

static int format_to(void (*sink)(char, void *), void *ctx, const char *fmt, va_list ap) {
    int count = 0;
    for (; *fmt; fmt++) {
        if (*fmt != '%') { emit_ch(sink, ctx, *fmt, &count); continue; }
        fmt++;
        int is_long = 0;
        if (*fmt == '-') fmt++;
        while (isdigit((unsigned char)*fmt)) fmt++;
        if (*fmt == '.') { fmt++; while (isdigit((unsigned char)*fmt)) fmt++; }
        if (*fmt == 'l') { is_long = 1; fmt++; }
        if (!*fmt) break;
        char num[40];
        if (*fmt == 'd' || *fmt == 'i') {
            long v = is_long ? va_arg(ap, long) : (long)va_arg(ap, int);
            ltoa(v, num, 10);
            for (char *p = num; *p; p++) emit_ch(sink, ctx, *p, &count);
        } else if (*fmt == 'u') {
            unsigned long v = is_long ? va_arg(ap, unsigned long) : (unsigned long)va_arg(ap, unsigned int);
            ultoa(v, num, 10);
            for (char *p = num; *p; p++) emit_ch(sink, ctx, *p, &count);
        } else if (*fmt == 'x' || *fmt == 'X' || *fmt == 'p') {
            unsigned long v = is_long ? va_arg(ap, unsigned long) : (unsigned long)va_arg(ap, unsigned int);
            ultoa(v, num, 16);
            if (*fmt == 'X') strupr(num);
            for (char *p = num; *p; p++) emit_ch(sink, ctx, *p, &count);
        } else if (*fmt == 's') {
            const char *s = va_arg(ap, const char *);
            if (!s) s = "(null)";
            while (*s) emit_ch(sink, ctx, *s++, &count);
        } else if (*fmt == 'c') {
            emit_ch(sink, ctx, (char)va_arg(ap, int), &count);
        } else {
            emit_ch(sink, ctx, *fmt, &count);
        }
    }
    return count;
}

static void sink_buf(char c, void *ctx) {
    char **p = (char **)ctx;
    *(*p)++ = c;
}

static void sink_out(char c, void *ctx) {
    (void)ctx;
    out_char((unsigned char)c);
}

int vsprintf(char *buf, const char *fmt, va_list ap) {
    char *p = buf;
    int n = format_to(sink_buf, &p, fmt, ap);
    *p = '\0';
    return n;
}

int sprintf(char *buf, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    int n = vsprintf(buf, fmt, ap);
    va_end(ap);
    return n;
}

int vprintf(const char *fmt, va_list ap) {
    return format_to(sink_out, NULL, fmt, ap);
}

int vfprintf(FILE *stream, const char *fmt, va_list ap) {
    (void)stream;
    return format_to(sink_out, NULL, fmt, ap);
}

int printf(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    int n = vprintf(fmt, ap);
    va_end(ap);
    return n;
}

int fprintf(FILE *stream, const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    int n = vfprintf(stream, fmt, ap);
    va_end(ap);
    return n;
}

int sscanf(const char *str, const char *fmt, ...) { (void)str; (void)fmt; return 0; }

/* io / direct / stat */
int open(const char *path, int oflag, ...) { (void)path; (void)oflag; return -1; }
int close(int fd) { (void)fd; return 0; }
int read(int fd, void *buf, unsigned int count) { (void)fd; (void)buf; (void)count; return 0; }
int write(int fd, const void *buf, unsigned int count) {
    if (fd == 1 || fd == 2) {
        const unsigned char *p = (const unsigned char *)buf;
        for (unsigned int i = 0; i < count; i++) out_char(p[i]);
        return (int)count;
    }
    return -1;
}
__attribute__((weak)) long lseek(int fd, long offset, int whence) { (void)fd; (void)offset; (void)whence; return 0; }
int isatty(int fd) { return fd >= 0 && fd <= 2; }
int access(const char *path, int mode) { (void)path; (void)mode; return -1; }
int chmod(const char *path, int pmode) { (void)path; (void)pmode; return 0; }
long filelength(int fd) { (void)fd; return 0; }
int dup(int fd) { return fd; }
int dup2(int fd1, int fd2) { (void)fd2; return fd1; }
char *getcwd(char *buf, int size) {
    if (!buf || size < 4) return NULL;
    buf[0] = 'C'; buf[1] = ':'; buf[2] = '\\'; buf[3] = '\0';
    return buf;
}
int chdir(const char *path) { (void)path; return 0; }
int mkdir(const char *path) { (void)path; return 0; }
int rmdir(const char *path) { (void)path; return 0; }
int chdrive(int drive) { g_cur_drive = (unsigned)drive; return 0; }
int getdrive(void) { return (int)g_cur_drive; }
int stat(const char *path, struct stat *buf) { (void)path; if (buf) memset(buf, 0, sizeof(*buf)); return -1; }
int fstat(int fd, struct stat *buf) { (void)fd; if (buf) memset(buf, 0, sizeof(*buf)); return -1; }

/* conio */
int kbhit(void) { return 0; }
int getch(void) { return 0; }
int getche(void) { return 0; }
int putch(int c) { out_char(c); return c; }
int ungetch(int c) { return c; }
int cputs(const char *s) { return fputs(s, stdout); }
char *cgets(char *buf) { if (buf) buf[0] = 0; return buf; }
int cprintf(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    int n = vprintf(fmt, ap);
    va_end(ap);
    return n;
}

/* DOS interrupt / register simulation */
static unsigned char g_case_table[4] = { 0 };
static unsigned char g_dbcs_table[4] = { 0, 0, 0, 0 };

int intdos(union REGS *inregs, union REGS *outregs) {
    if (outregs && inregs) *outregs = *inregs;
    if (!inregs || !outregs) return 0;
    unsigned char ah = inregs->h.ah;
    outregs->x.cflag = 0;
    switch (ah) {
        case 0x19: /* Get current drive */
            outregs->h.al = (unsigned char)(g_cur_drive > 0 ? g_cur_drive - 1 : 2);
            break;
        case 0x0e: /* Select default drive */
            g_cur_drive = (unsigned int)inregs->h.dl + 1;
            outregs->h.al = 26;
            break;
        case 0x30: /* Get DOS version -> 4.00 */
            outregs->h.al = 4;
            outregs->h.ah = 0;
            outregs->x.bx = 0;
            outregs->x.cx = 0;
            break;
        case 0x38: /* Get country info (no-op casecall) */
            break;
        case 0x63: /* Get DBCS lead byte table */
            outregs->x.si = (unsigned short)((unsigned long)g_dbcs_table & 0xffffu);
            break;
        case 0x02: /* Display character */
            out_char(inregs->h.dl);
            break;
        case 0x09: { /* Display $-terminated string */
            const char *s = (const char *)(unsigned long)inregs->x.dx;
            if (s) {
                for (int i = 0; i < 256 && s[i] != '$'; i++) out_char(s[i]);
            }
            break;
        }
        default:
            outregs->x.ax = 0;
            break;
    }
    return (int)outregs->x.ax;
}

int intdosx(union REGS *inregs, union REGS *outregs, struct SREGS *segregs) {
    if (segregs) {
        segregs->ds = (unsigned short)__msdos_get_regs_ds();
        segregs->es = (unsigned short)__msdos_get_regs_es();
        segregs->cs = 0;
        segregs->ss = 0;
    }
    return intdos(inregs, outregs);
}

int int86(int intno, union REGS *inregs, union REGS *outregs) {
    if (intno == 0x21) return intdos(inregs, outregs);
    if (outregs && inregs) *outregs = *inregs;
    if (outregs) outregs->x.cflag = 0;
    return outregs ? (int)outregs->x.ax : 0;
}

int int86x(int intno, union REGS *inregs, union REGS *outregs, struct SREGS *segregs) {
    if (intno == 0x21) return intdosx(inregs, outregs, segregs);
    if (segregs) segread(segregs);
    return int86(intno, inregs, outregs);
}

int bdos(int dosfn, unsigned int dxarg, unsigned int alarg) {
    union REGS r;
    memset(&r, 0, sizeof(r));
    r.h.ah = (unsigned char)(dosfn & 0xff);
    r.h.al = (unsigned char)(alarg & 0xff);
    r.x.dx = (unsigned short)(dxarg & 0xffff);
    return intdos(&r, &r);
}

void segread(struct SREGS *segregs) {
    if (!segregs) return;
    segregs->cs = 0;
    segregs->ss = 0;
    segregs->ds = (unsigned short)__msdos_get_regs_ds();
    segregs->es = (unsigned short)__msdos_get_regs_es();
}

void movedata(unsigned srcseg, unsigned srcoff, unsigned dstseg, unsigned dstoff, unsigned int nbytes) {
    (void)srcseg; (void)srcoff; (void)dstseg; (void)dstoff; (void)nbytes;
}

unsigned _dos_findfirst(const char *path, unsigned attr, struct find_t *fileinfo) {
    (void)path; (void)attr;
    if (fileinfo) memset(fileinfo, 0, sizeof(*fileinfo));
    return 18; /* no more files */
}
unsigned _dos_findnext(struct find_t *fileinfo) { (void)fileinfo; return 18; }
unsigned _dos_getfileattr(const char *path, unsigned *attr) { (void)path; if (attr) *attr = 0; return 2; }
unsigned _dos_setfileattr(const char *path, unsigned attr) { (void)path; (void)attr; return 0; }
unsigned _dos_getdiskfree(unsigned drive, struct diskfree_t *ds) {
    (void)drive;
    if (ds) {
        ds->total_clusters = 1024;
        ds->avail_clusters = 512;
        ds->sectors_per_cluster = 4;
        ds->bytes_per_sector = 512;
    }
    return 0;
}
void _dos_getdrive(unsigned *drive) { if (drive) *drive = g_cur_drive; }
void _dos_setdrive(unsigned drive, unsigned *drives) { g_cur_drive = drive; if (drives) *drives = 26; }
unsigned _dos_getdate(struct dosdate_t *date) {
    if (date) { date->day = 1; date->month = 1; date->year = 1988; date->dayofweek = 5; }
    return 0;
}
unsigned _dos_gettime(struct dostime_t *t) {
    if (t) { t->hour = 0; t->minute = 0; t->second = 0; t->hsecond = 0; }
    return 0;
}
unsigned _dos_allocmem(unsigned size, unsigned *seg) { (void)size; if (seg) *seg = 0; return 8; }
unsigned _dos_freemem(unsigned seg) { (void)seg; return 0; }
unsigned inpw(unsigned port) { (void)port; return 0; }
unsigned outpw(unsigned port, unsigned value) { (void)port; return value; }
void sleep(unsigned seconds) { (void)seconds; }
