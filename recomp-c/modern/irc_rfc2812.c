/*
 * Modern RFC 1459 / RFC 2812 / IRCv3 message parser, tag escaper,
 * prefix splitter, validator, and message builder ported to standalone
 * C for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF RFC 1459 (Internet Relay Chat Protocol):
 *       Section 2.2:   Character codes and RFC 1459 casemapping
 *       Section 2.3.1: Message format (512-byte limit, prefix, command, params)
 *   - IETF RFC 2812 (Internet Relay Chat: Client Protocol):
 *       Section 1.3:   Channels (#, &, +, !)
 *       Section 2.3.1: Message ABNF (prefix, 1*letter / 3digit command,
 *                      up to 15 parameters, middle vs trailing, CRLF)
 *   - IRCv3 Message Tags Specification:
 *       @tag=val;... prefix, key syntax [+][vendor/]key, canonical escaping
 *       (\: -> ;, \s -> space, \\ -> \, \r -> CR, \n -> LF)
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

/* ---- Module ABI & limits ---- */

#define IRC_ABI_VERSION          0x00010000u

#define IRC_MAX_BODY_LEN         512u   /* RFC 2812 max incl. CRLF */
#define IRC_MAX_BODY_NO_CRLF     510u
#define IRC_MAX_TAGS_WIRE_LEN    8191u  /* IRCv3 full @tags+space max */
#define IRC_MAX_MSG_WIRE_LEN     (IRC_MAX_TAGS_WIRE_LEN + IRC_MAX_BODY_LEN)
#define IRC_MAX_TAGS             64u
#define IRC_MAX_PARAMS           15u    /* RFC 2812 max parameters */
#define IRC_MAX_TAG_KEY_LEN      128u
#define IRC_MAX_TAG_VAL_LEN      4096u
#define IRC_MAX_PREFIX_LEN       256u
#define IRC_MAX_CMD_LEN          64u
#define IRC_MAX_PARAM_LEN        510u
#define IRC_MAX_NICK_LEN         64u
#define IRC_MAX_CHAN_LEN         50u    /* RFC 2812 Section 1.3 */

#define IRC_SCRATCH_SIZE         8192u
#define IRC_MSG_BUF_SIZE         16384u
#define IRC_OUT_BUF_SIZE         16384u
#define IRC_TAG_BUF_SIZE         8192u
#define IRC_STR_BUF_SIZE         1024u

/* ---- Status / error codes ---- */

#define IRC_OK                    0
#define IRC_ERR_INVALID          -1
#define IRC_ERR_BUFFER_SMALL     -2
#define IRC_ERR_INJECTION        -3
#define IRC_ERR_TOO_LONG         -4
#define IRC_ERR_BAD_TAG_KEY      -5
#define IRC_ERR_BAD_TAG_VAL      -6
#define IRC_ERR_TOO_MANY_TAGS    -7
#define IRC_ERR_BAD_PREFIX       -8
#define IRC_ERR_BAD_COMMAND      -9
#define IRC_ERR_TOO_MANY_PARAMS  -10
#define IRC_ERR_BAD_PARAM        -11
#define IRC_ERR_BAD_NICK         -12
#define IRC_ERR_BAD_CHANNEL      -13
#define IRC_ERR_NOT_FOUND        -14
#define IRC_ERR_EMPTY            -15
#define IRC_ERR_TRUNCATED        -16
#define IRC_ERR_INDEX            -17
#define IRC_ERR_NO_CRLF          -18

/* ---- Internal structures ---- */

typedef struct {
    DWORD key_off;
    DWORD key_len;
    DWORD raw_val_off;
    DWORD raw_val_len;
    DWORD dec_val_off;
    DWORD dec_val_len;
    DWORD has_value;
    DWORD is_client_only;
} IrcTagEntry;

typedef struct {
    DWORD off;
    DWORD len;
    DWORD is_trailing;
} IrcParamEntry;

typedef struct {
    DWORD valid;
    DWORD wire_len;
    DWORD body_len;
    DWORD has_crlf;

    DWORD tag_count;
    IrcTagEntry tags[IRC_MAX_TAGS];
    BYTE tag_raw_buf[IRC_TAG_BUF_SIZE];
    BYTE tag_dec_buf[IRC_TAG_BUF_SIZE];
    DWORD tag_dec_used;

    DWORD has_prefix;
    DWORD prefix_off;
    DWORD prefix_len;
    DWORD nick_off;
    DWORD nick_len;
    DWORD user_off;
    DWORD user_len;
    DWORD host_off;
    DWORD host_len;
    DWORD is_server_prefix;

    DWORD cmd_off;
    DWORD cmd_len;
    LONG  numeric_code; /* 0..999 or -1 if alpha command */

    DWORD param_count;
    IrcParamEntry params[IRC_MAX_PARAMS];

    BYTE raw[IRC_MSG_BUF_SIZE];
} IrcParsedMessage;

typedef struct {
    DWORD key_off;
    DWORD key_len;
    DWORD val_off;
    DWORD val_len;
    DWORD has_value;
} IrcBuildTag;

typedef struct {
    DWORD off;
    DWORD len;
    DWORD force_trailing;
} IrcBuildParam;

typedef struct {
    DWORD tag_count;
    IrcBuildTag tags[IRC_MAX_TAGS];
    BYTE tag_keys[IRC_MAX_TAGS * 64u];
    DWORD tag_keys_used;
    BYTE tag_vals[IRC_TAG_BUF_SIZE];
    DWORD tag_vals_used;

    DWORD has_prefix;
    BYTE prefix[IRC_MAX_PREFIX_LEN];
    DWORD prefix_len;

    DWORD has_cmd;
    BYTE cmd[IRC_MAX_CMD_LEN];
    DWORD cmd_len;

    DWORD param_count;
    IrcBuildParam params[IRC_MAX_PARAMS];
    BYTE param_buf[IRC_OUT_BUF_SIZE];
    DWORD param_buf_used;
} IrcBuilder;

/* ---- Static module storage ---- */

static BYTE g_irc_scratch[IRC_SCRATCH_SIZE];
static BYTE g_irc_msg_buf[IRC_MSG_BUF_SIZE];
static BYTE g_irc_out_buf[IRC_OUT_BUF_SIZE];
static BYTE g_irc_tag_buf[IRC_TAG_BUF_SIZE];
static BYTE g_irc_str_buf[IRC_STR_BUF_SIZE];

static IrcParsedMessage g_parsed;
static IrcBuilder g_builder;
static LONG g_last_error = IRC_OK;

/* ---- Freestanding byte helpers (no libc imports) ---- */

INTERNAL static void irc_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    volatile BYTE *vdst = (volatile BYTE *)dst;
    for (i = 0; i < len; i++) {
        vdst[i] = src[i];
    }
}

INTERNAL static void irc_zero(BYTE *dst, DWORD len) {
    DWORD i;
    volatile BYTE *vdst = (volatile BYTE *)dst;
    for (i = 0; i < len; i++) {
        vdst[i] = 0u;
    }
}

