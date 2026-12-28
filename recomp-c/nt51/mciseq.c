/*
 * NT 5.1 (Windows XP) mciseq.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/mmsystem.h:
 *       MCIERR_BASE / MCIERR_* / MCIERR_SEQ_* error codes,
 *       MCI_FORMAT_* constants, MCI_SEQ_FORMAT_SONGPTR, MCI_SEQ_DIV_*,
 *       MCI_SEQ_STATUS_*, MCI_SEQ_SET_*, MCI_MODE_*, MCI_DEVTYPE_SEQUENCER,
 *       MCI_SEEK_*, MCI_STATUS_*, MCI_GETDEVCAPS_*, MCI_SEQ_NONE/MAPPER,
 *       MIDI_MAPPER
 *   - multimedia/media/mciseq/mmsys.h:
 *       MIDISEQERR_*, SEQ_DIV_*, SEQ_SYNC_*, PLAYTOEND, USecPerMinute,
 *       USecPerSecond, DefaultTempo, GETMOTWORD
 *   - multimedia/media/mciseq/mciseq.h:
 *       HMSF packed time structure, SeqStreamType fields
 *   - multimedia/media/mciseq/mmseqi.h:
 *       MAXTRACKS (100), NotInUse, BitVector128, TempoMapElement,
 *       SysExCode, MetaEventCode, METAEVENT, SYSEX, SYSEXF7,
 *       ENDOFTRACK, TEMPOCHANGE, SMPTEOFFSET, TIMESIG, SEQSTAMP,
 *       LEGALFILE, GENERALMSMIDI
 *   - multimedia/media/mciseq/formats.c:
 *       FPSDisplay, FPSFile, HMSFToFrames, HMSFToMS, FramesToHMSF,
 *       ColonizeOutput, FormatsEqual, CnvtTimeToSeq, CnvtTimeFromSeq,
 *       RangeCheck
 *   - multimedia/media/mciseq/mmseq.c:
 *       MStoTicks, TickstoMS, AddTempoMapItem, SetBit, GetBit,
 *       InitTempo, MIDILength, SetTempo, SeekTicks, CreateSequence
 *       division decoding
 *   - multimedia/media/mciseq/mcicmds.c:
 *       msOpen, msClose, msPlay, msSeek, msStatus, msGetDevCaps, msSet
 *
 * Zero imports, static pools, freestanding C, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / MCI base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t UINT;

#ifndef TRUE
#define TRUE  1
#define FALSE 0
#endif

/* ---- Constants from public/sdk/inc/mmsystem.h ---- */

#define MCIERR_BASE                     256
#define MCIERR_INVALID_DEVICE_ID        (MCIERR_BASE + 1)
#define MCIERR_UNRECOGNIZED_KEYWORD     (MCIERR_BASE + 3)
#define MCIERR_OUT_OF_MEMORY            (MCIERR_BASE + 8)
#define MCIERR_MISSING_PARAMETER        (MCIERR_BASE + 17)
#define MCIERR_UNSUPPORTED_FUNCTION     (MCIERR_BASE + 18)
#define MCIERR_DEVICE_NOT_READY         (MCIERR_BASE + 20)
#define MCIERR_OUTOFRANGE               (MCIERR_BASE + 26)
#define MCIERR_FLAGS_NOT_COMPATIBLE     (MCIERR_BASE + 28)
#define MCIERR_BAD_TIME_FORMAT          (MCIERR_BASE + 37)
#define MCIERR_DUPLICATE_FLAGS          (MCIERR_BASE + 39)
#define MCIERR_INVALID_FILE             (MCIERR_BASE + 40)

#define MCIERR_SEQ_DIV_INCOMPATIBLE     (MCIERR_BASE + 80)
#define MCIERR_SEQ_PORT_INUSE           (MCIERR_BASE + 81)
#define MCIERR_SEQ_PORT_NONEXISTENT     (MCIERR_BASE + 82)
#define MCIERR_SEQ_PORT_MAPNODEVICE     (MCIERR_BASE + 83)
#define MCIERR_SEQ_PORT_MISCERROR       (MCIERR_BASE + 84)
#define MCIERR_SEQ_TIMER                (MCIERR_BASE + 85)
#define MCIERR_SEQ_PORTUNSPECIFIED      (MCIERR_BASE + 86)
#define MCIERR_SEQ_NOMIDIPRESENT        (MCIERR_BASE + 87)

#define MCI_STRING_OFFSET               512
#define MCI_SEQ_OFFSET                  1216

#define MCI_DEVTYPE_SEQUENCER           523 /* MCI_STRING_OFFSET + 11 */

#define MCI_MODE_NOT_READY              (MCI_STRING_OFFSET + 12)
#define MCI_MODE_STOP                   (MCI_STRING_OFFSET + 13)
#define MCI_MODE_PLAY                   (MCI_STRING_OFFSET + 14)
#define MCI_MODE_RECORD                 (MCI_STRING_OFFSET + 15)
#define MCI_MODE_SEEK                   (MCI_STRING_OFFSET + 16)
#define MCI_MODE_PAUSE                  (MCI_STRING_OFFSET + 17)
#define MCI_MODE_OPEN                   (MCI_STRING_OFFSET + 18)

#define MCI_FORMAT_MILLISECONDS         0
#define MCI_FORMAT_HMS                  1
#define MCI_FORMAT_MSF                  2
#define MCI_FORMAT_FRAMES               3
#define MCI_FORMAT_SMPTE_24             4
#define MCI_FORMAT_SMPTE_25             5
#define MCI_FORMAT_SMPTE_30             6
#define MCI_FORMAT_SMPTE_30DROP         7

#define MCI_NOTIFY                      0x00000001u
#define MCI_WAIT                        0x00000002u
#define MCI_FROM                        0x00000004u
#define MCI_TO                          0x00000008u
#define MCI_TRACK                       0x00000010u

#define MCI_SEEK_TO_START               0x00000100u
#define MCI_SEEK_TO_END                 0x00000200u

#define MCI_STATUS_ITEM                 0x00000100u
#define MCI_STATUS_START                0x00000200u

#define MCI_STATUS_LENGTH               0x00000001u
#define MCI_STATUS_POSITION             0x00000002u
#define MCI_STATUS_NUMBER_OF_TRACKS     0x00000003u
#define MCI_STATUS_MODE                 0x00000004u
#define MCI_STATUS_MEDIA_PRESENT        0x00000005u
#define MCI_STATUS_TIME_FORMAT          0x00000006u
#define MCI_STATUS_READY                0x00000007u
#define MCI_STATUS_CURRENT_TRACK        0x00000008u

#define MCI_GETDEVCAPS_CAN_RECORD       0x00000001u
#define MCI_GETDEVCAPS_HAS_AUDIO        0x00000002u
#define MCI_GETDEVCAPS_HAS_VIDEO        0x00000003u
#define MCI_GETDEVCAPS_DEVICE_TYPE      0x00000004u
#define MCI_GETDEVCAPS_USES_FILES       0x00000005u
#define MCI_GETDEVCAPS_COMPOUND_DEVICE  0x00000006u
#define MCI_GETDEVCAPS_CAN_EJECT        0x00000007u
#define MCI_GETDEVCAPS_CAN_PLAY         0x00000008u
#define MCI_GETDEVCAPS_CAN_SAVE         0x00000009u

