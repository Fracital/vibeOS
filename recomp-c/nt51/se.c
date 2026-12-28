/*
 * NT 5.1 (Windows XP) Security Reference Monitor (base/ntos/se)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/se/sep.h:        SepAreFlagsSet, SepBadImpersonationLevel,
 *                                SEP_MAX_PRIVILEGE_COUNT, SEP_MAX_GROUP_COUNT
 *   - base/ntos/se/tokenp.h:     TOKEN layout (user/groups, restricted SIDs,
 *                                privileges, primary group, default DACL,
 *                                impersonation level, TokenId/AuthId/ModifiedId)
 *   - base/ntos/se/privileg.c:   SepPrivilegeCheck, SePrivilegeCheck,
 *                                SeSinglePrivilegeCheck
 *   - base/ntos/se/token.c:      TOKEN_HAS_* flag tracking and token pool model
 *   - base/ntos/se/tokenadj.c:   SepAdjustPrivileges (two-pass adjustment)
 *   - base/ntos/se/tokendup.c:   SepDuplicateToken (EffectiveOnly filtering,
 *                                impersonation level validation, new TokenId)
 *   - base/ntos/se/tokenqry.c:   Token information query helpers
 *   - base/ntos/se/accessck.c:   SepSidInTokenEx, SepMaximumAccessCheck,
 *                                SepNormalAccessCheck, SepAccessCheck,
 *                                SepTokenIsOwner
 *   - base/ntos/ex/luid.c:       ExpLuid ({1001, 0}), ExAllocateLocallyUniqueId
 *   - public/sdk/inc/ntseapi.h:  ACCESS_MASK bits, GENERIC_MAPPING, LUID,
 *                                PRIVILEGE_SET, SE_PRIVILEGE_*, SE_GROUP_*,
 *                                SECURITY_IMPERSONATION_LEVEL, TOKEN_TYPE
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use uint8_t (BYTE).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint8_t  UCHAR;
typedef uint16_t USHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint32_t ACCESS_MASK;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes ---- */

#define STATUS_SUCCESS               ((NTSTATUS)0x00000000)
#define STATUS_NOT_ALL_ASSIGNED      ((NTSTATUS)0x00000106)
#define STATUS_UNSUCCESSFUL          ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_HANDLE        ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER     ((NTSTATUS)0xC000000D)
#define STATUS_NO_MEMORY             ((NTSTATUS)0xC0000017)
#define STATUS_ACCESS_DENIED         ((NTSTATUS)0xC0000022)
#define STATUS_BUFFER_TOO_SMALL      ((NTSTATUS)0xC0000023)
#define STATUS_PRIVILEGE_NOT_HELD    ((NTSTATUS)0xC0000061)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_BAD_IMPERSONATION_LEVEL ((NTSTATUS)0xC00000A5)

/* ---- Access mask bits (ntseapi.h) ---- */

#define DELETE                   0x00010000u
#define READ_CONTROL             0x00020000u
#define WRITE_DAC                0x00040000u
#define WRITE_OWNER              0x00080000u
#define SYNCHRONIZE              0x00100000u
#define STANDARD_RIGHTS_REQUIRED 0x000F0000u
#define STANDARD_RIGHTS_ALL      0x001F0000u
#define SPECIFIC_RIGHTS_ALL      0x0000FFFFu
#define ACCESS_SYSTEM_SECURITY   0x01000000u
#define MAXIMUM_ALLOWED          0x02000000u
#define GENERIC_READ             0x80000000u
#define GENERIC_WRITE            0x40000000u
#define GENERIC_EXECUTE          0x20000000u
#define GENERIC_ALL              0x10000000u

/* ---- Processor modes ---- */

#define SE_KERNEL_MODE ((BYTE)0u)
#define SE_USER_MODE   ((BYTE)1u)

/* ---- Group attributes (ntseapi.h) ---- */

#define SE_GROUP_MANDATORY          0x00000001u
#define SE_GROUP_ENABLED_BY_DEFAULT 0x00000002u
#define SE_GROUP_ENABLED            0x00000004u
#define SE_GROUP_OWNER              0x00000008u
#define SE_GROUP_USE_FOR_DENY_ONLY  0x00000010u
#define SE_GROUP_RESOURCE           0x20000000u
#define SE_GROUP_LOGON_ID           0xC0000000u

/* ---- Privilege attributes and set control (ntseapi.h) ---- */

#define SE_PRIVILEGE_ENABLED_BY_DEFAULT 0x00000001u
#define SE_PRIVILEGE_ENABLED            0x00000002u
#define SE_PRIVILEGE_USED_FOR_ACCESS    0x80000000u

#define PRIVILEGE_SET_ALL_NECESSARY     0x00000001u

/* ---- Well-known NT 5.1 privilege LUIDs (ntseapi.h) ---- */

#define SE_MIN_WELL_KNOWN_PRIVILEGE      2u
#define SE_CREATE_TOKEN_PRIVILEGE        2u
#define SE_ASSIGNPRIMARYTOKEN_PRIVILEGE  3u
#define SE_LOCK_MEMORY_PRIVILEGE         4u
#define SE_INCREASE_QUOTA_PRIVILEGE      5u
#define SE_MACHINE_ACCOUNT_PRIVILEGE     6u
#define SE_TCB_PRIVILEGE                 7u
#define SE_SECURITY_PRIVILEGE            8u
#define SE_TAKE_OWNERSHIP_PRIVILEGE      9u
#define SE_LOAD_DRIVER_PRIVILEGE         10u
#define SE_SYSTEM_PROFILE_PRIVILEGE      11u
#define SE_SYSTEMTIME_PRIVILEGE          12u
#define SE_PROF_SINGLE_PROCESS_PRIVILEGE 13u
#define SE_INC_BASE_PRIORITY_PRIVILEGE   14u
#define SE_CREATE_PAGEFILE_PRIVILEGE     15u
#define SE_CREATE_PERMANENT_PRIVILEGE    16u
#define SE_BACKUP_PRIVILEGE              17u
#define SE_RESTORE_PRIVILEGE             18u
#define SE_SHUTDOWN_PRIVILEGE            19u
#define SE_DEBUG_PRIVILEGE               20u
#define SE_AUDIT_PRIVILEGE               21u
#define SE_SYSTEM_ENVIRONMENT_PRIVILEGE  22u
#define SE_CHANGE_NOTIFY_PRIVILEGE       23u
#define SE_REMOTE_SHUTDOWN_PRIVILEGE     24u
#define SE_UNDOCK_PRIVILEGE              25u
#define SE_SYNC_AGENT_PRIVILEGE          26u
#define SE_ENABLE_DELEGATION_PRIVILEGE   27u
#define SE_MANAGE_VOLUME_PRIVILEGE       28u
#define SE_MAX_WELL_KNOWN_PRIVILEGE      28u

/* ---- Token types, impersonation levels, flags ---- */

#define TokenPrimary       1u
#define TokenImpersonation 2u

#define SecurityAnonymous      0u
#define SecurityIdentification 1u
#define SecurityImpersonation  2u
#define SecurityDelegation     3u

