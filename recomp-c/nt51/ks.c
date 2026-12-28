/*
 * NT 5.1 (Windows XP SP1) Kernel Streaming Driver (ks.sys) core
 * property/method/event dispatcher, KSSTATE pin/filter state machine,
 * KSSTREAM_HEADER framing codec, and pin connection compatibility helpers
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/ks.h:
 *       KSSTATE (STOP=0, ACQUIRE=1, PAUSE=2, RUN=3),
 *       KSIDENTIFIER (24 bytes: 16B GUID Set, 4B ULONG Id, 4B ULONG Flags),
 *       KSPROPERTY_TYPE_* (GET, SET, SETSUPPORT, BASICSUPPORT, RELATIONS,
 *         SERIALIZESET, UNSERIALIZESET, SERIALIZERAW, UNSERIALIZERAW,
 *         SERIALIZESIZE, DEFAULTVALUES, TOPOLOGY),
 *       KSMETHOD_TYPE_* (NONE, READ/SEND, WRITE, MODIFY, SOURCE,
 *         SETSUPPORT, BASICSUPPORT, TOPOLOGY),
 *       KSEVENT_TYPE_* (ENABLE, ONESHOT, ENABLEBUFFERED, SETSUPPORT,
 *         BASICSUPPORT, QUERYBUFFER, TOPOLOGY),
 *       KSPIN_DATAFLOW (IN=1, OUT=2),
 *       KSPIN_COMMUNICATION (NONE=0, SINK=1, SOURCE=2, BOTH=3, BRIDGE=4),
 *       KSTIME (Time LONGLONG, Numerator, Denominator),
 *       KSSTREAM_HEADER (48B on x86, 56B on WIN64),
 *       KSSTREAM_HEADER_OPTIONSF_* flags.
 *   - drivers/ksfilter/ks/property.c:
 *       FindPropertyItem / KspPropertyHandler flag validation
 *       (strips KSPROPERTY_TYPE_TOPOLOGY, rejects unknown flags with
 *        STATUS_INVALID_PARAMETER, returns STATUS_NOT_FOUND when missing).
 *   - drivers/ksfilter/ks/event.c & method.c:
 *       Event/method set item lookup and flag validation conventions.
 *   - drivers/ksfilter/ks/connect.c & shpin.cpp & shpipe.cpp:
 *       Pin DataFlow/Communication connection compatibility checks and
 *       step-by-step KSSTATE transitions (no skipped states).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit __multi3 helper, static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t/uint32_t to avoid signext i8 ABI.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 ks.sys constants ---- */

#define KS_VERSION_NT51                     0x00050101U

/* NTSTATUS codes used by drivers/ksfilter/ks/property.c, connect.c, shpin.cpp */
#define STATUS_SUCCESS                      0x00000000U
#define STATUS_UNSUCCESSFUL                 0xC0000001U
#define STATUS_INVALID_PARAMETER            0xC000000DU
#define STATUS_INVALID_DEVICE_REQUEST       0xC0000010U
#define STATUS_BUFFER_TOO_SMALL             0xC0000023U
#define STATUS_NOT_FOUND                    0xC0000225U
#define STATUS_PROPSET_NOT_FOUND            0xC0000490U

/* KSSTATE (public/sdk/inc/ks.h) */
#define KSSTATE_STOP                        0U
#define KSSTATE_ACQUIRE                     1U
#define KSSTATE_PAUSE                       2U
#define KSSTATE_RUN                         3U

/* KSIDENTIFIER layout (24 bytes) */
#define KS_IDENTIFIER_SIZE                  24U
#define KS_GUID_SIZE                        16U

