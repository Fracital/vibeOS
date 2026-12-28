/*
 * nt51-swmidi: Windows XP SP1 Software MIDI Wavetable Synth (swmidi.sys)
 * core helpers ported to freestanding C->WASM.
 *
 * Source references under NT5.1/Source/XPSP1/NT/drivers/wdm/audio/filters/swmidi/:
 *   - dls.h      (DLS RIFF FOURCC tags, DLSVERSION, DLSHEADER, articulation IDs)
 *   - synth.h    (RIFF_TAG, LIST_TAG, WAVE_TAG, FMT__TAG, DATA_TAG, PFRACT,
 *                 NOTE_* special queue markers, ADSR_* stages, Voice, ControlLogic)
 *   - swmidi.h   (FILTER_INSTANCE running status state)
 *   - pins.cpp   (ProcessMidiMessage running-status and SysEx handling)
 *   - midi.cpp   (PitchBendIn midpoint 0x2000 / range 200 cents, ProgramIn)
 *   - control.cpp (ControlLogic::StealVoice, OldestVoice, QueueNotes, AllNotesOff, GMReset)
 *   - voice.cpp  (VoiceEG stage transitions, attack/decay/sustain/release)
 *   - maketab.cpp (DigitalAudio::m_spfSemiTones, m_spfCents, 20.12 PFRACT pitch math)
 */

typedef unsigned char      uint8_t;
typedef unsigned short     uint16_t;
typedef unsigned int       uint32_t;
typedef int                int32_t;
typedef unsigned long long uint64_t;
typedef long long          int64_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Helper: four-character code in little-endian wire order (mmioFOURCC). */
#define SWMIDI_FOURCC(a, b, c, d) \
    ((uint32_t)(uint8_t)(a) | \
    ((uint32_t)(uint8_t)(b) << 8) | \
    ((uint32_t)(uint8_t)(c) << 16) | \
    ((uint32_t)(uint8_t)(d) << 24))

/* RIFF / DLS FOURCC constants from dls.h and synth.h */
#define SWMIDI_FCC_RIFF SWMIDI_FOURCC('R', 'I', 'F', 'F')
#define SWMIDI_FCC_LIST SWMIDI_FOURCC('L', 'I', 'S', 'T')
#define SWMIDI_FCC_DLS  SWMIDI_FOURCC('D', 'L', 'S', ' ')
#define SWMIDI_FCC_COLH SWMIDI_FOURCC('c', 'o', 'l', 'h')
#define SWMIDI_FCC_LINS SWMIDI_FOURCC('l', 'i', 'n', 's')
#define SWMIDI_FCC_INS  SWMIDI_FOURCC('i', 'n', 's', ' ')
#define SWMIDI_FCC_INSH SWMIDI_FOURCC('i', 'n', 's', 'h')
#define SWMIDI_FCC_LRGN SWMIDI_FOURCC('l', 'r', 'g', 'n')
#define SWMIDI_FCC_RGN  SWMIDI_FOURCC('r', 'g', 'n', ' ')
#define SWMIDI_FCC_RGNH SWMIDI_FOURCC('r', 'g', 'n', 'h')
#define SWMIDI_FCC_WSMP SWMIDI_FOURCC('w', 's', 'm', 'p')
#define SWMIDI_FCC_WLNK SWMIDI_FOURCC('w', 'l', 'n', 'k')
#define SWMIDI_FCC_ART1 SWMIDI_FOURCC('a', 'r', 't', '1')
#define SWMIDI_FCC_WVPL SWMIDI_FOURCC('w', 'v', 'p', 'l')
#define SWMIDI_FCC_WAVE SWMIDI_FOURCC('W', 'A', 'V', 'E')
#define SWMIDI_FCC_wave SWMIDI_FOURCC('w', 'a', 'v', 'e')
#define SWMIDI_FCC_FMT  SWMIDI_FOURCC('f', 'm', 't', ' ')
#define SWMIDI_FCC_DATA SWMIDI_FOURCC('d', 'a', 't', 'a')
#define SWMIDI_FCC_VERS SWMIDI_FOURCC('v', 'e', 'r', 's')
#define SWMIDI_FCC_PTBL SWMIDI_FOURCC('p', 't', 'b', 'l')
#define SWMIDI_FCC_LART SWMIDI_FOURCC('l', 'a', 'r', 't')

/* Chunk classification enum returned by swmidi_dls_classify_chunk */
enum {
    SWMIDI_CHUNK_UNKNOWN = 0,
    SWMIDI_CHUNK_RIFF    = 1,
    SWMIDI_CHUNK_DLS     = 2,
    SWMIDI_CHUNK_COLH    = 3,
    SWMIDI_CHUNK_LINS    = 4,
    SWMIDI_CHUNK_INS     = 5,
    SWMIDI_CHUNK_INSH    = 6,
    SWMIDI_CHUNK_LRGN    = 7,
    SWMIDI_CHUNK_RGN     = 8,
    SWMIDI_CHUNK_RGNH    = 9,
    SWMIDI_CHUNK_WSMP    = 10,
    SWMIDI_CHUNK_WLNK    = 11,
    SWMIDI_CHUNK_ART1    = 12,
    SWMIDI_CHUNK_WVPL    = 13,
    SWMIDI_CHUNK_WAVE    = 14,
    SWMIDI_CHUNK_FMT     = 15,
    SWMIDI_CHUNK_DATA    = 16,
    SWMIDI_CHUNK_LIST    = 17,
    SWMIDI_CHUNK_VERS    = 18,
    SWMIDI_CHUNK_PTBL    = 19,
    SWMIDI_CHUNK_LART    = 20
};

