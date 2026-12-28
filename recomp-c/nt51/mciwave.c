/*
 * NT 5.1 (Windows XP) mciwave.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/mmsystem.h:
 *       WAVE_FORMAT_PCM, WAVE_MAPPER, MCIERR_*, MMIOERR_*,
 *       MCI_FORMAT_MILLISECONDS/BYTES/SAMPLES, MCI_MODE_NOT_READY/STOP/PLAY/
 *       RECORD/SEEK/PAUSE/OPEN, MCI_NOTIFY/WAIT/FROM/TO/TRACK,
 *       MCI_SEEK_TO_START/END, MCI_STATUS_*, MCI_GETDEVCAPS_*, MCI_SET_*,
 *       MCI_WAVE_SET_*, MCI_WAVE_STATUS_*, MCI_WAVE_GETDEVCAPS_*,
 *       MCI_WAVE_INPUT/OUTPUT, MCI_DEVTYPE_WAVEFORM_AUDIO,
 *       MCI_NOTIFY_SUCCESSFUL/SUPERSEDED/ABORTED/FAILURE
 *   - multimedia/media/mciwave/mciwave.h:
 *       MaxAudioSeconds, MinAudioSeconds, AudioSecondsDefault,
 *       INFINITEFILESIZE, mmioWAVE/FMT/DATA, NUM_LEVEL_SAMPLES,
 *       MODE_*, COMMAND_*, TASK*, TEMPDATAMASK, ENDOFNODES,
 *       ROUNDDATA, BLOCKALIGN, WAVEDATANODE, WAVEDESC
 *   - multimedia/media/mciwave/mciwave.c:
 *       time2bytes, bytes2time, SetMMIOError, ReadWaveHeader,
 *       mwAllocMoreBlockNodes, mwFindAnyFreeDataNode, SetCurrentPosition,
 *       RoundedBytePosition, VerifyRangeStart, VerifyRangeEnd, SetRange,
 *       mwPause, mwResume, mwCue, mwSeek, mwStatus, mwSet, mwDelete,
 *       mwSetup, mwStop
 *   - multimedia/media/mciwave/mwinfo.c:
 *       mwGetDevCaps, MCI_WAVE_CAPS_MASK, MCI_WAVE_INFO_MASK
 *   - multimedia/media/mciwave/mwplay.c:
 *       mwRead (node-list logical wave data reader)
 *   - multimedia/media/mciwave/config.c:
 *       GetAudioSeconds clamping rules (MinAudioSeconds..MaxAudioSeconds)
 *
 * Zero imports, static pools, freestanding C, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / MMSYSTEM base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t UINT;
typedef DWORD    FOURCC;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- FOURCC helpers (mmsystem.h / mciwave.h) ---- */

#define mmioFOURCC(ch0, ch1, ch2, ch3) \
    ((DWORD)(BYTE)(ch0) | ((DWORD)(BYTE)(ch1) << 8) | \
     ((DWORD)(BYTE)(ch2) << 16) | ((DWORD)(BYTE)(ch3) << 24))

#define mmioRIFF  mmioFOURCC('R','I','F','F')
#define mmioWAVE  mmioFOURCC('W','A','V','E')
#define mmioFMT   mmioFOURCC('f','m','t',' ')
#define mmioDATA  mmioFOURCC('d','a','t','a')
#define mmioFACT  mmioFOURCC('f','a','c','t')
#define mmioLIST  mmioFOURCC('L','I','S','T')
#define mmioINFO  mmioFOURCC('I','N','F','O')

/* ---- Wave format constants (mmsystem.h / mmreg.h) ---- */

#define WAVE_FORMAT_PCM        1
#define WAVE_FORMAT_ADPCM      2
#define WAVE_FORMAT_IEEE_FLOAT 3
#define WAVE_FORMAT_ALAW       6
#define WAVE_FORMAT_MULAW      7
#define WAVE_MAPPER            ((UINT)-1)

/* ---- MMIO errors (mmsystem.h) ---- */

#define MMIOERR_BASE              256
#define MMIOERR_FILENOTFOUND      (MMIOERR_BASE + 1)
#define MMIOERR_OUTOFMEMORY       (MMIOERR_BASE + 2)
#define MMIOERR_CANNOTOPEN        (MMIOERR_BASE + 3)
#define MMIOERR_CANNOTCLOSE       (MMIOERR_BASE + 4)
#define MMIOERR_CANNOTREAD        (MMIOERR_BASE + 5)
#define MMIOERR_CANNOTWRITE       (MMIOERR_BASE + 6)
#define MMIOERR_CANNOTSEEK        (MMIOERR_BASE + 7)
#define MMIOERR_CANNOTEXPAND      (MMIOERR_BASE + 8)
#define MMIOERR_CHUNKNOTFOUND     (MMIOERR_BASE + 9)
#define MMIOERR_INVALIDFILE       (MMIOERR_BASE + 16)

/* ---- MCI error codes (mmsystem.h) ---- */

#define MCIERR_BASE                     256
#define MCIERR_INVALID_DEVICE_ID        (MCIERR_BASE + 1)
#define MCIERR_UNRECOGNIZED_KEYWORD     (MCIERR_BASE + 3)
#define MCIERR_UNRECOGNIZED_COMMAND     (MCIERR_BASE + 5)
#define MCIERR_OUT_OF_MEMORY            (MCIERR_BASE + 8)
#define MCIERR_DEVICE_OPEN              (MCIERR_BASE + 9)
#define MCIERR_PARAM_OVERFLOW           (MCIERR_BASE + 12)
#define MCIERR_MISSING_PARAMETER        (MCIERR_BASE + 17)
#define MCIERR_UNSUPPORTED_FUNCTION     (MCIERR_BASE + 18)
#define MCIERR_FILE_NOT_FOUND           (MCIERR_BASE + 19)
#define MCIERR_DEVICE_NOT_READY         (MCIERR_BASE + 20)
#define MCIERR_OUTOFRANGE               (MCIERR_BASE + 26)
#define MCIERR_FLAGS_NOT_COMPATIBLE     (MCIERR_BASE + 28)
#define MCIERR_BAD_TIME_FORMAT          (MCIERR_BASE + 37)
#define MCIERR_INVALID_FILE             (MCIERR_BASE + 40)
#define MCIERR_NONAPPLICABLE_FUNCTION   (MCIERR_BASE + 46)
#define MCIERR_WAVE_OUTPUTSINUSE        (MCIERR_BASE + 64)
#define MCIERR_WAVE_INPUTSINUSE         (MCIERR_BASE + 66)
#define MCIERR_FILE_READ                (MCIERR_BASE + 92)
#define MCIERR_FILE_WRITE               (MCIERR_BASE + 93)

/* ---- MCI resource / device / mode constants (mmsystem.h) ---- */

#define MCI_STRING_OFFSET               512
#define MCI_DEVTYPE_WAVEFORM_AUDIO      522

#define MCI_MODE_NOT_READY              (MCI_STRING_OFFSET + 12) /* 524 */
#define MCI_MODE_STOP                   (MCI_STRING_OFFSET + 13) /* 525 */
#define MCI_MODE_PLAY                   (MCI_STRING_OFFSET + 14) /* 526 */
#define MCI_MODE_RECORD                 (MCI_STRING_OFFSET + 15) /* 527 */
#define MCI_MODE_SEEK                   (MCI_STRING_OFFSET + 16) /* 528 */
#define MCI_MODE_PAUSE                  (MCI_STRING_OFFSET + 17) /* 529 */
#define MCI_MODE_OPEN                   (MCI_STRING_OFFSET + 18) /* 530 */

#define MCI_FORMAT_MILLISECONDS         0
#define MCI_FORMAT_BYTES                8
#define MCI_FORMAT_SAMPLES              9

#define MCI_NOTIFY_SUCCESSFUL           0x0001
#define MCI_NOTIFY_SUPERSEDED           0x0002
#define MCI_NOTIFY_ABORTED              0x0004
#define MCI_NOTIFY_FAILURE              0x0008

