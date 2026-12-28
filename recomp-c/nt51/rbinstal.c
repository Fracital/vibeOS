/*
 * Standalone freestanding C->WASM port of core NT 5.1 Remote Boot Image
 * Installer (rbinstal) state machine, path construction, image metadata
 * validation, SIF template formatting, layout/list helpers, and error mapping.
 *
 * Grounded in /home/dev/src/NT5.1/Source/XPSP1/NT/base/remoteboot/rbinstal/:
 *   rbinstal.h   - OPTIONS bitfields, WM_STARTSETUP, WMX_FORCEDREPAINT
 *   setup.h      - Setup phase entry points
 *   setup.cpp    - CreateDirectories, FilenameOnly, CopyFilesCallback,
 *                  LayoutToDoubleNullList, SemiColonToDoubleNullList,
 *                  CopyFiles, ModifyRegistry, StartRemoteBootServices,
 *                  CreateRemoteBootShare
 *   utils.cpp    - SMALL_BUFFER_SIZE, message/error helpers
 *   dialogs.h    - Wizard dialog page procs
 *   dialogs.cpp  - CheckDirectory, VerifyCancel, wizard navigation
 *   main.cpp     - NUMBER_OF_PAGES, InitSetupPages order, InitializeOptions
 *   resource.h   - IDS_* and IDD_* constants
 *   rbinstal.rc  - Default strings, paths, service names, share name
 *   selfreg.inf  - TFTPD Parameters\Directory REG_EXPAND_SZ value
 *
 * Freestanding constraints:
 *   - No heap, no libc, no imports, no 64-bit multiplies (__multi3).
 *   - All copies and scans use static byte loops.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from rbinstal.h / main.cpp / utils.cpp ---- */

#define RB_MAX_PATH             260u
#define RB_SMALL_BUFFER_SIZE    256u
#define RB_OUTPUT_BUF_SIZE      1024u
#define RB_SCRATCH_BUF_SIZE     512u
#define RB_LANG_BUF_SIZE        16u
#define RB_NUMBER_OF_PAGES      10u

/* WM_USER = 0x0400 */
#define RB_WM_STARTSETUP        0x0600u  /* rbinstal.h: WM_USER + 0x200 */
#define RB_WMX_FORCEDREPAINT    0x0610u  /* rbinstal.h: WM_USER + 0x210 */

/* OPTIONS bitflags (rbinstal.h) */
#define RB_OPT_ACCEPT_EULA      0x01u
#define RB_OPT_CREATE_DIRECTORY 0x02u
#define RB_OPT_ERROR            0x04u
#define RB_OPT_ABORT            0x08u
#define RB_OPT_INTEL            0x10u
#define RB_OPT_ALPHA            0x20u
#define RB_OPT_KNOW_RB_DIR      0x40u

/* Architecture selectors (setup.cpp / rbinstal.rc) */
#define RB_ARCH_NONE            0u
#define RB_ARCH_INTEL           1u  /* i386 */
#define RB_ARCH_ALPHA           2u  /* alpha */

/* Dialog resource IDs (resource.h) */
#define RB_IDD_WELCOME          101u
#define RB_IDD_FINISH           102u
#define RB_IDD_SETUPDIR         103u
#define RB_IDD_INFO             104u
#define RB_IDD_SETUP            105u
#define RB_IDD_RBDIRECTORY      106u
#define RB_IDD_OS               107u
#define RB_IDD_SETUPFAILED      108u

/* Wizard button masks (prsht.h PSWIZB_*) */
#define RB_WIZB_BACK            0x01u
#define RB_WIZB_NEXT            0x02u
#define RB_WIZB_FINISH          0x04u

