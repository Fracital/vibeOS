/*
 * Modern Windows wmiutils.dll / wecapi.dll core routines ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows WMI SDK contracts:
 *       wmiutils.h (IWbemPath, IWbemPathKeyList,
 *                   WBEM_PATH_CREATE_FLAG_ENUM, WBEM_PATH_STATUS_FLAG,
 *                   WBEM_GET_TEXT_FLAGS, WBEM_GET_KEY_FLAGS)
 *       wbemcli.h  (IWbemClassObject key/namespace helpers,
 *                   CIMTYPE_ENUMERATION, WBEM_STATUS_TYPE,
 *                   WBEM_S_*, WBEM_E_*)
 *       winerror.h (S_OK, S_FALSE, E_NOTIMPL, E_POINTER, E_FAIL,
 *                   E_OUTOFMEMORY, E_INVALIDARG)
 *   - DMTF DSP0004 (CIM Infrastructure Specification) Object Path grammar:
 *       \\server\namespace1\namespace2:Class.Key1="Val1",Key2=2
 *       Singleton instance paths: Class=@
 *       Implied single-key paths: Class="Val" / Class=42 / Class=true
 *       Relative class/instance paths and namespace-only paths
 *       Case-insensitive identifier and key name comparison
 *       String escape sequences (\", \\, \n, \r, \t) and single-quoted
 *       character/string literals
 *       Signed/unsigned decimal and hexadecimal integer key values
 *       Boolean key values (true/false)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef uint32_t UINT;
typedef int32_t  BOOL;
typedef int32_t  HRESULT;
typedef int64_t  LONGLONG;
typedef uint64_t ULONGLONG;

typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef char        *LPSTR;
typedef const char  *LPCSTR;
typedef BYTE        *LPBYTE;
typedef const BYTE  *LPCBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT / WMI status and error codes (winerror.h, wbemcli.h) ---- */

#define S_OK                                 ((HRESULT)0x00000000)
#define S_FALSE                              ((HRESULT)0x00000001)
#define E_NOTIMPL                            ((HRESULT)0x80004001u)
#define E_POINTER                            ((HRESULT)0x80004003u)
#define E_FAIL                               ((HRESULT)0x80004005u)
#define E_OUTOFMEMORY                        ((HRESULT)0x8007000Eu)
#define E_INVALIDARG                         ((HRESULT)0x80070057u)

#define WBEM_S_NO_ERROR                      ((HRESULT)0x00000000)
#define WBEM_S_FALSE                         ((HRESULT)0x00000001)
#define WBEM_S_ALREADY_EXISTS                ((HRESULT)0x00040001u)
#define WBEM_S_RESET_TO_DEFAULT              ((HRESULT)0x00040002u)
#define WBEM_S_DIFFERENT                     ((HRESULT)0x00040003u)

#define WBEM_E_FAILED                        ((HRESULT)0x80041001u)
#define WBEM_E_NOT_FOUND                     ((HRESULT)0x80041002u)
#define WBEM_E_TYPE_MISMATCH                 ((HRESULT)0x80041005u)
#define WBEM_E_OUT_OF_MEMORY                 ((HRESULT)0x80041006u)
#define WBEM_E_INVALID_PARAMETER             ((HRESULT)0x80041008u)
#define WBEM_E_NOT_AVAILABLE                 ((HRESULT)0x80041009u)
#define WBEM_E_NOT_SUPPORTED                 ((HRESULT)0x8004100Cu)
#define WBEM_E_INVALID_NAMESPACE             ((HRESULT)0x8004100Eu)
#define WBEM_E_INVALID_OBJECT                ((HRESULT)0x8004100Fu)
#define WBEM_E_INVALID_CLASS                 ((HRESULT)0x80041010u)
#define WBEM_E_INVALID_OPERATION             ((HRESULT)0x80041016u)
#define WBEM_E_CANNOT_BE_KEY                 ((HRESULT)0x80041020u)
#define WBEM_E_INVALID_SYNTAX                ((HRESULT)0x80041021u)
#define WBEM_E_VALUE_OUT_OF_RANGE            ((HRESULT)0x8004102Bu)
#define WBEM_E_INVALID_PROPERTY              ((HRESULT)0x80041031u)
#define WBEM_E_INVALID_OBJECT_PATH           ((HRESULT)0x8004103Au)
#define WBEM_E_BUFFER_TOO_SMALL              ((HRESULT)0x8004103Cu)
#define WBEM_E_INVALID_DUPLICATE_PARAMETER   ((HRESULT)0x80041041u)
#define WBEM_E_NO_KEY                        ((HRESULT)0x80041055u)

/* ---- WBEM_PATH_CREATE_FLAG_ENUM (wmiutils.h) ---- */

#define WBEMPATH_CREATE_ACCEPT_RELATIVE      0x1u
#define WBEMPATH_CREATE_ACCEPT_ABSOLUTE      0x2u
#define WBEMPATH_CREATE_ACCEPT_ALL           0x4u
#define WBEMPATH_TREAT_SINGLE_IDENT_AS_NS    0x8u

/* ---- WBEM_PATH_STATUS_FLAG (wmiutils.h) ---- */

#define WBEMPATH_INFO_ANON_LOCAL_MACHINE     0x1u
#define WBEMPATH_INFO_HAS_MACHINE_NAME       0x2u
#define WBEMPATH_INFO_IS_CLASS_REF           0x4u
#define WBEMPATH_INFO_IS_INST_REF            0x8u
#define WBEMPATH_INFO_HAS_SUBSCOPES          0x10u
#define WBEMPATH_INFO_IS_COMPOUND            0x20u
#define WBEMPATH_INFO_HAS_V2_REF_PATHS       0x40u
#define WBEMPATH_INFO_HAS_IMPLIED_KEY        0x80u
#define WBEMPATH_INFO_CONTAINS_SINGLETON     0x100u
#define WBEMPATH_INFO_V1_COMPLIANT           0x200u
#define WBEMPATH_INFO_V2_COMPLIANT           0x400u
#define WBEMPATH_INFO_CIM_COMPLIANT          0x800u
#define WBEMPATH_INFO_IS_SINGLETON           0x1000u
#define WBEMPATH_INFO_IS_PARENT              0x2000u
#define WBEMPATH_INFO_SERVER_NAMESPACE_ONLY  0x4000u
#define WBEMPATH_INFO_NATIVE_PATH            0x8000u
#define WBEMPATH_INFO_WMI_PATH               0x10000u
#define WBEMPATH_INFO_PATH_HAD_SERVER        0x20000u

/* ---- WBEM_GET_TEXT_FLAGS (wmiutils.h) ---- */

#define WBEMPATH_COMPRESSED                  0x1u
#define WBEMPATH_GET_RELATIVE_ONLY           0x2u
#define WBEMPATH_GET_SERVER_TOO              0x4u
#define WBEMPATH_GET_SERVER_AND_NAMESPACE_ONLY 0x8u
#define WBEMPATH_GET_NAMESPACE_ONLY          0x10u
#define WBEMPATH_GET_ORIGINAL                0x20u

/* ---- WBEM_GET_KEY_FLAGS (wmiutils.h) ---- */

#define WBEMPATH_TEXT                        0x1u
#define WBEMPATH_QUOTEDTEXT                  0x2u

/* ---- WBEM_STATUS_TYPE (wbemcli.h) ---- */

#define WBEM_STATUS_COMPLETE                 0u
#define WBEM_STATUS_REQUIREMENTS             1u
#define WBEM_STATUS_PROGRESS                 2u
#define WBEM_STATUS_LOGGING_INFORMATION      0x100u

/* ---- CIMTYPE_ENUMERATION (wbemcli.h) ---- */

#define CIM_ILLEGAL                          0xFFFu
#define CIM_EMPTY                            0u
#define CIM_SINT16                           2u
#define CIM_SINT32                           3u
#define CIM_REAL32                           4u
#define CIM_REAL64                           5u
#define CIM_STRING                           8u
#define CIM_BOOLEAN                          11u
#define CIM_OBJECT                           13u
#define CIM_SINT8                            16u
#define CIM_UINT8                            17u
#define CIM_UINT16                           18u
#define CIM_UINT32                           19u
#define CIM_SINT64                           20u
#define CIM_UINT64                           21u
#define CIM_DATETIME                         101u
#define CIM_REFERENCE                        102u
#define CIM_CHAR16                           103u
#define CIM_FLAG_ARRAY                       0x2000u

/* ---- Static pool capacities ---- */

#define WMI_MAX_PATHS                        16u
#define WMI_MAX_OBJECTS                      16u
#define WMI_MAX_NS_PARTS                     16u
#define WMI_MAX_KEYS                         16u
#define WMI_MAX_PROPS                        32u
#define WMI_MAX_NAME_LEN                     128u
#define WMI_MAX_VALUE_LEN                    512u
#define WMI_MAX_PATH_LEN                     1024u
#define WMI_SCRATCH_SIZE                     8192u

/* ---- Internal data structures ---- */

typedef struct {
    BOOL      Used;
    BOOL      IsImplied;
    char      Name[WMI_MAX_NAME_LEN];
    DWORD     CimType;
    char      Text[WMI_MAX_VALUE_LEN];
    ULONGLONG UIntVal;
    LONGLONG  SIntVal;
    BOOL      BoolVal;
} WmiKeyEntry;

typedef struct {
    BOOL        Used;
    ULONG       RefCount;
    DWORD       StatusFlags;
    BOOL        IsSingleton;
    BOOL        IsRelative;
    char        Original[WMI_MAX_PATH_LEN];
    char        Server[WMI_MAX_NAME_LEN];
    DWORD       NsCount;
    char        NsParts[WMI_MAX_NS_PARTS][WMI_MAX_NAME_LEN];
    char        ClassName[WMI_MAX_NAME_LEN];
    DWORD       KeyCount;
    WmiKeyEntry Keys[WMI_MAX_KEYS];
} WbemPathObj;

typedef struct {
    BOOL      Used;
    BOOL      IsKey;
    char      Name[WMI_MAX_NAME_LEN];
    DWORD     CimType;
    char      Text[WMI_MAX_VALUE_LEN];
    ULONGLONG UIntVal;
    LONGLONG  SIntVal;
    BOOL      BoolVal;
} WmiPropEntry;

