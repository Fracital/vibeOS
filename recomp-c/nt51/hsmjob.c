/*
 * Standalone freestanding C -> WASM port of NT 5.1 HSM Job Scheduler,
 * Policy/Rule Evaluator, Resource Action Dispatcher, and Session State Machine.
 *
 * Source references (NT 5.1 XPSP1):
 *   base/fs/hsm/inc/job.h
 *   base/fs/hsm/types/job/jobdef.idl
 *   base/fs/hsm/job/hsmacrsc.h
 *   base/fs/hsm/job/hsmacrsc.cpp
 *   base/fs/hsm/job/hsmcrit.h
 *   base/fs/hsm/job/hsmphase.h
 *   base/fs/hsm/job/hsmpolcy.h
 *   base/fs/hsm/job/hsmrule.h
 *   base/fs/hsm/job/hsmrule.cpp
 *   base/fs/hsm/job/hsmsess.h
 *   base/fs/hsm/job/hsmsess.cpp
 *   base/fs/hsm/job/hsmsesst.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Scale constants from base/fs/hsm/inc/job.h (1% and 100%). */
#define HSM_JOBSCALE_1                  0x0010u
#define HSM_JOBSCALE_100                0x0640u

/* HSM_JOB_ACTION from base/fs/hsm/types/job/jobdef.idl */
#define HSM_JOB_ACTION_UNKNOWN          0u
#define HSM_JOB_ACTION_COPY             1u
#define HSM_JOB_ACTION_DELETE           2u
#define HSM_JOB_ACTION_MOVE             3u
#define HSM_JOB_ACTION_NONE             4u
#define HSM_JOB_ACTION_PREMIGRATE       5u
#define HSM_JOB_ACTION_RECALL           6u
#define HSM_JOB_ACTION_RECYCLE          7u
#define HSM_JOB_ACTION_REPAIR           8u
#define HSM_JOB_ACTION_SCAN             9u
#define HSM_JOB_ACTION_TRUNCATE         10u
#define HSM_JOB_ACTION_UNMANAGE         11u
#define HSM_JOB_ACTION_VALIDATE         12u
#define HSM_JOB_ACTION_COUNT            13u

/* HSM_JOB_ACTION_ON_RESOURCE from jobdef.idl */
#define HSM_JOB_ACTION_ON_RESOURCE_PRE_VALIDATE   0u
#define HSM_JOB_ACTION_ON_RESOURCE_POST_VALIDATE  1u

/* Extended concrete action-on-resource classes from hsmacrsc.h / hsmacrsc.cpp */
#define HSM_ACRSC_NONE                  0u
#define HSM_ACRSC_PRE_VALIDATE          1u
#define HSM_ACRSC_POST_VALIDATE         2u
#define HSM_ACRSC_PRE_UNMANAGE          3u
#define HSM_ACRSC_PRE_SCAN_UNMANAGE     4u
#define HSM_ACRSC_POST_UNMANAGE         5u

/* Side-effect bitmask produced by CHsmActionOnResource*::Do() in hsmacrsc.cpp */
#define HSM_ACRSC_OP_BEGIN_VALIDATE     0x00000001u
#define HSM_ACRSC_OP_END_VALIDATE       0x00000002u
#define HSM_ACRSC_OP_PRESCAN_UNMANAGE   0x00000004u
#define HSM_ACRSC_OP_TERM_UNMANAGE_DB   0x00000008u
#define HSM_ACRSC_OP_REMOVE_MANAGED_RES 0x00000010u

/* HSM_JOB_EVENT from jobdef.idl */
#define HSM_JOB_EVENT_CANCEL            0u
#define HSM_JOB_EVENT_FAIL              1u
#define HSM_JOB_EVENT_LOWER_PRIORITY    2u
#define HSM_JOB_EVENT_PAUSE             3u
#define HSM_JOB_EVENT_RAISE_PRIORITY    4u
#define HSM_JOB_EVENT_RESUME            5u
#define HSM_JOB_EVENT_START             6u
#define HSM_JOB_EVENT_SUSPEND           7u
#define HSM_JOB_EVENT_COUNT             8u

/* HSM_JOB_PHASE from jobdef.idl */
#define HSM_JOB_PHASE_ALL               0u
#define HSM_JOB_PHASE_SCAN              1u
#define HSM_JOB_PHASE_FSA_ACTION        2u
#define HSM_JOB_PHASE_MOVE_ACTION       3u
#define HSM_JOB_PHASE_POST_ACTION       4u
#define HSM_JOB_PHASE_COUNT             5u

/* HSM_JOB_PRIORITY from jobdef.idl */
#define HSM_JOB_PRIORITY_IDLE           0u
#define HSM_JOB_PRIORITY_LOWEST         1u
#define HSM_JOB_PRIORITY_LOW            2u
#define HSM_JOB_PRIORITY_NORMAL         3u
#define HSM_JOB_PRIORITY_HIGH           4u
#define HSM_JOB_PRIORITY_HIGHEST        5u
#define HSM_JOB_PRIORITY_CRITICAL       6u
#define HSM_JOB_PRIORITY_COUNT          7u

