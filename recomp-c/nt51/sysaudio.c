/*
 * NT 5.1 (Windows XP SP1) Kernel Streaming System Audio Driver
 * (sysaudio.sys / drivers/wdm/audio/sysaudio) core audio topology,
 * KSDATARANGE_AUDIO format negotiation, WAVEFORMATEX / WAVEFORMATEXTENSIBLE
 * codec, volume/pan helpers, and buffer latency math ported to freestanding
 * C->WASM.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/drivers/wdm/audio/sysaudio/:
 *   - fn.h:
 *       OVERHEAD_NONE..OVERHEAD_HIGHEST, ORDER_NONE..ORDER_HIGHEST,
 *       ORDER_ENDPOINT (1), ORDER_VIRTUAL (0x10000000), ORDER_MIXER (0xA0000000),
 *       FILTER_TYPE_AUDIO (0x01), FILTER_TYPE_TOPOLOGY (0x02),
 *       FILTER_TYPE_BRIDGE (0x04), FILTER_TYPE_RENDERER (0x08),
 *       FILTER_TYPE_CAPTURER (0x10), FILTER_TYPE_MIXER (0x20),
 *       FILTER_TYPE_GFX (0x40), FILTER_TYPE_AEC (0x80)
 *   - gn.h / gn.cpp:
 *       GN_FLAGS_PLAYBACK (0x01), GN_FLAGS_RECORD (0x02), GN_FLAGS_MIDI (0x04),
 *       CGraphNode graph construction and recursion limiting
 *   - pn.h / pn.cpp:
 *       CPinNode pin node representation and KSDATARANGE_AUDIO validation
 *   - topology.h / topology.cpp:
 *       EnumerateTopology, EnumerateTopologyPin, directed pin connection walk
 *   - util.cpp:
 *       DataIntersectionAudio (channel/sample-rate/bit-depth range intersection)
 *   - cni.cpp:
 *       WaveFormatFromAudioRange, LimitAudioRangeToWave
 *   - filter.cpp:
 *       SteppingLongVolume (SteppingDelta = 65536/2 = 0.5 dB,
 *       SignedMinimum = -96 * 65536, SignedMaximum = 0)
 *   - notes:
 *       Restriction 4 (filters must have a valid topology with no loops)
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit multiplication (__multi3), static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t to avoid signext i8 ABI mismatches.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 sysaudio constants (fn.h, gn.h, filter.cpp) ---- */

#define GN_FLAGS_PLAYBACK           0x00000001U
#define GN_FLAGS_RECORD             0x00000002U
#define GN_FLAGS_MIDI               0x00000004U

#define FILTER_TYPE_AUDIO           0x00000001U
#define FILTER_TYPE_TOPOLOGY        0x00000002U
#define FILTER_TYPE_BRIDGE          0x00000004U
#define FILTER_TYPE_RENDERER        0x00000008U
#define FILTER_TYPE_CAPTURER        0x00000010U
#define FILTER_TYPE_MIXER           0x00000020U
#define FILTER_TYPE_GFX             0x00000040U
#define FILTER_TYPE_AEC             0x00000080U
#define FILTER_TYPE_DATA_TRANSFORM  0x00000100U
#define FILTER_TYPE_SPLITTER        0x00001000U
#define FILTER_TYPE_VIRTUAL         0x00010000U

#define ORDER_NONE                  0x00000000U
#define ORDER_ENDPOINT              0x00000001U
#define ORDER_VIRTUAL               0x10000000U
#define ORDER_SPLITTER              0x20000000U
#define ORDER_AEC                   0x40000000U
#define ORDER_GFX                   0x50000000U
#define ORDER_MIXER                 0xA0000000U
#define ORDER_DATA_TRANSFORM        0xB0000000U
#define ORDER_INTERFACE_TRANSFORM   0xC0000000U

#define OVERHEAD_NONE               0x00000000U
#define OVERHEAD_LOWEST             0x00000001U
#define OVERHEAD_LOW                0x00001000U
#define OVERHEAD_HARDWARE           0x00010000U
#define OVERHEAD_MEDIUM             0x00100000U
#define OVERHEAD_SOFTWARE           0x01000000U
#define OVERHEAD_HIGH               0x10000000U

/* KSPIN_DATAFLOW */
#define KSPIN_DATAFLOW_IN           1U
#define KSPIN_DATAFLOW_OUT          2U

/* WAVEFORMAT tags */
#define WAVE_FORMAT_UNKNOWN         0x0000U
#define WAVE_FORMAT_PCM             0x0001U
#define WAVE_FORMAT_IEEE_FLOAT      0x0003U
#define WAVE_FORMAT_EXTENSIBLE      0xFFFEU

#define WFX_SIZE_PCM                18U
#define WFX_SIZE_EXTENSIBLE         40U
#define WFX_EXT_CB_SIZE             22U

/* Speaker positions (dwChannelMask) */
#define SPEAKER_FRONT_LEFT          0x00000001U
#define SPEAKER_FRONT_RIGHT         0x00000002U
#define SPEAKER_FRONT_CENTER        0x00000004U
#define SPEAKER_LOW_FREQUENCY       0x00000008U
#define SPEAKER_BACK_LEFT           0x00000010U
#define SPEAKER_BACK_RIGHT          0x00000020U
#define SPEAKER_STEREO              (SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT)

/* Volume constants from filter.cpp SteppingLongVolume */
#define SYSAUDIO_VOL_STEP_16_16     32768       /* 0.5 dB in 16.16 fixed-point */
#define SYSAUDIO_VOL_MIN_DB_16_16   (-96 * 65536)
#define SYSAUDIO_VOL_MAX_DB_16_16   0
#define SYSAUDIO_SCALAR_MAX         65535U
#define SYSAUDIO_PAN_MIN            (-10000)
#define SYSAUDIO_PAN_MAX            10000

