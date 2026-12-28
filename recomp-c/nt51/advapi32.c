/*
 * NT 5.1 (Windows XP) advapi32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/rtl/sertl.c:              RtlValidSid, RtlEqualSid,
 *                                         RtlEqualPrefixSid,
 *                                         RtlLengthRequiredSid, RtlLengthSid,
 *                                         RtlInitializeSid, RtlCopySid,
 *                                         RtlIdentifierAuthoritySid,
 *                                         RtlSubAuthoritySid,
 *                                         RtlSubAuthorityCountSid,
 *                                         RtlAreAllAccessesGranted,
 *                                         RtlAreAnyAccessesGranted,
 *                                         RtlMapGenericMask,
 *                                         RtlCreateSecurityDescriptor,
 *                                         RtlValidSecurityDescriptor,
 *                                         RtlLengthSecurityDescriptor,
 *                                         RtlGetControlSecurityDescriptor,
 *                                         RtlSetControlSecurityDescriptor,
 *                                         RtlGetSecurityDescriptorRMControl,
 *                                         RtlSetSecurityDescriptorRMControl,
 *                                         RtlSetDaclSecurityDescriptor,
 *                                         RtlGetDaclSecurityDescriptor,
 *                                         RtlSetSaclSecurityDescriptor,
 *                                         RtlGetSaclSecurityDescriptor,
 *                                         RtlSetOwnerSecurityDescriptor,
 *                                         RtlGetOwnerSecurityDescriptor,
 *                                         RtlSetGroupSecurityDescriptor,
 *                                         RtlGetGroupSecurityDescriptor
 *   - base/ntos/rtl/acledit.c:            RtlCreateAcl, RtlValidAcl,
 *                                         RtlFirstFreeAce,
 *                                         RtlQueryInformationAcl,
 *                                         RtlSetInformationAcl, RtlGetAce,
 *                                         RtlAddAce, RtlDeleteAce,
 *                                         RtlAddAccessAllowedAce,
 *                                         RtlAddAccessAllowedAceEx,
 *                                         RtlAddAccessDeniedAce,
 *                                         RtlAddAccessDeniedAceEx,
 *                                         RtlAddAuditAccessAce,
 *                                         RtlAddAuditAccessAceEx
 *   - mergedcomponents/advapi32/isuni.c:  IsTextUnicode
 *   - base/ntos/rtl/nls.c:                RtlIsTextUnicode
 *   - mergedcomponents/advapi32/sddl.c:   ConvertSidToStringSidA,
 *                                         ConvertStringSidToSidA
 *   - mergedcomponents/advapi32/security.c: Advapi32 Win32 API wrappers
 *
 * Export names verified against mergedcomponents/advapi32/advapi32.def.
 * No UI stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types (32-bit ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint8_t  UCHAR;
typedef uint8_t  BOOLEAN;
typedef uint16_t WORD;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  INT;
typedef int32_t  NTSTATUS;
typedef uint32_t ACCESS_MASK;
typedef uint16_t SECURITY_DESCRIPTOR_CONTROL;
typedef uint32_t SIZE_T;

typedef void *PVOID;
typedef void *LPVOID;
typedef void *PSID;
typedef void *PSECURITY_DESCRIPTOR;
typedef const void *LPCVOID;
typedef const char *LPCSTR;
typedef char *LPSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes and NTSTATUS ---- */

#define STATUS_SUCCESS                 ((NTSTATUS)0x00000000)
#define STATUS_INVALID_PARAMETER       ((NTSTATUS)0xC000000D)
#define STATUS_BUFFER_TOO_SMALL        ((NTSTATUS)0xC0000023)
#define STATUS_NO_MEMORY               ((NTSTATUS)0xC0000017)
#define STATUS_UNKNOWN_REVISION        ((NTSTATUS)0xC0000058)
#define STATUS_INVALID_SECURITY_DESCR  ((NTSTATUS)0xC0000079)
#define STATUS_INVALID_SID             ((NTSTATUS)0xC0000078)
#define STATUS_INVALID_ACL             ((NTSTATUS)0xC0000077)
#define STATUS_REVISION_MISMATCH       ((NTSTATUS)0xC0000059)
#define STATUS_INVALID_OWNER           ((NTSTATUS)0xC000005A)
#define STATUS_INVALID_PRIMARY_GROUP   ((NTSTATUS)0xC000005B)
#define STATUS_BAD_DESCRIPTOR_FORMAT   ((NTSTATUS)0xC00000E7)
#define STATUS_ALLOTTED_SPACE_EXCEEDED ((NTSTATUS)0xC0000099)

#define ERROR_SUCCESS                  0u
#define ERROR_NOT_ENOUGH_MEMORY        8u
#define ERROR_INVALID_PARAMETER        87u
#define ERROR_INSUFFICIENT_BUFFER      122u
#define ERROR_INVALID_SID              1337u
#define ERROR_INVALID_ACL              1336u
#define ERROR_INVALID_SECURITY_DESCR   1338u
#define ERROR_UNKNOWN_REVISION         1305u
#define ERROR_REVISION_MISMATCH        1306u
#define ERROR_BAD_DESCRIPTOR_FORMAT    1361u
#define ERROR_ALLOTTED_SPACE_EXCEEDED  1344u
#define ERROR_NONE_MAPPED              1332u
#define ERROR_INVALID_DATA             13u

/* ---- Generic access mask constants (winnt.h) ---- */

#define GENERIC_READ     0x80000000u
#define GENERIC_WRITE    0x40000000u
#define GENERIC_EXECUTE  0x20000000u
#define GENERIC_ALL      0x10000000u

/* ---- SID constants and structures (winnt.h) ---- */

#define SID_REVISION             1u
#define SID_MAX_SUB_AUTHORITIES  15u

typedef struct {
    BYTE Value[6];
} SID_IDENTIFIER_AUTHORITY;

typedef struct {
    BYTE Revision;
    BYTE SubAuthorityCount;
    SID_IDENTIFIER_AUTHORITY IdentifierAuthority;
    DWORD SubAuthority[1];
} SID;

typedef SID *PISID;

/* ---- GENERIC_MAPPING (winnt.h) ---- */

typedef struct {
    ACCESS_MASK GenericRead;
    ACCESS_MASK GenericWrite;
    ACCESS_MASK GenericExecute;
    ACCESS_MASK GenericAll;
} GENERIC_MAPPING;

/* ---- ACL / ACE constants and structures (winnt.h) ---- */

#define ACL_REVISION    2u
#define ACL_REVISION2   2u
#define ACL_REVISION3   3u
#define ACL_REVISION4   4u
#define ACL_REVISION_DS 4u
#define MIN_ACL_REVISION 2u
#define MAX_ACL_REVISION 4u
#define MAXWORD         0xFFFFu
#define MAXDWORD        0xFFFFFFFFu

#define ACCESS_ALLOWED_ACE_TYPE        0x0u
#define ACCESS_DENIED_ACE_TYPE         0x1u
#define SYSTEM_AUDIT_ACE_TYPE          0x2u
#define SYSTEM_ALARM_ACE_TYPE          0x3u
#define ACCESS_ALLOWED_COMPOUND_ACE_TYPE 0x4u
#define ACCESS_ALLOWED_OBJECT_ACE_TYPE 0x5u
#define ACCESS_DENIED_OBJECT_ACE_TYPE  0x6u
#define SYSTEM_AUDIT_OBJECT_ACE_TYPE   0x7u
#define SYSTEM_ALARM_OBJECT_ACE_TYPE   0x8u

#define SUCCESSFUL_ACCESS_ACE_FLAG     0x40u
#define FAILED_ACCESS_ACE_FLAG         0x80u

#define VALID_INHERIT_FLAGS            0x1Fu

#define ACL_REVISION_INFO_CLASS        1u
#define ACL_SIZE_INFO_CLASS            2u

typedef struct {
    BYTE AclRevision;
    BYTE Sbz1;
    WORD AclSize;
    WORD AceCount;
    WORD Sbz2;
} ACL;

typedef ACL *PACL;

typedef struct {
    BYTE AceType;
    BYTE AceFlags;
    WORD AceSize;
} ACE_HEADER;

typedef ACE_HEADER *PACE_HEADER;

typedef struct {
    ACE_HEADER Header;
    ACCESS_MASK Mask;
    DWORD SidStart;
} KNOWN_ACE;

typedef KNOWN_ACE *PKNOWN_ACE;

typedef struct {
    DWORD AclRevision;
} ACL_REVISION_INFORMATION;

