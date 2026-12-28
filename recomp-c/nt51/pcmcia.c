/*
 * NT 5.1 (Windows XP SP1) PCMCIA / CardBus Bus Driver (pcmcia.sys /
 * base/busdrv/pccard/pcmcibus) CIS tuple parser, MANFID/FUNCID/VERS_1
 * decoders, CardBus and ExCA socket status decoders, CRC-16 calculator,
 * and PCMCIA Hardware ID formatter ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/tuple.h:
 *       CISTPL_NULL (0x00), CISTPL_DEVICE (0x01), CISTPL_LONGLINK_A (0x11),
 *       CISTPL_LONGLINK_C (0x12), CISTPL_LINKTARGET (0x13),
 *       CISTPL_NO_LINK (0x14), CISTPL_VERS_1 (0x15), CISTPL_CONFIG (0x1A),
 *       CISTPL_CFTABLE_ENTRY (0x1B), CISTPL_DEVICE_OC (0x1C),
 *       CISTPL_MANFID (0x20), CISTPL_FUNCID (0x21), CISTPL_FUNCE (0x22),
 *       CISTPL_END (0xFF), PCCARD_TYPE_* function codes (0..12, 0xFF)
 *   - base/busdrv/pccard/pcmcibus/tuples.c:
 *       TplList[], crc16a[], crc16b[], GetCRC(),
 *       PcmciaSubstituteUnderscore(), PcmciaQuickVerifyTupleChain(),
 *       CISTPL_VERS_1 / CISTPL_FUNCID / CISTPL_MANFID parsing
 *   - base/busdrv/pccard/pcmcibus/id.c:
 *       PcmciaCompatibleIds[], PcmciaGenerateDeviceId(),
 *       PcmciaFilterIdString()
 *   - base/busdrv/pccard/inc/pcmcia.h:
 *       MAX_MANFID_LENGTH (64), MAX_IDENT_LENGTH (64),
 *       PCMCIA_ID_STRING ("PCMCIA"),
 *       PCMCIA_UNKNOWN_MANUFACTURER_STRING ("UNKNOWN_MANUFACTURER"),
 *       PCMCIA_MAXIMUM_DEVICE_ID_LENGTH (128)
 *   - base/busdrv/pccard/inc/cb.h:
 *       CBREG_SKTSTATE / SKTSTATE_* (CSTSCHG, CCD1, CCD2, POWERCYCLE,
 *       R2CARD, CBCARD, CARDINT, NOTACARD, DATALOST, BADVCCREQ,
 *       5VCARD, 3VCARD, XVCARD, YVCARD, 5VSOCKET, 3VSOCKET, XVSOCKET, YVSOCKET)
 *   - base/busdrv/pccard/inc/exca.h:
 *       PCIC_STATUS / IFS_* (BVD1, BVD2, CD1, CD2, WP, RDYBSY,
 *       CARDPWR_ACTIVE, VPP_VALID)
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t/uint32_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Tuple codes from public/sdk/inc/tuple.h ---- */

#define CISTPL_NULL             0x00U
#define CISTPL_DEVICE           0x01U
#define CISTPL_INDIRECT         0x03U
#define CISTPL_CONFIG_CB        0x04U
#define CISTPL_CFTABLE_ENTRY_CB 0x05U
#define CISTPL_LONGLINK_MFC     0x06U
#define CISTPL_CHECKSUM         0x10U
#define CISTPL_LONGLINK_A       0x11U
#define CISTPL_LONGLINK_C       0x12U
#define CISTPL_LINKTARGET       0x13U
#define CISTPL_NO_LINK          0x14U
#define CISTPL_VERS_1           0x15U
#define CISTPL_ALTSTR           0x16U
#define CISTPL_DEVICE_A         0x17U
#define CISTPL_CONFIG           0x1AU
#define CISTPL_CFTABLE_ENTRY    0x1BU
#define CISTPL_DEVICE_OC        0x1CU
#define CISTPL_MANFID           0x20U
#define CISTPL_FUNCID           0x21U
#define CISTPL_FUNCE            0x22U
#define CISTPL_END              0xFFU

/* ---- CISTPL_FUNCID codes from public/sdk/inc/tuple.h ---- */

#define PCCARD_TYPE_MULTIFUNCTION   0U
#define PCCARD_TYPE_MEMORY          1U
#define PCCARD_TYPE_SERIAL          2U
#define PCCARD_TYPE_PARALLEL        3U
#define PCCARD_TYPE_ATA             4U
#define PCCARD_TYPE_VIDEO           5U
#define PCCARD_TYPE_NETWORK         6U
#define PCCARD_TYPE_AIMS            7U
#define PCCARD_TYPE_SCSI_BRIDGE     8U
#define PCCARD_TYPE_SECURITY        9U
#define PCCARD_TYPE_MULTIFUNCTION3  10U
#define PCCARD_TYPE_FLASH_MEMORY    11U
#define PCCARD_TYPE_MODEM           12U
#define PCCARD_TYPE_RESERVED        0xFFU

