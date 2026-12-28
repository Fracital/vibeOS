/*
 * NT 5.1 (Windows XP SP1) IPsec Driver (ipsec.sys / net/tcpip/driver/ipsec/sys)
 * core SA slot table, RFC 2401/2402/2406 64-bit sliding anti-replay window,
 * AH/ESP header and trailer encode/decode with padding validator, and IPsec
 * filter/policy matcher ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tcpip/driver/ipsec/sys/globals.h:
 *       REPLAY_WINDOW_SIZE (64), TRUNCATED_HASH_LEN (12), NUM_EXTRA (2),
 *       FLAGS_SA_OUTBOUND (0x02), FLAGS_SA_TUNNEL (0x04),
 *       FLAGS_SA_REPLAY (0x08), FLAGS_SA_EXPIRED (0x00100000),
 *       FLAGS_SA_DISABLE_ANTI_REPLAY_CHECK (0x08000000),
 *       FLAGS_SA_DISABLE_LIFETIME_CHECK (0x10000000),
 *       SA_STATE (STATE_SA_CREATED=1..STATE_SA_ZOMBIE=5),
 *       SA_TABLE_ENTRY, FILTER.
 *   - net/tcpip/driver/ipsec/sys/ah.h, ah.c:
 *       MD5DIGESTLEN (16), SHADIGESTLEN (20), struct _AH (12 bytes fixed),
 *       auth_algorithms[] (0=null, 1=hmac-md5, 2=hmac-sha1).
 *   - net/tcpip/driver/ipsec/sys/esp.h, esp.c:
 *       DES_BLOCKLEN (8), conf_algorithms[] (0=null, 1=des, 2=des, 3=3des),
 *       IPSecEncryptBuffer(), IPSecDecryptBuffer().
 *   - net/tcpip/driver/ipsec/sys/ipsec.c:
 *       IPSecChkReplayWindow() (line 2122) with REPLAY_WINDOW_SIZE=64.
 *       Note: NT 5.1 uses (1l << diff) (32-bit shift); this port uses proper
 *       lo/hi 32-bit halves to implement a true 64-bit sliding window.
 *   - net/tcpip/driver/ipsec/sys/ipseceng.h:
 *       IPSEC_ISAKMP_PORT (500), IPSEC_KERBEROS_PORT (88), IPSEC_LDAP_PORT (389).
 *   - net/tcpip/driver/ipsec/sys/iperrs.mc:
 *       IPSEC_INVALID_REPLAY_WINDOW1 (703), IPSEC_INVALID_REPLAY_WINDOW2 (704),
 *       IPSEC_DUPE_PACKET (705).
 *   - net/tcpip/driver/ipsec/sys/filter.c, macros.h:
 *       FILTER_PROTO_ANY (0), FILTER_PROTO_ICMP (1), FILTER_PROTO_TCP (6),
 *       FILTER_PROTO_UDP (17), FILTER_FLAGS_INBOUND/OUTBOUND/PASS_THRU/DROP.
 *   - net/tcpip/driver/ipsec/sys/saapi.c:
 *       IPSecLookupSABySPI(), IPSEC_AH_*, IPSEC_ESP_*.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported parameters use uint32_t to avoid signext i8 ABI issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 constants (globals.h, ah.h, esp.h, ipseceng.h, macros.h) ---- */

#define IPSEC_VERSION_NT51_SP1         0x05010001U

#define IPSEC_PROTO_ESP                50U
#define IPSEC_PROTO_AH                 51U

#define IPSEC_MODE_TRANSPORT           0U
#define IPSEC_MODE_TUNNEL              1U

/* Authentication algorithms (ah.c auth_algorithms[]) */
#define IPSEC_AUTH_NONE                0U
#define IPSEC_AUTH_MD5                 1U
#define IPSEC_AUTH_SHA1                2U
#define IPSEC_AUTH_MAX                 3U

/* Confidentiality algorithms (esp.c conf_algorithms[]) */
#define IPSEC_CONF_NONE                0U
#define IPSEC_CONF_DES                 1U
#define IPSEC_CONF_3DES                3U
#define IPSEC_CONF_MAX                 4U

/* Digest and block lengths (ah.h, globals.h) */
#define IPSEC_MD5_DIGEST_LEN           16U
#define IPSEC_SHA1_DIGEST_LEN          20U
#define IPSEC_TRUNCATED_HASH_LEN       12U /* 96-bit ICV */
#define IPSEC_DES_BLOCKLEN             8U
#define IPSEC_NUM_EXTRA                2U  /* padlen + next_header */
#define IPSEC_REPLAY_WINDOW_SIZE       64U
#define IPSEC_IPV4_HDR_LEN             20U
#define IPSEC_AH_FIXED_HDR_LEN         12U
#define IPSEC_ESP_FIXED_HDR_LEN        8U

