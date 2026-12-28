/*
 * Modern Windows mfreadwrite.dll and evr.dll core (Media Foundation
 * SourceReader / SinkWriter state machine, stream selection, GOP and sample
 * FIFO queue, time-base conversion, and buffer sizing math) ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Media Foundation SDK contracts:
 *       mfreadwrite.h (MF_SOURCE_READER_*, MF_SOURCE_READERF_*,
 *                      MF_SOURCE_READER_CONTROL_FLAG_DRAIN,
 *                      MF_SINK_WRITER_*, MF_SINK_WRITER_STATISTICS,
 *                      MFCreateSourceReaderFromURL,
 *                      MFCreateSourceReaderFromByteStream,
 *                      MFCreateSinkWriterFromURL,
 *                      IMFSourceReader, IMFSinkWriter)
 *       mfapi.h       (MF_UNITS_PER_SECOND, MFFrameRateToAverageTimePerFrame,
 *                      MFAverageTimePerFrameToFrameRate, MFllMulDiv)
 *       mferror.h     (MF_E_INVALIDREQUEST, MF_E_INVALIDSTREAMNUMBER,
 *                      MF_E_INVALIDMEDIATYPE, MF_E_NOT_INITIALIZED,
 *                      MF_E_BUFFERTOOSMALL, MF_E_NO_SAMPLE_TIMESTAMP,
 *                      MF_E_NO_SAMPLE_DURATION, MF_E_NOT_FOUND,
 *                      MF_E_INVALIDINDEX, MF_E_END_OF_STREAM,
 *                      MF_E_SHUTDOWN, MF_E_OUT_OF_RANGE,
 *                      MF_E_SINK_ALREADY_FINALIZED,
 *                      MF_E_SINK_NO_STREAMS_PROCESSED)
 *       winerror.h    (S_OK, S_FALSE, E_POINTER, E_FAIL, E_HANDLE,
 *                      E_OUTOFMEMORY, E_INVALIDARG)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/directx_legacy/mfreadwrite_evr.rs
 *         (MF_UNITS_PER_SECOND, MF_SOURCE_READER_FIRST_*,
 *          MF_SOURCE_READERF_*, EvrPixelFormat frame byte sizing,
 *          EvrColorSpace BT.601 / BT.709 conversion)
 *       rust/crates/vibe-win/src/media_imaging_fonts_dlls/media_foundation.rs
 *         (MfSourceReader / MfSinkWriter stream selection, position,
 *          read/write/finalize state transitions)
 *
 * Zero imports, static pools, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / Media Foundation types (wasm32 ILP32 ABI) ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef uint16_t  WORD;
typedef uint32_t  DWORD;
typedef uint32_t  UINT32;
typedef int32_t   INT32;
typedef int32_t   LONG;
typedef uint32_t  ULONG;
typedef int32_t   HRESULT;
typedef int64_t   LONGLONG;
typedef uint64_t  ULONGLONG;
typedef uint64_t  UINT64;

#define TRUE  1
#define FALSE 0

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT / Media Foundation status codes ---- */

#define S_OK                           ((HRESULT)0x00000000L)
#define S_FALSE                        ((HRESULT)0x00000001L)
#define E_POINTER                      ((HRESULT)0x80004003L)
#define E_FAIL                         ((HRESULT)0x80004005L)
#define E_HANDLE                       ((HRESULT)0x80070006L)
#define E_OUTOFMEMORY                  ((HRESULT)0x8007000EL)
#define E_INVALIDARG                   ((HRESULT)0x80070057L)

#define MF_E_INVALIDREQUEST            ((HRESULT)0xC00D36B2L)
#define MF_E_INVALIDSTREAMNUMBER       ((HRESULT)0xC00D36B3L)
#define MF_E_INVALIDMEDIATYPE          ((HRESULT)0xC00D36B4L)
#define MF_E_NOT_INITIALIZED           ((HRESULT)0xC00D36B6L)
#define MF_E_BUFFERTOOSMALL            ((HRESULT)0xC00D36BBL)
#define MF_E_NO_SAMPLE_TIMESTAMP       ((HRESULT)0xC00D36C8L)
#define MF_E_NO_SAMPLE_DURATION        ((HRESULT)0xC00D36C9L)
#define MF_E_NOT_FOUND                 ((HRESULT)0xC00D36D5L)
#define MF_E_INVALIDINDEX              ((HRESULT)0xC00D36D6L)
#define MF_E_END_OF_STREAM             ((HRESULT)0xC00D3E84L)
#define MF_E_SHUTDOWN                  ((HRESULT)0xC00D3E85L)
#define MF_E_OUT_OF_RANGE              ((HRESULT)0xC00D3E86L)
#define MF_E_SINK_ALREADY_FINALIZED    ((HRESULT)0xC00D4A41L)
#define MF_E_SINK_NO_STREAMS_PROCESSED ((HRESULT)0xC00D4A43L)

/* ---- Media Foundation ReadWrite constants ---- */

#define MF_UNITS_PER_SECOND                  ((LONGLONG)10000000LL)

#define MF_SOURCE_READER_INVALID_STREAM_INDEX 0xFFFFFFFFU
#define MF_SOURCE_READER_ALL_STREAMS          0xFFFFFFFEU
#define MF_SOURCE_READER_ANY_STREAM           0xFFFFFFFEU
#define MF_SOURCE_READER_FIRST_AUDIO_STREAM   0xFFFFFFFDU
#define MF_SOURCE_READER_FIRST_VIDEO_STREAM   0xFFFFFFFCU
#define MF_SOURCE_READER_MEDIASOURCE          0xFFFFFFFFU

#define MF_SOURCE_READER_CONTROL_FLAG_DRAIN   0x00000001U

#define MF_SOURCE_READERF_ERROR                     0x00000001U
#define MF_SOURCE_READERF_ENDOFSTREAM               0x00000002U
#define MF_SOURCE_READERF_NEWSTREAM                 0x00000004U
#define MF_SOURCE_READERF_NATIVEMEDIATYPECHANGED    0x00000010U
#define MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED   0x00000020U
#define MF_SOURCE_READERF_STREAMTICK                0x00000100U
#define MF_SOURCE_READERF_DISCONTINUITY             0x00000200U

#define MF_SINK_WRITER_INVALID_STREAM_INDEX   0xFFFFFFFFU
#define MF_SINK_WRITER_ALL_STREAMS            0xFFFFFFFEU
#define MF_SINK_WRITER_MEDIASINK              0xFFFFFFFFU

/* Sample flags for enqueue / readback */
#define MFRW_SAMPLE_FLAG_NONE          0x00000000U
#define MFRW_SAMPLE_FLAG_KEYFRAME      0x00000001U
#define MFRW_SAMPLE_FLAG_EOS           0x00000002U
#define MFRW_SAMPLE_FLAG_STREAMTICK    0x00000004U
#define MFRW_SAMPLE_FLAG_GAP           0x00000008U
#define MFRW_SAMPLE_FLAG_DISCONTINUITY 0x00000010U

/* Media kinds */
#define MFRW_MEDIA_UNKNOWN 0U
#define MFRW_MEDIA_AUDIO   1U
#define MFRW_MEDIA_VIDEO   2U
#define MFRW_MEDIA_OTHER   3U

/* EVR pixel formats */
#define MFRW_PIXFMT_NV12   1U
#define MFRW_PIXFMT_YUY2   2U
#define MFRW_PIXFMT_RGBA32 3U
#define MFRW_PIXFMT_BGRA32 4U
#define MFRW_PIXFMT_RGB24  5U
#define MFRW_PIXFMT_I420   6U

/* EVR color spaces */
#define MFRW_CS_BT601 0U
#define MFRW_CS_BT709 1U

/* Reader / writer states */
#define MFRW_READER_STATE_FREE    0U
#define MFRW_READER_STATE_OPEN    1U
#define MFRW_READER_STATE_EOS     2U
#define MFRW_READER_STATE_ERROR   3U
#define MFRW_READER_STATE_CLOSED  4U

#define MFRW_WRITER_STATE_FREE      0U
#define MFRW_WRITER_STATE_CREATED   1U
#define MFRW_WRITER_STATE_WRITING   2U
#define MFRW_WRITER_STATE_FINALIZED 3U
#define MFRW_WRITER_STATE_ERROR     4U

/* Static pool limits */
#define MFRW_MAX_READERS      16U
#define MFRW_MAX_WRITERS      16U
#define MFRW_MAX_STREAMS      8U
#define MFRW_MAX_SAMPLE_QUEUE 64U
#define MFRW_MAX_GOP_INDEX    32U
#define MFRW_SCRATCH_BYTES    4096U