#define MCI_RESOURCE_RETURNED           0x00010000L

/* ---- MCI command flags (mmsystem.h) ---- */

#define MCI_NOTIFY                      0x00000001L
#define MCI_WAIT                        0x00000002L
#define MCI_FROM                        0x00000004L
#define MCI_TO                          0x00000008L
#define MCI_TRACK                       0x00000010L

#define MCI_SEEK_TO_START               0x00000100L
#define MCI_SEEK_TO_END                 0x00000200L

#define MCI_STATUS_ITEM                 0x00000100L
#define MCI_STATUS_START                0x00000200L
#define MCI_STATUS_LENGTH               0x00000001L
#define MCI_STATUS_POSITION             0x00000002L
#define MCI_STATUS_NUMBER_OF_TRACKS     0x00000003L
#define MCI_STATUS_MODE                 0x00000004L
#define MCI_STATUS_MEDIA_PRESENT        0x00000005L
#define MCI_STATUS_TIME_FORMAT          0x00000006L
#define MCI_STATUS_READY                0x00000007L
#define MCI_STATUS_CURRENT_TRACK        0x00000008L

#define MCI_GETDEVCAPS_ITEM             0x00000100L
#define MCI_GETDEVCAPS_CAN_RECORD       0x00000001L
#define MCI_GETDEVCAPS_HAS_AUDIO        0x00000002L
#define MCI_GETDEVCAPS_HAS_VIDEO        0x00000003L
#define MCI_GETDEVCAPS_DEVICE_TYPE      0x00000004L
#define MCI_GETDEVCAPS_USES_FILES       0x00000005L
#define MCI_GETDEVCAPS_COMPOUND_DEVICE  0x00000006L
#define MCI_GETDEVCAPS_CAN_EJECT        0x00000007L
#define MCI_GETDEVCAPS_CAN_PLAY         0x00000008L
#define MCI_GETDEVCAPS_CAN_SAVE         0x00000009L

#define MCI_SET_DOOR_OPEN               0x00000100L
#define MCI_SET_DOOR_CLOSED             0x00000200L
#define MCI_SET_TIME_FORMAT             0x00000400L
#define MCI_SET_AUDIO                   0x00000800L
#define MCI_SET_VIDEO                   0x00001000L
#define MCI_SET_ON                      0x00002000L
#define MCI_SET_OFF                     0x00004000L

#define MCI_WAVE_SET_FORMATTAG          0x00010000L
#define MCI_WAVE_SET_CHANNELS           0x00020000L
#define MCI_WAVE_SET_SAMPLESPERSEC      0x00040000L
#define MCI_WAVE_SET_AVGBYTESPERSEC     0x00080000L
#define MCI_WAVE_SET_BLOCKALIGN         0x00100000L
#define MCI_WAVE_SET_BITSPERSAMPLE      0x00200000L
#define MCI_WAVE_INPUT                  0x00400000L
#define MCI_WAVE_OUTPUT                 0x00800000L
#define MCI_WAVE_SET_ANYINPUT           0x04000000L
#define MCI_WAVE_SET_ANYOUTPUT          0x08000000L

#define MCI_WAVE_STATUS_FORMATTAG       0x00004001L
#define MCI_WAVE_STATUS_CHANNELS        0x00004002L
#define MCI_WAVE_STATUS_SAMPLESPERSEC   0x00004003L
#define MCI_WAVE_STATUS_AVGBYTESPERSEC  0x00004004L
#define MCI_WAVE_STATUS_BLOCKALIGN      0x00004005L
#define MCI_WAVE_STATUS_BITSPERSAMPLE   0x00004006L
#define MCI_WAVE_STATUS_LEVEL           0x00004007L

#define MCI_WAVE_GETDEVCAPS_INPUTS      0x00004001L
#define MCI_WAVE_GETDEVCAPS_OUTPUTS     0x00004002L

#define MCI_WAVE_CAPS_MASK (MCI_WAVE_GETDEVCAPS_INPUTS | \
    MCI_WAVE_GETDEVCAPS_OUTPUTS | MCI_GETDEVCAPS_CAN_RECORD | \
    MCI_GETDEVCAPS_CAN_PLAY | MCI_GETDEVCAPS_CAN_SAVE | \
    MCI_GETDEVCAPS_HAS_AUDIO | MCI_GETDEVCAPS_USES_FILES | \
    MCI_GETDEVCAPS_COMPOUND_DEVICE | MCI_GETDEVCAPS_HAS_VIDEO | \
    MCI_GETDEVCAPS_CAN_EJECT | MCI_GETDEVCAPS_DEVICE_TYPE)

/* ---- Internal mciwave.h constants ---- */

#define MaxAudioSeconds      9
#define MinAudioSeconds      2
#define AudioSecondsDefault  4
#define INFINITEFILESIZE     0x7FFFFFFFU
#define NUM_LEVEL_SAMPLES    64U

#define MCI_MCIWAVE_PLAY_HOLD  0x01000000U
#define MCI_MCIWAVE_CUE        0x02000000U

#define MODE_PLAYING         0x0001U
#define MODE_INSERT          0x0002U
#define MODE_OVERWRITE       0x0004U
#define MODE_PAUSED          0x0008U
#define MODE_CUED            0x0010U
#define MODE_HOLDING         0x0020U
#define MODE_CLEANUP         0x0040U
#define MODE_WAIT            0x0080U
#define COMMAND_NEW          0x0100U
#define COMMAND_PLAY         0x0200U
#define COMMAND_INSERT       0x0400U
#define COMMAND_OVERWRITE    0x0800U
#define COMMAND_STOP         0x1000U
#define COMMAND_CUE          0x2000U
#define COMMAND_HOLD         0x4000U

#define TASKNONE             0
#define TASKINIT             1
#define TASKIDLE             2
#define TASKBUSY             3
#define TASKCLOSE            4
#define TASKSAVE             5
#define TASKDELETE           6
#define TASKCUT              7

#define DIRECTION_INPUT      0
#define DIRECTION_OUTPUT     1

#define TEMPDATAMASK         0x80000000U
#define ENDOFNODES           0xFFFFFFFFU
#define FREE_NODE_LENGTH     0xFFFFFFFFU

/* ---- Static pool limits ---- */

#define MAX_DEVICES          16
#define MAX_DATA_NODES       64
#define MAX_LIST_CHUNKS      16
#define MAX_FACT_BYTES       16
#define MAX_SCRATCH_BYTES    4096

/* ---- Freestanding helpers ---- */

static void mw_memset(void *dst, BYTE val, DWORD n) {
    BYTE *p = (BYTE *)dst;
    for (DWORD i = 0; i < n; i++) {
        p[i] = val;
    }
}

void *memcpy(void *dst, const void *src, unsigned long n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (unsigned long i = 0; i < n; i++) {
        d[i] = s[i];
    }
    return dst;
}

static WORD read_le16(const BYTE *p) {
    return (WORD)p[0] | ((WORD)p[1] << 8);
}

static DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0] | ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24);
}

static void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFF);
    p[1] = (BYTE)((v >> 8) & 0xFF);
}

static void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFF);
    p[1] = (BYTE)((v >> 8) & 0xFF);
    p[2] = (BYTE)((v >> 16) & 0xFF);
    p[3] = (BYTE)((v >> 24) & 0xFF);
}

/* 64-bit safe MulDiv matching Win32 MulDiv rounding semantics. */
static DWORD mw_muldiv(DWORD num, DWORD mul, DWORD den) {
    if (den == 0) {
        return 0;
    }
    uint64_t prod = (uint64_t)num * (uint64_t)mul;
    uint64_t res = (prod + (uint64_t)(den >> 1)) / (uint64_t)den;
    if (res > 0xFFFFFFFFULL) {
        return 0xFFFFFFFFU;
    }
    return (DWORD)res;
}

