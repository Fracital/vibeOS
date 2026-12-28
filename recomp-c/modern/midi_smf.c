/*
 * Modern Windows Standard MIDI File (SMF 0/1/2) and MIDI 1.0 message
 * parser/writer core for standalone freestanding wasm32.
 *
 * Backing libraries:
 *   - winmm.dll (midiOutShortMsg, midiOutLongMsg, midiStream* timing)
 *   - midimap.dll (MIDI 1.0 channel message routing and running status)
 *   - dmusic.dll (DirectMusic SMF loading, tempo map, tick/time math)
 *
 * Specifications:
 *   - Standard MIDI-File Format Spec. 1.1 (MMA RP-001):
 *       MThd header (format 0/1/2, ntrks, division PPQ or SMPTE),
 *       MTrk chunks (unknown chunk skipping), VLQ delta times (1-4 bytes),
 *       running status rules, SysEx (0xF0 / 0xF7), Meta events (0xFF).
 *   - MIDI 1.0 Detailed Specification (MMA):
 *       Channel Voice messages 0x80..0xEF (Note Off/On, Poly Aftertouch,
 *       Control Change, Program Change, Channel Aftertouch, Pitch Bend),
 *       System Common/Real-Time status classification.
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
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define MIDI_OK                     0
#define MIDI_ERR_INVALID           -1
#define MIDI_ERR_BUFFER_SMALL      -2
#define MIDI_ERR_BAD_SIG           -3
#define MIDI_ERR_TRUNCATED         -4
#define MIDI_ERR_BAD_HEADER        -5
#define MIDI_ERR_BAD_FORMAT        -6
#define MIDI_ERR_BAD_DIVISION      -7
#define MIDI_ERR_VLQ_OVERFLOW      -8
#define MIDI_ERR_BAD_STATUS        -9
#define MIDI_ERR_NO_RUNNING_STATUS -10
#define MIDI_ERR_UNEXPECTED_DATA   -11
#define MIDI_ERR_BAD_META          -12
#define MIDI_ERR_BAD_SYSEX         -13
#define MIDI_ERR_BAD_INDEX         -14
#define MIDI_ERR_OVERFLOW          -15
#define MIDI_ERR_NOT_PARSED        -16
#define MIDI_ERR_NO_EOT            -17
#define MIDI_ERR_EOF               -18
#define MIDI_ERR_TOO_MANY_TRACKS   -19
#define MIDI_ERR_BAD_STATE         -20

/* ---- Format constants ---- */

#define MIDI_MTHD_SIG               0x4D546864u /* "MThd" */
#define MIDI_MTRK_SIG               0x4D54726Bu /* "MTrk" */
#define MIDI_CHUNK_HEADER_SIZE      8u
#define MIDI_MTHD_MIN_LEN           6u

#define MIDI_FORMAT_SINGLE          0u
#define MIDI_FORMAT_SYNC            1u
#define MIDI_FORMAT_ASYNC           2u

#define MIDI_VLQ_MAX                0x0FFFFFFFu
#define MIDI_VLQ_MAX_BYTES          4u

#define MIDI_DEFAULT_TEMPO_US       500000u     /* 120 BPM */
#define MIDI_MAX_TEMPO_US           0x00FFFFFFu /* 24-bit max */
#define MIDI_US_PER_MINUTE          60000000ULL
#define MIDI_US_PER_SECOND          1000000ULL

/* MIDI 1.0 status bytes */
#define MIDI_STATUS_NOTE_OFF        0x80u
#define MIDI_STATUS_NOTE_ON         0x90u
#define MIDI_STATUS_POLY_PRESSURE   0xA0u
#define MIDI_STATUS_CONTROL_CHANGE  0xB0u
#define MIDI_STATUS_PROGRAM_CHANGE  0xC0u
#define MIDI_STATUS_CHAN_PRESSURE   0xD0u
#define MIDI_STATUS_PITCH_BEND      0xE0u
#define MIDI_STATUS_SYSEX           0xF0u
#define MIDI_STATUS_SYSEX_END       0xF7u
#define MIDI_STATUS_META            0xFFu

/* Parsed event kinds */
#define MIDI_EV_NONE                0u
#define MIDI_EV_CHANNEL             1u
#define MIDI_EV_SYSEX               2u
#define MIDI_EV_SYSEX_ESCAPE        3u
#define MIDI_EV_META                4u

/* SMF Meta event types */
#define MIDI_META_SEQ_NUM           0x00u
#define MIDI_META_TEXT              0x01u
#define MIDI_META_COPYRIGHT         0x02u
#define MIDI_META_TRACK_NAME        0x03u
#define MIDI_META_INSTRUMENT        0x04u
#define MIDI_META_LYRIC             0x05u
#define MIDI_META_MARKER            0x06u
#define MIDI_META_CUE_POINT         0x07u
#define MIDI_META_CHANNEL_PREFIX    0x20u
#define MIDI_META_PORT_PREFIX       0x21u
#define MIDI_META_END_OF_TRACK      0x2Fu
#define MIDI_META_SET_TEMPO         0x51u
#define MIDI_META_SMPTE_OFFSET      0x54u
#define MIDI_META_TIME_SIG          0x58u
#define MIDI_META_KEY_SIG           0x59u
#define MIDI_META_SEQ_SPECIFIC      0x7Fu

/* Static capacities */
#define MIDI_IN_BUF_CAP             65536u
#define MIDI_OUT_BUF_CAP            65536u
#define MIDI_TEXT_BUF_CAP           4096u
#define MIDI_MAX_TRACKS             64u
#define MIDI_MAX_TEMPO_EVENTS       128u

/* ---- Structures ---- */

typedef struct {
    DWORD chunk_len;
    WORD  format;
    WORD  ntrks;
    WORD  raw_division;
    BYTE  is_smpte;
    BYTE  smpte_fps;       /* positive nominal: 24, 25, 29, 30 */
    BYTE  smpte_tpf;       /* ticks per frame */
    WORD  ppq;             /* ticks per quarter note */
    DWORD tracks_offset;   /* byte offset immediately after MThd chunk */
    BYTE  valid;
} MidiHeader;

typedef struct {
    DWORD chunk_offset;    /* offset of "MTrk" */
    DWORD payload_offset;  /* offset of first event byte */
    DWORD length;          /* payload byte length */
} MidiTrackInfo;

typedef struct {
    QWORD tick;
    QWORD time_us;
    DWORD tempo_us;
} MidiTempoEntry;

typedef struct {
    DWORD delta_ticks;
    QWORD abs_tick;
    BYTE  kind;            /* MIDI_EV_* */
    BYTE  status;          /* full status byte (0x80..0xEF, 0xF0, 0xF7, 0xFF) */
    BYTE  channel;         /* 0..15 for channel events */
    BYTE  data1;
    BYTE  data2;
    BYTE  used_running_status;
    BYTE  meta_type;       /* for MIDI_EV_META */
    BYTE  sysex_terminated;/* 1 if 0xF0 payload ends with 0xF7 */
    DWORD payload_offset;  /* relative to buffer passed to cursor */
    DWORD payload_len;
    DWORD event_start;     /* offset of delta VLQ start */
    DWORD event_end;       /* offset after event */
    /* Decoded meta fields */
    DWORD tempo_us;        /* SetTempo 0x51 */
    BYTE  ts_num;          /* TimeSig 0x58 numerator */
    BYTE  ts_den_exp;      /* TimeSig 0x58 denominator exponent (denom = 1 << exp) */
    BYTE  ts_clocks;       /* TimeSig 0x58 MIDI clocks per metronome click */
    BYTE  ts_32nds;        /* TimeSig 0x58 32nd notes per 24 MIDI clocks */
    LONG  ks_sf;           /* KeySig 0x59 sharps (+) / flats (-), -7..+7 */
    BYTE  ks_mi;           /* KeySig 0x59 0=major, 1=minor */
    BYTE  smpte_h;
    BYTE  smpte_m;
    BYTE  smpte_s;
    BYTE  smpte_fr;
    BYTE  smpte_ff;
} MidiEvent;

