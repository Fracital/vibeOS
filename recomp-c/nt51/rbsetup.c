/*
 * Standalone freestanding C->WASM port of NT 5.1 Remote Boot Setup Server (rbsetup).
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/remoteboot/rbsetup/server/:
 *   - rbsetup.h    : OPTIONS flags, buffer sizes, processor arch, WM_STARTSETUP/WM_STARTCHECKING
 *   - setup.h      : Setup phase function sequence (BuildDirectories..StartRemoteBootServices)
 *   - check.cpp    : CheckDirectoryTree, CheckBINL, CheckTFTPD, CheckSIS, CheckSISGroveler,
 *                    CheckRegSrvDlls, CheckRegistry, CheckOSChooser, CheckServerVersion,
 *                    CheckFirstInstall, Paranoid, CheckInstallation
 *   - automate.cpp : GetAutomatedOptions ([risetup] SIF validation, Screens, Architecture,
 *                    trailing slash and \i386/\ia64 stripping)
 *   - dhcp.cpp     : AuthorizeDhcp (IPv4 authorization table reconciliation)
 *   - utils.cpp    : ConcatenatePaths, CheckImageSource (PID ExtraData check), GetSetRanFlag,
 *                    GetHelpAndDescriptionTextFromSif, RetrieveWorkstationLanguageFromHive
 *
 * Freestanding rules: no heap, no libc, no memcpy/memset struct copies,
 * static byte loops only, 32-bit/8-bit arithmetic only (avoids __multi3).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* rbsetup.h: Window messages */
#define WM_USER             0x0400u
#define WM_STARTSETUP       (WM_USER + 0x200u)
#define WM_STARTCHECKING    (WM_USER + 0x200u)

/* NT HRESULT / Win32 error codes used in check.cpp and dhcp.cpp */
#define RB_S_OK                 0x00000000u
#define RB_S_FALSE              0x00000001u
#define RB_E_FAIL               0x80004005u
#define RB_ERROR_SUCCESS        0x00000000u
#define RB_ERROR_DS_GENERIC     0x000020EFu
#define RB_ERROR_MORE_DATA      0x000000EAu
#define RB_ERROR_INVALID_PARAM  0x00000057u

/* Processor architecture values (winnt.h / rbsetup.h / automate.cpp) */
#define PROCESSOR_ARCHITECTURE_INTEL  0u
#define PROCESSOR_ARCHITECTURE_IA64   6u

/* rbsetup.h / remboot.h buffer limits */
#define MAX_IMIRROR_PATH        128u
#define MAX_PATH_BUF            260u
#define MAX_INSTALL_NAME        64u
#define MAX_LANG_BUF            32u
#define MAX_ARCH_STR            16u
#define MAX_DESC_BUF            64u
#define MAX_HELPTEXT_BUF        256u
#define MAX_TFTPD_DIR           128u
#define MAX_REMBOOT_DIR         248u /* MAX_PATH - (1+8+1+3) from rbsetup.h */
#define SMALL_BUFFER_SIZE       256u /* check.cpp */
#define FILTER_SIZE             128u /* check.cpp */
#define PID_EXTRADATA_LEN       14u  /* utils.cpp CheckImageSource */

/*
 * OPTIONS boolean bitfields from rbsetup.h split into two 32-bit words.
 * Word 0 (flags_lo): Directory Tree, Services, DLL/Reg, OS Chooser, Version Compat
 */
#define OPT_IMIRROR_DIRECTORY           (1u << 0)
#define OPT_IMIRROR_SHARE_FOUND         (1u << 1)
#define OPT_DIRECTORY_TREE_EXISTS       (1u << 2)
#define OPT_NEW_OS_DIRECTORY_EXISTS     (1u << 3)
#define OPT_OSCHOOSER_DIRECTORY         (1u << 4)
#define OPT_OSCHOOSER_TREE_EXISTS       (1u << 5)
#define OPT_OSCHOOSER_SCREENS_DIR       (1u << 6)

#define OPT_BINL_SERVICE_INSTALLED      (1u << 7)
#define OPT_BINL_FILES_FOUND            (1u << 8)
#define OPT_BINL_SCP_FOUND              (1u << 9)

#define OPT_TFTPD_SERVICE_INSTALLED     (1u << 10)
#define OPT_TFTPD_FILES_FOUND           (1u << 11)
#define OPT_TFTPD_DIRECTORY_FOUND       (1u << 12)

#define OPT_SIS_SERVICE_INSTALLED       (1u << 13)
#define OPT_SIS_FILES_FOUND             (1u << 14)
#define OPT_SIS_VOLUME_CREATED          (1u << 15)

#define OPT_GROVELER_SERVICE_INSTALLED  (1u << 16)
#define OPT_GROVELER_FILES_FOUND        (1u << 17)

#define OPT_REGSRV_DLLS_REGISTERED      (1u << 18)
#define OPT_REGSRV_DLLS_FILES_FOUND     (1u << 19)
#define OPT_REGISTRY_INTACT             (1u << 20)

#define OPT_OSCHOOSER_INSTALLED         (1u << 21)
#define OPT_OSCHOOSER_SCREENS           (1u << 22)
#define OPT_SCREEN_LEAVE_ALONE          (1u << 23)
#define OPT_SCREEN_OVERWRITE            (1u << 24)
#define OPT_SCREEN_SAVE_OLD             (1u << 25)

#define OPT_SERVER_COMPATIBLE           (1u << 26)

