/*
 * Modern Windows xaudio2_9.dll (XAudio2 engine, voice graph, buffer queue,
 * audio math, and software PCM mixer) ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows XAudio2 SDK contract (xaudio2.h, xaudio2fx.h, mmreg.h, winerror.h):
 *       XAUDIO2_MAX_BUFFER_BYTES, XAUDIO2_MAX_QUEUED_BUFFERS (64),
 *       XAUDIO2_MAX_AUDIO_CHANNELS (64), XAUDIO2_MIN_SAMPLE_RATE (1000),
 *       XAUDIO2_MAX_SAMPLE_RATE (200000), XAUDIO2_MAX_VOLUME_LEVEL (2^24),
 *       XAUDIO2_MIN_FREQ_RATIO (1/1024), XAUDIO2_MAX_FREQ_RATIO (1024),
 *       XAUDIO2_MAX_FILTER_ONEOVERQ (1.5), XAUDIO2_MAX_FILTER_FREQUENCY (1.0),
 *       XAUDIO2_MAX_LOOP_COUNT (254), XAUDIO2_LOOP_INFINITE (255),
 *       XAUDIO2_END_OF_STREAM (0x0040), XAUDIO2_PLAY_TAILS (0x0020),
 *       XAUDIO2_SEND_USEFILTER (0x0080), XAUDIO2_FILTER_TYPE,
 *       XAUDIO2_FILTER_PARAMETERS, XAUDIO2_BUFFER, XAUDIO2_VOICE_STATE,
 *       XAUDIO2_VOICE_DETAILS, XAUDIO2_PERFORMANCE_DATA,
 *       XAudio2DecibelsToAmplitudeRatio, XAudio2AmplitudeRatioToDecibels,
 *       XAudio2SemitonesToFrequencyRatio, XAudio2FrequencyRatioToSemitones,
 *       XAudio2CutoffFrequencyToRadians, XAudio2RadiansToCutoffFrequency,
 *       XAudio2CutoffFrequencyToOnePoleCoefficient,
 *       XAUDIO2_E_INVALID_CALL (0x88960001),
 *       XAUDIO2_E_XMA_DECODER_ERROR (0x88960002),
 *       XAUDIO2_E_XAPO_CREATION_FAILED (0x88960003),
 *       XAUDIO2_E_DEVICE_INVALIDATED (0x88960004),
 *       S_OK, S_FALSE, E_INVALIDARG, E_POINTER, E_OUTOFMEMORY, E_FAIL.
 *   - Repo overlapping contract:
 *       rust/crates/vibe-win/src/directx_legacy/dsound_xaudio2.rs
 *         (XAudio2Engine, mastering/submix/source voices, buffer queue,
 *          LoopCount/PlayBegin/PlayLength, gain matrices, f32 mixdown).
 *   - Freestanding IEEE-754 single-precision math implementations (zero libm).
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit scalar parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / COM / XAudio2 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t UINT32;
typedef int32_t  INT32;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int32_t  HRESULT;
typedef uint64_t UINT64;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT / XAudio2 error codes (winerror.h, xaudio2.h) ---- */

#define S_OK                            ((HRESULT)0x00000000)
#define S_FALSE                         ((HRESULT)0x00000001)
#define E_POINTER                       ((HRESULT)0x80004003)
#define E_FAIL                          ((HRESULT)0x80004005)
#define E_OUTOFMEMORY                   ((HRESULT)0x8007000E)
#define E_INVALIDARG                    ((HRESULT)0x80070057)

#define XAUDIO2_E_INVALID_CALL          ((HRESULT)0x88960001)
#define XAUDIO2_E_XMA_DECODER_ERROR     ((HRESULT)0x88960002)
#define XAUDIO2_E_XAPO_CREATION_FAILED  ((HRESULT)0x88960003)
#define XAUDIO2_E_DEVICE_INVALIDATED    ((HRESULT)0x88960004)

/* ---- Wave format tags (mmreg.h) ---- */

#define WAVE_FORMAT_PCM                 0x0001u
#define WAVE_FORMAT_IEEE_FLOAT          0x0003u
#define WAVE_FORMAT_EXTENSIBLE          0xFFFEu

/* ---- XAudio2 constants (xaudio2.h) ---- */

#define XAUDIO2_MAX_BUFFER_BYTES        0x80000000u
#define XAUDIO2_MAX_QUEUED_BUFFERS      64u
#define XAUDIO2_MAX_BUFFERS_SYSTEM      2u
#define XAUDIO2_MAX_AUDIO_CHANNELS      64u
#define XAUDIO2_MIN_SAMPLE_RATE         1000u
#define XAUDIO2_MAX_SAMPLE_RATE         200000u
#define XAUDIO2_MAX_VOLUME_LEVEL        16777216.0f
#define XAUDIO2_MIN_FREQ_RATIO          (1.0f / 1024.0f)
#define XAUDIO2_MAX_FREQ_RATIO          1024.0f
#define XAUDIO2_DEFAULT_FREQ_RATIO      2.0f
#define XAUDIO2_MAX_FILTER_ONEOVERQ     1.5f
#define XAUDIO2_MAX_FILTER_FREQUENCY    1.0f
#define XAUDIO2_MAX_LOOP_COUNT          254u
#define XAUDIO2_LOOP_INFINITE           255u
#define XAUDIO2_COMMIT_NOW              0u
#define XAUDIO2_COMMIT_ALL              0u
#define XAUDIO2_INVALID_OPSET           0xFFFFFFFFu
#define XAUDIO2_NO_LOOP_REGION          0u
#define XAUDIO2_DEFAULT_CHANNELS        0u
#define XAUDIO2_DEFAULT_SAMPLERATE      0u
#define XAUDIO2_QUANTUM_NUMERATOR       1u
#define XAUDIO2_QUANTUM_DENOMINATOR     100u

#define XAUDIO2_VOICE_NOPITCH           0x0002u
#define XAUDIO2_VOICE_NOSRC             0x0004u
#define XAUDIO2_VOICE_USEFILTER         0x0008u
#define XAUDIO2_PLAY_TAILS              0x0020u
#define XAUDIO2_END_OF_STREAM           0x0040u
#define XAUDIO2_SEND_USEFILTER          0x0080u
#define XAUDIO2_VOICE_NOSAMPLESPLAYED   0x0100u

#define XAUDIO2_DEFAULT_FILTER_FREQUENCY 1.0f
#define XAUDIO2_DEFAULT_FILTER_ONEOVERQ  1.0f

#define XAUDIO2_FILTER_LOWPASS          0u
#define XAUDIO2_FILTER_BANDPASS         1u
#define XAUDIO2_FILTER_HIGHPASS         2u
#define XAUDIO2_FILTER_NOTCH            3u
#define XAUDIO2_FILTER_LOWPASS_ONEPOLE  4u
#define XAUDIO2_FILTER_HIGHPASS_ONEPOLE 5u

#define XAUDIO2_ENGINE_VERSION          0x00020009u

/* ---- Static pool bounds ---- */

#define XA2_MAX_ENGINES                 4u
#define XA2_MAX_MASTERING_VOICES        4u
#define XA2_MAX_SUBMIX_VOICES           16u
#define XA2_MAX_SOURCE_VOICES           64u
#define XA2_MAX_INTERNAL_CHANNELS       8u
#define XA2_MAX_SENDS                   4u
#define XA2_MAX_EFFECTS                 4u
#define XA2_MAX_MIX_BLOCK               256u
#define XA2_SCRATCH_BYTES               (64u * 1024u)

#define XA2_HANDLE_KIND_SHIFT           16u
#define XA2_HANDLE_INDEX_MASK           0x0000FFFFu
#define XA2_KIND_ENGINE                 0x0001u
#define XA2_KIND_MASTERING              0x0002u
#define XA2_KIND_SUBMIX                 0x0003u
#define XA2_KIND_SOURCE                 0x0004u

/* ---- Public SDK structures ---- */

#pragma pack(push, 1)
typedef struct {
    WORD  wFormatTag;
    WORD  nChannels;
    DWORD nSamplesPerSec;
    DWORD nAvgBytesPerSec;
    WORD  nBlockAlign;
    WORD  wBitsPerSample;
    WORD  cbSize;
} WAVEFORMATEX;
#pragma pack(pop)

typedef struct {
    UINT32      Flags;
    UINT32      AudioBytes;
    const BYTE *pAudioData;
    UINT32      PlayBegin;
    UINT32      PlayLength;
    UINT32      LoopBegin;
    UINT32      LoopLength;
    UINT32      LoopCount;
    void       *pContext;
} XAUDIO2_BUFFER;

_Static_assert(sizeof(XAUDIO2_BUFFER) == 36, "XAUDIO2_BUFFER must be 36 bytes on wasm32");

typedef struct {
    void   *pCurrentBufferContext;
    UINT32  BuffersQueued;
    UINT64  SamplesPlayed;
} XAUDIO2_VOICE_STATE;

_Static_assert(sizeof(XAUDIO2_VOICE_STATE) == 16, "XAUDIO2_VOICE_STATE must be 16 bytes on wasm32");

typedef struct {
    UINT32 CreationFlags;
    UINT32 ActiveFlags;
    UINT32 InputChannels;
    UINT32 InputSampleRate;
} XAUDIO2_VOICE_DETAILS;

_Static_assert(sizeof(XAUDIO2_VOICE_DETAILS) == 16, "XAUDIO2_VOICE_DETAILS must be 16 bytes");

typedef struct {
    UINT32 Type;
    float  Frequency;
    float  OneOverQ;
} XAUDIO2_FILTER_PARAMETERS;

_Static_assert(sizeof(XAUDIO2_FILTER_PARAMETERS) == 12, "XAUDIO2_FILTER_PARAMETERS must be 12 bytes");