typedef struct {
    const BYTE *base;
    DWORD start;
    DWORD end;
    DWORD pos;
    QWORD abs_tick;
    BYTE  running_status;
    BYTE  saw_eot;
    BYTE  active;
    DWORD event_count;
} MidiTrackCursor;

typedef struct {
    DWORD total_events;
    DWORD channel_events;
    DWORD note_on_events;
    DWORD note_off_events;
    DWORD cc_events;
    DWORD program_events;
    DWORD pitch_bend_events;
    DWORD sysex_events;
    DWORD meta_events;
    DWORD tempo_events;
    DWORD time_sig_events;
    DWORD key_sig_events;
    QWORD total_ticks;
    QWORD total_us;
    BYTE  saw_eot;
    BYTE  has_track_name;
    DWORD track_name_len;
} MidiTrackStats;

typedef struct {
    BYTE *buf;
    DWORD cap;
    DWORD pos;
    DWORD mtrk_len_offset;
    DWORD mtrk_payload_start;
    WORD  format;
    WORD  expected_tracks;
    WORD  written_tracks;
    WORD  division;
    BYTE  in_track;
    BYTE  use_running_status;
    BYTE  running_status;
    BYTE  active;
} MidiWriter;

/* ---- Static state (no large stack allocations) ---- */

static BYTE           g_in_buf[MIDI_IN_BUF_CAP];
static BYTE           g_out_buf[MIDI_OUT_BUF_CAP];
static BYTE           g_text_buf[MIDI_TEXT_BUF_CAP];

static MidiHeader     g_header;
static MidiTrackInfo  g_tracks[MIDI_MAX_TRACKS];
static DWORD          g_track_count = 0;
static DWORD          g_smf_len = 0;
static const BYTE    *g_smf_ptr = NULL;

static MidiTrackCursor g_cursor;
static MidiEvent       g_event;
static MidiTrackStats  g_stats;

static MidiTempoEntry  g_tempo_map[MIDI_MAX_TEMPO_EVENTS];
static DWORD           g_tempo_count = 0;

static MidiWriter      g_writer;

/* ---- Freestanding memory and endian helpers ---- */

INTERNAL void midi_memset(BYTE *dst, BYTE val, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = val;
    }
}

INTERNAL void midi_memcpy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           (DWORD)p[3];
}

INTERNAL void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be24(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 16) & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL LONG smpte_code_to_fps(BYTE code) {
    /* SMF 1.0 upper byte is negative two's complement of nominal fps */
    switch (code) {
        case 0xE8u: return 24; /* -24 */
        case 0xE7u: return 25; /* -25 */
        case 0xE3u: return 29; /* -29 (29.97 drop frame) */
        case 0xE2u: return 30; /* -30 */
        default:    return 0;
    }
}

INTERNAL BYTE fps_to_smpte_code(LONG fps) {
    if (fps < 0) fps = -fps;
    switch (fps) {
        case 24: return 0xE8u;
        case 25: return 0xE7u;
        case 29: return 0xE3u;
        case 30: return 0xE2u;
        default: return 0u;
    }
}

INTERNAL LONG channel_data_bytes(BYTE status) {
    switch (status & 0xF0u) {
        case MIDI_STATUS_NOTE_OFF:
        case MIDI_STATUS_NOTE_ON:
        case MIDI_STATUS_POLY_PRESSURE:
        case MIDI_STATUS_CONTROL_CHANGE:
        case MIDI_STATUS_PITCH_BEND:
            return 2;
        case MIDI_STATUS_PROGRAM_CHANGE:
        case MIDI_STATUS_CHAN_PRESSURE:
            return 1;
        default:
            return -1;
    }
}

INTERNAL void clear_event(MidiEvent *ev) {
    DWORD i;
    BYTE *p = (BYTE *)ev;
    for (i = 0; i < (DWORD)sizeof(MidiEvent); i++) {
        p[i] = 0;
    }
}

INTERNAL void clear_stats(MidiTrackStats *st) {
    DWORD i;
    BYTE *p = (BYTE *)st;
    for (i = 0; i < (DWORD)sizeof(MidiTrackStats); i++) {
        p[i] = 0;
    }
}

/* ---- Static buffer accessors ---- */

WASM_EXPORT BYTE *midi_get_in_buf(void) { return g_in_buf; }
WASM_EXPORT DWORD midi_get_in_buf_cap(void) { return MIDI_IN_BUF_CAP; }
WASM_EXPORT BYTE *midi_get_out_buf(void) { return g_out_buf; }
WASM_EXPORT DWORD midi_get_out_buf_cap(void) { return MIDI_OUT_BUF_CAP; }
WASM_EXPORT BYTE *midi_get_text_buf(void) { return g_text_buf; }
WASM_EXPORT DWORD midi_get_text_buf_cap(void) { return MIDI_TEXT_BUF_CAP; }

/* ---- VLQ encode / decode ---- */

WASM_EXPORT DWORD midi_vlq_encoded_len(DWORD value) {
    if (value > MIDI_VLQ_MAX) return 0u;
    if (value < 0x80u)        return 1u;
    if (value < 0x4000u)      return 2u;
    if (value < 0x200000u)    return 3u;
    return 4u;
}

WASM_EXPORT LONG midi_vlq_encode(DWORD value, BYTE *out, DWORD out_cap) {
    DWORD len;
    DWORD tmp;
    BYTE  bytes[4];
    DWORD count = 0;
    DWORD i;

    if (!out) return MIDI_ERR_INVALID;
    if (value > MIDI_VLQ_MAX) return MIDI_ERR_VLQ_OVERFLOW;

    len = midi_vlq_encoded_len(value);
    if (out_cap < len) return MIDI_ERR_BUFFER_SMALL;

    tmp = value;
    bytes[count++] = (BYTE)(tmp & 0x7Fu);
    tmp >>= 7;
    while (tmp > 0u) {
        bytes[count++] = (BYTE)((tmp & 0x7Fu) | 0x80u);
        tmp >>= 7;
    }
    for (i = 0; i < count; i++) {
        out[i] = bytes[count - 1u - i];
    }
    return (LONG)count;
}

/*
 * Decodes a 1-4 byte MIDI VLQ from buf[0..buf_len).
 * Returns bytes consumed (1..4) on success, negative error code on failure.
 * Writes decoded value to *out_value if non-NULL.
 */
WASM_EXPORT LONG midi_vlq_decode(const BYTE *buf, DWORD buf_len, DWORD *out_value) {
    DWORD value = 0;
    DWORD i;

    if (!buf || buf_len == 0u) return MIDI_ERR_TRUNCATED;

    for (i = 0; i < MIDI_VLQ_MAX_BYTES; i++) {
        BYTE b;
        if (i >= buf_len) return MIDI_ERR_TRUNCATED;
        b = buf[i];
        value = (value << 7) | (DWORD)(b & 0x7Fu);
        if ((b & 0x80u) == 0u) {
            if (out_value) *out_value = value;
            return (LONG)(i + 1u);
        }
    }
    /* Fourth byte still had continuation bit set -> overflow beyond 28 bits */
    return MIDI_ERR_VLQ_OVERFLOW;
}

