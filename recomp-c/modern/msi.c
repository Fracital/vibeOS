/*
 * Modern Windows msi.dll (Windows Installer) core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Installer SDK contracts:
 *       msi.h      (MSIHANDLE, INSTALLSTATE_*, INSTALLPROPERTY_*,
 *                   MsiOpenPackageW, MsiCloseHandle, MsiCloseAllHandles,
 *                   MsiEnumProductsW, MsiGetProductInfoW,
 *                   MsiQueryProductStateW, MsiDecomposeDescriptorW)
 *       msiquery.h (MSIDBOPEN_*, MSIDBSTATE_*, MSICOLINFO_*, MSIMODIFY_*,
 *                   MSICONDITION_*, MSI_NULL_INTEGER, PID_*,
 *                   MsiCreateRecord, MsiRecordGetFieldCount, MsiRecordIsNull,
 *                   MsiRecordSetInteger, MsiRecordGetInteger,
 *                   MsiRecordSetStringA/W, MsiRecordGetStringA/W,
 *                   MsiRecordDataSize, MsiRecordClearData,
 *                   MsiOpenDatabaseA/W, MsiDatabaseCommit,
 *                   MsiGetDatabaseState, MsiDatabaseIsTablePersistentW,
 *                   MsiDatabaseGetPrimaryKeysW, MsiDatabaseOpenViewA/W,
 *                   MsiViewExecute, MsiViewFetch, MsiViewClose,
 *                   MsiViewGetColumnInfo, MsiViewModify, MsiViewGetErrorW,
 *                   MsiGetPropertyA/W, MsiSetPropertyA/W,
 *                   MsiGetActiveDatabase, MsiEvaluateConditionW,
 *                   MsiFormatRecordW, MsiGetSummaryInformationW,
 *                   MsiSummaryInfoGetPropertyW, MsiSummaryInfoSetPropertyW,
 *                   MsiSummaryInfoGetPropertyCount, MsiSummaryInfoPersist)
 *       winerror.h (ERROR_SUCCESS, ERROR_INVALID_HANDLE, ERROR_INVALID_DATA,
 *                   ERROR_OUTOFMEMORY, ERROR_INVALID_PARAMETER,
 *                   ERROR_INSUFFICIENT_BUFFER, ERROR_MORE_DATA,
 *                   ERROR_NO_MORE_ITEMS, ERROR_OPEN_FAILED,
 *                   ERROR_UNKNOWN_PRODUCT, ERROR_UNKNOWN_PROPERTY,
 *                   ERROR_BAD_QUERY_SYNTAX, ERROR_INVALID_FIELD,
 *                   ERROR_FUNCTION_FAILED, ERROR_DATATYPE_MISMATCH,
 *                   ERROR_CREATE_FAILED, ERROR_INSTALL_PACKAGE_INVALID)
 *   - Windows Installer compressed GUID (packed/squished GUID) and Darwin
 *     descriptor layout used under Installer\\Products registry keys.
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/msi_ucrt/msi_sql.rs
 *         (MsiColumnType, MsiColumnDef, MsiValue, MsiRecord 1-based fields,
 *          MsiTable, MsiDatabase, MsiView, Property table helpers,
 *          SQL subset: CREATE TABLE, DROP TABLE, INSERT INTO, SELECT,
 *          UPDATE, DELETE FROM, WHERE, ORDER BY, DISTINCT, ? parameters,
 *          _Tables and _Columns virtual catalog tables, MsiFormatRecordW
 *          [Property] and [N] substitution)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit by-value parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  INT;
typedef uint32_t UINT;
typedef uint32_t MSIHANDLE;

typedef struct {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} MSI_FILETIME;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (winerror.h) ---- */

#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_HANDLE            6u
#define ERROR_INVALID_DATA              13u
#define ERROR_OUTOFMEMORY               14u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_OPEN_FAILED               110u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_MORE_DATA                 234u
#define ERROR_NO_MORE_ITEMS             259u
#define ERROR_UNKNOWN_PRODUCT           1605u
#define ERROR_UNKNOWN_PROPERTY          1608u
#define ERROR_BAD_QUERY_SYNTAX          1615u
#define ERROR_INVALID_FIELD             1616u
#define ERROR_INSTALL_PACKAGE_INVALID   1620u
#define ERROR_FUNCTION_FAILED           1627u
#define ERROR_DATATYPE_MISMATCH         1629u
#define ERROR_CREATE_FAILED             1631u

/* ---- MSI constants (msi.h / msiquery.h) ---- */

#define MSI_NULL_INTEGER                ((INT)0x80000000u)
#define MSI_INVALID_HANDLE              0u

#define MSIDBOPEN_READONLY              0u
#define MSIDBOPEN_TRANSACT              1u
#define MSIDBOPEN_DIRECT                2u
#define MSIDBOPEN_CREATE                3u
#define MSIDBOPEN_CREATEDIRECT          4u

#define MSIDBSTATE_ERROR                (-1)
#define MSIDBSTATE_READ                 0
#define MSIDBSTATE_WRITE                1

#define MSICOLINFO_NAMES                0u
#define MSICOLINFO_TYPES                1u

#define MSIMODIFY_SEEK                  ((UINT)-1)
#define MSIMODIFY_REFRESH               0u
#define MSIMODIFY_INSERT                1u
#define MSIMODIFY_UPDATE                2u
#define MSIMODIFY_ASSIGN                3u
#define MSIMODIFY_REPLACE               4u
#define MSIMODIFY_MERGE                 5u
#define MSIMODIFY_DELETE                6u
#define MSIMODIFY_INSERT_TEMPORARY      7u
#define MSIMODIFY_VALIDATE              8u
#define MSIMODIFY_VALIDATE_NEW          9u
#define MSIMODIFY_VALIDATE_FIELD        10u
#define MSIMODIFY_VALIDATE_DELETE       11u

#define MSICONDITION_FALSE              0
#define MSICONDITION_TRUE               1
#define MSICONDITION_NONE               2
#define MSICONDITION_ERROR              3

#define INSTALLSTATE_BADCONFIG          (-6)
#define INSTALLSTATE_INCOMPLETE         (-5)
#define INSTALLSTATE_SOURCEABSENT       (-4)
#define INSTALLSTATE_MOREDATA           (-3)
#define INSTALLSTATE_INVALIDARG         (-2)
#define INSTALLSTATE_UNKNOWN            (-1)
#define INSTALLSTATE_BROKEN             0
#define INSTALLSTATE_ADVERTISED         1
#define INSTALLSTATE_ABSENT             2
#define INSTALLSTATE_LOCAL              3
#define INSTALLSTATE_SOURCE             4
#define INSTALLSTATE_DEFAULT            5

/* Summary Information PIDs (msiquery.h) */
#define PID_DICTIONARY                  0u
#define PID_CODEPAGE                    1u
#define PID_TITLE                       2u
#define PID_SUBJECT                     3u
#define PID_AUTHOR                      4u
#define PID_KEYWORDS                    5u
#define PID_COMMENTS                    6u
#define PID_TEMPLATE                    7u
#define PID_LASTAUTHOR                  8u
#define PID_REVNUMBER                   9u
#define PID_EDITTIME                    10u
#define PID_LASTPRINTED                 11u
#define PID_CREATE_DTM                  12u
#define PID_LASTSAVE_DTM                13u
#define PID_PAGECOUNT                   14u
#define PID_WORDCOUNT                   15u
#define PID_CHARCOUNT                   16u
#define PID_THUMBNAIL                   17u
#define PID_APPNAME                     18u
#define PID_SECURITY                    19u
#define PID_MAX_COUNT                   20u

/* Variant types used by Summary Info */
#define VT_EMPTY                        0u
#define VT_I2                           2u
#define VT_I4                           3u
#define VT_LPSTR                        30u
#define VT_FILETIME                     64u

/* ---- Handle tagging ---- */

#define HND_KIND_SHIFT                  24u
#define HND_INDEX_MASK                  0x0000FFFFu
#define HND_GEN_SHIFT                   16u
#define HND_GEN_MASK                    0xFFu

#define HND_KIND_NONE                   0u
#define HND_KIND_RECORD                 1u
#define HND_KIND_DATABASE               2u
#define HND_KIND_VIEW                   3u
#define HND_KIND_SUMINFO                4u
#define HND_KIND_INSTALL                5u

/* ---- Static pool capacities ---- */

#define MSI_MAX_STR_LEN                 128u
#define MSI_MAX_NAME_LEN                64u

#define MSI_REC_STR_SLOTS               512u
#define MSI_DB_STR_SLOTS                1024u
#define MSI_INVALID_SLOT                0xFFFFu

#define MSI_MAX_RECORDS                 64u
#define MSI_MAX_REC_FIELDS              16u /* fields 0..16 inclusive */

#define MSI_MAX_DATABASES               8u
#define MSI_MAX_TABLES_TOTAL            64u
#define MSI_MAX_COLUMNS                 12u
#define MSI_MAX_ROWS_TOTAL              512u

#define MSI_MAX_VIEWS                   32u
#define MSI_MAX_VIEW_ROWS               64u

#define MSI_MAX_SUMINFO                 8u
#define MSI_MAX_INSTALLS                8u
#define MSI_MAX_PRODUCTS                16u
#define MSI_MAX_QUERY_LEN               512u
#define MSI_MAX_FMT_LEN                 512u

/* ---- Column / cell types ---- */

#define COL_TYPE_SHORT                  1u
#define COL_TYPE_LONG                   2u
#define COL_TYPE_CHAR                   3u
#define COL_TYPE_OBJECT                 4u

#define COL_FLAG_NOT_NULL               0x01u
#define COL_FLAG_PRIMARY_KEY            0x02u
#define COL_FLAG_LOCALIZABLE            0x04u
#define COL_FLAG_TEMPORARY              0x08u

#define VAL_NULL                        0u
#define VAL_INT                         1u
#define VAL_STR                         2u

/* ---- Structures ---- */

typedef struct {
    BYTE used;
    WCHAR text[MSI_MAX_STR_LEN];
} MsiStrSlot;

typedef struct {
    BYTE kind;      /* VAL_NULL, VAL_INT, VAL_STR */
    INT  ival;
    WORD str_slot;
} MsiRecField;

typedef struct {
    BYTE used;
    BYTE gen;
    UINT field_count; /* excludes field 0 */
    MsiRecField fields[MSI_MAX_REC_FIELDS + 1u];
} MsiRecordSlot;

typedef struct {
    WCHAR name[MSI_MAX_NAME_LEN];
    BYTE  col_type;
    BYTE  flags;
    WORD  char_len;
} MsiColDef;

typedef struct {
    BYTE used;
    BYTE db_idx;
    BYTE temporary;
    BYTE col_count;
    WCHAR name[MSI_MAX_NAME_LEN];
    MsiColDef cols[MSI_MAX_COLUMNS];
} MsiTableSlot;

typedef struct {
    BYTE kind;      /* VAL_NULL, VAL_INT, VAL_STR */
    INT  ival;
    WORD str_slot;
} MsiCell;

typedef struct {
    BYTE used;
    BYTE table_idx;
    BYTE temporary;
    MsiCell cells[MSI_MAX_COLUMNS];
} MsiRowSlot;

typedef struct {
    BYTE  used;
    BYTE  gen;
    BYTE  read_only;
    BYTE  dirty;
    BYTE  suminfo_idx; /* 0xFF if none */
    WCHAR path[MSI_MAX_STR_LEN];
} MsiDbSlot;

typedef struct {
    BYTE used;
    BYTE gen;
    BYTE db_idx;
    BYTE closed;
    BYTE executed;
    BYTE sql_kind; /* 0=none,1=SELECT,2=INSERT,3=UPDATE,4=DELETE,5=CREATE,6=DROP */
    BYTE result_col_count;
    BYTE fetch_pos;
    BYTE result_count;
    BYTE distinct;
    BYTE order_desc;
    BYTE is_virtual_tables;
    BYTE is_virtual_columns;
    BYTE col_indices[MSI_MAX_COLUMNS];
    WORD row_indices[MSI_MAX_VIEW_ROWS];
    WCHAR last_err_col[MSI_MAX_NAME_LEN];
    WCHAR sql[MSI_MAX_QUERY_LEN];
    WCHAR target_table[MSI_MAX_NAME_LEN];
    WCHAR order_col[MSI_MAX_NAME_LEN];
    /* Virtual catalog rows cached on execute */
    WCHAR virt_col1[MSI_MAX_VIEW_ROWS][MSI_MAX_NAME_LEN];
    WCHAR virt_col2[MSI_MAX_VIEW_ROWS][MSI_MAX_NAME_LEN];
    INT   virt_num[MSI_MAX_VIEW_ROWS];
    WCHAR virt_type[MSI_MAX_VIEW_ROWS][16];
} MsiViewSlot;

typedef struct {
    BYTE vt;
    INT  ival;
    MSI_FILETIME ft;
    WCHAR sval[MSI_MAX_STR_LEN];
} MsiSumProp;

typedef struct {
    BYTE used;
    BYTE gen;
    BYTE db_idx; /* 0xFF if detached */
    BYTE writable;
    MsiSumProp props[PID_MAX_COUNT];
} MsiSumInfoSlot;

typedef struct {
    BYTE used;
    BYTE gen;
    BYTE db_idx;
    WCHAR package_path[MSI_MAX_STR_LEN];
} MsiInstallSlot;

typedef struct {
    BYTE  used;
    DWORD install_state;
    WCHAR product_code[40];
    WCHAR product_name[MSI_MAX_STR_LEN];
    WCHAR version_string[32];
    WCHAR publisher[MSI_MAX_NAME_LEN];
    WCHAR install_location[MSI_MAX_STR_LEN];
    WCHAR package_code[40];
    WCHAR language[16];
} MsiProductSlot;

/* ---- Global static pools ---- */

static MsiStrSlot     g_rec_strs[MSI_REC_STR_SLOTS];
static MsiStrSlot     g_db_strs[MSI_DB_STR_SLOTS];
static MsiRecordSlot  g_records[MSI_MAX_RECORDS];
static MsiTableSlot   g_tables[MSI_MAX_TABLES_TOTAL];
static MsiRowSlot     g_rows[MSI_MAX_ROWS_TOTAL];
static MsiDbSlot      g_dbs[MSI_MAX_DATABASES];
static MsiViewSlot    g_views[MSI_MAX_VIEWS];
static MsiSumInfoSlot g_suminfo[MSI_MAX_SUMINFO];
static MsiInstallSlot g_installs[MSI_MAX_INSTALLS];
static MsiProductSlot g_products[MSI_MAX_PRODUCTS];

static BYTE g_next_gen = 1u;

/* ---- Freestanding memory and string helpers ---- */

static void msi_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n > 0u) {
        *p++ = val;
        n--;
    }
}

static UINT msi_wlen(const WCHAR *s) {
    UINT n = 0u;
    if (!s) return 0u;
    while (s[n] != 0u) n++;
    return n;
}

