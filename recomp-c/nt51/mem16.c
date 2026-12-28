/*
 * NT 5.1 (Windows XP SP1) DOS MEM.EXE core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/mem/mem.h:
 *       struct ARENA (16B: Signature, Owner, Paragraphs, Dummy[3], OwnerName[8]),
 *       struct mem_classif (psp_add, mem_conv, mem_umb),
 *       MAX_CLDATA_INDEX (100), GET_UMB_LINK_STATE (0x5802),
 *       SET_UMB_LINK_STATE (0x5803), LINK_UMBS (1), UNLINK_UMBS (0),
 *       EMS (0x67), DOSEMSVER (0x40), EMSGetStat (0x4000),
 *       EMSGetVer (0x4600), EMSGetFreePgs (0x4200),
 *       GetExtended (0x8800), GET_PSP (0x62), MEMORY_DET (0x12)
 *   - base/mvdm/dos/v86/cmd/mem/mem.c:
 *       AddressOf() segment:offset -> linear address,
 *       parse_init() switches (/DEBUG /D, /PROGRAM /P, /CLASSIFY /C, /?),
 *       CSwitch_init() zeroing mem_table and noof_progs
 *   - base/mvdm/dos/v86/cmd/mem/membase.c:
 *       DisplayBaseDetail() ('S','C' code, 'S','D' data, sub-MCB tags
 *         'B' Buffers, 'D' Device, 'F' Files, 'I' IFS, 'L' LastDrive,
 *         'S' Stacks, 'T' Install, 'X' FCBs, 'Q' NTVDM kbd/mouse),
 *       DisplayBaseSummary() (INT 12h KB * 1024, M004 XBDA adjust),
 *       OwnerOf() (0=IBMDOS/free, 8=IBMBIO/system, printable < 0x20 / 0x7F check),
 *       TypeOf() (Free, Stack/System, Program, Environment, Data),
 *       AddMem_to_PSP() (conv vs UMB split at UMB_Head, MEM PSP treated as free)
 *   - base/mvdm/dos/v86/cmd/mem/memex.c:
 *       DisplayEMSDetail() / DisplayEMSSummary() (16 KiB EMS pages = 16384 B),
 *       DisplayExtendedSummary() (ExtendedMemory KB * 1024, XMS free KB * 1024)
 *   - base/mvdm/dos/v86/cmd/mem/memctrlc.c:
 *       MemCtrlc() delinks UMBs on Ctrl-C only if Mem enabled them
 *
 * Extended DOS MEM switches also supported in mem16_parse_switches:
 *   /F /FREE, /M /MODULE [:]<name>, /P /PAGE (note: NT 5.1 mem.c mapped /P to
 *   /PROGRAM; here /P and /PAGE set MEM16_SW_PAGE and /PROGRAM sets
 *   MEM16_SW_PROGRAM).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 mem.h constants ---- */

#define MEM16_MCB_SIZE            16u
#define MEM16_MCB_SIG_M           0x4Du /* 'M' middle arena block */
#define MEM16_MCB_SIG_Z           0x5Au /* 'Z' last arena block */

#define MEM16_OWNER_FREE          0x0000u
#define MEM16_OWNER_SYSTEM        0x0008u

#define MEM16_MAX_CLDATA_INDEX    100u /* mem.h MAX_CLDATA_INDEX */

#define MEM16_PARA_SHIFT          4u
#define MEM16_PARA_BYTES          16u
#define MEM16_KB_BYTES            1024u
#define MEM16_EMS_PAGE_BYTES      16384u /* memex.c: 16l * 1024l */

/* DOS / BIOS / EMS constants from mem.h */
#define MEM16_GET_UMB_LINK_STATE  0x5802u
#define MEM16_SET_UMB_LINK_STATE  0x5803u
#define MEM16_LINK_UMBS           1u
#define MEM16_UNLINK_UMBS         0u
#define MEM16_EMS_INT             0x67u
#define MEM16_EMS_MIN_VER         0x40u
#define MEM16_EMS_GET_STAT        0x4000u
#define MEM16_EMS_GET_VER         0x4600u
#define MEM16_EMS_GET_FREE_PGS    0x4200u
#define MEM16_GET_EXTENDED        0x8800u
#define MEM16_GET_PSP             0x62u
#define MEM16_MEMORY_DET          0x12u

/* ---- MCB classification codes ---- */

#define MEM16_CLASS_INVALID       0u
#define MEM16_CLASS_FREE          1u
#define MEM16_CLASS_SYSTEM        2u
#define MEM16_CLASS_SYSTEM_CODE   3u /* owner 0x0008, name "SC" */
#define MEM16_CLASS_SYSTEM_DATA   4u /* owner 0x0008, name "SD" */
#define MEM16_CLASS_SYSTEM_MEM    5u /* owner 0x0008, name "SM" */
#define MEM16_CLASS_UMB_BOUNDARY  6u /* seg == UMB_Head */
#define MEM16_CLASS_PROGRAM       7u /* owner == seg + 1 */
#define MEM16_CLASS_ENVIRONMENT   8u /* env_seg == seg + 1 */
#define MEM16_CLASS_DATA          9u /* other block owned by PSP */

