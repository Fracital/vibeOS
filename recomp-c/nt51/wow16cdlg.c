/*
 * NT 5.1 (Windows XP SP1) WOW16 COMMDLG16 (base/mvdm/wow16/commdlg) core
 * routines ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/commdlg/commdlg.h:
 *       OPENFILENAME (Win16 packed size 72B, Win32 76B),
 *       CHOOSECOLOR  (Win16 packed size 32B, Win32 36B),
 *       FINDREPLACE  (Win16 packed size 36B, Win32 40B),
 *       CHOOSEFONT   (Win16 packed size 46B, Win32 60B),
 *       PRINTDLG     (Win16 packed size 52B, Win32 66B),
 *       DEVNAMES     (8B),
 *       OFN_*, CC_*, FR_*, CF_*, PD_* flag bit definitions,
 *       CD_LBSEL* notify constants, DN_DEFAULTPRN.
 *   - base/mvdm/wow16/commdlg/colordlg.h:
 *       NUM_BASIC_COLORS (48), NUM_CUSTOM_COLORS (16), DLG_COLOR (10).
 *   - base/mvdm/wow16/commdlg/parse.h & parse.c:
 *       PARSE_* error codes (-1..-13), ParseFile DOS 8.3 path validator,
 *       GetFileTitle wildcard check and length calculation.
 *   - base/mvdm/wow16/commdlg/dlgs.c:
 *       CommDlgExtendedError / dwExtError state.
 *   - shell/comdlg32/color.h & color2.c:
 *       RANGE/HLSMAX (240), RGBMAX (255), UNDEFINED (160),
 *       RGBtoHLS, HueToRGB, HLStoRGB.
 *   - shell/comdlg32/find.c:
 *       FR_DOWN / FR_WHOLEWORD / FR_MATCHCASE / FR_REPLACEALL semantics.
 *
 * Zero imports. Plain ASCII only. Static buffers avoid wasm32 64 KiB stack
 * limit. All 8-bit parameters use uint32_t to prevent signext i8 ABI bugs.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Basic constants ---- */

#define HLS_RANGE            240u
#define HLSMAX               HLS_RANGE
#define RGBMAX               255u
#define HLS_UNDEFINED        ((HLSMAX * 2u) / 3u) /* 160 */

#define NUM_BASIC_COLORS     48u
#define NUM_CUSTOM_COLORS    16u

/* Extended error codes (public/sdk/inc/cderr.h) */
#define CDERR_GENERALCODES     0x0000u
#define CDERR_STRUCTSIZE       0x0001u
#define CDERR_INITIALIZATION   0x0002u
#define CDERR_NOTEMPLATE       0x0003u
#define CDERR_NOHINSTANCE      0x0004u
#define CDERR_NOHOOK           0x000Bu
#define PDERR_PRINTERCODES     0x1000u
#define PDERR_SETUPFAILURE     0x1001u
#define PDERR_INITFAILURE      0x1007u
#define PDERR_NODEVICES        0x1008u
#define CFERR_CHOOSEFONTCODES  0x2000u
#define CFERR_NOFONTS          0x2001u
#define CFERR_MAXLESSTHANMIN   0x2002u
#define FNERR_FILENAMECODES    0x3000u
#define FNERR_SUBCLASSFAILURE  0x3001u
#define FNERR_INVALIDFILENAME  0x3002u
#define FRERR_FINDREPLACECODES 0x4000u
#define FRERR_BUFFERLENGTHZERO 0x4001u

/* Struct kinds */
#define CDLG_STRUCT_OFN  0u
#define CDLG_STRUCT_CC   1u
#define CDLG_STRUCT_FR   2u
#define CDLG_STRUCT_CF   3u
#define CDLG_STRUCT_PD   4u
#define CDLG_STRUCT_DN   5u

/*
 * Win16 (#pragma pack(1)) struct sizes derived from
 * base/mvdm/wow16/commdlg/commdlg.h (DWORD=4, HWND/HINST/HGLOBAL/HDC/UINT=2,
 * far pointers/LPARAM=4):
 */
#define SIZEOF_OFN16  72u
#define SIZEOF_CC16   32u
#define SIZEOF_FR16   36u
#define SIZEOF_CF16   46u
#define SIZEOF_PD16   52u
#define SIZEOF_DN16    8u

/* Win32 ANSI struct sizes (NT 4.0 / NT 5.1) */
#define SIZEOF_OFN32  76u
#define SIZEOF_CC32   36u
#define SIZEOF_FR32   40u
#define SIZEOF_CF32   60u
#define SIZEOF_PD32   66u
#define SIZEOF_DN32    8u

/* OFN_* flags (commdlg.h) */
#define OFN_READONLY             0x00000001u
#define OFN_OVERWRITEPROMPT      0x00000002u
#define OFN_HIDEREADONLY         0x00000004u
#define OFN_NOCHANGEDIR          0x00000008u
#define OFN_SHOWHELP             0x00000010u
#define OFN_ENABLEHOOK           0x00000020u
#define OFN_ENABLETEMPLATE       0x00000040u
#define OFN_ENABLETEMPLATEHANDLE 0x00000080u
#define OFN_NOVALIDATE           0x00000100u
#define OFN_ALLOWMULTISELECT     0x00000200u
#define OFN_EXTENSIONDIFFERENT   0x00000400u
#define OFN_PATHMUSTEXIST        0x00000800u
#define OFN_FILEMUSTEXIST        0x00001000u
#define OFN_CREATEPROMPT         0x00002000u
#define OFN_SHAREAWARE           0x00004000u
#define OFN_NOREADONLYRETURN     0x00008000u
#define OFN_NOTESTFILECREATE     0x00010000u
#define OFN_KNOWN_MASK           0x0001FFFFu

/* CC_* flags (commdlg.h) */
#define CC_RGBINIT               0x00000001u
#define CC_FULLOPEN              0x00000002u
#define CC_PREVENTFULLOPEN       0x00000004u
#define CC_SHOWHELP              0x00000008u
#define CC_ENABLEHOOK            0x00000010u
#define CC_ENABLETEMPLATE        0x00000020u
#define CC_ENABLETEMPLATEHANDLE  0x00000040u
#define CC_KNOWN_MASK            0x0000007Fu

