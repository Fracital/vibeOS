/*
 * Standalone freestanding C -> WASM port of Windows NT 5.1 regedt32.exe
 * launcher/compatibility stub helpers.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedt32/regedt32.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedt32/regedt32.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedt32/regedt32.def
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedt32/regedt32.rcv
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/regedt32/sources
 */

#include <stdint.h>

#ifdef __wasm__
#define REGEDT32_EXPORT __attribute__((used, visibility("default")))
#else
#define REGEDT32_EXPORT
#endif

/* Constants from regedt32.c, regedt32.def, regedt32.rcv, and Win32 headers */
#define REGEDT32_STARTF_USESHOWWINDOW 0x00000001u
#define REGEDT32_SW_SHOWDEFAULT       10u
#define REGEDT32_HWND_DESKTOP         0u
#define REGEDT32_EXIT_PROCESS_CODE    0u

#define REGEDT32_DEF_HEAPSIZE         0u     /* HEAPSIZE 0 in regedt32.def */
#define REGEDT32_DEF_STACKSIZE        2000u  /* STACKSIZE 2000 in regedt32.def */
#define REGEDT32_VER_FILETYPE_APP     1u     /* VFT_APP in regedt32.rcv */
#define REGEDT32_VER_FILESUBTYPE_UNK  0u     /* VFT_UNKNOWN in regedt32.rcv */

/* ShellExecute error return codes (<= 32 indicates failure in shellapi.h) */
#define REGEDT32_SE_ERR_OOM_LEGACY    0u
#define REGEDT32_SE_ERR_FNF           2u
#define REGEDT32_SE_ERR_PNF           3u
#define REGEDT32_SE_ERR_ACCESSDENIED  5u
#define REGEDT32_SE_ERR_OOM           8u
#define REGEDT32_ERROR_BAD_FORMAT     11u
#define REGEDT32_SE_ERR_SHARE         26u
#define REGEDT32_SE_ERR_ASSOCINCOMP   27u
#define REGEDT32_SE_ERR_DDETIMEOUT    28u
#define REGEDT32_SE_ERR_DDEFAIL       29u
#define REGEDT32_SE_ERR_DDEBUSY       30u
#define REGEDT32_SE_ERR_NOASSOC       31u
#define REGEDT32_SE_ERR_DLLNOTFOUND   32u

/* Normalized ShellExecute status classes */
#define REGEDT32_SHEX_OK              0u
#define REGEDT32_SHEX_NOT_FOUND       1u
#define REGEDT32_SHEX_ACCESS_DENIED   2u
#define REGEDT32_SHEX_OUT_OF_MEMORY   3u
#define REGEDT32_SHEX_BAD_FORMAT      4u
#define REGEDT32_SHEX_ASSOC_ERROR     5u
#define REGEDT32_SHEX_DDE_ERROR       6u
#define REGEDT32_SHEX_SHARE_ERROR     7u
#define REGEDT32_SHEX_OTHER_ERROR     8u

/* Switch bitmask classification for regedt32/regedit command lines */
#define REGEDT32_SW_NONE              0u
#define REGEDT32_SW_V                 1u    /* /v or -v */
#define REGEDT32_SW_M                 2u    /* /m or -m */
#define REGEDT32_SW_S                 4u    /* /s or -s */
#define REGEDT32_SW_E                 8u    /* /e or -e */
#define REGEDT32_SW_L                 16u   /* /L:<path> */
#define REGEDT32_SW_R                 32u   /* /R:<path> */
#define REGEDT32_SW_HELP              64u   /* /?, -?, /h, -h */
#define REGEDT32_SW_UNKNOWN           128u  /* unrecognized /x or -x */
#define REGEDT32_SW_FILE_ARG          256u  /* non-switch positional argument */

