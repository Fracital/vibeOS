/*
 * NT 5.1 (Windows XP SP1) Local Print Spooler (localspl.dll)
 * core job state machine, printer status/attributes, shadow file (.SHD)
 * header helpers, print queue scheduler, and form size validators.
 *
 * Ported to freestanding C for wasm32-unknown-unknown (0 imports).
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/winspool.h:
 *       PRINTER_STATUS_* (lines 220-244),
 *       PRINTER_ATTRIBUTE_* (lines 247-263),
 *       NO_PRIORITY (0), MIN_PRIORITY (1), DEF_PRIORITY (1), MAX_PRIORITY (99),
 *       JOB_CONTROL_PAUSE (1) .. JOB_CONTROL_LAST_PAGE_EJECTED (7),
 *       JOB_STATUS_PAUSED (0x00000001) .. JOB_STATUS_COMPLETE (0x00001000).
 *   - printscan/print/spooler/localspl/spltypes.h:
 *       PRINTER_ATTRIBUTE_SETTABLE (lines 347-357),
 *       Internal JOB_PRINTING .. JOB_INTERRUPTED & JOB_STATUS_PRIVATE (lines 654-694),
 *       SHADOWFILE_2 / SF_SIGNATURE_2 (0x4966, 'If', line 860),
 *       SHADOWFILE_3 / SF_SIGNATURE_3 (0x4967, 'Ig', line 893),
 *       SF_VERSION_3 (3, line 894).
 *   - printscan/print/spooler/localspl/job.c:
 *       JobStatusMap (lines 37-60),
 *       PauseJob / ResumeJob / RestartJob (lines 939-1150),
 *       LocalSetJob switch on JOB_CONTROL_* (lines 1358-1522).
 *   - printscan/print/spooler/localspl/schedule.c:
 *       AssignFreeJobToFreePort eligibility and priority selection (lines 900-980).
 *   - printscan/print/spooler/localspl/forms.c:
 *       BuiltInForms dimensions in thousandths of mm (lines 57-141).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* Constants from public/sdk/inc/winspool.h                                  */
/* ------------------------------------------------------------------------- */

#define LSPL_NO_PRIORITY   0u
#define LSPL_MIN_PRIORITY  1u
#define LSPL_DEF_PRIORITY  1u
#define LSPL_MAX_PRIORITY  99u

/* JOB_CONTROL_* (winspool.h:377-383) */
#define LSPL_JOB_CONTROL_PAUSE              1u
#define LSPL_JOB_CONTROL_RESUME             2u
#define LSPL_JOB_CONTROL_CANCEL             3u
#define LSPL_JOB_CONTROL_RESTART            4u
#define LSPL_JOB_CONTROL_DELETE             5u
#define LSPL_JOB_CONTROL_SENT_TO_PRINTER    6u
#define LSPL_JOB_CONTROL_LAST_PAGE_EJECTED  7u

/* External JOB_STATUS_* (winspool.h:385-397) */
#define LSPL_JOB_STATUS_PAUSED              0x00000001u
#define LSPL_JOB_STATUS_ERROR               0x00000002u
#define LSPL_JOB_STATUS_DELETING            0x00000004u
#define LSPL_JOB_STATUS_SPOOLING            0x00000008u
#define LSPL_JOB_STATUS_PRINTING            0x00000010u
#define LSPL_JOB_STATUS_OFFLINE             0x00000020u
#define LSPL_JOB_STATUS_PAPEROUT            0x00000040u
#define LSPL_JOB_STATUS_PRINTED             0x00000080u
#define LSPL_JOB_STATUS_DELETED             0x00000100u
#define LSPL_JOB_STATUS_BLOCKED_DEVQ        0x00000200u
#define LSPL_JOB_STATUS_USER_INTERVENTION   0x00000400u
#define LSPL_JOB_STATUS_RESTART             0x00000800u
#define LSPL_JOB_STATUS_COMPLETE            0x00001000u

#define LSPL_JOB_STATUS_VALID_MASK          0x00001FFFu

/* Internal JOB_* flags (spltypes.h:654-682) */
#define LSPL_INT_JOB_PRINTING               0x00000001u
#define LSPL_INT_JOB_PAUSED                 0x00000002u
#define LSPL_INT_JOB_ERROR                  0x00000004u
#define LSPL_INT_JOB_OFFLINE                0x00000008u
#define LSPL_INT_JOB_PAPEROUT               0x00000010u
#define LSPL_INT_JOB_PENDING_DELETION       0x00000020u
#define LSPL_INT_JOB_SPOOLING               0x00000040u
#define LSPL_INT_JOB_DESPOOLING             0x00000080u
#define LSPL_INT_JOB_DIRECT                 0x00000100u
#define LSPL_INT_JOB_COMPLETE               0x00000200u
#define LSPL_INT_JOB_PRINTED                0x00000400u
#define LSPL_INT_JOB_RESTART                0x00000800u
#define LSPL_INT_JOB_BLOCKED_DEVQ           0x00100000u
#define LSPL_INT_JOB_DELETED                0x01000000u
#define LSPL_INT_JOB_COMPOUND               0x04000000u