#define MCI_SEQ_DIV_PPQN                (0 + MCI_SEQ_OFFSET)
#define MCI_SEQ_DIV_SMPTE_24            (1 + MCI_SEQ_OFFSET)
#define MCI_SEQ_DIV_SMPTE_25            (2 + MCI_SEQ_OFFSET)
#define MCI_SEQ_DIV_SMPTE_30DROP        (3 + MCI_SEQ_OFFSET)
#define MCI_SEQ_DIV_SMPTE_30            (4 + MCI_SEQ_OFFSET)

#define MCI_SEQ_FORMAT_SONGPTR          0x4001u
#define MCI_SEQ_FILE                    0x4002u
#define MCI_SEQ_MIDI                    0x4003u
#define MCI_SEQ_SMPTE                   0x4004u
#define MCI_SEQ_NONE                    65533u
#define MCI_SEQ_MAPPER                  65535u
#define MIDI_MAPPER                     ((DWORD)-1)

#define MCI_SEQ_STATUS_TEMPO            0x00004002u
#define MCI_SEQ_STATUS_PORT             0x00004003u
#define MCI_SEQ_STATUS_SLAVE            0x00004007u
#define MCI_SEQ_STATUS_MASTER           0x00004008u
#define MCI_SEQ_STATUS_OFFSET           0x00004009u
#define MCI_SEQ_STATUS_DIVTYPE          0x0000400Au

#define MCI_RESOURCE_RETURNED           0x00010000u
#define MCI_COLONIZED4_RETURN           0x00040000u

/* ---- Constants from multimedia/media/mciseq/mmsys.h ---- */

#define MIDISEQERR_BASE                 96
#define MIDISEQERR_NOERROR              0
#define MIDISEQERR_ERROR                (MIDISEQERR_BASE + 1)
#define MIDISEQERR_NOSEQUENCER          (MIDISEQERR_BASE + 2)
#define MIDISEQERR_INVALSEQHANDLE       (MIDISEQERR_BASE + 3)
#define MIDISEQERR_NOMEM                (MIDISEQERR_BASE + 4)
#define MIDISEQERR_INVALPARM            (MIDISEQERR_BASE + 10)

#define SEQ_SYNC_NOTHING                0
#define SEQ_SYNC_FILE                   1
#define SEQ_SYNC_MIDI                   2
#define SEQ_SYNC_SMPTE                  3
#define SEQ_SYNC_OFFSET                 4

#define SEQ_DIV_PPQN                    0
#define SEQ_DIV_SMPTE_24                24
#define SEQ_DIV_SMPTE_25                25
#define SEQ_DIV_SMPTE_30DROP            29
#define SEQ_DIV_SMPTE_30                30

#define PLAYTOEND                       ((DWORD)-1)
#define USecPerMinute                   60000000u
#define USecPerSecond                   1000000u
#define DefaultTempo                    120u

/* ---- Constants from multimedia/media/mciseq/mmseqi.h ---- */

#define MAXTRACKS                       100u
#define TRACK_MASK_WORDS                4u  /* 4 * 32 = 128 bits >= MAXTRACKS */

#define SysExCode                       257
#define MetaEventCode                   258

#define METAEVENT                       0xFF
#define SYSEX                           0xF0
#define SYSEXF7                         0xF7

#define ENDOFTRACK                      0x2F
#define TEMPOCHANGE                     0x51
#define SMPTEOFFSET                     0x54
#define TIMESIG                         0x58
#define SEQSTAMP                        0x7F

#define NotInUse                        ((DWORD)-1)

#define LEGALFILE                       0x0001u
#define GENERALMSMIDI                   0x0002u

/* Track bitmask selector codes for mciseq_track_get_mask */
#define TRACK_MASK_ENABLED              0u
#define TRACK_MASK_MUTED                1u
#define TRACK_MASK_SOLO                 2u

/* ---- Static pool capacities ---- */

#define MAX_SEQ_STREAMS                 8
#define MAX_TEMPO_MAP                   64u

/* ---- Data structures ---- */

typedef struct tag_HMSF {
    BYTE hours;
    BYTE minutes;
    BYTE seconds;
    BYTE frames;
} HMSF;

typedef struct {
    WORD filter[8]; /* 128 booleans */
} BitVector128;

typedef struct tag_TempoMapElement {
    DWORD dwMs;
    DWORD dwTicks;
    DWORD dwTempo; /* microseconds per tick */
} TempoMapElement;

typedef struct {
    BOOL            inUse;
    int32_t         fileDivType;
    int32_t         resolution;
    DWORD           userDisplayType;
    UINT            wPortNum;
    BOOL            bPlaying;
    BOOL            bLastPaused;
    BOOL            bReadyToPlay;
    DWORD           dwCurrentTick;
    DWORD           dwPlayTo;
    DWORD           dwSeekTicks;
    DWORD           dwLength;
    DWORD           dwTempo; /* microseconds per tick */
    DWORD           dwSmpteOffset; /* packed h | (m<<8) | (s<<16) | (f<<24) */
    WORD            wInSync;
    WORD            wOutSync;
    UINT            fwFlags;
    DWORD           dwNumTracks;
    DWORD           enabledMask[TRACK_MASK_WORDS];
    DWORD           mutedMask[TRACK_MASK_WORDS];
    DWORD           soloMask[TRACK_MASK_WORDS];
    DWORD           trackLength[MAXTRACKS];
    DWORD           tempoMapCount;
    TempoMapElement tempoMap[MAX_TEMPO_MAP];
    BitVector128    intMetaFilter;
    BitVector128    keyOnBitVect[16];
    DWORD           dwLastStatusFlags; /* MCI_RESOURCE_RETURNED / MCI_COLONIZED4_RETURN */
    DWORD           dwLastError;
} SeqStreamSlot;

static SeqStreamSlot g_streams[MAX_SEQ_STREAMS];

/* ---- Freestanding helpers ---- */

static void mciseq_zero(void *dst, uint32_t len) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

/* Matches Win32 MulDiv rounding behavior used by mmseq.c MStoTicks/TickstoMS */
static DWORD mciseq_muldiv32(DWORD a, DWORD b, DWORD c) {
    uint64_t prod;
    if (c == 0u) {
        return (DWORD)-1;
    }
    prod = (uint64_t)a * (uint64_t)b;
    prod += (uint64_t)(c / 2u);
    return (DWORD)(prod / (uint64_t)c);
}

static SeqStreamSlot *get_slot(int32_t hSeq) {
    if (hSeq < 1 || hSeq > MAX_SEQ_STREAMS) {
        return (SeqStreamSlot *)0;
    }
    if (!g_streams[hSeq - 1].inUse) {
        return (SeqStreamSlot *)0;
    }
    return &g_streams[hSeq - 1];
}

/* ---- BitVector128 helpers (from mmseq.c) ---- */

static void bv_set_bit(BitVector128 *bvPtr, UINT wIndex, BOOL on) {
    WORD mask;
    if (wIndex >= 128u) {
        return;
    }
    mask = (WORD)(1u << (wIndex & 0x000Fu));
    wIndex >>= 4;
    if (on) {
        bvPtr->filter[wIndex] |= mask;
    } else {
        bvPtr->filter[wIndex] &= (WORD)(~mask);
    }
}

static BOOL bv_get_bit(const BitVector128 *bvPtr, UINT wIndex) {
    WORD mask;
    if (wIndex >= 128u) {
        return FALSE;
    }
    mask = (WORD)(1u << (wIndex & 0x000Fu));
    wIndex >>= 4;
    return (bvPtr->filter[wIndex] & mask) ? TRUE : FALSE;
}

/* ---- Track bitmask helpers ---- */

