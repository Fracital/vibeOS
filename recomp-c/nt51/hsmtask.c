/*
 * NT 5.1 HSM Engine Task (hsmtask) freestanding C->WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/hsm/:
 *   engine/task/baghole.h   (CBagHole: m_BagId, m_SegStartLoc, m_SegLen)
 *   engine/task/baghole.cpp (UpdateKey sorts by bag GUID then seg start)
 *   engine/task/baginfo.h   (CBagInfo: m_BagStatus, m_Len, m_DeletedBagAmount,
 *                            m_Type, m_VolId, m_RemoteDataSet)
 *   engine/task/baginfo.cpp (defaults: HSM_BAG_STATUS_NONE, deleted = 0)
 *   engine/task/hsmreclq.h  (CHsmRecallQueue fields and priority/state APIs)
 *   engine/task/hsmreclq.cpp (FinalConstruct abort defaults:
 *                             m_JobAbortMaxConsecutiveErrors = 5,
 *                             m_JobAbortMaxTotalErrors = 25,
 *                             m_JobAbortSysDiskSpace = 2 * 1024 * 1024)
 *   types/hsm/metadef.idl   (HSM_BAG_STATUS enum)
 *   types/job/jobdef.idl    (HSM_JOB_PRIORITY, HSM_JOB_MEDIA_STATE, HSM_JOB_STATE)
 *   inc/job.h               (HSM_JOB_STATE_IS_ACTIVE/DONE/PAUSED macros)
 */

#include <stdint.h>

#define HSM_EXPORT __attribute__((visibility("default")))

/* HSM_BAG_STATUS from types/hsm/metadef.idl */
#define HSM_BAG_STATUS_NONE        0u
#define HSM_BAG_STATUS_IN_PROGRESS 1u
#define HSM_BAG_STATUS_COMPLETED   2u

/* HSM_JOB_PRIORITY from types/job/jobdef.idl */
#define HSM_JOB_PRIORITY_IDLE      0u
#define HSM_JOB_PRIORITY_LOWEST    1u
#define HSM_JOB_PRIORITY_LOW       2u
#define HSM_JOB_PRIORITY_NORMAL    3u
#define HSM_JOB_PRIORITY_HIGH      4u
#define HSM_JOB_PRIORITY_HIGHEST   5u
#define HSM_JOB_PRIORITY_CRITICAL  6u

/* HSM_JOB_MEDIA_STATE from types/job/jobdef.idl */
#define HSM_JOB_MEDIA_STATE_IDLE         0u
#define HSM_JOB_MEDIA_STATE_UNAVAILABLE  1u
#define HSM_JOB_MEDIA_STATE_MOUNTING     2u
#define HSM_JOB_MEDIA_STATE_MOUNTED      3u
#define HSM_JOB_MEDIA_STATE_TRANSFERRING 4u
#define HSM_JOB_MEDIA_STATE_TRANSFERRED  5u
#define HSM_JOB_MEDIA_STATE_DISMOUNTING  6u
#define HSM_JOB_MEDIA_STATE_DISMOUNTED   7u
#define HSM_JOB_MEDIA_STATE_BUSY         8u
#define HSM_JOB_MEDIA_STATE_FAILED       9u

/* HSM_JOB_STATE from types/job/jobdef.idl */
#define HSM_JOB_STATE_ACTIVE     0u
#define HSM_JOB_STATE_CANCELLED  1u
#define HSM_JOB_STATE_CANCELLING 2u
#define HSM_JOB_STATE_DONE       3u
#define HSM_JOB_STATE_FAILED     4u
#define HSM_JOB_STATE_IDLE       5u
#define HSM_JOB_STATE_PAUSED     6u
#define HSM_JOB_STATE_PAUSING    7u
#define HSM_JOB_STATE_RESUMING   8u
#define HSM_JOB_STATE_SKIPPED    9u
#define HSM_JOB_STATE_STARTING   10u
#define HSM_JOB_STATE_SUSPENDED  11u
#define HSM_JOB_STATE_SUSPENDING 12u

