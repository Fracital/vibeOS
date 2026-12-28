/*
 * Standalone freestanding C->WASM port of NT 5.1 Remote Installation
 * Preparation Wizard (RIPrep) core logic.
 *
 * Reference sources under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   base/remoteboot/riprep/setup.h      (EndProcess declaration)
 *   base/remoteboot/riprep/setup.cpp    (riprep.sif key/value formatting)
 *   base/remoteboot/riprep/tasks.h      (STATE_* ODS flags, LBITEMDATA)
 *   base/remoteboot/riprep/tasks.cpp    (WM_ERROR / WM_ERROR_OK classification,
 *                                        \\?\ prefix stripping)
 *   base/remoteboot/riprep/callback.cpp (ConvTestNowDoingFn task transitions)
 *   base/remoteboot/riprep/sif.cpp      (VerifySIFField ASCII [32..127] check)
 *   base/remoteboot/riprep/directory.cpp (VerifyDirectoryName >32 && <=127)
 *   base/remoteboot/riprep/serverdlg.cpp (REMINST share, GetProductTypeFromPath,
 *                                         VerifyServerAccess)
 *   base/remoteboot/riprep/compat.h     (COMPFLAG_*, COMP_ERR_*)
 *   base/remoteboot/riprep/compat.cpp   (ProcessCompatibilityData flags)
 *   base/remoteboot/riprep/compchk.cpp  (DCCheck, MultipleProfileCheck)
 *   base/remoteboot/riprep/errorlog.cpp (ErrorsDlgProc log viewing state)
 *   base/remoteboot/riprep/logging.cpp  (log header formatting, image path)
 *   base/remoteboot/riprep/utils.cpp    (CenterDialog, VerifyCancel)
 *   base/remoteboot/riprep/resource.h   (IDS_* identifiers)
 *   base/remoteboot/imirror/imirror.h   (IMIRROR_TODO enum)
 *   public/internal/base/inc/remboot.h  (REMOTE_INSTALL_* limits and names)
 *   public/sdk/inc/winuser.h            (ODS_* constants)
 *   public/sdk/inc/lmserver.h           (SV_TYPE_DOMAIN_CTRL/BAKCTRL)
 *   public/sdk/inc/ntstatus.h           (STATUS_MISSING_SYSTEMFILE, etc.)
 *
 * Freestanding: no libc, no heap, no 64-bit arithmetic, static byte loops.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* HRESULT values */
#define S_OK_VAL                 0x00000000U
#define E_FAIL_VAL               0x80004005U

/* Win32 error codes used in base/remoteboot/riprep/tasks.cpp & serverdlg.cpp */
#define ERROR_SUCCESS_VAL                0U
#define ERROR_ACCESS_DENIED_VAL          5U
#define ERROR_INVALID_DRIVE_VAL          15U
#define ERROR_SHARING_VIOLATION_VAL      32U
#define ERROR_DISK_FULL_VAL              112U
#define ERROR_OLD_WIN_VERSION_VAL        1150U
#define ERROR_REQUEST_ABORTED_VAL        1235U
#define ERROR_REPARSE_ATTR_CONFLICT_VAL  4390U
#define ERROR_FILE_ENCRYPTED_VAL         6000U

/* NTSTATUS codes from public/sdk/inc/ntstatus.h */
#define STATUS_OBJECT_TYPE_MISMATCH_VAL  0xC0000024U
#define STATUS_MISSING_SYSTEMFILE_VAL    0xC0000143U
#define STATUS_RETRY_VAL                 0xC000022DU

/* Win32 message box constants (utils.cpp VerifyCancel) */
#define IDYES_VAL 6U

/* ODS_* constants from public/sdk/inc/winuser.h, aliased in tasks.h */
#define STATE_NOTSTARTED 0x0020U /* ODS_DEFAULT  */
#define STATE_STARTED    0x0001U /* ODS_SELECTED */
#define STATE_DONE       0x0008U /* ODS_CHECKED  */
#define STATE_ERROR      0x0004U /* ODS_DISABLED */

/* IMIRROR_TODO enum from base/remoteboot/imirror/imirror.h */
#define IMIRROR_NONE              0U
#define IMIRROR_INITIALIZE        1U
#define VERIFY_SYSTEM_IS_NT5      2U
#define CHECK_PARTITIONS          3U
#define COPY_PARTITIONS           4U
#define COPY_FILES                5U
#define COPY_REGISTRY             6U
#define PATCH_DS_ENTRIES          7U
#define REBOOT_SYSTEM             8U
#define RIPREP_TASK_COUNT         8U

/* COMPFLAG_* from base/remoteboot/riprep/compat.h */
#define COMPFLAG_HIDE           0x00000001U
#define COMPFLAG_STOPINSTALL    0x00000002U
#define COMPFLAG_ALLOWNT5COMPAT 0x00000004U
#define COMPFLAG_SERVICERUNNING 0x00000008U
#define COMPFLAG_CHANGESTATE    0x00000010U
#define COMPFLAG_ALREADYSTOPPED 0x10000000U

/*
 * COMP_ERR_* from base/remoteboot/riprep/compat.h.
 * Note: the original header wrote 0xc00000001 (9 hex digits, typo); these
 * constants preserve the intended 32-bit NTSTATUS error codes 0xC0000001..0C.
 */