static void msi_wcpy_n(WCHAR *dst, const WCHAR *src, UINT cap) {
    UINT i = 0u;
    if (!dst || cap == 0u) return;
    if (src) {
        while (i + 1u < cap && src[i] != 0u) {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = 0u;
}

static void msi_a2w_n(WCHAR *dst, const char *src, UINT cap) {
    UINT i = 0u;
    if (!dst || cap == 0u) return;
    if (src) {
        while (i + 1u < cap && src[i] != 0) {
            dst[i] = (WCHAR)(BYTE)src[i];
            i++;
        }
    }
    dst[i] = 0u;
}

static WCHAR msi_wtolower(WCHAR c) {
    if (c >= 'A' && c <= 'Z') return (WCHAR)(c + ('a' - 'A'));
    return c;
}

static WCHAR msi_wtoupper(WCHAR c) {
    if (c >= 'a' && c <= 'z') return (WCHAR)(c - ('a' - 'A'));
    return c;
}

static INT msi_wcmp(const WCHAR *a, const WCHAR *b) {
    UINT i = 0u;
    if (!a) a = (const WCHAR *)u"";
    if (!b) b = (const WCHAR *)u"";
    while (a[i] != 0u && b[i] != 0u) {
        if (a[i] != b[i]) return (INT)a[i] - (INT)b[i];
        i++;
    }
    return (INT)a[i] - (INT)b[i];
}

static INT msi_wicmp(const WCHAR *a, const WCHAR *b) {
    UINT i = 0u;
    if (!a) a = (const WCHAR *)u"";
    if (!b) b = (const WCHAR *)u"";
    while (a[i] != 0u && b[i] != 0u) {
        WCHAR ca = msi_wtolower(a[i]);
        WCHAR cb = msi_wtolower(b[i]);
        if (ca != cb) return (INT)ca - (INT)cb;
        i++;
    }
    return (INT)msi_wtolower(a[i]) - (INT)msi_wtolower(b[i]);
}

static BOOL msi_is_space(WCHAR c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? TRUE : FALSE;
}

static BOOL msi_is_digit(WCHAR c) {
    return (c >= '0' && c <= '9') ? TRUE : FALSE;
}

static BOOL msi_is_hex(WCHAR c) {
    return ((c >= '0' && c <= '9') ||
            (c >= 'a' && c <= 'f') ||
            (c >= 'A' && c <= 'F')) ? TRUE : FALSE;
}

static BOOL msi_is_ident_char(WCHAR c) {
    return ((c >= 'a' && c <= 'z') ||
            (c >= 'A' && c <= 'Z') ||
            (c >= '0' && c <= '9') ||
            c == '_' || c == '.') ? TRUE : FALSE;
}

static BOOL msi_parse_int(const WCHAR *s, INT *out) {
    UINT i = 0u;
    BOOL neg = FALSE;
    uint32_t acc = 0u;
    if (!s || !out) return FALSE;
    while (msi_is_space(s[i])) i++;
    if (s[i] == '-') {
        neg = TRUE;
        i++;
    } else if (s[i] == '+') {
        i++;
    }
    if (!msi_is_digit(s[i])) return FALSE;
    while (msi_is_digit(s[i])) {
        acc = acc * 10u + (uint32_t)(s[i] - '0');
        i++;
    }
    while (msi_is_space(s[i])) i++;
    if (s[i] != 0u) return FALSE;
    *out = neg ? -(INT)acc : (INT)acc;
    return TRUE;
}

static UINT msi_format_int(INT v, WCHAR *buf, UINT cap) {
    WCHAR tmp[16];
    UINT n = 0u;
    UINT len = 0u;
    uint32_t u;
    BOOL neg = FALSE;
    if (!buf || cap == 0u) return 0u;
    if (v < 0) {
        neg = TRUE;
        u = (uint32_t)(-(int64_t)v);
    } else {
        u = (uint32_t)v;
    }
    if (u == 0u) {
        tmp[n++] = '0';
    } else {
        while (u > 0u && n < 15u) {
            tmp[n++] = (WCHAR)('0' + (u % 10u));
            u /= 10u;
        }
    }
    if (neg && len + 1u < cap) buf[len++] = '-';
    while (n > 0u && len + 1u < cap) {
        buf[len++] = tmp[--n];
    }
    buf[len] = 0u;
    return len;
}

static UINT msi_write_wbuf(const WCHAR *src, WCHAR *dst, DWORD *pcch) {
    UINT len = msi_wlen(src);
    if (!pcch) return ERROR_INVALID_PARAMETER;
    if (!dst || *pcch == 0u) {
        *pcch = len;
        return dst ? ERROR_MORE_DATA : ERROR_SUCCESS;
    }
    if (*pcch <= len) {
        UINT copy = (*pcch > 0u) ? (*pcch - 1u) : 0u;
        UINT i;
        for (i = 0u; i < copy; i++) dst[i] = src[i];
        dst[copy] = 0u;
        *pcch = len;
        return ERROR_MORE_DATA;
    }
    msi_wcpy_n(dst, src, *pcch);
    *pcch = len;
    return ERROR_SUCCESS;
}

static UINT msi_write_abuf_from_w(const WCHAR *src, char *dst, DWORD *pcch) {
    UINT len = msi_wlen(src);
    if (!pcch) return ERROR_INVALID_PARAMETER;
    if (!dst || *pcch == 0u) {
        *pcch = len;
        return dst ? ERROR_MORE_DATA : ERROR_SUCCESS;
    }
    if (*pcch <= len) {
        UINT copy = (*pcch > 0u) ? (*pcch - 1u) : 0u;
        UINT i;
        for (i = 0u; i < copy; i++) dst[i] = (char)(src[i] < 128u ? src[i] : '?');
        dst[copy] = 0;
        *pcch = len;
        return ERROR_MORE_DATA;
    }
    {
        UINT i;
        for (i = 0u; i < len; i++) dst[i] = (char)(src[i] < 128u ? src[i] : '?');
        dst[len] = 0;
    }
    *pcch = len;
    return ERROR_SUCCESS;
}

/* ---- Handle helpers ---- */

static BYTE next_gen(void) {
    BYTE g = g_next_gen++;
    if (g_next_gen == 0u) g_next_gen = 1u;
    return g;
}

static MSIHANDLE make_handle(BYTE kind, UINT idx, BYTE gen) {
    return ((MSIHANDLE)kind << HND_KIND_SHIFT) |
           ((MSIHANDLE)gen << HND_GEN_SHIFT) |
           ((MSIHANDLE)idx & HND_INDEX_MASK);
}

static BYTE handle_kind(MSIHANDLE h) {
    return (BYTE)(h >> HND_KIND_SHIFT);
}

static UINT handle_idx(MSIHANDLE h) {
    return (UINT)(h & HND_INDEX_MASK);
}

static BYTE handle_gen(MSIHANDLE h) {
    return (BYTE)((h >> HND_GEN_SHIFT) & HND_GEN_MASK);
}

static MsiRecordSlot *get_record(MSIHANDLE h) {
    UINT idx;
    if (handle_kind(h) != HND_KIND_RECORD) return NULL;
    idx = handle_idx(h);
    if (idx >= MSI_MAX_RECORDS) return NULL;
    if (!g_records[idx].used || g_records[idx].gen != handle_gen(h)) return NULL;
    return &g_records[idx];
}

static MsiDbSlot *get_db(MSIHANDLE h, UINT *out_idx) {
    UINT idx;
    if (handle_kind(h) != HND_KIND_DATABASE) return NULL;
    idx = handle_idx(h);
    if (idx >= MSI_MAX_DATABASES) return NULL;
    if (!g_dbs[idx].used || g_dbs[idx].gen != handle_gen(h)) return NULL;
    if (out_idx) *out_idx = idx;
    return &g_dbs[idx];
}

static MsiViewSlot *get_view(MSIHANDLE h) {
    UINT idx;
    if (handle_kind(h) != HND_KIND_VIEW) return NULL;
    idx = handle_idx(h);
    if (idx >= MSI_MAX_VIEWS) return NULL;
    if (!g_views[idx].used || g_views[idx].gen != handle_gen(h)) return NULL;
    return &g_views[idx];
}

static MsiSumInfoSlot *get_suminfo(MSIHANDLE h) {
    UINT idx;
    if (handle_kind(h) != HND_KIND_SUMINFO) return NULL;
    idx = handle_idx(h);
    if (idx >= MSI_MAX_SUMINFO) return NULL;
    if (!g_suminfo[idx].used || g_suminfo[idx].gen != handle_gen(h)) return NULL;
    return &g_suminfo[idx];
}

static MsiInstallSlot *get_install(MSIHANDLE h) {
    UINT idx;
    if (handle_kind(h) != HND_KIND_INSTALL) return NULL;
    idx = handle_idx(h);
    if (idx >= MSI_MAX_INSTALLS) return NULL;
    if (!g_installs[idx].used || g_installs[idx].gen != handle_gen(h)) return NULL;
    return &g_installs[idx];
}

static BOOL resolve_db_idx(MSIHANDLE h, UINT *out_db_idx) {
    if (handle_kind(h) == HND_KIND_DATABASE) {
        return get_db(h, out_db_idx) != NULL;
    }
    if (handle_kind(h) == HND_KIND_INSTALL) {
        MsiInstallSlot *inst = get_install(h);
        if (!inst || inst->db_idx >= MSI_MAX_DATABASES || !g_dbs[inst->db_idx].used) {
            return FALSE;
        }
        *out_db_idx = inst->db_idx;
        return TRUE;
    }
    return FALSE;
}

/* ---- String pool helpers ---- */

static WORD alloc_str_slot(MsiStrSlot *pool, UINT cap, const WCHAR *text) {
    UINT i;
    for (i = 0u; i < cap; i++) {
        if (!pool[i].used) {
            pool[i].used = 1u;
            msi_wcpy_n(pool[i].text, text, MSI_MAX_STR_LEN);
            return (WORD)i;
        }
    }
    return MSI_INVALID_SLOT;
}

static void free_str_slot(MsiStrSlot *pool, UINT cap, WORD slot) {
    if (slot < cap) {
        pool[slot].used = 0u;
        pool[slot].text[0] = 0u;
    }
}

static const WCHAR *get_str_slot(const MsiStrSlot *pool, UINT cap, WORD slot) {
    if (slot < cap && pool[slot].used) return pool[slot].text;
    return (const WCHAR *)u"";
}

/* ---- Record internal helpers ---- */

static void rec_clear_field(MsiRecField *f) {
    if (f->kind == VAL_STR) {
        free_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, f->str_slot);
    }
    f->kind = VAL_NULL;
    f->ival = 0;
    f->str_slot = MSI_INVALID_SLOT;
}

static MSIHANDLE rec_alloc(UINT field_count) {
    UINT i;
    if (field_count > MSI_MAX_REC_FIELDS) return MSI_INVALID_HANDLE;
    for (i = 0u; i < MSI_MAX_RECORDS; i++) {
        if (!g_records[i].used) {
            UINT f;
            g_records[i].used = 1u;
            g_records[i].gen = next_gen();
            g_records[i].field_count = field_count;
            for (f = 0u; f <= MSI_MAX_REC_FIELDS; f++) {
                g_records[i].fields[f].kind = VAL_NULL;
                g_records[i].fields[f].ival = 0;
                g_records[i].fields[f].str_slot = MSI_INVALID_SLOT;
            }
            return make_handle(HND_KIND_RECORD, i, g_records[i].gen);
        }
    }
    return MSI_INVALID_HANDLE;
}

static void rec_free(MsiRecordSlot *r) {
    UINT f;
    for (f = 0u; f <= MSI_MAX_REC_FIELDS; f++) {
        rec_clear_field(&r->fields[f]);
    }
    r->used = 0u;
    r->field_count = 0u;
}

/* ---- Exported Record API ---- */

WASM_EXPORT MSIHANDLE MsiCreateRecord(UINT cParams) {
    return rec_alloc(cParams);
}

WASM_EXPORT UINT MsiRecordGetFieldCount(MSIHANDLE hRecord) {
    MsiRecordSlot *r = get_record(hRecord);
    if (!r) return (UINT)-1;
    return r->field_count;
}

WASM_EXPORT BOOL MsiRecordIsNull(MSIHANDLE hRecord, UINT iField) {
    MsiRecordSlot *r = get_record(hRecord);
    if (!r || iField > r->field_count) return TRUE;
    return (r->fields[iField].kind == VAL_NULL) ? TRUE : FALSE;
}

WASM_EXPORT UINT MsiRecordSetInteger(MSIHANDLE hRecord, UINT iField, INT iValue) {
    MsiRecordSlot *r = get_record(hRecord);
    if (!r) return ERROR_INVALID_HANDLE;
    if (iField > r->field_count) return ERROR_INVALID_PARAMETER;
    rec_clear_field(&r->fields[iField]);
    if (iValue == MSI_NULL_INTEGER) {
        return ERROR_SUCCESS;
    }
    r->fields[iField].kind = VAL_INT;
    r->fields[iField].ival = iValue;
    return ERROR_SUCCESS;
}

WASM_EXPORT INT MsiRecordGetInteger(MSIHANDLE hRecord, UINT iField) {
    MsiRecordSlot *r = get_record(hRecord);
    INT parsed = 0;
    if (!r || iField > r->field_count) return MSI_NULL_INTEGER;
    if (r->fields[iField].kind == VAL_INT) {
        return r->fields[iField].ival;
    }
    if (r->fields[iField].kind == VAL_STR) {
        const WCHAR *s = get_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, r->fields[iField].str_slot);
        if (msi_parse_int(s, &parsed)) return parsed;
    }
    return MSI_NULL_INTEGER;
}

WASM_EXPORT UINT MsiRecordSetStringW(MSIHANDLE hRecord, UINT iField, const WCHAR *szValue) {
    MsiRecordSlot *r = get_record(hRecord);
    WORD slot;
    if (!r) return ERROR_INVALID_HANDLE;
    if (iField > r->field_count) return ERROR_INVALID_PARAMETER;
    rec_clear_field(&r->fields[iField]);
    if (!szValue || szValue[0] == 0u) {
        return ERROR_SUCCESS;
    }
    slot = alloc_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, szValue);
    if (slot == MSI_INVALID_SLOT) return ERROR_OUTOFMEMORY;
    r->fields[iField].kind = VAL_STR;
    r->fields[iField].str_slot = slot;
    return ERROR_SUCCESS;
}

WASM_EXPORT UINT MsiRecordSetStringA(MSIHANDLE hRecord, UINT iField, const char *szValue) {
    WCHAR tmp[MSI_MAX_STR_LEN];
    if (!szValue) return MsiRecordSetStringW(hRecord, iField, NULL);
    msi_a2w_n(tmp, szValue, MSI_MAX_STR_LEN);
    return MsiRecordSetStringW(hRecord, iField, tmp);
}

WASM_EXPORT UINT MsiRecordGetStringW(
    MSIHANDLE hRecord,
    UINT iField,
    WCHAR *szValueBuf,
    DWORD *pcchValueBuf
) {
    MsiRecordSlot *r = get_record(hRecord);
    WCHAR tmp[32];
    const WCHAR *src = (const WCHAR *)u"";
    if (!r) return ERROR_INVALID_HANDLE;
    if (iField > r->field_count) return ERROR_INVALID_PARAMETER;
    if (!pcchValueBuf) return ERROR_INVALID_PARAMETER;
    if (r->fields[iField].kind == VAL_STR) {
        src = get_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, r->fields[iField].str_slot);
    } else if (r->fields[iField].kind == VAL_INT) {
        msi_format_int(r->fields[iField].ival, tmp, 32u);
        src = tmp;
    }
    return msi_write_wbuf(src, szValueBuf, pcchValueBuf);
}

WASM_EXPORT UINT MsiRecordGetStringA(
    MSIHANDLE hRecord,
    UINT iField,
    char *szValueBuf,
    DWORD *pcchValueBuf
) {
    MsiRecordSlot *r = get_record(hRecord);
    WCHAR tmp[32];
    const WCHAR *src = (const WCHAR *)u"";
    if (!r) return ERROR_INVALID_HANDLE;
    if (iField > r->field_count) return ERROR_INVALID_PARAMETER;
    if (!pcchValueBuf) return ERROR_INVALID_PARAMETER;
    if (r->fields[iField].kind == VAL_STR) {
        src = get_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, r->fields[iField].str_slot);
    } else if (r->fields[iField].kind == VAL_INT) {
        msi_format_int(r->fields[iField].ival, tmp, 32u);
        src = tmp;
    }
    return msi_write_abuf_from_w(src, szValueBuf, pcchValueBuf);
}

