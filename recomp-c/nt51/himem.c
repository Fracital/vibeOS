/*
 * NT 5.1 (Windows XP SP1) HIMEM.SYS / XMS 3.0 core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/dev/himem/himem.inc:
 *       XMSVersion (0200h), HimemVersion (0277h), NUM_A20_RETRIES (3),
 *       INT2F_ID (43h), INT2F_INS_CHK (00h), INT2F_CTL_FUN (10h),
 *       INT2F_EXT_A20 (30h), DEFHANDLES (32), MAXHANDLES (128),
 *       FREEFLAG (01h), USEDFLAG (02h), UNUSEDFLAG (04h),
 *       XMS error codes 0x80..0x8F, 0x90..0x93, 0xA0..0xAD, 0xB0..0xB2,
 *       Handle and MoveExtendedStruc (16-byte packed) layouts.
 *   - base/mvdm/dos/v86/dev/himem/himem.asm:
 *       ControlJumpTable (functions 00h..11h), HookInt15 (15 MB cap,
 *       64 KB HMA reservation above 1024 KB), RequestHMA (01h, incl.
 *       winbug_fix check), ReleaseHMA (02h), GlobalEnableA20 (03h),
 *       GlobalDisableA20 (04h), LocalEnableA20 (05h), LocalDisableA20 (06h),
 *       IsA20On (07h), AddMem coalescing rules.
 *   - base/mvdm/dos/v86/dev/himem/himem4.asm:
 *       Version (00h), QueryExtMemory (08h), AllocExtMemory (09h),
 *       FreeExtMemory (0Ah), LockExtMemory (0Ch), UnlockExtMemory (0Dh),
 *       GetExtMemoryInfo (0Eh), ReallocExtMemory (0Fh),
 *       ValidateHandle, RequestUMB (10h), ReleaseUMB (11h).
 *   - base/mvdm/dos/v86/dev/himem/himem5.asm:
 *       MoveBlock (0Bh) and GetLinear validation (conventional SEG:OFF
 *       limit 0x10FFF0, odd-count rejection, source/dest handle & offset
 *       error mapping: dest error - 2 = source error).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Version and multiplex constants (himem.inc) ---- */

#define HIMEM_XMS_VERSION       0x0200u
#define HIMEM_XMS30_VERSION     0x0300u
#define HIMEM_DRIVER_VERSION    0x0277u
#define HIMEM_INT2F_ID          0x43u
#define HIMEM_INT2F_INS_CHK     0x00u
#define HIMEM_INT2F_CTL_FUN     0x10u
#define HIMEM_INT2F_EXT_A20     0x30u
#define HIMEM_NUM_A20_RETRIES   3u

/* ---- Handle table and memory layout constants (himem.inc / himem.asm) ---- */

#define HIMEM_DEFHANDLES        32u
#define HIMEM_MAXHANDLES        128u
#define HIMEM_FREE_SPANS        (HIMEM_DEFHANDLES + 2u)
#define HIMEM_MAX_UMBS          16u

#define HIMEM_FREEFLAG          0x01u
#define HIMEM_USEDFLAG          0x02u
#define HIMEM_UNUSEDFLAG        0x04u

#define HIMEM_EXT_BASE_KB       1024u
#define HIMEM_EXT_LIMIT_KB      (15u * 1024u)
#define HIMEM_HMA_SIZE_KB       64u
#define HIMEM_HMA_SIZE_BYTES    65520u     /* 64 KiB - 16 B at 0xFFFF:0010 */
#define HIMEM_HMA_LINEAR_ADDR   0x00100000u
#define HIMEM_CONV_HMA_LIMIT    0x0010FFF0u /* himem5.asm: 0x10:0xFFF0 */

/* ---- XMS error codes (himem.inc) ---- */

#define ERR_OK                  0x00u
#define ERR_NOTIMPLEMENTED      0x80u
#define ERR_VDISKFOUND          0x81u
#define ERR_A20                 0x82u
#define ERR_GENERAL             0x8Eu
#define ERR_UNRECOVERABLE       0x8Fu

#define ERR_HMANOTEXIST         0x90u
#define ERR_HMAINUSE            0x91u
#define ERR_HMAMINSIZE          0x92u
#define ERR_HMANOTALLOCED       0x93u

#define ERR_OUTOMEMORY          0xA0u
#define ERR_OUTOHANDLES         0xA1u
#define ERR_INVALIDHANDLE       0xA2u
#define ERR_SHINVALID           0xA3u
#define ERR_SOINVALID           0xA4u
#define ERR_DHINVALID           0xA5u
#define ERR_DOINVALID           0xA6u
#define ERR_LENINVALID          0xA7u
#define ERR_OVERLAP             0xA8u
#define ERR_PARITY              0xA9u
#define ERR_EMBUNLOCKED         0xAAu
#define ERR_EMBLOCKED           0xABu
#define ERR_LOCKOVERFLOW        0xACu
#define ERR_LOCKFAIL            0xADu