/* ---- ID limits from base/busdrv/pccard/inc/pcmcia.h ---- */

#define MAX_MANFID_LENGTH               64U
#define MAX_IDENT_LENGTH                64U
#define MAX_TUPLE_DATA_LENGTH           128U
#define PCMCIA_MAXIMUM_DEVICE_ID_LENGTH 128U
#define PCMCIA_VERS1_MAX_STRINGS        4U

/* ---- CardBus SKTSTATE bits from base/busdrv/pccard/inc/cb.h ---- */

#define SKTSTATE_CSTSCHG        0x00000001U
#define SKTSTATE_CCD1           0x00000002U
#define SKTSTATE_CCD2           0x00000004U
#define SKTSTATE_CCD_MASK       (SKTSTATE_CCD1 | SKTSTATE_CCD2)
#define SKTSTATE_POWERCYCLE     0x00000008U
#define SKTSTATE_CARDTYPE_MASK  0x00000030U
#define SKTSTATE_R2CARD         0x00000010U
#define SKTSTATE_CBCARD         0x00000020U
#define SKTSTATE_CARDINT        0x00000040U
#define SKTSTATE_NOTACARD       0x00000080U
#define SKTSTATE_DATALOST       0x00000100U
#define SKTSTATE_BADVCCREQ      0x00000200U
#define SKTSTATE_5VCARD         0x00000400U
#define SKTSTATE_3VCARD         0x00000800U
#define SKTSTATE_XVCARD         0x00001000U
#define SKTSTATE_YVCARD         0x00002000U
#define SKTSTATE_5VSOCKET       0x10000000U
#define SKTSTATE_3VSOCKET       0x20000000U
#define SKTSTATE_XVSOCKET       0x40000000U
#define SKTSTATE_YVSOCKET       0x80000000U

/* ---- ExCA PCIC_STATUS (IFS_*) bits from base/busdrv/pccard/inc/exca.h ---- */

#define IFS_BVD1                0x01U
#define IFS_BVD2                0x02U
#define IFS_CD1                 0x04U
#define IFS_CD2                 0x08U
#define IFS_CD_MASK             0x0CU
#define IFS_WP                  0x10U
#define IFS_RDYBSY              0x20U
#define IFS_CARDPWR_ACTIVE      0x40U
#define IFS_VPP_VALID           0x80U

/* ---- Normalized socket status decoder flags ---- */

#define PCMCIA_SF_CARD_PRESENT   (1U << 0)
#define PCMCIA_SF_CD1            (1U << 1)
#define PCMCIA_SF_CD2            (1U << 2)
#define PCMCIA_SF_CARDBUS        (1U << 3)
#define PCMCIA_SF_CARD16         (1U << 4)
#define PCMCIA_SF_NOT_A_CARD     (1U << 5)
#define PCMCIA_SF_POWERED        (1U << 6)
#define PCMCIA_SF_WRITE_PROTECT  (1U << 7)
#define PCMCIA_SF_READY          (1U << 8)
#define PCMCIA_SF_CARD_5V        (1U << 9)
#define PCMCIA_SF_CARD_3V        (1U << 10)
#define PCMCIA_SF_CARD_XV        (1U << 11)
#define PCMCIA_SF_CARD_YV        (1U << 12)
#define PCMCIA_SF_SOCK_5V        (1U << 13)
#define PCMCIA_SF_SOCK_3V        (1U << 14)
#define PCMCIA_SF_SOCK_XV        (1U << 15)
#define PCMCIA_SF_SOCK_YV        (1U << 16)
#define PCMCIA_SF_DATALOST       (1U << 17)
#define PCMCIA_SF_BAD_VCC_REQ    (1U << 18)
#define PCMCIA_SF_CSTSCHG        (1U << 19)
#define PCMCIA_SF_VPP_VALID      (1U << 20)
#define PCMCIA_SF_BVD1           (1U << 21)
#define PCMCIA_SF_BVD2           (1U << 22)

/* ---- Error codes for CIS walker and decoders ---- */

#define PCMCIA_ERR_OK            0U
#define PCMCIA_ERR_NULL          1U
#define PCMCIA_ERR_TRUNCATED     2U
#define PCMCIA_ERR_BAD_LENGTH    3U
#define PCMCIA_ERR_NO_END        4U
#define PCMCIA_ERR_TOO_MANY      5U
#define PCMCIA_ERR_NOT_FOUND     6U
#define PCMCIA_ERR_BAD_VALUE     7U

#define PCMCIA_SCRATCH_SIZE      4096U

/* ---- Static scratch buffer for wasm32 callers ---- */

static uint8_t g_scratch[PCMCIA_SCRATCH_SIZE];

/* ---- Static tables from base/busdrv/pccard/pcmcibus/tuples.c ---- */