/* KSPROPERTY_TYPE_* (public/sdk/inc/ks.h) */
#define KSPROPERTY_TYPE_GET                 0x00000001U
#define KSPROPERTY_TYPE_SET                 0x00000002U
#define KSPROPERTY_TYPE_SETSUPPORT          0x00000100U
#define KSPROPERTY_TYPE_BASICSUPPORT        0x00000200U
#define KSPROPERTY_TYPE_RELATIONS           0x00000400U
#define KSPROPERTY_TYPE_SERIALIZESET        0x00000800U
#define KSPROPERTY_TYPE_UNSERIALIZESET      0x00001000U
#define KSPROPERTY_TYPE_SERIALIZERAW        0x00002000U
#define KSPROPERTY_TYPE_UNSERIALIZERAW      0x00004000U
#define KSPROPERTY_TYPE_SERIALIZESIZE       0x00008000U
#define KSPROPERTY_TYPE_DEFAULTVALUES       0x00010000U
#define KSPROPERTY_TYPE_TOPOLOGY            0x10000000U

/* KSMETHOD_TYPE_* (public/sdk/inc/ks.h) */
#define KSMETHOD_TYPE_NONE                  0x00000000U
#define KSMETHOD_TYPE_READ                  0x00000001U
#define KSMETHOD_TYPE_WRITE                 0x00000002U
#define KSMETHOD_TYPE_MODIFY                0x00000003U
#define KSMETHOD_TYPE_SOURCE                0x00000004U
#define KSMETHOD_TYPE_SEND                  0x00000001U
#define KSMETHOD_TYPE_SETSUPPORT            0x00000100U
#define KSMETHOD_TYPE_BASICSUPPORT          0x00000200U
#define KSMETHOD_TYPE_TOPOLOGY              0x10000000U

/* KSEVENT_TYPE_* (public/sdk/inc/ks.h) */
#define KSEVENT_TYPE_ENABLE                 0x00000001U
#define KSEVENT_TYPE_ONESHOT                0x00000002U
#define KSEVENT_TYPE_ENABLEBUFFERED         0x00000004U
#define KSEVENT_TYPE_SETSUPPORT             0x00000100U
#define KSEVENT_TYPE_BASICSUPPORT           0x00000200U
#define KSEVENT_TYPE_QUERYBUFFER            0x00000400U
#define KSEVENT_TYPE_TOPOLOGY               0x10000000U

/* KSPIN_DATAFLOW (public/sdk/inc/ks.h) */
#define KSPIN_DATAFLOW_IN                   1U
#define KSPIN_DATAFLOW_OUT                  2U

/* KSPIN_COMMUNICATION (public/sdk/inc/ks.h) */
#define KSPIN_COMMUNICATION_NONE            0U
#define KSPIN_COMMUNICATION_SINK            1U
#define KSPIN_COMMUNICATION_SOURCE          2U
#define KSPIN_COMMUNICATION_BOTH            3U
#define KSPIN_COMMUNICATION_BRIDGE          4U

/* KSSTREAM_HEADER_OPTIONSF_* (public/sdk/inc/ks.h) */
#define KSSTREAM_HEADER_OPTIONSF_SPLICEPOINT        0x00000001U
#define KSSTREAM_HEADER_OPTIONSF_PREROLL            0x00000002U
#define KSSTREAM_HEADER_OPTIONSF_DATADISCONTINUITY  0x00000004U
#define KSSTREAM_HEADER_OPTIONSF_TYPECHANGED        0x00000008U
#define KSSTREAM_HEADER_OPTIONSF_TIMEVALID          0x00000010U
#define KSSTREAM_HEADER_OPTIONSF_TIMEDISCONTINUITY  0x00000040U
#define KSSTREAM_HEADER_OPTIONSF_FLUSHONPAUSE       0x00000080U
#define KSSTREAM_HEADER_OPTIONSF_DURATIONVALID      0x00000100U
#define KSSTREAM_HEADER_OPTIONSF_ENDOFSTREAM        0x00000200U
#define KSSTREAM_HEADER_OPTIONSF_LOOPEDDATA         0x80000000U