static void mask_set(DWORD mask[TRACK_MASK_WORDS], DWORD idx, BOOL on) {
    DWORD word = idx >> 5;
    DWORD bit = 1u << (idx & 31u);
    if (word >= TRACK_MASK_WORDS) {
        return;
    }
    if (on) {
        mask[word] |= bit;
    } else {
        mask[word] &= ~bit;
    }
}

static BOOL mask_get(const DWORD mask[TRACK_MASK_WORDS], DWORD idx) {
    DWORD word = idx >> 5;
    DWORD bit = 1u << (idx & 31u);
    if (word >= TRACK_MASK_WORDS) {
        return FALSE;
    }
    return (mask[word] & bit) ? TRUE : FALSE;
}

static BOOL any_track_solo(const SeqStreamSlot *s) {
    DWORD i;
    for (i = 0; i < TRACK_MASK_WORDS; i++) {
        if (s->soloMask[i] != 0u) {
            return TRUE;
        }
    }
    return FALSE;
}

/* ---- SMPTE / format helpers (from formats.c) ---- */

WASM_EXPORT
DWORD mciseq_fps_display(DWORD dwDisplayType) {
    switch (dwDisplayType) {
    case MCI_FORMAT_SMPTE_24:
        return 24u;
    case MCI_FORMAT_SMPTE_25:
        return 25u;
    case MCI_FORMAT_SMPTE_30DROP:
    case MCI_FORMAT_SMPTE_30:
        return 30u;
    default:
        return 0u;
    }
}

WASM_EXPORT
DWORD mciseq_fps_file(int32_t wFileDiv) {
    switch (wFileDiv) {
    case SEQ_DIV_SMPTE_24:
        return 24u;
    case SEQ_DIV_SMPTE_25:
        return 25u;
    case SEQ_DIV_SMPTE_30:
    case SEQ_DIV_SMPTE_30DROP:
        return 30u;
    default:
        return 0u;
    }
}

WASM_EXPORT
DWORD mciseq_pack_hmsf(BYTE hours, BYTE minutes, BYTE seconds, BYTE frames) {
    return (DWORD)hours |
           ((DWORD)minutes << 8) |
           ((DWORD)seconds << 16) |
           ((DWORD)frames << 24);
}

WASM_EXPORT
BYTE mciseq_hmsf_hours(DWORD dwHmsf) {
    return (BYTE)(dwHmsf & 0xFFu);
}

WASM_EXPORT
BYTE mciseq_hmsf_minutes(DWORD dwHmsf) {
    return (BYTE)((dwHmsf >> 8) & 0xFFu);
}

WASM_EXPORT
BYTE mciseq_hmsf_seconds(DWORD dwHmsf) {
    return (BYTE)((dwHmsf >> 16) & 0xFFu);
}

WASM_EXPORT
BYTE mciseq_hmsf_frames(DWORD dwHmsf) {
    return (BYTE)((dwHmsf >> 24) & 0xFFu);
}

WASM_EXPORT
BOOL mciseq_colonize_output(DWORD dwDisplayType) {
    return (dwDisplayType == MCI_FORMAT_SMPTE_24 ||
            dwDisplayType == MCI_FORMAT_SMPTE_25 ||
            dwDisplayType == MCI_FORMAT_SMPTE_30DROP ||
            dwDisplayType == MCI_FORMAT_SMPTE_30) ? TRUE : FALSE;
}

WASM_EXPORT
BOOL mciseq_formats_equal(int32_t fileDivType, DWORD dwDisplayType) {
    if (fileDivType == SEQ_DIV_PPQN) {
        return (dwDisplayType == MCI_SEQ_FORMAT_SONGPTR) ? TRUE : FALSE;
    }
    return mciseq_colonize_output(dwDisplayType);
}

WASM_EXPORT
DWORD mciseq_hmsf_to_frames(DWORD dwCurrent, DWORD dwFormat) {
    DWORD fps = mciseq_fps_display(dwFormat);
    BYTE hours = mciseq_hmsf_hours(dwCurrent);
    BYTE minutes = mciseq_hmsf_minutes(dwCurrent);
    BYTE seconds = mciseq_hmsf_seconds(dwCurrent);
    BYTE frames = mciseq_hmsf_frames(dwCurrent);
    if (fps == 0u) {
        return 0u;
    }
    return ((DWORD)hours * 3600u * fps) +
           ((DWORD)minutes * 60u * fps) +
           ((DWORD)seconds * fps) +
           (DWORD)frames;
}

WASM_EXPORT
DWORD mciseq_hmsf_to_ms(DWORD dwHmsf, DWORD dwFormat) {
    DWORD fps = mciseq_fps_display(dwFormat);
    DWORD dwFrames;
    if (fps == 0u) {
        return 0u;
    }
    dwFrames = mciseq_hmsf_to_frames(dwHmsf, dwFormat);
    return ((dwFrames * 1000u) + (fps / 2u)) / fps;
}

WASM_EXPORT
DWORD mciseq_frames_to_hmsf(DWORD dwFrames, DWORD dwFormat) {
    DWORD fps = mciseq_fps_display(dwFormat);
    BYTE hours;
    BYTE minutes;
    BYTE seconds;
    BYTE frames;
    if (fps == 0u) {
        return 0u;
    }
    hours   = (BYTE)(dwFrames / (3600u * fps));
    minutes = (BYTE)((dwFrames % (3600u * fps)) / (60u * fps));
    seconds = (BYTE)((dwFrames % (60u * fps)) / fps);
    frames  = (BYTE)(dwFrames % fps);
    return mciseq_pack_hmsf(hours, minutes, seconds, frames);
}

WASM_EXPORT
DWORD mciseq_ms_to_hmsf(DWORD dwMs, DWORD dwFormat) {
    DWORD fps = mciseq_fps_display(dwFormat);
    DWORD dwFrames;
    if (fps == 0u) {
        return 0u;
    }
    dwFrames = (dwMs * fps) / 1000u;
    return mciseq_frames_to_hmsf(dwFrames, dwFormat);
}

/* SMPTE 30-drop frame count adjustment (29.97 fps: drop frames 0 and 1
 * at the start of every minute except minutes divisible by 10). */
WASM_EXPORT
DWORD mciseq_smpte_30drop_to_frames(DWORD dwHmsf) {
    DWORD h = (DWORD)mciseq_hmsf_hours(dwHmsf);
    DWORD m = (DWORD)mciseq_hmsf_minutes(dwHmsf);
    DWORD s = (DWORD)mciseq_hmsf_seconds(dwHmsf);
    DWORD f = (DWORD)mciseq_hmsf_frames(dwHmsf);
    DWORD totalMinutes = h * 60u + m;
    DWORD dropped = 2u * (totalMinutes - (totalMinutes / 10u));
    DWORD raw = (h * 3600u + m * 60u + s) * 30u + f;
    if (dropped > raw) {
        return 0u;
    }
    return raw - dropped;
}

WASM_EXPORT
DWORD mciseq_frames_to_smpte_30drop(DWORD dwFrames) {
    /* 17982 frames per 10 minutes, 1798 frames per non-10th minute */
    DWORD d = dwFrames / 17982u;
    DWORD m = dwFrames % 17982u;
    DWORD adjusted = dwFrames + 18u * d;
    DWORD h;
    DWORD min;
    DWORD sec;
    DWORD frm;
    if (m >= 2u) {
        adjusted += 2u * ((m - 2u) / 1798u);
    }
    frm = adjusted % 30u;
    sec = (adjusted / 30u) % 60u;
    min = (adjusted / 1800u) % 60u;
    h   = adjusted / 108000u;
    return mciseq_pack_hmsf((BYTE)h, (BYTE)min, (BYTE)sec, (BYTE)frm);
}

