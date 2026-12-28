/*
 * NT 5.1 (Windows XP SP1) Kernel Audio Mixer (kmixer.sys) core PCM mixing,
 * linear interpolation sample-rate conversion, format conversion, peak/RMS
 * metering, and 1-pole IIR volume ramping helpers ported to freestanding
 * C->WASM.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/drivers/wdm/audio/filters/kmixer/:
 *   - common.h:
 *       Module definitions pulling in modeflag.h and private.h.
 *   - modeflag.h:
 *       H_8_BITS (0), H_16_BITS (1), H_MONO (0), H_STEREO (2),
 *       H_UNSIGNED (0), H_SIGNED (4), H_BUILD_STEREO (32),
 *       H_BUILD_MONO (256), H_RESAMPLE (64), H_SCALE (128), H_CLIP (32).
 *   - private.h:
 *       CLIP_MAX (32767), CLIP_MIN (-32767), DS_SCALE_MAX (65535),
 *       DS_SCALE_MID (32768), MIXBUFFERSAMPLESIZE (4, 32-bit accum),
 *       MIN_SAMPLING_RATE (100L), MAX_SAMPLING_RATE (200000L),
 *       DEFAULT_MIXBUFFERDURATION (10), MIXER_REWINDGRANULARITY (128),
 *       THE_SOUND_OF_SILENCE (0x80000000L),
 *       PEG(min,x,max), PEG8(x) (0..255), PEG16(x) (-32768..32767).
 *   - scenario.c:
 *       ConvertMonoToStereoX: ((LONG)pIn8[x] - 0x80) * 256 for U8->S16,
 *       ConvertStereoToMonoX: stereo L/R downmix to mono.
 *   - src.c:
 *       Src_Linear / SrcMix_Linear / SrcMix_StereoLinear: fractional phase
 *       accumulator linear interpolation (Old + (((New - Old) * frac) >> N)).
 *       NT 5.1 SrcMix_StereoLinear uses 12-bit frac (& 0x0FFF); this module
 *       exposes 16.16 fixed-point phase accumulators for arbitrary rates.
 *   - mix.c:
 *       Itd3dFilterSampleC / Mix3DMono: attenuation smoothing to prevent
 *       audible clicks and pops on abrupt gain changes.
 *
 * Freestanding wasm32 rules: zero imports, no libc, no memcpy/memset,
 * no 64-bit __multi3 helper, static buffers only, plain ASCII.
 * Exported 8-bit parameters use uint8_t/uint32_t to avoid signext i8 ABI.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 kmixer constants (private.h, modeflag.h) ---- */

#define KMIXER_VERSION_NT51         0x00050101U

#define KMIXER_H_8_BITS             0U
#define KMIXER_H_16_BITS            1U
#define KMIXER_H_MONO               0U
#define KMIXER_H_STEREO             2U
#define KMIXER_H_UNSIGNED           0U
#define KMIXER_H_SIGNED             4U
#define KMIXER_H_BUILD_STEREO       32U
#define KMIXER_H_BUILD_MONO         256U
#define KMIXER_H_RESAMPLE           64U
#define KMIXER_H_SCALE              128U
#define KMIXER_H_CLIP               32U

#define KMIXER_PEG16_MIN            (-32768)
#define KMIXER_PEG16_MAX            32767
#define KMIXER_CLIP_MIN             (-32767)   /* private.h CLIP_MIN */
#define KMIXER_CLIP_MAX             32767      /* private.h CLIP_MAX */
#define KMIXER_PEG8_MIN             0
#define KMIXER_PEG8_MAX             255
#define KMIXER_S24_MIN              (-8388608)
#define KMIXER_S24_MAX              8388607

#define KMIXER_MIN_SAMPLING_RATE    100U       /* private.h MIN_SAMPLING_RATE */
#define KMIXER_MAX_SAMPLING_RATE    200000U    /* private.h MAX_SAMPLING_RATE */
#define KMIXER_MIX_SAMPLE_BYTES     4U         /* private.h MIXBUFFERSAMPLESIZE */
#define KMIXER_DEFAULT_BUF_MS       10U        /* private.h DEFAULT_MIXBUFFERDURATION */
#define KMIXER_SOUND_OF_SILENCE     0x80000000U /* private.h THE_SOUND_OF_SILENCE */

