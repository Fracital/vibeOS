/*
 * NT 5.1 (Windows XP SP1) Port Class Audio Driver (portcls.sys /
 * drivers/wdm/audio/backpln/portcls) core WaveCyclic DMA ring position
 * tracker, KSSTATE transition validator, silence-fill recovery helper,
 * subdevice registry slot table, notification interval / frame alignment
 * calculator, and 16.16 fixed-point dB volume clamping/stepping helpers
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - drivers/wdm/audio/backpln/portcls/ports/wavecyc/private.h:
 *       WAVECYC_NOTIFICATION_FREQUENCY (10),
 *       SETFORMAT_TIMEOUT_THRESHOLD (15), LASTDPC_TIMEOUT_THRESHOLD (2),
 *       LASTDMA_MOVE_THRESHOLD (2), RECOVERY_ATTEMPT_LIMIT (10),
 *       PORT_EVENTTYPE (PositionEvent, EndOfStreamEvent).
 *   - drivers/wdm/audio/backpln/portcls/ports/wavecyc/pin.cpp:
 *       CPortPinWaveCyclic::Init() line 523:
 *         m_Stream->SetNotificationFreq(WAVECYC_NOTIFICATION_FREQUENCY,
 *                                       &m_FrameSize);
 *       CPortPinWaveCyclic::SetDeviceState() lines 1400-1445:
 *         KSSTATE_STOP resets m_ulDmaCopy, m_ulDmaComplete,
 *         m_ulDmaWindowSize, m_ullPlayPosition, m_ullPosition;
 *         KSSTATE_PAUSE from non-RUN silences the DMA buffer.
 *       CPortPinWaveCyclic::PowerNotify() lines 2549-2625:
 *         Intermediate step transitions STOP <-> ACQUIRE <-> PAUSE <-> RUN.
 *       CPortPinWaveCyclic::RequestService() lines 2790-2890, 3040-3065:
 *         Circular DMA starvation detection, starvation byte accounting,
 *         and silence recovery length (m_ulMinBytesReadyToTransfer * 5 / 4)
 *         wrapping cleanly at ulDmaBufferSize.
 *   - drivers/wdm/audio/backpln/portcls/main/porttbl.cpp:
 *       PortDriverTable[] containing PortDriverWaveCyclic,
 *       PortDriverWavePci, PortDriverTopology, PortDriverMidi,
 *       PortDriverDMus.
 *   - drivers/wdm/audio/backpln/portcls/main/portcls.cpp:
 *       PcRegisterSubdevice() and SubdeviceIndex() subdevice table.
 *   - drivers/wdm/audio/backpln/portcls/main/property.cpp:
 *       PinInstances tracking (FilterNecessary, FilterPossible,
 *       GlobalCurrent, GlobalPossible) and KSPROPERTY_AUDIO_VOLUMELEVEL
 *       topology properties.
 *   - drivers/wdm/audio/backpln/portcls/main/dma.cpp:
 *       CDmaChannel buffer size tracking (m_AllocatedBufferSize,
 *       m_UsedBufferSize).
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t/uint32_t to avoid signext i8.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 status codes ---- */
#define STATUS_SUCCESS                0x00000000U
#define STATUS_INVALID_PARAMETER      0xC000000DU
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009AU
#define STATUS_NOT_FOUND              0xC0000225U
#define STATUS_DUPLICATE_OBJECTID     0xC000022AU
#define STATUS_INVALID_DEVICE_STATE   0xC0000184U

/* ---- NT 5.1 WaveCyclic constants (ports/wavecyc/private.h) ---- */
#define WAVECYC_NOTIFICATION_FREQUENCY 10U
#define SETFORMAT_TIMEOUT_THRESHOLD    15U
#define LASTDPC_TIMEOUT_THRESHOLD      2U
#define LASTDMA_MOVE_THRESHOLD         2U
#define RECOVERY_ATTEMPT_LIMIT         10U

