/*
 * Modern Windows mmdevapi.dll / winmmbase.dll (WASAPI / MMDevice core)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Core Audio SDK contracts:
 *       mmdeviceapi.h  (EDataFlow, ERole, DEVICE_STATE_*,
 *                       IMMDeviceEnumerator, IMMDeviceCollection, IMMDevice)
 *       audioclient.h  (AUDCLNT_SHAREMODE, AUDCLNT_STREAMFLAGS_*,
 *                       AUDCLNT_BUFFERFLAGS, AUDCLNT_E_*, AUDCLNT_S_*,
 *                       IAudioClient, IAudioRenderClient, IAudioCaptureClient)
 *       mmreg.h        (WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
 *                       WAVE_FORMAT_PCM, WAVE_FORMAT_IEEE_FLOAT,
 *                       WAVE_FORMAT_EXTENSIBLE)
 *       ksmedia.h      (KSDATAFORMAT_SUBTYPE_PCM,
 *                       KSDATAFORMAT_SUBTYPE_IEEE_FLOAT,
 *                       SPEAKER_* channel mask definitions)
 *       winerror.h     (S_OK, S_FALSE, E_NOTIMPL, E_NOINTERFACE, E_POINTER,
 *                       E_FAIL, E_OUTOFMEMORY, E_INVALIDARG,
 *                       HRESULT_FROM_WIN32, ERROR_NOT_FOUND,
 *                       ERROR_INSUFFICIENT_BUFFER)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/media_codec_dlls/audio_media_foundation.rs
 *         (AUDCLNT_E_*, DEVICE_STATE_*)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit scalar parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / COM / Core Audio types (wasm32 ILP32 ABI) ---- */

typedef int32_t   BOOL;
typedef uint8_t   BYTE;
typedef uint16_t  WORD;
typedef uint16_t  USHORT;
typedef uint16_t  WCHAR;
typedef uint32_t  DWORD;
typedef uint32_t  UINT;
typedef uint32_t  UINT32;
typedef int32_t   INT;
typedef int32_t   INT32;
typedef int32_t   LONG;
typedef uint32_t  ULONG;
typedef int32_t   HRESULT;
typedef int64_t   LONGLONG;
typedef uint64_t  ULONGLONG;
typedef uint64_t  UINT64;
typedef int64_t   REFERENCE_TIME;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

_Static_assert(sizeof(GUID) == 16, "GUID must be 16 bytes");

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

typedef struct {
    WAVEFORMATEX Format;
    union {
        WORD wValidBitsPerSample;
        WORD wSamplesPerBlock;
        WORD wReserved;
    } Samples;
    DWORD dwChannelMask;
    GUID  SubFormat;
} WAVEFORMATEXTENSIBLE;
#pragma pack(pop)

_Static_assert(sizeof(WAVEFORMATEX) == 18, "WAVEFORMATEX must be 18 bytes");
_Static_assert(sizeof(WAVEFORMATEXTENSIBLE) == 40, "WAVEFORMATEXTENSIBLE must be 40 bytes");

#define TRUE  1
#define FALSE 0

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT codes (winerror.h / audioclient.h) ---- */

#define S_OK                                 ((HRESULT)0x00000000L)
#define S_FALSE                              ((HRESULT)0x00000001L)
#define E_NOTIMPL                            ((HRESULT)0x80004001L)
#define E_NOINTERFACE                        ((HRESULT)0x80004002L)
#define E_POINTER                            ((HRESULT)0x80004003L)
#define E_FAIL                               ((HRESULT)0x80004005L)
#define E_OUTOFMEMORY                        ((HRESULT)0x8007000EL)
#define E_INVALIDARG                         ((HRESULT)0x80070057L)
#define E_INSUFFICIENT_BUFFER                ((HRESULT)0x8007007AL)
#define E_NOTFOUND                           ((HRESULT)0x80070490L)

#define AUDCLNT_E_NOT_INITIALIZED            ((HRESULT)0x88890001L)
#define AUDCLNT_E_ALREADY_INITIALIZED        ((HRESULT)0x88890002L)
#define AUDCLNT_E_WRONG_ENDPOINT_TYPE        ((HRESULT)0x88890003L)
#define AUDCLNT_E_DEVICE_INVALIDATED         ((HRESULT)0x88890004L)
#define AUDCLNT_E_NOT_STOPPED                ((HRESULT)0x88890005L)
#define AUDCLNT_E_BUFFER_TOO_LARGE           ((HRESULT)0x88890006L)
#define AUDCLNT_E_OUT_OF_ORDER               ((HRESULT)0x88890007L)
#define AUDCLNT_E_UNSUPPORTED_FORMAT         ((HRESULT)0x88890008L)
#define AUDCLNT_E_INVALID_SIZE               ((HRESULT)0x88890009L)
#define AUDCLNT_E_DEVICE_IN_USE              ((HRESULT)0x8889000AL)
#define AUDCLNT_E_BUFFER_OPERATION_PENDING   ((HRESULT)0x8889000BL)
#define AUDCLNT_E_ENDPOINT_CREATE_FAILED     ((HRESULT)0x8889000FL)
#define AUDCLNT_E_BUFFER_SIZE_ERROR          ((HRESULT)0x88890016L)
#define AUDCLNT_E_BUFFER_ERROR               ((HRESULT)0x88890018L)
#define AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED    ((HRESULT)0x88890019L)
#define AUDCLNT_E_BUFFER_EMPTY               ((HRESULT)0x8889001BL)
#define AUDCLNT_E_INVALID_DEVICE_PERIOD      ((HRESULT)0x88890020L)

#define AUDCLNT_S_BUFFER_EMPTY               ((HRESULT)0x08890001L)
#define AUDCLNT_S_THREAD_ALREADY_REGISTERED  ((HRESULT)0x08890002L)
#define AUDCLNT_S_POSITION_STALLED           ((HRESULT)0x08890003L)

/* ---- MMDevice enums and flags (mmdeviceapi.h) ---- */

#define eRender                 0U
#define eCapture                1U
#define eAll                    2U
#define EDataFlow_enum_count    3U

#define eConsole                0U
#define eMultimedia             1U
#define eCommunications         2U
#define ERole_enum_count        3U

#define DEVICE_STATE_ACTIVE     0x00000001U
#define DEVICE_STATE_DISABLED   0x00000002U
#define DEVICE_STATE_NOTPRESENT 0x00000004U
#define DEVICE_STATE_UNPLUGGED  0x00000008U
#define DEVICE_STATEMASK_ALL    0x0000000FU

/* ---- AudioClient enums and flags (audioclient.h) ---- */

#define AUDCLNT_SHAREMODE_SHARED            0U
#define AUDCLNT_SHAREMODE_EXCLUSIVE         1U

#define AUDCLNT_STREAMFLAGS_CROSSPROCESS         0x00010000U
#define AUDCLNT_STREAMFLAGS_LOOPBACK             0x00020000U
#define AUDCLNT_STREAMFLAGS_EVENTCALLBACK        0x00040000U
#define AUDCLNT_STREAMFLAGS_NOPERSIST            0x00080000U
#define AUDCLNT_STREAMFLAGS_RATEADJUST           0x00100000U
#define AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY  0x08000000U
#define AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM       0x80000000U
#define AUDCLNT_STREAMFLAGS_KNOWN_MASK           0x881F0000U

#define AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY   0x00000001U
#define AUDCLNT_BUFFERFLAGS_SILENT               0x00000002U
#define AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR      0x00000004U

/* ---- Wave format tags and speaker positions (mmreg.h / ksmedia.h) ---- */

#define WAVE_FORMAT_PCM          0x0001U
#define WAVE_FORMAT_IEEE_FLOAT   0x0003U
#define WAVE_FORMAT_EXTENSIBLE   0xFFFEU