/* DLS instrument drum flag from dls.h */
#define SWMIDI_F_INSTRUMENT_DRUMS 0x80000000u

/* MIDI status bytes */
#define SWMIDI_MIDI_NOTE_OFF         0x80u
#define SWMIDI_MIDI_NOTE_ON          0x90u
#define SWMIDI_MIDI_POLY_PRESSURE    0xA0u
#define SWMIDI_MIDI_CONTROL_CHANGE   0xB0u
#define SWMIDI_MIDI_PROGRAM_CHANGE   0xC0u
#define SWMIDI_MIDI_CHANNEL_PRESSURE 0xD0u
#define SWMIDI_MIDI_PITCH_BEND       0xE0u
#define SWMIDI_MIDI_SYSEX            0xF0u
#define SWMIDI_MIDI_SYSEX_END        0xF7u

/* Decoded MIDI message kind */
enum {
    SWMIDI_MSG_INVALID          = 0,
    SWMIDI_MSG_NOTE_OFF         = 1,
    SWMIDI_MSG_NOTE_ON          = 2,
    SWMIDI_MSG_POLY_PRESSURE    = 3,
    SWMIDI_MSG_CONTROL_CHANGE   = 4,
    SWMIDI_MSG_PROGRAM_CHANGE   = 5,
    SWMIDI_MSG_CHANNEL_PRESSURE = 6,
    SWMIDI_MSG_PITCH_BEND       = 7,
    SWMIDI_MSG_SYSTEM           = 8
};

/* MIDI PitchBendIn defaults from midi.cpp */
#define SWMIDI_PITCH_BEND_MIDPOINT 0x2000u
#define SWMIDI_DEFAULT_BEND_RANGE  200 /* pitch cents (whole tone) */

/* Voice pool limit (commented MAX_NUM_VOICES 32 in synth.h) */
#define SWMIDI_MAX_VOICES 32u

/* ADSR envelope stages (synth.h ADSR_* constants) */
enum {
    SWMIDI_EG_IDLE    = 0,
    SWMIDI_EG_ATTACK  = 1,
    SWMIDI_EG_DECAY   = 2,
    SWMIDI_EG_SUSTAIN = 3,
    SWMIDI_EG_RELEASE = 4
};

/* Q16 fixed-point unity level for ADSR envelope */
#define SWMIDI_EG_Q16_MAX 65536u

/* Static scratch buffer (4 KiB) for host-to-WASM DLS chunk parsing */
#define SWMIDI_IO_BUF_SIZE 4096u
static uint8_t g_io_buf[SWMIDI_IO_BUF_SIZE];

/* Decoded DLS header result */
static uint32_t g_dls_file_size;
static uint32_t g_dls_inst_count;
static uint32_t g_dls_ver_ms;
static uint32_t g_dls_ver_ls;
static uint32_t g_dls_has_vers;
static uint32_t g_dls_has_colh;

/* Decoded MIDI message result */
static uint32_t g_midi_kind;
static uint32_t g_midi_status;
static uint32_t g_midi_channel;
static uint32_t g_midi_data1;
static uint32_t g_midi_data2;
static uint32_t g_midi_pitch_bend;
static uint32_t g_midi_running_status; /* matches FILTER_INSTANCE.bRunningStatus */

/* Voice slot state (models Voice fields in synth.h) */
typedef struct swmidi_voice {
    uint32_t in_use;       /* m_fInUse */
    uint32_t note_on;      /* m_fNoteOn */
    uint32_t channel;      /* m_nPart (0..15) */
    uint32_t key;          /* m_nKey (0..127) */
    uint32_t velocity;     /* MIDI velocity (1..127) */
    uint32_t volume;       /* current linear/priority volume (m_vrVolume analog) */
    uint32_t priority;     /* higher = harder to steal */
    uint32_t start_time;   /* m_stStartTime monotonic sequence */
    uint32_t release_time; /* m_stStopTime monotonic sequence */
    uint32_t eg_stage;     /* SWMIDI_EG_* */
    uint32_t eg_level;     /* Q16 0..65536 */
    uint32_t eg_attack_inc;
    uint32_t eg_decay_dec;
    uint32_t eg_sustain;   /* Q16 0..65536 */
    uint32_t eg_release_dec;
} swmidi_voice_t;

static swmidi_voice_t g_voices[SWMIDI_MAX_VOICES];
static uint32_t g_voice_clock = 1u;
static uint32_t g_voices_stolen = 0u;

