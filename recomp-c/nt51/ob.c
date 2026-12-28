/*
 * NT 5.1 (Windows XP) Object Manager (base/ntos/ob)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/ob/obp.h:      OBP_MAX_DEFINED_OBJECT_TYPES (48),
 *                              OBJ_PROTECT_CLOSE, OBJ_AUDIT_OBJECT_CLOSE,
 *                              OBJ_HANDLE_ATTRIBUTES, KERNEL_HANDLE_MASK,
 *                              EncodeKernelHandle / DecodeKernelHandle
 *   - base/ntos/ob/obdir.c:    37-bucket OBJECT_DIRECTORY hash algorithm,
 *                              ObpLookupDirectoryEntry (move-to-front),
 *                              ObpInsertDirectoryEntry, ObpDeleteDirectoryEntry,
 *                              ObpLookupObjectName (path walk + reparse loop
 *                              bounded by OBJ_MAX_REPARSE_ATTEMPTS = 32)
 *   - base/ntos/ob/oblink.c:   ObpParseSymbolicLink, ObpCreateSymbolicLinkName
 *                              (drive letter DosDeviceDriveIndex 1..26),
 *                              ObpDeleteSymbolicLink
 *   - base/ntos/ob/obref.c:    ObfReferenceObject, ObReferenceObjectByPointer,
 *                              ObReferenceObjectByHandle, ObfDereferenceObject
 *   - base/ntos/ob/obhandle.c: per-process handle table alloc/lookup/dup/close,
 *                              granted-access checks, OBJ_PROTECT_CLOSE,
 *                              DUPLICATE_CLOSE_SOURCE / SAME_ACCESS / SAME_ATTRIBUTES
 *   - base/ntos/ob/obtype.c:   ObCreateObjectType validation and registry
 *   - base/ntos/inc/ob.h:      NUMBER_HASH_BUCKETS (37), OB_FLAG_*
 *   - base/ntos/inc/ex.h:      HANDLE_VALUE_INC (4)
 *   - public/sdk/inc/ntobapi.h: OBJ_NAME_PATH_SEPARATOR, OBJ_MAX_REPARSE_ATTEMPTS,
 *                               OBJECT_TYPE_*, DIRECTORY_*, SYMBOLIC_LINK_*,
 *                               DUPLICATE_*
 *   - public/ddk/inc/ntdef.h:  OBJ_INHERIT, OBJ_PERMANENT, OBJ_CASE_INSENSITIVE,
 *                              OBJ_KERNEL_HANDLE, OBJ_VALID_ATTRIBUTES
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint32_t ACCESS_MASK;
typedef uint32_t HANDLE;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL           ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_HANDLE         ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER      ((NTSTATUS)0xC000000D)
#define STATUS_ACCESS_DENIED          ((NTSTATUS)0xC0000022)
#define STATUS_BUFFER_TOO_SMALL       ((NTSTATUS)0xC0000023)
#define STATUS_OBJECT_TYPE_MISMATCH   ((NTSTATUS)0xC0000024)
#define STATUS_OBJECT_NAME_INVALID    ((NTSTATUS)0xC0000033)
#define STATUS_OBJECT_NAME_NOT_FOUND  ((NTSTATUS)0xC0000034)
#define STATUS_OBJECT_NAME_COLLISION  ((NTSTATUS)0xC0000035)
#define STATUS_OBJECT_PATH_INVALID    ((NTSTATUS)0xC0000039)
#define STATUS_OBJECT_PATH_NOT_FOUND  ((NTSTATUS)0xC000003A)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_HANDLE_NOT_CLOSABLE    ((NTSTATUS)0xC0000235)

/* ---- Object Manager constants ---- */

#define NUMBER_HASH_BUCKETS           37u
#define OBP_MAX_DEFINED_OBJECT_TYPES  48u
#define OBJ_MAX_REPARSE_ATTEMPTS      32u
#define OBJ_NAME_PATH_SEPARATOR       ((WCHAR)'\\')

#define OBJ_INHERIT                   0x00000002u
#define OBJ_AUDIT_OBJECT_CLOSE        0x00000004u
#define OBJ_PERMANENT                 0x00000010u
#define OBJ_EXCLUSIVE                 0x00000020u
#define OBJ_CASE_INSENSITIVE          0x00000040u
#define OBJ_KERNEL_HANDLE             0x00000200u
#define OBJ_VALID_ATTRIBUTES          0x000007F2u

#define OBJ_PROTECT_CLOSE             0x00000001u
#define OBJ_HANDLE_ATTRIBUTES         (OBJ_PROTECT_CLOSE | OBJ_INHERIT | OBJ_AUDIT_OBJECT_CLOSE)

#define OB_FLAG_NEW_OBJECT            0x01u
#define OB_FLAG_KERNEL_OBJECT         0x02u
#define OB_FLAG_CREATOR_INFO          0x04u
#define OB_FLAG_EXCLUSIVE_OBJECT      0x08u
#define OB_FLAG_PERMANENT_OBJECT      0x10u
#define OB_FLAG_DEFAULT_SECURITY_QUOTA 0x20u
#define OB_FLAG_SINGLE_HANDLE_ENTRY   0x40u
#define OB_FLAG_DELETED_INLINE        0x80u

#define HANDLE_VALUE_INC              4u
#define HANDLE_TAG_BITS               0x00000003u
#define KERNEL_HANDLE_MASK            0x80000000u

#define DUPLICATE_CLOSE_SOURCE        0x00000001u
#define DUPLICATE_SAME_ACCESS         0x00000002u
#define DUPLICATE_SAME_ATTRIBUTES     0x00000004u

#define OB_KERNEL_MODE                ((BYTE)0u)
#define OB_USER_MODE                  ((BYTE)1u)

#define STANDARD_RIGHTS_REQUIRED      0x000F0000u
#define OBJECT_TYPE_CREATE            0x0001u
#define OBJECT_TYPE_ALL_ACCESS        (STANDARD_RIGHTS_REQUIRED | 0x1u)
#define DIRECTORY_QUERY               0x0001u
#define DIRECTORY_TRAVERSE            0x0002u
#define DIRECTORY_CREATE_OBJECT       0x0004u
#define DIRECTORY_CREATE_SUBDIRECTORY 0x0008u
#define DIRECTORY_ALL_ACCESS          (STANDARD_RIGHTS_REQUIRED | 0xFu)
#define SYMBOLIC_LINK_QUERY           0x0001u
#define SYMBOLIC_LINK_ALL_ACCESS      (STANDARD_RIGHTS_REQUIRED | 0x1u)

#define GENERIC_READ                  0x80000000u
#define GENERIC_WRITE                 0x40000000u
#define GENERIC_EXECUTE               0x20000000u
#define GENERIC_ALL                   0x10000000u

/* ---- Static pool capacities ---- */

#define OBP_MAX_NAME_LEN              128u
#define OBP_MAX_PATH_LEN              512u
#define OBP_MAX_OBJECTS               512u
#define OBP_MAX_DIRECTORIES           64u
#define OBP_MAX_DIR_ENTRIES           512u
#define OBP_MAX_SYMLINKS              128u
#define OBP_MAX_PROCESSES             16u
#define OBP_MAX_HANDLES_PER_PROC      256u
#define OBP_IO_BUF_SIZE               2048u

#define OBP_INVALID_INDEX             0xFFFFFFFFu

/* Built-in object type indices (assigned during ObpInit) */
#define OBP_TYPE_INDEX_TYPE           1u
#define OBP_TYPE_INDEX_DIRECTORY      2u
#define OBP_TYPE_INDEX_SYMLINK        3u

/* Object body kinds */
#define OBP_BODY_GENERIC              0u
#define OBP_BODY_DIRECTORY            1u
#define OBP_BODY_SYMLINK              2u
#define OBP_BODY_TYPE                 3u

/* ---- Internal structures ---- */

typedef struct _OB_GENERIC_MAPPING {
    ACCESS_MASK GenericRead;
    ACCESS_MASK GenericWrite;
    ACCESS_MASK GenericExecute;
    ACCESS_MASK GenericAll;
} OB_GENERIC_MAPPING;

typedef struct _OB_OBJECT_TYPE {
    BOOLEAN InUse;
    BYTE SecurityRequired;
    BYTE MaintainHandleCount;
    BYTE Reserved;
    ULONG TypeIndex;
    ULONG InvalidAttributes;
    ACCESS_MASK ValidAccessMask;
    OB_GENERIC_MAPPING GenericMapping;
    ULONG DefaultPagedPoolCharge;
    ULONG DefaultNonPagedPoolCharge;
    ULONG TotalNumberOfObjects;
    ULONG TotalNumberOfHandles;
    ULONG HighWaterNumberOfObjects;
    ULONG HighWaterNumberOfHandles;
    USHORT NameLen;
    WCHAR Name[OBP_MAX_NAME_LEN];
} OB_OBJECT_TYPE;

