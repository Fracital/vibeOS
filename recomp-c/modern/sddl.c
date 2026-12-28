/*
 * Modern Windows SDDL (advapi32/sechost) Security Descriptor Definition Language
 * routines ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK sddl.h, winnt.h, winerror.h, and guiddef.h:
 *     SDDL_REVISION_1, SDDL_OWNER, SDDL_GROUP, SDDL_DACL, SDDL_SACL,
 *     SDDL_PROTECTED, SDDL_AUTO_INHERIT_REQ, SDDL_AUTO_INHERITED,
 *     SDDL_ACCESS_ALLOWED, SDDL_ACCESS_DENIED, SDDL_AUDIT, SDDL_ALARM,
 *     SDDL_OBJECT_ACCESS_ALLOWED, SDDL_OBJECT_ACCESS_DENIED,
 *     SDDL_OBJECT_AUDIT, SDDL_OBJECT_ALARM, SDDL_MANDATORY_LABEL,
 *     SDDL_CALLBACK_ACCESS_ALLOWED, SDDL_CALLBACK_ACCESS_DENIED,
 *     SDDL_CALLBACK_AUDIT, SDDL_CALLBACK_OBJECT_ACCESS_ALLOWED,
 *     SID, ACL, ACE_HEADER, ACCESS_ALLOWED_ACE, ACCESS_DENIED_ACE,
 *     ACCESS_ALLOWED_OBJECT_ACE, ACCESS_DENIED_OBJECT_ACE,
 *     SECURITY_DESCRIPTOR_RELATIVE, SE_SELF_RELATIVE, SE_*_PRESENT,
 *     OWNER_SECURITY_INFORMATION, GROUP_SECURITY_INFORMATION,
 *     DACL_SECURITY_INFORMATION, SACL_SECURITY_INFORMATION,
 *     LABEL_SECURITY_INFORMATION,
 *     ConvertStringSidToSidA/W, ConvertSidToStringSidA/W,
 *     ConvertStringSecurityDescriptorToSecurityDescriptorA/W,
 *     ConvertSecurityDescriptorToStringSecurityDescriptorA/W.
 *   - MS-DTYP Section 2.5.1 (Security Descriptor Description Language),
 *     Section 2.4.2 (SID), Section 2.4.4 (ACL/ACE), Section 2.4.6
 *     (SECURITY_DESCRIPTOR).
 *
 * Notes on standalone behavior:
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
 *   - Domain-relative aliases (LA, LG, DA, DU, DG, DC, DD, PA, SA, EA, RO)
 *     use a configurable domain SID prefix (default S-1-5-21-0-0-0).
 *   - All 8-bit parameters exported to JS use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t ACCESS_MASK;
typedef uint64_t ULONGLONG;
typedef const char  *LPCSTR;
typedef char        *LPSTR;
typedef const WCHAR *LPCWSTR;
typedef WCHAR       *LPWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS                ((DWORD)0u)
#define ERROR_OUTOFMEMORY            ((DWORD)14u)
#define ERROR_INVALID_PARAMETER      ((DWORD)87u)
#define ERROR_INSUFFICIENT_BUFFER    ((DWORD)122u)
#define ERROR_INVALID_ACL            ((DWORD)1336u)
#define ERROR_INVALID_SID            ((DWORD)1337u)
#define ERROR_INVALID_SECURITY_DESCR ((DWORD)1338u)
#define ERROR_REVISION_MISMATCH      ((DWORD)1306u)
#define ERROR_UNKNOWN_REVISION       ((DWORD)1305u)
#define ERROR_NONE_MAPPED            ((DWORD)1332u)

/* ---- Security Descriptor / SID / ACL constants (winnt.h, sddl.h) ---- */

#define SDDL_REVISION_1              ((DWORD)1u)
#define SDDL_REVISION                SDDL_REVISION_1

#define SID_REVISION                 ((BYTE)1u)
#define SID_MAX_SUB_AUTHORITIES      15u
#define SID_HEADER_SIZE              8u
#define MAX_SID_SIZE                 (SID_HEADER_SIZE + SID_MAX_SUB_AUTHORITIES * 4u)

#define SECURITY_DESCRIPTOR_REVISION ((BYTE)1u)
#define SECURITY_DESCRIPTOR_MIN_LEN  20u

#define SE_OWNER_DEFAULTED           ((WORD)0x0001u)
#define SE_GROUP_DEFAULTED           ((WORD)0x0002u)
#define SE_DACL_PRESENT              ((WORD)0x0004u)
#define SE_DACL_DEFAULTED            ((WORD)0x0008u)
#define SE_SACL_PRESENT              ((WORD)0x0010u)
#define SE_SACL_DEFAULTED            ((WORD)0x0020u)
#define SE_DACL_AUTO_INHERIT_REQ     ((WORD)0x0100u)
#define SE_SACL_AUTO_INHERIT_REQ     ((WORD)0x0200u)
#define SE_DACL_AUTO_INHERITED       ((WORD)0x0400u)
#define SE_SACL_AUTO_INHERITED       ((WORD)0x0800u)
#define SE_DACL_PROTECTED            ((WORD)0x1000u)
#define SE_SACL_PROTECTED            ((WORD)0x2000u)
#define SE_RM_CONTROL_VALID          ((WORD)0x4000u)
#define SE_SELF_RELATIVE             ((WORD)0x8000u)

#define OWNER_SECURITY_INFORMATION   0x00000001u
#define GROUP_SECURITY_INFORMATION   0x00000002u
#define DACL_SECURITY_INFORMATION    0x00000004u
#define SACL_SECURITY_INFORMATION    0x00000008u
#define LABEL_SECURITY_INFORMATION   0x00000010u

#define ACL_REVISION                 ((BYTE)2u)
#define ACL_REVISION_DS              ((BYTE)4u)
#define ACL_HEADER_SIZE              8u
#define ACE_HEADER_SIZE              4u

#define ACCESS_ALLOWED_ACE_TYPE                 ((BYTE)0x00u)
#define ACCESS_DENIED_ACE_TYPE                  ((BYTE)0x01u)
#define SYSTEM_AUDIT_ACE_TYPE                   ((BYTE)0x02u)
#define SYSTEM_ALARM_ACE_TYPE                   ((BYTE)0x03u)
#define ACCESS_ALLOWED_OBJECT_ACE_TYPE          ((BYTE)0x05u)
#define ACCESS_DENIED_OBJECT_ACE_TYPE           ((BYTE)0x06u)
#define SYSTEM_AUDIT_OBJECT_ACE_TYPE            ((BYTE)0x07u)
#define SYSTEM_ALARM_OBJECT_ACE_TYPE            ((BYTE)0x08u)
#define ACCESS_ALLOWED_CALLBACK_ACE_TYPE        ((BYTE)0x09u)
#define ACCESS_DENIED_CALLBACK_ACE_TYPE         ((BYTE)0x0Au)
#define ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE ((BYTE)0x0Bu)
#define SYSTEM_AUDIT_CALLBACK_ACE_TYPE          ((BYTE)0x0Du)
#define SYSTEM_MANDATORY_LABEL_ACE_TYPE         ((BYTE)0x11u)

#define OBJECT_INHERIT_ACE           ((BYTE)0x01u)
#define CONTAINER_INHERIT_ACE        ((BYTE)0x02u)
#define NO_PROPAGATE_INHERIT_ACE     ((BYTE)0x04u)
#define INHERIT_ONLY_ACE             ((BYTE)0x08u)
#define INHERITED_ACE                ((BYTE)0x10u)
#define SUCCESSFUL_ACCESS_ACE_FLAG   ((BYTE)0x40u)
#define FAILED_ACCESS_ACE_FLAG       ((BYTE)0x80u)

#define ACE_OBJECT_TYPE_PRESENT           0x00000001u
#define ACE_INHERITED_OBJECT_TYPE_PRESENT 0x00000002u

/* ---- Access Rights constants (winnt.h / MS-DTYP 2.5.1.1) ---- */

#define RIGHT_GA 0x10000000u /* GENERIC_ALL */
#define RIGHT_GR 0x80000000u /* GENERIC_READ */
#define RIGHT_GW 0x40000000u /* GENERIC_WRITE */
#define RIGHT_GX 0x20000000u /* GENERIC_EXECUTE */

#define RIGHT_RC 0x00020000u /* READ_CONTROL */
#define RIGHT_SD 0x00010000u /* DELETE */
#define RIGHT_WD 0x00040000u /* WRITE_DAC */
#define RIGHT_WO 0x00080000u /* WRITE_OWNER */

#define RIGHT_CC 0x00000001u /* ADS_RIGHT_DS_CREATE_CHILD */
#define RIGHT_DC 0x00000002u /* ADS_RIGHT_DS_DELETE_CHILD */
#define RIGHT_LC 0x00000004u /* ADS_RIGHT_ACTRL_DS_LIST */
#define RIGHT_SW 0x00000008u /* ADS_RIGHT_DS_SELF */
#define RIGHT_RP 0x00000010u /* ADS_RIGHT_DS_READ_PROP */
#define RIGHT_WP 0x00000020u /* ADS_RIGHT_DS_WRITE_PROP */
#define RIGHT_DT 0x00000040u /* ADS_RIGHT_DS_DELETE_TREE */
#define RIGHT_LO 0x00000080u /* ADS_RIGHT_DS_LIST_OBJECT */
#define RIGHT_CR 0x00000100u /* ADS_RIGHT_DS_CONTROL_ACCESS */

#define RIGHT_FA 0x001F01FFu /* FILE_ALL_ACCESS */
#define RIGHT_FR 0x00120089u /* FILE_GENERIC_READ */
#define RIGHT_FW 0x00120116u /* FILE_GENERIC_WRITE */
#define RIGHT_FX 0x001200A0u /* FILE_GENERIC_EXECUTE */