/* String resource IDs (resource.h) */
#define RB_IDS_DEFAULTPATH          6u
#define RB_IDS_CREATEDIRTEXT        8u
#define RB_IDS_DIRDOESNOTEXISTTEXT  10u
#define RB_IDS_SETUP                13u
#define RB_IDS_IMAGES               14u
#define RB_IDS_ERROR                15u
#define RB_IDS_DEFAULTSETUP         17u
#define RB_IDS_NTSETUPINFFILENAME   18u
#define RB_IDS_INVALIDSOURCETEXT    21u
#define RB_IDS_INTELPATH            22u
#define RB_IDS_ABORTING             23u
#define RB_IDS_ERROR_START_SERVICE  29u
#define RB_IDS_REGISTRYFAILEDTEXT   31u
#define RB_IDS_TFTPD                33u
#define RB_IDS_BINL                 35u
#define RB_IDS_REMOTEBOOTSHARENAME  38u
#define RB_IDS_SHAREERRORTEXT       40u
#define RB_IDS_FILESTOBECOPIED      43u
#define RB_IDS_MUSTSELECTTEXT       48u
#define RB_IDS_ALPHAPATH            49u
#define RB_IDS_TEMPLATEPATH         50u
#define RB_IDS_TEMPLATEFILES_INTEL  51u

/* File copy callback notifications & return codes (setup.cpp) */
#define RB_SPFILENOTIFY_STARTCOPY   0x000Bu
#define RB_SPFILENOTIFY_ENDCOPY     0x000Cu
#define RB_FILEOP_ABORT             0u
#define RB_FILEOP_DOIT              1u

/* Error / status codes (setup.cpp / dialogs.cpp) */
#define RB_S_OK                         0x00000000u
#define RB_E_FAIL                       0x80004005u
#define RB_ERROR_FILE_NOT_FOUND         2u
#define RB_ERROR_SERVICE_ALREADY_RUN    1056u
#define RB_ERROR_CANCELLED              1223u
#define RB_NERR_SUCCESS                 0u
#define RB_NERR_DUPLICATE_SHARE         2118u

/* Registry and share constants (selfreg.inf / setup.cpp) */
#define RB_REG_EXPAND_SZ        0x00020000u
#define RB_STYPE_DISKTREE       0u
#define RB_ACCESS_ALL           0x7Fu

/* Mapped status result codes returned by rb_map_error_status */
#define RB_STATUS_OK            0u
#define RB_STATUS_IGNORED_OK    1u
#define RB_STATUS_ABORTED       2u
#define RB_STATUS_DIR_MISSING   3u
#define RB_STATUS_FAILED        4u

/* Image validation result codes */
#define RB_IMG_OK               0u
#define RB_IMG_BAD_VERSION      1u
#define RB_IMG_BAD_BUILD        2u
#define RB_IMG_BAD_ARCH         3u
#define RB_IMG_UNSUPPORTED_SKU  4u

/* ---- Static state (no heap) ---- */

typedef struct {
    uint32_t options_flags;
    uint32_t current_page;
    uint32_t last_error;
    uint32_t last_status;
    uint32_t n_copied;
    uint32_t n_to_be_copied;
    uint32_t progress_permille;
    uint32_t output_len;
    uint8_t  remote_boot_path[RB_MAX_PATH];
    uint8_t  source_path[RB_MAX_PATH];
    uint8_t  os_name[RB_MAX_PATH];
    uint8_t  images_path[RB_MAX_PATH];
    uint8_t  setup_path[RB_MAX_PATH];
    uint8_t  lang_tag[RB_LANG_BUF_SIZE];
    uint8_t  output_buf[RB_OUTPUT_BUF_SIZE];
    uint8_t  scratch_buf[RB_SCRATCH_BUF_SIZE];
} rb_state_t;

static rb_state_t g_rb;

/* ---- Static string literals from rbinstal.rc ---- */