/* Word 1 (flags_hi): Flow Flags and Results of Installation (rbsetup.h) */
#define OPT_NEW_OS                      (1u << 0)
#define OPT_LANGUAGE_SET                (1u << 1)
#define OPT_REMBOOT_DIRECTORY           (1u << 2)
#define OPT_PROBLEM_DETECTED            (1u << 3)
#define OPT_RETRIEVED_WKS_STRING        (1u << 4)
#define OPT_CHECK_SERVER                (1u << 5)
#define OPT_ADD_OPTION                  (1u << 6)
#define OPT_FIRST_TIME                  (1u << 7)
#define OPT_UPGRADE                     (1u << 8)
#define OPT_ALREADY_CHECKED             (1u << 9)
#define OPT_AUTOMATED                   (1u << 10)
#define OPT_DONT_AUTHORIZE_DHCP         (1u << 11)
#define OPT_LANGUAGE_OVERRIDE           (1u << 12)
#define OPT_ABORT                       (1u << 13)
#define OPT_ERROR                       (1u << 14)

/* Setup phase state machine mapped directly from setup.h function declarations */
#define PHASE_IDLE                  0u
#define PHASE_CHECK_INSTALLATION    1u
#define PHASE_BUILD_DIRECTORIES     2u  /* BuildDirectories */
#define PHASE_CREATE_DIRECTORIES    3u  /* CreateDirectories */
#define PHASE_COPY_SERVER_FILES     4u  /* CopyServerFiles */
#define PHASE_COPY_CLIENT_FILES     5u  /* CopyClientFiles */
#define PHASE_COPY_SCREEN_FILES     6u  /* CopyScreenFiles */
#define PHASE_COPY_TEMPLATE_FILES   7u  /* CopyTemplateFiles */
#define PHASE_UPDATE_SIF_FILE       8u  /* UpdateSIFFile */
#define PHASE_CREATE_SHARE          9u  /* CreateRemoteBootShare */
#define PHASE_CREATE_SERVICES       10u /* CreateRemoteBootServices */
#define PHASE_MODIFY_REGISTRY       11u /* ModifyRegistry */
#define PHASE_REGISTER_DLLS         12u /* RegisterDll */
#define PHASE_CREATE_SIS_VOLUME     13u /* CreateSISVolume */
#define PHASE_CREATE_SCP            14u /* CreateSCP */
#define PHASE_AUTHORIZE_DHCP        15u /* AuthorizeDhcp (dhcp.cpp) */
#define PHASE_START_SERVICES        16u /* StartRemoteBootServices */
#define PHASE_COMPLETE              17u
#define PHASE_FAILED                18u

/* automate.cpp [risetup] field IDs */
#define AUTO_FIELD_ROOT_DIR         0u /* required: RootDir */
#define AUTO_FIELD_SOURCE           1u /* required: Source */
#define AUTO_FIELD_DIRECTORY        2u /* required: Directory */
#define AUTO_FIELD_DESCRIPTION      3u /* required: Description */
#define AUTO_FIELD_HELP_TEXT        4u /* required: HelpText */
#define AUTO_FIELD_LANGUAGE         5u /* optional: Language */
#define AUTO_FIELD_SCREENS          6u /* optional: Screens (overwrite|backup|leave) */
#define AUTO_FIELD_ARCHITECTURE     7u /* optional: Architecture (x86|ia64) */

/* Required field presence mask (automate.cpp) */
#define AUTO_REQ_ROOT_DIR           (1u << 0)
#define AUTO_REQ_SOURCE             (1u << 1)
#define AUTO_REQ_DIRECTORY          (1u << 2)
#define AUTO_REQ_DESCRIPTION        (1u << 3)
#define AUTO_REQ_HELP_TEXT          (1u << 4)
#define AUTO_REQ_ALL                0x1Fu

/* Path slot IDs for rbsetup_load_path */
#define PATH_SLOT_IMIRROR           0u
#define PATH_SLOT_SOURCE            1u
#define PATH_SLOT_INSTALL_NAME      2u
#define PATH_SLOT_LANGUAGE          3u
#define PATH_SLOT_TFTPD_DIR         4u
#define PATH_SLOT_REMBOOT_DIR       5u
#define PATH_SLOT_DESCRIPTION       6u
#define PATH_SLOT_HELPTEXT          7u

/* DHCP authorization table capacities (dhcp.cpp) */
#define DHCP_MAX_AUTHORIZED         16u
#define DHCP_MAX_LOCAL              8u

/* Static global state (no heap) */
static uint32_t g_flags_lo;
static uint32_t g_flags_hi;
static uint32_t g_arch;
static uint32_t g_phase;
static uint32_t g_last_hr;
static uint32_t g_ran_flag;       /* HKLM\...\Setup\RemInst (utils.cpp GetSetRanFlag) */
static uint32_t g_auto_req_mask;

static uint8_t g_arch_str[MAX_ARCH_STR];
static uint8_t g_imirror_path[MAX_IMIRROR_PATH];
static uint8_t g_source_path[MAX_PATH_BUF];
static uint8_t g_install_name[MAX_INSTALL_NAME];
static uint8_t g_language[MAX_LANG_BUF];
static uint8_t g_tftpd_dir[MAX_TFTPD_DIR];
static uint8_t g_remboot_dir[MAX_REMBOOT_DIR];
static uint8_t g_description[MAX_DESC_BUF];
static uint8_t g_helptext[MAX_HELPTEXT_BUF];

/* Output path buffer for formatted REMINST paths */
static uint8_t  g_path_buf[MAX_PATH_BUF];
static uint32_t g_path_len;

/* Caller I/O scratch buffer (for passing strings into WASM with zero allocator) */
static uint8_t  g_io_buf[MAX_PATH_BUF];