#define RIGHT_KA 0x000F003Fu /* KEY_ALL_ACCESS */
#define RIGHT_KR 0x00020019u /* KEY_READ */
#define RIGHT_KW 0x00020006u /* KEY_WRITE */
#define RIGHT_KX 0x00020019u /* KEY_EXECUTE */

#define RIGHT_NW 0x00000001u /* SYSTEM_MANDATORY_LABEL_NO_WRITE_UP */
#define RIGHT_NX 0x00000002u /* SYSTEM_MANDATORY_LABEL_NO_READ_UP */
#define RIGHT_NR 0x00000004u /* SYSTEM_MANDATORY_LABEL_NO_EXECUTE_UP */

/* ---- Packed wire structures (MS-DTYP 2.4.2, 2.4.4, 2.4.6) ---- */

typedef struct {
    BYTE Value[6];
} SID_IDENTIFIER_AUTHORITY;

typedef struct {
    BYTE Revision;
    BYTE SubAuthorityCount;
    SID_IDENTIFIER_AUTHORITY IdentifierAuthority;
    DWORD SubAuthority[1];
} SID_RAW;

typedef struct {
    BYTE AclRevision;
    BYTE Sbz1;
    WORD AclSize;
    WORD AceCount;
    WORD Sbz2;
} ACL_RAW;

typedef struct {
    BYTE AceType;
    BYTE AceFlags;
    WORD AceSize;
} ACE_HEADER_RAW;

typedef struct {
    BYTE Revision;
    BYTE Sbz1;
    WORD Control;
    DWORD Owner;
    DWORD Group;
    DWORD Sacl;
    DWORD Dacl;
} SD_RELATIVE_RAW;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID_RAW;

/* ---- Global state & static allocation pool ---- */

#define SDDL_POOL_SIZE   65536u
#define SDDL_SCRATCH_MAX 4096u
#define SDDL_MAX_BLOCKS  256u

typedef struct {
    DWORD offset;
    DWORD size;
    BYTE  used;
} PoolBlock;

static DWORD     g_last_error = ERROR_SUCCESS;
static BYTE      g_pool[SDDL_POOL_SIZE];
static DWORD     g_pool_used = 0u;
static PoolBlock g_blocks[SDDL_MAX_BLOCKS];
static BYTE      g_scratch[SDDL_SCRATCH_MAX];
static char      g_conv_buf[SDDL_SCRATCH_MAX];
static char      g_fmt_buf[SDDL_SCRATCH_MAX];

/* Default domain SID prefix for domain-relative aliases: S-1-5-21-0-0-0 */
static BYTE  g_domain_sid[MAX_SID_SIZE];
static DWORD g_domain_sid_len = 0u;
static BYTE  g_domain_init = 0u;

/* ---- Freestanding memory & string helpers ---- */