#define KSSTREAM_HEADER_OPTIONSF_VALID_MASK \
    (KSSTREAM_HEADER_OPTIONSF_SPLICEPOINT | \
     KSSTREAM_HEADER_OPTIONSF_PREROLL | \
     KSSTREAM_HEADER_OPTIONSF_DATADISCONTINUITY | \
     KSSTREAM_HEADER_OPTIONSF_TYPECHANGED | \
     KSSTREAM_HEADER_OPTIONSF_TIMEVALID | \
     KSSTREAM_HEADER_OPTIONSF_TIMEDISCONTINUITY | \
     KSSTREAM_HEADER_OPTIONSF_FLUSHONPAUSE | \
     KSSTREAM_HEADER_OPTIONSF_DURATIONVALID | \
     KSSTREAM_HEADER_OPTIONSF_ENDOFSTREAM | \
     KSSTREAM_HEADER_OPTIONSF_LOOPEDDATA)

#define KSSTREAM_HEADER_SIZE_X86            48U
#define KSSTREAM_HEADER_SIZE_X64            56U

/* Dispatch slot table kinds */
#define KS_DISPATCH_PROPERTY                1U
#define KS_DISPATCH_EVENT                   2U
#define KS_DISPATCH_METHOD                  3U

#define KS_MAX_DISPATCH_SLOTS               64U
#define KS_SCRATCH_BYTES                    4096U
#define KS_INVALID_HANDLE                   0xFFFFFFFFU

typedef struct {
    uint8_t  in_use;
    uint8_t  kind;
    uint16_t pad;
    uint32_t set_hash;
    uint8_t  guid[KS_GUID_SIZE];
    uint32_t id;
    uint32_t access_flags;
    uint32_t handler_token;
} KsDispatchSlot;

static KsDispatchSlot g_dispatch[KS_MAX_DISPATCH_SLOTS];
static uint32_t g_dispatch_last_status = STATUS_SUCCESS;
static uint8_t g_scratch[KS_SCRATCH_BYTES];

/* ---- Static byte helpers (avoid memcpy/memset imports) ---- */

static void ks_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void ks_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t ks_read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void ks_write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static uint32_t ks_guid_eq_internal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0U; i < KS_GUID_SIZE; i++) {
        if (a[i] != b[i]) {
            return 0U;
        }
    }
    return 1U;
}

static uint32_t ks_guid_hash_internal(const uint8_t *guid) {
    /* FNV-1a 32-bit hash */
    uint32_t h = 2166136261U;
    uint32_t i;
    for (i = 0U; i < KS_GUID_SIZE; i++) {
        h ^= (uint32_t)guid[i];
        h *= 16777619U;
    }
    return h;
}

/* ---- Module metadata and scratch buffer ---- */

WASM_EXPORT uint32_t ks_version(void) {
    return KS_VERSION_NT51;
}

WASM_EXPORT uint32_t ks_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t ks_scratch_size(void) {
    return KS_SCRATCH_BYTES;
}

/* ---- GUID helpers ---- */

WASM_EXPORT uint32_t ks_guid_hash(uint32_t guid_ptr) {
    if (guid_ptr == 0U) {
        return 0U;
    }
    return ks_guid_hash_internal((const uint8_t *)(uintptr_t)guid_ptr);
}

WASM_EXPORT uint32_t ks_guid_equal(uint32_t a_ptr, uint32_t b_ptr) {
    if (a_ptr == 0U || b_ptr == 0U) {
        return 0U;
    }
    return ks_guid_eq_internal(
        (const uint8_t *)(uintptr_t)a_ptr,
        (const uint8_t *)(uintptr_t)b_ptr
    );
}

/* ---- KSIDENTIFIER (24 bytes: 16B Set GUID, 4B Id, 4B Flags) ---- */

WASM_EXPORT uint32_t ks_identifier_encode(
    uint32_t out_ptr,
    uint32_t guid_ptr,
    uint32_t id,
    uint32_t flags
) {
    uint8_t *out;
    if (out_ptr == 0U || guid_ptr == 0U) {
        return 0U;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    ks_copy_bytes(out, (const uint8_t *)(uintptr_t)guid_ptr, KS_GUID_SIZE);
    ks_write_u32_le(out + 16U, id);
    ks_write_u32_le(out + 20U, flags);
    return KS_IDENTIFIER_SIZE;
}

WASM_EXPORT uint32_t ks_identifier_decode_guid(uint32_t in_ptr, uint32_t out_guid_ptr) {
    if (in_ptr == 0U || out_guid_ptr == 0U) {
        return 0U;
    }
    ks_copy_bytes(
        (uint8_t *)(uintptr_t)out_guid_ptr,
        (const uint8_t *)(uintptr_t)in_ptr,
        KS_GUID_SIZE
    );
    return KS_GUID_SIZE;
}

WASM_EXPORT uint32_t ks_identifier_decode_id(uint32_t in_ptr) {
    if (in_ptr == 0U) {
        return 0U;
    }
    return ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 16U));
}

