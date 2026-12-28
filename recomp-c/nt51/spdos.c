/*
 * NT 5.1 (Windows XP SP1) SoftPC EMS 4.0 Manager core ported from real
 * NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/softpc.new/base/inc/emm.h:
 *       VERSION (0x40), EMM_PAGE_SIZE (0x4000, 16 KiB),
 *       MAX_NO_HANDLES (255 in EMS 4.0; capped at 32 here for compact WASM),
 *       MIN_FUNC_NO (0x40), MAX_FUNC_NO (0x5d), NAME_LENGTH (8),
 *       UNMAPPED (-1), EMPTY (-1), LEAVE (-2), FREE (-3),
 *       EMM_SUCCESS (0x00), EMM_HW_ERROR (0x81), BAD_HANDLE (0x83),
 *       BAD_FUNC_CODE (0x84), NO_MORE_HANDLES (0x85), MAP_SAVED (0x86),
 *       NOT_ENOUGH_PAGES (0x87), NO_MORE_PAGES (0x88), BAD_LOG_PAGE (0x8a),
 *       BAD_PHYS_PAGE (0x8b), MAP_IN_USE (0x8d), NO_MAP (0x8e),
 *       BAD_SUB_FUNC (0x8f), NOT_SUPPORTED (0x91), MOVE_MEM_OVERLAP (0x92),
 *       TOO_FEW_PAGES (0x93), OFFSET_TOO_BIG (0x95), LENGTH_GT_1M (0x96),
 *       XCHG_MEM_OVERLAP (0x97), BAD_TYPE (0x98), UNSUPPORTED_ALT_REGS (0x9a),
 *       NO_FREE_ALT_REGS (0x9b), NO_ALT_REGS (0x9c), INVALID_ALT_REG (0x9d),
 *       HANDLE_NOT_FOUND (0xa0), NAME_EXISTS (0xa1), WRAP_OVER_1M (0xa2),
 *       BAD_MAP (0xa3), ACCESS_DENIED (0xa4).
 *   - base/mvdm/softpc.new/base/dos/emm_mngr.c:
 *       init_expanded_memory(), get_new_handle(), free_handle(),
 *       reallocate_handle(), handle_ok(), set_no_pages(), get_no_pages(),
 *       set_EMpage_no(), get_EMpage_no(), set_name(), get_name(),
 *       alloc_page(), free_page(), map_page(), unmap_page(),
 *       map_saved(), save_map(), restore_map(), page_status(),
 *       get_total_pages(), get_unallocated_pages(), get_base_address(),
 *       get_total_handles(), get_total_open_handles(), get_no_phys_pages(),
 *       get_page_seg(), get_map_size().
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, memcmp, malloc, or __multi3).
 *   - All large buffers are static (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint32_t to avoid signext i8 ABI issues.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from emm.h ---- */

#define SPDOS_EMS_VERSION           0x40u
#define SPDOS_EMM_PAGE_SIZE         0x4000u  /* 16 KiB per logical/EM page */
#define SPDOS_EMM_PAGE_PARAS        0x0400u  /* EMM_PAGE_SIZE >> 4 */
#define SPDOS_MAX_HANDLES           32u      /* compact cap (spec allows 255) */
#define SPDOS_MAX_PHYS_PAGES        4u       /* 4 x 16 KiB = 64 KiB frame */
#define SPDOS_MAX_EM_PAGES          1024u    /* up to 16 MiB expanded memory */
#define SPDOS_DEFAULT_EM_PAGES      256u     /* 4 MiB default pool */
#define SPDOS_NAME_LENGTH           8u       /* NAME_LENGTH */
#define SPDOS_FRAME_D000            0xD000u
#define SPDOS_FRAME_E000            0xE000u
#define SPDOS_ONE_MEG               0x100000u

#define SPDOS_MIN_FUNC_NO           0x40u    /* MIN_FUNC_NO */
#define SPDOS_MAX_FUNC_NO           0x5Du    /* MAX_FUNC_NO (PROD) */

/* Sentinel values matching emm.h (encoded as int32_t / uint32_t) */
#define SPDOS_EMPTY                 (-1)
#define SPDOS_LEAVE                 (-2)
#define SPDOS_FREE                  (-3)
#define SPDOS_UNMAPPED              (-1)
#define SPDOS_INVALID_U32           0xFFFFFFFFu

