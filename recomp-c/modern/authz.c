/*
 * Modern Windows authz.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK authz.h, winnt.h, and winerror.h:
 *     AUTHZ_RM_FLAG_*, AUTHZ_SKIP_TOKEN_GROUPS, AUTHZ_SID_OPERATION_*,
 *     AUTHZ_CONTEXT_INFORMATION_CLASS, AUTHZ_ACCESS_REQUEST,
 *     AUTHZ_ACCESS_REPLY, SID, SID_AND_ATTRIBUTES, TOKEN_GROUPS,
 *     TOKEN_PRIVILEGES, LUID, LUID_AND_ATTRIBUTES, ACL, ACE_HEADER,
 *     ACCESS_ALLOWED_ACE, ACCESS_DENIED_ACE, ACCESS_ALLOWED_OBJECT_ACE,
 *     ACCESS_DENIED_OBJECT_ACE, GENERIC_MAPPING, SECURITY_DESCRIPTOR
 *     (absolute and self-relative), GENERIC_*, MAXIMUM_ALLOWED,
 *     STANDARD_RIGHTS_*, ACCESS_SYSTEM_SECURITY, SE_DACL_PRESENT,
 *     SE_SELF_RELATIVE, SE_GROUP_ENABLED, SE_GROUP_USE_FOR_DENY_ONLY,
 *     SE_PRIVILEGE_ENABLED, AuthzInitializeResourceManager,
 *     AuthzFreeResourceManager, AuthzInitializeContextFromSid,
 *     AuthzInitializeContextFromAuthzContext, AuthzAddSidsToContext,
 *     AuthzModifySids, AuthzModifyPrivileges,
 *     AuthzGetInformationFromContext, AuthzAccessCheck,
 *     AuthzCachedAccessCheck, AuthzFreeHandle, AuthzFreeContext,
 *     and MapGenericMask.
 *
 * Notes on standalone behavior:
 *   - No directory/SAM exists in standalone wasm32, so
 *     AuthzInitializeContextFromSid stores the validated user SID without
 *     fabricating group memberships. Callers add groups, restricted SIDs,
 *     and privileges via AuthzAddSidsToContext, AuthzModifySids, and
 *     AuthzModifyPrivileges.
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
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
typedef int64_t  LONGLONG;
typedef const WCHAR *LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS              ((DWORD)0u)
#define ERROR_ACCESS_DENIED        ((DWORD)5u)
#define ERROR_INVALID_HANDLE       ((DWORD)6u)
#define ERROR_OUTOFMEMORY          ((DWORD)14u)
#define ERROR_INVALID_PARAMETER    ((DWORD)87u)
#define ERROR_INSUFFICIENT_BUFFER  ((DWORD)122u)
#define ERROR_PRIVILEGE_NOT_HELD   ((DWORD)1314u)
#define ERROR_INVALID_SID          ((DWORD)1337u)
#define ERROR_INVALID_SECURITY_DESCR ((DWORD)1338u)
#define ERROR_INVALID_ACL          ((DWORD)1336u)
#define ERROR_NO_MORE_ITEMS        ((DWORD)259u)

/* ---- Security descriptor and ACL constants (winnt.h) ---- */

#define SECURITY_DESCRIPTOR_REVISION ((BYTE)1u)
#define SECURITY_DESCRIPTOR_MIN_LEN  20u

#define SE_DACL_PRESENT   ((WORD)0x0004u)
#define SE_SELF_RELATIVE  ((WORD)0x8000u)

#define ACL_REVISION      ((BYTE)2u)
#define ACL_REVISION_DS   ((BYTE)4u)
#define ACL_HEADER_SIZE   8u
#define ACE_HEADER_SIZE   4u

#define ACCESS_ALLOWED_ACE_TYPE        ((BYTE)0x00u)
#define ACCESS_DENIED_ACE_TYPE         ((BYTE)0x01u)
#define SYSTEM_AUDIT_ACE_TYPE          ((BYTE)0x02u)
#define ACCESS_ALLOWED_OBJECT_ACE_TYPE ((BYTE)0x05u)
#define ACCESS_DENIED_OBJECT_ACE_TYPE  ((BYTE)0x06u)

#define INHERIT_ONLY_ACE ((BYTE)0x08u)

#define ACE_OBJECT_TYPE_PRESENT           0x00000001u
#define ACE_INHERITED_OBJECT_TYPE_PRESENT 0x00000002u

/* ---- Access rights (winnt.h) ---- */

#define DELETE                   0x00010000u
#define READ_CONTROL             0x00020000u
#define WRITE_DAC                0x00040000u
#define WRITE_OWNER              0x00080000u
#define SYNCHRONIZE              0x00100000u
#define STANDARD_RIGHTS_REQUIRED 0x000F0000u
#define STANDARD_RIGHTS_READ     READ_CONTROL
#define STANDARD_RIGHTS_WRITE    READ_CONTROL
#define STANDARD_RIGHTS_EXECUTE  READ_CONTROL
#define STANDARD_RIGHTS_ALL      0x001F0000u

#define ACCESS_SYSTEM_SECURITY   0x01000000u
#define MAXIMUM_ALLOWED          0x02000000u

#define GENERIC_READ             0x80000000u
#define GENERIC_WRITE            0x40000000u
#define GENERIC_EXECUTE          0x20000000u
#define GENERIC_ALL              0x10000000u

/* Default generic mapping for general objects when caller supplies none. */
#define DEFAULT_GENERIC_READ    (STANDARD_RIGHTS_READ | SYNCHRONIZE | 0x0001u)
#define DEFAULT_GENERIC_WRITE   (STANDARD_RIGHTS_WRITE | SYNCHRONIZE | 0x0002u)
#define DEFAULT_GENERIC_EXECUTE (STANDARD_RIGHTS_EXECUTE | SYNCHRONIZE | 0x0004u)
#define DEFAULT_GENERIC_ALL     (STANDARD_RIGHTS_REQUIRED | SYNCHRONIZE | 0x01FFu)

/* ---- SID / Group / Privilege constants (winnt.h) ---- */

#define SID_REVISION              ((BYTE)1u)
#define SID_MAX_SUB_AUTHORITIES   15u
#define SECURITY_MAX_SID_SIZE     (8u + 4u * SID_MAX_SUB_AUTHORITIES)

#define SE_GROUP_ENABLED          0x00000004u
#define SE_GROUP_USE_FOR_DENY_ONLY 0x00000010u

#define SE_PRIVILEGE_ENABLED      0x00000002u

#define SE_SECURITY_PRIVILEGE_LOW       8u
#define SE_SECURITY_PRIVILEGE_HIGH      0
#define SE_TAKE_OWNERSHIP_PRIVILEGE_LOW 9u
#define SE_TAKE_OWNERSHIP_PRIVILEGE_HIGH 0

/* ---- Authz constants (authz.h) ---- */

