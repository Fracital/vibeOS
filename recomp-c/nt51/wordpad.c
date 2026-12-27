/*
 * NT 5.1 (Windows XP) WordPad core logic ported to standalone freestanding C (wasm32).
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/accesory/wordpad/:
 *   - doctype.h, doctype.cpp  : document type IDs, magic prefix detection, open/save type mapping
 *   - wordpad.cpp, wordpad.rc : CUnit table, ParseMeasurement, PrintTwips, GetDocOptions defaults
 *   - options.cpp             : CDocOptions bar state encoding and decoding
 *   - formatba.cpp            : nFontSizes table, TwipsToPointString, GetTwipSize
 *   - formatta.cpp            : AddTabToArray, RemoveTabFromArray, RemoveTabFromArrayByIndex
 *   - ruler.h, ruler.cpp      : XTwipsToRuler, XRulerToTwips, XRulerToClient, XClientToRuler, SortTabs
 */

#include <stdint.h>

#define WP_API(name) __attribute__((export_name(name)))

/* Document type IDs from doctype.h */
#define RD_WINWORD2     0
#define RD_WINWORD6     1
#define RD_WORD97       2
#define RD_WORDPAD      3
#define RD_WRITE        4
#define RD_RICHTEXT     5
#define RD_TEXT         6
#define RD_OEMTEXT      7
#define RD_UNICODETEXT  8
#define RD_ALL          9
#define RD_EMBEDDED    10
#define RD_FEWINWORD5  11
#define NUM_DOC_TYPES  12

#define RD_DEFAULT      RD_RICHTEXT
#define RD_NATIVE       RD_RICHTEXT

#define WP_MAX_TAB_STOPS 32
#define WP_PRIMARY_NUM_UNITS 4
#define WP_NUM_UNITS 14

/* Bar state bit flags from options.cpp */
#define WP_BAR_RULER   0x1
#define WP_BAR_STATUS  0x2
#define WP_BAR_TOOLBAR 0x4
#define WP_BAR_FORMAT  0x8

/* Magic byte prefixes from doctype.cpp */
static const uint8_t byteRTFPrefix[5] = {'{', '\\', 'r', 't', 'f'};
static const uint8_t byteWord2Prefix[4] = {0xDB, 0xA5, 0x2D, 0x00};
static const uint8_t byteCompFilePrefix[8] = {0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1};
static const uint8_t byteWrite1Prefix[2] = {0x31, 0xBE};
static const uint8_t byteWrite2Prefix[2] = {0x32, 0xBE};
static const uint8_t byteWord5JPrefix[2] = {0x94, 0xA6};
static const uint8_t byteWord5KPrefix[2] = {0x95, 0xA6};
static const uint8_t byteWord5TPrefix[2] = {0x96, 0xA6};

/* DocType table from doctype.cpp */
struct WpDocType {
    int32_t nID;
    int32_t bRead;
    int32_t bWrite;
    int32_t bDup;
};

static const struct WpDocType g_doctypes[NUM_DOC_TYPES] = {
    {RD_WINWORD2,    0, 0, 0},
    {RD_WINWORD6,    1, 0, 0},
    {RD_WORD97,      1, 0, 0},
    {RD_WORDPAD,     1, 1, 1},
    {RD_WRITE,       1, 0, 0},
    {RD_RICHTEXT,    1, 1, 0},
    {RD_TEXT,        1, 1, 0},
    {RD_OEMTEXT,     1, 1, 0},
    {RD_UNICODETEXT, 1, 1, 0},
    {RD_ALL,         1, 0, 0},
    {RD_EMBEDDED,    0, 0, 0},
    {RD_FEWINWORD5,  0, 0, 0},
};

/* CWordPadApp::m_units[] from wordpad.cpp with abbreviation strings from wordpad.rc */
struct WpUnit {
    int32_t nTPU;
    int32_t nSmallDiv;
    int32_t nMediumDiv;
    int32_t nLargeDiv;
    int32_t nMinMove;
    int32_t bSpaceAbbrev;
    const char *szAbbrev;
};