/* ---- Tempo and MIDI utility helpers (from mmseq.c) ---- */

WASM_EXPORT
DWORD mciseq_init_tempo(int32_t divType, int32_t resolution) {
    DWORD ticksPerMinute = 0u;
    if (resolution <= 0) {
        return 0u;
    }
    switch (divType) {
    case SEQ_DIV_PPQN:
        ticksPerMinute = DefaultTempo * (DWORD)resolution;
        break;
    case SEQ_DIV_SMPTE_24:
        ticksPerMinute = (24u * 60u) * (DWORD)resolution;
        break;
    case SEQ_DIV_SMPTE_25:
        ticksPerMinute = (25u * 60u) * (DWORD)resolution;
        break;
    case SEQ_DIV_SMPTE_30:
    case SEQ_DIV_SMPTE_30DROP:
        ticksPerMinute = (30u * 60u) * (DWORD)resolution;
        break;
    default:
        return 0u;
    }
    if (ticksPerMinute == 0u) {
        return 0u;
    }
    return USecPerMinute / ticksPerMinute;
}

WASM_EXPORT
int32_t mciseq_midi_length(BYTE status) {
    if (status & 0x80u) {
        switch (status & 0xF0u) {
        case 0x80u: /* note off */
        case 0x90u: /* note on */
        case 0xA0u: /* key aftertouch */
        case 0xB0u: /* control change / channel mode */
        case 0xE0u: /* pitch bend */
            return 3;
        case 0xC0u: /* program change */
        case 0xD0u: /* channel pressure */
            return 2;
        case 0xF0u:
            switch (status & 0x0Fu) {
            case 0x0u:
                return SysExCode;
            case 0x1u: /* MTC Q-Frame */
            case 0x3u: /* Song Select */
                return 2;
            case 0x2u: /* Song Pos Ptr */
                return 3;
            case 0x6u: /* tune request */
            case 0x7u: /* end of sysex */
            case 0x8u: /* timing clock */
            case 0xAu: /* start */
            case 0xBu: /* continue */
            case 0xCu: /* stop */
            case 0xEu: /* active sensing */
                return 1;
            case 0xFu:
                return MetaEventCode;
            default:
                return 0;
            }
        }
    }
    return 0;
}

/* ---- Tempo map operations (from mmseq.c) ---- */

WASM_EXPORT
BOOL mciseq_add_tempo_map_item(int32_t hSeq, DWORD dwTempo, DWORD dwTicks) {
    SeqStreamSlot *s = get_slot(hSeq);
    TempoMapElement *el;
    if (!s || dwTempo == 0u || s->tempoMapCount >= MAX_TEMPO_MAP) {
        return FALSE;
    }
    el = &s->tempoMap[s->tempoMapCount];
    el->dwTicks = dwTicks;
    el->dwTempo = dwTempo;
    if (s->tempoMapCount == 0u) {
        el->dwMs = 0u;
    } else {
        const TempoMapElement *prev = &s->tempoMap[s->tempoMapCount - 1u];
        DWORD elapsedTicks = (dwTicks >= prev->dwTicks) ? (dwTicks - prev->dwTicks) : 0u;
        el->dwMs = prev->dwMs + (DWORD)(((uint64_t)prev->dwTempo * (uint64_t)elapsedTicks) / 1000u);
    }
    s->tempoMapCount++;
    return TRUE;
}

WASM_EXPORT
DWORD mciseq_ms_to_ticks(int32_t hSeq, DWORD dwMs) {
    SeqStreamSlot *s = get_slot(hSeq);
    const TempoMapElement *behind = (const TempoMapElement *)0;
    DWORD i;
    DWORD elapsedMs;
    DWORD elapsedTicks;
    if (!s || s->tempoMapCount == 0u) {
        return (DWORD)-1;
    }
    for (i = 0u; i < s->tempoMapCount; i++) {
        if (s->tempoMap[i].dwMs <= dwMs) {
            behind = &s->tempoMap[i];
        } else {
            break;
        }
    }
    if (!behind) {
        return (DWORD)-1;
    }
    elapsedMs = dwMs - behind->dwMs;
    elapsedTicks = mciseq_muldiv32(elapsedMs, 1000u, behind->dwTempo);
    return behind->dwTicks + elapsedTicks;
}

WASM_EXPORT
DWORD mciseq_ticks_to_ms(int32_t hSeq, DWORD dwTicks) {
    SeqStreamSlot *s = get_slot(hSeq);
    const TempoMapElement *behind = (const TempoMapElement *)0;
    DWORD i;
    DWORD elapsedTicks;
    if (!s || s->tempoMapCount == 0u) {
        return (DWORD)-1;
    }
    for (i = 0u; i < s->tempoMapCount; i++) {
        if (s->tempoMap[i].dwTicks <= dwTicks) {
            behind = &s->tempoMap[i];
        } else {
            break;
        }
    }
    if (!behind) {
        return (DWORD)-1;
    }
    elapsedTicks = dwTicks - behind->dwTicks;
    return behind->dwMs + mciseq_muldiv32(elapsedTicks, behind->dwTempo, 1000u);
}

WASM_EXPORT
DWORD mciseq_songptr_to_ticks(int32_t hSeq, DWORD songPtr) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || s->resolution <= 0) {
        return 0u;
    }
    if (s->fileDivType == SEQ_DIV_PPQN) {
        return (songPtr * (DWORD)s->resolution) / 4u;
    }
    return songPtr * (DWORD)s->resolution;
}

WASM_EXPORT
DWORD mciseq_ticks_to_songptr(int32_t hSeq, DWORD ticks) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || s->resolution <= 0) {
        return 0u;
    }
    if (s->fileDivType == SEQ_DIV_PPQN) {
        return (ticks * 4u) / (DWORD)s->resolution;
    }
    return ticks / (DWORD)s->resolution;
}

/* ---- Time conversion using sequence state (from formats.c) ---- */

WASM_EXPORT
DWORD mciseq_cnvt_time_to_seq(int32_t hSeq, DWORD dwCurrent) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD dwMs;
    DWORD fps;
    if (!s || s->resolution <= 0) {
        return 0u;
    }
    if (mciseq_formats_equal(s->fileDivType, s->userDisplayType)) {
        if (mciseq_colonize_output(s->userDisplayType)) {
            return (DWORD)s->resolution *
                   mciseq_hmsf_to_frames(dwCurrent, s->userDisplayType);
        }
        return ((DWORD)s->resolution * dwCurrent) / 4u;
    }
    if (s->fileDivType == SEQ_DIV_PPQN) {
        if (s->userDisplayType != MCI_FORMAT_MILLISECONDS) {
            dwMs = mciseq_hmsf_to_ms(dwCurrent, s->userDisplayType);
        } else {
            dwMs = dwCurrent;
        }
        return mciseq_ms_to_ticks(hSeq, dwMs);
    }
    fps = mciseq_fps_file(s->fileDivType);
    return ((dwCurrent * fps * (DWORD)s->resolution) + 500u) / 1000u;
}

