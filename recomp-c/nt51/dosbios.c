/*
 * NT 5.1 (Windows XP SP1) DOS BIOS / IO.SYS core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/inc/devsym.inc:
 *       SYSDEV (18-byte device driver header):
 *         SDEVNEXT (0, DD), SDEVATT (4, DW), SDEVSTRAT (6, DW),
 *         SDEVINT (8, DW), SDEVNAME (10, 8 bytes).
 *       Attribute masks:
 *         CHARDEV (8000h), DEVIOCTL (4000h), ISFATBYDEV/OUTTILBUSY (2000h),
 *         ISNET (1000h), DEVOPCL (0800h), EXTENTBIT (0400h), IOQUERY (0080h),
 *         DEV320 (0040h), ISSPEC (0010h), ISCLOCK (0008h), ISNULL (0004h),
 *         ISCOUT (0002h), ISCIN (0001h).
 *       SRHEAD (13-byte static request header):
 *         REQLEN (0, DB), REQUNIT (1, DB), REQFUNC (2, DB),
 *         REQSTAT (3, DW), reserved queue links (5..12, 8 bytes).
 *       Status word masks:
 *         STERR (8000h), STBUI (0200h), STDON (0100h), STECODE (00FFh).
 *       Function codes and header lengths:
 *         DEVINIT (0, DINITHL 26), DEVMDCH (1, DMEDHL 15),
 *         DEVBPB (2, DBPBHL 22), DEVRDIOCTL (3, DRDWRHL 22),
 *         DEVRD (4, DRDWRHL 22), DEVRDND (5, DRDNDHL 14),
 *         DEVIST (6, DSTATHL 13), DEVIFL (7, DFLSHL 15),
 *         DEVWRT (8, DRDWRHL 22), DEVWRTV (9, DRDWRHL 22),
 *         DEVOST (10, DSTATHL 13), DEVOFL (11, DFLSHL 15),
 *         DEVWRIOCTL (12, DRDWRHL 22), DEVOPN (13, DOPCLHL 13),
 *         DEVCLS (14, DOPCLHL 13), DEVRMD (15, REMHL 13),
 *         DEVOUT (16, DEVWRT), GENIOCTL (19), DEVGETOWN (23, OWNHL 13),
 *         DEVSETOWN (24, OWNHL 13), IOCTL_QUERY (25).
 *   - base/mvdm/dos/v86/inc/bpb.inc:
 *       A_BPB structure (25-byte classic and 36-byte extended FAT12/16 BPB):
 *         BPB_BYTESPERSECTOR (0, DW), BPB_SECTORSPERCLUSTER (2, DB),
 *         BPB_RESERVEDSECTORS (3, DW), BPB_NUMBEROFFATS (5, DB),
 *         BPB_ROOTENTRIES (6, DW), BPB_TOTALSECTORS (8, DW),
 *         BPB_MEDIADESCRIPTOR (10, DB), BPB_SECTORSPERFAT (11, DW),
 *         BPB_SECTORSPERTRACK (13, DW), BPB_HEADS (15, DW),
 *         BPB_HIDDENSECTORS (17, DD), BPB_BIGTOTALSECTORS (21, DD).
 *   - base/mvdm/dos/v86/doskrnl/bios/biostruc.inc:
 *       bios_system_descriptor (INT 15h AH=0C0h), featurebyte1 masks
 *       (dmachannel3, scndintcontroller, realtimeclock, keyescapeseq),
 *       model bytes (mdl_pc1, mdl_xt, mdl_jr, mdl_at, mdl_convert,
 *       mdl_ps2_30, mdl_ps2_80).
 *   - base/mvdm/dos/v86/doskrnl/bios/biosseg.inc:
 *       BIOS segment layout (Bios_Data, Bios_Data_Init, Bios_Code, SysInitSeg).
 *   - base/mvdm/dos/v86/doskrnl/bios/biosbop.inc:
 *       BIOS_PRINTER_IO (17h), PRNIO_EXECUTE (-1), PRNIO_FLUSH (0),
 *       PRNIO_OPEN (1), PRNIO_CLOSE (2).
 *   - base/mvdm/dos/v86/doskrnl/bios/msequ.inc:
 *       Request header offsets (cmdlen 0, unit 1, cmd 2, status 3, media 13,
 *       trans 14, count 18, start 20, extra 22, start_l 26, start_h 28),
 *       error_unknown_media (7).
 *   - base/mvdm/dos/v86/doskrnl/bios/msbio1.asm:
 *       Resident device list (CON 8013h, AUX 8000h, PRN p_attr, CLOCK$ 8008h,
 *       COM1..4 8000h, LPT1..3 p_attr).
 *   - base/mvdm/dos/v86/inc/rombios.inc:
 *       ROM BIOS Data Area at segment 0040h (COM1..4 base ports 40:0000..0006,
 *       LPT1..3 base ports 40:0008..000C, equipment list word 40:0010,
 *       CRT_Mode 40:0049, CRT_Cols 40:004A, CRT_Rows 40:0084).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- DOS Device Driver Header (SYSDEV, devsym.inc) ---- */