static DWORD mw_block_align_up(DWORD val, WORD align) {
    if (align == 0) {
        return val;
    }
    DWORD a = (DWORD)align;
    return ((val + a - 1U) / a) * a;
}

/* ---- Structures (mciwave.h) ---- */

typedef struct {
    WORD  wFormatTag;
    WORD  nChannels;
    DWORD nSamplesPerSec;
    DWORD nAvgBytesPerSec;
    WORD  nBlockAlign;
    WORD  wBitsPerSample;
    WORD  cbSize;
} MW_WAVEFORMAT;

typedef struct {
    DWORD dDataStart;
    DWORD dDataLength;
    DWORD dTotalLength;
    DWORD dNextWaveDataNode;
} MW_WAVEDATANODE;

typedef struct {
    DWORD fccListType;
    DWORD dwOffset;
    DWORD dwSize;
} MW_LISTCHUNK;

typedef struct {
    BOOL          bValid;
    DWORD         dwRiffSize;
    MW_WAVEFORMAT fmt;
    DWORD         dwFmtOffset;
    DWORD         dwFmtSize;
    DWORD         dwDataOffset;
    DWORD         dwDataSize;
    BOOL          bHasFact;
    DWORD         dwFactSamples;
    DWORD         dwFactOffset;
    DWORD         dwFactSize;
    DWORD         dwListCount;
    MW_LISTCHUNK  lists[MAX_LIST_CHUNKS];
} MW_RIFFINFO;

typedef struct {
    BOOL            bInUse;
    DWORD           wDeviceID;
    UINT            wMode;
    DWORD           dTimeFormat;
    UINT            wSeconds;
    UINT            Direction;
    UINT            wTaskState;
    UINT            idOut;
    UINT            idIn;
    DWORD           dCur;
    DWORD           dFrom;
    DWORD           dTo;
    DWORD           dSize;
    DWORD           dRiffData;
    DWORD           dWaveDataStartNode;
    DWORD           dWaveDataCurrentNode;
    DWORD           dVirtualWaveDataStart;
    DWORD           dWaveTempDataLength;
    DWORD           dLevel;
    UINT            wTaskError;
    DWORD           dAudioBufferLen;
    UINT            wFormatSize;
    BOOL            bSeeking;
    DWORD           dLastNotify;
    MW_WAVEFORMAT   fmt;
    MW_WAVEDATANODE nodes[MAX_DATA_NODES];
    MW_RIFFINFO     riff;
} MW_WAVEDESC;

/* ---- Global static pools ---- */

static MW_WAVEDESC g_devices[MAX_DEVICES];
static BYTE        g_scratch[MAX_SCRATCH_BYTES];
static UINT        g_cWaveOutMax = 1;
static UINT        g_cWaveInMax = 1;
static UINT        g_wAudioSeconds = AudioSecondsDefault;

static MW_WAVEDESC *mw_get_dev(DWORD dev_id) {
    if (dev_id >= MAX_DEVICES || !g_devices[dev_id].bInUse) {
        return NULL;
    }
    return &g_devices[dev_id];
}

/* ---- Config helpers (config.c) ---- */

WASM_EXPORT
UINT mw_clamp_audio_seconds(UINT seconds) {
    if (seconds == 0) {
        return AudioSecondsDefault;
    }
    if (seconds < MinAudioSeconds) {
        return MinAudioSeconds;
    }
    if (seconds > MaxAudioSeconds) {
        return MaxAudioSeconds;
    }
    return seconds;
}

WASM_EXPORT
void mw_set_device_caps(UINT out_count, UINT in_count, UINT audio_seconds) {
    g_cWaveOutMax = out_count;
    g_cWaveInMax = in_count;
    g_wAudioSeconds = mw_clamp_audio_seconds(audio_seconds);
}

WASM_EXPORT
BYTE *mw_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT
DWORD mw_get_scratch_size(void) {
    return MAX_SCRATCH_BYTES;
}

/* ---- MMIO error mapping (mciwave.c SetMMIOError) ---- */

WASM_EXPORT
UINT mw_mmio_to_mci_error(UINT mmio_err) {
    switch (mmio_err) {
    case 0:
        return 0;
    case MMIOERR_FILENOTFOUND:
    case MMIOERR_CANNOTOPEN:
        return MCIERR_FILE_NOT_FOUND;
    case MMIOERR_OUTOFMEMORY:
        return MCIERR_OUT_OF_MEMORY;
    case MMIOERR_CANNOTREAD:
    case MMIOERR_CANNOTSEEK:
        return MCIERR_FILE_READ;
    case MMIOERR_CANNOTWRITE:
    case MMIOERR_CANNOTEXPAND:
        return MCIERR_FILE_WRITE;
    case MMIOERR_CHUNKNOTFOUND:
    default:
        return MCIERR_INVALID_FILE;
    }
}

/* ---- Format validation & PCM math ---- */

