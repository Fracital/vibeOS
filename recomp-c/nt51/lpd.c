/*
 * nt51-lpd.c - Windows XP SP1 LPD/LPR Print Service (lpdsvc.dll)
 * Freestanding C->WASM port of RFC 1179 command parser, Receive-Job
 * subcommand parser, control-file codec, filename sanitizer, and
 * job state machine.
 *
 * Source references (NT 5.1 XPSP1, net/tcpip/services/lpd/):
 *   lpd.h      - LPD_PORT, LF, LPD_ACK/NAK, LPDC_* commands, LPDCS_* subcommands,
 *                LPDS_* / LPDSS_* states, LPDERR_* error codes, limits
 *   lpdstruc.h - CFILE_INFO, QSTATUS, LPD_SP_STATUSQ_LIMIT, SOCKCONN
 *   parse.c    - ParseQueueName, ParseSubCommand, ParseQueueRequest,
 *                ParseControlFile
 *   job.c      - ProcessJob subcommand loop and state transitions
 *   process.c  - ServiceTheClient daemon command dispatch
 *
 * All exported parameters use uint32_t to avoid wasm signext i8 issues.
 * Zero libc imports: no memcpy/memset, no 64-bit multiplies, static buffers.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef __UINTPTR_TYPE__ uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 LPD protocol constants (lpd.h, lpdstruc.h)                  */
/* ------------------------------------------------------------------ */

#define LPD_PORT                  515u
#define LPD_LF                    0x0Au
#define LPD_CR                    0x0Du
#define LPD_SP                    0x20u
#define LPD_TAB                   0x09u
#define LPD_ACK                   0u
#define LPD_NAK                   1u

#define LPD_MAX_COMMAND_LEN       5000u
#define LPD_MAX_QUEUE_LENGTH      100u
#define LPD_MAX_CONTROL_FILE_LEN  10000000u
#define LPD_SP_STATUSQ_LIMIT      10u

/* Daemon command codes (lpd.h) */
#define LPDC_RESUME_PRINTING      1u
#define LPDC_RECEIVE_JOB          2u
#define LPDC_SEND_SHORTQ          3u
#define LPDC_SEND_LONGQ           4u
#define LPDC_REMOVE_JOBS          5u

/* Receive-Job subcommand codes (lpd.h) */
#define LPDCS_ABORT_JOB           1u
#define LPDCS_RECV_CFILE          2u
#define LPDCS_RECV_DFILE          3u

/* NT 5.1 LPD connection states (lpd.h) */
#define LPDS_INIT                 0u
#define LPDS_RESUME_PRINTING      1u
#define LPDS_RECEIVE_JOB          2u
#define LPDS_SEND_SHORTQ          3u
#define LPDS_SEND_LONGQ           4u
#define LPDS_REMOVE_JOBS          5u
#define LPDS_ALL_WENT_WELL        10u
#define LPDSS_ABORTING_JOB        21u
#define LPDSS_RECVD_CFILENAME     22u
#define LPDSS_RECVD_CFILE         23u
#define LPDSS_RECVD_DFILENAME     24u
#define LPDSS_SPOOLING            25u

/* NT 5.1 LPD error codes (lpd.h) */
#define LPD_NO_ERROR              0u
#define LPDERR_BASE               20000u
#define LPDERR_NOBUFS             (LPDERR_BASE + 1u)
#define LPDERR_NORESPONSE         (LPDERR_BASE + 2u)
#define LPDERR_BADFORMAT          (LPDERR_BASE + 3u)
#define LPDERR_NOPRINTER          (LPDERR_BASE + 4u)
#define LPDERR_JOBABORTED         (LPDERR_BASE + 5u)
#define LPDERR_GODKNOWS           (LPDERR_BASE + 6u)

/* Print format classifications (lpd.h: LPD_PF_RAW_DATA / LPD_PF_TEXT_DATA) */
#define LPD_PF_NONE               0u
#define LPD_PF_RAW_DATA           1u
#define LPD_PF_TEXT_DATA          2u

/* High-level LPD job state machine */
#define LPD_FSM_IDLE              0u
#define LPD_FSM_RECV_CMD          1u
#define LPD_FSM_RECV_CTRL         2u
#define LPD_FSM_RECV_DATA         3u
#define LPD_FSM_QUEUED            4u
#define LPD_FSM_PRINTING          5u
#define LPD_FSM_ABORTED           6u
#define LPD_FSM_ERROR             7u

/* Job FSM events */
#define LPD_EVT_RESET             0u
#define LPD_EVT_BEGIN_CMD         1u
#define LPD_EVT_SUBCMD_CTRL       2u
#define LPD_EVT_SUBCMD_DATA       3u
#define LPD_EVT_CTRL_DONE         4u
#define LPD_EVT_DATA_DONE         5u
#define LPD_EVT_ENQUEUE           6u
#define LPD_EVT_START_PRINT       7u
#define LPD_EVT_COMPLETE          8u
#define LPD_EVT_ABORT             9u
#define LPD_EVT_ERROR             10u

/* Sanitizer file kinds */
#define LPD_FILE_INVALID          0u
#define LPD_FILE_CONTROL          1u
#define LPD_FILE_DATA             2u

