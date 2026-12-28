/*
 * Standalone wasm32 IMA ADPCM (Microsoft WAV 0x0011 / RFC 3551 DVI4) and
 * MS-ADPCM (WAV 0x0002) step-table audio codec core (backing msacm32.dll / winmm.dll).
 *
 * Implemented:
 * - Standard 89-entry IMA step-size table and 16-entry index adjustment table
 * - MS-ADPCM standard 16-entry adaptation table and 7 predictor coefficient pairs
 * - int16 and step-index clamping helpers
 * - WAV 0x0011 IMA ADPCM predictor/step_index header pack and unpack (LE)
 * - WAV 0x0011 mono and interleaved stereo (4-byte / 8-sample chunk) block
 *   encoder and decoder
 * - Sample-accurate RFC 3551 DVI4 header pack/unpack (BE), mono encoder/decoder
 *   (high nibble first), and streaming nibble encoder/decoder
 * - MS-ADPCM (WAV 0x0002) mono block encoder and decoder
 * - IMA ADPCM WAVFORMATEX (20-byte fmt payload) pack/unpack
 * - Self-contained SNR (dB), MSE, RMSE, and max absolute error measurement
 *
 * Build constraints:
 * - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 * - Static scratch buffers only (64 KiB wasm32 stack limit).
 * - No signed char ABI parameters (uint8_t / BYTE only).
 * - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

typedef uint8_t BYTE;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ABI version, constants, and status codes ---- */

#define ADPCM_ABI_VERSION        0x00010000u
#define ADPCM_WAVE_FORMAT_IMA    0x0011u
#define ADPCM_WAVE_FORMAT_MS     0x0002u

#define ADPCM_IMA_STEP_COUNT     89u
#define ADPCM_IMA_INDEX_COUNT    16u
#define ADPCM_MS_ADAPT_COUNT     16u
#define ADPCM_MS_COEFF_COUNT     7u

#define ADPCM_MAX_SAMPLES        8192u
#define ADPCM_MAX_BYTES          16384u

#define ADPCM_OK                 0
#define ADPCM_ERR_NULL           -1
#define ADPCM_ERR_RANGE          -2
#define ADPCM_ERR_FORMAT         -3
#define ADPCM_ERR_CAPACITY       -4

/* ---- Standard IMA ADPCM lookup tables ---- */

static const int16_t k_ima_step_table[ADPCM_IMA_STEP_COUNT] = {
    7,     8,     9,     10,    11,    12,    13,    14,    16,    17,
    19,    21,    23,    25,    28,    31,    34,    37,    41,    45,
    50,    55,    60,    66,    73,    80,    88,    97,    107,   118,
    130,   143,   157,   173,   190,   209,   230,   253,   279,   307,
    337,   371,   408,   449,   494,   544,   598,   658,   724,   796,
    876,   963,   1060,  1166,  1282,  1411,  1552,  1707,  1878,  2066,
    2272,  2499,  2749,  3024,  3327,  3660,  4026,  4428,  4871,  5358,
    5894,  6484,  7132,  7845,  8630,  9493,  10442, 11487, 12635, 13899,
    15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767
};

static const int32_t k_ima_index_table[ADPCM_IMA_INDEX_COUNT] = {
    -1, -1, -1, -1, 2, 4, 6, 8,
    -1, -1, -1, -1, 2, 4, 6, 8
};

/* ---- Standard MS-ADPCM (WAV 0x0002) lookup tables ---- */

static const int32_t k_ms_adapt_table[ADPCM_MS_ADAPT_COUNT] = {
    230, 230, 230, 230, 307, 409, 512, 614,
    768, 614, 512, 409, 307, 230, 230, 230
};

static const int32_t k_ms_coeff1[ADPCM_MS_COEFF_COUNT] = {
    256, 512, 0, 192, 240, 460, 392
};

static const int32_t k_ms_coeff2[ADPCM_MS_COEFF_COUNT] = {
    0, -256, 0, 64, 0, -208, -232
};

/* ---- Static scratch buffers and state ---- */

static int16_t g_pcm_in[ADPCM_MAX_SAMPLES];
static int16_t g_pcm_out[ADPCM_MAX_SAMPLES];
static BYTE    g_stream_buf[ADPCM_MAX_BYTES];

/* Stateful single-channel encoder/decoder state for simple JS callers */
static int32_t g_ima_state_predictor[2] = { 0, 0 };
static int32_t g_ima_state_index[2] = { 0, 0 };

/* Last measurement results */
static double   g_last_snr_db = 0.0;
static double   g_last_mse = 0.0;
static double   g_last_rmse = 0.0;
static double   g_last_signal_power = 0.0;
static double   g_last_noise_power = 0.0;
static uint32_t g_last_max_abs_err = 0u;

/* ---- Internal math (zero libm imports) ---- */

static double adpcm_sqrt_d(double x) {
    double g;
    int i;
    if (x <= 0.0) {
        return 0.0;
    }
    g = (x >= 1.0) ? x : 1.0;
    for (i = 0; i < 48; i++) {
        double next = 0.5 * (g + x / g);
        if (next == g) {
            break;
        }
        g = next;
    }
    return g;
}

/* Natural log via range reduction to [sqrt(0.5), sqrt(2)] and atanh series. */
static double adpcm_ln_d(double x) {
    const double ln2 = 0.69314718055994530942;
    const double inv_sqrt2 = 0.70710678118654752440;
    const double sqrt2 = 1.41421356237309504880;
    int k = 0;
    double u, u2, term, sum;
    int i;

    if (x <= 0.0) {
        return -1.0e300;
    }
    while (x > sqrt2) {
        x *= 0.5;
        k++;
    }
    while (x < inv_sqrt2) {
        x *= 2.0;
        k--;
    }
    u = (x - 1.0) / (x + 1.0);
    u2 = u * u;
    term = u;
    sum = u;
    for (i = 3; i <= 25; i += 2) {
        term *= u2;
        sum += term / (double)i;
    }
    return 2.0 * sum + (double)k * ln2;
}

