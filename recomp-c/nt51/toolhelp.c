/*
 * NT 5.1 (Windows XP SP1) WOW16 TOOLHELP (base/mvdm/wow16/toolhelp)
 * GLOBALENTRY/MODULEENTRY/TASKENTRY structs, module/task list walkers,
 * NFY_* notification and INT_* interrupt classifiers, SYSHEAPINFO and
 * TIMERINFO helpers ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/toolhelp/:
 *   - toolhelp.h:
 *       MAX_DATA (11), MAX_PATH (255), MAX_MODULE_NAME (8 + 1), MAX_CLASSNAME (255),
 *       GLOBALINFO (10 bytes packed), GLOBALENTRY (36 bytes packed),
 *       GLOBAL_ALL (0), GLOBAL_LRU (1), GLOBAL_FREE (2),
 *       GT_UNKNOWN (0) .. GT_BURGERMASTER (10),
 *       GD_USERDEFINED (0) .. GD_MAX_RESOURCE (15, note 13 is reserved/unused),
 *       GF_PDB_OWNER (0x0100),
 *       MODULEENTRY (276 bytes packed), TASKENTRY (40 bytes packed),
 *       SYSHEAPINFO (12 bytes packed), TIMERINFO (12 bytes packed),
 *       INT_DIV0 (0), INT_1 (1), INT_3 (3), INT_UDINSTR (6), INT_STKFAULT (12),
 *       INT_GPFAULT (13), INT_BADPAGEFAULT (14), INT_CTLALTSYSRQ (256),
 *       NFY_UNKNOWN (0) .. NFY_LOGPARAMERROR (13),
 *       NF_NORMAL (0), NF_TASKSWITCH (1), NF_RIP (2).
 *   - global.c:
 *       GlobalFirst / GlobalNext / GlobalEntryHandle / GlobalHandleToSel
 *       dwSize validation and GLOBAL_ALL/LRU/FREE list selection.
 *   - module.c:
 *       ModuleFirst / ModuleNext / ModuleFindName / ModuleFindHandle
 *       wNext chain traversal and dwSize validation.
 *   - task1.c:
 *       TaskFirst / TaskNext / TaskFindHandle
 *       hNext chain traversal and WOW alias check ((hTask & 4) == 0 && hTask <= 0xffe0 && hTask != 0).
 *   - usergdi1.c:
 *       SystemHeapInfo dwSize validation and freeK * 100 / maxK percentage math.
 *   - timer.asm:
 *       TimerCount dwSize validation (high word 0, low word sizeof(TIMERINFO))
 *       and 8254 PIT countdown conversion ((0xffff - count) / 1193).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from NT 5.1 base/mvdm/wow16/toolhelp/toolhelp.h --- */

#define TH_MAX_DATA          11u
#define TH_MAX_PATH          255u
#define TH_MAX_MODULE_NAME   9u    /* 8 + 1 in toolhelp.h */
#define TH_MAX_CLASSNAME     255u

/* Packed Win16 struct sizes (#pragma pack(1), BOOL = 2 bytes, HANDLE/WORD = 2, DWORD = 4) */
#define TH_SIZEOF_GLOBALINFO   10u
#define TH_SIZEOF_GLOBALENTRY  36u
#define TH_SIZEOF_MODULEENTRY  276u
#define TH_SIZEOF_TASKENTRY    40u
#define TH_SIZEOF_SYSHEAPINFO  12u
#define TH_SIZEOF_TIMERINFO    12u

/* Packed Win16 notification payload sizes (#pragma pack(1)) */
#define TH_SIZEOF_NFYLOADSEG       16u /* dwSize(4)+wSel(2)+wSegNum(2)+wType(2)+wcInst(2)+lpstr(4) */
#define TH_SIZEOF_NFYSTARTDLL      10u /* dwSize(4)+hModule(2)+wCS(2)+wIP(2) */
#define TH_SIZEOF_NFYRIP           14u /* dwSize(4)+wIP(2)+wCS(2)+wSS(2)+wBP(2)+wExitCode(2) */
#define TH_SIZEOF_NFYLOGERROR      10u /* dwSize(4)+wErrCode(2)+lpInfo(4) */
#define TH_SIZEOF_NFYLOGPARAMERROR 14u /* dwSize(4)+wErrCode(2)+lpfnErrorAddr(4)+lpBadParam(4) */

/* GlobalFirst()/GlobalNext() flags */
#define TH_GLOBAL_ALL  0u
#define TH_GLOBAL_LRU  1u
#define TH_GLOBAL_FREE 2u

/* GLOBALENTRY.wType values */
#define TH_GT_UNKNOWN      0u
#define TH_GT_DGROUP       1u
#define TH_GT_DATA         2u
#define TH_GT_CODE         3u
#define TH_GT_TASK         4u
#define TH_GT_RESOURCE     5u
#define TH_GT_MODULE       6u
#define TH_GT_FREE         7u
#define TH_GT_INTERNAL     8u
#define TH_GT_SENTINEL     9u
#define TH_GT_BURGERMASTER 10u

/* GLOBALENTRY.wData values when wType == GT_RESOURCE */
#define TH_GD_USERDEFINED     0u
#define TH_GD_CURSORCOMPONENT 1u
#define TH_GD_BITMAP          2u
#define TH_GD_ICONCOMPONENT   3u
#define TH_GD_MENU            4u
#define TH_GD_DIALOG          5u
#define TH_GD_STRING          6u
#define TH_GD_FONTDIR         7u
#define TH_GD_FONT            8u
#define TH_GD_ACCELERATORS    9u
#define TH_GD_RCDATA          10u
#define TH_GD_ERRTABLE        11u
#define TH_GD_CURSOR          12u
/* 13 is reserved/unused in NT 5.1 toolhelp.h */
#define TH_GD_ICON            14u
#define TH_GD_NAMETABLE       15u
#define TH_GD_MAX_RESOURCE    15u