INTERNAL static DWORD irc_eq_bytes(const BYTE *a, DWORD a_len,
                                   const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a_len != b_len) {
        return 0u;
    }
    for (i = 0; i < a_len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL static DWORD irc_is_alpha(BYTE c) {
    return ((c >= (BYTE)'A' && c <= (BYTE)'Z') ||
            (c >= (BYTE)'a' && c <= (BYTE)'z')) ? 1u : 0u;
}

INTERNAL static DWORD irc_is_digit(BYTE c) {
    return (c >= (BYTE)'0' && c <= (BYTE)'9') ? 1u : 0u;
}

INTERNAL static DWORD irc_is_alnum(BYTE c) {
    return (irc_is_alpha(c) || irc_is_digit(c)) ? 1u : 0u;
}

INTERNAL static DWORD irc_is_nick_special(BYTE c) {
    /* RFC 2812 Section 2.3.1: "[" / "]" / "\" / "`" / "_" / "^" / "{" / "|" / "}" */
    return (c == (BYTE)'[' || c == (BYTE)']' || c == (BYTE)'\\' ||
            c == (BYTE)'`' || c == (BYTE)'_' || c == (BYTE)'^' ||
            c == (BYTE)'{' || c == (BYTE)'|' || c == (BYTE)'}') ? 1u : 0u;
}

INTERNAL static BYTE irc_ascii_lower_byte(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    return c;
}

INTERNAL static BYTE irc_rfc1459_lower_byte(BYTE c) {
    if (c >= (BYTE)'A' && c <= (BYTE)'Z') {
        return (BYTE)(c + 32u);
    }
    if (c == (BYTE)'[') return (BYTE)'{';
    if (c == (BYTE)']') return (BYTE)'}';
    if (c == (BYTE)'\\') return (BYTE)'|';
    if (c == (BYTE)'~') return (BYTE)'^';
    return c;
}

INTERNAL static LONG irc_set_err(LONG err) {
    g_last_error = err;
    return err;
}

INTERNAL static DWORD irc_is_host_char(BYTE c) {
    return (irc_is_alnum(c) || c == (BYTE)'-' || c == (BYTE)'.') ? 1u : 0u;
}

/* Check for embedded NUL (0x00), CR (0x0D), or LF (0x0A). */
INTERNAL static LONG irc_has_ctl(const BYTE *buf, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        BYTE c = buf[i];
        if (c == 0x00u || c == 0x0Du || c == 0x0Au) {
            return IRC_ERR_INJECTION;
        }
    }
    return IRC_OK;
}

INTERNAL static LONG irc_copy_out(BYTE *dst, DWORD cap,
                                  const BYTE *src, DWORD len) {
    if (dst == NULL) {
        if (cap == 0u) {
            return (LONG)len;
        }
        return irc_set_err(IRC_ERR_INVALID);
    }
    if (cap < len) {
        return irc_set_err(IRC_ERR_BUFFER_SMALL);
    }
    if (len > 0u) {
        irc_copy(dst, src, len);
    }
    if (cap > len) {
        dst[len] = 0u;
    }
    return (LONG)len;
}

/* ---- Core validators (internal) ---- */

INTERNAL static LONG irc_check_tag_key(const BYTE *key, DWORD key_len,
                                       DWORD *out_client_only) {
    DWORD pos = 0u;
    DWORD slash = 0u;
    DWORD has_slash = 0u;
    DWORD i;
    DWORD name_len;

    if (key == NULL || key_len == 0u) {
        return IRC_ERR_BAD_TAG_KEY;
    }
    if (key_len > IRC_MAX_TAG_KEY_LEN) {
        return IRC_ERR_BAD_TAG_KEY;
    }
    if (out_client_only != NULL) {
        *out_client_only = 0u;
    }

    if (key[pos] == (BYTE)'+') {
        if (out_client_only != NULL) {
            *out_client_only = 1u;
        }
        pos++;
        if (pos >= key_len) {
            return IRC_ERR_BAD_TAG_KEY;
        }
    }

    for (i = pos; i < key_len; i++) {
        if (key[i] == (BYTE)'/') {
            if (has_slash) {
                return IRC_ERR_BAD_TAG_KEY;
            }
            has_slash = 1u;
            slash = i;
        }
    }

    if (has_slash) {
        DWORD vendor_len = slash - pos;
        DWORD label_start = pos;
        if (vendor_len == 0u) {
            return IRC_ERR_BAD_TAG_KEY;
        }
        for (i = pos; i < slash; i++) {
            BYTE c = key[i];
            if (!irc_is_host_char(c)) {
                return IRC_ERR_BAD_TAG_KEY;
            }
            if (c == (BYTE)'.') {
                if (i == label_start) {
                    return IRC_ERR_BAD_TAG_KEY;
                }
                if (key[i - 1u] == (BYTE)'-') {
                    return IRC_ERR_BAD_TAG_KEY;
                }
                label_start = i + 1u;
            } else if (c == (BYTE)'-' && i == label_start) {
                return IRC_ERR_BAD_TAG_KEY;
            }
        }
        if (label_start == slash || key[slash - 1u] == (BYTE)'-') {
            return IRC_ERR_BAD_TAG_KEY;
        }
        pos = slash + 1u;
    }

    name_len = key_len - pos;
    if (name_len == 0u) {
        return IRC_ERR_BAD_TAG_KEY;
    }
    for (i = pos; i < key_len; i++) {
        BYTE c = key[i];
        if (!irc_is_alnum(c) && c != (BYTE)'-') {
            return IRC_ERR_BAD_TAG_KEY;
        }
    }
    return IRC_OK;
}

INTERNAL static LONG irc_check_command(const BYTE *cmd, DWORD cmd_len,
                                       LONG *out_numeric) {
    DWORD i;
    if (cmd == NULL || cmd_len == 0u || cmd_len > IRC_MAX_CMD_LEN) {
        return IRC_ERR_BAD_COMMAND;
    }
    if (out_numeric != NULL) {
        *out_numeric = -1;
    }
    if (cmd_len == 3u && irc_is_digit(cmd[0]) &&
        irc_is_digit(cmd[1]) && irc_is_digit(cmd[2])) {
        if (out_numeric != NULL) {
            *out_numeric = (LONG)((DWORD)(cmd[0] - (BYTE)'0') * 100u +
                                  (DWORD)(cmd[1] - (BYTE)'0') * 10u +
                                  (DWORD)(cmd[2] - (BYTE)'0'));
        }
        return IRC_OK;
    }
    for (i = 0; i < cmd_len; i++) {
        if (!irc_is_alpha(cmd[i])) {
            return IRC_ERR_BAD_COMMAND;
        }
    }
    return IRC_OK;
}

INTERNAL static LONG irc_tag_escape_internal(const BYTE *src, DWORD src_len,
                                             BYTE *dst, DWORD dst_cap) {
    DWORD i;
    DWORD out = 0u;

    if (src_len > 0u && src == NULL) {
        return IRC_ERR_INVALID;
    }
    for (i = 0; i < src_len; i++) {
        BYTE c = src[i];
        if (c == 0x00u) {
            return IRC_ERR_INJECTION;
        }
        if (c == (BYTE)';') {
            if (dst != NULL) {
                if (out + 2u > dst_cap) return IRC_ERR_BUFFER_SMALL;
                dst[out] = (BYTE)'\\';
                dst[out + 1u] = (BYTE)':';
            }
            out += 2u;
        } else if (c == (BYTE)' ') {
            if (dst != NULL) {
                if (out + 2u > dst_cap) return IRC_ERR_BUFFER_SMALL;
                dst[out] = (BYTE)'\\';
                dst[out + 1u] = (BYTE)'s';
            }
            out += 2u;
        } else if (c == (BYTE)'\\') {
            if (dst != NULL) {
                if (out + 2u > dst_cap) return IRC_ERR_BUFFER_SMALL;
                dst[out] = (BYTE)'\\';
                dst[out + 1u] = (BYTE)'\\';
            }
            out += 2u;
        } else if (c == 0x0Du) {
            if (dst != NULL) {
                if (out + 2u > dst_cap) return IRC_ERR_BUFFER_SMALL;
                dst[out] = (BYTE)'\\';
                dst[out + 1u] = (BYTE)'r';
            }
            out += 2u;
        } else if (c == 0x0Au) {
            if (dst != NULL) {
                if (out + 2u > dst_cap) return IRC_ERR_BUFFER_SMALL;
                dst[out] = (BYTE)'\\';
                dst[out + 1u] = (BYTE)'n';
            }
            out += 2u;
        } else {
            if (dst != NULL) {
                if (out + 1u > dst_cap) return IRC_ERR_BUFFER_SMALL;
                dst[out] = c;
            }
            out += 1u;
        }
    }
    if (dst != NULL && out < dst_cap) {
        dst[out] = 0u;
    }
    return (LONG)out;
}