static const uint8_t s_default_rb_path[]   = "C:\\RemoteBoot";
static const uint8_t s_default_os_name[]   = "NT 5.0 Workstation";
static const uint8_t s_default_lang[]      = "enu";
static const uint8_t s_dir_setup[]         = "setup";
static const uint8_t s_dir_images[]        = "images";
static const uint8_t s_dir_templates[]     = "templates";
static const uint8_t s_dir_intel[]         = "i386";
static const uint8_t s_dir_alpha[]         = "alpha";
static const uint8_t s_layout_inf[]        = "layout.inf";
static const uint8_t s_share_name[]        = "RemoteBoot";
static const uint8_t s_svc_tftpd[]         = "tftpd";
static const uint8_t s_svc_binl[]          = "binlsvc";
static const uint8_t s_tpl_intel[]         = "Compaq.sif";
static const uint8_t s_files_to_copy[]     =
    "dosnet.inf;system32\\ntdll.dll,ntdll.dll;system32\\smss.exe,usetup.exe;"
    "setupldr.exe;startrom.com;osloader.exe";

/* ---- Freestanding byte/string helpers ---- */

static void rb_zero(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t rb_cstr_len(const uint8_t *s) {
    uint32_t n = 0u;
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

static uint32_t rb_copy_bounded(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_len) {
    uint32_t i;
    uint32_t n = src_len;
    if (dst_cap == 0u) {
        return 0u;
    }
    if (n >= dst_cap) {
        n = dst_cap - 1u;
    }
    for (i = 0; i < n; i++) {
        if (src[i] == 0u) {
            break;
        }
        dst[i] = src[i];
    }
    dst[i] = 0u;
    return i;
}

static uint32_t rb_append_bytes(uint8_t *dst, uint32_t dst_cap, uint32_t pos, const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (pos >= dst_cap) {
        return pos;
    }
    for (i = 0; i < len && (pos + 1u) < dst_cap; i++) {
        if (src[i] == 0u) {
            break;
        }
        dst[pos++] = src[i];
    }
    dst[pos] = 0u;
    return pos;
}

static uint32_t rb_append_cstr(uint8_t *dst, uint32_t dst_cap, uint32_t pos, const uint8_t *src) {
    return rb_append_bytes(dst, dst_cap, pos, src, rb_cstr_len(src));
}

static uint32_t rb_append_char(uint8_t *dst, uint32_t dst_cap, uint32_t pos, uint8_t ch) {
    if ((pos + 1u) < dst_cap) {
        dst[pos++] = ch;
        dst[pos] = 0u;
    }
    return pos;
}

static uint32_t rb_append_sep_if_needed(uint8_t *dst, uint32_t dst_cap, uint32_t pos) {
    if (pos > 0u && dst[pos - 1u] != (uint8_t)'\\') {
        pos = rb_append_char(dst, dst_cap, pos, (uint8_t)'\\');
    }
    return pos;
}

static uint32_t rb_append_u32(uint8_t *dst, uint32_t dst_cap, uint32_t pos, uint32_t val) {
    uint8_t tmp[12];
    uint32_t n = 0u;
    if (val == 0u) {
        return rb_append_char(dst, dst_cap, pos, (uint8_t)'0');
    }
    while (val > 0u && n < 12u) {
        tmp[n++] = (uint8_t)('0' + (val % 10u));
        val /= 10u;
    }
    while (n > 0u) {
        n--;
        pos = rb_append_char(dst, dst_cap, pos, tmp[n]);
    }
    return pos;
}

/* ---- Exported API ---- */

WASM_EXPORT uint32_t rb_get_version(void) {
    /* NT 5.1 (XP SP1) rbinstal port identifier: 0x05010001 */
    return 0x05010001u;
}

WASM_EXPORT uint32_t rb_get_output_ptr(void) {
    return (uint32_t)(uintptr_t)g_rb.output_buf;
}

WASM_EXPORT uint32_t rb_get_output_len(void) {
    return g_rb.output_len;
}

WASM_EXPORT uint32_t rb_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_rb.scratch_buf;
}

WASM_EXPORT uint32_t rb_get_images_path_ptr(void) {
    return (uint32_t)(uintptr_t)g_rb.images_path;
}

WASM_EXPORT uint32_t rb_get_setup_path_ptr(void) {
    return (uint32_t)(uintptr_t)g_rb.setup_path;
}

WASM_EXPORT uint32_t rb_get_last_error(void) {
    return g_rb.last_error;
}

WASM_EXPORT uint32_t rb_get_last_status(void) {
    return g_rb.last_status;
}

WASM_EXPORT uint32_t rb_get_options_flags(void) {
    return g_rb.options_flags;
}

WASM_EXPORT void rb_set_options_flags(uint32_t flags) {
    g_rb.options_flags = flags;
}

WASM_EXPORT uint32_t rb_get_page(void) {
    return g_rb.current_page;
}

WASM_EXPORT void rb_set_page(uint32_t page_id) {
    g_rb.current_page = page_id;
}

WASM_EXPORT uint32_t rb_get_progress_permille(void) {
    return g_rb.progress_permille;
}

WASM_EXPORT void rb_reset(void) {
    rb_zero((uint8_t *)&g_rb, (uint32_t)sizeof(g_rb));
    g_rb.current_page = RB_IDD_WELCOME;
    g_rb.options_flags = RB_OPT_INTEL;
    g_rb.last_error = RB_S_OK;
    g_rb.last_status = RB_STATUS_OK;
    (void)rb_copy_bounded(g_rb.remote_boot_path, RB_MAX_PATH,
                          s_default_rb_path, rb_cstr_len(s_default_rb_path));
    (void)rb_copy_bounded(g_rb.os_name, RB_MAX_PATH,
                          s_default_os_name, rb_cstr_len(s_default_os_name));
    (void)rb_copy_bounded(g_rb.lang_tag, RB_LANG_BUF_SIZE,
                          s_default_lang, rb_cstr_len(s_default_lang));
}

WASM_EXPORT uint32_t rb_set_remote_boot_path(uint32_t ptr, uint32_t len) {
    return rb_copy_bounded(g_rb.remote_boot_path, RB_MAX_PATH,
                           (const uint8_t *)(uintptr_t)ptr, len);
}

WASM_EXPORT uint32_t rb_set_source_path(uint32_t ptr, uint32_t len) {
    return rb_copy_bounded(g_rb.source_path, RB_MAX_PATH,
                           (const uint8_t *)(uintptr_t)ptr, len);
}

WASM_EXPORT uint32_t rb_set_os_name(uint32_t ptr, uint32_t len) {
    return rb_copy_bounded(g_rb.os_name, RB_MAX_PATH,
                           (const uint8_t *)(uintptr_t)ptr, len);
}

WASM_EXPORT uint32_t rb_set_lang(uint32_t ptr, uint32_t len) {
    return rb_copy_bounded(g_rb.lang_tag, RB_LANG_BUF_SIZE,
                           (const uint8_t *)(uintptr_t)ptr, len);
}

/*
 * Wizard button enable mask per dialog page (dialogs.cpp PSN_SETACTIVE).
 */
WASM_EXPORT uint32_t rb_get_wizard_buttons(uint32_t page_id) {
    switch (page_id) {
        case RB_IDD_WELCOME:
            return RB_WIZB_NEXT;
        case RB_IDD_RBDIRECTORY:
        case RB_IDD_OS:
        case RB_IDD_SETUPDIR:
        case RB_IDD_INFO:
            return RB_WIZB_BACK | RB_WIZB_NEXT;
        case RB_IDD_SETUP:
            return 0u;
        case RB_IDD_FINISH:
        case RB_IDD_SETUPFAILED:
            return RB_WIZB_FINISH;
        default:
            return 0u;
    }
}

/*
 * Wizard forward transition matching InitSetupPages() in main.cpp:
 *   WELCOME -> RBDIRECTORY -> OS -> SETUPDIR -> INFO -> SETUP -> FINISH
 * With validation from dialogs.cpp:
 *   - RBDIRECTORY requires non-empty path
 *   - OS requires non-empty image name
 *   - SETUPDIR requires non-empty source path and Intel or Alpha selected
 *   - SETUP transitions to SETUPFAILED when OPT_ERROR or OPT_ABORT is set
 */
WASM_EXPORT uint32_t rb_wizard_next(uint32_t has_source, uint32_t has_rb_path, uint32_t has_os_name) {
    uint32_t page = g_rb.current_page;

    if ((g_rb.options_flags & RB_OPT_ABORT) != 0u && page != RB_IDD_SETUPFAILED) {
        g_rb.last_error = RB_ERROR_CANCELLED;
        g_rb.last_status = RB_STATUS_ABORTED;
        g_rb.current_page = RB_IDD_SETUPFAILED;
        return g_rb.current_page;
    }

    switch (page) {
        case RB_IDD_WELCOME:
            g_rb.current_page = RB_IDD_RBDIRECTORY;
            break;

        case RB_IDD_RBDIRECTORY:
            if (!has_rb_path || g_rb.remote_boot_path[0] == 0u) {
                g_rb.last_error = RB_ERROR_FILE_NOT_FOUND;
                g_rb.last_status = RB_STATUS_DIR_MISSING;
                return page;
            }
            g_rb.current_page = RB_IDD_OS;
            break;

        case RB_IDD_OS:
            if (!has_os_name || g_rb.os_name[0] == 0u) {
                g_rb.last_error = RB_E_FAIL;
                g_rb.last_status = RB_STATUS_FAILED;
                return page;
            }
            g_rb.current_page = RB_IDD_SETUPDIR;
            break;

        case RB_IDD_SETUPDIR:
            if (!has_source || g_rb.source_path[0] == 0u) {
                g_rb.last_error = RB_ERROR_FILE_NOT_FOUND;
                g_rb.last_status = RB_STATUS_DIR_MISSING;
                return page;
            }
            if ((g_rb.options_flags & (RB_OPT_INTEL | RB_OPT_ALPHA)) == 0u) {
                g_rb.last_error = RB_E_FAIL;
                g_rb.last_status = RB_STATUS_FAILED;
                return page;
            }
            g_rb.current_page = RB_IDD_INFO;
            break;

        case RB_IDD_INFO:
            g_rb.current_page = RB_IDD_SETUP;
            break;

        case RB_IDD_SETUP:
            if ((g_rb.options_flags & RB_OPT_ERROR) != 0u) {
                g_rb.current_page = RB_IDD_SETUPFAILED;
            } else {
                g_rb.last_error = RB_S_OK;
                g_rb.last_status = RB_STATUS_OK;
                g_rb.current_page = RB_IDD_FINISH;
            }
            break;

        default:
            break;
    }

    return g_rb.current_page;
}

/*
 * Wizard backward transition matching InitSetupPages() order in main.cpp.
 */
WASM_EXPORT uint32_t rb_wizard_back(void) {
    switch (g_rb.current_page) {
        case RB_IDD_RBDIRECTORY:
            g_rb.current_page = RB_IDD_WELCOME;
            break;
        case RB_IDD_OS:
            g_rb.current_page = RB_IDD_RBDIRECTORY;
            break;
        case RB_IDD_SETUPDIR:
            g_rb.current_page = RB_IDD_OS;
            break;
        case RB_IDD_INFO:
            g_rb.current_page = RB_IDD_SETUPDIR;
            break;
        default:
            break;
    }
    return g_rb.current_page;
}

/*
 * Validate OS image metadata for Remote Boot installation.
 * Accepts NT 5.0 (build >= 2195) and NT 5.1 (build >= 2600), Intel x86 or Alpha.
 * Also requires the selected arch flag to match g_rb.options_flags.
 */
WASM_EXPORT uint32_t rb_validate_image(uint32_t major, uint32_t minor, uint32_t build, uint32_t arch) {
    if (major != 5u || (minor != 0u && minor != 1u)) {
        g_rb.last_error = RB_E_FAIL;
        g_rb.last_status = RB_STATUS_FAILED;
        return RB_IMG_BAD_VERSION;
    }
    if (minor == 0u && build < 2195u) {
        g_rb.last_error = RB_E_FAIL;
        g_rb.last_status = RB_STATUS_FAILED;
        return RB_IMG_BAD_BUILD;
    }
    if (minor == 1u && build < 2600u) {
        g_rb.last_error = RB_E_FAIL;
        g_rb.last_status = RB_STATUS_FAILED;
        return RB_IMG_BAD_BUILD;
    }
    if (arch == RB_ARCH_INTEL) {
        if ((g_rb.options_flags & RB_OPT_INTEL) == 0u) {
            return RB_IMG_BAD_ARCH;
        }
    } else if (arch == RB_ARCH_ALPHA) {
        if ((g_rb.options_flags & RB_OPT_ALPHA) == 0u) {
            return RB_IMG_BAD_ARCH;
        }
    } else {
        return RB_IMG_BAD_ARCH;
    }

    g_rb.last_error = RB_S_OK;
    g_rb.last_status = RB_STATUS_OK;
    return RB_IMG_OK;
}

/*
 * Build REMINST\Setup\<Lang>\Images\<OSName> path (or <RB>\images if lang empty)
 * into g_rb.output_buf and g_rb.images_path.
 */
WASM_EXPORT uint32_t rb_build_images_path(void) {
    uint32_t pos = 0u;

    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.remote_boot_path);
    pos = rb_append_sep_if_needed(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_dir_setup);
    if (g_rb.lang_tag[0] != 0u) {
        pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
        pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.lang_tag);
    }
    pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_dir_images);
    if (g_rb.os_name[0] != 0u) {
        pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
        pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.os_name);
    }

    (void)rb_copy_bounded(g_rb.images_path, RB_MAX_PATH, g_rb.output_buf, pos);
    g_rb.output_len = pos;
    return pos;
}