#define TOKEN_HAS_TRAVERSE_PRIVILEGE 0x01u
#define TOKEN_HAS_BACKUP_PRIVILEGE   0x02u
#define TOKEN_HAS_RESTORE_PRIVILEGE  0x04u
#define TOKEN_HAS_ADMIN_GROUP        0x08u
#define TOKEN_IS_RESTRICTED          0x10u

/* ---- SID / ACL / ACE / SD constants ---- */

#define SID_REVISION            1u
#define SID_MAX_SUB_AUTHORITIES 15u
#define SECURITY_MAX_SID_SIZE   (8u + SID_MAX_SUB_AUTHORITIES * 4u)

#define ACCESS_ALLOWED_ACE_TYPE 0u
#define ACCESS_DENIED_ACE_TYPE  1u
#define INHERIT_ONLY_ACE        0x08u

#define SE_OWNER_DEFAULTED 0x0001u
#define SE_GROUP_DEFAULTED 0x0002u
#define SE_DACL_PRESENT    0x0004u
#define SE_DACL_DEFAULTED  0x0008u
#define SE_SACL_PRESENT    0x0010u
#define SE_SELF_RELATIVE   0x8000u

/* ---- Core structures ---- */

typedef struct _LUID {
    ULONG LowPart;
    LONG  HighPart;
} LUID;

typedef struct _LUID_AND_ATTRIBUTES {
    LUID  Luid;
    ULONG Attributes;
} LUID_AND_ATTRIBUTES;

typedef struct _PRIVILEGE_SET {
    ULONG               PrivilegeCount;
    ULONG               Control;
    LUID_AND_ATTRIBUTES Privilege[1];
} PRIVILEGE_SET;

typedef struct _GENERIC_MAPPING {
    ACCESS_MASK GenericRead;
    ACCESS_MASK GenericWrite;
    ACCESS_MASK GenericExecute;
    ACCESS_MASK GenericAll;
} GENERIC_MAPPING;

/* Self-relative SECURITY_DESCRIPTOR header (20 bytes) */
typedef struct _SECURITY_DESCRIPTOR_RELATIVE {
    UCHAR  Revision;
    UCHAR  Sbz1;
    USHORT Control;
    ULONG  Owner;
    ULONG  Group;
    ULONG  Sacl;
    ULONG  Dacl;
} SECURITY_DESCRIPTOR_RELATIVE;

/* ACL header (8 bytes) */
typedef struct _SE_ACL {
    UCHAR  AclRevision;
    UCHAR  Sbz1;
    USHORT AclSize;
    USHORT AceCount;
    USHORT Sbz2;
} SE_ACL;

/* ACE header (4 bytes) */
typedef struct _SE_ACE_HEADER {
    UCHAR  AceType;
    UCHAR  AceFlags;
    USHORT AceSize;
} SE_ACE_HEADER;

/* ---- Static pools ---- */

#define SE_MAX_TOKENS                32u
#define SE_MAX_TOKEN_GROUPS          16u
#define SE_MAX_TOKEN_RESTRICTED_SIDS 8u
#define SE_MAX_TOKEN_PRIVILEGES      32u
#define SE_MAX_DEFAULT_DACL_BYTES    256u
#define SE_SCRATCH_BYTES             8192u

typedef struct _SE_SID_ENTRY {
    UCHAR Bytes[SECURITY_MAX_SID_SIZE];
    ULONG Length;
    ULONG Attributes;
} SE_SID_ENTRY;

typedef struct _SE_TOKEN {
    BOOLEAN             InUse;
    LUID                TokenId;
    LUID                AuthenticationId;
    LUID                ModifiedId;
    LUID                ParentTokenId;
    ULONG               SessionId;
    ULONG               TokenType;
    ULONG               ImpersonationLevel;
    UCHAR               TokenFlags;
    BOOLEAN             TokenInUse;
    ULONG               DefaultOwnerIndex;
    ULONG               UserAndGroupCount;
    SE_SID_ENTRY        UserAndGroups[SE_MAX_TOKEN_GROUPS];
    ULONG               RestrictedSidCount;
    SE_SID_ENTRY        RestrictedSids[SE_MAX_TOKEN_RESTRICTED_SIDS];
    ULONG               PrivilegeCount;
    LUID_AND_ATTRIBUTES Privileges[SE_MAX_TOKEN_PRIVILEGES];
    UCHAR               PrimaryGroup[SECURITY_MAX_SID_SIZE];
    ULONG               PrimaryGroupLen;
    UCHAR               DefaultDacl[SE_MAX_DEFAULT_DACL_BYTES];
    ULONG               DefaultDaclLen;
} SE_TOKEN;

static SE_TOKEN g_tokens[SE_MAX_TOKENS];
static LUID     g_exp_luid = { 1001u, 0 };
static UCHAR    g_scratch[SE_SCRATCH_BYTES];

/* Well-known S-1-5-10 (Principal Self) */
static const UCHAR g_principal_self_sid[12] = {
    1u, 1u, 0u, 0u, 0u, 0u, 0u, 5u, 10u, 0u, 0u, 0u
};

/* ---- Freestanding memory helpers ---- */