static const uint8_t g_tpl_crc_list[] = {
    CISTPL_DEVICE,
    CISTPL_VERS_1,
    CISTPL_CONFIG,
    CISTPL_CFTABLE_ENTRY,
    CISTPL_MANFID,
    CISTPL_END
};

static const uint16_t g_crc16a[16] = {
    0000000, 0140301, 0140601, 0000500,
    0141401, 0001700, 0001200, 0141101,
    0143001, 0003300, 0003600, 0143501,
    0002400, 0142701, 0142201, 0002100
};

static const uint16_t g_crc16b[16] = {
    0000000, 0146001, 0154001, 0012000,
    0170001, 0036000, 0024000, 0162001,
    0120001, 0066000, 0074000, 0132001,
    0050000, 0116001, 0104001, 0043000
};

static const char g_hex_upper[16] = "0123456789ABCDEF";

/* ---- Internal freestanding string/byte helpers ---- */

static uint32_t copy_cstr(char *dst, uint32_t cap, const char *src) {
    uint32_t i = 0U;
    if (!dst || cap == 0U) {
        return 0U;
    }
    while (src && src[i] != '\0' && (i + 1U) < cap) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
    return i;
}

static uint32_t append_cstr(char *dst, uint32_t cap, uint32_t pos, const char *src) {
    uint32_t i = 0U;
    if (!dst || cap == 0U || pos >= cap) {
        return pos;
    }
    while (src && src[i] != '\0' && (pos + 1U) < cap) {
        dst[pos++] = src[i++];
    }
    dst[pos] = '\0';
    return pos;
}

static uint32_t append_ch(char *dst, uint32_t cap, uint32_t pos, char c) {
    if (!dst || cap == 0U || (pos + 1U) >= cap) {
        return pos;
    }
    dst[pos++] = c;
    dst[pos] = '\0';
    return pos;
}

static uint32_t append_hex16(char *dst, uint32_t cap, uint32_t pos, uint32_t val) {
    pos = append_ch(dst, cap, pos, g_hex_upper[(val >> 12) & 0x0FU]);
    pos = append_ch(dst, cap, pos, g_hex_upper[(val >> 8) & 0x0FU]);
    pos = append_ch(dst, cap, pos, g_hex_upper[(val >> 4) & 0x0FU]);
    pos = append_ch(dst, cap, pos, g_hex_upper[val & 0x0FU]);
    return pos;
}

static uint32_t filter_id_bytes(const uint8_t *in_buf, uint32_t in_len, char *out_buf, uint32_t out_cap) {
    uint32_t i;
    uint32_t o = 0U;
    if (!out_buf || out_cap == 0U) {
        return 0U;
    }
    if (!in_buf) {
        out_buf[0] = '\0';
        return 0U;
    }
    /* Combines PcmciaSubstituteUnderscore (tuples.c) and PcmciaFilterIdString (id.c). */
    for (i = 0U; i < in_len && (o + 1U) < out_cap; i++) {
        uint8_t ch = in_buf[i];
        if (ch == 0U) {
            break;
        }
        if (ch == ' ' || ch == ',') {
            out_buf[o++] = '_';
        } else if (ch >= 0x20U && ch < 0x7FU) {
            out_buf[o++] = (char)ch;
        }
    }
    out_buf[o] = '\0';
    return o;
}

/* ---- Exported scratch buffer accessors ---- */

WASM_EXPORT uint8_t *pcmcia_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t pcmcia_get_scratch_size(void) {
    return PCMCIA_SCRATCH_SIZE;
}

/* ---- Tuple classification and naming ---- */

WASM_EXPORT uint32_t pcmcia_cis_is_known_tuple(uint32_t code) {
    switch (code & 0xFFU) {
    case CISTPL_NULL:
    case CISTPL_DEVICE:
    case CISTPL_LONGLINK_A:
    case CISTPL_LONGLINK_C:
    case CISTPL_LINKTARGET:
    case CISTPL_NO_LINK:
    case CISTPL_VERS_1:
    case CISTPL_CONFIG:
    case CISTPL_CFTABLE_ENTRY:
    case CISTPL_DEVICE_OC:
    case CISTPL_MANFID:
    case CISTPL_FUNCID:
    case CISTPL_FUNCE:
    case CISTPL_END:
        return 1U;
    default:
        return 0U;
    }
}

