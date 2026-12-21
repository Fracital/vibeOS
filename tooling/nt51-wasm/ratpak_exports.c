#include <windows.h>
#include <stdlib.h>
#include <string.h>
#include <ratpak.h>

TCHAR szDec[5] = { '.', 0 };
long nRadix = 10;

static uint16_t g_in_a[256];
static uint16_t g_in_b[256];
static char g_out_utf8[512];

static void utf8_to_utf16(const char *src, uint16_t *dst, size_t max_chars) {
    size_t i = 0;
    while (src[i] && i + 1 < max_chars) {
        dst[i] = (uint16_t)(unsigned char)src[i];
        i++;
    }
    dst[i] = 0;
}

static void rat_to_utf8(PRAT *pr, long radix, int fmt) {
    uint16_t *w = putrat(pr, (unsigned long)radix, fmt);
    size_t i = 0;
    if (w) {
        while (w[i] && i + 1 < sizeof(g_out_utf8)) {
            g_out_utf8[i] = (char)(w[i] & 0x7f);
            i++;
        }
    }
    g_out_utf8[i] = 0;
}

__attribute__((export_name("ratpak_init")))
void ratpak_init(long radix, long precision) {
    nRadix = radix;
    szDec[0] = '.';
    szDec[1] = 0;
    ChangeConstants(radix, precision);
}

__attribute__((export_name("ratpak_get_error")))
unsigned long ratpak_get_error(void) {
    return GetLastError();
}

__attribute__((export_name("ratpak_clear_error")))
void ratpak_clear_error(void) {
    SetLastError(0);
}

__attribute__((export_name("ratpak_eval_binary")))
const char *ratpak_eval_binary(int op, const char *a_str, const char *b_str, long radix, int precision) {
    SetLastError(0);
    utf8_to_utf16(a_str, g_in_a, 256);
    utf8_to_utf16(b_str, g_in_b, 256);
    BOOL neg_a = FALSE, neg_b = FALSE;
    const uint16_t *pa_s = g_in_a;
    const uint16_t *pb_s = g_in_b;
    if (*pa_s == '-') { neg_a = TRUE; pa_s++; }
    if (*pb_s == '-') { neg_b = TRUE; pb_s++; }
    PRAT ra = inrat(neg_a, (LPTSTR)pa_s, FALSE, (LPTSTR)L"");
    PRAT rb = inrat(neg_b, (LPTSTR)pb_s, FALSE, (LPTSTR)L"");
    if (!ra || !rb) {
        destroyrat(ra);
        destroyrat(rb);
        g_out_utf8[0] = 0;
        return g_out_utf8;
    }
    switch (op) {
        case 0: addrat(&ra, rb); break;
        case 1: subrat(&ra, rb); break;
        case 2: mulrat(&ra, rb); break;
        case 3: divrat(&ra, rb); break;
        case 4: powrat(&ra, rb); break;
        default: break;
    }
    rat_to_utf8(&ra, radix, FMT_FLOAT);
    destroyrat(ra);
    destroyrat(rb);
    return g_out_utf8;
}

__attribute__((export_name("ratpak_eval_unary")))
const char *ratpak_eval_unary(int op, const char *a_str, int angle_type, long radix, int precision) {
    (void)precision;
    SetLastError(0);
    utf8_to_utf16(a_str, g_in_a, 256);
    BOOL neg_a = FALSE;
    const uint16_t *pa_s = g_in_a;
    if (*pa_s == '-') { neg_a = TRUE; pa_s++; }
    PRAT ra = inrat(neg_a, (LPTSTR)pa_s, FALSE, (LPTSTR)L"");
    if (!ra) {
        g_out_utf8[0] = 0;
        return g_out_utf8;
    }
    switch (op) {
        case 0: factrat(&ra); break;
        case 1: sinanglerat(&ra, (ANGLE_TYPE)angle_type); break;
        case 2: cosanglerat(&ra, (ANGLE_TYPE)angle_type); break;
        case 3: tananglerat(&ra, (ANGLE_TYPE)angle_type); break;
        case 4: exprat(&ra); break;
        case 5: lograt(&ra); break;
        case 6: rootrat(&ra, rat_two); break;
        case 7:
            destroyrat(ra);
            ra = NULL;
            DUPRAT(ra, pi);
            break;
        default: break;
    }
    rat_to_utf8(&ra, radix, FMT_FLOAT);
    destroyrat(ra);
    return g_out_utf8;
}

__attribute__((export_name("ratpak_alloc_buf")))
void *ratpak_alloc_buf(size_t n) {
    return malloc(n);
}

__attribute__((export_name("ratpak_free_buf")))
void ratpak_free_buf(void *p) {
    free(p);
}