/* FR_* flags (commdlg.h) */
#define FR_DOWN                  0x00000001u
#define FR_WHOLEWORD             0x00000002u
#define FR_MATCHCASE             0x00000004u
#define FR_FINDNEXT              0x00000008u
#define FR_REPLACE               0x00000010u
#define FR_REPLACEALL            0x00000020u
#define FR_DIALOGTERM            0x00000040u
#define FR_SHOWHELP              0x00000080u
#define FR_ENABLEHOOK            0x00000100u
#define FR_ENABLETEMPLATE        0x00000200u
#define FR_NOUPDOWN              0x00000400u
#define FR_NOMATCHCASE           0x00000800u
#define FR_NOWHOLEWORD           0x00001000u
#define FR_ENABLETEMPLATEHANDLE  0x00002000u
#define FR_HIDEUPDOWN            0x00004000u
#define FR_HIDEMATCHCASE         0x00008000u
#define FR_HIDEWHOLEWORD         0x00010000u
#define FR_KNOWN_MASK            0x0001FFFFu

/* CF_* flags (commdlg.h) */
#define CF_SCREENFONTS           0x00000001u
#define CF_PRINTERFONTS          0x00000002u
#define CF_BOTH                  (CF_SCREENFONTS | CF_PRINTERFONTS)
#define CF_SHOWHELP              0x00000004u
#define CF_ENABLEHOOK            0x00000008u
#define CF_ENABLETEMPLATE        0x00000010u
#define CF_ENABLETEMPLATEHANDLE  0x00000020u
#define CF_INITTOLOGFONTSTRUCT   0x00000040u
#define CF_USESTYLE              0x00000080u
#define CF_EFFECTS               0x00000100u
#define CF_APPLY                 0x00000200u
#define CF_ANSIONLY              0x00000400u
#define CF_NOVECTORFONTS         0x00000800u
#define CF_NOSIMULATIONS         0x00001000u
#define CF_LIMITSIZE             0x00002000u
#define CF_FIXEDPITCHONLY        0x00004000u
#define CF_WYSIWYG               0x00008000u
#define CF_FORCEFONTEXIST        0x00010000u
#define CF_SCALABLEONLY          0x00020000u
#define CF_TTONLY                0x00040000u
#define CF_NOFACESEL             0x00080000u
#define CF_NOSTYLESEL            0x00100000u
#define CF_NOSIZESEL             0x00200000u
#define CF_KNOWN_MASK            0x003FFFFFu

/* PD_* flags (commdlg.h) */
#define PD_ALLPAGES                  0x00000000u
#define PD_SELECTION                 0x00000001u
#define PD_PAGENUMS                  0x00000002u
#define PD_NOSELECTION               0x00000004u
#define PD_NOPAGENUMS                0x00000008u
#define PD_COLLATE                   0x00000010u
#define PD_PRINTTOFILE               0x00000020u
#define PD_PRINTSETUP                0x00000040u
#define PD_NOWARNING                 0x00000080u
#define PD_RETURNDC                  0x00000100u
#define PD_RETURNIC                  0x00000200u
#define PD_RETURNDEFAULT             0x00000400u
#define PD_SHOWHELP                  0x00000800u
#define PD_ENABLEPRINTHOOK           0x00001000u
#define PD_ENABLESETUPHOOK           0x00002000u
#define PD_ENABLEPRINTTEMPLATE       0x00004000u
#define PD_ENABLESETUPTEMPLATE       0x00008000u
#define PD_ENABLEPRINTTEMPLATEHANDLE 0x00010000u
#define PD_ENABLESETUPTEMPLATEHANDLE 0x00020000u
#define PD_USEDEVMODECOPIES          0x00040000u
#define PD_DISABLEPRINTTOFILE        0x00080000u
#define PD_HIDEPRINTTOFILE           0x00100000u
#define PD_KNOWN_MASK                0x001FFFFFu

/* ParseFile error codes (base/mvdm/wow16/commdlg/parse.h) */
#define PARSE_DIRECTORYNAME     (-1)
#define PARSE_INVALIDDRIVE      (-2)
#define PARSE_INVALIDPERIOD     (-3)
#define PARSE_MISSINGDIRCHAR    (-4)
#define PARSE_INVALIDCHAR       (-5)
#define PARSE_INVALIDDIRCHAR    (-6)
#define PARSE_INVALIDSPACE      (-7)
#define PARSE_EXTENTIONTOOLONG  (-8)
#define PARSE_FILETOOLONG       (-9)
#define PARSE_EMPTYSTRING       (-10)
#define PARSE_WILDCARDINDIR     (-11)
#define PARSE_WILDCARDINFILE    (-12)
#define PARSE_INVALIDNETPATH    (-13)

/* Classifier category bits returned by wow16_cdlg_classify_*_flags */
#define CLS_HAS_HELP            0x0001u
#define CLS_HAS_HOOK            0x0002u
#define CLS_HAS_TEMPLATE        0x0004u
#define CLS_HAS_TEMPLATE_HANDLE 0x0008u
#define CLS_HAS_UNKNOWN         0x0010u
#define CLS_MODE_PRIMARY        0x0100u
#define CLS_MODE_SECONDARY      0x0200u
#define CLS_HAS_CONFLICT        0x8000u

/* ---- Static module state and scratch buffers ---- */

#define IN_BUF_CAP   4096u
#define OUT_BUF_CAP  1024u

static uint8_t  g_in_buf[IN_BUF_CAP];
static uint8_t  g_out_buf[OUT_BUF_CAP];
static uint32_t g_last_hue = HLS_UNDEFINED;
static uint32_t g_last_lum = 0u;
static uint32_t g_last_sat = 0u;
static uint32_t g_ext_error = 0u;

/* ---- Freestanding helpers (no libc memcpy/memset) ---- */

static uint32_t cdlg_tolower(uint32_t ch) {
    if (ch >= (uint32_t)'A' && ch <= (uint32_t)'Z') {
        return ch + 32u;
    }
    return ch;
}

static uint32_t cdlg_is_word_char(uint32_t ch) {
    if (ch >= (uint32_t)'a' && ch <= (uint32_t)'z') {
        return 1u;
    }
    if (ch >= (uint32_t)'A' && ch <= (uint32_t)'Z') {
        return 1u;
    }
    if (ch >= (uint32_t)'0' && ch <= (uint32_t)'9') {
        return 1u;
    }
    return (ch == (uint32_t)'_') ? 1u : 0u;
}

static uint32_t cdlg_make_long(int32_t lo, int32_t hi) {
    return ((uint32_t)(uint16_t)lo) | (((uint32_t)(uint16_t)hi) << 16);
}

WASM_EXPORT uint8_t *wow16_cdlg_buf_ptr(void) {
    return g_in_buf;
}

WASM_EXPORT uint32_t wow16_cdlg_buf_cap(void) {
    return IN_BUF_CAP;
}