#define ERR_UMBSIZETOOBIG       0xB0u
#define ERR_NOUMBS              0xB1u
#define ERR_INVALIDUMB          0xB2u

/* ---- Error classes ---- */

#define HIMEM_ERRCLASS_OK       0u
#define HIMEM_ERRCLASS_GENERAL  1u
#define HIMEM_ERRCLASS_HMA      2u
#define HIMEM_ERRCLASS_EMB      3u
#define HIMEM_ERRCLASS_UMB      4u
#define HIMEM_ERRCLASS_UNKNOWN  5u

/* ---- Packed MoveExtendedStruc size (himem.inc) ---- */

#define HIMEM_MOVE_STRUCT_SIZE  16u

/* ---- Internal state structures ---- */

typedef struct {
    uint8_t  flags;      /* UNUSEDFLAG or USEDFLAG */
    uint8_t  lock_count; /* 0..0xFF (himem4.asm: LockExtMemory) */
    uint32_t base_kb;    /* Base address in 1 KiB units */
    uint32_t size_kb;    /* Block length in 1 KiB units */
} HimemHandle;

typedef struct {
    uint8_t  in_use;
    uint32_t base_kb;
    uint32_t size_kb;
} HimemFreeSpan;

typedef struct {
    uint8_t  state;      /* 0=unused, 1=free, 2=allocated */
    uint32_t seg;        /* paragraph segment address */
    uint32_t paras;      /* length in 16-byte paragraphs */
} HimemUmbBlock;

/* Static storage to keep wasm32 stack usage tiny */
static HimemHandle   g_handles[HIMEM_DEFHANDLES];
static HimemFreeSpan g_free[HIMEM_FREE_SPANS];
static HimemUmbBlock g_umbs[HIMEM_MAX_UMBS];
static uint8_t       g_move_buf[HIMEM_MOVE_STRUCT_SIZE];

static uint32_t g_ext_total_kb   = 0u;
static uint32_t g_ext_pool_kb    = 0u;
static uint32_t g_ext_base_kb    = HIMEM_EXT_BASE_KB;
static uint32_t g_int15_mem_kb   = 0u;
static uint32_t g_min_hma_size   = 0u;
static uint32_t g_winbug_fix     = 0u;
static uint8_t  g_hma_may_exist  = 0u;
static uint8_t  g_hma_exists     = 0u;
static uint8_t  g_hma_in_use     = 0u;
static uint8_t  g_vdisk_found    = 0u;
static uint8_t  g_can_change_a20 = 1u;
static uint8_t  g_global_enable  = 0u;
static uint32_t g_a20_refcount   = 0u;
static uint8_t  g_a20_state      = 0u;
static uint8_t  g_last_error     = ERR_OK;
static uint32_t g_last_query_max = 0u;
static uint32_t g_last_query_tot = 0u;
static uint32_t g_last_lock_addr = 0u;
static uint32_t g_last_umb_seg   = 0u;
static uint32_t g_last_umb_size  = 0u;
static uint32_t g_last_src_lin   = 0u;
static uint32_t g_last_dst_lin   = 0u;

/* ---- Freestanding byte helpers (no libc imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* ---- Free-span pool helpers (AddMem / FindAdjacent semantics) ---- */

static void free_pool_reset(uint32_t base_kb, uint32_t size_kb) {
    uint32_t i;
    for (i = 0u; i < HIMEM_FREE_SPANS; i++) {
        g_free[i].in_use = 0u;
        g_free[i].base_kb = 0u;
        g_free[i].size_kb = 0u;
    }
    if (size_kb > 0u) {
        g_free[0].in_use = 1u;
        g_free[0].base_kb = base_kb;
        g_free[0].size_kb = size_kb;
    }
}

/* Add a block back to the free pool and coalesce overlapping/adjacent spans. */
static uint8_t free_pool_add(uint32_t base_kb, uint32_t size_kb) {
    uint32_t i;
    uint32_t merged = 1u;
    int32_t slot = -1;

    if (size_kb == 0u) {
        return 1u;
    }

    while (merged != 0u) {
        merged = 0u;
        for (i = 0u; i < HIMEM_FREE_SPANS; i++) {
            uint32_t sb, se, nb, ne;
            if (g_free[i].in_use == 0u) {
                continue;
            }
            sb = g_free[i].base_kb;
            se = sb + g_free[i].size_kb;
            nb = base_kb;
            ne = base_kb + size_kb;
            if (se >= nb && ne >= sb) {
                if (sb < nb) {
                    base_kb = sb;
                }
                if (se > ne) {
                    ne = se;
                }
                size_kb = ne - base_kb;
                g_free[i].in_use = 0u;
                g_free[i].base_kb = 0u;
                g_free[i].size_kb = 0u;
                merged = 1u;
            }
        }
    }

    for (i = 0u; i < HIMEM_FREE_SPANS; i++) {
        if (g_free[i].in_use == 0u) {
            slot = (int32_t)i;
            break;
        }
    }
    if (slot < 0) {
        return 0u;
    }
    g_free[slot].in_use = 1u;
    g_free[slot].base_kb = base_kb;
    g_free[slot].size_kb = size_kb;
    return 1u;
}

