/*
 * NT 5.1 (Windows XP SP1) NLS table header/format core ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/ntnls.h:
 *       MAXIMUM_LEADBYTES, CPTABLEINFO, NLSTABLEINFO
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS (0x00000000),
 *       STATUS_BUFFER_OVERFLOW (0x80000005),
 *       STATUS_INVALID_PARAMETER (0xC000000D),
 *       STATUS_ILLEGAL_CHARACTER (0xC0000161),
 *       STATUS_UNMAPPABLE_CHARACTER (0xC0000162)
 *   - base/ntos/rtl/ntrtlp.h:
 *       GET8, GETHI4, GETLO4, TRAVERSE844W, NLS_UPCASE, NLS_DOWNCASE
 *   - base/ntos/rtl/nlsxlat.c:
 *       MB_TBL_SIZE, GLYPH_TBL_SIZE, DBCS_TBL_SIZE,
 *       GLYPH_HEADER, DBCS_HEADER, LANG_HEADER, UP_HEADER, LO_HEADER,
 *       RtlCustomCPToUnicodeN, RtlUnicodeToCustomCPN,
 *       RtlUpcaseUnicodeToCustomCPN, RtlInitCodePageTable,
 *       RtlpInitUpcaseTable, RtlInitNlsTables,
 *       RtlResetRtlTranslations, RtlGetDefaultCodePage
 *   - base/ntos/rtl/nls.c:
 *       RtlUpcaseUnicodeChar, RtlDowncaseUnicodeChar
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t   BYTE;
typedef uint8_t   UCHAR;
typedef uint8_t   BOOLEAN;
typedef uint16_t  USHORT;
typedef uint16_t  WCHAR;
typedef uint32_t  ULONG;
typedef int32_t   NTSTATUS;

#ifndef NULL
#define NULL ((void *)0)
#endif

#ifndef TRUE
#define TRUE  1
#define FALSE 0
#endif

#define HIBYTE_W(w) ((BYTE)(((USHORT)(w) >> 8) & 0xFFu))
#define LOBYTE_W(w) ((BYTE)((USHORT)(w) & 0xFFu))

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000)
#define STATUS_BUFFER_OVERFLOW      ((NTSTATUS)0x80000005)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000D)
#define STATUS_ILLEGAL_CHARACTER    ((NTSTATUS)0xC0000161)
#define STATUS_UNMAPPABLE_CHARACTER ((NTSTATUS)0xC0000162)

/* ---- NLS format constants (ntnls.h, nlsxlat.c) ---- */

#define MAXIMUM_LEADBYTES   12
#define MAX_DEFAULTCHAR     2

#define CP_HEADER_WORDS     13   /* offMB + 6 USHORT fields + 12 LeadByte bytes */
#define MB_TBL_SIZE         256  /* size of MB table in USHORTs */
#define GLYPH_TBL_SIZE      256  /* size of GLYPH table in USHORTs */
#define DBCS_TBL_SIZE       256  /* size of DBCS lead-byte offset table in USHORTs */
#define GLYPH_HEADER        1    /* size of GLYPH table header in USHORTs */
#define DBCS_HEADER         1    /* size of DBCS table header in USHORTs */
#define LANG_HEADER         1    /* size of LANGUAGE file header in USHORTs */
#define UP_HEADER           1    /* size of UPPERCASE table header in USHORTs */
#define LO_HEADER           1    /* size of LOWERCASE table header in USHORTs */
#define WC_TBL_CHARS        65536u
#define SBCS_WC_WORDS       (WC_TBL_CHARS / 2u) /* 65536 bytes */
#define DBCS_WC_WORDS       WC_TBL_CHARS        /* 131072 bytes */
#define TABLE844_L1_SIZE    256u
#define TABLE844_SLICE_SIZE 16u

/* ---- Validation error codes (for diagnostic export) ---- */

#define NLS_ERR_NONE                0u
#define NLS_ERR_NULL_PTR            1u
#define NLS_ERR_UNALIGNED_SIZE      2u
#define NLS_ERR_TOO_SMALL           3u
#define NLS_ERR_BAD_OFF_MB          4u
#define NLS_ERR_BAD_MAX_CHAR_SIZE   5u
#define NLS_ERR_BAD_LEAD_BYTE       6u
#define NLS_ERR_MB_OUT_OF_BOUNDS    7u
#define NLS_ERR_GLYPH_OUT_OF_BOUNDS 8u
#define NLS_ERR_DBCS_OUT_OF_BOUNDS  9u
#define NLS_ERR_WC_OUT_OF_BOUNDS    10u
#define NLS_ERR_BAD_LANG_HEADER     11u
#define NLS_ERR_UPCASE_OOB          12u
#define NLS_ERR_DOWNCASE_OOB        13u
#define NLS_ERR_844_LEVEL2_OOB      14u
#define NLS_ERR_844_LEVEL3_OOB      15u

/* ---- NTNLS structures (public/sdk/inc/ntnls.h, winnls.h) ---- */