WASM_EXPORT uint32_t ks_identifier_decode_flags(uint32_t in_ptr) {
    if (in_ptr == 0U) {
        return 0U;
    }
    return ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 20U));
}

/* Matches KspPropertyHandler switch on (Flags & ~KSPROPERTY_TYPE_TOPOLOGY). */
WASM_EXPORT uint32_t ks_identifier_validate_property(uint32_t flags) {
    uint32_t op = flags & ~KSPROPERTY_TYPE_TOPOLOGY;
    switch (op) {
        case KSPROPERTY_TYPE_GET:
        case KSPROPERTY_TYPE_SET:
        case KSPROPERTY_TYPE_SETSUPPORT:
        case KSPROPERTY_TYPE_BASICSUPPORT:
        case KSPROPERTY_TYPE_RELATIONS:
        case KSPROPERTY_TYPE_SERIALIZESET:
        case KSPROPERTY_TYPE_UNSERIALIZESET:
        case KSPROPERTY_TYPE_SERIALIZERAW:
        case KSPROPERTY_TYPE_UNSERIALIZERAW:
        case KSPROPERTY_TYPE_SERIALIZESIZE:
        case KSPROPERTY_TYPE_DEFAULTVALUES:
            return STATUS_SUCCESS;
        default:
            return STATUS_INVALID_PARAMETER;
    }
}

/* Matches KspEventHandler flag validation (drivers/ksfilter/ks/event.c). */
WASM_EXPORT uint32_t ks_identifier_validate_event(uint32_t flags) {
    uint32_t op = flags & ~KSEVENT_TYPE_TOPOLOGY;
    switch (op) {
        case KSEVENT_TYPE_ENABLE:
        case KSEVENT_TYPE_ONESHOT:
        case KSEVENT_TYPE_ENABLEBUFFERED:
        case KSEVENT_TYPE_SETSUPPORT:
        case KSEVENT_TYPE_BASICSUPPORT:
        case KSEVENT_TYPE_QUERYBUFFER:
            return STATUS_SUCCESS;
        default:
            return STATUS_INVALID_PARAMETER;
    }
}

/* Matches KspMethodHandler flag validation (drivers/ksfilter/ks/method.c). */
WASM_EXPORT uint32_t ks_identifier_validate_method(uint32_t flags) {
    uint32_t op = flags & ~KSMETHOD_TYPE_TOPOLOGY;
    switch (op) {
        case KSMETHOD_TYPE_NONE:
        case KSMETHOD_TYPE_READ:
        case KSMETHOD_TYPE_WRITE:
        case KSMETHOD_TYPE_MODIFY:
        case KSMETHOD_TYPE_SOURCE:
        case KSMETHOD_TYPE_SETSUPPORT:
        case KSMETHOD_TYPE_BASICSUPPORT:
            return STATUS_SUCCESS;
        default:
            return STATUS_INVALID_PARAMETER;
    }
}

/* ---- KSSTATE pin/filter state machine (no skipped states) ---- */

WASM_EXPORT uint32_t ks_state_is_valid(uint32_t state) {
    return (state <= KSSTATE_RUN) ? 1U : 0U;
}

WASM_EXPORT uint32_t ks_state_is_direct_transition_valid(uint32_t from_state, uint32_t to_state) {
    uint32_t diff;
    if (from_state > KSSTATE_RUN || to_state > KSSTATE_RUN) {
        return 0U;
    }
    diff = (from_state >= to_state) ? (from_state - to_state) : (to_state - from_state);
    return (diff <= 1U) ? 1U : 0U;
}

