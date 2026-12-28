/*
 * NT 5.1 (Windows XP SP1) WOW16 WINOLDAP core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/winoldap/winoldap.c:
 *       WinMain(hInstance, hPrevInstance, lpszCmdLine, nCmdShow)
 *       invoking WowLoadModule(NULL, NULL, lpszCmdLine)
 *   - base/mvdm/wow16/winoldap/winoldap.rc & winoldap.rcv:
 *       WINOLDAP / WINOLDAP.MOD ("Windows NT Non-Win16 application shell")
 *   - base/mvdm/inc/pif.h:
 *       PIFSIZE (367), PIFNAMESIZE (30), PIFSTARTLOCSIZE (63),
 *       PIFDEFPATHSIZE (64), PIFPARAMSSIZE (64), PIFSHPROGSIZE (64),
 *       PIFSHDATASIZE (64), PIFEXTSIGSIZE (16), LASTHEADERPTR (0xFFFF),
 *       STDHDRSIG ("MICROSOFT PIFEX"), W386HDRSIG ("WINDOWS 386 3.0"),
 *       W286HDRSIG30 ("WINDOWS 286 3.0"), WNTHDRSIG31 ("WINDOWS NT  3.1"),
 *       PIFOLD286STR (369B), PIFEXTHEADER (22B), PIFNEWSTRUCT (391B),
 *       PIF386EXT (104B), PIF286EXT30 (6B),
 *       fEnableClose..fVMLocked, MEMMASK..COM1MASK, SWAPMASK..KEYMASK
 *
 * Note on NT 5.1 WINOLDAP architecture:
 *   In NT 5.1 WOW16, winoldap.mod is a thin stub that forwards lpszCmdLine
 *   to WowLoadModule, while NTVDM hosts the console window, PIF parsing,
 *   title management, and clipboard paste behavior defined in base/mvdm/inc/pif.h.
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static scratch buffer (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- PIF layout constants (base/mvdm/inc/pif.h) ---- */

#define PIF_NAME_SIZE          30u
#define PIF_STARTLOC_SIZE      63u
#define PIF_DEFPATH_SIZE       64u
#define PIF_PARAMS_SIZE        64u
#define PIF_SHPROG_SIZE        64u
#define PIF_SHDATA_SIZE        64u
#define PIF_EXTSIG_SIZE        16u

#define PIF_BODY_SIZE          367u  /* PIFSIZE: bytes [2..368] included in checksum */
#define PIF_BASE_SIZE          369u  /* sizeof(PIFOLD286STR) */
#define PIF_EXTHDR_SIZE        22u   /* sizeof(PIFEXTHEADER) */
#define PIF_NEW_SIZE           391u  /* sizeof(PIFNEWSTRUCT) */
#define PIF_386EXT_SIZE        104u  /* sizeof(PIF386EXT) */
#define PIF_286EXT30_SIZE      6u    /* sizeof(PIF286EXT30) */
#define PIF_STD_545_SIZE       545u  /* BASE + STDHDR + W386HDR + W386EXT + W286HDR + W286EXT */
#define PIF_MAX_FILE_SIZE      1024u /* PIFEDITMAXPIF */

#define PIF_LAST_HEADER_PTR    0xFFFFu

/* PIFOLD286STR byte offsets */
#define PIF_OFF_UNKNOWN        0u
#define PIF_OFF_CHECKSUM       1u
#define PIF_OFF_NAME           2u
#define PIF_OFF_MAXMEM         32u
#define PIF_OFF_MINMEM         34u
#define PIF_OFF_STARTFILE      36u
#define PIF_OFF_MSFLAGS        99u
#define PIF_OFF_RESERVED       100u
#define PIF_OFF_DEFPATH        101u
#define PIF_OFF_PARAMS         165u
#define PIF_OFF_SCREEN         229u
#define PIF_OFF_CPAGES         230u
#define PIF_OFF_LOWVEC         231u
#define PIF_OFF_HIGHVEC        232u
#define PIF_OFF_ROWS           233u
#define PIF_OFF_COLS           234u
#define PIF_OFF_ROWOFF         235u
#define PIF_OFF_COLOFF         236u
#define PIF_OFF_SYSMEM         237u
#define PIF_OFF_SHPROG         239u
#define PIF_OFF_SHDATA         303u
#define PIF_OFF_BEHAVIOR       367u
#define PIF_OFF_SYSFLAGS       368u
#define PIF_OFF_STDEXT         369u