typedef struct {
    BOOL         Used;
    ULONG        RefCount;
    char         Server[WMI_MAX_NAME_LEN];
    char         Namespace[WMI_MAX_PATH_LEN];
    char         ClassName[WMI_MAX_NAME_LEN];
    DWORD        PropCount;
    WmiPropEntry Props[WMI_MAX_PROPS];
} WbemClassObj;

static WbemPathObj  g_paths[WMI_MAX_PATHS];
static WbemClassObj g_objects[WMI_MAX_OBJECTS];
static BYTE         g_scratch[WMI_SCRATCH_SIZE];
static HRESULT      g_last_error = WBEM_S_NO_ERROR;

/* ---- Minimal freestanding string and memory helpers ---- */

INTERNAL void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n--) *p++ = 0u;
}

INTERNAL void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) *d++ = *s++;
}

INTERNAL BYTE ascii_lower(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') return (BYTE)(c + 32u);
    return c;
}

INTERNAL BOOL is_space_b(BYTE c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n');
}

INTERNAL BOOL is_alpha_b(BYTE c) {
    return ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'));
}

INTERNAL BOOL is_digit_b(BYTE c) {
    return (c >= '0' && c <= '9');
}

INTERNAL BOOL is_hexdigit_b(BYTE c) {
    return is_digit_b(c) || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
}

INTERNAL DWORD hex_val_b(BYTE c) {
    if (c >= '0' && c <= '9') return (DWORD)(c - '0');
    if (c >= 'a' && c <= 'f') return (DWORD)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (DWORD)(c - 'A' + 10);
    return 0u;
}

INTERNAL BOOL is_ident_start_b(BYTE c) {
    return is_alpha_b(c) || c == '_';
}

INTERNAL BOOL is_ident_char_b(BYTE c) {
    return is_alpha_b(c) || is_digit_b(c) || c == '_';
}

INTERNAL BOOL is_server_char_b(BYTE c) {
    return is_alpha_b(c) || is_digit_b(c) ||
           c == '-' || c == '.' || c == '_' || c == ':' || c == '[' || c == ']';
}

INTERNAL BOOL is_ns_sep_b(BYTE c) {
    return c == '\\' || c == '/';
}

INTERNAL size_t c_strlen(const char *s) {
    size_t n = 0u;
    if (!s) return 0u;
    while (s[n] != '\0') n++;
    return n;
}

INTERNAL size_t w_strlen(const WCHAR *s) {
    size_t n = 0u;
    if (!s) return 0u;
    while (s[n] != 0u) n++;
    return n;
}

INTERNAL BOOL c_eq_nocase(const char *a, const char *b) {
    if (!a || !b) return FALSE;
    while (*a && *b) {
        if (ascii_lower((BYTE)*a) != ascii_lower((BYTE)*b)) return FALSE;
        a++;
        b++;
    }
    return (*a == '\0' && *b == '\0');
}

INTERNAL BOOL c_eq_nocase_n(const char *a, const char *b, size_t n) {
    size_t i;
    if (!a || !b) return FALSE;
    for (i = 0u; i < n; i++) {
        if (ascii_lower((BYTE)a[i]) != ascii_lower((BYTE)b[i])) return FALSE;
    }
    return TRUE;
}

INTERNAL HRESULT copy_str(char *dst, size_t cap, const char *src, size_t len) {
    if (!dst || cap == 0u) return WBEM_E_INVALID_PARAMETER;
    if (len + 1u > cap) return WBEM_E_BUFFER_TOO_SMALL;
    if (len > 0u && src) mem_copy(dst, src, len);
    dst[len] = '\0';
    return WBEM_S_NO_ERROR;
}

INTERNAL HRESULT w_to_a(const WCHAR *src, char *dst, size_t cap) {
    size_t i = 0u;
    if (!src || !dst || cap == 0u) return WBEM_E_INVALID_PARAMETER;
    while (src[i] != 0u) {
        if (i + 1u >= cap) return WBEM_E_BUFFER_TOO_SMALL;
        WCHAR wc = src[i];
        if (wc > 0x7Fu) return WBEM_E_INVALID_OBJECT_PATH;
        dst[i] = (char)(BYTE)wc;
        i++;
    }
    dst[i] = '\0';
    return WBEM_S_NO_ERROR;
}

INTERNAL HRESULT a_to_w(const char *src, WCHAR *dst, DWORD *puBufLen) {
    size_t len;
    size_t i;
    if (!puBufLen) return WBEM_E_INVALID_PARAMETER;
    len = c_strlen(src);
    if (!dst || *puBufLen < (DWORD)(len + 1u)) {
        *puBufLen = (DWORD)(len + 1u);
        return WBEM_E_BUFFER_TOO_SMALL;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = (WCHAR)(BYTE)src[i];
    }
    dst[len] = 0u;
    *puBufLen = (DWORD)(len + 1u);
    return WBEM_S_NO_ERROR;
}

INTERNAL HRESULT a_to_a_buf(const char *src, char *dst, DWORD *puBufLen) {
    size_t len;
    if (!puBufLen) return WBEM_E_INVALID_PARAMETER;
    len = c_strlen(src);
    if (!dst || *puBufLen < (DWORD)(len + 1u)) {
        *puBufLen = (DWORD)(len + 1u);
        return WBEM_E_BUFFER_TOO_SMALL;
    }
    if (len > 0u) mem_copy(dst, src, len);
    dst[len] = '\0';
    *puBufLen = (DWORD)(len + 1u);
    return WBEM_S_NO_ERROR;
}

typedef struct {
    char  *buf;
    size_t cap;
    size_t len;
    BOOL   overflow;
} StrBuilder;

INTERNAL void sb_init(StrBuilder *sb, char *buf, size_t cap) {
    sb->buf = buf;
    sb->cap = cap;
    sb->len = 0u;
    sb->overflow = FALSE;
    if (buf && cap > 0u) buf[0] = '\0';
}

INTERNAL void sb_putc(StrBuilder *sb, char c) {
    if (sb->len + 1u >= sb->cap) {
        sb->overflow = TRUE;
        return;
    }
    sb->buf[sb->len++] = c;
    sb->buf[sb->len] = '\0';
}

INTERNAL void sb_puts(StrBuilder *sb, const char *s) {
    if (!s) return;
    while (*s) sb_putc(sb, *s++);
}

INTERNAL void sb_put_quoted(StrBuilder *sb, const char *s) {
    sb_putc(sb, '"');
    if (s) {
        while (*s) {
            char c = *s++;
            if (c == '"' || c == '\\') {
                sb_putc(sb, '\\');
                sb_putc(sb, c);
            } else if (c == '\n') {
                sb_putc(sb, '\\');
                sb_putc(sb, 'n');
            } else if (c == '\r') {
                sb_putc(sb, '\\');
                sb_putc(sb, 'r');
            } else if (c == '\t') {
                sb_putc(sb, '\\');
                sb_putc(sb, 't');
            } else {
                sb_putc(sb, c);
            }
        }
    }
    sb_putc(sb, '"');
}

INTERNAL void sb_put_u64(StrBuilder *sb, ULONGLONG v) {
    char tmp[32];
    size_t n = 0u;
    if (v == 0u) {
        sb_putc(sb, '0');
        return;
    }
    while (v > 0u && n < sizeof(tmp)) {
        tmp[n++] = (char)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0u) sb_putc(sb, tmp[--n]);
}

INTERNAL void sb_put_i64(StrBuilder *sb, LONGLONG v) {
    if (v < 0) {
        sb_putc(sb, '-');
        /* Avoid UB on INT64_MIN. */
        ULONGLONG uv = (ULONGLONG)(-(v + 1)) + 1u;
        sb_put_u64(sb, uv);
    } else {
        sb_put_u64(sb, (ULONGLONG)v);
    }
}

INTERNAL void set_err(HRESULT hr) {
    g_last_error = hr;
}

INTERNAL WbemPathObj *get_path_obj(DWORD h) {
    if (h == 0u || h > WMI_MAX_PATHS) return NULL;
    if (!g_paths[h - 1u].Used) return NULL;
    return &g_paths[h - 1u];
}

INTERNAL WbemClassObj *get_class_obj(DWORD h) {
    if (h == 0u || h > WMI_MAX_OBJECTS) return NULL;
    if (!g_objects[h - 1u].Used) return NULL;
    return &g_objects[h - 1u];
}

INTERNAL void path_clear_fields(WbemPathObj *p) {
    ULONG ref = p->RefCount;
    mem_zero(p, sizeof(*p));
    p->Used = TRUE;
    p->RefCount = ref;
}

INTERNAL void path_recompute_flags(WbemPathObj *p) {
    DWORD flags = 0u;
    BOOL has_server = (p->Server[0] != '\0');
    BOOL has_ns = (p->NsCount > 0u);
    BOOL has_class = (p->ClassName[0] != '\0');
    DWORD i;

    if (has_server) {
        flags |= WBEMPATH_INFO_PATH_HAD_SERVER;
        if (p->Server[0] == '.' && p->Server[1] == '\0') {
            flags |= WBEMPATH_INFO_ANON_LOCAL_MACHINE;
        } else {
            flags |= WBEMPATH_INFO_HAS_MACHINE_NAME;
        }
    }

    if (has_ns && !has_class) {
        flags |= WBEMPATH_INFO_SERVER_NAMESPACE_ONLY;
    }

    if (has_class) {
        if (p->IsSingleton) {
            flags |= WBEMPATH_INFO_IS_SINGLETON |
                     WBEMPATH_INFO_CONTAINS_SINGLETON |
                     WBEMPATH_INFO_IS_INST_REF;
        } else if (p->KeyCount > 0u) {
            flags |= WBEMPATH_INFO_IS_INST_REF;
            if (p->KeyCount > 1u) {
                flags |= WBEMPATH_INFO_IS_COMPOUND;
            }
            for (i = 0u; i < p->KeyCount; i++) {
                if (p->Keys[i].IsImplied) {
                    flags |= WBEMPATH_INFO_HAS_IMPLIED_KEY;
                }
            }
        } else {
            flags |= WBEMPATH_INFO_IS_CLASS_REF;
        }
    }

    /* Compliance classification */
    flags |= WBEMPATH_INFO_V1_COMPLIANT |
             WBEMPATH_INFO_V2_COMPLIANT |
             WBEMPATH_INFO_WMI_PATH |
             WBEMPATH_INFO_NATIVE_PATH;
    if (has_class) {
        flags |= WBEMPATH_INFO_CIM_COMPLIANT;
    }

    p->StatusFlags = flags;
}