/* HSM_JOB_MEDIA_STATE from jobdef.idl */
#define HSM_JOB_MEDIA_STATE_IDLE        0u
#define HSM_JOB_MEDIA_STATE_UNAVAILABLE 1u
#define HSM_JOB_MEDIA_STATE_MOUNTING    2u
#define HSM_JOB_MEDIA_STATE_MOUNTED     3u
#define HSM_JOB_MEDIA_STATE_TRANSFERRING 4u
#define HSM_JOB_MEDIA_STATE_TRANSFERRED 5u
#define HSM_JOB_MEDIA_STATE_DISMOUNTING 6u
#define HSM_JOB_MEDIA_STATE_DISMOUNTED  7u
#define HSM_JOB_MEDIA_STATE_BUSY        8u
#define HSM_JOB_MEDIA_STATE_FAILED      9u

/* HSM_JOB_MEDIA_TYPE from jobdef.idl */
#define HSM_JOB_MEDIA_TYPE_UNKNOWN      0u
#define HSM_JOB_MEDIA_TYPE_FIXED_MAG    1u
#define HSM_JOB_MEDIA_TYPE_REMOVABLE_MAG 2u
#define HSM_JOB_MEDIA_TYPE_OPTICAL      3u
#define HSM_JOB_MEDIA_TYPE_TAPE         4u

/* HSM_JOB_STATE from jobdef.idl */
#define HSM_JOB_STATE_ACTIVE            0u
#define HSM_JOB_STATE_CANCELLED         1u
#define HSM_JOB_STATE_CANCELLING        2u
#define HSM_JOB_STATE_DONE              3u
#define HSM_JOB_STATE_FAILED            4u
#define HSM_JOB_STATE_IDLE              5u
#define HSM_JOB_STATE_PAUSED            6u
#define HSM_JOB_STATE_PAUSING           7u
#define HSM_JOB_STATE_RESUMING          8u
#define HSM_JOB_STATE_SKIPPED           9u
#define HSM_JOB_STATE_STARTING          10u
#define HSM_JOB_STATE_SUSPENDED         11u
#define HSM_JOB_STATE_SUSPENDING        12u
#define HSM_JOB_STATE_COUNT             13u

/* HSM_JOB_DEF_TYPE from jobdef.idl */
#define HSM_JOB_DEF_TYPE_MANAGE         0u
#define HSM_JOB_DEF_TYPE_RECALL         1u
#define HSM_JOB_DEF_TYPE_TRUNCATE       2u
#define HSM_JOB_DEF_TYPE_UNMANAGE       3u
#define HSM_JOB_DEF_TYPE_VALIDATE       4u
#define HSM_JOB_DEF_TYPE_FULL_UNMANAGE  5u
#define HSM_JOB_DEF_TYPE_QUICK_UNMANAGE 6u
#define HSM_JOB_DEF_TYPE_COUNT          7u

/* Session log control bits from base/fs/hsm/inc/job.h */
#define HSM_JOB_LOG_NONE                0x00000000u
#define HSM_JOB_LOG_EVENT               0x00000001u
#define HSM_JOB_LOG_ITEMMOSTFAIL        0x00000002u
#define HSM_JOB_LOG_ITEMALLFAIL         0x00000004u
#define HSM_JOB_LOG_ITEMALL             0x00000008u
#define HSM_JOB_LOG_HR                  0x00000010u
#define HSM_JOB_LOG_MEDIASTATE          0x00000020u
#define HSM_JOB_LOG_PRIORITY            0x00000040u
#define HSM_JOB_LOG_STATE               0x00000080u
#define HSM_JOB_LOG_STRING              0x00000100u
#define HSM_JOB_LOG_NORMAL              (HSM_JOB_LOG_ITEMMOSTFAIL | HSM_JOB_LOG_HR | HSM_JOB_LOG_STATE)

/* Criteria bitmask matching CHsmCrit* subclasses in base/fs/hsm/job/hsmcrit.h */
#define HSM_CRIT_ALWAYS                 0x00000001u
#define HSM_CRIT_COMPRESSED             0x00000002u
#define HSM_CRIT_LINKED                 0x00000004u
#define HSM_CRIT_MBIT                   0x00000008u
#define HSM_CRIT_MANAGEABLE             0x00000010u
#define HSM_CRIT_MIGRATED               0x00000020u
#define HSM_CRIT_PREMIGRATED            0x00000040u
#define HSM_CRIT_ACCESS_TIME            0x00000080u
#define HSM_CRIT_GROUP                  0x00000100u
#define HSM_CRIT_LOGICAL_SIZE           0x00000200u
#define HSM_CRIT_MODIFY_TIME            0x00000400u
#define HSM_CRIT_OWNER                  0x00000800u
#define HSM_CRIT_PHYSICAL_SIZE          0x00001000u