/* PIF386EXT internal offsets */
#define PIF386_OFF_MAXMEM      0u
#define PIF386_OFF_MINMEM      2u
#define PIF386_OFF_FPRIO       4u
#define PIF386_OFF_BPRIO       6u
#define PIF386_OFF_MAXEMMK     8u
#define PIF386_OFF_MINEMMK     10u
#define PIF386_OFF_MAXXMSK     12u
#define PIF386_OFF_MINXMSK     14u
#define PIF386_OFF_FLAGS       16u
#define PIF386_OFF_FLAGS2      20u
#define PIF386_OFF_PARAMS      40u

/* Bits of PfW386Flags (base/mvdm/inc/pif.h) */
#define PIF_F_ENABLE_CLOSE     0x00000001u /* fEnableClose */
#define PIF_F_BACKGROUND       0x00000002u /* fBackground */
#define PIF_F_EXCLUSIVE        0x00000004u /* fExclusive */
#define PIF_F_FULLSCREEN       0x00000008u /* fFullScreen */
#define PIF_F_POLLING_DETECT   0x00001000u /* fPollingDetect */
#define PIF_F_INT16_PASTE      0x00020000u /* fINT16Paste */

/* Bits of PfW386Flags2 (base/mvdm/inc/pif.h) */
#define PIF_F2_VID_TXT_EMULATE 0x00000001u /* fVidTxtEmulate */
#define PIF_F2_VID_TEXT_MD     0x00000010u /* fVidTextMd */

/* Microsoft PIF MSflags (base/mvdm/inc/pif.h) */
#define PIF_MS_MEMMASK         0x01u
#define PIF_MS_GRAPHMASK       0x02u
#define PIF_MS_PSMASK          0x04u
#define PIF_MS_SGMASK          0x08u
#define PIF_MS_EXITMASK        0x10u
#define PIF_MS_COM2MASK        0x40u
#define PIF_MS_COM1MASK        0x80u

/* PIF validation return codes */
#define PIF_OK                 0u
#define PIF_ERR_BAD_SIZE       1u
#define PIF_ERR_BAD_CHECKSUM   2u
#define PIF_ERR_BAD_EXT_CHAIN  3u

/* DOS PSP command-line tail limit (offset 0x80: 1 len + <=126 chars + 0x0D) */
#define DOS_CMD_TAIL_MAX       126u

/* Window state flags */
#define WINOLDAP_STATE_FULLSCREEN     0x0001u
#define WINOLDAP_STATE_ACTIVE         0x0002u
#define WINOLDAP_STATE_SUSPENDED      0x0004u
#define WINOLDAP_STATE_TERMINATED     0x0008u
#define WINOLDAP_STATE_MARK_MODE      0x0010u
#define WINOLDAP_STATE_COPY_MODE      0x0020u
#define WINOLDAP_STATE_PASTE_MODE     0x0040u
#define WINOLDAP_STATE_BACKGROUND     0x0080u
#define WINOLDAP_STATE_EXCLUSIVE      0x0100u
#define WINOLDAP_STATE_CLOSE_ON_EXIT  0x0200u

/* Clipboard paste filter flags */
#define WINOLDAP_PASTE_ASCII_ONLY     0x01u
#define WINOLDAP_PASTE_KEEP_TAB       0x02u
#define WINOLDAP_PASTE_NORMALIZE_CRLF 0x04u
#define WINOLDAP_PASTE_DOS_CR_ONLY    0x08u
#define WINOLDAP_PASTE_DROP_INVALID   0x10u

/* Static scratch buffer for JS callers (keeps wasm32 stack tiny) */
#define WINOLDAP_SCRATCH_SIZE  16384u
static uint8_t g_scratch[WINOLDAP_SCRATCH_SIZE];

/* ---- Static byte helpers (avoid clang libc builtins) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void fill_bytes(uint8_t *dst, uint8_t val, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = val;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint32_t)p[0] | ((uint32_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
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

static uint32_t sig_eq(const uint8_t *p, const char *sig15) {
    uint32_t i;
    for (i = 0u; i < 15u; i++) {
        if (p[i] != (uint8_t)sig15[i]) {
            return 0u;
        }
    }
    return (p[15] == 0u) ? 1u : 0u;
}

static void write_ext_header(uint8_t *dst, const char *sig15,
                             uint32_t next_off, uint32_t file_off,
                             uint32_t ext_size) {
    uint32_t i;
    for (i = 0u; i < 15u; i++) {
        dst[i] = (uint8_t)sig15[i];
    }
    dst[15] = 0u;
    write_u16_le(dst + 16u, next_off);
    write_u16_le(dst + 18u, file_off);
    write_u16_le(dst + 20u, ext_size);
}

static uint32_t is_space_byte(uint8_t c) {
    return (c == 0x20u || c == 0x09u) ? 1u : 0u;
}

static uint32_t copy_trimmed_field(const uint8_t *src, uint32_t field_len,
                                   uint8_t *out, uint32_t out_len) {
    uint32_t end = 0u;
    uint32_t i;
    uint32_t copy_len;

    if (!out || out_len == 0u) {
        return 0u;
    }

    /* Stop at first NUL byte */
    for (i = 0u; i < field_len; i++) {
        if (src[i] == 0u) {
            break;
        }
        end = i + 1u;
    }
    /* Trim trailing spaces/tabs (Windows PIF name field is space-padded) */
    while (end > 0u && is_space_byte(src[end - 1u])) {
        end--;
    }

    copy_len = end;
    if (copy_len >= out_len) {
        copy_len = out_len - 1u;
    }
    for (i = 0u; i < copy_len; i++) {
        out[i] = src[i];
    }
    out[copy_len] = 0u;
    return copy_len;
}