/*
 * Build <RemoteBoot>\setup\<OSName>\<i386|alpha> matching setup.cpp
 * CreateDirectories() and CopyFiles().
 */
WASM_EXPORT uint32_t rb_build_setup_path(uint32_t arch) {
    uint32_t pos = 0u;
    const uint8_t *arch_dir = (arch == RB_ARCH_ALPHA) ? s_dir_alpha : s_dir_intel;

    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.remote_boot_path);
    pos = rb_append_sep_if_needed(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_dir_setup);
    if (g_rb.os_name[0] != 0u) {
        pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
        pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.os_name);
    }
    pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, arch_dir);

    (void)rb_copy_bounded(g_rb.setup_path, RB_MAX_PATH, g_rb.output_buf, pos);
    g_rb.output_len = pos;
    return pos;
}

/*
 * Build <RemoteBoot>\templates\<i386|alpha> matching setup.cpp CopyFiles().
 */
WASM_EXPORT uint32_t rb_build_template_path(uint32_t arch) {
    uint32_t pos = 0u;
    const uint8_t *arch_dir = (arch == RB_ARCH_ALPHA) ? s_dir_alpha : s_dir_intel;

    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.remote_boot_path);
    pos = rb_append_sep_if_needed(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_dir_templates);
    pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, arch_dir);

    g_rb.output_len = pos;
    return pos;
}