/* ---- Freestanding memory helpers ---- */

static void mfrw_memzero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

/* ---- Shared public ABI structs ---- */

typedef struct {
    DWORD media_kind;          /* MFRW_MEDIA_* */
    DWORD width_or_rate;       /* video width or audio sample rate (Hz) */
    DWORD height_or_channels;  /* video height or audio channel count */
    DWORD fps_num_or_bits;     /* video fps numerator or audio bits per sample */
    DWORD fps_den;             /* video fps denominator (1 for audio) */
    DWORD bitrate_bps;         /* nominal bitrate in bits per second */
} MFRW_MEDIA_DESC;

typedef struct {
    LONGLONG llLastTimestampReceived;
    LONGLONG llLastTimestampEncoded;
    LONGLONG llLastTimestampProcessed;
    LONGLONG llLastStreamTickReceived;
    LONGLONG llLastStreamTickProcessed;
    ULONGLONG qwNumSamplesReceived;
    ULONGLONG qwNumSamplesEncoded;
    ULONGLONG qwNumSamplesProcessed;
    ULONGLONG qwNumStreamTicksReceived;
    ULONGLONG qwNumStreamTicksProcessed;
    ULONGLONG qwByteCountQueued;
    ULONGLONG qwByteCountProcessed;
    ULONGLONG qwNumKeyFrames;
    ULONGLONG qwNumGaps;
    DWORD dwAverageSampleRate;
    DWORD dwCurrentQueueDepth;
    DWORD dwFinalized;
    DWORD dwReserved;
} MFRW_SINK_STATISTICS;

/* ---- Internal static pool records ---- */

typedef struct {
    LONGLONG timestamp_hns;
    LONGLONG duration_hns;
    DWORD    byte_size;
    DWORD    flags;        /* MFRW_SAMPLE_FLAG_* */
    DWORD    gop_index;
    DWORD    stream_index;
} MFRW_SAMPLE_ENTRY;

typedef struct {
    LONGLONG keyframe_ts_hns;
    DWORD    gop_index;
    DWORD    queue_slot;
} MFRW_GOP_ENTRY;

typedef struct {
    BOOL              used;
    BOOL              selected;
    BOOL              eos_queued;
    BOOL              eos_emitted;
    BOOL              new_stream_pending;
    BOOL              native_type_changed;
    BOOL              current_type_changed;
    BOOL              discontinuity_pending;
    MFRW_MEDIA_DESC   native_type;
    MFRW_MEDIA_DESC   current_type;
    LONGLONG          last_ts_hns;
    LONGLONG          position_hns;
    DWORD             head;
    DWORD             tail;
    DWORD             count;
    DWORD             gop_count;
    DWORD             samples_read;
    DWORD             samples_enqueued;
    MFRW_SAMPLE_ENTRY queue[MFRW_MAX_SAMPLE_QUEUE];
    MFRW_GOP_ENTRY    gops[MFRW_MAX_GOP_INDEX];
} MFRW_READER_STREAM;

typedef struct {
    BOOL               in_use;
    DWORD              generation;
    DWORD              state;          /* MFRW_READER_STATE_* */
    DWORD              source_kind;    /* 1=url, 2=bytestream, 3=memory */
    DWORD              stream_count;
    LONGLONG           position_hns;
    HRESULT            last_error;
    DWORD              total_reads;
    MFRW_READER_STREAM streams[MFRW_MAX_STREAMS];
} MFRW_READER;

typedef struct {
    BOOL              used;
    BOOL              has_input_type;
    BOOL              end_of_segment;
    MFRW_MEDIA_DESC   output_type;
    MFRW_MEDIA_DESC   input_type;
    LONGLONG          last_ts_received;
    LONGLONG          last_ts_processed;
    LONGLONG          last_tick_received;
    LONGLONG          last_tick_processed;
    LONGLONG          first_ts_received;
    BOOL              has_first_ts;
    ULONGLONG         samples_received;
    ULONGLONG         samples_processed;
    ULONGLONG         ticks_received;
    ULONGLONG         ticks_processed;
    ULONGLONG         bytes_queued;
    ULONGLONG         bytes_processed;
    ULONGLONG         keyframe_count;
    ULONGLONG         gap_count;
    DWORD             marker_count;
    DWORD             last_marker_context;
    DWORD             head;
    DWORD             tail;
    DWORD             count;
    MFRW_SAMPLE_ENTRY queue[MFRW_MAX_SAMPLE_QUEUE];
} MFRW_WRITER_STREAM;

typedef struct {
    BOOL               in_use;
    DWORD              generation;
    DWORD              state;          /* MFRW_WRITER_STATE_* */
    DWORD              stream_count;
    HRESULT            last_error;
    MFRW_WRITER_STREAM streams[MFRW_MAX_STREAMS];
} MFRW_WRITER;

/* ---- Global static state ---- */

static BOOL        g_mfrw_initialized = FALSE;
static DWORD       g_mfrw_next_gen = 1U;
static MFRW_READER g_readers[MFRW_MAX_READERS];
static MFRW_WRITER g_writers[MFRW_MAX_WRITERS];
static BYTE        g_scratch[MFRW_SCRATCH_BYTES];

/* ---- Handle helpers ---- */

static DWORD mfrw_make_handle(DWORD slot, DWORD gen) {
    return (gen << 8) | ((slot + 1U) & 0xFFU);
}

static MFRW_READER *mfrw_get_reader(DWORD handle) {
    DWORD slot;
    DWORD gen;
    if (!g_mfrw_initialized || handle == 0U) {
        return NULL;
    }
    slot = (handle & 0xFFU);
    gen = handle >> 8;
    if (slot == 0U || slot > MFRW_MAX_READERS) {
        return NULL;
    }
    slot -= 1U;
    if (!g_readers[slot].in_use || g_readers[slot].generation != gen) {
        return NULL;
    }
    return &g_readers[slot];
}

static MFRW_WRITER *mfrw_get_writer(DWORD handle) {
    DWORD slot;
    DWORD gen;
    if (!g_mfrw_initialized || handle == 0U) {
        return NULL;
    }
    slot = (handle & 0xFFU);
    gen = handle >> 8;
    if (slot == 0U || slot > MFRW_MAX_WRITERS) {
        return NULL;
    }
    slot -= 1U;
    if (!g_writers[slot].in_use || g_writers[slot].generation != gen) {
        return NULL;
    }
    return &g_writers[slot];
}

static DWORD mfrw_next_generation(void) {
    DWORD gen = g_mfrw_next_gen++;
    if (g_mfrw_next_gen == 0U || g_mfrw_next_gen > 0x00FFFFFFU) {
        g_mfrw_next_gen = 1U;
    }
    return gen;
}

static HRESULT mfrw_resolve_reader_stream(const MFRW_READER *reader, DWORD dwStreamIndex, DWORD *outIdx) {
    DWORD i;
    if (dwStreamIndex == MF_SOURCE_READER_FIRST_AUDIO_STREAM) {
        for (i = 0; i < reader->stream_count; i++) {
            if (reader->streams[i].used && reader->streams[i].native_type.media_kind == MFRW_MEDIA_AUDIO) {
                *outIdx = i;
                return S_OK;
            }
        }
        return MF_E_INVALIDSTREAMNUMBER;
    }
    if (dwStreamIndex == MF_SOURCE_READER_FIRST_VIDEO_STREAM) {
        for (i = 0; i < reader->stream_count; i++) {
            if (reader->streams[i].used && reader->streams[i].native_type.media_kind == MFRW_MEDIA_VIDEO) {
                *outIdx = i;
                return S_OK;
            }
        }
        return MF_E_INVALIDSTREAMNUMBER;
    }
    if (dwStreamIndex >= reader->stream_count || !reader->streams[dwStreamIndex].used) {
        return MF_E_INVALIDSTREAMNUMBER;
    }
    *outIdx = dwStreamIndex;
    return S_OK;
}

static BOOL mfrw_validate_media_desc(const MFRW_MEDIA_DESC *desc) {
    if (desc == NULL) {
        return FALSE;
    }
    if (desc->media_kind == MFRW_MEDIA_AUDIO) {
        if (desc->width_or_rate == 0U || desc->height_or_channels == 0U) {
            return FALSE;
        }
        if (desc->fps_num_or_bits == 0U) {
            return FALSE;
        }
        return TRUE;
    }
    if (desc->media_kind == MFRW_MEDIA_VIDEO) {
        if (desc->width_or_rate == 0U || desc->height_or_channels == 0U) {
            return FALSE;
        }
        if (desc->fps_num_or_bits == 0U || desc->fps_den == 0U) {
            return FALSE;
        }
        return TRUE;
    }
    if (desc->media_kind == MFRW_MEDIA_OTHER) {
        return TRUE;
    }
    return FALSE;
}