#define COMP_ERR_DESC_NOT_UNICODE       0xC0000001U
#define COMP_ERR_TEXTNAME_NOT_UNICODE   0xC0000002U
#define COMP_ERR_HTMLNAME_NOT_UNICODE   0xC0000003U
#define COMP_ERR_REGKEYNAME_NOT_UNICODE 0xC0000004U
#define COMP_ERR_REGVALNAME_NOT_UNICODE 0xC0000005U
#define COMP_ERR_REGVALNAME_MISSING     0xC0000006U
#define COMP_ERR_REGVALDATA_MISSING     0xC0000007U
#define COMP_ERR_TEXTNAME_MISSING       0xC0000008U
#define COMP_ERR_DESC_MISSING           0xC0000009U
#define COMP_ERR_INFNAME_NOT_UNICODE    0xC000000AU
#define COMP_ERR_INFSECTION_NOT_UNICODE 0xC000000BU
#define COMP_ERR_INFSECTION_MISSING     0xC000000CU

/* Server role bits from public/sdk/inc/lmserver.h (used in compchk.cpp) */
#define SV_TYPE_DOMAIN_CTRL_VAL     0x00000008U
#define SV_TYPE_DOMAIN_BAKCTRL_VAL  0x00000010U

/* Product type and suite constants (serverdlg.cpp GetProductTypeFromPath) */
#define VER_NT_WORKSTATION_VAL   1U
#define VER_NT_SERVER_VAL        3U
#define VER_SUITE_ENTERPRISE_VAL 0x00000002U
#define VER_SUITE_DATACENTER_VAL 0x00000080U
#define VER_SUITE_PERSONAL_VAL   0x00000200U

/* Limits from public/internal/base/inc/remboot.h */
#define REMOTE_INSTALL_MAX_DIRECTORY_CHAR_COUNT   40U
#define REMOTE_INSTALL_MAX_DESCRIPTION_CHAR_COUNT 66U
#define REMOTE_INSTALL_MAX_HELPTEXT_CHAR_COUNT    261U

/* Resource IDs referenced by compchk.cpp and tasks.cpp (resource.h) */
#define IDS_CANT_BE_DC_TEXT_VAL     95U
#define IDS_MULTIPLE_PROFILES_VAL   202U

/* Static buffer sizes */
#define IN_BUF_SIZE      512U
#define IN2_BUF_SIZE     256U
#define OUT_BUF_SIZE     1024U
#define MAX_COMPAT_ITEMS 32U
#define MAX_LOG_ENTRIES  32U
#define LOG_TEXT_MAX     64U

/* Static task entry mirroring LBITEMDATA in tasks.h */
typedef struct {
    uint32_t todo;
    uint32_t uState;
    uint8_t  fSeen;
    uint8_t  pad[3];
} RiprepTask;

/* Static compatibility entry mirroring RIPREP_COMPATIBILITY_DATA in compat.h */
typedef struct {
    uint32_t flags;
    uint32_t msgResourceId;
    uint32_t regValDataSize;
} RiprepCompatEntry;

/* Static errorlog ring entry mirroring errorlog.cpp / logging.cpp records */
typedef struct {
    uint32_t timestamp;
    uint32_t errorCode;
    uint32_t todoId;
    uint32_t action;
    uint32_t textLen;
    uint8_t  text[LOG_TEXT_MAX];
} RiprepLogEntry;

static uint8_t g_in_buf[IN_BUF_SIZE];
static uint8_t g_in2_buf[IN2_BUF_SIZE];
static uint8_t g_out_buf[OUT_BUF_SIZE];

static RiprepTask g_tasks[RIPREP_TASK_COUNT];
static uint32_t   g_last_todo = IMIRROR_NONE;
static uint32_t   g_error_occurred = 0U;

static RiprepCompatEntry g_compat[MAX_COMPAT_ITEMS];
static uint32_t g_compat_count = 0U;
static uint32_t g_global_comp_flags = 0U;
static uint32_t g_compat_stops_install = 0U;
static uint32_t g_services_to_stop = 0U;

static RiprepLogEntry g_log[MAX_LOG_ENTRIES];
static uint32_t g_log_head = 0U;
static uint32_t g_log_count = 0U;
static uint32_t g_log_total = 0U;

/* ---- Internal freestanding byte helpers ---- */

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i = 0U;
    while (i < n) {
        dst[i] = 0U;
        i++;
    }
}

static uint32_t append_cstr(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t i = 0U;
    while (s[i] != '\0' && pos + 1U < cap) {
        dst[pos] = (uint8_t)s[i];
        pos++;
        i++;
    }
    return pos;
}

static uint32_t append_bytes(uint8_t *dst, uint32_t pos, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t i = 0U;
    while (i < len && pos + 1U < cap) {
        dst[pos] = src[i];
        pos++;
        i++;
    }
    return pos;
}

static uint32_t append_char(uint8_t *dst, uint32_t pos, uint32_t cap, uint8_t ch) {
    if (pos + 1U < cap) {
        dst[pos] = ch;
        pos++;
    }
    return pos;
}

static uint32_t append_uint(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t v) {
    uint8_t tmp[12];
    uint32_t n = 0U;
    if (v == 0U) {
        return append_char(dst, pos, cap, (uint8_t)'0');
    }
    while (v > 0U && n < 12U) {
        tmp[n] = (uint8_t)('0' + (v % 10U));
        v /= 10U;
        n++;
    }
    while (n > 0U) {
        n--;
        pos = append_char(dst, pos, cap, tmp[n]);
    }
    return pos;
}