WASM_EXPORT
BOOL mw_validate_format(const MW_WAVEFORMAT *fmt) {
    if (!fmt) {
        return FALSE;
    }
    if (fmt->nChannels == 0 || fmt->nChannels > 32) {
        return FALSE;
    }
    if (fmt->nSamplesPerSec == 0 || fmt->nSamplesPerSec > 384000) {
        return FALSE;
    }
    if (fmt->nBlockAlign == 0) {
        return FALSE;
    }
    if (fmt->nAvgBytesPerSec == 0) {
        return FALSE;
    }
    if (fmt->wFormatTag == WAVE_FORMAT_PCM) {
        if (fmt->wBitsPerSample != 8 && fmt->wBitsPerSample != 16 &&
            fmt->wBitsPerSample != 24 && fmt->wBitsPerSample != 32) {
            return FALSE;
        }
        WORD expected_align = (WORD)((fmt->nChannels * fmt->wBitsPerSample) / 8);
        if (fmt->nBlockAlign != expected_align) {
            return FALSE;
        }
        if (fmt->nAvgBytesPerSec != fmt->nSamplesPerSec * (DWORD)expected_align) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT
BOOL mw_fill_pcm_format(MW_WAVEFORMAT *fmt, WORD channels, DWORD sample_rate,
                        WORD bits_per_sample) {
    if (!fmt) {
        return FALSE;
    }
    if (channels == 0 || channels > 32 || sample_rate == 0 || sample_rate > 384000) {
        return FALSE;
    }
    if (bits_per_sample != 8 && bits_per_sample != 16 &&
        bits_per_sample != 24 && bits_per_sample != 32) {
        return FALSE;
    }
    mw_memset(fmt, 0, sizeof(*fmt));
    fmt->wFormatTag = WAVE_FORMAT_PCM;
    fmt->nChannels = channels;
    fmt->nSamplesPerSec = sample_rate;
    fmt->wBitsPerSample = bits_per_sample;
    fmt->nBlockAlign = (WORD)((channels * bits_per_sample) / 8);
    fmt->nAvgBytesPerSec = sample_rate * (DWORD)fmt->nBlockAlign;
    fmt->cbSize = 0;
    return TRUE;
}

/* ---- RIFF / WAVE parser and builder ---- */

static BOOL parse_fmt_chunk(const BYTE *buf, DWORD size, MW_WAVEFORMAT *out) {
    /* Minimum PCMWAVEFORMAT is 16 bytes (14 bytes for legacy WAVEFORMAT). */
    if (size < 14) {
        return FALSE;
    }
    mw_memset(out, 0, sizeof(*out));
    out->wFormatTag = read_le16(buf + 0);
    out->nChannels = read_le16(buf + 2);
    out->nSamplesPerSec = read_le32(buf + 4);
    out->nAvgBytesPerSec = read_le32(buf + 8);
    out->nBlockAlign = read_le16(buf + 12);
    if (size >= 16) {
        out->wBitsPerSample = read_le16(buf + 14);
    }
    if (size >= 18) {
        out->cbSize = read_le16(buf + 16);
    }
    if (out->wFormatTag == WAVE_FORMAT_PCM) {
        if (size < 16) {
            return FALSE;
        }
        return mw_validate_format(out);
    }
    return (out->nChannels > 0 && out->nSamplesPerSec > 0 &&
            out->nAvgBytesPerSec > 0 && out->nBlockAlign > 0);
}

WASM_EXPORT
UINT mw_parse_riff_wave(const BYTE *buf, DWORD len, MW_RIFFINFO *out) {
    if (!buf || !out) {
        return MCIERR_INVALID_FILE;
    }
    mw_memset(out, 0, sizeof(*out));

    if (len < 12) {
        return MCIERR_INVALID_FILE;
    }
    if (read_le32(buf + 0) != mmioRIFF) {
        return MCIERR_INVALID_FILE;
    }
    DWORD riff_size = read_le32(buf + 4);
    if (read_le32(buf + 8) != mmioWAVE) {
        return MCIERR_INVALID_FILE;
    }
    if (riff_size < 4) {
        return MCIERR_INVALID_FILE;
    }
    DWORD total_end = 8U + riff_size;
    if (total_end > len) {
        total_end = len;
    }
    out->dwRiffSize = riff_size;

    BOOL has_fmt = FALSE;
    BOOL has_data = FALSE;
    DWORD pos = 12;

    while (pos + 8 <= total_end) {
        DWORD ck_id = read_le32(buf + pos);
        DWORD ck_size = read_le32(buf + pos + 4);
        DWORD data_off = pos + 8;

        if (ck_size > total_end - data_off) {
            return MCIERR_INVALID_FILE;
        }

        if (ck_id == mmioFMT && !has_fmt) {
            if (!parse_fmt_chunk(buf + data_off, ck_size, &out->fmt)) {
                return MCIERR_INVALID_FILE;
            }
            out->dwFmtOffset = data_off;
            out->dwFmtSize = ck_size;
            has_fmt = TRUE;
        } else if (ck_id == mmioDATA && !has_data) {
            out->dwDataOffset = data_off;
            out->dwDataSize = ck_size;
            has_data = TRUE;
        } else if (ck_id == mmioFACT && !out->bHasFact) {
            if (ck_size >= 4) {
                out->bHasFact = TRUE;
                out->dwFactSamples = read_le32(buf + data_off);
                out->dwFactOffset = data_off;
                out->dwFactSize = ck_size;
            }
        } else if (ck_id == mmioLIST) {
            if (ck_size >= 4 && out->dwListCount < MAX_LIST_CHUNKS) {
                MW_LISTCHUNK *lc = &out->lists[out->dwListCount++];
                lc->fccListType = read_le32(buf + data_off);
                lc->dwOffset = data_off;
                lc->dwSize = ck_size;
            }
        }

        /* RIFF chunks are word-aligned (padded to even byte count). */
        DWORD step = ck_size + (ck_size & 1U);
        if (step > total_end - data_off) {
            pos = total_end;
        } else {
            pos = data_off + step;
        }
    }

    if (!has_fmt || !has_data) {
        return MCIERR_INVALID_FILE;
    }

    out->bValid = TRUE;
    return 0;
}

/*
 * Builds a RIFF/WAVE header (with optional fact chunk for non-PCM or when
 * include_fact is non-zero). Returns total header bytes written to out,
 * or 0 if out_cap is too small or the format is invalid.
 */
WASM_EXPORT
DWORD mw_build_riff_wave_header(BYTE *out, DWORD out_cap,
                                const MW_WAVEFORMAT *fmt,
                                DWORD data_size,
                                BOOL include_fact,
                                DWORD fact_samples) {
    if (!out || !fmt || !mw_validate_format(fmt)) {
        return 0;
    }
    DWORD fmt_size = (fmt->wFormatTag == WAVE_FORMAT_PCM) ? 16U : 18U;
    DWORD fact_total = include_fact ? 12U : 0U;
    DWORD header_size = 12U + (8U + fmt_size) + fact_total + 8U;
    if (out_cap < header_size) {
        return 0;
    }
    DWORD data_pad = data_size & 1U;
    DWORD riff_size = (header_size - 8U) + data_size + data_pad;

    DWORD pos = 0;
    write_le32(out + pos, mmioRIFF); pos += 4;
    write_le32(out + pos, riff_size); pos += 4;
    write_le32(out + pos, mmioWAVE); pos += 4;

    write_le32(out + pos, mmioFMT); pos += 4;
    write_le32(out + pos, fmt_size); pos += 4;
    write_le16(out + pos, fmt->wFormatTag); pos += 2;
    write_le16(out + pos, fmt->nChannels); pos += 2;
    write_le32(out + pos, fmt->nSamplesPerSec); pos += 4;
    write_le32(out + pos, fmt->nAvgBytesPerSec); pos += 4;
    write_le16(out + pos, fmt->nBlockAlign); pos += 2;
    write_le16(out + pos, fmt->wBitsPerSample); pos += 2;
    if (fmt_size >= 18U) {
        write_le16(out + pos, fmt->cbSize); pos += 2;
    }

    if (include_fact) {
        write_le32(out + pos, mmioFACT); pos += 4;
        write_le32(out + pos, 4U); pos += 4;
        write_le32(out + pos, fact_samples); pos += 4;
    }

    write_le32(out + pos, mmioDATA); pos += 4;
    write_le32(out + pos, data_size); pos += 4;

    return pos;
}

/*
 * Computes peak/level sample value from 8-bit unsigned or 16-bit signed PCM
 * matching NUM_LEVEL_SAMPLES semantics in mciwave.
 */
WASM_EXPORT
DWORD mw_compute_pcm_level(const BYTE *buf, DWORD len, WORD bits_per_sample) {
    if (!buf || len == 0) {
        return 0;
    }
    DWORD peak = 0;
    if (bits_per_sample == 8) {
        DWORD count = len < NUM_LEVEL_SAMPLES ? len : NUM_LEVEL_SAMPLES;
        for (DWORD i = 0; i < count; i++) {
            int32_t s = (int32_t)buf[i] - 128;
            if (s < 0) {
                s = -s;
            }
            if ((DWORD)s > peak) {
                peak = (DWORD)s;
            }
        }
        return peak;
    }
    if (bits_per_sample == 16) {
        DWORD samples = len / 2U;
        if (samples > NUM_LEVEL_SAMPLES) {
            samples = NUM_LEVEL_SAMPLES;
        }
        for (DWORD i = 0; i < samples; i++) {
            int16_t s = (int16_t)read_le16(buf + i * 2U);
            int32_t a = (s == -32768) ? 32767 : (s < 0 ? -s : s);
            if ((DWORD)a > peak) {
                peak = (DWORD)a;
            }
        }
        return peak;
    }
    return 0;
}

/* ---- Time/sample/byte conversion (mciwave.c time2bytes/bytes2time) ---- */

WASM_EXPORT
DWORD mw_time_to_bytes_fmt(const MW_WAVEFORMAT *fmt, DWORD time_val, DWORD format) {
    if (!fmt || fmt->nAvgBytesPerSec == 0 || fmt->nSamplesPerSec == 0 ||
        fmt->nBlockAlign == 0) {
        return 0;
    }
    if (format == MCI_FORMAT_SAMPLES) {
        DWORD bytes = mw_muldiv(time_val, fmt->nAvgBytesPerSec, fmt->nSamplesPerSec);
        return (bytes / (DWORD)fmt->nBlockAlign) * (DWORD)fmt->nBlockAlign;
    }
    if (format == MCI_FORMAT_MILLISECONDS) {
        return mw_muldiv(time_val, fmt->nAvgBytesPerSec, 1000U);
    }
    return time_val;
}

WASM_EXPORT
DWORD mw_bytes_to_time_fmt(const MW_WAVEFORMAT *fmt, DWORD byte_val, DWORD format) {
    if (!fmt || fmt->nAvgBytesPerSec == 0 || fmt->nSamplesPerSec == 0) {
        return 0;
    }
    if (format == MCI_FORMAT_SAMPLES) {
        return mw_muldiv(byte_val, fmt->nSamplesPerSec, fmt->nAvgBytesPerSec);
    }
    if (format == MCI_FORMAT_MILLISECONDS) {
        return mw_muldiv(byte_val, 1000U, fmt->nAvgBytesPerSec);
    }
    return byte_val;
}

static DWORD mw_rounded_byte_pos(const MW_WAVEDESC *pwd, DWORD time_val, DWORD format) {
    DWORD bytes = mw_time_to_bytes_fmt(&pwd->fmt, time_val, format);
    if (bytes >= pwd->dSize && pwd->Direction == DIRECTION_OUTPUT) {
        return pwd->dSize;
    }
    if (pwd->fmt.nBlockAlign == 0) {
        return bytes;
    }
    DWORD a = (DWORD)pwd->fmt.nBlockAlign;
    return bytes - (bytes % a);
}

static DWORD mw_verify_range_start(const MW_WAVEDESC *pwd, DWORD start_val) {
    DWORD max_time = mw_bytes_to_time_fmt(&pwd->fmt, pwd->dSize, pwd->dTimeFormat);
    if (start_val <= max_time) {
        DWORD pos = mw_rounded_byte_pos(pwd, start_val, pwd->dTimeFormat);
        return (pos > pwd->dSize) ? pwd->dSize : pos;
    }
    return 0xFFFFFFFFU;
}

static DWORD mw_verify_range_end(const MW_WAVEDESC *pwd, DWORD end_val, BOOL verify_len) {
    DWORD time_size = mw_bytes_to_time_fmt(&pwd->fmt, pwd->dSize, pwd->dTimeFormat);
    if (!verify_len || end_val <= time_size) {
        if (end_val == time_size) {
            return pwd->dSize;
        }
        DWORD pos = mw_rounded_byte_pos(pwd, end_val, pwd->dTimeFormat);
        if (verify_len && pos > pwd->dSize) {
            pos = pwd->dSize;
        }
        return pos;
    }
    return 0xFFFFFFFFU;
}

/* ---- Data node list helpers (mciwave.c / mwplay.c) ---- */

static void mw_init_nodes(MW_WAVEDESC *pwd, DWORD initial_size) {
    for (DWORD i = 0; i < MAX_DATA_NODES; i++) {
        pwd->nodes[i].dDataStart = 0;
        pwd->nodes[i].dDataLength = FREE_NODE_LENGTH;
        pwd->nodes[i].dTotalLength = 0;
        pwd->nodes[i].dNextWaveDataNode = ENDOFNODES;
    }
    pwd->nodes[0].dDataStart = 0;
    pwd->nodes[0].dDataLength = initial_size;
    pwd->nodes[0].dTotalLength = initial_size;
    pwd->nodes[0].dNextWaveDataNode = ENDOFNODES;
    pwd->dWaveDataStartNode = 0;
    pwd->dWaveDataCurrentNode = 0;
    pwd->dVirtualWaveDataStart = 0;
}

static void mw_set_cur_pos(MW_WAVEDESC *pwd, DWORD byte_offset) {
    if (byte_offset > pwd->dSize) {
        byte_offset = pwd->dSize;
    }
    DWORD cur_idx;
    if (byte_offset >= pwd->dVirtualWaveDataStart) {
        cur_idx = pwd->dWaveDataCurrentNode;
    } else {
        cur_idx = pwd->dWaveDataStartNode;
        pwd->dVirtualWaveDataStart = 0;
    }
    while (cur_idx < MAX_DATA_NODES) {
        MW_WAVEDATANODE *n = &pwd->nodes[cur_idx];
        if (n->dDataLength == FREE_NODE_LENGTH) {
            break;
        }
        if (byte_offset <= pwd->dVirtualWaveDataStart + n->dDataLength ||
            n->dNextWaveDataNode == ENDOFNODES) {
            break;
        }
        pwd->dVirtualWaveDataStart += n->dDataLength;
        cur_idx = n->dNextWaveDataNode;
    }
    pwd->dWaveDataCurrentNode = cur_idx;
    pwd->dFrom = byte_offset;
    pwd->dCur = byte_offset;
}

/* ---- Device lifecycle ---- */

WASM_EXPORT
void mw_reset_all(void) {
    mw_memset(g_devices, 0, sizeof(g_devices));
    mw_memset(g_scratch, 0, sizeof(g_scratch));
    g_cWaveOutMax = 1;
    g_cWaveInMax = 1;
    g_wAudioSeconds = AudioSecondsDefault;
}

/*
 * Opens a device slot with a default PCM format (11025 Hz, 8-bit mono,
 * matching historical MCIWAVE new-file default). Returns device ID or -1.
 */
WASM_EXPORT
int32_t mw_open(void) {
    for (DWORD i = 0; i < MAX_DEVICES; i++) {
        if (!g_devices[i].bInUse) {
            MW_WAVEDESC *pwd = &g_devices[i];
            mw_memset(pwd, 0, sizeof(*pwd));
            pwd->bInUse = TRUE;
            pwd->wDeviceID = i;
            pwd->wMode = 0;
            pwd->dTimeFormat = MCI_FORMAT_MILLISECONDS;
            pwd->wSeconds = g_wAudioSeconds;
            pwd->Direction = DIRECTION_OUTPUT;
            pwd->wTaskState = TASKIDLE;
            pwd->idOut = WAVE_MAPPER;
            pwd->idIn = WAVE_MAPPER;
            pwd->dTo = INFINITEFILESIZE;
            mw_fill_pcm_format(&pwd->fmt, 1, 11025, 8);
            pwd->wFormatSize = 16;
            pwd->dAudioBufferLen = mw_block_align_up(pwd->fmt.nAvgBytesPerSec, pwd->fmt.nBlockAlign);
            mw_init_nodes(pwd, 0);
            return (int32_t)i;
        }
    }
    return -1;
}

/*
 * Opens a device slot from a RIFF/WAVE buffer in memory.
 * On failure, writes the MCIERR_* code to *out_err (if non-null) and returns -1.
 */
WASM_EXPORT
int32_t mw_open_riff(const BYTE *buf, DWORD len, UINT *out_err) {
    MW_RIFFINFO info;
    UINT err = mw_parse_riff_wave(buf, len, &info);
    if (err != 0) {
        if (out_err) {
            *out_err = err;
        }
        return -1;
    }
    int32_t id = mw_open();
    if (id < 0) {
        if (out_err) {
            *out_err = MCIERR_OUT_OF_MEMORY;
        }
        return -1;
    }
    MW_WAVEDESC *pwd = &g_devices[id];
    pwd->fmt = info.fmt;
    pwd->wFormatSize = (info.dwFmtSize < 16U) ? 16U : info.dwFmtSize;
    pwd->dRiffData = info.dwDataOffset;
    pwd->dSize = info.dwDataSize;
    pwd->dTo = info.dwDataSize;
    pwd->dAudioBufferLen = mw_block_align_up(pwd->fmt.nAvgBytesPerSec, pwd->fmt.nBlockAlign);
    pwd->riff = info;
    mw_init_nodes(pwd, info.dwDataSize);
    if (out_err) {
        *out_err = 0;
    }
    return id;
}

WASM_EXPORT
UINT mw_close(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    pwd->wTaskState = TASKCLOSE;
    mw_memset(pwd, 0, sizeof(*pwd));
    return 0;
}

/* ---- Conversion wrappers bound to an open device ---- */

WASM_EXPORT
DWORD mw_time_to_bytes(DWORD dev_id, DWORD time_val, DWORD format) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return 0;
    }
    return mw_time_to_bytes_fmt(&pwd->fmt, time_val, format);
}