static uint8_t free_pool_alloc(uint32_t size_kb, uint32_t *out_base_kb) {
    uint32_t i;
    uint32_t best = HIMEM_FREE_SPANS;
    uint32_t best_base = 0xFFFFFFFFu;

    /* Lowest-address first fit for deterministic placement. */
    for (i = 0u; i < HIMEM_FREE_SPANS; i++) {
        if (g_free[i].in_use != 0u && g_free[i].size_kb >= size_kb) {
            if (g_free[i].base_kb < best_base) {
                best_base = g_free[i].base_kb;
                best = i;
            }
        }
    }
    if (best == HIMEM_FREE_SPANS) {
        return 0u;
    }

    *out_base_kb = g_free[best].base_kb;
    if (g_free[best].size_kb == size_kb) {
        g_free[best].in_use = 0u;
        g_free[best].base_kb = 0u;
        g_free[best].size_kb = 0u;
    } else {
        g_free[best].base_kb += size_kb;
        g_free[best].size_kb -= size_kb;
    }
    return 1u;
}

static uint8_t free_pool_take_at(uint32_t base_kb, uint32_t size_kb) {
    uint32_t i;
    for (i = 0u; i < HIMEM_FREE_SPANS; i++) {
        uint32_t sb, se;
        if (g_free[i].in_use == 0u) {
            continue;
        }
        sb = g_free[i].base_kb;
        se = sb + g_free[i].size_kb;
        if (sb == base_kb && g_free[i].size_kb >= size_kb) {
            if (g_free[i].size_kb == size_kb) {
                g_free[i].in_use = 0u;
                g_free[i].base_kb = 0u;
                g_free[i].size_kb = 0u;
            } else {
                g_free[i].base_kb += size_kb;
                g_free[i].size_kb -= size_kb;
            }
            return 1u;
        }
        (void)se;
    }
    return 0u;
}

/* ---- Handle helpers (himem4.asm: ValidateHandle) ---- */

static int32_t validate_handle_idx(uint32_t handle) {
    uint32_t idx;
    if (handle == 0u || handle > HIMEM_DEFHANDLES) {
        return -1;
    }
    idx = handle - 1u;
    if (g_handles[idx].flags != HIMEM_USEDFLAG) {
        return -1;
    }
    return (int32_t)idx;
}

static uint32_t count_unused_handles(void) {
    uint32_t i;
    uint32_t n = 0u;
    for (i = 0u; i < HIMEM_DEFHANDLES; i++) {
        if (g_handles[i].flags != HIMEM_USEDFLAG) {
            n++;
        }
    }
    return n;
}

/* ---- Initialization and version (himem.asm / himem4.asm) ---- */

WASM_EXPORT void himem_init(uint32_t ext_mem_kb, uint32_t min_hma_bytes, uint32_t int15_mem_kb) {
    uint32_t i;
    uint32_t capped_kb;
    uint32_t reserve_kb;

    for (i = 0u; i < HIMEM_DEFHANDLES; i++) {
        g_handles[i].flags = HIMEM_UNUSEDFLAG;
        g_handles[i].lock_count = 0u;
        g_handles[i].base_kb = 0u;
        g_handles[i].size_kb = 0u;
    }
    for (i = 0u; i < HIMEM_MAX_UMBS; i++) {
        g_umbs[i].state = 0u;
        g_umbs[i].seg = 0u;
        g_umbs[i].paras = 0u;
    }
    zero_bytes(g_move_buf, HIMEM_MOVE_STRUCT_SIZE);

    /* HookInt15 caps XMS-managed extended memory at 15 MB if larger. */
    capped_kb = ext_mem_kb;
    if (capped_kb > HIMEM_EXT_LIMIT_KB) {
        capped_kb = HIMEM_EXT_LIMIT_KB;
    }

    g_ext_total_kb = capped_kb;
    g_int15_mem_kb = int15_mem_kb;
    g_min_hma_size = min_hma_bytes;
    g_winbug_fix = 0u;
    g_hma_in_use = 0u;
    g_vdisk_found = 0u;
    g_can_change_a20 = 1u;
    g_global_enable = 0u;
    g_a20_refcount = 0u;
    g_a20_state = 0u;
    g_last_error = ERR_OK;
    g_last_query_max = 0u;
    g_last_query_tot = 0u;
    g_last_lock_addr = 0u;
    g_last_umb_seg = 0u;
    g_last_umb_size = 0u;
    g_last_src_lin = 0u;
    g_last_dst_lin = 0u;

    /* HMA exists if >= 64 KB extended memory and no INT 15h reservation. */
    if (capped_kb >= HIMEM_HMA_SIZE_KB && int15_mem_kb == 0u) {
        g_hma_exists = 1u;
        g_hma_may_exist = 1u;
    } else {
        g_hma_exists = 0u;
        g_hma_may_exist = 0u;
    }

    /* HookInt15 reserves max(HMA ? 64 : 0, int15_mem_kb) from base 1024 KB. */
    reserve_kb = g_hma_exists ? HIMEM_HMA_SIZE_KB : 0u;
    if (int15_mem_kb > reserve_kb) {
        reserve_kb = int15_mem_kb;
    }
    if (reserve_kb > capped_kb) {
        reserve_kb = capped_kb;
    }

    g_ext_base_kb = HIMEM_EXT_BASE_KB + reserve_kb;
    g_ext_pool_kb = capped_kb - reserve_kb;
    free_pool_reset(g_ext_base_kb, g_ext_pool_kb);
}

