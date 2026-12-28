/*
 * NT 5.1 (Windows XP SP1) WOW16 WFWNET (base/mvdm/wow16/wfwnet)
 * Core LFN <-> 8.3 short-filename validator & tilde alias generator,
 * UNC path & drive-letter redirection parser/validator, WNet error code
 * classifier & Win32->WN16 mapper, WNetGetCaps helper, and 26-slot drive
 * connection table ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/wfwnet/wfwnet.c:
 *       vLastCall, vLastError, wSpecVersion (0x0310), wDriverVersion (0x0300),
 *       WNetGetCaps switch, I_SetCapBits capability bitmasks, SetLastError.
 *   - base/mvdm/wow16/wfwnet/lfn.c:
 *       LFN* entry points (all return WN_NOT_SUPPORTED with
 *       vLastCall = LAST_CALL_IS_LOCAL in NT 5.1 WOW16).
 *   - base/mvdm/wow16/wfwnet/locals.h:
 *       LAST_CALL_IS_LOCAL (0), LAST_CALL_IS_LANMAN_DRV (1),
 *       LAST_CALL_IS_WIN32 (2), RESOURCETYPE_* (0/1/2/0xFFFFFFFF),
 *       WIN32_EXTENDED_ERROR (1208), WIN32_WN_CANCEL (1223),
 *       NERR_BASE (2100), NERR_UseNotFound (2250).
 *   - base/mvdm/wow16/wfwnet/to32.c:
 *       MapWNType16To32, MapWin32ErrorToWN16.
 *   - base/mvdm/wow16/wfwnet/bseerr.h:
 *       ERROR_ACCESS_DENIED (5), ERROR_NOT_ENOUGH_MEMORY (8),
 *       ERROR_INVALID_DRIVE (15), ERROR_GEN_FAILURE (31),
 *       ERROR_NOT_SUPPORTED (50), ERROR_BAD_NETPATH (53),
 *       ERROR_NETWORK_BUSY (54), ERROR_UNEXP_NET_ERR (59),
 *       ERROR_BAD_NET_NAME (67), ERROR_ALREADY_ASSIGNED (85),
 *       ERROR_INVALID_PASSWORD (86), ERROR_INVALID_PARAMETER (87),
 *       ERROR_DEVICE_IN_USE (99), ERROR_MORE_DATA (234).
 *   - base/mvdm/wow16/inc/winnet.h:
 *       WN_* 16-bit error codes and WNNC_* capability indices/bits.
 *   - public/sdk/inc/winnetwk.h, public/sdk/inc/winerror.h:
 *       WN_NO_NETWORK (ERROR_NO_NETWORK = 1222),
 *       WN_DEVICE_IN_USE (ERROR_DEVICE_IN_USE = 2404).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Last-call origin constants (locals.h) --- */
#define LAST_CALL_IS_LOCAL        0u
#define LAST_CALL_IS_LANMAN_DRV   1u
#define LAST_CALL_IS_WIN32        2u

/* --- Win16 WN_* error codes (winnet.h) --- */
#define WN_SUCCESS                0x0000u
#define WN_NOT_SUPPORTED          0x0001u
#define WN_NET_ERROR              0x0002u
#define WN_MORE_DATA              0x0003u
#define WN_BAD_POINTER            0x0004u
#define WN_BAD_VALUE              0x0005u
#define WN_BAD_PASSWORD           0x0006u
#define WN_ACCESS_DENIED          0x0007u
#define WN_FUNCTION_BUSY          0x0008u
#define WN_WINDOWS_ERROR          0x0009u
#define WN_BAD_USER               0x000Au
#define WN_OUT_OF_MEMORY          0x000Bu
#define WN_CANCEL                 0x000Cu
#define WN_CONTINUE               0x000Du
#define WN_NOT_CONNECTED          0x0030u
#define WN_OPEN_FILES             0x0031u
#define WN_BAD_NETNAME            0x0032u
#define WN_BAD_LOCALNAME          0x0033u
#define WN_ALREADY_CONNECTED      0x0034u
#define WN_DEVICE_ERROR           0x0035u
#define WN_CONNECTION_CLOSED      0x0036u
#define WN_BAD_JOBID              0x0040u
#define WN_JOB_NOT_FOUND          0x0041u
#define WN_JOB_NOT_HELD           0x0042u
#define WN_BAD_QUEUE              0x0043u
#define WN_BAD_FILE_HANDLE        0x0044u
#define WN_CANT_SET_COPIES        0x0045u
#define WN_ALREADY_LOCKED         0x0046u
#define WN_NO_ERROR               0x0050u