/* PRINTER_STATUS_* (winspool.h:220-244) */
#define LSPL_PRINTER_STATUS_PAUSED            0x00000001u
#define LSPL_PRINTER_STATUS_ERROR             0x00000002u
#define LSPL_PRINTER_STATUS_PENDING_DELETION  0x00000004u
#define LSPL_PRINTER_STATUS_PAPER_JAM         0x00000008u
#define LSPL_PRINTER_STATUS_PAPER_OUT         0x00000010u
#define LSPL_PRINTER_STATUS_MANUAL_FEED       0x00000020u
#define LSPL_PRINTER_STATUS_PAPER_PROBLEM     0x00000040u
#define LSPL_PRINTER_STATUS_OFFLINE           0x00000080u
#define LSPL_PRINTER_STATUS_IO_ACTIVE         0x00000100u
#define LSPL_PRINTER_STATUS_BUSY              0x00000200u
#define LSPL_PRINTER_STATUS_PRINTING          0x00000400u
#define LSPL_PRINTER_STATUS_OUTPUT_BIN_FULL   0x00000800u
#define LSPL_PRINTER_STATUS_NOT_AVAILABLE     0x00001000u
#define LSPL_PRINTER_STATUS_WAITING           0x00002000u
#define LSPL_PRINTER_STATUS_PROCESSING        0x00004000u
#define LSPL_PRINTER_STATUS_INITIALIZING      0x00008000u
#define LSPL_PRINTER_STATUS_WARMING_UP        0x00010000u
#define LSPL_PRINTER_STATUS_TONER_LOW         0x00020000u
#define LSPL_PRINTER_STATUS_NO_TONER          0x00040000u
#define LSPL_PRINTER_STATUS_PAGE_PUNT         0x00080000u
#define LSPL_PRINTER_STATUS_USER_INTERVENTION 0x00100000u
#define LSPL_PRINTER_STATUS_OUT_OF_MEMORY     0x00200000u
#define LSPL_PRINTER_STATUS_DOOR_OPEN         0x00400000u
#define LSPL_PRINTER_STATUS_SERVER_UNKNOWN    0x00800000u
#define LSPL_PRINTER_STATUS_POWER_SAVE        0x01000000u

#define LSPL_PRINTER_STATUS_VALID_MASK        0x01FFFFFFu
#define LSPL_PRINTER_STATUS_BLOCKING_MASK (   \
    LSPL_PRINTER_STATUS_PAUSED |              \
    LSPL_PRINTER_STATUS_ERROR |               \
    LSPL_PRINTER_STATUS_PENDING_DELETION |    \
    LSPL_PRINTER_STATUS_PAPER_JAM |           \
    LSPL_PRINTER_STATUS_PAPER_OUT |           \
    LSPL_PRINTER_STATUS_OFFLINE |             \
    LSPL_PRINTER_STATUS_NOT_AVAILABLE |       \
    LSPL_PRINTER_STATUS_NO_TONER |            \
    LSPL_PRINTER_STATUS_USER_INTERVENTION |   \
    LSPL_PRINTER_STATUS_OUT_OF_MEMORY |       \
    LSPL_PRINTER_STATUS_DOOR_OPEN |           \
    LSPL_PRINTER_STATUS_SERVER_UNKNOWN )

/* PRINTER_ATTRIBUTE_* (winspool.h:247-263) */
#define LSPL_PRINTER_ATTRIBUTE_QUEUED            0x00000001u
#define LSPL_PRINTER_ATTRIBUTE_DIRECT            0x00000002u
#define LSPL_PRINTER_ATTRIBUTE_DEFAULT           0x00000004u
#define LSPL_PRINTER_ATTRIBUTE_SHARED            0x00000008u
#define LSPL_PRINTER_ATTRIBUTE_NETWORK           0x00000010u
#define LSPL_PRINTER_ATTRIBUTE_HIDDEN            0x00000020u
#define LSPL_PRINTER_ATTRIBUTE_LOCAL             0x00000040u
#define LSPL_PRINTER_ATTRIBUTE_ENABLE_DEVQ       0x00000080u
#define LSPL_PRINTER_ATTRIBUTE_KEEPPRINTEDJOBS   0x00000100u
#define LSPL_PRINTER_ATTRIBUTE_DO_COMPLETE_FIRST 0x00000200u
#define LSPL_PRINTER_ATTRIBUTE_WORK_OFFLINE      0x00000400u
#define LSPL_PRINTER_ATTRIBUTE_ENABLE_BIDI       0x00000800u
#define LSPL_PRINTER_ATTRIBUTE_RAW_ONLY          0x00001000u
#define LSPL_PRINTER_ATTRIBUTE_PUBLISHED         0x00002000u
#define LSPL_PRINTER_ATTRIBUTE_FAX               0x00004000u

#define LSPL_PRINTER_ATTRIBUTE_VALID_MASK        0x00007FFFu