typedef struct _CPTABLEINFO {
    USHORT CodePage;
    USHORT MaximumCharacterSize;
    USHORT DefaultChar;
    USHORT UniDefaultChar;
    USHORT TransDefaultChar;
    USHORT TransUniDefaultChar;
    USHORT DBCSCodePage;
    UCHAR  LeadByte[MAXIMUM_LEADBYTES];
    const USHORT *MultiByteTable;
    const void   *WideCharTable;
    const USHORT *DBCSRanges;
    const USHORT *DBCSOffsets;
} CPTABLEINFO;

typedef struct _NLSTABLEINFO {
    CPTABLEINFO   OemTableInfo;
    CPTABLEINFO   AnsiTableInfo;
    const USHORT *UpperCaseTable;
    const USHORT *LowerCaseTable;
} NLSTABLEINFO;

typedef struct _CPINFO {
    ULONG MaxCharSize;
    BYTE  DefaultChar[MAX_DEFAULTCHAR];
    BYTE  LeadByte[MAXIMUM_LEADBYTES];
} CPINFO;

/* ---- 8:4:4 table traversal macros (base/ntos/rtl/ntrtlp.h) ---- */

#define GET8(w)   ((ULONG)(((USHORT)(w) >> 8) & 0xFFu))
#define GETHI4(w) ((ULONG)(((USHORT)(w) >> 4) & 0x0Fu))
#define GETLO4(w) ((ULONG)((USHORT)(w) & 0x0Fu))

#define TRAVERSE844W(pTable, wch) \
    ((pTable)[(pTable)[(pTable)[GET8(wch)] + GETHI4(wch)] + GETLO4(wch)])

/* ---- Static arena and NLS globals (zero imports) ---- */

#define NLS_ARENA_CAPACITY (512u * 1024u)

static BYTE     g_arena[NLS_ARENA_CAPACITY];
static uint32_t g_arena_off = 0;
static uint32_t g_last_err  = NLS_ERR_NONE;

static const USHORT *g_ansi_to_uni     = NULL;
static const BYTE   *g_uni_to_ansi     = NULL;
static const USHORT *g_uni_to_mb_ansi  = NULL;
static const USHORT *g_mb_ansi_tables  = NULL;
static USHORT        g_lead_byte_ansi[DBCS_TBL_SIZE];
static BOOLEAN       g_mb_ansi_tag     = FALSE;
static USHORT        g_ansi_cp         = 1252;

static const USHORT *g_oem_to_uni      = NULL;
static const BYTE   *g_uni_to_oem      = NULL;
static const USHORT *g_uni_to_mb_oem   = NULL;
static const USHORT *g_mb_oem_tables   = NULL;
static USHORT        g_lead_byte_oem[DBCS_TBL_SIZE];
static BOOLEAN       g_mb_oem_tag      = FALSE;
static USHORT        g_oem_cp          = 437;
static USHORT        g_oem_def_char    = '?';
static USHORT        g_oem_trans_uni   = '?';
static USHORT        g_uni_def_char    = '?';

static const USHORT *g_upcase_844      = NULL;
static const USHORT *g_downcase_844    = NULL;

/* ---- Freestanding memory helpers ---- */

static void nls_copy(void *dst, const void *src, uint32_t n)
{
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static void nls_zero(void *dst, uint32_t n)
{
    BYTE *d = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0;
    }
}

/* ---- Arena exports ---- */

WASM_EXPORT void nls_reset_arena(void)
{
    g_arena_off = 0;
}

WASM_EXPORT BYTE *nls_alloc(uint32_t size)
{
    uint32_t aligned = (size + 7u) & ~7u;
    if (aligned > NLS_ARENA_CAPACITY || g_arena_off > NLS_ARENA_CAPACITY - aligned) {
        return NULL;
    }
    BYTE *p = &g_arena[g_arena_off];
    g_arena_off += aligned;
    return p;
}

WASM_EXPORT BYTE *nls_arena_ptr(void)
{
    return g_arena;
}

WASM_EXPORT uint32_t nls_arena_size(void)
{
    return NLS_ARENA_CAPACITY;
}

WASM_EXPORT uint32_t nls_get_last_error(void)
{
    return g_last_err;
}

WASM_EXPORT uint32_t nls_cp_table_info_size(void)
{
    return (uint32_t)sizeof(CPTABLEINFO);
}

WASM_EXPORT uint32_t nls_table_info_size(void)
{
    return (uint32_t)sizeof(NLSTABLEINFO);
}

WASM_EXPORT uint32_t nls_cpinfo_size(void)
{
    return (uint32_t)sizeof(CPINFO);
}

/* ---- Validation helpers ---- */