typedef struct {
    UINT64 AudioCyclesSinceLastQuery;
    UINT64 TotalCyclesSinceLastQuery;
    UINT32 MinimumCyclesPerQuantum;
    UINT32 MaximumCyclesPerQuantum;
    UINT32 MemoryUsageInBytes;
    UINT32 CurrentLatencyInSamples;
    UINT32 GlitchesSinceEngineStarted;
    UINT32 ActiveSourceVoiceCount;
    UINT32 TotalSourceVoiceCount;
    UINT32 ActiveSubmixVoiceCount;
    UINT32 ActiveResamplerCount;
    UINT32 ActiveMatrixMixCount;
    UINT32 ActiveXmaSourceVoices;
    UINT32 ActiveXmaStreams;
} XAUDIO2_PERFORMANCE_DATA;

_Static_assert(sizeof(XAUDIO2_PERFORMANCE_DATA) == 64, "XAUDIO2_PERFORMANCE_DATA must be 64 bytes");

/* ---- Freestanding memory helpers (zero libc imports) ---- */

static void xa2_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    while (n--) {
        *p++ = val;
    }
}

static void xa2_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
}

/* ---- Freestanding IEEE-754 single-precision math (zero libm imports) ---- */

#define XA2_PI      3.14159265358979323846
#define XA2_TWO_PI  6.28318530717958647692
#define XA2_HALF_PI 1.57079632679489661923
#define XA2_LN2     0.69314718055994530942
#define XA2_INV_LN2 1.44269504088896340736
#define XA2_LN10    2.30258509299404568402
#define XA2_LOG10_2 0.30102999566398119521
#define XA2_LOG2_10 3.32192809488736234787
#define XA2_FLT_MAX 3.402823466e+38f

typedef union {
    float    f;
    uint32_t u;
} xa2_f32u;

typedef union {
    double   d;
    uint64_t u;
} xa2_f64u;

static int xa2_isnan_f(float x) {
    xa2_f32u v;
    v.f = x;
    return ((v.u & 0x7F800000u) == 0x7F800000u) && ((v.u & 0x007FFFFFu) != 0);
}

static int xa2_isinf_f(float x) {
    xa2_f32u v;
    v.f = x;
    return (v.u & 0x7FFFFFFFu) == 0x7F800000u;
}

static float xa2_fabsf(float x) {
    xa2_f32u v;
    v.f = x;
    v.u &= 0x7FFFFFFFu;
    return v.f;
}

static double xa2_floord(double x) {
    int64_t i = (int64_t)x;
    if ((double)i > x) {
        i -= 1;
    }
    return (double)i;
}

static float xa2_clampf(float x, float lo, float hi) {
    if (x < lo) return lo;
    if (x > hi) return hi;
    return x;
}

static double xa2_sqrtd(double x) {
    double r;
    int i;
    if (x <= 0.0) return 0.0;
    xa2_f64u v;
    v.d = x;
    v.u = (v.u >> 1) + 0x1FF8000000000000ULL;
    r = v.d;
    for (i = 0; i < 6; i++) {
        r = 0.5 * (r + x / r);
    }
    return r;
}

/* exp2(x) in double precision using range reduction + Taylor series */
static double xa2_exp2d(double x) {
    double k_d;
    int64_t k;
    double f;
    double t;
    double term;
    double sum;
    int n;

    if (x >= 128.0) {
        return 1e39;
    }
    if (x <= -150.0) {
        return 0.0;
    }

    k_d = xa2_floord(x + 0.5);
    k = (int64_t)k_d;
    f = x - k_d;
    t = f * XA2_LN2;

    term = 1.0;
    sum = 1.0;
    for (n = 1; n <= 12; n++) {
        term *= t / (double)n;
        sum += term;
    }

    /* Scale by 2^k via IEEE-754 exponent field */
    if (k >= -1022 && k <= 1023) {
        xa2_f64u scale;
        scale.u = (uint64_t)(k + 1023) << 52;
        return sum * scale.d;
    }
    while (k > 1023) {
        xa2_f64u scale;
        scale.u = (uint64_t)(1023 + 1023) << 52;
        sum *= scale.d;
        k -= 1023;
    }
    while (k < -1022) {
        xa2_f64u scale;
        scale.u = (uint64_t)(1) << 52;
        sum *= scale.d;
        k += 1022;
    }
    {
        xa2_f64u scale;
        scale.u = (uint64_t)(k + 1023) << 52;
        return sum * scale.d;
    }
}

/* exp(x) in double precision */
static double xa2_expd(double x) {
    return xa2_exp2d(x * XA2_INV_LN2);
}

/* log2(x) for x > 0 in double precision using exponent extraction + atanh series */
static double xa2_log2d(double x) {
    xa2_f64u v;
    int64_t exp_bits;
    double m;
    double u;
    double u2;
    double term;
    double sum;
    int n;

    if (x <= 0.0) {
        return -1e39;
    }
    v.d = x;
    exp_bits = (int64_t)((v.u >> 52) & 0x7FFu) - 1023;
    /* Normalize mantissa into [1, 2) */
    v.u = (v.u & 0x000FFFFFFFFFFFFFULL) | 0x3FF0000000000000ULL;
    m = v.d;
    /* Center around sqrt(2) for faster convergence */
    if (m > 1.4142135623730951) {
        m *= 0.5;
        exp_bits += 1;
    }
    u = (m - 1.0) / (m + 1.0);
    u2 = u * u;
    term = u;
    sum = u;
    for (n = 3; n <= 19; n += 2) {
        term *= u2;
        sum += term / (double)n;
    }
    return (double)exp_bits + (2.0 * sum) * XA2_INV_LN2;
}

static double xa2_log10d(double x) {
    return xa2_log2d(x) * XA2_LOG10_2;
}

/* sin(x) in double precision with range reduction to [-pi/2, pi/2] */
static double xa2_sind(double x) {
    double k_d;
    int64_t k;
    double r;
    double r2;
    double term;
    double sum;
    int n;
    int neg = 0;

    if (x < 0.0) {
        x = -x;
        neg = 1;
    }
    k_d = xa2_floord(x / XA2_PI + 0.5);
    k = (int64_t)k_d;
    r = x - k_d * XA2_PI;
    if (k & 1) {
        neg = !neg;
    }
    r2 = r * r;
    term = r;
    sum = r;
    for (n = 1; n <= 8; n++) {
        term *= -r2 / (double)((2 * n) * (2 * n + 1));
        sum += term;
    }
    return neg ? -sum : sum;
}

/* asin(x) for x in [-1, 1] using atan(x / sqrt(1 - x*x)) */
static double xa2_asind(double x) {
    double s;
    double a;
    int neg = 0;
    int inv = 0;
    double a2;
    double term;
    double sum;
    int n;

    if (x >= 1.0) return XA2_HALF_PI;
    if (x <= -1.0) return -XA2_HALF_PI;
    if (x < 0.0) {
        x = -x;
        neg = 1;
    }
    s = xa2_sqrtd(1.0 - x * x);
    if (s <= 0.0) {
        return neg ? -XA2_HALF_PI : XA2_HALF_PI;
    }
    a = x / s;
    if (a > 1.0) {
        a = 1.0 / a;
        inv = 1;
    }
    /* Reduce further using atan(a) = pi/6 + atan((sqrt(3)*a - 1)/(sqrt(3) + a)) */
    if (a > 0.2679491924311227) {
        const double s3 = 1.7320508075688772;
        double u = (s3 * a - 1.0) / (s3 + a);
        double u2 = u * u;
        term = u;
        sum = u;
        for (n = 3; n <= 19; n += 2) {
            term *= -u2;
            sum += term / (double)n;
        }
        sum += XA2_PI / 6.0;
    } else {
        a2 = a * a;
        term = a;
        sum = a;
        for (n = 3; n <= 19; n += 2) {
            term *= -a2;
            sum += term / (double)n;
        }
    }
    if (inv) {
        sum = XA2_HALF_PI - sum;
    }
    return neg ? -sum : sum;
}

/* ---- Exported XAudio2 math helpers (xaudio2.h inline formulas) ---- */

WASM_EXPORT float XAudio2DecibelsToAmplitudeRatio(float Decibels) {
    if (xa2_isnan_f(Decibels)) {
        return Decibels;
    }
    return (float)xa2_exp2d((double)Decibels * (XA2_LOG2_10 / 20.0));
}

WASM_EXPORT float XAudio2AmplitudeRatioToDecibels(float Volume) {
    if (Volume == 0.0f) {
        return -XA2_FLT_MAX;
    }
    if (xa2_isnan_f(Volume)) {
        return Volume;
    }
    if (Volume < 0.0f) {
        xa2_f32u nanv;
        nanv.u = 0x7FC00000u;
        return nanv.f;
    }
    return (float)(20.0 * xa2_log10d((double)Volume));
}

WASM_EXPORT float XAudio2SemitonesToFrequencyRatio(float Semitones) {
    if (xa2_isnan_f(Semitones)) {
        return Semitones;
    }
    return (float)xa2_exp2d((double)Semitones / 12.0);
}

WASM_EXPORT float XAudio2FrequencyRatioToSemitones(float FrequencyRatio) {
    if (xa2_isnan_f(FrequencyRatio)) {
        return FrequencyRatio;
    }
    if (FrequencyRatio <= 0.0f) {
        return -XA2_FLT_MAX;
    }
    return (float)(39.86313713864835 * xa2_log10d((double)FrequencyRatio));
}

WASM_EXPORT float XAudio2CutoffFrequencyToRadians(float CutoffFrequency, UINT32 SampleRate) {
    double sr = (double)SampleRate;
    if (SampleRate == 0u) {
        return 1.0f;
    }
    if ((double)CutoffFrequency * 6.0 >= sr) {
        return XAUDIO2_MAX_FILTER_FREQUENCY;
    }
    return (float)(2.0 * xa2_sind(XA2_PI * (double)CutoffFrequency / sr));
}

WASM_EXPORT float XAudio2RadiansToCutoffFrequency(float Radians, float SampleRate) {
    double r = (double)Radians * 0.5;
    if (r > 1.0) r = 1.0;
    if (r < -1.0) r = -1.0;
    return (float)((double)SampleRate * xa2_asind(r) / XA2_PI);
}

