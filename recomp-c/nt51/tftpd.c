/*
 * NT 5.1 (Windows XP SP1) TFTP Daemon (tftpd) protocol engine
 * Standalone freestanding C -> WebAssembly port.
 *
 * Source references under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/net/tcpip/services/tftp/:
 *   tftpd.h     MAX_TFTP_DATAGRAM, MAX_OACK_PACKET_LENGTH, TFTPD_* opcodes,
 *               TFTPD_ERROR_* codes, DEAD_CONTEXT_COUNT, MAX_TFTPD_RETRIES,
 *               TFTPD_INITIAL_TIMEOUT, TFTPD_MAX_TIMEOUT, CHECK_ACK macro,
 *               CONTEXT_TYPE_ENUM, TFTP_CONTEXT_HEADER, TFTP_READ_CONTEXT,
 *               TFTP_WRITE_CONTEXT, TFTPD_STAT.
 *   tftpd.c     Well-known UDP port 69, wildcard pattern rules (* and ?).
 *   tftp_lib.c  ErrorString[], IsFileNameValid, TftpdErrorPacket,
 *               TftpdProcessOptionsPhase2 (RFC 1782/1783/2348/2349 + .98 ROM
 *               blksize 1456 workaround), TftpdCanonicalizeFileName,
 *               TftpdReaper, TftpdRetransmit, TftpdResumeRead,
 *               TftpdResumeWrite, TftpdDoRead, TftpdDoWrite.
 *
 * Standards:
 *   RFC 1350 (TFTP v2, obsoletes RFC 783)
 *   RFC 1782 (TFTP Option Extension)
 *   RFC 1783 (TFTP Blocksize Option)
 *   RFC 1784 (TFTP Timeout Interval and Transfer Size Options)
 *   RFC 2090 (TFTP Multicast Option) - multicast option constant recognized
 *
 * Freestanding wasm32 rules:
 *   - uint8_t / uint32_t for exported parameters (avoid signext i8)
 *   - static buffers and static byte loops (avoid memcpy/memset, 64 KiB stack)
 *   - no 64-bit arithmetic (avoid __multi3)
 *   - plain ASCII only
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from tftpd.h and tftpd.c                                 */
/* ------------------------------------------------------------------------- */

#define TFTPD_WELL_KNOWN_PORT           69u

#define MAX_TFTP_DATAGRAM               65468u
#define MAX_OACK_PACKET_LENGTH          1460u
#define TFTPD_INITIAL_TIMEOUT           1u     /* seconds */
#define TFTPD_MAX_TIMEOUT               10u    /* seconds */
#define REAPER_INTERVAL_SEC             60u
#define MAX_TFTP_DATA                   (MAX_TFTP_DATAGRAM - 4u) /* 65464 */
#define DEFAULT_RFC1350_BLKSIZE         512u
#define DEFAULT_OACK_BLKSIZE            (MAX_OACK_PACKET_LENGTH - 4u) /* 1456 */
#define MIN_OPTION_BLKSIZE              8u
#define MAX_OPTION_BLKSIZE              65464u
#define MIN_OPTION_TIMEOUT              1u
#define MAX_OPTION_TIMEOUT              255u
#define ROM98_BLKSIZE_WORKAROUND        1456u  /* tftp_lib.c .98 ROM quirk */

#define DEAD_CONTEXT_COUNT              4u
#define MAX_TFTPD_RETRIES               10u

/* Opcodes (tftpd.h) */
#define TFTPD_RRQ                       1u
#define TFTPD_WRQ                       2u
#define TFTPD_DATA                      3u
#define TFTPD_ACK                       4u
#define TFTPD_ERROR                     5u
#define TFTPD_OACK                      6u
#define TFTPD_LOGIN                     16u
#define TFTPD_KEY                       17u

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

/* CONTEXT_TYPE_ENUM (tftpd.h) */
#define NO_CONTEXT                      0u
#define READ_CONTEXT                    1u
#define WRITE_CONTEXT                   2u
#define LOGIN_CONTEXT                   3u
#define KEY_CONTEXT                     4u

/* Transfer modes (tftp_lib.c O_TEXT / O_BINARY) */
#define TFTPD_MODE_INVALID              0u
#define TFTPD_MODE_NETASCII             1u
#define TFTPD_MODE_OCTET                2u

/* API status codes */
#define TFTPD_OK                        0u
#define TFTPD_ERR_BAD_PARAM             1u
#define TFTPD_ERR_TOO_SMALL             2u
#define TFTPD_ERR_BAD_OPCODE            3u
#define TFTPD_ERR_MALFORMED_NAME        4u
#define TFTPD_ERR_BAD_MODE              5u
#define TFTPD_ERR_OPTION_NEGOT          6u
#define TFTPD_ERR_NO_SPACE              7u
#define TFTPD_ERR_SESSION_FULL          8u
#define TFTPD_ERR_BAD_SESSION           9u
#define TFTPD_ERR_WRONG_PEER            10u
#define TFTPD_ERR_UNEXPECTED_PKT        11u

/* Retransmit actions returned by tftpd_session_retransmit_tick */
#define TFTPD_ACT_NONE                  0u
#define TFTPD_ACT_RESEND                1u
#define TFTPD_ACT_TIMEOUT               2u

/* Session process actions */
#define TFTPD_PROC_IGNORED              0u
#define TFTPD_PROC_SEND_DATA            1u
#define TFTPD_PROC_SEND_ACK             2u
#define TFTPD_PROC_COMPLETE             3u
#define TFTPD_PROC_ERROR                4u
#define TFTPD_PROC_RESEND_ACK           5u

#define TFTPD_MAX_SESSIONS              16u
#define TFTPD_MAX_FILENAME              260u
#define TFTPD_SCRATCH_SIZE              65536u

/* ------------------------------------------------------------------------- */
/* Static helpers (no libc memcpy/memset/strlen)                             */
/* ------------------------------------------------------------------------- */

static void byte_zero(void *dst, uint32_t n) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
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