WASM_EXPORT uint32_t pcmcia_cis_tuple_name(uint32_t code, char *out_buf, uint32_t out_cap) {
    const char *name;
    switch (code & 0xFFU) {
    case CISTPL_NULL:          name = "CISTPL_NULL"; break;
    case CISTPL_DEVICE:        name = "CISTPL_DEVICE"; break;
    case CISTPL_INDIRECT:      name = "CISTPL_INDIRECT"; break;
    case CISTPL_CONFIG_CB:     name = "CISTPL_CONFIG_CB"; break;
    case CISTPL_CFTABLE_ENTRY_CB: name = "CISTPL_CFTABLE_ENTRY_CB"; break;
    case CISTPL_LONGLINK_MFC:  name = "CISTPL_LONGLINK_MFC"; break;
    case CISTPL_CHECKSUM:      name = "CISTPL_CHECKSUM"; break;
    case CISTPL_LONGLINK_A:    name = "CISTPL_LONGLINK_A"; break;
    case CISTPL_LONGLINK_C:    name = "CISTPL_LONGLINK_C"; break;
    case CISTPL_LINKTARGET:    name = "CISTPL_LINKTARGET"; break;
    case CISTPL_NO_LINK:       name = "CISTPL_NO_LINK"; break;
    case CISTPL_VERS_1:        name = "CISTPL_VERS_1"; break;
    case CISTPL_ALTSTR:        name = "CISTPL_ALTSTR"; break;
    case CISTPL_DEVICE_A:      name = "CISTPL_DEVICE_A"; break;
    case CISTPL_CONFIG:        name = "CISTPL_CONFIG"; break;
    case CISTPL_CFTABLE_ENTRY: name = "CISTPL_CFTABLE_ENTRY"; break;
    case CISTPL_DEVICE_OC:     name = "CISTPL_DEVICE_OC"; break;
    case CISTPL_MANFID:        name = "CISTPL_MANFID"; break;
    case CISTPL_FUNCID:        name = "CISTPL_FUNCID"; break;
    case CISTPL_FUNCE:         name = "CISTPL_FUNCE"; break;
    case CISTPL_END:           name = "CISTPL_END"; break;
    default:                   name = "CISTPL_UNKNOWN"; break;
    }
    return copy_cstr(out_buf, out_cap, name);
}

/* ---- PcmciaQuickVerifyTupleChain (tuples.c:2634) ---- */

WASM_EXPORT uint32_t pcmcia_quick_verify_tuple_chain(const uint8_t *buf, uint32_t len) {
    uint32_t tuple_count = 0U;
    uint32_t offset = 0U;
    uint8_t code;
    uint8_t link;

    if (!buf || len < 2U) {
        return 0U;
    }

    code = buf[0];
    link = buf[1];

    while (code != CISTPL_END) {
        if (link == 0xFFU) {
            break;
        }
        if (code == CISTPL_NULL) {
            offset += 1U;
        } else if (code == CISTPL_NO_LINK) {
            offset += 2U;
        } else {
            offset += (uint32_t)link + 2U;
        }

        if (offset >= len) {
            return 0U;
        }

        tuple_count++;
        code = buf[offset];
        if (code == CISTPL_END) {
            break;
        }
        if ((offset + 1U) >= len) {
            return 0U;
        }
        link = buf[offset + 1U];
    }

    return (tuple_count > 0U) ? 1U : 0U;
}

/*
 * Walk and validate a PCMCIA CIS tuple stream.
 * Writes code, body offset, and body length for each tuple (excluding CISTPL_END).
 * Returns PCMCIA_ERR_OK on clean termination at CISTPL_END or link == 0xFF.
 * Note: CISTPL_NULL is a single 0x00 byte with no link byte (tuple.h NextTuple).
 */
WASM_EXPORT uint32_t pcmcia_cis_walk(
    const uint8_t *buf,
    uint32_t len,
    uint8_t *out_codes,
    uint32_t *out_body_offsets,
    uint32_t *out_body_lens,
    uint32_t max_entries,
    uint32_t *out_count
) {
    uint32_t offset = 0U;
    uint32_t count = 0U;

    if (out_count) {
        *out_count = 0U;
    }
    if (!buf) {
        return PCMCIA_ERR_NULL;
    }
    if (len == 0U) {
        return PCMCIA_ERR_TRUNCATED;
    }

    while (offset < len) {
        uint8_t code = buf[offset];
        uint8_t link;
        uint32_t body_off;
        uint32_t next_off;

        if (code == CISTPL_END) {
            if (out_count) {
                *out_count = count;
            }
            return PCMCIA_ERR_OK;
        }

        if (code == CISTPL_NULL) {
            if (count >= max_entries) {
                if (out_count) {
                    *out_count = count;
                }
                return PCMCIA_ERR_TOO_MANY;
            }
            if (out_codes) {
                out_codes[count] = CISTPL_NULL;
            }
            if (out_body_offsets) {
                out_body_offsets[count] = offset + 1U;
            }
            if (out_body_lens) {
                out_body_lens[count] = 0U;
            }
            count++;
            offset += 1U;
            continue;
        }

        if ((offset + 1U) >= len) {
            if (out_count) {
                *out_count = count;
            }
            return PCMCIA_ERR_TRUNCATED;
        }

        link = buf[offset + 1U];
        if (link == 0xFFU) {
            if (out_count) {
                *out_count = count;
            }
            return PCMCIA_ERR_OK;
        }

        body_off = offset + 2U;
        next_off = body_off + (uint32_t)link;
        if (next_off > len || next_off < body_off) {
            if (out_count) {
                *out_count = count;
            }
            return PCMCIA_ERR_BAD_LENGTH;
        }

        if (count >= max_entries) {
            if (out_count) {
                *out_count = count;
            }
            return PCMCIA_ERR_TOO_MANY;
        }
        if (out_codes) {
            out_codes[count] = code;
        }
        if (out_body_offsets) {
            out_body_offsets[count] = body_off;
        }
        if (out_body_lens) {
            out_body_lens[count] = (uint32_t)link;
        }
        count++;
        offset = next_off;
    }

    if (out_count) {
        *out_count = count;
    }
    return PCMCIA_ERR_NO_END;
}

