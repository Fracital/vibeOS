/*
 * NT 5.1 (Windows XP SP1) NTVDM DOS Kernel Helper Core
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/inc/arena.inc:
 *       arena STRUC (16 bytes), arena_signature_normal (0x4D 'M'),
 *       arena_signature_end (0x5A 'Z'), arena_owner_system (0),
 *       FIRST_FIT (0), BEST_FIT (1), LAST_FIT (2), HIGH_FIRST (0x80),
 *       HIGH_ONLY (0x40), STRAT_MASK (0x3F)
 *   - base/mvdm/dos/v86/doskrnl/dos/alloc.asm:
 *       arena_next, check_signature, Coalesce, $ALLOC, $SETBLOCK,
 *       $DEALLOC, arena_free_process
 *   - base/mvdm/dos/v86/inc/pdb.inc:
 *       Process_data_block STRUC (256 bytes), FilPerProc (20),
 *       PDB_Exit_Call (0x00), PDB_block_len (0x02), PDB_CPM_Call (0x05),
 *       PDB_Parent_PID (0x16), PDB_JFN_Table (0x18), PDB_environ (0x2C),
 *       PDB_JFN_Length (0x32), PDB_JFN_Pointer (0x34), PDB_Next_PDB (0x38),
 *       PDB_Version (0x40), PDB_Call_system (0x50), PDB_FCB1 (0x5C),
 *       PDB_FCB2 (0x6C), PDB_TAIL (0x80)
 *   - base/mvdm/dos/v86/doskrnl/dos/misc.asm:
 *       $CREATE_PROCESS_DATA_BLOCK (INT 20h, CALL FAR CP/M stub,
 *       INT 21h/RETF stub, JFN table init, version 5.00)
 *   - base/mvdm/dos/v86/inc/cpmfcb.inc:
 *       sys_fcb STRUC (fcb_drive, fcb_name[8], fcb_ext[3], ...)
 *   - base/mvdm/dos/v86/inc/dossym.inc:
 *       FCHK (1), FDELIM (2), FSPCHK (4), FFCB (8)
 *   - base/mvdm/dos/v86/doskrnl/dos/fcb.asm:
 *       MakeFcb, GetCharType, CharType table, DELIM, SPCHK
 *   - base/mvdm/dos/v86/inc/dirent.inc:
 *       DIR_TIME (bits 0-4 sec/2, 5-10 min, 11-15 hour),
 *       DIR_DATE (bits 0-4 day, 5-8 month, 9-15 year-1980)
 *   - base/mvdm/dos/v86/inc/error.inc:
 *       error_* (0x01..0x5A), errCLASS_* (1..13), errACT_* (1..7),
 *       errLOC_* (1..5)
 *   - base/mvdm/dos/v86/doskrnl/dos/dostab.asm:
 *       ERR_TABLE_21, ERR_TABLE_24, ErrMap24
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static pools (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Memory helpers (avoid libc memset/memcpy imports) ---- */

static void mem_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void mem_fill(uint8_t *dst, uint8_t val, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = val;
    }
}

static void mem_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ---- Static scratch buffer for JS linear-memory interop ---- */

#define DOS_SCRATCH_SIZE 4096u
static uint8_t g_scratch[DOS_SCRATCH_SIZE];

WASM_EXPORT uint32_t dos_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t dos_get_scratch_size(void) {
    return DOS_SCRATCH_SIZE;
}

/* =========================================================================
 * 1. DOS Error Codes & Extended Error Tables
 *    (base/mvdm/dos/v86/inc/error.inc, doskrnl/dos/dostab.asm)
 * ========================================================================= */

#define DOS_ERR_INVALID_FUNCTION        1u
#define DOS_ERR_FILE_NOT_FOUND          2u
#define DOS_ERR_PATH_NOT_FOUND          3u
#define DOS_ERR_TOO_MANY_OPEN_FILES     4u
#define DOS_ERR_ACCESS_DENIED           5u
#define DOS_ERR_INVALID_HANDLE          6u
#define DOS_ERR_ARENA_TRASHED           7u
#define DOS_ERR_NOT_ENOUGH_MEMORY       8u
#define DOS_ERR_INVALID_BLOCK           9u
#define DOS_ERR_BAD_ENVIRONMENT         10u
#define DOS_ERR_BAD_FORMAT              11u
#define DOS_ERR_INVALID_ACCESS          12u
#define DOS_ERR_INVALID_DATA            13u
/* 14 reserved in error.inc */
#define DOS_ERR_INVALID_DRIVE           15u
#define DOS_ERR_CURRENT_DIRECTORY       16u
#define DOS_ERR_NOT_SAME_DEVICE         17u
#define DOS_ERR_NO_MORE_FILES           18u
#define DOS_ERR_WRITE_PROTECT           19u
#define DOS_ERR_BAD_UNIT                20u
#define DOS_ERR_NOT_READY               21u
#define DOS_ERR_BAD_COMMAND             22u
#define DOS_ERR_CRC                     23u
#define DOS_ERR_BAD_LENGTH              24u
#define DOS_ERR_SEEK                    25u
#define DOS_ERR_NOT_DOS_DISK            26u
#define DOS_ERR_SECTOR_NOT_FOUND        27u
#define DOS_ERR_OUT_OF_PAPER            28u
#define DOS_ERR_WRITE_FAULT             29u
#define DOS_ERR_READ_FAULT              30u
#define DOS_ERR_GEN_FAILURE             31u
#define DOS_ERR_SHARING_VIOLATION       32u
#define DOS_ERR_LOCK_VIOLATION          33u
#define DOS_ERR_WRONG_DISK              34u
#define DOS_ERR_FCB_UNAVAILABLE         35u
#define DOS_ERR_SHARING_BUFFER_EXCEEDED 36u
#define DOS_ERR_CODE_PAGE_MISMATCHED    37u
#define DOS_ERR_HANDLE_EOF              38u
#define DOS_ERR_HANDLE_DISK_FULL        39u
#define DOS_ERR_NOT_SUPPORTED           50u
#define DOS_ERR_NET_ACCESS_DENIED       65u
#define DOS_ERR_FILE_EXISTS             80u
#define DOS_ERR_DUP_FCB                 81u
#define DOS_ERR_CANNOT_MAKE             82u
#define DOS_ERR_FAIL_I24                83u
#define DOS_ERR_OUT_OF_STRUCTURES       84u
#define DOS_ERR_ALREADY_ASSIGNED        85u
#define DOS_ERR_INVALID_PASSWORD        86u
#define DOS_ERR_INVALID_PARAMETER       87u
#define DOS_ERR_NET_WRITE_FAULT         88u
#define DOS_ERR_SYS_COMP_NOT_LOADED     90u