/* INT 67h status codes from emm.h */
#define SPDOS_EMM_SUCCESS           0x00u
#define SPDOS_EMM_SW_ERROR          0x80u
#define SPDOS_EMM_HW_ERROR          0x81u
#define SPDOS_EMM_BUSY              0x82u
#define SPDOS_BAD_HANDLE            0x83u
#define SPDOS_BAD_FUNC_CODE         0x84u
#define SPDOS_NO_MORE_HANDLES       0x85u
#define SPDOS_MAP_SAVED             0x86u
#define SPDOS_NOT_ENOUGH_PAGES      0x87u
#define SPDOS_NO_MORE_PAGES         0x88u
#define SPDOS_ZERO_PAGES            0x89u
#define SPDOS_BAD_LOG_PAGE          0x8Au
#define SPDOS_BAD_PHYS_PAGE         0x8Bu
#define SPDOS_SAVE_AREA_FULL        0x8Cu
#define SPDOS_MAP_IN_USE            0x8Du
#define SPDOS_NO_MAP                0x8Eu
#define SPDOS_BAD_SUB_FUNC          0x8Fu
#define SPDOS_NOT_SUPPORTED         0x91u
#define SPDOS_MOVE_MEM_OVERLAP      0x92u
#define SPDOS_TOO_FEW_PAGES         0x93u
#define SPDOS_CONV_EXT_OVERLAP      0x94u
#define SPDOS_OFFSET_TOO_BIG        0x95u
#define SPDOS_LENGTH_GT_1M          0x96u
#define SPDOS_XCHG_MEM_OVERLAP      0x97u
#define SPDOS_BAD_TYPE              0x98u
#define SPDOS_UNSUPPORTED_ALT_REGS  0x9Au
#define SPDOS_NO_FREE_ALT_REGS      0x9Bu
#define SPDOS_NO_ALT_REGS           0x9Cu
#define SPDOS_INVALID_ALT_REG       0x9Du
#define SPDOS_NO_DMA_CHANNELS       0x9Eu
#define SPDOS_INVALID_DMA_CHANNEL   0x9Fu
#define SPDOS_HANDLE_NOT_FOUND      0xA0u
#define SPDOS_NAME_EXISTS           0xA1u
#define SPDOS_WRAP_OVER_1M          0xA2u
#define SPDOS_BAD_MAP               0xA3u
#define SPDOS_ACCESS_DENIED         0xA4u

/* INT 67h status classification codes */
#define SPDOS_STATUS_OK             0u
#define SPDOS_STATUS_ERR_32         1u  /* 0x80..0x8F EMS 3.2 */
#define SPDOS_STATUS_ERR_40         2u  /* 0x91..0xA4 EMS 4.0 */
#define SPDOS_STATUS_UNKNOWN        3u

/* INT 67h AH function classification codes */
#define SPDOS_FUNC_INVALID          0u
#define SPDOS_FUNC_EMS32            1u  /* 0x40..0x4F */
#define SPDOS_FUNC_EMS40            2u  /* 0x50..0x5D */

/* EMM_MOVE_EXCHANGE wire size (LIM EMS 4.0 INT 67h AH=57h) */
#define SPDOS_MOVE_STRUCT_SIZE      18u
#define SPDOS_MEM_TYPE_CONV         0u
#define SPDOS_MEM_TYPE_EMS          1u

/* Field indices for spdos_move_get_field */
#define SPDOS_MF_REGION_LEN         0u
#define SPDOS_MF_SRC_TYPE           1u
#define SPDOS_MF_SRC_HANDLE         2u
#define SPDOS_MF_SRC_OFF            3u
#define SPDOS_MF_SRC_SEG            4u
#define SPDOS_MF_DST_TYPE           5u
#define SPDOS_MF_DST_HANDLE         6u
#define SPDOS_MF_DST_OFF            7u
#define SPDOS_MF_DST_SEG            8u

/* ---- Static EMS state ---- */

struct spdos_ems_handle {
    uint8_t active;
    uint8_t name[SPDOS_NAME_LENGTH];
    uint16_t page_count;
    int16_t saved_map[SPDOS_MAX_PHYS_PAGES];
    int16_t saved_handle[SPDOS_MAX_PHYS_PAGES];
    int16_t em_pages[SPDOS_MAX_EM_PAGES];
};

/* Static tables keep wasm32 stack usage near zero. */
static struct spdos_ems_handle g_handles[SPDOS_MAX_HANDLES];
static uint8_t g_em_page_used[SPDOS_MAX_EM_PAGES];
static uint16_t g_phys_seg[SPDOS_MAX_PHYS_PAGES];
static int16_t g_mapped_em_page[SPDOS_MAX_PHYS_PAGES];
static int16_t g_mapped_handle[SPDOS_MAX_PHYS_PAGES];
static int16_t g_mapped_log_page[SPDOS_MAX_PHYS_PAGES];