#define KMIXER_Q16_ONE              65536
#define KMIXER_Q16_MASK             0xFFFFU

/* Static accumulation chunk size (4096 stereo frames = 32 KiB). */
#define KMIXER_MAX_ACCUM_FRAMES     4096U
#define KMIXER_MAX_CHANNELS         2U

/* Static caller-accessible scratch arena (64 KiB). */
#define KMIXER_SCRATCH_BYTES        65536U

static int32_t g_accum[KMIXER_MAX_ACCUM_FRAMES * KMIXER_MAX_CHANNELS];
static uint8_t g_scratch[KMIXER_SCRATCH_BYTES];

/* ---- Internal static helpers (no libc memcpy/memset) ---- */

static void kmixer_zero_i32(int32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0;
    }
}

static inline int32_t peg_u8(int32_t x) {
    if (x < KMIXER_PEG8_MIN) {
        return KMIXER_PEG8_MIN;
    }
    if (x > KMIXER_PEG8_MAX) {
        return KMIXER_PEG8_MAX;
    }
    return x;
}

static inline int32_t peg_s16(int32_t x) {
    if (x < KMIXER_PEG16_MIN) {
        return KMIXER_PEG16_MIN;
    }
    if (x > KMIXER_PEG16_MAX) {
        return KMIXER_PEG16_MAX;
    }
    return x;
}

static inline int32_t peg_s24(int32_t x) {
    if (x < KMIXER_S24_MIN) {
        return KMIXER_S24_MIN;
    }
    if (x > KMIXER_S24_MAX) {
        return KMIXER_S24_MAX;
    }
    return x;
}

static inline int32_t read_s24_le(const uint8_t *p) {
    uint32_t v = (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16);
    if (v & 0x00800000U) {
        v |= 0xFF000000U;
    }
    return (int32_t)v;
}

static inline void write_s24_le(uint8_t *p, int32_t s) {
    int32_t c = peg_s24(s);
    uint32_t v = (uint32_t)c;
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
}

static inline int32_t mul_q16(int32_t sample, int32_t gain_q16) {
    int64_t prod = (int64_t)sample * (int64_t)gain_q16;
    return (int32_t)(prod >> 16);
}

static uint32_t isqrt_u64(uint64_t n) {
    uint64_t x;
    uint64_t y;
    if (n == 0ULL) {
        return 0U;
    }
    x = n;
    y = (x + 1ULL) >> 1;
    while (y < x) {
        x = y;
        y = (x + n / x) >> 1;
    }
    return (uint32_t)x;
}

/* ---- 1. Metadata, arena, and clamping helpers ---- */

WASM_EXPORT uint32_t kmixer_version(void) {
    return KMIXER_VERSION_NT51;
}

WASM_EXPORT uint32_t kmixer_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t kmixer_scratch_size(void) {
    return KMIXER_SCRATCH_BYTES;
}

WASM_EXPORT int32_t kmixer_clip_min(void) {
    return KMIXER_PEG16_MIN;
}

WASM_EXPORT int32_t kmixer_clip_max(void) {
    return KMIXER_PEG16_MAX;
}

WASM_EXPORT uint32_t kmixer_min_sample_rate(void) {
    return KMIXER_MIN_SAMPLING_RATE;
}

WASM_EXPORT uint32_t kmixer_max_sample_rate(void) {
    return KMIXER_MAX_SAMPLING_RATE;
}

WASM_EXPORT uint32_t kmixer_clamp_u8(int32_t x) {
    return (uint32_t)peg_u8(x);
}

WASM_EXPORT int32_t kmixer_clamp_s16(int32_t x) {
    return peg_s16(x);
}

WASM_EXPORT int32_t kmixer_clamp_s24(int32_t x) {
    return peg_s24(x);
}

/* ---- 2. PCM sample format conversions (scenario.c, private.h) ---- */

WASM_EXPORT int32_t kmixer_u8_to_s16_sample(uint32_t s) {
    return ((int32_t)(s & 0xFFU) - 128) * 256;
}

WASM_EXPORT uint32_t kmixer_s16_to_u8_sample(int32_t s) {
    return (uint32_t)peg_u8((s >> 8) + 128);
}