/*
 * Build <SourcePath>\layout.inf matching setup.cpp OpenLayoutInf().
 */
WASM_EXPORT uint32_t rb_build_layout_path(void) {
    uint32_t pos = 0u;

    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.source_path);
    pos = rb_append_sep_if_needed(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_layout_inf);

    g_rb.output_len = pos;
    return pos;
}

/*
 * Format a deterministic RIS/RemoteBoot SIF template entry into g_rb.output_buf.
 */
WASM_EXPORT uint32_t rb_format_sif_entry(uint32_t arch, uint32_t major, uint32_t minor) {
    static const uint8_t s_hdr[] =
        "[SetupData]\nOsLoadOptions=\"/noguiboot /fastdetect\"\n"
        "SetupSourceDevice=\"\\Device\\LanmanRedirector\\%SERVERNAME%\\";
    static const uint8_t s_arch[] = "\"\n[OSChooser]\nArchitecture=\"";
    static const uint8_t s_desc[] = "\"\nDescription=\"";
    static const uint8_t s_ver[]  = "\"\nVersion=\"";
    static const uint8_t s_end[]  = "\"\n";
    const uint8_t *arch_dir = (arch == RB_ARCH_ALPHA) ? s_dir_alpha : s_dir_intel;
    uint32_t pos = 0u;

    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_hdr);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_share_name);
    pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_dir_setup);
    if (g_rb.lang_tag[0] != 0u) {
        pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
        pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.lang_tag);
    }
    pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_dir_images);
    if (g_rb.os_name[0] != 0u) {
        pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'\\');
        pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.os_name);
    }

    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_arch);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, arch_dir);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_desc);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, g_rb.os_name);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_ver);
    pos = rb_append_u32(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, major);
    pos = rb_append_char(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, (uint8_t)'.');
    pos = rb_append_u32(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, minor);
    pos = rb_append_cstr(g_rb.output_buf, RB_OUTPUT_BUF_SIZE, pos, s_end);

    g_rb.output_len = pos;
    return pos;
}

