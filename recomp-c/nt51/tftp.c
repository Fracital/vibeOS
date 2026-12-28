/*
 * nt51-tftp.c - Windows XP SP1 TFTP Service (tftpd.exe)
 * Freestanding C->WASM port of RFC 1350/2347/2348/2349 packet codec,
 * OACK/options negotiation, transfer state machine, and netascii conversion.
 *
 * Source references (NT 5.1 XPSP1, net/tcpip/services/tftp/):
 *   tftpd.h    - MAX_TFTP_DATAGRAM, MAX_OACK_PACKET_LENGTH, TFTPD_* opcodes,
 *                TFTPD_ERROR_* codes, MAX_TFTPD_RETRIES, TFTPD_INITIAL_TIMEOUT,
 *                TFTPD_MAX_TIMEOUT, TFTP_READ_WRITE_CONTEXT_HEADER
 *   tftp_lib.c - ErrorString[], TftpdErrorPacket, TftpdProcessOptionsPhase2,
 *                TftpdRetransmit, TftpdDoRead, TftpdDoWrite
 *   rfc1350.txt, rfc1782.txt, rfc1783.txt
 *
 * ABI rules:
 *   - All exported scalar parameters use uint32_t to avoid wasm signext i8.
 *   - Large scratch buffers are static (64 KiB wasm32 stack limit).
 *   - No libc imports: explicit byte loops instead of memcpy/memset.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 TFTP constants (tftpd.h)                                    */
/* ------------------------------------------------------------------ */

#define TFTP_DEFAULT_BLKSIZE       512u
#define TFTP_MIN_BLKSIZE           8u
#define TFTP_MAX_DATAGRAM          65468u /* MAX_TFTP_DATAGRAM */
#define TFTP_MAX_DATA              65464u /* MAX_TFTP_DATA = MAX_TFTP_DATAGRAM - 4 */
#define TFTP_MAX_OACK_LENGTH       1460u  /* MAX_OACK_PACKET_LENGTH */
#define TFTP_ROM98_BLKSIZE_QUIRK   1456u  /* tftp_lib.c TftpdProcessOptionsPhase2 */

#define TFTP_MIN_TIMEOUT           1u     /* RFC 2349 */
#define TFTP_MAX_OPT_TIMEOUT       255u   /* RFC 2349 */
#define TFTPD_INITIAL_TIMEOUT      1u     /* seconds (tftpd.h) */
#define TFTPD_MAX_TIMEOUT          10u    /* seconds (tftpd.h) */
#define REAPER_INTERVAL_SEC        60u    /* tftpd.h */
#define DEAD_CONTEXT_COUNT         4u     /* tftpd.h */
#define MAX_TFTPD_RETRIES          10u    /* tftpd.h */

/* Opcodes (tftpd.h) */
#define TFTPD_RRQ                  1u
#define TFTPD_WRQ                  2u
#define TFTPD_DATA                 3u
#define TFTPD_ACK                  4u
#define TFTPD_ERROR                5u
#define TFTPD_OACK                 6u
#define TFTPD_LOGIN                16u
#define TFTPD_KEY                  17u

/* Error codes (tftpd.h) */
#define TFTPD_ERROR_UNDEFINED           0u
#define TFTPD_ERROR_FILE_NOT_FOUND      1u
#define TFTPD_ERROR_ACCESS_VIOLATION    2u
#define TFTPD_ERROR_DISK_FULL           3u
#define TFTPD_ERROR_ILLEGAL_OPERATION   4u
#define TFTPD_ERROR_UNKNOWN_TRANSFER_ID 5u
#define TFTPD_ERROR_FILE_EXISTS         6u
#define TFTPD_ERROR_NO_SUCH_USER        7u
#define TFTPD_ERROR_OPTION_NEGOT_FAILED 8u
#define NUM_TFTP_ERROR_CODES            9u

/* Transfer modes (RFC 1350) */
#define TFTP_MODE_INVALID          0u
#define TFTP_MODE_NETASCII         1u
#define TFTP_MODE_OCTET            2u
#define TFTP_MODE_MAIL             3u

/* Option presence flags in result buffer */
#define TFTP_OPT_BLKSIZE           0x01u
#define TFTP_OPT_TIMEOUT           0x02u
#define TFTP_OPT_TSIZE             0x04u
#define TFTP_OPT_UNKNOWN           0x08u
#define TFTP_OPT_ROM98_IGNORED     0x10u

/* Sentinel for unsigned 32-bit failure returns */
#define TFTP_ERR_SENTINEL          0xFFFFFFFFu

/* Static buffers to stay within the 64 KiB wasm32 stack limit. */
#define TFTP_BUF_CAP               65536u
#define TFTP_RESULT_CAP            256u

static uint8_t g_tftp_buf[TFTP_BUF_CAP];
static uint8_t g_tftp_out[TFTP_BUF_CAP];
static uint8_t g_tftp_result[TFTP_RESULT_CAP];

/* Transfer state machine context (mirrors TFTP_READ_WRITE_CONTEXT_HEADER). */
typedef struct {
    uint32_t is_write;
    uint32_t block_num;       /* 16-bit logical block number (0..65535) */
    uint32_t block_size;
    uint32_t retries;
    uint32_t due_time_ms;
    uint32_t fixed_timeout_ms;
    uint32_t fixed_timer;     /* 1 if RFC 2349 timeout option negotiated */
    uint32_t done;
    uint32_t closing;
    uint32_t bytes_total;
    uint32_t active;
} TftpFsmState;

static TftpFsmState g_fsm;
static uint32_t g_enc_prev_cr;
static uint32_t g_dec_prev_cr;

/* Exact ErrorString[] messages from tftp_lib.c lines 40-51. */
static const char *const g_error_strings[NUM_TFTP_ERROR_CODES] = {
    "Error undefined",
    "File not found",
    "Access violation",
    "Disk full or allocation exceeded",
    "Illegal TFTP operation",
    "Unknown transfer ID",
    "File already exists",
    "No such user",
    "Option negotiation failure"
};