/* ---- KSSTATE enum values (WDM Kernel Streaming) ---- */
#define KSSTATE_STOP    0U
#define KSSTATE_ACQUIRE 1U
#define KSSTATE_PAUSE   2U
#define KSSTATE_RUN     3U
#define KSSTATE_INVALID 0xFFFFFFFFU

/* ---- Port driver types (main/porttbl.cpp) ---- */
#define PORT_TYPE_UNKNOWN    0U
#define PORT_TYPE_WAVECYCLIC 1U
#define PORT_TYPE_WAVEPCI    2U
#define PORT_TYPE_TOPOLOGY   3U
#define PORT_TYPE_MIDI       4U
#define PORT_TYPE_DMUS       5U

/* ---- Subdevice table limits ---- */
#define PORTCLS_MAX_SUBDEVICES 32U
#define PORTCLS_INVALID_SLOT   0xFFFFFFFFU

/* ---- Internal static DMA scratch buffer (16 KiB, keeps stack small) ---- */
#define PORTCLS_SCRATCH_BYTES 16384U

static uint8_t g_scratch_buf[PORTCLS_SCRATCH_BYTES];

/* ---- WaveCyclic circular DMA ring tracker state ---- */
typedef struct {
    uint32_t buffer_size;
    uint32_t play_pos;          /* m_ulDmaComplete */
    uint32_t write_pos;         /* m_ulDmaCopy */
    uint32_t window_size;       /* m_ulDmaWindowSize (bytes queued) */
    uint32_t notify_freq_ms;    /* notification interval in ms */
    uint32_t notify_step_bytes; /* aligned notification tick size */
    uint32_t notify_accum;      /* bytes played since last tick */
    uint32_t notify_ticks;      /* total notification ticks crossed */
    uint32_t min_bytes_ready;   /* m_ulMinBytesReadyToTransfer */
    uint32_t block_align;
    uint32_t bits_per_sample;
    uint32_t starvation_count;  /* m_ullStarvationCount (low 32) */
    uint32_t starvation_bytes;  /* m_ullStarvationBytes (low 32) */
    uint32_t total_played_lo;
    uint32_t total_played_hi;
    uint32_t total_written_lo;
    uint32_t total_written_hi;
    uint32_t state;             /* KSSTATE_* */
} portcls_dma_state_t;

static portcls_dma_state_t g_dma;

/* ---- Subdevice registry slot entry (main/portcls.cpp, porttbl.cpp) ---- */
typedef struct {
    uint32_t in_use;
    uint32_t name_hash;
    uint32_t port_type;
    uint32_t active_pins;
    uint32_t max_pins;
} portcls_subdev_entry_t;

static portcls_subdev_entry_t g_subdevs[PORTCLS_MAX_SUBDEVICES];

/* ---- Static helpers (no libc memcpy/memset, no __multi3) ---- */

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0U; i < count; i++) {
        dst[i] = 0U;
    }
}

static void fill_bytes(uint8_t *dst, uint8_t val, uint32_t count) {
    uint32_t i;
    for (i = 0U; i < count; i++) {
        dst[i] = val;
    }
}

static void add_u64_pair(uint32_t *lo, uint32_t *hi, uint32_t add) {
    uint32_t prev = *lo;
    *lo = prev + add;
    if (*lo < prev) {
        *hi = *hi + 1U;
    }
}

static uint32_t ring_distance(uint32_t from_pos, uint32_t to_pos, uint32_t buf_size) {
    if (buf_size == 0U) {
        return 0U;
    }
    uint32_t f = from_pos % buf_size;
    uint32_t t = to_pos % buf_size;
    if (t >= f) {
        return t - f;
    }
    return (buf_size - f) + t;
}

static uint32_t align_down_u32(uint32_t value, uint32_t align) {
    if (align <= 1U) {
        return value;
    }
    return value - (value % align);
}