#define DOSBIOS_DEVHDR_SIZE      18u

#define DOSBIOS_DEV_CHAR         0x8000u /* CHARDEV / DEVTYP */
#define DOSBIOS_DEV_IOCTL        0x4000u /* DEVIOCTL */
#define DOSBIOS_DEV_FATBYDEV     0x2000u /* ISFATBYDEV / OUTTILBUSY */
#define DOSBIOS_DEV_NET          0x1000u /* ISNET */
#define DOSBIOS_DEV_OPEN_CLOSE   0x0800u /* DEVOPCL */
#define DOSBIOS_DEV_EXTENT       0x0400u /* EXTENTBIT (must be 0) */
#define DOSBIOS_DEV_IOQUERY      0x0080u /* IOQUERY */
#define DOSBIOS_DEV_320          0x0040u /* DEV320 */
#define DOSBIOS_DEV_SPEC         0x0010u /* ISSPEC (INT 29h) */
#define DOSBIOS_DEV_CLOCK        0x0008u /* ISCLOCK */
#define DOSBIOS_DEV_NUL          0x0004u /* ISNULL */
#define DOSBIOS_DEV_CON_OUT      0x0002u /* ISCOUT */
#define DOSBIOS_DEV_CON_IN       0x0001u /* ISCIN */

/* Standard resident device attributes from msbio1.asm */
#define DOSBIOS_DEV_ATTR_CON     0x8013u /* CHAR | SPEC | COUT | CIN */
#define DOSBIOS_DEV_ATTR_CLOCK   0x8008u /* CHAR | CLOCK */
#define DOSBIOS_DEV_ATTR_PRN     0xA8C0u /* CHAR | OUTTILBUSY | DEVOPCL | IOQUERY | DEV320 */
#define DOSBIOS_DEV_ATTR_AUX     0x8000u /* CHAR */

/* ---- Device Request Header (SRHEAD, devsym.inc & msequ.inc) ---- */

#define DOSBIOS_REQHDR_SIZE      13u

/* Status word bits */
#define DOSBIOS_ST_ERROR         0x8000u /* STERR */
#define DOSBIOS_ST_BUSY          0x0200u /* STBUI */
#define DOSBIOS_ST_DONE          0x0100u /* STDON */
#define DOSBIOS_ST_ECODE_MASK    0x00FFu /* STECODE */
#define DOSBIOS_ERR_MAX          0x0Fu   /* Classic DOS driver error codes 0x00..0x0F */

/* Request command codes */
#define DOSBIOS_CMD_INIT         0u      /* DEVINIT */
#define DOSBIOS_CMD_MEDIA_CHK    1u      /* DEVMDCH */
#define DOSBIOS_CMD_BUILD_BPB    2u      /* DEVBPB */
#define DOSBIOS_CMD_IOCTL_READ   3u      /* DEVRDIOCTL */
#define DOSBIOS_CMD_READ         4u      /* DEVRD */
#define DOSBIOS_CMD_READ_ND      5u      /* DEVRDND */
#define DOSBIOS_CMD_IN_STATUS    6u      /* DEVIST */
#define DOSBIOS_CMD_IN_FLUSH     7u      /* DEVIFL */
#define DOSBIOS_CMD_WRITE        8u      /* DEVWRT */
#define DOSBIOS_CMD_WRITE_VER    9u      /* DEVWRTV */
#define DOSBIOS_CMD_OUT_STATUS   10u     /* DEVOST */
#define DOSBIOS_CMD_OUT_FLUSH    11u     /* DEVOFL */
#define DOSBIOS_CMD_IOCTL_WRITE  12u     /* DEVWRIOCTL */
#define DOSBIOS_CMD_OPEN         13u     /* DEVOPN */
#define DOSBIOS_CMD_CLOSE        14u     /* DEVCLS */
#define DOSBIOS_CMD_REM_MEDIA    15u     /* DEVRMD */
#define DOSBIOS_CMD_OUT_BUSY     16u     /* DEVOUT */
#define DOSBIOS_CMD_GEN_IOCTL    19u     /* GENIOCTL */
#define DOSBIOS_CMD_GET_OWNER    23u     /* DEVGETOWN */
#define DOSBIOS_CMD_SET_OWNER    24u     /* DEVSETOWN */
#define DOSBIOS_CMD_IOCTL_QUERY  25u     /* IOCTL_QUERY */

/* ---- BIOS Parameter Block (A_BPB, bpb.inc) ---- */

#define DOSBIOS_BPB_SIZE_25      25u
#define DOSBIOS_BPB_SIZE_36      36u

/* FAT type return values */
#define DOSBIOS_FAT_INVALID      0u
#define DOSBIOS_FAT_12           12u
#define DOSBIOS_FAT_16           16u
#define DOSBIOS_FAT_32           32u

/* ---- BDA (BIOS Data Area 0x40:0000, rombios.inc) ---- */

