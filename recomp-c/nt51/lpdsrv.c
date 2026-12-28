/*
 * Standalone freestanding C->WASM port of the NT 5.1 Line Printer Daemon
 * (lpdsvc) protocol parser, control-file parser, job state machine, and
 * queue table.
 *
 * Reference sources (NT 5.1 XPSP1):
 *   net/tcpip/services/lpd/lpd.h
 *   net/tcpip/services/lpd/lpdstruc.h
 *   net/tcpip/services/lpd/init.c
 *   net/tcpip/services/lpd/job.c
 *   net/tcpip/services/lpd/parse.c
 */

#include <stdint.h>

#ifdef __wasm__
#define LPD_EXPORT __attribute__((visibility("default")))
#else
#define LPD_EXPORT
#endif

/* Constants from net/tcpip/services/lpd/lpd.h */
#define LPD_PORT                  515u
#define LPD_BIGBUFSIZE            32000u
#define LPD_MAX_COMMAND_LEN       5000u
#define LPD_MAX_USERS             50u
#define LPD_MAX_QUEUE_LENGTH      100u
#define LPD_MAX_CONTROL_FILE_LEN  10000000u
#define LPD_MAXJOBS_ENUM          500u
#define LPD_WAIT_HINT             10000u
#define LPD_RECV_TIMEOUT          60u

#define LPD_FLD_OWNER             12u
#define LPD_FLD_STATUS            10u
#define LPD_FLD_JOBNAME           20u
#define LPD_FLD_JOBID             6u
#define LPD_FLD_SIZE              10u
#define LPD_FLD_PAGES             7u
#define LPD_FLD_PRIORITY          7u

#define LPD_ACK                   0u
#define LPD_NAK                   1u

#define LPD_CONTROLFILE           1u
#define LPD_DATAFILE              2u

#define LPD_PF_RAW_DATA           1u
#define LPD_PF_TEXT_DATA          2u

#define LPD_SHORT                 1u
#define LPD_LONG                  2u

/* LPD Command codes (lpd.h) */
#define LPDC_RESUME_PRINTING      1u
#define LPDC_RECEIVE_JOB          2u
#define LPDC_SEND_SHORTQ          3u
#define LPDC_SEND_LONGQ           4u
#define LPDC_REMOVE_JOBS          5u

/* LPD Job Subcommands (lpd.h) */
#define LPDCS_ABORT_JOB           1u
#define LPDCS_RECV_CFILE          2u
#define LPDCS_RECV_DFILE          3u

/* LPD States (lpd.h) */
#define LPDS_INIT                 0u
#define LPDS_RESUME_PRINTING      1u
#define LPDS_RECEIVE_JOB          2u
#define LPDS_SEND_SHORTQ          3u
#define LPDS_SEND_LONGQ           4u
#define LPDS_REMOVE_JOBS          5u
#define LPDS_ALL_WENT_WELL        10u

/* LPD Subcommand States (lpd.h) */
#define LPDSS_ABORTING_JOB        21u
#define LPDSS_RECVD_CFILENAME     22u
#define LPDSS_RECVD_CFILE         23u
#define LPDSS_RECVD_DFILENAME     24u
#define LPDSS_SPOOLING            25u

/* LPD Error codes (lpd.h) */
#define LPDERR_OK                 0u
#define LPDERR_BASE               20000u
#define LPDERR_NOBUFS             (LPDERR_BASE + 1u)
#define LPDERR_NORESPONSE         (LPDERR_BASE + 2u)
#define LPDERR_BADFORMAT          (LPDERR_BASE + 3u)
#define LPDERR_NOPRINTER          (LPDERR_BASE + 4u)
#define LPDERR_JOBABORTED         (LPDERR_BASE + 5u)
#define LPDERR_GODKNOWS           (LPDERR_BASE + 6u)

#define CONNECTION_CLOSED         3u

/* Limits from net/tcpip/services/lpd/lpdstruc.h */
#define LPD_SP_STATUSQ_LIMIT      10u

/* Freestanding static buffer limits */
#define LPD_SCRATCH_CAP           8192u
#define LPD_MAX_STR               128u
#define LPD_MAX_SLOTS             64u