/* --- Win32 WN_* / ERROR_* codes (winerror.h, winnetwk.h, bseerr.h, locals.h) --- */
#define ERROR_ACCESS_DENIED       5u
#define ERROR_NOT_ENOUGH_MEMORY   8u
#define ERROR_INVALID_DRIVE       15u
#define ERROR_GEN_FAILURE         31u
#define ERROR_NOT_SUPPORTED       50u
#define ERROR_BAD_NETPATH         53u
#define ERROR_NETWORK_BUSY        54u
#define ERROR_UNEXP_NET_ERR       59u
#define ERROR_BAD_NET_NAME        67u
#define ERROR_ALREADY_ASSIGNED    85u
#define ERROR_INVALID_PASSWORD    86u
#define ERROR_INVALID_PARAMETER   87u
#define ERROR_MORE_DATA           234u
#define WIN32_EXTENDED_ERROR      1208u
#define WIN32_NO_NETWORK          1222u
#define WIN32_WN_CANCEL           1223u
#define NERR_BASE                 2100u
#define NERR_UseNotFound          (NERR_BASE + 150u)
#define WIN32_DEVICE_IN_USE       2404u

/* Alias names matching Win32 winnetwk.h */
#define WN_NO_NETWORK             WIN32_NO_NETWORK
#define WN_DEVICE_IN_USE          WIN32_DEVICE_IN_USE

/* --- Resource type constants (locals.h, winnet.h) --- */
#define WNTYPE_DRIVE              1u
#define WNTYPE_FILE               2u
#define WNTYPE_PRINTER            3u
#define WNTYPE_COMM               4u

#define RESOURCETYPE_ANY          0x00000000u
#define RESOURCETYPE_DISK         0x00000001u
#define RESOURCETYPE_PRINT        0x00000002u
#define RESOURCETYPE_ERROR        0xFFFFFFFFu

/* --- WNNC_* capability indices and bitmasks (winnet.h, wfwnet.c) --- */
#define WNNC_SPEC_VERSION         0x0001u
#define WNNC_NET_TYPE             0x0002u
#define WNNC_DRIVER_VERSION       0x0003u
#define WNNC_USER                 0x0004u
#define WNNC_CONNECTION           0x0006u
#define WNNC_PRINTING             0x0007u
#define WNNC_DIALOG               0x0008u
#define WNNC_ADMIN                0x0009u
#define WNNC_ERROR                0x000Au

#define WNNC_NET_MultiNet         0x8000u
#define WNNC_SUBNET_WinWorkgroups 0x0004u

#define WNNC_USR_GetUser          0x0001u

#define WNNC_CON_AddConnection    0x0001u
#define WNNC_CON_CancelConnection 0x0002u
#define WNNC_CON_GetConnections   0x0004u
#define WNNC_CON_AutoConnect      0x0008u
#define WNNC_CON_BrowseDialog     0x0010u
#define WNNC_CON_RestoreConnection 0x0020u

#define WNNC_DLG_DeviceMode       0x0001u
#define WNNC_DLG_BrowseDialog     0x0002u
#define WNNC_DLG_ConnectDialog    0x0004u
#define WNNC_DLG_DisconnectDialog 0x0008u
#define WNNC_DLG_ViewQueueDialog  0x0010u
#define WNNC_DLG_PropertyDialog   0x0020u
#define WNNC_DLG_ConnectionDialog 0x0040u
#define WNNC_DLG_PrinterConnectDialog 0x0080u
#define WNNC_DLG_SharesDialog     0x0100u
#define WNNC_DLG_ShareAsDialog    0x0200u

#define WNNC_ADM_GetDirectoryType 0x0001u
#define WNNC_ADM_DirectoryNotify  0x0002u
#define WNNC_ADM_LongNames        0x0004u
#define WNNC_ADM_SetDefaultDrive  0x0008u

#define WNNC_ERR_GetError         0x0001u
#define WNNC_ERR_GetErrorText     0x0002u

/* --- Error classification categories --- */
#define WFWNET_CAT_SUCCESS        0u
#define WFWNET_CAT_UNSUPPORTED    1u
#define WFWNET_CAT_NETWORK        2u
#define WFWNET_CAT_INVALID_ARG    3u
#define WFWNET_CAT_ACCESS         4u
#define WFWNET_CAT_RESOURCE       5u
#define WFWNET_CAT_CONN_STATE     6u
#define WFWNET_CAT_FLOW           7u
#define WFWNET_CAT_PRINT_JOB      8u
#define WFWNET_CAT_UNKNOWN        9u

/* --- Static limits (keep large buffers static; 64 KiB wasm32 stack) --- */
#define WFWNET_IO_BUF_SIZE        1024u
#define WFWNET_MAX_DRIVES         26u
#define WFWNET_MAX_PATH           260u
#define WFWNET_MAX_SERVER         63u
#define WFWNET_MAX_SHARE          80u
#define WFWNET_INVALID_IDX        0xFFFFFFFFu

/* --- Module state (mirrors wfwnet.c globals) --- */
static uint32_t g_last_call = LAST_CALL_IS_LOCAL;
static uint32_t g_last_error = WN_SUCCESS;

static uint32_t g_spec_version = 0x0310u;
static uint32_t g_driver_version = 0x0300u;
static uint32_t g_net_type_caps = 0u;
static uint32_t g_user_caps = 0u;
static uint32_t g_connection_caps = 0u;
static uint32_t g_printing_caps = 0u;
static uint32_t g_dialog_caps = 0u;
static uint32_t g_admin_caps = 0u;
static uint32_t g_error_caps = 0u;

static uint32_t g_initialized = 0u;

/* Static scratch buffer for JS <-> WASM string marshaling */
static uint8_t g_io_buf[WFWNET_IO_BUF_SIZE];