/* GLOBALENTRY.wFlags */
#define TH_GF_PDB_OWNER 0x0100u

/* Global type classification bitmask */
#define TH_GTC_VALID     0x0001u
#define TH_GTC_CODE      0x0002u
#define TH_GTC_DATA      0x0004u
#define TH_GTC_SYSTEM    0x0008u
#define TH_GTC_FREE      0x0010u
#define TH_GTC_RESOURCE  0x0020u
#define TH_GTC_METADATA  0x0040u

/* Hooked interrupts from toolhelp.h */
#define TH_INT_DIV0         0u
#define TH_INT_1            1u
#define TH_INT_3            3u
#define TH_INT_UDINSTR      6u
#define TH_INT_STKFAULT     12u
#define TH_INT_GPFAULT      13u
#define TH_INT_BADPAGEFAULT 14u
#define TH_INT_CTLALTSYSRQ  256u

/* Interrupt classification bitmask */
#define TH_INTC_VALID       0x0001u
#define TH_INTC_FAULT       0x0002u
#define TH_INTC_TRAP        0x0004u
#define TH_INTC_DEBUG       0x0008u
#define TH_INTC_KEY_BREAK   0x0010u

/* Notification codes from toolhelp.h */
#define TH_NFY_UNKNOWN       0u
#define TH_NFY_LOADSEG       1u
#define TH_NFY_FREESEG       2u
#define TH_NFY_STARTDLL      3u
#define TH_NFY_STARTTASK     4u
#define TH_NFY_EXITTASK      5u
#define TH_NFY_DELMODULE     6u
#define TH_NFY_RIP           7u
#define TH_NFY_TASKIN        8u
#define TH_NFY_TASKOUT       9u
#define TH_NFY_INCHAR        10u
#define TH_NFY_OUTSTR        11u
#define TH_NFY_LOGERROR      12u
#define TH_NFY_LOGPARAMERROR 13u

/* NotifyRegister() flags */
#define TH_NF_NORMAL     0u
#define TH_NF_TASKSWITCH 1u
#define TH_NF_RIP        2u

/* Notification classification bitmask */
#define TH_NFYC_VALID       0x0001u
#define TH_NFYC_PTR_DATA    0x0002u
#define TH_NFYC_TASK_SWITCH 0x0004u
#define TH_NFYC_RIP         0x0008u
#define TH_NFYC_DEBUG_IO    0x0010u
#define TH_NFYC_ERROR_LOG   0x0020u
#define TH_NFYC_MODULE_SEG  0x0040u
#define TH_NFYC_TASK_LIFE   0x0080u
#define TH_NFYC_RET_USED    0x0100u

/* Timer constant from timer.asm (8254 PIT ticks per millisecond) */
#define TH_PIT_TICKS_PER_MS 1193u

/* Static table capacities */
#define TH_MAX_MODULES 32u
#define TH_MAX_TASKS   32u
#define TH_BUF_SIZE    4096u

/* --- Freestanding byte helpers (avoid libc memcpy/memset imports) --- */

static void th_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

static void th_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t th_read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t th_read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void th_write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void th_write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t th_ascii_lower(uint32_t c) {
    if (c >= 'A' && c <= 'Z') {
        return c + ('a' - 'A');
    }
    return c;
}

static uint32_t th_str_len_bounded(const uint8_t *p, uint32_t max_len) {
    uint32_t i;
    for (i = 0; i < max_len; i++) {
        if (p[i] == 0u) {
            return i;
        }
    }
    return max_len;
}

static uint32_t th_fnv1a_lower(const uint8_t *p, uint32_t len) {
    uint32_t hash = 2166136261u;
    uint32_t i;
    if (!p) {
        return 0u;
    }
    for (i = 0; i < len; i++) {
        uint32_t c = th_ascii_lower((uint32_t)p[i]);
        if (c == 0u) {
            break;
        }
        hash ^= c;
        hash *= 16777619u;
    }
    return hash;
}

/* --- Static scratch buffer and walker tables --- */

static uint8_t th_scratch_buf[TH_BUF_SIZE];

typedef struct {
    uint32_t used;
    uint32_t h_module;
    uint32_t wc_usage;
    uint32_t w_next;
    uint32_t name_hash;
    uint8_t  sz_module[TH_MAX_MODULE_NAME + 1u];
    uint8_t  sz_exe_path[TH_MAX_PATH + 1u];
} th_module_rec_t;

typedef struct {
    uint32_t used;
    uint32_t h_task;
    uint32_t h_task_parent;
    uint32_t h_inst;
    uint32_t h_module;
    uint32_t w_ss;
    uint32_t w_sp;
    uint32_t w_stack_top;
    uint32_t w_stack_min;
    uint32_t w_stack_bottom;
    uint32_t wc_events;
    uint32_t h_queue;
    uint32_t w_psp_offset;
    uint32_t h_next;
    uint32_t name_hash;
    uint8_t  sz_module[TH_MAX_MODULE_NAME + 1u];
} th_task_rec_t;

static th_module_rec_t th_modules[TH_MAX_MODULES];
static uint32_t th_module_used_count = 0u;

static th_task_rec_t th_tasks[TH_MAX_TASKS];
static uint32_t th_task_used_count = 0u;

/* --- Buffer & struct size exports --- */