/* errCLASS_* (inc/error.inc) */
#define ERR_CLASS_OUTRES   1u
#define ERR_CLASS_TEMPSIT  2u
#define ERR_CLASS_AUTH     3u
#define ERR_CLASS_INTRN    4u
#define ERR_CLASS_HRDFAIL  5u
#define ERR_CLASS_SYSFAIL  6u
#define ERR_CLASS_APPERR   7u
#define ERR_CLASS_NOTFND   8u
#define ERR_CLASS_BADFMT   9u
#define ERR_CLASS_LOCKED   10u
#define ERR_CLASS_MEDIA    11u
#define ERR_CLASS_ALREADY  12u
#define ERR_CLASS_UNK      13u

/* errACT_* (inc/error.inc) */
#define ERR_ACT_RETRY   1u
#define ERR_ACT_DLYRET  2u
#define ERR_ACT_USER    3u
#define ERR_ACT_ABORT   4u
#define ERR_ACT_PANIC   5u
#define ERR_ACT_IGNORE  6u
#define ERR_ACT_INTRET  7u

/* errLOC_* (inc/error.inc) */
#define ERR_LOC_UNK     1u
#define ERR_LOC_DISK    2u
#define ERR_LOC_NET     3u
#define ERR_LOC_SERDEV  4u
#define ERR_LOC_MEM     5u
#define ERR_LOC_CALLSPEC 0xFFu

/* Combined ERR_TABLE_21 + ERR_TABLE_24 entries (dos/dostab.asm) */
typedef struct {
    uint8_t err;
    uint8_t err_class;
    uint8_t action;
    uint8_t locus;
} DosErrEntry;

static const DosErrEntry g_err_table[] = {
    /* ERR_TABLE_21 */
    { DOS_ERR_INVALID_FUNCTION,        ERR_CLASS_APPERR,  ERR_ACT_ABORT,  ERR_LOC_CALLSPEC },
    { DOS_ERR_FILE_NOT_FOUND,          ERR_CLASS_NOTFND,  ERR_ACT_USER,   ERR_LOC_DISK },
    { DOS_ERR_PATH_NOT_FOUND,          ERR_CLASS_NOTFND,  ERR_ACT_USER,   ERR_LOC_DISK },
    { DOS_ERR_TOO_MANY_OPEN_FILES,     ERR_CLASS_OUTRES,  ERR_ACT_ABORT,  ERR_LOC_UNK },
    { DOS_ERR_ACCESS_DENIED,           ERR_CLASS_AUTH,    ERR_ACT_USER,   ERR_LOC_CALLSPEC },
    { DOS_ERR_INVALID_HANDLE,          ERR_CLASS_APPERR,  ERR_ACT_ABORT,  ERR_LOC_UNK },
    { DOS_ERR_ARENA_TRASHED,           ERR_CLASS_APPERR,  ERR_ACT_PANIC,  ERR_LOC_MEM },
    { DOS_ERR_NOT_ENOUGH_MEMORY,       ERR_CLASS_OUTRES,  ERR_ACT_ABORT,  ERR_LOC_MEM },
    { DOS_ERR_INVALID_BLOCK,           ERR_CLASS_APPERR,  ERR_ACT_ABORT,  ERR_LOC_MEM },
    { DOS_ERR_BAD_ENVIRONMENT,         ERR_CLASS_APPERR,  ERR_ACT_ABORT,  ERR_LOC_MEM },
    { DOS_ERR_BAD_FORMAT,              ERR_CLASS_BADFMT,  ERR_ACT_USER,   ERR_LOC_UNK },
    { DOS_ERR_INVALID_ACCESS,          ERR_CLASS_APPERR,  ERR_ACT_ABORT,  ERR_LOC_UNK },
    { DOS_ERR_INVALID_DATA,            ERR_CLASS_BADFMT,  ERR_ACT_ABORT,  ERR_LOC_UNK },
    { DOS_ERR_INVALID_DRIVE,           ERR_CLASS_NOTFND,  ERR_ACT_USER,   ERR_LOC_DISK },
    { DOS_ERR_CURRENT_DIRECTORY,       ERR_CLASS_AUTH,    ERR_ACT_USER,   ERR_LOC_DISK },
    { DOS_ERR_NOT_SAME_DEVICE,         ERR_CLASS_UNK,     ERR_ACT_USER,   ERR_LOC_DISK },
    { DOS_ERR_NO_MORE_FILES,           ERR_CLASS_NOTFND,  ERR_ACT_USER,   ERR_LOC_DISK },
    { DOS_ERR_FILE_EXISTS,             ERR_CLASS_ALREADY, ERR_ACT_USER,   ERR_LOC_DISK },
    { DOS_ERR_SHARING_VIOLATION,       ERR_CLASS_LOCKED,  ERR_ACT_DLYRET, ERR_LOC_DISK },
    { DOS_ERR_LOCK_VIOLATION,          ERR_CLASS_LOCKED,  ERR_ACT_DLYRET, ERR_LOC_DISK },
    { DOS_ERR_OUT_OF_STRUCTURES,       ERR_CLASS_OUTRES,  ERR_ACT_ABORT,  ERR_LOC_CALLSPEC },
    { DOS_ERR_INVALID_PASSWORD,        ERR_CLASS_AUTH,    ERR_ACT_USER,   ERR_LOC_UNK },
    { DOS_ERR_CANNOT_MAKE,             ERR_CLASS_OUTRES,  ERR_ACT_ABORT,  ERR_LOC_DISK },
    { DOS_ERR_NOT_SUPPORTED,           ERR_CLASS_BADFMT,  ERR_ACT_USER,   ERR_LOC_NET },
    { DOS_ERR_ALREADY_ASSIGNED,        ERR_CLASS_ALREADY, ERR_ACT_USER,   ERR_LOC_NET },
    { DOS_ERR_INVALID_PARAMETER,       ERR_CLASS_BADFMT,  ERR_ACT_USER,   ERR_LOC_UNK },
    { DOS_ERR_FAIL_I24,                ERR_CLASS_UNK,     ERR_ACT_ABORT,  ERR_LOC_UNK },
    { DOS_ERR_SHARING_BUFFER_EXCEEDED, ERR_CLASS_OUTRES,  ERR_ACT_ABORT,  ERR_LOC_MEM },
    { DOS_ERR_HANDLE_EOF,              ERR_CLASS_OUTRES,  ERR_ACT_ABORT,  ERR_LOC_UNK },
    { DOS_ERR_HANDLE_DISK_FULL,        ERR_CLASS_OUTRES,  ERR_ACT_ABORT,  ERR_LOC_UNK },
    { DOS_ERR_SYS_COMP_NOT_LOADED,     ERR_CLASS_UNK,     ERR_ACT_ABORT,  ERR_LOC_DISK },
    /* ERR_TABLE_24 */
    { DOS_ERR_WRITE_PROTECT,           ERR_CLASS_MEDIA,   ERR_ACT_INTRET, ERR_LOC_DISK },
    { DOS_ERR_BAD_UNIT,                ERR_CLASS_INTRN,   ERR_ACT_PANIC,  ERR_LOC_UNK },
    { DOS_ERR_NOT_READY,               ERR_CLASS_HRDFAIL, ERR_ACT_INTRET, ERR_LOC_CALLSPEC },
    { DOS_ERR_BAD_COMMAND,             ERR_CLASS_INTRN,   ERR_ACT_PANIC,  ERR_LOC_UNK },
    { DOS_ERR_CRC,                     ERR_CLASS_MEDIA,   ERR_ACT_ABORT,  ERR_LOC_DISK },
    { DOS_ERR_BAD_LENGTH,              ERR_CLASS_INTRN,   ERR_ACT_PANIC,  ERR_LOC_UNK },
    { DOS_ERR_SEEK,                    ERR_CLASS_HRDFAIL, ERR_ACT_RETRY,  ERR_LOC_DISK },
    { DOS_ERR_NOT_DOS_DISK,            ERR_CLASS_MEDIA,   ERR_ACT_INTRET, ERR_LOC_DISK },
    { DOS_ERR_SECTOR_NOT_FOUND,        ERR_CLASS_MEDIA,   ERR_ACT_ABORT,  ERR_LOC_DISK },
    { DOS_ERR_OUT_OF_PAPER,            ERR_CLASS_TEMPSIT, ERR_ACT_INTRET, ERR_LOC_SERDEV },
    { DOS_ERR_WRITE_FAULT,             ERR_CLASS_HRDFAIL, ERR_ACT_ABORT,  ERR_LOC_CALLSPEC },
    { DOS_ERR_READ_FAULT,              ERR_CLASS_HRDFAIL, ERR_ACT_ABORT,  ERR_LOC_CALLSPEC },
    { DOS_ERR_GEN_FAILURE,             ERR_CLASS_UNK,     ERR_ACT_ABORT,  ERR_LOC_CALLSPEC },
    { DOS_ERR_WRONG_DISK,              ERR_CLASS_MEDIA,   ERR_ACT_INTRET, ERR_LOC_DISK },
    { DOS_ERR_FCB_UNAVAILABLE,         ERR_CLASS_APPERR,  ERR_ACT_ABORT,  ERR_LOC_UNK }
};