/* DHCP authorization state (dhcp.cpp) */
static uint32_t g_dhcp_auth_ips[DHCP_MAX_AUTHORIZED];
static uint32_t g_dhcp_auth_count;
static uint32_t g_dhcp_local_ips[DHCP_MAX_LOCAL];
static uint32_t g_dhcp_local_count;

/* Freestanding byte helpers */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t cstr_len(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint32_t copy_cstr(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_len) {
    uint32_t i;
    uint32_t n;
    if (dst_cap == 0u) {
        return 0u;
    }
    n = (src_len < (dst_cap - 1u)) ? src_len : (dst_cap - 1u);
    for (i = 0u; i < n; i++) {
        if (src[i] == 0u) {
            break;
        }
        dst[i] = src[i];
    }
    dst[i] = 0u;
    return i;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static int32_t ascii_icmp(const uint8_t *a, uint32_t a_len, const uint8_t *b, uint32_t b_len) {
    uint32_t i = 0u;
    while (i < a_len && i < b_len) {
        uint8_t ca = ascii_lower(a[i]);
        uint8_t cb = ascii_lower(b[i]);
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        i++;
    }
    if (a_len == b_len) {
        return 0;
    }
    return (a_len < b_len) ? -1 : 1;
}

static int32_t ascii_icmp_cstr(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t al = cstr_len(a, max_len);
    uint32_t bl = cstr_len(b, max_len);
    return ascii_icmp(a, al, b, bl);
}

/* Append raw ASCII bytes to g_path_buf, returning updated length. */
static uint32_t path_append_bytes(uint32_t pos, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len && pos < (MAX_PATH_BUF - 1u); i++) {
        if (src[i] == 0u) {
            break;
        }
        g_path_buf[pos++] = src[i];
    }
    g_path_buf[pos] = 0u;
    return pos;
}

/*
 * Mirrors ConcatenatePaths() in utils.cpp:
 * inserts '\\' only if base does not end with '\\' and part does not start with '\\';
 * eliminates duplicate '\\' if both have one.
 */
static uint32_t path_concat(uint32_t pos, const uint8_t *part, uint32_t part_len) {
    uint32_t need_slash = 1u;
    uint32_t offset = 0u;

    if (part_len == 0u || part[0] == 0u) {
        return pos;
    }
    if (pos != 0u && g_path_buf[pos - 1u] == (uint8_t)'\\') {
        need_slash = 0u;
    }
    if (part[0] == (uint8_t)'\\') {
        if (need_slash != 0u) {
            need_slash = 0u;
        } else {
            offset = 1u;
        }
    }
    if (need_slash != 0u && pos < (MAX_PATH_BUF - 1u)) {
        g_path_buf[pos++] = (uint8_t)'\\';
    }
    return path_append_bytes(pos, part + offset, part_len - offset);
}

static void set_arch_internal(uint32_t arch) {
    if (arch == PROCESSOR_ARCHITECTURE_IA64) {
        g_arch = PROCESSOR_ARCHITECTURE_IA64;
        g_arch_str[0] = (uint8_t)'i';
        g_arch_str[1] = (uint8_t)'a';
        g_arch_str[2] = (uint8_t)'6';
        g_arch_str[3] = (uint8_t)'4';
        g_arch_str[4] = 0u;
    } else {
        g_arch = PROCESSOR_ARCHITECTURE_INTEL;
        g_arch_str[0] = (uint8_t)'i';
        g_arch_str[1] = (uint8_t)'3';
        g_arch_str[2] = (uint8_t)'8';
        g_arch_str[3] = (uint8_t)'6';
        g_arch_str[4] = 0u;
    }
}

/* ---------- Public lifecycle and buffer accessors ---------- */

WASM_EXPORT
void rbsetup_reset(void) {
    uint32_t i;
    g_flags_lo = 0u;
    g_flags_hi = 0u;
    g_phase = PHASE_IDLE;
    g_last_hr = RB_S_OK;
    g_ran_flag = 0u;
    g_auto_req_mask = 0u;
    g_path_len = 0u;
    g_dhcp_auth_count = 0u;
    g_dhcp_local_count = 0u;

    zero_bytes(g_arch_str, MAX_ARCH_STR);
    zero_bytes(g_imirror_path, MAX_IMIRROR_PATH);
    zero_bytes(g_source_path, MAX_PATH_BUF);
    zero_bytes(g_install_name, MAX_INSTALL_NAME);
    zero_bytes(g_language, MAX_LANG_BUF);
    zero_bytes(g_tftpd_dir, MAX_TFTPD_DIR);
    zero_bytes(g_remboot_dir, MAX_REMBOOT_DIR);
    zero_bytes(g_description, MAX_DESC_BUF);
    zero_bytes(g_helptext, MAX_HELPTEXT_BUF);
    zero_bytes(g_path_buf, MAX_PATH_BUF);
    zero_bytes(g_io_buf, MAX_PATH_BUF);

    for (i = 0u; i < DHCP_MAX_AUTHORIZED; i++) {
        g_dhcp_auth_ips[i] = 0u;
    }
    for (i = 0u; i < DHCP_MAX_LOCAL; i++) {
        g_dhcp_local_ips[i] = 0u;
    }

    set_arch_internal(PROCESSOR_ARCHITECTURE_INTEL);
}

WASM_EXPORT
uint32_t rbsetup_get_io_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_io_buf;
}

WASM_EXPORT
uint32_t rbsetup_get_io_buf_size(void) {
    return MAX_PATH_BUF;
}

WASM_EXPORT
uint32_t rbsetup_get_path_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_path_buf;
}

WASM_EXPORT
uint32_t rbsetup_get_path_len(void) {
    return g_path_len;
}

WASM_EXPORT
uint32_t rbsetup_get_flags_lo(void) {
    return g_flags_lo;
}

