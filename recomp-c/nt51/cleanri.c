/*
 * NT 5.1 (Windows XP SP1) Remote Installation Services Cleaner (cleanri)
 * Standalone freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   base/remoteboot/cleanri/cleanri.c   Ldap_InitializeConnection, ErrorMessage,
 *                                       WinMain, ModuleEntry
 *   base/remoteboot/cleanri/resource.h  IDS_UNABLE_TITLE, IDS_UNABLE_TEXT
 *   base/remoteboot/cleanri/cleanri.rc  String table and version metadata
 *   base/remoteboot/cleanri/sources     TARGETNAME=cleanri, UMENTRY=ModuleEntry
 *   public/sdk/inc/winldap.h            LDAP_* ports, options, scopes, errors
 *   public/sdk/inc/dsgetdc.h            DS_* flags for LDAP_OPT_GETDSNAME_FLAGS
 *   public/sdk/inc/secext.h             NameFullyQualifiedDN
 *   public/sdk/inc/winbase.h            STARTF_USESHOWWINDOW
 *   public/sdk/inc/winuser.h            SW_SHOWDEFAULT
 *
 * Freestanding wasm32 rules:
 *   - static buffers only (no heap allocation)
 *   - static byte loops instead of memcpy / memset / struct copies
 *   - uint8_t / uint32_t parameters (no 64-bit ops)
 *   - plain ASCII only
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from resource.h                                          */
/* ------------------------------------------------------------------------- */

#define IDS_UNABLE_TITLE                1u
#define IDS_UNABLE_TEXT                 2u

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from public/sdk/inc/winldap.h                            */
/* ------------------------------------------------------------------------- */

#define LDAP_PORT                       389u
#define LDAP_VERSION3                   3u

#define LDAP_SUCCESS                    0x00u
#define LDAP_BUSY                       0x33u
#define LDAP_UNAVAILABLE                0x34u
#define LDAP_TIMEOUT                    0x55u

#define LDAP_AUTH_OTHERKIND             0x86u
#define LDAP_AUTH_NEGOTIATE             (LDAP_AUTH_OTHERKIND | 0x0400u)
#define LDAP_AUTH_SSPI                  LDAP_AUTH_NEGOTIATE

#define LDAP_OPT_VERSION                0x11u
#define LDAP_OPT_SERVER_ERROR           0x33u
#define LDAP_OPT_GETDSNAME_FLAGS        0x3Du

#define LDAP_SCOPE_BASE                 0x00u

/* ------------------------------------------------------------------------- */
/* NT 5.1 constants from public/sdk/inc/dsgetdc.h and secext.h               */
/* ------------------------------------------------------------------------- */

#define DS_DIRECTORY_SERVICE_REQUIRED   0x00000010u
#define DS_GC_SERVER_REQUIRED           0x00000040u
#define DS_IP_REQUIRED                  0x00000200u

#define CLEANRI_DSNAME_FLAGS \
    (DS_DIRECTORY_SERVICE_REQUIRED | DS_IP_REQUIRED | DS_GC_SERVER_REQUIRED)

#define NameFullyQualifiedDN            1u

/* ------------------------------------------------------------------------- */
/* Win32 constants referenced by cleanri.c                                   */
/* ------------------------------------------------------------------------- */

#define ERROR_SUCCESS                   0u
#define STARTF_USESHOWWINDOW            0x00000001u
#define SW_SHOWDEFAULT                  10u

/* ------------------------------------------------------------------------- */
/* WinMain exit codes from base/remoteboot/cleanri/cleanri.c (cast to u32)   */
/* ------------------------------------------------------------------------- */