WASM_EXPORT uint32_t th_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)th_scratch_buf;
}

WASM_EXPORT uint32_t th_get_buf_size(void) {
    return TH_BUF_SIZE;
}

WASM_EXPORT uint32_t th_sizeof_globalinfo(void) {
    return TH_SIZEOF_GLOBALINFO;
}

WASM_EXPORT uint32_t th_sizeof_globalentry(void) {
    return TH_SIZEOF_GLOBALENTRY;
}

WASM_EXPORT uint32_t th_sizeof_moduleentry(void) {
    return TH_SIZEOF_MODULEENTRY;
}

WASM_EXPORT uint32_t th_sizeof_taskentry(void) {
    return TH_SIZEOF_TASKENTRY;
}

WASM_EXPORT uint32_t th_sizeof_sysheapinfo(void) {
    return TH_SIZEOF_SYSHEAPINFO;
}

WASM_EXPORT uint32_t th_sizeof_timerinfo(void) {
    return TH_SIZEOF_TIMERINFO;
}

/* --- GLOBALENTRY & GT_* classifier (toolhelp.h, global.c) --- */

WASM_EXPORT uint32_t th_globalentry_encode(
    uint8_t *out,
    uint32_t dw_address,
    uint32_t dw_block_size,
    uint32_t h_block,
    uint32_t wc_lock,
    uint32_t wc_page_lock,
    uint32_t w_flags,
    uint32_t w_heap_present,
    uint32_t h_owner,
    uint32_t w_type,
    uint32_t w_data,
    uint32_t dw_next,
    uint32_t dw_next_alt
) {
    if (!out) {
        return 0u;
    }
    th_write_le32(out + 0u, TH_SIZEOF_GLOBALENTRY);
    th_write_le32(out + 4u, dw_address);
    th_write_le32(out + 8u, dw_block_size);
    th_write_le16(out + 12u, h_block);
    th_write_le16(out + 14u, wc_lock);
    th_write_le16(out + 16u, wc_page_lock);
    th_write_le16(out + 18u, w_flags);
    th_write_le16(out + 20u, w_heap_present ? 1u : 0u);
    th_write_le16(out + 22u, h_owner);
    th_write_le16(out + 24u, w_type);
    th_write_le16(out + 26u, w_data);
    th_write_le32(out + 28u, dw_next);
    th_write_le32(out + 32u, dw_next_alt);
    return TH_SIZEOF_GLOBALENTRY;
}

