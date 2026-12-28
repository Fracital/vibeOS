/*
 * NT 5.1 (Windows XP SP1) WOW16 WIFEMAN (base/mvdm/wow16/wifeman)
 * DBCS lead/trail classifiers, codepage <-> charset mapping, fixed-point
 * 16.16 MAT2 glyph transforms, metric scaling, bitmap row stride alignment,
 * glyph bounding-box union, and WIFE error/escape classifiers ported to
 * freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/wifeman/:
 *   - wifeman.c:
 *       WIFEMAN_VERSION (0x0109), MiscGetVersion(), MiscIsDbcsLeadByte(),
 *       LangID <-> charset checks (0x0404 BIG5, 0x0804 GB2312, 0x0411 SHIFTJIS,
 *       0x0412 HANGEUL, 0x0C04 CHP GB2312/BIG5).
 *   - wife.h:
 *       CHAR_SET enum: CHARSET_ANSI (0), CHARSET_SYMBOL (2),
 *       CHARSET_SHIFTJIS (128), CHARSET_KOREA (129), CHARSET_GB2312 (134),
 *       CHARSET_CHINESEBIG5 (136), CHARSET_OEM (255).
 *       QUOTER_ANGLE enum: ANGLE000 (0), ANGLE090 (1), ANGLE180 (2), ANGLE270 (3).
 *       FixedToQuoterAngle, RotationToQuoterAngle, PartOfX, PartOfY, PackXY.
 *       IsSbcsUBChar, IsDbcsUBChar, UBEOS (0), UBNEWLINE (0x0A0D).
 *       FD_CONTROL_RESERVED (0x0A20) .. FD_CONTROL_RESERVED_LIMIT (0x0A5F),
 *       FD_CONTROL_QUERY_ESC_SUPPORT .. FD_CONTROL_SET_DEFAULT_CHAR.
 *       WIFEERR_FACENAME_NOT_FOUND (23004) .. WIFEERR_INVALID_FORMAT (23009),
 *       WIFEERR_BUSY_HFC (230010) .. WIFEERR_CONTEXT_NOT_SET (230014).
 *       FD_QUERY_CHARIMAGE (1), FD_QUERY_OUTLINE (2), FD_QUERY_ABC_WIDTHS (2),
 *       FD_QUERY_KERNINGPAIRS (3), FD_QUERY_BITMAPMETRICS (4).
 *       IFIMETRICS_FIXED/LICENSED/SPARSE/SCALEABLE, OFC_EUDC_CONTEXT.
 *       FCM_WIFE_CHARACTER, FCM_CLIP_OUT, FCM_*_CLIP.
 *   - wifeman.def:
 *       Ordinal exports MiscIsDbcsLeadByte (@23), MiscSetErroInfo (@24),
 *       MiscGetErroInfo (@25), MiscGetVersion (@45), FcmCalcByteWidth (@51),
 *       MiscTrancateString (@57), MiscIsWifeControl (@60),
 *       MiscIsGaijiControl (@61), MiscGetEUDCLeadByteRange (@66).
 *   - fakewife.c:
 *       Dummy WOW16 stubs for non-supported Fdi/Mim/Fcm/Misc routines.
 *
 * Note on NT 5.1 wifeman.c MiscIsDbcsLeadByte: the real WOW16 file has a
 * trailing "else return(0);" that causes every LangID branch to return 0.
 * Here we expose the real DBCS lead/trail byte tables for CP932/CP936/CP949/
 * CP950 as well as the exact LangID <-> charset compatibility check.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from NT 5.1 wifeman.c and wife.h --- */

#define WIFEMAN_VERSION                 0x0109u

/* Font charsets (wingdi.h / wife.h CHAR_SET) */
#define CHARSET_ANSI                    0u
#define CHARSET_DEFAULT                 1u
#define CHARSET_SYMBOL                  2u
#define CHARSET_SHIFTJIS                128u
#define CHARSET_HANGEUL                 129u
#define CHARSET_GB2312                  134u
#define CHARSET_CHINESEBIG5             136u
#define CHARSET_OEM                     255u

/* Windows DBCS / SBCS code pages */
#define CP_SYMBOL                       42u
#define CP_OEM_US                       437u
#define CP_SHIFTJIS                     932u
#define CP_GBK                          936u
#define CP_WANSUNG                      949u
#define CP_BIG5                         950u
#define CP_WIN1252                      1252u