/* Find the Nth occurrence (0-indexed) of a specific tuple code in a CIS buffer. */
WASM_EXPORT uint32_t pcmcia_cis_find_tuple(
    const uint8_t *buf,
    uint32_t len,
    uint32_t desired_code,
    uint32_t occurrence,
    uint32_t *out_body_offset,
    uint32_t *out_body_len
) {
    uint32_t offset = 0U;
    uint32_t seen = 0U;
    uint8_t target = (uint8_t)(desired_code & 0xFFU);

    if (out_body_offset) {
        *out_body_offset = 0U;
    }
    if (out_body_len) {
        *out_body_len = 0U;
    }
    if (!buf || len == 0U) {
        return PCMCIA_ERR_NULL;
    }

    while (offset < len) {
        uint8_t code = buf[offset];
        uint8_t link;
        uint32_t body_off;
        uint32_t next_off;

        if (code == CISTPL_END) {
            return PCMCIA_ERR_NOT_FOUND;
        }
        if (code == CISTPL_NULL) {
            if (target == CISTPL_NULL && seen == occurrence) {
                if (out_body_offset) {
                    *out_body_offset = offset + 1U;
                }
                if (out_body_len) {
                    *out_body_len = 0U;
                }
                return PCMCIA_ERR_OK;
            }
            if (target == CISTPL_NULL) {
                seen++;
            }
            offset += 1U;
            continue;
        }

        if ((offset + 1U) >= len) {
            return PCMCIA_ERR_TRUNCATED;
        }
        link = buf[offset + 1U];
        if (link == 0xFFU) {
            return PCMCIA_ERR_NOT_FOUND;
        }

        body_off = offset + 2U;
        next_off = body_off + (uint32_t)link;
        if (next_off > len || next_off < body_off) {
            return PCMCIA_ERR_BAD_LENGTH;
        }

        if (code == target) {
            if (seen == occurrence) {
                if (out_body_offset) {
                    *out_body_offset = body_off;
                }
                if (out_body_len) {
                    *out_body_len = (uint32_t)link;
                }
                return PCMCIA_ERR_OK;
            }
            seen++;
        }
        offset = next_off;
    }

    return PCMCIA_ERR_NOT_FOUND;
}

/* ---- GetCRC from base/busdrv/pccard/pcmcibus/tuples.c:1919 ---- */

WASM_EXPORT uint32_t pcmcia_cis_crc16(const uint8_t *buf, uint32_t len) {
    uint16_t crc = 0U;
    uint32_t offset = 0U;

    if (!buf || len == 0U) {
        return 0U;
    }

    while (offset < len) {
        uint8_t code = buf[offset];
        uint8_t link;
        uint32_t body_off;
        uint32_t next_off;
        uint32_t idx;

        if (code == CISTPL_END) {
            break;
        }
        if (code == CISTPL_NULL) {
            offset += 1U;
            continue;
        }
        if ((offset + 1U) >= len) {
            return 0U;
        }
        link = buf[offset + 1U];
        if (link == 0xFFU) {
            break;
        }
        body_off = offset + 2U;
        next_off = body_off + (uint32_t)link;
        if (next_off > len || next_off < body_off) {
            return 0U;
        }

        for (idx = 0U; g_tpl_crc_list[idx] != CISTPL_END; idx++) {
            if (code == g_tpl_crc_list[idx]) {
                uint32_t crc_len = (uint32_t)link;
                uint32_t i;

                if (code == CISTPL_VERS_1) {
                    uint32_t pos = 2U;
                    /* Include version bytes + manufacturer string + product string. */
                    if (crc_len < 2U) {
                        return 0U;
                    }
                    while (pos < crc_len && buf[body_off + pos] != 0U) {
                        pos++;
                    }
                    if (pos < crc_len) {
                        pos++;
                    }
                    while (pos < crc_len && buf[body_off + pos] != 0U) {
                        pos++;
                    }
                    if (pos < crc_len) {
                        pos++;
                    }
                    crc_len = pos;
                }

                if (crc_len >= MAX_TUPLE_DATA_LENGTH) {
                    return 0U;
                }

                for (i = 0U; i < crc_len; i++) {
                    uint8_t tmp = (uint8_t)(buf[body_off + i] ^ (uint8_t)(crc & 0xFFU));
                    crc = (uint16_t)((crc >> 8) ^ g_crc16a[tmp & 0x0FU] ^ g_crc16b[tmp >> 4]);
                }
                break;
            }
        }
        offset = next_off;
    }

    return (uint32_t)crc;
}

