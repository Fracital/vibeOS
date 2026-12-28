/*
 * NT 5.1 (Windows XP SP1) ntmarta.dll / ACL & security descriptor core helpers
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/winnt.h:
 *       SID, SID_IDENTIFIER_AUTHORITY, SID_REVISION (1), SID_MAX_SUB_AUTHORITIES (15),
 *       ACL, ACL_REVISION (2), ACL_REVISION_DS (4), MIN_ACL_REVISION, MAX_ACL_REVISION,
 *       ACE_HEADER, ACCESS_ALLOWED_ACE, ACCESS_DENIED_ACE, SYSTEM_AUDIT_ACE,
 *       SYSTEM_ALARM_ACE, ACCESS_ALLOWED_OBJECT_ACE, ACCESS_DENIED_OBJECT_ACE,
 *       GENERIC_MAPPING, GENERIC_READ/WRITE/EXECUTE/ALL, MAXIMUM_ALLOWED,
 *       READ_CONTROL, WRITE_DAC, ACCESS_SYSTEM_SECURITY,
 *       SECURITY_DESCRIPTOR, SECURITY_DESCRIPTOR_RELATIVE,
 *       SECURITY_DESCRIPTOR_REVISION (1), SE_* control flags,
 *       OWNER/GROUP/DACL/SACL_SECURITY_INFORMATION
 *   - public/sdk/inc/accctrl.h:
 *       SE_OBJECT_TYPE, TRUSTEE_TYPE, TRUSTEE_FORM, MULTIPLE_TRUSTEE_OPERATION,
 *       ACCESS_MODE (GRANT_ACCESS, SET_ACCESS, DENY_ACCESS, REVOKE_ACCESS,
 *       SET_AUDIT_SUCCESS, SET_AUDIT_FAILURE), inheritance flags
 *   - ds/security/ntmarta/newsrc/alsup.cxx:
 *       MakeSDAbsolute, EqualSecurityDescriptors
 *   - ds/security/ntmarta/newsrc/geefa.cxx:
 *       MartaGetAceToEntrySize, AccRewriteGetExplicitEntriesFromAcl
 *   - ds/security/ntmarta/newsrc/seia.cxx:
 *       MartaIsExplicitAclCanonical, AccRewriteSetEntriesInAcl
 *   - ds/security/ntmarta/newsrc/aclutil.cxx:
 *       ConvertStringToSid, access mask merging helpers
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t       BOOL;
typedef uint8_t       BYTE;
typedef char          CHAR;
typedef uint16_t      WORD;
typedef int32_t       INT;
typedef int32_t       LONG;
typedef uint32_t      DWORD;
typedef uint32_t      ULONG;
typedef uint16_t      USHORT;
typedef uint8_t       UCHAR;
typedef uint32_t      ACCESS_MASK;
typedef uint32_t      SECURITY_INFORMATION;
typedef uint16_t      SECURITY_DESCRIPTOR_CONTROL;
typedef void *        PVOID;
typedef void *        PSID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes ---- */

#define ERROR_SUCCESS                  0U
#define ERROR_NOT_ENOUGH_MEMORY        8U
#define ERROR_INVALID_PARAMETER        87U
#define ERROR_INSUFFICIENT_BUFFER      122U
#define ERROR_INVALID_SID              1337U
#define ERROR_INVALID_ACL              1336U
#define ERROR_INVALID_SECURITY_DESCR   1338U
#define ERROR_UNKNOWN_REVISION         1305U
#define ERROR_ALLOTTED_SPACE_EXCEEDED  1344U
#define ERROR_NO_SUCH_MEMBER           1387U
#define ERROR_NONE_MAPPED              1332U

/* ---- SID constants (public/sdk/inc/winnt.h) ---- */

#define SID_REVISION                  1U
#define SID_MAX_SUB_AUTHORITIES       15U
#define SID_HEADER_SIZE               8U
#define SID_MAX_LENGTH                (SID_HEADER_SIZE + (SID_MAX_SUB_AUTHORITIES * 4U))

/* ---- ACL / ACE constants (public/sdk/inc/winnt.h) ---- */

#define ACL_REVISION                  2U
#define ACL_REVISION1                 1U
#define ACL_REVISION2                 2U
#define ACL_REVISION3                 3U
#define ACL_REVISION4                 4U
#define ACL_REVISION_DS               4U
#define MIN_ACL_REVISION              ACL_REVISION2
#define MAX_ACL_REVISION              ACL_REVISION4
#define MAX_ACL_SIZE                  65535U

#define ACCESS_MIN_MS_ACE_TYPE        0U
#define ACCESS_ALLOWED_ACE_TYPE       0U
#define ACCESS_DENIED_ACE_TYPE        1U
#define SYSTEM_AUDIT_ACE_TYPE         2U
#define SYSTEM_ALARM_ACE_TYPE         3U
#define ACCESS_ALLOWED_COMPOUND_ACE_TYPE 4U
#define ACCESS_ALLOWED_OBJECT_ACE_TYPE   5U
#define ACCESS_DENIED_OBJECT_ACE_TYPE    6U
#define SYSTEM_AUDIT_OBJECT_ACE_TYPE     7U
#define SYSTEM_ALARM_OBJECT_ACE_TYPE     8U
#define ACCESS_MAX_MS_V4_ACE_TYPE        8U

#define OBJECT_INHERIT_ACE            0x01U
#define CONTAINER_INHERIT_ACE         0x02U
#define NO_PROPAGATE_INHERIT_ACE      0x04U
#define INHERIT_ONLY_ACE              0x08U
#define INHERITED_ACE                 0x10U
#define VALID_INHERIT_FLAGS           0x1FU
#define SUCCESSFUL_ACCESS_ACE_FLAG    0x40U
#define FAILED_ACCESS_ACE_FLAG        0x80U

/* ---- Access mask constants (public/sdk/inc/winnt.h) ---- */

#define DELETE_RIGHT                  0x00010000U
#define READ_CONTROL                  0x00020000U
#define WRITE_DAC                     0x00040000U
#define WRITE_OWNER                   0x00080000U
#define SYNCHRONIZE                   0x00100000U
#define STANDARD_RIGHTS_REQUIRED      0x000F0000U
#define STANDARD_RIGHTS_READ          READ_CONTROL
#define STANDARD_RIGHTS_WRITE         READ_CONTROL
#define STANDARD_RIGHTS_EXECUTE       READ_CONTROL
#define STANDARD_RIGHTS_ALL           0x001F0000U
#define SPECIFIC_RIGHTS_ALL           0x0000FFFFU
#define ACCESS_SYSTEM_SECURITY        0x01000000U
#define MAXIMUM_ALLOWED               0x02000000U

#define GENERIC_READ                  0x80000000U
#define GENERIC_WRITE                 0x40000000U
#define GENERIC_EXECUTE               0x20000000U
#define GENERIC_ALL                   0x10000000U

/* ---- Security descriptor constants (public/sdk/inc/winnt.h) ---- */

#define SECURITY_DESCRIPTOR_REVISION  1U
#define SECURITY_DESCRIPTOR_REVISION1 1U

#define SE_OWNER_DEFAULTED            0x0001U
#define SE_GROUP_DEFAULTED            0x0002U
#define SE_DACL_PRESENT               0x0004U
#define SE_DACL_DEFAULTED             0x0008U
#define SE_SACL_PRESENT               0x0010U
#define SE_SACL_DEFAULTED             0x0020U
#define SE_DACL_AUTO_INHERIT_REQ      0x0100U
#define SE_SACL_AUTO_INHERIT_REQ      0x0200U
#define SE_DACL_AUTO_INHERITED        0x0400U
#define SE_SACL_AUTO_INHERITED        0x0800U
#define SE_DACL_PROTECTED             0x1000U
#define SE_SACL_PROTECTED             0x2000U
#define SE_RM_CONTROL_VALID           0x4000U
#define SE_SELF_RELATIVE              0x8000U

#define OWNER_SECURITY_INFORMATION    0x00000001U
#define GROUP_SECURITY_INFORMATION    0x00000002U
#define DACL_SECURITY_INFORMATION     0x00000004U
#define SACL_SECURITY_INFORMATION     0x00000008U

/* ---- accctrl.h enums ---- */

#define SE_UNKNOWN_OBJECT_TYPE        0U
#define SE_FILE_OBJECT                1U
#define SE_SERVICE                    2U
#define SE_PRINTER                    3U
#define SE_REGISTRY_KEY               4U
#define SE_LMSHARE                    5U
#define SE_KERNEL_OBJECT              6U
#define SE_WINDOW_OBJECT              7U
#define SE_DS_OBJECT                  8U
#define SE_DS_OBJECT_ALL              9U
#define SE_PROVIDER_DEFINED_OBJECT    10U
#define SE_WMIGUID_OBJECT             11U
#define SE_REGISTRY_WOW64_32KEY       12U

#define NOT_USED_ACCESS               0U
#define GRANT_ACCESS                  1U
#define SET_ACCESS                    2U
#define DENY_ACCESS                   3U
#define REVOKE_ACCESS                 4U
#define SET_AUDIT_SUCCESS             5U
#define SET_AUDIT_FAILURE             6U

#define NO_INHERITANCE                0x0U
#define SUB_OBJECTS_ONLY_INHERIT      0x1U
#define SUB_CONTAINERS_ONLY_INHERIT   0x2U
#define SUB_CONTAINERS_AND_OBJECTS_INHERIT 0x3U
#define INHERIT_NO_PROPAGATE          0x4U
#define INHERIT_ONLY                  0x8U

/* ---- Packed NT structures (32-bit wasm32 layout matches Win32 x86) ---- */

typedef struct _SID_IDENTIFIER_AUTHORITY {
    BYTE Value[6];
} SID_IDENTIFIER_AUTHORITY;

typedef struct _SID {
    BYTE Revision;
    BYTE SubAuthorityCount;
    SID_IDENTIFIER_AUTHORITY IdentifierAuthority;
    DWORD SubAuthority[1];
} SID;

typedef struct _ACL {
    BYTE AclRevision;
    BYTE Sbz1;
    WORD AclSize;
    WORD AceCount;
    WORD Sbz2;
} ACL;

typedef struct _ACE_HEADER {
    BYTE AceType;
    BYTE AceFlags;
    WORD AceSize;
} ACE_HEADER;

typedef struct _ACCESS_ALLOWED_ACE {
    ACE_HEADER Header;
    ACCESS_MASK Mask;
    DWORD SidStart;
} ACCESS_ALLOWED_ACE;

typedef struct _ACCESS_DENIED_ACE {
    ACE_HEADER Header;
    ACCESS_MASK Mask;
    DWORD SidStart;
} ACCESS_DENIED_ACE;

typedef struct _SYSTEM_AUDIT_ACE {
    ACE_HEADER Header;
    ACCESS_MASK Mask;
    DWORD SidStart;
} SYSTEM_AUDIT_ACE;

typedef struct _GENERIC_MAPPING {
    ACCESS_MASK GenericRead;
    ACCESS_MASK GenericWrite;
    ACCESS_MASK GenericExecute;
    ACCESS_MASK GenericAll;
} GENERIC_MAPPING;

typedef struct _SECURITY_DESCRIPTOR {
    BYTE Revision;
    BYTE Sbz1;
    SECURITY_DESCRIPTOR_CONTROL Control;
    PSID Owner;
    PSID Group;
    ACL *Sacl;
    ACL *Dacl;
} SECURITY_DESCRIPTOR;

typedef struct _SECURITY_DESCRIPTOR_RELATIVE {
    BYTE Revision;
    BYTE Sbz1;
    SECURITY_DESCRIPTOR_CONTROL Control;
    DWORD Owner;
    DWORD Group;
    DWORD Sacl;
    DWORD Dacl;
} SECURITY_DESCRIPTOR_RELATIVE;