/* Abort defaults from CHsmRecallQueue::FinalConstruct (hsmreclq.cpp) */
#define HSM_ABORT_MAX_CONSEC_ERRORS 5u
#define HSM_ABORT_MAX_TOTAL_ERRORS  25u
#define HSM_ABORT_SYS_DISK_SPACE    (2u * 1024u * 1024u)

#define HSM_ABORT_FLAG_CONSEC 1u
#define HSM_ABORT_FLAG_TOTAL  2u
#define HSM_ABORT_FLAG_DISK   4u

/* Status / error return codes */
#define HSM_OK            0u
#define HSM_ERR_INVALID   1u
#define HSM_ERR_FULL      2u
#define HSM_ERR_NOT_FOUND 3u
#define HSM_ERR_STATE     4u

#define HSM_MAX_HOLES   64u
#define HSM_MAX_BAGS    32u
#define HSM_MAX_RECALLS 32u
#define HSM_INVALID_IDX 0xFFFFFFFFu

typedef struct {
    uint32_t bag_id;
    uint32_t seg_start;
    uint32_t seg_len;
    uint32_t used;
} HsmBagHole;

typedef struct {
    uint32_t bag_id;
    uint32_t vol_id;
    uint32_t status;
    uint32_t bag_type;
    uint32_t remote_data_set;
    uint32_t length;
    uint32_t deleted_amount;
    uint32_t used;
} HsmBagInfo;

typedef struct {
    uint32_t item_id;
    uint32_t bag_id;
    uint32_t dataset_start;
    uint32_t priority;
    uint32_t state;
    uint32_t error_count;
    uint32_t used;
} HsmRecallItem;

static HsmBagHole    g_holes[HSM_MAX_HOLES];
static HsmBagInfo    g_bags[HSM_MAX_BAGS];
static HsmRecallItem g_recalls[HSM_MAX_RECALLS];

static uint32_t g_hole_count;
static uint32_t g_bag_count;
static uint32_t g_recall_count;

static uint32_t g_consec_errors;
static uint32_t g_total_errors;
static uint32_t g_max_consec_errors = HSM_ABORT_MAX_CONSEC_ERRORS;
static uint32_t g_max_total_errors  = HSM_ABORT_MAX_TOTAL_ERRORS;
static uint32_t g_abort_disk_space  = HSM_ABORT_SYS_DISK_SPACE;
static uint32_t g_current_seek;
static uint32_t g_merge_count;
static uint32_t g_completed_count;
static uint32_t g_media_state = HSM_JOB_MEDIA_STATE_IDLE;