WASM_EXPORT uint8_t *wow16_cdlg_out_ptr(void) {
    return g_out_buf;
}

WASM_EXPORT uint32_t wow16_cdlg_out_cap(void) {
    return OUT_BUF_CAP;
}

WASM_EXPORT void wow16_cdlg_set_ext_error(uint32_t err) {
    g_ext_error = err;
}

WASM_EXPORT uint32_t wow16_cdlg_ext_error(void) {
    return g_ext_error;
}

WASM_EXPORT uint32_t wow16_cdlg_hls_constants(uint32_t which) {
    switch (which) {
        case 0u: return HLS_RANGE;
        case 1u: return RGBMAX;
        case 2u: return HLS_UNDEFINED;
        case 3u: return NUM_BASIC_COLORS;
        case 4u: return NUM_CUSTOM_COLORS;
        default: return 0u;
    }
}

/* ---- RGB <-> HLS conversion (shell/comdlg32/color2.c) ---- */

WASM_EXPORT uint32_t wow16_cdlg_last_hue(void) { return g_last_hue; }
WASM_EXPORT uint32_t wow16_cdlg_last_lum(void) { return g_last_lum; }
WASM_EXPORT uint32_t wow16_cdlg_last_sat(void) { return g_last_sat; }

/* Mirrors RgbInvertRgb in wow16/commdlg/privcomd.h & shell/comdlg32/dlgs.c. */
WASM_EXPORT uint32_t wow16_cdlg_rgb_invert(uint32_t rgb) {
    uint32_t r = rgb & 0xFFu;
    uint32_t g = (rgb >> 8) & 0xFFu;
    uint32_t b = (rgb >> 16) & 0xFFu;
    return (b) | (g << 8) | (r << 16);
}

/*
 * Exact integer RGBtoHLS matching shell/comdlg32/color2.c.
 * Returns packed (hue & 0xFFFF) | ((lum & 0xFF) << 16) | ((sat & 0xFF) << 24).
 */
WASM_EXPORT uint32_t wow16_cdlg_rgb_to_hls_parts(uint32_t r_in, uint32_t g_in, uint32_t b_in) {
    uint32_t r = r_in & 0xFFu;
    uint32_t g = g_in & 0xFFu;
    uint32_t b = b_in & 0xFFu;
    uint32_t c_max = r;
    uint32_t c_min = r;
    uint32_t c_sum;
    uint32_t c_dif;
    uint32_t lum;
    uint32_t sat;
    int32_t hue;

    if (g > c_max) c_max = g;
    if (b > c_max) c_max = b;
    if (g < c_min) c_min = g;
    if (b < c_min) c_min = b;

    c_sum = c_max + c_min;
    lum = ((c_sum * HLSMAX) + RGBMAX) / (2u * RGBMAX);

    c_dif = c_max - c_min;
    if (c_dif == 0u) {
        sat = 0u;
        hue = (int32_t)HLS_UNDEFINED;
    } else {
        int32_t r_delta;
        int32_t g_delta;
        int32_t b_delta;

        if (lum <= (HLSMAX / 2u)) {
            sat = ((c_dif * HLSMAX) + (c_sum / 2u)) / c_sum;
        } else {
            uint32_t denom = (2u * RGBMAX) - c_sum;
            sat = ((c_dif * HLSMAX) + (denom / 2u)) / denom;
        }

        r_delta = (int32_t)((((c_max - r) * (HLSMAX / 6u)) + (c_dif / 2u)) / c_dif);
        g_delta = (int32_t)((((c_max - g) * (HLSMAX / 6u)) + (c_dif / 2u)) / c_dif);
        b_delta = (int32_t)((((c_max - b) * (HLSMAX / 6u)) + (c_dif / 2u)) / c_dif);

        if (r == c_max) {
            hue = b_delta - g_delta;
        } else if (g == c_max) {
            hue = (int32_t)(HLSMAX / 3u) + r_delta - b_delta;
        } else {
            hue = (int32_t)((2u * HLSMAX) / 3u) + g_delta - r_delta;
        }

        if (hue < 0) {
            hue += (int32_t)HLSMAX;
        }
        if (hue >= (int32_t)HLSMAX) {
            hue -= (int32_t)HLSMAX;
        }
    }

    g_last_hue = (uint32_t)hue;
    g_last_lum = lum;
    g_last_sat = sat;
    return ((uint32_t)hue & 0xFFFFu) | ((lum & 0xFFu) << 16) | ((sat & 0xFFu) << 24);
}

WASM_EXPORT uint32_t wow16_cdlg_rgb_to_hls(uint32_t rgb) {
    return wow16_cdlg_rgb_to_hls_parts(rgb & 0xFFu, (rgb >> 8) & 0xFFu, (rgb >> 16) & 0xFFu);
}

/*
 * HueToRGB helper matching shell/comdlg32/color2.c.
 * Uses signed int32_t so negative hue (hue - HLSMAX/3 when hue < 80) wraps
 * cleanly into [0, HLSMAX) instead of underflowing unsigned WORD.
 */
WASM_EXPORT uint32_t wow16_cdlg_hue_to_rgb(uint32_t n1, uint32_t n2, int32_t hue) {
    int32_t h = hue;
    int32_t in1 = (int32_t)n1;
    int32_t in2 = (int32_t)n2;

    if (h < 0) {
        h += (int32_t)HLSMAX;
    }
    if (h >= (int32_t)HLSMAX) {
        h -= (int32_t)HLSMAX;
    }

    if (h < (int32_t)(HLSMAX / 6u)) {
        return (uint32_t)(in1 + (((in2 - in1) * h + (int32_t)(HLSMAX / 12u)) / (int32_t)(HLSMAX / 6u)));
    }
    if (h < (int32_t)(HLSMAX / 2u)) {
        return n2;
    }
    if (h < (int32_t)((HLSMAX * 2u) / 3u)) {
        return (uint32_t)(in1 + (((in2 - in1) * ((int32_t)((HLSMAX * 2u) / 3u) - h) +
                          (int32_t)(HLSMAX / 12u)) / (int32_t)(HLSMAX / 6u)));
    }
    return n1;
}

/*
 * Exact integer HLStoRGB matching shell/comdlg32/color2.c.
 * Input ranges: hue 0..239/240, lum 0..240, sat 0..240.
 * Returns COLORREF 0x00BBGGRR.
 */