/* Control-file field IDs for getter export */
#define CF_FIELD_HOST             1u  /* 'H' */
#define CF_FIELD_USER             2u  /* 'P' */
#define CF_FIELD_JOB              3u  /* 'J' */
#define CF_FIELD_CLASS            4u  /* 'C' */
#define CF_FIELD_BANNER           5u  /* 'L' */
#define CF_FIELD_MAIL             6u  /* 'M' */
#define CF_FIELD_SRC              7u  /* 'N' */
#define CF_FIELD_TITLE            8u  /* 'T' */
#define CF_FIELD_UNLINK           9u  /* 'U' */
#define CF_FIELD_FORMAT_FILE      10u /* f/l/o/p/r/v/t/d/c/g/n */
#define CF_FIELD_SYMLINK          11u /* 'S' */

/* Control-file presence bitmask flags */
#define CF_FLAG_HOST              (1u << 0)
#define CF_FLAG_USER              (1u << 1)
#define CF_FLAG_JOB               (1u << 2)
#define CF_FLAG_CLASS             (1u << 3)
#define CF_FLAG_BANNER            (1u << 4)
#define CF_FLAG_MAIL              (1u << 5)
#define CF_FLAG_SRC               (1u << 6)
#define CF_FLAG_TITLE             (1u << 7)
#define CF_FLAG_UNLINK            (1u << 8)
#define CF_FLAG_SYMLINK           (1u << 9)
#define CF_FLAG_FORMAT_SET        (1u << 10)
#define CF_FLAG_UNSUPPORTED       (1u << 11)
#define CF_FLAG_MULTI_DOC         (1u << 12)

/* Buffer sizes (static to keep wasm32 stack minimal) */
#define LPD_IO_BUF_SIZE           4096u
#define LPD_NAME_MAX              128u
#define LPD_AGENT_MAX             64u
#define LPD_MAX_STR               256u
#define LPD_LIST_ITEM_MAX         64u

/* ------------------------------------------------------------------ */
/* Static working state                                               */
/* ------------------------------------------------------------------ */

static uint8_t g_io_buf[LPD_IO_BUF_SIZE];
static uint8_t g_out_buf[LPD_IO_BUF_SIZE];

typedef struct {
    uint32_t cmd_code;
    uint32_t nt_state;
    uint32_t error_code;
    uint8_t  queue[LPD_NAME_MAX];
    uint32_t queue_len;
    uint8_t  agent[LPD_AGENT_MAX];
    uint32_t agent_len;
    uint32_t user_count;
    uint8_t  users[LPD_SP_STATUSQ_LIMIT][LPD_LIST_ITEM_MAX];
    uint32_t user_lens[LPD_SP_STATUSQ_LIMIT];
    uint32_t job_id_count;
    uint32_t job_ids[LPD_SP_STATUSQ_LIMIT];
} LPD_CMD_STATE;

typedef struct {
    uint32_t subcmd_code;
    uint32_t byte_count;
    uint32_t error_code;
    uint8_t  filename[LPD_NAME_MAX];
    uint32_t filename_len;
} LPD_SUBCMD_STATE;

typedef struct {
    uint32_t flags;
    uint32_t error_code;
    uint32_t print_format;      /* LPD_PF_RAW_DATA or LPD_PF_TEXT_DATA */
    uint32_t format_cmd;        /* ASCII code of f/l/o/p/r/v/t/d/c/g/n */
    uint32_t indent_count;      /* 'I' */
    uint32_t width;             /* 'W' */
    uint32_t num_copies;        /* 'K' or '#' */
    uint32_t doc_count;
    uint32_t line_count;
    uint32_t unlink_count;
    uint8_t  host[LPD_MAX_STR];
    uint32_t host_len;
    uint8_t  user[LPD_MAX_STR];
    uint32_t user_len;
    uint8_t  job[LPD_MAX_STR];
    uint32_t job_len;
    uint8_t  cls[LPD_MAX_STR];
    uint32_t cls_len;
    uint8_t  banner[LPD_MAX_STR];
    uint32_t banner_len;
    uint8_t  mail[LPD_MAX_STR];
    uint32_t mail_len;
    uint8_t  src[LPD_MAX_STR];
    uint32_t src_len;
    uint8_t  title[LPD_MAX_STR];
    uint32_t title_len;
    uint8_t  unlink_file[LPD_MAX_STR];
    uint32_t unlink_len;
    uint8_t  symlink[LPD_MAX_STR];
    uint32_t symlink_len;
    uint8_t  format_file[LPD_MAX_STR];
    uint32_t format_file_len;
} LPD_CFILE_STATE;

typedef struct {
    uint32_t state;             /* LPD_FSM_* */
    uint32_t nt_state;          /* LPDS_* / LPDSS_* */
    uint32_t last_error;        /* LPD_NO_ERROR or LPDERR_* */
    uint32_t job_id;            /* 0..999 parsed job number */
    uint32_t ctrl_expected;
    uint32_t ctrl_received;
    uint32_t data_expected;
    uint32_t data_received;
    uint32_t ctrl_complete;
    uint32_t data_complete;
    uint32_t jobs_queued;
    uint32_t jobs_printed;
    uint32_t jobs_aborted;
} LPD_JOB_FSM;

typedef struct {
    uint32_t valid;
    uint32_t file_kind;         /* LPD_FILE_* */
    uint32_t job_number;        /* 0..999 */
    uint8_t  prefix_letter;     /* usually 'A'..'Z' or 'a'..'z' */
    uint8_t  host[LPD_NAME_MAX];
    uint32_t host_len;
    uint8_t  sanitized[LPD_NAME_MAX];
    uint32_t sanitized_len;
} LPD_SANITIZE_STATE;

