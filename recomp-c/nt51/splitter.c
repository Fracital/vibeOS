/*
 * NT 5.1 (Windows XP SP1) Kernel Streaming Audio Splitter (splitter.sys /
 * drivers/wdm/audio/filters/splitter) multi-sink audio fan-out ring tracker,
 * pin state and reference-count table, format lock, block-aligned frame
 * buffer split/copy helper, and sink latency/jitter drift calculator ported
 * to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/audio/filters/splitter/private.h:
 *       ID_DATA_OUTPUT_PIN (0), ID_DATA_INPUT_PIN (1),
 *       POOLTAG_SPLITTER ('TLPS'), POOLTAG_ALLOCATORFRAMING ('TLPS'),
 *       POOLTAG_AUDIOPOSITION ('TLPS').
 *   - drivers/wdm/audio/filters/splitter/filter.c:
 *       AllocatorFraming (8 buffers, FileAlignment 63 / 64-byte aligned,
 *       default 10 ms frame size (192000/1000)*10*2*2 = 7680 bytes),
 *       FilterProcess() (single input pin, multiple output pins, always
 *       consumes input bytes to avoid increasing capture latency, returns
 *       STATUS_PENDING if no output pin in KSSTATE_RUN has space, tracks
 *       per-pin KSAUDIO_POSITION[2] start offset and dropped byte count),
 *       IntersectHandler() (format check and buffer size query).
 *   - drivers/wdm/audio/filters/splitter/pins.c:
 *       PinCreate() (rejects mismatched pin formats with
 *       STATUS_INVALID_PARAMETER, computes 10 ms default frame size
 *       (nSamplesPerSec/100)*nChannels*(wBitsPerSample/8), initializes
 *       KSAUDIO_POSITION[2] with [1].WriteOffset = -1),
 *       PinClose() (clears filter context when last pin closes),
 *       PinState() (zeroes KSAUDIO_POSITION[2] on KSSTATE_STOP),
 *       PinReset() (zeroes KSAUDIO_POSITION[2]),
 *       PropertyAudioPosition() (computes adjusted PlayOffset clamped to
 *       WriteOffset + OutputBufferBytes).
 *   - drivers/wdm/audio/filters/splitter/device.c:
 *       DriverEntry() (KsInitializeDriver with DeviceDescriptor).
 *   - public/sdk/inc/ntstatus.h:
 *       STATUS_SUCCESS (0x00000000), STATUS_PENDING (0x00000103),
 *       STATUS_BUFFER_OVERFLOW (0x80000005),
 *       STATUS_INVALID_PARAMETER (0xC000000D),
 *       STATUS_INVALID_DEVICE_REQUEST (0xC0000010),
 *       STATUS_BUFFER_TOO_SMALL (0xC0000023),
 *       STATUS_INSUFFICIENT_RESOURCES (0xC000009A).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit/32-bit parameters use uint8_t/uint32_t to avoid signext i8.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 splitter.sys constants (private.h) ---- */

#define ID_DATA_OUTPUT_PIN           0U
#define ID_DATA_INPUT_PIN            1U

#define POOLTAG_SPLITTER             0x544C5053U /* 'TLPS' / SPLT */
#define POOLTAG_ALLOCATORFRAMING     0x544C5053U /* 'TLPS' / SPLT */
#define POOLTAG_AUDIOPOSITION        0x544C5053U /* 'TLPS' / SPLT */

/* ---- Default AllocatorFraming constants (filter.c) ---- */

#define SPLITTER_DEFAULT_BUFFERS     8U
#define SPLITTER_FILE_ALIGNMENT      63U   /* 64-byte aligned */
#define SPLITTER_DEFAULT_FRAME_BYTES 7680U /* (192000/1000)*10*2*2 */

/* ---- KSSTATE enum values (ks.h) ---- */