#define CLEANRI_EXIT_OK                 0u
#define CLEANRI_EXIT_INIT_FAIL          0xFFFFFFFFu /* -1 */
#define CLEANRI_EXIT_DN_SIZE_FAIL       0xFFFFFFFEu /* -2 */
#define CLEANRI_EXIT_ALLOC_FAIL         0xFFFFFFFDu /* -3 */
#define CLEANRI_EXIT_DN_FETCH_FAIL      0xFFFFFFFCu /* -4 */
#define CLEANRI_EXIT_LDAP_INIT_FAIL     0xFFFFFFFBu /* -5 */
#define CLEANRI_EXIT_LDAP_SEARCH_FAIL   0xFFFFFFFAu /* -6 */
#define CLEANRI_EXIT_NO_ENTRIES         0xFFFFFFF9u /* -7 */
#define CLEANRI_EXIT_FIRST_ENTRY_FAIL   0xFFFFFFF8u /* -8 */
#define CLEANRI_EXIT_SCP_DELETE_FAIL    0xFFFFFFF7u /* -9 */

/* Action codes for ldap_search_ext_s / ldap_delete_s switch statements */
#define CLEANRI_ACTION_SUCCESS          0u
#define CLEANRI_ACTION_RETRY            1u
#define CLEANRI_ACTION_FAIL_POPUP       2u

/* Execution stage codes matching WinMain() control flow */
#define CLEANRI_STEP_IDLE               0u
#define CLEANRI_STEP_GET_DN_SIZE        1u
#define CLEANRI_STEP_LOCAL_ALLOC        2u
#define CLEANRI_STEP_GET_DN             3u
#define CLEANRI_STEP_LDAP_INIT          4u
#define CLEANRI_STEP_LDAP_SEARCH        5u
#define CLEANRI_STEP_COUNT_ENTRIES      6u
#define CLEANRI_STEP_FIRST_ENTRY        7u
#define CLEANRI_STEP_GET_VALUES         8u
#define CLEANRI_STEP_LDAP_DELETE        9u
#define CLEANRI_STEP_DONE               10u

/* LDAP initialization sub-steps matching Ldap_InitializeConnection() */
#define CLEANRI_LDAP_STEP_OK            0u
#define CLEANRI_LDAP_STEP_INIT_FAIL     1u
#define CLEANRI_LDAP_STEP_CONNECT_FAIL  2u
#define CLEANRI_LDAP_STEP_BIND_FAIL     3u

/* Cleanup bitmask matching Cleanup: label in cleanri.c */
#define CLEANRI_CLEAN_VALUE_FREE        0x01u /* ldap_value_free(ppszDN) */
#define CLEANRI_CLEAN_MSG_FREE          0x02u /* ldap_msgfree(LdapMessage) */
#define CLEANRI_CLEAN_UNBIND            0x04u /* ldap_unbind(LdapHandle) */
#define CLEANRI_CLEAN_LOCAL_FREE        0x08u /* LocalFree(pszDN) */

/* Safety bounds */
#define CLEANRI_BUF_CAP                 1024u
#define CLEANRI_OUT_CAP                 1024u
#define CLEANRI_MAX_RETRY_LIMIT         64u

/* Static working buffers */
static uint8_t g_in_buf[CLEANRI_BUF_CAP];
static uint8_t g_out_buf[CLEANRI_OUT_CAP];
static uint32_t g_out_len = 0u;

/* Last execution state */
static uint32_t g_last_exit = CLEANRI_EXIT_INIT_FAIL;
static uint32_t g_last_step = CLEANRI_STEP_IDLE;
static uint32_t g_search_attempts = 0u;
static uint32_t g_delete_attempts = 0u;
static uint32_t g_cleanup_mask = 0u;
static uint32_t g_popup_shown = 0u;
static uint32_t g_ext_error_queried = 0u;
static uint32_t g_last_ldap_error = LDAP_SUCCESS;

/* Resource strings copied verbatim from base/remoteboot/cleanri/cleanri.rc */
static const char k_title_str[] =
    "Unable to destroy the server's SCP object";

static const char k_text_prefix[] =
    "Unable to destroy the SCP object from the directory service. "
    "Please delete it by hand. It is usually located under the Computer "
    "account of the server or follow the 'netbootSCPBL' attribute back "
    "to the object.\n\nLdap Error 0x";

static const char k_text_suffix[] = ".\n";

static const char k_text_raw[] =
    "Unable to destroy the SCP object from the directory service. "
    "Please delete it by hand. It is usually located under the Computer "
    "account of the server or follow the 'netbootSCPBL' attribute back "
    "to the object.\n\nLdap Error 0x%08x.\n";