/* Flat explicit-access record for JS/wasm calls (16 bytes) */
typedef struct _MARTA_EXPLICIT_ENTRY {
    DWORD grfAccessPermissions;
    DWORD grfAccessMode;
    DWORD grfInheritance;
    DWORD SidOffset; /* Pointer in linear memory to a valid SID */
} MARTA_EXPLICIT_ENTRY;

/* ---- Static scratch pool and last-error state ---- */

#define MARTA_SCRATCH_SIZE  65536U
#define MARTA_POOL_SIZE     65536U

static BYTE g_scratch[MARTA_SCRATCH_SIZE];
static BYTE g_pool[MARTA_POOL_SIZE];
static DWORD g_pool_used = 0U;
static DWORD g_last_error = ERROR_SUCCESS;

/* ---- Freestanding memory helpers ---- */

static void marta_memcpy(void *dst, const void *src, DWORD n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    if (d == s || n == 0U) {
        return;
    }
    if (d < s) {
        for (i = 0U; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0U; i--) {
            d[i - 1U] = s[i - 1U];
        }
    }
}

static void marta_memset(void *dst, BYTE val, DWORD n) {
    BYTE *d = (BYTE *)dst;
    DWORD i;
    for (i = 0U; i < n; i++) {
        d[i] = val;
    }
}

