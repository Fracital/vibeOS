/*
 * NT 5.1 WOW16 MMSYSTEM core helpers ported to freestanding C -> WASM.
 *
 * Source references (Windows XP SP1 NT 5.1):
 *   - base/mvdm/wow16/mmsystem/mmioriff.c (mmioDescend, mmioAscend)
 *   - base/mvdm/wow16/mmsystem/time.c     (timeSetEvent, timeKillEvent, MIN_RES, MIN_DELAY)
 *   - base/mvdm/wow16/mmsystem/wave.c     (WHDR_PREPARED / WHDR_INQUEUE / WHDR_DONE checks)
 *   - base/mvdm/wow16/mmsystem/midi.c     (MHDR_PREPARED / MHDR_INQUEUE checks)
 *   - public/sdk/inc/mmsystem.h           (MMTIME, MMCKINFO, FOURCC, MMSYSERR_*, WAVERR_*,
 *                                          MIDIERR_*, TIMERR_*, MMIOERR_*, MCIERR_*)
 *
 * Freestanding constraints:
 *   - No libc, no imports, no memcpy/memset, no 64-bit __multi3 helpers.
 *   - Exported parameters use uint32_t/uint8_t to avoid signext i8 ABI issues.
 *   - Large scratch buffers are static to stay well under the 64 KiB wasm32 stack.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------------- */
/* Constants verified against public/sdk/inc/mmsystem.h                      */
/* ------------------------------------------------------------------------- */

/* MMTIME.wType values (mmsystem.h lines 149-154) */
#define TIME_MS         0x0001u
#define TIME_SAMPLES    0x0002u
#define TIME_BYTES      0x0004u
#define TIME_SMPTE      0x0008u
#define TIME_MIDI       0x0010u
#define TIME_TICKS      0x0020u

/* Error bases (mmsystem.h lines 237-242, 2565) */
#define MMSYSERR_BASE   0u
#define WAVERR_BASE     32u
#define MIDIERR_BASE    64u
#define TIMERR_BASE     96u
#define MCIERR_BASE     256u
#define MMIOERR_BASE    256u

/* MMSYSERR_* (mmsystem.h lines 258-282) */
#define MMSYSERR_NOERROR      0u
#define MMSYSERR_INVALFLAG    (MMSYSERR_BASE + 10u)
#define MMSYSERR_INVALPARAM   (MMSYSERR_BASE + 11u)
#define MMSYSERR_LASTERROR    (MMSYSERR_BASE + 21u)

/* WAVERR_* (mmsystem.h lines 509-513) */
#define WAVERR_STILLPLAYING   (WAVERR_BASE + 1u)
#define WAVERR_UNPREPARED     (WAVERR_BASE + 2u)
#define WAVERR_LASTERROR      (WAVERR_BASE + 3u)

/* MIDIERR_* (mmsystem.h lines 934-942) */
#define MIDIERR_UNPREPARED    (MIDIERR_BASE + 0u)
#define MIDIERR_STILLPLAYING  (MIDIERR_BASE + 1u)
#define MIDIERR_LASTERROR     (MIDIERR_BASE + 7u)

/* TIMERR_* (mmsystem.h lines 2181-2183) */
#define TIMERR_NOERROR        0u
#define TIMERR_NOCANDO        (TIMERR_BASE + 1u)
#define TIMERR_STRUCT         (TIMERR_BASE + 33u)

/* MMIOERR_* (mmsystem.h lines 2566-2581) */
#define MMIOERR_FILENOTFOUND  (MMIOERR_BASE + 1u)
#define MMIOERR_CHUNKNOTFOUND (MMIOERR_BASE + 9u)
#define MMIOERR_INVALIDFILE   (MMIOERR_BASE + 16u)

/* MCIERR_* (mmsystem.h lines 2851-2932) */
#define MCIERR_CUSTOM_DRIVER_BASE (MCIERR_BASE + 256u)

/* WAVEHDR flags (mmsystem.h lines 557-561) */
#define WHDR_DONE       0x00000001u
#define WHDR_PREPARED   0x00000002u
#define WHDR_BEGINLOOP  0x00000004u
#define WHDR_ENDLOOP    0x00000008u
#define WHDR_INQUEUE    0x00000010u
#define WHDR_VALID_MASK (WHDR_DONE | WHDR_PREPARED | WHDR_BEGINLOOP | WHDR_ENDLOOP | WHDR_INQUEUE)

/* MIDIHDR flags (mmsystem.h lines 1214-1217) */
#define MHDR_DONE       0x00000001u
#define MHDR_PREPARED   0x00000002u
#define MHDR_INQUEUE    0x00000004u
#define MHDR_ISSTRM     0x00000008u
#define MHDR_VALID_MASK (MHDR_DONE | MHDR_PREPARED | MHDR_INQUEUE | MHDR_ISSTRM)