static const char k_attr_name[] = "netbootSCPBL";
static const char k_search_filter[] = "objectClass=Computer";
static const char k_hex_digits[] = "0123456789abcdef";

/* ------------------------------------------------------------------------- */
/* Internal freestanding helpers (no libc, no memcpy/memset)                 */
/* ------------------------------------------------------------------------- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t str_len_c(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t append_cstr(uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && pos < CLEANRI_OUT_CAP) {
        g_out_buf[pos] = (uint8_t)s[i];
        pos++;
        i++;
    }
    return pos;
}

static uint32_t append_hex32(uint32_t pos, uint32_t val) {
    uint32_t shift = 28u;
    uint32_t i;
    for (i = 0u; i < 8u && pos < CLEANRI_OUT_CAP; i++) {
        uint32_t nib = (val >> shift) & 0x0Fu;
        g_out_buf[pos] = (uint8_t)k_hex_digits[nib];
        pos++;
        shift -= 4u;
    }
    return pos;
}

static uint32_t write_cstr_to_out(const char *s) {
    uint32_t n = append_cstr(0u, s);
    g_out_len = n;
    return n;
}

static uint32_t copy_slice_to_out(uint32_t start, uint32_t end) {
    uint32_t pos = 0u;
    uint32_t i;
    if (start > end || end > CLEANRI_BUF_CAP) {
        g_out_len = 0u;
        return 0u;
    }
    for (i = start; i < end && pos < CLEANRI_OUT_CAP; i++) {
        g_out_buf[pos] = g_in_buf[i];
        pos++;
    }
    g_out_len = pos;
    return pos;
}

/* ------------------------------------------------------------------------- */
/* Exported buffer and state accessors                                       */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cleanri_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_in_buf;
}

WASM_EXPORT uint32_t cleanri_get_buf_cap(void) {
    return CLEANRI_BUF_CAP;
}

WASM_EXPORT uint32_t cleanri_get_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

WASM_EXPORT uint32_t cleanri_get_out_len(void) {
    return g_out_len;
}

WASM_EXPORT uint32_t cleanri_get_last_exit(void) {
    return g_last_exit;
}

WASM_EXPORT uint32_t cleanri_get_last_step(void) {
    return g_last_step;
}

WASM_EXPORT uint32_t cleanri_get_search_attempts(void) {
    return g_search_attempts;
}

WASM_EXPORT uint32_t cleanri_get_delete_attempts(void) {
    return g_delete_attempts;
}

WASM_EXPORT uint32_t cleanri_get_cleanup_mask(void) {
    return g_cleanup_mask;
}

WASM_EXPORT uint32_t cleanri_get_popup_shown(void) {
    return g_popup_shown;
}

WASM_EXPORT uint32_t cleanri_get_ext_error_queried(void) {
    return g_ext_error_queried;
}

WASM_EXPORT uint32_t cleanri_get_last_ldap_error(void) {
    return g_last_ldap_error;
}

WASM_EXPORT void cleanri_reset(void) {
    zero_bytes(g_in_buf, CLEANRI_BUF_CAP);
    zero_bytes(g_out_buf, CLEANRI_OUT_CAP);
    g_out_len = 0u;
    g_last_exit = CLEANRI_EXIT_INIT_FAIL;
    g_last_step = CLEANRI_STEP_IDLE;
    g_search_attempts = 0u;
    g_delete_attempts = 0u;
    g_cleanup_mask = 0u;
    g_popup_shown = 0u;
    g_ext_error_queried = 0u;
    g_last_ldap_error = LDAP_SUCCESS;
}