WASM_EXPORT
DWORD mw_bytes_to_time(DWORD dev_id, DWORD byte_val, DWORD format) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return 0;
    }
    return mw_bytes_to_time_fmt(&pwd->fmt, byte_val, format);
}

/* ---- Internal stop/range helpers ---- */

static void mw_stop_internal(MW_WAVEDESC *pwd) {
    if (pwd->wTaskState == TASKBUSY) {
        if (pwd->dLastNotify == 0) {
            pwd->dLastNotify = MCI_NOTIFY_ABORTED;
        }
        pwd->wMode = 0;
        pwd->wTaskState = TASKIDLE;
    }
    pwd->bSeeking = FALSE;
}

static UINT mw_set_range(MW_WAVEDESC *pwd, DWORD flags, DWORD from_val, DWORD to_val,
                         UINT direction) {
    DWORD new_from;
    DWORD new_to;

    pwd->Direction = direction;

    if (flags & MCI_FROM) {
        new_from = mw_verify_range_start(pwd, from_val);
        if (new_from == 0xFFFFFFFFU) {
            return MCIERR_OUTOFRANGE;
        }
    } else {
        new_from = pwd->dCur;
    }

    if (flags & MCI_TO) {
        new_to = mw_verify_range_end(pwd, to_val, direction == DIRECTION_OUTPUT);
        if (new_to == 0xFFFFFFFFU) {
            return MCIERR_OUTOFRANGE;
        }
    } else {
        new_to = (direction == DIRECTION_OUTPUT) ? pwd->dSize : INFINITEFILESIZE;
    }

    if (new_to < new_from) {
        return MCIERR_OUTOFRANGE;
    }

    mw_set_cur_pos(pwd, new_from);
    pwd->dFrom = new_from;
    pwd->dTo = new_to;
    return 0;
}