static uint32_t append_uint_pad(uint8_t *dst, uint32_t pos, uint32_t cap, uint32_t v, uint32_t width) {
    uint8_t tmp[12];
    uint32_t n = 0U;
    uint32_t i;
    if (v == 0U) {
        tmp[0] = (uint8_t)'0';
        n = 1U;
    } else {
        while (v > 0U && n < 12U) {
            tmp[n] = (uint8_t)('0' + (v % 10U));
            v /= 10U;
            n++;
        }
    }
    for (i = n; i < width; i++) {
        pos = append_char(dst, pos, cap, (uint8_t)'0');
    }
    while (n > 0U) {
        n--;
        pos = append_char(dst, pos, cap, tmp[n]);
    }
    return pos;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32U);
    }
    return c;
}

static uint32_t match_ci(const uint8_t *buf, uint32_t off, uint32_t len, const char *lit) {
    uint32_t i = 0U;
    while (lit[i] != '\0') {
        if (off + i >= len) {
            return 0U;
        }
        if (ascii_lower(buf[off + i]) != ascii_lower((uint8_t)lit[i])) {
            return 0U;
        }
        i++;
    }
    return 1U;
}

/* ---- Buffer accessors & global reset ---- */

WASM_EXPORT uint8_t *riprep_in_buf(void) {
    return g_in_buf;
}

WASM_EXPORT uint8_t *riprep_in2_buf(void) {
    return g_in2_buf;
}

WASM_EXPORT uint8_t *riprep_out_buf(void) {
    return g_out_buf;
}

WASM_EXPORT void riprep_task_init(void) {
    uint32_t i = 0U;
    while (i < RIPREP_TASK_COUNT) {
        g_tasks[i].todo = i + 1U;
        g_tasks[i].uState = STATE_NOTSTARTED;
        g_tasks[i].fSeen = 0U;
        g_tasks[i].pad[0] = 0U;
        g_tasks[i].pad[1] = 0U;
        g_tasks[i].pad[2] = 0U;
        i++;
    }
    g_last_todo = IMIRROR_NONE;
}

WASM_EXPORT void riprep_reset(void) {
    uint32_t i = 0U;
    zero_bytes(g_in_buf, IN_BUF_SIZE);
    zero_bytes(g_in2_buf, IN2_BUF_SIZE);
    zero_bytes(g_out_buf, OUT_BUF_SIZE);
    riprep_task_init();
    g_error_occurred = 0U;

    while (i < MAX_COMPAT_ITEMS) {
        g_compat[i].flags = 0U;
        g_compat[i].msgResourceId = 0U;
        g_compat[i].regValDataSize = 0U;
        i++;
    }
    g_compat_count = 0U;
    g_global_comp_flags = 0U;
    g_compat_stops_install = 0U;
    g_services_to_stop = 0U;

    i = 0U;
    while (i < MAX_LOG_ENTRIES) {
        g_log[i].timestamp = 0U;
        g_log[i].errorCode = 0U;
        g_log[i].todoId = 0U;
        g_log[i].action = 0U;
        g_log[i].textLen = 0U;
        zero_bytes(g_log[i].text, LOG_TEXT_MAX);
        i++;
    }
    g_log_head = 0U;
    g_log_count = 0U;
    g_log_total = 0U;
}

/* ---- Task state machine & error classification (tasks.h, tasks.cpp, callback.cpp) ---- */

WASM_EXPORT uint32_t riprep_task_count(void) {
    return RIPREP_TASK_COUNT;
}

/*
 * Mirrors ConvTestNowDoingFn in callback.cpp:
 * marks any previously STATE_STARTED task as STATE_DONE and transitions
 * todo_id from STATE_NOTSTARTED to STATE_STARTED.
 */
WASM_EXPORT uint32_t riprep_task_begin(uint32_t todo_id) {
    uint32_t i = 0U;
    if (todo_id < IMIRROR_INITIALIZE || todo_id > REBOOT_SYSTEM) {
        return 0U;
    }
    if (g_last_todo != todo_id) {
        while (i < RIPREP_TASK_COUNT) {
            g_tasks[i].fSeen = 1U;
            if (g_tasks[i].todo == todo_id) {
                if (g_tasks[i].uState == STATE_NOTSTARTED) {
                    g_tasks[i].uState = STATE_STARTED;
                }
            } else if (g_tasks[i].uState == STATE_STARTED) {
                g_tasks[i].uState = STATE_DONE;
            }
            i++;
        }
        g_last_todo = todo_id;
    }
    return 1U;
}

WASM_EXPORT uint32_t riprep_task_complete(uint32_t todo_id) {
    if (todo_id < IMIRROR_INITIALIZE || todo_id > REBOOT_SYSTEM) {
        return 0U;
    }
    g_tasks[todo_id - 1U].uState = STATE_DONE;
    g_tasks[todo_id - 1U].fSeen = 1U;
    return 1U;
}

WASM_EXPORT uint32_t riprep_task_fail(uint32_t todo_id) {
    if (todo_id < IMIRROR_INITIALIZE || todo_id > REBOOT_SYSTEM) {
        return 0U;
    }
    g_tasks[todo_id - 1U].uState = STATE_ERROR;
    g_tasks[todo_id - 1U].fSeen = 1U;
    g_error_occurred = 1U;
    return 1U;
}