/* Parsed UNC slice state */
static uint8_t g_unc_buf[WFWNET_MAX_PATH];
static uint32_t g_unc_valid = 0u;
static uint32_t g_unc_server_off = 0u;
static uint32_t g_unc_server_len = 0u;
static uint32_t g_unc_share_off = 0u;
static uint32_t g_unc_share_len = 0u;
static uint32_t g_unc_path_off = 0u;
static uint32_t g_unc_path_len = 0u;

/* 26-slot drive connection table (A: .. Z:) */
static uint8_t g_conn_active[WFWNET_MAX_DRIVES];
static uint32_t g_conn_len[WFWNET_MAX_DRIVES];
static uint8_t g_conn_remote[WFWNET_MAX_DRIVES][WFWNET_MAX_PATH];

/* --- Internal byte helpers (avoid memcpy/memset imports) --- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_upper(uint8_t ch) {
    if (ch >= (uint8_t)'a' && ch <= (uint8_t)'z') {
        return (uint8_t)(ch - 32u);
    }
    return ch;
}

static uint32_t is_slash(uint8_t ch) {
    return (ch == (uint8_t)'\\' || ch == (uint8_t)'/') ? 1u : 0u;
}

static uint32_t is_valid_83_char_internal(uint8_t ch) {
    if (ch <= 0x20u || ch >= 0x7Fu) {
        return 0u;
    }
    switch (ch) {
        case '\\':
        case '/':
        case ':':
        case '*':
        case '?':
        case '"':
        case '<':
        case '>':
        case '|':
        case '+':
        case ',':
        case ';':
        case '=':
        case '[':
        case ']':
        case '.':
            return 0u;
        default:
            return 1u;
    }
}

static uint32_t is_valid_unc_comp_char(uint8_t ch) {
    if (ch <= 0x1Fu || ch == 0x7Fu) {
        return 0u;
    }
    switch (ch) {
        case '\\':
        case '/':
        case ':':
        case '*':
        case '?':
        case '"':
        case '<':
        case '>':
        case '|':
            return 0u;
        default:
            return 1u;
    }
}

static uint32_t write_cstr(const char *src, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t len = 0u;
    if (out_ptr == 0u || out_cap == 0u) {
        return 0u;
    }
    while (src[len] != '\0' && (len + 1u) < out_cap) {
        out[len] = (uint8_t)src[len];
        len++;
    }
    out[len] = 0u;
    return len;
}

static void init_cap_bits(void) {
    /* Exact I_SetCapBits() values from base/mvdm/wow16/wfwnet/wfwnet.c */
    g_spec_version = 0x0310u;
    g_driver_version = 0x0300u;
    g_net_type_caps = WNNC_NET_MultiNet | WNNC_SUBNET_WinWorkgroups;
    g_user_caps = WNNC_USR_GetUser;
    g_connection_caps = WNNC_CON_AddConnection |
                        WNNC_CON_CancelConnection |
                        WNNC_CON_GetConnections |
                        WNNC_CON_AutoConnect |
                        WNNC_CON_BrowseDialog |
                        WNNC_CON_RestoreConnection;
    g_printing_caps = 0u;
    g_error_caps = WNNC_ERR_GetError | WNNC_ERR_GetErrorText;
    g_dialog_caps = WNNC_DLG_DeviceMode |
                    WNNC_DLG_ShareAsDialog |
                    WNNC_DLG_PropertyDialog |
                    WNNC_DLG_ConnectionDialog |
                    WNNC_DLG_ConnectDialog |
                    WNNC_DLG_DisconnectDialog |
                    WNNC_DLG_BrowseDialog;
    /* WNNC_ADM_LongNames is disabled by default in NT 5.1 wfwnet.c */
    g_admin_caps = WNNC_ADM_GetDirectoryType | WNNC_ADM_DirectoryNotify;
}

static void ensure_init(void) {
    if (g_initialized == 0u) {
        uint32_t i;
        init_cap_bits();
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_SUCCESS;
        g_unc_valid = 0u;
        for (i = 0u; i < WFWNET_MAX_DRIVES; i++) {
            g_conn_active[i] = 0u;
            g_conn_len[i] = 0u;
            zero_bytes(g_conn_remote[i], WFWNET_MAX_PATH);
        }
        g_initialized = 1u;
    }
}

/* --- Initialization and scratch buffer exports --- */

WASM_EXPORT uint32_t wfwnet_init(void) {
    uint32_t i;
    init_cap_bits();
    g_last_call = LAST_CALL_IS_LOCAL;
    g_last_error = WN_SUCCESS;
    g_unc_valid = 0u;
    g_unc_server_off = 0u;
    g_unc_server_len = 0u;
    g_unc_share_off = 0u;
    g_unc_share_len = 0u;
    g_unc_path_off = 0u;
    g_unc_path_len = 0u;
    zero_bytes(g_unc_buf, WFWNET_MAX_PATH);
    for (i = 0u; i < WFWNET_MAX_DRIVES; i++) {
        g_conn_active[i] = 0u;
        g_conn_len[i] = 0u;
        zero_bytes(g_conn_remote[i], WFWNET_MAX_PATH);
    }
    g_initialized = 1u;
    return WN_SUCCESS;
}