typedef struct _OB_OBJECT_HEADER {
    BOOLEAN InUse;
    BYTE Flags;
    BYTE BodyKind;
    BYTE Reserved;
    ULONG TypeIndex;
    LONG PointerCount;
    LONG HandleCount;
    ULONG BodyIndex;      /* dir id, symlink id, or type index */
    ULONG DirectoryId;    /* parent directory id, or OBP_INVALID_INDEX */
    ULONG UserTag;        /* optional caller payload tag */
    USHORT NameLen;       /* length in WCHAR units */
    WCHAR Name[OBP_MAX_NAME_LEN];
} OB_OBJECT_HEADER;

typedef struct _OB_DIRECTORY_ENTRY {
    BOOLEAN InUse;
    BYTE Reserved[3];
    ULONG ChainLink;      /* next entry index or OBP_INVALID_INDEX */
    ULONG ObjectId;       /* index in g_Objects */
} OB_DIRECTORY_ENTRY;

typedef struct _OB_DIRECTORY {
    BOOLEAN InUse;
    BYTE Reserved[3];
    ULONG ObjectId;       /* owning object header index */
    ULONG HashBuckets[NUMBER_HASH_BUCKETS];
} OB_DIRECTORY;

typedef struct _OB_SYMLINK {
    BOOLEAN InUse;
    BYTE Reserved[3];
    ULONG ObjectId;
    ULONG DosDeviceDriveIndex; /* 1..26 for A:..Z:, 0 otherwise */
    USHORT TargetLen;          /* length in WCHAR units */
    WCHAR Target[OBP_MAX_PATH_LEN];
} OB_SYMLINK;

typedef struct _OB_HANDLE_ENTRY {
    BOOLEAN InUse;
    BYTE ObAttributes;    /* OBJ_INHERIT | OBJ_PROTECT_CLOSE | OBJ_AUDIT_OBJECT_CLOSE */
    USHORT Reserved;
    ULONG ObjectId;
    ACCESS_MASK GrantedAccess;
} OB_HANDLE_ENTRY;

typedef struct _OB_PROCESS_TABLE {
    BOOLEAN InUse;
    BYTE Reserved[3];
    ULONG HandleCount;
    OB_HANDLE_ENTRY Entries[OBP_MAX_HANDLES_PER_PROC];
} OB_PROCESS_TABLE;

/* ---- Global static pools ---- */

static BOOLEAN g_Initialized = FALSE;
static OB_OBJECT_TYPE g_Types[OBP_MAX_DEFINED_OBJECT_TYPES];
static OB_OBJECT_HEADER g_Objects[OBP_MAX_OBJECTS];
static OB_DIRECTORY g_Directories[OBP_MAX_DIRECTORIES];
static OB_DIRECTORY_ENTRY g_DirEntries[OBP_MAX_DIR_ENTRIES];
static OB_SYMLINK g_Symlinks[OBP_MAX_SYMLINKS];
/* Process 0 is always the kernel handle table (ObpKernelHandleTable). */
static OB_PROCESS_TABLE g_Processes[OBP_MAX_PROCESSES];

static ULONG g_RootDirId = OBP_INVALID_INDEX;
static ULONG g_ObjectTypesDirId = OBP_INVALID_INDEX;
static ULONG g_LastHashIndex = 0u;
static ULONG g_LastReparseCount = 0u;
static ULONG g_LastResolvedDirId = OBP_INVALID_INDEX;

/* Scratch IO buffer for JS/wasm callers (UTF-16LE or ASCII paths). */
static WCHAR g_IoBufA[OBP_IO_BUF_SIZE / 2u];
static WCHAR g_IoBufB[OBP_IO_BUF_SIZE / 2u];

/* ---- Freestanding memory helpers ---- */

static void ob_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n--) {
        *p++ = 0u;
    }
}

static void ob_wcopy(WCHAR *dst, const WCHAR *src, ULONG count) {
    ULONG i;
    for (i = 0u; i < count; i++) {
        dst[i] = src[i];
    }
}

static WCHAR ob_upcase(WCHAR ch) {
    if (ch >= (WCHAR)'a' && ch <= (WCHAR)'z') {
        return (WCHAR)(ch - (WCHAR)('a' - 'A'));
    }
    if (ch >= 0x00E0u && ch <= 0x00F6u) {
        return (WCHAR)(ch - 0x20u);
    }
    if (ch >= 0x00F8u && ch <= 0x00FEu) {
        return (WCHAR)(ch - 0x20u);
    }
    return ch;
}

/* Exact NT 5.1 obdir.c (lines 849-869) 37-bucket hash algorithm. */
static ULONG obp_hash_name_w(const WCHAR *name, ULONG wchar_len) {
    ULONG hash = 0u;
    ULONG i;
    for (i = 0u; i < wchar_len; i++) {
        WCHAR wch = name[i];
        hash += (hash << 1) + (hash >> 1);
        if (wch < (WCHAR)'a') {
            hash += (ULONG)wch;
        } else if (wch > (WCHAR)'z') {
            hash += (ULONG)ob_upcase(wch);
        } else {
            hash += (ULONG)(wch - (WCHAR)('a' - 'A'));
        }
    }
    return hash % NUMBER_HASH_BUCKETS;
}

static BOOLEAN ob_equal_w(const WCHAR *a, ULONG a_len,
                          const WCHAR *b, ULONG b_len,
                          BOOLEAN case_insensitive) {
    ULONG i;
    if (a_len != b_len) {
        return FALSE;
    }
    for (i = 0u; i < a_len; i++) {
        WCHAR ca = a[i];
        WCHAR cb = b[i];
        if (ca == cb) {
            continue;
        }
        if (case_insensitive && ob_upcase(ca) == ob_upcase(cb)) {
            continue;
        }
        return FALSE;
    }
    return TRUE;
}

static BOOLEAN ob_valid_type_index(ULONG type_idx) {
    return (type_idx > 0u &&
            type_idx < OBP_MAX_DEFINED_OBJECT_TYPES &&
            g_Types[type_idx].InUse);
}

static BOOLEAN ob_valid_object_id(ULONG obj_id) {
    return (obj_id < OBP_MAX_OBJECTS && g_Objects[obj_id].InUse);
}

static BOOLEAN ob_valid_dir_id(ULONG dir_id) {
    return (dir_id < OBP_MAX_DIRECTORIES && g_Directories[dir_id].InUse);
}

static BOOLEAN ob_valid_symlink_id(ULONG sym_id) {
    return (sym_id < OBP_MAX_SYMLINKS && g_Symlinks[sym_id].InUse);
}

static ACCESS_MASK ob_map_generic_mask(ACCESS_MASK desired,
                                       const OB_GENERIC_MAPPING *gm) {
    ACCESS_MASK mapped = desired;
    if (mapped & GENERIC_READ) {
        mapped &= ~GENERIC_READ;
        mapped |= gm->GenericRead;
    }
    if (mapped & GENERIC_WRITE) {
        mapped &= ~GENERIC_WRITE;
        mapped |= gm->GenericWrite;
    }
    if (mapped & GENERIC_EXECUTE) {
        mapped &= ~GENERIC_EXECUTE;
        mapped |= gm->GenericExecute;
    }
    if (mapped & GENERIC_ALL) {
        mapped &= ~GENERIC_ALL;
        mapped |= gm->GenericAll;
    }
    return mapped;
}

/* ---- Internal directory helpers ---- */

static ULONG obp_alloc_dir_entry(void) {
    ULONG i;
    for (i = 0u; i < OBP_MAX_DIR_ENTRIES; i++) {
        if (!g_DirEntries[i].InUse) {
            g_DirEntries[i].InUse = TRUE;
            g_DirEntries[i].ChainLink = OBP_INVALID_INDEX;
            g_DirEntries[i].ObjectId = OBP_INVALID_INDEX;
            return i;
        }
    }
    return OBP_INVALID_INDEX;
}

static void obp_free_dir_entry(ULONG entry_idx) {
    if (entry_idx < OBP_MAX_DIR_ENTRIES) {
        g_DirEntries[entry_idx].InUse = FALSE;
        g_DirEntries[entry_idx].ChainLink = OBP_INVALID_INDEX;
        g_DirEntries[entry_idx].ObjectId = OBP_INVALID_INDEX;
    }
}