#define SPEAKER_FRONT_LEFT             0x00000001U
#define SPEAKER_FRONT_RIGHT            0x00000002U
#define SPEAKER_FRONT_CENTER           0x00000004U
#define SPEAKER_LOW_FREQUENCY          0x00000008U
#define SPEAKER_BACK_LEFT              0x00000010U
#define SPEAKER_BACK_RIGHT             0x00000020U
#define SPEAKER_FRONT_LEFT_OF_CENTER   0x00000040U
#define SPEAKER_FRONT_RIGHT_OF_CENTER  0x00000080U
#define SPEAKER_BACK_CENTER            0x00000100U
#define SPEAKER_SIDE_LEFT              0x00000200U
#define SPEAKER_SIDE_RIGHT             0x00000400U
#define SPEAKER_ALL                    0x80000000U

#define KSAUDIO_SPEAKER_MONO \
    (SPEAKER_FRONT_CENTER)
#define KSAUDIO_SPEAKER_STEREO \
    (SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT)
#define KSAUDIO_SPEAKER_2POINT1 \
    (SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_LOW_FREQUENCY)
#define KSAUDIO_SPEAKER_SURROUND \
    (SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_FRONT_CENTER | SPEAKER_BACK_CENTER)
#define KSAUDIO_SPEAKER_QUAD \
    (SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_BACK_LEFT | SPEAKER_BACK_RIGHT)
#define KSAUDIO_SPEAKER_5POINT1 \
    (SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_FRONT_CENTER | \
     SPEAKER_LOW_FREQUENCY | SPEAKER_BACK_LEFT | SPEAKER_BACK_RIGHT)
#define KSAUDIO_SPEAKER_5POINT1_SURROUND \
    (SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_FRONT_CENTER | \
     SPEAKER_LOW_FREQUENCY | SPEAKER_SIDE_LEFT | SPEAKER_SIDE_RIGHT)
#define KSAUDIO_SPEAKER_7POINT1_SURROUND \
    (SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT | SPEAKER_FRONT_CENTER | \
     SPEAKER_LOW_FREQUENCY | SPEAKER_BACK_LEFT | SPEAKER_BACK_RIGHT | \
     SPEAKER_SIDE_LEFT | SPEAKER_SIDE_RIGHT)

#define REFTIMES_PER_SEC       10000000LL
#define REFTIMES_PER_MILLISEC  10000LL

#define MMDEV_DEFAULT_PERIOD_HNS  100000LL   /* 10 ms */
#define MMDEV_MIN_PERIOD_HNS       30000LL   /* 3 ms  */
#define MMDEV_DEFAULT_SHARED_BUF  1000000LL  /* 100 ms */

/* {00000001-0000-0010-8000-00aa00389b71} */
static const GUID MMDEV_SUBTYPE_PCM = {
    0x00000001U, 0x0000U, 0x0010U,
    { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 }
};

/* {00000003-0000-0010-8000-00aa00389b71} */
static const GUID MMDEV_SUBTYPE_IEEE_FLOAT = {
    0x00000003U, 0x0000U, 0x0010U,
    { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 }
};

/* ---- Static pool capacities ---- */

#define MMDEV_MAX_ENDPOINTS     16U
#define MMDEV_MAX_ENUMERATORS    8U
#define MMDEV_MAX_COLLECTIONS   16U
#define MMDEV_MAX_CLIENTS       16U
#define MMDEV_MAX_NOTIFS        32U
#define MMDEV_ID_MAX            64U
#define MMDEV_NAME_MAX          96U
#define MMDEV_RING_BYTES     65536U  /* 64 KiB per IAudioClient instance */
#define MMDEV_SCRATCH_BYTES   4096U

#define HANDLE_MAGIC_ENUM   0xE1000000U
#define HANDLE_MAGIC_DEV    0xD2000000U
#define HANDLE_MAGIC_COLL   0xC3000000U
#define HANDLE_MAGIC_CLIENT 0xA4000000U
#define HANDLE_MASK_INDEX   0x000000FFU
#define HANDLE_MASK_GEN     0x00FFFF00U
#define HANDLE_GEN_SHIFT    8U

/* ---- Freestanding memory and string helpers ---- */

static void mm_zero(void *dst, size_t n) {
    BYTE *d = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        d[i] = 0;
    }
}

