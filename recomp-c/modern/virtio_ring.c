/*
 * Standalone freestanding wasm32 OASIS VirtIO 1.2 Split Virtqueue manager.
 *
 * Implements VirtIO 1.2 Section 2.7 (Split Virtqueues):
 *   - Split virtqueue memory layout calculator (modern 16/2/4 alignment and
 *     legacy/transitional page alignment, overflow-safe).
 *   - 16-byte virtq_desc LE encode/decode and flag validation
 *     (NEXT=1, WRITE=2, INDIRECT=4).
 *   - Avail ring pop/push and used ring push/pop with uint16 wraparound,
 *     NO_INTERRUPT / NO_NOTIFY flags, and VIRTIO_F_EVENT_IDX handling.
 *   - Cycle-protected descriptor chain walker separating device-readable
 *     and device-writable iovecs, including indirect descriptor table walk
 *     with nested-indirect rejection and optional strict ordering check.
 *   - Buffer commit helper (push used entry, advance idx, update avail_event,
 *     compute interrupt notification).
 *   - Multi-queue state pool, ring/region validation, and per-queue stats.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

#define VIRTQ_MODULE_VERSION            0x00010200u /* VirtIO 1.2 */

/* ---- Error / status codes ---- */

#define VQ_OK                           0
#define VQ_ERR_NULL                     (-1)
#define VQ_ERR_PARAM                    (-2)
#define VQ_ERR_SIZE                     (-3)
#define VQ_ERR_ALIGN                    (-4)
#define VQ_ERR_OVERFLOW                 (-5)
#define VQ_ERR_OVERLAP                  (-6)
#define VQ_ERR_EMPTY                    (-7)
#define VQ_ERR_FULL                     (-8)
#define VQ_ERR_INDEX                    (-9)
#define VQ_ERR_CYCLE                    (-10)
#define VQ_ERR_CHAIN_LEN                (-11)
#define VQ_ERR_INDIRECT                 (-12)
#define VQ_ERR_ORDER                    (-13)
#define VQ_ERR_BAD_FLAGS                (-14)
#define VQ_ERR_NO_QUEUE                 (-15)
#define VQ_ERR_IOVEC_CAP                (-16)
#define VQ_ERR_NOT_READY                (-17)

/* ---- OASIS VirtIO 1.2 Split Virtqueue constants ---- */

#define VIRTQ_DESC_SIZE                 16u
#define VIRTQ_AVAIL_HDR_SIZE            4u
#define VIRTQ_AVAIL_ELEM_SIZE           2u
#define VIRTQ_AVAIL_TRAILER_SIZE        2u
#define VIRTQ_USED_HDR_SIZE             4u
#define VIRTQ_USED_ELEM_SIZE            8u
#define VIRTQ_USED_TRAILER_SIZE         2u

#define VIRTQ_ALIGN_DESC                16u
#define VIRTQ_ALIGN_AVAIL               2u
#define VIRTQ_ALIGN_USED                4u
#define VIRTQ_ALIGN_LEGACY_PAGE         4096u

#define VIRTQ_MAX_QUEUE_SIZE            32768u
#define VIRTQ_MAX_QUEUES                16u
#define VIRTQ_MAX_IOVECS                1024u
#define VIRTQ_VISITED_BYTES             (VIRTQ_MAX_QUEUE_SIZE / 8u) /* 4096 */
#define VIRTQ_SCRATCH_SIZE              65536u

/* virtq_desc flags (Section 2.7.5) */
#define VIRTQ_DESC_F_NEXT               1u
#define VIRTQ_DESC_F_WRITE              2u
#define VIRTQ_DESC_F_INDIRECT           4u
#define VIRTQ_DESC_F_ALL_MASK           7u

/* virtq_avail flags (Section 2.7.6) */
#define VIRTQ_AVAIL_F_NO_INTERRUPT      1u

/* virtq_used flags (Section 2.7.8) */
#define VIRTQ_USED_F_NO_NOTIFY          1u

/* Virtqueue feature flags relevant to ring behavior */
#define VIRTQ_FEAT_INDIRECT_DESC        (1u << 28) /* VIRTIO_F_RING_INDIRECT_DESC */
#define VIRTQ_FEAT_EVENT_IDX            (1u << 29) /* VIRTIO_F_RING_EVENT_IDX */

/* Chain walker option bits */
#define VIRTQ_WALK_STRICT_ORDER         1u /* reject readable desc after writable */
#define VIRTQ_WALK_ALLOW_ZERO_LEN       2u /* permit zero-length descriptors */

/* ---- Internal freestanding helpers (no libc imports) ---- */

INTERNAL void vq_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    while (n > 0u) {
        *p++ = 0u;
        n--;
    }
}

INTERNAL void vq_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    while (n > 0u) {
        *d++ = *s++;
        n--;
    }
}

INTERNAL WORD vq_read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD vq_read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL QWORD vq_read_le64(const BYTE *p) {
    QWORD lo = (QWORD)vq_read_le32(p);
    QWORD hi = (QWORD)vq_read_le32(p + 4u);
    return lo | (hi << 32);
}

INTERNAL void vq_write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void vq_write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void vq_write_le64(BYTE *p, QWORD v) {
    vq_write_le32(p, (DWORD)(v & 0xFFFFFFFFu));
    vq_write_le32(p + 4u, (DWORD)(v >> 32));
}

INTERNAL INT32 vq_is_pow2(DWORD v) {
    return (v != 0u && (v & (v - 1u)) == 0u) ? 1 : 0;
}

INTERNAL INT32 vq_align_up_u32(DWORD val, DWORD align, DWORD *out) {
    DWORD mask;
    DWORD rem;
    if (align == 0u || !vq_is_pow2(align)) {
        return VQ_ERR_ALIGN;
    }
    mask = align - 1u;
    rem = val & mask;
    if (rem == 0u) {
        *out = val;
        return VQ_OK;
    }
    if (val > 0xFFFFFFFFu - (align - rem)) {
        return VQ_ERR_OVERFLOW;
    }
    *out = val + (align - rem);
    return VQ_OK;
}

INTERNAL INT32 vq_ranges_overlap_u64(QWORD a_start, QWORD a_len,
                                     QWORD b_start, QWORD b_len) {
    QWORD a_end;
    QWORD b_end;
    if (a_len == 0u || b_len == 0u) {
        return 0;
    }
    if (a_start > 0xFFFFFFFFFFFFFFFFULL - a_len) {
        return 1;
    }
    if (b_start > 0xFFFFFFFFFFFFFFFFULL - b_len) {
        return 1;
    }
    a_end = a_start + a_len;
    b_end = b_start + b_len;
    if (a_start < b_end && b_start < a_end) {
        return 1;
    }
    return 0;
}

INTERNAL void vq_bitset_set(BYTE *bits, DWORD idx) {
    bits[idx >> 3] = (BYTE)(bits[idx >> 3] | (BYTE)(1u << (idx & 7u)));
}

INTERNAL INT32 vq_bitset_test(const BYTE *bits, DWORD idx) {
    return (bits[idx >> 3] & (BYTE)(1u << (idx & 7u))) ? 1 : 0;
}

