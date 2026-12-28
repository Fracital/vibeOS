/*
 * Modern Windows vssapi.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows SDK vss.h:
 *     VSS_OBJECT_TYPE, VSS_SNAPSHOT_STATE, VSS_VOLUME_SNAPSHOT_ATTRIBUTES,
 *     VSS_SNAPSHOT_CONTEXT, VSS_PROVIDER_TYPE, VSS_BACKUP_TYPE,
 *     VSS_RESTORE_TYPE, VSS_WRITER_STATE, VSS_BACKUP_SCHEMA,
 *     VSS_E_* HRESULT codes.
 *   - Windows SDK vsbackup.h:
 *     IVssBackupComponents lifecycle (SetContext, SetBackupState,
 *     GatherWriterMetadata, StartSnapshotSet, AddToSnapshotSet,
 *     PrepareForBackup, DoSnapshotSet, BackupComplete, AbortBackup,
 *     DeleteSnapshots, ExposeSnapshot, GetWriterStatus).
 *   - Windows SDK vswriter.h:
 *     Writer state machine transitions, backup schema masks, component
 *     selection tracking, and lifecycle phase notifications.
 *   - Windows SDK winerror.h:
 *     S_OK, S_FALSE, E_NOTIMPL, E_POINTER, E_OUTOFMEMORY, E_INVALIDARG,
 *     E_UNEXPECTED.
 *
 * Notes on standalone behavior:
 *   - Static pools only (no heap, no OS imports, no I/O).
 *   - Every 8-bit parameter exposed to JS wasm uses BYTE (uint8_t).
 *   - Zero imports. Zero warnings under -Wall -Wextra -Werror. Plain ASCII.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / COM base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t HRESULT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h / vsserror.h / vss.h) ---- */

#define S_OK                                    ((HRESULT)0x00000000u)
#define S_FALSE                                 ((HRESULT)0x00000001u)
#define E_NOTIMPL                               ((HRESULT)0x80004001u)
#define E_POINTER                               ((HRESULT)0x80004003u)
#define E_UNEXPECTED                            ((HRESULT)0x8000FFFFu)
#define E_OUTOFMEMORY                           ((HRESULT)0x8007000Eu)
#define E_INVALIDARG                            ((HRESULT)0x80070057u)

#define VSS_E_BAD_STATE                         ((HRESULT)0x80042301u)
#define VSS_E_UNEXPECTED                        ((HRESULT)0x80042302u)
#define VSS_E_PROVIDER_ALREADY_REGISTERED       ((HRESULT)0x80042303u)
#define VSS_E_PROVIDER_NOT_REGISTERED           ((HRESULT)0x80042304u)
#define VSS_E_PROVIDER_VETO                     ((HRESULT)0x80042306u)
#define VSS_E_OBJECT_NOT_FOUND                  ((HRESULT)0x80042308u)
#define VSS_E_VOLUME_NOT_SUPPORTED              ((HRESULT)0x8004230Cu)
#define VSS_E_OBJECT_ALREADY_EXISTS             ((HRESULT)0x8004230Du)
#define VSS_E_INVALID_XML_DOCUMENT              ((HRESULT)0x80042311u)
#define VSS_E_MAXIMUM_NUMBER_OF_VOLUMES_REACHED ((HRESULT)0x80042312u)
#define VSS_E_SNAPSHOT_SET_IN_PROGRESS          ((HRESULT)0x80042316u)
#define VSS_E_MAXIMUM_NUMBER_OF_SNAPSHOTS_REACHED ((HRESULT)0x80042317u)
#define VSS_E_VOLUME_IN_USE                     ((HRESULT)0x80042318u)
#define VSS_E_WRITER_NOT_RESPONDING             ((HRESULT)0x80042319u)
#define VSS_E_UNSUPPORTED_CONTEXT               ((HRESULT)0x8004231Bu)
#define VSS_E_WRITERERROR_INCONSISTENTSNAPSHOT  ((HRESULT)0x800423F0u)
#define VSS_E_WRITERERROR_OUTOFRESOURCES        ((HRESULT)0x800423F1u)
#define VSS_E_WRITERERROR_TIMEOUT               ((HRESULT)0x800423F2u)
#define VSS_E_WRITERERROR_RETRYABLE             ((HRESULT)0x800423F3u)
#define VSS_E_WRITERERROR_NONRETRYABLE          ((HRESULT)0x800423F4u)
#define VSS_E_WRITER_STATUS_NOT_AVAILABLE       ((HRESULT)0x80042409u)

/* ---- VSS_OBJECT_TYPE (vss.h) ---- */

#define VSS_OBJECT_UNKNOWN      0u
#define VSS_OBJECT_NONE         1u
#define VSS_OBJECT_SNAPSHOT_SET 2u
#define VSS_OBJECT_SNAPSHOT     3u
#define VSS_OBJECT_PROVIDER     4u
#define VSS_OBJECT_TYPE_COUNT   5u

/* ---- VSS_SNAPSHOT_STATE (vss.h) ---- */

#define VSS_SS_UNKNOWN                    0u
#define VSS_SS_PREPARING                  1u
#define VSS_SS_PROCESSING_PREPARE         2u
#define VSS_SS_PREPARED                   3u
#define VSS_SS_PROCESSING_PRECOMMIT       4u
#define VSS_SS_PRECOMMITTED               5u
#define VSS_SS_PROCESSING_COMMIT          6u
#define VSS_SS_COMMITTED                  7u
#define VSS_SS_PROCESSING_POSTCOMMIT      8u
#define VSS_SS_PROCESSING_PREFINALCOMMIT  9u
#define VSS_SS_PREFINALCOMMITTED          10u
#define VSS_SS_PROCESSING_POSTFINALCOMMIT 11u
#define VSS_SS_CREATED                    12u
#define VSS_SS_ABORTED                    13u
#define VSS_SS_DELETED                    14u
#define VSS_SS_POSTCOMMITTED              15u
#define VSS_SS_COUNT                      16u

/* ---- VSS_VOLUME_SNAPSHOT_ATTRIBUTES (vss.h) ---- */

#define VSS_VOLSNAP_ATTR_PERSISTENT             0x00000001u
#define VSS_VOLSNAP_ATTR_NO_AUTORECOVERY        0x00000002u
#define VSS_VOLSNAP_ATTR_CLIENT_ACCESSIBLE      0x00000004u
#define VSS_VOLSNAP_ATTR_NO_AUTO_RELEASE        0x00000008u
#define VSS_VOLSNAP_ATTR_NO_WRITERS             0x00000010u
#define VSS_VOLSNAP_ATTR_TRANSPORTABLE          0x00000020u
#define VSS_VOLSNAP_ATTR_NOT_SURFACED           0x00000040u
#define VSS_VOLSNAP_ATTR_NOT_TRANSACTED         0x00000080u
#define VSS_VOLSNAP_ATTR_HARDWARE_ASSISTED      0x00010000u
#define VSS_VOLSNAP_ATTR_DIFFERENTIAL           0x00020000u
#define VSS_VOLSNAP_ATTR_PLEX                   0x00040000u
#define VSS_VOLSNAP_ATTR_IMPORTED               0x00080000u
#define VSS_VOLSNAP_ATTR_EXPOSED_LOCALLY        0x00100000u
#define VSS_VOLSNAP_ATTR_EXPOSED_REMOTELY       0x00200000u
#define VSS_VOLSNAP_ATTR_AUTORECOVER            0x00400000u
#define VSS_VOLSNAP_ATTR_ROLLBACK_RECOVERY      0x00800000u
#define VSS_VOLSNAP_ATTR_DELAYED_POSTSNAPSHOT   0x01000000u
#define VSS_VOLSNAP_ATTR_TXF_RECOVERY           0x02000000u
#define VSS_VOLSNAP_ATTR_FILE_SHARE             0x04000000u