WASM_EXPORT int32_t kmixer_s16_to_s24_sample(int32_t s) {
    return peg_s16(s) * 256;
}

WASM_EXPORT int32_t kmixer_s24_to_s16_sample(int32_t s) {
    return peg_s16(peg_s24(s) >> 8);
}

WASM_EXPORT int32_t kmixer_s16_to_s32_sample(int32_t s) {
    return (int32_t)((uint32_t)peg_s16(s) << 16);
}

WASM_EXPORT int32_t kmixer_s32_to_s16_sample(int32_t s) {
    return s >> 16;
}

WASM_EXPORT int32_t kmixer_u8_to_s24_sample(uint32_t s) {
    return ((int32_t)(s & 0xFFU) - 128) * 65536;
}

WASM_EXPORT uint32_t kmixer_s24_to_u8_sample(int32_t s) {
    return (uint32_t)peg_u8((peg_s24(s) >> 16) + 128);
}

WASM_EXPORT int32_t kmixer_u8_to_s32_sample(uint32_t s) {
    return (int32_t)((uint32_t)((int32_t)(s & 0xFFU) - 128) << 24);
}

WASM_EXPORT uint32_t kmixer_s32_to_u8_sample(int32_t s) {
    return (uint32_t)peg_u8((s >> 24) + 128);
}

WASM_EXPORT int32_t kmixer_s24_to_s32_sample(int32_t s) {
    return (int32_t)((uint32_t)peg_s24(s) << 8);
}

WASM_EXPORT int32_t kmixer_s32_to_s24_sample(int32_t s) {
    return s >> 8;
}