/* Helper status codes */
#define REGEDT32_STATUS_OK            0u
#define REGEDT32_STATUS_OVERFLOW      1u
#define REGEDT32_STATUS_INVALID_ARG   2u
#define REGEDT32_STATUS_UNTERM_QUOTE  3u

/* Static buffer capacities (kept off the 64 KiB wasm stack) */
#define REGEDT32_MAX_CMDLINE          1024u
#define REGEDT32_MAX_FWD              1056u
#define REGEDT32_TARGET_LEN           11u   /* strlen("regedit.exe") */

/* szFile[] from base/fs/utils/regedt32/regedt32.c */
static const uint8_t g_sz_file[REGEDT32_TARGET_LEN + 1u] = {
    'r', 'e', 'g', 'e', 'd', 'i', 't', '.', 'e', 'x', 'e', 0u
};

/* VER_INTERNALNAME_STR / VER_ORIGINALFILENAME_STR from regedt32.rcv */
static const uint8_t g_internal_name[13u] = {
    'r', 'e', 'g', 'e', 'd', 't', '3', '2', '.', 'e', 'x', 'e', 0u
};

/* Static working buffers in linear memory */
static uint8_t g_input_buf[REGEDT32_MAX_CMDLINE];
static uint8_t g_args_buf[REGEDT32_MAX_CMDLINE];
static uint8_t g_fwd_buf[REGEDT32_MAX_FWD];

/* Launcher state and statistics */
static uint32_t g_input_len = 0u;
static uint32_t g_prog_offset = 0u;
static uint32_t g_prog_len = 0u;
static uint32_t g_args_offset = 0u;
static uint32_t g_args_len = 0u;
static uint32_t g_fwd_len = 0u;
static uint32_t g_last_cmd_show = REGEDT32_SW_SHOWDEFAULT;
static uint32_t g_last_switch_mask = REGEDT32_SW_NONE;
static uint32_t g_last_arg_count = 0u;
static uint32_t g_last_quoted_args = 0u;
static uint32_t g_last_unterm_quote = 0u;
static uint32_t g_last_status = REGEDT32_STATUS_OK;
static uint32_t g_launch_count = 0u;
static uint32_t g_last_shellex_raw = 0u;
static uint32_t g_last_shellex_class = REGEDT32_SHEX_OK;
static uint32_t g_total_forwarded_bytes = 0u;
static uint32_t g_total_switches_seen = 0u;

/* Avoid libc memset/memcpy emissions in freestanding wasm32 */
static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint8_t ascii_lower(uint8_t ch) {
    if (ch >= (uint8_t)'A' && ch <= (uint8_t)'Z') {
        return (uint8_t)(ch + 32u);
    }
    return ch;
}

static uint32_t is_switch_prefix(uint8_t ch) {
    return (ch == (uint8_t)'/' || ch == (uint8_t)'-') ? 1u : 0u;
}

/* Classify a single token slice within g_input_buf[start .. start + len). */
static uint32_t classify_token_bytes(const uint8_t *buf, uint32_t len) {
    uint8_t c1;
    if (len == 0u) {
        return REGEDT32_SW_NONE;
    }
    if (buf[0u] == (uint8_t)'"') {
        return REGEDT32_SW_FILE_ARG;
    }
    if (!is_switch_prefix(buf[0u])) {
        return REGEDT32_SW_FILE_ARG;
    }
    if (len < 2u) {
        return REGEDT32_SW_UNKNOWN;
    }
    c1 = ascii_lower(buf[1u]);
    if (len == 2u) {
        if (c1 == (uint8_t)'v') {
            return REGEDT32_SW_V;
        }
        if (c1 == (uint8_t)'m') {
            return REGEDT32_SW_M;
        }
        if (c1 == (uint8_t)'s') {
            return REGEDT32_SW_S;
        }
        if (c1 == (uint8_t)'e') {
            return REGEDT32_SW_E;
        }
        if (c1 == (uint8_t)'?' || c1 == (uint8_t)'h') {
            return REGEDT32_SW_HELP;
        }
        return REGEDT32_SW_UNKNOWN;
    }
    if (buf[2u] == (uint8_t)':') {
        if (c1 == (uint8_t)'l') {
            return REGEDT32_SW_L;
        }
        if (c1 == (uint8_t)'r') {
            return REGEDT32_SW_R;
        }
    }
    return REGEDT32_SW_UNKNOWN;
}