static uint32_t align_up_u32(uint32_t value, uint32_t align) {
    if (align <= 1U) {
        return value;
    }
    uint32_t rem = value % align;
    if (rem == 0U) {
        return value;
    }
    uint32_t add = align - rem;
    if (value > (0xFFFFFFFFU - add)) {
        return value - rem;
    }
    return value + add;
}

static uint32_t calc_notify_bytes_internal(
    uint32_t sample_rate,
    uint32_t block_align,
    uint32_t interval_ms
) {
    if (sample_rate == 0U || block_align == 0U || interval_ms == 0U) {
        return 0U;
    }
    uint32_t sec = interval_ms / 1000U;
    uint32_t ms = interval_ms % 1000U;
    /* Split rate to keep 32-bit multiplication overflow-free without __multi3. */
    uint32_t whole_frames = sec * sample_rate;
    uint32_t rate_k = sample_rate / 1000U;
    uint32_t rate_r = sample_rate % 1000U;
    uint32_t frac_frames = (rate_k * ms) + ((rate_r * ms) / 1000U);
    uint32_t frames = whole_frames + frac_frames;
    if (frames < whole_frames) {
        frames = 0xFFFFFFFFU;
    }
    if (frames == 0U) {
        return block_align;
    }
    uint32_t max_frames = 0xFFFFFFFFU / block_align;
    if (frames > max_frames) {
        frames = max_frames;
    }
    return frames * block_align;
}

/* ---- Exported scratch buffer accessors ---- */

WASM_EXPORT
uint32_t portcls_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch_buf[0];
}

WASM_EXPORT
uint32_t portcls_get_scratch_size(void) {
    return PORTCLS_SCRATCH_BYTES;
}

/* ---- Exported audio notification interval / alignment calculators ---- */

WASM_EXPORT
uint32_t portcls_align_down(uint32_t offset, uint32_t block_align) {
    return align_down_u32(offset, block_align);
}

WASM_EXPORT
uint32_t portcls_align_up(uint32_t offset, uint32_t block_align) {
    return align_up_u32(offset, block_align);
}

WASM_EXPORT
uint32_t portcls_calc_notify_bytes(
    uint32_t sample_rate,
    uint32_t block_align,
    uint32_t interval_ms
) {
    return calc_notify_bytes_internal(sample_rate, block_align, interval_ms);
}

/* ---- Exported WaveCyclic DMA ring tracker ---- */