WASM_EXPORT uint32_t wfwnet_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_io_buf[0];
}

WASM_EXPORT uint32_t wfwnet_get_buf_size(void) {
    return WFWNET_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t wfwnet_get_last_error(void) {
    ensure_init();
    return g_last_error;
}

WASM_EXPORT uint32_t wfwnet_set_last_error(uint32_t err) {
    ensure_init();
    g_last_error = err;
    return err;
}

WASM_EXPORT uint32_t wfwnet_get_last_call(void) {
    ensure_init();
    return g_last_call;
}

WASM_EXPORT uint32_t wfwnet_set_last_call(uint32_t src) {
    ensure_init();
    if (src > LAST_CALL_IS_WIN32) {
        return WN_BAD_VALUE;
    }
    g_last_call = src;
    return WN_SUCCESS;
}

/* --- LFN <-> 8.3 short-filename validator & tilde alias generator --- */

WASM_EXPORT uint32_t wfwnet_lfn_is_valid_char(uint8_t ch) {
    return is_valid_83_char_internal(ch);
}

WASM_EXPORT uint32_t wfwnet_lfn_is_valid_83(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;
    uint32_t dot_pos = WFWNET_INVALID_IDX;
    uint32_t base_len;
    uint32_t ext_len;

    if (ptr == 0u || len == 0u || len > 12u) {
        return 0u;
    }
    if (s[0] == (uint8_t)'.' || s[len - 1u] == (uint8_t)'.') {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint8_t ch = s[i];
        if (ch == (uint8_t)'.') {
            if (dot_pos != WFWNET_INVALID_IDX) {
                return 0u;
            }
            dot_pos = i;
        } else if (is_valid_83_char_internal(ch) == 0u) {
            return 0u;
        }
    }
    if (dot_pos == WFWNET_INVALID_IDX) {
        return (len >= 1u && len <= 8u) ? 1u : 0u;
    }
    base_len = dot_pos;
    ext_len = len - dot_pos - 1u;
    if (base_len == 0u || base_len > 8u) {
        return 0u;
    }
    if (ext_len == 0u || ext_len > 3u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t wfwnet_lfn_make_alias(uint32_t lfn_ptr,
                                           uint32_t lfn_len,
                                           uint32_t out_ptr,
                                           uint32_t out_cap,
                                           uint32_t suffix) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)lfn_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t i;
    uint32_t start = 0u;
    uint32_t end;
    uint32_t last_dot = WFWNET_INVALID_IDX;
    uint32_t base_end;
    uint8_t clean_base[8];
    uint8_t clean_ext[3];
    uint32_t base_n = 0u;
    uint32_t ext_n = 0u;
    uint8_t digits[4];
    uint32_t digit_n = 0u;
    uint32_t max_base;
    uint32_t pos = 0u;
    uint32_t v;

    if (lfn_ptr == 0u || out_ptr == 0u || out_cap < 4u || lfn_len == 0u) {
        return 0u;
    }
    if (suffix == 0u || suffix > 999u) {
        return 0u;
    }

    /* Strip leading dots and spaces */
    while (start < lfn_len && (s[start] == (uint8_t)'.' || s[start] == (uint8_t)' ')) {
        start++;
    }
    /* Strip trailing dots and spaces */
    end = lfn_len;
    while (end > start && (s[end - 1u] == (uint8_t)'.' || s[end - 1u] == (uint8_t)' ')) {
        end--;
    }
    if (start >= end) {
        return 0u;
    }

    /* Locate last dot for extension split */
    for (i = start; i < end; i++) {
        if (s[i] == (uint8_t)'.') {
            last_dot = i;
        }
    }
    if (last_dot != WFWNET_INVALID_IDX && last_dot > start) {
        base_end = last_dot;
    } else {
        base_end = end;
        last_dot = WFWNET_INVALID_IDX;
    }

    /* Collect valid base characters (uppercased, invalid stripped) */
    for (i = start; i < base_end && base_n < 8u; i++) {
        uint8_t ch = ascii_upper(s[i]);
        if (is_valid_83_char_internal(ch) != 0u) {
            clean_base[base_n++] = ch;
        }
    }
    if (base_n == 0u) {
        clean_base[base_n++] = (uint8_t)'_';
    }

    /* Collect valid extension characters (up to 3) */
    if (last_dot != WFWNET_INVALID_IDX) {
        for (i = last_dot + 1u; i < end && ext_n < 3u; i++) {
            uint8_t ch = ascii_upper(s[i]);
            if (is_valid_83_char_internal(ch) != 0u) {
                clean_ext[ext_n++] = ch;
            }
        }
    }

    /* Format numeric suffix 1..999 without sprintf */
    v = suffix;
    if (v >= 100u) {
        digits[digit_n++] = (uint8_t)('0' + (v / 100u));
        v = v % 100u;
        digits[digit_n++] = (uint8_t)('0' + (v / 10u));
        digits[digit_n++] = (uint8_t)('0' + (v % 10u));
    } else if (v >= 10u) {
        digits[digit_n++] = (uint8_t)('0' + (v / 10u));
        digits[digit_n++] = (uint8_t)('0' + (v % 10u));
    } else {
        digits[digit_n++] = (uint8_t)('0' + v);
    }

    /* Ensure base + '~' + digits <= 8 characters */
    max_base = 8u - 1u - digit_n;
    if (base_n > max_base) {
        base_n = max_base;
    }

    /* Check required output capacity (including NUL terminator) */
    if ((base_n + 1u + digit_n + (ext_n > 0u ? (1u + ext_n) : 0u) + 1u) > out_cap) {
        return 0u;
    }

    for (i = 0u; i < base_n; i++) {
        out[pos++] = clean_base[i];
    }
    out[pos++] = (uint8_t)'~';
    for (i = 0u; i < digit_n; i++) {
        out[pos++] = digits[i];
    }
    if (ext_n > 0u) {
        out[pos++] = (uint8_t)'.';
        for (i = 0u; i < ext_n; i++) {
            out[pos++] = clean_ext[i];
        }
    }
    out[pos] = 0u;
    return pos;
}

/* Matches base/mvdm/wow16/wfwnet/lfn.c: all LFN* calls return WN_NOT_SUPPORTED */
WASM_EXPORT uint32_t wfwnet_lfn_stub_result(void) {
    ensure_init();
    g_last_call = LAST_CALL_IS_LOCAL;
    g_last_error = WN_NOT_SUPPORTED;
    return WN_NOT_SUPPORTED;
}

/* --- Drive-letter redirection & UNC path parser/validator --- */

WASM_EXPORT uint32_t wfwnet_parse_drive(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint8_t letter;
    if (ptr == 0u || len < 2u) {
        return WFWNET_INVALID_IDX;
    }
    letter = ascii_upper(s[0]);
    if (letter < (uint8_t)'A' || letter > (uint8_t)'Z') {
        return WFWNET_INVALID_IDX;
    }
    if (s[1] != (uint8_t)':') {
        return WFWNET_INVALID_IDX;
    }
    if (len > 2u && is_slash(s[2]) == 0u) {
        return WFWNET_INVALID_IDX;
    }
    return (uint32_t)(letter - (uint8_t)'A');
}

WASM_EXPORT uint32_t wfwnet_parse_unc(uint32_t ptr, uint32_t len) {
    const uint8_t *s = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = 2u;
    uint32_t srv_start;
    uint32_t srv_len;
    uint32_t shr_start;
    uint32_t shr_len;
    uint32_t pth_start;
    uint32_t pth_len;

    ensure_init();
    g_unc_valid = 0u;
    g_unc_server_off = 0u;
    g_unc_server_len = 0u;
    g_unc_share_off = 0u;
    g_unc_share_len = 0u;
    g_unc_path_off = 0u;
    g_unc_path_len = 0u;

    if (ptr == 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_POINTER;
        return WN_BAD_POINTER;
    }
    if (len < 5u || len >= WFWNET_MAX_PATH) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_NETNAME;
        return WN_BAD_NETNAME;
    }
    if (is_slash(s[0]) == 0u || is_slash(s[1]) == 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_NETNAME;
        return WN_BAD_NETNAME;
    }

    /* Parse server component */
    srv_start = i;
    while (i < len && is_slash(s[i]) == 0u) {
        if (is_valid_unc_comp_char(s[i]) == 0u) {
            g_last_call = LAST_CALL_IS_LOCAL;
            g_last_error = WN_BAD_NETNAME;
            return WN_BAD_NETNAME;
        }
        i++;
    }
    srv_len = i - srv_start;
    if (srv_len == 0u || srv_len > WFWNET_MAX_SERVER || i >= len) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_NETNAME;
        return WN_BAD_NETNAME;
    }

    /* Single separator between server and share */
    i++;
    if (i >= len || is_slash(s[i]) != 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_NETNAME;
        return WN_BAD_NETNAME;
    }

    /* Parse share component */
    shr_start = i;
    while (i < len && is_slash(s[i]) == 0u) {
        if (is_valid_unc_comp_char(s[i]) == 0u) {
            g_last_call = LAST_CALL_IS_LOCAL;
            g_last_error = WN_BAD_NETNAME;
            return WN_BAD_NETNAME;
        }
        i++;
    }
    shr_len = i - shr_start;
    if (shr_len == 0u || shr_len > WFWNET_MAX_SHARE) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_NETNAME;
        return WN_BAD_NETNAME;
    }

    /* Optional trailing remote path */
    if (i < len) {
        pth_start = i;
        pth_len = len - i;
    } else {
        pth_start = len;
        pth_len = 0u;
    }

    copy_bytes(g_unc_buf, s, len);
    g_unc_buf[len] = 0u;
    g_unc_server_off = srv_start;
    g_unc_server_len = srv_len;
    g_unc_share_off = shr_start;
    g_unc_share_len = shr_len;
    g_unc_path_off = pth_start;
    g_unc_path_len = pth_len;
    g_unc_valid = 1u;

    g_last_call = LAST_CALL_IS_LOCAL;
    g_last_error = WN_SUCCESS;
    return WN_SUCCESS;
}