WASM_EXPORT
DWORD mciseq_cnvt_time_from_seq(int32_t hSeq, DWORD dwTicks) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD dwNativeUnits;
    DWORD dwMs;
    DWORD fps;
    DWORD dwFrames;
    if (!s || s->resolution <= 0) {
        return 0u;
    }
    if (s->fileDivType == SEQ_DIV_PPQN) {
        dwNativeUnits = (dwTicks * 4u) / (DWORD)s->resolution;
    } else {
        dwNativeUnits = dwTicks / (DWORD)s->resolution;
    }
    if (mciseq_formats_equal(s->fileDivType, s->userDisplayType)) {
        if (mciseq_colonize_output(s->userDisplayType)) {
            return mciseq_frames_to_hmsf(dwNativeUnits, s->userDisplayType);
        }
        return dwNativeUnits;
    }
    if (s->fileDivType == SEQ_DIV_PPQN) {
        dwMs = mciseq_ticks_to_ms(hSeq, dwTicks);
        if (s->userDisplayType == MCI_FORMAT_MILLISECONDS) {
            return dwMs;
        }
        fps = mciseq_fps_display(s->userDisplayType);
        dwFrames = (dwMs * fps) / 1000u;
        return mciseq_frames_to_hmsf(dwFrames, s->userDisplayType);
    }
    fps = mciseq_fps_file(s->fileDivType);
    if (fps == 0u) {
        return 0u;
    }
    return ((dwTicks * 1000u) + (fps / 2u)) / (fps * (DWORD)s->resolution);
}

WASM_EXPORT
BOOL mciseq_range_check(int32_t hSeq, DWORD dwValue) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD dwLength;
    DWORD fps;
    BYTE hours;
    BYTE minutes;
    BYTE seconds;
    BYTE frames;
    if (!s) {
        return FALSE;
    }
    dwLength = mciseq_cnvt_time_from_seq(hSeq, s->dwLength);
    switch (s->userDisplayType) {
    case MCI_FORMAT_SMPTE_24:
    case MCI_FORMAT_SMPTE_25:
    case MCI_FORMAT_SMPTE_30:
    case MCI_FORMAT_SMPTE_30DROP:
        fps = mciseq_fps_display(s->userDisplayType);
        hours = mciseq_hmsf_hours(dwValue);
        minutes = mciseq_hmsf_minutes(dwValue);
        seconds = mciseq_hmsf_seconds(dwValue);
        frames = mciseq_hmsf_frames(dwValue);
        if ((DWORD)frames >= fps || seconds >= 60u || minutes >= 60u || hours > 24u) {
            return FALSE;
        }
        if (mciseq_hmsf_to_ms(dwValue, s->userDisplayType) >
            mciseq_hmsf_to_ms(dwLength, s->userDisplayType)) {
            return FALSE;
        }
        break;
    case MCI_SEQ_FORMAT_SONGPTR:
    case MCI_FORMAT_MILLISECONDS:
        if (dwValue > dwLength) {
            return FALSE;
        }
        break;
    }
    return TRUE;
}

/* ---- MCI sequencer lifecycle and state machine ---- */

WASM_EXPORT
void mciseq_reset_all(void) {
    mciseq_zero(g_streams, (uint32_t)sizeof(g_streams));
}

static DWORD default_display_for_div(int32_t divType) {
    switch (divType) {
    case SEQ_DIV_PPQN:
        return MCI_SEQ_FORMAT_SONGPTR;
    case SEQ_DIV_SMPTE_24:
        return MCI_FORMAT_SMPTE_24;
    case SEQ_DIV_SMPTE_25:
        return MCI_FORMAT_SMPTE_25;
    case SEQ_DIV_SMPTE_30:
        return MCI_FORMAT_SMPTE_30;
    case SEQ_DIV_SMPTE_30DROP:
        return MCI_FORMAT_SMPTE_30DROP;
    default:
        return MCI_FORMAT_MILLISECONDS;
    }
}

static BOOL valid_div_type(int32_t divType) {
    return (divType == SEQ_DIV_PPQN ||
            divType == SEQ_DIV_SMPTE_24 ||
            divType == SEQ_DIV_SMPTE_25 ||
            divType == SEQ_DIV_SMPTE_30 ||
            divType == SEQ_DIV_SMPTE_30DROP) ? TRUE : FALSE;
}

WASM_EXPORT
int32_t mciseq_open(int32_t divType, int32_t resolution, DWORD lengthTicks, DWORD numTracks) {
    int32_t i;
    DWORD t;
    DWORD initTempo;
    SeqStreamSlot *s = (SeqStreamSlot *)0;
    if (!valid_div_type(divType) || resolution <= 0 || numTracks > MAXTRACKS) {
        return 0;
    }
    for (i = 0; i < MAX_SEQ_STREAMS; i++) {
        if (!g_streams[i].inUse) {
            s = &g_streams[i];
            break;
        }
    }
    if (!s) {
        return 0;
    }
    mciseq_zero(s, (uint32_t)sizeof(*s));
    s->inUse = TRUE;
    s->fileDivType = divType;
    s->resolution = resolution;
    s->userDisplayType = default_display_for_div(divType);
    s->wPortNum = MCI_SEQ_MAPPER;
    s->bReadyToPlay = TRUE;
    s->dwSeekTicks = NotInUse;
    s->dwPlayTo = PLAYTOEND;
    s->dwLength = lengthTicks;
    s->wInSync = SEQ_SYNC_FILE;
    s->wOutSync = SEQ_SYNC_NOTHING;
    s->fwFlags = LEGALFILE;
    s->dwNumTracks = numTracks;

    initTempo = mciseq_init_tempo(divType, resolution);
    if (initTempo == 0u) {
        initTempo = 1u;
    }
    s->dwTempo = initTempo;
    mciseq_add_tempo_map_item(i + 1, initTempo, 0u);

    /* Default enabled mask for all declared tracks */
    for (t = 0u; t < numTracks; t++) {
        mask_set(s->enabledMask, t, TRUE);
    }

    /* Default internal meta filter (from InitASeq in mmseq.c) */
    bv_set_bit(&s->intMetaFilter, TEMPOCHANGE, TRUE);
    bv_set_bit(&s->intMetaFilter, ENDOFTRACK, TRUE);
    bv_set_bit(&s->intMetaFilter, SMPTEOFFSET, TRUE);
    bv_set_bit(&s->intMetaFilter, TIMESIG, TRUE);
    bv_set_bit(&s->intMetaFilter, SEQSTAMP, TRUE);

    return i + 1;
}

/* Parse MIDI MThd wTracks and wDivision fields per CreateSequence in mmseq.c */
WASM_EXPORT
int32_t mciseq_open_from_mthd(DWORD wTracks, DWORD wDivision, DWORD lengthTicks) {
    int32_t divType;
    int32_t resolution;
    if (wTracks > MAXTRACKS) {
        return 0;
    }
    wDivision &= 0xFFFFu;
    if ((wDivision & 0x8000u) == 0u) {
        divType = SEQ_DIV_PPQN;
        resolution = (int32_t)wDivision;
    } else {
        int32_t signedByte = (int32_t)(int8_t)((wDivision >> 8) & 0xFFu);
        divType = -signedByte;
        resolution = (int32_t)(wDivision & 0xFFu);
    }
    return mciseq_open(divType, resolution, lengthTicks, wTracks);
}

WASM_EXPORT
DWORD mciseq_close(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MIDISEQERR_INVALSEQHANDLE;
    }
    mciseq_zero(s, (uint32_t)sizeof(*s));
    return MIDISEQERR_NOERROR;
}