static const char *const g_mode_names[4] = {
    "",
    "netascii",
    "octet",
    "mail"
};

/* ------------------------------------------------------------------ */
/* Freestanding byte/string helpers (no libc imports)                 */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t eq_icase(const uint8_t *a, uint32_t a_len, const char *lit) {
    uint32_t i = 0u;
    while (i < a_len && lit[i] != '\0') {
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
        i++;
    }
    return (i == a_len && lit[i] == '\0') ? 1u : 0u;
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint32_t)p[0] << 8) | (uint32_t)p[1]);
}

static void write_be16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xFFu);
    p[1] = (uint8_t)(v & 0xFFu);
}

static void result_write_u32(uint32_t index, uint32_t value) {
    uint32_t off = index * 4u;
    if (off + 4u <= TFTP_RESULT_CAP) {
        g_tftp_result[off + 0u] = (uint8_t)(value & 0xFFu);
        g_tftp_result[off + 1u] = (uint8_t)((value >> 8) & 0xFFu);
        g_tftp_result[off + 2u] = (uint8_t)((value >> 16) & 0xFFu);
        g_tftp_result[off + 3u] = (uint8_t)((value >> 24) & 0xFFu);
    }
}

/* Parse unsigned base-10 ASCII integer strictly (rejects empty/non-digit/overflow). */
static uint32_t parse_u32_decimal(const uint8_t *s, uint32_t len, uint32_t *out) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        uint32_t d;
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0u;
        }
        d = (uint32_t)(c - (uint8_t)'0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
    }
    *out = val;
    return 1u;
}

/* Format unsigned 32-bit integer as ASCII decimal, returning written length. */
static uint32_t format_u32_decimal(uint32_t value, uint8_t *dst, uint32_t cap) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    uint32_t i;
    if (cap == 0u) {
        return 0u;
    }
    if (value == 0u) {
        dst[0] = (uint8_t)'0';
        return 1u;
    }
    while (value > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (value % 10u));
        value /= 10u;
    }
    if (n > cap) {
        return 0u;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = tmp[n - 1u - i];
    }
    return n;
}

/* Find next NUL byte starting at pos; returns len if not found. */
static uint32_t find_nul(const uint8_t *buf, uint32_t len, uint32_t pos) {
    uint32_t i = pos;
    while (i < len && buf[i] != 0u) {
        i++;
    }
    return i;
}

static uint32_t copy_cstr_out(const char *s, uint8_t *out, uint32_t out_cap) {
    uint32_t n = cstr_len(s);
    uint32_t copy_n = (n < out_cap) ? n : out_cap;
    if (out != (uint8_t *)0 && copy_n > 0u) {
        copy_bytes(out, (const uint8_t *)s, copy_n);
    }
    return n;
}

static uint32_t append_kv(uint8_t *out, uint32_t cap, uint32_t pos,
                          const char *key, const uint8_t *val, uint32_t val_len) {
    uint32_t key_len = cstr_len(key);
    if (pos + key_len + 1u + val_len + 1u > cap) {
        return 0u;
    }
    copy_bytes(out + pos, (const uint8_t *)key, key_len);
    pos += key_len;
    out[pos++] = 0u;
    if (val_len > 0u) {
        copy_bytes(out + pos, val, val_len);
        pos += val_len;
    }
    out[pos++] = 0u;
    return pos;
}

static uint32_t append_kv_u32(uint8_t *out, uint32_t cap, uint32_t pos,
                              const char *key, uint32_t val) {
    uint8_t num[12];
    uint32_t num_len = format_u32_decimal(val, num, 12u);
    if (num_len == 0u) {
        return 0u;
    }
    return append_kv(out, cap, pos, key, num, num_len);
}

/* ------------------------------------------------------------------ */
/* Scratch buffer exports                                             */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint8_t *tftp_buf_ptr(void) {
    return g_tftp_buf;
}

WASM_EXPORT uint32_t tftp_buf_size(void) {
    return TFTP_BUF_CAP;
}

WASM_EXPORT uint8_t *tftp_out_ptr(void) {
    return g_tftp_out;
}

WASM_EXPORT uint32_t tftp_out_size(void) {
    return TFTP_BUF_CAP;
}

WASM_EXPORT uint8_t *tftp_result_ptr(void) {
    return g_tftp_result;
}

WASM_EXPORT uint32_t tftp_result_size(void) {
    return TFTP_RESULT_CAP;
}

