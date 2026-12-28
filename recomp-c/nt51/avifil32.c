/*
 * NT 5.1 (Windows XP) avifil32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/avifmt.h:
 *       formtypeAVI, listtypeAVIHEADER, ckidAVIMAINHDR, listtypeSTREAMHEADER,
 *       ckidSTREAMHEADER, ckidSTREAMFORMAT, ckidSTREAMHANDLERDATA,
 *       ckidSTREAMNAME, listtypeAVIMOVIE, listtypeAVIRECORD, ckidAVINEWINDEX,
 *       ckidAVIPADDING, streamtypeVIDEO/AUDIO/MIDI/TEXT, cktypeDIBbits,
 *       cktypeDIBcompressed, cktypePALchange, cktypeWAVEbytes, AVIF_*, AVISF_*,
 *       AVIIF_*, MainAVIHeader, AVIStreamHeader, AVIINDEXENTRY,
 *       StreamFromFOURCC, TWOCCFromFOURCC, MAKEAVICKID
 *   - public/sdk/inc/vfw.h:
 *       AVIERR_* codes, AVISTREAMINFOA, AVIFILEINFOA,
 *       AVISTREAMINFO_DISABLED, AVISTREAMINFO_FORMATCHANGES
 *   - multimedia/media/avi/avifile/aviidx.h, aviidx.cpp:
 *       AVIIDX, AVIINDEX, STREAMINDEX, IDX_KEY/NONKEY/PAL/HALF/NOTIME,
 *       STREAM_REC, FIND_* flags, ERR_POS, ERR_IDX, IndexAddFileIndex,
 *       MakeStreamIndex, IndexFirst, IndexNext, IndexPrev, StreamNext,
 *       StreamPrev, SearchIndex, StreamFindSample
 *   - multimedia/media/avi/avifile/avifile.cpp:
 *       RIFF "AVI " validation, LIST "hdrl", avih, LIST "strl"
 *       (strh, strf, strn, strd), LIST "movi" (including LIST "rec "),
 *       idx1 parsing, ReadInIndex offset adjustment, movi chunk scan fallback,
 *       AVIF_ISINTERLEAVED suggested buffer size calculation,
 *       BITMAPINFOHEADER validation and rcFrame fixup
 *   - multimedia/media/avi/avifile/avilib.cpp:
 *       AVIStreamStart, AVIStreamLength, AVIStreamTimeToSample,
 *       AVIStreamSampleToTime, muldivrd32, muldivru32
 *
 * Zero imports, static pools, freestanding C, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / VFW base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t UINT;
typedef int32_t  HRESULT;
typedef DWORD    FOURCC;
typedef WORD     TWOCC;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Return codes (public/sdk/inc/vfw.h) ---- */

#define MAKE_SCODE(sev, fac, code) \
    ((HRESULT)(((DWORD)(sev) << 31) | ((DWORD)(fac) << 16) | (DWORD)(code)))
#define SEVERITY_ERROR 1u
#define FACILITY_ITF   4u
#define MAKE_AVIERR(error) MAKE_SCODE(SEVERITY_ERROR, FACILITY_ITF, 0x4000u + (error))

#define AVIERR_OK             ((HRESULT)0)
#define AVIERR_UNSUPPORTED    MAKE_AVIERR(101u)
#define AVIERR_BADFORMAT      MAKE_AVIERR(102u)
#define AVIERR_MEMORY         MAKE_AVIERR(103u)
#define AVIERR_BADFLAGS       MAKE_AVIERR(105u)
#define AVIERR_BADPARAM       MAKE_AVIERR(106u)
#define AVIERR_BADSIZE        MAKE_AVIERR(107u)
#define AVIERR_BADHANDLE      MAKE_AVIERR(108u)
#define AVIERR_NODATA         MAKE_AVIERR(115u)
#define AVIERR_BUFFERTOOSMALL MAKE_AVIERR(116u)
#define AVIERR_ERROR          MAKE_AVIERR(199u)

/* ---- FOURCC / TWOCC definitions (public/sdk/inc/avifmt.h) ---- */

#define MAKE_FOURCC(a, b, c, d) \
    ((FOURCC)(BYTE)(a) | ((FOURCC)(BYTE)(b) << 8) | \
     ((FOURCC)(BYTE)(c) << 16) | ((FOURCC)(BYTE)(d) << 24))

#define MAKE_TWOCC(a, b) \
    ((TWOCC)(BYTE)(a) | ((TWOCC)(BYTE)(b) << 8))

#define FOURCC_RIFF            MAKE_FOURCC('R', 'I', 'F', 'F')
#define FOURCC_LIST            MAKE_FOURCC('L', 'I', 'S', 'T')
#define FORMTYPE_AVI           MAKE_FOURCC('A', 'V', 'I', ' ')
#define LISTTYPE_AVIHEADER     MAKE_FOURCC('h', 'd', 'r', 'l')
#define CKID_AVIMAINHDR        MAKE_FOURCC('a', 'v', 'i', 'h')
#define LISTTYPE_STREAMHEADER  MAKE_FOURCC('s', 't', 'r', 'l')
#define CKID_STREAMHEADER      MAKE_FOURCC('s', 't', 'r', 'h')
#define CKID_STREAMFORMAT      MAKE_FOURCC('s', 't', 'r', 'f')
#define CKID_STREAMHANDLERDATA MAKE_FOURCC('s', 't', 'r', 'd')
#define CKID_STREAMNAME        MAKE_FOURCC('s', 't', 'r', 'n')
#define LISTTYPE_AVIMOVIE      MAKE_FOURCC('m', 'o', 'v', 'i')
#define LISTTYPE_AVIRECORD     MAKE_FOURCC('r', 'e', 'c', ' ')
#define CKID_AVINEWINDEX       MAKE_FOURCC('i', 'd', 'x', '1')
#define CKID_AVIPADDING        MAKE_FOURCC('J', 'U', 'N', 'K')

#define STREAMTYPE_VIDEO       MAKE_FOURCC('v', 'i', 'd', 's')
#define STREAMTYPE_AUDIO       MAKE_FOURCC('a', 'u', 'd', 's')
#define STREAMTYPE_MIDI        MAKE_FOURCC('m', 'i', 'd', 's')
#define STREAMTYPE_TEXT        MAKE_FOURCC('t', 'x', 't', 's')

#define CKTYPE_DIBBITS         MAKE_TWOCC('d', 'b')
#define CKTYPE_DIBCOMPRESSED   MAKE_TWOCC('d', 'c')
#define CKTYPE_PALCHANGE       MAKE_TWOCC('p', 'c')
#define CKTYPE_WAVEBYTES       MAKE_TWOCC('w', 'b')
#define CKTYPE_RLEHALF         MAKE_TWOCC('d', 'x')

#define COMPTYPE_DIB           MAKE_FOURCC('D', 'I', 'B', ' ')
#define COMPTYPE_RLE           MAKE_FOURCC('R', 'L', 'E', ' ')
#define COMPTYPE_RLE0          MAKE_FOURCC('R', 'L', 'E', '0')
#define COMPTYPE_NONE          MAKE_FOURCC('N', 'O', 'N', 'E')
#define BI_RGB                 0u
#define BI_RLE8                1u

/* ---- MainAVIHeader / AVIStreamHeader / AVIINDEXENTRY flags ---- */

#define AVIF_HASINDEX          0x00000010u
#define AVIF_MUSTUSEINDEX      0x00000020u
#define AVIF_ISINTERLEAVED     0x00000100u
#define AVIF_TRUSTCKTYPE       0x00000800u
#define AVIF_WASCAPTUREFILE    0x00010000u
#define AVIF_COPYRIGHTED       0x00020000u

#define AVISF_DISABLED         0x00000001u
#define AVISF_VIDEO_PALCHANGES 0x00010000u

#define AVIIF_LIST             0x00000001u
#define AVIIF_KEYFRAME         0x00000010u
#define AVIIF_NOTIME           0x00000100u
#define AVIIF_COMPUSE          0x0FFF0000u

#define ICQUALITY_DEFAULT      10000u

/* ---- Index flags & constants (multimedia/media/avi/avifile/aviidx.h) ---- */

#define ERR_POS                (-100)
#define ERR_IDX                (-1)

#define IDX_KEY                0x0020u
#define IDX_NONKEY             0x0040u
#define IDX_PAL                0x0080u
#define IDX_HALF               0x8000u
#define IDX_NOTIME             IDX_PAL

#define MAX_OFFSET             0xFFFFFFFFu
#define MAX_LENGTH             (1u << 30)
#define MAX_STREAM             (1u << 16)
#define STREAM_REC             0x7Fu

#define FIND_DIR               0x0000000Fu
#define FIND_NEXT              0x00000001u
#define FIND_PREV              0x00000004u
#define FIND_FROM_START        0x00000008u

