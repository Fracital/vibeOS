/*
 * NT 5.1 (Windows XP SP1) DOS EXE2BIN core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/exe2bin/e2binit.asm:
 *       RUNVAR header fields (RELPT, LASTP/RELSEG, SIZ/PAGES, RELCNT,
 *       HEADSIZ, LOADLOW, INITSS, INITSP, INITIP, INITCS, RELTAB),
 *       EXELOAD (5A4Dh signature check, 512-byte page header rounding,
 *       < 1000h paragraph limit, < 80h page payload limit, LASTP calc),
 *       ERRORNZ (INITSS | INITSP | INITCS == 0, INITIP == 0 or 100h,
 *       .COM RELCNT == 0 and 100h byte prefix strip),
 *       GETSEG / DIGLP (16-bit hex fixup segment parser),
 *       HAVEXE / RELOC (4-byte relocation entry read and ADD ES:[DI], BP).
 *   - base/mvdm/dos/v86/cmd/exe2bin/e2bequ.inc:
 *       ExitOK (0), general command constants.
 *
 * Note on MZ header size:
 *   e2binit.asm defines RUNVARSIZ as 26 bytes (0x00..0x19 ending at RELTAB).
 *   The canonical DOS MZ header is 28 bytes including e_ovno at 0x1A..0x1B.
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- DOS MZ header constants (e2binit.asm EXELOAD / RUNVAR) ---- */

#define EXE2BIN_MZ_MAGIC          0x5A4Du
#define EXE2BIN_MZ_HEADER_SIZE    28u
#define EXE2BIN_RUNVAR_SIZE       26u
#define EXE2BIN_PARAGRAPH_SIZE    16u
#define EXE2BIN_PAGE_SIZE         512u
#define EXE2BIN_PARAS_PER_PAGE    32u
#define EXE2BIN_MAX_HDR_PARAS     0x1000u /* 64 KiB in paragraphs */
#define EXE2BIN_MAX_PAYLOAD_PAGES 0x80u   /* 128 * 512 = 64 KiB */
#define EXE2BIN_MAX_PAYLOAD_BYTES 0x10000u
#define EXE2BIN_COM_ENTRY_IP      0x0100u
#define EXE2BIN_COM_PREFIX_SIZE   0x0100u
#define EXE2BIN_RELOC_ENTRY_SIZE  4u

/* ---- Conversion modes ---- */

#define EXE2BIN_MODE_NONE         0u
#define EXE2BIN_MODE_BIN          1u /* INITIP == 0000h, relocs allowed */
#define EXE2BIN_MODE_COM          2u /* INITIP == 0100h, relocs forbidden, -100h */

/* ---- Status / error codes ---- */

#define EXE2BIN_OK                0u
#define EXE2BIN_ERR_NULL          1u
#define EXE2BIN_ERR_SHORT_HEADER  2u
#define EXE2BIN_ERR_BAD_MAGIC     3u
#define EXE2BIN_ERR_HDR_TOO_BIG   4u
#define EXE2BIN_ERR_BAD_PAGES     5u
#define EXE2BIN_ERR_TOO_BIG       6u
#define EXE2BIN_ERR_NONZERO_SS_SP 7u
#define EXE2BIN_ERR_NONZERO_CS    8u
#define EXE2BIN_ERR_BAD_ENTRY_IP  9u
#define EXE2BIN_ERR_COM_HAS_RELOC 10u
#define EXE2BIN_ERR_COM_TOO_SHORT 11u
#define EXE2BIN_ERR_BAD_RELOC_TBL 12u
#define EXE2BIN_ERR_RELOC_OOB     13u
#define EXE2BIN_ERR_INPUT_SHORT   14u
#define EXE2BIN_ERR_OUT_TOO_SMALL 15u
#define EXE2BIN_ERR_BAD_HEX       16u
#define EXE2BIN_ERR_INVALID_SIZE  0xFFFFFFFFu

/* ---- Static buffers (keep large arrays off the 64 KiB wasm32 stack) ---- */