WASM_EXPORT uint32_t wfwnet_unc_get_server_offset(void) { return g_unc_valid ? g_unc_server_off : 0u; }
WASM_EXPORT uint32_t wfwnet_unc_get_server_len(void)    { return g_unc_valid ? g_unc_server_len : 0u; }
WASM_EXPORT uint32_t wfwnet_unc_get_share_offset(void)  { return g_unc_valid ? g_unc_share_off : 0u; }
WASM_EXPORT uint32_t wfwnet_unc_get_share_len(void)     { return g_unc_valid ? g_unc_share_len : 0u; }
WASM_EXPORT uint32_t wfwnet_unc_get_path_offset(void)   { return g_unc_valid ? g_unc_path_off : 0u; }
WASM_EXPORT uint32_t wfwnet_unc_get_path_len(void)      { return g_unc_valid ? g_unc_path_len : 0u; }

WASM_EXPORT uint32_t wfwnet_unc_copy_part(uint32_t part, uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t off;
    uint32_t len;
    if (g_unc_valid == 0u || out_ptr == 0u || out_cap == 0u) {
        return WFWNET_INVALID_IDX;
    }
    if (part == 0u) {
        off = g_unc_server_off;
        len = g_unc_server_len;
    } else if (part == 1u) {
        off = g_unc_share_off;
        len = g_unc_share_len;
    } else if (part == 2u) {
        off = g_unc_path_off;
        len = g_unc_path_len;
    } else {
        return WFWNET_INVALID_IDX;
    }
    if ((len + 1u) > out_cap) {
        return WFWNET_INVALID_IDX;
    }
    if (len > 0u) {
        copy_bytes(out, &g_unc_buf[off], len);
    }
    out[len] = 0u;
    return len;
}