#define DOSBIOS_BDA_COM1_OFF     0x00u
#define DOSBIOS_BDA_COM2_OFF     0x02u
#define DOSBIOS_BDA_COM3_OFF     0x04u
#define DOSBIOS_BDA_COM4_OFF     0x06u
#define DOSBIOS_BDA_LPT1_OFF     0x08u
#define DOSBIOS_BDA_LPT2_OFF     0x0Au
#define DOSBIOS_BDA_LPT3_OFF     0x0Cu
#define DOSBIOS_BDA_EQUIP_OFF    0x10u
#define DOSBIOS_BDA_CRT_MODE_OFF 0x49u
#define DOSBIOS_BDA_CRT_COLS_OFF 0x4Au
#define DOSBIOS_BDA_CRT_ROWS_OFF 0x84u
#define DOSBIOS_BDA_MIN_SIZE     0x12u

/* Static scratch buffer for freestanding struct-free decoding/encoding */
static uint8_t g_dosbios_buf[256];

/* ---- Little-endian byte helpers ---- */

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

static void zero_bytes(uint8_t *p, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static int is_power_of_two(uint32_t v) {
    return v != 0u && ((v & (v - 1u)) == 0u);
}

/* ---- Module info & scratch buffer access ---- */

WASM_EXPORT uint32_t dosbios_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_dosbios_buf;
}

WASM_EXPORT uint32_t dosbios_scratch_size(void) {
    return (uint32_t)sizeof(g_dosbios_buf);
}

WASM_EXPORT uint32_t dosbios_reset_scratch(void) {
    zero_bytes(g_dosbios_buf, (uint32_t)sizeof(g_dosbios_buf));
    return 1u;
}

/* ============================================================================
 * DOS Device Driver Header (SYSDEV, 18 bytes)
 * Layout:
 *   0x00 (4): next_ptr (DD, offset:segment in real mode; 0xFFFFFFFF = end)
 *   0x04 (2): attr (DW)
 *   0x06 (2): strategy (DW)
 *   0x08 (2): interrupt (DW)
 *   0x0A (8): name (8 bytes, space-padded for char devices)
 * ============================================================================ */