WASM_EXPORT uint32_t himem_get_xms_version(void) {
    return HIMEM_XMS_VERSION;
}

WASM_EXPORT uint32_t himem_get_driver_version(void) {
    return HIMEM_DRIVER_VERSION;
}

WASM_EXPORT uint32_t himem_get_xms30_version(void) {
    return HIMEM_XMS30_VERSION;
}

WASM_EXPORT uint32_t himem_get_max_handles(void) {
    return HIMEM_DEFHANDLES;
}

WASM_EXPORT uint32_t himem_get_last_error(void) {
    return (uint32_t)g_last_error;
}

WASM_EXPORT void himem_set_vdisk(uint8_t found) {
    g_vdisk_found = found ? 1u : 0u;
}

WASM_EXPORT uint32_t himem_is_vdisk_found(void) {
    return (uint32_t)g_vdisk_found;
}

/* ---- HMA state machine (himem.asm: RequestHMA / ReleaseHMA) ---- */

WASM_EXPORT uint32_t himem_hma_exists(void) {
    return (uint32_t)g_hma_exists;
}

WASM_EXPORT uint32_t himem_hma_is_allocated(void) {
    return (uint32_t)g_hma_in_use;
}

WASM_EXPORT uint32_t himem_hma_size_bytes(void) {
    return HIMEM_HMA_SIZE_BYTES;
}

WASM_EXPORT uint32_t himem_hma_linear_addr(void) {
    return HIMEM_HMA_LINEAR_ADDR;
}

WASM_EXPORT void himem_hma_set_min_size(uint32_t min_bytes) {
    g_min_hma_size = min_bytes;
}