/* ---- State machine commands (mciwave.c) ---- */

WASM_EXPORT
UINT mw_get_mode(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCI_MODE_NOT_READY;
    }
    if (pwd->wTaskState == TASKINIT) {
        return MCI_MODE_NOT_READY;
    }
    if (pwd->bSeeking) {
        return MCI_MODE_SEEK;
    }
    if (pwd->wTaskState == TASKBUSY) {
        if (pwd->wMode & (MODE_PAUSED | COMMAND_CUE | MODE_HOLDING)) {
            return MCI_MODE_PAUSE;
        }
        if (pwd->wMode & COMMAND_PLAY) {
            return MCI_MODE_PLAY;
        }
        return MCI_MODE_RECORD;
    }
    if (pwd->wTaskState == TASKIDLE) {
        return MCI_MODE_STOP;
    }
    return MCI_MODE_NOT_READY;
}

WASM_EXPORT
UINT mw_play(DWORD dev_id, DWORD flags, DWORD from_val, DWORD to_val) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (g_cWaveOutMax == 0) {
        return MCIERR_WAVE_OUTPUTSINUSE;
    }
    DWORD allowed = MCI_NOTIFY | MCI_WAIT | MCI_FROM | MCI_TO |
                    MCI_MCIWAVE_PLAY_HOLD | MCI_MCIWAVE_CUE;
    if (flags & ~allowed) {
        return MCIERR_UNRECOGNIZED_KEYWORD;
    }

    UINT err = mw_set_range(pwd, flags, from_val, to_val, DIRECTION_OUTPUT);
    if (err != 0) {
        return err;
    }

    DWORD mode = COMMAND_NEW | COMMAND_PLAY | MODE_PLAYING;
    if (flags & MCI_MCIWAVE_CUE) {
        mode |= COMMAND_CUE | MODE_CUED;
    }
    if (flags & MCI_MCIWAVE_PLAY_HOLD) {
        mode |= COMMAND_HOLD;
    }
    pwd->wMode = mode;
    pwd->wTaskState = TASKBUSY;
    pwd->wTaskError = 0;
    pwd->bSeeking = FALSE;
    pwd->dLastNotify = (flags & MCI_NOTIFY) ? MCI_NOTIFY_SUCCESSFUL : 0;
    return 0;
}

WASM_EXPORT
UINT mw_record(DWORD dev_id, DWORD flags, DWORD from_val, DWORD to_val, BOOL overwrite) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (g_cWaveInMax == 0) {
        return MCIERR_WAVE_INPUTSINUSE;
    }
    DWORD allowed = MCI_NOTIFY | MCI_WAIT | MCI_FROM | MCI_TO | MCI_MCIWAVE_CUE;
    if (flags & ~allowed) {
        return MCIERR_UNRECOGNIZED_KEYWORD;
    }

    UINT err = mw_set_range(pwd, flags, from_val, to_val, DIRECTION_INPUT);
    if (err != 0) {
        return err;
    }

    DWORD mode = COMMAND_NEW | (overwrite ? (COMMAND_OVERWRITE | MODE_OVERWRITE)
                                          : (COMMAND_INSERT | MODE_INSERT));
    if (flags & MCI_MCIWAVE_CUE) {
        mode |= COMMAND_CUE | MODE_CUED;
    }
    pwd->wMode = mode;
    pwd->wTaskState = TASKBUSY;
    pwd->wTaskError = 0;
    pwd->bSeeking = FALSE;
    pwd->dLastNotify = (flags & MCI_NOTIFY) ? MCI_NOTIFY_SUCCESSFUL : 0;
    return 0;
}

WASM_EXPORT
UINT mw_pause(DWORD dev_id, DWORD flags) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (flags & ~(MCI_NOTIFY | MCI_WAIT)) {
        return MCIERR_UNRECOGNIZED_KEYWORD;
    }
    if (pwd->wTaskState == TASKBUSY &&
        !(pwd->wMode & (COMMAND_CUE | MODE_HOLDING))) {
        if (pwd->wMode & MODE_CLEANUP) {
            return MCIERR_NONAPPLICABLE_FUNCTION;
        }
        pwd->wMode |= MODE_PAUSED;
        return 0;
    }
    return MCIERR_NONAPPLICABLE_FUNCTION;
}

WASM_EXPORT
UINT mw_resume(DWORD dev_id, DWORD flags) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (flags & ~(MCI_NOTIFY | MCI_WAIT)) {
        return MCIERR_UNRECOGNIZED_KEYWORD;
    }
    if (pwd->wTaskState == TASKBUSY) {
        if (!(pwd->wMode & COMMAND_CUE) && (pwd->wMode & MODE_PAUSED)) {
            pwd->wMode &= ~MODE_PAUSED;
        }
        return 0;
    }
    return MCIERR_NONAPPLICABLE_FUNCTION;
}

WASM_EXPORT
UINT mw_stop(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    mw_stop_internal(pwd);
    return 0;
}

WASM_EXPORT
UINT mw_cue(DWORD dev_id, DWORD flags) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    DWORD wave_flags = flags & ~(MCI_NOTIFY | MCI_WAIT);
    if (wave_flags != (wave_flags & (MCI_WAVE_INPUT | MCI_WAVE_OUTPUT))) {
        return MCIERR_UNRECOGNIZED_KEYWORD;
    }

    UINT direction;
    switch (wave_flags) {
    case MCI_WAVE_INPUT:
        direction = DIRECTION_INPUT;
        break;
    case MCI_WAVE_OUTPUT:
    case 0:
        direction = DIRECTION_OUTPUT;
        break;
    default:
        return MCIERR_FLAGS_NOT_COMPATIBLE;
    }

    if (pwd->wTaskState == TASKBUSY) {
        if ((pwd->wMode & COMMAND_CUE) && pwd->Direction == direction) {
            pwd->dLastNotify = MCI_NOTIFY_SUPERSEDED;
            return 0;
        }
        return MCIERR_NONAPPLICABLE_FUNCTION;
    }

    DWORD setup_flags = (flags & (MCI_NOTIFY | MCI_WAIT)) | MCI_MCIWAVE_CUE;
    if (direction == DIRECTION_OUTPUT) {
        return mw_play(dev_id, setup_flags, 0, 0);
    }
    return mw_record(dev_id, setup_flags, 0, 0, FALSE);
}