/* Resource action phase kind selector */
#define HSM_ACRSC_PHASE_PRE             0u
#define HSM_ACRSC_PHASE_PRESCAN         1u
#define HSM_ACRSC_PHASE_POST            2u

/* Stats field selectors for hsmjob_phase_get_stats / hsmjob_total_get_stats */
#define HSM_STAT_ITEMS                  0u
#define HSM_STAT_SIZE_LO                1u
#define HSM_STAT_SIZE_HI                2u
#define HSM_STAT_SKIPPED_ITEMS          3u
#define HSM_STAT_SKIPPED_SIZE_LO        4u
#define HSM_STAT_SKIPPED_SIZE_HI        5u
#define HSM_STAT_ERROR_ITEMS            6u
#define HSM_STAT_ERROR_SIZE_LO          7u
#define HSM_STAT_ERROR_SIZE_HI          8u

/* Aggregate policy evaluation stats selectors */
#define HSM_EVAL_STAT_EVALUATED         0u
#define HSM_EVAL_STAT_MATCHED_INCLUDE   1u
#define HSM_EVAL_STAT_MATCHED_EXCLUDE   2u
#define HSM_EVAL_STAT_NO_MATCH          3u
#define HSM_EVAL_STAT_ERRORS            4u

#define HSM_IO_BUF_CAP                  260u
#define HSM_MAX_RULES                   32u
#define HSM_PATTERN_CAP                 64u

struct HsmStats {
    uint32_t items;
    uint32_t size_lo;
    uint32_t size_hi;
    uint32_t skipped_items;
    uint32_t skipped_size_lo;
    uint32_t skipped_size_hi;
    uint32_t error_items;
    uint32_t error_size_lo;
    uint32_t error_size_hi;
};

struct HsmPhaseState {
    uint32_t state;
    uint32_t priority;
    uint32_t media_state;
    uint32_t mount_count;
    uint32_t transfer_count;
    struct HsmStats stats;
};

struct HsmRuleEntry {
    uint32_t used;
    uint32_t is_include;
    uint32_t is_user_defined;
    uint32_t is_used_in_subdirs;
    uint32_t required_crit_mask;
    uint32_t excluded_crit_mask;
    uint32_t min_logical_size;
    uint32_t min_access_age_days;
    uint32_t action;
    uint32_t pattern_len;
    uint8_t pattern[HSM_PATTERN_CAP];
};

/* Static state keeps stack usage minimal (64 KiB wasm stack). */
static uint8_t g_io_buf[HSM_IO_BUF_CAP];
static struct HsmPhaseState g_phases[HSM_JOB_PHASE_COUNT];
static struct HsmStats g_action_totals[HSM_JOB_ACTION_COUNT];
static struct HsmRuleEntry g_rules[HSM_MAX_RULES];

static uint32_t g_session_state;
static uint32_t g_session_active_phases;
static uint32_t g_session_log_control;
static uint32_t g_session_is_canceling;
static uint32_t g_policy_scale;
static uint32_t g_policy_uses_defaults;
static uint32_t g_policy_default_action;
static uint32_t g_rule_count;

static uint32_t g_eval_count;
static uint32_t g_eval_matched_include;
static uint32_t g_eval_matched_exclude;
static uint32_t g_eval_no_match;
static uint32_t g_eval_errors;

/* Manual byte loops avoid emitting memcpy/memset imports. */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

static void zero_stats(struct HsmStats *s) {
    s->items = 0;
    s->size_lo = 0;
    s->size_hi = 0;
    s->skipped_items = 0;
    s->skipped_size_lo = 0;
    s->skipped_size_hi = 0;
    s->error_items = 0;
    s->error_size_lo = 0;
    s->error_size_hi = 0;
}

static void add_u64_split(uint32_t *lo, uint32_t *hi, uint32_t add_lo, uint32_t add_hi) {
    uint32_t prev = *lo;
    uint32_t next = prev + add_lo;
    uint32_t carry = (next < prev) ? 1u : 0u;
    *lo = next;
    *hi = *hi + add_hi + carry;
}

static uint32_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint32_t)(c - (uint8_t)('a' - 'A'));
    }
    return (uint32_t)c;
}

/* State group predicates matching base/fs/hsm/inc/job.h macros. */
WASM_EXPORT uint32_t hsmjob_state_is_active(uint32_t state) {
    return (state == HSM_JOB_STATE_ACTIVE ||
            state == HSM_JOB_STATE_CANCELLING ||
            state == HSM_JOB_STATE_PAUSING ||
            state == HSM_JOB_STATE_RESUMING ||
            state == HSM_JOB_STATE_STARTING ||
            state == HSM_JOB_STATE_SUSPENDING) ? 1u : 0u;
}

