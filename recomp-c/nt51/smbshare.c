/*
 * Standalone freestanding C->WASM port of the NT 5.1 Cluster File Share
 * Resource DLL (smbshare).
 *
 * Source references under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/resdll/smbshare/:
 *   - smbshare.c: SHARE_PARAMS, SHARE_RESOURCE, SmbShareResourcePrivateProperties,
 *     SmbpValidateShareName, SmbShareValidatePrivateResProperties,
 *     SmbpSetCacheFlags, SmbpHandleDfsRoot, SmbpIsDfsRoot,
 *     SmbpPrepareOnlineDfsRoot, SmbpCreateDfsRoot, SmbpDeleteDfsRoot,
 *     SmbpResetDfs, SmbShareOpen, SmbShareOnline, SmbShareOffline,
 *     SmbShareTerminate, SmbShareClose, SmbShareLooksAlive, SmbShareIsAlive,
 *     SmbShareCheckIsAlive, SmbShareDoTerminate.
 *   - dfsmetaloc.c: DFS_REGISTRY_CHILD_NAME_SIZE_MAX, OldRegistryString,
 *     NewRegistryString, DfsOldStandaloneChild, DfsRootShareValueName,
 *     CheckForShareNameMatch, DfsGetMatchingChild,
 *     DfsCheckNewStandaloneRoots, DfsCheckOldStandaloneRoot,
 *     GetDfsRootMetadataLocation.
 *   - dumpsd.c: SmbGetSidTypeDesc, SmbExamineMask, SmbExamineACL,
 *     SmbExamineSD, STANDARD_RIGHTS_ALL_THE_BITS, GENERIC_RIGHTS_ALL_THE_BITS.
 *
 * Public header constants cited from NT 5.1 SDK:
 *   - lmcons.h: NNLEN = 80
 *   - lmshare.h: CSC_MASK = 0x30, CSC_CACHE_MANUAL_REINT = 0x00,
 *     CSC_CACHE_AUTO_REINT = 0x10, CSC_CACHE_VDO = 0x20, CSC_CACHE_NONE = 0x30
 *   - lmdfs.h: DFS_VOLUME_STATE_OK = 1, DFS_VOLUME_STATE_RESYNCHRONIZE = 0x10,
 *     DFS_VOLUME_STATE_STANDBY = 0x20
 *   - validc.h: DOT_AND_SPACE_STR = ". ",
 *     ILLEGAL_NAME_CHARS_STR = "\"/\\[]:|<>+=;,?" + control chars (0x01..0x1F)
 *   - clusapi.h: CLUSTER_RESOURCE_STATE enum values
 *   - winerror.h: ERROR_CLUSTER_NODE_ALREADY_HAS_DFS_ROOT = 5088
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* lmcons.h */
#define NNLEN 80u
#define MAX_PATH_LEN 260u
#define MAX_COMPUTERNAME_LEN 15u
#define MAX_REMARK_LEN 256u
#define MAX_SUBDIR_SHARES 16u
#define MAX_SHARE_RESOURCES 8u
#define MAX_DFS_ROOTS 8u
#define MAX_DFS_CHILD_NAME 64u
#define MAX_DFS_PATH_LEN 160u
#define MAX_SD_BYTES 256u
#define IO_BUF_SIZE 512u

/* smbshare.c */
#define PARAM_MIN__MAXUSERS 0u
#define PARAM_MAX__MAXUSERS 0xFFFFFFFFu
#define PARAM_DEFAULT__MAXUSERS 0xFFFFFFFFu
#define MAX_RETRIES 20u
#define SMB_DELETED_SHARES_REPORT_FREQ 100u

/* lmshare.h */
#define STYPE_DISKTREE 0x00000000u
#define CSC_MASK 0x30u
#define CSC_CACHE_MANUAL_REINT 0x00u
#define CSC_CACHE_AUTO_REINT 0x10u
#define CSC_CACHE_VDO 0x20u
#define CSC_CACHE_NONE 0x30u

/* lmdfs.h */
#define DFS_VOLUME_STATE_OK 1u
#define DFS_VOLUME_STATE_RESYNCHRONIZE 0x10u
#define DFS_VOLUME_STATE_STANDBY 0x20u

/* dfsmetaloc.c */
#define DFS_REGISTRY_CHILD_NAME_SIZE_MAX 4096u

/* clusapi.h: CLUSTER_RESOURCE_STATE */
#define ClusterResourceStateUnknown ((int32_t)-1)
#define ClusterResourceInherited 0
#define ClusterResourceInitializing 1
#define ClusterResourceOnline 2
#define ClusterResourceOffline 3
#define ClusterResourceFailed 4
#define ClusterResourcePending 128
#define ClusterResourceOnlinePending 129
#define ClusterResourceOfflinePending 130

/* winerror.h / lmerr.h */
#define ERROR_SUCCESS 0u
#define ERROR_FILE_NOT_FOUND 2u
#define ERROR_PATH_NOT_FOUND 3u
#define ERROR_INVALID_DATA 13u
#define ERROR_INVALID_PARAMETER 87u
#define ERROR_INVALID_NAME 123u
#define ERROR_BAD_PATHNAME 161u
#define ERROR_ALREADY_EXISTS 183u
#define ERROR_NO_MORE_ITEMS 259u
#define ERROR_IO_PENDING 997u
#define ERROR_NOT_FOUND 1168u
#define ERROR_RESOURCE_NOT_FOUND 5007u
#define ERROR_CLUSTER_NODE_ALREADY_HAS_DFS_ROOT 5088u
#define NERR_NetNameNotFound 2310u

