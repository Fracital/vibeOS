/*
 * NT 5.1 (Windows XP SP1) WOW16 KERNEL31 helper core
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/inc/newexe.inc and base/mvdm/wow16/kernel31/newexe.h:
 *       NEMAGIC (0x454E), EMAGIC (0x5A4D), NEW_EXE (64 bytes),
 *       NE_UNKNOWN (0), NE_OS2 (1), NE_WINDOWS (2), NE_DOS4 (3), NE_DEV386 (4),
 *       NENOTP, NEPRIVLIB, NEIERR, NEAPPTYP, NEPROT, NEPPLI, NEINST, NESOLO,
 *       NEW_SEG (8 bytes), NSTYPE, NSCODE, NSDATA, NSITER, NSMOVE,
 *       NSPURE/NSSHARE, NSPRELOAD, NSERONLY/NSEXRD, NSRELOC, NSDPL, NSDISCARD,
 *       NSALIGN (9), NEW_RSRC, RSRC_TYPEINFO (8 bytes), RSRC_NAMEINFO (12 bytes),
 *       RSORDID (0x8000), RNMOVE, RNPURE, RNPRELOAD, RNDISCARD.
 *   - base/mvdm/wow16/kernel31/protect.inc:
 *       RING (3), SEL_LDT (4), SEG_RING (7), SEG_RING_MASK (7),
 *       IS_SELECTOR (1), Sel_To_Handle (and ~1), Handle_To_Sel (or 1).
 *   - base/mvdm/wow16/kernel31/kernel.h and base/mvdm/wow16/inc/windows.h:
 *       GMEM_FIXED (0x0000), GMEM_MOVEABLE (0x0002), GMEM_NOCOMPACT (0x0010),
 *       GMEM_NODISCARD (0x0020), GMEM_ZEROINIT (0x0040), GMEM_MODIFY (0x0080),
 *       GMEM_DISCARDABLE (0x0100), GMEM_NOT_BANKED (0x1000), GMEM_SHARE (0x2000),
 *       GMEM_DDESHARE (0x2000), GMEM_NOTIFY (0x4000), GMEM_DISCARDED (0x4000),
 *       GMEM_LOCKCOUNT (0x00FF), LMEM_FIXED..LMEM_DISCARDABLE (0x0F00).
 *   - base/mvdm/wow16/kernel31/winkern.inc:
 *       GA_FIXED (1), GA_ALLOCHIGH (0x01), GA_MOVEABLE (0x02),
 *       GA_NOCOMPACT (0x10), GA_NODISCARD (0x20), GA_ZEROINIT (0x40),
 *       GA_MODIFY (0x80), GA_DISCARDABLE (0x01 hi), GA_SHAREABLE (0x20 hi),
 *       GA_DDESHARE (0x20 hi).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static pools (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Memory and little-endian helpers ---- */

static void mem_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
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

/* ---- Static scratch buffer for JS linear-memory interop ---- */

#define WOW16_SCRATCH_SIZE 4096u
static uint8_t g_scratch[WOW16_SCRATCH_SIZE];

WASM_EXPORT uint32_t wow16_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t wow16_get_scratch_size(void) {
    return WOW16_SCRATCH_SIZE;
}

/* ---- Constants from newexe.inc / newexe.h ---- */

#define NE_MAGIC_VAL       0x454Eu
#define MZ_MAGIC_VAL       0x5A4Du
#define NE_HEADER_SIZE     64u
#define NE_SEG_ENTRY_SIZE  8u
#define NE_RSRC_TYPE_SIZE  8u
#define NE_RSRC_NAME_SIZE  12u

/* Target OS values (ne_exetyp) */
#define NE_OS_UNKNOWN      0u
#define NE_OS_OS2          1u
#define NE_OS_WINDOWS      2u
#define NE_OS_DOS4         3u
#define NE_OS_DEV386       4u

/* NE header validation error codes */
#define WOW16_NE_OK              0u
#define WOW16_NE_ERR_NULL        1u
#define WOW16_NE_ERR_SHORT       2u
#define WOW16_NE_ERR_MAGIC       3u
#define WOW16_NE_ERR_OS          4u
#define WOW16_NE_ERR_SEGTAB      5u
#define WOW16_NE_ERR_ENTTAB      6u
#define WOW16_NE_ERR_AUTODATA    7u
#define WOW16_NE_ERR_ALIGN       8u

/* NE header field offsets (NEW_EXE STRUC in newexe.inc) */
#define NE_OFF_MAGIC         0x00u
#define NE_OFF_VER           0x02u
#define NE_OFF_REV           0x03u
#define NE_OFF_ENTTAB        0x04u
#define NE_OFF_CBENTTAB      0x06u
#define NE_OFF_CRC           0x08u
#define NE_OFF_FLAGS         0x0Cu
#define NE_OFF_AUTODATA      0x0Eu
#define NE_OFF_HEAP          0x10u
#define NE_OFF_STACK         0x12u
#define NE_OFF_CSIP          0x14u
#define NE_OFF_SSSP          0x18u
#define NE_OFF_CSEG          0x1Cu
#define NE_OFF_CMOD          0x1Eu
#define NE_OFF_CBNRESTAB     0x20u
#define NE_OFF_SEGTAB        0x22u
#define NE_OFF_RSRCTAB       0x24u
#define NE_OFF_RESTAB        0x26u
#define NE_OFF_MODTAB        0x28u
#define NE_OFF_IMPTAB        0x2Au
#define NE_OFF_NRESTAB       0x2Cu
#define NE_OFF_CMOVENT       0x30u
#define NE_OFF_ALIGN         0x32u
#define NE_OFF_CRES          0x34u
#define NE_OFF_EXETYP        0x36u
#define NE_OFF_FLAGSOTHERS   0x37u
#define NE_OFF_PRETTHUNKS    0x38u
#define NE_OFF_PSEGREFBYTES  0x3Au
#define NE_OFF_SWAPAREA      0x3Cu
#define NE_OFF_EXPVER        0x3Eu