WASM_EXPORT uint32_t ks_state_next_step(uint32_t from_state, uint32_t to_state) {
    if (from_state > KSSTATE_RUN || to_state > KSSTATE_RUN) {
        return KS_INVALID_HANDLE;
    }
    if (from_state < to_state) {
        return from_state + 1U;
    }
    if (from_state > to_state) {
        return from_state - 1U;
    }
    return from_state;
}

/*
 * Writes the step-by-step transition sequence from from_state to to_state
 * into out_states_ptr (one byte per KSSTATE), excluding from_state and
 * including to_state. Returns count written, or 0xFFFFFFFF on error.
 */
WASM_EXPORT uint32_t ks_state_build_sequence(
    uint32_t from_state,
    uint32_t to_state,
    uint32_t out_states_ptr,
    uint32_t max_len
) {
    uint8_t *out;
    uint32_t cur;
    uint32_t count = 0U;
    if (from_state > KSSTATE_RUN || to_state > KSSTATE_RUN) {
        return KS_INVALID_HANDLE;
    }
    if (from_state == to_state) {
        return 0U;
    }
    if (out_states_ptr == 0U) {
        return KS_INVALID_HANDLE;
    }
    out = (uint8_t *)(uintptr_t)out_states_ptr;
    cur = from_state;
    while (cur != to_state) {
        if (count >= max_len) {
            return KS_INVALID_HANDLE;
        }
        cur = (cur < to_state) ? (cur + 1U) : (cur - 1U);
        out[count] = (uint8_t)cur;
        count++;
    }
    return count;
}

/* ---- KSSTREAM_HEADER framing codec (48B x86 / 56B x64) ---- */