/* ---- Internal math helpers ---- */

/* Pure 64x64 -> 128 unsigned multiply and 128/64 divide without compiler-rt. */
static void mfrw_mul_u64_u64(uint64_t a, uint64_t b, uint64_t *outHi, uint64_t *outLo) {
    uint64_t aLo = a & 0xFFFFFFFFULL;
    uint64_t aHi = a >> 32;
    uint64_t bLo = b & 0xFFFFFFFFULL;
    uint64_t bHi = b >> 32;

    uint64_t p0 = aLo * bLo;
    uint64_t p1 = aLo * bHi;
    uint64_t p2 = aHi * bLo;
    uint64_t p3 = aHi * bHi;

    uint64_t mid = (p0 >> 32) + (p1 & 0xFFFFFFFFULL) + (p2 & 0xFFFFFFFFULL);
    *outLo = (p0 & 0xFFFFFFFFULL) | (mid << 32);
    *outHi = p3 + (p1 >> 32) + (p2 >> 32) + (mid >> 32);
}

static uint64_t mfrw_div_u128_u64(uint64_t hi, uint64_t lo, uint64_t d, uint64_t *outRem) {
    uint64_t q = 0ULL;
    uint64_t r = hi;
    int i;
    if (d == 0ULL) {
        if (outRem != NULL) {
            *outRem = 0ULL;
        }
        return 0ULL;
    }
    if (r >= d) {
        if (outRem != NULL) {
            *outRem = 0ULL;
        }
        return 0xFFFFFFFFFFFFFFFFULL;
    }
    for (i = 63; i >= 0; i--) {
        uint64_t bit = (lo >> i) & 1ULL;
        uint64_t overflow = r >> 63;
        r = (r << 1) | bit;
        if (overflow != 0ULL || r >= d) {
            r -= d;
            q |= (1ULL << i);
        }
    }
    if (outRem != NULL) {
        *outRem = r;
    }
    return q;
}

static LONGLONG mfrw_mul_div_i64(LONGLONG a, LONGLONG b, LONGLONG c) {
    int neg = 0;
    uint64_t ua, ub, uc;
    uint64_t hi, lo, half, res;

    if (c == 0) {
        return 0;
    }
    if (a < 0) {
        neg = !neg;
        ua = (uint64_t)(-(a + 1)) + 1ULL;
    } else {
        ua = (uint64_t)a;
    }
    if (b < 0) {
        neg = !neg;
        ub = (uint64_t)(-(b + 1)) + 1ULL;
    } else {
        ub = (uint64_t)b;
    }
    if (c < 0) {
        neg = !neg;
        uc = (uint64_t)(-(c + 1)) + 1ULL;
    } else {
        uc = (uint64_t)c;
    }

    mfrw_mul_u64_u64(ua, ub, &hi, &lo);
    half = uc >> 1;
    lo += half;
    if (lo < half) {
        hi += 1ULL;
    }
    res = mfrw_div_u128_u64(hi, lo, uc, NULL);
    if (res > 0x7FFFFFFFFFFFFFFFULL) {
        return neg ? (LONGLONG)0x8000000000000000LL : (LONGLONG)0x7FFFFFFFFFFFFFFFLL;
    }
    if (neg) {
        return -((LONGLONG)res);
    }
    return (LONGLONG)res;
}

static DWORD mfrw_gcd_u32(DWORD a, DWORD b) {
    while (b != 0U) {
        DWORD t = a % b;
        a = b;
        b = t;
    }
    return a == 0U ? 1U : a;
}

static BYTE mfrw_clamp_u8(int32_t v) {
    if (v < 0) {
        return 0U;
    }
    if (v > 255) {
        return 255U;
    }
    return (BYTE)v;
}

/* ---- Module lifecycle and scratch buffer ---- */