static double adpcm_log10_d(double x) {
    const double inv_ln10 = 0.43429448190325182765;
    return adpcm_ln_d(x) * inv_ln10;
}

/* ---- Internal little/big-endian integer helpers ---- */

static void write_u16_le(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static uint16_t read_u16_le(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static void write_u32_le(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static uint32_t read_u32_le(const BYTE *p) {
    return (uint32_t)p[0]
        | ((uint32_t)p[1] << 8)
        | ((uint32_t)p[2] << 16)
        | ((uint32_t)p[3] << 24);
}

static void write_u16_be(BYTE *p, uint16_t v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

static uint16_t read_u16_be(const BYTE *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
}

/* ---- Clamping and table queries ---- */

WASM_EXPORT uint32_t adpcm_abi_version(void) {
    return ADPCM_ABI_VERSION;
}

WASM_EXPORT int16_t *adpcm_pcm_in_ptr(void) {
    return g_pcm_in;
}

WASM_EXPORT int16_t *adpcm_pcm_out_ptr(void) {
    return g_pcm_out;
}

WASM_EXPORT BYTE *adpcm_stream_buf_ptr(void) {
    return g_stream_buf;
}

WASM_EXPORT uint32_t adpcm_max_samples(void) {
    return ADPCM_MAX_SAMPLES;
}

WASM_EXPORT uint32_t adpcm_max_bytes(void) {
    return ADPCM_MAX_BYTES;
}

WASM_EXPORT int16_t adpcm_clamp_s16(int32_t value) {
    if (value > 32767) {
        return 32767;
    }
    if (value < -32768) {
        return -32768;
    }
    return (int16_t)value;
}

WASM_EXPORT uint32_t adpcm_ima_clamp_index(int32_t index) {
    if (index < 0) {
        return 0u;
    }
    if (index >= (int32_t)ADPCM_IMA_STEP_COUNT) {
        return ADPCM_IMA_STEP_COUNT - 1u;
    }
    return (uint32_t)index;
}

WASM_EXPORT int32_t adpcm_ima_step_size(uint32_t index) {
    if (index >= ADPCM_IMA_STEP_COUNT) {
        index = ADPCM_IMA_STEP_COUNT - 1u;
    }
    return (int32_t)k_ima_step_table[index];
}

WASM_EXPORT int32_t adpcm_ima_index_delta(uint32_t nibble) {
    return k_ima_index_table[nibble & 0x0Fu];
}

WASM_EXPORT uint32_t adpcm_ima_step_table_len(void) {
    return ADPCM_IMA_STEP_COUNT;
}

WASM_EXPORT uint32_t adpcm_ima_index_table_len(void) {
    return ADPCM_IMA_INDEX_COUNT;
}

WASM_EXPORT int32_t adpcm_ms_adapt_coeff(uint32_t nibble) {
    return k_ms_adapt_table[nibble & 0x0Fu];
}

WASM_EXPORT int32_t adpcm_ms_coeff1(uint32_t predictor_idx) {
    if (predictor_idx >= ADPCM_MS_COEFF_COUNT) {
        return 0;
    }
    return k_ms_coeff1[predictor_idx];
}

WASM_EXPORT int32_t adpcm_ms_coeff2(uint32_t predictor_idx) {
    if (predictor_idx >= ADPCM_MS_COEFF_COUNT) {
        return 0;
    }
    return k_ms_coeff2[predictor_idx];
}

/* ---- Core IMA ADPCM single-sample encode and decode ---- */

static BYTE ima_encode_sample_core(int32_t sample, int32_t *predictor, int32_t *step_index) {
    int32_t pred = *predictor;
    int32_t idx = (int32_t)adpcm_ima_clamp_index(*step_index);
    int32_t step = (int32_t)k_ima_step_table[idx];
    int32_t diff = sample - pred;
    BYTE nibble = 0u;
    int32_t diffq;
    int32_t half;
    int32_t quarter;

    if (diff < 0) {
        nibble = 8u;
        diff = -diff;
    }

    diffq = step >> 3;
    if (diff >= step) {
        nibble = (BYTE)(nibble | 4u);
        diff -= step;
        diffq += step;
    }
    half = step >> 1;
    if (diff >= half) {
        nibble = (BYTE)(nibble | 2u);
        diff -= half;
        diffq += half;
    }
    quarter = step >> 2;
    if (diff >= quarter) {
        nibble = (BYTE)(nibble | 1u);
        diffq += quarter;
    }

    if (nibble & 8u) {
        pred -= diffq;
    } else {
        pred += diffq;
    }
    pred = (int32_t)adpcm_clamp_s16(pred);
    idx = (int32_t)adpcm_ima_clamp_index(idx + k_ima_index_table[nibble]);

    *predictor = pred;
    *step_index = idx;
    return nibble;
}

static int16_t ima_decode_nibble_core(BYTE nibble, int32_t *predictor, int32_t *step_index) {
    int32_t pred = *predictor;
    int32_t idx = (int32_t)adpcm_ima_clamp_index(*step_index);
    int32_t step = (int32_t)k_ima_step_table[idx];
    BYTE code = (BYTE)(nibble & 0x0Fu);
    int32_t diffq = step >> 3;

    if (code & 4u) {
        diffq += step;
    }
    if (code & 2u) {
        diffq += step >> 1;
    }
    if (code & 1u) {
        diffq += step >> 2;
    }

    if (code & 8u) {
        pred -= diffq;
    } else {
        pred += diffq;
    }
    pred = (int32_t)adpcm_clamp_s16(pred);
    idx = (int32_t)adpcm_ima_clamp_index(idx + k_ima_index_table[code]);

    *predictor = pred;
    *step_index = idx;
    return (int16_t)pred;
}

WASM_EXPORT int32_t adpcm_ima_state_reset(uint32_t channel, int32_t predictor, int32_t step_index) {
    if (channel >= 2u) {
        return ADPCM_ERR_RANGE;
    }
    g_ima_state_predictor[channel] = (int32_t)adpcm_clamp_s16(predictor);
    g_ima_state_index[channel] = (int32_t)adpcm_ima_clamp_index(step_index);
    return ADPCM_OK;
}

WASM_EXPORT int32_t adpcm_ima_state_predictor(uint32_t channel) {
    if (channel >= 2u) {
        return 0;
    }
    return g_ima_state_predictor[channel];
}

WASM_EXPORT int32_t adpcm_ima_state_index(uint32_t channel) {
    if (channel >= 2u) {
        return 0;
    }
    return g_ima_state_index[channel];
}

WASM_EXPORT uint32_t adpcm_ima_encode_sample(uint32_t channel, int32_t sample) {
    if (channel >= 2u) {
        return 0u;
    }
    return (uint32_t)ima_encode_sample_core(
        sample, &g_ima_state_predictor[channel], &g_ima_state_index[channel]
    );
}

WASM_EXPORT int32_t adpcm_ima_decode_nibble(uint32_t channel, uint32_t nibble) {
    if (channel >= 2u) {
        return 0;
    }
    return (int32_t)ima_decode_nibble_core(
        (BYTE)nibble, &g_ima_state_predictor[channel], &g_ima_state_index[channel]
    );
}

/* ---- WAV 0x0011 header pack and unpack (little-endian) ---- */

WASM_EXPORT int32_t adpcm_ima_wav_pack_header(BYTE *dst4, int32_t predictor, int32_t step_index) {
    int16_t pred16;
    uint32_t idx;
    if (dst4 == NULL) {
        return ADPCM_ERR_NULL;
    }
    pred16 = adpcm_clamp_s16(predictor);
    idx = adpcm_ima_clamp_index(step_index);
    write_u16_le(dst4, (uint16_t)pred16);
    dst4[2] = (BYTE)idx;
    dst4[3] = 0u;
    return ADPCM_OK;
}

WASM_EXPORT int32_t adpcm_ima_wav_unpack_header(const BYTE *src4, int32_t *out_predictor, int32_t *out_step_index) {
    int16_t pred16;
    uint32_t idx;
    if (src4 == NULL || out_predictor == NULL || out_step_index == NULL) {
        return ADPCM_ERR_NULL;
    }
    pred16 = (int16_t)read_u16_le(src4);
    idx = (uint32_t)src4[2];
    if (idx >= ADPCM_IMA_STEP_COUNT) {
        idx = ADPCM_IMA_STEP_COUNT - 1u;
    }
    *out_predictor = (int32_t)pred16;
    *out_step_index = (int32_t)idx;
    return ADPCM_OK;
}

/* ---- RFC 3551 DVI4 header pack and unpack (big-endian) ---- */

WASM_EXPORT int32_t adpcm_dvi4_pack_header(BYTE *dst4, int32_t predictor, int32_t step_index) {
    int16_t pred16;
    uint32_t idx;
    if (dst4 == NULL) {
        return ADPCM_ERR_NULL;
    }
    pred16 = adpcm_clamp_s16(predictor);
    idx = adpcm_ima_clamp_index(step_index);
    write_u16_be(dst4, (uint16_t)pred16);
    dst4[2] = (BYTE)idx;
    dst4[3] = 0u;
    return ADPCM_OK;
}

WASM_EXPORT int32_t adpcm_dvi4_unpack_header(const BYTE *src4, int32_t *out_predictor, int32_t *out_step_index) {
    int16_t pred16;
    uint32_t idx;
    if (src4 == NULL || out_predictor == NULL || out_step_index == NULL) {
        return ADPCM_ERR_NULL;
    }
    pred16 = (int16_t)read_u16_be(src4);
    idx = (uint32_t)src4[2];
    if (idx >= ADPCM_IMA_STEP_COUNT) {
        idx = ADPCM_IMA_STEP_COUNT - 1u;
    }
    *out_predictor = (int32_t)pred16;
    *out_step_index = (int32_t)idx;
    return ADPCM_OK;
}

/* ---- WAV 0x0011 fmt chunk (20-byte IMAADPCMWAVEFORMAT) helpers ---- */

WASM_EXPORT uint32_t adpcm_ima_wav_samples_per_block(uint32_t channels, uint32_t block_align) {
    uint32_t header_bytes;
    if (channels != 1u && channels != 2u) {
        return 0u;
    }
    header_bytes = channels * 4u;
    if (block_align < header_bytes) {
        return 0u;
    }
    return 1u + ((block_align - header_bytes) * 2u) / channels;
}

WASM_EXPORT int32_t adpcm_ima_wav_pack_fmt(
    BYTE *dst20,
    uint32_t channels,
    uint32_t sample_rate,
    uint32_t block_align
) {
    uint32_t spb;
    uint32_t avg_bps;
    if (dst20 == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (channels != 1u && channels != 2u) {
        return ADPCM_ERR_RANGE;
    }
    if (sample_rate == 0u || block_align < channels * 4u) {
        return ADPCM_ERR_RANGE;
    }
    if (channels == 2u && ((block_align - 8u) % 8u) != 0u) {
        return ADPCM_ERR_FORMAT;
    }
    spb = adpcm_ima_wav_samples_per_block(channels, block_align);
    if (spb == 0u) {
        return ADPCM_ERR_FORMAT;
    }
    avg_bps = (uint32_t)(((uint64_t)sample_rate * (uint64_t)block_align) / (uint64_t)spb);

    write_u16_le(dst20 + 0, (uint16_t)ADPCM_WAVE_FORMAT_IMA);
    write_u16_le(dst20 + 2, (uint16_t)channels);
    write_u32_le(dst20 + 4, sample_rate);
    write_u32_le(dst20 + 8, avg_bps);
    write_u16_le(dst20 + 12, (uint16_t)block_align);
    write_u16_le(dst20 + 14, 4u);
    write_u16_le(dst20 + 16, 2u);
    write_u16_le(dst20 + 18, (uint16_t)spb);
    return 20;
}

WASM_EXPORT int32_t adpcm_ima_wav_unpack_fmt(
    const BYTE *src20,
    uint32_t *out_channels,
    uint32_t *out_sample_rate,
    uint32_t *out_block_align,
    uint32_t *out_samples_per_block
) {
    uint16_t fmt_tag;
    uint16_t channels;
    uint32_t sample_rate;
    uint16_t block_align;
    uint16_t bits_per_sample;
    uint16_t cb_size;
    uint16_t spb;

    if (src20 == NULL || out_channels == NULL || out_sample_rate == NULL ||
        out_block_align == NULL || out_samples_per_block == NULL) {
        return ADPCM_ERR_NULL;
    }
    fmt_tag = read_u16_le(src20 + 0);
    channels = read_u16_le(src20 + 2);
    sample_rate = read_u32_le(src20 + 4);
    block_align = read_u16_le(src20 + 12);
    bits_per_sample = read_u16_le(src20 + 14);
    cb_size = read_u16_le(src20 + 16);
    spb = read_u16_le(src20 + 18);

    if (fmt_tag != ADPCM_WAVE_FORMAT_IMA || bits_per_sample != 4u || cb_size < 2u) {
        return ADPCM_ERR_FORMAT;
    }
    if ((channels != 1u && channels != 2u) || sample_rate == 0u || block_align < channels * 4u) {
        return ADPCM_ERR_RANGE;
    }

    *out_channels = (uint32_t)channels;
    *out_sample_rate = sample_rate;
    *out_block_align = (uint32_t)block_align;
    *out_samples_per_block = (uint32_t)spb;
    return ADPCM_OK;
}

/* ---- WAV 0x0011 mono block encoder and decoder ---- */

/*
 * Encodes one mono IMA ADPCM block:
 * - src_pcm: num_samples int16 samples (must be odd and >= 1)
 * - dst_block: output buffer of size >= block_align = 4 + (num_samples - 1) / 2
 * - initial_index: starting step index (0..88)
 * - out_final_index: optional pointer updated with ending step index
 * Returns bytes written, or negative error code.
 */
WASM_EXPORT int32_t adpcm_ima_wav_encode_mono_block(
    const int16_t *src_pcm,
    uint32_t num_samples,
    BYTE *dst_block,
    uint32_t dst_cap,
    int32_t initial_index,
    int32_t *out_final_index
) {
    uint32_t data_bytes;
    uint32_t total_bytes;
    int32_t predictor;
    int32_t step_index;
    uint32_t s;
    uint32_t b;

    if (src_pcm == NULL || dst_block == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (num_samples == 0u || ((num_samples - 1u) & 1u) != 0u) {
        return ADPCM_ERR_RANGE;
    }
    data_bytes = (num_samples - 1u) >> 1;
    total_bytes = 4u + data_bytes;
    if (dst_cap < total_bytes) {
        return ADPCM_ERR_CAPACITY;
    }

    predictor = (int32_t)src_pcm[0];
    step_index = (int32_t)adpcm_ima_clamp_index(initial_index);
    adpcm_ima_wav_pack_header(dst_block, predictor, step_index);

    s = 1u;
    for (b = 0u; b < data_bytes; b++) {
        BYTE lo = ima_encode_sample_core((int32_t)src_pcm[s], &predictor, &step_index);
        BYTE hi = ima_encode_sample_core((int32_t)src_pcm[s + 1u], &predictor, &step_index);
        dst_block[4u + b] = (BYTE)((lo & 0x0Fu) | ((hi & 0x0Fu) << 4));
        s += 2u;
    }

    if (out_final_index != NULL) {
        *out_final_index = step_index;
    }
    return (int32_t)total_bytes;
}

/*
 * Decodes one mono IMA ADPCM block:
 * - src_block: block_align bytes (>= 4)
 * - dst_pcm: output buffer for 1 + 2 * (block_align - 4) samples
 * Returns samples written, or negative error code.
 */
WASM_EXPORT int32_t adpcm_ima_wav_decode_mono_block(
    const BYTE *src_block,
    uint32_t block_align,
    int16_t *dst_pcm,
    uint32_t dst_cap_samples
) {
    uint32_t data_bytes;
    uint32_t total_samples;
    int32_t predictor = 0;
    int32_t step_index = 0;
    uint32_t b;
    uint32_t s;

    if (src_block == NULL || dst_pcm == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (block_align < 4u) {
        return ADPCM_ERR_RANGE;
    }
    data_bytes = block_align - 4u;
    total_samples = 1u + (data_bytes << 1);
    if (dst_cap_samples < total_samples) {
        return ADPCM_ERR_CAPACITY;
    }

    adpcm_ima_wav_unpack_header(src_block, &predictor, &step_index);
    dst_pcm[0] = adpcm_clamp_s16(predictor);

    s = 1u;
    for (b = 0u; b < data_bytes; b++) {
        BYTE byte = src_block[4u + b];
        dst_pcm[s] = ima_decode_nibble_core((BYTE)(byte & 0x0Fu), &predictor, &step_index);
        dst_pcm[s + 1u] = ima_decode_nibble_core((BYTE)((byte >> 4) & 0x0Fu), &predictor, &step_index);
        s += 2u;
    }
    return (int32_t)total_samples;
}

/* ---- WAV 0x0011 interleaved stereo block encoder and decoder ---- */

/*
 * Encodes one interleaved stereo IMA ADPCM block with 4-byte (8-sample)
 * per-channel chunks:
 *   [L hdr 4B][R hdr 4B][L chunk 4B][R chunk 4B]...
 * - src_pcm: num_frames * 2 interleaved int16 samples (L, R, L, R, ...)
 * - num_frames: must be 1 + 8 * k (k >= 0)
 * - initial_index_l / initial_index_r: starting step indices (0..88)
 * Returns bytes written (8 + 8 * k), or negative error code.
 */
WASM_EXPORT int32_t adpcm_ima_wav_encode_stereo_block(
    const int16_t *src_pcm,
    uint32_t num_frames,
    BYTE *dst_block,
    uint32_t dst_cap,
    int32_t initial_index_l,
    int32_t initial_index_r,
    int32_t *out_final_index_l,
    int32_t *out_final_index_r
) {
    uint32_t chunks;
    uint32_t total_bytes;
    int32_t pred_l, pred_r;
    int32_t idx_l, idx_r;
    uint32_t pos;
    uint32_t frame;
    uint32_t c;

    if (src_pcm == NULL || dst_block == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (num_frames == 0u || ((num_frames - 1u) & 7u) != 0u) {
        return ADPCM_ERR_RANGE;
    }
    chunks = (num_frames - 1u) >> 3;
    total_bytes = 8u + (chunks << 3);
    if (dst_cap < total_bytes) {
        return ADPCM_ERR_CAPACITY;
    }

    pred_l = (int32_t)src_pcm[0];
    pred_r = (int32_t)src_pcm[1];
    idx_l = (int32_t)adpcm_ima_clamp_index(initial_index_l);
    idx_r = (int32_t)adpcm_ima_clamp_index(initial_index_r);

    adpcm_ima_wav_pack_header(dst_block + 0u, pred_l, idx_l);
    adpcm_ima_wav_pack_header(dst_block + 4u, pred_r, idx_r);

    pos = 8u;
    frame = 1u;
    for (c = 0u; c < chunks; c++) {
        uint32_t b;
        /* 4 bytes = 8 samples for Left channel */
        for (b = 0u; b < 4u; b++) {
            uint32_t f0 = (frame + b * 2u) * 2u;
            uint32_t f1 = (frame + b * 2u + 1u) * 2u;
            BYTE lo = ima_encode_sample_core((int32_t)src_pcm[f0], &pred_l, &idx_l);
            BYTE hi = ima_encode_sample_core((int32_t)src_pcm[f1], &pred_l, &idx_l);
            dst_block[pos + b] = (BYTE)((lo & 0x0Fu) | ((hi & 0x0Fu) << 4));
        }
        pos += 4u;

        /* 4 bytes = 8 samples for Right channel */
        for (b = 0u; b < 4u; b++) {
            uint32_t f0 = (frame + b * 2u) * 2u + 1u;
            uint32_t f1 = (frame + b * 2u + 1u) * 2u + 1u;
            BYTE lo = ima_encode_sample_core((int32_t)src_pcm[f0], &pred_r, &idx_r);
            BYTE hi = ima_encode_sample_core((int32_t)src_pcm[f1], &pred_r, &idx_r);
            dst_block[pos + b] = (BYTE)((lo & 0x0Fu) | ((hi & 0x0Fu) << 4));
        }
        pos += 4u;
        frame += 8u;
    }

    if (out_final_index_l != NULL) {
        *out_final_index_l = idx_l;
    }
    if (out_final_index_r != NULL) {
        *out_final_index_r = idx_r;
    }
    return (int32_t)total_bytes;
}

/*
 * Decodes one interleaved stereo IMA ADPCM block:
 * - src_block: block_align bytes (>= 8, (block_align - 8) % 8 == 0)
 * - dst_pcm: output buffer for interleaved L,R frames (at least 2 * frames int16s)
 * Returns number of stereo frames written, or negative error code.
 */
WASM_EXPORT int32_t adpcm_ima_wav_decode_stereo_block(
    const BYTE *src_block,
    uint32_t block_align,
    int16_t *dst_pcm,
    uint32_t dst_cap_frames
) {
    uint32_t chunks;
    uint32_t total_frames;
    int32_t pred_l = 0, pred_r = 0;
    int32_t idx_l = 0, idx_r = 0;
    uint32_t pos;
    uint32_t frame;
    uint32_t c;

    if (src_block == NULL || dst_pcm == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (block_align < 8u || ((block_align - 8u) & 7u) != 0u) {
        return ADPCM_ERR_RANGE;
    }
    chunks = (block_align - 8u) >> 3;
    total_frames = 1u + (chunks << 3);
    if (dst_cap_frames < total_frames) {
        return ADPCM_ERR_CAPACITY;
    }

    adpcm_ima_wav_unpack_header(src_block + 0u, &pred_l, &idx_l);
    adpcm_ima_wav_unpack_header(src_block + 4u, &pred_r, &idx_r);
    dst_pcm[0] = adpcm_clamp_s16(pred_l);
    dst_pcm[1] = adpcm_clamp_s16(pred_r);

    pos = 8u;
    frame = 1u;
    for (c = 0u; c < chunks; c++) {
        uint32_t b;
        /* Left channel: 4 bytes = 8 samples */
        for (b = 0u; b < 4u; b++) {
            BYTE byte = src_block[pos + b];
            uint32_t f0 = (frame + b * 2u) * 2u;
            uint32_t f1 = (frame + b * 2u + 1u) * 2u;
            dst_pcm[f0] = ima_decode_nibble_core((BYTE)(byte & 0x0Fu), &pred_l, &idx_l);
            dst_pcm[f1] = ima_decode_nibble_core((BYTE)((byte >> 4) & 0x0Fu), &pred_l, &idx_l);
        }
        pos += 4u;

        /* Right channel: 4 bytes = 8 samples */
        for (b = 0u; b < 4u; b++) {
            BYTE byte = src_block[pos + b];
            uint32_t f0 = (frame + b * 2u) * 2u + 1u;
            uint32_t f1 = (frame + b * 2u + 1u) * 2u + 1u;
            dst_pcm[f0] = ima_decode_nibble_core((BYTE)(byte & 0x0Fu), &pred_r, &idx_r);
            dst_pcm[f1] = ima_decode_nibble_core((BYTE)((byte >> 4) & 0x0Fu), &pred_r, &idx_r);
        }
        pos += 4u;
        frame += 8u;
    }
    return (int32_t)total_frames;
}

/* ---- Sample-accurate RFC 3551 DVI4 encoder and decoder ---- */

/*
 * Encodes mono PCM into an RFC 3551 DVI4 packet:
 *   [4-byte BE header: predictor(i16 BE), step_index(u8), 0x00][nibbles, high first]
 * For sample-accurate odd counts (1 + 2*k), every sample is represented.
 * For even counts (2*k), the trailing nibble in the last byte is zero-padded.
 * Returns total bytes written (4 + ceil((num_samples - 1) / 2)).
 */
WASM_EXPORT int32_t adpcm_dvi4_encode_packet(
    const int16_t *src_pcm,
    uint32_t num_samples,
    BYTE *dst_pkt,
    uint32_t dst_cap,
    int32_t initial_index,
    int32_t *out_final_index
) {
    uint32_t rem;
    uint32_t data_bytes;
    uint32_t total_bytes;
    int32_t predictor;
    int32_t step_index;
    uint32_t s;
    uint32_t b;

    if (src_pcm == NULL || dst_pkt == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (num_samples == 0u) {
        return ADPCM_ERR_RANGE;
    }
    rem = num_samples - 1u;
    data_bytes = (rem + 1u) >> 1;
    total_bytes = 4u + data_bytes;
    if (dst_cap < total_bytes) {
        return ADPCM_ERR_CAPACITY;
    }

    predictor = (int32_t)src_pcm[0];
    step_index = (int32_t)adpcm_ima_clamp_index(initial_index);
    adpcm_dvi4_pack_header(dst_pkt, predictor, step_index);

    s = 1u;
    for (b = 0u; b < data_bytes; b++) {
        BYTE hi = ima_encode_sample_core((int32_t)src_pcm[s], &predictor, &step_index);
        BYTE lo = 0u;
        s++;
        if (s < num_samples) {
            lo = ima_encode_sample_core((int32_t)src_pcm[s], &predictor, &step_index);
            s++;
        }
        dst_pkt[4u + b] = (BYTE)(((hi & 0x0Fu) << 4) | (lo & 0x0Fu));
    }

    if (out_final_index != NULL) {
        *out_final_index = step_index;
    }
    return (int32_t)total_bytes;
}

/*
 * Decodes an RFC 3551 DVI4 packet (high nibble first).
 * If max_samples > 0, decodes exactly min(max_samples, 1 + 2*(pkt_len - 4))
 * samples for sample-accurate even-length packet handling.
 * Returns number of samples written, or negative error code.
 */
WASM_EXPORT int32_t adpcm_dvi4_decode_packet(
    const BYTE *src_pkt,
    uint32_t pkt_len,
    int16_t *dst_pcm,
    uint32_t dst_cap_samples,
    uint32_t max_samples
) {
    uint32_t avail_samples;
    uint32_t target_samples;
    int32_t predictor = 0;
    int32_t step_index = 0;
    uint32_t s;
    uint32_t b;

    if (src_pkt == NULL || dst_pcm == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (pkt_len < 4u) {
        return ADPCM_ERR_RANGE;
    }
    avail_samples = 1u + ((pkt_len - 4u) << 1);
    target_samples = (max_samples > 0u && max_samples < avail_samples) ? max_samples : avail_samples;
    if (dst_cap_samples < target_samples) {
        return ADPCM_ERR_CAPACITY;
    }

    adpcm_dvi4_unpack_header(src_pkt, &predictor, &step_index);
    dst_pcm[0] = adpcm_clamp_s16(predictor);

    s = 1u;
    for (b = 4u; b < pkt_len && s < target_samples; b++) {
        BYTE byte = src_pkt[b];
        dst_pcm[s++] = ima_decode_nibble_core((BYTE)((byte >> 4) & 0x0Fu), &predictor, &step_index);
        if (s < target_samples) {
            dst_pcm[s++] = ima_decode_nibble_core((BYTE)(byte & 0x0Fu), &predictor, &step_index);
        }
    }
    return (int32_t)target_samples;
}

/*
 * Streaming RFC 3551 DVI4 encoder (no header, caller supplies state, high nibble first).
 * Returns bytes written.
 */
WASM_EXPORT int32_t adpcm_dvi4_encode_stream(
    const int16_t *src_pcm,
    uint32_t num_samples,
    BYTE *dst_bytes,
    uint32_t dst_cap,
    int32_t *io_predictor,
    int32_t *io_step_index
) {
    uint32_t out_bytes;
    uint32_t s;
    uint32_t b;

    if (src_pcm == NULL || dst_bytes == NULL || io_predictor == NULL || io_step_index == NULL) {
        return ADPCM_ERR_NULL;
    }
    out_bytes = (num_samples + 1u) >> 1;
    if (dst_cap < out_bytes) {
        return ADPCM_ERR_CAPACITY;
    }

    s = 0u;
    for (b = 0u; b < out_bytes; b++) {
        BYTE hi = ima_encode_sample_core((int32_t)src_pcm[s++], io_predictor, io_step_index);
        BYTE lo = 0u;
        if (s < num_samples) {
            lo = ima_encode_sample_core((int32_t)src_pcm[s++], io_predictor, io_step_index);
        }
        dst_bytes[b] = (BYTE)(((hi & 0x0Fu) << 4) | (lo & 0x0Fu));
    }
    return (int32_t)out_bytes;
}

/*
 * Streaming RFC 3551 DVI4 decoder (no header, caller supplies state, high nibble first).
 * Returns samples written.
 */
WASM_EXPORT int32_t adpcm_dvi4_decode_stream(
    const BYTE *src_bytes,
    uint32_t num_samples,
    int16_t *dst_pcm,
    uint32_t dst_cap_samples,
    int32_t *io_predictor,
    int32_t *io_step_index
) {
    uint32_t need_bytes;
    uint32_t s;
    uint32_t b;

    if (src_bytes == NULL || dst_pcm == NULL || io_predictor == NULL || io_step_index == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (dst_cap_samples < num_samples) {
        return ADPCM_ERR_CAPACITY;
    }
    need_bytes = (num_samples + 1u) >> 1;
    s = 0u;
    for (b = 0u; b < need_bytes; b++) {
        BYTE byte = src_bytes[b];
        dst_pcm[s++] = ima_decode_nibble_core((BYTE)((byte >> 4) & 0x0Fu), io_predictor, io_step_index);
        if (s < num_samples) {
            dst_pcm[s++] = ima_decode_nibble_core((BYTE)(byte & 0x0Fu), io_predictor, io_step_index);
        }
    }
    return (int32_t)num_samples;
}

/* ---- MS-ADPCM (WAV 0x0002) mono block encoder and decoder ---- */

static int16_t ms_decode_nibble_core(
    BYTE nibble,
    int32_t coeff1,
    int32_t coeff2,
    int32_t *io_delta,
    int32_t *io_s1,
    int32_t *io_s2
) {
    int32_t code = (int32_t)(nibble & 0x0Fu);
    int32_t signed_err = (code >= 8) ? (code - 16) : code;
    int32_t delta = *io_delta;
    int32_t pred = ((*io_s1) * coeff1 + (*io_s2) * coeff2) / 256;
    int32_t sample = adpcm_clamp_s16(pred + signed_err * delta);

    delta = (delta * k_ms_adapt_table[code]) / 256;
    if (delta < 16) {
        delta = 16;
    }
    if (delta > 32767) {
        delta = 32767;
    }

    *io_s2 = *io_s1;
    *io_s1 = sample;
    *io_delta = delta;
    return (int16_t)sample;
}

static BYTE ms_encode_sample_core(
    int32_t target,
    int32_t coeff1,
    int32_t coeff2,
    int32_t *io_delta,
    int32_t *io_s1,
    int32_t *io_s2
) {
    int32_t delta = *io_delta;
    int32_t pred = ((*io_s1) * coeff1 + (*io_s2) * coeff2) / 256;
    int32_t err = target - pred;
    int32_t q;

    if (delta < 16) {
        delta = 16;
    }
    if (err >= 0) {
        q = (err + (delta >> 1)) / delta;
    } else {
        q = (err - (delta >> 1)) / delta;
    }
    if (q > 7) {
        q = 7;
    }
    if (q < -8) {
        q = -8;
    }
    {
        BYTE nibble = (BYTE)(q & 0x0F);
        (void)ms_decode_nibble_core(nibble, coeff1, coeff2, io_delta, io_s1, io_s2);
        return nibble;
    }
}

/*
 * Encodes one MS-ADPCM (WAV 0x0002) mono block:
 *   header (7 bytes): [bPredictor u8][iDelta i16 LE][iSamp1 i16 LE][iSamp2 i16 LE]
 *   note: in WAV MS-ADPCM, iSamp1 is sample[1] and iSamp2 is sample[0].
 *   data: high nibble first for samples 2..num_samples-1.
 */
WASM_EXPORT int32_t adpcm_ms_encode_mono_block(
    const int16_t *src_pcm,
    uint32_t num_samples,
    BYTE *dst_block,
    uint32_t dst_cap,
    uint32_t predictor_idx,
    int32_t initial_delta
) {
    uint32_t data_bytes;
    uint32_t total_bytes;
    int32_t coeff1;
    int32_t coeff2;
    int32_t s1;
    int32_t s2;
    int32_t delta;
    uint32_t s;
    uint32_t b;

    if (src_pcm == NULL || dst_block == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (predictor_idx >= ADPCM_MS_COEFF_COUNT || num_samples < 2u) {
        return ADPCM_ERR_RANGE;
    }
    if (((num_samples - 2u) & 1u) != 0u) {
        return ADPCM_ERR_RANGE;
    }
    data_bytes = (num_samples - 2u) >> 1;
    total_bytes = 7u + data_bytes;
    if (dst_cap < total_bytes) {
        return ADPCM_ERR_CAPACITY;
    }

    delta = (initial_delta < 16) ? 16 : ((initial_delta > 32767) ? 32767 : initial_delta);
    s2 = (int32_t)src_pcm[0];
    s1 = (int32_t)src_pcm[1];
    coeff1 = k_ms_coeff1[predictor_idx];
    coeff2 = k_ms_coeff2[predictor_idx];

    dst_block[0] = (BYTE)predictor_idx;
    write_u16_le(dst_block + 1, (uint16_t)(int16_t)delta);
    write_u16_le(dst_block + 3, (uint16_t)(int16_t)s1);
    write_u16_le(dst_block + 5, (uint16_t)(int16_t)s2);

    s = 2u;
    for (b = 0u; b < data_bytes; b++) {
        BYTE hi = ms_encode_sample_core((int32_t)src_pcm[s], coeff1, coeff2, &delta, &s1, &s2);
        BYTE lo = ms_encode_sample_core((int32_t)src_pcm[s + 1u], coeff1, coeff2, &delta, &s1, &s2);
        dst_block[7u + b] = (BYTE)(((hi & 0x0Fu) << 4) | (lo & 0x0Fu));
        s += 2u;
    }
    return (int32_t)total_bytes;
}

WASM_EXPORT int32_t adpcm_ms_decode_mono_block(
    const BYTE *src_block,
    uint32_t block_align,
    int16_t *dst_pcm,
    uint32_t dst_cap_samples
) {
    uint32_t pred_idx;
    uint32_t data_bytes;
    uint32_t total_samples;
    int32_t coeff1, coeff2;
    int32_t delta, s1, s2;
    uint32_t b, s;

    if (src_block == NULL || dst_pcm == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (block_align < 7u) {
        return ADPCM_ERR_RANGE;
    }
    pred_idx = (uint32_t)src_block[0];
    if (pred_idx >= ADPCM_MS_COEFF_COUNT) {
        return ADPCM_ERR_FORMAT;
    }
    data_bytes = block_align - 7u;
    total_samples = 2u + (data_bytes << 1);
    if (dst_cap_samples < total_samples) {
        return ADPCM_ERR_CAPACITY;
    }

    delta = (int32_t)(int16_t)read_u16_le(src_block + 1);
    if (delta < 16) {
        delta = 16;
    }
    s1 = (int32_t)(int16_t)read_u16_le(src_block + 3);
    s2 = (int32_t)(int16_t)read_u16_le(src_block + 5);
    coeff1 = k_ms_coeff1[pred_idx];
    coeff2 = k_ms_coeff2[pred_idx];

    dst_pcm[0] = (int16_t)s2;
    dst_pcm[1] = (int16_t)s1;

    s = 2u;
    for (b = 0u; b < data_bytes; b++) {
        BYTE byte = src_block[7u + b];
        dst_pcm[s] = ms_decode_nibble_core((BYTE)((byte >> 4) & 0x0Fu), coeff1, coeff2, &delta, &s1, &s2);
        dst_pcm[s + 1u] = ms_decode_nibble_core((BYTE)(byte & 0x0Fu), coeff1, coeff2, &delta, &s1, &s2);
        s += 2u;
    }
    return (int32_t)total_samples;
}

/* ---- SNR and max-error measurement helper ---- */

WASM_EXPORT int32_t adpcm_measure_snr(
    const int16_t *ref_pcm,
    const int16_t *test_pcm,
    uint32_t num_samples
) {
    double sig_sum = 0.0;
    double err_sum = 0.0;
    uint32_t max_err = 0u;
    uint32_t i;

    if (ref_pcm == NULL || test_pcm == NULL) {
        return ADPCM_ERR_NULL;
    }
    if (num_samples == 0u) {
        return ADPCM_ERR_RANGE;
    }

    for (i = 0u; i < num_samples; i++) {
        double r = (double)ref_pcm[i];
        double t = (double)test_pcm[i];
        double d = r - t;
        int32_t diff = (int32_t)ref_pcm[i] - (int32_t)test_pcm[i];
        uint32_t adiff = (diff < 0) ? (uint32_t)(-diff) : (uint32_t)diff;

        sig_sum += r * r;
        err_sum += d * d;
        if (adiff > max_err) {
            max_err = adiff;
        }
    }

    g_last_signal_power = sig_sum / (double)num_samples;
    g_last_noise_power = err_sum / (double)num_samples;
    g_last_mse = g_last_noise_power;
    g_last_rmse = adpcm_sqrt_d(g_last_mse);
    g_last_max_abs_err = max_err;

    if (err_sum <= 0.0) {
        g_last_snr_db = 120.0;
    } else if (sig_sum <= 0.0) {
        g_last_snr_db = -120.0;
    } else {
        g_last_snr_db = 10.0 * adpcm_log10_d(sig_sum / err_sum);
    }
    return ADPCM_OK;
}

WASM_EXPORT double adpcm_last_snr_db(void) {
    return g_last_snr_db;
}

WASM_EXPORT double adpcm_last_mse(void) {
    return g_last_mse;
}

WASM_EXPORT double adpcm_last_rmse(void) {
    return g_last_rmse;
}

WASM_EXPORT double adpcm_last_signal_power(void) {
    return g_last_signal_power;
}

WASM_EXPORT double adpcm_last_noise_power(void) {
    return g_last_noise_power;
}

WASM_EXPORT uint32_t adpcm_last_max_abs_err(void) {
    return g_last_max_abs_err;
}