static void se_zero(void *dst, uint32_t n) {
    UCHAR *p = (UCHAR *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void se_copy(void *dst, const void *src, uint32_t n) {
    volatile UCHAR *d = (volatile UCHAR *)dst;
    const UCHAR *s = (const UCHAR *)src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

static int se_mem_equal(const void *a, const void *b, uint32_t n) {
    const UCHAR *pa = (const UCHAR *)a;
    const UCHAR *pb = (const UCHAR *)b;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        if (pa[i] != pb[i]) {
            return 0;
        }
    }
    return 1;
}

static uint16_t se_read_u16(const UCHAR *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t se_read_u32(const UCHAR *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

/* ---- Internal helpers ---- */

static LUID se_next_luid(void) {
    LUID out = g_exp_luid;
    g_exp_luid.LowPart += 1u;
    if (g_exp_luid.LowPart == 0u) {
        g_exp_luid.HighPart += 1;
    }
    return out;
}

static SE_TOKEN *se_lookup_token(uint32_t handle) {
    if (handle == 0u || handle > SE_MAX_TOKENS) {
        return NULL;
    }
    if (!g_tokens[handle - 1u].InUse) {
        return NULL;
    }
    return &g_tokens[handle - 1u];
}

static int se_luid_eq(LUID a, LUID b) {
    return (a.LowPart == b.LowPart && a.HighPart == b.HighPart) ? 1 : 0;
}

static uint32_t se_sid_len_raw(const UCHAR *sid) {
    return 8u + 4u * (uint32_t)sid[1];
}

static BOOLEAN se_sid_valid_raw(const UCHAR *sid, uint32_t max_len) {
    if (sid == NULL || max_len < 8u) {
        return FALSE;
    }
    if (sid[0] != SID_REVISION) {
        return FALSE;
    }
    if (sid[1] > SID_MAX_SUB_AUTHORITIES) {
        return FALSE;
    }
    if (se_sid_len_raw(sid) > max_len) {
        return FALSE;
    }
    return TRUE;
}

static BOOLEAN se_sid_equal_raw(const UCHAR *a, const UCHAR *b) {
    uint32_t la, lb;
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    if (a[0] != b[0] || a[1] != b[1]) {
        return FALSE;
    }
    la = se_sid_len_raw(a);
    lb = se_sid_len_raw(b);
    if (la != lb) {
        return FALSE;
    }
    return se_mem_equal(a, b, la) ? TRUE : FALSE;
}

static void se_refresh_token_flags(SE_TOKEN *tok) {
    ULONG i;
    UCHAR flags = (UCHAR)(tok->TokenFlags & TOKEN_IS_RESTRICTED);
    for (i = 0u; i < tok->PrivilegeCount; i++) {
        const LUID_AND_ATTRIBUTES *p = &tok->Privileges[i];
        if (p->Luid.HighPart == 0 && (p->Attributes & SE_PRIVILEGE_ENABLED)) {
            if (p->Luid.LowPart == SE_CHANGE_NOTIFY_PRIVILEGE) {
                flags |= TOKEN_HAS_TRAVERSE_PRIVILEGE;
            } else if (p->Luid.LowPart == SE_BACKUP_PRIVILEGE) {
                flags |= TOKEN_HAS_BACKUP_PRIVILEGE;
            } else if (p->Luid.LowPart == SE_RESTORE_PRIVILEGE) {
                flags |= TOKEN_HAS_RESTORE_PRIVILEGE;
            }
        }
    }
    if (tok->RestrictedSidCount > 0u) {
        flags |= TOKEN_IS_RESTRICTED;
    }
    tok->TokenFlags = flags;
}

/*
 * Check if a SID is present in a token's UserAndGroups or RestrictedSids.
 * Matches base/ntos/se/accessck.c SepSidInTokenEx.
 */
static BOOLEAN se_sid_in_token_ex(
    const SE_TOKEN *tok,
    const UCHAR    *principal_self_sid,
    uint32_t        principal_self_len,
    const UCHAR    *sid,
    uint32_t        sid_max_len,
    BOOLEAN         deny_ace,
    BOOLEAN         restricted
) {
    const SE_SID_ENTRY *entries;
    ULONG count;
    ULONG i;
    ULONG sid_len;

    if (tok == NULL || sid == NULL) {
        return FALSE;
    }
    if (!se_sid_valid_raw(sid, sid_max_len)) {
        return FALSE;
    }
    sid_len = se_sid_len_raw(sid);

    if (principal_self_sid != NULL &&
        se_sid_valid_raw(principal_self_sid, principal_self_len) &&
        sid_len == sizeof(g_principal_self_sid) &&
        se_mem_equal(sid, g_principal_self_sid, sizeof(g_principal_self_sid))) {
        sid = principal_self_sid;
        sid_len = se_sid_len_raw(sid);
    }

    if (restricted) {
        entries = tok->RestrictedSids;
        count = tok->RestrictedSidCount;
    } else {
        entries = tok->UserAndGroups;
        count = tok->UserAndGroupCount;
    }

    for (i = 0u; i < count; i++) {
        const SE_SID_ENTRY *e = &entries[i];
        if (e->Length == sid_len && se_mem_equal(e->Bytes, sid, sid_len)) {
            if ((!restricted && i == 0u &&
                 (e->Attributes & SE_GROUP_USE_FOR_DENY_ONLY) == 0u) ||
                (e->Attributes & SE_GROUP_ENABLED) != 0u ||
                (deny_ace && (e->Attributes & SE_GROUP_USE_FOR_DENY_ONLY) != 0u)) {
                return TRUE;
            }
            return FALSE;
        }
    }
    return FALSE;
}

/*
 * Worker matching base/ntos/se/privileg.c SepPrivilegeCheck.
 */
static BOOLEAN se_priv_check_token(
    const SE_TOKEN      *tok,
    LUID_AND_ATTRIBUTES *req,
    uint32_t             req_count,
    uint32_t             control,
    BYTE                 previous_mode
) {
    uint32_t i, j;
    uint32_t match_count = 0u;
    BOOLEAN required_all;

    if (previous_mode == SE_KERNEL_MODE) {
        return TRUE;
    }
    if (tok == NULL) {
        return FALSE;
    }
    required_all = (control & PRIVILEGE_SET_ALL_NECESSARY) ? TRUE : FALSE;

    for (i = 0u; i < req_count; i++) {
        for (j = 0u; j < tok->PrivilegeCount; j++) {
            if ((tok->Privileges[j].Attributes & SE_PRIVILEGE_ENABLED) &&
                se_luid_eq(tok->Privileges[j].Luid, req[i].Luid)) {
                req[i].Attributes |= SE_PRIVILEGE_USED_FOR_ACCESS;
                match_count += 1u;
                break;
            }
        }
    }

    if (!required_all && match_count == 0u) {
        return FALSE;
    }
    if (required_all && match_count != req_count) {
        return FALSE;
    }
    return TRUE;
}

static BOOLEAN se_single_priv_check_token(
    const SE_TOKEN *tok,
    uint32_t        luid_low,
    int32_t         luid_high,
    BYTE            previous_mode
) {
    LUID_AND_ATTRIBUTES req;
    req.Luid.LowPart = luid_low;
    req.Luid.HighPart = luid_high;
    req.Attributes = 0u;
    return se_priv_check_token(tok, &req, 1u, PRIVILEGE_SET_ALL_NECESSARY, previous_mode);
}

/*
 * Check whether token contains the SD owner SID.
 * Matches base/ntos/se/accessck.c SepTokenIsOwner.
 */
static BOOLEAN se_token_is_owner_raw(
    const SE_TOKEN *tok,
    const UCHAR    *sd,
    uint32_t        sd_len
) {
    uint32_t owner_off;
    const UCHAR *owner_sid;
    uint32_t owner_max;
    BOOLEAN rc;

    if (tok == NULL || sd == NULL || sd_len < 20u) {
        return FALSE;
    }
    if (sd[0] != 1u) {
        return FALSE;
    }
    owner_off = se_read_u32(sd + 4u);
    if (owner_off == 0u || owner_off >= sd_len) {
        return FALSE;
    }
    owner_sid = sd + owner_off;
    owner_max = sd_len - owner_off;
    if (!se_sid_valid_raw(owner_sid, owner_max)) {
        return FALSE;
    }

    rc = se_sid_in_token_ex(tok, NULL, 0u, owner_sid, owner_max, FALSE, FALSE);
    if (rc && (tok->TokenFlags & TOKEN_IS_RESTRICTED)) {
        rc = se_sid_in_token_ex(tok, NULL, 0u, owner_sid, owner_max, FALSE, TRUE);
    }
    return rc;
}

/*
 * Evaluate DACL for MAXIMUM_ALLOWED.
 * Matches base/ntos/se/accessck.c SepMaximumAccessCheck (single object).
 */
static ACCESS_MASK se_maximum_access_check(
    const SE_TOKEN *tok,
    const UCHAR    *dacl,
    uint32_t        dacl_max,
    const UCHAR    *principal_self_sid,
    uint32_t        principal_self_len,
    BOOLEAN         restricted
) {
    uint16_t acl_size;
    uint16_t ace_count;
    uint32_t off;
    uint32_t i;
    ACCESS_MASK granted = 0u;
    ACCESS_MASK denied = 0u;

    if (dacl == NULL || dacl_max < 8u) {
        return 0u;
    }
    acl_size = se_read_u16(dacl + 2u);
    ace_count = se_read_u16(dacl + 4u);
    if (acl_size < 8u || acl_size > dacl_max) {
        return 0u;
    }

    off = 8u;
    for (i = 0u; i < ace_count; i++) {
        uint8_t ace_type;
        uint8_t ace_flags;
        uint16_t ace_size;
        ACCESS_MASK ace_mask;
        const UCHAR *ace_sid;
        uint32_t ace_sid_max;

        if (off + 8u > acl_size) {
            break;
        }
        ace_type = dacl[off];
        ace_flags = dacl[off + 1u];
        ace_size = se_read_u16(dacl + off + 2u);
        if (ace_size < 8u || off + ace_size > acl_size) {
            break;
        }

        if ((ace_flags & INHERIT_ONLY_ACE) == 0u) {
            ace_mask = se_read_u32(dacl + off + 4u);
            ace_sid = dacl + off + 8u;
            ace_sid_max = (uint32_t)ace_size - 8u;

            if (ace_type == ACCESS_ALLOWED_ACE_TYPE) {
                if (se_sid_in_token_ex(tok, principal_self_sid, principal_self_len,
                                       ace_sid, ace_sid_max, FALSE, restricted)) {
                    granted |= (ace_mask & ~denied);
                }
            } else if (ace_type == ACCESS_DENIED_ACE_TYPE) {
                if (se_sid_in_token_ex(tok, principal_self_sid, principal_self_len,
                                       ace_sid, ace_sid_max, TRUE, restricted)) {
                    denied |= (ace_mask & ~granted);
                }
            }
        }
        off += ace_size;
    }
    return granted;
}

/*
 * Evaluate DACL for explicit requested mask.
 * Matches base/ntos/se/accessck.c SepNormalAccessCheck (single object).
 * Returns remaining ungranted bits (0 means all granted).
 */
static ACCESS_MASK se_normal_access_check(
    ACCESS_MASK     remaining,
    const SE_TOKEN *tok,
    const UCHAR    *dacl,
    uint32_t        dacl_max,
    const UCHAR    *principal_self_sid,
    uint32_t        principal_self_len,
    BOOLEAN         restricted
) {
    uint16_t acl_size;
    uint16_t ace_count;
    uint32_t off;
    uint32_t i;

    if (dacl == NULL || dacl_max < 8u) {
        return remaining;
    }
    acl_size = se_read_u16(dacl + 2u);
    ace_count = se_read_u16(dacl + 4u);
    if (acl_size < 8u || acl_size > dacl_max) {
        return remaining;
    }

    off = 8u;
    for (i = 0u; i < ace_count && remaining != 0u; i++) {
        uint8_t ace_type;
        uint8_t ace_flags;
        uint16_t ace_size;
        ACCESS_MASK ace_mask;
        const UCHAR *ace_sid;
        uint32_t ace_sid_max;

        if (off + 8u > acl_size) {
            break;
        }
        ace_type = dacl[off];
        ace_flags = dacl[off + 1u];
        ace_size = se_read_u16(dacl + off + 2u);
        if (ace_size < 8u || off + ace_size > acl_size) {
            break;
        }

        if ((ace_flags & INHERIT_ONLY_ACE) == 0u) {
            ace_mask = se_read_u32(dacl + off + 4u);
            ace_sid = dacl + off + 8u;
            ace_sid_max = (uint32_t)ace_size - 8u;

            if (ace_type == ACCESS_ALLOWED_ACE_TYPE) {
                if (se_sid_in_token_ex(tok, principal_self_sid, principal_self_len,
                                       ace_sid, ace_sid_max, FALSE, restricted)) {
                    remaining &= ~ace_mask;
                }
            } else if (ace_type == ACCESS_DENIED_ACE_TYPE) {
                if (se_sid_in_token_ex(tok, principal_self_sid, principal_self_len,
                                       ace_sid, ace_sid_max, TRUE, restricted)) {
                    if ((remaining & ace_mask) != 0u) {
                        break;
                    }
                }
            }
        }
        off += ace_size;
    }
    return remaining;
}

/* ====================================================================
 * Public WASM exports
 * ==================================================================== */

WASM_EXPORT void SeInit(void) {
    se_zero(g_tokens, sizeof(g_tokens));
    g_exp_luid.LowPart = 1001u;
    g_exp_luid.HighPart = 0;
    se_zero(g_scratch, sizeof(g_scratch));
}

WASM_EXPORT uint32_t SeGetScratchPtr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t SeGetScratchSize(void) {
    return SE_SCRATCH_BYTES;
}

/* ---- LUID routines (base/ntos/ex/luid.c) ---- */

WASM_EXPORT NTSTATUS SeAllocateLocallyUniqueId(LUID *out_luid) {
    if (out_luid == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_luid = se_next_luid();
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t SeAllocateLocallyUniqueIdLow(void) {
    return se_next_luid().LowPart;
}

WASM_EXPORT BOOLEAN SeEqualLuid(const LUID *a, const LUID *b) {
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    return se_luid_eq(*a, *b) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN SeEqualLuidParts(
    uint32_t low1, int32_t high1,
    uint32_t low2, int32_t high2
) {
    return (low1 == low2 && high1 == high2) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN SeIsZeroLuid(const LUID *luid) {
    if (luid == NULL) {
        return FALSE;
    }
    return (luid->LowPart == 0u && luid->HighPart == 0) ? TRUE : FALSE;
}

/* ---- Impersonation level check (base/ntos/se/sep.h) ---- */

WASM_EXPORT BOOLEAN SeBadImpersonationLevel(
    uint32_t impersonation_level,
    BYTE     server_is_remote
) {
    if (impersonation_level == SecurityAnonymous ||
        impersonation_level == SecurityIdentification ||
        (server_is_remote && impersonation_level != SecurityDelegation)) {
        return TRUE;
    }
    return FALSE;
}

/* ---- SID & Generic mapping helpers ---- */

WASM_EXPORT BOOLEAN SeValidSid(const BYTE *sid, uint32_t buf_len) {
    return se_sid_valid_raw(sid, buf_len);
}

WASM_EXPORT uint32_t SeLengthSid(const BYTE *sid) {
    if (sid == NULL) {
        return 0u;
    }
    return se_sid_len_raw(sid);
}

WASM_EXPORT BOOLEAN SeEqualSid(const BYTE *sid1, const BYTE *sid2) {
    return se_sid_equal_raw(sid1, sid2);
}

WASM_EXPORT void SeMapGenericMask(
    ACCESS_MASK           *access_mask,
    const GENERIC_MAPPING *generic_mapping
) {
    ACCESS_MASK m;
    if (access_mask == NULL || generic_mapping == NULL) {
        return;
    }
    m = *access_mask;
    if (m & GENERIC_READ) {
        m |= generic_mapping->GenericRead;
    }
    if (m & GENERIC_WRITE) {
        m |= generic_mapping->GenericWrite;
    }
    if (m & GENERIC_EXECUTE) {
        m |= generic_mapping->GenericExecute;
    }
    if (m & GENERIC_ALL) {
        m |= generic_mapping->GenericAll;
    }
    *access_mask = m & ~(GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE | GENERIC_ALL);
}

/* ---- Token pool lifecycle ---- */

WASM_EXPORT uint32_t SeTokenGetPoolUsed(void) {
    uint32_t i, used = 0u;
    for (i = 0u; i < SE_MAX_TOKENS; i++) {
        if (g_tokens[i].InUse) {
            used += 1u;
        }
    }
    return used;
}

WASM_EXPORT NTSTATUS SeCreateToken(
    uint32_t    token_type,
    uint32_t    impersonation_level,
    uint32_t    auth_low,
    int32_t     auth_high,
    uint32_t    session_id,
    const BYTE *user_sid,
    uint32_t    user_sid_len,
    uint32_t   *out_handle
) {
    uint32_t i;
    SE_TOKEN *tok;
    uint32_t sid_len;

    if (out_handle == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_handle = 0u;

    if (token_type != TokenPrimary && token_type != TokenImpersonation) {
        return STATUS_INVALID_PARAMETER;
    }
    if (token_type == TokenImpersonation && impersonation_level > SecurityDelegation) {
        return STATUS_BAD_IMPERSONATION_LEVEL;
    }
    if (!se_sid_valid_raw(user_sid, user_sid_len)) {
        return STATUS_INVALID_PARAMETER;
    }
    sid_len = se_sid_len_raw(user_sid);

    for (i = 0u; i < SE_MAX_TOKENS; i++) {
        if (!g_tokens[i].InUse) {
            tok = &g_tokens[i];
            se_zero(tok, sizeof(*tok));
            tok->InUse = TRUE;
            tok->TokenId = se_next_luid();
            tok->AuthenticationId.LowPart = auth_low;
            tok->AuthenticationId.HighPart = auth_high;
            tok->ModifiedId = se_next_luid();
            tok->SessionId = session_id;
            tok->TokenType = token_type;
            tok->ImpersonationLevel = impersonation_level;
            tok->DefaultOwnerIndex = 0u;
            tok->UserAndGroupCount = 1u;
            se_copy(tok->UserAndGroups[0].Bytes, user_sid, sid_len);
            tok->UserAndGroups[0].Length = sid_len;
            tok->UserAndGroups[0].Attributes = SE_GROUP_ENABLED;
            /* Default primary group starts as user SID until overridden. */
            se_copy(tok->PrimaryGroup, user_sid, sid_len);
            tok->PrimaryGroupLen = sid_len;
            *out_handle = i + 1u;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT NTSTATUS SeCloseToken(uint32_t handle) {
    SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    se_zero(tok, sizeof(*tok));
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenAddGroup(
    uint32_t    handle,
    const BYTE *sid,
    uint32_t    sid_len,
    uint32_t    attributes
) {
    SE_TOKEN *tok = se_lookup_token(handle);
    uint32_t actual_len;
    SE_SID_ENTRY *e;

    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (!se_sid_valid_raw(sid, sid_len)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (tok->UserAndGroupCount >= SE_MAX_TOKEN_GROUPS) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    actual_len = se_sid_len_raw(sid);
    e = &tok->UserAndGroups[tok->UserAndGroupCount];
    se_copy(e->Bytes, sid, actual_len);
    e->Length = actual_len;
    e->Attributes = attributes;
    tok->UserAndGroupCount += 1u;
    tok->ModifiedId = se_next_luid();
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenAddRestrictedSid(
    uint32_t    handle,
    const BYTE *sid,
    uint32_t    sid_len,
    uint32_t    attributes
) {
    SE_TOKEN *tok = se_lookup_token(handle);
    uint32_t actual_len;
    SE_SID_ENTRY *e;

    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (!se_sid_valid_raw(sid, sid_len)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (tok->RestrictedSidCount >= SE_MAX_TOKEN_RESTRICTED_SIDS) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    actual_len = se_sid_len_raw(sid);
    e = &tok->RestrictedSids[tok->RestrictedSidCount];
    se_copy(e->Bytes, sid, actual_len);
    e->Length = actual_len;
    e->Attributes = attributes;
    tok->RestrictedSidCount += 1u;
    tok->TokenFlags |= TOKEN_IS_RESTRICTED;
    tok->ModifiedId = se_next_luid();
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenAddPrivilege(
    uint32_t handle,
    uint32_t luid_low,
    int32_t  luid_high,
    uint32_t attributes
) {
    SE_TOKEN *tok = se_lookup_token(handle);
    LUID target;
    uint32_t i;

    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    target.LowPart = luid_low;
    target.HighPart = luid_high;
    for (i = 0u; i < tok->PrivilegeCount; i++) {
        if (se_luid_eq(tok->Privileges[i].Luid, target)) {
            tok->Privileges[i].Attributes = attributes;
            se_refresh_token_flags(tok);
            tok->ModifiedId = se_next_luid();
            return STATUS_SUCCESS;
        }
    }
    if (tok->PrivilegeCount >= SE_MAX_TOKEN_PRIVILEGES) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    tok->Privileges[tok->PrivilegeCount].Luid = target;
    tok->Privileges[tok->PrivilegeCount].Attributes = attributes;
    tok->PrivilegeCount += 1u;
    se_refresh_token_flags(tok);
    tok->ModifiedId = se_next_luid();
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenSetPrimaryGroup(
    uint32_t    handle,
    const BYTE *sid,
    uint32_t    sid_len
) {
    SE_TOKEN *tok = se_lookup_token(handle);
    uint32_t actual_len;

    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (!se_sid_valid_raw(sid, sid_len)) {
        return STATUS_INVALID_PARAMETER;
    }
    actual_len = se_sid_len_raw(sid);
    se_copy(tok->PrimaryGroup, sid, actual_len);
    tok->PrimaryGroupLen = actual_len;
    tok->ModifiedId = se_next_luid();
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenSetDefaultDacl(
    uint32_t    handle,
    const BYTE *dacl,
    uint32_t    dacl_len
) {
    SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (dacl == NULL || dacl_len == 0u) {
        tok->DefaultDaclLen = 0u;
        tok->ModifiedId = se_next_luid();
        return STATUS_SUCCESS;
    }
    if (dacl_len > SE_MAX_DEFAULT_DACL_BYTES) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    se_copy(tok->DefaultDacl, dacl, dacl_len);
    tok->DefaultDaclLen = dacl_len;
    tok->ModifiedId = se_next_luid();
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenSetDefaultOwnerIndex(
    uint32_t handle,
    uint32_t owner_index
) {
    SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (owner_index >= tok->UserAndGroupCount) {
        return STATUS_INVALID_PARAMETER;
    }
    tok->DefaultOwnerIndex = owner_index;
    tok->ModifiedId = se_next_luid();
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenSetUserAttributes(
    uint32_t handle,
    uint32_t attributes
) {
    SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    tok->UserAndGroups[0].Attributes = attributes;
    tok->ModifiedId = se_next_luid();
    return STATUS_SUCCESS;
}

/* ---- Token queries (base/ntos/se/tokenqry.c) ---- */

WASM_EXPORT BOOLEAN SeTokenIsRestricted(uint32_t handle) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return FALSE;
    }
    return (tok->TokenFlags & TOKEN_IS_RESTRICTED) ? TRUE : FALSE;
}

WASM_EXPORT uint32_t SeTokenQueryFlags(uint32_t handle) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return 0u;
    }
    return (uint32_t)tok->TokenFlags;
}

WASM_EXPORT NTSTATUS SeTokenQueryType(uint32_t handle, uint32_t *out_type) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_type == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_type = tok->TokenType;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenQueryImpersonationLevel(
    uint32_t  handle,
    uint32_t *out_level
) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_level == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_level = tok->ImpersonationLevel;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenQueryStats(
    uint32_t  handle,
    uint32_t *out_buf,
    uint32_t  buf_u32_count
) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_buf == NULL || buf_u32_count < 12u) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    out_buf[0]  = tok->TokenId.LowPart;
    out_buf[1]  = (uint32_t)tok->TokenId.HighPart;
    out_buf[2]  = tok->AuthenticationId.LowPart;
    out_buf[3]  = (uint32_t)tok->AuthenticationId.HighPart;
    out_buf[4]  = tok->ModifiedId.LowPart;
    out_buf[5]  = (uint32_t)tok->ModifiedId.HighPart;
    out_buf[6]  = tok->TokenType;
    out_buf[7]  = tok->ImpersonationLevel;
    out_buf[8]  = tok->UserAndGroupCount;
    out_buf[9]  = tok->PrivilegeCount;
    out_buf[10] = tok->RestrictedSidCount;
    out_buf[11] = (uint32_t)tok->TokenFlags;
    if (buf_u32_count >= 14u) {
        out_buf[12] = tok->SessionId;
        out_buf[13] = tok->DefaultOwnerIndex;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenQueryUserSid(
    uint32_t  handle,
    BYTE     *out_buf,
    uint32_t  buf_len,
    uint32_t *out_len
) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    uint32_t len;
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_len == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    len = tok->UserAndGroups[0].Length;
    *out_len = len;
    if (out_buf == NULL || buf_len < len) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    se_copy(out_buf, tok->UserAndGroups[0].Bytes, len);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenQueryPrimaryGroup(
    uint32_t  handle,
    BYTE     *out_buf,
    uint32_t  buf_len,
    uint32_t *out_len
) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    uint32_t len;
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_len == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    len = tok->PrimaryGroupLen;
    *out_len = len;
    if (out_buf == NULL || buf_len < len) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    se_copy(out_buf, tok->PrimaryGroup, len);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenQueryDefaultDacl(
    uint32_t  handle,
    BYTE     *out_buf,
    uint32_t  buf_len,
    uint32_t *out_len
) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    uint32_t len;
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_len == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    len = tok->DefaultDaclLen;
    *out_len = len;
    if (len == 0u) {
        return STATUS_SUCCESS;
    }
    if (out_buf == NULL || buf_len < len) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    se_copy(out_buf, tok->DefaultDacl, len);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS SeTokenQueryPrivileges(
    uint32_t             handle,
    LUID_AND_ATTRIBUTES *out_buf,
    uint32_t             max_count,
    uint32_t            *out_count
) {
    const SE_TOKEN *tok = se_lookup_token(handle);
    uint32_t i;
    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (out_count == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_count = tok->PrivilegeCount;
    if (out_buf == NULL || max_count < tok->PrivilegeCount) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    for (i = 0u; i < tok->PrivilegeCount; i++) {
        out_buf[i] = tok->Privileges[i];
    }
    return STATUS_SUCCESS;
}

/* ---- SepDuplicateToken (base/ntos/se/tokendup.c) ---- */

WASM_EXPORT NTSTATUS SeDuplicateToken(
    uint32_t  existing_handle,
    BYTE      effective_only,
    uint32_t  token_type,
    uint32_t  impersonation_level,
    uint32_t *out_handle
) {
    const SE_TOKEN *src = se_lookup_token(existing_handle);
    SE_TOKEN *dst;
    uint32_t i;

    if (out_handle == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_handle = 0u;

    if (src == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (token_type != TokenPrimary && token_type != TokenImpersonation) {
        return STATUS_INVALID_PARAMETER;
    }
    if (token_type == TokenImpersonation && impersonation_level > SecurityDelegation) {
        return STATUS_BAD_IMPERSONATION_LEVEL;
    }

    for (i = 0u; i < SE_MAX_TOKENS; i++) {
        if (!g_tokens[i].InUse) {
            break;
        }
    }
    if (i >= SE_MAX_TOKENS) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    dst = &g_tokens[i];
    se_zero(dst, sizeof(*dst));
    dst->InUse = TRUE;
    dst->TokenId = se_next_luid();
    dst->AuthenticationId = src->AuthenticationId;
    dst->ParentTokenId = src->TokenId;
    dst->ModifiedId = src->ModifiedId;
    dst->SessionId = src->SessionId;
    dst->TokenType = token_type;
    dst->ImpersonationLevel = (token_type == TokenImpersonation) ? impersonation_level : 0u;
    dst->DefaultOwnerIndex = src->DefaultOwnerIndex;

    /* Copy user SID (index 0) and groups. */
    dst->UserAndGroupCount = 0u;
    for (uint32_t g = 0u; g < src->UserAndGroupCount; g++) {
        const SE_SID_ENTRY *sg = &src->UserAndGroups[g];
        BOOLEAN keep = TRUE;
        if (effective_only && g > 0u) {
            if ((sg->Attributes & SE_GROUP_ENABLED) == 0u &&
                (sg->Attributes & SE_GROUP_MANDATORY) == 0u &&
                (sg->Attributes & SE_GROUP_USE_FOR_DENY_ONLY) == 0u) {
                keep = FALSE;
            }
        }
        if (keep) {
            se_copy(&dst->UserAndGroups[dst->UserAndGroupCount], sg, (uint32_t)sizeof(*sg));
            dst->UserAndGroupCount += 1u;
        } else if (g == src->DefaultOwnerIndex) {
            dst->DefaultOwnerIndex = 0u;
        }
    }

    /* Copy restricted SIDs. */
    dst->RestrictedSidCount = src->RestrictedSidCount;
    for (uint32_t r = 0u; r < src->RestrictedSidCount; r++) {
        se_copy(&dst->RestrictedSids[r], &src->RestrictedSids[r], (uint32_t)sizeof(SE_SID_ENTRY));
    }

    /* Copy privileges, filtering disabled ones when EffectiveOnly is set. */
    dst->PrivilegeCount = 0u;
    for (uint32_t p = 0u; p < src->PrivilegeCount; p++) {
        if (effective_only &&
            (src->Privileges[p].Attributes & SE_PRIVILEGE_ENABLED) == 0u) {
            continue;
        }
        dst->Privileges[dst->PrivilegeCount] = src->Privileges[p];
        dst->PrivilegeCount += 1u;
    }

    /* Copy dynamic part (PrimaryGroup + DefaultDacl). */
    dst->PrimaryGroupLen = src->PrimaryGroupLen;
    if (src->PrimaryGroupLen > 0u) {
        se_copy(dst->PrimaryGroup, src->PrimaryGroup, src->PrimaryGroupLen);
    }
    dst->DefaultDaclLen = src->DefaultDaclLen;
    if (src->DefaultDaclLen > 0u) {
        se_copy(dst->DefaultDacl, src->DefaultDacl, src->DefaultDaclLen);
    }

    dst->TokenFlags = (UCHAR)(src->TokenFlags & TOKEN_IS_RESTRICTED);
    se_refresh_token_flags(dst);
    *out_handle = i + 1u;
    return STATUS_SUCCESS;
}

/* ---- SepAdjustPrivileges (base/ntos/se/tokenadj.c) ---- */

WASM_EXPORT NTSTATUS SeAdjustTokenPrivileges(
    uint32_t                   handle,
    BYTE                       disable_all_privileges,
    const LUID_AND_ATTRIBUTES *new_state,
    uint32_t                   new_count,
    LUID_AND_ATTRIBUTES       *prev_state,
    uint32_t                   prev_max_count,
    uint32_t                  *out_prev_count
) {
    SE_TOKEN *tok = se_lookup_token(handle);
    uint32_t old_idx, new_idx;
    uint32_t change_count = 0u;
    uint32_t match_count = 0u;
    NTSTATUS status = STATUS_SUCCESS;

    if (tok == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (!disable_all_privileges && new_state == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    /* Pass 1: count changes and matched privileges without mutating token. */
    for (old_idx = 0u; old_idx < tok->PrivilegeCount; old_idx++) {
        LUID_AND_ATTRIBUTES cur = tok->Privileges[old_idx];
        if (disable_all_privileges) {
            if (cur.Attributes & SE_PRIVILEGE_ENABLED) {
                change_count += 1u;
            }
        } else {
            BOOLEAN found = FALSE;
            for (new_idx = 0u; new_idx < new_count && !found; new_idx++) {
                if (se_luid_eq(cur.Luid, new_state[new_idx].Luid)) {
                    found = TRUE;
                    match_count += 1u;
                    if ((new_state[new_idx].Attributes & SE_PRIVILEGE_ENABLED) !=
                        (cur.Attributes & SE_PRIVILEGE_ENABLED)) {
                        change_count += 1u;
                    }
                }
            }
        }
    }

    if (out_prev_count != NULL) {
        *out_prev_count = change_count;
    }
    if (prev_state != NULL && prev_max_count < change_count) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    /* Pass 2: apply changes and record previous states. */
    change_count = 0u;
    for (old_idx = 0u; old_idx < tok->PrivilegeCount; old_idx++) {
        LUID_AND_ATTRIBUTES *cur = &tok->Privileges[old_idx];
        if (disable_all_privileges) {
            if (cur->Attributes & SE_PRIVILEGE_ENABLED) {
                if (prev_state != NULL) {
                    prev_state[change_count] = *cur;
                }
                cur->Attributes &= ~SE_PRIVILEGE_ENABLED;
                change_count += 1u;
            }
        } else {
            BOOLEAN found = FALSE;
            for (new_idx = 0u; new_idx < new_count && !found; new_idx++) {
                if (se_luid_eq(cur->Luid, new_state[new_idx].Luid)) {
                    found = TRUE;
                    if ((new_state[new_idx].Attributes & SE_PRIVILEGE_ENABLED) !=
                        (cur->Attributes & SE_PRIVILEGE_ENABLED)) {
                        if (prev_state != NULL) {
                            prev_state[change_count] = *cur;
                        }
                        cur->Attributes &= ~SE_PRIVILEGE_ENABLED;
                        cur->Attributes |= (new_state[new_idx].Attributes & SE_PRIVILEGE_ENABLED);
                        change_count += 1u;
                    }
                }
            }
        }
    }

    if (change_count > 0u) {
        se_refresh_token_flags(tok);
        tok->ModifiedId = se_next_luid();
    }

    if (!disable_all_privileges && match_count < new_count) {
        status = STATUS_NOT_ALL_ASSIGNED;
    }
    return status;
}

/* ---- Privilege checking (base/ntos/se/privileg.c) ---- */

WASM_EXPORT BOOLEAN SepPrivilegeCheck(
    uint32_t             token_handle,
    LUID_AND_ATTRIBUTES *required_privileges,
    uint32_t             required_count,
    uint32_t             privilege_set_control,
    BYTE                 previous_mode
) {
    const SE_TOKEN *tok = se_lookup_token(token_handle);
    return se_priv_check_token(tok, required_privileges, required_count,
                               privilege_set_control, previous_mode);
}

WASM_EXPORT BOOLEAN SePrivilegeCheck(
    uint32_t       primary_handle,
    uint32_t       client_handle,
    PRIVILEGE_SET *required_privileges,
    BYTE           access_mode
) {
    const SE_TOKEN *effective;
    if (required_privileges == NULL) {
        return FALSE;
    }
    if (client_handle != 0u) {
        effective = se_lookup_token(client_handle);
        if (effective == NULL) {
            return FALSE;
        }
        if (effective->ImpersonationLevel < SecurityImpersonation) {
            return FALSE;
        }
    } else {
        effective = se_lookup_token(primary_handle);
        if (effective == NULL) {
            return FALSE;
        }
    }
    return se_priv_check_token(effective,
                               required_privileges->Privilege,
                               required_privileges->PrivilegeCount,
                               required_privileges->Control,
                               access_mode);
}

WASM_EXPORT BOOLEAN SeSinglePrivilegeCheck(
    uint32_t primary_handle,
    uint32_t client_handle,
    uint32_t luid_low,
    int32_t  luid_high,
    BYTE     access_mode
) {
    LUID_AND_ATTRIBUTES priv;
    const SE_TOKEN *effective;

    if (client_handle != 0u) {
        effective = se_lookup_token(client_handle);
        if (effective == NULL) {
            return FALSE;
        }
        if (effective->ImpersonationLevel < SecurityImpersonation) {
            return FALSE;
        }
    } else {
        effective = se_lookup_token(primary_handle);
        if (effective == NULL) {
            return FALSE;
        }
    }

    priv.Luid.LowPart = luid_low;
    priv.Luid.HighPart = luid_high;
    priv.Attributes = 0u;
    return se_priv_check_token(effective, &priv, 1u,
                               PRIVILEGE_SET_ALL_NECESSARY, access_mode);
}

/* ---- SID & Owner & Access Check (base/ntos/se/accessck.c) ---- */

WASM_EXPORT BOOLEAN SepSidInTokenEx(
    uint32_t    token_handle,
    const BYTE *principal_self_sid,
    uint32_t    principal_self_len,
    const BYTE *sid,
    uint32_t    sid_len,
    BYTE        deny_ace,
    BYTE        restricted
) {
    const SE_TOKEN *tok = se_lookup_token(token_handle);
    return se_sid_in_token_ex(tok, principal_self_sid, principal_self_len,
                              sid, sid_len, deny_ace ? TRUE : FALSE,
                              restricted ? TRUE : FALSE);
}

WASM_EXPORT BOOLEAN SepTokenIsOwner(
    uint32_t    token_handle,
    const BYTE *sd,
    uint32_t    sd_len
) {
    const SE_TOKEN *tok = se_lookup_token(token_handle);
    return se_token_is_owner_raw(tok, sd, sd_len);
}

WASM_EXPORT BOOLEAN SepAccessCheck(
    const BYTE            *sd,
    uint32_t               sd_len,
    const BYTE            *principal_self_sid,
    uint32_t               principal_self_len,
    uint32_t               primary_handle,
    uint32_t               client_handle,
    ACCESS_MASK            desired_access,
    const GENERIC_MAPPING *generic_mapping,
    ACCESS_MASK            previously_granted_access,
    BYTE                   previous_mode,
    ACCESS_MASK           *out_granted_access,
    NTSTATUS              *out_access_status,
    uint32_t              *out_privilege_count
) {
    const SE_TOKEN *effective;
    ACCESS_MASK remaining;
    ACCESS_MASK granted = previously_granted_access;
    uint16_t control;
    uint32_t dacl_off;
    uint32_t priv_count = 0u;
    NTSTATUS status;

    if (out_granted_access == NULL || out_access_status == NULL) {
        return FALSE;
    }
    *out_granted_access = 0u;
    *out_access_status = STATUS_ACCESS_DENIED;
    if (out_privilege_count != NULL) {
        *out_privilege_count = 0u;
    }

    if (sd == NULL || sd_len < 20u || sd[0] != 1u) {
        *out_access_status = STATUS_INVALID_PARAMETER;
        return FALSE;
    }
    if (client_handle != 0u) {
        effective = se_lookup_token(client_handle);
        if (effective == NULL) {
            *out_access_status = STATUS_INVALID_HANDLE;
            return FALSE;
        }
        if (effective->ImpersonationLevel < SecurityIdentification) {
            *out_access_status = STATUS_BAD_IMPERSONATION_LEVEL;
            return FALSE;
        }
    } else {
        effective = se_lookup_token(primary_handle);
        if (effective == NULL) {
            *out_access_status = STATUS_INVALID_HANDLE;
            return FALSE;
        }
    }

    remaining = desired_access;

    /* ACCESS_SYSTEM_SECURITY requires SeSecurityPrivilege. */
    if (remaining & ACCESS_SYSTEM_SECURITY) {
        if (!se_single_priv_check_token(effective, SE_SECURITY_PRIVILEGE, 0, previous_mode)) {
            *out_granted_access = 0u;
            *out_access_status = STATUS_PRIVILEGE_NOT_HELD;
            return TRUE;
        }
        remaining &= ~ACCESS_SYSTEM_SECURITY;
        granted |= ACCESS_SYSTEM_SECURITY;
        priv_count += 1u;
        if (remaining == 0u) {
            status = STATUS_SUCCESS;
            goto finish;
        }
    }

    control = se_read_u16(sd + 2u);
    dacl_off = se_read_u32(sd + 16u);

    /* Absent or NULL DACL grants all access (except restricted tokens). */
    if ((control & SE_DACL_PRESENT) == 0u || dacl_off == 0u) {
        if (desired_access & MAXIMUM_ALLOWED) {
            ACCESS_MASK g_all = (generic_mapping != NULL) ? generic_mapping->GenericAll : 0u;
            granted = g_all | ((desired_access | granted) & ~MAXIMUM_ALLOWED);
        } else {
            granted |= desired_access;
        }
        status = STATUS_SUCCESS;
        goto finish;
    }

    if (dacl_off >= sd_len || (sd_len - dacl_off) < 8u) {
        *out_access_status = STATUS_INVALID_PARAMETER;
        return FALSE;
    }

    /* Owner implicitly has READ_CONTROL and WRITE_DAC. */
    if ((remaining & (READ_CONTROL | WRITE_DAC)) != 0u &&
        se_token_is_owner_raw(effective, sd, sd_len)) {
        granted |= (remaining & (READ_CONTROL | WRITE_DAC));
        remaining &= ~(READ_CONTROL | WRITE_DAC);
        if (remaining == 0u) {
            status = STATUS_SUCCESS;
            goto finish;
        }
    }

    /* WRITE_OWNER can be satisfied by SeTakeOwnershipPrivilege. */
    if ((remaining & WRITE_OWNER) != 0u) {
        if (se_single_priv_check_token(effective, SE_TAKE_OWNERSHIP_PRIVILEGE, 0, previous_mode)) {
            remaining &= ~WRITE_OWNER;
            granted |= WRITE_OWNER;
            priv_count += 1u;
            if (remaining == 0u) {
                status = STATUS_SUCCESS;
                goto finish;
            }
        }
    }

    {
        const UCHAR *dacl = sd + dacl_off;
        uint32_t dacl_max = sd_len - dacl_off;
        uint16_t ace_count = se_read_u16(dacl + 4u);

        if (ace_count == 0u) {
            if (remaining == MAXIMUM_ALLOWED && granted != 0u) {
                status = STATUS_SUCCESS;
            } else {
                granted = 0u;
                status = STATUS_ACCESS_DENIED;
            }
            goto finish;
        }

        if (desired_access & MAXIMUM_ALLOWED) {
            ACCESS_MASK max_granted = se_maximum_access_check(
                effective, dacl, dacl_max,
                principal_self_sid, principal_self_len, FALSE);

            if (effective->TokenFlags & TOKEN_IS_RESTRICTED) {
                ACCESS_MASK max_restricted = se_maximum_access_check(
                    effective, dacl, dacl_max,
                    principal_self_sid, principal_self_len, TRUE);
                max_granted &= max_restricted;
            }

            remaining &= ~(MAXIMUM_ALLOWED | max_granted);
            if (remaining != 0u) {
                granted = 0u;
                status = STATUS_ACCESS_DENIED;
            } else {
                granted |= max_granted;
                status = STATUS_SUCCESS;
            }
            goto finish;
        }

        remaining = se_normal_access_check(
            remaining, effective, dacl, dacl_max,
            principal_self_sid, principal_self_len, FALSE);

        if (remaining != 0u) {
            granted = 0u;
            status = STATUS_ACCESS_DENIED;
            goto finish;
        }

        if (effective->TokenFlags & TOKEN_IS_RESTRICTED) {
            remaining = se_normal_access_check(
                desired_access & ~(granted), effective, dacl, dacl_max,
                principal_self_sid, principal_self_len, TRUE);
            if (remaining != 0u) {
                granted = 0u;
                status = STATUS_ACCESS_DENIED;
                goto finish;
            }
        }

        granted |= desired_access;
        status = STATUS_SUCCESS;
    }

finish:
    if (status == STATUS_SUCCESS && granted == 0u) {
        status = STATUS_ACCESS_DENIED;
    }
    *out_granted_access = granted;
    *out_access_status = status;
    if (out_privilege_count != NULL) {
        *out_privilege_count = (status == STATUS_SUCCESS) ? priv_count : 0u;
    }
    return TRUE;
}

WASM_EXPORT BOOLEAN SeAccessCheck(
    const BYTE            *sd,
    uint32_t               sd_len,
    uint32_t               primary_handle,
    uint32_t               client_handle,
    ACCESS_MASK            desired_access,
    const GENERIC_MAPPING *generic_mapping,
    BYTE                   previous_mode,
    ACCESS_MASK           *out_granted_access,
    NTSTATUS              *out_access_status,
    uint32_t              *out_privilege_count
) {
    ACCESS_MASK mapped = desired_access;
    if (generic_mapping != NULL) {
        SeMapGenericMask(&mapped, generic_mapping);
    }
    return SepAccessCheck(
        sd, sd_len,
        NULL, 0u,
        primary_handle, client_handle,
        mapped, generic_mapping, 0u,
        previous_mode,
        out_granted_access, out_access_status, out_privilege_count
    );
}