/* dumpsd.c: access mask bit definitions */
#define STANDARD_RIGHTS_ALL_THE_BITS 0x00FF0000u
#define GENERIC_RIGHTS_ALL_THE_BITS 0xF0000000u
#define SPECIFIC_RIGHTS_ALL 0x0000FFFFu
#define ACCESS_SYSTEM_SECURITY 0x01000000u

#define RIGHT_DELETE 0x00010000u
#define RIGHT_READ_CONTROL 0x00020000u
#define RIGHT_WRITE_DAC 0x00040000u
#define RIGHT_WRITE_OWNER 0x00080000u
#define RIGHT_SYNCHRONIZE 0x00100000u
#define STANDARD_RIGHTS_REQUIRED 0x000F0000u
#define STANDARD_RIGHTS_ALL 0x001F0000u

#define RIGHT_GENERIC_READ 0x80000000u
#define RIGHT_GENERIC_WRITE 0x40000000u
#define RIGHT_GENERIC_EXECUTE 0x20000000u
#define RIGHT_GENERIC_ALL 0x10000000u

/* dumpsd.c: ACL/SD/ACE constants */
#define ACL_REVISION1 1u
#define ACL_REVISION2 2u
#define SECURITY_DESCRIPTOR_REVISION1 1u

#define SE_OWNER_DEFAULTED 0x0001u
#define SE_GROUP_DEFAULTED 0x0002u
#define SE_DACL_PRESENT 0x0004u
#define SE_DACL_DEFAULTED 0x0008u
#define SE_SACL_PRESENT 0x0010u
#define SE_SACL_DEFAULTED 0x0020u
#define SE_SELF_RELATIVE 0x8000u

#define OBJECT_INHERIT_ACE 0x01u
#define CONTAINER_INHERIT_ACE 0x02u
#define NO_PROPAGATE_INHERIT_ACE 0x04u
#define INHERIT_ONLY_ACE 0x08u
#define VALID_INHERIT_FLAGS 0x0Fu
#define SUCCESSFUL_ACCESS_ACE_FLAG 0x40u
#define FAILED_ACCESS_ACE_FLAG 0x80u
#define ALL_KNOWN_ACE_FLAGS (VALID_INHERIT_FLAGS | SUCCESSFUL_ACCESS_ACE_FLAG | FAILED_ACCESS_ACE_FLAG)

#define ACCESS_ALLOWED_ACE_TYPE 0u
#define ACCESS_DENIED_ACE_TYPE 1u
#define SYSTEM_AUDIT_ACE_TYPE 2u
#define SYSTEM_ALARM_ACE_TYPE 3u

/* dumpsd.c: SID_NAME_USE */
#define SidTypeUser 1u
#define SidTypeGroup 2u
#define SidTypeDomain 3u
#define SidTypeAlias 4u
#define SidTypeWellKnownGroup 5u
#define SidTypeDeletedAccount 6u
#define SidTypeInvalid 7u
#define SidTypeUnknown 8u

/* smbshare.c: SHARE_PARAMS (bounded static fields, no heap pointers) */
typedef struct _SHARE_PARAMS {
    uint8_t ShareName[NNLEN + 1u];
    uint8_t Path[MAX_PATH_LEN];
    uint8_t Remark[MAX_REMARK_LEN];
    uint32_t MaxUsers;
    uint32_t SecuritySize;
    uint32_t ShareSubDirs;
    uint32_t HideSubDirShares;
    uint32_t DfsRoot;
    uint32_t CSCCache;
    uint32_t SecurityDescriptorSize;
    uint8_t SecurityDescriptor[MAX_SD_BYTES];
    uint32_t IsNtfsPath;
} SHARE_PARAMS;

/* smbshare.c: SUBDIR_SHARE_INFO */
typedef struct _SUBDIR_SHARE_INFO {
    uint32_t InUse;
    uint8_t ShareName[NNLEN + 1u];
} SUBDIR_SHARE_INFO;

/* smbshare.c: SHARE_RESOURCE */
typedef struct _SHARE_RESOURCE {
    uint32_t InUse;
    uint32_t ResId;
    SHARE_PARAMS Params;
    uint8_t ComputerName[MAX_COMPUTERNAME_LEN + 1u];
    uint8_t DependentNetworkName[MAX_COMPUTERNAME_LEN + 1u];
    int32_t State;
    uint32_t bDfsRootNeedsMonitoring;
    uint32_t SharePublished;
    uint32_t NotifyPending;
    uint32_t CheckPoint;
    uint32_t LastError;
    uint32_t EffectiveShareFlags;
    uint32_t DfsVolumeState;
    SUBDIR_SHARE_INFO SubDirList[MAX_SUBDIR_SHARES];
} SHARE_RESOURCE;

/* dfsmetaloc.c: simulated registry entries for standalone DFS roots */
typedef struct _DFS_ROOT_ENTRY {
    uint32_t InUse;
    uint32_t IsOldFormat;
    uint8_t ChildName[MAX_DFS_CHILD_NAME];
    uint8_t RootShare[NNLEN + 1u];
    uint32_t State;
    uint32_t CheckpointActive;
} DFS_ROOT_ENTRY;

/* dumpsd.c: decoded ACCESS_MASK breakdown */
typedef struct _MASK_DECODE {
    uint32_t StandardBits;
    uint32_t SpecificBits;
    uint32_t AccessSystemSecurityBit;
    uint32_t GenericBits;
    uint32_t ExtraStandardBits;
    uint32_t ExtraGenericBits;
} MASK_DECODE;

/* Static storage (no heap, no dynamic allocation) */
static uint8_t g_io_buf[IO_BUF_SIZE];
static SHARE_RESOURCE g_resources[MAX_SHARE_RESOURCES];
static DFS_ROOT_ENTRY g_dfs_roots[MAX_DFS_ROOTS];
static MASK_DECODE g_last_mask_decode;
static uint32_t g_next_resid = 1u;