/* Decoded NE header word indices (27 uint32_t words) */
#define NE_WORD_MAGIC        0u
#define NE_WORD_VER          1u
#define NE_WORD_REV          2u
#define NE_WORD_ENTTAB       3u
#define NE_WORD_CBENTTAB     4u
#define NE_WORD_CRC          5u
#define NE_WORD_FLAGS        6u
#define NE_WORD_AUTODATA     7u
#define NE_WORD_HEAP         8u
#define NE_WORD_STACK        9u
#define NE_WORD_CSIP         10u
#define NE_WORD_SSSP         11u
#define NE_WORD_CSEG         12u
#define NE_WORD_CMOD         13u
#define NE_WORD_CBNRESTAB    14u
#define NE_WORD_SEGTAB       15u
#define NE_WORD_RSRCTAB      16u
#define NE_WORD_RESTAB       17u
#define NE_WORD_MODTAB       18u
#define NE_WORD_IMPTAB       19u
#define NE_WORD_NRESTAB      20u
#define NE_WORD_CMOVENT      21u
#define NE_WORD_ALIGN        22u
#define NE_WORD_CRES         23u
#define NE_WORD_EXETYP       24u
#define NE_WORD_FLAGSOTHERS  25u
#define NE_WORD_EXPVER       26u
#define NE_WORD_COUNT        27u

/* Segment flags (NEW_SEG.ns_flags in newexe.inc / newexe.h) */
#define NS_TYPE_MASK         0x0007u
#define NS_CODE              0x0000u
#define NS_DATA              0x0001u
#define NS_ITER              0x0008u
#define NS_MOVE              0x0010u
#define NS_PURE              0x0020u
#define NS_PRELOAD           0x0040u
#define NS_ERONLY            0x0080u
#define NS_RELOC             0x0100u
#define NS_DPL_MASK          0x0C00u
#define NS_DISCARD           0x1000u
#define NS_DEFAULT_ALIGN     9u

/* Resource flags (newexe.inc / newexe.h) */
#define RS_ORD_ID            0x8000u

/* Protected-mode selector constants (protect.inc) */
#define PM_RING              3u
#define PM_SEL_LDT           4u
#define PM_SEG_RING          7u
#define PM_IS_SELECTOR       1u

/* GMEM_* constants (windows.h / kernel.h) */
#define GMEM_FIXED_VAL       0x0000u
#define GMEM_MOVEABLE_VAL    0x0002u
#define GMEM_NOCOMPACT_VAL   0x0010u
#define GMEM_NODISCARD_VAL   0x0020u
#define GMEM_ZEROINIT_VAL    0x0040u
#define GMEM_MODIFY_VAL      0x0080u
#define GMEM_DISCARDABLE_VAL 0x0100u
#define GMEM_NOT_BANKED_VAL  0x1000u
#define GMEM_SHARE_VAL       0x2000u
#define GMEM_DDESHARE_VAL    0x2000u
#define GMEM_NOTIFY_VAL      0x4000u
#define GMEM_DISCARDED_VAL   0x4000u
#define GMEM_LOCKCOUNT_MASK  0x00FFu

#define GMEM_VALID_MASK \
    (GMEM_MOVEABLE_VAL | GMEM_NOCOMPACT_VAL | GMEM_NODISCARD_VAL | \
     GMEM_ZEROINIT_VAL | GMEM_MODIFY_VAL | GMEM_DISCARDABLE_VAL | \
     GMEM_NOT_BANKED_VAL | GMEM_SHARE_VAL | GMEM_NOTIFY_VAL)

#define GMEM_ALLOC_MASK \
    (GMEM_MOVEABLE_VAL | GMEM_NOCOMPACT_VAL | GMEM_NODISCARD_VAL | \
     GMEM_ZEROINIT_VAL | GMEM_DISCARDABLE_VAL | GMEM_NOT_BANKED_VAL | \
     GMEM_SHARE_VAL | GMEM_NOTIFY_VAL)

/* Internal GA_* flags (winkern.inc) */
#define GA_MOVEABLE_VAL      0x02u
#define GA_NOCOMPACT_VAL     0x10u
#define GA_NODISCARD_VAL     0x20u
#define GA_ZEROINIT_VAL      0x40u
#define GA_MODIFY_VAL        0x80u
#define GA_DISCARDABLE_HI    0x01u
#define GA_SHAREABLE_HI      0x20u

/* LMEM_* constants (kernel.h / windows.h) */
#define LMEM_MOVEABLE_VAL    0x0002u
#define LMEM_NOCOMPACT_VAL   0x0010u
#define LMEM_NODISCARD_VAL   0x0020u
#define LMEM_ZEROINIT_VAL    0x0040u
#define LMEM_MODIFY_VAL      0x0080u
#define LMEM_DISCARDABLE_VAL 0x0F00u
#define LMEM_VALID_MASK \
    (LMEM_MOVEABLE_VAL | LMEM_NOCOMPACT_VAL | LMEM_NODISCARD_VAL | \
     LMEM_ZEROINIT_VAL | LMEM_MODIFY_VAL | LMEM_DISCARDABLE_VAL)