/* ---- Timing / Tempo / BPM math ---- */

WASM_EXPORT DWORD midi_bpm_to_tempo_us(DWORD bpm_x1000) {
    QWORD num;
    QWORD tempo;
    if (bpm_x1000 == 0u) return 0u;
    /* 60,000,000 us/min * 1000 = 60,000,000,000 */
    num = 60000000000ULL;
    tempo = (num + ((QWORD)bpm_x1000 / 2ULL)) / (QWORD)bpm_x1000;
    if (tempo == 0ULL) return 1u;
    if (tempo > (QWORD)MIDI_MAX_TEMPO_US) return MIDI_MAX_TEMPO_US;
    return (DWORD)tempo;
}

WASM_EXPORT DWORD midi_tempo_us_to_bpm_x1000(DWORD tempo_us) {
    QWORD num;
    if (tempo_us == 0u) return 0u;
    num = 60000000000ULL;
    return (DWORD)((num + ((QWORD)tempo_us / 2ULL)) / (QWORD)tempo_us);
}

WASM_EXPORT double midi_tempo_us_to_bpm(DWORD tempo_us) {
    if (tempo_us == 0u) return 0.0;
    return 60000000.0 / (double)tempo_us;
}

WASM_EXPORT DWORD midi_bpm_to_tempo_us_f(double bpm) {
    double tempo;
    if (!(bpm > 0.0)) return 0u;
    tempo = 60000000.0 / bpm;
    if (tempo < 1.0) return 1u;
    if (tempo > (double)MIDI_MAX_TEMPO_US) return MIDI_MAX_TEMPO_US;
    return (DWORD)(tempo + 0.5);
}

/* Exact overflow-free (a * b + c/2) / c using 64-bit quotient/remainder split. */
INTERNAL QWORD muldiv_u64(QWORD a, QWORD b, QWORD c) {
    QWORD q, r;
    if (a == 0ULL || b == 0ULL || c == 0ULL) return 0ULL;
    q = a / c;
    r = a % c;
    if (b > 0ULL && r <= (0xFFFFFFFFFFFFFFFFULL - (c / 2ULL)) / b) {
        return q * b + (r * b + (c / 2ULL)) / c;
    }
    return q * b + (r * (b / c));
}

WASM_EXPORT QWORD midi_ticks_to_us(QWORD ticks, DWORD ppq, DWORD tempo_us) {
    if (ticks == 0ULL || ppq == 0u || tempo_us == 0u) return 0ULL;
    return muldiv_u64(ticks, (QWORD)tempo_us, (QWORD)ppq);
}

WASM_EXPORT QWORD midi_us_to_ticks(QWORD us, DWORD ppq, DWORD tempo_us) {
    if (us == 0ULL || ppq == 0u || tempo_us == 0u) return 0ULL;
    return muldiv_u64(us, (QWORD)ppq, (QWORD)tempo_us);
}

WASM_EXPORT QWORD midi_smpte_ticks_to_us(QWORD ticks, LONG fps, DWORD tpf) {
    if (fps < 0) fps = -fps;
    if (ticks == 0ULL || tpf == 0u) return 0ULL;
    if (fps == 29) {
        /* 29.97 fps = 30000 / 1001 fps */
        return muldiv_u64(ticks, 1001000000ULL, 30000ULL * (QWORD)tpf);
    }
    if (fps != 24 && fps != 25 && fps != 30) return 0ULL;
    return muldiv_u64(ticks, MIDI_US_PER_SECOND, (QWORD)fps * (QWORD)tpf);
}

WASM_EXPORT WORD midi_make_smpte_division(LONG fps, BYTE ticks_per_frame) {
    BYTE code = fps_to_smpte_code(fps);
    if (code == 0u || ticks_per_frame == 0u) return 0u;
    return (WORD)(((WORD)code << 8) | (WORD)ticks_per_frame);
}

/* ---- MIDI 1.0 message helpers ---- */

WASM_EXPORT LONG midi_msg_expected_data_len(BYTE status) {
    return channel_data_bytes(status);
}

WASM_EXPORT LONG midi_is_channel_status(BYTE b) {
    return (b >= 0x80u && b <= 0xEFu) ? 1 : 0;
}

WASM_EXPORT LONG midi_is_realtime_status(BYTE b) {
    return (b >= 0xF8u && b <= 0xFEu) ? 1 : 0;
}

WASM_EXPORT LONG midi_is_note_on_effective(BYTE status, BYTE velocity) {
    return ((status & 0xF0u) == MIDI_STATUS_NOTE_ON && velocity > 0u) ? 1 : 0;
}

WASM_EXPORT LONG midi_is_note_off_effective(BYTE status, BYTE velocity) {
    BYTE hi = status & 0xF0u;
    if (hi == MIDI_STATUS_NOTE_OFF) return 1;
    if (hi == MIDI_STATUS_NOTE_ON && velocity == 0u) return 1;
    return 0;
}

WASM_EXPORT WORD midi_pitch_bend_unpack(BYTE lsb, BYTE msb) {
    return (WORD)(((WORD)(msb & 0x7Fu) << 7) | (WORD)(lsb & 0x7Fu));
}

WASM_EXPORT LONG midi_pitch_bend_signed(BYTE lsb, BYTE msb) {
    return (LONG)midi_pitch_bend_unpack(lsb, msb) - 8192;
}

/* Pack MIDI 1.0 channel message into WinMM midiOutShortMsg DWORD format */
WASM_EXPORT DWORD midi_pack_short_msg(BYTE status, BYTE data1, BYTE data2) {
    return (DWORD)status | ((DWORD)(data1 & 0x7Fu) << 8) | ((DWORD)(data2 & 0x7Fu) << 16);
}

WASM_EXPORT BYTE midi_short_msg_status(DWORD msg) {
    return (BYTE)(msg & 0xFFu);
}

WASM_EXPORT BYTE midi_short_msg_data1(DWORD msg) {
    return (BYTE)((msg >> 8) & 0x7Fu);
}

WASM_EXPORT BYTE midi_short_msg_data2(DWORD msg) {
    return (BYTE)((msg >> 16) & 0x7Fu);
}

/* ---- MThd header parse / write ---- */