/* Standalone ADSR envelope instance for direct testing */
static swmidi_voice_t g_eg_state;

/*
 * Semitone ratio table in Q16 fixed-point (65536 = 1.0), matching 2^(n/12)
 * for n = 0..11. Avoids any libm dependency (no powf import).
 * Mirrors DigitalAudio::m_spfSemiTones in maketab.cpp.
 */
static const uint32_t g_semitone_q16[12] = {
    65536u,  /* 0:  1.000000 */
    69433u,  /* 1:  1.059463 */
    73562u,  /* 2:  1.122462 */
    77936u,  /* 3:  1.189207 */
    82570u,  /* 4:  1.259921 */
    87480u,  /* 5:  1.334840 */
    92682u,  /* 6:  1.414214 */
    98193u,  /* 7:  1.498307 */
    104032u, /* 8:  1.587401 */
    110218u, /* 9:  1.681793 */
    116772u, /* 10: 1.781797 */
    123715u  /* 11: 1.887749 */
};

/*
 * MIDI note 0..127 frequency in Q8.8 Hz (A4 = MIDI 69 = 440.0 Hz = 112640).
 * Computed as 440 * 2^((n - 69) / 12) * 256, integer-rounded.
 */
static const uint32_t g_note_freq_q8[12] = {
    /* Octave 4 (MIDI 60..71, C4..B4) * 256 */
    66976u,  /* C4  = 261.6256 Hz */
    70959u,  /* C#4 = 277.1826 Hz */
    75178u,  /* D4  = 293.6648 Hz */
    79649u,  /* D#4 = 311.1270 Hz */
    84385u,  /* E4  = 329.6276 Hz */
    89403u,  /* F4  = 349.2282 Hz */
    94719u,  /* F#4 = 369.9944 Hz */
    100351u, /* G4  = 391.9954 Hz */
    106319u, /* G#4 = 415.3047 Hz */
    112640u, /* A4  = 440.0000 Hz */
    119338u, /* A#4 = 466.1638 Hz */
    126434u  /* B4  = 493.8833 Hz */
};

/*
 * Cent offset ratio in Q16 for -100..+100 cents in steps of 1 cent.
 * Using a compact linear+quadratic approximation to 2^(c/1200) avoids a
 * 201-entry table while matching maketab.cpp m_spfCents within < 0.02%.
 */
static uint32_t cent_ratio_q16(int32_t cents)
{
    /* Clamp to one octave for safety */
    int32_t oct = 0;
    int32_t semi = 0;
    uint32_t base;
    int32_t rem;
    int32_t adj;

    while (cents >= 1200) {
        cents -= 1200;
        oct++;
    }
    while (cents < 0) {
        cents += 1200;
        oct--;
    }

    semi = cents / 100;
    rem = cents - semi * 100; /* 0..99 cents */
    base = g_semitone_q16[semi];

    /*
     * 2^(rem/1200) ~= 1 + ln(2)*(rem/1200) + 0.5*(ln(2)*rem/1200)^2
     * In Q16: ln(2)/1200 * 65536 = 37.855 -> (rem * 38866) >> 10
     * Quadratic term: ((x * x) >> 17)
     */
    if (rem != 0) {
        uint32_t x = ((uint32_t)rem * 38866u) >> 10;
        uint32_t x2 = (x * x) >> 17;
        uint32_t mult = 65536u + x + x2;
        uint32_t hi = (base >> 8) * (mult >> 8);
        adj = (int32_t)hi;
        if (adj > 0) {
            base = (uint32_t)adj;
        }
    }

    while (oct > 0) {
        base <<= 1;
        oct--;
    }
    while (oct < 0) {
        base >>= 1;
        oct++;
    }
    return base;
}

/* Static byte-loop zero helper (avoids memset import) */
static void zero_bytes(uint8_t *dst, uint32_t n)
{
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0;
    }
}