WASM_EXPORT uint32_t riprep_task_get_state(uint32_t todo_id) {
    if (todo_id < IMIRROR_INITIALIZE || todo_id > REBOOT_SYSTEM) {
        return 0xFFFFFFFFU;
    }
    return g_tasks[todo_id - 1U].uState;
}

WASM_EXPORT uint32_t riprep_task_get_seen(uint32_t todo_id) {
    if (todo_id < IMIRROR_INITIALIZE || todo_id > REBOOT_SYSTEM) {
        return 0U;
    }
    return (uint32_t)g_tasks[todo_id - 1U].fSeen;
}

WASM_EXPORT uint32_t riprep_task_get_current(void) {
    return g_last_todo;
}

WASM_EXPORT uint32_t riprep_task_get_name(uint32_t todo_id) {
    const char *name = "Unknown task";
    uint32_t pos;
    switch (todo_id) {
    case IMIRROR_INITIALIZE:   name = "Initialize"; break;
    case VERIFY_SYSTEM_IS_NT5: name = "Verify Windows version"; break;
    case CHECK_PARTITIONS:     name = "Analyze partitions"; break;
    case COPY_PARTITIONS:      name = "Copy partitions"; break;
    case COPY_FILES:           name = "Copy files"; break;
    case COPY_REGISTRY:        name = "Copy registry"; break;
    case PATCH_DS_ENTRIES:     name = "Patch DS entries"; break;
    case REBOOT_SYSTEM:        name = "Reboot system"; break;
    default: break;
    }
    pos = append_cstr(g_out_buf, 0U, OUT_BUF_SIZE, name);
    g_out_buf[pos] = 0U;
    return pos;
}

/*
 * Mirrors WM_ERROR / WM_ERROR_OK switch in base/remoteboot/riprep/tasks.cpp.
 *   msg_type:    0 = WM_ERROR, 1 = WM_ERROR_OK
 *   quiet_flag:  g_fQuietFlag (0 or 1)
 *   user_choice: 0 = IDOK/IDIGNORE, 1 = IDABORT/IDCANCEL, 2 = IDRETRY
 *   inf_ignore:  1 if found in FilesToIgnoreCopyErrors section
 * Returns resulting pitem->uState (ERROR_SUCCESS, ERROR_REQUEST_ABORTED, or STATUS_RETRY).
 */
WASM_EXPORT uint32_t riprep_classify_error(
    uint32_t error_code,
    uint32_t msg_type,
    uint32_t quiet_flag,
    uint32_t user_choice,
    uint32_t inf_ignore
) {
    uint32_t result = ERROR_SUCCESS_VAL;
    g_error_occurred = 1U;

    switch (error_code) {
    case ERROR_DISK_FULL_VAL:
        if (user_choice == 1U) {
            result = ERROR_REQUEST_ABORTED_VAL;
        } else if (user_choice == 2U) {
            result = STATUS_RETRY_VAL;
        } else {
            result = ERROR_SUCCESS_VAL;
        }
        break;

    case ERROR_SHARING_VIOLATION_VAL:
        if (inf_ignore != 0U || quiet_flag != 0U) {
            result = ERROR_SUCCESS_VAL;
        } else if (user_choice == 1U) {
            result = ERROR_REQUEST_ABORTED_VAL;
        } else if (user_choice == 2U) {
            result = STATUS_RETRY_VAL;
        } else {
            result = ERROR_SUCCESS_VAL;
        }
        break;

    case ERROR_FILE_ENCRYPTED_VAL:
    case ERROR_ACCESS_DENIED_VAL:
    case ERROR_REPARSE_ATTR_CONFLICT_VAL:
        if (quiet_flag != 0U || user_choice == 0U) {
            result = ERROR_SUCCESS_VAL;
        } else {
            result = ERROR_REQUEST_ABORTED_VAL;
        }
        break;

    case ERROR_INVALID_DRIVE_VAL:
        result = (user_choice == 0U) ? ERROR_SUCCESS_VAL : ERROR_REQUEST_ABORTED_VAL;
        break;

    case STATUS_MISSING_SYSTEMFILE_VAL:
    case STATUS_OBJECT_TYPE_MISMATCH_VAL:
    case ERROR_OLD_WIN_VERSION_VAL:
        result = ERROR_REQUEST_ABORTED_VAL;
        break;

    default:
        if (error_code == ERROR_SUCCESS_VAL) {
            result = ERROR_SUCCESS_VAL;
        } else if (msg_type == 1U) {
            result = ERROR_REQUEST_ABORTED_VAL;
        } else if (quiet_flag != 0U) {
            result = ERROR_SUCCESS_VAL;
        } else if (user_choice == 1U) {
            result = ERROR_REQUEST_ABORTED_VAL;
        } else if (user_choice == 2U) {
            result = STATUS_RETRY_VAL;
        } else {
            result = ERROR_SUCCESS_VAL;
        }
        break;
    }

    return result;
}

/*
 * Strips leading "\\?\" extended-length prefix as in tasks.cpp WM_UPDATE and WM_ERROR.
 */
WASM_EXPORT uint32_t riprep_strip_ext_prefix(uint32_t len) {
    uint32_t off = 0U;
    uint32_t n;
    if (len > IN_BUF_SIZE) {
        len = IN_BUF_SIZE;
    }
    if (len >= 4U &&
        g_in_buf[0] == (uint8_t)'\\' &&
        g_in_buf[1] == (uint8_t)'\\' &&
        g_in_buf[2] == (uint8_t)'?'  &&
        g_in_buf[3] == (uint8_t)'\\') {
        off = 4U;
    }
    n = append_bytes(g_out_buf, 0U, OUT_BUF_SIZE, g_in_buf + off, len - off);
    g_out_buf[n] = 0U;
    return n;
}