#define AUTHZ_RM_FLAG_NO_AUDIT                    0x00000001u
#define AUTHZ_RM_FLAG_INITIALIZE_UNDER_IMPERSONATION 0x00000002u
#define AUTHZ_RM_FLAG_NO_CENTRAL_ACCESS_POLICIES  0x00000004u
#define AUTHZ_RM_KNOWN_FLAGS ( \
    AUTHZ_RM_FLAG_NO_AUDIT | \
    AUTHZ_RM_FLAG_INITIALIZE_UNDER_IMPERSONATION | \
    AUTHZ_RM_FLAG_NO_CENTRAL_ACCESS_POLICIES)

#define AUTHZ_SKIP_TOKEN_GROUPS   0x00000002u
#define AUTHZ_REQUIRE_S4U_LOGON   0x00000004u
#define AUTHZ_COMPUTE_PRIVILEGES  0x00000008u

#define AUTHZ_ACCESS_CHECK_NO_DEEP_COPY_SD 0x00000001u

/* AUTHZ_SID_OPERATION */
#define AUTHZ_SID_OPERATION_NONE        0u
#define AUTHZ_SID_OPERATION_REPLACE_ALL 1u
#define AUTHZ_SID_OPERATION_ADD         2u
#define AUTHZ_SID_OPERATION_DELETE      3u
#define AUTHZ_SID_OPERATION_REPLACE     4u

/* AUTHZ_CONTEXT_INFORMATION_CLASS */
#define AuthzContextInfoUserSid            1u
#define AuthzContextInfoGroupsSids         2u
#define AuthzContextInfoRestrictedSids     3u
#define AuthzContextInfoPrivileges         4u
#define AuthzContextInfoExpirationTime     5u
#define AuthzContextInfoIdentifier         10u
#define AuthzContextInfoDeviceSids         14u

/* ---- Win32/Authz structs (ILP32 layout) ---- */

typedef struct {
    DWORD LowPart;
    LONG  HighPart;
} LUID;

typedef struct {
    LUID  Luid;
    DWORD Attributes;
} LUID_AND_ATTRIBUTES;

typedef struct {
    DWORD SidPtr;
    DWORD Attributes;
} SID_AND_ATTRIBUTES;

typedef struct {
    ACCESS_MASK GenericRead;
    ACCESS_MASK GenericWrite;
    ACCESS_MASK GenericExecute;
    ACCESS_MASK GenericAll;
} GENERIC_MAPPING;

typedef struct {
    ACCESS_MASK DesiredAccess;
    DWORD       PrincipalSelfSid;
    DWORD       ObjectTypeList;
    DWORD       ObjectTypeListLength;
    DWORD       OptionalArguments;
} AUTHZ_ACCESS_REQUEST;

typedef struct {
    DWORD ResultListLength;
    DWORD GrantedAccessMask;
    DWORD SaclEvaluationResults;
    DWORD Error;
} AUTHZ_ACCESS_REPLY;

/* ---- Static pool capacities ---- */

#define AUTHZ_MAX_RMS             16u
#define AUTHZ_MAX_CONTEXTS        64u
#define AUTHZ_MAX_CACHED_RESULTS  32u
#define AUTHZ_MAX_GROUPS          64u
#define AUTHZ_MAX_RESTRICTED_SIDS 32u
#define AUTHZ_MAX_PRIVILEGES      32u
#define AUTHZ_MAX_RM_NAME_LEN     64u

#define AUTHZ_RM_HANDLE_BASE      0x41520001u
#define AUTHZ_CTX_HANDLE_BASE     0x41430001u
#define AUTHZ_CACHE_HANDLE_BASE   0x41480001u

#define AUTHZ_ARENA_SIZE          65536u

typedef struct {
    BYTE  used;
    DWORD flags;
    DWORD pfn_dyn_check;
    DWORD pfn_dyn_groups;
    DWORD pfn_free_groups;
    WCHAR name[AUTHZ_MAX_RM_NAME_LEN];
} AuthzRmSlot;

typedef struct {
    DWORD len;
    BYTE  data[SECURITY_MAX_SID_SIZE];
} StoredSid;

typedef struct {
    StoredSid sid;
    DWORD     attributes;
} StoredSidAttr;

typedef struct {
    LUID  luid;
    DWORD attributes;
} StoredPriv;

typedef struct {
    BYTE          used;
    DWORD         rm_handle;
    LONGLONG      expiration_time;
    LUID          identifier;
    StoredSid     user_sid;
    DWORD         group_count;
    StoredSidAttr groups[AUTHZ_MAX_GROUPS];
    DWORD         restricted_count;
    StoredSidAttr restricted[AUTHZ_MAX_RESTRICTED_SIDS];
    DWORD         device_count;
    StoredSidAttr devices[AUTHZ_MAX_GROUPS];
    DWORD         priv_count;
    StoredPriv    privs[AUTHZ_MAX_PRIVILEGES];
} AuthzCtxSlot;

typedef struct {
    BYTE  used;
    DWORD rm_handle;
    DWORD ctx_handle;
    DWORD sd_len;
    BYTE  sd_copy[4096];
} AuthzCacheSlot;

static AuthzRmSlot    g_rms[AUTHZ_MAX_RMS];
static AuthzCtxSlot   g_ctxs[AUTHZ_MAX_CONTEXTS];
static AuthzCacheSlot g_caches[AUTHZ_MAX_CACHED_RESULTS];
static DWORD          g_last_error = ERROR_SUCCESS;
static BYTE           g_arena[AUTHZ_ARENA_SIZE];
static DWORD          g_arena_pos = 0u;

/* ---- Internal freestanding helpers ---- */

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
        BYTE b = s[i];
        __asm__ volatile("" : "+r"(b));
        d[i] = b;
    }
}

INTERNAL void *memcpy(void *dst, const void *src, size_t n) {
    mem_copy(dst, src, n);
    return dst;
}

