/*
 * Modern Windows mfplat.dll (Media Foundation platform core) ported to
 * standalone C for wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows Media Foundation SDK contracts:
 *       mfapi.h      (MF_VERSION, MFSTARTUP_FULL, MFSTARTUP_LITE, MFStartup,
 *                     MFShutdown, MFLockPlatform, MFUnlockPlatform,
 *                     MFCreateAttributes, MFCreateMediaType,
 *                     MFCreateMemoryBuffer, MFCreateAlignedMemoryBuffer,
 *                     MFCreateSample, MFFrameRateToAverageTimePerFrame,
 *                     MFAverageTimePerFrameToFrameRate, MFCalculateImageSize,
 *                     MFGetStrideForBitmapInfoHeader, MFllMulDiv)
 *       mfobjects.h  (MF_ATTRIBUTE_TYPE, MF_ATTRIBUTES_MATCH_TYPE,
 *                     IMFAttributes, IMFMediaType, IMFMediaBuffer, IMFSample,
 *                     MF_MEDIATYPE_EQUAL_*)
 *       mferror.h    (MF_E_ATTRIBUTENOTFOUND, MF_E_INVALIDTYPE,
 *                     MF_E_INVALIDMEDIATYPE, MF_E_NOT_INITIALIZED,
 *                     MF_E_SHUTDOWN, MF_E_BUFFERTOOSMALL, MF_E_NO_SAMPLE_TIMESTAMP,
 *                     MF_E_NO_SAMPLE_DURATION, MF_E_INVALID_FORMAT,
 *                     MF_E_OUT_OF_RANGE, MF_E_NOT_AVAILABLE,
 *                     MF_E_INVALIDINDEX)
 *       winerror.h   (S_OK, S_FALSE, E_INVALIDARG, E_POINTER, E_OUTOFMEMORY,
 *                     E_FAIL, E_NOTIMPL, E_HANDLE, E_UNEXPECTED,
 *                     ERROR_INSUFFICIENT_BUFFER, ERROR_BUFFER_OVERFLOW,
 *                     HRESULT_FROM_WIN32)
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/media_codec_dlls/audio_media_foundation.rs
 *         (MF_VERSION, MFSTARTUP_*, MF_MT_*, MF_E_NOT_INITIALIZED,
 *          MF_E_ATTRIBUTENOTFOUND, MF_E_INVALIDMEDIATYPE)
 *       rust/crates/vibe-win/src/multimedia/mf_winmm.rs
 *         (MfGuid layout, MF_MT_*, MF_MEDIA_TYPE_*, MF_VIDEO_FORMAT_*,
 *          MF_AUDIO_FORMAT_*, MfAttributes value kinds)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / COM / Media Foundation types (wasm32 ILP32 ABI) ---- */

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
typedef double    DOUBLE;
typedef WCHAR       *LPWSTR;
typedef const WCHAR *LPCWSTR;
typedef BYTE        *LPBYTE;
typedef const BYTE  *LPCBYTE;

typedef struct {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} GUID;

_Static_assert(sizeof(GUID) == 16, "GUID must be 16 bytes");

#define TRUE  1
#define FALSE 0

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- HRESULT / Media Foundation status codes ---- */

#define S_OK                         ((HRESULT)0x00000000L)
#define S_FALSE                      ((HRESULT)0x00000001L)
#define E_NOTIMPL                    ((HRESULT)0x80004001L)
#define E_POINTER                    ((HRESULT)0x80004003L)
#define E_FAIL                       ((HRESULT)0x80004005L)
#define E_UNEXPECTED                 ((HRESULT)0x8000FFFFL)
#define E_HANDLE                     ((HRESULT)0x80070006L)
#define E_OUTOFMEMORY                ((HRESULT)0x8007000EL)
#define E_INVALIDARG                 ((HRESULT)0x80070057L)
#define ERROR_INSUFFICIENT_BUFFER    122L
#define ERROR_BUFFER_OVERFLOW        111L
#define HRESULT_FROM_WIN32(x)        ((HRESULT)((x) <= 0 ? (x) : (((x) & 0x0000FFFFL) | (7L << 16) | 0x80000000L)))

#define MF_E_INVALIDREQUEST          ((HRESULT)0xC00D36B2L)
#define MF_E_INVALIDMEDIATYPE        ((HRESULT)0xC00D36B4L)
#define MF_E_NOT_INITIALIZED         ((HRESULT)0xC00D36B6L)
#define MF_E_BUFFERTOOSMALL          ((HRESULT)0xC00D36BBL)
#define MF_E_NO_SAMPLE_TIMESTAMP     ((HRESULT)0xC00D36C8L)
#define MF_E_NO_SAMPLE_DURATION      ((HRESULT)0xC00D36C9L)
#define MF_E_INVALID_FORMAT          ((HRESULT)0xC00D36C0L)
#define MF_E_INVALIDINDEX            ((HRESULT)0xC00D36D6L)
#define MF_E_NOT_AVAILABLE           ((HRESULT)0xC00D36D7L)
#define MF_E_ATTRIBUTENOTFOUND       ((HRESULT)0xC00D36E6L)
#define MF_E_INVALIDTYPE             ((HRESULT)0xC00D36E7L)
#define MF_E_SHUTDOWN                ((HRESULT)0xC00D3E85L)
#define MF_E_OUT_OF_RANGE            ((HRESULT)0xC00D3E86L)
#define MF_E_BAD_STARTUP_VERSION     ((HRESULT)0xC00D36E3L)

/* ---- Media Foundation constants ---- */

#define MF_SDK_VERSION               0x0002U
#define MF_API_VERSION               0x0070U
#define MF_VERSION                   ((MF_SDK_VERSION << 16) | MF_API_VERSION) /* 0x00020070 */

#define MFSTARTUP_FULL               0x00000000U
#define MFSTARTUP_LITE               0x00000001U
#define MFSTARTUP_NOSOCKET           0x00000001U

#define MF_1_BYTE_ALIGNMENT          0x00000000U
#define MF_2_BYTE_ALIGNMENT          0x00000001U
#define MF_4_BYTE_ALIGNMENT          0x00000003U
#define MF_8_BYTE_ALIGNMENT          0x00000007U
#define MF_16_BYTE_ALIGNMENT         0x0000000FU
#define MF_32_BYTE_ALIGNMENT         0x0000001FU
#define MF_64_BYTE_ALIGNMENT         0x0000003FU
#define MF_128_BYTE_ALIGNMENT        0x0000007FU
#define MF_256_BYTE_ALIGNMENT        0x000000FFU
#define MF_512_BYTE_ALIGNMENT        0x000001FFU
#define MF_1024_BYTE_ALIGNMENT       0x000003FFU
#define MF_4096_BYTE_ALIGNMENT       0x00000FFFU

/* MF_ATTRIBUTE_TYPE (matches mfobjects.h VARENUM values) */
#define MF_ATTRIBUTE_UINT32          19U
#define MF_ATTRIBUTE_UINT64          21U
#define MF_ATTRIBUTE_DOUBLE          5U
#define MF_ATTRIBUTE_GUID            72U
#define MF_ATTRIBUTE_STRING          31U
#define MF_ATTRIBUTE_BLOB            4113U
#define MF_ATTRIBUTE_IUNKNOWN        13U

/* MF_ATTRIBUTES_MATCH_TYPE */
#define MF_ATTRIBUTES_MATCH_OUR_ITEMS    0U
#define MF_ATTRIBUTES_MATCH_THEIR_ITEMS  1U
#define MF_ATTRIBUTES_MATCH_ALL_ITEMS    2U
#define MF_ATTRIBUTES_MATCH_INTERSECTION 3U
#define MF_ATTRIBUTES_MATCH_SMALLER      4U

/* IMFMediaType::IsEqual output flags */
#define MF_MEDIATYPE_EQUAL_MAJOR_TYPES      0x00000001U
#define MF_MEDIATYPE_EQUAL_FORMAT_TYPES     0x00000002U
#define MF_MEDIATYPE_EQUAL_FORMAT_DATA      0x00000004U
#define MF_MEDIATYPE_EQUAL_FORMAT_USER_DATA 0x00000008U

#define MF_FOURCC(a, b, c, d) \
    ((DWORD)(BYTE)(a) | ((DWORD)(BYTE)(b) << 8) | ((DWORD)(BYTE)(c) << 16) | ((DWORD)(BYTE)(d) << 24))

#define MF_100NS_PER_SECOND          10000000LL
#define MF_100NS_PER_MILLISECOND     10000LL
#define MF_100NS_PER_MICROSECOND     10LL

/* ---- Freestanding memory helpers ---- */

static void mf_memset(void *dst, BYTE val, size_t n) {
    BYTE *p = (BYTE *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = val;
    }
}