/* Primary/default LangIDs referenced in wifeman.c */
#define LANGID_CHT                      0x0404u
#define LANGID_ENU                      0x0409u
#define LANGID_JPN                      0x0411u
#define LANGID_KOR                      0x0412u
#define LANGID_CHS                      0x0804u
#define LANGID_CHP                      0x0C04u

/* Quarter-angle enum (wife.h QUOTER_ANGLE) */
#define ANGLE000                        0u
#define ANGLE090                        1u
#define ANGLE180                        2u
#define ANGLE270                        3u

/* Special escape function orders (wife.h FD_CONTROL_*) */
#define FD_CONTROL_RESERVED             0x0A20u
#define FD_CONTROL_RESERVED_LIMIT       0x0A5Fu
#define FD_CONTROL_STD_LAST             0x0A2Bu
#define FD_CONTROL_LEVEL2_EUDC_INFO     0x0A2Cu
#define FD_CONTROL_USER                 0x0A30u
#define FD_CONTROL_USER_LIMIT           0x0A3Fu
#define FD_CONTROL_GET_USERFONT_TECH    0x0A40u
#define FD_CONTROL_SET_DEFAULT_CHAR     0x0A43u

/* WIFE error codes (wife.h lines 263-273; note 230010..230014 in NT 5.1 source) */
#define WIFEERR_FACENAME_NOT_FOUND      23004u
#define WIFEERR_FD_ALREADY_INSTALLED    23005u
#define WIFEERR_INVALID_CONTEXTINFO     23006u
#define WIFEERR_NOT_A_FONT_FILE         23007u
#define WIFEERR_INVALID_FONT_SELECTION  23008u
#define WIFEERR_INVALID_FORMAT          23009u
#define WIFEERR_BUSY_HFC                230010u
#define WIFEERR_INVALID_HFC             230011u
#define WIFEERR_INVALID_INDEX           230012u
#define WIFEERR_INVALID_QUERY_TYPE      230013u
#define WIFEERR_CONTEXT_NOT_SET         230014u

/* Error categories returned by wife_classify_error */
#define WIFEERR_CAT_NONE                0u
#define WIFEERR_CAT_FONT_FILE           1u
#define WIFEERR_CAT_DRIVER_STATE        2u
#define WIFEERR_CAT_CONTEXT             3u
#define WIFEERR_CAT_SELECTION_OR_QUERY  4u

/* Control escape categories returned by wife_classify_control */
#define WIFECTL_CAT_NONE                0u
#define WIFECTL_CAT_STANDARD            1u
#define WIFECTL_CAT_EUDC                2u
#define WIFECTL_CAT_USER                3u
#define WIFECTL_CAT_CHINESE             4u
#define WIFECTL_CAT_RESERVED            5u

/* Query types (wife.h) */
#define FD_QUERY_CHARIMAGE              1u
#define FD_QUERY_OUTLINE                2u
#define FD_QUERY_KERNINGPAIRS           3u
#define FD_QUERY_BITMAPMETRICS          4u

/* Fixed-point 16.16 unit */
#define FIXED_ONE                       0x00010000

/* Scratch buffer size (static, keeps wasm32 stack frame tiny) */
#define WIFE_SCRATCH_BYTES              256u

/* --- Static module state (no stack-allocated large buffers) --- */

static uint8_t  g_scratch[WIFE_SCRATCH_BYTES];
static uint32_t g_last_error = 0u;

static int32_t  g_m11 = FIXED_ONE;
static int32_t  g_m12 = 0;
static int32_t  g_m21 = 0;
static int32_t  g_m22 = FIXED_ONE;

static int32_t  g_last_pt_x = 0;
static int32_t  g_last_pt_y = 0;

static uint32_t g_bbox_empty = 1u;
static int32_t  g_bbox_left = 0;
static int32_t  g_bbox_top = 0;
static int32_t  g_bbox_right = 0;
static int32_t  g_bbox_bottom = 0;

/* --- Internal helpers --- */

static void wife_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static int32_t wife_fx_mul(int32_t a, int32_t b) {
    int64_t prod = (int64_t)a * (int64_t)b;
    return (int32_t)(prod >> 16);
}

static int32_t wife_fx_round_int(int32_t fx) {
    if (fx >= 0) {
        return (fx + 0x8000) >> 16;
    }
    return -(((-fx) + 0x8000) >> 16);
}

static uint32_t wife_normalize_quarter(int32_t q) {
    int32_t m = q % 4;
    if (m < 0) {
        m += 4;
    }
    return (uint32_t)m;
}