#define FIND_TYPE              0x000000F0u
#define FIND_KEY               0x00000010u
#define FIND_ANY               0x00000020u
#define FIND_FORMAT            0x00000040u

#define FIND_RET               0x0000F000u
#define FIND_POS               0x00000000u
#define FIND_LENGTH            0x00001000u
#define FIND_OFFSET            0x00002000u
#define FIND_SIZE              0x00003000u
#define FIND_INDEX             0x00004000u

/* ---- On-disk header sizes ---- */

#define MAIN_AVI_HEADER_SIZE   56u
#define AVI_STREAM_HEADER_SIZE 56u
#define AVI_INDEX_ENTRY_SIZE   16u
#define BITMAPINFOHEADER_SIZE  40u
#define AVI_FILE_INFO_SIZE     108u
#define AVI_STREAM_INFO_SIZE   140u

/* ---- Static pool capacities ---- */

#define MAX_AVI_FILES          4u
#define MAX_STREAMS_PER_FILE   8u
#define MAX_INDEX_POOLS        8u
#define MAX_INDEX_ENTRIES      2048u
#define MAX_FORMAT_BYTES       512u
#define MAX_STREAM_NAME        64u
#define SCRATCH_BUFFER_SIZE    65536u

/* ---- Freestanding memory helpers ---- */

static void avi_memset(void *dst, BYTE val, uint32_t count) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < count; i++) {
        p[i] = val;
    }
}

static void avi_memcpy(void *dst, const void *src, uint32_t count) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0; i < count; i++) {
        d[i] = s[i];
    }
}

static uint32_t word_align(uint32_t x) {
    return (x + (x & 1u));
}