WASM_EXPORT HRESULT MFRW_Init(void) {
    if (!g_mfrw_initialized) {
        mfrw_memzero(g_readers, sizeof(g_readers));
        mfrw_memzero(g_writers, sizeof(g_writers));
        mfrw_memzero(g_scratch, sizeof(g_scratch));
        g_mfrw_next_gen = 1U;
        g_mfrw_initialized = TRUE;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_Shutdown(void) {
    if (!g_mfrw_initialized) {
        return MF_E_NOT_INITIALIZED;
    }
    mfrw_memzero(g_readers, sizeof(g_readers));
    mfrw_memzero(g_writers, sizeof(g_writers));
    g_mfrw_initialized = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ResetAll(void) {
    mfrw_memzero(g_readers, sizeof(g_readers));
    mfrw_memzero(g_writers, sizeof(g_writers));
    mfrw_memzero(g_scratch, sizeof(g_scratch));
    g_mfrw_next_gen = 1U;
    g_mfrw_initialized = TRUE;
    return S_OK;
}

WASM_EXPORT DWORD MFRW_GetScratchPtr(void) {
    return (DWORD)(uintptr_t)g_scratch;
}

WASM_EXPORT DWORD MFRW_GetScratchSize(void) {
    return MFRW_SCRATCH_BYTES;
}

WASM_EXPORT DWORD MFRW_GetActiveReaderCount(void) {
    DWORD i;
    DWORD n = 0U;
    for (i = 0; i < MFRW_MAX_READERS; i++) {
        if (g_readers[i].in_use) {
            n++;
        }
    }
    return n;
}

WASM_EXPORT DWORD MFRW_GetActiveWriterCount(void) {
    DWORD i;
    DWORD n = 0U;
    for (i = 0; i < MFRW_MAX_WRITERS; i++) {
        if (g_writers[i].in_use) {
            n++;
        }
    }
    return n;
}

/* ---- Time-base conversion, sizing math, and EVR helpers ---- */

WASM_EXPORT LONGLONG MFRW_MulDiv64(LONGLONG a, LONGLONG b, LONGLONG c) {
    return mfrw_mul_div_i64(a, b, c);
}

WASM_EXPORT LONGLONG MFRW_HnsToMs(LONGLONG hns) {
    return mfrw_mul_div_i64(hns, 1LL, 10000LL);
}

WASM_EXPORT LONGLONG MFRW_MsToHns(LONGLONG ms) {
    return mfrw_mul_div_i64(ms, 10000LL, 1LL);
}

WASM_EXPORT LONGLONG MFRW_HnsToFrames(LONGLONG hns, DWORD fpsNum, DWORD fpsDen) {
    if (fpsNum == 0U || fpsDen == 0U) {
        return 0LL;
    }
    return mfrw_mul_div_i64(hns, (LONGLONG)fpsNum, MF_UNITS_PER_SECOND * (LONGLONG)fpsDen);
}

WASM_EXPORT LONGLONG MFRW_FramesToHns(LONGLONG frames, DWORD fpsNum, DWORD fpsDen) {
    if (fpsNum == 0U || fpsDen == 0U) {
        return 0LL;
    }
    return mfrw_mul_div_i64(frames, MF_UNITS_PER_SECOND * (LONGLONG)fpsDen, (LONGLONG)fpsNum);
}

WASM_EXPORT LONGLONG MFRW_HnsToAudioSamples(LONGLONG hns, DWORD sampleRate) {
    if (sampleRate == 0U) {
        return 0LL;
    }
    return mfrw_mul_div_i64(hns, (LONGLONG)sampleRate, MF_UNITS_PER_SECOND);
}

WASM_EXPORT LONGLONG MFRW_AudioSamplesToHns(LONGLONG samples, DWORD sampleRate) {
    if (sampleRate == 0U) {
        return 0LL;
    }
    return mfrw_mul_div_i64(samples, MF_UNITS_PER_SECOND, (LONGLONG)sampleRate);
}

WASM_EXPORT HRESULT MFRW_FrameRateToAvgTimePerFrame(DWORD fpsNum, DWORD fpsDen, ULONGLONG *pAvgTimePerFrame) {
    if (pAvgTimePerFrame == NULL) {
        return E_POINTER;
    }
    if (fpsNum == 0U || fpsDen == 0U) {
        return E_INVALIDARG;
    }
    *pAvgTimePerFrame = (ULONGLONG)mfrw_mul_div_i64(MF_UNITS_PER_SECOND, (LONGLONG)fpsDen, (LONGLONG)fpsNum);
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_AvgTimePerFrameToFrameRate(ULONGLONG avgTimePerFrame, DWORD *pFpsNum, DWORD *pFpsDen) {
    DWORD num, den, g;
    if (pFpsNum == NULL || pFpsDen == NULL) {
        return E_POINTER;
    }
    if (avgTimePerFrame == 0ULL) {
        return E_INVALIDARG;
    }
    if (avgTimePerFrame == 333667ULL || avgTimePerFrame == 333666ULL) {
        *pFpsNum = 30000U;
        *pFpsDen = 1001U;
        return S_OK;
    }
    if (avgTimePerFrame == 166833ULL || avgTimePerFrame == 166834ULL) {
        *pFpsNum = 60000U;
        *pFpsDen = 1001U;
        return S_OK;
    }
    if (avgTimePerFrame == 417083ULL || avgTimePerFrame == 417084ULL) {
        *pFpsNum = 24000U;
        *pFpsDen = 1001U;
        return S_OK;
    }
    if (avgTimePerFrame > (ULONGLONG)0xFFFFFFFFULL) {
        return E_INVALIDARG;
    }
    num = (DWORD)MF_UNITS_PER_SECOND;
    den = (DWORD)avgTimePerFrame;
    g = mfrw_gcd_u32(num, den);
    *pFpsNum = num / g;
    *pFpsDen = den / g;
    return S_OK;
}

WASM_EXPORT DWORD MFRW_CalcVideoFrameBytes(DWORD width, DWORD height, BYTE pixelFmt) {
    ULONGLONG pixels;
    ULONGLONG bytes;
    if (width == 0U || height == 0U) {
        return 0U;
    }
    pixels = (ULONGLONG)width * (ULONGLONG)height;
    switch (pixelFmt) {
        case MFRW_PIXFMT_NV12:
        case MFRW_PIXFMT_I420:
            if ((width & 1U) != 0U || (height & 1U) != 0U) {
                return 0U;
            }
            bytes = (pixels * 3ULL) / 2ULL;
            break;
        case MFRW_PIXFMT_YUY2:
            if ((width & 1U) != 0U) {
                return 0U;
            }
            bytes = pixels * 2ULL;
            break;
        case MFRW_PIXFMT_RGB24:
            bytes = pixels * 3ULL;
            break;
        case MFRW_PIXFMT_RGBA32:
        case MFRW_PIXFMT_BGRA32:
            bytes = pixels * 4ULL;
            break;
        default:
            return 0U;
    }
    if (bytes > 0xFFFFFFFFULL) {
        return 0U;
    }
    return (DWORD)bytes;
}

WASM_EXPORT DWORD MFRW_CalcAudioBufferBytes(DWORD sampleRate, DWORD channels, BYTE bitsPerSample, LONGLONG durationHns) {
    ULONGLONG blockAlign;
    LONGLONG frames;
    ULONGLONG bytes;
    if (sampleRate == 0U || channels == 0U || bitsPerSample == 0U || (bitsPerSample & 7U) != 0U || durationHns <= 0LL) {
        return 0U;
    }
    blockAlign = (ULONGLONG)channels * (ULONGLONG)(bitsPerSample / 8U);
    frames = mfrw_mul_div_i64(durationHns, (LONGLONG)sampleRate, MF_UNITS_PER_SECOND);
    if (frames <= 0LL) {
        return 0U;
    }
    bytes = (ULONGLONG)frames * blockAlign;
    if (bytes > 0xFFFFFFFFULL) {
        return 0U;
    }
    return (DWORD)bytes;
}

WASM_EXPORT DWORD MFRW_CalcBitrateBps(ULONGLONG totalBytes, LONGLONG durationHns) {
    LONGLONG bps;
    if (durationHns <= 0LL) {
        return 0U;
    }
    bps = mfrw_mul_div_i64((LONGLONG)(totalBytes * 8ULL), MF_UNITS_PER_SECOND, durationHns);
    if (bps < 0LL) {
        return 0U;
    }
    if (bps > (LONGLONG)0xFFFFFFFFLL) {
        return 0xFFFFFFFFU;
    }
    return (DWORD)bps;
}

WASM_EXPORT LONGLONG MFRW_CalcDurationFromBytes(ULONGLONG totalBytes, DWORD bitrateBps) {
    if (bitrateBps == 0U) {
        return 0LL;
    }
    return mfrw_mul_div_i64((LONGLONG)(totalBytes * 8ULL), MF_UNITS_PER_SECOND, (LONGLONG)bitrateBps);
}

WASM_EXPORT DWORD MFRW_CalcGopSizeBytes(DWORD fpsNum, DWORD fpsDen, DWORD bitrateBps, DWORD gopFrames) {
    LONGLONG gopDurHns;
    LONGLONG bytes;
    if (fpsNum == 0U || fpsDen == 0U || bitrateBps == 0U || gopFrames == 0U) {
        return 0U;
    }
    gopDurHns = mfrw_mul_div_i64((LONGLONG)gopFrames, MF_UNITS_PER_SECOND * (LONGLONG)fpsDen, (LONGLONG)fpsNum);
    bytes = mfrw_mul_div_i64((LONGLONG)bitrateBps, gopDurHns, MF_UNITS_PER_SECOND * 8LL);
    if (bytes < 0LL) {
        return 0U;
    }
    if (bytes > (LONGLONG)0xFFFFFFFFLL) {
        return 0xFFFFFFFFU;
    }
    return (DWORD)bytes;
}

/*
 * Fixed-point YCbCr to RGBA8888 (returns packed 0xAABBGGRR with A=0xFF).
 * colorSpace: 0 = BT.601, 1 = BT.709.
 */
WASM_EXPORT DWORD MFRW_EvrYCbCrToRgba(BYTE y, BYTE cb, BYTE cr, BYTE colorSpace) {
    int32_t yy = (int32_t)y - 16;
    int32_t uu = (int32_t)cb - 128;
    int32_t vv = (int32_t)cr - 128;
    int32_t c;
    int32_t r, g, b;

    if (yy < 0) {
        yy = 0;
    }
    c = yy * 1192; /* 1.164 * 1024 */
    if (colorSpace == MFRW_CS_BT709) {
        r = (c + 1836 * vv + 512) >> 10;
        g = (c - 218 * uu - 546 * vv + 512) >> 10;
        b = (c + 2163 * uu + 512) >> 10;
    } else {
        r = (c + 1634 * vv + 512) >> 10;
        g = (c - 401 * uu - 832 * vv + 512) >> 10;
        b = (c + 2066 * uu + 512) >> 10;
    }
    return ((DWORD)0xFFU << 24) |
           ((DWORD)mfrw_clamp_u8(b) << 16) |
           ((DWORD)mfrw_clamp_u8(g) << 8) |
           (DWORD)mfrw_clamp_u8(r);
}

/* ---- SourceReader API (mfreadwrite.dll) ---- */

static HRESULT mfrw_create_reader_internal(DWORD sourceKind, DWORD *pHandle) {
    DWORD i;
    if (pHandle == NULL) {
        return E_POINTER;
    }
    if (!g_mfrw_initialized) {
        return MF_E_NOT_INITIALIZED;
    }
    for (i = 0; i < MFRW_MAX_READERS; i++) {
        if (!g_readers[i].in_use) {
            mfrw_memzero(&g_readers[i], sizeof(g_readers[i]));
            g_readers[i].in_use = TRUE;
            g_readers[i].generation = mfrw_next_generation();
            g_readers[i].state = MFRW_READER_STATE_OPEN;
            g_readers[i].source_kind = sourceKind;
            g_readers[i].last_error = S_OK;
            *pHandle = mfrw_make_handle(i, g_readers[i].generation);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT MFCreateSourceReaderFromURL(DWORD *pHandle) {
    return mfrw_create_reader_internal(1U, pHandle);
}

WASM_EXPORT HRESULT MFCreateSourceReaderFromByteStream(DWORD *pHandle) {
    return mfrw_create_reader_internal(2U, pHandle);
}

WASM_EXPORT HRESULT MFRW_ReleaseSourceReader(DWORD hReader) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    if (reader == NULL) {
        return E_HANDLE;
    }
    mfrw_memzero(reader, sizeof(*reader));
    return S_OK;
}

WASM_EXPORT DWORD MFRW_ReaderGetState(DWORD hReader) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    if (reader == NULL) {
        return MFRW_READER_STATE_FREE;
    }
    return reader->state;
}

WASM_EXPORT DWORD MFRW_ReaderGetStreamCount(DWORD hReader) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    if (reader == NULL) {
        return 0U;
    }
    return reader->stream_count;
}

WASM_EXPORT HRESULT MFRW_ReaderAddStream(
    DWORD hReader,
    BYTE  mediaKind,
    DWORD widthOrRate,
    DWORD heightOrChannels,
    DWORD fpsNumOrBits,
    DWORD fpsDen,
    DWORD bitrateBps,
    DWORD *pStreamIndex
) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    MFRW_MEDIA_DESC desc;
    MFRW_READER_STREAM *st;
    DWORD idx;

    if (reader == NULL) {
        return E_HANDLE;
    }
    if (reader->state == MFRW_READER_STATE_CLOSED) {
        return MF_E_SHUTDOWN;
    }
    if (reader->stream_count >= MFRW_MAX_STREAMS) {
        return MF_E_OUT_OF_RANGE;
    }
    desc.media_kind = (DWORD)mediaKind;
    desc.width_or_rate = widthOrRate;
    desc.height_or_channels = heightOrChannels;
    desc.fps_num_or_bits = fpsNumOrBits;
    desc.fps_den = (mediaKind == MFRW_MEDIA_AUDIO && fpsDen == 0U) ? 1U : fpsDen;
    desc.bitrate_bps = bitrateBps;
    if (!mfrw_validate_media_desc(&desc)) {
        return MF_E_INVALIDMEDIATYPE;
    }

    idx = reader->stream_count++;
    st = &reader->streams[idx];
    mfrw_memzero(st, sizeof(*st));
    st->used = TRUE;
    st->selected = TRUE;
    st->new_stream_pending = TRUE;
    st->native_type = desc;
    st->current_type = desc;

    if (pStreamIndex != NULL) {
        *pStreamIndex = idx;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderGetStreamSelection(DWORD hReader, DWORD dwStreamIndex, BOOL *pfSelected) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    DWORD idx;
    HRESULT hr;

    if (pfSelected == NULL) {
        return E_POINTER;
    }
    if (reader == NULL) {
        return E_HANDLE;
    }
    hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx);
    if (hr != S_OK) {
        return hr;
    }
    *pfSelected = reader->streams[idx].selected;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderSetStreamSelection(DWORD hReader, DWORD dwStreamIndex, BOOL fSelected) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    DWORD i, idx;
    HRESULT hr;

    if (reader == NULL) {
        return E_HANDLE;
    }
    if (reader->state == MFRW_READER_STATE_CLOSED) {
        return MF_E_SHUTDOWN;
    }
    if (dwStreamIndex == MF_SOURCE_READER_ALL_STREAMS) {
        for (i = 0; i < reader->stream_count; i++) {
            if (reader->streams[i].used) {
                BOOL prev = reader->streams[i].selected;
                reader->streams[i].selected = fSelected ? TRUE : FALSE;
                if (!prev && reader->streams[i].selected) {
                    reader->streams[i].discontinuity_pending = TRUE;
                }
            }
        }
        return S_OK;
    }
    hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx);
    if (hr != S_OK) {
        return hr;
    }
    {
        BOOL prev = reader->streams[idx].selected;
        reader->streams[idx].selected = fSelected ? TRUE : FALSE;
        if (!prev && reader->streams[idx].selected) {
            reader->streams[idx].discontinuity_pending = TRUE;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderGetNativeMediaType(DWORD hReader, DWORD dwStreamIndex, MFRW_MEDIA_DESC *pDesc) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    DWORD idx;
    HRESULT hr;

    if (pDesc == NULL) {
        return E_POINTER;
    }
    if (reader == NULL) {
        return E_HANDLE;
    }
    hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx);
    if (hr != S_OK) {
        return hr;
    }
    *pDesc = reader->streams[idx].native_type;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderGetCurrentMediaType(DWORD hReader, DWORD dwStreamIndex, MFRW_MEDIA_DESC *pDesc) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    DWORD idx;
    HRESULT hr;

    if (pDesc == NULL) {
        return E_POINTER;
    }
    if (reader == NULL) {
        return E_HANDLE;
    }
    hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx);
    if (hr != S_OK) {
        return hr;
    }
    *pDesc = reader->streams[idx].current_type;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderSetCurrentMediaType(
    DWORD hReader,
    DWORD dwStreamIndex,
    BYTE  mediaKind,
    DWORD widthOrRate,
    DWORD heightOrChannels,
    DWORD fpsNumOrBits,
    DWORD fpsDen,
    DWORD bitrateBps
) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    MFRW_MEDIA_DESC desc;
    DWORD idx;
    HRESULT hr;

    if (reader == NULL) {
        return E_HANDLE;
    }
    hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx);
    if (hr != S_OK) {
        return hr;
    }
    desc.media_kind = (DWORD)mediaKind;
    desc.width_or_rate = widthOrRate;
    desc.height_or_channels = heightOrChannels;
    desc.fps_num_or_bits = fpsNumOrBits;
    desc.fps_den = (mediaKind == MFRW_MEDIA_AUDIO && fpsDen == 0U) ? 1U : fpsDen;
    desc.bitrate_bps = bitrateBps;
    if (!mfrw_validate_media_desc(&desc)) {
        return MF_E_INVALIDMEDIATYPE;
    }
    if (desc.media_kind != reader->streams[idx].native_type.media_kind) {
        return MF_E_INVALIDMEDIATYPE;
    }
    reader->streams[idx].current_type = desc;
    reader->streams[idx].current_type_changed = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderGetPosition(DWORD hReader, LONGLONG *pHnsPosition) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    if (pHnsPosition == NULL) {
        return E_POINTER;
    }
    if (reader == NULL) {
        return E_HANDLE;
    }
    *pHnsPosition = reader->position_hns;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderSetCurrentPosition(DWORD hReader, LONGLONG hnsPosition, BYTE keyframeSnap) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    LONGLONG target = hnsPosition;
    DWORD i, j;

    if (reader == NULL) {
        return E_HANDLE;
    }
    if (hnsPosition < 0LL) {
        return E_INVALIDARG;
    }
    if (reader->state == MFRW_READER_STATE_CLOSED) {
        return MF_E_SHUTDOWN;
    }

    if (keyframeSnap != 0U) {
        LONGLONG bestKeyTs = -1LL;
        for (i = 0; i < reader->stream_count; i++) {
            MFRW_READER_STREAM *st = &reader->streams[i];
            if (!st->used || !st->selected) {
                continue;
            }
            for (j = 0; j < st->gop_count; j++) {
                LONGLONG kt = st->gops[j].keyframe_ts_hns;
                if (kt <= hnsPosition && kt > bestKeyTs) {
                    bestKeyTs = kt;
                }
            }
        }
        if (bestKeyTs >= 0LL) {
            target = bestKeyTs;
        }
    }

    reader->position_hns = target;
    if (reader->state == MFRW_READER_STATE_EOS) {
        reader->state = MFRW_READER_STATE_OPEN;
    }
    for (i = 0; i < reader->stream_count; i++) {
        MFRW_READER_STREAM *st = &reader->streams[i];
        if (!st->used) {
            continue;
        }
        st->position_hns = target;
        st->eos_emitted = FALSE;
        st->discontinuity_pending = TRUE;
        /* Drop queued samples older than the seek target */
        while (st->count > 0U) {
            MFRW_SAMPLE_ENTRY *front = &st->queue[st->head];
            if (front->timestamp_hns < target && (front->flags & MFRW_SAMPLE_FLAG_EOS) == 0U) {
                st->head = (st->head + 1U) % MFRW_MAX_SAMPLE_QUEUE;
                st->count--;
            } else {
                break;
            }
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderEnqueueSample(
    DWORD    hReader,
    DWORD    dwStreamIndex,
    LONGLONG timestampHns,
    LONGLONG durationHns,
    DWORD    byteSize,
    DWORD    sampleFlags,
    DWORD    gopIndex
) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    MFRW_READER_STREAM *st;
    MFRW_SAMPLE_ENTRY *slot;
    DWORD idx;
    HRESULT hr;

    if (reader == NULL) {
        return E_HANDLE;
    }
    hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx);
    if (hr != S_OK) {
        return hr;
    }
    st = &reader->streams[idx];
    if (st->count >= MFRW_MAX_SAMPLE_QUEUE) {
        return MF_E_BUFFERTOOSMALL;
    }
    if ((sampleFlags & MFRW_SAMPLE_FLAG_KEYFRAME) != 0U && st->gop_count < MFRW_MAX_GOP_INDEX) {
        MFRW_GOP_ENTRY *g = &st->gops[st->gop_count++];
        g->keyframe_ts_hns = timestampHns;
        g->gop_index = gopIndex;
        g->queue_slot = st->tail;
    }
    slot = &st->queue[st->tail];
    slot->timestamp_hns = timestampHns;
    slot->duration_hns = durationHns;
    slot->byte_size = byteSize;
    slot->flags = sampleFlags;
    slot->gop_index = gopIndex;
    slot->stream_index = idx;

    st->tail = (st->tail + 1U) % MFRW_MAX_SAMPLE_QUEUE;
    st->count++;
    st->samples_enqueued++;
    if ((sampleFlags & MFRW_SAMPLE_FLAG_EOS) != 0U) {
        st->eos_queued = TRUE;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderSignalStreamTick(DWORD hReader, DWORD dwStreamIndex, LONGLONG timestampHns) {
    return MFRW_ReaderEnqueueSample(
        hReader,
        dwStreamIndex,
        timestampHns,
        0LL,
        0U,
        MFRW_SAMPLE_FLAG_STREAMTICK,
        0U
    );
}

WASM_EXPORT HRESULT MFRW_ReaderSignalEndOfStream(DWORD hReader, DWORD dwStreamIndex) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    DWORD idx;
    HRESULT hr;
    if (reader == NULL) {
        return E_HANDLE;
    }
    hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx);
    if (hr != S_OK) {
        return hr;
    }
    return MFRW_ReaderEnqueueSample(
        hReader,
        idx,
        reader->streams[idx].last_ts_hns,
        0LL,
        0U,
        MFRW_SAMPLE_FLAG_EOS,
        0U
    );
}

WASM_EXPORT DWORD MFRW_ReaderGetQueueDepth(DWORD hReader, DWORD dwStreamIndex) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    DWORD i, idx;
    if (reader == NULL) {
        return 0U;
    }
    if (dwStreamIndex == MF_SOURCE_READER_ALL_STREAMS) {
        DWORD total = 0U;
        for (i = 0; i < reader->stream_count; i++) {
            if (reader->streams[i].used) {
                total += reader->streams[i].count;
            }
        }
        return total;
    }
    if (mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx) != S_OK) {
        return 0U;
    }
    return reader->streams[idx].count;
}