/*
 * Check a layout.inf SourceDisksFiles line ("file=diskid,subdir,...")
 * matching setup.cpp LayoutToDoubleNullList(), which requires diskid == "1".
 */
WASM_EXPORT uint32_t rb_parse_layout_line_is_disk1(uint32_t ptr, uint32_t len) {
    const uint8_t *line = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i = 0u;
    while (i < len && line[i] != 0u && line[i] != (uint8_t)'=') {
        i++;
    }
    if (i >= len || line[i] != (uint8_t)'=') {
        return 0u;
    }
    i++;
    if (i >= len || line[i] != (uint8_t)'1') {
        return 0u;
    }
    i++;
    if (i < len && (line[i] == (uint8_t)',' || line[i] == 0u)) {
        return 1u;
    }
    if (i == len) {
        return 1u;
    }
    return 0u;
}

/*
 * Convert a semicolon-delimited list in scratch_buf to double-null terminated
 * list matching setup.cpp SemiColonToDoubleNullList(). Returns entry count.
 */
WASM_EXPORT uint32_t rb_semicolon_to_double_null(uint32_t ptr, uint32_t len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)ptr;
    uint32_t i;
    uint32_t n = len;
    uint32_t count = 0u;
    uint32_t in_token = 0u;

    if (n > RB_SCRATCH_BUF_SIZE - 2u) {
        n = RB_SCRATCH_BUF_SIZE - 2u;
    }
    for (i = 0u; i < n; i++) {
        uint8_t ch = src[i];
        if (ch == 0u) {
            break;
        }
        if (ch == (uint8_t)';') {
            g_rb.scratch_buf[i] = 0u;
            in_token = 0u;
        } else {
            g_rb.scratch_buf[i] = ch;
            if (!in_token) {
                count++;
                in_token = 1u;
            }
        }
    }
    g_rb.scratch_buf[i] = 0u;
    g_rb.scratch_buf[i + 1u] = 0u;
    return count;
}