INTERNAL static LONG irc_tag_unescape_internal(const BYTE *src, DWORD src_len,
                                               BYTE *dst, DWORD dst_cap) {
    DWORD i = 0u;
    DWORD out = 0u;

    if (src_len > 0u && src == NULL) {
        return IRC_ERR_INVALID;
    }
    while (i < src_len) {
        BYTE c = src[i];
        if (c == 0x00u || c == 0x0Du || c == 0x0Au) {
            return IRC_ERR_INJECTION;
        }
        if (c == (BYTE)'\\') {
            if (i + 1u >= src_len) {
                /* IRCv3: trailing lone backslash is dropped. */
                break;
            }
            BYTE next = src[i + 1u];
            BYTE mapped;
            if (next == 0x00u || next == 0x0Du || next == 0x0Au) {
                return IRC_ERR_INJECTION;
            }
            if (next == (BYTE)':') {
                mapped = (BYTE)';';
            } else if (next == (BYTE)'s') {
                mapped = (BYTE)' ';
            } else if (next == (BYTE)'\\') {
                mapped = (BYTE)'\\';
            } else if (next == (BYTE)'r') {
                mapped = 0x0Du;
            } else if (next == (BYTE)'n') {
                mapped = 0x0Au;
            } else {
                /* IRCv3: unrecognized escape drops the backslash. */
                mapped = next;
            }
            if (dst != NULL) {
                if (out + 1u > dst_cap) return IRC_ERR_BUFFER_SMALL;
                dst[out] = mapped;
            }
            out += 1u;
            i += 2u;
        } else {
            if (dst != NULL) {
                if (out + 1u > dst_cap) return IRC_ERR_BUFFER_SMALL;
                dst[out] = c;
            }
            out += 1u;
            i += 1u;
        }
    }
    if (dst != NULL && out < dst_cap) {
        dst[out] = 0u;
    }
    return (LONG)out;
}

INTERNAL static LONG irc_split_prefix_internal(
    const BYTE *prefix, DWORD prefix_len,
    DWORD *out_nick_off, DWORD *out_nick_len,
    DWORD *out_user_off, DWORD *out_user_len,
    DWORD *out_host_off, DWORD *out_host_len,
    DWORD *out_is_server) {

    DWORD start = 0u;
    DWORD len = prefix_len;
    DWORD i;
    DWORD bang = 0xFFFFFFFFu;
    DWORD at = 0xFFFFFFFFu;
    DWORD has_dot = 0u;

    if (prefix == NULL || len == 0u) {
        return IRC_ERR_BAD_PREFIX;
    }
    if (prefix[0] == (BYTE)':') {
        start = 1u;
        len--;
        if (len == 0u) {
            return IRC_ERR_BAD_PREFIX;
        }
    }
    if (len > IRC_MAX_PREFIX_LEN) {
        return IRC_ERR_BAD_PREFIX;
    }

    for (i = 0u; i < len; i++) {
        BYTE c = prefix[start + i];
        if (c == 0x00u || c == 0x0Du || c == 0x0Au) {
            return IRC_ERR_INJECTION;
        }
        if (c == (BYTE)' ') {
            return IRC_ERR_BAD_PREFIX;
        }
        if (c == (BYTE)'!') {
            if (bang != 0xFFFFFFFFu || at != 0xFFFFFFFFu) {
                return IRC_ERR_BAD_PREFIX;
            }
            bang = i;
        } else if (c == (BYTE)'@') {
            if (at != 0xFFFFFFFFu) {
                return IRC_ERR_BAD_PREFIX;
            }
            at = i;
        } else if (c == (BYTE)'.') {
            has_dot = 1u;
        }
    }

    if (bang == 0xFFFFFFFFu && at == 0xFFFFFFFFu) {
        if (has_dot) {
            /* servername */
            *out_nick_off = 0u;
            *out_nick_len = 0u;
            *out_user_off = 0u;
            *out_user_len = 0u;
            *out_host_off = start;
            *out_host_len = len;
            *out_is_server = 1u;
        } else {
            /* bare nick */
            *out_nick_off = start;
            *out_nick_len = len;
            *out_user_off = 0u;
            *out_user_len = 0u;
            *out_host_off = 0u;
            *out_host_len = 0u;
            *out_is_server = 0u;
        }
        return IRC_OK;
    }

    *out_is_server = 0u;
    if (bang != 0xFFFFFFFFu && at != 0xFFFFFFFFu) {
        /* nick!user@host */
        if (bang == 0u || at <= bang + 1u || at + 1u >= len) {
            return IRC_ERR_BAD_PREFIX;
        }
        *out_nick_off = start;
        *out_nick_len = bang;
        *out_user_off = start + bang + 1u;
        *out_user_len = at - bang - 1u;
        *out_host_off = start + at + 1u;
        *out_host_len = len - at - 1u;
    } else if (bang != 0xFFFFFFFFu) {
        /* nick!user */
        if (bang == 0u || bang + 1u >= len) {
            return IRC_ERR_BAD_PREFIX;
        }
        *out_nick_off = start;
        *out_nick_len = bang;
        *out_user_off = start + bang + 1u;
        *out_user_len = len - bang - 1u;
        *out_host_off = 0u;
        *out_host_len = 0u;
    } else {
        /* nick@host */
        if (at == 0u || at + 1u >= len) {
            return IRC_ERR_BAD_PREFIX;
        }
        *out_nick_off = start;
        *out_nick_len = at;
        *out_user_off = 0u;
        *out_user_len = 0u;
        *out_host_off = start + at + 1u;
        *out_host_len = len - at - 1u;
    }
    return IRC_OK;
}

/* ---- Exported ABI & buffer accessors ---- */

WASM_EXPORT DWORD irc_abi_version(void) {
    return IRC_ABI_VERSION;
}

WASM_EXPORT BYTE *irc_get_scratch_ptr(void) {
    return g_irc_scratch;
}