/* ------------------------------------------------------------------------- */
/* NT 5.1 constant getters                                                   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cleanri_get_ldap_port(void) {
    return LDAP_PORT;
}

WASM_EXPORT uint32_t cleanri_get_ldap_version(void) {
    return LDAP_VERSION3;
}

WASM_EXPORT uint32_t cleanri_get_ldap_auth_sspi(void) {
    return LDAP_AUTH_SSPI;
}

WASM_EXPORT uint32_t cleanri_get_dsname_flags(void) {
    return CLEANRI_DSNAME_FLAGS;
}

WASM_EXPORT uint32_t cleanri_get_ldap_opt_dsname_flags(void) {
    return LDAP_OPT_GETDSNAME_FLAGS;
}

WASM_EXPORT uint32_t cleanri_get_ldap_opt_version(void) {
    return LDAP_OPT_VERSION;
}

WASM_EXPORT uint32_t cleanri_get_ldap_opt_server_error(void) {
    return LDAP_OPT_SERVER_ERROR;
}

WASM_EXPORT uint32_t cleanri_get_ldap_scope_base(void) {
    return LDAP_SCOPE_BASE;
}

WASM_EXPORT uint32_t cleanri_get_name_format(void) {
    return NameFullyQualifiedDN;
}

WASM_EXPORT uint32_t cleanri_get_show_window(uint32_t startup_flags, uint32_t show_window) {
    if ((startup_flags & STARTF_USESHOWWINDOW) != 0u) {
        return show_window;
    }
    return SW_SHOWDEFAULT;
}

/* ------------------------------------------------------------------------- */
/* Resource strings and ErrorMessage() formatting (cleanri.rc, cleanri.c)    */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cleanri_get_resource_string(uint32_t res_id) {
    if (res_id == IDS_UNABLE_TITLE) {
        return write_cstr_to_out(k_title_str);
    }
    if (res_id == IDS_UNABLE_TEXT) {
        return write_cstr_to_out(k_text_raw);
    }
    g_out_len = 0u;
    return 0u;
}

WASM_EXPORT uint32_t cleanri_get_ldap_attribute_name(void) {
    return write_cstr_to_out(k_attr_name);
}

WASM_EXPORT uint32_t cleanri_get_ldap_search_filter(void) {
    return write_cstr_to_out(k_search_filter);
}

WASM_EXPORT uint32_t cleanri_format_error_message(uint32_t ldap_error) {
    uint32_t pos = 0u;
    pos = append_cstr(pos, k_text_prefix);
    pos = append_hex32(pos, ldap_error);
    pos = append_cstr(pos, k_text_suffix);
    g_out_len = pos;
    return pos;
}

/* ------------------------------------------------------------------------- */
/* ModuleEntry() command-line parser (base/remoteboot/cleanri/cleanri.c)     */
/*                                                                           */
/* Exact token skip logic:                                                   */
/*   - If *pszCmdLine == '"', skip until matching '"' or NUL, then skip '"'. */
/*   - Otherwise skip while *pszCmdLine > ' '.                               */
/*   - Skip whitespace where *pszCmdLine != 0 && *pszCmdLine <= ' '.         */
/* Copies the second token tail into g_out_buf and returns its offset.       */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cleanri_parse_cmdline_second_token(uint32_t len) {
    uint32_t i = 0u;
    uint32_t capped;

    if (len > CLEANRI_BUF_CAP) {
        capped = CLEANRI_BUF_CAP;
    } else {
        capped = len;
    }

    if (capped > 0u && g_in_buf[0] == (uint8_t)'"') {
        i = 1u;
        while (i < capped && g_in_buf[i] != 0u && g_in_buf[i] != (uint8_t)'"') {
            i++;
        }
        if (i < capped && g_in_buf[i] == (uint8_t)'"') {
            i++;
        }
    } else {
        while (i < capped && g_in_buf[i] > (uint8_t)' ') {
            i++;
        }
    }

    while (i < capped && g_in_buf[i] != 0u && g_in_buf[i] <= (uint8_t)' ') {
        i++;
    }

    copy_slice_to_out(i, capped);
    return i;
}