/* --- WNet error code mapper and classifier (to32.c, winnet.h, winerror.h) --- */

WASM_EXPORT uint32_t wfwnet_map_win32_error(uint32_t err) {
    switch (err) {
        case ERROR_NOT_SUPPORTED:     return WN_NOT_SUPPORTED;
        case WIN32_WN_CANCEL:         return WN_CANCEL;
        case WIN32_EXTENDED_ERROR:
        case ERROR_UNEXP_NET_ERR:     return WN_NET_ERROR;
        case ERROR_MORE_DATA:         return WN_MORE_DATA;
        case ERROR_INVALID_PARAMETER: return WN_BAD_VALUE;
        case ERROR_INVALID_PASSWORD:  return WN_BAD_PASSWORD;
        case ERROR_ACCESS_DENIED:     return WN_ACCESS_DENIED;
        case ERROR_NETWORK_BUSY:      return WN_FUNCTION_BUSY;
        case ERROR_NOT_ENOUGH_MEMORY: return WN_OUT_OF_MEMORY;
        case ERROR_BAD_NET_NAME:
        case ERROR_BAD_NETPATH:       return WN_BAD_NETNAME;
        case ERROR_INVALID_DRIVE:     return WN_BAD_LOCALNAME;
        case ERROR_ALREADY_ASSIGNED:  return WN_ALREADY_CONNECTED;
        case ERROR_GEN_FAILURE:       return WN_DEVICE_ERROR;
        case NERR_UseNotFound:        return WN_NOT_CONNECTED;
        case WIN32_NO_NETWORK:        return WN_NO_NETWORK;
        case WIN32_DEVICE_IN_USE:     return WN_DEVICE_IN_USE;
        default:                      return err & 0xFFFFu;
    }
}

WASM_EXPORT uint32_t wfwnet_classify_error(uint32_t err) {
    switch (err) {
        case WN_SUCCESS:
        case WN_NO_ERROR:
            return WFWNET_CAT_SUCCESS;

        case WN_NOT_SUPPORTED:
            return WFWNET_CAT_UNSUPPORTED;

        case WN_NET_ERROR:
        case WN_NO_NETWORK:
        case WN_DEVICE_ERROR:
        case WN_CONNECTION_CLOSED:
            return WFWNET_CAT_NETWORK;

        case WN_BAD_POINTER:
        case WN_BAD_VALUE:
        case WN_BAD_NETNAME:
        case WN_BAD_LOCALNAME:
            return WFWNET_CAT_INVALID_ARG;

        case WN_ACCESS_DENIED:
        case WN_BAD_PASSWORD:
        case WN_BAD_USER:
            return WFWNET_CAT_ACCESS;

        case WN_OUT_OF_MEMORY:
        case WN_FUNCTION_BUSY:
        case WN_DEVICE_IN_USE:
        case WN_OPEN_FILES:
            return WFWNET_CAT_RESOURCE;

        case WN_ALREADY_CONNECTED:
        case WN_NOT_CONNECTED:
            return WFWNET_CAT_CONN_STATE;

        case WN_CANCEL:
        case WN_CONTINUE:
        case WN_MORE_DATA:
            return WFWNET_CAT_FLOW;

        case WN_BAD_JOBID:
        case WN_JOB_NOT_FOUND:
        case WN_JOB_NOT_HELD:
        case WN_BAD_QUEUE:
        case WN_BAD_FILE_HANDLE:
        case WN_CANT_SET_COPIES:
        case WN_ALREADY_LOCKED:
            return WFWNET_CAT_PRINT_JOB;

        default:
            return WFWNET_CAT_UNKNOWN;
    }
}