static uint16_t read_le16(const BYTE *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static int16_t read_i16_le(const BYTE *p) {
    return (int16_t)read_le16(p);
}

static uint32_t read_le32(const BYTE *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static int32_t read_i32_le(const BYTE *p) {
    return (int32_t)read_le32(p);
}

static void write_le16(BYTE *p, uint16_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static void write_le32(BYTE *p, uint32_t v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

/* ---- Freestanding 64-bit unsigned division (no libgcc import) ---- */

static uint64_t u64_divmod(uint64_t num, uint64_t den, uint64_t *rem_out) {
    uint64_t q = 0;
    uint64_t r = 0;
    int32_t i;
    if (den == 0) {
        if (rem_out) {
            *rem_out = 0;
        }
        return 0;
    }
    for (i = 63; i >= 0; i--) {
        r = (r << 1) | ((num >> i) & 1u);
        if (r >= den) {
            r -= den;
            q |= ((uint64_t)1u << i);
        }
    }
    if (rem_out) {
        *rem_out = r;
    }
    return q;
}

/* ---- NT 5.1 avilib.cpp / muldiv32.asm integer scaling ---- */

WASM_EXPORT int32_t avifil_muldivrd32(int32_t a, int32_t b, int32_t c) {
    int32_t neg = 0;
    uint64_t ua, ub, uc, prod, q, r;
    if (c == 0) {
        return 0;
    }
    if (a < 0) {
        neg ^= 1;
        ua = (uint64_t)(-(int64_t)a);
    } else {
        ua = (uint64_t)a;
    }
    if (b < 0) {
        neg ^= 1;
        ub = (uint64_t)(-(int64_t)b);
    } else {
        ub = (uint64_t)b;
    }
    if (c < 0) {
        neg ^= 1;
        uc = (uint64_t)(-(int64_t)c);
    } else {
        uc = (uint64_t)c;
    }
    prod = ua * ub;
    q = u64_divmod(prod, uc, &r);
    if (neg) {
        if (q > 0x80000000ull) {
            return (int32_t)0x80000000u;
        }
        return -(int32_t)q;
    }
    if (q > 0x7FFFFFFFull) {
        return 0x7FFFFFFF;
    }
    return (int32_t)q;
}

WASM_EXPORT int32_t avifil_muldivru32(int32_t a, int32_t b, int32_t c) {
    int32_t neg = 0;
    uint64_t ua, ub, uc, prod, q, r;
    if (c == 0) {
        return 0;
    }
    if (a < 0) {
        neg ^= 1;
        ua = (uint64_t)(-(int64_t)a);
    } else {
        ua = (uint64_t)a;
    }
    if (b < 0) {
        neg ^= 1;
        ub = (uint64_t)(-(int64_t)b);
    } else {
        ub = (uint64_t)b;
    }
    if (c < 0) {
        neg ^= 1;
        uc = (uint64_t)(-(int64_t)c);
    } else {
        uc = (uint64_t)c;
    }
    prod = ua * ub;
    q = u64_divmod(prod, uc, &r);
    if (r != 0 && !neg) {
        q++;
    }
    if (neg) {
        if (r != 0) {
            q++;
        }
        if (q > 0x80000000ull) {
            return (int32_t)0x80000000u;
        }
        return -(int32_t)q;
    }
    if (q > 0x7FFFFFFFull) {
        return 0x7FFFFFFF;
    }
    return (int32_t)q;
}

/* ---- Internal structures ---- */

typedef struct {
    WORD  flags;
    WORD  stream;
    DWORD offset;
    LONG  length;
} AVIIDX;

typedef struct {
    BOOL   in_use;
    LONG   nIndex;
    AVIIDX idx[MAX_INDEX_ENTRIES];
} AVIINDEX;

typedef struct {
    UINT  stream;
    UINT  flags;
    LONG  lx;
    LONG  lPos;
    LONG  lxStart;
    LONG  lStart;
    LONG  lEnd;
    LONG  lMaxSampleSize;
    LONG  lSampleSize;
    LONG  lFrames;
    LONG  lKeyFrames;
    LONG  lPalFrames;
    LONG  lNulFrames;
} STREAMINDEX;

typedef struct {
    DWORD dwMicroSecPerFrame;
    DWORD dwMaxBytesPerSec;
    DWORD dwPaddingGranularity;
    DWORD dwFlags;
    DWORD dwTotalFrames;
    DWORD dwInitialFrames;
    DWORD dwStreams;
    DWORD dwSuggestedBufferSize;
    DWORD dwWidth;
    DWORD dwHeight;
    DWORD dwReserved[4];
} MainAVIHeader;

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} AVI_RECT;

typedef struct {
    FOURCC   fccType;
    FOURCC   fccHandler;
    DWORD    dwFlags;
    DWORD    dwCaps;
    WORD     wPriority;
    WORD     wLanguage;
    DWORD    dwScale;
    DWORD    dwRate;
    DWORD    dwStart;
    DWORD    dwLength;
    DWORD    dwInitialFrames;
    DWORD    dwSuggestedBufferSize;
    DWORD    dwQuality;
    DWORD    dwSampleSize;
    AVI_RECT rcFrame;
    DWORD    dwEditCount;
    DWORD    dwFormatChangeCount;
    BYTE     szName[MAX_STREAM_NAME];
    DWORD    cbFormat;
    BYTE     format[MAX_FORMAT_BYTES];
    STREAMINDEX sx;
} AVI_STREAM;

typedef struct {
    BOOL          in_use;
    DWORD         riff_size;
    DWORD         header_size;
    DWORD         movi_offset;
    DWORD         movi_data_offset;
    DWORD         movi_size;
    BOOL          used_idx1;
    BOOL          is_rle;
    MainAVIHeader avihdr;
    DWORD         stream_count;
    AVI_STREAM    streams[MAX_STREAMS_PER_FILE];
    int32_t       idx_handle;
    DWORD         file_len;
} AVI_FILE;

typedef struct {
    LONG lx;
    LONG lPos;
    LONG lSize;
    LONG lOffset;
    LONG lLength;
} IDXPOS;

/* ---- Static pools ---- */

static AVI_FILE g_files[MAX_AVI_FILES];
static AVIINDEX g_indices[MAX_INDEX_POOLS];
static BYTE     g_scratch[SCRATCH_BUFFER_SIZE];

/* ---- Pool helpers ---- */

static int32_t alloc_index_pool(void) {
    uint32_t i;
    for (i = 0; i < MAX_INDEX_POOLS; i++) {
        if (!g_indices[i].in_use) {
            g_indices[i].in_use = TRUE;
            g_indices[i].nIndex = 0;
            return (int32_t)i;
        }
    }
    return ERR_IDX;
}

static void free_index_pool(int32_t hidx) {
    if (hidx >= 0 && (uint32_t)hidx < MAX_INDEX_POOLS) {
        g_indices[hidx].in_use = FALSE;
        g_indices[hidx].nIndex = 0;
    }
}

static AVIINDEX *get_index_pool(int32_t hidx) {
    if (hidx < 0 || (uint32_t)hidx >= MAX_INDEX_POOLS) {
        return NULL;
    }
    if (!g_indices[hidx].in_use) {
        return NULL;
    }
    return &g_indices[hidx];
}

static AVI_FILE *get_file(int32_t hfile) {
    if (hfile < 0 || (uint32_t)hfile >= MAX_AVI_FILES) {
        return NULL;
    }
    if (!g_files[hfile].in_use) {
        return NULL;
    }
    return &g_files[hfile];
}

/* ---- Exported pool / scratch control ---- */

WASM_EXPORT void avifil_reset(void) {
    uint32_t i;
    for (i = 0; i < MAX_AVI_FILES; i++) {
        g_files[i].in_use = FALSE;
        g_files[i].idx_handle = ERR_IDX;
        g_files[i].stream_count = 0;
    }
    for (i = 0; i < MAX_INDEX_POOLS; i++) {
        g_indices[i].in_use = FALSE;
        g_indices[i].nIndex = 0;
    }
}

WASM_EXPORT BYTE *avifil_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t avifil_get_scratch_size(void) {
    return SCRATCH_BUFFER_SIZE;
}

/* ---- FOURCC / TWOCC helpers (public/sdk/inc/avifmt.h) ---- */

static int32_t hex_nibble(BYTE c) {
    if (c >= '0' && c <= '9') {
        return (int32_t)(c - '0');
    }
    if (c >= 'A' && c <= 'F') {
        return (int32_t)(c - 'A' + 10);
    }
    if (c >= 'a' && c <= 'f') {
        return (int32_t)(c - 'a' + 10);
    }
    return -1;
}

static BYTE to_hex_digit(BYTE v) {
    v &= 0x0Fu;
    return (BYTE)((v > 9u) ? (v - 10u + 'A') : (v + '0'));
}

WASM_EXPORT uint32_t avifil_make_fourcc(BYTE a, BYTE b, BYTE c, BYTE d) {
    return MAKE_FOURCC(a, b, c, d);
}

WASM_EXPORT uint32_t avifil_make_avickid(uint16_t tcc, BYTE stream) {
    BYTE hi = to_hex_digit((BYTE)((stream >> 4) & 0x0Fu));
    BYTE lo = to_hex_digit((BYTE)(stream & 0x0Fu));
    return (uint32_t)hi | ((uint32_t)lo << 8) | ((uint32_t)tcc << 16);
}

WASM_EXPORT uint32_t avifil_stream_from_fourcc(uint32_t fcc) {
    int32_t hi = hex_nibble((BYTE)(fcc & 0xFFu));
    int32_t lo = hex_nibble((BYTE)((fcc >> 8) & 0xFFu));
    if (hi < 0 || lo < 0) {
        return 0xFFFFu;
    }
    return (uint32_t)((hi << 4) + lo);
}

WASM_EXPORT uint16_t avifil_twocc_from_fourcc(uint32_t fcc) {
    return (uint16_t)((fcc >> 16) & 0xFFFFu);
}

WASM_EXPORT int32_t avifil_is_valid_stream_fourcc(uint32_t fcc) {
    if (hex_nibble((BYTE)(fcc & 0xFFu)) < 0) {
        return FALSE;
    }
    if (hex_nibble((BYTE)((fcc >> 8) & 0xFFu)) < 0) {
        return FALSE;
    }
    return TRUE;
}

/* ---- RIFF container validation and chunk walker ---- */

WASM_EXPORT int32_t avifil_validate_riff_header(
    const BYTE *buf,
    uint32_t len,
    uint32_t *out_riff_size)
{
    DWORD ckid, cksize, form_type;
    if (!buf || len < 12u) {
        return AVIERR_BADFORMAT;
    }
    ckid = read_le32(buf);
    cksize = read_le32(buf + 4);
    form_type = read_le32(buf + 8);
    if (ckid != FOURCC_RIFF || form_type != FORMTYPE_AVI) {
        return AVIERR_BADFORMAT;
    }
    if (cksize < 4u) {
        return AVIERR_BADFORMAT;
    }
    if (out_riff_size) {
        *out_riff_size = cksize;
    }
    return AVIERR_OK;
}

WASM_EXPORT int32_t avifil_walk_chunk(
    const BYTE *buf,
    uint32_t len,
    uint32_t offset,
    uint32_t limit,
    uint32_t *out_ckid,
    uint32_t *out_cksize,
    uint32_t *out_data_off,
    uint32_t *out_list_type,
    uint32_t *out_next_off)
{
    DWORD ckid, cksize, aligned, data_off, next_off;
    DWORD list_type = 0;

    if (!buf || limit > len) {
        limit = len;
    }
    if (!buf || offset > limit || (limit - offset) < 8u) {
        return AVIERR_NODATA;
    }
    ckid = read_le32(buf + offset);
    cksize = read_le32(buf + offset + 4u);
    data_off = offset + 8u;
    aligned = word_align(cksize);
    if (aligned < cksize) {
        /* 32-bit overflow on padding */
        return AVIERR_BADFORMAT;
    }
    if (aligned > (limit - data_off)) {
        return AVIERR_BADFORMAT;
    }
    if (ckid == FOURCC_LIST || ckid == FOURCC_RIFF) {
        if (cksize < 4u) {
            return AVIERR_BADFORMAT;
        }
        list_type = read_le32(buf + data_off);
    }
    next_off = data_off + aligned;

    if (out_ckid) {
        *out_ckid = ckid;
    }
    if (out_cksize) {
        *out_cksize = cksize;
    }
    if (out_data_off) {
        *out_data_off = data_off;
    }
    if (out_list_type) {
        *out_list_type = list_type;
    }
    if (out_next_off) {
        *out_next_off = next_off;
    }
    return AVIERR_OK;
}

WASM_EXPORT int32_t avifil_find_chunk(
    const BYTE *buf,
    uint32_t len,
    uint32_t start_off,
    uint32_t limit,
    uint32_t target_id,
    int32_t is_list,
    uint32_t *out_data_off,
    uint32_t *out_cksize)
{
    uint32_t off = start_off;
    while (off < limit) {
        uint32_t ckid = 0, cksize = 0, data_off = 0, list_type = 0, next_off = 0;
        HRESULT hr = avifil_walk_chunk(
            buf, len, off, limit,
            &ckid, &cksize, &data_off, &list_type, &next_off);
        if (hr != AVIERR_OK) {
            return hr;
        }
        if (is_list) {
            if (ckid == FOURCC_LIST && list_type == target_id) {
                if (out_data_off) {
                    *out_data_off = data_off;
                }
                if (out_cksize) {
                    *out_cksize = cksize;
                }
                return AVIERR_OK;
            }
        } else {
            if (ckid == target_id) {
                if (out_data_off) {
                    *out_data_off = data_off;
                }
                if (out_cksize) {
                    *out_cksize = cksize;
                }
                return AVIERR_OK;
            }
        }
        if (next_off <= off) {
            break;
        }
        off = next_off;
    }
    return AVIERR_NODATA;
}

/* ---- Index helpers (multimedia/media/avi/avifile/aviidx.cpp) ---- */

static LONG idx_first(const AVIINDEX *px, UINT stream) {
    LONG l;
    if (!px) {
        return ERR_IDX;
    }
    for (l = 0; l < px->nIndex; l++) {
        if (px->idx[l].stream == stream) {
            return l;
        }
    }
    return ERR_IDX;
}

static LONG idx_next(const AVIINDEX *px, LONG l, UINT f) {
    WORD bStream;
    if (!px || l < 0 || l >= px->nIndex) {
        return ERR_IDX;
    }
    bStream = px->idx[l].stream;
    for (l++; l < px->nIndex; l++) {
        if (px->idx[l].stream != bStream) {
            continue;
        }
        if (!f || (px->idx[l].flags & f)) {
            return l;
        }
    }
    return ERR_IDX;
}

static LONG idx_prev(const AVIINDEX *px, LONG l, UINT f) {
    WORD bStream;
    if (!px || l < 0 || l >= px->nIndex) {
        return ERR_IDX;
    }
    bStream = px->idx[l].stream;
    for (l--; l >= 0; l--) {
        if (px->idx[l].stream != bStream) {
            continue;
        }
        if (!f || (px->idx[l].flags & f)) {
            return l;
        }
    }
    return ERR_IDX;
}

static LONG idx_add_entry(
    AVIINDEX *px,
    DWORD ckid,
    DWORD dwFlags,
    DWORD dwChunkOffset,
    DWORD dwChunkLength,
    LONG lAdjust,
    BOOL fRle)
{
    LONG  lx;
    UINT  stream;
    DWORD offset;
    DWORD length;
    UINT  flags;
    int64_t adj_off;

    if (!px || px->nIndex >= (LONG)MAX_INDEX_ENTRIES) {
        return ERR_IDX;
    }

    adj_off = (int64_t)dwChunkOffset + (int64_t)lAdjust;
    if (adj_off < 0 || (uint64_t)adj_off >= (uint64_t)MAX_OFFSET) {
        return ERR_IDX;
    }
    offset = (DWORD)adj_off;
    length = dwChunkLength;
    if (ckid == LISTTYPE_AVIRECORD) {
        stream = STREAM_REC;
    } else {
        stream = avifil_stream_from_fourcc(ckid);
        if (stream >= MAX_STREAM) {
            return ERR_IDX;
        }
    }

    if (length >= MAX_LENGTH) {
        length = MAX_LENGTH - 1u;
    }

    flags = 0;
    if (dwFlags & AVIIF_KEYFRAME) {
        flags |= IDX_KEY;
    } else {
        flags |= IDX_NONKEY;
    }

    if (length == 0) {
        flags &= ~(IDX_NONKEY | IDX_KEY);
    }

    if (avifil_twocc_from_fourcc(ckid) == CKTYPE_PALCHANGE) {
        flags |= IDX_PAL;
        flags &= ~(IDX_NONKEY | IDX_KEY);
    }

    if (fRle && length > 0 && avifil_twocc_from_fourcc(ckid) == CKTYPE_DIBBITS) {
        flags |= IDX_KEY;
    }

    if (fRle && avifil_twocc_from_fourcc(ckid) == CKTYPE_RLEHALF) {
        flags |= IDX_HALF;
    }

    if (avifil_twocc_from_fourcc(ckid) == CKTYPE_WAVEBYTES) {
        flags |= (IDX_KEY | IDX_NONKEY);
    }

    lx = px->nIndex;
    px->idx[lx].flags  = (WORD)flags;
    px->idx[lx].stream = (WORD)stream;
    px->idx[lx].offset = offset;
    px->idx[lx].length = (LONG)length;
    px->nIndex++;
    return lx;
}

static void make_stream_index(
    AVIINDEX *px,
    STREAMINDEX *psx,
    UINT stream,
    LONG lStart,
    LONG lSampleSize)
{
    LONG lPos;
    LONG lx;

    if (lSampleSize != 0 && lStart < 0) {
        lStart = 0;
    }

    psx->stream         = stream;
    psx->flags          = 0;
    psx->lStart         = lStart;
    psx->lSampleSize    = lSampleSize;
    psx->lMaxSampleSize = 0;
    psx->lxStart        = idx_first(px, stream);
    psx->lx             = psx->lxStart;
    psx->lPos           = lStart;
    psx->lFrames        = 0;
    psx->lKeyFrames     = 0;
    psx->lPalFrames     = 0;
    psx->lNulFrames     = 0;

    lPos = lStart;
    for (lx = psx->lxStart; lx >= 0 && lx < px->nIndex; lx = idx_next(px, lx, 0)) {
        AVIIDX *e = &px->idx[lx];
        if (psx->lMaxSampleSize < e->length) {
            psx->lMaxSampleSize = e->length;
        }
        /* Ensure first sample is a key frame unless it is wave data. */
        if (lPos == 0 || (lPos >= 0 && lPos == psx->lStart)) {
            if ((e->flags & (IDX_KEY | IDX_NONKEY)) != (IDX_KEY | IDX_NONKEY)) {
                e->flags |= IDX_KEY;
                e->flags &= (WORD)(~IDX_NONKEY);
            }
        }
        psx->flags |= e->flags;
        if (e->flags & IDX_KEY) {
            psx->lKeyFrames++;
        }
        if (e->flags & IDX_PAL) {
            psx->lPalFrames++;
        }
        if (e->length == 0) {
            psx->lNulFrames++;
        }
        if (!(e->flags & IDX_NOTIME)) {
            if (lSampleSize > 0) {
                lPos += e->length / lSampleSize;
            } else {
                lPos++;
            }
        }
        psx->lFrames++;
    }
    psx->lEnd = lPos;
}

static BOOL stream_next(const AVIINDEX *px, const STREAMINDEX *psx, LONG *l_io, LONG *lpos_io, UINT flags) {
    WORD bStream = (WORD)psx->stream;
    LONG lSampleSize = psx->lSampleSize;
    LONG l = *l_io;
    LONG lPos = *lpos_io;

    if (!px || l < 0 || l >= px->nIndex) {
        return FALSE;
    }

    if (lSampleSize == 0) {
        lPos += 1;
        l++;
        for (; l < px->nIndex; l++) {
            if (px->idx[l].stream != bStream) {
                continue;
            }
            if (!flags || (px->idx[l].flags & flags)) {
                *l_io = l;
                *lpos_io = lPos;
                return TRUE;
            }
            if (!(px->idx[l].flags & IDX_NOTIME)) {
                lPos += 1;
            }
        }
    } else {
        lPos += px->idx[l].length / lSampleSize;
        l++;
        for (; l < px->nIndex; l++) {
            if (px->idx[l].stream != bStream) {
                continue;
            }
            if (!flags || (px->idx[l].flags & flags)) {
                *l_io = l;
                *lpos_io = lPos;
                return TRUE;
            }
            lPos += px->idx[l].length / lSampleSize;
        }
    }
    return FALSE;
}

static BOOL stream_prev(const AVIINDEX *px, const STREAMINDEX *psx, LONG *l_io, LONG *lpos_io, UINT flags) {
    WORD bStream = (WORD)psx->stream;
    LONG lSampleSize = psx->lSampleSize;
    LONG l = *l_io;
    LONG lPos = *lpos_io;

    if (!px || l < 0 || l >= px->nIndex) {
        return FALSE;
    }

    if (lSampleSize == 0) {
        for (l--; l >= 0; l--) {
            if (px->idx[l].stream != bStream) {
                continue;
            }
            if (!(px->idx[l].flags & IDX_NOTIME)) {
                lPos -= 1;
            }
            if (!flags || (px->idx[l].flags & flags)) {
                *l_io = l;
                *lpos_io = lPos;
                return TRUE;
            }
        }
    } else {
        for (l--; l >= 0; l--) {
            if (px->idx[l].stream != bStream) {
                continue;
            }
            lPos -= px->idx[l].length / lSampleSize;
            if (!flags || (px->idx[l].flags & flags)) {
                *l_io = l;
                *lpos_io = lPos;
                return TRUE;
            }
        }
    }
    return FALSE;
}

static LONG search_index(const AVIINDEX *px, STREAMINDEX *psx, LONG lPos, UINT uFlags, IDXPOS *pos) {
    LONG l;
    LONG lScan;
    LONG lFound;
    LONG lFoundPos;
    LONG lLen;
    UINT flags;

    if (!px || !psx) {
        return ERR_POS;
    }
    if (lPos < psx->lStart || lPos >= psx->lEnd) {
        return ERR_POS;
    }

    if (psx->lx != -1) {
        lScan = psx->lPos;
        l = psx->lx;
    } else {
        lScan = psx->lStart;
        l = idx_first(px, psx->stream);
        if (l < 0) {
            return ERR_POS;
        }
    }

    if (!(uFlags & FIND_DIR)) {
        uFlags |= FIND_PREV;
    }

    lLen = (psx->lSampleSize == 0) ? 1 : (px->idx[l].length / psx->lSampleSize);
    lFound = l;
    lFoundPos = lScan;

    if (lScan + lLen <= lPos) {
        while (lScan <= lPos) {
            lFound = l;
            lFoundPos = lScan;
            if (lScan == lPos) {
                break;
            }
            if (!stream_next(px, psx, &l, &lScan, IDX_KEY | IDX_NONKEY)) {
                break;
            }
        }
        if ((lScan > lPos) && !(uFlags & FIND_NEXT)) {
            lScan = lFoundPos;
            l = lFound;
        }
    } else if (lScan > lPos) {
        while (lScan >= lPos) {
            lFound = l;
            lFoundPos = lScan;
            if (lScan == lPos) {
                break;
            }
            if (!stream_prev(px, psx, &l, &lScan, IDX_KEY | IDX_NONKEY)) {
                break;
            }
        }
        if (uFlags & FIND_NEXT) {
            lScan = lFoundPos;
            l = lFound;
        }
    }

    psx->lx = l;
    psx->lPos = lScan;

    if (uFlags & FIND_TYPE) {
        flags = 0;
        switch (uFlags & FIND_TYPE) {
            case FIND_ANY:    flags = IDX_KEY | IDX_NONKEY; break;
            case FIND_FORMAT: flags = IDX_PAL;              break;
            case FIND_KEY:    flags = IDX_KEY;              break;
            default:          return ERR_POS;
        }
        if (!(px->idx[l].flags & flags)) {
            if (!(uFlags & FIND_NEXT)) {
                if (!stream_prev(px, psx, &l, &lScan, flags)) {
                    return ERR_POS;
                }
            } else {
                if (!stream_next(px, psx, &l, &lScan, flags)) {
                    return ERR_POS;
                }
            }
        }
    }

    if (!pos) {
        return lScan;
    }

    if (psx->lSampleSize != 0) {
        lLen = px->idx[l].length;
        if (lLen == (LONG)(MAX_LENGTH - 1u)) {
            lLen = 0x7FFFFFFF;
        }
        if (psx->lSampleSize > 1) {
            lLen /= psx->lSampleSize;
        }
    } else {
        lLen = 1;
    }

    pos->lx      = l;
    pos->lPos    = lScan;
    pos->lSize   = lLen;
    pos->lOffset = (LONG)px->idx[l].offset;
    pos->lLength = px->idx[l].length;

    if ((uFlags & FIND_TYPE) == 0) {
        if (lPos < lScan || lPos >= lScan + lLen) {
            pos->lOffset = -1;
            pos->lLength = 0;
            pos->lSize   = 0;
            pos->lPos    = lPos;
        } else if (psx->lSampleSize > 0) {
            LONG delta = lPos - lScan;
            pos->lOffset += delta * psx->lSampleSize;
            pos->lLength -= delta * psx->lSampleSize;
            pos->lSize   -= delta;
            pos->lPos     = lPos;
        }
    }
    return pos->lPos;
}

/* ---- Standalone index pool API ---- */

WASM_EXPORT int32_t avifil_idx_create(void) {
    return alloc_index_pool();
}

WASM_EXPORT void avifil_idx_free(int32_t hidx) {
    free_index_pool(hidx);
}

WASM_EXPORT int32_t avifil_idx_add_file_index(
    int32_t hidx,
    const BYTE *raw_idx1,
    uint32_t count,
    int32_t adjust,
    int32_t f_rle)
{
    AVIINDEX *px = get_index_pool(hidx);
    uint32_t i;
    int32_t added = 0;
    if (!px || !raw_idx1) {
        return ERR_IDX;
    }
    for (i = 0; i < count; i++) {
        const BYTE *e = raw_idx1 + i * AVI_INDEX_ENTRY_SIZE;
        DWORD ckid   = read_le32(e);
        DWORD flags  = read_le32(e + 4);
        DWORD offset = read_le32(e + 8);
        DWORD length = read_le32(e + 12);
        if (idx_add_entry(px, ckid, flags, offset, length, adjust, f_rle ? TRUE : FALSE) < 0) {
            break;
        }
        added++;
    }
    return added;
}

WASM_EXPORT int32_t avifil_idx_count(int32_t hidx) {
    const AVIINDEX *px = get_index_pool(hidx);
    if (!px) {
        return ERR_IDX;
    }
    return px->nIndex;
}

/* ---- BITMAPINFOHEADER validation (avifile.cpp) ---- */

WASM_EXPORT int32_t avifil_validate_bitmapinfoheader(const BYTE *buf, uint32_t size) {
    DWORD biSize;
    int32_t biWidth, biHeight;
    WORD biPlanes, biBitCount;
    if (!buf || size < BITMAPINFOHEADER_SIZE) {
        return FALSE;
    }
    biSize = read_le32(buf);
    if (biSize < BITMAPINFOHEADER_SIZE || biSize > size) {
        return FALSE;
    }
    biWidth = read_i32_le(buf + 4);
    biHeight = read_i32_le(buf + 8);
    biPlanes = read_le16(buf + 12);
    biBitCount = read_le16(buf + 14);
    if (biWidth <= 0 || biHeight == 0) {
        return FALSE;
    }
    if (biPlanes != 1u) {
        return FALSE;
    }
    if (biBitCount != 1u && biBitCount != 4u && biBitCount != 8u &&
        biBitCount != 16u && biBitCount != 24u && biBitCount != 32u &&
        biBitCount != 0u) {
        return FALSE;
    }
    return TRUE;
}

static BOOL is_rect_bogus(const AVI_RECT *rc, DWORD width, DWORD height, const BYTE *bi) {
    if (!rc) {
        return TRUE;
    }
    if (rc->left == 0 && rc->top == 0 && rc->right == 0 && rc->bottom == 0) {
        return TRUE;
    }
    if (rc->right <= rc->left || rc->bottom <= rc->top) {
        return TRUE;
    }
    if (width > 0 && height > 0) {
        if ((DWORD)rc->right > width * 2u || (DWORD)rc->bottom > height * 2u) {
            return TRUE;
        }
    }
    (void)bi;
    return FALSE;
}

/* ---- Index scanning inside LIST "movi" (fallback when idx1 absent) ---- */

static void scan_movi_chunks(
    const BYTE *buf,
    uint32_t file_len,
    uint32_t start_off,
    uint32_t limit,
    AVIINDEX *px)
{
    uint32_t off = start_off;
    while (off < limit && px->nIndex < (LONG)MAX_INDEX_ENTRIES) {
        uint32_t ckid = 0, cksize = 0, data_off = 0, list_type = 0, next_off = 0;
        if (avifil_walk_chunk(buf, file_len, off, limit,
                              &ckid, &cksize, &data_off, &list_type, &next_off) != AVIERR_OK) {
            break;
        }
        if (ckid == FOURCC_LIST && list_type == LISTTYPE_AVIRECORD) {
            idx_add_entry(px, LISTTYPE_AVIRECORD, AVIIF_LIST, off, cksize, 0, FALSE);
            scan_movi_chunks(buf, file_len, data_off + 4u, next_off, px);
        } else if (ckid != FOURCC_LIST && ckid != CKID_AVIPADDING) {
            if (avifil_is_valid_stream_fourcc(ckid)) {
                TWOCC tcc = avifil_twocc_from_fourcc(ckid);
                DWORD flags = 0;
                if (tcc == CKTYPE_DIBBITS || tcc == CKTYPE_WAVEBYTES) {
                    flags = AVIIF_KEYFRAME;
                } else if (tcc == CKTYPE_PALCHANGE) {
                    flags = AVIIF_NOTIME;
                }
                idx_add_entry(px, ckid, flags, off, cksize, 0, FALSE);
            }
        }
        if (next_off <= off) {
            break;
        }
        off = next_off;
    }
}

/* ---- Container open / close (multimedia/media/avi/avifile/avifile.cpp) ---- */

WASM_EXPORT int32_t avifil_open(const BYTE *buf, uint32_t len) {
    int32_t hfile = -1;
    int32_t hidx = -1;
    uint32_t i;
    DWORD riff_size = 0;
    DWORD riff_limit;
    uint32_t hdrl_data_off = 0, hdrl_size = 0, hdrl_limit;
    uint32_t avih_data_off = 0, avih_size = 0;
    uint32_t movi_data_off = 0, movi_size = 0, movi_limit;
    uint32_t idx1_data_off = 0, idx1_size = 0;
    uint32_t off;
    uint32_t stream_idx;
    AVI_FILE *pf;
    AVIINDEX *px;
    HRESULT hr;

    hr = avifil_validate_riff_header(buf, len, &riff_size);
    if (hr != AVIERR_OK) {
        return hr;
    }

    riff_limit = riff_size + 8u;
    if (riff_limit < riff_size || riff_limit > len) {
        riff_limit = len;
    }

    for (i = 0; i < MAX_AVI_FILES; i++) {
        if (!g_files[i].in_use) {
            hfile = (int32_t)i;
            break;
        }
    }
    if (hfile < 0) {
        return AVIERR_MEMORY;
    }

    hidx = alloc_index_pool();
    if (hidx < 0) {
        return AVIERR_MEMORY;
    }

    pf = &g_files[hfile];
    avi_memset(pf, 0, (uint32_t)sizeof(AVI_FILE));
    pf->in_use = TRUE;
    pf->idx_handle = hidx;
    pf->riff_size = riff_size;
    pf->file_len = len;
    px = get_index_pool(hidx);

    /* Locate LIST 'hdrl' */
    if (avifil_find_chunk(buf, len, 12u, riff_limit, LISTTYPE_AVIHEADER, TRUE,
                          &hdrl_data_off, &hdrl_size) != AVIERR_OK) {
        free_index_pool(hidx);
        pf->in_use = FALSE;
        return AVIERR_BADFORMAT;
    }
    pf->header_size = hdrl_size + 8u;
    hdrl_limit = hdrl_data_off + word_align(hdrl_size);
    if (hdrl_limit > riff_limit) {
        hdrl_limit = riff_limit;
    }

    /* Locate 'avih' inside LIST 'hdrl' */
    if (avifil_find_chunk(buf, len, hdrl_data_off + 4u, hdrl_limit, CKID_AVIMAINHDR, FALSE,
                          &avih_data_off, &avih_size) != AVIERR_OK) {
        free_index_pool(hidx);
        pf->in_use = FALSE;
        return AVIERR_BADFORMAT;
    }
    {
        const BYTE *p = buf + avih_data_off;
        DWORD copy_sz = avih_size;
        BYTE tmp[MAIN_AVI_HEADER_SIZE];
        avi_memset(tmp, 0, MAIN_AVI_HEADER_SIZE);
        if (copy_sz > MAIN_AVI_HEADER_SIZE) {
            copy_sz = MAIN_AVI_HEADER_SIZE;
        }
        avi_memcpy(tmp, p, copy_sz);
        pf->avihdr.dwMicroSecPerFrame    = read_le32(tmp + 0);
        pf->avihdr.dwMaxBytesPerSec      = read_le32(tmp + 4);
        pf->avihdr.dwPaddingGranularity  = read_le32(tmp + 8);
        pf->avihdr.dwFlags               = read_le32(tmp + 12);
        pf->avihdr.dwTotalFrames         = read_le32(tmp + 16);
        pf->avihdr.dwInitialFrames       = read_le32(tmp + 20);
        pf->avihdr.dwStreams             = read_le32(tmp + 24);
        pf->avihdr.dwSuggestedBufferSize = read_le32(tmp + 28);
        pf->avihdr.dwWidth               = read_le32(tmp + 32);
        pf->avihdr.dwHeight              = read_le32(tmp + 36);
        pf->avihdr.dwReserved[0]         = read_le32(tmp + 40);
        pf->avihdr.dwReserved[1]         = read_le32(tmp + 44);
        pf->avihdr.dwReserved[2]         = read_le32(tmp + 48);
        pf->avihdr.dwReserved[3]         = read_le32(tmp + 52);
    }

    if (pf->avihdr.dwStreams > MAX_STREAMS_PER_FILE) {
        free_index_pool(hidx);
        pf->in_use = FALSE;
        return AVIERR_BADFORMAT;
    }

    /* Walk LIST 'strl' chunks inside LIST 'hdrl' */
    off = hdrl_data_off + 4u;
    stream_idx = 0;
    while (off < hdrl_limit && stream_idx < pf->avihdr.dwStreams) {
        uint32_t ckid = 0, cksize = 0, data_off = 0, list_type = 0, next_off = 0;
        if (avifil_walk_chunk(buf, len, off, hdrl_limit,
                              &ckid, &cksize, &data_off, &list_type, &next_off) != AVIERR_OK) {
            free_index_pool(hidx);
            pf->in_use = FALSE;
            return AVIERR_BADFORMAT;
        }
        if (ckid == FOURCC_LIST && list_type == LISTTYPE_STREAMHEADER) {
            AVI_STREAM *ps = &pf->streams[stream_idx];
            uint32_t sub_off = data_off + 4u;
            uint32_t sub_limit = next_off;
            BOOL saw_strh = FALSE;

            ps->dwQuality = ICQUALITY_DEFAULT;

            while (sub_off < sub_limit) {
                uint32_t sckid = 0, scksize = 0, sdata_off = 0, slist_type = 0, snext_off = 0;
                if (avifil_walk_chunk(buf, len, sub_off, sub_limit,
                                      &sckid, &scksize, &sdata_off, &slist_type, &snext_off) != AVIERR_OK) {
                    free_index_pool(hidx);
                    pf->in_use = FALSE;
                    return AVIERR_BADFORMAT;
                }
                if (sckid == CKID_STREAMHEADER) {
                    BYTE sh[AVI_STREAM_HEADER_SIZE];
                    DWORD copy_sz = scksize;
                    avi_memset(sh, 0, AVI_STREAM_HEADER_SIZE);
                    if (copy_sz > AVI_STREAM_HEADER_SIZE) {
                        copy_sz = AVI_STREAM_HEADER_SIZE;
                    }
                    avi_memcpy(sh, buf + sdata_off, copy_sz);
                    ps->fccType               = read_le32(sh + 0);
                    ps->fccHandler            = read_le32(sh + 4);
                    ps->dwFlags               = read_le32(sh + 8);
                    ps->wPriority             = read_le16(sh + 12);
                    ps->wLanguage             = read_le16(sh + 14);
                    ps->dwInitialFrames       = read_le32(sh + 16);
                    ps->dwScale               = read_le32(sh + 20);
                    ps->dwRate                = read_le32(sh + 24);
                    ps->dwStart               = read_le32(sh + 28);
                    ps->dwLength              = read_le32(sh + 32);
                    ps->dwSuggestedBufferSize = read_le32(sh + 36);
                    ps->dwQuality             = (copy_sz >= 44u) ? read_le32(sh + 40) : ICQUALITY_DEFAULT;
                    ps->dwSampleSize          = read_le32(sh + 44);
                    /* Convert on-disk 16-bit RECT to 32-bit AVI_RECT */
                    ps->rcFrame.left          = (LONG)read_i16_le(sh + 48);
                    ps->rcFrame.top           = (LONG)read_i16_le(sh + 50);
                    ps->rcFrame.right         = (LONG)read_i16_le(sh + 52);
                    ps->rcFrame.bottom        = (LONG)read_i16_le(sh + 54);
                    saw_strh = TRUE;
                    if (ps->fccType == STREAMTYPE_VIDEO &&
                        (ps->fccHandler == COMPTYPE_RLE || ps->fccHandler == COMPTYPE_RLE0)) {
                        pf->is_rle = TRUE;
                    }
                } else if (sckid == CKID_STREAMFORMAT && ps->cbFormat == 0) {
                    DWORD copy_sz = scksize;
                    if (copy_sz > MAX_FORMAT_BYTES) {
                        copy_sz = MAX_FORMAT_BYTES;
                    }
                    avi_memcpy(ps->format, buf + sdata_off, copy_sz);
                    ps->cbFormat = copy_sz;
                    if (ps->fccType == STREAMTYPE_VIDEO &&
                        avifil_validate_bitmapinfoheader(ps->format, ps->cbFormat)) {
                        DWORD biCompression = read_le32(ps->format + 16);
                        WORD biBitCount = read_le16(ps->format + 14);
                        DWORD biClrUsed = read_le32(ps->format + 32);
                        int32_t biWidth = read_i32_le(ps->format + 4);
                        int32_t biHeight = read_i32_le(ps->format + 8);
                        if (biClrUsed == 0 && biBitCount <= 8u) {
                            write_le32(ps->format + 32, (1u << biBitCount));
                        }
                        if (is_rect_bogus(&ps->rcFrame, pf->avihdr.dwWidth, pf->avihdr.dwHeight, ps->format)) {
                            ps->rcFrame.left = 0;
                            ps->rcFrame.top = 0;
                            ps->rcFrame.right = biWidth;
                            ps->rcFrame.bottom = (biHeight < 0) ? -biHeight : biHeight;
                        }
                        if (biCompression == BI_RGB && biBitCount == 8u) {
                            if (ps->fccHandler == COMPTYPE_RLE0 || ps->fccHandler == COMPTYPE_RLE) {
                                write_le32(ps->format + 16, BI_RLE8);
                            }
                        }
                        if ((ps->fccHandler == COMPTYPE_NONE || ps->fccHandler == 0) &&
                            biCompression == BI_RGB) {
                            ps->fccHandler = COMPTYPE_DIB;
                        }
                    }
                } else if (sckid == CKID_STREAMNAME) {
                    DWORD copy_sz = scksize;
                    if (copy_sz >= MAX_STREAM_NAME) {
                        copy_sz = MAX_STREAM_NAME - 1u;
                    }
                    avi_memcpy(ps->szName, buf + sdata_off, copy_sz);
                    ps->szName[copy_sz] = 0;
                }
                if (snext_off <= sub_off) {
                    break;
                }
                sub_off = snext_off;
            }
            if (saw_strh) {
                stream_idx++;
            }
        }
        if (next_off <= off) {
            break;
        }
        off = next_off;
    }
    pf->stream_count = stream_idx;

    /* Locate LIST 'movi' */
    if (avifil_find_chunk(buf, len, hdrl_limit, riff_limit, LISTTYPE_AVIMOVIE, TRUE,
                          &movi_data_off, &movi_size) != AVIERR_OK) {
        free_index_pool(hidx);
        pf->in_use = FALSE;
        return AVIERR_BADFORMAT;
    }
    pf->movi_offset = movi_data_off - 8u;
    pf->movi_data_offset = movi_data_off;
    pf->movi_size = movi_size;
    movi_limit = movi_data_off + word_align(movi_size);
    if (movi_limit > riff_limit) {
        movi_limit = riff_limit;
    }

    /* Locate optional 'idx1' index chunk; scan 'movi' if absent */
    if (avifil_find_chunk(buf, len, movi_limit, riff_limit, CKID_AVINEWINDEX, FALSE,
                          &idx1_data_off, &idx1_size) == AVIERR_OK &&
        idx1_size >= AVI_INDEX_ENTRY_SIZE) {
        uint32_t entry_count = idx1_size / AVI_INDEX_ENTRY_SIZE;
        int32_t lAdjust;
        DWORD first_off = read_le32(buf + idx1_data_off + 8u);

        if (pf->avihdr.dwFlags & AVIF_MUSTUSEINDEX) {
            lAdjust = (int32_t)movi_data_off;
        } else {
            /* NT 5.1 ReadInIndex: auto-detect relative vs absolute offsets */
            lAdjust = (int32_t)(movi_data_off + 4u) - (int32_t)first_off;
        }

        avifil_idx_add_file_index(hidx, buf + idx1_data_off, entry_count, lAdjust, pf->is_rle);
        pf->used_idx1 = TRUE;
    } else {
        scan_movi_chunks(buf, len, movi_data_off + 4u, movi_limit, px);
        pf->used_idx1 = FALSE;
    }

    if (px->nIndex == 0) {
        free_index_pool(hidx);
        pf->in_use = FALSE;
        return AVIERR_BADFORMAT;
    }

    /* Build per-stream indices (MakeStreamIndex) */
    for (i = 0; i < pf->stream_count; i++) {
        AVI_STREAM *ps = &pf->streams[i];
        make_stream_index(px, &ps->sx, i, (LONG)ps->dwStart, (LONG)ps->dwSampleSize);
        if (ps->sx.lEnd > (LONG)ps->dwStart) {
            DWORD computed_len = (DWORD)(ps->sx.lEnd - (LONG)ps->dwStart);
            if (ps->dwLength == 0) {
                ps->dwLength = computed_len;
            }
        }
    }

    /* Compute dwSuggestedBufferSize for interleaved files (avifile.cpp) */
    if (pf->avihdr.dwFlags & AVIF_ISINTERLEAVED) {
        LONG l;
        DWORD max_rec = 0;
        for (l = idx_first(px, STREAM_REC); l != ERR_IDX; l = idx_next(px, l, 0)) {
            if (px->idx[l].length > 0 && (DWORD)px->idx[l].length > max_rec) {
                max_rec = (DWORD)px->idx[l].length;
            }
        }
        if (max_rec > 0) {
            pf->avihdr.dwSuggestedBufferSize = max_rec;
        }
    }

    return hfile;
}

WASM_EXPORT void avifil_close(int32_t hfile) {
    AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return;
    }
    free_index_pool(pf->idx_handle);
    pf->idx_handle = ERR_IDX;
    pf->in_use = FALSE;
    pf->stream_count = 0;
}

/* ---- File / stream info getters ---- */

WASM_EXPORT int32_t avifil_get_stream_count(int32_t hfile) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    return (int32_t)pf->stream_count;
}

WASM_EXPORT int32_t avifil_get_movi_offset(int32_t hfile) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    return (int32_t)pf->movi_offset;
}