static ULONG obp_alloc_directory_struct(void) {
    ULONG i, b;
    for (i = 0u; i < OBP_MAX_DIRECTORIES; i++) {
        if (!g_Directories[i].InUse) {
            g_Directories[i].InUse = TRUE;
            g_Directories[i].ObjectId = OBP_INVALID_INDEX;
            for (b = 0u; b < NUMBER_HASH_BUCKETS; b++) {
                g_Directories[i].HashBuckets[b] = OBP_INVALID_INDEX;
            }
            return i;
        }
    }
    return OBP_INVALID_INDEX;
}

static ULONG obp_alloc_symlink_struct(void) {
    ULONG i;
    for (i = 0u; i < OBP_MAX_SYMLINKS; i++) {
        if (!g_Symlinks[i].InUse) {
            g_Symlinks[i].InUse = TRUE;
            g_Symlinks[i].ObjectId = OBP_INVALID_INDEX;
            g_Symlinks[i].DosDeviceDriveIndex = 0u;
            g_Symlinks[i].TargetLen = 0u;
            return i;
        }
    }
    return OBP_INVALID_INDEX;
}

static ULONG obp_alloc_object_header(ULONG type_idx, BYTE flags, BYTE body_kind,
                                     ULONG body_idx, ULONG user_tag) {
    ULONG i;
    OB_OBJECT_TYPE *t;
    if (!ob_valid_type_index(type_idx)) {
        return OBP_INVALID_INDEX;
    }
    for (i = 0u; i < OBP_MAX_OBJECTS; i++) {
        if (!g_Objects[i].InUse) {
            OB_OBJECT_HEADER *oh = &g_Objects[i];
            oh->InUse = TRUE;
            oh->Flags = (BYTE)(flags | OB_FLAG_NEW_OBJECT);
            oh->BodyKind = body_kind;
            oh->Reserved = 0u;
            oh->TypeIndex = type_idx;
            oh->PointerCount = 1;
            oh->HandleCount = 0;
            oh->BodyIndex = body_idx;
            oh->DirectoryId = OBP_INVALID_INDEX;
            oh->UserTag = user_tag;
            oh->NameLen = 0u;

            t = &g_Types[type_idx];
            t->TotalNumberOfObjects++;
            if (t->TotalNumberOfObjects > t->HighWaterNumberOfObjects) {
                t->HighWaterNumberOfObjects = t->TotalNumberOfObjects;
            }
            return i;
        }
    }
    return OBP_INVALID_INDEX;
}

/*
 * Lookup a single component in a directory.
 * Implements exact move-to-front behavior from obdir.c lines 942-955.
 * Returns object id on hit, or OBP_INVALID_INDEX on miss.
 */
static ULONG obp_lookup_dir_entry_w(ULONG dir_id,
                                    const WCHAR *name,
                                    ULONG name_len,
                                    BOOLEAN case_insensitive) {
    OB_DIRECTORY *dir;
    ULONG hash;
    ULONG prev_idx = OBP_INVALID_INDEX;
    ULONG cur_idx;

    if (!ob_valid_dir_id(dir_id) || !name || name_len == 0u) {
        return OBP_INVALID_INDEX;
    }

    dir = &g_Directories[dir_id];
    hash = obp_hash_name_w(name, name_len);
    g_LastHashIndex = hash;

    cur_idx = dir->HashBuckets[hash];
    while (cur_idx != OBP_INVALID_INDEX) {
        OB_DIRECTORY_ENTRY *entry = &g_DirEntries[cur_idx];
        ULONG oid = entry->ObjectId;
        if (ob_valid_object_id(oid)) {
            OB_OBJECT_HEADER *oh = &g_Objects[oid];
            if (ob_equal_w(name, name_len, oh->Name, oh->NameLen, case_insensitive)) {
                /* Move matched entry to head of bucket chain. */
                if (prev_idx != OBP_INVALID_INDEX) {
                    g_DirEntries[prev_idx].ChainLink = entry->ChainLink;
                    entry->ChainLink = dir->HashBuckets[hash];
                    dir->HashBuckets[hash] = cur_idx;
                }
                return oid;
            }
        }
        prev_idx = cur_idx;
        cur_idx = entry->ChainLink;
    }

    return OBP_INVALID_INDEX;
}