WASM_EXPORT
UINT mw_seek(DWORD dev_id, DWORD flags, DWORD to_val) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    DWORD cmd_flags = flags & ~(MCI_NOTIFY | MCI_WAIT);
    if (cmd_flags == 0) {
        return MCIERR_MISSING_PARAMETER;
    }
    if (cmd_flags != (cmd_flags & (MCI_TO | MCI_SEEK_TO_START | MCI_SEEK_TO_END))) {
        return MCIERR_UNRECOGNIZED_KEYWORD;
    }

    DWORD byte_pos;
    switch (cmd_flags) {
    case MCI_TO:
        byte_pos = mw_verify_range_end(pwd, to_val, TRUE);
        if (byte_pos == 0xFFFFFFFFU) {
            return MCIERR_OUTOFRANGE;
        }
        break;
    case MCI_SEEK_TO_START:
        byte_pos = 0;
        break;
    case MCI_SEEK_TO_END:
        byte_pos = pwd->dSize;
        break;
    default:
        return MCIERR_FLAGS_NOT_COMPATIBLE;
    }

    mw_stop_internal(pwd);
    mw_set_cur_pos(pwd, byte_pos);
    return 0;
}

WASM_EXPORT
UINT mw_advance(DWORD dev_id, DWORD bytes) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (pwd->wTaskState != TASKBUSY || (pwd->wMode & (MODE_PAUSED | COMMAND_CUE | MODE_HOLDING))) {
        return 0;
    }
    if (pwd->Direction == DIRECTION_OUTPUT) {
        DWORD next = pwd->dCur + bytes;
        if (next >= pwd->dTo || next >= pwd->dSize) {
            DWORD end = (pwd->dTo < pwd->dSize) ? pwd->dTo : pwd->dSize;
            mw_set_cur_pos(pwd, end);
            if (pwd->wMode & COMMAND_HOLD) {
                pwd->wMode |= MODE_HOLDING;
            } else {
                pwd->wMode = 0;
                pwd->wTaskState = TASKIDLE;
            }
            pwd->dLastNotify = MCI_NOTIFY_SUCCESSFUL;
        } else {
            mw_set_cur_pos(pwd, next);
        }
    } else {
        DWORD next = pwd->dCur + bytes;
        if (next > pwd->dTo) {
            next = pwd->dTo;
        }
        if (next > pwd->dSize) {
            pwd->dSize = next;
        }
        mw_set_cur_pos(pwd, next);
        if (pwd->dCur >= pwd->dTo) {
            pwd->wMode = 0;
            pwd->wTaskState = TASKIDLE;
            pwd->dLastNotify = MCI_NOTIFY_SUCCESSFUL;
        }
    }
    return 0;
}

WASM_EXPORT
UINT mw_set_time_format(DWORD dev_id, DWORD time_format) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (time_format == MCI_FORMAT_MILLISECONDS ||
        time_format == MCI_FORMAT_SAMPLES ||
        (time_format == MCI_FORMAT_BYTES && pwd->fmt.wFormatTag == WAVE_FORMAT_PCM)) {
        pwd->dTimeFormat = time_format;
        return 0;
    }
    return MCIERR_BAD_TIME_FORMAT;
}

WASM_EXPORT
UINT mw_set(DWORD dev_id, DWORD flags, const MW_WAVEFORMAT *new_fmt,
            DWORD time_format, UINT in_id, UINT out_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    flags &= ~(MCI_NOTIFY | MCI_WAIT);
    if (flags == 0) {
        return MCIERR_MISSING_PARAMETER;
    }

    UINT ret = 0;
    if (flags & (MCI_WAVE_INPUT | MCI_WAVE_OUTPUT)) {
        mw_stop_internal(pwd);
        if (flags & MCI_WAVE_INPUT) {
            if (in_id < g_cWaveInMax) {
                pwd->idIn = in_id;
            } else {
                ret = MCIERR_OUTOFRANGE;
            }
        }
        if (flags & MCI_WAVE_OUTPUT) {
            if (out_id < g_cWaveOutMax) {
                pwd->idOut = out_id;
            } else {
                ret = MCIERR_OUTOFRANGE;
            }
        }
    }
    if (flags & MCI_WAVE_SET_ANYINPUT) {
        pwd->idIn = WAVE_MAPPER;
    }
    if (flags & MCI_WAVE_SET_ANYOUTPUT) {
        pwd->idOut = WAVE_MAPPER;
    }
    if (flags & MCI_SET_TIME_FORMAT) {
        UINT tf_err = mw_set_time_format(dev_id, time_format);
        if (tf_err != 0) {
            ret = tf_err;
        }
    }
    DWORD fmt_flags = MCI_WAVE_SET_FORMATTAG | MCI_WAVE_SET_CHANNELS |
                      MCI_WAVE_SET_SAMPLESPERSEC | MCI_WAVE_SET_AVGBYTESPERSEC |
                      MCI_WAVE_SET_BLOCKALIGN | MCI_WAVE_SET_BITSPERSAMPLE;
    if (flags & fmt_flags) {
        if (pwd->dSize != 0) {
            ret = MCIERR_NONAPPLICABLE_FUNCTION;
        } else if (!new_fmt) {
            ret = MCIERR_MISSING_PARAMETER;
        } else {
            MW_WAVEFORMAT saved = pwd->fmt;
            mw_stop_internal(pwd);
            if (flags & MCI_WAVE_SET_FORMATTAG) {
                pwd->fmt.wFormatTag = new_fmt->wFormatTag;
            }
            if (flags & MCI_WAVE_SET_CHANNELS) {
                pwd->fmt.nChannels = new_fmt->nChannels;
            }
            if (flags & MCI_WAVE_SET_SAMPLESPERSEC) {
                pwd->fmt.nSamplesPerSec = new_fmt->nSamplesPerSec;
            }
            if (flags & MCI_WAVE_SET_AVGBYTESPERSEC) {
                pwd->fmt.nAvgBytesPerSec = new_fmt->nAvgBytesPerSec;
            }
            if (flags & MCI_WAVE_SET_BITSPERSAMPLE) {
                if (pwd->fmt.wFormatTag == WAVE_FORMAT_PCM) {
                    pwd->fmt.wBitsPerSample = new_fmt->wBitsPerSample;
                } else {
                    ret = MCIERR_UNSUPPORTED_FUNCTION;
                }
            }
            if (flags & MCI_WAVE_SET_BLOCKALIGN) {
                pwd->fmt.nBlockAlign = new_fmt->nBlockAlign;
            } else if (pwd->fmt.wFormatTag == WAVE_FORMAT_PCM &&
                       pwd->fmt.wBitsPerSample > 0) {
                pwd->fmt.nBlockAlign = (WORD)((pwd->fmt.nChannels * pwd->fmt.wBitsPerSample) / 8);
            }
            if (!mw_validate_format(&pwd->fmt)) {
                pwd->fmt = saved;
                ret = MCIERR_OUTOFRANGE;
            } else {
                pwd->dAudioBufferLen = mw_block_align_up(pwd->fmt.nAvgBytesPerSec,
                                                         pwd->fmt.nBlockAlign);
            }
        }
    }
    if (flags & (MCI_SET_DOOR_OPEN | MCI_SET_DOOR_CLOSED | MCI_SET_AUDIO |
                 MCI_SET_VIDEO | MCI_SET_ON | MCI_SET_OFF)) {
        ret = MCIERR_UNSUPPORTED_FUNCTION;
    }
    return ret;
}