/*
 * Directory creation progress step count from setup.cpp CreateDirectories():
 *   4 + (g_Options.fCreateDirectory ? 1 : 0)
 */
WASM_EXPORT uint32_t rb_create_dir_step_count(void) {
    return 4u + (((g_rb.options_flags & RB_OPT_CREATE_DIRECTORY) != 0u) ? 1u : 0u);
}

/*
 * File copy progress callback matching setup.cpp CopyFilesCallback().
 * Returns RB_FILEOP_DOIT or RB_FILEOP_ABORT.
 */
WASM_EXPORT uint32_t rb_copy_progress(uint32_t notification, uint32_t n_copied, uint32_t n_total) {
    if ((g_rb.options_flags & RB_OPT_ABORT) != 0u) {
        g_rb.options_flags |= RB_OPT_ERROR;
        g_rb.last_error = RB_ERROR_CANCELLED;
        g_rb.last_status = RB_STATUS_ABORTED;
        return RB_FILEOP_ABORT;
    }

    g_rb.n_to_be_copied = n_total;
    if (notification == RB_SPFILENOTIFY_ENDCOPY) {
        g_rb.n_copied = n_copied;
        if (n_total > 0u) {
            g_rb.progress_permille = (1000u * n_copied) / n_total;
        } else {
            g_rb.progress_permille = 0u;
        }
    }
    return RB_FILEOP_DOIT;
}