/* ---- 1. 64-byte NE header encode / decode / validate ---- */

WASM_EXPORT uint32_t wow16_ne_encode_header(uint32_t in_words_ptr, uint32_t out_ptr) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)in_words_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    if (in_words_ptr == 0u || out_ptr == 0u) {
        return 0u;
    }
    mem_zero(dst, NE_HEADER_SIZE);

    write_le16(dst + NE_OFF_MAGIC, read_le32(src + (NE_WORD_MAGIC * 4u)));
    dst[NE_OFF_VER] = (uint8_t)(read_le32(src + (NE_WORD_VER * 4u)) & 0xFFu);
    dst[NE_OFF_REV] = (uint8_t)(read_le32(src + (NE_WORD_REV * 4u)) & 0xFFu);
    write_le16(dst + NE_OFF_ENTTAB, read_le32(src + (NE_WORD_ENTTAB * 4u)));
    write_le16(dst + NE_OFF_CBENTTAB, read_le32(src + (NE_WORD_CBENTTAB * 4u)));
    write_le32(dst + NE_OFF_CRC, read_le32(src + (NE_WORD_CRC * 4u)));
    write_le16(dst + NE_OFF_FLAGS, read_le32(src + (NE_WORD_FLAGS * 4u)));
    write_le16(dst + NE_OFF_AUTODATA, read_le32(src + (NE_WORD_AUTODATA * 4u)));
    write_le16(dst + NE_OFF_HEAP, read_le32(src + (NE_WORD_HEAP * 4u)));
    write_le16(dst + NE_OFF_STACK, read_le32(src + (NE_WORD_STACK * 4u)));
    write_le32(dst + NE_OFF_CSIP, read_le32(src + (NE_WORD_CSIP * 4u)));
    write_le32(dst + NE_OFF_SSSP, read_le32(src + (NE_WORD_SSSP * 4u)));
    write_le16(dst + NE_OFF_CSEG, read_le32(src + (NE_WORD_CSEG * 4u)));
    write_le16(dst + NE_OFF_CMOD, read_le32(src + (NE_WORD_CMOD * 4u)));
    write_le16(dst + NE_OFF_CBNRESTAB, read_le32(src + (NE_WORD_CBNRESTAB * 4u)));
    write_le16(dst + NE_OFF_SEGTAB, read_le32(src + (NE_WORD_SEGTAB * 4u)));
    write_le16(dst + NE_OFF_RSRCTAB, read_le32(src + (NE_WORD_RSRCTAB * 4u)));
    write_le16(dst + NE_OFF_RESTAB, read_le32(src + (NE_WORD_RESTAB * 4u)));
    write_le16(dst + NE_OFF_MODTAB, read_le32(src + (NE_WORD_MODTAB * 4u)));
    write_le16(dst + NE_OFF_IMPTAB, read_le32(src + (NE_WORD_IMPTAB * 4u)));
    write_le32(dst + NE_OFF_NRESTAB, read_le32(src + (NE_WORD_NRESTAB * 4u)));
    write_le16(dst + NE_OFF_CMOVENT, read_le32(src + (NE_WORD_CMOVENT * 4u)));
    write_le16(dst + NE_OFF_ALIGN, read_le32(src + (NE_WORD_ALIGN * 4u)));
    write_le16(dst + NE_OFF_CRES, read_le32(src + (NE_WORD_CRES * 4u)));
    dst[NE_OFF_EXETYP] = (uint8_t)(read_le32(src + (NE_WORD_EXETYP * 4u)) & 0xFFu);
    dst[NE_OFF_FLAGSOTHERS] = (uint8_t)(read_le32(src + (NE_WORD_FLAGSOTHERS * 4u)) & 0xFFu);
    write_le16(dst + NE_OFF_EXPVER, read_le32(src + (NE_WORD_EXPVER * 4u)));
    return NE_HEADER_SIZE;
}