/* Bit flags for CFILE_INFO presence (lpdstruc.h / parse.c) */
#define CF_FLAG_CLASS             (1u << 0)  /* 'C' */
#define CF_FLAG_HOST              (1u << 1)  /* 'H' (must exist) */
#define CF_FLAG_INDENT            (1u << 2)  /* 'I' */
#define CF_FLAG_JOBNAME           (1u << 3)  /* 'J' */
#define CF_FLAG_BANNER            (1u << 4)  /* 'L' */
#define CF_FLAG_MAIL              (1u << 5)  /* 'M' */
#define CF_FLAG_SRCFILE           (1u << 6)  /* 'N' */
#define CF_FLAG_USER              (1u << 7)  /* 'P' (must exist) */
#define CF_FLAG_SYMLINK           (1u << 8)  /* 'S' */
#define CF_FLAG_TITLE             (1u << 9)  /* 'T' */
#define CF_FLAG_UNLINK            (1u << 10) /* 'U' */
#define CF_FLAG_WIDTH             (1u << 11) /* 'W' */
#define CF_FLAG_FRMTD             (1u << 12) /* 'f' */
#define CF_FLAG_UNFRMTD           (1u << 13) /* 'l' */
#define CF_FLAG_PSCRPT            (1u << 14) /* 'o' */
#define CF_FLAG_PRFRMT            (1u << 15) /* 'p' */
#define CF_FLAG_FORTRAN           (1u << 16) /* 'r' */
#define CF_FLAG_TROFF             (1u << 17) /* 't'/'n'/'g'/'v' */
#define CF_FLAG_UNSUPPORTED       (1u << 18)

/* Bit flags for job slot state */
#define JOB_FLAG_IN_USE           (1u << 0)
#define JOB_FLAG_HAS_CFILE        (1u << 1)
#define JOB_FLAG_HAS_DFILE        (1u << 2)
#define JOB_FLAG_ABORTED          (1u << 3)
#define JOB_FLAG_COMPLETE         (1u << 4)
#define JOB_FLAG_RAW_OVERRIDE     (1u << 5)

/* Job state-machine events matching ProcessJob() in job.c */
#define LPD_EV_START_RECV         1u
#define LPD_EV_SUBCMD_CFILE       2u
#define LPD_EV_CFILE_DATA         3u
#define LPD_EV_SUBCMD_DFILE       4u
#define LPD_EV_DFILE_DATA         5u
#define LPD_EV_ABORT              6u
#define LPD_EV_CONN_CLOSED        7u

/* Config globals from init.c */
typedef struct {
    uint32_t max_users;
    uint32_t max_queue_length;
    uint32_t job_removal_enabled;
    uint32_t allow_print_resume;
    uint32_t always_raw;
    uint32_t recv_timeout;
} lpd_config_t;

/* COMMON_LPD counters from lpdstruc.h */
typedef struct {
    uint32_t alive_threads;
    uint32_t total_accepts;
    uint32_t max_threads;
    uint32_t total_errors;
    uint32_t idle_counter;
    uint32_t queue_length;
} lpd_common_t;

typedef struct {
    uint32_t cmd_code;
    uint32_t queue_len;
    uint32_t agent_len;
    uint32_t actual_users;
    uint32_t actual_job_ids;
    uint32_t job_ids[LPD_SP_STATUSQ_LIMIT];
    uint8_t  queue[LPD_MAX_STR];
    uint8_t  agent[LPD_MAX_STR];
    uint8_t  users[LPD_SP_STATUSQ_LIMIT][LPD_MAX_STR];
} lpd_cmd_result_t;

typedef struct {
    uint32_t subcmd_code;
    uint32_t file_len;
    uint32_t name_len;
    uint8_t  name[LPD_MAX_STR];
} lpd_subcmd_result_t;

typedef struct {
    uint32_t flags;
    uint32_t print_format;
    uint32_t num_copies;
    uint32_t indent_count;
    uint32_t width;
    uint32_t doc_count;
    uint32_t host_len;
    uint32_t user_len;
    uint32_t jobname_len;
    uint32_t srcfile_len;
    uint32_t title_len;
    uint32_t docname_len;
    uint32_t unlink_len;
    uint8_t  host[LPD_MAX_STR];
    uint8_t  user[LPD_MAX_STR];
    uint8_t  jobname[LPD_MAX_STR];
    uint8_t  srcfile[LPD_MAX_STR];
    uint8_t  title[LPD_MAX_STR];
    uint8_t  docname[LPD_MAX_STR];
    uint8_t  unlink[LPD_MAX_STR];
} lpd_cfile_result_t;

typedef struct {
    uint32_t job_id;
    uint32_t state;
    uint32_t flags;
    uint32_t cfile_len;
    uint32_t dfile_len;
    uint32_t dfile_count;
    uint32_t cfile_count;
    uint32_t last_error;
} lpd_job_slot_t;