#define DOS_ERR_TABLE_LEN ((uint32_t)(sizeof(g_err_table) / sizeof(g_err_table[0])))

static const DosErrEntry *find_err_entry(uint32_t code) {
    uint32_t i;
    if (code > 0xFFu) {
        return 0;
    }
    for (i = 0u; i < DOS_ERR_TABLE_LEN; i++) {
        if ((uint32_t)g_err_table[i].err == code) {
            return &g_err_table[i];
        }
    }
    return 0;
}

WASM_EXPORT uint32_t dos_error_class(uint32_t code) {
    const DosErrEntry *e = find_err_entry(code);
    if (e != 0) {
        return (uint32_t)e->err_class;
    }
    if (code == DOS_ERR_NET_ACCESS_DENIED) {
        return ERR_CLASS_AUTH;
    }
    if (code == DOS_ERR_NET_WRITE_FAULT) {
        return ERR_CLASS_HRDFAIL;
    }
    if (code == DOS_ERR_CODE_PAGE_MISMATCHED) {
        return ERR_CLASS_BADFMT;
    }
    return ERR_CLASS_UNK;
}

WASM_EXPORT uint32_t dos_error_action(uint32_t code) {
    const DosErrEntry *e = find_err_entry(code);
    if (e != 0) {
        return (uint32_t)e->action;
    }
    if (code == DOS_ERR_NET_ACCESS_DENIED || code == DOS_ERR_CODE_PAGE_MISMATCHED) {
        return ERR_ACT_USER;
    }
    if (code == DOS_ERR_NET_WRITE_FAULT) {
        return ERR_ACT_ABORT;
    }
    return ERR_ACT_PANIC;
}

WASM_EXPORT uint32_t dos_error_locus(uint32_t code) {
    const DosErrEntry *e = find_err_entry(code);
    if (e != 0) {
        return (uint32_t)e->locus;
    }
    if (code == DOS_ERR_NET_ACCESS_DENIED || code == DOS_ERR_NET_WRITE_FAULT) {
        return ERR_LOC_NET;
    }
    return ERR_LOC_UNK;
}

WASM_EXPORT uint32_t dos_error_get_ext(uint32_t code) {
    return (code & 0xFFu) |
           ((dos_error_class(code) & 0xFFu) << 8) |
           ((dos_error_action(code) & 0xFFu) << 16) |
           ((dos_error_locus(code) & 0xFFu) << 24);
}

WASM_EXPORT uint32_t dos_error_is_int24(uint32_t code) {
    if (code >= DOS_ERR_WRITE_PROTECT && code <= DOS_ERR_HANDLE_DISK_FULL) {
        return 1u;
    }
    if (code == DOS_ERR_NOT_SUPPORTED || code == DOS_ERR_NET_ACCESS_DENIED) {
        return 1u;
    }
    return 0u;
}

/* ErrMap24 (dos/dostab.asm): INT 24h error code 0x00..0x0F -> DOS error */
WASM_EXPORT uint32_t dos_error_map_int24(uint32_t i24_code) {
    if (i24_code <= 0x0Cu) {
        return DOS_ERR_WRITE_PROTECT + i24_code;
    }
    if (i24_code == 0x0Fu) {
        return DOS_ERR_WRONG_DISK;
    }
    return DOS_ERR_GEN_FAILURE;
}

WASM_EXPORT uint32_t dos_error_is_valid(uint32_t code) {
    if (code == 0u || code == 14u || code > 0x5Au) {
        return 0u;
    }
    if (find_err_entry(code) != 0) {
        return 1u;
    }
    if (code == DOS_ERR_CODE_PAGE_MISMATCHED ||
        code == DOS_ERR_NET_ACCESS_DENIED ||
        code == DOS_ERR_DUP_FCB ||
        code == DOS_ERR_NET_WRITE_FAULT) {
        return 1u;
    }
    return 0u;
}

/* =========================================================================
 * 2. DOS MCB (Memory Control Block) & Arena Chain Manager
 *    (base/mvdm/dos/v86/inc/arena.inc, doskrnl/dos/alloc.asm)
 * ========================================================================= */

#define ARENA_SIG_NORMAL    0x4Du  /* 'M' */
#define ARENA_SIG_END       0x5Au  /* 'Z' */
#define ARENA_OWNER_FREE    0x0000u