WASM_EXPORT
uint32_t portcls_dma_init(
    uint32_t buffer_size,
    uint32_t block_align,
    uint32_t bits_per_sample,
    uint32_t notify_freq_ms
) {
    if (buffer_size == 0U || block_align == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (bits_per_sample != 8U && bits_per_sample != 16U &&
        bits_per_sample != 24U && bits_per_sample != 32U) {
        return STATUS_INVALID_PARAMETER;
    }
    uint32_t aligned_size = align_down_u32(buffer_size, block_align);
    if (aligned_size == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (notify_freq_ms == 0U) {
        notify_freq_ms = WAVECYC_NOTIFICATION_FREQUENCY;
    }

    zero_bytes((uint8_t *)&g_dma, (uint32_t)sizeof(g_dma));
    g_dma.buffer_size = aligned_size;
    g_dma.block_align = block_align;
    g_dma.bits_per_sample = bits_per_sample;
    g_dma.notify_freq_ms = notify_freq_ms;

    /* Default notify step: align buffer_size / max(1, 1000 / notify_freq_ms) or 1/4 buffer. */
    uint32_t periods = 1000U / notify_freq_ms;
    if (periods == 0U) {
        periods = 1U;
    }
    uint32_t step = align_down_u32(aligned_size / periods, block_align);
    if (step == 0U) {
        step = block_align;
    }
    g_dma.notify_step_bytes = step;
    g_dma.min_bytes_ready = step;
    g_dma.state = KSSTATE_STOP;
    return STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t portcls_dma_set_notify_step(uint32_t step_bytes) {
    if (g_dma.buffer_size == 0U || step_bytes == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    uint32_t aligned = align_down_u32(step_bytes, g_dma.block_align);
    if (aligned == 0U) {
        aligned = g_dma.block_align;
    }
    if (aligned > g_dma.buffer_size) {
        aligned = g_dma.buffer_size;
    }
    g_dma.notify_step_bytes = aligned;
    g_dma.min_bytes_ready = aligned;
    return STATUS_SUCCESS;
}

WASM_EXPORT
void portcls_dma_reset(void) {
    g_dma.play_pos = 0U;
    g_dma.write_pos = 0U;
    g_dma.window_size = 0U;
    g_dma.notify_accum = 0U;
    g_dma.notify_ticks = 0U;
    g_dma.starvation_count = 0U;
    g_dma.starvation_bytes = 0U;
    g_dma.total_played_lo = 0U;
    g_dma.total_played_hi = 0U;
    g_dma.total_written_lo = 0U;
    g_dma.total_written_hi = 0U;
}

WASM_EXPORT
uint32_t portcls_dma_set_positions(uint32_t play_pos, uint32_t write_pos) {
    if (g_dma.buffer_size == 0U) {
        return STATUS_INVALID_DEVICE_STATE;
    }
    g_dma.play_pos = play_pos % g_dma.buffer_size;
    g_dma.write_pos = write_pos % g_dma.buffer_size;
    g_dma.window_size = ring_distance(g_dma.play_pos, g_dma.write_pos, g_dma.buffer_size);
    return STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t portcls_dma_get_buffer_size(void) {
    return g_dma.buffer_size;
}

WASM_EXPORT
uint32_t portcls_dma_get_play_pos(void) {
    return g_dma.play_pos;
}

WASM_EXPORT
uint32_t portcls_dma_get_write_pos(void) {
    return g_dma.write_pos;
}

WASM_EXPORT
uint32_t portcls_dma_get_window_size(void) {
    return g_dma.window_size;
}

WASM_EXPORT
uint32_t portcls_dma_get_notify_step(void) {
    return g_dma.notify_step_bytes;
}

WASM_EXPORT
uint32_t portcls_dma_bytes_queued(void) {
    return g_dma.window_size;
}

WASM_EXPORT
uint32_t portcls_dma_bytes_free(void) {
    if (g_dma.window_size >= g_dma.buffer_size) {
        return 0U;
    }
    return g_dma.buffer_size - g_dma.window_size;
}

WASM_EXPORT
uint32_t portcls_dma_unread_distance(
    uint32_t from_pos,
    uint32_t to_pos,
    uint32_t buffer_size
) {
    return ring_distance(from_pos, to_pos, buffer_size);
}

WASM_EXPORT
uint32_t portcls_dma_advance_write(uint32_t bytes) {
    if (g_dma.buffer_size == 0U || bytes == 0U) {
        return 0U;
    }
    uint32_t free_bytes = portcls_dma_bytes_free();
    uint32_t to_write = bytes;
    if (to_write > free_bytes) {
        to_write = free_bytes;
    }
    g_dma.write_pos = (g_dma.write_pos + to_write) % g_dma.buffer_size;
    g_dma.window_size += to_write;
    add_u64_pair(&g_dma.total_written_lo, &g_dma.total_written_hi, to_write);
    return to_write;
}

/*
 * Advance hardware play position to new_play_pos.
 * Uses the exact starvation check from CPortPinWaveCyclic::RequestService
 * (ports/wavecyc/pin.cpp lines 2822-2865).
 * Returns packed value: bit 0 = starved flag, bits 1..31 = notification ticks
 * crossed during this advance.
 */
WASM_EXPORT
uint32_t portcls_dma_advance_play(uint32_t new_play_pos) {
    if (g_dma.buffer_size == 0U) {
        return 0U;
    }
    uint32_t sz = g_dma.buffer_size;
    uint32_t cur = g_dma.play_pos;
    uint32_t wr = g_dma.write_pos;
    uint32_t np = new_play_pos % sz;
    uint32_t starved = 0U;

    /* Starvation check matching pin.cpp lines 2822-2836. */
    if ((cur < wr && (np < cur || wr < np)) ||
        (wr < cur && wr < np && np < cur) ||
        (g_dma.window_size == 0U && np != wr)) {
        starved = 1U;
        uint32_t starv_bytes = ring_distance(wr, np, sz);
        g_dma.starvation_count += 1U;
        g_dma.starvation_bytes += starv_bytes;
        /* Match pin.cpp recovery: move write_pos to hardware play position. */
        g_dma.write_pos = np;
        if (g_dma.window_size > sz) {
            g_dma.window_size = sz;
        }
        g_dma.play_pos = (np + sz - g_dma.window_size) % sz;
    } else {
        uint32_t consumed = ring_distance(cur, np, sz);
        if (consumed > g_dma.window_size) {
            consumed = g_dma.window_size;
        }
        g_dma.play_pos = np;
        g_dma.window_size -= consumed;
        add_u64_pair(&g_dma.total_played_lo, &g_dma.total_played_hi, consumed);

        uint32_t ticks = 0U;
        if (g_dma.notify_step_bytes > 0U) {
            g_dma.notify_accum += consumed;
            ticks = g_dma.notify_accum / g_dma.notify_step_bytes;
            g_dma.notify_accum = g_dma.notify_accum % g_dma.notify_step_bytes;
            g_dma.notify_ticks += ticks;
        }
        if (ticks > 0x7FFFFFFFU) {
            ticks = 0x7FFFFFFFU;
        }
        return (ticks << 1U) | starved;
    }

    /* Even on starvation, count notification ticks for the raw cursor jump. */
    uint32_t raw_advance = ring_distance(cur, np, sz);
    add_u64_pair(&g_dma.total_played_lo, &g_dma.total_played_hi, raw_advance);
    uint32_t ticks = 0U;
    if (g_dma.notify_step_bytes > 0U) {
        g_dma.notify_accum += raw_advance;
        ticks = g_dma.notify_accum / g_dma.notify_step_bytes;
        g_dma.notify_accum = g_dma.notify_accum % g_dma.notify_step_bytes;
        g_dma.notify_ticks += ticks;
    }
    if (ticks > 0x7FFFFFFFU) {
        ticks = 0x7FFFFFFFU;
    }
    return (ticks << 1U) | starved;
}

/* Match pin.cpp line 3050: ulBytesToSilence = m_ulMinBytesReadyToTransfer * 5 / 4. */
WASM_EXPORT
uint32_t portcls_dma_silence_recovery_bytes(void) {
    if (g_dma.buffer_size == 0U) {
        return 0U;
    }
    uint32_t min_b = g_dma.min_bytes_ready;
    uint32_t sil = (min_b / 4U) * 5U + ((min_b % 4U) * 5U) / 4U;
    if (sil > g_dma.buffer_size) {
        sil = g_dma.buffer_size;
    }
    return sil;
}

WASM_EXPORT
uint32_t portcls_dma_get_starvation_count(void) {
    return g_dma.starvation_count;
}

WASM_EXPORT
uint32_t portcls_dma_get_starvation_bytes(void) {
    return g_dma.starvation_bytes;
}

WASM_EXPORT
uint32_t portcls_dma_get_notify_ticks(void) {
    return g_dma.notify_ticks;
}

WASM_EXPORT
uint32_t portcls_dma_get_total_played_lo(void) {
    return g_dma.total_played_lo;
}

WASM_EXPORT
uint32_t portcls_dma_get_total_played_hi(void) {
    return g_dma.total_played_hi;
}

WASM_EXPORT
uint32_t portcls_dma_get_total_written_lo(void) {
    return g_dma.total_written_lo;
}

WASM_EXPORT
uint32_t portcls_dma_get_total_written_hi(void) {
    return g_dma.total_written_hi;
}

/* ---- Exported KSSTATE validator and silence-fill helpers ---- */

WASM_EXPORT
uint32_t portcls_ksstate_is_valid(uint32_t state) {
    return (state <= KSSTATE_RUN) ? 1U : 0U;
}

/*
 * Single-step KSSTATE transition matching CPortPinWaveCyclic::PowerNotify
 * (ports/wavecyc/pin.cpp lines 2549-2625).
 * STOP(0) <-> ACQUIRE(1) <-> PAUSE(2) <-> RUN(3).
 */
WASM_EXPORT
uint32_t portcls_ksstate_next_step(uint32_t current, uint32_t target) {
    if (current > KSSTATE_RUN || target > KSSTATE_RUN) {
        return KSSTATE_INVALID;
    }
    if (current < target) {
        return current + 1U;
    }
    if (current > target) {
        return current - 1U;
    }
    return current;
}

WASM_EXPORT
uint32_t portcls_ksstate_step_count(uint32_t current, uint32_t target) {
    if (current > KSSTATE_RUN || target > KSSTATE_RUN) {
        return KSSTATE_INVALID;
    }
    if (target >= current) {
        return target - current;
    }
    return current - target;
}

/* Match pin.cpp line 1415: KSSTATE_PAUSE from non-RUN silences buffer. */
WASM_EXPORT
uint32_t portcls_ksstate_requires_silence(uint32_t old_state, uint32_t new_state) {
    if (old_state > KSSTATE_RUN || new_state > KSSTATE_RUN) {
        return 0U;
    }
    return (new_state == KSSTATE_PAUSE && old_state != KSSTATE_RUN) ? 1U : 0U;
}

/* Match pin.cpp line 1401: KSSTATE_STOP from non-STOP resets DMA positions. */
WASM_EXPORT
uint32_t portcls_ksstate_requires_reset(uint32_t old_state, uint32_t new_state) {
    if (old_state > KSSTATE_RUN || new_state > KSSTATE_RUN) {
        return 0U;
    }
    return (new_state == KSSTATE_STOP && old_state != KSSTATE_STOP) ? 1U : 0U;
}

WASM_EXPORT
uint32_t portcls_dma_set_state(uint32_t target_state) {
    if (target_state > KSSTATE_RUN) {
        return STATUS_INVALID_PARAMETER;
    }
    uint32_t cur = g_dma.state;
    while (cur != target_state) {
        uint32_t next = portcls_ksstate_next_step(cur, target_state);
        if (portcls_ksstate_requires_reset(cur, next)) {
            g_dma.play_pos = 0U;
            g_dma.write_pos = 0U;
            g_dma.window_size = 0U;
            g_dma.notify_accum = 0U;
        }
        cur = next;
    }
    g_dma.state = cur;
    return STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t portcls_dma_get_state(void) {
    return g_dma.state;
}

/* 0x80 for 8-bit unsigned PCM, 0x00 for 16/24/32-bit signed PCM. */
WASM_EXPORT
uint8_t portcls_silence_byte(uint32_t bits_per_sample) {
    return (bits_per_sample == 8U) ? 0x80U : 0x00U;
}

/* Fill region in g_scratch_buf with PCM silence. Returns bytes filled. */
WASM_EXPORT
uint32_t portcls_silence_fill(
    uint32_t offset,
    uint32_t byte_count,
    uint32_t bits_per_sample
) {
    if (offset >= PORTCLS_SCRATCH_BYTES || byte_count == 0U) {
        return 0U;
    }
    uint32_t avail = PORTCLS_SCRATCH_BYTES - offset;
    uint32_t to_fill = (byte_count < avail) ? byte_count : avail;
    uint8_t sbyte = portcls_silence_byte(bits_per_sample);
    fill_bytes(&g_scratch_buf[offset], sbyte, to_fill);
    return to_fill;
}

/*
 * Wrap-around silence fill in g_scratch_buf matching pin.cpp lines 3051-3062.
 * Uses active ring size clamped to PORTCLS_SCRATCH_BYTES.
 */
WASM_EXPORT
uint32_t portcls_silence_fill_ring(
    uint32_t offset,
    uint32_t byte_count,
    uint32_t ring_size,
    uint32_t bits_per_sample
) {
    if (ring_size == 0U || byte_count == 0U) {
        return 0U;
    }
    if (ring_size > PORTCLS_SCRATCH_BYTES) {
        ring_size = PORTCLS_SCRATCH_BYTES;
    }
    uint32_t pos = offset % ring_size;
    uint32_t remaining = (byte_count > ring_size) ? ring_size : byte_count;
    uint32_t total = remaining;
    uint8_t sbyte = portcls_silence_byte(bits_per_sample);

    if (pos + remaining > ring_size) {
        uint32_t tail = ring_size - pos;
        fill_bytes(&g_scratch_buf[pos], sbyte, tail);
        fill_bytes(&g_scratch_buf[0], sbyte, remaining - tail);
    } else {
        fill_bytes(&g_scratch_buf[pos], sbyte, remaining);
    }
    return total;
}

/* ---- Exported subdevice registry slot table ---- */

WASM_EXPORT
void portcls_subdev_reset(void) {
    zero_bytes((uint8_t *)&g_subdevs[0], (uint32_t)sizeof(g_subdevs));
}

/* FNV-1a 32-bit hash of bytes in g_scratch_buf. */
WASM_EXPORT
uint32_t portcls_subdev_hash_scratch(uint32_t offset, uint32_t len) {
    if (offset >= PORTCLS_SCRATCH_BYTES) {
        return 0U;
    }
    if (len > (PORTCLS_SCRATCH_BYTES - offset)) {
        len = PORTCLS_SCRATCH_BYTES - offset;
    }
    uint32_t h = 2166136261U;
    uint32_t i;
    for (i = 0U; i < len; i++) {
        h ^= (uint32_t)g_scratch_buf[offset + i];
        h *= 16777619U;
    }
    return h;
}

WASM_EXPORT
uint32_t portcls_subdev_find(uint32_t name_hash) {
    uint32_t i;
    for (i = 0U; i < PORTCLS_MAX_SUBDEVICES; i++) {
        if (g_subdevs[i].in_use != 0U && g_subdevs[i].name_hash == name_hash) {
            return i;
        }
    }
    return PORTCLS_INVALID_SLOT;
}

WASM_EXPORT
uint32_t portcls_subdev_register(
    uint32_t name_hash,
    uint32_t port_type,
    uint32_t max_pins
) {
    if (port_type < PORT_TYPE_WAVECYCLIC || port_type > PORT_TYPE_DMUS) {
        return PORTCLS_INVALID_SLOT;
    }
    if (portcls_subdev_find(name_hash) != PORTCLS_INVALID_SLOT) {
        return PORTCLS_INVALID_SLOT;
    }
    uint32_t i;
    for (i = 0U; i < PORTCLS_MAX_SUBDEVICES; i++) {
        if (g_subdevs[i].in_use == 0U) {
            g_subdevs[i].in_use = 1U;
            g_subdevs[i].name_hash = name_hash;
            g_subdevs[i].port_type = port_type;
            g_subdevs[i].active_pins = 0U;
            g_subdevs[i].max_pins = max_pins;
            return i;
        }
    }
    return PORTCLS_INVALID_SLOT;
}

WASM_EXPORT
uint32_t portcls_subdev_unregister(uint32_t name_hash) {
    uint32_t slot = portcls_subdev_find(name_hash);
    if (slot == PORTCLS_INVALID_SLOT) {
        return STATUS_NOT_FOUND;
    }
    g_subdevs[slot].in_use = 0U;
    g_subdevs[slot].name_hash = 0U;
    g_subdevs[slot].port_type = PORT_TYPE_UNKNOWN;
    g_subdevs[slot].active_pins = 0U;
    g_subdevs[slot].max_pins = 0U;
    return STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t portcls_subdev_count(void) {
    uint32_t i;
    uint32_t cnt = 0U;
    for (i = 0U; i < PORTCLS_MAX_SUBDEVICES; i++) {
        if (g_subdevs[i].in_use != 0U) {
            cnt += 1U;
        }
    }
    return cnt;
}

WASM_EXPORT
uint32_t portcls_subdev_get_port_type(uint32_t slot) {
    if (slot >= PORTCLS_MAX_SUBDEVICES || g_subdevs[slot].in_use == 0U) {
        return PORT_TYPE_UNKNOWN;
    }
    return g_subdevs[slot].port_type;
}

WASM_EXPORT
uint32_t portcls_subdev_get_active_pins(uint32_t slot) {
    if (slot >= PORTCLS_MAX_SUBDEVICES || g_subdevs[slot].in_use == 0U) {
        return 0U;
    }
    return g_subdevs[slot].active_pins;
}

WASM_EXPORT
uint32_t portcls_subdev_get_max_pins(uint32_t slot) {
    if (slot >= PORTCLS_MAX_SUBDEVICES || g_subdevs[slot].in_use == 0U) {
        return 0U;
    }
    return g_subdevs[slot].max_pins;
}

WASM_EXPORT
uint32_t portcls_subdev_open_pin(uint32_t slot) {
    if (slot >= PORTCLS_MAX_SUBDEVICES || g_subdevs[slot].in_use == 0U) {
        return STATUS_NOT_FOUND;
    }
    if (g_subdevs[slot].active_pins >= g_subdevs[slot].max_pins) {
        return STATUS_INSUFFICIENT_RESOURCES;
    }
    g_subdevs[slot].active_pins += 1U;
    return STATUS_SUCCESS;
}

WASM_EXPORT
uint32_t portcls_subdev_close_pin(uint32_t slot) {
    if (slot >= PORTCLS_MAX_SUBDEVICES || g_subdevs[slot].in_use == 0U) {
        return STATUS_NOT_FOUND;
    }
    if (g_subdevs[slot].active_pins == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    g_subdevs[slot].active_pins -= 1U;
    return STATUS_SUCCESS;
}

/* ---- Exported 16.16 fixed-point dB volume range clamp & step rounding ---- */

WASM_EXPORT
int32_t portcls_db_clamp_and_step(
    int32_t value,
    int32_t min_db,
    int32_t max_db,
    int32_t step_db
) {
    if (min_db > max_db) {
        return min_db;
    }
    if (value <= min_db) {
        return min_db;
    }
    if (value >= max_db) {
        return max_db;
    }
    if (step_db <= 0) {
        return value;
    }

    uint32_t span = (uint32_t)max_db - (uint32_t)min_db;
    uint32_t off = (uint32_t)value - (uint32_t)min_db;
    uint32_t step = (uint32_t)step_db;
    uint32_t rem = off % step;
    uint32_t snapped = off - rem;

    if (rem >= (step - rem) && step <= (span - snapped)) {
        snapped += step;
    }
    if (snapped > span) {
        snapped = span;
    }
    return (int32_t)((uint32_t)min_db + snapped);
}

WASM_EXPORT
int32_t portcls_db_whole_part(int32_t value_16_16) {
    return value_16_16 / 65536;
}

WASM_EXPORT
uint32_t portcls_db_step_count(int32_t min_db, int32_t max_db, int32_t step_db) {
    if (min_db > max_db || step_db <= 0) {
        return 0U;
    }
    uint32_t span = (uint32_t)max_db - (uint32_t)min_db;
    return (span / (uint32_t)step_db) + 1U;
}