WASM_EXPORT HRESULT MFRW_ReaderFlush(DWORD hReader, DWORD dwStreamIndex) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    DWORD i, idx;
    HRESULT hr;

    if (reader == NULL) {
        return E_HANDLE;
    }
    if (dwStreamIndex == MF_SOURCE_READER_ALL_STREAMS) {
        for (i = 0; i < reader->stream_count; i++) {
            MFRW_READER_STREAM *st = &reader->streams[i];
            if (st->used) {
                st->head = 0U;
                st->tail = 0U;
                st->count = 0U;
                st->eos_queued = FALSE;
                st->eos_emitted = FALSE;
                st->discontinuity_pending = TRUE;
            }
        }
        if (reader->state == MFRW_READER_STATE_EOS) {
            reader->state = MFRW_READER_STATE_OPEN;
        }
        return S_OK;
    }
    hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &idx);
    if (hr != S_OK) {
        return hr;
    }
    reader->streams[idx].head = 0U;
    reader->streams[idx].tail = 0U;
    reader->streams[idx].count = 0U;
    reader->streams[idx].eos_queued = FALSE;
    reader->streams[idx].eos_emitted = FALSE;
    reader->streams[idx].discontinuity_pending = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_ReaderReadSample(
    DWORD     hReader,
    DWORD     dwStreamIndex,
    DWORD     dwControlFlags,
    DWORD    *pdwActualStreamIndex,
    DWORD    *pdwStreamFlags,
    LONGLONG *pllTimestamp,
    LONGLONG *pllDuration,
    DWORD    *pByteSize,
    DWORD    *pSampleFlags,
    DWORD    *pGopIndex
) {
    MFRW_READER *reader = mfrw_get_reader(hReader);
    MFRW_READER_STREAM *st;
    MFRW_SAMPLE_ENTRY entry;
    DWORD targetIdx = MF_SOURCE_READER_INVALID_STREAM_INDEX;
    DWORD streamFlags = 0U;
    DWORD i;
    HRESULT hr;

    if (reader == NULL) {
        return E_HANDLE;
    }
    if (reader->state == MFRW_READER_STATE_CLOSED) {
        return MF_E_SHUTDOWN;
    }

    if (dwStreamIndex == MF_SOURCE_READER_ANY_STREAM) {
        LONGLONG bestTs = 0x7FFFFFFFFFFFFFFFLL;
        DWORD selectedCount = 0U;
        for (i = 0; i < reader->stream_count; i++) {
            st = &reader->streams[i];
            if (!st->used || !st->selected) {
                continue;
            }
            selectedCount++;
            if (st->count > 0U) {
                LONGLONG ts = st->queue[st->head].timestamp_hns;
                if (targetIdx == MF_SOURCE_READER_INVALID_STREAM_INDEX || ts < bestTs) {
                    bestTs = ts;
                    targetIdx = i;
                }
            }
        }
        if (selectedCount == 0U) {
            return MF_E_INVALIDREQUEST;
        }
        if (targetIdx == MF_SOURCE_READER_INVALID_STREAM_INDEX) {
            if (pdwStreamFlags != NULL) {
                *pdwStreamFlags = MF_SOURCE_READERF_ENDOFSTREAM;
            }
            if (pdwActualStreamIndex != NULL) {
                *pdwActualStreamIndex = MF_SOURCE_READER_INVALID_STREAM_INDEX;
            }
            reader->state = MFRW_READER_STATE_EOS;
            return S_OK;
        }
    } else {
        hr = mfrw_resolve_reader_stream(reader, dwStreamIndex, &targetIdx);
        if (hr != S_OK) {
            return hr;
        }
        st = &reader->streams[targetIdx];
        if (!st->selected) {
            return MF_E_INVALIDREQUEST;
        }
    }

    st = &reader->streams[targetIdx];
    if (st->new_stream_pending) {
        streamFlags |= MF_SOURCE_READERF_NEWSTREAM;
        st->new_stream_pending = FALSE;
    }
    if (st->native_type_changed) {
        streamFlags |= MF_SOURCE_READERF_NATIVEMEDIATYPECHANGED;
        st->native_type_changed = FALSE;
    }
    if (st->current_type_changed) {
        streamFlags |= MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED;
        st->current_type_changed = FALSE;
    }

    if (st->count == 0U) {
        if ((dwControlFlags & MF_SOURCE_READER_CONTROL_FLAG_DRAIN) != 0U || st->eos_emitted || st->eos_queued) {
            streamFlags |= MF_SOURCE_READERF_ENDOFSTREAM;
            st->eos_emitted = TRUE;
        } else {
            streamFlags |= MF_SOURCE_READERF_ENDOFSTREAM;
        }
        if (pdwActualStreamIndex != NULL) {
            *pdwActualStreamIndex = targetIdx;
        }
        if (pdwStreamFlags != NULL) {
            *pdwStreamFlags = streamFlags;
        }
        if (pllTimestamp != NULL) {
            *pllTimestamp = st->last_ts_hns;
        }
        if (pllDuration != NULL) {
            *pllDuration = 0LL;
        }
        if (pByteSize != NULL) {
            *pByteSize = 0U;
        }
        if (pSampleFlags != NULL) {
            *pSampleFlags = MFRW_SAMPLE_FLAG_EOS;
        }
        if (pGopIndex != NULL) {
            *pGopIndex = 0U;
        }
        return S_OK;
    }

    entry = st->queue[st->head];
    st->head = (st->head + 1U) % MFRW_MAX_SAMPLE_QUEUE;
    st->count--;
    st->samples_read++;
    reader->total_reads++;

    if (st->discontinuity_pending || (entry.flags & MFRW_SAMPLE_FLAG_DISCONTINUITY) != 0U) {
        streamFlags |= MF_SOURCE_READERF_DISCONTINUITY;
        st->discontinuity_pending = FALSE;
    }
    if ((entry.flags & MFRW_SAMPLE_FLAG_STREAMTICK) != 0U) {
        streamFlags |= MF_SOURCE_READERF_STREAMTICK;
    }
    if ((entry.flags & MFRW_SAMPLE_FLAG_GAP) != 0U) {
        streamFlags |= MF_SOURCE_READERF_DISCONTINUITY;
    }
    if ((entry.flags & MFRW_SAMPLE_FLAG_EOS) != 0U) {
        streamFlags |= MF_SOURCE_READERF_ENDOFSTREAM;
        st->eos_emitted = TRUE;
    } else {
        st->last_ts_hns = entry.timestamp_hns;
        st->position_hns = entry.timestamp_hns;
        reader->position_hns = entry.timestamp_hns;
    }

    if (pdwActualStreamIndex != NULL) {
        *pdwActualStreamIndex = targetIdx;
    }
    if (pdwStreamFlags != NULL) {
        *pdwStreamFlags = streamFlags;
    }
    if (pllTimestamp != NULL) {
        *pllTimestamp = entry.timestamp_hns;
    }
    if (pllDuration != NULL) {
        *pllDuration = entry.duration_hns;
    }
    if (pByteSize != NULL) {
        *pByteSize = entry.byte_size;
    }
    if (pSampleFlags != NULL) {
        *pSampleFlags = entry.flags;
    }
    if (pGopIndex != NULL) {
        *pGopIndex = entry.gop_index;
    }
    return S_OK;
}