static NTSTATUS obp_insert_dir_entry_w(ULONG dir_id,
                                       ULONG obj_id,
                                       const WCHAR *name,
                                       ULONG name_len) {
    ULONG i;
    ULONG hash;
    ULONG entry_idx;
    OB_DIRECTORY *dir;
    OB_OBJECT_HEADER *oh;

    if (!ob_valid_dir_id(dir_id) || !ob_valid_object_id(obj_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (!name || name_len == 0u || name_len >= OBP_MAX_NAME_LEN) {
        return STATUS_OBJECT_NAME_INVALID;
    }
    for (i = 0u; i < name_len; i++) {
        if (name[i] == OBJ_NAME_PATH_SEPARATOR) {
            return STATUS_OBJECT_NAME_INVALID;
        }
    }

    /* Check for collision (case-insensitive per NT default). */
    if (obp_lookup_dir_entry_w(dir_id, name, name_len, TRUE) != OBP_INVALID_INDEX) {
        return STATUS_OBJECT_NAME_COLLISION;
    }

    entry_idx = obp_alloc_dir_entry();
    if (entry_idx == OBP_INVALID_INDEX) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    dir = &g_Directories[dir_id];
    oh = &g_Objects[obj_id];
    hash = obp_hash_name_w(name, name_len);
    g_LastHashIndex = hash;

    g_DirEntries[entry_idx].ObjectId = obj_id;
    g_DirEntries[entry_idx].ChainLink = dir->HashBuckets[hash];
    dir->HashBuckets[hash] = entry_idx;

    oh->DirectoryId = dir_id;
    ob_wcopy(oh->Name, name, name_len);
    oh->Name[name_len] = 0u;
    oh->NameLen = (USHORT)name_len;
    oh->PointerCount++;
    return STATUS_SUCCESS;
}

static BOOLEAN obp_delete_dir_entry_w(ULONG dir_id,
                                      const WCHAR *name,
                                      ULONG name_len,
                                      BOOLEAN case_insensitive) {
    OB_DIRECTORY *dir;
    ULONG hash;
    ULONG prev_idx = OBP_INVALID_INDEX;
    ULONG cur_idx;

    if (!ob_valid_dir_id(dir_id) || !name || name_len == 0u) {
        return FALSE;
    }

    dir = &g_Directories[dir_id];
    hash = obp_hash_name_w(name, name_len);
    g_LastHashIndex = hash;

    cur_idx = dir->HashBuckets[hash];
    while (cur_idx != OBP_INVALID_INDEX) {
        OB_DIRECTORY_ENTRY *entry = &g_DirEntries[cur_idx];
        ULONG oid = entry->ObjectId;
        if (ob_valid_object_id(oid)) {
            OB_OBJECT_HEADER *oh = &g_Objects[oid];
            if (ob_equal_w(name, name_len, oh->Name, oh->NameLen, case_insensitive)) {
                if (prev_idx == OBP_INVALID_INDEX) {
                    dir->HashBuckets[hash] = entry->ChainLink;
                } else {
                    g_DirEntries[prev_idx].ChainLink = entry->ChainLink;
                }
                oh->DirectoryId = OBP_INVALID_INDEX;
                obp_free_dir_entry(cur_idx);
                if (oh->PointerCount > 0) {
                    oh->PointerCount--;
                }
                return TRUE;
            }
        }
        prev_idx = cur_idx;
        cur_idx = entry->ChainLink;
    }

    return FALSE;
}

static void obp_destroy_object_internal(ULONG obj_id) {
    OB_OBJECT_HEADER *oh = &g_Objects[obj_id];
    OB_OBJECT_TYPE *t = &g_Types[oh->TypeIndex];

    if (oh->BodyKind == OBP_BODY_DIRECTORY && ob_valid_dir_id(oh->BodyIndex)) {
        ULONG b;
        OB_DIRECTORY *dir = &g_Directories[oh->BodyIndex];
        for (b = 0u; b < NUMBER_HASH_BUCKETS; b++) {
            ULONG e = dir->HashBuckets[b];
            while (e != OBP_INVALID_INDEX) {
                ULONG next = g_DirEntries[e].ChainLink;
                obp_free_dir_entry(e);
                e = next;
            }
            dir->HashBuckets[b] = OBP_INVALID_INDEX;
        }
        dir->InUse = FALSE;
        dir->ObjectId = OBP_INVALID_INDEX;
    } else if (oh->BodyKind == OBP_BODY_SYMLINK && ob_valid_symlink_id(oh->BodyIndex)) {
        OB_SYMLINK *sl = &g_Symlinks[oh->BodyIndex];
        sl->InUse = FALSE;
        sl->ObjectId = OBP_INVALID_INDEX;
        sl->TargetLen = 0u;
        sl->DosDeviceDriveIndex = 0u;
    }

    if (t->InUse && t->TotalNumberOfObjects > 0u) {
        t->TotalNumberOfObjects--;
    }

    oh->InUse = FALSE;
    oh->PointerCount = 0;
    oh->HandleCount = 0;
    oh->DirectoryId = OBP_INVALID_INDEX;
    oh->NameLen = 0u;
}

static NTSTATUS obp_create_type_internal(ULONG fixed_index,
                                         const WCHAR *name,
                                         ULONG name_len,
                                         ULONG valid_access,
                                         ULONG invalid_attrs,
                                         const OB_GENERIC_MAPPING *gm,
                                         BYTE security_required,
                                         BYTE maintain_handle_count,
                                         ULONG paged_charge,
                                         ULONG nonpaged_charge,
                                         ULONG *out_type_idx) {
    ULONG i;
    ULONG slot = OBP_INVALID_INDEX;
    OB_OBJECT_TYPE *t;

    if (!name || name_len == 0u || name_len >= OBP_MAX_NAME_LEN) {
        return STATUS_INVALID_PARAMETER;
    }
    if (invalid_attrs & ~OBJ_VALID_ATTRIBUTES) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0u; i < name_len; i++) {
        if (name[i] == OBJ_NAME_PATH_SEPARATOR) {
            return STATUS_OBJECT_NAME_INVALID;
        }
    }

    /* Reject duplicate type name (case-insensitive per ObCreateObjectType). */
    for (i = 1u; i < OBP_MAX_DEFINED_OBJECT_TYPES; i++) {
        if (g_Types[i].InUse &&
            ob_equal_w(name, name_len, g_Types[i].Name, g_Types[i].NameLen, TRUE)) {
            return STATUS_OBJECT_NAME_COLLISION;
        }
    }

    if (fixed_index != OBP_INVALID_INDEX) {
        if (fixed_index == 0u || fixed_index >= OBP_MAX_DEFINED_OBJECT_TYPES ||
            g_Types[fixed_index].InUse) {
            return STATUS_INVALID_PARAMETER;
        }
        slot = fixed_index;
    } else {
        for (i = 1u; i < OBP_MAX_DEFINED_OBJECT_TYPES; i++) {
            if (!g_Types[i].InUse) {
                slot = i;
                break;
            }
        }
    }
    if (slot == OBP_INVALID_INDEX) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    t = &g_Types[slot];
    ob_zero(t, sizeof(*t));
    t->InUse = TRUE;
    t->TypeIndex = slot;
    t->SecurityRequired = security_required ? TRUE : FALSE;
    t->MaintainHandleCount = maintain_handle_count ? TRUE : FALSE;
    t->InvalidAttributes = invalid_attrs;
    t->ValidAccessMask = valid_access;
    if (gm) {
        t->GenericMapping = *gm;
    }
    t->DefaultPagedPoolCharge = paged_charge;
    t->DefaultNonPagedPoolCharge = nonpaged_charge;
    ob_wcopy(t->Name, name, name_len);
    t->Name[name_len] = 0u;
    t->NameLen = (USHORT)name_len;

    if (out_type_idx) {
        *out_type_idx = slot;
    }
    return STATUS_SUCCESS;
}

static NTSTATUS obp_create_directory_internal(ULONG parent_dir_id,
                                              const WCHAR *name,
                                              ULONG name_len,
                                              BYTE permanent,
                                              ULONG *out_dir_id,
                                              ULONG *out_obj_id) {
    ULONG dir_id;
    ULONG obj_id;
    BYTE flags = OB_FLAG_KERNEL_OBJECT;
    NTSTATUS st;

    if (permanent) {
        flags |= OB_FLAG_PERMANENT_OBJECT;
    }

    dir_id = obp_alloc_directory_struct();
    if (dir_id == OBP_INVALID_INDEX) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    obj_id = obp_alloc_object_header(OBP_TYPE_INDEX_DIRECTORY, flags,
                                     OBP_BODY_DIRECTORY, dir_id, 0u);
    if (obj_id == OBP_INVALID_INDEX) {
        g_Directories[dir_id].InUse = FALSE;
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    g_Directories[dir_id].ObjectId = obj_id;

    if (parent_dir_id != OBP_INVALID_INDEX && name && name_len > 0u) {
        st = obp_insert_dir_entry_w(parent_dir_id, obj_id, name, name_len);
        if (st != STATUS_SUCCESS) {
            obp_destroy_object_internal(obj_id);
            return st;
        }
    }

    if (out_dir_id) {
        *out_dir_id = dir_id;
    }
    if (out_obj_id) {
        *out_obj_id = obj_id;
    }
    return STATUS_SUCCESS;
}

/*
 * Check whether a symbolic link name is a drive letter like "C:" and
 * compute DosDeviceDriveIndex (1..26), matching ObpCreateSymbolicLinkName.
 */
static ULONG obp_calc_drive_index(const WCHAR *name, ULONG name_len) {
    WCHAR ch;
    if (name_len == 2u && name[1] == (WCHAR)':') {
        ch = ob_upcase(name[0]);
        if (ch >= (WCHAR)'A' && ch <= (WCHAR)'Z') {
            return (ULONG)(ch - (WCHAR)'A') + 1u;
        }
    }
    return 0u;
}

/* ---- Initialization ---- */

WASM_EXPORT void ObInit(void) {
    static const WCHAR type_name[] = { 'T','y','p','e' };
    static const WCHAR dir_name[]  = { 'D','i','r','e','c','t','o','r','y' };
    static const WCHAR sym_name[]  = { 'S','y','m','b','o','l','i','c','L','i','n','k' };
    static const WCHAR objtypes_dir[] = { 'O','b','j','e','c','t','T','y','p','e','s' };
    static const WCHAR dosdev_dir[]   = { 'D','o','s','D','e','v','i','c','e','s' };
    static const WCHAR device_dir[]   = { 'D','e','v','i','c','e' };
    static const WCHAR basenamed_dir[]= { 'B','a','s','e','N','a','m','e','d','O','b','j','e','c','t','s' };

    OB_GENERIC_MAPPING type_gm = {
        0x00020000u, 0x00020001u, 0x00020000u, OBJECT_TYPE_ALL_ACCESS
    };
    OB_GENERIC_MAPPING dir_gm = {
        0x00020003u, 0x0002000Cu, 0x00020003u, DIRECTORY_ALL_ACCESS
    };
    OB_GENERIC_MAPPING sym_gm = {
        0x00020001u, 0x00020000u, 0x00020001u, SYMBOLIC_LINK_ALL_ACCESS
    };

    ob_zero(g_Types, sizeof(g_Types));
    ob_zero(g_Objects, sizeof(g_Objects));
    ob_zero(g_Directories, sizeof(g_Directories));
    ob_zero(g_DirEntries, sizeof(g_DirEntries));
    ob_zero(g_Symlinks, sizeof(g_Symlinks));
    ob_zero(g_Processes, sizeof(g_Processes));
    g_LastHashIndex = 0u;
    g_LastReparseCount = 0u;
    g_LastResolvedDirId = OBP_INVALID_INDEX;

    /* Process 0 is always the system/kernel handle table. */
    g_Processes[0].InUse = TRUE;

    /* Built-in types: Type (1), Directory (2), SymbolicLink (3). */
    (void)obp_create_type_internal(OBP_TYPE_INDEX_TYPE, type_name, 4u,
                                   OBJECT_TYPE_ALL_ACCESS, 0u, &type_gm,
                                   TRUE, FALSE, 0u, 0u, NULL);
    (void)obp_create_type_internal(OBP_TYPE_INDEX_DIRECTORY, dir_name, 9u,
                                   DIRECTORY_ALL_ACCESS, 0u, &dir_gm,
                                   TRUE, FALSE, 0u, 0u, NULL);
    (void)obp_create_type_internal(OBP_TYPE_INDEX_SYMLINK, sym_name, 12u,
                                   SYMBOLIC_LINK_ALL_ACCESS, 0u, &sym_gm,
                                   TRUE, FALSE, 0u, 0u, NULL);

    /* Create root directory "\" and standard NT 5.1 subdirectories. */
    (void)obp_create_directory_internal(OBP_INVALID_INDEX, NULL, 0u, TRUE,
                                        &g_RootDirId, NULL);
    (void)obp_create_directory_internal(g_RootDirId, objtypes_dir, 11u, TRUE,
                                        &g_ObjectTypesDirId, NULL);
    (void)obp_create_directory_internal(g_RootDirId, dosdev_dir, 10u, TRUE,
                                        NULL, NULL);
    (void)obp_create_directory_internal(g_RootDirId, device_dir, 6u, TRUE,
                                        NULL, NULL);
    (void)obp_create_directory_internal(g_RootDirId, basenamed_dir, 16u, TRUE,
                                        NULL, NULL);

    g_Initialized = TRUE;
}

static void ob_ensure_init(void) {
    if (!g_Initialized) {
        ObInit();
    }
}

/* ---- IO scratch buffer exports ---- */

WASM_EXPORT uint32_t ObGetIoBufferA(void) {
    return (uint32_t)(uintptr_t)g_IoBufA;
}

WASM_EXPORT uint32_t ObGetIoBufferB(void) {
    return (uint32_t)(uintptr_t)g_IoBufB;
}

WASM_EXPORT uint32_t ObGetIoBufferSize(void) {
    return (uint32_t)sizeof(g_IoBufA);
}

WASM_EXPORT uint32_t ObGetRootDirectoryId(void) {
    ob_ensure_init();
    return g_RootDirId;
}

WASM_EXPORT uint32_t ObGetObjectTypesDirectoryId(void) {
    ob_ensure_init();
    return g_ObjectTypesDirId;
}

WASM_EXPORT uint32_t ObGetLastHashIndex(void) {
    return g_LastHashIndex;
}

WASM_EXPORT uint32_t ObGetLastReparseCount(void) {
    return g_LastReparseCount;
}

WASM_EXPORT uint32_t ObGetLastResolvedDirId(void) {
    return g_LastResolvedDirId;
}

/* ---- Hash exports ---- */

WASM_EXPORT uint32_t ObpHashNameUtf16(const uint16_t *name, uint32_t wchar_len) {
    if (!name || wchar_len == 0u) {
        return 0u;
    }
    return obp_hash_name_w(name, wchar_len);
}

WASM_EXPORT uint32_t ObpHashNameAscii(const char *name, uint32_t len) {
    ULONG i;
    ULONG hash = 0u;
    if (!name || len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        WCHAR wch = (WCHAR)(BYTE)name[i];
        hash += (hash << 1) + (hash >> 1);
        if (wch < (WCHAR)'a') {
            hash += (ULONG)wch;
        } else if (wch > (WCHAR)'z') {
            hash += (ULONG)ob_upcase(wch);
        } else {
            hash += (ULONG)(wch - (WCHAR)('a' - 'A'));
        }
    }
    return hash % NUMBER_HASH_BUCKETS;
}

/* ---- Object type exports ---- */

WASM_EXPORT int32_t ObCreateObjectTypeW(const uint16_t *name,
                                        uint32_t name_len,
                                        uint32_t valid_access,
                                        uint32_t invalid_attrs,
                                        uint32_t generic_read,
                                        uint32_t generic_write,
                                        uint32_t generic_execute,
                                        uint32_t generic_all,
                                        BYTE security_required,
                                        BYTE maintain_handle_count) {
    OB_GENERIC_MAPPING gm;
    ULONG type_idx = OBP_INVALID_INDEX;
    NTSTATUS st;

    ob_ensure_init();
    gm.GenericRead = generic_read;
    gm.GenericWrite = generic_write;
    gm.GenericExecute = generic_execute;
    gm.GenericAll = generic_all;

    st = obp_create_type_internal(OBP_INVALID_INDEX, name, name_len,
                                  valid_access, invalid_attrs, &gm,
                                  security_required, maintain_handle_count,
                                  0u, 0u, &type_idx);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    return (int32_t)type_idx;
}

WASM_EXPORT int32_t ObLookupObjectTypeW(const uint16_t *name,
                                        uint32_t name_len) {
    ULONG i;
    ob_ensure_init();
    if (!name || name_len == 0u) {
        return -1;
    }
    for (i = 1u; i < OBP_MAX_DEFINED_OBJECT_TYPES; i++) {
        if (g_Types[i].InUse &&
            ob_equal_w(name, name_len, g_Types[i].Name, g_Types[i].NameLen, TRUE)) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT uint32_t ObGetTypeObjectCount(uint32_t type_idx) {
    ob_ensure_init();
    if (!ob_valid_type_index(type_idx)) {
        return 0u;
    }
    return g_Types[type_idx].TotalNumberOfObjects;
}

WASM_EXPORT uint32_t ObGetTypeHandleCount(uint32_t type_idx) {
    ob_ensure_init();
    if (!ob_valid_type_index(type_idx)) {
        return 0u;
    }
    return g_Types[type_idx].TotalNumberOfHandles;
}

WASM_EXPORT uint32_t ObGetTypeHighWaterObjects(uint32_t type_idx) {
    ob_ensure_init();
    if (!ob_valid_type_index(type_idx)) {
        return 0u;
    }
    return g_Types[type_idx].HighWaterNumberOfObjects;
}

WASM_EXPORT uint32_t ObGetTypeHighWaterHandles(uint32_t type_idx) {
    ob_ensure_init();
    if (!ob_valid_type_index(type_idx)) {
        return 0u;
    }
    return g_Types[type_idx].HighWaterNumberOfHandles;
}

WASM_EXPORT uint32_t ObGetTypeCount(void) {
    ULONG i, count = 0u;
    ob_ensure_init();
    for (i = 1u; i < OBP_MAX_DEFINED_OBJECT_TYPES; i++) {
        if (g_Types[i].InUse) {
            count++;
        }
    }
    return count;
}

/* ---- Object header lifecycle & reference counting ---- */

WASM_EXPORT int32_t ObCreateObject(uint32_t type_idx,
                                   BYTE flags,
                                   uint32_t user_tag) {
    ULONG obj_id;
    ob_ensure_init();
    if (!ob_valid_type_index(type_idx)) {
        return STATUS_INVALID_PARAMETER;
    }
    obj_id = obp_alloc_object_header(type_idx, flags, OBP_BODY_GENERIC,
                                     OBP_INVALID_INDEX, user_tag);
    if (obj_id == OBP_INVALID_INDEX) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    return (int32_t)obj_id;
}

WASM_EXPORT int32_t ObReferenceObject(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return -1;
    }
    return ++g_Objects[obj_id].PointerCount;
}

WASM_EXPORT int32_t ObReferenceObjectByPointer(uint32_t obj_id,
                                               uint32_t expected_type_idx,
                                               BYTE access_mode) {
    OB_OBJECT_HEADER *oh;
    (void)access_mode;
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    oh = &g_Objects[obj_id];
    if (expected_type_idx != 0u && oh->TypeIndex != expected_type_idx) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    oh->PointerCount++;
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t ObDereferenceObject(uint32_t obj_id) {
    OB_OBJECT_HEADER *oh;
    LONG count;
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return -1;
    }
    oh = &g_Objects[obj_id];
    count = --oh->PointerCount;
    if (count <= 0) {
        if ((oh->Flags & OB_FLAG_PERMANENT_OBJECT) == 0u) {
            if (oh->DirectoryId != OBP_INVALID_INDEX && oh->NameLen > 0u) {
                (void)obp_delete_dir_entry_w(oh->DirectoryId, oh->Name, oh->NameLen, TRUE);
            }
            obp_destroy_object_internal(obj_id);
        }
        return 0;
    }
    return count;
}

WASM_EXPORT int32_t ObMakePermanentObject(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    g_Objects[obj_id].Flags |= OB_FLAG_PERMANENT_OBJECT;
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t ObMakeTemporaryObject(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    g_Objects[obj_id].Flags &= (BYTE)~OB_FLAG_PERMANENT_OBJECT;
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t ObGetObjectPointerCount(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return -1;
    }
    return g_Objects[obj_id].PointerCount;
}

WASM_EXPORT int32_t ObGetObjectHandleCount(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return -1;
    }
    return g_Objects[obj_id].HandleCount;
}

WASM_EXPORT uint32_t ObGetObjectTypeIndex(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return 0u;
    }
    return g_Objects[obj_id].TypeIndex;
}

WASM_EXPORT uint32_t ObGetObjectFlags(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return 0u;
    }
    return (uint32_t)g_Objects[obj_id].Flags;
}

WASM_EXPORT uint32_t ObGetObjectBodyIndex(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return OBP_INVALID_INDEX;
    }
    return g_Objects[obj_id].BodyIndex;
}

