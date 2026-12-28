/*
 * NT 5.1 (Windows XP) msacm32.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/mmreg.h:
 *       WAVE_FORMAT_PCM, WAVE_FORMAT_ADPCM, WAVE_FORMAT_IEEE_FLOAT,
 *       WAVE_FORMAT_ALAW, WAVE_FORMAT_MULAW, WAVE_FORMAT_IMA_ADPCM,
 *       WAVE_FORMAT_EXTENSIBLE, WAVEFORMATEX, IMAADPCMWAVEFORMAT
 *   - multimedia/media/msacm/msacm/msacm.h, acmi.h:
 *       ACMERR_*, ACM_METRIC_*, ACM_FORMATSUGGESTF_*, ACM_STREAMOPENF_*,
 *       ACM_STREAMSIZEF_*, ACM_STREAMCONVERTF_*, acmGetVersion
 *   - multimedia/media/msacm/msacm/msacm32.def:
 *       public export names
 *   - multimedia/media/msacm/g711/g711.c, g711.h, gentable.c:
 *       AlawToPcmTable[256], UlawToPcmTable[256],
 *       AlawToUlawTable[256], UlawToAlawTable[256],
 *       PcmToAlaw, PcmToUlaw, AlawToPcm, UlawToPcm, AlawToUlaw, UlawToAlaw
 *   - multimedia/media/msacm/imaadpcm/imaadpcm.c, imaadpcm.h, codec.c:
 *       next_step[16], step[89], imaadpcmSampleDecode, imaadpcmFastEncode,
 *       imaadpcmSamplesPerBlock, imaadpcmIsValidFormat,
 *       imaadpcmDecode4Bit_M16/S16, imaadpcmEncode4Bit_M16/S16
 *   - multimedia/media/msacm/msacm/pcm.c, pcmconv.c:
 *       pcmIsValidFormat, acmdFormatSuggest, pcmReadSample_* conversions,
 *       PCM8<->PCM16, stereo/mono fold, linear sample-rate conversion
 *
 * Zero imports, static pools, freestanding C, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t UINT;
typedef uint32_t MMRESULT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Error codes (mmsystem.h / msacm.h) ---- */

#define MMSYSERR_NOERROR            0u
#define MMSYSERR_ERROR              1u
#define MMSYSERR_BADDEVICEID        2u
#define MMSYSERR_NOTENABLED         3u
#define MMSYSERR_ALLOCATED          4u
#define MMSYSERR_INVALHANDLE        5u
#define MMSYSERR_NODRIVER           6u
#define MMSYSERR_NOMEM              7u
#define MMSYSERR_NOTSUPPORTED       8u
#define MMSYSERR_BADERRNUM          9u
#define MMSYSERR_INVALFLAG          10u
#define MMSYSERR_INVALPARAM         11u

#define ACMERR_BASE                 512u
#define ACMERR_NOTPOSSIBLE          (ACMERR_BASE + 0u)
#define ACMERR_BUSY                 (ACMERR_BASE + 1u)
#define ACMERR_UNPREPARED           (ACMERR_BASE + 2u)
#define ACMERR_CANCELED             (ACMERR_BASE + 3u)

/* ---- WAVE format tags (public/sdk/inc/mmreg.h) ---- */

#define WAVE_FORMAT_PCM             0x0001u
#define WAVE_FORMAT_ADPCM           0x0002u
#define WAVE_FORMAT_IEEE_FLOAT      0x0003u
#define WAVE_FORMAT_ALAW            0x0006u
#define WAVE_FORMAT_MULAW           0x0007u
#define WAVE_FORMAT_IMA_ADPCM       0x0011u
#define WAVE_FORMAT_EXTENSIBLE      0xFFFEu

/* ---- ACM metrics and flags (multimedia/media/msacm/msacm/msacm.h) ---- */

#define ACM_METRIC_COUNT_DRIVERS            1u
#define ACM_METRIC_COUNT_CODECS             2u
#define ACM_METRIC_COUNT_CONVERTERS         3u
#define ACM_METRIC_COUNT_FILTERS            4u
#define ACM_METRIC_COUNT_DISABLED           5u
#define ACM_METRIC_COUNT_HARDWARE           6u
#define ACM_METRIC_COUNT_LOCAL_DRIVERS      20u
#define ACM_METRIC_COUNT_LOCAL_CODECS       21u
#define ACM_METRIC_COUNT_LOCAL_CONVERTERS   22u
#define ACM_METRIC_COUNT_LOCAL_FILTERS      23u
#define ACM_METRIC_COUNT_LOCAL_DISABLED     24u
#define ACM_METRIC_MAX_SIZE_FORMAT          50u
#define ACM_METRIC_MAX_SIZE_FILTER          51u

#define ACM_FORMATSUGGESTF_WFORMATTAG       0x00010000u
#define ACM_FORMATSUGGESTF_NCHANNELS        0x00020000u
#define ACM_FORMATSUGGESTF_NSAMPLESPERSEC   0x00040000u
#define ACM_FORMATSUGGESTF_WBITSPERSAMPLE   0x00080000u
#define ACM_FORMATSUGGESTF_TYPEMASK         0x00FF0000u

#define ACM_STREAMOPENF_QUERY               0x00000001u
#define ACM_STREAMOPENF_ASYNC               0x00000002u
#define ACM_STREAMOPENF_NONREALTIME         0x00000004u

#define ACM_STREAMSIZEF_SOURCE              0x00000000u
#define ACM_STREAMSIZEF_DESTINATION         0x00000001u
#define ACM_STREAMSIZEF_QUERYMASK           0x0000000Fu

#define ACM_STREAMCONVERTF_BLOCKALIGN       0x00000004u
#define ACM_STREAMCONVERTF_START            0x00000010u
#define ACM_STREAMCONVERTF_END              0x00000020u

#define MAKE_ACM_VERSION(mjr, mnr, bld) \
    (((DWORD)(mjr) << 24) | ((DWORD)(mnr) << 16) | ((DWORD)(bld)))

/* Windows XP msacm32 version reported by acmGetVersion() */
#define MSACM_NT51_VERSION          MAKE_ACM_VERSION(5u, 0u, 0u)

#define MSPCM_MAX_CHANNELS          2u
#define G711_MAX_CHANNELS           2u
#define G711_BITS_PER_SAMPLE        8u
#define IMAADPCM_MAX_CHANNELS       2u
#define IMAADPCM_BITS_PER_SAMPLE    4u
#define IMAADPCM_WFX_EXTRA_BYTES    2u
#define IMAADPCM_HEADER_LENGTH      4u

/* ---- Packed WAVE format structures ---- */

#pragma pack(push, 1)
typedef struct tagWAVEFORMATEX {
    WORD  wFormatTag;
    WORD  nChannels;
    DWORD nSamplesPerSec;
    DWORD nAvgBytesPerSec;
    WORD  nBlockAlign;
    WORD  wBitsPerSample;
    WORD  cbSize;
} WAVEFORMATEX;

typedef struct tagIMAADPCMWAVEFORMAT {
    WAVEFORMATEX wfx;
    WORD         wSamplesPerBlock;
} IMAADPCMWAVEFORMAT;
#pragma pack(pop)

/* ---- Static pools (zero heap, zero imports) ---- */

#define MSACM_MAX_STREAMS           16u
#define MSACM_SCRATCH_BYTES         65536u
#define MSACM_INTERMEDIATE_SAMPLES  8192u

typedef struct tagMSACM_STREAM {
    BOOL         inUse;
    BOOL         isOpen;
    DWORD        fdwOpen;
    WAVEFORMATEX wfxSrc;
    WORD         srcSamplesPerBlock;
    WAVEFORMATEX wfxDst;
    WORD         dstSamplesPerBlock;
    int32_t      stepIndexL;
    int32_t      stepIndexR;
} MSACM_STREAM;

static MSACM_STREAM g_streams[MSACM_MAX_STREAMS];
static BYTE         g_scratch[MSACM_SCRATCH_BYTES];
static int16_t      g_tmpPcmSrc[MSACM_INTERMEDIATE_SAMPLES];
static int16_t      g_tmpPcmDst[MSACM_INTERMEDIATE_SAMPLES];

/* ---- Freestanding memory helpers ---- */

static void acm_zero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    while (n--) {
        *p++ = 0u;
    }
}

static void acm_copy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
}

static int16_t clamp_i16(int32_t v) {
    if (v > 32767) return 32767;
    if (v < -32768) return -32768;
    return (int16_t)v;
}

static BYTE clamp_u8(int32_t v) {
    if (v > 255) return 255u;
    if (v < 0) return 0u;
    return (BYTE)v;
}

static DWORD mul_div_ceil_u32(DWORD a, DWORD b, DWORD c) {
    uint64_t num;
    if (c == 0u) return 0u;
    num = (uint64_t)a * (uint64_t)b;
    return (DWORD)((num + (uint64_t)(c - 1u)) / (uint64_t)c);
}

/* =========================================================================
 * Exact G.711 lookup tables from:
 * multimedia/media/msacm/g711/g711.c (NT 5.1 XPSP1)
 * ========================================================================= */