#define KSSTATE_STOP                 0U
#define KSSTATE_ACQUIRE              1U
#define KSSTATE_PAUSE                2U
#define KSSTATE_RUN                  3U

/* ---- NTSTATUS values (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS                0x00000000U
#define STATUS_PENDING                0x00000103U
#define STATUS_BUFFER_OVERFLOW        0x80000005U
#define STATUS_INVALID_PARAMETER      0xC000000DU
#define STATUS_INVALID_DEVICE_REQUEST 0xC0000010U
#define STATUS_BUFFER_TOO_SMALL       0xC0000023U
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009AU

/* ---- Static limits ---- */

#define SPLITTER_MAX_SINKS           16U
#define SPLITTER_RING_CAPACITY_MAX   65536U /* 64 KiB */
#define SPLITTER_SCRATCH_BYTES       4096U
#define SPLITTER_SINK_SCRATCH_BYTES  (SPLITTER_MAX_SINKS * 1024U)
#define SPLITTER_UNINIT_OFFSET       0xFFFFFFFFU

/* ---- Internal state (all static, zero stack bloat) ---- */

typedef struct {
    uint32_t open;
    uint32_t state;         /* KSSTATE_* */
    uint32_t read_pos;      /* monotonic bytes consumed from ring */
    uint32_t write_offset;  /* KSAUDIO_POSITION[0].WriteOffset */
    uint32_t start_offset;  /* KSAUDIO_POSITION[1].WriteOffset (sentinel=0xFFFFFFFF) */
    uint32_t dropped_bytes; /* KSAUDIO_POSITION[1].PlayOffset */
    uint32_t overrun_count; /* count of slow-sink ring overruns */
} SplitterSinkPin;

static uint8_t g_ring[SPLITTER_RING_CAPACITY_MAX];
static uint8_t g_producer_scratch[SPLITTER_SCRATCH_BYTES];
static uint8_t g_sink_scratch[SPLITTER_SINK_SCRATCH_BYTES];

static uint32_t g_ring_capacity = 4096U;
static uint32_t g_producer_open = 0U;
static uint32_t g_producer_state = KSSTATE_STOP;
static uint32_t g_producer_pos = 0U;          /* monotonic write counter in ring */
static uint32_t g_input_write_offset = 0U;    /* input pin KSAUDIO_POSITION.WriteOffset */

static uint32_t g_format_locked = 0U;
static uint32_t g_sample_rate = 0U;
static uint32_t g_channels = 0U;
static uint32_t g_bits_per_sample = 0U;
static uint32_t g_block_align = 0U;
static uint32_t g_frame_bytes_10ms = 0U;

static uint32_t g_active_sink_mask = 0U;
static uint32_t g_open_sink_count = 0U;
static SplitterSinkPin g_sinks[SPLITTER_MAX_SINKS];