WASM_EXPORT int32_t avifil_get_movi_size(int32_t hfile) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    return (int32_t)pf->movi_size;
}

WASM_EXPORT int32_t avifil_get_index_count(int32_t hfile) {
    const AVI_FILE *pf = get_file(hfile);
    const AVIINDEX *px;
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    px = get_index_pool(pf->idx_handle);
    if (!px) {
        return 0;
    }
    return px->nIndex;
}

WASM_EXPORT int32_t avifil_used_idx1(int32_t hfile) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    return pf->used_idx1 ? 1 : 0;
}

WASM_EXPORT int32_t avifil_get_main_header(int32_t hfile, BYTE *out_buf, uint32_t out_size) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    if (!out_buf || out_size < MAIN_AVI_HEADER_SIZE) {
        return AVIERR_BADSIZE;
    }
    write_le32(out_buf + 0,  pf->avihdr.dwMicroSecPerFrame);
    write_le32(out_buf + 4,  pf->avihdr.dwMaxBytesPerSec);
    write_le32(out_buf + 8,  pf->avihdr.dwPaddingGranularity);
    write_le32(out_buf + 12, pf->avihdr.dwFlags);
    write_le32(out_buf + 16, pf->avihdr.dwTotalFrames);
    write_le32(out_buf + 20, pf->avihdr.dwInitialFrames);
    write_le32(out_buf + 24, pf->avihdr.dwStreams);
    write_le32(out_buf + 28, pf->avihdr.dwSuggestedBufferSize);
    write_le32(out_buf + 32, pf->avihdr.dwWidth);
    write_le32(out_buf + 36, pf->avihdr.dwHeight);
    write_le32(out_buf + 40, pf->avihdr.dwReserved[0]);
    write_le32(out_buf + 44, pf->avihdr.dwReserved[1]);
    write_le32(out_buf + 48, pf->avihdr.dwReserved[2]);
    write_le32(out_buf + 52, pf->avihdr.dwReserved[3]);
    return AVIERR_OK;
}