/* ---- Compatibility checks & flags (compat.h, compat.cpp, compchk.cpp) ---- */

/*
 * Validates and appends a compatibility entry.
 * field_mask bits for missing/invalid fields:
 *   bit 0: desc missing         -> COMP_ERR_DESC_MISSING
 *   bit 1: desc not unicode     -> COMP_ERR_DESC_NOT_UNICODE
 *   bit 2: textname missing     -> COMP_ERR_TEXTNAME_MISSING
 *   bit 3: regvalname missing   -> COMP_ERR_REGVALNAME_MISSING
 *   bit 4: regvaldata missing   -> COMP_ERR_REGVALDATA_MISSING
 *   bit 5: infsection missing   -> COMP_ERR_INFSECTION_MISSING
 */
WASM_EXPORT uint32_t riprep_compat_add(
    uint32_t flags,
    uint32_t msg_resource_id,
    uint32_t reg_val_data_size,
    uint32_t field_mask
) {
    RiprepCompatEntry *e;
    if (field_mask & 0x01U) return COMP_ERR_DESC_MISSING;
    if (field_mask & 0x02U) return COMP_ERR_DESC_NOT_UNICODE;
    if (field_mask & 0x04U) return COMP_ERR_TEXTNAME_MISSING;
    if (field_mask & 0x08U) return COMP_ERR_REGVALNAME_MISSING;
    if (field_mask & 0x10U) return COMP_ERR_REGVALDATA_MISSING;
    if (field_mask & 0x20U) return COMP_ERR_INFSECTION_MISSING;
    if (g_compat_count >= MAX_COMPAT_ITEMS) {
        return E_FAIL_VAL;
    }

    e = &g_compat[g_compat_count];
    e->flags = flags;
    e->msgResourceId = msg_resource_id;
    e->regValDataSize = reg_val_data_size;
    g_compat_count++;

    g_global_comp_flags |= flags;
    if ((flags & COMPFLAG_STOPINSTALL) && !(flags & COMPFLAG_HIDE)) {
        g_compat_stops_install = 1U;
    }
    if ((flags & COMPFLAG_SERVICERUNNING) && !(flags & COMPFLAG_ALREADYSTOPPED)) {
        g_services_to_stop++;
    }
    return ERROR_SUCCESS_VAL;
}

WASM_EXPORT uint32_t riprep_compat_count(void) {
    return g_compat_count;
}

WASM_EXPORT uint32_t riprep_compat_get_global_flags(void) {
    return g_global_comp_flags;
}

WASM_EXPORT uint32_t riprep_compat_stops_install(void) {
    return g_compat_stops_install;
}

WASM_EXPORT uint32_t riprep_compat_services_to_stop(void) {
    return g_services_to_stop;
}

WASM_EXPORT uint32_t riprep_compat_get_entry_flags(uint32_t index) {
    if (index >= g_compat_count) {
        return 0U;
    }
    return g_compat[index].flags;
}

WASM_EXPORT uint32_t riprep_compat_get_entry_msg_id(uint32_t index) {
    if (index >= g_compat_count) {
        return 0U;
    }
    return g_compat[index].msgResourceId;
}

/*
 * Mirrors DCCheck in base/remoteboot/riprep/compchk.cpp.
 * Adds a blocking compatibility entry if NetServerGetInfo failed or if
 * sv101_type has SV_TYPE_DOMAIN_CTRL or SV_TYPE_DOMAIN_BAKCTRL set.
 */
WASM_EXPORT uint32_t riprep_compat_check_dc(uint32_t net_api_ok, uint32_t sv101_type) {
    uint32_t is_dc = ((sv101_type & (SV_TYPE_DOMAIN_CTRL_VAL | SV_TYPE_DOMAIN_BAKCTRL_VAL)) != 0U) ? 1U : 0U;
    if (net_api_ok == 0U || is_dc != 0U) {
        (void)riprep_compat_add(COMPFLAG_STOPINSTALL, IDS_CANT_BE_DC_TEXT_VAL, 0U, 0U);
        return 1U;
    }
    return 0U;
}

/*
 * Mirrors MultipleProfileCheck in base/remoteboot/riprep/compchk.cpp.
 * Standard directories are ".", "..", "Administrator", "All Users",
 * "Default User", "LocalService", "NetworkService" (7 total).
 * Warns if dir_count == 0 or dir_count > 7.
 */
WASM_EXPORT uint32_t riprep_compat_check_profiles(uint32_t dir_count) {
    if (dir_count == 0U || dir_count > 7U) {
        (void)riprep_compat_add(0U, IDS_MULTIPLE_PROFILES_VAL, 0U, 0U);
        return 1U;
    }
    return 0U;
}

/* ---- SIF validation & formatting (sif.cpp, setup.cpp, remboot.h) ---- */

/*
 * Mirrors VerifySIFField in base/remoteboot/riprep/sif.cpp:
 * every character must be in [32, 127].
 */
WASM_EXPORT uint32_t riprep_verify_sif_field(uint32_t len) {
    uint32_t i = 0U;
    if (len > IN_BUF_SIZE) {
        return E_FAIL_VAL;
    }
    while (i < len) {
        uint8_t c = g_in_buf[i];
        if (c < 32U || c > 127U) {
            return E_FAIL_VAL;
        }
        i++;
    }
    return S_OK_VAL;
}