WASM_EXPORT UINT MsiRecordDataSize(MSIHANDLE hRecord, UINT iField) {
    MsiRecordSlot *r = get_record(hRecord);
    if (!r || iField > r->field_count) return 0u;
    if (r->fields[iField].kind == VAL_INT) return 4u;
    if (r->fields[iField].kind == VAL_STR) {
        return msi_wlen(get_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, r->fields[iField].str_slot));
    }
    return 0u;
}

WASM_EXPORT UINT MsiRecordClearData(MSIHANDLE hRecord) {
    MsiRecordSlot *r = get_record(hRecord);
    UINT f;
    if (!r) return ERROR_INVALID_HANDLE;
    for (f = 0u; f <= r->field_count; f++) {
        rec_clear_field(&r->fields[f]);
    }
    return ERROR_SUCCESS;
}

/* ---- Database / Table / Row internal helpers ---- */

static INT find_table_idx(UINT db_idx, const WCHAR *name) {
    UINT i;
    if (!name || name[0] == 0u) return -1;
    for (i = 0u; i < MSI_MAX_TABLES_TOTAL; i++) {
        if (g_tables[i].used && g_tables[i].db_idx == (BYTE)db_idx) {
            if (msi_wicmp(g_tables[i].name, name) == 0) return (INT)i;
        }
    }
    return -1;
}

static INT find_col_idx(const MsiTableSlot *tbl, const WCHAR *name) {
    UINT i;
    if (!tbl || !name) return -1;
    for (i = 0u; i < tbl->col_count; i++) {
        if (msi_wicmp(tbl->cols[i].name, name) == 0) return (INT)i;
    }
    return -1;
}

static void row_free(MsiRowSlot *row) {
    UINT c;
    for (c = 0u; c < MSI_MAX_COLUMNS; c++) {
        if (row->cells[c].kind == VAL_STR) {
            free_str_slot(g_db_strs, MSI_DB_STR_SLOTS, row->cells[c].str_slot);
        }
        row->cells[c].kind = VAL_NULL;
        row->cells[c].ival = 0;
        row->cells[c].str_slot = MSI_INVALID_SLOT;
    }
    row->used = 0u;
    row->temporary = 0u;
}

static INT alloc_table_slot(UINT db_idx, const WCHAR *name) {
    UINT i;
    for (i = 0u; i < MSI_MAX_TABLES_TOTAL; i++) {
        if (!g_tables[i].used) {
            msi_memset(&g_tables[i], 0, sizeof(g_tables[i]));
            g_tables[i].used = 1u;
            g_tables[i].db_idx = (BYTE)db_idx;
            msi_wcpy_n(g_tables[i].name, name, MSI_MAX_NAME_LEN);
            return (INT)i;
        }
    }
    return -1;
}

static void drop_table_idx(UINT tbl_idx) {
    UINT r;
    for (r = 0u; r < MSI_MAX_ROWS_TOTAL; r++) {
        if (g_rows[r].used && g_rows[r].table_idx == (BYTE)tbl_idx) {
            row_free(&g_rows[r]);
        }
    }
    g_tables[tbl_idx].used = 0u;
    g_tables[tbl_idx].col_count = 0u;
    g_tables[tbl_idx].name[0] = 0u;
}

static INT alloc_row_slot(UINT tbl_idx, BYTE temporary) {
    UINT i;
    for (i = 0u; i < MSI_MAX_ROWS_TOTAL; i++) {
        if (!g_rows[i].used) {
            UINT c;
            g_rows[i].used = 1u;
            g_rows[i].table_idx = (BYTE)tbl_idx;
            g_rows[i].temporary = temporary;
            for (c = 0u; c < MSI_MAX_COLUMNS; c++) {
                g_rows[i].cells[c].kind = VAL_NULL;
                g_rows[i].cells[c].ival = 0;
                g_rows[i].cells[c].str_slot = MSI_INVALID_SLOT;
            }
            return (INT)i;
        }
    }
    return -1;
}

static void db_free_idx(UINT db_idx) {
    UINT t;
    for (t = 0u; t < MSI_MAX_TABLES_TOTAL; t++) {
        if (g_tables[t].used && g_tables[t].db_idx == (BYTE)db_idx) {
            drop_table_idx(t);
        }
    }
    g_dbs[db_idx].used = 0u;
    g_dbs[db_idx].path[0] = 0u;
    g_dbs[db_idx].suminfo_idx = 0xFFu;
}

static UINT ensure_property_table(UINT db_idx) {
    INT tidx = find_table_idx(db_idx, (const WCHAR *)u"Property");
    if (tidx >= 0) return ERROR_SUCCESS;
    tidx = alloc_table_slot(db_idx, (const WCHAR *)u"Property");
    if (tidx < 0) return ERROR_OUTOFMEMORY;
    g_tables[tidx].col_count = 2u;
    msi_wcpy_n(g_tables[tidx].cols[0].name, (const WCHAR *)u"Property", MSI_MAX_NAME_LEN);
    g_tables[tidx].cols[0].col_type = COL_TYPE_CHAR;
    g_tables[tidx].cols[0].flags = (BYTE)(COL_FLAG_NOT_NULL | COL_FLAG_PRIMARY_KEY);
    g_tables[tidx].cols[0].char_len = 72u;
    msi_wcpy_n(g_tables[tidx].cols[1].name, (const WCHAR *)u"Value", MSI_MAX_NAME_LEN);
    g_tables[tidx].cols[1].col_type = COL_TYPE_CHAR;
    g_tables[tidx].cols[1].flags = COL_FLAG_LOCALIZABLE;
    g_tables[tidx].cols[1].char_len = 0u;
    return ERROR_SUCCESS;
}

static BOOL db_get_property_internal(UINT db_idx, const WCHAR *name, WCHAR *out, UINT out_cap) {
    INT tidx = find_table_idx(db_idx, (const WCHAR *)u"Property");
    UINT r;
    if (tidx < 0 || !name || name[0] == 0u) return FALSE;
    for (r = 0u; r < MSI_MAX_ROWS_TOTAL; r++) {
        if (g_rows[r].used && g_rows[r].table_idx == (BYTE)tidx) {
            if (g_rows[r].cells[0].kind == VAL_STR) {
                const WCHAR *k = get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, g_rows[r].cells[0].str_slot);
                if (msi_wcmp(k, name) == 0) {
                    if (g_rows[r].cells[1].kind == VAL_STR) {
                        msi_wcpy_n(out, get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, g_rows[r].cells[1].str_slot), out_cap);
                    } else if (g_rows[r].cells[1].kind == VAL_INT) {
                        msi_format_int(g_rows[r].cells[1].ival, out, out_cap);
                    } else {
                        out[0] = 0u;
                    }
                    return TRUE;
                }
            }
        }
    }
    return FALSE;
}

static UINT db_set_property_internal(UINT db_idx, const WCHAR *name, const WCHAR *value) {
    INT tidx;
    UINT r;
    BOOL deleting;
    if (!name || name[0] == 0u) return ERROR_INVALID_PARAMETER;
    if (g_dbs[db_idx].read_only) return ERROR_CREATE_FAILED;
    if (ensure_property_table(db_idx) != ERROR_SUCCESS) return ERROR_OUTOFMEMORY;
    tidx = find_table_idx(db_idx, (const WCHAR *)u"Property");
    deleting = (!value || value[0] == 0u) ? TRUE : FALSE;

    for (r = 0u; r < MSI_MAX_ROWS_TOTAL; r++) {
        if (g_rows[r].used && g_rows[r].table_idx == (BYTE)tidx) {
            if (g_rows[r].cells[0].kind == VAL_STR) {
                const WCHAR *k = get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, g_rows[r].cells[0].str_slot);
                if (msi_wcmp(k, name) == 0) {
                    if (deleting) {
                        row_free(&g_rows[r]);
                    } else {
                        WORD slot;
                        if (g_rows[r].cells[1].kind == VAL_STR) {
                            free_str_slot(g_db_strs, MSI_DB_STR_SLOTS, g_rows[r].cells[1].str_slot);
                        }
                        slot = alloc_str_slot(g_db_strs, MSI_DB_STR_SLOTS, value);
                        if (slot == MSI_INVALID_SLOT) return ERROR_OUTOFMEMORY;
                        g_rows[r].cells[1].kind = VAL_STR;
                        g_rows[r].cells[1].str_slot = slot;
                    }
                    g_dbs[db_idx].dirty = 1u;
                    return ERROR_SUCCESS;
                }
            }
        }
    }
    if (deleting) return ERROR_SUCCESS;
    {
        INT ridx = alloc_row_slot((UINT)tidx, 0u);
        WORD kslot, vslot;
        if (ridx < 0) return ERROR_OUTOFMEMORY;
        kslot = alloc_str_slot(g_db_strs, MSI_DB_STR_SLOTS, name);
        vslot = alloc_str_slot(g_db_strs, MSI_DB_STR_SLOTS, value);
        if (kslot == MSI_INVALID_SLOT || vslot == MSI_INVALID_SLOT) {
            if (kslot != MSI_INVALID_SLOT) free_str_slot(g_db_strs, MSI_DB_STR_SLOTS, kslot);
            if (vslot != MSI_INVALID_SLOT) free_str_slot(g_db_strs, MSI_DB_STR_SLOTS, vslot);
            row_free(&g_rows[ridx]);
            return ERROR_OUTOFMEMORY;
        }
        g_rows[ridx].cells[0].kind = VAL_STR;
        g_rows[ridx].cells[0].str_slot = kslot;
        g_rows[ridx].cells[1].kind = VAL_STR;
        g_rows[ridx].cells[1].str_slot = vslot;
        g_dbs[db_idx].dirty = 1u;
    }
    return ERROR_SUCCESS;
}

/* ---- Cell comparison and copying helpers ---- */

static void cell_clear(MsiCell *c) {
    if (c->kind == VAL_STR) {
        free_str_slot(g_db_strs, MSI_DB_STR_SLOTS, c->str_slot);
    }
    c->kind = VAL_NULL;
    c->ival = 0;
    c->str_slot = MSI_INVALID_SLOT;
}

static UINT cell_set_from_literal(MsiCell *c, BYTE kind, INT ival, const WCHAR *sval) {
    cell_clear(c);
    if (kind == VAL_NULL) return ERROR_SUCCESS;
    if (kind == VAL_INT) {
        c->kind = VAL_INT;
        c->ival = ival;
        return ERROR_SUCCESS;
    }
    if (kind == VAL_STR) {
        WORD slot = alloc_str_slot(g_db_strs, MSI_DB_STR_SLOTS, sval);
        if (slot == MSI_INVALID_SLOT) return ERROR_OUTOFMEMORY;
        c->kind = VAL_STR;
        c->str_slot = slot;
        return ERROR_SUCCESS;
    }
    return ERROR_DATATYPE_MISMATCH;
}

static UINT cell_set_from_rec_field(MsiCell *c, const MsiRecField *f, BYTE col_type) {
    if (f->kind == VAL_NULL) {
        cell_clear(c);
        return ERROR_SUCCESS;
    }
    if (f->kind == VAL_INT) {
        if (col_type == COL_TYPE_SHORT || col_type == COL_TYPE_LONG) {
            return cell_set_from_literal(c, VAL_INT, f->ival, NULL);
        }
        {
            WCHAR tmp[32];
            msi_format_int(f->ival, tmp, 32u);
            return cell_set_from_literal(c, VAL_STR, 0, tmp);
        }
    }
    if (f->kind == VAL_STR) {
        const WCHAR *s = get_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, f->str_slot);
        if (col_type == COL_TYPE_SHORT || col_type == COL_TYPE_LONG) {
            INT v = 0;
            if (msi_parse_int(s, &v)) {
                return cell_set_from_literal(c, VAL_INT, v, NULL);
            }
            return ERROR_DATATYPE_MISMATCH;
        }
        return cell_set_from_literal(c, VAL_STR, 0, s);
    }
    return ERROR_DATATYPE_MISMATCH;
}

static INT cell_cmp(const MsiCell *a, const MsiCell *b) {
    if (a->kind == VAL_NULL && b->kind == VAL_NULL) return 0;
    if (a->kind == VAL_NULL) return -1;
    if (b->kind == VAL_NULL) return 1;
    if (a->kind == VAL_INT && b->kind == VAL_INT) {
        if (a->ival < b->ival) return -1;
        if (a->ival > b->ival) return 1;
        return 0;
    }
    if (a->kind == VAL_STR && b->kind == VAL_STR) {
        return msi_wcmp(get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, a->str_slot),
                        get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, b->str_slot));
    }
    {
        WCHAR sa[MSI_MAX_STR_LEN];
        WCHAR sb[MSI_MAX_STR_LEN];
        if (a->kind == VAL_INT) msi_format_int(a->ival, sa, MSI_MAX_STR_LEN);
        else msi_wcpy_n(sa, get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, a->str_slot), MSI_MAX_STR_LEN);
        if (b->kind == VAL_INT) msi_format_int(b->ival, sb, MSI_MAX_STR_LEN);
        else msi_wcpy_n(sb, get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, b->str_slot), MSI_MAX_STR_LEN);
        return msi_wcmp(sa, sb);
    }
}

static INT cell_cmp_literal(const MsiCell *cell, BYTE lkind, INT lival, const WCHAR *lsval, BOOL *null_cmp) {
    if (cell->kind == VAL_NULL || lkind == VAL_NULL) {
        *null_cmp = TRUE;
        return 0;
    }
    *null_cmp = FALSE;
    if (cell->kind == VAL_INT && lkind == VAL_INT) {
        if (cell->ival < lival) return -1;
        if (cell->ival > lival) return 1;
        return 0;
    }
    if (cell->kind == VAL_STR && lkind == VAL_STR) {
        return msi_wcmp(get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, cell->str_slot), lsval);
    }
    if (cell->kind == VAL_INT && lkind == VAL_STR) {
        INT bi = 0;
        if (msi_parse_int(lsval, &bi)) {
            if (cell->ival < bi) return -1;
            if (cell->ival > bi) return 1;
            return 0;
        }
        {
            WCHAR tmp[32];
            msi_format_int(cell->ival, tmp, 32u);
            return msi_wcmp(tmp, lsval);
        }
    }
    if (cell->kind == VAL_STR && lkind == VAL_INT) {
        INT ai = 0;
        const WCHAR *s = get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, cell->str_slot);
        if (msi_parse_int(s, &ai)) {
            if (ai < lival) return -1;
            if (ai > lival) return 1;
            return 0;
        }
        {
            WCHAR tmp[32];
            msi_format_int(lival, tmp, 32u);
            return msi_wcmp(s, tmp);
        }
    }
    return 0;
}

static void record_set_from_cell(MsiRecordSlot *rec, UINT field, const MsiCell *c) {
    if (field > rec->field_count) return;
    rec_clear_field(&rec->fields[field]);
    if (c->kind == VAL_INT) {
        rec->fields[field].kind = VAL_INT;
        rec->fields[field].ival = c->ival;
    } else if (c->kind == VAL_STR) {
        WORD slot = alloc_str_slot(g_rec_strs, MSI_REC_STR_SLOTS,
                                   get_str_slot(g_db_strs, MSI_DB_STR_SLOTS, c->str_slot));
        if (slot != MSI_INVALID_SLOT) {
            rec->fields[field].kind = VAL_STR;
            rec->fields[field].str_slot = slot;
        }
    }
}

/* ---- Exported Database API ---- */