WASM_EXPORT uint32_t wfwnet_error_is_retryable(uint32_t err) {
    switch (err) {
        case WN_FUNCTION_BUSY:
        case WN_DEVICE_IN_USE:
        case WN_MORE_DATA:
        case WN_NET_ERROR:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t wfwnet_error_is_fatal(uint32_t err) {
    switch (err) {
        case WN_BAD_POINTER:
        case WN_ACCESS_DENIED:
        case WN_OUT_OF_MEMORY:
        case WN_NOT_SUPPORTED:
        case WN_NO_NETWORK:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t wfwnet_get_error_name(uint32_t err, uint32_t out_ptr, uint32_t out_cap) {
    const char *name = "WN_UNKNOWN";
    switch (err) {
        case WN_SUCCESS:           name = "WN_SUCCESS"; break;
        case WN_NOT_SUPPORTED:     name = "WN_NOT_SUPPORTED"; break;
        case WN_NET_ERROR:         name = "WN_NET_ERROR"; break;
        case WN_MORE_DATA:         name = "WN_MORE_DATA"; break;
        case WN_BAD_POINTER:       name = "WN_BAD_POINTER"; break;
        case WN_BAD_VALUE:         name = "WN_BAD_VALUE"; break;
        case WN_BAD_PASSWORD:      name = "WN_BAD_PASSWORD"; break;
        case WN_ACCESS_DENIED:     name = "WN_ACCESS_DENIED"; break;
        case WN_FUNCTION_BUSY:     name = "WN_FUNCTION_BUSY"; break;
        case WN_WINDOWS_ERROR:     name = "WN_WINDOWS_ERROR"; break;
        case WN_BAD_USER:          name = "WN_BAD_USER"; break;
        case WN_OUT_OF_MEMORY:     name = "WN_OUT_OF_MEMORY"; break;
        case WN_CANCEL:            name = "WN_CANCEL"; break;
        case WN_CONTINUE:          name = "WN_CONTINUE"; break;
        case WN_NOT_CONNECTED:     name = "WN_NOT_CONNECTED"; break;
        case WN_OPEN_FILES:        name = "WN_OPEN_FILES"; break;
        case WN_BAD_NETNAME:       name = "WN_BAD_NETNAME"; break;
        case WN_BAD_LOCALNAME:     name = "WN_BAD_LOCALNAME"; break;
        case WN_ALREADY_CONNECTED: name = "WN_ALREADY_CONNECTED"; break;
        case WN_DEVICE_ERROR:      name = "WN_DEVICE_ERROR"; break;
        case WN_CONNECTION_CLOSED: name = "WN_CONNECTION_CLOSED"; break;
        case WN_NO_NETWORK:        name = "WN_NO_NETWORK"; break;
        case WN_DEVICE_IN_USE:     name = "WN_DEVICE_IN_USE"; break;
        default:                   name = "WN_UNKNOWN"; break;
    }
    return write_cstr(name, out_ptr, out_cap);
}

/* --- WNetGetCaps index & capability bitmask helper (wfwnet.c) --- */

WASM_EXPORT uint32_t wfwnet_get_caps(uint32_t index) {
    ensure_init();
    switch (index) {
        case WNNC_SPEC_VERSION:   return g_spec_version;
        case WNNC_NET_TYPE:       return g_net_type_caps;
        case WNNC_DRIVER_VERSION: return g_driver_version;
        case WNNC_USER:           return g_user_caps;
        case WNNC_CONNECTION:     return g_connection_caps;
        case WNNC_PRINTING:       return g_printing_caps;
        case WNNC_DIALOG:         return g_dialog_caps;
        case WNNC_ADMIN:          return g_admin_caps;
        case WNNC_ERROR:          return g_error_caps;
        default:                  return 0u;
    }
}

WASM_EXPORT uint32_t wfwnet_set_admin_lfn_cap(uint32_t enable) {
    ensure_init();
    if (enable != 0u) {
        g_admin_caps |= WNNC_ADM_LongNames;
    } else {
        g_admin_caps &= ~WNNC_ADM_LongNames;
    }
    return g_admin_caps;
}

WASM_EXPORT uint32_t wfwnet_set_printing_caps(uint32_t mask) {
    ensure_init();
    g_printing_caps = mask & 0xFFFFu;
    return g_printing_caps;
}

/* Matches MapWNType16To32() in base/mvdm/wow16/wfwnet/to32.c */
WASM_EXPORT uint32_t wfwnet_map_type_16_to_32(uint32_t n_type) {
    switch (n_type) {
        case WNTYPE_DRIVE:
        case WNTYPE_FILE:
            return RESOURCETYPE_DISK;
        case WNTYPE_PRINTER:
            return RESOURCETYPE_PRINT;
        case WNTYPE_COMM:
        default:
            return RESOURCETYPE_ERROR;
    }
}

/* --- Drive connection slot table (26 slots A: .. Z:) --- */

WASM_EXPORT uint32_t wfwnet_conn_add(uint32_t local_ptr,
                                     uint32_t local_len,
                                     uint32_t remote_ptr,
                                     uint32_t remote_len,
                                     uint32_t force) {
    uint32_t drive;
    uint32_t parse_err;
    const uint8_t *remote = (const uint8_t *)(uintptr_t)remote_ptr;

    ensure_init();
    if (local_ptr == 0u || remote_ptr == 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_POINTER;
        return WN_BAD_POINTER;
    }
    drive = wfwnet_parse_drive(local_ptr, local_len);
    if (drive == WFWNET_INVALID_IDX) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_LOCALNAME;
        return WN_BAD_LOCALNAME;
    }
    parse_err = wfwnet_parse_unc(remote_ptr, remote_len);
    if (parse_err != WN_SUCCESS) {
        return parse_err;
    }
    if (g_conn_active[drive] != 0u && force == 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_ALREADY_CONNECTED;
        return WN_ALREADY_CONNECTED;
    }
    copy_bytes(g_conn_remote[drive], remote, remote_len);
    g_conn_remote[drive][remote_len] = 0u;
    g_conn_len[drive] = remote_len;
    g_conn_active[drive] = 1u;

    g_last_call = LAST_CALL_IS_LOCAL;
    g_last_error = WN_SUCCESS;
    return WN_SUCCESS;
}

WASM_EXPORT uint32_t wfwnet_conn_cancel(uint32_t local_ptr,
                                        uint32_t local_len,
                                        uint32_t force) {
    uint32_t drive;
    (void)force;

    ensure_init();
    if (local_ptr == 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_POINTER;
        return WN_BAD_POINTER;
    }
    drive = wfwnet_parse_drive(local_ptr, local_len);
    if (drive == WFWNET_INVALID_IDX) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_LOCALNAME;
        return WN_BAD_LOCALNAME;
    }
    if (g_conn_active[drive] == 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_NOT_CONNECTED;
        return WN_NOT_CONNECTED;
    }
    g_conn_active[drive] = 0u;
    g_conn_len[drive] = 0u;
    zero_bytes(g_conn_remote[drive], WFWNET_MAX_PATH);

    g_last_call = LAST_CALL_IS_LOCAL;
    g_last_error = WN_SUCCESS;
    return WN_SUCCESS;
}

WASM_EXPORT uint32_t wfwnet_conn_get(uint32_t local_ptr,
                                     uint32_t local_len,
                                     uint32_t out_ptr,
                                     uint32_t out_cap) {
    uint32_t drive;
    uint32_t len;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;

    ensure_init();
    if (local_ptr == 0u || out_ptr == 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_POINTER;
        return WN_BAD_POINTER;
    }
    drive = wfwnet_parse_drive(local_ptr, local_len);
    if (drive == WFWNET_INVALID_IDX) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_BAD_LOCALNAME;
        return WN_BAD_LOCALNAME;
    }
    if (g_conn_active[drive] == 0u) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_NOT_CONNECTED;
        return WN_NOT_CONNECTED;
    }
    len = g_conn_len[drive];
    if (out_cap < (len + 1u)) {
        g_last_call = LAST_CALL_IS_LOCAL;
        g_last_error = WN_MORE_DATA;
        return WN_MORE_DATA;
    }
    copy_bytes(out, g_conn_remote[drive], len);
    out[len] = 0u;

    g_last_call = LAST_CALL_IS_LOCAL;
    g_last_error = WN_SUCCESS;
    return WN_SUCCESS;
}

