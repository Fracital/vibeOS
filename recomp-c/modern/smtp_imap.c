/*
 * Modern RFC 5321 SMTP and RFC 9051 IMAP4rev2 line-protocol command/reply
 * codec (including dot-stuffing, multiline replies, IMAP literals, and
 * mailbox/command builders) ported to standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF RFC 5321 (Simple Mail Transfer Protocol):
 *       Section 4.1.1: Command semantics (EHLO, HELO, MAIL FROM, RCPT TO,
 *                      DATA, RSET, VRFY, EXPN, HELP, NOOP, QUIT)
 *       Section 4.2:   SMTP Replies (3-digit codes, multiline "-" vs " ")
 *       Section 4.5.2: Transparency (dot-stuffing and dot-unstuffing)
 *   - IETF RFC 3207 (STARTTLS) and RFC 4954 (SMTP Service Extension for AUTH)
 *   - IETF RFC 3463 (Enhanced Mail System Status Codes X.Y.Z)
 *   - IETF RFC 9051 (Internet Message Access Protocol Version 4rev2):
 *       Section 2.2:   Commands, responses, tags, untagged, continuation
 *       Section 4.3:   Strings (atoms, quoted-strings, synchronizing literals)
 *       Section 7.1:   Status responses (OK, NO, BAD, PREAUTH, BYE) and codes
 *       Section 7.3.1: LIST response parsing
 *       Section 6:     Client commands (LOGIN, SELECT, EXAMINE, LIST, FETCH,
 *                      SEARCH, LOGOUT, NOOP, CAPABILITY, STATUS, UID)
 *   - IETF RFC 7888 (IMAP4 Extension for Non-Synchronizing Literals LITERAL+)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version & buffer capacities ---- */

#define SMTP_IMAP_ABI_VERSION     0x00010000u

#define IO_BUF_CAP                65536u
#define AUX_BUF_CAP               8192u

#define SMTP_MAX_LINE_LEN         1000u   /* RFC 5321 Section 4.5.3.1.6 */
#define SMTP_MAX_CMD_PARAMS       16u
#define SMTP_MAX_REPLY_LINES      64u
#define SMTP_REPLY_BUF_CAP        16384u
#define SMTP_CMD_BUF_CAP          2048u

#define IMAP_MAX_LINE_LEN         16384u
#define IMAP_MAX_TAG_LEN          64u
#define IMAP_MAX_LIST_FLAGS       16u
#define IMAP_LINE_BUF_CAP         16384u
#define IMAP_LIST_BUF_CAP         4096u

/* ---- Error / status codes ---- */

#define PROTO_OK                   0
#define PROTO_ERR_INVALID         -1
#define PROTO_ERR_BUFFER_SMALL    -2
#define PROTO_ERR_INJECTION       -3
#define PROTO_ERR_TOO_LONG        -4
#define PROTO_ERR_EMPTY           -5
#define PROTO_ERR_SYNTAX          -6
#define PROTO_ERR_CODE_MISMATCH   -7
#define PROTO_ERR_INCOMPLETE      -8
#define PROTO_ERR_BAD_CMD         -9
#define PROTO_ERR_BAD_PATH        -10
#define PROTO_ERR_BAD_TAG         -11
#define PROTO_ERR_BAD_LITERAL     -12
#define PROTO_ERR_OVERFLOW        -13
#define PROTO_ERR_INDEX           -14
#define PROTO_ERR_NO_CRLF         -15
#define PROTO_ERR_BAD_SEQSET      -16
#define PROTO_ERR_TOO_MANY        -17
#define PROTO_ERR_BAD_STATUS      -18
#define PROTO_ERR_BAD_MECH        -19

/* ---- SMTP command IDs ---- */

#define SMTP_CMD_NONE              0u
#define SMTP_CMD_UNKNOWN           1u
#define SMTP_CMD_EHLO              2u
#define SMTP_CMD_HELO              3u
#define SMTP_CMD_MAIL              4u
#define SMTP_CMD_RCPT              5u
#define SMTP_CMD_DATA              6u
#define SMTP_CMD_RSET              7u
#define SMTP_CMD_NOOP              8u
#define SMTP_CMD_QUIT              9u
#define SMTP_CMD_STARTTLS          10u
#define SMTP_CMD_AUTH              11u
#define SMTP_CMD_VRFY              12u
#define SMTP_CMD_EXPN              13u
#define SMTP_CMD_HELP              14u

/* ---- IMAP line kinds ---- */

#define IMAP_LINE_NONE             0u
#define IMAP_LINE_TAGGED           1u
#define IMAP_LINE_UNTAGGED         2u
#define IMAP_LINE_CONTINUATION     3u

/* ---- IMAP status codes ---- */

#define IMAP_STATUS_NONE           0u
#define IMAP_STATUS_OK             1u
#define IMAP_STATUS_NO             2u
#define IMAP_STATUS_BAD            3u
#define IMAP_STATUS_PREAUTH        4u
#define IMAP_STATUS_BYE            5u

/* ---- IMAP common response codes (RFC 9051 Section 7.1) ---- */

#define IMAP_RC_NONE               0u
#define IMAP_RC_OTHER              1u
#define IMAP_RC_ALERT              2u
#define IMAP_RC_BADCHARSET         3u
#define IMAP_RC_CAPABILITY         4u
#define IMAP_RC_PARSE              5u
#define IMAP_RC_PERMANENTFLAGS     6u
#define IMAP_RC_READ_ONLY          7u
#define IMAP_RC_READ_WRITE         8u
#define IMAP_RC_TRYCREATE          9u
#define IMAP_RC_UIDNEXT            10u
#define IMAP_RC_UIDVALIDITY        11u
#define IMAP_RC_APPENDUID          12u
#define IMAP_RC_COPYUID            13u
#define IMAP_RC_CLOSED             14u
#define IMAP_RC_AUTHENTICATIONFAILED 15u
#define IMAP_RC_AUTHORIZATIONFAILED  16u
#define IMAP_RC_EXPIRED            17u
#define IMAP_RC_PRIVACYREQUIRED    18u
#define IMAP_RC_NONEXISTENT        19u
#define IMAP_RC_ALREADYEXISTS      20u
#define IMAP_RC_INUSE              21u
#define IMAP_RC_OVERQUOTA          22u
#define IMAP_RC_CANNOT             23u
#define IMAP_RC_LIMIT              24u
#define IMAP_RC_CLIENTBUG          25u
#define IMAP_RC_SERVERBUG          26u
#define IMAP_RC_CORRUPTION         27u
#define IMAP_RC_UNAVAILABLE        28u
#define IMAP_RC_UNKNOWN_CTE        29u

/* ---- IMAP command IDs ---- */

#define IMAP_CMD_NONE              0u
#define IMAP_CMD_UNKNOWN           1u
#define IMAP_CMD_CAPABILITY        2u
#define IMAP_CMD_NOOP              3u
#define IMAP_CMD_LOGOUT            4u
#define IMAP_CMD_STARTTLS          5u
#define IMAP_CMD_AUTHENTICATE      6u
#define IMAP_CMD_LOGIN             7u
#define IMAP_CMD_ENABLE            8u
#define IMAP_CMD_SELECT            9u
#define IMAP_CMD_EXAMINE           10u
#define IMAP_CMD_CREATE            11u
#define IMAP_CMD_DELETE            12u
#define IMAP_CMD_RENAME            13u
#define IMAP_CMD_SUBSCRIBE         14u
#define IMAP_CMD_UNSUBSCRIBE       15u
#define IMAP_CMD_LIST              16u
#define IMAP_CMD_NAMESPACE         17u
#define IMAP_CMD_STATUS            18u
#define IMAP_CMD_APPEND            19u
#define IMAP_CMD_CLOSE             20u
#define IMAP_CMD_UNSELECT          21u
#define IMAP_CMD_EXPUNGE           22u
#define IMAP_CMD_SEARCH            23u
#define IMAP_CMD_FETCH             24u
#define IMAP_CMD_STORE             25u
#define IMAP_CMD_COPY              26u
#define IMAP_CMD_MOVE              27u
#define IMAP_CMD_UID               28u
#define IMAP_CMD_IDLE              29u

/* ---- Internal structs ---- */

typedef struct {
    DWORD key_off;
    DWORD key_len;
    DWORD val_off;
    DWORD val_len;
    DWORD has_val;
} SmtpParam;

typedef struct {
    DWORD valid;
    DWORD cmd_id;
    DWORD verb_off;
    DWORD verb_len;
    DWORD arg_off;
    DWORD arg_len;
    DWORD path_off;
    DWORD path_len;
    DWORD has_path;
    DWORD is_null_path;
    DWORD mech_off;
    DWORD mech_len;
    DWORD init_resp_off;
    DWORD init_resp_len;
    DWORD has_init_resp;
    DWORD param_count;
    SmtpParam params[SMTP_MAX_CMD_PARAMS];
    BYTE buf[SMTP_CMD_BUF_CAP];
    DWORD buf_len;
} SmtpCmdState;

typedef struct {
    DWORD text_off;
    DWORD text_len;
    DWORD is_continuation;
} SmtpReplyLine;

typedef struct {
    DWORD valid;
    DWORD code;
    DWORD is_complete;
    DWORD line_count;
    DWORD has_enhanced;
    DWORD enh_class;
    DWORD enh_subject;
    DWORD enh_detail;
    SmtpReplyLine lines[SMTP_MAX_REPLY_LINES];
    BYTE buf[SMTP_REPLY_BUF_CAP];
    DWORD buf_len;
} SmtpReplyState;

typedef struct {
    DWORD found_terminator;
    DWORD consumed;
    DWORD output_len;
    DWORD unstuffed_dots;
    DWORD stray_leading_dots;
} SmtpDotState;

typedef struct {
    DWORD valid;
    DWORD line_kind;
    DWORD tag_off;
    DWORD tag_len;
    DWORD rest_off;
    DWORD rest_len;
    DWORD has_crlf;

    /* Untagged numeric response (* <num> <kw> ...) */
    DWORD has_untagged_num;
    DWORD untagged_num;
    DWORD untagged_kw_off;
    DWORD untagged_kw_len;

    /* Literal framing at end of line ({len}\r\n or {len+}\r\n) */
    DWORD has_literal;
    DWORD literal_len;
    DWORD literal_non_sync;
    DWORD literal_header_end;

    /* Status response (OK/NO/BAD/PREAUTH/BYE) */
    DWORD status;
    DWORD resp_code_id;
    DWORD resp_code_off;
    DWORD resp_code_len;
    DWORD resp_code_arg_off;
    DWORD resp_code_arg_len;
    DWORD text_off;
    DWORD text_len;

    /* Client command fields */
    DWORD cmd_id;
    DWORD cmd_off;
    DWORD cmd_len;
    DWORD cmd_arg_off;
    DWORD cmd_arg_len;

    BYTE buf[IMAP_LINE_BUF_CAP];
    DWORD buf_len;
} ImapLineState;

typedef struct {
    DWORD valid;
    DWORD flag_count;
    DWORD flag_off[IMAP_MAX_LIST_FLAGS];
    DWORD flag_len[IMAP_MAX_LIST_FLAGS];
    DWORD delim_is_nil;
    BYTE delim_char;
    DWORD mailbox_off;
    DWORD mailbox_len;
    DWORD mailbox_is_literal;
    BYTE buf[IMAP_LIST_BUF_CAP];
    DWORD buf_len;
} ImapListState;

typedef struct {
    DWORD valid;
    DWORD len;
    DWORD non_sync;
    DWORD header_len;
    DWORD payload_complete;
} ImapLiteralInfo;

/* ---- Static global state (no large stack allocations) ---- */