WASM_EXPORT
UINT mw_status(DWORD dev_id, DWORD flags, DWORD item, DWORD track, DWORD *out_val) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (!out_val) {
        return MCIERR_PARAM_OVERFLOW;
    }
    *out_val = 0;

    flags &= ~(MCI_NOTIFY | MCI_WAIT);
    if (!(flags & MCI_STATUS_ITEM)) {
        return MCIERR_MISSING_PARAMETER;
    }
    flags &= ~MCI_STATUS_ITEM;

    if ((flags & MCI_TRACK) &&
        !(item == MCI_STATUS_POSITION || item == MCI_STATUS_LENGTH)) {
        return MCIERR_FLAGS_NOT_COMPATIBLE;
    }
    if ((flags & MCI_STATUS_START) && item != MCI_STATUS_POSITION) {
        return MCIERR_FLAGS_NOT_COMPATIBLE;
    }

    switch (item) {
    case MCI_STATUS_POSITION:
        if (flags == 0) {
            *out_val = mw_bytes_to_time_fmt(&pwd->fmt, pwd->dCur, pwd->dTimeFormat);
            return 0;
        }
        if (flags == MCI_TRACK) {
            if (track != 1) {
                return MCIERR_OUTOFRANGE;
            }
            *out_val = 0;
            return 0;
        }
        if (flags == MCI_STATUS_START) {
            *out_val = 0;
            return 0;
        }
        return MCIERR_UNRECOGNIZED_KEYWORD;

    case MCI_STATUS_LENGTH:
        if (flags == 0) {
            *out_val = mw_bytes_to_time_fmt(&pwd->fmt, pwd->dSize, pwd->dTimeFormat);
            return 0;
        }
        if (flags == MCI_TRACK) {
            if (track != 1) {
                return MCIERR_OUTOFRANGE;
            }
            *out_val = mw_bytes_to_time_fmt(&pwd->fmt, pwd->dSize, pwd->dTimeFormat);
            return 0;
        }
        return MCIERR_UNRECOGNIZED_KEYWORD;

    case MCI_STATUS_NUMBER_OF_TRACKS:
    case MCI_STATUS_CURRENT_TRACK:
        *out_val = 1;
        return 0;

    case MCI_STATUS_READY:
    case MCI_STATUS_MEDIA_PRESENT:
        *out_val = TRUE;
        return MCI_RESOURCE_RETURNED;

    case MCI_STATUS_MODE:
        *out_val = mw_get_mode(dev_id);
        return MCI_RESOURCE_RETURNED;

    case MCI_STATUS_TIME_FORMAT:
        *out_val = pwd->dTimeFormat;
        return MCI_RESOURCE_RETURNED;

    case MCI_WAVE_STATUS_FORMATTAG:
        *out_val = pwd->fmt.wFormatTag;
        return (pwd->fmt.wFormatTag == WAVE_FORMAT_PCM) ? MCI_RESOURCE_RETURNED : 0;

    case MCI_WAVE_STATUS_CHANNELS:
        *out_val = pwd->fmt.nChannels;
        return 0;

    case MCI_WAVE_STATUS_SAMPLESPERSEC:
        *out_val = pwd->fmt.nSamplesPerSec;
        return 0;

    case MCI_WAVE_STATUS_AVGBYTESPERSEC:
        *out_val = pwd->fmt.nAvgBytesPerSec;
        return 0;

    case MCI_WAVE_STATUS_BLOCKALIGN:
        *out_val = pwd->fmt.nBlockAlign;
        return 0;

    case MCI_WAVE_STATUS_BITSPERSAMPLE:
        if (pwd->fmt.wFormatTag != WAVE_FORMAT_PCM) {
            return MCIERR_UNSUPPORTED_FUNCTION;
        }
        *out_val = pwd->fmt.wBitsPerSample;
        return 0;

    case MCI_WAVE_STATUS_LEVEL:
        *out_val = pwd->dLevel;
        return 0;

    case MCI_WAVE_INPUT:
        *out_val = pwd->idIn;
        return (pwd->idIn == WAVE_MAPPER) ? MCI_RESOURCE_RETURNED : 0;

    case MCI_WAVE_OUTPUT:
        *out_val = pwd->idOut;
        return (pwd->idOut == WAVE_MAPPER) ? MCI_RESOURCE_RETURNED : 0;

    default:
        return MCIERR_UNSUPPORTED_FUNCTION;
    }
}

WASM_EXPORT
UINT mw_get_dev_caps(DWORD dev_id, DWORD flags, DWORD item, DWORD *out_val) {
    (void)dev_id;
    if (!out_val) {
        return MCIERR_PARAM_OVERFLOW;
    }
    *out_val = 0;

    flags &= ~(MCI_NOTIFY | MCI_WAIT);
    if (!flags || !item) {
        return MCIERR_MISSING_PARAMETER;
    }
    if (flags != MCI_GETDEVCAPS_ITEM || item != (item & MCI_WAVE_CAPS_MASK)) {
        return MCIERR_UNRECOGNIZED_KEYWORD;
    }

    switch (item) {
    case MCI_WAVE_GETDEVCAPS_INPUTS:
        *out_val = g_cWaveInMax;
        return 0;
    case MCI_WAVE_GETDEVCAPS_OUTPUTS:
        *out_val = g_cWaveOutMax;
        return 0;
    case MCI_GETDEVCAPS_CAN_RECORD:
        *out_val = (g_cWaveInMax > 0) ? TRUE : FALSE;
        return MCI_RESOURCE_RETURNED;
    case MCI_GETDEVCAPS_CAN_PLAY:
        *out_val = (g_cWaveOutMax > 0) ? TRUE : FALSE;
        return MCI_RESOURCE_RETURNED;
    case MCI_GETDEVCAPS_CAN_SAVE:
    case MCI_GETDEVCAPS_HAS_AUDIO:
    case MCI_GETDEVCAPS_USES_FILES:
    case MCI_GETDEVCAPS_COMPOUND_DEVICE:
        *out_val = TRUE;
        return MCI_RESOURCE_RETURNED;
    case MCI_GETDEVCAPS_HAS_VIDEO:
    case MCI_GETDEVCAPS_CAN_EJECT:
        *out_val = FALSE;
        return MCI_RESOURCE_RETURNED;
    case MCI_GETDEVCAPS_DEVICE_TYPE:
        *out_val = MCI_DEVTYPE_WAVEFORM_AUDIO;
        return MCI_RESOURCE_RETURNED;
    default:
        return MCIERR_UNSUPPORTED_FUNCTION;
    }
}

WASM_EXPORT
DWORD mw_get_cur_bytes(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    return pwd ? pwd->dCur : 0;
}

WASM_EXPORT
DWORD mw_get_size_bytes(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    return pwd ? pwd->dSize : 0;
}

WASM_EXPORT
DWORD mw_get_buffer_len(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    return pwd ? pwd->dAudioBufferLen : 0;
}

WASM_EXPORT
DWORD mw_get_last_notify(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    return pwd ? pwd->dLastNotify : 0;
}

WASM_EXPORT
void mw_set_level(DWORD dev_id, DWORD level) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (pwd) {
        pwd->dLevel = level;
    }
}

WASM_EXPORT
void mw_set_data_size(DWORD dev_id, DWORD byte_size) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (pwd) {
        pwd->dSize = byte_size;
        if (pwd->dCur > byte_size) {
            pwd->dCur = byte_size;
        }
        if (pwd->dTo > byte_size) {
            pwd->dTo = byte_size;
        }
        mw_init_nodes(pwd, byte_size);
    }
}

/* ---- Direct pointer helpers for JS wasm callers ---- */

WASM_EXPORT
DWORD mw_riff_info_size(void) {
    return (DWORD)sizeof(MW_RIFFINFO);
}

WASM_EXPORT
DWORD mw_wave_format_size(void) {
    return (DWORD)sizeof(MW_WAVEFORMAT);
}

WASM_EXPORT
DWORD mw_get_riff_data_offset(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    return pwd ? pwd->dRiffData : 0;
}

WASM_EXPORT
DWORD mw_get_riff_fact_samples(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    return (pwd && pwd->riff.bHasFact) ? pwd->riff.dwFactSamples : 0;
}

WASM_EXPORT
DWORD mw_get_riff_list_count(DWORD dev_id) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    return pwd ? pwd->riff.dwListCount : 0;
}

WASM_EXPORT
DWORD mw_get_riff_list_type(DWORD dev_id, DWORD idx) {
    MW_WAVEDESC *pwd = mw_get_dev(dev_id);
    if (!pwd || idx >= pwd->riff.dwListCount) {
        return 0;
    }
    return pwd->riff.lists[idx].fccListType;
}