static uint8_t to_lower_ascii(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static int cstr_eq_ci(const uint8_t *a, const char *b) {
    uint32_t i = 0u;
    while (b[i] != '\0') {
        if (to_lower_ascii(a[i]) != to_lower_ascii((uint8_t)b[i])) {
            return 0;
        }
        i++;
    }
    return a[i] == 0u;
}

static int is_separator(uint8_t c) {
    return (c == (uint8_t)'\\' || c == (uint8_t)'/');
}

static uint16_t read_be16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

static void write_be16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)((v >> 8) & 0xffu);
    p[1] = (uint8_t)(v & 0xffu);
}

/* Parse unsigned decimal integer strictly; returns 1 on success. */
static int parse_u32_decimal(const uint8_t *s, uint32_t max_len, uint32_t *out) {
    uint32_t i = 0u;
    uint32_t val = 0u;
    if (s == 0 || out == 0 || max_len == 0u || s[0] == 0u) {
        return 0;
    }
    while (i < max_len && s[i] != 0u) {
        uint8_t c = s[i];
        uint32_t d;
        if (c < (uint8_t)'0' || c > (uint8_t)'9') {
            return 0;
        }
        d = (uint32_t)(c - (uint8_t)'0');
        if (val > (0xffffffffu - d) / 10u) {
            return 0;
        }
        val = val * 10u + d;
        i++;
    }
    *out = val;
    return 1;
}

/* Write unsigned decimal integer into out; returns bytes written (no NUL). */
static uint32_t format_u32_decimal(uint32_t val, uint8_t *out, uint32_t cap) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    uint32_t i;
    if (out == 0 || cap == 0u) {
        return 0u;
    }
    if (val == 0u) {
        out[0] = (uint8_t)'0';
        return 1u;
    }
    while (val != 0u && n < 12u) {
        tmp[n++] = (uint8_t)((uint8_t)'0' + (uint8_t)(val % 10u));
        val /= 10u;
    }
    if (n > cap) {
        return 0u;
    }
    for (i = 0u; i < n; i++) {
        out[i] = tmp[n - 1u - i];
    }
    return n;
}

/* Append NUL-terminated bytes into buffer at *pos. */
static int append_bytes_nul(uint8_t *buf, uint32_t cap, uint32_t *pos,
                            const uint8_t *s, uint32_t n) {
    uint32_t i;
    if (*pos + n + 1u > cap) {
        return 0;
    }
    for (i = 0u; i < n; i++) {
        buf[*pos + i] = s[i];
    }
    buf[*pos + n] = 0u;
    *pos += n + 1u;
    return 1;
}

static int append_u32_nul(uint8_t *buf, uint32_t cap, uint32_t *pos, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = format_u32_decimal(val, tmp, sizeof(tmp));
    if (n == 0u) {
        return 0;
    }
    return append_bytes_nul(buf, cap, pos, tmp, n);
}

/* ------------------------------------------------------------------------- */
/* NT 5.1 ErrorString table (verbatim from tftp_lib.c)                       */
/* ------------------------------------------------------------------------- */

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

/* ------------------------------------------------------------------------- */
/* Session pool & statistics (tftpd.h: TFTP_CONTEXT_HEADER / TFTPD_STAT)     */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t in_use;
    uint32_t context_type;          /* CONTEXT_TYPE_ENUM */
    uint32_t client_ip;             /* network-order IPv4 */
    uint32_t client_port;
    uint32_t local_port;
    uint32_t block_number;          /* 16-bit logical block number */
    uint32_t block_size;
    uint32_t timeout_sec;
    uint32_t due_time_ms;
    uint32_t fixed_timer;           /* 1 if timeout option received */
    uint32_t idle_count;
    uint32_t retransmission_count;
    uint32_t file_mode;             /* TFTPD_MODE_NETASCII / OCTET */
    uint32_t file_size;
    uint32_t bytes_transferred;
    uint32_t oack_length;
    uint32_t done;
    uint32_t closing;
    uint32_t netascii_state;        /* last char state for CR/LF handling */
    uint32_t last_error_code;
} TftpdSession;

typedef struct {
    uint32_t req_read;              /* tftpd_stat.req_read */
    uint32_t req_write;             /* tftpd_stat.req_write */
    uint32_t req_error;             /* tftpd_stat.req_error */
    uint32_t req_asc;               /* tftpd_stat.req_asc */
    uint32_t req_bin;               /* tftpd_stat.req_bin */
    uint32_t bytes_sent;            /* tftpd_stat.bytes_sent */
    uint32_t bytes_recv;            /* tftpd_stat.bytes_recv */
    uint32_t errors;                /* tftpd_stat.errors */
    uint32_t oacks_sent;
    uint32_t retransmits;
    uint32_t timeouts;
    uint32_t reaped;
    uint32_t sessions_opened;
    uint32_t sessions_closed;
} TftpdStats;

static TftpdSession g_sessions[TFTPD_MAX_SESSIONS];
static TftpdStats g_stats;
static uint8_t g_scratch[TFTPD_SCRATCH_SIZE];
static uint8_t g_fname_scratch[TFTPD_MAX_FILENAME];
static uint8_t g_oack_scratch[MAX_OACK_PACKET_LENGTH];

/* ------------------------------------------------------------------------- */
/* Internal helpers ported directly from tftp_lib.c                          */
/* ------------------------------------------------------------------------- */

/* Port of IsFileNameValid(char* FileName, DWORD MaxLen) from tftp_lib.c */
static uint32_t is_nul_terminated_len(const uint8_t *buf, uint32_t max_len) {
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        if (buf[i] == 0u) {
            return i + 1u; /* length including NUL */
        }
    }
    return 0u;
}

/*
 * Port of TftpdCanonicalizeFileName from tftp_lib.c.
 * Rejects attempts to traverse above the TFTP root ("..", "a\..\..\b").
 * Normalizes '/' to '\', collapses repeated separators, strips leading
 * separators, trailing spaces before separators, and trailing separators.
 */