WASM_EXPORT uint32_t ObGetObjectUserTag(uint32_t obj_id) {
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return 0u;
    }
    return g_Objects[obj_id].UserTag;
}

/* ---- Directory exports ---- */

WASM_EXPORT int32_t ObCreateDirectoryW(uint32_t parent_dir_id,
                                       const uint16_t *name,
                                       uint32_t name_len,
                                       BYTE permanent) {
    ULONG dir_id = OBP_INVALID_INDEX;
    NTSTATUS st;
    ob_ensure_init();
    if (parent_dir_id != OBP_INVALID_INDEX && !ob_valid_dir_id(parent_dir_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    st = obp_create_directory_internal(parent_dir_id, name, name_len,
                                       permanent, &dir_id, NULL);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    return (int32_t)dir_id;
}

WASM_EXPORT int32_t ObInsertDirectoryEntryW(uint32_t dir_id,
                                            uint32_t obj_id,
                                            const uint16_t *name,
                                            uint32_t name_len) {
    ob_ensure_init();
    return obp_insert_dir_entry_w(dir_id, obj_id, name, name_len);
}

WASM_EXPORT int32_t ObLookupDirectoryEntryW(uint32_t dir_id,
                                            const uint16_t *name,
                                            uint32_t name_len,
                                            BYTE case_insensitive) {
    ULONG oid;
    ob_ensure_init();
    oid = obp_lookup_dir_entry_w(dir_id, name, name_len,
                                 case_insensitive ? TRUE : FALSE);
    if (oid == OBP_INVALID_INDEX) {
        return -1;
    }
    return (int32_t)oid;
}

WASM_EXPORT BYTE ObDeleteDirectoryEntryW(uint32_t dir_id,
                                         const uint16_t *name,
                                         uint32_t name_len,
                                         BYTE case_insensitive) {
    ob_ensure_init();
    return obp_delete_dir_entry_w(dir_id, name, name_len,
                                  case_insensitive ? TRUE : FALSE) ? TRUE : FALSE;
}

WASM_EXPORT uint32_t ObGetDirectoryBucketCount(uint32_t dir_id,
                                               uint32_t bucket) {
    ULONG count = 0u;
    ULONG cur;
    ob_ensure_init();
    if (!ob_valid_dir_id(dir_id) || bucket >= NUMBER_HASH_BUCKETS) {
        return 0u;
    }
    cur = g_Directories[dir_id].HashBuckets[bucket];
    while (cur != OBP_INVALID_INDEX) {
        count++;
        cur = g_DirEntries[cur].ChainLink;
    }
    return count;
}

WASM_EXPORT int32_t ObGetDirectoryBucketHeadObject(uint32_t dir_id,
                                                   uint32_t bucket) {
    ULONG cur;
    ob_ensure_init();
    if (!ob_valid_dir_id(dir_id) || bucket >= NUMBER_HASH_BUCKETS) {
        return -1;
    }
    cur = g_Directories[dir_id].HashBuckets[bucket];
    if (cur == OBP_INVALID_INDEX) {
        return -1;
    }
    return (int32_t)g_DirEntries[cur].ObjectId;
}

/* ---- Symbolic link & path resolution exports ---- */

WASM_EXPORT int32_t ObCreateSymbolicLinkW(uint32_t dir_id,
                                          const uint16_t *name,
                                          uint32_t name_len,
                                          const uint16_t *target,
                                          uint32_t target_len,
                                          BYTE permanent) {
    ULONG sym_id;
    ULONG obj_id;
    BYTE flags = OB_FLAG_KERNEL_OBJECT;
    NTSTATUS st;

    ob_ensure_init();
    if (!ob_valid_dir_id(dir_id) || !name || name_len == 0u ||
        !target || target_len == 0u || target_len >= OBP_MAX_PATH_LEN) {
        return STATUS_INVALID_PARAMETER;
    }
    if (permanent) {
        flags |= OB_FLAG_PERMANENT_OBJECT;
    }

    sym_id = obp_alloc_symlink_struct();
    if (sym_id == OBP_INVALID_INDEX) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    obj_id = obp_alloc_object_header(OBP_TYPE_INDEX_SYMLINK, flags,
                                     OBP_BODY_SYMLINK, sym_id, 0u);
    if (obj_id == OBP_INVALID_INDEX) {
        g_Symlinks[sym_id].InUse = FALSE;
        return STATUS_INSUFFICIENT_RESOURCES;
    }

    g_Symlinks[sym_id].ObjectId = obj_id;
    g_Symlinks[sym_id].DosDeviceDriveIndex = obp_calc_drive_index(name, name_len);
    ob_wcopy(g_Symlinks[sym_id].Target, target, target_len);
    g_Symlinks[sym_id].Target[target_len] = 0u;
    g_Symlinks[sym_id].TargetLen = (USHORT)target_len;

    st = obp_insert_dir_entry_w(dir_id, obj_id, name, name_len);
    if (st != STATUS_SUCCESS) {
        obp_destroy_object_internal(obj_id);
        return st;
    }
    return (int32_t)obj_id;
}

WASM_EXPORT int32_t ObQuerySymbolicLinkTargetW(uint32_t obj_id,
                                               uint16_t *out_buf,
                                               uint32_t out_max_chars) {
    OB_OBJECT_HEADER *oh;
    OB_SYMLINK *sl;
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    oh = &g_Objects[obj_id];
    if (oh->TypeIndex != OBP_TYPE_INDEX_SYMLINK || !ob_valid_symlink_id(oh->BodyIndex)) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }
    sl = &g_Symlinks[oh->BodyIndex];
    if (out_max_chars < sl->TargetLen) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (out_buf) {
        ob_wcopy(out_buf, sl->Target, sl->TargetLen);
        if (out_max_chars > sl->TargetLen) {
            out_buf[sl->TargetLen] = 0u;
        }
    }
    return (int32_t)sl->TargetLen;
}

WASM_EXPORT uint32_t ObGetSymbolicLinkDriveIndex(uint32_t obj_id) {
    OB_OBJECT_HEADER *oh;
    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return 0u;
    }
    oh = &g_Objects[obj_id];
    if (oh->TypeIndex != OBP_TYPE_INDEX_SYMLINK || !ob_valid_symlink_id(oh->BodyIndex)) {
        return 0u;
    }
    return g_Symlinks[oh->BodyIndex].DosDeviceDriveIndex;
}