/*
 * Reset all launcher buffers and runtime counters.
 */
REGEDT32_EXPORT uint32_t regedt32_reset(void) {
    zero_bytes(g_input_buf, REGEDT32_MAX_CMDLINE);
    zero_bytes(g_args_buf, REGEDT32_MAX_CMDLINE);
    zero_bytes(g_fwd_buf, REGEDT32_MAX_FWD);
    g_input_len = 0u;
    g_prog_offset = 0u;
    g_prog_len = 0u;
    g_args_offset = 0u;
    g_args_len = 0u;
    g_fwd_len = 0u;
    g_last_cmd_show = REGEDT32_SW_SHOWDEFAULT;
    g_last_switch_mask = REGEDT32_SW_NONE;
    g_last_arg_count = 0u;
    g_last_quoted_args = 0u;
    g_last_unterm_quote = 0u;
    g_last_status = REGEDT32_STATUS_OK;
    g_launch_count = 0u;
    g_last_shellex_raw = 0u;
    g_last_shellex_class = REGEDT32_SHEX_OK;
    g_total_forwarded_bytes = 0u;
    g_total_switches_seen = 0u;
    return REGEDT32_STATUS_OK;
}

/*
 * Buffer accessors so JS callers can read/write linear memory safely.
 */
REGEDT32_EXPORT uint32_t regedt32_input_ptr(void) {
    return (uint32_t)(uintptr_t)&g_input_buf[0u];
}

REGEDT32_EXPORT uint32_t regedt32_input_cap(void) {
    return REGEDT32_MAX_CMDLINE - 1u;
}

REGEDT32_EXPORT uint32_t regedt32_args_ptr(void) {
    return (uint32_t)(uintptr_t)&g_args_buf[0u];
}

REGEDT32_EXPORT uint32_t regedt32_fwd_ptr(void) {
    return (uint32_t)(uintptr_t)&g_fwd_buf[0u];
}

REGEDT32_EXPORT uint32_t regedt32_fwd_cap(void) {
    return REGEDT32_MAX_FWD - 1u;
}

REGEDT32_EXPORT uint32_t regedt32_target_ptr(void) {
    return (uint32_t)(uintptr_t)&g_sz_file[0u];
}

REGEDT32_EXPORT uint32_t regedt32_target_len(void) {
    return REGEDT32_TARGET_LEN;
}

REGEDT32_EXPORT uint32_t regedt32_internal_name_ptr(void) {
    return (uint32_t)(uintptr_t)&g_internal_name[0u];
}

/*
 * Static metadata constants from regedt32.def and regedt32.rcv.
 */
REGEDT32_EXPORT uint32_t regedt32_meta_heapsize(void) {
    return REGEDT32_DEF_HEAPSIZE;
}

REGEDT32_EXPORT uint32_t regedt32_meta_stacksize(void) {
    return REGEDT32_DEF_STACKSIZE;
}

REGEDT32_EXPORT uint32_t regedt32_meta_filetype(void) {
    return REGEDT32_VER_FILETYPE_APP;
}

REGEDT32_EXPORT uint32_t regedt32_meta_filesubtype(void) {
    return REGEDT32_VER_FILESUBTYPE_UNK;
}

/*
 * Byte-by-byte setter for g_input_buf (convenient for direct smoke testing).
 */