static NTSTATUS validate_844_table(const USHORT *table, uint32_t words)
{
    uint32_t i;
    uint32_t j;

    if (table == NULL) {
        g_last_err = NLS_ERR_NULL_PTR;
        return STATUS_INVALID_PARAMETER;
    }
    if (words < TABLE844_L1_SIZE) {
        g_last_err = NLS_ERR_TOO_SMALL;
        return STATUS_INVALID_PARAMETER;
    }

    for (i = 0; i < TABLE844_L1_SIZE; i++) {
        uint32_t l2 = (uint32_t)table[i];
        if (l2 > words || TABLE844_SLICE_SIZE > words - l2) {
            g_last_err = NLS_ERR_844_LEVEL2_OOB;
            return STATUS_INVALID_PARAMETER;
        }
        for (j = 0; j < TABLE844_SLICE_SIZE; j++) {
            uint32_t l3 = (uint32_t)table[l2 + j];
            if (l3 > words || TABLE844_SLICE_SIZE > words - l3) {
                g_last_err = NLS_ERR_844_LEVEL3_OOB;
                return STATUS_INVALID_PARAMETER;
            }
        }
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlValidateCodePageTable(const USHORT *table_base, uint32_t byte_size)
{
    uint32_t words;
    uint32_t off_mb;
    uint32_t off_wc;
    uint32_t mb_start;
    uint32_t glyph_off;
    uint32_t range_off;
    uint32_t max_char_size;
    uint32_t num_dbcs;
    uint32_t wc_start;
    uint32_t wc_needed_words;
    const BYTE *lead;
    uint32_t i;

    g_last_err = NLS_ERR_NONE;

    if (table_base == NULL) {
        g_last_err = NLS_ERR_NULL_PTR;
        return STATUS_INVALID_PARAMETER;
    }
    if ((byte_size & 1u) != 0u) {
        g_last_err = NLS_ERR_UNALIGNED_SIZE;
        return STATUS_INVALID_PARAMETER;
    }

    words = byte_size / 2u;
    if (words < CP_HEADER_WORDS + 1u + MB_TBL_SIZE + GLYPH_HEADER + DBCS_HEADER) {
        g_last_err = NLS_ERR_TOO_SMALL;
        return STATUS_INVALID_PARAMETER;
    }

    off_mb = (uint32_t)table_base[0];
    if (off_mb < CP_HEADER_WORDS || off_mb >= words) {
        g_last_err = NLS_ERR_BAD_OFF_MB;
        return STATUS_INVALID_PARAMETER;
    }

    max_char_size = (uint32_t)table_base[2];
    if (max_char_size != 1u && max_char_size != 2u) {
        g_last_err = NLS_ERR_BAD_MAX_CHAR_SIZE;
        return STATUS_INVALID_PARAMETER;
    }

    /* Validate LeadByte pairs: (low, high) with low <= high, 0,0 terminated */
    lead = (const BYTE *)&table_base[7];
    for (i = 0; i < MAXIMUM_LEADBYTES; i += 2u) {
        BYTE lo = lead[i];
        BYTE hi = lead[i + 1u];
        if (lo == 0u && hi == 0u) {
            break;
        }
        if (lo > hi || hi == 0u) {
            g_last_err = NLS_ERR_BAD_LEAD_BYTE;
            return STATUS_INVALID_PARAMETER;
        }
    }

    /* MB table bounds */
    mb_start = off_mb + 1u;
    if (mb_start > words || MB_TBL_SIZE > words - mb_start) {
        g_last_err = NLS_ERR_MB_OUT_OF_BOUNDS;
        return STATUS_INVALID_PARAMETER;
    }

    /* offWC = offMB + TableBase[offMB] */
    off_wc = off_mb + (uint32_t)table_base[off_mb];
    if (off_wc <= off_mb || off_wc >= words) {
        g_last_err = NLS_ERR_WC_OUT_OF_BOUNDS;
        return STATUS_INVALID_PARAMETER;
    }

    /* Glyph table bounds */
    glyph_off = mb_start + MB_TBL_SIZE;
    if (glyph_off >= off_wc) {
        g_last_err = NLS_ERR_GLYPH_OUT_OF_BOUNDS;
        return STATUS_INVALID_PARAMETER;
    }
    if (table_base[glyph_off] != 0u) {
        range_off = glyph_off + GLYPH_HEADER + GLYPH_TBL_SIZE;
    } else {
        range_off = glyph_off + GLYPH_HEADER;
    }
    if (range_off >= off_wc) {
        g_last_err = NLS_ERR_DBCS_OUT_OF_BOUNDS;
        return STATUS_INVALID_PARAMETER;
    }

    /* DBCS ranges and sub-table offset bounds */
    num_dbcs = (uint32_t)table_base[range_off];
    if (num_dbcs > 0u) {
        uint32_t dbcs_off = range_off + DBCS_HEADER;
        if (dbcs_off > off_wc || DBCS_TBL_SIZE > off_wc - dbcs_off) {
            g_last_err = NLS_ERR_DBCS_OUT_OF_BOUNDS;
            return STATUS_INVALID_PARAMETER;
        }
        for (i = 0; i < DBCS_TBL_SIZE; i++) {
            uint32_t entry = (uint32_t)table_base[dbcs_off + i];
            if (entry != 0u) {
                uint32_t sub_start = dbcs_off + entry;
                if (sub_start > off_wc || 256u > off_wc - sub_start) {
                    g_last_err = NLS_ERR_DBCS_OUT_OF_BOUNDS;
                    return STATUS_INVALID_PARAMETER;
                }
            }
        }
    }

    /* WideChar table bounds */
    wc_start = off_wc + 1u;
    wc_needed_words = (num_dbcs > 0u || max_char_size == 2u) ? DBCS_WC_WORDS : SBCS_WC_WORDS;
    if (wc_start > words || wc_needed_words > words - wc_start) {
        g_last_err = NLS_ERR_WC_OUT_OF_BOUNDS;
        return STATUS_INVALID_PARAMETER;
    }

    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlValidateUpcaseTable(const USHORT *table_base, uint32_t byte_size)
{
    uint32_t words;
    uint32_t off_up;
    uint32_t off_lo;
    uint32_t up_start;
    uint32_t up_words;
    uint32_t lo_start;
    uint32_t lo_words;
    NTSTATUS st;

    g_last_err = NLS_ERR_NONE;

    if (table_base == NULL) {
        g_last_err = NLS_ERR_NULL_PTR;
        return STATUS_INVALID_PARAMETER;
    }
    if ((byte_size & 1u) != 0u) {
        g_last_err = NLS_ERR_UNALIGNED_SIZE;
        return STATUS_INVALID_PARAMETER;
    }

    words = byte_size / 2u;
    if (words < LANG_HEADER + UP_HEADER + TABLE844_L1_SIZE + LO_HEADER + TABLE844_L1_SIZE) {
        g_last_err = NLS_ERR_TOO_SMALL;
        return STATUS_INVALID_PARAMETER;
    }
    if (table_base[0] != LANG_HEADER) {
        g_last_err = NLS_ERR_BAD_LANG_HEADER;
        return STATUS_INVALID_PARAMETER;
    }

    off_up = LANG_HEADER;
    off_lo = off_up + (uint32_t)table_base[off_up];
    if (off_lo <= off_up + UP_HEADER || off_lo >= words) {
        g_last_err = NLS_ERR_UPCASE_OOB;
        return STATUS_INVALID_PARAMETER;
    }

    up_start = off_up + UP_HEADER;
    up_words = off_lo - up_start;
    st = validate_844_table(table_base + up_start, up_words);
    if (st != STATUS_SUCCESS) {
        return st;
    }

    lo_start = off_lo + LO_HEADER;
    if (lo_start >= words) {
        g_last_err = NLS_ERR_DOWNCASE_OOB;
        return STATUS_INVALID_PARAMETER;
    }
    lo_words = words - lo_start;
    st = validate_844_table(table_base + lo_start, lo_words);
    if (st != STATUS_SUCCESS) {
        return st;
    }

    return STATUS_SUCCESS;
}

/* ---- Table initialization (base/ntos/rtl/nlsxlat.c) ---- */

WASM_EXPORT void RtlInitCodePageTable(const USHORT *table_base, CPTABLEINFO *cp_table)
{
    USHORT off_mb;
    USHORT off_wc;
    const USHORT *p_glyph;
    const USHORT *p_range;

    if (table_base == NULL || cp_table == NULL) {
        return;
    }

    off_mb = table_base[0];
    off_wc = (USHORT)(off_mb + table_base[off_mb]);

    cp_table->CodePage             = table_base[1];
    cp_table->MaximumCharacterSize = table_base[2];
    cp_table->DefaultChar          = table_base[3];
    cp_table->UniDefaultChar       = table_base[4];
    cp_table->TransDefaultChar     = table_base[5];
    cp_table->TransUniDefaultChar  = table_base[6];

    nls_copy(cp_table->LeadByte, &table_base[7], MAXIMUM_LEADBYTES);

    cp_table->MultiByteTable = table_base + off_mb + 1u;
    p_glyph = cp_table->MultiByteTable + MB_TBL_SIZE;

    if (p_glyph[0] != 0u) {
        p_range = p_glyph + GLYPH_HEADER + GLYPH_TBL_SIZE;
    } else {
        p_range = p_glyph + GLYPH_HEADER;
    }
    cp_table->DBCSRanges = p_range;

    if (p_range[0] > 0u) {
        cp_table->DBCSOffsets  = p_range + DBCS_HEADER;
        cp_table->DBCSCodePage = 1;
    } else {
        cp_table->DBCSCodePage = 0;
        cp_table->DBCSOffsets  = NULL;
    }

    cp_table->WideCharTable = table_base + off_wc + 1u;
}

WASM_EXPORT NTSTATUS RtlInitCodePageTableChecked(
    const USHORT *table_base,
    uint32_t byte_size,
    CPTABLEINFO *cp_table)
{
    NTSTATUS st;

    if (cp_table == NULL) {
        g_last_err = NLS_ERR_NULL_PTR;
        return STATUS_INVALID_PARAMETER;
    }

    st = RtlValidateCodePageTable(table_base, byte_size);
    if (st != STATUS_SUCCESS) {
        nls_zero(cp_table, (uint32_t)sizeof(*cp_table));
        return st;
    }

    RtlInitCodePageTable(table_base, cp_table);
    return STATUS_SUCCESS;
}

WASM_EXPORT void RtlpInitUpcaseTable(const USHORT *table_base, NLSTABLEINFO *nls_info)
{
    USHORT off_up;
    USHORT off_lo;

    if (table_base == NULL || nls_info == NULL) {
        return;
    }

    off_up = LANG_HEADER;
    off_lo = (USHORT)(off_up + table_base[off_up]);

    nls_info->UpperCaseTable = table_base + off_up + UP_HEADER;
    nls_info->LowerCaseTable = table_base + off_lo + LO_HEADER;
}

WASM_EXPORT void RtlInitNlsTables(
    const USHORT *ansi_base,
    const USHORT *oem_base,
    const USHORT *lang_base,
    NLSTABLEINFO *table_info)
{
    if (table_info == NULL) {
        return;
    }
    RtlInitCodePageTable(ansi_base, &table_info->AnsiTableInfo);
    RtlInitCodePageTable(oem_base, &table_info->OemTableInfo);
    RtlpInitUpcaseTable(lang_base, table_info);
}

WASM_EXPORT NTSTATUS RtlInitNlsTablesChecked(
    const USHORT *ansi_base,
    uint32_t ansi_bytes,
    const USHORT *oem_base,
    uint32_t oem_bytes,
    const USHORT *lang_base,
    uint32_t lang_bytes,
    NLSTABLEINFO *table_info)
{
    NTSTATUS st;

    if (table_info == NULL) {
        g_last_err = NLS_ERR_NULL_PTR;
        return STATUS_INVALID_PARAMETER;
    }

    nls_zero(table_info, (uint32_t)sizeof(*table_info));

    st = RtlInitCodePageTableChecked(ansi_base, ansi_bytes, &table_info->AnsiTableInfo);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    st = RtlInitCodePageTableChecked(oem_base, oem_bytes, &table_info->OemTableInfo);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    st = RtlValidateUpcaseTable(lang_base, lang_bytes);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    RtlpInitUpcaseTable(lang_base, table_info);
    return STATUS_SUCCESS;
}

WASM_EXPORT void RtlResetRtlTranslations(const NLSTABLEINFO *table_info)
{
    if (table_info == NULL) {
        return;
    }

    if (table_info->AnsiTableInfo.DBCSCodePage && table_info->AnsiTableInfo.DBCSOffsets != NULL) {
        nls_copy(g_lead_byte_ansi, table_info->AnsiTableInfo.DBCSOffsets, DBCS_TBL_SIZE * sizeof(USHORT));
    } else {
        nls_zero(g_lead_byte_ansi, DBCS_TBL_SIZE * sizeof(USHORT));
    }

    g_mb_ansi_tables = table_info->AnsiTableInfo.DBCSOffsets;
    g_ansi_to_uni    = table_info->AnsiTableInfo.MultiByteTable;
    g_uni_to_ansi    = (const BYTE *)table_info->AnsiTableInfo.WideCharTable;
    g_uni_to_mb_ansi = (const USHORT *)table_info->AnsiTableInfo.WideCharTable;
    g_mb_ansi_tag    = table_info->AnsiTableInfo.DBCSCodePage ? TRUE : FALSE;
    g_ansi_cp        = table_info->AnsiTableInfo.CodePage;

    if (table_info->OemTableInfo.DBCSCodePage && table_info->OemTableInfo.DBCSOffsets != NULL) {
        nls_copy(g_lead_byte_oem, table_info->OemTableInfo.DBCSOffsets, DBCS_TBL_SIZE * sizeof(USHORT));
    } else {
        nls_zero(g_lead_byte_oem, DBCS_TBL_SIZE * sizeof(USHORT));
    }

    g_mb_oem_tables = table_info->OemTableInfo.DBCSOffsets;
    g_oem_to_uni    = table_info->OemTableInfo.MultiByteTable;
    g_uni_to_oem    = (const BYTE *)table_info->OemTableInfo.WideCharTable;
    g_uni_to_mb_oem = (const USHORT *)table_info->OemTableInfo.WideCharTable;
    g_mb_oem_tag    = table_info->OemTableInfo.DBCSCodePage ? TRUE : FALSE;
    g_oem_cp        = table_info->OemTableInfo.CodePage;
    g_oem_def_char  = table_info->OemTableInfo.DefaultChar;
    g_oem_trans_uni = table_info->OemTableInfo.TransDefaultChar;

    g_upcase_844    = table_info->UpperCaseTable;
    g_downcase_844  = table_info->LowerCaseTable;
    g_uni_def_char  = table_info->AnsiTableInfo.UniDefaultChar;
}

WASM_EXPORT void RtlGetDefaultCodePage(USHORT *ansi_cp, USHORT *oem_cp)
{
    if (ansi_cp != NULL) {
        *ansi_cp = g_ansi_cp;
    }
    if (oem_cp != NULL) {
        *oem_cp = g_oem_cp;
    }
}

/* ---- CPINFO and lead-byte helpers ---- */

WASM_EXPORT NTSTATUS RtlExtractCPInfo(const CPTABLEINFO *cp_table, CPINFO *out_info)
{
    if (cp_table == NULL || out_info == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    out_info->MaxCharSize = (ULONG)cp_table->MaximumCharacterSize;
    if (HIBYTE_W(cp_table->DefaultChar) != 0u) {
        out_info->DefaultChar[0] = HIBYTE_W(cp_table->DefaultChar);
        out_info->DefaultChar[1] = LOBYTE_W(cp_table->DefaultChar);
    } else {
        out_info->DefaultChar[0] = LOBYTE_W(cp_table->DefaultChar);
        out_info->DefaultChar[1] = 0u;
    }
    nls_copy(out_info->LeadByte, cp_table->LeadByte, MAXIMUM_LEADBYTES);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t RtlGetLeadByteRangeCount(const CPTABLEINFO *cp_table)
{
    uint32_t i;
    uint32_t count = 0;

    if (cp_table == NULL) {
        return 0;
    }
    for (i = 0; i < MAXIMUM_LEADBYTES; i += 2u) {
        BYTE lo = cp_table->LeadByte[i];
        BYTE hi = cp_table->LeadByte[i + 1u];
        if (lo == 0u && hi == 0u) {
            break;
        }
        count++;
    }
    return count;
}

WASM_EXPORT uint32_t RtlIsLeadByteInTable(const CPTABLEINFO *cp_table, BYTE test_char)
{
    uint32_t i;

    if (cp_table == NULL || !cp_table->DBCSCodePage) {
        return 0;
    }
    if (cp_table->DBCSOffsets != NULL) {
        return cp_table->DBCSOffsets[test_char] != 0u ? 1u : 0u;
    }
    for (i = 0; i < MAXIMUM_LEADBYTES; i += 2u) {
        BYTE lo = cp_table->LeadByte[i];
        BYTE hi = cp_table->LeadByte[i + 1u];
        if (lo == 0u && hi == 0u) {
            break;
        }
        if (test_char >= lo && test_char <= hi) {
            return 1u;
        }
    }
    return 0;
}

/* ---- 8:4:4 BMP upcase/downcase helpers (ntrtlp.h, rtl/nls.c) ---- */

WASM_EXPORT WCHAR RtlTraverse844W(const USHORT *table, WCHAR wch)
{
    if (table == NULL) {
        return 0;
    }
    return TRAVERSE844W(table, wch);
}

WASM_EXPORT WCHAR RtlUpcaseUnicodeCharWithTable(const USHORT *upcase_table, WCHAR ch)
{
    if (ch < (WCHAR)'a') {
        return ch;
    }
    if (ch <= (WCHAR)'z') {
        return (WCHAR)(ch - ('a' - 'A'));
    }
    if (upcase_table == NULL) {
        return ch;
    }
    return (WCHAR)(ch + TRAVERSE844W(upcase_table, ch));
}

WASM_EXPORT WCHAR RtlDowncaseUnicodeCharWithTable(const USHORT *downcase_table, WCHAR ch)
{
    if (ch < (WCHAR)'A') {
        return ch;
    }
    if (ch <= (WCHAR)'Z') {
        return (WCHAR)(ch + ('a' - 'A'));
    }
    if (downcase_table == NULL) {
        return ch;
    }
    return (WCHAR)(ch + TRAVERSE844W(downcase_table, ch));
}

WASM_EXPORT WCHAR RtlUpcaseUnicodeChar(WCHAR ch)
{
    return RtlUpcaseUnicodeCharWithTable(g_upcase_844, ch);
}

WASM_EXPORT WCHAR RtlDowncaseUnicodeChar(WCHAR ch)
{
    return RtlDowncaseUnicodeCharWithTable(g_downcase_844, ch);
}

WASM_EXPORT uint32_t RtlUpcaseUnicodeBuffer(WCHAR *dst, const WCHAR *src, uint32_t char_count)
{
    uint32_t i;
    if (dst == NULL || src == NULL) {
        return 0;
    }
    for (i = 0; i < char_count; i++) {
        dst[i] = RtlUpcaseUnicodeChar(src[i]);
    }
    return char_count;
}

WASM_EXPORT uint32_t RtlDowncaseUnicodeBuffer(WCHAR *dst, const WCHAR *src, uint32_t char_count)
{
    uint32_t i;
    if (dst == NULL || src == NULL) {
        return 0;
    }
    for (i = 0; i < char_count; i++) {
        dst[i] = RtlDowncaseUnicodeChar(src[i]);
    }
    return char_count;
}

/* ---- MB <-> Unicode conversion over loaded CPTABLEINFO (nlsxlat.c) ---- */

WASM_EXPORT NTSTATUS RtlCustomCPToUnicodeN(
    const CPTABLEINFO *custom_cp,
    WCHAR *unicode_str,
    ULONG max_bytes_unicode,
    ULONG *bytes_in_unicode,
    const BYTE *custom_str,
    ULONG bytes_in_custom)
{
    ULONG max_chars;
    ULONG i;

    if (custom_cp == NULL || custom_cp->MultiByteTable == NULL ||
        (unicode_str == NULL && max_bytes_unicode != 0u) ||
        (custom_str == NULL && bytes_in_custom != 0u)) {
        return STATUS_INVALID_PARAMETER;
    }

    max_chars = max_bytes_unicode / (ULONG)sizeof(WCHAR);

    if (!custom_cp->DBCSCodePage) {
        ULONG count = (max_chars < bytes_in_custom) ? max_chars : bytes_in_custom;
        const USHORT *table = custom_cp->MultiByteTable;

        for (i = 0; i < count; i++) {
            unicode_str[i] = table[custom_str[i]];
        }
        if (bytes_in_unicode != NULL) {
            *bytes_in_unicode = count * (ULONG)sizeof(WCHAR);
        }
        return (bytes_in_custom <= max_chars) ? STATUS_SUCCESS : STATUS_BUFFER_OVERFLOW;
    } else {
        const USHORT *lead_info = custom_cp->DBCSOffsets;
        WCHAR *dst = unicode_str;
        const BYTE *src = custom_str;
        ULONG rem_in = bytes_in_custom;
        ULONG rem_out = max_chars;

        if (lead_info == NULL) {
            return STATUS_INVALID_PARAMETER;
        }

        while (rem_out != 0u && rem_in != 0u) {
            rem_out--;
            rem_in--;
            if (lead_info[*src] != 0u) {
                USHORT entry;
                if (rem_in == 0u) {
                    *dst++ = 0;
                    break;
                }
                entry = lead_info[*src++];
                *dst++ = lead_info[entry + *src++];
                rem_in--;
            } else {
                *dst++ = custom_cp->MultiByteTable[*src++];
            }
        }

        if (bytes_in_unicode != NULL) {
            *bytes_in_unicode = (ULONG)(dst - unicode_str) * (ULONG)sizeof(WCHAR);
        }
        return (rem_in <= rem_out) ? STATUS_SUCCESS : STATUS_BUFFER_OVERFLOW;
    }
}

WASM_EXPORT NTSTATUS RtlUnicodeToCustomCPN(
    const CPTABLEINFO *custom_cp,
    BYTE *custom_str,
    ULONG max_bytes_custom,
    ULONG *bytes_in_custom,
    const WCHAR *unicode_str,
    ULONG bytes_in_unicode)
{
    ULONG chars_in;
    ULONG i;

    if (custom_cp == NULL || custom_cp->WideCharTable == NULL ||
        (custom_str == NULL && max_bytes_custom != 0u) ||
        (unicode_str == NULL && bytes_in_unicode != 0u)) {
        return STATUS_INVALID_PARAMETER;
    }

    chars_in = bytes_in_unicode / (ULONG)sizeof(WCHAR);

    if (!custom_cp->DBCSCodePage) {
        ULONG count = (chars_in < max_bytes_custom) ? chars_in : max_bytes_custom;
        const BYTE *table = (const BYTE *)custom_cp->WideCharTable;

        for (i = 0; i < count; i++) {
            custom_str[i] = table[unicode_str[i]];
        }
        if (bytes_in_custom != NULL) {
            *bytes_in_custom = count;
        }
        return (chars_in <= max_bytes_custom) ? STATUS_SUCCESS : STATUS_BUFFER_OVERFLOW;
    } else {
        const USHORT *wide_table = (const USHORT *)custom_cp->WideCharTable;
        BYTE *dst = custom_str;
        const WCHAR *src = unicode_str;
        ULONG rem_in = chars_in;
        ULONG rem_out = max_bytes_custom;

        while (rem_in != 0u && rem_out != 0u) {
            USHORT mb = wide_table[*src++];
            if (HIBYTE_W(mb) != 0u) {
                if (rem_out < 2u) {
                    rem_out = 0u;
                    break;
                }
                *dst++ = HIBYTE_W(mb);
                rem_out--;
            }
            *dst++ = LOBYTE_W(mb);
            rem_out--;
            rem_in--;
        }

        if (bytes_in_custom != NULL) {
            *bytes_in_custom = (ULONG)(dst - custom_str);
        }
        return (rem_in <= rem_out) ? STATUS_SUCCESS : STATUS_BUFFER_OVERFLOW;
    }
}

WASM_EXPORT NTSTATUS RtlUpcaseUnicodeToCustomCPN(
    const CPTABLEINFO *custom_cp,
    BYTE *custom_str,
    ULONG max_bytes_custom,
    ULONG *bytes_in_custom,
    const WCHAR *unicode_str,
    ULONG bytes_in_unicode)
{
    ULONG chars_in;
    ULONG i;

    if (custom_cp == NULL || custom_cp->MultiByteTable == NULL || custom_cp->WideCharTable == NULL ||
        (custom_str == NULL && max_bytes_custom != 0u) ||
        (unicode_str == NULL && bytes_in_unicode != 0u)) {
        return STATUS_INVALID_PARAMETER;
    }

    chars_in = bytes_in_unicode / (ULONG)sizeof(WCHAR);

    if (!custom_cp->DBCSCodePage) {
        ULONG count = (chars_in < max_bytes_custom) ? chars_in : max_bytes_custom;
        const BYTE *wc_table = (const BYTE *)custom_cp->WideCharTable;
        const USHORT *mb_table = custom_cp->MultiByteTable;

        for (i = 0; i < count; i++) {
            BYTE sb = wc_table[unicode_str[i]];
            WCHAR uch = mb_table[sb];
            uch = RtlUpcaseUnicodeChar(uch);
            custom_str[i] = wc_table[uch];
        }
        if (bytes_in_custom != NULL) {
            *bytes_in_custom = count;
        }
        return (chars_in <= max_bytes_custom) ? STATUS_SUCCESS : STATUS_BUFFER_OVERFLOW;
    } else {
        const USHORT *wide_table = (const USHORT *)custom_cp->WideCharTable;
        const USHORT *lead_info = custom_cp->DBCSOffsets;
        BYTE *dst = custom_str;
        const WCHAR *src = unicode_str;
        ULONG rem_in = chars_in;
        ULONG rem_out = max_bytes_custom;

        if (lead_info == NULL) {
            return STATUS_INVALID_PARAMETER;
        }

        while (rem_in != 0u && rem_out != 0u) {
            USHORT mb = wide_table[*src++];
            WCHAR uch;
            if (lead_info[HIBYTE_W(mb)] != 0u) {
                USHORT entry = lead_info[HIBYTE_W(mb)];
                uch = lead_info[entry + LOBYTE_W(mb)];
            } else {
                uch = custom_cp->MultiByteTable[LOBYTE_W(mb)];
            }
            uch = RtlUpcaseUnicodeChar(uch);
            mb = wide_table[uch];

            if (HIBYTE_W(mb) != 0u) {
                if (rem_out < 2u) {
                    rem_out = 0u;
                    break;
                }
                *dst++ = HIBYTE_W(mb);
                rem_out--;
            }
            *dst++ = LOBYTE_W(mb);
            rem_out--;
            rem_in--;
        }

        if (bytes_in_custom != NULL) {
            *bytes_in_custom = (ULONG)(dst - custom_str);
        }
        return (rem_in <= rem_out) ? STATUS_SUCCESS : STATUS_BUFFER_OVERFLOW;
    }
}

/* ---- CPTABLEINFO field getters ---- */

WASM_EXPORT uint32_t nls_cp_get_codepage(const CPTABLEINFO *cp)
{
    return cp != NULL ? (uint32_t)cp->CodePage : 0u;
}

WASM_EXPORT uint32_t nls_cp_get_max_char_size(const CPTABLEINFO *cp)
{
    return cp != NULL ? (uint32_t)cp->MaximumCharacterSize : 0u;
}

WASM_EXPORT uint32_t nls_cp_get_default_char(const CPTABLEINFO *cp)
{
    return cp != NULL ? (uint32_t)cp->DefaultChar : 0u;
}

WASM_EXPORT uint32_t nls_cp_get_uni_default_char(const CPTABLEINFO *cp)
{
    return cp != NULL ? (uint32_t)cp->UniDefaultChar : 0u;
}

WASM_EXPORT uint32_t nls_cp_get_trans_default_char(const CPTABLEINFO *cp)
{
    return cp != NULL ? (uint32_t)cp->TransDefaultChar : 0u;
}

WASM_EXPORT uint32_t nls_cp_get_trans_uni_default_char(const CPTABLEINFO *cp)
{
    return cp != NULL ? (uint32_t)cp->TransUniDefaultChar : 0u;
}

WASM_EXPORT uint32_t nls_cp_is_dbcs(const CPTABLEINFO *cp)
{
    return (cp != NULL && cp->DBCSCodePage != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t nls_cp_get_lead_byte(const CPTABLEINFO *cp, uint32_t index)
{
    if (cp == NULL || index >= MAXIMUM_LEADBYTES) {
        return 0u;
    }
    return (uint32_t)cp->LeadByte[index];
}

WASM_EXPORT uint32_t nls_active_ansi_cp(void)
{
    return (uint32_t)g_ansi_cp;
}

WASM_EXPORT uint32_t nls_active_oem_cp(void)
{
    return (uint32_t)g_oem_cp;
}

WASM_EXPORT uint32_t nls_active_has_upcase(void)
{
    return g_upcase_844 != NULL ? 1u : 0u;
}

WASM_EXPORT uint32_t nls_active_has_downcase(void)
{
    return g_downcase_844 != NULL ? 1u : 0u;
}