WASM_EXPORT int32_t avifil_get_file_info(int32_t hfile, BYTE *out_buf, uint32_t out_size) {
    const AVI_FILE *pf = get_file(hfile);
    DWORD scale = 1u, rate = 1u;
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    if (!out_buf || out_size < AVI_FILE_INFO_SIZE) {
        return AVIERR_BADSIZE;
    }
    avi_memset(out_buf, 0, AVI_FILE_INFO_SIZE);
    if (pf->avihdr.dwMicroSecPerFrame > 0) {
        scale = pf->avihdr.dwMicroSecPerFrame;
        rate = 1000000u;
    }
    write_le32(out_buf + 0,  pf->avihdr.dwMaxBytesPerSec);
    write_le32(out_buf + 4,  pf->avihdr.dwFlags);
    write_le32(out_buf + 8,  0u); /* dwCaps */
    write_le32(out_buf + 12, pf->stream_count);
    write_le32(out_buf + 16, pf->avihdr.dwSuggestedBufferSize);
    write_le32(out_buf + 20, pf->avihdr.dwWidth);
    write_le32(out_buf + 24, pf->avihdr.dwHeight);
    write_le32(out_buf + 28, scale);
    write_le32(out_buf + 32, rate);
    write_le32(out_buf + 36, pf->avihdr.dwTotalFrames);
    write_le32(out_buf + 40, 0u); /* dwEditCount */
    /* szFileType[64] = "AVI File" */
    out_buf[44] = 'A'; out_buf[45] = 'V'; out_buf[46] = 'I'; out_buf[47] = ' ';
    out_buf[48] = 'F'; out_buf[49] = 'i'; out_buf[50] = 'l'; out_buf[51] = 'e';
    return AVIERR_OK;
}