REGEDT32_EXPORT uint32_t regedt32_set_input_byte(uint32_t index, uint8_t value) {
    if (index >= (REGEDT32_MAX_CMDLINE - 1u)) {
        return REGEDT32_STATUS_OVERFLOW;
    }
    g_input_buf[index] = value;
    return REGEDT32_STATUS_OK;
}

REGEDT32_EXPORT uint32_t regedt32_get_fwd_byte(uint32_t index) {
    if (index >= REGEDT32_MAX_FWD) {
        return 0u;
    }
    return (uint32_t)g_fwd_buf[index];
}

/*
 * Exact STARTUPINFO -> nCmdShow computation from ModuleEntry in regedt32.c:
 *   si.dwFlags & STARTF_USESHOWWINDOW ? si.wShowWindow : SW_SHOWDEFAULT
 */
REGEDT32_EXPORT uint32_t regedt32_compute_cmd_show(uint32_t si_dw_flags, uint32_t si_w_show_window) {
    if ((si_dw_flags & REGEDT32_STARTF_USESHOWWINDOW) != 0u) {
        g_last_cmd_show = si_w_show_window & 0xFFFFu;
    } else {
        g_last_cmd_show = REGEDT32_SW_SHOWDEFAULT;
    }
    return g_last_cmd_show;
}

/*
 * Exact WinMain ExitProcess code from regedt32.c:
 *   ShellExecute(HWND_DESKTOP, NULL, szFile, lpCmdLine, NULL, nCmdShow);
 *   ExitProcess(0);
 *   return 0;
 */
REGEDT32_EXPORT uint32_t regedt32_winmain_exit_code(void) {
    return REGEDT32_EXIT_PROCESS_CODE;
}

REGEDT32_EXPORT uint32_t regedt32_winmain_hwnd(void) {
    return REGEDT32_HWND_DESKTOP;
}

/*
 * ShellExecute return-value check and mapping (shellapi.h: > 32 is success).
 */
REGEDT32_EXPORT uint32_t regedt32_shellexec_succeeded(uint32_t hinst_code) {
    return (hinst_code > 32u) ? 1u : 0u;
}

REGEDT32_EXPORT uint32_t regedt32_map_shellexec_result(uint32_t hinst_code) {
    uint32_t cls;
    if (hinst_code > 32u) {
        cls = REGEDT32_SHEX_OK;
    } else if (hinst_code == REGEDT32_SE_ERR_FNF ||
               hinst_code == REGEDT32_SE_ERR_PNF ||
               hinst_code == REGEDT32_SE_ERR_DLLNOTFOUND) {
        cls = REGEDT32_SHEX_NOT_FOUND;
    } else if (hinst_code == REGEDT32_SE_ERR_ACCESSDENIED) {
        cls = REGEDT32_SHEX_ACCESS_DENIED;
    } else if (hinst_code == REGEDT32_SE_ERR_OOM ||
               hinst_code == REGEDT32_SE_ERR_OOM_LEGACY) {
        cls = REGEDT32_SHEX_OUT_OF_MEMORY;
    } else if (hinst_code == REGEDT32_ERROR_BAD_FORMAT) {
        cls = REGEDT32_SHEX_BAD_FORMAT;
    } else if (hinst_code == REGEDT32_SE_ERR_SHARE) {
        cls = REGEDT32_SHEX_SHARE_ERROR;
    } else if (hinst_code == REGEDT32_SE_ERR_ASSOCINCOMP ||
               hinst_code == REGEDT32_SE_ERR_NOASSOC) {
        cls = REGEDT32_SHEX_ASSOC_ERROR;
    } else if (hinst_code == REGEDT32_SE_ERR_DDETIMEOUT ||
               hinst_code == REGEDT32_SE_ERR_DDEFAIL ||
               hinst_code == REGEDT32_SE_ERR_DDEBUSY) {
        cls = REGEDT32_SHEX_DDE_ERROR;
    } else {
        cls = REGEDT32_SHEX_OTHER_ERROR;
    }
    g_last_shellex_raw = hinst_code;
    g_last_shellex_class = cls;
    return cls;
}