WASM_EXPORT
uint32_t rbsetup_get_flags_hi(void) {
    return g_flags_hi;
}

WASM_EXPORT
void rbsetup_set_flags_lo(uint32_t mask) {
    g_flags_lo |= mask;
}

WASM_EXPORT
void rbsetup_clear_flags_lo(uint32_t mask) {
    g_flags_lo &= ~mask;
}

WASM_EXPORT
void rbsetup_set_flags_hi(uint32_t mask) {
    g_flags_hi |= mask;
}

WASM_EXPORT
void rbsetup_clear_flags_hi(uint32_t mask) {
    g_flags_hi &= ~mask;
}

WASM_EXPORT
void rbsetup_set_arch(uint32_t arch) {
    set_arch_internal(arch);
}

WASM_EXPORT
uint32_t rbsetup_get_arch(void) {
    return g_arch;
}

WASM_EXPORT
uint32_t rbsetup_get_wm_start_setup(void) {
    return WM_STARTSETUP;
}

/* Load string from g_io_buf into an OPTIONS string slot (rbsetup.h). */
WASM_EXPORT
uint32_t rbsetup_load_path(uint32_t slot, uint32_t len) {
    if (len > MAX_PATH_BUF) {
        len = MAX_PATH_BUF;
    }
    switch (slot) {
    case PATH_SLOT_IMIRROR:
        return copy_cstr(g_imirror_path, MAX_IMIRROR_PATH, g_io_buf, len);
    case PATH_SLOT_SOURCE:
        return copy_cstr(g_source_path, MAX_PATH_BUF, g_io_buf, len);
    case PATH_SLOT_INSTALL_NAME:
        return copy_cstr(g_install_name, MAX_INSTALL_NAME, g_io_buf, len);
    case PATH_SLOT_LANGUAGE:
        return copy_cstr(g_language, MAX_LANG_BUF, g_io_buf, len);
    case PATH_SLOT_TFTPD_DIR:
        return copy_cstr(g_tftpd_dir, MAX_TFTPD_DIR, g_io_buf, len);
    case PATH_SLOT_REMBOOT_DIR:
        return copy_cstr(g_remboot_dir, MAX_REMBOOT_DIR, g_io_buf, len);
    case PATH_SLOT_DESCRIPTION:
        return copy_cstr(g_description, MAX_DESC_BUF, g_io_buf, len);
    case PATH_SLOT_HELPTEXT:
        return copy_cstr(g_helptext, MAX_HELPTEXT_BUF, g_io_buf, len);
    default:
        return 0u;
    }
}

/* GetSetRanFlag() from utils.cpp */
WASM_EXPORT
uint32_t rbsetup_set_ran_flag(uint32_t b_clear) {
    g_ran_flag = (b_clear == 0u) ? 1u : 0u;
    return RB_S_OK;
}

WASM_EXPORT
uint32_t rbsetup_query_ran_flag(void) {
    return (g_ran_flag == 1u) ? RB_S_OK : RB_E_FAIL;
}

/* ---------- Installation checks (check.cpp) ---------- */

WASM_EXPORT
uint32_t rbsetup_check_directory_tree(void) {
    /* check.cpp CheckDirectoryTree() */
    uint32_t required = OPT_IMIRROR_DIRECTORY
                      | OPT_IMIRROR_SHARE_FOUND
                      | OPT_DIRECTORY_TREE_EXISTS
                      | OPT_OSCHOOSER_DIRECTORY
                      | OPT_OSCHOOSER_TREE_EXISTS;
    if ((g_flags_lo & required) == required) {
        return RB_S_OK;
    }
    return RB_S_FALSE;
}

WASM_EXPORT
uint32_t rbsetup_check_binl(uint32_t started) {
    /* check.cpp CheckBINL() */
    if ((g_flags_lo & OPT_BINL_SCP_FOUND) == 0u) {
        return RB_S_FALSE;
    }
    if ((g_flags_lo & OPT_BINL_FILES_FOUND) != 0u
        && (g_flags_lo & OPT_BINL_SERVICE_INSTALLED) != 0u
        && started != 0u) {
        return RB_S_OK;
    }
    return RB_S_FALSE;
}

WASM_EXPORT
uint32_t rbsetup_check_tftpd(uint32_t started) {
    /* check.cpp CheckTFTPD() */
    if ((g_flags_lo & OPT_TFTPD_DIRECTORY_FOUND) != 0u
        && (g_flags_lo & OPT_TFTPD_FILES_FOUND) != 0u
        && (g_flags_lo & OPT_TFTPD_SERVICE_INSTALLED) != 0u
        && started != 0u) {
        return RB_S_OK;
    }
    return RB_S_FALSE;
}

WASM_EXPORT
uint32_t rbsetup_check_sis(uint32_t started) {
    /* check.cpp CheckSIS() */
    if ((g_flags_lo & OPT_SIS_VOLUME_CREATED) != 0u
        && (g_flags_lo & OPT_SIS_FILES_FOUND) != 0u
        && (g_flags_lo & OPT_SIS_SERVICE_INSTALLED) != 0u
        && started != 0u) {
        return RB_S_OK;
    }
    return RB_S_FALSE;
}

WASM_EXPORT
uint32_t rbsetup_check_groveler(uint32_t started) {
    /* check.cpp CheckSISGroveler() */
    if ((g_flags_lo & OPT_GROVELER_FILES_FOUND) != 0u
        && (g_flags_lo & OPT_GROVELER_SERVICE_INSTALLED) != 0u
        && started != 0u) {
        return RB_S_OK;
    }
    return RB_S_FALSE;
}