INTERNAL void mem_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL int mem_eq(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (size_t i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL size_t str_len_a(const char *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

INTERNAL size_t str_len_w(const WCHAR *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != 0u) n++;
    return n;
}

INTERNAL char to_upper_a(BYTE c) {
    if (c >= 'a' && c <= 'z') return (char)(c - ('a' - 'A'));
    return (char)c;
}

INTERNAL int is_digit_a(BYTE c) {
    return (c >= '0' && c <= '9');
}

INTERNAL int hex_val(BYTE c) {
    if (c >= '0' && c <= '9') return (int)(c - '0');
    if (c >= 'a' && c <= 'f') return (int)(c - 'a' + 10);
    if (c >= 'A' && c <= 'F') return (int)(c - 'A' + 10);
    return -1;
}

INTERNAL DWORD read_u32_le(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL WORD read_u16_le(const BYTE *p) {
    return (WORD)(((DWORD)p[0]) | ((DWORD)p[1] << 8));
}

INTERNAL void write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL DWORD align4(DWORD n) {
    return (n + 3u) & ~3u;
}

INTERNAL int narrow_from_wstr(LPCWSTR w, char *out, size_t out_cap) {
    size_t i = 0;
    if (!w || out_cap == 0) return 0;
    while (w[i] != 0u) {
        if (i + 1 >= out_cap || w[i] > 0x7Fu) return 0;
        out[i] = (char)w[i];
        i++;
    }
    out[i] = '\0';
    return 1;
}

INTERNAL int widen_from_astr(LPCSTR a, WCHAR *out, size_t out_chars) {
    size_t i = 0;
    if (!a || out_chars == 0) return 0;
    while (a[i] != '\0') {
        if (i + 1 >= out_chars) return 0;
        out[i] = (WCHAR)(BYTE)a[i];
        i++;
    }
    out[i] = 0u;
    return 1;
}

INTERNAL int append_char(char *buf, size_t cap, size_t *pos, char ch) {
    if (*pos + 1u >= cap) return 0;
    buf[*pos] = ch;
    (*pos)++;
    buf[*pos] = '\0';
    return 1;
}

INTERNAL int append_str(char *buf, size_t cap, size_t *pos, const char *s) {
    size_t i = 0;
    while (s[i] != '\0') {
        if (!append_char(buf, cap, pos, s[i])) return 0;
        i++;
    }
    return 1;
}

INTERNAL int append_u32_dec(char *buf, size_t cap, size_t *pos, DWORD v) {
    char tmp[16];
    int n = 0;
    if (v == 0u) {
        return append_char(buf, cap, pos, '0');
    }
    while (v > 0u) {
        tmp[n++] = (char)('0' + (v % 10u));
        v /= 10u;
    }
    while (n > 0) {
        if (!append_char(buf, cap, pos, tmp[--n])) return 0;
    }
    return 1;
}

INTERNAL int append_u64_hex(char *buf, size_t cap, size_t *pos, ULONGLONG v) {
    static const char hex[] = "0123456789abcdef";
    char tmp[20];
    int n = 0;
    if (!append_str(buf, cap, pos, "0x")) return 0;
    if (v == 0u) return append_char(buf, cap, pos, '0');
    while (v > 0u) {
        tmp[n++] = hex[v & 0xFu];
        v >>= 4;
    }
    while (n > 0) {
        if (!append_char(buf, cap, pos, tmp[--n])) return 0;
    }
    return 1;
}

INTERNAL int append_hex_fixed(char *buf, size_t cap, size_t *pos, DWORD v, int digits) {
    static const char hex[] = "0123456789abcdef";
    for (int i = digits - 1; i >= 0; i--) {
        if (!append_char(buf, cap, pos, hex[(v >> (i * 4)) & 0xFu])) return 0;
    }
    return 1;
}

/* ---- Error and pool management ---- */

WASM_EXPORT DWORD GetLastError(void) {
    return g_last_error;
}

WASM_EXPORT void SetLastError(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT BYTE *sddl_get_scratch(void) {
    return g_scratch;
}

WASM_EXPORT DWORD sddl_get_scratch_size(void) {
    return SDDL_SCRATCH_MAX;
}

WASM_EXPORT DWORD sddl_pool_used(void) {
    return g_pool_used;
}

WASM_EXPORT DWORD sddl_pool_capacity(void) {
    return SDDL_POOL_SIZE;
}

WASM_EXPORT void sddl_reset_pool(void) {
    g_pool_used = 0u;
    mem_zero(g_blocks, sizeof(g_blocks));
    g_last_error = ERROR_SUCCESS;
}

INTERNAL void *pool_alloc(DWORD size) {
    DWORD need = align4(size == 0u ? 1u : size);
    int slot = -1;
    for (DWORD i = 0; i < SDDL_MAX_BLOCKS; i++) {
        if (!g_blocks[i].used && g_blocks[i].size >= need) {
            g_blocks[i].used = 1u;
            mem_zero(g_pool + g_blocks[i].offset, need);
            return g_pool + g_blocks[i].offset;
        }
        if (!g_blocks[i].used && g_blocks[i].size == 0u && slot < 0) {
            slot = (int)i;
        }
    }
    if (g_pool_used + need > SDDL_POOL_SIZE) {
        g_last_error = ERROR_OUTOFMEMORY;
        return NULL;
    }
    DWORD off = g_pool_used;
    g_pool_used += need;
    if (slot >= 0) {
        g_blocks[slot].offset = off;
        g_blocks[slot].size = need;
        g_blocks[slot].used = 1u;
    }
    mem_zero(g_pool + off, need);
    return g_pool + off;
}

WASM_EXPORT void *LocalFree(void *hMem) {
    if (!hMem) return NULL;
    BYTE *p = (BYTE *)hMem;
    if (p >= g_pool && p < g_pool + SDDL_POOL_SIZE) {
        DWORD off = (DWORD)(p - g_pool);
        for (DWORD i = 0; i < SDDL_MAX_BLOCKS; i++) {
            if (g_blocks[i].used && g_blocks[i].offset == off) {
                g_blocks[i].used = 0u;
                return NULL;
            }
        }
    }
    return hMem;
}

/* ---- Core SID utilities (winnt.h / advapi32) ---- */

WASM_EXPORT BOOL IsValidSid(const void *pSid) {
    if (!pSid) return FALSE;
    const BYTE *b = (const BYTE *)pSid;
    if (b[0] != SID_REVISION) return FALSE;
    if (b[1] > SID_MAX_SUB_AUTHORITIES) return FALSE;
    return TRUE;
}

WASM_EXPORT DWORD GetLengthSid(const void *pSid) {
    if (!IsValidSid(pSid)) return 0u;
    const BYTE *b = (const BYTE *)pSid;
    return SID_HEADER_SIZE + ((DWORD)b[1] * 4u);
}

WASM_EXPORT BOOL EqualSid(const void *pSid1, const void *pSid2) {
    if (!IsValidSid(pSid1) || !IsValidSid(pSid2)) return FALSE;
    DWORD len1 = GetLengthSid(pSid1);
    DWORD len2 = GetLengthSid(pSid2);
    if (len1 != len2) return FALSE;
    return mem_eq(pSid1, pSid2, len1) ? TRUE : FALSE;
}

WASM_EXPORT BOOL CopySid(DWORD nDestinationSidLength, void *pDestinationSid, const void *pSourceSid) {
    if (!pDestinationSid || !IsValidSid(pSourceSid)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD len = GetLengthSid(pSourceSid);
    if (nDestinationSidLength < len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    mem_copy(pDestinationSid, pSourceSid, len);
    return TRUE;
}

WASM_EXPORT BYTE *GetSidSubAuthorityCount(const void *pSid) {
    if (!IsValidSid(pSid)) return NULL;
    return (BYTE *)pSid + 1;
}

WASM_EXPORT DWORD *GetSidSubAuthority(const void *pSid, DWORD nSubAuthority) {
    if (!IsValidSid(pSid)) return NULL;
    const BYTE *b = (const BYTE *)pSid;
    if (nSubAuthority >= (DWORD)b[1]) return NULL;
    return (DWORD *)((BYTE *)pSid + SID_HEADER_SIZE + nSubAuthority * 4u);
}

WASM_EXPORT SID_IDENTIFIER_AUTHORITY *GetSidIdentifierAuthority(const void *pSid) {
    if (!IsValidSid(pSid)) return NULL;
    return (SID_IDENTIFIER_AUTHORITY *)((BYTE *)pSid + 2);
}

INTERNAL void build_sid_raw(BYTE *out, DWORD auth_hi, DWORD auth_lo, BYTE sub_count, const DWORD *subs) {
    out[0] = SID_REVISION;
    out[1] = sub_count;
    out[2] = (BYTE)((auth_hi >> 8) & 0xFFu);
    out[3] = (BYTE)(auth_hi & 0xFFu);
    out[4] = (BYTE)((auth_lo >> 24) & 0xFFu);
    out[5] = (BYTE)((auth_lo >> 16) & 0xFFu);
    out[6] = (BYTE)((auth_lo >> 8) & 0xFFu);
    out[7] = (BYTE)(auth_lo & 0xFFu);
    for (BYTE i = 0; i < sub_count; i++) {
        write_u32_le(out + SID_HEADER_SIZE + (DWORD)i * 4u, subs[i]);
    }
}

INTERNAL void ensure_domain_sid(void) {
    if (g_domain_init) return;
    DWORD subs[4] = { 21u, 0u, 0u, 0u };
    build_sid_raw(g_domain_sid, 0u, 5u, 4u, subs);
    g_domain_sid_len = GetLengthSid(g_domain_sid);
    g_domain_init = 1u;
}

WASM_EXPORT BOOL sddl_set_domain_sid(const void *sid) {
    if (!IsValidSid(sid)) {
        g_last_error = ERROR_INVALID_SID;
        return FALSE;
    }
    const BYTE *b = (const BYTE *)sid;
    if (b[1] >= SID_MAX_SUB_AUTHORITIES) {
        g_last_error = ERROR_INVALID_SID;
        return FALSE;
    }
    DWORD len = GetLengthSid(sid);
    mem_copy(g_domain_sid, sid, len);
    g_domain_sid_len = len;
    g_domain_init = 1u;
    return TRUE;
}

WASM_EXPORT DWORD sddl_get_domain_sid(void *out_sid, DWORD cap) {
    ensure_domain_sid();
    if (out_sid && cap >= g_domain_sid_len) {
        mem_copy(out_sid, g_domain_sid, g_domain_sid_len);
    }
    return g_domain_sid_len;
}

/* ---- Well-known SID alias table (MS-DTYP 2.5.1.1) ---- */

typedef struct {
    char  alias[3];
    BYTE  is_domain_rel;
    BYTE  sub_count;
    DWORD auth_lo;
    DWORD subs[4];
} WellKnownSid;

static const WellKnownSid g_well_known[] = {
    { "SY", 0u, 1u, 5u,  { 18u, 0u, 0u, 0u } },      /* Local System */
    { "BA", 0u, 2u, 5u,  { 32u, 544u, 0u, 0u } },    /* Builtin Administrators */
    { "BU", 0u, 2u, 5u,  { 32u, 545u, 0u, 0u } },    /* Builtin Users */
    { "BG", 0u, 2u, 5u,  { 32u, 546u, 0u, 0u } },    /* Builtin Guests */
    { "PU", 0u, 2u, 5u,  { 32u, 547u, 0u, 0u } },    /* Power Users */
    { "AO", 0u, 2u, 5u,  { 32u, 548u, 0u, 0u } },    /* Account Operators */
    { "SO", 0u, 2u, 5u,  { 32u, 549u, 0u, 0u } },    /* Server Operators */
    { "PO", 0u, 2u, 5u,  { 32u, 550u, 0u, 0u } },    /* Printer Operators */
    { "BO", 0u, 2u, 5u,  { 32u, 551u, 0u, 0u } },    /* Backup Operators */
    { "RE", 0u, 2u, 5u,  { 32u, 552u, 0u, 0u } },    /* Replicator */
    { "RD", 0u, 2u, 5u,  { 32u, 555u, 0u, 0u } },    /* Remote Desktop Users */
    { "NO", 0u, 2u, 5u,  { 32u, 556u, 0u, 0u } },    /* Network Config Operators */
    { "AU", 0u, 1u, 5u,  { 11u, 0u, 0u, 0u } },      /* Authenticated Users */
    { "WD", 0u, 1u, 1u,  { 0u, 0u, 0u, 0u } },       /* Everyone / World */
    { "IU", 0u, 1u, 5u,  { 4u, 0u, 0u, 0u } },       /* Interactive */
    { "NU", 0u, 1u, 5u,  { 2u, 0u, 0u, 0u } },       /* Network */
    { "SU", 0u, 1u, 5u,  { 6u, 0u, 0u, 0u } },       /* Service */
    { "AN", 0u, 1u, 5u,  { 7u, 0u, 0u, 0u } },       /* Anonymous Logon */
    { "RC", 0u, 1u, 5u,  { 12u, 0u, 0u, 0u } },      /* Restricted Code */
    { "LS", 0u, 1u, 5u,  { 19u, 0u, 0u, 0u } },      /* Local Service */
    { "NS", 0u, 1u, 5u,  { 20u, 0u, 0u, 0u } },      /* Network Service */
    { "WR", 0u, 1u, 5u,  { 33u, 0u, 0u, 0u } },      /* Write Restricted */
    { "CO", 0u, 1u, 3u,  { 0u, 0u, 0u, 0u } },       /* Creator Owner */
    { "CG", 0u, 1u, 3u,  { 1u, 0u, 0u, 0u } },       /* Creator Group */
    { "OW", 0u, 1u, 3u,  { 4u, 0u, 0u, 0u } },       /* Owner Rights */
    { "AC", 0u, 2u, 15u, { 2u, 1u, 0u, 0u } },       /* All Application Packages */
    { "LW", 0u, 1u, 16u, { 4096u, 0u, 0u, 0u } },    /* Low Mandatory Level */
    { "ME", 0u, 1u, 16u, { 8192u, 0u, 0u, 0u } },    /* Medium Mandatory Level */
    { "HI", 0u, 1u, 16u, { 12288u, 0u, 0u, 0u } },   /* High Mandatory Level */
    { "SI", 0u, 1u, 16u, { 16384u, 0u, 0u, 0u } },   /* System Mandatory Level */
    /* Domain-relative well-known aliases */
    { "LA", 1u, 1u, 5u,  { 500u, 0u, 0u, 0u } },     /* Local Administrator */
    { "LG", 1u, 1u, 5u,  { 501u, 0u, 0u, 0u } },     /* Local Guest */
    { "RO", 1u, 1u, 5u,  { 498u, 0u, 0u, 0u } },     /* Enterprise Read-Only DCs */
    { "DA", 1u, 1u, 5u,  { 512u, 0u, 0u, 0u } },     /* Domain Admins */
    { "DU", 1u, 1u, 5u,  { 513u, 0u, 0u, 0u } },     /* Domain Users */
    { "DG", 1u, 1u, 5u,  { 514u, 0u, 0u, 0u } },     /* Domain Guests */
    { "DC", 1u, 1u, 5u,  { 515u, 0u, 0u, 0u } },     /* Domain Computers */
    { "DD", 1u, 1u, 5u,  { 516u, 0u, 0u, 0u } },     /* Domain Controllers */
    { "SA", 1u, 1u, 5u,  { 518u, 0u, 0u, 0u } },     /* Schema Admins */
    { "EA", 1u, 1u, 5u,  { 519u, 0u, 0u, 0u } },     /* Enterprise Admins */
    { "PA", 1u, 1u, 5u,  { 520u, 0u, 0u, 0u } },     /* Group Policy Creator Owners */
};

#define WELL_KNOWN_COUNT (sizeof(g_well_known) / sizeof(g_well_known[0]))

INTERNAL int build_alias_sid(const WellKnownSid *wk, BYTE *out, DWORD *out_len) {
    if (!wk->is_domain_rel) {
        build_sid_raw(out, 0u, wk->auth_lo, wk->sub_count, wk->subs);
        *out_len = GetLengthSid(out);
        return 1;
    }
    ensure_domain_sid();
    BYTE dcount = g_domain_sid[1];
    if (dcount >= SID_MAX_SUB_AUTHORITIES) return 0;
    mem_copy(out, g_domain_sid, g_domain_sid_len);
    out[1] = (BYTE)(dcount + 1u);
    write_u32_le(out + SID_HEADER_SIZE + (DWORD)dcount * 4u, wk->subs[0]);
    *out_len = SID_HEADER_SIZE + ((DWORD)out[1] * 4u);
    return 1;
}

WASM_EXPORT BOOL sddl_lookup_alias(LPCSTR alias, void *out_sid, DWORD *out_len) {
    if (!alias || !out_sid || !out_len) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    char c0 = to_upper_a((BYTE)alias[0]);
    char c1 = to_upper_a((BYTE)alias[1]);
    if (c0 == '\0' || c1 == '\0' || alias[2] != '\0') {
        g_last_error = ERROR_INVALID_SID;
        return FALSE;
    }
    for (size_t i = 0; i < WELL_KNOWN_COUNT; i++) {
        if (g_well_known[i].alias[0] == c0 && g_well_known[i].alias[1] == c1) {
            BYTE tmp[MAX_SID_SIZE];
            DWORD len = 0u;
            if (!build_alias_sid(&g_well_known[i], tmp, &len)) {
                g_last_error = ERROR_INVALID_SID;
                return FALSE;
            }
            if (*out_len < len) {
                *out_len = len;
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return FALSE;
            }
            mem_copy(out_sid, tmp, len);
            *out_len = len;
            return TRUE;
        }
    }
    g_last_error = ERROR_NONE_MAPPED;
    return FALSE;
}

WASM_EXPORT BOOL sddl_find_alias(const void *sid, LPSTR out_alias) {
    if (!IsValidSid(sid) || !out_alias) {
        return FALSE;
    }
    BYTE tmp[MAX_SID_SIZE];
    DWORD len = 0u;
    for (size_t i = 0; i < WELL_KNOWN_COUNT; i++) {
        if (build_alias_sid(&g_well_known[i], tmp, &len)) {
            if (EqualSid(sid, tmp)) {
                out_alias[0] = g_well_known[i].alias[0];
                out_alias[1] = g_well_known[i].alias[1];
                out_alias[2] = '\0';
                return TRUE;
            }
        }
    }
    return FALSE;
}

/* ---- SID parsing & formatting ---- */

INTERNAL int parse_sid_str(const char *s, size_t len, BYTE *out_sid, DWORD *out_len) {
    if (!s || len == 0u) return 0;

    /* 2-char well-known alias */
    if (len == 2u) {
        char a[3] = { s[0], s[1], '\0' };
        DWORD cap = MAX_SID_SIZE;
        if (sddl_lookup_alias(a, out_sid, &cap)) {
            *out_len = cap;
            return 1;
        }
        return 0;
    }

    /* Numeric S-<rev>-<auth>-<sub0>-... */
    if (len < 5u) return 0;
    if (to_upper_a((BYTE)s[0]) != 'S' || s[1] != '-') return 0;

    size_t i = 2u;
    /* Parse revision (must be 1) */
    DWORD rev = 0u;
    if (i >= len || !is_digit_a((BYTE)s[i])) return 0;
    while (i < len && is_digit_a((BYTE)s[i])) {
        DWORD d = (DWORD)(s[i] - '0');
        if (rev > (0xFFFFFFFFu - d) / 10u) return 0;
        rev = rev * 10u + d;
        i++;
    }
    if (rev != 1u || i >= len || s[i] != '-') return 0;
    i++;

    /* Parse 48-bit identifier authority (decimal or 0x hex) */
    ULONGLONG auth = 0u;
    if (i + 2u <= len && s[i] == '0' && (s[i + 1u] == 'x' || s[i + 1u] == 'X')) {
        i += 2u;
        int digits = 0;
        while (i < len && s[i] != '-') {
            int hv = hex_val((BYTE)s[i]);
            if (hv < 0 || digits >= 12) return 0;
            auth = (auth << 4) | (ULONGLONG)hv;
            digits++;
            i++;
        }
        if (digits == 0) return 0;
    } else {
        int digits = 0;
        while (i < len && s[i] != '-') {
            if (!is_digit_a((BYTE)s[i])) return 0;
            ULONGLONG d = (ULONGLONG)(s[i] - '0');
            if (auth > (0x0000FFFFFFFFFFFFULL - d) / 10ULL) return 0;
            auth = auth * 10ULL + d;
            digits++;
            i++;
        }
        if (digits == 0) return 0;
    }

    if (auth > 0x0000FFFFFFFFFFFFULL) return 0;

    /* Parse subauthorities */
    DWORD subs[SID_MAX_SUB_AUTHORITIES];
    BYTE sub_count = 0u;
    while (i < len) {
        if (s[i] != '-') return 0;
        i++;
        if (i >= len || !is_digit_a((BYTE)s[i])) return 0;
        if (sub_count >= SID_MAX_SUB_AUTHORITIES) return 0;
        DWORD v = 0u;
        while (i < len && s[i] != '-') {
            if (!is_digit_a((BYTE)s[i])) return 0;
            DWORD d = (DWORD)(s[i] - '0');
            if (v > (0xFFFFFFFFu - d) / 10u) return 0;
            v = v * 10u + d;
            i++;
        }
        subs[sub_count++] = v;
    }

    build_sid_raw(out_sid, (DWORD)(auth >> 32), (DWORD)(auth & 0xFFFFFFFFULL), sub_count, subs);
    *out_len = GetLengthSid(out_sid);
    return 1;
}

INTERNAL int format_sid_str(const BYTE *sid, char *buf, size_t cap, size_t *pos, int use_alias) {
    if (!IsValidSid(sid)) return 0;

    if (use_alias) {
        char alias[3];
        if (sddl_find_alias(sid, alias)) {
            return append_str(buf, cap, pos, alias);
        }
    }

    BYTE sub_count = sid[1];
    ULONGLONG auth = ((ULONGLONG)sid[2] << 40) |
                     ((ULONGLONG)sid[3] << 32) |
                     ((ULONGLONG)sid[4] << 24) |
                     ((ULONGLONG)sid[5] << 16) |
                     ((ULONGLONG)sid[6] << 8) |
                     ((ULONGLONG)sid[7]);

    if (!append_str(buf, cap, pos, "S-1-")) return 0;
    if (auth <= 0xFFFFFFFFULL) {
        if (!append_u32_dec(buf, cap, pos, (DWORD)auth)) return 0;
    } else {
        if (!append_u64_hex(buf, cap, pos, auth)) return 0;
    }

    for (BYTE i = 0; i < sub_count; i++) {
        DWORD sub = read_u32_le(sid + SID_HEADER_SIZE + (DWORD)i * 4u);
        if (!append_char(buf, cap, pos, '-')) return 0;
        if (!append_u32_dec(buf, cap, pos, sub)) return 0;
    }
    return 1;
}

WASM_EXPORT BOOL ConvertStringSidToSidA(LPCSTR StringSid, void **Sid) {
    if (!StringSid || !Sid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *Sid = NULL;
    BYTE tmp[MAX_SID_SIZE];
    DWORD len = 0u;
    if (!parse_sid_str(StringSid, str_len_a(StringSid), tmp, &len)) {
        g_last_error = ERROR_INVALID_SID;
        return FALSE;
    }
    void *mem = pool_alloc(len);
    if (!mem) return FALSE;
    mem_copy(mem, tmp, len);
    *Sid = mem;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ConvertStringSidToSidW(LPCWSTR StringSid, void **Sid) {
    if (!StringSid || !Sid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!narrow_from_wstr(StringSid, g_conv_buf, sizeof(g_conv_buf))) {
        g_last_error = ERROR_INVALID_SID;
        return FALSE;
    }
    return ConvertStringSidToSidA(g_conv_buf, Sid);
}

WASM_EXPORT BOOL ConvertSidToStringSidA(const void *Sid, LPSTR *StringSid) {
    if (!Sid || !StringSid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *StringSid = NULL;
    size_t pos = 0u;
    g_fmt_buf[0] = '\0';
    if (!format_sid_str((const BYTE *)Sid, g_fmt_buf, sizeof(g_fmt_buf), &pos, 0)) {
        g_last_error = ERROR_INVALID_SID;
        return FALSE;
    }
    DWORD bytes = (DWORD)(pos + 1u);
    char *mem = (char *)pool_alloc(bytes);
    if (!mem) return FALSE;
    mem_copy(mem, g_fmt_buf, bytes);
    *StringSid = mem;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ConvertSidToStringSidW(const void *Sid, LPWSTR *StringSid) {
    if (!Sid || !StringSid) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *StringSid = NULL;
    size_t pos = 0u;
    g_fmt_buf[0] = '\0';
    if (!format_sid_str((const BYTE *)Sid, g_fmt_buf, sizeof(g_fmt_buf), &pos, 0)) {
        g_last_error = ERROR_INVALID_SID;
        return FALSE;
    }
    DWORD chars = (DWORD)(pos + 1u);
    WCHAR *mem = (WCHAR *)pool_alloc(chars * sizeof(WCHAR));
    if (!mem) return FALSE;
    widen_from_astr(g_fmt_buf, mem, chars);
    *StringSid = mem;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- GUID parsing & formatting ---- */

INTERNAL int read_hex_n(const char *s, size_t count, DWORD *out) {
    DWORD v = 0u;
    for (size_t i = 0; i < count; i++) {
        int hv = hex_val((BYTE)s[i]);
        if (hv < 0) return 0;
        v = (v << 4) | (DWORD)hv;
    }
    *out = v;
    return 1;
}

WASM_EXPORT BOOL sddl_parse_guid(LPCSTR s, void *out_guid) {
    if (!s || !out_guid) return FALSE;
    size_t len = str_len_a(s);
    if (len != 36u) return FALSE;
    if (s[8] != '-' || s[13] != '-' || s[18] != '-' || s[23] != '-') return FALSE;

    DWORD d1 = 0u, d2 = 0u, d3 = 0u;
    if (!read_hex_n(s, 8u, &d1)) return FALSE;
    if (!read_hex_n(s + 9u, 4u, &d2)) return FALSE;
    if (!read_hex_n(s + 14u, 4u, &d3)) return FALSE;

    BYTE d4[8];
    DWORD b = 0u;
    if (!read_hex_n(s + 19u, 2u, &b)) return FALSE; d4[0] = (BYTE)b;
    if (!read_hex_n(s + 21u, 2u, &b)) return FALSE; d4[1] = (BYTE)b;
    for (int i = 0; i < 6; i++) {
        if (!read_hex_n(s + 24u + (size_t)i * 2u, 2u, &b)) return FALSE;
        d4[2 + i] = (BYTE)b;
    }

    BYTE *p = (BYTE *)out_guid;
    write_u32_le(p, d1);
    write_u16_le(p + 4, (WORD)d2);
    write_u16_le(p + 6, (WORD)d3);
    mem_copy(p + 8, d4, 8u);
    return TRUE;
}

WASM_EXPORT BOOL sddl_format_guid(const void *guid, LPSTR out_buf, DWORD out_cap) {
    if (!guid || !out_buf || out_cap < 37u) return FALSE;
    const BYTE *p = (const BYTE *)guid;
    DWORD d1 = read_u32_le(p);
    WORD d2 = read_u16_le(p + 4);
    WORD d3 = read_u16_le(p + 6);
    size_t pos = 0u;
    out_buf[0] = '\0';
    append_hex_fixed(out_buf, out_cap, &pos, d1, 8);
    append_char(out_buf, out_cap, &pos, '-');
    append_hex_fixed(out_buf, out_cap, &pos, d2, 4);
    append_char(out_buf, out_cap, &pos, '-');
    append_hex_fixed(out_buf, out_cap, &pos, d3, 4);
    append_char(out_buf, out_cap, &pos, '-');
    append_hex_fixed(out_buf, out_cap, &pos, p[8], 2);
    append_hex_fixed(out_buf, out_cap, &pos, p[9], 2);
    append_char(out_buf, out_cap, &pos, '-');
    for (int i = 2; i < 8; i++) {
        append_hex_fixed(out_buf, out_cap, &pos, p[8 + i], 2);
    }
    return TRUE;
}

/* ---- ACE type / flag / rights token tables ---- */

typedef struct {
    char tok[3];
    BYTE val;
} TokenU8;

typedef struct {
    char  tok[3];
    DWORD val;
} TokenU32;

static const TokenU8 g_ace_types[] = {
    { "A",  ACCESS_ALLOWED_ACE_TYPE },
    { "D",  ACCESS_DENIED_ACE_TYPE },
    { "AU", SYSTEM_AUDIT_ACE_TYPE },
    { "AL", SYSTEM_ALARM_ACE_TYPE },
    { "OA", ACCESS_ALLOWED_OBJECT_ACE_TYPE },
    { "OD", ACCESS_DENIED_OBJECT_ACE_TYPE },
    { "OU", SYSTEM_AUDIT_OBJECT_ACE_TYPE },
    { "OL", SYSTEM_ALARM_OBJECT_ACE_TYPE },
    { "XA", ACCESS_ALLOWED_CALLBACK_ACE_TYPE },
    { "XD", ACCESS_DENIED_CALLBACK_ACE_TYPE },
    { "XU", SYSTEM_AUDIT_CALLBACK_ACE_TYPE },
    { "ZA", ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE },
    { "ML", SYSTEM_MANDATORY_LABEL_ACE_TYPE },
};
#define ACE_TYPE_COUNT (sizeof(g_ace_types) / sizeof(g_ace_types[0]))

static const TokenU8 g_ace_flags[] = {
    { "CI", CONTAINER_INHERIT_ACE },
    { "OI", OBJECT_INHERIT_ACE },
    { "NP", NO_PROPAGATE_INHERIT_ACE },
    { "IO", INHERIT_ONLY_ACE },
    { "ID", INHERITED_ACE },
    { "SA", SUCCESSFUL_ACCESS_ACE_FLAG },
    { "FA", FAILED_ACCESS_ACE_FLAG },
};
#define ACE_FLAG_COUNT (sizeof(g_ace_flags) / sizeof(g_ace_flags[0]))

static const TokenU32 g_ace_rights[] = {
    { "GA", RIGHT_GA },
    { "GR", RIGHT_GR },
    { "GW", RIGHT_GW },
    { "GX", RIGHT_GX },
    { "RC", RIGHT_RC },
    { "SD", RIGHT_SD },
    { "WD", RIGHT_WD },
    { "WO", RIGHT_WO },
    { "RP", RIGHT_RP },
    { "WP", RIGHT_WP },
    { "CC", RIGHT_CC },
    { "DC", RIGHT_DC },
    { "LC", RIGHT_LC },
    { "SW", RIGHT_SW },
    { "LO", RIGHT_LO },
    { "DT", RIGHT_DT },
    { "CR", RIGHT_CR },
    { "FA", RIGHT_FA },
    { "FR", RIGHT_FR },
    { "FW", RIGHT_FW },
    { "FX", RIGHT_FX },
    { "KA", RIGHT_KA },
    { "KR", RIGHT_KR },
    { "KW", RIGHT_KW },
    { "KX", RIGHT_KX },
    { "NW", RIGHT_NW },
    { "NX", RIGHT_NX },
    { "NR", RIGHT_NR },
};
#define ACE_RIGHT_COUNT (sizeof(g_ace_rights) / sizeof(g_ace_rights[0]))

INTERNAL int is_object_ace_type(BYTE t) {
    return (t == ACCESS_ALLOWED_OBJECT_ACE_TYPE ||
            t == ACCESS_DENIED_OBJECT_ACE_TYPE ||
            t == SYSTEM_AUDIT_OBJECT_ACE_TYPE ||
            t == SYSTEM_ALARM_OBJECT_ACE_TYPE ||
            t == ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE);
}

INTERNAL int parse_ace_type_tok(const char *s, size_t len, BYTE *out) {
    if (len == 0u || len > 2u) return 0;
    char c0 = to_upper_a((BYTE)s[0]);
    char c1 = (len == 2u) ? to_upper_a((BYTE)s[1]) : '\0';
    for (size_t i = 0; i < ACE_TYPE_COUNT; i++) {
        if (g_ace_types[i].tok[0] == c0 && g_ace_types[i].tok[1] == c1) {
            *out = g_ace_types[i].val;
            return 1;
        }
    }
    return 0;
}

INTERNAL const char *format_ace_type_tok(BYTE t) {
    for (size_t i = 0; i < ACE_TYPE_COUNT; i++) {
        if (g_ace_types[i].val == t) return g_ace_types[i].tok;
    }
    return NULL;
}

INTERNAL int parse_ace_flags_tok(const char *s, size_t len, BYTE *out) {
    BYTE flags = 0u;
    if ((len & 1u) != 0u) return 0;
    for (size_t p = 0; p < len; p += 2u) {
        char c0 = to_upper_a((BYTE)s[p]);
        char c1 = to_upper_a((BYTE)s[p + 1u]);
        int matched = 0;
        for (size_t i = 0; i < ACE_FLAG_COUNT; i++) {
            if (g_ace_flags[i].tok[0] == c0 && g_ace_flags[i].tok[1] == c1) {
                flags = (BYTE)(flags | g_ace_flags[i].val);
                matched = 1;
                break;
            }
        }
        if (!matched) return 0;
    }
    *out = flags;
    return 1;
}

INTERNAL int format_ace_flags_tok(BYTE flags, char *buf, size_t cap, size_t *pos) {
    for (size_t i = 0; i < ACE_FLAG_COUNT; i++) {
        if ((flags & g_ace_flags[i].val) != 0u) {
            if (!append_str(buf, cap, pos, g_ace_flags[i].tok)) return 0;
        }
    }
    return 1;
}

INTERNAL int parse_rights_slice(const char *s, size_t len, DWORD *out) {
    if (len == 0u) {
        *out = 0u;
        return 1;
    }
    /* Hex literal 0x... */
    if (len > 2u && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) {
        DWORD v = 0u;
        if (len - 2u > 8u) return 0;
        for (size_t i = 2u; i < len; i++) {
            int hv = hex_val((BYTE)s[i]);
            if (hv < 0) return 0;
            v = (v << 4) | (DWORD)hv;
        }
        *out = v;
        return 1;
    }
    /* Decimal literal */
    if (is_digit_a((BYTE)s[0])) {
        DWORD v = 0u;
        for (size_t i = 0u; i < len; i++) {
            if (!is_digit_a((BYTE)s[i])) return 0;
            DWORD d = (DWORD)(s[i] - '0');
            if (v > (0xFFFFFFFFu - d) / 10u) return 0;
            v = v * 10u + d;
        }
        *out = v;
        return 1;
    }
    /* Concatenated 2-char rights tokens */
    if ((len & 1u) != 0u) return 0;
    DWORD mask = 0u;
    for (size_t p = 0; p < len; p += 2u) {
        char c0 = to_upper_a((BYTE)s[p]);
        char c1 = to_upper_a((BYTE)s[p + 1u]);
        int matched = 0;
        for (size_t i = 0; i < ACE_RIGHT_COUNT; i++) {
            if (g_ace_rights[i].tok[0] == c0 && g_ace_rights[i].tok[1] == c1) {
                mask |= g_ace_rights[i].val;
                matched = 1;
                break;
            }
        }
        if (!matched) return 0;
    }
    *out = mask;
    return 1;
}

INTERNAL int format_rights_mask(DWORD mask, BYTE ace_type, char *buf, size_t cap, size_t *pos) {
    if (mask == 0u) return 1;

    /* Mandatory label ACE uses NW/NX/NR bits */
    if (ace_type == SYSTEM_MANDATORY_LABEL_ACE_TYPE) {
        DWORD rem = mask;
        if (rem & RIGHT_NW) { if (!append_str(buf, cap, pos, "NW")) return 0; rem &= ~RIGHT_NW; }
        if (rem & RIGHT_NX) { if (!append_str(buf, cap, pos, "NX")) return 0; rem &= ~RIGHT_NX; }
        if (rem & RIGHT_NR) { if (!append_str(buf, cap, pos, "NR")) return 0; rem &= ~RIGHT_NR; }
        if (rem != 0u) return append_u64_hex(buf, cap, pos, rem);
        return 1;
    }

    /* Emit well-known composite masks only when exact to guarantee round-trip */
    if (mask == RIGHT_FA) return append_str(buf, cap, pos, "FA");
    if (mask == RIGHT_FR) return append_str(buf, cap, pos, "FR");
    if (mask == RIGHT_FW) return append_str(buf, cap, pos, "FW");
    if (mask == RIGHT_FX) return append_str(buf, cap, pos, "FX");
    if (mask == RIGHT_KA) return append_str(buf, cap, pos, "KA");
    if (mask == RIGHT_KR) return append_str(buf, cap, pos, "KR");
    if (mask == RIGHT_KW) return append_str(buf, cap, pos, "KW");

    /* Individual single-bit tokens */
    static const TokenU32 single_bits[] = {
        { "GA", RIGHT_GA }, { "GR", RIGHT_GR }, { "GW", RIGHT_GW }, { "GX", RIGHT_GX },
        { "RC", RIGHT_RC }, { "SD", RIGHT_SD }, { "WD", RIGHT_WD }, { "WO", RIGHT_WO },
        { "CC", RIGHT_CC }, { "DC", RIGHT_DC }, { "LC", RIGHT_LC }, { "SW", RIGHT_SW },
        { "RP", RIGHT_RP }, { "WP", RIGHT_WP }, { "DT", RIGHT_DT }, { "LO", RIGHT_LO },
        { "CR", RIGHT_CR },
    };
    DWORD rem = mask;
    size_t start_pos = *pos;
    for (size_t i = 0; i < sizeof(single_bits) / sizeof(single_bits[0]); i++) {
        if ((rem & single_bits[i].val) == single_bits[i].val) {
            rem &= ~single_bits[i].val;
        }
    }
    /* If unknown bits remain, emit exact hex for unambiguous round-trip */
    if (rem != 0u) {
        *pos = start_pos;
        buf[*pos] = '\0';
        return append_u64_hex(buf, cap, pos, mask);
    }
    for (size_t i = 0; i < sizeof(single_bits) / sizeof(single_bits[0]); i++) {
        if ((mask & single_bits[i].val) == single_bits[i].val) {
            if (!append_str(buf, cap, pos, single_bits[i].tok)) return 0;
        }
    }
    return 1;
}

WASM_EXPORT BOOL sddl_parse_rights(LPCSTR rights_str, DWORD *out_mask) {
    if (!rights_str || !out_mask) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!parse_rights_slice(rights_str, str_len_a(rights_str), out_mask)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL sddl_format_rights(DWORD mask, BYTE ace_type, LPSTR out_buf, DWORD out_cap) {
    if (!out_buf || out_cap == 0u) return FALSE;
    size_t pos = 0u;
    out_buf[0] = '\0';
    return format_rights_mask(mask, ace_type, out_buf, out_cap, &pos) ? TRUE : FALSE;
}

/* ---- ACE string parsing & formatting ---- */

INTERNAL int parse_single_ace(const char *s, size_t len, BYTE *out_ace, DWORD out_cap, DWORD *out_size) {
    if (len < 7u || s[0] != '(' || s[len - 1u] != ')') return 0;
    const char *fields[6];
    size_t flens[6];
    int nf = 0;
    size_t start = 1u;
    for (size_t i = 1u; i < len - 1u; i++) {
        if (s[i] == ';') {
            if (nf >= 5) return 0;
            fields[nf] = s + start;
            flens[nf] = i - start;
            nf++;
            start = i + 1u;
        }
    }
    if (nf != 5) return 0;
    fields[5] = s + start;
    flens[5] = (len - 1u) - start;

    BYTE ace_type = 0u;
    BYTE ace_flags = 0u;
    DWORD mask = 0u;
    BYTE obj_guid[16];
    BYTE inh_guid[16];
    DWORD obj_flags = 0u;
    BYTE sid[MAX_SID_SIZE];
    DWORD sid_len = 0u;

    if (!parse_ace_type_tok(fields[0], flens[0], &ace_type)) return 0;
    if (!parse_ace_flags_tok(fields[1], flens[1], &ace_flags)) return 0;
    if (!parse_rights_slice(fields[2], flens[2], &mask)) return 0;

    if (flens[3] > 0u) {
        char gbuf[40];
        if (flens[3] != 36u) return 0;
        mem_copy(gbuf, fields[3], 36u);
        gbuf[36] = '\0';
        if (!sddl_parse_guid(gbuf, obj_guid)) return 0;
        obj_flags |= ACE_OBJECT_TYPE_PRESENT;
    }
    if (flens[4] > 0u) {
        char gbuf[40];
        if (flens[4] != 36u) return 0;
        mem_copy(gbuf, fields[4], 36u);
        gbuf[36] = '\0';
        if (!sddl_parse_guid(gbuf, inh_guid)) return 0;
        obj_flags |= ACE_INHERITED_OBJECT_TYPE_PRESENT;
    }
    if (!parse_sid_str(fields[5], flens[5], sid, &sid_len)) return 0;

    /* Encode binary ACE */
    DWORD size = 0u;
    if (is_object_ace_type(ace_type) || obj_flags != 0u) {
        size = 4u + 4u + 4u; /* ACE_HEADER + Mask + Flags */
        if (obj_flags & ACE_OBJECT_TYPE_PRESENT) size += 16u;
        if (obj_flags & ACE_INHERITED_OBJECT_TYPE_PRESENT) size += 16u;
        size += sid_len;
        size = align4(size);
        if (size > out_cap || size > 0xFFFFu) return 0;
        mem_zero(out_ace, size);
        out_ace[0] = ace_type;
        out_ace[1] = ace_flags;
        write_u16_le(out_ace + 2, (WORD)size);
        write_u32_le(out_ace + 4, mask);
        write_u32_le(out_ace + 8, obj_flags);
        DWORD off = 12u;
        if (obj_flags & ACE_OBJECT_TYPE_PRESENT) {
            mem_copy(out_ace + off, obj_guid, 16u);
            off += 16u;
        }
        if (obj_flags & ACE_INHERITED_OBJECT_TYPE_PRESENT) {
            mem_copy(out_ace + off, inh_guid, 16u);
            off += 16u;
        }
        mem_copy(out_ace + off, sid, sid_len);
    } else {
        size = align4(8u + sid_len); /* ACE_HEADER + Mask + SID */
        if (size > out_cap || size > 0xFFFFu) return 0;
        mem_zero(out_ace, size);
        out_ace[0] = ace_type;
        out_ace[1] = ace_flags;
        write_u16_le(out_ace + 2, (WORD)size);
        write_u32_le(out_ace + 4, mask);
        mem_copy(out_ace + 8, sid, sid_len);
    }
    *out_size = size;
    return 1;
}

INTERNAL int format_single_ace(const BYTE *ace, DWORD ace_size, char *buf, size_t cap, size_t *pos, int use_alias) {
    if (ace_size < 16u) return 0;
    BYTE ace_type = ace[0];
    BYTE ace_flags = ace[1];
    WORD stored_size = read_u16_le(ace + 2);
    if (stored_size > ace_size || stored_size < 16u) return 0;

    const char *type_tok = format_ace_type_tok(ace_type);
    if (!type_tok) return 0;

    DWORD mask = read_u32_le(ace + 4);
    const BYTE *sid_ptr = NULL;
    const BYTE *obj_guid = NULL;
    const BYTE *inh_guid = NULL;

    if (is_object_ace_type(ace_type)) {
        if (stored_size < 20u) return 0;
        DWORD obj_flags = read_u32_le(ace + 8);
        DWORD off = 12u;
        if (obj_flags & ACE_OBJECT_TYPE_PRESENT) {
            if (off + 16u > stored_size) return 0;
            obj_guid = ace + off;
            off += 16u;
        }
        if (obj_flags & ACE_INHERITED_OBJECT_TYPE_PRESENT) {
            if (off + 16u > stored_size) return 0;
            inh_guid = ace + off;
            off += 16u;
        }
        if (off + SID_HEADER_SIZE > stored_size) return 0;
        sid_ptr = ace + off;
    } else {
        sid_ptr = ace + 8;
    }

    if (!IsValidSid(sid_ptr)) return 0;
    DWORD sid_len = GetLengthSid(sid_ptr);
    if ((DWORD)(sid_ptr - ace) + sid_len > stored_size) return 0;

    if (!append_char(buf, cap, pos, '(')) return 0;
    if (!append_str(buf, cap, pos, type_tok)) return 0;
    if (!append_char(buf, cap, pos, ';')) return 0;
    if (!format_ace_flags_tok(ace_flags, buf, cap, pos)) return 0;
    if (!append_char(buf, cap, pos, ';')) return 0;
    if (!format_rights_mask(mask, ace_type, buf, cap, pos)) return 0;
    if (!append_char(buf, cap, pos, ';')) return 0;
    if (obj_guid) {
        char gbuf[40];
        if (!sddl_format_guid(obj_guid, gbuf, sizeof(gbuf))) return 0;
        if (!append_str(buf, cap, pos, gbuf)) return 0;
    }
    if (!append_char(buf, cap, pos, ';')) return 0;
    if (inh_guid) {
        char gbuf[40];
        if (!sddl_format_guid(inh_guid, gbuf, sizeof(gbuf))) return 0;
        if (!append_str(buf, cap, pos, gbuf)) return 0;
    }
    if (!append_char(buf, cap, pos, ';')) return 0;
    if (!format_sid_str(sid_ptr, buf, cap, pos, use_alias)) return 0;
    if (!append_char(buf, cap, pos, ')')) return 0;
    return 1;
}

WASM_EXPORT BOOL sddl_parse_ace_string(LPCSTR ace_str, void *out_ace, DWORD *out_size) {
    if (!ace_str || !out_ace || !out_size) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    DWORD cap = *out_size;
    DWORD sz = 0u;
    if (!parse_single_ace(ace_str, str_len_a(ace_str), (BYTE *)out_ace, cap, &sz)) {
        g_last_error = ERROR_INVALID_ACL;
        return FALSE;
    }
    *out_size = sz;
    return TRUE;
}

WASM_EXPORT BOOL sddl_format_ace(const void *ace, DWORD ace_size, LPSTR out_buf, DWORD out_cap, BYTE use_alias) {
    if (!ace || !out_buf || out_cap == 0u) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    size_t pos = 0u;
    out_buf[0] = '\0';
    if (!format_single_ace((const BYTE *)ace, ace_size, out_buf, out_cap, &pos, use_alias != 0u)) {
        g_last_error = ERROR_INVALID_ACL;
        return FALSE;
    }
    return TRUE;
}

/* ---- ACL parsing & formatting ---- */

INTERNAL int parse_acl_section(const char *s, size_t len, int is_sacl, WORD *out_ctrl_flags,
                               BYTE *out_acl, DWORD out_cap, DWORD *out_acl_len, int *out_present) {
    *out_present = 1;
    *out_acl_len = 0u;

    /* Parse optional control prefix: P, AR, AI before first '(' */
    size_t i = 0u;
    while (i < len && s[i] != '(') {
        char c0 = to_upper_a((BYTE)s[i]);
        if (c0 == 'P') {
            *out_ctrl_flags |= is_sacl ? SE_SACL_PROTECTED : SE_DACL_PROTECTED;
            i++;
        } else if (i + 1u < len && c0 == 'A' && to_upper_a((BYTE)s[i + 1u]) == 'R') {
            *out_ctrl_flags |= is_sacl ? SE_SACL_AUTO_INHERIT_REQ : SE_DACL_AUTO_INHERIT_REQ;
            i += 2u;
        } else if (i + 1u < len && c0 == 'A' && to_upper_a((BYTE)s[i + 1u]) == 'I') {
            *out_ctrl_flags |= is_sacl ? SE_SACL_AUTO_INHERITED : SE_DACL_AUTO_INHERITED;
            i += 2u;
        } else {
            return 0;
        }
    }

    if (out_cap < ACL_HEADER_SIZE) return 0;
    mem_zero(out_acl, ACL_HEADER_SIZE);
    DWORD off = ACL_HEADER_SIZE;
    WORD ace_count = 0u;
    BYTE rev = ACL_REVISION;

    while (i < len) {
        if (s[i] != '(') return 0;
        size_t close = i + 1u;
        while (close < len && s[close] != ')') close++;
        if (close >= len) return 0;
        DWORD ace_sz = 0u;
        if (!parse_single_ace(s + i, (close - i) + 1u, out_acl + off, out_cap - off, &ace_sz)) {
            return 0;
        }
        if (is_object_ace_type(out_acl[off])) {
            rev = ACL_REVISION_DS;
        }
        off += ace_sz;
        ace_count++;
        i = close + 1u;
    }

    off = align4(off);
    if (off > 0xFFFFu || off > out_cap) return 0;

    out_acl[0] = rev;
    out_acl[1] = 0u;
    write_u16_le(out_acl + 2, (WORD)off);
    write_u16_le(out_acl + 4, ace_count);
    write_u16_le(out_acl + 6, 0u);
    *out_acl_len = off;
    return 1;
}

INTERNAL int is_valid_acl_buf(const BYTE *acl, DWORD max_len) {
    if (!acl || max_len < ACL_HEADER_SIZE) return 0;
    BYTE rev = acl[0];
    if (rev != ACL_REVISION && rev != ACL_REVISION_DS) return 0;
    WORD acl_size = read_u16_le(acl + 2);
    if (acl_size < ACL_HEADER_SIZE || acl_size > max_len) return 0;
    WORD ace_count = read_u16_le(acl + 4);
    DWORD off = ACL_HEADER_SIZE;
    for (WORD i = 0; i < ace_count; i++) {
        if (off + ACE_HEADER_SIZE > acl_size) return 0;
        WORD ace_sz = read_u16_le(acl + off + 2);
        if (ace_sz < ACE_HEADER_SIZE || off + ace_sz > acl_size) return 0;
        off += ace_sz;
    }
    return 1;
}

INTERNAL int format_acl_section(const BYTE *acl, DWORD max_len, WORD ctrl, int is_sacl,
                              char *buf, size_t cap, size_t *pos, int use_alias) {
    if (is_sacl) {
        if (ctrl & SE_SACL_PROTECTED)        { if (!append_char(buf, cap, pos, 'P')) return 0; }
        if (ctrl & SE_SACL_AUTO_INHERIT_REQ) { if (!append_str(buf, cap, pos, "AR")) return 0; }
        if (ctrl & SE_SACL_AUTO_INHERITED)   { if (!append_str(buf, cap, pos, "AI")) return 0; }
    } else {
        if (ctrl & SE_DACL_PROTECTED)        { if (!append_char(buf, cap, pos, 'P')) return 0; }
        if (ctrl & SE_DACL_AUTO_INHERIT_REQ) { if (!append_str(buf, cap, pos, "AR")) return 0; }
        if (ctrl & SE_DACL_AUTO_INHERITED)   { if (!append_str(buf, cap, pos, "AI")) return 0; }
    }
    if (!acl) return 1;
    if (!is_valid_acl_buf(acl, max_len)) return 0;
    WORD ace_count = read_u16_le(acl + 4);
    DWORD off = ACL_HEADER_SIZE;
    for (WORD i = 0; i < ace_count; i++) {
        WORD ace_sz = read_u16_le(acl + off + 2);
        if (!format_single_ace(acl + off, ace_sz, buf, cap, pos, use_alias)) return 0;
        off += ace_sz;
    }
    return 1;
}

/* ---- SECURITY_DESCRIPTOR validation ---- */

WASM_EXPORT BOOL IsValidSecurityDescriptor(const void *pSD) {
    if (!pSD) return FALSE;
    const BYTE *sd = (const BYTE *)pSD;
    if (sd[0] != SECURITY_DESCRIPTOR_REVISION) return FALSE;
    return TRUE;
}

WASM_EXPORT DWORD GetSecurityDescriptorLength(const void *pSD) {
    if (!IsValidSecurityDescriptor(pSD)) return 0u;
    const BYTE *sd = (const BYTE *)pSD;
    WORD ctrl = read_u16_le(sd + 2);
    if ((ctrl & SE_SELF_RELATIVE) == 0u) return SECURITY_DESCRIPTOR_MIN_LEN;

    DWORD max_end = SECURITY_DESCRIPTOR_MIN_LEN;
    DWORD owner = read_u32_le(sd + 4);
    DWORD group = read_u32_le(sd + 8);
    DWORD sacl  = read_u32_le(sd + 12);
    DWORD dacl  = read_u32_le(sd + 16);

    if (owner != 0u) {
        if (owner < SECURITY_DESCRIPTOR_MIN_LEN || !IsValidSid(sd + owner)) return 0u;
        DWORD end = owner + GetLengthSid(sd + owner);
        if (end > max_end) max_end = end;
    }
    if (group != 0u) {
        if (group < SECURITY_DESCRIPTOR_MIN_LEN || !IsValidSid(sd + group)) return 0u;
        DWORD end = group + GetLengthSid(sd + group);
        if (end > max_end) max_end = end;
    }
    if (sacl != 0u) {
        if (sacl < SECURITY_DESCRIPTOR_MIN_LEN) return 0u;
        WORD sz = read_u16_le(sd + sacl + 2);
        DWORD end = sacl + (DWORD)sz;
        if (end > max_end) max_end = end;
    }
    if (dacl != 0u) {
        if (dacl < SECURITY_DESCRIPTOR_MIN_LEN) return 0u;
        WORD sz = read_u16_le(sd + dacl + 2);
        DWORD end = dacl + (DWORD)sz;
        if (end > max_end) max_end = end;
    }
    return align4(max_end);
}

/* ---- SDDL <-> self-relative SECURITY_DESCRIPTOR ---- */

INTERNAL int is_section_tag(const char *s, size_t len, size_t pos) {
    if (pos + 1u >= len) return 0;
    char c = to_upper_a((BYTE)s[pos]);
    return (s[pos + 1u] == ':' && (c == 'O' || c == 'G' || c == 'D' || c == 'S'));
}

WASM_EXPORT BOOL ConvertStringSecurityDescriptorToSecurityDescriptorA(
    LPCSTR StringSecurityDescriptor,
    DWORD StringSDRevision,
    void **SecurityDescriptor,
    DWORD *SecurityDescriptorSize) {

    if (!StringSecurityDescriptor || !SecurityDescriptor) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *SecurityDescriptor = NULL;
    if (SecurityDescriptorSize) *SecurityDescriptorSize = 0u;

    if (StringSDRevision != SDDL_REVISION_1) {
        g_last_error = ERROR_UNKNOWN_REVISION;
        return FALSE;
    }

    size_t slen = str_len_a(StringSecurityDescriptor);
    if (slen == 0u) {
        g_last_error = ERROR_INVALID_SECURITY_DESCR;
        return FALSE;
    }

    BYTE owner_sid[MAX_SID_SIZE];
    BYTE group_sid[MAX_SID_SIZE];
    DWORD owner_len = 0u;
    DWORD group_len = 0u;
    int has_owner = 0;
    int has_group = 0;

    static BYTE dacl_buf[4096];
    static BYTE sacl_buf[4096];
    DWORD dacl_len = 0u;
    DWORD sacl_len = 0u;
    int has_dacl = 0;
    int has_sacl = 0;

    WORD ctrl = SE_SELF_RELATIVE;

    size_t i = 0u;
    while (i < slen) {
        if (!is_section_tag(StringSecurityDescriptor, slen, i)) {
            g_last_error = ERROR_INVALID_SECURITY_DESCR;
            return FALSE;
        }
        char tag = to_upper_a((BYTE)StringSecurityDescriptor[i]);
        i += 2u;
        size_t val_start = i;
        int paren_depth = 0;
        while (i < slen) {
            if (StringSecurityDescriptor[i] == '(') {
                paren_depth++;
            } else if (StringSecurityDescriptor[i] == ')') {
                if (paren_depth > 0) paren_depth--;
            } else if (paren_depth == 0 && is_section_tag(StringSecurityDescriptor, slen, i)) {
                break;
            }
            i++;
        }
        size_t val_len = i - val_start;
        const char *val = StringSecurityDescriptor + val_start;

        if (tag == 'O') {
            if (has_owner || !parse_sid_str(val, val_len, owner_sid, &owner_len)) {
                g_last_error = ERROR_INVALID_SID;
                return FALSE;
            }
            has_owner = 1;
        } else if (tag == 'G') {
            if (has_group || !parse_sid_str(val, val_len, group_sid, &group_len)) {
                g_last_error = ERROR_INVALID_SID;
                return FALSE;
            }
            has_group = 1;
        } else if (tag == 'D') {
            if (has_dacl) {
                g_last_error = ERROR_INVALID_SECURITY_DESCR;
                return FALSE;
            }
            if (!parse_acl_section(val, val_len, 0, &ctrl, dacl_buf, sizeof(dacl_buf), &dacl_len, &has_dacl)) {
                g_last_error = ERROR_INVALID_ACL;
                return FALSE;
            }
            ctrl |= SE_DACL_PRESENT;
        } else if (tag == 'S') {
            if (has_sacl) {
                g_last_error = ERROR_INVALID_SECURITY_DESCR;
                return FALSE;
            }
            if (!parse_acl_section(val, val_len, 1, &ctrl, sacl_buf, sizeof(sacl_buf), &sacl_len, &has_sacl)) {
                g_last_error = ERROR_INVALID_ACL;
                return FALSE;
            }
            ctrl |= SE_SACL_PRESENT;
        }
    }

    DWORD total = SECURITY_DESCRIPTOR_MIN_LEN;
    DWORD off_sacl = 0u, off_dacl = 0u, off_owner = 0u, off_group = 0u;

    if (has_sacl)  { off_sacl = total;  total += align4(sacl_len); }
    if (has_dacl)  { off_dacl = total;  total += align4(dacl_len); }
    if (has_owner) { off_owner = total; total += align4(owner_len); }
    if (has_group) { off_group = total; total += align4(group_len); }

    BYTE *sd = (BYTE *)pool_alloc(total);
    if (!sd) return FALSE;

    sd[0] = SECURITY_DESCRIPTOR_REVISION;
    sd[1] = 0u;
    write_u16_le(sd + 2, ctrl);
    write_u32_le(sd + 4, off_owner);
    write_u32_le(sd + 8, off_group);
    write_u32_le(sd + 12, off_sacl);
    write_u32_le(sd + 16, off_dacl);

    if (has_sacl)  mem_copy(sd + off_sacl, sacl_buf, sacl_len);
    if (has_dacl)  mem_copy(sd + off_dacl, dacl_buf, dacl_len);
    if (has_owner) mem_copy(sd + off_owner, owner_sid, owner_len);
    if (has_group) mem_copy(sd + off_group, group_sid, group_len);

    *SecurityDescriptor = sd;
    if (SecurityDescriptorSize) *SecurityDescriptorSize = total;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ConvertStringSecurityDescriptorToSecurityDescriptorW(
    LPCWSTR StringSecurityDescriptor,
    DWORD StringSDRevision,
    void **SecurityDescriptor,
    DWORD *SecurityDescriptorSize) {

    if (!StringSecurityDescriptor || !SecurityDescriptor) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!narrow_from_wstr(StringSecurityDescriptor, g_conv_buf, sizeof(g_conv_buf))) {
        g_last_error = ERROR_INVALID_SECURITY_DESCR;
        return FALSE;
    }
    return ConvertStringSecurityDescriptorToSecurityDescriptorA(
        g_conv_buf, StringSDRevision, SecurityDescriptor, SecurityDescriptorSize);
}

INTERNAL int format_sd_to_buf(const BYTE *sd, DWORD sec_info, char *buf, size_t cap, size_t *out_len) {
    if (!IsValidSecurityDescriptor(sd)) {
        g_last_error = ERROR_INVALID_SECURITY_DESCR;
        return 0;
    }
    WORD ctrl = read_u16_le(sd + 2);
    if ((ctrl & SE_SELF_RELATIVE) == 0u) {
        g_last_error = ERROR_INVALID_SECURITY_DESCR;
        return 0;
    }
    DWORD sd_len = GetSecurityDescriptorLength(sd);
    if (sd_len < SECURITY_DESCRIPTOR_MIN_LEN) {
        g_last_error = ERROR_INVALID_SECURITY_DESCR;
        return 0;
    }

    size_t pos = 0u;
    buf[0] = '\0';

    DWORD owner = read_u32_le(sd + 4);
    DWORD group = read_u32_le(sd + 8);
    DWORD sacl  = read_u32_le(sd + 12);
    DWORD dacl  = read_u32_le(sd + 16);

    if ((sec_info & OWNER_SECURITY_INFORMATION) && owner != 0u) {
        if (!append_str(buf, cap, &pos, "O:")) return 0;
        if (!format_sid_str(sd + owner, buf, cap, &pos, 1)) return 0;
    }
    if ((sec_info & GROUP_SECURITY_INFORMATION) && group != 0u) {
        if (!append_str(buf, cap, &pos, "G:")) return 0;
        if (!format_sid_str(sd + group, buf, cap, &pos, 1)) return 0;
    }
    if ((sec_info & DACL_SECURITY_INFORMATION) && (ctrl & SE_DACL_PRESENT)) {
        if (!append_str(buf, cap, &pos, "D:")) return 0;
        if (dacl != 0u) {
            if (!format_acl_section(sd + dacl, sd_len - dacl, ctrl, 0, buf, cap, &pos, 1)) return 0;
        } else {
            if (!format_acl_section(NULL, 0u, ctrl, 0, buf, cap, &pos, 1)) return 0;
        }
    }
    if (((sec_info & SACL_SECURITY_INFORMATION) || (sec_info & LABEL_SECURITY_INFORMATION)) &&
        (ctrl & SE_SACL_PRESENT)) {
        if (!append_str(buf, cap, &pos, "S:")) return 0;
        if (sacl != 0u) {
            if (!format_acl_section(sd + sacl, sd_len - sacl, ctrl, 1, buf, cap, &pos, 1)) return 0;
        } else {
            if (!format_acl_section(NULL, 0u, ctrl, 1, buf, cap, &pos, 1)) return 0;
        }
    }

    *out_len = pos;
    return 1;
}

WASM_EXPORT BOOL ConvertSecurityDescriptorToStringSecurityDescriptorA(
    const void *SecurityDescriptor,
    DWORD RequestedStringSDRevision,
    DWORD SecurityInformation,
    LPSTR *StringSecurityDescriptor,
    DWORD *StringSecurityDescriptorLen) {

    if (!SecurityDescriptor || !StringSecurityDescriptor) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *StringSecurityDescriptor = NULL;
    if (StringSecurityDescriptorLen) *StringSecurityDescriptorLen = 0u;
    if (RequestedStringSDRevision != SDDL_REVISION_1) {
        g_last_error = ERROR_UNKNOWN_REVISION;
        return FALSE;
    }

    size_t len = 0u;
    if (!format_sd_to_buf((const BYTE *)SecurityDescriptor, SecurityInformation,
                          g_fmt_buf, sizeof(g_fmt_buf), &len)) {
        return FALSE;
    }
    char *mem = (char *)pool_alloc((DWORD)(len + 1u));
    if (!mem) return FALSE;
    mem_copy(mem, g_fmt_buf, len + 1u);
    *StringSecurityDescriptor = mem;
    if (StringSecurityDescriptorLen) *StringSecurityDescriptorLen = (DWORD)len;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL ConvertSecurityDescriptorToStringSecurityDescriptorW(
    const void *SecurityDescriptor,
    DWORD RequestedStringSDRevision,
    DWORD SecurityInformation,
    LPWSTR *StringSecurityDescriptor,
    DWORD *StringSecurityDescriptorLen) {

    if (!SecurityDescriptor || !StringSecurityDescriptor) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *StringSecurityDescriptor = NULL;
    if (StringSecurityDescriptorLen) *StringSecurityDescriptorLen = 0u;
    if (RequestedStringSDRevision != SDDL_REVISION_1) {
        g_last_error = ERROR_UNKNOWN_REVISION;
        return FALSE;
    }

    size_t len = 0u;
    if (!format_sd_to_buf((const BYTE *)SecurityDescriptor, SecurityInformation,
                          g_fmt_buf, sizeof(g_fmt_buf), &len)) {
        return FALSE;
    }
    DWORD chars = (DWORD)(len + 1u);
    WCHAR *mem = (WCHAR *)pool_alloc(chars * sizeof(WCHAR));
    if (!mem) return FALSE;
    widen_from_astr(g_fmt_buf, mem, chars);
    *StringSecurityDescriptor = mem;
    if (StringSecurityDescriptorLen) *StringSecurityDescriptorLen = (DWORD)len;
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}
