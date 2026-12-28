/*
 * NT 5.1 (Windows XP SP1) DOS SHARE.EXE core module
 * ported to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/share/share.asm:
 *       On NT, SHARE.EXE itself is a stub exiting 0 via INT 21h/4Ch because
 *       file sharing and locking are enforced by the kernel / DOSkrnl.
 *   - base/mvdm/dos/v86/inc/filemode.inc:
 *       ACCESS_MASK (0x0F), OPEN_FOR_READ (0x00), OPEN_FOR_WRITE (0x01),
 *       OPEN_FOR_BOTH (0x02), EXEC_OPEN (0x03), SHARING_MASK (0xF0),
 *       SHARING_COMPAT (0x00), SHARING_DENY_BOTH (0x10),
 *       SHARING_DENY_WRITE (0x20), SHARING_DENY_READ (0x30),
 *       SHARING_DENY_NONE (0x40), SHARING_NET_FCB (0x70),
 *       SHARING_NO_INHERIT (0x80).
 *   - base/mvdm/dos/v86/inc/error.inc:
 *       error_invalid_handle (6), error_sharing_violation (32 / 0x20),
 *       error_lock_violation (33 / 0x21), error_sharing_buffer_exceeded (36 / 0x24),
 *       error_invalid_parameter (87 / 0x57).
 *   - base/mvdm/dos/v86/inc/lock.inc:
 *       LOCK_ALL (0), UNLOCK_ALL (1).
 *   - base/mvdm/dos/v86/doskrnl/dos/lock.asm:
 *       $LockOper (INT 21h/5Ch): AL=0 lock, AL=1 unlock,
 *       returns error_lock_violation (0x21) on conflict.
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static tables and scratch buffer (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- DOS constants (base/mvdm/dos/v86/inc/filemode.inc) ---- */

#define SHARE16_ACCESS_MASK         0x0Fu
#define SHARE16_OPEN_FOR_READ       0x00u
#define SHARE16_OPEN_FOR_WRITE      0x01u
#define SHARE16_OPEN_FOR_BOTH       0x02u
#define SHARE16_EXEC_OPEN           0x03u

#define SHARE16_SHARING_MASK        0x70u
#define SHARE16_SHARING_COMPAT      0x00u
#define SHARE16_SHARING_DENY_BOTH   0x10u
#define SHARE16_SHARING_DENY_WRITE  0x20u
#define SHARE16_SHARING_DENY_READ   0x30u
#define SHARE16_SHARING_DENY_NONE   0x40u
#define SHARE16_SHARING_NET_FCB     0x70u
#define SHARE16_SHARING_NO_INHERIT  0x80u

/* ---- DOS error codes (base/mvdm/dos/v86/inc/error.inc) ---- */

#define SHARE16_ERR_OK              0x00u
#define SHARE16_ERR_INVALID_FUNC    0x01u
#define SHARE16_ERR_INVALID_HANDLE  0x06u
#define SHARE16_ERR_SHARING_VIOL    0x20u /* error_sharing_violation = 32 */
#define SHARE16_ERR_LOCK_VIOL       0x21u /* error_lock_violation = 33 */
#define SHARE16_ERR_BUFFER_EXCEEDED 0x24u /* error_sharing_buffer_exceeded = 36 */
#define SHARE16_ERR_INVALID_PARAM   0x57u /* error_invalid_parameter = 87 */

/* ---- INT 21h/5Ch lock ops (base/mvdm/dos/v86/inc/lock.inc) ---- */

#define SHARE16_LOCK_OP             0u /* LOCK_ALL */
#define SHARE16_UNLOCK_OP           1u /* UNLOCK_ALL */

/* ---- SHARE.EXE defaults and static table capacities ---- */

#define SHARE16_DEFAULT_F_SPACE     2048u
#define SHARE16_DEFAULT_L_LOCKS     20u
#define SHARE16_MIN_F_SPACE         1u
#define SHARE16_MAX_F_SPACE         65535u
#define SHARE16_MIN_L_LOCKS         1u
#define SHARE16_MAX_L_LOCKS_VALID   500u