static const struct WpUnit g_units[WP_NUM_UNITS] = {
    /* Localized units (primary indices 0..3) */
    {1440, 180,  720, 1440,  90, 0, "\""},
    { 568, 142,  284,  568, 142, 1, "cm"},
    {  20, 120,  720,  720, 100, 1, "pt"},
    { 240, 240, 1440, 1440, 120, 1, "pi"},
    {1440, 180,  720, 1440,  90, 0, "in"},
    {1440, 180,  720, 1440,  90, 0, "inch"},
    {1440, 180,  720, 1440,  90, 0, "inches"},
    /* Non-localized units */
    {1440, 180,  720, 1440,  90, 0, "\""},
    {1440, 180,  720, 1440,  90, 0, "in"},
    {1440, 180,  720, 1440,  90, 0, "inch"},
    {1440, 180,  720, 1440,  90, 0, "inches"},
    { 568, 142,  284,  568, 142, 1, "cm"},
    {  20, 120,  720,  720, 100, 1, "pt"},
    { 240, 240, 1440, 1440, 120, 1, "pi"},
};

/* nFontSizes[] from formatba.cpp */
static const int32_t g_font_sizes[16] = {
    8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72
};

/* Internal freestanding helpers */

static int wp_is_space(char c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\v' || c == '\f';
}

static char wp_to_lower(char c) {
    if (c >= 'A' && c <= 'Z') {
        return (char)(c + ('a' - 'A'));
    }
    return c;
}

static int wp_stricmp(const char *a, const char *b) {
    if (!a || !b) {
        return a == b ? 0 : (a ? 1 : -1);
    }
    while (*a && *b) {
        char ca = wp_to_lower(*a);
        char cb = wp_to_lower(*b);
        if (ca != cb) {
            return (int)(unsigned char)ca - (int)(unsigned char)cb;
        }
        a++;
        b++;
    }
    return (int)(unsigned char)wp_to_lower(*a) - (int)(unsigned char)wp_to_lower(*b);
}