/*
 * Classify a switch slice inside g_input_buf[offset .. offset + len).
 */
REGEDT32_EXPORT uint32_t regedt32_classify_switch(uint32_t offset, uint32_t len) {
    if (offset >= REGEDT32_MAX_CMDLINE || len > (REGEDT32_MAX_CMDLINE - offset)) {
        return REGEDT32_SW_UNKNOWN;
    }
    return classify_token_bytes(&g_input_buf[offset], len);
}

/*
 * Parse g_input_buf[0 .. cmd_len) using the exact argv[0] stripping logic
 * from ModuleEntry() in base/fs/utils/regedt32/regedt32.c, then build the
 * forwarded command line "regedit.exe[ <lpCmdLine>]" in g_fwd_buf and
 * classify all argument tokens.
 */
REGEDT32_EXPORT uint32_t regedt32_build_forward(
    uint32_t cmd_len,
    uint32_t si_dw_flags,
    uint32_t si_w_show_window
) {
    uint32_t i = 0u;
    uint32_t args_pos = 0u;
    uint32_t out_pos = 0u;
    uint32_t token_start = 0u;
    uint32_t token_len = 0u;
    uint32_t tok_cls = 0u;
    uint32_t in_quote = 0u;
    uint32_t saw_quote = 0u;
    uint32_t unterm = 0u;
    uint32_t switch_mask = REGEDT32_SW_NONE;
    uint32_t arg_count = 0u;
    uint32_t quoted_args = 0u;
    uint32_t switches_seen = 0u;

    if (cmd_len >= REGEDT32_MAX_CMDLINE) {
        g_last_status = REGEDT32_STATUS_OVERFLOW;
        return REGEDT32_STATUS_OVERFLOW;
    }

    g_input_buf[cmd_len] = 0u;
    g_input_len = cmd_len;
    g_last_cmd_show = regedt32_compute_cmd_show(si_dw_flags, si_w_show_window);

    /* ModuleEntry argv[0] skip: matches regedt32.c lines 13-37 */
    if (i < cmd_len && g_input_buf[i] == (uint8_t)'"') {
        g_prog_offset = i + 1u;
        i++;
        while (i < cmd_len && g_input_buf[i] != 0u && g_input_buf[i] != (uint8_t)'"') {
            i++;
        }
        g_prog_len = i - g_prog_offset;
        if (i < cmd_len && g_input_buf[i] == (uint8_t)'"') {
            i++;
        } else {
            unterm = 1u;
        }
    } else {
        g_prog_offset = i;
        while (i < cmd_len && g_input_buf[i] > (uint8_t)' ') {
            i++;
        }
        g_prog_len = i - g_prog_offset;
    }

    /* Skip whitespace preceding the second token (lpCmdLine) */
    while (i < cmd_len && g_input_buf[i] != 0u && g_input_buf[i] <= (uint8_t)' ') {
        i++;
    }

    g_args_offset = i;
    while (i < cmd_len && g_input_buf[i] != 0u) {
        g_args_buf[args_pos] = g_input_buf[i];
        args_pos++;
        i++;
    }
    g_args_buf[args_pos] = 0u;
    g_args_len = args_pos;

    /* Copy target executable "regedit.exe" into g_fwd_buf */
    for (i = 0u; i < REGEDT32_TARGET_LEN; i++) {
        g_fwd_buf[out_pos] = g_sz_file[i];
        out_pos++;
    }

    if (args_pos > 0u) {
        if (out_pos + 1u + args_pos >= REGEDT32_MAX_FWD) {
            g_last_status = REGEDT32_STATUS_OVERFLOW;
            return REGEDT32_STATUS_OVERFLOW;
        }
        g_fwd_buf[out_pos] = (uint8_t)' ';
        out_pos++;
        for (i = 0u; i < args_pos; i++) {
            g_fwd_buf[out_pos] = g_args_buf[i];
            out_pos++;
        }
    }
    g_fwd_buf[out_pos] = 0u;
    g_fwd_len = out_pos;

    /* Scan forwarded arguments for switches and quoted paths */
    i = 0u;
    while (i < args_pos) {
        while (i < args_pos && g_args_buf[i] <= (uint8_t)' ') {
            i++;
        }
        if (i >= args_pos) {
            break;
        }
        token_start = i;
        in_quote = 0u;
        saw_quote = 0u;
        while (i < args_pos) {
            uint8_t ch = g_args_buf[i];
            if (ch == (uint8_t)'"') {
                in_quote = in_quote ? 0u : 1u;
                saw_quote = 1u;
                i++;
                continue;
            }
            if (!in_quote && ch <= (uint8_t)' ') {
                break;
            }
            i++;
        }
        if (in_quote) {
            unterm = 1u;
        }
        token_len = i - token_start;
        arg_count++;
        if (saw_quote) {
            quoted_args++;
        }
        tok_cls = classify_token_bytes(&g_args_buf[token_start], token_len);
        switch_mask |= tok_cls;
        if (tok_cls != REGEDT32_SW_NONE && tok_cls != REGEDT32_SW_FILE_ARG) {
            switches_seen++;
        }
    }

    g_last_switch_mask = switch_mask;
    g_last_arg_count = arg_count;
    g_last_quoted_args = quoted_args;
    g_last_unterm_quote = unterm;
    g_launch_count++;
    g_total_forwarded_bytes += g_fwd_len;
    g_total_switches_seen += switches_seen;
    g_last_status = unterm ? REGEDT32_STATUS_UNTERM_QUOTE : REGEDT32_STATUS_OK;
    return g_last_status;
}