#define SHARE16_MAX_FILES           32u
#define SHARE16_MAX_LOCKS           64u
#define SHARE16_SCRATCH_SIZE        512u
#define SHARE16_INVALID_HANDLE      0xFFFFFFFFu

/* ---- Internal static state ---- */

typedef struct {
    uint32_t path_hash;
    uint32_t owner_psp;
    uint8_t  access_mode;
    uint8_t  share_mode;
    uint8_t  in_use;
    uint8_t  reserved;
} ShareFileEntry;

typedef struct {
    uint32_t path_hash;
    uint32_t handle;
    uint32_t owner_psp;
    uint32_t offset;
    uint32_t length;
    uint8_t  in_use;
    uint8_t  pad0;
    uint8_t  pad1;
    uint8_t  pad2;
} ShareLockEntry;

static ShareFileEntry g_files[SHARE16_MAX_FILES];
static ShareLockEntry g_locks[SHARE16_MAX_LOCKS];
static uint8_t        g_scratch[SHARE16_SCRATCH_SIZE];

static uint32_t g_f_space = SHARE16_DEFAULT_F_SPACE;
static uint32_t g_l_locks = SHARE16_DEFAULT_L_LOCKS;
static uint32_t g_last_error = SHARE16_ERR_OK;

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t normalize_access(uint32_t mode) {
    uint32_t acc = mode & SHARE16_ACCESS_MASK;
    if (acc == SHARE16_EXEC_OPEN) {
        return SHARE16_OPEN_FOR_READ;
    }
    return acc;
}

static uint32_t normalize_share(uint32_t mode) {
    return (mode & SHARE16_SHARING_MASK) >> 4;
}

static uint32_t is_valid_access(uint32_t acc) {
    return (acc <= SHARE16_OPEN_FOR_BOTH) ? 1u : 0u;
}

static uint32_t is_valid_share(uint32_t sh) {
    /* 0=COMPAT, 1=DENY_ALL, 2=DENY_WRITE, 3=DENY_READ, 4=DENY_NONE */
    return (sh <= 4u) ? 1u : 0u;
}

static uint32_t wants_read(uint32_t acc) {
    return (acc == SHARE16_OPEN_FOR_READ || acc == SHARE16_OPEN_FOR_BOTH) ? 1u : 0u;
}

static uint32_t wants_write(uint32_t acc) {
    return (acc == SHARE16_OPEN_FOR_WRITE || acc == SHARE16_OPEN_FOR_BOTH) ? 1u : 0u;
}

static uint32_t denies_read(uint32_t sh) {
    /* 1=DENY_ALL, 3=DENY_READ */
    return (sh == 1u || sh == 3u) ? 1u : 0u;
}

static uint32_t denies_write(uint32_t sh) {
    /* 1=DENY_ALL, 2=DENY_WRITE */
    return (sh == 1u || sh == 2u) ? 1u : 0u;
}

static uint32_t ranges_overlap(uint32_t a_off, uint32_t a_len,
                               uint32_t b_off, uint32_t b_len) {
    if (a_len == 0u || b_len == 0u) {
        return 0u;
    }
    if (a_off < b_off) {
        return (a_len > (b_off - a_off)) ? 1u : 0u;
    }
    return (b_len > (a_off - b_off)) ? 1u : 0u;
}

static uint32_t active_lock_cap(void) {
    if (g_l_locks == 0u) {
        return SHARE16_DEFAULT_L_LOCKS;
    }
    if (g_l_locks > SHARE16_MAX_LOCKS) {
        return SHARE16_MAX_LOCKS;
    }
    return g_l_locks;
}

static uint32_t count_used_locks(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < SHARE16_MAX_LOCKS; i++) {
        if (g_locks[i].in_use != 0u) {
            n++;
        }
    }
    return n;
}

static uint32_t count_used_files(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < SHARE16_MAX_FILES; i++) {
        if (g_files[i].in_use != 0u) {
            n++;
        }
    }
    return n;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - (uint8_t)('a' - 'A'));
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