/* PRINTER_ATTRIBUTE_SETTABLE (spltypes.h:347-357) */
#define LSPL_PRINTER_ATTRIBUTE_SETTABLE (     \
    LSPL_PRINTER_ATTRIBUTE_ENABLE_BIDI |      \
    LSPL_PRINTER_ATTRIBUTE_QUEUED |           \
    LSPL_PRINTER_ATTRIBUTE_DIRECT |           \
    LSPL_PRINTER_ATTRIBUTE_SHARED |           \
    LSPL_PRINTER_ATTRIBUTE_HIDDEN |           \
    LSPL_PRINTER_ATTRIBUTE_KEEPPRINTEDJOBS |  \
    LSPL_PRINTER_ATTRIBUTE_DO_COMPLETE_FIRST |\
    LSPL_PRINTER_ATTRIBUTE_ENABLE_DEVQ |      \
    LSPL_PRINTER_ATTRIBUTE_RAW_ONLY |         \
    LSPL_PRINTER_ATTRIBUTE_WORK_OFFLINE )

/* Shadow file (.SHD) signatures from spltypes.h:860,893-894 */
#define LSPL_SHD_SIGNATURE_NT4    0x4966u /* SF_SIGNATURE_2 'If' */
#define LSPL_SHD_SIGNATURE_WIN2K  0x4967u /* SF_SIGNATURE_3 'Ig' */
#define LSPL_SHD_SIGNATURE_WINXP  0x4967u /* SF_SIGNATURE_3 'Ig' */
#define LSPL_SHD_VERSION_2        2u
#define LSPL_SHD_VERSION_3        3u
#define LSPL_SHD_HEADER_SIZE      36u

#define LSPL_MAX_JOBS             32u
#define LSPL_INVALID_INDEX        0xFFFFFFFFu

/* ------------------------------------------------------------------------- */
/* Internal byte helpers (no libc memcpy/memset imports)                     */
/* ------------------------------------------------------------------------- */

static void lspl_zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0u;
    }
}

static void lspl_write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24) & 0xFFu);
}

static uint32_t lspl_read_u32_le(const uint8_t *src) {
    return ((uint32_t)src[0]) |
           ((uint32_t)src[1] << 8) |
           ((uint32_t)src[2] << 16) |
           ((uint32_t)src[3] << 24);
}