typedef struct {
    DWORD AceCount;
    DWORD AclBytesInUse;
    DWORD AclBytesFree;
} ACL_SIZE_INFORMATION;

/* ---- Security Descriptor constants and structures (winnt.h) ---- */

#define SECURITY_DESCRIPTOR_REVISION  1u

#define SE_OWNER_DEFAULTED            0x0001u
#define SE_GROUP_DEFAULTED            0x0002u
#define SE_DACL_PRESENT               0x0004u
#define SE_DACL_DEFAULTED             0x0008u
#define SE_SACL_PRESENT               0x0010u
#define SE_SACL_DEFAULTED             0x0020u
#define SE_DACL_AUTO_INHERIT_REQ      0x0100u
#define SE_SACL_AUTO_INHERIT_REQ      0x0200u
#define SE_DACL_AUTO_INHERITED        0x0400u
#define SE_SACL_AUTO_INHERITED        0x0800u
#define SE_DACL_PROTECTED             0x1000u
#define SE_SACL_PROTECTED             0x2000u
#define SE_RM_CONTROL_VALID           0x4000u
#define SE_SELF_RELATIVE              0x8000u

typedef struct {
    BYTE Revision;
    BYTE Sbz1;
    SECURITY_DESCRIPTOR_CONTROL Control;
    PSID Owner;
    PSID Group;
    PACL Sacl;
    PACL Dacl;
} SECURITY_DESCRIPTOR;

typedef struct {
    BYTE Revision;
    BYTE Sbz1;
    SECURITY_DESCRIPTOR_CONTROL Control;
    DWORD Owner;
    DWORD Group;
    DWORD Sacl;
    DWORD Dacl;
} SECURITY_DESCRIPTOR_RELATIVE;

/* ---- IsTextUnicode constants (ntrtl.h / winnt.h) ---- */

#define IS_TEXT_UNICODE_ASCII16               0x0001u
#define IS_TEXT_UNICODE_STATISTICS            0x0002u
#define IS_TEXT_UNICODE_CONTROLS              0x0004u
#define IS_TEXT_UNICODE_SIGNATURE             0x0008u
#define IS_TEXT_UNICODE_REVERSE_ASCII16       0x0010u
#define IS_TEXT_UNICODE_REVERSE_STATISTICS    0x0020u
#define IS_TEXT_UNICODE_REVERSE_CONTROLS      0x0040u
#define IS_TEXT_UNICODE_REVERSE_SIGNATURE     0x0080u
#define IS_TEXT_UNICODE_ILLEGAL_CHARS         0x0100u
#define IS_TEXT_UNICODE_ODD_LENGTH            0x0200u
#define IS_TEXT_UNICODE_DBCS_LEADBYTE         0x0400u
#define IS_TEXT_UNICODE_NULL_BYTES            0x1000u
#define IS_TEXT_UNICODE_UNICODE_MASK          0x000Fu
#define IS_TEXT_UNICODE_REVERSE_MASK          0x00F0u
#define IS_TEXT_UNICODE_NOT_UNICODE_MASK      0x0F00u
#define IS_TEXT_UNICODE_NOT_ASCII_MASK        0xF000u

#define REVERSE_BYTE_ORDER_MARK   0xFFFEu
#define BYTE_ORDER_MARK           0xFEFFu
#define PARAGRAPH_SEPARATOR       0x2029u
#define LINE_SEPARATOR            0x2028u
#define UNICODE_TAB               0x0009u
#define UNICODE_LF                0x000Au
#define UNICODE_CR                0x000Du
#define UNICODE_SPACE             0x0020u
#define UNICODE_CJK_SPACE         0x3000u
#define UNICODE_R_TAB             0x0900u
#define UNICODE_R_LF              0x0A00u
#define UNICODE_R_CR              0x0D00u
#define UNICODE_R_SPACE           0x2000u
#define UNICODE_FFFF              0xFFFFu
#define UNICODE_NULL              0x0000u
#define ASCII_CRLF                0x0A0Du

/* ---- Internal state and freestanding arena ---- */

static DWORD g_last_error = ERROR_SUCCESS;

#define ADVAPI_HEAP_SIZE 65536u
static uint8_t g_heap[ADVAPI_HEAP_SIZE] __attribute__((aligned(8)));
static uint32_t g_heap_off = 0;

static void set_last_error(DWORD err) {
    g_last_error = err;
}