WASM_EXPORT uint32_t wfwnet_conn_is_connected(uint32_t drive_idx) {
    ensure_init();
    if (drive_idx >= WFWNET_MAX_DRIVES) {
        return 0u;
    }
    return (uint32_t)g_conn_active[drive_idx];
}

WASM_EXPORT uint32_t wfwnet_conn_count(void) {
    uint32_t i;
    uint32_t n = 0u;
    ensure_init();
    for (i = 0u; i < WFWNET_MAX_DRIVES; i++) {
        if (g_conn_active[i] != 0u) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT uint32_t wfwnet_conn_enum_mask(void) {
    uint32_t i;
    uint32_t mask = 0u;
    ensure_init();
    for (i = 0u; i < WFWNET_MAX_DRIVES; i++) {
        if (g_conn_active[i] != 0u) {
            mask |= (1u << i);
        }
    }
    return mask;
}

WASM_EXPORT uint32_t wfwnet_conn_get_by_index(uint32_t drive_idx,
                                              uint32_t out_ptr,
                                              uint32_t out_cap) {
    uint32_t len;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    ensure_init();
    if (drive_idx >= WFWNET_MAX_DRIVES || out_ptr == 0u || out_cap == 0u) {
        return WFWNET_INVALID_IDX;
    }
    if (g_conn_active[drive_idx] == 0u) {
        return WFWNET_INVALID_IDX;
    }
    len = g_conn_len[drive_idx];
    if (out_cap < (len + 1u)) {
        return WFWNET_INVALID_IDX;
    }
    copy_bytes(out, g_conn_remote[drive_idx], len);
    out[len] = 0u;
    return len;
}