/* Locate PIF386EXT payload offset in extension header chain, or 0 if absent */
static uint32_t find_w386_ext(const uint8_t *buf, uint32_t len) {
    uint32_t off;
    uint32_t steps;

    if (!buf || len < PIF_NEW_SIZE) {
        return 0u;
    }
    if (!sig_eq(buf + PIF_OFF_STDEXT, "MICROSOFT PIFEX")) {
        return 0u;
    }

    off = read_u16_le(buf + PIF_OFF_STDEXT + 16u);
    for (steps = 0u; steps < 16u; steps++) {
        uint32_t file_off;
        uint32_t ext_size;
        uint32_t next_off;

        if (off == PIF_LAST_HEADER_PTR || off == 0u) {
            return 0u;
        }
        if (off + PIF_EXTHDR_SIZE > len) {
            return 0u;
        }
        file_off = read_u16_le(buf + off + 18u);
        ext_size = read_u16_le(buf + off + 20u);
        next_off = read_u16_le(buf + off + 16u);
        if (sig_eq(buf + off, "WINDOWS 386 3.0")) {
            if (ext_size >= PIF_386EXT_SIZE && file_off + PIF_386EXT_SIZE <= len) {
                return file_off;
            }
            return 0u;
        }
        if (next_off == off) {
            return 0u;
        }
        off = next_off;
    }
    return 0u;
}

static uint32_t append_cstr(uint8_t *out, uint32_t pos, uint32_t max_len,
                            const char *s) {
    uint32_t i = 0u;
    while (s[i] != 0 && pos < max_len) {
        out[pos++] = (uint8_t)s[i++];
    }
    return pos;
}

/* ---- Exported scratch & size helpers ---- */