INTERNAL BOOL is_valid_ident(const char *s, size_t len) {
    size_t i;
    if (!s || len == 0u || len >= WMI_MAX_NAME_LEN) return FALSE;
    if (!is_ident_start_b((BYTE)s[0])) return FALSE;
    for (i = 1u; i < len; i++) {
        if (!is_ident_char_b((BYTE)s[i])) return FALSE;
    }
    return TRUE;
}

INTERNAL BOOL is_valid_server(const char *s, size_t len) {
    size_t i;
    if (!s || len == 0u || len >= WMI_MAX_NAME_LEN) return FALSE;
    if (len == 1u && s[0] == '.') return TRUE;
    for (i = 0u; i < len; i++) {
        if (!is_server_char_b((BYTE)s[i])) return FALSE;
    }
    return TRUE;
}

INTERNAL BOOL path_has_key_nocase(const WbemPathObj *p, const char *name) {
    DWORD i;
    for (i = 0u; i < p->KeyCount; i++) {
        if (c_eq_nocase(p->Keys[i].Name, name)) return TRUE;
    }
    return FALSE;
}

INTERNAL HRESULT parse_quoted_value(
    const char **pp,
    char quote,
    char *out_buf,
    size_t out_cap,
    size_t *out_len
) {
    const char *s = *pp;
    size_t n = 0u;
    if (*s != quote) return WBEM_E_INVALID_SYNTAX;
    s++;
    while (*s != '\0' && *s != quote) {
        char c = *s++;
        if (c == '\\') {
            char esc = *s++;
            if (esc == '\0') return WBEM_E_INVALID_OBJECT_PATH;
            if (esc == 'n') c = '\n';
            else if (esc == 'r') c = '\r';
            else if (esc == 't') c = '\t';
            else if (esc == '\\') c = '\\';
            else if (esc == '"') c = '"';
            else if (esc == '\'') c = '\'';
            else c = esc;
        }
        if (n + 1u >= out_cap) return WBEM_E_BUFFER_TOO_SMALL;
        out_buf[n++] = c;
    }
    if (*s != quote) return WBEM_E_INVALID_OBJECT_PATH;
    s++;
    out_buf[n] = '\0';
    *out_len = n;
    *pp = s;
    return WBEM_S_NO_ERROR;
}

INTERNAL HRESULT parse_scalar_key_value(
    const char **pp,
    WmiKeyEntry *k
) {
    const char *s = *pp;
    while (is_space_b((BYTE)*s)) s++;

    if (*s == '"') {
        size_t len = 0u;
        HRESULT hr = parse_quoted_value(&s, '"', k->Text, sizeof(k->Text), &len);
        if (hr != WBEM_S_NO_ERROR) return hr;
        k->CimType = CIM_STRING;
        *pp = s;
        return WBEM_S_NO_ERROR;
    }

    if (*s == '\'') {
        size_t len = 0u;
        HRESULT hr = parse_quoted_value(&s, '\'', k->Text, sizeof(k->Text), &len);
        if (hr != WBEM_S_NO_ERROR) return hr;
        k->CimType = (len == 1u) ? CIM_CHAR16 : CIM_STRING;
        if (len == 1u) k->UIntVal = (ULONGLONG)(BYTE)k->Text[0];
        *pp = s;
        return WBEM_S_NO_ERROR;
    }

    /* Read unquoted token up to ',' or whitespace or end. */
    const char *start = s;
    while (*s != '\0' && *s != ',' && !is_space_b((BYTE)*s)) {
        s++;
    }
    size_t tok_len = (size_t)(s - start);
    if (tok_len == 0u) return WBEM_E_INVALID_OBJECT_PATH;

    if (tok_len == 4u && c_eq_nocase_n(start, "true", 4u)) {
        k->CimType = CIM_BOOLEAN;
        k->BoolVal = TRUE;
        k->UIntVal = 1u;
        k->SIntVal = 1;
        copy_str(k->Text, sizeof(k->Text), "TRUE", 4u);
        *pp = s;
        return WBEM_S_NO_ERROR;
    }
    if (tok_len == 5u && c_eq_nocase_n(start, "false", 5u)) {
        k->CimType = CIM_BOOLEAN;
        k->BoolVal = FALSE;
        k->UIntVal = 0u;
        k->SIntVal = 0;
        copy_str(k->Text, sizeof(k->Text), "FALSE", 5u);
        *pp = s;
        return WBEM_S_NO_ERROR;
    }

    /* Parse integer (optional +/-, optional 0x/0X hex prefix). */
    BOOL neg = FALSE;
    size_t idx = 0u;
    if (start[idx] == '-') {
        neg = TRUE;
        idx++;
    } else if (start[idx] == '+') {
        idx++;
    }
    if (idx >= tok_len) return WBEM_E_INVALID_OBJECT_PATH;

    BOOL is_hex = FALSE;
    if (idx + 2u <= tok_len && start[idx] == '0' &&
        (start[idx + 1u] == 'x' || start[idx + 1u] == 'X')) {
        is_hex = TRUE;
        idx += 2u;
        if (idx >= tok_len) return WBEM_E_INVALID_OBJECT_PATH;
    }

    ULONGLONG mag = 0u;
    for (; idx < tok_len; idx++) {
        BYTE c = (BYTE)start[idx];
        DWORD d;
        if (is_hex) {
            if (!is_hexdigit_b(c)) return WBEM_E_INVALID_OBJECT_PATH;
            d = hex_val_b(c);
            if (mag > (0xFFFFFFFFFFFFFFFFULL >> 4)) return WBEM_E_VALUE_OUT_OF_RANGE;
            mag = (mag << 4) | (ULONGLONG)d;
        } else {
            if (!is_digit_b(c)) return WBEM_E_INVALID_OBJECT_PATH;
            d = (DWORD)(c - '0');
            if (mag > (0xFFFFFFFFFFFFFFFFULL - (ULONGLONG)d) / 10u) {
                return WBEM_E_VALUE_OUT_OF_RANGE;
            }
            mag = mag * 10u + (ULONGLONG)d;
        }
    }

    if (neg) {
        if (mag > 0x8000000000000000ULL) return WBEM_E_VALUE_OUT_OF_RANGE;
        k->SIntVal = (mag == 0x8000000000000000ULL)
            ? ((LONGLONG)(-9223372036854775807LL - 1LL))
            : (-(LONGLONG)mag);
        k->UIntVal = mag;
        k->CimType = (k->SIntVal >= -2147483648LL && k->SIntVal <= 2147483647LL)
            ? CIM_SINT32 : CIM_SINT64;
    } else {
        k->UIntVal = mag;
        k->SIntVal = (LONGLONG)mag;
        k->CimType = (mag <= 0xFFFFFFFFULL) ? CIM_UINT32 : CIM_UINT64;
    }

    {
        HRESULT hr = copy_str(k->Text, sizeof(k->Text), start, tok_len);
        if (hr != WBEM_S_NO_ERROR) return hr;
    }

    *pp = s;
    return WBEM_S_NO_ERROR;
}