static uint32_t wife_lead_byte_internal(uint32_t codepage, uint32_t b) {
    switch (codepage) {
        case CP_SHIFTJIS:
            return ((b >= 0x81u && b <= 0x9Fu) || (b >= 0xE0u && b <= 0xFCu)) ? 1u : 0u;
        case CP_GBK:
            return (b >= 0x81u && b <= 0xFEu) ? 1u : 0u;
        case CP_WANSUNG:
            return (b >= 0x81u && b <= 0xFEu) ? 1u : 0u;
        case CP_BIG5:
            return (b >= 0x81u && b <= 0xFEu) ? 1u : 0u;
        default:
            return 0u;
    }
}

static uint32_t wife_trail_byte_internal(uint32_t codepage, uint32_t b) {
    switch (codepage) {
        case CP_SHIFTJIS:
            return ((b >= 0x40u && b <= 0x7Eu) || (b >= 0x80u && b <= 0xFCu)) ? 1u : 0u;
        case CP_GBK:
            return ((b >= 0x40u && b <= 0x7Eu) || (b >= 0x80u && b <= 0xFEu)) ? 1u : 0u;
        case CP_WANSUNG:
            return ((b >= 0x41u && b <= 0x5Au) ||
                    (b >= 0x61u && b <= 0x7Au) ||
                    (b >= 0x81u && b <= 0xFEu)) ? 1u : 0u;
        case CP_BIG5:
            return ((b >= 0x40u && b <= 0x7Eu) || (b >= 0xA1u && b <= 0xFEu)) ? 1u : 0u;
        default:
            return 0u;
    }
}

/* --- Version and state reset --- */

WASM_EXPORT uint32_t MiscGetVersion(void) {
    return WIFEMAN_VERSION;
}

WASM_EXPORT void wife_reset(void) {
    wife_zero(g_scratch, WIFE_SCRATCH_BYTES);
    g_last_error = 0u;
    g_m11 = FIXED_ONE;
    g_m12 = 0;
    g_m21 = 0;
    g_m22 = FIXED_ONE;
    g_last_pt_x = 0;
    g_last_pt_y = 0;
    g_bbox_empty = 1u;
    g_bbox_left = 0;
    g_bbox_top = 0;
    g_bbox_right = 0;
    g_bbox_bottom = 0;
}

WASM_EXPORT uint32_t wife_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

/* --- Codepage <-> Font Charset mapping --- */

WASM_EXPORT uint32_t wife_codepage_to_charset(uint32_t codepage) {
    switch (codepage) {
        case CP_WIN1252:  return CHARSET_ANSI;
        case CP_SYMBOL:   return CHARSET_SYMBOL;
        case CP_SHIFTJIS: return CHARSET_SHIFTJIS;
        case CP_WANSUNG:  return CHARSET_HANGEUL;
        case CP_GBK:      return CHARSET_GB2312;
        case CP_BIG5:     return CHARSET_CHINESEBIG5;
        case CP_OEM_US:   return CHARSET_OEM;
        default:          return CHARSET_DEFAULT;
    }
}

WASM_EXPORT uint32_t wife_charset_to_codepage(uint32_t charset) {
    switch (charset & 0xFFu) {
        case CHARSET_ANSI:        return CP_WIN1252;
        case CHARSET_DEFAULT:     return 0u;
        case CHARSET_SYMBOL:      return CP_SYMBOL;
        case CHARSET_SHIFTJIS:    return CP_SHIFTJIS;
        case CHARSET_HANGEUL:     return CP_WANSUNG;
        case CHARSET_GB2312:      return CP_GBK;
        case CHARSET_CHINESEBIG5: return CP_BIG5;
        case CHARSET_OEM:         return CP_OEM_US;
        default:                  return 0u;
    }
}

WASM_EXPORT uint32_t wife_charset_to_lang_id(uint32_t charset) {
    switch (charset & 0xFFu) {
        case CHARSET_SHIFTJIS:    return LANGID_JPN;
        case CHARSET_HANGEUL:     return LANGID_KOR;
        case CHARSET_GB2312:      return LANGID_CHS;
        case CHARSET_CHINESEBIG5: return LANGID_CHT;
        case CHARSET_ANSI:        return LANGID_ENU;
        default:                  return 0u;
    }
}