WASM_EXPORT
DWORD mciseq_get_mode(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MCI_MODE_NOT_READY;
    }
    if (s->dwSeekTicks != NotInUse) {
        return MCI_MODE_SEEK;
    }
    if (s->bPlaying) {
        return MCI_MODE_PLAY;
    }
    if (s->bLastPaused) {
        return MCI_MODE_PAUSE;
    }
    if (!s->bReadyToPlay) {
        return MCI_MODE_OPEN;
    }
    return MCI_MODE_STOP;
}

WASM_EXPORT
DWORD mciseq_stop(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MIDISEQERR_INVALSEQHANDLE;
    }
    s->bPlaying = FALSE;
    s->bLastPaused = FALSE;
    s->dwSeekTicks = NotInUse;
    return MIDISEQERR_NOERROR;
}

WASM_EXPORT
DWORD mciseq_pause(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MIDISEQERR_INVALSEQHANDLE;
    }
    if (s->bPlaying) {
        s->bPlaying = FALSE;
        s->bLastPaused = TRUE;
    }
    return MIDISEQERR_NOERROR;
}

WASM_EXPORT
DWORD mciseq_resume(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MIDISEQERR_INVALSEQHANDLE;
    }
    if (!s->bReadyToPlay) {
        return MCIERR_DEVICE_NOT_READY;
    }
    if (s->bLastPaused) {
        s->bLastPaused = FALSE;
        s->bPlaying = TRUE;
    }
    return MIDISEQERR_NOERROR;
}

WASM_EXPORT
DWORD mciseq_play(int32_t hSeq, DWORD dwFlags, DWORD dwFrom, DWORD dwTo) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD dwPlayFrom = 0u;
    DWORD dwPlayTo = PLAYTOEND;
    if (!s) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (!s->bReadyToPlay) {
        return MCIERR_DEVICE_NOT_READY;
    }
    if (dwFlags & MCI_TO) {
        if (dwTo == mciseq_cnvt_time_from_seq(hSeq, s->dwLength)) {
            dwPlayTo = s->dwLength;
        } else {
            dwPlayTo = mciseq_cnvt_time_to_seq(hSeq, dwTo);
        }
    }
    if (dwFlags & MCI_FROM) {
        dwPlayFrom = mciseq_cnvt_time_to_seq(hSeq, dwFrom);
    }
    if ((dwFlags & MCI_TO) && !mciseq_range_check(hSeq, dwTo)) {
        return MCIERR_OUTOFRANGE;
    }
    if ((dwFlags & MCI_FROM) && !mciseq_range_check(hSeq, dwFrom)) {
        return MCIERR_OUTOFRANGE;
    }
    if ((dwFlags & MCI_FROM) && (dwFlags & MCI_TO) && (dwPlayFrom > dwPlayTo)) {
        return MCIERR_OUTOFRANGE;
    }
    if (!(dwFlags & MCI_FROM) && (dwFlags & MCI_TO) && (dwPlayTo < s->dwCurrentTick)) {
        return MCIERR_OUTOFRANGE;
    }
    if (dwFlags & MCI_FROM) {
        s->dwCurrentTick = dwPlayFrom;
    }
    s->dwSeekTicks = NotInUse;
    s->dwPlayTo = dwPlayTo;
    s->bLastPaused = FALSE;
    s->bPlaying = TRUE;
    return MIDISEQERR_NOERROR;
}

WASM_EXPORT
DWORD mciseq_seek(int32_t hSeq, DWORD dwParam1, DWORD dwTo) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD dwFlags = dwParam1 & ~(MCI_WAIT | MCI_NOTIFY);
    DWORD dwSeekTo;
    if (!s) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (!dwFlags) {
        return MCIERR_MISSING_PARAMETER;
    }
    if (dwFlags != (dwFlags & (MCI_TO | MCI_SEEK_TO_START | MCI_SEEK_TO_END))) {
        return MCIERR_UNRECOGNIZED_KEYWORD;
    }
    switch (dwFlags) {
    case MCI_TO:
        if (!mciseq_range_check(hSeq, dwTo)) {
            return MCIERR_OUTOFRANGE;
        }
        dwSeekTo = mciseq_cnvt_time_to_seq(hSeq, dwTo);
        break;
    case MCI_SEEK_TO_START:
        dwSeekTo = 0u;
        break;
    case MCI_SEEK_TO_END:
        dwSeekTo = s->dwLength;
        break;
    default:
        return MCIERR_FLAGS_NOT_COMPATIBLE;
    }
    if (s->bPlaying) {
        s->bPlaying = FALSE;
        s->bLastPaused = TRUE;
    }
    s->dwSeekTicks = dwSeekTo;
    if (dwParam1 & MCI_WAIT) {
        s->dwCurrentTick = dwSeekTo;
        s->dwSeekTicks = NotInUse;
    }
    return MIDISEQERR_NOERROR;
}

WASM_EXPORT
DWORD mciseq_seek_complete(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MIDISEQERR_INVALSEQHANDLE;
    }
    if (s->dwSeekTicks != NotInUse) {
        s->dwCurrentTick = s->dwSeekTicks;
        s->dwSeekTicks = NotInUse;
    }
    return MIDISEQERR_NOERROR;
}

WASM_EXPORT
DWORD mciseq_advance_ticks(int32_t hSeq, DWORD elapsedTicks) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD limit;
    DWORD nextTick;
    if (!s) {
        return 0u;
    }
    if (!s->bPlaying) {
        return s->dwCurrentTick;
    }
    limit = (s->dwPlayTo == PLAYTOEND) ? s->dwLength : s->dwPlayTo;
    if (limit > s->dwLength) {
        limit = s->dwLength;
    }
    nextTick = s->dwCurrentTick + elapsedTicks;
    if (nextTick < s->dwCurrentTick || nextTick >= limit) {
        s->dwCurrentTick = limit;
        s->bPlaying = FALSE;
        s->bLastPaused = FALSE;
    } else {
        s->dwCurrentTick = nextTick;
    }
    return s->dwCurrentTick;
}

WASM_EXPORT
DWORD mciseq_advance_ms(int32_t hSeq, DWORD elapsedMs) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD curMs;
    DWORD targetTick;
    if (!s) {
        return 0u;
    }
    if (!s->bPlaying) {
        return s->dwCurrentTick;
    }
    curMs = mciseq_ticks_to_ms(hSeq, s->dwCurrentTick);
    if (curMs == (DWORD)-1) {
        return s->dwCurrentTick;
    }
    targetTick = mciseq_ms_to_ticks(hSeq, curMs + elapsedMs);
    if (targetTick == (DWORD)-1 || targetTick <= s->dwCurrentTick) {
        return s->dwCurrentTick;
    }
    return mciseq_advance_ticks(hSeq, targetTick - s->dwCurrentTick);
}

/* ---- Set / Status / DevCaps (from mcicmds.c) ---- */

WASM_EXPORT
DWORD mciseq_set_time_format(int32_t hSeq, DWORD dwTimeFormat) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    switch (dwTimeFormat) {
    case MCI_FORMAT_SMPTE_30DROP:
    case MCI_FORMAT_SMPTE_30:
    case MCI_FORMAT_SMPTE_25:
    case MCI_FORMAT_SMPTE_24:
    case MCI_FORMAT_MILLISECONDS:
        s->userDisplayType = dwTimeFormat;
        return 0u;
    case MCI_SEQ_FORMAT_SONGPTR:
        if (s->fileDivType == SEQ_DIV_PPQN) {
            s->userDisplayType = dwTimeFormat;
            return 0u;
        }
        return MCIERR_SEQ_DIV_INCOMPATIBLE;
    default:
        return MCIERR_BAD_TIME_FORMAT;
    }
}