INTERNAL HRESULT parse_object_path_internal(
    WbemPathObj *p,
    ULONG uMode,
    const char *raw
) {
    const char *s;
    size_t raw_len;
    BOOL accept_abs;
    BOOL accept_rel;
    BOOL single_as_ns;
    BOOL has_server = FALSE;
    const char *colon;
    const char *dot;
    const char *eq;
    HRESULT hr;

    if (!p || !raw) return WBEM_E_INVALID_PARAMETER;

    /* Trim leading/trailing ASCII whitespace. */
    while (is_space_b((BYTE)*raw)) raw++;
    raw_len = c_strlen(raw);
    while (raw_len > 0u && is_space_b((BYTE)raw[raw_len - 1u])) raw_len--;

    if (raw_len == 0u) return WBEM_E_INVALID_OBJECT_PATH;
    if (raw_len >= WMI_MAX_PATH_LEN) return WBEM_E_BUFFER_TOO_SMALL;

    if (uMode == 0u) uMode = WBEMPATH_CREATE_ACCEPT_ALL;
    accept_abs = ((uMode & WBEMPATH_CREATE_ACCEPT_ABSOLUTE) != 0u) ||
                 ((uMode & WBEMPATH_CREATE_ACCEPT_ALL) != 0u);
    accept_rel = ((uMode & WBEMPATH_CREATE_ACCEPT_RELATIVE) != 0u) ||
                 ((uMode & WBEMPATH_CREATE_ACCEPT_ALL) != 0u);
    single_as_ns = ((uMode & WBEMPATH_TREAT_SINGLE_IDENT_AS_NS) != 0u);

    path_clear_fields(p);
    copy_str(p->Original, sizeof(p->Original), raw, raw_len);

    s = p->Original;

    /* 1. Optional \\server\ or //server/ prefix */
    if (is_ns_sep_b((BYTE)s[0]) && is_ns_sep_b((BYTE)s[1])) {
        const char *srv_start;
        size_t srv_len;
        if (!accept_abs) return WBEM_E_INVALID_OBJECT_PATH;
        has_server = TRUE;
        s += 2;
        srv_start = s;
        while (*s != '\0' && !is_ns_sep_b((BYTE)*s) && *s != ':') s++;
        srv_len = (size_t)(s - srv_start);
        if (!is_valid_server(srv_start, srv_len)) {
            return WBEM_E_INVALID_OBJECT_PATH;
        }
        hr = copy_str(p->Server, sizeof(p->Server), srv_start, srv_len);
        if (hr != WBEM_S_NO_ERROR) return hr;
        if (*s == '\0') {
            /* Server-only path like \\server */
            p->IsRelative = FALSE;
            path_recompute_flags(p);
            return WBEM_S_NO_ERROR;
        }
        if (is_ns_sep_b((BYTE)*s)) {
            s++;
        }
    } else {
        if (!accept_rel && !single_as_ns) {
            return WBEM_E_INVALID_OBJECT_PATH;
        }
        p->IsRelative = TRUE;
    }

    /* 2. Locate first ':' outside quotes to separate namespace from class/keys. */
    colon = NULL;
    {
        const char *scan = s;
        BOOL in_dq = FALSE;
        BOOL in_sq = FALSE;
        while (*scan != '\0') {
            if (*scan == '\\' && (in_dq || in_sq)) {
                scan++;
                if (*scan != '\0') scan++;
                continue;
            }
            if (*scan == '"' && !in_sq) in_dq = !in_dq;
            else if (*scan == '\'' && !in_dq) in_sq = !in_sq;
            else if (*scan == '=' && !in_dq && !in_sq) break;
            else if (*scan == '.' && !in_dq && !in_sq) break;
            else if (*scan == ':' && !in_dq && !in_sq) {
                colon = scan;
                break;
            }
            scan++;
        }
    }

    /* If we have a namespace section (before ':', or server-prefixed path, or single_as_ns,
     * or contains a backslash/slash before any '=' or '.'): parse namespace parts. */
    if (colon != NULL) {
        const char *ns_p = s;
        if (ns_p == colon) return WBEM_E_INVALID_NAMESPACE;
        while (ns_p < colon) {
            const char *seg_start = ns_p;
            size_t seg_len;
            while (ns_p < colon && !is_ns_sep_b((BYTE)*ns_p)) ns_p++;
            seg_len = (size_t)(ns_p - seg_start);
            if (!is_valid_ident(seg_start, seg_len)) {
                return WBEM_E_INVALID_NAMESPACE;
            }
            if (p->NsCount >= WMI_MAX_NS_PARTS) return WBEM_E_INVALID_NAMESPACE;
            hr = copy_str(p->NsParts[p->NsCount], WMI_MAX_NAME_LEN, seg_start, seg_len);
            if (hr != WBEM_S_NO_ERROR) return hr;
            p->NsCount++;
            if (ns_p < colon && is_ns_sep_b((BYTE)*ns_p)) {
                ns_p++;
                if (ns_p == colon) return WBEM_E_INVALID_NAMESPACE;
            }
        }
        s = colon + 1;
        if (*s == '\0') {
            /* Trailing colon with no class name is invalid. */
            return WBEM_E_INVALID_OBJECT_PATH;
        }
    } else {
        /* No colon: check if this is namespace-only. */
        BOOL has_sep = FALSE;
        BOOL has_key_delim = FALSE;
        const char *scan = s;
        while (*scan != '\0') {
            if (is_ns_sep_b((BYTE)*scan)) has_sep = TRUE;
            if (*scan == '.' || *scan == '=') has_key_delim = TRUE;
            scan++;
        }
        if (has_server || single_as_ns || (has_sep && !has_key_delim)) {
            const char *ns_p = s;
            while (*ns_p != '\0') {
                const char *seg_start = ns_p;
                size_t seg_len;
                while (*ns_p != '\0' && !is_ns_sep_b((BYTE)*ns_p)) ns_p++;
                seg_len = (size_t)(ns_p - seg_start);
                if (!is_valid_ident(seg_start, seg_len)) {
                    return WBEM_E_INVALID_NAMESPACE;
                }
                if (p->NsCount >= WMI_MAX_NS_PARTS) return WBEM_E_INVALID_NAMESPACE;
                hr = copy_str(p->NsParts[p->NsCount], WMI_MAX_NAME_LEN, seg_start, seg_len);
                if (hr != WBEM_S_NO_ERROR) return hr;
                p->NsCount++;
                if (is_ns_sep_b((BYTE)*ns_p)) {
                    ns_p++;
                    if (*ns_p == '\0') break;
                }
            }
            path_recompute_flags(p);
            return WBEM_S_NO_ERROR;
        }
    }

    /* 3. Class name (up to '.', '=', or end of string) */
    dot = NULL;
    eq = NULL;
    {
        const char *cls_start = s;
        size_t cls_len;
        while (*s != '\0' && *s != '.' && *s != '=') s++;
        cls_len = (size_t)(s - cls_start);
        if (!is_valid_ident(cls_start, cls_len)) {
            return WBEM_E_INVALID_OBJECT_PATH;
        }
        hr = copy_str(p->ClassName, sizeof(p->ClassName), cls_start, cls_len);
        if (hr != WBEM_S_NO_ERROR) return hr;
        if (*s == '.') dot = s;
        else if (*s == '=') eq = s;
    }

    /* 4. Optional singleton ('@'), implied single key ('=...'), or key list ('.K1=V1,K2=V2') */
    if (eq != NULL) {
        s = eq + 1;
        while (is_space_b((BYTE)*s)) s++;
        if (*s == '@') {
            s++;
            while (is_space_b((BYTE)*s)) s++;
            if (*s != '\0') return WBEM_E_INVALID_OBJECT_PATH;
            p->IsSingleton = TRUE;
        } else {
            WmiKeyEntry *k = &p->Keys[0];
            mem_zero(k, sizeof(*k));
            k->Used = TRUE;
            k->IsImplied = TRUE;
            hr = parse_scalar_key_value(&s, k);
            if (hr != WBEM_S_NO_ERROR) return hr;
            while (is_space_b((BYTE)*s)) s++;
            if (*s != '\0') return WBEM_E_INVALID_OBJECT_PATH;
            p->KeyCount = 1u;
        }
    } else if (dot != NULL) {
        s = dot + 1;
        while (is_space_b((BYTE)*s)) s++;
        if (*s == '\0') return WBEM_E_INVALID_OBJECT_PATH;

        for (;;) {
            const char *kname_start;
            size_t kname_len;
            char kname[WMI_MAX_NAME_LEN];
            WmiKeyEntry *k;

            while (is_space_b((BYTE)*s)) s++;
            kname_start = s;
            while (*s != '\0' && *s != '=' && !is_space_b((BYTE)*s)) s++;
            kname_len = (size_t)(s - kname_start);
            if (!is_valid_ident(kname_start, kname_len)) {
                return WBEM_E_INVALID_OBJECT_PATH;
            }
            hr = copy_str(kname, sizeof(kname), kname_start, kname_len);
            if (hr != WBEM_S_NO_ERROR) return hr;

            while (is_space_b((BYTE)*s)) s++;
            if (*s != '=') return WBEM_E_INVALID_OBJECT_PATH;
            s++;
            while (is_space_b((BYTE)*s)) s++;

            if (path_has_key_nocase(p, kname)) {
                return WBEM_E_INVALID_DUPLICATE_PARAMETER;
            }
            if (p->KeyCount >= WMI_MAX_KEYS) {
                return WBEM_E_OUT_OF_MEMORY;
            }

            k = &p->Keys[p->KeyCount];
            mem_zero(k, sizeof(*k));
            k->Used = TRUE;
            k->IsImplied = FALSE;
            copy_str(k->Name, sizeof(k->Name), kname, kname_len);

            hr = parse_scalar_key_value(&s, k);
            if (hr != WBEM_S_NO_ERROR) return hr;
            p->KeyCount++;

            while (is_space_b((BYTE)*s)) s++;
            if (*s == '\0') break;
            if (*s != ',') return WBEM_E_INVALID_OBJECT_PATH;
            s++;
            while (is_space_b((BYTE)*s)) s++;
            if (*s == '\0') return WBEM_E_INVALID_OBJECT_PATH;
        }
    }

    path_recompute_flags(p);
    return WBEM_S_NO_ERROR;
}

INTERNAL void format_key_value(StrBuilder *sb, const WmiKeyEntry *k, BOOL quoted_strings) {
    if (k->CimType == CIM_STRING) {
        if (quoted_strings) sb_put_quoted(sb, k->Text);
        else sb_puts(sb, k->Text);
    } else if (k->CimType == CIM_CHAR16) {
        if (quoted_strings) {
            sb_putc(sb, '\'');
            if (k->Text[0] == '\'' || k->Text[0] == '\\') sb_putc(sb, '\\');
            if (k->Text[0] != '\0') sb_putc(sb, k->Text[0]);
            sb_putc(sb, '\'');
        } else {
            sb_puts(sb, k->Text);
        }
    } else if (k->CimType == CIM_BOOLEAN) {
        sb_puts(sb, k->BoolVal ? "TRUE" : "FALSE");
    } else if (k->CimType == CIM_SINT8 || k->CimType == CIM_SINT16 ||
               k->CimType == CIM_SINT32 || k->CimType == CIM_SINT64) {
        sb_put_i64(sb, k->SIntVal);
    } else if (k->CimType == CIM_UINT8 || k->CimType == CIM_UINT16 ||
               k->CimType == CIM_UINT32 || k->CimType == CIM_UINT64) {
        sb_put_u64(sb, k->UIntVal);
    } else {
        sb_puts(sb, k->Text);
    }
}