WASM_EXPORT uint32_t wow16_cdlg_hls_to_rgb(uint32_t hue_in, uint32_t lum_in, uint32_t sat_in) {
    uint32_t lum = (lum_in > HLSMAX) ? HLSMAX : lum_in;
    uint32_t sat = (sat_in > HLSMAX) ? HLSMAX : sat_in;
    int32_t hue = (int32_t)(hue_in % HLSMAX);
    uint32_t r;
    uint32_t g;
    uint32_t b;

    if (sat == 0u) {
        uint32_t v = (lum * RGBMAX) / HLSMAX;
        r = v;
        g = v;
        b = v;
    } else {
        uint32_t magic1;
        uint32_t magic2;

        if (lum <= (HLSMAX / 2u)) {
            magic2 = ((lum * (HLSMAX + sat)) + (HLSMAX / 2u)) / HLSMAX;
        } else {
            magic2 = lum + sat - (((lum * sat) + (HLSMAX / 2u)) / HLSMAX);
        }
        magic1 = (2u * lum) - magic2;

        r = ((wow16_cdlg_hue_to_rgb(magic1, magic2, hue + (int32_t)(HLSMAX / 3u)) * RGBMAX) + (HLSMAX / 2u)) / HLSMAX;
        g = ((wow16_cdlg_hue_to_rgb(magic1, magic2, hue) * RGBMAX) + (HLSMAX / 2u)) / HLSMAX;
        b = ((wow16_cdlg_hue_to_rgb(magic1, magic2, hue - (int32_t)(HLSMAX / 3u)) * RGBMAX) + (HLSMAX / 2u)) / HLSMAX;
    }

    if (r > RGBMAX) r = RGBMAX;
    if (g > RGBMAX) g = RGBMAX;
    if (b > RGBMAX) b = RGBMAX;

    return r | (g << 8) | (b << 16);
}

/* ---- File Open/Save filter list parser & glob matcher ---- */

/*
 * Counts valid (label\0pattern\0) pairs in a double-NUL-terminated filter
 * string (OPENFILENAME.lpstrFilter in base/mvdm/wow16/commdlg/commdlg.h).
 * Returns 0 if the buffer is empty, unterminated, or has an orphan label.
 */
WASM_EXPORT uint32_t wow16_cdlg_filter_count(const uint8_t *filter, uint32_t max_len) {
    uint32_t pos = 0u;
    uint32_t count = 0u;

    if (!filter || max_len < 2u) {
        return 0u;
    }

    while (pos < max_len) {
        uint32_t lbl_start;
        uint32_t pat_start;

        if (filter[pos] == 0u) {
            /* Double-NUL terminator reached. */
            return count;
        }

        lbl_start = pos;
        while (pos < max_len && filter[pos] != 0u) {
            pos++;
        }
        if (pos >= max_len || pos == lbl_start) {
            return 0u;
        }
        pos++; /* skip label NUL */

        if (pos >= max_len) {
            return 0u;
        }
        pat_start = pos;
        while (pos < max_len && filter[pos] != 0u) {
            pos++;
        }
        if (pos >= max_len || pos == pat_start) {
            return 0u;
        }
        pos++; /* skip pattern NUL */
        count++;
    }

    return 0u;
}

static uint32_t filter_locate_pair(
    const uint8_t *filter,
    uint32_t max_len,
    uint32_t index,
    uint32_t *out_lbl_off,
    uint32_t *out_lbl_len,
    uint32_t *out_pat_off,
    uint32_t *out_pat_len
) {
    uint32_t pos = 0u;
    uint32_t cur = 0u;

    if (!filter || max_len < 2u) {
        return 0u;
    }

    while (pos < max_len && filter[pos] != 0u) {
        uint32_t lbl_start = pos;
        uint32_t lbl_len;
        uint32_t pat_start;
        uint32_t pat_len;

        while (pos < max_len && filter[pos] != 0u) {
            pos++;
        }
        if (pos >= max_len) {
            return 0u;
        }
        lbl_len = pos - lbl_start;
        pos++;

        if (pos >= max_len) {
            return 0u;
        }
        pat_start = pos;
        while (pos < max_len && filter[pos] != 0u) {
            pos++;
        }
        if (pos >= max_len) {
            return 0u;
        }
        pat_len = pos - pat_start;
        if (pat_len == 0u) {
            return 0u;
        }
        pos++;

        if (cur == index) {
            *out_lbl_off = lbl_start;
            *out_lbl_len = lbl_len;
            *out_pat_off = pat_start;
            *out_pat_len = pat_len;
            return 1u;
        }
        cur++;
    }

    return 0u;
}

WASM_EXPORT uint32_t wow16_cdlg_filter_get_label_len(const uint8_t *filter, uint32_t max_len, uint32_t index) {
    uint32_t lo = 0u, ll = 0u, po = 0u, pl = 0u;
    if (!filter_locate_pair(filter, max_len, index, &lo, &ll, &po, &pl)) {
        return 0u;
    }
    return ll;
}

WASM_EXPORT uint32_t wow16_cdlg_filter_get_pattern_len(const uint8_t *filter, uint32_t max_len, uint32_t index) {
    uint32_t lo = 0u, ll = 0u, po = 0u, pl = 0u;
    if (!filter_locate_pair(filter, max_len, index, &lo, &ll, &po, &pl)) {
        return 0u;
    }
    return pl;
}

WASM_EXPORT uint32_t wow16_cdlg_filter_get_pair(
    const uint8_t *filter,
    uint32_t max_len,
    uint32_t index,
    uint8_t *label_out,
    uint32_t label_cap,
    uint8_t *pat_out,
    uint32_t pat_cap
) {
    uint32_t lo = 0u, ll = 0u, po = 0u, pl = 0u;
    uint32_t i;

    if (!filter_locate_pair(filter, max_len, index, &lo, &ll, &po, &pl)) {
        return 0u;
    }
    if (label_out && label_cap > 0u) {
        uint32_t n = (ll < (label_cap - 1u)) ? ll : (label_cap - 1u);
        for (i = 0u; i < n; i++) {
            label_out[i] = filter[lo + i];
        }
        label_out[n] = 0u;
    }
    if (pat_out && pat_cap > 0u) {
        uint32_t n = (pl < (pat_cap - 1u)) ? pl : (pat_cap - 1u);
        for (i = 0u; i < n; i++) {
            pat_out[i] = filter[po + i];
        }
        pat_out[n] = 0u;
    }
    return 1u;
}

/*
 * Reads filter list from g_in_buf[0..max_len), writes "label\0pattern\0" into
 * g_out_buf, and returns total bytes written (0 on error or out of range).
 */