/* ---- Sub-MCB type tags (membase.c DisplayBaseDetail switch) ---- */

#define MEM16_SUB_UNKNOWN         0u
#define MEM16_SUB_BUFFERS         1u /* 'B' ConfigBuffersMsg */
#define MEM16_SUB_DEVICE          2u /* 'D' ConfigDeviceMsg */
#define MEM16_SUB_FILES           3u /* 'F' ConfigFilesMsg */
#define MEM16_SUB_IFS             4u /* 'I' ConfigIFSMsg */
#define MEM16_SUB_LASTDRIVE       5u /* 'L' ConfigLastDriveMsg */
#define MEM16_SUB_STACKS          6u /* 'S' ConfigStacksMsg */
#define MEM16_SUB_INSTALL         7u /* 'T' ConfigInstallMsg */
#define MEM16_SUB_FCBS            8u /* 'X' ConfigFcbsMsg */
#define MEM16_SUB_NTVDM_KBD_MSE   9u /* 'Q' NTVDM special kbd/mouse drivers */

/* ---- Switch bitmask flags ---- */

#define MEM16_SW_CLASSIFY         0x00000001u
#define MEM16_SW_DEBUG            0x00000002u
#define MEM16_SW_FREE             0x00000004u
#define MEM16_SW_MODULE           0x00000008u
#define MEM16_SW_PAGE             0x00000010u
#define MEM16_SW_PROGRAM          0x00000020u
#define MEM16_SW_HELP             0x00000040u
#define MEM16_SW_ERROR            0x80000000u

/* ---- Struct sizes (bytes) ---- */

#define MEM16_ARENA_SUMMARY_SIZE  56u /* 14 x uint32_t */
#define MEM16_SUMMARY_SIZE        64u /* 16 x uint32_t */
#define MEM16_CLASSIF_ENTRY_SIZE  12u /* 3 x uint32_t: psp, conv_paras, umb_paras */
#define MEM16_SCRATCH_SIZE        4096u

/* ---- Static state (avoids wasm32 stack pressure & dynamic alloc) ---- */

struct mem16_classif_entry {
    uint32_t psp_add;
    uint32_t mem_conv; /* paragraphs */
    uint32_t mem_umb;  /* paragraphs */
};

static struct mem16_classif_entry g_mem_table[MEM16_MAX_CLDATA_INDEX];
static uint32_t g_noof_progs = 0u;
static uint32_t g_last_psp = 0u;
static uint32_t g_last_module_len = 0u;
static uint8_t g_scratch[MEM16_SCRATCH_SIZE];

/* ---- Freestanding byte/LE helpers (no memcpy/memset imports) ---- */

static void mem16_zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint16_t mem16_read_u16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8u));
}

static void mem16_write_u32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8u) & 0xFFu);
    p[2] = (uint8_t)((v >> 16u) & 0xFFu);
    p[3] = (uint8_t)((v >> 24u) & 0xFFu);
}

static uint32_t mem16_sat_add(uint32_t a, uint32_t b) {
    uint32_t s = a + b;
    return (s < a) ? 0xFFFFFFFFu : s;
}

static uint32_t mem16_sat_sub(uint32_t a, uint32_t b) {
    return (a > b) ? (a - b) : 0u;
}

static uint32_t mem16_sat_mul_shift(uint32_t v, uint32_t shift) {
    uint32_t max_v = 0xFFFFFFFFu >> shift;
    if (v > max_v) {
        return 0xFFFFFFFFu;
    }
    return v << shift;
}

static uint8_t mem16_to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t mem16_is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t mem16_str_eq_ci(const uint8_t *a, uint32_t len, const char *b) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        uint8_t bc = (uint8_t)b[i];
        if (bc == 0u) {
            return 0u;
        }
        if (mem16_to_upper(a[i]) != mem16_to_upper(bc)) {
            return 0u;
        }
    }
    return (b[len] == '\0') ? 1u : 0u;
}

/* ---- Classification table helpers (mem.c CSwitch_init / membase.c AddMem_to_PSP) ---- */

static void mem16_classif_reset(void) {
    uint32_t i;
    for (i = 0u; i < MEM16_MAX_CLDATA_INDEX; i++) {
        g_mem_table[i].psp_add = 0u;
        g_mem_table[i].mem_conv = 0u;
        g_mem_table[i].mem_umb = 0u;
    }
    g_noof_progs = 0u;
    g_last_psp = 0u;
}