WASM_EXPORT
uint32_t rbsetup_check_regsrv_dlls(void) {
    /* check.cpp CheckRegSrvDlls() */
    if ((g_flags_lo & OPT_REGSRV_DLLS_FILES_FOUND) != 0u
        && (g_flags_lo & OPT_REGSRV_DLLS_REGISTERED) != 0u) {
        return RB_S_OK;
    }
    return RB_S_FALSE;
}

WASM_EXPORT
uint32_t rbsetup_check_registry(void) {
    /* check.cpp CheckRegistry() */
    return ((g_flags_lo & OPT_REGISTRY_INTACT) != 0u) ? RB_S_OK : RB_S_FALSE;
}

WASM_EXPORT
uint32_t rbsetup_check_oschooser(void) {
    /* check.cpp CheckOSChooser() */
    if ((g_flags_lo & OPT_OSCHOOSER_DIRECTORY) == 0u
        || (g_flags_lo & OPT_OSCHOOSER_INSTALLED) == 0u) {
        return RB_S_FALSE;
    }
    if ((g_flags_hi & OPT_LANGUAGE_SET) == 0u) {
        return RB_S_OK;
    }
    if ((g_flags_lo & OPT_OSCHOOSER_SCREENS_DIR) != 0u
        && (g_flags_lo & OPT_OSCHOOSER_SCREENS) != 0u) {
        return RB_S_OK;
    }
    return RB_S_FALSE;
}

WASM_EXPORT
uint32_t rbsetup_check_paranoid(void) {
    /*
     * check.cpp Paranoid():
     * Ensure TFTPD's Directory registry value matches the IMIRROR share path.
     * On mismatch, clear fTFTPDDirectoryFound to force registry update.
     */
    if ((g_flags_lo & OPT_IMIRROR_DIRECTORY) != 0u
        && (g_flags_lo & OPT_TFTPD_DIRECTORY_FOUND) != 0u) {
        if (ascii_icmp_cstr(g_imirror_path, g_tftpd_dir, MAX_IMIRROR_PATH) != 0) {
            g_flags_lo &= ~OPT_TFTPD_DIRECTORY_FOUND;
            return RB_S_FALSE;
        }
    }
    return RB_S_OK;
}

WASM_EXPORT
uint32_t rbsetup_check_server_version(
    uint32_t srv_major,
    uint32_t srv_minor,
    uint32_t srv_build,
    uint32_t req_major,
    uint32_t req_minor,
    uint32_t req_build,
    uint32_t sp_match
) {
    /* check.cpp CheckServerVersion() */
    if (srv_major >= req_major
        && srv_minor >= req_minor
        && srv_build >= req_build
        && sp_match != 0u) {
        g_flags_lo |= OPT_SERVER_COMPATIBLE;
        return RB_S_OK;
    }
    g_flags_lo &= ~OPT_SERVER_COMPATIBLE;
    return RB_E_FAIL;
}

WASM_EXPORT
uint32_t rbsetup_check_installation(
    uint32_t binl_started,
    uint32_t tftpd_started,
    uint32_t sis_started,
    uint32_t groveler_started
) {
    /* check.cpp CheckInstallation() */
    uint32_t broke = 0u;
    uint32_t failed = 0u;
    uint32_t hr;

    g_flags_hi |= OPT_ALREADY_CHECKED;

    if ((g_flags_lo & OPT_SERVER_COMPATIBLE) == 0u) {
        broke = 1u;
        goto done;
    }

    if ((g_flags_hi & OPT_REMBOOT_DIRECTORY) == 0u) {
        failed = 1u;
    }

    hr = rbsetup_check_directory_tree();
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

    hr = rbsetup_check_binl(binl_started);
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

    hr = rbsetup_check_tftpd(tftpd_started);
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

    hr = rbsetup_check_sis(sis_started);
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

    hr = rbsetup_check_groveler(groveler_started);
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

    hr = rbsetup_check_regsrv_dlls();
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

    hr = rbsetup_check_registry();
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

    hr = rbsetup_check_oschooser();
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

    hr = rbsetup_check_paranoid();
    if (hr == RB_S_FALSE) {
        failed = 1u;
    }

done:
    if (broke != 0u) {
        g_flags_hi |= OPT_PROBLEM_DETECTED;
        return RB_E_FAIL;
    }
    if (failed != 0u) {
        g_flags_hi |= OPT_PROBLEM_DETECTED;
        return RB_S_FALSE;
    }
    g_flags_hi &= ~OPT_PROBLEM_DETECTED;
    return RB_S_OK;
}

/* ---------- Setup phase state machine (setup.h) ---------- */

WASM_EXPORT
uint32_t rbsetup_phase_get(void) {
    return g_phase;
}

WASM_EXPORT
uint32_t rbsetup_phase_get_last_hr(void) {
    return g_last_hr;
}

WASM_EXPORT
uint32_t rbsetup_phase_is_done(void) {
    return (g_phase == PHASE_COMPLETE || g_phase == PHASE_FAILED) ? 1u : 0u;
}

WASM_EXPORT
uint32_t rbsetup_phase_start(void) {
    g_last_hr = RB_S_OK;
    g_flags_hi &= ~(OPT_ABORT | OPT_ERROR);
    if ((g_flags_hi & OPT_UPGRADE) != 0u) {
        /* rbsetup.h: upgrade during OCM only calls CopyServerFiles() */
        g_phase = PHASE_COPY_SERVER_FILES;
    } else {
        g_phase = PHASE_CHECK_INSTALLATION;
    }
    return g_phase;
}

WASM_EXPORT
uint32_t rbsetup_phase_abort(void) {
    g_flags_hi |= OPT_ABORT;
    g_last_hr = RB_E_FAIL;
    g_phase = PHASE_FAILED;
    return g_phase;
}