/* ---- CISTPL_MANFID decoder (tuples.c:2244) ---- */

WASM_EXPORT uint32_t pcmcia_decode_manfid(
    const uint8_t *body,
    uint32_t body_len,
    uint32_t *out_manf_code,
    uint32_t *out_card_id
) {
    if (out_manf_code) {
        *out_manf_code = 0U;
    }
    if (out_card_id) {
        *out_card_id = 0U;
    }
    if (!body) {
        return PCMCIA_ERR_NULL;
    }
    if (body_len < 4U) {
        return PCMCIA_ERR_BAD_LENGTH;
    }

    if (out_manf_code) {
        *out_manf_code = (uint32_t)body[0] | ((uint32_t)body[1] << 8);
    }
    if (out_card_id) {
        *out_card_id = (uint32_t)body[2] | ((uint32_t)body[3] << 8);
    }
    return PCMCIA_ERR_OK;
}

/* ---- CISTPL_FUNCID decoder (tuples.c:2238, tuple.h:296) ---- */

WASM_EXPORT uint32_t pcmcia_decode_funcid(
    const uint8_t *body,
    uint32_t body_len,
    uint32_t *out_func_code,
    uint32_t *out_sysinit_mask
) {
    if (out_func_code) {
        *out_func_code = PCCARD_TYPE_RESERVED;
    }
    if (out_sysinit_mask) {
        *out_sysinit_mask = 0U;
    }
    if (!body) {
        return PCMCIA_ERR_NULL;
    }
    if (body_len < 1U) {
        return PCMCIA_ERR_BAD_LENGTH;
    }

    if (out_func_code) {
        *out_func_code = (uint32_t)body[0];
    }
    if (out_sysinit_mask) {
        *out_sysinit_mask = (body_len >= 2U) ? (uint32_t)body[1] : 0U;
    }
    return PCMCIA_ERR_OK;
}

WASM_EXPORT uint32_t pcmcia_funcid_name(uint32_t func_code, char *out_buf, uint32_t out_cap) {
    const char *name;
    switch (func_code & 0xFFU) {
    case PCCARD_TYPE_MULTIFUNCTION:  name = "MULTIFUNCTION"; break;
    case PCCARD_TYPE_MEMORY:         name = "MEMORY"; break;
    case PCCARD_TYPE_SERIAL:         name = "SERIAL"; break;
    case PCCARD_TYPE_PARALLEL:       name = "PARALLEL"; break;
    case PCCARD_TYPE_ATA:            name = "DISK"; break;
    case PCCARD_TYPE_VIDEO:          name = "VIDEO"; break;
    case PCCARD_TYPE_NETWORK:        name = "NETWORK"; break;
    case PCCARD_TYPE_AIMS:           name = "AIMS"; break;
    case PCCARD_TYPE_SCSI_BRIDGE:    name = "SCSI"; break;
    case PCCARD_TYPE_SECURITY:       name = "SECURITY"; break;
    case PCCARD_TYPE_MULTIFUNCTION3: name = "MULTIFUNCTION3"; break;
    case PCCARD_TYPE_FLASH_MEMORY:   name = "FLASH_MEMORY"; break;
    case PCCARD_TYPE_MODEM:          name = "MODEM"; break;
    default:                         name = "UNKNOWN"; break;
    }
    return copy_cstr(out_buf, out_cap, name);
}

/* Compatible ID table from base/busdrv/pccard/pcmcibus/id.c:76 */
WASM_EXPORT uint32_t pcmcia_funcid_compat_id(uint32_t func_code, char *out_buf, uint32_t out_cap) {
    const char *cid;
    switch (func_code & 0xFFU) {
    case PCCARD_TYPE_ATA:            cid = "*PNP0600"; break;
    case PCCARD_TYPE_MULTIFUNCTION3: cid = "*PNP0D00"; break;
    case PCCARD_TYPE_MODEM:          cid = "*PNPC200"; break;
    default:                         cid = ""; break;
    }
    return copy_cstr(out_buf, out_cap, cid);
}

/* ---- CISTPL_VERS_1 string extractor (tuples.c:2139) ---- */