/* ------------------------------------------------------------------------- */
/* 1. JOB_STATUS_* bitmask & JOB_CONTROL_* state machine                     */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t lspl_job_status_valid(uint32_t status) {
    return ((status & ~LSPL_JOB_STATUS_VALID_MASK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t lspl_job_control_valid(uint32_t cmd) {
    return (cmd >= LSPL_JOB_CONTROL_PAUSE &&
            cmd <= LSPL_JOB_CONTROL_LAST_PAGE_EJECTED) ? 1u : 0u;
}

/* winspool.h:266-269: clamp to 1..99; NO_PRIORITY (0) maps to DEF_PRIORITY (1) */
WASM_EXPORT uint32_t lspl_job_clamp_priority(uint32_t priority) {
    if (priority == LSPL_NO_PRIORITY) {
        return LSPL_DEF_PRIORITY;
    }
    if (priority < LSPL_MIN_PRIORITY) {
        return LSPL_MIN_PRIORITY;
    }
    if (priority > LSPL_MAX_PRIORITY) {
        return LSPL_MAX_PRIORITY;
    }
    return priority;
}

/* Maps internal JOB_* bits to external JOB_STATUS_* bits (job.c:48-60). */
WASM_EXPORT uint32_t lspl_job_status_internal_to_external(uint32_t internal_status) {
    uint32_t ext = 0u;
    if (internal_status & LSPL_INT_JOB_PAUSED)           ext |= LSPL_JOB_STATUS_PAUSED;
    if (internal_status & LSPL_INT_JOB_ERROR)            ext |= LSPL_JOB_STATUS_ERROR;
    if (internal_status & LSPL_INT_JOB_PENDING_DELETION) ext |= LSPL_JOB_STATUS_DELETING;
    if (internal_status & LSPL_INT_JOB_SPOOLING)         ext |= LSPL_JOB_STATUS_SPOOLING;
    if (internal_status & LSPL_INT_JOB_PRINTING)         ext |= LSPL_JOB_STATUS_PRINTING;
    if (internal_status & LSPL_INT_JOB_COMPLETE)         ext |= LSPL_JOB_STATUS_COMPLETE;
    if (internal_status & LSPL_INT_JOB_OFFLINE)          ext |= LSPL_JOB_STATUS_OFFLINE;
    if (internal_status & LSPL_INT_JOB_PAPEROUT)         ext |= LSPL_JOB_STATUS_PAPEROUT;
    if (internal_status & LSPL_INT_JOB_PRINTED)          ext |= LSPL_JOB_STATUS_PRINTED;
    if (internal_status & LSPL_INT_JOB_BLOCKED_DEVQ)     ext |= LSPL_JOB_STATUS_BLOCKED_DEVQ;
    if (internal_status & LSPL_INT_JOB_DELETED)          ext |= LSPL_JOB_STATUS_DELETED;
    if (internal_status & LSPL_INT_JOB_COMPOUND)         ext |= LSPL_JOB_STATUS_DELETED;
    if (internal_status & LSPL_INT_JOB_RESTART)          ext |= LSPL_JOB_STATUS_RESTART;
    return ext;
}

/* Maps external JOB_STATUS_* bits to internal JOB_* bits (job.c:48-60). */
WASM_EXPORT uint32_t lspl_job_status_external_to_internal(uint32_t external_status) {
    uint32_t intern = 0u;
    if (external_status & LSPL_JOB_STATUS_PAUSED)       intern |= LSPL_INT_JOB_PAUSED;
    if (external_status & LSPL_JOB_STATUS_ERROR)        intern |= LSPL_INT_JOB_ERROR;
    if (external_status & LSPL_JOB_STATUS_DELETING)     intern |= LSPL_INT_JOB_PENDING_DELETION;
    if (external_status & LSPL_JOB_STATUS_SPOOLING)     intern |= LSPL_INT_JOB_SPOOLING;
    if (external_status & LSPL_JOB_STATUS_PRINTING)     intern |= LSPL_INT_JOB_PRINTING;
    if (external_status & LSPL_JOB_STATUS_COMPLETE)     intern |= LSPL_INT_JOB_COMPLETE;
    if (external_status & LSPL_JOB_STATUS_OFFLINE)      intern |= LSPL_INT_JOB_OFFLINE;
    if (external_status & LSPL_JOB_STATUS_PAPEROUT)     intern |= LSPL_INT_JOB_PAPEROUT;
    if (external_status & LSPL_JOB_STATUS_PRINTED)      intern |= LSPL_INT_JOB_PRINTED;
    if (external_status & LSPL_JOB_STATUS_BLOCKED_DEVQ) intern |= LSPL_INT_JOB_BLOCKED_DEVQ;
    if (external_status & LSPL_JOB_STATUS_DELETED)      intern |= LSPL_INT_JOB_DELETED;
    if (external_status & LSPL_JOB_STATUS_RESTART)      intern |= LSPL_INT_JOB_RESTART;
    return intern;
}

/*
 * Applies JOB_CONTROL_* to an external JOB_STATUS_* mask following
 * job.c PauseJob / ResumeJob / RestartJob / LocalSetJob transitions.
 */
WASM_EXPORT uint32_t lspl_job_apply_control(uint32_t status, uint32_t cmd, uint32_t printer_attrs) {
    uint32_t blocking;

    switch (cmd) {
    case LSPL_JOB_CONTROL_PAUSE:
        status |= LSPL_JOB_STATUS_PAUSED;
        break;

    case LSPL_JOB_CONTROL_RESUME:
        status &= ~LSPL_JOB_STATUS_PAUSED;
        break;

    case LSPL_JOB_CONTROL_DELETE:
        /* job.c:1386-1391: clear JOB_RESTART and delete */
        status &= ~LSPL_JOB_STATUS_RESTART;
        status |= LSPL_JOB_STATUS_DELETING;
        if (!(status & LSPL_JOB_STATUS_PRINTING)) {
            status |= LSPL_JOB_STATUS_DELETED;
        }
        break;

    case LSPL_JOB_CONTROL_CANCEL:
        /* job.c:1392-1427: legacy monitors use CANCEL as completion */
        blocking = LSPL_JOB_STATUS_SPOOLING | LSPL_JOB_STATUS_ERROR |
                   LSPL_JOB_STATUS_PAPEROUT | LSPL_JOB_STATUS_OFFLINE;
        if ((status & blocking) == 0u) {
            status |= LSPL_JOB_STATUS_PRINTED;
            status &= ~LSPL_JOB_STATUS_COMPLETE;
        }
        status &= ~LSPL_JOB_STATUS_PRINTING;
        status |= LSPL_JOB_STATUS_DELETING;
        break;

    case LSPL_JOB_CONTROL_RESTART:
        /* job.c:1110-1140: cannot restart if pending deletion or direct */
        if ((status & LSPL_JOB_STATUS_DELETING) != 0u) {
            return status;
        }
        if ((printer_attrs & LSPL_PRINTER_ATTRIBUTE_DIRECT) != 0u) {
            return status;
        }
        if ((status & (LSPL_JOB_STATUS_PRINTING |
                       LSPL_JOB_STATUS_PRINTED |
                       LSPL_JOB_STATUS_COMPLETE)) != 0u) {
            status |= LSPL_JOB_STATUS_RESTART;
            status &= ~(LSPL_JOB_STATUS_PRINTED | LSPL_JOB_STATUS_COMPLETE);
        }
        break;

    case LSPL_JOB_CONTROL_SENT_TO_PRINTER:
        /* job.c:1454-1515: only mark PRINTED when ENABLE_BIDI is clear */
        blocking = LSPL_JOB_STATUS_SPOOLING | LSPL_JOB_STATUS_ERROR |
                   LSPL_JOB_STATUS_PAPEROUT | LSPL_JOB_STATUS_OFFLINE;
        if ((status & blocking) == 0u) {
            if ((printer_attrs & LSPL_PRINTER_ATTRIBUTE_ENABLE_BIDI) == 0u) {
                status |= LSPL_JOB_STATUS_PRINTED;
                status &= ~(LSPL_JOB_STATUS_COMPLETE | LSPL_JOB_STATUS_PRINTING);
            }
        }
        break;

    case LSPL_JOB_CONTROL_LAST_PAGE_EJECTED:
        blocking = LSPL_JOB_STATUS_SPOOLING | LSPL_JOB_STATUS_ERROR |
                   LSPL_JOB_STATUS_PAPEROUT | LSPL_JOB_STATUS_OFFLINE;
        if ((status & blocking) == 0u) {
            status |= LSPL_JOB_STATUS_PRINTED;
            status &= ~(LSPL_JOB_STATUS_COMPLETE | LSPL_JOB_STATUS_PRINTING);
        }
        break;

    default:
        break;
    }

    return status;
}

/* Matches schedule.c:900-909 job eligibility check. */
WASM_EXPORT uint32_t lspl_job_can_schedule(uint32_t status, uint32_t printer_attrs) {
    uint32_t non_sched;

    if ((status & LSPL_JOB_STATUS_DELETING) != 0u &&
        (printer_attrs & LSPL_PRINTER_ATTRIBUTE_DIRECT) == 0u) {
        return 0u;
    }

    non_sched = LSPL_JOB_STATUS_PAUSED |
                LSPL_JOB_STATUS_PRINTING |
                LSPL_JOB_STATUS_COMPLETE |
                LSPL_JOB_STATUS_PRINTED |
                LSPL_JOB_STATUS_DELETED |
                LSPL_JOB_STATUS_BLOCKED_DEVQ;
    if ((status & non_sched) != 0u) {
        return 0u;
    }

    /* Direct or queued printers wait until spooling finishes (schedule.c:906-908). */
    if ((printer_attrs & (LSPL_PRINTER_ATTRIBUTE_DIRECT |
                          LSPL_PRINTER_ATTRIBUTE_QUEUED)) != 0u &&
        (status & LSPL_JOB_STATUS_SPOOLING) != 0u) {
        return 0u;
    }

    return 1u;
}

/* ------------------------------------------------------------------------- */
/* 2. PRINTER_STATUS_* & PRINTER_ATTRIBUTE_* flag validators                 */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t lspl_printer_status_valid(uint32_t status) {
    return ((status & ~LSPL_PRINTER_STATUS_VALID_MASK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t lspl_printer_status_is_ready(uint32_t status) {
    if (!lspl_printer_status_valid(status)) {
        return 0u;
    }
    return ((status & LSPL_PRINTER_STATUS_BLOCKING_MASK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t lspl_printer_attr_valid(uint32_t attrs) {
    return ((attrs & ~LSPL_PRINTER_ATTRIBUTE_VALID_MASK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t lspl_printer_attr_settable_mask(void) {
    return LSPL_PRINTER_ATTRIBUTE_SETTABLE;
}

WASM_EXPORT uint32_t lspl_printer_attr_is_settable(uint32_t attrs) {
    return ((attrs & ~LSPL_PRINTER_ATTRIBUTE_SETTABLE) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t lspl_printer_attr_filter_settable(uint32_t current_attrs, uint32_t new_attrs) {
    uint32_t preserved = current_attrs & ~LSPL_PRINTER_ATTRIBUTE_SETTABLE;
    uint32_t updated = new_attrs & LSPL_PRINTER_ATTRIBUTE_SETTABLE;
    return preserved | updated;
}

/* Returns non-zero bitmask of conflicting attribute pairs. */
WASM_EXPORT uint32_t lspl_printer_attr_conflicts(uint32_t attrs) {
    uint32_t conflicts = 0u;
    if ((attrs & LSPL_PRINTER_ATTRIBUTE_QUEUED) != 0u &&
        (attrs & LSPL_PRINTER_ATTRIBUTE_DIRECT) != 0u) {
        conflicts |= (LSPL_PRINTER_ATTRIBUTE_QUEUED | LSPL_PRINTER_ATTRIBUTE_DIRECT);
    }
    if ((attrs & LSPL_PRINTER_ATTRIBUTE_LOCAL) != 0u &&
        (attrs & LSPL_PRINTER_ATTRIBUTE_NETWORK) != 0u) {
        conflicts |= (LSPL_PRINTER_ATTRIBUTE_LOCAL | LSPL_PRINTER_ATTRIBUTE_NETWORK);
    }
    return conflicts;
}

/* ------------------------------------------------------------------------- */
/* 3. Shadow file (.SHD) header encode/decode/validate                       */
/* ------------------------------------------------------------------------- */

/*
 * Compact little-endian .SHD header buffer (36 bytes):
 *   offset  0: signature (SF_SIGNATURE_2=0x4966 or SF_SIGNATURE_3=0x4967)
 *   offset  4: cbHeader  (36)
 *   offset  8: JobId
 *   offset 12: Priority  (1..99)
 *   offset 16: Position  (1-based)
 *   offset 20: Status    (JOB_STATUS_*)
 *   offset 24: TotalPages
 *   offset 28: Size      (bytes)
 *   offset 32: Version   (2 for 0x4966, 3 for 0x4967)
 */
static uint8_t g_shd_buf[64];

WASM_EXPORT uint32_t lspl_shd_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_shd_buf;
}

WASM_EXPORT uint32_t lspl_shd_header_size(void) {
    return LSPL_SHD_HEADER_SIZE;
}

WASM_EXPORT uint32_t lspl_shd_signature_valid(uint32_t sig) {
    return (sig == LSPL_SHD_SIGNATURE_NT4 || sig == LSPL_SHD_SIGNATURE_WINXP) ? 1u : 0u;
}

WASM_EXPORT uint32_t lspl_shd_encode(
    uint32_t sig,
    uint32_t job_id,
    uint32_t priority,
    uint32_t position,
    uint32_t status,
    uint32_t total_pages,
    uint32_t size
) {
    uint32_t ver;

    if (!lspl_shd_signature_valid(sig) || job_id == 0u) {
        return 0u;
    }
    if (!lspl_job_status_valid(status)) {
        return 0u;
    }

    ver = (sig == LSPL_SHD_SIGNATURE_NT4) ? LSPL_SHD_VERSION_2 : LSPL_SHD_VERSION_3;
    lspl_zero_bytes(g_shd_buf, sizeof(g_shd_buf));
    lspl_write_u32_le(g_shd_buf + 0, sig);
    lspl_write_u32_le(g_shd_buf + 4, LSPL_SHD_HEADER_SIZE);
    lspl_write_u32_le(g_shd_buf + 8, job_id);
    lspl_write_u32_le(g_shd_buf + 12, lspl_job_clamp_priority(priority));
    lspl_write_u32_le(g_shd_buf + 16, position);
    lspl_write_u32_le(g_shd_buf + 20, status);
    lspl_write_u32_le(g_shd_buf + 24, total_pages);
    lspl_write_u32_le(g_shd_buf + 28, size);
    lspl_write_u32_le(g_shd_buf + 32, ver);
    return LSPL_SHD_HEADER_SIZE;
}

WASM_EXPORT uint32_t lspl_shd_validate_buf(uint32_t len) {
    uint32_t sig, cb_header, job_id, priority, status, ver, expected_ver;

    if (len < LSPL_SHD_HEADER_SIZE || len > sizeof(g_shd_buf)) {
        return 0u;
    }
    sig = lspl_read_u32_le(g_shd_buf + 0);
    if (!lspl_shd_signature_valid(sig)) {
        return 0u;
    }
    cb_header = lspl_read_u32_le(g_shd_buf + 4);
    if (cb_header < LSPL_SHD_HEADER_SIZE || cb_header > len) {
        return 0u;
    }
    job_id = lspl_read_u32_le(g_shd_buf + 8);
    if (job_id == 0u) {
        return 0u;
    }
    priority = lspl_read_u32_le(g_shd_buf + 12);
    if (priority < LSPL_MIN_PRIORITY || priority > LSPL_MAX_PRIORITY) {
        return 0u;
    }
    status = lspl_read_u32_le(g_shd_buf + 20);
    if (!lspl_job_status_valid(status)) {
        return 0u;
    }
    ver = lspl_read_u32_le(g_shd_buf + 32);
    expected_ver = (sig == LSPL_SHD_SIGNATURE_NT4) ? LSPL_SHD_VERSION_2 : LSPL_SHD_VERSION_3;
    if (ver != expected_ver) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t lspl_shd_get_field(uint32_t field_id) {
    if (field_id > 8u) {
        return 0u;
    }
    return lspl_read_u32_le(g_shd_buf + (field_id * 4u));
}

/* ------------------------------------------------------------------------- */
/* 4. Print queue job slot table                                             */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t active;
    uint32_t job_id;
    uint32_t seq;
    uint32_t priority;
    uint32_t status;
    uint32_t total_pages;
    uint32_t pages_printed;
    uint32_t size;
    uint32_t bytes_printed;
} lspl_job_slot_t;

static lspl_job_slot_t g_jobs[LSPL_MAX_JOBS];
static uint32_t g_next_job_id = 1u;
static uint32_t g_next_seq = 1u;
static uint32_t g_printer_attrs = LSPL_PRINTER_ATTRIBUTE_LOCAL | LSPL_PRINTER_ATTRIBUTE_QUEUED;

WASM_EXPORT void lspl_queue_reset(void) {
    lspl_zero_bytes((uint8_t *)g_jobs, sizeof(g_jobs));
    g_next_job_id = 1u;
    g_next_seq = 1u;
    g_printer_attrs = LSPL_PRINTER_ATTRIBUTE_LOCAL | LSPL_PRINTER_ATTRIBUTE_QUEUED;
}

WASM_EXPORT void lspl_queue_set_printer_attrs(uint32_t attrs) {
    g_printer_attrs = attrs & LSPL_PRINTER_ATTRIBUTE_VALID_MASK;
}

WASM_EXPORT uint32_t lspl_queue_get_printer_attrs(void) {
    return g_printer_attrs;
}

WASM_EXPORT uint32_t lspl_queue_find_slot(uint32_t job_id) {
    uint32_t i;
    if (job_id == 0u) {
        return LSPL_INVALID_INDEX;
    }
    for (i = 0; i < LSPL_MAX_JOBS; i++) {
        if (g_jobs[i].active != 0u && g_jobs[i].job_id == job_id) {
            return i;
        }
    }
    return LSPL_INVALID_INDEX;
}

WASM_EXPORT uint32_t lspl_queue_get_job_count(void) {
    uint32_t i, count = 0u;
    for (i = 0; i < LSPL_MAX_JOBS; i++) {
        if (g_jobs[i].active != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t lspl_queue_add_job(
    uint32_t priority,
    uint32_t total_pages,
    uint32_t size,
    uint32_t start_spooling
) {
    uint32_t i;
    uint32_t id;

    for (i = 0; i < LSPL_MAX_JOBS; i++) {
        if (g_jobs[i].active == 0u) {
            id = g_next_job_id++;
            if (g_next_job_id == 0u) {
                g_next_job_id = 1u;
            }
            g_jobs[i].active = 1u;
            g_jobs[i].job_id = id;
            g_jobs[i].seq = g_next_seq++;
            g_jobs[i].priority = lspl_job_clamp_priority(priority);
            g_jobs[i].status = (start_spooling != 0u) ? LSPL_JOB_STATUS_SPOOLING : 0u;
            g_jobs[i].total_pages = total_pages;
            g_jobs[i].pages_printed = 0u;
            g_jobs[i].size = size;
            g_jobs[i].bytes_printed = 0u;
            return id;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t lspl_queue_get_job_status(uint32_t job_id) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    if (idx == LSPL_INVALID_INDEX) {
        return 0u;
    }
    return g_jobs[idx].status;
}

WASM_EXPORT uint32_t lspl_queue_get_job_priority(uint32_t job_id) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    if (idx == LSPL_INVALID_INDEX) {
        return 0u;
    }
    return g_jobs[idx].priority;
}

WASM_EXPORT uint32_t lspl_queue_get_job_position(uint32_t job_id) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    uint32_t i, pos = 1u;
    if (idx == LSPL_INVALID_INDEX) {
        return 0u;
    }
    for (i = 0; i < LSPL_MAX_JOBS; i++) {
        if (i == idx || g_jobs[i].active == 0u) {
            continue;
        }
        if (g_jobs[i].priority > g_jobs[idx].priority ||
            (g_jobs[i].priority == g_jobs[idx].priority &&
             g_jobs[i].seq < g_jobs[idx].seq)) {
            pos++;
        }
    }
    return pos;
}

WASM_EXPORT uint32_t lspl_queue_get_job_pages_printed(uint32_t job_id) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    return (idx == LSPL_INVALID_INDEX) ? 0u : g_jobs[idx].pages_printed;
}

WASM_EXPORT uint32_t lspl_queue_get_job_bytes_printed(uint32_t job_id) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    return (idx == LSPL_INVALID_INDEX) ? 0u : g_jobs[idx].bytes_printed;
}

WASM_EXPORT uint32_t lspl_queue_get_job_total_pages(uint32_t job_id) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    return (idx == LSPL_INVALID_INDEX) ? 0u : g_jobs[idx].total_pages;
}

WASM_EXPORT uint32_t lspl_queue_get_job_size(uint32_t job_id) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    return (idx == LSPL_INVALID_INDEX) ? 0u : g_jobs[idx].size;
}

WASM_EXPORT uint32_t lspl_queue_finish_spool(uint32_t job_id, uint32_t total_pages, uint32_t size) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    if (idx == LSPL_INVALID_INDEX) {
        return 0u;
    }
    g_jobs[idx].status &= ~LSPL_JOB_STATUS_SPOOLING;
    g_jobs[idx].total_pages = total_pages;
    g_jobs[idx].size = size;
    return 1u;
}

WASM_EXPORT uint32_t lspl_queue_record_progress(uint32_t job_id, uint32_t pages_delta, uint32_t bytes_delta) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    uint32_t next_pages, next_bytes;
    if (idx == LSPL_INVALID_INDEX) {
        return 0u;
    }
    next_pages = g_jobs[idx].pages_printed + pages_delta;
    if (next_pages < g_jobs[idx].pages_printed || next_pages > g_jobs[idx].total_pages) {
        next_pages = g_jobs[idx].total_pages;
    }
    next_bytes = g_jobs[idx].bytes_printed + bytes_delta;
    if (next_bytes < g_jobs[idx].bytes_printed || next_bytes > g_jobs[idx].size) {
        next_bytes = g_jobs[idx].size;
    }
    g_jobs[idx].pages_printed = next_pages;
    g_jobs[idx].bytes_printed = next_bytes;
    return 1u;
}

WASM_EXPORT uint32_t lspl_queue_control_job(uint32_t job_id, uint32_t cmd) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    uint32_t new_status;
    if (idx == LSPL_INVALID_INDEX || !lspl_job_control_valid(cmd)) {
        return 0u;
    }
    new_status = lspl_job_apply_control(g_jobs[idx].status, cmd, g_printer_attrs);
    g_jobs[idx].status = new_status;
    if (cmd == LSPL_JOB_CONTROL_RESTART && (new_status & LSPL_JOB_STATUS_RESTART) != 0u) {
        g_jobs[idx].pages_printed = 0u;
        g_jobs[idx].bytes_printed = 0u;
    }
    if ((cmd == LSPL_JOB_CONTROL_DELETE || cmd == LSPL_JOB_CONTROL_CANCEL) &&
        (new_status & LSPL_JOB_STATUS_DELETED) != 0u) {
        g_jobs[idx].active = 0u;
    } else if (cmd == LSPL_JOB_CONTROL_CANCEL &&
               (g_printer_attrs & LSPL_PRINTER_ATTRIBUTE_KEEPPRINTEDJOBS) == 0u) {
        g_jobs[idx].active = 0u;
    }
    return 1u;
}

/*
 * Selects highest-priority eligible job with FIFO tie-break (seq ascending),
 * marks it JOB_STATUS_PRINTING, and returns its JobId (0 if none eligible).
 */
WASM_EXPORT uint32_t lspl_queue_schedule_next(void) {
    uint32_t i;
    uint32_t best_idx = LSPL_INVALID_INDEX;

    for (i = 0; i < LSPL_MAX_JOBS; i++) {
        if (g_jobs[i].active == 0u) {
            continue;
        }
        if (!lspl_job_can_schedule(g_jobs[i].status, g_printer_attrs)) {
            continue;
        }
        if (best_idx == LSPL_INVALID_INDEX ||
            g_jobs[i].priority > g_jobs[best_idx].priority ||
            (g_jobs[i].priority == g_jobs[best_idx].priority &&
             g_jobs[i].seq < g_jobs[best_idx].seq)) {
            best_idx = i;
        }
    }

    if (best_idx == LSPL_INVALID_INDEX) {
        return 0u;
    }
    g_jobs[best_idx].status |= LSPL_JOB_STATUS_PRINTING;
    return g_jobs[best_idx].job_id;
}

WASM_EXPORT uint32_t lspl_queue_complete_job(uint32_t job_id) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    if (idx == LSPL_INVALID_INDEX) {
        return 0u;
    }
    g_jobs[idx].pages_printed = g_jobs[idx].total_pages;
    g_jobs[idx].bytes_printed = g_jobs[idx].size;
    g_jobs[idx].status &= ~(LSPL_JOB_STATUS_PRINTING | LSPL_JOB_STATUS_COMPLETE);
    g_jobs[idx].status |= LSPL_JOB_STATUS_PRINTED;
    if ((g_printer_attrs & LSPL_PRINTER_ATTRIBUTE_KEEPPRINTEDJOBS) == 0u) {
        g_jobs[idx].active = 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t lspl_queue_export_shd(uint32_t job_id, uint32_t sig) {
    uint32_t idx = lspl_queue_find_slot(job_id);
    uint32_t pos;
    if (idx == LSPL_INVALID_INDEX) {
        return 0u;
    }
    pos = lspl_queue_get_job_position(job_id);
    return lspl_shd_encode(
        sig,
        g_jobs[idx].job_id,
        g_jobs[idx].priority,
        pos,
        g_jobs[idx].status,
        g_jobs[idx].total_pages,
        g_jobs[idx].size
    );
}

/* ------------------------------------------------------------------------- */
/* 5. FORM_INFO_1 paper form size validator (forms.c:57-141, 0.001 mm units) */
/* ------------------------------------------------------------------------- */

typedef struct {
    uint32_t width;
    uint32_t height;
} lspl_form_preset_t;

static const lspl_form_preset_t g_form_presets[] = {
    { 215900u, 279400u }, /* 0: Letter    (8.5 x 11 in)     */
    { 215900u, 355600u }, /* 1: Legal     (8.5 x 14 in)     */
    { 210000u, 297000u }, /* 2: A4        (210 x 297 mm)    */
    { 148000u, 210000u }, /* 3: A5        (148 x 210 mm)    */
    { 279400u, 431800u }, /* 4: Tabloid   (11 x 17 in)      */
    { 297000u, 420000u }, /* 5: A3        (297 x 420 mm)    */
    { 184150u, 266700u }, /* 6: Executive (7.25 x 10.5 in)  */
    { 139700u, 215900u }  /* 7: Statement (5.5 x 8.5 in)    */
};

#define LSPL_FORM_PRESET_COUNT ((uint32_t)(sizeof(g_form_presets) / sizeof(g_form_presets[0])))

WASM_EXPORT uint32_t lspl_form_preset_count(void) {
    return LSPL_FORM_PRESET_COUNT;
}

WASM_EXPORT uint32_t lspl_form_preset_width(uint32_t preset_id) {
    if (preset_id >= LSPL_FORM_PRESET_COUNT) {
        return 0u;
    }
    return g_form_presets[preset_id].width;
}

WASM_EXPORT uint32_t lspl_form_preset_height(uint32_t preset_id) {
    if (preset_id >= LSPL_FORM_PRESET_COUNT) {
        return 0u;
    }
    return g_form_presets[preset_id].height;
}

WASM_EXPORT uint32_t lspl_form_validate(
    uint32_t width,
    uint32_t height,
    uint32_t left,
    uint32_t top,
    uint32_t right,
    uint32_t bottom
) {
    if (width == 0u || height == 0u) {
        return 0u;
    }
    if (left >= right || right > width) {
        return 0u;
    }
    if (top >= bottom || bottom > height) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t lspl_form_imageable_width(uint32_t left, uint32_t right) {
    return (right > left) ? (right - left) : 0u;
}

WASM_EXPORT uint32_t lspl_form_imageable_height(uint32_t top, uint32_t bottom) {
    return (bottom > top) ? (bottom - top) : 0u;
}

WASM_EXPORT uint32_t lspl_form_match_preset(uint32_t width, uint32_t height) {
    uint32_t i;
    for (i = 0; i < LSPL_FORM_PRESET_COUNT; i++) {
        if (g_form_presets[i].width == width && g_form_presets[i].height == height) {
            return i;
        }
    }
    return LSPL_INVALID_INDEX;
}