WASM_EXPORT
uint32_t rbsetup_phase_advance(uint32_t step_hr) {
    g_last_hr = step_hr;

    if (g_phase == PHASE_COMPLETE || g_phase == PHASE_FAILED || g_phase == PHASE_IDLE) {
        return g_phase;
    }

    if ((step_hr & 0x80000000u) != 0u) {
        g_flags_hi |= OPT_ERROR;
        g_phase = PHASE_FAILED;
        return g_phase;
    }

    /* Upgrade path only executes CopyServerFiles() (rbsetup.h) */
    if ((g_flags_hi & OPT_UPGRADE) != 0u && g_phase == PHASE_COPY_SERVER_FILES) {
        g_phase = PHASE_COMPLETE;
        return g_phase;
    }

    g_phase = g_phase + 1u;

    /* Skip AuthorizeDhcp when fDontAuthorizeDhcp is set (rbsetup.h / dhcp.cpp) */
    if (g_phase == PHASE_AUTHORIZE_DHCP && (g_flags_hi & OPT_DONT_AUTHORIZE_DHCP) != 0u) {
        g_phase = PHASE_START_SERVICES;
    }

    if (g_phase > PHASE_COMPLETE) {
        g_phase = PHASE_COMPLETE;
    }
    return g_phase;
}

/* ---------- Automate / SIF answer-file validation (automate.cpp) ---------- */

static void strip_source_trailing_and_arch(void) {
    /*
     * automate.cpp lines 135-160:
     * Remove any trailing backslash, then strip trailing \i386 or \ia64
     * while guarding against underflow (pathlen > archlen).
     */
    uint32_t pathlen = cstr_len(g_source_path, MAX_PATH_BUF);
    const uint8_t suffix_x86[5]  = { '\\', 'i', '3', '8', '6' };
    const uint8_t suffix_ia64[5] = { '\\', 'i', 'a', '6', '4' };
    const uint8_t *suffix = (g_arch == PROCESSOR_ARCHITECTURE_INTEL) ? suffix_x86 : suffix_ia64;
    const uint32_t archlen = 5u;

    if (pathlen > 0u && g_source_path[pathlen - 1u] == (uint8_t)'\\') {
        g_source_path[pathlen - 1u] = 0u;
        pathlen -= 1u;
    }

    if (pathlen > archlen
        && ascii_icmp(&g_source_path[pathlen - archlen], archlen, suffix, archlen) == 0) {
        g_source_path[pathlen - archlen] = 0u;
    }
}

WASM_EXPORT
void rbsetup_automate_reset(void) {
    g_auto_req_mask = 0u;
    g_flags_hi &= ~(OPT_AUTOMATED | OPT_LANGUAGE_OVERRIDE | OPT_NEW_OS);
    g_flags_lo &= ~(OPT_SCREEN_LEAVE_ALONE | OPT_SCREEN_OVERWRITE | OPT_SCREEN_SAVE_OLD);
}

/* Reads value from g_io_buf[0..len). */
WASM_EXPORT
uint32_t rbsetup_automate_set_field(uint32_t field_id, uint32_t len) {
    const uint8_t kw_overwrite[9] = { 'o', 'v', 'e', 'r', 'w', 'r', 'i', 't', 'e' };
    const uint8_t kw_backup[6]    = { 'b', 'a', 'c', 'k', 'u', 'p' };
    const uint8_t kw_ia64[4]      = { 'i', 'a', '6', '4' };
    const uint8_t kw_x86[3]       = { 'x', '8', '6' };

    if (len > MAX_PATH_BUF) {
        len = MAX_PATH_BUF;
    }

    switch (field_id) {
    case AUTO_FIELD_ROOT_DIR:
        if (len == 0u || g_io_buf[0] == 0u) {
            return RB_ERROR_INVALID_PARAM;
        }
        copy_cstr(g_imirror_path, MAX_IMIRROR_PATH, g_io_buf, len);
        g_flags_lo |= OPT_IMIRROR_DIRECTORY;
        g_auto_req_mask |= AUTO_REQ_ROOT_DIR;
        return RB_ERROR_SUCCESS;

    case AUTO_FIELD_SOURCE:
        if (len == 0u || g_io_buf[0] == 0u) {
            return RB_ERROR_INVALID_PARAM;
        }
        copy_cstr(g_source_path, MAX_PATH_BUF, g_io_buf, len);
        g_auto_req_mask |= AUTO_REQ_SOURCE;
        return RB_ERROR_SUCCESS;

    case AUTO_FIELD_DIRECTORY:
        if (len == 0u || g_io_buf[0] == 0u) {
            return RB_ERROR_INVALID_PARAM;
        }
        copy_cstr(g_install_name, MAX_INSTALL_NAME, g_io_buf, len);
        g_auto_req_mask |= AUTO_REQ_DIRECTORY;
        return RB_ERROR_SUCCESS;

    case AUTO_FIELD_DESCRIPTION:
        if (len == 0u || g_io_buf[0] == 0u) {
            return RB_ERROR_INVALID_PARAM;
        }
        copy_cstr(g_description, MAX_DESC_BUF, g_io_buf, len);
        g_flags_hi |= OPT_RETRIEVED_WKS_STRING;
        g_auto_req_mask |= AUTO_REQ_DESCRIPTION;
        return RB_ERROR_SUCCESS;

    case AUTO_FIELD_HELP_TEXT:
        if (len == 0u || g_io_buf[0] == 0u) {
            return RB_ERROR_INVALID_PARAM;
        }
        copy_cstr(g_helptext, MAX_HELPTEXT_BUF, g_io_buf, len);
        g_auto_req_mask |= AUTO_REQ_HELP_TEXT;
        return RB_ERROR_SUCCESS;

    case AUTO_FIELD_LANGUAGE:
        if (len != 0u && g_io_buf[0] != 0u) {
            copy_cstr(g_language, MAX_LANG_BUF, g_io_buf, len);
            g_flags_hi |= (OPT_LANGUAGE_SET | OPT_LANGUAGE_OVERRIDE);
        }
        return RB_ERROR_SUCCESS;

    case AUTO_FIELD_SCREENS:
        g_flags_lo &= ~(OPT_SCREEN_LEAVE_ALONE | OPT_SCREEN_OVERWRITE | OPT_SCREEN_SAVE_OLD);
        if (len == 9u && ascii_icmp(g_io_buf, len, kw_overwrite, 9u) == 0) {
            g_flags_lo |= OPT_SCREEN_OVERWRITE;
        } else if (len == 6u && ascii_icmp(g_io_buf, len, kw_backup, 6u) == 0) {
            g_flags_lo |= OPT_SCREEN_SAVE_OLD;
        } else {
            g_flags_lo |= OPT_SCREEN_LEAVE_ALONE;
        }
        return RB_ERROR_SUCCESS;

    case AUTO_FIELD_ARCHITECTURE:
        if (len == 4u && ascii_icmp(g_io_buf, len, kw_ia64, 4u) == 0) {
            set_arch_internal(PROCESSOR_ARCHITECTURE_IA64);
        } else if (len == 3u && ascii_icmp(g_io_buf, len, kw_x86, 3u) == 0) {
            set_arch_internal(PROCESSOR_ARCHITECTURE_INTEL);
        }
        return RB_ERROR_SUCCESS;

    default:
        return RB_ERROR_INVALID_PARAM;
    }
}