/* SA Flags (globals.h) */
#define FLAGS_SA_OUTBOUND              0x00000002U
#define FLAGS_SA_TUNNEL                0x00000004U
#define FLAGS_SA_REPLAY                0x00000008U
#define FLAGS_SA_EXPIRED               0x00100000U
#define FLAGS_SA_DISABLE_REPLAY_CHECK  0x08000000U
#define FLAGS_SA_DISABLE_LIFETIME_CHK  0x10000000U

/* SA States (globals.h SA_STATE) */
#define STATE_SA_CREATED               1U
#define STATE_SA_LARVAL                2U
#define STATE_SA_ASSOCIATED            3U
#define STATE_SA_ACTIVE                4U
#define STATE_SA_ZOMBIE                5U

/* Anti-replay return codes (mirrors iperrs.mc) */
#define IPSEC_REPLAY_OK                0U
#define IPSEC_REPLAY_INVALID_START     1U /* IPSEC_INVALID_REPLAY_WINDOW1 */
#define IPSEC_REPLAY_TOO_OLD           2U /* IPSEC_INVALID_REPLAY_WINDOW2 */
#define IPSEC_REPLAY_DUPLICATE         3U /* IPSEC_DUPE_PACKET */

/* Codec error codes */
#define IPSEC_CODEC_OK                 0U
#define IPSEC_CODEC_ERR_RANGE          1U
#define IPSEC_CODEC_ERR_LEN            2U
#define IPSEC_CODEC_ERR_RESERVED       3U
#define IPSEC_CODEC_ERR_ALIGN          4U
#define IPSEC_CODEC_ERR_PAD_LEN        5U
#define IPSEC_CODEC_ERR_PAD_BYTES      6U

/* Filter directions and actions (filter.c / macros.h) */
#define IPSEC_DIR_ANY                  0U
#define IPSEC_DIR_IN                   1U
#define IPSEC_DIR_OUT                  2U

#define IPSEC_ACTION_PASS              0U /* FILTER_FLAGS_PASS_THRU */
#define IPSEC_ACTION_BLOCK             1U /* FILTER_FLAGS_DROP */
#define IPSEC_ACTION_NEGOTIATE         2U /* default IPsec policy */

/* Exempt ports in host byte order (ipseceng.h) */
#define IPSEC_PORT_ISAKMP              500U
#define IPSEC_PORT_KERBEROS            88U
#define IPSEC_PORT_LDAP                389U

/* Table capacities */
#define IPSEC_MAX_SAS                  32U
#define IPSEC_MAX_FILTERS              32U
#define IPSEC_PKT_BUF_SIZE             2048U
#define IPSEC_INVALID_INDEX            0xFFFFFFFFU

/* SA field IDs for ipsec_sa_get_field */
#define SA_FIELD_SPI                   0U
#define SA_FIELD_DEST_ADDR             1U
#define SA_FIELD_PROTO                 2U
#define SA_FIELD_MODE                  3U
#define SA_FIELD_AUTH_ALGO             4U
#define SA_FIELD_CONF_ALGO             5U
#define SA_FIELD_FLAGS                 6U
#define SA_FIELD_STATE                 7U
#define SA_FIELD_REPLAY_START          8U
#define SA_FIELD_REPLAY_LAST_SEQ       9U
#define SA_FIELD_REPLAY_BITMAP_LO      10U
#define SA_FIELD_REPLAY_BITMAP_HI      11U
#define SA_FIELD_REPLAY_SEND_SEQ       12U
#define SA_FIELD_BYTES_LO              13U
#define SA_FIELD_BYTES_HI              14U
#define SA_FIELD_PACKETS               15U
#define SA_FIELD_LIFETIME_BYTES        16U
#define SA_FIELD_LIFETIME_PKTS         17U
#define SA_FIELD_TRUNCATED_LEN         18U
#define SA_FIELD_TUNNEL_SRC            19U
#define SA_FIELD_TUNNEL_DST            20U
#define SA_FIELD_OVERHEAD              21U

/* Decoded header field IDs for ipsec_decoded_get */
#define DEC_FIELD_AH_NEXT              0U
#define DEC_FIELD_AH_LEN_FIELD         1U
#define DEC_FIELD_AH_TOTAL_BYTES       2U
#define DEC_FIELD_AH_ICV_LEN           3U
#define DEC_FIELD_AH_SPI               4U
#define DEC_FIELD_AH_SEQ               5U
#define DEC_FIELD_ESP_SPI              6U
#define DEC_FIELD_ESP_SEQ              7U
#define DEC_FIELD_ESP_PAD_LEN          8U
#define DEC_FIELD_ESP_NEXT_HDR         9U
#define DEC_FIELD_ESP_PAYLOAD_LEN      10U