/*
 * Multi-hop path lookup mirroring ObpLookupObjectName + ObpParseSymbolicLink.
 * - Starts from root directory if path begins with '\', or start_dir_id otherwise.
 * - Reparses symbolic links up to OBJ_MAX_REPARSE_ATTEMPTS (32) times;
 *   returns STATUS_OBJECT_NAME_NOT_FOUND when exhausted (matching obdir.c:2457).
 * - If follow_final_symlink is 0, stops and returns the final symbolic link object.
 * - Writes resolved object id to *out_obj_id if non-NULL.
 */
WASM_EXPORT int32_t ObLookupObjectPathW(uint32_t start_dir_id,
                                        const uint16_t *path,
                                        uint32_t path_len,
                                        BYTE case_insensitive,
                                        BYTE follow_final_symlink,
                                        uint32_t *out_obj_id) {
    static WCHAR work_a[OBP_MAX_PATH_LEN];
    static WCHAR work_b[OBP_MAX_PATH_LEN];
    WCHAR *cur_path = work_a;
    WCHAR *next_path = work_b;
    ULONG cur_len;
    ULONG reparse_left = OBJ_MAX_REPARSE_ATTEMPTS;
    BOOLEAN ci = case_insensitive ? TRUE : FALSE;

    ob_ensure_init();
    g_LastReparseCount = 0u;
    g_LastResolvedDirId = OBP_INVALID_INDEX;
    if (out_obj_id) {
        *out_obj_id = OBP_INVALID_INDEX;
    }
    if (!path || path_len == 0u || path_len >= OBP_MAX_PATH_LEN) {
        return STATUS_OBJECT_NAME_INVALID;
    }

    ob_wcopy(cur_path, path, path_len);
    cur_len = path_len;

    for (;;) {
        ULONG dir_id;
        ULONG pos = 0u;

        if (cur_len == 0u) {
            return STATUS_OBJECT_NAME_INVALID;
        }
        if (cur_path[0] == OBJ_NAME_PATH_SEPARATOR) {
            dir_id = g_RootDirId;
            while (pos < cur_len && cur_path[pos] == OBJ_NAME_PATH_SEPARATOR) {
                pos++;
            }
            if (pos >= cur_len) {
                /* Path is just "\" -> return root directory object. */
                g_LastResolvedDirId = g_RootDirId;
                if (out_obj_id) {
                    *out_obj_id = g_Directories[g_RootDirId].ObjectId;
                }
                return STATUS_SUCCESS;
            }
        } else {
            dir_id = (start_dir_id == OBP_INVALID_INDEX) ? g_RootDirId : start_dir_id;
            if (!ob_valid_dir_id(dir_id)) {
                return STATUS_INVALID_PARAMETER;
            }
        }

        for (;;) {
            ULONG comp_start = pos;
            ULONG comp_len;
            ULONG oid;
            OB_OBJECT_HEADER *oh;
            BOOLEAN has_more;

            while (pos < cur_len && cur_path[pos] != OBJ_NAME_PATH_SEPARATOR) {
                pos++;
            }
            comp_len = pos - comp_start;
            while (pos < cur_len && cur_path[pos] == OBJ_NAME_PATH_SEPARATOR) {
                pos++;
            }
            has_more = (pos < cur_len) ? TRUE : FALSE;

            if (comp_len == 0u) {
                continue;
            }

            oid = obp_lookup_dir_entry_w(dir_id, &cur_path[comp_start], comp_len, ci);
            if (oid == OBP_INVALID_INDEX) {
                return has_more ? STATUS_OBJECT_PATH_NOT_FOUND
                                : STATUS_OBJECT_NAME_NOT_FOUND;
            }
            oh = &g_Objects[oid];

            if (oh->BodyKind == OBP_BODY_SYMLINK) {
                if (!has_more && !follow_final_symlink) {
                    g_LastResolvedDirId = dir_id;
                    if (out_obj_id) {
                        *out_obj_id = oid;
                    }
                    return STATUS_SUCCESS;
                }
                /* Reparse through symbolic link target + remaining path. */
                if (--reparse_left == 0u) {
                    return STATUS_OBJECT_NAME_NOT_FOUND;
                }
                g_LastReparseCount++;

                {
                    OB_SYMLINK *sl = &g_Symlinks[oh->BodyIndex];
                    ULONG rem_len = cur_len - pos;
                    ULONG need_sep = (has_more && sl->TargetLen > 0u &&
                                      sl->Target[sl->TargetLen - 1u] != OBJ_NAME_PATH_SEPARATOR)
                                     ? 1u : 0u;
                    ULONG new_len = (ULONG)sl->TargetLen + need_sep + rem_len;
                    WCHAR *tmp;

                    if (new_len == 0u || new_len >= OBP_MAX_PATH_LEN) {
                        return STATUS_OBJECT_PATH_INVALID;
                    }
                    ob_wcopy(next_path, sl->Target, sl->TargetLen);
                    if (need_sep) {
                        next_path[sl->TargetLen] = OBJ_NAME_PATH_SEPARATOR;
                    }
                    if (rem_len > 0u) {
                        ob_wcopy(&next_path[sl->TargetLen + need_sep], &cur_path[pos], rem_len);
                    }
                    next_path[new_len] = 0u;
                    tmp = cur_path;
                    cur_path = next_path;
                    next_path = tmp;
                    cur_len = new_len;
                }
                break; /* Restart walk from root with reparsed path. */
            }

            if (has_more) {
                if (oh->BodyKind != OBP_BODY_DIRECTORY || !ob_valid_dir_id(oh->BodyIndex)) {
                    return STATUS_OBJECT_PATH_NOT_FOUND;
                }
                dir_id = oh->BodyIndex;
                continue;
            }

            /* Final component matched. */
            g_LastResolvedDirId = dir_id;
            if (out_obj_id) {
                *out_obj_id = oid;
            }
            return STATUS_SUCCESS;
        }
    }
}