static const int16_t g_AlawToPcmTable[256] = {
     -5504,  -5248,  -6016,  -5760,  -4480,  -4224,  -4992,  -4736,
     -7552,  -7296,  -8064,  -7808,  -6528,  -6272,  -7040,  -6784,
     -2752,  -2624,  -3008,  -2880,  -2240,  -2112,  -2496,  -2368,
     -3776,  -3648,  -4032,  -3904,  -3264,  -3136,  -3520,  -3392,
    -22016, -20992, -24064, -23040, -17920, -16896, -19968, -18944,
    -30208, -29184, -32256, -31232, -26112, -25088, -28160, -27136,
    -11008, -10496, -12032, -11520,  -8960,  -8448,  -9984,  -9472,
    -15104, -14592, -16128, -15616, -13056, -12544, -14080, -13568,
      -344,   -328,   -376,   -360,   -280,   -264,   -312,   -296,
      -472,   -456,   -504,   -488,   -408,   -392,   -440,   -424,
       -88,    -72,   -120,   -104,    -24,     -8,    -56,    -40,
      -216,   -200,   -248,   -232,   -152,   -136,   -184,   -168,
     -1376,  -1312,  -1504,  -1440,  -1120,  -1056,  -1248,  -1184,
     -1888,  -1824,  -2016,  -1952,  -1632,  -1568,  -1760,  -1696,
      -688,   -656,   -752,   -720,   -560,   -528,   -624,   -592,
      -944,   -912,  -1008,   -976,   -816,   -784,   -880,   -848,
      5504,   5248,   6016,   5760,   4480,   4224,   4992,   4736,
      7552,   7296,   8064,   7808,   6528,   6272,   7040,   6784,
      2752,   2624,   3008,   2880,   2240,   2112,   2496,   2368,
      3776,   3648,   4032,   3904,   3264,   3136,   3520,   3392,
     22016,  20992,  24064,  23040,  17920,  16896,  19968,  18944,
     30208,  29184,  32256,  31232,  26112,  25088,  28160,  27136,
     11008,  10496,  12032,  11520,   8960,   8448,   9984,   9472,
     15104,  14592,  16128,  15616,  13056,  12544,  14080,  13568,
       344,    328,    376,    360,    280,    264,    312,    296,
       472,    456,    504,    488,    408,    392,    440,    424,
        88,     72,    120,    104,     24,      8,     56,     40,
       216,    200,    248,    232,    152,    136,    184,    168,
      1376,   1312,   1504,   1440,   1120,   1056,   1248,   1184,
      1888,   1824,   2016,   1952,   1632,   1568,   1760,   1696,
       688,    656,    752,    720,    560,    528,    624,    592,
       944,    912,   1008,    976,    816,    784,    880,    848
};

static const int16_t g_UlawToPcmTable[256] = {
    -32124, -31100, -30076, -29052, -28028, -27004, -25980, -24956,
    -23932, -22908, -21884, -20860, -19836, -18812, -17788, -16764,
    -15996, -15484, -14972, -14460, -13948, -13436, -12924, -12412,
    -11900, -11388, -10876, -10364,  -9852,  -9340,  -8828,  -8316,
     -7932,  -7676,  -7420,  -7164,  -6908,  -6652,  -6396,  -6140,
     -5884,  -5628,  -5372,  -5116,  -4860,  -4604,  -4348,  -4092,
     -3900,  -3772,  -3644,  -3516,  -3388,  -3260,  -3132,  -3004,
     -2876,  -2748,  -2620,  -2492,  -2364,  -2236,  -2108,  -1980,
     -1884,  -1820,  -1756,  -1692,  -1628,  -1564,  -1500,  -1436,
     -1372,  -1308,  -1244,  -1180,  -1116,  -1052,   -988,   -924,
      -876,   -844,   -812,   -780,   -748,   -716,   -684,   -652,
      -620,   -588,   -556,   -524,   -492,   -460,   -428,   -396,
      -372,   -356,   -340,   -324,   -308,   -292,   -276,   -260,
      -244,   -228,   -212,   -196,   -180,   -164,   -148,   -132,
      -120,   -112,   -104,    -96,    -88,    -80,    -72,    -64,
       -56,    -48,    -40,    -32,    -24,    -16,     -8,      0,
     32124,  31100,  30076,  29052,  28028,  27004,  25980,  24956,
     23932,  22908,  21884,  20860,  19836,  18812,  17788,  16764,
     15996,  15484,  14972,  14460,  13948,  13436,  12924,  12412,
     11900,  11388,  10876,  10364,   9852,   9340,   8828,   8316,
      7932,   7676,   7420,   7164,   6908,   6652,   6396,   6140,
      5884,   5628,   5372,   5116,   4860,   4604,   4348,   4092,
      3900,   3772,   3644,   3516,   3388,   3260,   3132,   3004,
      2876,   2748,   2620,   2492,   2364,   2236,   2108,   1980,
      1884,   1820,   1756,   1692,   1628,   1564,   1500,   1436,
      1372,   1308,   1244,   1180,   1116,   1052,    988,    924,
       876,    844,    812,    780,    748,    716,    684,    652,
       620,    588,    556,    524,    492,    460,    428,    396,
       372,    356,    340,    324,    308,    292,    276,    260,
       244,    228,    212,    196,    180,    164,    148,    132,
       120,    112,    104,     96,     88,     80,     72,     64,
        56,     48,     40,     32,     24,     16,      8,      0
};

static const BYTE g_AlawToUlawTable[256] = {
    0x2a, 0x2b, 0x28, 0x29, 0x2e, 0x2f, 0x2c, 0x2d,
    0x22, 0x23, 0x20, 0x21, 0x26, 0x27, 0x24, 0x25,
    0x39, 0x3a, 0x37, 0x38, 0x3d, 0x3e, 0x3b, 0x3c,
    0x31, 0x32, 0x30, 0x30, 0x35, 0x36, 0x33, 0x34,
    0x0a, 0x0b, 0x08, 0x09, 0x0e, 0x0f, 0x0c, 0x0d,
    0x02, 0x03, 0x00, 0x01, 0x06, 0x07, 0x04, 0x05,
    0x1a, 0x1b, 0x18, 0x19, 0x1e, 0x1f, 0x1c, 0x1d,
    0x12, 0x13, 0x10, 0x11, 0x16, 0x17, 0x14, 0x15,
    0x62, 0x63, 0x60, 0x61, 0x66, 0x67, 0x64, 0x65,
    0x5d, 0x5d, 0x5c, 0x5c, 0x5f, 0x5f, 0x5e, 0x5e,
    0x74, 0x76, 0x70, 0x72, 0x7c, 0x7e, 0x78, 0x7a,
    0x6a, 0x6b, 0x68, 0x69, 0x6e, 0x6f, 0x6c, 0x6d,
    0x48, 0x49, 0x46, 0x47, 0x4c, 0x4d, 0x4a, 0x4b,
    0x40, 0x41, 0x3f, 0x3f, 0x44, 0x45, 0x42, 0x43,
    0x56, 0x57, 0x54, 0x55, 0x5a, 0x5b, 0x58, 0x59,
    0x4f, 0x4f, 0x4e, 0x4e, 0x52, 0x53, 0x50, 0x51,
    0xaa, 0xab, 0xa8, 0xa9, 0xae, 0xaf, 0xac, 0xad,
    0xa2, 0xa3, 0xa0, 0xa1, 0xa6, 0xa7, 0xa4, 0xa5,
    0xb9, 0xba, 0xb7, 0xb8, 0xbd, 0xbe, 0xbb, 0xbc,
    0xb1, 0xb2, 0xb0, 0xb0, 0xb5, 0xb6, 0xb3, 0xb4,
    0x8a, 0x8b, 0x88, 0x89, 0x8e, 0x8f, 0x8c, 0x8d,
    0x82, 0x83, 0x80, 0x81, 0x86, 0x87, 0x84, 0x85,
    0x9a, 0x9b, 0x98, 0x99, 0x9e, 0x9f, 0x9c, 0x9d,
    0x92, 0x93, 0x90, 0x91, 0x96, 0x97, 0x94, 0x95,
    0xe2, 0xe3, 0xe0, 0xe1, 0xe6, 0xe7, 0xe4, 0xe5,
    0xdd, 0xdd, 0xdc, 0xdc, 0xdf, 0xdf, 0xde, 0xde,
    0xf4, 0xf6, 0xf0, 0xf2, 0xfc, 0xfe, 0xf8, 0xfa,
    0xea, 0xeb, 0xe8, 0xe9, 0xee, 0xef, 0xec, 0xed,
    0xc8, 0xc9, 0xc6, 0xc7, 0xcc, 0xcd, 0xca, 0xcb,
    0xc0, 0xc1, 0xbf, 0xbf, 0xc4, 0xc5, 0xc2, 0xc3,
    0xd6, 0xd7, 0xd4, 0xd5, 0xda, 0xdb, 0xd8, 0xd9,
    0xcf, 0xcf, 0xce, 0xce, 0xd2, 0xd3, 0xd0, 0xd1
};

static const BYTE g_UlawToAlawTable[256] = {
    0x2a, 0x2b, 0x28, 0x29, 0x2e, 0x2f, 0x2c, 0x2d,
    0x22, 0x23, 0x20, 0x21, 0x26, 0x27, 0x24, 0x25,
    0x3a, 0x3b, 0x38, 0x39, 0x3e, 0x3f, 0x3c, 0x3d,
    0x32, 0x33, 0x30, 0x31, 0x36, 0x37, 0x34, 0x35,
    0x0a, 0x0b, 0x08, 0x09, 0x0e, 0x0f, 0x0c, 0x0d,
    0x02, 0x03, 0x00, 0x01, 0x06, 0x07, 0x04, 0x05,
    0x1b, 0x18, 0x19, 0x1e, 0x1f, 0x1c, 0x1d, 0x12,
    0x13, 0x10, 0x11, 0x16, 0x17, 0x14, 0x15, 0x6a,
    0x68, 0x69, 0x6e, 0x6f, 0x6c, 0x6d, 0x62, 0x63,
    0x60, 0x61, 0x66, 0x67, 0x64, 0x65, 0x7a, 0x78,
    0x7e, 0x7f, 0x7c, 0x7d, 0x72, 0x73, 0x70, 0x71,
    0x76, 0x77, 0x74, 0x75, 0x4b, 0x49, 0x4f, 0x4d,
    0x42, 0x43, 0x40, 0x41, 0x46, 0x47, 0x44, 0x45,
    0x5a, 0x5b, 0x58, 0x59, 0x5e, 0x5f, 0x5c, 0x5d,
    0x52, 0x52, 0x53, 0x53, 0x50, 0x50, 0x51, 0x51,
    0x56, 0x56, 0x57, 0x57, 0x54, 0x54, 0x55, 0x55,
    0xaa, 0xab, 0xa8, 0xa9, 0xae, 0xaf, 0xac, 0xad,
    0xa2, 0xa3, 0xa0, 0xa1, 0xa6, 0xa7, 0xa4, 0xa5,
    0xba, 0xbb, 0xb8, 0xb9, 0xbe, 0xbf, 0xbc, 0xbd,
    0xb2, 0xb3, 0xb0, 0xb1, 0xb6, 0xb7, 0xb4, 0xb5,
    0x8a, 0x8b, 0x88, 0x89, 0x8e, 0x8f, 0x8c, 0x8d,
    0x82, 0x83, 0x80, 0x81, 0x86, 0x87, 0x84, 0x85,
    0x9b, 0x98, 0x99, 0x9e, 0x9f, 0x9c, 0x9d, 0x92,
    0x93, 0x90, 0x91, 0x96, 0x97, 0x94, 0x95, 0xea,
    0xe8, 0xe9, 0xee, 0xef, 0xec, 0xed, 0xe2, 0xe3,
    0xe0, 0xe1, 0xe6, 0xe7, 0xe4, 0xe5, 0xfa, 0xf8,
    0xfe, 0xff, 0xfc, 0xfd, 0xf2, 0xf3, 0xf0, 0xf1,
    0xf6, 0xf7, 0xf4, 0xf5, 0xcb, 0xc9, 0xcf, 0xcd,
    0xc2, 0xc3, 0xc0, 0xc1, 0xc6, 0xc7, 0xc4, 0xc5,
    0xda, 0xdb, 0xd8, 0xd9, 0xde, 0xdf, 0xdc, 0xdd,
    0xd2, 0xd2, 0xd3, 0xd3, 0xd0, 0xd0, 0xd1, 0xd1,
    0xd6, 0xd6, 0xd7, 0xd7, 0xd4, 0xd4, 0xd5, 0xd5
};