WASM_EXPORT uint32_t dosbios_devhdr_validate(uint32_t attr, uint32_t buf_ptr, uint32_t buf_len) {
    uint32_t i;
    const uint8_t *name;
    /* EXTENTBIT (bit 10) must be 0 per devsym.inc */
    if ((attr & DOSBIOS_DEV_EXTENT) != 0u) {
        return 0u;
    }
    /* Reserved bits 9 and 8 are expected 0 on standard drivers per devsym.inc */
    if ((attr & 0x0300u) != 0u) {
        return 0u;
    }
    if (attr & DOSBIOS_DEV_CHAR) {
        /* Character device requires a valid 8-byte name buffer if provided */
        if (buf_ptr != 0u) {
            if (buf_len < 8u) {
                return 0u;
            }
            name = (const uint8_t *)(uintptr_t)buf_ptr;
            /* Must start with non-zero printable ASCII character */
            if (name[0] < 0x21u || name[0] > 0x7Eu) {
                return 0u;
            }
            for (i = 0; i < 8u; i++) {
                uint8_t ch = name[i];
                if (ch < 0x20u || ch > 0x7Eu) {
                    return 0u;
                }
            }
        }
    } else {
        /* Block device must not set char-only bits 0..4 (except EXTDRVR bit 1) */
        if ((attr & (DOSBIOS_DEV_SPEC | DOSBIOS_DEV_CLOCK |
                     DOSBIOS_DEV_NUL | DOSBIOS_DEV_CON_IN)) != 0u) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t dosbios_devhdr_encode(
    uint32_t out_ptr,
    uint32_t out_len,
    uint32_t next_ptr,
    uint32_t attr,
    uint32_t strategy,
    uint32_t interrupt_fn,
    uint32_t name_ptr,
    uint32_t name_len
) {
    uint8_t *out;
    const uint8_t *name;
    uint32_t i;
    if (out_ptr == 0u || out_len < DOSBIOS_DEVHDR_SIZE) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    write_u32_le(out + 0u, next_ptr);
    write_u16_le(out + 4u, attr & 0xFFFFu);
    write_u16_le(out + 6u, strategy & 0xFFFFu);
    write_u16_le(out + 8u, interrupt_fn & 0xFFFFu);

    if (attr & DOSBIOS_DEV_CHAR) {
        /* Character device names are space-padded to 8 bytes */
        name = (const uint8_t *)(uintptr_t)name_ptr;
        for (i = 0; i < 8u; i++) {
            if (name_ptr != 0u && i < name_len && name[i] != 0u) {
                out[10u + i] = name[i];
            } else {
                out[10u + i] = 0x20u;
            }
        }
    } else {
        /* Block device stores unit count in byte 0, zeros in bytes 1..7 */
        name = (const uint8_t *)(uintptr_t)name_ptr;
        out[10u] = (name_ptr != 0u && name_len >= 1u) ? name[0] : 0u;
        for (i = 1u; i < 8u; i++) {
            out[10u + i] = 0u;
        }
    }
    return DOSBIOS_DEVHDR_SIZE;
}

WASM_EXPORT uint32_t dosbios_devhdr_decode(uint32_t in_ptr, uint32_t in_len, uint32_t field) {
    const uint8_t *in;
    if (in_ptr == 0u || in_len < DOSBIOS_DEVHDR_SIZE) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    switch (field) {
        case 0u: return read_u32_le(in + 0u);  /* next_ptr */
        case 1u: return read_u16_le(in + 4u);  /* attr */
        case 2u: return read_u16_le(in + 6u);  /* strategy */
        case 3u: return read_u16_le(in + 8u);  /* interrupt */
        case 4u: return in_ptr + 10u;          /* pointer to 8-byte name */
        case 5u: return (read_u16_le(in + 4u) & DOSBIOS_DEV_CHAR) ? 1u : 0u;
        case 6u: return (read_u16_le(in + 4u) & DOSBIOS_DEV_IOCTL) ? 1u : 0u;
        case 7u: return (read_u16_le(in + 4u) & DOSBIOS_DEV_OPEN_CLOSE) ? 1u : 0u;
        case 8u: return (read_u16_le(in + 4u) & DOSBIOS_DEV_FATBYDEV) ? 1u : 0u;
        case 9u: return (read_u16_le(in + 4u) & DOSBIOS_DEV_CLOCK) ? 1u : 0u;
        case 10u: return (read_u16_le(in + 4u) & DOSBIOS_DEV_NUL) ? 1u : 0u;
        case 11u: return (read_u16_le(in + 4u) & DOSBIOS_DEV_CON_OUT) ? 1u : 0u;
        case 12u: return (read_u16_le(in + 4u) & DOSBIOS_DEV_CON_IN) ? 1u : 0u;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t dosbios_devhdr_attr_is_char(uint32_t attr) {
    return (attr & DOSBIOS_DEV_CHAR) ? 1u : 0u;
}

WASM_EXPORT uint32_t dosbios_devhdr_name_match(uint32_t hdr_ptr, uint32_t hdr_len, uint32_t name_ptr, uint32_t name_len) {
    const uint8_t *hdr;
    const uint8_t *name;
    uint32_t i;
    if (hdr_ptr == 0u || hdr_len < DOSBIOS_DEVHDR_SIZE || name_ptr == 0u) {
        return 0u;
    }
    hdr = (const uint8_t *)(uintptr_t)hdr_ptr;
    name = (const uint8_t *)(uintptr_t)name_ptr;
    for (i = 0; i < 8u; i++) {
        uint8_t a = hdr[10u + i];
        uint8_t b = (i < name_len && name[i] != 0u) ? name[i] : 0x20u;
        /* Case-insensitive ASCII compare as in DOS device lookup */
        if (a >= 'a' && a <= 'z') {
            a = (uint8_t)(a - 32u);
        }
        if (b >= 'a' && b <= 'z') {
            b = (uint8_t)(b - 32u);
        }
        if (a != b) {
            return 0u;
        }
    }
    return 1u;
}

/* ============================================================================
 * Device Request Header (SRHEAD, 13 bytes base)
 * Layout:
 *   0x00 (1): length (REQLEN)
 *   0x01 (1): unit (REQUNIT)
 *   0x02 (1): cmd (REQFUNC)
 *   0x03 (2): status (REQSTAT: bit15=ERROR, bit9=BUSY, bit8=DONE, low byte=err)
 *   0x05 (8): reserved queue link bytes
 * ============================================================================ */

WASM_EXPORT uint32_t dosbios_req_min_len(uint32_t cmd) {
    /* Header sizes directly from devsym.inc */
    switch (cmd) {
        case DOSBIOS_CMD_INIT:        return 26u; /* DINITHL */
        case DOSBIOS_CMD_MEDIA_CHK:   return 15u; /* DMEDHL */
        case DOSBIOS_CMD_BUILD_BPB:   return 22u; /* DBPBHL */
        case DOSBIOS_CMD_IOCTL_READ:  return 22u; /* DRDWRHL */
        case DOSBIOS_CMD_READ:        return 22u; /* DRDWRHL */
        case DOSBIOS_CMD_READ_ND:     return 14u; /* DRDNDHL */
        case DOSBIOS_CMD_IN_STATUS:   return 13u; /* DSTATHL */
        case DOSBIOS_CMD_IN_FLUSH:    return 15u; /* DFLSHL */
        case DOSBIOS_CMD_WRITE:       return 22u; /* DRDWRHL */
        case DOSBIOS_CMD_WRITE_VER:   return 22u; /* DRDWRHL */
        case DOSBIOS_CMD_OUT_STATUS:  return 13u; /* DSTATHL */
        case DOSBIOS_CMD_OUT_FLUSH:   return 15u; /* DFLSHL */
        case DOSBIOS_CMD_IOCTL_WRITE: return 22u; /* DRDWRHL */
        case DOSBIOS_CMD_OPEN:        return 13u; /* DOPCLHL */
        case DOSBIOS_CMD_CLOSE:       return 13u; /* DOPCLHL */
        case DOSBIOS_CMD_REM_MEDIA:   return 13u; /* REMHL */
        case DOSBIOS_CMD_OUT_BUSY:    return 22u; /* DEVOUTL */
        case DOSBIOS_CMD_GEN_IOCTL:   return 23u; /* SIZE IOCTL_REQ */
        case DOSBIOS_CMD_GET_OWNER:   return 13u; /* OWNHL */
        case DOSBIOS_CMD_SET_OWNER:   return 13u; /* OWNHL */
        case DOSBIOS_CMD_IOCTL_QUERY: return 23u; /* IOCTL_REQ */
        default:                      return 0u;
    }
}

WASM_EXPORT uint32_t dosbios_req_pack_status(uint32_t done, uint32_t busy, uint32_t err, uint32_t err_code) {
    uint32_t st = 0u;
    if (done) {
        st |= DOSBIOS_ST_DONE;
    }
    if (busy) {
        st |= DOSBIOS_ST_BUSY;
    }
    if (err) {
        st |= DOSBIOS_ST_ERROR | (err_code & DOSBIOS_ST_ECODE_MASK);
    }
    return st;
}

WASM_EXPORT uint32_t dosbios_req_status_done(uint32_t status) {
    return (status & DOSBIOS_ST_DONE) ? 1u : 0u;
}

WASM_EXPORT uint32_t dosbios_req_status_busy(uint32_t status) {
    return (status & DOSBIOS_ST_BUSY) ? 1u : 0u;
}

WASM_EXPORT uint32_t dosbios_req_status_error(uint32_t status) {
    return (status & DOSBIOS_ST_ERROR) ? 1u : 0u;
}

WASM_EXPORT uint32_t dosbios_req_status_code(uint32_t status) {
    return status & DOSBIOS_ST_ECODE_MASK;
}

WASM_EXPORT uint32_t dosbios_req_encode(
    uint32_t out_ptr,
    uint32_t out_len,
    uint32_t req_len,
    uint32_t unit,
    uint32_t cmd,
    uint32_t status
) {
    uint8_t *out;
    uint32_t i;
    if (out_ptr == 0u || out_len < DOSBIOS_REQHDR_SIZE) {
        return 0u;
    }
    if (req_len == 0u) {
        req_len = dosbios_req_min_len(cmd);
        if (req_len == 0u) {
            req_len = DOSBIOS_REQHDR_SIZE;
        }
    }
    if (req_len < DOSBIOS_REQHDR_SIZE || req_len > 255u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    out[0] = (uint8_t)req_len;
    out[1] = (uint8_t)(unit & 0xFFu);
    out[2] = (uint8_t)(cmd & 0xFFu);
    write_u16_le(out + 3u, status & 0xFFFFu);
    for (i = 5u; i < DOSBIOS_REQHDR_SIZE; i++) {
        out[i] = 0u;
    }
    return DOSBIOS_REQHDR_SIZE;
}

WASM_EXPORT uint32_t dosbios_req_decode(uint32_t in_ptr, uint32_t in_len, uint32_t field) {
    const uint8_t *in;
    if (in_ptr == 0u || in_len < DOSBIOS_REQHDR_SIZE) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    switch (field) {
        case 0u: return (uint32_t)in[0];                      /* req_len */
        case 1u: return (uint32_t)in[1];                      /* unit */
        case 2u: return (uint32_t)in[2];                      /* cmd */
        case 3u: return read_u16_le(in + 3u);                 /* status */
        case 4u: return (read_u16_le(in + 3u) & DOSBIOS_ST_DONE) ? 1u : 0u;
        case 5u: return (read_u16_le(in + 3u) & DOSBIOS_ST_BUSY) ? 1u : 0u;
        case 6u: return (read_u16_le(in + 3u) & DOSBIOS_ST_ERROR) ? 1u : 0u;
        case 7u: return read_u16_le(in + 3u) & DOSBIOS_ST_ECODE_MASK;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t dosbios_req_set_status(
    uint32_t hdr_ptr,
    uint32_t hdr_len,
    uint32_t done,
    uint32_t busy,
    uint32_t err,
    uint32_t err_code
) {
    uint8_t *hdr;
    uint32_t st;
    if (hdr_ptr == 0u || hdr_len < DOSBIOS_REQHDR_SIZE) {
        return 0u;
    }
    hdr = (uint8_t *)(uintptr_t)hdr_ptr;
    st = dosbios_req_pack_status(done, busy, err, err_code);
    write_u16_le(hdr + 3u, st);
    return st;
}

WASM_EXPORT uint32_t dosbios_req_validate(uint32_t hdr_ptr, uint32_t hdr_len) {
    const uint8_t *hdr;
    uint32_t req_len;
    uint32_t cmd;
    uint32_t min_len;
    uint32_t status;
    if (hdr_ptr == 0u || hdr_len < DOSBIOS_REQHDR_SIZE) {
        return 0u;
    }
    hdr = (const uint8_t *)(uintptr_t)hdr_ptr;
    req_len = (uint32_t)hdr[0];
    cmd = (uint32_t)hdr[2];
    status = read_u16_le(hdr + 3u);
    min_len = dosbios_req_min_len(cmd);
    if (min_len == 0u || req_len < min_len) {
        return 0u;
    }
    if ((status & DOSBIOS_ST_ERROR) != 0u &&
        (status & DOSBIOS_ST_ECODE_MASK) > DOSBIOS_ERR_MAX) {
        return 0u;
    }
    return 1u;
}

/* ============================================================================
 * BIOS Parameter Block (A_BPB, bpb.inc)
 * Classic 25-byte layout (offset 0..24) + optional extended tail to 36 bytes:
 *   0x00 (2): bytes_per_sector
 *   0x02 (1): sectors_per_cluster
 *   0x03 (2): reserved_sectors
 *   0x05 (1): num_fats
 *   0x06 (2): root_entries
 *   0x08 (2): total_sectors (16-bit, 0 if big_total_sectors used)
 *   0x0A (1): media
 *   0x0B (2): fat_sectors
 *   0x0D (2): sectors_per_track
 *   0x0F (2): heads
 *   0x11 (4): hidden_sectors
 *   0x15 (4): big_total_sectors
 *   0x19 (11): reserved/extended bytes (zero-filled in 36B form)
 * ============================================================================ */

WASM_EXPORT uint32_t dosbios_bpb_encode(
    uint32_t out_ptr,
    uint32_t out_len,
    uint32_t bytes_per_sector,
    uint32_t sectors_per_cluster,
    uint32_t reserved_sectors,
    uint32_t num_fats,
    uint32_t root_entries,
    uint32_t total_sectors,
    uint32_t media,
    uint32_t fat_sectors,
    uint32_t sectors_per_track,
    uint32_t heads,
    uint32_t hidden_sectors
) {
    uint8_t *out;
    uint32_t write_len;
    uint32_t i;
    if (out_ptr == 0u || out_len < DOSBIOS_BPB_SIZE_25) {
        return 0u;
    }
    write_len = (out_len >= DOSBIOS_BPB_SIZE_36) ? DOSBIOS_BPB_SIZE_36 : DOSBIOS_BPB_SIZE_25;
    out = (uint8_t *)(uintptr_t)out_ptr;
    for (i = 0; i < write_len; i++) {
        out[i] = 0u;
    }
    write_u16_le(out + 0x00u, bytes_per_sector & 0xFFFFu);
    out[0x02u] = (uint8_t)(sectors_per_cluster & 0xFFu);
    write_u16_le(out + 0x03u, reserved_sectors & 0xFFFFu);
    out[0x05u] = (uint8_t)(num_fats & 0xFFu);
    write_u16_le(out + 0x06u, root_entries & 0xFFFFu);
    if (total_sectors <= 0xFFFFu) {
        write_u16_le(out + 0x08u, total_sectors);
        write_u32_le(out + 0x15u, 0u);
    } else {
        write_u16_le(out + 0x08u, 0u);
        write_u32_le(out + 0x15u, total_sectors);
    }
    out[0x0Au] = (uint8_t)(media & 0xFFu);
    write_u16_le(out + 0x0Bu, fat_sectors & 0xFFFFu);
    write_u16_le(out + 0x0Du, sectors_per_track & 0xFFFFu);
    write_u16_le(out + 0x0Fu, heads & 0xFFFFu);
    write_u32_le(out + 0x11u, hidden_sectors);
    return write_len;
}

WASM_EXPORT uint32_t dosbios_bpb_decode(uint32_t in_ptr, uint32_t in_len, uint32_t field) {
    const uint8_t *in;
    uint32_t tot16;
    if (in_ptr == 0u || in_len < DOSBIOS_BPB_SIZE_25) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    switch (field) {
        case 0u: return read_u16_le(in + 0x00u);  /* bytes_per_sector */
        case 1u: return (uint32_t)in[0x02u];      /* sectors_per_cluster */
        case 2u: return read_u16_le(in + 0x03u);  /* reserved_sectors */
        case 3u: return (uint32_t)in[0x05u];      /* num_fats */
        case 4u: return read_u16_le(in + 0x06u);  /* root_entries */
        case 5u:                                  /* effective total_sectors */
            tot16 = read_u16_le(in + 0x08u);
            return (tot16 != 0u) ? tot16 : read_u32_le(in + 0x15u);
        case 6u: return (uint32_t)in[0x0Au];      /* media */
        case 7u: return read_u16_le(in + 0x0Bu);  /* fat_sectors */
        case 8u: return read_u16_le(in + 0x0Du);  /* sectors_per_track */
        case 9u: return read_u16_le(in + 0x0Fu);  /* heads */
        case 10u: return read_u32_le(in + 0x11u); /* hidden_sectors */
        case 11u: return read_u16_le(in + 0x08u); /* raw 16-bit total_sectors */
        case 12u: return read_u32_le(in + 0x15u); /* raw 32-bit big_total_sectors */
        default: return 0u;
    }
}

WASM_EXPORT uint32_t dosbios_bpb_validate(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in;
    uint32_t bps, spc, rsvd, nfats, root_ent, tot, media, spf;
    if (in_ptr == 0u || in_len < DOSBIOS_BPB_SIZE_25) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    bps = read_u16_le(in + 0x00u);
    spc = (uint32_t)in[0x02u];
    rsvd = read_u16_le(in + 0x03u);
    nfats = (uint32_t)in[0x05u];
    root_ent = read_u16_le(in + 0x06u);
    tot = read_u16_le(in + 0x08u);
    if (tot == 0u) {
        tot = read_u32_le(in + 0x15u);
    }
    media = (uint32_t)in[0x0Au];
    spf = read_u16_le(in + 0x0Bu);

    if (bps < 128u || bps > 4096u || !is_power_of_two(bps)) {
        return 0u;
    }
    if (spc == 0u || spc > 128u || !is_power_of_two(spc)) {
        return 0u;
    }
    if (rsvd == 0u) {
        return 0u;
    }
    if (nfats == 0u || nfats > 4u) {
        return 0u;
    }
    if (tot == 0u) {
        return 0u;
    }
    /* Media descriptor byte must be 0xF0 (removable) or 0xF8..0xFF */
    if (media != 0xF0u && media < 0xF8u) {
        return 0u;
    }
    /* Check that reserved + FATs + root dir fit inside total_sectors */
    {
        uint32_t root_bytes = root_ent * 32u;
        uint32_t root_secs = (root_bytes + bps - 1u) / bps;
        uint32_t overhead = rsvd + (nfats * spf) + root_secs;
        if (overhead >= tot) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT uint32_t dosbios_bpb_root_dir_sectors(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in;
    uint32_t bps, root_ent;
    if (in_ptr == 0u || in_len < DOSBIOS_BPB_SIZE_25) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    bps = read_u16_le(in + 0x00u);
    root_ent = read_u16_le(in + 0x06u);
    if (bps == 0u) {
        return 0u;
    }
    return ((root_ent * 32u) + bps - 1u) / bps;
}

WASM_EXPORT uint32_t dosbios_bpb_first_data_sector(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in;
    uint32_t rsvd, nfats, spf, root_secs;
    if (in_ptr == 0u || in_len < DOSBIOS_BPB_SIZE_25) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    rsvd = read_u16_le(in + 0x03u);
    nfats = (uint32_t)in[0x05u];
    spf = read_u16_le(in + 0x0Bu);
    root_secs = dosbios_bpb_root_dir_sectors(in_ptr, in_len);
    return rsvd + (nfats * spf) + root_secs;
}

WASM_EXPORT uint32_t dosbios_bpb_data_clusters(uint32_t in_ptr, uint32_t in_len) {
    const uint8_t *in;
    uint32_t spc, tot, first_data;
    if (!dosbios_bpb_validate(in_ptr, in_len)) {
        return 0u;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    spc = (uint32_t)in[0x02u];
    tot = read_u16_le(in + 0x08u);
    if (tot == 0u) {
        tot = read_u32_le(in + 0x15u);
    }
    first_data = dosbios_bpb_first_data_sector(in_ptr, in_len);
    if (first_data >= tot || spc == 0u) {
        return 0u;
    }
    return (tot - first_data) / spc;
}

WASM_EXPORT uint32_t dosbios_bpb_fat_type(uint32_t in_ptr, uint32_t in_len) {
    uint32_t clusters = dosbios_bpb_data_clusters(in_ptr, in_len);
    if (clusters == 0u) {
        return DOSBIOS_FAT_INVALID;
    }
    if (clusters < 4085u) {
        return DOSBIOS_FAT_12;
    }
    if (clusters < 65525u) {
        return DOSBIOS_FAT_16;
    }
    return DOSBIOS_FAT_32;
}

/* ============================================================================
 * BIOS Data Area (BDA) at segment 0x40:0000
 *   0x00..0x07: COM1..COM4 I/O base addresses (4 x DW)
 *   0x08..0x0D: LPT1..LPT3 I/O base addresses (3 x DW)
 *   0x10..0x11: Equipment list word (DW):
 *     bit  0:    boot floppy installed
 *     bit  1:    math coprocessor (8087/80287/etc.) installed
 *     bits 3..2: pointing device / system board RAM flags
 *     bits 5..4: initial video mode (01=40x25 col, 10=80x25 col, 11=80x25 mono)
 *     bits 7..6: number of floppy drives minus 1 (when bit 0 is set)
 *     bit  8:    DMA absent flag (0 = DMA present)
 *     bits 11..9: number of serial (COM) ports (0..4)
 *     bit  12:   game port installed
 *     bit  13:   internal modem / serial printer
 *     bits 15..14: number of parallel (LPT) ports (0..3)
 * ============================================================================ */

WASM_EXPORT uint32_t dosbios_bda_get_com(uint32_t bda_ptr, uint32_t bda_len, uint32_t index) {
    const uint8_t *bda;
    if (bda_ptr == 0u || index >= 4u || bda_len < (index * 2u + 2u)) {
        return 0u;
    }
    bda = (const uint8_t *)(uintptr_t)bda_ptr;
    return read_u16_le(bda + (index * 2u));
}

WASM_EXPORT uint32_t dosbios_bda_set_com(uint32_t bda_ptr, uint32_t bda_len, uint32_t index, uint32_t port) {
    uint8_t *bda;
    if (bda_ptr == 0u || index >= 4u || bda_len < (index * 2u + 2u)) {
        return 0u;
    }
    bda = (uint8_t *)(uintptr_t)bda_ptr;
    write_u16_le(bda + (index * 2u), port & 0xFFFFu);
    return 1u;
}

WASM_EXPORT uint32_t dosbios_bda_get_lpt(uint32_t bda_ptr, uint32_t bda_len, uint32_t index) {
    const uint8_t *bda;
    uint32_t off;
    if (bda_ptr == 0u || index >= 3u) {
        return 0u;
    }
    off = DOSBIOS_BDA_LPT1_OFF + (index * 2u);
    if (bda_len < off + 2u) {
        return 0u;
    }
    bda = (const uint8_t *)(uintptr_t)bda_ptr;
    return read_u16_le(bda + off);
}

WASM_EXPORT uint32_t dosbios_bda_set_lpt(uint32_t bda_ptr, uint32_t bda_len, uint32_t index, uint32_t port) {
    uint8_t *bda;
    uint32_t off;
    if (bda_ptr == 0u || index >= 3u) {
        return 0u;
    }
    off = DOSBIOS_BDA_LPT1_OFF + (index * 2u);
    if (bda_len < off + 2u) {
        return 0u;
    }
    bda = (uint8_t *)(uintptr_t)bda_ptr;
    write_u16_le(bda + off, port & 0xFFFFu);
    return 1u;
}

WASM_EXPORT uint32_t dosbios_bda_pack_equipment(
    uint32_t floppy_count,
    uint32_t math_coproc,
    uint32_t video_mode,
    uint32_t com_count,
    uint32_t game_port,
    uint32_t lpt_count
) {
    uint32_t eq = 0u;
    if (floppy_count > 0u) {
        uint32_t fc = (floppy_count > 4u) ? 4u : floppy_count;
        eq |= 0x0001u;
        eq |= ((fc - 1u) & 0x03u) << 6;
    }
    if (math_coproc) {
        eq |= 0x0002u;
    }
    eq |= (video_mode & 0x03u) << 4;
    if (com_count > 7u) {
        com_count = 7u;
    }
    eq |= (com_count & 0x07u) << 9;
    if (game_port) {
        eq |= 0x1000u;
    }
    if (lpt_count > 3u) {
        lpt_count = 3u;
    }
    eq |= (lpt_count & 0x03u) << 14;
    return eq;
}

WASM_EXPORT uint32_t dosbios_bda_unpack_equipment(uint32_t eq, uint32_t field) {
    switch (field) {
        case 0u: /* floppy count */
            return (eq & 0x0001u) ? (((eq >> 6) & 0x03u) + 1u) : 0u;
        case 1u: /* math coprocessor */
            return (eq & 0x0002u) ? 1u : 0u;
        case 2u: /* initial video mode bits */
            return (eq >> 4) & 0x03u;
        case 3u: /* COM port count */
            return (eq >> 9) & 0x07u;
        case 4u: /* game port installed */
            return (eq & 0x1000u) ? 1u : 0u;
        case 5u: /* LPT port count */
            return (eq >> 14) & 0x03u;
        case 6u: /* DMA absent flag */
            return (eq & 0x0100u) ? 1u : 0u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t dosbios_bda_get_equipment(uint32_t bda_ptr, uint32_t bda_len) {
    const uint8_t *bda;
    if (bda_ptr == 0u || bda_len < DOSBIOS_BDA_MIN_SIZE) {
        return 0u;
    }
    bda = (const uint8_t *)(uintptr_t)bda_ptr;
    return read_u16_le(bda + DOSBIOS_BDA_EQUIP_OFF);
}

WASM_EXPORT uint32_t dosbios_bda_set_equipment(uint32_t bda_ptr, uint32_t bda_len, uint32_t eq) {
    uint8_t *bda;
    if (bda_ptr == 0u || bda_len < DOSBIOS_BDA_MIN_SIZE) {
        return 0u;
    }
    bda = (uint8_t *)(uintptr_t)bda_ptr;
    write_u16_le(bda + DOSBIOS_BDA_EQUIP_OFF, eq & 0xFFFFu);
    return 1u;
}