/* ---- Static helpers (no libc / no memcpy / no memset) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint32_t read_be32(const uint8_t *p) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static void write_be32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 24) & 0xFFU);
    p[1] = (uint8_t)((v >> 16) & 0xFFU);
    p[2] = (uint8_t)((v >> 8)  & 0xFFU);
    p[3] = (uint8_t)(v & 0xFFU);
}

static uint32_t read_be16(const uint8_t *p) {
    return ((uint32_t)p[0] << 8) | ((uint32_t)p[1]);
}

static uint32_t popcount32(uint32_t v) {
    uint32_t c = 0U;
    while (v != 0U) {
        v &= (v - 1U);
        c++;
    }
    return c;
}

/* ---- 64-bit sliding anti-replay window helper (lo/hi 32-bit halves) ---- */

typedef struct {
    uint32_t start_seq;
    uint32_t last_seq;
    uint32_t bitmap_lo;
    uint32_t bitmap_hi;
} replay_window_t;

static void replay_shift_left(replay_window_t *w, uint32_t diff) {
    if (diff == 0U) {
        return;
    }
    if (diff < 32U) {
        w->bitmap_hi = (w->bitmap_hi << diff) | (w->bitmap_lo >> (32U - diff));
        w->bitmap_lo = (w->bitmap_lo << diff);
    } else if (diff < 64U) {
        w->bitmap_hi = (w->bitmap_lo << (diff - 32U));
        w->bitmap_lo = 0U;
    } else {
        w->bitmap_hi = 0U;
        w->bitmap_lo = 0U;
    }
}

static uint32_t replay_check_and_update(replay_window_t *w, uint32_t seq) {
    uint32_t diff;
    uint32_t mask;

    /* Mirrors IPSecChkReplayWindow (ipsec.c:2161) */
    if (seq == w->start_seq) {
        return IPSEC_REPLAY_INVALID_START;
    }

    if (seq > w->last_seq) {
        diff = seq - w->last_seq;
        if (diff < IPSEC_REPLAY_WINDOW_SIZE) {
            replay_shift_left(w, diff);
            w->bitmap_lo |= 1U;
        } else {
            w->bitmap_hi = 0U;
            w->bitmap_lo = 1U;
        }
        w->last_seq = seq;
        return IPSEC_REPLAY_OK;
    }

    diff = w->last_seq - seq;
    if (diff >= IPSEC_REPLAY_WINDOW_SIZE) {
        return IPSEC_REPLAY_TOO_OLD;
    }

    if (diff < 32U) {
        mask = 1U << diff;
        if ((w->bitmap_lo & mask) != 0U) {
            return IPSEC_REPLAY_DUPLICATE;
        }
        w->bitmap_lo |= mask;
    } else {
        mask = 1U << (diff - 32U);
        if ((w->bitmap_hi & mask) != 0U) {
            return IPSEC_REPLAY_DUPLICATE;
        }
        w->bitmap_hi |= mask;
    }

    return IPSEC_REPLAY_OK;
}

/* ---- SA slot table (up to 32 SAs) ---- */

typedef struct {
    uint32_t in_use;
    uint32_t spi;
    uint32_t dest_addr;
    uint32_t proto;
    uint32_t mode;
    uint32_t auth_algo;
    uint32_t conf_algo;
    uint32_t flags;
    uint32_t state;
    uint32_t tunnel_src;
    uint32_t tunnel_dst;
    uint32_t truncated_len;
    replay_window_t replay;
    uint32_t send_seq;
    uint32_t bytes_lo;
    uint32_t bytes_hi;
    uint32_t packets;
    uint32_t lifetime_bytes;
    uint32_t lifetime_pkts;
} sa_slot_t;

/* ---- Filter table (up to 32 filters) ---- */

typedef struct {
    uint32_t in_use;
    uint32_t src_ip;
    uint32_t src_mask;
    uint32_t dst_ip;
    uint32_t dst_mask;
    uint32_t src_port;
    uint32_t dst_port;
    uint32_t proto;
    uint32_t direction;
    uint32_t action;
    uint32_t specificity;
} filter_slot_t;

/* ---- Static module state (wasm32 64 KiB stack friendly) ---- */

static sa_slot_t       g_sas[IPSEC_MAX_SAS];
static filter_slot_t   g_filters[IPSEC_MAX_FILTERS];
static replay_window_t g_replay_win;
static uint8_t         g_pkt_buf[IPSEC_PKT_BUF_SIZE];
static uint32_t        g_decoded[11];
static uint32_t        g_last_filter_slot;
static uint32_t        g_last_filter_score;
static uint32_t        g_last_filter_action;

/* ---- Internal helpers ---- */