static uint32_t mem16_add_mem_to_psp(uint32_t psp, uint32_t para_no,
                                     uint32_t len_in_paras, uint32_t umb_head,
                                     uint32_t mem_psp) {
    uint32_t cur_psp = psp;
    uint32_t idx = 0u;

    /* NT 5.1 membase.c: treat MEM's own arena as FREE. */
    if (mem_psp != 0u && psp == mem_psp) {
        psp = 0u;
    }

    if (psp == 0u) {
        if (mem_psp != 0u && g_last_psp == mem_psp && g_noof_progs > 0u) {
            idx = g_noof_progs - 1u;
            if (g_mem_table[idx].psp_add != 0u) {
                idx = g_noof_progs;
            } else {
                len_in_paras = mem16_sat_add(len_in_paras, 1u);
            }
        } else {
            idx = g_noof_progs;
        }
    } else {
        for (idx = 0u; idx < g_noof_progs; idx++) {
            if (g_mem_table[idx].psp_add == psp) {
                break;
            }
        }
    }

    if (idx == g_noof_progs) {
        if (g_noof_progs >= MEM16_MAX_CLDATA_INDEX) {
            return 1u;
        }
        g_mem_table[idx].psp_add = psp;
        g_mem_table[idx].mem_conv = 0u;
        g_mem_table[idx].mem_umb = 0u;
        g_noof_progs++;
    }

    if (umb_head == 0u || para_no < umb_head) {
        g_mem_table[idx].mem_conv = mem16_sat_add(g_mem_table[idx].mem_conv, len_in_paras);
    } else if (para_no == umb_head) {
        g_mem_table[idx].mem_conv = mem16_sat_add(g_mem_table[idx].mem_conv, 1u);
        if (len_in_paras > 0u) {
            g_mem_table[idx].mem_umb = mem16_sat_add(g_mem_table[idx].mem_umb, len_in_paras - 1u);
        }
    } else {
        g_mem_table[idx].mem_umb = mem16_sat_add(g_mem_table[idx].mem_umb, len_in_paras);
    }

    g_last_psp = cur_psp;
    return 0u;
}

/* ---- Exported buffer and metadata helpers ---- */