#define ARENA_FIRST_FIT     0x00u
#define ARENA_BEST_FIT      0x01u
#define ARENA_LAST_FIT      0x02u
#define ARENA_HIGH_ONLY     0x40u
#define ARENA_HIGH_FIRST    0x80u
#define ARENA_STRAT_MASK    0x3Fu

#define MAX_ARENA_BLOCKS    128u

typedef struct {
    uint32_t seg;
    uint32_t owner;
    uint32_t size;
    uint8_t  sig;
    uint8_t  name[8];
} McbNode;

static McbNode  g_arena[MAX_ARENA_BLOCKS];
static uint32_t g_arena_count = 0u;
static uint32_t g_arena_method = ARENA_FIRST_FIT;
static uint32_t g_arena_last_max_free = 0u;
static uint32_t g_arena_last_error = 0u;

WASM_EXPORT uint32_t dos_mcb_encode(
    uint8_t *out,
    uint8_t sig,
    uint32_t owner_psp,
    uint32_t size_paras,
    const uint8_t *name,
    uint32_t name_len
) {
    uint32_t i;
    uint32_t copy_len;
    if (out == 0) {
        return 1u;
    }
    if (sig != ARENA_SIG_NORMAL && sig != ARENA_SIG_END) {
        return 1u;
    }
    mem_zero(out, 16u);
    out[0] = sig;
    write_le16(out + 1u, owner_psp);
    write_le16(out + 3u, size_paras);
    /* bytes 5..7 are arena_reserved (0) */
    if (name != 0 && name_len > 0u) {
        copy_len = name_len > 8u ? 8u : name_len;
        for (i = 0u; i < copy_len; i++) {
            out[8u + i] = name[i];
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t dos_mcb_validate(const uint8_t *mcb) {
    if (mcb == 0) {
        return 0u;
    }
    return (mcb[0] == ARENA_SIG_NORMAL || mcb[0] == ARENA_SIG_END) ? 1u : 0u;
}

WASM_EXPORT uint32_t dos_mcb_get_sig(const uint8_t *mcb) {
    if (mcb == 0) {
        return 0u;
    }
    return (uint32_t)mcb[0];
}

WASM_EXPORT uint32_t dos_mcb_get_owner(const uint8_t *mcb) {
    if (mcb == 0) {
        return 0u;
    }
    return read_le16(mcb + 1u);
}

WASM_EXPORT uint32_t dos_mcb_get_size(const uint8_t *mcb) {
    if (mcb == 0) {
        return 0u;
    }
    return read_le16(mcb + 3u);
}

WASM_EXPORT uint32_t dos_mcb_get_name(const uint8_t *mcb, uint8_t *out) {
    if (mcb == 0 || out == 0) {
        return 1u;
    }
    mem_copy(out, mcb + 8u, 8u);
    return 0u;
}

static void arena_insert_at(uint32_t idx, const McbNode *node) {
    uint32_t i;
    for (i = g_arena_count; i > idx; i--) {
        g_arena[i] = g_arena[i - 1u];
    }
    g_arena[idx] = *node;
    g_arena_count++;
}

static void arena_remove_at(uint32_t idx) {
    uint32_t i;
    for (i = idx; i + 1u < g_arena_count; i++) {
        g_arena[i] = g_arena[i + 1u];
    }
    g_arena_count--;
}

WASM_EXPORT uint32_t dos_arena_init(uint32_t head_seg, uint32_t total_paras) {
    if (total_paras < 2u || head_seg == 0u || head_seg > 0xFFFFu) {
        g_arena_last_error = DOS_ERR_INVALID_PARAMETER;
        return 1u;
    }
    if (total_paras > 0x10000u) {
        total_paras = 0x10000u;
    }
    g_arena_count = 1u;
    g_arena[0].seg = head_seg & 0xFFFFu;
    g_arena[0].owner = ARENA_OWNER_FREE;
    g_arena[0].size = (total_paras - 1u) & 0xFFFFu;
    g_arena[0].sig = ARENA_SIG_END;
    mem_zero(g_arena[0].name, 8u);
    g_arena_method = ARENA_FIRST_FIT;
    g_arena_last_max_free = g_arena[0].size;
    g_arena_last_error = 0u;
    return 0u;
}

WASM_EXPORT uint32_t dos_arena_set_method(uint32_t method) {
    uint32_t strat = method & ARENA_STRAT_MASK;
    if (strat > ARENA_LAST_FIT) {
        return DOS_ERR_INVALID_FUNCTION;
    }
    g_arena_method = method & 0xFFu;
    return 0u;
}

WASM_EXPORT uint32_t dos_arena_get_method(void) {
    return g_arena_method;
}

static uint32_t arena_coalesce_from(uint32_t idx) {
    uint32_t merges = 0u;
    while (idx + 1u < g_arena_count) {
        if (g_arena[idx].sig == ARENA_SIG_END) {
            break;
        }
        if (g_arena[idx + 1u].owner != ARENA_OWNER_FREE) {
            break;
        }
        /* Match Coalesce in alloc.asm: add next size + 1 (header para) */
        g_arena[idx].size += g_arena[idx + 1u].size + 1u;
        g_arena[idx].sig = g_arena[idx + 1u].sig;
        arena_remove_at(idx + 1u);
        merges++;
    }
    return merges;
}

WASM_EXPORT uint32_t dos_arena_coalesce(void) {
    uint32_t i = 0u;
    uint32_t merges = 0u;
    while (i < g_arena_count) {
        if (g_arena[i].owner == ARENA_OWNER_FREE) {
            merges += arena_coalesce_from(i);
        }
        i++;
    }
    return merges;
}

static uint32_t arena_find_by_data_seg(uint32_t data_seg) {
    uint32_t i;
    if (data_seg == 0u) {
        return MAX_ARENA_BLOCKS;
    }
    for (i = 0u; i < g_arena_count; i++) {
        if (g_arena[i].seg + 1u == data_seg) {
            return i;
        }
    }
    return MAX_ARENA_BLOCKS;
}

/* Validate chain continuity (matches arena_next + check_signature) */
static uint32_t arena_check_chain(void) {
    uint32_t i;
    if (g_arena_count == 0u) {
        return 0u;
    }
    for (i = 0u; i < g_arena_count; i++) {
        uint8_t sig = g_arena[i].sig;
        if (sig != ARENA_SIG_NORMAL && sig != ARENA_SIG_END) {
            return 0u;
        }
        if (i + 1u < g_arena_count) {
            if (sig != ARENA_SIG_NORMAL) {
                return 0u;
            }
            if (g_arena[i].seg + g_arena[i].size + 1u != g_arena[i + 1u].seg) {
                return 0u;
            }
        } else {
            if (sig != ARENA_SIG_END) {
                return 0u;
            }
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t dos_arena_alloc(uint32_t req_paras, uint32_t owner_psp) {
    uint32_t i;
    uint32_t first_idx = MAX_ARENA_BLOCKS;
    uint32_t best_idx = MAX_ARENA_BLOCKS;
    uint32_t last_idx = MAX_ARENA_BLOCKS;
    uint32_t chosen;
    uint32_t strat;
    uint32_t max_free = 0u;

    if (!arena_check_chain()) {
        g_arena_last_error = DOS_ERR_ARENA_TRASHED;
        return 0u;
    }

    dos_arena_coalesce();

    for (i = 0u; i < g_arena_count; i++) {
        if (g_arena[i].owner != ARENA_OWNER_FREE) {
            continue;
        }
        if (g_arena[i].size > max_free) {
            max_free = g_arena[i].size;
        }
        if (g_arena[i].size >= req_paras) {
            if (first_idx == MAX_ARENA_BLOCKS) {
                first_idx = i;
            }
            if (best_idx == MAX_ARENA_BLOCKS ||
                g_arena[i].size < g_arena[best_idx].size) {
                best_idx = i;
            }
            last_idx = i;
        }
    }

    g_arena_last_max_free = max_free;

    if (first_idx == MAX_ARENA_BLOCKS) {
        g_arena_last_error = DOS_ERR_NOT_ENOUGH_MEMORY;
        return 0u;
    }

    strat = g_arena_method & ARENA_STRAT_MASK;
    if (strat == ARENA_BEST_FIT) {
        chosen = best_idx;
    } else if (strat == ARENA_LAST_FIT) {
        chosen = last_idx;
    } else {
        chosen = first_idx;
    }

    if (g_arena[chosen].size > req_paras) {
        if (g_arena_count >= MAX_ARENA_BLOCKS) {
            g_arena_last_error = DOS_ERR_NOT_ENOUGH_MEMORY;
            return 0u;
        }
        if (strat == ARENA_LAST_FIT) {
            /* Match alloc_do_split_high in alloc.asm: leave lower free block */
            uint32_t lower_size = g_arena[chosen].size - req_paras - 1u;
            McbNode upper;
            upper.seg = g_arena[chosen].seg + lower_size + 1u;
            upper.owner = owner_psp & 0xFFFFu;
            upper.size = req_paras;
            upper.sig = g_arena[chosen].sig;
            mem_zero(upper.name, 8u);

            g_arena[chosen].size = lower_size;
            g_arena[chosen].sig = ARENA_SIG_NORMAL;
            arena_insert_at(chosen + 1u, &upper);
            g_arena_last_error = 0u;
            return upper.seg + 1u;
        } else {
            /* Split low: allocated block at chosen, free remainder at chosen + 1 */
            McbNode rem;
            rem.seg = g_arena[chosen].seg + req_paras + 1u;
            rem.owner = ARENA_OWNER_FREE;
            rem.size = g_arena[chosen].size - req_paras - 1u;
            rem.sig = g_arena[chosen].sig;
            mem_zero(rem.name, 8u);

            g_arena[chosen].size = req_paras;
            g_arena[chosen].sig = ARENA_SIG_NORMAL;
            g_arena[chosen].owner = owner_psp & 0xFFFFu;
            arena_insert_at(chosen + 1u, &rem);
            g_arena_last_error = 0u;
            return g_arena[chosen].seg + 1u;
        }
    }

    /* Exact fit: no split */
    g_arena[chosen].owner = owner_psp & 0xFFFFu;
    g_arena_last_error = 0u;
    return g_arena[chosen].seg + 1u;
}

WASM_EXPORT uint32_t dos_arena_free(uint32_t data_seg) {
    uint32_t idx = arena_find_by_data_seg(data_seg);
    if (idx == MAX_ARENA_BLOCKS) {
        g_arena_last_error = DOS_ERR_INVALID_BLOCK;
        return DOS_ERR_INVALID_BLOCK;
    }
    g_arena[idx].owner = ARENA_OWNER_FREE;
    mem_zero(g_arena[idx].name, 8u);
    dos_arena_coalesce();
    g_arena_last_error = 0u;
    return 0u;
}

WASM_EXPORT uint32_t dos_arena_resize(uint32_t data_seg, uint32_t new_paras) {
    uint32_t idx = arena_find_by_data_seg(data_seg);
    if (idx == MAX_ARENA_BLOCKS) {
        g_arena_last_error = DOS_ERR_INVALID_BLOCK;
        return DOS_ERR_INVALID_BLOCK;
    }
    /* Match $SETBLOCK in alloc.asm: coalesce following free blocks first */
    arena_coalesce_from(idx);
    if (new_paras > g_arena[idx].size) {
        g_arena_last_max_free = g_arena[idx].size;
        g_arena_last_error = DOS_ERR_NOT_ENOUGH_MEMORY;
        return DOS_ERR_NOT_ENOUGH_MEMORY;
    }
    if (new_paras < g_arena[idx].size) {
        if (g_arena_count >= MAX_ARENA_BLOCKS) {
            g_arena_last_error = DOS_ERR_NOT_ENOUGH_MEMORY;
            return DOS_ERR_NOT_ENOUGH_MEMORY;
        }
        McbNode rem;
        rem.seg = g_arena[idx].seg + new_paras + 1u;
        rem.owner = ARENA_OWNER_FREE;
        rem.size = g_arena[idx].size - new_paras - 1u;
        rem.sig = g_arena[idx].sig;
        mem_zero(rem.name, 8u);

        g_arena[idx].size = new_paras;
        g_arena[idx].sig = ARENA_SIG_NORMAL;
        arena_insert_at(idx + 1u, &rem);
        dos_arena_coalesce();
    }
    g_arena_last_error = 0u;
    return 0u;
}

WASM_EXPORT uint32_t dos_arena_free_process(uint32_t owner_psp) {
    uint32_t i;
    uint32_t freed = 0u;
    if (owner_psp == ARENA_OWNER_FREE) {
        return 0u;
    }
    for (i = 0u; i < g_arena_count; i++) {
        if (g_arena[i].owner == (owner_psp & 0xFFFFu)) {
            g_arena[i].owner = ARENA_OWNER_FREE;
            mem_zero(g_arena[i].name, 8u);
            freed++;
        }
    }
    if (freed > 0u) {
        dos_arena_coalesce();
    }
    return freed;
}

WASM_EXPORT uint32_t dos_arena_count(void) {
    return g_arena_count;
}

WASM_EXPORT uint32_t dos_arena_get_max_free(void) {
    return g_arena_last_max_free;
}

WASM_EXPORT uint32_t dos_arena_get_last_error(void) {
    return g_arena_last_error;
}

WASM_EXPORT uint32_t dos_arena_get_block_seg(uint32_t idx) {
    if (idx >= g_arena_count) {
        return 0u;
    }
    return g_arena[idx].seg;
}

WASM_EXPORT uint32_t dos_arena_read_mcb(uint32_t idx, uint8_t *out) {
    if (idx >= g_arena_count || out == 0) {
        return 1u;
    }
    return dos_mcb_encode(
        out,
        g_arena[idx].sig,
        g_arena[idx].owner,
        g_arena[idx].size,
        g_arena[idx].name,
        8u
    );
}

/* =========================================================================
 * 3. DOS PSP (Program Segment Prefix, 256 bytes)
 *    (base/mvdm/dos/v86/inc/pdb.inc, doskrnl/dos/misc.asm)
 * ========================================================================= */

#define PSP_SIZE            256u
#define PSP_FIL_PER_PROC    20u
#define PSP_OFF_EXIT_CALL   0x00u
#define PSP_OFF_BLOCK_LEN   0x02u
#define PSP_OFF_CPM_CALL    0x05u
#define PSP_OFF_PARENT_PID  0x16u
#define PSP_OFF_JFN_TABLE   0x18u
#define PSP_OFF_ENVIRON     0x2Cu
#define PSP_OFF_JFN_LENGTH  0x32u
#define PSP_OFF_JFN_PTR     0x34u
#define PSP_OFF_NEXT_PDB    0x38u
#define PSP_OFF_VERSION     0x40u
#define PSP_OFF_CALL_SYS    0x50u
#define PSP_OFF_FCB1        0x5Cu
#define PSP_OFF_FCB2        0x6Cu
#define PSP_OFF_TAIL        0x80u
#define PSP_MAX_TAIL_LEN    126u

WASM_EXPORT uint32_t dos_psp_init(
    uint8_t *psp,
    uint32_t mem_top_seg,
    uint32_t env_seg,
    uint32_t parent_psp,
    const uint8_t *tail,
    uint32_t tail_len
) {
    uint32_t i;
    uint32_t clamped;
    if (psp == 0) {
        return 1u;
    }
    mem_zero(psp, PSP_SIZE);

    /* PDB_Exit_Call: INT 20h (0xCD 0x20) */
    psp[PSP_OFF_EXIT_CALL] = 0xCDu;
    psp[PSP_OFF_EXIT_CALL + 1u] = 0x20u;

    /* PDB_block_len: top-of-memory segment */
    write_le16(psp + PSP_OFF_BLOCK_LEN, mem_top_seg);

    /* PDB_CPM_Call: CALL FAR 0000:00C0 (misc.asm $CREATE_PROCESS_DATA_BLOCK) */
    psp[PSP_OFF_CPM_CALL] = 0x9Au;
    psp[PSP_OFF_CPM_CALL + 1u] = 0xC0u;
    psp[PSP_OFF_CPM_CALL + 2u] = 0x00u;
    psp[PSP_OFF_CPM_CALL + 3u] = 0x00u;
    psp[PSP_OFF_CPM_CALL + 4u] = 0x00u;

    /* PDB_Parent_PID */
    write_le16(psp + PSP_OFF_PARENT_PID, parent_psp);

    /* PDB_JFN_Table (0x18..0x2B): 20 handles (std 0..4 open, 5..19 closed 0xFF) */
    psp[PSP_OFF_JFN_TABLE + 0u] = 0x01u; /* STDIN */
    psp[PSP_OFF_JFN_TABLE + 1u] = 0x01u; /* STDOUT */
    psp[PSP_OFF_JFN_TABLE + 2u] = 0x01u; /* STDERR */
    psp[PSP_OFF_JFN_TABLE + 3u] = 0x00u; /* STDAUX */
    psp[PSP_OFF_JFN_TABLE + 4u] = 0x02u; /* STDPRN */
    for (i = 5u; i < PSP_FIL_PER_PROC; i++) {
        psp[PSP_OFF_JFN_TABLE + i] = 0xFFu;
    }

    /* PDB_environ */
    write_le16(psp + PSP_OFF_ENVIRON, env_seg);

    /* PDB_JFN_Length = FilPerProc (20) */
    write_le16(psp + PSP_OFF_JFN_LENGTH, PSP_FIL_PER_PROC);

    /* PDB_JFN_Pointer offset = 0x0018 (segment set by dos_psp_set_self_seg) */
    write_le16(psp + PSP_OFF_JFN_PTR, PSP_OFF_JFN_TABLE);
    write_le16(psp + PSP_OFF_JFN_PTR + 2u, 0u);

    /* PDB_Next_PDB = -1 (0xFFFFFFFF) per misc.asm */
    write_le32(psp + PSP_OFF_NEXT_PDB, 0xFFFFFFFFu);

    /* PDB_Version = 5.00 (MAJOR=5, MINOR=0) per misc.asm */
    write_le16(psp + PSP_OFF_VERSION, 0x0005u);

    /* PDB_Call_system: INT 21h; RETF (0xCD 0x21 0xCB) */
    psp[PSP_OFF_CALL_SYS] = 0xCDu;
    psp[PSP_OFF_CALL_SYS + 1u] = 0x21u;
    psp[PSP_OFF_CALL_SYS + 2u] = 0xCBu;

    /* Default FCB1 (0x5C) and FCB2 (0x6C): drive 0, blank-padded 11 bytes */
    psp[PSP_OFF_FCB1] = 0u;
    mem_fill(psp + PSP_OFF_FCB1 + 1u, (uint8_t)' ', 11u);
    psp[PSP_OFF_FCB2] = 0u;
    mem_fill(psp + PSP_OFF_FCB2 + 1u, (uint8_t)' ', 11u);

    /* PDB_TAIL (0x80): length byte + tail bytes + 0x0D CR terminator */
    clamped = tail_len;
    if (clamped > PSP_MAX_TAIL_LEN) {
        clamped = PSP_MAX_TAIL_LEN;
    }
    psp[PSP_OFF_TAIL] = (uint8_t)clamped;
    if (tail != 0 && clamped > 0u) {
        mem_copy(psp + PSP_OFF_TAIL + 1u, tail, clamped);
    }
    psp[PSP_OFF_TAIL + 1u + clamped] = 0x0Du;

    return 0u;
}

WASM_EXPORT uint32_t dos_psp_set_self_seg(uint8_t *psp, uint32_t self_seg) {
    if (psp == 0) {
        return 1u;
    }
    write_le16(psp + PSP_OFF_JFN_PTR + 2u, self_seg);
    return 0u;
}

WASM_EXPORT uint32_t dos_psp_validate(const uint8_t *psp) {
    if (psp == 0) {
        return 0u;
    }
    if (psp[PSP_OFF_EXIT_CALL] != 0xCDu || psp[PSP_OFF_EXIT_CALL + 1u] != 0x20u) {
        return 0u;
    }
    if (psp[PSP_OFF_CALL_SYS] != 0xCDu ||
        psp[PSP_OFF_CALL_SYS + 1u] != 0x21u ||
        psp[PSP_OFF_CALL_SYS + 2u] != 0xCBu) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t dos_psp_get_mem_top(const uint8_t *psp) {
    return (psp != 0) ? read_le16(psp + PSP_OFF_BLOCK_LEN) : 0u;
}

WASM_EXPORT uint32_t dos_psp_get_parent(const uint8_t *psp) {
    return (psp != 0) ? read_le16(psp + PSP_OFF_PARENT_PID) : 0u;
}

WASM_EXPORT uint32_t dos_psp_get_env_seg(const uint8_t *psp) {
    return (psp != 0) ? read_le16(psp + PSP_OFF_ENVIRON) : 0u;
}

WASM_EXPORT uint32_t dos_psp_get_jft_entry(const uint8_t *psp, uint32_t handle) {
    if (psp == 0 || handle >= PSP_FIL_PER_PROC) {
        return 0xFFu;
    }
    return (uint32_t)psp[PSP_OFF_JFN_TABLE + handle];
}

WASM_EXPORT uint32_t dos_psp_set_jft_entry(uint8_t *psp, uint32_t handle, uint8_t sft_idx) {
    if (psp == 0 || handle >= PSP_FIL_PER_PROC) {
        return 1u;
    }
    psp[PSP_OFF_JFN_TABLE + handle] = sft_idx;
    return 0u;
}

WASM_EXPORT uint32_t dos_psp_get_tail_len(const uint8_t *psp) {
    return (psp != 0) ? (uint32_t)psp[PSP_OFF_TAIL] : 0u;
}

WASM_EXPORT uint32_t dos_psp_get_tail(const uint8_t *psp, uint8_t *out, uint32_t out_cap) {
    uint32_t len;
    if (psp == 0 || out == 0) {
        return 0u;
    }
    len = (uint32_t)psp[PSP_OFF_TAIL];
    if (len > PSP_MAX_TAIL_LEN) {
        len = PSP_MAX_TAIL_LEN;
    }
    if (len > out_cap) {
        len = out_cap;
    }
    if (len > 0u) {
        mem_copy(out, psp + PSP_OFF_TAIL + 1u, len);
    }
    return len;
}

WASM_EXPORT uint32_t dos_psp_get_version(const uint8_t *psp) {
    return (psp != 0) ? read_le16(psp + PSP_OFF_VERSION) : 0u;
}

/* =========================================================================
 * 4. FCB 8.3 Filename Parser & Formatter
 *    (base/mvdm/dos/v86/inc/cpmfcb.inc, inc/dossym.inc, doskrnl/dos/fcb.asm)
 * ========================================================================= */

#define FCHK    1u
#define FDELIM  2u
#define FSPCHK  4u
#define FFCB    8u

static uint8_t to_upper_ascii(uint8_t ch) {
    if (ch >= (uint8_t)'a' && ch <= (uint8_t)'z') {
        return (uint8_t)(ch - 32u);
    }
    return ch;
}

/* Return dossym.inc flag bits for character (mirrors GetCharType in fcb.asm) */
WASM_EXPORT uint32_t dos_fcb_char_type(uint8_t ch) {
    uint32_t flags = FCHK | FDELIM | FSPCHK | FFCB;
    if (ch < 0x20u) {
        flags &= ~(FFCB | FCHK);
        if (ch == 0x09u) {
            flags &= ~(FDELIM | FSPCHK);
        }
        return flags;
    }
    if (ch == (uint8_t)' ') {
        return FFCB; /* ~(FCHK | FDELIM | FSPCHK) */
    }
    if (ch == (uint8_t)'.') {
        return FFCB | FDELIM | FSPCHK; /* ~FCHK */
    }
    if (ch == (uint8_t)'"' || ch == (uint8_t)'/' || ch == (uint8_t)'\\' ||
        ch == (uint8_t)'[' || ch == (uint8_t)']') {
        return flags & ~(FFCB | FCHK);
    }
    if (ch == (uint8_t)':' || ch == (uint8_t)';' || ch == (uint8_t)',' ||
        ch == (uint8_t)'+' || ch == (uint8_t)'=' || ch == (uint8_t)'<' ||
        ch == (uint8_t)'>' || ch == (uint8_t)'|') {
        return flags & ~(FFCB | FCHK | FDELIM);
    }
    if (ch == 0x7Fu) {
        return flags & ~(FFCB | FCHK);
    }
    return flags;
}

static uint32_t is_fcb_valid_char_internal(uint8_t ch, uint32_t allow_wildcard) {
    if (ch <= 0x20u || ch == 0x7Fu) {
        return 0u;
    }
    if (ch == (uint8_t)'.' || ch == (uint8_t)'"' || ch == (uint8_t)'/' ||
        ch == (uint8_t)'\\' || ch == (uint8_t)'[' || ch == (uint8_t)']' ||
        ch == (uint8_t)':' || ch == (uint8_t)';' || ch == (uint8_t)',' ||
        ch == (uint8_t)'+' || ch == (uint8_t)'=' || ch == (uint8_t)'<' ||
        ch == (uint8_t)'>' || ch == (uint8_t)'|') {
        return 0u;
    }
    if (!allow_wildcard && (ch == (uint8_t)'*' || ch == (uint8_t)'?')) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t dos_fcb_is_valid_char(uint8_t ch) {
    return is_fcb_valid_char_internal(ch, 0u);
}

/*
 * Parse 8.3 filename into 11-byte FCB name+ext (uppercased, space-padded).
 * Returns:
 *   0    = valid exact 8.3 name
 *   1    = valid 8.3 name containing wildcards ('?' or expanded '*')
 *   0xFF = invalid DOS filename
 */
WASM_EXPORT uint32_t dos_fcb_parse_83(const uint8_t *src, uint32_t src_len, uint8_t *out11) {
    uint32_t i = 0u;
    uint32_t name_pos = 0u;
    uint32_t ext_pos = 0u;
    uint32_t in_ext = 0u;
    uint32_t has_wild = 0u;
    uint32_t star_pad = 0u;

    if (src == 0 || out11 == 0) {
        return 0xFFu;
    }

    mem_fill(out11, (uint8_t)' ', 11u);

    /* Skip leading spaces/tabs (SCANB in fcb.asm) */
    while (i < src_len && (src[i] == (uint8_t)' ' || src[i] == 0x09u)) {
        i++;
    }
    /* Trim trailing spaces */
    while (src_len > i && src[src_len - 1u] == (uint8_t)' ') {
        src_len--;
    }
    if (i >= src_len) {
        return 0xFFu;
    }

    /* Skip optional drive prefix X: if present */
    if (i + 1u < src_len && src[i + 1u] == (uint8_t)':') {
        uint8_t drv = to_upper_ascii(src[i]);
        if (drv < (uint8_t)'A' || drv > (uint8_t)'Z') {
            return 0xFFu;
        }
        i += 2u;
        if (i >= src_len) {
            return 0xFFu;
        }
    }

    while (i < src_len) {
        uint8_t ch = src[i++];
        if (ch == (uint8_t)'.') {
            if (in_ext) {
                /* Reject multiple dots in 8.3 name */
                return 0xFFu;
            }
            if (name_pos == 0u) {
                return 0xFFu;
            }
            in_ext = 1u;
            star_pad = 0u;
            continue;
        }
        if (ch == (uint8_t)'*') {
            has_wild = 1u;
            star_pad = 1u;
            if (!in_ext) {
                while (name_pos < 8u) {
                    out11[name_pos++] = (uint8_t)'?';
                }
            } else {
                while (ext_pos < 3u) {
                    out11[8u + ext_pos++] = (uint8_t)'?';
                }
            }
            continue;
        }
        if (!is_fcb_valid_char_internal(ch, 1u)) {
            return 0xFFu;
        }
        if (ch == (uint8_t)'?') {
            has_wild = 1u;
        }
        ch = to_upper_ascii(ch);
        if (!in_ext) {
            if (star_pad) {
                continue;
            }
            if (name_pos < 8u) {
                out11[name_pos++] = ch;
            } else {
                return 0xFFu;
            }
        } else {
            if (star_pad) {
                continue;
            }
            if (ext_pos < 3u) {
                out11[8u + ext_pos++] = ch;
            } else {
                return 0xFFu;
            }
        }
    }

    if (name_pos == 0u) {
        return 0xFFu;
    }
    return has_wild ? 1u : 0u;
}

/* Parse optional drive (1..26 or 0 default) + 11-byte FCB name/ext into out12 */
WASM_EXPORT uint32_t dos_fcb_parse_full(const uint8_t *src, uint32_t src_len, uint8_t *out12) {
    uint32_t i = 0u;
    uint8_t drv = 0u;
    if (src == 0 || out12 == 0) {
        return 0xFFu;
    }
    while (i < src_len && (src[i] == (uint8_t)' ' || src[i] == 0x09u)) {
        i++;
    }
    if (i + 1u < src_len && src[i + 1u] == (uint8_t)':') {
        uint8_t c = to_upper_ascii(src[i]);
        if (c < (uint8_t)'A' || c > (uint8_t)'Z') {
            return 0xFFu;
        }
        drv = (uint8_t)(c - (uint8_t)'A' + 1u);
        i += 2u;
    }
    out12[0] = drv;
    return dos_fcb_parse_83(src + i, src_len - i, out12 + 1u);
}

/* Format 11-byte FCB name+ext into trimmed "NAME.EXT" (null-terminated if room) */
WASM_EXPORT uint32_t dos_fcb_format_83(const uint8_t *fcb11, uint8_t *out, uint32_t out_cap) {
    uint32_t name_len = 8u;
    uint32_t ext_len = 3u;
    uint32_t pos = 0u;
    uint32_t i;

    if (fcb11 == 0 || out == 0) {
        return 0u;
    }

    while (name_len > 0u && fcb11[name_len - 1u] == (uint8_t)' ') {
        name_len--;
    }
    while (ext_len > 0u && fcb11[8u + ext_len - 1u] == (uint8_t)' ') {
        ext_len--;
    }

    for (i = 0u; i < name_len && pos < out_cap; i++) {
        out[pos++] = fcb11[i];
    }
    if (ext_len > 0u) {
        if (pos < out_cap) {
            out[pos++] = (uint8_t)'.';
        }
        for (i = 0u; i < ext_len && pos < out_cap; i++) {
            out[pos++] = fcb11[8u + i];
        }
    }
    if (pos < out_cap) {
        out[pos] = 0u;
    }
    return pos;
}

/* =========================================================================
 * 5. DOS FAT Packed 16-bit Date & Time
 *    (base/mvdm/dos/v86/inc/dirent.inc)
 *    Date: bits 0-4 day (1..31), bits 5-8 month (1..12), bits 9-15 year-1980
 *    Time: bits 0-4 sec/2 (0..29), bits 5-10 min (0..59), bits 11-15 hour (0..23)
 * ========================================================================= */

static uint32_t is_leap_year(uint32_t year) {
    if ((year % 400u) == 0u) {
        return 1u;
    }
    if ((year % 100u) == 0u) {
        return 0u;
    }
    return ((year % 4u) == 0u) ? 1u : 0u;
}

static uint32_t days_in_month(uint32_t year, uint32_t month) {
    static const uint8_t k_days[12] = {
        31u, 28u, 31u, 30u, 31u, 30u, 31u, 31u, 30u, 31u, 30u, 31u
    };
    if (month < 1u || month > 12u) {
        return 0u;
    }
    if (month == 2u && is_leap_year(year)) {
        return 29u;
    }
    return (uint32_t)k_days[month - 1u];
}

WASM_EXPORT uint32_t dos_date_validate(uint32_t year, uint32_t month, uint32_t day) {
    uint32_t max_day;
    if (year < 1980u || year > 2107u) {
        return 0u;
    }
    if (month < 1u || month > 12u) {
        return 0u;
    }
    max_day = days_in_month(year, month);
    if (day < 1u || day > max_day) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t dos_date_pack(uint32_t year, uint32_t month, uint32_t day) {
    if (!dos_date_validate(year, month, day)) {
        return 0u;
    }
    return ((year - 1980u) << 9) | (month << 5) | day;
}

WASM_EXPORT uint32_t dos_date_unpack_year(uint32_t packed) {
    return 1980u + ((packed >> 9) & 0x7Fu);
}

WASM_EXPORT uint32_t dos_date_unpack_month(uint32_t packed) {
    return (packed >> 5) & 0x0Fu;
}

WASM_EXPORT uint32_t dos_date_unpack_day(uint32_t packed) {
    return packed & 0x1Fu;
}

WASM_EXPORT uint32_t dos_time_validate(uint32_t hour, uint32_t minute, uint32_t second) {
    if (hour > 23u || minute > 59u || second > 59u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t dos_time_pack(uint32_t hour, uint32_t minute, uint32_t second) {
    if (!dos_time_validate(hour, minute, second)) {
        return 0xFFFFu;
    }
    return (hour << 11) | (minute << 5) | (second >> 1);
}

WASM_EXPORT uint32_t dos_time_unpack_hour(uint32_t packed) {
    return (packed >> 11) & 0x1Fu;
}

WASM_EXPORT uint32_t dos_time_unpack_minute(uint32_t packed) {
    return (packed >> 5) & 0x3Fu;
}

WASM_EXPORT uint32_t dos_time_unpack_second(uint32_t packed) {
    return (packed & 0x1Fu) << 1;
}