static uint32_t g_base_seg = SPDOS_FRAME_D000;
static uint32_t g_total_pages = 0u;
static uint32_t g_free_pages = 0u;
static uint32_t g_open_handles = 0u;
static uint32_t g_initialized = 0u;

/* Shared scratch buffer for host/JS exchange (names, move struct, etc.). */
static uint8_t g_scratch[64];

/* Decoded EMM_MOVE_EXCHANGE fields */
static uint32_t g_mv_len = 0u;
static uint32_t g_mv_src_type = 0u;
static uint32_t g_mv_src_handle = 0u;
static uint32_t g_mv_src_off = 0u;
static uint32_t g_mv_src_seg = 0u;
static uint32_t g_mv_dst_type = 0u;
static uint32_t g_mv_dst_handle = 0u;
static uint32_t g_mv_dst_off = 0u;
static uint32_t g_mv_dst_seg = 0u;

/* ---- Internal helpers (no libc imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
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

static uint32_t names_equal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0u; i < SPDOS_NAME_LENGTH; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t name_is_empty(const uint8_t *a) {
    uint32_t i;
    for (i = 0u; i < SPDOS_NAME_LENGTH; i++) {
        if (a[i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

static int32_t alloc_em_page_internal(void) {
    uint32_t i;
    for (i = 0u; i < g_total_pages; i++) {
        if (!g_em_page_used[i]) {
            g_em_page_used[i] = 1u;
            g_free_pages--;
            return (int32_t)i;
        }
    }
    return -1;
}

static void free_em_page_internal(int32_t em_page) {
    uint32_t p;
    if (em_page < 0 || (uint32_t)em_page >= g_total_pages) {
        return;
    }
    /* Match emm_mngr.c free_page(): remove freed EM page from active map. */
    for (p = 0u; p < SPDOS_MAX_PHYS_PAGES; p++) {
        if (g_mapped_em_page[p] == (int16_t)em_page) {
            g_mapped_em_page[p] = (int16_t)SPDOS_EMPTY;
            g_mapped_handle[p] = (int16_t)SPDOS_EMPTY;
            g_mapped_log_page[p] = (int16_t)SPDOS_EMPTY;
        }
    }
    if (g_em_page_used[em_page]) {
        g_em_page_used[em_page] = 0u;
        g_free_pages++;
    }
}

static void reset_handle_slot(uint32_t h) {
    uint32_t i;
    g_handles[h].active = 0u;
    g_handles[h].page_count = 0u;
    for (i = 0u; i < SPDOS_NAME_LENGTH; i++) {
        g_handles[h].name[i] = 0u;
    }
    for (i = 0u; i < SPDOS_MAX_PHYS_PAGES; i++) {
        g_handles[h].saved_map[i] = (int16_t)SPDOS_FREE;
        g_handles[h].saved_handle[i] = (int16_t)SPDOS_FREE;
    }
}

static uint32_t handle_valid_internal(uint32_t h) {
    if (h >= SPDOS_MAX_HANDLES) {
        return 0u;
    }
    return g_handles[h].active ? 1u : 0u;
}

static uint32_t ranges_overlap(uint32_t a_start, uint32_t a_len,
                               uint32_t b_start, uint32_t b_len) {
    uint32_t a_end;
    uint32_t b_end;
    if (a_len == 0u || b_len == 0u) {
        return 0u;
    }
    a_end = a_start + a_len;
    b_end = b_start + b_len;
    if (a_start < b_end && b_start < a_end) {
        return 1u;
    }
    return 0u;
}

/* ---- Exported scratch helper ---- */

WASM_EXPORT uint32_t spdos_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t spdos_get_scratch_size(void) {
    return (uint32_t)sizeof(g_scratch);
}

/* ---- Exported initialization and manager queries (emm_mngr.c) ---- */