/* =========================================================================
 * Exact IMA ADPCM tables from:
 * multimedia/media/msacm/imaadpcm/imaadpcm.c (NT 5.1 XPSP1)
 * ========================================================================= */

static const int16_t g_imaNextStep[16] = {
    -1, -1, -1, -1, 2, 4, 6, 8,
    -1, -1, -1, -1, 2, 4, 6, 8
};

static const int16_t g_imaStep[89] = {
        7,     8,     9,    10,    11,    12,    13,
       14,    16,    17,    19,    21,    23,    25,
       28,    31,    34,    37,    41,    45,    50,
       55,    60,    66,    73,    80,    88,    97,
      107,   118,   130,   143,   157,   173,   190,
      209,   230,   253,   279,   307,   337,   371,
      408,   449,   494,   544,   598,   658,   724,
      796,   876,   963,  1060,  1166,  1282,  1411,
     1552,  1707,  1878,  2066,  2272,  2499,  2749,
     3024,  3327,  3660,  4026,  4428,  4871,  5358,
     5894,  6484,  7132,  7845,  8630,  9493, 10442,
    11487, 12635, 13899, 15289, 16818, 18500, 20350,
    22385, 24623, 27086, 29794, 32767
};

/* =========================================================================
 * G.711 A-law and u-law sample and buffer codecs
 * ========================================================================= */

WASM_EXPORT int32_t msacm_alaw_to_pcm16_sample(BYTE alaw) {
    return (int32_t)g_AlawToPcmTable[alaw];
}

WASM_EXPORT int32_t msacm_ulaw_to_pcm16_sample(BYTE ulaw) {
    return (int32_t)g_UlawToPcmTable[ulaw];
}

WASM_EXPORT BYTE msacm_alaw_to_ulaw_sample(BYTE alaw) {
    return g_AlawToUlawTable[alaw];
}

WASM_EXPORT BYTE msacm_ulaw_to_alaw_sample(BYTE ulaw) {
    return g_UlawToAlawTable[ulaw];
}

/* Matches PcmToAlaw() in multimedia/media/msacm/g711/g711.c */
WASM_EXPORT BYTE msacm_pcm16_to_alaw_sample(int32_t sample) {
    int32_t wSample = clamp_i16(sample);
    BYTE alaw;

    if (wSample < 0) {
        alaw = 0x00u;
        wSample = -wSample;
        if (wSample > 32767) wSample = 0x7FFF;
    } else {
        alaw = 0x80u;
    }

    if (wSample >= 2048) {
        if (wSample >= 8192) {
            if (wSample >= 16384) {
                alaw |= (BYTE)(0x70u | ((wSample >> 10) & 0x0F));
            } else {
                alaw |= (BYTE)(0x60u | ((wSample >> 9) & 0x0F));
            }
        } else {
            if (wSample >= 4096) {
                alaw |= (BYTE)(0x50u | ((wSample >> 8) & 0x0F));
            } else {
                alaw |= (BYTE)(0x40u | ((wSample >> 7) & 0x0F));
            }
        }
    } else {
        if (wSample >= 512) {
            if (wSample >= 1024) {
                alaw |= (BYTE)(0x30u | ((wSample >> 6) & 0x0F));
            } else {
                alaw |= (BYTE)(0x20u | ((wSample >> 5) & 0x0F));
            }
        } else {
            alaw |= (BYTE)((wSample >> 4) & 0x1F);
        }
    }

    return (BYTE)(alaw ^ 0x55u);
}

/* Matches PcmToUlaw() in multimedia/media/msacm/g711/g711.c */
WASM_EXPORT BYTE msacm_pcm16_to_ulaw_sample(int32_t sample) {
    int32_t wSample = clamp_i16(sample);
    BYTE ulaw;

    if (wSample < 0) {
        ulaw = 0x00u;
        wSample = -wSample;
        if (wSample > 32767) wSample = 0x7FFF;
    } else {
        ulaw = 0x80u;
    }

    wSample >>= 2;

    if (wSample >= 8159) return ulaw;
    if (wSample >= 4063) return (BYTE)(ulaw | (0x00 + 15 - ((wSample - 4063) / 256)));
    if (wSample >= 2015) return (BYTE)(ulaw | (0x10 + 15 - ((wSample - 2015) / 128)));
    if (wSample >= 991)  return (BYTE)(ulaw | (0x20 + 15 - ((wSample - 991) / 64)));
    if (wSample >= 479)  return (BYTE)(ulaw | (0x30 + 15 - ((wSample - 479) / 32)));
    if (wSample >= 223)  return (BYTE)(ulaw | (0x40 + 15 - ((wSample - 223) / 16)));
    if (wSample >= 95)   return (BYTE)(ulaw | (0x50 + 15 - ((wSample - 95) / 8)));
    if (wSample >= 31)   return (BYTE)(ulaw | (0x60 + 15 - ((wSample - 31) / 4)));
    return (BYTE)(ulaw | (0x70 + 15 - (wSample / 2)));
}

WASM_EXPORT DWORD msacm_alaw_to_pcm16(const BYTE *src, int16_t *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = g_AlawToPcmTable[src[i]];
    }
    return count;
}

WASM_EXPORT DWORD msacm_ulaw_to_pcm16(const BYTE *src, int16_t *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = g_UlawToPcmTable[src[i]];
    }
    return count;
}

WASM_EXPORT DWORD msacm_pcm16_to_alaw(const int16_t *src, BYTE *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = msacm_pcm16_to_alaw_sample((int32_t)src[i]);
    }
    return count;
}

WASM_EXPORT DWORD msacm_pcm16_to_ulaw(const int16_t *src, BYTE *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = msacm_pcm16_to_ulaw_sample((int32_t)src[i]);
    }
    return count;
}

WASM_EXPORT DWORD msacm_alaw_to_ulaw(const BYTE *src, BYTE *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = g_AlawToUlawTable[src[i]];
    }
    return count;
}

WASM_EXPORT DWORD msacm_ulaw_to_alaw(const BYTE *src, BYTE *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = g_UlawToAlawTable[src[i]];
    }
    return count;
}

/* =========================================================================
 * IMA ADPCM codec helpers and block encoders/decoders
 * Matches multimedia/media/msacm/imaadpcm/imaadpcm.c and codec.c
 * ========================================================================= */

WASM_EXPORT BOOL msacm_ima_valid_step_index(int32_t index) {
    return (index >= 0 && index <= 88) ? TRUE : FALSE;
}

WASM_EXPORT int32_t msacm_ima_next_step_index(BYTE nibble, int32_t index) {
    int32_t next = index + (int32_t)g_imaNextStep[nibble & 0x0Fu];
    if (next < 0) return 0;
    if (next > 88) return 88;
    return next;
}

WASM_EXPORT int32_t msacm_ima_step_size(int32_t index) {
    if (index < 0) index = 0;
    if (index > 88) index = 88;
    return (int32_t)g_imaStep[index];
}

/* Matches imaadpcmSamplesPerBlock() in imaadpcm/codec.c */
WASM_EXPORT WORD msacm_ima_samples_per_block(WORD nChannels, WORD nBlockAlign) {
    DWORD headerBytes;
    DWORD bitsPerSample;
    DWORD samples;

    if (nChannels < 1u || nChannels > IMAADPCM_MAX_CHANNELS) return 0u;
    headerBytes = IMAADPCM_HEADER_LENGTH * (DWORD)nChannels;
    if (nBlockAlign <= headerBytes) return 0u;
    if ((nBlockAlign % (4u * nChannels)) != 0u) return 0u;

    bitsPerSample = IMAADPCM_BITS_PER_SAMPLE * (DWORD)nChannels;
    samples = ((DWORD)nBlockAlign - headerBytes) * 8u;
    samples /= bitsPerSample;
    samples += 1u;
    return (WORD)samples;
}

/* Matches imaadpcmAvgBytesPerSec() in imaadpcm/codec.c */
WASM_EXPORT DWORD msacm_ima_avg_bytes_per_sec(DWORD nSamplesPerSec, WORD nChannels, WORD nBlockAlign) {
    WORD spb = msacm_ima_samples_per_block(nChannels, nBlockAlign);
    if (spb == 0u) return 0u;
    return (DWORD)(((uint64_t)nSamplesPerSec * (uint64_t)nBlockAlign) / (uint64_t)spb);
}

/* Matches imaadpcmSampleDecode() in imaadpcm/imaadpcm.c */
WASM_EXPORT int32_t msacm_ima_decode_sample(BYTE encodedSample, int32_t predSample, int32_t stepSize) {
    int32_t diff = stepSize >> 3;
    int32_t newSample;

    if (encodedSample & 4u) diff += stepSize;
    if (encodedSample & 2u) diff += stepSize >> 1;
    if (encodedSample & 1u) diff += stepSize >> 2;
    if (encodedSample & 8u) diff = -diff;

    newSample = predSample + diff;
    return (int32_t)clamp_i16(newSample);
}