static uint32_t canonicalize_impl(const uint8_t *in, uint32_t in_len,
                                  uint8_t *out, uint32_t out_cap) {
    uint32_t si = 0u;
    uint32_t di = 0u;
    uint32_t last_component = 0u;

    if (in == 0 || out == 0 || out_cap == 0u) {
        return 0u;
    }

    /* Strip leading directory separators. */
    while (si < in_len && in[si] != 0u && is_separator(in[si])) {
        si++;
    }

    while (si < in_len && in[si] != 0u) {
        if (in[si] == (uint8_t)'.') {
            uint8_t c1 = (si + 1u < in_len) ? in[si + 1u] : 0u;
            uint8_t c2 = (si + 2u < in_len) ? in[si + 2u] : 0u;

            if (is_separator(c1)) {
                /* ".\" -> advance to separator */
                si++;
            } else if (c1 == (uint8_t)'.' && is_separator(c2)) {
                /* "..\" -> back up one directory component */
                si += 2u;
                if (di <= 1u) {
                    return 0u; /* attempted root escape */
                }
                di -= 2u;
                while (di > 0u && !is_separator(out[di])) {
                    di--;
                }
                if (is_separator(out[di])) {
                    di++;
                }
                last_component = di;
            } else if (c1 == (uint8_t)'.' && c2 == 0u && si + 2u <= in_len) {
                /* trailing ".." */
                if (di == 0u) {
                    return 0u;
                }
                if (di >= 1u && is_separator(out[di - 1u])) {
                    if (di == 1u) {
                        return 0u;
                    }
                    di -= 2u;
                    while (di > 0u && !is_separator(out[di])) {
                        di--;
                    }
                    if (is_separator(out[di])) {
                        di++;
                    }
                } else {
                    di = 0u;
                }
                si += 2u;
                last_component = di;
            } else {
                /* ".file" or normal dot-prefixed name */
                while (si < in_len && in[si] != 0u && !is_separator(in[si])) {
                    if (di + 1u >= out_cap) {
                        return 0u;
                    }
                    out[di++] = in[si++];
                }
            }
        } else {
            while (si < in_len && in[si] != 0u && !is_separator(in[si])) {
                if (di + 1u >= out_cap) {
                    return 0u;
                }
                out[di++] = in[si++];
            }
        }

        /* Trim trailing spaces from component (tftp_lib.c). */
        while (di > last_component && out[di - 1u] == (uint8_t)' ') {
            di--;
        }

        if (si < in_len && is_separator(in[si])) {
            if (di > 0u && !is_separator(out[di - 1u])) {
                if (di + 1u >= out_cap) {
                    return 0u;
                }
                out[di++] = (uint8_t)'\\';
            }
            while (si < in_len && is_separator(in[si])) {
                si++;
            }
            last_component = di;
        }
    }

    if (di > 0u && is_separator(out[di - 1u])) {
        di--;
    }

    out[di] = 0u;
    return di;
}

/*
 * Port of TftpdProcessOptionsPhase2 from tftp_lib.c.
 * Negotiates blksize (RFC 1783), timeout (RFC 1784), tsize (RFC 1784),
 * and recognizes multicast (RFC 2090) without crashing on unknown options.
 * Preserves the NT 5.1 .98 ROM workaround where blksize == 1456 is ignored
 * so no OACK is emitted when it is the only option.
 */
static uint32_t process_options_phase2(const uint8_t *opts, uint32_t opts_len,
                                       uint32_t opcode, uint32_t file_size,
                                       uint32_t *out_blksize,
                                       uint32_t *out_timeout,
                                       uint32_t *out_tsize,
                                       uint32_t *out_fixed_timer,
                                       uint8_t *oack_buf, uint32_t oack_cap,
                                       uint32_t *out_oack_len) {
    uint32_t pos = 0u;
    uint32_t oack_pos = 0u;
    uint32_t blksize = DEFAULT_OACK_BLKSIZE;
    uint32_t timeout = TFTPD_MAX_TIMEOUT;
    uint32_t tsize = 0u;
    uint32_t fixed_timer = 0u;
    uint32_t saw_any = 0u;

    if (oack_buf != 0 && oack_cap >= 2u) {
        byte_zero(oack_buf, oack_cap < MAX_OACK_PACKET_LENGTH ? oack_cap : MAX_OACK_PACKET_LENGTH);
        write_be16(oack_buf, TFTPD_OACK);
        oack_pos = 2u;
    }

    while (pos < opts_len && opts[pos] != 0u) {
        uint32_t opt_zlen = is_nul_terminated_len(opts + pos, opts_len - pos);
        const uint8_t *opt_name;
        uint32_t val_pos;
        uint32_t val_zlen;
        const uint8_t *opt_val;

        if (opt_zlen == 0u) {
            return TFTPD_ERR_OPTION_NEGOT;
        }
        opt_name = opts + pos;
        val_pos = pos + opt_zlen;
        if (val_pos >= opts_len) {
            return TFTPD_ERR_OPTION_NEGOT;
        }
        val_zlen = is_nul_terminated_len(opts + val_pos, opts_len - val_pos);
        if (val_zlen == 0u) {
            return TFTPD_ERR_OPTION_NEGOT;
        }
        opt_val = opts + val_pos;
        pos = val_pos + val_zlen;

        if (cstr_eq_ci(opt_name, "blksize")) {
            uint32_t req_blk = 0u;
            if (!parse_u32_decimal(opt_val, val_zlen - 1u, &req_blk)) {
                return TFTPD_ERR_OPTION_NEGOT;
            }
            if (req_blk < MIN_OPTION_BLKSIZE || req_blk > MAX_OPTION_BLKSIZE) {
                return TFTPD_ERR_OPTION_NEGOT;
            }
            /* NT 5.1 tftp_lib.c .98 ROM workaround */
            if (req_blk == ROM98_BLKSIZE_WORKAROUND) {
                blksize = DEFAULT_OACK_BLKSIZE;
                continue;
            }
            if (req_blk > MAX_TFTP_DATA) {
                req_blk = MAX_TFTP_DATA;
            }
            blksize = req_blk;
            saw_any = 1u;
            if (oack_buf != 0 && oack_cap >= 2u) {
                if (!append_bytes_nul(oack_buf, oack_cap, &oack_pos, opt_name, opt_zlen - 1u) ||
                    !append_u32_nul(oack_buf, oack_cap, &oack_pos, blksize)) {
                    return TFTPD_ERR_NO_SPACE;
                }
            }
        } else if (cstr_eq_ci(opt_name, "timeout")) {
            uint32_t req_to = 0u;
            if (!parse_u32_decimal(opt_val, val_zlen - 1u, &req_to)) {
                return TFTPD_ERR_OPTION_NEGOT;
            }
            if (req_to < MIN_OPTION_TIMEOUT || req_to > MAX_OPTION_TIMEOUT) {
                return TFTPD_ERR_OPTION_NEGOT;
            }
            timeout = req_to;
            fixed_timer = 1u;
            saw_any = 1u;
            if (oack_buf != 0 && oack_cap >= 2u) {
                if (!append_bytes_nul(oack_buf, oack_cap, &oack_pos, opt_name, opt_zlen - 1u) ||
                    !append_bytes_nul(oack_buf, oack_cap, &oack_pos, opt_val, val_zlen - 1u)) {
                    return TFTPD_ERR_NO_SPACE;
                }
            }
        } else if (cstr_eq_ci(opt_name, "tsize")) {
            uint32_t req_tsize = 0u;
            if (!parse_u32_decimal(opt_val, val_zlen - 1u, &req_tsize)) {
                return TFTPD_ERR_OPTION_NEGOT;
            }
            if (opcode == TFTPD_WRQ) {
                tsize = req_tsize;
                saw_any = 1u;
                if (oack_buf != 0 && oack_cap >= 2u) {
                    if (!append_bytes_nul(oack_buf, oack_cap, &oack_pos, opt_name, opt_zlen - 1u) ||
                        !append_bytes_nul(oack_buf, oack_cap, &oack_pos, opt_val, val_zlen - 1u)) {
                        return TFTPD_ERR_NO_SPACE;
                    }
                }
            } else {
                tsize = file_size;
                saw_any = 1u;
                if (oack_buf != 0 && oack_cap >= 2u) {
                    if (!append_bytes_nul(oack_buf, oack_cap, &oack_pos, opt_name, opt_zlen - 1u) ||
                        !append_u32_nul(oack_buf, oack_cap, &oack_pos, file_size)) {
                        return TFTPD_ERR_NO_SPACE;
                    }
                }
            }
        } else if (cstr_eq_ci(opt_name, "multicast")) {
            /* RFC 2090 multicast option is not enabled in NT 5.1 unicast daemon; skip safely. */
            continue;
        } else {
            /* Unknown option: ignore per RFC 1782 / tftp_lib.c. */
            continue;
        }
    }

    if (!saw_any) {
        blksize = DEFAULT_RFC1350_BLKSIZE;
        oack_pos = 0u;
    }

    if (out_blksize != 0) *out_blksize = blksize;
    if (out_timeout != 0) *out_timeout = timeout;
    if (out_tsize != 0) *out_tsize = tsize;
    if (out_fixed_timer != 0) *out_fixed_timer = fixed_timer;
    if (out_oack_len != 0) *out_oack_len = oack_pos;

    return TFTPD_OK;
}