#define VSS_VOLSNAP_ATTR_KNOWN_MASK ( \
    VSS_VOLSNAP_ATTR_PERSISTENT | \
    VSS_VOLSNAP_ATTR_NO_AUTORECOVERY | \
    VSS_VOLSNAP_ATTR_CLIENT_ACCESSIBLE | \
    VSS_VOLSNAP_ATTR_NO_AUTO_RELEASE | \
    VSS_VOLSNAP_ATTR_NO_WRITERS | \
    VSS_VOLSNAP_ATTR_TRANSPORTABLE | \
    VSS_VOLSNAP_ATTR_NOT_SURFACED | \
    VSS_VOLSNAP_ATTR_NOT_TRANSACTED | \
    VSS_VOLSNAP_ATTR_HARDWARE_ASSISTED | \
    VSS_VOLSNAP_ATTR_DIFFERENTIAL | \
    VSS_VOLSNAP_ATTR_PLEX | \
    VSS_VOLSNAP_ATTR_IMPORTED | \
    VSS_VOLSNAP_ATTR_EXPOSED_LOCALLY | \
    VSS_VOLSNAP_ATTR_EXPOSED_REMOTELY | \
    VSS_VOLSNAP_ATTR_AUTORECOVER | \
    VSS_VOLSNAP_ATTR_ROLLBACK_RECOVERY | \
    VSS_VOLSNAP_ATTR_DELAYED_POSTSNAPSHOT | \
    VSS_VOLSNAP_ATTR_TXF_RECOVERY | \
    VSS_VOLSNAP_ATTR_FILE_SHARE )

/* ---- VSS_SNAPSHOT_CONTEXT (vss.h) ---- */

#define VSS_CTX_BACKUP                    0x00000000u
#define VSS_CTX_FILE_SHARE_BACKUP         0x00000010u
#define VSS_CTX_NAS_ROLLBACK              0x00000019u
#define VSS_CTX_APP_ROLLBACK              0x00000009u
#define VSS_CTX_CLIENT_ACCESSIBLE         0x0000001Du
#define VSS_CTX_CLIENT_ACCESSIBLE_WRITERS 0x0000000Du
#define VSS_CTX_ALL                       0xFFFFFFFFu

/* ---- VSS_PROVIDER_TYPE (vss.h) ---- */

#define VSS_PROV_UNKNOWN   0u
#define VSS_PROV_SYSTEM    1u
#define VSS_PROV_SOFTWARE  2u
#define VSS_PROV_HARDWARE  3u
#define VSS_PROV_FILESHARE 4u
#define VSS_PROV_COUNT     5u

/* ---- VSS_BACKUP_TYPE (vss.h) ---- */

#define VSS_BT_UNDEFINED    0u
#define VSS_BT_FULL         1u
#define VSS_BT_INCREMENTAL  2u
#define VSS_BT_DIFFERENTIAL 3u
#define VSS_BT_LOG          4u
#define VSS_BT_COPY         5u
#define VSS_BT_OTHER        6u

/* ---- VSS_RESTORE_TYPE (vss.h) ---- */

#define VSS_RTYPE_UNDEFINED 0u
#define VSS_RTYPE_BY_COPY   1u
#define VSS_RTYPE_IMPORT    2u
#define VSS_RTYPE_OTHER     3u

/* ---- VSS_WRITER_STATE (vss.h) ---- */

#define VSS_WS_UNKNOWN                     0u
#define VSS_WS_STABLE                      1u
#define VSS_WS_WAITING_FOR_FREEZE          2u
#define VSS_WS_WAITING_FOR_THAW            3u
#define VSS_WS_WAITING_FOR_POST_SNAPSHOT   4u
#define VSS_WS_WAITING_FOR_BACKUP_COMPLETE 5u
#define VSS_WS_FAILED_AT_IDENTIFY          6u
#define VSS_WS_FAILED_AT_PREPARE_BACKUP    7u
#define VSS_WS_FAILED_AT_PREPARE_SNAPSHOT  8u
#define VSS_WS_FAILED_AT_FREEZE            9u
#define VSS_WS_FAILED_AT_THAW              10u
#define VSS_WS_FAILED_AT_POST_SNAPSHOT     11u
#define VSS_WS_FAILED_AT_BACKUP_COMPLETE   12u
#define VSS_WS_FAILED_AT_PRE_RESTORE       13u
#define VSS_WS_FAILED_AT_POST_RESTORE      14u
#define VSS_WS_FAILED_AT_BACKUP_SHUTDOWN   15u
#define VSS_WS_COUNT                       16u

/* ---- VSS_BACKUP_SCHEMA (vss.h) ---- */

#define VSS_BS_UNDEFINED                        0x00000000u
#define VSS_BS_DIFFERENTIAL                     0x00000001u
#define VSS_BS_INCREMENTAL                      0x00000002u
#define VSS_BS_EXCLUSIVE_INCREMENTAL_DIFFERENTIAL 0x00000004u
#define VSS_BS_LOG                              0x00000008u
#define VSS_BS_COPY                             0x00000010u
#define VSS_BS_TIMESTAMPED                      0x00000020u
#define VSS_BS_LAST_MODIFY                      0x00000040u
#define VSS_BS_LSNS                             0x00000080u
#define VSS_BS_WRITER_PICK_BACKUP_TYPE          0x00000100u
#define VSS_BS_INDEPENDENT_SYSTEM_STATE         0x00000200u
#define VSS_BS_ROLLFORWARD_RESTORE              0x00000400u
#define VSS_BS_RESTORE_RENAME                   0x00000800u
#define VSS_BS_AUTHORITATIVE_RESTORE            0x00001000u
#define VSS_BS_WRITER_SUPPORTS_NEW_TARGET       0x00002000u
#define VSS_BS_WRITER_SUPPORTS_RESTORE_WITH_MOVE 0x00004000u
#define VSS_BS_FULL_SNAPSHOT_REQUIRED           0x00008000u
#define VSS_BS_WRITER_SUPPORTS_PARALLEL_RESTORES 0x00010000u

/* ---- Writer lifecycle phases (vsbackup.h / vswriter.h) ---- */

#define VSS_PHASE_IDENTIFY         1u
#define VSS_PHASE_PREPARE_BACKUP   2u
#define VSS_PHASE_PREPARE_SNAPSHOT 3u
#define VSS_PHASE_FREEZE           4u
#define VSS_PHASE_THAW             5u
#define VSS_PHASE_POST_SNAPSHOT    6u
#define VSS_PHASE_BACKUP_COMPLETE  7u
#define VSS_PHASE_BACKUP_SHUTDOWN  8u
#define VSS_PHASE_PRE_RESTORE      9u
#define VSS_PHASE_POST_RESTORE     10u

/* ---- Static pool capacities ---- */

#define VSS_MAX_PROVIDERS          8u
#define VSS_MAX_SNAPSHOT_SETS      8u
#define VSS_MAX_VOLUMES_PER_SET    16u
#define VSS_MAX_SNAPSHOTS          64u
#define VSS_MAX_WRITERS            16u
#define VSS_MAX_COMPS_PER_WRITER   16u
#define VSS_SCRATCH_BYTES          256u

#define VSS_ABI_VERSION            0x00010000u

/* ---- Pool structures ---- */

typedef struct {
    BYTE  in_use;
    BYTE  provider_type;
    WORD  reserved;
    DWORD provider_id;
    DWORD class_hash;
    DWORD version_id;
} VssProviderEntry;

typedef struct {
    BYTE  in_use;
    BYTE  exposed_local;
    BYTE  exposed_remote;
    BYTE  reserved;
    DWORD snap_id;
    DWORD set_id;
    DWORD volume_hash;
    DWORD provider_type;
    DWORD attrs;
    DWORD state;
} VssSnapshotEntry;

typedef struct {
    BYTE  in_use;
    BYTE  bootable_system_state;
    BYTE  select_components;
    BYTE  metadata_gathered;
    BYTE  prepared_for_backup;
    BYTE  backup_completed;
    BYTE  backup_succeeded;
    BYTE  reserved;
    DWORD set_id;
    DWORD context;
    DWORD backup_type;
    DWORD attrs;
    DWORD state;
    DWORD volume_count;
    DWORD snap_ids[VSS_MAX_VOLUMES_PER_SET];
} VssSnapshotSetEntry;