WASM_EXPORT int32_t avifil_get_stream_info(
    int32_t hfile,
    uint32_t stream_idx,
    BYTE *out_buf,
    uint32_t out_size)
{
    const AVI_FILE *pf = get_file(hfile);
    const AVI_STREAM *ps;
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    if (stream_idx >= pf->stream_count) {
        return AVIERR_NODATA;
    }
    if (!out_buf || out_size < AVI_STREAM_INFO_SIZE) {
        return AVIERR_BADSIZE;
    }
    ps = &pf->streams[stream_idx];
    avi_memset(out_buf, 0, AVI_STREAM_INFO_SIZE);
    write_le32(out_buf + 0,  ps->fccType);
    write_le32(out_buf + 4,  ps->fccHandler);
    write_le32(out_buf + 8,  ps->dwFlags);
    write_le32(out_buf + 12, ps->dwCaps);
    write_le16(out_buf + 16, ps->wPriority);
    write_le16(out_buf + 18, ps->wLanguage);
    write_le32(out_buf + 20, ps->dwScale);
    write_le32(out_buf + 24, ps->dwRate);
    write_le32(out_buf + 28, ps->dwStart);
    write_le32(out_buf + 32, ps->dwLength);
    write_le32(out_buf + 36, ps->dwInitialFrames);
    write_le32(out_buf + 40, ps->dwSuggestedBufferSize);
    write_le32(out_buf + 44, ps->dwQuality);
    write_le32(out_buf + 48, ps->dwSampleSize);
    write_le32(out_buf + 52, (DWORD)ps->rcFrame.left);
    write_le32(out_buf + 56, (DWORD)ps->rcFrame.top);
    write_le32(out_buf + 60, (DWORD)ps->rcFrame.right);
    write_le32(out_buf + 64, (DWORD)ps->rcFrame.bottom);
    write_le32(out_buf + 68, ps->dwEditCount);
    write_le32(out_buf + 72, ps->dwFormatChangeCount);
    avi_memcpy(out_buf + 76, ps->szName, MAX_STREAM_NAME);
    return AVIERR_OK;
}