static void zero_bytes(void *ptr, uint32_t n) {
    uint8_t *p = (uint8_t *)ptr;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static uint32_t saturating_add(uint32_t a, uint32_t b) {
    uint32_t s = a + b;
    if (s < a) {
        return 0xFFFFFFFFu;
    }
    return s;
}

static int find_bag_idx(uint32_t bag_id) {
    uint32_t i;
    for (i = 0u; i < HSM_MAX_BAGS; i++) {
        if (g_bags[i].used && g_bags[i].bag_id == bag_id) {
            return (int)i;
        }
    }
    return -1;
}

static int find_recall_idx(uint32_t item_id) {
    uint32_t i;
    for (i = 0u; i < HSM_MAX_RECALLS; i++) {
        if (g_recalls[i].used && g_recalls[i].item_id == item_id) {
            return (int)i;
        }
    }
    return -1;
}

/* Sort holes by (bag_id, seg_start) matching CBagHole::UpdateKey. */
static void compact_and_sort_holes(void) {
    uint32_t write_idx = 0u;
    uint32_t i;
    uint32_t j;

    for (i = 0u; i < HSM_MAX_HOLES; i++) {
        if (g_holes[i].used && g_holes[i].seg_len > 0u) {
            if (write_idx != i) {
                g_holes[write_idx].bag_id = g_holes[i].bag_id;
                g_holes[write_idx].seg_start = g_holes[i].seg_start;
                g_holes[write_idx].seg_len = g_holes[i].seg_len;
                g_holes[write_idx].used = 1u;
                g_holes[i].used = 0u;
                g_holes[i].bag_id = 0u;
                g_holes[i].seg_start = 0u;
                g_holes[i].seg_len = 0u;
            }
            write_idx++;
        } else {
            g_holes[i].used = 0u;
            g_holes[i].bag_id = 0u;
            g_holes[i].seg_start = 0u;
            g_holes[i].seg_len = 0u;
        }
    }
    g_hole_count = write_idx;

    for (i = 1u; i < g_hole_count; i++) {
        uint32_t key_bag = g_holes[i].bag_id;
        uint32_t key_start = g_holes[i].seg_start;
        uint32_t key_len = g_holes[i].seg_len;
        j = i;
        while (j > 0u) {
            uint32_t prev_bag = g_holes[j - 1u].bag_id;
            uint32_t prev_start = g_holes[j - 1u].seg_start;
            if (prev_bag < key_bag || (prev_bag == key_bag && prev_start <= key_start)) {
                break;
            }
            g_holes[j].bag_id = prev_bag;
            g_holes[j].seg_start = prev_start;
            g_holes[j].seg_len = g_holes[j - 1u].seg_len;
            j--;
        }
        g_holes[j].bag_id = key_bag;
        g_holes[j].seg_start = key_start;
        g_holes[j].seg_len = key_len;
    }
}

/* HSM_JOB_STATE macros from inc/job.h */
HSM_EXPORT uint32_t hsmtask_state_is_active(uint32_t state) {
    return (state == HSM_JOB_STATE_ACTIVE ||
            state == HSM_JOB_STATE_CANCELLING ||
            state == HSM_JOB_STATE_PAUSING ||
            state == HSM_JOB_STATE_RESUMING ||
            state == HSM_JOB_STATE_STARTING ||
            state == HSM_JOB_STATE_SUSPENDING) ? 1u : 0u;
}

HSM_EXPORT uint32_t hsmtask_state_is_done(uint32_t state) {
    return (state == HSM_JOB_STATE_DONE ||
            state == HSM_JOB_STATE_CANCELLED ||
            state == HSM_JOB_STATE_FAILED ||
            state == HSM_JOB_STATE_SKIPPED ||
            state == HSM_JOB_STATE_SUSPENDED) ? 1u : 0u;
}

HSM_EXPORT uint32_t hsmtask_state_is_paused(uint32_t state) {
    return (state == HSM_JOB_STATE_PAUSED) ? 1u : 0u;
}

HSM_EXPORT void hsmtask_reset(void) {
    zero_bytes(g_holes, (uint32_t)sizeof(g_holes));
    zero_bytes(g_bags, (uint32_t)sizeof(g_bags));
    zero_bytes(g_recalls, (uint32_t)sizeof(g_recalls));
    g_hole_count = 0u;
    g_bag_count = 0u;
    g_recall_count = 0u;
    g_consec_errors = 0u;
    g_total_errors = 0u;
    g_max_consec_errors = HSM_ABORT_MAX_CONSEC_ERRORS;
    g_max_total_errors = HSM_ABORT_MAX_TOTAL_ERRORS;
    g_abort_disk_space = HSM_ABORT_SYS_DISK_SPACE;
    g_current_seek = 0u;
    g_merge_count = 0u;
    g_completed_count = 0u;
    g_media_state = HSM_JOB_MEDIA_STATE_IDLE;
}

/* ---------- CBagHole range tracking & coalescing ---------- */

HSM_EXPORT uint32_t hsmtask_hole_coalesce(uint32_t bag_id) {
    uint32_t merges = 0u;
    uint32_t i = 0u;

    compact_and_sort_holes();

    while (i + 1u < g_hole_count) {
        if (g_holes[i].bag_id == g_holes[i + 1u].bag_id &&
            (bag_id == 0u || g_holes[i].bag_id == bag_id)) {
            uint32_t end_a = saturating_add(g_holes[i].seg_start, g_holes[i].seg_len);
            if (end_a >= g_holes[i + 1u].seg_start) {
                uint32_t end_b = saturating_add(g_holes[i + 1u].seg_start, g_holes[i + 1u].seg_len);
                uint32_t new_end = (end_b > end_a) ? end_b : end_a;
                g_holes[i].seg_len = new_end - g_holes[i].seg_start;
                g_holes[i + 1u].used = 0u;
                g_holes[i + 1u].seg_len = 0u;
                merges++;
                g_merge_count++;
                compact_and_sort_holes();
                continue;
            }
        }
        i++;
    }
    return merges;
}

HSM_EXPORT uint32_t hsmtask_hole_add(uint32_t bag_id, uint32_t seg_start, uint32_t seg_len) {
    if (bag_id == 0u || seg_len == 0u) {
        return HSM_ERR_INVALID;
    }
    if (g_hole_count >= HSM_MAX_HOLES) {
        return HSM_ERR_FULL;
    }
    g_holes[g_hole_count].bag_id = bag_id;
    g_holes[g_hole_count].seg_start = seg_start;
    g_holes[g_hole_count].seg_len = seg_len;
    g_holes[g_hole_count].used = 1u;
    g_hole_count++;
    (void)hsmtask_hole_coalesce(bag_id);
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_hole_remove(uint32_t bag_id, uint32_t seg_start, uint32_t seg_len) {
    uint32_t i;
    uint32_t rem_end;
    uint32_t removed = 0u;

    if (bag_id == 0u || seg_len == 0u) {
        return HSM_ERR_INVALID;
    }
    rem_end = saturating_add(seg_start, seg_len);

    for (i = 0u; i < g_hole_count; i++) {
        uint32_t h_start;
        uint32_t h_end;
        if (!g_holes[i].used || g_holes[i].bag_id != bag_id) {
            continue;
        }
        h_start = g_holes[i].seg_start;
        h_end = saturating_add(h_start, g_holes[i].seg_len);
        if (rem_end <= h_start || seg_start >= h_end) {
            continue;
        }
        removed = 1u;
        if (seg_start <= h_start && rem_end >= h_end) {
            g_holes[i].used = 0u;
            g_holes[i].seg_len = 0u;
        } else if (seg_start <= h_start) {
            g_holes[i].seg_start = rem_end;
            g_holes[i].seg_len = h_end - rem_end;
        } else if (rem_end >= h_end) {
            g_holes[i].seg_len = seg_start - h_start;
        } else {
            /* Split hole into left [h_start, seg_start) and right [rem_end, h_end). */
            if (g_hole_count >= HSM_MAX_HOLES) {
                return HSM_ERR_FULL;
            }
            g_holes[i].seg_len = seg_start - h_start;
            g_holes[g_hole_count].bag_id = bag_id;
            g_holes[g_hole_count].seg_start = rem_end;
            g_holes[g_hole_count].seg_len = h_end - rem_end;
            g_holes[g_hole_count].used = 1u;
            g_hole_count++;
        }
    }
    if (!removed) {
        return HSM_ERR_NOT_FOUND;
    }
    compact_and_sort_holes();
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_hole_count(uint32_t bag_id) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < g_hole_count; i++) {
        if (g_holes[i].used && (bag_id == 0u || g_holes[i].bag_id == bag_id)) {
            count++;
        }
    }
    return count;
}

HSM_EXPORT uint32_t hsmtask_hole_total_bytes(uint32_t bag_id) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0u; i < g_hole_count; i++) {
        if (g_holes[i].used && (bag_id == 0u || g_holes[i].bag_id == bag_id)) {
            total = saturating_add(total, g_holes[i].seg_len);
        }
    }
    return total;
}