/* ---- SinkWriter API (mfreadwrite.dll) ---- */

WASM_EXPORT HRESULT MFCreateSinkWriterFromURL(DWORD *pHandle) {
    DWORD i;
    if (pHandle == NULL) {
        return E_POINTER;
    }
    if (!g_mfrw_initialized) {
        return MF_E_NOT_INITIALIZED;
    }
    for (i = 0; i < MFRW_MAX_WRITERS; i++) {
        if (!g_writers[i].in_use) {
            mfrw_memzero(&g_writers[i], sizeof(g_writers[i]));
            g_writers[i].in_use = TRUE;
            g_writers[i].generation = mfrw_next_generation();
            g_writers[i].state = MFRW_WRITER_STATE_CREATED;
            g_writers[i].last_error = S_OK;
            *pHandle = mfrw_make_handle(i, g_writers[i].generation);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT MFRW_ReleaseSinkWriter(DWORD hWriter) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    if (writer == NULL) {
        return E_HANDLE;
    }
    mfrw_memzero(writer, sizeof(*writer));
    return S_OK;
}

WASM_EXPORT DWORD MFRW_WriterGetState(DWORD hWriter) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    if (writer == NULL) {
        return MFRW_WRITER_STATE_FREE;
    }
    return writer->state;
}

WASM_EXPORT DWORD MFRW_WriterGetStreamCount(DWORD hWriter) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    if (writer == NULL) {
        return 0U;
    }
    return writer->stream_count;
}