static uint32_t parse_request_impl(const uint8_t *pkt, uint32_t pkt_len,
                                   uint32_t file_size,
                                   uint32_t *out_opcode,
                                   uint32_t *out_mode,
                                   uint32_t *out_blksize,
                                   uint32_t *out_timeout,
                                   uint32_t *out_tsize,
                                   uint32_t *out_fixed_timer,
                                   uint8_t *out_fname, uint32_t fname_cap,
                                   uint32_t *out_fname_len,
                                   uint8_t *out_oack, uint32_t oack_cap,
                                   uint32_t *out_oack_len) {
    uint16_t opcode;
    uint32_t name_zlen;
    uint32_t mode_off;
    uint32_t mode_zlen;
    uint32_t opts_off;
    uint32_t mode = TFTPD_MODE_INVALID;
    uint32_t canon_len;
    uint8_t mode_buf[16];
    uint32_t i;

    if (pkt == 0 || pkt_len < 4u) {
        return TFTPD_ERR_TOO_SMALL;
    }

    opcode = read_be16(pkt);
    if (opcode != TFTPD_RRQ && opcode != TFTPD_WRQ) {
        return TFTPD_ERR_BAD_OPCODE;
    }

    name_zlen = is_nul_terminated_len(pkt + 2u, pkt_len - 2u);
    if (name_zlen == 0u || name_zlen == 1u) {
        return TFTPD_ERR_MALFORMED_NAME;
    }

    mode_off = 2u + name_zlen;
    if (mode_off >= pkt_len) {
        return TFTPD_ERR_BAD_MODE;
    }
    mode_zlen = is_nul_terminated_len(pkt + mode_off, pkt_len - mode_off);
    if (mode_zlen == 0u || mode_zlen > sizeof(mode_buf)) {
        return TFTPD_ERR_BAD_MODE;
    }

    for (i = 0u; i < mode_zlen; i++) {
        mode_buf[i] = to_lower_ascii(pkt[mode_off + i]);
    }
    if (cstr_eq_ci(mode_buf, "netascii")) {
        mode = TFTPD_MODE_NETASCII;
    } else if (cstr_eq_ci(mode_buf, "octet")) {
        mode = TFTPD_MODE_OCTET;
    } else {
        return TFTPD_ERR_BAD_MODE;
    }

    canon_len = canonicalize_impl(pkt + 2u, name_zlen - 1u,
                                  out_fname != 0 ? out_fname : g_fname_scratch,
                                  out_fname != 0 ? fname_cap : sizeof(g_fname_scratch));
    if (canon_len == 0u) {
        return TFTPD_ERR_MALFORMED_NAME;
    }

    opts_off = mode_off + mode_zlen;
    if (out_opcode != 0) *out_opcode = opcode;
    if (out_mode != 0) *out_mode = mode;
    if (out_fname_len != 0) *out_fname_len = canon_len;

    if (opts_off < pkt_len && pkt[opts_off] != 0u) {
        return process_options_phase2(pkt + opts_off, pkt_len - opts_off,
                                      opcode, file_size,
                                      out_blksize, out_timeout, out_tsize,
                                      out_fixed_timer,
                                      out_oack, oack_cap, out_oack_len);
    }

    if (out_blksize != 0) *out_blksize = DEFAULT_RFC1350_BLKSIZE;
    if (out_timeout != 0) *out_timeout = TFTPD_INITIAL_TIMEOUT;
    if (out_tsize != 0) *out_tsize = 0u;
    if (out_fixed_timer != 0) *out_fixed_timer = 0u;
    if (out_oack_len != 0) *out_oack_len = 0u;
    return TFTPD_OK;
}

