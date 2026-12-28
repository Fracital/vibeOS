/*
 * Modern Windows RIFF/WAVE container and PCM/IEEE-float/G.711 codec core
 * for standalone freestanding wasm32.
 *
 * Backing libraries:
 *   - winmm.dll (waveOut/waveIn/mmio RIFF/WAVE container and PCM helpers)
 *   - mmdevapi.dll (WASAPI WAVEFORMATEX / WAVEFORMATEXTENSIBLE / mix format)
 *
 * Specifications:
 *   - Microsoft RIFF / WAVE audio file format:
 *       RIFF/WAVE, fmt , data, fact, LIST/INFO, JUNK chunks with 2-byte padding.
 *   - WAVEFORMATEX (18 bytes) and WAVEFORMATEXTENSIBLE (40 bytes) with
 *       KSDATAFORMAT_SUBTYPE_PCM, _IEEE_FLOAT, _ALAW, _MULAW GUIDs.
 *   - ITU-T G.711 A-law and mu-law companding (13-bit / 14-bit linear <-> 8-bit).
 *   - Linear sample conversion across PCM8, PCM16, PCM24, PCM32, IEEE float32,
 *       A-law, and mu-law.
 *   - Stereo/mono mixing and linear-interpolation interleaved PCM16 resampler.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint64_t QWORD;

/* ---- Status / error codes ---- */

#define WAV_OK                  0
#define WAV_ERR_INVALID        -1
#define WAV_ERR_BUFFER_SMALL   -2
#define WAV_ERR_BAD_RIFF       -3
#define WAV_ERR_BAD_WAVE       -4
#define WAV_ERR_TRUNCATED      -5
#define WAV_ERR_NO_FMT         -6
#define WAV_ERR_NO_DATA        -7
#define WAV_ERR_BAD_FMT        -8
#define WAV_ERR_UNSUPPORTED    -9
#define WAV_ERR_OVERFLOW       -10
#define WAV_ERR_NOT_PARSED     -11
#define WAV_ERR_NOT_FOUND      -12

/* ---- FourCC constants (little-endian) ---- */

#define FOURCC_LE(a, b, c, d) \
    ((DWORD)(BYTE)(a) | ((DWORD)(BYTE)(b) << 8) | ((DWORD)(BYTE)(c) << 16) | ((DWORD)(BYTE)(d) << 24))

#define WAV_FOURCC_RIFF FOURCC_LE('R', 'I', 'F', 'F')
#define WAV_FOURCC_WAVE FOURCC_LE('W', 'A', 'V', 'E')
#define WAV_FOURCC_FMT  FOURCC_LE('f', 'm', 't', ' ')
#define WAV_FOURCC_DATA FOURCC_LE('d', 'a', 't', 'a')
#define WAV_FOURCC_FACT FOURCC_LE('f', 'a', 'c', 't')
#define WAV_FOURCC_LIST FOURCC_LE('L', 'I', 'S', 'T')
#define WAV_FOURCC_INFO FOURCC_LE('I', 'N', 'F', 'O')
#define WAV_FOURCC_JUNK FOURCC_LE('J', 'U', 'N', 'K')

/* ---- WAVE format tags ---- */

#define WAVE_FORMAT_UNKNOWN     0x0000u
#define WAVE_FORMAT_PCM         0x0001u
#define WAVE_FORMAT_IEEE_FLOAT  0x0003u
#define WAVE_FORMAT_ALAW        0x0006u
#define WAVE_FORMAT_MULAW       0x0007u
#define WAVE_FORMAT_EXTENSIBLE  0xFFFEu

/* ---- Normalized sample encoding IDs for wav_convert_samples ---- */

#define WAV_ENC_UNKNOWN  0u
#define WAV_ENC_PCM8     1u
#define WAV_ENC_PCM16    2u
#define WAV_ENC_PCM24    3u
#define WAV_ENC_PCM32    4u
#define WAV_ENC_F32      5u
#define WAV_ENC_ALAW     6u
#define WAV_ENC_MULAW    7u

/* ---- Limits and static buffers ---- */

#define WAV_MAX_CHUNKS      64u
#define WAV_MAX_INFO_ITEMS  16u
#define WAV_MAX_INFO_LEN    64u
#define WAV_MAX_CHANNELS    32u
#define WAV_MAX_SAMPLE_RATE 768000u
#define WAV_MAX_JUNK_BYTES  65536u

#define WAV_IN_BUF_CAP      65536u
#define WAV_OUT_BUF_CAP     131072u

static BYTE g_wav_in_buf[WAV_IN_BUF_CAP];
static BYTE g_wav_out_buf[WAV_OUT_BUF_CAP];

/* ---- Structures ---- */

typedef struct {
    DWORD fourcc;
    DWORD chunk_offset;   /* Offset of FourCC header from start of file */
    DWORD payload_offset; /* Offset of chunk data from start of file */
    DWORD size;           /* Unpadded payload size */
} WavChunkEntry;

typedef struct {
    DWORD fourcc;
    DWORD len;
    BYTE  value[WAV_MAX_INFO_LEN];
} WavInfoItem;

typedef struct {
    BYTE  parsed;
    DWORD file_size;
    DWORD riff_size;

    /* WAVEFORMAT / WAVEFORMATEX */
    WORD  format_tag;
    WORD  effective_format_tag;
    WORD  channels;
    DWORD sample_rate;
    DWORD avg_bytes_per_sec;
    WORD  block_align;
    WORD  bits_per_sample;
    WORD  cb_size;

    /* WAVEFORMATEXTENSIBLE */
    BYTE  is_extensible;
    WORD  valid_bits_per_sample;
    DWORD channel_mask;
    BYTE  subformat_guid[16];

    /* Chunk offsets/sizes */
    BYTE  has_fmt;
    DWORD fmt_offset;
    DWORD fmt_size;

    BYTE  has_data;
    DWORD data_offset;
    DWORD data_size;
    DWORD frame_count;

    BYTE  has_fact;
    DWORD fact_sample_length;

    BYTE  has_junk;
    DWORD junk_offset;
    DWORD junk_size;
    DWORD junk_count;

    DWORD chunk_count;
    WavChunkEntry chunks[WAV_MAX_CHUNKS];

    DWORD info_count;
    WavInfoItem info_items[WAV_MAX_INFO_ITEMS];
} WavFileState;

typedef struct {
    WORD  format_tag;
    WORD  channels;
    DWORD sample_rate;
    WORD  bits_per_sample;

    BYTE  use_extensible;
    WORD  valid_bits_per_sample;
    DWORD channel_mask;
    BYTE  subformat_guid[16];

    BYTE  include_fact;
    DWORD fact_sample_length;

    DWORD junk_bytes;

    DWORD info_count;
    WavInfoItem info_items[WAV_MAX_INFO_ITEMS];
} WavBuildState;

static WavFileState  g_wav_state;
static WavBuildState g_wav_build;

/* ---- Freestanding memory helpers ---- */