WASM_EXPORT uint32_t spdos_ems_init(uint32_t total_pages, uint32_t base_seg) {
    uint32_t i;

    if (base_seg == 0u) {
        base_seg = SPDOS_FRAME_D000;
    }
    if (base_seg != SPDOS_FRAME_D000 && base_seg != SPDOS_FRAME_E000) {
        return SPDOS_BAD_PHYS_PAGE;
    }
    if (total_pages == 0u) {
        total_pages = SPDOS_DEFAULT_EM_PAGES;
    }
    if (total_pages > SPDOS_MAX_EM_PAGES) {
        total_pages = SPDOS_MAX_EM_PAGES;
    }

    zero_bytes(g_em_page_used, SPDOS_MAX_EM_PAGES);
    zero_bytes(g_scratch, (uint32_t)sizeof(g_scratch));

    g_base_seg = base_seg;
    g_total_pages = total_pages;
    g_free_pages = total_pages;
    g_open_handles = 0u;

    for (i = 0u; i < SPDOS_MAX_PHYS_PAGES; i++) {
        g_phys_seg[i] = (uint16_t)(base_seg + (i * SPDOS_EMM_PAGE_PARAS));
        g_mapped_em_page[i] = (int16_t)SPDOS_EMPTY;
        g_mapped_handle[i] = (int16_t)SPDOS_EMPTY;
        g_mapped_log_page[i] = (int16_t)SPDOS_EMPTY;
    }

    for (i = 0u; i < SPDOS_MAX_HANDLES; i++) {
        reset_handle_slot(i);
    }

    /* Match emm_mngr.c init_expanded_memory(): reserve OS handle 0 with 0 pages. */
    g_handles[0].active = 1u;
    g_handles[0].page_count = 0u;
    g_open_handles = 1u;

    g_initialized = 1u;
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_ems_get_version(void) {
    return SPDOS_EMS_VERSION;
}

WASM_EXPORT uint32_t spdos_ems_get_base_seg(void) {
    return g_base_seg;
}

WASM_EXPORT uint32_t spdos_ems_get_page_seg(uint32_t phys_page) {
    if (phys_page >= SPDOS_MAX_PHYS_PAGES) {
        return SPDOS_INVALID_U32;
    }
    return (uint32_t)g_phys_seg[phys_page];
}

WASM_EXPORT uint32_t spdos_ems_get_no_phys_pages(void) {
    return SPDOS_MAX_PHYS_PAGES;
}

WASM_EXPORT uint32_t spdos_ems_get_total_pages(void) {
    return g_total_pages;
}

WASM_EXPORT uint32_t spdos_ems_get_free_pages(void) {
    return g_free_pages;
}

WASM_EXPORT uint32_t spdos_ems_get_total_handles(void) {
    return SPDOS_MAX_HANDLES;
}

WASM_EXPORT uint32_t spdos_ems_get_open_handles(void) {
    return g_open_handles;
}

WASM_EXPORT uint32_t spdos_ems_get_map_size(void) {
    /* NSIZE (2) * no_phys_pages (4) = 8 bytes */
    return SPDOS_MAX_PHYS_PAGES * 2u;
}

WASM_EXPORT uint32_t spdos_ems_handle_ok(uint32_t handle) {
    return handle_valid_internal(handle);
}

WASM_EXPORT uint32_t spdos_ems_get_handle_pages(uint32_t handle) {
    if (!handle_valid_internal(handle)) {
        return SPDOS_INVALID_U32;
    }
    return (uint32_t)g_handles[handle].page_count;
}

WASM_EXPORT uint32_t spdos_ems_get_em_page(uint32_t handle, uint32_t logical_page) {
    if (!handle_valid_internal(handle)) {
        return SPDOS_INVALID_U32;
    }
    if (logical_page >= (uint32_t)g_handles[handle].page_count) {
        return SPDOS_INVALID_U32;
    }
    return (uint32_t)(int32_t)g_handles[handle].em_pages[logical_page];
}

/* ---- Handle allocation, free, and reallocation ---- */

static uint32_t g_last_handle = SPDOS_INVALID_U32;

WASM_EXPORT uint32_t spdos_ems_get_last_handle(void) {
    return g_last_handle;
}

WASM_EXPORT uint32_t spdos_ems_alloc_handle(uint32_t num_pages) {
    uint32_t h;
    uint32_t i;
    int32_t em_page;

    g_last_handle = SPDOS_INVALID_U32;
    if (!g_initialized) {
        return SPDOS_EMM_HW_ERROR;
    }
    if (num_pages > g_total_pages) {
        return SPDOS_NOT_ENOUGH_PAGES;
    }
    if (num_pages > g_free_pages) {
        return SPDOS_NO_MORE_PAGES;
    }

    for (h = 0u; h < SPDOS_MAX_HANDLES; h++) {
        if (!g_handles[h].active) {
            break;
        }
    }
    if (h >= SPDOS_MAX_HANDLES) {
        return SPDOS_NO_MORE_HANDLES;
    }

    reset_handle_slot(h);
    g_handles[h].active = 1u;
    g_handles[h].page_count = (uint16_t)num_pages;
    for (i = 0u; i < num_pages; i++) {
        em_page = alloc_em_page_internal();
        if (em_page < 0) {
            /* Roll back partially allocated pages */
            uint32_t j;
            for (j = 0u; j < i; j++) {
                free_em_page_internal((int32_t)g_handles[h].em_pages[j]);
            }
            reset_handle_slot(h);
            return SPDOS_NO_MORE_PAGES;
        }
        g_handles[h].em_pages[i] = (int16_t)em_page;
    }

    g_open_handles++;
    g_last_handle = h;
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_ems_free_handle(uint32_t handle) {
    uint32_t i;

    if (!handle_valid_internal(handle)) {
        return SPDOS_BAD_HANDLE;
    }
    /* Reject deallocating handle with saved mapping context (MAP_SAVED). */
    if (g_handles[handle].saved_map[0] != (int16_t)SPDOS_FREE) {
        return SPDOS_MAP_SAVED;
    }

    for (i = 0u; i < (uint32_t)g_handles[handle].page_count; i++) {
        free_em_page_internal((int32_t)g_handles[handle].em_pages[i]);
    }
    reset_handle_slot(handle);
    if (g_open_handles > 0u) {
        g_open_handles--;
    }
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_ems_realloc_handle(uint32_t handle, uint32_t new_pages) {
    uint32_t old_pages;
    uint32_t delta;
    uint32_t i;
    int32_t em_page;

    if (!handle_valid_internal(handle)) {
        return SPDOS_BAD_HANDLE;
    }
    if (new_pages > g_total_pages) {
        return SPDOS_NOT_ENOUGH_PAGES;
    }

    old_pages = (uint32_t)g_handles[handle].page_count;
    if (new_pages == old_pages) {
        return SPDOS_EMM_SUCCESS;
    }

    if (new_pages > old_pages) {
        delta = new_pages - old_pages;
        if (delta > g_free_pages) {
            return SPDOS_NO_MORE_PAGES;
        }
        for (i = old_pages; i < new_pages; i++) {
            em_page = alloc_em_page_internal();
            if (em_page < 0) {
                uint32_t j;
                for (j = old_pages; j < i; j++) {
                    free_em_page_internal((int32_t)g_handles[handle].em_pages[j]);
                }
                return SPDOS_NO_MORE_PAGES;
            }
            g_handles[handle].em_pages[i] = (int16_t)em_page;
        }
    } else {
        for (i = new_pages; i < old_pages; i++) {
            free_em_page_internal((int32_t)g_handles[handle].em_pages[i]);
        }
    }

    g_handles[handle].page_count = (uint16_t)new_pages;
    return SPDOS_EMM_SUCCESS;
}

/* ---- 8-byte handle name get/set/find (INT 67h AH=53h/54h) ---- */

WASM_EXPORT uint32_t spdos_ems_set_handle_name(uint32_t handle, uint32_t name_ptr) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)name_ptr;
    uint8_t candidate[SPDOS_NAME_LENGTH];
    uint32_t i;
    uint32_t h;

    if (!handle_valid_internal(handle)) {
        return SPDOS_BAD_HANDLE;
    }
    if (name_ptr == 0u) {
        src = g_scratch;
    }
    for (i = 0u; i < SPDOS_NAME_LENGTH; i++) {
        candidate[i] = src[i];
    }

    /* Non-empty duplicate names return NAME_EXISTS (0xA1) per EMS 4.0. */
    if (!name_is_empty(candidate)) {
        for (h = 0u; h < SPDOS_MAX_HANDLES; h++) {
            if (h != handle && g_handles[h].active) {
                if (names_equal(g_handles[h].name, candidate)) {
                    return SPDOS_NAME_EXISTS;
                }
            }
        }
    }

    for (i = 0u; i < SPDOS_NAME_LENGTH; i++) {
        g_handles[handle].name[i] = candidate[i];
    }
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_ems_get_handle_name(uint32_t handle, uint32_t out_ptr) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t i;

    if (!handle_valid_internal(handle)) {
        return SPDOS_BAD_HANDLE;
    }
    if (out_ptr == 0u) {
        dst = g_scratch;
    }
    for (i = 0u; i < SPDOS_NAME_LENGTH; i++) {
        dst[i] = g_handles[handle].name[i];
    }
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_ems_find_handle_by_name(uint32_t name_ptr) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t h;

    g_last_handle = SPDOS_INVALID_U32;
    if (name_ptr == 0u) {
        src = g_scratch;
    }
    for (h = 0u; h < SPDOS_MAX_HANDLES; h++) {
        if (g_handles[h].active && names_equal(g_handles[h].name, src)) {
            g_last_handle = h;
            return SPDOS_EMM_SUCCESS;
        }
    }
    return SPDOS_HANDLE_NOT_FOUND;
}

/* ---- Physical page frame mapper (map/unmap/query) ---- */

WASM_EXPORT uint32_t spdos_ems_map_page(uint32_t handle,
                                        uint32_t logical_page,
                                        uint32_t phys_page) {
    int16_t em_page;

    if (!handle_valid_internal(handle)) {
        return SPDOS_BAD_HANDLE;
    }
    if (phys_page >= SPDOS_MAX_PHYS_PAGES) {
        return SPDOS_BAD_PHYS_PAGE;
    }
    /* EMS 4.0: logical_page == 0xFFFF unmaps physical window. */
    if (logical_page == 0xFFFFu) {
        g_mapped_em_page[phys_page] = (int16_t)SPDOS_EMPTY;
        g_mapped_handle[phys_page] = (int16_t)SPDOS_EMPTY;
        g_mapped_log_page[phys_page] = (int16_t)SPDOS_EMPTY;
        return SPDOS_EMM_SUCCESS;
    }
    if (logical_page >= (uint32_t)g_handles[handle].page_count) {
        return SPDOS_BAD_LOG_PAGE;
    }

    em_page = g_handles[handle].em_pages[logical_page];
    g_mapped_em_page[phys_page] = em_page;
    g_mapped_handle[phys_page] = (int16_t)handle;
    g_mapped_log_page[phys_page] = (int16_t)logical_page;
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_ems_unmap_page(uint32_t phys_page) {
    if (phys_page >= SPDOS_MAX_PHYS_PAGES) {
        return SPDOS_BAD_PHYS_PAGE;
    }
    g_mapped_em_page[phys_page] = (int16_t)SPDOS_EMPTY;
    g_mapped_handle[phys_page] = (int16_t)SPDOS_EMPTY;
    g_mapped_log_page[phys_page] = (int16_t)SPDOS_EMPTY;
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_ems_get_mapped_handle(uint32_t phys_page) {
    if (phys_page >= SPDOS_MAX_PHYS_PAGES) {
        return SPDOS_INVALID_U32;
    }
    if (g_mapped_handle[phys_page] < 0) {
        return SPDOS_INVALID_U32;
    }
    return (uint32_t)g_mapped_handle[phys_page];
}

WASM_EXPORT uint32_t spdos_ems_get_mapped_logical_page(uint32_t phys_page) {
    if (phys_page >= SPDOS_MAX_PHYS_PAGES) {
        return SPDOS_INVALID_U32;
    }
    if (g_mapped_log_page[phys_page] < 0) {
        return SPDOS_INVALID_U32;
    }
    return (uint32_t)g_mapped_log_page[phys_page];
}

WASM_EXPORT uint32_t spdos_ems_get_mapped_em_page(uint32_t phys_page) {
    if (phys_page >= SPDOS_MAX_PHYS_PAGES) {
        return SPDOS_INVALID_U32;
    }
    if (g_mapped_em_page[phys_page] < 0) {
        return SPDOS_INVALID_U32;
    }
    return (uint32_t)g_mapped_em_page[phys_page];
}

WASM_EXPORT uint32_t spdos_ems_page_status(uint32_t em_page) {
    uint32_t p;
    for (p = 0u; p < SPDOS_MAX_PHYS_PAGES; p++) {
        if (g_mapped_em_page[p] == (int16_t)em_page) {
            return p;
        }
    }
    return (uint32_t)SPDOS_UNMAPPED;
}

/* ---- Save/restore 4-window page map context (INT 67h AH=47h/48h) ---- */

WASM_EXPORT uint32_t spdos_ems_map_saved(uint32_t handle) {
    if (!handle_valid_internal(handle)) {
        return 0u;
    }
    return (g_handles[handle].saved_map[0] != (int16_t)SPDOS_FREE) ? 1u : 0u;
}

WASM_EXPORT uint32_t spdos_ems_save_map(uint32_t handle) {
    uint32_t p;

    if (!handle_valid_internal(handle)) {
        return SPDOS_BAD_HANDLE;
    }
    if (g_handles[handle].saved_map[0] != (int16_t)SPDOS_FREE) {
        return SPDOS_MAP_IN_USE;
    }
    for (p = 0u; p < SPDOS_MAX_PHYS_PAGES; p++) {
        g_handles[handle].saved_map[p] = g_mapped_em_page[p];
        g_handles[handle].saved_handle[p] = g_mapped_handle[p];
    }
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_ems_restore_map(uint32_t handle) {
    uint32_t p;
    uint32_t j;
    int16_t em_page;
    int16_t sh;

    if (!handle_valid_internal(handle)) {
        return SPDOS_BAD_HANDLE;
    }
    if (g_handles[handle].saved_map[0] == (int16_t)SPDOS_FREE) {
        return SPDOS_NO_MAP;
    }

    for (p = 0u; p < SPDOS_MAX_PHYS_PAGES; p++) {
        em_page = g_handles[handle].saved_map[p];
        sh = g_handles[handle].saved_handle[p];
        if (em_page == (int16_t)SPDOS_EMPTY || sh < 0 ||
            !handle_valid_internal((uint32_t)sh)) {
            g_mapped_em_page[p] = (int16_t)SPDOS_EMPTY;
            g_mapped_handle[p] = (int16_t)SPDOS_EMPTY;
            g_mapped_log_page[p] = (int16_t)SPDOS_EMPTY;
        } else {
            g_mapped_em_page[p] = em_page;
            g_mapped_handle[p] = sh;
            g_mapped_log_page[p] = (int16_t)SPDOS_EMPTY;
            for (j = 0u; j < (uint32_t)g_handles[sh].page_count; j++) {
                if (g_handles[sh].em_pages[j] == em_page) {
                    g_mapped_log_page[p] = (int16_t)j;
                    break;
                }
            }
        }
        g_handles[handle].saved_map[p] = (int16_t)SPDOS_FREE;
        g_handles[handle].saved_handle[p] = (int16_t)SPDOS_FREE;
    }
    return SPDOS_EMM_SUCCESS;
}

/* ---- INT 67h AH function & status code classifiers ---- */

WASM_EXPORT uint32_t spdos_int67_classify_status(uint32_t status) {
    if (status == SPDOS_EMM_SUCCESS) {
        return SPDOS_STATUS_OK;
    }
    if (status >= 0x80u && status <= 0x8Fu) {
        return SPDOS_STATUS_ERR_32;
    }
    if (status >= 0x91u && status <= 0xA4u) {
        return SPDOS_STATUS_ERR_40;
    }
    return SPDOS_STATUS_UNKNOWN;
}

WASM_EXPORT uint32_t spdos_int67_status_is_error(uint32_t status) {
    return (status != SPDOS_EMM_SUCCESS) ? 1u : 0u;
}

WASM_EXPORT uint32_t spdos_int67_classify_func(uint32_t ah) {
    if (ah < SPDOS_MIN_FUNC_NO || ah > SPDOS_MAX_FUNC_NO) {
        return SPDOS_FUNC_INVALID;
    }
    if (ah <= 0x4Fu) {
        return SPDOS_FUNC_EMS32;
    }
    return SPDOS_FUNC_EMS40;
}

WASM_EXPORT uint32_t spdos_int67_validate_func(uint32_t ah) {
    if (ah < SPDOS_MIN_FUNC_NO || ah > SPDOS_MAX_FUNC_NO) {
        return SPDOS_BAD_FUNC_CODE;
    }
    return SPDOS_EMM_SUCCESS;
}

/* ---- EMM_MOVE_EXCHANGE (18B struct) encode/decode/validate ---- */

WASM_EXPORT uint32_t spdos_move_struct_size(void) {
    return SPDOS_MOVE_STRUCT_SIZE;
}

WASM_EXPORT uint32_t spdos_move_encode(uint32_t out_ptr,
                                       uint32_t region_len,
                                       uint32_t src_type,
                                       uint32_t src_handle,
                                       uint32_t src_off,
                                       uint32_t src_seg,
                                       uint32_t dst_type,
                                       uint32_t dst_handle,
                                       uint32_t dst_off,
                                       uint32_t dst_seg) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    if (out_ptr == 0u) {
        dst = g_scratch;
    }
    write_le32(dst + 0u, region_len);
    dst[4] = (uint8_t)(src_type & 0xFFu);
    write_le16(dst + 5u, src_handle);
    write_le16(dst + 7u, src_off);
    write_le16(dst + 9u, src_seg);
    dst[11] = (uint8_t)(dst_type & 0xFFu);
    write_le16(dst + 12u, dst_handle);
    write_le16(dst + 14u, dst_off);
    write_le16(dst + 16u, dst_seg);

    g_mv_len = region_len;
    g_mv_src_type = src_type & 0xFFu;
    g_mv_src_handle = src_handle & 0xFFFFu;
    g_mv_src_off = src_off & 0xFFFFu;
    g_mv_src_seg = src_seg & 0xFFFFu;
    g_mv_dst_type = dst_type & 0xFFu;
    g_mv_dst_handle = dst_handle & 0xFFFFu;
    g_mv_dst_off = dst_off & 0xFFFFu;
    g_mv_dst_seg = dst_seg & 0xFFFFu;

    return SPDOS_MOVE_STRUCT_SIZE;
}

WASM_EXPORT uint32_t spdos_move_decode(uint32_t in_ptr) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)in_ptr;
    if (in_ptr == 0u) {
        src = g_scratch;
    }
    g_mv_len = read_le32(src + 0u);
    g_mv_src_type = (uint32_t)src[4];
    g_mv_src_handle = read_le16(src + 5u);
    g_mv_src_off = read_le16(src + 7u);
    g_mv_src_seg = read_le16(src + 9u);
    g_mv_dst_type = (uint32_t)src[11];
    g_mv_dst_handle = read_le16(src + 12u);
    g_mv_dst_off = read_le16(src + 14u);
    g_mv_dst_seg = read_le16(src + 16u);
    return SPDOS_EMM_SUCCESS;
}

WASM_EXPORT uint32_t spdos_move_get_field(uint32_t field_id) {
    switch (field_id) {
        case SPDOS_MF_REGION_LEN: return g_mv_len;
        case SPDOS_MF_SRC_TYPE:   return g_mv_src_type;
        case SPDOS_MF_SRC_HANDLE: return g_mv_src_handle;
        case SPDOS_MF_SRC_OFF:    return g_mv_src_off;
        case SPDOS_MF_SRC_SEG:    return g_mv_src_seg;
        case SPDOS_MF_DST_TYPE:   return g_mv_dst_type;
        case SPDOS_MF_DST_HANDLE: return g_mv_dst_handle;
        case SPDOS_MF_DST_OFF:    return g_mv_dst_off;
        case SPDOS_MF_DST_SEG:    return g_mv_dst_seg;
        default:                  return SPDOS_INVALID_U32;
    }
}

static uint32_t validate_move_endpoint(uint32_t type,
                                       uint32_t handle,
                                       uint32_t off,
                                       uint32_t seg_or_page,
                                       uint32_t len,
                                       uint32_t *out_linear) {
    if (type == SPDOS_MEM_TYPE_CONV) {
        uint32_t lin = (seg_or_page << 4) + off;
        if (len > SPDOS_ONE_MEG || lin > SPDOS_ONE_MEG - len) {
            return SPDOS_WRAP_OVER_1M;
        }
        *out_linear = lin;
        return SPDOS_EMM_SUCCESS;
    }
    if (type == SPDOS_MEM_TYPE_EMS) {
        uint32_t h_pages;
        uint32_t end_byte;
        uint32_t needed_pages;
        if (!handle_valid_internal(handle)) {
            return SPDOS_BAD_HANDLE;
        }
        if (off >= SPDOS_EMM_PAGE_SIZE) {
            return SPDOS_OFFSET_TOO_BIG;
        }
        h_pages = (uint32_t)g_handles[handle].page_count;
        if (seg_or_page >= h_pages) {
            return SPDOS_TOO_FEW_PAGES;
        }
        if (len == 0u) {
            *out_linear = off;
            return SPDOS_EMM_SUCCESS;
        }
        end_byte = off + len;
        needed_pages = (end_byte + SPDOS_EMM_PAGE_SIZE - 1u) / SPDOS_EMM_PAGE_SIZE;
        if (needed_pages > h_pages - seg_or_page) {
            return SPDOS_TOO_FEW_PAGES;
        }
        *out_linear = (seg_or_page * SPDOS_EMM_PAGE_SIZE) + off;
        return SPDOS_EMM_SUCCESS;
    }
    return SPDOS_BAD_TYPE;
}

WASM_EXPORT uint32_t spdos_move_validate(uint32_t is_exchange) {
    uint32_t rc;
    uint32_t src_lin = 0u;
    uint32_t dst_lin = 0u;

    if (g_mv_len > SPDOS_ONE_MEG) {
        return SPDOS_LENGTH_GT_1M;
    }
    if (g_mv_src_type > SPDOS_MEM_TYPE_EMS || g_mv_dst_type > SPDOS_MEM_TYPE_EMS) {
        return SPDOS_BAD_TYPE;
    }

    rc = validate_move_endpoint(g_mv_src_type, g_mv_src_handle,
                                g_mv_src_off, g_mv_src_seg, g_mv_len, &src_lin);
    if (rc != SPDOS_EMM_SUCCESS) {
        return rc;
    }

    rc = validate_move_endpoint(g_mv_dst_type, g_mv_dst_handle,
                                g_mv_dst_off, g_mv_dst_seg, g_mv_len, &dst_lin);
    if (rc != SPDOS_EMM_SUCCESS) {
        return rc;
    }

    if (g_mv_src_type == g_mv_dst_type) {
        if (g_mv_src_type == SPDOS_MEM_TYPE_CONV ||
            g_mv_src_handle == g_mv_dst_handle) {
            if (ranges_overlap(src_lin, g_mv_len, dst_lin, g_mv_len)) {
                return is_exchange ? SPDOS_XCHG_MEM_OVERLAP : SPDOS_MOVE_MEM_OVERLAP;
            }
        }
    }

    return SPDOS_EMM_SUCCESS;
}