static uint32_t calc_sa_overhead(const sa_slot_t *sa) {
    uint32_t oh = 0U;
    if (sa->proto == IPSEC_PROTO_AH) {
        oh += IPSEC_AH_FIXED_HDR_LEN + sa->truncated_len;
    } else if (sa->proto == IPSEC_PROTO_ESP) {
        oh += IPSEC_ESP_FIXED_HDR_LEN;
        if (sa->conf_algo != IPSEC_CONF_NONE) {
            oh += IPSEC_DES_BLOCKLEN; /* IV */
        }
        oh += IPSEC_DES_BLOCKLEN; /* max padding */
        oh += IPSEC_NUM_EXTRA;    /* padlen + next_header */
        if (sa->auth_algo != IPSEC_AUTH_NONE) {
            oh += sa->truncated_len;
        }
    }
    if (sa->mode == IPSEC_MODE_TUNNEL) {
        oh += IPSEC_IPV4_HDR_LEN;
    }
    return oh;
}

static uint32_t calc_filter_specificity(const filter_slot_t *f) {
    uint32_t score = popcount32(f->src_mask) + popcount32(f->dst_mask);
    if (f->proto != 0U) {
        score += 16U;
    }
    if (f->src_port != 0U) {
        score += 8U;
    }
    if (f->dst_port != 0U) {
        score += 8U;
    }
    return score;
}

/* ---- Exported general helpers ---- */

WASM_EXPORT uint32_t ipsec_version(void) {
    return IPSEC_VERSION_NT51_SP1;
}

WASM_EXPORT uint32_t ipsec_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_pkt_buf;
}

WASM_EXPORT uint32_t ipsec_buf_size(void) {
    return IPSEC_PKT_BUF_SIZE;
}

WASM_EXPORT uint32_t ipsec_decoded_get(uint32_t field_id) {
    if (field_id >= 11U) {
        return IPSEC_INVALID_INDEX;
    }
    return g_decoded[field_id];
}

WASM_EXPORT uint32_t ipsec_is_exempt_port(uint32_t port) {
    if (port == IPSEC_PORT_ISAKMP ||
        port == IPSEC_PORT_KERBEROS ||
        port == IPSEC_PORT_LDAP) {
        return 1U;
    }
    return 0U;
}

/* ---- Exported SA table API ---- */

WASM_EXPORT void ipsec_sa_reset(void) {
    zero_bytes((uint8_t *)g_sas, (uint32_t)sizeof(g_sas));
}

WASM_EXPORT void ipsec_filter_reset(void) {
    zero_bytes((uint8_t *)g_filters, (uint32_t)sizeof(g_filters));
    g_last_filter_slot = IPSEC_INVALID_INDEX;
    g_last_filter_score = 0U;
    g_last_filter_action = IPSEC_INVALID_INDEX;
}

WASM_EXPORT void ipsec_replay_reset(uint32_t start_seq) {
    g_replay_win.start_seq = start_seq;
    g_replay_win.last_seq = start_seq;
    g_replay_win.bitmap_lo = 0U;
    g_replay_win.bitmap_hi = 0U;
}

WASM_EXPORT void ipsec_reset(void) {
    ipsec_sa_reset();
    ipsec_filter_reset();
    ipsec_replay_reset(0U);
    zero_bytes(g_pkt_buf, IPSEC_PKT_BUF_SIZE);
    zero_bytes((uint8_t *)g_decoded, (uint32_t)sizeof(g_decoded));
}