static uint32_t wp_strlen(const char *s) {
    uint32_t n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static int wp_lead_match(const uint8_t *buf, uint32_t len, const uint8_t *prefix, uint32_t plen) {
    uint32_t i;
    if (!buf || len < plen) {
        return 0;
    }
    for (i = 0; i < plen; i++) {
        if (buf[i] != prefix[i]) {
            return 0;
        }
    }
    return 1;
}

/* Minimal ASCII floating-point parser matching _tcstod behavior for measurement/font inputs */
static double wp_parse_double(const char *s, const char **endptr) {
    const char *p = s;
    int neg = 0;
    double val = 0.0;
    double frac = 0.1;
    int saw_digit = 0;

    while (wp_is_space(*p)) {
        p++;
    }
    if (*p == '-') {
        neg = 1;
        p++;
    } else if (*p == '+') {
        p++;
    }
    while (*p >= '0' && *p <= '9') {
        val = val * 10.0 + (double)(*p - '0');
        p++;
        saw_digit = 1;
    }
    if (*p == '.') {
        p++;
        while (*p >= '0' && *p <= '9') {
            val += (double)(*p - '0') * frac;
            frac *= 0.1;
            p++;
            saw_digit = 1;
        }
    }
    if (saw_digit && (*p == 'e' || *p == 'E')) {
        const char *ep = p + 1;
        int eneg = 0;
        int exp = 0;
        int edig = 0;
        if (*ep == '-') {
            eneg = 1;
            ep++;
        } else if (*ep == '+') {
            ep++;
        }
        while (*ep >= '0' && *ep <= '9') {
            if (exp < 308) {
                exp = exp * 10 + (*ep - '0');
            }
            ep++;
            edig = 1;
        }
        if (edig) {
            double scale = 1.0;
            while (exp > 0) {
                scale *= 10.0;
                exp--;
            }
            val = eneg ? (val / scale) : (val * scale);
            p = ep;
        }
    }
    if (!saw_digit) {
        if (endptr) {
            *endptr = s;
        }
        return 0.0;
    }
    if (endptr) {
        *endptr = p;
    }
    return neg ? -val : val;
}

static uint32_t wp_append_char(char *buf, uint32_t cap, uint32_t pos, char c) {
    if (cap > 0 && pos + 1 < cap) {
        buf[pos] = c;
    }
    return pos + 1;
}

static uint32_t wp_append_str(char *buf, uint32_t cap, uint32_t pos, const char *s) {
    if (!s) {
        return pos;
    }
    while (*s) {
        pos = wp_append_char(buf, cap, pos, *s++);
    }
    return pos;
}

static uint32_t wp_append_uint(char *buf, uint32_t cap, uint32_t pos, uint32_t v) {
    char tmp[16];
    uint32_t n = 0;
    if (v == 0) {
        return wp_append_char(buf, cap, pos, '0');
    }
    while (v > 0 && n < sizeof(tmp)) {
        tmp[n++] = (char)('0' + (v % 10));
        v /= 10;
    }
    while (n > 0) {
        pos = wp_append_char(buf, cap, pos, tmp[--n]);
    }
    return pos;
}

/* =========================================================================
 * doctype.h / doctype.cpp
 * ========================================================================= */

WP_API("wp_is_text_type")
int32_t wp_is_text_type(int32_t nType) {
    return (nType == RD_TEXT || nType == RD_OEMTEXT || nType == RD_UNICODETEXT) ? 1 : 0;
}

WP_API("wp_doc_can_read")
int32_t wp_doc_can_read(int32_t nType) {
    if (nType < 0 || nType >= NUM_DOC_TYPES) {
        return 0;
    }
    return g_doctypes[nType].bRead;
}

WP_API("wp_doc_can_write")
int32_t wp_doc_can_write(int32_t nType) {
    if (nType < 0 || nType >= NUM_DOC_TYPES) {
        return 0;
    }
    return g_doctypes[nType].bWrite;
}

WP_API("wp_doc_is_dup")
int32_t wp_doc_is_dup(int32_t nType) {
    if (nType < 0 || nType >= NUM_DOC_TYPES) {
        return 0;
    }
    return g_doctypes[nType].bDup;
}

/*
 * Pure header/extension classification ported from GetDocTypeFromName in doctype.cpp.
 * For OLE compound files (D0 CF 11 E0 A1 B1 1A E1), returns RD_WINWORD6 as the first
 * compound Word candidate (exact converter check requires external mswrd6/mswrd8 .wpc).
 */
WP_API("wp_detect_doc_type_from_header")
int32_t wp_detect_doc_type_from_header(const uint8_t *buf, uint32_t len, const char *path_or_ext) {
    if (len == 0) {
        if (path_or_ext) {
            uint32_t plen = wp_strlen(path_or_ext);
            if (plen >= 4) {
                const char *ext = path_or_ext + (plen - 4);
                if (ext[0] == '.') {
                    if (wp_stricmp(ext, ".doc") == 0) {
                        return RD_WORDPAD;
                    }
                    if (wp_stricmp(ext, ".rtf") == 0) {
                        return RD_RICHTEXT;
                    }
                }
            }
        }
        return RD_TEXT;
    }

    if (wp_lead_match(buf, len, byteRTFPrefix, sizeof(byteRTFPrefix))) {
        return RD_RICHTEXT;
    }
    if (wp_lead_match(buf, len, byteWord2Prefix, sizeof(byteWord2Prefix))) {
        return RD_WINWORD2;
    }
    if (wp_lead_match(buf, len, byteWord5JPrefix, sizeof(byteWord5JPrefix)) ||
        wp_lead_match(buf, len, byteWord5KPrefix, sizeof(byteWord5KPrefix)) ||
        wp_lead_match(buf, len, byteWord5TPrefix, sizeof(byteWord5TPrefix))) {
        return RD_FEWINWORD5;
    }
    if (wp_lead_match(buf, len, byteWrite1Prefix, sizeof(byteWrite1Prefix)) ||
        wp_lead_match(buf, len, byteWrite2Prefix, sizeof(byteWrite2Prefix))) {
        return RD_WRITE;
    }
    if (wp_lead_match(buf, len, byteCompFilePrefix, sizeof(byteCompFilePrefix))) {
        return RD_WINWORD6;
    }
    return RD_TEXT;
}

WP_API("wp_get_type_from_index")
int32_t wp_get_type_from_index(int32_t nIndex, int32_t bOpen) {
    int32_t nCnt = 0;
    int32_t i;

    if (bOpen) {
        nIndex++;
    }
    for (i = 0; i < NUM_DOC_TYPES; i++) {
        if (!g_doctypes[i].bDup && (bOpen ? g_doctypes[i].bRead : g_doctypes[i].bWrite)) {
            if (nCnt == nIndex) {
                return i;
            }
            nCnt++;
        }
    }
    return -1;
}

WP_API("wp_get_index_from_type")
int32_t wp_get_index_from_type(int32_t nType, int32_t bOpen) {
    int32_t nCnt = 0;
    int32_t i;

    for (i = 0; i < NUM_DOC_TYPES; i++) {
        if (!g_doctypes[i].bDup && (bOpen ? g_doctypes[i].bRead : g_doctypes[i].bWrite)) {
            if (i == nType) {
                return nCnt;
            }
            nCnt++;
        }
    }
    return -1;
}

/* =========================================================================
 * options.cpp / wordpad.cpp (CDocOptions defaults and bar state encoding)
 * ========================================================================= */

WP_API("wp_get_default_word_wrap")
int32_t wp_get_default_word_wrap(int32_t nDocType) {
    switch (nDocType) {
    case RD_WINWORD6:
    case RD_WORDPAD:
    case RD_WORD97:
    case RD_WRITE:
    case RD_EMBEDDED:
        return 2;
    case RD_RICHTEXT:
        return 1;
    case RD_TEXT:
    case RD_OEMTEXT:
    case RD_UNICODETEXT:
    default:
        return 0;
    }
}

WP_API("wp_get_default_bar_state")
int32_t wp_get_default_bar_state(int32_t nDocType) {
    return wp_is_text_type(nDocType) ? 0x6 : 0xf;
}

WP_API("wp_encode_bar_state")
int32_t wp_encode_bar_state(int32_t bRuler, int32_t bStatus, int32_t bTool, int32_t bFormat) {
    int32_t state = 0;
    state |= bRuler  ? WP_BAR_RULER   : 0;
    state |= bStatus ? WP_BAR_STATUS  : 0;
    state |= bTool   ? WP_BAR_TOOLBAR : 0;
    state |= bFormat ? WP_BAR_FORMAT  : 0;
    return state;
}

WP_API("wp_decode_bar_state")
int32_t wp_decode_bar_state(int32_t state, int32_t flag) {
    return (state & flag) != 0 ? 1 : 0;
}

/* =========================================================================
 * wordpad.cpp (CWordPadApp::m_units, ParseMeasurement, PrintTwips)
 * ========================================================================= */

WP_API("wp_unit_count")
int32_t wp_unit_count(void) {
    return WP_NUM_UNITS;
}

WP_API("wp_primary_unit_count")
int32_t wp_primary_unit_count(void) {
    return WP_PRIMARY_NUM_UNITS;
}

WP_API("wp_get_unit_tpu")
int32_t wp_get_unit_tpu(int32_t unit) {
    if (unit < 0 || unit >= WP_NUM_UNITS) {
        return 0;
    }
    return g_units[unit].nTPU;
}

WP_API("wp_get_unit_small_div")
int32_t wp_get_unit_small_div(int32_t unit) {
    if (unit < 0 || unit >= WP_NUM_UNITS) {
        return 0;
    }
    return g_units[unit].nSmallDiv;
}

WP_API("wp_get_unit_medium_div")
int32_t wp_get_unit_medium_div(int32_t unit) {
    if (unit < 0 || unit >= WP_NUM_UNITS) {
        return 0;
    }
    return g_units[unit].nMediumDiv;
}

WP_API("wp_get_unit_large_div")
int32_t wp_get_unit_large_div(int32_t unit) {
    if (unit < 0 || unit >= WP_NUM_UNITS) {
        return 0;
    }
    return g_units[unit].nLargeDiv;
}

WP_API("wp_get_unit_min_move")
int32_t wp_get_unit_min_move(int32_t unit) {
    if (unit < 0 || unit >= WP_NUM_UNITS) {
        return 0;
    }
    return g_units[unit].nMinMove;
}

WP_API("wp_get_unit_space_abbrev")
int32_t wp_get_unit_space_abbrev(int32_t unit) {
    if (unit < 0 || unit >= WP_NUM_UNITS) {
        return 0;
    }
    return g_units[unit].bSpaceAbbrev;
}

WP_API("wp_get_unit_abbrev")
uint32_t wp_get_unit_abbrev(int32_t unit, char *buf, uint32_t buf_len) {
    uint32_t pos = 0;
    if (unit < 0 || unit >= WP_NUM_UNITS) {
        if (buf && buf_len > 0) {
            buf[0] = '\0';
        }
        return 0;
    }
    pos = wp_append_str(buf, buf_len, pos, g_units[unit].szAbbrev);
    if (buf && buf_len > 0) {
        buf[pos < buf_len ? pos : buf_len - 1] = '\0';
    }
    return pos;
}

/* Ported from CWordPadApp::ParseMeasurement in wordpad.cpp */
WP_API("wp_parse_measurement")
int32_t wp_parse_measurement(const char *buf, int32_t active_unit, int32_t *out_twips) {
    const char *pch = 0;
    float f;
    int32_t i;

    if (!buf || buf[0] == '\0' || !out_twips) {
        return 0;
    }
    if (active_unit < 0 || active_unit >= WP_NUM_UNITS) {
        active_unit = 0;
    }
    f = (float)wp_parse_double(buf, &pch);
    if (!pch) {
        return 0;
    }
    while (wp_is_space(*pch)) {
        pch++;
    }
    if (pch[0] == '\0') {
        int32_t tpu = g_units[active_unit].nTPU;
        *out_twips = (f < 0.0f) ? (int32_t)(f * (float)tpu - 0.5f) : (int32_t)(f * (float)tpu + 0.5f);
        return 1;
    }
    for (i = 0; i < WP_NUM_UNITS; i++) {
        if (wp_stricmp(pch, g_units[i].szAbbrev) == 0) {
            int32_t tpu = g_units[i].nTPU;
            *out_twips = (f < 0.0f) ? (int32_t)(f * (float)tpu - 0.5f) : (int32_t)(f * (float)tpu + 0.5f);
            return 1;
        }
    }
    return 0;
}

/* Ported from CWordPadApp::PrintTwips in wordpad.cpp */
WP_API("wp_print_twips")
uint32_t wp_print_twips(char *buf, uint32_t buf_len, int32_t nValue, int32_t nDec, int32_t active_unit) {
    int32_t div;
    int32_t lval;
    int32_t bNeg = 0;
    int32_t pVal[9];
    int32_t i;
    uint32_t pos = 0;

    if (!buf || buf_len == 0) {
        return 0;
    }
    if (active_unit < 0 || active_unit >= WP_NUM_UNITS) {
        active_unit = 0;
    }
    if (nDec < 0) {
        nDec = 0;
    } else if (nDec > 8) {
        nDec = 8;
    }

    div = g_units[active_unit].nTPU;
    lval = nValue;
    if (lval < 0) {
        bNeg = 1;
        lval = -lval;
    }

    for (i = 0; i <= nDec; i++) {
        pVal[i] = lval / div;
        lval -= pVal[i] * div;
        lval *= 10;
    }
    i--;
    if (lval >= div / 2) {
        pVal[i]++;
    }
    while ((pVal[i] == 10) && (i != 0)) {
        pVal[i] = 0;
        pVal[--i]++;
    }
    while (nDec > 0 && pVal[nDec] == 0) {
        nDec--;
    }

    if (bNeg) {
        pos = wp_append_char(buf, buf_len, pos, '-');
    }
    pos = wp_append_uint(buf, buf_len, pos, (uint32_t)pVal[0]);
    if (nDec > 0) {
        pos = wp_append_char(buf, buf_len, pos, '.');
        for (i = 1; i <= nDec; i++) {
            pos = wp_append_char(buf, buf_len, pos, (char)('0' + pVal[i]));
        }
    }
    if (g_units[active_unit].bSpaceAbbrev) {
        pos = wp_append_char(buf, buf_len, pos, ' ');
    }
    pos = wp_append_str(buf, buf_len, pos, g_units[active_unit].szAbbrev);
    buf[pos < buf_len ? pos : buf_len - 1] = '\0';
    return pos;
}

/* =========================================================================
 * formatba.cpp (nFontSizes, TwipsToPointString, GetTwipSize)
 * ========================================================================= */

WP_API("wp_font_size_count")
int32_t wp_font_size_count(void) {
    return 16;
}

WP_API("wp_get_font_size")
int32_t wp_get_font_size(int32_t index) {
    if (index < 0 || index >= 16) {
        return -1;
    }
    return g_font_sizes[index];
}

/* Ported from CSizeComboBox::TwipsToPointString in formatba.cpp */
WP_API("wp_twips_to_point_string")
uint32_t wp_twips_to_point_string(char *buf, uint32_t buf_len, int32_t nTwips) {
    uint32_t pos = 0;
    if (!buf || buf_len == 0) {
        return 0;
    }
    buf[0] = '\0';
    if (nTwips >= 0) {
        int32_t half_pts = (nTwips + 5) / 10;
        pos = wp_append_uint(buf, buf_len, pos, (uint32_t)(half_pts / 2));
        if ((half_pts % 2) != 0) {
            pos = wp_append_char(buf, buf_len, pos, '.');
            pos = wp_append_char(buf, buf_len, pos, '5');
        }
        buf[pos < buf_len ? pos : buf_len - 1] = '\0';
    }
    return pos;
}

/* Ported from CSizeComboBox::GetTwipSize in formatba.cpp */
WP_API("wp_get_twip_size")
int32_t wp_get_twip_size(const char *text) {
    const char *p = text;
    double d;

    if (!p) {
        return -1;
    }
    while (*p == ' ' || *p == '\t') {
        p++;
    }
    if (p[0] == '\0') {
        return -1;
    }
    d = wp_parse_double(p, &p);
    while (*p == ' ' || *p == '\t') {
        p++;
    }
    if (*p != '\0') {
        return -2;
    }
    return (d < 0.0) ? 0 : (int32_t)(d * 20.0);
}

/* =========================================================================
 * formatta.cpp (CFormatTabDlg tab array manipulation)
 * ========================================================================= */

/* Ported from CFormatTabDlg::RemoveTabFromArrayByIndex in formatta.cpp */
WP_API("wp_remove_tab_by_index")
int32_t wp_remove_tab_by_index(int32_t *tabs, int32_t *count, int32_t nIndex) {
    int32_t i;
    if (!tabs || !count || nIndex < 0 || nIndex >= *count) {
        return 0;
    }
    for (i = nIndex; i < *count - 1; i++) {
        tabs[i] = tabs[i + 1];
    }
    (*count)--;
    return 1;
}

/* Ported from CFormatTabDlg::RemoveTabFromArray in formatta.cpp */
WP_API("wp_remove_tab_from_array")
int32_t wp_remove_tab_from_array(int32_t *tabs, int32_t *count, int32_t lTab) {
    int32_t i;
    if (!tabs || !count) {
        return 0;
    }
    for (i = 0; i < *count; i++) {
        if (tabs[i] == lTab) {
            return wp_remove_tab_by_index(tabs, count, i);
        }
    }
    return 0;
}

/* Ported from CFormatTabDlg::AddTabToArray in formatta.cpp */
WP_API("wp_add_tab_to_array")
int32_t wp_add_tab_to_array(int32_t *tabs, int32_t *count, int32_t max_tabs, int32_t lTab) {
    int32_t i;
    int32_t bInsert = 0;
    int32_t lTemp;

    if (!tabs || !count || *count < 0 || *count >= max_tabs || max_tabs <= 0) {
        return 0;
    }
    for (i = 0; i < *count; i++) {
        if (!bInsert && lTab < tabs[i]) {
            bInsert = 1;
        } else if (lTab == tabs[i]) {
            return 0;
        }
        if (bInsert) {
            lTemp = tabs[i];
            tabs[i] = lTab;
            lTab = lTemp;
        }
    }
    tabs[(*count)++] = lTab;
    return 1;
}

/* =========================================================================
 * ruler.h / ruler.cpp (CRulerBar twips/pixel coordinate math and SortTabs)
 * ========================================================================= */

WP_API("wp_muldiv")
int32_t wp_muldiv(int32_t nNumber, int32_t nNumerator, int32_t nDenominator) {
    int64_t prod;
    int64_t denom;
    int64_t abs_prod;
    int64_t abs_denom;
    int32_t neg;

    if (nDenominator == 0) {
        return -1;
    }
    prod = (int64_t)nNumber * (int64_t)nNumerator;
    denom = (int64_t)nDenominator;
    neg = (prod < 0) ^ (denom < 0);
    abs_prod = prod < 0 ? -prod : prod;
    abs_denom = denom < 0 ? -denom : denom;
    abs_prod = (abs_prod + (abs_denom / 2)) / abs_denom;
    if (neg) {
        abs_prod = -abs_prod;
    }
    return (int32_t)abs_prod;
}

/* Ported from CRulerBar::XTwipsToRuler in ruler.h */
WP_API("wp_twips_to_ruler")
int32_t wp_twips_to_ruler(int32_t nTwips, int32_t logx) {
    return wp_muldiv(nTwips, logx, 1440);
}

/* Ported from CRulerBar::XRulerToTwips in ruler.h */
WP_API("wp_ruler_to_twips")
int32_t wp_ruler_to_twips(int32_t nRuler, int32_t logx) {
    return wp_muldiv(nRuler, 1440, logx);
}

/* Ported from CRulerBar::XRulerToClient in ruler.h */
WP_API("wp_ruler_to_client")
int32_t wp_ruler_to_client(int32_t nRuler, int32_t cxLeftBorder, int32_t nScroll) {
    return nRuler + cxLeftBorder - nScroll;
}

/* Ported from CRulerBar::XClientToRuler in ruler.h */
WP_API("wp_client_to_ruler")
int32_t wp_client_to_ruler(int32_t nClient, int32_t cxLeftBorder, int32_t nScroll) {
    return nClient - cxLeftBorder + nScroll;
}

/* Ported from CRulerBar::SortTabs in ruler.cpp */
WP_API("wp_sort_tabs")
void wp_sort_tabs(int32_t *tabs, int32_t count) {
    int32_t i, j, nPos;
    if (!tabs || count <= 1) {
        return;
    }
    for (i = 0; i < count - 1; i++) {
        for (j = i + 1; j < count; j++) {
            if (tabs[j] < tabs[i]) {
                nPos = tabs[j];
                tabs[j] = tabs[i];
                tabs[i] = nPos;
            }
        }
    }
}