WASM_EXPORT uint32_t hsmjob_state_is_done(uint32_t state) {
    return (state == HSM_JOB_STATE_DONE ||
            state == HSM_JOB_STATE_CANCELLED ||
            state == HSM_JOB_STATE_FAILED ||
            state == HSM_JOB_STATE_SKIPPED ||
            state == HSM_JOB_STATE_SUSPENDED) ? 1u : 0u;
}

WASM_EXPORT uint32_t hsmjob_state_is_paused(uint32_t state) {
    return (state == HSM_JOB_STATE_PAUSED) ? 1u : 0u;
}

/* Exported shared I/O buffer for rule patterns and file names. */
WASM_EXPORT uint32_t hsmjob_get_buf_ptr(void) {
    return (uint32_t)(__UINTPTR_TYPE__)g_io_buf;
}

WASM_EXPORT uint32_t hsmjob_get_buf_cap(void) {
    return HSM_IO_BUF_CAP;
}

/*
 * Map HSM_JOB_DEF_TYPE and resource action phase (PRE / PRESCAN / POST)
 * to concrete CHsmActionOnResource* class IDs from hsmacrsc.h.
 */
WASM_EXPORT uint32_t hsmjob_acrsc_for_def_type(uint32_t def_type, uint32_t phase_kind) {
    if (def_type == HSM_JOB_DEF_TYPE_VALIDATE) {
        if (phase_kind == HSM_ACRSC_PHASE_PRE) {
            return HSM_ACRSC_PRE_VALIDATE;
        }
        if (phase_kind == HSM_ACRSC_PHASE_POST) {
            return HSM_ACRSC_POST_VALIDATE;
        }
        return HSM_ACRSC_NONE;
    }

    if (def_type == HSM_JOB_DEF_TYPE_UNMANAGE ||
        def_type == HSM_JOB_DEF_TYPE_FULL_UNMANAGE ||
        def_type == HSM_JOB_DEF_TYPE_QUICK_UNMANAGE) {
        if (phase_kind == HSM_ACRSC_PHASE_PRE) {
            return HSM_ACRSC_PRE_UNMANAGE;
        }
        if (phase_kind == HSM_ACRSC_PHASE_PRESCAN) {
            return HSM_ACRSC_PRE_SCAN_UNMANAGE;
        }
        if (phase_kind == HSM_ACRSC_PHASE_POST) {
            return HSM_ACRSC_POST_UNMANAGE;
        }
        return HSM_ACRSC_NONE;
    }

    return HSM_ACRSC_NONE;
}

/*
 * Return operation bitmask performed by CHsmActionOnResource*::Do()
 * in base/fs/hsm/job/hsmacrsc.cpp.
 */
WASM_EXPORT uint32_t hsmjob_acrsc_ops(uint32_t acrsc_kind, uint32_t state) {
    if (acrsc_kind == HSM_ACRSC_PRE_VALIDATE) {
        return HSM_ACRSC_OP_BEGIN_VALIDATE;
    }
    if (acrsc_kind == HSM_ACRSC_POST_VALIDATE) {
        return HSM_ACRSC_OP_END_VALIDATE;
    }
    if (acrsc_kind == HSM_ACRSC_PRE_UNMANAGE || acrsc_kind == HSM_ACRSC_PRE_SCAN_UNMANAGE) {
        return HSM_ACRSC_OP_PRESCAN_UNMANAGE;
    }
    if (acrsc_kind == HSM_ACRSC_POST_UNMANAGE) {
        /* CHsmActionOnResourcePostUnmanage::Do terminates unmanage DB and removes
         * the resource from the HSM server's managed resource collection. */
        if (hsmjob_state_is_done(state) || state == HSM_JOB_STATE_IDLE) {
            return HSM_ACRSC_OP_TERM_UNMANAGE_DB | HSM_ACRSC_OP_REMOVE_MANAGED_RES;
        }
        return HSM_ACRSC_OP_TERM_UNMANAGE_DB;
    }
    return 0u;
}

/* Reset session state and all per-phase/per-action counters. */
WASM_EXPORT void hsmjob_session_reset(uint32_t log_control) {
    uint32_t i;
    g_session_state = HSM_JOB_STATE_IDLE;
    g_session_active_phases = 0;
    g_session_log_control = log_control;
    g_session_is_canceling = 0;

    for (i = 0; i < HSM_JOB_PHASE_COUNT; i++) {
        g_phases[i].state = HSM_JOB_STATE_IDLE;
        g_phases[i].priority = HSM_JOB_PRIORITY_NORMAL;
        g_phases[i].media_state = HSM_JOB_MEDIA_STATE_IDLE;
        g_phases[i].mount_count = 0;
        g_phases[i].transfer_count = 0;
        zero_stats(&g_phases[i].stats);
    }

    for (i = 0; i < HSM_JOB_ACTION_COUNT; i++) {
        zero_stats(&g_action_totals[i]);
    }
}