/* ---- Exported state and scratch helpers ---- */

WASM_EXPORT void share16_reset(void) {
    zero_bytes((uint8_t *)g_files, (uint32_t)sizeof(g_files));
    zero_bytes((uint8_t *)g_locks, (uint32_t)sizeof(g_locks));
    zero_bytes(g_scratch, (uint32_t)sizeof(g_scratch));
    g_f_space = SHARE16_DEFAULT_F_SPACE;
    g_l_locks = SHARE16_DEFAULT_L_LOCKS;
    g_last_error = SHARE16_ERR_OK;
}

WASM_EXPORT uint32_t share16_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t share16_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t share16_get_scratch_size(void) {
    return SHARE16_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t share16_get_f_space(void) {
    return g_f_space;
}

WASM_EXPORT uint32_t share16_get_l_locks(void) {
    return g_l_locks;
}

WASM_EXPORT uint32_t share16_get_max_files(void) {
    return SHARE16_MAX_FILES;
}

WASM_EXPORT uint32_t share16_get_max_locks(void) {
    return SHARE16_MAX_LOCKS;
}

WASM_EXPORT uint32_t share16_get_open_count(void) {
    return count_used_files();
}

WASM_EXPORT uint32_t share16_get_lock_count(void) {
    return count_used_locks();
}

/* ---- 1. DOS INT 21h/3Dh share/access compatibility matrix ---- */

/*
 * Check compatibility between an existing open and a requested open.
 * exist_acc / new_acc: 0=READ, 1=WRITE, 2=RW (3=EXEC_OPEN treated as READ)
 * exist_sh / new_sh:   0=COMPAT, 1=DENY_ALL, 2=DENY_WRITE, 3=DENY_READ, 4=DENY_NONE
 * same_psp:            1 if owner PSP matches, 0 otherwise
 * Returns 0 if allowed, 0x20 (error_sharing_violation) on conflict,
 * or 0x57 (error_invalid_parameter) if mode indices are out of range.
 */
WASM_EXPORT uint32_t share16_check_matrix(uint8_t exist_acc, uint8_t exist_sh,
                                          uint8_t new_acc, uint8_t new_sh,
                                          uint8_t same_psp) {
    uint32_t ea = normalize_access((uint32_t)exist_acc);
    uint32_t na = normalize_access((uint32_t)new_acc);
    uint32_t es = (uint32_t)exist_sh;
    uint32_t ns = (uint32_t)new_sh;

    if (!is_valid_access(ea) || !is_valid_access(na) ||
        !is_valid_share(es) || !is_valid_share(ns)) {
        return SHARE16_ERR_INVALID_PARAM;
    }

    /* Compatibility mode rules (DOS 3.x+ SHARE.EXE). */
    if (es == 0u || ns == 0u) {
        if (es == 0u && ns == 0u && same_psp != 0u) {
            return SHARE16_ERR_OK;
        }
        return SHARE16_ERR_SHARING_VIOL;
    }

    /* Explicit sharing modes: check both directions symmetrically. */
    if ((wants_read(na) && denies_read(es)) ||
        (wants_write(na) && denies_write(es)) ||
        (wants_read(ea) && denies_read(ns)) ||
        (wants_write(ea) && denies_write(ns))) {
        return SHARE16_ERR_SHARING_VIOL;
    }

    return SHARE16_ERR_OK;
}

/*
 * Check compatibility using raw INT 21h/3Dh AL open mode bytes
 * (low nibble = access mode, bits 4..6 = share mode, bit 7 = no-inherit).
 */
WASM_EXPORT uint32_t share16_check_open_mode(uint8_t exist_mode,
                                             uint8_t new_mode,
                                             uint8_t same_psp) {
    uint32_t ea = normalize_access((uint32_t)exist_mode);
    uint32_t es = normalize_share((uint32_t)exist_mode);
    uint32_t na = normalize_access((uint32_t)new_mode);
    uint32_t ns = normalize_share((uint32_t)new_mode);

    return share16_check_matrix((uint8_t)ea, (uint8_t)es,
                                (uint8_t)na, (uint8_t)ns, same_psp);
}

/* ---- 2. File-sharing entry slot table (up to 32 open file records) ---- */

WASM_EXPORT uint32_t share16_check_file_conflict(uint32_t path_hash,
                                                 uint32_t owner_psp,
                                                 uint8_t open_mode) {
    uint32_t i;
    uint32_t na = normalize_access((uint32_t)open_mode);
    uint32_t ns = normalize_share((uint32_t)open_mode);

    if (!is_valid_access(na) || !is_valid_share(ns)) {
        g_last_error = SHARE16_ERR_INVALID_PARAM;
        return SHARE16_ERR_INVALID_PARAM;
    }

    for (i = 0u; i < SHARE16_MAX_FILES; i++) {
        if (g_files[i].in_use == 0u || g_files[i].path_hash != path_hash) {
            continue;
        }
        uint8_t same_psp = (g_files[i].owner_psp == owner_psp) ? 1u : 0u;
        uint32_t rc = share16_check_matrix(g_files[i].access_mode,
                                           g_files[i].share_mode,
                                           (uint8_t)na, (uint8_t)ns, same_psp);
        if (rc != SHARE16_ERR_OK) {
            g_last_error = rc;
            return rc;
        }
    }

    g_last_error = SHARE16_ERR_OK;
    return SHARE16_ERR_OK;
}

/*
 * Open a file record in the slot table.
 * Returns slot handle (0..31) on success, or 0xFFFFFFFF on failure
 * (check share16_get_last_error() for 0x20, 0x24, or 0x57).
 */
WASM_EXPORT uint32_t share16_open_file(uint32_t path_hash,
                                       uint32_t owner_psp,
                                       uint8_t open_mode) {
    uint32_t rc;
    uint32_t i;
    uint32_t free_idx = SHARE16_INVALID_HANDLE;

    rc = share16_check_file_conflict(path_hash, owner_psp, open_mode);
    if (rc != SHARE16_ERR_OK) {
        return SHARE16_INVALID_HANDLE;
    }

    for (i = 0u; i < SHARE16_MAX_FILES; i++) {
        if (g_files[i].in_use == 0u) {
            free_idx = i;
            break;
        }
    }
    if (free_idx == SHARE16_INVALID_HANDLE) {
        g_last_error = SHARE16_ERR_BUFFER_EXCEEDED;
        return SHARE16_INVALID_HANDLE;
    }

    g_files[free_idx].path_hash = path_hash;
    g_files[free_idx].owner_psp = owner_psp;
    g_files[free_idx].access_mode = (uint8_t)normalize_access((uint32_t)open_mode);
    g_files[free_idx].share_mode = (uint8_t)normalize_share((uint32_t)open_mode);
    g_files[free_idx].in_use = 1u;
    g_files[free_idx].reserved = 0u;

    g_last_error = SHARE16_ERR_OK;
    return free_idx;
}

/*
 * Close a file record and release all byte-range locks owned by that handle.
 * Returns 0 on success, 0x06 (error_invalid_handle) if invalid/closed.
 */
WASM_EXPORT uint32_t share16_close_file(uint32_t handle) {
    uint32_t i;

    if (handle >= SHARE16_MAX_FILES || g_files[handle].in_use == 0u) {
        g_last_error = SHARE16_ERR_INVALID_HANDLE;
        return SHARE16_ERR_INVALID_HANDLE;
    }

    for (i = 0u; i < SHARE16_MAX_LOCKS; i++) {
        if (g_locks[i].in_use != 0u && g_locks[i].handle == handle) {
            zero_bytes((uint8_t *)&g_locks[i], (uint32_t)sizeof(ShareLockEntry));
        }
    }

    zero_bytes((uint8_t *)&g_files[handle], (uint32_t)sizeof(ShareFileEntry));
    g_last_error = SHARE16_ERR_OK;
    return SHARE16_ERR_OK;
}

WASM_EXPORT uint32_t share16_get_file_hash(uint32_t handle) {
    if (handle >= SHARE16_MAX_FILES || g_files[handle].in_use == 0u) {
        return 0u;
    }
    return g_files[handle].path_hash;
}

WASM_EXPORT uint32_t share16_get_file_psp(uint32_t handle) {
    if (handle >= SHARE16_MAX_FILES || g_files[handle].in_use == 0u) {
        return 0u;
    }
    return g_files[handle].owner_psp;
}

WASM_EXPORT uint32_t share16_get_file_mode(uint32_t handle) {
    if (handle >= SHARE16_MAX_FILES || g_files[handle].in_use == 0u) {
        return 0u;
    }
    return (uint32_t)g_files[handle].access_mode |
           ((uint32_t)g_files[handle].share_mode << 4);
}

/* ---- 3. Byte-range lock table (INT 21h/5Ch) ---- */

/*
 * Lock a byte range on an open file handle.
 * Returns 0 on success, 0x06 on invalid handle, 0x21 on overlap conflict,
 * or 0x24 (error_sharing_buffer_exceeded) if the lock table cap is full.
 */
WASM_EXPORT uint32_t share16_lock_range(uint32_t handle, uint32_t owner_psp,
                                        uint32_t offset, uint32_t length) {
    uint32_t i;
    uint32_t path_hash;
    uint32_t free_idx = SHARE16_INVALID_HANDLE;
    uint32_t cap = active_lock_cap();

    if (handle >= SHARE16_MAX_FILES || g_files[handle].in_use == 0u) {
        g_last_error = SHARE16_ERR_INVALID_HANDLE;
        return SHARE16_ERR_INVALID_HANDLE;
    }
    if (g_files[handle].owner_psp != owner_psp) {
        g_last_error = SHARE16_ERR_INVALID_HANDLE;
        return SHARE16_ERR_INVALID_HANDLE;
    }

    /* DOS treats a 0-length lock as a no-op success. */
    if (length == 0u) {
        g_last_error = SHARE16_ERR_OK;
        return SHARE16_ERR_OK;
    }

    path_hash = g_files[handle].path_hash;

    /* Check overlap against all existing locks on the same file. */
    for (i = 0u; i < SHARE16_MAX_LOCKS; i++) {
        if (g_locks[i].in_use == 0u || g_locks[i].path_hash != path_hash) {
            continue;
        }
        if (ranges_overlap(g_locks[i].offset, g_locks[i].length,
                           offset, length) != 0u) {
            g_last_error = SHARE16_ERR_LOCK_VIOL;
            return SHARE16_ERR_LOCK_VIOL;
        }
    }

    if (count_used_locks() >= cap) {
        g_last_error = SHARE16_ERR_BUFFER_EXCEEDED;
        return SHARE16_ERR_BUFFER_EXCEEDED;
    }

    for (i = 0u; i < SHARE16_MAX_LOCKS; i++) {
        if (g_locks[i].in_use == 0u) {
            free_idx = i;
            break;
        }
    }
    if (free_idx == SHARE16_INVALID_HANDLE) {
        g_last_error = SHARE16_ERR_BUFFER_EXCEEDED;
        return SHARE16_ERR_BUFFER_EXCEEDED;
    }

    g_locks[free_idx].path_hash = path_hash;
    g_locks[free_idx].handle = handle;
    g_locks[free_idx].owner_psp = owner_psp;
    g_locks[free_idx].offset = offset;
    g_locks[free_idx].length = length;
    g_locks[free_idx].in_use = 1u;
    g_locks[free_idx].pad0 = 0u;
    g_locks[free_idx].pad1 = 0u;
    g_locks[free_idx].pad2 = 0u;

    g_last_error = SHARE16_ERR_OK;
    return SHARE16_ERR_OK;
}

/*
 * Unlock an exact matching byte range (handle, owner_psp, offset, length).
 * Returns 0 on success, 0x06 on invalid handle, 0x21 if no matching lock.
 */
WASM_EXPORT uint32_t share16_unlock_range(uint32_t handle, uint32_t owner_psp,
                                          uint32_t offset, uint32_t length) {
    uint32_t i;

    if (handle >= SHARE16_MAX_FILES || g_files[handle].in_use == 0u) {
        g_last_error = SHARE16_ERR_INVALID_HANDLE;
        return SHARE16_ERR_INVALID_HANDLE;
    }
    if (g_files[handle].owner_psp != owner_psp) {
        g_last_error = SHARE16_ERR_INVALID_HANDLE;
        return SHARE16_ERR_INVALID_HANDLE;
    }

    if (length == 0u) {
        g_last_error = SHARE16_ERR_OK;
        return SHARE16_ERR_OK;
    }

    for (i = 0u; i < SHARE16_MAX_LOCKS; i++) {
        if (g_locks[i].in_use == 0u) {
            continue;
        }
        if (g_locks[i].handle == handle &&
            g_locks[i].owner_psp == owner_psp &&
            g_locks[i].offset == offset &&
            g_locks[i].length == length) {
            zero_bytes((uint8_t *)&g_locks[i], (uint32_t)sizeof(ShareLockEntry));
            g_last_error = SHARE16_ERR_OK;
            return SHARE16_ERR_OK;
        }
    }

    g_last_error = SHARE16_ERR_LOCK_VIOL;
    return SHARE16_ERR_LOCK_VIOL;
}

/*
 * INT 21h/5Ch dispatcher: AL=0 lock, AL=1 unlock.
 */
WASM_EXPORT uint32_t share16_lock_op(uint8_t op, uint32_t handle,
                                     uint32_t owner_psp,
                                     uint32_t offset, uint32_t length) {
    if (op == SHARE16_LOCK_OP) {
        return share16_lock_range(handle, owner_psp, offset, length);
    }
    if (op == SHARE16_UNLOCK_OP) {
        return share16_unlock_range(handle, owner_psp, offset, length);
    }
    g_last_error = SHARE16_ERR_INVALID_FUNC;
    return SHARE16_ERR_INVALID_FUNC;
}

/*
 * Check whether an I/O access to [offset, offset+length) from (handle, psp)
 * conflicts with any lock owned by a different handle/PSP on the same file.
 * Returns 0 if allowed, 0x06 on invalid handle, 0x21 on lock violation.
 */
WASM_EXPORT uint32_t share16_check_io_lock(uint32_t handle, uint32_t owner_psp,
                                           uint32_t offset, uint32_t length) {
    uint32_t i;
    uint32_t path_hash;

    if (handle >= SHARE16_MAX_FILES || g_files[handle].in_use == 0u) {
        g_last_error = SHARE16_ERR_INVALID_HANDLE;
        return SHARE16_ERR_INVALID_HANDLE;
    }
    if (length == 0u) {
        g_last_error = SHARE16_ERR_OK;
        return SHARE16_ERR_OK;
    }

    path_hash = g_files[handle].path_hash;
    for (i = 0u; i < SHARE16_MAX_LOCKS; i++) {
        if (g_locks[i].in_use == 0u || g_locks[i].path_hash != path_hash) {
            continue;
        }
        if (g_locks[i].handle == handle && g_locks[i].owner_psp == owner_psp) {
            continue;
        }
        if (ranges_overlap(g_locks[i].offset, g_locks[i].length,
                           offset, length) != 0u) {
            g_last_error = SHARE16_ERR_LOCK_VIOL;
            return SHARE16_ERR_LOCK_VIOL;
        }
    }

    g_last_error = SHARE16_ERR_OK;
    return SHARE16_ERR_OK;
}

/* ---- 4. SHARE.EXE command-line switch validator (/F:space /L:locks) ---- */

WASM_EXPORT uint32_t share16_validate_switches(uint32_t f_space,
                                               uint32_t l_locks) {
    if (f_space < SHARE16_MIN_F_SPACE || f_space > SHARE16_MAX_F_SPACE) {
        g_last_error = SHARE16_ERR_INVALID_PARAM;
        return SHARE16_ERR_INVALID_PARAM;
    }
    if (l_locks < SHARE16_MIN_L_LOCKS || l_locks > SHARE16_MAX_L_LOCKS_VALID) {
        g_last_error = SHARE16_ERR_INVALID_PARAM;
        return SHARE16_ERR_INVALID_PARAM;
    }
    g_last_error = SHARE16_ERR_OK;
    return SHARE16_ERR_OK;
}

/*
 * Parse SHARE.EXE command line at (ptr, len) in WASM linear memory.
 * Accepts whitespace-separated /F:<1..65535> and /L:<1..500> (case-insensitive).
 * Omitted switches keep defaults (/F:2048, /L:20).
 * Returns 0 on success, or 0x57 (error_invalid_parameter) on invalid syntax/range.
 */
WASM_EXPORT uint32_t share16_parse_switches(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t pos = 0u;
    uint32_t f_space = SHARE16_DEFAULT_F_SPACE;
    uint32_t l_locks = SHARE16_DEFAULT_L_LOCKS;

    if (len > 0u && ptr == 0u) {
        g_last_error = SHARE16_ERR_INVALID_PARAM;
        return SHARE16_ERR_INVALID_PARAM;
    }

    while (pos < len) {
        uint8_t sw;
        uint32_t val = 0u;
        uint32_t digits = 0u;

        while (pos < len && is_space(s[pos]) != 0u) {
            pos++;
        }
        if (pos >= len) {
            break;
        }

        if (s[pos] != (uint8_t)'/') {
            g_last_error = SHARE16_ERR_INVALID_PARAM;
            return SHARE16_ERR_INVALID_PARAM;
        }
        pos++;
        if (pos >= len) {
            g_last_error = SHARE16_ERR_INVALID_PARAM;
            return SHARE16_ERR_INVALID_PARAM;
        }

        sw = ascii_upper(s[pos]);
        pos++;

        if ((sw != (uint8_t)'F' && sw != (uint8_t)'L') ||
            pos >= len || s[pos] != (uint8_t)':') {
            g_last_error = SHARE16_ERR_INVALID_PARAM;
            return SHARE16_ERR_INVALID_PARAM;
        }
        pos++;

        while (pos < len && is_space(s[pos]) == 0u && s[pos] != (uint8_t)'/') {
            uint8_t ch = s[pos];
            if (ch < (uint8_t)'0' || ch > (uint8_t)'9') {
                g_last_error = SHARE16_ERR_INVALID_PARAM;
                return SHARE16_ERR_INVALID_PARAM;
            }
            val = (val * 10u) + (uint32_t)(ch - (uint8_t)'0');
            if (val > SHARE16_MAX_F_SPACE) {
                g_last_error = SHARE16_ERR_INVALID_PARAM;
                return SHARE16_ERR_INVALID_PARAM;
            }
            digits++;
            pos++;
        }

        if (digits == 0u) {
            g_last_error = SHARE16_ERR_INVALID_PARAM;
            return SHARE16_ERR_INVALID_PARAM;
        }

        if (sw == (uint8_t)'F') {
            if (val < SHARE16_MIN_F_SPACE || val > SHARE16_MAX_F_SPACE) {
                g_last_error = SHARE16_ERR_INVALID_PARAM;
                return SHARE16_ERR_INVALID_PARAM;
            }
            f_space = val;
        } else {
            if (val < SHARE16_MIN_L_LOCKS || val > SHARE16_MAX_L_LOCKS_VALID) {
                g_last_error = SHARE16_ERR_INVALID_PARAM;
                return SHARE16_ERR_INVALID_PARAM;
            }
            l_locks = val;
        }
    }

    g_f_space = f_space;
    g_l_locks = l_locks;
    g_last_error = SHARE16_ERR_OK;
    return SHARE16_ERR_OK;
}