#define EXE2BIN_INPUT_BUF_CAP     (65536u + 4096u)
#define EXE2BIN_OUTPUT_BUF_CAP    65536u

static uint8_t g_input_buf[EXE2BIN_INPUT_BUF_CAP];
static uint8_t g_output_buf[EXE2BIN_OUTPUT_BUF_CAP];

/* Decoded 28-byte MZ header fields (14 uint16_t values, stored as uint32_t) */
static uint32_t g_hdr_magic;
static uint32_t g_hdr_cblp;
static uint32_t g_hdr_cp;
static uint32_t g_hdr_crlc;
static uint32_t g_hdr_cparhdr;
static uint32_t g_hdr_minalloc;
static uint32_t g_hdr_maxalloc;
static uint32_t g_hdr_ss;
static uint32_t g_hdr_sp;
static uint32_t g_hdr_csum;
static uint32_t g_hdr_ip;
static uint32_t g_hdr_cs;
static uint32_t g_hdr_lfarlc;
static uint32_t g_hdr_ovno;

/* Last operation diagnostics */
static uint32_t g_last_error;
static uint32_t g_last_mode;
static uint32_t g_last_hdr_bytes;
static uint32_t g_last_payload_bytes;
static uint32_t g_last_output_bytes;
static uint32_t g_last_relocs_applied;
static uint32_t g_last_needs_fixup;

/* ---- Static byte / LE helpers (avoid libc memcpy/memset) ---- */

static uint32_t read_u16_le(const uint8_t *buf, uint32_t off) {
    return (uint32_t)buf[off] | ((uint32_t)buf[off + 1u] << 8);
}