/* MMIO descend flags (mmsystem.h / mmioriff.c) */
#define MMIO_FINDCHUNK  0x0010u
#define MMIO_FINDRIFF   0x0020u
#define MMIO_FINDLIST   0x0040u
#define MMIO_DIRTY      0x10000000u
#define MMIO_DESCEND_VALID (MMIO_FINDCHUNK | MMIO_FINDRIFF | MMIO_FINDLIST)

/* MAKEFOURCC (mmsystem.h lines 160-162) */
#define MAKE_FCC(a, b, c, d) \
    ((uint32_t)(uint8_t)(a) | ((uint32_t)(uint8_t)(b) << 8) | \
     ((uint32_t)(uint8_t)(c) << 16) | ((uint32_t)(uint8_t)(d) << 24))

#define FOURCC_RIFF     MAKE_FCC('R', 'I', 'F', 'F')
#define FOURCC_LIST     MAKE_FCC('L', 'I', 'S', 'T')
#define FOURCC_WAVE     MAKE_FCC('W', 'A', 'V', 'E')
#define FOURCC_AVI      MAKE_FCC('A', 'V', 'I', ' ')
#define FOURCC_FMT      MAKE_FCC('f', 'm', 't', ' ')
#define FOURCC_DATA     MAKE_FCC('d', 'a', 't', 'a')
#define FOURCC_FACT     MAKE_FCC('f', 'a', 'c', 't')
#define FOURCC_CUE      MAKE_FCC('c', 'u', 'e', ' ')
#define FOURCC_INFO_LO  MAKE_FCC('i', 'n', 'f', 'o')
#define FOURCC_INFO_UP  MAKE_FCC('I', 'N', 'F', 'O')
#define FOURCC_DOS      MAKE_FCC('D', 'O', 'S', ' ')
#define FOURCC_MEM      MAKE_FCC('M', 'E', 'M', ' ')

/* FOURCC classification codes returned by wow16mm_fourcc_classify */
#define FCC_CLASS_UNKNOWN 0u
#define FCC_CLASS_RIFF    1u
#define FCC_CLASS_LIST    2u
#define FCC_CLASS_WAVE    3u
#define FCC_CLASS_AVI     4u
#define FCC_CLASS_FMT     5u
#define FCC_CLASS_DATA    6u
#define FCC_CLASS_FACT    7u
#define FCC_CLASS_CUE     8u
#define FCC_CLASS_INFO    9u
#define FCC_CLASS_DOS     10u
#define FCC_CLASS_MEM     11u

/* Error classes returned by wow16mm_error_class */
#define ERR_CLASS_NOERROR      0u
#define ERR_CLASS_MMSYSERR     1u
#define ERR_CLASS_WAVERR       2u
#define ERR_CLASS_MIDIERR      3u
#define ERR_CLASS_TIMERR       4u
#define ERR_CLASS_MCIERR       5u
#define ERR_CLASS_MCI_CUSTOM   6u
#define ERR_CLASS_UNKNOWN      7u

/* Timer constants from base/mvdm/wow16/mmsystem/time.c lines 31-32 */
#define WOW16_TIME_MIN_RES     1u
#define WOW16_TIME_MIN_DELAY   6u
#define WOW16_TIME_MAX_PERIOD  1000000u
#define TIME_ONESHOT           0x0000u
#define TIME_PERIODIC          0x0001u

#define MAX_TIMERS             16u
#define SCRATCH_BUF_SIZE       4096u

/* ------------------------------------------------------------------------- */
/* Static storage (no dynamic allocation, no stack pressure)                 */
/* ------------------------------------------------------------------------- */

static uint8_t g_scratch[SCRATCH_BUF_SIZE];

typedef struct {
    uint32_t active;
    uint32_t delay_ms;
    uint32_t resolution_ms;
    uint32_t user_data;
    uint32_t flags;
    uint32_t next_fire_ms;
} TimerSlot;

typedef struct {
    uint32_t id;
    uint32_t user_data;
} TimerFireEntry;