WASM_EXPORT float XAudio2CutoffFrequencyToOnePoleCoefficient(float CutoffFrequency, UINT32 SampleRate) {
    double sr = (double)SampleRate;
    if (SampleRate == 0u || (double)CutoffFrequency >= sr) {
        return 1.0f;
    }
    return (float)(1.0 - xa2_expd(-XA2_TWO_PI * (double)CutoffFrequency / sr));
}

/* ---- Internal voice graph state ---- */

typedef struct {
    BOOL    in_use;
    UINT32  flags;
    BOOL    running;
    UINT32  mastering_handle;
    UINT32  frames_mixed_total;
    UINT32  operation_set;
    UINT32  glitches;
} xa2_engine_t;

typedef struct {
    UINT32 h_dest;
    UINT32 send_flags;
    UINT32 src_channels;
    UINT32 dst_channels;
    float  matrix[XA2_MAX_INTERNAL_CHANNELS * XA2_MAX_INTERNAL_CHANNELS];
    XAUDIO2_FILTER_PARAMETERS filter;
    float  filter_low[XA2_MAX_INTERNAL_CHANNELS];
    float  filter_band[XA2_MAX_INTERNAL_CHANNELS];
} xa2_send_t;

typedef struct {
    BOOL   in_use;
    UINT32 engine_idx;
    UINT32 creation_flags;
    UINT32 channels;
    UINT32 sample_rate;
    float  volume;
    float  channel_volumes[XA2_MAX_INTERNAL_CHANNELS];
    XAUDIO2_FILTER_PARAMETERS filter;
    float  filter_low[XA2_MAX_INTERNAL_CHANNELS];
    float  filter_band[XA2_MAX_INTERNAL_CHANNELS];
    BOOL   effect_enabled[XA2_MAX_EFFECTS];
    UINT32 effect_count;
} xa2_mastering_t;

typedef struct {
    BOOL   in_use;
    UINT32 engine_idx;
    UINT32 creation_flags;
    UINT32 channels;
    UINT32 sample_rate;
    UINT32 processing_stage;
    float  volume;
    float  channel_volumes[XA2_MAX_INTERNAL_CHANNELS];
    XAUDIO2_FILTER_PARAMETERS filter;
    float  filter_low[XA2_MAX_INTERNAL_CHANNELS];
    float  filter_band[XA2_MAX_INTERNAL_CHANNELS];
    UINT32 send_count;
    xa2_send_t sends[XA2_MAX_SENDS];
    BOOL   effect_enabled[XA2_MAX_EFFECTS];
    UINT32 effect_count;
    float  mix_buf[XA2_MAX_MIX_BLOCK * XA2_MAX_INTERNAL_CHANNELS];
} xa2_submix_t;

typedef struct {
    UINT32      flags;
    UINT32      audio_bytes;
    const BYTE *audio_data;
    UINT32      play_begin;
    UINT32      play_length;
    UINT32      loop_begin;
    UINT32      loop_length;
    UINT32      loop_count;
    UINT32      loops_remaining;
    double      cursor_frames;
    void       *context;
} xa2_queued_buf_t;

typedef struct {
    BOOL   in_use;
    UINT32 engine_idx;
    UINT32 creation_flags;
    WORD   format_tag;
    WORD   bits_per_sample;
    WORD   block_align;
    UINT32 channels;
    UINT32 sample_rate;
    float  volume;
    float  channel_volumes[XA2_MAX_INTERNAL_CHANNELS];
    float  frequency_ratio;
    float  max_frequency_ratio;
    BOOL   started;
    BOOL   end_of_stream;
    UINT64 samples_played;
    XAUDIO2_FILTER_PARAMETERS filter;
    float  filter_low[XA2_MAX_INTERNAL_CHANNELS];
    float  filter_band[XA2_MAX_INTERNAL_CHANNELS];
    UINT32 send_count;
    xa2_send_t sends[XA2_MAX_SENDS];
    BOOL   effect_enabled[XA2_MAX_EFFECTS];
    UINT32 effect_count;
    /* FIFO ring buffer queue */
    xa2_queued_buf_t queue[XAUDIO2_MAX_QUEUED_BUFFERS];
    UINT32 q_head;
    UINT32 q_count;
} xa2_source_t;

/* Static pools (zero heap) */
static xa2_engine_t    g_engines[XA2_MAX_ENGINES];
static xa2_mastering_t g_mastering[XA2_MAX_MASTERING_VOICES];
static xa2_submix_t    g_submixes[XA2_MAX_SUBMIX_VOICES];
static xa2_source_t    g_sources[XA2_MAX_SOURCE_VOICES];
static BYTE            g_scratch[XA2_SCRATCH_BYTES];
static HRESULT         g_last_error = S_OK;
static UINT64          g_total_frames_mixed = 0u;

/* ---- Handle helpers ---- */

static UINT32 xa2_make_handle(UINT32 kind, UINT32 idx) {
    return (kind << XA2_HANDLE_KIND_SHIFT) | (idx + 1u);
}

static UINT32 xa2_handle_kind(UINT32 h) {
    return h >> XA2_HANDLE_KIND_SHIFT;
}

static int xa2_handle_idx(UINT32 h, UINT32 expected_kind, UINT32 max_count) {
    UINT32 raw;
    if ((h >> XA2_HANDLE_KIND_SHIFT) != expected_kind) {
        return -1;
    }
    raw = h & XA2_HANDLE_INDEX_MASK;
    if (raw == 0u || raw > max_count) {
        return -1;
    }
    return (int)(raw - 1u);
}

static HRESULT xa2_set_err(HRESULT hr) {
    g_last_error = hr;
    return hr;
}

static void xa2_init_identity_matrix(float *mat, UINT32 src_ch, UINT32 dst_ch) {
    UINT32 d, s;
    for (d = 0; d < dst_ch; d++) {
        for (s = 0; s < src_ch; s++) {
            float val = 0.0f;
            if (src_ch == dst_ch) {
                val = (s == d) ? 1.0f : 0.0f;
            } else if (src_ch == 1u) {
                /* Mono to multi-channel upmix */
                val = 1.0f;
            } else if (dst_ch == 1u) {
                /* Multi-channel to mono downmix */
                val = 1.0f / (float)src_ch;
            } else if (s == d) {
                val = 1.0f;
            }
            mat[d * src_ch + s] = val;
        }
    }
}

static void xa2_init_default_filter(XAUDIO2_FILTER_PARAMETERS *fp) {
    fp->Type = XAUDIO2_FILTER_LOWPASS;
    fp->Frequency = XAUDIO2_DEFAULT_FILTER_FREQUENCY;
    fp->OneOverQ = XAUDIO2_DEFAULT_FILTER_ONEOVERQ;
}

static BOOL xa2_validate_filter(const XAUDIO2_FILTER_PARAMETERS *fp) {
    if (fp == NULL) return FALSE;
    if (fp->Type > XAUDIO2_FILTER_HIGHPASS_ONEPOLE) return FALSE;
    if (xa2_isnan_f(fp->Frequency) || fp->Frequency < 0.0f || fp->Frequency > XAUDIO2_MAX_FILTER_FREQUENCY) {
        return FALSE;
    }
    if (xa2_isnan_f(fp->OneOverQ) || fp->OneOverQ <= 0.0f || fp->OneOverQ > XAUDIO2_MAX_FILTER_ONEOVERQ) {
        return FALSE;
    }
    return TRUE;
}

static void xa2_init_send(xa2_send_t *send, UINT32 h_dest, UINT32 send_flags,
                          UINT32 src_ch, UINT32 dst_ch) {
    xa2_memset(send, 0, sizeof(*send));
    send->h_dest = h_dest;
    send->send_flags = send_flags;
    send->src_channels = src_ch;
    send->dst_channels = dst_ch;
    xa2_init_identity_matrix(send->matrix, src_ch, dst_ch);
    xa2_init_default_filter(&send->filter);
}

static int xa2_voice_channels(UINT32 h_voice, UINT32 *out_engine) {
    UINT32 kind = xa2_handle_kind(h_voice);
    int idx;
    if (kind == XA2_KIND_MASTERING) {
        idx = xa2_handle_idx(h_voice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx >= 0 && g_mastering[idx].in_use) {
            if (out_engine) *out_engine = g_mastering[idx].engine_idx;
            return (int)g_mastering[idx].channels;
        }
    } else if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(h_voice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx >= 0 && g_submixes[idx].in_use) {
            if (out_engine) *out_engine = g_submixes[idx].engine_idx;
            return (int)g_submixes[idx].channels;
        }
    } else if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(h_voice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx >= 0 && g_sources[idx].in_use) {
            if (out_engine) *out_engine = g_sources[idx].engine_idx;
            return (int)g_sources[idx].channels;
        }
    }
    return -1;
}