/*
 * Map Win32 / NetShareAdd / SC_MANAGER error codes from setup.cpp and
 * dialogs.cpp into normalized RB_STATUS_* results.
 */
WASM_EXPORT uint32_t rb_map_error_status(uint32_t err_code) {
    g_rb.last_error = err_code;
    switch (err_code) {
        case RB_S_OK:
            g_rb.last_status = RB_STATUS_OK;
            break;
        case RB_NERR_DUPLICATE_SHARE:
        case RB_ERROR_SERVICE_ALREADY_RUN:
            g_rb.last_status = RB_STATUS_IGNORED_OK;
            break;
        case RB_ERROR_CANCELLED:
            g_rb.last_status = RB_STATUS_ABORTED;
            break;
        case RB_ERROR_FILE_NOT_FOUND:
            g_rb.last_status = RB_STATUS_DIR_MISSING;
            break;
        default:
            g_rb.last_status = RB_STATUS_FAILED;
            break;
    }
    return g_rb.last_status;
}

/*
 * Return pointer to real rbinstal.rc string constants by resource ID.
 */
WASM_EXPORT uint32_t rb_get_string_id_ptr(uint32_t ids) {
    switch (ids) {
        case RB_IDS_DEFAULTPATH:         return (uint32_t)(uintptr_t)s_default_rb_path;
        case RB_IDS_DEFAULTSETUP:        return (uint32_t)(uintptr_t)s_default_os_name;
        case RB_IDS_SETUP:               return (uint32_t)(uintptr_t)s_dir_setup;
        case RB_IDS_IMAGES:              return (uint32_t)(uintptr_t)s_dir_images;
        case RB_IDS_TEMPLATEPATH:        return (uint32_t)(uintptr_t)s_dir_templates;
        case RB_IDS_INTELPATH:           return (uint32_t)(uintptr_t)s_dir_intel;
        case RB_IDS_ALPHAPATH:           return (uint32_t)(uintptr_t)s_dir_alpha;
        case RB_IDS_NTSETUPINFFILENAME:  return (uint32_t)(uintptr_t)s_layout_inf;
        case RB_IDS_REMOTEBOOTSHARENAME: return (uint32_t)(uintptr_t)s_share_name;
        case RB_IDS_TFTPD:               return (uint32_t)(uintptr_t)s_svc_tftpd;
        case RB_IDS_BINL:                return (uint32_t)(uintptr_t)s_svc_binl;
        case RB_IDS_TEMPLATEFILES_INTEL: return (uint32_t)(uintptr_t)s_tpl_intel;
        case RB_IDS_FILESTOBECOPIED:     return (uint32_t)(uintptr_t)s_files_to_copy;
        default:                         return 0u;
    }
}