/* Matches imaadpcmFastEncode() in imaadpcm/imaadpcm.c */
WASM_EXPORT BYTE msacm_ima_encode_sample(int32_t inputSample, int32_t predSample, int32_t stepSize, int32_t *pNewPred) {
    int32_t diff = inputSample - predSample;
    BYTE encoded = 0u;
    int32_t s = stepSize;
    int32_t newPred;

    if (diff < 0) {
        encoded = 8u;
        diff = -diff;
    }
    if (diff >= s) {
        encoded |= 4u;
        diff -= s;
    }
    s >>= 1;
    if (diff >= s) {
        encoded |= 2u;
        diff -= s;
    }
    s >>= 1;
    if (diff >= s) {
        encoded |= 1u;
        diff -= s;
    }

    if (encoded & 8u) {
        newPred = inputSample + diff - (s >> 1);
    } else {
        newPred = inputSample - diff + (s >> 1);
    }
    if (pNewPred) {
        *pNewPred = (int32_t)clamp_i16(newPred);
    }
    return encoded;
}

static void write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

static WORD read_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

static void write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

static DWORD read_u32_le(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

/* Encode mono 16-bit PCM into IMA ADPCM blocks (returns bytes written). */
WASM_EXPORT DWORD msacm_ima_encode_mono16(
    const int16_t *src,
    DWORD numSamples,
    BYTE *dst,
    DWORD dstCapacity,
    WORD nBlockAlign,
    int32_t *pStepIndex
) {
    WORD spb;
    DWORD srcIdx = 0u;
    DWORD dstPos = 0u;
    int32_t stepIndex = (pStepIndex && msacm_ima_valid_step_index(*pStepIndex)) ? *pStepIndex : 0;

    if (!src || !dst) return 0u;
    spb = msacm_ima_samples_per_block(1u, nBlockAlign);
    if (spb < 5u) return 0u;

    while (srcIdx < numSamples && (dstPos + nBlockAlign) <= dstCapacity) {
        int32_t pred = (int32_t)src[srcIdx++];
        DWORD blockSamplesRemaining = (DWORD)spb - 1u;
        DWORD blockBytes = 4u;

        write_u16_le(dst + dstPos, (WORD)(int16_t)pred);
        dst[dstPos + 2u] = (BYTE)stepIndex;
        dst[dstPos + 3u] = 0u;

        while (blockSamplesRemaining >= 2u && blockBytes < nBlockAlign) {
            int32_t s0 = (srcIdx < numSamples) ? (int32_t)src[srcIdx++] : pred;
            int32_t s1 = (srcIdx < numSamples) ? (int32_t)src[srcIdx++] : s0;
            BYTE n0 = msacm_ima_encode_sample(s0, pred, g_imaStep[stepIndex], &pred);
            stepIndex = msacm_ima_next_step_index(n0, stepIndex);
            BYTE n1 = msacm_ima_encode_sample(s1, pred, g_imaStep[stepIndex], &pred);
            stepIndex = msacm_ima_next_step_index(n1, stepIndex);
            dst[dstPos + blockBytes] = (BYTE)((n0 & 0x0Fu) | ((n1 & 0x0Fu) << 4));
            blockBytes++;
            blockSamplesRemaining -= 2u;
        }

        while (blockBytes < nBlockAlign) {
            dst[dstPos + blockBytes] = 0u;
            blockBytes++;
        }
        dstPos += nBlockAlign;
    }

    if (pStepIndex) *pStepIndex = stepIndex;
    return dstPos;
}

/* Decode mono IMA ADPCM blocks to 16-bit PCM (returns samples written). */
WASM_EXPORT DWORD msacm_ima_decode_mono16(
    const BYTE *src,
    DWORD cbSrc,
    int16_t *dst,
    DWORD dstCapacitySamples,
    WORD nBlockAlign
) {
    DWORD srcPos = 0u;
    DWORD dstIdx = 0u;

    if (!src || !dst || nBlockAlign < 8u || (nBlockAlign % 4u) != 0u) return 0u;

    while ((cbSrc - srcPos) >= 4u) {
        DWORD blockLen = cbSrc - srcPos;
        DWORD dataBytes;
        DWORD i;
        int32_t pred;
        int32_t stepIndex;

        if (blockLen > nBlockAlign) blockLen = nBlockAlign;
        dataBytes = blockLen - 4u;

        pred = (int32_t)(int16_t)read_u16_le(src + srcPos);
        stepIndex = (int32_t)src[srcPos + 2u];
        if (!msacm_ima_valid_step_index(stepIndex)) {
            return 0u;
        }

        if (dstIdx >= dstCapacitySamples) break;
        dst[dstIdx++] = (int16_t)pred;

        for (i = 0u; i < dataBytes; i++) {
            BYTE b = src[srcPos + 4u + i];
            BYTE n0 = (BYTE)(b & 0x0Fu);
            BYTE n1 = (BYTE)((b >> 4) & 0x0Fu);

            if (dstIdx >= dstCapacitySamples) break;
            pred = msacm_ima_decode_sample(n0, pred, g_imaStep[stepIndex]);
            stepIndex = msacm_ima_next_step_index(n0, stepIndex);
            dst[dstIdx++] = (int16_t)pred;

            if (dstIdx >= dstCapacitySamples) break;
            pred = msacm_ima_decode_sample(n1, pred, g_imaStep[stepIndex]);
            stepIndex = msacm_ima_next_step_index(n1, stepIndex);
            dst[dstIdx++] = (int16_t)pred;
        }
        srcPos += blockLen;
    }

    return dstIdx;
}

/* Encode stereo 16-bit PCM into DWORD-interleaved IMA ADPCM blocks (bytes written). */
WASM_EXPORT DWORD msacm_ima_encode_stereo16(
    const int16_t *src,
    DWORD numFrames,
    BYTE *dst,
    DWORD dstCapacity,
    WORD nBlockAlign,
    int32_t *pStepIndexL,
    int32_t *pStepIndexR
) {
    WORD spb;
    DWORD frameIdx = 0u;
    DWORD dstPos = 0u;
    int32_t stepL = (pStepIndexL && msacm_ima_valid_step_index(*pStepIndexL)) ? *pStepIndexL : 0;
    int32_t stepR = (pStepIndexR && msacm_ima_valid_step_index(*pStepIndexR)) ? *pStepIndexR : 0;

    if (!src || !dst) return 0u;
    spb = msacm_ima_samples_per_block(2u, nBlockAlign);
    if (spb < 5u) return 0u;

    while (frameIdx < numFrames && (dstPos + nBlockAlign) <= dstCapacity) {
        int32_t predL = (int32_t)src[frameIdx * 2u];
        int32_t predR = (int32_t)src[frameIdx * 2u + 1u];
        DWORD blockBytes = 8u;
        frameIdx++;

        write_u16_le(dst + dstPos, (WORD)(int16_t)predL);
        dst[dstPos + 2u] = (BYTE)stepL;
        dst[dstPos + 3u] = 0u;
        write_u16_le(dst + dstPos + 4u, (WORD)(int16_t)predR);
        dst[dstPos + 6u] = (BYTE)stepR;
        dst[dstPos + 7u] = 0u;

        while ((blockBytes + 8u) <= nBlockAlign) {
            DWORD dwL = 0u;
            DWORD dwR = 0u;
            DWORD j;

            for (j = 0u; j < 8u; j++) {
                int32_t sL = (frameIdx < numFrames) ? (int32_t)src[frameIdx * 2u] : predL;
                int32_t sR = (frameIdx < numFrames) ? (int32_t)src[frameIdx * 2u + 1u] : predR;
                BYTE nL = msacm_ima_encode_sample(sL, predL, g_imaStep[stepL], &predL);
                BYTE nR = msacm_ima_encode_sample(sR, predR, g_imaStep[stepR], &predR);
                stepL = msacm_ima_next_step_index(nL, stepL);
                stepR = msacm_ima_next_step_index(nR, stepR);
                dwL |= ((DWORD)(nL & 0x0Fu)) << (j * 4u);
                dwR |= ((DWORD)(nR & 0x0Fu)) << (j * 4u);
                if (frameIdx < numFrames) frameIdx++;
            }

            write_u32_le(dst + dstPos + blockBytes, dwL);
            write_u32_le(dst + dstPos + blockBytes + 4u, dwR);
            blockBytes += 8u;
        }
        dstPos += nBlockAlign;
    }

    if (pStepIndexL) *pStepIndexL = stepL;
    if (pStepIndexR) *pStepIndexR = stepR;
    return dstPos;
}

/* Decode stereo DWORD-interleaved IMA ADPCM blocks to 16-bit PCM (frames written). */
WASM_EXPORT DWORD msacm_ima_decode_stereo16(
    const BYTE *src,
    DWORD cbSrc,
    int16_t *dst,
    DWORD dstCapacityFrames,
    WORD nBlockAlign
) {
    DWORD srcPos = 0u;
    DWORD frameIdx = 0u;

    if (!src || !dst || nBlockAlign < 16u || (nBlockAlign % 8u) != 0u) return 0u;

    while ((cbSrc - srcPos) >= 8u) {
        DWORD blockLen = cbSrc - srcPos;
        DWORD dataBytes;
        DWORD off;
        int32_t predL, predR;
        int32_t stepL, stepR;

        if (blockLen > nBlockAlign) blockLen = nBlockAlign;
        dataBytes = (blockLen - 8u) & ~7u;

        predL = (int32_t)(int16_t)read_u16_le(src + srcPos);
        stepL = (int32_t)src[srcPos + 2u];
        predR = (int32_t)(int16_t)read_u16_le(src + srcPos + 4u);
        stepR = (int32_t)src[srcPos + 6u];

        if (!msacm_ima_valid_step_index(stepL) || !msacm_ima_valid_step_index(stepR)) {
            return 0u;
        }

        if (frameIdx >= dstCapacityFrames) break;
        dst[frameIdx * 2u] = (int16_t)predL;
        dst[frameIdx * 2u + 1u] = (int16_t)predR;
        frameIdx++;

        for (off = 0u; off < dataBytes; off += 8u) {
            DWORD dwL = read_u32_le(src + srcPos + 8u + off);
            DWORD dwR = read_u32_le(src + srcPos + 8u + off + 4u);
            DWORD j;

            for (j = 0u; j < 8u; j++) {
                BYTE nL = (BYTE)(dwL & 0x0Fu);
                BYTE nR = (BYTE)(dwR & 0x0Fu);
                if (frameIdx >= dstCapacityFrames) break;
                predL = msacm_ima_decode_sample(nL, predL, g_imaStep[stepL]);
                stepL = msacm_ima_next_step_index(nL, stepL);
                predR = msacm_ima_decode_sample(nR, predR, g_imaStep[stepR]);
                stepR = msacm_ima_next_step_index(nR, stepR);
                dst[frameIdx * 2u] = (int16_t)predL;
                dst[frameIdx * 2u + 1u] = (int16_t)predR;
                frameIdx++;
                dwL >>= 4;
                dwR >>= 4;
            }
        }
        srcPos += blockLen;
    }

    return frameIdx;
}

/* =========================================================================
 * PCM8 <-> PCM16 <-> Float32 conversions and channel folding
 * Matches multimedia/media/msacm/msacm/pcmconv.c
 * ========================================================================= */

WASM_EXPORT int32_t msacm_pcm8_to_pcm16_sample(BYTE s) {
    return (int32_t)(int16_t)((WORD)(s ^ 0x80u) << 8);
}

WASM_EXPORT BYTE msacm_pcm16_to_pcm8_sample(int32_t s) {
    int16_t c = clamp_i16(s);
    return (BYTE)(((WORD)c >> 8) ^ 0x80u);
}

WASM_EXPORT float msacm_pcm16_to_float_sample(int32_t s) {
    int16_t c = clamp_i16(s);
    return (float)c / 32768.0f;
}

WASM_EXPORT int32_t msacm_float_to_pcm16_sample(float f) {
    float scaled;
    if (f != f) return 0; /* NaN guard */
    if (f >= 1.0f) return 32767;
    if (f <= -1.0f) return -32768;
    scaled = f * 32768.0f;
    return (int32_t)clamp_i16((int32_t)(scaled >= 0.0f ? (scaled + 0.5f) : (scaled - 0.5f)));
}

WASM_EXPORT float msacm_pcm8_to_float_sample(BYTE s) {
    return ((float)((int32_t)s - 128)) / 128.0f;
}

WASM_EXPORT BYTE msacm_float_to_pcm8_sample(float f) {
    float scaled;
    if (f != f) return 128u;
    if (f >= 1.0f) return 255u;
    if (f <= -1.0f) return 0u;
    scaled = f * 128.0f + 128.0f;
    return clamp_u8((int32_t)(scaled + 0.5f));
}

WASM_EXPORT DWORD msacm_pcm8_to_pcm16(const BYTE *src, int16_t *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = (int16_t)((WORD)(src[i] ^ 0x80u) << 8);
    }
    return count;
}