typedef struct {
    BYTE  in_use;
    BYTE  selectable;
    BYTE  selectable_for_backup;
    BYTE  selected;
    DWORD component_hash;
} VssComponentEntry;

typedef struct {
    BYTE  in_use;
    BYTE  supports_partial_file;
    WORD  reserved;
    DWORD writer_id;
    DWORD class_hash;
    DWORD instance_hash;
    DWORD backup_schema;
    DWORD state;
    HRESULT failure_hr;
    DWORD comp_count;
    VssComponentEntry comps[VSS_MAX_COMPS_PER_WRITER];
} VssWriterEntry;

/* ---- Global static state ---- */

static VssProviderEntry    g_providers[VSS_MAX_PROVIDERS];
static VssSnapshotSetEntry g_sets[VSS_MAX_SNAPSHOT_SETS];
static VssSnapshotEntry    g_snaps[VSS_MAX_SNAPSHOTS];
static VssWriterEntry      g_writers[VSS_MAX_WRITERS];

static DWORD g_next_provider_id = 1u;
static DWORD g_next_set_id      = 1u;
static DWORD g_next_snap_id     = 1u;
static DWORD g_next_writer_id   = 1u;
static DWORD g_seq_counter      = 1u;

static BYTE  g_scratch[VSS_SCRATCH_BYTES];

/* ---- Internal helpers ---- */

INTERNAL void vss_zero_bytes(void *ptr, size_t len) {
    BYTE *p = (BYTE *)ptr;
    size_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL VssSnapshotSetEntry *vss_find_set(DWORD set_id) {
    DWORD i;
    if (set_id == 0u) {
        return NULL;
    }
    for (i = 0u; i < VSS_MAX_SNAPSHOT_SETS; i++) {
        if (g_sets[i].in_use && g_sets[i].set_id == set_id) {
            return &g_sets[i];
        }
    }
    return NULL;
}

INTERNAL VssSnapshotEntry *vss_find_snap(DWORD snap_id) {
    DWORD i;
    if (snap_id == 0u) {
        return NULL;
    }
    for (i = 0u; i < VSS_MAX_SNAPSHOTS; i++) {
        if (g_snaps[i].in_use && g_snaps[i].snap_id == snap_id) {
            return &g_snaps[i];
        }
    }
    return NULL;
}

INTERNAL VssWriterEntry *vss_find_writer(DWORD writer_id) {
    DWORD i;
    if (writer_id == 0u) {
        return NULL;
    }
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use && g_writers[i].writer_id == writer_id) {
            return &g_writers[i];
        }
    }
    return NULL;
}

INTERNAL VssProviderEntry *vss_find_provider_by_id(DWORD provider_id) {
    DWORD i;
    if (provider_id == 0u) {
        return NULL;
    }
    for (i = 0u; i < VSS_MAX_PROVIDERS; i++) {
        if (g_providers[i].in_use && g_providers[i].provider_id == provider_id) {
            return &g_providers[i];
        }
    }
    return NULL;
}

INTERNAL VssProviderEntry *vss_find_provider_by_class(DWORD class_hash) {
    DWORD i;
    for (i = 0u; i < VSS_MAX_PROVIDERS; i++) {
        if (g_providers[i].in_use && g_providers[i].class_hash == class_hash) {
            return &g_providers[i];
        }
    }
    return NULL;
}

INTERNAL BOOL vss_internal_context_is_valid(DWORD ctx) {
    return (ctx == VSS_CTX_BACKUP ||
            ctx == VSS_CTX_FILE_SHARE_BACKUP ||
            ctx == VSS_CTX_NAS_ROLLBACK ||
            ctx == VSS_CTX_APP_ROLLBACK ||
            ctx == VSS_CTX_CLIENT_ACCESSIBLE ||
            ctx == VSS_CTX_CLIENT_ACCESSIBLE_WRITERS ||
            ctx == VSS_CTX_ALL) ? TRUE : FALSE;
}

INTERNAL DWORD vss_internal_context_to_attrs(DWORD ctx) {
    switch (ctx) {
    case VSS_CTX_BACKUP:
        return 0u;
    case VSS_CTX_FILE_SHARE_BACKUP:
        return VSS_VOLSNAP_ATTR_NO_WRITERS;
    case VSS_CTX_NAS_ROLLBACK:
        return VSS_VOLSNAP_ATTR_PERSISTENT |
               VSS_VOLSNAP_ATTR_NO_AUTO_RELEASE |
               VSS_VOLSNAP_ATTR_NO_WRITERS;
    case VSS_CTX_APP_ROLLBACK:
        return VSS_VOLSNAP_ATTR_PERSISTENT |
               VSS_VOLSNAP_ATTR_NO_AUTO_RELEASE;
    case VSS_CTX_CLIENT_ACCESSIBLE:
        return VSS_VOLSNAP_ATTR_PERSISTENT |
               VSS_VOLSNAP_ATTR_CLIENT_ACCESSIBLE |
               VSS_VOLSNAP_ATTR_NO_AUTO_RELEASE |
               VSS_VOLSNAP_ATTR_NO_WRITERS;
    case VSS_CTX_CLIENT_ACCESSIBLE_WRITERS:
        return VSS_VOLSNAP_ATTR_PERSISTENT |
               VSS_VOLSNAP_ATTR_CLIENT_ACCESSIBLE |
               VSS_VOLSNAP_ATTR_NO_AUTO_RELEASE;
    default:
        return 0u;
    }
}

INTERNAL BOOL vss_internal_state_is_terminal(DWORD state) {
    return (state == VSS_SS_CREATED ||
            state == VSS_SS_ABORTED ||
            state == VSS_SS_DELETED) ? TRUE : FALSE;
}

INTERNAL BOOL vss_internal_state_can_transition(DWORD from_s, DWORD to_s) {
    if (from_s >= VSS_SS_COUNT || to_s >= VSS_SS_COUNT) {
        return FALSE;
    }
    if (from_s == to_s) {
        return TRUE;
    }
    if (to_s == VSS_SS_ABORTED) {
        /* Any active non-deleted, non-created state may abort. */
        return (from_s != VSS_SS_DELETED && from_s != VSS_SS_CREATED) ? TRUE : FALSE;
    }
    if (to_s == VSS_SS_DELETED) {
        return (from_s == VSS_SS_CREATED ||
                from_s == VSS_SS_ABORTED ||
                from_s == VSS_SS_COMMITTED ||
                from_s == VSS_SS_POSTCOMMITTED) ? TRUE : FALSE;
    }
    switch (from_s) {
    case VSS_SS_UNKNOWN:
        return (to_s == VSS_SS_PREPARING) ? TRUE : FALSE;
    case VSS_SS_PREPARING:
        return (to_s == VSS_SS_PROCESSING_PREPARE ||
                to_s == VSS_SS_PREPARED) ? TRUE : FALSE;
    case VSS_SS_PROCESSING_PREPARE:
        return (to_s == VSS_SS_PREPARED) ? TRUE : FALSE;
    case VSS_SS_PREPARED:
        return (to_s == VSS_SS_PROCESSING_PRECOMMIT ||
                to_s == VSS_SS_PRECOMMITTED) ? TRUE : FALSE;
    case VSS_SS_PROCESSING_PRECOMMIT:
        return (to_s == VSS_SS_PRECOMMITTED) ? TRUE : FALSE;
    case VSS_SS_PRECOMMITTED:
        return (to_s == VSS_SS_PROCESSING_COMMIT ||
                to_s == VSS_SS_COMMITTED) ? TRUE : FALSE;
    case VSS_SS_PROCESSING_COMMIT:
        return (to_s == VSS_SS_COMMITTED) ? TRUE : FALSE;
    case VSS_SS_COMMITTED:
        return (to_s == VSS_SS_PROCESSING_POSTCOMMIT ||
                to_s == VSS_SS_POSTCOMMITTED ||
                to_s == VSS_SS_CREATED) ? TRUE : FALSE;
    case VSS_SS_PROCESSING_POSTCOMMIT:
        return (to_s == VSS_SS_POSTCOMMITTED ||
                to_s == VSS_SS_CREATED) ? TRUE : FALSE;
    case VSS_SS_POSTCOMMITTED:
        return (to_s == VSS_SS_PROCESSING_PREFINALCOMMIT ||
                to_s == VSS_SS_PREFINALCOMMITTED ||
                to_s == VSS_SS_CREATED) ? TRUE : FALSE;
    case VSS_SS_PROCESSING_PREFINALCOMMIT:
        return (to_s == VSS_SS_PREFINALCOMMITTED) ? TRUE : FALSE;
    case VSS_SS_PREFINALCOMMITTED:
        return (to_s == VSS_SS_PROCESSING_POSTFINALCOMMIT ||
                to_s == VSS_SS_CREATED) ? TRUE : FALSE;
    case VSS_SS_PROCESSING_POSTFINALCOMMIT:
        return (to_s == VSS_SS_CREATED) ? TRUE : FALSE;
    default:
        return FALSE;
    }
}