/* ---- Data structures ---- */

typedef struct {
    QWORD addr;
    DWORD len;
    WORD  flags;
    WORD  next;
} virtq_desc_t;

typedef struct {
    DWORD queue_size;
    DWORD align;
    DWORD desc_offset;
    DWORD desc_size;
    DWORD avail_offset;
    DWORD avail_size;
    DWORD used_offset;
    DWORD used_size;
    DWORD total_size;
} virtq_layout_t;

typedef struct {
    QWORD addr;
    DWORD len;
    WORD  desc_idx;
    WORD  flags;
} virtq_iovec_t;

typedef struct {
    QWORD chains_popped;
    QWORD chains_committed;
    QWORD descs_walked;
    QWORD indirect_chains;
    QWORD read_bytes_total;
    QWORD write_bytes_total;
    DWORD cycle_errors;
    DWORD bounds_errors;
    DWORD protocol_errors;
    DWORD interrupts_raised;
    DWORD interrupts_suppressed;
} virtq_stats_t;

typedef struct {
    BYTE  active;
    BYTE  ready;
    BYTE  event_idx;
    BYTE  indirect_enabled;
    WORD  queue_size;
    WORD  last_avail_idx;
    WORD  used_idx;
    WORD  last_used_idx;
    WORD  last_avail_event;
    WORD  last_used_event;
    QWORD desc_addr;
    QWORD avail_addr;
    QWORD used_addr;
    DWORD desc_len;
    DWORD avail_len;
    DWORD used_len;
    virtq_stats_t stats;
} virtq_state_t;

/* ---- Static state and scratch buffers (wasm32 64 KiB stack safe) ---- */

static virtq_layout_t g_layout;
static virtq_desc_t   g_last_desc;
static virtq_state_t  g_queues[VIRTQ_MAX_QUEUES];

static virtq_iovec_t  g_read_iov[VIRTQ_MAX_IOVECS];
static virtq_iovec_t  g_write_iov[VIRTQ_MAX_IOVECS];
static DWORD          g_read_iov_count;
static DWORD          g_write_iov_count;
static QWORD          g_read_bytes;
static QWORD          g_write_bytes;
static DWORD          g_walk_descs;
static BYTE           g_walk_used_indirect;
static WORD           g_walk_head;
static INT32          g_walk_status;

static BYTE           g_visited_main[VIRTQ_VISITED_BYTES];
static BYTE           g_visited_indirect[VIRTQ_VISITED_BYTES];
static BYTE           g_scratch[VIRTQ_SCRATCH_SIZE];

/* Last pop/commit outputs for simple scalar JS queries */
static WORD           g_last_pop_head;
static WORD           g_last_commit_notify;
static DWORD          g_last_used_id;
static DWORD          g_last_used_len;

/* ---- Version and scratch exports ---- */

WASM_EXPORT DWORD virtq_get_version(void) {
    return VIRTQ_MODULE_VERSION;
}

WASM_EXPORT DWORD virtq_get_desc_size(void) {
    return VIRTQ_DESC_SIZE;
}

WASM_EXPORT DWORD virtq_get_max_queue_size(void) {
    return VIRTQ_MAX_QUEUE_SIZE;
}

WASM_EXPORT DWORD virtq_get_max_queues(void) {
    return VIRTQ_MAX_QUEUES;
}

WASM_EXPORT DWORD virtq_get_max_iovecs(void) {
    return VIRTQ_MAX_IOVECS;
}

WASM_EXPORT BYTE *virtq_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD virtq_get_scratch_size(void) {
    return VIRTQ_SCRATCH_SIZE;
}

WASM_EXPORT void virtq_reset_all(void) {
    vq_zero(&g_layout, sizeof(g_layout));
    vq_zero(&g_last_desc, sizeof(g_last_desc));
    vq_zero(g_queues, sizeof(g_queues));
    vq_zero(g_read_iov, sizeof(g_read_iov));
    vq_zero(g_write_iov, sizeof(g_write_iov));
    vq_zero(g_visited_main, sizeof(g_visited_main));
    vq_zero(g_visited_indirect, sizeof(g_visited_indirect));
    g_read_iov_count = 0u;
    g_write_iov_count = 0u;
    g_read_bytes = 0u;
    g_write_bytes = 0u;
    g_walk_descs = 0u;
    g_walk_used_indirect = 0u;
    g_walk_head = 0u;
    g_walk_status = VQ_OK;
    g_last_pop_head = 0u;
    g_last_commit_notify = 0u;
    g_last_used_id = 0u;
    g_last_used_len = 0u;
}

/* ---- Split virtqueue layout calculator (Section 2.7) ---- */

WASM_EXPORT INT32 virtq_is_valid_queue_size(DWORD queue_size) {
    if (queue_size == 0u || queue_size > VIRTQ_MAX_QUEUE_SIZE) {
        return 0;
    }
    return vq_is_pow2(queue_size);
}

/*
 * Computes split virtqueue byte offsets and sizes.
 * If used_align is 0, uses the modern VirtIO 1.2 used ring alignment (4).
 * Pass 4096 for legacy/transitional page-aligned layout.
 */