WASM_EXPORT DWORD msacm_pcm16_to_pcm8(const int16_t *src, BYTE *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = (BYTE)(((WORD)src[i] >> 8) ^ 0x80u);
    }
    return count;
}

WASM_EXPORT DWORD msacm_pcm16_to_float(const int16_t *src, float *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = (float)src[i] / 32768.0f;
    }
    return count;
}

WASM_EXPORT DWORD msacm_float_to_pcm16(const float *src, int16_t *dst, DWORD count) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < count; i++) {
        dst[i] = (int16_t)msacm_float_to_pcm16_sample(src[i]);
    }
    return count;
}

/* Exact NT5.1 pcmReadSample_M16S16: clamped sum L + R */
WASM_EXPORT DWORD msacm_pcm_stereo_to_mono_16(const int16_t *src, int16_t *dst, DWORD frames) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < frames; i++) {
        int32_t sum = (int32_t)src[i * 2u] + (int32_t)src[i * 2u + 1u];
        dst[i] = clamp_i16(sum);
    }
    return frames;
}

/* Safe average stereo-to-mono fold: (L + R) / 2 */
WASM_EXPORT DWORD msacm_pcm_stereo_to_mono_16_avg(const int16_t *src, int16_t *dst, DWORD frames) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < frames; i++) {
        int32_t sum = (int32_t)src[i * 2u] + (int32_t)src[i * 2u + 1u];
        dst[i] = (int16_t)(sum >> 1);
    }
    return frames;
}

WASM_EXPORT DWORD msacm_pcm_mono_to_stereo_16(const int16_t *src, int16_t *dst, DWORD frames) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < frames; i++) {
        int16_t s = src[i];
        dst[i * 2u] = s;
        dst[i * 2u + 1u] = s;
    }
    return frames;
}

/* Exact NT5.1 pcmReadSample_M08S08: clamped signed sum + 0x80 bias */
WASM_EXPORT DWORD msacm_pcm_stereo_to_mono_8(const BYTE *src, BYTE *dst, DWORD frames) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < frames; i++) {
        int32_t l = (int32_t)(int8_t)(src[i * 2u] ^ 0x80u);
        int32_t r = (int32_t)(int8_t)(src[i * 2u + 1u] ^ 0x80u);
        int32_t sum = l + r;
        if (sum > 127) {
            dst[i] = 255u;
        } else if (sum < -128) {
            dst[i] = 0u;
        } else {
            dst[i] = (BYTE)((BYTE)sum ^ 0x80u);
        }
    }
    return frames;
}

WASM_EXPORT DWORD msacm_pcm_mono_to_stereo_8(const BYTE *src, BYTE *dst, DWORD frames) {
    DWORD i;
    if (!src || !dst) return 0u;
    for (i = 0u; i < frames; i++) {
        BYTE s = src[i];
        dst[i * 2u] = s;
        dst[i * 2u + 1u] = s;
    }
    return frames;
}

/* =========================================================================
 * Linear sample-rate conversion (resampling)
 * ========================================================================= */

WASM_EXPORT DWORD msacm_resample_output_frames(DWORD srcFrames, DWORD srcRate, DWORD dstRate) {
    uint64_t out;
    if (srcFrames == 0u || srcRate == 0u || dstRate == 0u) return 0u;
    out = ((uint64_t)srcFrames * (uint64_t)dstRate) / (uint64_t)srcRate;
    if (out == 0u) out = 1u;
    return (DWORD)out;
}

WASM_EXPORT DWORD msacm_resample_pcm16_linear(
    const int16_t *src,
    DWORD srcFrames,
    DWORD srcRate,
    int16_t *dst,
    DWORD dstCapacityFrames,
    DWORD dstRate,
    WORD nChannels
) {
    DWORD outFrames;
    DWORD i, ch;

    if (!src || !dst || srcFrames == 0u || srcRate == 0u || dstRate == 0u) return 0u;
    if (nChannels < 1u || nChannels > 2u) return 0u;

    if (srcRate == dstRate) {
        DWORD copyFrames = (srcFrames < dstCapacityFrames) ? srcFrames : dstCapacityFrames;
        acm_copy(dst, src, copyFrames * nChannels * 2u);
        return copyFrames;
    }

    outFrames = msacm_resample_output_frames(srcFrames, srcRate, dstRate);
    if (outFrames > dstCapacityFrames) outFrames = dstCapacityFrames;

    for (i = 0u; i < outFrames; i++) {
        /* Q16.16 fractional position in source frames */
        uint64_t posFixed = ((uint64_t)i * (uint64_t)srcRate << 16) / (uint64_t)dstRate;
        DWORD idx0 = (DWORD)(posFixed >> 16);
        uint32_t frac = (uint32_t)(posFixed & 0xFFFFu);
        DWORD idx1 = (idx0 + 1u < srcFrames) ? (idx0 + 1u) : (srcFrames - 1u);
        if (idx0 >= srcFrames) idx0 = srcFrames - 1u;

        for (ch = 0u; ch < nChannels; ch++) {
            int32_t s0 = (int32_t)src[idx0 * nChannels + ch];
            int32_t s1 = (int32_t)src[idx1 * nChannels + ch];
            int32_t interp = s0 + (((s1 - s0) * (int32_t)frac) >> 16);
            dst[i * nChannels + ch] = clamp_i16(interp);
        }
    }
    return outFrames;
}

WASM_EXPORT DWORD msacm_resample_pcm8_linear(
    const BYTE *src,
    DWORD srcFrames,
    DWORD srcRate,
    BYTE *dst,
    DWORD dstCapacityFrames,
    DWORD dstRate,
    WORD nChannels
) {
    DWORD outFrames;
    DWORD i, ch;

    if (!src || !dst || srcFrames == 0u || srcRate == 0u || dstRate == 0u) return 0u;
    if (nChannels < 1u || nChannels > 2u) return 0u;

    if (srcRate == dstRate) {
        DWORD copyFrames = (srcFrames < dstCapacityFrames) ? srcFrames : dstCapacityFrames;
        acm_copy(dst, src, copyFrames * nChannels);
        return copyFrames;
    }

    outFrames = msacm_resample_output_frames(srcFrames, srcRate, dstRate);
    if (outFrames > dstCapacityFrames) outFrames = dstCapacityFrames;

    for (i = 0u; i < outFrames; i++) {
        uint64_t posFixed = ((uint64_t)i * (uint64_t)srcRate << 16) / (uint64_t)dstRate;
        DWORD idx0 = (DWORD)(posFixed >> 16);
        uint32_t frac = (uint32_t)(posFixed & 0xFFFFu);
        DWORD idx1 = (idx0 + 1u < srcFrames) ? (idx0 + 1u) : (srcFrames - 1u);
        if (idx0 >= srcFrames) idx0 = srcFrames - 1u;

        for (ch = 0u; ch < nChannels; ch++) {
            int32_t s0 = (int32_t)src[idx0 * nChannels + ch];
            int32_t s1 = (int32_t)src[idx1 * nChannels + ch];
            int32_t interp = s0 + (((s1 - s0) * (int32_t)frac) >> 16);
            dst[i * nChannels + ch] = clamp_u8(interp);
        }
    }
    return outFrames;
}