INTERNAL BOOL vss_internal_writer_is_failure(DWORD ws) {
    return (ws >= VSS_WS_FAILED_AT_IDENTIFY &&
            ws <= VSS_WS_FAILED_AT_BACKUP_SHUTDOWN) ? TRUE : FALSE;
}

INTERNAL void vss_set_all_snaps_state(VssSnapshotSetEntry *set, DWORD new_state) {
    DWORD i;
    for (i = 0u; i < set->volume_count; i++) {
        VssSnapshotEntry *snap = vss_find_snap(set->snap_ids[i]);
        if (snap != NULL && snap->state != VSS_SS_DELETED) {
            snap->state = new_state;
        }
    }
}

INTERNAL BOOL vss_any_writer_failed(void) {
    DWORD i;
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use && vss_internal_writer_is_failure(g_writers[i].state)) {
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- Exported general / ABI / scratch helpers ---- */

WASM_EXPORT DWORD vss_abi_version(void) {
    return VSS_ABI_VERSION;
}

WASM_EXPORT void vss_reset_all(void) {
    vss_zero_bytes(g_providers, sizeof(g_providers));
    vss_zero_bytes(g_sets, sizeof(g_sets));
    vss_zero_bytes(g_snaps, sizeof(g_snaps));
    vss_zero_bytes(g_writers, sizeof(g_writers));
    vss_zero_bytes(g_scratch, sizeof(g_scratch));
    g_next_provider_id = 1u;
    g_next_set_id      = 1u;
    g_next_snap_id     = 1u;
    g_next_writer_id   = 1u;
    g_seq_counter      = 1u;
}

WASM_EXPORT BYTE *vss_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD vss_scratch_size(void) {
    return VSS_SCRATCH_BYTES;
}

WASM_EXPORT HRESULT vss_query_pool_stats(DWORD *out_stats, DWORD max_dwords) {
    DWORD i;
    DWORD active_sets = 0u;
    DWORD active_snaps = 0u;
    DWORD active_writers = 0u;
    DWORD active_providers = 0u;

    if (out_stats == NULL) {
        return E_POINTER;
    }
    if (max_dwords < 8u) {
        return E_INVALIDARG;
    }

    for (i = 0u; i < VSS_MAX_SNAPSHOT_SETS; i++) {
        if (g_sets[i].in_use) {
            active_sets++;
        }
    }
    for (i = 0u; i < VSS_MAX_SNAPSHOTS; i++) {
        if (g_snaps[i].in_use && g_snaps[i].state != VSS_SS_DELETED) {
            active_snaps++;
        }
    }
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use) {
            active_writers++;
        }
    }
    for (i = 0u; i < VSS_MAX_PROVIDERS; i++) {
        if (g_providers[i].in_use) {
            active_providers++;
        }
    }

    out_stats[0] = active_sets;
    out_stats[1] = active_snaps;
    out_stats[2] = active_writers;
    out_stats[3] = active_providers;
    out_stats[4] = g_seq_counter;
    out_stats[5] = g_next_snap_id;
    out_stats[6] = g_next_set_id;
    out_stats[7] = VSS_MAX_SNAPSHOT_SETS;
    return S_OK;
}

/* ---- GUID helpers (16-byte raw GUIDs in linear memory) ---- */