WASM_EXPORT uint32_t wow16_cdlg_filter_get_pair_buf(uint32_t max_len, uint32_t index) {
    uint32_t lo = 0u, ll = 0u, po = 0u, pl = 0u;
    uint32_t clamped_len = (max_len > IN_BUF_CAP) ? IN_BUF_CAP : max_len;
    uint32_t total;
    uint32_t i;

    if (!filter_locate_pair(g_in_buf, clamped_len, index, &lo, &ll, &po, &pl)) {
        return 0u;
    }
    total = ll + 1u + pl + 1u;
    if (total > OUT_BUF_CAP) {
        return 0u;
    }
    for (i = 0u; i < ll; i++) {
        g_out_buf[i] = g_in_buf[lo + i];
    }
    g_out_buf[ll] = 0u;
    for (i = 0u; i < pl; i++) {
        g_out_buf[ll + 1u + i] = g_in_buf[po + i];
    }
    g_out_buf[ll + 1u + pl] = 0u;
    return total;
}

/*
 * Iterative wildcard glob matcher supporting '*' and '?'.
 * Avoids recursion to stay safe under the 64 KiB wasm32 stack limit.
 */
WASM_EXPORT uint32_t wow16_cdlg_glob_match(
    const uint8_t *pattern,
    uint32_t pat_len,
    const uint8_t *text,
    uint32_t text_len,
    uint32_t case_sensitive
) {
    uint32_t pi = 0u;
    uint32_t ti = 0u;
    uint32_t star_pi = 0xFFFFFFFFu;
    uint32_t star_ti = 0u;

    if (!pattern || !text) {
        return 0u;
    }

    while (ti < text_len) {
        if (pi < pat_len && pattern[pi] == (uint8_t)'*') {
            star_pi = pi;
            star_ti = ti;
            pi++;
        } else if (pi < pat_len &&
                   (pattern[pi] == (uint8_t)'?' ||
                    (case_sensitive
                         ? (pattern[pi] == text[ti])
                         : (cdlg_tolower(pattern[pi]) == cdlg_tolower(text[ti]))))) {
            pi++;
            ti++;
        } else if (star_pi != 0xFFFFFFFFu) {
            pi = star_pi + 1u;
            star_ti++;
            ti = star_ti;
        } else {
            return 0u;
        }
    }

    while (pi < pat_len && pattern[pi] == (uint8_t)'*') {
        pi++;
    }

    return (pi == pat_len) ? 1u : 0u;
}

/*
 * Matches filename against a semicolon-separated pattern list such as
 * "*.txt;*.log;*.md" (case-insensitive).
 */
WASM_EXPORT uint32_t wow16_cdlg_filter_list_match(
    const uint8_t *patterns,
    uint32_t pats_len,
    const uint8_t *filename,
    uint32_t name_len
) {
    uint32_t pos = 0u;

    if (!patterns || !filename || pats_len == 0u) {
        return 0u;
    }

    while (pos < pats_len) {
        uint32_t start = pos;
        uint32_t end;

        while (pos < pats_len && patterns[pos] != (uint8_t)';') {
            pos++;
        }
        end = pos;

        /* Trim leading/trailing spaces inside each semicolon token. */
        while (start < end && patterns[start] == (uint8_t)' ') {
            start++;
        }
        while (end > start && patterns[end - 1u] == (uint8_t)' ') {
            end--;
        }

        if (end > start) {
            if (wow16_cdlg_glob_match(patterns + start, end - start, filename, name_len, 0u)) {
                return 1u;
            }
        }

        if (pos < pats_len && patterns[pos] == (uint8_t)';') {
            pos++;
        }
    }

    return 0u;
}

/* ---- ParseFile / GetFileTitle (base/mvdm/wow16/commdlg/parse.c) ---- */

static int32_t parse_file_impl(const uint8_t *src, uint32_t len, uint32_t *out_file_off, uint32_t *out_ext_off) {
    uint32_t i = 0u;
    uint32_t n_file = 0u;
    uint32_t n_ext = 0u;
    uint32_t file_off = 0u;
    uint32_t ext_off = 0u;
    uint32_t b_ext = 0u;
    uint32_t b_wild = 0u;
    int32_t n_network = 0;
    uint32_t b_unc = 0u;

    while (i < len && src[i] == (uint8_t)' ') {
        i++;
    }
    if (i >= len || src[i] == 0u) {
        *out_ext_off = i;
        return PARSE_EMPTYSTRING;
    }

    /* Trim trailing spaces for validation matching parse.c. */
    while (len > i && src[len - 1u] == (uint8_t)' ') {
        len--;
    }

    if ((i + 1u) < len && src[i + 1u] == (uint8_t)':') {
        uint32_t c_drive = cdlg_tolower(src[i]);
        if (c_drive < (uint32_t)'a' || c_drive > (uint32_t)'z') {
            *out_ext_off = i;
            return PARSE_INVALIDDRIVE;
        }
        i += 2u;
    }

    if (i < len && (src[i] == (uint8_t)'\\' || src[i] == (uint8_t)'/')) {
        uint32_t first_slash = src[i];
        i++;
        if (i < len && src[i] == (uint8_t)'.') {
            i++;
            if (i >= len) {
                *out_ext_off = i;
                return PARSE_DIRECTORYNAME;
            }
            if (src[i] != (uint8_t)'\\' && src[i] != (uint8_t)'/') {
                *out_ext_off = i;
                return PARSE_INVALIDPERIOD;
            }
            i++;
        } else if (i < len && src[i] == (uint8_t)'\\' && first_slash == (uint8_t)'\\') {
            i++;
            n_network = -1;
            b_unc = 1u;
        } else if (i < len && src[i] == (uint8_t)'/') {
            *out_ext_off = i;
            return PARSE_INVALIDDIRCHAR;
        }
    } else if (i < len && src[i] == (uint8_t)'.') {
        i++;
        if (i < len && src[i] == (uint8_t)'.') {
            i++;
        }
        if (i >= len) {
            *out_ext_off = i;
            return PARSE_DIRECTORYNAME;
        }
        if (src[i] != (uint8_t)'\\' && src[i] != (uint8_t)'/') {
            *out_ext_off = i;
            return PARSE_INVALIDPERIOD;
        }
        i++;
    }

    if (i >= len) {
        *out_ext_off = i;
        return PARSE_DIRECTORYNAME;
    }

    while (i < len) {
        uint32_t ch = src[i];
        if (ch < (uint32_t)' ') {
            *out_ext_off = i;
            return PARSE_INVALIDCHAR;
        }
        switch (ch) {
            case '"':
            case '+':
            case ',':
            case ':':
            case ';':
            case '<':
            case '=':
            case '>':
            case '[':
            case ']':
            case '|':
                *out_ext_off = i;
                return PARSE_INVALIDCHAR;

            case '\\':
            case '/':
                n_network++;
                if (b_wild) {
                    *out_ext_off = i;
                    return PARSE_WILDCARDINDIR;
                }
                if (n_file == 0u) {
                    *out_ext_off = i;
                    return PARSE_INVALIDDIRCHAR;
                }
                i++;
                if (n_network == 0 && i >= len) {
                    *out_ext_off = i;
                    return PARSE_INVALIDNETPATH;
                }
                n_file = 0u;
                n_ext = 0u;
                b_ext = 0u;
                break;

            case ' ':
                *out_ext_off = i;
                return PARSE_INVALIDSPACE;

            case '.':
                if (n_file == 0u) {
                    i++;
                    if (i < len && src[i] == (uint8_t)'.') {
                        i++;
                    }
                    if (i >= len) {
                        *out_ext_off = i;
                        return PARSE_DIRECTORYNAME;
                    }
                    if (src[i] != (uint8_t)'\\' && src[i] != (uint8_t)'/') {
                        *out_ext_off = i;
                        return PARSE_INVALIDPERIOD;
                    }
                    i++;
                } else if (b_ext) {
                    *out_ext_off = i;
                    return PARSE_INVALIDPERIOD;
                } else {
                    ext_off = 0u;
                    b_ext = 1u;
                    i++;
                }
                break;

            case '*':
            case '?':
                if (b_unc) {
                    *out_ext_off = i;
                    return PARSE_INVALIDNETPATH;
                }
                b_wild = 1u;
                /* fallthrough */
            default:
                if (b_ext) {
                    n_ext++;
                    if (n_ext == 1u) {
                        ext_off = i;
                    } else if (n_ext > 3u) {
                        *out_ext_off = i;
                        return PARSE_EXTENTIONTOOLONG;
                    }
                    if (n_network == -1 && (n_file + n_ext) > 11u) {
                        *out_ext_off = i;
                        return PARSE_INVALIDNETPATH;
                    }
                } else {
                    n_file++;
                    if (n_file == 1u) {
                        file_off = i;
                    } else if (n_file > 8u) {
                        if (n_network != -1) {
                            *out_ext_off = i;
                            return PARSE_FILETOOLONG;
                        }
                        if (n_file > 11u) {
                            *out_ext_off = i;
                            return PARSE_INVALIDNETPATH;
                        }
                    }
                }
                i++;
                break;
        }
    }

    if (n_network == -1) {
        *out_ext_off = i;
        return PARSE_INVALIDNETPATH;
    }
    if (n_file == 0u) {
        *out_ext_off = i;
        return PARSE_DIRECTORYNAME;
    }
    if (n_ext == 0u) {
        ext_off = i;
    }
    *out_file_off = file_off;
    *out_ext_off = ext_off;
    return 0;
}