WASM_EXPORT uint32_t riprep_verify_description(uint32_t len) {
    if (len == 0U || len >= REMOTE_INSTALL_MAX_DESCRIPTION_CHAR_COUNT) {
        return E_FAIL_VAL;
    }
    return riprep_verify_sif_field(len);
}

WASM_EXPORT uint32_t riprep_verify_helptext(uint32_t len) {
    if (len >= REMOTE_INSTALL_MAX_HELPTEXT_CHAR_COUNT) {
        return E_FAIL_VAL;
    }
    return riprep_verify_sif_field(len);
}

/*
 * Formats a single SIF key/value line from in_buf (key) and in2_buf (value)
 * into out_buf. Quotes value when quote_val != 0 (as in setup.cpp).
 */
WASM_EXPORT uint32_t riprep_format_sif_kv(uint32_t key_len, uint32_t val_len, uint32_t quote_val) {
    uint32_t i;
    uint32_t pos = 0U;
    if (key_len == 0U || key_len > IN_BUF_SIZE || val_len > IN2_BUF_SIZE) {
        return 0U;
    }
    for (i = 0U; i < key_len; i++) {
        uint8_t c = g_in_buf[i];
        if (c <= 32U || c > 127U || c == (uint8_t)'=') {
            return 0U;
        }
    }
    for (i = 0U; i < val_len; i++) {
        uint8_t c = g_in2_buf[i];
        if (c < 32U || c > 127U) {
            return 0U;
        }
    }

    pos = append_bytes(g_out_buf, pos, OUT_BUF_SIZE, g_in_buf, key_len);
    pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)'=');
    if (quote_val != 0U) {
        pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)'"');
    }
    pos = append_bytes(g_out_buf, pos, OUT_BUF_SIZE, g_in2_buf, val_len);
    if (quote_val != 0U) {
        pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)'"');
    }
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "\r\n");
    g_out_buf[pos] = 0U;
    return pos;
}

/*
 * Builds canonical riprep.sif sections matching EndProcess in setup.cpp.
 * Reads description from in_buf (desc_len) and help text from in2_buf (help_len).
 */
WASM_EXPORT uint32_t riprep_build_default_sif(
    uint32_t desc_len,
    uint32_t help_len,
    uint32_t major,
    uint32_t minor,
    uint32_t build
) {
    uint32_t i;
    uint32_t pos = 0U;

    if (desc_len == 0U || desc_len >= REMOTE_INSTALL_MAX_DESCRIPTION_CHAR_COUNT) {
        return 0U;
    }
    if (help_len >= REMOTE_INSTALL_MAX_HELPTEXT_CHAR_COUNT) {
        return 0U;
    }
    if (riprep_verify_sif_field(desc_len) != S_OK_VAL) {
        return 0U;
    }
    for (i = 0U; i < help_len; i++) {
        uint8_t c = g_in2_buf[i];
        if (c < 32U || c > 127U) {
            return 0U;
        }
    }

    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "[OSChooser]\r\nDescription=\"");
    pos = append_bytes(g_out_buf, pos, OUT_BUF_SIZE, g_in_buf, desc_len);
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "\"\r\nHelp=\"");
    pos = append_bytes(g_out_buf, pos, OUT_BUF_SIZE, g_in2_buf, help_len);
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "\"\r\nImageType=SYSPREP\r\nVersion=\"");
    pos = append_uint(g_out_buf, pos, OUT_BUF_SIZE, major);
    pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)'.');
    pos = append_uint(g_out_buf, pos, OUT_BUF_SIZE, minor);
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, " (");
    pos = append_uint(g_out_buf, pos, OUT_BUF_SIZE, build);
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, ")\"\r\n");
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE,
        "LaunchFile=\"%INSTALLPATH%\\%MACHINETYPE%\\templates\\startrom.com\"\r\n");
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE,
        "[SetupData]\r\n"
        "SysPrepDevice=\"\\Device\\LanmanRedirector\\%SERVERNAME%\\RemInst\\%SYSPREPPATH%\"\r\n"
        "SysPrepDriversDevice=\"\\Device\\LanmanRedirector\\%SERVERNAME%\\RemInst\\%SYSPREPDRIVERS%\"\r\n"
        "SetupSourceDevice=\"\\Device\\LanmanRedirector\\%SERVERNAME%\\RemInst\\%INSTALLPATH%\"\r\n");
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE,
        "[UserData]\r\nComputerName=\"%MACHINENAME%\"\r\n");
    g_out_buf[pos] = 0U;
    return pos;
}

/* ---- Path, directory, server & product-type validation ---- */

/*
 * Mirrors VerifyDirectoryName in base/remoteboot/riprep/directory.cpp:
 * no spaces, strictly > 32 && <= 127, length < REMOTE_INSTALL_MAX_DIRECTORY_CHAR_COUNT.
 */
WASM_EXPORT uint32_t riprep_verify_directory_name(uint32_t len) {
    uint32_t i = 0U;
    if (len == 0U || len >= REMOTE_INSTALL_MAX_DIRECTORY_CHAR_COUNT || len > IN_BUF_SIZE) {
        return E_FAIL_VAL;
    }
    while (i < len) {
        uint8_t c = g_in_buf[i];
        if (c <= 32U || c > 127U) {
            return E_FAIL_VAL;
        }
        i++;
    }
    return S_OK_VAL;
}