INTERNAL HRESULT format_path_text(
    const WbemPathObj *p,
    LONG lFlags,
    char *out_buf,
    size_t out_cap
) {
    StrBuilder sb;
    DWORD i;
    BOOL include_server = FALSE;
    BOOL include_ns = FALSE;
    BOOL include_class = FALSE;
    DWORD flags = (DWORD)lFlags;

    if (!p || !out_buf || out_cap == 0u) return WBEM_E_INVALID_PARAMETER;

    if ((flags & WBEMPATH_GET_ORIGINAL) != 0u) {
        return copy_str(out_buf, out_cap, p->Original, c_strlen(p->Original));
    }

    sb_init(&sb, out_buf, out_cap);

    if ((flags & WBEMPATH_GET_NAMESPACE_ONLY) != 0u) {
        include_ns = TRUE;
    } else if ((flags & WBEMPATH_GET_SERVER_AND_NAMESPACE_ONLY) != 0u) {
        include_server = TRUE;
        include_ns = TRUE;
    } else if ((flags & WBEMPATH_GET_RELATIVE_ONLY) != 0u) {
        include_class = TRUE;
    } else {
        include_server = ((flags & WBEMPATH_GET_SERVER_TOO) != 0u) || (p->Server[0] != '\0');
        include_ns = (p->NsCount > 0u);
        include_class = (p->ClassName[0] != '\0');
    }

    if (include_server) {
        sb_puts(&sb, "\\\\");
        sb_puts(&sb, (p->Server[0] != '\0') ? p->Server : ".");
        if (include_ns && p->NsCount > 0u) {
            sb_putc(&sb, '\\');
        }
    }

    if (include_ns) {
        for (i = 0u; i < p->NsCount; i++) {
            if (i > 0u) sb_putc(&sb, '\\');
            sb_puts(&sb, p->NsParts[i]);
        }
    }

    if (include_class && p->ClassName[0] != '\0') {
        if (include_ns && p->NsCount > 0u) {
            sb_putc(&sb, ':');
        }
        sb_puts(&sb, p->ClassName);

        if (p->IsSingleton) {
            sb_puts(&sb, "=@");
        } else if (p->KeyCount == 1u && p->Keys[0].IsImplied) {
            sb_putc(&sb, '=');
            format_key_value(&sb, &p->Keys[0], TRUE);
        } else if (p->KeyCount > 0u) {
            sb_putc(&sb, '.');
            for (i = 0u; i < p->KeyCount; i++) {
                if (i > 0u) sb_putc(&sb, ',');
                sb_puts(&sb, p->Keys[i].Name);
                sb_putc(&sb, '=');
                format_key_value(&sb, &p->Keys[i], TRUE);
            }
        }
    }

    if (sb.overflow) return WBEM_E_BUFFER_TOO_SMALL;
    return WBEM_S_NO_ERROR;
}

/* ---- Exported scratch memory and utility helpers ---- */

WASM_EXPORT void WmiUtils_Reset(void) {
    mem_zero(g_paths, sizeof(g_paths));
    mem_zero(g_objects, sizeof(g_objects));
    mem_zero(g_scratch, sizeof(g_scratch));
    g_last_error = WBEM_S_NO_ERROR;
}

WASM_EXPORT BYTE *WmiUtils_GetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT DWORD WmiUtils_GetScratchSize(void) {
    return WMI_SCRATCH_SIZE;
}

WASM_EXPORT HRESULT WmiUtils_GetLastError(void) {
    return g_last_error;
}

/* ---- IWbemPath lifecycle and parsing (ASCII + UTF-16LE) ---- */

WASM_EXPORT DWORD WbemPath_Create(void) {
    DWORD i;
    for (i = 0u; i < WMI_MAX_PATHS; i++) {
        if (!g_paths[i].Used) {
            mem_zero(&g_paths[i], sizeof(g_paths[i]));
            g_paths[i].Used = TRUE;
            g_paths[i].RefCount = 1u;
            set_err(WBEM_S_NO_ERROR);
            return i + 1u;
        }
    }
    set_err(WBEM_E_OUT_OF_MEMORY);
    return 0u;
}

WASM_EXPORT ULONG WbemPath_AddRef(DWORD hPath) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p) return 0u;
    p->RefCount++;
    return p->RefCount;
}

WASM_EXPORT ULONG WbemPath_Release(DWORD hPath) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p) return 0u;
    if (p->RefCount > 0u) p->RefCount--;
    if (p->RefCount == 0u) {
        mem_zero(p, sizeof(*p));
        return 0u;
    }
    return p->RefCount;
}