WASM_EXPORT INT32 virtq_calc_layout(DWORD queue_size, DWORD used_align) {
    DWORD desc_sz;
    DWORD avail_sz;
    DWORD used_sz;
    DWORD avail_off;
    DWORD used_off;
    DWORD total;
    INT32 rc;

    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    if (used_align == 0u) {
        used_align = VIRTQ_ALIGN_USED;
    }
    if (used_align < VIRTQ_ALIGN_USED || !vq_is_pow2(used_align)) {
        return VQ_ERR_ALIGN;
    }

    desc_sz = queue_size * VIRTQ_DESC_SIZE;
    avail_sz = VIRTQ_AVAIL_HDR_SIZE
             + (queue_size * VIRTQ_AVAIL_ELEM_SIZE)
             + VIRTQ_AVAIL_TRAILER_SIZE;
    used_sz = VIRTQ_USED_HDR_SIZE
            + (queue_size * VIRTQ_USED_ELEM_SIZE)
            + VIRTQ_USED_TRAILER_SIZE;

    rc = vq_align_up_u32(desc_sz, VIRTQ_ALIGN_AVAIL, &avail_off);
    if (rc != VQ_OK) {
        return rc;
    }
    if (avail_off > 0xFFFFFFFFu - avail_sz) {
        return VQ_ERR_OVERFLOW;
    }
    rc = vq_align_up_u32(avail_off + avail_sz, used_align, &used_off);
    if (rc != VQ_OK) {
        return rc;
    }
    if (used_off > 0xFFFFFFFFu - used_sz) {
        return VQ_ERR_OVERFLOW;
    }
    rc = vq_align_up_u32(used_off + used_sz, used_align, &total);
    if (rc != VQ_OK) {
        return rc;
    }

    g_layout.queue_size = queue_size;
    g_layout.align = used_align;
    g_layout.desc_offset = 0u;
    g_layout.desc_size = desc_sz;
    g_layout.avail_offset = avail_off;
    g_layout.avail_size = avail_sz;
    g_layout.used_offset = used_off;
    g_layout.used_size = used_sz;
    g_layout.total_size = total;
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_calc_layout_modern(DWORD queue_size) {
    return virtq_calc_layout(queue_size, VIRTQ_ALIGN_USED);
}

WASM_EXPORT INT32 virtq_calc_layout_legacy(DWORD queue_size) {
    return virtq_calc_layout(queue_size, VIRTQ_ALIGN_LEGACY_PAGE);
}

WASM_EXPORT DWORD virtq_layout_get_desc_offset(void)  { return g_layout.desc_offset; }
WASM_EXPORT DWORD virtq_layout_get_desc_size(void)    { return g_layout.desc_size; }
WASM_EXPORT DWORD virtq_layout_get_avail_offset(void) { return g_layout.avail_offset; }
WASM_EXPORT DWORD virtq_layout_get_avail_size(void)   { return g_layout.avail_size; }
WASM_EXPORT DWORD virtq_layout_get_used_offset(void)  { return g_layout.used_offset; }
WASM_EXPORT DWORD virtq_layout_get_used_size(void)    { return g_layout.used_size; }
WASM_EXPORT DWORD virtq_layout_get_total_size(void)   { return g_layout.total_size; }
WASM_EXPORT DWORD virtq_layout_get_align(void)        { return g_layout.align; }

/* ---- 16-byte virtq_desc encode / decode / validate ---- */

WASM_EXPORT INT32 virtq_desc_validate_flags(DWORD flags, DWORD len,
                                            BYTE in_indirect) {
    if ((flags & ~VIRTQ_DESC_F_ALL_MASK) != 0u) {
        return VQ_ERR_BAD_FLAGS;
    }
    if ((flags & VIRTQ_DESC_F_INDIRECT) != 0u) {
        if (in_indirect != 0u) {
            /* Nested indirect descriptors are forbidden by VirtIO 1.2 2.7.5.3.1 */
            return VQ_ERR_INDIRECT;
        }
        if ((flags & VIRTQ_DESC_F_NEXT) != 0u) {
            /* Driver must not set both NEXT and INDIRECT */
            return VQ_ERR_INDIRECT;
        }
        if ((flags & VIRTQ_DESC_F_WRITE) != 0u) {
            /* Indirect table descriptor itself must be device-readable */
            return VQ_ERR_INDIRECT;
        }
        if (len == 0u || (len % VIRTQ_DESC_SIZE) != 0u) {
            return VQ_ERR_INDIRECT;
        }
    }
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_desc_encode(BYTE *buf, DWORD buf_len, DWORD index,
                                    DWORD addr_lo, DWORD addr_hi,
                                    DWORD len, DWORD flags, DWORD next) {
    DWORD off;
    if (buf == NULL) {
        return VQ_ERR_NULL;
    }
    if (index > 0xFFFFFFFFu / VIRTQ_DESC_SIZE) {
        return VQ_ERR_OVERFLOW;
    }
    off = index * VIRTQ_DESC_SIZE;
    if (off > buf_len || (buf_len - off) < VIRTQ_DESC_SIZE) {
        return VQ_ERR_SIZE;
    }
    if ((flags & ~VIRTQ_DESC_F_ALL_MASK) != 0u) {
        return VQ_ERR_BAD_FLAGS;
    }
    if (next > 0xFFFFu) {
        return VQ_ERR_INDEX;
    }
    vq_write_le32(buf + off + 0u, addr_lo);
    vq_write_le32(buf + off + 4u, addr_hi);
    vq_write_le32(buf + off + 8u, len);
    vq_write_le16(buf + off + 12u, (WORD)flags);
    vq_write_le16(buf + off + 14u, (WORD)next);
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_desc_decode(const BYTE *buf, DWORD buf_len, DWORD index) {
    DWORD off;
    if (buf == NULL) {
        return VQ_ERR_NULL;
    }
    if (index > 0xFFFFFFFFu / VIRTQ_DESC_SIZE) {
        return VQ_ERR_OVERFLOW;
    }
    off = index * VIRTQ_DESC_SIZE;
    if (off > buf_len || (buf_len - off) < VIRTQ_DESC_SIZE) {
        return VQ_ERR_SIZE;
    }
    g_last_desc.addr = vq_read_le64(buf + off);
    g_last_desc.len = vq_read_le32(buf + off + 8u);
    g_last_desc.flags = vq_read_le16(buf + off + 12u);
    g_last_desc.next = vq_read_le16(buf + off + 14u);
    return VQ_OK;
}

WASM_EXPORT DWORD virtq_desc_get_addr_lo(void) { return (DWORD)(g_last_desc.addr & 0xFFFFFFFFu); }
WASM_EXPORT DWORD virtq_desc_get_addr_hi(void) { return (DWORD)(g_last_desc.addr >> 32); }
WASM_EXPORT DWORD virtq_desc_get_len(void)     { return g_last_desc.len; }
WASM_EXPORT DWORD virtq_desc_get_flags(void)   { return (DWORD)g_last_desc.flags; }
WASM_EXPORT DWORD virtq_desc_get_next(void)    { return (DWORD)g_last_desc.next; }

/* ---- EVENT_IDX and notification logic (Section 2.7.7 / 2.7.9) ---- */

WASM_EXPORT INT32 virtq_need_event(DWORD event_idx, DWORD new_idx, DWORD old_idx) {
    WORD diff_new = (WORD)((WORD)new_idx - (WORD)event_idx - (WORD)1u);
    WORD diff_old = (WORD)((WORD)new_idx - (WORD)old_idx);
    return (diff_new < diff_old) ? 1 : 0;
}

WASM_EXPORT DWORD virtq_pending_count(DWORD produced_idx, DWORD consumed_idx) {
    return (DWORD)(WORD)((WORD)produced_idx - (WORD)consumed_idx);
}

/* ---- Raw avail ring helpers ---- */

INTERNAL DWORD vq_avail_min_size(DWORD queue_size, BYTE has_event_idx) {
    DWORD sz = VIRTQ_AVAIL_HDR_SIZE + (queue_size * VIRTQ_AVAIL_ELEM_SIZE);
    if (has_event_idx != 0u) {
        sz += VIRTQ_AVAIL_TRAILER_SIZE;
    }
    return sz;
}

INTERNAL DWORD vq_used_min_size(DWORD queue_size, BYTE has_event_idx) {
    DWORD sz = VIRTQ_USED_HDR_SIZE + (queue_size * VIRTQ_USED_ELEM_SIZE);
    if (has_event_idx != 0u) {
        sz += VIRTQ_USED_TRAILER_SIZE;
    }
    return sz;
}

WASM_EXPORT INT32 virtq_avail_init(BYTE *avail, DWORD avail_len, DWORD queue_size,
                                   DWORD flags) {
    DWORD need;
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    need = vq_avail_min_size(queue_size, 1u);
    if (avail_len < need) {
        return VQ_ERR_SIZE;
    }
    if ((flags & ~VIRTQ_AVAIL_F_NO_INTERRUPT) != 0u) {
        return VQ_ERR_BAD_FLAGS;
    }
    vq_zero(avail, need);
    vq_write_le16(avail + 0u, (WORD)flags);
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_avail_get_flags(const BYTE *avail, DWORD avail_len) {
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    if (avail_len < VIRTQ_AVAIL_HDR_SIZE) {
        return VQ_ERR_SIZE;
    }
    return (INT32)vq_read_le16(avail + 0u);
}

WASM_EXPORT INT32 virtq_avail_set_flags(BYTE *avail, DWORD avail_len, DWORD flags) {
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    if (avail_len < VIRTQ_AVAIL_HDR_SIZE) {
        return VQ_ERR_SIZE;
    }
    if ((flags & ~VIRTQ_AVAIL_F_NO_INTERRUPT) != 0u) {
        return VQ_ERR_BAD_FLAGS;
    }
    vq_write_le16(avail + 0u, (WORD)flags);
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_avail_get_idx(const BYTE *avail, DWORD avail_len) {
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    if (avail_len < VIRTQ_AVAIL_HDR_SIZE) {
        return VQ_ERR_SIZE;
    }
    return (INT32)vq_read_le16(avail + 2u);
}

WASM_EXPORT INT32 virtq_avail_get_used_event(const BYTE *avail, DWORD avail_len,
                                             DWORD queue_size) {
    DWORD off;
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    off = VIRTQ_AVAIL_HDR_SIZE + (queue_size * VIRTQ_AVAIL_ELEM_SIZE);
    if (avail_len < off + VIRTQ_AVAIL_TRAILER_SIZE) {
        return VQ_ERR_SIZE;
    }
    return (INT32)vq_read_le16(avail + off);
}

WASM_EXPORT INT32 virtq_avail_set_used_event(BYTE *avail, DWORD avail_len,
                                             DWORD queue_size, DWORD event_idx) {
    DWORD off;
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    off = VIRTQ_AVAIL_HDR_SIZE + (queue_size * VIRTQ_AVAIL_ELEM_SIZE);
    if (avail_len < off + VIRTQ_AVAIL_TRAILER_SIZE) {
        return VQ_ERR_SIZE;
    }
    vq_write_le16(avail + off, (WORD)event_idx);
    return VQ_OK;
}

/* Driver-side helper: push a descriptor head into the available ring */
WASM_EXPORT INT32 virtq_avail_push(BYTE *avail, DWORD avail_len,
                                   DWORD queue_size, DWORD desc_head) {
    DWORD need;
    WORD idx;
    DWORD slot;
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    if (desc_head >= queue_size) {
        return VQ_ERR_INDEX;
    }
    need = vq_avail_min_size(queue_size, 0u);
    if (avail_len < need) {
        return VQ_ERR_SIZE;
    }
    idx = vq_read_le16(avail + 2u);
    slot = (DWORD)idx & (queue_size - 1u);
    vq_write_le16(avail + VIRTQ_AVAIL_HDR_SIZE + (slot * VIRTQ_AVAIL_ELEM_SIZE),
                  (WORD)desc_head);
    vq_write_le16(avail + 2u, (WORD)(idx + 1u));
    return (INT32)(WORD)(idx + 1u);
}

/* ---- Raw used ring helpers ---- */

WASM_EXPORT INT32 virtq_used_init(BYTE *used, DWORD used_len, DWORD queue_size,
                                  DWORD flags) {
    DWORD need;
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    need = vq_used_min_size(queue_size, 1u);
    if (used_len < need) {
        return VQ_ERR_SIZE;
    }
    if ((flags & ~VIRTQ_USED_F_NO_NOTIFY) != 0u) {
        return VQ_ERR_BAD_FLAGS;
    }
    vq_zero(used, need);
    vq_write_le16(used + 0u, (WORD)flags);
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_used_get_flags(const BYTE *used, DWORD used_len) {
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    if (used_len < VIRTQ_USED_HDR_SIZE) {
        return VQ_ERR_SIZE;
    }
    return (INT32)vq_read_le16(used + 0u);
}

WASM_EXPORT INT32 virtq_used_set_flags(BYTE *used, DWORD used_len, DWORD flags) {
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    if (used_len < VIRTQ_USED_HDR_SIZE) {
        return VQ_ERR_SIZE;
    }
    if ((flags & ~VIRTQ_USED_F_NO_NOTIFY) != 0u) {
        return VQ_ERR_BAD_FLAGS;
    }
    vq_write_le16(used + 0u, (WORD)flags);
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_used_get_idx(const BYTE *used, DWORD used_len) {
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    if (used_len < VIRTQ_USED_HDR_SIZE) {
        return VQ_ERR_SIZE;
    }
    return (INT32)vq_read_le16(used + 2u);
}

WASM_EXPORT INT32 virtq_used_get_avail_event(const BYTE *used, DWORD used_len,
                                             DWORD queue_size) {
    DWORD off;
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    off = VIRTQ_USED_HDR_SIZE + (queue_size * VIRTQ_USED_ELEM_SIZE);
    if (used_len < off + VIRTQ_USED_TRAILER_SIZE) {
        return VQ_ERR_SIZE;
    }
    return (INT32)vq_read_le16(used + off);
}

WASM_EXPORT INT32 virtq_used_set_avail_event(BYTE *used, DWORD used_len,
                                             DWORD queue_size, DWORD event_idx) {
    DWORD off;
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    off = VIRTQ_USED_HDR_SIZE + (queue_size * VIRTQ_USED_ELEM_SIZE);
    if (used_len < off + VIRTQ_USED_TRAILER_SIZE) {
        return VQ_ERR_SIZE;
    }
    vq_write_le16(used + off, (WORD)event_idx);
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_used_read_elem(const BYTE *used, DWORD used_len,
                                       DWORD queue_size, DWORD slot) {
    DWORD off;
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    if (slot >= queue_size) {
        return VQ_ERR_INDEX;
    }
    off = VIRTQ_USED_HDR_SIZE + (slot * VIRTQ_USED_ELEM_SIZE);
    if (used_len < off + VIRTQ_USED_ELEM_SIZE) {
        return VQ_ERR_SIZE;
    }
    g_last_used_id = vq_read_le32(used + off + 0u);
    g_last_used_len = vq_read_le32(used + off + 4u);
    return VQ_OK;
}

WASM_EXPORT DWORD virtq_used_get_last_id(void)  { return g_last_used_id; }
WASM_EXPORT DWORD virtq_used_get_last_len(void) { return g_last_used_len; }

/* ---- Queue pool management and configuration validation ---- */

INTERNAL virtq_state_t *vq_get_queue(DWORD qid) {
    if (qid >= VIRTQ_MAX_QUEUES) {
        return NULL;
    }
    return &g_queues[qid];
}

WASM_EXPORT INT32 virtq_validate_regions(DWORD queue_size,
                                         DWORD desc_lo, DWORD desc_hi,
                                         DWORD avail_lo, DWORD avail_hi,
                                         DWORD used_lo, DWORD used_hi,
                                         BYTE has_event_idx) {
    QWORD desc_addr = (QWORD)desc_lo | ((QWORD)desc_hi << 32);
    QWORD avail_addr = (QWORD)avail_lo | ((QWORD)avail_hi << 32);
    QWORD used_addr = (QWORD)used_lo | ((QWORD)used_hi << 32);
    QWORD desc_sz;
    QWORD avail_sz;
    QWORD used_sz;

    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    if (desc_addr == 0u || avail_addr == 0u || used_addr == 0u) {
        return VQ_ERR_NULL;
    }
    if ((desc_addr & (VIRTQ_ALIGN_DESC - 1u)) != 0u) {
        return VQ_ERR_ALIGN;
    }
    if ((avail_addr & (VIRTQ_ALIGN_AVAIL - 1u)) != 0u) {
        return VQ_ERR_ALIGN;
    }
    if ((used_addr & (VIRTQ_ALIGN_USED - 1u)) != 0u) {
        return VQ_ERR_ALIGN;
    }

    desc_sz = (QWORD)queue_size * VIRTQ_DESC_SIZE;
    avail_sz = (QWORD)vq_avail_min_size(queue_size, has_event_idx);
    used_sz = (QWORD)vq_used_min_size(queue_size, has_event_idx);

    if (desc_addr > 0xFFFFFFFFFFFFFFFFULL - desc_sz ||
        avail_addr > 0xFFFFFFFFFFFFFFFFULL - avail_sz ||
        used_addr > 0xFFFFFFFFFFFFFFFFULL - used_sz) {
        return VQ_ERR_OVERFLOW;
    }
    if (vq_ranges_overlap_u64(desc_addr, desc_sz, avail_addr, avail_sz) ||
        vq_ranges_overlap_u64(desc_addr, desc_sz, used_addr, used_sz) ||
        vq_ranges_overlap_u64(avail_addr, avail_sz, used_addr, used_sz)) {
        return VQ_ERR_OVERLAP;
    }
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_queue_configure(DWORD qid, DWORD queue_size,
                                        DWORD desc_lo, DWORD desc_hi,
                                        DWORD avail_lo, DWORD avail_hi,
                                        DWORD used_lo, DWORD used_hi,
                                        DWORD features) {
    virtq_state_t *q = vq_get_queue(qid);
    BYTE has_event_idx = ((features & VIRTQ_FEAT_EVENT_IDX) != 0u) ? 1u : 0u;
    BYTE has_indirect = ((features & VIRTQ_FEAT_INDIRECT_DESC) != 0u) ? 1u : 0u;
    INT32 rc;

    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    rc = virtq_validate_regions(queue_size,
                                desc_lo, desc_hi,
                                avail_lo, avail_hi,
                                used_lo, used_hi,
                                has_event_idx);
    if (rc != VQ_OK) {
        return rc;
    }

    vq_zero(q, sizeof(*q));
    q->active = 1u;
    q->ready = 1u;
    q->event_idx = has_event_idx;
    q->indirect_enabled = has_indirect;
    q->queue_size = (WORD)queue_size;
    q->desc_addr = (QWORD)desc_lo | ((QWORD)desc_hi << 32);
    q->avail_addr = (QWORD)avail_lo | ((QWORD)avail_hi << 32);
    q->used_addr = (QWORD)used_lo | ((QWORD)used_hi << 32);
    q->desc_len = queue_size * VIRTQ_DESC_SIZE;
    q->avail_len = vq_avail_min_size(queue_size, has_event_idx);
    q->used_len = vq_used_min_size(queue_size, has_event_idx);
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_queue_reset(DWORD qid) {
    virtq_state_t *q = vq_get_queue(qid);
    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    vq_zero(q, sizeof(*q));
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_queue_set_indices(DWORD qid, DWORD last_avail_idx,
                                          DWORD used_idx, DWORD last_used_idx) {
    virtq_state_t *q = vq_get_queue(qid);
    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    q->last_avail_idx = (WORD)last_avail_idx;
    q->used_idx = (WORD)used_idx;
    q->last_used_idx = (WORD)last_used_idx;
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_queue_get_last_avail_idx(DWORD qid) {
    virtq_state_t *q = vq_get_queue(qid);
    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    return (INT32)q->last_avail_idx;
}

WASM_EXPORT INT32 virtq_queue_get_used_idx(DWORD qid) {
    virtq_state_t *q = vq_get_queue(qid);
    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    return (INT32)q->used_idx;
}

WASM_EXPORT INT32 virtq_queue_get_size(DWORD qid) {
    virtq_state_t *q = vq_get_queue(qid);
    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    return (INT32)q->queue_size;
}

/* ---- Avail pop & used push operating on queue state + ring memory ---- */

WASM_EXPORT INT32 virtq_avail_pop(DWORD qid, const BYTE *avail, DWORD avail_len) {
    virtq_state_t *q = vq_get_queue(qid);
    DWORD need;
    WORD avail_idx;
    DWORD slot;
    WORD head;

    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    if (!q->active || !q->ready) {
        return VQ_ERR_NOT_READY;
    }
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    need = vq_avail_min_size((DWORD)q->queue_size, q->event_idx);
    if (avail_len < need) {
        q->stats.bounds_errors++;
        return VQ_ERR_SIZE;
    }
    avail_idx = vq_read_le16(avail + 2u);
    if ((WORD)(avail_idx - q->last_avail_idx) == 0u) {
        return VQ_ERR_EMPTY;
    }
    if ((DWORD)(WORD)(avail_idx - q->last_avail_idx) > (DWORD)q->queue_size) {
        q->stats.protocol_errors++;
        return VQ_ERR_OVERFLOW;
    }

    slot = (DWORD)q->last_avail_idx & ((DWORD)q->queue_size - 1u);
    head = vq_read_le16(avail + VIRTQ_AVAIL_HDR_SIZE + (slot * VIRTQ_AVAIL_ELEM_SIZE));
    if (head >= q->queue_size) {
        q->stats.bounds_errors++;
        return VQ_ERR_INDEX;
    }

    q->last_avail_idx = (WORD)(q->last_avail_idx + 1u);
    q->stats.chains_popped++;
    g_last_pop_head = head;
    return (INT32)head;
}

WASM_EXPORT DWORD virtq_get_last_pop_head(void) {
    return (DWORD)g_last_pop_head;
}

/*
 * Driver-side helper: pop a completed entry from the used ring.
 * Uses q->last_used_idx as the consumer cursor.
 */
WASM_EXPORT INT32 virtq_used_pop(DWORD qid, const BYTE *used, DWORD used_len) {
    virtq_state_t *q = vq_get_queue(qid);
    DWORD need;
    WORD used_idx;
    DWORD slot;
    DWORD off;

    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    if (!q->active || !q->ready) {
        return VQ_ERR_NOT_READY;
    }
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    need = vq_used_min_size((DWORD)q->queue_size, q->event_idx);
    if (used_len < need) {
        q->stats.bounds_errors++;
        return VQ_ERR_SIZE;
    }
    used_idx = vq_read_le16(used + 2u);
    if ((WORD)(used_idx - q->last_used_idx) == 0u) {
        return VQ_ERR_EMPTY;
    }
    slot = (DWORD)q->last_used_idx & ((DWORD)q->queue_size - 1u);
    off = VIRTQ_USED_HDR_SIZE + (slot * VIRTQ_USED_ELEM_SIZE);
    g_last_used_id = vq_read_le32(used + off + 0u);
    g_last_used_len = vq_read_le32(used + off + 4u);
    q->last_used_idx = (WORD)(q->last_used_idx + 1u);
    return VQ_OK;
}

WASM_EXPORT INT32 virtq_should_notify_guest(DWORD qid,
                                            const BYTE *avail, DWORD avail_len,
                                            DWORD old_used_idx, DWORD new_used_idx) {
    virtq_state_t *q = vq_get_queue(qid);
    DWORD need;
    WORD flags;
    WORD used_event;

    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    need = vq_avail_min_size((DWORD)q->queue_size, q->event_idx);
    if (avail_len < need) {
        return VQ_ERR_SIZE;
    }
    if (q->event_idx != 0u) {
        used_event = vq_read_le16(avail + VIRTQ_AVAIL_HDR_SIZE
                                  + ((DWORD)q->queue_size * VIRTQ_AVAIL_ELEM_SIZE));
        q->last_used_event = used_event;
        return virtq_need_event((DWORD)used_event, new_used_idx, old_used_idx);
    }
    flags = vq_read_le16(avail + 0u);
    return ((flags & VIRTQ_AVAIL_F_NO_INTERRUPT) == 0u) ? 1 : 0;
}

WASM_EXPORT INT32 virtq_should_notify_device(DWORD qid,
                                             const BYTE *used, DWORD used_len,
                                             DWORD old_avail_idx, DWORD new_avail_idx) {
    virtq_state_t *q = vq_get_queue(qid);
    DWORD need;
    WORD flags;
    WORD avail_event;

    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    need = vq_used_min_size((DWORD)q->queue_size, q->event_idx);
    if (used_len < need) {
        return VQ_ERR_SIZE;
    }
    if (q->event_idx != 0u) {
        avail_event = vq_read_le16(used + VIRTQ_USED_HDR_SIZE
                                   + ((DWORD)q->queue_size * VIRTQ_USED_ELEM_SIZE));
        q->last_avail_event = avail_event;
        return virtq_need_event((DWORD)avail_event, new_avail_idx, old_avail_idx);
    }
    flags = vq_read_le16(used + 0u);
    return ((flags & VIRTQ_USED_F_NO_NOTIFY) == 0u) ? 1 : 0;
}

/*
 * Commit a completed descriptor chain head back to the used ring.
 * Returns 1 if the guest should be interrupted, 0 if suppressed, or < 0 on error.
 */
WASM_EXPORT INT32 virtq_used_push(DWORD qid,
                                  BYTE *used, DWORD used_len,
                                  const BYTE *avail, DWORD avail_len,
                                  DWORD head_id, DWORD bytes_written) {
    virtq_state_t *q = vq_get_queue(qid);
    DWORD need_used;
    DWORD slot;
    DWORD off;
    WORD old_used;
    WORD new_used;
    INT32 notify = 1;

    if (q == NULL) {
        return VQ_ERR_NO_QUEUE;
    }
    if (!q->active || !q->ready) {
        return VQ_ERR_NOT_READY;
    }
    if (used == NULL) {
        return VQ_ERR_NULL;
    }
    if (head_id >= q->queue_size) {
        q->stats.bounds_errors++;
        return VQ_ERR_INDEX;
    }
    need_used = vq_used_min_size((DWORD)q->queue_size, q->event_idx);
    if (used_len < need_used) {
        q->stats.bounds_errors++;
        return VQ_ERR_SIZE;
    }

    old_used = q->used_idx;
    slot = (DWORD)old_used & ((DWORD)q->queue_size - 1u);
    off = VIRTQ_USED_HDR_SIZE + (slot * VIRTQ_USED_ELEM_SIZE);
    vq_write_le32(used + off + 0u, head_id);
    vq_write_le32(used + off + 4u, bytes_written);
    new_used = (WORD)(old_used + 1u);
    q->used_idx = new_used;
    vq_write_le16(used + 2u, new_used);

    if (q->event_idx != 0u) {
        DWORD ev_off = VIRTQ_USED_HDR_SIZE + ((DWORD)q->queue_size * VIRTQ_USED_ELEM_SIZE);
        vq_write_le16(used + ev_off, q->last_avail_idx);
        q->last_avail_event = q->last_avail_idx;
    }

    if (avail != NULL) {
        INT32 rc = virtq_should_notify_guest(qid, avail, avail_len,
                                             (DWORD)old_used, (DWORD)new_used);
        if (rc < 0) {
            return rc;
        }
        notify = rc;
    }

    q->stats.chains_committed++;
    g_last_commit_notify = (WORD)(notify ? 1u : 0u);
    if (notify) {
        q->stats.interrupts_raised++;
    } else {
        q->stats.interrupts_suppressed++;
    }
    return notify;
}

WASM_EXPORT DWORD virtq_get_last_commit_notify(void) {
    return (DWORD)g_last_commit_notify;
}

/* ---- Cycle-protected descriptor chain walker ---- */

INTERNAL INT32 vq_push_iov(virtq_iovec_t *arr, DWORD *count, QWORD *total,
                           QWORD addr, DWORD len, WORD desc_idx, WORD flags) {
    if (*count >= VIRTQ_MAX_IOVECS) {
        return VQ_ERR_IOVEC_CAP;
    }
    if (*total > 0xFFFFFFFFFFFFFFFFULL - (QWORD)len) {
        return VQ_ERR_OVERFLOW;
    }
    arr[*count].addr = addr;
    arr[*count].len = len;
    arr[*count].desc_idx = desc_idx;
    arr[*count].flags = flags;
    (*count)++;
    *total += (QWORD)len;
    return VQ_OK;
}

INTERNAL INT32 vq_walk_table(const BYTE *table, DWORD table_len,
                             DWORD entry_count, WORD head,
                             BYTE in_indirect, DWORD options,
                             BYTE *seen_writable,
                             virtq_stats_t *stats) {
    DWORD visited_bytes;
    BYTE *visited = in_indirect ? g_visited_indirect : g_visited_main;
    WORD idx = head;
    DWORD steps = 0u;
    INT32 rc;

    if (table == NULL || entry_count == 0u || entry_count > VIRTQ_MAX_QUEUE_SIZE) {
        return VQ_ERR_SIZE;
    }
    if ((QWORD)entry_count * VIRTQ_DESC_SIZE > (QWORD)table_len) {
        return VQ_ERR_SIZE;
    }
    visited_bytes = (entry_count + 7u) >> 3;
    vq_zero(visited, visited_bytes);

    for (;;) {
        DWORD off;
        QWORD addr;
        DWORD len;
        WORD flags;
        WORD next;
        BYTE is_write;

        if (idx >= entry_count) {
            if (stats != NULL) { stats->bounds_errors++; }
            return VQ_ERR_INDEX;
        }
        if (vq_bitset_test(visited, (DWORD)idx)) {
            if (stats != NULL) { stats->cycle_errors++; }
            return VQ_ERR_CYCLE;
        }
        if (steps >= entry_count) {
            if (stats != NULL) { stats->cycle_errors++; }
            return VQ_ERR_CHAIN_LEN;
        }
        vq_bitset_set(visited, (DWORD)idx);
        steps++;
        g_walk_descs++;

        off = (DWORD)idx * VIRTQ_DESC_SIZE;
        addr = vq_read_le64(table + off);
        len = vq_read_le32(table + off + 8u);
        flags = vq_read_le16(table + off + 12u);
        next = vq_read_le16(table + off + 14u);

        rc = virtq_desc_validate_flags((DWORD)flags, len, in_indirect);
        if (rc != VQ_OK) {
            if (stats != NULL) { stats->protocol_errors++; }
            return rc;
        }

        if ((flags & VIRTQ_DESC_F_INDIRECT) != 0u) {
            /* Caller must resolve indirect table via virtq_walk_chain_with_indirect */
            return VQ_ERR_INDIRECT;
        }

        if (len == 0u && (options & VIRTQ_WALK_ALLOW_ZERO_LEN) == 0u) {
            if (stats != NULL) { stats->protocol_errors++; }
            return VQ_ERR_SIZE;
        }

        is_write = ((flags & VIRTQ_DESC_F_WRITE) != 0u) ? 1u : 0u;
        if (is_write) {
            *seen_writable = 1u;
            rc = vq_push_iov(g_write_iov, &g_write_iov_count, &g_write_bytes,
                             addr, len, idx, flags);
        } else {
            if (*seen_writable != 0u && (options & VIRTQ_WALK_STRICT_ORDER) != 0u) {
                if (stats != NULL) { stats->protocol_errors++; }
                return VQ_ERR_ORDER;
            }
            rc = vq_push_iov(g_read_iov, &g_read_iov_count, &g_read_bytes,
                             addr, len, idx, flags);
        }
        if (rc != VQ_OK) {
            return rc;
        }

        if ((flags & VIRTQ_DESC_F_NEXT) == 0u) {
            break;
        }
        idx = next;
    }

    return VQ_OK;
}

INTERNAL void vq_reset_walk_state(WORD head) {
    g_read_iov_count = 0u;
    g_write_iov_count = 0u;
    g_read_bytes = 0u;
    g_write_bytes = 0u;
    g_walk_descs = 0u;
    g_walk_used_indirect = 0u;
    g_walk_head = head;
    g_walk_status = VQ_OK;
}

/*
 * Walk a descriptor chain in `desc_table` starting at `head`.
 * Separates readable vs writable iovecs. Rejects indirect descriptors because
 * no indirect table buffer is supplied; use virtq_walk_chain_with_indirect
 * when the head descriptor has VIRTQ_DESC_F_INDIRECT set.
 */
WASM_EXPORT INT32 virtq_walk_chain(DWORD qid,
                                   const BYTE *desc_table, DWORD desc_table_len,
                                   DWORD queue_size, DWORD head, DWORD options) {
    virtq_state_t *q = (qid < VIRTQ_MAX_QUEUES) ? &g_queues[qid] : NULL;
    virtq_stats_t *stats = (q != NULL) ? &q->stats : NULL;
    BYTE seen_writable = 0u;
    INT32 rc;

    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    if (head >= queue_size) {
        if (stats != NULL) { stats->bounds_errors++; }
        return VQ_ERR_INDEX;
    }
    vq_reset_walk_state((WORD)head);
    rc = vq_walk_table(desc_table, desc_table_len, queue_size, (WORD)head,
                       0u, options, &seen_writable, stats);
    g_walk_status = rc;
    if (rc == VQ_OK && stats != NULL) {
        stats->descs_walked += (QWORD)g_walk_descs;
        stats->read_bytes_total += g_read_bytes;
        stats->write_bytes_total += g_write_bytes;
    }
    return rc;
}

/*
 * Walk a descriptor chain that may contain a single indirect descriptor table.
 * The host/caller supplies the indirect table bytes in `indirect_buf` when
 * encountering VIRTQ_DESC_F_INDIRECT. Nested indirect descriptors are rejected.
 */
WASM_EXPORT INT32 virtq_walk_chain_with_indirect(DWORD qid,
                                                 const BYTE *desc_table,
                                                 DWORD desc_table_len,
                                                 DWORD queue_size,
                                                 DWORD head,
                                                 const BYTE *indirect_buf,
                                                 DWORD indirect_len,
                                                 DWORD options) {
    virtq_state_t *q = (qid < VIRTQ_MAX_QUEUES) ? &g_queues[qid] : NULL;
    virtq_stats_t *stats = (q != NULL) ? &q->stats : NULL;
    BYTE seen_writable = 0u;
    DWORD off;
    DWORD len;
    WORD flags;
    DWORD indirect_count;
    INT32 rc;

    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    if (desc_table == NULL) {
        return VQ_ERR_NULL;
    }
    if ((QWORD)queue_size * VIRTQ_DESC_SIZE > (QWORD)desc_table_len) {
        return VQ_ERR_SIZE;
    }
    if (head >= queue_size) {
        if (stats != NULL) { stats->bounds_errors++; }
        return VQ_ERR_INDEX;
    }

    vq_reset_walk_state((WORD)head);
    off = head * VIRTQ_DESC_SIZE;
    len = vq_read_le32(desc_table + off + 8u);
    flags = vq_read_le16(desc_table + off + 12u);

    if ((flags & VIRTQ_DESC_F_INDIRECT) == 0u) {
        rc = vq_walk_table(desc_table, desc_table_len, queue_size, (WORD)head,
                           0u, options, &seen_writable, stats);
    } else {
        if (q != NULL && q->active && !q->indirect_enabled) {
            if (stats != NULL) { stats->protocol_errors++; }
            g_walk_status = VQ_ERR_INDIRECT;
            return VQ_ERR_INDIRECT;
        }
        rc = virtq_desc_validate_flags((DWORD)flags, len, 0u);
        if (rc != VQ_OK) {
            if (stats != NULL) { stats->protocol_errors++; }
            g_walk_status = rc;
            return rc;
        }
        if (indirect_buf == NULL || indirect_len < len) {
            if (stats != NULL) { stats->bounds_errors++; }
            g_walk_status = VQ_ERR_SIZE;
            return VQ_ERR_SIZE;
        }
        indirect_count = len / VIRTQ_DESC_SIZE;
        g_walk_used_indirect = 1u;
        rc = vq_walk_table(indirect_buf, len, indirect_count, 0u,
                           1u, options, &seen_writable, stats);
        if (rc == VQ_OK && stats != NULL) {
            stats->indirect_chains++;
        }
    }

    g_walk_status = rc;
    if (rc == VQ_OK && stats != NULL) {
        stats->descs_walked += (QWORD)g_walk_descs;
        stats->read_bytes_total += g_read_bytes;
        stats->write_bytes_total += g_write_bytes;
    }
    return rc;
}

/* ---- Walk result getters ---- */

WASM_EXPORT INT32 virtq_walk_get_status(void)        { return g_walk_status; }
WASM_EXPORT DWORD virtq_walk_get_head(void)          { return (DWORD)g_walk_head; }
WASM_EXPORT DWORD virtq_walk_get_desc_count(void)    { return g_walk_descs; }
WASM_EXPORT DWORD virtq_walk_used_indirect(void)     { return (DWORD)g_walk_used_indirect; }
WASM_EXPORT DWORD virtq_walk_get_read_count(void)    { return g_read_iov_count; }
WASM_EXPORT DWORD virtq_walk_get_write_count(void)   { return g_write_iov_count; }
WASM_EXPORT DWORD virtq_walk_get_read_bytes_lo(void) { return (DWORD)(g_read_bytes & 0xFFFFFFFFu); }
WASM_EXPORT DWORD virtq_walk_get_read_bytes_hi(void) { return (DWORD)(g_read_bytes >> 32); }
WASM_EXPORT DWORD virtq_walk_get_write_bytes_lo(void){ return (DWORD)(g_write_bytes & 0xFFFFFFFFu); }
WASM_EXPORT DWORD virtq_walk_get_write_bytes_hi(void){ return (DWORD)(g_write_bytes >> 32); }

WASM_EXPORT DWORD virtq_get_read_iov_addr_lo(DWORD i) {
    return (i < g_read_iov_count) ? (DWORD)(g_read_iov[i].addr & 0xFFFFFFFFu) : 0u;
}
WASM_EXPORT DWORD virtq_get_read_iov_addr_hi(DWORD i) {
    return (i < g_read_iov_count) ? (DWORD)(g_read_iov[i].addr >> 32) : 0u;
}
WASM_EXPORT DWORD virtq_get_read_iov_len(DWORD i) {
    return (i < g_read_iov_count) ? g_read_iov[i].len : 0u;
}
WASM_EXPORT DWORD virtq_get_read_iov_desc_idx(DWORD i) {
    return (i < g_read_iov_count) ? (DWORD)g_read_iov[i].desc_idx : 0u;
}
WASM_EXPORT DWORD virtq_get_read_iov_flags(DWORD i) {
    return (i < g_read_iov_count) ? (DWORD)g_read_iov[i].flags : 0u;
}

WASM_EXPORT DWORD virtq_get_write_iov_addr_lo(DWORD i) {
    return (i < g_write_iov_count) ? (DWORD)(g_write_iov[i].addr & 0xFFFFFFFFu) : 0u;
}
WASM_EXPORT DWORD virtq_get_write_iov_addr_hi(DWORD i) {
    return (i < g_write_iov_count) ? (DWORD)(g_write_iov[i].addr >> 32) : 0u;
}
WASM_EXPORT DWORD virtq_get_write_iov_len(DWORD i) {
    return (i < g_write_iov_count) ? g_write_iov[i].len : 0u;
}
WASM_EXPORT DWORD virtq_get_write_iov_desc_idx(DWORD i) {
    return (i < g_write_iov_count) ? (DWORD)g_write_iov[i].desc_idx : 0u;
}
WASM_EXPORT DWORD virtq_get_write_iov_flags(DWORD i) {
    return (i < g_write_iov_count) ? (DWORD)g_write_iov[i].flags : 0u;
}

/* ---- Descriptor table and ring validation ---- */

/*
 * Validates every entry in a descriptor table (flags, indirect rules, next bounds).
 * Returns VQ_OK or the first error found.
 */
WASM_EXPORT INT32 virtq_validate_desc_table(const BYTE *desc_table,
                                            DWORD desc_table_len,
                                            DWORD queue_size) {
    DWORD i;
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    if (desc_table == NULL) {
        return VQ_ERR_NULL;
    }
    if ((QWORD)queue_size * VIRTQ_DESC_SIZE > (QWORD)desc_table_len) {
        return VQ_ERR_SIZE;
    }
    for (i = 0u; i < queue_size; i++) {
        DWORD off = i * VIRTQ_DESC_SIZE;
        DWORD len = vq_read_le32(desc_table + off + 8u);
        WORD flags = vq_read_le16(desc_table + off + 12u);
        WORD next = vq_read_le16(desc_table + off + 14u);
        INT32 rc = virtq_desc_validate_flags((DWORD)flags, len, 0u);
        if (rc != VQ_OK) {
            return rc;
        }
        if ((flags & VIRTQ_DESC_F_NEXT) != 0u && next >= queue_size) {
            return VQ_ERR_INDEX;
        }
    }
    return VQ_OK;
}

/*
 * Validates available ring header flags and every ring entry index (< queue_size).
 */
WASM_EXPORT INT32 virtq_validate_avail_ring(const BYTE *avail, DWORD avail_len,
                                            DWORD queue_size, BYTE has_event_idx) {
    DWORD need;
    WORD flags;
    DWORD i;
    if (!virtq_is_valid_queue_size(queue_size)) {
        return VQ_ERR_SIZE;
    }
    if (avail == NULL) {
        return VQ_ERR_NULL;
    }
    need = vq_avail_min_size(queue_size, has_event_idx);
    if (avail_len < need) {
        return VQ_ERR_SIZE;
    }
    flags = vq_read_le16(avail + 0u);
    if ((flags & ~VIRTQ_AVAIL_F_NO_INTERRUPT) != 0u) {
        return VQ_ERR_BAD_FLAGS;
    }
    for (i = 0u; i < queue_size; i++) {
        WORD head = vq_read_le16(avail + VIRTQ_AVAIL_HDR_SIZE
                                 + (i * VIRTQ_AVAIL_ELEM_SIZE));
        if (head >= queue_size) {
            return VQ_ERR_INDEX;
        }
    }
    return VQ_OK;
}

/* ---- Per-queue statistics getters ---- */

WASM_EXPORT DWORD virtq_stats_get_chains_popped(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? (DWORD)g_queues[qid].stats.chains_popped : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_chains_committed(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? (DWORD)g_queues[qid].stats.chains_committed : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_descs_walked(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? (DWORD)g_queues[qid].stats.descs_walked : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_indirect_chains(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? (DWORD)g_queues[qid].stats.indirect_chains : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_read_bytes_lo(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES)
        ? (DWORD)(g_queues[qid].stats.read_bytes_total & 0xFFFFFFFFu) : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_read_bytes_hi(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES)
        ? (DWORD)(g_queues[qid].stats.read_bytes_total >> 32) : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_write_bytes_lo(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES)
        ? (DWORD)(g_queues[qid].stats.write_bytes_total & 0xFFFFFFFFu) : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_write_bytes_hi(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES)
        ? (DWORD)(g_queues[qid].stats.write_bytes_total >> 32) : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_cycle_errors(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? g_queues[qid].stats.cycle_errors : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_bounds_errors(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? g_queues[qid].stats.bounds_errors : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_protocol_errors(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? g_queues[qid].stats.protocol_errors : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_interrupts_raised(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? g_queues[qid].stats.interrupts_raised : 0u;
}
WASM_EXPORT DWORD virtq_stats_get_interrupts_suppressed(DWORD qid) {
    return (qid < VIRTQ_MAX_QUEUES) ? g_queues[qid].stats.interrupts_suppressed : 0u;
}