WASM_EXPORT uint32_t himem_hma_request(uint32_t bytes, uint8_t al) {
    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    /* WIN386 2.11 workaround (himem.asm: RequestHMA). */
    if (al == 0x40u && bytes == g_winbug_fix && g_winbug_fix != 0u) {
        g_last_error = ERR_HMAINUSE;
        return 0u;
    }
    if (g_hma_in_use != 0u) {
        g_last_error = ERR_HMAINUSE;
        return 0u;
    }
    if (g_hma_exists == 0u) {
        g_last_error = ERR_HMANOTEXIST;
        return 0u;
    }
    if (bytes < g_min_hma_size) {
        g_last_error = ERR_HMAMINSIZE;
        return 0u;
    }
    g_hma_in_use = 1u;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_hma_release(void) {
    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    if (g_hma_in_use == 0u) {
        g_last_error = ERR_HMANOTALLOCED;
        return 0u;
    }
    g_hma_in_use = 0u;
    g_last_error = ERR_OK;
    return 1u;
}

/* ---- A20 line refcount state machine (himem.asm) ---- */

WASM_EXPORT void himem_a20_set_can_change(uint8_t can_change) {
    g_can_change_a20 = can_change ? 1u : 0u;
}

WASM_EXPORT uint32_t himem_a20_local_enable(void) {
    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    if (g_can_change_a20 == 0u) {
        g_last_error = ERR_OK;
        return 1u;
    }
    g_a20_state = 1u;
    g_a20_refcount++;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_a20_local_disable(void) {
    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    if (g_can_change_a20 == 0u) {
        g_last_error = ERR_OK;
        return 1u;
    }
    if (g_a20_refcount == 0u) {
        g_last_error = ERR_A20;
        return 0u;
    }
    if (g_a20_refcount == 1u) {
        g_a20_state = 0u;
    } else {
        g_a20_state = 1u;
    }
    g_a20_refcount--;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_a20_global_enable(void) {
    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    if (g_global_enable != 0u) {
        g_last_error = ERR_OK;
        return 1u;
    }
    if (himem_a20_local_enable() == 0u) {
        g_last_error = ERR_A20;
        return 0u;
    }
    g_global_enable = 1u;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_a20_global_disable(void) {
    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    if (g_global_enable == 0u) {
        g_last_error = ERR_OK;
        return 1u;
    }
    if (himem_a20_local_disable() == 0u) {
        g_last_error = ERR_A20;
        return 0u;
    }
    g_global_enable = 0u;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_a20_query(void) {
    g_last_error = ERR_OK;
    return (uint32_t)g_a20_state;
}

WASM_EXPORT uint32_t himem_a20_get_refcount(void) {
    return g_a20_refcount;
}

WASM_EXPORT uint32_t himem_a20_is_global_enabled(void) {
    return (uint32_t)g_global_enable;
}

/* ---- XMS EMB handle table (himem4.asm) ---- */

WASM_EXPORT uint32_t himem_query_free_kb(void) {
    uint32_t i;
    uint32_t total = 0u;
    uint32_t largest = 0u;

    for (i = 0u; i < HIMEM_FREE_SPANS; i++) {
        if (g_free[i].in_use != 0u) {
            total += g_free[i].size_kb;
            if (g_free[i].size_kb > largest) {
                largest = g_free[i].size_kb;
            }
        }
    }
    g_last_query_tot = total;
    g_last_query_max = largest;
    g_winbug_fix = total;
    if (total == 0u) {
        g_last_error = ERR_OUTOMEMORY;
    } else {
        g_last_error = ERR_OK;
    }
    return total;
}

WASM_EXPORT uint32_t himem_largest_free_kb(void) {
    (void)himem_query_free_kb();
    return g_last_query_max;
}

WASM_EXPORT uint32_t himem_get_free_handle_count(void) {
    return count_unused_handles();
}

WASM_EXPORT uint32_t himem_emb_alloc(uint32_t size_kb) {
    uint32_t i;
    uint32_t base_kb = 0u;
    int32_t free_idx = -1;

    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }

    for (i = 0u; i < HIMEM_DEFHANDLES; i++) {
        if (g_handles[i].flags == HIMEM_UNUSEDFLAG) {
            free_idx = (int32_t)i;
            break;
        }
    }
    if (free_idx < 0) {
        g_last_error = ERR_OUTOHANDLES;
        return 0u;
    }

    if (size_kb > 0u) {
        if (free_pool_alloc(size_kb, &base_kb) == 0u) {
            g_last_error = ERR_OUTOMEMORY;
            return 0u;
        }
    } else {
        base_kb = 0u;
    }

    g_handles[free_idx].flags = HIMEM_USEDFLAG;
    g_handles[free_idx].lock_count = 0u;
    g_handles[free_idx].base_kb = base_kb;
    g_handles[free_idx].size_kb = size_kb;
    g_last_error = ERR_OK;
    return (uint32_t)free_idx + 1u;
}

WASM_EXPORT uint32_t himem_emb_free(uint32_t handle) {
    int32_t idx;

    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    idx = validate_handle_idx(handle);
    if (idx < 0) {
        g_last_error = ERR_INVALIDHANDLE;
        return 0u;
    }
    if (g_handles[idx].lock_count != 0u) {
        g_last_error = ERR_EMBLOCKED;
        return 0u;
    }

    if (g_handles[idx].size_kb > 0u) {
        (void)free_pool_add(g_handles[idx].base_kb, g_handles[idx].size_kb);
    }
    g_handles[idx].flags = HIMEM_UNUSEDFLAG;
    g_handles[idx].lock_count = 0u;
    g_handles[idx].base_kb = 0u;
    g_handles[idx].size_kb = 0u;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_emb_lock(uint32_t handle) {
    int32_t idx;

    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    idx = validate_handle_idx(handle);
    if (idx < 0) {
        g_last_error = ERR_INVALIDHANDLE;
        return 0u;
    }
    if (g_handles[idx].lock_count == 0xFFu) {
        g_last_error = ERR_LOCKOVERFLOW;
        return 0u;
    }
    g_handles[idx].lock_count++;
    g_last_lock_addr = g_handles[idx].base_kb << 10;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_emb_get_lock_addr(void) {
    return g_last_lock_addr;
}

WASM_EXPORT uint32_t himem_emb_unlock(uint32_t handle) {
    int32_t idx;

    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    idx = validate_handle_idx(handle);
    if (idx < 0) {
        g_last_error = ERR_INVALIDHANDLE;
        return 0u;
    }
    if (g_handles[idx].lock_count == 0u) {
        g_last_error = ERR_EMBUNLOCKED;
        return 0u;
    }
    g_handles[idx].lock_count--;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_emb_realloc(uint32_t handle, uint32_t new_size_kb) {
    int32_t idx;
    uint32_t old_base;
    uint32_t old_size;
    uint32_t new_base = 0u;

    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }
    idx = validate_handle_idx(handle);
    if (idx < 0) {
        g_last_error = ERR_INVALIDHANDLE;
        return 0u;
    }
    if (g_handles[idx].lock_count != 0u) {
        g_last_error = ERR_EMBLOCKED;
        return 0u;
    }

    old_base = g_handles[idx].base_kb;
    old_size = g_handles[idx].size_kb;
    if (new_size_kb == old_size) {
        g_last_error = ERR_OK;
        return 1u;
    }

    if (new_size_kb == 0u) {
        (void)free_pool_add(old_base, old_size);
        g_handles[idx].base_kb = 0u;
        g_handles[idx].size_kb = 0u;
        g_last_error = ERR_OK;
        return 1u;
    }

    if (new_size_kb < old_size) {
        uint32_t tail_kb = old_size - new_size_kb;
        (void)free_pool_add(old_base + new_size_kb, tail_kb);
        g_handles[idx].size_kb = new_size_kb;
        g_last_error = ERR_OK;
        return 1u;
    }

    /* Try growing in place first. */
    if (old_size > 0u) {
        uint32_t grow_kb = new_size_kb - old_size;
        if (free_pool_take_at(old_base + old_size, grow_kb) != 0u) {
            g_handles[idx].size_kb = new_size_kb;
            g_last_error = ERR_OK;
            return 1u;
        }
    }

    /* Allocate new block and release old block only if allocation succeeds. */
    if (free_pool_alloc(new_size_kb, &new_base) == 0u) {
        g_last_error = ERR_OUTOMEMORY;
        return 0u;
    }
    if (old_size > 0u) {
        (void)free_pool_add(old_base, old_size);
    }
    g_handles[idx].base_kb = new_base;
    g_handles[idx].size_kb = new_size_kb;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_emb_get_base_kb(uint32_t handle) {
    int32_t idx = validate_handle_idx(handle);
    if (idx < 0) {
        return 0u;
    }
    return g_handles[idx].base_kb;
}

WASM_EXPORT uint32_t himem_emb_get_size_kb(uint32_t handle) {
    int32_t idx = validate_handle_idx(handle);
    if (idx < 0) {
        return 0u;
    }
    return g_handles[idx].size_kb;
}

WASM_EXPORT uint32_t himem_emb_get_lock_count(uint32_t handle) {
    int32_t idx = validate_handle_idx(handle);
    if (idx < 0) {
        return 0u;
    }
    return (uint32_t)g_handles[idx].lock_count;
}

WASM_EXPORT uint32_t himem_emb_get_flags(uint32_t handle) {
    if (handle == 0u || handle > HIMEM_DEFHANDLES) {
        return 0u;
    }
    return (uint32_t)g_handles[handle - 1u].flags;
}

/* ---- UMB manager helpers (himem4.asm: RequestUMB / ReleaseUMB) ---- */

WASM_EXPORT uint32_t himem_umb_add_arena(uint32_t seg, uint32_t paras) {
    uint32_t i;
    if (paras == 0u) {
        return 0u;
    }
    for (i = 0u; i < HIMEM_MAX_UMBS; i++) {
        if (g_umbs[i].state == 0u) {
            g_umbs[i].state = 1u;
            g_umbs[i].seg = seg;
            g_umbs[i].paras = paras;
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t himem_umb_request(uint32_t paras) {
    uint32_t i;
    uint32_t largest = 0u;
    int32_t free_slot = -1;
    int32_t fit_idx = -1;

    for (i = 0u; i < HIMEM_MAX_UMBS; i++) {
        if (g_umbs[i].state == 0u && free_slot < 0) {
            free_slot = (int32_t)i;
        } else if (g_umbs[i].state == 1u) {
            if (g_umbs[i].paras > largest) {
                largest = g_umbs[i].paras;
            }
            if (fit_idx < 0 && g_umbs[i].paras >= paras) {
                fit_idx = (int32_t)i;
            }
        }
    }

    if (largest == 0u) {
        g_last_umb_seg = 0u;
        g_last_umb_size = 0u;
        g_last_error = ERR_NOUMBS;
        return 0u;
    }
    if (fit_idx < 0) {
        g_last_umb_seg = 0u;
        g_last_umb_size = largest;
        g_last_error = ERR_UMBSIZETOOBIG;
        return 0u;
    }
    if (g_umbs[fit_idx].paras > paras && free_slot >= 0) {
        g_umbs[free_slot].state = 1u;
        g_umbs[free_slot].seg = g_umbs[fit_idx].seg + paras;
        g_umbs[free_slot].paras = g_umbs[fit_idx].paras - paras;
        g_umbs[fit_idx].paras = paras;
    }
    g_umbs[fit_idx].state = 2u;
    g_last_umb_seg = g_umbs[fit_idx].seg;
    g_last_umb_size = g_umbs[fit_idx].paras;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_umb_release(uint32_t seg) {
    uint32_t i;
    int32_t found = -1;
    uint32_t merged = 1u;

    for (i = 0u; i < HIMEM_MAX_UMBS; i++) {
        if (g_umbs[i].state == 2u && g_umbs[i].seg == seg) {
            found = (int32_t)i;
            break;
        }
    }
    if (found < 0) {
        g_last_error = ERR_INVALIDUMB;
        return 0u;
    }
    g_umbs[found].state = 1u;

    /* Coalesce adjacent free UMB blocks. */
    while (merged != 0u) {
        uint32_t j;
        merged = 0u;
        for (i = 0u; i < HIMEM_MAX_UMBS; i++) {
            if (g_umbs[i].state != 1u) {
                continue;
            }
            for (j = 0u; j < HIMEM_MAX_UMBS; j++) {
                if (j == i || g_umbs[j].state != 1u) {
                    continue;
                }
                if (g_umbs[i].seg + g_umbs[i].paras == g_umbs[j].seg) {
                    g_umbs[i].paras += g_umbs[j].paras;
                    g_umbs[j].state = 0u;
                    g_umbs[j].seg = 0u;
                    g_umbs[j].paras = 0u;
                    merged = 1u;
                }
            }
        }
    }

    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_umb_get_last_seg(void) {
    return g_last_umb_seg;
}

WASM_EXPORT uint32_t himem_umb_get_last_size(void) {
    return g_last_umb_size;
}

/* ---- XMS error code classifier (himem.inc) ---- */

WASM_EXPORT uint32_t himem_error_class(uint8_t code) {
    if (code == ERR_OK) {
        return HIMEM_ERRCLASS_OK;
    }
    if (code == ERR_NOTIMPLEMENTED || code == ERR_VDISKFOUND ||
        code == ERR_A20 || code == ERR_GENERAL || code == ERR_UNRECOVERABLE) {
        return HIMEM_ERRCLASS_GENERAL;
    }
    if (code >= ERR_HMANOTEXIST && code <= ERR_HMANOTALLOCED) {
        return HIMEM_ERRCLASS_HMA;
    }
    if (code >= ERR_OUTOMEMORY && code <= ERR_LOCKFAIL) {
        return HIMEM_ERRCLASS_EMB;
    }
    if (code >= ERR_UMBSIZETOOBIG && code <= ERR_INVALIDUMB) {
        return HIMEM_ERRCLASS_UMB;
    }
    return HIMEM_ERRCLASS_UNKNOWN;
}

WASM_EXPORT uint32_t himem_error_is_valid(uint8_t code) {
    return (himem_error_class(code) != HIMEM_ERRCLASS_UNKNOWN) ? 1u : 0u;
}

WASM_EXPORT uint32_t himem_error_is_fatal(uint8_t code) {
    if (code == ERR_VDISKFOUND || code == ERR_GENERAL ||
        code == ERR_UNRECOVERABLE || code == ERR_PARITY) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t himem_error_name(uint8_t code) {
    const char *s = "ERR_UNKNOWN";
    switch (code) {
        case ERR_OK:             s = "ERR_OK"; break;
        case ERR_NOTIMPLEMENTED: s = "ERR_NOTIMPLEMENTED"; break;
        case ERR_VDISKFOUND:     s = "ERR_VDISKFOUND"; break;
        case ERR_A20:            s = "ERR_A20"; break;
        case ERR_GENERAL:        s = "ERR_GENERAL"; break;
        case ERR_UNRECOVERABLE:  s = "ERR_UNRECOVERABLE"; break;
        case ERR_HMANOTEXIST:    s = "ERR_HMANOTEXIST"; break;
        case ERR_HMAINUSE:       s = "ERR_HMAINUSE"; break;
        case ERR_HMAMINSIZE:     s = "ERR_HMAMINSIZE"; break;
        case ERR_HMANOTALLOCED:  s = "ERR_HMANOTALLOCED"; break;
        case ERR_OUTOMEMORY:     s = "ERR_OUTOMEMORY"; break;
        case ERR_OUTOHANDLES:    s = "ERR_OUTOHANDLES"; break;
        case ERR_INVALIDHANDLE:  s = "ERR_INVALIDHANDLE"; break;
        case ERR_SHINVALID:      s = "ERR_SHINVALID"; break;
        case ERR_SOINVALID:      s = "ERR_SOINVALID"; break;
        case ERR_DHINVALID:      s = "ERR_DHINVALID"; break;
        case ERR_DOINVALID:      s = "ERR_DOINVALID"; break;
        case ERR_LENINVALID:     s = "ERR_LENINVALID"; break;
        case ERR_OVERLAP:        s = "ERR_OVERLAP"; break;
        case ERR_PARITY:         s = "ERR_PARITY"; break;
        case ERR_EMBUNLOCKED:    s = "ERR_EMBUNLOCKED"; break;
        case ERR_EMBLOCKED:      s = "ERR_EMBLOCKED"; break;
        case ERR_LOCKOVERFLOW:   s = "ERR_LOCKOVERFLOW"; break;
        case ERR_LOCKFAIL:       s = "ERR_LOCKFAIL"; break;
        case ERR_UMBSIZETOOBIG:  s = "ERR_UMBSIZETOOBIG"; break;
        case ERR_NOUMBS:         s = "ERR_NOUMBS"; break;
        case ERR_INVALIDUMB:     s = "ERR_INVALIDUMB"; break;
        default: break;
    }
    return (uint32_t)(uintptr_t)s;
}

/* ---- ExtMemMoveStruct validator & bounds checker (himem5.asm) ---- */

static uint8_t resolve_move_endpoint(
    uint32_t handle,
    uint32_t offset,
    uint32_t count,
    uint8_t is_source,
    uint32_t *out_linear
) {
    if (handle == 0u) {
        /* Conventional memory: offset encodes SEG:OFF (seg in high 16 bits). */
        uint32_t off16 = offset & 0xFFFFu;
        uint32_t seg16 = (offset >> 16) & 0xFFFFu;
        uint32_t lin = (seg16 << 4) + off16;
        if (lin > HIMEM_CONV_HMA_LIMIT || count > (HIMEM_CONV_HMA_LIMIT - lin)) {
            return ERR_LENINVALID;
        }
        *out_linear = lin;
        return ERR_OK;
    }

    int32_t idx = validate_handle_idx(handle);
    if (idx < 0) {
        return is_source ? ERR_SHINVALID : ERR_DHINVALID;
    }
    uint32_t block_bytes = g_handles[idx].size_kb << 10;
    if (offset > block_bytes) {
        return is_source ? ERR_SOINVALID : ERR_DOINVALID;
    }
    if (count > (block_bytes - offset)) {
        return ERR_LENINVALID;
    }
    *out_linear = (g_handles[idx].base_kb << 10) + offset;
    return ERR_OK;
}

WASM_EXPORT uint32_t himem_move_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_move_buf;
}

WASM_EXPORT uint32_t himem_move_src_linear(void) {
    return g_last_src_lin;
}

WASM_EXPORT uint32_t himem_move_dst_linear(void) {
    return g_last_dst_lin;
}

WASM_EXPORT void himem_move_buf_pack(
    uint32_t length,
    uint32_t src_handle,
    uint32_t src_offset,
    uint32_t dst_handle,
    uint32_t dst_offset
) {
    write_u32_le(&g_move_buf[0], length);
    write_u16_le(&g_move_buf[4], src_handle);
    write_u32_le(&g_move_buf[6], src_offset);
    write_u16_le(&g_move_buf[10], dst_handle);
    write_u32_le(&g_move_buf[12], dst_offset);
}

WASM_EXPORT uint32_t himem_validate_move(
    uint32_t length,
    uint32_t src_handle,
    uint32_t src_offset,
    uint32_t dst_handle,
    uint32_t dst_offset
) {
    uint8_t err;
    uint32_t src_lin = 0u;
    uint32_t dst_lin = 0u;

    g_last_src_lin = 0u;
    g_last_dst_lin = 0u;

    if (g_vdisk_found != 0u) {
        g_last_error = ERR_VDISKFOUND;
        return 0u;
    }

    /* Zero-length move succeeds immediately (himem5.asm: jcxz MEM2_Exit). */
    if (length == 0u) {
        g_last_error = ERR_OK;
        return 1u;
    }

    err = resolve_move_endpoint(src_handle, src_offset, length, 1u, &src_lin);
    if (err != ERR_OK) {
        g_last_error = err;
        return 0u;
    }
    err = resolve_move_endpoint(dst_handle, dst_offset, length, 0u, &dst_lin);
    if (err != ERR_OK) {
        g_last_error = err;
        return 0u;
    }

    /* Odd byte count is rejected (himem5.asm: rcr count, 1 / jc MEM2_InvCount). */
    if ((length & 1u) != 0u) {
        g_last_error = ERR_LENINVALID;
        return 0u;
    }

    /* XMS 3.0 forward-overlap check: src_lin < dst_lin < src_lin + length. */
    if (src_lin < dst_lin && (dst_lin - src_lin) < length) {
        g_last_error = ERR_OVERLAP;
        return 0u;
    }

    g_last_src_lin = src_lin;
    g_last_dst_lin = dst_lin;
    g_last_error = ERR_OK;
    return 1u;
}

WASM_EXPORT uint32_t himem_validate_move_buf(void) {
    uint32_t length     = read_u32_le(&g_move_buf[0]);
    uint32_t src_handle = read_u16_le(&g_move_buf[4]);
    uint32_t src_offset = read_u32_le(&g_move_buf[6]);
    uint32_t dst_handle = read_u16_le(&g_move_buf[10]);
    uint32_t dst_offset = read_u32_le(&g_move_buf[12]);
    return himem_validate_move(length, src_handle, src_offset, dst_handle, dst_offset);
}