/* ---- Static byte helpers (no libc memcpy/memset) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = src[i];
    }
}

static void zero_sink_position(SplitterSinkPin *sink) {
    sink->write_offset = 0U;
    sink->start_offset = SPLITTER_UNINIT_OFFSET;
    sink->dropped_bytes = 0U;
    sink->overrun_count = 0U;
}

static uint32_t compute_block_align(uint32_t channels, uint32_t bits_per_sample) {
    if (channels == 0U || bits_per_sample == 0U || (bits_per_sample & 7U) != 0U) {
        return 0U;
    }
    return channels * (bits_per_sample >> 3U);
}

static uint32_t align_down(uint32_t bytes, uint32_t block_align) {
    if (block_align <= 1U) {
        return bytes;
    }
    return bytes - (bytes % block_align);
}

static uint32_t align_up(uint32_t bytes, uint32_t block_align) {
    uint32_t rem;
    if (block_align <= 1U) {
        return bytes;
    }
    rem = bytes % block_align;
    if (rem == 0U) {
        return bytes;
    }
    return bytes + (block_align - rem);
}

static uint32_t is_valid_state(uint32_t state) {
    return state <= KSSTATE_RUN;
}

static uint32_t is_valid_format(uint32_t sample_rate,
                                uint32_t channels,
                                uint32_t bits_per_sample) {
    if (sample_rate == 0U || channels == 0U || bits_per_sample == 0U) {
        return 0U;
    }
    if ((bits_per_sample & 7U) != 0U) {
        return 0U;
    }
    if (channels > 32U || bits_per_sample > 64U) {
        return 0U;
    }
    return 1U;
}

static uint32_t format_matches_locked(uint32_t sample_rate,
                                      uint32_t channels,
                                      uint32_t bits_per_sample) {
    return (g_format_locked != 0U &&
            g_sample_rate == sample_rate &&
            g_channels == channels &&
            g_bits_per_sample == bits_per_sample) ? 1U : 0U;
}

static void lock_format(uint32_t sample_rate,
                        uint32_t channels,
                        uint32_t bits_per_sample) {
    uint32_t ba = compute_block_align(channels, bits_per_sample);
    g_format_locked = 1U;
    g_sample_rate = sample_rate;
    g_channels = channels;
    g_bits_per_sample = bits_per_sample;
    g_block_align = ba;
    g_frame_bytes_10ms = (sample_rate / 100U) * ba;
}

static void maybe_unlock_format(void) {
    if (g_producer_open == 0U && g_open_sink_count == 0U) {
        g_format_locked = 0U;
        g_sample_rate = 0U;
        g_channels = 0U;
        g_bits_per_sample = 0U;
        g_block_align = 0U;
        g_frame_bytes_10ms = 0U;
    }
}

static void update_active_mask(uint32_t sink_id) {
    uint32_t bit = 1U << sink_id;
    if (g_sinks[sink_id].open != 0U && g_sinks[sink_id].state == KSSTATE_RUN) {
        g_active_sink_mask |= bit;
    } else {
        g_active_sink_mask &= ~bit;
    }
}

/* ---- Core constants / descriptor queries ---- */

WASM_EXPORT uint32_t splitter_get_pool_tag(void) {
    return POOLTAG_SPLITTER;
}

WASM_EXPORT uint32_t splitter_get_max_sinks(void) {
    return SPLITTER_MAX_SINKS;
}

WASM_EXPORT uint32_t splitter_get_max_ring_capacity(void) {
    return SPLITTER_RING_CAPACITY_MAX;
}

WASM_EXPORT uint32_t splitter_get_default_buffers(void) {
    return SPLITTER_DEFAULT_BUFFERS;
}

WASM_EXPORT uint32_t splitter_get_default_alignment(void) {
    return SPLITTER_FILE_ALIGNMENT;
}

WASM_EXPORT uint32_t splitter_get_default_allocator_frame_bytes(void) {
    return SPLITTER_DEFAULT_FRAME_BYTES;
}

WASM_EXPORT uint32_t splitter_calc_block_align(uint32_t channels,
                                               uint32_t bits_per_sample) {
    return compute_block_align(channels, bits_per_sample);
}

WASM_EXPORT uint32_t splitter_calc_10ms_frame_bytes(uint32_t sample_rate,
                                                    uint32_t channels,
                                                    uint32_t bits_per_sample) {
    uint32_t ba = compute_block_align(channels, bits_per_sample);
    if (sample_rate == 0U || ba == 0U) {
        return 0U;
    }
    return (sample_rate / 100U) * ba;
}

WASM_EXPORT uint32_t splitter_align_bytes(uint32_t bytes, uint32_t block_align) {
    return align_down(bytes, block_align);
}

/* ---- Linear memory buffer pointers for JS/WASM callers ---- */

WASM_EXPORT uint32_t splitter_get_ring_ptr(void) {
    return (uint32_t)(uintptr_t)g_ring;
}

WASM_EXPORT uint32_t splitter_get_producer_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_producer_scratch;
}