WASM_EXPORT uint32_t pcmcia_decode_vers1(
    const uint8_t *body,
    uint32_t body_len,
    uint32_t *out_major,
    uint32_t *out_minor,
    char *out_str_buf,
    uint32_t out_str_cap,
    uint32_t *out_offsets,
    uint32_t *out_count
) {
    uint32_t pos = 2U;
    uint32_t out_pos = 0U;
    uint32_t count = 0U;

    if (out_major) {
        *out_major = 0U;
    }
    if (out_minor) {
        *out_minor = 0U;
    }
    if (out_count) {
        *out_count = 0U;
    }
    if (out_str_buf && out_str_cap > 0U) {
        out_str_buf[0] = '\0';
    }
    if (!body) {
        return PCMCIA_ERR_NULL;
    }
    if (body_len < 2U) {
        return PCMCIA_ERR_BAD_LENGTH;
    }

    if (out_major) {
        *out_major = (uint32_t)body[0];
    }
    if (out_minor) {
        *out_minor = (uint32_t)body[1];
    }

    while (pos < body_len && count < PCMCIA_VERS1_MAX_STRINGS) {
        uint32_t start_out = out_pos;
        if (body[pos] == 0xFFU) {
            break;
        }
        if (out_offsets) {
            out_offsets[count] = start_out;
        }
        while (pos < body_len && body[pos] != 0x00U && body[pos] != 0xFFU) {
            uint8_t ch = body[pos++];
            if (out_str_buf && (out_pos + 1U) < out_str_cap) {
                if (ch >= 0x20U && ch < 0x7FU) {
                    out_str_buf[out_pos++] = (char)ch;
                } else {
                    out_str_buf[out_pos++] = '?';
                }
            }
        }
        if (out_str_buf && out_str_cap > 0U) {
            if (out_pos < out_str_cap) {
                out_str_buf[out_pos++] = '\0';
            } else {
                out_str_buf[out_str_cap - 1U] = '\0';
            }
        }
        count++;
        if (pos < body_len && body[pos] == 0xFFU) {
            break;
        }
        if (pos < body_len && body[pos] == 0x00U) {
            pos++;
        }
    }

    if (out_count) {
        *out_count = count;
    }
    return PCMCIA_ERR_OK;
}

/* ---- String sanitization helpers (tuples.c:1290, id.c:878) ---- */

WASM_EXPORT uint32_t pcmcia_substitute_underscore(uint8_t *buf, uint32_t max_len) {
    uint32_t i;
    uint32_t replaced = 0U;
    if (!buf) {
        return 0U;
    }
    for (i = 0U; i < max_len && buf[i] != 0U; i++) {
        if (buf[i] == ' ' || buf[i] == ',') {
            buf[i] = '_';
            replaced++;
        }
    }
    return replaced;
}

WASM_EXPORT uint32_t pcmcia_filter_id_string(
    const uint8_t *in_buf,
    uint32_t in_len,
    char *out_buf,
    uint32_t out_cap
) {
    return filter_id_bytes(in_buf, in_len, out_buf, out_cap);
}

/* ---- CardBus / ExCA socket status decoders (cb.h, exca.h) ---- */

WASM_EXPORT uint32_t pcmcia_decode_cb_socket_state(uint32_t skt_state, uint32_t *out_flags) {
    uint32_t f = 0U;
    uint32_t ccd = skt_state & SKTSTATE_CCD_MASK;

    if (skt_state & SKTSTATE_CSTSCHG)    { f |= PCMCIA_SF_CSTSCHG; }
    if (skt_state & SKTSTATE_CCD1)       { f |= PCMCIA_SF_CD1; }
    if (skt_state & SKTSTATE_CCD2)       { f |= PCMCIA_SF_CD2; }
    if (skt_state & SKTSTATE_CBCARD)     { f |= PCMCIA_SF_CARDBUS; }
    if (skt_state & SKTSTATE_R2CARD)     { f |= PCMCIA_SF_CARD16; }
    if (skt_state & SKTSTATE_NOTACARD)   { f |= PCMCIA_SF_NOT_A_CARD; }
    if (skt_state & SKTSTATE_POWERCYCLE) { f |= PCMCIA_SF_POWERED; }
    if (skt_state & SKTSTATE_CARDINT)    { f |= PCMCIA_SF_READY; }
    if (skt_state & SKTSTATE_DATALOST)   { f |= PCMCIA_SF_DATALOST; }
    if (skt_state & SKTSTATE_BADVCCREQ)  { f |= PCMCIA_SF_BAD_VCC_REQ; }
    if (skt_state & SKTSTATE_5VCARD)     { f |= PCMCIA_SF_CARD_5V; }
    if (skt_state & SKTSTATE_3VCARD)     { f |= PCMCIA_SF_CARD_3V; }
    if (skt_state & SKTSTATE_XVCARD)     { f |= PCMCIA_SF_CARD_XV; }
    if (skt_state & SKTSTATE_YVCARD)     { f |= PCMCIA_SF_CARD_YV; }
    if (skt_state & SKTSTATE_5VSOCKET)   { f |= PCMCIA_SF_SOCK_5V; }
    if (skt_state & SKTSTATE_3VSOCKET)   { f |= PCMCIA_SF_SOCK_3V; }
    if (skt_state & SKTSTATE_XVSOCKET)   { f |= PCMCIA_SF_SOCK_XV; }
    if (skt_state & SKTSTATE_YVSOCKET)   { f |= PCMCIA_SF_SOCK_YV; }

    /* In CardBus SKTSTATE, CD1/CD2 are active-low: both 0 means a card is seated. */
    if (ccd == 0U && !(skt_state & SKTSTATE_NOTACARD)) {
        f |= PCMCIA_SF_CARD_PRESENT;
    }

    if (out_flags) {
        *out_flags = f;
    }
    return f;
}