static LPD_CMD_STATE      g_cmd;
static LPD_SUBCMD_STATE   g_subcmd;
static LPD_CFILE_STATE    g_cfile;
static LPD_JOB_FSM        g_fsm;
static LPD_SANITIZE_STATE g_san;

/* ------------------------------------------------------------------ */
/* Freestanding byte/char helpers (no libc imports)                   */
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

static uint32_t is_whitespace(uint8_t ch) {
    /* lpd.h: IS_WHITE_SPACE(ch) */
    return (ch == LPD_SP || ch == LPD_TAB || ch == LPD_CR) ? 1u : 0u;
}

static uint32_t is_digit(uint8_t ch) {
    return (ch >= '0' && ch <= '9') ? 1u : 0u;
}

static uint32_t is_alpha(uint8_t ch) {
    return ((ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) ? 1u : 0u;
}

static uint32_t is_safe_host_char(uint8_t ch) {
    if (is_alpha(ch) || is_digit(ch)) {
        return 1u;
    }
    if (ch == '.' || ch == '-' || ch == '_') {
        return 1u;
    }
    return 0u;
}

static uint32_t parse_uint_dec(const uint8_t *buf, uint32_t len, uint32_t *out_val, uint32_t *out_consumed) {
    uint32_t i = 0u;
    uint32_t val = 0u;
    if (len == 0u || !is_digit(buf[0])) {
        return 0u;
    }
    while (i < len && is_digit(buf[i])) {
        uint32_t d = (uint32_t)(buf[i] - '0');
        /* Overflow check against 32-bit unsigned max (4294967295). */
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            return 0u;
        }
        val = val * 10u + d;
        i++;
    }
    *out_val = val;
    *out_consumed = i;
    return 1u;
}

static uint32_t store_field(uint8_t *dst, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t n = (len < (cap - 1u)) ? len : (cap - 1u);
    copy_bytes(dst, src, n);
    dst[n] = 0u;
    return n;
}

static void reset_cmd_state(void) {
    zero_bytes((uint8_t *)&g_cmd, (uint32_t)sizeof(g_cmd));
}

static void reset_subcmd_state(void) {
    zero_bytes((uint8_t *)&g_subcmd, (uint32_t)sizeof(g_subcmd));
}

static void reset_cfile_state(void) {
    zero_bytes((uint8_t *)&g_cfile, (uint32_t)sizeof(g_cfile));
    /* parse.c defaults */
    g_cfile.num_copies = 1u;
    g_cfile.print_format = LPD_PF_RAW_DATA;
}

static void reset_san_state(void) {
    zero_bytes((uint8_t *)&g_san, (uint32_t)sizeof(g_san));
}