/* ------------------------------------------------------------------ */
/* Opcode, error code, and transfer mode classifiers                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tftp_opcode_is_valid(uint32_t opcode) {
    return (opcode >= TFTPD_RRQ && opcode <= TFTPD_OACK) ? 1u : 0u;
}

WASM_EXPORT uint32_t tftp_opcode_is_nt51_extended(uint32_t opcode) {
    if (opcode >= TFTPD_RRQ && opcode <= TFTPD_OACK) {
        return 1u;
    }
    return (opcode == TFTPD_LOGIN || opcode == TFTPD_KEY) ? 1u : 0u;
}

WASM_EXPORT uint32_t tftp_get_opcode(const uint8_t *pkt, uint32_t pkt_len) {
    if (pkt == (const uint8_t *)0 || pkt_len < 2u) {
        return 0u;
    }
    return (uint32_t)read_be16(pkt);
}

WASM_EXPORT uint32_t tftp_opcode_name(uint32_t opcode, uint8_t *out, uint32_t out_cap) {
    const char *name;
    switch (opcode) {
        case TFTPD_RRQ:   name = "RRQ"; break;
        case TFTPD_WRQ:   name = "WRQ"; break;
        case TFTPD_DATA:  name = "DATA"; break;
        case TFTPD_ACK:   name = "ACK"; break;
        case TFTPD_ERROR: name = "ERROR"; break;
        case TFTPD_OACK:  name = "OACK"; break;
        case TFTPD_LOGIN: name = "LOGIN"; break;
        case TFTPD_KEY:   name = "KEY"; break;
        default:          name = "UNKNOWN"; break;
    }
    return copy_cstr_out(name, out, out_cap);
}

WASM_EXPORT uint32_t tftp_error_is_rfc1350(uint32_t code) {
    return (code <= TFTPD_ERROR_NO_SUCH_USER) ? 1u : 0u;
}

WASM_EXPORT uint32_t tftp_error_is_valid(uint32_t code) {
    return (code < NUM_TFTP_ERROR_CODES) ? 1u : 0u;
}

WASM_EXPORT uint32_t tftp_error_message(uint32_t code, uint8_t *out, uint32_t out_cap) {
    if (code >= NUM_TFTP_ERROR_CODES) {
        code = TFTPD_ERROR_UNDEFINED;
    }
    return copy_cstr_out(g_error_strings[code], out, out_cap);
}

WASM_EXPORT uint32_t tftp_mode_parse(const uint8_t *mode_ptr, uint32_t mode_len) {
    if (mode_ptr == (const uint8_t *)0 || mode_len == 0u) {
        return TFTP_MODE_INVALID;
    }
    if (eq_icase(mode_ptr, mode_len, "netascii")) {
        return TFTP_MODE_NETASCII;
    }
    if (eq_icase(mode_ptr, mode_len, "octet")) {
        return TFTP_MODE_OCTET;
    }
    if (eq_icase(mode_ptr, mode_len, "mail")) {
        return TFTP_MODE_MAIL;
    }
    return TFTP_MODE_INVALID;
}

WASM_EXPORT uint32_t tftp_mode_name(uint32_t mode_id, uint8_t *out, uint32_t out_cap) {
    if (mode_id < 1u || mode_id > 3u) {
        return 0u;
    }
    return copy_cstr_out(g_mode_names[mode_id], out, out_cap);
}

/* NT 5.1 TftpdHandleRead/TftpdHandleWrite accept netascii and octet only. */
WASM_EXPORT uint32_t tftp_mode_nt51_supported(uint32_t mode_id) {
    return (mode_id == TFTP_MODE_NETASCII || mode_id == TFTP_MODE_OCTET) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* RFC 2347/2348/2349 Option validation & OACK negotiation            */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tftp_validate_blksize(uint32_t blksize) {
    return (blksize >= TFTP_MIN_BLKSIZE && blksize <= TFTP_MAX_DATA) ? 1u : 0u;
}

WASM_EXPORT uint32_t tftp_validate_timeout(uint32_t timeout_sec) {
    return (timeout_sec >= TFTP_MIN_TIMEOUT && timeout_sec <= TFTP_MAX_OPT_TIMEOUT) ? 1u : 0u;
}

/*
 * Mirrors TftpdProcessOptionsPhase2 (tftp_lib.c).
 * Walks NUL-terminated key/value pairs in opts[0..opts_len).
 * Writes OACK packet to oack[0..oack_cap) when at least one option is accepted.
 * Populates g_tftp_result u32 slots:
 *   [0] oack_len
 *   [1] negotiated blksize (default MAX_OACK_PACKET_LENGTH - 4 = 1456? No, 512 RFC default;
 *       NT 5.1 server default is MAX_OACK_PACKET_LENGTH - 4 = 1456)
 *   [2] negotiated timeout (seconds, 0 if absent)
 *   [3] negotiated tsize
 *   [4] flags (TFTP_OPT_*)
 *   [5] accepted option count
 *   [6] error code (0 on success, TFTPD_ERROR_OPTION_NEGOT_FAILED=8 or ILLEGAL_OPERATION=4)
 * Returns: OACK packet length on success (>=0), or TFTP_ERR_SENTINEL on error.
 */
WASM_EXPORT uint32_t tftp_negotiate_options(const uint8_t *opts, uint32_t opts_len,
                                            uint32_t opcode, uint32_t file_size,
                                            uint32_t rom98_quirk,
                                            uint8_t *oack, uint32_t oack_cap) {
    uint32_t pos = 0u;
    uint32_t oack_pos = 2u;
    uint32_t blksize = TFTP_DEFAULT_BLKSIZE;
    uint32_t timeout_sec = 0u;
    uint32_t tsize = 0u;
    uint32_t flags = 0u;
    uint32_t accepted = 0u;

    zero_bytes(g_tftp_result, 32u);

    if (opcode != TFTPD_RRQ && opcode != TFTPD_WRQ) {
        result_write_u32(6u, TFTPD_ERROR_ILLEGAL_OPERATION);
        return TFTP_ERR_SENTINEL;
    }

    if (oack != (uint8_t *)0 && oack_cap >= 2u) {
        write_be16(oack, TFTPD_OACK);
    }

    while (pos < opts_len && opts != (const uint8_t *)0) {
        uint32_t key_end;
        uint32_t key_len;
        uint32_t val_start;
        uint32_t val_end;
        uint32_t val_len;
        const uint8_t *key;
        const uint8_t *val;

        if (opts[pos] == 0u) {
            break;
        }

        key_end = find_nul(opts, opts_len, pos);
        if (key_end >= opts_len) {
            result_write_u32(6u, TFTPD_ERROR_ILLEGAL_OPERATION);
            return TFTP_ERR_SENTINEL;
        }
        key = opts + pos;
        key_len = key_end - pos;
        val_start = key_end + 1u;
        if (val_start >= opts_len) {
            result_write_u32(6u, TFTPD_ERROR_ILLEGAL_OPERATION);
            return TFTP_ERR_SENTINEL;
        }
        val_end = find_nul(opts, opts_len, val_start);
        if (val_end >= opts_len) {
            result_write_u32(6u, TFTPD_ERROR_ILLEGAL_OPERATION);
            return TFTP_ERR_SENTINEL;
        }
        val = opts + val_start;
        val_len = val_end - val_start;
        pos = val_end + 1u;

        if (eq_icase(key, key_len, "blksize")) {
            uint32_t req_bs = 0u;
            if (!parse_u32_decimal(val, val_len, &req_bs) || !tftp_validate_blksize(req_bs)) {
                result_write_u32(6u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                return TFTP_ERR_SENTINEL;
            }
            if (rom98_quirk != 0u && req_bs == TFTP_ROM98_BLKSIZE_QUIRK) {
                /* Workaround from tftp_lib.c for .98 ROM that rejects OACK for 1456. */
                flags |= TFTP_OPT_ROM98_IGNORED;
                blksize = TFTP_MAX_OACK_LENGTH - 4u;
                continue;
            }
            if (req_bs > TFTP_MAX_DATA) {
                req_bs = TFTP_MAX_DATA;
            }
            blksize = req_bs;
            flags |= TFTP_OPT_BLKSIZE;
            if (oack != (uint8_t *)0) {
                uint32_t next_pos = append_kv_u32(oack, oack_cap, oack_pos, "blksize", blksize);
                if (next_pos == 0u) {
                    result_write_u32(6u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                    return TFTP_ERR_SENTINEL;
                }
                oack_pos = next_pos;
            }
            accepted++;
        } else if (eq_icase(key, key_len, "timeout")) {
            uint32_t req_to = 0u;
            if (!parse_u32_decimal(val, val_len, &req_to) || !tftp_validate_timeout(req_to)) {
                result_write_u32(6u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                return TFTP_ERR_SENTINEL;
            }
            timeout_sec = req_to;
            flags |= TFTP_OPT_TIMEOUT;
            if (oack != (uint8_t *)0) {
                uint32_t next_pos = append_kv_u32(oack, oack_cap, oack_pos, "timeout", timeout_sec);
                if (next_pos == 0u) {
                    result_write_u32(6u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                    return TFTP_ERR_SENTINEL;
                }
                oack_pos = next_pos;
            }
            accepted++;
        } else if (eq_icase(key, key_len, "tsize")) {
            uint32_t req_ts = 0u;
            if (!parse_u32_decimal(val, val_len, &req_ts)) {
                result_write_u32(6u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                return TFTP_ERR_SENTINEL;
            }
            tsize = (opcode == TFTPD_WRQ) ? req_ts : file_size;
            flags |= TFTP_OPT_TSIZE;
            if (oack != (uint8_t *)0) {
                uint32_t next_pos = append_kv_u32(oack, oack_cap, oack_pos, "tsize", tsize);
                if (next_pos == 0u) {
                    result_write_u32(6u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                    return TFTP_ERR_SENTINEL;
                }
                oack_pos = next_pos;
            }
            accepted++;
        } else {
            flags |= TFTP_OPT_UNKNOWN;
        }
    }

    result_write_u32(0u, (accepted > 0u) ? oack_pos : 0u);
    result_write_u32(1u, blksize);
    result_write_u32(2u, timeout_sec);
    result_write_u32(3u, tsize);
    result_write_u32(4u, flags);
    result_write_u32(5u, accepted);
    result_write_u32(6u, 0u);
    return (accepted > 0u) ? oack_pos : 0u;
}

/* ------------------------------------------------------------------ */
/* RRQ / WRQ builder & parser                                         */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tftp_build_req(uint32_t opcode,
                                    const uint8_t *fname, uint32_t fname_len,
                                    uint32_t mode_id,
                                    uint32_t blksize, uint32_t timeout_sec,
                                    uint32_t tsize, uint32_t has_tsize,
                                    uint8_t *out, uint32_t out_cap) {
    uint32_t pos = 0u;
    const char *mode_str;
    uint32_t mode_len;

    if (out == (uint8_t *)0 || fname == (const uint8_t *)0 || fname_len == 0u) {
        return 0u;
    }
    if (opcode != TFTPD_RRQ && opcode != TFTPD_WRQ) {
        return 0u;
    }
    if (mode_id < 1u || mode_id > 3u) {
        return 0u;
    }
    mode_str = g_mode_names[mode_id];
    mode_len = cstr_len(mode_str);

    if (2u + fname_len + 1u + mode_len + 1u > out_cap) {
        return 0u;
    }
    write_be16(out, opcode);
    pos = 2u;
    copy_bytes(out + pos, fname, fname_len);
    pos += fname_len;
    out[pos++] = 0u;
    copy_bytes(out + pos, (const uint8_t *)mode_str, mode_len);
    pos += mode_len;
    out[pos++] = 0u;

    if (blksize != 0u) {
        if (!tftp_validate_blksize(blksize)) {
            return 0u;
        }
        pos = append_kv_u32(out, out_cap, pos, "blksize", blksize);
        if (pos == 0u) {
            return 0u;
        }
    }
    if (timeout_sec != 0u) {
        if (!tftp_validate_timeout(timeout_sec)) {
            return 0u;
        }
        pos = append_kv_u32(out, out_cap, pos, "timeout", timeout_sec);
        if (pos == 0u) {
            return 0u;
        }
    }
    if (has_tsize != 0u) {
        pos = append_kv_u32(out, out_cap, pos, "tsize", tsize);
        if (pos == 0u) {
            return 0u;
        }
    }
    return pos;
}

/*
 * Parse RRQ/WRQ packet.
 * Populates g_tftp_result u32 slots:
 *   [0] opcode (1=RRQ, 2=WRQ)
 *   [1] mode_id (1=netascii, 2=octet, 3=mail, 0=invalid)
 *   [2] fname_len
 *   [3] opts_offset
 *   [4] opts_len
 *   [5] opt_flags (TFTP_OPT_*)
 *   [6] blksize (default 512)
 *   [7] timeout_sec (default 0)
 *   [8] tsize (default 0)
 *   [9] opt_count
 *   [10] error_code (0 on success)
 * Returns 1 on valid RRQ/WRQ, 0 on invalid packet.
 */
WASM_EXPORT uint32_t tftp_parse_req(const uint8_t *pkt, uint32_t pkt_len,
                                    uint8_t *out_fname, uint32_t out_fname_cap) {
    uint32_t opcode;
    uint32_t fname_end;
    uint32_t fname_len;
    uint32_t mode_start;
    uint32_t mode_end;
    uint32_t mode_len;
    uint32_t mode_id;
    uint32_t opts_off;
    uint32_t opts_len;
    uint32_t pos;
    uint32_t blksize = TFTP_DEFAULT_BLKSIZE;
    uint32_t timeout_sec = 0u;
    uint32_t tsize = 0u;
    uint32_t opt_flags = 0u;
    uint32_t opt_count = 0u;

    zero_bytes(g_tftp_result, 48u);

    if (pkt == (const uint8_t *)0 || pkt_len < 4u) {
        result_write_u32(10u, TFTPD_ERROR_ILLEGAL_OPERATION);
        return 0u;
    }
    opcode = (uint32_t)read_be16(pkt);
    if (opcode != TFTPD_RRQ && opcode != TFTPD_WRQ) {
        result_write_u32(10u, TFTPD_ERROR_ILLEGAL_OPERATION);
        return 0u;
    }

    fname_end = find_nul(pkt, pkt_len, 2u);
    if (fname_end >= pkt_len || fname_end == 2u) {
        result_write_u32(10u, TFTPD_ERROR_ILLEGAL_OPERATION);
        return 0u;
    }
    fname_len = fname_end - 2u;

    mode_start = fname_end + 1u;
    if (mode_start >= pkt_len) {
        result_write_u32(10u, TFTPD_ERROR_ILLEGAL_OPERATION);
        return 0u;
    }
    mode_end = find_nul(pkt, pkt_len, mode_start);
    if (mode_end >= pkt_len) {
        result_write_u32(10u, TFTPD_ERROR_ILLEGAL_OPERATION);
        return 0u;
    }
    mode_len = mode_end - mode_start;
    mode_id = tftp_mode_parse(pkt + mode_start, mode_len);
    if (mode_id == TFTP_MODE_INVALID) {
        result_write_u32(10u, TFTPD_ERROR_ILLEGAL_OPERATION);
        return 0u;
    }

    opts_off = mode_end + 1u;
    opts_len = (opts_off < pkt_len) ? (pkt_len - opts_off) : 0u;
    pos = opts_off;

    while (pos < pkt_len) {
        uint32_t key_end;
        uint32_t key_len;
        uint32_t val_start;
        uint32_t val_end;
        uint32_t val_len;
        if (pkt[pos] == 0u) {
            break;
        }
        key_end = find_nul(pkt, pkt_len, pos);
        if (key_end >= pkt_len) {
            result_write_u32(10u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
            return 0u;
        }
        val_start = key_end + 1u;
        if (val_start >= pkt_len) {
            result_write_u32(10u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
            return 0u;
        }
        val_end = find_nul(pkt, pkt_len, val_start);
        if (val_end >= pkt_len) {
            result_write_u32(10u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
            return 0u;
        }
        key_len = key_end - pos;
        val_len = val_end - val_start;

        if (eq_icase(pkt + pos, key_len, "blksize")) {
            uint32_t v = 0u;
            if (!parse_u32_decimal(pkt + val_start, val_len, &v) || !tftp_validate_blksize(v)) {
                result_write_u32(10u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                return 0u;
            }
            blksize = v;
            opt_flags |= TFTP_OPT_BLKSIZE;
        } else if (eq_icase(pkt + pos, key_len, "timeout")) {
            uint32_t v = 0u;
            if (!parse_u32_decimal(pkt + val_start, val_len, &v) || !tftp_validate_timeout(v)) {
                result_write_u32(10u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                return 0u;
            }
            timeout_sec = v;
            opt_flags |= TFTP_OPT_TIMEOUT;
        } else if (eq_icase(pkt + pos, key_len, "tsize")) {
            uint32_t v = 0u;
            if (!parse_u32_decimal(pkt + val_start, val_len, &v)) {
                result_write_u32(10u, TFTPD_ERROR_OPTION_NEGOT_FAILED);
                return 0u;
            }
            tsize = v;
            opt_flags |= TFTP_OPT_TSIZE;
        } else {
            opt_flags |= TFTP_OPT_UNKNOWN;
        }
        opt_count++;
        pos = val_end + 1u;
    }

    if (out_fname != (uint8_t *)0 && out_fname_cap > 0u) {
        uint32_t n = (fname_len < out_fname_cap) ? fname_len : out_fname_cap;
        copy_bytes(out_fname, pkt + 2u, n);
    }

    result_write_u32(0u, opcode);
    result_write_u32(1u, mode_id);
    result_write_u32(2u, fname_len);
    result_write_u32(3u, opts_off);
    result_write_u32(4u, opts_len);
    result_write_u32(5u, opt_flags);
    result_write_u32(6u, blksize);
    result_write_u32(7u, timeout_sec);
    result_write_u32(8u, tsize);
    result_write_u32(9u, opt_count);
    result_write_u32(10u, 0u);
    return 1u;
}

/* ------------------------------------------------------------------ */
/* DATA / ACK / ERROR / OACK packet encode & decode helpers           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tftp_build_data(uint32_t block_num,
                                     const uint8_t *data, uint32_t data_len,
                                     uint8_t *out, uint32_t out_cap) {
    if (out == (uint8_t *)0 || data_len > TFTP_MAX_DATA || out_cap < 4u + data_len) {
        return 0u;
    }
    write_be16(out, TFTPD_DATA);
    write_be16(out + 2u, block_num & 0xFFFFu);
    if (data != (const uint8_t *)0 && data_len > 0u) {
        copy_bytes(out + 4u, data, data_len);
    }
    return 4u + data_len;
}

WASM_EXPORT uint32_t tftp_parse_data(const uint8_t *pkt, uint32_t pkt_len,
                                     uint8_t *out_data, uint32_t out_data_cap) {
    uint32_t opcode;
    uint32_t block_num;
    uint32_t data_len;
    if (pkt == (const uint8_t *)0 || pkt_len < 4u) {
        return TFTP_ERR_SENTINEL;
    }
    opcode = (uint32_t)read_be16(pkt);
    if (opcode != TFTPD_DATA) {
        return TFTP_ERR_SENTINEL;
    }
    block_num = (uint32_t)read_be16(pkt + 2u);
    data_len = pkt_len - 4u;
    if (out_data != (uint8_t *)0 && data_len > 0u) {
        uint32_t n = (data_len < out_data_cap) ? data_len : out_data_cap;
        copy_bytes(out_data, pkt + 4u, n);
    }
    result_write_u32(0u, block_num);
    result_write_u32(1u, data_len);
    result_write_u32(2u, opcode);
    return data_len;
}

WASM_EXPORT uint32_t tftp_build_ack(uint32_t block_num, uint8_t *out, uint32_t out_cap) {
    if (out == (uint8_t *)0 || out_cap < 4u) {
        return 0u;
    }
    write_be16(out, TFTPD_ACK);
    write_be16(out + 2u, block_num & 0xFFFFu);
    return 4u;
}

WASM_EXPORT uint32_t tftp_parse_ack(const uint8_t *pkt, uint32_t pkt_len) {
    if (pkt == (const uint8_t *)0 || pkt_len < 4u) {
        return TFTP_ERR_SENTINEL;
    }
    if (read_be16(pkt) != TFTPD_ACK) {
        return TFTP_ERR_SENTINEL;
    }
    return (uint32_t)read_be16(pkt + 2u);
}

/* Mirrors TftpdErrorPacket (tftp_lib.c lines 444-510). */
WASM_EXPORT uint32_t tftp_build_error(uint32_t error_code,
                                      const uint8_t *msg, uint32_t msg_len,
                                      uint8_t *out, uint32_t out_cap) {
    const uint8_t *src_msg;
    uint32_t src_len;
    uint32_t code = error_code;

    if (out == (uint8_t *)0) {
        return 0u;
    }
    if (msg != (const uint8_t *)0 && msg_len > 0u) {
        src_msg = msg;
        src_len = msg_len;
    } else {
        if (code >= NUM_TFTP_ERROR_CODES) {
            code = TFTPD_ERROR_UNDEFINED;
        }
        src_msg = (const uint8_t *)g_error_strings[code];
        src_len = cstr_len(g_error_strings[code]);
    }
    if (5u + src_len > out_cap) {
        return 0u;
    }
    write_be16(out, TFTPD_ERROR);
    write_be16(out + 2u, code & 0xFFFFu);
    copy_bytes(out + 4u, src_msg, src_len);
    out[4u + src_len] = 0u;
    return 5u + src_len;
}

WASM_EXPORT uint32_t tftp_parse_error(const uint8_t *pkt, uint32_t pkt_len,
                                      uint8_t *out_msg, uint32_t out_msg_cap) {
    uint32_t code;
    uint32_t msg_end;
    uint32_t msg_len;
    if (pkt == (const uint8_t *)0 || pkt_len < 5u) {
        return 0u;
    }
    if (read_be16(pkt) != TFTPD_ERROR) {
        return 0u;
    }
    code = (uint32_t)read_be16(pkt + 2u);
    msg_end = find_nul(pkt, pkt_len, 4u);
    msg_len = msg_end - 4u;
    if (out_msg != (uint8_t *)0 && out_msg_cap > 0u && msg_len > 0u) {
        uint32_t n = (msg_len < out_msg_cap) ? msg_len : out_msg_cap;
        copy_bytes(out_msg, pkt + 4u, n);
    }
    result_write_u32(0u, code);
    result_write_u32(1u, msg_len);
    return 1u;
}

WASM_EXPORT uint32_t tftp_parse_oack(const uint8_t *pkt, uint32_t pkt_len) {
    uint32_t pos = 2u;
    uint32_t blksize = 0u;
    uint32_t timeout_sec = 0u;
    uint32_t tsize = 0u;
    uint32_t flags = 0u;
    uint32_t opt_count = 0u;

    zero_bytes(g_tftp_result, 24u);

    if (pkt == (const uint8_t *)0 || pkt_len < 2u || read_be16(pkt) != TFTPD_OACK) {
        return 0u;
    }

    while (pos < pkt_len) {
        uint32_t key_end;
        uint32_t key_len;
        uint32_t val_start;
        uint32_t val_end;
        uint32_t val_len;
        if (pkt[pos] == 0u) {
            break;
        }
        key_end = find_nul(pkt, pkt_len, pos);
        if (key_end >= pkt_len) {
            return 0u;
        }
        val_start = key_end + 1u;
        if (val_start >= pkt_len) {
            return 0u;
        }
        val_end = find_nul(pkt, pkt_len, val_start);
        if (val_end >= pkt_len) {
            return 0u;
        }
        key_len = key_end - pos;
        val_len = val_end - val_start;
        if (eq_icase(pkt + pos, key_len, "blksize")) {
            uint32_t v = 0u;
            if (!parse_u32_decimal(pkt + val_start, val_len, &v) || !tftp_validate_blksize(v)) {
                return 0u;
            }
            blksize = v;
            flags |= TFTP_OPT_BLKSIZE;
        } else if (eq_icase(pkt + pos, key_len, "timeout")) {
            uint32_t v = 0u;
            if (!parse_u32_decimal(pkt + val_start, val_len, &v) || !tftp_validate_timeout(v)) {
                return 0u;
            }
            timeout_sec = v;
            flags |= TFTP_OPT_TIMEOUT;
        } else if (eq_icase(pkt + pos, key_len, "tsize")) {
            uint32_t v = 0u;
            if (!parse_u32_decimal(pkt + val_start, val_len, &v)) {
                return 0u;
            }
            tsize = v;
            flags |= TFTP_OPT_TSIZE;
        } else {
            flags |= TFTP_OPT_UNKNOWN;
        }
        opt_count++;
        pos = val_end + 1u;
    }

    result_write_u32(0u, blksize);
    result_write_u32(1u, timeout_sec);
    result_write_u32(2u, tsize);
    result_write_u32(3u, flags);
    result_write_u32(4u, opt_count);
    return 1u;
}

/* ------------------------------------------------------------------ */
/* Transfer state machine (tftp_lib.c TftpdRetransmit + block logic)  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tftp_fsm_next_block(uint32_t cur_block) {
    return (cur_block + 1u) & 0xFFFFu;
}

WASM_EXPORT uint32_t tftp_fsm_is_final_block(uint32_t data_len, uint32_t blksize) {
    return (data_len < blksize) ? 1u : 0u;
}

WASM_EXPORT uint32_t tftp_fsm_init(uint32_t is_write, uint32_t blksize,
                                   uint32_t fixed_timeout_sec, uint32_t has_oack) {
    uint32_t bs = (blksize == 0u) ? TFTP_DEFAULT_BLKSIZE : blksize;
    if (!tftp_validate_blksize(bs)) {
        return 0u;
    }
    g_fsm.is_write = (is_write != 0u) ? 1u : 0u;
    /* Block 0 is used for WRQ ACK(0) and OACK acknowledgement. */
    g_fsm.block_num = (g_fsm.is_write != 0u || has_oack != 0u) ? 0u : 1u;
    g_fsm.block_size = bs;
    g_fsm.retries = 0u;
    if (fixed_timeout_sec != 0u) {
        if (!tftp_validate_timeout(fixed_timeout_sec)) {
            return 0u;
        }
        g_fsm.fixed_timer = 1u;
        g_fsm.fixed_timeout_ms = fixed_timeout_sec * 1000u;
        g_fsm.due_time_ms = g_fsm.fixed_timeout_ms;
    } else {
        g_fsm.fixed_timer = 0u;
        g_fsm.fixed_timeout_ms = TFTPD_INITIAL_TIMEOUT * 1000u;
        g_fsm.due_time_ms = TFTPD_INITIAL_TIMEOUT * 1000u;
    }
    g_fsm.done = 0u;
    g_fsm.closing = 0u;
    g_fsm.bytes_total = 0u;
    g_fsm.active = 1u;
    return 1u;
}

WASM_EXPORT uint32_t tftp_fsm_on_data_sent(uint32_t data_len) {
    if (g_fsm.active == 0u || g_fsm.closing != 0u) {
        return 0u;
    }
    g_fsm.bytes_total += data_len;
    g_fsm.retries = 0u;
    g_fsm.due_time_ms = g_fsm.fixed_timeout_ms;
    if (data_len < g_fsm.block_size) {
        g_fsm.done = 1u;
    }
    return g_fsm.done;
}

/* Returns: 0 = duplicate/ignored, 1 = accepted (continue), 2 = accepted (transfer done). */
WASM_EXPORT uint32_t tftp_fsm_on_ack(uint32_t ack_block) {
    if (g_fsm.active == 0u || g_fsm.closing != 0u) {
        return 0u;
    }
    if ((ack_block & 0xFFFFu) != g_fsm.block_num) {
        return 0u;
    }
    g_fsm.retries = 0u;
    g_fsm.due_time_ms = g_fsm.fixed_timeout_ms;
    if (g_fsm.done != 0u) {
        g_fsm.closing = 1u;
        return 2u;
    }
    g_fsm.block_num = tftp_fsm_next_block(g_fsm.block_num);
    return 1u;
}

/* Returns: 0 = duplicate/out-of-order, 1 = accepted (continue), 2 = accepted (final block). */
WASM_EXPORT uint32_t tftp_fsm_on_data_recv(uint32_t pkt_block, uint32_t data_len) {
    uint32_t expected;
    if (g_fsm.active == 0u || g_fsm.closing != 0u) {
        return 0u;
    }
    expected = (g_fsm.is_write != 0u) ? tftp_fsm_next_block(g_fsm.block_num) : g_fsm.block_num;
    if ((pkt_block & 0xFFFFu) != expected) {
        return 0u;
    }
    g_fsm.block_num = expected;
    if (g_fsm.is_write == 0u) {
        g_fsm.block_num = tftp_fsm_next_block(g_fsm.block_num);
    }
    g_fsm.bytes_total += data_len;
    g_fsm.retries = 0u;
    g_fsm.due_time_ms = g_fsm.fixed_timeout_ms;
    if (data_len < g_fsm.block_size) {
        g_fsm.done = 1u;
        g_fsm.closing = 1u;
        return 2u;
    }
    return 1u;
}

/*
 * Mirrors TftpdRetransmit (tftp_lib.c lines 1553-1616).
 * Returns: 1 = retransmit with updated due_time_ms, 0 = retries exhausted (closing).
 */
WASM_EXPORT uint32_t tftp_fsm_on_timeout(void) {
    if (g_fsm.active == 0u || g_fsm.closing != 0u) {
        return 0u;
    }
    if (g_fsm.retries < MAX_TFTPD_RETRIES) {
        g_fsm.retries++;
        if (g_fsm.fixed_timer == 0u) {
            g_fsm.due_time_ms *= 2u;
            if (g_fsm.due_time_ms > TFTPD_MAX_TIMEOUT * 1000u) {
                g_fsm.due_time_ms = TFTPD_MAX_TIMEOUT * 1000u;
            }
        }
        return 1u;
    }
    g_fsm.closing = 1u;
    return 0u;
}

WASM_EXPORT uint32_t tftp_fsm_get_state(void) {
    result_write_u32(0u, g_fsm.block_num);
    result_write_u32(1u, g_fsm.block_size);
    result_write_u32(2u, g_fsm.retries);
    result_write_u32(3u, g_fsm.due_time_ms);
    result_write_u32(4u, g_fsm.fixed_timer);
    result_write_u32(5u, g_fsm.done);
    result_write_u32(6u, g_fsm.closing);
    result_write_u32(7u, g_fsm.bytes_total);
    result_write_u32(8u, g_fsm.is_write);
    return g_fsm.active;
}

/* ------------------------------------------------------------------ */
/* Netascii CRLF <-> LF conversion (TftpdDoRead / TftpdDoWrite)       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tftp_netascii_reset_state(void) {
    g_enc_prev_cr = 0u;
    g_dec_prev_cr = 0u;
    return 1u;
}

static uint32_t netascii_encode_impl(const uint8_t *src, uint32_t src_len,
                                     uint8_t *dst, uint32_t dst_cap,
                                     uint32_t *prev_cr_state, uint32_t flush_tail) {
    uint32_t i;
    uint32_t out = 0u;
    uint32_t prev_cr = *prev_cr_state;

    if (dst == (uint8_t *)0 || (src == (const uint8_t *)0 && src_len > 0u)) {
        return TFTP_ERR_SENTINEL;
    }

    for (i = 0u; i < src_len; i++) {
        uint8_t c = src[i];
        if (prev_cr != 0u) {
            if (c == (uint8_t)'\n') {
                if (out + 1u > dst_cap) {
                    return TFTP_ERR_SENTINEL;
                }
                dst[out++] = (uint8_t)'\n';
                prev_cr = 0u;
                continue;
            }
            /* Bare CR followed by non-LF gets NUL per RFC 764 / TftpdDoRead. */
            if (out + 1u > dst_cap) {
                return TFTP_ERR_SENTINEL;
            }
            dst[out++] = 0u;
            prev_cr = 0u;
        }
        if (c == (uint8_t)'\r') {
            if (out + 1u > dst_cap) {
                return TFTP_ERR_SENTINEL;
            }
            dst[out++] = (uint8_t)'\r';
            prev_cr = 1u;
        } else if (c == (uint8_t)'\n') {
            if (out + 2u > dst_cap) {
                return TFTP_ERR_SENTINEL;
            }
            dst[out++] = (uint8_t)'\r';
            dst[out++] = (uint8_t)'\n';
        } else {
            if (out + 1u > dst_cap) {
                return TFTP_ERR_SENTINEL;
            }
            dst[out++] = c;
        }
    }

    if (flush_tail != 0u && prev_cr != 0u) {
        if (out + 1u > dst_cap) {
            return TFTP_ERR_SENTINEL;
        }
        dst[out++] = 0u;
        prev_cr = 0u;
    }

    *prev_cr_state = prev_cr;
    return out;
}

static uint32_t netascii_decode_impl(const uint8_t *src, uint32_t src_len,
                                     uint8_t *dst, uint32_t dst_cap,
                                     uint32_t *prev_cr_state, uint32_t flush_tail) {
    uint32_t i;
    uint32_t out = 0u;
    uint32_t prev_cr = *prev_cr_state;

    if (dst == (uint8_t *)0 || (src == (const uint8_t *)0 && src_len > 0u)) {
        return TFTP_ERR_SENTINEL;
    }

    for (i = 0u; i < src_len; i++) {
        uint8_t c = src[i];
        if (prev_cr != 0u) {
            prev_cr = 0u;
            if (c == (uint8_t)'\n') {
                if (out + 1u > dst_cap) {
                    return TFTP_ERR_SENTINEL;
                }
                dst[out++] = (uint8_t)'\n';
                continue;
            }
            if (c == 0u) {
                if (out + 1u > dst_cap) {
                    return TFTP_ERR_SENTINEL;
                }
                dst[out++] = (uint8_t)'\r';
                continue;
            }
            if (out + 1u > dst_cap) {
                return TFTP_ERR_SENTINEL;
            }
            dst[out++] = (uint8_t)'\r';
        }
        if (c == (uint8_t)'\r') {
            prev_cr = 1u;
        } else {
            if (out + 1u > dst_cap) {
                return TFTP_ERR_SENTINEL;
            }
            dst[out++] = c;
        }
    }

    if (flush_tail != 0u && prev_cr != 0u) {
        if (out + 1u > dst_cap) {
            return TFTP_ERR_SENTINEL;
        }
        dst[out++] = (uint8_t)'\r';
        prev_cr = 0u;
    }

    *prev_cr_state = prev_cr;
    return out;
}

WASM_EXPORT uint32_t tftp_netascii_lf_to_crlf(const uint8_t *src, uint32_t src_len,
                                              uint8_t *dst, uint32_t dst_cap) {
    uint32_t st = 0u;
    return netascii_encode_impl(src, src_len, dst, dst_cap, &st, 1u);
}

WASM_EXPORT uint32_t tftp_netascii_crlf_to_lf(const uint8_t *src, uint32_t src_len,
                                              uint8_t *dst, uint32_t dst_cap) {
    uint32_t st = 0u;
    return netascii_decode_impl(src, src_len, dst, dst_cap, &st, 1u);
}

WASM_EXPORT uint32_t tftp_netascii_encode_stream(const uint8_t *src, uint32_t src_len,
                                                 uint8_t *dst, uint32_t dst_cap,
                                                 uint32_t flush_tail) {
    return netascii_encode_impl(src, src_len, dst, dst_cap, &g_enc_prev_cr, flush_tail);
}

WASM_EXPORT uint32_t tftp_netascii_decode_stream(const uint8_t *src, uint32_t src_len,
                                                 uint8_t *dst, uint32_t dst_cap,
                                                 uint32_t flush_tail) {
    return netascii_decode_impl(src, src_len, dst, dst_cap, &g_dec_prev_cr, flush_tail);
}