WASM_EXPORT uint32_t pcmcia_decode_exca_status(uint32_t iface_status, uint32_t *out_flags) {
    uint32_t f = PCMCIA_SF_CARD16;
    uint32_t s = iface_status & 0xFFU;

    if (s & IFS_BVD1)           { f |= PCMCIA_SF_BVD1; }
    if (s & IFS_BVD2)           { f |= PCMCIA_SF_BVD2; }
    if (s & IFS_CD1)            { f |= PCMCIA_SF_CD1; }
    if (s & IFS_CD2)            { f |= PCMCIA_SF_CD2; }
    if (s & IFS_WP)             { f |= PCMCIA_SF_WRITE_PROTECT; }
    if (s & IFS_RDYBSY)         { f |= PCMCIA_SF_READY; }
    if (s & IFS_CARDPWR_ACTIVE) { f |= PCMCIA_SF_POWERED; }
    if (s & IFS_VPP_VALID)      { f |= PCMCIA_SF_VPP_VALID; }

    /* In 16-bit ExCA PCIC_STATUS, both CD1 and CD2 asserted means a card is seated. */
    if ((s & IFS_CD_MASK) == IFS_CD_MASK) {
        f |= PCMCIA_SF_CARD_PRESENT;
    }

    if (out_flags) {
        *out_flags = f;
    }
    return f;
}

WASM_EXPORT uint32_t pcmcia_decode_socket_status(
    uint32_t is_cardbus,
    uint32_t raw_state,
    uint32_t *out_flags
) {
    if (is_cardbus) {
        return pcmcia_decode_cb_socket_state(raw_state, out_flags);
    }
    return pcmcia_decode_exca_status(raw_state, out_flags);
}

/* ---- PCMCIA Hardware ID formatter (id.c:150-200) ---- */

static uint32_t format_hwid_common(
    const uint8_t *mfg,
    uint32_t mfg_len,
    const uint8_t *prod,
    uint32_t prod_len,
    uint32_t id_val,
    uint32_t is_manfid_pair,
    char *out_buf,
    uint32_t out_cap
) {
    char mfg_clean[MAX_MANFID_LENGTH];
    char prod_clean[MAX_IDENT_LENGTH];
    uint32_t mlen;
    uint32_t plen;
    uint32_t pos = 0U;

    if (!out_buf || out_cap == 0U) {
        return 0U;
    }
    out_buf[0] = '\0';

    mlen = filter_id_bytes(mfg, mfg_len, mfg_clean, MAX_MANFID_LENGTH);
    plen = filter_id_bytes(prod, prod_len, prod_clean, MAX_IDENT_LENGTH);

    pos = append_cstr(out_buf, out_cap, pos, "PCMCIA\\");
    if (mlen == 0U) {
        pos = append_cstr(out_buf, out_cap, pos, "UNKNOWN_MANUFACTURER");
    } else {
        pos = append_cstr(out_buf, out_cap, pos, mfg_clean);
        pos = append_ch(out_buf, out_cap, pos, '-');
        if (plen > 0U) {
            pos = append_cstr(out_buf, out_cap, pos, prod_clean);
        }
    }
    pos = append_ch(out_buf, out_cap, pos, '-');
    if (is_manfid_pair) {
        pos = append_hex16(out_buf, out_cap, pos, (id_val >> 16) & 0xFFFFU);
        pos = append_hex16(out_buf, out_cap, pos, id_val & 0xFFFFU);
    } else {
        pos = append_hex16(out_buf, out_cap, pos, id_val & 0xFFFFU);
    }
    return pos;
}

WASM_EXPORT uint32_t pcmcia_format_hardware_id(
    const uint8_t *mfg,
    uint32_t mfg_len,
    const uint8_t *prod,
    uint32_t prod_len,
    uint32_t crc16,
    char *out_buf,
    uint32_t out_cap
) {
    return format_hwid_common(mfg, mfg_len, prod, prod_len, crc16 & 0xFFFFU, 0U, out_buf, out_cap);
}

WASM_EXPORT uint32_t pcmcia_format_manfid_hwid(
    const uint8_t *mfg,
    uint32_t mfg_len,
    const uint8_t *prod,
    uint32_t prod_len,
    uint32_t manf_code,
    uint32_t card_id,
    char *out_buf,
    uint32_t out_cap
) {
    uint32_t packed = ((manf_code & 0xFFFFU) << 16) | (card_id & 0xFFFFU);
    return format_hwid_common(mfg, mfg_len, prod, prod_len, packed, 1U, out_buf, out_cap);
}