static int marta_memcmp(const void *a, const void *b, DWORD n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    DWORD i;
    for (i = 0U; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

static DWORD marta_align4(DWORD x) {
    return (x + 3U) & ~3U;
}

static DWORD marta_read_u32_le(const void *p) {
    const BYTE *b = (const BYTE *)p;
    return (DWORD)b[0] | ((DWORD)b[1] << 8) | ((DWORD)b[2] << 16) | ((DWORD)b[3] << 24);
}

static void marta_write_u32_le(void *p, DWORD v) {
    BYTE *b = (BYTE *)p;
    b[0] = (BYTE)(v & 0xFFU);
    b[1] = (BYTE)((v >> 8) & 0xFFU);
    b[2] = (BYTE)((v >> 16) & 0xFFU);
    b[3] = (BYTE)((v >> 24) & 0xFFU);
}

static WORD marta_read_u16_le(const void *p) {
    const BYTE *b = (const BYTE *)p;
    return (WORD)((WORD)b[0] | ((WORD)b[1] << 8));
}

static void marta_write_u16_le(void *p, WORD v) {
    BYTE *b = (BYTE *)p;
    b[0] = (BYTE)(v & 0xFFU);
    b[1] = (BYTE)((v >> 8) & 0xFFU);
}

static void marta_set_error(DWORD err) {
    g_last_error = err;
}

static void *marta_first_ace(const ACL *pAcl) {
    return (void *)((const BYTE *)pAcl + sizeof(ACL));
}

static void *marta_next_ace(const void *pAce) {
    const ACE_HEADER *hdr = (const ACE_HEADER *)pAce;
    return (void *)((const BYTE *)pAce + hdr->AceSize);
}

static BOOL marta_is_standard_ace_type(BYTE aceType) {
    return (aceType == ACCESS_ALLOWED_ACE_TYPE ||
            aceType == ACCESS_DENIED_ACE_TYPE ||
            aceType == SYSTEM_AUDIT_ACE_TYPE ||
            aceType == SYSTEM_ALARM_ACE_TYPE);
}

static BOOL marta_is_object_ace_type(BYTE aceType) {
    return (aceType == ACCESS_ALLOWED_OBJECT_ACE_TYPE ||
            aceType == ACCESS_DENIED_OBJECT_ACE_TYPE ||
            aceType == SYSTEM_AUDIT_OBJECT_ACE_TYPE ||
            aceType == SYSTEM_ALARM_OBJECT_ACE_TYPE);
}

static const void *marta_ace_sid_ptr(const void *pAce) {
    const ACE_HEADER *hdr = (const ACE_HEADER *)pAce;
    const BYTE *b = (const BYTE *)pAce;
    if (marta_is_standard_ace_type(hdr->AceType)) {
        return (const void *)(b + 8U);
    }
    if (marta_is_object_ace_type(hdr->AceType)) {
        DWORD flags = marta_read_u32_le(b + 8U);
        DWORD off = 12U;
        if (flags & 0x01U) { /* ACE_OBJECT_TYPE_PRESENT */
            off += 16U;
        }
        if (flags & 0x02U) { /* ACE_INHERITED_OBJECT_TYPE_PRESENT */
            off += 16U;
        }
        if (off >= hdr->AceSize) {
            return NULL;
        }
        return (const void *)(b + off);
    }
    return NULL;
}

/* ---- Pool & status exports ---- */

WASM_EXPORT void *NtMartaGetScratchPtr(void) {
    return (void *)g_scratch;
}

WASM_EXPORT DWORD NtMartaGetScratchSize(void) {
    return MARTA_SCRATCH_SIZE;
}

WASM_EXPORT void NtMartaPoolReset(void) {
    g_pool_used = 0U;
    g_last_error = ERROR_SUCCESS;
}

WASM_EXPORT void *NtMartaPoolAlloc(DWORD size, DWORD align) {
    DWORD a = (align == 0U) ? 4U : align;
    DWORD rem;
    DWORD start;
    if (a > 1U && (a & (a - 1U)) != 0U) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return NULL;
    }
    rem = g_pool_used % a;
    start = (rem == 0U) ? g_pool_used : (g_pool_used + (a - rem));
    if (size > MARTA_POOL_SIZE || start > MARTA_POOL_SIZE - size) {
        marta_set_error(ERROR_NOT_ENOUGH_MEMORY);
        return NULL;
    }
    g_pool_used = start + size;
    marta_memset(g_pool + start, 0U, size);
    return (void *)(g_pool + start);
}

WASM_EXPORT DWORD NtMartaGetPoolUsed(void) {
    return g_pool_used;
}

WASM_EXPORT DWORD NtMartaGetLastError(void) {
    return g_last_error;
}

WASM_EXPORT DWORD NtMartaGetVersion(void) {
    /* NT 5.1 SP1 (5.1.2600) */
    return 0x05010A28U;
}

/* ---- SID core helpers ---- */

WASM_EXPORT BOOL IsValidSid(const void *pSid) {
    const BYTE *b = (const BYTE *)pSid;
    if (pSid == NULL) {
        return FALSE;
    }
    if (b[0] != SID_REVISION) {
        return FALSE;
    }
    if (b[1] > SID_MAX_SUB_AUTHORITIES) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT DWORD GetSidLengthRequired(BYTE nSubAuthorityCount) {
    if (nSubAuthorityCount > SID_MAX_SUB_AUTHORITIES) {
        return 0U;
    }
    return SID_HEADER_SIZE + ((DWORD)nSubAuthorityCount * 4U);
}

WASM_EXPORT DWORD GetLengthSid(const void *pSid) {
    const BYTE *b = (const BYTE *)pSid;
    if (!IsValidSid(pSid)) {
        marta_set_error(ERROR_INVALID_SID);
        return 0U;
    }
    return SID_HEADER_SIZE + ((DWORD)b[1] * 4U);
}

WASM_EXPORT BOOL InitializeSid(void *pSid, const void *pIdentifierAuthority, BYTE nSubAuthorityCount) {
    BYTE *b = (BYTE *)pSid;
    if (pSid == NULL || pIdentifierAuthority == NULL || nSubAuthorityCount > SID_MAX_SUB_AUTHORITIES) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    b[0] = SID_REVISION;
    b[1] = nSubAuthorityCount;
    marta_memcpy(b + 2U, pIdentifierAuthority, 6U);
    if (nSubAuthorityCount > 0U) {
        marta_memset(b + 8U, 0U, (DWORD)nSubAuthorityCount * 4U);
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL EqualSid(const void *pSid1, const void *pSid2) {
    DWORD len1;
    DWORD len2;
    if (!IsValidSid(pSid1) || !IsValidSid(pSid2)) {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    len1 = GetLengthSid(pSid1);
    len2 = GetLengthSid(pSid2);
    if (len1 != len2) {
        return FALSE;
    }
    return marta_memcmp(pSid1, pSid2, len1) == 0 ? TRUE : FALSE;
}

WASM_EXPORT BOOL EqualPrefixSid(const void *pSid1, const void *pSid2) {
    const BYTE *b1 = (const BYTE *)pSid1;
    const BYTE *b2 = (const BYTE *)pSid2;
    DWORD n;
    if (!IsValidSid(pSid1) || !IsValidSid(pSid2)) {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    if (b1[1] != b2[1]) {
        return FALSE;
    }
    if (marta_memcmp(b1 + 2U, b2 + 2U, 6U) != 0) {
        return FALSE;
    }
    n = (DWORD)b1[1];
    if (n <= 1U) {
        return TRUE;
    }
    return marta_memcmp(b1 + 8U, b2 + 8U, (n - 1U) * 4U) == 0 ? TRUE : FALSE;
}

WASM_EXPORT BOOL CopySid(DWORD nDestinationSidLength, void *pDestinationSid, const void *pSourceSid) {
    DWORD len;
    if (pDestinationSid == NULL || !IsValidSid(pSourceSid)) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    len = GetLengthSid(pSourceSid);
    if (len > nDestinationSidLength) {
        marta_set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    marta_memcpy(pDestinationSid, pSourceSid, len);
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BYTE *GetSidSubAuthorityCount(void *pSid) {
    if (!IsValidSid(pSid)) {
        marta_set_error(ERROR_INVALID_SID);
        return NULL;
    }
    return (BYTE *)pSid + 1U;
}

WASM_EXPORT DWORD *GetSidSubAuthority(void *pSid, DWORD nSubAuthority) {
    const BYTE *b = (const BYTE *)pSid;
    if (!IsValidSid(pSid)) {
        marta_set_error(ERROR_INVALID_SID);
        return NULL;
    }
    if (nSubAuthority >= (DWORD)b[1]) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return NULL;
    }
    return (DWORD *)(void *)((BYTE *)pSid + SID_HEADER_SIZE + (nSubAuthority * 4U));
}

WASM_EXPORT void *GetSidIdentifierAuthority(void *pSid) {
    if (!IsValidSid(pSid)) {
        marta_set_error(ERROR_INVALID_SID);
        return NULL;
    }
    return (void *)((BYTE *)pSid + 2U);
}

WASM_EXPORT BOOL NtMartaBuildSid(
    void *pSid,
    DWORD nSidLen,
    const BYTE *pAuth6,
    BYTE nSubCount,
    DWORD sub0,
    DWORD sub1,
    DWORD sub2,
    DWORD sub3) {
    DWORD need = GetSidLengthRequired(nSubCount);
    BYTE *b = (BYTE *)pSid;
    DWORD subs[4];
    DWORD i;
    if (pSid == NULL || pAuth6 == NULL || need == 0U || need > nSidLen) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    InitializeSid(pSid, pAuth6, nSubCount);
    subs[0] = sub0;
    subs[1] = sub1;
    subs[2] = sub2;
    subs[3] = sub3;
    for (i = 0U; i < (DWORD)nSubCount && i < 4U; i++) {
        marta_write_u32_le(b + SID_HEADER_SIZE + (i * 4U), subs[i]);
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

static BOOL marta_append_char(char *buf, DWORD cap, DWORD *pos, char ch) {
    if (*pos + 1U >= cap) {
        return FALSE;
    }
    buf[*pos] = ch;
    (*pos)++;
    buf[*pos] = '\0';
    return TRUE;
}

static BOOL marta_append_u32_dec(char *buf, DWORD cap, DWORD *pos, DWORD val) {
    char tmp[12];
    DWORD n = 0U;
    if (val == 0U) {
        return marta_append_char(buf, cap, pos, '0');
    }
    while (val > 0U && n < 12U) {
        tmp[n++] = (char)('0' + (val % 10U));
        val /= 10U;
    }
    while (n > 0U) {
        n--;
        if (!marta_append_char(buf, cap, pos, tmp[n])) {
            return FALSE;
        }
    }
    return TRUE;
}

static BOOL marta_append_hex_u64(char *buf, DWORD cap, DWORD *pos, uint64_t val) {
    static const char hex[] = "0123456789abcdef";
    char tmp[16];
    DWORD n = 0U;
    if (!marta_append_char(buf, cap, pos, '0') || !marta_append_char(buf, cap, pos, 'x')) {
        return FALSE;
    }
    if (val == 0U) {
        return marta_append_char(buf, cap, pos, '0');
    }
    while (val > 0U && n < 16U) {
        tmp[n++] = hex[val & 0xFU];
        val >>= 4;
    }
    while (n > 0U) {
        n--;
        if (!marta_append_char(buf, cap, pos, tmp[n])) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT DWORD NtMartaConvertSidToStringA(const void *pSid, char *pOut, DWORD cchOut) {
    const BYTE *b = (const BYTE *)pSid;
    uint64_t auth = 0U;
    DWORD pos = 0U;
    DWORD i;
    if (!IsValidSid(pSid) || pOut == NULL || cchOut < 8U) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return 0U;
    }
    pOut[0] = '\0';
    if (!marta_append_char(pOut, cchOut, &pos, 'S') ||
        !marta_append_char(pOut, cchOut, &pos, '-') ||
        !marta_append_u32_dec(pOut, cchOut, &pos, (DWORD)b[0]) ||
        !marta_append_char(pOut, cchOut, &pos, '-')) {
        marta_set_error(ERROR_INSUFFICIENT_BUFFER);
        return 0U;
    }
    for (i = 0U; i < 6U; i++) {
        auth = (auth << 8) | (uint64_t)b[2U + i];
    }
    if (auth <= 0xFFFFFFFFULL) {
        if (!marta_append_u32_dec(pOut, cchOut, &pos, (DWORD)auth)) {
            marta_set_error(ERROR_INSUFFICIENT_BUFFER);
            return 0U;
        }
    } else {
        if (!marta_append_hex_u64(pOut, cchOut, &pos, auth)) {
            marta_set_error(ERROR_INSUFFICIENT_BUFFER);
            return 0U;
        }
    }
    for (i = 0U; i < (DWORD)b[1]; i++) {
        DWORD sub = marta_read_u32_le(b + SID_HEADER_SIZE + (i * 4U));
        if (!marta_append_char(pOut, cchOut, &pos, '-') ||
            !marta_append_u32_dec(pOut, cchOut, &pos, sub)) {
            marta_set_error(ERROR_INSUFFICIENT_BUFFER);
            return 0U;
        }
    }
    marta_set_error(ERROR_SUCCESS);
    return pos;
}

static BOOL marta_parse_u64(const char **pp, uint64_t *out) {
    const char *p = *pp;
    uint64_t val = 0U;
    BOOL got = FALSE;
    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) {
        p += 2;
        while (*p != '\0' && *p != '-') {
            uint64_t d;
            if (*p >= '0' && *p <= '9') {
                d = (uint64_t)(*p - '0');
            } else if (*p >= 'a' && *p <= 'f') {
                d = (uint64_t)(*p - 'a' + 10);
            } else if (*p >= 'A' && *p <= 'F') {
                d = (uint64_t)(*p - 'A' + 10);
            } else {
                return FALSE;
            }
            if (val > 0x0FFFFFFFFFFFFFFFULL) {
                return FALSE;
            }
            val = (val << 4) | d;
            got = TRUE;
            p++;
        }
    } else {
        while (*p != '\0' && *p != '-') {
            uint64_t d;
            if (*p < '0' || *p > '9') {
                return FALSE;
            }
            d = (uint64_t)(*p - '0');
            if (val > (0xFFFFFFFFFFFFFFFFULL - d) / 10ULL) {
                return FALSE;
            }
            val = val * 10ULL + d;
            got = TRUE;
            p++;
        }
    }
    if (!got) {
        return FALSE;
    }
    *pp = p;
    *out = val;
    return TRUE;
}

/* Ported from ds/security/ntmarta/newsrc/aclutil.cxx ConvertStringToSid */
WASM_EXPORT BOOL NtMartaConvertStringToSidA(const char *pszSid, void *pOutSid, DWORD cbOutSid) {
    const char *p = pszSid;
    uint64_t rev = 0U;
    uint64_t auth = 0U;
    DWORD subs[SID_MAX_SUB_AUTHORITIES];
    BYTE subCount = 0U;
    BYTE *out = (BYTE *)pOutSid;
    DWORD need;
    DWORD i;

    if (pszSid == NULL || pOutSid == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if ((p[0] != 'S' && p[0] != 's') || p[1] != '-') {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    p += 2;
    if (!marta_parse_u64(&p, &rev) || rev != SID_REVISION || *p != '-') {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    p++;
    if (!marta_parse_u64(&p, &auth) || auth > 0xFFFFFFFFFFFFULL) {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    while (*p == '-') {
        uint64_t sub = 0U;
        p++;
        if (subCount >= SID_MAX_SUB_AUTHORITIES) {
            marta_set_error(ERROR_INVALID_SID);
            return FALSE;
        }
        if (!marta_parse_u64(&p, &sub) || sub > 0xFFFFFFFFULL) {
            marta_set_error(ERROR_INVALID_SID);
            return FALSE;
        }
        subs[subCount++] = (DWORD)sub;
    }
    if (*p != '\0') {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    need = GetSidLengthRequired(subCount);
    if (need > cbOutSid) {
        marta_set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    out[0] = SID_REVISION;
    out[1] = subCount;
    for (i = 0U; i < 6U; i++) {
        out[2U + i] = (BYTE)((auth >> (8U * (5U - i))) & 0xFFU);
    }
    for (i = 0U; i < (DWORD)subCount; i++) {
        marta_write_u32_le(out + SID_HEADER_SIZE + (i * 4U), subs[i]);
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

/* ---- ACL & ACE core helpers ---- */

WASM_EXPORT BOOL InitializeAcl(void *pAcl, DWORD nAclLength, DWORD dwAclRevision) {
    ACL *acl = (ACL *)pAcl;
    if (pAcl == NULL || nAclLength < sizeof(ACL) || nAclLength > MAX_ACL_SIZE) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwAclRevision < MIN_ACL_REVISION || dwAclRevision > MAX_ACL_REVISION) {
        marta_set_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    if ((nAclLength & 3U) != 0U) {
        nAclLength &= ~3U;
        if (nAclLength < sizeof(ACL)) {
            marta_set_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
    }
    acl->AclRevision = (BYTE)dwAclRevision;
    acl->Sbz1 = 0U;
    acl->AclSize = (WORD)nAclLength;
    acl->AceCount = 0U;
    acl->Sbz2 = 0U;
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL IsValidAcl(const void *pAcl) {
    const ACL *acl = (const ACL *)pAcl;
    const BYTE *base;
    const BYTE *end;
    const BYTE *cur;
    DWORD i;
    if (pAcl == NULL) {
        return FALSE;
    }
    if (acl->AclRevision < MIN_ACL_REVISION || acl->AclRevision > MAX_ACL_REVISION) {
        return FALSE;
    }
    if (acl->AclSize < sizeof(ACL) || (acl->AclSize & 3U) != 0U) {
        return FALSE;
    }
    base = (const BYTE *)pAcl;
    end = base + acl->AclSize;
    cur = base + sizeof(ACL);
    for (i = 0U; i < (DWORD)acl->AceCount; i++) {
        const ACE_HEADER *hdr;
        DWORD aceSize;
        if ((DWORD)(end - cur) < sizeof(ACE_HEADER)) {
            return FALSE;
        }
        hdr = (const ACE_HEADER *)cur;
        aceSize = (DWORD)hdr->AceSize;
        if (aceSize < sizeof(ACE_HEADER) || (aceSize & 3U) != 0U) {
            return FALSE;
        }
        if ((DWORD)(end - cur) < aceSize) {
            return FALSE;
        }
        if (marta_is_standard_ace_type(hdr->AceType)) {
            const void *pSid = cur + 8U;
            DWORD sidLen;
            if (aceSize < 8U + SID_HEADER_SIZE) {
                return FALSE;
            }
            if (!IsValidSid(pSid)) {
                return FALSE;
            }
            sidLen = GetLengthSid(pSid);
            if (8U + sidLen > aceSize) {
                return FALSE;
            }
        } else if (marta_is_object_ace_type(hdr->AceType)) {
            const void *pSid;
            DWORD sidOff;
            DWORD sidLen;
            if (acl->AclRevision < ACL_REVISION_DS) {
                return FALSE;
            }
            if (aceSize < 12U + SID_HEADER_SIZE) {
                return FALSE;
            }
            pSid = marta_ace_sid_ptr(cur);
            if (pSid == NULL || !IsValidSid(pSid)) {
                return FALSE;
            }
            sidOff = (DWORD)((const BYTE *)pSid - cur);
            sidLen = GetLengthSid(pSid);
            if (sidOff + sidLen > aceSize) {
                return FALSE;
            }
        }
        cur += aceSize;
    }
    return TRUE;
}

static DWORD marta_acl_bytes_in_use(const ACL *acl) {
    const BYTE *cur = (const BYTE *)marta_first_ace(acl);
    DWORD used = sizeof(ACL);
    DWORD i;
    for (i = 0U; i < (DWORD)acl->AceCount; i++) {
        const ACE_HEADER *hdr = (const ACE_HEADER *)cur;
        used += hdr->AceSize;
        cur += hdr->AceSize;
    }
    return used;
}

WASM_EXPORT BOOL NtMartaGetAclSizeInfo(
    const void *pAcl,
    DWORD *pdwAceCount,
    DWORD *pdwBytesInUse,
    DWORD *pdwBytesFree) {
    const ACL *acl = (const ACL *)pAcl;
    DWORD used;
    if (!IsValidAcl(pAcl)) {
        marta_set_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    used = marta_acl_bytes_in_use(acl);
    if (pdwAceCount != NULL) {
        *pdwAceCount = (DWORD)acl->AceCount;
    }
    if (pdwBytesInUse != NULL) {
        *pdwBytesInUse = used;
    }
    if (pdwBytesFree != NULL) {
        *pdwBytesFree = (DWORD)acl->AclSize - used;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL GetAce(const void *pAcl, DWORD dwAceIndex, void **ppAce) {
    const ACL *acl = (const ACL *)pAcl;
    BYTE *cur;
    DWORD i;
    if (!IsValidAcl(pAcl) || ppAce == NULL || dwAceIndex >= (DWORD)acl->AceCount) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    cur = (BYTE *)marta_first_ace(acl);
    for (i = 0U; i < dwAceIndex; i++) {
        const ACE_HEADER *hdr = (const ACE_HEADER *)cur;
        cur += hdr->AceSize;
    }
    *ppAce = (void *)cur;
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL FindFirstFreeAce(const void *pAcl, void **ppAce) {
    const ACL *acl = (const ACL *)pAcl;
    DWORD used;
    if (!IsValidAcl(pAcl) || ppAce == NULL) {
        marta_set_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    used = marta_acl_bytes_in_use(acl);
    if (used >= (DWORD)acl->AclSize) {
        *ppAce = NULL;
        return TRUE;
    }
    *ppAce = (void *)((BYTE *)pAcl + used);
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AddAce(
    void *pAcl,
    DWORD dwAceRevision,
    DWORD dwStartingAceIndex,
    const void *pAceList,
    DWORD nAceListLength) {
    ACL *acl = (ACL *)pAcl;
    BYTE *insertPtr;
    BYTE *tailPtr;
    DWORD used;
    DWORD tailLen;
    DWORD listPos = 0U;
    DWORD addedCount = 0U;
    DWORD i;

    if (!IsValidAcl(pAcl) || pAceList == NULL || nAceListLength == 0U) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwAceRevision < MIN_ACL_REVISION || dwAceRevision > MAX_ACL_REVISION) {
        marta_set_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    if ((nAceListLength & 3U) != 0U) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    /* Validate incoming ACE list */
    while (listPos < nAceListLength) {
        const ACE_HEADER *hdr = (const ACE_HEADER *)((const BYTE *)pAceList + listPos);
        if (nAceListLength - listPos < sizeof(ACE_HEADER)) {
            marta_set_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
        if (hdr->AceSize < sizeof(ACE_HEADER) || (hdr->AceSize & 3U) != 0U ||
            listPos + hdr->AceSize > nAceListLength) {
            marta_set_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
        listPos += hdr->AceSize;
        addedCount++;
    }
    used = marta_acl_bytes_in_use(acl);
    if (nAceListLength > (DWORD)acl->AclSize - used) {
        marta_set_error(ERROR_ALLOTTED_SPACE_EXCEEDED);
        return FALSE;
    }
    if (dwStartingAceIndex > (DWORD)acl->AceCount) {
        dwStartingAceIndex = (DWORD)acl->AceCount;
    }
    insertPtr = (BYTE *)marta_first_ace(acl);
    for (i = 0U; i < dwStartingAceIndex; i++) {
        const ACE_HEADER *hdr = (const ACE_HEADER *)insertPtr;
        insertPtr += hdr->AceSize;
    }
    tailPtr = (BYTE *)pAcl + used;
    tailLen = (DWORD)(tailPtr - insertPtr);
    if (tailLen > 0U) {
        marta_memcpy(insertPtr + nAceListLength, insertPtr, tailLen);
    }
    marta_memcpy(insertPtr, pAceList, nAceListLength);
    acl->AceCount = (WORD)(acl->AceCount + addedCount);
    if (dwAceRevision > (DWORD)acl->AclRevision) {
        acl->AclRevision = (BYTE)dwAceRevision;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL DeleteAce(void *pAcl, DWORD dwAceIndex) {
    ACL *acl = (ACL *)pAcl;
    BYTE *cur;
    BYTE *next;
    DWORD used;
    DWORD aceSize;
    DWORD tailLen;
    DWORD i;
    if (!IsValidAcl(pAcl) || dwAceIndex >= (DWORD)acl->AceCount) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    used = marta_acl_bytes_in_use(acl);
    cur = (BYTE *)marta_first_ace(acl);
    for (i = 0U; i < dwAceIndex; i++) {
        const ACE_HEADER *hdr = (const ACE_HEADER *)cur;
        cur += hdr->AceSize;
    }
    aceSize = ((const ACE_HEADER *)cur)->AceSize;
    next = cur + aceSize;
    tailLen = (DWORD)(((BYTE *)pAcl + used) - next);
    if (tailLen > 0U) {
        marta_memcpy(cur, next, tailLen);
    }
    marta_memset((BYTE *)pAcl + used - aceSize, 0U, aceSize);
    acl->AceCount = (WORD)(acl->AceCount - 1U);
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

static BOOL marta_append_standard_ace(
    void *pAcl,
    DWORD dwAceRevision,
    BYTE aceType,
    BYTE aceFlags,
    DWORD accessMask,
    const void *pSid) {
    ACL *acl = (ACL *)pAcl;
    DWORD sidLen;
    DWORD aceSize;
    DWORD used;
    BYTE *dst;
    if (!IsValidAcl(pAcl) || !IsValidSid(pSid)) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwAceRevision < MIN_ACL_REVISION || dwAceRevision > MAX_ACL_REVISION) {
        marta_set_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    sidLen = GetLengthSid(pSid);
    aceSize = marta_align4(8U + sidLen);
    used = marta_acl_bytes_in_use(acl);
    if (aceSize > (DWORD)acl->AclSize - used) {
        marta_set_error(ERROR_ALLOTTED_SPACE_EXCEEDED);
        return FALSE;
    }
    dst = (BYTE *)pAcl + used;
    marta_memset(dst, 0U, aceSize);
    dst[0] = aceType;
    dst[1] = aceFlags;
    marta_write_u16_le(dst + 2U, (WORD)aceSize);
    marta_write_u32_le(dst + 4U, accessMask);
    marta_memcpy(dst + 8U, pSid, sidLen);
    acl->AceCount = (WORD)(acl->AceCount + 1U);
    if (dwAceRevision > (DWORD)acl->AclRevision) {
        acl->AclRevision = (BYTE)dwAceRevision;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AddAccessAllowedAce(void *pAcl, DWORD dwAceRevision, DWORD AccessMask, const void *pSid) {
    return marta_append_standard_ace(pAcl, dwAceRevision, ACCESS_ALLOWED_ACE_TYPE, 0U, AccessMask, pSid);
}

WASM_EXPORT BOOL AddAccessAllowedAceEx(
    void *pAcl,
    DWORD dwAceRevision,
    BYTE AceFlags,
    DWORD AccessMask,
    const void *pSid) {
    return marta_append_standard_ace(pAcl, dwAceRevision, ACCESS_ALLOWED_ACE_TYPE, AceFlags, AccessMask, pSid);
}

WASM_EXPORT BOOL AddAccessDeniedAce(void *pAcl, DWORD dwAceRevision, DWORD AccessMask, const void *pSid) {
    return marta_append_standard_ace(pAcl, dwAceRevision, ACCESS_DENIED_ACE_TYPE, 0U, AccessMask, pSid);
}

WASM_EXPORT BOOL AddAccessDeniedAceEx(
    void *pAcl,
    DWORD dwAceRevision,
    BYTE AceFlags,
    DWORD AccessMask,
    const void *pSid) {
    return marta_append_standard_ace(pAcl, dwAceRevision, ACCESS_DENIED_ACE_TYPE, AceFlags, AccessMask, pSid);
}

WASM_EXPORT BOOL AddAuditAccessAceEx(
    void *pAcl,
    DWORD dwAceRevision,
    BYTE AceFlags,
    DWORD AccessMask,
    const void *pSid,
    BOOL bAuditSuccess,
    BOOL bAuditFailure) {
    BYTE flags = AceFlags;
    if (bAuditSuccess) {
        flags |= (BYTE)SUCCESSFUL_ACCESS_ACE_FLAG;
    }
    if (bAuditFailure) {
        flags |= (BYTE)FAILED_ACCESS_ACE_FLAG;
    }
    return marta_append_standard_ace(pAcl, dwAceRevision, SYSTEM_AUDIT_ACE_TYPE, flags, AccessMask, pSid);
}

/* Ported from ds/security/ntmarta/newsrc/seia.cxx MartaIsExplicitAclCanonical */
WASM_EXPORT BOOL MartaIsExplicitAclCanonical(const void *pAcl, DWORD *pExplicitAceCnt) {
    const ACL *acl = (const ACL *)pAcl;
    const ACE_HEADER *pAce;
    DWORD aceCnt;
    DWORD j;

    if (pExplicitAceCnt != NULL) {
        *pExplicitAceCnt = 0U;
    }
    if (pAcl == NULL) {
        return TRUE;
    }
    if (!IsValidAcl(pAcl)) {
        marta_set_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    aceCnt = (DWORD)acl->AceCount;
    if (aceCnt == 0U) {
        return TRUE;
    }
    pAce = (const ACE_HEADER *)marta_first_ace(acl);
    for (j = 0U; j < aceCnt; pAce = (const ACE_HEADER *)marta_next_ace(pAce)) {
        if (pAce->AceFlags & INHERITED_ACE) {
            j++;
            continue;
        }
        if (pAce->AceType == ACCESS_ALLOWED_ACE_TYPE ||
            pAce->AceType == ACCESS_ALLOWED_OBJECT_ACE_TYPE ||
            pAce->AceType == ACCESS_ALLOWED_COMPOUND_ACE_TYPE) {
            break;
        }
        j++;
        if (pExplicitAceCnt != NULL) {
            *pExplicitAceCnt = j;
        }
    }
    for (; j < aceCnt; j++, pAce = (const ACE_HEADER *)marta_next_ace(pAce)) {
        if (pAce->AceFlags & INHERITED_ACE) {
            continue;
        }
        if (pAce->AceType == ACCESS_DENIED_ACE_TYPE ||
            pAce->AceType == ACCESS_DENIED_OBJECT_ACE_TYPE) {
            return FALSE;
        }
    }
    return TRUE;
}

/* Ported from ds/security/ntmarta/newsrc/geefa.cxx MartaGetAceToEntrySize */
WASM_EXPORT DWORD MartaGetAceToEntrySize(const void *pAce, DWORD *pLen, DWORD *pCount) {
    const ACE_HEADER *hdr = (const ACE_HEADER *)pAce;
    const void *pSid;
    DWORD len = 0U;
    DWORD count = 0U;

    if (pAce == NULL || pLen == NULL || pCount == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    switch (hdr->AceType) {
    case ACCESS_ALLOWED_ACE_TYPE:
    case ACCESS_DENIED_ACE_TYPE:
    case SYSTEM_AUDIT_ACE_TYPE:
    case SYSTEM_ALARM_ACE_TYPE:
        pSid = (const BYTE *)pAce + 8U;
        if (!IsValidSid(pSid)) {
            return ERROR_INVALID_PARAMETER;
        }
        len = marta_align4(GetLengthSid(pSid));
        break;
    case ACCESS_ALLOWED_OBJECT_ACE_TYPE:
    case ACCESS_DENIED_OBJECT_ACE_TYPE:
    case SYSTEM_AUDIT_OBJECT_ACE_TYPE:
    case SYSTEM_ALARM_OBJECT_ACE_TYPE:
        pSid = marta_ace_sid_ptr(pAce);
        if (pSid == NULL || !IsValidSid(pSid)) {
            return ERROR_INVALID_PARAMETER;
        }
        /* OBJECTS_AND_SID size on 32-bit is 40 bytes (DWORD + 2 GUID + ptr) */
        len = marta_align4(GetLengthSid(pSid)) + 40U;
        break;
    default:
        return ERROR_INVALID_PARAMETER;
    }
    switch (hdr->AceType) {
    case SYSTEM_AUDIT_ACE_TYPE:
    case SYSTEM_ALARM_ACE_TYPE:
    case SYSTEM_AUDIT_OBJECT_ACE_TYPE:
    case SYSTEM_ALARM_OBJECT_ACE_TYPE:
        count = 0U;
        if (hdr->AceFlags & SUCCESSFUL_ACCESS_ACE_FLAG) {
            count++;
        }
        if (hdr->AceFlags & FAILED_ACCESS_ACE_FLAG) {
            count++;
        }
        if (count == 0U) {
            return ERROR_INVALID_PARAMETER;
        }
        break;
    default:
        count = 1U;
        break;
    }
    *pLen = len;
    *pCount = count;
    return ERROR_SUCCESS;
}

/* ---- SECURITY_DESCRIPTOR core helpers ---- */

static BOOL marta_sd_is_self_rel(const void *pSD) {
    WORD ctrl = marta_read_u16_le((const BYTE *)pSD + 2U);
    return (ctrl & SE_SELF_RELATIVE) ? TRUE : FALSE;
}

static const void *marta_sd_owner_ptr(const void *pSD) {
    const BYTE *b = (const BYTE *)pSD;
    if (marta_sd_is_self_rel(pSD)) {
        DWORD off = marta_read_u32_le(b + 4U);
        return off ? (const void *)(b + off) : NULL;
    }
    return ((const SECURITY_DESCRIPTOR *)pSD)->Owner;
}

static const void *marta_sd_group_ptr(const void *pSD) {
    const BYTE *b = (const BYTE *)pSD;
    if (marta_sd_is_self_rel(pSD)) {
        DWORD off = marta_read_u32_le(b + 8U);
        return off ? (const void *)(b + off) : NULL;
    }
    return ((const SECURITY_DESCRIPTOR *)pSD)->Group;
}

static const ACL *marta_sd_sacl_ptr(const void *pSD) {
    const BYTE *b = (const BYTE *)pSD;
    WORD ctrl = marta_read_u16_le(b + 2U);
    if (!(ctrl & SE_SACL_PRESENT)) {
        return NULL;
    }
    if (ctrl & SE_SELF_RELATIVE) {
        DWORD off = marta_read_u32_le(b + 12U);
        return off ? (const ACL *)(b + off) : NULL;
    }
    return ((const SECURITY_DESCRIPTOR *)pSD)->Sacl;
}

static const ACL *marta_sd_dacl_ptr(const void *pSD) {
    const BYTE *b = (const BYTE *)pSD;
    WORD ctrl = marta_read_u16_le(b + 2U);
    if (!(ctrl & SE_DACL_PRESENT)) {
        return NULL;
    }
    if (ctrl & SE_SELF_RELATIVE) {
        DWORD off = marta_read_u32_le(b + 16U);
        return off ? (const ACL *)(b + off) : NULL;
    }
    return ((const SECURITY_DESCRIPTOR *)pSD)->Dacl;
}

WASM_EXPORT BOOL InitializeSecurityDescriptor(void *pSD, DWORD dwRevision) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSD;
    if (pSD == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwRevision != SECURITY_DESCRIPTOR_REVISION) {
        marta_set_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    sd->Revision = SECURITY_DESCRIPTOR_REVISION;
    sd->Sbz1 = 0U;
    sd->Control = 0U;
    sd->Owner = NULL;
    sd->Group = NULL;
    sd->Sacl = NULL;
    sd->Dacl = NULL;
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL IsValidSecurityDescriptor(const void *pSD) {
    const BYTE *b = (const BYTE *)pSD;
    const void *owner;
    const void *group;
    const ACL *sacl;
    const ACL *dacl;
    WORD ctrl;
    if (pSD == NULL) {
        return FALSE;
    }
    if (b[0] != SECURITY_DESCRIPTOR_REVISION) {
        return FALSE;
    }
    ctrl = marta_read_u16_le(b + 2U);
    if (ctrl & SE_SELF_RELATIVE) {
        DWORD oOff = marta_read_u32_le(b + 4U);
        DWORD gOff = marta_read_u32_le(b + 8U);
        DWORD sOff = marta_read_u32_le(b + 12U);
        DWORD dOff = marta_read_u32_le(b + 16U);
        if (oOff != 0U && (oOff < 20U || (oOff & 3U) != 0U)) {
            return FALSE;
        }
        if (gOff != 0U && (gOff < 20U || (gOff & 3U) != 0U)) {
            return FALSE;
        }
        if (sOff != 0U && (sOff < 20U || (sOff & 3U) != 0U)) {
            return FALSE;
        }
        if (dOff != 0U && (dOff < 20U || (dOff & 3U) != 0U)) {
            return FALSE;
        }
    }
    owner = marta_sd_owner_ptr(pSD);
    group = marta_sd_group_ptr(pSD);
    sacl = marta_sd_sacl_ptr(pSD);
    dacl = marta_sd_dacl_ptr(pSD);
    if (owner != NULL && !IsValidSid(owner)) {
        return FALSE;
    }
    if (group != NULL && !IsValidSid(group)) {
        return FALSE;
    }
    if (sacl != NULL && !IsValidAcl(sacl)) {
        return FALSE;
    }
    if (dacl != NULL && !IsValidAcl(dacl)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT DWORD GetSecurityDescriptorLength(const void *pSD) {
    const void *owner;
    const void *group;
    const ACL *sacl;
    const ACL *dacl;
    DWORD len = 20U;
    if (!IsValidSecurityDescriptor(pSD)) {
        marta_set_error(ERROR_INVALID_SECURITY_DESCR);
        return 0U;
    }
    owner = marta_sd_owner_ptr(pSD);
    group = marta_sd_group_ptr(pSD);
    sacl = marta_sd_sacl_ptr(pSD);
    dacl = marta_sd_dacl_ptr(pSD);
    if (owner != NULL) {
        len += marta_align4(GetLengthSid(owner));
    }
    if (group != NULL) {
        len += marta_align4(GetLengthSid(group));
    }
    if (sacl != NULL) {
        len += marta_align4(sacl->AclSize);
    }
    if (dacl != NULL) {
        len += marta_align4(dacl->AclSize);
    }
    return len;
}

WASM_EXPORT BOOL GetSecurityDescriptorControl(
    const void *pSD,
    WORD *pControl,
    DWORD *lpdwRevision) {
    if (!IsValidSecurityDescriptor(pSD) || pControl == NULL || lpdwRevision == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *pControl = marta_read_u16_le((const BYTE *)pSD + 2U);
    *lpdwRevision = (DWORD)((const BYTE *)pSD)[0];
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL SetSecurityDescriptorControl(
    void *pSD,
    WORD ControlBitsOfInterest,
    WORD ControlBitsToSet) {
    BYTE *b = (BYTE *)pSD;
    WORD ctrl;
    WORD mask;
    if (!IsValidSecurityDescriptor(pSD)) {
        marta_set_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }
    /* Disallow toggling SE_SELF_RELATIVE directly */
    mask = (WORD)(ControlBitsOfInterest & ~SE_SELF_RELATIVE);
    ctrl = marta_read_u16_le(b + 2U);
    ctrl = (WORD)((ctrl & ~mask) | (ControlBitsToSet & mask));
    marta_write_u16_le(b + 2U, ctrl);
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL SetSecurityDescriptorOwner(void *pSD, void *pOwner, BOOL bOwnerDefaulted) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSD;
    if (!IsValidSecurityDescriptor(pSD) || marta_sd_is_self_rel(pSD)) {
        marta_set_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }
    if (pOwner != NULL && !IsValidSid(pOwner)) {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    sd->Owner = pOwner;
    if (bOwnerDefaulted) {
        sd->Control |= SE_OWNER_DEFAULTED;
    } else {
        sd->Control &= (WORD)~SE_OWNER_DEFAULTED;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL GetSecurityDescriptorOwner(
    const void *pSD,
    void **ppOwner,
    BOOL *lpbOwnerDefaulted) {
    WORD ctrl;
    if (!IsValidSecurityDescriptor(pSD) || ppOwner == NULL || lpbOwnerDefaulted == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    ctrl = marta_read_u16_le((const BYTE *)pSD + 2U);
    *ppOwner = (void *)marta_sd_owner_ptr(pSD);
    *lpbOwnerDefaulted = (ctrl & SE_OWNER_DEFAULTED) ? TRUE : FALSE;
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL SetSecurityDescriptorGroup(void *pSD, void *pGroup, BOOL bGroupDefaulted) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSD;
    if (!IsValidSecurityDescriptor(pSD) || marta_sd_is_self_rel(pSD)) {
        marta_set_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }
    if (pGroup != NULL && !IsValidSid(pGroup)) {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    sd->Group = pGroup;
    if (bGroupDefaulted) {
        sd->Control |= SE_GROUP_DEFAULTED;
    } else {
        sd->Control &= (WORD)~SE_GROUP_DEFAULTED;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL GetSecurityDescriptorGroup(
    const void *pSD,
    void **ppGroup,
    BOOL *lpbGroupDefaulted) {
    WORD ctrl;
    if (!IsValidSecurityDescriptor(pSD) || ppGroup == NULL || lpbGroupDefaulted == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    ctrl = marta_read_u16_le((const BYTE *)pSD + 2U);
    *ppGroup = (void *)marta_sd_group_ptr(pSD);
    *lpbGroupDefaulted = (ctrl & SE_GROUP_DEFAULTED) ? TRUE : FALSE;
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL SetSecurityDescriptorDacl(
    void *pSD,
    BOOL bDaclPresent,
    void *pDacl,
    BOOL bDaclDefaulted) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSD;
    if (!IsValidSecurityDescriptor(pSD) || marta_sd_is_self_rel(pSD)) {
        marta_set_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }
    if (bDaclPresent) {
        if (pDacl != NULL && !IsValidAcl(pDacl)) {
            marta_set_error(ERROR_INVALID_ACL);
            return FALSE;
        }
        sd->Control |= SE_DACL_PRESENT;
        sd->Dacl = (ACL *)pDacl;
        if (bDaclDefaulted) {
            sd->Control |= SE_DACL_DEFAULTED;
        } else {
            sd->Control &= (WORD)~SE_DACL_DEFAULTED;
        }
    } else {
        sd->Control &= (WORD)~(SE_DACL_PRESENT | SE_DACL_DEFAULTED);
        sd->Dacl = NULL;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL GetSecurityDescriptorDacl(
    const void *pSD,
    BOOL *lpbDaclPresent,
    void **ppDacl,
    BOOL *lpbDaclDefaulted) {
    WORD ctrl;
    if (!IsValidSecurityDescriptor(pSD) || lpbDaclPresent == NULL ||
        ppDacl == NULL || lpbDaclDefaulted == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    ctrl = marta_read_u16_le((const BYTE *)pSD + 2U);
    if (ctrl & SE_DACL_PRESENT) {
        *lpbDaclPresent = TRUE;
        *ppDacl = (void *)marta_sd_dacl_ptr(pSD);
        *lpbDaclDefaulted = (ctrl & SE_DACL_DEFAULTED) ? TRUE : FALSE;
    } else {
        *lpbDaclPresent = FALSE;
        *ppDacl = NULL;
        *lpbDaclDefaulted = FALSE;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL SetSecurityDescriptorSacl(
    void *pSD,
    BOOL bSaclPresent,
    void *pSacl,
    BOOL bSaclDefaulted) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSD;
    if (!IsValidSecurityDescriptor(pSD) || marta_sd_is_self_rel(pSD)) {
        marta_set_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }
    if (bSaclPresent) {
        if (pSacl != NULL && !IsValidAcl(pSacl)) {
            marta_set_error(ERROR_INVALID_ACL);
            return FALSE;
        }
        sd->Control |= SE_SACL_PRESENT;
        sd->Sacl = (ACL *)pSacl;
        if (bSaclDefaulted) {
            sd->Control |= SE_SACL_DEFAULTED;
        } else {
            sd->Control &= (WORD)~SE_SACL_DEFAULTED;
        }
    } else {
        sd->Control &= (WORD)~(SE_SACL_PRESENT | SE_SACL_DEFAULTED);
        sd->Sacl = NULL;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL GetSecurityDescriptorSacl(
    const void *pSD,
    BOOL *lpbSaclPresent,
    void **ppSacl,
    BOOL *lpbSaclDefaulted) {
    WORD ctrl;
    if (!IsValidSecurityDescriptor(pSD) || lpbSaclPresent == NULL ||
        ppSacl == NULL || lpbSaclDefaulted == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    ctrl = marta_read_u16_le((const BYTE *)pSD + 2U);
    if (ctrl & SE_SACL_PRESENT) {
        *lpbSaclPresent = TRUE;
        *ppSacl = (void *)marta_sd_sacl_ptr(pSD);
        *lpbSaclDefaulted = (ctrl & SE_SACL_DEFAULTED) ? TRUE : FALSE;
    } else {
        *lpbSaclPresent = FALSE;
        *ppSacl = NULL;
        *lpbSaclDefaulted = FALSE;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL MakeSelfRelativeSD(
    const void *pAbsoluteSD,
    void *pSelfRelativeSD,
    DWORD *lpdwBufferLength) {
    const void *owner;
    const void *group;
    const ACL *sacl;
    const ACL *dacl;
    DWORD needed;
    WORD ctrl;
    BYTE *out = (BYTE *)pSelfRelativeSD;
    DWORD off = 20U;

    if (!IsValidSecurityDescriptor(pAbsoluteSD) || lpdwBufferLength == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    needed = GetSecurityDescriptorLength(pAbsoluteSD);
    if (pSelfRelativeSD == NULL || *lpdwBufferLength < needed) {
        *lpdwBufferLength = needed;
        marta_set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    owner = marta_sd_owner_ptr(pAbsoluteSD);
    group = marta_sd_group_ptr(pAbsoluteSD);
    sacl = marta_sd_sacl_ptr(pAbsoluteSD);
    dacl = marta_sd_dacl_ptr(pAbsoluteSD);
    ctrl = marta_read_u16_le((const BYTE *)pAbsoluteSD + 2U);

    marta_memset(out, 0U, needed);
    out[0] = SECURITY_DESCRIPTOR_REVISION;
    out[1] = 0U;
    marta_write_u16_le(out + 2U, (WORD)(ctrl | SE_SELF_RELATIVE));

    if (sacl != NULL) {
        DWORD sz = sacl->AclSize;
        marta_write_u32_le(out + 12U, off);
        marta_memcpy(out + off, sacl, sz);
        off += marta_align4(sz);
    }
    if (dacl != NULL) {
        DWORD sz = dacl->AclSize;
        marta_write_u32_le(out + 16U, off);
        marta_memcpy(out + off, dacl, sz);
        off += marta_align4(sz);
    }
    if (owner != NULL) {
        DWORD sz = GetLengthSid(owner);
        marta_write_u32_le(out + 4U, off);
        marta_memcpy(out + off, owner, sz);
        off += marta_align4(sz);
    }
    if (group != NULL) {
        DWORD sz = GetLengthSid(group);
        marta_write_u32_le(out + 8U, off);
        marta_memcpy(out + off, group, sz);
        off += marta_align4(sz);
    }
    *lpdwBufferLength = needed;
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL MakeAbsoluteSD(
    const void *pSelfRelativeSD,
    void *pAbsoluteSD,
    DWORD *lpdwAbsoluteSDSize,
    void *pDacl,
    DWORD *lpdwDaclSize,
    void *pSacl,
    DWORD *lpdwSaclSize,
    void *pOwner,
    DWORD *lpdwOwnerSize,
    void *pPrimaryGroup,
    DWORD *lpdwPrimaryGroupSize) {
    const void *owner;
    const void *group;
    const ACL *sacl;
    const ACL *dacl;
    DWORD reqSD = 20U;
    DWORD reqDacl = 0U;
    DWORD reqSacl = 0U;
    DWORD reqOwner = 0U;
    DWORD reqGroup = 0U;
    BOOL ok = TRUE;
    WORD ctrl;
    SECURITY_DESCRIPTOR *absSD;

    if (!IsValidSecurityDescriptor(pSelfRelativeSD) ||
        lpdwAbsoluteSDSize == NULL || lpdwDaclSize == NULL ||
        lpdwSaclSize == NULL || lpdwOwnerSize == NULL || lpdwPrimaryGroupSize == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    owner = marta_sd_owner_ptr(pSelfRelativeSD);
    group = marta_sd_group_ptr(pSelfRelativeSD);
    sacl = marta_sd_sacl_ptr(pSelfRelativeSD);
    dacl = marta_sd_dacl_ptr(pSelfRelativeSD);

    if (dacl != NULL) {
        reqDacl = dacl->AclSize;
    }
    if (sacl != NULL) {
        reqSacl = sacl->AclSize;
    }
    if (owner != NULL) {
        reqOwner = GetLengthSid(owner);
    }
    if (group != NULL) {
        reqGroup = GetLengthSid(group);
    }
    if (*lpdwAbsoluteSDSize < reqSD || pAbsoluteSD == NULL) {
        ok = FALSE;
    }
    if (*lpdwDaclSize < reqDacl || (reqDacl > 0U && pDacl == NULL)) {
        ok = FALSE;
    }
    if (*lpdwSaclSize < reqSacl || (reqSacl > 0U && pSacl == NULL)) {
        ok = FALSE;
    }
    if (*lpdwOwnerSize < reqOwner || (reqOwner > 0U && pOwner == NULL)) {
        ok = FALSE;
    }
    if (*lpdwPrimaryGroupSize < reqGroup || (reqGroup > 0U && pPrimaryGroup == NULL)) {
        ok = FALSE;
    }
    *lpdwAbsoluteSDSize = reqSD;
    *lpdwDaclSize = reqDacl;
    *lpdwSaclSize = reqSacl;
    *lpdwOwnerSize = reqOwner;
    *lpdwPrimaryGroupSize = reqGroup;
    if (!ok) {
        marta_set_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    ctrl = (WORD)(marta_read_u16_le((const BYTE *)pSelfRelativeSD + 2U) & ~SE_SELF_RELATIVE);
    absSD = (SECURITY_DESCRIPTOR *)pAbsoluteSD;
    absSD->Revision = SECURITY_DESCRIPTOR_REVISION;
    absSD->Sbz1 = 0U;
    absSD->Control = ctrl;
    absSD->Owner = NULL;
    absSD->Group = NULL;
    absSD->Sacl = NULL;
    absSD->Dacl = NULL;
    if (reqDacl > 0U) {
        marta_memcpy(pDacl, dacl, reqDacl);
        absSD->Dacl = (ACL *)pDacl;
    }
    if (reqSacl > 0U) {
        marta_memcpy(pSacl, sacl, reqSacl);
        absSD->Sacl = (ACL *)pSacl;
    }
    if (reqOwner > 0U) {
        marta_memcpy(pOwner, owner, reqOwner);
        absSD->Owner = pOwner;
    }
    if (reqGroup > 0U) {
        marta_memcpy(pPrimaryGroup, group, reqGroup);
        absSD->Group = pPrimaryGroup;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

/*
 * Based on ds/security/ntmarta/newsrc/alsup.cxx EqualSecurityDescriptors.
 * Note: NT 5.1 alsup.cxx compared memcmp(...) directly instead of memcmp(...) == 0
 * and required identical Control (including SE_SELF_RELATIVE). Here we compare
 * semantic equality across both absolute and self-relative representations.
 */
WASM_EXPORT BOOL EqualSecurityDescriptors(const void *pSD1, const void *pSD2) {
    WORD c1;
    WORD c2;
    const ACL *a1;
    const ACL *a2;
    const void *s1;
    const void *s2;
    if (!IsValidSecurityDescriptor(pSD1) || !IsValidSecurityDescriptor(pSD2)) {
        marta_set_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }
    c1 = (WORD)(marta_read_u16_le((const BYTE *)pSD1 + 2U) & ~SE_SELF_RELATIVE);
    c2 = (WORD)(marta_read_u16_le((const BYTE *)pSD2 + 2U) & ~SE_SELF_RELATIVE);
    if (c1 != c2) {
        return FALSE;
    }
    a1 = marta_sd_dacl_ptr(pSD1);
    a2 = marta_sd_dacl_ptr(pSD2);
    if ((a1 == NULL) != (a2 == NULL)) {
        return FALSE;
    }
    if (a1 != NULL) {
        if (a1->AclSize != a2->AclSize || marta_memcmp(a1, a2, a1->AclSize) != 0) {
            return FALSE;
        }
    }
    a1 = marta_sd_sacl_ptr(pSD1);
    a2 = marta_sd_sacl_ptr(pSD2);
    if ((a1 == NULL) != (a2 == NULL)) {
        return FALSE;
    }
    if (a1 != NULL) {
        if (a1->AclSize != a2->AclSize || marta_memcmp(a1, a2, a1->AclSize) != 0) {
            return FALSE;
        }
    }
    s1 = marta_sd_owner_ptr(pSD1);
    s2 = marta_sd_owner_ptr(pSD2);
    if ((s1 == NULL) != (s2 == NULL)) {
        return FALSE;
    }
    if (s1 != NULL && !EqualSid(s1, s2)) {
        return FALSE;
    }
    s1 = marta_sd_group_ptr(pSD1);
    s2 = marta_sd_group_ptr(pSD2);
    if ((s1 == NULL) != (s2 == NULL)) {
        return FALSE;
    }
    if (s1 != NULL && !EqualSid(s1, s2)) {
        return FALSE;
    }
    return TRUE;
}

/* ---- Generic mask mapping & EXPLICIT_ACCESS merging ---- */

WASM_EXPORT void MapGenericMask(DWORD *pAccessMask, const void *pGenericMapping) {
    const GENERIC_MAPPING *gm;
    DWORD mask;
    if (pAccessMask == NULL || pGenericMapping == NULL) {
        return;
    }
    gm = (const GENERIC_MAPPING *)pGenericMapping;
    mask = *pAccessMask;
    if (mask & GENERIC_READ) {
        mask &= ~GENERIC_READ;
        mask |= gm->GenericRead;
    }
    if (mask & GENERIC_WRITE) {
        mask &= ~GENERIC_WRITE;
        mask |= gm->GenericWrite;
    }
    if (mask & GENERIC_EXECUTE) {
        mask &= ~GENERIC_EXECUTE;
        mask |= gm->GenericExecute;
    }
    if (mask & GENERIC_ALL) {
        mask &= ~GENERIC_ALL;
        mask |= gm->GenericAll;
    }
    *pAccessMask = mask;
}

WASM_EXPORT BOOL NtMartaGetGenericMappingForObjectType(DWORD seObjectType, void *pGenericMapping) {
    GENERIC_MAPPING *gm = (GENERIC_MAPPING *)pGenericMapping;
    if (pGenericMapping == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    switch (seObjectType) {
    case SE_FILE_OBJECT:
        gm->GenericRead = STANDARD_RIGHTS_READ | 0x0089U;
        gm->GenericWrite = STANDARD_RIGHTS_WRITE | 0x0116U;
        gm->GenericExecute = STANDARD_RIGHTS_EXECUTE | 0x00A0U;
        gm->GenericAll = STANDARD_RIGHTS_REQUIRED | SYNCHRONIZE | 0x01FFU;
        break;
    case SE_REGISTRY_KEY:
    case SE_REGISTRY_WOW64_32KEY:
        gm->GenericRead = STANDARD_RIGHTS_READ | 0x0019U;
        gm->GenericWrite = STANDARD_RIGHTS_WRITE | 0x0006U;
        gm->GenericExecute = STANDARD_RIGHTS_EXECUTE | 0x0019U;
        gm->GenericAll = STANDARD_RIGHTS_REQUIRED | 0x003FU;
        break;
    case SE_SERVICE:
        gm->GenericRead = STANDARD_RIGHTS_READ | 0x008DU;
        gm->GenericWrite = STANDARD_RIGHTS_WRITE | 0x0002U;
        gm->GenericExecute = STANDARD_RIGHTS_EXECUTE | 0x0070U;
        gm->GenericAll = STANDARD_RIGHTS_REQUIRED | 0x01FFU;
        break;
    case SE_PRINTER:
        gm->GenericRead = STANDARD_RIGHTS_READ | 0x0008U;
        gm->GenericWrite = STANDARD_RIGHTS_WRITE | 0x0008U;
        gm->GenericExecute = STANDARD_RIGHTS_EXECUTE | 0x0008U;
        gm->GenericAll = STANDARD_RIGHTS_REQUIRED | 0x000CU;
        break;
    default:
        gm->GenericRead = STANDARD_RIGHTS_READ | 0x0001U;
        gm->GenericWrite = STANDARD_RIGHTS_WRITE | 0x0002U;
        gm->GenericExecute = STANDARD_RIGHTS_EXECUTE | 0x0004U;
        gm->GenericAll = STANDARD_RIGHTS_REQUIRED | 0x000FU;
        break;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL NtMartaMergeAccessMask(
    DWORD accessMode,
    DWORD existingAllow,
    DWORD existingDeny,
    DWORD newMask,
    DWORD *pOutAllow,
    DWORD *pOutDeny) {
    DWORD allow = existingAllow;
    DWORD deny = existingDeny;
    if (pOutAllow == NULL || pOutDeny == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    switch (accessMode) {
    case GRANT_ACCESS:
        allow |= newMask;
        deny &= ~newMask;
        break;
    case SET_ACCESS:
        allow = newMask;
        deny = 0U;
        break;
    case DENY_ACCESS:
        deny |= newMask;
        allow &= ~newMask;
        break;
    case REVOKE_ACCESS:
        allow = 0U;
        deny = 0U;
        break;
    case SET_AUDIT_SUCCESS:
    case SET_AUDIT_FAILURE:
        allow |= newMask;
        break;
    default:
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *pOutAllow = allow;
    *pOutDeny = deny;
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

#define MARTA_MAX_MERGE_ENTRIES 64U

typedef struct _MARTA_TRUSTEE_ACC {
    const void *pSid;
    DWORD allowMask;
    DWORD denyMask;
    BYTE inheritFlags;
    BYTE hasAllow;
    BYTE hasDeny;
    BYTE revoked;
} MARTA_TRUSTEE_ACC;

static DWORD marta_find_or_add_trustee(
    MARTA_TRUSTEE_ACC *table,
    DWORD *pCount,
    const void *pSid,
    BYTE inheritFlags) {
    DWORD i;
    for (i = 0U; i < *pCount; i++) {
        if (table[i].inheritFlags == inheritFlags && EqualSid(table[i].pSid, pSid)) {
            return i;
        }
    }
    if (*pCount >= MARTA_MAX_MERGE_ENTRIES) {
        return MARTA_MAX_MERGE_ENTRIES;
    }
    i = *pCount;
    table[i].pSid = pSid;
    table[i].allowMask = 0U;
    table[i].denyMask = 0U;
    table[i].inheritFlags = inheritFlags;
    table[i].hasAllow = 0U;
    table[i].hasDeny = 0U;
    table[i].revoked = 0U;
    (*pCount)++;
    return i;
}

/*
 * Merge explicit entries (MARTA_EXPLICIT_ENTRY array) with an optional existing ACL
 * and produce a canonical ACL (explicit deny, explicit allow, inherited ACEs preserved).
 */
WASM_EXPORT DWORD AccSetEntriesInAclSimple(
    DWORD cEntries,
    const void *pEntries,
    const void *pOldAcl,
    void *pNewAcl,
    DWORD *pcbNewAcl) {
    MARTA_TRUSTEE_ACC table[MARTA_MAX_MERGE_ENTRIES];
    DWORD tCount = 0U;
    const MARTA_EXPLICIT_ENTRY *entries = (const MARTA_EXPLICIT_ENTRY *)pEntries;
    const void *inheritedAces[MARTA_MAX_MERGE_ENTRIES];
    DWORD inhCount = 0U;
    DWORD rev = ACL_REVISION;
    DWORD totalSize = sizeof(ACL);
    DWORD i;

    if (pcbNewAcl == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (cEntries > 0U && pEntries == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pOldAcl != NULL && !IsValidAcl(pOldAcl)) {
        return ERROR_INVALID_ACL;
    }
    if (pOldAcl != NULL) {
        const ACL *oldAcl = (const ACL *)pOldAcl;
        const ACE_HEADER *hdr = (const ACE_HEADER *)marta_first_ace(oldAcl);
        if (oldAcl->AclRevision > rev) {
            rev = oldAcl->AclRevision;
        }
        for (i = 0U; i < (DWORD)oldAcl->AceCount; i++, hdr = (const ACE_HEADER *)marta_next_ace(hdr)) {
            if (hdr->AceFlags & INHERITED_ACE) {
                if (inhCount < MARTA_MAX_MERGE_ENTRIES) {
                    inheritedAces[inhCount++] = hdr;
                }
                continue;
            }
            if (hdr->AceType == ACCESS_ALLOWED_ACE_TYPE || hdr->AceType == ACCESS_DENIED_ACE_TYPE) {
                const void *pSid = (const BYTE *)hdr + 8U;
                DWORD mask = marta_read_u32_le((const BYTE *)hdr + 4U);
                BYTE flags = (BYTE)(hdr->AceFlags & VALID_INHERIT_FLAGS);
                DWORD idx = marta_find_or_add_trustee(table, &tCount, pSid, flags);
                if (idx >= MARTA_MAX_MERGE_ENTRIES) {
                    return ERROR_NOT_ENOUGH_MEMORY;
                }
                if (hdr->AceType == ACCESS_ALLOWED_ACE_TYPE) {
                    table[idx].allowMask |= mask;
                    table[idx].hasAllow = 1U;
                } else {
                    table[idx].denyMask |= mask;
                    table[idx].hasDeny = 1U;
                }
            }
        }
    }
    for (i = 0U; i < cEntries; i++) {
        const void *pSid = (const void *)(uintptr_t)entries[i].SidOffset;
        BYTE flags = (BYTE)(entries[i].grfInheritance & VALID_INHERIT_FLAGS);
        DWORD mode = entries[i].grfAccessMode;
        DWORD mask = entries[i].grfAccessPermissions;
        DWORD idx;
        DWORD newAllow = 0U;
        DWORD newDeny = 0U;
        if (!IsValidSid(pSid)) {
            return ERROR_INVALID_SID;
        }
        if (mode == REVOKE_ACCESS) {
            DWORD j;
            for (j = 0U; j < tCount; j++) {
                if (EqualSid(table[j].pSid, pSid)) {
                    table[j].allowMask = 0U;
                    table[j].denyMask = 0U;
                    table[j].hasAllow = 0U;
                    table[j].hasDeny = 0U;
                    table[j].revoked = 1U;
                }
            }
            continue;
        }
        idx = marta_find_or_add_trustee(table, &tCount, pSid, flags);
        if (idx >= MARTA_MAX_MERGE_ENTRIES) {
            return ERROR_NOT_ENOUGH_MEMORY;
        }
        if (!NtMartaMergeAccessMask(mode, table[idx].allowMask, table[idx].denyMask,
                                    mask, &newAllow, &newDeny)) {
            return ERROR_INVALID_PARAMETER;
        }
        table[idx].allowMask = newAllow;
        table[idx].denyMask = newDeny;
        table[idx].hasAllow = (newAllow != 0U) ? 1U : 0U;
        table[idx].hasDeny = (newDeny != 0U) ? 1U : 0U;
        table[idx].revoked = 0U;
    }
    for (i = 0U; i < tCount; i++) {
        DWORD sidLen = GetLengthSid(table[i].pSid);
        DWORD aceSize = marta_align4(8U + sidLen);
        if (table[i].hasDeny && table[i].denyMask != 0U) {
            totalSize += aceSize;
        }
        if (table[i].hasAllow && table[i].allowMask != 0U) {
            totalSize += aceSize;
        }
    }
    for (i = 0U; i < inhCount; i++) {
        const ACE_HEADER *hdr = (const ACE_HEADER *)inheritedAces[i];
        totalSize += hdr->AceSize;
    }
    if (pNewAcl == NULL || *pcbNewAcl < totalSize) {
        *pcbNewAcl = totalSize;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (!InitializeAcl(pNewAcl, totalSize, rev)) {
        return g_last_error;
    }
    /* Explicit DENY ACEs first */
    for (i = 0U; i < tCount; i++) {
        if (table[i].hasDeny && table[i].denyMask != 0U) {
            AddAccessDeniedAceEx(pNewAcl, rev, table[i].inheritFlags,
                                 table[i].denyMask, table[i].pSid);
        }
    }
    /* Explicit ALLOW ACEs next */
    for (i = 0U; i < tCount; i++) {
        if (table[i].hasAllow && table[i].allowMask != 0U) {
            AddAccessAllowedAceEx(pNewAcl, rev, table[i].inheritFlags,
                                  table[i].allowMask, table[i].pSid);
        }
    }
    /* Inherited ACEs preserved at end */
    for (i = 0U; i < inhCount; i++) {
        const ACE_HEADER *hdr = (const ACE_HEADER *)inheritedAces[i];
        AddAce(pNewAcl, rev, 0xFFFFFFFFU, hdr, hdr->AceSize);
    }
    *pcbNewAcl = totalSize;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD AccRewriteGetExplicitEntriesCount(const void *pAcl, DWORD *pcExplicitEntries) {
    const ACL *acl;
    const ACE_HEADER *hdr;
    DWORD total = 0U;
    DWORD i;
    if (pcExplicitEntries == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    *pcExplicitEntries = 0U;
    if (pAcl == NULL) {
        return ERROR_SUCCESS;
    }
    if (!IsValidAcl(pAcl)) {
        return ERROR_INVALID_ACL;
    }
    acl = (const ACL *)pAcl;
    hdr = (const ACE_HEADER *)marta_first_ace(acl);
    for (i = 0U; i < (DWORD)acl->AceCount; i++, hdr = (const ACE_HEADER *)marta_next_ace(hdr)) {
        DWORD len = 0U;
        DWORD cnt = 0U;
        if (hdr->AceFlags & INHERITED_ACE) {
            continue;
        }
        if (MartaGetAceToEntrySize(hdr, &len, &cnt) == ERROR_SUCCESS) {
            total += cnt;
        }
    }
    *pcExplicitEntries = total;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD AccRewriteGetExplicitEntryAt(
    const void *pAcl,
    DWORD targetIndex,
    DWORD *pAccessPermissions,
    DWORD *pAccessMode,
    DWORD *pInheritance,
    void *pOutSid,
    DWORD *pcbSid) {
    const ACL *acl;
    const ACE_HEADER *hdr;
    DWORD curIdx = 0U;
    DWORD i;
    if (pAcl == NULL || !IsValidAcl(pAcl)) {
        return ERROR_INVALID_ACL;
    }
    acl = (const ACL *)pAcl;
    hdr = (const ACE_HEADER *)marta_first_ace(acl);
    for (i = 0U; i < (DWORD)acl->AceCount; i++, hdr = (const ACE_HEADER *)marta_next_ace(hdr)) {
        if (hdr->AceFlags & INHERITED_ACE) {
            continue;
        }
        if (!marta_is_standard_ace_type(hdr->AceType)) {
            continue;
        }
        if (curIdx == targetIndex) {
            const void *pSid = (const BYTE *)hdr + 8U;
            DWORD sidLen = GetLengthSid(pSid);
            DWORD mode = NOT_USED_ACCESS;
            if (hdr->AceType == ACCESS_ALLOWED_ACE_TYPE) {
                mode = SET_ACCESS;
            } else if (hdr->AceType == ACCESS_DENIED_ACE_TYPE) {
                mode = DENY_ACCESS;
            } else if (hdr->AceFlags & SUCCESSFUL_ACCESS_ACE_FLAG) {
                mode = SET_AUDIT_SUCCESS;
            } else if (hdr->AceFlags & FAILED_ACCESS_ACE_FLAG) {
                mode = SET_AUDIT_FAILURE;
            }
            if (pAccessPermissions != NULL) {
                *pAccessPermissions = marta_read_u32_le((const BYTE *)hdr + 4U);
            }
            if (pAccessMode != NULL) {
                *pAccessMode = mode;
            }
            if (pInheritance != NULL) {
                *pInheritance = (DWORD)(hdr->AceFlags & VALID_INHERIT_FLAGS);
            }
            if (pcbSid != NULL) {
                if (pOutSid != NULL && *pcbSid >= sidLen) {
                    marta_memcpy(pOutSid, pSid, sidLen);
                    *pcbSid = sidLen;
                } else {
                    *pcbSid = sidLen;
                    if (pOutSid != NULL) {
                        return ERROR_INSUFFICIENT_BUFFER;
                    }
                }
            }
            return ERROR_SUCCESS;
        }
        curIdx++;
    }
    return ERROR_NO_SUCH_MEMBER;
}

/* ---- Canonicalize an ACL (explicit deny, explicit allow, inherited deny, inherited allow) ---- */

WASM_EXPORT DWORD NtMartaCanonicalizeAcl(const void *pSrcAcl, void *pDstAcl, DWORD *pcbDstAcl) {
    const ACL *src = (const ACL *)pSrcAcl;
    const ACE_HEADER *hdr;
    DWORD pass;
    DWORD i;
    DWORD need;
    if (!IsValidAcl(pSrcAcl) || pcbDstAcl == NULL) {
        return ERROR_INVALID_ACL;
    }
    need = marta_acl_bytes_in_use(src);
    if (pDstAcl == NULL || *pcbDstAcl < need) {
        *pcbDstAcl = need;
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (!InitializeAcl(pDstAcl, need, src->AclRevision)) {
        return g_last_error;
    }
    /*
     * Pass 0: explicit deny
     * Pass 1: explicit allow / other explicit
     * Pass 2: inherited deny
     * Pass 3: inherited allow / other inherited
     */
    for (pass = 0U; pass < 4U; pass++) {
        hdr = (const ACE_HEADER *)marta_first_ace(src);
        for (i = 0U; i < (DWORD)src->AceCount; i++, hdr = (const ACE_HEADER *)marta_next_ace(hdr)) {
            BOOL isInh = (hdr->AceFlags & INHERITED_ACE) ? TRUE : FALSE;
            BOOL isDeny = (hdr->AceType == ACCESS_DENIED_ACE_TYPE ||
                           hdr->AceType == ACCESS_DENIED_OBJECT_ACE_TYPE) ? TRUE : FALSE;
            DWORD bucket = (isInh ? 2U : 0U) + (isDeny ? 0U : 1U);
            if (bucket == pass) {
                AddAce(pDstAcl, src->AclRevision, 0xFFFFFFFFU, hdr, hdr->AceSize);
            }
        }
    }
    *pcbDstAcl = need;
    return ERROR_SUCCESS;
}

/* ---- AccessCheck & effective rights evaluation ---- */

static BOOL marta_sid_matches_subject(
    const void *pAceSid,
    const void *pUserSid,
    const DWORD *pGroupSidPtrs,
    DWORD cGroupSids) {
    DWORD i;
    if (pUserSid != NULL && EqualSid(pAceSid, pUserSid)) {
        return TRUE;
    }
    if (pGroupSidPtrs != NULL) {
        for (i = 0U; i < cGroupSids; i++) {
            const void *gs = (const void *)(uintptr_t)pGroupSidPtrs[i];
            if (gs != NULL && EqualSid(pAceSid, gs)) {
                return TRUE;
            }
        }
    }
    return FALSE;
}

WASM_EXPORT BOOL NtMartaGetEffectiveRights(
    const void *pAcl,
    const void *pUserSid,
    const DWORD *pGroupSidPtrs,
    DWORD cGroupSids,
    DWORD *pEffectiveMask) {
    const ACL *acl;
    const ACE_HEADER *hdr;
    DWORD allowed = 0U;
    DWORD denied = 0U;
    DWORD i;
    if (pEffectiveMask == NULL || (pUserSid != NULL && !IsValidSid(pUserSid))) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (pAcl == NULL) {
        *pEffectiveMask = 0xFFFFFFFFU;
        marta_set_error(ERROR_SUCCESS);
        return TRUE;
    }
    if (!IsValidAcl(pAcl)) {
        marta_set_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    acl = (const ACL *)pAcl;
    hdr = (const ACE_HEADER *)marta_first_ace(acl);
    for (i = 0U; i < (DWORD)acl->AceCount; i++, hdr = (const ACE_HEADER *)marta_next_ace(hdr)) {
        const void *aceSid;
        DWORD mask;
        if (hdr->AceFlags & INHERIT_ONLY_ACE) {
            continue;
        }
        if (hdr->AceType != ACCESS_ALLOWED_ACE_TYPE && hdr->AceType != ACCESS_DENIED_ACE_TYPE) {
            continue;
        }
        aceSid = (const BYTE *)hdr + 8U;
        if (!marta_sid_matches_subject(aceSid, pUserSid, pGroupSidPtrs, cGroupSids)) {
            continue;
        }
        mask = marta_read_u32_le((const BYTE *)hdr + 4U);
        if (hdr->AceType == ACCESS_DENIED_ACE_TYPE) {
            denied |= (mask & ~allowed);
        } else {
            allowed |= (mask & ~denied);
        }
    }
    *pEffectiveMask = allowed;
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL NtMartaAccessCheck(
    const void *pSD,
    const void *pUserSid,
    const DWORD *pGroupSidPtrs,
    DWORD cGroupSids,
    DWORD DesiredAccess,
    const void *pGenericMapping,
    DWORD *pGrantedAccess,
    BOOL *pAccessStatus) {
    WORD ctrl;
    const void *owner;
    const ACL *dacl;
    DWORD remaining;
    DWORD granted = 0U;
    BOOL maxAllowed = FALSE;
    BOOL isOwner = FALSE;
    const ACE_HEADER *hdr;
    DWORD i;

    if (!IsValidSecurityDescriptor(pSD) || pGrantedAccess == NULL || pAccessStatus == NULL) {
        marta_set_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (pUserSid != NULL && !IsValidSid(pUserSid)) {
        marta_set_error(ERROR_INVALID_SID);
        return FALSE;
    }
    *pGrantedAccess = 0U;
    *pAccessStatus = FALSE;

    remaining = DesiredAccess;
    if (remaining & MAXIMUM_ALLOWED) {
        maxAllowed = TRUE;
        remaining &= ~MAXIMUM_ALLOWED;
    }
    if (pGenericMapping != NULL) {
        MapGenericMask(&remaining, pGenericMapping);
    }
    /* No access requested succeeds immediately */
    if (remaining == 0U && !maxAllowed) {
        *pAccessStatus = TRUE;
        marta_set_error(ERROR_SUCCESS);
        return TRUE;
    }

    /* Check SE_DACL_PRESENT */
    ctrl = marta_read_u16_le((const BYTE *)pSD + 2U);
    if (!(ctrl & SE_DACL_PRESENT)) {
        *pGrantedAccess = maxAllowed && pGenericMapping != NULL
                              ? ((const GENERIC_MAPPING *)pGenericMapping)->GenericAll
                              : (remaining ? remaining : 0xFFFFFFFFU);
        *pAccessStatus = TRUE;
        marta_set_error(ERROR_SUCCESS);
        return TRUE;
    }
    dacl = marta_sd_dacl_ptr(pSD);
    if (dacl == NULL) {
        *pGrantedAccess = maxAllowed && pGenericMapping != NULL
                              ? ((const GENERIC_MAPPING *)pGenericMapping)->GenericAll
                              : (remaining ? remaining : 0xFFFFFFFFU);
        *pAccessStatus = TRUE;
        marta_set_error(ERROR_SUCCESS);
        return TRUE;
    }

    /* ACCESS_SYSTEM_SECURITY requires SeSecurityPrivilege (not held here) */
    if (!maxAllowed && (remaining & ACCESS_SYSTEM_SECURITY)) {
        marta_set_error(ERROR_SUCCESS);
        return TRUE;
    }

    owner = marta_sd_owner_ptr(pSD);
    if (owner != NULL && marta_sid_matches_subject(owner, pUserSid, pGroupSidPtrs, cGroupSids)) {
        isOwner = TRUE;
    }

    hdr = (const ACE_HEADER *)marta_first_ace(dacl);
    if (maxAllowed) {
        DWORD allowed = 0U;
        DWORD denied = 0U;
        for (i = 0U; i < (DWORD)dacl->AceCount; i++, hdr = (const ACE_HEADER *)marta_next_ace(hdr)) {
            const void *aceSid;
            DWORD mask;
            if (hdr->AceFlags & INHERIT_ONLY_ACE) {
                continue;
            }
            if (hdr->AceType != ACCESS_ALLOWED_ACE_TYPE && hdr->AceType != ACCESS_DENIED_ACE_TYPE) {
                continue;
            }
            aceSid = (const BYTE *)hdr + 8U;
            if (!marta_sid_matches_subject(aceSid, pUserSid, pGroupSidPtrs, cGroupSids)) {
                continue;
            }
            mask = marta_read_u32_le((const BYTE *)hdr + 4U);
            if (pGenericMapping != NULL) {
                MapGenericMask(&mask, pGenericMapping);
            }
            if (hdr->AceType == ACCESS_DENIED_ACE_TYPE) {
                denied |= (mask & ~allowed);
            } else {
                allowed |= (mask & ~denied);
            }
        }
        if (isOwner) {
            allowed |= (READ_CONTROL | WRITE_DAC);
        }
        if ((remaining & ~allowed) == 0U && allowed != 0U) {
            *pGrantedAccess = allowed;
            *pAccessStatus = TRUE;
        }
        marta_set_error(ERROR_SUCCESS);
        return TRUE;
    }

    for (i = 0U; i < (DWORD)dacl->AceCount && remaining != 0U;
         i++, hdr = (const ACE_HEADER *)marta_next_ace(hdr)) {
        const void *aceSid;
        DWORD mask;
        if (hdr->AceFlags & INHERIT_ONLY_ACE) {
            continue;
        }
        if (hdr->AceType != ACCESS_ALLOWED_ACE_TYPE && hdr->AceType != ACCESS_DENIED_ACE_TYPE) {
            continue;
        }
        aceSid = (const BYTE *)hdr + 8U;
        if (!marta_sid_matches_subject(aceSid, pUserSid, pGroupSidPtrs, cGroupSids)) {
            continue;
        }
        mask = marta_read_u32_le((const BYTE *)hdr + 4U);
        if (pGenericMapping != NULL) {
            MapGenericMask(&mask, pGenericMapping);
        }
        if (hdr->AceType == ACCESS_DENIED_ACE_TYPE) {
            if (mask & remaining) {
                *pGrantedAccess = 0U;
                *pAccessStatus = FALSE;
                marta_set_error(ERROR_SUCCESS);
                return TRUE;
            }
        } else {
            DWORD newlyGranted = mask & remaining;
            granted |= newlyGranted;
            remaining &= ~newlyGranted;
        }
    }

    /* Owner implicit rights: READ_CONTROL and WRITE_DAC */
    if (remaining != 0U && isOwner) {
        DWORD ownerRights = remaining & (READ_CONTROL | WRITE_DAC);
        granted |= ownerRights;
        remaining &= ~ownerRights;
    }

    if (remaining == 0U) {
        *pGrantedAccess = granted;
        *pAccessStatus = TRUE;
    }
    marta_set_error(ERROR_SUCCESS);
    return TRUE;
}