WASM_EXPORT
DWORD mciseq_set_tempo(int32_t hSeq, DWORD dwUserTempo) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD dwTempo;
    if (!s) {
        return MIDISEQERR_INVALSEQHANDLE;
    }
    if (dwUserTempo == 0u || s->resolution <= 0) {
        return MCIERR_OUTOFRANGE;
    }
    if (s->fileDivType == SEQ_DIV_PPQN) {
        dwTempo = USecPerMinute / (dwUserTempo * (DWORD)s->resolution);
    } else {
        dwTempo = USecPerSecond / (dwUserTempo * (DWORD)s->resolution);
    }
    if (dwTempo == 0u) {
        dwTempo = 1u;
    }
    s->dwTempo = dwTempo;
    return MIDISEQERR_NOERROR;
}

WASM_EXPORT
DWORD mciseq_set_port(int32_t hSeq, DWORD dwPort, DWORD midiOutDevs) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    if (dwPort == MCI_SEQ_NONE) {
        s->wPortNum = MCI_SEQ_NONE;
        return 0u;
    }
    if (midiOutDevs == 0u) {
        return MCIERR_SEQ_NOMIDIPRESENT;
    }
    if (dwPort != MIDI_MAPPER && dwPort != MCI_SEQ_MAPPER && dwPort >= midiOutDevs) {
        return MCIERR_SEQ_PORT_NONEXISTENT;
    }
    s->wPortNum = dwPort;
    return 0u;
}

WASM_EXPORT
DWORD mciseq_set_sync_slave(int32_t hSeq, DWORD dwSlave) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    switch (dwSlave) {
    case MCI_SEQ_SMPTE:
    case MCI_SEQ_MIDI:
        return MCIERR_UNSUPPORTED_FUNCTION;
    case MCI_SEQ_NONE:
        bv_set_bit(&s->intMetaFilter, TEMPOCHANGE, FALSE);
        s->wInSync = SEQ_SYNC_NOTHING;
        return 0u;
    case MCI_SEQ_FILE:
        bv_set_bit(&s->intMetaFilter, TEMPOCHANGE, TRUE);
        s->wInSync = SEQ_SYNC_FILE;
        return 0u;
    default:
        return MCIERR_OUTOFRANGE;
    }
}

WASM_EXPORT
DWORD mciseq_set_sync_master(int32_t hSeq, DWORD dwMaster) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    switch (dwMaster) {
    case MCI_SEQ_SMPTE:
    case MCI_SEQ_MIDI:
        return MCIERR_UNSUPPORTED_FUNCTION;
    case MCI_SEQ_NONE:
        s->wOutSync = SEQ_SYNC_NOTHING;
        return 0u;
    default:
        return MCIERR_OUTOFRANGE;
    }
}

WASM_EXPORT
DWORD mciseq_set_smpte_offset(int32_t hSeq, DWORD dwOffset) {
    SeqStreamSlot *s = get_slot(hSeq);
    BYTE hour;
    BYTE min;
    BYTE sec;
    BYTE frame;
    if (!s) {
        return MCIERR_INVALID_DEVICE_ID;
    }
    hour  = mciseq_hmsf_hours(dwOffset);
    min   = mciseq_hmsf_minutes(dwOffset);
    sec   = mciseq_hmsf_seconds(dwOffset);
    frame = mciseq_hmsf_frames(dwOffset);
    if ((dwOffset & 0x80808080u) ||
        hour > 23u || min > 59u || sec > 59u || frame > 29u) {
        return MCIERR_OUTOFRANGE;
    }
    s->dwSmpteOffset = dwOffset;
    return 0u;
}

WASM_EXPORT
DWORD mciseq_status(int32_t hSeq, DWORD dwItem, DWORD dwFlags, DWORD dwTrack) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD retVal = 0u;
    DWORD statusFlags = 0u;
    DWORD err = 0u;
    DWORD thingsPerMin;
    if (!s) {
        return 0u;
    }
    if ((dwFlags & MCI_TRACK) &&
        !(dwItem & (MCI_STATUS_POSITION | MCI_STATUS_LENGTH))) {
        s->dwLastStatusFlags = 0u;
        s->dwLastError = MCIERR_DUPLICATE_FLAGS;
        return 0u;
    }
    switch (dwItem) {
    case MCI_STATUS_TIME_FORMAT:
        retVal = s->userDisplayType;
        statusFlags = MCI_RESOURCE_RETURNED;
        break;
    case MCI_STATUS_POSITION:
        if (dwFlags & MCI_TRACK) {
            if (dwTrack != 1u) {
                err = MCIERR_OUTOFRANGE;
            } else {
                retVal = 0u;
            }
        } else if (dwFlags & MCI_STATUS_START) {
            retVal = 0u;
        } else {
            retVal = mciseq_cnvt_time_from_seq(hSeq, s->dwCurrentTick);
        }
        if (mciseq_colonize_output(s->userDisplayType)) {
            statusFlags = MCI_COLONIZED4_RETURN;
        }
        break;
    case MCI_STATUS_LENGTH:
        if ((dwFlags & MCI_TRACK) && (dwTrack != 1u)) {
            err = MCIERR_OUTOFRANGE;
        }
        retVal = mciseq_cnvt_time_from_seq(hSeq, s->dwLength);
        if (mciseq_colonize_output(s->userDisplayType)) {
            statusFlags = MCI_COLONIZED4_RETURN;
        }
        break;
    case MCI_STATUS_READY:
        retVal = s->bReadyToPlay ? 1u : 0u;
        statusFlags = MCI_RESOURCE_RETURNED;
        break;
    case MCI_STATUS_NUMBER_OF_TRACKS:
        retVal = 1u; /* MCI sequencer reports single composite track per msStatus */
        break;
    case MCI_STATUS_MODE:
        retVal = mciseq_get_mode(hSeq);
        statusFlags = MCI_RESOURCE_RETURNED;
        break;
    case MCI_STATUS_MEDIA_PRESENT:
        retVal = 1u;
        statusFlags = MCI_RESOURCE_RETURNED;
        break;
    case MCI_SEQ_STATUS_DIVTYPE:
        statusFlags = MCI_RESOURCE_RETURNED;
        switch (s->fileDivType) {
        case SEQ_DIV_PPQN:         retVal = MCI_SEQ_DIV_PPQN; break;
        case SEQ_DIV_SMPTE_24:     retVal = MCI_SEQ_DIV_SMPTE_24; break;
        case SEQ_DIV_SMPTE_25:     retVal = MCI_SEQ_DIV_SMPTE_25; break;
        case SEQ_DIV_SMPTE_30:     retVal = MCI_SEQ_DIV_SMPTE_30; break;
        case SEQ_DIV_SMPTE_30DROP: retVal = MCI_SEQ_DIV_SMPTE_30DROP; break;
        }
        break;
    case MCI_SEQ_STATUS_TEMPO:
        if (s->resolution > 0 && s->dwTempo > 0u) {
            thingsPerMin = USecPerMinute / ((DWORD)s->resolution * s->dwTempo);
            retVal = (s->fileDivType == SEQ_DIV_PPQN) ? thingsPerMin : (thingsPerMin / 60u);
        }
        break;
    case MCI_SEQ_STATUS_PORT:
        retVal = s->wPortNum;
        if (s->wPortNum == MIDI_MAPPER || s->wPortNum == MCI_SEQ_MAPPER || s->wPortNum == MCI_SEQ_NONE) {
            statusFlags = MCI_RESOURCE_RETURNED;
        }
        break;
    case MCI_SEQ_STATUS_SLAVE:
        statusFlags = MCI_RESOURCE_RETURNED;
        switch (s->wInSync) {
        case SEQ_SYNC_NOTHING: retVal = MCI_SEQ_NONE; break;
        case SEQ_SYNC_FILE:    retVal = MCI_SEQ_FILE; break;
        case SEQ_SYNC_MIDI:    retVal = MCI_SEQ_MIDI; break;
        case SEQ_SYNC_SMPTE:   retVal = MCI_SEQ_SMPTE; break;
        }
        break;
    case MCI_SEQ_STATUS_MASTER:
        statusFlags = MCI_RESOURCE_RETURNED;
        switch (s->wOutSync) {
        case SEQ_SYNC_NOTHING: retVal = MCI_SEQ_NONE; break;
        case SEQ_SYNC_MIDI:    retVal = MCI_SEQ_MIDI; break;
        case SEQ_SYNC_SMPTE:   retVal = MCI_SEQ_SMPTE; break;
        }
        break;
    case MCI_SEQ_STATUS_OFFSET:
        retVal = s->dwSmpteOffset;
        statusFlags = MCI_COLONIZED4_RETURN;
        break;
    case MCI_STATUS_CURRENT_TRACK:
        retVal = 1u;
        break;
    default:
        err = MCIERR_UNSUPPORTED_FUNCTION;
        break;
    }
    s->dwLastStatusFlags = statusFlags;
    s->dwLastError = err;
    return retVal;
}