static void zero_mem(void *dst, SIZE_T n) {
    BYTE *p = (BYTE *)dst;
    SIZE_T i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void copy_mem(void *dst, const void *src, SIZE_T n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    SIZE_T i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static void move_mem(void *dst, const void *src, SIZE_T n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    SIZE_T i;
    if (d == s || n == 0) {
        return;
    }
    if (d < s) {
        for (i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
}

static int equal_mem(const void *a, const void *b, SIZE_T n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    SIZE_T i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return 0;
        }
    }
    return 1;
}

static DWORD long_align_size(DWORD size) {
    return (size + 3u) & ~3u;
}

static int is_word_aligned(DWORD val) {
    return (val & 1u) == 0u;
}

static int is_long_aligned(DWORD val) {
    return (val & 3u) == 0u;
}

WASM_EXPORT
DWORD advapi32_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT
void advapi32_set_last_error(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT
void *advapi32_alloc(DWORD size) {
    DWORD aligned;
    void *ptr;
    if (size == 0) {
        size = 1;
    }
    aligned = (size + 7u) & ~7u;
    if (g_heap_off > ADVAPI_HEAP_SIZE || aligned > ADVAPI_HEAP_SIZE - g_heap_off) {
        return NULL;
    }
    ptr = &g_heap[g_heap_off];
    g_heap_off += aligned;
    return ptr;
}

WASM_EXPORT
void advapi32_reset_heap(void) {
    g_heap_off = 0;
}

/* ---- SID functions (base/ntos/rtl/sertl.c) ---- */

WASM_EXPORT
DWORD GetSidLengthRequired(BYTE nSubAuthorityCount) {
    return 8u + (4u * (DWORD)nSubAuthorityCount);
}

WASM_EXPORT
BOOL IsValidSid(PSID pSid) {
    PISID isid = (PISID)pSid;
    if (isid != NULL && (isid->Revision & 0x0Fu) == SID_REVISION) {
        if (isid->SubAuthorityCount <= SID_MAX_SUB_AUTHORITIES) {
            return TRUE;
        }
    }
    return FALSE;
}

WASM_EXPORT
DWORD GetLengthSid(PSID pSid) {
    PISID isid = (PISID)pSid;
    return GetSidLengthRequired(isid->SubAuthorityCount);
}

WASM_EXPORT
BOOL EqualSid(PSID pSid1, PSID pSid2) {
    PISID s1 = (PISID)pSid1;
    PISID s2 = (PISID)pSid2;
    if (s1 == NULL || s2 == NULL) {
        return FALSE;
    }
    if (s1->Revision == s2->Revision &&
        s1->SubAuthorityCount == s2->SubAuthorityCount) {
        DWORD len = GetSidLengthRequired(s1->SubAuthorityCount);
        return equal_mem(s1, s2, len) ? TRUE : FALSE;
    }
    return FALSE;
}

WASM_EXPORT
BOOL EqualPrefixSid(PSID pSid1, PSID pSid2) {
    PISID s1 = (PISID)pSid1;
    PISID s2 = (PISID)pSid2;
    DWORD i;
    if (s1 == NULL || s2 == NULL) {
        return FALSE;
    }
    if (s1->Revision != s2->Revision) {
        return FALSE;
    }
    for (i = 0; i < 6; i++) {
        if (s1->IdentifierAuthority.Value[i] != s2->IdentifierAuthority.Value[i]) {
            return FALSE;
        }
    }
    if (s1->SubAuthorityCount != s2->SubAuthorityCount) {
        return FALSE;
    }
    if (s1->SubAuthorityCount == 0) {
        return TRUE;
    }
    for (i = 0; i < (DWORD)(s1->SubAuthorityCount - 1u); i++) {
        if (s1->SubAuthority[i] != s2->SubAuthority[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT
BOOL InitializeSid(
    PSID Sid,
    const SID_IDENTIFIER_AUTHORITY *pIdentifierAuthority,
    BYTE nSubAuthorityCount
) {
    PISID isid = (PISID)Sid;
    if (isid == NULL || pIdentifierAuthority == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (nSubAuthorityCount > SID_MAX_SUB_AUTHORITIES) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    isid->Revision = (BYTE)SID_REVISION;
    isid->SubAuthorityCount = nSubAuthorityCount;
    isid->IdentifierAuthority = *pIdentifierAuthority;
    return TRUE;
}

WASM_EXPORT
BOOL AllocateAndInitializeSid(
    const SID_IDENTIFIER_AUTHORITY *pIdentifierAuthority,
    BYTE nSubAuthorityCount,
    DWORD nSubAuthority0,
    DWORD nSubAuthority1,
    DWORD nSubAuthority2,
    DWORD nSubAuthority3,
    DWORD nSubAuthority4,
    DWORD nSubAuthority5,
    DWORD nSubAuthority6,
    DWORD nSubAuthority7,
    PSID *pSid
) {
    PISID isid;
    if (pIdentifierAuthority == NULL || pSid == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (nSubAuthorityCount > 8u) {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    isid = (PISID)advapi32_alloc(GetSidLengthRequired(nSubAuthorityCount));
    if (isid == NULL) {
        set_last_error(ERROR_NOT_ENOUGH_MEMORY);
        return FALSE;
    }
    isid->Revision = (BYTE)SID_REVISION;
    isid->SubAuthorityCount = nSubAuthorityCount;
    isid->IdentifierAuthority = *pIdentifierAuthority;
    switch (nSubAuthorityCount) {
        case 8: isid->SubAuthority[7] = nSubAuthority7; /* fallthrough */
        case 7: isid->SubAuthority[6] = nSubAuthority6; /* fallthrough */
        case 6: isid->SubAuthority[5] = nSubAuthority5; /* fallthrough */
        case 5: isid->SubAuthority[4] = nSubAuthority4; /* fallthrough */
        case 4: isid->SubAuthority[3] = nSubAuthority3; /* fallthrough */
        case 3: isid->SubAuthority[2] = nSubAuthority2; /* fallthrough */
        case 2: isid->SubAuthority[1] = nSubAuthority1; /* fallthrough */
        case 1: isid->SubAuthority[0] = nSubAuthority0; /* fallthrough */
        case 0: break;
    }
    *pSid = isid;
    return TRUE;
}

WASM_EXPORT
PVOID FreeSid(PSID pSid) {
    (void)pSid;
    return NULL;
}

WASM_EXPORT
BOOL CopySid(DWORD nDestinationSidLength, PSID pDestinationSid, PSID pSourceSid) {
    DWORD needed;
    if (pDestinationSid == NULL || pSourceSid == NULL || !IsValidSid(pSourceSid)) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    needed = GetLengthSid(pSourceSid);
    if (needed > nDestinationSidLength) {
        set_last_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    copy_mem(pDestinationSid, pSourceSid, needed);
    return TRUE;
}

WASM_EXPORT
SID_IDENTIFIER_AUTHORITY *GetSidIdentifierAuthority(PSID pSid) {
    return &(((PISID)pSid)->IdentifierAuthority);
}

WASM_EXPORT
DWORD *GetSidSubAuthority(PSID pSid, DWORD nSubAuthority) {
    return &(((PISID)pSid)->SubAuthority[nSubAuthority]);
}

WASM_EXPORT
BYTE *GetSidSubAuthorityCount(PSID pSid) {
    return &(((PISID)pSid)->SubAuthorityCount);
}

/* ---- Access mask functions (base/ntos/rtl/sertl.c) ---- */

WASM_EXPORT
BOOL AreAllAccessesGranted(DWORD GrantedAccess, DWORD DesiredAccess) {
    return ((~GrantedAccess & DesiredAccess) == 0u) ? TRUE : FALSE;
}

WASM_EXPORT
BOOL AreAnyAccessesGranted(DWORD GrantedAccess, DWORD DesiredAccess) {
    return ((GrantedAccess & DesiredAccess) != 0u) ? TRUE : FALSE;
}

WASM_EXPORT
void MapGenericMask(DWORD *AccessMask, const GENERIC_MAPPING *GenericMapping) {
    if (AccessMask == NULL || GenericMapping == NULL) {
        return;
    }
    if (*AccessMask & GENERIC_READ) {
        *AccessMask |= GenericMapping->GenericRead;
    }
    if (*AccessMask & GENERIC_WRITE) {
        *AccessMask |= GenericMapping->GenericWrite;
    }
    if (*AccessMask & GENERIC_EXECUTE) {
        *AccessMask |= GenericMapping->GenericExecute;
    }
    if (*AccessMask & GENERIC_ALL) {
        *AccessMask |= GenericMapping->GenericAll;
    }
    *AccessMask &= ~(GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE | GENERIC_ALL);
}

/* ---- ACL / ACE functions (base/ntos/rtl/acledit.c) ---- */

static int is_known_ace_type(const ACE_HEADER *ace) {
    return (ace->AceType == ACCESS_ALLOWED_ACE_TYPE ||
            ace->AceType == ACCESS_DENIED_ACE_TYPE ||
            ace->AceType == SYSTEM_AUDIT_ACE_TYPE ||
            ace->AceType == SYSTEM_ALARM_ACE_TYPE);
}

static int valid_acl_revision(const ACL *acl) {
    return (acl->AclRevision >= MIN_ACL_REVISION && acl->AclRevision <= MAX_ACL_REVISION);
}

WASM_EXPORT
BOOL InitializeAcl(PACL pAcl, DWORD nAclLength, DWORD dwAclRevision) {
    if (pAcl == NULL || nAclLength < sizeof(ACL)) {
        set_last_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    if (dwAclRevision < MIN_ACL_REVISION || dwAclRevision > MAX_ACL_REVISION) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (nAclLength > MAXWORD) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    pAcl->AclRevision = (BYTE)dwAclRevision;
    pAcl->Sbz1 = 0;
    pAcl->AclSize = (WORD)nAclLength;
    pAcl->AceCount = 0;
    pAcl->Sbz2 = 0;
    return TRUE;
}

WASM_EXPORT
BOOL IsValidAcl(PACL pAcl) {
    BYTE *base;
    BYTE *end;
    BYTE *cur;
    DWORD i;
    if (pAcl == NULL) {
        return FALSE;
    }
    if (!valid_acl_revision(pAcl)) {
        return FALSE;
    }
    if (!is_word_aligned(pAcl->AclSize) || pAcl->AclSize < sizeof(ACL)) {
        return FALSE;
    }
    base = (BYTE *)pAcl;
    end = base + pAcl->AclSize;
    cur = base + sizeof(ACL);
    for (i = 0; i < (DWORD)pAcl->AceCount; i++) {
        PACE_HEADER ace;
        if (cur + sizeof(ACE_HEADER) > end) {
            return FALSE;
        }
        ace = (PACE_HEADER)cur;
        if (!is_word_aligned(ace->AceSize) || ace->AceSize < sizeof(ACE_HEADER)) {
            return FALSE;
        }
        if (cur + ace->AceSize > end) {
            return FALSE;
        }
        if (is_known_ace_type(ace)) {
            PISID sid;
            DWORD min_size = (DWORD)(sizeof(KNOWN_ACE) - sizeof(DWORD) + 8u);
            if (!is_long_aligned(ace->AceSize) || ace->AceSize < min_size) {
                return FALSE;
            }
            sid = (PISID)&(((PKNOWN_ACE)ace)->SidStart);
            if (!IsValidSid(sid)) {
                return FALSE;
            }
            if (GetLengthSid(sid) + (sizeof(KNOWN_ACE) - sizeof(DWORD)) > ace->AceSize) {
                return FALSE;
            }
        }
        cur += ace->AceSize;
    }
    return TRUE;
}

WASM_EXPORT
BOOL FindFirstFreeAce(PACL pAcl, LPVOID *pAce) {
    BYTE *base;
    BYTE *end;
    BYTE *cur;
    DWORD i;
    if (pAcl == NULL || pAce == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *pAce = NULL;
    if (!valid_acl_revision(pAcl)) {
        return FALSE;
    }
    base = (BYTE *)pAcl;
    end = base + pAcl->AclSize;
    cur = base + sizeof(ACL);
    for (i = 0; i < (DWORD)pAcl->AceCount; i++) {
        PACE_HEADER ace;
        if (cur + sizeof(ACE_HEADER) > end) {
            return FALSE;
        }
        ace = (PACE_HEADER)cur;
        if (ace->AceSize < sizeof(ACE_HEADER) || cur + ace->AceSize > end) {
            return FALSE;
        }
        cur += ace->AceSize;
    }
    *pAce = cur;
    return TRUE;
}

WASM_EXPORT
BOOL GetAclInformation(
    PACL pAcl,
    LPVOID pAclInformation,
    DWORD nAclInformationLength,
    DWORD dwAclInformationClass
) {
    LPVOID free_ace = NULL;
    if (pAcl == NULL || pAclInformation == NULL || !IsValidAcl(pAcl)) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwAclInformationClass == ACL_REVISION_INFO_CLASS) {
        ACL_REVISION_INFORMATION *info = (ACL_REVISION_INFORMATION *)pAclInformation;
        if (nAclInformationLength < sizeof(ACL_REVISION_INFORMATION)) {
            set_last_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        info->AclRevision = pAcl->AclRevision;
        return TRUE;
    }
    if (dwAclInformationClass == ACL_SIZE_INFO_CLASS) {
        ACL_SIZE_INFORMATION *info = (ACL_SIZE_INFORMATION *)pAclInformation;
        DWORD bytes_in_use;
        if (nAclInformationLength < sizeof(ACL_SIZE_INFORMATION)) {
            set_last_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        if (!FindFirstFreeAce(pAcl, &free_ace)) {
            set_last_error(ERROR_INVALID_ACL);
            return FALSE;
        }
        bytes_in_use = (DWORD)((BYTE *)free_ace - (BYTE *)pAcl);
        info->AceCount = pAcl->AceCount;
        info->AclBytesInUse = bytes_in_use;
        info->AclBytesFree = (DWORD)pAcl->AclSize - bytes_in_use;
        return TRUE;
    }
    set_last_error(ERROR_INVALID_PARAMETER);
    return FALSE;
}

WASM_EXPORT
BOOL SetAclInformation(
    PACL pAcl,
    LPVOID pAclInformation,
    DWORD nAclInformationLength,
    DWORD dwAclInformationClass
) {
    ACL_REVISION_INFORMATION *info;
    if (pAcl == NULL || pAclInformation == NULL || !valid_acl_revision(pAcl)) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwAclInformationClass != ACL_REVISION_INFO_CLASS) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (nAclInformationLength < sizeof(ACL_REVISION_INFORMATION)) {
        set_last_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    info = (ACL_REVISION_INFORMATION *)pAclInformation;
    if (info->AclRevision < pAcl->AclRevision || info->AclRevision > MAX_ACL_REVISION) {
        set_last_error(ERROR_REVISION_MISMATCH);
        return FALSE;
    }
    pAcl->AclRevision = (BYTE)info->AclRevision;
    return TRUE;
}

WASM_EXPORT
BOOL GetAce(PACL pAcl, DWORD dwAceIndex, LPVOID *pAce) {
    BYTE *base;
    BYTE *end;
    BYTE *cur;
    DWORD i;
    if (pAcl == NULL || pAce == NULL || !valid_acl_revision(pAcl)) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwAceIndex >= (DWORD)pAcl->AceCount) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    base = (BYTE *)pAcl;
    end = base + pAcl->AclSize;
    cur = base + sizeof(ACL);
    for (i = 0; i < dwAceIndex; i++) {
        PACE_HEADER ace = (PACE_HEADER)cur;
        if (cur + sizeof(ACE_HEADER) > end || cur + ace->AceSize > end) {
            set_last_error(ERROR_INVALID_ACL);
            return FALSE;
        }
        cur += ace->AceSize;
    }
    if (cur + sizeof(ACE_HEADER) > end) {
        set_last_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    *pAce = cur;
    return TRUE;
}

static BOOL add_known_ace_ex(
    PACL pAcl,
    DWORD dwAceRevision,
    DWORD AceFlags,
    ACCESS_MASK AccessMask,
    PSID pSid,
    BYTE AceType
) {
    LPVOID free_ace = NULL;
    DWORD sid_len;
    DWORD ace_size;
    DWORD bytes_in_use;
    PKNOWN_ACE ace;
    if (pAcl == NULL || pSid == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (!IsValidAcl(pAcl)) {
        set_last_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    if (!IsValidSid(pSid)) {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    if (dwAceRevision < MIN_ACL_REVISION || dwAceRevision > MAX_ACL_REVISION) {
        set_last_error(ERROR_REVISION_MISMATCH);
        return FALSE;
    }
    if (dwAceRevision > pAcl->AclRevision) {
        set_last_error(ERROR_REVISION_MISMATCH);
        return FALSE;
    }
    if (!FindFirstFreeAce(pAcl, &free_ace)) {
        set_last_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    sid_len = GetLengthSid(pSid);
    ace_size = long_align_size((DWORD)(sizeof(KNOWN_ACE) - sizeof(DWORD)) + sid_len);
    bytes_in_use = (DWORD)((BYTE *)free_ace - (BYTE *)pAcl);
    if (ace_size > MAXWORD || bytes_in_use + ace_size > (DWORD)pAcl->AclSize) {
        set_last_error(ERROR_ALLOTTED_SPACE_EXCEEDED);
        return FALSE;
    }
    ace = (PKNOWN_ACE)free_ace;
    zero_mem(ace, ace_size);
    ace->Header.AceType = AceType;
    ace->Header.AceFlags = (BYTE)AceFlags;
    ace->Header.AceSize = (WORD)ace_size;
    ace->Mask = AccessMask;
    copy_mem(&ace->SidStart, pSid, sid_len);
    pAcl->AceCount++;
    return TRUE;
}

WASM_EXPORT
BOOL AddAccessAllowedAce(PACL pAcl, DWORD dwAceRevision, DWORD AccessMask, PSID pSid) {
    return add_known_ace_ex(pAcl, dwAceRevision, 0u, AccessMask, pSid, ACCESS_ALLOWED_ACE_TYPE);
}

WASM_EXPORT
BOOL AddAccessAllowedAceEx(
    PACL pAcl,
    DWORD dwAceRevision,
    DWORD AceFlags,
    DWORD AccessMask,
    PSID pSid
) {
    return add_known_ace_ex(
        pAcl, dwAceRevision, AceFlags & VALID_INHERIT_FLAGS, AccessMask, pSid, ACCESS_ALLOWED_ACE_TYPE
    );
}

WASM_EXPORT
BOOL AddAccessDeniedAce(PACL pAcl, DWORD dwAceRevision, DWORD AccessMask, PSID pSid) {
    return add_known_ace_ex(pAcl, dwAceRevision, 0u, AccessMask, pSid, ACCESS_DENIED_ACE_TYPE);
}

WASM_EXPORT
BOOL AddAccessDeniedAceEx(
    PACL pAcl,
    DWORD dwAceRevision,
    DWORD AceFlags,
    DWORD AccessMask,
    PSID pSid
) {
    return add_known_ace_ex(
        pAcl, dwAceRevision, AceFlags & VALID_INHERIT_FLAGS, AccessMask, pSid, ACCESS_DENIED_ACE_TYPE
    );
}

WASM_EXPORT
BOOL AddAuditAccessAce(
    PACL pAcl,
    DWORD dwAceRevision,
    DWORD dwAccessMask,
    PSID pSid,
    BOOL bAuditSuccess,
    BOOL bAuditFailure
) {
    DWORD flags = 0u;
    if (bAuditSuccess) {
        flags |= SUCCESSFUL_ACCESS_ACE_FLAG;
    }
    if (bAuditFailure) {
        flags |= FAILED_ACCESS_ACE_FLAG;
    }
    return add_known_ace_ex(pAcl, dwAceRevision, flags, dwAccessMask, pSid, SYSTEM_AUDIT_ACE_TYPE);
}

WASM_EXPORT
BOOL AddAuditAccessAceEx(
    PACL pAcl,
    DWORD dwAceRevision,
    DWORD AceFlags,
    DWORD dwAccessMask,
    PSID pSid,
    BOOL bAuditSuccess,
    BOOL bAuditFailure
) {
    DWORD flags = AceFlags & VALID_INHERIT_FLAGS;
    if (bAuditSuccess) {
        flags |= SUCCESSFUL_ACCESS_ACE_FLAG;
    }
    if (bAuditFailure) {
        flags |= FAILED_ACCESS_ACE_FLAG;
    }
    return add_known_ace_ex(pAcl, dwAceRevision, flags, dwAccessMask, pSid, SYSTEM_AUDIT_ACE_TYPE);
}

WASM_EXPORT
BOOL AddAce(
    PACL pAcl,
    DWORD dwAceRevision,
    DWORD dwStartingAceIndex,
    LPVOID pAceList,
    DWORD nAceListLength
) {
    LPVOID free_ace = NULL;
    BYTE *insert_pos;
    BYTE *cur;
    BYTE *list_end;
    DWORD added_count = 0;
    DWORD bytes_in_use;
    DWORD tail_len;
    DWORD i;
    if (pAcl == NULL || pAceList == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (!IsValidAcl(pAcl)) {
        set_last_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    if (dwAceRevision > pAcl->AclRevision || dwAceRevision < MIN_ACL_REVISION) {
        set_last_error(ERROR_REVISION_MISMATCH);
        return FALSE;
    }
    if (!FindFirstFreeAce(pAcl, &free_ace)) {
        set_last_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    /* Validate incoming ACE list and count ACEs */
    cur = (BYTE *)pAceList;
    list_end = cur + nAceListLength;
    while (cur < list_end) {
        PACE_HEADER ace;
        if (cur + sizeof(ACE_HEADER) > list_end) {
            set_last_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
        ace = (PACE_HEADER)cur;
        if (ace->AceSize < sizeof(ACE_HEADER) || cur + ace->AceSize > list_end) {
            set_last_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
        added_count++;
        cur += ace->AceSize;
    }
    bytes_in_use = (DWORD)((BYTE *)free_ace - (BYTE *)pAcl);
    if (bytes_in_use + nAceListLength > (DWORD)pAcl->AclSize) {
        set_last_error(ERROR_ALLOTTED_SPACE_EXCEEDED);
        return FALSE;
    }
    if (dwStartingAceIndex >= (DWORD)pAcl->AceCount) {
        insert_pos = (BYTE *)free_ace;
    } else {
        insert_pos = (BYTE *)pAcl + sizeof(ACL);
        for (i = 0; i < dwStartingAceIndex; i++) {
            insert_pos += ((PACE_HEADER)insert_pos)->AceSize;
        }
    }
    tail_len = (DWORD)((BYTE *)free_ace - insert_pos);
    if (tail_len > 0) {
        move_mem(insert_pos + nAceListLength, insert_pos, tail_len);
    }
    copy_mem(insert_pos, pAceList, nAceListLength);
    pAcl->AceCount = (WORD)(pAcl->AceCount + added_count);
    return TRUE;
}

WASM_EXPORT
BOOL DeleteAce(PACL pAcl, DWORD dwAceIndex) {
    LPVOID free_ace = NULL;
    LPVOID target_ace = NULL;
    DWORD ace_size;
    DWORD tail_len;
    if (pAcl == NULL || !IsValidAcl(pAcl)) {
        set_last_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    if (!GetAce(pAcl, dwAceIndex, &target_ace)) {
        return FALSE;
    }
    if (!FindFirstFreeAce(pAcl, &free_ace)) {
        set_last_error(ERROR_INVALID_ACL);
        return FALSE;
    }
    ace_size = ((PACE_HEADER)target_ace)->AceSize;
    tail_len = (DWORD)((BYTE *)free_ace - ((BYTE *)target_ace + ace_size));
    if (tail_len > 0) {
        move_mem(target_ace, (BYTE *)target_ace + ace_size, tail_len);
    }
    zero_mem((BYTE *)free_ace - ace_size, ace_size);
    pAcl->AceCount--;
    return TRUE;
}

/* ---- Security Descriptor functions (base/ntos/rtl/sertl.c) ---- */

static PSID sd_owner_addr(const SECURITY_DESCRIPTOR *sd) {
    if (sd->Control & SE_SELF_RELATIVE) {
        const SECURITY_DESCRIPTOR_RELATIVE *sdr = (const SECURITY_DESCRIPTOR_RELATIVE *)sd;
        return sdr->Owner ? (PSID)((BYTE *)sdr + sdr->Owner) : NULL;
    }
    return sd->Owner;
}

static PSID sd_group_addr(const SECURITY_DESCRIPTOR *sd) {
    if (sd->Control & SE_SELF_RELATIVE) {
        const SECURITY_DESCRIPTOR_RELATIVE *sdr = (const SECURITY_DESCRIPTOR_RELATIVE *)sd;
        return sdr->Group ? (PSID)((BYTE *)sdr + sdr->Group) : NULL;
    }
    return sd->Group;
}

static PACL sd_dacl_addr(const SECURITY_DESCRIPTOR *sd) {
    if (!(sd->Control & SE_DACL_PRESENT)) {
        return NULL;
    }
    if (sd->Control & SE_SELF_RELATIVE) {
        const SECURITY_DESCRIPTOR_RELATIVE *sdr = (const SECURITY_DESCRIPTOR_RELATIVE *)sd;
        return sdr->Dacl ? (PACL)((BYTE *)sdr + sdr->Dacl) : NULL;
    }
    return sd->Dacl;
}

static PACL sd_sacl_addr(const SECURITY_DESCRIPTOR *sd) {
    if (!(sd->Control & SE_SACL_PRESENT)) {
        return NULL;
    }
    if (sd->Control & SE_SELF_RELATIVE) {
        const SECURITY_DESCRIPTOR_RELATIVE *sdr = (const SECURITY_DESCRIPTOR_RELATIVE *)sd;
        return sdr->Sacl ? (PACL)((BYTE *)sdr + sdr->Sacl) : NULL;
    }
    return sd->Sacl;
}

WASM_EXPORT
BOOL InitializeSecurityDescriptor(PSECURITY_DESCRIPTOR pSecurityDescriptor, DWORD dwRevision) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (dwRevision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    zero_mem(sd, sizeof(SECURITY_DESCRIPTOR));
    sd->Revision = (BYTE)SECURITY_DESCRIPTOR_REVISION;
    return TRUE;
}

WASM_EXPORT
BOOL IsValidSecurityDescriptor(PSECURITY_DESCRIPTOR pSecurityDescriptor) {
    const SECURITY_DESCRIPTOR *sd = (const SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    PSID owner;
    PSID group;
    PACL dacl;
    PACL sacl;
    if (sd == NULL || sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        return FALSE;
    }
    owner = sd_owner_addr(sd);
    if (owner != NULL && !IsValidSid(owner)) {
        return FALSE;
    }
    group = sd_group_addr(sd);
    if (group != NULL && !IsValidSid(group)) {
        return FALSE;
    }
    dacl = sd_dacl_addr(sd);
    if (dacl != NULL && !IsValidAcl(dacl)) {
        return FALSE;
    }
    sacl = sd_sacl_addr(sd);
    if (sacl != NULL && !IsValidAcl(sacl)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT
DWORD GetSecurityDescriptorLength(PSECURITY_DESCRIPTOR pSecurityDescriptor) {
    const SECURITY_DESCRIPTOR *sd = (const SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    DWORD sum;
    PSID owner;
    PSID group;
    PACL dacl;
    PACL sacl;
    if (sd == NULL) {
        return 0;
    }
    sum = (sd->Control & SE_SELF_RELATIVE)
        ? (DWORD)sizeof(SECURITY_DESCRIPTOR_RELATIVE)
        : (DWORD)sizeof(SECURITY_DESCRIPTOR);
    owner = sd_owner_addr(sd);
    if (owner != NULL) {
        sum += long_align_size(GetLengthSid(owner));
    }
    group = sd_group_addr(sd);
    if (group != NULL) {
        sum += long_align_size(GetLengthSid(group));
    }
    dacl = sd_dacl_addr(sd);
    if (dacl != NULL) {
        sum += long_align_size(dacl->AclSize);
    }
    sacl = sd_sacl_addr(sd);
    if (sacl != NULL) {
        sum += long_align_size(sacl->AclSize);
    }
    return sum;
}

WASM_EXPORT
BOOL GetSecurityDescriptorControl(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    SECURITY_DESCRIPTOR_CONTROL *pControl,
    DWORD *lpdwRevision
) {
    const SECURITY_DESCRIPTOR *sd = (const SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || pControl == NULL || lpdwRevision == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *lpdwRevision = sd->Revision;
    if (sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    *pControl = sd->Control;
    return TRUE;
}

WASM_EXPORT
BOOL SetSecurityDescriptorControl(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    SECURITY_DESCRIPTOR_CONTROL ControlBitsOfInterest,
    SECURITY_DESCRIPTOR_CONTROL ControlBitsToSet
) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    const SECURITY_DESCRIPTOR_CONTROL valid_bits =
        SE_DACL_AUTO_INHERIT_REQ | SE_SACL_AUTO_INHERIT_REQ |
        SE_DACL_AUTO_INHERITED | SE_SACL_AUTO_INHERITED |
        SE_DACL_PROTECTED | SE_SACL_PROTECTED |
        SE_DACL_DEFAULTED | SE_SACL_DEFAULTED;
    if (sd == NULL || sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if ((ControlBitsOfInterest & ~valid_bits) != 0 ||
        (ControlBitsToSet & ~ControlBitsOfInterest) != 0) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    sd->Control &= (SECURITY_DESCRIPTOR_CONTROL)(~ControlBitsOfInterest);
    sd->Control |= ControlBitsToSet;
    return TRUE;
}

WASM_EXPORT
BOOL GetSecurityDescriptorRMControl(PSECURITY_DESCRIPTOR SecurityDescriptor, BYTE *RMControl) {
    const SECURITY_DESCRIPTOR *sd = (const SECURITY_DESCRIPTOR *)SecurityDescriptor;
    if (sd == NULL || RMControl == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (!(sd->Control & SE_RM_CONTROL_VALID)) {
        *RMControl = 0;
        return FALSE;
    }
    *RMControl = sd->Sbz1;
    return TRUE;
}

WASM_EXPORT
DWORD SetSecurityDescriptorRMControl(PSECURITY_DESCRIPTOR SecurityDescriptor, BYTE *RMControl) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)SecurityDescriptor;
    if (sd == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (RMControl == NULL) {
        sd->Control &= (SECURITY_DESCRIPTOR_CONTROL)(~SE_RM_CONTROL_VALID);
        sd->Sbz1 = 0;
    } else {
        sd->Control |= SE_RM_CONTROL_VALID;
        sd->Sbz1 = *RMControl;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT
BOOL SetSecurityDescriptorDacl(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    BOOL bDaclPresent,
    PACL pDacl,
    BOOL bDaclDefaulted
) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    if (sd->Control & SE_SELF_RELATIVE) {
        set_last_error(ERROR_BAD_DESCRIPTOR_FORMAT);
        return FALSE;
    }
    if (!bDaclPresent) {
        sd->Control &= (SECURITY_DESCRIPTOR_CONTROL)(~SE_DACL_PRESENT);
        return TRUE;
    }
    sd->Control |= SE_DACL_PRESENT;
    sd->Dacl = pDacl;
    if (bDaclDefaulted) {
        sd->Control |= SE_DACL_DEFAULTED;
    } else {
        sd->Control &= (SECURITY_DESCRIPTOR_CONTROL)(~SE_DACL_DEFAULTED);
    }
    return TRUE;
}

WASM_EXPORT
BOOL GetSecurityDescriptorDacl(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    BOOL *lpbDaclPresent,
    PACL *pDacl,
    BOOL *lpbDaclDefaulted
) {
    const SECURITY_DESCRIPTOR *sd = (const SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || lpbDaclPresent == NULL || pDacl == NULL || lpbDaclDefaulted == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    if (sd->Control & SE_DACL_PRESENT) {
        *lpbDaclPresent = TRUE;
        *pDacl = sd_dacl_addr(sd);
        *lpbDaclDefaulted = (sd->Control & SE_DACL_DEFAULTED) ? TRUE : FALSE;
    } else {
        *lpbDaclPresent = FALSE;
    }
    return TRUE;
}

WASM_EXPORT
BOOL SetSecurityDescriptorSacl(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    BOOL bSaclPresent,
    PACL pSacl,
    BOOL bSaclDefaulted
) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    if (sd->Control & SE_SELF_RELATIVE) {
        set_last_error(ERROR_BAD_DESCRIPTOR_FORMAT);
        return FALSE;
    }
    if (!bSaclPresent) {
        sd->Control &= (SECURITY_DESCRIPTOR_CONTROL)(~SE_SACL_PRESENT);
        return TRUE;
    }
    sd->Control |= SE_SACL_PRESENT;
    sd->Sacl = pSacl;
    if (bSaclDefaulted) {
        sd->Control |= SE_SACL_DEFAULTED;
    } else {
        sd->Control &= (SECURITY_DESCRIPTOR_CONTROL)(~SE_SACL_DEFAULTED);
    }
    return TRUE;
}

WASM_EXPORT
BOOL GetSecurityDescriptorSacl(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    BOOL *lpbSaclPresent,
    PACL *pSacl,
    BOOL *lpbSaclDefaulted
) {
    const SECURITY_DESCRIPTOR *sd = (const SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || lpbSaclPresent == NULL || pSacl == NULL || lpbSaclDefaulted == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    if (sd->Control & SE_SACL_PRESENT) {
        *lpbSaclPresent = TRUE;
        *pSacl = sd_sacl_addr(sd);
        *lpbSaclDefaulted = (sd->Control & SE_SACL_DEFAULTED) ? TRUE : FALSE;
    } else {
        *lpbSaclPresent = FALSE;
    }
    return TRUE;
}

WASM_EXPORT
BOOL SetSecurityDescriptorOwner(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    PSID pOwner,
    BOOL bOwnerDefaulted
) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    if (sd->Control & SE_SELF_RELATIVE) {
        set_last_error(ERROR_BAD_DESCRIPTOR_FORMAT);
        return FALSE;
    }
    sd->Owner = pOwner;
    if (bOwnerDefaulted) {
        sd->Control |= SE_OWNER_DEFAULTED;
    } else {
        sd->Control &= (SECURITY_DESCRIPTOR_CONTROL)(~SE_OWNER_DEFAULTED);
    }
    return TRUE;
}

WASM_EXPORT
BOOL GetSecurityDescriptorOwner(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    PSID *pOwner,
    BOOL *lpbOwnerDefaulted
) {
    const SECURITY_DESCRIPTOR *sd = (const SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || pOwner == NULL || lpbOwnerDefaulted == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    *pOwner = sd_owner_addr(sd);
    *lpbOwnerDefaulted = (sd->Control & SE_OWNER_DEFAULTED) ? TRUE : FALSE;
    return TRUE;
}

WASM_EXPORT
BOOL SetSecurityDescriptorGroup(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    PSID pGroup,
    BOOL bGroupDefaulted
) {
    SECURITY_DESCRIPTOR *sd = (SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    if (sd->Control & SE_SELF_RELATIVE) {
        set_last_error(ERROR_BAD_DESCRIPTOR_FORMAT);
        return FALSE;
    }
    sd->Group = pGroup;
    if (bGroupDefaulted) {
        sd->Control |= SE_GROUP_DEFAULTED;
    } else {
        sd->Control &= (SECURITY_DESCRIPTOR_CONTROL)(~SE_GROUP_DEFAULTED);
    }
    return TRUE;
}

WASM_EXPORT
BOOL GetSecurityDescriptorGroup(
    PSECURITY_DESCRIPTOR pSecurityDescriptor,
    PSID *pGroup,
    BOOL *lpbGroupDefaulted
) {
    const SECURITY_DESCRIPTOR *sd = (const SECURITY_DESCRIPTOR *)pSecurityDescriptor;
    if (sd == NULL || pGroup == NULL || lpbGroupDefaulted == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (sd->Revision != SECURITY_DESCRIPTOR_REVISION) {
        set_last_error(ERROR_UNKNOWN_REVISION);
        return FALSE;
    }
    *pGroup = sd_group_addr(sd);
    *lpbGroupDefaulted = (sd->Control & SE_GROUP_DEFAULTED) ? TRUE : FALSE;
    return TRUE;
}

WASM_EXPORT
BOOL MakeSelfRelativeSD(
    PSECURITY_DESCRIPTOR pAbsoluteSecurityDescriptor,
    PSECURITY_DESCRIPTOR pSelfRelativeSecurityDescriptor,
    DWORD *lpdwBufferLength
) {
    const SECURITY_DESCRIPTOR *abs = (const SECURITY_DESCRIPTOR *)pAbsoluteSecurityDescriptor;
    SECURITY_DESCRIPTOR_RELATIVE *rel = (SECURITY_DESCRIPTOR_RELATIVE *)pSelfRelativeSecurityDescriptor;
    DWORD needed;
    DWORD offset;
    PSID owner, group;
    PACL dacl, sacl;
    if (abs == NULL || lpdwBufferLength == NULL || !IsValidSecurityDescriptor(pAbsoluteSecurityDescriptor)) {
        set_last_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }
    needed = GetSecurityDescriptorLength(pAbsoluteSecurityDescriptor);
    if (abs->Control & SE_SELF_RELATIVE) {
        if (*lpdwBufferLength < needed || rel == NULL) {
            *lpdwBufferLength = needed;
            set_last_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        copy_mem(rel, abs, needed);
        return TRUE;
    }
    if (*lpdwBufferLength < needed || rel == NULL) {
        *lpdwBufferLength = needed;
        set_last_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    zero_mem(rel, needed);
    rel->Revision = abs->Revision;
    rel->Sbz1 = abs->Sbz1;
    rel->Control = (SECURITY_DESCRIPTOR_CONTROL)(abs->Control | SE_SELF_RELATIVE);
    offset = (DWORD)sizeof(SECURITY_DESCRIPTOR_RELATIVE);
    sacl = sd_sacl_addr(abs);
    if (sacl != NULL) {
        copy_mem((BYTE *)rel + offset, sacl, sacl->AclSize);
        rel->Sacl = offset;
        offset += long_align_size(sacl->AclSize);
    }
    dacl = sd_dacl_addr(abs);
    if (dacl != NULL) {
        copy_mem((BYTE *)rel + offset, dacl, dacl->AclSize);
        rel->Dacl = offset;
        offset += long_align_size(dacl->AclSize);
    }
    owner = sd_owner_addr(abs);
    if (owner != NULL) {
        DWORD len = GetLengthSid(owner);
        copy_mem((BYTE *)rel + offset, owner, len);
        rel->Owner = offset;
        offset += long_align_size(len);
    }
    group = sd_group_addr(abs);
    if (group != NULL) {
        DWORD len = GetLengthSid(group);
        copy_mem((BYTE *)rel + offset, group, len);
        rel->Group = offset;
    }
    *lpdwBufferLength = needed;
    return TRUE;
}

WASM_EXPORT
BOOL MakeAbsoluteSD(
    PSECURITY_DESCRIPTOR pSelfRelativeSecurityDescriptor,
    PSECURITY_DESCRIPTOR pAbsoluteSecurityDescriptor,
    DWORD *lpdwAbsoluteSecurityDescriptorSize,
    PACL pDacl,
    DWORD *lpdwDaclSize,
    PACL pSacl,
    DWORD *lpdwSaclSize,
    PSID pOwner,
    DWORD *lpdwOwnerSize,
    PSID pPrimaryGroup,
    DWORD *lpdwPrimaryGroupSize
) {
    const SECURITY_DESCRIPTOR *src = (const SECURITY_DESCRIPTOR *)pSelfRelativeSecurityDescriptor;
    SECURITY_DESCRIPTOR *dst = (SECURITY_DESCRIPTOR *)pAbsoluteSecurityDescriptor;
    PSID owner, group;
    PACL dacl, sacl;
    DWORD need_sd = (DWORD)sizeof(SECURITY_DESCRIPTOR);
    DWORD need_dacl = 0, need_sacl = 0, need_owner = 0, need_group = 0;
    BOOL enough = TRUE;
    if (src == NULL || !IsValidSecurityDescriptor(pSelfRelativeSecurityDescriptor)) {
        set_last_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }
    if (!lpdwAbsoluteSecurityDescriptorSize || !lpdwDaclSize || !lpdwSaclSize ||
        !lpdwOwnerSize || !lpdwPrimaryGroupSize) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    dacl = sd_dacl_addr(src);
    sacl = sd_sacl_addr(src);
    owner = sd_owner_addr(src);
    group = sd_group_addr(src);
    if (dacl != NULL) need_dacl = dacl->AclSize;
    if (sacl != NULL) need_sacl = sacl->AclSize;
    if (owner != NULL) need_owner = GetLengthSid(owner);
    if (group != NULL) need_group = GetLengthSid(group);

    if (*lpdwAbsoluteSecurityDescriptorSize < need_sd || dst == NULL) enough = FALSE;
    if (*lpdwDaclSize < need_dacl || (need_dacl && pDacl == NULL)) enough = FALSE;
    if (*lpdwSaclSize < need_sacl || (need_sacl && pSacl == NULL)) enough = FALSE;
    if (*lpdwOwnerSize < need_owner || (need_owner && pOwner == NULL)) enough = FALSE;
    if (*lpdwPrimaryGroupSize < need_group || (need_group && pPrimaryGroup == NULL)) enough = FALSE;

    *lpdwAbsoluteSecurityDescriptorSize = need_sd;
    *lpdwDaclSize = need_dacl;
    *lpdwSaclSize = need_sacl;
    *lpdwOwnerSize = need_owner;
    *lpdwPrimaryGroupSize = need_group;

    if (!enough) {
        set_last_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }

    zero_mem(dst, sizeof(SECURITY_DESCRIPTOR));
    dst->Revision = src->Revision;
    dst->Sbz1 = src->Sbz1;
    dst->Control = (SECURITY_DESCRIPTOR_CONTROL)(src->Control & ~SE_SELF_RELATIVE);
    if (dacl != NULL) {
        copy_mem(pDacl, dacl, need_dacl);
        dst->Dacl = pDacl;
    }
    if (sacl != NULL) {
        copy_mem(pSacl, sacl, need_sacl);
        dst->Sacl = pSacl;
    }
    if (owner != NULL) {
        copy_mem(pOwner, owner, need_owner);
        dst->Owner = pOwner;
    }
    if (group != NULL) {
        copy_mem(pPrimaryGroup, group, need_group);
        dst->Group = pPrimaryGroup;
    }
    return TRUE;
}

/* ---- SDDL SID string conversion (mergedcomponents/advapi32/sddl.c) ---- */

static DWORD append_char(LPSTR buf, DWORD cap, DWORD pos, char c) {
    if (pos + 1u < cap) {
        buf[pos] = c;
    }
    return pos + 1u;
}

static DWORD append_u32_dec(LPSTR buf, DWORD cap, DWORD pos, DWORD val) {
    char tmp[12];
    DWORD n = 0;
    if (val == 0) {
        return append_char(buf, cap, pos, '0');
    }
    while (val > 0 && n < 12) {
        tmp[n++] = (char)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0) {
        pos = append_char(buf, cap, pos, tmp[--n]);
    }
    return pos;
}

static DWORD append_hex_u48(LPSTR buf, DWORD cap, DWORD pos, uint64_t val) {
    static const char hex[] = "0123456789abcdef";
    char tmp[16];
    DWORD n = 0;
    pos = append_char(buf, cap, pos, '0');
    pos = append_char(buf, cap, pos, 'x');
    if (val == 0) {
        return append_char(buf, cap, pos, '0');
    }
    while (val > 0 && n < 16) {
        tmp[n++] = hex[val & 0xFu];
        val >>= 4;
    }
    while (n > 0) {
        pos = append_char(buf, cap, pos, tmp[--n]);
    }
    return pos;
}

WASM_EXPORT
BOOL ConvertSidToStringSidA(PSID Sid, LPSTR *StringSid) {
    PISID isid = (PISID)Sid;
    LPSTR out;
    DWORD cap = 256u;
    DWORD pos = 0u;
    uint64_t auth = 0;
    DWORD i;
    if (Sid == NULL || StringSid == NULL || !IsValidSid(Sid)) {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    out = (LPSTR)advapi32_alloc(cap);
    if (out == NULL) {
        set_last_error(ERROR_NOT_ENOUGH_MEMORY);
        return FALSE;
    }
    for (i = 0; i < 6; i++) {
        auth = (auth << 8) | (uint64_t)isid->IdentifierAuthority.Value[i];
    }
    pos = append_char(out, cap, pos, 'S');
    pos = append_char(out, cap, pos, '-');
    pos = append_u32_dec(out, cap, pos, isid->Revision);
    pos = append_char(out, cap, pos, '-');
    if (auth >= 0x100000000ULL) {
        pos = append_hex_u48(out, cap, pos, auth);
    } else {
        pos = append_u32_dec(out, cap, pos, (DWORD)auth);
    }
    for (i = 0; i < (DWORD)isid->SubAuthorityCount; i++) {
        pos = append_char(out, cap, pos, '-');
        pos = append_u32_dec(out, cap, pos, isid->SubAuthority[i]);
    }
    if (pos >= cap) {
        set_last_error(ERROR_INSUFFICIENT_BUFFER);
        return FALSE;
    }
    out[pos] = '\0';
    *StringSid = out;
    return TRUE;
}

static int parse_u64(LPCSTR *pp, uint64_t *out) {
    LPCSTR p = *pp;
    uint64_t val = 0;
    int digits = 0;
    if (p[0] == '0' && (p[1] == 'x' || p[1] == 'X')) {
        p += 2;
        while ((*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f') || (*p >= 'A' && *p <= 'F')) {
            uint64_t d;
            if (*p >= '0' && *p <= '9') d = (uint64_t)(*p - '0');
            else if (*p >= 'a' && *p <= 'f') d = (uint64_t)(10 + *p - 'a');
            else d = (uint64_t)(10 + *p - 'A');
            val = (val << 4) | d;
            p++;
            digits++;
        }
    } else {
        while (*p >= '0' && *p <= '9') {
            val = val * 10u + (uint64_t)(*p - '0');
            p++;
            digits++;
        }
    }
    if (digits == 0) {
        return 0;
    }
    *pp = p;
    *out = val;
    return 1;
}

WASM_EXPORT
BOOL ConvertStringSidToSidA(LPCSTR StringSid, PSID *Sid) {
    LPCSTR p;
    uint64_t rev = 0;
    uint64_t auth = 0;
    DWORD subs[SID_MAX_SUB_AUTHORITIES];
    DWORD count = 0;
    PISID isid;
    DWORD i;
    if (StringSid == NULL || Sid == NULL) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    p = StringSid;
    if ((p[0] != 'S' && p[0] != 's') || p[1] != '-') {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    p += 2;
    if (!parse_u64(&p, &rev) || rev != SID_REVISION || *p != '-') {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    p++;
    if (!parse_u64(&p, &auth) || auth > 0xFFFFFFFFFFFFULL) {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    while (*p == '-') {
        uint64_t sub = 0;
        p++;
        if (count >= SID_MAX_SUB_AUTHORITIES || !parse_u64(&p, &sub) || sub > 0xFFFFFFFFULL) {
            set_last_error(ERROR_INVALID_SID);
            return FALSE;
        }
        subs[count++] = (DWORD)sub;
    }
    if (*p != '\0') {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    isid = (PISID)advapi32_alloc(GetSidLengthRequired((BYTE)count));
    if (isid == NULL) {
        set_last_error(ERROR_NOT_ENOUGH_MEMORY);
        return FALSE;
    }
    isid->Revision = (BYTE)SID_REVISION;
    isid->SubAuthorityCount = (BYTE)count;
    for (i = 0; i < 6; i++) {
        isid->IdentifierAuthority.Value[5u - i] = (BYTE)((auth >> (i * 8u)) & 0xFFu);
    }
    for (i = 0; i < count; i++) {
        isid->SubAuthority[i] = subs[i];
    }
    *Sid = isid;
    return TRUE;
}

/* ---- IsTextUnicode (mergedcomponents/advapi32/isuni.c + base/ntos/rtl/nls.c) ---- */

WASM_EXPORT
BOOL IsTextUnicode(LPCVOID lpv, INT iSize, INT *lpiResult) {
    const BYTE *lpb = (const BYTE *)lpv;
    DWORD iCR = 0, iLF = 0, iTAB = 0, iSPACE = 0, iCJK_SPACE = 0;
    DWORD iFFFF = 0;
    DWORD iRBOM = 0, iR_CR = 0, iR_LF = 0, iR_TAB = 0, iR_SPACE = 0;
    DWORD iNull = 0, iUNULL = 0, iCRLF = 0;
    DWORD iTmp;
    DWORD LastLo = 0, LastHi = 0;
    DWORD iHi = 0, iLo = 0;
    DWORD HiDiff = 0, LoDiff = 0;
    DWORD cWeird = 0;
    DWORD iResult = 0;
    DWORD Size;
    DWORD iMaxTmp;
    WORD firstWord;

    if (lpv == NULL || iSize < 0) {
        return FALSE;
    }
    Size = (DWORD)iSize;
    iMaxTmp = Size / 2u;
    if (iMaxTmp > 256u) {
        iMaxTmp = 256u;
    }

    if ((Size < 2u) || ((Size == 2u) && ((lpb[0] | ((DWORD)lpb[1] << 8)) != 0u) && (lpb[1] == 0u))) {
        if (lpiResult != NULL) {
            *lpiResult = (INT)(IS_TEXT_UNICODE_ASCII16 | IS_TEXT_UNICODE_CONTROLS);
        }
        return FALSE;
    } else if ((Size > 2u) && ((Size / 2u) <= 256u)) {
        WORD lastW = (WORD)((WORD)lpb[(iMaxTmp - 1u) * 2u] | ((WORD)lpb[(iMaxTmp - 1u) * 2u + 1u] << 8));
        if (((Size % 2u) == 0u) && ((lastW & 0xFF00u) == 0u)) {
            iMaxTmp--;
        }
    }

    for (iTmp = 0; iTmp < iMaxTmp; iTmp++) {
        WORD w = (WORD)((WORD)lpb[iTmp * 2u] | ((WORD)lpb[iTmp * 2u + 1u] << 8));
        switch (w) {
            case UNICODE_LF:              iLF++;        break;
            case UNICODE_TAB:             iTAB++;       break;
            case UNICODE_SPACE:           iSPACE++;     break;
            case UNICODE_CJK_SPACE:       iCJK_SPACE++; break;
            case UNICODE_CR:              iCR++;        break;
            case REVERSE_BYTE_ORDER_MARK: iRBOM++;      break;
            case UNICODE_R_LF:            iR_LF++;      break;
            case UNICODE_R_TAB:           iR_TAB++;     break;
            case UNICODE_R_CR:            iR_CR++;      break;
            case UNICODE_R_SPACE:         iR_SPACE++;   break;
            case UNICODE_FFFF:            iFFFF++;      break;
            case UNICODE_NULL:            iUNULL++;     break;
            case ASCII_CRLF:              iCRLF++;      break;
            default: break;
        }
        iHi = (DWORD)(w >> 8);
        iLo = (DWORD)(w & 0xFFu);
        if ((iLo == '\r' && LastHi == '\n') || (iLo == '\n' && LastHi == '\r')) {
            cWeird++;
        }
        iNull += (iHi ? 0u : 1u) + (iLo ? 0u : 1u);
        HiDiff += (iHi > LastHi) ? (iHi - LastHi) : (LastHi - iHi);
        LoDiff += (iLo > LastLo) ? (iLo - LastLo) : (LastLo - iLo);
        LastLo = iLo;
        LastHi = iHi;
    }

    if ((iLo == '\r' && LastHi == '\n') || (iLo == '\n' && LastHi == '\r')) {
        cWeird++;
    }
    if (iHi == 0u && iNull > 0u) {
        iNull--;
    }
    if (iHi == 26u) {
        cWeird++;
    }

    iMaxTmp = Size;
    if (iMaxTmp > 512u) {
        iMaxTmp = 512u;
    }

    if (LoDiff < 127u && HiDiff == 0u) {
        iResult |= IS_TEXT_UNICODE_ASCII16;
    }
    if (HiDiff && LoDiff == 0u) {
        iResult |= IS_TEXT_UNICODE_REVERSE_ASCII16;
    }
    if (3u * HiDiff < LoDiff) {
        iResult |= IS_TEXT_UNICODE_STATISTICS;
    }
    if (3u * LoDiff < HiDiff) {
        iResult |= IS_TEXT_UNICODE_REVERSE_STATISTICS;
    }
    if (iCR + iLF + iTAB + iSPACE + iCJK_SPACE) {
        iResult |= IS_TEXT_UNICODE_CONTROLS;
    }
    if (iR_LF + iR_CR + iR_TAB + iR_SPACE) {
        iResult |= IS_TEXT_UNICODE_REVERSE_CONTROLS;
    }
    if ((iRBOM + iFFFF + iUNULL + iCRLF) != 0u || (cWeird != 0u && cWeird >= iMaxTmp / 40u)) {
        iResult |= IS_TEXT_UNICODE_ILLEGAL_CHARS;
    }
    if (Size & 1u) {
        iResult |= IS_TEXT_UNICODE_ODD_LENGTH;
    }
    if (iNull) {
        iResult |= IS_TEXT_UNICODE_NULL_BYTES;
    }

    firstWord = (WORD)((WORD)lpb[0] | ((WORD)lpb[1] << 8));
    if (firstWord == BYTE_ORDER_MARK) {
        iResult |= IS_TEXT_UNICODE_SIGNATURE;
    } else if (firstWord == REVERSE_BYTE_ORDER_MARK) {
        iResult |= IS_TEXT_UNICODE_REVERSE_SIGNATURE;
    }

    if (lpiResult != NULL) {
        iResult &= (DWORD)(*lpiResult);
        *lpiResult = (INT)iResult;
    }

    if ((iResult & IS_TEXT_UNICODE_SIGNATURE) &&
        !(iResult & (IS_TEXT_UNICODE_NOT_UNICODE_MASK & (~IS_TEXT_UNICODE_DBCS_LEADBYTE)))) {
        return TRUE;
    }
    if (iResult & IS_TEXT_UNICODE_REVERSE_MASK) {
        return FALSE;
    }
    if (!(iResult & IS_TEXT_UNICODE_NOT_UNICODE_MASK) &&
        ((iResult & IS_TEXT_UNICODE_NOT_ASCII_MASK) || (iResult & IS_TEXT_UNICODE_UNICODE_MASK))) {
        return TRUE;
    }
    return FALSE;
}