WASM_EXPORT HRESULT WbemPath_SetTextA(DWORD hPath, ULONG uMode, LPCSTR pszPath) {
    WbemPathObj *p = get_path_obj(hPath);
    HRESULT hr;
    if (!p) return WBEM_E_INVALID_PARAMETER;
    hr = parse_object_path_internal(p, uMode, pszPath);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_SetTextW(DWORD hPath, ULONG uMode, LPCWSTR pszPath) {
    char tmp[WMI_MAX_PATH_LEN];
    HRESULT hr;
    if (!pszPath) return WBEM_E_INVALID_PARAMETER;
    hr = w_to_a(pszPath, tmp, sizeof(tmp));
    if (hr != WBEM_S_NO_ERROR) {
        set_err(hr);
        return hr;
    }
    return WbemPath_SetTextA(hPath, uMode, tmp);
}

WASM_EXPORT HRESULT WbemPath_GetTextA(
    DWORD hPath,
    LONG lFlags,
    DWORD *puBuffLength,
    LPSTR pszText
) {
    WbemPathObj *p = get_path_obj(hPath);
    char tmp[WMI_MAX_PATH_LEN];
    HRESULT hr;
    if (!p || !puBuffLength) return WBEM_E_INVALID_PARAMETER;
    hr = format_path_text(p, lFlags, tmp, sizeof(tmp));
    if (hr != WBEM_S_NO_ERROR) {
        set_err(hr);
        return hr;
    }
    hr = a_to_a_buf(tmp, pszText, puBuffLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_GetTextW(
    DWORD hPath,
    LONG lFlags,
    DWORD *puBuffLength,
    LPWSTR pszText
) {
    WbemPathObj *p = get_path_obj(hPath);
    char tmp[WMI_MAX_PATH_LEN];
    HRESULT hr;
    if (!p || !puBuffLength) return WBEM_E_INVALID_PARAMETER;
    hr = format_path_text(p, lFlags, tmp, sizeof(tmp));
    if (hr != WBEM_S_NO_ERROR) {
        set_err(hr);
        return hr;
    }
    hr = a_to_w(tmp, pszText, puBuffLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_GetInfo(DWORD hPath, ULONG uRequestedInfo, ULONGLONG *puResponse) {
    WbemPathObj *p = get_path_obj(hPath);
    (void)uRequestedInfo;
    if (!p || !puResponse) return WBEM_E_INVALID_PARAMETER;
    *puResponse = (ULONGLONG)p->StatusFlags;
    set_err(WBEM_S_NO_ERROR);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT DWORD WbemPath_GetStatusFlags(DWORD hPath) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p) return 0u;
    return p->StatusFlags;
}

WASM_EXPORT HRESULT WbemPath_SetServerA(DWORD hPath, LPCSTR pszServer) {
    WbemPathObj *p = get_path_obj(hPath);
    size_t len;
    HRESULT hr;
    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (!pszServer || pszServer[0] == '\0') {
        p->Server[0] = '\0';
        path_recompute_flags(p);
        set_err(WBEM_S_NO_ERROR);
        return WBEM_S_NO_ERROR;
    }
    len = c_strlen(pszServer);
    if (!is_valid_server(pszServer, len)) {
        set_err(WBEM_E_INVALID_OBJECT_PATH);
        return WBEM_E_INVALID_OBJECT_PATH;
    }
    hr = copy_str(p->Server, sizeof(p->Server), pszServer, len);
    if (hr == WBEM_S_NO_ERROR) path_recompute_flags(p);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_GetServerA(DWORD hPath, DWORD *puNameBufLength, LPSTR pszName) {
    WbemPathObj *p = get_path_obj(hPath);
    HRESULT hr;
    if (!p || !puNameBufLength) return WBEM_E_INVALID_PARAMETER;
    hr = a_to_a_buf(p->Server, pszName, puNameBufLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_GetServerW(DWORD hPath, DWORD *puNameBufLength, LPWSTR pszName) {
    WbemPathObj *p = get_path_obj(hPath);
    HRESULT hr;
    if (!p || !puNameBufLength) return WBEM_E_INVALID_PARAMETER;
    hr = a_to_w(p->Server, pszName, puNameBufLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_IsLocalA(DWORD hPath, LPCSTR pszMachineName, BOOL *pbIsLocal) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p || !pbIsLocal) return WBEM_E_INVALID_PARAMETER;
    if (p->Server[0] == '\0' || (p->Server[0] == '.' && p->Server[1] == '\0')) {
        *pbIsLocal = TRUE;
        return WBEM_S_NO_ERROR;
    }
    if (c_eq_nocase(p->Server, "localhost") || c_eq_nocase(p->Server, "127.0.0.1")) {
        *pbIsLocal = TRUE;
        return WBEM_S_NO_ERROR;
    }
    if (pszMachineName && c_eq_nocase(p->Server, pszMachineName)) {
        *pbIsLocal = TRUE;
        return WBEM_S_NO_ERROR;
    }
    *pbIsLocal = FALSE;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPath_GetNamespaceCount(DWORD hPath, ULONG *puCount) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p || !puCount) return WBEM_E_INVALID_PARAMETER;
    *puCount = p->NsCount;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPath_SetNamespaceAtA(DWORD hPath, ULONG uIndex, LPCSTR pszName) {
    WbemPathObj *p = get_path_obj(hPath);
    size_t len;
    HRESULT hr;
    if (!p || !pszName) return WBEM_E_INVALID_PARAMETER;
    len = c_strlen(pszName);
    if (!is_valid_ident(pszName, len)) {
        set_err(WBEM_E_INVALID_NAMESPACE);
        return WBEM_E_INVALID_NAMESPACE;
    }
    if (uIndex > p->NsCount || uIndex >= WMI_MAX_NS_PARTS) {
        set_err(WBEM_E_INVALID_PARAMETER);
        return WBEM_E_INVALID_PARAMETER;
    }
    hr = copy_str(p->NsParts[uIndex], WMI_MAX_NAME_LEN, pszName, len);
    if (hr == WBEM_S_NO_ERROR) {
        if (uIndex == p->NsCount) p->NsCount++;
        path_recompute_flags(p);
    }
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_GetNamespaceAtA(
    DWORD hPath,
    ULONG uIndex,
    DWORD *puNameBufLength,
    LPSTR pszName
) {
    WbemPathObj *p = get_path_obj(hPath);
    HRESULT hr;
    if (!p || !puNameBufLength) return WBEM_E_INVALID_PARAMETER;
    if (uIndex >= p->NsCount) {
        set_err(WBEM_E_NOT_FOUND);
        return WBEM_E_NOT_FOUND;
    }
    hr = a_to_a_buf(p->NsParts[uIndex], pszName, puNameBufLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_GetNamespaceAtW(
    DWORD hPath,
    ULONG uIndex,
    DWORD *puNameBufLength,
    LPWSTR pszName
) {
    WbemPathObj *p = get_path_obj(hPath);
    HRESULT hr;
    if (!p || !puNameBufLength) return WBEM_E_INVALID_PARAMETER;
    if (uIndex >= p->NsCount) {
        set_err(WBEM_E_NOT_FOUND);
        return WBEM_E_NOT_FOUND;
    }
    hr = a_to_w(p->NsParts[uIndex], pszName, puNameBufLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_RemoveNamespaceAt(DWORD hPath, ULONG uIndex) {
    WbemPathObj *p = get_path_obj(hPath);
    ULONG i;
    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (uIndex >= p->NsCount) return WBEM_E_NOT_FOUND;
    for (i = uIndex; i + 1u < p->NsCount; i++) {
        mem_copy(p->NsParts[i], p->NsParts[i + 1u], WMI_MAX_NAME_LEN);
    }
    p->NsCount--;
    p->NsParts[p->NsCount][0] = '\0';
    path_recompute_flags(p);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPath_RemoveAllNamespaces(DWORD hPath) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p) return WBEM_E_INVALID_PARAMETER;
    mem_zero(p->NsParts, sizeof(p->NsParts));
    p->NsCount = 0u;
    path_recompute_flags(p);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPath_SetClassNameA(DWORD hPath, LPCSTR pszName) {
    WbemPathObj *p = get_path_obj(hPath);
    size_t len;
    HRESULT hr;
    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (!pszName || pszName[0] == '\0') {
        p->ClassName[0] = '\0';
        p->IsSingleton = FALSE;
        p->KeyCount = 0u;
        mem_zero(p->Keys, sizeof(p->Keys));
        path_recompute_flags(p);
        return WBEM_S_NO_ERROR;
    }
    len = c_strlen(pszName);
    if (!is_valid_ident(pszName, len)) {
        set_err(WBEM_E_INVALID_CLASS);
        return WBEM_E_INVALID_CLASS;
    }
    hr = copy_str(p->ClassName, sizeof(p->ClassName), pszName, len);
    if (hr == WBEM_S_NO_ERROR) path_recompute_flags(p);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_GetClassNameA(DWORD hPath, DWORD *puBuffLength, LPSTR pszName) {
    WbemPathObj *p = get_path_obj(hPath);
    HRESULT hr;
    if (!p || !puBuffLength) return WBEM_E_INVALID_PARAMETER;
    hr = a_to_a_buf(p->ClassName, pszName, puBuffLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_GetClassNameW(DWORD hPath, DWORD *puBuffLength, LPWSTR pszName) {
    WbemPathObj *p = get_path_obj(hPath);
    HRESULT hr;
    if (!p || !puBuffLength) return WBEM_E_INVALID_PARAMETER;
    hr = a_to_w(p->ClassName, pszName, puBuffLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPath_IsRelativeA(DWORD hPath, LPCSTR wszMachine, LPCSTR wszNamespace) {
    WbemPathObj *p = get_path_obj(hPath);
    char ns_buf[WMI_MAX_PATH_LEN];
    DWORD ns_cap = sizeof(ns_buf);
    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (p->Server[0] != '\0') {
        if (!wszMachine || !c_eq_nocase(p->Server, wszMachine)) {
            return WBEM_S_FALSE;
        }
    }
    if (p->NsCount > 0u && wszNamespace) {
        if (format_path_text(p, WBEMPATH_GET_NAMESPACE_ONLY, ns_buf, ns_cap) != WBEM_S_NO_ERROR) {
            return WBEM_S_FALSE;
        }
        if (!c_eq_nocase(ns_buf, wszNamespace)) return WBEM_S_FALSE;
    }
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPath_DeleteClassName(DWORD hPath) {
    return WbemPath_SetClassNameA(hPath, "");
}

WASM_EXPORT HRESULT WbemPath_CreateClassPart(DWORD hPath, LONG lFlags, LPCSTR pszName) {
    (void)lFlags;
    return WbemPath_SetClassNameA(hPath, pszName);
}

WASM_EXPORT HRESULT WbemPath_DeleteAllKeys(DWORD hPath) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p) return WBEM_E_INVALID_PARAMETER;
    mem_zero(p->Keys, sizeof(p->Keys));
    p->KeyCount = 0u;
    p->IsSingleton = FALSE;
    path_recompute_flags(p);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPath_MakeSingleton(DWORD hPath, BYTE bSet) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (p->ClassName[0] == '\0') return WBEM_E_INVALID_OPERATION;
    if (bSet) {
        mem_zero(p->Keys, sizeof(p->Keys));
        p->KeyCount = 0u;
        p->IsSingleton = TRUE;
    } else {
        p->IsSingleton = FALSE;
    }
    path_recompute_flags(p);
    return WBEM_S_NO_ERROR;
}

/* ---- IWbemPathKeyList operations ---- */

WASM_EXPORT HRESULT WbemPathKeyList_GetCount(DWORD hPath, ULONG *puKeyCount) {
    WbemPathObj *p = get_path_obj(hPath);
    if (!p || !puKeyCount) return WBEM_E_INVALID_PARAMETER;
    *puKeyCount = p->KeyCount;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPathKeyList_SetKeyStringA(
    DWORD hPath,
    LPCSTR pszName,
    LPCSTR pszValue
) {
    WbemPathObj *p = get_path_obj(hPath);
    DWORD i;
    WmiKeyEntry *k = NULL;
    size_t nlen;
    HRESULT hr;

    if (!p || !pszValue) return WBEM_E_INVALID_PARAMETER;
    if (p->IsSingleton) return WBEM_E_INVALID_OPERATION;

    nlen = pszName ? c_strlen(pszName) : 0u;
    if (nlen > 0u) {
        if (!is_valid_ident(pszName, nlen)) return WBEM_E_INVALID_PARAMETER;
        for (i = 0u; i < p->KeyCount; i++) {
            if (c_eq_nocase(p->Keys[i].Name, pszName)) {
                k = &p->Keys[i];
                break;
            }
        }
    }
    if (!k) {
        if (p->KeyCount >= WMI_MAX_KEYS) return WBEM_E_OUT_OF_MEMORY;
        k = &p->Keys[p->KeyCount++];
    }
    mem_zero(k, sizeof(*k));
    k->Used = TRUE;
    k->IsImplied = (nlen == 0u);
    if (nlen > 0u) copy_str(k->Name, sizeof(k->Name), pszName, nlen);
    k->CimType = CIM_STRING;
    hr = copy_str(k->Text, sizeof(k->Text), pszValue, c_strlen(pszValue));
    path_recompute_flags(p);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPathKeyList_SetKeyUInt64A(
    DWORD hPath,
    LPCSTR pszName,
    ULONGLONG uVal
) {
    WbemPathObj *p = get_path_obj(hPath);
    DWORD i;
    WmiKeyEntry *k = NULL;
    size_t nlen;
    StrBuilder sb;

    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (p->IsSingleton) return WBEM_E_INVALID_OPERATION;

    nlen = pszName ? c_strlen(pszName) : 0u;
    if (nlen > 0u) {
        if (!is_valid_ident(pszName, nlen)) return WBEM_E_INVALID_PARAMETER;
        for (i = 0u; i < p->KeyCount; i++) {
            if (c_eq_nocase(p->Keys[i].Name, pszName)) {
                k = &p->Keys[i];
                break;
            }
        }
    }
    if (!k) {
        if (p->KeyCount >= WMI_MAX_KEYS) return WBEM_E_OUT_OF_MEMORY;
        k = &p->Keys[p->KeyCount++];
    }
    mem_zero(k, sizeof(*k));
    k->Used = TRUE;
    k->IsImplied = (nlen == 0u);
    if (nlen > 0u) copy_str(k->Name, sizeof(k->Name), pszName, nlen);
    k->CimType = (uVal <= 0xFFFFFFFFULL) ? CIM_UINT32 : CIM_UINT64;
    k->UIntVal = uVal;
    k->SIntVal = (LONGLONG)uVal;
    sb_init(&sb, k->Text, sizeof(k->Text));
    sb_put_u64(&sb, uVal);
    path_recompute_flags(p);
    set_err(WBEM_S_NO_ERROR);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPathKeyList_SetKeySInt64A(
    DWORD hPath,
    LPCSTR pszName,
    LONGLONG sVal
) {
    WbemPathObj *p = get_path_obj(hPath);
    DWORD i;
    WmiKeyEntry *k = NULL;
    size_t nlen;
    StrBuilder sb;

    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (p->IsSingleton) return WBEM_E_INVALID_OPERATION;

    nlen = pszName ? c_strlen(pszName) : 0u;
    if (nlen > 0u) {
        if (!is_valid_ident(pszName, nlen)) return WBEM_E_INVALID_PARAMETER;
        for (i = 0u; i < p->KeyCount; i++) {
            if (c_eq_nocase(p->Keys[i].Name, pszName)) {
                k = &p->Keys[i];
                break;
            }
        }
    }
    if (!k) {
        if (p->KeyCount >= WMI_MAX_KEYS) return WBEM_E_OUT_OF_MEMORY;
        k = &p->Keys[p->KeyCount++];
    }
    mem_zero(k, sizeof(*k));
    k->Used = TRUE;
    k->IsImplied = (nlen == 0u);
    if (nlen > 0u) copy_str(k->Name, sizeof(k->Name), pszName, nlen);
    k->CimType = (sVal >= -2147483648LL && sVal <= 2147483647LL) ? CIM_SINT32 : CIM_SINT64;
    k->SIntVal = sVal;
    k->UIntVal = (ULONGLONG)sVal;
    sb_init(&sb, k->Text, sizeof(k->Text));
    sb_put_i64(&sb, sVal);
    path_recompute_flags(p);
    set_err(WBEM_S_NO_ERROR);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPathKeyList_SetKeyBoolA(
    DWORD hPath,
    LPCSTR pszName,
    BYTE bVal
) {
    WbemPathObj *p = get_path_obj(hPath);
    DWORD i;
    WmiKeyEntry *k = NULL;
    size_t nlen;

    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (p->IsSingleton) return WBEM_E_INVALID_OPERATION;

    nlen = pszName ? c_strlen(pszName) : 0u;
    if (nlen > 0u) {
        if (!is_valid_ident(pszName, nlen)) return WBEM_E_INVALID_PARAMETER;
        for (i = 0u; i < p->KeyCount; i++) {
            if (c_eq_nocase(p->Keys[i].Name, pszName)) {
                k = &p->Keys[i];
                break;
            }
        }
    }
    if (!k) {
        if (p->KeyCount >= WMI_MAX_KEYS) return WBEM_E_OUT_OF_MEMORY;
        k = &p->Keys[p->KeyCount++];
    }
    mem_zero(k, sizeof(*k));
    k->Used = TRUE;
    k->IsImplied = (nlen == 0u);
    if (nlen > 0u) copy_str(k->Name, sizeof(k->Name), pszName, nlen);
    k->CimType = CIM_BOOLEAN;
    k->BoolVal = (bVal != 0u) ? TRUE : FALSE;
    k->UIntVal = (bVal != 0u) ? 1u : 0u;
    k->SIntVal = (bVal != 0u) ? 1 : 0;
    copy_str(k->Text, sizeof(k->Text), k->BoolVal ? "TRUE" : "FALSE", k->BoolVal ? 4u : 5u);
    path_recompute_flags(p);
    set_err(WBEM_S_NO_ERROR);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPathKeyList_GetKeyInfoA(
    DWORD hPath,
    ULONG uKeyIx,
    DWORD *puNameBufLength,
    LPSTR pszKeyName,
    DWORD *puCimType
) {
    WbemPathObj *p = get_path_obj(hPath);
    const WmiKeyEntry *k;
    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (uKeyIx >= p->KeyCount) {
        set_err(WBEM_E_NOT_FOUND);
        return WBEM_E_NOT_FOUND;
    }
    k = &p->Keys[uKeyIx];
    if (puCimType) *puCimType = k->CimType;
    if (puNameBufLength) {
        HRESULT hr = a_to_a_buf(k->Name, pszKeyName, puNameBufLength);
        set_err(hr);
        return hr;
    }
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPathKeyList_GetKeyTextA(
    DWORD hPath,
    ULONG uKeyIx,
    ULONG uFlags,
    DWORD *puValueBufLength,
    LPSTR pszValue
) {
    WbemPathObj *p = get_path_obj(hPath);
    const WmiKeyEntry *k;
    char tmp[WMI_MAX_VALUE_LEN + 16u];
    StrBuilder sb;
    HRESULT hr;

    if (!p || !puValueBufLength) return WBEM_E_INVALID_PARAMETER;
    if (uKeyIx >= p->KeyCount) {
        set_err(WBEM_E_NOT_FOUND);
        return WBEM_E_NOT_FOUND;
    }
    k = &p->Keys[uKeyIx];
    sb_init(&sb, tmp, sizeof(tmp));
    format_key_value(&sb, k, (uFlags & WBEMPATH_QUOTEDTEXT) != 0u);
    if (sb.overflow) return WBEM_E_BUFFER_TOO_SMALL;
    hr = a_to_a_buf(tmp, pszValue, puValueBufLength);
    set_err(hr);
    return hr;
}

WASM_EXPORT HRESULT WbemPathKeyList_GetKeyIntA(
    DWORD hPath,
    ULONG uKeyIx,
    LONGLONG *pOutSInt,
    ULONGLONG *pOutUInt,
    DWORD *puCimType
) {
    WbemPathObj *p = get_path_obj(hPath);
    const WmiKeyEntry *k;
    if (!p) return WBEM_E_INVALID_PARAMETER;
    if (uKeyIx >= p->KeyCount) return WBEM_E_NOT_FOUND;
    k = &p->Keys[uKeyIx];
    if (puCimType) *puCimType = k->CimType;
    if (pOutSInt) *pOutSInt = k->SIntVal;
    if (pOutUInt) *pOutUInt = k->UIntVal;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemPathKeyList_RemoveKeyA(DWORD hPath, LPCSTR pszName) {
    WbemPathObj *p = get_path_obj(hPath);
    DWORD i, j;
    if (!p || !pszName) return WBEM_E_INVALID_PARAMETER;
    for (i = 0u; i < p->KeyCount; i++) {
        if (c_eq_nocase(p->Keys[i].Name, pszName)) {
            for (j = i; j + 1u < p->KeyCount; j++) {
                mem_copy(&p->Keys[j], &p->Keys[j + 1u], sizeof(WmiKeyEntry));
            }
            p->KeyCount--;
            mem_zero(&p->Keys[p->KeyCount], sizeof(WmiKeyEntry));
            path_recompute_flags(p);
            return WBEM_S_NO_ERROR;
        }
    }
    return WBEM_E_NOT_FOUND;
}

WASM_EXPORT HRESULT WbemPathKeyList_RemoveAllKeys(DWORD hPath) {
    return WbemPath_DeleteAllKeys(hPath);
}

WASM_EXPORT HRESULT WbemPathKeyList_GetTextA(
    DWORD hPath,
    LONG lFlags,
    DWORD *puBuffLength,
    LPSTR pszText
) {
    WbemPathObj *p = get_path_obj(hPath);
    char tmp[WMI_MAX_PATH_LEN];
    StrBuilder sb;
    DWORD i;
    BOOL quoted = ((DWORD)lFlags & WBEMPATH_QUOTEDTEXT) != 0u || lFlags == 0;
    HRESULT hr;

    if (!p || !puBuffLength) return WBEM_E_INVALID_PARAMETER;
    sb_init(&sb, tmp, sizeof(tmp));
    if (p->IsSingleton) {
        sb_putc(&sb, '@');
    } else if (p->KeyCount == 1u && p->Keys[0].IsImplied) {
        format_key_value(&sb, &p->Keys[0], quoted);
    } else {
        for (i = 0u; i < p->KeyCount; i++) {
            if (i > 0u) sb_putc(&sb, ',');
            sb_puts(&sb, p->Keys[i].Name);
            sb_putc(&sb, '=');
            format_key_value(&sb, &p->Keys[i], quoted);
        }
    }
    if (sb.overflow) return WBEM_E_BUFFER_TOO_SMALL;
    hr = a_to_a_buf(tmp, pszText, puBuffLength);
    set_err(hr);
    return hr;
}

/* ---- IWbemClassObject key/namespace helpers ---- */

WASM_EXPORT DWORD WbemClassObject_Create(LPCSTR pszServer, LPCSTR pszNamespace, LPCSTR pszClassName) {
    DWORD i;
    for (i = 0u; i < WMI_MAX_OBJECTS; i++) {
        if (!g_objects[i].Used) {
            WbemClassObj *obj = &g_objects[i];
            mem_zero(obj, sizeof(*obj));
            obj->Used = TRUE;
            obj->RefCount = 1u;
            if (pszServer && pszServer[0] != '\0') {
                copy_str(obj->Server, sizeof(obj->Server), pszServer, c_strlen(pszServer));
            }
            if (pszNamespace && pszNamespace[0] != '\0') {
                copy_str(obj->Namespace, sizeof(obj->Namespace), pszNamespace, c_strlen(pszNamespace));
            }
            if (pszClassName && pszClassName[0] != '\0') {
                copy_str(obj->ClassName, sizeof(obj->ClassName), pszClassName, c_strlen(pszClassName));
            }
            set_err(WBEM_S_NO_ERROR);
            return i + 1u;
        }
    }
    set_err(WBEM_E_OUT_OF_MEMORY);
    return 0u;
}

WASM_EXPORT ULONG WbemClassObject_Release(DWORD hObj) {
    WbemClassObj *obj = get_class_obj(hObj);
    if (!obj) return 0u;
    if (obj->RefCount > 0u) obj->RefCount--;
    if (obj->RefCount == 0u) {
        mem_zero(obj, sizeof(*obj));
        return 0u;
    }
    return obj->RefCount;
}

WASM_EXPORT HRESULT WbemClassObject_PutStringA(
    DWORD hObj,
    LPCSTR pszName,
    LPCSTR pszValue,
    BYTE bIsKey
) {
    WbemClassObj *obj = get_class_obj(hObj);
    WmiPropEntry *prop = NULL;
    DWORD i;
    size_t nlen;

    if (!obj || !pszName || !pszValue) return WBEM_E_INVALID_PARAMETER;
    nlen = c_strlen(pszName);
    if (!is_valid_ident(pszName, nlen)) return WBEM_E_INVALID_PROPERTY;

    for (i = 0u; i < obj->PropCount; i++) {
        if (c_eq_nocase(obj->Props[i].Name, pszName)) {
            prop = &obj->Props[i];
            break;
        }
    }
    if (!prop) {
        if (obj->PropCount >= WMI_MAX_PROPS) return WBEM_E_OUT_OF_MEMORY;
        prop = &obj->Props[obj->PropCount++];
    }
    mem_zero(prop, sizeof(*prop));
    prop->Used = TRUE;
    prop->IsKey = (bIsKey != 0u) ? TRUE : FALSE;
    copy_str(prop->Name, sizeof(prop->Name), pszName, nlen);
    prop->CimType = CIM_STRING;
    return copy_str(prop->Text, sizeof(prop->Text), pszValue, c_strlen(pszValue));
}

WASM_EXPORT HRESULT WbemClassObject_PutUInt64A(
    DWORD hObj,
    LPCSTR pszName,
    ULONGLONG uVal,
    BYTE bIsKey
) {
    WbemClassObj *obj = get_class_obj(hObj);
    WmiPropEntry *prop = NULL;
    DWORD i;
    size_t nlen;
    StrBuilder sb;

    if (!obj || !pszName) return WBEM_E_INVALID_PARAMETER;
    nlen = c_strlen(pszName);
    if (!is_valid_ident(pszName, nlen)) return WBEM_E_INVALID_PROPERTY;

    for (i = 0u; i < obj->PropCount; i++) {
        if (c_eq_nocase(obj->Props[i].Name, pszName)) {
            prop = &obj->Props[i];
            break;
        }
    }
    if (!prop) {
        if (obj->PropCount >= WMI_MAX_PROPS) return WBEM_E_OUT_OF_MEMORY;
        prop = &obj->Props[obj->PropCount++];
    }
    mem_zero(prop, sizeof(*prop));
    prop->Used = TRUE;
    prop->IsKey = (bIsKey != 0u) ? TRUE : FALSE;
    copy_str(prop->Name, sizeof(prop->Name), pszName, nlen);
    prop->CimType = (uVal <= 0xFFFFFFFFULL) ? CIM_UINT32 : CIM_UINT64;
    prop->UIntVal = uVal;
    prop->SIntVal = (LONGLONG)uVal;
    sb_init(&sb, prop->Text, sizeof(prop->Text));
    sb_put_u64(&sb, uVal);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemClassObject_PutBoolA(
    DWORD hObj,
    LPCSTR pszName,
    BYTE bVal,
    BYTE bIsKey
) {
    WbemClassObj *obj = get_class_obj(hObj);
    WmiPropEntry *prop = NULL;
    DWORD i;
    size_t nlen;

    if (!obj || !pszName) return WBEM_E_INVALID_PARAMETER;
    nlen = c_strlen(pszName);
    if (!is_valid_ident(pszName, nlen)) return WBEM_E_INVALID_PROPERTY;

    for (i = 0u; i < obj->PropCount; i++) {
        if (c_eq_nocase(obj->Props[i].Name, pszName)) {
            prop = &obj->Props[i];
            break;
        }
    }
    if (!prop) {
        if (obj->PropCount >= WMI_MAX_PROPS) return WBEM_E_OUT_OF_MEMORY;
        prop = &obj->Props[obj->PropCount++];
    }
    mem_zero(prop, sizeof(*prop));
    prop->Used = TRUE;
    prop->IsKey = (bIsKey != 0u) ? TRUE : FALSE;
    copy_str(prop->Name, sizeof(prop->Name), pszName, nlen);
    prop->CimType = CIM_BOOLEAN;
    prop->BoolVal = (bVal != 0u) ? TRUE : FALSE;
    prop->UIntVal = prop->BoolVal ? 1u : 0u;
    prop->SIntVal = prop->BoolVal ? 1 : 0;
    copy_str(prop->Text, sizeof(prop->Text), prop->BoolVal ? "TRUE" : "FALSE", prop->BoolVal ? 4u : 5u);
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemClassObject_GetKeyCount(DWORD hObj, ULONG *puKeyCount) {
    WbemClassObj *obj = get_class_obj(hObj);
    DWORD i;
    ULONG count = 0u;
    if (!obj || !puKeyCount) return WBEM_E_INVALID_PARAMETER;
    for (i = 0u; i < obj->PropCount; i++) {
        if (obj->Props[i].Used && obj->Props[i].IsKey) count++;
    }
    *puKeyCount = count;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemClassObject_GetSystemPropA(
    DWORD hObj,
    LPCSTR pszName,
    DWORD *puBuffLength,
    LPSTR pszOut
) {
    WbemClassObj *obj = get_class_obj(hObj);
    char tmp[WMI_MAX_PATH_LEN];
    if (!obj || !pszName || !puBuffLength) return WBEM_E_INVALID_PARAMETER;

    if (c_eq_nocase(pszName, "__SERVER")) {
        return a_to_a_buf(obj->Server, pszOut, puBuffLength);
    }
    if (c_eq_nocase(pszName, "__NAMESPACE")) {
        return a_to_a_buf(obj->Namespace, pszOut, puBuffLength);
    }
    if (c_eq_nocase(pszName, "__CLASS")) {
        return a_to_a_buf(obj->ClassName, pszOut, puBuffLength);
    }
    if (c_eq_nocase(pszName, "__RELPATH") || c_eq_nocase(pszName, "__PATH")) {
        StrBuilder sb;
        DWORD i;
        DWORD keys_emitted = 0u;
        BOOL full = c_eq_nocase(pszName, "__PATH");
        sb_init(&sb, tmp, sizeof(tmp));
        if (full && (obj->Server[0] != '\0' || obj->Namespace[0] != '\0')) {
            sb_puts(&sb, "\\\\");
            sb_puts(&sb, (obj->Server[0] != '\0') ? obj->Server : ".");
            if (obj->Namespace[0] != '\0') {
                sb_putc(&sb, '\\');
                sb_puts(&sb, obj->Namespace);
            }
            sb_putc(&sb, ':');
        }
        sb_puts(&sb, obj->ClassName);
        for (i = 0u; i < obj->PropCount; i++) {
            const WmiPropEntry *prop = &obj->Props[i];
            if (!prop->Used || !prop->IsKey) continue;
            sb_putc(&sb, (keys_emitted == 0u) ? '.' : ',');
            sb_puts(&sb, prop->Name);
            sb_putc(&sb, '=');
            if (prop->CimType == CIM_STRING) sb_put_quoted(&sb, prop->Text);
            else if (prop->CimType == CIM_BOOLEAN) sb_puts(&sb, prop->BoolVal ? "TRUE" : "FALSE");
            else sb_put_u64(&sb, prop->UIntVal);
            keys_emitted++;
        }
        if (sb.overflow) return WBEM_E_BUFFER_TOO_SMALL;
        return a_to_a_buf(tmp, pszOut, puBuffLength);
    }
    return WBEM_E_NOT_FOUND;
}

WASM_EXPORT HRESULT WbemClassObject_BuildPath(DWORD hObj, DWORD *phPathOut) {
    WbemClassObj *obj = get_class_obj(hObj);
    char full_path[WMI_MAX_PATH_LEN];
    DWORD len = sizeof(full_path);
    HRESULT hr;
    DWORD hPath;

    if (!obj || !phPathOut) return WBEM_E_INVALID_PARAMETER;
    hr = WbemClassObject_GetSystemPropA(hObj, "__PATH", &len, full_path);
    if (hr != WBEM_S_NO_ERROR) return hr;

    hPath = WbemPath_Create();
    if (hPath == 0u) return WBEM_E_OUT_OF_MEMORY;

    hr = WbemPath_SetTextA(hPath, WBEMPATH_CREATE_ACCEPT_ALL, full_path);
    if (hr != WBEM_S_NO_ERROR) {
        WbemPath_Release(hPath);
        return hr;
    }
    *phPathOut = hPath;
    return WBEM_S_NO_ERROR;
}

WASM_EXPORT HRESULT WbemClassObject_DeletePropA(DWORD hObj, LPCSTR pszName) {
    WbemClassObj *obj = get_class_obj(hObj);
    DWORD i, j;
    if (!obj || !pszName) return WBEM_E_INVALID_PARAMETER;
    for (i = 0u; i < obj->PropCount; i++) {
        if (c_eq_nocase(obj->Props[i].Name, pszName)) {
            for (j = i; j + 1u < obj->PropCount; j++) {
                mem_copy(&obj->Props[j], &obj->Props[j + 1u], sizeof(WmiPropEntry));
            }
            obj->PropCount--;
            mem_zero(&obj->Props[obj->PropCount], sizeof(WmiPropEntry));
            return WBEM_S_NO_ERROR;
        }
    }
    return WBEM_E_NOT_FOUND;
}

/* ---- Status/Error description helper ---- */

WASM_EXPORT LPCSTR WmiUtils_StatusToTextA(HRESULT hr) {
    switch ((DWORD)hr) {
        case (DWORD)WBEM_S_NO_ERROR:                    return "WBEM_S_NO_ERROR";
        case (DWORD)WBEM_S_FALSE:                       return "WBEM_S_FALSE";
        case (DWORD)WBEM_S_ALREADY_EXISTS:              return "WBEM_S_ALREADY_EXISTS";
        case (DWORD)WBEM_E_FAILED:                      return "WBEM_E_FAILED";
        case (DWORD)WBEM_E_NOT_FOUND:                   return "WBEM_E_NOT_FOUND";
        case (DWORD)WBEM_E_TYPE_MISMATCH:               return "WBEM_E_TYPE_MISMATCH";
        case (DWORD)WBEM_E_OUT_OF_MEMORY:               return "WBEM_E_OUT_OF_MEMORY";
        case (DWORD)WBEM_E_INVALID_PARAMETER:           return "WBEM_E_INVALID_PARAMETER";
        case (DWORD)WBEM_E_NOT_AVAILABLE:               return "WBEM_E_NOT_AVAILABLE";
        case (DWORD)WBEM_E_NOT_SUPPORTED:               return "WBEM_E_NOT_SUPPORTED";
        case (DWORD)WBEM_E_INVALID_NAMESPACE:           return "WBEM_E_INVALID_NAMESPACE";
        case (DWORD)WBEM_E_INVALID_OBJECT:              return "WBEM_E_INVALID_OBJECT";
        case (DWORD)WBEM_E_INVALID_CLASS:               return "WBEM_E_INVALID_CLASS";
        case (DWORD)WBEM_E_INVALID_OPERATION:           return "WBEM_E_INVALID_OPERATION";
        case (DWORD)WBEM_E_INVALID_SYNTAX:              return "WBEM_E_INVALID_SYNTAX";
        case (DWORD)WBEM_E_VALUE_OUT_OF_RANGE:          return "WBEM_E_VALUE_OUT_OF_RANGE";
        case (DWORD)WBEM_E_INVALID_PROPERTY:            return "WBEM_E_INVALID_PROPERTY";
        case (DWORD)WBEM_E_INVALID_OBJECT_PATH:         return "WBEM_E_INVALID_OBJECT_PATH";
        case (DWORD)WBEM_E_BUFFER_TOO_SMALL:            return "WBEM_E_BUFFER_TOO_SMALL";
        case (DWORD)WBEM_E_INVALID_DUPLICATE_PARAMETER: return "WBEM_E_INVALID_DUPLICATE_PARAMETER";
        case (DWORD)WBEM_E_NO_KEY:                      return "WBEM_E_NO_KEY";
        default:                                        return "WBEM_E_UNKNOWN";
    }
}