WASM_EXPORT uint32_t th_globalentry_validate(const uint8_t *in, uint32_t len) {
    uint32_t w_type;
    if (!in || len < TH_SIZEOF_GLOBALENTRY) {
        return 0u;
    }
    if (th_read_le32(in + 0u) != TH_SIZEOF_GLOBALENTRY) {
        return 0u;
    }
    w_type = th_read_le16(in + 24u);
    if (w_type > TH_GT_BURGERMASTER) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t th_globalentry_decode(const uint8_t *in, uint32_t len, uint32_t *out_u32_12) {
    if (!out_u32_12 || !th_globalentry_validate(in, len)) {
        return 0u;
    }
    out_u32_12[0]  = th_read_le32(in + 4u);  /* dwAddress */
    out_u32_12[1]  = th_read_le32(in + 8u);  /* dwBlockSize */
    out_u32_12[2]  = th_read_le16(in + 12u); /* hBlock */
    out_u32_12[3]  = th_read_le16(in + 14u); /* wcLock */
    out_u32_12[4]  = th_read_le16(in + 16u); /* wcPageLock */
    out_u32_12[5]  = th_read_le16(in + 18u); /* wFlags */
    out_u32_12[6]  = th_read_le16(in + 20u); /* wHeapPresent */
    out_u32_12[7]  = th_read_le16(in + 22u); /* hOwner */
    out_u32_12[8]  = th_read_le16(in + 24u); /* wType */
    out_u32_12[9]  = th_read_le16(in + 26u); /* wData */
    out_u32_12[10] = th_read_le32(in + 28u); /* dwNext */
    out_u32_12[11] = th_read_le32(in + 32u); /* dwNextAlt */
    return 1u;
}

WASM_EXPORT uint32_t th_globalentry_is_pdb_owner(const uint8_t *in, uint32_t len) {
    if (!th_globalentry_validate(in, len)) {
        return 0u;
    }
    return (th_read_le16(in + 18u) & TH_GF_PDB_OWNER) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t th_global_flags_is_valid(uint32_t w_flags) {
    return (w_flags == TH_GLOBAL_ALL || w_flags == TH_GLOBAL_LRU || w_flags == TH_GLOBAL_FREE)
               ? 1u
               : 0u;
}

WASM_EXPORT uint32_t th_global_type_is_valid(uint32_t w_type) {
    return (w_type <= TH_GT_BURGERMASTER) ? 1u : 0u;
}

WASM_EXPORT uint32_t th_global_type_classify(uint32_t w_type) {
    switch (w_type) {
    case TH_GT_UNKNOWN:
        return TH_GTC_VALID;
    case TH_GT_DGROUP:
        return TH_GTC_VALID | TH_GTC_DATA;
    case TH_GT_DATA:
        return TH_GTC_VALID | TH_GTC_DATA;
    case TH_GT_CODE:
        return TH_GTC_VALID | TH_GTC_CODE;
    case TH_GT_TASK:
        return TH_GTC_VALID | TH_GTC_SYSTEM | TH_GTC_METADATA;
    case TH_GT_RESOURCE:
        return TH_GTC_VALID | TH_GTC_RESOURCE;
    case TH_GT_MODULE:
        return TH_GTC_VALID | TH_GTC_SYSTEM | TH_GTC_METADATA;
    case TH_GT_FREE:
        return TH_GTC_VALID | TH_GTC_FREE;
    case TH_GT_INTERNAL:
        return TH_GTC_VALID | TH_GTC_SYSTEM;
    case TH_GT_SENTINEL:
        return TH_GTC_VALID | TH_GTC_SYSTEM | TH_GTC_METADATA;
    case TH_GT_BURGERMASTER:
        return TH_GTC_VALID | TH_GTC_SYSTEM | TH_GTC_METADATA;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t th_global_type_name_ptr(uint32_t w_type) {
    static const char *const names[11] = {
        "GT_UNKNOWN",
        "GT_DGROUP",
        "GT_DATA",
        "GT_CODE",
        "GT_TASK",
        "GT_RESOURCE",
        "GT_MODULE",
        "GT_FREE",
        "GT_INTERNAL",
        "GT_SENTINEL",
        "GT_BURGERMASTER"
    };
    if (w_type > TH_GT_BURGERMASTER) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)names[w_type];
}

WASM_EXPORT uint32_t th_resource_data_is_valid(uint32_t w_data) {
    /* 13 is skipped in NT 5.1 toolhelp.h between GD_CURSOR (12) and GD_ICON (14) */
    if (w_data == 13u || w_data > TH_GD_MAX_RESOURCE) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t th_global_handle_to_sel(uint32_t h_mem) {
    uint32_t h = h_mem & 0xFFFFu;
    if (h == 0u) {
        return 0u;
    }
    /* Win16 global handles become selectors by setting the LDT/RPL indicator bit */
    return h | 1u;
}

/* --- MODULEENTRY & TASKENTRY validators + list walkers (module.c, task1.c) --- */

WASM_EXPORT uint32_t th_name_hash(const uint8_t *name_ptr, uint32_t name_len) {
    uint32_t bounded;
    if (!name_ptr) {
        return 0u;
    }
    bounded = name_len;
    if (bounded > TH_MAX_MODULE_NAME) {
        bounded = TH_MAX_MODULE_NAME;
    }
    return th_fnv1a_lower(name_ptr, bounded);
}

WASM_EXPORT uint32_t th_moduleentry_validate(const uint8_t *in, uint32_t len) {
    if (!in || len < TH_SIZEOF_MODULEENTRY) {
        return 0u;
    }
    if (th_read_le32(in + 0u) != TH_SIZEOF_MODULEENTRY) {
        return 0u;
    }
    /* szModule[9] must be NUL-terminated within MAX_MODULE_NAME */
    if (in[4u + TH_MAX_MODULE_NAME] != 0u) {
        return 0u;
    }
    /* szExePath[255] must be NUL-terminated within MAX_PATH */
    if (in[18u + TH_MAX_PATH] != 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t th_moduleentry_encode(
    uint8_t *out,
    uint32_t h_module,
    uint32_t wc_usage,
    uint32_t w_next,
    const uint8_t *name_ptr,
    uint32_t name_len,
    const uint8_t *path_ptr,
    uint32_t path_len
) {
    uint32_t n;
    if (!out) {
        return 0u;
    }
    th_zero(out, TH_SIZEOF_MODULEENTRY);
    th_write_le32(out + 0u, TH_SIZEOF_MODULEENTRY);
    if (name_ptr && name_len > 0u) {
        n = th_str_len_bounded(name_ptr, name_len);
        if (n > TH_MAX_MODULE_NAME) {
            n = TH_MAX_MODULE_NAME;
        }
        th_copy(out + 4u, name_ptr, n);
        out[4u + n] = 0u;
    }
    th_write_le16(out + 14u, h_module);
    th_write_le16(out + 16u, wc_usage);
    if (path_ptr && path_len > 0u) {
        n = th_str_len_bounded(path_ptr, path_len);
        if (n > TH_MAX_PATH) {
            n = TH_MAX_PATH;
        }
        th_copy(out + 18u, path_ptr, n);
        out[18u + n] = 0u;
    }
    th_write_le16(out + 274u, w_next);
    return TH_SIZEOF_MODULEENTRY;
}

static void th_write_module_rec(uint8_t *out, const th_module_rec_t *r) {
    uint32_t n;
    th_zero(out, TH_SIZEOF_MODULEENTRY);
    th_write_le32(out + 0u, TH_SIZEOF_MODULEENTRY);
    n = th_str_len_bounded(r->sz_module, TH_MAX_MODULE_NAME);
    th_copy(out + 4u, r->sz_module, n);
    th_write_le16(out + 14u, r->h_module);
    th_write_le16(out + 16u, r->wc_usage);
    n = th_str_len_bounded(r->sz_exe_path, TH_MAX_PATH);
    th_copy(out + 18u, r->sz_exe_path, n);
    th_write_le16(out + 274u, r->w_next);
}

WASM_EXPORT void th_module_table_reset(void) {
    uint32_t i;
    for (i = 0; i < TH_MAX_MODULES; i++) {
        th_zero((uint8_t *)&th_modules[i], (uint32_t)sizeof(th_module_rec_t));
    }
    th_module_used_count = 0u;
}

WASM_EXPORT uint32_t th_module_count(void) {
    return th_module_used_count;
}

WASM_EXPORT int32_t th_module_add(
    uint32_t h_module,
    uint32_t wc_usage,
    const uint8_t *name_ptr,
    uint32_t name_len,
    const uint8_t *path_ptr,
    uint32_t path_len
) {
    uint32_t idx;
    uint32_t n;
    uint32_t h = h_module & 0xFFFFu;
    if (h == 0u || th_module_used_count >= TH_MAX_MODULES) {
        return -1;
    }
    for (idx = 0; idx < th_module_used_count; idx++) {
        if (th_modules[idx].h_module == h) {
            return -2;
        }
    }
    idx = th_module_used_count;
    th_zero((uint8_t *)&th_modules[idx], (uint32_t)sizeof(th_module_rec_t));
    th_modules[idx].used = 1u;
    th_modules[idx].h_module = h;
    th_modules[idx].wc_usage = wc_usage & 0xFFFFu;
    th_modules[idx].w_next = 0u;
    if (name_ptr && name_len > 0u) {
        n = th_str_len_bounded(name_ptr, name_len);
        if (n > TH_MAX_MODULE_NAME) {
            n = TH_MAX_MODULE_NAME;
        }
        th_copy(th_modules[idx].sz_module, name_ptr, n);
        th_modules[idx].sz_module[n] = 0u;
        th_modules[idx].name_hash = th_fnv1a_lower(th_modules[idx].sz_module, n);
    }
    if (path_ptr && path_len > 0u) {
        n = th_str_len_bounded(path_ptr, path_len);
        if (n > TH_MAX_PATH) {
            n = TH_MAX_PATH;
        }
        th_copy(th_modules[idx].sz_exe_path, path_ptr, n);
        th_modules[idx].sz_exe_path[n] = 0u;
    }
    if (idx > 0u) {
        th_modules[idx - 1u].w_next = h;
    }
    th_module_used_count++;
    return (int32_t)idx;
}

WASM_EXPORT uint32_t th_module_first(uint8_t *out_entry) {
    if (!out_entry || th_module_used_count == 0u) {
        return 0u;
    }
    th_write_module_rec(out_entry, &th_modules[0]);
    return 1u;
}

WASM_EXPORT uint32_t th_module_find_handle(uint32_t h_module, uint8_t *out_entry) {
    uint32_t i;
    uint32_t h = h_module & 0xFFFFu;
    if (!out_entry || h == 0u) {
        return 0u;
    }
    for (i = 0; i < th_module_used_count; i++) {
        if (th_modules[i].used && th_modules[i].h_module == h) {
            th_write_module_rec(out_entry, &th_modules[i]);
            return h;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t th_module_next(uint8_t *in_out_entry) {
    uint32_t w_next;
    if (!th_moduleentry_validate(in_out_entry, TH_SIZEOF_MODULEENTRY)) {
        return 0u;
    }
    w_next = th_read_le16(in_out_entry + 274u);
    if (w_next == 0u) {
        return 0u;
    }
    return th_module_find_handle(w_next, in_out_entry) ? 1u : 0u;
}

WASM_EXPORT uint32_t th_module_find_name_hash(uint32_t hash, uint8_t *out_entry) {
    uint32_t i;
    if (!out_entry || hash == 0u) {
        return 0u;
    }
    for (i = 0; i < th_module_used_count; i++) {
        if (th_modules[i].used && th_modules[i].name_hash == hash) {
            th_write_module_rec(out_entry, &th_modules[i]);
            return th_modules[i].h_module;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t th_taskentry_validate(const uint8_t *in, uint32_t len) {
    if (!in || len < TH_SIZEOF_TASKENTRY) {
        return 0u;
    }
    if (th_read_le32(in + 0u) != TH_SIZEOF_TASKENTRY) {
        return 0u;
    }
    /* szModule[9] must be NUL-terminated within MAX_MODULE_NAME */
    if (in[26u + TH_MAX_MODULE_NAME] != 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t th_taskentry_encode(
    uint8_t *out,
    uint32_t h_task,
    uint32_t h_task_parent,
    uint32_t h_inst,
    uint32_t h_module,
    uint32_t w_ss,
    uint32_t w_sp,
    uint32_t w_stack_top,
    uint32_t w_stack_min,
    uint32_t w_stack_bottom,
    uint32_t wc_events,
    uint32_t h_queue,
    const uint8_t *name_ptr,
    uint32_t name_len,
    uint32_t w_psp_offset,
    uint32_t h_next
) {
    uint32_t n;
    if (!out) {
        return 0u;
    }
    th_zero(out, TH_SIZEOF_TASKENTRY);
    th_write_le32(out + 0u, TH_SIZEOF_TASKENTRY);
    th_write_le16(out + 4u, h_task);
    th_write_le16(out + 6u, h_task_parent);
    th_write_le16(out + 8u, h_inst);
    th_write_le16(out + 10u, h_module);
    th_write_le16(out + 12u, w_ss);
    th_write_le16(out + 14u, w_sp);
    th_write_le16(out + 16u, w_stack_top);
    th_write_le16(out + 18u, w_stack_min);
    th_write_le16(out + 20u, w_stack_bottom);
    th_write_le16(out + 22u, wc_events);
    th_write_le16(out + 24u, h_queue);
    if (name_ptr && name_len > 0u) {
        n = th_str_len_bounded(name_ptr, name_len);
        if (n > TH_MAX_MODULE_NAME) {
            n = TH_MAX_MODULE_NAME;
        }
        th_copy(out + 26u, name_ptr, n);
        out[26u + n] = 0u;
    }
    th_write_le16(out + 36u, w_psp_offset);
    th_write_le16(out + 38u, h_next);
    return TH_SIZEOF_TASKENTRY;
}

static void th_write_task_rec(uint8_t *out, const th_task_rec_t *r) {
    uint32_t n;
    th_zero(out, TH_SIZEOF_TASKENTRY);
    th_write_le32(out + 0u, TH_SIZEOF_TASKENTRY);
    th_write_le16(out + 4u, r->h_task);
    th_write_le16(out + 6u, r->h_task_parent);
    th_write_le16(out + 8u, r->h_inst);
    th_write_le16(out + 10u, r->h_module);
    th_write_le16(out + 12u, r->w_ss);
    th_write_le16(out + 14u, r->w_sp);
    th_write_le16(out + 16u, r->w_stack_top);
    th_write_le16(out + 18u, r->w_stack_min);
    th_write_le16(out + 20u, r->w_stack_bottom);
    th_write_le16(out + 22u, r->wc_events);
    th_write_le16(out + 24u, r->h_queue);
    n = th_str_len_bounded(r->sz_module, TH_MAX_MODULE_NAME);
    th_copy(out + 26u, r->sz_module, n);
    th_write_le16(out + 36u, r->w_psp_offset);
    th_write_le16(out + 38u, r->h_next);
}

WASM_EXPORT void th_task_table_reset(void) {
    uint32_t i;
    for (i = 0; i < TH_MAX_TASKS; i++) {
        th_zero((uint8_t *)&th_tasks[i], (uint32_t)sizeof(th_task_rec_t));
    }
    th_task_used_count = 0u;
}

WASM_EXPORT uint32_t th_task_count(void) {
    return th_task_used_count;
}

WASM_EXPORT int32_t th_task_add(
    uint32_t h_task,
    uint32_t h_task_parent,
    uint32_t h_inst,
    uint32_t h_module,
    uint32_t w_ss,
    uint32_t w_sp,
    uint32_t w_stack_top,
    uint32_t w_stack_min,
    uint32_t w_stack_bottom,
    uint32_t wc_events,
    uint32_t h_queue,
    const uint8_t *name_ptr,
    uint32_t name_len,
    uint32_t w_psp_offset
) {
    uint32_t idx;
    uint32_t n;
    uint32_t h = h_task & 0xFFFFu;
    if (h == 0u || th_task_used_count >= TH_MAX_TASKS) {
        return -1;
    }
    for (idx = 0; idx < th_task_used_count; idx++) {
        if (th_tasks[idx].h_task == h) {
            return -2;
        }
    }
    idx = th_task_used_count;
    th_zero((uint8_t *)&th_tasks[idx], (uint32_t)sizeof(th_task_rec_t));
    th_tasks[idx].used = 1u;
    th_tasks[idx].h_task = h;
    th_tasks[idx].h_task_parent = h_task_parent & 0xFFFFu;
    th_tasks[idx].h_inst = h_inst & 0xFFFFu;
    th_tasks[idx].h_module = h_module & 0xFFFFu;
    th_tasks[idx].w_ss = w_ss & 0xFFFFu;
    th_tasks[idx].w_sp = w_sp & 0xFFFFu;
    th_tasks[idx].w_stack_top = w_stack_top & 0xFFFFu;
    th_tasks[idx].w_stack_min = w_stack_min & 0xFFFFu;
    th_tasks[idx].w_stack_bottom = w_stack_bottom & 0xFFFFu;
    th_tasks[idx].wc_events = wc_events & 0xFFFFu;
    th_tasks[idx].h_queue = h_queue & 0xFFFFu;
    th_tasks[idx].w_psp_offset = w_psp_offset & 0xFFFFu;
    th_tasks[idx].h_next = 0u;
    if (name_ptr && name_len > 0u) {
        n = th_str_len_bounded(name_ptr, name_len);
        if (n > TH_MAX_MODULE_NAME) {
            n = TH_MAX_MODULE_NAME;
        }
        th_copy(th_tasks[idx].sz_module, name_ptr, n);
        th_tasks[idx].sz_module[n] = 0u;
        th_tasks[idx].name_hash = th_fnv1a_lower(th_tasks[idx].sz_module, n);
    }
    if (idx > 0u) {
        th_tasks[idx - 1u].h_next = h;
    }
    th_task_used_count++;
    return (int32_t)idx;
}

WASM_EXPORT uint32_t th_task_first(uint8_t *out_entry) {
    if (!out_entry || th_task_used_count == 0u) {
        return 0u;
    }
    th_write_task_rec(out_entry, &th_tasks[0]);
    return 1u;
}

WASM_EXPORT uint32_t th_task_find_handle(uint32_t h_task, uint8_t *out_entry) {
    uint32_t i;
    uint32_t h = h_task & 0xFFFFu;
    if (!out_entry || h == 0u) {
        return 0u;
    }
    /* Match task1.c WOW alias check (OLE 2.0 BusyDialog special case) */
    if ((h & 0x4u) == 0u && h <= 0xFFE0u) {
        th_zero(out_entry, TH_SIZEOF_TASKENTRY);
        th_write_le32(out_entry + 0u, TH_SIZEOF_TASKENTRY);
        th_write_le16(out_entry + 8u, h); /* hInst = hTask */
        return 1u;
    }
    for (i = 0; i < th_task_used_count; i++) {
        if (th_tasks[i].used && th_tasks[i].h_task == h) {
            th_write_task_rec(out_entry, &th_tasks[i]);
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t th_task_next(uint8_t *in_out_entry) {
    uint32_t h_next;
    uint32_t i;
    if (!th_taskentry_validate(in_out_entry, TH_SIZEOF_TASKENTRY)) {
        return 0u;
    }
    h_next = th_read_le16(in_out_entry + 38u);
    if (h_next == 0u) {
        return 0u;
    }
    for (i = 0; i < th_task_used_count; i++) {
        if (th_tasks[i].used && th_tasks[i].h_task == h_next) {
            th_write_task_rec(in_out_entry, &th_tasks[i]);
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t th_task_find_name_hash(uint32_t hash, uint8_t *out_entry) {
    uint32_t i;
    if (!out_entry || hash == 0u) {
        return 0u;
    }
    for (i = 0; i < th_task_used_count; i++) {
        if (th_tasks[i].used && th_tasks[i].name_hash == hash) {
            th_write_task_rec(out_entry, &th_tasks[i]);
            return th_tasks[i].h_task;
        }
    }
    return 0u;
}

/* --- NFY_* notification & INT_* interrupt classifiers (toolhelp.h) --- */

WASM_EXPORT uint32_t th_nfy_is_valid(uint32_t w_id) {
    return (w_id <= TH_NFY_LOGPARAMERROR) ? 1u : 0u;
}

WASM_EXPORT uint32_t th_nfy_classify(uint32_t w_id) {
    switch (w_id) {
    case TH_NFY_UNKNOWN:
        return TH_NFYC_VALID;
    case TH_NFY_LOADSEG:
        return TH_NFYC_VALID | TH_NFYC_PTR_DATA | TH_NFYC_MODULE_SEG;
    case TH_NFY_FREESEG:
        return TH_NFYC_VALID | TH_NFYC_MODULE_SEG;
    case TH_NFY_STARTDLL:
        return TH_NFYC_VALID | TH_NFYC_PTR_DATA | TH_NFYC_MODULE_SEG;
    case TH_NFY_STARTTASK:
        return TH_NFYC_VALID | TH_NFYC_TASK_LIFE;
    case TH_NFY_EXITTASK:
        return TH_NFYC_VALID | TH_NFYC_TASK_LIFE;
    case TH_NFY_DELMODULE:
        return TH_NFYC_VALID | TH_NFYC_MODULE_SEG;
    case TH_NFY_RIP:
        return TH_NFYC_VALID | TH_NFYC_PTR_DATA | TH_NFYC_RIP;
    case TH_NFY_TASKIN:
        return TH_NFYC_VALID | TH_NFYC_TASK_SWITCH;
    case TH_NFY_TASKOUT:
        return TH_NFYC_VALID | TH_NFYC_TASK_SWITCH;
    case TH_NFY_INCHAR:
        return TH_NFYC_VALID | TH_NFYC_DEBUG_IO | TH_NFYC_RET_USED;
    case TH_NFY_OUTSTR:
        return TH_NFYC_VALID | TH_NFYC_PTR_DATA | TH_NFYC_DEBUG_IO;
    case TH_NFY_LOGERROR:
        return TH_NFYC_VALID | TH_NFYC_PTR_DATA | TH_NFYC_ERROR_LOG;
    case TH_NFY_LOGPARAMERROR:
        return TH_NFYC_VALID | TH_NFYC_PTR_DATA | TH_NFYC_ERROR_LOG;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t th_nfy_payload_min_size(uint32_t w_id) {
    switch (w_id) {
    case TH_NFY_LOADSEG:
        return TH_SIZEOF_NFYLOADSEG;
    case TH_NFY_STARTDLL:
        return TH_SIZEOF_NFYSTARTDLL;
    case TH_NFY_RIP:
        return TH_SIZEOF_NFYRIP;
    case TH_NFY_LOGERROR:
        return TH_SIZEOF_NFYLOGERROR;
    case TH_NFY_LOGPARAMERROR:
        return TH_SIZEOF_NFYLOGPARAMERROR;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t th_nfy_flags_match(uint32_t w_id, uint32_t notify_flags) {
    uint32_t cls = th_nfy_classify(w_id);
    if ((cls & TH_NFYC_VALID) == 0u) {
        return 0u;
    }
    if ((cls & TH_NFYC_TASK_SWITCH) != 0u) {
        return (notify_flags & TH_NF_TASKSWITCH) != 0u ? 1u : 0u;
    }
    if ((cls & TH_NFYC_RIP) != 0u) {
        return (notify_flags & TH_NF_RIP) != 0u ? 1u : 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t th_nfy_name_ptr(uint32_t w_id) {
    static const char *const names[14] = {
        "NFY_UNKNOWN",
        "NFY_LOADSEG",
        "NFY_FREESEG",
        "NFY_STARTDLL",
        "NFY_STARTTASK",
        "NFY_EXITTASK",
        "NFY_DELMODULE",
        "NFY_RIP",
        "NFY_TASKIN",
        "NFY_TASKOUT",
        "NFY_INCHAR",
        "NFY_OUTSTR",
        "NFY_LOGERROR",
        "NFY_LOGPARAMERROR"
    };
    if (w_id > TH_NFY_LOGPARAMERROR) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)names[w_id];
}

WASM_EXPORT uint32_t th_int_classify(uint32_t int_num) {
    switch (int_num) {
    case TH_INT_DIV0:
        return TH_INTC_VALID | TH_INTC_FAULT;
    case TH_INT_1:
        return TH_INTC_VALID | TH_INTC_DEBUG | TH_INTC_TRAP;
    case TH_INT_3:
        return TH_INTC_VALID | TH_INTC_DEBUG | TH_INTC_TRAP;
    case TH_INT_UDINSTR:
        return TH_INTC_VALID | TH_INTC_FAULT;
    case TH_INT_STKFAULT:
        return TH_INTC_VALID | TH_INTC_FAULT;
    case TH_INT_GPFAULT:
        return TH_INTC_VALID | TH_INTC_FAULT;
    case TH_INT_BADPAGEFAULT:
        return TH_INTC_VALID | TH_INTC_FAULT;
    case TH_INT_CTLALTSYSRQ:
        return TH_INTC_VALID | TH_INTC_KEY_BREAK;
    default:
        return 0u;
    }
}

WASM_EXPORT uint32_t th_int_is_hooked_class(uint32_t int_num) {
    return (th_int_classify(int_num) & TH_INTC_VALID) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t th_int_name_ptr(uint32_t int_num) {
    switch (int_num) {
    case TH_INT_DIV0:         return (uint32_t)(uintptr_t)"INT_DIV0";
    case TH_INT_1:            return (uint32_t)(uintptr_t)"INT_1";
    case TH_INT_3:            return (uint32_t)(uintptr_t)"INT_3";
    case TH_INT_UDINSTR:      return (uint32_t)(uintptr_t)"INT_UDINSTR";
    case TH_INT_STKFAULT:     return (uint32_t)(uintptr_t)"INT_STKFAULT";
    case TH_INT_GPFAULT:      return (uint32_t)(uintptr_t)"INT_GPFAULT";
    case TH_INT_BADPAGEFAULT: return (uint32_t)(uintptr_t)"INT_BADPAGEFAULT";
    case TH_INT_CTLALTSYSRQ:  return (uint32_t)(uintptr_t)"INT_CTLALTSYSRQ";
    default:                  return 0u;
    }
}

/* --- SYSHEAPINFO & TIMERINFO helpers (usergdi1.c, timer.asm) --- */

WASM_EXPORT uint32_t th_sysheapinfo_encode(
    uint8_t *out,
    uint32_t w_user_free_pct,
    uint32_t w_gdi_free_pct,
    uint32_t h_user_seg,
    uint32_t h_gdi_seg
) {
    if (!out) {
        return 0u;
    }
    th_write_le32(out + 0u, TH_SIZEOF_SYSHEAPINFO);
    th_write_le16(out + 4u, w_user_free_pct);
    th_write_le16(out + 6u, w_gdi_free_pct);
    th_write_le16(out + 8u, h_user_seg);
    th_write_le16(out + 10u, h_gdi_seg);
    return TH_SIZEOF_SYSHEAPINFO;
}

WASM_EXPORT uint32_t th_sysheapinfo_validate(const uint8_t *in, uint32_t len) {
    uint32_t user_pct;
    uint32_t gdi_pct;
    if (!in || len < TH_SIZEOF_SYSHEAPINFO) {
        return 0u;
    }
    if (th_read_le32(in + 0u) != TH_SIZEOF_SYSHEAPINFO) {
        return 0u;
    }
    user_pct = th_read_le16(in + 4u);
    gdi_pct = th_read_le16(in + 6u);
    if (user_pct > 100u || gdi_pct > 100u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t th_sysheapinfo_decode(const uint8_t *in, uint32_t len, uint32_t *out_u32_4) {
    if (!out_u32_4 || !th_sysheapinfo_validate(in, len)) {
        return 0u;
    }
    out_u32_4[0] = th_read_le16(in + 4u);  /* wUserFreePercent */
    out_u32_4[1] = th_read_le16(in + 6u);  /* wGDIFreePercent */
    out_u32_4[2] = th_read_le16(in + 8u);  /* hUserSegment */
    out_u32_4[3] = th_read_le16(in + 10u); /* hGDISegment */
    return 1u;
}

WASM_EXPORT uint32_t th_sysheapinfo_calc_percent(uint32_t free_bytes, uint32_t max_bytes) {
    uint32_t free_k = free_bytes / 1024u;
    uint32_t max_k = max_bytes / 1024u;
    uint32_t pct;
    if (max_k == 0u) {
        return 0u;
    }
    pct = (free_k * 100u) / max_k;
    if (pct > 100u) {
        pct = 100u;
    }
    return pct;
}

WASM_EXPORT uint32_t th_timerinfo_encode(
    uint8_t *out,
    uint32_t dw_ms_since_start,
    uint32_t dw_ms_this_vm
) {
    if (!out) {
        return 0u;
    }
    th_write_le32(out + 0u, TH_SIZEOF_TIMERINFO);
    th_write_le32(out + 4u, dw_ms_since_start);
    th_write_le32(out + 8u, dw_ms_this_vm);
    return TH_SIZEOF_TIMERINFO;
}

WASM_EXPORT uint32_t th_timerinfo_validate(const uint8_t *in, uint32_t len) {
    uint32_t since_start;
    uint32_t this_vm;
    if (!in || len < TH_SIZEOF_TIMERINFO) {
        return 0u;
    }
    if (th_read_le32(in + 0u) != TH_SIZEOF_TIMERINFO) {
        return 0u;
    }
    since_start = th_read_le32(in + 4u);
    this_vm = th_read_le32(in + 8u);
    if (this_vm > since_start) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t th_timerinfo_decode(const uint8_t *in, uint32_t len, uint32_t *out_u32_2) {
    if (!out_u32_2 || !th_timerinfo_validate(in, len)) {
        return 0u;
    }
    out_u32_2[0] = th_read_le32(in + 4u); /* dwmsSinceStart */
    out_u32_2[1] = th_read_le32(in + 8u); /* dwmsThisVM */
    return 1u;
}

WASM_EXPORT uint32_t th_timer_pit_ticks_to_ms(uint32_t pit_count) {
    uint32_t c = pit_count & 0xFFFFu;
    return (0xFFFFu - c) / TH_PIT_TICKS_PER_MS;
}

WASM_EXPORT uint32_t th_timer_delta_ms(uint32_t prev_ms, uint32_t cur_ms) {
    return cur_ms - prev_ms;
}