WASM_EXPORT DWORD msacm_resample_float_linear(
    const float *src,
    DWORD srcFrames,
    DWORD srcRate,
    float *dst,
    DWORD dstCapacityFrames,
    DWORD dstRate,
    WORD nChannels
) {
    DWORD outFrames;
    DWORD i, ch;

    if (!src || !dst || srcFrames == 0u || srcRate == 0u || dstRate == 0u) return 0u;
    if (nChannels < 1u || nChannels > 2u) return 0u;

    if (srcRate == dstRate) {
        DWORD copyFrames = (srcFrames < dstCapacityFrames) ? srcFrames : dstCapacityFrames;
        acm_copy(dst, src, copyFrames * nChannels * 4u);
        return copyFrames;
    }

    outFrames = msacm_resample_output_frames(srcFrames, srcRate, dstRate);
    if (outFrames > dstCapacityFrames) outFrames = dstCapacityFrames;

    for (i = 0u; i < outFrames; i++) {
        double pos = ((double)i * (double)srcRate) / (double)dstRate;
        DWORD idx0 = (DWORD)pos;
        float frac = (float)(pos - (double)idx0);
        DWORD idx1 = (idx0 + 1u < srcFrames) ? (idx0 + 1u) : (srcFrames - 1u);
        if (idx0 >= srcFrames) idx0 = srcFrames - 1u;

        for (ch = 0u; ch < nChannels; ch++) {
            float s0 = src[idx0 * nChannels + ch];
            float s1 = src[idx1 * nChannels + ch];
            dst[i * nChannels + ch] = s0 + (s1 - s0) * frac;
        }
    }
    return outFrames;
}

/* =========================================================================
 * WAVEFORMATEX validation and helper initialization
 * Matches pcmIsValidFormat (msacm/pcm.c) and imaadpcmIsValidFormat (codec.c)
 * ========================================================================= */

WASM_EXPORT BOOL msacm_is_valid_pcm_wfx(const WAVEFORMATEX *pwfx) {
    DWORD blockAlign;
    if (!pwfx) return FALSE;
    if (pwfx->wFormatTag != WAVE_FORMAT_PCM) return FALSE;
    if (pwfx->nChannels < 1u || pwfx->nChannels > MSPCM_MAX_CHANNELS) return FALSE;
    if (pwfx->wBitsPerSample != 8u && pwfx->wBitsPerSample != 16u) return FALSE;
    blockAlign = (DWORD)pwfx->nChannels * ((DWORD)pwfx->wBitsPerSample >> 3);
    if ((DWORD)pwfx->nBlockAlign != blockAlign) return FALSE;
    if (pwfx->nSamplesPerSec == 0u || pwfx->nSamplesPerSec > 0x3FFFFFFFu) return FALSE;
    if ((pwfx->nSamplesPerSec * blockAlign) != pwfx->nAvgBytesPerSec) return FALSE;
    return TRUE;
}

WASM_EXPORT BOOL msacm_is_valid_float_wfx(const WAVEFORMATEX *pwfx) {
    DWORD blockAlign;
    if (!pwfx) return FALSE;
    if (pwfx->wFormatTag != WAVE_FORMAT_IEEE_FLOAT) return FALSE;
    if (pwfx->nChannels < 1u || pwfx->nChannels > 2u) return FALSE;
    if (pwfx->wBitsPerSample != 32u) return FALSE;
    blockAlign = (DWORD)pwfx->nChannels * 4u;
    if ((DWORD)pwfx->nBlockAlign != blockAlign) return FALSE;
    if (pwfx->nSamplesPerSec == 0u || pwfx->nSamplesPerSec > 0x3FFFFFFFu) return FALSE;
    if ((pwfx->nSamplesPerSec * blockAlign) != pwfx->nAvgBytesPerSec) return FALSE;
    return TRUE;
}

WASM_EXPORT BOOL msacm_is_valid_g711_wfx(const WAVEFORMATEX *pwfx) {
    if (!pwfx) return FALSE;
    if (pwfx->wFormatTag != WAVE_FORMAT_ALAW && pwfx->wFormatTag != WAVE_FORMAT_MULAW) return FALSE;
    if (pwfx->nChannels < 1u || pwfx->nChannels > G711_MAX_CHANNELS) return FALSE;
    if (pwfx->wBitsPerSample != G711_BITS_PER_SAMPLE) return FALSE;
    if (pwfx->nBlockAlign != pwfx->nChannels) return FALSE;
    if (pwfx->nSamplesPerSec == 0u || pwfx->nSamplesPerSec > 0x3FFFFFFFu) return FALSE;
    if ((pwfx->nSamplesPerSec * pwfx->nChannels) != pwfx->nAvgBytesPerSec) return FALSE;
    return TRUE;
}

WASM_EXPORT BOOL msacm_is_valid_ima_wfx(const WAVEFORMATEX *pwfx) {
    const IMAADPCMWAVEFORMAT *pima;
    if (!pwfx) return FALSE;
    if (pwfx->wFormatTag != WAVE_FORMAT_IMA_ADPCM) return FALSE;
    if (pwfx->wBitsPerSample != IMAADPCM_BITS_PER_SAMPLE) return FALSE;
    if (pwfx->nChannels < 1u || pwfx->nChannels > IMAADPCM_MAX_CHANNELS) return FALSE;
    if (pwfx->nSamplesPerSec == 0u || pwfx->nSamplesPerSec > 0x3FFFFFFFu) return FALSE;
    if (pwfx->nBlockAlign == 0u || (pwfx->nBlockAlign % (4u * pwfx->nChannels)) != 0u) return FALSE;
    if (pwfx->cbSize != IMAADPCM_WFX_EXTRA_BYTES) return FALSE;
    pima = (const IMAADPCMWAVEFORMAT *)pwfx;
    if (pima->wSamplesPerBlock < 5u || (pima->wSamplesPerBlock % 4u) != 1u) return FALSE;
    if (pima->wSamplesPerBlock != msacm_ima_samples_per_block(pwfx->nChannels, pwfx->nBlockAlign)) return FALSE;
    return TRUE;
}

WASM_EXPORT BOOL msacm_is_valid_wfx(const WAVEFORMATEX *pwfx) {
    if (!pwfx) return FALSE;
    switch (pwfx->wFormatTag) {
        case WAVE_FORMAT_PCM:        return msacm_is_valid_pcm_wfx(pwfx);
        case WAVE_FORMAT_IEEE_FLOAT: return msacm_is_valid_float_wfx(pwfx);
        case WAVE_FORMAT_ALAW:
        case WAVE_FORMAT_MULAW:      return msacm_is_valid_g711_wfx(pwfx);
        case WAVE_FORMAT_IMA_ADPCM:  return msacm_is_valid_ima_wfx(pwfx);
        default:                     return FALSE;
    }
}

WASM_EXPORT MMRESULT msacm_wfx_init(
    WAVEFORMATEX *pwfx,
    WORD wFormatTag,
    WORD nChannels,
    DWORD nSamplesPerSec,
    WORD wBitsPerSample
) {
    if (!pwfx || nChannels < 1u || nChannels > 2u || nSamplesPerSec == 0u) {
        return MMSYSERR_INVALPARAM;
    }

    acm_zero(pwfx, (wFormatTag == WAVE_FORMAT_IMA_ADPCM) ? (uint32_t)sizeof(IMAADPCMWAVEFORMAT) : (uint32_t)sizeof(WAVEFORMATEX));
    pwfx->wFormatTag = wFormatTag;
    pwfx->nChannels = nChannels;
    pwfx->nSamplesPerSec = nSamplesPerSec;

    switch (wFormatTag) {
        case WAVE_FORMAT_PCM:
            if (wBitsPerSample != 8u && wBitsPerSample != 16u) return MMSYSERR_INVALPARAM;
            pwfx->wBitsPerSample = wBitsPerSample;
            pwfx->nBlockAlign = (WORD)(nChannels * (wBitsPerSample >> 3));
            pwfx->nAvgBytesPerSec = nSamplesPerSec * pwfx->nBlockAlign;
            pwfx->cbSize = 0u;
            return MMSYSERR_NOERROR;

        case WAVE_FORMAT_IEEE_FLOAT:
            pwfx->wBitsPerSample = 32u;
            pwfx->nBlockAlign = (WORD)(nChannels * 4u);
            pwfx->nAvgBytesPerSec = nSamplesPerSec * pwfx->nBlockAlign;
            pwfx->cbSize = 0u;
            return MMSYSERR_NOERROR;

        case WAVE_FORMAT_ALAW:
        case WAVE_FORMAT_MULAW:
            pwfx->wBitsPerSample = 8u;
            pwfx->nBlockAlign = nChannels;
            pwfx->nAvgBytesPerSec = nSamplesPerSec * nChannels;
            pwfx->cbSize = 0u;
            return MMSYSERR_NOERROR;

        case WAVE_FORMAT_IMA_ADPCM: {
            IMAADPCMWAVEFORMAT *pima = (IMAADPCMWAVEFORMAT *)pwfx;
            WORD blockAlign = (nSamplesPerSec <= 11025u) ? (WORD)(256u * nChannels) :
                              (nSamplesPerSec <= 22050u) ? (WORD)(512u * nChannels) :
                                                           (WORD)(1024u * nChannels);
            pwfx->wBitsPerSample = 4u;
            pwfx->nBlockAlign = blockAlign;
            pwfx->cbSize = IMAADPCM_WFX_EXTRA_BYTES;
            pima->wSamplesPerBlock = msacm_ima_samples_per_block(nChannels, blockAlign);
            pwfx->nAvgBytesPerSec = msacm_ima_avg_bytes_per_sec(nSamplesPerSec, nChannels, blockAlign);
            return MMSYSERR_NOERROR;
        }

        default:
            return ACMERR_NOTPOSSIBLE;
    }
}

/* =========================================================================
 * ACM public API subset (acmGetVersion, acmMetrics, acmFormatSuggest,
 * acmStreamOpen, acmStreamClose, acmStreamSize, acmStreamReset,
 * acmStreamConvertBuffer)
 * ========================================================================= */

WASM_EXPORT DWORD acmGetVersion(void) {
    return MSACM_NT51_VERSION;
}