/*
 * State and statistics getters.
 */
REGEDT32_EXPORT uint32_t regedt32_get_input_len(void) {
    return g_input_len;
}

REGEDT32_EXPORT uint32_t regedt32_get_prog_offset(void) {
    return g_prog_offset;
}

REGEDT32_EXPORT uint32_t regedt32_get_prog_len(void) {
    return g_prog_len;
}

REGEDT32_EXPORT uint32_t regedt32_get_args_offset(void) {
    return g_args_offset;
}

REGEDT32_EXPORT uint32_t regedt32_get_args_len(void) {
    return g_args_len;
}

REGEDT32_EXPORT uint32_t regedt32_get_fwd_len(void) {
    return g_fwd_len;
}

REGEDT32_EXPORT uint32_t regedt32_get_cmd_show(void) {
    return g_last_cmd_show;
}

REGEDT32_EXPORT uint32_t regedt32_get_switch_mask(void) {
    return g_last_switch_mask;
}

REGEDT32_EXPORT uint32_t regedt32_get_arg_count(void) {
    return g_last_arg_count;
}

REGEDT32_EXPORT uint32_t regedt32_get_quoted_args(void) {
    return g_last_quoted_args;
}

REGEDT32_EXPORT uint32_t regedt32_get_unterm_quote(void) {
    return g_last_unterm_quote;
}

REGEDT32_EXPORT uint32_t regedt32_get_status(void) {
    return g_last_status;
}

REGEDT32_EXPORT uint32_t regedt32_get_launch_count(void) {
    return g_launch_count;
}

REGEDT32_EXPORT uint32_t regedt32_get_last_shellex_raw(void) {
    return g_last_shellex_raw;
}

REGEDT32_EXPORT uint32_t regedt32_get_last_shellex_class(void) {
    return g_last_shellex_class;
}

REGEDT32_EXPORT uint32_t regedt32_get_total_forwarded_bytes(void) {
    return g_total_forwarded_bytes;
}

REGEDT32_EXPORT uint32_t regedt32_get_total_switches_seen(void) {
    return g_total_switches_seen;
}