/* Static storage to stay clear of the 64 KiB wasm stack. */
static uint8_t             g_scratch[LPD_SCRATCH_CAP];
static lpd_config_t        g_cfg;
static lpd_common_t        g_common;
static lpd_cmd_result_t    g_cmd;
static lpd_subcmd_result_t g_subcmd;
static lpd_cfile_result_t  g_cfile;
static lpd_job_slot_t      g_jobs[LPD_MAX_SLOTS];
static uint32_t            g_next_job_id;
static uint32_t            g_initialized;

/* Freestanding byte loop avoids libc memset emission. */
static void lpd_zero(void *dst, uint32_t len) {
    uint8_t *p = (uint8_t *)dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

/* Matches IS_WHITE_SPACE macro in lpd.h */
static uint32_t lpd_is_ws(uint8_t ch) {
    return (ch == ' ' || ch == '\t' || ch == '\r') ? 1u : 0u;
}

static uint32_t lpd_is_digit(uint8_t ch) {
    return (ch >= '0' && ch <= '9') ? 1u : 0u;
}

static uint32_t lpd_copy_bounded(uint8_t *dst, uint32_t dst_cap,
                                 const uint8_t *src, uint32_t src_len) {
    uint32_t n = src_len;
    uint32_t i;
    if (dst_cap == 0u) {
        return 0u;
    }
    if (n >= dst_cap) {
        n = dst_cap - 1u;
    }
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
    dst[n] = 0u;
    return n;
}

static uint32_t lpd_parse_u32(const uint8_t *p, uint32_t rem,
                              uint32_t *out_val, uint32_t *out_ok) {
    uint32_t i = 0u;
    uint32_t val = 0u;
    uint32_t digits = 0u;
    while (i < rem && lpd_is_digit(p[i])) {
        uint32_t d = (uint32_t)(p[i] - '0');
        if (val > 429496729u || (val == 429496729u && d > 5u)) {
            *out_ok = 0u;
            *out_val = 0u;
            return i;
        }
        val = val * 10u + d;
        digits++;
        i++;
    }
    *out_val = val;
    *out_ok = (digits > 0u) ? 1u : 0u;
    return i;
}

LPD_EXPORT void lpd_init(void) {
    /* Defaults match ReadRegistryValues() in net/tcpip/services/lpd/init.c */
    g_cfg.max_users = LPD_MAX_USERS;
    g_cfg.max_queue_length = LPD_MAX_QUEUE_LENGTH;
    g_cfg.job_removal_enabled = 1u;
    g_cfg.allow_print_resume = 1u;
    g_cfg.always_raw = 0u;
    g_cfg.recv_timeout = LPD_RECV_TIMEOUT;

    lpd_zero(&g_common, (uint32_t)sizeof(g_common));
    lpd_zero(&g_cmd, (uint32_t)sizeof(g_cmd));
    lpd_zero(&g_subcmd, (uint32_t)sizeof(g_subcmd));
    lpd_zero(&g_cfile, (uint32_t)sizeof(g_cfile));
    lpd_zero(g_jobs, (uint32_t)sizeof(g_jobs));
    g_next_job_id = 1u;
    g_initialized = 1u;
}

static void lpd_ensure_init(void) {
    if (!g_initialized) {
        lpd_init();
    }
}

LPD_EXPORT uint32_t lpd_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

LPD_EXPORT uint32_t lpd_buf_cap(void) {
    return LPD_SCRATCH_CAP;
}

LPD_EXPORT uint32_t lpd_default_port(void) {
    return LPD_PORT;
}

LPD_EXPORT void lpd_set_config(uint32_t max_users,
                               uint32_t max_queue_len,
                               uint32_t job_removal,
                               uint32_t allow_resume,
                               uint32_t always_raw,
                               uint32_t recv_timeout) {
    lpd_ensure_init();
    g_cfg.max_users = max_users;
    g_cfg.max_queue_length = max_queue_len;
    g_cfg.job_removal_enabled = (job_removal != 0u) ? 1u : 0u;
    g_cfg.allow_print_resume = (allow_resume != 0u) ? 1u : 0u;
    g_cfg.always_raw = (always_raw != 0u) ? 1u : 0u;
    g_cfg.recv_timeout = recv_timeout;
}

LPD_EXPORT uint32_t lpd_get_config(uint32_t field) {
    lpd_ensure_init();
    switch (field) {
    case 0u: return g_cfg.max_users;
    case 1u: return g_cfg.max_queue_length;
    case 2u: return g_cfg.job_removal_enabled;
    case 3u: return g_cfg.allow_print_resume;
    case 4u: return g_cfg.always_raw;
    case 5u: return g_cfg.recv_timeout;
    default: return 0u;
    }
}

/*
 * Parse top-level RFC 1179 command from g_scratch[0..len-1].
 * Matches ParseQueueName() and ParseQueueRequest() in parse.c.
 */
LPD_EXPORT uint32_t lpd_parse_command(uint32_t len) {
    uint32_t pos = 1u;
    uint32_t start;
    uint8_t  code;

    lpd_ensure_init();
    lpd_zero(&g_cmd, (uint32_t)sizeof(g_cmd));

    if (len < 3u || len > LPD_MAX_COMMAND_LEN || len > LPD_SCRATCH_CAP) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }

    code = g_scratch[0];
    if (code < LPDC_RESUME_PRINTING || code > LPDC_REMOVE_JOBS) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
    g_cmd.cmd_code = (uint32_t)code;

    /* Extract queue name up to LF or whitespace */
    start = pos;
    while (pos < len && g_scratch[pos] != '\n' && !lpd_is_ws(g_scratch[pos])) {
        pos++;
    }
    if (pos == start || pos >= len) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
    g_cmd.queue_len = lpd_copy_bounded(g_cmd.queue, LPD_MAX_STR,
                                       &g_scratch[start], pos - start);

    /* Simple commands 1 (resume) and 2 (receive job) end with LF */
    if (code == LPDC_RESUME_PRINTING || code == LPDC_RECEIVE_JOB) {
        if (g_scratch[pos] != '\n') {
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        return LPDERR_OK;
    }

    /* Queue status / remove commands: skip whitespace */
    while (pos < len && lpd_is_ws(g_scratch[pos])) {
        pos++;
    }
    if (pos >= len) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
    if (g_scratch[pos] == '\n') {
        if (code == LPDC_REMOVE_JOBS) {
            /* RFC 1179 command 05 requires Agent field */
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        return LPDERR_OK;
    }

    /* Command 05: extract Agent field */
    if (code == LPDC_REMOVE_JOBS) {
        start = pos;
        while (pos < len && g_scratch[pos] != '\n' && !lpd_is_ws(g_scratch[pos])) {
            pos++;
        }
        if (pos == start || pos >= len) {
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        g_cmd.agent_len = lpd_copy_bounded(g_cmd.agent, LPD_MAX_STR,
                                           &g_scratch[start], pos - start);
        while (pos < len && lpd_is_ws(g_scratch[pos])) {
            pos++;
        }
        if (pos >= len) {
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
    }

    /* Parse optional List of job IDs and usernames (LPD_SP_STATUSQ_LIMIT) */
    while (pos < len && g_scratch[pos] != '\n') {
        while (pos < len && lpd_is_ws(g_scratch[pos])) {
            pos++;
        }
        if (pos >= len) {
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        if (g_scratch[pos] == '\n') {
            break;
        }
        if (g_cmd.actual_job_ids == LPD_SP_STATUSQ_LIMIT ||
            g_cmd.actual_users == LPD_SP_STATUSQ_LIMIT) {
            break;
        }

        if (lpd_is_digit(g_scratch[pos])) {
            uint32_t jid = 0u;
            uint32_t ok = 0u;
            uint32_t consumed = lpd_parse_u32(&g_scratch[pos], len - pos, &jid, &ok);
            if (!ok) {
                g_common.total_errors++;
                return LPDERR_BADFORMAT;
            }
            g_cmd.job_ids[g_cmd.actual_job_ids++] = jid;
            pos += consumed;
            while (pos < len && g_scratch[pos] != '\n' && !lpd_is_ws(g_scratch[pos])) {
                pos++;
            }
        } else {
            start = pos;
            while (pos < len && g_scratch[pos] != '\n' && !lpd_is_ws(g_scratch[pos])) {
                pos++;
            }
            (void)lpd_copy_bounded(g_cmd.users[g_cmd.actual_users], LPD_MAX_STR,
                                   &g_scratch[start], pos - start);
            g_cmd.actual_users++;
        }
    }

    if (pos >= len || g_scratch[pos] != '\n') {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
    return LPDERR_OK;
}

/*
 * Parse RFC 1179 job subcommand from g_scratch[0..len-1].
 * Matches ParseSubCommand() in net/tcpip/services/lpd/parse.c.
 */
LPD_EXPORT uint32_t lpd_parse_subcommand(uint32_t len) {
    uint32_t pos = 1u;
    uint32_t file_len = 0u;
    uint32_t ok = 0u;
    uint32_t consumed;
    uint32_t start;
    uint8_t  code;

    lpd_ensure_init();
    lpd_zero(&g_subcmd, (uint32_t)sizeof(g_subcmd));

    if (len < 2u || len > LPD_MAX_COMMAND_LEN || len > LPD_SCRATCH_CAP) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }

    code = g_scratch[0];
    g_subcmd.subcmd_code = (uint32_t)code;

    if (code == LPDCS_ABORT_JOB) {
        if (g_scratch[1] != '\n') {
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        return LPDERR_OK;
    }

    if (code != LPDCS_RECV_CFILE && code != LPDCS_RECV_DFILE) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }

    consumed = lpd_parse_u32(&g_scratch[pos], len - pos, &file_len, &ok);
    if (!ok || file_len == 0u) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
    if (code == LPDCS_RECV_CFILE && file_len > LPD_MAX_CONTROL_FILE_LEN) {
        g_common.total_errors++;
        return LPDERR_NOBUFS;
    }
    g_subcmd.file_len = file_len;
    pos += consumed;

    while (pos < len && !lpd_is_ws(g_scratch[pos]) && g_scratch[pos] != '\n') {
        pos++;
    }
    while (pos < len && lpd_is_ws(g_scratch[pos])) {
        pos++;
    }
    if (pos >= len) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }

    start = pos;
    while (pos < len && g_scratch[pos] != '\n') {
        pos++;
    }
    if (pos >= len || pos == start) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
    g_subcmd.name_len = lpd_copy_bounded(g_subcmd.name, LPD_MAX_STR,
                                         &g_scratch[start], pos - start);
    return LPDERR_OK;
}

/*
 * Parse RFC 1179 section 7 control file from g_scratch[0..len-1].
 * Matches ParseControlFile() in net/tcpip/services/lpd/parse.c.
 */
LPD_EXPORT uint32_t lpd_parse_control_file(uint32_t len) {
    uint32_t pos = 0u;
    uint32_t doc_active = 0u;
    uint32_t val;
    uint32_t ok;

    lpd_ensure_init();
    lpd_zero(&g_cfile, (uint32_t)sizeof(g_cfile));

    if (len == 0u || len > LPD_SCRATCH_CAP) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }

    /* Defaults match ParseControlFile() in parse.c */
    g_cfile.num_copies = 1u;
    g_cfile.print_format = LPD_PF_RAW_DATA;

    while (pos < len) {
        uint8_t  key = g_scratch[pos++];
        uint32_t line_start = pos;
        uint32_t line_end = pos;
        uint32_t line_len;

        while (line_end < len && g_scratch[line_end] != '\n') {
            line_end++;
        }
        line_len = line_end - line_start;
        /* Strip optional trailing CR */
        if (line_len > 0u && g_scratch[line_start + line_len - 1u] == '\r') {
            line_len--;
        }

        switch (key) {
        case 'C':
            g_cfile.flags |= CF_FLAG_CLASS;
            break;
        case 'H':
            g_cfile.flags |= CF_FLAG_HOST;
            g_cfile.host_len = lpd_copy_bounded(g_cfile.host, LPD_MAX_STR,
                                                &g_scratch[line_start], line_len);
            break;
        case 'I':
            g_cfile.flags |= CF_FLAG_INDENT;
            (void)lpd_parse_u32(&g_scratch[line_start], line_len, &val, &ok);
            if (ok) {
                g_cfile.indent_count = val;
            }
            break;
        case 'J':
            g_cfile.flags |= CF_FLAG_JOBNAME;
            g_cfile.jobname_len = lpd_copy_bounded(g_cfile.jobname, LPD_MAX_STR,
                                                   &g_scratch[line_start], line_len);
            break;
        case 'L':
            g_cfile.flags |= CF_FLAG_BANNER;
            break;
        case 'M':
            g_cfile.flags |= CF_FLAG_MAIL;
            break;
        case 'N':
            if (g_cfile.flags & CF_FLAG_SRCFILE) {
                g_cfile.doc_count += doc_active ? 1u : 0u;
                doc_active = 0u;
            }
            g_cfile.flags |= CF_FLAG_SRCFILE;
            g_cfile.srcfile_len = lpd_copy_bounded(g_cfile.srcfile, LPD_MAX_STR,
                                                   &g_scratch[line_start], line_len);
            break;
        case 'P':
            g_cfile.flags |= CF_FLAG_USER;
            g_cfile.user_len = lpd_copy_bounded(g_cfile.user, LPD_MAX_STR,
                                                &g_scratch[line_start], line_len);
            break;
        case 'S':
            g_cfile.flags |= CF_FLAG_SYMLINK;
            break;
        case 'T':
            g_cfile.flags |= CF_FLAG_TITLE;
            g_cfile.title_len = lpd_copy_bounded(g_cfile.title, LPD_MAX_STR,
                                                 &g_scratch[line_start], line_len);
            break;
        case 'U':
            g_cfile.flags |= CF_FLAG_UNLINK;
            g_cfile.unlink_len = lpd_copy_bounded(g_cfile.unlink, LPD_MAX_STR,
                                                  &g_scratch[line_start], line_len);
            break;
        case 'W':
            g_cfile.flags |= CF_FLAG_WIDTH;
            (void)lpd_parse_u32(&g_scratch[line_start], line_len, &val, &ok);
            if (ok) {
                g_cfile.width = val;
            }
            break;
        case 'K':
        case '#':
            (void)lpd_parse_u32(&g_scratch[line_start], line_len, &val, &ok);
            if (ok && val > 0u) {
                g_cfile.num_copies = val;
            }
            break;
        case 'f':
            if (doc_active) {
                g_cfile.doc_count++;
            }
            g_cfile.flags |= CF_FLAG_FRMTD;
            g_cfile.print_format = g_cfg.always_raw ? LPD_PF_RAW_DATA : LPD_PF_TEXT_DATA;
            g_cfile.docname_len = lpd_copy_bounded(g_cfile.docname, LPD_MAX_STR,
                                                   &g_scratch[line_start], line_len);
            doc_active = 1u;
            break;
        case 'p':
            if (doc_active) {
                g_cfile.doc_count++;
            }
            g_cfile.flags |= CF_FLAG_PRFRMT;
            g_cfile.print_format = g_cfg.always_raw ? LPD_PF_RAW_DATA : LPD_PF_TEXT_DATA;
            g_cfile.docname_len = lpd_copy_bounded(g_cfile.docname, LPD_MAX_STR,
                                                   &g_scratch[line_start], line_len);
            doc_active = 1u;
            break;
        case 'r':
            if (doc_active) {
                g_cfile.doc_count++;
            }
            g_cfile.flags |= CF_FLAG_FORTRAN;
            g_cfile.print_format = g_cfg.always_raw ? LPD_PF_RAW_DATA : LPD_PF_TEXT_DATA;
            g_cfile.docname_len = lpd_copy_bounded(g_cfile.docname, LPD_MAX_STR,
                                                   &g_scratch[line_start], line_len);
            doc_active = 1u;
            break;
        case 'l':
            if (doc_active) {
                g_cfile.doc_count++;
            }
            g_cfile.flags |= CF_FLAG_UNFRMTD;
            g_cfile.print_format = LPD_PF_RAW_DATA;
            g_cfile.docname_len = lpd_copy_bounded(g_cfile.docname, LPD_MAX_STR,
                                                   &g_scratch[line_start], line_len);
            doc_active = 1u;
            break;
        case 'g':
        case 'n':
        case 'o':
        case 't':
        case 'v':
            if (doc_active) {
                g_cfile.doc_count++;
            }
            if (key == 'o') {
                g_cfile.flags |= CF_FLAG_PSCRPT;
            } else {
                g_cfile.flags |= CF_FLAG_TROFF | CF_FLAG_UNSUPPORTED;
            }
            g_cfile.print_format = LPD_PF_RAW_DATA;
            g_cfile.docname_len = lpd_copy_bounded(g_cfile.docname, LPD_MAX_STR,
                                                   &g_scratch[line_start], line_len);
            doc_active = 1u;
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

        pos = (line_end < len) ? (line_end + 1u) : len;
    }

    if (doc_active) {
        g_cfile.doc_count++;
    }

    /* RFC 1179 & parse.c require 'H' (host) and 'P' (user) */
    if ((g_cfile.flags & (CF_FLAG_HOST | CF_FLAG_USER)) !=
        (CF_FLAG_HOST | CF_FLAG_USER)) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
    return LPDERR_OK;
}

/* Parsed command getters */
LPD_EXPORT uint32_t lpd_cmd_code(void)       { return g_cmd.cmd_code; }
LPD_EXPORT uint32_t lpd_cmd_queue_ptr(void)  { return (uint32_t)(uintptr_t)g_cmd.queue; }
LPD_EXPORT uint32_t lpd_cmd_queue_len(void)  { return g_cmd.queue_len; }
LPD_EXPORT uint32_t lpd_cmd_agent_ptr(void)  { return (uint32_t)(uintptr_t)g_cmd.agent; }
LPD_EXPORT uint32_t lpd_cmd_agent_len(void)  { return g_cmd.agent_len; }
LPD_EXPORT uint32_t lpd_cmd_user_count(void) { return g_cmd.actual_users; }
LPD_EXPORT uint32_t lpd_cmd_jobid_count(void){ return g_cmd.actual_job_ids; }
LPD_EXPORT uint32_t lpd_cmd_jobid_at(uint32_t idx) {
    return (idx < g_cmd.actual_job_ids) ? g_cmd.job_ids[idx] : 0u;
}
LPD_EXPORT uint32_t lpd_cmd_user_ptr(uint32_t idx) {
    return (idx < g_cmd.actual_users) ? (uint32_t)(uintptr_t)g_cmd.users[idx] : 0u;
}

/* Parsed subcommand getters */
LPD_EXPORT uint32_t lpd_subcmd_code(void)     { return g_subcmd.subcmd_code; }
LPD_EXPORT uint32_t lpd_subcmd_file_len(void) { return g_subcmd.file_len; }
LPD_EXPORT uint32_t lpd_subcmd_name_ptr(void) { return (uint32_t)(uintptr_t)g_subcmd.name; }
LPD_EXPORT uint32_t lpd_subcmd_name_len(void) { return g_subcmd.name_len; }

/* Parsed control-file getters */
LPD_EXPORT uint32_t lpd_cfile_flags(void)        { return g_cfile.flags; }
LPD_EXPORT uint32_t lpd_cfile_print_format(void) { return g_cfile.print_format; }
LPD_EXPORT uint32_t lpd_cfile_copies(void)       { return g_cfile.num_copies; }
LPD_EXPORT uint32_t lpd_cfile_doc_count(void)    { return g_cfile.doc_count; }
LPD_EXPORT uint32_t lpd_cfile_host_ptr(void)     { return (uint32_t)(uintptr_t)g_cfile.host; }
LPD_EXPORT uint32_t lpd_cfile_host_len(void)     { return g_cfile.host_len; }
LPD_EXPORT uint32_t lpd_cfile_user_ptr(void)     { return (uint32_t)(uintptr_t)g_cfile.user; }
LPD_EXPORT uint32_t lpd_cfile_user_len(void)     { return g_cfile.user_len; }
LPD_EXPORT uint32_t lpd_cfile_jobname_ptr(void)  { return (uint32_t)(uintptr_t)g_cfile.jobname; }
LPD_EXPORT uint32_t lpd_cfile_jobname_len(void)  { return g_cfile.jobname_len; }
LPD_EXPORT uint32_t lpd_cfile_docname_ptr(void)  { return (uint32_t)(uintptr_t)g_cfile.docname; }
LPD_EXPORT uint32_t lpd_cfile_docname_len(void)  { return g_cfile.docname_len; }

/*
 * Job queue table & state machine matching ProcessJob() in job.c.
 */
LPD_EXPORT uint32_t lpd_job_alloc(void) {
    uint32_t i;
    lpd_ensure_init();

    if (g_common.queue_length >= g_cfg.max_queue_length) {
        g_common.total_errors++;
        return LPD_MAX_SLOTS;
    }

    for (i = 0u; i < LPD_MAX_SLOTS; i++) {
        if ((g_jobs[i].flags & JOB_FLAG_IN_USE) == 0u) {
            lpd_zero(&g_jobs[i], (uint32_t)sizeof(g_jobs[i]));
            g_jobs[i].job_id = g_next_job_id++;
            if (g_next_job_id == 0u) {
                g_next_job_id = 1u;
            }
            g_jobs[i].state = LPDS_INIT;
            g_jobs[i].flags = JOB_FLAG_IN_USE | (g_cfg.always_raw ? JOB_FLAG_RAW_OVERRIDE : 0u);
            g_common.total_accepts++;
            g_common.alive_threads++;
            if (g_common.alive_threads > g_common.max_threads) {
                g_common.max_threads = g_common.alive_threads;
            }
            g_common.queue_length++;
            return i;
        }
    }
    g_common.total_errors++;
    return LPD_MAX_SLOTS;
}

LPD_EXPORT uint32_t lpd_job_step(uint32_t slot, uint32_t event, uint32_t arg) {
    lpd_job_slot_t *j;
    lpd_ensure_init();

    if (slot >= LPD_MAX_SLOTS || (g_jobs[slot].flags & JOB_FLAG_IN_USE) == 0u) {
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
    j = &g_jobs[slot];

    switch (event) {
    case LPD_EV_START_RECV:
        if (j->state != LPDS_INIT) {
            j->last_error = LPDERR_BADFORMAT;
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        j->state = LPDS_RECEIVE_JOB;
        return LPDERR_OK;

    case LPD_EV_SUBCMD_CFILE:
        if (j->state != LPDS_RECEIVE_JOB && j->state != LPDSS_RECVD_CFILE &&
            j->state != LPDSS_SPOOLING) {
            j->last_error = LPDERR_BADFORMAT;
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        if (arg > LPD_MAX_CONTROL_FILE_LEN) {
            j->last_error = LPDERR_NOBUFS;
            g_common.total_errors++;
            return LPDERR_NOBUFS;
        }
        j->state = LPDSS_RECVD_CFILENAME;
        return LPDERR_OK;

    case LPD_EV_CFILE_DATA:
        if (j->state != LPDSS_RECVD_CFILENAME) {
            j->last_error = LPDERR_BADFORMAT;
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        if (arg > LPD_MAX_CONTROL_FILE_LEN) {
            j->last_error = LPDERR_NOBUFS;
            g_common.total_errors++;
            return LPDERR_NOBUFS;
        }
        j->cfile_len += arg;
        j->cfile_count++;
        j->flags |= JOB_FLAG_HAS_CFILE;
        j->state = LPDSS_RECVD_CFILE;
        return LPDERR_OK;

    case LPD_EV_SUBCMD_DFILE:
        if (j->state != LPDS_RECEIVE_JOB && j->state != LPDSS_RECVD_CFILE &&
            j->state != LPDSS_SPOOLING) {
            j->last_error = LPDERR_BADFORMAT;
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        j->state = LPDSS_RECVD_DFILENAME;
        return LPDERR_OK;

    case LPD_EV_DFILE_DATA:
        if (j->state != LPDSS_RECVD_DFILENAME && j->state != LPDSS_SPOOLING) {
            j->last_error = LPDERR_BADFORMAT;
            g_common.total_errors++;
            return LPDERR_BADFORMAT;
        }
        j->dfile_len += arg;
        j->dfile_count++;
        j->flags |= JOB_FLAG_HAS_DFILE;
        j->state = LPDSS_SPOOLING;
        return LPDERR_OK;

    case LPD_EV_ABORT:
        j->state = LPDSS_ABORTING_JOB;
        j->flags |= JOB_FLAG_ABORTED;
        j->state = LPDS_ALL_WENT_WELL;
        return LPDERR_OK;

    case LPD_EV_CONN_CLOSED:
        if (j->state == LPDSS_RECVD_CFILE || j->state == LPDSS_SPOOLING ||
            j->state == LPDS_RECEIVE_JOB) {
            j->flags |= JOB_FLAG_COMPLETE;
            j->state = LPDS_ALL_WENT_WELL;
            return LPDERR_OK;
        }
        j->last_error = LPDERR_JOBABORTED;
        g_common.total_errors++;
        return LPDERR_JOBABORTED;

    default:
        j->last_error = LPDERR_BADFORMAT;
        g_common.total_errors++;
        return LPDERR_BADFORMAT;
    }
}

LPD_EXPORT uint32_t lpd_job_get_state(uint32_t slot) {
    return (slot < LPD_MAX_SLOTS) ? g_jobs[slot].state : 0u;
}

LPD_EXPORT uint32_t lpd_job_get_flags(uint32_t slot) {
    return (slot < LPD_MAX_SLOTS) ? g_jobs[slot].flags : 0u;
}

LPD_EXPORT uint32_t lpd_job_get_id(uint32_t slot) {
    return (slot < LPD_MAX_SLOTS) ? g_jobs[slot].job_id : 0u;
}

LPD_EXPORT uint32_t lpd_job_get_cfile_len(uint32_t slot) {
    return (slot < LPD_MAX_SLOTS) ? g_jobs[slot].cfile_len : 0u;
}

LPD_EXPORT uint32_t lpd_job_get_dfile_len(uint32_t slot) {
    return (slot < LPD_MAX_SLOTS) ? g_jobs[slot].dfile_len : 0u;
}

LPD_EXPORT uint32_t lpd_job_free(uint32_t slot) {
    if (slot >= LPD_MAX_SLOTS || (g_jobs[slot].flags & JOB_FLAG_IN_USE) == 0u) {
        return LPDERR_BADFORMAT;
    }
    lpd_zero(&g_jobs[slot], (uint32_t)sizeof(g_jobs[slot]));
    if (g_common.alive_threads > 0u) {
        g_common.alive_threads--;
    }
    if (g_common.queue_length > 0u) {
        g_common.queue_length--;
    }
    g_common.idle_counter++;
    return LPDERR_OK;
}

LPD_EXPORT uint32_t lpd_job_queue_count(void) {
    return g_common.queue_length;
}

/* COMMON_LPD stats getters */
LPD_EXPORT uint32_t lpd_stat_get(uint32_t field) {
    lpd_ensure_init();
    switch (field) {
    case 0u: return g_common.alive_threads;
    case 1u: return g_common.total_accepts;
    case 2u: return g_common.max_threads;
    case 3u: return g_common.total_errors;
    case 4u: return g_common.idle_counter;
    case 5u: return g_common.queue_length;
    default: return 0u;
    }
}