/* dfsmetaloc.c strings */
static const uint8_t k_old_registry_str[] = "SOFTWARE\\Microsoft\\DfsHost\\volumes";
static const uint8_t k_new_registry_str[] = "SOFTWARE\\Microsoft\\Dfs\\Roots\\Standalone";
static const uint8_t k_old_standalone_child[] = "domainroot";

/* dumpsd.c SID descriptions */
static const uint8_t k_sid_user[] = "has a user SID for";
static const uint8_t k_sid_group[] = "has a group SID for";
static const uint8_t k_sid_domain[] = "has a domain SID for";
static const uint8_t k_sid_alias[] = "has an alias SID for";
static const uint8_t k_sid_wellknown[] = "has a SID for a well-known group for";
static const uint8_t k_sid_deleted[] = "has a SID for a deleted account for";
static const uint8_t k_sid_invalid[] = "has an invalid SID for";
static const uint8_t k_sid_unknown[] = "has an unknown SID type:";
static const uint8_t k_sid_empty[] = "";

/* Freestanding byte/string helpers (avoid clang emitting memcpy/memset calls) */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t str_len_bounded(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static void str_copy_bounded(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_max) {
    uint32_t i = 0u;
    if (dst_cap == 0u) {
        return;
    }
    while (i + 1u < dst_cap && i < src_max && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
}

static uint32_t str_append_bounded(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_max) {
    uint32_t dlen = str_len_bounded(dst, dst_cap);
    uint32_t i = 0u;
    if (dlen + 1u >= dst_cap) {
        return dlen;
    }
    while (dlen + 1u < dst_cap && i < src_max && src[i] != 0u) {
        dst[dlen++] = src[i++];
    }
    dst[dlen] = 0u;
    return dlen;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t str_eq_ci(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        uint8_t ca = ascii_lower(a[i]);
        uint8_t cb = ascii_lower(b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
    }
    return 1u;
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8)
        | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

static SHARE_RESOURCE *find_resource(uint32_t resid) {
    uint32_t i;
    if (resid == 0u) {
        return (SHARE_RESOURCE *)0;
    }
    for (i = 0u; i < MAX_SHARE_RESOURCES; i++) {
        if (g_resources[i].InUse && g_resources[i].ResId == resid) {
            return &g_resources[i];
        }
    }
    return (SHARE_RESOURCE *)0;
}

static DFS_ROOT_ENTRY *find_dfs_root_by_share(const uint8_t *share_name, uint32_t only_old) {
    uint32_t i;
    for (i = 0u; i < MAX_DFS_ROOTS; i++) {
        if (!g_dfs_roots[i].InUse) {
            continue;
        }
        if (only_old && !g_dfs_roots[i].IsOldFormat) {
            continue;
        }
        if (!only_old && g_dfs_roots[i].IsOldFormat) {
            continue;
        }
        if (str_eq_ci(g_dfs_roots[i].RootShare, share_name, NNLEN + 1u)) {
            return &g_dfs_roots[i];
        }
    }
    return (DFS_ROOT_ENTRY *)0;
}

static uint32_t is_illegal_share_char(uint8_t c) {
    /* validc.h: ILLEGAL_NAME_CHARS_STR + "*" + control chars (0x01..0x1F) */
    if (c >= 1u && c <= 0x1Fu) {
        return 1u;
    }
    switch (c) {
    case (uint8_t)'"':
    case (uint8_t)'/':
    case (uint8_t)'\\':
    case (uint8_t)'[':
    case (uint8_t)']':
    case (uint8_t)':':
    case (uint8_t)'|':
    case (uint8_t)'<':
    case (uint8_t)'>':
    case (uint8_t)'+':
    case (uint8_t)'=':
    case (uint8_t)';':
    case (uint8_t)',':
    case (uint8_t)'?':
    case (uint8_t)'*':
        return 1u;
    default:
        return 0u;
    }
}

/* Internal SmbpValidateShareName (smbshare.c:4224) */
static uint32_t validate_share_name_internal(const uint8_t *name, uint32_t len) {
    uint32_t i;
    uint32_t only_dot_space = 1u;

    if (len < 1u || len > NNLEN) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = name[i];
        if (c == 0u) {
            return ERROR_INVALID_NAME;
        }
        if (is_illegal_share_char(c)) {
            return ERROR_INVALID_NAME;
        }
        if (c != (uint8_t)'.' && c != (uint8_t)' ') {
            only_dot_space = 0u;
        }
    }
    if (only_dot_space) {
        return ERROR_INVALID_NAME;
    }
    return ERROR_SUCCESS;
}

/* ResUtilIsPathValid-style check for local drive or UNC path */
static uint32_t validate_path_internal(const uint8_t *path, uint32_t len) {
    uint32_t i;
    uint32_t start = 0u;

    if (len < 3u || len >= MAX_PATH_LEN) {
        return 0u;
    }
    if (path[0] == (uint8_t)'\\' && path[1] == (uint8_t)'\\') {
        /* UNC path: \\server\share... */
        uint32_t found_sep = 0u;
        if (len < 5u || path[2] == (uint8_t)'\\' || path[2] == 0u) {
            return 0u;
        }
        for (i = 3u; i < len; i++) {
            if (path[i] == (uint8_t)'\\') {
                found_sep = (i + 1u < len && path[i + 1u] != (uint8_t)'\\') ? 1u : 0u;
                start = i + 1u;
                break;
            }
        }
        if (!found_sep) {
            return 0u;
        }
    } else {
        /* Drive path: X:\... */
        uint8_t d = ascii_lower(path[0]);
        if (d < (uint8_t)'a' || d > (uint8_t)'z') {
            return 0u;
        }
        if (path[1] != (uint8_t)':' || path[2] != (uint8_t)'\\') {
            return 0u;
        }
        start = 3u;
    }

    for (i = start; i < len; i++) {
        uint8_t c = path[i];
        if (c < 0x20u) {
            return 0u;
        }
        if (c == (uint8_t)'<' || c == (uint8_t)'>' || c == (uint8_t)'"' ||
            c == (uint8_t)'|' || c == (uint8_t)'?' || c == (uint8_t)'*' ||
            c == (uint8_t)':') {
            return 0u;
        }
    }
    return 1u;
}

/* Validate a self-relative or absolute security descriptor binary buffer (dumpsd.c) */
static uint32_t validate_acl_internal(const uint8_t *acl, uint32_t avail) {
    uint8_t rev;
    uint16_t acl_size;
    uint16_t ace_count;
    uint32_t off;
    uint32_t i;

    if (avail < 8u) {
        return 0u;
    }
    rev = acl[0];
    if (rev != ACL_REVISION1 && rev != ACL_REVISION2) {
        return 0u;
    }
    acl_size = read_u16_le(acl + 2);
    ace_count = read_u16_le(acl + 4);
    if (acl_size < 8u || acl_size > avail) {
        return 0u;
    }
    off = 8u;
    for (i = 0u; i < (uint32_t)ace_count; i++) {
        uint8_t ace_type;
        uint8_t ace_flags;
        uint16_t ace_size;
        if (off + 8u > (uint32_t)acl_size) {
            return 0u;
        }
        ace_type = acl[off];
        ace_flags = acl[off + 1u];
        ace_size = read_u16_le(acl + off + 2u);
        if (ace_type > SYSTEM_ALARM_ACE_TYPE) {
            return 0u;
        }
        if ((ace_flags & (uint8_t)(~ALL_KNOWN_ACE_FLAGS)) != 0u) {
            return 0u;
        }
        if (ace_size < 8u || off + (uint32_t)ace_size > (uint32_t)acl_size) {
            return 0u;
        }
        off += (uint32_t)ace_size;
    }
    return 1u;
}

static uint32_t validate_sd_internal(const uint8_t *sd, uint32_t len) {
    uint8_t rev;
    uint16_t control;
    uint32_t owner_off;
    uint32_t group_off;
    uint32_t sacl_off;
    uint32_t dacl_off;

    if (len < 20u) {
        return 0u;
    }
    rev = sd[0];
    if (rev != SECURITY_DESCRIPTOR_REVISION1) {
        return 0u;
    }
    control = read_u16_le(sd + 2u);
    if ((control & SE_SELF_RELATIVE) == 0u) {
        return 0u;
    }
    owner_off = read_u32_le(sd + 4u);
    group_off = read_u32_le(sd + 8u);
    sacl_off = read_u32_le(sd + 12u);
    dacl_off = read_u32_le(sd + 16u);

    if (owner_off != 0u && owner_off + 8u > len) {
        return 0u;
    }
    if (group_off != 0u && group_off + 8u > len) {
        return 0u;
    }
    if ((control & SE_DACL_PRESENT) != 0u && dacl_off != 0u) {
        if (dacl_off >= len || !validate_acl_internal(sd + dacl_off, len - dacl_off)) {
            return 0u;
        }
    }
    if ((control & SE_SACL_PRESENT) != 0u && sacl_off != 0u) {
        if (sacl_off >= len || !validate_acl_internal(sd + sacl_off, len - sacl_off)) {
            return 0u;
        }
    }
    return 1u;
}

/* ---------------- Exported WASM API ---------------- */

WASM_EXPORT uint8_t *smb_get_io_buf(void) {
    return g_io_buf;
}

WASM_EXPORT uint32_t smb_get_io_buf_size(void) {
    return IO_BUF_SIZE;
}

WASM_EXPORT void smb_reset_all(void) {
    uint32_t i;
    zero_bytes(g_io_buf, IO_BUF_SIZE);
    for (i = 0u; i < MAX_SHARE_RESOURCES; i++) {
        zero_bytes((uint8_t *)&g_resources[i], (uint32_t)sizeof(SHARE_RESOURCE));
    }
    for (i = 0u; i < MAX_DFS_ROOTS; i++) {
        zero_bytes((uint8_t *)&g_dfs_roots[i], (uint32_t)sizeof(DFS_ROOT_ENTRY));
    }
    zero_bytes((uint8_t *)&g_last_mask_decode, (uint32_t)sizeof(MASK_DECODE));
    g_next_resid = 1u;
}

/* Exported constant getters for verification */
WASM_EXPORT uint32_t smb_const_nnlen(void) { return NNLEN; }
WASM_EXPORT uint32_t smb_const_csc_mask(void) { return CSC_MASK; }
WASM_EXPORT uint32_t smb_const_dfs_max_child(void) { return DFS_REGISTRY_CHILD_NAME_SIZE_MAX; }
WASM_EXPORT uint32_t smb_const_default_max_users(void) { return PARAM_DEFAULT__MAXUSERS; }
WASM_EXPORT uint32_t smb_const_err_already_has_dfs(void) { return ERROR_CLUSTER_NODE_ALREADY_HAS_DFS_ROOT; }

/* SmbpValidateShareName on g_io_buf[0..len) */
WASM_EXPORT uint32_t smb_validate_share_name(uint32_t len) {
    if (len > IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    return validate_share_name_internal(g_io_buf, len);
}

/* Validate path in g_io_buf[0..len); returns 1 if valid, 0 otherwise */
WASM_EXPORT uint32_t smb_validate_path(uint32_t len) {
    if (len > IO_BUF_SIZE) {
        return 0u;
    }
    return validate_path_internal(g_io_buf, len);
}

/* SmbShareOpen: allocate a resource slot and initialize defaults (smbshare.c:1240) */
WASM_EXPORT uint32_t smb_open_resource(void) {
    uint32_t i;
    for (i = 0u; i < MAX_SHARE_RESOURCES; i++) {
        if (!g_resources[i].InUse) {
            SHARE_RESOURCE *r = &g_resources[i];
            zero_bytes((uint8_t *)r, (uint32_t)sizeof(SHARE_RESOURCE));
            r->InUse = 1u;
            r->ResId = g_next_resid++;
            r->State = ClusterResourceOffline;
            r->Params.MaxUsers = PARAM_DEFAULT__MAXUSERS;
            r->Params.CSCCache = CSC_CACHE_MANUAL_REINT;
            r->Params.IsNtfsPath = 1u;
            str_copy_bounded(r->ComputerName, MAX_COMPUTERNAME_LEN + 1u, (const uint8_t *)"NODE1", 5u);
            str_copy_bounded(r->DependentNetworkName, MAX_COMPUTERNAME_LEN + 1u, (const uint8_t *)"VS1", 3u);
            return r->ResId;
        }
    }
    return 0u;
}

/* SmbShareClose: release a resource slot (smbshare.c:2217) */
WASM_EXPORT uint32_t smb_close_resource(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    zero_bytes((uint8_t *)r, (uint32_t)sizeof(SHARE_RESOURCE));
    return ERROR_SUCCESS;
}

/* Set string property from g_io_buf[0..len):
 * prop_id: 1=ShareName, 2=Path, 3=Remark, 4=ComputerName, 5=DependentNetworkName
 */
WASM_EXPORT uint32_t smb_set_str_prop(uint32_t resid, uint32_t prop_id, uint32_t len) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len > IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    switch (prop_id) {
    case 1u:
        if (len > NNLEN) {
            return ERROR_INVALID_PARAMETER;
        }
        str_copy_bounded(r->Params.ShareName, NNLEN + 1u, g_io_buf, len);
        return ERROR_SUCCESS;
    case 2u:
        if (len >= MAX_PATH_LEN) {
            return ERROR_INVALID_PARAMETER;
        }
        str_copy_bounded(r->Params.Path, MAX_PATH_LEN, g_io_buf, len);
        return ERROR_SUCCESS;
    case 3u:
        if (len >= MAX_REMARK_LEN) {
            return ERROR_INVALID_PARAMETER;
        }
        str_copy_bounded(r->Params.Remark, MAX_REMARK_LEN, g_io_buf, len);
        return ERROR_SUCCESS;
    case 4u:
        if (len > MAX_COMPUTERNAME_LEN) {
            return ERROR_INVALID_PARAMETER;
        }
        str_copy_bounded(r->ComputerName, MAX_COMPUTERNAME_LEN + 1u, g_io_buf, len);
        return ERROR_SUCCESS;
    case 5u:
        if (len > MAX_COMPUTERNAME_LEN) {
            return ERROR_INVALID_PARAMETER;
        }
        str_copy_bounded(r->DependentNetworkName, MAX_COMPUTERNAME_LEN + 1u, g_io_buf, len);
        return ERROR_SUCCESS;
    default:
        return ERROR_INVALID_PARAMETER;
    }
}

/* Set dword property:
 * prop_id: 1=MaxUsers, 2=ShareSubDirs, 3=HideSubDirShares, 4=DfsRoot,
 *          5=CSCCache, 6=IsNtfsPath
 */
WASM_EXPORT uint32_t smb_set_u32_prop(uint32_t resid, uint32_t prop_id, uint32_t val) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    switch (prop_id) {
    case 1u: r->Params.MaxUsers = val; return ERROR_SUCCESS;
    case 2u: r->Params.ShareSubDirs = val; return ERROR_SUCCESS;
    case 3u: r->Params.HideSubDirShares = val; return ERROR_SUCCESS;
    case 4u: r->Params.DfsRoot = val; return ERROR_SUCCESS;
    case 5u: r->Params.CSCCache = val; return ERROR_SUCCESS;
    case 6u: r->Params.IsNtfsPath = val ? 1u : 0u; return ERROR_SUCCESS;
    default: return ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t smb_get_u32_prop(uint32_t resid, uint32_t prop_id) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return 0u;
    }
    switch (prop_id) {
    case 1u: return r->Params.MaxUsers;
    case 2u: return r->Params.ShareSubDirs;
    case 3u: return r->Params.HideSubDirShares;
    case 4u: return r->Params.DfsRoot;
    case 5u: return r->Params.CSCCache;
    case 6u: return r->Params.IsNtfsPath;
    case 7u: return r->EffectiveShareFlags;
    case 8u: return r->bDfsRootNeedsMonitoring;
    case 9u: return r->DfsVolumeState;
    case 10u: return r->CheckPoint;
    case 11u: return r->LastError;
    default: return 0u;
    }
}

/* Set self-relative SecurityDescriptor bytes from g_io_buf[0..len) */
WASM_EXPORT uint32_t smb_set_sd(uint32_t resid, uint32_t len) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len > MAX_SD_BYTES || len > IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes(r->Params.SecurityDescriptor, MAX_SD_BYTES);
    if (len > 0u) {
        copy_bytes(r->Params.SecurityDescriptor, g_io_buf, len);
    }
    r->Params.SecurityDescriptorSize = len;
    return ERROR_SUCCESS;
}