WASM_EXPORT UINT MsiOpenDatabaseW(
    const WCHAR *szDatabasePath,
    const WCHAR *szPersist,
    MSIHANDLE *phDatabase
) {
    UINT mode = (UINT)(uintptr_t)szPersist;
    UINT i;
    if (!phDatabase) return ERROR_INVALID_PARAMETER;
    *phDatabase = MSI_INVALID_HANDLE;

    if (mode > MSIDBOPEN_CREATEDIRECT) {
        /* String persist paths fall back to read-write transact mode */
        mode = MSIDBOPEN_TRANSACT;
    }

    for (i = 0u; i < MSI_MAX_DATABASES; i++) {
        if (!g_dbs[i].used) {
            g_dbs[i].used = 1u;
            g_dbs[i].gen = next_gen();
            g_dbs[i].read_only = (mode == MSIDBOPEN_READONLY) ? 1u : 0u;
            g_dbs[i].dirty = 0u;
            g_dbs[i].suminfo_idx = 0xFFu;
            msi_wcpy_n(g_dbs[i].path, szDatabasePath, MSI_MAX_STR_LEN);
            *phDatabase = make_handle(HND_KIND_DATABASE, i, g_dbs[i].gen);
            return ERROR_SUCCESS;
        }
    }
    return ERROR_OUTOFMEMORY;
}

WASM_EXPORT UINT MsiOpenDatabaseA(
    const char *szDatabasePath,
    const char *szPersist,
    MSIHANDLE *phDatabase
) {
    WCHAR path_w[MSI_MAX_STR_LEN];
    if (szDatabasePath) {
        msi_a2w_n(path_w, szDatabasePath, MSI_MAX_STR_LEN);
        return MsiOpenDatabaseW(path_w, (const WCHAR *)szPersist, phDatabase);
    }
    return MsiOpenDatabaseW(NULL, (const WCHAR *)szPersist, phDatabase);
}

WASM_EXPORT UINT MsiDatabaseCommit(MSIHANDLE hDatabase) {
    UINT db_idx = 0u;
    MsiDbSlot *db = get_db(hDatabase, &db_idx);
    if (!db) return ERROR_INVALID_HANDLE;
    if (db->read_only) return ERROR_CREATE_FAILED;
    db->dirty = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT INT MsiGetDatabaseState(MSIHANDLE hDatabase) {
    MsiDbSlot *db = get_db(hDatabase, NULL);
    if (!db) return MSIDBSTATE_ERROR;
    return db->read_only ? MSIDBSTATE_READ : MSIDBSTATE_WRITE;
}

WASM_EXPORT INT MsiDatabaseIsTablePersistentW(MSIHANDLE hDatabase, const WCHAR *szTableName) {
    UINT db_idx = 0u;
    INT tidx;
    if (!get_db(hDatabase, &db_idx)) return MSICONDITION_ERROR;
    if (!szTableName || szTableName[0] == 0u) return MSICONDITION_ERROR;
    tidx = find_table_idx(db_idx, szTableName);
    if (tidx < 0) return MSICONDITION_NONE;
    return g_tables[tidx].temporary ? MSICONDITION_FALSE : MSICONDITION_TRUE;
}

WASM_EXPORT UINT MsiDatabaseGetPrimaryKeysW(
    MSIHANDLE hDatabase,
    const WCHAR *szTableName,
    MSIHANDLE *phRecord
) {
    UINT db_idx = 0u;
    INT tidx;
    UINT c;
    UINT pk_count = 0u;
    MSIHANDLE hrec;
    UINT f = 1u;
    if (!get_db(hDatabase, &db_idx)) return ERROR_INVALID_HANDLE;
    if (!szTableName || !phRecord) return ERROR_INVALID_PARAMETER;
    tidx = find_table_idx(db_idx, szTableName);
    if (tidx < 0) return ERROR_INVALID_PARAMETER;
    for (c = 0u; c < g_tables[tidx].col_count; c++) {
        if (g_tables[tidx].cols[c].flags & COL_FLAG_PRIMARY_KEY) pk_count++;
    }
    hrec = rec_alloc(pk_count);
    if (!hrec) return ERROR_OUTOFMEMORY;
    MsiRecordSetStringW(hrec, 0u, g_tables[tidx].name);
    for (c = 0u; c < g_tables[tidx].col_count; c++) {
        if (g_tables[tidx].cols[c].flags & COL_FLAG_PRIMARY_KEY) {
            MsiRecordSetStringW(hrec, f++, g_tables[tidx].cols[c].name);
        }
    }
    *phRecord = hrec;
    return ERROR_SUCCESS;
}

/* ---- Minimal SQL parser for MSI SQL subset ---- */

typedef struct {
    const WCHAR *p;
} SqlCur;

static void sql_skip_ws(SqlCur *c) {
    while (*c->p != 0u && msi_is_space(*c->p)) c->p++;
}

static BOOL sql_match_kw(SqlCur *c, const WCHAR *kw) {
    const WCHAR *s = c->p;
    UINT i = 0u;
    while (msi_is_space(*s)) s++;
    while (kw[i] != 0u) {
        if (msi_wtolower(s[i]) != msi_wtolower(kw[i])) return FALSE;
        i++;
    }
    if (msi_is_ident_char(s[i])) return FALSE;
    c->p = s + i;
    return TRUE;
}

static BOOL sql_match_char(SqlCur *c, WCHAR ch) {
    const WCHAR *s = c->p;
    while (msi_is_space(*s)) s++;
    if (*s == ch) {
        c->p = s + 1;
        return TRUE;
    }
    return FALSE;
}

static BOOL sql_read_ident(SqlCur *c, WCHAR *out, UINT cap) {
    UINT n = 0u;
    sql_skip_ws(c);
    if (*c->p == '`') {
        c->p++;
        while (*c->p != 0u && *c->p != '`') {
            if (n + 1u < cap) out[n++] = *c->p;
            c->p++;
        }
        if (*c->p != '`') return FALSE;
        c->p++;
        out[n] = 0u;
        return n > 0u;
    }
    while (msi_is_ident_char(*c->p)) {
        if (n + 1u < cap) out[n++] = *c->p;
        c->p++;
    }
    out[n] = 0u;
    return n > 0u;
}

typedef struct {
    BYTE  kind;     /* VAL_NULL, VAL_INT, VAL_STR */
    BYTE  is_param; /* 1 if '?' placeholder */
    INT   ival;
    WCHAR sval[MSI_MAX_STR_LEN];
} SqlVal;

static BOOL sql_read_value(SqlCur *c, SqlVal *out) {
    msi_memset(out, 0, sizeof(*out));
    sql_skip_ws(c);
    if (*c->p == '?') {
        c->p++;
        out->is_param = 1u;
        return TRUE;
    }
    if (sql_match_kw(c, (const WCHAR *)u"NULL")) {
        out->kind = VAL_NULL;
        return TRUE;
    }
    if (*c->p == '\'') {
        UINT n = 0u;
        c->p++;
        while (*c->p != 0u) {
            if (*c->p == '\'' && c->p[1] == '\'') {
                if (n + 1u < MSI_MAX_STR_LEN) out->sval[n++] = '\'';
                c->p += 2;
                continue;
            }
            if (*c->p == '\'') break;
            if (n + 1u < MSI_MAX_STR_LEN) out->sval[n++] = *c->p;
            c->p++;
        }
        if (*c->p != '\'') return FALSE;
        c->p++;
        out->sval[n] = 0u;
        out->kind = VAL_STR;
        return TRUE;
    }
    if (*c->p == '-' || *c->p == '+' || msi_is_digit(*c->p)) {
        BOOL neg = FALSE;
        uint32_t acc = 0u;
        if (*c->p == '-') { neg = TRUE; c->p++; }
        else if (*c->p == '+') { c->p++; }
        if (!msi_is_digit(*c->p)) return FALSE;
        while (msi_is_digit(*c->p)) {
            acc = acc * 10u + (uint32_t)(*c->p - '0');
            c->p++;
        }
        out->kind = VAL_INT;
        out->ival = neg ? -(INT)acc : (INT)acc;
        return TRUE;
    }
    return FALSE;
}

typedef enum {
    OP_NONE = 0,
    OP_EQ,
    OP_NE,
    OP_LT,
    OP_LE,
    OP_GT,
    OP_GE,
    OP_IS_NULL,
    OP_IS_NOT_NULL
} SqlOp;

typedef struct {
    WCHAR  col[MSI_MAX_NAME_LEN];
    SqlOp  op;
    SqlVal val;
} SqlCond;

#define MSI_MAX_CONDS 6u

static BOOL sql_parse_where(SqlCur *c, SqlCond *conds, UINT *out_count) {
    UINT n = 0u;
    *out_count = 0u;
    if (!sql_match_kw(c, (const WCHAR *)u"WHERE")) return TRUE;
    while (n < MSI_MAX_CONDS) {
        SqlCond *cd = &conds[n];
        msi_memset(cd, 0, sizeof(*cd));
        if (!sql_read_ident(c, cd->col, MSI_MAX_NAME_LEN)) return FALSE;
        sql_skip_ws(c);
        if (sql_match_kw(c, (const WCHAR *)u"IS")) {
            if (sql_match_kw(c, (const WCHAR *)u"NOT")) {
                if (!sql_match_kw(c, (const WCHAR *)u"NULL")) return FALSE;
                cd->op = OP_IS_NOT_NULL;
            } else {
                if (!sql_match_kw(c, (const WCHAR *)u"NULL")) return FALSE;
                cd->op = OP_IS_NULL;
            }
        } else {
            if (c->p[0] == '<' && c->p[1] == '>') { cd->op = OP_NE; c->p += 2; }
            else if (c->p[0] == '!' && c->p[1] == '=') { cd->op = OP_NE; c->p += 2; }
            else if (c->p[0] == '<' && c->p[1] == '=') { cd->op = OP_LE; c->p += 2; }
            else if (c->p[0] == '>' && c->p[1] == '=') { cd->op = OP_GE; c->p += 2; }
            else if (c->p[0] == '=') { cd->op = OP_EQ; c->p += 1; }
            else if (c->p[0] == '<') { cd->op = OP_LT; c->p += 1; }
            else if (c->p[0] == '>') { cd->op = OP_GT; c->p += 1; }
            else return FALSE;
            if (!sql_read_value(c, &cd->val)) return FALSE;
        }
        n++;
        if (!sql_match_kw(c, (const WCHAR *)u"AND")) break;
    }
    *out_count = n;
    return TRUE;
}

static BOOL eval_conds(
    const MsiTableSlot *tbl,
    const MsiRowSlot *row,
    const SqlCond *conds,
    UINT cond_count,
    const MsiRecordSlot *params,
    UINT *param_cursor
) {
    UINT i;
    UINT pcur = *param_cursor;
    for (i = 0u; i < cond_count; i++) {
        INT cidx = find_col_idx(tbl, conds[i].col);
        const MsiCell *cell;
        BYTE lkind = conds[i].val.kind;
        INT  lival = conds[i].val.ival;
        const WCHAR *lsval = conds[i].val.sval;
        BOOL null_cmp = FALSE;
        INT cmp;

        if (cidx < 0) return FALSE;
        cell = &row->cells[cidx];

        if (conds[i].op == OP_IS_NULL) {
            if (cell->kind != VAL_NULL) return FALSE;
            continue;
        }
        if (conds[i].op == OP_IS_NOT_NULL) {
            if (cell->kind == VAL_NULL) return FALSE;
            continue;
        }
        if (conds[i].val.is_param) {
            if (!params || pcur > params->field_count) {
                lkind = VAL_NULL;
            } else {
                const MsiRecField *f = &params->fields[pcur++];
                lkind = f->kind;
                lival = f->ival;
                if (f->kind == VAL_STR) {
                    lsval = get_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, f->str_slot);
                }
            }
        }
        cmp = cell_cmp_literal(cell, lkind, lival, lsval, &null_cmp);
        if (null_cmp) return FALSE;
        switch (conds[i].op) {
            case OP_EQ: if (cmp != 0) return FALSE; break;
            case OP_NE: if (cmp == 0) return FALSE; break;
            case OP_LT: if (cmp >= 0) return FALSE; break;
            case OP_LE: if (cmp > 0) return FALSE; break;
            case OP_GT: if (cmp <= 0) return FALSE; break;
            case OP_GE: if (cmp < 0) return FALSE; break;
            default: return FALSE;
        }
    }
    return TRUE;
}