WASM_EXPORT uint32_t wow16_ne_decode_header(uint32_t hdr_ptr, uint32_t buf_len, uint32_t out_words_ptr) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)hdr_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)out_words_ptr;
    if (hdr_ptr == 0u || out_words_ptr == 0u) {
        return WOW16_NE_ERR_NULL;
    }
    if (buf_len < NE_HEADER_SIZE) {
        return WOW16_NE_ERR_SHORT;
    }

    write_le32(dst + (NE_WORD_MAGIC * 4u), read_le16(src + NE_OFF_MAGIC));
    write_le32(dst + (NE_WORD_VER * 4u), (uint32_t)src[NE_OFF_VER]);
    write_le32(dst + (NE_WORD_REV * 4u), (uint32_t)src[NE_OFF_REV]);
    write_le32(dst + (NE_WORD_ENTTAB * 4u), read_le16(src + NE_OFF_ENTTAB));
    write_le32(dst + (NE_WORD_CBENTTAB * 4u), read_le16(src + NE_OFF_CBENTTAB));
    write_le32(dst + (NE_WORD_CRC * 4u), read_le32(src + NE_OFF_CRC));
    write_le32(dst + (NE_WORD_FLAGS * 4u), read_le16(src + NE_OFF_FLAGS));
    write_le32(dst + (NE_WORD_AUTODATA * 4u), read_le16(src + NE_OFF_AUTODATA));
    write_le32(dst + (NE_WORD_HEAP * 4u), read_le16(src + NE_OFF_HEAP));
    write_le32(dst + (NE_WORD_STACK * 4u), read_le16(src + NE_OFF_STACK));
    write_le32(dst + (NE_WORD_CSIP * 4u), read_le32(src + NE_OFF_CSIP));
    write_le32(dst + (NE_WORD_SSSP * 4u), read_le32(src + NE_OFF_SSSP));
    write_le32(dst + (NE_WORD_CSEG * 4u), read_le16(src + NE_OFF_CSEG));
    write_le32(dst + (NE_WORD_CMOD * 4u), read_le16(src + NE_OFF_CMOD));
    write_le32(dst + (NE_WORD_CBNRESTAB * 4u), read_le16(src + NE_OFF_CBNRESTAB));
    write_le32(dst + (NE_WORD_SEGTAB * 4u), read_le16(src + NE_OFF_SEGTAB));
    write_le32(dst + (NE_WORD_RSRCTAB * 4u), read_le16(src + NE_OFF_RSRCTAB));
    write_le32(dst + (NE_WORD_RESTAB * 4u), read_le16(src + NE_OFF_RESTAB));
    write_le32(dst + (NE_WORD_MODTAB * 4u), read_le16(src + NE_OFF_MODTAB));
    write_le32(dst + (NE_WORD_IMPTAB * 4u), read_le16(src + NE_OFF_IMPTAB));
    write_le32(dst + (NE_WORD_NRESTAB * 4u), read_le32(src + NE_OFF_NRESTAB));
    write_le32(dst + (NE_WORD_CMOVENT * 4u), read_le16(src + NE_OFF_CMOVENT));
    write_le32(dst + (NE_WORD_ALIGN * 4u), read_le16(src + NE_OFF_ALIGN));
    write_le32(dst + (NE_WORD_CRES * 4u), read_le16(src + NE_OFF_CRES));
    write_le32(dst + (NE_WORD_EXETYP * 4u), (uint32_t)src[NE_OFF_EXETYP]);
    write_le32(dst + (NE_WORD_FLAGSOTHERS * 4u), (uint32_t)src[NE_OFF_FLAGSOTHERS]);
    write_le32(dst + (NE_WORD_EXPVER * 4u), read_le16(src + NE_OFF_EXPVER));
    return NE_WORD_COUNT;
}

WASM_EXPORT uint32_t wow16_ne_validate_header(uint32_t hdr_ptr, uint32_t buf_len, uint32_t require_windows) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)hdr_ptr;
    uint32_t magic;
    uint32_t exetyp;
    uint32_t cseg;
    uint32_t segtab;
    uint32_t enttab;
    uint32_t cbenttab;
    uint32_t autodata;
    uint32_t align;

    if (hdr_ptr == 0u) {
        return WOW16_NE_ERR_NULL;
    }
    if (buf_len < NE_HEADER_SIZE) {
        return WOW16_NE_ERR_SHORT;
    }
    magic = read_le16(src + NE_OFF_MAGIC);
    if (magic != NE_MAGIC_VAL) {
        return WOW16_NE_ERR_MAGIC;
    }
    exetyp = (uint32_t)src[NE_OFF_EXETYP];
    if (require_windows != 0u) {
        if (exetyp != NE_OS_WINDOWS) {
            return WOW16_NE_ERR_OS;
        }
    } else if (exetyp > NE_OS_DEV386) {
        return WOW16_NE_ERR_OS;
    }
    cseg = read_le16(src + NE_OFF_CSEG);
    segtab = read_le16(src + NE_OFF_SEGTAB);
    if (cseg > 0u && segtab < NE_HEADER_SIZE) {
        return WOW16_NE_ERR_SEGTAB;
    }
    enttab = read_le16(src + NE_OFF_ENTTAB);
    cbenttab = read_le16(src + NE_OFF_CBENTTAB);
    if (cbenttab > 0u && enttab < NE_HEADER_SIZE) {
        return WOW16_NE_ERR_ENTTAB;
    }
    autodata = read_le16(src + NE_OFF_AUTODATA);
    if (autodata > 0u && autodata > cseg) {
        return WOW16_NE_ERR_AUTODATA;
    }
    align = read_le16(src + NE_OFF_ALIGN);
    if (align > 16u) {
        return WOW16_NE_ERR_ALIGN;
    }
    return WOW16_NE_OK;
}

/* ---- 2. 8-byte NE Segment Table Entry (NEW_SEG) ---- */

WASM_EXPORT uint32_t wow16_ne_seg_encode(uint32_t out_ptr, uint32_t sector, uint32_t cbseg, uint32_t flags, uint32_t minalloc) {
    uint8_t *dst = (uint8_t *)(uintptr_t)out_ptr;
    if (out_ptr == 0u) {
        return 0u;
    }
    write_le16(dst + 0u, sector);
    write_le16(dst + 2u, cbseg);
    write_le16(dst + 4u, flags);
    write_le16(dst + 6u, minalloc);
    return NE_SEG_ENTRY_SIZE;
}

WASM_EXPORT uint32_t wow16_ne_seg_decode(uint32_t seg_ptr, uint32_t out_words_ptr) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)seg_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)out_words_ptr;
    if (seg_ptr == 0u || out_words_ptr == 0u) {
        return 0u;
    }
    write_le32(dst + 0u, read_le16(src + 0u));
    write_le32(dst + 4u, read_le16(src + 2u));
    write_le32(dst + 8u, read_le16(src + 4u));
    write_le32(dst + 12u, read_le16(src + 6u));
    return 4u;
}