/* Pin roles for topology graph path finding */
#define PIN_ROLE_GENERIC            0U
#define PIN_ROLE_RENDER             1U
#define PIN_ROLE_DAC                2U
#define PIN_ROLE_CAPTURE            3U
#define PIN_ROLE_MIXER              4U

/* Invalid handle sentinel */
#define SYSAUDIO_INVALID_ID         0xFFFFFFFFU

/* ---- Little-endian byte helpers (no unaligned loads/stores, no libc) ---- */

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; i++) {
        dst[i] = 0U;
    }
}

/* Tail of KSDATAFORMAT_SUBTYPE_WAVEFORMATEX GUID:
 * {xxxxxxxx-0000-0010-8000-00AA00389B71}
 */
static const uint8_t g_ks_wfx_guid_tail[12] = {
    0x00U, 0x00U, 0x10U, 0x00U,
    0x80U, 0x00U, 0x00U, 0xAAU,
    0x00U, 0x38U, 0x9BU, 0x71U
};

static uint32_t is_ks_wfx_subtype_guid(const uint8_t *guid) {
    uint32_t i;
    for (i = 0U; i < 12U; i++) {
        if (guid[4U + i] != g_ks_wfx_guid_tail[i]) {
            return 0U;
        }
    }
    return 1U;
}

static void write_ks_wfx_subtype_guid(uint8_t *guid, uint32_t format_tag) {
    uint32_t i;
    write_u32_le(guid, format_tag);
    for (i = 0U; i < 12U; i++) {
        guid[4U + i] = g_ks_wfx_guid_tail[i];
    }
}

/* ---- 1. KSDATARANGE_AUDIO compatibility & negotiation ---- */

typedef struct {
    uint32_t valid;
    uint32_t max_channels;
    uint32_t min_bps;
    uint32_t max_bps;
    uint32_t min_sr;
    uint32_t max_sr;
    uint32_t best_bps;
    uint32_t best_sr;
    uint32_t block_align;
    uint32_t avg_bytes_per_sec;
} SA_INTERSECTION;

static SA_INTERSECTION g_inter;

WASM_EXPORT uint32_t sysaudio_is_valid_bps(uint32_t bps) {
    return (bps == 8U || bps == 16U || bps == 24U || bps == 32U) ? 1U : 0U;
}

WASM_EXPORT uint32_t sysaudio_calc_block_align(uint32_t channels, uint32_t bps) {
    if (channels == 0U || channels > 32U || sysaudio_is_valid_bps(bps) == 0U) {
        return 0U;
    }
    return (channels * bps) / 8U;
}

WASM_EXPORT uint32_t sysaudio_calc_avg_bytes_per_sec(uint32_t sample_rate, uint32_t block_align) {
    if (sample_rate == 0U || block_align == 0U) {
        return 0U;
    }
    if (sample_rate > (0xFFFFFFFFU / block_align)) {
        return 0U;
    }
    return sample_rate * block_align;
}

WASM_EXPORT uint32_t sysaudio_datarange_is_valid(
    uint32_t max_channels,
    uint32_t min_bps,
    uint32_t max_bps,
    uint32_t min_sr,
    uint32_t max_sr
) {
    if (max_channels == 0U || max_channels > 32U) {
        return 0U;
    }
    if (min_bps == 0U || max_bps == 0U || min_bps > max_bps || max_bps > 32U) {
        return 0U;
    }
    if (min_sr == 0U || max_sr == 0U || min_sr > max_sr || max_sr > 384000U) {
        return 0U;
    }
    return 1U;
}

/* Pick highest standard PCM bit depth inside [min_bps, max_bps]. */
static uint32_t pick_best_bps(uint32_t min_bps, uint32_t max_bps) {
    static const uint32_t k_bps[4] = { 32U, 24U, 16U, 8U };
    uint32_t i;
    for (i = 0U; i < 4U; i++) {
        if (k_bps[i] >= min_bps && k_bps[i] <= max_bps) {
            return k_bps[i];
        }
    }
    return 0U;
}

/*
 * Mirrors util.cpp!DataIntersectionAudio:
 * intersects two KSDATARANGE_AUDIO ranges and computes best common PCM
 * format parameters (mirrors cni.cpp!WaveFormatFromAudioRange).
 */