static void xa2_default_dest(UINT32 engine_idx, UINT32 src_ch,
                             xa2_send_t *sends, UINT32 *send_count) {
    UINT32 mh = g_engines[engine_idx].mastering_handle;
    int midx = xa2_handle_idx(mh, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
    if (midx >= 0 && g_mastering[midx].in_use) {
        xa2_init_send(&sends[0], mh, 0u, src_ch, g_mastering[midx].channels);
        *send_count = 1u;
    } else {
        *send_count = 0u;
    }
}

/* ---- Module / Scratch / Reset exports ---- */

WASM_EXPORT UINT32 XAudio2_GetVersion(void) {
    return XAUDIO2_ENGINE_VERSION;
}

WASM_EXPORT BYTE *XAudio2_GetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT UINT32 XAudio2_GetScratchBufferSize(void) {
    return XA2_SCRATCH_BYTES;
}

WASM_EXPORT HRESULT XAudio2_GetLastError(void) {
    return g_last_error;
}

WASM_EXPORT UINT64 XAudio2_GetTotalFramesMixed(void) {
    return g_total_frames_mixed;
}

WASM_EXPORT void XAudio2_ResetAll(void) {
    xa2_memset(g_engines, 0, sizeof(g_engines));
    xa2_memset(g_mastering, 0, sizeof(g_mastering));
    xa2_memset(g_submixes, 0, sizeof(g_submixes));
    xa2_memset(g_sources, 0, sizeof(g_sources));
    xa2_memset(g_scratch, 0, sizeof(g_scratch));
    g_last_error = S_OK;
    g_total_frames_mixed = 0u;
}

/* ---- Engine lifecycle ---- */

WASM_EXPORT HRESULT XAudio2Create(UINT32 *ppEngine, UINT32 Flags, UINT32 Processor) {
    UINT32 i;
    (void)Processor;
    if (ppEngine == NULL) {
        return xa2_set_err(E_POINTER);
    }
    *ppEngine = 0u;
    for (i = 0; i < XA2_MAX_ENGINES; i++) {
        if (!g_engines[i].in_use) {
            xa2_memset(&g_engines[i], 0, sizeof(g_engines[i]));
            g_engines[i].in_use = TRUE;
            g_engines[i].flags = Flags;
            g_engines[i].running = TRUE;
            *ppEngine = xa2_make_handle(XA2_KIND_ENGINE, i);
            return xa2_set_err(S_OK);
        }
    }
    return xa2_set_err(E_OUTOFMEMORY);
}

WASM_EXPORT HRESULT XAudio2_Release(UINT32 hEngine) {
    int idx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    UINT32 i;
    if (idx < 0 || !g_engines[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    for (i = 0; i < XA2_MAX_SOURCE_VOICES; i++) {
        if (g_sources[i].in_use && g_sources[i].engine_idx == (UINT32)idx) {
            xa2_memset(&g_sources[i], 0, sizeof(g_sources[i]));
        }
    }
    for (i = 0; i < XA2_MAX_SUBMIX_VOICES; i++) {
        if (g_submixes[i].in_use && g_submixes[i].engine_idx == (UINT32)idx) {
            xa2_memset(&g_submixes[i], 0, sizeof(g_submixes[i]));
        }
    }
    for (i = 0; i < XA2_MAX_MASTERING_VOICES; i++) {
        if (g_mastering[i].in_use && g_mastering[i].engine_idx == (UINT32)idx) {
            xa2_memset(&g_mastering[i], 0, sizeof(g_mastering[i]));
        }
    }
    xa2_memset(&g_engines[idx], 0, sizeof(g_engines[idx]));
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_StartEngine(UINT32 hEngine) {
    int idx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    if (idx < 0 || !g_engines[idx].in_use) {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }
    g_engines[idx].running = TRUE;
    return xa2_set_err(S_OK);
}

WASM_EXPORT void XAudio2_StopEngine(UINT32 hEngine) {
    int idx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    if (idx >= 0 && g_engines[idx].in_use) {
        g_engines[idx].running = FALSE;
    }
}

WASM_EXPORT BOOL XAudio2_IsRunning(UINT32 hEngine) {
    int idx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    if (idx < 0 || !g_engines[idx].in_use) {
        return FALSE;
    }
    return g_engines[idx].running;
}

WASM_EXPORT HRESULT XAudio2_CommitChanges(UINT32 hEngine, UINT32 OperationSet) {
    int idx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    if (idx < 0 || !g_engines[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    g_engines[idx].operation_set = OperationSet;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_GetPerformanceData(UINT32 hEngine, XAUDIO2_PERFORMANCE_DATA *pPerfData) {
    int idx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    UINT32 i;
    UINT32 active_src = 0u, total_src = 0u, active_sub = 0u, active_resamp = 0u, active_mat = 0u;
    if (idx < 0 || !g_engines[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (pPerfData == NULL) {
        return xa2_set_err(E_POINTER);
    }
    xa2_memset(pPerfData, 0, sizeof(*pPerfData));
    for (i = 0; i < XA2_MAX_SOURCE_VOICES; i++) {
        if (g_sources[i].in_use && g_sources[i].engine_idx == (UINT32)idx) {
            total_src++;
            if (g_sources[i].started && g_sources[i].q_count > 0u) {
                active_src++;
                if (xa2_fabsf(g_sources[i].frequency_ratio - 1.0f) > 1e-6f) {
                    active_resamp++;
                }
                active_mat += g_sources[i].send_count;
            }
        }
    }
    for (i = 0; i < XA2_MAX_SUBMIX_VOICES; i++) {
        if (g_submixes[i].in_use && g_submixes[i].engine_idx == (UINT32)idx) {
            active_sub++;
            active_mat += g_submixes[i].send_count;
        }
    }
    pPerfData->MemoryUsageInBytes = (UINT32)(sizeof(g_engines) + sizeof(g_mastering) +
                                             sizeof(g_submixes) + sizeof(g_sources));
    pPerfData->CurrentLatencyInSamples = 480u;
    pPerfData->GlitchesSinceEngineStarted = g_engines[idx].glitches;
    pPerfData->ActiveSourceVoiceCount = active_src;
    pPerfData->TotalSourceVoiceCount = total_src;
    pPerfData->ActiveSubmixVoiceCount = active_sub;
    pPerfData->ActiveResamplerCount = active_resamp;
    pPerfData->ActiveMatrixMixCount = active_mat;
    return xa2_set_err(S_OK);
}

/* ---- Voice creation & destruction ---- */

WASM_EXPORT HRESULT XAudio2_CreateMasteringVoice(UINT32 hEngine, UINT32 *ppVoice,
                                                 UINT32 InputChannels, UINT32 InputSampleRate,
                                                 UINT32 Flags) {
    int eidx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    UINT32 i, c;
    if (ppVoice == NULL) {
        return xa2_set_err(E_POINTER);
    }
    *ppVoice = 0u;
    if (eidx < 0 || !g_engines[eidx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (g_engines[eidx].mastering_handle != 0u) {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }
    if (InputChannels == XAUDIO2_DEFAULT_CHANNELS) {
        InputChannels = 2u;
    }
    if (InputSampleRate == XAUDIO2_DEFAULT_SAMPLERATE) {
        InputSampleRate = 48000u;
    }
    if (InputChannels == 0u || InputChannels > XA2_MAX_INTERNAL_CHANNELS) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (InputSampleRate < XAUDIO2_MIN_SAMPLE_RATE || InputSampleRate > XAUDIO2_MAX_SAMPLE_RATE) {
        return xa2_set_err(E_INVALIDARG);
    }
    for (i = 0; i < XA2_MAX_MASTERING_VOICES; i++) {
        if (!g_mastering[i].in_use) {
            xa2_mastering_t *mv = &g_mastering[i];
            xa2_memset(mv, 0, sizeof(*mv));
            mv->in_use = TRUE;
            mv->engine_idx = (UINT32)eidx;
            mv->creation_flags = Flags;
            mv->channels = InputChannels;
            mv->sample_rate = InputSampleRate;
            mv->volume = 1.0f;
            for (c = 0; c < XA2_MAX_INTERNAL_CHANNELS; c++) {
                mv->channel_volumes[c] = 1.0f;
            }
            xa2_init_default_filter(&mv->filter);
            *ppVoice = xa2_make_handle(XA2_KIND_MASTERING, i);
            g_engines[eidx].mastering_handle = *ppVoice;
            return xa2_set_err(S_OK);
        }
    }
    return xa2_set_err(E_OUTOFMEMORY);
}

WASM_EXPORT HRESULT XAudio2_CreateSubmixVoice(UINT32 hEngine, UINT32 *ppVoice,
                                              UINT32 InputChannels, UINT32 InputSampleRate,
                                              UINT32 Flags, UINT32 ProcessingStage) {
    int eidx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    UINT32 i, c;
    if (ppVoice == NULL) {
        return xa2_set_err(E_POINTER);
    }
    *ppVoice = 0u;
    if (eidx < 0 || !g_engines[eidx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (g_engines[eidx].mastering_handle == 0u) {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }
    if (InputChannels == 0u || InputChannels > XA2_MAX_INTERNAL_CHANNELS) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (InputSampleRate < XAUDIO2_MIN_SAMPLE_RATE || InputSampleRate > XAUDIO2_MAX_SAMPLE_RATE) {
        return xa2_set_err(E_INVALIDARG);
    }
    for (i = 0; i < XA2_MAX_SUBMIX_VOICES; i++) {
        if (!g_submixes[i].in_use) {
            xa2_submix_t *sv = &g_submixes[i];
            xa2_memset(sv, 0, sizeof(*sv));
            sv->in_use = TRUE;
            sv->engine_idx = (UINT32)eidx;
            sv->creation_flags = Flags;
            sv->channels = InputChannels;
            sv->sample_rate = InputSampleRate;
            sv->processing_stage = ProcessingStage;
            sv->volume = 1.0f;
            for (c = 0; c < XA2_MAX_INTERNAL_CHANNELS; c++) {
                sv->channel_volumes[c] = 1.0f;
            }
            xa2_init_default_filter(&sv->filter);
            xa2_default_dest((UINT32)eidx, InputChannels, sv->sends, &sv->send_count);
            *ppVoice = xa2_make_handle(XA2_KIND_SUBMIX, i);
            return xa2_set_err(S_OK);
        }
    }
    return xa2_set_err(E_OUTOFMEMORY);
}

WASM_EXPORT HRESULT XAudio2_CreateSourceVoiceEx(UINT32 hEngine, UINT32 *ppVoice,
                                                UINT32 FormatTag, UINT32 Channels,
                                                UINT32 SampleRate, UINT32 BitsPerSample,
                                                UINT32 Flags, float MaxFrequencyRatio) {
    int eidx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    UINT32 i, c;
    if (ppVoice == NULL) {
        return xa2_set_err(E_POINTER);
    }
    *ppVoice = 0u;
    if (eidx < 0 || !g_engines[eidx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (g_engines[eidx].mastering_handle == 0u) {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }
    if (FormatTag == WAVE_FORMAT_PCM) {
        if (BitsPerSample != 8u && BitsPerSample != 16u &&
            BitsPerSample != 24u && BitsPerSample != 32u) {
            return xa2_set_err(E_INVALIDARG);
        }
    } else if (FormatTag == WAVE_FORMAT_IEEE_FLOAT) {
        if (BitsPerSample != 32u) {
            return xa2_set_err(E_INVALIDARG);
        }
    } else {
        return xa2_set_err(E_INVALIDARG);
    }
    if (Channels == 0u || Channels > XA2_MAX_INTERNAL_CHANNELS) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (SampleRate < XAUDIO2_MIN_SAMPLE_RATE || SampleRate > XAUDIO2_MAX_SAMPLE_RATE) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (MaxFrequencyRatio == 0.0f) {
        MaxFrequencyRatio = XAUDIO2_DEFAULT_FREQ_RATIO;
    }
    if (xa2_isnan_f(MaxFrequencyRatio) ||
        MaxFrequencyRatio < 1.0f || MaxFrequencyRatio > XAUDIO2_MAX_FREQ_RATIO) {
        return xa2_set_err(E_INVALIDARG);
    }
    for (i = 0; i < XA2_MAX_SOURCE_VOICES; i++) {
        if (!g_sources[i].in_use) {
            xa2_source_t *sv = &g_sources[i];
            xa2_memset(sv, 0, sizeof(*sv));
            sv->in_use = TRUE;
            sv->engine_idx = (UINT32)eidx;
            sv->creation_flags = Flags;
            sv->format_tag = (WORD)FormatTag;
            sv->bits_per_sample = (WORD)BitsPerSample;
            sv->block_align = (WORD)((Channels * BitsPerSample) / 8u);
            sv->channels = Channels;
            sv->sample_rate = SampleRate;
            sv->volume = 1.0f;
            sv->frequency_ratio = 1.0f;
            sv->max_frequency_ratio = MaxFrequencyRatio;
            for (c = 0; c < XA2_MAX_INTERNAL_CHANNELS; c++) {
                sv->channel_volumes[c] = 1.0f;
            }
            xa2_init_default_filter(&sv->filter);
            xa2_default_dest((UINT32)eidx, Channels, sv->sends, &sv->send_count);
            *ppVoice = xa2_make_handle(XA2_KIND_SOURCE, i);
            return xa2_set_err(S_OK);
        }
    }
    return xa2_set_err(E_OUTOFMEMORY);
}

WASM_EXPORT HRESULT XAudio2_CreateSourceVoice(UINT32 hEngine, UINT32 *ppVoice,
                                              const WAVEFORMATEX *pSourceFormat,
                                              UINT32 Flags, float MaxFrequencyRatio) {
    if (pSourceFormat == NULL) {
        return xa2_set_err(E_POINTER);
    }
    return XAudio2_CreateSourceVoiceEx(hEngine, ppVoice,
                                       pSourceFormat->wFormatTag,
                                       pSourceFormat->nChannels,
                                       pSourceFormat->nSamplesPerSec,
                                       pSourceFormat->wBitsPerSample,
                                       Flags, MaxFrequencyRatio);
}

WASM_EXPORT HRESULT XAudio2_DestroyVoice(UINT32 hVoice) {
    UINT32 kind = xa2_handle_kind(hVoice);
    int idx;
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) {
            return xa2_set_err(E_INVALIDARG);
        }
        xa2_memset(&g_sources[idx], 0, sizeof(g_sources[idx]));
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) {
            return xa2_set_err(E_INVALIDARG);
        }
        xa2_memset(&g_submixes[idx], 0, sizeof(g_submixes[idx]));
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_MASTERING) {
        UINT32 eidx;
        idx = xa2_handle_idx(hVoice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx < 0 || !g_mastering[idx].in_use) {
            return xa2_set_err(E_INVALIDARG);
        }
        eidx = g_mastering[idx].engine_idx;
        g_engines[eidx].mastering_handle = 0u;
        xa2_memset(&g_mastering[idx], 0, sizeof(g_mastering[idx]));
        return xa2_set_err(S_OK);
    }
    return xa2_set_err(E_INVALIDARG);
}

WASM_EXPORT HRESULT XAudio2_GetVoiceDetails(UINT32 hVoice, XAUDIO2_VOICE_DETAILS *pVoiceDetails) {
    UINT32 kind = xa2_handle_kind(hVoice);
    int idx;
    if (pVoiceDetails == NULL) {
        return xa2_set_err(E_POINTER);
    }
    xa2_memset(pVoiceDetails, 0, sizeof(*pVoiceDetails));
    if (kind == XA2_KIND_MASTERING) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx < 0 || !g_mastering[idx].in_use) return xa2_set_err(E_INVALIDARG);
        pVoiceDetails->CreationFlags = g_mastering[idx].creation_flags;
        pVoiceDetails->InputChannels = g_mastering[idx].channels;
        pVoiceDetails->InputSampleRate = g_mastering[idx].sample_rate;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        pVoiceDetails->CreationFlags = g_submixes[idx].creation_flags;
        pVoiceDetails->InputChannels = g_submixes[idx].channels;
        pVoiceDetails->InputSampleRate = g_submixes[idx].sample_rate;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        pVoiceDetails->CreationFlags = g_sources[idx].creation_flags;
        pVoiceDetails->InputChannels = g_sources[idx].channels;
        pVoiceDetails->InputSampleRate = g_sources[idx].sample_rate;
        return xa2_set_err(S_OK);
    }
    return xa2_set_err(E_INVALIDARG);
}

/* ---- Volume, channel volumes, routing, pitch, filters ---- */

WASM_EXPORT HRESULT XAudio2_SetVolume(UINT32 hVoice, float Volume, UINT32 OperationSet) {
    UINT32 kind = xa2_handle_kind(hVoice);
    int idx;
    (void)OperationSet;
    if (xa2_isnan_f(Volume) || xa2_isinf_f(Volume) ||
        xa2_fabsf(Volume) > XAUDIO2_MAX_VOLUME_LEVEL) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (kind == XA2_KIND_MASTERING) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx < 0 || !g_mastering[idx].in_use) return xa2_set_err(E_INVALIDARG);
        g_mastering[idx].volume = Volume;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        g_submixes[idx].volume = Volume;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        g_sources[idx].volume = Volume;
        return xa2_set_err(S_OK);
    }
    return xa2_set_err(E_INVALIDARG);
}

WASM_EXPORT HRESULT XAudio2_GetVolume(UINT32 hVoice, float *pVolume) {
    UINT32 kind = xa2_handle_kind(hVoice);
    int idx;
    if (pVolume == NULL) return xa2_set_err(E_POINTER);
    if (kind == XA2_KIND_MASTERING) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx < 0 || !g_mastering[idx].in_use) return xa2_set_err(E_INVALIDARG);
        *pVolume = g_mastering[idx].volume;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        *pVolume = g_submixes[idx].volume;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        *pVolume = g_sources[idx].volume;
        return xa2_set_err(S_OK);
    }
    return xa2_set_err(E_INVALIDARG);
}

WASM_EXPORT HRESULT XAudio2_SetChannelVolumes(UINT32 hVoice, UINT32 Channels,
                                              const float *pVolumes, UINT32 OperationSet) {
    UINT32 kind = xa2_handle_kind(hVoice);
    int idx;
    UINT32 c;
    float *dst = NULL;
    UINT32 voice_ch = 0u;
    (void)OperationSet;
    if (pVolumes == NULL) return xa2_set_err(E_POINTER);
    if (kind == XA2_KIND_MASTERING) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx < 0 || !g_mastering[idx].in_use) return xa2_set_err(E_INVALIDARG);
        dst = g_mastering[idx].channel_volumes;
        voice_ch = g_mastering[idx].channels;
    } else if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        dst = g_submixes[idx].channel_volumes;
        voice_ch = g_submixes[idx].channels;
    } else if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        dst = g_sources[idx].channel_volumes;
        voice_ch = g_sources[idx].channels;
    } else {
        return xa2_set_err(E_INVALIDARG);
    }
    if (Channels != voice_ch) {
        return xa2_set_err(E_INVALIDARG);
    }
    for (c = 0; c < Channels; c++) {
        if (xa2_isnan_f(pVolumes[c]) || xa2_fabsf(pVolumes[c]) > XAUDIO2_MAX_VOLUME_LEVEL) {
            return xa2_set_err(E_INVALIDARG);
        }
    }
    for (c = 0; c < Channels; c++) {
        dst[c] = pVolumes[c];
    }
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_GetChannelVolumes(UINT32 hVoice, UINT32 Channels, float *pVolumes) {
    UINT32 kind = xa2_handle_kind(hVoice);
    int idx;
    UINT32 c;
    const float *src = NULL;
    UINT32 voice_ch = 0u;
    if (pVolumes == NULL) return xa2_set_err(E_POINTER);
    if (kind == XA2_KIND_MASTERING) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx < 0 || !g_mastering[idx].in_use) return xa2_set_err(E_INVALIDARG);
        src = g_mastering[idx].channel_volumes;
        voice_ch = g_mastering[idx].channels;
    } else if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        src = g_submixes[idx].channel_volumes;
        voice_ch = g_submixes[idx].channels;
    } else if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        src = g_sources[idx].channel_volumes;
        voice_ch = g_sources[idx].channels;
    } else {
        return xa2_set_err(E_INVALIDARG);
    }
    if (Channels != voice_ch) {
        return xa2_set_err(E_INVALIDARG);
    }
    for (c = 0; c < Channels; c++) {
        pVolumes[c] = src[c];
    }
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_SetOutputVoices(UINT32 hVoice, UINT32 SendCount,
                                            const UINT32 *pDestHandles,
                                            const UINT32 *pSendFlags) {
    UINT32 kind = xa2_handle_kind(hVoice);
    xa2_send_t *sends = NULL;
    UINT32 *pcount = NULL;
    UINT32 src_ch = 0u, engine_idx = 0u;
    UINT32 i;
    int idx;

    if (SendCount > XA2_MAX_SENDS) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (SendCount > 0u && pDestHandles == NULL) {
        return xa2_set_err(E_POINTER);
    }
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_sources[idx].sends;
        pcount = &g_sources[idx].send_count;
        src_ch = g_sources[idx].channels;
        engine_idx = g_sources[idx].engine_idx;
    } else if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_submixes[idx].sends;
        pcount = &g_submixes[idx].send_count;
        src_ch = g_submixes[idx].channels;
        engine_idx = g_submixes[idx].engine_idx;
    } else {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }

    if (SendCount == 0u) {
        xa2_default_dest(engine_idx, src_ch, sends, pcount);
        return xa2_set_err(S_OK);
    }

    for (i = 0; i < SendCount; i++) {
        UINT32 dst_engine = 0u;
        int dst_ch = xa2_voice_channels(pDestHandles[i], &dst_engine);
        UINT32 dkind = xa2_handle_kind(pDestHandles[i]);
        if (dst_ch <= 0 || dst_engine != engine_idx) {
            return xa2_set_err(E_INVALIDARG);
        }
        if (dkind == XA2_KIND_SOURCE) {
            return xa2_set_err(E_INVALIDARG);
        }
        if (kind == XA2_KIND_SUBMIX && dkind == XA2_KIND_SUBMIX) {
            int src_sub = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
            int dst_sub = xa2_handle_idx(pDestHandles[i], XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
            /* Submix voices can only send to strictly higher ProcessingStage */
            if (g_submixes[dst_sub].processing_stage <= g_submixes[src_sub].processing_stage) {
                return xa2_set_err(E_INVALIDARG);
            }
        }
    }

    for (i = 0; i < SendCount; i++) {
        UINT32 dst_ch = (UINT32)xa2_voice_channels(pDestHandles[i], NULL);
        UINT32 sf = (pSendFlags != NULL) ? pSendFlags[i] : 0u;
        xa2_init_send(&sends[i], pDestHandles[i], sf, src_ch, dst_ch);
    }
    *pcount = SendCount;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_SetOutputMatrix(UINT32 hVoice, UINT32 hDestVoice,
                                            UINT32 SourceChannels, UINT32 DestinationChannels,
                                            const float *pLevelMatrix, UINT32 OperationSet) {
    UINT32 kind = xa2_handle_kind(hVoice);
    xa2_send_t *sends = NULL;
    UINT32 count = 0u, i, k;
    int idx;
    (void)OperationSet;

    if (pLevelMatrix == NULL) return xa2_set_err(E_POINTER);
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_sources[idx].sends;
        count = g_sources[idx].send_count;
    } else if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_submixes[idx].sends;
        count = g_submixes[idx].send_count;
    } else {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }

    for (i = 0; i < count; i++) {
        if (hDestVoice == 0u || sends[i].h_dest == hDestVoice) {
            if (SourceChannels != sends[i].src_channels ||
                DestinationChannels != sends[i].dst_channels) {
                return xa2_set_err(E_INVALIDARG);
            }
            for (k = 0; k < SourceChannels * DestinationChannels; k++) {
                if (xa2_isnan_f(pLevelMatrix[k]) ||
                    xa2_fabsf(pLevelMatrix[k]) > XAUDIO2_MAX_VOLUME_LEVEL) {
                    return xa2_set_err(E_INVALIDARG);
                }
            }
            for (k = 0; k < SourceChannels * DestinationChannels; k++) {
                sends[i].matrix[k] = pLevelMatrix[k];
            }
            return xa2_set_err(S_OK);
        }
    }
    return xa2_set_err(E_INVALIDARG);
}