WASM_EXPORT uint32_t wow16_ne_seg_is_code(uint32_t flags) {
    return ((flags & NS_TYPE_MASK) == NS_CODE) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16_ne_seg_is_data(uint32_t flags) {
    return ((flags & NS_TYPE_MASK) == NS_DATA) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16_ne_seg_is_moveable(uint32_t flags) {
    return ((flags & NS_MOVE) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16_ne_seg_is_preload(uint32_t flags) {
    return ((flags & NS_PRELOAD) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16_ne_seg_is_readonly(uint32_t flags) {
    return ((flags & NS_ERONLY) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16_ne_seg_has_reloc(uint32_t flags) {
    return ((flags & NS_RELOC) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16_ne_seg_is_discardable(uint32_t flags) {
    return ((flags & NS_DISCARD) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16_ne_seg_file_offset(uint32_t sector, uint32_t align_shift) {
    uint32_t sh = (align_shift == 0u) ? NS_DEFAULT_ALIGN : align_shift;
    if (sh > 16u) {
        return 0u;
    }
    return (sector & 0xFFFFu) << sh;
}

WASM_EXPORT uint32_t wow16_ne_seg_alloc_size(uint32_t cbseg, uint32_t minalloc) {
    uint32_t file_sz = (cbseg == 0u) ? 0x10000u : (cbseg & 0xFFFFu);
    uint32_t min_sz = (minalloc == 0u) ? 0x10000u : (minalloc & 0xFFFFu);
    return (min_sz < file_sz) ? file_sz : min_sz;
}

/* ---- 3. Protected-mode Selector <-> LDT/TI/RPL & GMEM/LMEM validators ---- */

WASM_EXPORT uint32_t wow16_sel_pack(uint32_t index, uint32_t ti, uint32_t rpl) {
    return ((index & 0x1FFFu) << 3) | ((ti & 1u) << 2) | (rpl & 3u);
}

WASM_EXPORT uint32_t wow16_sel_index(uint32_t sel) {
    return (sel >> 3) & 0x1FFFu;
}

WASM_EXPORT uint32_t wow16_sel_ti(uint32_t sel) {
    return (sel >> 2) & 1u;
}

WASM_EXPORT uint32_t wow16_sel_rpl(uint32_t sel) {
    return sel & 3u;
}

/* protect.inc RING=3: handles are ring 2 (even), selectors are ring 3 (odd) */
WASM_EXPORT uint32_t wow16_sel_to_handle(uint32_t sel) {
    return (sel & 0xFFFFu) & (~PM_IS_SELECTOR);
}

WASM_EXPORT uint32_t wow16_handle_to_sel(uint32_t handle) {
    return (handle & 0xFFFFu) | PM_IS_SELECTOR;
}

WASM_EXPORT uint32_t wow16_is_selector(uint32_t val) {
    return (val & PM_IS_SELECTOR) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16_gmem_validate_flags(uint32_t flags) {
    if ((flags & ~GMEM_VALID_MASK) != 0u) {
        return 0u;
    }
    if ((flags & GMEM_DISCARDABLE_VAL) != 0u && (flags & GMEM_MOVEABLE_VAL) == 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t wow16_gmem_validate_alloc_flags(uint32_t flags) {
    if ((flags & ~GMEM_ALLOC_MASK) != 0u) {
        return 0u;
    }
    if ((flags & GMEM_DISCARDABLE_VAL) != 0u && (flags & GMEM_MOVEABLE_VAL) == 0u) {
        return 0u;
    }
    return 1u;
}

/* Translate public GMEM_* flags into internal winkern.inc (he_flags << 8) | ga_low */
WASM_EXPORT uint32_t wow16_gmem_to_ga_flags(uint32_t gmem_flags) {
    uint32_t lo = 0u;
    uint32_t hi = 0u;
    if ((gmem_flags & GMEM_MOVEABLE_VAL) != 0u) { lo |= GA_MOVEABLE_VAL; }
    if ((gmem_flags & GMEM_NOCOMPACT_VAL) != 0u) { lo |= GA_NOCOMPACT_VAL; }
    if ((gmem_flags & GMEM_NODISCARD_VAL) != 0u) { lo |= GA_NODISCARD_VAL; }
    if ((gmem_flags & GMEM_ZEROINIT_VAL) != 0u) { lo |= GA_ZEROINIT_VAL; }
    if ((gmem_flags & GMEM_MODIFY_VAL) != 0u) { lo |= GA_MODIFY_VAL; }
    if ((gmem_flags & GMEM_DISCARDABLE_VAL) != 0u) { hi |= GA_DISCARDABLE_HI; }
    if ((gmem_flags & GMEM_SHARE_VAL) != 0u) { hi |= GA_SHAREABLE_HI; }
    return (hi << 8) | lo;
}

WASM_EXPORT uint32_t wow16_lmem_validate_flags(uint32_t flags) {
    if ((flags & ~LMEM_VALID_MASK) != 0u) {
        return 0u;
    }
    if ((flags & LMEM_DISCARDABLE_VAL) != 0u && (flags & LMEM_MOVEABLE_VAL) == 0u) {
        return 0u;
    }
    return 1u;
}

/* ---- 4. Simulated 16-bit Global Heap slot table ---- */

#define WOW16_GHEAP_MAX_SLOTS     64u
#define WOW16_GHEAP_BASE_ADDR     0x00100000u
#define WOW16_GHEAP_DEFAULT_LIMIT 0x00400000u
#define WOW16_GHEAP_ALIGN         32u

struct wow16_gheap_slot {
    uint32_t handle;
    uint32_t base;
    uint32_t size;
    uint32_t flags;
    uint32_t lock_count;
    uint32_t lru_stamp;
    uint8_t  in_use;
    uint8_t  discarded;
    uint8_t  pad0;
    uint8_t  pad1;
};

static struct wow16_gheap_slot g_heap[WOW16_GHEAP_MAX_SLOTS];
static uint32_t g_heap_limit = WOW16_GHEAP_DEFAULT_LIMIT;
static uint32_t g_heap_used = 0u;
static uint32_t g_heap_next_base = WOW16_GHEAP_BASE_ADDR;
static uint32_t g_heap_clock = 1u;

static uint32_t align_up_32(uint32_t sz) {
    uint32_t mask = WOW16_GHEAP_ALIGN - 1u;
    if (sz == 0u) {
        return 0u;
    }
    return (sz + mask) & (~mask);
}

static uint32_t make_slot_handle(uint32_t idx) {
    /* LDT index starting at 2, TI=1 (LDT), RPL=2 (even handle; |1 gives ring 3 selector) */
    return wow16_sel_pack(idx + 2u, 1u, 2u);
}

static int32_t find_slot_by_handle(uint32_t handle) {
    uint32_t i;
    uint32_t canon = wow16_sel_to_handle(handle);
    if (canon == 0u) {
        return -1;
    }
    for (i = 0u; i < WOW16_GHEAP_MAX_SLOTS; i++) {
        if (g_heap[i].in_use != 0u && g_heap[i].handle == canon) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT void wow16_gheap_reset(void) {
    mem_zero((uint8_t *)g_heap, (uint32_t)sizeof(g_heap));
    g_heap_limit = WOW16_GHEAP_DEFAULT_LIMIT;
    g_heap_used = 0u;
    g_heap_next_base = WOW16_GHEAP_BASE_ADDR;
    g_heap_clock = 1u;
}

WASM_EXPORT void wow16_gheap_set_limit(uint32_t limit_bytes) {
    g_heap_limit = limit_bytes;
}

WASM_EXPORT uint32_t wow16_gheap_evict_discardable(void) {
    uint32_t i;
    uint32_t victim = WOW16_GHEAP_MAX_SLOTS;
    uint32_t oldest = 0xFFFFFFFFu;

    for (i = 0u; i < WOW16_GHEAP_MAX_SLOTS; i++) {
        if (g_heap[i].in_use != 0u &&
            g_heap[i].discarded == 0u &&
            g_heap[i].lock_count == 0u &&
            (g_heap[i].flags & GMEM_DISCARDABLE_VAL) != 0u) {
            if (g_heap[i].lru_stamp < oldest) {
                oldest = g_heap[i].lru_stamp;
                victim = i;
            }
        }
    }
    if (victim == WOW16_GHEAP_MAX_SLOTS) {
        return 0u;
    }
    if (g_heap_used >= g_heap[victim].size) {
        g_heap_used -= g_heap[victim].size;
    } else {
        g_heap_used = 0u;
    }
    g_heap[victim].base = 0u;
    g_heap[victim].size = 0u;
    g_heap[victim].discarded = 1u;
    return g_heap[victim].handle;
}

WASM_EXPORT uint32_t wow16_gheap_alloc(uint32_t size, uint32_t flags) {
    uint32_t i;
    uint32_t asize;
    uint32_t slot_idx = WOW16_GHEAP_MAX_SLOTS;

    if (wow16_gmem_validate_alloc_flags(flags) == 0u) {
        return 0u;
    }
    /* Zero-size alloc is only valid for moveable/discardable handles */
    if (size == 0u && (flags & GMEM_MOVEABLE_VAL) == 0u) {
        return 0u;
    }
    for (i = 0u; i < WOW16_GHEAP_MAX_SLOTS; i++) {
        if (g_heap[i].in_use == 0u) {
            slot_idx = i;
            break;
        }
    }
    if (slot_idx == WOW16_GHEAP_MAX_SLOTS) {
        return 0u;
    }

    asize = align_up_32(size);
    if (asize > g_heap_limit) {
        return 0u;
    }
    while (g_heap_used + asize > g_heap_limit) {
        if ((flags & GMEM_NODISCARD_VAL) != 0u) {
            return 0u;
        }
        if (wow16_gheap_evict_discardable() == 0u) {
            return 0u;
        }
    }

    g_heap[slot_idx].in_use = 1u;
    g_heap[slot_idx].discarded = (asize == 0u) ? 1u : 0u;
    g_heap[slot_idx].handle = make_slot_handle(slot_idx);
    g_heap[slot_idx].size = asize;
    g_heap[slot_idx].flags = flags;
    g_heap[slot_idx].lock_count = 0u;
    g_heap[slot_idx].lru_stamp = g_heap_clock++;
    if (asize > 0u) {
        g_heap[slot_idx].base = g_heap_next_base;
        g_heap_next_base += asize;
        g_heap_used += asize;
    } else {
        g_heap[slot_idx].base = 0u;
    }
    return g_heap[slot_idx].handle;
}

WASM_EXPORT uint32_t wow16_gheap_lock(uint32_t handle) {
    int32_t idx = find_slot_by_handle(handle);
    if (idx < 0 || g_heap[idx].discarded != 0u) {
        return 0u;
    }
    if (g_heap[idx].lock_count < 255u) {
        g_heap[idx].lock_count++;
    }
    g_heap[idx].lru_stamp = g_heap_clock++;
    return g_heap[idx].base;
}

WASM_EXPORT uint32_t wow16_gheap_unlock(uint32_t handle) {
    int32_t idx = find_slot_by_handle(handle);
    if (idx < 0 || g_heap[idx].discarded != 0u) {
        return 0xFFFFFFFFu;
    }
    if (g_heap[idx].lock_count > 0u) {
        g_heap[idx].lock_count--;
    }
    g_heap[idx].lru_stamp = g_heap_clock++;
    return g_heap[idx].lock_count;
}

WASM_EXPORT uint32_t wow16_gheap_realloc(uint32_t handle, uint32_t new_size, uint32_t flags) {
    int32_t idx = find_slot_by_handle(handle);
    uint32_t old_size;
    uint32_t asize;

    if (idx < 0 || wow16_gmem_validate_flags(flags) == 0u) {
        return 0u;
    }
    if ((flags & GMEM_MODIFY_VAL) != 0u) {
        uint32_t mask = GMEM_DISCARDABLE_VAL | GMEM_SHARE_VAL | GMEM_MOVEABLE_VAL;
        g_heap[idx].flags = (g_heap[idx].flags & ~mask) | (flags & mask);
        g_heap[idx].lru_stamp = g_heap_clock++;
        return g_heap[idx].handle;
    }
    if (new_size == 0u) {
        if ((g_heap[idx].flags & GMEM_MOVEABLE_VAL) == 0u || g_heap[idx].lock_count != 0u) {
            return 0u;
        }
        if (g_heap_used >= g_heap[idx].size) {
            g_heap_used -= g_heap[idx].size;
        } else {
            g_heap_used = 0u;
        }
        g_heap[idx].base = 0u;
        g_heap[idx].size = 0u;
        g_heap[idx].discarded = 1u;
        return g_heap[idx].handle;
    }

    old_size = g_heap[idx].size;
    asize = align_up_32(new_size);
    if (asize > old_size) {
        uint32_t delta = asize - old_size;
        if (g_heap_used + delta > g_heap_limit) {
            while (g_heap_used + delta > g_heap_limit) {
                if ((flags & GMEM_NODISCARD_VAL) != 0u) {
                    return 0u;
                }
                if (wow16_gheap_evict_discardable() == 0u) {
                    return 0u;
                }
            }
        }
        /* Re-check in case eviction freed the slot itself (only if unlocked & discardable) */
        if (g_heap[idx].discarded != 0u) {
            old_size = 0u;
        }
        g_heap[idx].base = g_heap_next_base;
        g_heap_next_base += asize;
        g_heap_used = (g_heap_used - old_size) + asize;
    } else {
        g_heap_used = (g_heap_used - old_size) + asize;
        if (g_heap[idx].discarded != 0u) {
            g_heap[idx].base = g_heap_next_base;
            g_heap_next_base += asize;
        }
    }
    g_heap[idx].size = asize;
    g_heap[idx].discarded = 0u;
    g_heap[idx].lru_stamp = g_heap_clock++;
    return g_heap[idx].handle;
}

/* Win16 GlobalFree returns NULL (0) on success, handle on failure */
WASM_EXPORT uint32_t wow16_gheap_free(uint32_t handle) {
    int32_t idx = find_slot_by_handle(handle);
    if (idx < 0) {
        return handle;
    }
    if (g_heap_used >= g_heap[idx].size) {
        g_heap_used -= g_heap[idx].size;
    } else {
        g_heap_used = 0u;
    }
    g_heap[idx].in_use = 0u;
    g_heap[idx].discarded = 0u;
    g_heap[idx].handle = 0u;
    g_heap[idx].base = 0u;
    g_heap[idx].size = 0u;
    g_heap[idx].flags = 0u;
    g_heap[idx].lock_count = 0u;
    g_heap[idx].lru_stamp = 0u;
    return 0u;
}

WASM_EXPORT uint32_t wow16_gheap_get_base(uint32_t handle) {
    int32_t idx = find_slot_by_handle(handle);
    if (idx < 0 || g_heap[idx].discarded != 0u) {
        return 0u;
    }
    return g_heap[idx].base;
}

WASM_EXPORT uint32_t wow16_gheap_get_size(uint32_t handle) {
    int32_t idx = find_slot_by_handle(handle);
    if (idx < 0 || g_heap[idx].discarded != 0u) {
        return 0u;
    }
    return g_heap[idx].size;
}

WASM_EXPORT uint32_t wow16_gheap_get_lock_count(uint32_t handle) {
    int32_t idx = find_slot_by_handle(handle);
    if (idx < 0 || g_heap[idx].discarded != 0u) {
        return 0u;
    }
    return g_heap[idx].lock_count;
}

WASM_EXPORT uint32_t wow16_gheap_get_flags(uint32_t handle) {
    int32_t idx = find_slot_by_handle(handle);
    uint32_t out = 0u;
    if (idx < 0) {
        return 0u;
    }
    out |= (g_heap[idx].lock_count & GMEM_LOCKCOUNT_MASK);
    if ((g_heap[idx].flags & GMEM_DISCARDABLE_VAL) != 0u) {
        out |= GMEM_DISCARDABLE_VAL;
    }
    if (g_heap[idx].discarded != 0u) {
        out |= GMEM_DISCARDED_VAL;
    }
    return out;
}

WASM_EXPORT uint32_t wow16_gheap_used_bytes(void) {
    return g_heap_used;
}

WASM_EXPORT uint32_t wow16_gheap_slot_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < WOW16_GHEAP_MAX_SLOTS; i++) {
        if (g_heap[i].in_use != 0u) {
            count++;
        }
    }
    return count;
}

/* ---- 5. NE Resource Table walker (NEW_RSRC / RSRC_TYPEINFO / RSRC_NAMEINFO) ---- */

WASM_EXPORT uint32_t wow16_rsrc_get_align(uint32_t rsrctab_ptr, uint32_t len) {
    const uint8_t *tbl = (const uint8_t *)(uintptr_t)rsrctab_ptr;
    if (rsrctab_ptr == 0u || len < 2u) {
        return 0u;
    }
    return read_le16(tbl);
}

WASM_EXPORT uint32_t wow16_rsrc_count_types(uint32_t rsrctab_ptr, uint32_t len) {
    const uint8_t *tbl = (const uint8_t *)(uintptr_t)rsrctab_ptr;
    uint32_t off = 2u;
    uint32_t types = 0u;

    if (rsrctab_ptr == 0u || len < 4u) {
        return 0u;
    }
    while (off + NE_RSRC_TYPE_SIZE <= len) {
        uint32_t rt_id = read_le16(tbl + off);
        uint32_t rt_nres;
        uint32_t next;
        if (rt_id == 0u) {
            break;
        }
        rt_nres = read_le16(tbl + off + 2u);
        next = off + NE_RSRC_TYPE_SIZE + (rt_nres * NE_RSRC_NAME_SIZE);
        if (next > len) {
            break;
        }
        types++;
        off = next;
    }
    return types;
}

/* out_info_ptr receives 6 uint32_t words:
 *   [0] rt_id, [1] rn_id, [2] file_offset, [3] byte_length, [4] rn_flags, [5] entry_offset
 */
WASM_EXPORT uint32_t wow16_rsrc_entry_at(
    uint32_t rsrctab_ptr,
    uint32_t len,
    uint32_t type_index,
    uint32_t res_index,
    uint32_t out_info_ptr
) {
    const uint8_t *tbl = (const uint8_t *)(uintptr_t)rsrctab_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_info_ptr;
    uint32_t align_shift;
    uint32_t off = 2u;
    uint32_t cur_type = 0u;

    if (rsrctab_ptr == 0u || out_info_ptr == 0u || len < 4u) {
        return 0u;
    }
    align_shift = read_le16(tbl);
    if (align_shift > 16u) {
        return 0u;
    }
    while (off + NE_RSRC_TYPE_SIZE <= len) {
        uint32_t rt_id = read_le16(tbl + off);
        uint32_t rt_nres;
        uint32_t entries_off;
        uint32_t next;

        if (rt_id == 0u) {
            break;
        }
        rt_nres = read_le16(tbl + off + 2u);
        entries_off = off + NE_RSRC_TYPE_SIZE;
        next = entries_off + (rt_nres * NE_RSRC_NAME_SIZE);
        if (next > len) {
            return 0u;
        }
        if (cur_type == type_index) {
            uint32_t eoff;
            uint32_t rn_off;
            uint32_t rn_len;
            uint32_t rn_flags;
            uint32_t rn_id;
            if (res_index >= rt_nres) {
                return 0u;
            }
            eoff = entries_off + (res_index * NE_RSRC_NAME_SIZE);
            rn_off = read_le16(tbl + eoff + 0u);
            rn_len = read_le16(tbl + eoff + 2u);
            rn_flags = read_le16(tbl + eoff + 4u);
            rn_id = read_le16(tbl + eoff + 6u);
            write_le32(out + 0u, rt_id);
            write_le32(out + 4u, rn_id);
            write_le32(out + 8u, rn_off << align_shift);
            write_le32(out + 12u, rn_len << align_shift);
            write_le32(out + 16u, rn_flags);
            write_le32(out + 20u, eoff);
            return 1u;
        }
        cur_type++;
        off = next;
    }
    return 0u;
}

/* Search by rt_id and rn_id (0 = wildcard). Writes same 6 uint32_t words to out_info_ptr. */
WASM_EXPORT uint32_t wow16_rsrc_find(
    uint32_t rsrctab_ptr,
    uint32_t len,
    uint32_t type_id,
    uint32_t name_id,
    uint32_t out_info_ptr
) {
    const uint8_t *tbl = (const uint8_t *)(uintptr_t)rsrctab_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_info_ptr;
    uint32_t align_shift;
    uint32_t off = 2u;

    if (rsrctab_ptr == 0u || out_info_ptr == 0u || len < 4u) {
        return 0u;
    }
    align_shift = read_le16(tbl);
    if (align_shift > 16u) {
        return 0u;
    }
    while (off + NE_RSRC_TYPE_SIZE <= len) {
        uint32_t rt_id = read_le16(tbl + off);
        uint32_t rt_nres;
        uint32_t entries_off;
        uint32_t next;
        uint32_t j;

        if (rt_id == 0u) {
            break;
        }
        rt_nres = read_le16(tbl + off + 2u);
        entries_off = off + NE_RSRC_TYPE_SIZE;
        next = entries_off + (rt_nres * NE_RSRC_NAME_SIZE);
        if (next > len) {
            return 0u;
        }
        if (type_id == 0u || rt_id == type_id) {
            for (j = 0u; j < rt_nres; j++) {
                uint32_t eoff = entries_off + (j * NE_RSRC_NAME_SIZE);
                uint32_t rn_id = read_le16(tbl + eoff + 6u);
                if (name_id == 0u || rn_id == name_id) {
                    uint32_t rn_off = read_le16(tbl + eoff + 0u);
                    uint32_t rn_len = read_le16(tbl + eoff + 2u);
                    uint32_t rn_flags = read_le16(tbl + eoff + 4u);
                    write_le32(out + 0u, rt_id);
                    write_le32(out + 4u, rn_id);
                    write_le32(out + 8u, rn_off << align_shift);
                    write_le32(out + 12u, rn_len << align_shift);
                    write_le32(out + 16u, rn_flags);
                    write_le32(out + 20u, eoff);
                    return 1u;
                }
            }
        }
        off = next;
    }
    return 0u;
}