WASM_EXPORT uint32_t sysaudio_datarange_intersect(
    uint32_t c1, uint32_t min_bps1, uint32_t max_bps1, uint32_t min_sr1, uint32_t max_sr1,
    uint32_t c2, uint32_t min_bps2, uint32_t max_bps2, uint32_t min_sr2, uint32_t max_sr2
) {
    uint32_t out_c;
    uint32_t out_min_bps;
    uint32_t out_max_bps;
    uint32_t out_min_sr;
    uint32_t out_max_sr;
    uint32_t best_bps;
    uint32_t block_align;
    uint32_t avg_bytes;

    zero_bytes((uint8_t *)&g_inter, sizeof(g_inter));

    if (!sysaudio_datarange_is_valid(c1, min_bps1, max_bps1, min_sr1, max_sr1) ||
        !sysaudio_datarange_is_valid(c2, min_bps2, max_bps2, min_sr2, max_sr2)) {
        return 0U;
    }

    out_c = (c1 < c2) ? c1 : c2;
    out_max_sr = (max_sr1 < max_sr2) ? max_sr1 : max_sr2;
    out_min_sr = (min_sr1 > min_sr2) ? min_sr1 : min_sr2;
    if (out_max_sr < out_min_sr) {
        return 0U;
    }

    out_max_bps = (max_bps1 < max_bps2) ? max_bps1 : max_bps2;
    out_min_bps = (min_bps1 > min_bps2) ? min_bps1 : min_bps2;
    if (out_max_bps < out_min_bps) {
        return 0U;
    }

    best_bps = pick_best_bps(out_min_bps, out_max_bps);
    if (best_bps == 0U) {
        return 0U;
    }

    block_align = sysaudio_calc_block_align(out_c, best_bps);
    avg_bytes = sysaudio_calc_avg_bytes_per_sec(out_max_sr, block_align);
    if (block_align == 0U || avg_bytes == 0U) {
        return 0U;
    }

    g_inter.valid = 1U;
    g_inter.max_channels = out_c;
    g_inter.min_bps = out_min_bps;
    g_inter.max_bps = out_max_bps;
    g_inter.min_sr = out_min_sr;
    g_inter.max_sr = out_max_sr;
    g_inter.best_bps = best_bps;
    g_inter.best_sr = out_max_sr;
    g_inter.block_align = block_align;
    g_inter.avg_bytes_per_sec = avg_bytes;
    return 1U;
}

WASM_EXPORT uint32_t sysaudio_inter_channels(void) { return g_inter.max_channels; }
WASM_EXPORT uint32_t sysaudio_inter_min_bps(void) { return g_inter.min_bps; }
WASM_EXPORT uint32_t sysaudio_inter_max_bps(void) { return g_inter.max_bps; }
WASM_EXPORT uint32_t sysaudio_inter_best_bps(void) { return g_inter.best_bps; }
WASM_EXPORT uint32_t sysaudio_inter_min_sr(void) { return g_inter.min_sr; }
WASM_EXPORT uint32_t sysaudio_inter_max_sr(void) { return g_inter.max_sr; }
WASM_EXPORT uint32_t sysaudio_inter_best_sr(void) { return g_inter.best_sr; }
WASM_EXPORT uint32_t sysaudio_inter_block_align(void) { return g_inter.block_align; }
WASM_EXPORT uint32_t sysaudio_inter_avg_bytes_per_sec(void) { return g_inter.avg_bytes_per_sec; }

/*
 * Mirrors cni.cpp!LimitAudioRangeToWave: checks whether a requested PCM
 * format fits inside a KSDATARANGE_AUDIO range.
 */
WASM_EXPORT uint32_t sysaudio_limit_range_to_wave(
    uint32_t req_channels,
    uint32_t req_bps,
    uint32_t req_sr,
    uint32_t r_max_ch,
    uint32_t r_min_bps,
    uint32_t r_max_bps,
    uint32_t r_min_sr,
    uint32_t r_max_sr
) {
    if (!sysaudio_is_valid_bps(req_bps) || req_channels == 0U || req_sr == 0U) {
        return 0U;
    }
    if (!sysaudio_datarange_is_valid(r_max_ch, r_min_bps, r_max_bps, r_min_sr, r_max_sr)) {
        return 0U;
    }
    if (req_sr < r_min_sr || req_sr > r_max_sr) {
        return 0U;
    }
    if (req_bps < r_min_bps || req_bps > r_max_bps) {
        return 0U;
    }
    if (req_channels > r_max_ch) {
        return 0U;
    }
    return 1U;
}

/* ---- 2. WAVEFORMATEX (18B) / WAVEFORMATEXTENSIBLE (40B) codec ---- */

static uint8_t g_wfx_scratch[64];

typedef struct {
    uint32_t valid;
    uint32_t format_tag;
    uint32_t channels;
    uint32_t sample_rate;
    uint32_t avg_bytes_per_sec;
    uint32_t block_align;
    uint32_t bits_per_sample;
    uint32_t cb_size;
    uint32_t valid_bits_per_sample;
    uint32_t channel_mask;
    uint32_t subformat_tag;
} SA_WFX_DECODED;

static SA_WFX_DECODED g_wfx_dec;

WASM_EXPORT uint32_t sysaudio_wfx_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_wfx_scratch;
}

WASM_EXPORT uint32_t sysaudio_wfx_buf_size(void) {
    return (uint32_t)sizeof(g_wfx_scratch);
}

WASM_EXPORT uint32_t sysaudio_wfx_size_pcm(void) {
    return WFX_SIZE_PCM;
}

WASM_EXPORT uint32_t sysaudio_wfx_size_extensible(void) {
    return WFX_SIZE_EXTENSIBLE;
}