static void mf_memcpy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    if (d == s || n == 0) {
        return;
    }
    if (d < s) {
        for (size_t i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (size_t i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
}

static int mf_memcmp(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    for (size_t i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (int)pa[i] - (int)pb[i];
        }
    }
    return 0;
}

static size_t mf_wcslen(const WCHAR *s) {
    size_t len = 0;
    while (s[len] != 0) {
        len++;
    }
    return len;
}

static int mf_wstr_eq_ascii(const WCHAR *w, const char *a) {
    size_t i = 0;
    while (w[i] != 0 && a[i] != '\0') {
        if (w[i] != (WCHAR)(BYTE)a[i]) {
            return 0;
        }
        i++;
    }
    return (w[i] == 0 && a[i] == '\0') ? 1 : 0;
}

static BOOL mf_guid_eq(const GUID *a, const GUID *b) {
    if (!a || !b) {
        return FALSE;
    }
    if (a->Data1 != b->Data1 || a->Data2 != b->Data2 || a->Data3 != b->Data3) {
        return FALSE;
    }
    return mf_memcmp(a->Data4, b->Data4, 8) == 0 ? TRUE : FALSE;
}

static uint64_t mf_gcd_u64(uint64_t a, uint64_t b) {
    while (b != 0) {
        uint64_t t = a % b;
        a = b;
        b = t;
    }
    return a == 0 ? 1 : a;
}

static BOOL mf_is_power_of_two(DWORD v) {
    return (v != 0) && ((v & (v - 1)) == 0);
}

/* ---- Linear-memory scratch allocator for JS callers ---- */

#define MF_SCRATCH_CAP 16384U
static BYTE   g_scratch[MF_SCRATCH_CAP] __attribute__((aligned(16)));
static UINT32 g_scratch_pos = 0;

WASM_EXPORT void *mf_alloc(UINT32 size) {
    if (size == 0) {
        size = 1;
    }
    UINT32 aligned = (size + 7U) & ~7U;
    if (g_scratch_pos + aligned > MF_SCRATCH_CAP) {
        return NULL;
    }
    void *ptr = &g_scratch[g_scratch_pos];
    mf_memset(ptr, 0, aligned);
    g_scratch_pos += aligned;
    return ptr;
}

WASM_EXPORT void mf_alloc_reset(void) {
    g_scratch_pos = 0;
}

WASM_EXPORT UINT32 mf_alloc_used(void) {
    return g_scratch_pos;
}

/* ---- Well-known Media Foundation GUID definitions ---- */

#define MF_BASE_TAIL { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 }

static const GUID kMF_MT_MAJOR_TYPE = {
    0x48EBA18E, 0xF8C9, 0x4687, { 0xBF, 0x11, 0x0A, 0x74, 0xC9, 0xF9, 0x6A, 0x8F }
};
static const GUID kMF_MT_SUBTYPE = {
    0xF7E34C9A, 0x42E8, 0x4714, { 0xB7, 0x4B, 0xCB, 0x29, 0xD7, 0x2C, 0x35, 0xE5 }
};
static const GUID kMF_MT_ALL_SAMPLES_INDEPENDENT = {
    0xC9173739, 0x5E56, 0x461C, { 0xB7, 0x13, 0x46, 0xFB, 0x99, 0x5C, 0xB9, 0x5F }
};
static const GUID kMF_MT_FIXED_SIZE_SAMPLES = {
    0xB8EBEFAF, 0xB718, 0x4E04, { 0xB0, 0xA9, 0x11, 0x67, 0x75, 0xE3, 0x32, 0x1B }
};
static const GUID kMF_MT_SAMPLE_SIZE = {
    0xDAD3AB78, 0x1990, 0x408B, { 0xBC, 0xE2, 0xEB, 0xA6, 0x73, 0xDA, 0xCC, 0x10 }
};
static const GUID kMF_MT_AVG_BITRATE = {
    0x20332624, 0xFB0D, 0x4D9E, { 0xBD, 0x0D, 0xCB, 0xF6, 0x78, 0x6C, 0x10, 0x2E }
};
static const GUID kMF_MT_FRAME_SIZE = {
    0x1652C33D, 0xD6B2, 0x4012, { 0xB8, 0x34, 0x72, 0x03, 0x08, 0x49, 0xA3, 0x7D }
};
static const GUID kMF_MT_FRAME_RATE = {
    0xC459A2E8, 0x3D2C, 0x4E44, { 0xB1, 0x32, 0xFE, 0xE5, 0x15, 0x6C, 0x7B, 0xB0 }
};
static const GUID kMF_MT_PIXEL_ASPECT_RATIO = {
    0xC6376A1E, 0x8D0A, 0x4027, { 0xBE, 0x45, 0x6D, 0x9A, 0x0A, 0xD3, 0x9B, 0xB6 }
};
static const GUID kMF_MT_INTERLACE_MODE = {
    0xE2724BB8, 0xE676, 0x4806, { 0xB4, 0xB2, 0xA8, 0xD6, 0xEF, 0xB4, 0x4C, 0xCD }
};
static const GUID kMF_MT_DEFAULT_STRIDE = {
    0x644B4E48, 0x1E02, 0x4516, { 0xB0, 0xEB, 0xC0, 0x1C, 0xA9, 0xD4, 0x9A, 0xC6 }
};
static const GUID kMF_MT_AUDIO_NUM_CHANNELS = {
    0x37E48BF5, 0x645E, 0x4C5B, { 0x89, 0xDE, 0xAD, 0xA9, 0xE2, 0x9B, 0x69, 0x6A }
};
static const GUID kMF_MT_AUDIO_SAMPLES_PER_SECOND = {
    0x5FAEEAE7, 0x0290, 0x4C31, { 0x9E, 0x8A, 0xC5, 0x34, 0xF6, 0x8D, 0x9D, 0xBA }
};
static const GUID kMF_MT_AUDIO_BITS_PER_SAMPLE = {
    0xF2DEB57F, 0x40FA, 0x4764, { 0xAA, 0x33, 0xED, 0x4F, 0x2D, 0x1F, 0xF6, 0x69 }
};
static const GUID kMF_MT_AUDIO_AVG_BYTES_PER_SECOND = {
    0x1AAB75C8, 0xCFEF, 0x451C, { 0xAB, 0x95, 0xAC, 0x03, 0x4B, 0x8E, 0x17, 0x31 }
};
static const GUID kMF_MT_AUDIO_BLOCK_ALIGNMENT = {
    0x322DE230, 0x9EEB, 0x43BD, { 0xAB, 0x7A, 0xFF, 0x41, 0x22, 0x51, 0x54, 0x1D }
};

/* Major types */
static const GUID kMFMediaType_Video     = { 0x73646976, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFMediaType_Audio     = { 0x73647561, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFMediaType_Binary    = { 0x72178C25, 0xE45B, 0x11D5, { 0xBC, 0x2A, 0x00, 0xB0, 0xD0, 0xF3, 0xF4, 0xAB } };
static const GUID kMFMediaType_Protected = { 0x7B4B6FE6, 0x9D04, 0x4494, { 0xBE, 0x14, 0x7E, 0x0B, 0xD0, 0x76, 0xC8, 0xE4 } };
static const GUID kMFMediaType_SAMI      = { 0xE69669A0, 0x3DCD, 0x40CB, { 0x9E, 0x2E, 0x37, 0x08, 0x38, 0x7C, 0x06, 0x16 } };
static const GUID kMFMediaType_Script    = { 0x72178C22, 0xE45B, 0x11D5, { 0xBC, 0x2A, 0x00, 0xB0, 0xD0, 0xF3, 0xF4, 0xAB } };
static const GUID kMFMediaType_Image     = { 0x72178C23, 0xE45B, 0x11D5, { 0xBC, 0x2A, 0x00, 0xB0, 0xD0, 0xF3, 0xF4, 0xAB } };
static const GUID kMFMediaType_HTML      = { 0x72178C24, 0xE45B, 0x11D5, { 0xBC, 0x2A, 0x00, 0xB0, 0xD0, 0xF3, 0xF4, 0xAB } };

/* Video subtypes */
static const GUID kMFVideoFormat_RGB32   = { 0x00000016, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_ARGB32  = { 0x00000015, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_RGB24   = { 0x00000014, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_RGB565  = { 0x00000017, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_NV12    = { MF_FOURCC('N', 'V', '1', '2'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_YUY2    = { MF_FOURCC('Y', 'U', 'Y', '2'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_I420    = { MF_FOURCC('I', '4', '2', '0'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_IYUV    = { MF_FOURCC('I', 'Y', 'U', 'V'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_YV12    = { MF_FOURCC('Y', 'V', '1', '2'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_H264    = { MF_FOURCC('H', '2', '6', '4'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_HEVC    = { MF_FOURCC('H', 'E', 'V', 'C'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_MJPG    = { MF_FOURCC('M', 'J', 'P', 'G'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_VP80    = { MF_FOURCC('V', 'P', '8', '0'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_VP90    = { MF_FOURCC('V', 'P', '9', '0'), 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFVideoFormat_AV01    = { MF_FOURCC('A', 'V', '0', '1'), 0x0000, 0x0010, MF_BASE_TAIL };

/* Audio subtypes */
static const GUID kMFAudioFormat_PCM     = { 0x00000001, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFAudioFormat_Float   = { 0x00000003, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFAudioFormat_MP3     = { 0x00000055, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFAudioFormat_AAC     = { 0x00001610, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFAudioFormat_AC3     = { 0x00002000, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFAudioFormat_Opus    = { 0x0000704F, 0x0000, 0x0010, MF_BASE_TAIL };
static const GUID kMFAudioFormat_FLAC    = { 0x0000F1AC, 0x0000, 0x0010, MF_BASE_TAIL };

typedef struct {
    const char *name;
    const GUID *guid;
    BOOL        is_compressed;
} MFGuidEntry;

static const MFGuidEntry kKnownGuids[] = {
    { "MF_MT_MAJOR_TYPE",                &kMF_MT_MAJOR_TYPE,                FALSE },
    { "MF_MT_SUBTYPE",                   &kMF_MT_SUBTYPE,                   FALSE },
    { "MF_MT_ALL_SAMPLES_INDEPENDENT",   &kMF_MT_ALL_SAMPLES_INDEPENDENT,   FALSE },
    { "MF_MT_FIXED_SIZE_SAMPLES",        &kMF_MT_FIXED_SIZE_SAMPLES,        FALSE },
    { "MF_MT_SAMPLE_SIZE",               &kMF_MT_SAMPLE_SIZE,               FALSE },
    { "MF_MT_AVG_BITRATE",               &kMF_MT_AVG_BITRATE,               FALSE },
    { "MF_MT_FRAME_SIZE",                &kMF_MT_FRAME_SIZE,                FALSE },
    { "MF_MT_FRAME_RATE",                &kMF_MT_FRAME_RATE,                FALSE },
    { "MF_MT_PIXEL_ASPECT_RATIO",        &kMF_MT_PIXEL_ASPECT_RATIO,        FALSE },
    { "MF_MT_INTERLACE_MODE",            &kMF_MT_INTERLACE_MODE,            FALSE },
    { "MF_MT_DEFAULT_STRIDE",            &kMF_MT_DEFAULT_STRIDE,            FALSE },
    { "MF_MT_AUDIO_NUM_CHANNELS",        &kMF_MT_AUDIO_NUM_CHANNELS,        FALSE },
    { "MF_MT_AUDIO_SAMPLES_PER_SECOND",  &kMF_MT_AUDIO_SAMPLES_PER_SECOND,  FALSE },
    { "MF_MT_AUDIO_BITS_PER_SAMPLE",     &kMF_MT_AUDIO_BITS_PER_SAMPLE,     FALSE },
    { "MF_MT_AUDIO_AVG_BYTES_PER_SECOND",&kMF_MT_AUDIO_AVG_BYTES_PER_SECOND,FALSE },
    { "MF_MT_AUDIO_BLOCK_ALIGNMENT",     &kMF_MT_AUDIO_BLOCK_ALIGNMENT,     FALSE },
    { "MFMediaType_Video",               &kMFMediaType_Video,               FALSE },
    { "MFMediaType_Audio",               &kMFMediaType_Audio,               FALSE },
    { "MFMediaType_Binary",              &kMFMediaType_Binary,              FALSE },
    { "MFMediaType_Protected",           &kMFMediaType_Protected,           FALSE },
    { "MFMediaType_SAMI",                &kMFMediaType_SAMI,                FALSE },
    { "MFMediaType_Script",              &kMFMediaType_Script,              FALSE },
    { "MFMediaType_Image",               &kMFMediaType_Image,               FALSE },
    { "MFMediaType_HTML",                &kMFMediaType_HTML,                FALSE },
    { "MFVideoFormat_RGB32",             &kMFVideoFormat_RGB32,             FALSE },
    { "MFVideoFormat_ARGB32",            &kMFVideoFormat_ARGB32,            FALSE },
    { "MFVideoFormat_RGB24",             &kMFVideoFormat_RGB24,             FALSE },
    { "MFVideoFormat_RGB565",            &kMFVideoFormat_RGB565,            FALSE },
    { "MFVideoFormat_NV12",              &kMFVideoFormat_NV12,              FALSE },
    { "MFVideoFormat_YUY2",              &kMFVideoFormat_YUY2,              FALSE },
    { "MFVideoFormat_I420",              &kMFVideoFormat_I420,              FALSE },
    { "MFVideoFormat_IYUV",              &kMFVideoFormat_IYUV,              FALSE },
    { "MFVideoFormat_YV12",              &kMFVideoFormat_YV12,              FALSE },
    { "MFVideoFormat_H264",              &kMFVideoFormat_H264,              TRUE  },
    { "MFVideoFormat_HEVC",              &kMFVideoFormat_HEVC,              TRUE  },
    { "MFVideoFormat_MJPG",              &kMFVideoFormat_MJPG,              TRUE  },
    { "MFVideoFormat_VP80",              &kMFVideoFormat_VP80,              TRUE  },
    { "MFVideoFormat_VP90",              &kMFVideoFormat_VP90,              TRUE  },
    { "MFVideoFormat_AV01",              &kMFVideoFormat_AV01,              TRUE  },
    { "MFAudioFormat_PCM",               &kMFAudioFormat_PCM,               FALSE },
    { "MFAudioFormat_Float",             &kMFAudioFormat_Float,             FALSE },
    { "MFAudioFormat_MP3",               &kMFAudioFormat_MP3,               TRUE  },
    { "MFAudioFormat_AAC",               &kMFAudioFormat_AAC,               TRUE  },
    { "MFAudioFormat_AC3",               &kMFAudioFormat_AC3,               TRUE  },
    { "MFAudioFormat_Opus",              &kMFAudioFormat_Opus,              TRUE  },
    { "MFAudioFormat_FLAC",              &kMFAudioFormat_FLAC,              TRUE  }
};

#define MF_KNOWN_GUID_COUNT (sizeof(kKnownGuids) / sizeof(kKnownGuids[0]))

static const BYTE kBaseMediaTail[8] = MF_BASE_TAIL;

/* ---- Platform startup / shutdown / lock state ---- */

static UINT32 g_mf_startup_count = 0;
static UINT32 g_mf_startup_flags = 0;
static UINT32 g_mf_lock_count = 0;

WASM_EXPORT UINT32 MFGetVersion(void) {
    return MF_VERSION;
}

WASM_EXPORT HRESULT MFStartup(ULONG Version, DWORD dwFlags) {
    ULONG major = Version >> 16;
    ULONG minor = Version & 0xFFFFU;
    if (major == 0 || major > MF_SDK_VERSION) {
        return MF_E_BAD_STARTUP_VERSION;
    }
    if (major == MF_SDK_VERSION && minor > MF_API_VERSION) {
        return MF_E_BAD_STARTUP_VERSION;
    }
    if (dwFlags != MFSTARTUP_FULL && dwFlags != MFSTARTUP_LITE) {
        return E_INVALIDARG;
    }
    if (g_mf_startup_count == 0xFFFFFFFFU) {
        return E_FAIL;
    }
    if (g_mf_startup_count == 0) {
        g_mf_startup_flags = dwFlags;
    }
    g_mf_startup_count++;
    return S_OK;
}

WASM_EXPORT HRESULT MFShutdown(void) {
    if (g_mf_startup_count == 0) {
        return MF_E_SHUTDOWN;
    }
    g_mf_startup_count--;
    if (g_mf_startup_count == 0) {
        g_mf_startup_flags = 0;
    }
    return S_OK;
}

WASM_EXPORT UINT32 MFGetStartupCount(void) {
    return g_mf_startup_count;
}

WASM_EXPORT DWORD MFGetStartupFlags(void) {
    return g_mf_startup_flags;
}

WASM_EXPORT HRESULT MFLockPlatform(void) {
    if (g_mf_startup_count == 0) {
        return MF_E_NOT_INITIALIZED;
    }
    if (g_mf_lock_count == 0xFFFFFFFFU) {
        return E_FAIL;
    }
    g_mf_lock_count++;
    return S_OK;
}

WASM_EXPORT HRESULT MFUnlockPlatform(void) {
    if (g_mf_lock_count == 0) {
        return E_UNEXPECTED;
    }
    g_mf_lock_count--;
    return S_OK;
}

WASM_EXPORT UINT32 MFGetPlatformLockCount(void) {
    return g_mf_lock_count;
}

/* ---- GUID Registry exports ---- */

WASM_EXPORT UINT32 MFGetKnownGuidCount(void) {
    return (UINT32)MF_KNOWN_GUID_COUNT;
}

WASM_EXPORT HRESULT MFGetKnownGuidByIndex(UINT32 index, GUID *pGuid) {
    if (!pGuid) {
        return E_POINTER;
    }
    if (index >= MF_KNOWN_GUID_COUNT) {
        return MF_E_INVALIDINDEX;
    }
    *pGuid = *kKnownGuids[index].guid;
    return S_OK;
}

WASM_EXPORT HRESULT MFGetKnownGuidByNameW(LPCWSTR pName, GUID *pGuid) {
    if (!pName || !pGuid) {
        return E_POINTER;
    }
    for (UINT32 i = 0; i < MF_KNOWN_GUID_COUNT; i++) {
        if (mf_wstr_eq_ascii(pName, kKnownGuids[i].name)) {
            *pGuid = *kKnownGuids[i].guid;
            return S_OK;
        }
    }
    return MF_E_ATTRIBUTENOTFOUND;
}

WASM_EXPORT BOOL MFIsEqualGUID(const GUID *a, const GUID *b) {
    return mf_guid_eq(a, b);
}

WASM_EXPORT HRESULT MFGuidFromFourCC(DWORD fourcc, GUID *pGuid) {
    if (!pGuid) {
        return E_POINTER;
    }
    pGuid->Data1 = fourcc;
    pGuid->Data2 = 0x0000;
    pGuid->Data3 = 0x0010;
    mf_memcpy(pGuid->Data4, kBaseMediaTail, 8);
    return S_OK;
}

WASM_EXPORT HRESULT MFGetFourCCFromGuid(const GUID *pGuid, DWORD *pFourCC) {
    if (!pGuid || !pFourCC) {
        return E_POINTER;
    }
    if (pGuid->Data2 != 0x0000 || pGuid->Data3 != 0x0010 ||
        mf_memcmp(pGuid->Data4, kBaseMediaTail, 8) != 0) {
        return MF_E_INVALID_FORMAT;
    }
    *pFourCC = pGuid->Data1;
    return S_OK;
}

/* ---- IMFAttributes static store pool ---- */

#define MF_MAX_STORES       64U
#define MF_MAX_STORE_ITEMS  32U
#define MF_STRING_POOL_CAP  32768U /* WCHAR count (64 KiB) */
#define MF_BLOB_POOL_CAP    65536U /* bytes (64 KiB) */

typedef struct {
    BOOL   in_use;
    GUID   key;
    UINT32 type;
    union {
        UINT32 u32;
        UINT64 u64;
        DOUBLE dbl;
        GUID   guid;
        struct {
            UINT32 offset;
            UINT32 length; /* WCHAR count excluding terminator */
        } str;
        struct {
            UINT32 offset;
            UINT32 size;
        } blob;
    } val;
} MFAttribItem;

typedef struct {
    BOOL         in_use;
    BOOL         is_media_type;
    UINT32       refcount;
    UINT32       lock_count;
    UINT32       item_count;
    MFAttribItem items[MF_MAX_STORE_ITEMS];
} MFAttribStore;

static MFAttribStore g_stores[MF_MAX_STORES];
static WCHAR         g_str_pool[MF_STRING_POOL_CAP];
static UINT32        g_str_pool_used = 0;
static BYTE          g_blob_pool[MF_BLOB_POOL_CAP];
static UINT32        g_blob_pool_used = 0;

static MFAttribStore *mf_get_store(UINT32 handle) {
    if (handle == 0 || handle > MF_MAX_STORES) {
        return NULL;
    }
    MFAttribStore *s = &g_stores[handle - 1];
    return s->in_use ? s : NULL;
}

static void mf_maybe_compact_pools(void) {
    for (UINT32 i = 0; i < MF_MAX_STORES; i++) {
        if (g_stores[i].in_use) {
            return;
        }
    }
    g_str_pool_used = 0;
    g_blob_pool_used = 0;
}

static HRESULT mf_store_alloc_slot(BOOL is_media_type, UINT32 *pHandle) {
    if (!pHandle) {
        return E_POINTER;
    }
    for (UINT32 i = 0; i < MF_MAX_STORES; i++) {
        if (!g_stores[i].in_use) {
            mf_memset(&g_stores[i], 0, sizeof(MFAttribStore));
            g_stores[i].in_use = TRUE;
            g_stores[i].is_media_type = is_media_type;
            g_stores[i].refcount = 1;
            *pHandle = i + 1;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

static MFAttribItem *mf_find_item(MFAttribStore *s, const GUID *key) {
    for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
        if (s->items[i].in_use && mf_guid_eq(&s->items[i].key, key)) {
            return &s->items[i];
        }
    }
    return NULL;
}

static MFAttribItem *mf_find_or_alloc_item(MFAttribStore *s, const GUID *key) {
    MFAttribItem *existing = mf_find_item(s, key);
    if (existing) {
        return existing;
    }
    for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
        if (!s->items[i].in_use) {
            mf_memset(&s->items[i], 0, sizeof(MFAttribItem));
            s->items[i].in_use = TRUE;
            s->items[i].key = *key;
            s->item_count++;
            return &s->items[i];
        }
    }
    return NULL;
}

static BOOL mf_items_equal(const MFAttribItem *a, const MFAttribItem *b) {
    if (a->type != b->type) {
        return FALSE;
    }
    switch (a->type) {
    case MF_ATTRIBUTE_UINT32:
        return a->val.u32 == b->val.u32 ? TRUE : FALSE;
    case MF_ATTRIBUTE_UINT64:
        return a->val.u64 == b->val.u64 ? TRUE : FALSE;
    case MF_ATTRIBUTE_DOUBLE:
        return mf_memcmp(&a->val.dbl, &b->val.dbl, sizeof(DOUBLE)) == 0 ? TRUE : FALSE;
    case MF_ATTRIBUTE_GUID:
        return mf_guid_eq(&a->val.guid, &b->val.guid);
    case MF_ATTRIBUTE_STRING:
        if (a->val.str.length != b->val.str.length) {
            return FALSE;
        }
        return mf_memcmp(&g_str_pool[a->val.str.offset],
                         &g_str_pool[b->val.str.offset],
                         a->val.str.length * sizeof(WCHAR)) == 0 ? TRUE : FALSE;
    case MF_ATTRIBUTE_BLOB:
        if (a->val.blob.size != b->val.blob.size) {
            return FALSE;
        }
        if (a->val.blob.size == 0) {
            return TRUE;
        }
        return mf_memcmp(&g_blob_pool[a->val.blob.offset],
                         &g_blob_pool[b->val.blob.offset],
                         a->val.blob.size) == 0 ? TRUE : FALSE;
    default:
        return FALSE;
    }
}

WASM_EXPORT HRESULT MFCreateAttributes(UINT32 *ppMFAttributes, UINT32 cInitialSize) {
    (void)cInitialSize;
    if (!ppMFAttributes) {
        return E_POINTER;
    }
    return mf_store_alloc_slot(FALSE, ppMFAttributes);
}

WASM_EXPORT ULONG MFAttributes_AddRef(UINT32 hStore) {
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return 0;
    }
    return ++s->refcount;
}

WASM_EXPORT ULONG MFAttributes_Release(UINT32 hStore) {
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return 0;
    }
    if (s->refcount > 0) {
        s->refcount--;
    }
    ULONG remaining = s->refcount;
    if (remaining == 0) {
        mf_memset(s, 0, sizeof(MFAttribStore));
        mf_maybe_compact_pools();
    }
    return remaining;
}

WASM_EXPORT HRESULT MFAttributes_LockStore(UINT32 hStore) {
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    s->lock_count++;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_UnlockStore(UINT32 hStore) {
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    if (s->lock_count == 0) {
        return E_UNEXPECTED;
    }
    s->lock_count--;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetCount(UINT32 hStore, UINT32 *pcItems) {
    if (!pcItems) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    *pcItems = s->item_count;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetItemType(UINT32 hStore, const GUID *guidKey, UINT32 *pType) {
    if (!guidKey || !pType) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    *pType = item->type;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetItemByIndex(UINT32 hStore, UINT32 unIndex, GUID *pguidKey, UINT32 *pType) {
    if (!pguidKey || !pType) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    UINT32 seen = 0;
    for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
        if (s->items[i].in_use) {
            if (seen == unIndex) {
                *pguidKey = s->items[i].key;
                *pType = s->items[i].type;
                return S_OK;
            }
            seen++;
        }
    }
    return E_INVALIDARG;
}

WASM_EXPORT HRESULT MFAttributes_DeleteItem(UINT32 hStore, const GUID *guidKey) {
    if (!guidKey) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (item) {
        mf_memset(item, 0, sizeof(MFAttribItem));
        if (s->item_count > 0) {
            s->item_count--;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_DeleteAllItems(UINT32 hStore) {
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    mf_memset(s->items, 0, sizeof(s->items));
    s->item_count = 0;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_SetUINT32(UINT32 hStore, const GUID *guidKey, UINT32 unValue) {
    if (!guidKey) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_or_alloc_item(s, guidKey);
    if (!item) {
        return E_OUTOFMEMORY;
    }
    item->type = MF_ATTRIBUTE_UINT32;
    item->val.u32 = unValue;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetUINT32(UINT32 hStore, const GUID *guidKey, UINT32 *punValue) {
    if (!guidKey || !punValue) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    if (item->type != MF_ATTRIBUTE_UINT32) {
        return MF_E_INVALIDTYPE;
    }
    *punValue = item->val.u32;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_SetUINT64(UINT32 hStore, const GUID *guidKey, UINT64 unValue) {
    if (!guidKey) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_or_alloc_item(s, guidKey);
    if (!item) {
        return E_OUTOFMEMORY;
    }
    item->type = MF_ATTRIBUTE_UINT64;
    item->val.u64 = unValue;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetUINT64(UINT32 hStore, const GUID *guidKey, UINT64 *punValue) {
    if (!guidKey || !punValue) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    if (item->type != MF_ATTRIBUTE_UINT64) {
        return MF_E_INVALIDTYPE;
    }
    *punValue = item->val.u64;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_SetDouble(UINT32 hStore, const GUID *guidKey, DOUBLE fValue) {
    if (!guidKey) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_or_alloc_item(s, guidKey);
    if (!item) {
        return E_OUTOFMEMORY;
    }
    item->type = MF_ATTRIBUTE_DOUBLE;
    item->val.dbl = fValue;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetDouble(UINT32 hStore, const GUID *guidKey, DOUBLE *pfValue) {
    if (!guidKey || !pfValue) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    if (item->type != MF_ATTRIBUTE_DOUBLE) {
        return MF_E_INVALIDTYPE;
    }
    *pfValue = item->val.dbl;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_SetGUID(UINT32 hStore, const GUID *guidKey, const GUID *guidValue) {
    if (!guidKey || !guidValue) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_or_alloc_item(s, guidKey);
    if (!item) {
        return E_OUTOFMEMORY;
    }
    item->type = MF_ATTRIBUTE_GUID;
    item->val.guid = *guidValue;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetGUID(UINT32 hStore, const GUID *guidKey, GUID *pguidValue) {
    if (!guidKey || !pguidValue) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    if (item->type != MF_ATTRIBUTE_GUID) {
        return MF_E_INVALIDTYPE;
    }
    *pguidValue = item->val.guid;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_SetString(UINT32 hStore, const GUID *guidKey, LPCWSTR wszValue) {
    if (!guidKey || !wszValue) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    size_t len = mf_wcslen(wszValue);
    if (len + 1 > MF_STRING_POOL_CAP - g_str_pool_used) {
        return E_OUTOFMEMORY;
    }
    MFAttribItem *item = mf_find_or_alloc_item(s, guidKey);
    if (!item) {
        return E_OUTOFMEMORY;
    }
    UINT32 off = g_str_pool_used;
    mf_memcpy(&g_str_pool[off], wszValue, len * sizeof(WCHAR));
    g_str_pool[off + len] = 0;
    g_str_pool_used += (UINT32)(len + 1);
    item->type = MF_ATTRIBUTE_STRING;
    item->val.str.offset = off;
    item->val.str.length = (UINT32)len;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetStringLength(UINT32 hStore, const GUID *guidKey, UINT32 *pcchLength) {
    if (!guidKey || !pcchLength) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    if (item->type != MF_ATTRIBUTE_STRING) {
        return MF_E_INVALIDTYPE;
    }
    *pcchLength = item->val.str.length;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetString(UINT32 hStore, const GUID *guidKey, LPWSTR pwszValue,
                                           UINT32 cchBufSize, UINT32 *pcchLength) {
    if (!guidKey || !pwszValue) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    if (item->type != MF_ATTRIBUTE_STRING) {
        return MF_E_INVALIDTYPE;
    }
    UINT32 len = item->val.str.length;
    if (pcchLength) {
        *pcchLength = len;
    }
    if (cchBufSize <= len) {
        return HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER);
    }
    mf_memcpy(pwszValue, &g_str_pool[item->val.str.offset], (len + 1) * sizeof(WCHAR));
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_SetBlob(UINT32 hStore, const GUID *guidKey,
                                       const BYTE *pBuf, UINT32 cbBufSize) {
    if (!guidKey || (cbBufSize > 0 && !pBuf)) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    if (cbBufSize > MF_BLOB_POOL_CAP - g_blob_pool_used) {
        return E_OUTOFMEMORY;
    }
    MFAttribItem *item = mf_find_or_alloc_item(s, guidKey);
    if (!item) {
        return E_OUTOFMEMORY;
    }
    UINT32 off = g_blob_pool_used;
    if (cbBufSize > 0) {
        mf_memcpy(&g_blob_pool[off], pBuf, cbBufSize);
        g_blob_pool_used += cbBufSize;
    }
    item->type = MF_ATTRIBUTE_BLOB;
    item->val.blob.offset = off;
    item->val.blob.size = cbBufSize;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetBlobSize(UINT32 hStore, const GUID *guidKey, UINT32 *pcbBlobSize) {
    if (!guidKey || !pcbBlobSize) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    if (item->type != MF_ATTRIBUTE_BLOB) {
        return MF_E_INVALIDTYPE;
    }
    *pcbBlobSize = item->val.blob.size;
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_GetBlob(UINT32 hStore, const GUID *guidKey,
                                       BYTE *pBuf, UINT32 cbBufSize, UINT32 *pcbBlobSize) {
    if (!guidKey || !pBuf) {
        return E_POINTER;
    }
    MFAttribStore *s = mf_get_store(hStore);
    if (!s) {
        return E_HANDLE;
    }
    MFAttribItem *item = mf_find_item(s, guidKey);
    if (!item) {
        return MF_E_ATTRIBUTENOTFOUND;
    }
    if (item->type != MF_ATTRIBUTE_BLOB) {
        return MF_E_INVALIDTYPE;
    }
    UINT32 sz = item->val.blob.size;
    if (pcbBlobSize) {
        *pcbBlobSize = sz;
    }
    if (cbBufSize < sz) {
        return HRESULT_FROM_WIN32(ERROR_INSUFFICIENT_BUFFER);
    }
    if (sz > 0) {
        mf_memcpy(pBuf, &g_blob_pool[item->val.blob.offset], sz);
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_CopyAllItems(UINT32 hSrc, UINT32 hDest) {
    MFAttribStore *src = mf_get_store(hSrc);
    MFAttribStore *dst = mf_get_store(hDest);
    if (!src || !dst) {
        return E_HANDLE;
    }
    if (src == dst) {
        return S_OK;
    }
    mf_memset(dst->items, 0, sizeof(dst->items));
    dst->item_count = 0;
    for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
        if (src->items[i].in_use) {
            dst->items[i] = src->items[i];
            dst->item_count++;
        }
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_CompareItem(UINT32 hStore, const GUID *guidKey,
                                           UINT32 hOther, BOOL *pbResult) {
    if (!guidKey || !pbResult) {
        return E_POINTER;
    }
    MFAttribStore *a = mf_get_store(hStore);
    MFAttribStore *b = mf_get_store(hOther);
    if (!a || !b) {
        return E_HANDLE;
    }
    MFAttribItem *ia = mf_find_item(a, guidKey);
    MFAttribItem *ib = mf_find_item(b, guidKey);
    if (!ia || !ib) {
        *pbResult = FALSE;
        return S_OK;
    }
    *pbResult = mf_items_equal(ia, ib);
    return S_OK;
}

WASM_EXPORT HRESULT MFAttributes_Compare(UINT32 hStore, UINT32 hTheirs,
                                       UINT32 MatchType, BOOL *pbResult) {
    if (!pbResult) {
        return E_POINTER;
    }
    MFAttribStore *ours = mf_get_store(hStore);
    MFAttribStore *theirs = mf_get_store(hTheirs);
    if (!ours || !theirs) {
        return E_HANDLE;
    }
    BOOL match = TRUE;
    switch (MatchType) {
    case MF_ATTRIBUTES_MATCH_OUR_ITEMS:
        for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
            if (!ours->items[i].in_use) continue;
            MFAttribItem *other = mf_find_item(theirs, &ours->items[i].key);
            if (!other || !mf_items_equal(&ours->items[i], other)) {
                match = FALSE;
                break;
            }
        }
        break;
    case MF_ATTRIBUTES_MATCH_THEIR_ITEMS:
        for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
            if (!theirs->items[i].in_use) continue;
            MFAttribItem *other = mf_find_item(ours, &theirs->items[i].key);
            if (!other || !mf_items_equal(&theirs->items[i], other)) {
                match = FALSE;
                break;
            }
        }
        break;
    case MF_ATTRIBUTES_MATCH_ALL_ITEMS:
        if (ours->item_count != theirs->item_count) {
            match = FALSE;
            break;
        }
        for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
            if (!ours->items[i].in_use) continue;
            MFAttribItem *other = mf_find_item(theirs, &ours->items[i].key);
            if (!other || !mf_items_equal(&ours->items[i], other)) {
                match = FALSE;
                break;
            }
        }
        break;
    case MF_ATTRIBUTES_MATCH_INTERSECTION:
        for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
            if (!ours->items[i].in_use) continue;
            MFAttribItem *other = mf_find_item(theirs, &ours->items[i].key);
            if (other && !mf_items_equal(&ours->items[i], other)) {
                match = FALSE;
                break;
            }
        }
        break;
    case MF_ATTRIBUTES_MATCH_SMALLER: {
        MFAttribStore *small = (ours->item_count <= theirs->item_count) ? ours : theirs;
        MFAttribStore *large = (ours->item_count <= theirs->item_count) ? theirs : ours;
        for (UINT32 i = 0; i < MF_MAX_STORE_ITEMS; i++) {
            if (!small->items[i].in_use) continue;
            MFAttribItem *other = mf_find_item(large, &small->items[i].key);
            if (!other || !mf_items_equal(&small->items[i], other)) {
                match = FALSE;
                break;
            }
        }
        break;
    }
    default:
        return E_INVALIDARG;
    }
    *pbResult = match;
    return S_OK;
}

/* ---- IMFMediaType API ---- */

WASM_EXPORT HRESULT MFCreateMediaType(UINT32 *ppMFType) {
    if (!ppMFType) {
        return E_POINTER;
    }
    return mf_store_alloc_slot(TRUE, ppMFType);
}

WASM_EXPORT ULONG MFMediaType_Release(UINT32 hType) {
    return MFAttributes_Release(hType);
}

WASM_EXPORT HRESULT MFMediaType_GetMajorType(UINT32 hType, GUID *pguidMajorType) {
    return MFAttributes_GetGUID(hType, &kMF_MT_MAJOR_TYPE, pguidMajorType);
}

WASM_EXPORT HRESULT MFMediaType_SetMajorType(UINT32 hType, const GUID *guidMajorType) {
    return MFAttributes_SetGUID(hType, &kMF_MT_MAJOR_TYPE, guidMajorType);
}

WASM_EXPORT HRESULT MFMediaType_GetSubtype(UINT32 hType, GUID *pguidSubtype) {
    return MFAttributes_GetGUID(hType, &kMF_MT_SUBTYPE, pguidSubtype);
}

WASM_EXPORT HRESULT MFMediaType_SetSubtype(UINT32 hType, const GUID *guidSubtype) {
    return MFAttributes_SetGUID(hType, &kMF_MT_SUBTYPE, guidSubtype);
}

WASM_EXPORT HRESULT MFMediaType_IsCompressedFormat(UINT32 hType, BOOL *pfCompressed) {
    if (!pfCompressed) {
        return E_POINTER;
    }
    GUID subtype;
    HRESULT hr = MFAttributes_GetGUID(hType, &kMF_MT_SUBTYPE, &subtype);
    if (hr != S_OK) {
        *pfCompressed = FALSE;
        return hr;
    }
    for (UINT32 i = 0; i < MF_KNOWN_GUID_COUNT; i++) {
        if (mf_guid_eq(&subtype, kKnownGuids[i].guid)) {
            *pfCompressed = kKnownGuids[i].is_compressed;
            return S_OK;
        }
    }
    *pfCompressed = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT MFMediaType_SetFrameSize(UINT32 hType, UINT32 width, UINT32 height) {
    UINT64 packed = ((UINT64)width << 32) | (UINT64)height;
    return MFAttributes_SetUINT64(hType, &kMF_MT_FRAME_SIZE, packed);
}

WASM_EXPORT HRESULT MFMediaType_GetFrameSize(UINT32 hType, UINT32 *pWidth, UINT32 *pHeight) {
    if (!pWidth || !pHeight) {
        return E_POINTER;
    }
    UINT64 packed = 0;
    HRESULT hr = MFAttributes_GetUINT64(hType, &kMF_MT_FRAME_SIZE, &packed);
    if (hr != S_OK) {
        return hr;
    }
    *pWidth = (UINT32)(packed >> 32);
    *pHeight = (UINT32)(packed & 0xFFFFFFFFULL);
    return S_OK;
}

WASM_EXPORT HRESULT MFMediaType_SetFrameRate(UINT32 hType, UINT32 numerator, UINT32 denominator) {
    if (denominator == 0) {
        return E_INVALIDARG;
    }
    UINT64 packed = ((UINT64)numerator << 32) | (UINT64)denominator;
    return MFAttributes_SetUINT64(hType, &kMF_MT_FRAME_RATE, packed);
}

WASM_EXPORT HRESULT MFMediaType_GetFrameRate(UINT32 hType, UINT32 *pNum, UINT32 *pDen) {
    if (!pNum || !pDen) {
        return E_POINTER;
    }
    UINT64 packed = 0;
    HRESULT hr = MFAttributes_GetUINT64(hType, &kMF_MT_FRAME_RATE, &packed);
    if (hr != S_OK) {
        return hr;
    }
    *pNum = (UINT32)(packed >> 32);
    *pDen = (UINT32)(packed & 0xFFFFFFFFULL);
    return S_OK;
}

WASM_EXPORT HRESULT MFMediaType_SetAudioFormat(UINT32 hType, const GUID *pSubtype,
                                               UINT32 channels, UINT32 sampleRate,
                                               UINT32 bitsPerSample) {
    if (!pSubtype || channels == 0 || sampleRate == 0 || bitsPerSample == 0) {
        return E_INVALIDARG;
    }
    HRESULT hr = MFAttributes_SetGUID(hType, &kMF_MT_MAJOR_TYPE, &kMFMediaType_Audio);
    if (hr != S_OK) return hr;
    hr = MFAttributes_SetGUID(hType, &kMF_MT_SUBTYPE, pSubtype);
    if (hr != S_OK) return hr;
    hr = MFAttributes_SetUINT32(hType, &kMF_MT_AUDIO_NUM_CHANNELS, channels);
    if (hr != S_OK) return hr;
    hr = MFAttributes_SetUINT32(hType, &kMF_MT_AUDIO_SAMPLES_PER_SECOND, sampleRate);
    if (hr != S_OK) return hr;
    hr = MFAttributes_SetUINT32(hType, &kMF_MT_AUDIO_BITS_PER_SAMPLE, bitsPerSample);
    if (hr != S_OK) return hr;
    UINT32 blockAlign = (channels * bitsPerSample) / 8U;
    if (blockAlign > 0) {
        hr = MFAttributes_SetUINT32(hType, &kMF_MT_AUDIO_BLOCK_ALIGNMENT, blockAlign);
        if (hr != S_OK) return hr;
        hr = MFAttributes_SetUINT32(hType, &kMF_MT_AUDIO_AVG_BYTES_PER_SECOND, blockAlign * sampleRate);
        if (hr != S_OK) return hr;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFMediaType_IsEqual(UINT32 hType, UINT32 hOther, DWORD *pdwFlags) {
    if (!pdwFlags) {
        return E_POINTER;
    }
    *pdwFlags = 0;
    MFAttribStore *a = mf_get_store(hType);
    MFAttribStore *b = mf_get_store(hOther);
    if (!a || !b) {
        return E_HANDLE;
    }
    GUID majorA, majorB, subA, subB;
    HRESULT hrMA = MFAttributes_GetGUID(hType, &kMF_MT_MAJOR_TYPE, &majorA);
    HRESULT hrMB = MFAttributes_GetGUID(hOther, &kMF_MT_MAJOR_TYPE, &majorB);
    if (hrMA != S_OK || hrMB != S_OK || !mf_guid_eq(&majorA, &majorB)) {
        return S_FALSE;
    }
    DWORD flags = MF_MEDIATYPE_EQUAL_MAJOR_TYPES;

    HRESULT hrSA = MFAttributes_GetGUID(hType, &kMF_MT_SUBTYPE, &subA);
    HRESULT hrSB = MFAttributes_GetGUID(hOther, &kMF_MT_SUBTYPE, &subB);
    if (hrSA == S_OK && hrSB == S_OK && mf_guid_eq(&subA, &subB)) {
        flags |= MF_MEDIATYPE_EQUAL_FORMAT_TYPES;
    }

    BOOL allEqual = FALSE;
    if (MFAttributes_Compare(hType, hOther, MF_ATTRIBUTES_MATCH_ALL_ITEMS, &allEqual) == S_OK && allEqual) {
        flags |= MF_MEDIATYPE_EQUAL_FORMAT_DATA | MF_MEDIATYPE_EQUAL_FORMAT_USER_DATA;
        *pdwFlags = flags;
        return S_OK;
    }
    *pdwFlags = flags;
    return S_FALSE;
}

/* ---- IMFMediaBuffer static memory buffer pool ---- */

#define MF_MAX_BUFFERS      32U
#define MF_BUFFER_ARENA_CAP 262144U /* 256 KiB */

typedef struct {
    BOOL   in_use;
    UINT32 refcount;
    DWORD  offset;
    DWORD  max_length;
    DWORD  cur_length;
    DWORD  alignment;
    BOOL   locked;
} MFMemoryBuffer;

static MFMemoryBuffer g_buffers[MF_MAX_BUFFERS];
static BYTE           g_buf_arena[MF_BUFFER_ARENA_CAP] __attribute__((aligned(16)));
static DWORD          g_buf_arena_used = 0;

static MFMemoryBuffer *mf_get_buffer(UINT32 handle) {
    if (handle == 0 || handle > MF_MAX_BUFFERS) {
        return NULL;
    }
    MFMemoryBuffer *b = &g_buffers[handle - 1];
    return b->in_use ? b : NULL;
}

static void mf_maybe_compact_buf_arena(void) {
    for (UINT32 i = 0; i < MF_MAX_BUFFERS; i++) {
        if (g_buffers[i].in_use) {
            return;
        }
    }
    g_buf_arena_used = 0;
}

WASM_EXPORT HRESULT MFCreateAlignedMemoryBuffer(DWORD cbMaxLength, DWORD cbAlignment, UINT32 *ppBuffer) {
    if (!ppBuffer) {
        return E_POINTER;
    }
    if (cbMaxLength == 0 || cbMaxLength > MF_BUFFER_ARENA_CAP) {
        return E_INVALIDARG;
    }
    DWORD alignBytes = cbAlignment + 1U;
    if (!mf_is_power_of_two(alignBytes) || alignBytes > 4096U) {
        return E_INVALIDARG;
    }
    DWORD alignedOff = (g_buf_arena_used + (alignBytes - 1U)) & ~(alignBytes - 1U);
    if (alignedOff > MF_BUFFER_ARENA_CAP || cbMaxLength > MF_BUFFER_ARENA_CAP - alignedOff) {
        return E_OUTOFMEMORY;
    }
    for (UINT32 i = 0; i < MF_MAX_BUFFERS; i++) {
        if (!g_buffers[i].in_use) {
            g_buffers[i].in_use = TRUE;
            g_buffers[i].refcount = 1;
            g_buffers[i].offset = alignedOff;
            g_buffers[i].max_length = cbMaxLength;
            g_buffers[i].cur_length = 0;
            g_buffers[i].alignment = alignBytes;
            g_buffers[i].locked = FALSE;
            mf_memset(&g_buf_arena[alignedOff], 0, cbMaxLength);
            g_buf_arena_used = alignedOff + cbMaxLength;
            *ppBuffer = i + 1;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT HRESULT MFCreateMemoryBuffer(DWORD cbMaxLength, UINT32 *ppBuffer) {
    return MFCreateAlignedMemoryBuffer(cbMaxLength, MF_16_BYTE_ALIGNMENT, ppBuffer);
}

WASM_EXPORT ULONG MFMediaBuffer_AddRef(UINT32 hBuf) {
    MFMemoryBuffer *b = mf_get_buffer(hBuf);
    if (!b) {
        return 0;
    }
    return ++b->refcount;
}

WASM_EXPORT ULONG MFMediaBuffer_Release(UINT32 hBuf) {
    MFMemoryBuffer *b = mf_get_buffer(hBuf);
    if (!b) {
        return 0;
    }
    if (b->refcount > 0) {
        b->refcount--;
    }
    ULONG remaining = b->refcount;
    if (remaining == 0) {
        mf_memset(b, 0, sizeof(MFMemoryBuffer));
        mf_maybe_compact_buf_arena();
    }
    return remaining;
}

WASM_EXPORT HRESULT MFMediaBuffer_Lock(UINT32 hBuf, BYTE **ppbBuffer,
                                       DWORD *pcbMaxLength, DWORD *pcbCurrentLength) {
    if (!ppbBuffer) {
        return E_POINTER;
    }
    MFMemoryBuffer *b = mf_get_buffer(hBuf);
    if (!b) {
        return E_HANDLE;
    }
    if (b->locked) {
        return MF_E_NOT_AVAILABLE;
    }
    b->locked = TRUE;
    *ppbBuffer = &g_buf_arena[b->offset];
    if (pcbMaxLength) {
        *pcbMaxLength = b->max_length;
    }
    if (pcbCurrentLength) {
        *pcbCurrentLength = b->cur_length;
    }
    return S_OK;
}

WASM_EXPORT HRESULT MFMediaBuffer_Unlock(UINT32 hBuf) {
    MFMemoryBuffer *b = mf_get_buffer(hBuf);
    if (!b) {
        return E_HANDLE;
    }
    if (!b->locked) {
        return MF_E_INVALIDREQUEST;
    }
    b->locked = FALSE;
    return S_OK;
}

WASM_EXPORT HRESULT MFMediaBuffer_GetCurrentLength(UINT32 hBuf, DWORD *pcbCurrentLength) {
    if (!pcbCurrentLength) {
        return E_POINTER;
    }
    MFMemoryBuffer *b = mf_get_buffer(hBuf);
    if (!b) {
        return E_HANDLE;
    }
    *pcbCurrentLength = b->cur_length;
    return S_OK;
}

WASM_EXPORT HRESULT MFMediaBuffer_SetCurrentLength(UINT32 hBuf, DWORD cbCurrentLength) {
    MFMemoryBuffer *b = mf_get_buffer(hBuf);
    if (!b) {
        return E_HANDLE;
    }
    if (cbCurrentLength > b->max_length) {
        return E_INVALIDARG;
    }
    b->cur_length = cbCurrentLength;
    return S_OK;
}

WASM_EXPORT HRESULT MFMediaBuffer_GetMaxLength(UINT32 hBuf, DWORD *pcbMaxLength) {
    if (!pcbMaxLength) {
        return E_POINTER;
    }
    MFMemoryBuffer *b = mf_get_buffer(hBuf);
    if (!b) {
        return E_HANDLE;
    }
    *pcbMaxLength = b->max_length;
    return S_OK;
}

/* ---- IMFSample static pool ---- */

#define MF_MAX_SAMPLES        32U
#define MF_MAX_SAMPLE_BUFFERS 8U

typedef struct {
    BOOL     in_use;
    UINT32   refcount;
    DWORD    buffer_count;
    UINT32   buffers[MF_MAX_SAMPLE_BUFFERS];
    BOOL     has_time;
    LONGLONG sample_time;
    BOOL     has_duration;
    LONGLONG sample_duration;
    DWORD    sample_flags;
    UINT32   h_attributes;
} MFSample;

static MFSample g_samples[MF_MAX_SAMPLES];

static MFSample *mf_get_sample(UINT32 handle) {
    if (handle == 0 || handle > MF_MAX_SAMPLES) {
        return NULL;
    }
    MFSample *smp = &g_samples[handle - 1];
    return smp->in_use ? smp : NULL;
}

WASM_EXPORT HRESULT MFCreateSample(UINT32 *ppIMFSample) {
    if (!ppIMFSample) {
        return E_POINTER;
    }
    for (UINT32 i = 0; i < MF_MAX_SAMPLES; i++) {
        if (!g_samples[i].in_use) {
            mf_memset(&g_samples[i], 0, sizeof(MFSample));
            g_samples[i].in_use = TRUE;
            g_samples[i].refcount = 1;
            *ppIMFSample = i + 1;
            return S_OK;
        }
    }
    return E_OUTOFMEMORY;
}

WASM_EXPORT ULONG MFSample_AddRef(UINT32 hSample) {
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return 0;
    }
    return ++smp->refcount;
}

WASM_EXPORT HRESULT MFSample_RemoveAllBuffers(UINT32 hSample) {
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    for (DWORD i = 0; i < smp->buffer_count; i++) {
        if (smp->buffers[i] != 0) {
            MFMediaBuffer_Release(smp->buffers[i]);
            smp->buffers[i] = 0;
        }
    }
    smp->buffer_count = 0;
    return S_OK;
}

WASM_EXPORT ULONG MFSample_Release(UINT32 hSample) {
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return 0;
    }
    if (smp->refcount > 0) {
        smp->refcount--;
    }
    ULONG remaining = smp->refcount;
    if (remaining == 0) {
        MFSample_RemoveAllBuffers(hSample);
        if (smp->h_attributes != 0) {
            MFAttributes_Release(smp->h_attributes);
        }
        mf_memset(smp, 0, sizeof(MFSample));
    }
    return remaining;
}

WASM_EXPORT HRESULT MFSample_AddBuffer(UINT32 hSample, UINT32 hBuffer) {
    MFSample *smp = mf_get_sample(hSample);
    MFMemoryBuffer *b = mf_get_buffer(hBuffer);
    if (!smp || !b) {
        return E_HANDLE;
    }
    if (smp->buffer_count >= MF_MAX_SAMPLE_BUFFERS) {
        return E_OUTOFMEMORY;
    }
    MFMediaBuffer_AddRef(hBuffer);
    smp->buffers[smp->buffer_count++] = hBuffer;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_RemoveBufferByIndex(UINT32 hSample, DWORD dwIndex) {
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    if (dwIndex >= smp->buffer_count) {
        return MF_E_INVALIDINDEX;
    }
    MFMediaBuffer_Release(smp->buffers[dwIndex]);
    for (DWORD i = dwIndex; i + 1 < smp->buffer_count; i++) {
        smp->buffers[i] = smp->buffers[i + 1];
    }
    smp->buffer_count--;
    smp->buffers[smp->buffer_count] = 0;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_GetBufferCount(UINT32 hSample, DWORD *pdwBufferCount) {
    if (!pdwBufferCount) {
        return E_POINTER;
    }
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    *pdwBufferCount = smp->buffer_count;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_GetBufferByIndex(UINT32 hSample, DWORD dwIndex, UINT32 *ppBuffer) {
    if (!ppBuffer) {
        return E_POINTER;
    }
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    if (dwIndex >= smp->buffer_count) {
        return MF_E_INVALIDINDEX;
    }
    UINT32 hBuf = smp->buffers[dwIndex];
    MFMediaBuffer_AddRef(hBuf);
    *ppBuffer = hBuf;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_GetTotalLength(UINT32 hSample, DWORD *pcbTotalLength) {
    if (!pcbTotalLength) {
        return E_POINTER;
    }
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    UINT64 total = 0;
    for (DWORD i = 0; i < smp->buffer_count; i++) {
        MFMemoryBuffer *b = mf_get_buffer(smp->buffers[i]);
        if (b) {
            total += b->cur_length;
            if (total > 0xFFFFFFFFULL) {
                return HRESULT_FROM_WIN32(ERROR_BUFFER_OVERFLOW);
            }
        }
    }
    *pcbTotalLength = (DWORD)total;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_CopyToBuffer(UINT32 hSample, UINT32 hDstBuffer) {
    MFSample *smp = mf_get_sample(hSample);
    MFMemoryBuffer *dst = mf_get_buffer(hDstBuffer);
    if (!smp || !dst) {
        return E_HANDLE;
    }
    DWORD total = 0;
    HRESULT hr = MFSample_GetTotalLength(hSample, &total);
    if (hr != S_OK) {
        return hr;
    }
    if (total > dst->max_length) {
        return MF_E_BUFFERTOOSMALL;
    }
    DWORD dstPos = 0;
    for (DWORD i = 0; i < smp->buffer_count; i++) {
        MFMemoryBuffer *src = mf_get_buffer(smp->buffers[i]);
        if (src && src->cur_length > 0) {
            mf_memcpy(&g_buf_arena[dst->offset + dstPos],
                      &g_buf_arena[src->offset],
                      src->cur_length);
            dstPos += src->cur_length;
        }
    }
    dst->cur_length = dstPos;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_SetSampleTime(UINT32 hSample, LONGLONG hnsSampleTime) {
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    smp->sample_time = hnsSampleTime;
    smp->has_time = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_GetSampleTime(UINT32 hSample, LONGLONG *phnsSampleTime) {
    if (!phnsSampleTime) {
        return E_POINTER;
    }
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    if (!smp->has_time) {
        return MF_E_NO_SAMPLE_TIMESTAMP;
    }
    *phnsSampleTime = smp->sample_time;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_SetSampleDuration(UINT32 hSample, LONGLONG hnsSampleDuration) {
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    smp->sample_duration = hnsSampleDuration;
    smp->has_duration = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_GetSampleDuration(UINT32 hSample, LONGLONG *phnsSampleDuration) {
    if (!phnsSampleDuration) {
        return E_POINTER;
    }
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    if (!smp->has_duration) {
        return MF_E_NO_SAMPLE_DURATION;
    }
    *phnsSampleDuration = smp->sample_duration;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_SetSampleFlags(UINT32 hSample, DWORD dwSampleFlags) {
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    smp->sample_flags = dwSampleFlags;
    return S_OK;
}

WASM_EXPORT HRESULT MFSample_GetSampleFlags(UINT32 hSample, DWORD *pdwSampleFlags) {
    if (!pdwSampleFlags) {
        return E_POINTER;
    }
    MFSample *smp = mf_get_sample(hSample);
    if (!smp) {
        return E_HANDLE;
    }
    *pdwSampleFlags = smp->sample_flags;
    return S_OK;
}

/* ---- Freestanding 64x64->128 multiply and 128/64 divide (no compiler-rt) ---- */

typedef struct {
    uint64_t hi;
    uint64_t lo;
} mf_u128;

static mf_u128 mf_mul_u64(uint64_t a, uint64_t b) {
    uint64_t a0 = a & 0xFFFFFFFFULL;
    uint64_t a1 = a >> 32;
    uint64_t b0 = b & 0xFFFFFFFFULL;
    uint64_t b1 = b >> 32;

    uint64_t p00 = a0 * b0;
    uint64_t p01 = a0 * b1;
    uint64_t p10 = a1 * b0;
    uint64_t p11 = a1 * b1;

    uint64_t mid = (p00 >> 32) + (p01 & 0xFFFFFFFFULL) + (p10 & 0xFFFFFFFFULL);
    mf_u128 r;
    r.lo = (p00 & 0xFFFFFFFFULL) | (mid << 32);
    r.hi = p11 + (p01 >> 32) + (p10 >> 32) + (mid >> 32);
    return r;
}

static mf_u128 mf_add_u128_u64(mf_u128 a, uint64_t b) {
    uint64_t lo = a.lo + b;
    uint64_t carry = (lo < a.lo) ? 1ULL : 0ULL;
    mf_u128 r = { a.hi + carry, lo };
    return r;
}

static mf_u128 mf_sub_u128_u64(mf_u128 a, uint64_t b) {
    uint64_t lo = a.lo - b;
    uint64_t borrow = (a.lo < b) ? 1ULL : 0ULL;
    mf_u128 r = { a.hi - borrow, lo };
    return r;
}

static uint64_t mf_div_u128_u64_sat(mf_u128 num, uint64_t den) {
    if (den == 0) {
        return 0;
    }
    if (num.hi >= den) {
        return 0xFFFFFFFFFFFFFFFFULL;
    }
    uint64_t rem = num.hi;
    uint64_t quot = 0;
    for (int i = 63; i >= 0; i--) {
        uint64_t carry = (rem >> 63) & 1ULL;
        rem = (rem << 1) | ((num.lo >> i) & 1ULL);
        if (carry || rem >= den) {
            rem -= den;
            quot |= (1ULL << i);
        }
    }
    return quot;
}

/* ---- Time (100ns) conversions and image-size math ---- */

WASM_EXPORT LONGLONG MFllMulDiv(LONGLONG a, LONGLONG b, LONGLONG c, LONGLONG d) {
    if (c == 0) {
        return 0;
    }
    int neg = 0;
    uint64_t ua = (a < 0) ? (neg ^= 1, (uint64_t)(-(a + 1)) + 1ULL) : (uint64_t)a;
    uint64_t ub = (b < 0) ? (neg ^= 1, (uint64_t)(-(b + 1)) + 1ULL) : (uint64_t)b;
    uint64_t uc = (c < 0) ? (neg ^= 1, (uint64_t)(-(c + 1)) + 1ULL) : (uint64_t)c;

    mf_u128 prod = mf_mul_u64(ua, ub);
    /* Apply signed rounding term d in the magnitude domain of a*b + d */
    if (d != 0) {
        int d_neg = (d < 0) ? 1 : 0;
        uint64_t ud = d_neg ? ((uint64_t)(-(d + 1)) + 1ULL) : (uint64_t)d;
        int p_neg = ((a < 0) ^ (b < 0)) ? 1 : 0;
        if (d_neg == p_neg) {
            prod = mf_add_u128_u64(prod, ud);
        } else {
            if (prod.hi == 0 && prod.lo < ud) {
                prod.lo = ud - prod.lo;
                neg ^= 1;
            } else {
                prod = mf_sub_u128_u64(prod, ud);
            }
        }
    }

    uint64_t q = mf_div_u128_u64_sat(prod, uc);
    if (neg) {
        if (q >= 0x8000000000000000ULL) {
            return (LONGLONG)(-0x7FFFFFFFFFFFFFFFLL - 1);
        }
        return -(LONGLONG)q;
    }
    if (q > 0x7FFFFFFFFFFFFFFFULL) {
        return (LONGLONG)0x7FFFFFFFFFFFFFFFLL;
    }
    return (LONGLONG)q;
}

WASM_EXPORT HRESULT MFFrameRateToAverageTimePerFrame(UINT32 unNumerator, UINT32 unDenominator,
                                                     UINT64 *punAverageTimePerFrame) {
    if (!punAverageTimePerFrame) {
        return E_POINTER;
    }
    if (unNumerator == 0 || unDenominator == 0) {
        return E_INVALIDARG;
    }
    /* Match Windows mfapi.h rounding: (10_000_000 * den + num / 2) / num */
    mf_u128 num = mf_mul_u64((uint64_t)unDenominator, (uint64_t)MF_100NS_PER_SECOND);
    num = mf_add_u128_u64(num, (uint64_t)(unNumerator / 2U));
    if (num.hi >= (uint64_t)unNumerator) {
        return HRESULT_FROM_WIN32(ERROR_BUFFER_OVERFLOW);
    }
    *punAverageTimePerFrame = mf_div_u128_u64_sat(num, (uint64_t)unNumerator);
    return S_OK;
}

WASM_EXPORT HRESULT MFAverageTimePerFrameToFrameRate(UINT64 unAverageTimePerFrame,
                                                     UINT32 *punNumerator, UINT32 *punDenominator) {
    if (!punNumerator || !punDenominator) {
        return E_POINTER;
    }
    if (unAverageTimePerFrame == 0) {
        return E_INVALIDARG;
    }
    /* Exact standard NTSC/film/PAL rates when rounding matches common values */
    switch (unAverageTimePerFrame) {
    case 166667ULL: *punNumerator = 60;    *punDenominator = 1;    return S_OK;
    case 166833ULL: *punNumerator = 60000; *punDenominator = 1001; return S_OK;
    case 200000ULL: *punNumerator = 50;    *punDenominator = 1;    return S_OK;
    case 333333ULL: *punNumerator = 30;    *punDenominator = 1;    return S_OK;
    case 333667ULL: *punNumerator = 30000; *punDenominator = 1001; return S_OK;
    case 400000ULL: *punNumerator = 25;    *punDenominator = 1;    return S_OK;
    case 416667ULL: *punNumerator = 24;    *punDenominator = 1;    return S_OK;
    case 417083ULL: *punNumerator = 24000; *punDenominator = 1001; return S_OK;
    default:
        break;
    }
    uint64_t num = (uint64_t)MF_100NS_PER_SECOND;
    uint64_t den = unAverageTimePerFrame;
    uint64_t g = mf_gcd_u64(num, den);
    num /= g;
    den /= g;
    if (num > 0xFFFFFFFFULL || den > 0xFFFFFFFFULL) {
        return HRESULT_FROM_WIN32(ERROR_BUFFER_OVERFLOW);
    }
    *punNumerator = (UINT32)num;
    *punDenominator = (UINT32)den;
    return S_OK;
}

WASM_EXPORT LONGLONG MF100nsToMilliseconds(LONGLONG hns) {
    return hns / MF_100NS_PER_MILLISECOND;
}

WASM_EXPORT LONGLONG MFMillisecondsTo100ns(LONGLONG ms) {
    return ms * MF_100NS_PER_MILLISECOND;
}

WASM_EXPORT LONGLONG MF100nsToMicroseconds(LONGLONG hns) {
    return hns / MF_100NS_PER_MICROSECOND;
}

WASM_EXPORT LONGLONG MFMicrosecondsTo100ns(LONGLONG us) {
    return us * MF_100NS_PER_MICROSECOND;
}

WASM_EXPORT LONGLONG MF100nsToAudioSamples(LONGLONG hns, UINT32 sampleRate) {
    if (sampleRate == 0) {
        return 0;
    }
    return MFllMulDiv(hns, (LONGLONG)sampleRate, MF_100NS_PER_SECOND, 0);
}

WASM_EXPORT LONGLONG MFAudioSamplesTo100ns(UINT64 samples, UINT32 sampleRate) {
    if (sampleRate == 0) {
        return 0;
    }
    return MFllMulDiv((LONGLONG)samples, MF_100NS_PER_SECOND, (LONGLONG)sampleRate, 0);
}

WASM_EXPORT HRESULT MFGetStrideForBitmapInfoHeader(DWORD format, DWORD dwWidth, LONG *plStride) {
    if (!plStride) {
        return E_POINTER;
    }
    UINT64 stride = 0;
    if (format == 0x00000016U || format == 0x00000015U) { /* RGB32 / ARGB32 */
        stride = (UINT64)dwWidth * 4ULL;
    } else if (format == 0x00000014U) { /* RGB24 (DWORD-aligned) */
        stride = (((UINT64)dwWidth * 3ULL) + 3ULL) & ~3ULL;
    } else if (format == 0x00000017U || format == MF_FOURCC('Y', 'U', 'Y', '2')) { /* RGB565 / YUY2 */
        stride = (UINT64)dwWidth * 2ULL;
    } else if (format == MF_FOURCC('N', 'V', '1', '2') ||
               format == MF_FOURCC('I', '4', '2', '0') ||
               format == MF_FOURCC('I', 'Y', 'U', 'V') ||
               format == MF_FOURCC('Y', 'V', '1', '2')) {
        stride = (UINT64)dwWidth;
    } else {
        return MF_E_INVALID_FORMAT;
    }
    if (stride > 0x7FFFFFFFULL) {
        return HRESULT_FROM_WIN32(ERROR_BUFFER_OVERFLOW);
    }
    *plStride = (LONG)stride;
    return S_OK;
}

WASM_EXPORT HRESULT MFCalculateImageSize(const GUID *guidSubtype, UINT32 unWidth,
                                         UINT32 unHeight, UINT32 *pcbImageSize) {
    if (!guidSubtype || !pcbImageSize) {
        return E_POINTER;
    }
    if (unWidth == 0 || unHeight == 0) {
        *pcbImageSize = 0;
        return S_OK;
    }
    UINT64 bytes = 0;
    if (mf_guid_eq(guidSubtype, &kMFVideoFormat_RGB32) ||
        mf_guid_eq(guidSubtype, &kMFVideoFormat_ARGB32)) {
        bytes = (UINT64)unWidth * (UINT64)unHeight * 4ULL;
    } else if (mf_guid_eq(guidSubtype, &kMFVideoFormat_RGB24)) {
        UINT64 row = (((UINT64)unWidth * 3ULL) + 3ULL) & ~3ULL;
        bytes = row * (UINT64)unHeight;
    } else if (mf_guid_eq(guidSubtype, &kMFVideoFormat_RGB565) ||
               mf_guid_eq(guidSubtype, &kMFVideoFormat_YUY2)) {
        bytes = (UINT64)unWidth * (UINT64)unHeight * 2ULL;
    } else if (mf_guid_eq(guidSubtype, &kMFVideoFormat_NV12) ||
               mf_guid_eq(guidSubtype, &kMFVideoFormat_I420) ||
               mf_guid_eq(guidSubtype, &kMFVideoFormat_IYUV) ||
               mf_guid_eq(guidSubtype, &kMFVideoFormat_YV12)) {
        if ((unWidth & 1U) != 0 || (unHeight & 1U) != 0) {
            return MF_E_INVALID_FORMAT;
        }
        UINT64 pixels = (UINT64)unWidth * (UINT64)unHeight;
        bytes = pixels + (pixels / 2ULL);
    } else {
        return MF_E_INVALID_FORMAT;
    }
    if (bytes > 0xFFFFFFFFULL) {
        return HRESULT_FROM_WIN32(ERROR_BUFFER_OVERFLOW);
    }
    *pcbImageSize = (UINT32)bytes;
    return S_OK;
}

WASM_EXPORT HRESULT MFCalculateBitmapImageSize(DWORD fourcc, UINT32 unWidth,
                                               UINT32 unHeight, UINT32 *pcbImageSize) {
    GUID subtype;
    HRESULT hr = MFGuidFromFourCC(fourcc, &subtype);
    if (hr != S_OK) {
        return hr;
    }
    return MFCalculateImageSize(&subtype, unWidth, unHeight, pcbImageSize);
}