WASM_EXPORT uint32_t wow16_cdlg_parse_file(const uint8_t *path, uint32_t len) {
    uint32_t file_off = 0u;
    uint32_t ext_off = 0u;
    int32_t err;

    if (!path) {
        return cdlg_make_long(PARSE_EMPTYSTRING, 0);
    }
    err = parse_file_impl(path, len, &file_off, &ext_off);
    if (err < 0) {
        return cdlg_make_long(err, (int32_t)ext_off);
    }
    return cdlg_make_long((int32_t)file_off, (int32_t)ext_off);
}

WASM_EXPORT int32_t wow16_cdlg_get_file_title_len(const uint8_t *path, uint32_t len) {
    uint32_t file_off = 0u;
    uint32_t ext_off = 0u;
    int32_t err;
    uint32_t i;

    if (!path) {
        return PARSE_EMPTYSTRING;
    }
    err = parse_file_impl(path, len, &file_off, &ext_off);
    if (err < 0) {
        return err;
    }
    for (i = file_off; i < len; i++) {
        if (path[i] == (uint8_t)'*' || path[i] == (uint8_t)'?') {
            return PARSE_WILDCARDINFILE;
        }
        if (path[i] == 0u) {
            break;
        }
    }
    return (int32_t)((i - file_off) + 1u);
}

/* ---- Struct size/flag validators & classifiers ---- */

WASM_EXPORT uint32_t wow16_cdlg_struct_size(uint32_t kind, uint32_t is_win32) {
    switch (kind) {
        case CDLG_STRUCT_OFN: return is_win32 ? SIZEOF_OFN32 : SIZEOF_OFN16;
        case CDLG_STRUCT_CC:  return is_win32 ? SIZEOF_CC32  : SIZEOF_CC16;
        case CDLG_STRUCT_FR:  return is_win32 ? SIZEOF_FR32  : SIZEOF_FR16;
        case CDLG_STRUCT_CF:  return is_win32 ? SIZEOF_CF32  : SIZEOF_CF16;
        case CDLG_STRUCT_PD:  return is_win32 ? SIZEOF_PD32  : SIZEOF_PD16;
        case CDLG_STRUCT_DN:  return is_win32 ? SIZEOF_DN32  : SIZEOF_DN16;
        default:              return 0u;
    }
}

WASM_EXPORT uint32_t wow16_cdlg_validate_ofn(uint32_t struct_size, uint32_t flags) {
    if (struct_size != SIZEOF_OFN16 && struct_size != SIZEOF_OFN32) {
        g_ext_error = CDERR_STRUCTSIZE;
        return CDERR_STRUCTSIZE;
    }
    if ((flags & OFN_ENABLETEMPLATE) && (flags & OFN_ENABLETEMPLATEHANDLE)) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    g_ext_error = 0u;
    return 0u;
}

WASM_EXPORT uint32_t wow16_cdlg_validate_cc(uint32_t struct_size, uint32_t flags) {
    if (struct_size != SIZEOF_CC16 && struct_size != SIZEOF_CC32) {
        g_ext_error = CDERR_STRUCTSIZE;
        return CDERR_STRUCTSIZE;
    }
    if ((flags & CC_ENABLETEMPLATE) && (flags & CC_ENABLETEMPLATEHANDLE)) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    if ((flags & CC_FULLOPEN) && (flags & CC_PREVENTFULLOPEN)) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    g_ext_error = 0u;
    return 0u;
}

WASM_EXPORT uint32_t wow16_cdlg_validate_fr(uint32_t struct_size, uint32_t flags) {
    if (struct_size != SIZEOF_FR16 && struct_size != SIZEOF_FR32) {
        g_ext_error = CDERR_STRUCTSIZE;
        return CDERR_STRUCTSIZE;
    }
    if ((flags & FR_ENABLETEMPLATE) && (flags & FR_ENABLETEMPLATEHANDLE)) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    g_ext_error = 0u;
    return 0u;
}