/* ------------------------------------------------------------------ */
/* Buffer accessors for WASM host calls                               */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t lpd_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT uint32_t lpd_get_io_buf_size(void) {
    return LPD_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t lpd_get_out_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t lpd_get_out_buf_size(void) {
    return LPD_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t lpd_get_port(void) {
    return LPD_PORT;
}

/* ------------------------------------------------------------------ */
/* RFC 1179 Daemon command parser (parse.c: ParseQueueName /          */
/* ParseQueueRequest; process.c: ServiceTheClient)                    */
/* ------------------------------------------------------------------ */

static uint32_t lpd_parse_daemon_cmd_internal(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t cmd;
    uint32_t qstart;
    uint32_t qlen;
    uint32_t f_agent = 0u;

    reset_cmd_state();

    if (len < 3u || len > LPD_MAX_COMMAND_LEN) {
        g_cmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    /* Require LF terminator (RFC 1179 section 5, lpd.h LF). */
    if (buf[len - 1u] != LPD_LF) {
        g_cmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    cmd = (uint32_t)buf[0];
    switch (cmd) {
    case LPDC_RESUME_PRINTING:
        g_cmd.nt_state = LPDS_RESUME_PRINTING;
        break;
    case LPDC_RECEIVE_JOB:
        g_cmd.nt_state = LPDS_RECEIVE_JOB;
        break;
    case LPDC_SEND_SHORTQ:
        g_cmd.nt_state = LPDS_SEND_SHORTQ;
        break;
    case LPDC_SEND_LONGQ:
        g_cmd.nt_state = LPDS_SEND_LONGQ;
        break;
    case LPDC_REMOVE_JOBS:
        g_cmd.nt_state = LPDS_REMOVE_JOBS;
        f_agent = 1u;
        break;
    default:
        g_cmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    g_cmd.cmd_code = cmd;
    pos = 1u;
    qstart = pos;

    if (cmd == LPDC_RESUME_PRINTING || cmd == LPDC_RECEIVE_JOB) {
        /* Format: | cmd | Queue | LF | */
        while (pos < len && buf[pos] != LPD_LF) {
            if (buf[pos] == 0u) {
                g_cmd.error_code = LPDERR_BADFORMAT;
                return LPDERR_BADFORMAT;
            }
            pos++;
        }
        qlen = pos - qstart;
        if (qlen == 0u || pos != len - 1u) {
            g_cmd.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
        g_cmd.queue_len = store_field(g_cmd.queue, LPD_NAME_MAX, &buf[qstart], qlen);
        g_cmd.error_code = LPD_NO_ERROR;
        return LPD_NO_ERROR;
    }

    /*
     * Queue status / remove commands (parse.c: ParseQueueRequest):
     *   03/04: | N  | Queue | [SP List] | LF |
     *   05:    | 05 | Queue | SP Agent  | [SP List] | LF |
     */
    while (pos < len && !is_whitespace(buf[pos]) && buf[pos] != LPD_LF) {
        if (buf[pos] == 0u) {
            g_cmd.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
        pos++;
    }
    qlen = pos - qstart;
    if (qlen == 0u) {
        g_cmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }
    g_cmd.queue_len = store_field(g_cmd.queue, LPD_NAME_MAX, &buf[qstart], qlen);

    while (pos < len && is_whitespace(buf[pos])) {
        pos++;
    }

    if (pos >= len) {
        g_cmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    if (f_agent) {
        uint32_t astart = pos;
        uint32_t alen;
        if (buf[pos] == LPD_LF) {
            /* Agent field is required for 0x05 Remove Jobs. */
            g_cmd.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
        while (pos < len && !is_whitespace(buf[pos]) && buf[pos] != LPD_LF) {
            pos++;
        }
        alen = pos - astart;
        if (alen == 0u) {
            g_cmd.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
        g_cmd.agent_len = store_field(g_cmd.agent, LPD_AGENT_MAX, &buf[astart], alen);

        while (pos < len && is_whitespace(buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            g_cmd.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
    }

    while (pos < len && buf[pos] != LPD_LF) {
        uint32_t tstart;
        uint32_t tlen;

        while (pos < len && is_whitespace(buf[pos])) {
            pos++;
        }
        if (pos >= len) {
            g_cmd.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
        if (buf[pos] == LPD_LF) {
            break;
        }
        if (g_cmd.job_id_count >= LPD_SP_STATUSQ_LIMIT ||
            g_cmd.user_count >= LPD_SP_STATUSQ_LIMIT) {
            break;
        }

        tstart = pos;
        while (pos < len && !is_whitespace(buf[pos]) && buf[pos] != LPD_LF) {
            pos++;
        }
        tlen = pos - tstart;
        if (tlen == 0u) {
            break;
        }

        if (is_digit(buf[tstart])) {
            uint32_t jid = 0u;
            uint32_t consumed = 0u;
            if (parse_uint_dec(&buf[tstart], tlen, &jid, &consumed)) {
                g_cmd.job_ids[g_cmd.job_id_count++] = jid;
            }
        } else {
            uint32_t idx = g_cmd.user_count++;
            g_cmd.user_lens[idx] = store_field(g_cmd.users[idx], LPD_LIST_ITEM_MAX, &buf[tstart], tlen);
        }
    }

    g_cmd.error_code = LPD_NO_ERROR;
    return LPD_NO_ERROR;
}

WASM_EXPORT uint32_t lpd_parse_daemon_cmd(uint32_t len) {
    if (len > LPD_IO_BUF_SIZE) {
        reset_cmd_state();
        g_cmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }
    return lpd_parse_daemon_cmd_internal(g_io_buf, len);
}

WASM_EXPORT uint32_t lpd_cmd_get_code(void) { return g_cmd.cmd_code; }
WASM_EXPORT uint32_t lpd_cmd_get_nt_state(void) { return g_cmd.nt_state; }
WASM_EXPORT uint32_t lpd_cmd_get_error(void) { return g_cmd.error_code; }
WASM_EXPORT uint32_t lpd_cmd_get_queue_len(void) { return g_cmd.queue_len; }
WASM_EXPORT uint32_t lpd_cmd_get_agent_len(void) { return g_cmd.agent_len; }
WASM_EXPORT uint32_t lpd_cmd_get_user_count(void) { return g_cmd.user_count; }
WASM_EXPORT uint32_t lpd_cmd_get_job_id_count(void) { return g_cmd.job_id_count; }

WASM_EXPORT uint32_t lpd_cmd_get_job_id(uint32_t idx) {
    if (idx >= g_cmd.job_id_count) {
        return 0u;
    }
    return g_cmd.job_ids[idx];
}

WASM_EXPORT uint32_t lpd_cmd_copy_queue(uint32_t max_len) {
    uint32_t n = (g_cmd.queue_len < max_len) ? g_cmd.queue_len : max_len;
    if (n > LPD_IO_BUF_SIZE) {
        n = LPD_IO_BUF_SIZE;
    }
    copy_bytes(g_out_buf, g_cmd.queue, n);
    if (n < LPD_IO_BUF_SIZE) {
        g_out_buf[n] = 0u;
    }
    return n;
}

WASM_EXPORT uint32_t lpd_cmd_copy_agent(uint32_t max_len) {
    uint32_t n = (g_cmd.agent_len < max_len) ? g_cmd.agent_len : max_len;
    if (n > LPD_IO_BUF_SIZE) {
        n = LPD_IO_BUF_SIZE;
    }
    copy_bytes(g_out_buf, g_cmd.agent, n);
    if (n < LPD_IO_BUF_SIZE) {
        g_out_buf[n] = 0u;
    }
    return n;
}

WASM_EXPORT uint32_t lpd_cmd_copy_user(uint32_t idx, uint32_t max_len) {
    uint32_t n;
    if (idx >= g_cmd.user_count) {
        return 0u;
    }
    n = (g_cmd.user_lens[idx] < max_len) ? g_cmd.user_lens[idx] : max_len;
    if (n > LPD_IO_BUF_SIZE) {
        n = LPD_IO_BUF_SIZE;
    }
    copy_bytes(g_out_buf, g_cmd.users[idx], n);
    if (n < LPD_IO_BUF_SIZE) {
        g_out_buf[n] = 0u;
    }
    return n;
}

/* ------------------------------------------------------------------ */
/* Receive-Job subcommand parser (parse.c: ParseSubCommand)           */
/* ------------------------------------------------------------------ */

static uint32_t lpd_parse_subcmd_internal(const uint8_t *buf, uint32_t len) {
    uint32_t sub;
    uint32_t pos = 1u;
    uint32_t count = 0u;
    uint32_t consumed = 0u;
    uint32_t name_start;
    uint32_t name_len;

    reset_subcmd_state();

    if (len < 2u || len > LPD_MAX_COMMAND_LEN) {
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    if (buf[len - 1u] != LPD_LF) {
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    sub = (uint32_t)buf[0];
    if (sub == LPDCS_ABORT_JOB) {
        /* Format: | 01 | LF | */
        if (len != 2u) {
            g_subcmd.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
        g_subcmd.subcmd_code = sub;
        g_subcmd.error_code = LPD_NO_ERROR;
        return LPD_NO_ERROR;
    }

    if (sub != LPDCS_RECV_CFILE && sub != LPDCS_RECV_DFILE) {
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    /* Format: | N | Count | SP | Name | LF | */
    if (!parse_uint_dec(&buf[pos], len - pos, &count, &consumed)) {
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }
    if (count == 0u) {
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }
    if (sub == LPDCS_RECV_CFILE && count > LPD_MAX_CONTROL_FILE_LEN) {
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }
    pos += consumed;

    if (pos >= len || !is_whitespace(buf[pos])) {
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }
    while (pos < len && is_whitespace(buf[pos])) {
        pos++;
    }

    name_start = pos;
    while (pos < len && buf[pos] != LPD_LF) {
        if (buf[pos] == 0u) {
            g_subcmd.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
        pos++;
    }
    name_len = pos - name_start;
    if (name_len == 0u || pos != len - 1u) {
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    g_subcmd.subcmd_code = sub;
    g_subcmd.byte_count = count;
    g_subcmd.filename_len = store_field(g_subcmd.filename, LPD_NAME_MAX, &buf[name_start], name_len);
    g_subcmd.error_code = LPD_NO_ERROR;
    return LPD_NO_ERROR;
}

WASM_EXPORT uint32_t lpd_parse_subcmd(uint32_t len) {
    if (len > LPD_IO_BUF_SIZE) {
        reset_subcmd_state();
        g_subcmd.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }
    return lpd_parse_subcmd_internal(g_io_buf, len);
}

WASM_EXPORT uint32_t lpd_subcmd_get_code(void) { return g_subcmd.subcmd_code; }
WASM_EXPORT uint32_t lpd_subcmd_get_count(void) { return g_subcmd.byte_count; }
WASM_EXPORT uint32_t lpd_subcmd_get_error(void) { return g_subcmd.error_code; }
WASM_EXPORT uint32_t lpd_subcmd_get_filename_len(void) { return g_subcmd.filename_len; }

WASM_EXPORT uint32_t lpd_subcmd_copy_filename(uint32_t max_len) {
    uint32_t n = (g_subcmd.filename_len < max_len) ? g_subcmd.filename_len : max_len;
    if (n > LPD_IO_BUF_SIZE) {
        n = LPD_IO_BUF_SIZE;
    }
    copy_bytes(g_out_buf, g_subcmd.filename, n);
    if (n < LPD_IO_BUF_SIZE) {
        g_out_buf[n] = 0u;
    }
    return n;
}

/* ------------------------------------------------------------------ */
/* Filename sanitizer (cfA<nnn><host> / dfA<nnn><host>)               */
/* Rejects path traversal '..', '/', '\\', NUL, and control chars.    */
/* ------------------------------------------------------------------ */

static uint32_t lpd_sanitize_filename_internal(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t kind = LPD_FILE_INVALID;
    uint32_t job_num;
    uint32_t host_start = 6u;
    uint32_t host_len;

    reset_san_state();

    /* Minimum: "cfA000a" = 7 bytes. */
    if (len < 7u || len >= LPD_NAME_MAX) {
        return 0u;
    }

    /* Scan entire filename for path traversal and unsafe bytes. */
    for (i = 0u; i < len; i++) {
        uint8_t ch = buf[i];
        if (ch == 0u || ch < 0x20u || ch == 0x7Fu) {
            return 0u;
        }
        if (ch == '/' || ch == '\\' || ch == ':') {
            return 0u;
        }
        if (i + 1u < len && ch == '.' && buf[i + 1u] == '.') {
            return 0u;
        }
    }

    if (buf[0] == 'c' && buf[1] == 'f') {
        kind = LPD_FILE_CONTROL;
    } else if (buf[0] == 'd' && buf[1] == 'f') {
        kind = LPD_FILE_DATA;
    } else {
        return 0u;
    }

    if (!is_alpha(buf[2])) {
        return 0u;
    }

    if (!is_digit(buf[3]) || !is_digit(buf[4]) || !is_digit(buf[5])) {
        return 0u;
    }

    job_num = (uint32_t)(buf[3] - '0') * 100u +
              (uint32_t)(buf[4] - '0') * 10u +
              (uint32_t)(buf[5] - '0');

    host_len = len - host_start;
    if (host_len == 0u || buf[host_start] == '.' || buf[len - 1u] == '.') {
        return 0u;
    }
    for (i = host_start; i < len; i++) {
        if (!is_safe_host_char(buf[i])) {
            return 0u;
        }
    }

    g_san.valid = 1u;
    g_san.file_kind = kind;
    g_san.job_number = job_num;
    g_san.prefix_letter = buf[2];
    g_san.host_len = store_field(g_san.host, LPD_NAME_MAX, &buf[host_start], host_len);
    g_san.sanitized_len = store_field(g_san.sanitized, LPD_NAME_MAX, buf, len);
    return 1u;
}

WASM_EXPORT uint32_t lpd_sanitize_filename(uint32_t len) {
    if (len > LPD_IO_BUF_SIZE) {
        reset_san_state();
        return 0u;
    }
    return lpd_sanitize_filename_internal(g_io_buf, len);
}

WASM_EXPORT uint32_t lpd_san_is_valid(void) { return g_san.valid; }
WASM_EXPORT uint32_t lpd_san_get_kind(void) { return g_san.file_kind; }
WASM_EXPORT uint32_t lpd_san_get_job_number(void) { return g_san.job_number; }
WASM_EXPORT uint32_t lpd_san_get_prefix(void) { return (uint32_t)g_san.prefix_letter; }
WASM_EXPORT uint32_t lpd_san_get_host_len(void) { return g_san.host_len; }

WASM_EXPORT uint32_t lpd_san_copy_host(uint32_t max_len) {
    uint32_t n = (g_san.host_len < max_len) ? g_san.host_len : max_len;
    if (n > LPD_IO_BUF_SIZE) {
        n = LPD_IO_BUF_SIZE;
    }
    copy_bytes(g_out_buf, g_san.host, n);
    if (n < LPD_IO_BUF_SIZE) {
        g_out_buf[n] = 0u;
    }
    return n;
}

/* ------------------------------------------------------------------ */
/* Control file line parser (parse.c: ParseControlFile)               */
/* ------------------------------------------------------------------ */

static uint32_t lpd_parse_control_file_internal(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0u;

    reset_cfile_state();

    if (len == 0u || len > LPD_MAX_CONTROL_FILE_LEN) {
        g_cfile.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    while (pos < len) {
        uint8_t cmd = buf[pos++];
        uint32_t val_start = pos;
        uint32_t val_len;
        uint32_t parsed_num = 0u;
        uint32_t consumed = 0u;

        while (pos < len && buf[pos] != LPD_LF) {
            pos++;
        }
        if (pos >= len) {
            /* RFC 1179 requires LF terminator on every control-file line. */
            g_cfile.error_code = LPDERR_BADFORMAT;
            return LPDERR_BADFORMAT;
        }
        val_len = pos - val_start;
        pos++; /* consume LF */

        g_cfile.line_count++;

        switch (cmd) {
        case 'C':
            g_cfile.cls_len = store_field(g_cfile.cls, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_CLASS;
            break;

        case 'H':
            g_cfile.host_len = store_field(g_cfile.host, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_HOST;
            break;

        case 'I':
            if (parse_uint_dec(&buf[val_start], val_len, &parsed_num, &consumed)) {
                g_cfile.indent_count = parsed_num;
            }
            break;

        case 'J':
            g_cfile.job_len = store_field(g_cfile.job, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_JOB;
            break;

        case 'L':
            g_cfile.banner_len = store_field(g_cfile.banner, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_BANNER;
            break;

        case 'M':
            g_cfile.mail_len = store_field(g_cfile.mail, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_MAIL;
            break;

        case 'N':
            if (g_cfile.flags & CF_FLAG_SRC) {
                g_cfile.flags |= CF_FLAG_MULTI_DOC;
            } else {
                g_cfile.src_len = store_field(g_cfile.src, LPD_MAX_STR, &buf[val_start], val_len);
                g_cfile.flags |= CF_FLAG_SRC;
            }
            break;

        case 'P':
            g_cfile.user_len = store_field(g_cfile.user, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_USER;
            break;

        case 'S':
            g_cfile.symlink_len = store_field(g_cfile.symlink, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_SYMLINK;
            break;

        case 'T':
            g_cfile.title_len = store_field(g_cfile.title, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_TITLE;
            break;

        case 'U':
            g_cfile.unlink_len = store_field(g_cfile.unlink_file, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_UNLINK;
            g_cfile.unlink_count++;
            break;

        case 'W':
            if (parse_uint_dec(&buf[val_start], val_len, &parsed_num, &consumed)) {
                g_cfile.width = parsed_num;
            }
            break;

        case 'K':
        case '#':
            if (parse_uint_dec(&buf[val_start], val_len, &parsed_num, &consumed) && parsed_num > 0u) {
                g_cfile.num_copies = parsed_num;
            }
            break;

        /* Format commands from parse.c: ParseControlFile */
        case 'f':
        case 'p':
        case 'r':
            g_cfile.format_cmd = (uint32_t)cmd;
            g_cfile.print_format = LPD_PF_TEXT_DATA;
            g_cfile.format_file_len = store_field(g_cfile.format_file, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_FORMAT_SET;
            g_cfile.doc_count++;
            break;

        case 'l':
            g_cfile.format_cmd = (uint32_t)cmd;
            g_cfile.print_format = LPD_PF_RAW_DATA;
            g_cfile.format_file_len = store_field(g_cfile.format_file, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= CF_FLAG_FORMAT_SET;
            g_cfile.doc_count++;
            break;

        case 'o':
        case 'v':
        case 't':
        case 'd':
        case 'c':
        case 'g':
        case 'n':
            g_cfile.format_cmd = (uint32_t)cmd;
            g_cfile.print_format = LPD_PF_RAW_DATA;
            g_cfile.format_file_len = store_field(g_cfile.format_file, LPD_MAX_STR, &buf[val_start], val_len);
            g_cfile.flags |= (CF_FLAG_FORMAT_SET | CF_FLAG_UNSUPPORTED);
            g_cfile.doc_count++;
            break;

        case '1':
        case '2':
        case '3':
        case '4':
            g_cfile.flags |= CF_FLAG_UNSUPPORTED;
            break;

        default:
            g_cfile.flags |= CF_FLAG_UNSUPPORTED;
            break;
        }
    }

    /* RFC 1179 & parse.c require both H (host) and P (user) in control file. */
    if ((g_cfile.flags & (CF_FLAG_HOST | CF_FLAG_USER)) != (CF_FLAG_HOST | CF_FLAG_USER)) {
        g_cfile.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }

    g_cfile.error_code = LPD_NO_ERROR;
    return LPD_NO_ERROR;
}

WASM_EXPORT uint32_t lpd_parse_control_file(uint32_t len) {
    if (len > LPD_IO_BUF_SIZE) {
        reset_cfile_state();
        g_cfile.error_code = LPDERR_BADFORMAT;
        return LPDERR_BADFORMAT;
    }
    return lpd_parse_control_file_internal(g_io_buf, len);
}

WASM_EXPORT uint32_t lpd_cfile_get_flags(void) { return g_cfile.flags; }
WASM_EXPORT uint32_t lpd_cfile_get_error(void) { return g_cfile.error_code; }
WASM_EXPORT uint32_t lpd_cfile_get_format_cmd(void) { return g_cfile.format_cmd; }
WASM_EXPORT uint32_t lpd_cfile_get_print_format(void) { return g_cfile.print_format; }
WASM_EXPORT uint32_t lpd_cfile_get_num_copies(void) { return g_cfile.num_copies; }
WASM_EXPORT uint32_t lpd_cfile_get_indent(void) { return g_cfile.indent_count; }
WASM_EXPORT uint32_t lpd_cfile_get_width(void) { return g_cfile.width; }
WASM_EXPORT uint32_t lpd_cfile_get_doc_count(void) { return g_cfile.doc_count; }
WASM_EXPORT uint32_t lpd_cfile_get_line_count(void) { return g_cfile.line_count; }
WASM_EXPORT uint32_t lpd_cfile_get_unlink_count(void) { return g_cfile.unlink_count; }

WASM_EXPORT uint32_t lpd_cfile_copy_field(uint32_t field_id, uint32_t max_len) {
    const uint8_t *src = 0;
    uint32_t slen = 0u;
    uint32_t n;

    switch (field_id) {
    case CF_FIELD_HOST:        src = g_cfile.host;        slen = g_cfile.host_len;        break;
    case CF_FIELD_USER:        src = g_cfile.user;        slen = g_cfile.user_len;        break;
    case CF_FIELD_JOB:         src = g_cfile.job;         slen = g_cfile.job_len;         break;
    case CF_FIELD_CLASS:       src = g_cfile.cls;         slen = g_cfile.cls_len;         break;
    case CF_FIELD_BANNER:      src = g_cfile.banner;      slen = g_cfile.banner_len;      break;
    case CF_FIELD_MAIL:        src = g_cfile.mail;        slen = g_cfile.mail_len;        break;
    case CF_FIELD_SRC:         src = g_cfile.src;         slen = g_cfile.src_len;         break;
    case CF_FIELD_TITLE:       src = g_cfile.title;       slen = g_cfile.title_len;       break;
    case CF_FIELD_UNLINK:      src = g_cfile.unlink_file; slen = g_cfile.unlink_len;      break;
    case CF_FIELD_FORMAT_FILE: src = g_cfile.format_file; slen = g_cfile.format_file_len; break;
    case CF_FIELD_SYMLINK:     src = g_cfile.symlink;     slen = g_cfile.symlink_len;     break;
    default:
        return 0u;
    }

    n = (slen < max_len) ? slen : max_len;
    if (n > LPD_IO_BUF_SIZE) {
        n = LPD_IO_BUF_SIZE;
    }
    copy_bytes(g_out_buf, src, n);
    if (n < LPD_IO_BUF_SIZE) {
        g_out_buf[n] = 0u;
    }
    return n;
}

/* ------------------------------------------------------------------ */
/* LPD Job State Machine (job.c: ProcessJob, lpd.h: LPDS_/LPDSS_)     */
/* ------------------------------------------------------------------ */

WASM_EXPORT void lpd_job_reset(void) {
    uint32_t queued = g_fsm.jobs_queued;
    uint32_t printed = g_fsm.jobs_printed;
    uint32_t aborted = g_fsm.jobs_aborted;
    zero_bytes((uint8_t *)&g_fsm, (uint32_t)sizeof(g_fsm));
    g_fsm.state = LPD_FSM_IDLE;
    g_fsm.nt_state = LPDS_INIT;
    g_fsm.last_error = LPD_NO_ERROR;
    g_fsm.jobs_queued = queued;
    g_fsm.jobs_printed = printed;
    g_fsm.jobs_aborted = aborted;
}

WASM_EXPORT uint32_t lpd_job_transition(uint32_t event, uint32_t arg) {
    if (event == LPD_EVT_RESET) {
        lpd_job_reset();
        return g_fsm.state;
    }

    if (event == LPD_EVT_ABORT) {
        g_fsm.state = LPD_FSM_ABORTED;
        g_fsm.nt_state = LPDSS_ABORTING_JOB;
        g_fsm.last_error = LPDERR_JOBABORTED;
        g_fsm.jobs_aborted++;
        return g_fsm.state;
    }

    if (event == LPD_EVT_ERROR) {
        g_fsm.state = LPD_FSM_ERROR;
        g_fsm.last_error = (arg != 0u) ? arg : LPDERR_BADFORMAT;
        return g_fsm.state;
    }

    switch (g_fsm.state) {
    case LPD_FSM_IDLE:
        if (event == LPD_EVT_BEGIN_CMD) {
            g_fsm.state = LPD_FSM_RECV_CMD;
            g_fsm.nt_state = LPDS_RECEIVE_JOB;
            g_fsm.job_id = arg;
            g_fsm.last_error = LPD_NO_ERROR;
            return g_fsm.state;
        }
        break;

    case LPD_FSM_RECV_CMD:
        if (event == LPD_EVT_SUBCMD_CTRL) {
            g_fsm.state = LPD_FSM_RECV_CTRL;
            g_fsm.nt_state = LPDSS_RECVD_CFILENAME;
            g_fsm.ctrl_expected = arg;
            g_fsm.ctrl_received = 0u;
            return g_fsm.state;
        }
        if (event == LPD_EVT_SUBCMD_DATA) {
            g_fsm.state = LPD_FSM_RECV_DATA;
            g_fsm.nt_state = LPDSS_RECVD_DFILENAME;
            g_fsm.data_expected = arg;
            g_fsm.data_received = 0u;
            return g_fsm.state;
        }
        if (event == LPD_EVT_ENQUEUE && g_fsm.ctrl_complete && g_fsm.data_complete) {
            g_fsm.state = LPD_FSM_QUEUED;
            g_fsm.nt_state = LPDS_ALL_WENT_WELL;
            g_fsm.jobs_queued++;
            return g_fsm.state;
        }
        break;

    case LPD_FSM_RECV_CTRL:
        if (event == LPD_EVT_CTRL_DONE) {
            g_fsm.ctrl_received = arg;
            g_fsm.ctrl_complete = 1u;
            g_fsm.nt_state = LPDSS_RECVD_CFILE;
            if (g_fsm.data_complete) {
                g_fsm.state = LPD_FSM_QUEUED;
                g_fsm.nt_state = LPDS_ALL_WENT_WELL;
                g_fsm.jobs_queued++;
            } else {
                g_fsm.state = LPD_FSM_RECV_CMD;
            }
            return g_fsm.state;
        }
        break;

    case LPD_FSM_RECV_DATA:
        if (event == LPD_EVT_DATA_DONE) {
            g_fsm.data_received = arg;
            g_fsm.data_complete = 1u;
            g_fsm.nt_state = LPDSS_SPOOLING;
            if (g_fsm.ctrl_complete) {
                g_fsm.state = LPD_FSM_QUEUED;
                g_fsm.nt_state = LPDS_ALL_WENT_WELL;
                g_fsm.jobs_queued++;
            } else {
                g_fsm.state = LPD_FSM_RECV_CMD;
            }
            return g_fsm.state;
        }
        break;

    case LPD_FSM_QUEUED:
        if (event == LPD_EVT_START_PRINT) {
            g_fsm.state = LPD_FSM_PRINTING;
            g_fsm.nt_state = LPDS_RESUME_PRINTING;
            return g_fsm.state;
        }
        break;

    case LPD_FSM_PRINTING:
        if (event == LPD_EVT_COMPLETE) {
            g_fsm.state = LPD_FSM_IDLE;
            g_fsm.nt_state = LPDS_ALL_WENT_WELL;
            g_fsm.jobs_printed++;
            g_fsm.ctrl_complete = 0u;
            g_fsm.data_complete = 0u;
            return g_fsm.state;
        }
        break;

    case LPD_FSM_ABORTED:
    case LPD_FSM_ERROR:
        if (event == LPD_EVT_BEGIN_CMD) {
            lpd_job_reset();
            g_fsm.state = LPD_FSM_RECV_CMD;
            g_fsm.nt_state = LPDS_RECEIVE_JOB;
            g_fsm.job_id = arg;
            return g_fsm.state;
        }
        break;

    default:
        break;
    }

    g_fsm.state = LPD_FSM_ERROR;
    g_fsm.last_error = LPDERR_BADFORMAT;
    return g_fsm.state;
}

WASM_EXPORT uint32_t lpd_job_get_state(void) { return g_fsm.state; }
WASM_EXPORT uint32_t lpd_job_get_nt_state(void) { return g_fsm.nt_state; }
WASM_EXPORT uint32_t lpd_job_get_error(void) { return g_fsm.last_error; }
WASM_EXPORT uint32_t lpd_job_get_id(void) { return g_fsm.job_id; }
WASM_EXPORT uint32_t lpd_job_get_queued_count(void) { return g_fsm.jobs_queued; }
WASM_EXPORT uint32_t lpd_job_get_printed_count(void) { return g_fsm.jobs_printed; }
WASM_EXPORT uint32_t lpd_job_get_aborted_count(void) { return g_fsm.jobs_aborted; }