static UINT sql_exec_create(MsiViewSlot *v, SqlCur *c) {
    WCHAR tname[MSI_MAX_NAME_LEN];
    MsiTableSlot tmp;
    INT tidx;
    if (g_dbs[v->db_idx].read_only) return ERROR_CREATE_FAILED;
    if (!sql_read_ident(c, tname, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
    if (find_table_idx(v->db_idx, tname) >= 0) return ERROR_FUNCTION_FAILED;
    if (!sql_match_char(c, '(')) return ERROR_BAD_QUERY_SYNTAX;

    msi_memset(&tmp, 0, sizeof(tmp));
    msi_wcpy_n(tmp.name, tname, MSI_MAX_NAME_LEN);
    tmp.db_idx = v->db_idx;

    while (1) {
        sql_skip_ws(c);
        if (sql_match_kw(c, (const WCHAR *)u"PRIMARY")) {
            if (!sql_match_kw(c, (const WCHAR *)u"KEY")) return ERROR_BAD_QUERY_SYNTAX;
            while (1) {
                WCHAR pkcol[MSI_MAX_NAME_LEN];
                INT ci;
                if (!sql_read_ident(c, pkcol, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
                ci = find_col_idx(&tmp, pkcol);
                if (ci < 0) {
                    msi_wcpy_n(v->last_err_col, pkcol, MSI_MAX_NAME_LEN);
                    return ERROR_BAD_QUERY_SYNTAX;
                }
                tmp.cols[ci].flags |= (BYTE)(COL_FLAG_PRIMARY_KEY | COL_FLAG_NOT_NULL);
                if (!sql_match_char(c, ',')) break;
            }
            if (!sql_match_char(c, ')')) return ERROR_BAD_QUERY_SYNTAX;
            break;
        }
        if (tmp.col_count >= MSI_MAX_COLUMNS) return ERROR_OUTOFMEMORY;
        {
            MsiColDef *cd = &tmp.cols[tmp.col_count];
            if (!sql_read_ident(c, cd->name, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
            if (sql_match_kw(c, (const WCHAR *)u"SHORT")) {
                cd->col_type = COL_TYPE_SHORT;
            } else if (sql_match_kw(c, (const WCHAR *)u"LONG") ||
                       sql_match_kw(c, (const WCHAR *)u"INT") ||
                       sql_match_kw(c, (const WCHAR *)u"INTEGER")) {
                cd->col_type = COL_TYPE_LONG;
            } else if (sql_match_kw(c, (const WCHAR *)u"CHAR") ||
                       sql_match_kw(c, (const WCHAR *)u"CHARACTER")) {
                cd->col_type = COL_TYPE_CHAR;
                if (sql_match_char(c, '(')) {
                    SqlVal lv;
                    if (!sql_read_value(c, &lv) || lv.kind != VAL_INT || lv.ival < 0) {
                        return ERROR_BAD_QUERY_SYNTAX;
                    }
                    cd->char_len = (WORD)lv.ival;
                    if (!sql_match_char(c, ')')) return ERROR_BAD_QUERY_SYNTAX;
                }
            } else if (sql_match_kw(c, (const WCHAR *)u"LONGCHAR")) {
                cd->col_type = COL_TYPE_CHAR;
                cd->char_len = 0u;
            } else if (sql_match_kw(c, (const WCHAR *)u"OBJECT")) {
                cd->col_type = COL_TYPE_OBJECT;
            } else {
                msi_wcpy_n(v->last_err_col, cd->name, MSI_MAX_NAME_LEN);
                return ERROR_BAD_QUERY_SYNTAX;
            }
            while (1) {
                if (sql_match_kw(c, (const WCHAR *)u"NOT")) {
                    if (!sql_match_kw(c, (const WCHAR *)u"NULL")) return ERROR_BAD_QUERY_SYNTAX;
                    cd->flags |= COL_FLAG_NOT_NULL;
                } else if (sql_match_kw(c, (const WCHAR *)u"LOCALIZABLE")) {
                    cd->flags |= COL_FLAG_LOCALIZABLE;
                } else if (sql_match_kw(c, (const WCHAR *)u"TEMPORARY")) {
                    cd->flags |= COL_FLAG_TEMPORARY;
                } else {
                    break;
                }
            }
            tmp.col_count++;
        }
        if (sql_match_char(c, ',')) continue;
        if (sql_match_char(c, ')')) break;
        return ERROR_BAD_QUERY_SYNTAX;
    }

    if (sql_match_kw(c, (const WCHAR *)u"HOLD")) {
        /* optional HOLD clause */
    }

    tidx = alloc_table_slot(v->db_idx, tname);
    if (tidx < 0) return ERROR_OUTOFMEMORY;
    g_tables[tidx].col_count = tmp.col_count;
    {
        UINT k;
        for (k = 0u; k < tmp.col_count; k++) {
            msi_wcpy_n(g_tables[tidx].cols[k].name, tmp.cols[k].name, MSI_MAX_NAME_LEN);
            g_tables[tidx].cols[k].col_type = tmp.cols[k].col_type;
            g_tables[tidx].cols[k].flags = tmp.cols[k].flags;
            g_tables[tidx].cols[k].char_len = tmp.cols[k].char_len;
        }
    }
    g_dbs[v->db_idx].dirty = 1u;
    return ERROR_SUCCESS;
}

static UINT sql_exec_drop(MsiViewSlot *v, SqlCur *c) {
    WCHAR tname[MSI_MAX_NAME_LEN];
    INT tidx;
    if (g_dbs[v->db_idx].read_only) return ERROR_CREATE_FAILED;
    if (!sql_read_ident(c, tname, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
    tidx = find_table_idx(v->db_idx, tname);
    if (tidx < 0) return ERROR_FUNCTION_FAILED;
    drop_table_idx((UINT)tidx);
    g_dbs[v->db_idx].dirty = 1u;
    return ERROR_SUCCESS;
}

static UINT sql_exec_insert(MsiViewSlot *v, SqlCur *c, const MsiRecordSlot *params) {
    WCHAR tname[MSI_MAX_NAME_LEN];
    INT tidx;
    BYTE col_map[MSI_MAX_COLUMNS];
    UINT col_n = 0u;
    SqlVal vals[MSI_MAX_COLUMNS];
    UINT val_n = 0u;
    BYTE temporary = 0u;
    UINT pcur = 1u;
    INT ridx;
    UINT i;

    if (g_dbs[v->db_idx].read_only) return ERROR_CREATE_FAILED;
    if (!sql_read_ident(c, tname, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
    tidx = find_table_idx(v->db_idx, tname);
    if (tidx < 0) return ERROR_BAD_QUERY_SYNTAX;

    if (sql_match_char(c, '(')) {
        while (col_n < MSI_MAX_COLUMNS) {
            WCHAR cname[MSI_MAX_NAME_LEN];
            INT ci;
            if (!sql_read_ident(c, cname, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
            ci = find_col_idx(&g_tables[tidx], cname);
            if (ci < 0) {
                msi_wcpy_n(v->last_err_col, cname, MSI_MAX_NAME_LEN);
                return ERROR_BAD_QUERY_SYNTAX;
            }
            col_map[col_n++] = (BYTE)ci;
            if (!sql_match_char(c, ',')) break;
        }
        if (!sql_match_char(c, ')')) return ERROR_BAD_QUERY_SYNTAX;
    } else {
        col_n = g_tables[tidx].col_count;
        for (i = 0u; i < col_n; i++) col_map[i] = (BYTE)i;
    }

    if (!sql_match_kw(c, (const WCHAR *)u"VALUES")) return ERROR_BAD_QUERY_SYNTAX;
    if (!sql_match_char(c, '(')) return ERROR_BAD_QUERY_SYNTAX;
    while (val_n < MSI_MAX_COLUMNS) {
        if (!sql_read_value(c, &vals[val_n])) return ERROR_BAD_QUERY_SYNTAX;
        val_n++;
        if (!sql_match_char(c, ',')) break;
    }
    if (!sql_match_char(c, ')')) return ERROR_BAD_QUERY_SYNTAX;
    if (sql_match_kw(c, (const WCHAR *)u"TEMPORARY")) temporary = 1u;
    if (val_n != col_n) return ERROR_BAD_QUERY_SYNTAX;

    ridx = alloc_row_slot((UINT)tidx, temporary);
    if (ridx < 0) return ERROR_OUTOFMEMORY;

    for (i = 0u; i < col_n; i++) {
        UINT ci = col_map[i];
        UINT err;
        if (vals[i].is_param) {
            if (!params || pcur > params->field_count) {
                err = ERROR_SUCCESS;
            } else {
                err = cell_set_from_rec_field(&g_rows[ridx].cells[ci],
                                              &params->fields[pcur++],
                                              g_tables[tidx].cols[ci].col_type);
            }
        } else {
            err = cell_set_from_literal(&g_rows[ridx].cells[ci],
                                        vals[i].kind,
                                        vals[i].ival,
                                        vals[i].sval);
        }
        if (err != ERROR_SUCCESS) {
            row_free(&g_rows[ridx]);
            return err;
        }
    }

    /* Enforce NOT NULL on declared columns */
    for (i = 0u; i < g_tables[tidx].col_count; i++) {
        if ((g_tables[tidx].cols[i].flags & COL_FLAG_NOT_NULL) &&
            g_rows[ridx].cells[i].kind == VAL_NULL) {
            msi_wcpy_n(v->last_err_col, g_tables[tidx].cols[i].name, MSI_MAX_NAME_LEN);
            row_free(&g_rows[ridx]);
            return ERROR_FUNCTION_FAILED;
        }
    }

    g_dbs[v->db_idx].dirty = 1u;
    return ERROR_SUCCESS;
}

static UINT sql_exec_select(MsiViewSlot *v, SqlCur *c, const MsiRecordSlot *params) {
    WCHAR req_cols[MSI_MAX_COLUMNS][MSI_MAX_NAME_LEN];
    UINT req_n = 0u;
    BOOL star = FALSE;
    WCHAR tname[MSI_MAX_NAME_LEN];
    SqlCond conds[MSI_MAX_CONDS];
    UINT cond_n = 0u;
    INT tidx;
    UINT i;

    v->distinct = sql_match_kw(c, (const WCHAR *)u"DISTINCT") ? 1u : 0u;
    v->result_count = 0u;
    v->fetch_pos = 0u;
    v->is_virtual_tables = 0u;
    v->is_virtual_columns = 0u;

    if (sql_match_char(c, '*')) {
        star = TRUE;
    } else {
        while (req_n < MSI_MAX_COLUMNS) {
            if (!sql_read_ident(c, req_cols[req_n], MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
            req_n++;
            if (!sql_match_char(c, ',')) break;
        }
    }
    if (!sql_match_kw(c, (const WCHAR *)u"FROM")) return ERROR_BAD_QUERY_SYNTAX;
    if (!sql_read_ident(c, tname, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
    msi_wcpy_n(v->target_table, tname, MSI_MAX_NAME_LEN);

    /* Virtual catalog table: _Tables */
    if (msi_wicmp(tname, (const WCHAR *)u"_Tables") == 0) {
        v->is_virtual_tables = 1u;
        v->result_col_count = 1u;
        for (i = 0u; i < MSI_MAX_TABLES_TOTAL && v->result_count < MSI_MAX_VIEW_ROWS; i++) {
            if (g_tables[i].used && g_tables[i].db_idx == v->db_idx) {
                msi_wcpy_n(v->virt_col1[v->result_count], g_tables[i].name, MSI_MAX_NAME_LEN);
                v->result_count++;
            }
        }
        v->executed = 1u;
        return ERROR_SUCCESS;
    }

    /* Virtual catalog table: _Columns */
    if (msi_wicmp(tname, (const WCHAR *)u"_Columns") == 0) {
        v->is_virtual_columns = 1u;
        v->result_col_count = 4u;
        for (i = 0u; i < MSI_MAX_TABLES_TOTAL; i++) {
            if (g_tables[i].used && g_tables[i].db_idx == v->db_idx) {
                UINT k;
                for (k = 0u; k < g_tables[i].col_count && v->result_count < MSI_MAX_VIEW_ROWS; k++) {
                    UINT idx = v->result_count++;
                    msi_wcpy_n(v->virt_col1[idx], g_tables[i].name, MSI_MAX_NAME_LEN);
                    v->virt_num[idx] = (INT)(k + 1u);
                    msi_wcpy_n(v->virt_col2[idx], g_tables[i].cols[k].name, MSI_MAX_NAME_LEN);
                    switch (g_tables[i].cols[k].col_type) {
                        case COL_TYPE_SHORT: msi_wcpy_n(v->virt_type[idx], (const WCHAR *)u"i2", 16u); break;
                        case COL_TYPE_LONG:  msi_wcpy_n(v->virt_type[idx], (const WCHAR *)u"i4", 16u); break;
                        case COL_TYPE_OBJECT: msi_wcpy_n(v->virt_type[idx], (const WCHAR *)u"v0", 16u); break;
                        default: msi_wcpy_n(v->virt_type[idx], (const WCHAR *)u"s0", 16u); break;
                    }
                }
            }
        }
        v->executed = 1u;
        return ERROR_SUCCESS;
    }

    tidx = find_table_idx(v->db_idx, tname);
    if (tidx < 0) return ERROR_BAD_QUERY_SYNTAX;

    if (star) {
        v->result_col_count = g_tables[tidx].col_count;
        for (i = 0u; i < g_tables[tidx].col_count; i++) v->col_indices[i] = (BYTE)i;
    } else {
        v->result_col_count = (BYTE)req_n;
        for (i = 0u; i < req_n; i++) {
            INT ci = find_col_idx(&g_tables[tidx], req_cols[i]);
            if (ci < 0) {
                msi_wcpy_n(v->last_err_col, req_cols[i], MSI_MAX_NAME_LEN);
                return ERROR_BAD_QUERY_SYNTAX;
            }
            v->col_indices[i] = (BYTE)ci;
        }
    }

    if (!sql_parse_where(c, conds, &cond_n)) return ERROR_BAD_QUERY_SYNTAX;

    v->order_col[0] = 0u;
    v->order_desc = 0u;
    if (sql_match_kw(c, (const WCHAR *)u"ORDER")) {
        if (!sql_match_kw(c, (const WCHAR *)u"BY")) return ERROR_BAD_QUERY_SYNTAX;
        if (!sql_read_ident(c, v->order_col, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
        if (sql_match_kw(c, (const WCHAR *)u"DESC")) v->order_desc = 1u;
        else sql_match_kw(c, (const WCHAR *)u"ASC");
    }

    /* Collect matching rows */
    for (i = 0u; i < MSI_MAX_ROWS_TOTAL && v->result_count < MSI_MAX_VIEW_ROWS; i++) {
        if (g_rows[i].used && g_rows[i].table_idx == (BYTE)tidx) {
            UINT pcur = 1u;
            if (cond_n == 0u || eval_conds(&g_tables[tidx], &g_rows[i], conds, cond_n, params, &pcur)) {
                v->row_indices[v->result_count++] = (WORD)i;
            }
        }
    }

    /* Simple insertion sort for ORDER BY */
    if (v->order_col[0] != 0u) {
        INT oci = find_col_idx(&g_tables[tidx], v->order_col);
        if (oci >= 0 && v->result_count > 1u) {
            UINT a;
            for (a = 1u; a < v->result_count; a++) {
                WORD key = v->row_indices[a];
                INT b = (INT)a - 1;
                while (b >= 0) {
                    INT cmp = cell_cmp(&g_rows[v->row_indices[b]].cells[oci],
                                       &g_rows[key].cells[oci]);
                    if (v->order_desc ? (cmp < 0) : (cmp > 0)) {
                        v->row_indices[b + 1] = v->row_indices[b];
                        b--;
                    } else {
                        break;
                    }
                }
                v->row_indices[b + 1] = key;
            }
        }
    }

    v->executed = 1u;
    return ERROR_SUCCESS;
}

static UINT sql_exec_update(MsiViewSlot *v, SqlCur *c, const MsiRecordSlot *params) {
    WCHAR tname[MSI_MAX_NAME_LEN];
    INT tidx;
    BYTE set_cols[MSI_MAX_COLUMNS];
    SqlVal set_vals[MSI_MAX_COLUMNS];
    UINT set_n = 0u;
    SqlCond conds[MSI_MAX_CONDS];
    UINT cond_n = 0u;
    UINT r;

    if (g_dbs[v->db_idx].read_only) return ERROR_CREATE_FAILED;
    if (!sql_read_ident(c, tname, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
    tidx = find_table_idx(v->db_idx, tname);
    if (tidx < 0) return ERROR_BAD_QUERY_SYNTAX;
    if (!sql_match_kw(c, (const WCHAR *)u"SET")) return ERROR_BAD_QUERY_SYNTAX;

    while (set_n < MSI_MAX_COLUMNS) {
        WCHAR cname[MSI_MAX_NAME_LEN];
        INT ci;
        if (!sql_read_ident(c, cname, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
        ci = find_col_idx(&g_tables[tidx], cname);
        if (ci < 0) return ERROR_BAD_QUERY_SYNTAX;
        if (!sql_match_char(c, '=')) return ERROR_BAD_QUERY_SYNTAX;
        if (!sql_read_value(c, &set_vals[set_n])) return ERROR_BAD_QUERY_SYNTAX;
        set_cols[set_n] = (BYTE)ci;
        set_n++;
        if (!sql_match_char(c, ',')) break;
    }

    if (!sql_parse_where(c, conds, &cond_n)) return ERROR_BAD_QUERY_SYNTAX;

    for (r = 0u; r < MSI_MAX_ROWS_TOTAL; r++) {
        if (g_rows[r].used && g_rows[r].table_idx == (BYTE)tidx) {
            UINT set_pcur = 1u;
            UINT where_pcur = 1u;
            UINT s;
            for (s = 0u; s < set_n; s++) {
                if (set_vals[s].is_param) where_pcur++;
            }
            if (cond_n == 0u || eval_conds(&g_tables[tidx], &g_rows[r], conds, cond_n, params, &where_pcur)) {
                for (s = 0u; s < set_n; s++) {
                    UINT ci = set_cols[s];
                    UINT err;
                    if (set_vals[s].is_param) {
                        if (params && set_pcur <= params->field_count) {
                            err = cell_set_from_rec_field(&g_rows[r].cells[ci],
                                                          &params->fields[set_pcur++],
                                                          g_tables[tidx].cols[ci].col_type);
                        } else {
                            err = ERROR_SUCCESS;
                        }
                    } else {
                        err = cell_set_from_literal(&g_rows[r].cells[ci],
                                                    set_vals[s].kind,
                                                    set_vals[s].ival,
                                                    set_vals[s].sval);
                    }
                    if (err != ERROR_SUCCESS) return err;
                }
                g_dbs[v->db_idx].dirty = 1u;
            }
        }
    }
    return ERROR_SUCCESS;
}

static UINT sql_exec_delete(MsiViewSlot *v, SqlCur *c, const MsiRecordSlot *params) {
    WCHAR tname[MSI_MAX_NAME_LEN];
    INT tidx;
    SqlCond conds[MSI_MAX_CONDS];
    UINT cond_n = 0u;
    UINT r;

    if (g_dbs[v->db_idx].read_only) return ERROR_CREATE_FAILED;
    if (!sql_match_kw(c, (const WCHAR *)u"FROM")) return ERROR_BAD_QUERY_SYNTAX;
    if (!sql_read_ident(c, tname, MSI_MAX_NAME_LEN)) return ERROR_BAD_QUERY_SYNTAX;
    tidx = find_table_idx(v->db_idx, tname);
    if (tidx < 0) return ERROR_BAD_QUERY_SYNTAX;
    if (!sql_parse_where(c, conds, &cond_n)) return ERROR_BAD_QUERY_SYNTAX;

    for (r = 0u; r < MSI_MAX_ROWS_TOTAL; r++) {
        if (g_rows[r].used && g_rows[r].table_idx == (BYTE)tidx) {
            UINT pcur = 1u;
            if (cond_n == 0u || eval_conds(&g_tables[tidx], &g_rows[r], conds, cond_n, params, &pcur)) {
                row_free(&g_rows[r]);
                g_dbs[v->db_idx].dirty = 1u;
            }
        }
    }
    return ERROR_SUCCESS;
}

/* ---- Exported View API ---- */

WASM_EXPORT UINT MsiDatabaseOpenViewW(
    MSIHANDLE hDatabase,
    const WCHAR *szQuery,
    MSIHANDLE *phView
) {
    UINT db_idx = 0u;
    UINT i;
    if (!get_db(hDatabase, &db_idx)) return ERROR_INVALID_HANDLE;
    if (!szQuery || szQuery[0] == 0u || !phView) return ERROR_INVALID_PARAMETER;
    *phView = MSI_INVALID_HANDLE;

    for (i = 0u; i < MSI_MAX_VIEWS; i++) {
        if (!g_views[i].used) {
            SqlCur cur;
            msi_memset(&g_views[i], 0, sizeof(g_views[i]));
            g_views[i].used = 1u;
            g_views[i].gen = next_gen();
            g_views[i].db_idx = (BYTE)db_idx;
            msi_wcpy_n(g_views[i].sql, szQuery, MSI_MAX_QUERY_LEN);

            cur.p = g_views[i].sql;
            if (sql_match_kw(&cur, (const WCHAR *)u"SELECT")) g_views[i].sql_kind = 1u;
            else if (sql_match_kw(&cur, (const WCHAR *)u"INSERT")) g_views[i].sql_kind = 2u;
            else if (sql_match_kw(&cur, (const WCHAR *)u"UPDATE")) g_views[i].sql_kind = 3u;
            else if (sql_match_kw(&cur, (const WCHAR *)u"DELETE")) g_views[i].sql_kind = 4u;
            else if (sql_match_kw(&cur, (const WCHAR *)u"CREATE")) g_views[i].sql_kind = 5u;
            else if (sql_match_kw(&cur, (const WCHAR *)u"DROP")) g_views[i].sql_kind = 6u;
            else {
                g_views[i].used = 0u;
                return ERROR_BAD_QUERY_SYNTAX;
            }
            *phView = make_handle(HND_KIND_VIEW, i, g_views[i].gen);
            return ERROR_SUCCESS;
        }
    }
    return ERROR_OUTOFMEMORY;
}

WASM_EXPORT UINT MsiDatabaseOpenViewA(
    MSIHANDLE hDatabase,
    const char *szQuery,
    MSIHANDLE *phView
) {
    WCHAR q[MSI_MAX_QUERY_LEN];
    if (!szQuery) return ERROR_INVALID_PARAMETER;
    msi_a2w_n(q, szQuery, MSI_MAX_QUERY_LEN);
    return MsiDatabaseOpenViewW(hDatabase, q, phView);
}

WASM_EXPORT UINT MsiViewExecute(MSIHANDLE hView, MSIHANDLE hRecord) {
    MsiViewSlot *v = get_view(hView);
    const MsiRecordSlot *params = NULL;
    SqlCur cur;
    if (!v) return ERROR_INVALID_HANDLE;
    if (hRecord != MSI_INVALID_HANDLE) {
        params = get_record(hRecord);
        if (!params) return ERROR_INVALID_HANDLE;
    }
    v->closed = 0u;
    v->last_err_col[0] = 0u;
    cur.p = v->sql;

    if (sql_match_kw(&cur, (const WCHAR *)u"SELECT")) {
        return sql_exec_select(v, &cur, params);
    }
    if (sql_match_kw(&cur, (const WCHAR *)u"INSERT")) {
        if (!sql_match_kw(&cur, (const WCHAR *)u"INTO")) return ERROR_BAD_QUERY_SYNTAX;
        return sql_exec_insert(v, &cur, params);
    }
    if (sql_match_kw(&cur, (const WCHAR *)u"UPDATE")) {
        return sql_exec_update(v, &cur, params);
    }
    if (sql_match_kw(&cur, (const WCHAR *)u"DELETE")) {
        return sql_exec_delete(v, &cur, params);
    }
    if (sql_match_kw(&cur, (const WCHAR *)u"CREATE")) {
        if (!sql_match_kw(&cur, (const WCHAR *)u"TABLE")) return ERROR_BAD_QUERY_SYNTAX;
        return sql_exec_create(v, &cur);
    }
    if (sql_match_kw(&cur, (const WCHAR *)u"DROP")) {
        if (!sql_match_kw(&cur, (const WCHAR *)u"TABLE")) return ERROR_BAD_QUERY_SYNTAX;
        return sql_exec_drop(v, &cur);
    }
    return ERROR_BAD_QUERY_SYNTAX;
}

WASM_EXPORT UINT MsiViewFetch(MSIHANDLE hView, MSIHANDLE *phRecord) {
    MsiViewSlot *v = get_view(hView);
    MSIHANDLE hrec;
    MsiRecordSlot *rec;
    UINT idx;
    if (!v) return ERROR_INVALID_HANDLE;
    if (!phRecord) return ERROR_INVALID_PARAMETER;
    if (v->closed || !v->executed) return ERROR_FUNCTION_FAILED;
    if (v->fetch_pos >= v->result_count) return ERROR_NO_MORE_ITEMS;

    idx = v->fetch_pos++;
    hrec = rec_alloc(v->result_col_count);
    if (!hrec) return ERROR_OUTOFMEMORY;
    rec = get_record(hrec);

    if (v->is_virtual_tables) {
        MsiRecordSetStringW(hrec, 1u, v->virt_col1[idx]);
    } else if (v->is_virtual_columns) {
        MsiRecordSetStringW(hrec, 1u, v->virt_col1[idx]);
        MsiRecordSetInteger(hrec, 2u, v->virt_num[idx]);
        MsiRecordSetStringW(hrec, 3u, v->virt_col2[idx]);
        MsiRecordSetStringW(hrec, 4u, v->virt_type[idx]);
    } else {
        WORD ridx = v->row_indices[idx];
        UINT c;
        for (c = 0u; c < v->result_col_count; c++) {
            record_set_from_cell(rec, c + 1u, &g_rows[ridx].cells[v->col_indices[c]]);
        }
    }
    *phRecord = hrec;
    return ERROR_SUCCESS;
}

WASM_EXPORT UINT MsiViewClose(MSIHANDLE hView) {
    MsiViewSlot *v = get_view(hView);
    if (!v) return ERROR_INVALID_HANDLE;
    v->closed = 1u;
    v->executed = 0u;
    v->fetch_pos = 0u;
    v->result_count = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT UINT MsiViewGetColumnInfo(
    MSIHANDLE hView,
    UINT eColumnInfo,
    MSIHANDLE *phRecord
) {
    MsiViewSlot *v = get_view(hView);
    MSIHANDLE hrec;
    UINT c;
    INT tidx;
    if (!v) return ERROR_INVALID_HANDLE;
    if (!phRecord) return ERROR_INVALID_PARAMETER;
    if (eColumnInfo != MSICOLINFO_NAMES && eColumnInfo != MSICOLINFO_TYPES) {
        return ERROR_INVALID_PARAMETER;
    }
    tidx = find_table_idx(v->db_idx, v->target_table);
    if (tidx < 0) return ERROR_FUNCTION_FAILED;
    hrec = rec_alloc(v->result_col_count);
    if (!hrec) return ERROR_OUTOFMEMORY;
    for (c = 0u; c < v->result_col_count; c++) {
        const MsiColDef *cd = &g_tables[tidx].cols[v->col_indices[c]];
        if (eColumnInfo == MSICOLINFO_NAMES) {
            MsiRecordSetStringW(hrec, c + 1u, cd->name);
        } else {
            WCHAR tbuf[16];
            UINT n = 0u;
            BOOL nullable = (cd->flags & COL_FLAG_NOT_NULL) ? FALSE : TRUE;
            if (cd->col_type == COL_TYPE_SHORT) {
                tbuf[n++] = nullable ? 'I' : 'i';
                tbuf[n++] = '2';
            } else if (cd->col_type == COL_TYPE_LONG) {
                tbuf[n++] = nullable ? 'I' : 'i';
                tbuf[n++] = '4';
            } else if (cd->col_type == COL_TYPE_OBJECT) {
                tbuf[n++] = nullable ? 'V' : 'v';
                tbuf[n++] = '0';
            } else {
                tbuf[n++] = (cd->flags & COL_FLAG_LOCALIZABLE)
                                ? (nullable ? 'L' : 'l')
                                : (nullable ? 'S' : 's');
                n += msi_format_int((INT)cd->char_len, tbuf + n, 16u - n);
            }
            tbuf[n] = 0u;
            MsiRecordSetStringW(hrec, c + 1u, tbuf);
        }
    }
    *phRecord = hrec;
    return ERROR_SUCCESS;
}

WASM_EXPORT UINT MsiViewModify(MSIHANDLE hView, UINT eModifyMode, MSIHANDLE hRecord) {
    MsiViewSlot *v = get_view(hView);
    MsiRecordSlot *rec = get_record(hRecord);
    INT tidx;
    UINT c;
    if (!v || !rec) return ERROR_INVALID_HANDLE;
    if (g_dbs[v->db_idx].read_only) return ERROR_CREATE_FAILED;
    tidx = find_table_idx(v->db_idx, v->target_table);
    if (tidx < 0) return ERROR_FUNCTION_FAILED;

    if (eModifyMode == MSIMODIFY_INSERT || eModifyMode == MSIMODIFY_INSERT_TEMPORARY ||
        eModifyMode == MSIMODIFY_ASSIGN) {
        INT ridx = alloc_row_slot((UINT)tidx, (eModifyMode == MSIMODIFY_INSERT_TEMPORARY) ? 1u : 0u);
        if (ridx < 0) return ERROR_OUTOFMEMORY;
        for (c = 0u; c < v->result_col_count && (c + 1u) <= rec->field_count; c++) {
            UINT ci = v->col_indices[c];
            UINT err = cell_set_from_rec_field(&g_rows[ridx].cells[ci],
                                               &rec->fields[c + 1u],
                                               g_tables[tidx].cols[ci].col_type);
            if (err != ERROR_SUCCESS) {
                row_free(&g_rows[ridx]);
                return err;
            }
        }
        g_dbs[v->db_idx].dirty = 1u;
        return ERROR_SUCCESS;
    }

    if (eModifyMode == MSIMODIFY_UPDATE || eModifyMode == MSIMODIFY_REFRESH ||
        eModifyMode == MSIMODIFY_DELETE) {
        WORD ridx;
        if (v->fetch_pos == 0u || v->fetch_pos > v->result_count) return ERROR_FUNCTION_FAILED;
        ridx = v->row_indices[v->fetch_pos - 1u];
        if (eModifyMode == MSIMODIFY_DELETE) {
            row_free(&g_rows[ridx]);
            g_dbs[v->db_idx].dirty = 1u;
            return ERROR_SUCCESS;
        }
        if (eModifyMode == MSIMODIFY_REFRESH) {
            for (c = 0u; c < v->result_col_count; c++) {
                record_set_from_cell(rec, c + 1u, &g_rows[ridx].cells[v->col_indices[c]]);
            }
            return ERROR_SUCCESS;
        }
        for (c = 0u; c < v->result_col_count && (c + 1u) <= rec->field_count; c++) {
            UINT ci = v->col_indices[c];
            UINT err = cell_set_from_rec_field(&g_rows[ridx].cells[ci],
                                               &rec->fields[c + 1u],
                                               g_tables[tidx].cols[ci].col_type);
            if (err != ERROR_SUCCESS) return err;
        }
        g_dbs[v->db_idx].dirty = 1u;
        return ERROR_SUCCESS;
    }

    return ERROR_INVALID_PARAMETER;
}

WASM_EXPORT UINT MsiViewGetErrorW(
    MSIHANDLE hView,
    WCHAR *szColumnNameBuffer,
    DWORD *pcchBuf
) {
    MsiViewSlot *v = get_view(hView);
    if (!v) return ERROR_INVALID_HANDLE;
    if (!pcchBuf) return ERROR_INVALID_PARAMETER;
    if (v->last_err_col[0] == 0u) return 0u; /* MSIDBERROR_NOERROR */
    msi_write_wbuf(v->last_err_col, szColumnNameBuffer, pcchBuf);
    return 1u;
}

/* ---- Property table & Install session helpers ---- */

WASM_EXPORT UINT MsiOpenPackageW(const WCHAR *szPackagePath, MSIHANDLE *phProduct) {
    MSIHANDLE hdb = MSI_INVALID_HANDLE;
    UINT db_idx = 0u;
    UINT i;
    UINT err;
    if (!phProduct) return ERROR_INVALID_PARAMETER;
    *phProduct = MSI_INVALID_HANDLE;
    err = MsiOpenDatabaseW(szPackagePath, (const WCHAR *)(uintptr_t)MSIDBOPEN_TRANSACT, &hdb);
    if (err != ERROR_SUCCESS) return err;
    resolve_db_idx(hdb, &db_idx);
    ensure_property_table(db_idx);
    if (szPackagePath && szPackagePath[0] != 0u) {
        db_set_property_internal(db_idx, (const WCHAR *)u"OriginalDatabase", szPackagePath);
    }
    for (i = 0u; i < MSI_MAX_INSTALLS; i++) {
        if (!g_installs[i].used) {
            g_installs[i].used = 1u;
            g_installs[i].gen = next_gen();
            g_installs[i].db_idx = (BYTE)db_idx;
            msi_wcpy_n(g_installs[i].package_path, szPackagePath, MSI_MAX_STR_LEN);
            *phProduct = make_handle(HND_KIND_INSTALL, i, g_installs[i].gen);
            return ERROR_SUCCESS;
        }
    }
    db_free_idx(db_idx);
    return ERROR_OUTOFMEMORY;
}

WASM_EXPORT MSIHANDLE MsiGetActiveDatabase(MSIHANDLE hInstall) {
    MsiInstallSlot *inst = get_install(hInstall);
    if (!inst) return MSI_INVALID_HANDLE;
    if (inst->db_idx >= MSI_MAX_DATABASES || !g_dbs[inst->db_idx].used) {
        return MSI_INVALID_HANDLE;
    }
    return make_handle(HND_KIND_DATABASE, inst->db_idx, g_dbs[inst->db_idx].gen);
}

WASM_EXPORT UINT MsiGetPropertyW(
    MSIHANDLE hInstall,
    const WCHAR *szName,
    WCHAR *szValueBuf,
    DWORD *pcchValueBuf
) {
    UINT db_idx = 0u;
    WCHAR val[MSI_MAX_STR_LEN];
    if (!resolve_db_idx(hInstall, &db_idx)) return ERROR_INVALID_HANDLE;
    if (!szName || !pcchValueBuf) return ERROR_INVALID_PARAMETER;
    val[0] = 0u;
    db_get_property_internal(db_idx, szName, val, MSI_MAX_STR_LEN);
    return msi_write_wbuf(val, szValueBuf, pcchValueBuf);
}

WASM_EXPORT UINT MsiGetPropertyA(
    MSIHANDLE hInstall,
    const char *szName,
    char *szValueBuf,
    DWORD *pcchValueBuf
) {
    UINT db_idx = 0u;
    WCHAR name_w[MSI_MAX_NAME_LEN];
    WCHAR val[MSI_MAX_STR_LEN];
    if (!resolve_db_idx(hInstall, &db_idx)) return ERROR_INVALID_HANDLE;
    if (!szName || !pcchValueBuf) return ERROR_INVALID_PARAMETER;
    msi_a2w_n(name_w, szName, MSI_MAX_NAME_LEN);
    val[0] = 0u;
    db_get_property_internal(db_idx, name_w, val, MSI_MAX_STR_LEN);
    return msi_write_abuf_from_w(val, szValueBuf, pcchValueBuf);
}

WASM_EXPORT UINT MsiSetPropertyW(
    MSIHANDLE hInstall,
    const WCHAR *szName,
    const WCHAR *szValue
) {
    UINT db_idx = 0u;
    if (!resolve_db_idx(hInstall, &db_idx)) return ERROR_INVALID_HANDLE;
    return db_set_property_internal(db_idx, szName, szValue);
}

WASM_EXPORT UINT MsiSetPropertyA(
    MSIHANDLE hInstall,
    const char *szName,
    const char *szValue
) {
    WCHAR name_w[MSI_MAX_NAME_LEN];
    WCHAR val_w[MSI_MAX_STR_LEN];
    if (!szName) return ERROR_INVALID_PARAMETER;
    msi_a2w_n(name_w, szName, MSI_MAX_NAME_LEN);
    if (!szValue) return MsiSetPropertyW(hInstall, name_w, NULL);
    msi_a2w_n(val_w, szValue, MSI_MAX_STR_LEN);
    return MsiSetPropertyW(hInstall, name_w, val_w);
}

/* ---- MsiFormatRecordW ([Property] and [N] substitution) ---- */

static void fmt_append_w(WCHAR *out, UINT cap, UINT *len, const WCHAR *src) {
    UINT i = 0u;
    while (src[i] != 0u) {
        if (*len + 1u < cap) out[*len] = src[i];
        (*len)++;
        i++;
    }
}

static void fmt_resolve_token(
    MSIHANDLE hInstall,
    const MsiRecordSlot *rec,
    const WCHAR *tok,
    WCHAR *out,
    UINT cap,
    UINT *len,
    BOOL *any_non_empty
) {
    INT fidx = 0;
    if (tok[0] == '\\') {
        if (tok[1] != 0u && tok[1] != '~') {
            if (*len + 1u < cap) out[*len] = tok[1];
            (*len)++;
            if (any_non_empty) *any_non_empty = TRUE;
        }
        return;
    }
    if (rec && msi_parse_int(tok, &fidx) && fidx >= 0 && (UINT)fidx <= rec->field_count) {
        const MsiRecField *f = &rec->fields[fidx];
        if (f->kind == VAL_STR) {
            const WCHAR *s = get_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, f->str_slot);
            if (s[0] != 0u && any_non_empty) *any_non_empty = TRUE;
            fmt_append_w(out, cap, len, s);
        } else if (f->kind == VAL_INT) {
            WCHAR tmp[32];
            msi_format_int(f->ival, tmp, 32u);
            if (any_non_empty) *any_non_empty = TRUE;
            fmt_append_w(out, cap, len, tmp);
        }
        return;
    }
    if (hInstall != MSI_INVALID_HANDLE) {
        UINT db_idx = 0u;
        if (resolve_db_idx(hInstall, &db_idx)) {
            WCHAR val[MSI_MAX_STR_LEN];
            if (db_get_property_internal(db_idx, tok, val, MSI_MAX_STR_LEN)) {
                if (val[0] != 0u && any_non_empty) *any_non_empty = TRUE;
                fmt_append_w(out, cap, len, val);
            }
        }
    }
}

static void fmt_expand(
    MSIHANDLE hInstall,
    const MsiRecordSlot *rec,
    const WCHAR *tmpl,
    UINT tmpl_len,
    WCHAR *out,
    UINT cap,
    UINT *len,
    BOOL *any_non_empty
) {
    UINT i = 0u;
    while (i < tmpl_len) {
        if (tmpl[i] == '[') {
            UINT j = i + 1u;
            UINT depth = 1u;
            while (j < tmpl_len && depth > 0u) {
                if (tmpl[j] == '[') depth++;
                else if (tmpl[j] == ']') depth--;
                if (depth > 0u) j++;
            }
            if (depth == 0u) {
                WCHAR tok[MSI_MAX_NAME_LEN];
                UINT tn = 0u;
                UINT k = i + 1u;
                while (k < j && tn + 1u < MSI_MAX_NAME_LEN) {
                    tok[tn++] = tmpl[k++];
                }
                tok[tn] = 0u;
                fmt_resolve_token(hInstall, rec, tok, out, cap, len, any_non_empty);
                i = j + 1u;
                continue;
            }
        }
        if (tmpl[i] == '{') {
            UINT j = i + 1u;
            UINT depth = 1u;
            while (j < tmpl_len && depth > 0u) {
                if (tmpl[j] == '{') depth++;
                else if (tmpl[j] == '}') depth--;
                if (depth > 0u) j++;
            }
            if (depth == 0u) {
                WCHAR grp[MSI_MAX_FMT_LEN];
                UINT glen = 0u;
                BOOL grp_non_empty = FALSE;
                fmt_expand(hInstall, rec, tmpl + i + 1u, j - (i + 1u), grp, MSI_MAX_FMT_LEN, &glen, &grp_non_empty);
                grp[(glen < MSI_MAX_FMT_LEN) ? glen : (MSI_MAX_FMT_LEN - 1u)] = 0u;
                if (grp_non_empty) {
                    if (any_non_empty) *any_non_empty = TRUE;
                    fmt_append_w(out, cap, len, grp);
                }
                i = j + 1u;
                continue;
            }
        }
        if (*len + 1u < cap) out[*len] = tmpl[i];
        (*len)++;
        i++;
    }
}

WASM_EXPORT UINT MsiFormatRecordW(
    MSIHANDLE hInstall,
    MSIHANDLE hRecord,
    WCHAR *szResultBuf,
    DWORD *pcchResultBuf
) {
    const MsiRecordSlot *rec = get_record(hRecord);
    WCHAR out[MSI_MAX_FMT_LEN];
    const WCHAR *tmpl;
    UINT len = 0u;
    BOOL any = FALSE;
    if (!rec) return ERROR_INVALID_HANDLE;
    if (!pcchResultBuf) return ERROR_INVALID_PARAMETER;
    if (rec->fields[0].kind != VAL_STR) {
        out[0] = 0u;
        return msi_write_wbuf(out, szResultBuf, pcchResultBuf);
    }
    tmpl = get_str_slot(g_rec_strs, MSI_REC_STR_SLOTS, rec->fields[0].str_slot);
    fmt_expand(hInstall, rec, tmpl, msi_wlen(tmpl), out, MSI_MAX_FMT_LEN, &len, &any);
    if (len >= MSI_MAX_FMT_LEN) out[MSI_MAX_FMT_LEN - 1u] = 0u;
    else out[len] = 0u;
    return msi_write_wbuf(out, szResultBuf, pcchResultBuf);
}

WASM_EXPORT INT MsiEvaluateConditionW(MSIHANDLE hInstall, const WCHAR *szCondition) {
    UINT db_idx = 0u;
    WCHAR lhs[MSI_MAX_NAME_LEN];
    WCHAR rhs[MSI_MAX_STR_LEN];
    WCHAR val[MSI_MAX_STR_LEN];
    UINT i = 0u;
    BOOL neg = FALSE;
    BOOL exists;

    if (!szCondition || szCondition[0] == 0u) return MSICONDITION_NONE;
    if (!resolve_db_idx(hInstall, &db_idx)) return MSICONDITION_ERROR;

    while (msi_is_space(szCondition[i])) i++;
    if (szCondition[i] == 0u) return MSICONDITION_NONE;

    if ((szCondition[i] == 'N' || szCondition[i] == 'n') &&
        (szCondition[i + 1u] == 'O' || szCondition[i + 1u] == 'o') &&
        (szCondition[i + 2u] == 'T' || szCondition[i + 2u] == 't') &&
        msi_is_space(szCondition[i + 3u])) {
        neg = TRUE;
        i += 3u;
        while (msi_is_space(szCondition[i])) i++;
    }

    {
        UINT n = 0u;
        while (msi_is_ident_char(szCondition[i]) && n + 1u < MSI_MAX_NAME_LEN) {
            lhs[n++] = szCondition[i++];
        }
        lhs[n] = 0u;
        if (n == 0u) return MSICONDITION_ERROR;
    }

    val[0] = 0u;
    exists = db_get_property_internal(db_idx, lhs, val, MSI_MAX_STR_LEN);
    while (msi_is_space(szCondition[i])) i++;

    if (szCondition[i] == 0u) {
        BOOL truth = (exists && val[0] != 0u) ? TRUE : FALSE;
        if (neg) truth = !truth;
        return truth ? MSICONDITION_TRUE : MSICONDITION_FALSE;
    }

    if (szCondition[i] == '=' || (szCondition[i] == '<' && szCondition[i + 1u] == '>')) {
        BOOL is_eq = (szCondition[i] == '=') ? TRUE : FALSE;
        UINT rn = 0u;
        i += is_eq ? 1u : 2u;
        while (msi_is_space(szCondition[i])) i++;
        if (szCondition[i] == '"') {
            i++;
            while (szCondition[i] != 0u && szCondition[i] != '"' && rn + 1u < MSI_MAX_STR_LEN) {
                rhs[rn++] = szCondition[i++];
            }
            if (szCondition[i] == '"') i++;
        } else {
            while (szCondition[i] != 0u && !msi_is_space(szCondition[i]) && rn + 1u < MSI_MAX_STR_LEN) {
                rhs[rn++] = szCondition[i++];
            }
        }
        rhs[rn] = 0u;
        {
            BOOL match = (msi_wcmp(val, rhs) == 0) ? TRUE : FALSE;
            BOOL res = is_eq ? match : !match;
            if (neg) res = !res;
            return res ? MSICONDITION_TRUE : MSICONDITION_FALSE;
        }
    }

    return MSICONDITION_ERROR;
}

/* ---- Summary Information Stream API ---- */

WASM_EXPORT UINT MsiGetSummaryInformationW(
    MSIHANDLE hDatabase,
    const WCHAR *szDatabasePath,
    UINT uiUpdateCount,
    MSIHANDLE *phSummaryInfo
) {
    UINT db_idx = 0xFFu;
    UINT i;
    (void)szDatabasePath;
    if (!phSummaryInfo) return ERROR_INVALID_PARAMETER;
    *phSummaryInfo = MSI_INVALID_HANDLE;

    if (hDatabase != MSI_INVALID_HANDLE) {
        if (!get_db(hDatabase, &db_idx)) return ERROR_INVALID_HANDLE;
        if (g_dbs[db_idx].suminfo_idx < MSI_MAX_SUMINFO) {
            UINT si = g_dbs[db_idx].suminfo_idx;
            g_suminfo[si].used = 1u;
            g_suminfo[si].gen = next_gen();
            g_suminfo[si].writable = (uiUpdateCount > 0u && !g_dbs[db_idx].read_only) ? 1u : 0u;
            *phSummaryInfo = make_handle(HND_KIND_SUMINFO, si, g_suminfo[si].gen);
            return ERROR_SUCCESS;
        }
    }

    for (i = 0u; i < MSI_MAX_SUMINFO; i++) {
        if (!g_suminfo[i].used) {
            msi_memset(&g_suminfo[i], 0, sizeof(g_suminfo[i]));
            g_suminfo[i].used = 1u;
            g_suminfo[i].gen = next_gen();
            g_suminfo[i].db_idx = (BYTE)db_idx;
            g_suminfo[i].writable = (uiUpdateCount > 0u) ? 1u : 0u;
            if (db_idx < MSI_MAX_DATABASES) {
                g_dbs[db_idx].suminfo_idx = (BYTE)i;
            }
            *phSummaryInfo = make_handle(HND_KIND_SUMINFO, i, g_suminfo[i].gen);
            return ERROR_SUCCESS;
        }
    }
    return ERROR_OUTOFMEMORY;
}

WASM_EXPORT UINT MsiSummaryInfoGetPropertyCount(
    MSIHANDLE hSummaryInfo,
    UINT *puiPropertyCount
) {
    MsiSumInfoSlot *si = get_suminfo(hSummaryInfo);
    UINT count = 0u;
    UINT i;
    if (!si) return ERROR_INVALID_HANDLE;
    if (!puiPropertyCount) return ERROR_INVALID_PARAMETER;
    for (i = 0u; i < PID_MAX_COUNT; i++) {
        if (si->props[i].vt != VT_EMPTY) count++;
    }
    *puiPropertyCount = count;
    return ERROR_SUCCESS;
}

WASM_EXPORT UINT MsiSummaryInfoSetPropertyW(
    MSIHANDLE hSummaryInfo,
    UINT uiProperty,
    UINT uiDataType,
    INT iValue,
    const MSI_FILETIME *pftValue,
    const WCHAR *szValue
) {
    MsiSumInfoSlot *si = get_suminfo(hSummaryInfo);
    MsiSumProp *p;
    if (!si) return ERROR_INVALID_HANDLE;
    if (!si->writable) return ERROR_FUNCTION_FAILED;
    if (uiProperty >= PID_MAX_COUNT) return ERROR_INVALID_PARAMETER;
    p = &si->props[uiProperty];
    msi_memset(p, 0, sizeof(*p));
    p->vt = (BYTE)uiDataType;
    if (uiDataType == VT_EMPTY) {
        return ERROR_SUCCESS;
    }
    if (uiDataType == VT_I2 || uiDataType == VT_I4) {
        p->ival = iValue;
        return ERROR_SUCCESS;
    }
    if (uiDataType == VT_LPSTR) {
        if (!szValue) return ERROR_INVALID_PARAMETER;
        msi_wcpy_n(p->sval, szValue, MSI_MAX_STR_LEN);
        return ERROR_SUCCESS;
    }
    if (uiDataType == VT_FILETIME) {
        if (!pftValue) return ERROR_INVALID_PARAMETER;
        p->ft.dwLowDateTime = pftValue->dwLowDateTime;
        p->ft.dwHighDateTime = pftValue->dwHighDateTime;
        return ERROR_SUCCESS;
    }
    return ERROR_DATATYPE_MISMATCH;
}

WASM_EXPORT UINT MsiSummaryInfoGetPropertyW(
    MSIHANDLE hSummaryInfo,
    UINT uiProperty,
    UINT *puiDataType,
    INT *piValue,
    MSI_FILETIME *pftValue,
    WCHAR *szValueBuf,
    DWORD *pcchValueBuf
) {
    MsiSumInfoSlot *si = get_suminfo(hSummaryInfo);
    const MsiSumProp *p;
    if (!si) return ERROR_INVALID_HANDLE;
    if (uiProperty >= PID_MAX_COUNT) return ERROR_INVALID_PARAMETER;
    p = &si->props[uiProperty];
    if (puiDataType) *puiDataType = p->vt;
    if (p->vt == VT_EMPTY) return ERROR_SUCCESS;
    if (p->vt == VT_I2 || p->vt == VT_I4) {
        if (piValue) *piValue = p->ival;
        return ERROR_SUCCESS;
    }
    if (p->vt == VT_FILETIME) {
        if (pftValue) {
            pftValue->dwLowDateTime = p->ft.dwLowDateTime;
            pftValue->dwHighDateTime = p->ft.dwHighDateTime;
        }
        return ERROR_SUCCESS;
    }
    if (p->vt == VT_LPSTR) {
        if (!pcchValueBuf) return ERROR_INVALID_PARAMETER;
        return msi_write_wbuf(p->sval, szValueBuf, pcchValueBuf);
    }
    return ERROR_DATATYPE_MISMATCH;
}

WASM_EXPORT UINT MsiSummaryInfoPersist(MSIHANDLE hSummaryInfo) {
    MsiSumInfoSlot *si = get_suminfo(hSummaryInfo);
    if (!si) return ERROR_INVALID_HANDLE;
    if (!si->writable) return ERROR_FUNCTION_FAILED;
    if (si->db_idx < MSI_MAX_DATABASES && g_dbs[si->db_idx].used) {
        g_dbs[si->db_idx].dirty = 1u;
    }
    return ERROR_SUCCESS;
}

/* ---- Compressed MSI Product-Code GUID (Darwin Descriptor) helpers ---- */

static BOOL is_valid_guid_w(const WCHAR *g) {
    static const BYTE hex_pos[32] = {
        1,2,3,4,5,6,7,8,
        10,11,12,13,
        15,16,17,18,
        20,21,22,23,
        25,26,27,28,29,30,31,32,33,34,35,36
    };
    UINT i;
    if (!g) return FALSE;
    if (msi_wlen(g) != 38u) return FALSE;
    if (g[0] != '{' || g[9] != '-' || g[14] != '-' || g[19] != '-' || g[24] != '-' || g[37] != '}') {
        return FALSE;
    }
    for (i = 0u; i < 32u; i++) {
        if (!msi_is_hex(g[hex_pos[i]])) return FALSE;
    }
    return TRUE;
}

static BOOL is_valid_packed_guid_w(const WCHAR *p) {
    UINT i;
    if (!p || msi_wlen(p) != 32u) return FALSE;
    for (i = 0u; i < 32u; i++) {
        if (!msi_is_hex(p[i])) return FALSE;
    }
    return TRUE;
}

WASM_EXPORT UINT MsiGuidCompressW(const WCHAR *szGuid, WCHAR *szPackedBuf, DWORD *pcchPackedBuf) {
    static const BYTE map[32] = {
        /* Group 1 reversed: 8..1 */
        8,7,6,5,4,3,2,1,
        /* Group 2 reversed: 13..10 */
        13,12,11,10,
        /* Group 3 reversed: 18..15 */
        18,17,16,15,
        /* Group 4 byte-nibble swapped */
        21,20,23,22,
        /* Group 5 byte-nibble swapped */
        26,25,28,27,30,29,32,31,34,33,36,35
    };
    WCHAR out[33];
    UINT i;
    if (!is_valid_guid_w(szGuid) || !pcchPackedBuf) return ERROR_INVALID_PARAMETER;
    for (i = 0u; i < 32u; i++) {
        out[i] = msi_wtoupper(szGuid[map[i]]);
    }
    out[32] = 0u;
    return msi_write_wbuf(out, szPackedBuf, pcchPackedBuf);
}

WASM_EXPORT UINT MsiGuidDecompressW(const WCHAR *szPacked, WCHAR *szGuidBuf, DWORD *pcchGuidBuf) {
    WCHAR out[39];
    UINT i;
    if (!is_valid_packed_guid_w(szPacked) || !pcchGuidBuf) return ERROR_INVALID_PARAMETER;
    out[0] = '{';
    for (i = 0u; i < 8u; i++) out[1u + i] = msi_wtoupper(szPacked[7u - i]);
    out[9] = '-';
    for (i = 0u; i < 4u; i++) out[10u + i] = msi_wtoupper(szPacked[11u - i]);
    out[14] = '-';
    for (i = 0u; i < 4u; i++) out[15u + i] = msi_wtoupper(szPacked[15u - i]);
    out[19] = '-';
    out[20] = msi_wtoupper(szPacked[17]);
    out[21] = msi_wtoupper(szPacked[16]);
    out[22] = msi_wtoupper(szPacked[19]);
    out[23] = msi_wtoupper(szPacked[18]);
    out[24] = '-';
    for (i = 0u; i < 6u; i++) {
        out[25u + i * 2u] = msi_wtoupper(szPacked[20u + i * 2u + 1u]);
        out[26u + i * 2u] = msi_wtoupper(szPacked[20u + i * 2u]);
    }
    out[37] = '}';
    out[38] = 0u;
    return msi_write_wbuf(out, szGuidBuf, pcchGuidBuf);
}

WASM_EXPORT UINT MsiDecomposeDescriptorW(
    const WCHAR *szDescriptor,
    WCHAR *szProductCodeBuf,
    WCHAR *szFeatureIdBuf,
    WCHAR *szComponentCodeBuf,
    DWORD *pcchArgsOffset
) {
    UINT i = 0u;
    UINT len;
    UINT sep1 = 0xFFFFu;
    UINT sep2 = 0xFFFFu;
    if (!szDescriptor) return ERROR_INVALID_PARAMETER;
    len = msi_wlen(szDescriptor);
    for (i = 0u; i < len; i++) {
        if (szDescriptor[i] == '>') {
            if (sep1 == 0xFFFFu) sep1 = i;
            else if (sep2 == 0xFFFFu) { sep2 = i; break; }
        }
    }
    if (sep1 == 0xFFFFu) return ERROR_INVALID_DATA;
    if (szProductCodeBuf) {
        UINT n = (sep1 < 38u) ? sep1 : 38u;
        for (i = 0u; i < n; i++) szProductCodeBuf[i] = szDescriptor[i];
        szProductCodeBuf[n] = 0u;
    }
    if (szFeatureIdBuf) {
        UINT start = sep1 + 1u;
        UINT end = (sep2 != 0xFFFFu) ? sep2 : len;
        UINT n = 0u;
        for (i = start; i < end && n < 38u; i++) szFeatureIdBuf[n++] = szDescriptor[i];
        szFeatureIdBuf[n] = 0u;
    }
    if (szComponentCodeBuf) {
        UINT n = 0u;
        if (sep2 != 0xFFFFu) {
            for (i = sep2 + 1u; i < len && n < 38u; i++) szComponentCodeBuf[n++] = szDescriptor[i];
        }
        szComponentCodeBuf[n] = 0u;
    }
    if (pcchArgsOffset) *pcchArgsOffset = len;
    return ERROR_SUCCESS;
}

/* ---- Static Product Registry Pool API ---- */

WASM_EXPORT UINT MsiRegisterProductW(
    const WCHAR *szProductCode,
    const WCHAR *szProductName,
    const WCHAR *szVersionString,
    const WCHAR *szPublisher,
    const WCHAR *szInstallLocation,
    DWORD dwInstallState
) {
    UINT i;
    INT free_idx = -1;
    if (!is_valid_guid_w(szProductCode)) return ERROR_INVALID_PARAMETER;
    for (i = 0u; i < MSI_MAX_PRODUCTS; i++) {
        if (g_products[i].used && msi_wicmp(g_products[i].product_code, szProductCode) == 0) {
            free_idx = (INT)i;
            break;
        }
        if (!g_products[i].used && free_idx < 0) free_idx = (INT)i;
    }
    if (free_idx < 0) return ERROR_OUTOFMEMORY;
    {
        MsiProductSlot *p = &g_products[free_idx];
        p->used = 1u;
        p->install_state = dwInstallState;
        msi_wcpy_n(p->product_code, szProductCode, 40u);
        msi_wcpy_n(p->product_name, szProductName, MSI_MAX_STR_LEN);
        msi_wcpy_n(p->version_string, szVersionString, 32u);
        msi_wcpy_n(p->publisher, szPublisher, MSI_MAX_NAME_LEN);
        msi_wcpy_n(p->install_location, szInstallLocation, MSI_MAX_STR_LEN);
        msi_wcpy_n(p->package_code, szProductCode, 40u);
        msi_wcpy_n(p->language, (const WCHAR *)u"1033", 16u);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT UINT MsiUnregisterProductW(const WCHAR *szProductCode) {
    UINT i;
    if (!szProductCode) return ERROR_INVALID_PARAMETER;
    for (i = 0u; i < MSI_MAX_PRODUCTS; i++) {
        if (g_products[i].used && msi_wicmp(g_products[i].product_code, szProductCode) == 0) {
            g_products[i].used = 0u;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_UNKNOWN_PRODUCT;
}

WASM_EXPORT UINT MsiEnumProductsW(DWORD iProductIndex, WCHAR *lpProductBuf) {
    UINT i;
    DWORD seen = 0u;
    if (!lpProductBuf) return ERROR_INVALID_PARAMETER;
    for (i = 0u; i < MSI_MAX_PRODUCTS; i++) {
        if (g_products[i].used) {
            if (seen == iProductIndex) {
                msi_wcpy_n(lpProductBuf, g_products[i].product_code, 39u);
                return ERROR_SUCCESS;
            }
            seen++;
        }
    }
    return ERROR_NO_MORE_ITEMS;
}

WASM_EXPORT INT MsiQueryProductStateW(const WCHAR *szProduct) {
    UINT i;
    if (!szProduct || !is_valid_guid_w(szProduct)) return INSTALLSTATE_INVALIDARG;
    for (i = 0u; i < MSI_MAX_PRODUCTS; i++) {
        if (g_products[i].used && msi_wicmp(g_products[i].product_code, szProduct) == 0) {
            return (INT)g_products[i].install_state;
        }
    }
    return INSTALLSTATE_UNKNOWN;
}

WASM_EXPORT UINT MsiGetProductInfoW(
    const WCHAR *szProduct,
    const WCHAR *szAttribute,
    WCHAR *lpValueBuf,
    DWORD *pcchValueBuf
) {
    UINT i;
    const MsiProductSlot *p = NULL;
    if (!szProduct || !szAttribute || !pcchValueBuf) return ERROR_INVALID_PARAMETER;
    for (i = 0u; i < MSI_MAX_PRODUCTS; i++) {
        if (g_products[i].used && msi_wicmp(g_products[i].product_code, szProduct) == 0) {
            p = &g_products[i];
            break;
        }
    }
    if (!p) return ERROR_UNKNOWN_PRODUCT;

    if (msi_wicmp(szAttribute, (const WCHAR *)u"ProductName") == 0 ||
        msi_wicmp(szAttribute, (const WCHAR *)u"InstalledProductName") == 0) {
        return msi_write_wbuf(p->product_name, lpValueBuf, pcchValueBuf);
    }
    if (msi_wicmp(szAttribute, (const WCHAR *)u"VersionString") == 0) {
        return msi_write_wbuf(p->version_string, lpValueBuf, pcchValueBuf);
    }
    if (msi_wicmp(szAttribute, (const WCHAR *)u"Publisher") == 0) {
        return msi_write_wbuf(p->publisher, lpValueBuf, pcchValueBuf);
    }
    if (msi_wicmp(szAttribute, (const WCHAR *)u"InstallLocation") == 0) {
        return msi_write_wbuf(p->install_location, lpValueBuf, pcchValueBuf);
    }
    if (msi_wicmp(szAttribute, (const WCHAR *)u"PackageCode") == 0) {
        return msi_write_wbuf(p->package_code, lpValueBuf, pcchValueBuf);
    }
    if (msi_wicmp(szAttribute, (const WCHAR *)u"Language") == 0) {
        return msi_write_wbuf(p->language, lpValueBuf, pcchValueBuf);
    }
    return ERROR_UNKNOWN_PROPERTY;
}

/* ---- Handle cleanup & runtime reset ---- */

WASM_EXPORT UINT MsiCloseHandle(MSIHANDLE hAny) {
    BYTE kind = handle_kind(hAny);
    UINT idx = handle_idx(hAny);
    if (hAny == MSI_INVALID_HANDLE) return ERROR_INVALID_HANDLE;

    switch (kind) {
        case HND_KIND_RECORD: {
            MsiRecordSlot *r = get_record(hAny);
            if (!r) return ERROR_INVALID_HANDLE;
            rec_free(r);
            return ERROR_SUCCESS;
        }
        case HND_KIND_DATABASE: {
            UINT db_idx = 0u;
            if (!get_db(hAny, &db_idx)) return ERROR_INVALID_HANDLE;
            db_free_idx(db_idx);
            return ERROR_SUCCESS;
        }
        case HND_KIND_VIEW: {
            MsiViewSlot *v = get_view(hAny);
            if (!v) return ERROR_INVALID_HANDLE;
            v->used = 0u;
            return ERROR_SUCCESS;
        }
        case HND_KIND_SUMINFO: {
            MsiSumInfoSlot *si = get_suminfo(hAny);
            if (!si) return ERROR_INVALID_HANDLE;
            if (si->db_idx < MSI_MAX_DATABASES && g_dbs[si->db_idx].suminfo_idx == (BYTE)idx) {
                g_dbs[si->db_idx].suminfo_idx = 0xFFu;
            }
            si->used = 0u;
            return ERROR_SUCCESS;
        }
        case HND_KIND_INSTALL: {
            MsiInstallSlot *inst = get_install(hAny);
            if (!inst) return ERROR_INVALID_HANDLE;
            if (inst->db_idx < MSI_MAX_DATABASES && g_dbs[inst->db_idx].used) {
                db_free_idx(inst->db_idx);
            }
            inst->used = 0u;
            return ERROR_SUCCESS;
        }
        default:
            return ERROR_INVALID_HANDLE;
    }
}

WASM_EXPORT UINT MsiCloseAllHandles(void) {
    UINT i;
    UINT closed = 0u;
    for (i = 0u; i < MSI_MAX_RECORDS; i++) {
        if (g_records[i].used) { rec_free(&g_records[i]); closed++; }
    }
    for (i = 0u; i < MSI_MAX_VIEWS; i++) {
        if (g_views[i].used) { g_views[i].used = 0u; closed++; }
    }
    for (i = 0u; i < MSI_MAX_SUMINFO; i++) {
        if (g_suminfo[i].used) { g_suminfo[i].used = 0u; closed++; }
    }
    for (i = 0u; i < MSI_MAX_INSTALLS; i++) {
        if (g_installs[i].used) { g_installs[i].used = 0u; closed++; }
    }
    for (i = 0u; i < MSI_MAX_DATABASES; i++) {
        if (g_dbs[i].used) { db_free_idx(i); closed++; }
    }
    return closed;
}

WASM_EXPORT void MsiResetRuntimeState(void) {
    msi_memset(g_rec_strs, 0, sizeof(g_rec_strs));
    msi_memset(g_db_strs, 0, sizeof(g_db_strs));
    msi_memset(g_records, 0, sizeof(g_records));
    msi_memset(g_tables, 0, sizeof(g_tables));
    msi_memset(g_rows, 0, sizeof(g_rows));
    msi_memset(g_dbs, 0, sizeof(g_dbs));
    msi_memset(g_views, 0, sizeof(g_views));
    msi_memset(g_suminfo, 0, sizeof(g_suminfo));
    msi_memset(g_installs, 0, sizeof(g_installs));
    msi_memset(g_products, 0, sizeof(g_products));
    g_next_gen = 1u;
}