WASM_EXPORT uint32_t wow16_cdlg_validate_cf(
    uint32_t struct_size,
    uint32_t flags,
    int32_t size_min,
    int32_t size_max
) {
    if (struct_size != SIZEOF_CF16 && struct_size != SIZEOF_CF32) {
        g_ext_error = CDERR_STRUCTSIZE;
        return CDERR_STRUCTSIZE;
    }
    if ((flags & CF_BOTH) == 0u) {
        g_ext_error = CFERR_NOFONTS;
        return CFERR_NOFONTS;
    }
    if ((flags & CF_WYSIWYG) && (flags & CF_BOTH) != CF_BOTH) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    if ((flags & CF_ENABLETEMPLATE) && (flags & CF_ENABLETEMPLATEHANDLE)) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    if ((flags & CF_LIMITSIZE) && (size_max < size_min)) {
        g_ext_error = CFERR_MAXLESSTHANMIN;
        return CFERR_MAXLESSTHANMIN;
    }
    g_ext_error = 0u;
    return 0u;
}

WASM_EXPORT uint32_t wow16_cdlg_validate_pd(
    uint32_t struct_size,
    uint32_t flags,
    uint32_t from_page,
    uint32_t to_page,
    uint32_t min_page,
    uint32_t max_page
) {
    if (struct_size != SIZEOF_PD16 && struct_size != SIZEOF_PD32) {
        g_ext_error = CDERR_STRUCTSIZE;
        return CDERR_STRUCTSIZE;
    }
    if ((flags & PD_RETURNDC) && (flags & PD_RETURNIC)) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    if ((flags & PD_ENABLEPRINTTEMPLATE) && (flags & PD_ENABLEPRINTTEMPLATEHANDLE)) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    if ((flags & PD_ENABLESETUPTEMPLATE) && (flags & PD_ENABLESETUPTEMPLATEHANDLE)) {
        g_ext_error = CDERR_INITIALIZATION;
        return CDERR_INITIALIZATION;
    }
    if (flags & PD_PAGENUMS) {
        if (max_page < min_page || from_page > to_page ||
            from_page < min_page || to_page > max_page) {
            g_ext_error = PDERR_INITFAILURE;
            return PDERR_INITFAILURE;
        }
    }
    g_ext_error = 0u;
    return 0u;
}

WASM_EXPORT uint32_t wow16_cdlg_classify_ofn_flags(uint32_t flags) {
    uint32_t cls = 0u;
    if (flags & OFN_SHOWHELP)             cls |= CLS_HAS_HELP;
    if (flags & OFN_ENABLEHOOK)           cls |= CLS_HAS_HOOK;
    if (flags & OFN_ENABLETEMPLATE)       cls |= CLS_HAS_TEMPLATE;
    if (flags & OFN_ENABLETEMPLATEHANDLE) cls |= CLS_HAS_TEMPLATE_HANDLE;
    if (flags & ~OFN_KNOWN_MASK)          cls |= CLS_HAS_UNKNOWN;
    if (flags & OFN_ALLOWMULTISELECT)     cls |= CLS_MODE_PRIMARY;
    if (flags & OFN_FILEMUSTEXIST)        cls |= CLS_MODE_SECONDARY;
    if ((flags & OFN_ENABLETEMPLATE) && (flags & OFN_ENABLETEMPLATEHANDLE)) cls |= CLS_HAS_CONFLICT;
    return cls;
}

WASM_EXPORT uint32_t wow16_cdlg_classify_cc_flags(uint32_t flags) {
    uint32_t cls = 0u;
    if (flags & CC_SHOWHELP)              cls |= CLS_HAS_HELP;
    if (flags & CC_ENABLEHOOK)            cls |= CLS_HAS_HOOK;
    if (flags & CC_ENABLETEMPLATE)        cls |= CLS_HAS_TEMPLATE;
    if (flags & CC_ENABLETEMPLATEHANDLE)  cls |= CLS_HAS_TEMPLATE_HANDLE;
    if (flags & ~CC_KNOWN_MASK)           cls |= CLS_HAS_UNKNOWN;
    if (flags & CC_RGBINIT)               cls |= CLS_MODE_PRIMARY;
    if (flags & CC_FULLOPEN)              cls |= CLS_MODE_SECONDARY;
    if (((flags & CC_ENABLETEMPLATE) && (flags & CC_ENABLETEMPLATEHANDLE)) ||
        ((flags & CC_FULLOPEN) && (flags & CC_PREVENTFULLOPEN))) {
        cls |= CLS_HAS_CONFLICT;
    }
    return cls;
}

WASM_EXPORT uint32_t wow16_cdlg_classify_fr_flags(uint32_t flags) {
    uint32_t cls = 0u;
    if (flags & FR_SHOWHELP)              cls |= CLS_HAS_HELP;
    if (flags & FR_ENABLEHOOK)            cls |= CLS_HAS_HOOK;
    if (flags & FR_ENABLETEMPLATE)        cls |= CLS_HAS_TEMPLATE;
    if (flags & FR_ENABLETEMPLATEHANDLE)  cls |= CLS_HAS_TEMPLATE_HANDLE;
    if (flags & ~FR_KNOWN_MASK)           cls |= CLS_HAS_UNKNOWN;
    if (flags & FR_DOWN)                  cls |= CLS_MODE_PRIMARY;
    if (flags & (FR_REPLACE | FR_REPLACEALL)) cls |= CLS_MODE_SECONDARY;
    if ((flags & FR_ENABLETEMPLATE) && (flags & FR_ENABLETEMPLATEHANDLE)) cls |= CLS_HAS_CONFLICT;
    return cls;
}

WASM_EXPORT uint32_t wow16_cdlg_classify_cf_flags(uint32_t flags) {
    uint32_t cls = 0u;
    if (flags & CF_SHOWHELP)              cls |= CLS_HAS_HELP;
    if (flags & CF_ENABLEHOOK)            cls |= CLS_HAS_HOOK;
    if (flags & CF_ENABLETEMPLATE)        cls |= CLS_HAS_TEMPLATE;
    if (flags & CF_ENABLETEMPLATEHANDLE)  cls |= CLS_HAS_TEMPLATE_HANDLE;
    if (flags & ~CF_KNOWN_MASK)           cls |= CLS_HAS_UNKNOWN;
    if (flags & CF_SCREENFONTS)           cls |= CLS_MODE_PRIMARY;
    if (flags & CF_PRINTERFONTS)          cls |= CLS_MODE_SECONDARY;
    if (((flags & CF_ENABLETEMPLATE) && (flags & CF_ENABLETEMPLATEHANDLE)) ||
        ((flags & CF_WYSIWYG) && (flags & CF_BOTH) != CF_BOTH)) {
        cls |= CLS_HAS_CONFLICT;
    }
    return cls;
}