WASM_EXPORT HRESULT XAudio2_GetOutputMatrix(UINT32 hVoice, UINT32 hDestVoice,
                                            UINT32 SourceChannels, UINT32 DestinationChannels,
                                            float *pLevelMatrix) {
    UINT32 kind = xa2_handle_kind(hVoice);
    const xa2_send_t *sends = NULL;
    UINT32 count = 0u, i, k;
    int idx;

    if (pLevelMatrix == NULL) return xa2_set_err(E_POINTER);
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_sources[idx].sends;
        count = g_sources[idx].send_count;
    } else if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_submixes[idx].sends;
        count = g_submixes[idx].send_count;
    } else {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }

    for (i = 0; i < count; i++) {
        if (hDestVoice == 0u || sends[i].h_dest == hDestVoice) {
            if (SourceChannels != sends[i].src_channels ||
                DestinationChannels != sends[i].dst_channels) {
                return xa2_set_err(E_INVALIDARG);
            }
            for (k = 0; k < SourceChannels * DestinationChannels; k++) {
                pLevelMatrix[k] = sends[i].matrix[k];
            }
            return xa2_set_err(S_OK);
        }
    }
    return xa2_set_err(E_INVALIDARG);
}

WASM_EXPORT HRESULT XAudio2_SetFrequencyRatio(UINT32 hSourceVoice, float Ratio, UINT32 OperationSet) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    (void)OperationSet;
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (g_sources[idx].creation_flags & XAUDIO2_VOICE_NOPITCH) {
        if (xa2_fabsf(Ratio - 1.0f) > 1e-6f) {
            return xa2_set_err(XAUDIO2_E_INVALID_CALL);
        }
    }
    if (xa2_isnan_f(Ratio) || Ratio < XAUDIO2_MIN_FREQ_RATIO ||
        Ratio > g_sources[idx].max_frequency_ratio) {
        return xa2_set_err(E_INVALIDARG);
    }
    g_sources[idx].frequency_ratio = Ratio;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_GetFrequencyRatio(UINT32 hSourceVoice, float *pRatio) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    if (pRatio == NULL) return xa2_set_err(E_POINTER);
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    *pRatio = g_sources[idx].frequency_ratio;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_SetSourceSampleRate(UINT32 hSourceVoice, UINT32 NewSourceSampleRate) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (NewSourceSampleRate < XAUDIO2_MIN_SAMPLE_RATE ||
        NewSourceSampleRate > XAUDIO2_MAX_SAMPLE_RATE) {
        return xa2_set_err(E_INVALIDARG);
    }
    g_sources[idx].sample_rate = NewSourceSampleRate;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_SetFilterParameters(UINT32 hVoice,
                                                const XAUDIO2_FILTER_PARAMETERS *pParameters,
                                                UINT32 OperationSet) {
    UINT32 kind = xa2_handle_kind(hVoice);
    int idx;
    (void)OperationSet;
    if (!xa2_validate_filter(pParameters)) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        g_sources[idx].filter = *pParameters;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        g_submixes[idx].filter = *pParameters;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_MASTERING) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx < 0 || !g_mastering[idx].in_use) return xa2_set_err(E_INVALIDARG);
        g_mastering[idx].filter = *pParameters;
        return xa2_set_err(S_OK);
    }
    return xa2_set_err(E_INVALIDARG);
}