static int alloc_session(void) {
    uint32_t i;
    for (i = 0u; i < TFTPD_MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use) {
            byte_zero(&g_sessions[i], sizeof(g_sessions[i]));
            g_sessions[i].in_use = 1u;
            return (int)i;
        }
    }
    return -1;
}

/* ------------------------------------------------------------------------- */
/* Wildcard pattern match (tftpd.c: '*' and '?' for ValidClients/Files)      */
/* ------------------------------------------------------------------------- */

static int match_wildcard(const uint8_t *pat, uint32_t pat_len,
                          const uint8_t *str, uint32_t str_len) {
    uint32_t pi = 0u;
    uint32_t si = 0u;
    uint32_t star_pi = 0xffffffffu;
    uint32_t star_si = 0u;

    while (si < str_len) {
        if (pi < pat_len && (pat[pi] == (uint8_t)'?' ||
                             to_lower_ascii(pat[pi]) == to_lower_ascii(str[si]))) {
            pi++;
            si++;
        } else if (pi < pat_len && pat[pi] == (uint8_t)'*') {
            star_pi = pi++;
            star_si = si;
        } else if (star_pi != 0xffffffffu) {
            pi = star_pi + 1u;
            si = ++star_si;
        } else {
            return 0;
        }
    }

    while (pi < pat_len && pat[pi] == (uint8_t)'*') {
        pi++;
    }
    return pi == pat_len;
}

/* ------------------------------------------------------------------------- */
/* Exported WASM API                                                         */
/* ------------------------------------------------------------------------- */

WASM_EXPORT
void tftpd_reset(void) {
    byte_zero(g_sessions, sizeof(g_sessions));
    byte_zero(&g_stats, sizeof(g_stats));
    byte_zero(g_fname_scratch, sizeof(g_fname_scratch));
    byte_zero(g_oack_scratch, sizeof(g_oack_scratch));
}

WASM_EXPORT
uint32_t tftpd_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT
uint32_t tftpd_get_scratch_size(void) {
    return TFTPD_SCRATCH_SIZE;
}

WASM_EXPORT
uint32_t tftpd_get_opcode(const uint8_t *pkt, uint32_t pkt_len) {
    if (pkt == 0 || pkt_len < 2u) {
        return 0u;
    }
    return (uint32_t)read_be16(pkt);
}

WASM_EXPORT
uint32_t tftpd_get_block_number(const uint8_t *pkt, uint32_t pkt_len) {
    if (pkt == 0 || pkt_len < 4u) {
        return 0u;
    }
    return (uint32_t)read_be16(pkt + 2u);
}

/* Port of CHECK_ACK macro in tftpd.h */
WASM_EXPORT
uint32_t tftpd_check_ack(const uint8_t *pkt, uint32_t pkt_len,
                         uint32_t expected_opcode, uint32_t expected_block) {
    if (pkt == 0 || pkt_len < 4u) {
        return 0u;
    }
    return (read_be16(pkt) == (uint16_t)(expected_opcode & 0xffffu) &&
            read_be16(pkt + 2u) == (uint16_t)(expected_block & 0xffffu)) ? 1u : 0u;
}

WASM_EXPORT
uint32_t tftpd_canonicalize_filename(const uint8_t *in, uint32_t in_len,
                                     uint8_t *out, uint32_t out_cap) {
    return canonicalize_impl(in, in_len, out, out_cap);
}

WASM_EXPORT
uint32_t tftpd_match_pattern(const uint8_t *pat, uint32_t pat_len,
                             const uint8_t *str, uint32_t str_len) {
    if (pat == 0 || str == 0) {
        return 0u;
    }
    return match_wildcard(pat, pat_len, str, str_len) ? 1u : 0u;
}

WASM_EXPORT
uint32_t tftpd_parse_request(const uint8_t *pkt, uint32_t pkt_len,
                             uint32_t file_size,
                             uint32_t *out_info,
                             uint8_t *out_fname, uint32_t fname_cap,
                             uint8_t *out_oack, uint32_t oack_cap) {
    /*
     * out_info[6]:
     *   [0] opcode (TFTPD_RRQ / TFTPD_WRQ)
     *   [1] mode   (TFTPD_MODE_NETASCII / TFTPD_MODE_OCTET)
     *   [2] blksize
     *   [3] timeout
     *   [4] tsize
     *   [5] oack_len
     */
    uint32_t opcode = 0u, mode = 0u, blksize = 0u, timeout = 0u;
    uint32_t tsize = 0u, fixed_timer = 0u, fname_len = 0u, oack_len = 0u;
    uint32_t rc;

    rc = parse_request_impl(pkt, pkt_len, file_size,
                            &opcode, &mode, &blksize, &timeout, &tsize,
                            &fixed_timer,
                            out_fname, fname_cap, &fname_len,
                            out_oack, oack_cap, &oack_len);
    if (rc != TFTPD_OK) {
        g_stats.errors++;
        return rc;
    }

    if (out_info != 0) {
        out_info[0] = opcode;
        out_info[1] = mode;
        out_info[2] = blksize;
        out_info[3] = timeout;
        out_info[4] = tsize;
        out_info[5] = oack_len;
    }
    return TFTPD_OK;
}

WASM_EXPORT
uint32_t tftpd_build_data(uint32_t block_num,
                          const uint8_t *payload, uint32_t payload_len,
                          uint8_t *out, uint32_t out_cap) {
    if (out == 0 || payload_len > MAX_TFTP_DATA || out_cap < payload_len + 4u) {
        return 0u;
    }
    write_be16(out, TFTPD_DATA);
    write_be16(out + 2u, (uint16_t)(block_num & 0xffffu));
    if (payload != 0 && payload_len > 0u) {
        byte_copy(out + 4u, payload, payload_len);
    }
    return payload_len + 4u;
}

WASM_EXPORT
uint32_t tftpd_build_ack(uint32_t block_num, uint8_t *out, uint32_t out_cap) {
    if (out == 0 || out_cap < 4u) {
        return 0u;
    }
    write_be16(out, TFTPD_ACK);
    write_be16(out + 2u, (uint16_t)(block_num & 0xffffu));
    return 4u;
}