WASM_EXPORT uint32_t wife_lang_id_to_charset(uint32_t lang_id) {
    switch (lang_id & 0xFFFFu) {
        case LANGID_JPN: return CHARSET_SHIFTJIS;
        case LANGID_KOR: return CHARSET_HANGEUL;
        case LANGID_CHS: return CHARSET_GB2312;
        case LANGID_CHT: return CHARSET_CHINESEBIG5;
        case LANGID_CHP: return CHARSET_CHINESEBIG5;
        case LANGID_ENU: return CHARSET_ANSI;
        default:         return CHARSET_DEFAULT;
    }
}

WASM_EXPORT uint32_t wife_is_valid_charset(uint32_t charset) {
    switch (charset & 0xFFu) {
        case CHARSET_ANSI:
        case CHARSET_DEFAULT:
        case CHARSET_SYMBOL:
        case CHARSET_SHIFTJIS:
        case CHARSET_HANGEUL:
        case CHARSET_GB2312:
        case CHARSET_CHINESEBIG5:
        case CHARSET_OEM:
            return 1u;
        default:
            return 0u;
    }
}

/* Matches LangID/charset pairing in NT 5.1 wifeman.c MiscIsDbcsLeadByte */
WASM_EXPORT uint32_t wife_is_lang_charset_compat(uint32_t lang_id, uint32_t charset) {
    uint32_t lid = lang_id & 0xFFFFu;
    uint32_t cs = charset & 0xFFu;
    if (lid == LANGID_CHT && cs == CHARSET_CHINESEBIG5) {
        return 1u;
    }
    if (lid == LANGID_CHS && cs == CHARSET_GB2312) {
        return 1u;
    }
    if (lid == LANGID_JPN && cs == CHARSET_SHIFTJIS) {
        return 1u;
    }
    if (lid == LANGID_KOR && cs == CHARSET_HANGEUL) {
        return 1u;
    }
    if (lid == LANGID_CHP && (cs == CHARSET_GB2312 || cs == CHARSET_CHINESEBIG5)) {
        return 1u;
    }
    return 0u;
}

/* --- DBCS lead-byte / trail-byte classifiers --- */