/* SmbShareValidatePrivateResProperties core validation (smbshare.c:2944) */
WASM_EXPORT uint32_t smb_validate_props(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    uint32_t share_len;
    uint32_t path_len;
    uint32_t status;
    uint32_t i;

    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    share_len = str_len_bounded(r->Params.ShareName, NNLEN + 1u);
    path_len = str_len_bounded(r->Params.Path, MAX_PATH_LEN);

    if (!validate_path_internal(r->Params.Path, path_len)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (r->Params.SecurityDescriptorSize != 0u) {
        if (!validate_sd_internal(r->Params.SecurityDescriptor, r->Params.SecurityDescriptorSize)) {
            return ERROR_INVALID_PARAMETER;
        }
    }
    if (r->Params.MaxUsers == PARAM_MIN__MAXUSERS) {
        return ERROR_INVALID_PARAMETER;
    }
    if (r->Params.ShareSubDirs > 1u || r->Params.HideSubDirShares > 1u || r->Params.DfsRoot > 1u) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((r->Params.CSCCache & (~CSC_MASK)) != 0u) {
        return ERROR_INVALID_PARAMETER;
    }

    /* SMBValidateUniqueProperties: reject duplicate ShareName across active resources */
    for (i = 0u; i < MAX_SHARE_RESOURCES; i++) {
        if (!g_resources[i].InUse || g_resources[i].ResId == r->ResId) {
            continue;
        }
        if (str_eq_ci(g_resources[i].Params.ShareName, r->Params.ShareName, NNLEN + 1u)) {
            return ERROR_ALREADY_EXISTS;
        }
    }

    status = validate_share_name_internal(r->Params.ShareName, share_len);
    if (status != ERROR_SUCCESS) {
        return status;
    }
    if (r->Params.DfsRoot && !r->Params.IsNtfsPath) {
        return ERROR_BAD_PATHNAME;
    }
    return ERROR_SUCCESS;
}

/* SmbpSetCacheFlags (smbshare.c:305) */
WASM_EXPORT uint32_t smb_apply_cache_flags(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r->EffectiveShareFlags &= ~CSC_MASK;
    r->EffectiveShareFlags |= (r->Params.CSCCache & CSC_MASK);
    return r->EffectiveShareFlags;
}

/* Subdir share management (SmbpCheckAndBringSubSharesOnline / DoTerminate) */
WASM_EXPORT uint32_t smb_add_subdir_share(uint32_t resid, uint32_t len) {
    SHARE_RESOURCE *r = find_resource(resid);
    uint8_t candidate[NNLEN + 2u];
    uint32_t i;

    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    if (len == 0u || len > NNLEN || len > IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes(candidate, NNLEN + 2u);
    str_copy_bounded(candidate, NNLEN + 1u, g_io_buf, len);
    if (candidate[0] == (uint8_t)'.' &&
        (candidate[1] == 0u || (candidate[1] == (uint8_t)'.' && candidate[2] == 0u))) {
        return ERROR_INVALID_NAME;
    }
    if (r->Params.HideSubDirShares) {
        uint32_t cur = str_len_bounded(candidate, NNLEN + 1u);
        if (cur >= NNLEN) {
            return ERROR_INVALID_PARAMETER;
        }
        candidate[cur] = (uint8_t)'$';
        candidate[cur + 1u] = 0u;
    }
    for (i = 0u; i < MAX_SUBDIR_SHARES; i++) {
        if (r->SubDirList[i].InUse &&
            str_eq_ci(r->SubDirList[i].ShareName, candidate, NNLEN + 1u)) {
            return ERROR_ALREADY_EXISTS;
        }
    }
    for (i = 0u; i < MAX_SUBDIR_SHARES; i++) {
        if (!r->SubDirList[i].InUse) {
            r->SubDirList[i].InUse = 1u;
            str_copy_bounded(r->SubDirList[i].ShareName, NNLEN + 1u, candidate, NNLEN);
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NO_MORE_ITEMS;
}

WASM_EXPORT uint32_t smb_get_subdir_count(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    uint32_t i;
    uint32_t count = 0u;
    if (!r) {
        return 0u;
    }
    for (i = 0u; i < MAX_SUBDIR_SHARES; i++) {
        if (r->SubDirList[i].InUse) {
            count++;
        }
    }
    return count;
}

/* dfsmetaloc.c: register a standalone DFS root entry in the static registry table */
WASM_EXPORT uint32_t dfs_register_root(uint32_t child_len, uint32_t share_off, uint32_t share_len, uint32_t is_old) {
    uint32_t i;
    if (child_len == 0u || child_len >= MAX_DFS_CHILD_NAME) {
        return ERROR_INVALID_PARAMETER;
    }
    if (share_len == 0u || share_len > NNLEN || share_off + share_len > IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    if (child_len > IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < MAX_DFS_ROOTS; i++) {
        if (!g_dfs_roots[i].InUse) {
            DFS_ROOT_ENTRY *e = &g_dfs_roots[i];
            zero_bytes((uint8_t *)e, (uint32_t)sizeof(DFS_ROOT_ENTRY));
            e->InUse = 1u;
            e->IsOldFormat = is_old ? 1u : 0u;
            if (is_old) {
                str_copy_bounded(e->ChildName, MAX_DFS_CHILD_NAME, k_old_standalone_child, sizeof(k_old_standalone_child) - 1u);
            } else {
                str_copy_bounded(e->ChildName, MAX_DFS_CHILD_NAME, g_io_buf, child_len);
            }
            str_copy_bounded(e->RootShare, NNLEN + 1u, g_io_buf + share_off, share_len);
            e->State = DFS_VOLUME_STATE_OK;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_NO_MORE_ITEMS;
}

/* dfsmetaloc.c: GetDfsRootMetadataLocation.
 * Input: g_io_buf[0..len) = root share name.
 * Output on ERROR_SUCCESS: g_io_buf contains null-terminated registry path.
 * Returns ERROR_SUCCESS or ERROR_NOT_FOUND.
 */
WASM_EXPORT uint32_t dfs_get_metadata_location(uint32_t len) {
    uint8_t target[NNLEN + 1u];
    uint8_t out[MAX_DFS_PATH_LEN];
    DFS_ROOT_ENTRY *e;
    uint32_t out_len;

    if (len == 0u || len > NNLEN || len > IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    str_copy_bounded(target, NNLEN + 1u, g_io_buf, len);

    /* DfsCheckNewStandaloneRoots first, then DfsCheckOldStandaloneRoot */
    e = find_dfs_root_by_share(target, 0u);
    if (e) {
        zero_bytes(out, MAX_DFS_PATH_LEN);
        str_copy_bounded(out, MAX_DFS_PATH_LEN, k_new_registry_str, (uint32_t)(sizeof(k_new_registry_str) - 1u));
        str_append_bounded(out, MAX_DFS_PATH_LEN, (const uint8_t *)"\\", 1u);
        out_len = str_append_bounded(out, MAX_DFS_PATH_LEN, e->ChildName, MAX_DFS_CHILD_NAME);
        zero_bytes(g_io_buf, IO_BUF_SIZE);
        copy_bytes(g_io_buf, out, out_len + 1u);
        return ERROR_SUCCESS;
    }

    e = find_dfs_root_by_share(target, 1u);
    if (e) {
        zero_bytes(out, MAX_DFS_PATH_LEN);
        str_copy_bounded(out, MAX_DFS_PATH_LEN, k_old_registry_str, (uint32_t)(sizeof(k_old_registry_str) - 1u));
        str_append_bounded(out, MAX_DFS_PATH_LEN, (const uint8_t *)"\\", 1u);
        out_len = str_append_bounded(out, MAX_DFS_PATH_LEN, k_old_standalone_child, (uint32_t)(sizeof(k_old_standalone_child) - 1u));
        zero_bytes(g_io_buf, IO_BUF_SIZE);
        copy_bytes(g_io_buf, out, out_len + 1u);
        return ERROR_SUCCESS;
    }

    return ERROR_NOT_FOUND;
}

/* SmbpHandleDfsRoot / SmbpCreateDfsRoot / SmbpDeleteDfsRoot / SmbpResetDfs */
static uint32_t handle_dfs_root_online(SHARE_RESOURCE *r) {
    DFS_ROOT_ENTRY *existing = find_dfs_root_by_share(r->Params.ShareName, 0u);
    if (!existing) {
        existing = find_dfs_root_by_share(r->Params.ShareName, 1u);
    }

    if (!r->Params.DfsRoot) {
        if (existing) {
            zero_bytes((uint8_t *)existing, (uint32_t)sizeof(DFS_ROOT_ENTRY));
        }
        r->bDfsRootNeedsMonitoring = 0u;
        r->DfsVolumeState = 0u;
        return ERROR_SUCCESS;
    }

    if (!existing) {
        uint32_t i;
        /* Only one standalone DFS root allowed per node */
        for (i = 0u; i < MAX_DFS_ROOTS; i++) {
            if (g_dfs_roots[i].InUse) {
                return ERROR_CLUSTER_NODE_ALREADY_HAS_DFS_ROOT;
            }
        }
        for (i = 0u; i < MAX_DFS_ROOTS; i++) {
            if (!g_dfs_roots[i].InUse) {
                existing = &g_dfs_roots[i];
                zero_bytes((uint8_t *)existing, (uint32_t)sizeof(DFS_ROOT_ENTRY));
                existing->InUse = 1u;
                str_copy_bounded(existing->ChildName, MAX_DFS_CHILD_NAME, r->Params.ShareName, NNLEN);
                str_copy_bounded(existing->RootShare, NNLEN + 1u, r->Params.ShareName, NNLEN);
                break;
            }
        }
        if (!existing) {
            return ERROR_NO_MORE_ITEMS;
        }
    }

    existing->CheckpointActive = 1u;
    existing->State = DFS_VOLUME_STATE_RESYNCHRONIZE;
    r->bDfsRootNeedsMonitoring = 1u;
    r->DfsVolumeState = DFS_VOLUME_STATE_RESYNCHRONIZE;
    return ERROR_SUCCESS;
}

/* SmbShareOnline + SmbShareOnlineThread transition (smbshare.c:1401) */
WASM_EXPORT uint32_t smb_online(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    uint32_t status;
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r->State = ClusterResourceOnlinePending;
    r->CheckPoint++;

    status = smb_validate_props(resid);
    if (status != ERROR_SUCCESS) {
        r->State = ClusterResourceFailed;
        r->LastError = status;
        return status;
    }

    r->EffectiveShareFlags = (r->EffectiveShareFlags & ~CSC_MASK) | (r->Params.CSCCache & CSC_MASK);
    r->SharePublished = 1u;

    status = handle_dfs_root_online(r);
    if (status != ERROR_SUCCESS) {
        r->SharePublished = 0u;
        r->State = ClusterResourceFailed;
        r->LastError = status;
        return status;
    }

    r->State = ClusterResourceOnline;
    r->LastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* SmbShareOffline / SmbShareDoTerminate (smbshare.c:1478, 1733) */
WASM_EXPORT uint32_t smb_offline(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    uint32_t i;
    if (!r) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    r->State = ClusterResourceOfflinePending;
    r->CheckPoint++;

    if (r->bDfsRootNeedsMonitoring) {
        DFS_ROOT_ENTRY *e = find_dfs_root_by_share(r->Params.ShareName, 0u);
        if (!e) {
            e = find_dfs_root_by_share(r->Params.ShareName, 1u);
        }
        if (e) {
            e->State = DFS_VOLUME_STATE_STANDBY;
        }
        r->DfsVolumeState = DFS_VOLUME_STATE_STANDBY;
    }

    for (i = 0u; i < MAX_SUBDIR_SHARES; i++) {
        if (r->SubDirList[i].InUse) {
            zero_bytes((uint8_t *)&r->SubDirList[i], (uint32_t)sizeof(SUBDIR_SHARE_INFO));
        }
    }
    r->SharePublished = 0u;
    r->bDfsRootNeedsMonitoring = 0u;
    r->NotifyPending = 0u;
    r->State = ClusterResourceOffline;
    r->LastError = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t smb_terminate(uint32_t resid) {
    return smb_offline(resid);
}

WASM_EXPORT int32_t smb_get_state(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return ClusterResourceStateUnknown;
    }
    return r->State;
}

/* SmbShareLooksAlive (smbshare.c:2157) */
WASM_EXPORT uint32_t smb_looks_alive(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return 0u;
    }
    if (r->State != ClusterResourceOnline || !r->SharePublished) {
        r->LastError = NERR_NetNameNotFound;
        return 0u;
    }
    if (r->bDfsRootNeedsMonitoring) {
        DFS_ROOT_ENTRY *e = find_dfs_root_by_share(r->Params.ShareName, 0u);
        if (!e) {
            e = find_dfs_root_by_share(r->Params.ShareName, 1u);
        }
        if (!e) {
            r->LastError = ERROR_NOT_FOUND;
            return 0u;
        }
    }
    return 1u;
}

/* SmbShareIsAlive (smbshare.c:2054) */
WASM_EXPORT uint32_t smb_is_alive(uint32_t resid) {
    SHARE_RESOURCE *r = find_resource(resid);
    if (!r) {
        return 0u;
    }
    if (!smb_looks_alive(resid)) {
        return 0u;
    }
    if (!validate_path_internal(r->Params.Path, str_len_bounded(r->Params.Path, MAX_PATH_LEN))) {
        r->LastError = ERROR_PATH_NOT_FOUND;
        return 0u;
    }
    if (r->NotifyPending) {
        r->NotifyPending = 0u;
    }
    return 1u;
}

/* dumpsd.c: SmbExamineMask */
WASM_EXPORT uint32_t sd_examine_mask(uint32_t mask) {
    uint32_t known_std = RIGHT_DELETE | RIGHT_READ_CONTROL | RIGHT_WRITE_DAC |
                         RIGHT_WRITE_OWNER | RIGHT_SYNCHRONIZE;
    uint32_t known_gen = RIGHT_GENERIC_READ | RIGHT_GENERIC_WRITE |
                         RIGHT_GENERIC_EXECUTE | RIGHT_GENERIC_ALL;

    g_last_mask_decode.StandardBits = mask & STANDARD_RIGHTS_ALL_THE_BITS;
    g_last_mask_decode.SpecificBits = mask & SPECIFIC_RIGHTS_ALL;
    g_last_mask_decode.AccessSystemSecurityBit = mask & ACCESS_SYSTEM_SECURITY;
    g_last_mask_decode.GenericBits = mask & GENERIC_RIGHTS_ALL_THE_BITS;
    g_last_mask_decode.ExtraStandardBits = g_last_mask_decode.StandardBits & (~known_std);
    g_last_mask_decode.ExtraGenericBits = g_last_mask_decode.GenericBits & (~known_gen);

    return (g_last_mask_decode.ExtraStandardBits == 0u &&
            g_last_mask_decode.ExtraGenericBits == 0u) ? 1u : 0u;
}

/* field: 0=Standard, 1=Specific, 2=AccessSystemSecurity, 3=Generic, 4=ExtraStd, 5=ExtraGen */
WASM_EXPORT uint32_t sd_get_mask_field(uint32_t field) {
    switch (field) {
    case 0u: return g_last_mask_decode.StandardBits;
    case 1u: return g_last_mask_decode.SpecificBits;
    case 2u: return g_last_mask_decode.AccessSystemSecurityBit;
    case 3u: return g_last_mask_decode.GenericBits;
    case 4u: return g_last_mask_decode.ExtraStandardBits;
    case 5u: return g_last_mask_decode.ExtraGenericBits;
    default: return 0u;
    }
}

/* dumpsd.c: SmbGetSidTypeDesc written into g_io_buf; returns string length */
WASM_EXPORT uint32_t sd_get_sid_type_desc(uint32_t sid_type) {
    const uint8_t *s = k_sid_empty;
    uint32_t len;
    switch (sid_type) {
    case SidTypeUser: s = k_sid_user; break;
    case SidTypeGroup: s = k_sid_group; break;
    case SidTypeDomain: s = k_sid_domain; break;
    case SidTypeAlias: s = k_sid_alias; break;
    case SidTypeWellKnownGroup: s = k_sid_wellknown; break;
    case SidTypeDeletedAccount: s = k_sid_deleted; break;
    case SidTypeInvalid: s = k_sid_invalid; break;
    case SidTypeUnknown: s = k_sid_unknown; break;
    default: s = k_sid_empty; break;
    }
    len = str_len_bounded(s, IO_BUF_SIZE - 1u);
    zero_bytes(g_io_buf, IO_BUF_SIZE);
    copy_bytes(g_io_buf, s, len + 1u);
    return len;
}

/* dumpsd.c: validate self-relative SD stored in g_io_buf[0..len) */
WASM_EXPORT uint32_t sd_validate(uint32_t len) {
    if (len > IO_BUF_SIZE) {
        return 0u;
    }
    return validate_sd_internal(g_io_buf, len);
}

/* dumpsd.c: check ACE flags for unknown bits; returns extra bits (0 means valid) */
WASM_EXPORT uint32_t sd_check_ace_flags(uint32_t flags) {
    return flags & (~ALL_KNOWN_ACE_FLAGS);
}