static void write_u16_le(uint8_t *buf, uint32_t off, uint32_t val) {
    buf[off]      = (uint8_t)(val & 0xFFu);
    buf[off + 1u] = (uint8_t)((val >> 8) & 0xFFu);
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

/* ---- Buffer accessors for JS callers ---- */

WASM_EXPORT uint32_t exe2bin_get_input_buf(void) {
    return (uint32_t)(uintptr_t)g_input_buf;
}

WASM_EXPORT uint32_t exe2bin_get_input_cap(void) {
    return EXE2BIN_INPUT_BUF_CAP;
}

WASM_EXPORT uint32_t exe2bin_get_output_buf(void) {
    return (uint32_t)(uintptr_t)g_output_buf;
}

WASM_EXPORT uint32_t exe2bin_get_output_cap(void) {
    return EXE2BIN_OUTPUT_BUF_CAP;
}

/* ---- Reset / diagnostics getters ---- */

WASM_EXPORT void exe2bin_reset_state(void) {
    g_hdr_magic           = 0u;
    g_hdr_cblp            = 0u;
    g_hdr_cp              = 0u;
    g_hdr_crlc            = 0u;
    g_hdr_cparhdr         = 0u;
    g_hdr_minalloc        = 0u;
    g_hdr_maxalloc        = 0u;
    g_hdr_ss              = 0u;
    g_hdr_sp              = 0u;
    g_hdr_csum            = 0u;
    g_hdr_ip              = 0u;
    g_hdr_cs              = 0u;
    g_hdr_lfarlc          = 0u;
    g_hdr_ovno            = 0u;
    g_last_error          = EXE2BIN_OK;
    g_last_mode           = EXE2BIN_MODE_NONE;
    g_last_hdr_bytes      = 0u;
    g_last_payload_bytes  = 0u;
    g_last_output_bytes   = 0u;
    g_last_relocs_applied = 0u;
    g_last_needs_fixup    = 0u;
    zero_bytes(g_input_buf, 64u);
    zero_bytes(g_output_buf, 64u);
}

WASM_EXPORT uint32_t exe2bin_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT uint32_t exe2bin_get_last_mode(void) {
    return g_last_mode;
}

WASM_EXPORT uint32_t exe2bin_get_last_header_bytes(void) {
    return g_last_hdr_bytes;
}

WASM_EXPORT uint32_t exe2bin_get_last_payload_bytes(void) {
    return g_last_payload_bytes;
}

WASM_EXPORT uint32_t exe2bin_get_last_output_bytes(void) {
    return g_last_output_bytes;
}

WASM_EXPORT uint32_t exe2bin_get_last_relocs_applied(void) {
    return g_last_relocs_applied;
}

WASM_EXPORT uint32_t exe2bin_get_last_needs_fixup(void) {
    return g_last_needs_fixup;
}

/* ---- MZ header field getters / setters ---- */

WASM_EXPORT uint32_t exe2bin_get_hdr_field(uint32_t index) {
    switch (index) {
        case 0u:  return g_hdr_magic;
        case 1u:  return g_hdr_cblp;
        case 2u:  return g_hdr_cp;
        case 3u:  return g_hdr_crlc;
        case 4u:  return g_hdr_cparhdr;
        case 5u:  return g_hdr_minalloc;
        case 6u:  return g_hdr_maxalloc;
        case 7u:  return g_hdr_ss;
        case 8u:  return g_hdr_sp;
        case 9u:  return g_hdr_csum;
        case 10u: return g_hdr_ip;
        case 11u: return g_hdr_cs;
        case 12u: return g_hdr_lfarlc;
        case 13u: return g_hdr_ovno;
        default:  return 0u;
    }
}

WASM_EXPORT void exe2bin_set_hdr_field(uint32_t index, uint32_t value) {
    uint32_t v = value & 0xFFFFu;
    switch (index) {
        case 0u:  g_hdr_magic    = v; break;
        case 1u:  g_hdr_cblp     = v; break;
        case 2u:  g_hdr_cp       = v; break;
        case 3u:  g_hdr_crlc     = v; break;
        case 4u:  g_hdr_cparhdr  = v; break;
        case 5u:  g_hdr_minalloc = v; break;
        case 6u:  g_hdr_maxalloc = v; break;
        case 7u:  g_hdr_ss       = v; break;
        case 8u:  g_hdr_sp       = v; break;
        case 9u:  g_hdr_csum     = v; break;
        case 10u: g_hdr_ip       = v; break;
        case 11u: g_hdr_cs       = v; break;
        case 12u: g_hdr_lfarlc   = v; break;
        case 13u: g_hdr_ovno     = v; break;
        default:  break;
    }
}

/* ---- 28-byte DOS MZ header decode / encode ---- */

WASM_EXPORT uint32_t exe2bin_decode_header(uint32_t ptr, uint32_t len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)ptr;
    if (buf == 0) {
        g_last_error = EXE2BIN_ERR_NULL;
        return EXE2BIN_ERR_NULL;
    }
    if (len < EXE2BIN_MZ_HEADER_SIZE) {
        g_last_error = EXE2BIN_ERR_SHORT_HEADER;
        return EXE2BIN_ERR_SHORT_HEADER;
    }
    g_hdr_magic    = read_u16_le(buf, 0x00u);
    g_hdr_cblp     = read_u16_le(buf, 0x02u);
    g_hdr_cp       = read_u16_le(buf, 0x04u);
    g_hdr_crlc     = read_u16_le(buf, 0x06u);
    g_hdr_cparhdr  = read_u16_le(buf, 0x08u);
    g_hdr_minalloc = read_u16_le(buf, 0x0Au);
    g_hdr_maxalloc = read_u16_le(buf, 0x0Cu);
    g_hdr_ss       = read_u16_le(buf, 0x0Eu);
    g_hdr_sp       = read_u16_le(buf, 0x10u);
    g_hdr_csum     = read_u16_le(buf, 0x12u);
    g_hdr_ip       = read_u16_le(buf, 0x14u);
    g_hdr_cs       = read_u16_le(buf, 0x16u);
    g_hdr_lfarlc   = read_u16_le(buf, 0x18u);
    g_hdr_ovno     = read_u16_le(buf, 0x1Au);
    if (g_hdr_magic != EXE2BIN_MZ_MAGIC) {
        g_last_error = EXE2BIN_ERR_BAD_MAGIC;
        return EXE2BIN_ERR_BAD_MAGIC;
    }
    g_last_error = EXE2BIN_OK;
    return EXE2BIN_OK;
}