/* Port of TftpdErrorPacket in tftp_lib.c */
WASM_EXPORT
uint32_t tftpd_build_error(uint32_t error_code,
                           const uint8_t *msg, uint32_t msg_len,
                           uint8_t *out, uint32_t out_cap) {
    const char *def_msg;
    uint32_t len;
    if (out == 0 || out_cap < 5u) {
        return 0u;
    }
    if (error_code >= NUM_TFTP_ERROR_CODES) {
        error_code = TFTPD_ERROR_UNDEFINED;
    }
    write_be16(out, TFTPD_ERROR);
    write_be16(out + 2u, (uint16_t)error_code);

    if (msg != 0 && msg_len > 0u) {
        len = msg_len;
        if (5u + len > out_cap) {
            len = out_cap - 5u;
        }
        byte_copy(out + 4u, msg, len);
    } else {
        def_msg = g_error_strings[error_code];
        len = cstr_len(def_msg);
        if (5u + len > out_cap) {
            len = out_cap - 5u;
        }
        byte_copy(out + 4u, (const uint8_t *)def_msg, len);
    }
    out[4u + len] = 0u;
    g_stats.req_error++;
    return 5u + len;
}

WASM_EXPORT
uint32_t tftpd_parse_error(const uint8_t *pkt, uint32_t pkt_len,
                           uint32_t *out_error_code,
                           uint8_t *out_msg, uint32_t msg_cap) {
    uint32_t msg_len;
    if (pkt == 0 || pkt_len < 5u) {
        return TFTPD_ERR_TOO_SMALL;
    }
    if (read_be16(pkt) != TFTPD_ERROR) {
        return TFTPD_ERR_BAD_OPCODE;
    }
    if (out_error_code != 0) {
        *out_error_code = (uint32_t)read_be16(pkt + 2u);
    }
    msg_len = pkt_len - 4u;
    if (msg_len > 0u && pkt[pkt_len - 1u] == 0u) {
        msg_len--;
    }
    if (out_msg != 0 && msg_cap > 0u) {
        uint32_t copy_len = (msg_len < msg_cap - 1u) ? msg_len : (msg_cap - 1u);
        byte_copy(out_msg, pkt + 4u, copy_len);
        out_msg[copy_len] = 0u;
    }
    return TFTPD_OK;
}

WASM_EXPORT
uint32_t tftpd_get_error_string(uint32_t error_code, uint8_t *out, uint32_t out_cap) {
    const char *s;
    uint32_t n;
    if (out == 0 || out_cap == 0u) {
        return 0u;
    }
    if (error_code >= NUM_TFTP_ERROR_CODES) {
        error_code = TFTPD_ERROR_UNDEFINED;
    }
    s = g_error_strings[error_code];
    n = cstr_len(s);
    if (n + 1u > out_cap) {
        n = out_cap - 1u;
    }
    byte_copy(out, (const uint8_t *)s, n);
    out[n] = 0u;
    return n;
}

/* Port of netascii conversion from TftpdDoRead (tftp_lib.c) */
WASM_EXPORT
uint32_t tftpd_netascii_encode(const uint8_t *in, uint32_t in_len,
                               uint8_t *out, uint32_t out_cap,
                               uint32_t *state_io, uint32_t *out_consumed) {
    uint32_t si = 0u;
    uint32_t di = 0u;
    uint32_t state = (state_io != 0) ? *state_io : 0u;

    if (in == 0 || out == 0) {
        return 0u;
    }

    while (si < in_len && di < out_cap) {
        uint8_t c = in[si++];
        if (state == (uint32_t)'\r') {
            if (c == (uint8_t)'\n') {
                out[di++] = c;
                state = 0u;
            } else {
                out[di++] = 0u;
                if (di < out_cap) {
                    out[di++] = c;
                } else {
                    si--;
                    state = (uint32_t)'\r';
                    break;
                }
                state = (c == (uint8_t)'\r') ? (uint32_t)'\r' : 0u;
            }
        } else {
            out[di++] = c;
            state = (c == (uint8_t)'\r') ? (uint32_t)'\r' : 0u;
        }
    }

    if (state_io != 0) *state_io = state;
    if (out_consumed != 0) *out_consumed = si;
    return di;
}

/* Port of netascii conversion from TftpdDoWrite (tftp_lib.c) */
WASM_EXPORT
uint32_t tftpd_netascii_decode(const uint8_t *in, uint32_t in_len,
                               uint8_t *out, uint32_t out_cap,
                               uint32_t *state_io) {
    uint32_t si = 0u;
    uint32_t di = 0u;
    uint32_t state = (state_io != 0) ? *state_io : 0u;

    if (in == 0 || out == 0) {
        return 0u;
    }

    while (si < in_len && di < out_cap) {
        uint8_t c = in[si++];
        if (state == (uint32_t)'\r' && c == 0u) {
            state = 0u;
        } else {
            out[di++] = c;
            state = (c == (uint8_t)'\r') ? (uint32_t)'\r' : 0u;
        }
    }

    if (state_io != 0) *state_io = state;
    return di;
}

WASM_EXPORT
int32_t tftpd_session_open_read(uint32_t client_ip, uint32_t client_port,
                                uint32_t local_port,
                                const uint8_t *pkt, uint32_t pkt_len,
                                uint32_t file_size,
                                uint8_t *out_oack, uint32_t oack_cap,
                                uint32_t *out_oack_len) {
    uint32_t opcode = 0u, mode = 0u, blksize = 0u, timeout = 0u;
    uint32_t tsize = 0u, fixed_timer = 0u, fname_len = 0u, oack_len = 0u;
    uint32_t rc;
    int sid;
    TftpdSession *s;

    rc = parse_request_impl(pkt, pkt_len, file_size,
                            &opcode, &mode, &blksize, &timeout, &tsize,
                            &fixed_timer,
                            g_fname_scratch, sizeof(g_fname_scratch), &fname_len,
                            out_oack, oack_cap, &oack_len);
    if (rc != TFTPD_OK || opcode != TFTPD_RRQ) {
        g_stats.errors++;
        return -1;
    }

    sid = alloc_session();
    if (sid < 0) {
        g_stats.errors++;
        return -2;
    }

    s = &g_sessions[sid];
    s->context_type = READ_CONTEXT;
    s->client_ip = client_ip;
    s->client_port = client_port;
    s->local_port = local_port;
    s->block_number = (oack_len > 0u) ? 0u : 1u; /* ACK(0) precedes DATA(1) if OACK sent */
    s->block_size = blksize;
    s->timeout_sec = timeout;
    s->fixed_timer = fixed_timer;
    s->due_time_ms = fixed_timer ? (timeout * 1000u) : (TFTPD_INITIAL_TIMEOUT * 1000u);
    s->file_mode = mode;
    s->file_size = file_size;
    s->oack_length = oack_len;

    g_stats.req_read++;
    g_stats.sessions_opened++;
    if (mode == TFTPD_MODE_NETASCII) g_stats.req_asc++;
    else g_stats.req_bin++;
    if (oack_len > 0u) g_stats.oacks_sent++;
    if (out_oack_len != 0) *out_oack_len = oack_len;

    return sid;
}