static uint32_t is_valid_server_bytes(const uint8_t *buf, uint32_t len) {
    uint32_t i = 0U;
    if (len == 0U || len >= 64U) {
        return 0U;
    }
    while (i < len) {
        uint8_t c = buf[i];
        if (c <= 32U || c > 127U || c == (uint8_t)'\\' || c == (uint8_t)'/') {
            return 0U;
        }
        i++;
    }
    return 1U;
}

WASM_EXPORT uint32_t riprep_verify_server_name(uint32_t len) {
    if (len > IN_BUF_SIZE) {
        return E_FAIL_VAL;
    }
    return is_valid_server_bytes(g_in_buf, len) ? S_OK_VAL : E_FAIL_VAL;
}

/*
 * Validates that in_buf holds a UNC path targeting the REMINST share
 * (\\<server>\REMINST or \\<server>\REMINST\...), case-insensitive per
 * serverdlg.cpp VerifyServerName and remboot.h REMOTE_INSTALL_SHARE_NAME_A.
 */
WASM_EXPORT uint32_t riprep_validate_share_path(uint32_t len) {
    uint32_t i = 2U;
    uint32_t srv_len;
    if (len < 11U || len > IN_BUF_SIZE) {
        return E_FAIL_VAL;
    }
    if (g_in_buf[0] != (uint8_t)'\\' || g_in_buf[1] != (uint8_t)'\\') {
        return E_FAIL_VAL;
    }
    while (i < len && g_in_buf[i] != (uint8_t)'\\') {
        uint8_t c = g_in_buf[i];
        if (c <= 32U || c > 127U || c == (uint8_t)'/') {
            return E_FAIL_VAL;
        }
        i++;
    }
    srv_len = i - 2U;
    if (srv_len == 0U || srv_len >= 64U || i >= len || g_in_buf[i] != (uint8_t)'\\') {
        return E_FAIL_VAL;
    }
    i++;
    if (!match_ci(g_in_buf, i, len, "REMINST")) {
        return E_FAIL_VAL;
    }
    i += 7U;
    if (i < len && g_in_buf[i] != (uint8_t)'\\') {
        return E_FAIL_VAL;
    }
    return S_OK_VAL;
}

/*
 * Builds \\<server>\REMINST\Setup\English\Images\<dir>\i386 (and optionally
 * \Templates\riprep.sif) matching logging.cpp and setup.cpp.
 * Reads server from in_buf (server_len) and directory from in2_buf (dir_len).
 */
WASM_EXPORT uint32_t riprep_build_image_path(uint32_t server_len, uint32_t dir_len, uint32_t include_sif) {
    uint32_t i;
    uint32_t pos = 0U;
    if (server_len > IN_BUF_SIZE || !is_valid_server_bytes(g_in_buf, server_len)) {
        return 0U;
    }
    if (dir_len == 0U || dir_len >= REMOTE_INSTALL_MAX_DIRECTORY_CHAR_COUNT || dir_len > IN2_BUF_SIZE) {
        return 0U;
    }
    for (i = 0U; i < dir_len; i++) {
        uint8_t c = g_in2_buf[i];
        if (c <= 32U || c > 127U) {
            return 0U;
        }
    }

    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "\\\\");
    pos = append_bytes(g_out_buf, pos, OUT_BUF_SIZE, g_in_buf, server_len);
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "\\REMINST\\Setup\\English\\Images\\");
    pos = append_bytes(g_out_buf, pos, OUT_BUF_SIZE, g_in2_buf, dir_len);
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "\\i386");
    if (include_sif != 0U) {
        pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "\\Templates\\riprep.sif");
    }
    g_out_buf[pos] = 0U;
    return pos;
}

/*
 * Mirrors GetProductTypeFromPath switch in base/remoteboot/riprep/serverdlg.cpp.
 * Encodes (suite_mask << 16) | product_type, or 0xFFFFFFFF on unknown char.
 */
WASM_EXPORT uint32_t riprep_parse_product_type(uint32_t ch) {
    switch (ch) {
    case (uint32_t)'0': return VER_NT_WORKSTATION_VAL;
    case (uint32_t)'1': return VER_NT_SERVER_VAL;
    case (uint32_t)'2': return VER_NT_SERVER_VAL | (VER_SUITE_ENTERPRISE_VAL << 16);
    case (uint32_t)'3': return VER_NT_SERVER_VAL | ((VER_SUITE_ENTERPRISE_VAL | VER_SUITE_DATACENTER_VAL) << 16);
    case (uint32_t)'4': return VER_NT_WORKSTATION_VAL | (VER_SUITE_PERSONAL_VAL << 16);
    default:            return 0xFFFFFFFFU;
    }
}

/*
 * Mirrors VerifyServerAccess in base/remoteboot/riprep/serverdlg.cpp:
 * only ERROR_ACCESS_DENIED returns FALSE (0).
 */
WASM_EXPORT uint32_t riprep_check_server_access(uint32_t win32_err) {
    return (win32_err == ERROR_ACCESS_DENIED_VAL) ? 0U : 1U;
}

/* ---- Errorlog ring buffer (errorlog.cpp, logging.cpp) ---- */

WASM_EXPORT uint32_t riprep_log_has_error(void) {
    return g_error_occurred;
}

WASM_EXPORT uint32_t riprep_log_count(void) {
    return g_log_count;
}