WASM_EXPORT
uint32_t rbsetup_automate_validate(void) {
    /* automate.cpp GetAutomatedOptions() */
    if ((g_auto_req_mask & AUTO_REQ_ALL) != AUTO_REQ_ALL) {
        return RB_E_FAIL;
    }

    if ((g_flags_lo & (OPT_SCREEN_OVERWRITE | OPT_SCREEN_SAVE_OLD)) == 0u) {
        g_flags_lo |= OPT_SCREEN_LEAVE_ALONE;
    }

    strip_source_trailing_and_arch();
    g_flags_hi |= (OPT_NEW_OS | OPT_AUTOMATED);
    return RB_S_OK;
}

/* Copy normalized g_source_path into g_path_buf for inspection. */
WASM_EXPORT
uint32_t rbsetup_get_source_path(void) {
    g_path_len = copy_cstr(g_path_buf, MAX_PATH_BUF, g_source_path, cstr_len(g_source_path, MAX_PATH_BUF));
    return g_path_len;
}

/*
 * utils.cpp CheckImageSource():
 * For a valid full (non-upgrade) PID in setupp.ini [Pid] ExtraData (14 bytes),
 * bytes [3] and [5] must both be odd.
 */
WASM_EXPORT
uint32_t rbsetup_validate_pid_extradata(uint32_t len) {
    if (len < PID_EXTRADATA_LEN) {
        return RB_E_FAIL;
    }
    if (((g_io_buf[3] & 1u) == 0u) || ((g_io_buf[5] & 1u) == 0u)) {
        return RB_E_FAIL;
    }
    return RB_S_OK;
}

/* ---------- DHCP authorization state checks (dhcp.cpp) ---------- */

WASM_EXPORT
void rbsetup_dhcp_reset(void) {
    uint32_t i;
    g_dhcp_auth_count = 0u;
    g_dhcp_local_count = 0u;
    for (i = 0u; i < DHCP_MAX_AUTHORIZED; i++) {
        g_dhcp_auth_ips[i] = 0u;
    }
    for (i = 0u; i < DHCP_MAX_LOCAL; i++) {
        g_dhcp_local_ips[i] = 0u;
    }
}