WASM_EXPORT uint32_t sysaudio_wfx_validate(uint32_t ptr, uint32_t len) {
    const uint8_t *b;
    uint16_t tag;
    uint16_t ch;
    uint32_t sr;
    uint32_t avg;
    uint16_t align;
    uint16_t bps;
    uint16_t cb;
    uint16_t expected_align;
    uint32_t expected_avg;

    if (ptr == 0U || len < WFX_SIZE_PCM) {
        return 0U;
    }

    b = (const uint8_t *)(uintptr_t)ptr;
    tag = read_u16_le(b + 0);
    ch = read_u16_le(b + 2);
    sr = read_u32_le(b + 4);
    avg = read_u32_le(b + 8);
    align = read_u16_le(b + 12);
    bps = read_u16_le(b + 14);
    cb = read_u16_le(b + 16);

    if (tag != WAVE_FORMAT_PCM && tag != WAVE_FORMAT_IEEE_FLOAT && tag != WAVE_FORMAT_EXTENSIBLE) {
        return 0U;
    }
    if (ch == 0U || ch > 32U) {
        return 0U;
    }
    if (sr < 100U || sr > 384000U) {
        return 0U;
    }
    if (tag == WAVE_FORMAT_IEEE_FLOAT) {
        if (bps != 32U) {
            return 0U;
        }
    } else if (!sysaudio_is_valid_bps((uint32_t)bps)) {
        return 0U;
    }

    expected_align = (uint16_t)(((uint32_t)ch * (uint32_t)bps) / 8U);
    if (expected_align == 0U || align != expected_align) {
        return 0U;
    }
    expected_avg = sysaudio_calc_avg_bytes_per_sec(sr, (uint32_t)expected_align);
    if (expected_avg == 0U || avg != expected_avg) {
        return 0U;
    }

    if (tag == WAVE_FORMAT_EXTENSIBLE) {
        uint16_t valid_bps;
        uint32_t sub_tag;
        if (len < WFX_SIZE_EXTENSIBLE || cb < WFX_EXT_CB_SIZE) {
            return 0U;
        }
        valid_bps = read_u16_le(b + 18);
        if (valid_bps == 0U || valid_bps > bps) {
            return 0U;
        }
        if (!is_ks_wfx_subtype_guid(b + 24)) {
            return 0U;
        }
        sub_tag = read_u32_le(b + 24);
        if (sub_tag != WAVE_FORMAT_PCM && sub_tag != WAVE_FORMAT_IEEE_FLOAT) {
            return 0U;
        }
        if (sub_tag == WAVE_FORMAT_IEEE_FLOAT && bps != 32U) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t sysaudio_wfx_encode_pcm(
    uint32_t ptr,
    uint32_t format_tag,
    uint32_t channels,
    uint32_t sample_rate,
    uint32_t bits_per_sample
) {
    uint8_t *b;
    uint32_t align;
    uint32_t avg;

    if (ptr == 0U) {
        return 0U;
    }
    if (format_tag != WAVE_FORMAT_PCM && format_tag != WAVE_FORMAT_IEEE_FLOAT) {
        return 0U;
    }
    if (format_tag == WAVE_FORMAT_IEEE_FLOAT && bits_per_sample != 32U) {
        return 0U;
    }
    if (channels == 0U || channels > 32U || sample_rate < 100U || sample_rate > 384000U) {
        return 0U;
    }
    align = sysaudio_calc_block_align(channels, bits_per_sample);
    avg = sysaudio_calc_avg_bytes_per_sec(sample_rate, align);
    if (align == 0U || avg == 0U) {
        return 0U;
    }

    b = (uint8_t *)(uintptr_t)ptr;
    write_u16_le(b + 0, (uint16_t)format_tag);
    write_u16_le(b + 2, (uint16_t)channels);
    write_u32_le(b + 4, sample_rate);
    write_u32_le(b + 8, avg);
    write_u16_le(b + 12, (uint16_t)align);
    write_u16_le(b + 14, (uint16_t)bits_per_sample);
    write_u16_le(b + 16, 0U);
    return WFX_SIZE_PCM;
}

WASM_EXPORT uint32_t sysaudio_wfx_encode_ext(
    uint32_t ptr,
    uint32_t subformat_tag,
    uint32_t channels,
    uint32_t sample_rate,
    uint32_t bits_per_sample,
    uint32_t valid_bits,
    uint32_t channel_mask
) {
    uint8_t *b;
    uint32_t align;
    uint32_t avg;

    if (ptr == 0U) {
        return 0U;
    }
    if (subformat_tag != WAVE_FORMAT_PCM && subformat_tag != WAVE_FORMAT_IEEE_FLOAT) {
        return 0U;
    }
    if (subformat_tag == WAVE_FORMAT_IEEE_FLOAT && bits_per_sample != 32U) {
        return 0U;
    }
    if (valid_bits == 0U || valid_bits > bits_per_sample) {
        return 0U;
    }
    if (channels == 0U || channels > 32U || sample_rate < 100U || sample_rate > 384000U) {
        return 0U;
    }
    align = sysaudio_calc_block_align(channels, bits_per_sample);
    avg = sysaudio_calc_avg_bytes_per_sec(sample_rate, align);
    if (align == 0U || avg == 0U) {
        return 0U;
    }

    b = (uint8_t *)(uintptr_t)ptr;
    write_u16_le(b + 0, WAVE_FORMAT_EXTENSIBLE);
    write_u16_le(b + 2, (uint16_t)channels);
    write_u32_le(b + 4, sample_rate);
    write_u32_le(b + 8, avg);
    write_u16_le(b + 12, (uint16_t)align);
    write_u16_le(b + 14, (uint16_t)bits_per_sample);
    write_u16_le(b + 16, WFX_EXT_CB_SIZE);
    write_u16_le(b + 18, (uint16_t)valid_bits);
    write_u32_le(b + 20, channel_mask);
    write_ks_wfx_subtype_guid(b + 24, subformat_tag);
    return WFX_SIZE_EXTENSIBLE;
}

WASM_EXPORT uint32_t sysaudio_wfx_decode(uint32_t ptr, uint32_t len) {
    const uint8_t *b;
    uint16_t tag;

    zero_bytes((uint8_t *)&g_wfx_dec, sizeof(g_wfx_dec));
    if (!sysaudio_wfx_validate(ptr, len)) {
        return 0U;
    }

    b = (const uint8_t *)(uintptr_t)ptr;
    tag = read_u16_le(b + 0);

    g_wfx_dec.valid = 1U;
    g_wfx_dec.format_tag = (uint32_t)tag;
    g_wfx_dec.channels = (uint32_t)read_u16_le(b + 2);
    g_wfx_dec.sample_rate = read_u32_le(b + 4);
    g_wfx_dec.avg_bytes_per_sec = read_u32_le(b + 8);
    g_wfx_dec.block_align = (uint32_t)read_u16_le(b + 12);
    g_wfx_dec.bits_per_sample = (uint32_t)read_u16_le(b + 14);
    g_wfx_dec.cb_size = (uint32_t)read_u16_le(b + 16);

    if (tag == WAVE_FORMAT_EXTENSIBLE) {
        g_wfx_dec.valid_bits_per_sample = (uint32_t)read_u16_le(b + 18);
        g_wfx_dec.channel_mask = read_u32_le(b + 20);
        g_wfx_dec.subformat_tag = read_u32_le(b + 24);
    } else {
        g_wfx_dec.valid_bits_per_sample = g_wfx_dec.bits_per_sample;
        g_wfx_dec.channel_mask = (g_wfx_dec.channels == 1U) ? SPEAKER_FRONT_CENTER :
                                 (g_wfx_dec.channels == 2U) ? SPEAKER_STEREO : 0U;
        g_wfx_dec.subformat_tag = (uint32_t)tag;
    }
    return 1U;
}

WASM_EXPORT uint32_t sysaudio_wfx_get_tag(void) { return g_wfx_dec.format_tag; }
WASM_EXPORT uint32_t sysaudio_wfx_get_channels(void) { return g_wfx_dec.channels; }
WASM_EXPORT uint32_t sysaudio_wfx_get_sample_rate(void) { return g_wfx_dec.sample_rate; }
WASM_EXPORT uint32_t sysaudio_wfx_get_avg_bytes(void) { return g_wfx_dec.avg_bytes_per_sec; }
WASM_EXPORT uint32_t sysaudio_wfx_get_block_align(void) { return g_wfx_dec.block_align; }
WASM_EXPORT uint32_t sysaudio_wfx_get_bps(void) { return g_wfx_dec.bits_per_sample; }
WASM_EXPORT uint32_t sysaudio_wfx_get_cb_size(void) { return g_wfx_dec.cb_size; }
WASM_EXPORT uint32_t sysaudio_wfx_get_valid_bps(void) { return g_wfx_dec.valid_bits_per_sample; }
WASM_EXPORT uint32_t sysaudio_wfx_get_channel_mask(void) { return g_wfx_dec.channel_mask; }
WASM_EXPORT uint32_t sysaudio_wfx_get_subformat_tag(void) { return g_wfx_dec.subformat_tag; }

/* ---- 3. Audio graph pin node / filter topology slot table ---- */

#define SYSAUDIO_MAX_NODES          64U
#define SYSAUDIO_MAX_EDGES          128U

typedef struct {
    uint32_t used;
    uint32_t filter_type;
    uint32_t data_flow;
    uint32_t pin_role;
    uint32_t order;
    uint32_t overhead;
} SA_NODE;

typedef struct {
    uint32_t used;
    uint32_t from_node;
    uint32_t to_node;
    uint32_t from_pin;
    uint32_t to_pin;
} SA_EDGE;

static SA_NODE g_nodes[SYSAUDIO_MAX_NODES];
static SA_EDGE g_edges[SYSAUDIO_MAX_EDGES];
static uint32_t g_node_count;
static uint32_t g_edge_count;

/* Static BFS/DFS scratch arrays (avoid large wasm32 stack allocations). */
static uint8_t g_color[SYSAUDIO_MAX_NODES];
static uint32_t g_dfs_node[SYSAUDIO_MAX_NODES];
static uint32_t g_dfs_edge[SYSAUDIO_MAX_NODES];
static uint8_t g_visited[SYSAUDIO_MAX_NODES];
static uint32_t g_queue[SYSAUDIO_MAX_NODES];
static uint32_t g_parent[SYSAUDIO_MAX_NODES];
static uint32_t g_path[SYSAUDIO_MAX_NODES];
static uint32_t g_path_len;

WASM_EXPORT void sysaudio_graph_reset(void) {
    zero_bytes((uint8_t *)g_nodes, sizeof(g_nodes));
    zero_bytes((uint8_t *)g_edges, sizeof(g_edges));
    zero_bytes((uint8_t *)g_path, sizeof(g_path));
    g_node_count = 0U;
    g_edge_count = 0U;
    g_path_len = 0U;
}

WASM_EXPORT uint32_t sysaudio_graph_node_count(void) {
    return g_node_count;
}

WASM_EXPORT uint32_t sysaudio_graph_edge_count(void) {
    return g_edge_count;
}

WASM_EXPORT uint32_t sysaudio_graph_add_node(
    uint32_t filter_type,
    uint32_t data_flow,
    uint32_t pin_role,
    uint32_t order,
    uint32_t overhead
) {
    uint32_t i;
    for (i = 0U; i < SYSAUDIO_MAX_NODES; i++) {
        if (!g_nodes[i].used) {
            g_nodes[i].used = 1U;
            g_nodes[i].filter_type = filter_type;
            g_nodes[i].data_flow = data_flow;
            g_nodes[i].pin_role = pin_role;
            g_nodes[i].order = order;
            g_nodes[i].overhead = overhead;
            g_node_count++;
            return i;
        }
    }
    return SYSAUDIO_INVALID_ID;
}

WASM_EXPORT uint32_t sysaudio_graph_remove_node(uint32_t node_id) {
    uint32_t i;
    if (node_id >= SYSAUDIO_MAX_NODES || !g_nodes[node_id].used) {
        return 0U;
    }
    g_nodes[node_id].used = 0U;
    g_node_count--;
    for (i = 0U; i < SYSAUDIO_MAX_EDGES; i++) {
        if (g_edges[i].used &&
            (g_edges[i].from_node == node_id || g_edges[i].to_node == node_id)) {
            g_edges[i].used = 0U;
            g_edge_count--;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t sysaudio_graph_add_edge(
    uint32_t from_node,
    uint32_t to_node,
    uint32_t from_pin,
    uint32_t to_pin
) {
    uint32_t i;
    if (from_node >= SYSAUDIO_MAX_NODES || to_node >= SYSAUDIO_MAX_NODES) {
        return SYSAUDIO_INVALID_ID;
    }
    if (!g_nodes[from_node].used || !g_nodes[to_node].used) {
        return SYSAUDIO_INVALID_ID;
    }
    for (i = 0U; i < SYSAUDIO_MAX_EDGES; i++) {
        if (g_edges[i].used &&
            g_edges[i].from_node == from_node &&
            g_edges[i].to_node == to_node &&
            g_edges[i].from_pin == from_pin &&
            g_edges[i].to_pin == to_pin) {
            return i;
        }
    }
    for (i = 0U; i < SYSAUDIO_MAX_EDGES; i++) {
        if (!g_edges[i].used) {
            g_edges[i].used = 1U;
            g_edges[i].from_node = from_node;
            g_edges[i].to_node = to_node;
            g_edges[i].from_pin = from_pin;
            g_edges[i].to_pin = to_pin;
            g_edge_count++;
            return i;
        }
    }
    return SYSAUDIO_INVALID_ID;
}

/*
 * Iterative 3-color DFS cycle detection (0=WHITE, 1=GRAY, 2=BLACK).
 * Enforces NT 5.1 sysaudio notes restriction 4: no topology loops.
 */
WASM_EXPORT uint32_t sysaudio_graph_has_cycle(void) {
    uint32_t start;

    zero_bytes(g_color, sizeof(g_color));

    for (start = 0U; start < SYSAUDIO_MAX_NODES; start++) {
        uint32_t sp;
        if (!g_nodes[start].used || g_color[start] != 0U) {
            continue;
        }

        sp = 0U;
        g_color[start] = 1U;
        g_dfs_node[sp] = start;
        g_dfs_edge[sp] = 0U;
        sp++;

        while (sp > 0U) {
            uint32_t top = sp - 1U;
            uint32_t u = g_dfs_node[top];
            uint32_t e = g_dfs_edge[top];
            uint32_t pushed = 0U;

            while (e < SYSAUDIO_MAX_EDGES) {
                if (g_edges[e].used && g_edges[e].from_node == u) {
                    uint32_t v = g_edges[e].to_node;
                    if (g_color[v] == 1U) {
                        return 1U;
                    }
                    if (g_color[v] == 0U) {
                        g_dfs_edge[top] = e + 1U;
                        g_color[v] = 1U;
                        g_dfs_node[sp] = v;
                        g_dfs_edge[sp] = 0U;
                        sp++;
                        pushed = 1U;
                        break;
                    }
                }
                e++;
            }

            if (!pushed) {
                g_color[u] = 2U;
                sp--;
            }
        }
    }
    return 0U;
}

/*
 * BFS shortest path from src_node to dst_node.
 * Returns number of nodes on the path (stored in g_path[]), or 0 if unreachable.
 */
WASM_EXPORT uint32_t sysaudio_graph_find_path(uint32_t src_node, uint32_t dst_node) {
    uint32_t head;
    uint32_t tail;
    uint32_t found;
    uint32_t i;

    g_path_len = 0U;
    if (src_node >= SYSAUDIO_MAX_NODES || dst_node >= SYSAUDIO_MAX_NODES) {
        return 0U;
    }
    if (!g_nodes[src_node].used || !g_nodes[dst_node].used) {
        return 0U;
    }
    if (src_node == dst_node) {
        g_path[0] = src_node;
        g_path_len = 1U;
        return 1U;
    }

    zero_bytes(g_visited, sizeof(g_visited));
    for (i = 0U; i < SYSAUDIO_MAX_NODES; i++) {
        g_parent[i] = SYSAUDIO_INVALID_ID;
    }

    head = 0U;
    tail = 0U;
    g_visited[src_node] = 1U;
    g_queue[tail++] = src_node;
    found = 0U;

    while (head < tail) {
        uint32_t u = g_queue[head++];
        if (u == dst_node) {
            found = 1U;
            break;
        }
        for (i = 0U; i < SYSAUDIO_MAX_EDGES; i++) {
            if (g_edges[i].used && g_edges[i].from_node == u) {
                uint32_t v = g_edges[i].to_node;
                if (g_nodes[v].used && !g_visited[v]) {
                    g_visited[v] = 1U;
                    g_parent[v] = u;
                    g_queue[tail++] = v;
                }
            }
        }
    }

    if (!found) {
        return 0U;
    }

    {
        uint32_t len = 0U;
        uint32_t cur = dst_node;
        uint32_t left;
        uint32_t right;
        while (cur != SYSAUDIO_INVALID_ID && len < SYSAUDIO_MAX_NODES) {
            g_path[len++] = cur;
            cur = g_parent[cur];
        }
        left = 0U;
        right = (len > 0U) ? (len - 1U) : 0U;
        while (left < right) {
            uint32_t tmp = g_path[left];
            g_path[left] = g_path[right];
            g_path[right] = tmp;
            left++;
            right--;
        }
        g_path_len = len;
        return len;
    }
}

WASM_EXPORT uint32_t sysaudio_graph_path_node(uint32_t index) {
    if (index >= g_path_len) {
        return SYSAUDIO_INVALID_ID;
    }
    return g_path[index];
}

/*
 * Convenience helper: finds a directed path from the first active
 * PIN_ROLE_RENDER node to any active PIN_ROLE_DAC node.
 */
WASM_EXPORT uint32_t sysaudio_graph_find_render_to_dac(void) {
    uint32_t src;
    uint32_t dst;
    for (src = 0U; src < SYSAUDIO_MAX_NODES; src++) {
        if (!g_nodes[src].used || g_nodes[src].pin_role != PIN_ROLE_RENDER) {
            continue;
        }
        for (dst = 0U; dst < SYSAUDIO_MAX_NODES; dst++) {
            uint32_t len;
            if (!g_nodes[dst].used || g_nodes[dst].pin_role != PIN_ROLE_DAC) {
                continue;
            }
            len = sysaudio_graph_find_path(src, dst);
            if (len > 0U) {
                return len;
            }
        }
    }
    g_path_len = 0U;
    return 0U;
}

/* ---- 4. Volume (16.16 dB fixed-point / 0..65535 scalar) & balance/pan ---- */

/*
 * Gain table for 0.0 dB down to -6.0 dB in 0.5 dB steps (13 entries).
 * entry[k] = round(65536 * 10^(-k * 0.5 / 20)).
 * Each additional -6.0 dB shifts right by 1 bit (~0.02 dB error per 6 dB).
 */
static const uint16_t g_db_half_table[13] = {
    65535U, /*  0.0 dB */
    61870U, /* -0.5 dB */
    58409U, /* -1.0 dB */
    55141U, /* -1.5 dB */
    52057U, /* -2.0 dB */
    49145U, /* -2.5 dB */
    46396U, /* -3.0 dB */
    43801U, /* -3.5 dB */
    41350U, /* -4.0 dB */
    39037U, /* -4.5 dB */
    36854U, /* -5.0 dB */
    34792U, /* -5.5 dB */
    32846U  /* -6.0 dB */
};

WASM_EXPORT int32_t sysaudio_vol_clamp_db(int32_t db_16_16) {
    if (db_16_16 < SYSAUDIO_VOL_MIN_DB_16_16) {
        return SYSAUDIO_VOL_MIN_DB_16_16;
    }
    if (db_16_16 > SYSAUDIO_VOL_MAX_DB_16_16) {
        return SYSAUDIO_VOL_MAX_DB_16_16;
    }
    return db_16_16;
}

/* Snap to 0.5 dB SteppingDelta from filter.cpp SteppingLongVolume. */
WASM_EXPORT int32_t sysaudio_vol_snap_db(int32_t db_16_16) {
    int32_t clamped = sysaudio_vol_clamp_db(db_16_16);
    int32_t mag = -clamped;
    uint32_t half_steps = ((uint32_t)mag + (SYSAUDIO_VOL_STEP_16_16 / 2U)) / SYSAUDIO_VOL_STEP_16_16;
    int32_t snapped = -(int32_t)(half_steps * (uint32_t)SYSAUDIO_VOL_STEP_16_16);
    return sysaudio_vol_clamp_db(snapped);
}

WASM_EXPORT uint32_t sysaudio_vol_db_to_scalar(int32_t db_16_16) {
    int32_t clamped;
    uint32_t mag;
    uint32_t octaves;
    uint32_t rem;
    uint32_t idx;
    uint32_t frac;
    uint32_t v0;
    uint32_t v1;
    uint32_t gain;

    clamped = sysaudio_vol_clamp_db(db_16_16);
    if (clamped >= 0) {
        return SYSAUDIO_SCALAR_MAX;
    }
    if (clamped <= SYSAUDIO_VOL_MIN_DB_16_16) {
        return 0U;
    }

    mag = (uint32_t)(-clamped);
    octaves = mag / (6U * 65536U);
    if (octaves >= 16U) {
        return 0U;
    }
    rem = mag % (6U * 65536U);
    idx = rem / 32768U;
    frac = rem % 32768U;

    v0 = (uint32_t)g_db_half_table[idx];
    v1 = (uint32_t)g_db_half_table[idx + 1U];
    gain = v0 - (((v0 - v1) * frac) >> 15);
    gain >>= octaves;
    if (gain > SYSAUDIO_SCALAR_MAX) {
        gain = SYSAUDIO_SCALAR_MAX;
    }
    return gain;
}

WASM_EXPORT int32_t sysaudio_vol_scalar_to_db(uint32_t scalar) {
    uint32_t octaves;
    uint32_t scaled;
    uint32_t i;

    if (scalar == 0U) {
        return SYSAUDIO_VOL_MIN_DB_16_16;
    }
    if (scalar >= SYSAUDIO_SCALAR_MAX) {
        return 0;
    }

    octaves = 0U;
    scaled = scalar;
    while (scaled < (uint32_t)g_db_half_table[12] && octaves < 15U) {
        scaled <<= 1;
        octaves++;
    }

    for (i = 0U; i < 12U; i++) {
        uint32_t hi = (uint32_t)g_db_half_table[i];
        uint32_t lo = (uint32_t)g_db_half_table[i + 1U];
        if (scaled >= lo) {
            uint32_t span = hi - lo;
            uint32_t pos = (scaled >= hi) ? 0U : (hi - scaled);
            uint32_t frac = (span > 0U) ? ((pos * 32768U) / span) : 0U;
            uint32_t mag = (octaves * 6U * 65536U) + (i * 32768U) + frac;
            return sysaudio_vol_clamp_db(-(int32_t)mag);
        }
    }
    return sysaudio_vol_clamp_db(-(int32_t)((octaves + 1U) * 6U * 65536U));
}

/*
 * Balance/pan gain helper:
 *   pan in [-10000 (full left), 0 (center), +10000 (full right)].
 */
WASM_EXPORT uint32_t sysaudio_pan_left_gain(uint32_t master_scalar, int32_t pan) {
    uint32_t m = (master_scalar > SYSAUDIO_SCALAR_MAX) ? SYSAUDIO_SCALAR_MAX : master_scalar;
    if (pan <= 0) {
        return m;
    }
    if (pan >= SYSAUDIO_PAN_MAX) {
        return 0U;
    }
    return (m * (uint32_t)(SYSAUDIO_PAN_MAX - pan)) / (uint32_t)SYSAUDIO_PAN_MAX;
}

WASM_EXPORT uint32_t sysaudio_pan_right_gain(uint32_t master_scalar, int32_t pan) {
    uint32_t m = (master_scalar > SYSAUDIO_SCALAR_MAX) ? SYSAUDIO_SCALAR_MAX : master_scalar;
    if (pan >= 0) {
        return m;
    }
    if (pan <= SYSAUDIO_PAN_MIN) {
        return 0U;
    }
    return (m * (uint32_t)(SYSAUDIO_PAN_MAX + pan)) / (uint32_t)SYSAUDIO_PAN_MAX;
}

WASM_EXPORT int32_t sysaudio_apply_gain_s16(int32_t sample, uint32_t scalar) {
    uint32_t m = (scalar > SYSAUDIO_SCALAR_MAX) ? SYSAUDIO_SCALAR_MAX : scalar;
    int32_t s = sample;
    int32_t out;
    if (s < -32768) {
        s = -32768;
    } else if (s > 32767) {
        s = 32767;
    }
    out = (s * (int32_t)m) / (int32_t)SYSAUDIO_SCALAR_MAX;
    if (out < -32768) {
        return -32768;
    }
    if (out > 32767) {
        return 32767;
    }
    return out;
}

/* ---- 5. Audio buffer latency / frame math (no 64-bit multiply) ---- */

WASM_EXPORT uint32_t sysaudio_bytes_to_frames(uint32_t bytes, uint32_t block_align) {
    if (block_align == 0U) {
        return 0U;
    }
    return bytes / block_align;
}

WASM_EXPORT uint32_t sysaudio_frames_to_bytes(uint32_t frames, uint32_t block_align) {
    if (frames == 0U || block_align == 0U) {
        return 0U;
    }
    if (frames > (0xFFFFFFFFU / block_align)) {
        return 0xFFFFFFFFU;
    }
    return frames * block_align;
}

/*
 * Convert frames to microseconds without 64-bit multiplication.
 * Valid without overflow for sample_rate <= 4,000,000 Hz.
 */
WASM_EXPORT uint32_t sysaudio_frames_to_us(uint32_t frames, uint32_t sample_rate) {
    uint32_t sec;
    uint32_t rem;
    uint32_t ms_num;
    uint32_t ms;
    uint32_t rem2;
    uint32_t us_part;

    if (sample_rate == 0U || frames == 0U) {
        return 0U;
    }
    sec = frames / sample_rate;
    rem = frames % sample_rate;
    ms_num = rem * 1000U;
    ms = ms_num / sample_rate;
    rem2 = ms_num % sample_rate;
    us_part = (rem2 * 1000U) / sample_rate;

    if (sec > (0xFFFFFFFFU / 1000000U)) {
        return 0xFFFFFFFFU;
    }
    return (sec * 1000000U) + (ms * 1000U) + us_part;
}

/*
 * Convert microseconds to frames without 64-bit multiplication.
 * Exact integer split for sample_rate <= 4,000,000 Hz.
 */
WASM_EXPORT uint32_t sysaudio_us_to_frames(uint32_t us, uint32_t sample_rate) {
    uint32_t sec;
    uint32_t rem;
    uint32_t q;
    uint32_t r;
    uint32_t a;
    uint32_t b;
    uint32_t carry;
    uint32_t whole;
    uint32_t frac;

    if (sample_rate == 0U || us == 0U) {
        return 0U;
    }
    sec = us / 1000000U;
    rem = us % 1000000U;
    if (sec > (0xFFFFFFFFU / sample_rate)) {
        return 0xFFFFFFFFU;
    }
    whole = sec * sample_rate;

    q = sample_rate / 1000U;
    r = sample_rate % 1000U;
    a = rem * q;
    b = rem * r;
    carry = ((a % 1000U) * 1000U) + b;
    frac = (a / 1000U) + (carry / 1000000U);

    if (whole > (0xFFFFFFFFU - frac)) {
        return 0xFFFFFFFFU;
    }
    return whole + frac;
}

WASM_EXPORT uint32_t sysaudio_bytes_to_us(
    uint32_t bytes,
    uint32_t block_align,
    uint32_t sample_rate
) {
    uint32_t frames = sysaudio_bytes_to_frames(bytes, block_align);
    return sysaudio_frames_to_us(frames, sample_rate);
}

WASM_EXPORT uint32_t sysaudio_us_to_bytes(
    uint32_t us,
    uint32_t block_align,
    uint32_t sample_rate
) {
    uint32_t frames = sysaudio_us_to_frames(us, sample_rate);
    return sysaudio_frames_to_bytes(frames, block_align);
}