static void mm_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static size_t mm_strlen(const BYTE *s) {
    size_t n = 0;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static BOOL mm_streq(const BYTE *a, const BYTE *b) {
    size_t i = 0;
    for (;;) {
        if (a[i] != b[i]) {
            return FALSE;
        }
        if (a[i] == 0) {
            return TRUE;
        }
        i++;
    }
}

static void mm_strcopy(BYTE *dst, size_t cap, const BYTE *src) {
    if (cap == 0) {
        return;
    }
    size_t i = 0;
    while (i + 1 < cap && src[i] != 0) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
}

static BOOL mm_guid_eq(const GUID *a, const GUID *b) {
    if (a->Data1 != b->Data1 || a->Data2 != b->Data2 || a->Data3 != b->Data3) {
        return FALSE;
    }
    for (size_t i = 0; i < 8; i++) {
        if (a->Data4[i] != b->Data4[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static uint32_t make_handle(uint32_t magic, uint32_t index, uint32_t gen) {
    return magic | ((gen & 0xFFFFU) << HANDLE_GEN_SHIFT) | (index & HANDLE_MASK_INDEX);
}

static BOOL decode_handle(uint32_t h, uint32_t magic, uint32_t max_count,
                          uint32_t *out_index, uint32_t *out_gen) {
    if ((h & 0xFF000000U) != magic) {
        return FALSE;
    }
    uint32_t idx = h & HANDLE_MASK_INDEX;
    if (idx >= max_count) {
        return FALSE;
    }
    *out_index = idx;
    *out_gen = (h & HANDLE_MASK_GEN) >> HANDLE_GEN_SHIFT;
    return TRUE;
}

/* ---- Internal state pools ---- */

typedef struct {
    BOOL                 in_use;
    uint32_t             gen;
    uint32_t             flow;
    uint32_t             state;
    BYTE                 id[MMDEV_ID_MAX];
    BYTE                 name[MMDEV_NAME_MAX];
    WAVEFORMATEXTENSIBLE mix_fmt;
    REFERENCE_TIME       default_period_hns;
    REFERENCE_TIME       min_period_hns;
    float                volume_scalar;
    BOOL                 muted;
} MMDevEndpoint;

typedef struct {
    BOOL     in_use;
    uint32_t gen;
    uint32_t ref_count;
} MMDevEnumerator;

typedef struct {
    BOOL     in_use;
    uint32_t gen;
    uint32_t ref_count;
    uint32_t count;
    uint32_t devices[MMDEV_MAX_ENDPOINTS];
} MMDevCollection;

typedef struct {
    BOOL                 in_use;
    uint32_t             gen;
    uint32_t             ref_count;
    uint32_t             dev_handle;
    BOOL                 initialized;
    BOOL                 started;
    uint32_t             share_mode;
    uint32_t             stream_flags;
    WAVEFORMATEXTENSIBLE fmt;
    uint32_t             frame_bytes;
    uint32_t             buffer_frames;
    REFERENCE_TIME       period_hns;
    REFERENCE_TIME       buffer_duration_hns;
    uint32_t             read_frame;
    uint32_t             write_frame;
    uint32_t             pending_frames;
    uint64_t             device_pos_frames;
    uint64_t             qpc_pos_hns;
    uint32_t             underrun_count;
    uint32_t             overrun_count;
    uint32_t             discontinuity_count;
} MMDevAudioClient;

#define MMDEV_NOTIF_STATE_CHANGED    1U
#define MMDEV_NOTIF_DEFAULT_CHANGED  2U
#define MMDEV_NOTIF_DEVICE_ADDED     3U

typedef struct {
    uint32_t kind;
    uint32_t dev_handle;
    uint32_t arg1; /* new state for STATE_CHANGED, flow for DEFAULT_CHANGED */
    uint32_t arg2; /* role for DEFAULT_CHANGED */
} MMDevNotification;

static BOOL               g_initialized = FALSE;
static MMDevEndpoint      g_endpoints[MMDEV_MAX_ENDPOINTS];
static MMDevEnumerator    g_enums[MMDEV_MAX_ENUMERATORS];
static MMDevCollection    g_colls[MMDEV_MAX_COLLECTIONS];
static MMDevAudioClient   g_clients[MMDEV_MAX_CLIENTS];
static BYTE               g_ring_mem[MMDEV_MAX_CLIENTS][MMDEV_RING_BYTES];
static uint32_t           g_default_role[2][ERole_enum_count];
static MMDevNotification  g_notifs[MMDEV_MAX_NOTIFS];
static uint32_t           g_notif_head = 0;
static uint32_t           g_notif_count = 0;
static BYTE               g_scratch[MMDEV_SCRATCH_BYTES];

static void push_notif(uint32_t kind, uint32_t dev_handle, uint32_t arg1, uint32_t arg2) {
    uint32_t slot = (g_notif_head + g_notif_count) % MMDEV_MAX_NOTIFS;
    if (g_notif_count == MMDEV_MAX_NOTIFS) {
        g_notif_head = (g_notif_head + 1U) % MMDEV_MAX_NOTIFS;
    } else {
        g_notif_count++;
    }
    g_notifs[slot].kind = kind;
    g_notifs[slot].dev_handle = dev_handle;
    g_notifs[slot].arg1 = arg1;
    g_notifs[slot].arg2 = arg2;
}

static MMDevEndpoint *resolve_endpoint(uint32_t h) {
    uint32_t idx = 0, gen = 0;
    if (!decode_handle(h, HANDLE_MAGIC_DEV, MMDEV_MAX_ENDPOINTS, &idx, &gen)) {
        return NULL;
    }
    if (!g_endpoints[idx].in_use || g_endpoints[idx].gen != gen) {
        return NULL;
    }
    return &g_endpoints[idx];
}

static MMDevEnumerator *resolve_enumerator(uint32_t h) {
    uint32_t idx = 0, gen = 0;
    if (!decode_handle(h, HANDLE_MAGIC_ENUM, MMDEV_MAX_ENUMERATORS, &idx, &gen)) {
        return NULL;
    }
    if (!g_enums[idx].in_use || g_enums[idx].gen != gen) {
        return NULL;
    }
    return &g_enums[idx];
}

static MMDevCollection *resolve_collection(uint32_t h) {
    uint32_t idx = 0, gen = 0;
    if (!decode_handle(h, HANDLE_MAGIC_COLL, MMDEV_MAX_COLLECTIONS, &idx, &gen)) {
        return NULL;
    }
    if (!g_colls[idx].in_use || g_colls[idx].gen != gen) {
        return NULL;
    }
    return &g_colls[idx];
}

static MMDevAudioClient *resolve_client(uint32_t h, uint32_t *out_idx) {
    uint32_t idx = 0, gen = 0;
    if (!decode_handle(h, HANDLE_MAGIC_CLIENT, MMDEV_MAX_CLIENTS, &idx, &gen)) {
        return NULL;
    }
    if (!g_clients[idx].in_use || g_clients[idx].gen != gen) {
        return NULL;
    }
    if (out_idx != NULL) {
        *out_idx = idx;
    }
    return &g_clients[idx];
}

/* ---- Format helpers ---- */

WASM_EXPORT uint32_t MMDev_PopCount32(uint32_t x) {
    uint32_t count = 0;
    while (x != 0) {
        x &= (x - 1U);
        count++;
    }
    return count;
}

WASM_EXPORT uint32_t MMDev_DefaultChannelMask(uint16_t channels) {
    switch (channels) {
    case 1: return KSAUDIO_SPEAKER_MONO;
    case 2: return KSAUDIO_SPEAKER_STEREO;
    case 3: return KSAUDIO_SPEAKER_2POINT1;
    case 4: return KSAUDIO_SPEAKER_QUAD;
    case 6: return KSAUDIO_SPEAKER_5POINT1_SURROUND;
    case 8: return KSAUDIO_SPEAKER_7POINT1_SURROUND;
    default: return 0U;
    }
}

/* Returns: 0 = unknown, 1 = PCM, 2 = IEEE_FLOAT */
WASM_EXPORT uint32_t MMDev_IsKnownSubformat(const GUID *subformat) {
    if (subformat == NULL) {
        return 0U;
    }
    if (mm_guid_eq(subformat, &MMDEV_SUBTYPE_PCM)) {
        return 1U;
    }
    if (mm_guid_eq(subformat, &MMDEV_SUBTYPE_IEEE_FLOAT)) {
        return 2U;
    }
    return 0U;
}

static void build_extensible_fmt(WAVEFORMATEXTENSIBLE *out, uint32_t sample_rate,
                                 uint16_t channels, uint16_t bits, uint32_t mask,
                                 BOOL is_float) {
    mm_zero(out, sizeof(*out));
    uint16_t block_align = (uint16_t)(channels * (bits / 8U));
    out->Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
    out->Format.nChannels = channels;
    out->Format.nSamplesPerSec = sample_rate;
    out->Format.nBlockAlign = block_align;
    out->Format.nAvgBytesPerSec = sample_rate * block_align;
    out->Format.wBitsPerSample = bits;
    out->Format.cbSize = 22U;
    out->Samples.wValidBitsPerSample = bits;
    out->dwChannelMask = mask;
    out->SubFormat = is_float ? MMDEV_SUBTYPE_IEEE_FLOAT : MMDEV_SUBTYPE_PCM;
}

WASM_EXPORT HRESULT MMDev_ValidateWaveFormat(const WAVEFORMATEX *wf, uint32_t wf_size) {
    if (wf == NULL) {
        return E_POINTER;
    }
    if (wf_size < sizeof(WAVEFORMATEX)) {
        return E_INVALIDARG;
    }
    if (wf->nChannels == 0 || wf->nChannels > 32U) {
        return AUDCLNT_E_UNSUPPORTED_FORMAT;
    }
    if (wf->nSamplesPerSec < 8000U || wf->nSamplesPerSec > 384000U) {
        return AUDCLNT_E_UNSUPPORTED_FORMAT;
    }
    if (wf->wBitsPerSample == 0 || (wf->wBitsPerSample % 8U) != 0) {
        return AUDCLNT_E_UNSUPPORTED_FORMAT;
    }

    uint32_t expected_align = (uint32_t)wf->nChannels * (uint32_t)(wf->wBitsPerSample / 8U);
    if (expected_align == 0 || expected_align > 0xFFFFU) {
        return AUDCLNT_E_UNSUPPORTED_FORMAT;
    }
    if (wf->nBlockAlign != (WORD)expected_align) {
        return AUDCLNT_E_UNSUPPORTED_FORMAT;
    }
    uint64_t expected_avg = (uint64_t)wf->nSamplesPerSec * (uint64_t)expected_align;
    if (expected_avg > 0xFFFFFFFFULL || wf->nAvgBytesPerSec != (DWORD)expected_avg) {
        return AUDCLNT_E_UNSUPPORTED_FORMAT;
    }

    if (wf->wFormatTag == WAVE_FORMAT_PCM) {
        if (wf->wBitsPerSample != 8 && wf->wBitsPerSample != 16 &&
            wf->wBitsPerSample != 24 && wf->wBitsPerSample != 32) {
            return AUDCLNT_E_UNSUPPORTED_FORMAT;
        }
        return S_OK;
    }

    if (wf->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) {
        if (wf->wBitsPerSample != 32 && wf->wBitsPerSample != 64) {
            return AUDCLNT_E_UNSUPPORTED_FORMAT;
        }
        return S_OK;
    }

    if (wf->wFormatTag == WAVE_FORMAT_EXTENSIBLE) {
        if (wf_size < sizeof(WAVEFORMATEXTENSIBLE) || wf->cbSize < 22U) {
            return E_INVALIDARG;
        }
        const WAVEFORMATEXTENSIBLE *wfe = (const WAVEFORMATEXTENSIBLE *)wf;
        uint32_t kind = MMDev_IsKnownSubformat(&wfe->SubFormat);
        if (kind == 0U) {
            return AUDCLNT_E_UNSUPPORTED_FORMAT;
        }
        if (kind == 1U) {
            if (wf->wBitsPerSample != 8 && wf->wBitsPerSample != 16 &&
                wf->wBitsPerSample != 24 && wf->wBitsPerSample != 32) {
                return AUDCLNT_E_UNSUPPORTED_FORMAT;
            }
        } else {
            if (wf->wBitsPerSample != 32 && wf->wBitsPerSample != 64) {
                return AUDCLNT_E_UNSUPPORTED_FORMAT;
            }
        }
        if (wfe->Samples.wValidBitsPerSample == 0 ||
            wfe->Samples.wValidBitsPerSample > wf->wBitsPerSample) {
            return AUDCLNT_E_UNSUPPORTED_FORMAT;
        }
        if (wfe->dwChannelMask != 0U &&
            MMDev_PopCount32(wfe->dwChannelMask) != wf->nChannels) {
            return AUDCLNT_E_UNSUPPORTED_FORMAT;
        }
        return S_OK;
    }

    return AUDCLNT_E_UNSUPPORTED_FORMAT;
}

static uint32_t format_kind_from_wf(const WAVEFORMATEX *wf) {
    if (wf->wFormatTag == WAVE_FORMAT_PCM) {
        return 1U;
    }
    if (wf->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) {
        return 2U;
    }
    if (wf->wFormatTag == WAVE_FORMAT_EXTENSIBLE) {
        return MMDev_IsKnownSubformat(&((const WAVEFORMATEXTENSIBLE *)wf)->SubFormat);
    }
    return 0U;
}

static BOOL formats_equivalent(const WAVEFORMATEX *a, uint32_t a_size,
                               const WAVEFORMATEX *b, uint32_t b_size) {
    if (a->nChannels != b->nChannels ||
        a->nSamplesPerSec != b->nSamplesPerSec ||
        a->wBitsPerSample != b->wBitsPerSample ||
        a->nBlockAlign != b->nBlockAlign) {
        return FALSE;
    }
    uint32_t ka = format_kind_from_wf(a);
    uint32_t kb = format_kind_from_wf(b);
    if (ka == 0U || ka != kb) {
        return FALSE;
    }
    uint16_t va = a->wBitsPerSample;
    uint16_t vb = b->wBitsPerSample;
    uint32_t ma = MMDev_DefaultChannelMask(a->nChannels);
    uint32_t mb = MMDev_DefaultChannelMask(b->nChannels);
    if (a->wFormatTag == WAVE_FORMAT_EXTENSIBLE && a_size >= sizeof(WAVEFORMATEXTENSIBLE)) {
        const WAVEFORMATEXTENSIBLE *ae = (const WAVEFORMATEXTENSIBLE *)a;
        va = ae->Samples.wValidBitsPerSample;
        ma = ae->dwChannelMask;
    }
    if (b->wFormatTag == WAVE_FORMAT_EXTENSIBLE && b_size >= sizeof(WAVEFORMATEXTENSIBLE)) {
        const WAVEFORMATEXTENSIBLE *be = (const WAVEFORMATEXTENSIBLE *)b;
        vb = be->Samples.wValidBitsPerSample;
        mb = be->dwChannelMask;
    }
    if (va != vb) {
        return FALSE;
    }
    if (ma != 0U && mb != 0U && ma != mb) {
        return FALSE;
    }
    return TRUE;
}

/* ---- Timing / buffer math helpers ---- */

WASM_EXPORT uint32_t MMDev_RefTimeToFrames(REFERENCE_TIME hns, uint32_t sample_rate) {
    if (hns <= 0 || sample_rate == 0U) {
        return 0U;
    }
    uint64_t num = (uint64_t)hns * (uint64_t)sample_rate;
    uint64_t frames = (num + (uint64_t)(REFTIMES_PER_SEC - 1LL)) / (uint64_t)REFTIMES_PER_SEC;
    if (frames > 0xFFFFFFFFULL) {
        return 0xFFFFFFFFU;
    }
    return (uint32_t)frames;
}

WASM_EXPORT REFERENCE_TIME MMDev_FramesToRefTime(uint32_t frames, uint32_t sample_rate) {
    if (frames == 0U || sample_rate == 0U) {
        return 0LL;
    }
    uint64_t num = (uint64_t)frames * (uint64_t)REFTIMES_PER_SEC;
    return (REFERENCE_TIME)(num / (uint64_t)sample_rate);
}

WASM_EXPORT uint32_t MMDev_AlignFrameCount(uint32_t frames, uint32_t align) {
    if (align <= 1U) {
        return frames;
    }
    uint32_t rem = frames % align;
    if (rem == 0U) {
        return frames;
    }
    return frames + (align - rem);
}

/* ---- Scratch buffer accessors for JS wasm callers ---- */

WASM_EXPORT BYTE *MMDev_GetScratchPtr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t MMDev_GetScratchSize(void) {
    return MMDEV_SCRATCH_BYTES;
}

/* ---- Internal endpoint seeding ---- */

static HRESULT alloc_endpoint_slot(uint32_t flow, uint32_t state,
                                   const BYTE *id, const BYTE *name,
                                   const WAVEFORMATEXTENSIBLE *mix_fmt,
                                   uint32_t *out_dev) {
    for (uint32_t i = 0; i < MMDEV_MAX_ENDPOINTS; i++) {
        if (!g_endpoints[i].in_use) {
            MMDevEndpoint *ep = &g_endpoints[i];
            ep->in_use = TRUE;
            ep->gen = (ep->gen + 1U) & 0xFFFFU;
            if (ep->gen == 0U) {
                ep->gen = 1U;
            }
            ep->flow = flow;
            ep->state = state;
            mm_strcopy(ep->id, MMDEV_ID_MAX, id);
            mm_strcopy(ep->name, MMDEV_NAME_MAX, name);
            mm_copy(&ep->mix_fmt, mix_fmt, sizeof(*mix_fmt));
            ep->default_period_hns = MMDEV_DEFAULT_PERIOD_HNS;
            ep->min_period_hns = MMDEV_MIN_PERIOD_HNS;
            ep->volume_scalar = 1.0f;
            ep->muted = FALSE;
            *out_dev = make_handle(HANDLE_MAGIC_DEV, i, ep->gen);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT void MMDev_ResetAll(void) {
    mm_zero(g_endpoints, sizeof(g_endpoints));
    mm_zero(g_enums, sizeof(g_enums));
    mm_zero(g_colls, sizeof(g_colls));
    mm_zero(g_clients, sizeof(g_clients));
    mm_zero(g_ring_mem, sizeof(g_ring_mem));
    mm_zero(g_default_role, sizeof(g_default_role));
    mm_zero(g_notifs, sizeof(g_notifs));
    g_notif_head = 0;
    g_notif_count = 0;
    g_initialized = TRUE;

    WAVEFORMATEXTENSIBLE fmt;
    uint32_t dev_h = 0;

    build_extensible_fmt(&fmt, 48000U, 2U, 32U, KSAUDIO_SPEAKER_STEREO, TRUE);
    if (alloc_endpoint_slot(eRender, DEVICE_STATE_ACTIVE,
                            (const BYTE *)"{0.0.0.00000000}.{vibeos-render-default}",
                            (const BYTE *)"Speakers (vibeOS Audio)",
                            &fmt, &dev_h) == S_OK) {
        g_default_role[eRender][eConsole] = dev_h;
        g_default_role[eRender][eMultimedia] = dev_h;
        g_default_role[eRender][eCommunications] = dev_h;
    }

    build_extensible_fmt(&fmt, 48000U, 2U, 32U, KSAUDIO_SPEAKER_STEREO, TRUE);
    if (alloc_endpoint_slot(eCapture, DEVICE_STATE_ACTIVE,
                            (const BYTE *)"{0.0.1.00000000}.{vibeos-capture-default}",
                            (const BYTE *)"Microphone (vibeOS Audio)",
                            &fmt, &dev_h) == S_OK) {
        g_default_role[eCapture][eConsole] = dev_h;
        g_default_role[eCapture][eMultimedia] = dev_h;
        g_default_role[eCapture][eCommunications] = dev_h;
    }

    build_extensible_fmt(&fmt, 44100U, 2U, 16U, KSAUDIO_SPEAKER_STEREO, FALSE);
    (void)alloc_endpoint_slot(eRender, DEVICE_STATE_UNPLUGGED,
                              (const BYTE *)"{0.0.0.00000000}.{vibeos-hdmi-unplugged}",
                              (const BYTE *)"HDMI Output (Unplugged)",
                              &fmt, &dev_h);

    build_extensible_fmt(&fmt, 48000U, 6U, 32U, KSAUDIO_SPEAKER_5POINT1_SURROUND, TRUE);
    (void)alloc_endpoint_slot(eRender, DEVICE_STATE_DISABLED,
                              (const BYTE *)"{0.0.0.00000000}.{vibeos-spdif-disabled}",
                              (const BYTE *)"Optical Out (Disabled)",
                              &fmt, &dev_h);
}

static void ensure_init(void) {
    if (!g_initialized) {
        MMDev_ResetAll();
    }
}

/* ---- IMMDeviceEnumerator / IMMDeviceCollection / IMMDevice ---- */

WASM_EXPORT HRESULT MMDev_CreateEnumerator(uint32_t *out_enum) {
    if (out_enum == NULL) {
        return E_POINTER;
    }
    ensure_init();
    for (uint32_t i = 0; i < MMDEV_MAX_ENUMERATORS; i++) {
        if (!g_enums[i].in_use) {
            g_enums[i].in_use = TRUE;
            g_enums[i].gen = (g_enums[i].gen + 1U) & 0xFFFFU;
            if (g_enums[i].gen == 0U) {
                g_enums[i].gen = 1U;
            }
            g_enums[i].ref_count = 1U;
            *out_enum = make_handle(HANDLE_MAGIC_ENUM, i, g_enums[i].gen);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t MMDev_ReleaseEnumerator(uint32_t enum_h) {
    MMDevEnumerator *en = resolve_enumerator(enum_h);
    if (en == NULL) {
        return 0U;
    }
    if (en->ref_count > 1U) {
        en->ref_count--;
        return en->ref_count;
    }
    en->ref_count = 0U;
    en->in_use = FALSE;
    return 0U;
}

WASM_EXPORT HRESULT MMDev_RegisterEndpoint(uint32_t flow, uint32_t state,
                                           const BYTE *id, const BYTE *name,
                                           const WAVEFORMATEXTENSIBLE *mix_fmt,
                                           uint32_t *out_dev) {
    if (id == NULL || name == NULL || mix_fmt == NULL || out_dev == NULL) {
        return E_POINTER;
    }
    ensure_init();
    if (flow != eRender && flow != eCapture) {
        return E_INVALIDARG;
    }
    if (state == 0U || (state & ~DEVICE_STATEMASK_ALL) != 0U ||
        MMDev_PopCount32(state) != 1U) {
        return E_INVALIDARG;
    }
    HRESULT hr = MMDev_ValidateWaveFormat(&mix_fmt->Format, sizeof(*mix_fmt));
    if (hr != S_OK) {
        return hr;
    }
    for (uint32_t i = 0; i < MMDEV_MAX_ENDPOINTS; i++) {
        if (g_endpoints[i].in_use && mm_streq(g_endpoints[i].id, id)) {
            return E_INVALIDARG;
        }
    }
    hr = alloc_endpoint_slot(flow, state, id, name, mix_fmt, out_dev);
    if (hr == S_OK) {
        push_notif(MMDEV_NOTIF_DEVICE_ADDED, *out_dev, state, flow);
    }
    return hr;
}

WASM_EXPORT HRESULT MMDev_SetEndpointState(uint32_t dev_h, uint32_t new_state) {
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    if (new_state == 0U || (new_state & ~DEVICE_STATEMASK_ALL) != 0U ||
        MMDev_PopCount32(new_state) != 1U) {
        return E_INVALIDARG;
    }
    if (ep->state != new_state) {
        ep->state = new_state;
        push_notif(MMDEV_NOTIF_STATE_CHANGED, dev_h, new_state, ep->flow);
    }
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_GetEndpointState(uint32_t dev_h, uint32_t *out_state) {
    if (out_state == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    *out_state = ep->state;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_GetEndpointDataFlow(uint32_t dev_h, uint32_t *out_flow) {
    if (out_flow == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    *out_flow = ep->flow;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_GetEndpointIdA(uint32_t dev_h, BYTE *buf, uint32_t cap,
                                         uint32_t *out_len) {
    if (out_len == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    uint32_t len = (uint32_t)mm_strlen(ep->id);
    *out_len = len;
    if (buf == NULL || cap < len + 1U) {
        return E_INSUFFICIENT_BUFFER;
    }
    mm_copy(buf, ep->id, len + 1U);
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_GetEndpointIdW(uint32_t dev_h, WCHAR *buf, uint32_t cap_chars,
                                         uint32_t *out_len) {
    if (out_len == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    uint32_t len = (uint32_t)mm_strlen(ep->id);
    *out_len = len;
    if (buf == NULL || cap_chars < len + 1U) {
        return E_INSUFFICIENT_BUFFER;
    }
    for (uint32_t i = 0; i <= len; i++) {
        buf[i] = (WCHAR)ep->id[i];
    }
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_GetEndpointNameA(uint32_t dev_h, BYTE *buf, uint32_t cap,
                                           uint32_t *out_len) {
    if (out_len == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    uint32_t len = (uint32_t)mm_strlen(ep->name);
    *out_len = len;
    if (buf == NULL || cap < len + 1U) {
        return E_INSUFFICIENT_BUFFER;
    }
    mm_copy(buf, ep->name, len + 1U);
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_SetDefaultEndpoint(uint32_t flow, uint32_t role, uint32_t dev_h) {
    ensure_init();
    if (flow >= 2U || role >= ERole_enum_count) {
        return E_INVALIDARG;
    }
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL || ep->flow != flow) {
        return E_INVALIDARG;
    }
    if (ep->state != DEVICE_STATE_ACTIVE) {
        return E_NOTFOUND;
    }
    g_default_role[flow][role] = dev_h;
    push_notif(MMDEV_NOTIF_DEFAULT_CHANGED, dev_h, flow, role);
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_EnumAudioEndpoints(uint32_t enum_h, uint32_t flow,
                                             uint32_t state_mask, uint32_t *out_coll) {
    if (out_coll == NULL) {
        return E_POINTER;
    }
    ensure_init();
    if (resolve_enumerator(enum_h) == NULL) {
        return E_INVALIDARG;
    }
    if (flow >= EDataFlow_enum_count) {
        return E_INVALIDARG;
    }
    if ((state_mask & ~DEVICE_STATEMASK_ALL) != 0U) {
        return E_INVALIDARG;
    }

    for (uint32_t c = 0; c < MMDEV_MAX_COLLECTIONS; c++) {
        if (!g_colls[c].in_use) {
            MMDevCollection *coll = &g_colls[c];
            coll->in_use = TRUE;
            coll->gen = (coll->gen + 1U) & 0xFFFFU;
            if (coll->gen == 0U) {
                coll->gen = 1U;
            }
            coll->ref_count = 1U;
            coll->count = 0U;

            for (uint32_t i = 0; i < MMDEV_MAX_ENDPOINTS; i++) {
                const MMDevEndpoint *ep = &g_endpoints[i];
                if (!ep->in_use) {
                    continue;
                }
                if (flow != eAll && ep->flow != flow) {
                    continue;
                }
                if ((ep->state & state_mask) == 0U) {
                    continue;
                }
                coll->devices[coll->count++] = make_handle(HANDLE_MAGIC_DEV, i, ep->gen);
            }
            *out_coll = make_handle(HANDLE_MAGIC_COLL, c, coll->gen);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT MMDev_GetDefaultAudioEndpoint(uint32_t enum_h, uint32_t flow,
                                                  uint32_t role, uint32_t *out_dev) {
    if (out_dev == NULL) {
        return E_POINTER;
    }
    ensure_init();
    if (resolve_enumerator(enum_h) == NULL) {
        return E_INVALIDARG;
    }
    if (flow >= 2U || role >= ERole_enum_count) {
        return E_INVALIDARG;
    }
    uint32_t h = g_default_role[flow][role];
    MMDevEndpoint *ep = resolve_endpoint(h);
    if (ep != NULL && ep->state == DEVICE_STATE_ACTIVE && ep->flow == flow) {
        *out_dev = h;
        return S_OK;
    }
    /* Fallback to first active endpoint matching data flow. */
    for (uint32_t i = 0; i < MMDEV_MAX_ENDPOINTS; i++) {
        if (g_endpoints[i].in_use &&
            g_endpoints[i].flow == flow &&
            g_endpoints[i].state == DEVICE_STATE_ACTIVE) {
            *out_dev = make_handle(HANDLE_MAGIC_DEV, i, g_endpoints[i].gen);
            return S_OK;
        }
    }
    return E_NOTFOUND;
}

WASM_EXPORT HRESULT MMDev_GetDevice(uint32_t enum_h, const BYTE *id, uint32_t *out_dev) {
    if (id == NULL || out_dev == NULL) {
        return E_POINTER;
    }
    ensure_init();
    if (resolve_enumerator(enum_h) == NULL) {
        return E_INVALIDARG;
    }
    for (uint32_t i = 0; i < MMDEV_MAX_ENDPOINTS; i++) {
        if (g_endpoints[i].in_use && mm_streq(g_endpoints[i].id, id)) {
            *out_dev = make_handle(HANDLE_MAGIC_DEV, i, g_endpoints[i].gen);
            return S_OK;
        }
    }
    return E_NOTFOUND;
}

WASM_EXPORT HRESULT MMDev_CollectionGetCount(uint32_t coll_h, uint32_t *out_count) {
    if (out_count == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevCollection *coll = resolve_collection(coll_h);
    if (coll == NULL) {
        return E_INVALIDARG;
    }
    *out_count = coll->count;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_CollectionItem(uint32_t coll_h, uint32_t index, uint32_t *out_dev) {
    if (out_dev == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevCollection *coll = resolve_collection(coll_h);
    if (coll == NULL) {
        return E_INVALIDARG;
    }
    if (index >= coll->count) {
        return E_INVALIDARG;
    }
    *out_dev = coll->devices[index];
    return S_OK;
}

WASM_EXPORT uint32_t MMDev_CollectionRelease(uint32_t coll_h) {
    MMDevCollection *coll = resolve_collection(coll_h);
    if (coll == NULL) {
        return 0U;
    }
    if (coll->ref_count > 1U) {
        coll->ref_count--;
        return coll->ref_count;
    }
    coll->ref_count = 0U;
    coll->in_use = FALSE;
    return 0U;
}

WASM_EXPORT HRESULT MMDev_PollNotification(uint32_t *out_kind, uint32_t *out_dev,
                                           uint32_t *out_arg1, uint32_t *out_arg2) {
    if (out_kind == NULL || out_dev == NULL || out_arg1 == NULL || out_arg2 == NULL) {
        return E_POINTER;
    }
    ensure_init();
    if (g_notif_count == 0U) {
        return S_FALSE;
    }
    MMDevNotification *n = &g_notifs[g_notif_head];
    *out_kind = n->kind;
    *out_dev = n->dev_handle;
    *out_arg1 = n->arg1;
    *out_arg2 = n->arg2;
    g_notif_head = (g_notif_head + 1U) % MMDEV_MAX_NOTIFS;
    g_notif_count--;
    return S_OK;
}

/* ---- Endpoint volume & mute helpers ---- */

WASM_EXPORT HRESULT MMDev_SetEndpointVolumeScalar(uint32_t dev_h, float level) {
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    if (!(level >= 0.0f && level <= 1.0f)) {
        return E_INVALIDARG;
    }
    ep->volume_scalar = level;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_GetEndpointVolumeScalar(uint32_t dev_h, float *out_level) {
    if (out_level == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    *out_level = ep->volume_scalar;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_SetEndpointMute(uint32_t dev_h, BOOL mute) {
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    ep->muted = mute ? TRUE : FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_GetEndpointMute(uint32_t dev_h, BOOL *out_mute) {
    if (out_mute == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    *out_mute = ep->muted;
    return S_OK;
}

/* ---- IAudioClient state machine and ring buffer ---- */

WASM_EXPORT HRESULT MMDev_ActivateAudioClient(uint32_t dev_h, uint32_t *out_client) {
    if (out_client == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevEndpoint *ep = resolve_endpoint(dev_h);
    if (ep == NULL) {
        return E_INVALIDARG;
    }
    if (ep->state != DEVICE_STATE_ACTIVE) {
        return AUDCLNT_E_DEVICE_INVALIDATED;
    }
    for (uint32_t i = 0; i < MMDEV_MAX_CLIENTS; i++) {
        if (!g_clients[i].in_use) {
            MMDevAudioClient *cl = &g_clients[i];
            uint32_t next_gen = (cl->gen + 1U) & 0xFFFFU;
            if (next_gen == 0U) {
                next_gen = 1U;
            }
            mm_zero(cl, sizeof(*cl));
            cl->in_use = TRUE;
            cl->gen = next_gen;
            cl->ref_count = 1U;
            cl->dev_handle = dev_h;
            *out_client = make_handle(HANDLE_MAGIC_CLIENT, i, cl->gen);
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT uint32_t MMDev_AudioClientRelease(uint32_t client_h) {
    uint32_t idx = 0;
    MMDevAudioClient *cl = resolve_client(client_h, &idx);
    if (cl == NULL) {
        return 0U;
    }
    if (cl->ref_count > 1U) {
        cl->ref_count--;
        return cl->ref_count;
    }
    mm_zero(g_ring_mem[idx], MMDEV_RING_BYTES);
    cl->ref_count = 0U;
    cl->in_use = FALSE;
    return 0U;
}

WASM_EXPORT HRESULT MMDev_AudioClientGetMixFormat(uint32_t client_h,
                                                  WAVEFORMATEXTENSIBLE *out_fmt) {
    if (out_fmt == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    MMDevEndpoint *ep = resolve_endpoint(cl->dev_handle);
    if (ep == NULL || ep->state != DEVICE_STATE_ACTIVE) {
        return AUDCLNT_E_DEVICE_INVALIDATED;
    }
    mm_copy(out_fmt, &ep->mix_fmt, sizeof(*out_fmt));
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientGetDevicePeriod(uint32_t client_h,
                                                     REFERENCE_TIME *out_default_hns,
                                                     REFERENCE_TIME *out_min_hns) {
    if (out_default_hns == NULL && out_min_hns == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    MMDevEndpoint *ep = resolve_endpoint(cl->dev_handle);
    if (ep == NULL || ep->state != DEVICE_STATE_ACTIVE) {
        return AUDCLNT_E_DEVICE_INVALIDATED;
    }
    if (out_default_hns != NULL) {
        *out_default_hns = ep->default_period_hns;
    }
    if (out_min_hns != NULL) {
        *out_min_hns = ep->min_period_hns;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientIsFormatSupported(uint32_t client_h,
                                                       uint32_t share_mode,
                                                       const WAVEFORMATEX *wf,
                                                       uint32_t wf_size,
                                                       WAVEFORMATEXTENSIBLE *out_closest) {
    if (wf == NULL) {
        return E_POINTER;
    }
    if (share_mode != AUDCLNT_SHAREMODE_SHARED &&
        share_mode != AUDCLNT_SHAREMODE_EXCLUSIVE) {
        return E_INVALIDARG;
    }
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    MMDevEndpoint *ep = resolve_endpoint(cl->dev_handle);
    if (ep == NULL || ep->state != DEVICE_STATE_ACTIVE) {
        return AUDCLNT_E_DEVICE_INVALIDATED;
    }
    HRESULT hr = MMDev_ValidateWaveFormat(wf, wf_size);
    if (hr != S_OK) {
        return hr;
    }

    if (share_mode == AUDCLNT_SHAREMODE_SHARED) {
        if (formats_equivalent(wf, wf_size, &ep->mix_fmt.Format, sizeof(ep->mix_fmt))) {
            return S_OK;
        }
        /* Shared mode proposes the device mix format as closest match. */
        if (out_closest == NULL) {
            return E_POINTER;
        }
        mm_copy(out_closest, &ep->mix_fmt, sizeof(*out_closest));
        return S_FALSE;
    }

    /* Exclusive mode: accept common uncompressed PCM/float formats. */
    uint32_t sr = wf->nSamplesPerSec;
    BOOL sr_ok = (sr == 8000U || sr == 11025U || sr == 16000U || sr == 22050U ||
                  sr == 32000U || sr == 44100U || sr == 48000U || sr == 88200U ||
                  sr == 96000U || sr == 176400U || sr == 192000U);
    if (!sr_ok || wf->nChannels > 8U) {
        return AUDCLNT_E_UNSUPPORTED_FORMAT;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientInitialize(uint32_t client_h,
                                                uint32_t share_mode,
                                                uint32_t stream_flags,
                                                REFERENCE_TIME buffer_duration_hns,
                                                REFERENCE_TIME periodicity_hns,
                                                const WAVEFORMATEX *wf,
                                                uint32_t wf_size) {
    if (wf == NULL) {
        return E_POINTER;
    }
    if (share_mode != AUDCLNT_SHAREMODE_SHARED &&
        share_mode != AUDCLNT_SHAREMODE_EXCLUSIVE) {
        return E_INVALIDARG;
    }
    if ((stream_flags & ~AUDCLNT_STREAMFLAGS_KNOWN_MASK) != 0U) {
        return E_INVALIDARG;
    }
    if (buffer_duration_hns < 0 || periodicity_hns < 0) {
        return E_INVALIDARG;
    }

    ensure_init();
    uint32_t idx = 0;
    MMDevAudioClient *cl = resolve_client(client_h, &idx);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (cl->initialized) {
        return AUDCLNT_E_ALREADY_INITIALIZED;
    }
    MMDevEndpoint *ep = resolve_endpoint(cl->dev_handle);
    if (ep == NULL || ep->state != DEVICE_STATE_ACTIVE) {
        return AUDCLNT_E_DEVICE_INVALIDATED;
    }
    if ((stream_flags & AUDCLNT_STREAMFLAGS_LOOPBACK) != 0U) {
        if (ep->flow != eRender || share_mode != AUDCLNT_SHAREMODE_SHARED) {
            return AUDCLNT_E_WRONG_ENDPOINT_TYPE;
        }
    }

    HRESULT hr = MMDev_ValidateWaveFormat(wf, wf_size);
    if (hr != S_OK) {
        return hr;
    }

    REFERENCE_TIME eff_period = ep->default_period_hns;
    REFERENCE_TIME eff_buf = buffer_duration_hns;

    if (share_mode == AUDCLNT_SHAREMODE_SHARED) {
        if (periodicity_hns != 0LL) {
            return E_INVALIDARG;
        }
        if ((stream_flags & AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM) == 0U &&
            !formats_equivalent(wf, wf_size, &ep->mix_fmt.Format, sizeof(ep->mix_fmt))) {
            return AUDCLNT_E_UNSUPPORTED_FORMAT;
        }
        if (eff_buf == 0LL) {
            eff_buf = MMDEV_DEFAULT_SHARED_BUF;
        } else if (eff_buf < ep->default_period_hns) {
            eff_buf = ep->default_period_hns;
        }
    } else {
        if (periodicity_hns == 0LL) {
            eff_period = ep->default_period_hns;
        } else {
            if (periodicity_hns < ep->min_period_hns) {
                return AUDCLNT_E_INVALID_DEVICE_PERIOD;
            }
            eff_period = periodicity_hns;
        }
        if (eff_buf == 0LL) {
            eff_buf = eff_period;
        } else if (eff_buf < eff_period) {
            return AUDCLNT_E_BUFFER_SIZE_ERROR;
        }
        hr = MMDev_AudioClientIsFormatSupported(client_h, share_mode, wf, wf_size, NULL);
        if (hr != S_OK) {
            return hr;
        }
    }

    uint32_t frame_bytes = (uint32_t)wf->nBlockAlign;
    uint32_t max_frames = MMDEV_RING_BYTES / frame_bytes;
    uint32_t buf_frames = MMDev_RefTimeToFrames(eff_buf, wf->nSamplesPerSec);
    if (buf_frames == 0U) {
        buf_frames = 1U;
    }
    if (buf_frames > max_frames) {
        return AUDCLNT_E_BUFFER_TOO_LARGE;
    }

    mm_zero(&cl->fmt, sizeof(cl->fmt));
    if (wf->wFormatTag == WAVE_FORMAT_EXTENSIBLE && wf_size >= sizeof(WAVEFORMATEXTENSIBLE)) {
        mm_copy(&cl->fmt, wf, sizeof(WAVEFORMATEXTENSIBLE));
    } else {
        BOOL is_float = (wf->wFormatTag == WAVE_FORMAT_IEEE_FLOAT);
        build_extensible_fmt(&cl->fmt, wf->nSamplesPerSec, wf->nChannels,
                             wf->wBitsPerSample, MMDev_DefaultChannelMask(wf->nChannels),
                             is_float);
    }

    cl->initialized = TRUE;
    cl->started = FALSE;
    cl->share_mode = share_mode;
    cl->stream_flags = stream_flags;
    cl->frame_bytes = frame_bytes;
    cl->buffer_frames = buf_frames;
    cl->period_hns = eff_period;
    cl->buffer_duration_hns = MMDev_FramesToRefTime(buf_frames, wf->nSamplesPerSec);
    cl->read_frame = 0U;
    cl->write_frame = 0U;
    cl->pending_frames = 0U;
    cl->device_pos_frames = 0ULL;
    cl->qpc_pos_hns = 0ULL;
    cl->underrun_count = 0U;
    cl->overrun_count = 0U;
    cl->discontinuity_count = 0U;
    mm_zero(g_ring_mem[idx], MMDEV_RING_BYTES);
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientGetBufferSize(uint32_t client_h, uint32_t *out_frames) {
    if (out_frames == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    *out_frames = cl->buffer_frames;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientGetCurrentPadding(uint32_t client_h, uint32_t *out_frames) {
    if (out_frames == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    *out_frames = cl->pending_frames;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientGetStreamLatency(uint32_t client_h,
                                                      REFERENCE_TIME *out_hns) {
    if (out_hns == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    *out_hns = (cl->share_mode == AUDCLNT_SHAREMODE_SHARED)
        ? cl->period_hns
        : cl->buffer_duration_hns;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientStart(uint32_t client_h) {
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    MMDevEndpoint *ep = resolve_endpoint(cl->dev_handle);
    if (ep == NULL || ep->state != DEVICE_STATE_ACTIVE) {
        return AUDCLNT_E_DEVICE_INVALIDATED;
    }
    if (cl->started) {
        return AUDCLNT_E_NOT_STOPPED;
    }
    cl->started = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientStop(uint32_t client_h) {
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    if (!cl->started) {
        return S_FALSE;
    }
    cl->started = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientReset(uint32_t client_h) {
    ensure_init();
    uint32_t idx = 0;
    MMDevAudioClient *cl = resolve_client(client_h, &idx);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    if (cl->started) {
        return AUDCLNT_E_NOT_STOPPED;
    }
    cl->read_frame = 0U;
    cl->write_frame = 0U;
    cl->pending_frames = 0U;
    cl->device_pos_frames = 0ULL;
    cl->qpc_pos_hns = 0ULL;
    mm_zero(g_ring_mem[idx], MMDEV_RING_BYTES);
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientRenderWrite(uint32_t client_h, uint32_t frames,
                                                 const BYTE *data, uint32_t flags) {
    ensure_init();
    uint32_t idx = 0;
    MMDevAudioClient *cl = resolve_client(client_h, &idx);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    if (frames == 0U) {
        return S_OK;
    }
    uint32_t free_frames = cl->buffer_frames - cl->pending_frames;
    if (frames > free_frames) {
        return AUDCLNT_E_BUFFER_TOO_LARGE;
    }
    BOOL silent = ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0U);
    if (!silent && data == NULL) {
        return E_POINTER;
    }

    uint32_t fb = cl->frame_bytes;
    uint32_t first_frames = cl->buffer_frames - cl->write_frame;
    if (first_frames > frames) {
        first_frames = frames;
    }
    uint32_t second_frames = frames - first_frames;
    BYTE *ring = g_ring_mem[idx];

    if (silent) {
        mm_zero(ring + cl->write_frame * fb, (size_t)first_frames * fb);
        if (second_frames > 0U) {
            mm_zero(ring, (size_t)second_frames * fb);
        }
    } else {
        mm_copy(ring + cl->write_frame * fb, data, (size_t)first_frames * fb);
        if (second_frames > 0U) {
            mm_copy(ring, data + first_frames * fb, (size_t)second_frames * fb);
        }
    }

    cl->write_frame = (cl->write_frame + frames) % cl->buffer_frames;
    cl->pending_frames += frames;
    if ((flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0U) {
        cl->discontinuity_count++;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientCaptureRead(uint32_t client_h, uint32_t frames,
                                                 BYTE *out_data,
                                                 uint32_t *out_frames_read,
                                                 uint32_t *out_flags) {
    if (out_frames_read == NULL || out_flags == NULL) {
        return E_POINTER;
    }
    ensure_init();
    uint32_t idx = 0;
    MMDevAudioClient *cl = resolve_client(client_h, &idx);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    *out_flags = 0U;
    if (cl->pending_frames == 0U) {
        *out_frames_read = 0U;
        return AUDCLNT_S_BUFFER_EMPTY;
    }
    uint32_t to_read = (frames == 0U || frames > cl->pending_frames)
        ? cl->pending_frames
        : frames;
    if (out_data == NULL) {
        return E_POINTER;
    }

    uint32_t fb = cl->frame_bytes;
    uint32_t first_frames = cl->buffer_frames - cl->read_frame;
    if (first_frames > to_read) {
        first_frames = to_read;
    }
    uint32_t second_frames = to_read - first_frames;
    const BYTE *ring = g_ring_mem[idx];

    mm_copy(out_data, ring + cl->read_frame * fb, (size_t)first_frames * fb);
    if (second_frames > 0U) {
        mm_copy(out_data + first_frames * fb, ring, (size_t)second_frames * fb);
    }

    cl->read_frame = (cl->read_frame + to_read) % cl->buffer_frames;
    cl->pending_frames -= to_read;
    *out_frames_read = to_read;
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientAdvanceDevice(uint32_t client_h, uint32_t frames) {
    ensure_init();
    uint32_t idx = 0;
    MMDevAudioClient *cl = resolve_client(client_h, &idx);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    if (!cl->started) {
        return AUDCLNT_E_OUT_OF_ORDER;
    }
    if (frames == 0U) {
        return S_OK;
    }

    MMDevEndpoint *ep = resolve_endpoint(cl->dev_handle);
    if (ep == NULL || ep->state != DEVICE_STATE_ACTIVE) {
        return AUDCLNT_E_DEVICE_INVALIDATED;
    }

    BOOL is_capture = (ep->flow == eCapture &&
                       (cl->stream_flags & AUDCLNT_STREAMFLAGS_LOOPBACK) == 0U);
    if (is_capture) {
        uint32_t free_frames = cl->buffer_frames - cl->pending_frames;
        uint32_t fill = frames <= free_frames ? frames : free_frames;
        if (frames > free_frames) {
            cl->overrun_count++;
            cl->discontinuity_count++;
        }
        uint32_t fb = cl->frame_bytes;
        uint32_t first_frames = cl->buffer_frames - cl->write_frame;
        if (first_frames > fill) {
            first_frames = fill;
        }
        uint32_t second_frames = fill - first_frames;
        BYTE *ring = g_ring_mem[idx];
        mm_zero(ring + cl->write_frame * fb, (size_t)first_frames * fb);
        if (second_frames > 0U) {
            mm_zero(ring, (size_t)second_frames * fb);
        }
        cl->write_frame = (cl->write_frame + fill) % cl->buffer_frames;
        cl->pending_frames += fill;
    } else {
        uint32_t drain = frames <= cl->pending_frames ? frames : cl->pending_frames;
        if (frames > cl->pending_frames) {
            cl->underrun_count++;
            cl->discontinuity_count++;
        }
        cl->read_frame = (cl->read_frame + drain) % cl->buffer_frames;
        cl->pending_frames -= drain;
    }

    cl->device_pos_frames += frames;
    cl->qpc_pos_hns += (uint64_t)MMDev_FramesToRefTime(frames, cl->fmt.Format.nSamplesPerSec);
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientGetPosition(uint32_t client_h,
                                                 uint64_t *out_pos_frames,
                                                 uint64_t *out_qpc_hns) {
    if (out_pos_frames == NULL && out_qpc_hns == NULL) {
        return E_POINTER;
    }
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (!cl->initialized) {
        return AUDCLNT_E_NOT_INITIALIZED;
    }
    if (out_pos_frames != NULL) {
        *out_pos_frames = cl->device_pos_frames;
    }
    if (out_qpc_hns != NULL) {
        *out_qpc_hns = cl->qpc_pos_hns;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MMDev_AudioClientGetStats(uint32_t client_h,
                                              uint32_t *out_started,
                                              uint32_t *out_pending,
                                              uint32_t *out_underruns,
                                              uint32_t *out_overruns) {
    ensure_init();
    MMDevAudioClient *cl = resolve_client(client_h, NULL);
    if (cl == NULL) {
        return E_INVALIDARG;
    }
    if (out_started != NULL) {
        *out_started = cl->started ? 1U : 0U;
    }
    if (out_pending != NULL) {
        *out_pending = cl->pending_frames;
    }
    if (out_underruns != NULL) {
        *out_underruns = cl->underrun_count;
    }
    if (out_overruns != NULL) {
        *out_overruns = cl->overrun_count;
    }
    return S_OK;
}