WASM_EXPORT int32_t avifil_get_stream_format(
    int32_t hfile,
    uint32_t stream_idx,
    BYTE *out_buf,
    uint32_t out_size,
    uint32_t *out_copied)
{
    const AVI_FILE *pf = get_file(hfile);
    const AVI_STREAM *ps;
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    if (stream_idx >= pf->stream_count) {
        return AVIERR_NODATA;
    }
    ps = &pf->streams[stream_idx];
    if (out_copied) {
        *out_copied = ps->cbFormat;
    }
    if (!out_buf) {
        return AVIERR_OK;
    }
    if (out_size < ps->cbFormat) {
        avi_memcpy(out_buf, ps->format, out_size);
        return AVIERR_BUFFERTOOSMALL;
    }
    avi_memcpy(out_buf, ps->format, ps->cbFormat);
    return AVIERR_OK;
}

/* ---- Stream metrics ---- */

WASM_EXPORT int32_t avifil_stream_start(int32_t hfile, uint32_t stream_idx) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf || stream_idx >= pf->stream_count) {
        return -1;
    }
    return (int32_t)pf->streams[stream_idx].dwStart;
}

WASM_EXPORT int32_t avifil_stream_length(int32_t hfile, uint32_t stream_idx) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf || stream_idx >= pf->stream_count) {
        return -1;
    }
    return (int32_t)pf->streams[stream_idx].dwLength;
}