WASM_EXPORT uint32_t riprep_log_total(void) {
    return g_log_total;
}

WASM_EXPORT uint32_t riprep_log_append(
    uint32_t timestamp,
    uint32_t error_code,
    uint32_t todo_id,
    uint32_t action,
    uint32_t text_len
) {
    uint32_t slot = g_log_head;
    uint32_t copy_len = text_len;
    uint32_t i = 0U;

    if (copy_len >= LOG_TEXT_MAX) {
        copy_len = LOG_TEXT_MAX - 1U;
    }
    if (copy_len > IN_BUF_SIZE) {
        copy_len = IN_BUF_SIZE;
    }

    g_log[slot].timestamp = timestamp;
    g_log[slot].errorCode = error_code;
    g_log[slot].todoId = todo_id;
    g_log[slot].action = action;
    g_log[slot].textLen = copy_len;
    while (i < copy_len) {
        g_log[slot].text[i] = g_in_buf[i];
        i++;
    }
    g_log[slot].text[copy_len] = 0U;

    if (error_code != ERROR_SUCCESS_VAL) {
        g_error_occurred = 1U;
    }

    g_log_head = (g_log_head + 1U) % MAX_LOG_ENTRIES;
    if (g_log_count < MAX_LOG_ENTRIES) {
        g_log_count++;
    }
    g_log_total++;
    return slot;
}

static uint32_t log_resolve_slot(uint32_t logical_idx) {
    uint32_t oldest;
    if (logical_idx >= g_log_count) {
        return 0xFFFFFFFFU;
    }
    if (g_log_count < MAX_LOG_ENTRIES) {
        return logical_idx;
    }
    oldest = g_log_head;
    return (oldest + logical_idx) % MAX_LOG_ENTRIES;
}

WASM_EXPORT uint32_t riprep_log_get_code(uint32_t idx) {
    uint32_t slot = log_resolve_slot(idx);
    return (slot == 0xFFFFFFFFU) ? 0xFFFFFFFFU : g_log[slot].errorCode;
}

WASM_EXPORT uint32_t riprep_log_get_todo(uint32_t idx) {
    uint32_t slot = log_resolve_slot(idx);
    return (slot == 0xFFFFFFFFU) ? 0xFFFFFFFFU : g_log[slot].todoId;
}

WASM_EXPORT uint32_t riprep_log_get_action(uint32_t idx) {
    uint32_t slot = log_resolve_slot(idx);
    return (slot == 0xFFFFFFFFU) ? 0xFFFFFFFFU : g_log[slot].action;
}

WASM_EXPORT uint32_t riprep_log_get_timestamp(uint32_t idx) {
    uint32_t slot = log_resolve_slot(idx);
    return (slot == 0xFFFFFFFFU) ? 0xFFFFFFFFU : g_log[slot].timestamp;
}

WASM_EXPORT uint32_t riprep_log_get_text(uint32_t idx) {
    uint32_t slot = log_resolve_slot(idx);
    uint32_t n;
    if (slot == 0xFFFFFFFFU) {
        g_out_buf[0] = 0U;
        return 0U;
    }
    n = append_bytes(g_out_buf, 0U, OUT_BUF_SIZE, g_log[slot].text, g_log[slot].textLen);
    g_out_buf[n] = 0U;
    return n;
}

/*
 * Formats log session header matching LogOpen in base/remoteboot/riprep/logging.cpp:
 * "*\r\n* MM/DD/YYYY HH:MM:SS\r\n*\r\n"
 */
WASM_EXPORT uint32_t riprep_log_format_header(
    uint32_t month,
    uint32_t day,
    uint32_t year,
    uint32_t hour,
    uint32_t minute,
    uint32_t second
) {
    uint32_t pos = 0U;
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "*\r\n* ");
    pos = append_uint_pad(g_out_buf, pos, OUT_BUF_SIZE, month, 2U);
    pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)'/');
    pos = append_uint_pad(g_out_buf, pos, OUT_BUF_SIZE, day, 2U);
    pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)'/');
    pos = append_uint_pad(g_out_buf, pos, OUT_BUF_SIZE, year, 4U);
    pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)' ');
    pos = append_uint_pad(g_out_buf, pos, OUT_BUF_SIZE, hour, 2U);
    pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)':');
    pos = append_uint_pad(g_out_buf, pos, OUT_BUF_SIZE, minute, 2U);
    pos = append_char(g_out_buf, pos, OUT_BUF_SIZE, (uint8_t)':');
    pos = append_uint_pad(g_out_buf, pos, OUT_BUF_SIZE, second, 2U);
    pos = append_cstr(g_out_buf, pos, OUT_BUF_SIZE, "\r\n*\r\n");
    g_out_buf[pos] = 0U;
    return pos;
}

/* ---- Dialog utilities (utils.cpp) ---- */

WASM_EXPORT int32_t riprep_center_x(int32_t scr_left, int32_t scr_right, int32_t dlg_width) {
    return scr_left + (((scr_right - scr_left) - dlg_width) / 2);
}

WASM_EXPORT int32_t riprep_center_y(int32_t scr_top, int32_t scr_bottom, int32_t dlg_height) {
    return scr_top + (((scr_bottom - scr_top) - dlg_height) / 2);
}

WASM_EXPORT uint32_t riprep_verify_cancel(uint32_t msgbox_result) {
    return (msgbox_result == IDYES_VAL) ? 1U : 0U;
}