WASM_EXPORT uint32_t mem16_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t mem16_scratch_size(void) {
    return MEM16_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t mem16_summary_size(void) {
    return MEM16_SUMMARY_SIZE;
}

WASM_EXPORT uint32_t mem16_arena_summary_size(void) {
    return MEM16_ARENA_SUMMARY_SIZE;
}

WASM_EXPORT uint32_t mem16_get_classif_count(void) {
    return g_noof_progs;
}

WASM_EXPORT uint32_t mem16_get_classif_entry(uint32_t index, uint32_t out_ptr) {
    uint8_t *out;
    if (out_ptr == 0u || index >= g_noof_progs) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    mem16_write_u32(out + 0u, g_mem_table[index].psp_add);
    mem16_write_u32(out + 4u, g_mem_table[index].mem_conv);
    mem16_write_u32(out + 8u, g_mem_table[index].mem_umb);
    return 1u;
}

WASM_EXPORT uint32_t mem16_get_last_module_len(void) {
    return g_last_module_len;
}

/* ---- DOS paragraph <-> byte <-> KB conversion helpers (overflow-safe) ---- */

WASM_EXPORT uint32_t mem16_addr_of(uint32_t seg, uint32_t off) {
    /* NT 5.1 mem.c AddressOf(): Segment * 16 + Offset */
    return mem16_sat_add(mem16_sat_mul_shift(seg & 0xFFFFu, MEM16_PARA_SHIFT), off & 0xFFFFu);
}

WASM_EXPORT uint32_t mem16_para_to_bytes(uint32_t paras) {
    return mem16_sat_mul_shift(paras, MEM16_PARA_SHIFT);
}

WASM_EXPORT uint32_t mem16_bytes_to_para_floor(uint32_t bytes) {
    return bytes >> MEM16_PARA_SHIFT;
}

WASM_EXPORT uint32_t mem16_bytes_to_para_ceil(uint32_t bytes) {
    uint32_t whole = bytes >> MEM16_PARA_SHIFT;
    if ((bytes & (MEM16_PARA_BYTES - 1u)) != 0u) {
        return mem16_sat_add(whole, 1u);
    }
    return whole;
}

WASM_EXPORT uint32_t mem16_bytes_to_kb_floor(uint32_t bytes) {
    return bytes >> 10u;
}

WASM_EXPORT uint32_t mem16_bytes_to_kb_round(uint32_t bytes) {
    uint32_t whole = bytes >> 10u;
    if ((bytes & 1023u) >= 512u) {
        return mem16_sat_add(whole, 1u);
    }
    return whole;
}

WASM_EXPORT uint32_t mem16_bytes_to_kb_tenths(uint32_t bytes) {
    /*
     * Integer KB * 10 rounded half-up (matches MEM.EXE (%5.1fK) without floats).
     * Avoid overflow by splitting whole KB and remainder bytes.
     */
    uint32_t kb = bytes >> 10u;
    uint32_t rem = bytes & 1023u;
    uint32_t tenths = (rem * 10u + 512u) >> 10u;
    if (kb > (0xFFFFFFFFu / 10u)) {
        return 0xFFFFFFFFu;
    }
    return mem16_sat_add(kb * 10u, tenths);
}

WASM_EXPORT uint32_t mem16_para_to_kb_round(uint32_t paras) {
    /* 1 KB = 64 paragraphs; round half-up without overflow. */
    uint32_t kb = paras >> 6u;
    if ((paras & 63u) >= 32u) {
        return mem16_sat_add(kb, 1u);
    }
    return kb;
}

WASM_EXPORT uint32_t mem16_para_to_kb_tenths(uint32_t paras) {
    uint32_t kb = paras >> 6u;
    uint32_t rem = paras & 63u;
    uint32_t tenths = (rem * 10u + 32u) >> 6u;
    if (kb > (0xFFFFFFFFu / 10u)) {
        return 0xFFFFFFFFu;
    }
    return mem16_sat_add(kb * 10u, tenths);
}

WASM_EXPORT uint32_t mem16_ems_pages_to_bytes(uint32_t pages) {
    /* NT 5.1 memex.c: EMS page size is 16 KiB (16384 bytes). */
    return mem16_sat_mul_shift(pages, 14u);
}

WASM_EXPORT uint32_t mem16_xms_kb_to_bytes(uint32_t kb) {
    /* NT 5.1 memex.c: XMS / extended memory reported in 1 KiB units. */
    return mem16_sat_mul_shift(kb, 10u);
}

/* ---- UMB Ctrl-C delink predicate (memctrlc.c) ---- */

WASM_EXPORT uint32_t mem16_umb_delink_needed(uint8_t originally_linked,
                                             uint8_t linked_by_mem) {
    return (originally_linked == 0u && linked_by_mem != 0u) ? 1u : 0u;
}

/* ---- MCB classifier & reader (mem.h / membase.c) ---- */

WASM_EXPORT uint32_t mem16_mcb_sig_valid(uint8_t sig) {
    return (sig == MEM16_MCB_SIG_M || sig == MEM16_MCB_SIG_Z) ? 1u : 0u;
}

WASM_EXPORT uint32_t mem16_mcb_is_umb(uint32_t mcb_seg, uint32_t umb_head) {
    if (umb_head == 0u) {
        return 0u;
    }
    return (mcb_seg >= umb_head) ? 1u : 0u;
}

WASM_EXPORT uint32_t mem16_submcb_classify(uint8_t sig) {
    /* NT 5.1 membase.c DisplayBaseDetail() CONFIG.SYS sub-arena switch. */
    switch (sig) {
        case (uint8_t)'B': return MEM16_SUB_BUFFERS;
        case (uint8_t)'D': return MEM16_SUB_DEVICE;
        case (uint8_t)'F': return MEM16_SUB_FILES;
        case (uint8_t)'I': return MEM16_SUB_IFS;
        case (uint8_t)'L': return MEM16_SUB_LASTDRIVE;
        case (uint8_t)'S': return MEM16_SUB_STACKS;
        case (uint8_t)'T': return MEM16_SUB_INSTALL;
        case (uint8_t)'X': return MEM16_SUB_FCBS;
        case (uint8_t)'Q': return MEM16_SUB_NTVDM_KBD_MSE;
        default:           return MEM16_SUB_UNKNOWN;
    }
}

WASM_EXPORT uint32_t mem16_mcb_name_is_printable(uint32_t name_ptr) {
    /*
     * NT 5.1 membase.c OwnerOf() (M002):
     * chars < 0x20 or == 0x7F are non-printable; NUL terminates early.
     */
    const uint8_t *name = (const uint8_t *)(uintptr_t)name_ptr;
    uint32_t i;
    if (name_ptr == 0u) {
        return 0u;
    }
    for (i = 0u; i < 8u; i++) {
        uint8_t c = name[i];
        if (c < 0x20u || c == 0x7Fu) {
            return (c == 0u) ? 1u : 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t mem16_mcb_classify(uint32_t mcb_ptr, uint32_t mcb_seg,
                                        uint32_t env_seg, uint32_t umb_head) {
    const uint8_t *mcb;
    uint8_t sig;
    uint16_t owner;
    uint8_t n0;
    uint8_t n1;

    if (mcb_ptr == 0u) {
        return MEM16_CLASS_INVALID;
    }
    mcb = (const uint8_t *)(uintptr_t)mcb_ptr;
    sig = mcb[0];
    if (mem16_mcb_sig_valid(sig) == 0u) {
        return MEM16_CLASS_INVALID;
    }

    owner = mem16_read_u16(mcb + 1u);
    n0 = mcb[8];
    n1 = mcb[9];

    if (umb_head != 0u && mcb_seg == umb_head) {
        return MEM16_CLASS_UMB_BOUNDARY;
    }
    if (owner == MEM16_OWNER_FREE) {
        return MEM16_CLASS_FREE;
    }
    if (owner == MEM16_OWNER_SYSTEM) {
        if (n0 == (uint8_t)'S' && n1 == (uint8_t)'C') {
            return MEM16_CLASS_SYSTEM_CODE;
        }
        if (n0 == (uint8_t)'S' && n1 == (uint8_t)'D') {
            return MEM16_CLASS_SYSTEM_DATA;
        }
        if (n0 == (uint8_t)'S' && n1 == (uint8_t)'M') {
            return MEM16_CLASS_SYSTEM_MEM;
        }
        return MEM16_CLASS_SYSTEM;
    }

    /* NT 5.1 membase.c TypeOf(): Owner == seg+1 -> Program; EnvSeg == seg+1 -> Environment */
    if ((uint32_t)owner == (mcb_seg + 1u)) {
        return MEM16_CLASS_PROGRAM;
    }
    if (env_seg != 0u && env_seg == (mcb_seg + 1u)) {
        return MEM16_CLASS_ENVIRONMENT;
    }
    return MEM16_CLASS_DATA;
}

WASM_EXPORT uint32_t mem16_mcb_read(uint32_t mcb_ptr, uint32_t out_ptr) {
    /*
     * Unpacks a 16-byte MCB into a 20-byte struct at out_ptr:
     *   +0: sig (u8), +1: name_printable (u8), +2: owner (u16),
     *   +4: paragraphs (u32), +8: bytes (u32), +12: name[8] (sanitized ASCII)
     */
    const uint8_t *mcb;
    uint8_t *out;
    uint8_t sig;
    uint16_t owner;
    uint16_t paras;
    uint32_t printable;
    uint32_t i;

    if (mcb_ptr == 0u || out_ptr == 0u) {
        return 0u;
    }
    mcb = (const uint8_t *)(uintptr_t)mcb_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;
    sig = mcb[0];
    if (mem16_mcb_sig_valid(sig) == 0u) {
        return 0u;
    }

    owner = mem16_read_u16(mcb + 1u);
    paras = mem16_read_u16(mcb + 3u);
    printable = mem16_mcb_name_is_printable(mcb_ptr + 8u);

    out[0] = sig;
    out[1] = (uint8_t)printable;
    out[2] = (uint8_t)(owner & 0xFFu);
    out[3] = (uint8_t)((owner >> 8u) & 0xFFu);
    mem16_write_u32(out + 4u, (uint32_t)paras);
    mem16_write_u32(out + 8u, mem16_para_to_bytes((uint32_t)paras));

    for (i = 0u; i < 8u; i++) {
        uint8_t c = mcb[8u + i];
        if (printable == 0u || c == 0u) {
            out[12u + i] = 0u;
        } else {
            out[12u + i] = c;
        }
    }
    return 1u;
}

/* ---- Arena & sub-MCB chain walker ---- */

static void mem16_walk_sub_chain(const uint8_t *base, uint32_t base_len,
                                 uint32_t start_seg, uint32_t parent_seg,
                                 uint32_t parent_paras, uint32_t umb_head,
                                 uint32_t mem_psp, uint32_t *sub_mcb_count) {
    uint32_t cur_seg = parent_seg + 1u;
    uint32_t end_seg = parent_seg + parent_paras + 1u;
    uint32_t guard = 0u;

    while (cur_seg > parent_seg && cur_seg < end_seg && guard < 256u) {
        uint32_t rel_seg = cur_seg - start_seg;
        uint32_t off = mem16_sat_mul_shift(rel_seg, MEM16_PARA_SHIFT);
        const uint8_t *sub;
        uint8_t sub_sig;
        uint16_t sub_owner;
        uint16_t sub_paras;
        uint32_t owner_psp;

        if (cur_seg < start_seg || off > base_len || (base_len - off) < MEM16_MCB_SIZE) {
            break;
        }

        sub = base + off;
        sub_sig = sub[0];
        sub_owner = mem16_read_u16(sub + 1u);
        sub_paras = mem16_read_u16(sub + 3u);

        if (mem16_submcb_classify(sub_sig) == MEM16_SUB_UNKNOWN) {
            break;
        }

        (*sub_mcb_count)++;

        owner_psp = (sub_sig == (uint8_t)'D' || sub_sig == (uint8_t)'I' || sub_sig == (uint8_t)'Q')
                    ? (uint32_t)sub_owner
                    : MEM16_OWNER_SYSTEM;
        (void)mem16_add_mem_to_psp(owner_psp, cur_seg, (uint32_t)sub_paras, umb_head, mem_psp);

        cur_seg = cur_seg + (uint32_t)sub_paras + 1u;
        guard++;
    }
}

WASM_EXPORT uint32_t mem16_walk_raw_mcbs(uint32_t base_ptr, uint32_t base_len,
                                         uint32_t start_seg, uint32_t umb_head,
                                         uint32_t mem_psp, uint32_t out_summary_ptr) {
    /*
     * Walks a real DOS MCB chain located inside [base_ptr, base_ptr + base_len),
     * where segment `start_seg` corresponds to offset 0.
     *
     * Output struct (MEM16_ARENA_SUMMARY_SIZE = 56 bytes, 14 x uint32_t):
     *   +0:  conv_total_bytes
     *   +4:  conv_used_bytes
     *   +8:  conv_free_bytes
     *   +12: conv_largest_free_bytes
     *   +16: umb_total_bytes
     *   +20: umb_used_bytes
     *   +24: umb_free_bytes
     *   +28: umb_largest_free_bytes
     *   +32: block_count
     *   +36: free_block_count
     *   +40: system_block_count
     *   +44: sub_mcb_count
     *   +48: valid (1 if chain ended cleanly at 'Z')
     *   +52: classif_overflow (1 if > MAX_CLDATA_INDEX)
     */
    const uint8_t *base;
    uint8_t *out;
    uint32_t cur_seg = start_seg;
    uint32_t conv_used_p = 0u;
    uint32_t conv_free_p = 0u;
    uint32_t conv_big_p = 0u;
    uint32_t umb_used_p = 0u;
    uint32_t umb_free_p = 0u;
    uint32_t umb_big_p = 0u;
    uint32_t block_count = 0u;
    uint32_t free_block_count = 0u;
    uint32_t system_block_count = 0u;
    uint32_t sub_mcb_count = 0u;
    uint32_t valid = 0u;
    uint32_t classif_overflow = 0u;
    uint32_t guard = 0u;

    if (base_ptr == 0u || out_summary_ptr == 0u) {
        return 0u;
    }

    base = (const uint8_t *)(uintptr_t)base_ptr;
    out = (uint8_t *)(uintptr_t)out_summary_ptr;
    mem16_zero_bytes(out, MEM16_ARENA_SUMMARY_SIZE);
    mem16_classif_reset();

    while (guard < 4096u) {
        uint32_t rel_seg;
        uint32_t off;
        const uint8_t *mcb;
        uint8_t sig;
        uint16_t owner;
        uint16_t paras;
        uint32_t is_free;
        uint32_t is_umb;
        uint32_t cls;

        if (cur_seg < start_seg) {
            break;
        }
        rel_seg = cur_seg - start_seg;
        off = mem16_sat_mul_shift(rel_seg, MEM16_PARA_SHIFT);
        if (off > base_len || (base_len - off) < MEM16_MCB_SIZE) {
            break;
        }

        mcb = base + off;
        sig = mcb[0];
        if (mem16_mcb_sig_valid(sig) == 0u) {
            break;
        }

        owner = mem16_read_u16(mcb + 1u);
        paras = mem16_read_u16(mcb + 3u);
        cls = mem16_mcb_classify((uint32_t)(uintptr_t)mcb, cur_seg, 0u, umb_head);
        is_free = (owner == MEM16_OWNER_FREE || (mem_psp != 0u && (uint32_t)owner == mem_psp)) ? 1u : 0u;
        is_umb = (umb_head != 0u && cur_seg > umb_head) ? 1u : 0u;

        block_count++;
        if (owner == MEM16_OWNER_SYSTEM) {
            system_block_count++;
        }

        if (cls == MEM16_CLASS_UMB_BOUNDARY) {
            /* NT 5.1 membase.c AddMem_to_PSP: 1 para conv header, remainder UMB. */
            if (is_free != 0u) {
                free_block_count++;
                conv_free_p = mem16_sat_add(conv_free_p, 1u);
                if (paras > 0u) {
                    uint32_t rem = (uint32_t)paras - 1u;
                    umb_free_p = mem16_sat_add(umb_free_p, rem);
                    if (rem > umb_big_p) {
                        umb_big_p = rem;
                    }
                }
            } else {
                conv_used_p = mem16_sat_add(conv_used_p, 1u);
                if (paras > 0u) {
                    umb_used_p = mem16_sat_add(umb_used_p, (uint32_t)paras - 1u);
                }
            }
        } else if (is_umb != 0u) {
            if (is_free != 0u) {
                free_block_count++;
                umb_free_p = mem16_sat_add(umb_free_p, (uint32_t)paras);
                if ((uint32_t)paras > umb_big_p) {
                    umb_big_p = (uint32_t)paras;
                }
            } else {
                umb_used_p = mem16_sat_add(umb_used_p, (uint32_t)paras);
            }
        } else {
            if (is_free != 0u) {
                free_block_count++;
                conv_free_p = mem16_sat_add(conv_free_p, (uint32_t)paras);
                if ((uint32_t)paras > conv_big_p) {
                    conv_big_p = (uint32_t)paras;
                }
            } else {
                conv_used_p = mem16_sat_add(conv_used_p, (uint32_t)paras);
            }
        }

        if (cls == MEM16_CLASS_SYSTEM_DATA) {
            mem16_walk_sub_chain(base, base_len, start_seg, cur_seg,
                                 (uint32_t)paras, umb_head, mem_psp, &sub_mcb_count);
        } else {
            if (mem16_add_mem_to_psp((uint32_t)owner, cur_seg, (uint32_t)paras,
                                     umb_head, mem_psp) != 0u) {
                classif_overflow = 1u;
            }
        }

        if (sig == MEM16_MCB_SIG_Z) {
            valid = 1u;
            break;
        }

        cur_seg = cur_seg + (uint32_t)paras + 1u;
        guard++;
    }

    mem16_write_u32(out + 0u, mem16_para_to_bytes(mem16_sat_add(conv_used_p, conv_free_p)));
    mem16_write_u32(out + 4u, mem16_para_to_bytes(conv_used_p));
    mem16_write_u32(out + 8u, mem16_para_to_bytes(conv_free_p));
    mem16_write_u32(out + 12u, mem16_para_to_bytes(conv_big_p));
    mem16_write_u32(out + 16u, mem16_para_to_bytes(mem16_sat_add(umb_used_p, umb_free_p)));
    mem16_write_u32(out + 20u, mem16_para_to_bytes(umb_used_p));
    mem16_write_u32(out + 24u, mem16_para_to_bytes(umb_free_p));
    mem16_write_u32(out + 28u, mem16_para_to_bytes(umb_big_p));
    mem16_write_u32(out + 32u, block_count);
    mem16_write_u32(out + 36u, free_block_count);
    mem16_write_u32(out + 40u, system_block_count);
    mem16_write_u32(out + 44u, sub_mcb_count);
    mem16_write_u32(out + 48u, valid);
    mem16_write_u32(out + 52u, classif_overflow);

    return valid;
}

/* ---- Switch / flag parser (NT 5.1 mem.c + extended /F /M /P) ---- */

WASM_EXPORT uint32_t mem16_parse_switches(uint32_t cmd_ptr, uint32_t cmd_len,
                                          uint32_t out_module_ptr,
                                          uint32_t out_module_cap) {
    const uint8_t *cmd;
    uint8_t *mod_out = (uint8_t *)(uintptr_t)out_module_ptr;
    uint32_t flags = 0u;
    uint32_t i = 0u;

    g_last_module_len = 0u;
    if (out_module_ptr != 0u && out_module_cap > 0u) {
        mem16_zero_bytes(mod_out, out_module_cap);
    }
    if (cmd_ptr == 0u || cmd_len == 0u) {
        return 0u;
    }

    cmd = (const uint8_t *)(uintptr_t)cmd_ptr;

    while (i < cmd_len) {
        uint32_t start;
        uint32_t len;

        while (i < cmd_len && mem16_is_space(cmd[i]) != 0u) {
            i++;
        }
        if (i >= cmd_len || cmd[i] == 0u) {
            break;
        }
        if (cmd[i] != (uint8_t)'/') {
            flags |= MEM16_SW_ERROR;
            break;
        }
        i++; /* skip '/' */
        if (i >= cmd_len) {
            flags |= MEM16_SW_ERROR;
            break;
        }

        /* Handle /? help switch */
        if (cmd[i] == (uint8_t)'?') {
            flags |= MEM16_SW_HELP;
            i++;
            continue;
        }

        start = i;
        while (i < cmd_len && cmd[i] != 0u &&
               mem16_is_space(cmd[i]) == 0u &&
               cmd[i] != (uint8_t)'/' &&
               cmd[i] != (uint8_t)':') {
            i++;
        }
        len = i - start;

        if (mem16_str_eq_ci(cmd + start, len, "C") != 0u ||
            mem16_str_eq_ci(cmd + start, len, "CLASSIFY") != 0u) {
            flags |= MEM16_SW_CLASSIFY;
        } else if (mem16_str_eq_ci(cmd + start, len, "D") != 0u ||
                   mem16_str_eq_ci(cmd + start, len, "DEBUG") != 0u) {
            flags |= MEM16_SW_DEBUG;
        } else if (mem16_str_eq_ci(cmd + start, len, "F") != 0u ||
                   mem16_str_eq_ci(cmd + start, len, "FREE") != 0u) {
            flags |= MEM16_SW_FREE;
        } else if (mem16_str_eq_ci(cmd + start, len, "P") != 0u ||
                   mem16_str_eq_ci(cmd + start, len, "PAGE") != 0u) {
            flags |= MEM16_SW_PAGE;
        } else if (mem16_str_eq_ci(cmd + start, len, "PROGRAM") != 0u) {
            flags |= MEM16_SW_PROGRAM;
        } else if (mem16_str_eq_ci(cmd + start, len, "M") != 0u ||
                   mem16_str_eq_ci(cmd + start, len, "MODULE") != 0u) {
            uint32_t mstart;
            uint32_t mlen = 0u;

            flags |= MEM16_SW_MODULE;
            if (i < cmd_len && cmd[i] == (uint8_t)':') {
                i++;
            } else {
                while (i < cmd_len && mem16_is_space(cmd[i]) != 0u) {
                    i++;
                }
            }
            mstart = i;
            while (i < cmd_len && cmd[i] != 0u &&
                   mem16_is_space(cmd[i]) == 0u &&
                   cmd[i] != (uint8_t)'/') {
                i++;
            }
            mlen = i - mstart;
            if (mlen == 0u) {
                flags |= MEM16_SW_ERROR;
                break;
            }
            g_last_module_len = mlen;
            if (out_module_ptr != 0u && out_module_cap > 0u) {
                uint32_t copy_n = mlen;
                uint32_t k;
                if (copy_n >= out_module_cap) {
                    copy_n = out_module_cap - 1u;
                }
                for (k = 0u; k < copy_n; k++) {
                    mod_out[k] = cmd[mstart + k];
                }
                mod_out[copy_n] = 0u;
            }
        } else {
            flags |= MEM16_SW_ERROR;
            break;
        }
    }

    return flags;
}

/* ---- Memory summary struct builder ---- */

WASM_EXPORT uint32_t mem16_build_summary(
    uint32_t conv_total_kb,
    uint32_t conv_used_bytes,
    uint32_t conv_free_bytes,
    uint32_t conv_largest_exe_bytes,
    uint32_t umb_total_bytes,
    uint32_t umb_used_bytes,
    uint32_t umb_free_bytes,
    uint32_t umb_largest_free_bytes,
    uint32_t xms_total_kb,
    uint32_t xms_free_kb,
    uint32_t ems_total_pages,
    uint32_t ems_free_pages,
    uint32_t xbda_kb,
    uint32_t out_ptr) {
    /*
     * Output struct (MEM16_SUMMARY_SIZE = 64 bytes, 16 x uint32_t):
     *   +0:  conv_total_bytes (includes XBDA adjustment per NT 5.1 membase.c M004)
     *   +4:  conv_used_bytes
     *   +8:  conv_free_bytes
     *   +12: conv_largest_exe_bytes
     *   +16: umb_total_bytes
     *   +20: umb_used_bytes
     *   +24: umb_free_bytes
     *   +28: umb_largest_free_bytes
     *   +32: xms_total_bytes
     *   +36: xms_used_bytes
     *   +40: xms_free_bytes
     *   +44: ems_total_bytes
     *   +48: ems_used_bytes
     *   +52: ems_free_bytes
     *   +56: total_mem_bytes (conv + umb + xms)
     *   +60: total_free_bytes (conv_free + umb_free + xms_free)
     */
    uint8_t *out;
    uint32_t conv_total_bytes;
    uint32_t xms_total_bytes;
    uint32_t xms_free_bytes;
    uint32_t xms_used_bytes;
    uint32_t ems_total_bytes;
    uint32_t ems_free_bytes;
    uint32_t ems_used_bytes;
    uint32_t total_mem_bytes;
    uint32_t total_free_bytes;

    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    mem16_zero_bytes(out, MEM16_SUMMARY_SIZE);

    conv_total_bytes = mem16_sat_add(mem16_xms_kb_to_bytes(conv_total_kb),
                                     mem16_xms_kb_to_bytes(xbda_kb));
    if (conv_largest_exe_bytes > conv_total_bytes) {
        conv_largest_exe_bytes = conv_total_bytes;
    }

    xms_total_bytes = mem16_xms_kb_to_bytes(xms_total_kb);
    xms_free_bytes = mem16_xms_kb_to_bytes(xms_free_kb);
    if (xms_free_bytes > xms_total_bytes) {
        xms_free_bytes = xms_total_bytes;
    }
    xms_used_bytes = mem16_sat_sub(xms_total_bytes, xms_free_bytes);

    ems_total_bytes = mem16_ems_pages_to_bytes(ems_total_pages);
    ems_free_bytes = mem16_ems_pages_to_bytes(ems_free_pages);
    if (ems_free_bytes > ems_total_bytes) {
        ems_free_bytes = ems_total_bytes;
    }
    ems_used_bytes = mem16_sat_sub(ems_total_bytes, ems_free_bytes);

    total_mem_bytes = mem16_sat_add(mem16_sat_add(conv_total_bytes, umb_total_bytes),
                                    xms_total_bytes);
    total_free_bytes = mem16_sat_add(mem16_sat_add(conv_free_bytes, umb_free_bytes),
                                     xms_free_bytes);

    mem16_write_u32(out + 0u, conv_total_bytes);
    mem16_write_u32(out + 4u, conv_used_bytes);
    mem16_write_u32(out + 8u, conv_free_bytes);
    mem16_write_u32(out + 12u, conv_largest_exe_bytes);
    mem16_write_u32(out + 16u, umb_total_bytes);
    mem16_write_u32(out + 20u, umb_used_bytes);
    mem16_write_u32(out + 24u, umb_free_bytes);
    mem16_write_u32(out + 28u, umb_largest_free_bytes);
    mem16_write_u32(out + 32u, xms_total_bytes);
    mem16_write_u32(out + 36u, xms_used_bytes);
    mem16_write_u32(out + 40u, xms_free_bytes);
    mem16_write_u32(out + 44u, ems_total_bytes);
    mem16_write_u32(out + 48u, ems_used_bytes);
    mem16_write_u32(out + 52u, ems_free_bytes);
    mem16_write_u32(out + 56u, total_mem_bytes);
    mem16_write_u32(out + 60u, total_free_bytes);

    return MEM16_SUMMARY_SIZE;
}