WASM_EXPORT HRESULT XAudio2_GetFilterParameters(UINT32 hVoice,
                                                XAUDIO2_FILTER_PARAMETERS *pParameters) {
    UINT32 kind = xa2_handle_kind(hVoice);
    int idx;
    if (pParameters == NULL) return xa2_set_err(E_POINTER);
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        *pParameters = g_sources[idx].filter;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        *pParameters = g_submixes[idx].filter;
        return xa2_set_err(S_OK);
    }
    if (kind == XA2_KIND_MASTERING) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
        if (idx < 0 || !g_mastering[idx].in_use) return xa2_set_err(E_INVALIDARG);
        *pParameters = g_mastering[idx].filter;
        return xa2_set_err(S_OK);
    }
    return xa2_set_err(E_INVALIDARG);
}

WASM_EXPORT HRESULT XAudio2_SetOutputFilterParameters(UINT32 hVoice, UINT32 hDestVoice,
                                                      const XAUDIO2_FILTER_PARAMETERS *pParameters,
                                                      UINT32 OperationSet) {
    UINT32 kind = xa2_handle_kind(hVoice);
    xa2_send_t *sends = NULL;
    UINT32 count = 0u, i;
    int idx;
    (void)OperationSet;
    if (!xa2_validate_filter(pParameters)) return xa2_set_err(E_INVALIDARG);
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_sources[idx].sends;
        count = g_sources[idx].send_count;
    } else if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_submixes[idx].sends;
        count = g_submixes[idx].send_count;
    } else {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }
    for (i = 0; i < count; i++) {
        if (hDestVoice == 0u || sends[i].h_dest == hDestVoice) {
            sends[i].filter = *pParameters;
            return xa2_set_err(S_OK);
        }
    }
    return xa2_set_err(E_INVALIDARG);
}