HSM_EXPORT uint32_t hsmtask_hole_largest(uint32_t bag_id) {
    uint32_t i;
    uint32_t best = 0u;
    for (i = 0u; i < g_hole_count; i++) {
        if (g_holes[i].used && (bag_id == 0u || g_holes[i].bag_id == bag_id)) {
            if (g_holes[i].seg_len > best) {
                best = g_holes[i].seg_len;
            }
        }
    }
    return best;
}

HSM_EXPORT uint32_t hsmtask_hole_find_fit(uint32_t bag_id, uint32_t req_len) {
    uint32_t i;
    if (req_len == 0u) {
        return HSM_INVALID_IDX;
    }
    for (i = 0u; i < g_hole_count; i++) {
        if (g_holes[i].used &&
            (bag_id == 0u || g_holes[i].bag_id == bag_id) &&
            g_holes[i].seg_len >= req_len) {
            return i;
        }
    }
    return HSM_INVALID_IDX;
}

HSM_EXPORT uint32_t hsmtask_hole_get_bag(uint32_t index) {
    if (index >= g_hole_count || !g_holes[index].used) {
        return 0u;
    }
    return g_holes[index].bag_id;
}

HSM_EXPORT uint32_t hsmtask_hole_get_start(uint32_t index) {
    if (index >= g_hole_count || !g_holes[index].used) {
        return 0u;
    }
    return g_holes[index].seg_start;
}