/* ---- Per-process handle table exports ---- */

WASM_EXPORT int32_t ObCreateProcessTable(void) {
    ULONG i;
    ob_ensure_init();
    /* Slot 0 is reserved for the kernel handle table. */
    for (i = 1u; i < OBP_MAX_PROCESSES; i++) {
        if (!g_Processes[i].InUse) {
            ob_zero(&g_Processes[i], sizeof(g_Processes[i]));
            g_Processes[i].InUse = TRUE;
            return (int32_t)i;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT int32_t ObDestroyProcessTable(uint32_t proc_id) {
    ULONG i;
    ob_ensure_init();
    if (proc_id == 0u || proc_id >= OBP_MAX_PROCESSES || !g_Processes[proc_id].InUse) {
        return STATUS_INVALID_PARAMETER;
    }
    for (i = 0u; i < OBP_MAX_HANDLES_PER_PROC; i++) {
        if (g_Processes[proc_id].Entries[i].InUse) {
            OB_HANDLE_ENTRY *he = &g_Processes[proc_id].Entries[i];
            ULONG oid = he->ObjectId;
            he->InUse = FALSE;
            if (ob_valid_object_id(oid)) {
                OB_OBJECT_HEADER *oh = &g_Objects[oid];
                if (oh->HandleCount > 0) {
                    oh->HandleCount--;
                }
                if (g_Types[oh->TypeIndex].TotalNumberOfHandles > 0u) {
                    g_Types[oh->TypeIndex].TotalNumberOfHandles--;
                }
                (void)ObDereferenceObject(oid);
            }
        }
    }
    g_Processes[proc_id].HandleCount = 0u;
    g_Processes[proc_id].InUse = FALSE;
    return STATUS_SUCCESS;
}

static HANDLE obp_encode_handle(ULONG slot, BOOLEAN is_kernel) {
    HANDLE h = (HANDLE)((slot + 1u) * HANDLE_VALUE_INC);
    if (is_kernel) {
        h |= KERNEL_HANDLE_MASK;
    }
    return h;
}

static BOOLEAN obp_decode_handle(uint32_t input_proc_id,
                                 HANDLE handle,
                                 ULONG *out_proc_id,
                                 ULONG *out_slot) {
    BOOLEAN is_kernel = FALSE;
    ULONG raw = handle;
    ULONG slot;

    if (raw == 0u || raw == 0xFFFFFFFFu) {
        return FALSE;
    }
    if ((raw & KERNEL_HANDLE_MASK) != 0u) {
        is_kernel = TRUE;
        raw ^= KERNEL_HANDLE_MASK;
    }
    raw &= ~HANDLE_TAG_BITS;
    if (raw < HANDLE_VALUE_INC) {
        return FALSE;
    }
    slot = (raw / HANDLE_VALUE_INC) - 1u;
    if (slot >= OBP_MAX_HANDLES_PER_PROC) {
        return FALSE;
    }

    if (is_kernel) {
        *out_proc_id = 0u;
    } else {
        if (input_proc_id >= OBP_MAX_PROCESSES || !g_Processes[input_proc_id].InUse) {
            return FALSE;
        }
        *out_proc_id = input_proc_id;
    }
    *out_slot = slot;
    return TRUE;
}

WASM_EXPORT int32_t ObCreateHandle(uint32_t proc_id,
                                   uint32_t obj_id,
                                   uint32_t granted_access,
                                   uint32_t handle_attributes,
                                   uint32_t *out_handle) {
    ULONG target_proc = proc_id;
    BOOLEAN is_kernel = FALSE;
    OB_PROCESS_TABLE *pt;
    OB_OBJECT_HEADER *oh;
    OB_OBJECT_TYPE *t;
    ULONG i;

    ob_ensure_init();
    if (!ob_valid_object_id(obj_id)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (handle_attributes & OBJ_KERNEL_HANDLE) {
        target_proc = 0u;
        is_kernel = TRUE;
    } else if (target_proc == 0u) {
        is_kernel = TRUE;
    }
    if (target_proc >= OBP_MAX_PROCESSES || !g_Processes[target_proc].InUse) {
        return STATUS_INVALID_PARAMETER;
    }

    pt = &g_Processes[target_proc];
    for (i = 0u; i < OBP_MAX_HANDLES_PER_PROC; i++) {
        if (!pt->Entries[i].InUse) {
            oh = &g_Objects[obj_id];
            t = &g_Types[oh->TypeIndex];

            pt->Entries[i].InUse = TRUE;
            pt->Entries[i].ObAttributes = (BYTE)(handle_attributes & OBJ_HANDLE_ATTRIBUTES);
            pt->Entries[i].Reserved = 0u;
            pt->Entries[i].ObjectId = obj_id;
            pt->Entries[i].GrantedAccess = ob_map_generic_mask(granted_access, &t->GenericMapping);
            pt->HandleCount++;

            oh->HandleCount++;
            oh->PointerCount++;
            t->TotalNumberOfHandles++;
            if (t->TotalNumberOfHandles > t->HighWaterNumberOfHandles) {
                t->HighWaterNumberOfHandles = t->TotalNumberOfHandles;
            }
            if (out_handle) {
                *out_handle = obp_encode_handle(i, is_kernel);
            }
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INSUFFICIENT_RESOURCES;
}

WASM_EXPORT int32_t ObReferenceObjectByHandle(uint32_t proc_id,
                                              HANDLE handle,
                                              uint32_t desired_access,
                                              uint32_t expected_type_idx,
                                              BYTE access_mode,
                                              uint32_t *out_obj_id,
                                              uint32_t *out_granted_access) {
    ULONG actual_proc = 0u;
    ULONG slot = 0u;
    OB_HANDLE_ENTRY *he;
    OB_OBJECT_HEADER *oh;
    OB_OBJECT_TYPE *t;
    ACCESS_MASK mapped_desired;

    ob_ensure_init();
    if (!obp_decode_handle(proc_id, handle, &actual_proc, &slot)) {
        return STATUS_INVALID_HANDLE;
    }
    if (actual_proc == 0u && access_mode == OB_USER_MODE &&
        (handle & KERNEL_HANDLE_MASK) != 0u) {
        return STATUS_INVALID_HANDLE;
    }

    he = &g_Processes[actual_proc].Entries[slot];
    if (!he->InUse || !ob_valid_object_id(he->ObjectId)) {
        return STATUS_INVALID_HANDLE;
    }

    oh = &g_Objects[he->ObjectId];
    if (expected_type_idx != 0u && oh->TypeIndex != expected_type_idx) {
        return STATUS_OBJECT_TYPE_MISMATCH;
    }

    t = &g_Types[oh->TypeIndex];
    mapped_desired = ob_map_generic_mask(desired_access, &t->GenericMapping);
    if (access_mode == OB_USER_MODE &&
        ((~he->GrantedAccess) & mapped_desired) != 0u) {
        return STATUS_ACCESS_DENIED;
    }
    if (access_mode == OB_KERNEL_MODE && mapped_desired != 0u &&
        ((~he->GrantedAccess) & mapped_desired) != 0u) {
        return STATUS_ACCESS_DENIED;
    }

    oh->PointerCount++;
    if (out_obj_id) {
        *out_obj_id = he->ObjectId;
    }
    if (out_granted_access) {
        *out_granted_access = he->GrantedAccess;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t ObCloseHandle(uint32_t proc_id, HANDLE handle, BYTE force) {
    ULONG actual_proc = 0u;
    ULONG slot = 0u;
    OB_HANDLE_ENTRY *he;
    ULONG oid;
    OB_OBJECT_HEADER *oh;

    ob_ensure_init();
    if (!obp_decode_handle(proc_id, handle, &actual_proc, &slot)) {
        return STATUS_INVALID_HANDLE;
    }
    he = &g_Processes[actual_proc].Entries[slot];
    if (!he->InUse) {
        return STATUS_INVALID_HANDLE;
    }
    if ((he->ObAttributes & OBJ_PROTECT_CLOSE) != 0u && !force) {
        return STATUS_HANDLE_NOT_CLOSABLE;
    }

    oid = he->ObjectId;
    he->InUse = FALSE;
    he->ObAttributes = 0u;
    he->ObjectId = OBP_INVALID_INDEX;
    he->GrantedAccess = 0u;
    if (g_Processes[actual_proc].HandleCount > 0u) {
        g_Processes[actual_proc].HandleCount--;
    }

    if (ob_valid_object_id(oid)) {
        oh = &g_Objects[oid];
        if (oh->HandleCount > 0) {
            oh->HandleCount--;
        }
        if (g_Types[oh->TypeIndex].TotalNumberOfHandles > 0u) {
            g_Types[oh->TypeIndex].TotalNumberOfHandles--;
        }
        (void)ObDereferenceObject(oid);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t ObDuplicateObject(uint32_t src_proc_id,
                                      HANDLE src_handle,
                                      uint32_t dst_proc_id,
                                      uint32_t desired_access,
                                      uint32_t handle_attributes,
                                      uint32_t options,
                                      uint32_t *out_dst_handle) {
    ULONG actual_src_proc = 0u;
    ULONG src_slot = 0u;
    OB_HANDLE_ENTRY *src_entry;
    ULONG oid;
    ACCESS_MASK new_access;
    ULONG new_attrs;
    NTSTATUS st;

    ob_ensure_init();
    if (!obp_decode_handle(src_proc_id, src_handle, &actual_src_proc, &src_slot)) {
        return STATUS_INVALID_HANDLE;
    }
    src_entry = &g_Processes[actual_src_proc].Entries[src_slot];
    if (!src_entry->InUse || !ob_valid_object_id(src_entry->ObjectId)) {
        return STATUS_INVALID_HANDLE;
    }

    oid = src_entry->ObjectId;
    if (options & DUPLICATE_SAME_ACCESS) {
        new_access = src_entry->GrantedAccess;
    } else {
        ACCESS_MASK mapped = ob_map_generic_mask(desired_access,
                                                 &g_Types[g_Objects[oid].TypeIndex].GenericMapping);
        new_access = mapped;
    }

    if (options & DUPLICATE_SAME_ATTRIBUTES) {
        new_attrs = (ULONG)src_entry->ObAttributes;
    } else {
        new_attrs = handle_attributes & OBJ_HANDLE_ATTRIBUTES;
    }
    if (handle_attributes & OBJ_KERNEL_HANDLE) {
        new_attrs |= OBJ_KERNEL_HANDLE;
    }

    st = ObCreateHandle(dst_proc_id, oid, new_access, new_attrs, out_dst_handle);
    if (st == STATUS_SUCCESS && (options & DUPLICATE_CLOSE_SOURCE)) {
        (void)ObCloseHandle(src_proc_id, src_handle, FALSE);
    }
    return st;
}

WASM_EXPORT int32_t ObSetHandleFlags(uint32_t proc_id,
                                     HANDLE handle,
                                     BYTE inherit,
                                     BYTE protect_from_close) {
    ULONG actual_proc = 0u;
    ULONG slot = 0u;
    OB_HANDLE_ENTRY *he;
    BYTE attrs;

    ob_ensure_init();
    if (!obp_decode_handle(proc_id, handle, &actual_proc, &slot)) {
        return STATUS_INVALID_HANDLE;
    }
    he = &g_Processes[actual_proc].Entries[slot];
    if (!he->InUse) {
        return STATUS_INVALID_HANDLE;
    }
    attrs = (BYTE)(he->ObAttributes & ~(OBJ_INHERIT | OBJ_PROTECT_CLOSE));
    if (inherit) {
        attrs |= OBJ_INHERIT;
    }
    if (protect_from_close) {
        attrs |= OBJ_PROTECT_CLOSE;
    }
    he->ObAttributes = attrs;
    return STATUS_SUCCESS;
}

WASM_EXPORT int32_t ObGetHandleFlags(uint32_t proc_id, HANDLE handle) {
    ULONG actual_proc = 0u;
    ULONG slot = 0u;
    OB_HANDLE_ENTRY *he;

    ob_ensure_init();
    if (!obp_decode_handle(proc_id, handle, &actual_proc, &slot)) {
        return -1;
    }
    he = &g_Processes[actual_proc].Entries[slot];
    if (!he->InUse) {
        return -1;
    }
    return (int32_t)he->ObAttributes;
}

WASM_EXPORT uint32_t ObGetProcessHandleCount(uint32_t proc_id) {
    ob_ensure_init();
    if (proc_id >= OBP_MAX_PROCESSES || !g_Processes[proc_id].InUse) {
        return 0u;
    }
    return g_Processes[proc_id].HandleCount;
}

/* ---- Direct memory helper for JS callers ---- */

WASM_EXPORT uint32_t ObReadU32(uint32_t addr) {
    return *(const uint32_t *)(uintptr_t)addr;
}

WASM_EXPORT void ObWriteU32(uint32_t addr, uint32_t value) {
    *(uint32_t *)(uintptr_t)addr = value;
}

/* ---- Minimal diagnostic exports ---- */

WASM_EXPORT uint32_t ObGetActiveObjectCount(void) {
    ULONG i, count = 0u;
    ob_ensure_init();
    for (i = 0u; i < OBP_MAX_OBJECTS; i++) {
        if (g_Objects[i].InUse) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t ObGetHashBucketCountConst(void) {
    return NUMBER_HASH_BUCKETS;
}

WASM_EXPORT uint32_t ObGetMaxReparseAttemptsConst(void) {
    return OBJ_MAX_REPARSE_ATTEMPTS;
}