WASM_EXPORT uint32_t kmixer_buf_u8_to_s16(const uint8_t *in_u8, int16_t *out_s16, uint32_t samples) {
    uint32_t i;
    if (!in_u8 || !out_s16) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        out_s16[i] = (int16_t)(((int32_t)in_u8[i] - 128) * 256);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s16_to_u8(const int16_t *in_s16, uint8_t *out_u8, uint32_t samples) {
    uint32_t i;
    if (!in_s16 || !out_u8) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        out_u8[i] = (uint8_t)peg_u8(((int32_t)in_s16[i] >> 8) + 128);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s16_to_s24_le(const int16_t *in_s16, uint8_t *out_24le, uint32_t samples) {
    uint32_t i;
    if (!in_s16 || !out_24le) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        write_s24_le(out_24le + (i * 3U), (int32_t)in_s16[i] * 256);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s24_le_to_s16(const uint8_t *in_24le, int16_t *out_s16, uint32_t samples) {
    uint32_t i;
    if (!in_24le || !out_s16) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        int32_t s = read_s24_le(in_24le + (i * 3U));
        out_s16[i] = (int16_t)peg_s16(s >> 8);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s16_to_s32(const int16_t *in_s16, int32_t *out_s32, uint32_t samples) {
    uint32_t i;
    if (!in_s16 || !out_s32) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        out_s32[i] = (int32_t)((uint32_t)(int32_t)in_s16[i] << 16);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s32_to_s16(const int32_t *in_s32, int16_t *out_s16, uint32_t samples) {
    uint32_t i;
    if (!in_s32 || !out_s16) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        out_s16[i] = (int16_t)(in_s32[i] >> 16);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_u8_to_s24_le(const uint8_t *in_u8, uint8_t *out_24le, uint32_t samples) {
    uint32_t i;
    if (!in_u8 || !out_24le) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        write_s24_le(out_24le + (i * 3U), ((int32_t)in_u8[i] - 128) * 65536);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s24_le_to_u8(const uint8_t *in_24le, uint8_t *out_u8, uint32_t samples) {
    uint32_t i;
    if (!in_24le || !out_u8) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        int32_t s = read_s24_le(in_24le + (i * 3U));
        out_u8[i] = (uint8_t)peg_u8((s >> 16) + 128);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_u8_to_s32(const uint8_t *in_u8, int32_t *out_s32, uint32_t samples) {
    uint32_t i;
    if (!in_u8 || !out_s32) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        out_s32[i] = (int32_t)((uint32_t)((int32_t)in_u8[i] - 128) << 24);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s32_to_u8(const int32_t *in_s32, uint8_t *out_u8, uint32_t samples) {
    uint32_t i;
    if (!in_s32 || !out_u8) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        out_u8[i] = (uint8_t)peg_u8((in_s32[i] >> 24) + 128);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s24_le_to_s32(const uint8_t *in_24le, int32_t *out_s32, uint32_t samples) {
    uint32_t i;
    if (!in_24le || !out_s32) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        out_s32[i] = (int32_t)((uint32_t)read_s24_le(in_24le + (i * 3U)) << 8);
    }
    return samples;
}

WASM_EXPORT uint32_t kmixer_buf_s32_to_s24_le(const int32_t *in_s32, uint8_t *out_24le, uint32_t samples) {
    uint32_t i;
    if (!in_s32 || !out_24le) {
        return 0U;
    }
    for (i = 0; i < samples; i++) {
        write_s24_le(out_24le + (i * 3U), in_s32[i] >> 8);
    }
    return samples;
}

/* ---- 3. Mono <-> Stereo up/downmix (scenario.c) ---- */

WASM_EXPORT uint32_t kmixer_buf_mono_to_stereo_s16(const int16_t *in_mono, int16_t *out_stereo, uint32_t frames) {
    uint32_t i;
    if (!in_mono || !out_stereo) {
        return 0U;
    }
    for (i = 0; i < frames; i++) {
        int16_t s = in_mono[i];
        out_stereo[i * 2U] = s;
        out_stereo[i * 2U + 1U] = s;
    }
    return frames;
}

WASM_EXPORT uint32_t kmixer_buf_stereo_to_mono_s16(const int16_t *in_stereo, int16_t *out_mono, uint32_t frames) {
    uint32_t i;
    if (!in_stereo || !out_mono) {
        return 0U;
    }
    for (i = 0; i < frames; i++) {
        int32_t l = (int32_t)in_stereo[i * 2U];
        int32_t r = (int32_t)in_stereo[i * 2U + 1U];
        out_mono[i] = (int16_t)((l + r) >> 1);
    }
    return frames;
}

WASM_EXPORT uint32_t kmixer_buf_mono_to_stereo_u8(const uint8_t *in_mono, uint8_t *out_stereo, uint32_t frames) {
    uint32_t i;
    if (!in_mono || !out_stereo) {
        return 0U;
    }
    for (i = 0; i < frames; i++) {
        uint8_t s = in_mono[i];
        out_stereo[i * 2U] = s;
        out_stereo[i * 2U + 1U] = s;
    }
    return frames;
}

WASM_EXPORT uint32_t kmixer_buf_stereo_to_mono_u8(const uint8_t *in_stereo, uint8_t *out_mono, uint32_t frames) {
    uint32_t i;
    if (!in_stereo || !out_mono) {
        return 0U;
    }
    for (i = 0; i < frames; i++) {
        int32_t l = (int32_t)in_stereo[i * 2U];
        int32_t r = (int32_t)in_stereo[i * 2U + 1U];
        out_mono[i] = (uint8_t)((l + r) >> 1);
    }
    return frames;
}

/* ---- 4. Saturating multi-stream integer mixer (private.h PEG16) ---- */

WASM_EXPORT void kmixer_mix_clear(int32_t *accum, uint32_t frames, uint32_t channels) {
    if (!accum || frames == 0U || channels == 0U) {
        return;
    }
    kmixer_zero_i32(accum, frames * channels);
}

WASM_EXPORT uint32_t kmixer_mix_add_s16(
    int32_t *accum,
    const int16_t *src,
    uint32_t frames,
    uint32_t src_channels,
    uint32_t dst_channels,
    int32_t gain_l_q16,
    int32_t gain_r_q16
) {
    uint32_t i;
    if (!accum || !src || frames == 0U) {
        return 0U;
    }
    if (src_channels == 1U && dst_channels == 2U) {
        for (i = 0; i < frames; i++) {
            int32_t s = (int32_t)src[i];
            accum[i * 2U] += mul_q16(s, gain_l_q16);
            accum[i * 2U + 1U] += mul_q16(s, gain_r_q16);
        }
        return frames;
    }
    if (src_channels == 2U && dst_channels == 2U) {
        for (i = 0; i < frames; i++) {
            int32_t l = (int32_t)src[i * 2U];
            int32_t r = (int32_t)src[i * 2U + 1U];
            accum[i * 2U] += mul_q16(l, gain_l_q16);
            accum[i * 2U + 1U] += mul_q16(r, gain_r_q16);
        }
        return frames;
    }
    if (src_channels == 1U && dst_channels == 1U) {
        for (i = 0; i < frames; i++) {
            accum[i] += mul_q16((int32_t)src[i], gain_l_q16);
        }
        return frames;
    }
    if (src_channels == 2U && dst_channels == 1U) {
        for (i = 0; i < frames; i++) {
            int32_t l = mul_q16((int32_t)src[i * 2U], gain_l_q16);
            int32_t r = mul_q16((int32_t)src[i * 2U + 1U], gain_r_q16);
            accum[i] += (l + r) >> 1;
        }
        return frames;
    }
    return 0U;
}

WASM_EXPORT uint32_t kmixer_mix_finalize_s16(
    const int32_t *accum,
    int16_t *out_s16,
    uint32_t frames,
    uint32_t channels
) {
    uint32_t total;
    uint32_t i;
    uint32_t clips = 0U;
    if (!accum || !out_s16 || frames == 0U || channels == 0U) {
        return 0U;
    }
    total = frames * channels;
    for (i = 0; i < total; i++) {
        int32_t v = accum[i];
        if (v < KMIXER_PEG16_MIN) {
            v = KMIXER_PEG16_MIN;
            clips++;
        } else if (v > KMIXER_PEG16_MAX) {
            v = KMIXER_PEG16_MAX;
            clips++;
        }
        out_s16[i] = (int16_t)v;
    }
    return clips;
}

/*
 * Mixes num_streams interleaved stereo int16 streams into out_stereo using
 * per-stream 16.16 fixed-point L/R gains. Processes in static chunks of up
 * to KMIXER_MAX_ACCUM_FRAMES frames so there is no stack bloat or heap usage.
 * Returns the total number of clamped (clipped) output samples.
 */
WASM_EXPORT uint32_t kmixer_mix_streams_s16(
    const uint32_t *stream_ptrs,
    const int32_t *gains_l_q16,
    const int32_t *gains_r_q16,
    uint32_t num_streams,
    uint32_t frames,
    int16_t *out_stereo
) {
    uint32_t offset = 0U;
    uint32_t clips = 0U;
    if (!stream_ptrs || !gains_l_q16 || !gains_r_q16 || !out_stereo) {
        return 0U;
    }
    while (offset < frames) {
        uint32_t chunk = frames - offset;
        uint32_t s;
        if (chunk > KMIXER_MAX_ACCUM_FRAMES) {
            chunk = KMIXER_MAX_ACCUM_FRAMES;
        }
        kmixer_zero_i32(g_accum, chunk * 2U);
        for (s = 0; s < num_streams; s++) {
            const int16_t *src = (const int16_t *)(uintptr_t)stream_ptrs[s];
            if (!src) {
                continue;
            }
            kmixer_mix_add_s16(
                g_accum,
                src + (offset * 2U),
                chunk,
                2U,
                2U,
                gains_l_q16[s],
                gains_r_q16[s]
            );
        }
        clips += kmixer_mix_finalize_s16(g_accum, out_stereo + (offset * 2U), chunk, 2U);
        offset += chunk;
    }
    return clips;
}

/* ---- 5. Linear interpolation SRC (src.c SrcMix_Linear / SrcMix_StereoLinear) ---- */

WASM_EXPORT uint32_t kmixer_src_step_q16(uint32_t in_rate, uint32_t out_rate) {
    if (out_rate == 0U || in_rate == 0U) {
        return 0U;
    }
    return (uint32_t)(((uint64_t)in_rate << 16) / (uint64_t)out_rate);
}

WASM_EXPORT uint32_t kmixer_src_linear_step_s16(
    const int16_t *in_pcm,
    uint32_t in_frames,
    int16_t *out_pcm,
    uint32_t max_out_frames,
    uint32_t channels,
    uint32_t step_q16,
    uint32_t phase_q16,
    uint32_t *out_phase_q16
) {
    uint32_t out_idx = 0U;
    uint32_t phase = phase_q16;
    if (!in_pcm || !out_pcm || in_frames == 0U || max_out_frames == 0U || step_q16 == 0U) {
        if (out_phase_q16) {
            *out_phase_q16 = phase_q16;
        }
        return 0U;
    }
    if (channels != 1U && channels != 2U) {
        if (out_phase_q16) {
            *out_phase_q16 = phase_q16;
        }
        return 0U;
    }
    while (out_idx < max_out_frames) {
        uint32_t idx = phase >> 16;
        uint32_t frac = phase & KMIXER_Q16_MASK;
        uint32_t next_idx;
        if (idx >= in_frames) {
            break;
        }
        next_idx = idx + 1U;
        if (next_idx >= in_frames) {
            next_idx = in_frames - 1U;
        }
        if (channels == 1U) {
            int32_t s0 = (int32_t)in_pcm[idx];
            int32_t s1 = (int32_t)in_pcm[next_idx];
            int32_t diff = s1 - s0;
            int32_t interp = s0 + (int32_t)(((int64_t)diff * (int64_t)frac) >> 16);
            out_pcm[out_idx] = (int16_t)peg_s16(interp);
        } else {
            int32_t l0 = (int32_t)in_pcm[idx * 2U];
            int32_t l1 = (int32_t)in_pcm[next_idx * 2U];
            int32_t r0 = (int32_t)in_pcm[idx * 2U + 1U];
            int32_t r1 = (int32_t)in_pcm[next_idx * 2U + 1U];
            int32_t l = l0 + (int32_t)(((int64_t)(l1 - l0) * (int64_t)frac) >> 16);
            int32_t r = r0 + (int32_t)(((int64_t)(r1 - r0) * (int64_t)frac) >> 16);
            out_pcm[out_idx * 2U] = (int16_t)peg_s16(l);
            out_pcm[out_idx * 2U + 1U] = (int16_t)peg_s16(r);
        }
        out_idx++;
        phase += step_q16;
    }
    if (out_phase_q16) {
        *out_phase_q16 = phase;
    }
    return out_idx;
}

WASM_EXPORT uint32_t kmixer_src_linear_s16(
    const int16_t *in_pcm,
    uint32_t in_frames,
    int16_t *out_pcm,
    uint32_t max_out_frames,
    uint32_t channels,
    uint32_t in_rate,
    uint32_t out_rate,
    uint32_t phase_q16,
    uint32_t *out_phase_q16
) {
    uint32_t step_q16 = kmixer_src_step_q16(in_rate, out_rate);
    return kmixer_src_linear_step_s16(
        in_pcm,
        in_frames,
        out_pcm,
        max_out_frames,
        channels,
        step_q16,
        phase_q16,
        out_phase_q16
    );
}

/* ---- 6. Channel peak meter, RMS energy, and silence detection ---- */

WASM_EXPORT uint32_t kmixer_peak_s16(
    const int16_t *pcm,
    uint32_t frames,
    uint32_t channels,
    uint32_t channel_index
) {
    uint32_t i;
    uint32_t peak = 0U;
    if (!pcm || frames == 0U || channels == 0U || channel_index >= channels) {
        return 0U;
    }
    for (i = 0; i < frames; i++) {
        int32_t s = (int32_t)pcm[i * channels + channel_index];
        uint32_t a = (s < 0) ? (uint32_t)(-s) : (uint32_t)s;
        if (a > peak) {
            peak = a;
        }
    }
    return peak;
}

WASM_EXPORT uint32_t kmixer_rms_s16(
    const int16_t *pcm,
    uint32_t frames,
    uint32_t channels,
    uint32_t channel_index
) {
    uint32_t i;
    uint64_t sum_sq = 0ULL;
    uint64_t mean_sq;
    if (!pcm || frames == 0U || channels == 0U || channel_index >= channels) {
        return 0U;
    }
    for (i = 0; i < frames; i++) {
        int32_t s = (int32_t)pcm[i * channels + channel_index];
        int64_t sq = (int64_t)s * (int64_t)s;
        sum_sq += (uint64_t)sq;
    }
    mean_sq = sum_sq / (uint64_t)frames;
    return isqrt_u64(mean_sq);
}

WASM_EXPORT uint32_t kmixer_is_silence_s16(
    const int16_t *pcm,
    uint32_t frames,
    uint32_t channels,
    uint32_t threshold
) {
    uint32_t total;
    uint32_t i;
    if (!pcm || frames == 0U || channels == 0U) {
        return 1U;
    }
    total = frames * channels;
    for (i = 0; i < total; i++) {
        int32_t s = (int32_t)pcm[i];
        uint32_t a = (s < 0) ? (uint32_t)(-s) : (uint32_t)s;
        if (a > threshold) {
            return 0U;
        }
    }
    return 1U;
}

/* ---- 7. 1-pole IIR volume ramping helper (mix.c anti-click smoothing) ---- */

/*
 * Advances a 16.16 fixed-point gain toward target_q16:
 *   next = current + ((target - current) * coeff_q16) >> 16
 * Guarantees at least a 1-unit step when delta != 0 and coeff_q16 != 0 so
 * integer truncation cannot stall the ramp just short of target_q16.
 */
WASM_EXPORT int32_t kmixer_ramp_step_q16(int32_t current_q16, int32_t target_q16, uint32_t coeff_q16) {
    int64_t diff = (int64_t)target_q16 - (int64_t)current_q16;
    int32_t step;
    if (diff == 0 || coeff_q16 == 0U) {
        return current_q16;
    }
    if (coeff_q16 >= (uint32_t)KMIXER_Q16_ONE) {
        return target_q16;
    }
    step = (int32_t)((diff * (int64_t)coeff_q16) >> 16);
    if (step == 0) {
        return (diff > 0) ? (current_q16 + 1) : (current_q16 - 1);
    }
    if (diff > 0 && current_q16 + step > target_q16) {
        return target_q16;
    }
    if (diff < 0 && current_q16 + step < target_q16) {
        return target_q16;
    }
    return current_q16 + step;
}

WASM_EXPORT uint32_t kmixer_apply_ramp_s16(
    const int16_t *in_pcm,
    int16_t *out_pcm,
    uint32_t frames,
    uint32_t channels,
    int32_t current_q16,
    int32_t target_q16,
    uint32_t coeff_q16,
    int32_t *out_gain_q16
) {
    uint32_t i;
    uint32_t c;
    int32_t gain = current_q16;
    if (!in_pcm || !out_pcm || frames == 0U || channels == 0U) {
        if (out_gain_q16) {
            *out_gain_q16 = current_q16;
        }
        return 0U;
    }
    for (i = 0; i < frames; i++) {
        gain = kmixer_ramp_step_q16(gain, target_q16, coeff_q16);
        for (c = 0; c < channels; c++) {
            uint32_t idx = i * channels + c;
            int32_t s = mul_q16((int32_t)in_pcm[idx], gain);
            out_pcm[idx] = (int16_t)peg_s16(s);
        }
    }
    if (out_gain_q16) {
        *out_gain_q16 = gain;
    }
    return frames;
}

WASM_EXPORT uint32_t kmixer_apply_ramp_stereo_s16(
    const int16_t *in_stereo,
    int16_t *out_stereo,
    uint32_t frames,
    int32_t cur_l_q16,
    int32_t tgt_l_q16,
    int32_t cur_r_q16,
    int32_t tgt_r_q16,
    uint32_t coeff_q16,
    int32_t *out_l_q16,
    int32_t *out_r_q16
) {
    uint32_t i;
    int32_t gl = cur_l_q16;
    int32_t gr = cur_r_q16;
    if (!in_stereo || !out_stereo || frames == 0U) {
        if (out_l_q16) {
            *out_l_q16 = cur_l_q16;
        }
        if (out_r_q16) {
            *out_r_q16 = cur_r_q16;
        }
        return 0U;
    }
    for (i = 0; i < frames; i++) {
        gl = kmixer_ramp_step_q16(gl, tgt_l_q16, coeff_q16);
        gr = kmixer_ramp_step_q16(gr, tgt_r_q16, coeff_q16);
        out_stereo[i * 2U] = (int16_t)peg_s16(mul_q16((int32_t)in_stereo[i * 2U], gl));
        out_stereo[i * 2U + 1U] = (int16_t)peg_s16(mul_q16((int32_t)in_stereo[i * 2U + 1U], gr));
    }
    if (out_l_q16) {
        *out_l_q16 = gl;
    }
    if (out_r_q16) {
        *out_r_q16 = gr;
    }
    return frames;
}