WASM_EXPORT uint32_t ks_stream_header_encode48(
    uint32_t out_ptr,
    uint32_t type_specific_flags,
    uint32_t time_lo,
    uint32_t time_hi,
    uint32_t numerator,
    uint32_t denominator,
    uint32_t dur_lo,
    uint32_t dur_hi,
    uint32_t frame_extent,
    uint32_t data_used,
    uint32_t data_ptr,
    uint32_t options_flags
) {
    uint8_t *out;
    if (out_ptr == 0U) {
        return 0U;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    ks_write_u32_le(out + 0U,  KSSTREAM_HEADER_SIZE_X86);
    ks_write_u32_le(out + 4U,  type_specific_flags);
    ks_write_u32_le(out + 8U,  time_lo);
    ks_write_u32_le(out + 12U, time_hi);
    ks_write_u32_le(out + 16U, numerator);
    ks_write_u32_le(out + 20U, denominator);
    ks_write_u32_le(out + 24U, dur_lo);
    ks_write_u32_le(out + 28U, dur_hi);
    ks_write_u32_le(out + 32U, frame_extent);
    ks_write_u32_le(out + 36U, data_used);
    ks_write_u32_le(out + 40U, data_ptr);
    ks_write_u32_le(out + 44U, options_flags);
    return KSSTREAM_HEADER_SIZE_X86;
}

WASM_EXPORT uint32_t ks_stream_header_encode56(
    uint32_t out_ptr,
    uint32_t type_specific_flags,
    uint32_t time_lo,
    uint32_t time_hi,
    uint32_t numerator,
    uint32_t denominator,
    uint32_t dur_lo,
    uint32_t dur_hi,
    uint32_t frame_extent,
    uint32_t data_used,
    uint32_t data_ptr_lo,
    uint32_t data_ptr_hi,
    uint32_t options_flags
) {
    uint8_t *out;
    if (out_ptr == 0U) {
        return 0U;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    ks_write_u32_le(out + 0U,  KSSTREAM_HEADER_SIZE_X64);
    ks_write_u32_le(out + 4U,  type_specific_flags);
    ks_write_u32_le(out + 8U,  time_lo);
    ks_write_u32_le(out + 12U, time_hi);
    ks_write_u32_le(out + 16U, numerator);
    ks_write_u32_le(out + 20U, denominator);
    ks_write_u32_le(out + 24U, dur_lo);
    ks_write_u32_le(out + 28U, dur_hi);
    ks_write_u32_le(out + 32U, frame_extent);
    ks_write_u32_le(out + 36U, data_used);
    ks_write_u32_le(out + 40U, data_ptr_lo);
    ks_write_u32_le(out + 44U, data_ptr_hi);
    ks_write_u32_le(out + 48U, options_flags);
    ks_write_u32_le(out + 52U, 0U);
    return KSSTREAM_HEADER_SIZE_X64;
}

WASM_EXPORT uint32_t ks_stream_header_validate(uint32_t in_ptr, uint32_t buf_len) {
    const uint8_t *in;
    uint32_t size;
    uint32_t num;
    uint32_t den;
    uint32_t frame_extent;
    uint32_t data_used;
    uint32_t options;
    if (in_ptr == 0U || buf_len < KSSTREAM_HEADER_SIZE_X86) {
        return STATUS_INVALID_PARAMETER;
    }
    in = (const uint8_t *)(uintptr_t)in_ptr;
    size = ks_read_u32_le(in + 0U);
    if (size != KSSTREAM_HEADER_SIZE_X86 && size != KSSTREAM_HEADER_SIZE_X64) {
        return STATUS_INVALID_PARAMETER;
    }
    if (buf_len < size) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    num = ks_read_u32_le(in + 16U);
    den = ks_read_u32_le(in + 20U);
    frame_extent = ks_read_u32_le(in + 32U);
    data_used = ks_read_u32_le(in + 36U);
    options = (size == KSSTREAM_HEADER_SIZE_X64)
        ? ks_read_u32_le(in + 48U)
        : ks_read_u32_le(in + 44U);
    if (data_used > frame_extent) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((options & ~KSSTREAM_HEADER_OPTIONSF_VALID_MASK) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((options & KSSTREAM_HEADER_OPTIONSF_TIMEVALID) != 0U && num != 0U && den == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ks_stream_header_get_size(uint32_t in_ptr) {
    return (in_ptr == 0U) ? 0U : ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 0U));
}

WASM_EXPORT uint32_t ks_stream_header_get_time_lo(uint32_t in_ptr) {
    return (in_ptr == 0U) ? 0U : ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 8U));
}

WASM_EXPORT uint32_t ks_stream_header_get_time_hi(uint32_t in_ptr) {
    return (in_ptr == 0U) ? 0U : ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 12U));
}

WASM_EXPORT uint32_t ks_stream_header_get_duration_lo(uint32_t in_ptr) {
    return (in_ptr == 0U) ? 0U : ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 24U));
}

WASM_EXPORT uint32_t ks_stream_header_get_duration_hi(uint32_t in_ptr) {
    return (in_ptr == 0U) ? 0U : ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 28U));
}

WASM_EXPORT uint32_t ks_stream_header_get_frame_extent(uint32_t in_ptr) {
    return (in_ptr == 0U) ? 0U : ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 32U));
}

WASM_EXPORT uint32_t ks_stream_header_get_data_used(uint32_t in_ptr) {
    return (in_ptr == 0U) ? 0U : ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 36U));
}

WASM_EXPORT uint32_t ks_stream_header_get_options(uint32_t in_ptr) {
    uint32_t size;
    if (in_ptr == 0U) {
        return 0U;
    }
    size = ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 0U));
    return (size == KSSTREAM_HEADER_SIZE_X64)
        ? ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 48U))
        : ks_read_u32_le((const uint8_t *)(uintptr_t)(in_ptr + 44U));
}

/* ---- KSPIN_DATAFLOW & KSPIN_COMMUNICATION compatibility validator ---- */