WASM_EXPORT uint8_t *winoldap_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t winoldap_scratch_size(void) {
    return WINOLDAP_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t winoldap_pif_base_size(void) {
    return PIF_BASE_SIZE;
}

WASM_EXPORT uint32_t winoldap_pif_std_size(void) {
    return PIF_STD_545_SIZE;
}

/* ---- PIF checksum / validate / encode / decode ---- */

/* Sum bytes [2..368] (PIFSIZE = 367 bytes) modulo 256 per PIF specification */
WASM_EXPORT uint32_t winoldap_pif_checksum(const uint8_t *buf, uint32_t len) {
    uint32_t sum = 0u;
    uint32_t i;
    if (!buf || len < PIF_BASE_SIZE) {
        return 0u;
    }
    for (i = 2u; i < PIF_BASE_SIZE; i++) {
        sum += buf[i];
    }
    return sum & 0xFFu;
}

WASM_EXPORT uint32_t winoldap_pif_validate(const uint8_t *buf, uint32_t len) {
    uint32_t expected;
    if (!buf || len < PIF_BASE_SIZE) {
        return PIF_ERR_BAD_SIZE;
    }
    expected = winoldap_pif_checksum(buf, len);
    if (buf[PIF_OFF_CHECKSUM] != (uint8_t)expected) {
        return PIF_ERR_BAD_CHECKSUM;
    }

    if (len >= PIF_NEW_SIZE) {
        uint32_t off;
        uint32_t steps;
        if (!sig_eq(buf + PIF_OFF_STDEXT, "MICROSOFT PIFEX")) {
            return PIF_ERR_BAD_EXT_CHAIN;
        }
        off = read_u16_le(buf + PIF_OFF_STDEXT + 16u);
        for (steps = 0u; steps < 16u; steps++) {
            uint32_t file_off;
            uint32_t ext_size;
            uint32_t next_off;
            if (off == PIF_LAST_HEADER_PTR) {
                break;
            }
            if (off < PIF_NEW_SIZE || off + PIF_EXTHDR_SIZE > len) {
                return PIF_ERR_BAD_EXT_CHAIN;
            }
            next_off = read_u16_le(buf + off + 16u);
            file_off = read_u16_le(buf + off + 18u);
            ext_size = read_u16_le(buf + off + 20u);
            if (file_off + ext_size > len) {
                return PIF_ERR_BAD_EXT_CHAIN;
            }
            if (next_off == off) {
                return PIF_ERR_BAD_EXT_CHAIN;
            }
            off = next_off;
        }
    }
    return PIF_OK;
}

WASM_EXPORT uint32_t winoldap_pif_encode_545(
    uint8_t *out, uint32_t out_len,
    const uint8_t *name, uint32_t name_len,
    uint32_t max_mem_kb, uint32_t min_mem_kb,
    const uint8_t *startfile, uint32_t startfile_len,
    uint32_t w386_flags,
    const uint8_t *defpath, uint32_t defpath_len,
    const uint8_t *params, uint32_t params_len,
    uint8_t rows, uint8_t cols
) {
    uint32_t msflags = 0u;
    uint32_t n;
    uint32_t use_rows;
    uint32_t use_cols;
    uint32_t w386_hdr_off = PIF_NEW_SIZE;                 /* 391 */
    uint32_t w386_dat_off = w386_hdr_off + PIF_EXTHDR_SIZE; /* 413 */
    uint32_t w286_hdr_off = w386_dat_off + PIF_386EXT_SIZE; /* 517 */
    uint32_t w286_dat_off = w286_hdr_off + PIF_EXTHDR_SIZE; /* 539 */

    if (!out || out_len < PIF_STD_545_SIZE) {
        return 0u;
    }

    zero_bytes(out, PIF_STD_545_SIZE);

    /* PIFOLD286STR (0..368) */
    out[PIF_OFF_UNKNOWN] = 0u;
    /* name[30] is space-padded ASCII per Windows PIF convention */
    fill_bytes(out + PIF_OFF_NAME, 0x20u, PIF_NAME_SIZE);
    if (name && name_len > 0u) {
        n = (name_len > PIF_NAME_SIZE) ? PIF_NAME_SIZE : name_len;
        copy_bytes(out + PIF_OFF_NAME, name, n);
    }

    write_u16_le(out + PIF_OFF_MAXMEM, max_mem_kb & 0xFFFFu);
    write_u16_le(out + PIF_OFF_MINMEM, min_mem_kb & 0xFFFFu);

    if (startfile && startfile_len > 0u) {
        n = (startfile_len >= PIF_STARTLOC_SIZE) ? (PIF_STARTLOC_SIZE - 1u) : startfile_len;
        copy_bytes(out + PIF_OFF_STARTFILE, startfile, n);
    }

    if (w386_flags & PIF_F_ENABLE_CLOSE) {
        msflags |= PIF_MS_EXITMASK;
    }
    if (w386_flags & PIF_F_EXCLUSIVE) {
        msflags |= PIF_MS_SGMASK;
    }
    out[PIF_OFF_MSFLAGS] = (uint8_t)msflags;

    if (defpath && defpath_len > 0u) {
        n = (defpath_len >= PIF_DEFPATH_SIZE) ? (PIF_DEFPATH_SIZE - 1u) : defpath_len;
        copy_bytes(out + PIF_OFF_DEFPATH, defpath, n);
    }

    if (params && params_len > 0u) {
        n = (params_len >= PIF_PARAMS_SIZE) ? (PIF_PARAMS_SIZE - 1u) : params_len;
        copy_bytes(out + PIF_OFF_PARAMS, params, n);
    }

    use_rows = (rows == 0u) ? 25u : (uint32_t)rows;
    use_cols = (cols == 0u) ? 80u : (uint32_t)cols;

    out[PIF_OFF_SCREEN] = 0x7Fu;
    out[PIF_OFF_CPAGES] = 1u;
    out[PIF_OFF_ROWS]   = (uint8_t)use_rows;
    out[PIF_OFF_COLS]   = (uint8_t)use_cols;
    write_u16_le(out + PIF_OFF_SYSMEM, 640u);

    /* Compute and store base header checksum at offset 1 */
    out[PIF_OFF_CHECKSUM] = (uint8_t)winoldap_pif_checksum(out, PIF_BASE_SIZE);

    /* Standard extension header (369..390) */
    write_ext_header(out + PIF_OFF_STDEXT, "MICROSOFT PIFEX",
                     w386_hdr_off, 0u, PIF_BASE_SIZE);

    /* Windows 386 3.0 extension header (391..412) */
    write_ext_header(out + w386_hdr_off, "WINDOWS 386 3.0",
                     w286_hdr_off, w386_dat_off, PIF_386EXT_SIZE);

    /* PIF386EXT payload (413..516) */
    write_u16_le(out + w386_dat_off + PIF386_OFF_MAXMEM, max_mem_kb & 0xFFFFu);
    write_u16_le(out + w386_dat_off + PIF386_OFF_MINMEM, min_mem_kb & 0xFFFFu);
    write_u16_le(out + w386_dat_off + PIF386_OFF_FPRIO, 100u);
    write_u16_le(out + w386_dat_off + PIF386_OFF_BPRIO, 50u);
    write_u16_le(out + w386_dat_off + PIF386_OFF_MAXEMMK, 0xFFFFu);
    write_u16_le(out + w386_dat_off + PIF386_OFF_MINEMMK, 0u);
    write_u16_le(out + w386_dat_off + PIF386_OFF_MAXXMSK, 0xFFFFu);
    write_u16_le(out + w386_dat_off + PIF386_OFF_MINXMSK, 0u);
    write_u32_le(out + w386_dat_off + PIF386_OFF_FLAGS, w386_flags);
    write_u32_le(out + w386_dat_off + PIF386_OFF_FLAGS2,
                 PIF_F2_VID_TXT_EMULATE | PIF_F2_VID_TEXT_MD);
    if (params && params_len > 0u) {
        n = (params_len >= PIF_PARAMS_SIZE) ? (PIF_PARAMS_SIZE - 1u) : params_len;
        copy_bytes(out + w386_dat_off + PIF386_OFF_PARAMS, params, n);
    }

    /* Windows 286 3.0 extension header (517..538) */
    write_ext_header(out + w286_hdr_off, "WINDOWS 286 3.0",
                     PIF_LAST_HEADER_PTR, w286_dat_off, PIF_286EXT30_SIZE);

    /* PIF286EXT30 payload (539..544) stays zeroed */
    return PIF_STD_545_SIZE;
}

WASM_EXPORT uint32_t winoldap_pif_decode_field(
    const uint8_t *buf, uint32_t len, uint32_t field_id,
    uint8_t *out, uint32_t out_len
) {
    uint32_t w386_off;
    if (!buf || len < PIF_BASE_SIZE || !out || out_len == 0u) {
        return 0u;
    }

    switch (field_id) {
        case 0u:
            return copy_trimmed_field(buf + PIF_OFF_NAME, PIF_NAME_SIZE, out, out_len);
        case 1u:
            return copy_trimmed_field(buf + PIF_OFF_STARTFILE, PIF_STARTLOC_SIZE, out, out_len);
        case 2u:
            return copy_trimmed_field(buf + PIF_OFF_DEFPATH, PIF_DEFPATH_SIZE, out, out_len);
        case 3u:
            w386_off = find_w386_ext(buf, len);
            if (w386_off != 0u && buf[w386_off + PIF386_OFF_PARAMS] != 0u) {
                return copy_trimmed_field(buf + w386_off + PIF386_OFF_PARAMS,
                                          PIF_PARAMS_SIZE, out, out_len);
            }
            return copy_trimmed_field(buf + PIF_OFF_PARAMS, PIF_PARAMS_SIZE, out, out_len);
        case 4u:
            return copy_trimmed_field(buf + PIF_OFF_SHPROG, PIF_SHPROG_SIZE, out, out_len);
        case 5u:
            return copy_trimmed_field(buf + PIF_OFF_SHDATA, PIF_SHDATA_SIZE, out, out_len);
        default:
            out[0] = 0u;
            return 0u;
    }
}

WASM_EXPORT uint32_t winoldap_pif_get_u32(
    const uint8_t *buf, uint32_t len, uint32_t field_id
) {
    uint32_t w386_off;
    if (!buf || len < PIF_BASE_SIZE) {
        return 0u;
    }

    w386_off = find_w386_ext(buf, len);
    switch (field_id) {
        case 0u: return (uint32_t)read_u16_le(buf + PIF_OFF_MAXMEM);
        case 1u: return (uint32_t)read_u16_le(buf + PIF_OFF_MINMEM);
        case 2u: return (uint32_t)buf[PIF_OFF_MSFLAGS];
        case 3u: return (uint32_t)buf[PIF_OFF_ROWS];
        case 4u: return (uint32_t)buf[PIF_OFF_COLS];
        case 5u: return (uint32_t)read_u16_le(buf + PIF_OFF_SYSMEM);
        case 6u: return (uint32_t)buf[PIF_OFF_BEHAVIOR];
        case 7u: return (uint32_t)buf[PIF_OFF_SYSFLAGS];
        case 8u:
            if (w386_off != 0u) {
                return read_u32_le(buf + w386_off + PIF386_OFF_FLAGS);
            }
            return (buf[PIF_OFF_MSFLAGS] & PIF_MS_EXITMASK) ? PIF_F_ENABLE_CLOSE : 0u;
        case 9u:
            return (w386_off != 0u) ? read_u32_le(buf + w386_off + PIF386_OFF_FLAGS2) : 0u;
        case 10u:
            return (w386_off != 0u) ? (uint32_t)read_u16_le(buf + w386_off + PIF386_OFF_FPRIO) : 100u;
        case 11u:
            return (w386_off != 0u) ? (uint32_t)read_u16_le(buf + w386_off + PIF386_OFF_BPRIO) : 50u;
        case 12u:
            return (w386_off != 0u) ? 1u : 0u;
        case 13u:
            return (uint32_t)buf[PIF_OFF_CHECKSUM];
        case 14u:
            return winoldap_pif_checksum(buf, len);
        case 15u:
            return (uint32_t)buf[PIF_OFF_SCREEN];
        case 16u:
            return (uint32_t)buf[PIF_OFF_CPAGES];
        default:
            return 0u;
    }
}

/* ---- DOS command-line tail formatter & path/arg splitter ---- */

/*
 * Format DOS PSP 0x80 command-line tail:
 *   byte 0       = length (<= 126)
 *   bytes 1..len = argument bytes (stops at NUL/CR/LF)
 *   byte 1+len   = 0x0D (CR terminator)
 */
WASM_EXPORT uint32_t winoldap_format_cmd_tail(
    const uint8_t *args, uint32_t args_len,
    uint8_t *out, uint32_t out_len
) {
    uint32_t max_copy;
    uint32_t i;
    uint32_t written = 0u;

    if (!out || out_len < 2u) {
        return 0u;
    }

    max_copy = DOS_CMD_TAIL_MAX;
    if (out_len - 2u < max_copy) {
        max_copy = out_len - 2u;
    }
    if (args && args_len > 0u) {
        for (i = 0u; i < args_len && written < max_copy; i++) {
            uint8_t c = args[i];
            if (c == 0u || c == 0x0Du || c == 0x0Au) {
                break;
            }
            out[1u + written] = c;
            written++;
        }
    }

    out[0] = (uint8_t)written;
    out[1u + written] = 0x0Du;
    return written + 2u;
}

/* Split command line into executable path (handles double quotes) and args */
WASM_EXPORT uint32_t winoldap_split_cmd_line(
    const uint8_t *cmdline, uint32_t cmdline_len,
    uint8_t *exe_out, uint32_t exe_cap,
    uint8_t *args_out, uint32_t args_cap,
    uint32_t *args_len_out
) {
    uint32_t pos = 0u;
    uint32_t exe_start;
    uint32_t exe_end;
    uint32_t exe_len;
    uint32_t args_start;
    uint32_t args_end;
    uint32_t args_len = 0u;
    uint32_t i;

    if (exe_out && exe_cap > 0u) {
        exe_out[0] = 0u;
    }
    if (args_out && args_cap > 0u) {
        args_out[0] = 0u;
    }
    if (args_len_out) {
        *args_len_out = 0u;
    }
    if (!cmdline || cmdline_len == 0u) {
        return 0u;
    }

    /* Skip leading whitespace */
    while (pos < cmdline_len && is_space_byte(cmdline[pos])) {
        pos++;
    }

    if (pos < cmdline_len && cmdline[pos] == (uint8_t)'"') {
        pos++;
        exe_start = pos;
        while (pos < cmdline_len && cmdline[pos] != (uint8_t)'"' && cmdline[pos] != 0u) {
            pos++;
        }
        exe_end = pos;
        if (pos < cmdline_len && cmdline[pos] == (uint8_t)'"') {
            pos++;
        }
    } else {
        exe_start = pos;
        while (pos < cmdline_len && !is_space_byte(cmdline[pos]) &&
               cmdline[pos] != 0u && cmdline[pos] != 0x0Du && cmdline[pos] != 0x0Au) {
            pos++;
        }
        exe_end = pos;
    }

    exe_len = exe_end - exe_start;
    if (exe_out && exe_cap > 0u) {
        uint32_t n = (exe_len >= exe_cap) ? (exe_cap - 1u) : exe_len;
        for (i = 0u; i < n; i++) {
            exe_out[i] = cmdline[exe_start + i];
        }
        exe_out[n] = 0u;
        exe_len = n;
    }

    /* Skip whitespace before args */
    while (pos < cmdline_len && is_space_byte(cmdline[pos])) {
        pos++;
    }
    args_start = pos;
    args_end = args_start;
    while (pos < cmdline_len && cmdline[pos] != 0u &&
           cmdline[pos] != 0x0Du && cmdline[pos] != 0x0Au) {
        pos++;
        args_end = pos;
    }
    while (args_end > args_start && is_space_byte(cmdline[args_end - 1u])) {
        args_end--;
    }

    args_len = args_end - args_start;
    if (args_out && args_cap > 0u) {
        uint32_t n = (args_len >= args_cap) ? (args_cap - 1u) : args_len;
        for (i = 0u; i < n; i++) {
            args_out[i] = cmdline[args_start + i];
        }
        args_out[n] = 0u;
        args_len = n;
    }
    if (args_len_out) {
        *args_len_out = args_len;
    }

    return exe_len;
}

/* ---- Window title normalization & state flags ---- */

WASM_EXPORT uint32_t winoldap_state_transition(uint32_t state_flags, uint32_t event_id) {
    uint32_t s = state_flags;
    switch (event_id) {
        case 0u: /* toggle fullscreen */
            if ((s & WINOLDAP_STATE_TERMINATED) == 0u) {
                s ^= WINOLDAP_STATE_FULLSCREEN;
            }
            break;
        case 1u: /* activate */
            if ((s & WINOLDAP_STATE_TERMINATED) == 0u) {
                s |= WINOLDAP_STATE_ACTIVE;
            }
            break;
        case 2u: /* deactivate */
            s &= ~WINOLDAP_STATE_ACTIVE;
            break;
        case 3u: /* suspend */
            if ((s & WINOLDAP_STATE_TERMINATED) == 0u) {
                s |= WINOLDAP_STATE_SUSPENDED;
            }
            break;
        case 4u: /* resume */
            s &= ~WINOLDAP_STATE_SUSPENDED;
            break;
        case 5u: /* terminate */
            s |= WINOLDAP_STATE_TERMINATED;
            s &= ~(WINOLDAP_STATE_ACTIVE | WINOLDAP_STATE_SUSPENDED |
                   WINOLDAP_STATE_MARK_MODE | WINOLDAP_STATE_COPY_MODE |
                   WINOLDAP_STATE_PASTE_MODE);
            break;
        case 6u: /* enter mark mode */
            if ((s & WINOLDAP_STATE_TERMINATED) == 0u) {
                s &= ~(WINOLDAP_STATE_COPY_MODE | WINOLDAP_STATE_PASTE_MODE);
                s |= WINOLDAP_STATE_MARK_MODE;
            }
            break;
        case 7u: /* enter copy/select mode */
            if ((s & WINOLDAP_STATE_TERMINATED) == 0u) {
                s &= ~(WINOLDAP_STATE_MARK_MODE | WINOLDAP_STATE_PASTE_MODE);
                s |= WINOLDAP_STATE_COPY_MODE;
            }
            break;
        case 8u: /* enter paste mode */
            if ((s & WINOLDAP_STATE_TERMINATED) == 0u) {
                s &= ~(WINOLDAP_STATE_MARK_MODE | WINOLDAP_STATE_COPY_MODE);
                s |= WINOLDAP_STATE_PASTE_MODE;
            }
            break;
        case 9u: /* exit edit modes */
            s &= ~(WINOLDAP_STATE_MARK_MODE | WINOLDAP_STATE_COPY_MODE |
                   WINOLDAP_STATE_PASTE_MODE);
            break;
        case 10u: { /* initialize state from PfW386Flags passed in state_flags */
            uint32_t init = WINOLDAP_STATE_ACTIVE;
            if (state_flags & PIF_F_FULLSCREEN) {
                init |= WINOLDAP_STATE_FULLSCREEN;
            }
            if (state_flags & PIF_F_BACKGROUND) {
                init |= WINOLDAP_STATE_BACKGROUND;
            }
            if (state_flags & PIF_F_EXCLUSIVE) {
                init |= WINOLDAP_STATE_EXCLUSIVE;
            }
            if (state_flags & PIF_F_ENABLE_CLOSE) {
                init |= WINOLDAP_STATE_CLOSE_ON_EXIT;
            }
            s = init;
            break;
        }
        default:
            break;
    }
    return s;
}

WASM_EXPORT uint32_t winoldap_normalize_title(
    const uint8_t *raw, uint32_t raw_len,
    uint32_t state_flags,
    uint8_t *out, uint32_t out_len
) {
    uint32_t max_len;
    uint32_t pos = 0u;
    uint32_t i;
    uint32_t body_len = 0u;
    uint32_t pending_space = 0u;
    uint32_t started = 0u;

    if (!out || out_len == 0u) {
        return 0u;
    }
    max_len = out_len - 1u;

    /* Prefix ordering mirrors classic Windows WINOLDAP console titles */
    if (state_flags & WINOLDAP_STATE_TERMINATED) {
        pos = append_cstr(out, pos, max_len, "Finished - ");
    } else if (state_flags & WINOLDAP_STATE_MARK_MODE) {
        pos = append_cstr(out, pos, max_len, "Mark ");
    } else if (state_flags & WINOLDAP_STATE_COPY_MODE) {
        pos = append_cstr(out, pos, max_len, "Select ");
    } else if (state_flags & WINOLDAP_STATE_PASTE_MODE) {
        pos = append_cstr(out, pos, max_len, "Paste ");
    } else if (state_flags & WINOLDAP_STATE_SUSPENDED) {
        pos = append_cstr(out, pos, max_len, "Suspended ");
    } else if ((state_flags & WINOLDAP_STATE_ACTIVE) == 0u &&
               (state_flags & WINOLDAP_STATE_FULLSCREEN) == 0u) {
        pos = append_cstr(out, pos, max_len, "Inactive ");
    }

    if (raw && raw_len > 0u) {
        for (i = 0u; i < raw_len && pos < max_len; i++) {
            uint8_t c = raw[i];
            if (c == 0u) {
                break;
            }
            if (c <= 0x20u || c == 0x7Fu) {
                if (started) {
                    pending_space = 1u;
                }
                continue;
            }
            if (pending_space) {
                out[pos++] = 0x20u;
                body_len++;
                pending_space = 0u;
                if (pos >= max_len) {
                    break;
                }
            }
            out[pos++] = c;
            body_len++;
            started = 1u;
        }
    }

    if (body_len == 0u) {
        pos = append_cstr(out, pos, max_len, "MS-DOS Prompt");
    }

    out[pos] = 0u;
    return pos;
}

/* ---- Console clipboard paste CRLF & OEM/ASCII filter ---- */

WASM_EXPORT uint32_t winoldap_filter_paste_buffer(
    const uint8_t *src, uint32_t src_len,
    uint32_t flags,
    uint8_t *dst, uint32_t dst_cap
) {
    uint32_t i = 0u;
    uint32_t w = 0u;
    uint32_t ascii_only = (flags & WINOLDAP_PASTE_ASCII_ONLY) ? 1u : 0u;
    uint32_t keep_tab   = (flags & WINOLDAP_PASTE_KEEP_TAB) ? 1u : 0u;
    uint32_t dos_cr     = (flags & WINOLDAP_PASTE_DOS_CR_ONLY) ? 1u : 0u;
    uint32_t drop_inv   = (flags & WINOLDAP_PASTE_DROP_INVALID) ? 1u : 0u;

    if (!src || src_len == 0u || !dst || dst_cap == 0u) {
        return 0u;
    }

    while (i < src_len && w < dst_cap) {
        uint8_t c = src[i++];
        if (c == 0u) {
            break;
        }

        if (c == 0x0Du || c == 0x0Au) {
            if (c == 0x0Du && i < src_len && src[i] == 0x0Au) {
                i++; /* collapse CRLF pair into single newline event */
            }
            if (dos_cr) {
                dst[w++] = 0x0Du;
            } else {
                if (w + 2u > dst_cap) {
                    break;
                }
                dst[w++] = 0x0Du;
                dst[w++] = 0x0Au;
            }
            continue;
        }

        if (c == 0x09u) {
            if (keep_tab) {
                dst[w++] = 0x09u;
            } else if (!drop_inv) {
                dst[w++] = 0x20u;
            }
            continue;
        }

        /* Printable ASCII (0x20..0x7E) */
        if (c >= 0x20u && c <= 0x7Eu) {
            dst[w++] = c;
            continue;
        }

        /* Printable OEM CP437/CP1252 high bytes (0x80..0xFE) */
        if (c >= 0x80u && c <= 0xFEu) {
            if (!ascii_only) {
                dst[w++] = c;
            } else if (!drop_inv) {
                dst[w++] = (uint8_t)'?';
            }
            continue;
        }

        /* Control chars (<0x20, 0x7F, 0xFF) are dropped unless non-drop replacement requested */
        if (!drop_inv) {
            /* Keep paste buffer clean: control chars are silently skipped for safety */
        }
    }

    return w;
}