WASM_EXPORT uint32_t splitter_get_producer_scratch_size(void) {
    return SPLITTER_SCRATCH_BYTES;
}

WASM_EXPORT uint32_t splitter_get_sink_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_sink_scratch;
}

WASM_EXPORT uint32_t splitter_get_sink_scratch_size(void) {
    return SPLITTER_SINK_SCRATCH_BYTES;
}

/* ---- Reset and ring initialization ---- */

WASM_EXPORT void splitter_reset(void) {
    uint32_t i;
    zero_bytes(g_ring, SPLITTER_RING_CAPACITY_MAX);
    zero_bytes(g_producer_scratch, SPLITTER_SCRATCH_BYTES);
    zero_bytes(g_sink_scratch, SPLITTER_SINK_SCRATCH_BYTES);
    g_ring_capacity = 4096U;
    g_producer_open = 0U;
    g_producer_state = KSSTATE_STOP;
    g_producer_pos = 0U;
    g_input_write_offset = 0U;
    g_format_locked = 0U;
    g_sample_rate = 0U;
    g_channels = 0U;
    g_bits_per_sample = 0U;
    g_block_align = 0U;
    g_frame_bytes_10ms = 0U;
    g_active_sink_mask = 0U;
    g_open_sink_count = 0U;
    for (i = 0U; i < SPLITTER_MAX_SINKS; i++) {
        g_sinks[i].open = 0U;
        g_sinks[i].state = KSSTATE_STOP;
        g_sinks[i].read_pos = 0U;
        zero_sink_position(&g_sinks[i]);
    }
}