WASM_EXPORT uint32_t ks_pin_validate_connection(
    uint32_t src_flow,
    uint32_t src_comm,
    uint32_t dst_flow,
    uint32_t dst_comm
) {
    /* DataFlow must be opposite (IN <-> OUT). */
    if (!((src_flow == KSPIN_DATAFLOW_OUT && dst_flow == KSPIN_DATAFLOW_IN) ||
          (src_flow == KSPIN_DATAFLOW_IN && dst_flow == KSPIN_DATAFLOW_OUT))) {
        return STATUS_INVALID_PARAMETER;
    }
    /* Reject invalid communication enums and NONE. */
    if (src_comm == KSPIN_COMMUNICATION_NONE || src_comm > KSPIN_COMMUNICATION_BRIDGE ||
        dst_comm == KSPIN_COMMUNICATION_NONE || dst_comm > KSPIN_COMMUNICATION_BRIDGE) {
        return STATUS_INVALID_PARAMETER;
    }
    /* BRIDGE pins only connect to BRIDGE pins. */
    if (src_comm == KSPIN_COMMUNICATION_BRIDGE || dst_comm == KSPIN_COMMUNICATION_BRIDGE) {
        return (src_comm == KSPIN_COMMUNICATION_BRIDGE && dst_comm == KSPIN_COMMUNICATION_BRIDGE)
            ? STATUS_SUCCESS
            : STATUS_INVALID_PARAMETER;
    }
    /* SOURCE cannot connect to SOURCE; SINK cannot connect to SINK. */
    if (src_comm == KSPIN_COMMUNICATION_SOURCE && dst_comm == KSPIN_COMMUNICATION_SOURCE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (src_comm == KSPIN_COMMUNICATION_SINK && dst_comm == KSPIN_COMMUNICATION_SINK) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

/* ---- KSPROPERTY / KSEVENT / KSMETHOD dispatch slot table ---- */

WASM_EXPORT void ks_dispatch_reset(void) {
    uint32_t i;
    for (i = 0U; i < KS_MAX_DISPATCH_SLOTS; i++) {
        ks_zero_bytes((uint8_t *)&g_dispatch[i], (uint32_t)sizeof(KsDispatchSlot));
    }
    g_dispatch_last_status = STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ks_dispatch_count(void) {
    uint32_t i;
    uint32_t count = 0U;
    for (i = 0U; i < KS_MAX_DISPATCH_SLOTS; i++) {
        if (g_dispatch[i].in_use != 0U) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t ks_dispatch_last_status(void) {
    return g_dispatch_last_status;
}

WASM_EXPORT uint32_t ks_dispatch_register(
    uint32_t kind,
    uint32_t guid_ptr,
    uint32_t id,
    uint32_t access_flags,
    uint32_t handler_token
) {
    const uint8_t *guid;
    uint32_t hash;
    uint32_t i;
    uint32_t free_slot = KS_INVALID_HANDLE;

    if (guid_ptr == 0U ||
        (kind != KS_DISPATCH_PROPERTY && kind != KS_DISPATCH_EVENT && kind != KS_DISPATCH_METHOD)) {
        g_dispatch_last_status = STATUS_INVALID_PARAMETER;
        return KS_INVALID_HANDLE;
    }

    guid = (const uint8_t *)(uintptr_t)guid_ptr;
    hash = ks_guid_hash_internal(guid);

    for (i = 0U; i < KS_MAX_DISPATCH_SLOTS; i++) {
        if (g_dispatch[i].in_use != 0U) {
            if (g_dispatch[i].kind == (uint8_t)kind &&
                g_dispatch[i].set_hash == hash &&
                g_dispatch[i].id == id &&
                ks_guid_eq_internal(g_dispatch[i].guid, guid) != 0U) {
                g_dispatch[i].access_flags = access_flags;
                g_dispatch[i].handler_token = handler_token;
                g_dispatch_last_status = STATUS_SUCCESS;
                return i;
            }
        } else if (free_slot == KS_INVALID_HANDLE) {
            free_slot = i;
        }
    }

    if (free_slot == KS_INVALID_HANDLE) {
        g_dispatch_last_status = STATUS_UNSUCCESSFUL;
        return KS_INVALID_HANDLE;
    }

    g_dispatch[free_slot].in_use = 1U;
    g_dispatch[free_slot].kind = (uint8_t)kind;
    g_dispatch[free_slot].pad = 0U;
    g_dispatch[free_slot].set_hash = hash;
    ks_copy_bytes(g_dispatch[free_slot].guid, guid, KS_GUID_SIZE);
    g_dispatch[free_slot].id = id;
    g_dispatch[free_slot].access_flags = access_flags;
    g_dispatch[free_slot].handler_token = handler_token;
    g_dispatch_last_status = STATUS_SUCCESS;
    return free_slot;
}

WASM_EXPORT uint32_t ks_dispatch_unregister(uint32_t slot) {
    if (slot >= KS_MAX_DISPATCH_SLOTS || g_dispatch[slot].in_use == 0U) {
        g_dispatch_last_status = STATUS_NOT_FOUND;
        return STATUS_NOT_FOUND;
    }
    ks_zero_bytes((uint8_t *)&g_dispatch[slot], (uint32_t)sizeof(KsDispatchSlot));
    g_dispatch_last_status = STATUS_SUCCESS;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t ks_dispatch_lookup(
    uint32_t kind,
    uint32_t guid_ptr,
    uint32_t id,
    uint32_t request_flags
) {
    const uint8_t *guid;
    uint32_t hash;
    uint32_t op;
    uint32_t status;
    uint32_t set_found = 0U;
    uint32_t i;

    if (guid_ptr == 0U) {
        g_dispatch_last_status = STATUS_INVALID_PARAMETER;
        return KS_INVALID_HANDLE;
    }

    if (kind == KS_DISPATCH_PROPERTY) {
        status = ks_identifier_validate_property(request_flags);
        op = request_flags & ~KSPROPERTY_TYPE_TOPOLOGY;
    } else if (kind == KS_DISPATCH_EVENT) {
        status = ks_identifier_validate_event(request_flags);
        op = request_flags & ~KSEVENT_TYPE_TOPOLOGY;
    } else if (kind == KS_DISPATCH_METHOD) {
        status = ks_identifier_validate_method(request_flags);
        op = request_flags & ~KSMETHOD_TYPE_TOPOLOGY;
    } else {
        status = STATUS_INVALID_PARAMETER;
        op = 0U;
    }

    if (status != STATUS_SUCCESS) {
        g_dispatch_last_status = status;
        return KS_INVALID_HANDLE;
    }

    guid = (const uint8_t *)(uintptr_t)guid_ptr;
    hash = ks_guid_hash_internal(guid);

    for (i = 0U; i < KS_MAX_DISPATCH_SLOTS; i++) {
        if (g_dispatch[i].in_use != 0U &&
            g_dispatch[i].kind == (uint8_t)kind &&
            g_dispatch[i].set_hash == hash &&
            ks_guid_eq_internal(g_dispatch[i].guid, guid) != 0U) {
            set_found = 1U;
            if (g_dispatch[i].id == id) {
                /* Query/support operations succeed for any registered item. */
                uint32_t is_support_query =
                    (kind == KS_DISPATCH_PROPERTY &&
                     (op == KSPROPERTY_TYPE_SETSUPPORT ||
                      op == KSPROPERTY_TYPE_BASICSUPPORT ||
                      op == KSPROPERTY_TYPE_SERIALIZESIZE)) ||
                    (kind == KS_DISPATCH_EVENT &&
                     (op == KSEVENT_TYPE_SETSUPPORT ||
                      op == KSEVENT_TYPE_BASICSUPPORT)) ||
                    (kind == KS_DISPATCH_METHOD &&
                     (op == KSMETHOD_TYPE_SETSUPPORT ||
                      op == KSMETHOD_TYPE_BASICSUPPORT));

                if (!is_support_query && op != 0U &&
                    (g_dispatch[i].access_flags & op) != op) {
                    g_dispatch_last_status = STATUS_INVALID_DEVICE_REQUEST;
                    return KS_INVALID_HANDLE;
                }
                g_dispatch_last_status = STATUS_SUCCESS;
                return g_dispatch[i].handler_token;
            }
        }
    }

    g_dispatch_last_status = set_found ? STATUS_NOT_FOUND : STATUS_PROPSET_NOT_FOUND;
    return KS_INVALID_HANDLE;
}