WASM_EXPORT uint32_t exe2bin_encode_header(uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *buf = (uint8_t *)(uintptr_t)out_ptr;
    if (buf == 0) {
        g_last_error = EXE2BIN_ERR_NULL;
        return EXE2BIN_ERR_NULL;
    }
    if (out_cap < EXE2BIN_MZ_HEADER_SIZE) {
        g_last_error = EXE2BIN_ERR_OUT_TOO_SMALL;
        return EXE2BIN_ERR_OUT_TOO_SMALL;
    }
    write_u16_le(buf, 0x00u, g_hdr_magic);
    write_u16_le(buf, 0x02u, g_hdr_cblp);
    write_u16_le(buf, 0x04u, g_hdr_cp);
    write_u16_le(buf, 0x06u, g_hdr_crlc);
    write_u16_le(buf, 0x08u, g_hdr_cparhdr);
    write_u16_le(buf, 0x0Au, g_hdr_minalloc);
    write_u16_le(buf, 0x0Cu, g_hdr_maxalloc);
    write_u16_le(buf, 0x0Eu, g_hdr_ss);
    write_u16_le(buf, 0x10u, g_hdr_sp);
    write_u16_le(buf, 0x12u, g_hdr_csum);
    write_u16_le(buf, 0x14u, g_hdr_ip);
    write_u16_le(buf, 0x16u, g_hdr_cs);
    write_u16_le(buf, 0x18u, g_hdr_lfarlc);
    write_u16_le(buf, 0x1Au, g_hdr_ovno);
    g_last_error = EXE2BIN_OK;
    return EXE2BIN_OK;
}

/* ---- Header size & image payload size math (e2binit.asm EXELOAD) ---- */