WASM_EXPORT uint32_t ipsec_sa_add(
    uint32_t spi,
    uint32_t dest_addr,
    uint32_t proto,
    uint32_t mode,
    uint32_t auth_algo,
    uint32_t conf_algo,
    uint32_t flags,
    uint32_t lifetime_bytes,
    uint32_t lifetime_pkts
) {
    uint32_t i;
    uint32_t free_slot = IPSEC_INVALID_INDEX;

    if (spi == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    if (proto != IPSEC_PROTO_AH && proto != IPSEC_PROTO_ESP) {
        return IPSEC_INVALID_INDEX;
    }
    if (mode != IPSEC_MODE_TRANSPORT && mode != IPSEC_MODE_TUNNEL) {
        return IPSEC_INVALID_INDEX;
    }
    if (auth_algo >= IPSEC_AUTH_MAX) {
        return IPSEC_INVALID_INDEX;
    }
    if (conf_algo != IPSEC_CONF_NONE &&
        conf_algo != IPSEC_CONF_DES &&
        conf_algo != IPSEC_CONF_3DES) {
        return IPSEC_INVALID_INDEX;
    }
    if (proto == IPSEC_PROTO_AH && auth_algo == IPSEC_AUTH_NONE) {
        return IPSEC_INVALID_INDEX;
    }

    for (i = 0U; i < IPSEC_MAX_SAS; i++) {
        if (g_sas[i].in_use != 0U) {
            if (g_sas[i].spi == spi &&
                g_sas[i].dest_addr == dest_addr &&
                g_sas[i].proto == proto) {
                return IPSEC_INVALID_INDEX;
            }
        } else if (free_slot == IPSEC_INVALID_INDEX) {
            free_slot = i;
        }
    }

    if (free_slot == IPSEC_INVALID_INDEX) {
        return IPSEC_INVALID_INDEX;
    }

    zero_bytes((uint8_t *)&g_sas[free_slot], (uint32_t)sizeof(sa_slot_t));
    g_sas[free_slot].in_use = 1U;
    g_sas[free_slot].spi = spi;
    g_sas[free_slot].dest_addr = dest_addr;
    g_sas[free_slot].proto = proto;
    g_sas[free_slot].mode = mode;
    g_sas[free_slot].auth_algo = auth_algo;
    g_sas[free_slot].conf_algo = conf_algo;
    g_sas[free_slot].flags = flags | ((mode == IPSEC_MODE_TUNNEL) ? FLAGS_SA_TUNNEL : 0U);
    g_sas[free_slot].state = STATE_SA_ACTIVE;
    g_sas[free_slot].truncated_len =
        (auth_algo != IPSEC_AUTH_NONE) ? IPSEC_TRUNCATED_HASH_LEN : 0U;
    g_sas[free_slot].lifetime_bytes = lifetime_bytes;
    g_sas[free_slot].lifetime_pkts = lifetime_pkts;
    return free_slot;
}

WASM_EXPORT uint32_t ipsec_sa_set_tunnel(
    uint32_t slot,
    uint32_t src_tunnel_addr,
    uint32_t dst_tunnel_addr
) {
    if (slot >= IPSEC_MAX_SAS || g_sas[slot].in_use == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    g_sas[slot].tunnel_src = src_tunnel_addr;
    g_sas[slot].tunnel_dst = dst_tunnel_addr;
    g_sas[slot].mode = IPSEC_MODE_TUNNEL;
    g_sas[slot].flags |= FLAGS_SA_TUNNEL;
    return 0U;
}

WASM_EXPORT uint32_t ipsec_sa_delete(uint32_t slot) {
    if (slot >= IPSEC_MAX_SAS || g_sas[slot].in_use == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    zero_bytes((uint8_t *)&g_sas[slot], (uint32_t)sizeof(sa_slot_t));
    return 0U;
}

WASM_EXPORT uint32_t ipsec_sa_lookup(
    uint32_t spi,
    uint32_t dest_addr,
    uint32_t proto
) {
    uint32_t i;
    for (i = 0U; i < IPSEC_MAX_SAS; i++) {
        if (g_sas[i].in_use != 0U &&
            g_sas[i].spi == spi &&
            g_sas[i].dest_addr == dest_addr &&
            g_sas[i].proto == proto) {
            return i;
        }
    }
    return IPSEC_INVALID_INDEX;
}

WASM_EXPORT uint32_t ipsec_sa_count(void) {
    uint32_t i;
    uint32_t n = 0U;
    for (i = 0U; i < IPSEC_MAX_SAS; i++) {
        if (g_sas[i].in_use != 0U) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT uint32_t ipsec_sa_get_field(uint32_t slot, uint32_t field_id) {
    const sa_slot_t *sa;
    if (slot >= IPSEC_MAX_SAS || g_sas[slot].in_use == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    sa = &g_sas[slot];
    switch (field_id) {
        case SA_FIELD_SPI:              return sa->spi;
        case SA_FIELD_DEST_ADDR:        return sa->dest_addr;
        case SA_FIELD_PROTO:            return sa->proto;
        case SA_FIELD_MODE:             return sa->mode;
        case SA_FIELD_AUTH_ALGO:        return sa->auth_algo;
        case SA_FIELD_CONF_ALGO:        return sa->conf_algo;
        case SA_FIELD_FLAGS:            return sa->flags;
        case SA_FIELD_STATE:            return sa->state;
        case SA_FIELD_REPLAY_START:     return sa->replay.start_seq;
        case SA_FIELD_REPLAY_LAST_SEQ:  return sa->replay.last_seq;
        case SA_FIELD_REPLAY_BITMAP_LO: return sa->replay.bitmap_lo;
        case SA_FIELD_REPLAY_BITMAP_HI: return sa->replay.bitmap_hi;
        case SA_FIELD_REPLAY_SEND_SEQ:  return sa->send_seq;
        case SA_FIELD_BYTES_LO:         return sa->bytes_lo;
        case SA_FIELD_BYTES_HI:         return sa->bytes_hi;
        case SA_FIELD_PACKETS:          return sa->packets;
        case SA_FIELD_LIFETIME_BYTES:   return sa->lifetime_bytes;
        case SA_FIELD_LIFETIME_PKTS:    return sa->lifetime_pkts;
        case SA_FIELD_TRUNCATED_LEN:    return sa->truncated_len;
        case SA_FIELD_TUNNEL_SRC:       return sa->tunnel_src;
        case SA_FIELD_TUNNEL_DST:       return sa->tunnel_dst;
        case SA_FIELD_OVERHEAD:         return calc_sa_overhead(sa);
        default:                        return IPSEC_INVALID_INDEX;
    }
}

WASM_EXPORT uint32_t ipsec_sa_account(uint32_t slot, uint32_t bytes) {
    sa_slot_t *sa;
    uint32_t old_lo;
    if (slot >= IPSEC_MAX_SAS || g_sas[slot].in_use == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    sa = &g_sas[slot];
    old_lo = sa->bytes_lo;
    sa->bytes_lo += bytes;
    if (sa->bytes_lo < old_lo) {
        sa->bytes_hi++;
    }
    sa->packets++;

    if ((sa->flags & FLAGS_SA_DISABLE_LIFETIME_CHK) == 0U) {
        if ((sa->lifetime_bytes != 0U &&
             (sa->bytes_hi != 0U || sa->bytes_lo >= sa->lifetime_bytes)) ||
            (sa->lifetime_pkts != 0U && sa->packets >= sa->lifetime_pkts)) {
            sa->flags |= FLAGS_SA_EXPIRED;
            sa->state = STATE_SA_ZOMBIE;
            return 1U;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t ipsec_sa_next_send_seq(uint32_t slot) {
    if (slot >= IPSEC_MAX_SAS || g_sas[slot].in_use == 0U) {
        return 0U;
    }
    if (g_sas[slot].send_seq == 0xFFFFFFFFU) {
        return 0U;
    }
    g_sas[slot].send_seq++;
    return g_sas[slot].send_seq;
}

WASM_EXPORT uint32_t ipsec_sa_calc_overhead(uint32_t slot) {
    if (slot >= IPSEC_MAX_SAS || g_sas[slot].in_use == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    return calc_sa_overhead(&g_sas[slot]);
}

/* ---- Exported anti-replay window API ---- */

WASM_EXPORT uint32_t ipsec_replay_check_update(uint32_t seq) {
    return replay_check_and_update(&g_replay_win, seq);
}

WASM_EXPORT uint32_t ipsec_replay_get_last_seq(void) {
    return g_replay_win.last_seq;
}

WASM_EXPORT uint32_t ipsec_replay_get_bitmap_lo(void) {
    return g_replay_win.bitmap_lo;
}

WASM_EXPORT uint32_t ipsec_replay_get_bitmap_hi(void) {
    return g_replay_win.bitmap_hi;
}

WASM_EXPORT uint32_t ipsec_sa_check_replay(uint32_t slot, uint32_t seq) {
    sa_slot_t *sa;
    if (slot >= IPSEC_MAX_SAS || g_sas[slot].in_use == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    sa = &g_sas[slot];
    if ((sa->flags & FLAGS_SA_DISABLE_REPLAY_CHECK) != 0U) {
        return IPSEC_REPLAY_OK;
    }
    return replay_check_and_update(&sa->replay, seq);
}

/* ---- Exported AH codec (RFC 2402, ah.h / ah.c) ---- */

WASM_EXPORT uint32_t ipsec_ah_calc_len(uint32_t icv_len) {
    if ((icv_len & 3U) != 0U || icv_len > IPSEC_SHA1_DIGEST_LEN) {
        return 0U;
    }
    return IPSEC_AH_FIXED_HDR_LEN + icv_len;
}

WASM_EXPORT uint32_t ipsec_ah_calc_payload_len_field(uint32_t icv_len) {
    uint32_t total = ipsec_ah_calc_len(icv_len);
    if (total < 8U) {
        return IPSEC_INVALID_INDEX;
    }
    return (total >> 2) - 2U;
}

WASM_EXPORT uint32_t ipsec_ah_encode(
    uint32_t offset,
    uint32_t buf_len,
    uint32_t next_hdr,
    uint32_t spi,
    uint32_t seq,
    uint32_t icv_len
) {
    uint32_t total = ipsec_ah_calc_len(icv_len);
    uint8_t *p;
    if (total == 0U || buf_len > IPSEC_PKT_BUF_SIZE) {
        return 0U;
    }
    if (offset > buf_len || total > (buf_len - offset)) {
        return 0U;
    }
    p = &g_pkt_buf[offset];
    p[0] = (uint8_t)(next_hdr & 0xFFU);
    p[1] = (uint8_t)((total >> 2) - 2U);
    p[2] = 0U;
    p[3] = 0U;
    write_be32(&p[4], spi);
    write_be32(&p[8], seq);
    zero_bytes(&p[12], icv_len);
    return total;
}

WASM_EXPORT uint32_t ipsec_ah_decode(uint32_t offset, uint32_t buf_len) {
    const uint8_t *p;
    uint32_t payload_len_field;
    uint32_t total;
    uint32_t reserved;

    if (buf_len > IPSEC_PKT_BUF_SIZE || offset > buf_len) {
        return IPSEC_CODEC_ERR_RANGE;
    }
    if ((buf_len - offset) < IPSEC_AH_FIXED_HDR_LEN) {
        return IPSEC_CODEC_ERR_LEN;
    }
    p = &g_pkt_buf[offset];
    payload_len_field = (uint32_t)p[1];
    total = (payload_len_field + 2U) << 2;
    if (total < IPSEC_AH_FIXED_HDR_LEN || total > (buf_len - offset)) {
        return IPSEC_CODEC_ERR_LEN;
    }
    reserved = read_be16(&p[2]);
    if (reserved != 0U) {
        return IPSEC_CODEC_ERR_RESERVED;
    }

    g_decoded[DEC_FIELD_AH_NEXT] = (uint32_t)p[0];
    g_decoded[DEC_FIELD_AH_LEN_FIELD] = payload_len_field;
    g_decoded[DEC_FIELD_AH_TOTAL_BYTES] = total;
    g_decoded[DEC_FIELD_AH_ICV_LEN] = total - IPSEC_AH_FIXED_HDR_LEN;
    g_decoded[DEC_FIELD_AH_SPI] = read_be32(&p[4]);
    g_decoded[DEC_FIELD_AH_SEQ] = read_be32(&p[8]);
    return IPSEC_CODEC_OK;
}

/* ---- Exported ESP codec and padding validator (RFC 2406, esp.h / esp.c) ---- */

WASM_EXPORT uint32_t ipsec_esp_hdr_encode(
    uint32_t offset,
    uint32_t buf_len,
    uint32_t spi,
    uint32_t seq
) {
    uint8_t *p;
    if (buf_len > IPSEC_PKT_BUF_SIZE || offset > buf_len) {
        return 0U;
    }
    if ((buf_len - offset) < IPSEC_ESP_FIXED_HDR_LEN) {
        return 0U;
    }
    p = &g_pkt_buf[offset];
    write_be32(&p[0], spi);
    write_be32(&p[4], seq);
    return IPSEC_ESP_FIXED_HDR_LEN;
}

WASM_EXPORT uint32_t ipsec_esp_hdr_decode(uint32_t offset, uint32_t buf_len) {
    const uint8_t *p;
    if (buf_len > IPSEC_PKT_BUF_SIZE || offset > buf_len) {
        return IPSEC_CODEC_ERR_RANGE;
    }
    if ((buf_len - offset) < IPSEC_ESP_FIXED_HDR_LEN) {
        return IPSEC_CODEC_ERR_LEN;
    }
    p = &g_pkt_buf[offset];
    g_decoded[DEC_FIELD_ESP_SPI] = read_be32(&p[0]);
    g_decoded[DEC_FIELD_ESP_SEQ] = read_be32(&p[4]);
    return IPSEC_CODEC_OK;
}

WASM_EXPORT uint32_t ipsec_esp_calc_pad_len(
    uint32_t payload_len,
    uint32_t block_len
) {
    uint32_t rem;
    if (block_len != 4U && block_len != 8U && block_len != 16U) {
        return IPSEC_INVALID_INDEX;
    }
    rem = (payload_len + IPSEC_NUM_EXTRA) & (block_len - 1U);
    if (rem == 0U) {
        return 0U;
    }
    return block_len - rem;
}

WASM_EXPORT uint32_t ipsec_esp_trailer_encode(
    uint32_t offset,
    uint32_t buf_len,
    uint32_t pad_len,
    uint32_t next_hdr
) {
    uint32_t i;
    uint32_t total = pad_len + IPSEC_NUM_EXTRA;
    uint8_t *p;
    if (pad_len > 255U || buf_len > IPSEC_PKT_BUF_SIZE) {
        return 0U;
    }
    if (offset > buf_len || total > (buf_len - offset)) {
        return 0U;
    }
    p = &g_pkt_buf[offset];
    for (i = 0U; i < pad_len; i++) {
        p[i] = (uint8_t)(i + 1U);
    }
    p[pad_len] = (uint8_t)(pad_len & 0xFFU);
    p[pad_len + 1U] = (uint8_t)(next_hdr & 0xFFU);
    return total;
}

WASM_EXPORT uint32_t ipsec_esp_validate_padding(
    uint32_t offset,
    uint32_t cipher_len,
    uint32_t block_len
) {
    const uint8_t *p;
    uint32_t pad_len;
    uint32_t next_hdr;
    uint32_t payload_len;
    uint32_t i;

    if (block_len != 4U && block_len != 8U && block_len != 16U) {
        return IPSEC_CODEC_ERR_ALIGN;
    }
    if (offset > IPSEC_PKT_BUF_SIZE || cipher_len > (IPSEC_PKT_BUF_SIZE - offset)) {
        return IPSEC_CODEC_ERR_RANGE;
    }
    if (cipher_len < IPSEC_NUM_EXTRA) {
        return IPSEC_CODEC_ERR_LEN;
    }
    if ((cipher_len & (block_len - 1U)) != 0U) {
        return IPSEC_CODEC_ERR_ALIGN;
    }

    p = &g_pkt_buf[offset];
    pad_len = (uint32_t)p[cipher_len - 2U];
    next_hdr = (uint32_t)p[cipher_len - 1U];

    if (pad_len + IPSEC_NUM_EXTRA > cipher_len) {
        return IPSEC_CODEC_ERR_PAD_LEN;
    }

    payload_len = cipher_len - IPSEC_NUM_EXTRA - pad_len;
    for (i = 0U; i < pad_len; i++) {
        if (p[payload_len + i] != (uint8_t)(i + 1U)) {
            return IPSEC_CODEC_ERR_PAD_BYTES;
        }
    }

    g_decoded[DEC_FIELD_ESP_PAD_LEN] = pad_len;
    g_decoded[DEC_FIELD_ESP_NEXT_HDR] = next_hdr;
    g_decoded[DEC_FIELD_ESP_PAYLOAD_LEN] = payload_len;
    return IPSEC_CODEC_OK;
}

/* ---- Exported IPsec filter/policy matcher API ---- */

WASM_EXPORT uint32_t ipsec_filter_add(
    uint32_t src_ip,
    uint32_t src_mask,
    uint32_t dst_ip,
    uint32_t dst_mask,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t proto,
    uint32_t direction,
    uint32_t action
) {
    uint32_t i;
    filter_slot_t *f;

    if (direction > IPSEC_DIR_OUT) {
        return IPSEC_INVALID_INDEX;
    }
    if (action > IPSEC_ACTION_NEGOTIATE) {
        return IPSEC_INVALID_INDEX;
    }

    for (i = 0U; i < IPSEC_MAX_FILTERS; i++) {
        if (g_filters[i].in_use == 0U) {
            f = &g_filters[i];
            f->in_use = 1U;
            f->src_ip = src_ip & src_mask;
            f->src_mask = src_mask;
            f->dst_ip = dst_ip & dst_mask;
            f->dst_mask = dst_mask;
            f->src_port = src_port & 0xFFFFU;
            f->dst_port = dst_port & 0xFFFFU;
            f->proto = proto & 0xFFU;
            f->direction = direction;
            f->action = action;
            f->specificity = calc_filter_specificity(f);
            return i;
        }
    }
    return IPSEC_INVALID_INDEX;
}

WASM_EXPORT uint32_t ipsec_filter_delete(uint32_t slot) {
    if (slot >= IPSEC_MAX_FILTERS || g_filters[slot].in_use == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    zero_bytes((uint8_t *)&g_filters[slot], (uint32_t)sizeof(filter_slot_t));
    return 0U;
}

WASM_EXPORT uint32_t ipsec_filter_count(void) {
    uint32_t i;
    uint32_t n = 0U;
    for (i = 0U; i < IPSEC_MAX_FILTERS; i++) {
        if (g_filters[i].in_use != 0U) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT uint32_t ipsec_filter_get_specificity(uint32_t slot) {
    if (slot >= IPSEC_MAX_FILTERS || g_filters[slot].in_use == 0U) {
        return IPSEC_INVALID_INDEX;
    }
    return g_filters[slot].specificity;
}

WASM_EXPORT uint32_t ipsec_filter_match(
    uint32_t src_ip,
    uint32_t dst_ip,
    uint32_t src_port,
    uint32_t dst_port,
    uint32_t proto,
    uint32_t direction
) {
    uint32_t i;
    uint32_t best_slot = IPSEC_INVALID_INDEX;
    uint32_t best_score = 0U;
    uint32_t best_action = IPSEC_INVALID_INDEX;
    uint32_t p_proto = proto & 0xFFU;
    uint32_t p_sport = src_port & 0xFFFFU;
    uint32_t p_dport = dst_port & 0xFFFFU;

    for (i = 0U; i < IPSEC_MAX_FILTERS; i++) {
        const filter_slot_t *f = &g_filters[i];
        if (f->in_use == 0U) {
            continue;
        }
        if (f->direction != IPSEC_DIR_ANY && f->direction != direction) {
            continue;
        }
        if ((src_ip & f->src_mask) != f->src_ip) {
            continue;
        }
        if ((dst_ip & f->dst_mask) != f->dst_ip) {
            continue;
        }
        if (f->proto != 0U && f->proto != p_proto) {
            continue;
        }
        if (f->src_port != 0U && f->src_port != p_sport) {
            continue;
        }
        if (f->dst_port != 0U && f->dst_port != p_dport) {
            continue;
        }
        if (best_slot == IPSEC_INVALID_INDEX || f->specificity > best_score) {
            best_slot = i;
            best_score = f->specificity;
            best_action = f->action;
        }
    }

    g_last_filter_slot = best_slot;
    g_last_filter_score = best_score;
    g_last_filter_action = best_action;
    return best_action;
}

WASM_EXPORT uint32_t ipsec_filter_last_slot(void) {
    return g_last_filter_slot;
}

WASM_EXPORT uint32_t ipsec_filter_last_score(void) {
    return g_last_filter_score;
}

WASM_EXPORT uint32_t ipsec_filter_last_action(void) {
    return g_last_filter_action;
}