/* ------------------------------------------------------------------------- */
/* DN validation before LDAP base search / SCP delete                        */
/* Returns 1 if valid, 0 if rejected.                                        */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cleanri_validate_dn(uint32_t len) {
    uint32_t i;
    uint32_t has_eq = 0u;
    uint32_t prev_comma = 1u;
    uint32_t rdn_has_eq = 0u;

    if (len == 0u || len > CLEANRI_BUF_CAP) {
        return 0u;
    }

    for (i = 0u; i < len; i++) {
        uint8_t c = g_in_buf[i];
        if (c < 0x20u || c > 0x7Eu) {
            return 0u;
        }
        if (c == (uint8_t)',') {
            if (prev_comma != 0u || rdn_has_eq == 0u) {
                return 0u;
            }
            prev_comma = 1u;
            rdn_has_eq = 0u;
        } else if (c == (uint8_t)'=') {
            if (prev_comma != 0u) {
                return 0u;
            }
            has_eq = 1u;
            rdn_has_eq = 1u;
            prev_comma = 0u;
        } else if (c != (uint8_t)' ') {
            prev_comma = 0u;
        }
    }

    if (has_eq == 0u || prev_comma != 0u || rdn_has_eq == 0u) {
        return 0u;
    }

    return 1u;
}

/* ------------------------------------------------------------------------- */
/* Error classification matching cleanri.c switch statements and return codes*/
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cleanri_ldap_error_action(uint32_t ldap_error) {
    if (ldap_error == LDAP_SUCCESS) {
        return CLEANRI_ACTION_SUCCESS;
    }
    if (ldap_error == LDAP_BUSY || ldap_error == LDAP_TIMEOUT) {
        return CLEANRI_ACTION_RETRY;
    }
    return CLEANRI_ACTION_FAIL_POPUP;
}

WASM_EXPORT uint32_t cleanri_classify_exit_code(uint32_t exit_code) {
    switch (exit_code) {
    case CLEANRI_EXIT_OK:
        return CLEANRI_STEP_DONE;
    case CLEANRI_EXIT_DN_SIZE_FAIL:
        return CLEANRI_STEP_GET_DN_SIZE;
    case CLEANRI_EXIT_ALLOC_FAIL:
        return CLEANRI_STEP_LOCAL_ALLOC;
    case CLEANRI_EXIT_DN_FETCH_FAIL:
        return CLEANRI_STEP_GET_DN;
    case CLEANRI_EXIT_LDAP_INIT_FAIL:
        return CLEANRI_STEP_LDAP_INIT;
    case CLEANRI_EXIT_LDAP_SEARCH_FAIL:
        return CLEANRI_STEP_LDAP_SEARCH;
    case CLEANRI_EXIT_NO_ENTRIES:
        return CLEANRI_STEP_COUNT_ENTRIES;
    case CLEANRI_EXIT_FIRST_ENTRY_FAIL:
        return CLEANRI_STEP_FIRST_ENTRY;
    case CLEANRI_EXIT_SCP_DELETE_FAIL:
        return CLEANRI_STEP_LDAP_DELETE;
    default:
        return CLEANRI_STEP_IDLE;
    }
}

/* ------------------------------------------------------------------------- */
/* Ldap_InitializeConnection() sequence (base/remoteboot/cleanri/cleanri.c)  */
/*                                                                           */
/* Parameters:                                                               */
/*   already_connected: 1 if *LdapHandle != NULL on entry                    */
/*   init_ok:           1 if ldap_init(NULL, LDAP_PORT) succeeds             */
/*   connect_err:       LDAP error returned by ldap_connect                  */
/*   bind_err:          LDAP error returned by ldap_bind_s(..., SSPI)        */
/*                                                                           */
/* Returns LDAP_SUCCESS or error code; writes CLEANRI_LDAP_STEP_* to         */
/* g_out_buf[0] and sets g_out_len = 1.                                      */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cleanri_ldap_init_step(
    uint32_t already_connected,
    uint32_t init_ok,
    uint32_t connect_err,
    uint32_t bind_err
) {
    uint32_t err = LDAP_SUCCESS;
    uint32_t stage = CLEANRI_LDAP_STEP_OK;

    if (already_connected == 0u) {
        if (init_ok == 0u) {
            err = LDAP_UNAVAILABLE;
            stage = CLEANRI_LDAP_STEP_INIT_FAIL;
        } else if (connect_err != LDAP_SUCCESS) {
            err = connect_err;
            stage = CLEANRI_LDAP_STEP_CONNECT_FAIL;
        } else if (bind_err != LDAP_SUCCESS) {
            err = bind_err;
            stage = CLEANRI_LDAP_STEP_BIND_FAIL;
        }
    }

    g_last_ldap_error = err;
    g_out_buf[0] = (uint8_t)stage;
    g_out_len = 1u;
    return err;
}