/* Exact header size in bytes (e_cparhdr * 16). */
WASM_EXPORT uint32_t exe2bin_calc_header_size(uint32_t e_cparhdr) {
    uint32_t paras = e_cparhdr & 0xFFFFu;
    if (paras >= EXE2BIN_MAX_HDR_PARAS) {
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    return paras << 4;
}

/*
 * NT 5.1 EXE2BIN page-aligned header size in bytes.
 * Matches e2binit.asm EXELOAD:
 *   ADD AX, 31
 *   CMP AX, 1000H
 *   JAE TOOBIG
 *   AND AX, NOT 31
 *   SHL AX, 4
 */
WASM_EXPORT uint32_t exe2bin_calc_aligned_header_size(uint32_t e_cparhdr) {
    uint32_t ax = (e_cparhdr & 0xFFFFu) + (EXE2BIN_PARAS_PER_PAGE - 1u);
    if (ax >= EXE2BIN_MAX_HDR_PARAS) {
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    ax &= ~(EXE2BIN_PARAS_PER_PAGE - 1u);
    return ax << 4;
}

/*
 * Total MZ file size in bytes from e_cp (512-byte pages) and e_cblp
 * (bytes in last page; 0 means full 512-byte page).
 */
WASM_EXPORT uint32_t exe2bin_calc_total_size(uint32_t e_cp, uint32_t e_cblp) {
    uint32_t pages = e_cp & 0xFFFFu;
    uint32_t lastp = e_cblp & 0xFFFFu;
    if (pages == 0u) {
        return 0u;
    }
    if (lastp > EXE2BIN_PAGE_SIZE) {
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    if (lastp == 0u) {
        return pages << 9;
    }
    return ((pages - 1u) << 9) + lastp;
}

/*
 * Exact MZ code+data payload size in bytes excluding header paragraphs,
 * using the e2binit.asm EXELOAD / WHOLEP rules:
 *   - header_bytes = ((e_cparhdr + 31) & ~31) << 4  (< 64 KiB)
 *   - program_pages = e_cp - (header_bytes >> 9)   (< 0x80)
 *   - payload_bytes = program_pages * 512 - (e_cblp ? (512 - e_cblp) : 0)
 */
WASM_EXPORT uint32_t exe2bin_calc_image_size(
    uint32_t e_cp,
    uint32_t e_cblp,
    uint32_t e_cparhdr
) {
    uint32_t hdr_bytes = exe2bin_calc_aligned_header_size(e_cparhdr);
    uint32_t hdr_pages;
    uint32_t pages = e_cp & 0xFFFFu;
    uint32_t lastp = e_cblp & 0xFFFFu;
    uint32_t prog_pages;
    uint32_t size;

    if (hdr_bytes == EXE2BIN_ERR_INVALID_SIZE) {
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    if (lastp > EXE2BIN_PAGE_SIZE) {
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    hdr_pages = hdr_bytes >> 9;
    if (pages < hdr_pages) {
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    prog_pages = pages - hdr_pages;
    if (prog_pages >= EXE2BIN_MAX_PAYLOAD_PAGES) {
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    size = prog_pages << 9;
    if (lastp != 0u) {
        if (size < EXE2BIN_PAGE_SIZE) {
            return EXE2BIN_ERR_INVALID_SIZE;
        }
        size = (size - EXE2BIN_PAGE_SIZE) + lastp;
    }
    return size;
}

/* ---- Convertibility validation (e2binit.asm EXELOAD + ERRORNZ) ---- */

static uint32_t validate_decoded_convertibility(uint32_t input_len) {
    uint32_t hdr_bytes;
    uint32_t hdr_pages;
    uint32_t prog_pages;
    uint32_t payload_bytes;
    uint32_t reloc_end;
    uint32_t mode;

    g_last_mode           = EXE2BIN_MODE_NONE;
    g_last_hdr_bytes      = 0u;
    g_last_payload_bytes  = 0u;
    g_last_needs_fixup    = 0u;

    if (g_hdr_magic != EXE2BIN_MZ_MAGIC) {
        return EXE2BIN_ERR_BAD_MAGIC;
    }

    hdr_bytes = exe2bin_calc_aligned_header_size(g_hdr_cparhdr);
    if (hdr_bytes == EXE2BIN_ERR_INVALID_SIZE) {
        return EXE2BIN_ERR_HDR_TOO_BIG;
    }
    if (g_hdr_cblp > EXE2BIN_PAGE_SIZE) {
        return EXE2BIN_ERR_BAD_PAGES;
    }

    hdr_pages = hdr_bytes >> 9;
    if (g_hdr_cp < hdr_pages) {
        return EXE2BIN_ERR_BAD_PAGES;
    }
    prog_pages = g_hdr_cp - hdr_pages;
    if (prog_pages >= EXE2BIN_MAX_PAYLOAD_PAGES) {
        return EXE2BIN_ERR_TOO_BIG;
    }

    payload_bytes = prog_pages << 9;
    if (g_hdr_cblp != 0u) {
        if (payload_bytes < EXE2BIN_PAGE_SIZE) {
            return EXE2BIN_ERR_BAD_PAGES;
        }
        payload_bytes = (payload_bytes - EXE2BIN_PAGE_SIZE) + g_hdr_cblp;
    }

    /* e2binit.asm ERRORNZ: INITSS, INITSP, INITCS must all be zero. */
    if (g_hdr_ss != 0u || g_hdr_sp != 0u) {
        return EXE2BIN_ERR_NONZERO_SS_SP;
    }
    if (g_hdr_cs != 0u) {
        return EXE2BIN_ERR_NONZERO_CS;
    }

    /* e2binit.asm xj: INITIP must be 0000h (.BIN) or 0100h (.COM). */
    if (g_hdr_ip == 0u) {
        mode = EXE2BIN_MODE_BIN;
    } else if (g_hdr_ip == EXE2BIN_COM_ENTRY_IP) {
        mode = EXE2BIN_MODE_COM;
        if (g_hdr_crlc != 0u) {
            return EXE2BIN_ERR_COM_HAS_RELOC;
        }
        if (payload_bytes < EXE2BIN_COM_PREFIX_SIZE) {
            return EXE2BIN_ERR_COM_TOO_SHORT;
        }
    } else {
        return EXE2BIN_ERR_BAD_ENTRY_IP;
    }

    /* Verify relocation table fits inside header/file when relocs exist. */
    if (g_hdr_crlc > 0u) {
        uint32_t tbl_bytes = g_hdr_crlc << 2;
        if (g_hdr_lfarlc < EXE2BIN_RUNVAR_SIZE) {
            return EXE2BIN_ERR_BAD_RELOC_TBL;
        }
        reloc_end = g_hdr_lfarlc + tbl_bytes;
        if (reloc_end < g_hdr_lfarlc || reloc_end > input_len) {
            return EXE2BIN_ERR_BAD_RELOC_TBL;
        }
        g_last_needs_fixup = 1u;
    }

    /* Verify payload range fits inside provided input buffer. */
    if (hdr_bytes > input_len || payload_bytes > (input_len - hdr_bytes)) {
        return EXE2BIN_ERR_INPUT_SHORT;
    }

    g_last_mode          = mode;
    g_last_hdr_bytes     = hdr_bytes;
    g_last_payload_bytes = payload_bytes;
    return EXE2BIN_OK;
}

WASM_EXPORT uint32_t exe2bin_validate_header(uint32_t ptr, uint32_t len) {
    uint32_t rc = exe2bin_decode_header(ptr, len);
    if (rc != EXE2BIN_OK) {
        return rc;
    }
    if (exe2bin_calc_aligned_header_size(g_hdr_cparhdr) == EXE2BIN_ERR_INVALID_SIZE) {
        g_last_error = EXE2BIN_ERR_HDR_TOO_BIG;
        return EXE2BIN_ERR_HDR_TOO_BIG;
    }
    if (g_hdr_cblp > EXE2BIN_PAGE_SIZE) {
        g_last_error = EXE2BIN_ERR_BAD_PAGES;
        return EXE2BIN_ERR_BAD_PAGES;
    }
    g_last_error = EXE2BIN_OK;
    return EXE2BIN_OK;
}

WASM_EXPORT uint32_t exe2bin_check_convertible(uint32_t ptr, uint32_t len) {
    uint32_t rc = exe2bin_decode_header(ptr, len);
    if (rc != EXE2BIN_OK) {
        return rc;
    }
    rc = validate_decoded_convertibility(len);
    g_last_error = rc;
    return rc;
}

/* ---- Hex fixup segment parser (e2binit.asm GETSEG / DIGLP) ---- */

WASM_EXPORT uint32_t exe2bin_parse_hex_seg(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;
    uint32_t val = 0u;
    uint32_t digits = 0u;

    if (s == 0 || len == 0u) {
        g_last_error = EXE2BIN_ERR_BAD_HEX;
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    for (i = 0u; i < len; i++) {
        uint32_t c = (uint32_t)s[i];
        uint32_t d;
        if (c == 0x0Du || c == 0x0Au || c == 0u) {
            break;
        }
        if (c >= '0' && c <= '9') {
            d = c - '0';
        } else if (c >= 'A' && c <= 'F') {
            d = (c - 'A') + 10u;
        } else if (c >= 'a' && c <= 'f') {
            d = (c - 'a') + 10u;
        } else {
            g_last_error = EXE2BIN_ERR_BAD_HEX;
            return EXE2BIN_ERR_INVALID_SIZE;
        }
        val = ((val << 4) | d) & 0xFFFFu;
        digits++;
    }
    if (digits == 0u) {
        g_last_error = EXE2BIN_ERR_BAD_HEX;
        return EXE2BIN_ERR_INVALID_SIZE;
    }
    g_last_error = EXE2BIN_OK;
    return val;
}

/* ---- 16-bit segment relocation patcher (e2binit.asm HAVEXE / RELOC) ---- */

WASM_EXPORT uint32_t exe2bin_relocate_image(
    uint32_t img_ptr,
    uint32_t img_len,
    uint32_t reloc_ptr,
    uint32_t reloc_count,
    uint32_t base_segment
) {
    uint8_t *img = (uint8_t *)(uintptr_t)img_ptr;
    const uint8_t *relocs = (const uint8_t *)(uintptr_t)reloc_ptr;
    uint32_t seg_fixup = base_segment & 0xFFFFu;
    uint32_t i;

    g_last_relocs_applied = 0u;
    if (reloc_count == 0u) {
        g_last_error = EXE2BIN_OK;
        return EXE2BIN_OK;
    }
    if (img == 0 || relocs == 0) {
        g_last_error = EXE2BIN_ERR_NULL;
        return EXE2BIN_ERR_NULL;
    }
    for (i = 0u; i < reloc_count; i++) {
        uint32_t ent_off = i << 2;
        uint32_t rel_off = read_u16_le(relocs, ent_off);
        uint32_t rel_seg = read_u16_le(relocs, ent_off + 2u);
        uint32_t linear  = (rel_seg << 4) + rel_off;
        uint32_t patched;

        /* Guard against overflow and out-of-bounds 16-bit word write. */
        if (linear < (rel_seg << 4) || linear >= img_len || (img_len - linear) < 2u) {
            g_last_error = EXE2BIN_ERR_RELOC_OOB;
            return EXE2BIN_ERR_RELOC_OOB;
        }
        patched = (read_u16_le(img, linear) + seg_fixup) & 0xFFFFu;
        write_u16_le(img, linear, patched);
        g_last_relocs_applied++;
    }
    g_last_error = EXE2BIN_OK;
    return EXE2BIN_OK;
}

/* ---- In-memory MZ-to-BIN/COM converter ---- */

WASM_EXPORT uint32_t exe2bin_convert(
    uint32_t in_ptr,
    uint32_t in_len,
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t base_segment
) {
    const uint8_t *in_buf = (const uint8_t *)(uintptr_t)in_ptr;
    uint8_t *out_buf = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t rc;
    uint32_t src_off;
    uint32_t out_len;

    g_last_output_bytes   = 0u;
    g_last_relocs_applied = 0u;

    if (in_buf == 0 || out_buf == 0) {
        g_last_error = EXE2BIN_ERR_NULL;
        return EXE2BIN_ERR_NULL;
    }

    rc = exe2bin_decode_header(in_ptr, in_len);
    if (rc != EXE2BIN_OK) {
        return rc;
    }

    rc = validate_decoded_convertibility(in_len);
    if (rc != EXE2BIN_OK) {
        g_last_error = rc;
        return rc;
    }

    if (g_last_mode == EXE2BIN_MODE_COM) {
        src_off = g_last_hdr_bytes + EXE2BIN_COM_PREFIX_SIZE;
        out_len = g_last_payload_bytes - EXE2BIN_COM_PREFIX_SIZE;
    } else {
        src_off = g_last_hdr_bytes;
        out_len = g_last_payload_bytes;
    }

    if (out_len > out_cap) {
        g_last_error = EXE2BIN_ERR_OUT_TOO_SMALL;
        return EXE2BIN_ERR_OUT_TOO_SMALL;
    }

    copy_bytes(out_buf, in_buf + src_off, out_len);

    if (g_last_mode == EXE2BIN_MODE_BIN && g_hdr_crlc > 0u) {
        rc = exe2bin_relocate_image(
            out_ptr,
            out_len,
            in_ptr + g_hdr_lfarlc,
            g_hdr_crlc,
            base_segment
        );
        if (rc != EXE2BIN_OK) {
            return rc;
        }
    }

    g_last_output_bytes = out_len;
    g_last_error        = EXE2BIN_OK;
    return EXE2BIN_OK;
}

/* Convenience wrapper operating directly on the static input/output buffers. */
WASM_EXPORT uint32_t exe2bin_convert_static(uint32_t in_len, uint32_t base_segment) {
    if (in_len > EXE2BIN_INPUT_BUF_CAP) {
        g_last_error = EXE2BIN_ERR_TOO_BIG;
        return EXE2BIN_ERR_TOO_BIG;
    }
    return exe2bin_convert(
        (uint32_t)(uintptr_t)g_input_buf,
        in_len,
        (uint32_t)(uintptr_t)g_output_buf,
        EXE2BIN_OUTPUT_BUF_CAP,
        base_segment
    );
}