WASM_EXPORT
DWORD mciseq_get_last_status_flags(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->dwLastStatusFlags : 0u;
}

WASM_EXPORT
DWORD mciseq_get_last_error(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->dwLastError : MCIERR_INVALID_DEVICE_ID;
}

WASM_EXPORT
DWORD mciseq_get_dev_caps(DWORD dwItem, DWORD midiOutDevs) {
    switch (dwItem) {
    case MCI_GETDEVCAPS_HAS_AUDIO:
    case MCI_GETDEVCAPS_COMPOUND_DEVICE:
    case MCI_GETDEVCAPS_USES_FILES:
    case MCI_GETDEVCAPS_CAN_PLAY:
        return (midiOutDevs > 0u) ? 1u : 0u;
    case MCI_GETDEVCAPS_CAN_EJECT:
    case MCI_GETDEVCAPS_CAN_RECORD:
    case MCI_GETDEVCAPS_HAS_VIDEO:
    case MCI_GETDEVCAPS_CAN_SAVE:
        return 0u;
    case MCI_GETDEVCAPS_DEVICE_TYPE:
        return MCI_DEVTYPE_SEQUENCER;
    default:
        return 0u;
    }
}

/* ---- Track enable / mute / solo bitmask helpers ---- */

WASM_EXPORT
BOOL mciseq_track_set_enabled(int32_t hSeq, DWORD trackIdx, BOOL enabled) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || trackIdx >= s->dwNumTracks) {
        return FALSE;
    }
    mask_set(s->enabledMask, trackIdx, enabled ? TRUE : FALSE);
    return TRUE;
}

WASM_EXPORT
BOOL mciseq_track_set_muted(int32_t hSeq, DWORD trackIdx, BOOL muted) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || trackIdx >= s->dwNumTracks) {
        return FALSE;
    }
    mask_set(s->mutedMask, trackIdx, muted ? TRUE : FALSE);
    return TRUE;
}

WASM_EXPORT
BOOL mciseq_track_set_solo(int32_t hSeq, DWORD trackIdx, BOOL solo) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || trackIdx >= s->dwNumTracks) {
        return FALSE;
    }
    mask_set(s->soloMask, trackIdx, solo ? TRUE : FALSE);
    return TRUE;
}

WASM_EXPORT
BOOL mciseq_track_is_audible(int32_t hSeq, DWORD trackIdx) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || trackIdx >= s->dwNumTracks) {
        return FALSE;
    }
    if (!mask_get(s->enabledMask, trackIdx) || mask_get(s->mutedMask, trackIdx)) {
        return FALSE;
    }
    if (any_track_solo(s)) {
        return mask_get(s->soloMask, trackIdx);
    }
    return TRUE;
}

WASM_EXPORT
DWORD mciseq_track_get_audible_count(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD count = 0u;
    DWORD t;
    if (!s) {
        return 0u;
    }
    for (t = 0u; t < s->dwNumTracks; t++) {
        if (mciseq_track_is_audible(hSeq, t)) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
DWORD mciseq_track_get_mask(int32_t hSeq, DWORD which, DWORD wordIdx) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || wordIdx >= TRACK_MASK_WORDS) {
        return 0u;
    }
    switch (which) {
    case TRACK_MASK_ENABLED: return s->enabledMask[wordIdx];
    case TRACK_MASK_MUTED:   return s->mutedMask[wordIdx];
    case TRACK_MASK_SOLO:    return s->soloMask[wordIdx];
    default:                 return 0u;
    }
}

WASM_EXPORT
BOOL mciseq_track_set_length(int32_t hSeq, DWORD trackIdx, DWORD lengthTicks) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || trackIdx >= s->dwNumTracks) {
        return FALSE;
    }
    s->trackLength[trackIdx] = lengthTicks;
    if (lengthTicks > s->dwLength) {
        s->dwLength = lengthTicks;
    }
    return TRUE;
}

/* ---- Key-on bit vector tracking (16 channels x 128 keys from mmseq.c) ---- */

WASM_EXPORT
void mciseq_key_event(int32_t hSeq, BYTE channel, BYTE key, BOOL isNoteOn) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || channel >= 16u || key >= 128u) {
        return;
    }
    bv_set_bit(&s->keyOnBitVect[channel], (UINT)key, isNoteOn ? TRUE : FALSE);
}

WASM_EXPORT
BOOL mciseq_is_key_on(int32_t hSeq, BYTE channel, BYTE key) {
    SeqStreamSlot *s = get_slot(hSeq);
    if (!s || channel >= 16u || key >= 128u) {
        return FALSE;
    }
    return bv_get_bit(&s->keyOnBitVect[channel], (UINT)key);
}

WASM_EXPORT
DWORD mciseq_all_notes_off(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    DWORD cleared = 0u;
    UINT ch;
    UINT key;
    if (!s) {
        return 0u;
    }
    for (ch = 0u; ch < 16u; ch++) {
        for (key = 0u; key < 128u; key++) {
            if (bv_get_bit(&s->keyOnBitVect[ch], key)) {
                bv_set_bit(&s->keyOnBitVect[ch], key, FALSE);
                cleared++;
            }
        }
    }
    return cleared;
}

/* ---- Direct state getters ---- */

WASM_EXPORT
DWORD mciseq_get_current_tick(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->dwCurrentTick : 0u;
}

WASM_EXPORT
DWORD mciseq_get_length_ticks(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->dwLength : 0u;
}

WASM_EXPORT
DWORD mciseq_get_tempo_usec_per_tick(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->dwTempo : 0u;
}

WASM_EXPORT
int32_t mciseq_get_div_type(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->fileDivType : 0;
}

WASM_EXPORT
int32_t mciseq_get_resolution(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->resolution : 0;
}

WASM_EXPORT
DWORD mciseq_get_tempo_map_count(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->tempoMapCount : 0u;
}

WASM_EXPORT
DWORD mciseq_get_num_tracks(int32_t hSeq) {
    SeqStreamSlot *s = get_slot(hSeq);
    return s ? s->dwNumTracks : 0u;
}