INTERNAL LONG parse_header_into(const BYTE *buf, DWORD len, MidiHeader *hdr) {
    DWORD chunk_sig;
    DWORD chunk_len;
    WORD  format;
    WORD  ntrks;
    WORD  division;

    hdr->valid = 0;
    if (!buf) return MIDI_ERR_INVALID;
    if (len < MIDI_CHUNK_HEADER_SIZE + MIDI_MTHD_MIN_LEN) return MIDI_ERR_TRUNCATED;

    chunk_sig = read_be32(buf);
    if (chunk_sig != MIDI_MTHD_SIG) return MIDI_ERR_BAD_SIG;

    chunk_len = read_be32(buf + 4);
    if (chunk_len < MIDI_MTHD_MIN_LEN) return MIDI_ERR_BAD_HEADER;
    if (chunk_len > len - MIDI_CHUNK_HEADER_SIZE) return MIDI_ERR_TRUNCATED;

    format   = read_be16(buf + 8);
    ntrks    = read_be16(buf + 10);
    division = read_be16(buf + 12);

    if (format > MIDI_FORMAT_ASYNC) return MIDI_ERR_BAD_FORMAT;
    if (format == MIDI_FORMAT_SINGLE && ntrks != 1u) return MIDI_ERR_BAD_FORMAT;

    hdr->chunk_len     = chunk_len;
    hdr->format        = format;
    hdr->ntrks         = ntrks;
    hdr->raw_division  = division;
    hdr->tracks_offset = MIDI_CHUNK_HEADER_SIZE + chunk_len;

    if ((division & 0x8000u) != 0u) {
        BYTE fps_code = (BYTE)((division >> 8) & 0xFFu);
        BYTE tpf      = (BYTE)(division & 0xFFu);
        LONG fps      = smpte_code_to_fps(fps_code);
        if (fps == 0 || tpf == 0u) return MIDI_ERR_BAD_DIVISION;
        hdr->is_smpte  = 1u;
        hdr->smpte_fps = (BYTE)fps;
        hdr->smpte_tpf = tpf;
        hdr->ppq       = 0u;
    } else {
        if (division == 0u) return MIDI_ERR_BAD_DIVISION;
        hdr->is_smpte  = 0u;
        hdr->smpte_fps = 0u;
        hdr->smpte_tpf = 0u;
        hdr->ppq       = division;
    }

    hdr->valid = 1u;
    return MIDI_OK;
}

WASM_EXPORT LONG midi_write_mthd(WORD format, WORD ntrks, WORD division,
                                 BYTE *out, DWORD out_cap) {
    if (!out) return MIDI_ERR_INVALID;
    if (out_cap < MIDI_CHUNK_HEADER_SIZE + MIDI_MTHD_MIN_LEN) return MIDI_ERR_BUFFER_SMALL;
    if (format > MIDI_FORMAT_ASYNC) return MIDI_ERR_BAD_FORMAT;
    if (format == MIDI_FORMAT_SINGLE && ntrks != 1u) return MIDI_ERR_BAD_FORMAT;

    if ((division & 0x8000u) != 0u) {
        BYTE fps_code = (BYTE)((division >> 8) & 0xFFu);
        BYTE tpf      = (BYTE)(division & 0xFFu);
        if (smpte_code_to_fps(fps_code) == 0 || tpf == 0u) return MIDI_ERR_BAD_DIVISION;
    } else {
        if (division == 0u) return MIDI_ERR_BAD_DIVISION;
    }

    write_be32(out, MIDI_MTHD_SIG);
    write_be32(out + 4, MIDI_MTHD_MIN_LEN);
    write_be16(out + 8, format);
    write_be16(out + 10, ntrks);
    write_be16(out + 12, division);
    return (LONG)(MIDI_CHUNK_HEADER_SIZE + MIDI_MTHD_MIN_LEN);
}

WASM_EXPORT LONG midi_parse_header(const BYTE *buf, DWORD len) {
    return parse_header_into(buf, len, &g_header);
}