static BYTE g_in_buf[IO_BUF_CAP];
static BYTE g_out_buf[IO_BUF_CAP];
static BYTE g_aux_buf[AUX_BUF_CAP];
static LONG g_last_error;

static SmtpCmdState    g_smtp_cmd;
static SmtpReplyState  g_smtp_reply;
static SmtpDotState    g_smtp_dot;
static ImapLineState   g_imap_line;
static ImapListState   g_imap_list;
static ImapLiteralInfo g_imap_lit;

/* ---- Freestanding byte/char helpers (no libc imports) ---- */

INTERNAL void mem_zero(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void mem_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL BYTE ascii_upper(BYTE c) {
    if (c >= (BYTE)'a' && c <= (BYTE)'z') {
        return (BYTE)(c - 32u);
    }
    return c;
}

INTERNAL int is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9');
}

INTERNAL int is_alpha(BYTE c) {
    BYTE u = ascii_upper(c);
    return (u >= (BYTE)'A' && u <= (BYTE)'Z');
}

INTERNAL int is_alnum(BYTE c) {
    return is_alpha(c) || is_digit(c);
}

INTERNAL int eq_ci_lit(const BYTE *buf, DWORD len, const char *lit) {
    DWORD i = 0u;
    while (lit[i] != '\0') {
        if (i >= len) {
            return 0;
        }
        if (ascii_upper(buf[i]) != ascii_upper((BYTE)lit[i])) {
            return 0;
        }
        i++;
    }
    return (i == len);
}

INTERNAL int has_crlf_or_nul(const BYTE *buf, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        BYTE c = buf[i];
        if (c == 0u || c == (BYTE)'\r' || c == (BYTE)'\n') {
            return 1;
        }
    }
    return 0;
}

INTERNAL int is_smtp_mech_char(BYTE c) {
    /* RFC 4422 Section 3.1: sasl-mech = 1*20mech-char */
    return (c >= (BYTE)'A' && c <= (BYTE)'Z') ||
           (c >= (BYTE)'a' && c <= (BYTE)'z') ||
           is_digit(c) || c == (BYTE)'-' || c == (BYTE)'_';
}

INTERNAL int is_imap_tag_char(BYTE c) {
    /* RFC 9051 Section 9: tag = 1*<any ASTRING-CHAR except "+"> */
    if (c <= 0x20u || c >= 0x7Fu) {
        return 0;
    }
    if (c == (BYTE)'(' || c == (BYTE)')' || c == (BYTE)'{' ||
        c == (BYTE)'%' || c == (BYTE)'*' || c == (BYTE)'"' ||
        c == (BYTE)'\\' || c == (BYTE)']' || c == (BYTE)'+') {
        return 0;
    }
    return 1;
}

INTERNAL int is_imap_atom_char(BYTE c) {
    if (c <= 0x20u || c >= 0x7Fu) {
        return 0;
    }
    if (c == (BYTE)'(' || c == (BYTE)')' || c == (BYTE)'{' ||
        c == (BYTE)'%' || c == (BYTE)'*' || c == (BYTE)'"' ||
        c == (BYTE)'\\' || c == (BYTE)']') {
        return 0;
    }
    return 1;
}

INTERNAL int is_imap_atom(const BYTE *buf, DWORD len) {
    DWORD i;
    if (len == 0u) {
        return 0;
    }
    for (i = 0u; i < len; i++) {
        if (!is_imap_atom_char(buf[i])) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int parse_u32_strict(const BYTE *buf, DWORD len, DWORD *out_val) {
    DWORD i;
    DWORD val = 0u;
    if (len == 0u) {
        return 0;
    }
    for (i = 0u; i < len; i++) {
        BYTE c = buf[i];
        DWORD d;
        if (!is_digit(c)) {
            return 0;
        }
        d = (DWORD)(c - (BYTE)'0');
        if (val > (0x7FFFFFFFu - d) / 10u) {
            return 0;
        }
        val = val * 10u + d;
    }
    *out_val = val;
    return 1;
}

INTERNAL DWORD write_u32_dec(BYTE *out, DWORD cap, DWORD pos, DWORD val, int *ok) {
    BYTE tmp[12];
    DWORD n = 0u;
    DWORD i;
    if (val == 0u) {
        if (pos >= cap) {
            *ok = 0;
            return pos;
        }
        out[pos++] = (BYTE)'0';
        return pos;
    }
    while (val > 0u) {
        tmp[n++] = (BYTE)((BYTE)'0' + (BYTE)(val % 10u));
        val /= 10u;
    }
    if (pos + n > cap) {
        *ok = 0;
        return pos;
    }
    for (i = 0u; i < n; i++) {
        out[pos++] = tmp[n - 1u - i];
    }
    return pos;
}

INTERNAL DWORD write_bytes(BYTE *out, DWORD cap, DWORD pos, const BYTE *src, DWORD len, int *ok) {
    if (!*ok) {
        return pos;
    }
    if (len > cap || pos > cap - len) {
        *ok = 0;
        return pos;
    }
    mem_copy_bytes(out + pos, src, len);
    return pos + len;
}

INTERNAL DWORD write_lit(BYTE *out, DWORD cap, DWORD pos, const char *lit, int *ok) {
    DWORD len = 0u;
    while (lit[len] != '\0') {
        len++;
    }
    if (!*ok) {
        return pos;
    }
    if (len > cap || pos > cap - len) {
        *ok = 0;
        return pos;
    }
    mem_copy_bytes(out + pos, (const BYTE *)lit, len);
    return pos + len;
}

INTERNAL DWORD write_byte(BYTE *out, DWORD cap, DWORD pos, BYTE b, int *ok) {
    if (!*ok || pos >= cap) {
        *ok = 0;
        return pos;
    }
    out[pos++] = b;
    return pos;
}

INTERNAL LONG set_err(LONG err) {
    g_last_error = err;
    return err;
}

INTERNAL DWORD copy_slice(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap) {
    if (dst == NULL || dst_cap == 0u) {
        return 0u;
    }
    if (src_len > dst_cap) {
        return (DWORD)PROTO_ERR_BUFFER_SMALL;
    }
    if (src_len > 0u) {
        mem_copy_bytes(dst, src, src_len);
    }
    return src_len;
}

INTERNAL LONG copy_slice_i32(const BYTE *src, DWORD src_len, BYTE *dst, DWORD dst_cap) {
    if (dst == NULL && src_len > 0u) {
        return set_err(PROTO_ERR_INVALID);
    }
    if (src_len > dst_cap) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    if (src_len > 0u) {
        mem_copy_bytes(dst, src, src_len);
    }
    return (LONG)src_len;
}

/* ---- Module lifecycle & buffer exports ---- */

WASM_EXPORT DWORD smtp_imap_abi_version(void) {
    return SMTP_IMAP_ABI_VERSION;
}

WASM_EXPORT BYTE *smtp_imap_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT DWORD smtp_imap_in_cap(void) {
    return IO_BUF_CAP;
}

WASM_EXPORT BYTE *smtp_imap_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT DWORD smtp_imap_out_cap(void) {
    return IO_BUF_CAP;
}

WASM_EXPORT BYTE *smtp_imap_aux_buf(void) {
    return g_aux_buf;
}

WASM_EXPORT DWORD smtp_imap_aux_cap(void) {
    return AUX_BUF_CAP;
}

WASM_EXPORT LONG smtp_imap_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void smtp_imap_reset(void) {
    g_last_error = PROTO_OK;
    mem_zero((BYTE *)&g_smtp_cmd, (DWORD)sizeof(g_smtp_cmd));
    mem_zero((BYTE *)&g_smtp_reply, (DWORD)sizeof(g_smtp_reply));
    mem_zero((BYTE *)&g_smtp_dot, (DWORD)sizeof(g_smtp_dot));
    mem_zero((BYTE *)&g_imap_line, (DWORD)sizeof(g_imap_line));
    mem_zero((BYTE *)&g_imap_list, (DWORD)sizeof(g_imap_list));
    mem_zero((BYTE *)&g_imap_lit, (DWORD)sizeof(g_imap_lit));
}

/* ============================================================================
 * PART 1: RFC 5321 SMTP Command Parser / Builder
 * ============================================================================ */

INTERNAL DWORD smtp_classify_verb(const BYTE *buf, DWORD len) {
    if (eq_ci_lit(buf, len, "EHLO"))     return SMTP_CMD_EHLO;
    if (eq_ci_lit(buf, len, "HELO"))     return SMTP_CMD_HELO;
    if (eq_ci_lit(buf, len, "MAIL"))     return SMTP_CMD_MAIL;
    if (eq_ci_lit(buf, len, "RCPT"))     return SMTP_CMD_RCPT;
    if (eq_ci_lit(buf, len, "DATA"))     return SMTP_CMD_DATA;
    if (eq_ci_lit(buf, len, "RSET"))     return SMTP_CMD_RSET;
    if (eq_ci_lit(buf, len, "NOOP"))     return SMTP_CMD_NOOP;
    if (eq_ci_lit(buf, len, "QUIT"))     return SMTP_CMD_QUIT;
    if (eq_ci_lit(buf, len, "STARTTLS")) return SMTP_CMD_STARTTLS;
    if (eq_ci_lit(buf, len, "AUTH"))     return SMTP_CMD_AUTH;
    if (eq_ci_lit(buf, len, "VRFY"))     return SMTP_CMD_VRFY;
    if (eq_ci_lit(buf, len, "EXPN"))     return SMTP_CMD_EXPN;
    if (eq_ci_lit(buf, len, "HELP"))     return SMTP_CMD_HELP;
    return SMTP_CMD_UNKNOWN;
}

INTERNAL LONG smtp_parse_esmtp_params(const BYTE *buf, DWORD start, DWORD end) {
    DWORD i = start;
    while (i < end) {
        DWORD key_start;
        DWORD key_end;
        DWORD val_start = 0u;
        DWORD val_end = 0u;
        DWORD has_val = 0u;
        SmtpParam *p;

        while (i < end && buf[i] == (BYTE)' ') {
            i++;
        }
        if (i >= end) {
            break;
        }
        if (g_smtp_cmd.param_count >= SMTP_MAX_CMD_PARAMS) {
            return PROTO_ERR_TOO_MANY;
        }
        key_start = i;
        while (i < end && buf[i] != (BYTE)' ' && buf[i] != (BYTE)'=') {
            i++;
        }
        key_end = i;
        if (key_end == key_start) {
            return PROTO_ERR_SYNTAX;
        }
        if (i < end && buf[i] == (BYTE)'=') {
            i++;
            has_val = 1u;
            val_start = i;
            while (i < end && buf[i] != (BYTE)' ') {
                i++;
            }
            val_end = i;
            if (val_end == val_start) {
                return PROTO_ERR_SYNTAX;
            }
        }
        p = &g_smtp_cmd.params[g_smtp_cmd.param_count++];
        p->key_off = key_start;
        p->key_len = key_end - key_start;
        p->val_off = val_start;
        p->val_len = val_end - val_start;
        p->has_val = has_val;
    }
    return PROTO_OK;
}

INTERNAL LONG smtp_parse_address_cmd(const BYTE *buf, DWORD arg_off, DWORD arg_len, const char *prefix) {
    DWORD plen = 0u;
    DWORD i = arg_off;
    DWORD end = arg_off + arg_len;
    DWORD path_start;
    DWORD path_end;

    while (prefix[plen] != '\0') {
        plen++;
    }
    if (arg_len < plen + 2u) {
        return PROTO_ERR_BAD_PATH;
    }
    if (!eq_ci_lit(buf + i, plen, prefix)) {
        return PROTO_ERR_SYNTAX;
    }
    i += plen;
    /* RFC 5321 allows no extra space after colon, but accept optional SP before '<' */
    if (i < end && buf[i] == (BYTE)' ') {
        return PROTO_ERR_SYNTAX;
    }
    if (i >= end || buf[i] != (BYTE)'<') {
        return PROTO_ERR_BAD_PATH;
    }
    i++;
    path_start = i;
    while (i < end && buf[i] != (BYTE)'>') {
        if (buf[i] == (BYTE)'<' || buf[i] == (BYTE)' ' || buf[i] < 0x20u || buf[i] == 0x7Fu) {
            return PROTO_ERR_BAD_PATH;
        }
        i++;
    }
    if (i >= end || buf[i] != (BYTE)'>') {
        return PROTO_ERR_BAD_PATH;
    }
    path_end = i;
    i++;

    g_smtp_cmd.has_path = 1u;
    g_smtp_cmd.path_off = path_start;
    g_smtp_cmd.path_len = path_end - path_start;
    g_smtp_cmd.is_null_path = (path_end == path_start) ? 1u : 0u;

    if (i < end) {
        if (buf[i] != (BYTE)' ') {
            return PROTO_ERR_SYNTAX;
        }
        return smtp_parse_esmtp_params(buf, i, end);
    }
    return PROTO_OK;
}

/*
 * Parse a single SMTP command line (with optional trailing CRLF).
 * Returns SMTP_CMD_* (> 0) on success, or negative PROTO_ERR_* on failure.
 */
WASM_EXPORT LONG smtp_parse_cmd(const BYTE *input, DWORD len) {
    DWORD work_len = len;
    DWORD i = 0u;
    DWORD verb_end;
    DWORD cmd_id;
    LONG rc;

    mem_zero((BYTE *)&g_smtp_cmd, (DWORD)sizeof(g_smtp_cmd));
    if (input == NULL || len == 0u) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (work_len >= 2u && input[work_len - 2u] == (BYTE)'\r' && input[work_len - 1u] == (BYTE)'\n') {
        work_len -= 2u;
    }
    if (work_len == 0u) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (work_len > SMTP_CMD_BUF_CAP || work_len > SMTP_MAX_LINE_LEN) {
        return set_err(PROTO_ERR_TOO_LONG);
    }
    if (has_crlf_or_nul(input, work_len)) {
        return set_err(PROTO_ERR_INJECTION);
    }

    mem_copy_bytes(g_smtp_cmd.buf, input, work_len);
    g_smtp_cmd.buf_len = work_len;

    while (i < work_len && is_alpha(g_smtp_cmd.buf[i])) {
        i++;
    }
    verb_end = i;
    if (verb_end == 0u) {
        return set_err(PROTO_ERR_BAD_CMD);
    }
    if (i < work_len && g_smtp_cmd.buf[i] != (BYTE)' ') {
        return set_err(PROTO_ERR_SYNTAX);
    }

    cmd_id = smtp_classify_verb(g_smtp_cmd.buf, verb_end);
    g_smtp_cmd.cmd_id = cmd_id;
    g_smtp_cmd.verb_off = 0u;
    g_smtp_cmd.verb_len = verb_end;

    if (i < work_len && g_smtp_cmd.buf[i] == (BYTE)' ') {
        i++;
        g_smtp_cmd.arg_off = i;
        g_smtp_cmd.arg_len = work_len - i;
    }

    if (cmd_id == SMTP_CMD_EHLO || cmd_id == SMTP_CMD_HELO) {
        if (g_smtp_cmd.arg_len == 0u) {
            return set_err(PROTO_ERR_SYNTAX);
        }
    } else if (cmd_id == SMTP_CMD_MAIL) {
        rc = smtp_parse_address_cmd(g_smtp_cmd.buf, g_smtp_cmd.arg_off, g_smtp_cmd.arg_len, "FROM:");
        if (rc != PROTO_OK) {
            return set_err(rc);
        }
    } else if (cmd_id == SMTP_CMD_RCPT) {
        rc = smtp_parse_address_cmd(g_smtp_cmd.buf, g_smtp_cmd.arg_off, g_smtp_cmd.arg_len, "TO:");
        if (rc != PROTO_OK) {
            return set_err(rc);
        }
    } else if (cmd_id == SMTP_CMD_DATA || cmd_id == SMTP_CMD_RSET ||
               cmd_id == SMTP_CMD_QUIT || cmd_id == SMTP_CMD_STARTTLS) {
        if (g_smtp_cmd.arg_len != 0u) {
            return set_err(PROTO_ERR_SYNTAX);
        }
    } else if (cmd_id == SMTP_CMD_AUTH) {
        DWORD mstart = g_smtp_cmd.arg_off;
        DWORD mend = mstart;
        DWORD end = g_smtp_cmd.arg_off + g_smtp_cmd.arg_len;
        if (g_smtp_cmd.arg_len == 0u) {
            return set_err(PROTO_ERR_BAD_MECH);
        }
        while (mend < end && g_smtp_cmd.buf[mend] != (BYTE)' ') {
            if (!is_smtp_mech_char(g_smtp_cmd.buf[mend])) {
                return set_err(PROTO_ERR_BAD_MECH);
            }
            mend++;
        }
        if (mend == mstart || (mend - mstart) > 20u) {
            return set_err(PROTO_ERR_BAD_MECH);
        }
        g_smtp_cmd.mech_off = mstart;
        g_smtp_cmd.mech_len = mend - mstart;
        if (mend < end) {
            mend++; /* skip single SP */
            if (mend < end) {
                g_smtp_cmd.has_init_resp = 1u;
                g_smtp_cmd.init_resp_off = mend;
                g_smtp_cmd.init_resp_len = end - mend;
            }
        }
    }

    g_smtp_cmd.valid = 1u;
    g_last_error = PROTO_OK;
    return (LONG)cmd_id;
}

WASM_EXPORT DWORD smtp_cmd_id(void)        { return g_smtp_cmd.cmd_id; }
WASM_EXPORT DWORD smtp_cmd_has_path(void)  { return g_smtp_cmd.has_path; }
WASM_EXPORT DWORD smtp_cmd_is_null_path(void) { return g_smtp_cmd.is_null_path; }
WASM_EXPORT DWORD smtp_cmd_param_count(void) { return g_smtp_cmd.param_count; }
WASM_EXPORT DWORD smtp_cmd_has_init_resp(void) { return g_smtp_cmd.has_init_resp; }

WASM_EXPORT LONG smtp_cmd_copy_verb(BYTE *dst, DWORD cap) {
    if (!g_smtp_cmd.valid) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_smtp_cmd.buf + g_smtp_cmd.verb_off, g_smtp_cmd.verb_len, dst, cap);
}

WASM_EXPORT LONG smtp_cmd_copy_arg(BYTE *dst, DWORD cap) {
    if (!g_smtp_cmd.valid) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_smtp_cmd.buf + g_smtp_cmd.arg_off, g_smtp_cmd.arg_len, dst, cap);
}