WASM_EXPORT
int32_t tftpd_session_open_write(uint32_t client_ip, uint32_t client_port,
                                 uint32_t local_port,
                                 const uint8_t *pkt, uint32_t pkt_len,
                                 uint8_t *out_oack, uint32_t oack_cap,
                                 uint32_t *out_oack_len) {
    uint32_t opcode = 0u, mode = 0u, blksize = 0u, timeout = 0u;
    uint32_t tsize = 0u, fixed_timer = 0u, fname_len = 0u, oack_len = 0u;
    uint32_t rc;
    int sid;
    TftpdSession *s;

    rc = parse_request_impl(pkt, pkt_len, 0u,
                            &opcode, &mode, &blksize, &timeout, &tsize,
                            &fixed_timer,
                            g_fname_scratch, sizeof(g_fname_scratch), &fname_len,
                            out_oack, oack_cap, &oack_len);
    if (rc != TFTPD_OK || opcode != TFTPD_WRQ) {
        g_stats.errors++;
        return -1;
    }

    sid = alloc_session();
    if (sid < 0) {
        g_stats.errors++;
        return -2;
    }

    s = &g_sessions[sid];
    s->context_type = WRITE_CONTEXT;
    s->client_ip = client_ip;
    s->client_port = client_port;
    s->local_port = local_port;
    s->block_number = 0u;
    s->block_size = blksize;
    s->timeout_sec = timeout;
    s->fixed_timer = fixed_timer;
    s->due_time_ms = fixed_timer ? (timeout * 1000u) : (TFTPD_INITIAL_TIMEOUT * 1000u);
    s->file_mode = mode;
    s->file_size = tsize;
    s->oack_length = oack_len;

    g_stats.req_write++;
    g_stats.sessions_opened++;
    if (mode == TFTPD_MODE_NETASCII) g_stats.req_asc++;
    else g_stats.req_bin++;
    if (oack_len > 0u) g_stats.oacks_sent++;
    if (out_oack_len != 0) *out_oack_len = oack_len;

    return sid;
}

/* Port of TftpdResumeRead ACK progression and 32 MB rollover (block 0 -> 1) */
WASM_EXPORT
uint32_t tftpd_session_process_ack(uint32_t sid, uint32_t client_ip,
                                   uint32_t client_port,
                                   const uint8_t *pkt, uint32_t pkt_len,
                                   uint32_t next_chunk_len) {
    TftpdSession *s;
    if (sid >= TFTPD_MAX_SESSIONS || !g_sessions[sid].in_use) {
        return TFTPD_PROC_ERROR;
    }
    s = &g_sessions[sid];
    if (s->context_type != READ_CONTEXT) {
        return TFTPD_PROC_ERROR;
    }
    if (s->client_ip != client_ip || s->client_port != client_port) {
        return TFTPD_PROC_IGNORED;
    }
    if (pkt == 0 || pkt_len < 4u) {
        return TFTPD_PROC_IGNORED;
    }
    if (!tftpd_check_ack(pkt, pkt_len, TFTPD_ACK, s->block_number)) {
        return TFTPD_PROC_IGNORED;
    }

    s->retransmission_count = 0u;
    s->idle_count = 0u;

    if (s->done) {
        s->closing = 1u;
        return TFTPD_PROC_COMPLETE;
    }

    s->block_number = (s->block_number + 1u) & 0xffffu;
    if (s->block_number == 0u) {
        s->block_number = 1u; /* NT 5.1 tftp_lib.c 32 MB file roll-over */
    }
    if (!s->fixed_timer) {
        s->due_time_ms = TFTPD_INITIAL_TIMEOUT * 1000u;
    }

    s->bytes_transferred += next_chunk_len;
    g_stats.bytes_sent += next_chunk_len;
    if (next_chunk_len < s->block_size) {
        s->done = 1u;
    }
    return TFTPD_PROC_SEND_DATA;
}

/* Port of TftpdResumeWrite DATA handling and duplicate ACK resend */
WASM_EXPORT
uint32_t tftpd_session_process_data(uint32_t sid, uint32_t client_ip,
                                    uint32_t client_port,
                                    const uint8_t *pkt, uint32_t pkt_len,
                                    uint8_t *out_ack, uint32_t out_ack_cap,
                                    uint32_t *out_ack_len) {
    TftpdSession *s;
    uint32_t data_len;
    uint32_t expected_next;

    if (sid >= TFTPD_MAX_SESSIONS || !g_sessions[sid].in_use) {
        return TFTPD_PROC_ERROR;
    }
    s = &g_sessions[sid];
    if (s->context_type != WRITE_CONTEXT) {
        return TFTPD_PROC_ERROR;
    }
    if (s->client_ip != client_ip || s->client_port != client_port) {
        return TFTPD_PROC_IGNORED;
    }
    if (pkt == 0 || pkt_len < 4u) {
        return TFTPD_PROC_IGNORED;
    }

    expected_next = (s->block_number + 1u) & 0xffffu;
    if (tftpd_check_ack(pkt, pkt_len, TFTPD_DATA, expected_next)) {
        data_len = pkt_len - 4u;
        if (data_len > s->block_size) {
            return TFTPD_PROC_ERROR;
        }
        s->block_number = expected_next;
        s->idle_count = 0u;
        s->retransmission_count = 0u;
        if (!s->fixed_timer) {
            s->due_time_ms = TFTPD_INITIAL_TIMEOUT * 1000u;
        }
        s->bytes_transferred += data_len;
        g_stats.bytes_recv += data_len;

        if (out_ack != 0 && out_ack_cap >= 4u) {
            uint32_t alen = tftpd_build_ack(s->block_number, out_ack, out_ack_cap);
            if (out_ack_len != 0) *out_ack_len = alen;
        }

        if (data_len < s->block_size) {
            s->done = 1u;
            s->closing = 1u;
            return TFTPD_PROC_COMPLETE;
        }
        return TFTPD_PROC_SEND_ACK;
    }

    /* Duplicate block: resend previous ACK per TftpdResumeWrite */
    if (tftpd_check_ack(pkt, pkt_len, TFTPD_DATA, s->block_number)) {
        if (out_ack != 0 && out_ack_cap >= 4u) {
            uint32_t alen = tftpd_build_ack(s->block_number, out_ack, out_ack_cap);
            if (out_ack_len != 0) *out_ack_len = alen;
        }
        return TFTPD_PROC_RESEND_ACK;
    }

    return TFTPD_PROC_IGNORED;
}