WASM_EXPORT HRESULT XAudio2_GetOutputFilterParameters(UINT32 hVoice, UINT32 hDestVoice,
                                                      XAUDIO2_FILTER_PARAMETERS *pParameters) {
    UINT32 kind = xa2_handle_kind(hVoice);
    const xa2_send_t *sends = NULL;
    UINT32 count = 0u, i;
    int idx;
    if (pParameters == NULL) return xa2_set_err(E_POINTER);
    if (kind == XA2_KIND_SOURCE) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
        if (idx < 0 || !g_sources[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_sources[idx].sends;
        count = g_sources[idx].send_count;
    } else if (kind == XA2_KIND_SUBMIX) {
        idx = xa2_handle_idx(hVoice, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
        if (idx < 0 || !g_submixes[idx].in_use) return xa2_set_err(E_INVALIDARG);
        sends = g_submixes[idx].sends;
        count = g_submixes[idx].send_count;
    } else {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }
    for (i = 0; i < count; i++) {
        if (hDestVoice == 0u || sends[i].h_dest == hDestVoice) {
            *pParameters = sends[i].filter;
            return xa2_set_err(S_OK);
        }
    }
    return xa2_set_err(E_INVALIDARG);
}

/* ---- Source voice playback and FIFO buffer queue ---- */

WASM_EXPORT HRESULT XAudio2_Start(UINT32 hSourceVoice, UINT32 Flags, UINT32 OperationSet) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    (void)Flags;
    (void)OperationSet;
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    g_sources[idx].started = TRUE;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_Stop(UINT32 hSourceVoice, UINT32 Flags, UINT32 OperationSet) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    (void)Flags;
    (void)OperationSet;
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    g_sources[idx].started = FALSE;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_SubmitSourceBuffer(UINT32 hSourceVoice, const XAUDIO2_BUFFER *pBuffer) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    xa2_source_t *sv;
    UINT32 total_frames;
    UINT32 play_begin;
    UINT32 play_end;
    UINT32 slot;
    xa2_queued_buf_t *qb;

    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (pBuffer == NULL) {
        return xa2_set_err(E_POINTER);
    }
    sv = &g_sources[idx];
    if (sv->q_count >= XAUDIO2_MAX_QUEUED_BUFFERS) {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }
    if (pBuffer->AudioBytes > 0u && pBuffer->pAudioData == NULL) {
        return xa2_set_err(E_POINTER);
    }
    if (pBuffer->AudioBytes > XAUDIO2_MAX_BUFFER_BYTES) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (sv->block_align == 0u || (pBuffer->AudioBytes % sv->block_align) != 0u) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (pBuffer->LoopCount > XAUDIO2_LOOP_INFINITE) {
        return xa2_set_err(E_INVALIDARG);
    }

    total_frames = pBuffer->AudioBytes / sv->block_align;
    play_begin = pBuffer->PlayBegin;
    if (play_begin > total_frames) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (pBuffer->PlayLength == 0u) {
        play_end = total_frames;
    } else {
        if (pBuffer->PlayLength > total_frames - play_begin) {
            return xa2_set_err(E_INVALIDARG);
        }
        play_end = play_begin + pBuffer->PlayLength;
    }

    if (pBuffer->LoopCount > 0u && pBuffer->LoopLength > 0u) {
        if (pBuffer->LoopBegin < play_begin ||
            pBuffer->LoopBegin >= play_end ||
            pBuffer->LoopLength > play_end - pBuffer->LoopBegin) {
            return xa2_set_err(E_INVALIDARG);
        }
    }

    slot = (sv->q_head + sv->q_count) % XAUDIO2_MAX_QUEUED_BUFFERS;
    qb = &sv->queue[slot];
    qb->flags = pBuffer->Flags;
    qb->audio_bytes = pBuffer->AudioBytes;
    qb->audio_data = pBuffer->pAudioData;
    qb->play_begin = play_begin;
    qb->play_length = play_end - play_begin;
    qb->loop_begin = (pBuffer->LoopLength > 0u) ? pBuffer->LoopBegin : play_begin;
    qb->loop_length = (pBuffer->LoopLength > 0u) ? pBuffer->LoopLength : (play_end - play_begin);
    qb->loop_count = pBuffer->LoopCount;
    qb->loops_remaining = pBuffer->LoopCount;
    qb->cursor_frames = (double)play_begin;
    qb->context = pBuffer->pContext;
    sv->q_count++;
    if (pBuffer->Flags & XAUDIO2_END_OF_STREAM) {
        sv->end_of_stream = TRUE;
    }
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_SubmitSourceBufferParams(UINT32 hSourceVoice,
                                                     const BYTE *pAudioData,
                                                     UINT32 AudioBytes,
                                                     UINT32 PlayBegin,
                                                     UINT32 PlayLength,
                                                     UINT32 LoopBegin,
                                                     UINT32 LoopLength,
                                                     UINT32 LoopCount,
                                                     UINT32 Flags,
                                                     void *pContext) {
    XAUDIO2_BUFFER buf;
    buf.Flags = Flags;
    buf.AudioBytes = AudioBytes;
    buf.pAudioData = pAudioData;
    buf.PlayBegin = PlayBegin;
    buf.PlayLength = PlayLength;
    buf.LoopBegin = LoopBegin;
    buf.LoopLength = LoopLength;
    buf.LoopCount = LoopCount;
    buf.pContext = pContext;
    return XAudio2_SubmitSourceBuffer(hSourceVoice, &buf);
}

WASM_EXPORT HRESULT XAudio2_FlushSourceBuffers(UINT32 hSourceVoice) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    g_sources[idx].q_head = 0u;
    g_sources[idx].q_count = 0u;
    g_sources[idx].end_of_stream = FALSE;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_Discontinuity(UINT32 hSourceVoice) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    g_sources[idx].end_of_stream = TRUE;
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_ExitLoop(UINT32 hSourceVoice, UINT32 OperationSet) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    (void)OperationSet;
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (g_sources[idx].q_count > 0u) {
        g_sources[idx].queue[g_sources[idx].q_head].loops_remaining = 0u;
    }
    return xa2_set_err(S_OK);
}

WASM_EXPORT HRESULT XAudio2_GetState(UINT32 hSourceVoice, XAUDIO2_VOICE_STATE *pVoiceState,
                                     UINT32 Flags) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    xa2_source_t *sv;
    if (pVoiceState == NULL) {
        return xa2_set_err(E_POINTER);
    }
    if (idx < 0 || !g_sources[idx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    sv = &g_sources[idx];
    pVoiceState->BuffersQueued = sv->q_count;
    pVoiceState->pCurrentBufferContext = (sv->q_count > 0u) ? sv->queue[sv->q_head].context : NULL;
    pVoiceState->SamplesPlayed = (Flags & XAUDIO2_VOICE_NOSAMPLESPLAYED) ? 0u : sv->samples_played;
    return xa2_set_err(S_OK);
}

WASM_EXPORT UINT32 XAudio2_GetBuffersQueued(UINT32 hSourceVoice) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    if (idx < 0 || !g_sources[idx].in_use) {
        return 0u;
    }
    return g_sources[idx].q_count;
}

WASM_EXPORT UINT64 XAudio2_GetSamplesPlayed(UINT32 hSourceVoice) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    if (idx < 0 || !g_sources[idx].in_use) {
        return 0u;
    }
    return g_sources[idx].samples_played;
}

WASM_EXPORT BOOL XAudio2_IsVoiceStarted(UINT32 hSourceVoice) {
    int idx = xa2_handle_idx(hSourceVoice, XA2_KIND_SOURCE, XA2_MAX_SOURCE_VOICES);
    if (idx < 0 || !g_sources[idx].in_use) {
        return FALSE;
    }
    return g_sources[idx].started;
}

/* ---- Software PCM decoding, filter, and frame mixer ---- */

static float xa2_read_sample(const xa2_source_t *sv, const xa2_queued_buf_t *qb,
                             UINT32 frame, UINT32 ch) {
    const BYTE *base = qb->audio_data + (size_t)frame * sv->block_align;
    if (sv->format_tag == WAVE_FORMAT_IEEE_FLOAT && sv->bits_per_sample == 32u) {
        float val;
        xa2_memcpy(&val, base + ch * 4u, 4u);
        return val;
    }
    if (sv->format_tag == WAVE_FORMAT_PCM) {
        if (sv->bits_per_sample == 8u) {
            return ((float)base[ch] - 128.0f) / 128.0f;
        }
        if (sv->bits_per_sample == 16u) {
            int16_t s;
            xa2_memcpy(&s, base + ch * 2u, 2u);
            return (float)s / 32768.0f;
        }
        if (sv->bits_per_sample == 24u) {
            const BYTE *p = base + ch * 3u;
            int32_t s = ((int32_t)p[0]) | ((int32_t)p[1] << 8) | ((int32_t)p[2] << 16);
            if (s & 0x00800000) s |= (int32_t)0xFF000000u;
            return (float)s / 8388608.0f;
        }
        if (sv->bits_per_sample == 32u) {
            int32_t s;
            xa2_memcpy(&s, base + ch * 4u, 4u);
            return (float)((double)s / 2147483648.0);
        }
    }
    return 0.0f;
}

static float xa2_apply_filter(float sample, const XAUDIO2_FILTER_PARAMETERS *fp,
                              float *low_state, float *band_state) {
    float f = fp->Frequency;
    float q = fp->OneOverQ;
    float low, high, band, notch;

    if (fp->Type == XAUDIO2_FILTER_LOWPASS && f >= 0.9999f) {
        return sample;
    }
    if (fp->Type == XAUDIO2_FILTER_LOWPASS_ONEPOLE) {
        if (f >= 0.9999f) return sample;
        *low_state += f * (sample - *low_state);
        return *low_state;
    }
    if (fp->Type == XAUDIO2_FILTER_HIGHPASS_ONEPOLE) {
        *low_state += f * (sample - *low_state);
        return sample - *low_state;
    }
    /* Chamberlin state-variable filter */
    low = *low_state + f * (*band_state);
    high = sample - low - q * (*band_state);
    band = f * high + (*band_state);
    notch = high + low;
    *low_state = xa2_clampf(low, -16.0f, 16.0f);
    *band_state = xa2_clampf(band, -16.0f, 16.0f);
    switch (fp->Type) {
        case XAUDIO2_FILTER_LOWPASS:  return low;
        case XAUDIO2_FILTER_BANDPASS: return band;
        case XAUDIO2_FILTER_HIGHPASS: return high;
        case XAUDIO2_FILTER_NOTCH:    return notch;
        default:                      return sample;
    }
}