HSM_EXPORT uint32_t hsmtask_hole_get_len(uint32_t index) {
    if (index >= g_hole_count || !g_holes[index].used) {
        return 0u;
    }
    return g_holes[index].seg_len;
}

/* ---------- CBagInfo capacity/used/status table ---------- */

HSM_EXPORT uint32_t hsmtask_bag_set(uint32_t bag_id,
                                    uint32_t status,
                                    uint32_t len,
                                    uint32_t bag_type,
                                    uint32_t vol_id,
                                    uint32_t deleted_amt,
                                    uint32_t remote_ds) {
    int idx;
    uint32_t i;

    if (bag_id == 0u || status > HSM_BAG_STATUS_COMPLETED) {
        return HSM_ERR_INVALID;
    }
    idx = find_bag_idx(bag_id);
    if (idx < 0) {
        for (i = 0u; i < HSM_MAX_BAGS; i++) {
            if (!g_bags[i].used) {
                idx = (int)i;
                g_bag_count++;
                break;
            }
        }
    }
    if (idx < 0) {
        return HSM_ERR_FULL;
    }
    g_bags[idx].bag_id = bag_id;
    g_bags[idx].vol_id = vol_id;
    g_bags[idx].status = status;
    g_bags[idx].bag_type = bag_type;
    g_bags[idx].remote_data_set = remote_ds;
    g_bags[idx].length = len;
    g_bags[idx].deleted_amount = (deleted_amt > len) ? len : deleted_amt;
    g_bags[idx].used = 1u;
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_bag_set_status(uint32_t bag_id, uint32_t status) {
    int idx = find_bag_idx(bag_id);
    if (idx < 0) {
        return HSM_ERR_NOT_FOUND;
    }
    if (status > HSM_BAG_STATUS_COMPLETED) {
        return HSM_ERR_INVALID;
    }
    g_bags[idx].status = status;
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_bag_get_status(uint32_t bag_id) {
    int idx = find_bag_idx(bag_id);
    if (idx < 0) {
        return HSM_BAG_STATUS_NONE;
    }
    return g_bags[idx].status;
}

HSM_EXPORT uint32_t hsmtask_bag_get_len(uint32_t bag_id) {
    int idx = find_bag_idx(bag_id);
    if (idx < 0) {
        return 0u;
    }
    return g_bags[idx].length;
}

HSM_EXPORT uint32_t hsmtask_bag_get_deleted(uint32_t bag_id) {
    int idx = find_bag_idx(bag_id);
    if (idx < 0) {
        return 0u;
    }
    return g_bags[idx].deleted_amount;
}

HSM_EXPORT uint32_t hsmtask_bag_add_deleted(uint32_t bag_id, uint32_t delta) {
    int idx = find_bag_idx(bag_id);
    uint32_t sum;
    if (idx < 0) {
        return HSM_ERR_NOT_FOUND;
    }
    sum = saturating_add(g_bags[idx].deleted_amount, delta);
    if (sum > g_bags[idx].length) {
        sum = g_bags[idx].length;
    }
    g_bags[idx].deleted_amount = sum;
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_bag_live_bytes(uint32_t bag_id) {
    int idx = find_bag_idx(bag_id);
    if (idx < 0) {
        return 0u;
    }
    if (g_bags[idx].deleted_amount >= g_bags[idx].length) {
        return 0u;
    }
    return g_bags[idx].length - g_bags[idx].deleted_amount;
}

HSM_EXPORT uint32_t hsmtask_bag_reclaim_pct(uint32_t bag_id) {
    int idx = find_bag_idx(bag_id);
    uint32_t len;
    uint32_t del;
    uint32_t q;
    uint32_t r;
    if (idx < 0 || g_bags[idx].length == 0u) {
        return 0u;
    }
    len = g_bags[idx].length;
    del = g_bags[idx].deleted_amount;
    if (del >= len) {
        return 100u;
    }
    /* Avoid 64-bit multiply: compute floor(del * 100 / len). */
    q = del / len;
    r = del % len;
    return q * 100u + (r * 100u) / len;
}

HSM_EXPORT uint32_t hsmtask_bag_count(void) {
    return g_bag_count;
}

/* ---------- CHsmRecallQueue priority/state machine ---------- */

HSM_EXPORT uint32_t hsmtask_recall_enqueue(uint32_t item_id,
                                           uint32_t bag_id,
                                           uint32_t dataset_start,
                                           uint32_t priority) {
    uint32_t i;
    if (item_id == 0u || bag_id == 0u || priority > HSM_JOB_PRIORITY_CRITICAL) {
        return HSM_ERR_INVALID;
    }
    if (find_recall_idx(item_id) >= 0) {
        return HSM_ERR_INVALID;
    }
    for (i = 0u; i < HSM_MAX_RECALLS; i++) {
        if (!g_recalls[i].used) {
            g_recalls[i].item_id = item_id;
            g_recalls[i].bag_id = bag_id;
            g_recalls[i].dataset_start = dataset_start;
            g_recalls[i].priority = priority;
            g_recalls[i].state = HSM_JOB_STATE_IDLE;
            g_recalls[i].error_count = 0u;
            g_recalls[i].used = 1u;
            g_recall_count++;
            return HSM_OK;
        }
    }
    return HSM_ERR_FULL;
}

HSM_EXPORT uint32_t hsmtask_recall_dequeue_next(void) {
    uint32_t i;
    int best = -1;

    for (i = 0u; i < HSM_MAX_RECALLS; i++) {
        if (!g_recalls[i].used) {
            continue;
        }
        if (g_recalls[i].state != HSM_JOB_STATE_IDLE &&
            g_recalls[i].state != HSM_JOB_STATE_SUSPENDED &&
            g_recalls[i].state != HSM_JOB_STATE_PAUSED) {
            continue;
        }
        if (best < 0 ||
            g_recalls[i].priority > g_recalls[best].priority ||
            (g_recalls[i].priority == g_recalls[best].priority &&
             g_recalls[i].dataset_start < g_recalls[best].dataset_start)) {
            best = (int)i;
        }
    }
    if (best < 0) {
        return 0u;
    }
    g_recalls[best].state = HSM_JOB_STATE_STARTING;
    g_current_seek = g_recalls[best].dataset_start;
    g_media_state = HSM_JOB_MEDIA_STATE_MOUNTING;
    return g_recalls[best].item_id;
}

HSM_EXPORT uint32_t hsmtask_recall_set_state(uint32_t item_id, uint32_t new_state) {
    int idx = find_recall_idx(item_id);
    uint32_t cur;

    if (idx < 0) {
        return HSM_ERR_NOT_FOUND;
    }
    if (new_state > HSM_JOB_STATE_SUSPENDING) {
        return HSM_ERR_INVALID;
    }
    cur = g_recalls[idx].state;
    /* Do not leave terminal DONE/CANCELLED/FAILED/SKIPPED states. */
    if ((cur == HSM_JOB_STATE_DONE ||
         cur == HSM_JOB_STATE_CANCELLED ||
         cur == HSM_JOB_STATE_FAILED ||
         cur == HSM_JOB_STATE_SKIPPED) &&
        new_state != cur) {
        return HSM_ERR_STATE;
    }
    g_recalls[idx].state = new_state;
    if (new_state == HSM_JOB_STATE_ACTIVE) {
        g_media_state = HSM_JOB_MEDIA_STATE_TRANSFERRING;
    } else if (new_state == HSM_JOB_STATE_DONE) {
        g_media_state = HSM_JOB_MEDIA_STATE_TRANSFERRED;
        g_completed_count++;
    } else if (new_state == HSM_JOB_STATE_FAILED) {
        g_media_state = HSM_JOB_MEDIA_STATE_FAILED;
    }
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_recall_get_state(uint32_t item_id) {
    int idx = find_recall_idx(item_id);
    if (idx < 0) {
        return 0xFFFFFFFFu;
    }
    return g_recalls[idx].state;
}

HSM_EXPORT uint32_t hsmtask_recall_raise_priority(uint32_t item_id) {
    int idx = find_recall_idx(item_id);
    if (idx < 0) {
        return HSM_ERR_NOT_FOUND;
    }
    if (g_recalls[idx].priority < HSM_JOB_PRIORITY_CRITICAL) {
        g_recalls[idx].priority++;
    }
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_recall_lower_priority(uint32_t item_id) {
    int idx = find_recall_idx(item_id);
    if (idx < 0) {
        return HSM_ERR_NOT_FOUND;
    }
    if (g_recalls[idx].priority > HSM_JOB_PRIORITY_IDLE) {
        g_recalls[idx].priority--;
    }
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_recall_get_priority(uint32_t item_id) {
    int idx = find_recall_idx(item_id);
    if (idx < 0) {
        return 0xFFFFFFFFu;
    }
    return g_recalls[idx].priority;
}

HSM_EXPORT uint32_t hsmtask_recall_remove(uint32_t item_id) {
    int idx = find_recall_idx(item_id);
    if (idx < 0) {
        return HSM_ERR_NOT_FOUND;
    }
    g_recalls[idx].used = 0u;
    g_recalls[idx].item_id = 0u;
    g_recalls[idx].bag_id = 0u;
    g_recalls[idx].dataset_start = 0u;
    g_recalls[idx].priority = 0u;
    g_recalls[idx].state = HSM_JOB_STATE_IDLE;
    g_recalls[idx].error_count = 0u;
    if (g_recall_count > 0u) {
        g_recall_count--;
    }
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_recall_check_abort(uint32_t free_disk_bytes) {
    uint32_t flags = 0u;
    if (g_consec_errors >= g_max_consec_errors) {
        flags |= HSM_ABORT_FLAG_CONSEC;
    }
    if (g_total_errors >= g_max_total_errors) {
        flags |= HSM_ABORT_FLAG_TOTAL;
    }
    if (free_disk_bytes < g_abort_disk_space) {
        flags |= HSM_ABORT_FLAG_DISK;
    }
    return flags;
}

HSM_EXPORT uint32_t hsmtask_recall_record_error(uint32_t item_id, uint32_t is_consecutive) {
    int idx = find_recall_idx(item_id);
    if (idx < 0) {
        return HSM_ERR_NOT_FOUND;
    }
    g_recalls[idx].error_count++;
    g_total_errors++;
    if (is_consecutive) {
        g_consec_errors++;
    } else {
        g_consec_errors = 1u;
    }
    g_recalls[idx].state = HSM_JOB_STATE_FAILED;
    g_media_state = HSM_JOB_MEDIA_STATE_FAILED;
    return (g_consec_errors >= g_max_consec_errors ||
            g_total_errors >= g_max_total_errors) ? 1u : 0u;
}

HSM_EXPORT uint32_t hsmtask_recall_record_success(uint32_t item_id) {
    int idx = find_recall_idx(item_id);
    if (idx < 0) {
        return HSM_ERR_NOT_FOUND;
    }
    g_consec_errors = 0u;
    g_recalls[idx].state = HSM_JOB_STATE_DONE;
    g_media_state = HSM_JOB_MEDIA_STATE_TRANSFERRED;
    g_completed_count++;
    return HSM_OK;
}

HSM_EXPORT uint32_t hsmtask_recall_count(void) {
    return g_recall_count;
}

HSM_EXPORT uint32_t hsmtask_recall_is_empty(void) {
    return (g_recall_count == 0u) ? 1u : 0u;
}

HSM_EXPORT uint32_t hsmtask_stats_consec_errors(void) {
    return g_consec_errors;
}

HSM_EXPORT uint32_t hsmtask_stats_total_errors(void) {
    return g_total_errors;
}

HSM_EXPORT uint32_t hsmtask_stats_merges(void) {
    return g_merge_count;
}

HSM_EXPORT uint32_t hsmtask_stats_completed(void) {
    return g_completed_count;
}

HSM_EXPORT uint32_t hsmtask_stats_seek_offset(void) {
    return g_current_seek;
}

HSM_EXPORT uint32_t hsmtask_stats_media_state(void) {
    return g_media_state;
}