WASM_EXPORT
uint32_t rbsetup_dhcp_add_authorized(uint32_t ip) {
    uint32_t i;
    for (i = 0u; i < g_dhcp_auth_count; i++) {
        if (g_dhcp_auth_ips[i] == ip) {
            return RB_ERROR_SUCCESS;
        }
    }
    if (g_dhcp_auth_count >= DHCP_MAX_AUTHORIZED) {
        return RB_ERROR_MORE_DATA;
    }
    g_dhcp_auth_ips[g_dhcp_auth_count++] = ip;
    return RB_ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t rbsetup_dhcp_add_local(uint32_t ip) {
    if (g_dhcp_local_count >= DHCP_MAX_LOCAL) {
        return RB_ERROR_MORE_DATA;
    }
    g_dhcp_local_ips[g_dhcp_local_count++] = ip;
    return RB_ERROR_SUCCESS;
}

WASM_EXPORT
uint32_t rbsetup_dhcp_is_ip_authorized(uint32_t ip) {
    uint32_t i;
    for (i = 0u; i < g_dhcp_auth_count; i++) {
        if (g_dhcp_auth_ips[i] == ip) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t rbsetup_dhcp_get_authorized_count(void) {
    return g_dhcp_auth_count;
}

WASM_EXPORT
uint32_t rbsetup_dhcp_get_authorized_at(uint32_t index) {
    if (index >= g_dhcp_auth_count) {
        return 0u;
    }
    return g_dhcp_auth_ips[index];
}

/*
 * dhcp.cpp AuthorizeDhcp():
 * For each local IP not in the authorized server list, authorize it.
 * Returns the count of newly authorized IPs, or 0xFFFFFFFFu on error.
 */
WASM_EXPORT
uint32_t rbsetup_dhcp_authorize_all(void) {
    uint32_t i;
    uint32_t added = 0u;

    if ((g_flags_hi & OPT_DONT_AUTHORIZE_DHCP) != 0u) {
        return 0u;
    }

    for (i = 0u; i < g_dhcp_local_count; i++) {
        uint32_t ip = g_dhcp_local_ips[i];
        if (rbsetup_dhcp_is_ip_authorized(ip) == 0u) {
            if (rbsetup_dhcp_add_authorized(ip) != RB_ERROR_SUCCESS) {
                return 0xFFFFFFFFu;
            }
            added++;
        }
    }
    return added;
}

/* ---------- REMINST share and directory path formatting ---------- */

/* rbsetup.h: X:\IntelliMirror\Setup\<Lang>\Images\<Install> */
WASM_EXPORT
uint32_t rbsetup_format_install_path(void) {
    static const uint8_t s_setup[]  = "\\Setup\\";
    static const uint8_t s_images[] = "\\Images\\";
    uint32_t pos = 0u;

    pos = path_append_bytes(pos, g_imirror_path, cstr_len(g_imirror_path, MAX_IMIRROR_PATH));
    pos = path_concat(pos, s_setup, 7u);
    pos = path_append_bytes(pos, g_language, cstr_len(g_language, MAX_LANG_BUF));
    pos = path_concat(pos, s_images, 8u);
    pos = path_append_bytes(pos, g_install_name, cstr_len(g_install_name, MAX_INSTALL_NAME));
    g_path_len = pos;
    return pos;
}

/* check.cpp: X:\IntelliMirror\OSChooser */
WASM_EXPORT
uint32_t rbsetup_format_oschooser_path(void) {
    static const uint8_t s_osc[] = "\\OSChooser";
    uint32_t pos = 0u;

    pos = path_append_bytes(pos, g_imirror_path, cstr_len(g_imirror_path, MAX_IMIRROR_PATH));
    pos = path_concat(pos, s_osc, 10u);
    g_path_len = pos;
    return pos;
}

/* check.cpp CheckOSChooser(): X:\IntelliMirror\OSChooser\<Lang> */
WASM_EXPORT
uint32_t rbsetup_format_oschooser_screens_path(void) {
    uint32_t pos = rbsetup_format_oschooser_path();
    pos = path_concat(pos, g_language, cstr_len(g_language, MAX_LANG_BUF));
    g_path_len = pos;
    return pos;
}

/* check.cpp CheckSIS(): <volume>\SIS Common Store */
WASM_EXPORT
uint32_t rbsetup_format_sis_store_path(uint32_t drive_letter) {
    static const uint8_t s_sis[] = ":\\SIS Common Store";
    uint32_t pos = 0u;
    uint8_t ch = (uint8_t)(drive_letter & 0xFFu);

    if (ch >= (uint8_t)'a' && ch <= (uint8_t)'z') {
        ch = (uint8_t)(ch - 32u);
    }
    if (ch < (uint8_t)'A' || ch > (uint8_t)'Z') {
        g_path_buf[0] = 0u;
        g_path_len = 0u;
        return 0u;
    }
    g_path_buf[pos++] = ch;
    pos = path_append_bytes(pos, s_sis, 18u);
    g_path_len = pos;
    return pos;
}

/* check.cpp CheckFirstInstall(): <windir>\System32\REMINST (windir in g_io_buf) */
WASM_EXPORT
uint32_t rbsetup_format_remboot_dir(uint32_t windir_len) {
    static const uint8_t s_reminst[] = "\\System32\\REMINST";
    uint32_t pos = 0u;

    if (windir_len > MAX_PATH_BUF) {
        windir_len = MAX_PATH_BUF;
    }
    pos = path_append_bytes(pos, g_io_buf, windir_len);
    pos = path_concat(pos, s_reminst, 17u);
    g_path_len = pos;
    return pos;
}

/* utils.cpp CheckImageSource(): <SourcePath>\<arch>\txtsetup.sif */
WASM_EXPORT
uint32_t rbsetup_format_txtsetup_path(void) {
    static const uint8_t s_txtsetup[] = "txtsetup.sif";
    uint32_t pos = 0u;

    pos = path_append_bytes(pos, g_source_path, cstr_len(g_source_path, MAX_PATH_BUF));
    pos = path_concat(pos, g_arch_str, cstr_len(g_arch_str, MAX_ARCH_STR));
    pos = path_concat(pos, s_txtsetup, 12u);
    g_path_len = pos;
    return pos;
}

/* utils.cpp RetrieveWorkstationLanguageFromHive(): <SourcePath>\<arch>\hivesys.inf */
WASM_EXPORT
uint32_t rbsetup_format_hivesys_path(void) {
    static const uint8_t s_hivesys[] = "hivesys.inf";
    uint32_t pos = 0u;

    pos = path_append_bytes(pos, g_source_path, cstr_len(g_source_path, MAX_PATH_BUF));
    pos = path_concat(pos, g_arch_str, cstr_len(g_arch_str, MAX_ARCH_STR));
    pos = path_concat(pos, s_hivesys, 11u);
    g_path_len = pos;
    return pos;
}

/* utils.cpp GetHelpAndDescriptionTextFromSif(): <SourcePath>\ristndrd.sif */
WASM_EXPORT
uint32_t rbsetup_format_ristndrd_path(void) {
    static const uint8_t s_ristndrd[] = "ristndrd.sif";
    uint32_t pos = 0u;

    pos = path_append_bytes(pos, g_source_path, cstr_len(g_source_path, MAX_PATH_BUF));
    pos = path_concat(pos, s_ristndrd, 12u);
    g_path_len = pos;
    return pos;
}