WASM_EXPORT uint32_t hsmjob_session_should_log(uint32_t log_bit) {
    return ((g_session_log_control & log_bit) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t hsmjob_session_get_state(void) {
    return g_session_state;
}

WASM_EXPORT uint32_t hsmjob_session_get_active_phases(void) {
    return g_session_active_phases;
}

WASM_EXPORT uint32_t hsmjob_session_is_canceling(void) {
    return g_session_is_canceling;
}

WASM_EXPORT uint32_t hsmjob_phase_get_state(uint32_t phase) {
    if (phase >= HSM_JOB_PHASE_COUNT) {
        return HSM_JOB_STATE_IDLE;
    }
    if (phase == HSM_JOB_PHASE_ALL) {
        return g_session_state;
    }
    return g_phases[phase].state;
}

WASM_EXPORT uint32_t hsmjob_phase_get_priority(uint32_t phase) {
    if (phase >= HSM_JOB_PHASE_COUNT) {
        return HSM_JOB_PRIORITY_NORMAL;
    }
    return g_phases[phase].priority;
}

/*
 * Precedence ranking for terminal/inactive session aggregation from
 * CHsmSession::ProcessState in base/fs/hsm/job/hsmsess.cpp:
 *   1) CANCELLED
 *   2) FAILED
 *   3) SUSPENDED
 *   4) IDLE
 *   5) PAUSED
 *   6) DONE
 */
static uint32_t recompute_aggregate_inactive_state(uint32_t fallback_state) {
    uint32_t i;
    uint32_t set_state = fallback_state;
    uint32_t should_set = 0;

    for (i = 1; i < HSM_JOB_PHASE_COUNT; i++) {
        uint32_t other = g_phases[i].state;
        switch (other) {
            case HSM_JOB_STATE_CANCELLED:
                should_set = 1u;
                set_state = other;
                break;
            case HSM_JOB_STATE_FAILED:
                if (set_state != HSM_JOB_STATE_CANCELLED) {
                    should_set = 1u;
                    set_state = other;
                }
                break;
            case HSM_JOB_STATE_SUSPENDED:
                if (set_state != HSM_JOB_STATE_CANCELLED &&
                    set_state != HSM_JOB_STATE_FAILED) {
                    should_set = 1u;
                    set_state = other;
                }
                break;
            case HSM_JOB_STATE_IDLE:
                if (set_state != HSM_JOB_STATE_CANCELLED &&
                    set_state != HSM_JOB_STATE_FAILED &&
                    set_state != HSM_JOB_STATE_SUSPENDED) {
                    should_set = 1u;
                    set_state = other;
                }
                break;
            case HSM_JOB_STATE_PAUSED:
                if (set_state == HSM_JOB_STATE_DONE) {
                    should_set = 1u;
                    set_state = other;
                }
                break;
            case HSM_JOB_STATE_DONE:
                if (set_state == HSM_JOB_STATE_DONE) {
                    should_set = 1u;
                }
                break;
            default:
                break;
        }
    }

    return should_set ? set_state : g_session_state;
}

/*
 * Transition a single phase state and update the overall session state,
 * mirroring CHsmSession::ProcessState in hsmsess.cpp.
 * Returns the new overall session state.
 */
WASM_EXPORT uint32_t hsmjob_session_set_phase_state(uint32_t phase, uint32_t new_state) {
    uint32_t i;
    uint32_t all_match;

    if (phase == HSM_JOB_PHASE_ALL || phase >= HSM_JOB_PHASE_COUNT ||
        new_state >= HSM_JOB_STATE_COUNT) {
        return g_session_state;
    }

    g_phases[phase].state = new_state;

    switch (new_state) {
        case HSM_JOB_STATE_STARTING:
        case HSM_JOB_STATE_RESUMING:
            g_session_active_phases++;
            g_session_state = new_state;
            break;

        case HSM_JOB_STATE_ACTIVE:
            if (g_session_state == HSM_JOB_STATE_STARTING ||
                g_session_state == HSM_JOB_STATE_RESUMING) {
                g_session_state = HSM_JOB_STATE_ACTIVE;
            }
            break;

        case HSM_JOB_STATE_CANCELLING:
        case HSM_JOB_STATE_PAUSING:
        case HSM_JOB_STATE_SUSPENDING:
            all_match = 1u;
            for (i = 1; i < HSM_JOB_PHASE_COUNT; i++) {
                if (g_phases[i].state != new_state &&
                    g_phases[i].state != HSM_JOB_STATE_SKIPPED) {
                    all_match = 0u;
                    break;
                }
            }
            if (all_match) {
                g_session_state = new_state;
            }
            if (new_state == HSM_JOB_STATE_CANCELLING) {
                g_session_is_canceling = 1u;
            }
            break;

        case HSM_JOB_STATE_CANCELLED:
        case HSM_JOB_STATE_DONE:
        case HSM_JOB_STATE_FAILED:
        case HSM_JOB_STATE_IDLE:
        case HSM_JOB_STATE_PAUSED:
        case HSM_JOB_STATE_SUSPENDED:
            if (g_session_active_phases > 0u) {
                g_session_active_phases--;
                if (g_session_active_phases == 0u) {
                    g_session_state = recompute_aggregate_inactive_state(new_state);
                    if (g_session_state != HSM_JOB_STATE_CANCELLING) {
                        g_session_is_canceling = 0u;
                    }
                }
            }
            break;

        case HSM_JOB_STATE_SKIPPED:
        default:
            break;
    }

    return g_session_state;
}

/*
 * Apply an HSM_JOB_EVENT to a phase (or HSM_JOB_PHASE_ALL).
 * Returns 1 if accepted, 0 if invalid phase or event.
 */
WASM_EXPORT uint32_t hsmjob_session_apply_event(uint32_t phase, uint32_t event) {
    uint32_t start;
    uint32_t end;
    uint32_t i;

    if (phase >= HSM_JOB_PHASE_COUNT || event >= HSM_JOB_EVENT_COUNT) {
        return 0u;
    }

    if (phase == HSM_JOB_PHASE_ALL) {
        start = 1u;
        end = HSM_JOB_PHASE_COUNT;
    } else {
        start = phase;
        end = phase + 1u;
    }

    for (i = start; i < end; i++) {
        switch (event) {
            case HSM_JOB_EVENT_START:
                hsmjob_session_set_phase_state(i, HSM_JOB_STATE_STARTING);
                break;
            case HSM_JOB_EVENT_RESUME:
                hsmjob_session_set_phase_state(i, HSM_JOB_STATE_RESUMING);
                break;
            case HSM_JOB_EVENT_PAUSE:
                hsmjob_session_set_phase_state(i, HSM_JOB_STATE_PAUSING);
                break;
            case HSM_JOB_EVENT_CANCEL:
                g_session_is_canceling = 1u;
                hsmjob_session_set_phase_state(i, HSM_JOB_STATE_CANCELLING);
                break;
            case HSM_JOB_EVENT_FAIL:
                hsmjob_session_set_phase_state(i, HSM_JOB_STATE_FAILED);
                break;
            case HSM_JOB_EVENT_SUSPEND:
                hsmjob_session_set_phase_state(i, HSM_JOB_STATE_SUSPENDING);
                break;
            case HSM_JOB_EVENT_LOWER_PRIORITY:
                if (g_phases[i].priority > HSM_JOB_PRIORITY_IDLE) {
                    g_phases[i].priority--;
                }
                break;
            case HSM_JOB_EVENT_RAISE_PRIORITY:
                if (g_phases[i].priority < HSM_JOB_PRIORITY_CRITICAL) {
                    g_phases[i].priority++;
                }
                break;
            default:
                break;
        }
    }

    return 1u;
}

static void record_into_stats(struct HsmStats *s, uint32_t hr_failed, uint32_t skipped,
                              uint32_t size_lo, uint32_t size_hi) {
    if (hr_failed) {
        s->error_items++;
        add_u64_split(&s->error_size_lo, &s->error_size_hi, size_lo, size_hi);
    } else if (skipped) {
        s->skipped_items++;
        add_u64_split(&s->skipped_size_lo, &s->skipped_size_hi, size_lo, size_hi);
    } else {
        s->items++;
        add_u64_split(&s->size_lo, &s->size_hi, size_lo, size_hi);
    }
}

/* Record an item into both CHsmPhase stats and CHsmSessionTotals per-action stats. */
WASM_EXPORT uint32_t hsmjob_session_record_item(uint32_t phase, uint32_t action,
                                                uint32_t hr_failed, uint32_t skipped,
                                                uint32_t size_lo, uint32_t size_hi) {
    if (phase >= HSM_JOB_PHASE_COUNT || action >= HSM_JOB_ACTION_COUNT) {
        return 0u;
    }

    record_into_stats(&g_phases[HSM_JOB_PHASE_ALL].stats, hr_failed, skipped, size_lo, size_hi);
    if (phase != HSM_JOB_PHASE_ALL) {
        record_into_stats(&g_phases[phase].stats, hr_failed, skipped, size_lo, size_hi);
    }
    record_into_stats(&g_action_totals[action], hr_failed, skipped, size_lo, size_hi);
    return 1u;
}

static uint32_t read_stats_field(const struct HsmStats *s, uint32_t field) {
    switch (field) {
        case HSM_STAT_ITEMS:           return s->items;
        case HSM_STAT_SIZE_LO:         return s->size_lo;
        case HSM_STAT_SIZE_HI:         return s->size_hi;
        case HSM_STAT_SKIPPED_ITEMS:   return s->skipped_items;
        case HSM_STAT_SKIPPED_SIZE_LO: return s->skipped_size_lo;
        case HSM_STAT_SKIPPED_SIZE_HI: return s->skipped_size_hi;
        case HSM_STAT_ERROR_ITEMS:     return s->error_items;
        case HSM_STAT_ERROR_SIZE_LO:   return s->error_size_lo;
        case HSM_STAT_ERROR_SIZE_HI:   return s->error_size_hi;
        default:                       return 0u;
    }
}

WASM_EXPORT uint32_t hsmjob_phase_get_stats(uint32_t phase, uint32_t field) {
    if (phase >= HSM_JOB_PHASE_COUNT) {
        return 0u;
    }
    return read_stats_field(&g_phases[phase].stats, field);
}

WASM_EXPORT uint32_t hsmjob_total_get_stats(uint32_t action, uint32_t field) {
    if (action >= HSM_JOB_ACTION_COUNT) {
        return 0u;
    }
    return read_stats_field(&g_action_totals[action], field);
}

/* Reset policy configuration and rule table. */
WASM_EXPORT void hsmjob_policy_reset(void) {
    uint32_t i;
    g_policy_scale = HSM_JOBSCALE_100;
    g_policy_uses_defaults = 1u;
    g_policy_default_action = HSM_JOB_ACTION_NONE;
    g_rule_count = 0u;

    g_eval_count = 0u;
    g_eval_matched_include = 0u;
    g_eval_matched_exclude = 0u;
    g_eval_no_match = 0u;
    g_eval_errors = 0u;

    for (i = 0; i < HSM_MAX_RULES; i++) {
        g_rules[i].used = 0u;
        g_rules[i].is_include = 0u;
        g_rules[i].is_user_defined = 0u;
        g_rules[i].is_used_in_subdirs = 0u;
        g_rules[i].required_crit_mask = 0u;
        g_rules[i].excluded_crit_mask = 0u;
        g_rules[i].min_logical_size = 0u;
        g_rules[i].min_access_age_days = 0u;
        g_rules[i].action = HSM_JOB_ACTION_NONE;
        g_rules[i].pattern_len = 0u;
        zero_bytes(g_rules[i].pattern, HSM_PATTERN_CAP);
    }
}

WASM_EXPORT uint32_t hsmjob_policy_set_scale(uint32_t scale) {
    if (scale < HSM_JOBSCALE_1 || scale > HSM_JOBSCALE_100) {
        return 0u;
    }
    g_policy_scale = scale;
    return 1u;
}

WASM_EXPORT uint32_t hsmjob_policy_get_scale(void) {
    return g_policy_scale;
}

WASM_EXPORT uint32_t hsmjob_policy_set_default_action(uint32_t action, uint32_t uses_defaults) {
    if (action >= HSM_JOB_ACTION_COUNT) {
        return 0u;
    }
    g_policy_default_action = action;
    g_policy_uses_defaults = uses_defaults ? 1u : 0u;
    return 1u;
}

/*
 * Check whether an expression contains wildcard characters ('*' or '?'),
 * matching CHsmRule::DoesNameContainWildcards in hsmrule.cpp.
 */
WASM_EXPORT uint32_t hsmjob_has_wildcards(uint32_t len) {
    uint32_t i;
    if (len > HSM_IO_BUF_CAP) {
        len = HSM_IO_BUF_CAP;
    }
    for (i = 0; i < len; i++) {
        if (g_io_buf[i] == (uint8_t)'*' || g_io_buf[i] == (uint8_t)'?') {
            return 1u;
        }
    }
    return 0u;
}

/*
 * Iterative wildcard matcher supporting '*' and '?' with optional case folding,
 * modeling CHsmRule::IsNameInExpressionGuts in hsmrule.cpp without recursion.
 */
static uint32_t wildcard_match_bytes(const uint8_t *pat, uint32_t pat_len,
                                     const uint8_t *name, uint32_t name_len,
                                     uint32_t ignore_case) {
    uint32_t pi = 0u;
    uint32_t ni = 0u;
    uint32_t star_pi = 0xFFFFFFFFu;
    uint32_t star_ni = 0u;

    while (ni < name_len) {
        uint8_t pc;
        uint8_t nc;
        if (pi < pat_len && pat[pi] == (uint8_t)'*') {
            star_pi = pi;
            star_ni = ni;
            pi++;
            continue;
        }
        if (pi < pat_len) {
            pc = pat[pi];
            nc = name[ni];
            if (pc == (uint8_t)'?' ||
                (ignore_case ? (ascii_upper(pc) == ascii_upper(nc)) : (pc == nc))) {
                pi++;
                ni++;
                continue;
            }
        }
        if (star_pi != 0xFFFFFFFFu) {
            pi = star_pi + 1u;
            star_ni++;
            ni = star_ni;
            continue;
        }
        return 0u;
    }

    while (pi < pat_len && pat[pi] == (uint8_t)'*') {
        pi++;
    }
    return (pi == pat_len) ? 1u : 0u;
}

/*
 * Add a rule using the pattern currently stored in g_io_buf[0..pattern_len).
 * Returns rule index (0..HSM_MAX_RULES-1), or 0xFFFFFFFF on error.
 */
WASM_EXPORT uint32_t hsmjob_rule_add(uint32_t pattern_len,
                                     uint32_t is_include,
                                     uint32_t is_user_defined,
                                     uint32_t is_used_in_subdirs,
                                     uint32_t required_crit_mask,
                                     uint32_t excluded_crit_mask,
                                     uint32_t min_logical_size,
                                     uint32_t min_access_age_days,
                                     uint32_t action) {
    uint32_t idx;
    struct HsmRuleEntry *r;

    if (g_rule_count >= HSM_MAX_RULES || pattern_len == 0u ||
        pattern_len > HSM_PATTERN_CAP || action >= HSM_JOB_ACTION_COUNT) {
        return 0xFFFFFFFFu;
    }

    idx = g_rule_count;
    r = &g_rules[idx];
    r->used = 1u;
    r->is_include = is_include ? 1u : 0u;
    r->is_user_defined = is_user_defined ? 1u : 0u;
    r->is_used_in_subdirs = is_used_in_subdirs ? 1u : 0u;
    r->required_crit_mask = required_crit_mask;
    r->excluded_crit_mask = excluded_crit_mask;
    r->min_logical_size = min_logical_size;
    r->min_access_age_days = min_access_age_days;
    r->action = action;
    r->pattern_len = pattern_len;
    copy_bytes(r->pattern, g_io_buf, pattern_len);
    g_rule_count++;
    return idx;
}

WASM_EXPORT uint32_t hsmjob_rule_get_count(void) {
    return g_rule_count;
}

/*
 * Evaluate the item name in g_io_buf[0..name_len) against the ordered rule list.
 * Rules match when:
 *   - (!in_subdir || rule.is_used_in_subdirs)
 *   - case-insensitive wildcard match against rule.pattern
 *   - (file_crit_mask & required_crit_mask) == required_crit_mask
 *   - (file_crit_mask & excluded_crit_mask) == 0
 *   - logical_size >= min_logical_size
 *   - access_age_days >= min_access_age_days
 * Returns winning HSM_JOB_ACTION_* (HSM_JOB_ACTION_NONE if excluded or unmatched).
 */
WASM_EXPORT uint32_t hsmjob_evaluate_item(uint32_t name_len,
                                          uint32_t file_crit_mask,
                                          uint32_t logical_size,
                                          uint32_t access_age_days,
                                          uint32_t in_subdir) {
    uint32_t i;

    if (name_len > HSM_IO_BUF_CAP) {
        g_eval_errors++;
        return HSM_JOB_ACTION_NONE;
    }

    g_eval_count++;

    for (i = 0; i < g_rule_count; i++) {
        const struct HsmRuleEntry *r = &g_rules[i];
        if (!r->used) {
            continue;
        }
        if (in_subdir && !r->is_used_in_subdirs) {
            continue;
        }
        if (!wildcard_match_bytes(r->pattern, r->pattern_len, g_io_buf, name_len, 1u)) {
            continue;
        }
        if ((file_crit_mask & r->required_crit_mask) != r->required_crit_mask) {
            continue;
        }
        if ((file_crit_mask & r->excluded_crit_mask) != 0u) {
            continue;
        }
        if (logical_size < r->min_logical_size) {
            continue;
        }
        if (access_age_days < r->min_access_age_days) {
            continue;
        }

        if (r->is_include) {
            g_eval_matched_include++;
            return r->action;
        }
        g_eval_matched_exclude++;
        return HSM_JOB_ACTION_NONE;
    }

    g_eval_no_match++;
    return g_policy_default_action;
}

WASM_EXPORT uint32_t hsmjob_eval_get_stat(uint32_t which) {
    switch (which) {
        case HSM_EVAL_STAT_EVALUATED:       return g_eval_count;
        case HSM_EVAL_STAT_MATCHED_INCLUDE: return g_eval_matched_include;
        case HSM_EVAL_STAT_MATCHED_EXCLUDE: return g_eval_matched_exclude;
        case HSM_EVAL_STAT_NO_MATCH:        return g_eval_no_match;
        case HSM_EVAL_STAT_ERRORS:          return g_eval_errors;
        default:                            return 0u;
    }
}

/*
 * Check policy scale threshold against a percentage in [0, 100].
 * Uses 32-bit integer arithmetic (no 64-bit __multi3 helper).
 */
WASM_EXPORT uint32_t hsmjob_scale_percent_reached(uint32_t percent) {
    uint32_t scaled;
    if (percent > 100u) {
        percent = 100u;
    }
    scaled = percent * HSM_JOBSCALE_1;
    return (scaled >= g_policy_scale) ? 1u : 0u;
}