WASM_EXPORT MMRESULT acmMetrics(DWORD hao, UINT uMetric, DWORD *pdwMetric) {
    (void)hao;
    if (!pdwMetric) return MMSYSERR_INVALPARAM;

    switch (uMetric) {
        case ACM_METRIC_COUNT_DRIVERS:
        case ACM_METRIC_COUNT_LOCAL_DRIVERS:
        case ACM_METRIC_COUNT_CODECS:
        case ACM_METRIC_COUNT_LOCAL_CODECS:
        case ACM_METRIC_COUNT_CONVERTERS:
        case ACM_METRIC_COUNT_LOCAL_CONVERTERS:
            /* Builtin codecs: PCM/Float converter, G.711 codec, IMA ADPCM codec */
            *pdwMetric = 3u;
            return MMSYSERR_NOERROR;

        case ACM_METRIC_COUNT_FILTERS:
        case ACM_METRIC_COUNT_LOCAL_FILTERS:
        case ACM_METRIC_COUNT_DISABLED:
        case ACM_METRIC_COUNT_LOCAL_DISABLED:
        case ACM_METRIC_COUNT_HARDWARE:
            *pdwMetric = 0u;
            return MMSYSERR_NOERROR;

        case ACM_METRIC_MAX_SIZE_FORMAT:
            *pdwMetric = (DWORD)sizeof(IMAADPCMWAVEFORMAT);
            return MMSYSERR_NOERROR;

        case ACM_METRIC_MAX_SIZE_FILTER:
            *pdwMetric = 0u;
            return MMSYSERR_NOERROR;

        default:
            return MMSYSERR_NOTSUPPORTED;
    }
}

WASM_EXPORT MMRESULT acmFormatSuggest(
    DWORD had,
    const WAVEFORMATEX *pwfxSrc,
    WAVEFORMATEX *pwfxDst,
    DWORD cbwfxDst,
    DWORD fdwSuggest
) {
    WORD targetTag;
    WORD targetChannels;
    DWORD targetRate;
    WORD targetBits;
    DWORD requiredSize;

    (void)had;
    if (!pwfxSrc || !pwfxDst) return MMSYSERR_INVALPARAM;
    if (!msacm_is_valid_wfx(pwfxSrc)) return ACMERR_NOTPOSSIBLE;
    if (fdwSuggest & ~ACM_FORMATSUGGESTF_TYPEMASK) return MMSYSERR_INVALFLAG;

    if (fdwSuggest & ACM_FORMATSUGGESTF_WFORMATTAG) {
        targetTag = pwfxDst->wFormatTag;
    } else {
        targetTag = WAVE_FORMAT_PCM;
    }

    if (targetTag != WAVE_FORMAT_PCM &&
        targetTag != WAVE_FORMAT_IEEE_FLOAT &&
        targetTag != WAVE_FORMAT_ALAW &&
        targetTag != WAVE_FORMAT_MULAW &&
        targetTag != WAVE_FORMAT_IMA_ADPCM) {
        return ACMERR_NOTPOSSIBLE;
    }

    requiredSize = (targetTag == WAVE_FORMAT_IMA_ADPCM) ? (DWORD)sizeof(IMAADPCMWAVEFORMAT) : (DWORD)sizeof(WAVEFORMATEX);
    if (cbwfxDst < requiredSize) return MMSYSERR_INVALPARAM;

    if (fdwSuggest & ACM_FORMATSUGGESTF_NCHANNELS) {
        targetChannels = pwfxDst->nChannels;
        if (targetChannels < 1u || targetChannels > 2u) return ACMERR_NOTPOSSIBLE;
    } else {
        targetChannels = pwfxSrc->nChannels;
    }

    if (fdwSuggest & ACM_FORMATSUGGESTF_NSAMPLESPERSEC) {
        targetRate = pwfxDst->nSamplesPerSec;
        if (targetRate == 0u || targetRate > 0x3FFFFFFFu) return ACMERR_NOTPOSSIBLE;
    } else {
        targetRate = pwfxSrc->nSamplesPerSec;
    }

    if (fdwSuggest & ACM_FORMATSUGGESTF_WBITSPERSAMPLE) {
        targetBits = pwfxDst->wBitsPerSample;
    } else {
        if (targetTag == WAVE_FORMAT_PCM) {
            targetBits = (pwfxSrc->wFormatTag == WAVE_FORMAT_PCM) ? pwfxSrc->wBitsPerSample : 16u;
        } else if (targetTag == WAVE_FORMAT_IEEE_FLOAT) {
            targetBits = 32u;
        } else if (targetTag == WAVE_FORMAT_ALAW || targetTag == WAVE_FORMAT_MULAW) {
            targetBits = 8u;
        } else {
            targetBits = 4u;
        }
    }

    return msacm_wfx_init(pwfxDst, targetTag, targetChannels, targetRate, targetBits);
}

WASM_EXPORT void msacm_reset_state(void) {
    acm_zero(g_streams, (uint32_t)sizeof(g_streams));
}

static MSACM_STREAM *lookup_stream(DWORD has) {
    if (has == 0u || has > MSACM_MAX_STREAMS) return NULL;
    if (!g_streams[has - 1u].inUse) return NULL;
    return &g_streams[has - 1u];
}

WASM_EXPORT MMRESULT acmStreamOpen(
    DWORD *phas,
    DWORD had,
    const WAVEFORMATEX *pwfxSrc,
    const WAVEFORMATEX *pwfxDst,
    DWORD fdwOpen
) {
    DWORD i;
    (void)had;

    if (!pwfxSrc || !pwfxDst) return MMSYSERR_INVALPARAM;
    if (!msacm_is_valid_wfx(pwfxSrc) || !msacm_is_valid_wfx(pwfxDst)) {
        return ACMERR_NOTPOSSIBLE;
    }

    if (fdwOpen & ACM_STREAMOPENF_QUERY) {
        return MMSYSERR_NOERROR;
    }

    if (!phas) return MMSYSERR_INVALPARAM;

    for (i = 0u; i < MSACM_MAX_STREAMS; i++) {
        if (!g_streams[i].inUse) {
            MSACM_STREAM *s = &g_streams[i];
            acm_zero(s, (uint32_t)sizeof(*s));
            s->inUse = TRUE;
            s->isOpen = TRUE;
            s->fdwOpen = fdwOpen;
            acm_copy(&s->wfxSrc, pwfxSrc, (uint32_t)sizeof(WAVEFORMATEX));
            acm_copy(&s->wfxDst, pwfxDst, (uint32_t)sizeof(WAVEFORMATEX));
            if (pwfxSrc->wFormatTag == WAVE_FORMAT_IMA_ADPCM) {
                s->srcSamplesPerBlock = ((const IMAADPCMWAVEFORMAT *)pwfxSrc)->wSamplesPerBlock;
            }
            if (pwfxDst->wFormatTag == WAVE_FORMAT_IMA_ADPCM) {
                s->dstSamplesPerBlock = ((const IMAADPCMWAVEFORMAT *)pwfxDst)->wSamplesPerBlock;
            }
            *phas = i + 1u;
            return MMSYSERR_NOERROR;
        }
    }

    return MMSYSERR_NOMEM;
}

WASM_EXPORT MMRESULT acmStreamClose(DWORD has, DWORD fdwClose) {
    MSACM_STREAM *s = lookup_stream(has);
    if (!s) return MMSYSERR_INVALHANDLE;
    if (fdwClose != 0u) return MMSYSERR_INVALFLAG;
    acm_zero(s, (uint32_t)sizeof(*s));
    return MMSYSERR_NOERROR;
}

WASM_EXPORT MMRESULT acmStreamReset(DWORD has, DWORD fdwReset) {
    MSACM_STREAM *s = lookup_stream(has);
    if (!s) return MMSYSERR_INVALHANDLE;
    if (fdwReset != 0u) return MMSYSERR_INVALFLAG;
    s->stepIndexL = 0;
    s->stepIndexR = 0;
    return MMSYSERR_NOERROR;
}

static DWORD frames_to_bytes(const WAVEFORMATEX *wfx, WORD spb, DWORD frames) {
    if (frames == 0u) return 0u;
    if (wfx->wFormatTag == WAVE_FORMAT_IMA_ADPCM) {
        DWORD blocks = (spb > 0u) ? ((frames + spb - 1u) / spb) : 0u;
        return blocks * (DWORD)wfx->nBlockAlign;
    }
    return frames * (DWORD)wfx->nBlockAlign;
}

static DWORD bytes_to_frames(const WAVEFORMATEX *wfx, WORD spb, DWORD bytes) {
    if (bytes == 0u || wfx->nBlockAlign == 0u) return 0u;
    if (wfx->wFormatTag == WAVE_FORMAT_IMA_ADPCM) {
        DWORD blocks = bytes / (DWORD)wfx->nBlockAlign;
        return blocks * (DWORD)spb;
    }
    return bytes / (DWORD)wfx->nBlockAlign;
}

WASM_EXPORT MMRESULT acmStreamSize(
    DWORD has,
    DWORD cbInput,
    DWORD *pdwOutputBytes,
    DWORD fdwSize
) {
    MSACM_STREAM *s = lookup_stream(has);
    const WAVEFORMATEX *inWfx;
    const WAVEFORMATEX *outWfx;
    WORD inSpb, outSpb;
    DWORD inFrames, outFrames;

    if (!s) return MMSYSERR_INVALHANDLE;
    if (!pdwOutputBytes) return MMSYSERR_INVALPARAM;
    if (cbInput == 0u) {
        *pdwOutputBytes = 0u;
        return MMSYSERR_NOERROR;
    }

    if ((fdwSize & ACM_STREAMSIZEF_QUERYMASK) == ACM_STREAMSIZEF_SOURCE) {
        inWfx = &s->wfxSrc;
        outWfx = &s->wfxDst;
        inSpb = s->srcSamplesPerBlock;
        outSpb = s->dstSamplesPerBlock;
    } else if ((fdwSize & ACM_STREAMSIZEF_QUERYMASK) == ACM_STREAMSIZEF_DESTINATION) {
        inWfx = &s->wfxDst;
        outWfx = &s->wfxSrc;
        inSpb = s->dstSamplesPerBlock;
        outSpb = s->srcSamplesPerBlock;
    } else {
        return MMSYSERR_INVALFLAG;
    }

    inFrames = bytes_to_frames(inWfx, inSpb, cbInput);
    if (inFrames == 0u) {
        *pdwOutputBytes = 0u;
        return ACMERR_NOTPOSSIBLE;
    }

    outFrames = mul_div_ceil_u32(inFrames, outWfx->nSamplesPerSec, inWfx->nSamplesPerSec);
    *pdwOutputBytes = frames_to_bytes(outWfx, outSpb, outFrames);
    return MMSYSERR_NOERROR;
}