WASM_EXPORT LONG midi_header_valid(void) { return g_header.valid ? 1 : 0; }
WASM_EXPORT LONG midi_get_format(void) { return g_header.valid ? (LONG)g_header.format : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_ntrks(void) { return g_header.valid ? (LONG)g_header.ntrks : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_division_raw(void) { return g_header.valid ? (LONG)g_header.raw_division : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_is_smpte(void) { return g_header.valid ? (LONG)g_header.is_smpte : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_ppq(void) { return g_header.valid ? (LONG)g_header.ppq : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_smpte_fps(void) { return g_header.valid ? (LONG)g_header.smpte_fps : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_smpte_fps_signed(void) { return g_header.valid ? -(LONG)g_header.smpte_fps : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_smpte_tpf(void) { return g_header.valid ? (LONG)g_header.smpte_tpf : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_header_chunk_len(void) { return g_header.valid ? (LONG)g_header.chunk_len : MIDI_ERR_NOT_PARSED; }
WASM_EXPORT LONG midi_get_tracks_offset(void) { return g_header.valid ? (LONG)g_header.tracks_offset : MIDI_ERR_NOT_PARSED; }

/* ---- MTrk chunk walker / SMF indexing ---- */

WASM_EXPORT LONG midi_parse_smf(const BYTE *buf, DWORD len) {
    LONG  rc;
    DWORD off;

    g_track_count = 0;
    g_smf_ptr = NULL;
    g_smf_len = 0;
    g_tempo_count = 0;

    rc = parse_header_into(buf, len, &g_header);
    if (rc != MIDI_OK) return rc;

    off = g_header.tracks_offset;
    while (off < len) {
        DWORD sig;
        DWORD clen;
        if (len - off < MIDI_CHUNK_HEADER_SIZE) return MIDI_ERR_TRUNCATED;
        sig  = read_be32(buf + off);
        clen = read_be32(buf + off + 4);
        if (clen > len - off - MIDI_CHUNK_HEADER_SIZE) return MIDI_ERR_TRUNCATED;

        if (sig == MIDI_MTRK_SIG) {
            if (g_track_count >= MIDI_MAX_TRACKS) return MIDI_ERR_TOO_MANY_TRACKS;
            g_tracks[g_track_count].chunk_offset   = off;
            g_tracks[g_track_count].payload_offset = off + MIDI_CHUNK_HEADER_SIZE;
            g_tracks[g_track_count].length         = clen;
            g_track_count++;
        }
        /* Unknown chunks are skipped per SMF 1.0 spec */
        off += MIDI_CHUNK_HEADER_SIZE + clen;
    }

    g_smf_ptr = buf;
    g_smf_len = len;
    return (LONG)g_track_count;
}

WASM_EXPORT LONG midi_get_track_count(void) { return (LONG)g_track_count; }

WASM_EXPORT LONG midi_get_track_chunk_offset(DWORD idx) {
    if (idx >= g_track_count) return MIDI_ERR_BAD_INDEX;
    return (LONG)g_tracks[idx].chunk_offset;
}

WASM_EXPORT LONG midi_get_track_payload_offset(DWORD idx) {
    if (idx >= g_track_count) return MIDI_ERR_BAD_INDEX;
    return (LONG)g_tracks[idx].payload_offset;
}

WASM_EXPORT LONG midi_get_track_length(DWORD idx) {
    if (idx >= g_track_count) return MIDI_ERR_BAD_INDEX;
    return (LONG)g_tracks[idx].length;
}

/* ---- Event cursor / decoding ---- */

INTERNAL LONG cursor_decode_next(MidiTrackCursor *cur, MidiEvent *ev) {
    DWORD pos;
    DWORD rem;
    DWORD delta = 0;
    LONG  n;
    BYTE  b;
    BYTE  status;
    BYTE  used_rs = 0;

    if (!cur || !cur->active || !cur->base || !ev) return MIDI_ERR_BAD_STATE;
    if (cur->pos >= cur->end) return MIDI_ERR_EOF;

    clear_event(ev);
    ev->event_start = cur->pos;

    pos = cur->pos;
    rem = cur->end - pos;

    n = midi_vlq_decode(cur->base + pos, rem, &delta);
    if (n < 0) return n;
    pos += (DWORD)n;

    if (pos >= cur->end) return MIDI_ERR_TRUNCATED;

    ev->delta_ticks = delta;
    if (cur->abs_tick > 0xFFFFFFFFFFFFFFFFULL - (QWORD)delta) return MIDI_ERR_OVERFLOW;
    ev->abs_tick = cur->abs_tick + (QWORD)delta;

    b = cur->base[pos];
    if ((b & 0x80u) != 0u) {
        status = b;
        pos++;
        if (status >= 0x80u && status <= 0xEFu) {
            cur->running_status = status;
        } else if (status == MIDI_STATUS_SYSEX ||
                   status == MIDI_STATUS_SYSEX_END ||
                   status == MIDI_STATUS_META) {
            /* SMF 1.0: SysEx and Meta events cancel running status */
            cur->running_status = 0;
        } else if (status >= 0xF8u && status <= 0xFEu) {
            /* System Real-Time leaves running status intact */
            return MIDI_ERR_BAD_STATUS;
        } else {
            cur->running_status = 0;
            return MIDI_ERR_BAD_STATUS;
        }
    } else {
        if (cur->running_status == 0u) return MIDI_ERR_NO_RUNNING_STATUS;
        status  = cur->running_status;
        used_rs = 1u;
    }

    ev->status              = status;
    ev->used_running_status = used_rs;

    if (status >= 0x80u && status <= 0xEFu) {
        LONG dlen = channel_data_bytes(status);
        BYTE d1, d2 = 0;
        if (dlen < 0) return MIDI_ERR_BAD_STATUS;
        if (cur->end - pos < (DWORD)dlen) return MIDI_ERR_TRUNCATED;
        d1 = cur->base[pos++];
        if ((d1 & 0x80u) != 0u) return MIDI_ERR_UNEXPECTED_DATA;
        if (dlen == 2) {
            d2 = cur->base[pos++];
            if ((d2 & 0x80u) != 0u) return MIDI_ERR_UNEXPECTED_DATA;
        }
        ev->kind    = MIDI_EV_CHANNEL;
        ev->channel = (BYTE)(status & 0x0Fu);
        ev->data1   = d1;
        ev->data2   = d2;
    } else if (status == MIDI_STATUS_SYSEX || status == MIDI_STATUS_SYSEX_END) {
        DWORD syx_len = 0;
        n = midi_vlq_decode(cur->base + pos, cur->end - pos, &syx_len);
        if (n < 0) return n;
        pos += (DWORD)n;
        if (syx_len > cur->end - pos) return MIDI_ERR_TRUNCATED;
        ev->kind           = (status == MIDI_STATUS_SYSEX) ? MIDI_EV_SYSEX : MIDI_EV_SYSEX_ESCAPE;
        ev->payload_offset = pos;
        ev->payload_len    = syx_len;
        if (status == MIDI_STATUS_SYSEX && syx_len > 0u &&
            cur->base[pos + syx_len - 1u] == MIDI_STATUS_SYSEX_END) {
            ev->sysex_terminated = 1u;
        }
        pos += syx_len;
    } else if (status == MIDI_STATUS_META) {
        BYTE  mtype;
        DWORD mlen = 0;
        if (pos >= cur->end) return MIDI_ERR_TRUNCATED;
        mtype = cur->base[pos++];
        n = midi_vlq_decode(cur->base + pos, cur->end - pos, &mlen);
        if (n < 0) return n;
        pos += (DWORD)n;
        if (mlen > cur->end - pos) return MIDI_ERR_TRUNCATED;

        ev->kind           = MIDI_EV_META;
        ev->meta_type      = mtype;
        ev->payload_offset = pos;
        ev->payload_len    = mlen;

        switch (mtype) {
            case MIDI_META_END_OF_TRACK:
                if (mlen != 0u) return MIDI_ERR_BAD_META;
                cur->saw_eot = 1u;
                break;
            case MIDI_META_SET_TEMPO:
                if (mlen != 3u) return MIDI_ERR_BAD_META;
                ev->tempo_us = read_be24(cur->base + pos);
                if (ev->tempo_us == 0u) return MIDI_ERR_BAD_META;
                break;
            case MIDI_META_TIME_SIG:
                if (mlen != 4u) return MIDI_ERR_BAD_META;
                ev->ts_num     = cur->base[pos];
                ev->ts_den_exp = cur->base[pos + 1];
                ev->ts_clocks  = cur->base[pos + 2];
                ev->ts_32nds   = cur->base[pos + 3];
                if (ev->ts_num == 0u || ev->ts_den_exp > 7u) return MIDI_ERR_BAD_META;
                break;
            case MIDI_META_KEY_SIG: {
                BYTE sf_raw;
                LONG sf;
                if (mlen != 2u) return MIDI_ERR_BAD_META;
                sf_raw = cur->base[pos];
                sf = (sf_raw & 0x80u) ? ((LONG)sf_raw - 256) : (LONG)sf_raw;
                if (sf < -7 || sf > 7) return MIDI_ERR_BAD_META;
                ev->ks_sf = sf;
                ev->ks_mi = cur->base[pos + 1];
                if (ev->ks_mi > 1u) return MIDI_ERR_BAD_META;
                break;
            }
            case MIDI_META_SMPTE_OFFSET:
                if (mlen != 5u) return MIDI_ERR_BAD_META;
                ev->smpte_h  = cur->base[pos];
                ev->smpte_m  = cur->base[pos + 1];
                ev->smpte_s  = cur->base[pos + 2];
                ev->smpte_fr = cur->base[pos + 3];
                ev->smpte_ff = cur->base[pos + 4];
                break;
            case MIDI_META_CHANNEL_PREFIX:
                if (mlen != 1u) return MIDI_ERR_BAD_META;
                ev->data1 = cur->base[pos];
                break;
            case MIDI_META_PORT_PREFIX:
                if (mlen != 1u) return MIDI_ERR_BAD_META;
                ev->data1 = cur->base[pos];
                break;
            case MIDI_META_SEQ_NUM:
                if (mlen != 0u && mlen != 2u) return MIDI_ERR_BAD_META;
                if (mlen == 2u) {
                    ev->data1 = cur->base[pos];
                    ev->data2 = cur->base[pos + 1];
                }
                break;
            default:
                /* Text/TrackName/Lyric/Marker/CuePoint/SequencerSpecific etc. */
                break;
        }
        pos += mlen;
    } else {
        return MIDI_ERR_BAD_STATUS;
    }

    ev->event_end = pos;
    cur->pos = pos;
    cur->abs_tick = ev->abs_tick;
    cur->event_count++;
    return MIDI_OK;
}

WASM_EXPORT LONG midi_track_open(DWORD track_idx) {
    if (!g_smf_ptr || !g_header.valid) return MIDI_ERR_NOT_PARSED;
    if (track_idx >= g_track_count) return MIDI_ERR_BAD_INDEX;

    g_cursor.base           = g_smf_ptr;
    g_cursor.start          = g_tracks[track_idx].payload_offset;
    g_cursor.end            = g_tracks[track_idx].payload_offset + g_tracks[track_idx].length;
    g_cursor.pos            = g_cursor.start;
    g_cursor.abs_tick       = 0ULL;
    g_cursor.running_status = 0u;
    g_cursor.saw_eot        = 0u;
    g_cursor.active         = 1u;
    g_cursor.event_count    = 0u;
    clear_event(&g_event);
    return MIDI_OK;
}

WASM_EXPORT LONG midi_track_open_raw(const BYTE *buf, DWORD len) {
    if (!buf) return MIDI_ERR_INVALID;
    g_cursor.base           = buf;
    g_cursor.start          = 0u;
    g_cursor.end            = len;
    g_cursor.pos            = 0u;
    g_cursor.abs_tick       = 0ULL;
    g_cursor.running_status = 0u;
    g_cursor.saw_eot        = 0u;
    g_cursor.active         = 1u;
    g_cursor.event_count    = 0u;
    clear_event(&g_event);
    return MIDI_OK;
}

WASM_EXPORT LONG midi_track_next(void) {
    return cursor_decode_next(&g_cursor, &g_event);
}

/* Event field getters */
WASM_EXPORT DWORD midi_ev_delta_ticks(void) { return g_event.delta_ticks; }
WASM_EXPORT QWORD midi_ev_abs_tick(void) { return g_event.abs_tick; }
WASM_EXPORT BYTE  midi_ev_kind(void) { return g_event.kind; }
WASM_EXPORT BYTE  midi_ev_status(void) { return g_event.status; }
WASM_EXPORT BYTE  midi_ev_channel(void) { return g_event.channel; }
WASM_EXPORT BYTE  midi_ev_data1(void) { return g_event.data1; }
WASM_EXPORT BYTE  midi_ev_data2(void) { return g_event.data2; }
WASM_EXPORT BYTE  midi_ev_used_running_status(void) { return g_event.used_running_status; }
WASM_EXPORT BYTE  midi_ev_meta_type(void) { return g_event.meta_type; }
WASM_EXPORT BYTE  midi_ev_sysex_terminated(void) { return g_event.sysex_terminated; }
WASM_EXPORT DWORD midi_ev_payload_offset(void) { return g_event.payload_offset; }
WASM_EXPORT DWORD midi_ev_payload_len(void) { return g_event.payload_len; }
WASM_EXPORT DWORD midi_ev_tempo_us(void) { return g_event.tempo_us; }
WASM_EXPORT BYTE  midi_ev_ts_num(void) { return g_event.ts_num; }
WASM_EXPORT DWORD midi_ev_ts_den(void) { return 1u << g_event.ts_den_exp; }
WASM_EXPORT BYTE  midi_ev_ts_den_exp(void) { return g_event.ts_den_exp; }
WASM_EXPORT BYTE  midi_ev_ts_clocks(void) { return g_event.ts_clocks; }
WASM_EXPORT BYTE  midi_ev_ts_32nds(void) { return g_event.ts_32nds; }
WASM_EXPORT LONG  midi_ev_ks_sf(void) { return g_event.ks_sf; }
WASM_EXPORT BYTE  midi_ev_ks_mi(void) { return g_event.ks_mi; }

WASM_EXPORT LONG midi_ev_copy_payload(BYTE *out, DWORD out_cap) {
    DWORD n;
    if (!g_cursor.active || !g_cursor.base) return MIDI_ERR_BAD_STATE;
    if (!out) return MIDI_ERR_INVALID;
    n = g_event.payload_len;
    if (n > out_cap) return MIDI_ERR_BUFFER_SMALL;
    if (n > 0u) {
        midi_memcpy(out, g_cursor.base + g_event.payload_offset, n);
    }
    return (LONG)n;
}

/* ---- Tempo map & full track scan ---- */

INTERNAL QWORD delta_to_us(QWORD delta_ticks, DWORD tempo_us) {
    if (g_header.valid && g_header.is_smpte) {
        return midi_smpte_ticks_to_us(delta_ticks, (LONG)g_header.smpte_fps, (DWORD)g_header.smpte_tpf);
    }
    if (g_header.valid && g_header.ppq > 0u) {
        return midi_ticks_to_us(delta_ticks, (DWORD)g_header.ppq, tempo_us);
    }
    return 0ULL;
}

WASM_EXPORT LONG midi_build_tempo_map(void) {
    MidiTrackCursor cur;
    MidiEvent ev;
    DWORD cur_tempo = MIDI_DEFAULT_TEMPO_US;
    QWORD cur_tick = 0ULL;
    QWORD cur_us = 0ULL;
    LONG  rc;

    if (!g_smf_ptr || !g_header.valid) return MIDI_ERR_NOT_PARSED;
    if (g_track_count == 0u) return MIDI_ERR_BAD_INDEX;

    g_tempo_count = 0u;
    g_tempo_map[0].tick     = 0ULL;
    g_tempo_map[0].time_us  = 0ULL;
    g_tempo_map[0].tempo_us = cur_tempo;
    g_tempo_count = 1u;

    cur.base           = g_smf_ptr;
    cur.start          = g_tracks[0].payload_offset;
    cur.end            = g_tracks[0].payload_offset + g_tracks[0].length;
    cur.pos            = cur.start;
    cur.abs_tick       = 0ULL;
    cur.running_status = 0u;
    cur.saw_eot        = 0u;
    cur.active         = 1u;
    cur.event_count    = 0u;

    while ((rc = cursor_decode_next(&cur, &ev)) == MIDI_OK) {
        QWORD dt = ev.abs_tick - cur_tick;
        cur_us += delta_to_us(dt, cur_tempo);
        cur_tick = ev.abs_tick;

        if (ev.kind == MIDI_EV_META && ev.meta_type == MIDI_META_SET_TEMPO) {
            cur_tempo = ev.tempo_us;
            if (g_tempo_map[g_tempo_count - 1u].tick == cur_tick) {
                g_tempo_map[g_tempo_count - 1u].tempo_us = cur_tempo;
                g_tempo_map[g_tempo_count - 1u].time_us  = cur_us;
            } else if (g_tempo_count < MIDI_MAX_TEMPO_EVENTS) {
                g_tempo_map[g_tempo_count].tick     = cur_tick;
                g_tempo_map[g_tempo_count].time_us  = cur_us;
                g_tempo_map[g_tempo_count].tempo_us = cur_tempo;
                g_tempo_count++;
            }
        }
        if (ev.kind == MIDI_EV_META && ev.meta_type == MIDI_META_END_OF_TRACK) {
            break;
        }
    }

    if (rc != MIDI_OK && rc != MIDI_ERR_EOF) return rc;
    return (LONG)g_tempo_count;
}

WASM_EXPORT LONG midi_get_tempo_count(void) { return (LONG)g_tempo_count; }

WASM_EXPORT QWORD midi_get_tempo_tick(DWORD idx) {
    if (idx >= g_tempo_count) return 0ULL;
    return g_tempo_map[idx].tick;
}

WASM_EXPORT QWORD midi_get_tempo_time_us(DWORD idx) {
    if (idx >= g_tempo_count) return 0ULL;
    return g_tempo_map[idx].time_us;
}

WASM_EXPORT DWORD midi_get_tempo_value(DWORD idx) {
    if (idx >= g_tempo_count) return 0u;
    return g_tempo_map[idx].tempo_us;
}

WASM_EXPORT QWORD midi_smf_tick_to_us(QWORD tick) {
    DWORD i;
    const MidiTempoEntry *e;
    if (g_tempo_count == 0u) {
        return delta_to_us(tick, MIDI_DEFAULT_TEMPO_US);
    }
    e = &g_tempo_map[0];
    for (i = 1u; i < g_tempo_count; i++) {
        if (g_tempo_map[i].tick > tick) break;
        e = &g_tempo_map[i];
    }
    return e->time_us + delta_to_us(tick - e->tick, e->tempo_us);
}

WASM_EXPORT QWORD midi_smf_us_to_tick(QWORD us) {
    DWORD i;
    const MidiTempoEntry *e;
    QWORD dt_us;
    if (g_header.valid && g_header.is_smpte) {
        QWORD fps = (QWORD)g_header.smpte_fps;
        QWORD tpf = (QWORD)g_header.smpte_tpf;
        if (fps == 29ULL) {
            return muldiv_u64(us, 30000ULL * tpf, 1001000000ULL);
        }
        return muldiv_u64(us, fps * tpf, MIDI_US_PER_SECOND);
    }
    if (!g_header.valid || g_header.ppq == 0u) return 0ULL;
    if (g_tempo_count == 0u) {
        return midi_us_to_ticks(us, (DWORD)g_header.ppq, MIDI_DEFAULT_TEMPO_US);
    }
    e = &g_tempo_map[0];
    for (i = 1u; i < g_tempo_count; i++) {
        if (g_tempo_map[i].time_us > us) break;
        e = &g_tempo_map[i];
    }
    dt_us = us - e->time_us;
    return e->tick + midi_us_to_ticks(dt_us, (DWORD)g_header.ppq, e->tempo_us);
}

WASM_EXPORT LONG midi_scan_track(DWORD track_idx) {
    MidiTrackCursor cur;
    MidiEvent ev;
    LONG rc;

    if (!g_smf_ptr || !g_header.valid) return MIDI_ERR_NOT_PARSED;
    if (track_idx >= g_track_count) return MIDI_ERR_BAD_INDEX;

    clear_stats(&g_stats);

    cur.base           = g_smf_ptr;
    cur.start          = g_tracks[track_idx].payload_offset;
    cur.end            = g_tracks[track_idx].payload_offset + g_tracks[track_idx].length;
    cur.pos            = cur.start;
    cur.abs_tick       = 0ULL;
    cur.running_status = 0u;
    cur.saw_eot        = 0u;
    cur.active         = 1u;
    cur.event_count    = 0u;

    while ((rc = cursor_decode_next(&cur, &ev)) == MIDI_OK) {
        g_stats.total_events++;
        g_stats.total_ticks = ev.abs_tick;

        if (ev.kind == MIDI_EV_CHANNEL) {
            BYTE hi = ev.status & 0xF0u;
            g_stats.channel_events++;
            if (hi == MIDI_STATUS_NOTE_ON) {
                if (ev.data2 > 0u) g_stats.note_on_events++;
                else               g_stats.note_off_events++;
            } else if (hi == MIDI_STATUS_NOTE_OFF) {
                g_stats.note_off_events++;
            } else if (hi == MIDI_STATUS_CONTROL_CHANGE) {
                g_stats.cc_events++;
            } else if (hi == MIDI_STATUS_PROGRAM_CHANGE) {
                g_stats.program_events++;
            } else if (hi == MIDI_STATUS_PITCH_BEND) {
                g_stats.pitch_bend_events++;
            }
        } else if (ev.kind == MIDI_EV_SYSEX || ev.kind == MIDI_EV_SYSEX_ESCAPE) {
            g_stats.sysex_events++;
        } else if (ev.kind == MIDI_EV_META) {
            g_stats.meta_events++;
            if (ev.meta_type == MIDI_META_SET_TEMPO) {
                g_stats.tempo_events++;
            } else if (ev.meta_type == MIDI_META_TIME_SIG) {
                g_stats.time_sig_events++;
            } else if (ev.meta_type == MIDI_META_KEY_SIG) {
                g_stats.key_sig_events++;
            } else if (ev.meta_type == MIDI_META_TRACK_NAME && !g_stats.has_track_name) {
                DWORD copy_len = ev.payload_len;
                if (copy_len >= MIDI_TEXT_BUF_CAP) copy_len = MIDI_TEXT_BUF_CAP - 1u;
                if (copy_len > 0u) {
                    midi_memcpy(g_text_buf, cur.base + ev.payload_offset, copy_len);
                }
                g_text_buf[copy_len] = 0u;
                g_stats.has_track_name = 1u;
                g_stats.track_name_len = copy_len;
            } else if (ev.meta_type == MIDI_META_END_OF_TRACK) {
                g_stats.saw_eot = 1u;
                break;
            }
        }
    }

    if (rc != MIDI_OK && rc != MIDI_ERR_EOF) return rc;
    if (!g_stats.saw_eot) return MIDI_ERR_NO_EOT;

    if (g_tempo_count > 0u || g_header.is_smpte) {
        g_stats.total_us = midi_smf_tick_to_us(g_stats.total_ticks);
    } else {
        g_stats.total_us = delta_to_us(g_stats.total_ticks, MIDI_DEFAULT_TEMPO_US);
    }
    return MIDI_OK;
}

WASM_EXPORT DWORD midi_stats_total_events(void) { return g_stats.total_events; }
WASM_EXPORT DWORD midi_stats_channel_events(void) { return g_stats.channel_events; }
WASM_EXPORT DWORD midi_stats_note_on_events(void) { return g_stats.note_on_events; }
WASM_EXPORT DWORD midi_stats_note_off_events(void) { return g_stats.note_off_events; }
WASM_EXPORT DWORD midi_stats_cc_events(void) { return g_stats.cc_events; }
WASM_EXPORT DWORD midi_stats_program_events(void) { return g_stats.program_events; }
WASM_EXPORT DWORD midi_stats_pitch_bend_events(void) { return g_stats.pitch_bend_events; }
WASM_EXPORT DWORD midi_stats_sysex_events(void) { return g_stats.sysex_events; }
WASM_EXPORT DWORD midi_stats_meta_events(void) { return g_stats.meta_events; }
WASM_EXPORT DWORD midi_stats_tempo_events(void) { return g_stats.tempo_events; }
WASM_EXPORT DWORD midi_stats_time_sig_events(void) { return g_stats.time_sig_events; }
WASM_EXPORT DWORD midi_stats_key_sig_events(void) { return g_stats.key_sig_events; }
WASM_EXPORT QWORD midi_stats_total_ticks(void) { return g_stats.total_ticks; }
WASM_EXPORT QWORD midi_stats_total_us(void) { return g_stats.total_us; }
WASM_EXPORT BYTE  midi_stats_saw_eot(void) { return g_stats.saw_eot; }
WASM_EXPORT DWORD midi_stats_track_name_len(void) { return g_stats.track_name_len; }

/* ---- SMF Writer ---- */

INTERNAL LONG writer_put_byte(BYTE b) {
    if (g_writer.pos >= g_writer.cap) return MIDI_ERR_BUFFER_SMALL;
    g_writer.buf[g_writer.pos++] = b;
    return MIDI_OK;
}

INTERNAL LONG writer_put_bytes(const BYTE *src, DWORD len) {
    if (len > g_writer.cap - g_writer.pos) return MIDI_ERR_BUFFER_SMALL;
    if (len > 0u) {
        midi_memcpy(g_writer.buf + g_writer.pos, src, len);
        g_writer.pos += len;
    }
    return MIDI_OK;
}

INTERNAL LONG writer_put_vlq(DWORD value) {
    LONG n = midi_vlq_encode(value, g_writer.buf + g_writer.pos, g_writer.cap - g_writer.pos);
    if (n < 0) return n;
    g_writer.pos += (DWORD)n;
    return MIDI_OK;
}

WASM_EXPORT LONG midi_writer_begin(BYTE *out, DWORD out_cap,
                                   WORD format, WORD ntrks, WORD division,
                                   BYTE use_running_status) {
    LONG n;
    if (!out) return MIDI_ERR_INVALID;
    n = midi_write_mthd(format, ntrks, division, out, out_cap);
    if (n < 0) return n;

    g_writer.buf                = out;
    g_writer.cap                = out_cap;
    g_writer.pos                = (DWORD)n;
    g_writer.mtrk_len_offset    = 0u;
    g_writer.mtrk_payload_start = 0u;
    g_writer.format             = format;
    g_writer.expected_tracks    = ntrks;
    g_writer.written_tracks     = 0u;
    g_writer.division           = division;
    g_writer.in_track           = 0u;
    g_writer.use_running_status = use_running_status ? 1u : 0u;
    g_writer.running_status     = 0u;
    g_writer.active             = 1u;
    return MIDI_OK;
}

WASM_EXPORT LONG midi_writer_begin_track(void) {
    if (!g_writer.active || g_writer.in_track) return MIDI_ERR_BAD_STATE;
    if (g_writer.cap - g_writer.pos < MIDI_CHUNK_HEADER_SIZE) return MIDI_ERR_BUFFER_SMALL;
    write_be32(g_writer.buf + g_writer.pos, MIDI_MTRK_SIG);
    g_writer.mtrk_len_offset = g_writer.pos + 4u;
    write_be32(g_writer.buf + g_writer.mtrk_len_offset, 0u);
    g_writer.pos += MIDI_CHUNK_HEADER_SIZE;
    g_writer.mtrk_payload_start = g_writer.pos;
    g_writer.running_status = 0u;
    g_writer.in_track = 1u;
    return MIDI_OK;
}

WASM_EXPORT LONG midi_writer_add_channel(DWORD delta_ticks, BYTE status, BYTE data1, BYTE data2) {
    LONG dlen;
    LONG rc;
    if (!g_writer.active || !g_writer.in_track) return MIDI_ERR_BAD_STATE;
    if (status < 0x80u || status > 0xEFu) return MIDI_ERR_BAD_STATUS;
    dlen = channel_data_bytes(status);
    if (dlen < 0) return MIDI_ERR_BAD_STATUS;
    if ((data1 & 0x80u) != 0u) return MIDI_ERR_UNEXPECTED_DATA;
    if (dlen == 2 && (data2 & 0x80u) != 0u) return MIDI_ERR_UNEXPECTED_DATA;

    rc = writer_put_vlq(delta_ticks);
    if (rc != MIDI_OK) return rc;

    if (!g_writer.use_running_status || g_writer.running_status != status) {
        rc = writer_put_byte(status);
        if (rc != MIDI_OK) return rc;
        g_writer.running_status = status;
    }
    rc = writer_put_byte(data1);
    if (rc != MIDI_OK) return rc;
    if (dlen == 2) {
        rc = writer_put_byte(data2);
        if (rc != MIDI_OK) return rc;
    }
    return MIDI_OK;
}

WASM_EXPORT LONG midi_writer_add_sysex(DWORD delta_ticks, BYTE status,
                                       const BYTE *payload, DWORD payload_len) {
    LONG rc;
    if (!g_writer.active || !g_writer.in_track) return MIDI_ERR_BAD_STATE;
    if (status != MIDI_STATUS_SYSEX && status != MIDI_STATUS_SYSEX_END) return MIDI_ERR_BAD_SYSEX;
    if (payload_len > 0u && !payload) return MIDI_ERR_INVALID;

    rc = writer_put_vlq(delta_ticks);
    if (rc != MIDI_OK) return rc;
    rc = writer_put_byte(status);
    if (rc != MIDI_OK) return rc;
    rc = writer_put_vlq(payload_len);
    if (rc != MIDI_OK) return rc;
    rc = writer_put_bytes(payload, payload_len);
    if (rc != MIDI_OK) return rc;

    g_writer.running_status = 0u;
    return MIDI_OK;
}

WASM_EXPORT LONG midi_writer_add_meta(DWORD delta_ticks, BYTE meta_type,
                                      const BYTE *payload, DWORD payload_len) {
    LONG rc;
    if (!g_writer.active || !g_writer.in_track) return MIDI_ERR_BAD_STATE;
    if (payload_len > 0u && !payload) return MIDI_ERR_INVALID;

    rc = writer_put_vlq(delta_ticks);
    if (rc != MIDI_OK) return rc;
    rc = writer_put_byte(MIDI_STATUS_META);
    if (rc != MIDI_OK) return rc;
    rc = writer_put_byte(meta_type);
    if (rc != MIDI_OK) return rc;
    rc = writer_put_vlq(payload_len);
    if (rc != MIDI_OK) return rc;
    rc = writer_put_bytes(payload, payload_len);
    if (rc != MIDI_OK) return rc;

    g_writer.running_status = 0u;
    return MIDI_OK;
}

WASM_EXPORT LONG midi_writer_add_tempo(DWORD delta_ticks, DWORD tempo_us) {
    BYTE p[3];
    if (tempo_us == 0u || tempo_us > MIDI_MAX_TEMPO_US) return MIDI_ERR_BAD_META;
    write_be24(p, tempo_us);
    return midi_writer_add_meta(delta_ticks, MIDI_META_SET_TEMPO, p, 3u);
}

WASM_EXPORT LONG midi_writer_add_time_sig(DWORD delta_ticks, BYTE num, BYTE den_exp,
                                          BYTE clocks, BYTE thirty_seconds) {
    BYTE p[4];
    if (num == 0u || den_exp > 7u) return MIDI_ERR_BAD_META;
    p[0] = num;
    p[1] = den_exp;
    p[2] = clocks;
    p[3] = thirty_seconds;
    return midi_writer_add_meta(delta_ticks, MIDI_META_TIME_SIG, p, 4u);
}

WASM_EXPORT LONG midi_writer_add_key_sig(DWORD delta_ticks, LONG sf, BYTE mi) {
    BYTE p[2];
    if (sf < -7 || sf > 7 || mi > 1u) return MIDI_ERR_BAD_META;
    p[0] = (BYTE)(sf & 0xFF);
    p[1] = mi;
    return midi_writer_add_meta(delta_ticks, MIDI_META_KEY_SIG, p, 2u);
}

WASM_EXPORT LONG midi_writer_add_text(DWORD delta_ticks, BYTE meta_type,
                                      const BYTE *text, DWORD text_len) {
    return midi_writer_add_meta(delta_ticks, meta_type, text, text_len);
}

WASM_EXPORT LONG midi_writer_end_track(DWORD delta_ticks) {
    LONG rc;
    DWORD track_len;
    rc = midi_writer_add_meta(delta_ticks, MIDI_META_END_OF_TRACK, NULL, 0u);
    if (rc != MIDI_OK) return rc;
    track_len = g_writer.pos - g_writer.mtrk_payload_start;
    write_be32(g_writer.buf + g_writer.mtrk_len_offset, track_len);
    g_writer.in_track = 0u;
    g_writer.written_tracks++;
    return (LONG)track_len;
}

WASM_EXPORT LONG midi_writer_finish(void) {
    if (!g_writer.active || g_writer.in_track) return MIDI_ERR_BAD_STATE;
    /* Update MThd ntrks if multi-track format */
    if (g_writer.format != MIDI_FORMAT_SINGLE) {
        write_be16(g_writer.buf + 10, g_writer.written_tracks);
    }
    g_writer.active = 0u;
    return (LONG)g_writer.pos;
}

WASM_EXPORT DWORD midi_writer_pos(void) { return g_writer.pos; }