/* ------------------------------------------------------------------------- */
/* Full WinMain() cleanup state machine (base/remoteboot/cleanri/cleanri.c)  */
/*                                                                           */
/* Parameters reflect the exact API outcomes inside WinMain():               */
/*   dn_size_ok:    GetComputerObjectName(NameFullyQualifiedDN, NULL, &n)    */
/*   alloc_ok:      LocalAlloc(LMEM_FIXED, n * sizeof(WCHAR))                */
/*   dn_fetch_ok:   GetComputerObjectName(NameFullyQualifiedDN, pszDN, &n)   */
/*   ldap_init_err: Ldap_InitializeConnection(&LdapHandle)                   */
/*   search_err:    final/initial ldap_search_ext_s result                   */
/*   entry_count:   ldap_count_entries result                                */
/*   has_first:     ldap_first_entry != NULL                                 */
/*   has_values:    ldap_get_values("netbootSCPBL") != NULL                  */
/*   delete_err:    final/initial ldap_delete_s result                       */
/*   search_retries: number of LDAP_BUSY/LDAP_TIMEOUT retries before final   */
/*   delete_retries: number of LDAP_BUSY/LDAP_TIMEOUT retries before final   */
/*   max_retries:   cap on retry loop iterations (bounded by 64)             */
/*                                                                           */
/* Always executes the Cleanup: release sequence in cleanri.c order and      */
/* records g_cleanup_mask, g_popup_shown, g_ext_error_queried, attempts,     */
/* g_last_step, and g_last_exit.                                             */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t cleanri_run_cleanup(
    uint32_t dn_size_ok,
    uint32_t alloc_ok,
    uint32_t dn_fetch_ok,
    uint32_t ldap_init_err,
    uint32_t search_err,
    uint32_t entry_count,
    uint32_t has_first,
    uint32_t has_values,
    uint32_t delete_err,
    uint32_t search_retries,
    uint32_t delete_retries,
    uint32_t max_retries
) {
    uint32_t has_dn = 0u;
    uint32_t has_ldap = 0u;
    uint32_t has_msg = 0u;
    uint32_t has_vals = 0u;
    uint32_t i_err = CLEANRI_EXIT_INIT_FAIL;
    uint32_t cap = max_retries;
    uint32_t r;
    uint32_t action;

    if (cap > CLEANRI_MAX_RETRY_LIMIT) {
        cap = CLEANRI_MAX_RETRY_LIMIT;
    }

    g_search_attempts = 0u;
    g_delete_attempts = 0u;
    g_cleanup_mask = 0u;
    g_popup_shown = 0u;
    g_ext_error_queried = 0u;
    g_last_ldap_error = LDAP_SUCCESS;

    /* Step 1: GetComputerObjectName(NameFullyQualifiedDN, NULL, &nSize) */
    g_last_step = CLEANRI_STEP_GET_DN_SIZE;
    if (dn_size_ok == 0u) {
        i_err = CLEANRI_EXIT_DN_SIZE_FAIL;
        goto cleanup;
    }

    /* Step 2: LocalAlloc(LMEM_FIXED, nSize * sizeof(WCHAR)) */
    g_last_step = CLEANRI_STEP_LOCAL_ALLOC;
    if (alloc_ok == 0u) {
        i_err = CLEANRI_EXIT_ALLOC_FAIL;
        goto cleanup;
    }
    has_dn = 1u;

    /* Step 3: GetComputerObjectName(NameFullyQualifiedDN, pszDN, &nSize) */
    g_last_step = CLEANRI_STEP_GET_DN;
    if (dn_fetch_ok == 0u) {
        i_err = CLEANRI_EXIT_DN_FETCH_FAIL;
        goto cleanup;
    }

    /* Step 4: Ldap_InitializeConnection(&LdapHandle) */
    g_last_step = CLEANRI_STEP_LDAP_INIT;
    if (ldap_init_err != LDAP_SUCCESS) {
        g_last_ldap_error = ldap_init_err;
        i_err = CLEANRI_EXIT_LDAP_INIT_FAIL;
        goto cleanup;
    }
    has_ldap = 1u;

    /* Step 5: TrySearchAgain: ldap_search_ext_s(...) */
    g_last_step = CLEANRI_STEP_LDAP_SEARCH;
    r = 0u;
    for (;;) {
        g_search_attempts++;
        if (r < search_retries) {
            if (r >= cap) {
                g_last_ldap_error = LDAP_TIMEOUT;
                g_popup_shown = 1u;
                cleanri_format_error_message(LDAP_TIMEOUT);
                i_err = CLEANRI_EXIT_LDAP_SEARCH_FAIL;
                goto cleanup;
            }
            r++;
            continue;
        }
        action = cleanri_ldap_error_action(search_err);
        if (action == CLEANRI_ACTION_SUCCESS) {
            has_msg = 1u;
            break;
        }
        g_last_ldap_error = search_err;
        g_popup_shown = 1u;
        cleanri_format_error_message(search_err);
        i_err = CLEANRI_EXIT_LDAP_SEARCH_FAIL;
        goto cleanup;
    }

    /* Step 6: ldap_count_entries(LdapHandle, LdapMessage) */
    g_last_step = CLEANRI_STEP_COUNT_ENTRIES;
    if (entry_count == 0u) {
        i_err = CLEANRI_EXIT_NO_ENTRIES;
        goto cleanup;
    }

    /* Step 7: ldap_first_entry(LdapHandle, LdapMessage) */
    g_last_step = CLEANRI_STEP_FIRST_ENTRY;
    if (has_first == 0u) {
        i_err = CLEANRI_EXIT_FIRST_ENTRY_FAIL;
        goto cleanup;
    }

    /* Step 8: ldap_get_values(LdapHandle, LdapCurrent, L"netbootSCPBL") */
    g_last_step = CLEANRI_STEP_GET_VALUES;
    if (has_values == 0u) {
        i_err = CLEANRI_EXIT_SCP_DELETE_FAIL;
        goto cleanup;
    }
    has_vals = 1u;

    /* Step 9: TryDeleteAgain: ldap_delete_s(LdapHandle, *ppszDN) */
    g_last_step = CLEANRI_STEP_LDAP_DELETE;
    r = 0u;
    for (;;) {
        g_delete_attempts++;
        if (r < delete_retries) {
            if (r >= cap) {
                g_last_ldap_error = LDAP_BUSY;
                g_ext_error_queried = 1u;
                g_popup_shown = 1u;
                cleanri_format_error_message(LDAP_BUSY);
                i_err = CLEANRI_EXIT_SCP_DELETE_FAIL;
                goto cleanup;
            }
            r++;
            continue;
        }
        action = cleanri_ldap_error_action(delete_err);
        if (action == CLEANRI_ACTION_SUCCESS) {
            break;
        }
        g_last_ldap_error = delete_err;
        g_ext_error_queried = 1u;
        g_popup_shown = 1u;
        cleanri_format_error_message(delete_err);
        i_err = CLEANRI_EXIT_SCP_DELETE_FAIL;
        goto cleanup;
    }

    g_last_step = CLEANRI_STEP_DONE;
    i_err = ERROR_SUCCESS;

cleanup:
    /* Exact reverse release order from cleanri.c Cleanup: label */
    if (has_vals != 0u) {
        g_cleanup_mask |= CLEANRI_CLEAN_VALUE_FREE;
    }
    if (has_msg != 0u) {
        g_cleanup_mask |= CLEANRI_CLEAN_MSG_FREE;
    }
    if (has_ldap != 0u) {
        g_cleanup_mask |= CLEANRI_CLEAN_UNBIND;
    }
    if (has_dn != 0u) {
        g_cleanup_mask |= CLEANRI_CLEAN_LOCAL_FREE;
    }

    g_last_exit = i_err;
    return i_err;
}

/* Expose length helper check to avoid unused static warning if needed */
WASM_EXPORT uint32_t cleanri_get_title_len(void) {
    return str_len_c(k_title_str);
}