WASM_EXPORT HRESULT MFRW_WriterAddStream(
    DWORD hWriter,
    BYTE  mediaKind,
    DWORD widthOrRate,
    DWORD heightOrChannels,
    DWORD fpsNumOrBits,
    DWORD fpsDen,
    DWORD bitrateBps,
    DWORD *pdwStreamIndex
) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    MFRW_MEDIA_DESC desc;
    DWORD idx;

    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state != MFRW_WRITER_STATE_CREATED) {
        return (writer->state == MFRW_WRITER_STATE_FINALIZED)
            ? MF_E_SINK_ALREADY_FINALIZED
            : MF_E_INVALIDREQUEST;
    }
    if (writer->stream_count >= MFRW_MAX_STREAMS) {
        return MF_E_OUT_OF_RANGE;
    }
    desc.media_kind = (DWORD)mediaKind;
    desc.width_or_rate = widthOrRate;
    desc.height_or_channels = heightOrChannels;
    desc.fps_num_or_bits = fpsNumOrBits;
    desc.fps_den = (mediaKind == MFRW_MEDIA_AUDIO && fpsDen == 0U) ? 1U : fpsDen;
    desc.bitrate_bps = bitrateBps;
    if (!mfrw_validate_media_desc(&desc)) {
        return MF_E_INVALIDMEDIATYPE;
    }

    idx = writer->stream_count++;
    mfrw_memzero(&writer->streams[idx], sizeof(writer->streams[idx]));
    writer->streams[idx].used = TRUE;
    writer->streams[idx].output_type = desc;
    if (pdwStreamIndex != NULL) {
        *pdwStreamIndex = idx;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_WriterSetInputMediaType(
    DWORD hWriter,
    DWORD dwStreamIndex,
    BYTE  mediaKind,
    DWORD widthOrRate,
    DWORD heightOrChannels,
    DWORD fpsNumOrBits,
    DWORD fpsDen,
    DWORD bitrateBps
) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    MFRW_MEDIA_DESC desc;
    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state == MFRW_WRITER_STATE_FINALIZED) {
        return MF_E_SINK_ALREADY_FINALIZED;
    }
    if (dwStreamIndex >= writer->stream_count || !writer->streams[dwStreamIndex].used) {
        return MF_E_INVALIDSTREAMNUMBER;
    }
    desc.media_kind = (DWORD)mediaKind;
    desc.width_or_rate = widthOrRate;
    desc.height_or_channels = heightOrChannels;
    desc.fps_num_or_bits = fpsNumOrBits;
    desc.fps_den = (mediaKind == MFRW_MEDIA_AUDIO && fpsDen == 0U) ? 1U : fpsDen;
    desc.bitrate_bps = bitrateBps;
    if (!mfrw_validate_media_desc(&desc) || desc.media_kind != writer->streams[dwStreamIndex].output_type.media_kind) {
        return MF_E_INVALIDMEDIATYPE;
    }
    writer->streams[dwStreamIndex].input_type = desc;
    writer->streams[dwStreamIndex].has_input_type = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_WriterBeginWriting(DWORD hWriter) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state == MFRW_WRITER_STATE_FINALIZED) {
        return MF_E_SINK_ALREADY_FINALIZED;
    }
    if (writer->state != MFRW_WRITER_STATE_CREATED || writer->stream_count == 0U) {
        return MF_E_INVALIDREQUEST;
    }
    writer->state = MFRW_WRITER_STATE_WRITING;
    return S_OK;
}

static void mfrw_writer_drain_stream(MFRW_WRITER_STREAM *st) {
    while (st->count > 0U) {
        MFRW_SAMPLE_ENTRY *front = &st->queue[st->head];
        st->head = (st->head + 1U) % MFRW_MAX_SAMPLE_QUEUE;
        st->count--;
        if ((front->flags & MFRW_SAMPLE_FLAG_STREAMTICK) != 0U) {
            st->ticks_processed++;
            st->last_tick_processed = front->timestamp_hns;
        } else {
            st->samples_processed++;
            st->bytes_processed += front->byte_size;
            st->last_ts_processed = front->timestamp_hns;
        }
        if (st->bytes_queued >= front->byte_size) {
            st->bytes_queued -= front->byte_size;
        } else {
            st->bytes_queued = 0ULL;
        }
    }
}

WASM_EXPORT HRESULT MFRW_WriterWriteSample(
    DWORD    hWriter,
    DWORD    dwStreamIndex,
    LONGLONG timestampHns,
    LONGLONG durationHns,
    DWORD    byteSize,
    BYTE     isKeyFrame,
    BYTE     isGap
) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    MFRW_WRITER_STREAM *st;
    MFRW_SAMPLE_ENTRY *slot;
    DWORD flags = MFRW_SAMPLE_FLAG_NONE;

    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state == MFRW_WRITER_STATE_FINALIZED) {
        return MF_E_SINK_ALREADY_FINALIZED;
    }
    if (writer->state != MFRW_WRITER_STATE_WRITING) {
        return MF_E_INVALIDREQUEST;
    }
    if (dwStreamIndex >= writer->stream_count || !writer->streams[dwStreamIndex].used) {
        return MF_E_INVALIDSTREAMNUMBER;
    }
    if (timestampHns < 0LL) {
        return MF_E_NO_SAMPLE_TIMESTAMP;
    }
    if (durationHns < 0LL) {
        return MF_E_NO_SAMPLE_DURATION;
    }

    st = &writer->streams[dwStreamIndex];
    if (st->count >= MFRW_MAX_SAMPLE_QUEUE) {
        mfrw_writer_drain_stream(st);
    }

    if (isKeyFrame != 0U) {
        flags |= MFRW_SAMPLE_FLAG_KEYFRAME;
        st->keyframe_count++;
    }
    if (isGap != 0U) {
        flags |= MFRW_SAMPLE_FLAG_GAP;
        st->gap_count++;
    }

    slot = &st->queue[st->tail];
    slot->timestamp_hns = timestampHns;
    slot->duration_hns = durationHns;
    slot->byte_size = byteSize;
    slot->flags = flags;
    slot->gop_index = (DWORD)st->keyframe_count;
    slot->stream_index = dwStreamIndex;

    st->tail = (st->tail + 1U) % MFRW_MAX_SAMPLE_QUEUE;
    st->count++;
    if (!st->has_first_ts) {
        st->first_ts_received = timestampHns;
        st->has_first_ts = TRUE;
    }
    st->last_ts_received = timestampHns;
    st->samples_received++;
    st->bytes_queued += byteSize;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_WriterSendStreamTick(DWORD hWriter, DWORD dwStreamIndex, LONGLONG timestampHns) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    MFRW_WRITER_STREAM *st;
    MFRW_SAMPLE_ENTRY *slot;

    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state == MFRW_WRITER_STATE_FINALIZED) {
        return MF_E_SINK_ALREADY_FINALIZED;
    }
    if (writer->state != MFRW_WRITER_STATE_WRITING) {
        return MF_E_INVALIDREQUEST;
    }
    if (dwStreamIndex >= writer->stream_count || !writer->streams[dwStreamIndex].used) {
        return MF_E_INVALIDSTREAMNUMBER;
    }
    st = &writer->streams[dwStreamIndex];
    if (st->count >= MFRW_MAX_SAMPLE_QUEUE) {
        mfrw_writer_drain_stream(st);
    }
    slot = &st->queue[st->tail];
    slot->timestamp_hns = timestampHns;
    slot->duration_hns = 0LL;
    slot->byte_size = 0U;
    slot->flags = MFRW_SAMPLE_FLAG_STREAMTICK;
    slot->gop_index = 0U;
    slot->stream_index = dwStreamIndex;

    st->tail = (st->tail + 1U) % MFRW_MAX_SAMPLE_QUEUE;
    st->count++;
    st->last_tick_received = timestampHns;
    st->ticks_received++;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_WriterNotifyEndOfSegment(DWORD hWriter, DWORD dwStreamIndex) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state != MFRW_WRITER_STATE_WRITING) {
        return MF_E_INVALIDREQUEST;
    }
    if (dwStreamIndex >= writer->stream_count || !writer->streams[dwStreamIndex].used) {
        return MF_E_INVALIDSTREAMNUMBER;
    }
    writer->streams[dwStreamIndex].end_of_segment = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_WriterPlaceMarker(DWORD hWriter, DWORD dwStreamIndex, DWORD contextVal) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state != MFRW_WRITER_STATE_WRITING) {
        return MF_E_INVALIDREQUEST;
    }
    if (dwStreamIndex >= writer->stream_count || !writer->streams[dwStreamIndex].used) {
        return MF_E_INVALIDSTREAMNUMBER;
    }
    writer->streams[dwStreamIndex].marker_count++;
    writer->streams[dwStreamIndex].last_marker_context = contextVal;
    return S_OK;
}