WASM_EXPORT LONG smtp_cmd_copy_path(BYTE *dst, DWORD cap) {
    if (!g_smtp_cmd.valid || !g_smtp_cmd.has_path) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_smtp_cmd.buf + g_smtp_cmd.path_off, g_smtp_cmd.path_len, dst, cap);
}

WASM_EXPORT LONG smtp_cmd_copy_mech(BYTE *dst, DWORD cap) {
    if (!g_smtp_cmd.valid || g_smtp_cmd.mech_len == 0u) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_smtp_cmd.buf + g_smtp_cmd.mech_off, g_smtp_cmd.mech_len, dst, cap);
}

WASM_EXPORT LONG smtp_cmd_copy_init_resp(BYTE *dst, DWORD cap) {
    if (!g_smtp_cmd.valid || !g_smtp_cmd.has_init_resp) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_smtp_cmd.buf + g_smtp_cmd.init_resp_off, g_smtp_cmd.init_resp_len, dst, cap);
}

WASM_EXPORT LONG smtp_cmd_copy_param_key(DWORD idx, BYTE *dst, DWORD cap) {
    if (!g_smtp_cmd.valid || idx >= g_smtp_cmd.param_count) return set_err(PROTO_ERR_INDEX);
    return copy_slice_i32(g_smtp_cmd.buf + g_smtp_cmd.params[idx].key_off,
                          g_smtp_cmd.params[idx].key_len, dst, cap);
}

WASM_EXPORT LONG smtp_cmd_copy_param_val(DWORD idx, BYTE *dst, DWORD cap) {
    if (!g_smtp_cmd.valid || idx >= g_smtp_cmd.param_count) return set_err(PROTO_ERR_INDEX);
    if (!g_smtp_cmd.params[idx].has_val) return 0;
    return copy_slice_i32(g_smtp_cmd.buf + g_smtp_cmd.params[idx].val_off,
                          g_smtp_cmd.params[idx].val_len, dst, cap);
}

/* ---- SMTP Command Builders ---- */