WASM_EXPORT uint32_t wow16_cdlg_classify_pd_flags(uint32_t flags) {
    uint32_t cls = 0u;
    if (flags & PD_SHOWHELP) cls |= CLS_HAS_HELP;
    if (flags & (PD_ENABLEPRINTHOOK | PD_ENABLESETUPHOOK)) cls |= CLS_HAS_HOOK;
    if (flags & (PD_ENABLEPRINTTEMPLATE | PD_ENABLESETUPTEMPLATE)) cls |= CLS_HAS_TEMPLATE;
    if (flags & (PD_ENABLEPRINTTEMPLATEHANDLE | PD_ENABLESETUPTEMPLATEHANDLE)) cls |= CLS_HAS_TEMPLATE_HANDLE;
    if (flags & ~PD_KNOWN_MASK) cls |= CLS_HAS_UNKNOWN;
    if (flags & PD_PRINTSETUP) cls |= CLS_MODE_PRIMARY;
    if (flags & PD_PAGENUMS) cls |= CLS_MODE_SECONDARY;
    if (((flags & PD_RETURNDC) && (flags & PD_RETURNIC)) ||
        ((flags & PD_ENABLEPRINTTEMPLATE) && (flags & PD_ENABLEPRINTTEMPLATEHANDLE)) ||
        ((flags & PD_ENABLESETUPTEMPLATE) && (flags & PD_ENABLESETUPTEMPLATEHANDLE))) {
        cls |= CLS_HAS_CONFLICT;
    }
    return cls;
}

/* ---- Find/Replace substring & whole-word matcher (find.c) ---- */

WASM_EXPORT uint32_t wow16_cdlg_is_word_char(uint32_t ch) {
    return cdlg_is_word_char(ch);
}

static uint32_t find_match_at(
    const uint8_t *hay,
    uint32_t hay_len,
    const uint8_t *needle,
    uint32_t needle_len,
    uint32_t pos,
    uint32_t match_case,
    uint32_t whole_word
) {
    uint32_t i;

    if (pos + needle_len > hay_len) {
        return 0u;
    }
    for (i = 0u; i < needle_len; i++) {
        uint32_t hc = hay[pos + i];
        uint32_t nc = needle[i];
        if (!match_case) {
            hc = cdlg_tolower(hc);
            nc = cdlg_tolower(nc);
        }
        if (hc != nc) {
            return 0u;
        }
    }
    if (whole_word) {
        if (pos > 0u && cdlg_is_word_char(hay[pos - 1u])) {
            return 0u;
        }
        if ((pos + needle_len) < hay_len && cdlg_is_word_char(hay[pos + needle_len])) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Searches haystack[0..hay_len) for needle[0..needle_len) honoring
 * FR_DOWN, FR_MATCHCASE, and FR_WHOLEWORD.
 * Returns byte offset on match, or -1 (0xFFFFFFFFu) if not found.
 */
WASM_EXPORT int32_t wow16_cdlg_find_text(
    const uint8_t *haystack,
    uint32_t hay_len,
    const uint8_t *needle,
    uint32_t needle_len,
    uint32_t start_pos,
    uint32_t fr_flags
) {
    uint32_t match_case = (fr_flags & FR_MATCHCASE) ? 1u : 0u;
    uint32_t whole_word = (fr_flags & FR_WHOLEWORD) ? 1u : 0u;
    uint32_t dir_down   = (fr_flags & FR_DOWN) ? 1u : 0u;

    if (!haystack || !needle || needle_len == 0u || needle_len > hay_len) {
        return -1;
    }

    if (dir_down) {
        uint32_t max_pos = hay_len - needle_len;
        uint32_t p = start_pos;
        if (p > max_pos) {
            return -1;
        }
        for (; p <= max_pos; p++) {
            if (find_match_at(haystack, hay_len, needle, needle_len, p, match_case, whole_word)) {
                return (int32_t)p;
            }
        }
    } else {
        uint32_t max_pos = hay_len - needle_len;
        uint32_t p = (start_pos > max_pos) ? max_pos : start_pos;
        for (;;) {
            if (find_match_at(haystack, hay_len, needle, needle_len, p, match_case, whole_word)) {
                return (int32_t)p;
            }
            if (p == 0u) {
                break;
            }
            p--;
        }
    }

    return -1;
}

/*
 * Replaces first match (or all matches when FR_REPLACEALL is set) in
 * haystack[0..hay_len) and writes NUL-terminated output into out[0..out_cap).
 * Returns resulting string length (excluding NUL), or -1 if buffer too small.
 */
WASM_EXPORT int32_t wow16_cdlg_replace_text(
    const uint8_t *haystack,
    uint32_t hay_len,
    const uint8_t *needle,
    uint32_t needle_len,
    const uint8_t *repl,
    uint32_t repl_len,
    uint32_t fr_flags,
    uint8_t *out,
    uint32_t out_cap
) {
    uint32_t match_case  = (fr_flags & FR_MATCHCASE) ? 1u : 0u;
    uint32_t whole_word  = (fr_flags & FR_WHOLEWORD) ? 1u : 0u;
    uint32_t replace_all = (fr_flags & FR_REPLACEALL) ? 1u : 0u;
    uint32_t hi = 0u;
    uint32_t oi = 0u;
    uint32_t replaced = 0u;

    if (!haystack || !needle || !out || out_cap == 0u || needle_len == 0u) {
        return -1;
    }
    if (repl_len > 0u && !repl) {
        return -1;
    }

    while (hi < hay_len) {
        if ((!replaced || replace_all) &&
            find_match_at(haystack, hay_len, needle, needle_len, hi, match_case, whole_word)) {
            uint32_t k;
            if ((oi + repl_len) >= out_cap) {
                return -1;
            }
            for (k = 0u; k < repl_len; k++) {
                out[oi++] = repl[k];
            }
            hi += needle_len;
            replaced = 1u;
        } else {
            if ((oi + 1u) >= out_cap) {
                return -1;
            }
            out[oi++] = haystack[hi++];
        }
    }

    out[oi] = 0u;
    return (int32_t)oi;
}