WASM_EXPORT int32_t avifil_stream_keyframe_count(int32_t hfile, uint32_t stream_idx) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf || stream_idx >= pf->stream_count) {
        return -1;
    }
    return pf->streams[stream_idx].sx.lKeyFrames;
}

WASM_EXPORT int32_t avifil_stream_pal_count(int32_t hfile, uint32_t stream_idx) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf || stream_idx >= pf->stream_count) {
        return -1;
    }
    return pf->streams[stream_idx].sx.lPalFrames;
}

WASM_EXPORT int32_t avifil_stream_nul_count(int32_t hfile, uint32_t stream_idx) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf || stream_idx >= pf->stream_count) {
        return -1;
    }
    return pf->streams[stream_idx].sx.lNulFrames;
}

WASM_EXPORT int32_t avifil_stream_max_sample_size(int32_t hfile, uint32_t stream_idx) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf || stream_idx >= pf->stream_count) {
        return -1;
    }
    return pf->streams[stream_idx].sx.lMaxSampleSize;
}

/* ---- Index traversal & keyframe search ---- */

WASM_EXPORT int32_t avifil_index_first(int32_t hfile, uint32_t stream_idx) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return ERR_IDX;
    }
    return idx_first(get_index_pool(pf->idx_handle), stream_idx);
}

WASM_EXPORT int32_t avifil_index_next(int32_t hfile, int32_t lx, uint32_t flags) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return ERR_IDX;
    }
    return idx_next(get_index_pool(pf->idx_handle), lx, flags);
}

WASM_EXPORT int32_t avifil_index_prev(int32_t hfile, int32_t lx, uint32_t flags) {
    const AVI_FILE *pf = get_file(hfile);
    if (!pf) {
        return ERR_IDX;
    }
    return idx_prev(get_index_pool(pf->idx_handle), lx, flags);
}

WASM_EXPORT int32_t avifil_index_get_entry(
    int32_t hfile,
    int32_t lx,
    uint32_t *out_offset,
    uint32_t *out_length,
    uint32_t *out_stream,
    uint32_t *out_flags)
{
    const AVI_FILE *pf = get_file(hfile);
    const AVIINDEX *px;
    if (!pf) {
        return AVIERR_BADHANDLE;
    }
    px = get_index_pool(pf->idx_handle);
    if (!px || lx < 0 || lx >= px->nIndex) {
        return AVIERR_BADPARAM;
    }
    if (out_offset) {
        *out_offset = px->idx[lx].offset;
    }
    if (out_length) {
        *out_length = (uint32_t)px->idx[lx].length;
    }
    if (out_stream) {
        *out_stream = px->idx[lx].stream;
    }
    if (out_flags) {
        *out_flags = px->idx[lx].flags;
    }
    return AVIERR_OK;
}

WASM_EXPORT int32_t avifil_stream_find_sample(
    int32_t hfile,
    uint32_t stream_idx,
    int32_t lPos,
    uint32_t uFlags)
{
    AVI_FILE *pf = get_file(hfile);
    AVIINDEX *px;
    STREAMINDEX *psx;

    if (!pf || stream_idx >= pf->stream_count) {
        return ERR_POS;
    }
    px = get_index_pool(pf->idx_handle);
    psx = &pf->streams[stream_idx].sx;
    if (!px || lPos < psx->lStart || lPos >= psx->lEnd) {
        return ERR_POS;
    }

    if ((uFlags & FIND_RET) == FIND_POS) {
        switch (uFlags & FIND_TYPE) {
            case FIND_FORMAT:
                if (psx->lPalFrames == 0) {
                    if ((uFlags & FIND_NEXT) && lPos > psx->lStart) {
                        return ERR_POS;
                    }
                    return psx->lStart;
                }
                break;
            case FIND_ANY:
                if (psx->lNulFrames == 0) {
                    return lPos;
                }
                break;
            case FIND_KEY:
                if (psx->lKeyFrames == psx->lFrames) {
                    return lPos;
                }
                break;
            default:
                return lPos;
        }
        return search_index(px, psx, lPos, uFlags, NULL);
    }

    {
        IDXPOS pos;
        if (search_index(px, psx, lPos, uFlags, &pos) == ERR_POS) {
            return ERR_POS;
        }
        switch (uFlags & FIND_RET) {
            case FIND_OFFSET: return pos.lOffset + 8;
            case FIND_LENGTH: return pos.lLength;
            case FIND_SIZE:   return pos.lSize;
            case FIND_INDEX:  return pos.lx;
            default:          return pos.lPos;
        }
    }
}

WASM_EXPORT int32_t avifil_stream_read_sample_bounds(
    int32_t hfile,
    uint32_t stream_idx,
    int32_t lPos,
    uint32_t *out_data_off,
    uint32_t *out_length)
{
    AVI_FILE *pf = get_file(hfile);
    AVIINDEX *px;
    STREAMINDEX *psx;
    IDXPOS pos;

    if (!pf || stream_idx >= pf->stream_count) {
        return AVIERR_BADPARAM;
    }
    px = get_index_pool(pf->idx_handle);
    psx = &pf->streams[stream_idx].sx;
    if (!px || search_index(px, psx, lPos, FIND_PREV, &pos) == ERR_POS) {
        return AVIERR_NODATA;
    }
    if (pos.lOffset < 0 || pos.lLength < 0) {
        return AVIERR_NODATA;
    }
    if ((uint32_t)pos.lOffset + 8u > pf->file_len) {
        return AVIERR_BADFORMAT;
    }
    if (out_data_off) {
        *out_data_off = (uint32_t)pos.lOffset + 8u;
    }
    if (out_length) {
        *out_length = (uint32_t)pos.lLength;
    }
    return AVIERR_OK;
}

/* ---- Time <-> sample conversion (multimedia/media/avi/avifile/avilib.cpp) ---- */

WASM_EXPORT int32_t avifil_time_to_sample_raw(
    int32_t lTime,
    uint32_t dwScale,
    uint32_t dwRate,
    uint32_t dwStart,
    uint32_t dwLength)
{
    LONG lSample;
    LONG lEnd = (LONG)(dwStart + dwLength);

    if (lTime < 0) {
        return -1;
    }
    if (dwScale == 0 || dwRate == 0) {
        return lTime;
    }
    if ((dwRate / dwScale) < 1000u) {
        lSample = avifil_muldivrd32(lTime, (int32_t)dwRate, (int32_t)(dwScale * 1000u));
    } else {
        lSample = avifil_muldivru32(lTime, (int32_t)dwRate, (int32_t)(dwScale * 1000u));
    }
    if (lSample < (LONG)dwStart) {
        lSample = (LONG)dwStart;
    }
    if (lSample > lEnd) {
        lSample = lEnd;
    }
    return lSample;
}

WASM_EXPORT int32_t avifil_sample_to_time_raw(
    int32_t lSample,
    uint32_t dwScale,
    uint32_t dwRate,
    uint32_t dwStart,
    uint32_t dwLength)
{
    LONG lEnd = (LONG)(dwStart + dwLength);

    if (dwRate == 0 || dwScale == 0) {
        return lSample;
    }
    if (lSample < (LONG)dwStart) {
        lSample = (LONG)dwStart;
    }
    if (lSample > lEnd) {
        lSample = lEnd;
    }
    if ((dwRate / dwScale) < 1000u) {
        return avifil_muldivrd32(lSample, (int32_t)(dwScale * 1000u), (int32_t)dwRate);
    }
    return avifil_muldivru32(lSample, (int32_t)(dwScale * 1000u), (int32_t)dwRate);
}

WASM_EXPORT int32_t avifil_stream_time_to_sample(
    int32_t hfile,
    uint32_t stream_idx,
    int32_t lTime)
{
    const AVI_FILE *pf = get_file(hfile);
    const AVI_STREAM *ps;
    if (!pf || stream_idx >= pf->stream_count) {
        return -1;
    }
    ps = &pf->streams[stream_idx];
    return avifil_time_to_sample_raw(lTime, ps->dwScale, ps->dwRate, ps->dwStart, ps->dwLength);
}

WASM_EXPORT int32_t avifil_stream_sample_to_time(
    int32_t hfile,
    uint32_t stream_idx,
    int32_t lSample)
{
    const AVI_FILE *pf = get_file(hfile);
    const AVI_STREAM *ps;
    if (!pf || stream_idx >= pf->stream_count) {
        return -1;
    }
    ps = &pf->streams[stream_idx];
    return avifil_sample_to_time_raw(lSample, ps->dwScale, ps->dwRate, ps->dwStart, ps->dwLength);
}