static void xa2_route_frame(const xa2_send_t *sends, UINT32 send_count,
                            const float *in_frame, UINT32 src_ch,
                            float *master_out, UINT32 master_ch,
                            UINT32 frame_idx, UINT32 engine_idx) {
    UINT32 s, sc, dc;
    for (s = 0; s < send_count; s++) {
        const xa2_send_t *snd = &sends[s];
        UINT32 dkind = xa2_handle_kind(snd->h_dest);
        float *dst_buf = NULL;
        UINT32 dst_ch = snd->dst_channels;
        if (dkind == XA2_KIND_MASTERING) {
            int midx = xa2_handle_idx(snd->h_dest, XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
            if (midx >= 0 && g_mastering[midx].in_use && g_mastering[midx].engine_idx == engine_idx) {
                dst_buf = master_out + frame_idx * master_ch;
                dst_ch = master_ch;
            }
        } else if (dkind == XA2_KIND_SUBMIX) {
            int sidx = xa2_handle_idx(snd->h_dest, XA2_KIND_SUBMIX, XA2_MAX_SUBMIX_VOICES);
            if (sidx >= 0 && g_submixes[sidx].in_use && g_submixes[sidx].engine_idx == engine_idx) {
                dst_buf = g_submixes[sidx].mix_buf + frame_idx * g_submixes[sidx].channels;
                dst_ch = g_submixes[sidx].channels;
            }
        }
        if (dst_buf == NULL) continue;
        for (dc = 0; dc < dst_ch && dc < snd->dst_channels; dc++) {
            float acc = 0.0f;
            for (sc = 0; sc < src_ch && sc < snd->src_channels; sc++) {
                acc += in_frame[sc] * snd->matrix[dc * snd->src_channels + sc];
            }
            dst_buf[dc] += acc;
        }
    }
}

static void xa2_mix_block(xa2_engine_t *eng, UINT32 engine_idx,
                          xa2_mastering_t *mv, float *pOut, UINT32 frames) {
    UINT32 i, f, c;
    UINT32 out_ch = mv->channels;
    UINT32 out_sr = mv->sample_rate;
    UINT32 sub_order[XA2_MAX_SUBMIX_VOICES];
    UINT32 sub_count = 0u;

    /* Clear output block and submix accumulation buffers */
    xa2_memset(pOut, 0, (size_t)frames * out_ch * sizeof(float));
    for (i = 0; i < XA2_MAX_SUBMIX_VOICES; i++) {
        if (g_submixes[i].in_use && g_submixes[i].engine_idx == engine_idx) {
            xa2_memset(g_submixes[i].mix_buf, 0,
                       (size_t)frames * g_submixes[i].channels * sizeof(float));
            sub_order[sub_count++] = i;
        }
    }

    /* Mix all started source voices into their destination submix/mastering voices */
    for (i = 0; i < XA2_MAX_SOURCE_VOICES; i++) {
        xa2_source_t *sv = &g_sources[i];
        double step;
        BOOL use_filter;
        if (!sv->in_use || sv->engine_idx != engine_idx || !sv->started || sv->q_count == 0u) {
            continue;
        }
        step = (double)sv->frequency_ratio * ((double)sv->sample_rate / (double)out_sr);
        use_filter = (sv->creation_flags & XAUDIO2_VOICE_USEFILTER) != 0u;

        for (f = 0; f < frames; f++) {
            xa2_queued_buf_t *qb;
            UINT32 play_end;
            UINT32 f0, f1;
            float frac;
            float frame_in[XA2_MAX_INTERNAL_CHANNELS];

            if (sv->q_count == 0u) {
                break;
            }
            qb = &sv->queue[sv->q_head];
            play_end = qb->play_begin + qb->play_length;
            if (qb->play_length == 0u || qb->audio_bytes == 0u || qb->audio_data == NULL) {
                sv->q_head = (sv->q_head + 1u) % XAUDIO2_MAX_QUEUED_BUFFERS;
                sv->q_count--;
                f--;
                continue;
            }

            f0 = (UINT32)qb->cursor_frames;
            if (f0 >= play_end) {
                if (qb->loops_remaining == XAUDIO2_LOOP_INFINITE) {
                    qb->cursor_frames = (double)qb->loop_begin;
                    f0 = qb->loop_begin;
                } else if (qb->loops_remaining > 0u) {
                    qb->loops_remaining--;
                    qb->cursor_frames = (double)qb->loop_begin;
                    f0 = qb->loop_begin;
                } else {
                    sv->q_head = (sv->q_head + 1u) % XAUDIO2_MAX_QUEUED_BUFFERS;
                    sv->q_count--;
                    f--;
                    continue;
                }
            }

            f1 = f0 + 1u;
            if (f1 >= play_end) {
                if (qb->loops_remaining > 0u || qb->loops_remaining == XAUDIO2_LOOP_INFINITE) {
                    f1 = qb->loop_begin;
                } else {
                    f1 = f0;
                }
            }
            frac = (float)(qb->cursor_frames - (double)f0);

            for (c = 0; c < sv->channels; c++) {
                float s0 = xa2_read_sample(sv, qb, f0, c);
                float s1 = xa2_read_sample(sv, qb, f1, c);
                float s = s0 + (s1 - s0) * frac;
                if (use_filter) {
                    s = xa2_apply_filter(s, &sv->filter, &sv->filter_low[c], &sv->filter_band[c]);
                }
                frame_in[c] = s * sv->volume * sv->channel_volumes[c];
            }

            xa2_route_frame(sv->sends, sv->send_count, frame_in, sv->channels,
                            pOut, out_ch, f, engine_idx);

            qb->cursor_frames += step;
            sv->samples_played++;

            /* Handle loop boundary crossing mid-buffer */
            if (qb->loops_remaining > 0u || qb->loops_remaining == XAUDIO2_LOOP_INFINITE) {
                double loop_end = (double)(qb->loop_begin + qb->loop_length);
                if (qb->cursor_frames >= loop_end) {
                    double overshoot = qb->cursor_frames - loop_end;
                    if (qb->loops_remaining != XAUDIO2_LOOP_INFINITE) {
                        qb->loops_remaining--;
                    }
                    qb->cursor_frames = (double)qb->loop_begin + overshoot;
                    if (qb->cursor_frames >= (double)play_end) {
                        qb->cursor_frames = (double)qb->loop_begin;
                    }
                }
            } else if (qb->cursor_frames >= (double)play_end) {
                sv->q_head = (sv->q_head + 1u) % XAUDIO2_MAX_QUEUED_BUFFERS;
                sv->q_count--;
            }
        }
    }

    /* Sort active submix voices by ascending ProcessingStage (insertion sort) */
    for (i = 1u; i < sub_count; i++) {
        UINT32 key = sub_order[i];
        UINT32 stage = g_submixes[key].processing_stage;
        UINT32 j = i;
        while (j > 0u && g_submixes[sub_order[j - 1u]].processing_stage > stage) {
            sub_order[j] = sub_order[j - 1u];
            j--;
        }
        sub_order[j] = key;
    }

    /* Process and route submix voices in ascending ProcessingStage order */
    for (i = 0u; i < sub_count; i++) {
        xa2_submix_t *sm = &g_submixes[sub_order[i]];
        BOOL use_filter = (sm->creation_flags & XAUDIO2_VOICE_USEFILTER) != 0u;
        for (f = 0u; f < frames; f++) {
            float frame_in[XA2_MAX_INTERNAL_CHANNELS];
            for (c = 0u; c < sm->channels; c++) {
                float s = sm->mix_buf[f * sm->channels + c];
                if (use_filter) {
                    s = xa2_apply_filter(s, &sm->filter, &sm->filter_low[c], &sm->filter_band[c]);
                }
                frame_in[c] = s * sm->volume * sm->channel_volumes[c];
            }
            xa2_route_frame(sm->sends, sm->send_count, frame_in, sm->channels,
                            pOut, out_ch, f, engine_idx);
        }
    }

    /* Apply mastering voice volume and channel volumes */
    for (f = 0u; f < frames; f++) {
        for (c = 0u; c < out_ch; c++) {
            pOut[f * out_ch + c] *= mv->volume * mv->channel_volumes[c];
        }
    }

    eng->frames_mixed_total += frames;
    g_total_frames_mixed += frames;
}

WASM_EXPORT HRESULT XAudio2_MixFrames(UINT32 hEngine, float *pOut, UINT32 FrameCount) {
    int eidx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    int midx;
    UINT32 remaining = FrameCount;
    UINT32 offset = 0u;
    xa2_mastering_t *mv;

    if (eidx < 0 || !g_engines[eidx].in_use) {
        return xa2_set_err(E_INVALIDARG);
    }
    if (pOut == NULL && FrameCount > 0u) {
        return xa2_set_err(E_POINTER);
    }
    midx = xa2_handle_idx(g_engines[eidx].mastering_handle,
                          XA2_KIND_MASTERING, XA2_MAX_MASTERING_VOICES);
    if (midx < 0 || !g_mastering[midx].in_use) {
        return xa2_set_err(XAUDIO2_E_INVALID_CALL);
    }
    mv = &g_mastering[midx];
    if (!g_engines[eidx].running) {
        xa2_memset(pOut, 0, (size_t)FrameCount * mv->channels * sizeof(float));
        return xa2_set_err(S_OK);
    }
    while (remaining > 0u) {
        UINT32 block = (remaining > XA2_MAX_MIX_BLOCK) ? XA2_MAX_MIX_BLOCK : remaining;
        xa2_mix_block(&g_engines[eidx], (UINT32)eidx, mv,
                      pOut + offset * mv->channels, block);
        offset += block;
        remaining -= block;
    }
    return xa2_set_err(S_OK);
}

WASM_EXPORT UINT32 XAudio2_GetVoicePoolStats(UINT32 hEngine, UINT32 *pMasterCount,
                                             UINT32 *pSubmixCount, UINT32 *pSourceCount) {
    int eidx = xa2_handle_idx(hEngine, XA2_KIND_ENGINE, XA2_MAX_ENGINES);
    UINT32 i, mc = 0u, sc = 0u, src = 0u;
    if (eidx < 0 || !g_engines[eidx].in_use) {
        if (pMasterCount) *pMasterCount = 0u;
        if (pSubmixCount) *pSubmixCount = 0u;
        if (pSourceCount) *pSourceCount = 0u;
        return 0u;
    }
    for (i = 0u; i < XA2_MAX_MASTERING_VOICES; i++) {
        if (g_mastering[i].in_use && g_mastering[i].engine_idx == (UINT32)eidx) mc++;
    }
    for (i = 0u; i < XA2_MAX_SUBMIX_VOICES; i++) {
        if (g_submixes[i].in_use && g_submixes[i].engine_idx == (UINT32)eidx) sc++;
    }
    for (i = 0u; i < XA2_MAX_SOURCE_VOICES; i++) {
        if (g_sources[i].in_use && g_sources[i].engine_idx == (UINT32)eidx) src++;
    }
    if (pMasterCount) *pMasterCount = mc;
    if (pSubmixCount) *pSubmixCount = sc;
    if (pSourceCount) *pSourceCount = src;
    return mc + sc + src;
}