WASM_EXPORT DWORD MFRW_WriterGetQueueDepth(DWORD hWriter, DWORD dwStreamIndex) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    DWORD i;
    if (writer == NULL) {
        return 0U;
    }
    if (dwStreamIndex == MF_SINK_WRITER_ALL_STREAMS) {
        DWORD total = 0U;
        for (i = 0; i < writer->stream_count; i++) {
            if (writer->streams[i].used) {
                total += writer->streams[i].count;
            }
        }
        return total;
    }
    if (dwStreamIndex >= writer->stream_count || !writer->streams[dwStreamIndex].used) {
        return 0U;
    }
    return writer->streams[dwStreamIndex].count;
}

WASM_EXPORT HRESULT MFRW_WriterFlush(DWORD hWriter, DWORD dwStreamIndex) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    DWORD i;

    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state == MFRW_WRITER_STATE_FINALIZED) {
        return MF_E_SINK_ALREADY_FINALIZED;
    }
    if (writer->state != MFRW_WRITER_STATE_WRITING) {
        return MF_E_INVALIDREQUEST;
    }
    if (dwStreamIndex == MF_SINK_WRITER_ALL_STREAMS) {
        for (i = 0; i < writer->stream_count; i++) {
            if (writer->streams[i].used) {
                mfrw_writer_drain_stream(&writer->streams[i]);
            }
        }
        return S_OK;
    }
    if (dwStreamIndex >= writer->stream_count || !writer->streams[dwStreamIndex].used) {
        return MF_E_INVALIDSTREAMNUMBER;
    }
    mfrw_writer_drain_stream(&writer->streams[dwStreamIndex]);
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_WriterFinalize(DWORD hWriter) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    ULONGLONG totalSamples = 0ULL;
    DWORD i;

    if (writer == NULL) {
        return E_HANDLE;
    }
    if (writer->state == MFRW_WRITER_STATE_FINALIZED) {
        return MF_E_SINK_ALREADY_FINALIZED;
    }
    if (writer->state != MFRW_WRITER_STATE_WRITING) {
        return MF_E_INVALIDREQUEST;
    }
    for (i = 0; i < writer->stream_count; i++) {
        if (writer->streams[i].used) {
            mfrw_writer_drain_stream(&writer->streams[i]);
            totalSamples += writer->streams[i].samples_processed;
        }
    }
    if (totalSamples == 0ULL) {
        return MF_E_SINK_NO_STREAMS_PROCESSED;
    }
    writer->state = MFRW_WRITER_STATE_FINALIZED;
    return S_OK;
}

WASM_EXPORT HRESULT MFRW_WriterGetStatistics(
    DWORD                 hWriter,
    DWORD                 dwStreamIndex,
    MFRW_SINK_STATISTICS *pStats
) {
    MFRW_WRITER *writer = mfrw_get_writer(hWriter);
    DWORD i;
    if (pStats == NULL) {
        return E_POINTER;
    }
    if (writer == NULL) {
        return E_HANDLE;
    }
    mfrw_memzero(pStats, sizeof(*pStats));
    pStats->dwFinalized = (writer->state == MFRW_WRITER_STATE_FINALIZED) ? 1U : 0U;

    if (dwStreamIndex == MF_SINK_WRITER_ALL_STREAMS) {
        for (i = 0; i < writer->stream_count; i++) {
            const MFRW_WRITER_STREAM *st = &writer->streams[i];
            if (!st->used) {
                continue;
            }
            if (st->last_ts_received > pStats->llLastTimestampReceived) {
                pStats->llLastTimestampReceived = st->last_ts_received;
            }
            if (st->last_ts_processed > pStats->llLastTimestampProcessed) {
                pStats->llLastTimestampProcessed = st->last_ts_processed;
            }
            if (st->last_tick_received > pStats->llLastStreamTickReceived) {
                pStats->llLastStreamTickReceived = st->last_tick_received;
            }
            if (st->last_tick_processed > pStats->llLastStreamTickProcessed) {
                pStats->llLastStreamTickProcessed = st->last_tick_processed;
            }
            pStats->qwNumSamplesReceived += st->samples_received;
            pStats->qwNumSamplesEncoded += st->samples_processed;
            pStats->qwNumSamplesProcessed += st->samples_processed;
            pStats->qwNumStreamTicksReceived += st->ticks_received;
            pStats->qwNumStreamTicksProcessed += st->ticks_processed;
            pStats->qwByteCountQueued += st->bytes_queued;
            pStats->qwByteCountProcessed += st->bytes_processed;
            pStats->qwNumKeyFrames += st->keyframe_count;
            pStats->qwNumGaps += st->gap_count;
            pStats->dwCurrentQueueDepth += st->count;
        }
        pStats->llLastTimestampEncoded = pStats->llLastTimestampProcessed;
        return S_OK;
    }

    if (dwStreamIndex >= writer->stream_count || !writer->streams[dwStreamIndex].used) {
        return MF_E_INVALIDSTREAMNUMBER;
    }
    {
        const MFRW_WRITER_STREAM *st = &writer->streams[dwStreamIndex];
        pStats->llLastTimestampReceived = st->last_ts_received;
        pStats->llLastTimestampEncoded = st->last_ts_processed;
        pStats->llLastTimestampProcessed = st->last_ts_processed;
        pStats->llLastStreamTickReceived = st->last_tick_received;
        pStats->llLastStreamTickProcessed = st->last_tick_processed;
        pStats->qwNumSamplesReceived = st->samples_received;
        pStats->qwNumSamplesEncoded = st->samples_processed;
        pStats->qwNumSamplesProcessed = st->samples_processed;
        pStats->qwNumStreamTicksReceived = st->ticks_received;
        pStats->qwNumStreamTicksProcessed = st->ticks_processed;
        pStats->qwByteCountQueued = st->bytes_queued;
        pStats->qwByteCountProcessed = st->bytes_processed;
        pStats->qwNumKeyFrames = st->keyframe_count;
        pStats->qwNumGaps = st->gap_count;
        pStats->dwCurrentQueueDepth = st->count;
        if (st->has_first_ts && st->last_ts_received > st->first_ts_received) {
            LONGLONG span = st->last_ts_received - st->first_ts_received;
            pStats->dwAverageSampleRate = (DWORD)mfrw_mul_div_i64(
                (LONGLONG)st->samples_received,
                MF_UNITS_PER_SECOND,
                span
            );
        }
    }
    return S_OK;
}