/* Convert any supported source buffer into PCM16 in g_tmpPcmSrc. */
static DWORD decode_to_pcm16(const MSACM_STREAM *s, const BYTE *pbSrc, DWORD cbSrc, DWORD *pcbSrcUsed) {
    const WAVEFORMATEX *w = &s->wfxSrc;
    DWORD frames = bytes_to_frames(w, s->srcSamplesPerBlock, cbSrc);
    DWORD maxFrames = MSACM_INTERMEDIATE_SAMPLES / w->nChannels;
    if (frames > maxFrames) frames = maxFrames;
    if (frames == 0u) {
        *pcbSrcUsed = 0u;
        return 0u;
    }

    if (w->wFormatTag == WAVE_FORMAT_PCM && w->wBitsPerSample == 16u) {
        DWORD bytes = frames * w->nBlockAlign;
        acm_copy(g_tmpPcmSrc, pbSrc, bytes);
        *pcbSrcUsed = bytes;
        return frames;
    }
    if (w->wFormatTag == WAVE_FORMAT_PCM && w->wBitsPerSample == 8u) {
        DWORD samples = frames * w->nChannels;
        msacm_pcm8_to_pcm16(pbSrc, g_tmpPcmSrc, samples);
        *pcbSrcUsed = samples;
        return frames;
    }
    if (w->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) {
        DWORD samples = frames * w->nChannels;
        msacm_float_to_pcm16((const float *)pbSrc, g_tmpPcmSrc, samples);
        *pcbSrcUsed = samples * 4u;
        return frames;
    }
    if (w->wFormatTag == WAVE_FORMAT_ALAW) {
        DWORD samples = frames * w->nChannels;
        msacm_alaw_to_pcm16(pbSrc, g_tmpPcmSrc, samples);
        *pcbSrcUsed = samples;
        return frames;
    }
    if (w->wFormatTag == WAVE_FORMAT_MULAW) {
        DWORD samples = frames * w->nChannels;
        msacm_ulaw_to_pcm16(pbSrc, g_tmpPcmSrc, samples);
        *pcbSrcUsed = samples;
        return frames;
    }
    if (w->wFormatTag == WAVE_FORMAT_IMA_ADPCM) {
        DWORD blocks = cbSrc / (DWORD)w->nBlockAlign;
        DWORD maxBlocks = (s->srcSamplesPerBlock > 0u) ? (maxFrames / s->srcSamplesPerBlock) : 0u;
        DWORD decodedFrames;
        if (blocks > maxBlocks) blocks = maxBlocks;
        if (blocks == 0u) {
            *pcbSrcUsed = 0u;
            return 0u;
        }
        *pcbSrcUsed = blocks * (DWORD)w->nBlockAlign;
        if (w->nChannels == 1u) {
            decodedFrames = msacm_ima_decode_mono16(pbSrc, *pcbSrcUsed, g_tmpPcmSrc, maxFrames, w->nBlockAlign);
        } else {
            decodedFrames = msacm_ima_decode_stereo16(pbSrc, *pcbSrcUsed, g_tmpPcmSrc, maxFrames, w->nBlockAlign);
        }
        return decodedFrames;
    }

    *pcbSrcUsed = 0u;
    return 0u;
}

/* Convert PCM16 from g_tmpPcmDst into the stream's destination format. */
static DWORD encode_from_pcm16(MSACM_STREAM *s, DWORD srcFrames, BYTE *pbDst, DWORD cbDst) {
    const WAVEFORMATEX *w = &s->wfxDst;
    DWORD samples = srcFrames * w->nChannels;

    if (w->wFormatTag == WAVE_FORMAT_PCM && w->wBitsPerSample == 16u) {
        DWORD bytes = samples * 2u;
        if (bytes > cbDst) bytes = (cbDst / w->nBlockAlign) * w->nBlockAlign;
        acm_copy(pbDst, g_tmpPcmDst, bytes);
        return bytes;
    }
    if (w->wFormatTag == WAVE_FORMAT_PCM && w->wBitsPerSample == 8u) {
        DWORD bytes = samples;
        if (bytes > cbDst) bytes = (cbDst / w->nBlockAlign) * w->nBlockAlign;
        msacm_pcm16_to_pcm8(g_tmpPcmDst, pbDst, bytes);
        return bytes;
    }
    if (w->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) {
        DWORD outSamples = samples;
        if (outSamples * 4u > cbDst) outSamples = (cbDst / w->nBlockAlign) * w->nChannels;
        msacm_pcm16_to_float(g_tmpPcmDst, (float *)pbDst, outSamples);
        return outSamples * 4u;
    }
    if (w->wFormatTag == WAVE_FORMAT_ALAW) {
        DWORD bytes = samples;
        if (bytes > cbDst) bytes = (cbDst / w->nBlockAlign) * w->nBlockAlign;
        msacm_pcm16_to_alaw(g_tmpPcmDst, pbDst, bytes);
        return bytes;
    }
    if (w->wFormatTag == WAVE_FORMAT_MULAW) {
        DWORD bytes = samples;
        if (bytes > cbDst) bytes = (cbDst / w->nBlockAlign) * w->nBlockAlign;
        msacm_pcm16_to_ulaw(g_tmpPcmDst, pbDst, bytes);
        return bytes;
    }
    if (w->wFormatTag == WAVE_FORMAT_IMA_ADPCM) {
        if (w->nChannels == 1u) {
            return msacm_ima_encode_mono16(g_tmpPcmDst, srcFrames, pbDst, cbDst, w->nBlockAlign, &s->stepIndexL);
        }
        return msacm_ima_encode_stereo16(g_tmpPcmDst, srcFrames, pbDst, cbDst, w->nBlockAlign, &s->stepIndexL, &s->stepIndexR);
    }
    return 0u;
}

WASM_EXPORT MMRESULT acmStreamConvertBuffer(
    DWORD has,
    const BYTE *pbSrc,
    DWORD cbSrc,
    DWORD *pcbSrcUsed,
    BYTE *pbDst,
    DWORD cbDst,
    DWORD *pcbDstUsed,
    DWORD fdwConvert
) {
    MSACM_STREAM *s = lookup_stream(has);
    DWORD srcFrames;
    DWORD workFrames;
    DWORD maxDstFrames;

    if (!s) return MMSYSERR_INVALHANDLE;
    if (!pbSrc || !pbDst || !pcbSrcUsed || !pcbDstUsed) return MMSYSERR_INVALPARAM;

    if (fdwConvert & ACM_STREAMCONVERTF_START) {
        s->stepIndexL = 0;
        s->stepIndexR = 0;
    }

    *pcbSrcUsed = 0u;
    *pcbDstUsed = 0u;

    /* Fast path: direct G.711 A-law <-> u-law table transcode when rate/channels match. */
    if (s->wfxSrc.nChannels == s->wfxDst.nChannels &&
        s->wfxSrc.nSamplesPerSec == s->wfxDst.nSamplesPerSec) {
        if (s->wfxSrc.wFormatTag == WAVE_FORMAT_ALAW && s->wfxDst.wFormatTag == WAVE_FORMAT_MULAW) {
            DWORD n = (cbSrc / s->wfxSrc.nBlockAlign) * s->wfxSrc.nBlockAlign;
            if (n > cbDst) n = (cbDst / s->wfxDst.nBlockAlign) * s->wfxDst.nBlockAlign;
            msacm_alaw_to_ulaw(pbSrc, pbDst, n);
            *pcbSrcUsed = n;
            *pcbDstUsed = n;
            return MMSYSERR_NOERROR;
        }
        if (s->wfxSrc.wFormatTag == WAVE_FORMAT_MULAW && s->wfxDst.wFormatTag == WAVE_FORMAT_ALAW) {
            DWORD n = (cbSrc / s->wfxSrc.nBlockAlign) * s->wfxSrc.nBlockAlign;
            if (n > cbDst) n = (cbDst / s->wfxDst.nBlockAlign) * s->wfxDst.nBlockAlign;
            msacm_ulaw_to_alaw(pbSrc, pbDst, n);
            *pcbSrcUsed = n;
            *pcbDstUsed = n;
            return MMSYSERR_NOERROR;
        }
    }

    srcFrames = decode_to_pcm16(s, pbSrc, cbSrc, pcbSrcUsed);
    if (srcFrames == 0u) return ACMERR_NOTPOSSIBLE;

    /* Channel conversion */
    if (s->wfxSrc.nChannels == s->wfxDst.nChannels) {
        acm_copy(g_tmpPcmDst, g_tmpPcmSrc, srcFrames * s->wfxSrc.nChannels * 2u);
    } else if (s->wfxSrc.nChannels == 1u && s->wfxDst.nChannels == 2u) {
        msacm_pcm_mono_to_stereo_16(g_tmpPcmSrc, g_tmpPcmDst, srcFrames);
    } else if (s->wfxSrc.nChannels == 2u && s->wfxDst.nChannels == 1u) {
        msacm_pcm_stereo_to_mono_16_avg(g_tmpPcmSrc, g_tmpPcmDst, srcFrames);
    } else {
        return ACMERR_NOTPOSSIBLE;
    }

    /* Sample-rate conversion */
    maxDstFrames = MSACM_INTERMEDIATE_SAMPLES / s->wfxDst.nChannels;
    if (s->wfxSrc.nSamplesPerSec != s->wfxDst.nSamplesPerSec) {
        acm_copy(g_tmpPcmSrc, g_tmpPcmDst, srcFrames * s->wfxDst.nChannels * 2u);
        workFrames = msacm_resample_pcm16_linear(
            g_tmpPcmSrc,
            srcFrames,
            s->wfxSrc.nSamplesPerSec,
            g_tmpPcmDst,
            maxDstFrames,
            s->wfxDst.nSamplesPerSec,
            s->wfxDst.nChannels
        );
    } else {
        workFrames = srcFrames;
    }

    *pcbDstUsed = encode_from_pcm16(s, workFrames, pbDst, cbDst);
    return MMSYSERR_NOERROR;
}

/* ---- Scratch buffer accessors for JS wasm callers ---- */

WASM_EXPORT BYTE *msacm_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD msacm_scratch_size(void) {
    return MSACM_SCRATCH_BYTES;
}