WASM_EXPORT uint32_t wife_is_mbcs_codepage(uint32_t codepage) {
    switch (codepage) {
        case CP_SHIFTJIS:
        case CP_GBK:
        case CP_WANSUNG:
        case CP_BIG5:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t wife_is_dbcs_lead_byte(uint32_t codepage, uint32_t byte_val) {
    return wife_lead_byte_internal(codepage, byte_val & 0xFFu);
}

WASM_EXPORT uint32_t wife_is_dbcs_trail_byte(uint32_t codepage, uint32_t byte_val) {
    return wife_trail_byte_internal(codepage, byte_val & 0xFFu);
}

WASM_EXPORT uint32_t wife_is_dbcs_char(uint32_t codepage, uint32_t lead, uint32_t trail) {
    if (!wife_lead_byte_internal(codepage, lead & 0xFFu)) {
        return 0u;
    }
    return wife_trail_byte_internal(codepage, trail & 0xFFu);
}

/* Returns packed (range_start << 8) | range_end, or 0 if no range at index */
WASM_EXPORT uint32_t wife_get_dbcs_lead_range(uint32_t codepage, uint32_t index) {
    if (codepage == CP_SHIFTJIS) {
        if (index == 0u) return (0x81u << 8) | 0x9Fu;
        if (index == 1u) return (0xE0u << 8) | 0xFCu;
        return 0u;
    }
    if (codepage == CP_GBK || codepage == CP_WANSUNG || codepage == CP_BIG5) {
        if (index == 0u) return (0x81u << 8) | 0xFEu;
        return 0u;
    }
    return 0u;
}

/* Returns packed EUDC lead-byte range (start << 8) | end for MiscGetEUDCLeadByteRange */
WASM_EXPORT uint32_t wife_get_eudc_lead_range(uint32_t charset) {
    switch (charset & 0xFFu) {
        case CHARSET_SHIFTJIS:    return (0xF0u << 8) | 0xF9u;
        case CHARSET_GB2312:      return (0xAAu << 8) | 0xFEu;
        case CHARSET_CHINESEBIG5: return (0xFAu << 8) | 0xFEu;
        case CHARSET_HANGEUL:     return (0xC9u << 8) | 0xFEu;
        default:                  return 0u;
    }
}

/*
 * Mirrors wifeman.def @23 MiscIsDbcsLeadByte(CharSet, usChar).
 * When usChar == 0xFFFF (MiscIsMBCSCharSet macro in wife.h), returns 1 if
 * CharSet is a DBCS charset. Otherwise extracts high byte if nonzero or low
 * byte and tests the lead-byte table for that charset's codepage.
 */
WASM_EXPORT uint32_t MiscIsDbcsLeadByte(uint32_t charset, uint32_t us_char) {
    uint32_t cp = wife_charset_to_codepage(charset);
    uint32_t c = us_char & 0xFFFFu;
    uint32_t ch;
    if (!wife_is_mbcs_codepage(cp)) {
        return 0u;
    }
    if (c == 0xFFFFu) {
        return 1u;
    }
    ch = (c >> 8) & 0xFFu;
    if (ch == 0u) {
        ch = c & 0xFFu;
    }
    return wife_lead_byte_internal(cp, ch);
}

/* UBCS classification macros from wife.h */
WASM_EXPORT uint32_t wife_is_sbcs_ubchar(uint32_t uc) {
    return ((uc & 0xFF00u) == 0x2000u) ? 1u : 0u;
}

WASM_EXPORT uint32_t wife_is_dbcs_ubchar(uint32_t uc) {
    return ((uc & 0xFF00u) != 0x2000u) ? 1u : 0u;
}

WASM_EXPORT uint32_t wife_mb_char_len(uint32_t codepage, uint32_t byte_val) {
    return wife_lead_byte_internal(codepage, byte_val & 0xFFu) ? 2u : 1u;
}

WASM_EXPORT uint32_t wife_dbcs_strlen(uint32_t codepage, const uint8_t *buf, uint32_t max_bytes) {
    uint32_t i = 0u;
    uint32_t count = 0u;
    if (!buf) {
        return 0u;
    }
    while (i < max_bytes && buf[i] != 0u) {
        if (wife_lead_byte_internal(codepage, buf[i])) {
            if (i + 1u < max_bytes && buf[i + 1u] != 0u) {
                i += 2u;
            } else {
                break;
            }
        } else {
            i += 1u;
        }
        count += 1u;
    }
    return count;
}

/* Safe truncation byte length without splitting a DBCS character (MiscTrancateString) */
WASM_EXPORT uint32_t wife_dbcs_truncate_len(uint32_t codepage, const uint8_t *buf, uint32_t limit_bytes) {
    uint32_t i = 0u;
    if (!buf || limit_bytes == 0u) {
        return 0u;
    }
    while (i < limit_bytes && buf[i] != 0u) {
        if (wife_lead_byte_internal(codepage, buf[i])) {
            if (i + 1u < limit_bytes && buf[i + 1u] != 0u) {
                i += 2u;
            } else {
                break;
            }
        } else {
            i += 1u;
        }
    }
    return i;
}

/* --- Packed XY and fixed-point 16.16 MAT2 transforms --- */

WASM_EXPORT uint32_t wife_pack_xy(int32_t x, int32_t y) {
    return ((uint32_t)x & 0xFFFFu) | (((uint32_t)y & 0xFFFFu) << 16);
}

WASM_EXPORT int32_t wife_unpack_x(uint32_t packed) {
    return (int32_t)(int16_t)(packed & 0xFFFFu);
}

WASM_EXPORT int32_t wife_unpack_y(uint32_t packed) {
    return (int32_t)(int16_t)((packed >> 16) & 0xFFFFu);
}

WASM_EXPORT int32_t wife_fixed_make(int32_t integer_part, uint32_t fract_part) {
    return (int32_t)(((uint32_t)integer_part << 16) | (fract_part & 0xFFFFu));
}

WASM_EXPORT int32_t wife_fixed_mul(int32_t a, int32_t b) {
    return wife_fx_mul(a, b);
}

WASM_EXPORT int32_t wife_fixed_to_int_round(int32_t fx) {
    return wife_fx_round_int(fx);
}

/* FixedToQuoterAngle macro from wife.h */
WASM_EXPORT uint32_t wife_fixed_to_quarter_angle(int32_t fx) {
    int32_t deg = fx >> 16;
    return wife_normalize_quarter(deg / 90);
}

/* RotationToQuoterAngle macro from wife.h (tenths of degree) */
WASM_EXPORT uint32_t wife_rotation_to_quarter_angle(int32_t tenths_deg) {
    return wife_normalize_quarter(tenths_deg / 900);
}

WASM_EXPORT uint32_t wife_mat2_set(int32_t m11, int32_t m12, int32_t m21, int32_t m22) {
    g_m11 = m11;
    g_m12 = m12;
    g_m21 = m21;
    g_m22 = m22;
    return 1u;
}

WASM_EXPORT uint32_t wife_mat2_set_identity(void) {
    return wife_mat2_set(FIXED_ONE, 0, 0, FIXED_ONE);
}

WASM_EXPORT uint32_t wife_mat2_set_scale(int32_t sx_fx, int32_t sy_fx) {
    return wife_mat2_set(sx_fx, 0, 0, sy_fx);
}

WASM_EXPORT uint32_t wife_mat2_set_quarter_rotation(uint32_t angle_enum) {
    switch (angle_enum & 3u) {
        case ANGLE000: return wife_mat2_set(FIXED_ONE, 0, 0, FIXED_ONE);
        case ANGLE090: return wife_mat2_set(0, -FIXED_ONE, FIXED_ONE, 0);
        case ANGLE180: return wife_mat2_set(-FIXED_ONE, 0, 0, -FIXED_ONE);
        case ANGLE270: return wife_mat2_set(0, FIXED_ONE, -FIXED_ONE, 0);
        default:       return wife_mat2_set_identity();
    }
}

WASM_EXPORT int32_t wife_mat2_transform_x(int32_t x_fx, int32_t y_fx) {
    int32_t rx = wife_fx_mul(g_m11, x_fx) + wife_fx_mul(g_m12, y_fx);
    g_last_pt_x = rx;
    return rx;
}

WASM_EXPORT int32_t wife_mat2_transform_y(int32_t x_fx, int32_t y_fx) {
    int32_t ry = wife_fx_mul(g_m21, x_fx) + wife_fx_mul(g_m22, y_fx);
    g_last_pt_y = ry;
    return ry;
}

WASM_EXPORT uint32_t wife_mat2_transform_point_fx(int32_t x_fx, int32_t y_fx, int32_t *out_xy) {
    int32_t rx = wife_fx_mul(g_m11, x_fx) + wife_fx_mul(g_m12, y_fx);
    int32_t ry = wife_fx_mul(g_m21, x_fx) + wife_fx_mul(g_m22, y_fx);
    g_last_pt_x = rx;
    g_last_pt_y = ry;
    if (out_xy) {
        out_xy[0] = rx;
        out_xy[1] = ry;
    }
    return 1u;
}

WASM_EXPORT int32_t wife_get_result_x(void) {
    return g_last_pt_x;
}

WASM_EXPORT int32_t wife_get_result_y(void) {
    return g_last_pt_y;
}

WASM_EXPORT int32_t wife_mat2_det(int32_t m11, int32_t m12, int32_t m21, int32_t m22) {
    return wife_fx_mul(m11, m22) - wife_fx_mul(m12, m21);
}

WASM_EXPORT uint32_t wife_mat2_is_axis_aligned(int32_t m11, int32_t m12, int32_t m21, int32_t m22) {
    if (m12 == 0 && m21 == 0 && (m11 != 0 || m22 != 0)) {
        return 1u;
    }
    if (m11 == 0 && m22 == 0 && (m12 != 0 || m21 != 0)) {
        return 1u;
    }
    return 0u;
}

/* Scale an IFIMETRICS notional font unit to target device pixels with rounding */
WASM_EXPORT int32_t wife_scale_metric(int32_t notional_val, int32_t em_square, int32_t target_ppem) {
    int64_t num;
    int64_t half;
    if (em_square <= 0) {
        return 0;
    }
    num = (int64_t)notional_val * (int64_t)target_ppem;
    half = (int64_t)em_square / 2;
    if (num >= 0) {
        return (int32_t)((num + half) / (int64_t)em_square);
    }
    return (int32_t)((num - half) / (int64_t)em_square);
}

/*
 * Transform a GLYPHMETRICS black box, origin, and advance vector by the active
 * static 16.16 MAT2. Writes [blackBoxX, blackBoxY, originX, originY,
 * cellIncX, cellIncY] into out_buf (6 int32_t entries).
 */
WASM_EXPORT uint32_t wife_transform_glyph_metrics(
    int32_t black_w,
    int32_t black_h,
    int32_t orig_x,
    int32_t orig_y,
    int32_t inc_x,
    int32_t inc_y,
    int32_t *out_buf
) {
    int32_t cx[4];
    int32_t cy[4];
    int32_t min_x;
    int32_t max_x;
    int32_t min_y;
    int32_t max_y;
    uint32_t i;

    if (!out_buf) {
        return 0u;
    }

    cx[0] = orig_x;
    cy[0] = orig_y;
    cx[1] = orig_x + black_w;
    cy[1] = orig_y;
    cx[2] = orig_x;
    cy[2] = orig_y - black_h;
    cx[3] = orig_x + black_w;
    cy[3] = orig_y - black_h;

    for (i = 0u; i < 4u; i++) {
        int32_t xfx = cx[i] << 16;
        int32_t yfx = cy[i] << 16;
        int32_t tx = wife_fx_round_int(wife_fx_mul(g_m11, xfx) + wife_fx_mul(g_m12, yfx));
        int32_t ty = wife_fx_round_int(wife_fx_mul(g_m21, xfx) + wife_fx_mul(g_m22, yfx));
        if (i == 0u) {
            min_x = max_x = tx;
            min_y = max_y = ty;
        } else {
            if (tx < min_x) min_x = tx;
            if (tx > max_x) max_x = tx;
            if (ty < min_y) min_y = ty;
            if (ty > max_y) max_y = ty;
        }
    }

    out_buf[0] = max_x - min_x;
    out_buf[1] = max_y - min_y;
    out_buf[2] = min_x;
    out_buf[3] = max_y;
    out_buf[4] = wife_fx_round_int(wife_fx_mul(g_m11, inc_x << 16) + wife_fx_mul(g_m12, inc_y << 16));
    out_buf[5] = wife_fx_round_int(wife_fx_mul(g_m21, inc_x << 16) + wife_fx_mul(g_m22, inc_y << 16));
    return 1u;
}

/* --- Bitmap font row stride alignment & glyph bounding-box union --- */

/* Byte width (FcmCalcByteWidth, wifeman.def @51) */
WASM_EXPORT uint32_t wife_calc_byte_width(uint32_t bit_width) {
    return (bit_width + 7u) >> 3;
}

/* 16-bit WORD-aligned row stride (Win16 bitmap font scanlines) */
WASM_EXPORT uint32_t wife_calc_word_stride(uint32_t bit_width) {
    return ((bit_width + 15u) >> 4) << 1;
}

/* 32-bit DWORD-aligned row stride (Win32 DIB / GetGlyphOutline buffers) */
WASM_EXPORT uint32_t wife_calc_dword_stride(uint32_t bit_width) {
    return ((bit_width + 31u) >> 5) << 2;
}

WASM_EXPORT uint32_t wife_calc_bitmap_bytes(uint32_t bit_width, uint32_t height, uint32_t align_bytes) {
    uint32_t stride;
    if (align_bytes == 1u) {
        stride = wife_calc_byte_width(bit_width);
    } else if (align_bytes == 2u) {
        stride = wife_calc_word_stride(bit_width);
    } else {
        stride = wife_calc_dword_stride(bit_width);
    }
    return stride * height;
}

WASM_EXPORT void wife_bbox_reset(void) {
    g_bbox_empty = 1u;
    g_bbox_left = 0;
    g_bbox_top = 0;
    g_bbox_right = 0;
    g_bbox_bottom = 0;
}

WASM_EXPORT uint32_t wife_bbox_union_rect(int32_t left, int32_t top, int32_t right, int32_t bottom) {
    if (right <= left || bottom <= top) {
        return g_bbox_empty ? 0u : 1u;
    }
    if (g_bbox_empty) {
        g_bbox_left = left;
        g_bbox_top = top;
        g_bbox_right = right;
        g_bbox_bottom = bottom;
        g_bbox_empty = 0u;
    } else {
        if (left < g_bbox_left) g_bbox_left = left;
        if (top < g_bbox_top) g_bbox_top = top;
        if (right > g_bbox_right) g_bbox_right = right;
        if (bottom > g_bbox_bottom) g_bbox_bottom = bottom;
    }
    return 1u;
}

WASM_EXPORT uint32_t wife_bbox_union_buf(const int32_t *a, const int32_t *b, int32_t *out) {
    uint32_t a_valid;
    uint32_t b_valid;
    if (!a || !b || !out) {
        return 0u;
    }
    a_valid = (a[2] > a[0] && a[3] > a[1]) ? 1u : 0u;
    b_valid = (b[2] > b[0] && b[3] > b[1]) ? 1u : 0u;
    if (!a_valid && !b_valid) {
        out[0] = 0;
        out[1] = 0;
        out[2] = 0;
        out[3] = 0;
        return 0u;
    }
    if (a_valid && !b_valid) {
        out[0] = a[0];
        out[1] = a[1];
        out[2] = a[2];
        out[3] = a[3];
        return 1u;
    }
    if (!a_valid && b_valid) {
        out[0] = b[0];
        out[1] = b[1];
        out[2] = b[2];
        out[3] = b[3];
        return 1u;
    }
    out[0] = (a[0] < b[0]) ? a[0] : b[0];
    out[1] = (a[1] < b[1]) ? a[1] : b[1];
    out[2] = (a[2] > b[2]) ? a[2] : b[2];
    out[3] = (a[3] > b[3]) ? a[3] : b[3];
    return 1u;
}

WASM_EXPORT uint32_t wife_bbox_is_empty(void) { return g_bbox_empty; }
WASM_EXPORT int32_t  wife_bbox_get_left(void) { return g_bbox_left; }
WASM_EXPORT int32_t  wife_bbox_get_top(void) { return g_bbox_top; }
WASM_EXPORT int32_t  wife_bbox_get_right(void) { return g_bbox_right; }
WASM_EXPORT int32_t  wife_bbox_get_bottom(void) { return g_bbox_bottom; }
WASM_EXPORT int32_t  wife_bbox_get_width(void) { return g_bbox_empty ? 0 : (g_bbox_right - g_bbox_left); }
WASM_EXPORT int32_t  wife_bbox_get_height(void) { return g_bbox_empty ? 0 : (g_bbox_bottom - g_bbox_top); }

/* --- WIFE error code and escape function classifiers --- */

WASM_EXPORT void wife_set_last_error(uint32_t code) {
    g_last_error = code;
}

WASM_EXPORT uint32_t wife_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t wife_is_wife_error(uint32_t code) {
    if (code >= WIFEERR_FACENAME_NOT_FOUND && code <= WIFEERR_INVALID_FORMAT) {
        return 1u;
    }
    if (code >= WIFEERR_BUSY_HFC && code <= WIFEERR_CONTEXT_NOT_SET) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t wife_classify_error(uint32_t code) {
    switch (code) {
        case WIFEERR_NOT_A_FONT_FILE:
        case WIFEERR_INVALID_FORMAT:
            return WIFEERR_CAT_FONT_FILE;
        case WIFEERR_FD_ALREADY_INSTALLED:
            return WIFEERR_CAT_DRIVER_STATE;
        case WIFEERR_INVALID_CONTEXTINFO:
        case WIFEERR_BUSY_HFC:
        case WIFEERR_INVALID_HFC:
        case WIFEERR_CONTEXT_NOT_SET:
            return WIFEERR_CAT_CONTEXT;
        case WIFEERR_FACENAME_NOT_FOUND:
        case WIFEERR_INVALID_FONT_SELECTION:
        case WIFEERR_INVALID_INDEX:
        case WIFEERR_INVALID_QUERY_TYPE:
            return WIFEERR_CAT_SELECTION_OR_QUERY;
        default:
            return WIFEERR_CAT_NONE;
    }
}

/* Matches MiscIsWifeControl (wifeman.def @60) over FD_CONTROL_RESERVED..LIMIT */
WASM_EXPORT uint32_t wife_is_wife_control(uint32_t function) {
    return (function >= FD_CONTROL_RESERVED && function <= FD_CONTROL_RESERVED_LIMIT) ? 1u : 0u;
}

/* Matches MiscIsGaijiControl (wifeman.def @61) */
WASM_EXPORT uint32_t wife_is_gaiji_control(uint32_t function) {
    return (function == FD_CONTROL_LEVEL2_EUDC_INFO) ? 1u : 0u;
}

WASM_EXPORT uint32_t wife_classify_control(uint32_t function) {
    if (function < FD_CONTROL_RESERVED || function > FD_CONTROL_RESERVED_LIMIT) {
        return WIFECTL_CAT_NONE;
    }
    if (function <= FD_CONTROL_STD_LAST) {
        return WIFECTL_CAT_STANDARD;
    }
    if (function == FD_CONTROL_LEVEL2_EUDC_INFO) {
        return WIFECTL_CAT_EUDC;
    }
    if (function >= FD_CONTROL_USER && function <= FD_CONTROL_USER_LIMIT) {
        return WIFECTL_CAT_USER;
    }
    if (function >= FD_CONTROL_GET_USERFONT_TECH && function <= FD_CONTROL_SET_DEFAULT_CHAR) {
        return WIFECTL_CAT_CHINESE;
    }
    return WIFECTL_CAT_RESERVED;
}

WASM_EXPORT uint32_t wife_is_fd_query_valid(uint32_t query_type) {
    return (query_type >= FD_QUERY_CHARIMAGE && query_type <= FD_QUERY_BITMAPMETRICS) ? 1u : 0u;
}