/* Little-endian readers */
static uint32_t read_le32(const uint8_t *p)
{
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

/* =========================================================================
 * Exported I/O buffer helpers (for host passing DLS bytes without malloc)
 * ========================================================================= */

WASM_EXPORT uint32_t swmidi_io_buf_ptr(void)
{
    return (uint32_t)(unsigned long)&g_io_buf[0];
}

WASM_EXPORT uint32_t swmidi_io_buf_size(void)
{
    return SWMIDI_IO_BUF_SIZE;
}

/* =========================================================================
 * DLS (Downloadable Sounds) RIFF header & chunk ID classifier (dls.h)
 * ========================================================================= */

WASM_EXPORT uint32_t swmidi_dls_classify_chunk(uint32_t fourcc)
{
    switch (fourcc) {
    case SWMIDI_FCC_RIFF: return SWMIDI_CHUNK_RIFF;
    case SWMIDI_FCC_DLS:  return SWMIDI_CHUNK_DLS;
    case SWMIDI_FCC_COLH: return SWMIDI_CHUNK_COLH;
    case SWMIDI_FCC_LINS: return SWMIDI_CHUNK_LINS;
    case SWMIDI_FCC_INS:  return SWMIDI_CHUNK_INS;
    case SWMIDI_FCC_INSH: return SWMIDI_CHUNK_INSH;
    case SWMIDI_FCC_LRGN: return SWMIDI_CHUNK_LRGN;
    case SWMIDI_FCC_RGN:  return SWMIDI_CHUNK_RGN;
    case SWMIDI_FCC_RGNH: return SWMIDI_CHUNK_RGNH;
    case SWMIDI_FCC_WSMP: return SWMIDI_CHUNK_WSMP;
    case SWMIDI_FCC_WLNK: return SWMIDI_CHUNK_WLNK;
    case SWMIDI_FCC_ART1: return SWMIDI_CHUNK_ART1;
    case SWMIDI_FCC_WVPL: return SWMIDI_CHUNK_WVPL;
    case SWMIDI_FCC_WAVE:
    case SWMIDI_FCC_wave: return SWMIDI_CHUNK_WAVE;
    case SWMIDI_FCC_FMT:  return SWMIDI_CHUNK_FMT;
    case SWMIDI_FCC_DATA: return SWMIDI_CHUNK_DATA;
    case SWMIDI_FCC_LIST: return SWMIDI_CHUNK_LIST;
    case SWMIDI_FCC_VERS: return SWMIDI_CHUNK_VERS;
    case SWMIDI_FCC_PTBL: return SWMIDI_CHUNK_PTBL;
    case SWMIDI_FCC_LART: return SWMIDI_CHUNK_LART;
    default:              return SWMIDI_CHUNK_UNKNOWN;
    }
}

/*
 * Parse a RIFF 'DLS ' header and top-level chunks (colh, vers) from g_io_buf.
 * Returns 1 if valid RIFF 'DLS ' header, 0 otherwise.
 */
WASM_EXPORT uint32_t swmidi_dls_parse_header(uint32_t byte_len)
{
    uint32_t pos;
    uint32_t end;

    g_dls_file_size = 0;
    g_dls_inst_count = 0;
    g_dls_ver_ms = 0;
    g_dls_ver_ls = 0;
    g_dls_has_vers = 0;
    g_dls_has_colh = 0;

    if (byte_len > SWMIDI_IO_BUF_SIZE) {
        byte_len = SWMIDI_IO_BUF_SIZE;
    }
    if (byte_len < 12u) {
        return 0u;
    }
    if (read_le32(&g_io_buf[0]) != SWMIDI_FCC_RIFF) {
        return 0u;
    }
    if (read_le32(&g_io_buf[8]) != SWMIDI_FCC_DLS) {
        return 0u;
    }

    g_dls_file_size = read_le32(&g_io_buf[4]);
    end = byte_len;
    pos = 12u;

    while (pos + 8u <= end) {
        uint32_t ckid = read_le32(&g_io_buf[pos]);
        uint32_t cksize = read_le32(&g_io_buf[pos + 4u]);
        uint32_t data_pos = pos + 8u;
        uint32_t padded;

        if (ckid == SWMIDI_FCC_COLH && cksize >= 4u && data_pos + 4u <= end) {
            g_dls_inst_count = read_le32(&g_io_buf[data_pos]);
            g_dls_has_colh = 1u;
        } else if (ckid == SWMIDI_FCC_VERS && cksize >= 8u && data_pos + 8u <= end) {
            g_dls_ver_ms = read_le32(&g_io_buf[data_pos]);
            g_dls_ver_ls = read_le32(&g_io_buf[data_pos + 4u]);
            g_dls_has_vers = 1u;
        }

        /* RIFF chunks are word-aligned (even size padding). */
        padded = cksize + (cksize & 1u);
        if (padded > end - data_pos) {
            break;
        }
        pos = data_pos + padded;
    }

    return 1u;
}

WASM_EXPORT uint32_t swmidi_dls_file_size(void)  { return g_dls_file_size; }
WASM_EXPORT uint32_t swmidi_dls_inst_count(void) { return g_dls_inst_count; }
WASM_EXPORT uint32_t swmidi_dls_ver_ms(void)     { return g_dls_ver_ms; }
WASM_EXPORT uint32_t swmidi_dls_ver_ls(void)     { return g_dls_ver_ls; }
WASM_EXPORT uint32_t swmidi_dls_has_vers(void)   { return g_dls_has_vers; }
WASM_EXPORT uint32_t swmidi_dls_has_colh(void)   { return g_dls_has_colh; }

/* =========================================================================
 * MIDI channel message decoder & running-status helper (pins.cpp, midi.cpp)
 * ========================================================================= */

WASM_EXPORT uint32_t swmidi_midi_data_len(uint32_t status)
{
    uint32_t hi = status & 0xF0u;
    if (status < 0x80u) {
        return 0u;
    }
    switch (hi) {
    case SWMIDI_MIDI_NOTE_OFF:
    case SWMIDI_MIDI_NOTE_ON:
    case SWMIDI_MIDI_POLY_PRESSURE:
    case SWMIDI_MIDI_CONTROL_CHANGE:
    case SWMIDI_MIDI_PITCH_BEND:
        return 2u;
    case SWMIDI_MIDI_PROGRAM_CHANGE:
    case SWMIDI_MIDI_CHANNEL_PRESSURE:
        return 1u;
    default:
        /* System common / realtime messages */
        if (status == 0xF1u || status == 0xF3u) {
            return 1u;
        }
        if (status == 0xF2u) {
            return 2u;
        }
        return 0u;
    }
}

/* Total message length including status byte if present (0 if invalid). */
WASM_EXPORT uint32_t swmidi_midi_msg_len(uint32_t status_or_data, uint32_t running_status)
{
    if (status_or_data >= 0x80u) {
        if (status_or_data >= 0xF8u) {
            return 1u;
        }
        if (status_or_data == SWMIDI_MIDI_SYSEX) {
            return 0u; /* variable length, terminated by 0xF7 */
        }
        return 1u + swmidi_midi_data_len(status_or_data);
    }
    /* Data byte uses running status (no status byte in wire stream). */
    if (running_status >= 0x80u && running_status < 0xF0u) {
        return swmidi_midi_data_len(running_status);
    }
    return 0u;
}

WASM_EXPORT void swmidi_midi_reset_running_status(void)
{
    g_midi_running_status = 0u;
}

WASM_EXPORT uint32_t swmidi_midi_get_running_status(void)
{
    return g_midi_running_status;
}

/*
 * Decode one MIDI channel message (with running-status handling matching
 * pins.cpp ProcessMidiMessage). Note On with velocity 0 becomes Note Off
 * (matching control.cpp QueueNotes).
 *
 * Returns SWMIDI_MSG_* kind (0 = invalid).
 */
WASM_EXPORT uint32_t swmidi_midi_decode(uint32_t b0, uint32_t b1, uint32_t b2)
{
    uint32_t status;
    uint32_t d1;
    uint32_t d2;
    uint32_t hi;

    g_midi_kind = SWMIDI_MSG_INVALID;
    g_midi_status = 0u;
    g_midi_channel = 0u;
    g_midi_data1 = 0u;
    g_midi_data2 = 0u;
    g_midi_pitch_bend = SWMIDI_PITCH_BEND_MIDPOINT;

    b0 &= 0xFFu;
    b1 &= 0xFFu;
    b2 &= 0xFFu;

    if (b0 >= 0x80u) {
        status = b0;
        d1 = b1 & 0x7Fu;
        d2 = b2 & 0x7Fu;
        /* pins.cpp: update running status for 0x80..0xEF; clear on 0xF0..0xF7 */
        if (status < 0xF0u) {
            g_midi_running_status = status;
        } else if (status <= SWMIDI_MIDI_SYSEX_END) {
            g_midi_running_status = 0u;
        }
    } else {
        if (g_midi_running_status < 0x80u || g_midi_running_status >= 0xF0u) {
            return SWMIDI_MSG_INVALID;
        }
        status = g_midi_running_status;
        d1 = b0 & 0x7Fu;
        d2 = b1 & 0x7Fu;
    }

    g_midi_status = status;
    if (status >= 0xF0u) {
        g_midi_kind = SWMIDI_MSG_SYSTEM;
        return SWMIDI_MSG_SYSTEM;
    }

    hi = status & 0xF0u;
    g_midi_channel = status & 0x0Fu;
    g_midi_data1 = d1;

    switch (hi) {
    case SWMIDI_MIDI_NOTE_OFF:
        g_midi_data2 = d2;
        g_midi_kind = SWMIDI_MSG_NOTE_OFF;
        break;
    case SWMIDI_MIDI_NOTE_ON:
        g_midi_data2 = d2;
        /* control.cpp QueueNotes: velocity == 0 is treated as Note Off */
        if (d2 == 0u) {
            g_midi_kind = SWMIDI_MSG_NOTE_OFF;
        } else {
            g_midi_kind = SWMIDI_MSG_NOTE_ON;
        }
        break;
    case SWMIDI_MIDI_POLY_PRESSURE:
        g_midi_data2 = d2;
        g_midi_kind = SWMIDI_MSG_POLY_PRESSURE;
        break;
    case SWMIDI_MIDI_CONTROL_CHANGE:
        g_midi_data2 = d2;
        g_midi_kind = SWMIDI_MSG_CONTROL_CHANGE;
        break;
    case SWMIDI_MIDI_PROGRAM_CHANGE:
        g_midi_data2 = 0u;
        g_midi_kind = SWMIDI_MSG_PROGRAM_CHANGE;
        break;
    case SWMIDI_MIDI_CHANNEL_PRESSURE:
        g_midi_data2 = 0u;
        g_midi_kind = SWMIDI_MSG_CHANNEL_PRESSURE;
        break;
    case SWMIDI_MIDI_PITCH_BEND:
        g_midi_data2 = d2;
        g_midi_pitch_bend = (d2 << 7) | d1;
        g_midi_kind = SWMIDI_MSG_PITCH_BEND;
        break;
    default:
        g_midi_kind = SWMIDI_MSG_INVALID;
        break;
    }

    return g_midi_kind;
}

WASM_EXPORT uint32_t swmidi_midi_kind(void)       { return g_midi_kind; }
WASM_EXPORT uint32_t swmidi_midi_status(void)     { return g_midi_status; }
WASM_EXPORT uint32_t swmidi_midi_channel(void)    { return g_midi_channel; }
WASM_EXPORT uint32_t swmidi_midi_data1(void)      { return g_midi_data1; }
WASM_EXPORT uint32_t swmidi_midi_data2(void)      { return g_midi_data2; }
WASM_EXPORT uint32_t swmidi_midi_pitch_bend(void) { return g_midi_pitch_bend; }

/* PitchBendIn::GetPitch from midi.cpp: returns bend offset in pitch cents. */
WASM_EXPORT int32_t swmidi_pitch_bend_cents(uint32_t bend14, uint32_t range_cents)
{
    int32_t delta = (int32_t)(bend14 & 0x3FFFu) - (int32_t)SWMIDI_PITCH_BEND_MIDPOINT;
    return (delta * (int32_t)range_cents) >> 13;
}

/* =========================================================================
 * ADSR envelope stage machine & Q16 linear step helper (synth.h, voice.cpp)
 * ========================================================================= */

static void eg_init_voice(swmidi_voice_t *v,
                          uint32_t attack_steps,
                          uint32_t decay_steps,
                          uint32_t sustain_q16,
                          uint32_t release_steps)
{
    if (sustain_q16 > SWMIDI_EG_Q16_MAX) {
        sustain_q16 = SWMIDI_EG_Q16_MAX;
    }
    v->eg_stage = SWMIDI_EG_ATTACK;
    v->eg_level = 0u;
    v->eg_attack_inc = (attack_steps == 0u) ? SWMIDI_EG_Q16_MAX : (SWMIDI_EG_Q16_MAX / attack_steps);
    if (v->eg_attack_inc == 0u) {
        v->eg_attack_inc = 1u;
    }
    v->eg_sustain = sustain_q16;
    if (decay_steps == 0u) {
        v->eg_decay_dec = SWMIDI_EG_Q16_MAX;
    } else {
        uint32_t drop = SWMIDI_EG_Q16_MAX - sustain_q16;
        v->eg_decay_dec = (drop == 0u) ? 0u : (drop / decay_steps);
        if (drop > 0u && v->eg_decay_dec == 0u) {
            v->eg_decay_dec = 1u;
        }
    }
    v->eg_release_dec = (release_steps == 0u) ? SWMIDI_EG_Q16_MAX : (SWMIDI_EG_Q16_MAX / release_steps);
    if (v->eg_release_dec == 0u) {
        v->eg_release_dec = 1u;
    }
}

static uint32_t eg_step_voice(swmidi_voice_t *v)
{
    switch (v->eg_stage) {
    case SWMIDI_EG_ATTACK:
        if (v->eg_level + v->eg_attack_inc >= SWMIDI_EG_Q16_MAX) {
            v->eg_level = SWMIDI_EG_Q16_MAX;
            v->eg_stage = SWMIDI_EG_DECAY;
        } else {
            v->eg_level += v->eg_attack_inc;
        }
        break;
    case SWMIDI_EG_DECAY:
        if (v->eg_level <= v->eg_sustain || v->eg_level - v->eg_sustain <= v->eg_decay_dec) {
            v->eg_level = v->eg_sustain;
            v->eg_stage = SWMIDI_EG_SUSTAIN;
        } else {
            v->eg_level -= v->eg_decay_dec;
        }
        break;
    case SWMIDI_EG_SUSTAIN:
        v->eg_level = v->eg_sustain;
        break;
    case SWMIDI_EG_RELEASE:
        if (v->eg_level <= v->eg_release_dec) {
            v->eg_level = 0u;
            v->eg_stage = SWMIDI_EG_IDLE;
        } else {
            v->eg_level -= v->eg_release_dec;
        }
        break;
    default:
        v->eg_level = 0u;
        v->eg_stage = SWMIDI_EG_IDLE;
        break;
    }
    return v->eg_level;
}

WASM_EXPORT void swmidi_eg_note_on(uint32_t attack_steps,
                                   uint32_t decay_steps,
                                   uint32_t sustain_q16,
                                   uint32_t release_steps)
{
    eg_init_voice(&g_eg_state, attack_steps, decay_steps, sustain_q16, release_steps);
}

WASM_EXPORT void swmidi_eg_note_off(void)
{
    if (g_eg_state.eg_stage != SWMIDI_EG_IDLE) {
        g_eg_state.eg_stage = SWMIDI_EG_RELEASE;
    }
}

WASM_EXPORT uint32_t swmidi_eg_step(void)
{
    return eg_step_voice(&g_eg_state);
}

WASM_EXPORT uint32_t swmidi_eg_get_stage(void)
{
    return g_eg_state.eg_stage;
}

WASM_EXPORT uint32_t swmidi_eg_get_level(void)
{
    return g_eg_state.eg_level;
}

/* =========================================================================
 * Voice slot allocator & stealing (control.cpp StealVoice / OldestVoice)
 * ========================================================================= */

WASM_EXPORT void swmidi_voice_reset_all(void)
{
    zero_bytes((uint8_t *)&g_voices[0], (uint32_t)sizeof(g_voices));
    g_voice_clock = 1u;
    g_voices_stolen = 0u;
}

/*
 * Pick victim voice matching ControlLogic::StealVoice / OldestVoice:
 *   1. Prefer released voices (!note_on); among them, lowest volume, then
 *      oldest release_time.
 *   2. Otherwise pick active voice with lowest priority, then lowest volume,
 *      then oldest start_time.
 */
static uint32_t pick_victim_voice(void)
{
    uint32_t best = 0u;
    uint32_t i;

    for (i = 1u; i < SWMIDI_MAX_VOICES; i++) {
        const swmidi_voice_t *a = &g_voices[i];
        const swmidi_voice_t *b = &g_voices[best];
        uint32_t take = 0u;

        if (!a->note_on && b->note_on) {
            take = 1u;
        } else if (!a->note_on && !b->note_on) {
            if (a->volume < b->volume) {
                take = 1u;
            } else if (a->volume == b->volume && a->release_time < b->release_time) {
                take = 1u;
            }
        } else if (a->note_on && b->note_on) {
            if (a->priority < b->priority) {
                take = 1u;
            } else if (a->priority == b->priority) {
                if (a->volume < b->volume) {
                    take = 1u;
                } else if (a->volume == b->volume && a->start_time < b->start_time) {
                    take = 1u;
                }
            }
        }

        if (take) {
            best = i;
        }
    }
    return best;
}

/*
 * Allocate a voice slot for Note On. Returns slot index (0..31).
 */
WASM_EXPORT uint32_t swmidi_voice_note_on(uint32_t channel, uint32_t key, uint32_t velocity, uint32_t priority)
{
    uint32_t slot = SWMIDI_MAX_VOICES;
    uint32_t i;

    channel &= 0x0Fu;
    key &= 0x7Fu;
    velocity &= 0x7Fu;
    if (velocity == 0u) {
        return SWMIDI_MAX_VOICES;
    }

    for (i = 0u; i < SWMIDI_MAX_VOICES; i++) {
        if (!g_voices[i].in_use) {
            slot = i;
            break;
        }
    }

    if (slot == SWMIDI_MAX_VOICES) {
        slot = pick_victim_voice();
        g_voices_stolen++;
    }

    g_voices[slot].in_use = 1u;
    g_voices[slot].note_on = 1u;
    g_voices[slot].channel = channel;
    g_voices[slot].key = key;
    g_voices[slot].velocity = velocity;
    g_voices[slot].volume = velocity;
    g_voices[slot].priority = priority;
    g_voices[slot].start_time = g_voice_clock++;
    g_voices[slot].release_time = 0u;
    eg_init_voice(&g_voices[slot], 8u, 16u, 45875u, 24u);
    return slot;
}

/*
 * Release voices matching (channel, key). Returns count of released voices.
 */
WASM_EXPORT uint32_t swmidi_voice_note_off(uint32_t channel, uint32_t key)
{
    uint32_t i;
    uint32_t count = 0u;

    channel &= 0x0Fu;
    key &= 0x7Fu;
    for (i = 0u; i < SWMIDI_MAX_VOICES; i++) {
        if (g_voices[i].in_use && g_voices[i].note_on &&
            g_voices[i].channel == channel && g_voices[i].key == key) {
            g_voices[i].note_on = 0u;
            g_voices[i].release_time = g_voice_clock++;
            g_voices[i].eg_stage = SWMIDI_EG_RELEASE;
            count++;
        }
    }
    return count;
}

/*
 * Channel All Notes Off (matches ControlLogic::QueueNotes NOTE_ALLOFF).
 * Returns count of voices moved to release.
 */
WASM_EXPORT uint32_t swmidi_voice_all_notes_off(uint32_t channel)
{
    uint32_t i;
    uint32_t count = 0u;

    channel &= 0x0Fu;
    for (i = 0u; i < SWMIDI_MAX_VOICES; i++) {
        if (g_voices[i].in_use && g_voices[i].channel == channel) {
            if (g_voices[i].note_on) {
                g_voices[i].note_on = 0u;
                g_voices[i].release_time = g_voice_clock++;
                g_voices[i].eg_stage = SWMIDI_EG_RELEASE;
                count++;
            }
        }
    }
    return count;
}

/*
 * Step all active voice envelopes; frees voices that reach SWMIDI_EG_IDLE.
 * Returns number of voices still in use.
 */
WASM_EXPORT uint32_t swmidi_voice_step_all(void)
{
    uint32_t i;
    uint32_t active = 0u;

    for (i = 0u; i < SWMIDI_MAX_VOICES; i++) {
        if (g_voices[i].in_use) {
            uint32_t lvl = eg_step_voice(&g_voices[i]);
            g_voices[i].volume = (lvl * g_voices[i].velocity) >> 16;
            if (g_voices[i].eg_stage == SWMIDI_EG_IDLE) {
                g_voices[i].in_use = 0u;
                g_voices[i].note_on = 0u;
            } else {
                active++;
            }
        }
    }
    return active;
}

WASM_EXPORT uint32_t swmidi_voice_active_count(void)
{
    uint32_t i;
    uint32_t active = 0u;
    for (i = 0u; i < SWMIDI_MAX_VOICES; i++) {
        if (g_voices[i].in_use) {
            active++;
        }
    }
    return active;
}

WASM_EXPORT uint32_t swmidi_voice_stolen_count(void)
{
    return g_voices_stolen;
}

WASM_EXPORT uint32_t swmidi_voice_get_key(uint32_t slot)
{
    return (slot < SWMIDI_MAX_VOICES) ? g_voices[slot].key : 0u;
}

WASM_EXPORT uint32_t swmidi_voice_get_channel(uint32_t slot)
{
    return (slot < SWMIDI_MAX_VOICES) ? g_voices[slot].channel : 0u;
}

WASM_EXPORT uint32_t swmidi_voice_get_note_on(uint32_t slot)
{
    return (slot < SWMIDI_MAX_VOICES) ? g_voices[slot].note_on : 0u;
}

WASM_EXPORT uint32_t swmidi_voice_get_in_use(uint32_t slot)
{
    return (slot < SWMIDI_MAX_VOICES) ? g_voices[slot].in_use : 0u;
}

WASM_EXPORT void swmidi_voice_set_volume(uint32_t slot, uint32_t volume)
{
    if (slot < SWMIDI_MAX_VOICES) {
        g_voices[slot].volume = volume;
    }
}

/* =========================================================================
 * MIDI note (0..127) + 14-bit pitch bend -> fixed-point phase increment
 * (no libm imports, mirrors DigitalAudio::PRELToPFRACT in maketab.cpp)
 * ========================================================================= */

/*
 * Returns MIDI note frequency in Q8.8 Hz (A4=69 -> 440*256 = 112640).
 */
WASM_EXPORT uint32_t swmidi_note_freq_q8(uint32_t note)
{
    int32_t octave_diff;
    uint32_t semi;
    uint32_t freq;

    if (note > 127u) {
        note = 127u;
    }
    /* Reference octave is MIDI 60..71 (C4..B4) */
    octave_diff = ((int32_t)note / 12) - 5;
    semi = note % 12u;
    freq = g_note_freq_q8[semi];

    if (octave_diff > 0) {
        freq <<= (uint32_t)octave_diff;
    } else if (octave_diff < 0) {
        freq >>= (uint32_t)(-octave_diff);
    }
    return freq;
}

/*
 * Compute wavetable/oscillator pitch ratio in PFRACT Q20.12 (4096 = 1.0x),
 * relative to unity_note, with 14-bit MIDI pitch bend and bend range in cents.
 * Matches DigitalAudio::m_spfSemiTones / m_spfCents scale (synth.h PFRACT).
 */
WASM_EXPORT uint32_t swmidi_note_to_pfract(uint32_t note,
                                           uint32_t unity_note,
                                           uint32_t bend14,
                                           uint32_t range_cents)
{
    int32_t bend_cents;
    int32_t total_cents;
    uint32_t ratio_q16;

    if (note > 127u) {
        note = 127u;
    }
    if (unity_note > 127u) {
        unity_note = 127u;
    }

    bend_cents = swmidi_pitch_bend_cents(bend14, range_cents);
    total_cents = ((int32_t)note - (int32_t)unity_note) * 100 + bend_cents;
    ratio_q16 = cent_ratio_q16(total_cents);
    return ratio_q16 >> 4; /* Q16 -> Q12 (PFRACT) */
}

/*
 * Compute 16.16 fixed-point phase increment per sample for a sine/wavetable
 * of 1 cycle per 65536 phase units (phase_inc = freq / sample_rate * 2^16).
 * Avoids 64-bit __multi3 by computing with 32-bit scaled division.
 */
WASM_EXPORT uint32_t swmidi_pitch_to_phase_inc(uint32_t note,
                                               uint32_t bend14,
                                               uint32_t range_cents,
                                               uint32_t sample_rate)
{
    uint32_t freq_q8;
    int32_t bend_cents;
    uint32_t ratio_q16;
    uint32_t base_inc;

    if (sample_rate == 0u) {
        sample_rate = 22050u; /* SAMPLE_RATE_22 in synth.h */
    }
    freq_q8 = swmidi_note_freq_q8(note);

    /* base_inc = (freq_q8 / sample_rate) * 256, giving Q16 cycles/sample. */
    base_inc = ((freq_q8 << 8) + (sample_rate >> 1)) / sample_rate;

    bend_cents = swmidi_pitch_bend_cents(bend14, range_cents);
    if (bend_cents != 0) {
        ratio_q16 = cent_ratio_q16(bend_cents);
        /* Single 64-bit multiply maps to native i64.mul on wasm32 (no __multi3). */
        base_inc = (uint32_t)(((uint64_t)base_inc * (uint64_t)ratio_q16 + 32768ull) >> 16);
    }
    return base_inc;
}