WASM_EXPORT DWORD irc_get_scratch_size(void) {
    return IRC_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *irc_get_msg_buf_ptr(void) {
    return g_irc_msg_buf;
}

WASM_EXPORT DWORD irc_get_msg_buf_size(void) {
    return IRC_MSG_BUF_SIZE;
}

WASM_EXPORT BYTE *irc_get_out_buf_ptr(void) {
    return g_irc_out_buf;
}

WASM_EXPORT DWORD irc_get_out_buf_size(void) {
    return IRC_OUT_BUF_SIZE;
}

WASM_EXPORT BYTE *irc_get_tag_buf_ptr(void) {
    return g_irc_tag_buf;
}

WASM_EXPORT DWORD irc_get_tag_buf_size(void) {
    return IRC_TAG_BUF_SIZE;
}

WASM_EXPORT BYTE *irc_get_str_buf_ptr(void) {
    return g_irc_str_buf;
}

WASM_EXPORT DWORD irc_get_str_buf_size(void) {
    return IRC_STR_BUF_SIZE;
}

WASM_EXPORT LONG irc_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void irc_reset(void) {
    irc_zero((BYTE *)&g_parsed, (DWORD)sizeof(g_parsed));
    irc_zero((BYTE *)&g_builder, (DWORD)sizeof(g_builder));
    g_last_error = IRC_OK;
}

/* ---- Exported casemapping & framing guards ---- */

WASM_EXPORT BYTE irc_ascii_tolower(BYTE c) {
    return irc_ascii_lower_byte(c);
}

WASM_EXPORT BYTE irc_rfc1459_tolower(BYTE c) {
    return irc_rfc1459_lower_byte(c);
}

WASM_EXPORT LONG irc_validate_crlf_safe(const BYTE *buf, DWORD len) {
    if (len > 0u && buf == NULL) {
        return irc_set_err(IRC_ERR_INVALID);
    }
    return irc_set_err(irc_has_ctl(buf, len));
}

/*
 * Locate one CRLF-terminated IRC line in a stream buffer.
 * Rejects embedded NUL or bare CR/LF before the terminating CRLF.
 * Writes message length (excluding CRLF) to out_msg_len and total bytes
 * consumed (including CRLF) to out_consumed.
 */
WASM_EXPORT LONG irc_find_frame(const BYTE *buf, DWORD len,
                                DWORD *out_msg_len, DWORD *out_consumed) {
    DWORD i;
    if (buf == NULL || len == 0u) {
        return irc_set_err(IRC_ERR_NO_CRLF);
    }
    for (i = 0u; i < len; i++) {
        BYTE c = buf[i];
        if (c == 0x00u || c == 0x0Au) {
            return irc_set_err(IRC_ERR_INJECTION);
        }
        if (c == 0x0Du) {
            if (i + 1u >= len) {
                return irc_set_err(IRC_ERR_TRUNCATED);
            }
            if (buf[i + 1u] != 0x0Au) {
                return irc_set_err(IRC_ERR_INJECTION);
            }
            if (i > IRC_MAX_MSG_WIRE_LEN) {
                return irc_set_err(IRC_ERR_TOO_LONG);
            }
            if (out_msg_len != NULL) {
                *out_msg_len = i;
            }
            if (out_consumed != NULL) {
                *out_consumed = i + 2u;
            }
            g_last_error = IRC_OK;
            return IRC_OK;
        }
    }
    return irc_set_err(IRC_ERR_NO_CRLF);
}

/* ---- Exported validators ---- */

WASM_EXPORT LONG irc_validate_tag_key(const BYTE *key, DWORD key_len) {
    DWORD client_only = 0u;
    LONG rc = irc_check_tag_key(key, key_len, &client_only);
    return irc_set_err(rc);
}

WASM_EXPORT LONG irc_validate_command(const BYTE *cmd, DWORD cmd_len) {
    LONG num = -1;
    LONG rc = irc_check_command(cmd, cmd_len, &num);
    return irc_set_err(rc);
}

WASM_EXPORT LONG irc_command_numeric(const BYTE *cmd, DWORD cmd_len) {
    LONG num = -1;
    LONG rc = irc_check_command(cmd, cmd_len, &num);
    if (rc != IRC_OK) {
        return irc_set_err(rc);
    }
    g_last_error = IRC_OK;
    return num;
}

WASM_EXPORT DWORD irc_cmd_equals_ci(const BYTE *a, DWORD a_len,
                                    const BYTE *b, DWORD b_len) {
    DWORD i;
    if (a == NULL || b == NULL || a_len != b_len) {
        return 0u;
    }
    for (i = 0u; i < a_len; i++) {
        if (irc_ascii_lower_byte(a[i]) != irc_ascii_lower_byte(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

WASM_EXPORT LONG irc_validate_nick(const BYTE *nick, DWORD nick_len) {
    DWORD i;
    if (nick == NULL || nick_len == 0u || nick_len > IRC_MAX_NICK_LEN) {
        return irc_set_err(IRC_ERR_BAD_NICK);
    }
    if (!irc_is_alpha(nick[0]) && !irc_is_nick_special(nick[0])) {
        return irc_set_err(IRC_ERR_BAD_NICK);
    }
    for (i = 1u; i < nick_len; i++) {
        BYTE c = nick[i];
        if (!irc_is_alnum(c) && !irc_is_nick_special(c) && c != (BYTE)'-') {
            return irc_set_err(IRC_ERR_BAD_NICK);
        }
    }
    return irc_set_err(IRC_OK);
}

WASM_EXPORT LONG irc_validate_channel(const BYTE *chan, DWORD chan_len) {
    DWORD i;
    if (chan == NULL || chan_len < 2u || chan_len > IRC_MAX_CHAN_LEN) {
        return irc_set_err(IRC_ERR_BAD_CHANNEL);
    }
    if (chan[0] != (BYTE)'#' && chan[0] != (BYTE)'&' &&
        chan[0] != (BYTE)'+' && chan[0] != (BYTE)'!') {
        return irc_set_err(IRC_ERR_BAD_CHANNEL);
    }
    for (i = 1u; i < chan_len; i++) {
        BYTE c = chan[i];
        if (c == 0x00u || c == 0x07u || c == 0x0Du || c == 0x0Au ||
            c == (BYTE)' ' || c == (BYTE)',') {
            return irc_set_err(IRC_ERR_BAD_CHANNEL);
        }
    }
    return irc_set_err(IRC_OK);
}

WASM_EXPORT LONG irc_format_numeric(DWORD code, BYTE *dst, DWORD dst_cap) {
    if (code > 999u) {
        return irc_set_err(IRC_ERR_BAD_COMMAND);
    }
    if (dst == NULL || dst_cap < 3u) {
        return irc_set_err(IRC_ERR_BUFFER_SMALL);
    }
    dst[0] = (BYTE)((BYTE)'0' + (BYTE)((code / 100u) % 10u));
    dst[1] = (BYTE)((BYTE)'0' + (BYTE)((code / 10u) % 10u));
    dst[2] = (BYTE)((BYTE)'0' + (BYTE)(code % 10u));
    if (dst_cap > 3u) {
        dst[3] = 0u;
    }
    g_last_error = IRC_OK;
    return 3;
}

/* ---- Exported IRCv3 tag escaping / unescaping ---- */

WASM_EXPORT LONG irc_tag_escape(const BYTE *src, DWORD src_len,
                                BYTE *dst, DWORD dst_cap) {
    LONG rc = irc_tag_escape_internal(src, src_len, dst, dst_cap);
    if (rc < 0) {
        return irc_set_err(rc);
    }
    g_last_error = IRC_OK;
    return rc;
}

WASM_EXPORT LONG irc_tag_unescape(const BYTE *src, DWORD src_len,
                                  BYTE *dst, DWORD dst_cap) {
    LONG rc = irc_tag_unescape_internal(src, src_len, dst, dst_cap);
    if (rc < 0) {
        return irc_set_err(rc);
    }
    g_last_error = IRC_OK;
    return rc;
}

/* ---- Exported standalone prefix splitter ---- */

WASM_EXPORT LONG irc_parse_prefix(
    const BYTE *prefix, DWORD prefix_len,
    DWORD *out_nick_off, DWORD *out_nick_len,
    DWORD *out_user_off, DWORD *out_user_len,
    DWORD *out_host_off, DWORD *out_host_len,
    DWORD *out_is_server) {

    DWORD no = 0u, nl = 0u, uo = 0u, ul = 0u, ho = 0u, hl = 0u, is_srv = 0u;
    LONG rc = irc_split_prefix_internal(prefix, prefix_len,
                                        &no, &nl, &uo, &ul, &ho, &hl, &is_srv);
    if (rc != IRC_OK) {
        return irc_set_err(rc);
    }
    if (out_nick_off != NULL) *out_nick_off = no;
    if (out_nick_len != NULL) *out_nick_len = nl;
    if (out_user_off != NULL) *out_user_off = uo;
    if (out_user_len != NULL) *out_user_len = ul;
    if (out_host_off != NULL) *out_host_off = ho;
    if (out_host_len != NULL) *out_host_len = hl;
    if (out_is_server != NULL) *out_is_server = is_srv;
    g_last_error = IRC_OK;
    return IRC_OK;
}

/* ---- Exported full RFC 2812 / IRCv3 message parser ---- */

WASM_EXPORT LONG irc_parse_message(const BYTE *msg, DWORD msg_len) {
    DWORD len = msg_len;
    DWORD has_crlf = 0u;
    DWORD pos = 0u;
    DWORD body_start = 0u;
    LONG rc;

    irc_zero((BYTE *)&g_parsed, (DWORD)sizeof(g_parsed));

    if (msg == NULL || msg_len == 0u) {
        return irc_set_err(IRC_ERR_EMPTY);
    }
    if (msg_len > IRC_MSG_BUF_SIZE) {
        return irc_set_err(IRC_ERR_TOO_LONG);
    }

    /* Strip one optional trailing CRLF; reject embedded NUL/CR/LF. */
    if (len >= 2u && msg[len - 2u] == 0x0Du && msg[len - 1u] == 0x0Au) {
        has_crlf = 1u;
        len -= 2u;
    }
    rc = irc_has_ctl(msg, len);
    if (rc != IRC_OK) {
        return irc_set_err(rc);
    }
    if (len == 0u) {
        return irc_set_err(IRC_ERR_EMPTY);
    }

    irc_copy(g_parsed.raw, msg, len);
    g_parsed.wire_len = msg_len;
    g_parsed.has_crlf = has_crlf;
    g_parsed.numeric_code = -1;

    /* Optional IRCv3 @tags section */
    if (g_parsed.raw[pos] == (BYTE)'@') {
        DWORD tag_start = pos + 1u;
        DWORD tag_end = tag_start;
        DWORD tpos;

        while (tag_end < len && g_parsed.raw[tag_end] != (BYTE)' ') {
            tag_end++;
        }
        if (tag_end == tag_start) {
            return irc_set_err(IRC_ERR_BAD_TAG_KEY);
        }
        if (tag_end >= len) {
            return irc_set_err(IRC_ERR_EMPTY);
        }
        if (tag_end + 1u > IRC_MAX_TAGS_WIRE_LEN) {
            return irc_set_err(IRC_ERR_TOO_LONG);
        }

        tpos = tag_start;
        while (tpos < tag_end) {
            DWORD seg_end = tpos;
            DWORD eq_pos = 0xFFFFFFFFu;
            DWORD key_len;
            DWORD client_only = 0u;
            IrcTagEntry *te;

            while (seg_end < tag_end && g_parsed.raw[seg_end] != (BYTE)';') {
                if (eq_pos == 0xFFFFFFFFu && g_parsed.raw[seg_end] == (BYTE)'=') {
                    eq_pos = seg_end;
                }
                seg_end++;
            }

            if (g_parsed.tag_count >= IRC_MAX_TAGS) {
                return irc_set_err(IRC_ERR_TOO_MANY_TAGS);
            }

            key_len = (eq_pos != 0xFFFFFFFFu) ? (eq_pos - tpos) : (seg_end - tpos);
            rc = irc_check_tag_key(g_parsed.raw + tpos, key_len, &client_only);
            if (rc != IRC_OK) {
                return irc_set_err(rc);
            }

            te = &g_parsed.tags[g_parsed.tag_count];
            te->key_off = tpos;
            te->key_len = key_len;
            te->is_client_only = client_only;

            if (eq_pos != 0xFFFFFFFFu) {
                DWORD voff = eq_pos + 1u;
                DWORD vlen = seg_end - voff;
                DWORD dec_cap = IRC_TAG_BUF_SIZE - g_parsed.tag_dec_used;
                LONG dec_len;

                te->has_value = 1u;
                te->raw_val_off = voff;
                te->raw_val_len = vlen;

                dec_len = irc_tag_unescape_internal(
                    g_parsed.raw + voff, vlen,
                    g_parsed.tag_dec_buf + g_parsed.tag_dec_used, dec_cap);
                if (dec_len < 0) {
                    return irc_set_err(dec_len);
                }
                te->dec_val_off = g_parsed.tag_dec_used;
                te->dec_val_len = (DWORD)dec_len;
                g_parsed.tag_dec_used += (DWORD)dec_len;
            } else {
                te->has_value = 0u;
                te->raw_val_off = 0u;
                te->raw_val_len = 0u;
                te->dec_val_off = 0u;
                te->dec_val_len = 0u;
            }

            g_parsed.tag_count++;
            tpos = (seg_end < tag_end) ? (seg_end + 1u) : tag_end;
        }

        pos = tag_end;
        while (pos < len && g_parsed.raw[pos] == (BYTE)' ') {
            pos++;
        }
        if (pos >= len) {
            return irc_set_err(IRC_ERR_EMPTY);
        }
    }

    body_start = pos;
    if (len - body_start > IRC_MAX_BODY_NO_CRLF) {
        return irc_set_err(IRC_ERR_TOO_LONG);
    }
    g_parsed.body_len = len - body_start;

    /* Optional :prefix */
    if (g_parsed.raw[pos] == (BYTE)':') {
        DWORD p_start = pos + 1u;
        DWORD p_end = p_start;
        DWORD no = 0u, nl = 0u, uo = 0u, ul = 0u, ho = 0u, hl = 0u, is_srv = 0u;

        while (p_end < len && g_parsed.raw[p_end] != (BYTE)' ') {
            p_end++;
        }
        if (p_end == p_start) {
            return irc_set_err(IRC_ERR_BAD_PREFIX);
        }
        rc = irc_split_prefix_internal(g_parsed.raw + p_start, p_end - p_start,
                                       &no, &nl, &uo, &ul, &ho, &hl, &is_srv);
        if (rc != IRC_OK) {
            return irc_set_err(rc);
        }
        g_parsed.has_prefix = 1u;
        g_parsed.prefix_off = p_start;
        g_parsed.prefix_len = p_end - p_start;
        g_parsed.nick_off = p_start + no;
        g_parsed.nick_len = nl;
        g_parsed.user_off = p_start + uo;
        g_parsed.user_len = ul;
        g_parsed.host_off = p_start + ho;
        g_parsed.host_len = hl;
        g_parsed.is_server_prefix = is_srv;

        pos = p_end;
        while (pos < len && g_parsed.raw[pos] == (BYTE)' ') {
            pos++;
        }
        if (pos >= len) {
            return irc_set_err(IRC_ERR_BAD_COMMAND);
        }
    }

    /* Required command */
    {
        DWORD c_start = pos;
        DWORD c_end = c_start;
        LONG numeric = -1;

        while (c_end < len && g_parsed.raw[c_end] != (BYTE)' ') {
            c_end++;
        }
        rc = irc_check_command(g_parsed.raw + c_start, c_end - c_start, &numeric);
        if (rc != IRC_OK) {
            return irc_set_err(rc);
        }
        g_parsed.cmd_off = c_start;
        g_parsed.cmd_len = c_end - c_start;
        g_parsed.numeric_code = numeric;
        pos = c_end;
    }

    /* Up to 15 parameters, optional trailing :text */
    while (pos < len) {
        while (pos < len && g_parsed.raw[pos] == (BYTE)' ') {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        if (g_parsed.param_count >= IRC_MAX_PARAMS) {
            return irc_set_err(IRC_ERR_TOO_MANY_PARAMS);
        }
        if (g_parsed.raw[pos] == (BYTE)':') {
            DWORD t_start = pos + 1u;
            g_parsed.params[g_parsed.param_count].off = t_start;
            g_parsed.params[g_parsed.param_count].len = len - t_start;
            g_parsed.params[g_parsed.param_count].is_trailing = 1u;
            g_parsed.param_count++;
            break;
        } else {
            DWORD p_start = pos;
            DWORD p_end = p_start;
            while (p_end < len && g_parsed.raw[p_end] != (BYTE)' ') {
                p_end++;
            }
            g_parsed.params[g_parsed.param_count].off = p_start;
            g_parsed.params[g_parsed.param_count].len = p_end - p_start;
            g_parsed.params[g_parsed.param_count].is_trailing = 0u;
            g_parsed.param_count++;
            pos = p_end;
        }
    }

    g_parsed.valid = 1u;
    g_last_error = IRC_OK;
    return IRC_OK;
}

/* ---- Exported parsed message accessors ---- */

WASM_EXPORT DWORD irc_parsed_tag_count(void) {
    return g_parsed.valid ? g_parsed.tag_count : 0u;
}

WASM_EXPORT DWORD irc_parsed_tag_is_client_only(DWORD idx) {
    if (!g_parsed.valid || idx >= g_parsed.tag_count) {
        return 0u;
    }
    return g_parsed.tags[idx].is_client_only;
}

WASM_EXPORT LONG irc_parsed_get_tag_key(DWORD idx, BYTE *dst, DWORD cap) {
    if (!g_parsed.valid || idx >= g_parsed.tag_count) {
        return irc_set_err(IRC_ERR_INDEX);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.tags[idx].key_off,
                        g_parsed.tags[idx].key_len);
}

WASM_EXPORT LONG irc_parsed_get_tag_value(DWORD idx, BYTE *dst, DWORD cap) {
    if (!g_parsed.valid || idx >= g_parsed.tag_count) {
        return irc_set_err(IRC_ERR_INDEX);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.tag_dec_buf + g_parsed.tags[idx].dec_val_off,
                        g_parsed.tags[idx].dec_val_len);
}

WASM_EXPORT LONG irc_parsed_get_tag_raw_value(DWORD idx, BYTE *dst, DWORD cap) {
    if (!g_parsed.valid || idx >= g_parsed.tag_count) {
        return irc_set_err(IRC_ERR_INDEX);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.tags[idx].raw_val_off,
                        g_parsed.tags[idx].raw_val_len);
}

WASM_EXPORT DWORD irc_parsed_has_tag(const BYTE *key, DWORD key_len) {
    DWORD i;
    if (!g_parsed.valid || key == NULL || key_len == 0u) {
        return 0u;
    }
    for (i = 0u; i < g_parsed.tag_count; i++) {
        if (irc_eq_bytes(g_parsed.raw + g_parsed.tags[i].key_off,
                         g_parsed.tags[i].key_len,
                         key, key_len)) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT LONG irc_parsed_find_tag(const BYTE *key, DWORD key_len,
                                     BYTE *dst, DWORD cap) {
    DWORD i;
    if (!g_parsed.valid || key == NULL || key_len == 0u) {
        return irc_set_err(IRC_ERR_NOT_FOUND);
    }
    for (i = 0u; i < g_parsed.tag_count; i++) {
        if (irc_eq_bytes(g_parsed.raw + g_parsed.tags[i].key_off,
                         g_parsed.tags[i].key_len,
                         key, key_len)) {
            return irc_copy_out(dst, cap,
                                g_parsed.tag_dec_buf + g_parsed.tags[i].dec_val_off,
                                g_parsed.tags[i].dec_val_len);
        }
    }
    return irc_set_err(IRC_ERR_NOT_FOUND);
}

WASM_EXPORT DWORD irc_parsed_has_prefix(void) {
    return g_parsed.valid ? g_parsed.has_prefix : 0u;
}

WASM_EXPORT DWORD irc_parsed_is_server_prefix(void) {
    return g_parsed.valid ? g_parsed.is_server_prefix : 0u;
}

WASM_EXPORT LONG irc_parsed_get_prefix(BYTE *dst, DWORD cap) {
    if (!g_parsed.valid || !g_parsed.has_prefix) {
        return irc_set_err(IRC_ERR_NOT_FOUND);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.prefix_off,
                        g_parsed.prefix_len);
}

WASM_EXPORT LONG irc_parsed_get_nick(BYTE *dst, DWORD cap) {
    if (!g_parsed.valid || !g_parsed.has_prefix || g_parsed.nick_len == 0u) {
        return irc_set_err(IRC_ERR_NOT_FOUND);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.nick_off,
                        g_parsed.nick_len);
}

WASM_EXPORT LONG irc_parsed_get_user(BYTE *dst, DWORD cap) {
    if (!g_parsed.valid || !g_parsed.has_prefix || g_parsed.user_len == 0u) {
        return irc_set_err(IRC_ERR_NOT_FOUND);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.user_off,
                        g_parsed.user_len);
}

WASM_EXPORT LONG irc_parsed_get_host(BYTE *dst, DWORD cap) {
    if (!g_parsed.valid || !g_parsed.has_prefix || g_parsed.host_len == 0u) {
        return irc_set_err(IRC_ERR_NOT_FOUND);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.host_off,
                        g_parsed.host_len);
}

WASM_EXPORT LONG irc_parsed_get_command(BYTE *dst, DWORD cap) {
    if (!g_parsed.valid) {
        return irc_set_err(IRC_ERR_INVALID);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.cmd_off,
                        g_parsed.cmd_len);
}

WASM_EXPORT LONG irc_parsed_get_numeric(void) {
    if (!g_parsed.valid) {
        return -1;
    }
    return g_parsed.numeric_code;
}

WASM_EXPORT DWORD irc_parsed_param_count(void) {
    return g_parsed.valid ? g_parsed.param_count : 0u;
}

WASM_EXPORT DWORD irc_parsed_param_is_trailing(DWORD idx) {
    if (!g_parsed.valid || idx >= g_parsed.param_count) {
        return 0u;
    }
    return g_parsed.params[idx].is_trailing;
}

WASM_EXPORT LONG irc_parsed_get_param(DWORD idx, BYTE *dst, DWORD cap) {
    if (!g_parsed.valid || idx >= g_parsed.param_count) {
        return irc_set_err(IRC_ERR_INDEX);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.params[idx].off,
                        g_parsed.params[idx].len);
}

WASM_EXPORT LONG irc_parsed_get_trailing(BYTE *dst, DWORD cap) {
    DWORD last;
    if (!g_parsed.valid || g_parsed.param_count == 0u) {
        return irc_set_err(IRC_ERR_NOT_FOUND);
    }
    last = g_parsed.param_count - 1u;
    if (!g_parsed.params[last].is_trailing) {
        return irc_set_err(IRC_ERR_NOT_FOUND);
    }
    return irc_copy_out(dst, cap,
                        g_parsed.raw + g_parsed.params[last].off,
                        g_parsed.params[last].len);
}

WASM_EXPORT DWORD irc_parsed_get_body_len(void) {
    return g_parsed.valid ? g_parsed.body_len : 0u;
}

WASM_EXPORT DWORD irc_parsed_get_wire_len(void) {
    return g_parsed.valid ? g_parsed.wire_len : 0u;
}

/* ---- Exported message builder ---- */

WASM_EXPORT void irc_build_reset(void) {
    irc_zero((BYTE *)&g_builder, (DWORD)sizeof(g_builder));
    g_last_error = IRC_OK;
}

WASM_EXPORT LONG irc_build_add_tag(const BYTE *key, DWORD key_len,
                                   const BYTE *val, DWORD val_len) {
    DWORD client_only = 0u;
    LONG rc;
    IrcBuildTag *bt;

    if (g_builder.tag_count >= IRC_MAX_TAGS) {
        return irc_set_err(IRC_ERR_TOO_MANY_TAGS);
    }
    rc = irc_check_tag_key(key, key_len, &client_only);
    if (rc != IRC_OK) {
        return irc_set_err(rc);
    }
    if (g_builder.tag_keys_used + key_len > (DWORD)sizeof(g_builder.tag_keys)) {
        return irc_set_err(IRC_ERR_BUFFER_SMALL);
    }

    bt = &g_builder.tags[g_builder.tag_count];
    bt->key_off = g_builder.tag_keys_used;
    bt->key_len = key_len;
    irc_copy(g_builder.tag_keys + g_builder.tag_keys_used, key, key_len);
    g_builder.tag_keys_used += key_len;

    if (val != NULL && val_len > 0u) {
        DWORD vcap = IRC_TAG_BUF_SIZE - g_builder.tag_vals_used;
        LONG esc_len = irc_tag_escape_internal(
            val, val_len,
            g_builder.tag_vals + g_builder.tag_vals_used, vcap);
        if (esc_len < 0) {
            return irc_set_err(esc_len);
        }
        bt->has_value = 1u;
        bt->val_off = g_builder.tag_vals_used;
        bt->val_len = (DWORD)esc_len;
        g_builder.tag_vals_used += (DWORD)esc_len;
    } else {
        bt->has_value = 0u;
        bt->val_off = 0u;
        bt->val_len = 0u;
    }

    g_builder.tag_count++;
    g_last_error = IRC_OK;
    return IRC_OK;
}

WASM_EXPORT LONG irc_build_set_prefix(const BYTE *prefix, DWORD prefix_len) {
    DWORD no = 0u, nl = 0u, uo = 0u, ul = 0u, ho = 0u, hl = 0u, is_srv = 0u;
    DWORD start = 0u;
    DWORD len = prefix_len;
    LONG rc;

    if (prefix == NULL || len == 0u) {
        return irc_set_err(IRC_ERR_BAD_PREFIX);
    }
    if (prefix[0] == (BYTE)':') {
        start = 1u;
        len--;
    }
    rc = irc_split_prefix_internal(prefix + start, len,
                                   &no, &nl, &uo, &ul, &ho, &hl, &is_srv);
    if (rc != IRC_OK) {
        return irc_set_err(rc);
    }
    if (len > IRC_MAX_PREFIX_LEN) {
        return irc_set_err(IRC_ERR_TOO_LONG);
    }
    irc_copy(g_builder.prefix, prefix + start, len);
    g_builder.prefix_len = len;
    g_builder.has_prefix = 1u;
    g_last_error = IRC_OK;
    return IRC_OK;
}

WASM_EXPORT LONG irc_build_set_prefix_parts(
    const BYTE *nick, DWORD nick_len,
    const BYTE *user, DWORD user_len,
    const BYTE *host, DWORD host_len) {

    DWORD total = 0u;
    BYTE tmp[IRC_MAX_PREFIX_LEN];
    DWORD no = 0u, nl = 0u, uo = 0u, ul = 0u, ho = 0u, hl = 0u, is_srv = 0u;
    LONG rc;

    if (nick == NULL || nick_len == 0u) {
        return irc_set_err(IRC_ERR_BAD_PREFIX);
    }
    if (total + nick_len > IRC_MAX_PREFIX_LEN) {
        return irc_set_err(IRC_ERR_TOO_LONG);
    }
    irc_copy(tmp + total, nick, nick_len);
    total += nick_len;

    if (user != NULL && user_len > 0u) {
        if (total + 1u + user_len > IRC_MAX_PREFIX_LEN) {
            return irc_set_err(IRC_ERR_TOO_LONG);
        }
        tmp[total++] = (BYTE)'!';
        irc_copy(tmp + total, user, user_len);
        total += user_len;
    }

    if (host != NULL && host_len > 0u) {
        if (total + 1u + host_len > IRC_MAX_PREFIX_LEN) {
            return irc_set_err(IRC_ERR_TOO_LONG);
        }
        tmp[total++] = (BYTE)'@';
        irc_copy(tmp + total, host, host_len);
        total += host_len;
    }

    rc = irc_split_prefix_internal(tmp, total,
                                   &no, &nl, &uo, &ul, &ho, &hl, &is_srv);
    if (rc != IRC_OK) {
        return irc_set_err(rc);
    }
    irc_copy(g_builder.prefix, tmp, total);
    g_builder.prefix_len = total;
    g_builder.has_prefix = 1u;
    g_last_error = IRC_OK;
    return IRC_OK;
}

WASM_EXPORT LONG irc_build_set_command(const BYTE *cmd, DWORD cmd_len) {
    LONG num = -1;
    LONG rc = irc_check_command(cmd, cmd_len, &num);
    if (rc != IRC_OK) {
        return irc_set_err(rc);
    }
    irc_copy(g_builder.cmd, cmd, cmd_len);
    g_builder.cmd_len = cmd_len;
    g_builder.has_cmd = 1u;
    g_last_error = IRC_OK;
    return IRC_OK;
}

WASM_EXPORT LONG irc_build_add_param(const BYTE *param, DWORD param_len,
                                     DWORD force_trailing) {
    DWORD i;
    DWORD is_trailing = force_trailing ? 1u : 0u;
    IrcBuildParam *bp;

    if (g_builder.param_count >= IRC_MAX_PARAMS) {
        return irc_set_err(IRC_ERR_TOO_MANY_PARAMS);
    }
    if (param_len > 0u && param == NULL) {
        return irc_set_err(IRC_ERR_INVALID);
    }
    /* Previous param cannot have been trailing. */
    if (g_builder.param_count > 0u &&
        g_builder.params[g_builder.param_count - 1u].force_trailing) {
        return irc_set_err(IRC_ERR_BAD_PARAM);
    }
    if (irc_has_ctl(param, param_len) != IRC_OK) {
        return irc_set_err(IRC_ERR_INJECTION);
    }
    if (param_len == 0u || param[0] == (BYTE)':') {
        is_trailing = 1u;
    } else {
        for (i = 0u; i < param_len; i++) {
            if (param[i] == (BYTE)' ') {
                is_trailing = 1u;
                break;
            }
        }
    }
    if (g_builder.param_buf_used + param_len > IRC_OUT_BUF_SIZE) {
        return irc_set_err(IRC_ERR_BUFFER_SMALL);
    }

    bp = &g_builder.params[g_builder.param_count];
    bp->off = g_builder.param_buf_used;
    bp->len = param_len;
    bp->force_trailing = is_trailing;
    if (param_len > 0u) {
        irc_copy(g_builder.param_buf + g_builder.param_buf_used, param, param_len);
        g_builder.param_buf_used += param_len;
    }
    g_builder.param_count++;
    g_last_error = IRC_OK;
    return IRC_OK;
}

WASM_EXPORT LONG irc_build_format_tags(BYTE *dst, DWORD dst_cap) {
    DWORD i;
    DWORD out = 0u;

    if (g_builder.tag_count == 0u) {
        if (dst != NULL && dst_cap > 0u) {
            dst[0] = 0u;
        }
        g_last_error = IRC_OK;
        return 0;
    }
    if (dst == NULL || dst_cap < 2u) {
        return irc_set_err(IRC_ERR_BUFFER_SMALL);
    }
    dst[out++] = (BYTE)'@';
    for (i = 0u; i < g_builder.tag_count; i++) {
        IrcBuildTag *bt = &g_builder.tags[i];
        if (i > 0u) {
            if (out + 1u > dst_cap) return irc_set_err(IRC_ERR_BUFFER_SMALL);
            dst[out++] = (BYTE)';';
        }
        if (out + bt->key_len > dst_cap) return irc_set_err(IRC_ERR_BUFFER_SMALL);
        irc_copy(dst + out, g_builder.tag_keys + bt->key_off, bt->key_len);
        out += bt->key_len;
        if (bt->has_value) {
            if (out + 1u + bt->val_len > dst_cap) return irc_set_err(IRC_ERR_BUFFER_SMALL);
            dst[out++] = (BYTE)'=';
            irc_copy(dst + out, g_builder.tag_vals + bt->val_off, bt->val_len);
            out += bt->val_len;
        }
    }
    if (out + 1u > IRC_MAX_TAGS_WIRE_LEN) {
        return irc_set_err(IRC_ERR_TOO_LONG);
    }
    if (out < dst_cap) {
        dst[out] = 0u;
    }
    g_last_error = IRC_OK;
    return (LONG)out;
}

WASM_EXPORT LONG irc_build_finalize(BYTE *dst, DWORD dst_cap, DWORD add_crlf) {
    DWORD out = 0u;
    DWORD body_start = 0u;
    DWORD body_len;
    DWORD i;

    if (!g_builder.has_cmd) {
        return irc_set_err(IRC_ERR_BAD_COMMAND);
    }
    if (dst == NULL) {
        return irc_set_err(IRC_ERR_INVALID);
    }

    if (g_builder.tag_count > 0u) {
        LONG tlen = irc_build_format_tags(dst, dst_cap);
        if (tlen < 0) {
            return tlen;
        }
        out = (DWORD)tlen;
        if (out + 1u > dst_cap) return irc_set_err(IRC_ERR_BUFFER_SMALL);
        dst[out++] = (BYTE)' ';
        if (out > IRC_MAX_TAGS_WIRE_LEN) return irc_set_err(IRC_ERR_TOO_LONG);
    }

    body_start = out;

    if (g_builder.has_prefix) {
        if (out + 2u + g_builder.prefix_len > dst_cap) {
            return irc_set_err(IRC_ERR_BUFFER_SMALL);
        }
        dst[out++] = (BYTE)':';
        irc_copy(dst + out, g_builder.prefix, g_builder.prefix_len);
        out += g_builder.prefix_len;
        dst[out++] = (BYTE)' ';
    }

    if (out + g_builder.cmd_len > dst_cap) {
        return irc_set_err(IRC_ERR_BUFFER_SMALL);
    }
    irc_copy(dst + out, g_builder.cmd, g_builder.cmd_len);
    out += g_builder.cmd_len;

    for (i = 0u; i < g_builder.param_count; i++) {
        IrcBuildParam *bp = &g_builder.params[i];
        DWORD is_last = (i + 1u == g_builder.param_count) ? 1u : 0u;
        if (bp->force_trailing) {
            if (!is_last) {
                return irc_set_err(IRC_ERR_BAD_PARAM);
            }
            if (out + 2u + bp->len > dst_cap) {
                return irc_set_err(IRC_ERR_BUFFER_SMALL);
            }
            dst[out++] = (BYTE)' ';
            dst[out++] = (BYTE)':';
            if (bp->len > 0u) {
                irc_copy(dst + out, g_builder.param_buf + bp->off, bp->len);
                out += bp->len;
            }
        } else {
            if (out + 1u + bp->len > dst_cap) {
                return irc_set_err(IRC_ERR_BUFFER_SMALL);
            }
            dst[out++] = (BYTE)' ';
            irc_copy(dst + out, g_builder.param_buf + bp->off, bp->len);
            out += bp->len;
        }
    }

    body_len = out - body_start;
    if (body_len > IRC_MAX_BODY_NO_CRLF) {
        return irc_set_err(IRC_ERR_TOO_LONG);
    }

    if (add_crlf) {
        if (out + 2u > dst_cap) {
            return irc_set_err(IRC_ERR_BUFFER_SMALL);
        }
        dst[out++] = 0x0Du;
        dst[out++] = 0x0Au;
    }

    if (out < dst_cap) {
        dst[out] = 0u;
    }
    g_last_error = IRC_OK;
    return (LONG)out;
}

/* ---- Exported convenience builders ---- */

WASM_EXPORT LONG irc_build_privmsg(const BYTE *target, DWORD target_len,
                                   const BYTE *text, DWORD text_len,
                                   BYTE *dst, DWORD dst_cap) {
    static const BYTE k_privmsg[7] = {
        (BYTE)'P', (BYTE)'R', (BYTE)'I', (BYTE)'V',
        (BYTE)'M', (BYTE)'S', (BYTE)'G'
    };
    LONG rc;

    if (target == NULL || target_len == 0u) {
        return irc_set_err(IRC_ERR_BAD_PARAM);
    }
    irc_build_reset();
    rc = irc_build_set_command(k_privmsg, 7u);
    if (rc != IRC_OK) return rc;
    rc = irc_build_add_param(target, target_len, 0u);
    if (rc != IRC_OK) return rc;
    rc = irc_build_add_param(text, text_len, 1u);
    if (rc != IRC_OK) return rc;
    return irc_build_finalize(dst, dst_cap, 1u);
}

WASM_EXPORT LONG irc_build_join(const BYTE *chan, DWORD chan_len,
                                const BYTE *key, DWORD key_len,
                                BYTE *dst, DWORD dst_cap) {
    static const BYTE k_join[4] = {
        (BYTE)'J', (BYTE)'O', (BYTE)'I', (BYTE)'N'
    };
    LONG rc;

    rc = irc_validate_channel(chan, chan_len);
    if (rc != IRC_OK) return rc;
    irc_build_reset();
    rc = irc_build_set_command(k_join, 4u);
    if (rc != IRC_OK) return rc;
    rc = irc_build_add_param(chan, chan_len, 0u);
    if (rc != IRC_OK) return rc;
    if (key != NULL && key_len > 0u) {
        rc = irc_build_add_param(key, key_len, 0u);
        if (rc != IRC_OK) return rc;
    }
    return irc_build_finalize(dst, dst_cap, 1u);
}

WASM_EXPORT LONG irc_build_nick(const BYTE *nick, DWORD nick_len,
                                BYTE *dst, DWORD dst_cap) {
    static const BYTE k_nick[4] = {
        (BYTE)'N', (BYTE)'I', (BYTE)'C', (BYTE)'K'
    };
    LONG rc;

    rc = irc_validate_nick(nick, nick_len);
    if (rc != IRC_OK) return rc;
    irc_build_reset();
    rc = irc_build_set_command(k_nick, 4u);
    if (rc != IRC_OK) return rc;
    rc = irc_build_add_param(nick, nick_len, 0u);
    if (rc != IRC_OK) return rc;
    return irc_build_finalize(dst, dst_cap, 1u);
}

WASM_EXPORT LONG irc_build_pong(const BYTE *token, DWORD token_len,
                                BYTE *dst, DWORD dst_cap) {
    static const BYTE k_pong[4] = {
        (BYTE)'P', (BYTE)'O', (BYTE)'N', (BYTE)'G'
    };
    LONG rc;

    irc_build_reset();
    rc = irc_build_set_command(k_pong, 4u);
    if (rc != IRC_OK) return rc;
    rc = irc_build_add_param(token, token_len, 1u);
    if (rc != IRC_OK) return rc;
    return irc_build_finalize(dst, dst_cap, 1u);
}