static TimerSlot g_timers[MAX_TIMERS];
static TimerFireEntry g_fire_list[MAX_TIMERS];
static uint32_t g_fire_count = 0u;
static uint32_t g_now_ms = 0u;

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* Overflow-safe 32-bit muldiv: returns (a * b) / c, saturating at 0xFFFFFFFF. */
static uint32_t muldiv_u32(uint32_t a, uint32_t b, uint32_t c) {
    uint32_t q;
    uint32_t r;
    uint32_t rem_prod;
    if (c == 0u || a == 0u || b == 0u) {
        return 0u;
    }
    q = a / c;
    r = a % c;
    /* Compute q * b safely */
    if (q != 0u && b > (0xFFFFFFFFu / q)) {
        return 0xFFFFFFFFu;
    }
    q = q * b;
    /* Compute (r * b) / c safely */
    if (b <= (0xFFFFFFFFu / (r == 0u ? 1u : r))) {
        rem_prod = (r * b) / c;
    } else {
        /* Fallback binary scaling avoids 64-bit __multi3 */
        uint32_t acc = 0u;
        uint32_t cur = r % c;
        uint32_t mult = b;
        uint32_t carry = 0u;
        while (mult != 0u) {
            if (mult & 1u) {
                uint32_t next = acc + cur;
                if (next < acc) {
                    /* Overflowed 32 bits modulo c */
                    next = (next % c) + (0xFFFFFFFFu % c) + 1u;
                }
                acc = next;
                while (acc >= c) {
                    acc -= c;
                    carry++;
                }
            }
            mult >>= 1;
            if (mult != 0u) {
                uint32_t dbl = cur + cur;
                if (dbl < cur) {
                    dbl = (dbl % c) + (0xFFFFFFFFu % c) + 1u;
                }
                cur = dbl;
                while (cur >= c) {
                    cur -= c;
                }
            }
        }
        rem_prod = carry;
    }
    if (rem_prod > (0xFFFFFFFFu - q)) {
        return 0xFFFFFFFFu;
    }
    return q + rem_prod;
}

/* ------------------------------------------------------------------------- */
/* Shared scratch buffer & reset                                             */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t wow16mm_buffer_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t wow16mm_buffer_size(void) {
    return SCRATCH_BUF_SIZE;
}

WASM_EXPORT void wow16mm_timer_reset(void) {
    zero_bytes((uint8_t *)&g_timers[0], (uint32_t)sizeof(g_timers));
    zero_bytes((uint8_t *)&g_fire_list[0], (uint32_t)sizeof(g_fire_list));
    g_fire_count = 0u;
    g_now_ms = 0u;
}

WASM_EXPORT void wow16mm_reset(void) {
    zero_bytes(&g_scratch[0], SCRATCH_BUF_SIZE);
    wow16mm_timer_reset();
}