WASM_EXPORT uint32_t splitter_init_ring(uint32_t capacity_bytes) {
    uint32_t i;
    if (capacity_bytes == 0U || capacity_bytes > SPLITTER_RING_CAPACITY_MAX) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_block_align > 1U) {
        capacity_bytes = align_down(capacity_bytes, g_block_align);
        if (capacity_bytes == 0U) {
            return STATUS_INVALID_PARAMETER;
        }
    }
    zero_bytes(g_ring, capacity_bytes);
    g_ring_capacity = capacity_bytes;
    g_producer_pos = 0U;
    for (i = 0U; i < SPLITTER_MAX_SINKS; i++) {
        g_sinks[i].read_pos = 0U;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_get_ring_capacity(void) {
    return g_ring_capacity;
}

/* ---- Pin state, reference counts, and format lock (pins.c) ---- */

WASM_EXPORT uint32_t splitter_check_format(uint32_t sample_rate,
                                           uint32_t channels,
                                           uint32_t bits_per_sample) {
    if (is_valid_format(sample_rate, channels, bits_per_sample) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_format_locked != 0U &&
        format_matches_locked(sample_rate, channels, bits_per_sample) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_open_producer(uint32_t sample_rate,
                                            uint32_t channels,
                                            uint32_t bits_per_sample) {
    if (g_producer_open != 0U) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    if (is_valid_format(sample_rate, channels, bits_per_sample) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_format_locked != 0U) {
        if (format_matches_locked(sample_rate, channels, bits_per_sample) == 0U) {
            return STATUS_INVALID_PARAMETER;
        }
    } else {
        lock_format(sample_rate, channels, bits_per_sample);
    }
    g_producer_open = 1U;
    g_producer_state = KSSTATE_STOP;
    g_input_write_offset = 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_close_producer(void) {
    if (g_producer_open == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    g_producer_open = 0U;
    g_producer_state = KSSTATE_STOP;
    g_input_write_offset = 0U;
    maybe_unlock_format();
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_set_producer_state(uint32_t to_state) {
    if (g_producer_open == 0U || is_valid_state(to_state) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    g_producer_state = to_state;
    if (to_state == KSSTATE_STOP) {
        g_input_write_offset = 0U;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_get_producer_state(void) {
    return g_producer_state;
}

WASM_EXPORT uint32_t splitter_open_sink(uint32_t sink_id,
                                        uint32_t sample_rate,
                                        uint32_t channels,
                                        uint32_t bits_per_sample) {
    if (sink_id >= SPLITTER_MAX_SINKS) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_sinks[sink_id].open != 0U) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    if (is_valid_format(sample_rate, channels, bits_per_sample) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (g_format_locked != 0U) {
        if (format_matches_locked(sample_rate, channels, bits_per_sample) == 0U) {
            return STATUS_INVALID_PARAMETER;
        }
    } else {
        lock_format(sample_rate, channels, bits_per_sample);
    }
    g_sinks[sink_id].open = 1U;
    g_sinks[sink_id].state = KSSTATE_STOP;
    g_sinks[sink_id].read_pos = g_producer_pos;
    zero_sink_position(&g_sinks[sink_id]);
    g_open_sink_count++;
    update_active_mask(sink_id);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_close_sink(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    g_sinks[sink_id].open = 0U;
    g_sinks[sink_id].state = KSSTATE_STOP;
    g_sinks[sink_id].read_pos = g_producer_pos;
    zero_sink_position(&g_sinks[sink_id]);
    if (g_open_sink_count > 0U) {
        g_open_sink_count--;
    }
    update_active_mask(sink_id);
    maybe_unlock_format();
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_set_sink_state(uint32_t sink_id, uint32_t to_state) {
    uint32_t from_state;
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (is_valid_state(to_state) == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    from_state = g_sinks[sink_id].state;
    g_sinks[sink_id].state = to_state;
    if (to_state == KSSTATE_STOP) {
        zero_sink_position(&g_sinks[sink_id]);
        g_sinks[sink_id].read_pos = g_producer_pos;
    } else if (to_state == KSSTATE_RUN && from_state != KSSTATE_RUN) {
        g_sinks[sink_id].read_pos = g_producer_pos;
    }
    update_active_mask(sink_id);
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_reset_sink(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    zero_sink_position(&g_sinks[sink_id]);
    g_sinks[sink_id].read_pos = g_producer_pos;
    return STATUS_SUCCESS;
}

WASM_EXPORT uint32_t splitter_get_sink_state(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return KSSTATE_STOP;
    }
    return g_sinks[sink_id].state;
}

WASM_EXPORT uint32_t splitter_get_active_sink_mask(void) {
    return g_active_sink_mask;
}

WASM_EXPORT uint32_t splitter_get_open_pin_count(void) {
    return g_producer_open + g_open_sink_count;
}

WASM_EXPORT uint32_t splitter_get_format_locked(void) {
    return g_format_locked;
}

WASM_EXPORT uint32_t splitter_get_block_align(void) {
    return g_block_align;
}

WASM_EXPORT uint32_t splitter_get_frame_bytes_10ms(void) {
    return g_frame_bytes_10ms;
}

/* ---- IntersectHandler buffer size validation (filter.c) ---- */

WASM_EXPORT uint32_t splitter_intersect_size_check(uint32_t required_size,
                                                   uint32_t buffer_size) {
    if (buffer_size == 0U) {
        return STATUS_BUFFER_OVERFLOW;
    }
    if (buffer_size < required_size) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    return STATUS_SUCCESS;
}

/* ---- Multi-sink ring tracker & wrap-around push/pull ---- */

static uint32_t ring_write_internal(const uint8_t *src, uint32_t byte_count) {
    uint32_t aligned;
    uint32_t i;
    uint32_t head;
    uint32_t first;
    uint32_t second;
    uint32_t any_running = 0U;

    if (byte_count == 0U) {
        return STATUS_PENDING;
    }

    aligned = align_down(byte_count, g_block_align);
    if (aligned == 0U) {
        return STATUS_PENDING;
    }

    /* Advance overrun sinks before overwriting ring data. */
    for (i = 0U; i < SPLITTER_MAX_SINKS; i++) {
        SplitterSinkPin *s = &g_sinks[i];
        if (s->open == 0U) {
            continue;
        }
        if (s->start_offset == SPLITTER_UNINIT_OFFSET) {
            s->start_offset = g_input_write_offset;
        }
        if (s->state == KSSTATE_RUN) {
            uint32_t unread = g_producer_pos - s->read_pos;
            any_running = 1U;
            if (aligned >= g_ring_capacity) {
                uint32_t drop = (unread + aligned) - g_ring_capacity;
                drop = align_up(drop, g_block_align);
                if (drop > unread + aligned) {
                    drop = unread + aligned;
                }
                s->read_pos += drop;
                s->dropped_bytes += drop;
                s->overrun_count++;
            } else if (unread + aligned > g_ring_capacity) {
                uint32_t drop = (unread + aligned) - g_ring_capacity;
                drop = align_up(drop, g_block_align);
                if (drop > unread) {
                    drop = unread;
                }
                s->read_pos += drop;
                s->dropped_bytes += drop;
                s->overrun_count++;
            }
        } else {
            /* Match FilterProcess() in filter.c: track dropped bytes when not RUN. */
            s->dropped_bytes += aligned;
            s->read_pos = g_producer_pos + aligned;
        }
    }

    if (any_running != 0U) {
        uint32_t copy_len = aligned;
        uint32_t src_off = 0U;
        if (copy_len > g_ring_capacity) {
            src_off = copy_len - g_ring_capacity;
            copy_len = g_ring_capacity;
        }
        head = (g_producer_pos + src_off) % g_ring_capacity;
        first = g_ring_capacity - head;
        if (first > copy_len) {
            first = copy_len;
        }
        second = copy_len - first;
        copy_bytes(g_ring + head, src + src_off, first);
        if (second > 0U) {
            copy_bytes(g_ring, src + src_off + first, second);
        }
    }

    /* Always advance input offset to avoid adding capture latency (filter.c). */
    g_producer_pos += aligned;
    g_input_write_offset += aligned;

    return any_running != 0U ? STATUS_SUCCESS : STATUS_PENDING;
}

WASM_EXPORT uint32_t splitter_ring_push_from_scratch(uint32_t src_offset,
                                                     uint32_t byte_count) {
    if (src_offset >= SPLITTER_SCRATCH_BYTES) {
        return STATUS_INVALID_PARAMETER;
    }
    if (byte_count > SPLITTER_SCRATCH_BYTES - src_offset) {
        return STATUS_INVALID_PARAMETER;
    }
    return ring_write_internal(g_producer_scratch + src_offset, byte_count);
}

WASM_EXPORT uint32_t splitter_ring_push_bytes(uint32_t byte_count) {
    uint32_t aligned;
    uint32_t i;
    uint32_t any_running = 0U;

    if (byte_count == 0U) {
        return STATUS_PENDING;
    }
    aligned = align_down(byte_count, g_block_align);
    if (aligned == 0U) {
        return STATUS_PENDING;
    }

    for (i = 0U; i < SPLITTER_MAX_SINKS; i++) {
        SplitterSinkPin *s = &g_sinks[i];
        if (s->open == 0U) {
            continue;
        }
        if (s->start_offset == SPLITTER_UNINIT_OFFSET) {
            s->start_offset = g_input_write_offset;
        }
        if (s->state == KSSTATE_RUN) {
            uint32_t unread = g_producer_pos - s->read_pos;
            any_running = 1U;
            if (unread + aligned > g_ring_capacity) {
                uint32_t drop = (unread + aligned) - g_ring_capacity;
                drop = align_up(drop, g_block_align);
                if (drop > unread) {
                    drop = unread;
                }
                s->read_pos += drop;
                s->dropped_bytes += drop;
                s->overrun_count++;
            }
        } else {
            s->dropped_bytes += aligned;
            s->read_pos = g_producer_pos + aligned;
        }
    }

    g_producer_pos += aligned;
    g_input_write_offset += aligned;
    return any_running != 0U ? STATUS_SUCCESS : STATUS_PENDING;
}

WASM_EXPORT uint32_t splitter_sink_read_to_scratch(uint32_t sink_id,
                                                   uint32_t dst_offset,
                                                   uint32_t max_bytes) {
    SplitterSinkPin *s;
    uint32_t avail;
    uint32_t to_read;
    uint32_t tail;
    uint32_t first;
    uint32_t second;

    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    if (dst_offset >= SPLITTER_SINK_SCRATCH_BYTES) {
        return 0U;
    }
    if (max_bytes > SPLITTER_SINK_SCRATCH_BYTES - dst_offset) {
        max_bytes = SPLITTER_SINK_SCRATCH_BYTES - dst_offset;
    }

    s = &g_sinks[sink_id];
    avail = g_producer_pos - s->read_pos;
    if (avail > g_ring_capacity) {
        avail = g_ring_capacity;
    }
    to_read = avail < max_bytes ? avail : max_bytes;
    to_read = align_down(to_read, g_block_align);
    if (to_read == 0U) {
        return 0U;
    }

    tail = s->read_pos % g_ring_capacity;
    first = g_ring_capacity - tail;
    if (first > to_read) {
        first = to_read;
    }
    second = to_read - first;

    copy_bytes(g_sink_scratch + dst_offset, g_ring + tail, first);
    if (second > 0U) {
        copy_bytes(g_sink_scratch + dst_offset + first, g_ring, second);
    }

    s->read_pos += to_read;
    s->write_offset += to_read;
    return to_read;
}

WASM_EXPORT uint32_t splitter_sink_available_bytes(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    return g_producer_pos - g_sinks[sink_id].read_pos;
}

WASM_EXPORT uint32_t splitter_ring_min_unread(void) {
    uint32_t i;
    uint32_t found = 0U;
    uint32_t min_val = 0U;

    for (i = 0U; i < SPLITTER_MAX_SINKS; i++) {
        if (g_sinks[i].open != 0U && g_sinks[i].state == KSSTATE_RUN) {
            uint32_t unread = g_producer_pos - g_sinks[i].read_pos;
            if (found == 0U || unread < min_val) {
                min_val = unread;
                found = 1U;
            }
        }
    }
    return found != 0U ? min_val : 0U;
}

WASM_EXPORT uint32_t splitter_ring_max_unread(void) {
    uint32_t i;
    uint32_t max_val = 0U;

    for (i = 0U; i < SPLITTER_MAX_SINKS; i++) {
        if (g_sinks[i].open != 0U && g_sinks[i].state == KSSTATE_RUN) {
            uint32_t unread = g_producer_pos - g_sinks[i].read_pos;
            if (unread > max_val) {
                max_val = unread;
            }
        }
    }
    return max_val;
}

WASM_EXPORT uint32_t splitter_get_producer_head(void) {
    return g_producer_pos % g_ring_capacity;
}

WASM_EXPORT uint32_t splitter_get_sink_head(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    return g_sinks[sink_id].read_pos % g_ring_capacity;
}

WASM_EXPORT uint32_t splitter_get_input_write_offset(void) {
    return g_input_write_offset;
}

WASM_EXPORT uint32_t splitter_get_sink_write_offset(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    return g_sinks[sink_id].write_offset;
}

WASM_EXPORT uint32_t splitter_get_sink_start_offset(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return SPLITTER_UNINIT_OFFSET;
    }
    return g_sinks[sink_id].start_offset;
}

WASM_EXPORT uint32_t splitter_get_sink_dropped_bytes(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    return g_sinks[sink_id].dropped_bytes;
}

WASM_EXPORT uint32_t splitter_get_sink_overruns(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    return g_sinks[sink_id].overrun_count;
}

/* ---- Block-aligned frame buffer split/copy helper ---- */

WASM_EXPORT uint32_t splitter_fanout_copy_aligned(uint32_t src_offset,
                                                  uint32_t byte_count,
                                                  uint32_t sink_stride,
                                                  uint32_t block_align) {
    uint32_t aligned;
    uint32_t i;
    uint32_t total_copied = 0U;
    uint32_t effective_align;

    if (src_offset >= SPLITTER_SCRATCH_BYTES || sink_stride == 0U) {
        return 0U;
    }
    if (byte_count > SPLITTER_SCRATCH_BYTES - src_offset) {
        byte_count = SPLITTER_SCRATCH_BYTES - src_offset;
    }

    effective_align = block_align != 0U ? block_align : g_block_align;
    aligned = align_down(byte_count, effective_align);
    if (aligned == 0U) {
        return 0U;
    }
    if (aligned > sink_stride) {
        aligned = align_down(sink_stride, effective_align);
    }
    if (aligned == 0U) {
        return 0U;
    }

    for (i = 0U; i < SPLITTER_MAX_SINKS; i++) {
        SplitterSinkPin *s = &g_sinks[i];
        uint32_t dst_off;
        if (s->open == 0U) {
            continue;
        }
        if (s->start_offset == SPLITTER_UNINIT_OFFSET) {
            s->start_offset = g_input_write_offset;
        }
        if (s->state != KSSTATE_RUN) {
            s->dropped_bytes += aligned;
            continue;
        }
        if (i >= SPLITTER_SINK_SCRATCH_BYTES / sink_stride) {
            continue;
        }
        dst_off = i * sink_stride;
        if (dst_off + aligned > SPLITTER_SINK_SCRATCH_BYTES) {
            continue;
        }
        copy_bytes(g_sink_scratch + dst_off, g_producer_scratch + src_offset, aligned);
        s->write_offset += aligned;
        total_copied += aligned;
    }

    g_input_write_offset += aligned;
    return total_copied;
}

/* ---- Audio sink latency / jitter drift & position calculator ---- */

WASM_EXPORT uint32_t splitter_sink_lag_bytes(uint32_t sink_id) {
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    return g_producer_pos - g_sinks[sink_id].read_pos;
}

WASM_EXPORT uint32_t splitter_sink_lag_frames(uint32_t sink_id) {
    uint32_t lag;
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    lag = g_producer_pos - g_sinks[sink_id].read_pos;
    if (g_block_align == 0U) {
        return lag;
    }
    return lag / g_block_align;
}

WASM_EXPORT int32_t splitter_sink_jitter_drift_bytes(uint32_t sink_id,
                                                     uint32_t target_lag_bytes) {
    uint32_t lag;
    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0;
    }
    lag = g_producer_pos - g_sinks[sink_id].read_pos;
    return (int32_t)lag - (int32_t)target_lag_bytes;
}

WASM_EXPORT uint32_t splitter_sink_adjusted_play_offset(uint32_t sink_id,
                                                        uint32_t hw_play_offset,
                                                        uint32_t output_buffer_bytes) {
    /* Ports PropertyAudioPosition() from drivers/wdm/audio/filters/splitter/pins.c */
    SplitterSinkPin *s;
    uint32_t play_offset;
    uint32_t max_offset;

    if (sink_id >= SPLITTER_MAX_SINKS || g_sinks[sink_id].open == 0U) {
        return 0U;
    }
    s = &g_sinks[sink_id];
    play_offset = hw_play_offset;

    if (s->start_offset != SPLITTER_UNINIT_OFFSET) {
        play_offset = (play_offset > s->start_offset) ? (play_offset - s->start_offset) : 0U;
    }
    play_offset = (play_offset > s->dropped_bytes) ? (play_offset - s->dropped_bytes) : 0U;

    max_offset = s->write_offset + output_buffer_bytes;
    if (play_offset > max_offset) {
        play_offset = max_offset;
    }
    return play_offset;
}