INTERNAL WORD read_u16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD read_u32(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL void write_u32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void write_i64(BYTE *p, LONGLONG v) {
    ULONGLONG u = (ULONGLONG)v;
    write_u32(p, (DWORD)(u & 0xFFFFFFFFu));
    write_u32(p + 4, (DWORD)((u >> 32) & 0xFFFFFFFFu));
}

INTERNAL void set_last_error(DWORD err) {
    g_last_error = err;
}

INTERNAL DWORD sid_length_unchecked(BYTE sub_count) {
    return 8u + 4u * (DWORD)sub_count;
}

INTERNAL BOOL sid_validate(const BYTE *sid_bytes, DWORD *out_len) {
    if (!sid_bytes) {
        return FALSE;
    }
    BYTE rev = sid_bytes[0];
    BYTE sub_count = sid_bytes[1];
    if (rev != SID_REVISION || sub_count > SID_MAX_SUB_AUTHORITIES) {
        return FALSE;
    }
    DWORD len = sid_length_unchecked(sub_count);
    if (out_len) {
        *out_len = len;
    }
    return TRUE;
}

INTERNAL BOOL sid_bytes_equal(const BYTE *a, const BYTE *b) {
    if (!a || !b) {
        return FALSE;
    }
    if (a[0] != b[0] || a[1] != b[1]) {
        return FALSE;
    }
    DWORD len = sid_length_unchecked(a[1]);
    for (DWORD i = 2; i < len; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

INTERNAL BOOL is_principal_self_sid(const BYTE *sid) {
    /* S-1-5-10: NT AUTHORITY\SELF */
    if (!sid || sid[0] != 1u || sid[1] != 1u) {
        return FALSE;
    }
    if (sid[2] != 0u || sid[3] != 0u || sid[4] != 0u ||
        sid[5] != 0u || sid[6] != 0u || sid[7] != 5u) {
        return FALSE;
    }
    return read_u32(sid + 8) == 10u;
}

INTERNAL BOOL luid_equal(LUID a, LUID b) {
    return a.LowPart == b.LowPart && a.HighPart == b.HighPart;
}

INTERNAL AuthzRmSlot *lookup_rm(DWORD handle) {
    if (handle < AUTHZ_RM_HANDLE_BASE) {
        return NULL;
    }
    DWORD idx = handle - AUTHZ_RM_HANDLE_BASE;
    if (idx >= AUTHZ_MAX_RMS || !g_rms[idx].used) {
        return NULL;
    }
    return &g_rms[idx];
}

INTERNAL AuthzCtxSlot *lookup_ctx(DWORD handle) {
    if (handle < AUTHZ_CTX_HANDLE_BASE) {
        return NULL;
    }
    DWORD idx = handle - AUTHZ_CTX_HANDLE_BASE;
    if (idx >= AUTHZ_MAX_CONTEXTS || !g_ctxs[idx].used) {
        return NULL;
    }
    return &g_ctxs[idx];
}

INTERNAL AuthzCacheSlot *lookup_cache(DWORD handle) {
    if (handle < AUTHZ_CACHE_HANDLE_BASE) {
        return NULL;
    }
    DWORD idx = handle - AUTHZ_CACHE_HANDLE_BASE;
    if (idx >= AUTHZ_MAX_CACHED_RESULTS || !g_caches[idx].used) {
        return NULL;
    }
    return &g_caches[idx];
}

INTERNAL BOOL alloc_ctx_slot(DWORD *out_idx, AuthzCtxSlot **out_slot) {
    for (DWORD i = 0; i < AUTHZ_MAX_CONTEXTS; i++) {
        if (!g_ctxs[i].used) {
            mem_zero(&g_ctxs[i], sizeof(g_ctxs[i]));
            g_ctxs[i].used = 1u;
            *out_idx = i;
            *out_slot = &g_ctxs[i];
            return TRUE;
        }
    }
    return FALSE;
}

INTERNAL BOOL copy_sid_into(StoredSid *dst, const BYTE *src) {
    DWORD len = 0u;
    if (!sid_validate(src, &len)) {
        return FALSE;
    }
    mem_zero(dst, sizeof(*dst));
    dst->len = len;
    mem_copy(dst->data, src, len);
    return TRUE;
}

INTERNAL void clone_ctx_data(AuthzCtxSlot *dst, const AuthzCtxSlot *src) {
    dst->rm_handle = src->rm_handle;
    dst->expiration_time = src->expiration_time;
    dst->identifier = src->identifier;
    dst->user_sid = src->user_sid;
    dst->group_count = src->group_count;
    for (DWORD i = 0; i < src->group_count; i++) {
        dst->groups[i] = src->groups[i];
    }
    dst->restricted_count = src->restricted_count;
    for (DWORD i = 0; i < src->restricted_count; i++) {
        dst->restricted[i] = src->restricted[i];
    }
    dst->device_count = src->device_count;
    for (DWORD i = 0; i < src->device_count; i++) {
        dst->devices[i] = src->devices[i];
    }
    dst->priv_count = src->priv_count;
    for (DWORD i = 0; i < src->priv_count; i++) {
        dst->privs[i] = src->privs[i];
    }
}

INTERNAL BOOL sid_list_add_or_replace(
    StoredSidAttr *list,
    DWORD *count,
    DWORD max_count,
    const BYTE *sid_bytes,
    DWORD attrs,
    BOOL allow_replace
) {
    StoredSid tmp;
    if (!copy_sid_into(&tmp, sid_bytes)) {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    for (DWORD i = 0; i < *count; i++) {
        if (sid_bytes_equal(list[i].sid.data, tmp.data)) {
            if (allow_replace) {
                list[i].attributes = attrs;
            }
            return TRUE;
        }
    }
    if (*count >= max_count) {
        set_last_error(ERROR_OUTOFMEMORY);
        return FALSE;
    }
    list[*count].sid = tmp;
    list[*count].attributes = attrs;
    (*count)++;
    return TRUE;
}

INTERNAL BOOL sid_list_delete(
    StoredSidAttr *list,
    DWORD *count,
    const BYTE *sid_bytes
) {
    if (!sid_validate(sid_bytes, NULL)) {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }
    for (DWORD i = 0; i < *count; i++) {
        if (sid_bytes_equal(list[i].sid.data, sid_bytes)) {
            for (DWORD j = i + 1; j < *count; j++) {
                list[j - 1] = list[j];
            }
            (*count)--;
            mem_zero(&list[*count], sizeof(list[0]));
            break;
        }
    }
    return TRUE;
}

INTERNAL BOOL ctx_has_privilege(const AuthzCtxSlot *ctx, DWORD low, LONG high) {
    LUID target;
    target.LowPart = low;
    target.HighPart = high;
    for (DWORD i = 0; i < ctx->priv_count; i++) {
        if (luid_equal(ctx->privs[i].luid, target) &&
            (ctx->privs[i].attributes & SE_PRIVILEGE_ENABLED) != 0u) {
            return TRUE;
        }
    }
    return FALSE;
}

/*
 * Check whether an ACE SID matches the context.
 *   - For allow ACEs, SE_GROUP_USE_FOR_DENY_ONLY groups do not match.
 *   - For deny ACEs, SE_GROUP_USE_FOR_DENY_ONLY groups do match.
 *   - For restricted-only pass, only ctx->restricted[] is checked.
 */
INTERNAL BOOL ctx_matches_sid(
    const AuthzCtxSlot *ctx,
    const BYTE *ace_sid,
    const BYTE *principal_self_sid,
    BOOL is_deny_ace,
    BOOL restricted_only
) {
    const BYTE *target = ace_sid;
    if (principal_self_sid && is_principal_self_sid(ace_sid)) {
        target = principal_self_sid;
    }

    if (restricted_only) {
        for (DWORD i = 0; i < ctx->restricted_count; i++) {
            DWORD attrs = ctx->restricted[i].attributes;
            if ((attrs & SE_GROUP_ENABLED) == 0u &&
                (attrs & SE_GROUP_USE_FOR_DENY_ONLY) == 0u) {
                continue;
            }
            if (!is_deny_ace && (attrs & SE_GROUP_USE_FOR_DENY_ONLY) != 0u) {
                continue;
            }
            if (sid_bytes_equal(ctx->restricted[i].sid.data, target)) {
                return TRUE;
            }
        }
        return FALSE;
    }

    if (ctx->user_sid.len > 0u && sid_bytes_equal(ctx->user_sid.data, target)) {
        return TRUE;
    }

    for (DWORD i = 0; i < ctx->group_count; i++) {
        DWORD attrs = ctx->groups[i].attributes;
        if (is_deny_ace) {
            if ((attrs & (SE_GROUP_ENABLED | SE_GROUP_USE_FOR_DENY_ONLY)) == 0u) {
                continue;
            }
        } else {
            if ((attrs & SE_GROUP_ENABLED) == 0u ||
                (attrs & SE_GROUP_USE_FOR_DENY_ONLY) != 0u) {
                continue;
            }
        }
        if (sid_bytes_equal(ctx->groups[i].sid.data, target)) {
            return TRUE;
        }
    }

    return FALSE;
}

INTERNAL BOOL ctx_is_owner(
    const AuthzCtxSlot *ctx,
    const BYTE *owner_sid,
    BOOL restricted_only
) {
    if (!owner_sid || !sid_validate(owner_sid, NULL)) {
        return FALSE;
    }
    return ctx_matches_sid(ctx, owner_sid, NULL, FALSE, restricted_only);
}

INTERNAL ACCESS_MASK map_generic_rights(
    ACCESS_MASK mask,
    const GENERIC_MAPPING *mapping
) {
    ACCESS_MASK out = mask;
    if (out & GENERIC_READ) {
        out &= ~GENERIC_READ;
        out |= mapping->GenericRead;
    }
    if (out & GENERIC_WRITE) {
        out &= ~GENERIC_WRITE;
        out |= mapping->GenericWrite;
    }
    if (out & GENERIC_EXECUTE) {
        out &= ~GENERIC_EXECUTE;
        out |= mapping->GenericExecute;
    }
    if (out & GENERIC_ALL) {
        out &= ~GENERIC_ALL;
        out |= mapping->GenericAll;
    }
    return out;
}

INTERNAL BOOL parse_sd(
    const BYTE *sd,
    WORD *out_control,
    const BYTE **out_owner,
    const BYTE **out_dacl
) {
    if (!sd) {
        return FALSE;
    }
    if (sd[0] != SECURITY_DESCRIPTOR_REVISION) {
        return FALSE;
    }
    WORD control = read_u16(sd + 2);
    DWORD owner_val = read_u32(sd + 4);
    DWORD dacl_val = read_u32(sd + 16);

    const BYTE *owner_ptr = NULL;
    const BYTE *dacl_ptr = NULL;

    if (control & SE_SELF_RELATIVE) {
        if (owner_val != 0u) {
            if (owner_val < SECURITY_DESCRIPTOR_MIN_LEN) {
                return FALSE;
            }
            owner_ptr = sd + owner_val;
        }
        if ((control & SE_DACL_PRESENT) && dacl_val != 0u) {
            if (dacl_val < SECURITY_DESCRIPTOR_MIN_LEN) {
                return FALSE;
            }
            dacl_ptr = sd + dacl_val;
        }
    } else {
        owner_ptr = (const BYTE *)(uintptr_t)owner_val;
        if (control & SE_DACL_PRESENT) {
            dacl_ptr = (const BYTE *)(uintptr_t)dacl_val;
        }
    }

    if (owner_ptr && !sid_validate(owner_ptr, NULL)) {
        return FALSE;
    }
    if (dacl_ptr) {
        BYTE acl_rev = dacl_ptr[0];
        WORD acl_size = read_u16(dacl_ptr + 2);
        if ((acl_rev != ACL_REVISION && acl_rev != ACL_REVISION_DS) ||
            acl_size < ACL_HEADER_SIZE) {
            return FALSE;
        }
    }

    *out_control = control;
    *out_owner = owner_ptr;
    *out_dacl = dacl_ptr;
    return TRUE;
}

INTERNAL BOOL eval_dacl_for_context(
    const AuthzCtxSlot *ctx,
    WORD control,
    const BYTE *owner_sid,
    const BYTE *dacl,
    const BYTE *principal_self_sid,
    const GENERIC_MAPPING *mapping,
    ACCESS_MASK desired_mapped,
    BOOL max_allowed,
    BOOL restricted_only,
    ACCESS_MASK *out_granted
) {
    /*
     * NULL DACL (either SE_DACL_PRESENT clear or DACL pointer NULL) grants
     * all requested access.
     */
    if ((control & SE_DACL_PRESENT) == 0u || dacl == NULL) {
        if (max_allowed) {
            *out_granted = mapping->GenericAll | STANDARD_RIGHTS_ALL;
        } else {
            *out_granted = desired_mapped & ~MAXIMUM_ALLOWED;
        }
        return TRUE;
    }

    WORD acl_size = read_u16(dacl + 2);
    WORD ace_count = read_u16(dacl + 4);
    ACCESS_MASK denied = 0u;
    ACCESS_MASK allowed = 0u;

    /*
     * Two-pass evaluation enforces strict deny-before-allow even when a
     * caller passes a non-canonical DACL with allow ACEs ahead of deny ACEs.
     */
    for (int pass = 0; pass < 2; pass++) {
        BOOL deny_pass = (pass == 0);
        DWORD offset = ACL_HEADER_SIZE;
        for (WORD i = 0; i < ace_count; i++) {
            if (offset + ACE_HEADER_SIZE > acl_size) {
                return FALSE;
            }
            const BYTE *ace = dacl + offset;
            BYTE ace_type = ace[0];
            BYTE ace_flags = ace[1];
            WORD ace_size = read_u16(ace + 2);
            if (ace_size < ACE_HEADER_SIZE || offset + ace_size > acl_size) {
                return FALSE;
            }
            offset += ace_size;

            if (ace_flags & INHERIT_ONLY_ACE) {
                continue;
            }

            BOOL is_deny = FALSE;
            BOOL is_allow = FALSE;
            DWORD sid_offset = 0u;

            if (ace_type == ACCESS_DENIED_ACE_TYPE) {
                is_deny = TRUE;
                sid_offset = 8u;
            } else if (ace_type == ACCESS_ALLOWED_ACE_TYPE) {
                is_allow = TRUE;
                sid_offset = 8u;
            } else if (ace_type == ACCESS_DENIED_OBJECT_ACE_TYPE) {
                is_deny = TRUE;
                if (ace_size < 12u) {
                    return FALSE;
                }
                DWORD obj_flags = read_u32(ace + 8);
                sid_offset = 12u;
                if (obj_flags & ACE_OBJECT_TYPE_PRESENT) {
                    sid_offset += 16u;
                }
                if (obj_flags & ACE_INHERITED_OBJECT_TYPE_PRESENT) {
                    sid_offset += 16u;
                }
            } else if (ace_type == ACCESS_ALLOWED_OBJECT_ACE_TYPE) {
                is_allow = TRUE;
                if (ace_size < 12u) {
                    return FALSE;
                }
                DWORD obj_flags = read_u32(ace + 8);
                sid_offset = 12u;
                if (obj_flags & ACE_OBJECT_TYPE_PRESENT) {
                    sid_offset += 16u;
                }
                if (obj_flags & ACE_INHERITED_OBJECT_TYPE_PRESENT) {
                    sid_offset += 16u;
                }
            } else {
                continue;
            }

            if (deny_pass != is_deny) {
                continue;
            }
            if (!is_deny && !is_allow) {
                continue;
            }
            if (sid_offset + 8u > ace_size) {
                return FALSE;
            }
            const BYTE *ace_sid = ace + sid_offset;
            DWORD ace_sid_len = 0u;
            if (!sid_validate(ace_sid, &ace_sid_len) ||
                sid_offset + ace_sid_len > ace_size) {
                return FALSE;
            }

            ACCESS_MASK ace_mask = map_generic_rights(read_u32(ace + 4), mapping);
            if (!ctx_matches_sid(ctx, ace_sid, principal_self_sid, is_deny, restricted_only)) {
                continue;
            }

            if (is_deny) {
                denied |= ace_mask;
            } else {
                allowed |= (ace_mask & ~denied);
            }
        }
    }

    /* Owner always holds implicit READ_CONTROL | WRITE_DAC. */
    if (ctx_is_owner(ctx, owner_sid, restricted_only)) {
        allowed |= (READ_CONTROL | WRITE_DAC);
    }

    if (max_allowed) {
        *out_granted = allowed;
    } else {
        ACCESS_MASK req = desired_mapped & ~MAXIMUM_ALLOWED;
        *out_granted = allowed & req;
    }
    return TRUE;
}

/* ---- Utility / arena exports for standalone wasm32 callers ---- */

WASM_EXPORT DWORD authz_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void authz_reset_all(void) {
    mem_zero(g_rms, sizeof(g_rms));
    mem_zero(g_ctxs, sizeof(g_ctxs));
    mem_zero(g_caches, sizeof(g_caches));
    g_last_error = ERROR_SUCCESS;
    g_arena_pos = 0u;
}

WASM_EXPORT DWORD authz_alloc(DWORD size) {
    DWORD aligned = (size + 7u) & ~7u;
    if (aligned == 0u || aligned > AUTHZ_ARENA_SIZE ||
        g_arena_pos > AUTHZ_ARENA_SIZE - aligned) {
        return 0u;
    }
    DWORD addr = (DWORD)(uintptr_t)&g_arena[g_arena_pos];
    mem_zero(&g_arena[g_arena_pos], aligned);
    g_arena_pos += aligned;
    return addr;
}

WASM_EXPORT void authz_arena_reset(void) {
    g_arena_pos = 0u;
}

/* ---- Standard Win32 / Authz exports ---- */

WASM_EXPORT void MapGenericMask(
    DWORD *AccessMask,
    const GENERIC_MAPPING *GenericMapping
) {
    if (!AccessMask || !GenericMapping) {
        return;
    }
    *AccessMask = map_generic_rights(*AccessMask, GenericMapping);
}

WASM_EXPORT BOOL AuthzInitializeResourceManager(
    DWORD Flags,
    DWORD pfnDynamicAccessCheck,
    DWORD pfnComputeDynamicGroups,
    DWORD pfnFreeDynamicGroups,
    LPCWSTR szResourceManagerName,
    DWORD *phAuthzResourceManager
) {
    if (!phAuthzResourceManager) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *phAuthzResourceManager = 0u;
    if ((Flags & ~AUTHZ_RM_KNOWN_FLAGS) != 0u) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    for (DWORD i = 0; i < AUTHZ_MAX_RMS; i++) {
        if (!g_rms[i].used) {
            mem_zero(&g_rms[i], sizeof(g_rms[i]));
            g_rms[i].used = 1u;
            g_rms[i].flags = Flags;
            g_rms[i].pfn_dyn_check = pfnDynamicAccessCheck;
            g_rms[i].pfn_dyn_groups = pfnComputeDynamicGroups;
            g_rms[i].pfn_free_groups = pfnFreeDynamicGroups;
            if (szResourceManagerName) {
                for (DWORD k = 0; k + 1u < AUTHZ_MAX_RM_NAME_LEN; k++) {
                    WCHAR ch = szResourceManagerName[k];
                    g_rms[i].name[k] = ch;
                    if (ch == 0u) {
                        break;
                    }
                }
            }
            *phAuthzResourceManager = AUTHZ_RM_HANDLE_BASE + i;
            set_last_error(ERROR_SUCCESS);
            return TRUE;
        }
    }

    set_last_error(ERROR_OUTOFMEMORY);
    return FALSE;
}

WASM_EXPORT BOOL AuthzFreeResourceManager(DWORD hAuthzResourceManager) {
    AuthzRmSlot *rm = lookup_rm(hAuthzResourceManager);
    if (!rm) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    mem_zero(rm, sizeof(*rm));
    set_last_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AuthzInitializeContextFromSid(
    DWORD Flags,
    const BYTE *UserSid,
    DWORD hAuthzResourceManager,
    const LONGLONG *pExpirationTime,
    DWORD IdentifierLow,
    LONG IdentifierHigh,
    DWORD DynamicGroupArgs,
    DWORD *phAuthzClientContext
) {
    (void)DynamicGroupArgs;
    if (!phAuthzClientContext || !UserSid) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *phAuthzClientContext = 0u;

    if (!lookup_rm(hAuthzResourceManager)) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    DWORD allowed_flags = AUTHZ_SKIP_TOKEN_GROUPS |
                          AUTHZ_REQUIRE_S4U_LOGON |
                          AUTHZ_COMPUTE_PRIVILEGES;
    if ((Flags & ~allowed_flags) != 0u) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    DWORD ctx_idx = 0u;
    AuthzCtxSlot *ctx = NULL;
    if (!alloc_ctx_slot(&ctx_idx, &ctx)) {
        set_last_error(ERROR_OUTOFMEMORY);
        return FALSE;
    }

    if (!copy_sid_into(&ctx->user_sid, UserSid)) {
        mem_zero(ctx, sizeof(*ctx));
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }

    ctx->rm_handle = hAuthzResourceManager;
    ctx->expiration_time = pExpirationTime ? *pExpirationTime : 0;
    ctx->identifier.LowPart = IdentifierLow;
    ctx->identifier.HighPart = IdentifierHigh;

    *phAuthzClientContext = AUTHZ_CTX_HANDLE_BASE + ctx_idx;
    set_last_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AuthzInitializeContextFromAuthzContext(
    DWORD Flags,
    DWORD hAuthzClientContext,
    const LONGLONG *pExpirationTime,
    DWORD IdentifierLow,
    LONG IdentifierHigh,
    DWORD DynamicGroupArgs,
    DWORD *phNewAuthzClientContext
) {
    (void)Flags;
    (void)DynamicGroupArgs;
    if (!phNewAuthzClientContext) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *phNewAuthzClientContext = 0u;

    const AuthzCtxSlot *src = lookup_ctx(hAuthzClientContext);
    if (!src) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }

    DWORD new_idx = 0u;
    AuthzCtxSlot *dst = NULL;
    if (!alloc_ctx_slot(&new_idx, &dst)) {
        set_last_error(ERROR_OUTOFMEMORY);
        return FALSE;
    }

    clone_ctx_data(dst, src);
    if (pExpirationTime) {
        dst->expiration_time = *pExpirationTime;
    }
    dst->identifier.LowPart = IdentifierLow;
    dst->identifier.HighPart = IdentifierHigh;

    *phNewAuthzClientContext = AUTHZ_CTX_HANDLE_BASE + new_idx;
    set_last_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AuthzAddSidsToContext(
    DWORD hAuthzClientContext,
    const SID_AND_ATTRIBUTES *Sids,
    DWORD SidCount,
    const SID_AND_ATTRIBUTES *RestrictedSids,
    DWORD RestrictedSidCount,
    DWORD *phNewAuthzClientContext
) {
    if (!phNewAuthzClientContext) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    *phNewAuthzClientContext = 0u;

    if ((SidCount > 0u && !Sids) || (RestrictedSidCount > 0u && !RestrictedSids)) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    const AuthzCtxSlot *src = lookup_ctx(hAuthzClientContext);
    if (!src) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }

    DWORD new_idx = 0u;
    AuthzCtxSlot *dst = NULL;
    if (!alloc_ctx_slot(&new_idx, &dst)) {
        set_last_error(ERROR_OUTOFMEMORY);
        return FALSE;
    }

    clone_ctx_data(dst, src);

    for (DWORD i = 0; i < SidCount; i++) {
        const BYTE *sid_ptr = (const BYTE *)(uintptr_t)Sids[i].SidPtr;
        if (!sid_list_add_or_replace(
                dst->groups,
                &dst->group_count,
                AUTHZ_MAX_GROUPS,
                sid_ptr,
                Sids[i].Attributes,
                TRUE)) {
            mem_zero(dst, sizeof(*dst));
            return FALSE;
        }
    }

    for (DWORD i = 0; i < RestrictedSidCount; i++) {
        const BYTE *sid_ptr = (const BYTE *)(uintptr_t)RestrictedSids[i].SidPtr;
        if (!sid_list_add_or_replace(
                dst->restricted,
                &dst->restricted_count,
                AUTHZ_MAX_RESTRICTED_SIDS,
                sid_ptr,
                RestrictedSids[i].Attributes,
                TRUE)) {
            mem_zero(dst, sizeof(*dst));
            return FALSE;
        }
    }

    *phNewAuthzClientContext = AUTHZ_CTX_HANDLE_BASE + new_idx;
    set_last_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AuthzModifySids(
    DWORD hAuthzClientContext,
    DWORD SidClass,
    const DWORD *pSidOperations,
    const BYTE *pSids
) {
    AuthzCtxSlot *ctx = lookup_ctx(hAuthzClientContext);
    if (!ctx) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (!pSidOperations || !pSids) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    StoredSidAttr *list = NULL;
    DWORD *count = NULL;
    DWORD max_count = 0u;

    if (SidClass == AuthzContextInfoGroupsSids) {
        list = ctx->groups;
        count = &ctx->group_count;
        max_count = AUTHZ_MAX_GROUPS;
    } else if (SidClass == AuthzContextInfoRestrictedSids) {
        list = ctx->restricted;
        count = &ctx->restricted_count;
        max_count = AUTHZ_MAX_RESTRICTED_SIDS;
    } else if (SidClass == AuthzContextInfoDeviceSids) {
        list = ctx->devices;
        count = &ctx->device_count;
        max_count = AUTHZ_MAX_GROUPS;
    } else {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    DWORD group_count = read_u32(pSids);
    const BYTE *entries = pSids + 4;

    if (group_count > max_count) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    for (DWORD i = 0; i < group_count; i++) {
        if (pSidOperations[i] == AUTHZ_SID_OPERATION_REPLACE_ALL) {
            *count = 0u;
            mem_zero(list, sizeof(StoredSidAttr) * max_count);
            for (DWORD j = 0; j < group_count; j++) {
                const BYTE *sid_ptr = (const BYTE *)(uintptr_t)read_u32(entries + j * 8u);
                DWORD attrs = read_u32(entries + j * 8u + 4u);
                if (!sid_list_add_or_replace(list, count, max_count, sid_ptr, attrs, TRUE)) {
                    return FALSE;
                }
            }
            set_last_error(ERROR_SUCCESS);
            return TRUE;
        }
    }

    for (DWORD i = 0; i < group_count; i++) {
        DWORD op = pSidOperations[i];
        const BYTE *sid_ptr = (const BYTE *)(uintptr_t)read_u32(entries + i * 8u);
        DWORD attrs = read_u32(entries + i * 8u + 4u);

        if (op == AUTHZ_SID_OPERATION_NONE) {
            continue;
        } else if (op == AUTHZ_SID_OPERATION_ADD) {
            if (!sid_list_add_or_replace(list, count, max_count, sid_ptr, attrs, FALSE)) {
                return FALSE;
            }
        } else if (op == AUTHZ_SID_OPERATION_REPLACE) {
            if (!sid_list_add_or_replace(list, count, max_count, sid_ptr, attrs, TRUE)) {
                return FALSE;
            }
        } else if (op == AUTHZ_SID_OPERATION_DELETE) {
            if (!sid_list_delete(list, count, sid_ptr)) {
                return FALSE;
            }
        } else {
            set_last_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
    }

    set_last_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AuthzModifyPrivileges(
    DWORD hAuthzClientContext,
    DWORD Operation,
    const DWORD *pPrivilegeOperations,
    const BYTE *pPrivileges
) {
    (void)Operation;
    AuthzCtxSlot *ctx = lookup_ctx(hAuthzClientContext);
    if (!ctx) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (!pPrivilegeOperations || !pPrivileges) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    DWORD priv_count = read_u32(pPrivileges);
    const BYTE *entries = pPrivileges + 4;
    if (priv_count > AUTHZ_MAX_PRIVILEGES) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    for (DWORD i = 0; i < priv_count; i++) {
        if (pPrivilegeOperations[i] == AUTHZ_SID_OPERATION_REPLACE_ALL) {
            ctx->priv_count = 0u;
            mem_zero(ctx->privs, sizeof(ctx->privs));
            for (DWORD j = 0; j < priv_count; j++) {
                LUID luid;
                luid.LowPart = read_u32(entries + j * 12u);
                luid.HighPart = (LONG)read_u32(entries + j * 12u + 4u);
                DWORD attrs = read_u32(entries + j * 12u + 8u);
                ctx->privs[ctx->priv_count].luid = luid;
                ctx->privs[ctx->priv_count].attributes = attrs;
                ctx->priv_count++;
            }
            set_last_error(ERROR_SUCCESS);
            return TRUE;
        }
    }

    for (DWORD i = 0; i < priv_count; i++) {
        DWORD op = pPrivilegeOperations[i];
        LUID luid;
        luid.LowPart = read_u32(entries + i * 12u);
        luid.HighPart = (LONG)read_u32(entries + i * 12u + 4u);
        DWORD attrs = read_u32(entries + i * 12u + 8u);

        if (op == AUTHZ_SID_OPERATION_NONE) {
            continue;
        } else if (op == AUTHZ_SID_OPERATION_ADD || op == AUTHZ_SID_OPERATION_REPLACE) {
            BOOL found = FALSE;
            for (DWORD k = 0; k < ctx->priv_count; k++) {
                if (luid_equal(ctx->privs[k].luid, luid)) {
                    if (op == AUTHZ_SID_OPERATION_REPLACE) {
                        ctx->privs[k].attributes = attrs;
                    }
                    found = TRUE;
                    break;
                }
            }
            if (!found) {
                if (ctx->priv_count >= AUTHZ_MAX_PRIVILEGES) {
                    set_last_error(ERROR_OUTOFMEMORY);
                    return FALSE;
                }
                ctx->privs[ctx->priv_count].luid = luid;
                ctx->privs[ctx->priv_count].attributes = attrs;
                ctx->priv_count++;
            }
        } else if (op == AUTHZ_SID_OPERATION_DELETE) {
            for (DWORD k = 0; k < ctx->priv_count; k++) {
                if (luid_equal(ctx->privs[k].luid, luid)) {
                    for (DWORD m = k + 1; m < ctx->priv_count; m++) {
                        ctx->privs[m - 1] = ctx->privs[m];
                    }
                    ctx->priv_count--;
                    break;
                }
            }
        } else {
            set_last_error(ERROR_INVALID_PARAMETER);
            return FALSE;
        }
    }

    set_last_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AuthzGetInformationFromContext(
    DWORD hAuthzClientContext,
    DWORD InfoClass,
    DWORD BufferSize,
    DWORD *pSizeRequired,
    BYTE *Buffer
) {
    const AuthzCtxSlot *ctx = lookup_ctx(hAuthzClientContext);
    if (!ctx) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (!pSizeRequired) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    if (InfoClass == AuthzContextInfoUserSid) {
        DWORD needed = 8u + ctx->user_sid.len;
        *pSizeRequired = needed;
        if (!Buffer || BufferSize < needed) {
            set_last_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        BYTE *sid_dst = Buffer + 8;
        write_u32(Buffer, (DWORD)(uintptr_t)sid_dst);
        write_u32(Buffer + 4, 0u);
        mem_copy(sid_dst, ctx->user_sid.data, ctx->user_sid.len);
        set_last_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (InfoClass == AuthzContextInfoGroupsSids ||
        InfoClass == AuthzContextInfoRestrictedSids ||
        InfoClass == AuthzContextInfoDeviceSids) {
        const StoredSidAttr *list = ctx->groups;
        DWORD count = ctx->group_count;
        if (InfoClass == AuthzContextInfoRestrictedSids) {
            list = ctx->restricted;
            count = ctx->restricted_count;
        } else if (InfoClass == AuthzContextInfoDeviceSids) {
            list = ctx->devices;
            count = ctx->device_count;
        }
        DWORD header_size = 4u + count * 8u;
        DWORD total = header_size;
        for (DWORD i = 0; i < count; i++) {
            total += list[i].sid.len;
        }
        *pSizeRequired = total;
        if (!Buffer || BufferSize < total) {
            set_last_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        write_u32(Buffer, count);
        DWORD sid_cursor = header_size;
        for (DWORD i = 0; i < count; i++) {
            BYTE *sid_dst = Buffer + sid_cursor;
            write_u32(Buffer + 4u + i * 8u, (DWORD)(uintptr_t)sid_dst);
            write_u32(Buffer + 4u + i * 8u + 4u, list[i].attributes);
            mem_copy(sid_dst, list[i].sid.data, list[i].sid.len);
            sid_cursor += list[i].sid.len;
        }
        set_last_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (InfoClass == AuthzContextInfoPrivileges) {
        DWORD total = 4u + ctx->priv_count * 12u;
        *pSizeRequired = total;
        if (!Buffer || BufferSize < total) {
            set_last_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        write_u32(Buffer, ctx->priv_count);
        for (DWORD i = 0; i < ctx->priv_count; i++) {
            DWORD off = 4u + i * 12u;
            write_u32(Buffer + off, ctx->privs[i].luid.LowPart);
            write_u32(Buffer + off + 4u, (DWORD)ctx->privs[i].luid.HighPart);
            write_u32(Buffer + off + 8u, ctx->privs[i].attributes);
        }
        set_last_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (InfoClass == AuthzContextInfoExpirationTime) {
        *pSizeRequired = 8u;
        if (!Buffer || BufferSize < 8u) {
            set_last_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        write_i64(Buffer, ctx->expiration_time);
        set_last_error(ERROR_SUCCESS);
        return TRUE;
    }

    if (InfoClass == AuthzContextInfoIdentifier) {
        *pSizeRequired = 8u;
        if (!Buffer || BufferSize < 8u) {
            set_last_error(ERROR_INSUFFICIENT_BUFFER);
            return FALSE;
        }
        write_u32(Buffer, ctx->identifier.LowPart);
        write_u32(Buffer + 4u, (DWORD)ctx->identifier.HighPart);
        set_last_error(ERROR_SUCCESS);
        return TRUE;
    }

    set_last_error(ERROR_INVALID_PARAMETER);
    return FALSE;
}

WASM_EXPORT BOOL AuthzFreeContext(DWORD hAuthzClientContext) {
    AuthzCtxSlot *ctx = lookup_ctx(hAuthzClientContext);
    if (!ctx) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    mem_zero(ctx, sizeof(*ctx));
    set_last_error(ERROR_SUCCESS);
    return TRUE;
}

INTERNAL BOOL run_access_check(
    DWORD hAuthzClientContext,
    const AUTHZ_ACCESS_REQUEST *pRequest,
    const BYTE *pSecurityDescriptor,
    const GENERIC_MAPPING *mapping,
    AUTHZ_ACCESS_REPLY *pReply,
    DWORD *phAccessCheckResults
) {
    const AuthzCtxSlot *ctx = lookup_ctx(hAuthzClientContext);
    if (!ctx) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    if (!pRequest || !pSecurityDescriptor || !pReply) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }
    if (pReply->ResultListLength == 0u ||
        pReply->GrantedAccessMask == 0u ||
        pReply->Error == 0u) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    WORD control = 0u;
    const BYTE *owner_sid = NULL;
    const BYTE *dacl = NULL;
    if (!parse_sd(pSecurityDescriptor, &control, &owner_sid, &dacl)) {
        set_last_error(ERROR_INVALID_SECURITY_DESCR);
        return FALSE;
    }

    const BYTE *principal_self_sid =
        (const BYTE *)(uintptr_t)pRequest->PrincipalSelfSid;
    if (principal_self_sid && !sid_validate(principal_self_sid, NULL)) {
        set_last_error(ERROR_INVALID_SID);
        return FALSE;
    }

    ACCESS_MASK *out_masks = (ACCESS_MASK *)(uintptr_t)pReply->GrantedAccessMask;
    DWORD *out_errors = (DWORD *)(uintptr_t)pReply->Error;
    DWORD *out_sacl = (DWORD *)(uintptr_t)pReply->SaclEvaluationResults;

    for (DWORD i = 0; i < pReply->ResultListLength; i++) {
        out_masks[i] = 0u;
        out_errors[i] = ERROR_ACCESS_DENIED;
        if (out_sacl) {
            out_sacl[i] = 0u;
        }
    }

    ACCESS_MASK desired_mapped = map_generic_rights(pRequest->DesiredAccess, mapping);
    BOOL max_allowed = (desired_mapped & MAXIMUM_ALLOWED) != 0u;
    ACCESS_MASK requested = desired_mapped & ~MAXIMUM_ALLOWED;

    /* ACCESS_SYSTEM_SECURITY requires enabled SeSecurityPrivilege. */
    if ((requested & ACCESS_SYSTEM_SECURITY) != 0u &&
        !ctx_has_privilege(ctx, SE_SECURITY_PRIVILEGE_LOW, SE_SECURITY_PRIVILEGE_HIGH)) {
        out_masks[0] = 0u;
        out_errors[0] = ERROR_PRIVILEGE_NOT_HELD;
        set_last_error(ERROR_SUCCESS);
        return TRUE;
    }

    ACCESS_MASK granted_normal = 0u;
    if (!eval_dacl_for_context(
            ctx,
            control,
            owner_sid,
            dacl,
            principal_self_sid,
            mapping,
            desired_mapped,
            max_allowed,
            FALSE,
            &granted_normal)) {
        set_last_error(ERROR_INVALID_ACL);
        return FALSE;
    }

    ACCESS_MASK granted = granted_normal;
    if (ctx->restricted_count > 0u) {
        ACCESS_MASK granted_restricted = 0u;
        if (!eval_dacl_for_context(
                ctx,
                control,
                owner_sid,
                dacl,
                principal_self_sid,
                mapping,
                desired_mapped,
                max_allowed,
                TRUE,
                &granted_restricted)) {
            set_last_error(ERROR_INVALID_ACL);
            return FALSE;
        }
        granted &= granted_restricted;
    }

    /* Special case: SeTakeOwnershipPrivilege grants WRITE_OWNER. */
    if (ctx_has_privilege(ctx, SE_TAKE_OWNERSHIP_PRIVILEGE_LOW, SE_TAKE_OWNERSHIP_PRIVILEGE_HIGH)) {
        if (max_allowed) {
            granted |= WRITE_OWNER;
        } else if (requested & WRITE_OWNER) {
            granted |= WRITE_OWNER;
        }
    }

    if (max_allowed) {
        if (requested != 0u && (granted & requested) != requested) {
            out_masks[0] = 0u;
            out_errors[0] = ERROR_ACCESS_DENIED;
        } else if (granted != 0u) {
            out_masks[0] = granted;
            out_errors[0] = ERROR_SUCCESS;
        } else {
            out_masks[0] = 0u;
            out_errors[0] = ERROR_ACCESS_DENIED;
        }
    } else if (requested == 0u) {
        out_masks[0] = 0u;
        out_errors[0] = ERROR_SUCCESS;
    } else if ((granted & requested) == requested) {
        out_masks[0] = requested;
        out_errors[0] = ERROR_SUCCESS;
    } else {
        out_masks[0] = 0u;
        out_errors[0] = ERROR_ACCESS_DENIED;
    }

    if (phAccessCheckResults) {
        *phAccessCheckResults = 0u;
        for (DWORD i = 0; i < AUTHZ_MAX_CACHED_RESULTS; i++) {
            if (!g_caches[i].used) {
                g_caches[i].used = 1u;
                g_caches[i].rm_handle = ctx->rm_handle;
                g_caches[i].ctx_handle = hAuthzClientContext;
                g_caches[i].sd_len = 0u;
                if (control & SE_SELF_RELATIVE) {
                    DWORD max_end = SECURITY_DESCRIPTOR_MIN_LEN;
                    if (owner_sid) {
                        DWORD o_off = (DWORD)(owner_sid - pSecurityDescriptor);
                        DWORD o_len = sid_length_unchecked(owner_sid[1]);
                        if (o_off + o_len > max_end) {
                            max_end = o_off + o_len;
                        }
                    }
                    if (dacl) {
                        DWORD d_off = (DWORD)(dacl - pSecurityDescriptor);
                        DWORD d_len = read_u16(dacl + 2);
                        if (d_off + d_len > max_end) {
                            max_end = d_off + d_len;
                        }
                    }
                    if (max_end <= sizeof(g_caches[i].sd_copy)) {
                        mem_copy(g_caches[i].sd_copy, pSecurityDescriptor, max_end);
                        g_caches[i].sd_len = max_end;
                    }
                }
                *phAccessCheckResults = AUTHZ_CACHE_HANDLE_BASE + i;
                break;
            }
        }
    }

    set_last_error(ERROR_SUCCESS);
    return TRUE;
}

WASM_EXPORT BOOL AuthzAccessCheck(
    DWORD Flags,
    DWORD hAuthzClientContext,
    const AUTHZ_ACCESS_REQUEST *pRequest,
    DWORD hAuditEvent,
    const BYTE *pSecurityDescriptor,
    const DWORD *OptionalSecurityDescriptorArray,
    DWORD OptionalSecurityDescriptorCount,
    AUTHZ_ACCESS_REPLY *pReply,
    DWORD *phAccessCheckResults
) {
    (void)hAuditEvent;
    (void)OptionalSecurityDescriptorArray;
    (void)OptionalSecurityDescriptorCount;
    if ((Flags & ~AUTHZ_ACCESS_CHECK_NO_DEEP_COPY_SD) != 0u) {
        set_last_error(ERROR_INVALID_PARAMETER);
        return FALSE;
    }

    GENERIC_MAPPING def_mapping;
    def_mapping.GenericRead = DEFAULT_GENERIC_READ;
    def_mapping.GenericWrite = DEFAULT_GENERIC_WRITE;
    def_mapping.GenericExecute = DEFAULT_GENERIC_EXECUTE;
    def_mapping.GenericAll = DEFAULT_GENERIC_ALL;

    return run_access_check(
        hAuthzClientContext,
        pRequest,
        pSecurityDescriptor,
        &def_mapping,
        pReply,
        phAccessCheckResults
    );
}

WASM_EXPORT BOOL AuthzCachedAccessCheck(
    DWORD Flags,
    DWORD AuthzHandle,
    const AUTHZ_ACCESS_REQUEST *pRequest,
    DWORD hAuditEvent,
    AUTHZ_ACCESS_REPLY *pReply
) {
    (void)Flags;
    (void)hAuditEvent;
    AuthzCacheSlot *slot = lookup_cache(AuthzHandle);
    if (!slot || slot->sd_len == 0u || !lookup_ctx(slot->ctx_handle)) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    GENERIC_MAPPING def_mapping;
    def_mapping.GenericRead = DEFAULT_GENERIC_READ;
    def_mapping.GenericWrite = DEFAULT_GENERIC_WRITE;
    def_mapping.GenericExecute = DEFAULT_GENERIC_EXECUTE;
    def_mapping.GenericAll = DEFAULT_GENERIC_ALL;

    return run_access_check(
        slot->ctx_handle,
        pRequest,
        slot->sd_copy,
        &def_mapping,
        pReply,
        NULL
    );
}

WASM_EXPORT BOOL AuthzFreeHandle(DWORD AuthzHandle) {
    AuthzCacheSlot *slot = lookup_cache(AuthzHandle);
    if (!slot) {
        set_last_error(ERROR_INVALID_HANDLE);
        return FALSE;
    }
    mem_zero(slot, sizeof(*slot));
    set_last_error(ERROR_SUCCESS);
    return TRUE;
}