/* ------------------------------------------------------------------------- */
/* MMTIME conversions & SMPTE pack/unpack (mmsystem.h lines 116-154)         */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t wow16mm_mmtime_type_valid(uint32_t w_type) {
    switch (w_type) {
        case TIME_MS:
        case TIME_SAMPLES:
        case TIME_BYTES:
        case TIME_SMPTE:
        case TIME_MIDI:
        case TIME_TICKS:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t wow16mm_mmtime_ms_to_samples(uint32_t ms, uint32_t sample_rate) {
    return muldiv_u32(ms, sample_rate, 1000u);
}

WASM_EXPORT uint32_t wow16mm_mmtime_samples_to_ms(uint32_t samples, uint32_t sample_rate) {
    return muldiv_u32(samples, 1000u, sample_rate);
}

WASM_EXPORT uint32_t wow16mm_mmtime_ms_to_bytes(uint32_t ms, uint32_t avg_bytes_per_sec) {
    return muldiv_u32(ms, avg_bytes_per_sec, 1000u);
}

WASM_EXPORT uint32_t wow16mm_mmtime_bytes_to_ms(uint32_t bytes, uint32_t avg_bytes_per_sec) {
    return muldiv_u32(bytes, 1000u, avg_bytes_per_sec);
}

WASM_EXPORT uint32_t wow16mm_mmtime_samples_to_bytes(uint32_t samples, uint32_t block_align) {
    if (block_align != 0u && samples > (0xFFFFFFFFu / block_align)) {
        return 0xFFFFFFFFu;
    }
    return samples * block_align;
}

WASM_EXPORT uint32_t wow16mm_mmtime_bytes_to_samples(uint32_t bytes, uint32_t block_align) {
    if (block_align == 0u) {
        return 0u;
    }
    return bytes / block_align;
}

/*
 * MIDI ticks conversion:
 *   ticks = (ms * 1000 * division) / tempo_us_per_qn
 *   ms    = (ticks * tempo_us_per_qn) / (division * 1000)
 * Default tempo is 500000 us/qn (120 BPM).
 */
WASM_EXPORT uint32_t wow16mm_mmtime_ms_to_midi_ticks(
    uint32_t ms,
    uint32_t tempo_us_per_qn,
    uint32_t division
) {
    uint32_t ticks_per_sec;
    if (tempo_us_per_qn == 0u || division == 0u) {
        return 0u;
    }
    ticks_per_sec = muldiv_u32(division, 1000000u, tempo_us_per_qn);
    return muldiv_u32(ms, ticks_per_sec, 1000u);
}

WASM_EXPORT uint32_t wow16mm_mmtime_midi_ticks_to_ms(
    uint32_t ticks,
    uint32_t tempo_us_per_qn,
    uint32_t division
) {
    uint32_t us_per_tick;
    if (tempo_us_per_qn == 0u || division == 0u) {
        return 0u;
    }
    us_per_tick = tempo_us_per_qn / division;
    return muldiv_u32(ticks, us_per_tick, 1000u);
}

/* MMTIME.u.smpte packed little-endian: byte0=hour, byte1=min, byte2=sec, byte3=frame */
WASM_EXPORT uint32_t wow16mm_smpte_pack(
    uint32_t hour,
    uint32_t min,
    uint32_t sec,
    uint32_t frame
) {
    return (hour & 0xFFu) |
           ((min & 0xFFu) << 8) |
           ((sec & 0xFFu) << 16) |
           ((frame & 0xFFu) << 24);
}

WASM_EXPORT uint32_t wow16mm_smpte_unpack_hour(uint32_t packed) {
    return packed & 0xFFu;
}

WASM_EXPORT uint32_t wow16mm_smpte_unpack_min(uint32_t packed) {
    return (packed >> 8) & 0xFFu;
}

WASM_EXPORT uint32_t wow16mm_smpte_unpack_sec(uint32_t packed) {
    return (packed >> 16) & 0xFFu;
}

WASM_EXPORT uint32_t wow16mm_smpte_unpack_frame(uint32_t packed) {
    return (packed >> 24) & 0xFFu;
}

/* Supported SMPTE fps codes: 24, 25, 29 (30-drop / 29.97 DF), 30 */
WASM_EXPORT uint32_t wow16mm_smpte_fps_code_valid(uint32_t fps) {
    return (fps == 24u || fps == 25u || fps == 29u || fps == 30u) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16mm_smpte_to_ms(uint32_t packed, uint32_t fps) {
    uint32_t hour = wow16mm_smpte_unpack_hour(packed);
    uint32_t min = wow16mm_smpte_unpack_min(packed);
    uint32_t sec = wow16mm_smpte_unpack_sec(packed);
    uint32_t frame = wow16mm_smpte_unpack_frame(packed);
    uint32_t total_sec;
    uint32_t total_frames;

    if (!wow16mm_smpte_fps_code_valid(fps)) {
        return 0u;
    }

    if (fps == 29u) {
        /* 30 drop-frame (29.97 fps): drops frames 0 and 1 at each minute not divisible by 10. */
        uint32_t total_min = hour * 60u + min;
        uint32_t dropped = 2u * (total_min - (total_min / 10u));
        total_sec = total_min * 60u + sec;
        total_frames = total_sec * 30u + frame;
        if (total_frames > dropped) {
            total_frames -= dropped;
        } else {
            total_frames = 0u;
        }
        /* Nominal 29.97 fps = 30000 / 1001 frames/sec -> ms = frames * 1001 / 30 */
        return muldiv_u32(total_frames, 1001u, 30u);
    }

    total_sec = (hour * 3600u) + (min * 60u) + sec;
    total_frames = total_sec * fps + frame;
    return muldiv_u32(total_frames, 1000u, fps);
}

WASM_EXPORT uint32_t wow16mm_ms_to_smpte(uint32_t ms, uint32_t fps) {
    uint32_t hour;
    uint32_t min;
    uint32_t sec;
    uint32_t frame;

    if (!wow16mm_smpte_fps_code_valid(fps)) {
        return 0u;
    }

    if (fps == 29u) {
        /* 30 drop-frame: frames = ms * 30 / 1001 */
        uint32_t total_frames = muldiv_u32(ms, 30u, 1001u);
        uint32_t d = total_frames / 17982u;
        uint32_t m = total_frames % 17982u;
        uint32_t adj = total_frames + 18u * d;
        if (m >= 2u) {
            adj += 2u * ((m - 2u) / 1798u);
        }
        frame = adj % 30u;
        adj /= 30u;
        sec = adj % 60u;
        adj /= 60u;
        min = adj % 60u;
        hour = (adj / 60u) % 24u;
        return wow16mm_smpte_pack(hour, min, sec, frame);
    }

    {
        uint32_t total_frames = muldiv_u32(ms, fps, 1000u);
        frame = total_frames % fps;
        total_frames /= fps;
        sec = total_frames % 60u;
        total_frames /= 60u;
        min = total_frames % 60u;
        hour = (total_frames / 60u) % 24u;
        return wow16mm_smpte_pack(hour, min, sec, frame);
    }
}

WASM_EXPORT uint32_t wow16mm_mmtime_convert(
    uint32_t src_type,
    uint32_t src_val,
    uint32_t dst_type,
    uint32_t sample_rate,
    uint32_t block_align,
    uint32_t fps,
    uint32_t tempo_us_per_qn,
    uint32_t division
) {
    uint32_t ms = 0u;
    uint32_t avg_bps = sample_rate * block_align;

    if (!wow16mm_mmtime_type_valid(src_type) || !wow16mm_mmtime_type_valid(dst_type)) {
        return 0u;
    }
    if (src_type == dst_type) {
        return src_val;
    }

    switch (src_type) {
        case TIME_MS:
            ms = src_val;
            break;
        case TIME_SAMPLES:
            ms = wow16mm_mmtime_samples_to_ms(src_val, sample_rate);
            break;
        case TIME_BYTES:
            ms = wow16mm_mmtime_bytes_to_ms(src_val, avg_bps);
            break;
        case TIME_SMPTE:
            ms = wow16mm_smpte_to_ms(src_val, fps);
            break;
        case TIME_MIDI:
        case TIME_TICKS:
            ms = wow16mm_mmtime_midi_ticks_to_ms(src_val, tempo_us_per_qn, division);
            break;
        default:
            return 0u;
    }

    switch (dst_type) {
        case TIME_MS:
            return ms;
        case TIME_SAMPLES:
            return wow16mm_mmtime_ms_to_samples(ms, sample_rate);
        case TIME_BYTES:
            return wow16mm_mmtime_ms_to_bytes(ms, avg_bps);
        case TIME_SMPTE:
            return wow16mm_ms_to_smpte(ms, fps);
        case TIME_MIDI:
        case TIME_TICKS:
            return wow16mm_mmtime_ms_to_midi_ticks(ms, tempo_us_per_qn, division);
        default:
            return 0u;
    }
}

/* ------------------------------------------------------------------------- */
/* MMIO FOURCC maker/classifier & MMCKINFO (20B) chunk walker (mmioriff.c)   */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t wow16mm_make_fourcc(
    uint32_t c0,
    uint32_t c1,
    uint32_t c2,
    uint32_t c3
) {
    return MAKE_FCC(c0, c1, c2, c3);
}

WASM_EXPORT uint32_t wow16mm_fourcc_classify(uint32_t fcc) {
    if (fcc == FOURCC_RIFF) return FCC_CLASS_RIFF;
    if (fcc == FOURCC_LIST) return FCC_CLASS_LIST;
    if (fcc == FOURCC_WAVE) return FCC_CLASS_WAVE;
    if (fcc == FOURCC_AVI)  return FCC_CLASS_AVI;
    if (fcc == FOURCC_FMT)  return FCC_CLASS_FMT;
    if (fcc == FOURCC_DATA) return FCC_CLASS_DATA;
    if (fcc == FOURCC_FACT) return FCC_CLASS_FACT;
    if (fcc == FOURCC_CUE)  return FCC_CLASS_CUE;
    if (fcc == FOURCC_INFO_LO || fcc == FOURCC_INFO_UP) return FCC_CLASS_INFO;
    if (fcc == FOURCC_DOS)  return FCC_CLASS_DOS;
    if (fcc == FOURCC_MEM)  return FCC_CLASS_MEM;
    return FCC_CLASS_UNKNOWN;
}

WASM_EXPORT uint32_t wow16mm_fourcc_is_container(uint32_t fcc) {
    return (fcc == FOURCC_RIFF || fcc == FOURCC_LIST) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16mm_fourcc_is_printable(uint32_t fcc) {
    uint32_t i;
    for (i = 0u; i < 4u; i++) {
        uint32_t ch = (fcc >> (i * 8u)) & 0xFFu;
        if (ch < 0x20u || ch > 0x7Eu) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * MMCKINFO (20 bytes, little-endian):
 *   +0x00 uint32_t ckid
 *   +0x04 uint32_t cksize
 *   +0x08 uint32_t fccType
 *   +0x0C uint32_t dwDataOffset
 *   +0x10 uint32_t dwFlags
 */
WASM_EXPORT uint32_t wow16mm_mmckinfo_size(void) {
    return 20u;
}

WASM_EXPORT uint32_t wow16mm_mmio_descend(
    uint32_t buf_ptr,
    uint32_t buf_len,
    uint32_t cur_off,
    uint32_t ck_out_ptr,
    uint32_t parent_ptr,
    uint32_t flags
) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint8_t *ck_out = (uint8_t *)(uintptr_t)ck_out_ptr;
    const uint8_t *parent = (const uint8_t *)(uintptr_t)parent_ptr;
    uint32_t ckid_find = 0u;
    uint32_t fcc_find = 0u;
    uint32_t parent_end = buf_len;
    uint32_t off = cur_off;

    if ((flags & ~MMIO_DESCEND_VALID) != 0u) {
        return MMSYSERR_INVALFLAG;
    }
    if (buf_ptr == 0u || ck_out_ptr == 0u) {
        return MMSYSERR_INVALPARAM;
    }

    if (parent_ptr != 0u) {
        uint32_t p_data = read_u32_le(parent + 12u);
        uint32_t p_size = read_u32_le(parent + 4u);
        if (p_data > buf_len || p_size > (buf_len - p_data)) {
            parent_end = buf_len;
        } else {
            parent_end = p_data + p_size;
        }
    }

    /* Follow mmioriff.c lines 107-117 */
    if (flags & MMIO_FINDCHUNK) {
        ckid_find = read_u32_le(ck_out + 0u);
        fcc_find = 0u;
    } else if (flags & MMIO_FINDRIFF) {
        ckid_find = FOURCC_RIFF;
        fcc_find = read_u32_le(ck_out + 8u);
    } else if (flags & MMIO_FINDLIST) {
        ckid_find = FOURCC_LIST;
        fcc_find = read_u32_le(ck_out + 8u);
    }

    write_u32_le(ck_out + 16u, 0u);

    while (1) {
        uint32_t ckid;
        uint32_t cksize;
        uint32_t data_off;
        uint32_t fcc_type = 0u;
        uint32_t padded_size;

        if (off > parent_end || (parent_end - off) < 8u) {
            return MMIOERR_CHUNKNOTFOUND;
        }

        ckid = read_u32_le(buf + off);
        cksize = read_u32_le(buf + off + 4u);
        data_off = off + 8u;

        if (ckid == FOURCC_RIFF || ckid == FOURCC_LIST) {
            if ((parent_end - data_off) < 4u) {
                return MMIOERR_CHUNKNOTFOUND;
            }
            fcc_type = read_u32_le(buf + data_off);
        }

        write_u32_le(ck_out + 0u, ckid);
        write_u32_le(ck_out + 4u, cksize);
        write_u32_le(ck_out + 8u, fcc_type);
        write_u32_le(ck_out + 12u, data_off);
        write_u32_le(ck_out + 16u, 0u);

        if ((ckid_find == 0u || ckid_find == ckid) &&
            (fcc_find == 0u || fcc_find == fcc_type)) {
            return MMSYSERR_NOERROR;
        }

        /* Advance past chunk payload and word-alignment pad byte (mmioriff.c) */
        padded_size = cksize + (cksize & 1u);
        if (padded_size < cksize || data_off > parent_end || padded_size > (parent_end - data_off)) {
            return MMIOERR_CHUNKNOTFOUND;
        }
        off = data_off + padded_size;
    }
}

/*
 * Ascend out of an MMCKINFO chunk.
 * Returns the next file offset past the chunk (including pad byte if cksize is odd),
 * or 0xFFFFFFFF on invalid flags, null pointer, or bounds overflow.
 */
WASM_EXPORT uint32_t wow16mm_mmio_ascend(
    uint32_t buf_len,
    uint32_t ck_ptr,
    uint32_t flags
) {
    const uint8_t *ck = (const uint8_t *)(uintptr_t)ck_ptr;
    uint32_t cksize;
    uint32_t data_off;
    uint32_t padded;

    if (flags != 0u || ck_ptr == 0u) {
        return 0xFFFFFFFFu;
    }

    cksize = read_u32_le(ck + 4u);
    data_off = read_u32_le(ck + 12u);
    padded = cksize + (cksize & 1u);
    if (padded < cksize || data_off > buf_len || padded > (buf_len - data_off)) {
        return 0xFFFFFFFFu;
    }
    return data_off + padded;
}

/* ------------------------------------------------------------------------- */
/* WAVEHDR16 (32B) & MIDIHDR16 (64B) validators (wave.c / midi.c)            */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t wow16mm_wavehdr16_size(void) {
    return 32u;
}

WASM_EXPORT uint32_t wow16mm_midihdr16_size(void) {
    return 64u;
}

WASM_EXPORT uint32_t wow16mm_whdr_validate_flags(uint32_t flags) {
    return ((flags & ~WHDR_VALID_MASK) == 0u) ? MMSYSERR_NOERROR : MMSYSERR_INVALFLAG;
}

WASM_EXPORT uint32_t wow16mm_whdr_can_prepare(uint32_t flags, uint32_t size) {
    if (size < 32u) {
        return MMSYSERR_INVALPARAM;
    }
    if ((flags & ~WHDR_VALID_MASK) != 0u) {
        return MMSYSERR_INVALFLAG;
    }
    if (flags & WHDR_INQUEUE) {
        return WAVERR_STILLPLAYING;
    }
    return MMSYSERR_NOERROR;
}

WASM_EXPORT uint32_t wow16mm_whdr_can_unprepare(uint32_t flags, uint32_t size) {
    if (size < 32u) {
        return MMSYSERR_INVALPARAM;
    }
    if ((flags & ~WHDR_VALID_MASK) != 0u) {
        return MMSYSERR_INVALFLAG;
    }
    if (flags & WHDR_INQUEUE) {
        return WAVERR_STILLPLAYING;
    }
    return MMSYSERR_NOERROR;
}

/* Matches waveOutWrite checks in base/mvdm/wow16/mmsystem/wave.c lines 805-813 */
WASM_EXPORT uint32_t wow16mm_whdr_can_write(uint32_t flags, uint32_t size) {
    if (size < 32u) {
        return MMSYSERR_INVALPARAM;
    }
    if ((flags & ~WHDR_VALID_MASK) != 0u) {
        return MMSYSERR_INVALFLAG;
    }
    if (!(flags & WHDR_PREPARED)) {
        return WAVERR_UNPREPARED;
    }
    if (flags & WHDR_INQUEUE) {
        return WAVERR_STILLPLAYING;
    }
    return MMSYSERR_NOERROR;
}

WASM_EXPORT uint32_t wow16mm_mhdr_validate_flags(uint32_t flags) {
    return ((flags & ~MHDR_VALID_MASK) == 0u) ? MMSYSERR_NOERROR : MMSYSERR_INVALFLAG;
}

WASM_EXPORT uint32_t wow16mm_mhdr_can_prepare(uint32_t flags, uint32_t size) {
    if (size < 64u) {
        return MMSYSERR_INVALPARAM;
    }
    if ((flags & ~MHDR_VALID_MASK) != 0u) {
        return MMSYSERR_INVALFLAG;
    }
    if (flags & MHDR_INQUEUE) {
        return MIDIERR_STILLPLAYING;
    }
    return MMSYSERR_NOERROR;
}

WASM_EXPORT uint32_t wow16mm_mhdr_can_unprepare(uint32_t flags, uint32_t size) {
    if (size < 64u) {
        return MMSYSERR_INVALPARAM;
    }
    if ((flags & ~MHDR_VALID_MASK) != 0u) {
        return MMSYSERR_INVALFLAG;
    }
    if (flags & MHDR_INQUEUE) {
        return MIDIERR_STILLPLAYING;
    }
    return MMSYSERR_NOERROR;
}

/* Matches midiOutLongMsg checks in base/mvdm/wow16/mmsystem/midi.c lines 771-777 */
WASM_EXPORT uint32_t wow16mm_mhdr_can_out(uint32_t flags, uint32_t size) {
    if (size < 64u) {
        return MMSYSERR_INVALPARAM;
    }
    if ((flags & ~MHDR_VALID_MASK) != 0u) {
        return MMSYSERR_INVALFLAG;
    }
    if (!(flags & MHDR_PREPARED)) {
        return MIDIERR_UNPREPARED;
    }
    if (flags & MHDR_INQUEUE) {
        return MIDIERR_STILLPLAYING;
    }
    return MMSYSERR_NOERROR;
}

/* ------------------------------------------------------------------------- */
/* Error code classifiers (mmsystem.h lines 237-2932)                        */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t wow16mm_is_mmsyserr(uint32_t err) {
    return (err <= MMSYSERR_LASTERROR) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16mm_is_waverr(uint32_t err) {
    return (err >= WAVERR_BASE && err <= WAVERR_LASTERROR) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16mm_is_midierr(uint32_t err) {
    return (err >= MIDIERR_BASE && err <= MIDIERR_LASTERROR) ? 1u : 0u;
}

WASM_EXPORT uint32_t wow16mm_is_timerr(uint32_t err) {
    if (err == TIMERR_NOERROR || err == TIMERR_BASE ||
        err == TIMERR_NOCANDO || err == TIMERR_STRUCT) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t wow16mm_is_mmioerr(uint32_t err) {
    return (err >= MMIOERR_FILENOTFOUND && err <= MMIOERR_INVALIDFILE) ? 1u : 0u;
}

/* Matches defined MCIERR_* ranges in mmsystem.h lines 2851-2932 */
WASM_EXPORT uint32_t wow16mm_is_mcierr(uint32_t err) {
    uint32_t off;
    if (err >= MCIERR_CUSTOM_DRIVER_BASE) {
        return 1u;
    }
    if (err <= MCIERR_BASE) {
        return 0u;
    }
    off = err - MCIERR_BASE;
    if (off == 1u || off == 3u || (off >= 5u && off <= 26u) ||
        off == 28u || (off >= 30u && off <= 56u) ||
        (off >= 64u && off <= 73u) ||
        (off >= 80u && off <= 87u) ||
        (off >= 90u && off <= 94u)) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t wow16mm_error_class(uint32_t err) {
    if (err == MMSYSERR_NOERROR) {
        return ERR_CLASS_NOERROR;
    }
    if (err <= MMSYSERR_LASTERROR) {
        return ERR_CLASS_MMSYSERR;
    }
    if (err >= WAVERR_BASE && err <= WAVERR_LASTERROR) {
        return ERR_CLASS_WAVERR;
    }
    if (err >= MIDIERR_BASE && err <= MIDIERR_LASTERROR) {
        return ERR_CLASS_MIDIERR;
    }
    if (err == TIMERR_BASE || err == TIMERR_NOCANDO || err == TIMERR_STRUCT) {
        return ERR_CLASS_TIMERR;
    }
    if (err >= MCIERR_CUSTOM_DRIVER_BASE) {
        return ERR_CLASS_MCI_CUSTOM;
    }
    if (wow16mm_is_mcierr(err)) {
        return ERR_CLASS_MCIERR;
    }
    return ERR_CLASS_UNKNOWN;
}

WASM_EXPORT uint32_t wow16mm_error_is_valid(uint32_t err) {
    return (wow16mm_error_class(err) != ERR_CLASS_UNKNOWN) ? 1u : 0u;
}

/* ------------------------------------------------------------------------- */
/* Software timer slot table (16 slots, time.c MIN_DELAY=6, MIN_RES=1)       */
/* ------------------------------------------------------------------------- */

WASM_EXPORT uint32_t wow16mm_time_get_dev_caps_min(void) {
    return WOW16_TIME_MIN_RES;
}

WASM_EXPORT uint32_t wow16mm_time_get_dev_caps_max(void) {
    return WOW16_TIME_MAX_PERIOD;
}

WASM_EXPORT uint32_t wow16mm_time_get_now(void) {
    return g_now_ms;
}

WASM_EXPORT uint32_t wow16mm_time_active_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < MAX_TIMERS; i++) {
        if (g_timers[i].active) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t wow16mm_time_set_event(
    uint32_t delay_ms,
    uint32_t resolution_ms,
    uint32_t user_data,
    uint32_t flags
) {
    uint32_t i;

    /* Only TIME_ONESHOT (0) and TIME_PERIODIC (1) in WOW16 */
    if ((flags & ~TIME_PERIODIC) != 0u) {
        return 0u;
    }

    /* Clamp to NT 5.1 WOW16 time.c MIN_DELAY / MIN_RES */
    if (delay_ms < WOW16_TIME_MIN_DELAY) {
        delay_ms = WOW16_TIME_MIN_DELAY;
    }
    if (resolution_ms < WOW16_TIME_MIN_RES) {
        resolution_ms = WOW16_TIME_MIN_RES;
    }

    for (i = 0u; i < MAX_TIMERS; i++) {
        if (!g_timers[i].active) {
            g_timers[i].active = 1u;
            g_timers[i].delay_ms = delay_ms;
            g_timers[i].resolution_ms = resolution_ms;
            g_timers[i].user_data = user_data;
            g_timers[i].flags = flags;
            g_timers[i].next_fire_ms = g_now_ms + delay_ms;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t wow16mm_time_kill_event(uint32_t timer_id) {
    uint32_t idx;
    if (timer_id == 0u || timer_id > MAX_TIMERS) {
        return MMSYSERR_INVALPARAM;
    }
    idx = timer_id - 1u;
    if (!g_timers[idx].active) {
        return MMSYSERR_INVALPARAM;
    }
    g_timers[idx].active = 0u;
    g_timers[idx].delay_ms = 0u;
    g_timers[idx].resolution_ms = 0u;
    g_timers[idx].user_data = 0u;
    g_timers[idx].flags = 0u;
    g_timers[idx].next_fire_ms = 0u;
    return TIMERR_NOERROR;
}

WASM_EXPORT uint32_t wow16mm_time_advance(uint32_t delta_ms) {
    uint32_t i;
    uint32_t target_ms = g_now_ms + delta_ms;
    g_fire_count = 0u;
    g_now_ms = target_ms;

    for (i = 0u; i < MAX_TIMERS; i++) {
        if (!g_timers[i].active) {
            continue;
        }
        /* Signed wrap-safe comparison: target_ms >= next_fire_ms */
        if ((int32_t)(target_ms - g_timers[i].next_fire_ms) >= 0) {
            if (g_fire_count < MAX_TIMERS) {
                g_fire_list[g_fire_count].id = i + 1u;
                g_fire_list[g_fire_count].user_data = g_timers[i].user_data;
                g_fire_count++;
            }
            if (g_timers[i].flags & TIME_PERIODIC) {
                /* Reschedule relative to target_ms, keeping phase bounded */
                uint32_t d = g_timers[i].delay_ms;
                uint32_t next = g_timers[i].next_fire_ms + d;
                if ((int32_t)(target_ms - next) >= 0) {
                    next = target_ms + d;
                }
                g_timers[i].next_fire_ms = next;
            } else {
                g_timers[i].active = 0u;
            }
        }
    }

    return g_fire_count;
}

WASM_EXPORT uint32_t wow16mm_time_fire_count(void) {
    return g_fire_count;
}

WASM_EXPORT uint32_t wow16mm_time_fire_id(uint32_t idx) {
    if (idx >= g_fire_count) {
        return 0u;
    }
    return g_fire_list[idx].id;
}

WASM_EXPORT uint32_t wow16mm_time_fire_user(uint32_t idx) {
    if (idx >= g_fire_count) {
        return 0u;
    }
    return g_fire_list[idx].user_data;
}