/* Port of TftpdRetransmit from tftp_lib.c */
WASM_EXPORT
uint32_t tftpd_session_retransmit_tick(uint32_t sid) {
    TftpdSession *s;
    if (sid >= TFTPD_MAX_SESSIONS || !g_sessions[sid].in_use) {
        return TFTPD_ACT_NONE;
    }
    s = &g_sessions[sid];
    if (s->closing) {
        return TFTPD_ACT_NONE;
    }
    if (s->retransmission_count < MAX_TFTPD_RETRIES) {
        s->retransmission_count++;
        s->idle_count = 0u;
        if (!s->fixed_timer) {
            s->due_time_ms *= 2u;
            if (s->due_time_ms > TFTPD_MAX_TIMEOUT * 1000u) {
                s->due_time_ms = TFTPD_MAX_TIMEOUT * 1000u;
            }
        }
        g_stats.retransmits++;
        return TFTPD_ACT_RESEND;
    }
    s->closing = 1u;
    s->last_error_code = TFTPD_ERROR_UNDEFINED;
    g_stats.timeouts++;
    g_stats.errors++;
    return TFTPD_ACT_TIMEOUT;
}

/* Port of TftpdReaper from tftp_lib.c (DEAD_CONTEXT_COUNT = 4) */
WASM_EXPORT
uint32_t tftpd_reaper_tick(void) {
    uint32_t i;
    uint32_t reaped = 0u;
    for (i = 0u; i < TFTPD_MAX_SESSIONS; i++) {
        if (!g_sessions[i].in_use) {
            continue;
        }
        g_sessions[i].idle_count++;
        if (g_sessions[i].idle_count >= DEAD_CONTEXT_COUNT && !g_sessions[i].closing) {
            g_sessions[i].closing = 1u;
            g_sessions[i].in_use = 0u;
            g_stats.reaped++;
            g_stats.sessions_closed++;
            reaped++;
        }
    }
    return reaped;
}

WASM_EXPORT
uint32_t tftpd_session_close(uint32_t sid) {
    if (sid >= TFTPD_MAX_SESSIONS || !g_sessions[sid].in_use) {
        return TFTPD_ERR_BAD_SESSION;
    }
    g_sessions[sid].in_use = 0u;
    g_sessions[sid].closing = 1u;
    g_stats.sessions_closed++;
    return TFTPD_OK;
}

WASM_EXPORT
uint32_t tftpd_session_get_info(uint32_t sid, uint32_t *out_fields) {
    /*
     * out_fields[10]:
     *   [0] context_type
     *   [1] block_number
     *   [2] block_size
     *   [3] timeout_sec
     *   [4] due_time_ms
     *   [5] retransmission_count
     *   [6] bytes_transferred
     *   [7] done
     *   [8] closing
     *   [9] file_mode
     */
    const TftpdSession *s;
    if (sid >= TFTPD_MAX_SESSIONS || !g_sessions[sid].in_use || out_fields == 0) {
        return TFTPD_ERR_BAD_SESSION;
    }
    s = &g_sessions[sid];
    out_fields[0] = s->context_type;
    out_fields[1] = s->block_number;
    out_fields[2] = s->block_size;
    out_fields[3] = s->timeout_sec;
    out_fields[4] = s->due_time_ms;
    out_fields[5] = s->retransmission_count;
    out_fields[6] = s->bytes_transferred;
    out_fields[7] = s->done;
    out_fields[8] = s->closing;
    out_fields[9] = s->file_mode;
    return TFTPD_OK;
}

WASM_EXPORT
uint32_t tftpd_get_stats(uint32_t *out_stats) {
    /* out_stats[14] matching TftpdStats layout */
    if (out_stats == 0) {
        return TFTPD_ERR_BAD_PARAM;
    }
    out_stats[0] = g_stats.req_read;
    out_stats[1] = g_stats.req_write;
    out_stats[2] = g_stats.req_error;
    out_stats[3] = g_stats.req_asc;
    out_stats[4] = g_stats.req_bin;
    out_stats[5] = g_stats.bytes_sent;
    out_stats[6] = g_stats.bytes_recv;
    out_stats[7] = g_stats.errors;
    out_stats[8] = g_stats.oacks_sent;
    out_stats[9] = g_stats.retransmits;
    out_stats[10] = g_stats.timeouts;
    out_stats[11] = g_stats.reaped;
    out_stats[12] = g_stats.sessions_opened;
    out_stats[13] = g_stats.sessions_closed;
    return 14u;
}

WASM_EXPORT
uint32_t tftpd_get_constant(uint32_t id) {
    switch (id) {
        case 0u: return TFTPD_WELL_KNOWN_PORT;
        case 1u: return MAX_TFTP_DATAGRAM;
        case 2u: return MAX_OACK_PACKET_LENGTH;
        case 3u: return MAX_TFTP_DATA;
        case 4u: return TFTPD_INITIAL_TIMEOUT;
        case 5u: return TFTPD_MAX_TIMEOUT;
        case 6u: return REAPER_INTERVAL_SEC;
        case 7u: return DEAD_CONTEXT_COUNT;
        case 8u: return MAX_TFTPD_RETRIES;
        case 9u: return NUM_TFTP_ERROR_CODES;
        case 10u: return TFTPD_MAX_SESSIONS;
        default: return 0u;
    }
}