WASM_EXPORT BOOL vss_guid_is_null(const BYTE *guid) {
    DWORD i;
    if (guid == NULL) {
        return TRUE;
    }
    for (i = 0u; i < 16u; i++) {
        if (guid[i] != 0u) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL vss_guid_equal(const BYTE *a, const BYTE *b) {
    DWORD i;
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    for (i = 0u; i < 16u; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT DWORD vss_guid_hash(const BYTE *guid) {
    DWORD h = 2166136261u;
    DWORD i;
    if (guid == NULL) {
        return 0u;
    }
    for (i = 0u; i < 16u; i++) {
        h ^= (DWORD)guid[i];
        h *= 16777619u;
    }
    return h;
}

/* ---- VSS_SNAPSHOT_STATE machine exports ---- */

WASM_EXPORT BOOL vss_snapshot_state_is_valid(DWORD state) {
    return (state < VSS_SS_COUNT) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_snapshot_state_is_terminal(DWORD state) {
    return vss_internal_state_is_terminal(state);
}

WASM_EXPORT BOOL vss_snapshot_state_is_processing(DWORD state) {
    return (state == VSS_SS_PROCESSING_PREPARE ||
            state == VSS_SS_PROCESSING_PRECOMMIT ||
            state == VSS_SS_PROCESSING_COMMIT ||
            state == VSS_SS_PROCESSING_POSTCOMMIT ||
            state == VSS_SS_PROCESSING_PREFINALCOMMIT ||
            state == VSS_SS_PROCESSING_POSTFINALCOMMIT) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_snapshot_state_can_transition(DWORD from_state, DWORD to_state) {
    return vss_internal_state_can_transition(from_state, to_state);
}

WASM_EXPORT DWORD vss_snapshot_state_next(DWORD state) {
    switch (state) {
    case VSS_SS_UNKNOWN:                    return VSS_SS_PREPARING;
    case VSS_SS_PREPARING:                  return VSS_SS_PROCESSING_PREPARE;
    case VSS_SS_PROCESSING_PREPARE:         return VSS_SS_PREPARED;
    case VSS_SS_PREPARED:                   return VSS_SS_PROCESSING_PRECOMMIT;
    case VSS_SS_PROCESSING_PRECOMMIT:       return VSS_SS_PRECOMMITTED;
    case VSS_SS_PRECOMMITTED:               return VSS_SS_PROCESSING_COMMIT;
    case VSS_SS_PROCESSING_COMMIT:          return VSS_SS_COMMITTED;
    case VSS_SS_COMMITTED:                  return VSS_SS_PROCESSING_POSTCOMMIT;
    case VSS_SS_PROCESSING_POSTCOMMIT:      return VSS_SS_POSTCOMMITTED;
    case VSS_SS_POSTCOMMITTED:              return VSS_SS_PROCESSING_PREFINALCOMMIT;
    case VSS_SS_PROCESSING_PREFINALCOMMIT:  return VSS_SS_PREFINALCOMMITTED;
    case VSS_SS_PREFINALCOMMITTED:          return VSS_SS_PROCESSING_POSTFINALCOMMIT;
    case VSS_SS_PROCESSING_POSTFINALCOMMIT: return VSS_SS_CREATED;
    case VSS_SS_CREATED:                    return VSS_SS_DELETED;
    case VSS_SS_ABORTED:                    return VSS_SS_DELETED;
    default:                                return VSS_SS_UNKNOWN;
    }
}

/* ---- Context, attribute, backup/restore, and writer state helpers ---- */

WASM_EXPORT BOOL vss_context_is_valid(DWORD ctx) {
    return vss_internal_context_is_valid(ctx);
}

WASM_EXPORT DWORD vss_context_to_attributes(DWORD ctx) {
    return vss_internal_context_to_attrs(ctx);
}

WASM_EXPORT BOOL vss_attributes_are_compatible(DWORD attrs) {
    /* Reject unknown bits. */
    if ((attrs & ~VSS_VOLSNAP_ATTR_KNOWN_MASK) != 0u) {
        return FALSE;
    }
    /* DIFFERENTIAL and PLEX are mutually exclusive. */
    if ((attrs & VSS_VOLSNAP_ATTR_DIFFERENTIAL) != 0u &&
        (attrs & VSS_VOLSNAP_ATTR_PLEX) != 0u) {
        return FALSE;
    }
    /* NOT_SURFACED cannot be combined with EXPOSED_LOCALLY or EXPOSED_REMOTELY. */
    if ((attrs & VSS_VOLSNAP_ATTR_NOT_SURFACED) != 0u &&
        (attrs & (VSS_VOLSNAP_ATTR_EXPOSED_LOCALLY | VSS_VOLSNAP_ATTR_EXPOSED_REMOTELY)) != 0u) {
        return FALSE;
    }
    /* TRANSPORTABLE requires HARDWARE_ASSISTED. */
    if ((attrs & VSS_VOLSNAP_ATTR_TRANSPORTABLE) != 0u &&
        (attrs & VSS_VOLSNAP_ATTR_HARDWARE_ASSISTED) == 0u) {
        return FALSE;
    }
    /* CLIENT_ACCESSIBLE implies PERSISTENT and NO_AUTO_RELEASE. */
    if ((attrs & VSS_VOLSNAP_ATTR_CLIENT_ACCESSIBLE) != 0u) {
        if ((attrs & VSS_VOLSNAP_ATTR_PERSISTENT) == 0u ||
            (attrs & VSS_VOLSNAP_ATTR_NO_AUTO_RELEASE) == 0u) {
            return FALSE;
        }
    }
    /* AUTORECOVER and NO_AUTORECOVERY are mutually exclusive. */
    if ((attrs & VSS_VOLSNAP_ATTR_AUTORECOVER) != 0u &&
        (attrs & VSS_VOLSNAP_ATTR_NO_AUTORECOVERY) != 0u) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL vss_attributes_is_persistent(DWORD attrs) {
    return (attrs & VSS_VOLSNAP_ATTR_PERSISTENT) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_attributes_has_writers(DWORD attrs) {
    return (attrs & VSS_VOLSNAP_ATTR_NO_WRITERS) ? FALSE : TRUE;
}

WASM_EXPORT BOOL vss_attributes_is_transportable(DWORD attrs) {
    return (attrs & VSS_VOLSNAP_ATTR_TRANSPORTABLE) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_backup_type_is_valid(DWORD bt) {
    return (bt <= VSS_BT_OTHER) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_backup_type_requires_previous(DWORD bt) {
    return (bt == VSS_BT_INCREMENTAL ||
            bt == VSS_BT_DIFFERENTIAL ||
            bt == VSS_BT_LOG) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_backup_type_supports_schema(DWORD bt, DWORD schema_mask) {
    switch (bt) {
    case VSS_BT_FULL:
        return TRUE;
    case VSS_BT_COPY:
        return (schema_mask & VSS_BS_COPY) ? TRUE : FALSE;
    case VSS_BT_INCREMENTAL:
        return (schema_mask & VSS_BS_INCREMENTAL) ? TRUE : FALSE;
    case VSS_BT_DIFFERENTIAL:
        return (schema_mask & VSS_BS_DIFFERENTIAL) ? TRUE : FALSE;
    case VSS_BT_LOG:
        return (schema_mask & VSS_BS_LOG) ? TRUE : FALSE;
    case VSS_BT_OTHER:
    case VSS_BT_UNDEFINED:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT BOOL vss_restore_type_is_valid(DWORD rt) {
    return (rt <= VSS_RTYPE_OTHER) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_provider_type_is_valid(DWORD pt) {
    return (pt > VSS_PROV_UNKNOWN && pt < VSS_PROV_COUNT) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_writer_state_is_valid(DWORD ws) {
    return (ws < VSS_WS_COUNT) ? TRUE : FALSE;
}

WASM_EXPORT BOOL vss_writer_state_is_failure(DWORD ws) {
    return vss_internal_writer_is_failure(ws);
}

WASM_EXPORT BOOL vss_writer_state_can_transition(DWORD from_ws, DWORD to_ws) {
    if (from_ws >= VSS_WS_COUNT || to_ws >= VSS_WS_COUNT) {
        return FALSE;
    }
    if (from_ws == to_ws) {
        return TRUE;
    }
    /* Any writer may return to STABLE on shutdown/reset. */
    if (to_ws == VSS_WS_STABLE) {
        return TRUE;
    }
    /* Failure states may be entered from STABLE or matching wait state. */
    if (vss_internal_writer_is_failure(to_ws)) {
        return TRUE;
    }
    switch (from_ws) {
    case VSS_WS_UNKNOWN:
        return (to_ws == VSS_WS_STABLE) ? TRUE : FALSE;
    case VSS_WS_STABLE:
        return (to_ws == VSS_WS_WAITING_FOR_FREEZE) ? TRUE : FALSE;
    case VSS_WS_WAITING_FOR_FREEZE:
        return (to_ws == VSS_WS_WAITING_FOR_THAW) ? TRUE : FALSE;
    case VSS_WS_WAITING_FOR_THAW:
        return (to_ws == VSS_WS_WAITING_FOR_POST_SNAPSHOT) ? TRUE : FALSE;
    case VSS_WS_WAITING_FOR_POST_SNAPSHOT:
        return (to_ws == VSS_WS_WAITING_FOR_BACKUP_COMPLETE) ? TRUE : FALSE;
    case VSS_WS_WAITING_FOR_BACKUP_COMPLETE:
        return (to_ws == VSS_WS_STABLE) ? TRUE : FALSE;
    default:
        return FALSE;
    }
}

WASM_EXPORT HRESULT vss_writer_state_to_hresult(DWORD ws) {
    switch (ws) {
    case VSS_WS_STABLE:
    case VSS_WS_WAITING_FOR_FREEZE:
    case VSS_WS_WAITING_FOR_THAW:
    case VSS_WS_WAITING_FOR_POST_SNAPSHOT:
    case VSS_WS_WAITING_FOR_BACKUP_COMPLETE:
        return S_OK;
    case VSS_WS_UNKNOWN:
        return VSS_E_WRITER_STATUS_NOT_AVAILABLE;
    case VSS_WS_FAILED_AT_IDENTIFY:
    case VSS_WS_FAILED_AT_PREPARE_BACKUP:
    case VSS_WS_FAILED_AT_PREPARE_SNAPSHOT:
        return VSS_E_WRITERERROR_RETRYABLE;
    case VSS_WS_FAILED_AT_FREEZE:
    case VSS_WS_FAILED_AT_THAW:
        return VSS_E_WRITERERROR_TIMEOUT;
    case VSS_WS_FAILED_AT_POST_SNAPSHOT:
        return VSS_E_WRITERERROR_INCONSISTENTSNAPSHOT;
    case VSS_WS_FAILED_AT_BACKUP_COMPLETE:
    case VSS_WS_FAILED_AT_PRE_RESTORE:
    case VSS_WS_FAILED_AT_POST_RESTORE:
    case VSS_WS_FAILED_AT_BACKUP_SHUTDOWN:
        return VSS_E_WRITERERROR_NONRETRYABLE;
    default:
        return E_INVALIDARG;
    }
}

WASM_EXPORT HRESULT vss_backup_context_flags_validate(
    DWORD context,
    DWORD backup_type,
    BYTE  bootable_system_state,
    BYTE  select_components) {
    if (!vss_internal_context_is_valid(context) || context == VSS_CTX_ALL) {
        return VSS_E_UNSUPPORTED_CONTEXT;
    }
    if (backup_type > VSS_BT_OTHER || backup_type == VSS_BT_UNDEFINED) {
        return E_INVALIDARG;
    }
    if (bootable_system_state > 1u || select_components > 1u) {
        return E_INVALIDARG;
    }
    /* File share backup context does not involve writers or system state. */
    if (context == VSS_CTX_FILE_SHARE_BACKUP && bootable_system_state != 0u) {
        return VSS_E_UNSUPPORTED_CONTEXT;
    }
    return S_OK;
}

/* ---- Provider pool ---- */

WASM_EXPORT HRESULT vss_provider_register(
    DWORD  class_hash,
    DWORD  provider_type,
    DWORD  version_id,
    DWORD *out_provider_id) {
    DWORD i;
    DWORD slot = VSS_MAX_PROVIDERS;

    if (out_provider_id == NULL) {
        return E_POINTER;
    }
    if (class_hash == 0u || provider_type == VSS_PROV_UNKNOWN || provider_type >= VSS_PROV_COUNT) {
        return E_INVALIDARG;
    }
    if (vss_find_provider_by_class(class_hash) != NULL) {
        return VSS_E_PROVIDER_ALREADY_REGISTERED;
    }
    for (i = 0u; i < VSS_MAX_PROVIDERS; i++) {
        if (!g_providers[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == VSS_MAX_PROVIDERS) {
        return E_OUTOFMEMORY;
    }

    g_providers[slot].in_use        = 1u;
    g_providers[slot].provider_type = (BYTE)provider_type;
    g_providers[slot].reserved      = 0u;
    g_providers[slot].provider_id   = g_next_provider_id++;
    g_providers[slot].class_hash    = class_hash;
    g_providers[slot].version_id    = version_id;
    *out_provider_id                = g_providers[slot].provider_id;
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_provider_unregister(DWORD provider_id) {
    VssProviderEntry *p = vss_find_provider_by_id(provider_id);
    if (p == NULL) {
        return VSS_E_PROVIDER_NOT_REGISTERED;
    }
    vss_zero_bytes(p, sizeof(*p));
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT DWORD vss_provider_find(DWORD class_hash) {
    VssProviderEntry *p = vss_find_provider_by_class(class_hash);
    return (p != NULL) ? p->provider_id : 0u;
}

WASM_EXPORT DWORD vss_provider_get_type(DWORD provider_id) {
    VssProviderEntry *p = vss_find_provider_by_id(provider_id);
    return (p != NULL) ? (DWORD)p->provider_type : VSS_PROV_UNKNOWN;
}

WASM_EXPORT DWORD vss_provider_count(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < VSS_MAX_PROVIDERS; i++) {
        if (g_providers[i].in_use) {
            count++;
        }
    }
    return count;
}

/* ---- Snapshot-set & snapshot volume lifecycle pool ---- */

WASM_EXPORT HRESULT vss_snapshot_set_start(
    DWORD  context,
    DWORD  backup_type,
    BYTE   bootable_system_state,
    BYTE   select_components,
    DWORD *out_set_id) {
    DWORD i;
    DWORD slot = VSS_MAX_SNAPSHOT_SETS;
    HRESULT hr;

    if (out_set_id == NULL) {
        return E_POINTER;
    }
    hr = vss_backup_context_flags_validate(
        context, backup_type, bootable_system_state, select_components);
    if (hr != S_OK) {
        return hr;
    }
    /* Reject starting a new set while another is actively in progress. */
    for (i = 0u; i < VSS_MAX_SNAPSHOT_SETS; i++) {
        if (g_sets[i].in_use &&
            g_sets[i].state != VSS_SS_UNKNOWN &&
            !vss_internal_state_is_terminal(g_sets[i].state)) {
            return VSS_E_SNAPSHOT_SET_IN_PROGRESS;
        }
    }
    for (i = 0u; i < VSS_MAX_SNAPSHOT_SETS; i++) {
        if (!g_sets[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == VSS_MAX_SNAPSHOT_SETS) {
        return VSS_E_MAXIMUM_NUMBER_OF_SNAPSHOTS_REACHED;
    }

    vss_zero_bytes(&g_sets[slot], sizeof(g_sets[slot]));
    g_sets[slot].in_use                = 1u;
    g_sets[slot].bootable_system_state = bootable_system_state;
    g_sets[slot].select_components     = select_components;
    g_sets[slot].set_id                = g_next_set_id++;
    g_sets[slot].context               = context;
    g_sets[slot].backup_type           = backup_type;
    g_sets[slot].attrs                 = vss_internal_context_to_attrs(context);
    g_sets[slot].state                 = VSS_SS_PREPARING;
    g_sets[slot].volume_count          = 0u;
    *out_set_id                        = g_sets[slot].set_id;
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_set_set_context(DWORD set_id, DWORD context) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    if (set == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (set->state != VSS_SS_PREPARING || set->volume_count > 0u) {
        return VSS_E_BAD_STATE;
    }
    if (!vss_internal_context_is_valid(context) || context == VSS_CTX_ALL) {
        return VSS_E_UNSUPPORTED_CONTEXT;
    }
    set->context = context;
    set->attrs   = vss_internal_context_to_attrs(context);
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_set_add_volume(
    DWORD  set_id,
    DWORD  volume_hash,
    DWORD  provider_type,
    DWORD  extra_attrs,
    DWORD *out_snap_id) {
    VssSnapshotSetEntry *set;
    DWORD i;
    DWORD slot = VSS_MAX_SNAPSHOTS;
    DWORD merged_attrs;

    if (out_snap_id == NULL) {
        return E_POINTER;
    }
    set = vss_find_set(set_id);
    if (set == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (set->state != VSS_SS_PREPARING) {
        return VSS_E_BAD_STATE;
    }
    if (volume_hash == 0u) {
        return E_INVALIDARG;
    }
    if (provider_type == VSS_PROV_UNKNOWN || provider_type >= VSS_PROV_COUNT) {
        return VSS_E_PROVIDER_NOT_REGISTERED;
    }
    if (set->volume_count >= VSS_MAX_VOLUMES_PER_SET) {
        return VSS_E_MAXIMUM_NUMBER_OF_VOLUMES_REACHED;
    }
    merged_attrs = set->attrs | extra_attrs;
    if (!vss_attributes_are_compatible(merged_attrs)) {
        return E_INVALIDARG;
    }
    /* Reject duplicate volume within the same snapshot set. */
    for (i = 0u; i < set->volume_count; i++) {
        VssSnapshotEntry *existing = vss_find_snap(set->snap_ids[i]);
        if (existing != NULL && existing->volume_hash == volume_hash) {
            return VSS_E_OBJECT_ALREADY_EXISTS;
        }
    }
    for (i = 0u; i < VSS_MAX_SNAPSHOTS; i++) {
        if (!g_snaps[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == VSS_MAX_SNAPSHOTS) {
        return VSS_E_MAXIMUM_NUMBER_OF_SNAPSHOTS_REACHED;
    }

    vss_zero_bytes(&g_snaps[slot], sizeof(g_snaps[slot]));
    g_snaps[slot].in_use        = 1u;
    g_snaps[slot].snap_id       = g_next_snap_id++;
    g_snaps[slot].set_id        = set->set_id;
    g_snaps[slot].volume_hash   = volume_hash;
    g_snaps[slot].provider_type = provider_type;
    g_snaps[slot].attrs         = merged_attrs;
    g_snaps[slot].state         = VSS_SS_PREPARING;

    set->snap_ids[set->volume_count++] = g_snaps[slot].snap_id;
    *out_snap_id = g_snaps[slot].snap_id;
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_set_gather_writer_metadata(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    if (set == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (set->state != VSS_SS_PREPARING) {
        return VSS_E_BAD_STATE;
    }
    set->metadata_gathered = 1u;
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_set_prepare_for_backup(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    if (set == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (set->state != VSS_SS_PREPARING) {
        return VSS_E_BAD_STATE;
    }
    if (set->volume_count == 0u) {
        return VSS_E_BAD_STATE;
    }
    if ((set->attrs & VSS_VOLSNAP_ATTR_NO_WRITERS) == 0u && vss_any_writer_failed()) {
        return VSS_E_WRITERERROR_RETRYABLE;
    }
    if (!vss_internal_state_can_transition(set->state, VSS_SS_PREPARED)) {
        return VSS_E_BAD_STATE;
    }
    set->prepared_for_backup = 1u;
    set->state = VSS_SS_PREPARED;
    vss_set_all_snaps_state(set, VSS_SS_PREPARED);
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_set_do_snapshot_set(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    DWORD i;
    static const DWORD pipeline[] = {
        VSS_SS_PROCESSING_PRECOMMIT,
        VSS_SS_PRECOMMITTED,
        VSS_SS_PROCESSING_COMMIT,
        VSS_SS_COMMITTED,
        VSS_SS_PROCESSING_POSTCOMMIT,
        VSS_SS_POSTCOMMITTED,
        VSS_SS_PROCESSING_PREFINALCOMMIT,
        VSS_SS_PREFINALCOMMITTED,
        VSS_SS_PROCESSING_POSTFINALCOMMIT,
        VSS_SS_CREATED
    };
    DWORD steps = (DWORD)(sizeof(pipeline) / sizeof(pipeline[0]));

    if (set == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (set->state != VSS_SS_PREPARED || set->volume_count == 0u) {
        return VSS_E_BAD_STATE;
    }

    if ((set->attrs & VSS_VOLSNAP_ATTR_NO_WRITERS) == 0u && vss_any_writer_failed()) {
        set->state = VSS_SS_ABORTED;
        vss_set_all_snaps_state(set, VSS_SS_ABORTED);
        g_seq_counter++;
        return VSS_E_PROVIDER_VETO;
    }

    for (i = 0u; i < steps; i++) {
        if (!vss_internal_state_can_transition(set->state, pipeline[i])) {
            set->state = VSS_SS_ABORTED;
            vss_set_all_snaps_state(set, VSS_SS_ABORTED);
            return VSS_E_UNEXPECTED;
        }
        set->state = pipeline[i];
        vss_set_all_snaps_state(set, pipeline[i]);
    }

    /* Advance participating writers through backup completion wait state. */
    if ((set->attrs & VSS_VOLSNAP_ATTR_NO_WRITERS) == 0u) {
        for (i = 0u; i < VSS_MAX_WRITERS; i++) {
            if (g_writers[i].in_use && g_writers[i].state == VSS_WS_STABLE) {
                g_writers[i].state = VSS_WS_WAITING_FOR_BACKUP_COMPLETE;
            }
        }
    }

    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_set_abort(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    DWORD i;
    if (set == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (!vss_internal_state_can_transition(set->state, VSS_SS_ABORTED)) {
        return VSS_E_BAD_STATE;
    }
    set->state = VSS_SS_ABORTED;
    vss_set_all_snaps_state(set, VSS_SS_ABORTED);
    if ((set->attrs & VSS_VOLSNAP_ATTR_NO_WRITERS) == 0u) {
        for (i = 0u; i < VSS_MAX_WRITERS; i++) {
            if (g_writers[i].in_use &&
                !vss_internal_writer_is_failure(g_writers[i].state)) {
                g_writers[i].state = VSS_WS_STABLE;
            }
        }
    }
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_set_backup_complete(DWORD set_id, BYTE succeeded) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    DWORD i;
    if (set == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (succeeded > 1u) {
        return E_INVALIDARG;
    }
    if (set->state != VSS_SS_CREATED) {
        return VSS_E_BAD_STATE;
    }
    if (set->backup_completed) {
        return VSS_E_BAD_STATE;
    }
    set->backup_completed = 1u;
    set->backup_succeeded = succeeded;

    if ((set->attrs & VSS_VOLSNAP_ATTR_NO_WRITERS) == 0u) {
        for (i = 0u; i < VSS_MAX_WRITERS; i++) {
            if (g_writers[i].in_use &&
                g_writers[i].state == VSS_WS_WAITING_FOR_BACKUP_COMPLETE) {
                g_writers[i].state = VSS_WS_STABLE;
            }
        }
    }
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_set_delete(DWORD set_id, BYTE force_delete) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    DWORD i;
    if (set == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (force_delete > 1u) {
        return E_INVALIDARG;
    }
    if (!force_delete && (set->attrs & VSS_VOLSNAP_ATTR_PERSISTENT) != 0u &&
        set->state == VSS_SS_CREATED && !set->backup_completed) {
        return VSS_E_VOLUME_IN_USE;
    }
    if (!force_delete && !vss_internal_state_can_transition(set->state, VSS_SS_DELETED)) {
        return VSS_E_BAD_STATE;
    }
    for (i = 0u; i < set->volume_count; i++) {
        VssSnapshotEntry *snap = vss_find_snap(set->snap_ids[i]);
        if (snap != NULL) {
            snap->state = VSS_SS_DELETED;
            vss_zero_bytes(snap, sizeof(*snap));
        }
    }
    vss_zero_bytes(set, sizeof(*set));
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_delete_by_id(DWORD snap_id, BYTE force_delete) {
    VssSnapshotEntry *snap = vss_find_snap(snap_id);
    if (snap == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (force_delete > 1u) {
        return E_INVALIDARG;
    }
    if (!force_delete &&
        (snap->exposed_local || snap->exposed_remote)) {
        return VSS_E_VOLUME_IN_USE;
    }
    if (!force_delete && !vss_internal_state_can_transition(snap->state, VSS_SS_DELETED)) {
        return VSS_E_BAD_STATE;
    }
    vss_zero_bytes(snap, sizeof(*snap));
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_snapshot_expose(DWORD snap_id, BYTE local_exposure) {
    VssSnapshotEntry *snap = vss_find_snap(snap_id);
    if (snap == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (local_exposure > 1u) {
        return E_INVALIDARG;
    }
    if (snap->state != VSS_SS_CREATED) {
        return VSS_E_BAD_STATE;
    }
    snap->attrs &= ~VSS_VOLSNAP_ATTR_NOT_SURFACED;
    if (local_exposure) {
        snap->exposed_local = 1u;
        snap->attrs |= VSS_VOLSNAP_ATTR_EXPOSED_LOCALLY;
    } else {
        snap->exposed_remote = 1u;
        snap->attrs |= VSS_VOLSNAP_ATTR_EXPOSED_REMOTELY;
    }
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT DWORD vss_snapshot_set_get_state(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    return (set != NULL) ? set->state : VSS_SS_UNKNOWN;
}

WASM_EXPORT DWORD vss_snapshot_set_get_volume_count(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    return (set != NULL) ? set->volume_count : 0u;
}

WASM_EXPORT DWORD vss_snapshot_set_get_backup_type(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    return (set != NULL) ? set->backup_type : VSS_BT_UNDEFINED;
}

WASM_EXPORT DWORD vss_snapshot_set_get_context(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    return (set != NULL) ? set->context : 0u;
}

WASM_EXPORT DWORD vss_snapshot_set_get_attributes(DWORD set_id) {
    VssSnapshotSetEntry *set = vss_find_set(set_id);
    return (set != NULL) ? set->attrs : 0u;
}

WASM_EXPORT DWORD vss_snapshot_set_count(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < VSS_MAX_SNAPSHOT_SETS; i++) {
        if (g_sets[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD vss_snapshot_get_state(DWORD snap_id) {
    VssSnapshotEntry *snap = vss_find_snap(snap_id);
    return (snap != NULL) ? snap->state : VSS_SS_UNKNOWN;
}

WASM_EXPORT DWORD vss_snapshot_get_attributes(DWORD snap_id) {
    VssSnapshotEntry *snap = vss_find_snap(snap_id);
    return (snap != NULL) ? snap->attrs : 0u;
}

WASM_EXPORT DWORD vss_snapshot_get_volume_hash(DWORD snap_id) {
    VssSnapshotEntry *snap = vss_find_snap(snap_id);
    return (snap != NULL) ? snap->volume_hash : 0u;
}

WASM_EXPORT DWORD vss_snapshot_get_provider_type(DWORD snap_id) {
    VssSnapshotEntry *snap = vss_find_snap(snap_id);
    return (snap != NULL) ? snap->provider_type : VSS_PROV_UNKNOWN;
}

WASM_EXPORT DWORD vss_snapshot_get_set_id(DWORD snap_id) {
    VssSnapshotEntry *snap = vss_find_snap(snap_id);
    return (snap != NULL) ? snap->set_id : 0u;
}

/* ---- Writer status & metadata pool ---- */

WASM_EXPORT HRESULT vss_writer_register(
    DWORD  class_hash,
    DWORD  instance_hash,
    DWORD  backup_schema_mask,
    BYTE   supports_partial_file,
    DWORD *out_writer_id) {
    DWORD i;
    DWORD slot = VSS_MAX_WRITERS;

    if (out_writer_id == NULL) {
        return E_POINTER;
    }
    if (class_hash == 0u || instance_hash == 0u || supports_partial_file > 1u) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use &&
            g_writers[i].class_hash == class_hash &&
            g_writers[i].instance_hash == instance_hash) {
            return VSS_E_OBJECT_ALREADY_EXISTS;
        }
    }
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (!g_writers[i].in_use) {
            slot = i;
            break;
        }
    }
    if (slot == VSS_MAX_WRITERS) {
        return E_OUTOFMEMORY;
    }

    vss_zero_bytes(&g_writers[slot], sizeof(g_writers[slot]));
    g_writers[slot].in_use                = 1u;
    g_writers[slot].supports_partial_file = supports_partial_file;
    g_writers[slot].writer_id             = g_next_writer_id++;
    g_writers[slot].class_hash            = class_hash;
    g_writers[slot].instance_hash         = instance_hash;
    g_writers[slot].backup_schema         = backup_schema_mask;
    g_writers[slot].state                 = VSS_WS_STABLE;
    g_writers[slot].failure_hr            = S_OK;
    *out_writer_id                        = g_writers[slot].writer_id;
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_writer_unregister(DWORD writer_id) {
    VssWriterEntry *w = vss_find_writer(writer_id);
    if (w == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    vss_zero_bytes(w, sizeof(*w));
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT HRESULT vss_writer_set_state(DWORD writer_id, DWORD new_state, HRESULT failure_hr) {
    VssWriterEntry *w = vss_find_writer(writer_id);
    if (w == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (new_state >= VSS_WS_COUNT) {
        return E_INVALIDARG;
    }
    if (!vss_writer_state_can_transition(w->state, new_state)) {
        return VSS_E_BAD_STATE;
    }
    w->state = new_state;
    if (vss_internal_writer_is_failure(new_state)) {
        w->failure_hr = (failure_hr != S_OK) ? failure_hr : vss_writer_state_to_hresult(new_state);
    } else {
        w->failure_hr = S_OK;
    }
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT DWORD vss_writer_get_state(DWORD writer_id) {
    VssWriterEntry *w = vss_find_writer(writer_id);
    return (w != NULL) ? w->state : VSS_WS_UNKNOWN;
}

WASM_EXPORT HRESULT vss_writer_get_failure_hr(DWORD writer_id) {
    VssWriterEntry *w = vss_find_writer(writer_id);
    return (w != NULL) ? w->failure_hr : VSS_E_WRITER_STATUS_NOT_AVAILABLE;
}

WASM_EXPORT DWORD vss_writer_get_schema(DWORD writer_id) {
    VssWriterEntry *w = vss_find_writer(writer_id);
    return (w != NULL) ? w->backup_schema : VSS_BS_UNDEFINED;
}

WASM_EXPORT HRESULT vss_writer_add_component(
    DWORD writer_id,
    DWORD component_hash,
    BYTE  selectable,
    BYTE  selectable_for_backup) {
    VssWriterEntry *w = vss_find_writer(writer_id);
    DWORD i;
    if (w == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (component_hash == 0u || selectable > 1u || selectable_for_backup > 1u) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < w->comp_count; i++) {
        if (w->comps[i].in_use && w->comps[i].component_hash == component_hash) {
            return VSS_E_OBJECT_ALREADY_EXISTS;
        }
    }
    if (w->comp_count >= VSS_MAX_COMPS_PER_WRITER) {
        return E_OUTOFMEMORY;
    }
    w->comps[w->comp_count].in_use                = 1u;
    w->comps[w->comp_count].selectable            = selectable;
    w->comps[w->comp_count].selectable_for_backup = selectable_for_backup;
    w->comps[w->comp_count].selected              = 0u;
    w->comps[w->comp_count].component_hash        = component_hash;
    w->comp_count++;
    g_seq_counter++;
    return S_OK;
}

WASM_EXPORT DWORD vss_writer_get_component_count(DWORD writer_id) {
    VssWriterEntry *w = vss_find_writer(writer_id);
    return (w != NULL) ? w->comp_count : 0u;
}

WASM_EXPORT HRESULT vss_writer_set_component_selected(
    DWORD writer_id,
    DWORD component_hash,
    BYTE  selected) {
    VssWriterEntry *w = vss_find_writer(writer_id);
    DWORD i;
    if (w == NULL) {
        return VSS_E_OBJECT_NOT_FOUND;
    }
    if (selected > 1u) {
        return E_INVALIDARG;
    }
    for (i = 0u; i < w->comp_count; i++) {
        if (w->comps[i].in_use && w->comps[i].component_hash == component_hash) {
            if (!w->comps[i].selectable && !w->comps[i].selectable_for_backup) {
                return VSS_E_BAD_STATE;
            }
            w->comps[i].selected = selected;
            g_seq_counter++;
            return S_OK;
        }
    }
    return VSS_E_OBJECT_NOT_FOUND;
}

WASM_EXPORT DWORD vss_writer_count(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD vss_writer_count_in_state(DWORD state) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use && g_writers[i].state == state) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD vss_writer_count_failed(void) {
    DWORD i;
    DWORD count = 0u;
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use && vss_internal_writer_is_failure(g_writers[i].state)) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT BOOL vss_writer_is_all_stable(void) {
    DWORD i;
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use && g_writers[i].state != VSS_WS_STABLE) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT HRESULT vss_writer_notify_phase(DWORD phase) {
    DWORD i;
    DWORD target_state;
    switch (phase) {
    case VSS_PHASE_IDENTIFY:
    case VSS_PHASE_PREPARE_BACKUP:
    case VSS_PHASE_BACKUP_SHUTDOWN:
    case VSS_PHASE_PRE_RESTORE:
    case VSS_PHASE_POST_RESTORE:
        target_state = VSS_WS_STABLE;
        break;
    case VSS_PHASE_PREPARE_SNAPSHOT:
        target_state = VSS_WS_WAITING_FOR_FREEZE;
        break;
    case VSS_PHASE_FREEZE:
        target_state = VSS_WS_WAITING_FOR_THAW;
        break;
    case VSS_PHASE_THAW:
        target_state = VSS_WS_WAITING_FOR_POST_SNAPSHOT;
        break;
    case VSS_PHASE_POST_SNAPSHOT:
        target_state = VSS_WS_WAITING_FOR_BACKUP_COMPLETE;
        break;
    case VSS_PHASE_BACKUP_COMPLETE:
        target_state = VSS_WS_STABLE;
        break;
    default:
        return E_INVALIDARG;
    }

    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (!g_writers[i].in_use) {
            continue;
        }
        if (vss_internal_writer_is_failure(g_writers[i].state) &&
            phase != VSS_PHASE_BACKUP_SHUTDOWN) {
            return VSS_E_WRITERERROR_NONRETRYABLE;
        }
        if (!vss_writer_state_can_transition(g_writers[i].state, target_state)) {
            return VSS_E_BAD_STATE;
        }
    }
    for (i = 0u; i < VSS_MAX_WRITERS; i++) {
        if (g_writers[i].in_use) {
            g_writers[i].state = target_state;
            if (target_state == VSS_WS_STABLE) {
                g_writers[i].failure_hr = S_OK;
            }
        }
    }
    g_seq_counter++;
    return S_OK;
}