INTERNAL LONG smtp_build_simple_line(const char *verb, const BYTE *arg, DWORD arg_len,
                                     int require_arg, BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    if (out == NULL) {
        return set_err(PROTO_ERR_INVALID);
    }
    if (require_arg && (arg == NULL || arg_len == 0u)) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (arg != NULL && arg_len > 0u && has_crlf_or_nul(arg, arg_len)) {
        return set_err(PROTO_ERR_INJECTION);
    }
    pos = write_lit(out, cap, pos, verb, &ok);
    if (arg != NULL && arg_len > 0u) {
        pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
        pos = write_bytes(out, cap, pos, arg, arg_len, &ok);
    }
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    if (pos > SMTP_MAX_LINE_LEN) {
        return set_err(PROTO_ERR_TOO_LONG);
    }
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG smtp_build_ehlo(const BYTE *domain, DWORD domain_len, BYTE *out, DWORD cap) {
    return smtp_build_simple_line("EHLO", domain, domain_len, 1, out, cap);
}

WASM_EXPORT LONG smtp_build_helo(const BYTE *domain, DWORD domain_len, BYTE *out, DWORD cap) {
    return smtp_build_simple_line("HELO", domain, domain_len, 1, out, cap);
}

INTERNAL LONG smtp_build_env_path(const char *prefix, const BYTE *path, DWORD path_len,
                                  const BYTE *params, DWORD params_len, BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    DWORD i;
    int ok = 1;
    if (out == NULL) {
        return set_err(PROTO_ERR_INVALID);
    }
    if (path == NULL && path_len > 0u) {
        return set_err(PROTO_ERR_INVALID);
    }
    for (i = 0u; i < path_len; i++) {
        BYTE c = path[i];
        if (c == 0u || c == (BYTE)'\r' || c == (BYTE)'\n') {
            return set_err(PROTO_ERR_INJECTION);
        }
        if (c == (BYTE)'<' || c == (BYTE)'>' || c == (BYTE)' ') {
            return set_err(PROTO_ERR_BAD_PATH);
        }
    }
    if (params != NULL && params_len > 0u && has_crlf_or_nul(params, params_len)) {
        return set_err(PROTO_ERR_INJECTION);
    }
    pos = write_lit(out, cap, pos, prefix, &ok);
    pos = write_byte(out, cap, pos, (BYTE)'<', &ok);
    if (path_len > 0u) {
        pos = write_bytes(out, cap, pos, path, path_len, &ok);
    }
    pos = write_byte(out, cap, pos, (BYTE)'>', &ok);
    if (params != NULL && params_len > 0u) {
        pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
        pos = write_bytes(out, cap, pos, params, params_len, &ok);
    }
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    if (pos > SMTP_MAX_LINE_LEN) {
        return set_err(PROTO_ERR_TOO_LONG);
    }
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG smtp_build_mail_from(const BYTE *path, DWORD path_len,
                                      const BYTE *params, DWORD params_len,
                                      BYTE *out, DWORD cap) {
    return smtp_build_env_path("MAIL FROM:", path, path_len, params, params_len, out, cap);
}

WASM_EXPORT LONG smtp_build_rcpt_to(const BYTE *path, DWORD path_len,
                                    const BYTE *params, DWORD params_len,
                                    BYTE *out, DWORD cap) {
    return smtp_build_env_path("RCPT TO:", path, path_len, params, params_len, out, cap);
}

WASM_EXPORT LONG smtp_build_data(BYTE *out, DWORD cap) {
    return smtp_build_simple_line("DATA", NULL, 0u, 0, out, cap);
}

WASM_EXPORT LONG smtp_build_rset(BYTE *out, DWORD cap) {
    return smtp_build_simple_line("RSET", NULL, 0u, 0, out, cap);
}

WASM_EXPORT LONG smtp_build_noop(const BYTE *arg, DWORD arg_len, BYTE *out, DWORD cap) {
    return smtp_build_simple_line("NOOP", arg, arg_len, 0, out, cap);
}

WASM_EXPORT LONG smtp_build_quit(BYTE *out, DWORD cap) {
    return smtp_build_simple_line("QUIT", NULL, 0u, 0, out, cap);
}

WASM_EXPORT LONG smtp_build_starttls(BYTE *out, DWORD cap) {
    return smtp_build_simple_line("STARTTLS", NULL, 0u, 0, out, cap);
}

WASM_EXPORT LONG smtp_build_auth(const BYTE *mech, DWORD mech_len,
                                 const BYTE *init_resp, DWORD init_resp_len,
                                 BYTE *out, DWORD cap) {
    DWORD i;
    DWORD pos = 0u;
    int ok = 1;
    if (out == NULL || mech == NULL || mech_len == 0u || mech_len > 20u) {
        return set_err(PROTO_ERR_BAD_MECH);
    }
    for (i = 0u; i < mech_len; i++) {
        if (!is_smtp_mech_char(mech[i])) {
            return set_err(PROTO_ERR_BAD_MECH);
        }
    }
    if (init_resp != NULL && init_resp_len > 0u && has_crlf_or_nul(init_resp, init_resp_len)) {
        return set_err(PROTO_ERR_INJECTION);
    }
    pos = write_lit(out, cap, pos, "AUTH ", &ok);
    pos = write_bytes(out, cap, pos, mech, mech_len, &ok);
    if (init_resp != NULL && init_resp_len > 0u) {
        pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
        pos = write_bytes(out, cap, pos, init_resp, init_resp_len, &ok);
    }
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    if (pos > SMTP_MAX_LINE_LEN) {
        return set_err(PROTO_ERR_TOO_LONG);
    }
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

/* ============================================================================
 * PART 2: RFC 5321 3-digit Multiline Reply Parser
 * ============================================================================ */

INTERNAL void smtp_try_parse_enhanced(const BYTE *line, DWORD len) {
    DWORD i = 0u;
    DWORD subj = 0u;
    DWORD det = 0u;
    DWORD d_count;
    DWORD cls;

    if (len < 5u) {
        return;
    }
    if (line[0] != (BYTE)'2' && line[0] != (BYTE)'4' && line[0] != (BYTE)'5') {
        return;
    }
    if (line[1] != (BYTE)'.') {
        return;
    }
    cls = (DWORD)(line[0] - (BYTE)'0');
    i = 2u;
    d_count = 0u;
    while (i < len && is_digit(line[i]) && d_count < 3u) {
        subj = subj * 10u + (DWORD)(line[i] - (BYTE)'0');
        i++;
        d_count++;
    }
    if (d_count == 0u || i >= len || line[i] != (BYTE)'.') {
        return;
    }
    i++;
    d_count = 0u;
    while (i < len && is_digit(line[i]) && d_count < 3u) {
        det = det * 10u + (DWORD)(line[i] - (BYTE)'0');
        i++;
        d_count++;
    }
    if (d_count == 0u) {
        return;
    }
    if (i < len && line[i] != (BYTE)' ') {
        return;
    }
    g_smtp_reply.has_enhanced = 1u;
    g_smtp_reply.enh_class = cls;
    g_smtp_reply.enh_subject = subj;
    g_smtp_reply.enh_detail = det;
}

/*
 * Parse one or more SMTP reply lines (e.g. "250-host\r\n250-SIZE 1024\r\n250 OK\r\n").
 * Returns the 3-digit reply code on complete reply, or negative PROTO_ERR_* on error.
 * If the final line is a continuation ("250-..."), returns PROTO_ERR_INCOMPLETE
 * while leaving parsed state populated so smtp_reply_is_complete() == 0.
 */
WASM_EXPORT LONG smtp_parse_reply(const BYTE *input, DWORD len) {
    DWORD pos = 0u;
    DWORD first_code = 0u;
    DWORD saw_first = 0u;
    DWORD complete = 0u;

    mem_zero((BYTE *)&g_smtp_reply, (DWORD)sizeof(g_smtp_reply));
    if (input == NULL || len == 0u) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (len > SMTP_REPLY_BUF_CAP) {
        return set_err(PROTO_ERR_TOO_LONG);
    }
    mem_copy_bytes(g_smtp_reply.buf, input, len);
    g_smtp_reply.buf_len = len;

    while (pos < len) {
        DWORD line_start = pos;
        DWORD line_end;
        DWORD line_len;
        DWORD code;
        DWORD is_cont = 0u;
        DWORD text_off;
        DWORD text_len;
        SmtpReplyLine *rl;

        /* Locate CRLF (or end of buffer for last line) */
        line_end = pos;
        while (line_end < len && g_smtp_reply.buf[line_end] != (BYTE)'\r' &&
               g_smtp_reply.buf[line_end] != (BYTE)'\n') {
            line_end++;
        }
        line_len = line_end - line_start;
        if (line_end < len) {
            if (g_smtp_reply.buf[line_end] == (BYTE)'\r') {
                if (line_end + 1u < len && g_smtp_reply.buf[line_end + 1u] == (BYTE)'\n') {
                    pos = line_end + 2u;
                } else {
                    return set_err(PROTO_ERR_SYNTAX);
                }
            } else {
                /* Bare LF */
                pos = line_end + 1u;
            }
        } else {
            pos = line_end;
        }

        if (line_len < 3u) {
            return set_err(PROTO_ERR_SYNTAX);
        }
        if (!is_digit(g_smtp_reply.buf[line_start]) ||
            !is_digit(g_smtp_reply.buf[line_start + 1u]) ||
            !is_digit(g_smtp_reply.buf[line_start + 2u])) {
            return set_err(PROTO_ERR_SYNTAX);
        }
        code = (DWORD)(g_smtp_reply.buf[line_start] - (BYTE)'0') * 100u +
               (DWORD)(g_smtp_reply.buf[line_start + 1u] - (BYTE)'0') * 10u +
               (DWORD)(g_smtp_reply.buf[line_start + 2u] - (BYTE)'0');

        if (!saw_first) {
            first_code = code;
            saw_first = 1u;
        } else if (code != first_code) {
            return set_err(PROTO_ERR_CODE_MISMATCH);
        }

        if (line_len == 3u) {
            is_cont = 0u;
            text_off = line_start + 3u;
            text_len = 0u;
        } else {
            BYTE sep = g_smtp_reply.buf[line_start + 3u];
            if (sep == (BYTE)'-') {
                is_cont = 1u;
            } else if (sep == (BYTE)' ') {
                is_cont = 0u;
            } else {
                return set_err(PROTO_ERR_SYNTAX);
            }
            text_off = line_start + 4u;
            text_len = line_len - 4u;
        }

        if (g_smtp_reply.line_count >= SMTP_MAX_REPLY_LINES) {
            return set_err(PROTO_ERR_TOO_MANY);
        }
        rl = &g_smtp_reply.lines[g_smtp_reply.line_count++];
        rl->text_off = text_off;
        rl->text_len = text_len;
        rl->is_continuation = is_cont;

        if (!g_smtp_reply.has_enhanced && text_len >= 5u) {
            smtp_try_parse_enhanced(g_smtp_reply.buf + text_off, text_len);
        }

        if (!is_cont) {
            complete = 1u;
            break;
        }
    }

    if (!saw_first) {
        return set_err(PROTO_ERR_EMPTY);
    }
    g_smtp_reply.valid = 1u;
    g_smtp_reply.code = first_code;
    g_smtp_reply.is_complete = complete;

    if (!complete) {
        return set_err(PROTO_ERR_INCOMPLETE);
    }
    g_last_error = PROTO_OK;
    return (LONG)first_code;
}

WASM_EXPORT DWORD smtp_reply_code(void)          { return g_smtp_reply.code; }
WASM_EXPORT DWORD smtp_reply_is_complete(void)   { return g_smtp_reply.is_complete; }
WASM_EXPORT DWORD smtp_reply_line_count(void)    { return g_smtp_reply.line_count; }
WASM_EXPORT DWORD smtp_reply_is_positive(void)   { return (g_smtp_reply.code >= 200u && g_smtp_reply.code < 300u) ? 1u : 0u; }
WASM_EXPORT DWORD smtp_reply_is_prelim(void)     { return (g_smtp_reply.code >= 300u && g_smtp_reply.code < 400u) ? 1u : 0u; }
WASM_EXPORT DWORD smtp_reply_is_transient(void)  { return (g_smtp_reply.code >= 400u && g_smtp_reply.code < 500u) ? 1u : 0u; }
WASM_EXPORT DWORD smtp_reply_is_permanent(void)  { return (g_smtp_reply.code >= 500u && g_smtp_reply.code < 600u) ? 1u : 0u; }
WASM_EXPORT DWORD smtp_reply_has_enhanced(void)  { return g_smtp_reply.has_enhanced; }
WASM_EXPORT DWORD smtp_reply_enh_class(void)     { return g_smtp_reply.enh_class; }
WASM_EXPORT DWORD smtp_reply_enh_subject(void)   { return g_smtp_reply.enh_subject; }
WASM_EXPORT DWORD smtp_reply_enh_detail(void)    { return g_smtp_reply.enh_detail; }

WASM_EXPORT LONG smtp_reply_copy_line(DWORD idx, BYTE *dst, DWORD cap) {
    if (!g_smtp_reply.valid || idx >= g_smtp_reply.line_count) {
        return set_err(PROTO_ERR_INDEX);
    }
    return copy_slice_i32(g_smtp_reply.buf + g_smtp_reply.lines[idx].text_off,
                          g_smtp_reply.lines[idx].text_len, dst, cap);
}

WASM_EXPORT LONG smtp_reply_line_is_cont(DWORD idx) {
    if (!g_smtp_reply.valid || idx >= g_smtp_reply.line_count) {
        return set_err(PROTO_ERR_INDEX);
    }
    return (LONG)g_smtp_reply.lines[idx].is_continuation;
}

WASM_EXPORT LONG smtp_build_reply_line(DWORD code, DWORD is_cont,
                                       const BYTE *text, DWORD text_len,
                                       BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    if (out == NULL || code > 999u) {
        return set_err(PROTO_ERR_INVALID);
    }
    if (text != NULL && text_len > 0u && has_crlf_or_nul(text, text_len)) {
        return set_err(PROTO_ERR_INJECTION);
    }
    pos = write_byte(out, cap, pos, (BYTE)((BYTE)'0' + (BYTE)(code / 100u)), &ok);
    pos = write_byte(out, cap, pos, (BYTE)((BYTE)'0' + (BYTE)((code / 10u) % 10u)), &ok);
    pos = write_byte(out, cap, pos, (BYTE)((BYTE)'0' + (BYTE)(code % 10u)), &ok);
    if (is_cont) {
        pos = write_byte(out, cap, pos, (BYTE)'-', &ok);
    } else {
        pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
    }
    if (text != NULL && text_len > 0u) {
        pos = write_bytes(out, cap, pos, text, text_len, &ok);
    }
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

/* ============================================================================
 * PART 3: RFC 5321 Section 4.5.2 Dot-Stuffing and Dot-Unstuffing
 * ============================================================================ */

/*
 * Dot-stuff an SMTP DATA body per RFC 5321 Section 4.5.2:
 * any '.' at the beginning of a line (offset 0 or immediately after CRLF)
 * is doubled to "..".
 * If add_terminator != 0, appends "\r\n.\r\n" (or ".\r\n" if input already
 * ended with "\r\n", or ".\r\n" if input was empty).
 */
WASM_EXPORT LONG smtp_dot_stuff(const BYTE *input, DWORD in_len,
                                BYTE *out, DWORD out_cap, DWORD add_terminator) {
    DWORD i;
    DWORD pos = 0u;
    DWORD at_line_start = 1u;
    DWORD stuffed = 0u;
    int ok = 1;

    mem_zero((BYTE *)&g_smtp_dot, (DWORD)sizeof(g_smtp_dot));
    if (out == NULL || (input == NULL && in_len > 0u)) {
        return set_err(PROTO_ERR_INVALID);
    }

    for (i = 0u; i < in_len; i++) {
        BYTE c = input[i];
        if (at_line_start && c == (BYTE)'.') {
            pos = write_byte(out, out_cap, pos, (BYTE)'.', &ok);
            stuffed++;
        }
        pos = write_byte(out, out_cap, pos, c, &ok);
        if (!ok) {
            return set_err(PROTO_ERR_BUFFER_SMALL);
        }
        if (c == (BYTE)'\n' && i > 0u && input[i - 1u] == (BYTE)'\r') {
            at_line_start = 1u;
        } else {
            at_line_start = 0u;
        }
    }

    if (add_terminator) {
        if (in_len == 0u || at_line_start) {
            pos = write_lit(out, out_cap, pos, ".\r\n", &ok);
        } else {
            pos = write_lit(out, out_cap, pos, "\r\n.\r\n", &ok);
        }
        if (!ok) {
            return set_err(PROTO_ERR_BUFFER_SMALL);
        }
        g_smtp_dot.found_terminator = 1u;
    }

    g_smtp_dot.consumed = in_len;
    g_smtp_dot.output_len = pos;
    g_smtp_dot.unstuffed_dots = stuffed;
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

/*
 * Dot-unstuff an SMTP DATA stream per RFC 5321 Section 4.5.2.
 * Stops when a line consisting solely of "." + CRLF (end-of-DATA marker) is
 * encountered, or at in_len.
 * Populate g_smtp_dot: found_terminator, consumed, output_len, unstuffed_dots.
 */
WASM_EXPORT LONG smtp_dot_unstuff(const BYTE *input, DWORD in_len,
                                  BYTE *out, DWORD out_cap) {
    DWORD i = 0u;
    DWORD pos = 0u;
    DWORD at_line_start = 1u;
    DWORD unstuffed = 0u;
    DWORD stray = 0u;
    int ok = 1;

    mem_zero((BYTE *)&g_smtp_dot, (DWORD)sizeof(g_smtp_dot));
    if (out == NULL || (input == NULL && in_len > 0u)) {
        return set_err(PROTO_ERR_INVALID);
    }

    while (i < in_len) {
        BYTE c = input[i];
        if (at_line_start && c == (BYTE)'.') {
            /* End-of-DATA marker: ".\r\n" */
            if (i + 2u < in_len && input[i + 1u] == (BYTE)'\r' && input[i + 2u] == (BYTE)'\n') {
                g_smtp_dot.found_terminator = 1u;
                g_smtp_dot.consumed = i + 3u;
                g_smtp_dot.output_len = pos;
                g_smtp_dot.unstuffed_dots = unstuffed;
                g_smtp_dot.stray_leading_dots = stray;
                g_last_error = PROTO_OK;
                return (LONG)pos;
            }
            /* Stuffed dot: ".." -> "." */
            if (i + 1u < in_len && input[i + 1u] == (BYTE)'.') {
                pos = write_byte(out, out_cap, pos, (BYTE)'.', &ok);
                if (!ok) {
                    return set_err(PROTO_ERR_BUFFER_SMALL);
                }
                unstuffed++;
                i += 2u;
                at_line_start = 0u;
                continue;
            }
            /* Non-standard single leading dot before non-CRLF data: keep it */
            stray++;
            pos = write_byte(out, out_cap, pos, c, &ok);
            if (!ok) {
                return set_err(PROTO_ERR_BUFFER_SMALL);
            }
            i++;
            at_line_start = 0u;
            continue;
        }

        pos = write_byte(out, out_cap, pos, c, &ok);
        if (!ok) {
            return set_err(PROTO_ERR_BUFFER_SMALL);
        }
        if (c == (BYTE)'\n' && i > 0u && input[i - 1u] == (BYTE)'\r') {
            at_line_start = 1u;
        } else {
            at_line_start = 0u;
        }
        i++;
    }

    g_smtp_dot.found_terminator = 0u;
    g_smtp_dot.consumed = in_len;
    g_smtp_dot.output_len = pos;
    g_smtp_dot.unstuffed_dots = unstuffed;
    g_smtp_dot.stray_leading_dots = stray;
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

/* Returns byte offset right after the SMTP DATA terminator ".\r\n", or -1 if absent. */
WASM_EXPORT LONG smtp_find_data_end(const BYTE *input, DWORD in_len) {
    DWORD i = 0u;
    if (input == NULL || in_len < 3u) {
        return -1;
    }
    if (input[0] == (BYTE)'.' && input[1] == (BYTE)'\r' && input[2] == (BYTE)'\n') {
        return 3;
    }
    for (i = 0u; i + 4u < in_len; i++) {
        if (input[i] == (BYTE)'\r' && input[i + 1u] == (BYTE)'\n' &&
            input[i + 2u] == (BYTE)'.' && input[i + 3u] == (BYTE)'\r' &&
            input[i + 4u] == (BYTE)'\n') {
            return (LONG)(i + 5u);
        }
    }
    return -1;
}

WASM_EXPORT DWORD smtp_dot_found_terminator(void)   { return g_smtp_dot.found_terminator; }
WASM_EXPORT DWORD smtp_dot_consumed(void)           { return g_smtp_dot.consumed; }
WASM_EXPORT DWORD smtp_dot_output_len(void)         { return g_smtp_dot.output_len; }
WASM_EXPORT DWORD smtp_dot_count(void)              { return g_smtp_dot.unstuffed_dots; }
WASM_EXPORT DWORD smtp_dot_stray_count(void)        { return g_smtp_dot.stray_leading_dots; }

/* ============================================================================
 * PART 4: RFC 9051 IMAP4rev2 Line, Literal, Status & Command Codec
 * ============================================================================ */

INTERNAL DWORD imap_classify_status(const BYTE *buf, DWORD len) {
    if (eq_ci_lit(buf, len, "OK"))      return IMAP_STATUS_OK;
    if (eq_ci_lit(buf, len, "NO"))      return IMAP_STATUS_NO;
    if (eq_ci_lit(buf, len, "BAD"))     return IMAP_STATUS_BAD;
    if (eq_ci_lit(buf, len, "PREAUTH")) return IMAP_STATUS_PREAUTH;
    if (eq_ci_lit(buf, len, "BYE"))     return IMAP_STATUS_BYE;
    return IMAP_STATUS_NONE;
}

INTERNAL DWORD imap_classify_resp_code(const BYTE *buf, DWORD len) {
    if (eq_ci_lit(buf, len, "ALERT"))                return IMAP_RC_ALERT;
    if (eq_ci_lit(buf, len, "BADCHARSET"))           return IMAP_RC_BADCHARSET;
    if (eq_ci_lit(buf, len, "CAPABILITY"))           return IMAP_RC_CAPABILITY;
    if (eq_ci_lit(buf, len, "PARSE"))                return IMAP_RC_PARSE;
    if (eq_ci_lit(buf, len, "PERMANENTFLAGS"))       return IMAP_RC_PERMANENTFLAGS;
    if (eq_ci_lit(buf, len, "READ-ONLY"))            return IMAP_RC_READ_ONLY;
    if (eq_ci_lit(buf, len, "READ-WRITE"))           return IMAP_RC_READ_WRITE;
    if (eq_ci_lit(buf, len, "TRYCREATE"))            return IMAP_RC_TRYCREATE;
    if (eq_ci_lit(buf, len, "UIDNEXT"))              return IMAP_RC_UIDNEXT;
    if (eq_ci_lit(buf, len, "UIDVALIDITY"))          return IMAP_RC_UIDVALIDITY;
    if (eq_ci_lit(buf, len, "APPENDUID"))            return IMAP_RC_APPENDUID;
    if (eq_ci_lit(buf, len, "COPYUID"))              return IMAP_RC_COPYUID;
    if (eq_ci_lit(buf, len, "CLOSED"))               return IMAP_RC_CLOSED;
    if (eq_ci_lit(buf, len, "AUTHENTICATIONFAILED")) return IMAP_RC_AUTHENTICATIONFAILED;
    if (eq_ci_lit(buf, len, "AUTHORIZATIONFAILED"))  return IMAP_RC_AUTHORIZATIONFAILED;
    if (eq_ci_lit(buf, len, "EXPIRED"))              return IMAP_RC_EXPIRED;
    if (eq_ci_lit(buf, len, "PRIVACYREQUIRED"))      return IMAP_RC_PRIVACYREQUIRED;
    if (eq_ci_lit(buf, len, "NONEXISTENT"))          return IMAP_RC_NONEXISTENT;
    if (eq_ci_lit(buf, len, "ALREADYEXISTS"))        return IMAP_RC_ALREADYEXISTS;
    if (eq_ci_lit(buf, len, "INUSE"))                return IMAP_RC_INUSE;
    if (eq_ci_lit(buf, len, "OVERQUOTA"))            return IMAP_RC_OVERQUOTA;
    if (eq_ci_lit(buf, len, "CANNOT"))               return IMAP_RC_CANNOT;
    if (eq_ci_lit(buf, len, "LIMIT"))                return IMAP_RC_LIMIT;
    if (eq_ci_lit(buf, len, "CLIENTBUG"))            return IMAP_RC_CLIENTBUG;
    if (eq_ci_lit(buf, len, "SERVERBUG"))            return IMAP_RC_SERVERBUG;
    if (eq_ci_lit(buf, len, "CORRUPTION"))           return IMAP_RC_CORRUPTION;
    if (eq_ci_lit(buf, len, "UNAVAILABLE"))          return IMAP_RC_UNAVAILABLE;
    if (eq_ci_lit(buf, len, "UNKNOWN-CTE"))          return IMAP_RC_UNKNOWN_CTE;
    return IMAP_RC_OTHER;
}

INTERNAL DWORD imap_classify_cmd(const BYTE *buf, DWORD len) {
    if (eq_ci_lit(buf, len, "CAPABILITY"))   return IMAP_CMD_CAPABILITY;
    if (eq_ci_lit(buf, len, "NOOP"))         return IMAP_CMD_NOOP;
    if (eq_ci_lit(buf, len, "LOGOUT"))       return IMAP_CMD_LOGOUT;
    if (eq_ci_lit(buf, len, "STARTTLS"))     return IMAP_CMD_STARTTLS;
    if (eq_ci_lit(buf, len, "AUTHENTICATE")) return IMAP_CMD_AUTHENTICATE;
    if (eq_ci_lit(buf, len, "LOGIN"))        return IMAP_CMD_LOGIN;
    if (eq_ci_lit(buf, len, "ENABLE"))       return IMAP_CMD_ENABLE;
    if (eq_ci_lit(buf, len, "SELECT"))       return IMAP_CMD_SELECT;
    if (eq_ci_lit(buf, len, "EXAMINE"))      return IMAP_CMD_EXAMINE;
    if (eq_ci_lit(buf, len, "CREATE"))       return IMAP_CMD_CREATE;
    if (eq_ci_lit(buf, len, "DELETE"))       return IMAP_CMD_DELETE;
    if (eq_ci_lit(buf, len, "RENAME"))       return IMAP_CMD_RENAME;
    if (eq_ci_lit(buf, len, "SUBSCRIBE"))    return IMAP_CMD_SUBSCRIBE;
    if (eq_ci_lit(buf, len, "UNSUBSCRIBE"))  return IMAP_CMD_UNSUBSCRIBE;
    if (eq_ci_lit(buf, len, "LIST"))         return IMAP_CMD_LIST;
    if (eq_ci_lit(buf, len, "NAMESPACE"))    return IMAP_CMD_NAMESPACE;
    if (eq_ci_lit(buf, len, "STATUS"))       return IMAP_CMD_STATUS;
    if (eq_ci_lit(buf, len, "APPEND"))       return IMAP_CMD_APPEND;
    if (eq_ci_lit(buf, len, "CLOSE"))        return IMAP_CMD_CLOSE;
    if (eq_ci_lit(buf, len, "UNSELECT"))     return IMAP_CMD_UNSELECT;
    if (eq_ci_lit(buf, len, "EXPUNGE"))      return IMAP_CMD_EXPUNGE;
    if (eq_ci_lit(buf, len, "SEARCH"))       return IMAP_CMD_SEARCH;
    if (eq_ci_lit(buf, len, "FETCH"))        return IMAP_CMD_FETCH;
    if (eq_ci_lit(buf, len, "STORE"))        return IMAP_CMD_STORE;
    if (eq_ci_lit(buf, len, "COPY"))         return IMAP_CMD_COPY;
    if (eq_ci_lit(buf, len, "MOVE"))         return IMAP_CMD_MOVE;
    if (eq_ci_lit(buf, len, "UID"))          return IMAP_CMD_UID;
    if (eq_ci_lit(buf, len, "IDLE"))         return IMAP_CMD_IDLE;
    return IMAP_CMD_UNKNOWN;
}

INTERNAL void imap_detect_trailing_literal(const BYTE *buf, DWORD line_len, DWORD raw_len) {
    DWORD end = line_len;
    DWORD non_sync = 0u;
    DWORD open_brace;
    DWORD lit_len = 0u;

    if (end < 3u || buf[end - 1u] != (BYTE)'}') {
        return;
    }
    end--; /* skip '}' */
    if (end > 0u && buf[end - 1u] == (BYTE)'+') {
        non_sync = 1u;
        end--;
    }
    open_brace = end;
    while (open_brace > 0u && is_digit(buf[open_brace - 1u])) {
        open_brace--;
    }
    if (open_brace == 0u || open_brace == end || buf[open_brace - 1u] != (BYTE)'{') {
        return;
    }
    if (!parse_u32_strict(buf + open_brace, end - open_brace, &lit_len)) {
        return;
    }
    g_imap_line.has_literal = 1u;
    g_imap_line.literal_len = lit_len;
    g_imap_line.literal_non_sync = non_sync;
    g_imap_line.literal_header_end = raw_len;
}

INTERNAL void imap_try_parse_status_tail(const BYTE *buf, DWORD off, DWORD len) {
    DWORD end = off + len;
    DWORD i = off;
    DWORD tok_end = i;
    DWORD status;

    while (tok_end < end && buf[tok_end] != (BYTE)' ') {
        tok_end++;
    }
    status = imap_classify_status(buf + i, tok_end - i);
    if (status == IMAP_STATUS_NONE) {
        return;
    }
    g_imap_line.status = status;
    i = tok_end;
    if (i < end && buf[i] == (BYTE)' ') {
        i++;
    }
    /* Optional response code: [CODE arg...] */
    if (i < end && buf[i] == (BYTE)'[') {
        DWORD close = i + 1u;
        DWORD rc_start = i + 1u;
        DWORD rc_end;
        while (close < end && buf[close] != (BYTE)']') {
            close++;
        }
        if (close < end && buf[close] == (BYTE)']') {
            rc_end = rc_start;
            while (rc_end < close && buf[rc_end] != (BYTE)' ') {
                rc_end++;
            }
            if (rc_end > rc_start) {
                g_imap_line.resp_code_off = rc_start;
                g_imap_line.resp_code_len = rc_end - rc_start;
                g_imap_line.resp_code_id = imap_classify_resp_code(buf + rc_start, rc_end - rc_start);
                if (rc_end < close && buf[rc_end] == (BYTE)' ') {
                    g_imap_line.resp_code_arg_off = rc_end + 1u;
                    g_imap_line.resp_code_arg_len = close - (rc_end + 1u);
                }
            }
            i = close + 1u;
            if (i < end && buf[i] == (BYTE)' ') {
                i++;
            }
        }
    }
    g_imap_line.text_off = i;
    g_imap_line.text_len = end - i;
}

/*
 * Parse a single IMAP4rev2 line (tagged, untagged "*", or continuation "+").
 * Detects trailing {len}\r\n / {len+}\r\n literals, untagged numeric counts
 * (* N EXISTS/FETCH/EXPUNGE), status responses (OK/NO/BAD/PREAUTH/BYE),
 * and client commands.
 * Returns IMAP_LINE_* (1/2/3) on success, or negative PROTO_ERR_*.
 */
WASM_EXPORT LONG imap_parse_line(const BYTE *input, DWORD len) {
    DWORD work_len = len;
    DWORD has_crlf = 0u;
    DWORD i = 0u;

    mem_zero((BYTE *)&g_imap_line, (DWORD)sizeof(g_imap_line));
    if (input == NULL || len == 0u) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (len > IMAP_LINE_BUF_CAP) {
        return set_err(PROTO_ERR_TOO_LONG);
    }
    if (work_len >= 2u && input[work_len - 2u] == (BYTE)'\r' && input[work_len - 1u] == (BYTE)'\n') {
        work_len -= 2u;
        has_crlf = 1u;
    }
    if (work_len == 0u) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (has_crlf_or_nul(input, work_len)) {
        return set_err(PROTO_ERR_INJECTION);
    }

    mem_copy_bytes(g_imap_line.buf, input, work_len);
    g_imap_line.buf_len = work_len;
    g_imap_line.has_crlf = has_crlf;

    if (g_imap_line.buf[0] == (BYTE)'+') {
        g_imap_line.line_kind = IMAP_LINE_CONTINUATION;
        if (work_len == 1u) {
            g_imap_line.rest_off = 1u;
            g_imap_line.rest_len = 0u;
            g_imap_line.text_off = 1u;
            g_imap_line.text_len = 0u;
        } else if (g_imap_line.buf[1] == (BYTE)' ') {
            g_imap_line.rest_off = 2u;
            g_imap_line.rest_len = work_len - 2u;
            g_imap_line.text_off = 2u;
            g_imap_line.text_len = work_len - 2u;
        } else {
            return set_err(PROTO_ERR_SYNTAX);
        }
    } else if (g_imap_line.buf[0] == (BYTE)'*') {
        g_imap_line.line_kind = IMAP_LINE_UNTAGGED;
        if (work_len < 2u || g_imap_line.buf[1] != (BYTE)' ') {
            return set_err(PROTO_ERR_SYNTAX);
        }
        g_imap_line.rest_off = 2u;
        g_imap_line.rest_len = work_len - 2u;

        /* Check numeric untagged response: "* 42 EXISTS" */
        i = 2u;
        if (i < work_len && is_digit(g_imap_line.buf[i])) {
            DWORD num_end = i;
            DWORD num_val = 0u;
            while (num_end < work_len && is_digit(g_imap_line.buf[num_end])) {
                num_end++;
            }
            if (num_end < work_len && g_imap_line.buf[num_end] == (BYTE)' ' &&
                parse_u32_strict(g_imap_line.buf + i, num_end - i, &num_val)) {
                DWORD kw_start = num_end + 1u;
                DWORD kw_end = kw_start;
                while (kw_end < work_len && g_imap_line.buf[kw_end] != (BYTE)' ') {
                    kw_end++;
                }
                g_imap_line.has_untagged_num = 1u;
                g_imap_line.untagged_num = num_val;
                g_imap_line.untagged_kw_off = kw_start;
                g_imap_line.untagged_kw_len = kw_end - kw_start;
            }
        }
        imap_try_parse_status_tail(g_imap_line.buf, g_imap_line.rest_off, g_imap_line.rest_len);
    } else {
        DWORD tag_end = 0u;
        while (tag_end < work_len && is_imap_tag_char(g_imap_line.buf[tag_end])) {
            tag_end++;
        }
        if (tag_end == 0u || tag_end > IMAP_MAX_TAG_LEN) {
            return set_err(PROTO_ERR_BAD_TAG);
        }
        if (tag_end >= work_len || g_imap_line.buf[tag_end] != (BYTE)' ') {
            return set_err(PROTO_ERR_SYNTAX);
        }
        g_imap_line.line_kind = IMAP_LINE_TAGGED;
        g_imap_line.tag_off = 0u;
        g_imap_line.tag_len = tag_end;
        g_imap_line.rest_off = tag_end + 1u;
        g_imap_line.rest_len = work_len - (tag_end + 1u);

        imap_try_parse_status_tail(g_imap_line.buf, g_imap_line.rest_off, g_imap_line.rest_len);
        if (g_imap_line.status == IMAP_STATUS_NONE) {
            DWORD cmd_start = g_imap_line.rest_off;
            DWORD cmd_end = cmd_start;
            while (cmd_end < work_len && g_imap_line.buf[cmd_end] != (BYTE)' ') {
                cmd_end++;
            }
            if (cmd_end > cmd_start) {
                g_imap_line.cmd_off = cmd_start;
                g_imap_line.cmd_len = cmd_end - cmd_start;
                g_imap_line.cmd_id = imap_classify_cmd(g_imap_line.buf + cmd_start, cmd_end - cmd_start);
                if (cmd_end < work_len && g_imap_line.buf[cmd_end] == (BYTE)' ') {
                    g_imap_line.cmd_arg_off = cmd_end + 1u;
                    g_imap_line.cmd_arg_len = work_len - (cmd_end + 1u);
                }
            }
        }
    }

    imap_detect_trailing_literal(g_imap_line.buf, work_len, len);
    g_imap_line.valid = 1u;
    g_last_error = PROTO_OK;
    return (LONG)g_imap_line.line_kind;
}

/* Parse a status response directly; returns IMAP_STATUS_* (>0) or negative error. */
WASM_EXPORT LONG imap_parse_status(const BYTE *input, DWORD len) {
    LONG kind = imap_parse_line(input, len);
    if (kind < 0) {
        return kind;
    }
    if (g_imap_line.status == IMAP_STATUS_NONE) {
        return set_err(PROTO_ERR_BAD_STATUS);
    }
    return (LONG)g_imap_line.status;
}

WASM_EXPORT DWORD imap_line_kind(void)            { return g_imap_line.line_kind; }
WASM_EXPORT DWORD imap_line_has_crlf(void)        { return g_imap_line.has_crlf; }
WASM_EXPORT DWORD imap_line_has_literal(void)     { return g_imap_line.has_literal; }
WASM_EXPORT DWORD imap_line_literal_len(void)     { return g_imap_line.literal_len; }
WASM_EXPORT DWORD imap_line_literal_non_sync(void){ return g_imap_line.literal_non_sync; }
WASM_EXPORT DWORD imap_line_status(void)          { return g_imap_line.status; }
WASM_EXPORT DWORD imap_line_resp_code_id(void)    { return g_imap_line.resp_code_id; }
WASM_EXPORT DWORD imap_line_has_untagged_num(void){ return g_imap_line.has_untagged_num; }
WASM_EXPORT DWORD imap_line_untagged_num(void)    { return g_imap_line.untagged_num; }
WASM_EXPORT DWORD imap_line_cmd_id(void)          { return g_imap_line.cmd_id; }

WASM_EXPORT LONG imap_line_copy_tag(BYTE *dst, DWORD cap) {
    if (!g_imap_line.valid || g_imap_line.line_kind != IMAP_LINE_TAGGED) {
        return set_err(PROTO_ERR_EMPTY);
    }
    return copy_slice_i32(g_imap_line.buf + g_imap_line.tag_off, g_imap_line.tag_len, dst, cap);
}

WASM_EXPORT LONG imap_line_copy_rest(BYTE *dst, DWORD cap) {
    if (!g_imap_line.valid) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_imap_line.buf + g_imap_line.rest_off, g_imap_line.rest_len, dst, cap);
}

WASM_EXPORT LONG imap_line_copy_resp_code(BYTE *dst, DWORD cap) {
    if (!g_imap_line.valid || g_imap_line.resp_code_len == 0u) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_imap_line.buf + g_imap_line.resp_code_off, g_imap_line.resp_code_len, dst, cap);
}

WASM_EXPORT LONG imap_line_copy_resp_code_arg(BYTE *dst, DWORD cap) {
    if (!g_imap_line.valid || g_imap_line.resp_code_arg_len == 0u) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_imap_line.buf + g_imap_line.resp_code_arg_off, g_imap_line.resp_code_arg_len, dst, cap);
}

WASM_EXPORT LONG imap_line_copy_text(BYTE *dst, DWORD cap) {
    if (!g_imap_line.valid) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_imap_line.buf + g_imap_line.text_off, g_imap_line.text_len, dst, cap);
}

WASM_EXPORT LONG imap_line_copy_untagged_kw(BYTE *dst, DWORD cap) {
    if (!g_imap_line.valid || !g_imap_line.has_untagged_num) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_imap_line.buf + g_imap_line.untagged_kw_off, g_imap_line.untagged_kw_len, dst, cap);
}

WASM_EXPORT LONG imap_line_copy_cmd_arg(BYTE *dst, DWORD cap) {
    if (!g_imap_line.valid || g_imap_line.cmd_id == IMAP_CMD_NONE) return set_err(PROTO_ERR_EMPTY);
    return copy_slice_i32(g_imap_line.buf + g_imap_line.cmd_arg_off, g_imap_line.cmd_arg_len, dst, cap);
}

/* ---- IMAP Literal Framing ---- */

/*
 * Parse a literal prefix starting at input[0]: "{<digits>}\r\n" or "{<digits>+}\r\n".
 * Returns total header length (bytes up to and including "\r\n"), or negative error.
 */
WASM_EXPORT LONG imap_parse_literal_prefix(const BYTE *input, DWORD len) {
    DWORD i = 1u;
    DWORD digit_start = 1u;
    DWORD digit_end;
    DWORD non_sync = 0u;
    DWORD lit_len = 0u;

    mem_zero((BYTE *)&g_imap_lit, (DWORD)sizeof(g_imap_lit));
    if (input == NULL || len < 5u || input[0] != (BYTE)'{') {
        return set_err(PROTO_ERR_BAD_LITERAL);
    }
    while (i < len && is_digit(input[i])) {
        i++;
    }
    digit_end = i;
    if (digit_end == digit_start) {
        return set_err(PROTO_ERR_BAD_LITERAL);
    }
    if (i < len && input[i] == (BYTE)'+') {
        non_sync = 1u;
        i++;
    }
    if (i + 2u >= len || input[i] != (BYTE)'}' ||
        input[i + 1u] != (BYTE)'\r' || input[i + 2u] != (BYTE)'\n') {
        return set_err(PROTO_ERR_BAD_LITERAL);
    }
    if (!parse_u32_strict(input + digit_start, digit_end - digit_start, &lit_len)) {
        return set_err(PROTO_ERR_OVERFLOW);
    }
    g_imap_lit.valid = 1u;
    g_imap_lit.len = lit_len;
    g_imap_lit.non_sync = non_sync;
    g_imap_lit.header_len = i + 3u;
    g_imap_lit.payload_complete = (len - g_imap_lit.header_len >= lit_len) ? 1u : 0u;
    g_last_error = PROTO_OK;
    return (LONG)g_imap_lit.header_len;
}

WASM_EXPORT DWORD imap_lit_len(void)              { return g_imap_lit.len; }
WASM_EXPORT DWORD imap_lit_non_sync(void)         { return g_imap_lit.non_sync; }
WASM_EXPORT DWORD imap_lit_header_len(void)       { return g_imap_lit.header_len; }
WASM_EXPORT DWORD imap_lit_payload_complete(void) { return g_imap_lit.payload_complete; }

WASM_EXPORT LONG imap_build_literal(const BYTE *payload, DWORD payload_len,
                                    DWORD non_sync, BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    if (out == NULL || (payload == NULL && payload_len > 0u)) {
        return set_err(PROTO_ERR_INVALID);
    }
    pos = write_byte(out, cap, pos, (BYTE)'{', &ok);
    pos = write_u32_dec(out, cap, pos, payload_len, &ok);
    if (non_sync) {
        pos = write_byte(out, cap, pos, (BYTE)'+', &ok);
    }
    pos = write_lit(out, cap, pos, "}\r\n", &ok);
    if (payload_len > 0u) {
        pos = write_bytes(out, cap, pos, payload, payload_len, &ok);
    }
    if (!ok) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT DWORD imap_needs_literal(const BYTE *in, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        BYTE c = in[i];
        if (c == 0u || c == (BYTE)'\r' || c == (BYTE)'\n' || c >= 0x80u) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT LONG imap_quote_string(const BYTE *in, DWORD len, BYTE *out, DWORD cap) {
    DWORD i;
    DWORD pos = 0u;
    int ok = 1;
    if (out == NULL || (in == NULL && len > 0u)) {
        return set_err(PROTO_ERR_INVALID);
    }
    if (imap_needs_literal(in, len)) {
        return set_err(PROTO_ERR_INJECTION);
    }
    pos = write_byte(out, cap, pos, (BYTE)'"', &ok);
    for (i = 0u; i < len; i++) {
        BYTE c = in[i];
        if (c == (BYTE)'"' || c == (BYTE)'\\') {
            pos = write_byte(out, cap, pos, (BYTE)'\\', &ok);
        }
        pos = write_byte(out, cap, pos, c, &ok);
    }
    pos = write_byte(out, cap, pos, (BYTE)'"', &ok);
    if (!ok) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

INTERNAL DWORD write_imap_astring(BYTE *out, DWORD cap, DWORD pos,
                                  const BYTE *in, DWORD len, DWORD non_sync, int *ok) {
    DWORD i;
    if (!*ok) {
        return pos;
    }
    if (len > 0u && is_imap_atom(in, len)) {
        return write_bytes(out, cap, pos, in, len, ok);
    }
    if (imap_needs_literal(in, len)) {
        pos = write_byte(out, cap, pos, (BYTE)'{', ok);
        pos = write_u32_dec(out, cap, pos, len, ok);
        if (non_sync) {
            pos = write_byte(out, cap, pos, (BYTE)'+', ok);
        }
        pos = write_lit(out, cap, pos, "}\r\n", ok);
        if (len > 0u) {
            pos = write_bytes(out, cap, pos, in, len, ok);
        }
        return pos;
    }
    pos = write_byte(out, cap, pos, (BYTE)'"', ok);
    for (i = 0u; i < len; i++) {
        BYTE c = in[i];
        if (c == (BYTE)'"' || c == (BYTE)'\\') {
            pos = write_byte(out, cap, pos, (BYTE)'\\', ok);
        }
        pos = write_byte(out, cap, pos, c, ok);
    }
    pos = write_byte(out, cap, pos, (BYTE)'"', ok);
    return pos;
}

WASM_EXPORT LONG imap_encode_astring(const BYTE *in, DWORD len, DWORD non_sync,
                                     BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    if (out == NULL || (in == NULL && len > 0u)) {
        return set_err(PROTO_ERR_INVALID);
    }
    pos = write_imap_astring(out, cap, pos, in, len, non_sync, &ok);
    if (!ok) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

/* ---- IMAP Validators ---- */

WASM_EXPORT LONG imap_validate_tag(const BYTE *tag, DWORD len) {
    DWORD i;
    if (tag == NULL || len == 0u || len > IMAP_MAX_TAG_LEN) {
        return set_err(PROTO_ERR_BAD_TAG);
    }
    for (i = 0u; i < len; i++) {
        if (!is_imap_tag_char(tag[i])) {
            return set_err(PROTO_ERR_BAD_TAG);
        }
    }
    return 1;
}

WASM_EXPORT LONG imap_validate_seq_set(const BYTE *seq, DWORD len) {
    /* RFC 9051 sequence-set: digits, '*', ':', ',' */
    DWORD i;
    int in_num = 0;
    int saw_colon = 0;
    if (seq == NULL || len == 0u) {
        return set_err(PROTO_ERR_BAD_SEQSET);
    }
    for (i = 0u; i < len; i++) {
        BYTE c = seq[i];
        if (is_digit(c)) {
            in_num = 1;
        } else if (c == (BYTE)'*') {
            if (in_num) {
                return set_err(PROTO_ERR_BAD_SEQSET);
            }
            in_num = 1;
        } else if (c == (BYTE)':') {
            if (!in_num || saw_colon) {
                return set_err(PROTO_ERR_BAD_SEQSET);
            }
            in_num = 0;
            saw_colon = 1;
        } else if (c == (BYTE)',') {
            if (!in_num) {
                return set_err(PROTO_ERR_BAD_SEQSET);
            }
            in_num = 0;
            saw_colon = 0;
        } else {
            return set_err(PROTO_ERR_BAD_SEQSET);
        }
    }
    if (!in_num) {
        return set_err(PROTO_ERR_BAD_SEQSET);
    }
    return 1;
}

/* ---- IMAP Command Builders ---- */

INTERNAL LONG imap_build_tag_cmd(const BYTE *tag, DWORD tag_len, const char *cmd,
                                 BYTE *out, DWORD cap, DWORD *out_pos) {
    DWORD pos = 0u;
    int ok = 1;
    if (out == NULL) {
        return set_err(PROTO_ERR_INVALID);
    }
    if (imap_validate_tag(tag, tag_len) < 0) {
        return set_err(PROTO_ERR_BAD_TAG);
    }
    pos = write_bytes(out, cap, pos, tag, tag_len, &ok);
    pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
    pos = write_lit(out, cap, pos, cmd, &ok);
    if (!ok) {
        return set_err(PROTO_ERR_BUFFER_SMALL);
    }
    *out_pos = pos;
    return PROTO_OK;
}

WASM_EXPORT LONG imap_build_login(const BYTE *tag, DWORD tag_len,
                                  const BYTE *user, DWORD user_len,
                                  const BYTE *pass, DWORD pass_len,
                                  BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "LOGIN ", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    if (user == NULL || pass == NULL) return set_err(PROTO_ERR_INVALID);
    pos = write_imap_astring(out, cap, pos, user, user_len, 1u, &ok);
    pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
    pos = write_imap_astring(out, cap, pos, pass, pass_len, 1u, &ok);
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) return set_err(PROTO_ERR_BUFFER_SMALL);
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_select(const BYTE *tag, DWORD tag_len,
                                   const BYTE *mailbox, DWORD mailbox_len,
                                   BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "SELECT ", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    if (mailbox == NULL || mailbox_len == 0u) return set_err(PROTO_ERR_EMPTY);
    pos = write_imap_astring(out, cap, pos, mailbox, mailbox_len, 1u, &ok);
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) return set_err(PROTO_ERR_BUFFER_SMALL);
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_examine(const BYTE *tag, DWORD tag_len,
                                    const BYTE *mailbox, DWORD mailbox_len,
                                    BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "EXAMINE ", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    if (mailbox == NULL || mailbox_len == 0u) return set_err(PROTO_ERR_EMPTY);
    pos = write_imap_astring(out, cap, pos, mailbox, mailbox_len, 1u, &ok);
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) return set_err(PROTO_ERR_BUFFER_SMALL);
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_list(const BYTE *tag, DWORD tag_len,
                                 const BYTE *ref, DWORD ref_len,
                                 const BYTE *pattern, DWORD pattern_len,
                                 BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "LIST ", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    if (ref == NULL && ref_len > 0u) return set_err(PROTO_ERR_INVALID);
    if (pattern == NULL && pattern_len > 0u) return set_err(PROTO_ERR_INVALID);
    pos = write_imap_astring(out, cap, pos, ref, ref_len, 1u, &ok);
    pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
    pos = write_imap_astring(out, cap, pos, pattern, pattern_len, 1u, &ok);
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) return set_err(PROTO_ERR_BUFFER_SMALL);
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_fetch(const BYTE *tag, DWORD tag_len,
                                  const BYTE *seq_set, DWORD seq_len,
                                  const BYTE *items, DWORD items_len,
                                  BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "FETCH ", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    if (imap_validate_seq_set(seq_set, seq_len) < 0) return set_err(PROTO_ERR_BAD_SEQSET);
    if (items == NULL || items_len == 0u) return set_err(PROTO_ERR_EMPTY);
    if (has_crlf_or_nul(items, items_len)) return set_err(PROTO_ERR_INJECTION);
    pos = write_bytes(out, cap, pos, seq_set, seq_len, &ok);
    pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
    pos = write_bytes(out, cap, pos, items, items_len, &ok);
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) return set_err(PROTO_ERR_BUFFER_SMALL);
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_search(const BYTE *tag, DWORD tag_len,
                                   const BYTE *criteria, DWORD crit_len,
                                   BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "SEARCH ", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    if (criteria == NULL || crit_len == 0u) return set_err(PROTO_ERR_EMPTY);
    if (has_crlf_or_nul(criteria, crit_len)) return set_err(PROTO_ERR_INJECTION);
    pos = write_bytes(out, cap, pos, criteria, crit_len, &ok);
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) return set_err(PROTO_ERR_BUFFER_SMALL);
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_logout(const BYTE *tag, DWORD tag_len, BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "LOGOUT\r\n", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    (void)ok;
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_noop(const BYTE *tag, DWORD tag_len, BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "NOOP\r\n", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_capability(const BYTE *tag, DWORD tag_len, BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "CAPABILITY\r\n", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_status(const BYTE *tag, DWORD tag_len,
                                   const BYTE *mailbox, DWORD mailbox_len,
                                   const BYTE *items, DWORD items_len,
                                   BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "STATUS ", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    if (mailbox == NULL || mailbox_len == 0u || items == NULL || items_len == 0u) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (has_crlf_or_nul(items, items_len)) return set_err(PROTO_ERR_INJECTION);
    pos = write_imap_astring(out, cap, pos, mailbox, mailbox_len, 1u, &ok);
    pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
    pos = write_bytes(out, cap, pos, items, items_len, &ok);
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) return set_err(PROTO_ERR_BUFFER_SMALL);
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

WASM_EXPORT LONG imap_build_uid_cmd(const BYTE *tag, DWORD tag_len,
                                    const BYTE *subcmd, DWORD sub_len,
                                    const BYTE *args, DWORD args_len,
                                    BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    int ok = 1;
    LONG rc = imap_build_tag_cmd(tag, tag_len, "UID ", out, cap, &pos);
    if (rc != PROTO_OK) return rc;
    if (subcmd == NULL || sub_len == 0u || args == NULL || args_len == 0u) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (has_crlf_or_nul(subcmd, sub_len) || has_crlf_or_nul(args, args_len)) {
        return set_err(PROTO_ERR_INJECTION);
    }
    pos = write_bytes(out, cap, pos, subcmd, sub_len, &ok);
    pos = write_byte(out, cap, pos, (BYTE)' ', &ok);
    pos = write_bytes(out, cap, pos, args, args_len, &ok);
    pos = write_lit(out, cap, pos, "\r\n", &ok);
    if (!ok) return set_err(PROTO_ERR_BUFFER_SMALL);
    g_last_error = PROTO_OK;
    return (LONG)pos;
}

/* ---- IMAP LIST Response Parser (RFC 9051 Section 7.3.1) ---- */

/*
 * Parse a "* LIST (\Flags) <delim> <mailbox>\r\n" response.
 * Supports NIL or quoted delimiter, and atom/quoted/literal mailbox names.
 * Returns number of flags parsed (>= 0), or negative PROTO_ERR_*.
 */
WASM_EXPORT LONG imap_parse_list_response(const BYTE *input, DWORD len) {
    DWORD work_len = len;
    DWORD i = 0u;

    mem_zero((BYTE *)&g_imap_list, (DWORD)sizeof(g_imap_list));
    if (input == NULL || len == 0u) {
        return set_err(PROTO_ERR_EMPTY);
    }
    if (work_len >= 2u && input[work_len - 2u] == (BYTE)'\r' && input[work_len - 1u] == (BYTE)'\n') {
        work_len -= 2u;
    }
    if (work_len > IMAP_LIST_BUF_CAP) {
        return set_err(PROTO_ERR_TOO_LONG);
    }
    mem_copy_bytes(g_imap_list.buf, input, work_len);
    g_imap_list.buf_len = work_len;

    if (work_len < 8u || !eq_ci_lit(g_imap_list.buf, 7u, "* LIST ")) {
        return set_err(PROTO_ERR_SYNTAX);
    }
    i = 7u;
    if (i >= work_len || g_imap_list.buf[i] != (BYTE)'(') {
        return set_err(PROTO_ERR_SYNTAX);
    }
    i++;
    while (i < work_len && g_imap_list.buf[i] != (BYTE)')') {
        DWORD fstart;
        DWORD fend;
        while (i < work_len && g_imap_list.buf[i] == (BYTE)' ') {
            i++;
        }
        if (i >= work_len || g_imap_list.buf[i] == (BYTE)')') {
            break;
        }
        fstart = i;
        while (i < work_len && g_imap_list.buf[i] != (BYTE)' ' && g_imap_list.buf[i] != (BYTE)')') {
            i++;
        }
        fend = i;
        if (g_imap_list.flag_count >= IMAP_MAX_LIST_FLAGS) {
            return set_err(PROTO_ERR_TOO_MANY);
        }
        g_imap_list.flag_off[g_imap_list.flag_count] = fstart;
        g_imap_list.flag_len[g_imap_list.flag_count] = fend - fstart;
        g_imap_list.flag_count++;
    }
    if (i >= work_len || g_imap_list.buf[i] != (BYTE)')') {
        return set_err(PROTO_ERR_SYNTAX);
    }
    i++;
    if (i >= work_len || g_imap_list.buf[i] != (BYTE)' ') {
        return set_err(PROTO_ERR_SYNTAX);
    }
    i++;

    /* Delimiter: NIL or "c" (or "\\" escaped) */
    if (i + 3u <= work_len && eq_ci_lit(g_imap_list.buf + i, 3u, "NIL")) {
        g_imap_list.delim_is_nil = 1u;
        i += 3u;
    } else if (i + 3u <= work_len && g_imap_list.buf[i] == (BYTE)'"') {
        i++;
        if (g_imap_list.buf[i] == (BYTE)'\\') {
            i++;
            if (i >= work_len) {
                return set_err(PROTO_ERR_SYNTAX);
            }
        }
        g_imap_list.delim_char = g_imap_list.buf[i++];
        if (i >= work_len || g_imap_list.buf[i] != (BYTE)'"') {
            return set_err(PROTO_ERR_SYNTAX);
        }
        i++;
    } else {
        return set_err(PROTO_ERR_SYNTAX);
    }

    if (i >= work_len || g_imap_list.buf[i] != (BYTE)' ') {
        return set_err(PROTO_ERR_SYNTAX);
    }
    i++;

    /* Mailbox name: quoted string, literal prefix, or atom */
    if (i >= work_len) {
        return set_err(PROTO_ERR_SYNTAX);
    }
    if (g_imap_list.buf[i] == (BYTE)'"') {
        DWORD out_off = i;
        DWORD out_pos = i;
        i++;
        while (i < work_len && g_imap_list.buf[i] != (BYTE)'"') {
            if (g_imap_list.buf[i] == (BYTE)'\\') {
                i++;
                if (i >= work_len) {
                    return set_err(PROTO_ERR_SYNTAX);
                }
            }
            g_imap_list.buf[out_pos++] = g_imap_list.buf[i++];
        }
        if (i >= work_len || g_imap_list.buf[i] != (BYTE)'"') {
            return set_err(PROTO_ERR_SYNTAX);
        }
        g_imap_list.mailbox_off = out_off;
        g_imap_list.mailbox_len = out_pos - out_off;
    } else if (g_imap_list.buf[i] == (BYTE)'{') {
        DWORD close = i + 1u;
        DWORD lit_len = 0u;
        while (close < work_len && is_digit(g_imap_list.buf[close])) {
            close++;
        }
        if (close == i + 1u || close >= work_len || g_imap_list.buf[close] != (BYTE)'}') {
            return set_err(PROTO_ERR_BAD_LITERAL);
        }
        if (!parse_u32_strict(g_imap_list.buf + i + 1u, close - (i + 1u), &lit_len)) {
            return set_err(PROTO_ERR_OVERFLOW);
        }
        g_imap_list.mailbox_is_literal = 1u;
        g_imap_list.mailbox_off = i;
        g_imap_list.mailbox_len = (close + 1u) - i;
    } else {
        g_imap_list.mailbox_off = i;
        g_imap_list.mailbox_len = work_len - i;
    }

    g_imap_list.valid = 1u;
    g_last_error = PROTO_OK;
    return (LONG)g_imap_list.flag_count;
}

WASM_EXPORT DWORD imap_list_flag_count(void)        { return g_imap_list.flag_count; }
WASM_EXPORT DWORD imap_list_delim_is_nil(void)      { return g_imap_list.delim_is_nil; }
WASM_EXPORT DWORD imap_list_delim_char(void)        { return (DWORD)g_imap_list.delim_char; }
WASM_EXPORT DWORD imap_list_mailbox_is_literal(void){ return g_imap_list.mailbox_is_literal; }

WASM_EXPORT LONG imap_list_copy_flag(DWORD idx, BYTE *dst, DWORD cap) {
    if (!g_imap_list.valid || idx >= g_imap_list.flag_count) {
        return set_err(PROTO_ERR_INDEX);
    }
    return copy_slice_i32(g_imap_list.buf + g_imap_list.flag_off[idx],
                          g_imap_list.flag_len[idx], dst, cap);
}

WASM_EXPORT LONG imap_list_copy_mailbox(BYTE *dst, DWORD cap) {
    if (!g_imap_list.valid) {
        return set_err(PROTO_ERR_EMPTY);
    }
    return copy_slice_i32(g_imap_list.buf + g_imap_list.mailbox_off,
                          g_imap_list.mailbox_len, dst, cap);
}