/* Prevent clang from lowering byte loops into imported libc memcpy/memset. */
INTERNAL __attribute__((noinline)) void wav_zero(BYTE *dst, DWORD n) {
    volatile BYTE *p = dst;
    for (DWORD i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL __attribute__((noinline)) void wav_copy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = dst;
    for (DWORD i = 0; i < n; i++) {
        d[i] = src[i];
    }
}

INTERNAL int wav_eq(const BYTE *a, const BYTE *b, DWORD n) {
    for (DWORD i = 0; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

/* ---- Little-endian read/write helpers ---- */

INTERNAL WORD read_u16_le(const BYTE *p) {
    return (WORD)((DWORD)p[0] | ((DWORD)p[1] << 8));
}

INTERNAL DWORD read_u32_le(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL LONG read_i16_le(const BYTE *p) {
    WORD u = read_u16_le(p);
    return (u & 0x8000u) ? ((LONG)u - 65536) : (LONG)u;
}

INTERNAL LONG read_i24_le(const BYTE *p) {
    DWORD u = (DWORD)p[0] | ((DWORD)p[1] << 8) | ((DWORD)p[2] << 16);
    if (u & 0x800000u) {
        u |= 0xFF000000u;
    }
    return (LONG)u;
}

INTERNAL void write_i24_le(BYTE *p, LONG v) {
    DWORD u = (DWORD)v;
    p[0] = (BYTE)(u & 0xFFu);
    p[1] = (BYTE)((u >> 8) & 0xFFu);
    p[2] = (BYTE)((u >> 16) & 0xFFu);
}

INTERNAL LONG read_i32_le(const BYTE *p) {
    return (LONG)read_u32_le(p);
}

INTERNAL void write_i32_le(BYTE *p, LONG v) {
    write_u32_le(p, (DWORD)v);
}

INTERNAL float read_f32_le(const BYTE *p) {
    union {
        DWORD u;
        float f;
    } conv;
    conv.u = read_u32_le(p);
    return conv.f;
}

INTERNAL void write_f32_le(BYTE *p, float v) {
    union {
        DWORD u;
        float f;
    } conv;
    conv.f = v;
    write_u32_le(p, conv.u);
}

INTERNAL int wav_is_nan(float x) {
    return !(x == x);
}

INTERNAL float wav_clamp_f32(float x) {
    if (wav_is_nan(x)) return 0.0f;
    if (x > 1.0f) return 1.0f;
    if (x < -1.0f) return -1.0f;
    return x;
}

INTERNAL LONG wav_clamp_i16(LONG x) {
    if (x > 32767) return 32767;
    if (x < -32768) return -32768;
    return x;
}

INTERNAL LONG wav_clamp_i24(LONG x) {
    if (x > 8388607) return 8388607;
    if (x < -8388608) return -8388608;
    return x;
}

INTERNAL LONG wav_round_f32_to_i32(float x) {
    if (x >= 0.0f) {
        return (LONG)(x + 0.5f);
    }
    return (LONG)(x - 0.5f);
}

INTERNAL LONG wav_f32_to_i16(float x) {
    float c = wav_clamp_f32(x);
    if (c >= 1.0f) return 32767;
    if (c <= -1.0f) return -32768;
    return wav_clamp_i16(wav_round_f32_to_i32(c * 32768.0f));
}

INTERNAL LONG wav_f32_to_i24(float x) {
    float c = wav_clamp_f32(x);
    if (c >= 1.0f) return 8388607;
    if (c <= -1.0f) return -8388608;
    return wav_clamp_i24(wav_round_f32_to_i32(c * 8388608.0f));
}

INTERNAL LONG wav_f32_to_i32(float x) {
    float c = wav_clamp_f32(x);
    double d = (double)c * 2147483648.0;
    if (d >= 2147483647.0) return 2147483647;
    if (d <= -2147483648.0) return (LONG)(-2147483647 - 1);
    return (d >= 0.0) ? (LONG)(d + 0.5) : (LONG)(d - 0.5);
}

/* ---- KSDATAFORMAT_SUBTYPE_* GUID helpers ---- */

/* Common tail bytes for Microsoft audio subtype GUIDs:
 * {XXXXXXXX-0000-0010-8000-00aa00389b71} */
static const BYTE k_ks_subtype_tail[12] = {
    0x00u, 0x00u,
    0x10u, 0x00u,
    0x80u, 0x00u,
    0x00u, 0xAAu, 0x00u, 0x38u, 0x9Bu, 0x71u
};

INTERNAL void wav_make_subtype_guid(DWORD format_tag, BYTE *out_16) {
    write_u32_le(out_16, format_tag);
    wav_copy(out_16 + 4, k_ks_subtype_tail, 12u);
}

INTERNAL WORD wav_guid_to_format_tag(const BYTE *guid_16) {
    if (!wav_eq(guid_16 + 4, k_ks_subtype_tail, 12u)) {
        return WAVE_FORMAT_UNKNOWN;
    }
    DWORD tag = read_u32_le(guid_16);
    if (tag == WAVE_FORMAT_PCM ||
        tag == WAVE_FORMAT_IEEE_FLOAT ||
        tag == WAVE_FORMAT_ALAW ||
        tag == WAVE_FORMAT_MULAW) {
        return (WORD)tag;
    }
    return WAVE_FORMAT_UNKNOWN;
}

/* ---- Static buffer exports ---- */

WASM_EXPORT DWORD wav_get_in_buf(void) {
    return (DWORD)(uintptr_t)g_wav_in_buf;
}

WASM_EXPORT DWORD wav_get_in_cap(void) {
    return WAV_IN_BUF_CAP;
}

WASM_EXPORT DWORD wav_get_out_buf(void) {
    return (DWORD)(uintptr_t)g_wav_out_buf;
}

WASM_EXPORT DWORD wav_get_out_cap(void) {
    return WAV_OUT_BUF_CAP;
}

WASM_EXPORT DWORD wav_fourcc_make(BYTE a, BYTE b, BYTE c, BYTE d) {
    return FOURCC_LE(a, b, c, d);
}

WASM_EXPORT int wav_get_subtype_guid(DWORD format_tag, BYTE *out_16) {
    if (!out_16) return WAV_ERR_INVALID;
    if (format_tag != WAVE_FORMAT_PCM &&
        format_tag != WAVE_FORMAT_IEEE_FLOAT &&
        format_tag != WAVE_FORMAT_ALAW &&
        format_tag != WAVE_FORMAT_MULAW) {
        return WAV_ERR_UNSUPPORTED;
    }
    wav_make_subtype_guid(format_tag, out_16);
    return WAV_OK;
}

WASM_EXPORT int wav_is_valid_subtype_guid(const BYTE *guid_16) {
    if (!guid_16) return 0;
    return wav_guid_to_format_tag(guid_16) != WAVE_FORMAT_UNKNOWN ? 1 : 0;
}

/* ---- ITU-T G.711 A-law and mu-law codec ---- */

#define G711_MULAW_BIAS 0x84
#define G711_MULAW_CLIP 32635
#define G711_ALAW_CLIP  32635

WASM_EXPORT DWORD wav_alaw_encode_sample(LONG pcm16) {
    LONG sample = wav_clamp_i16(pcm16);
    DWORD sign = 0x80u;
    if (sample < 0) {
        sign = 0x00u;
        sample = -sample;
        if (sample > G711_ALAW_CLIP) sample = G711_ALAW_CLIP;
    } else if (sample > G711_ALAW_CLIP) {
        sample = G711_ALAW_CLIP;
    }

    DWORD exp = 7u;
    for (DWORD exp_mask = 0x4000u; (sample & (LONG)exp_mask) == 0 && exp > 0u; exp--, exp_mask >>= 1) {
    }

    DWORD mant;
    if (exp == 0u) {
        mant = ((DWORD)sample >> 4) & 0x0Fu;
    } else {
        mant = ((DWORD)sample >> (exp + 3u)) & 0x0Fu;
    }

    DWORD alaw = sign | (exp << 4) | mant;
    return alaw ^ 0x55u;
}

WASM_EXPORT LONG wav_alaw_decode_sample(BYTE alaw_in) {
    DWORD a = (DWORD)alaw_in ^ 0x55u;
    DWORD sign = a & 0x80u;
    DWORD exp = (a >> 4) & 0x07u;
    DWORD mant = a & 0x0Fu;
    LONG sample;
    if (exp == 0u) {
        sample = (LONG)((mant << 4) + 8u);
    } else {
        sample = (LONG)(((mant << 4) + 0x108u) << (exp - 1u));
    }
    return sign ? sample : -sample;
}

WASM_EXPORT DWORD wav_mulaw_encode_sample(LONG pcm16) {
    LONG sample = wav_clamp_i16(pcm16);
    DWORD sign = 0x00u;
    if (sample < 0) {
        sign = 0x80u;
        sample = -sample;
    }
    if (sample > G711_MULAW_CLIP) {
        sample = G711_MULAW_CLIP;
    }
    sample += G711_MULAW_BIAS;

    DWORD exp = 7u;
    for (DWORD exp_mask = 0x4000u; (sample & (LONG)exp_mask) == 0 && exp > 0u; exp--, exp_mask >>= 1) {
    }
    DWORD mant = ((DWORD)sample >> (exp + 3u)) & 0x0Fu;
    DWORD mulaw = ~(sign | (exp << 4) | mant);
    return mulaw & 0xFFu;
}

WASM_EXPORT LONG wav_mulaw_decode_sample(BYTE mulaw_in) {
    DWORD u = ~((DWORD)mulaw_in) & 0xFFu;
    DWORD sign = u & 0x80u;
    DWORD exp = (u >> 4) & 0x07u;
    DWORD mant = u & 0x0Fu;
    LONG sample = (LONG)(((mant << 3) + 0x84u) << exp) - G711_MULAW_BIAS;
    return sign ? -sample : sample;
}

WASM_EXPORT int wav_alaw_encode_buf(const BYTE *pcm16_in, DWORD sample_count, BYTE *out, DWORD out_cap) {
    if (!pcm16_in || !out) return WAV_ERR_INVALID;
    if (out_cap < sample_count) return WAV_ERR_BUFFER_SMALL;
    for (DWORD i = 0; i < sample_count; i++) {
        out[i] = (BYTE)wav_alaw_encode_sample(read_i16_le(pcm16_in + (i * 2u)));
    }
    return (int)sample_count;
}

WASM_EXPORT int wav_alaw_decode_buf(const BYTE *alaw_in, DWORD sample_count, BYTE *pcm16_out, DWORD out_cap) {
    if (!alaw_in || !pcm16_out) return WAV_ERR_INVALID;
    if (sample_count > 0x7FFFFFFFu) return WAV_ERR_OVERFLOW;
    DWORD needed = sample_count * 2u;
    if (out_cap < needed) return WAV_ERR_BUFFER_SMALL;
    for (DWORD i = 0; i < sample_count; i++) {
        write_u16_le(pcm16_out + (i * 2u), (WORD)(LONG)wav_alaw_decode_sample(alaw_in[i]));
    }
    return (int)needed;
}

WASM_EXPORT int wav_mulaw_encode_buf(const BYTE *pcm16_in, DWORD sample_count, BYTE *out, DWORD out_cap) {
    if (!pcm16_in || !out) return WAV_ERR_INVALID;
    if (out_cap < sample_count) return WAV_ERR_BUFFER_SMALL;
    for (DWORD i = 0; i < sample_count; i++) {
        out[i] = (BYTE)wav_mulaw_encode_sample(read_i16_le(pcm16_in + (i * 2u)));
    }
    return (int)sample_count;
}

WASM_EXPORT int wav_mulaw_decode_buf(const BYTE *mulaw_in, DWORD sample_count, BYTE *pcm16_out, DWORD out_cap) {
    if (!mulaw_in || !pcm16_out) return WAV_ERR_INVALID;
    if (sample_count > 0x7FFFFFFFu) return WAV_ERR_OVERFLOW;
    DWORD needed = sample_count * 2u;
    if (out_cap < needed) return WAV_ERR_BUFFER_SMALL;
    for (DWORD i = 0; i < sample_count; i++) {
        write_u16_le(pcm16_out + (i * 2u), (WORD)(LONG)wav_mulaw_decode_sample(mulaw_in[i]));
    }
    return (int)needed;
}

/* ---- Sample format conversion ---- */

WASM_EXPORT DWORD wav_sample_size(DWORD enc) {
    switch (enc) {
        case WAV_ENC_PCM8:  return 1u;
        case WAV_ENC_PCM16: return 2u;
        case WAV_ENC_PCM24: return 3u;
        case WAV_ENC_PCM32: return 4u;
        case WAV_ENC_F32:   return 4u;
        case WAV_ENC_ALAW:  return 1u;
        case WAV_ENC_MULAW: return 1u;
        default:            return 0u;
    }
}

WASM_EXPORT DWORD wav_enc_from_wave(DWORD format_tag, DWORD bits_per_sample) {
    if (format_tag == WAVE_FORMAT_PCM) {
        if (bits_per_sample == 8u)  return WAV_ENC_PCM8;
        if (bits_per_sample == 16u) return WAV_ENC_PCM16;
        if (bits_per_sample == 24u) return WAV_ENC_PCM24;
        if (bits_per_sample == 32u) return WAV_ENC_PCM32;
        return WAV_ENC_UNKNOWN;
    }
    if (format_tag == WAVE_FORMAT_IEEE_FLOAT && bits_per_sample == 32u) {
        return WAV_ENC_F32;
    }
    if (format_tag == WAVE_FORMAT_ALAW && bits_per_sample == 8u) {
        return WAV_ENC_ALAW;
    }
    if (format_tag == WAVE_FORMAT_MULAW && bits_per_sample == 8u) {
        return WAV_ENC_MULAW;
    }
    return WAV_ENC_UNKNOWN;
}

INTERNAL LONG wav_read_sample_i32(const BYTE *src, DWORD enc) {
    switch (enc) {
        case WAV_ENC_PCM8:
            return ((LONG)src[0] - 128) << 24;
        case WAV_ENC_PCM16:
            return (LONG)((DWORD)read_i16_le(src) << 16);
        case WAV_ENC_PCM24:
            return (LONG)((DWORD)read_i24_le(src) << 8);
        case WAV_ENC_PCM32:
            return read_i32_le(src);
        case WAV_ENC_F32:
            return wav_f32_to_i32(read_f32_le(src));
        case WAV_ENC_ALAW:
            return (LONG)((DWORD)wav_alaw_decode_sample(src[0]) << 16);
        case WAV_ENC_MULAW:
            return (LONG)((DWORD)wav_mulaw_decode_sample(src[0]) << 16);
        default:
            return 0;
    }
}

INTERNAL float wav_read_sample_f32(const BYTE *src, DWORD enc) {
    switch (enc) {
        case WAV_ENC_PCM8:
            return (float)((LONG)src[0] - 128) / 128.0f;
        case WAV_ENC_PCM16:
            return (float)read_i16_le(src) / 32768.0f;
        case WAV_ENC_PCM24:
            return (float)read_i24_le(src) / 8388608.0f;
        case WAV_ENC_PCM32:
            return (float)((double)read_i32_le(src) / 2147483648.0);
        case WAV_ENC_F32:
            return wav_clamp_f32(read_f32_le(src));
        case WAV_ENC_ALAW:
            return (float)wav_alaw_decode_sample(src[0]) / 32768.0f;
        case WAV_ENC_MULAW:
            return (float)wav_mulaw_decode_sample(src[0]) / 32768.0f;
        default:
            return 0.0f;
    }
}

WASM_EXPORT int wav_convert_samples(
    const BYTE *in,
    DWORD in_enc,
    DWORD sample_count,
    BYTE *out,
    DWORD out_enc,
    DWORD out_cap
) {
    if (!in || !out) return WAV_ERR_INVALID;
    DWORD in_sz = wav_sample_size(in_enc);
    DWORD out_sz = wav_sample_size(out_enc);
    if (in_sz == 0u || out_sz == 0u) return WAV_ERR_UNSUPPORTED;

    QWORD needed64 = (QWORD)sample_count * (QWORD)out_sz;
    if (needed64 > 0x7FFFFFFFu) return WAV_ERR_OVERFLOW;
    DWORD needed = (DWORD)needed64;
    if (out_cap < needed) return WAV_ERR_BUFFER_SMALL;

    if (in_enc == out_enc) {
        if (in != out) {
            wav_copy(out, in, needed);
        }
        return (int)needed;
    }

    for (DWORD i = 0; i < sample_count; i++) {
        const BYTE *sp = in + (i * in_sz);
        BYTE *dp = out + (i * out_sz);

        if (out_enc == WAV_ENC_F32) {
            write_f32_le(dp, wav_read_sample_f32(sp, in_enc));
        } else if (in_enc == WAV_ENC_F32) {
            float f = read_f32_le(sp);
            switch (out_enc) {
                case WAV_ENC_PCM8: {
                    LONG v = (wav_f32_to_i16(f) >> 8) + 128;
                    if (v < 0) v = 0;
                    if (v > 255) v = 255;
                    dp[0] = (BYTE)v;
                    break;
                }
                case WAV_ENC_PCM16:
                    write_u16_le(dp, (WORD)wav_f32_to_i16(f));
                    break;
                case WAV_ENC_PCM24:
                    write_i24_le(dp, wav_f32_to_i24(f));
                    break;
                case WAV_ENC_PCM32:
                    write_i32_le(dp, wav_f32_to_i32(f));
                    break;
                case WAV_ENC_ALAW:
                    dp[0] = (BYTE)wav_alaw_encode_sample(wav_f32_to_i16(f));
                    break;
                case WAV_ENC_MULAW:
                    dp[0] = (BYTE)wav_mulaw_encode_sample(wav_f32_to_i16(f));
                    break;
                default:
                    return WAV_ERR_UNSUPPORTED;
            }
        } else {
            LONG s32 = wav_read_sample_i32(sp, in_enc);
            switch (out_enc) {
                case WAV_ENC_PCM8:
                    dp[0] = (BYTE)(((s32 >> 24) + 128) & 0xFF);
                    break;
                case WAV_ENC_PCM16:
                    write_u16_le(dp, (WORD)(s32 >> 16));
                    break;
                case WAV_ENC_PCM24:
                    write_i24_le(dp, s32 >> 8);
                    break;
                case WAV_ENC_PCM32:
                    write_i32_le(dp, s32);
                    break;
                case WAV_ENC_ALAW:
                    dp[0] = (BYTE)wav_alaw_encode_sample(s32 >> 16);
                    break;
                case WAV_ENC_MULAW:
                    dp[0] = (BYTE)wav_mulaw_encode_sample(s32 >> 16);
                    break;
                default:
                    return WAV_ERR_UNSUPPORTED;
            }
        }
    }

    return (int)needed;
}

/* ---- Channel mixing ---- */

WASM_EXPORT int wav_stereo_to_mono_pcm16(const BYTE *in, DWORD frame_count, BYTE *out, DWORD out_cap) {
    if (!in || !out) return WAV_ERR_INVALID;
    if (frame_count > 0x3FFFFFFFu) return WAV_ERR_OVERFLOW;
    DWORD needed = frame_count * 2u;
    if (out_cap < needed) return WAV_ERR_BUFFER_SMALL;
    for (DWORD i = 0; i < frame_count; i++) {
        LONG l = read_i16_le(in + (i * 4u));
        LONG r = read_i16_le(in + (i * 4u) + 2u);
        LONG m = (l + r) / 2;
        write_u16_le(out + (i * 2u), (WORD)wav_clamp_i16(m));
    }
    return (int)needed;
}

WASM_EXPORT int wav_mono_to_stereo_pcm16(const BYTE *in, DWORD frame_count, BYTE *out, DWORD out_cap) {
    if (!in || !out) return WAV_ERR_INVALID;
    if (frame_count > 0x1FFFFFFFu) return WAV_ERR_OVERFLOW;
    DWORD needed = frame_count * 4u;
    if (out_cap < needed) return WAV_ERR_BUFFER_SMALL;
    /* Iterate backwards so in-place conversion is also safe. */
    for (DWORD i = frame_count; i > 0u; i--) {
        DWORD idx = i - 1u;
        WORD s = read_u16_le(in + (idx * 2u));
        write_u16_le(out + (idx * 4u), s);
        write_u16_le(out + (idx * 4u) + 2u, s);
    }
    return (int)needed;
}

WASM_EXPORT int wav_stereo_to_mono_f32(const BYTE *in, DWORD frame_count, BYTE *out, DWORD out_cap) {
    if (!in || !out) return WAV_ERR_INVALID;
    if (frame_count > 0x1FFFFFFFu) return WAV_ERR_OVERFLOW;
    DWORD needed = frame_count * 4u;
    if (out_cap < needed) return WAV_ERR_BUFFER_SMALL;
    for (DWORD i = 0; i < frame_count; i++) {
        float l = read_f32_le(in + (i * 8u));
        float r = read_f32_le(in + (i * 8u) + 4u);
        write_f32_le(out + (i * 4u), 0.5f * (l + r));
    }
    return (int)needed;
}

WASM_EXPORT int wav_mono_to_stereo_f32(const BYTE *in, DWORD frame_count, BYTE *out, DWORD out_cap) {
    if (!in || !out) return WAV_ERR_INVALID;
    if (frame_count > 0x0FFFFFFFu) return WAV_ERR_OVERFLOW;
    DWORD needed = frame_count * 8u;
    if (out_cap < needed) return WAV_ERR_BUFFER_SMALL;
    for (DWORD i = frame_count; i > 0u; i--) {
        DWORD idx = i - 1u;
        DWORD s = read_u32_le(in + (idx * 4u));
        write_u32_le(out + (idx * 8u), s);
        write_u32_le(out + (idx * 8u) + 4u, s);
    }
    return (int)needed;
}

WASM_EXPORT int wav_apply_gain_pcm16(BYTE *buf, DWORD sample_count, float gain) {
    if (!buf) return WAV_ERR_INVALID;
    if (wav_is_nan(gain)) gain = 0.0f;
    for (DWORD i = 0; i < sample_count; i++) {
        LONG s = read_i16_le(buf + (i * 2u));
        LONG scaled = wav_clamp_i16(wav_round_f32_to_i32((float)s * gain));
        write_u16_le(buf + (i * 2u), (WORD)scaled);
    }
    return WAV_OK;
}

/* ---- Linear PCM16 resampler ---- */

WASM_EXPORT DWORD wav_resample_calc_frames(DWORD in_frames, DWORD in_rate, DWORD out_rate) {
    if (in_frames == 0u || in_rate == 0u || out_rate == 0u) {
        return 0u;
    }
    QWORD out_frames = ((QWORD)in_frames * (QWORD)out_rate) / (QWORD)in_rate;
    if (out_frames == 0u) {
        return 1u;
    }
    if (out_frames > 0x7FFFFFFFu) {
        return 0x7FFFFFFFu;
    }
    return (DWORD)out_frames;
}

WASM_EXPORT int wav_resample_pcm16_linear(
    const BYTE *in,
    DWORD in_frames,
    DWORD in_rate,
    DWORD channels,
    BYTE *out,
    DWORD out_cap_frames,
    DWORD out_rate
) {
    if (!in || !out) return WAV_ERR_INVALID;
    if (in_rate == 0u || out_rate == 0u) return WAV_ERR_INVALID;
    if (channels == 0u || channels > WAV_MAX_CHANNELS) return WAV_ERR_INVALID;
    if (in_frames == 0u) return 0;

    DWORD out_frames = wav_resample_calc_frames(in_frames, in_rate, out_rate);
    if (out_frames > out_cap_frames) {
        return WAV_ERR_BUFFER_SMALL;
    }

    if (in_rate == out_rate) {
        QWORD bytes64 = (QWORD)in_frames * (QWORD)channels * 2u;
        if (bytes64 > 0x7FFFFFFFu) return WAV_ERR_OVERFLOW;
        if (in != out) {
            wav_copy(out, in, (DWORD)bytes64);
        }
        return (int)in_frames;
    }

    DWORD last_frame = in_frames - 1u;
    for (DWORD i = 0; i < out_frames; i++) {
        QWORD num = (QWORD)i * (QWORD)in_rate;
        DWORD idx0 = (DWORD)(num / (QWORD)out_rate);
        QWORD rem = num % (QWORD)out_rate;
        if (idx0 > last_frame) {
            idx0 = last_frame;
            rem = 0u;
        }
        DWORD idx1 = (idx0 < last_frame) ? (idx0 + 1u) : last_frame;

        DWORD base0 = idx0 * channels * 2u;
        DWORD base1 = idx1 * channels * 2u;
        DWORD obase = i * channels * 2u;

        for (DWORD ch = 0; ch < channels; ch++) {
            LONG s0 = read_i16_le(in + base0 + (ch * 2u));
            LONG s1 = read_i16_le(in + base1 + (ch * 2u));
            int64_t diff = (int64_t)(s1 - s0);
            int64_t interp = (int64_t)s0 + (diff * (int64_t)rem) / (int64_t)out_rate;
            write_u16_le(out + obase + (ch * 2u), (WORD)wav_clamp_i16((LONG)interp));
        }
    }

    return (int)out_frames;
}

/* ---- Signal diagnostics ---- */

WASM_EXPORT DWORD wav_calc_duration_ms(DWORD frame_count, DWORD sample_rate) {
    if (sample_rate == 0u) return 0u;
    return (DWORD)(((QWORD)frame_count * 1000u) / (QWORD)sample_rate);
}

WASM_EXPORT DWORD wav_calc_peak_pcm16(const BYTE *in, DWORD sample_count) {
    if (!in || sample_count == 0u) return 0u;
    DWORD peak = 0u;
    for (DWORD i = 0; i < sample_count; i++) {
        LONG s = read_i16_le(in + (i * 2u));
        DWORD mag = (s < 0) ? (DWORD)(-s) : (DWORD)s;
        if (mag > peak) peak = mag;
    }
    return peak;
}

WASM_EXPORT float wav_calc_rms_pcm16(const BYTE *in, DWORD sample_count) {
    if (!in || sample_count == 0u) return 0.0f;
    double sum_sq = 0.0;
    for (DWORD i = 0; i < sample_count; i++) {
        double s = (double)read_i16_le(in + (i * 2u)) / 32768.0;
        sum_sq += s * s;
    }
    double mean = sum_sq / (double)sample_count;
    if (mean <= 0.0) return 0.0f;
    /* Newton-Raphson sqrt so we never depend on libm. */
    double x = mean;
    if (x < 1.0) x = 1.0;
    for (int iter = 0; iter < 24; iter++) {
        x = 0.5 * (x + (mean / x));
    }
    return (float)x;
}

/* ---- Format validation ---- */

WASM_EXPORT int wav_validate_format(
    DWORD format_tag,
    DWORD channels,
    DWORD sample_rate,
    DWORD bits_per_sample,
    DWORD block_align,
    DWORD avg_bytes_per_sec
) {
    if (channels == 0u || channels > WAV_MAX_CHANNELS) return WAV_ERR_BAD_FMT;
    if (sample_rate == 0u || sample_rate > WAV_MAX_SAMPLE_RATE) return WAV_ERR_BAD_FMT;

    if (format_tag == WAVE_FORMAT_PCM) {
        if (bits_per_sample != 8u && bits_per_sample != 16u &&
            bits_per_sample != 24u && bits_per_sample != 32u) {
            return WAV_ERR_BAD_FMT;
        }
    } else if (format_tag == WAVE_FORMAT_IEEE_FLOAT) {
        if (bits_per_sample != 32u && bits_per_sample != 64u) {
            return WAV_ERR_BAD_FMT;
        }
    } else if (format_tag == WAVE_FORMAT_ALAW || format_tag == WAVE_FORMAT_MULAW) {
        if (bits_per_sample != 8u) {
            return WAV_ERR_BAD_FMT;
        }
    } else {
        return WAV_ERR_UNSUPPORTED;
    }

    DWORD expected_align = (channels * bits_per_sample) / 8u;
    if (block_align != expected_align) return WAV_ERR_BAD_FMT;
    if (avg_bytes_per_sec != sample_rate * expected_align) return WAV_ERR_BAD_FMT;
    return WAV_OK;
}

/* ---- RIFF/WAVE parser ---- */

INTERNAL void wav_parse_list_info(const BYTE *payload, DWORD size) {
    DWORD pos = 4u; /* Skip "INFO" form type */
    while (pos + 8u <= size) {
        DWORD item_fcc = read_u32_le(payload + pos);
        DWORD item_sz = read_u32_le(payload + pos + 4u);
        DWORD item_data = pos + 8u;
        if (item_sz > size - item_data) {
            break;
        }
        if (g_wav_state.info_count < WAV_MAX_INFO_ITEMS) {
            WavInfoItem *slot = &g_wav_state.info_items[g_wav_state.info_count++];
            slot->fourcc = item_fcc;
            DWORD copy_len = item_sz;
            if (copy_len >= WAV_MAX_INFO_LEN) {
                copy_len = WAV_MAX_INFO_LEN - 1u;
            }
            /* Trim trailing NUL bytes from stored length. */
            while (copy_len > 0u && payload[item_data + copy_len - 1u] == 0u) {
                copy_len--;
            }
            if (copy_len > 0u) {
                wav_copy(slot->value, payload + item_data, copy_len);
            }
            slot->value[copy_len] = 0u;
            slot->len = copy_len;
        }
        DWORD padded = item_sz + (item_sz & 1u);
        if (padded > size - item_data) {
            break;
        }
        pos = item_data + padded;
    }
}

INTERNAL int wav_parse_fmt_chunk(const BYTE *payload, DWORD size) {
    if (size < 16u) {
        return WAV_ERR_BAD_FMT;
    }
    WORD format_tag = read_u16_le(payload);
    WORD channels = read_u16_le(payload + 2u);
    DWORD sample_rate = read_u32_le(payload + 4u);
    DWORD avg_bytes = read_u32_le(payload + 8u);
    WORD block_align = read_u16_le(payload + 12u);
    WORD bits_per_sample = read_u16_le(payload + 14u);

    if (channels == 0u || channels > WAV_MAX_CHANNELS || sample_rate == 0u) {
        return WAV_ERR_BAD_FMT;
    }

    WORD cb_size = 0u;
    if (size >= 18u) {
        cb_size = read_u16_le(payload + 16u);
    }

    g_wav_state.format_tag = format_tag;
    g_wav_state.effective_format_tag = format_tag;
    g_wav_state.channels = channels;
    g_wav_state.sample_rate = sample_rate;
    g_wav_state.avg_bytes_per_sec = avg_bytes;
    g_wav_state.block_align = block_align;
    g_wav_state.bits_per_sample = bits_per_sample;
    g_wav_state.cb_size = cb_size;

    if (format_tag == WAVE_FORMAT_EXTENSIBLE) {
        if (size < 40u || cb_size < 22u) {
            return WAV_ERR_BAD_FMT;
        }
        g_wav_state.is_extensible = 1u;
        g_wav_state.valid_bits_per_sample = read_u16_le(payload + 18u);
        g_wav_state.channel_mask = read_u32_le(payload + 20u);
        wav_copy(g_wav_state.subformat_guid, payload + 24u, 16u);
        WORD resolved = wav_guid_to_format_tag(g_wav_state.subformat_guid);
        g_wav_state.effective_format_tag = resolved;
    } else {
        g_wav_state.valid_bits_per_sample = bits_per_sample;
    }

    return WAV_OK;
}

WASM_EXPORT int wav_parse(const BYTE *data, DWORD len) {
    wav_zero((BYTE *)&g_wav_state, (DWORD)sizeof(g_wav_state));
    if (!data) return WAV_ERR_INVALID;
    if (len < 12u) return WAV_ERR_TRUNCATED;

    if (read_u32_le(data) != WAV_FOURCC_RIFF) return WAV_ERR_BAD_RIFF;
    DWORD riff_size = read_u32_le(data + 4u);
    if (riff_size < 4u) return WAV_ERR_BAD_RIFF;
    if (read_u32_le(data + 8u) != WAV_FOURCC_WAVE) return WAV_ERR_BAD_WAVE;

    /* Clamp traversal to available buffer while enforcing chunk bounds. */
    DWORD end = len;
    if (riff_size <= len - 8u) {
        end = 8u + riff_size;
    }

    g_wav_state.file_size = len;
    g_wav_state.riff_size = riff_size;

    DWORD pos = 12u;
    while (pos + 8u <= end) {
        DWORD fcc = read_u32_le(data + pos);
        DWORD sz = read_u32_le(data + pos + 4u);
        DWORD payload_off = pos + 8u;
        if (sz > end - payload_off) {
            return WAV_ERR_TRUNCATED;
        }

        if (g_wav_state.chunk_count < WAV_MAX_CHUNKS) {
            WavChunkEntry *ce = &g_wav_state.chunks[g_wav_state.chunk_count++];
            ce->fourcc = fcc;
            ce->chunk_offset = pos;
            ce->payload_offset = payload_off;
            ce->size = sz;
        }

        if (fcc == WAV_FOURCC_FMT && !g_wav_state.has_fmt) {
            int rc = wav_parse_fmt_chunk(data + payload_off, sz);
            if (rc != WAV_OK) return rc;
            g_wav_state.has_fmt = 1u;
            g_wav_state.fmt_offset = payload_off;
            g_wav_state.fmt_size = sz;
        } else if (fcc == WAV_FOURCC_DATA && !g_wav_state.has_data) {
            g_wav_state.has_data = 1u;
            g_wav_state.data_offset = payload_off;
            g_wav_state.data_size = sz;
        } else if (fcc == WAV_FOURCC_FACT && !g_wav_state.has_fact && sz >= 4u) {
            g_wav_state.has_fact = 1u;
            g_wav_state.fact_sample_length = read_u32_le(data + payload_off);
        } else if (fcc == WAV_FOURCC_JUNK) {
            if (!g_wav_state.has_junk) {
                g_wav_state.has_junk = 1u;
                g_wav_state.junk_offset = payload_off;
                g_wav_state.junk_size = sz;
            }
            g_wav_state.junk_count++;
        } else if (fcc == WAV_FOURCC_LIST && sz >= 4u) {
            DWORD list_type = read_u32_le(data + payload_off);
            if (list_type == WAV_FOURCC_INFO) {
                wav_parse_list_info(data + payload_off, sz);
            }
        }

        DWORD padded = sz + (sz & 1u);
        if (padded > end - payload_off) {
            pos = end;
        } else {
            pos = payload_off + padded;
        }
    }

    if (!g_wav_state.has_fmt) return WAV_ERR_NO_FMT;
    if (!g_wav_state.has_data) return WAV_ERR_NO_DATA;

    if (g_wav_state.block_align > 0u) {
        g_wav_state.frame_count = g_wav_state.data_size / g_wav_state.block_align;
    }

    g_wav_state.parsed = 1u;
    return WAV_OK;
}

/* ---- Parser getters ---- */

WASM_EXPORT DWORD wav_get_format_tag(void)           { return g_wav_state.parsed ? g_wav_state.format_tag : 0u; }
WASM_EXPORT DWORD wav_get_effective_format_tag(void) { return g_wav_state.parsed ? g_wav_state.effective_format_tag : 0u; }
WASM_EXPORT DWORD wav_get_channels(void)             { return g_wav_state.parsed ? g_wav_state.channels : 0u; }
WASM_EXPORT DWORD wav_get_sample_rate(void)          { return g_wav_state.parsed ? g_wav_state.sample_rate : 0u; }
WASM_EXPORT DWORD wav_get_avg_bytes_per_sec(void)    { return g_wav_state.parsed ? g_wav_state.avg_bytes_per_sec : 0u; }
WASM_EXPORT DWORD wav_get_block_align(void)          { return g_wav_state.parsed ? g_wav_state.block_align : 0u; }
WASM_EXPORT DWORD wav_get_bits_per_sample(void)      { return g_wav_state.parsed ? g_wav_state.bits_per_sample : 0u; }
WASM_EXPORT DWORD wav_get_cb_size(void)              { return g_wav_state.parsed ? g_wav_state.cb_size : 0u; }
WASM_EXPORT DWORD wav_is_extensible(void)            { return g_wav_state.parsed ? g_wav_state.is_extensible : 0u; }
WASM_EXPORT DWORD wav_get_valid_bits(void)           { return g_wav_state.parsed ? g_wav_state.valid_bits_per_sample : 0u; }
WASM_EXPORT DWORD wav_get_channel_mask(void)         { return g_wav_state.parsed ? g_wav_state.channel_mask : 0u; }
WASM_EXPORT DWORD wav_get_data_offset(void)          { return g_wav_state.parsed ? g_wav_state.data_offset : 0u; }
WASM_EXPORT DWORD wav_get_data_size(void)            { return g_wav_state.parsed ? g_wav_state.data_size : 0u; }
WASM_EXPORT DWORD wav_get_frame_count(void)          { return g_wav_state.parsed ? g_wav_state.frame_count : 0u; }
WASM_EXPORT DWORD wav_has_fact(void)                 { return g_wav_state.parsed ? g_wav_state.has_fact : 0u; }
WASM_EXPORT DWORD wav_get_fact_samples(void)         { return g_wav_state.parsed ? g_wav_state.fact_sample_length : 0u; }
WASM_EXPORT DWORD wav_has_junk(void)                 { return g_wav_state.parsed ? g_wav_state.has_junk : 0u; }
WASM_EXPORT DWORD wav_get_junk_size(void)            { return g_wav_state.parsed ? g_wav_state.junk_size : 0u; }
WASM_EXPORT DWORD wav_get_junk_count(void)           { return g_wav_state.parsed ? g_wav_state.junk_count : 0u; }
WASM_EXPORT DWORD wav_get_chunk_count(void)          { return g_wav_state.parsed ? g_wav_state.chunk_count : 0u; }
WASM_EXPORT DWORD wav_get_info_count(void)           { return g_wav_state.parsed ? g_wav_state.info_count : 0u; }

WASM_EXPORT int wav_get_parsed_subtype_guid(BYTE *out_16) {
    if (!g_wav_state.parsed) return WAV_ERR_NOT_PARSED;
    if (!out_16) return WAV_ERR_INVALID;
    if (!g_wav_state.is_extensible) return WAV_ERR_NOT_FOUND;
    wav_copy(out_16, g_wav_state.subformat_guid, 16u);
    return WAV_OK;
}

WASM_EXPORT int wav_get_chunk_at(DWORD index, DWORD *out_fourcc, DWORD *out_offset, DWORD *out_size) {
    if (!g_wav_state.parsed) return WAV_ERR_NOT_PARSED;
    if (index >= g_wav_state.chunk_count) return WAV_ERR_NOT_FOUND;
    const WavChunkEntry *ce = &g_wav_state.chunks[index];
    if (out_fourcc) *out_fourcc = ce->fourcc;
    if (out_offset) *out_offset = ce->payload_offset;
    if (out_size)   *out_size = ce->size;
    return WAV_OK;
}

WASM_EXPORT int wav_find_chunk(DWORD fourcc, DWORD *out_offset, DWORD *out_size) {
    if (!g_wav_state.parsed) return WAV_ERR_NOT_PARSED;
    for (DWORD i = 0; i < g_wav_state.chunk_count; i++) {
        if (g_wav_state.chunks[i].fourcc == fourcc) {
            if (out_offset) *out_offset = g_wav_state.chunks[i].payload_offset;
            if (out_size)   *out_size = g_wav_state.chunks[i].size;
            return WAV_OK;
        }
    }
    return WAV_ERR_NOT_FOUND;
}

WASM_EXPORT int wav_get_info_value(DWORD fourcc, BYTE *out_buf, DWORD out_cap) {
    if (!g_wav_state.parsed) return WAV_ERR_NOT_PARSED;
    if (!out_buf || out_cap == 0u) return WAV_ERR_INVALID;
    for (DWORD i = 0; i < g_wav_state.info_count; i++) {
        const WavInfoItem *it = &g_wav_state.info_items[i];
        if (it->fourcc == fourcc) {
            if (it->len + 1u > out_cap) return WAV_ERR_BUFFER_SMALL;
            if (it->len > 0u) {
                wav_copy(out_buf, it->value, it->len);
            }
            out_buf[it->len] = 0u;
            return (int)it->len;
        }
    }
    return WAV_ERR_NOT_FOUND;
}

/* ---- RIFF/WAVE writer / builder ---- */

WASM_EXPORT int wav_write_header(
    BYTE *out,
    DWORD out_cap,
    DWORD format_tag,
    DWORD channels,
    DWORD sample_rate,
    DWORD bits_per_sample,
    DWORD data_bytes
) {
    if (!out) return WAV_ERR_INVALID;
    if (channels == 0u || channels > WAV_MAX_CHANNELS || sample_rate == 0u) {
        return WAV_ERR_BAD_FMT;
    }
    DWORD block_align = (channels * bits_per_sample) / 8u;
    if (block_align == 0u) return WAV_ERR_BAD_FMT;
    DWORD avg_bytes = sample_rate * block_align;

    DWORD fmt_size = (format_tag == WAVE_FORMAT_PCM) ? 16u : 18u;
    DWORD total = 12u + 8u + fmt_size + 8u;
    if (out_cap < total) return WAV_ERR_BUFFER_SMALL;

    DWORD padded_data = data_bytes + (data_bytes & 1u);
    DWORD riff_size = (total - 8u) + padded_data;

    write_u32_le(out + 0u, WAV_FOURCC_RIFF);
    write_u32_le(out + 4u, riff_size);
    write_u32_le(out + 8u, WAV_FOURCC_WAVE);

    write_u32_le(out + 12u, WAV_FOURCC_FMT);
    write_u32_le(out + 16u, fmt_size);
    write_u16_le(out + 20u, (WORD)format_tag);
    write_u16_le(out + 22u, (WORD)channels);
    write_u32_le(out + 24u, sample_rate);
    write_u32_le(out + 28u, avg_bytes);
    write_u16_le(out + 32u, (WORD)block_align);
    write_u16_le(out + 34u, (WORD)bits_per_sample);

    DWORD off = 36u;
    if (fmt_size == 18u) {
        write_u16_le(out + off, 0u);
        off += 2u;
    }
    write_u32_le(out + off, WAV_FOURCC_DATA);
    write_u32_le(out + off + 4u, data_bytes);
    return (int)total;
}

WASM_EXPORT int wav_write_extensible_header(
    BYTE *out,
    DWORD out_cap,
    const BYTE *subformat_guid,
    DWORD channels,
    DWORD sample_rate,
    DWORD bits_per_sample,
    DWORD valid_bits,
    DWORD channel_mask,
    DWORD data_bytes
) {
    if (!out || !subformat_guid) return WAV_ERR_INVALID;
    if (channels == 0u || channels > WAV_MAX_CHANNELS || sample_rate == 0u) {
        return WAV_ERR_BAD_FMT;
    }
    DWORD block_align = (channels * bits_per_sample) / 8u;
    if (block_align == 0u) return WAV_ERR_BAD_FMT;
    DWORD avg_bytes = sample_rate * block_align;
    DWORD total = 12u + 8u + 40u + 8u;
    if (out_cap < total) return WAV_ERR_BUFFER_SMALL;

    DWORD padded_data = data_bytes + (data_bytes & 1u);
    DWORD riff_size = (total - 8u) + padded_data;

    write_u32_le(out + 0u, WAV_FOURCC_RIFF);
    write_u32_le(out + 4u, riff_size);
    write_u32_le(out + 8u, WAV_FOURCC_WAVE);

    write_u32_le(out + 12u, WAV_FOURCC_FMT);
    write_u32_le(out + 16u, 40u);
    write_u16_le(out + 20u, WAVE_FORMAT_EXTENSIBLE);
    write_u16_le(out + 22u, (WORD)channels);
    write_u32_le(out + 24u, sample_rate);
    write_u32_le(out + 28u, avg_bytes);
    write_u16_le(out + 32u, (WORD)block_align);
    write_u16_le(out + 34u, (WORD)bits_per_sample);
    write_u16_le(out + 36u, 22u);
    write_u16_le(out + 38u, (WORD)(valid_bits ? valid_bits : bits_per_sample));
    write_u32_le(out + 40u, channel_mask);
    wav_copy(out + 44u, subformat_guid, 16u);

    write_u32_le(out + 60u, WAV_FOURCC_DATA);
    write_u32_le(out + 64u, data_bytes);
    return (int)total;
}

WASM_EXPORT int wav_build_reset(DWORD format_tag, DWORD channels, DWORD sample_rate, DWORD bits_per_sample) {
    wav_zero((BYTE *)&g_wav_build, (DWORD)sizeof(g_wav_build));
    if (channels == 0u || channels > WAV_MAX_CHANNELS || sample_rate == 0u) {
        return WAV_ERR_BAD_FMT;
    }
    DWORD block_align = (channels * bits_per_sample) / 8u;
    if (block_align == 0u) return WAV_ERR_BAD_FMT;

    g_wav_build.format_tag = (WORD)format_tag;
    g_wav_build.channels = (WORD)channels;
    g_wav_build.sample_rate = sample_rate;
    g_wav_build.bits_per_sample = (WORD)bits_per_sample;
    g_wav_build.valid_bits_per_sample = (WORD)bits_per_sample;
    return WAV_OK;
}

WASM_EXPORT int wav_build_set_extensible(DWORD valid_bits, DWORD channel_mask, const BYTE *subformat_guid) {
    if (!subformat_guid) return WAV_ERR_INVALID;
    g_wav_build.use_extensible = 1u;
    g_wav_build.format_tag = WAVE_FORMAT_EXTENSIBLE;
    g_wav_build.valid_bits_per_sample = (WORD)(valid_bits ? valid_bits : g_wav_build.bits_per_sample);
    g_wav_build.channel_mask = channel_mask;
    wav_copy(g_wav_build.subformat_guid, subformat_guid, 16u);
    return WAV_OK;
}

WASM_EXPORT int wav_build_set_fact(DWORD sample_length) {
    g_wav_build.include_fact = 1u;
    g_wav_build.fact_sample_length = sample_length;
    return WAV_OK;
}

WASM_EXPORT int wav_build_set_junk(DWORD junk_bytes) {
    if (junk_bytes > WAV_MAX_JUNK_BYTES) return WAV_ERR_INVALID;
    g_wav_build.junk_bytes = junk_bytes;
    return WAV_OK;
}

WASM_EXPORT int wav_build_add_info(DWORD fourcc, const BYTE *text, DWORD text_len) {
    if (!text) return WAV_ERR_INVALID;
    if (g_wav_build.info_count >= WAV_MAX_INFO_ITEMS) return WAV_ERR_BUFFER_SMALL;
    if (text_len >= WAV_MAX_INFO_LEN) text_len = WAV_MAX_INFO_LEN - 1u;

    WavInfoItem *slot = &g_wav_build.info_items[g_wav_build.info_count++];
    slot->fourcc = fourcc;
    if (text_len > 0u) {
        wav_copy(slot->value, text, text_len);
    }
    slot->value[text_len] = 0u;
    slot->len = text_len;
    return WAV_OK;
}

WASM_EXPORT int wav_build_finalize(BYTE *out, DWORD out_cap, const BYTE *samples, DWORD sample_bytes) {
    if (!out) return WAV_ERR_INVALID;
    if (sample_bytes > 0u && !samples) return WAV_ERR_INVALID;
    if (g_wav_build.channels == 0u || g_wav_build.sample_rate == 0u) {
        return WAV_ERR_BAD_FMT;
    }

    DWORD block_align = ((DWORD)g_wav_build.channels * (DWORD)g_wav_build.bits_per_sample) / 8u;
    if (block_align == 0u) return WAV_ERR_BAD_FMT;
    DWORD avg_bytes = g_wav_build.sample_rate * block_align;

    DWORD fmt_size = g_wav_build.use_extensible ? 40u
                   : (g_wav_build.format_tag == WAVE_FORMAT_PCM ? 16u : 18u);
    DWORD fact_total = g_wav_build.include_fact ? 12u : 0u;
    DWORD junk_padded = g_wav_build.junk_bytes + (g_wav_build.junk_bytes & 1u);
    DWORD junk_total = (g_wav_build.junk_bytes > 0u) ? (8u + junk_padded) : 0u;

    DWORD list_payload = 0u;
    DWORD list_total = 0u;
    if (g_wav_build.info_count > 0u) {
        list_payload = 4u; /* "INFO" */
        for (DWORD i = 0; i < g_wav_build.info_count; i++) {
            DWORD sz = g_wav_build.info_items[i].len + 1u; /* include NUL */
            DWORD pad = sz + (sz & 1u);
            list_payload += 8u + pad;
        }
        list_total = 8u + list_payload;
    }

    DWORD data_padded = sample_bytes + (sample_bytes & 1u);
    QWORD total64 = 12u + (8u + (QWORD)fmt_size) + fact_total + junk_total + list_total + (8u + data_padded);
    if (total64 > 0x7FFFFFFFu) return WAV_ERR_OVERFLOW;
    DWORD total = (DWORD)total64;
    if (out_cap < total) return WAV_ERR_BUFFER_SMALL;

    DWORD pos = 0u;
    write_u32_le(out + pos, WAV_FOURCC_RIFF); pos += 4u;
    write_u32_le(out + pos, total - 8u);      pos += 4u;
    write_u32_le(out + pos, WAV_FOURCC_WAVE); pos += 4u;

    /* fmt chunk */
    write_u32_le(out + pos, WAV_FOURCC_FMT); pos += 4u;
    write_u32_le(out + pos, fmt_size);       pos += 4u;
    write_u16_le(out + pos, g_wav_build.format_tag);      pos += 2u;
    write_u16_le(out + pos, g_wav_build.channels);        pos += 2u;
    write_u32_le(out + pos, g_wav_build.sample_rate);     pos += 4u;
    write_u32_le(out + pos, avg_bytes);                   pos += 4u;
    write_u16_le(out + pos, (WORD)block_align);           pos += 2u;
    write_u16_le(out + pos, g_wav_build.bits_per_sample); pos += 2u;
    if (g_wav_build.use_extensible) {
        write_u16_le(out + pos, 22u); pos += 2u;
        write_u16_le(out + pos, g_wav_build.valid_bits_per_sample); pos += 2u;
        write_u32_le(out + pos, g_wav_build.channel_mask); pos += 4u;
        wav_copy(out + pos, g_wav_build.subformat_guid, 16u); pos += 16u;
    } else if (fmt_size == 18u) {
        write_u16_le(out + pos, 0u); pos += 2u;
    }

    /* fact chunk */
    if (g_wav_build.include_fact) {
        write_u32_le(out + pos, WAV_FOURCC_FACT); pos += 4u;
        write_u32_le(out + pos, 4u);              pos += 4u;
        write_u32_le(out + pos, g_wav_build.fact_sample_length); pos += 4u;
    }

    /* JUNK chunk */
    if (g_wav_build.junk_bytes > 0u) {
        write_u32_le(out + pos, WAV_FOURCC_JUNK); pos += 4u;
        write_u32_le(out + pos, g_wav_build.junk_bytes); pos += 4u;
        wav_zero(out + pos, junk_padded);
        pos += junk_padded;
    }

    /* LIST/INFO chunk */
    if (g_wav_build.info_count > 0u) {
        write_u32_le(out + pos, WAV_FOURCC_LIST); pos += 4u;
        write_u32_le(out + pos, list_payload);    pos += 4u;
        write_u32_le(out + pos, WAV_FOURCC_INFO); pos += 4u;
        for (DWORD i = 0; i < g_wav_build.info_count; i++) {
            const WavInfoItem *it = &g_wav_build.info_items[i];
            DWORD sz = it->len + 1u;
            DWORD pad = sz + (sz & 1u);
            write_u32_le(out + pos, it->fourcc); pos += 4u;
            write_u32_le(out + pos, sz);         pos += 4u;
            if (it->len > 0u) {
                wav_copy(out + pos, it->value, it->len);
            }
            wav_zero(out + pos + it->len, pad - it->len);
            pos += pad;
        }
    }

    /* data chunk */
    write_u32_le(out + pos, WAV_FOURCC_DATA); pos += 4u;
    write_u32_le(out + pos, sample_bytes);    pos += 4u;
    if (sample_bytes > 0u) {
        wav_copy(out + pos, samples, sample_bytes);
        pos += sample_bytes;
    }
    if (sample_bytes & 1u) {
        out[pos++] = 0u;
    }

    return (int)pos;
}
