/*
 * Modern Windows midimap.dll (MIDI 1.0 message pack/parse, running-status
 * stream decoder, General MIDI Level 1 128-program table, drum channel 10
 * note table, 16-channel state tracker, polyphonic voice allocator, and
 * mmsystem.h MIDI Mapper device API) ported to standalone C for wasm32.
 *
 * Verified source and specification origins:
 *   - MIDI 1.0 Complete Specification (MMA / AMEI, v4.2.1):
 *       Channel Voice, Channel Mode, System Common, System Real-Time,
 *       System Exclusive (SysEx), Running Status, RPN/NRPN, CC120..CC127,
 *       14-bit Pitch Bend (center 0x2000 = 8192).
 *   - General MIDI System Level 1 (GM1) Specification (MMA / AMEI):
 *       128 Melodic Program names (0..127), 16 Program Families,
 *       Percussion Key Map on Channel 10 (0-based channel 9, notes 35..81),
 *       GM1 System On SysEx (F0 7E <id> 09 01 F7), default CC values.
 *   - MIDI Recommended Practice RP-015 (Response to Reset All Controllers):
 *       CC121 reset behavior preserving bank/program/volume/pan/reverb/chorus.
 *   - Windows Multimedia SDK (mmsystem.h):
 *       MMRESULT error codes, MIDI_MAPPER, MOD_MAPPER, MIDICAPS_* flags,
 *       little-endian short DWORD layout (status | data1<<8 | data2<<16),
 *       MHDR_* header status flags, MEVT_* event codes.
 *
 * Zero imports, static pools, no libm, no stubs/mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / Multimedia types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t MMRESULT;

/* ---- mmsystem.h MMRESULT error codes ---- */

#define MMSYSERR_BASE           0U
#define MMSYSERR_NOERROR        0U
#define MMSYSERR_ERROR          (MMSYSERR_BASE + 1U)
#define MMSYSERR_BADDEVICEID    (MMSYSERR_BASE + 2U)
#define MMSYSERR_NOTENABLED     (MMSYSERR_BASE + 3U)
#define MMSYSERR_ALLOCATED      (MMSYSERR_BASE + 4U)
#define MMSYSERR_INVALHANDLE    (MMSYSERR_BASE + 5U)
#define MMSYSERR_NODRIVER       (MMSYSERR_BASE + 6U)
#define MMSYSERR_NOMEM          (MMSYSERR_BASE + 7U)
#define MMSYSERR_NOTSUPPORTED   (MMSYSERR_BASE + 8U)
#define MMSYSERR_BADERRNUM      (MMSYSERR_BASE + 9U)
#define MMSYSERR_INVALFLAG      (MMSYSERR_BASE + 10U)
#define MMSYSERR_INVALPARAM     (MMSYSERR_BASE + 11U)
#define MMSYSERR_HANDLEBUSY     (MMSYSERR_BASE + 12U)

#define MIDIERR_BASE            64U
#define MIDIERR_UNPREPARED      (MIDIERR_BASE + 0U)
#define MIDIERR_STILLPLAYING    (MIDIERR_BASE + 1U)
#define MIDIERR_NOMAP           (MIDIERR_BASE + 2U)
#define MIDIERR_NOTREADY        (MIDIERR_BASE + 3U)
#define MIDIERR_NODEVICE        (MIDIERR_BASE + 4U)
#define MIDIERR_INVALIDSETUP    (MIDIERR_BASE + 5U)
#define MIDIERR_BADOPENMODE     (MIDIERR_BASE + 6U)
#define MIDIERR_DONT_CONTINUE   (MIDIERR_BASE + 7U)

/* ---- mmsystem.h MIDI constants ---- */

#define MIDI_MAPPER             ((UINT)0xFFFFFFFFU)
#define MOD_MIDIPORT            1U
#define MOD_SYNTH               2U
#define MOD_SQSYNTH             3U
#define MOD_FMSYNTH             4U
#define MOD_MAPPER              5U
#define MOD_WAVETABLE           6U
#define MOD_SWSYNTH             7U

#define MIDICAPS_VOLUME         0x0001U
#define MIDICAPS_LRVOLUME       0x0002U
#define MIDICAPS_CACHE          0x0004U
#define MIDICAPS_STREAM         0x0008U

#define MHDR_DONE               0x00000001U
#define MHDR_PREPARED           0x00000002U
#define MHDR_INQUEUE            0x00000004U
#define MHDR_ISSTRM             0x00000008U

#define MEVT_SHORTMSG           ((BYTE)0x00U)
#define MEVT_TEMPO              ((BYTE)0x01U)
#define MEVT_NOP                ((BYTE)0x02U)
#define MEVT_LONGMSG            ((BYTE)0x80U)
#define MEVT_COMMENT            ((BYTE)0x82U)
#define MEVT_VERSION            ((BYTE)0x84U)

/* ---- MIDI 1.0 status bytes ---- */

#define MIDI_NOTE_OFF           0x80U
#define MIDI_NOTE_ON            0x90U
#define MIDI_POLY_PRESSURE      0xA0U
#define MIDI_CONTROL_CHANGE     0xB0U
#define MIDI_PROGRAM_CHANGE     0xC0U
#define MIDI_CHANNEL_PRESSURE   0xD0U
#define MIDI_PITCH_BEND         0xE0U

#define MIDI_SYSEX_START        0xF0U
#define MIDI_MTC_QUARTER_FRAME  0xF1U
#define MIDI_SONG_POS_PTR       0xF2U
#define MIDI_SONG_SELECT        0xF3U
#define MIDI_TUNE_REQUEST       0xF6U
#define MIDI_SYSEX_END          0xF7U
#define MIDI_TIMING_CLOCK       0xF8U
#define MIDI_START              0xFAU
#define MIDI_CONTINUE           0xFBU
#define MIDI_STOP               0xFCU
#define MIDI_ACTIVE_SENSING     0xFEU
#define MIDI_SYSTEM_RESET       0xFFU

/* ---- MIDI 1.0 / GM1 Control Change numbers ---- */

#define MIDI_CC_BANK_SELECT_MSB 0U
#define MIDI_CC_MODULATION      1U
#define MIDI_CC_PORTAMENTO_TIME 5U
#define MIDI_CC_DATA_ENTRY_MSB  6U
#define MIDI_CC_VOLUME          7U
#define MIDI_CC_BALANCE         8U
#define MIDI_CC_PAN             10U
#define MIDI_CC_EXPRESSION      11U
#define MIDI_CC_BANK_SELECT_LSB 32U
#define MIDI_CC_DATA_ENTRY_LSB  38U
#define MIDI_CC_SUSTAIN         64U
#define MIDI_CC_PORTAMENTO      65U
#define MIDI_CC_SOSTENUTO       66U
#define MIDI_CC_SOFT_PEDAL      67U
#define MIDI_CC_LEGATO          68U
#define MIDI_CC_HOLD_2          69U
#define MIDI_CC_REVERB_SEND     91U
#define MIDI_CC_CHORUS_SEND     93U
#define MIDI_CC_NRPN_LSB        98U
#define MIDI_CC_NRPN_MSB        99U
#define MIDI_CC_RPN_LSB         100U
#define MIDI_CC_RPN_MSB         101U
#define MIDI_CC_ALL_SOUND_OFF   120U
#define MIDI_CC_RESET_ALL_CTRL  121U
#define MIDI_CC_LOCAL_CONTROL   122U
#define MIDI_CC_ALL_NOTES_OFF   123U
#define MIDI_CC_OMNI_OFF        124U
#define MIDI_CC_OMNI_ON         125U
#define MIDI_CC_MONO_ON         126U
#define MIDI_CC_POLY_ON         127U

#define MIDI_NUM_CHANNELS       16U
#define MIDI_DRUM_CHANNEL       9U
#define MIDI_GM_DRUM_FIRST      35U
#define MIDI_GM_DRUM_LAST       81U
#define MIDI_GM_DRUM_COUNT      (MIDI_GM_DRUM_LAST - MIDI_GM_DRUM_FIRST + 1U)
#define MIDI_PITCH_BEND_CENTER  8192U
#define MIDI_PITCH_BEND_MAX     16383U

#define MIDIMAP_MAX_VOICES      64U
#define MIDIMAP_MAX_PARSERS     4U
#define MIDIMAP_SYSEX_CAP       1024U
#define MIDIMAP_MAX_HANDLES     8U
#define MIDIMAP_SCRATCH_SIZE    2048U

#define MIDIMAP_TARGET_NONE     0U
#define MIDIMAP_TARGET_RPN      1U
#define MIDIMAP_TARGET_NRPN     2U

#define MIDIMAP_PARSER_NONE     0U
#define MIDIMAP_PARSER_SHORT    1U
#define MIDIMAP_PARSER_REALTIME 2U
#define MIDIMAP_PARSER_SYSEX    3U
#define MIDIMAP_PARSER_ERROR    4U

/* ---- Freestanding string helper ---- */

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0;
    if (!s) return 0;
    while (s[n] != '\0') n++;
    return n;
}

static uint32_t copy_cstr(const char *src, BYTE *dst, uint32_t cap) {
    uint32_t i = 0;
    if (!dst || cap == 0) return 0;
    if (!src) {
        dst[0] = 0;
        return 0;
    }
    while (src[i] != '\0' && i + 1U < cap) {
        dst[i] = (BYTE)src[i];
        i++;
    }
    dst[i] = 0;
    return i;
}

/* ---- Static General MIDI Level 1 tables ---- */

static const char *const g_gm_families[16] = {
    "Piano",
    "Chromatic Percussion",
    "Organ",
    "Guitar",
    "Bass",
    "Strings",
    "Ensemble",
    "Brass",
    "Reed",
    "Pipe",
    "Synth Lead",
    "Synth Pad",
    "Synth Effects",
    "Ethnic",
    "Percussive",
    "Sound Effects"
};

static const char *const g_gm_programs[128] = {
    /* 0..7 Piano */
    "Acoustic Grand Piano",
    "Bright Acoustic Piano",
    "Electric Grand Piano",
    "Honky-tonk Piano",
    "Electric Piano 1",
    "Electric Piano 2",
    "Harpsichord",
    "Clavi",
    /* 8..15 Chromatic Percussion */
    "Celesta",
    "Glockenspiel",
    "Music Box",
    "Vibraphone",
    "Marimba",
    "Xylophone",
    "Tubular Bells",
    "Dulcimer",
    /* 16..23 Organ */
    "Drawbar Organ",
    "Percussive Organ",
    "Rock Organ",
    "Church Organ",
    "Reed Organ",
    "Accordion",
    "Harmonica",
    "Tango Accordion",
    /* 24..31 Guitar */
    "Acoustic Guitar (nylon)",
    "Acoustic Guitar (steel)",
    "Electric Guitar (jazz)",
    "Electric Guitar (clean)",
    "Electric Guitar (muted)",
    "Overdriven Guitar",
    "Distortion Guitar",
    "Guitar Harmonics",
    /* 32..39 Bass */
    "Acoustic Bass",
    "Electric Bass (finger)",
    "Electric Bass (pick)",
    "Fretless Bass",
    "Slap Bass 1",
    "Slap Bass 2",
    "Synth Bass 1",
    "Synth Bass 2",
    /* 40..47 Strings */
    "Violin",
    "Viola",
    "Cello",
    "Contrabass",
    "Tremolo Strings",
    "Pizzicato Strings",
    "Orchestral Harp",
    "Timpani",
    /* 48..55 Ensemble */
    "String Ensemble 1",
    "String Ensemble 2",
    "SynthStrings 1",
    "SynthStrings 2",
    "Choir Aahs",
    "Voice Oohs",
    "Synth Voice",
    "Orchestra Hit",
    /* 56..63 Brass */
    "Trumpet",
    "Trombone",
    "Tuba",
    "Muted Trumpet",
    "French Horn",
    "Brass Section",
    "SynthBrass 1",
    "SynthBrass 2",
    /* 64..71 Reed */
    "Soprano Sax",
    "Alto Sax",
    "Tenor Sax",
    "Baritone Sax",
    "Oboe",
    "English Horn",
    "Bassoon",
    "Clarinet",
    /* 72..79 Pipe */
    "Piccolo",
    "Flute",
    "Recorder",
    "Pan Flute",
    "Blown Bottle",
    "Shakuhachi",
    "Whistle",
    "Ocarina",
    /* 80..87 Synth Lead */
    "Lead 1 (square)",
    "Lead 2 (sawtooth)",
    "Lead 3 (calliope)",
    "Lead 4 (chiff)",
    "Lead 5 (charang)",
    "Lead 6 (voice)",
    "Lead 7 (fifths)",
    "Lead 8 (bass + lead)",
    /* 88..95 Synth Pad */
    "Pad 1 (new age)",
    "Pad 2 (warm)",
    "Pad 3 (polysynth)",
    "Pad 4 (choir)",
    "Pad 5 (bowed)",
    "Pad 6 (metallic)",
    "Pad 7 (halo)",
    "Pad 8 (sweep)",
    /* 96..103 Synth Effects */
    "FX 1 (rain)",
    "FX 2 (soundtrack)",
    "FX 3 (crystal)",
    "FX 4 (atmosphere)",
    "FX 5 (brightness)",
    "FX 6 (goblins)",
    "FX 7 (echoes)",
    "FX 8 (sci-fi)",
    /* 104..111 Ethnic */
    "Sitar",
    "Banjo",
    "Shamisen",
    "Koto",
    "Kalimba",
    "Bag pipe",
    "Fiddle",
    "Shanai",
    /* 112..119 Percussive */
    "Tinkle Bell",
    "Agogo",
    "Steel Drums",
    "Woodblock",
    "Taiko Drum",
    "Melodic Tom",
    "Synth Drum",
    "Reverse Cymbal",
    /* 120..127 Sound Effects */
    "Guitar Fret Noise",
    "Breath Noise",
    "Seashore",
    "Bird Tweet",
    "Telephone Ring",
    "Helicopter",
    "Applause",
    "Gunshot"
};

/* General MIDI Level 1 Percussion Key Map (Channel 10 / 0-based ch 9, notes 35..81) */
static const char *const g_gm_drums[MIDI_GM_DRUM_COUNT] = {
    "Acoustic Bass Drum",   /* 35 */
    "Bass Drum 1",          /* 36 */
    "Side Stick",           /* 37 */
    "Acoustic Snare",       /* 38 */
    "Hand Clap",            /* 39 */
    "Electric Snare",       /* 40 */
    "Low Floor Tom",        /* 41 */
    "Closed Hi-Hat",        /* 42 */
    "High Floor Tom",       /* 43 */
    "Pedal Hi-Hat",         /* 44 */
    "Low Tom",              /* 45 */
    "Open Hi-Hat",          /* 46 */
    "Low-Mid Tom",          /* 47 */
    "Hi-Mid Tom",           /* 48 */
    "Crash Cymbal 1",       /* 49 */
    "High Tom",             /* 50 */
    "Ride Cymbal 1",        /* 51 */
    "Chinese Cymbal",       /* 52 */
    "Ride Bell",            /* 53 */
    "Tambourine",           /* 54 */
    "Splash Cymbal",        /* 55 */
    "Cowbell",              /* 56 */
    "Crash Cymbal 2",       /* 57 */
    "Vibraslap",            /* 58 */
    "Ride Cymbal 2",        /* 59 */
    "Hi Bongo",             /* 60 */
    "Low Bongo",            /* 61 */
    "Mute Hi Conga",        /* 62 */
    "Open Hi Conga",        /* 63 */
    "Low Conga",            /* 64 */
    "High Timbale",         /* 65 */
    "Low Timbale",          /* 66 */
    "High Agogo",           /* 67 */
    "Low Agogo",            /* 68 */
    "Cabasa",               /* 69 */
    "Maracas",              /* 70 */
    "Short Whistle",        /* 71 */
    "Long Whistle",         /* 72 */
    "Short Guiro",          /* 73 */
    "Long Guiro",           /* 74 */
    "Claves",               /* 75 */
    "Hi Wood Block",        /* 76 */
    "Low Wood Block",       /* 77 */
    "Mute Cuica",           /* 78 */
    "Open Cuica",           /* 79 */
    "Mute Triangle",        /* 80 */
    "Open Triangle"         /* 81 */
};

/* Equal-temperament MIDI note frequencies in milliHz (A4=69 -> 440000 mHz) */
static const uint32_t g_note_mhz[128] = {
       8176,    8662,    9177,    9723,   10301,   10913,   11562,   12250,
      12978,   13750,   14568,   15434,   16352,   17324,   18354,   19445,
      20602,   21827,   23125,   24500,   25957,   27500,   29135,   30868,
      32703,   34648,   36708,   38891,   41203,   43654,   46249,   48999,
      51913,   55000,   58270,   61735,   65406,   69296,   73416,   77782,
      82407,   87307,   92499,   97999,  103826,  110000,  116541,  123471,
     130813,  138591,  146832,  155563,  164814,  174614,  184997,  195998,
     207652,  220000,  233082,  246942,  261626,  277183,  293665,  311127,
     329628,  349228,  369994,  391995,  415305,  440000,  466164,  493883,
     523251,  554365,  587330,  622254,  659255,  698456,  739989,  783991,
     830609,  880000,  932328,  987767, 1046502, 1108731, 1174659, 1244508,
    1318510, 1396913, 1479978, 1567982, 1661219, 1760000, 1864655, 1975533,
    2093005, 2217461, 2349318, 2489016, 2637020, 2793826, 2959955, 3135963,
    3322438, 3520000, 3729310, 3951066, 4186009, 4434922, 4698636, 4978032,
    5274041, 5587652, 5919911, 6271927, 6644875, 7040000, 7458620, 7902133,
    8372018, 8869844, 9397273, 9956063,10548082,11175303,11839822,12543854
};

/* ---- State structures (static pools) ---- */

typedef struct {
    BYTE     program;
    BYTE     bank_msb;
    BYTE     bank_lsb;
    BYTE     volume;
    BYTE     pan;
    BYTE     expression;
    BYTE     modulation;
    BYTE     sustain;
    BYTE     portamento;
    BYTE     sostenuto;
    BYTE     soft_pedal;
    BYTE     reverb_send;
    BYTE     chorus_send;
    BYTE     channel_pressure;
    BYTE     rpn_msb;
    BYTE     rpn_lsb;
    BYTE     nrpn_msb;
    BYTE     nrpn_lsb;
    BYTE     data_entry_msb;
    BYTE     data_entry_lsb;
    BYTE     active_data_target;
    BYTE     pitch_bend_range_semitones;
    BYTE     omni_mode;
    BYTE     mono_mode;
    BYTE     local_control;
    BYTE     remap_channel;
    BYTE     muted;
    BYTE     reserved;
    uint16_t pitch_bend;
    uint16_t active_notes;
    uint16_t sustained_notes;
    BYTE     cc[128];
} MidiChannelState;

typedef struct {
    BYTE     active;
    BYTE     sustained;
    BYTE     channel;
    BYTE     note;
    BYTE     velocity;
    BYTE     program;
    uint16_t pitch_bend;
    uint32_t age;
    uint32_t note_on_seq;
} MidiVoice;

typedef struct {
    BYTE     running_status;
    BYTE     expected_data;
    BYTE     data_count;
    BYTE     data[2];
    BYTE     in_sysex;
    BYTE     sysex_overflow;
    BYTE     last_event_kind;
    BYTE     after_explicit_status;
    DWORD    last_msg;
    uint32_t sysex_len;
    BYTE     sysex_buf[MIDIMAP_SYSEX_CAP];
    uint32_t msgs_decoded;
    uint32_t running_status_hits;
    uint32_t realtime_count;
    uint32_t sysex_count;
    uint32_t error_bytes;
} MidiStreamParser;

typedef struct {
    BYTE     in_use;
    BYTE     reserved[3];
    uint32_t out_msg_count;
    DWORD    last_out_msg;
} MidiMapperHandle;

static MidiChannelState g_channels[MIDI_NUM_CHANNELS];
static MidiVoice        g_voices[MIDIMAP_MAX_VOICES];
static MidiStreamParser g_parsers[MIDIMAP_MAX_PARSERS];
static MidiMapperHandle g_handles[MIDIMAP_MAX_HANDLES];
static BYTE             g_scratch[MIDIMAP_SCRATCH_SIZE];
static uint32_t         g_voice_clock = 0;
static uint32_t         g_note_on_seq = 0;
static BYTE             g_initialized = 0;

/* ---- Internal helpers ---- */

static void channel_reset_controllers_rp015(MidiChannelState *ch) {
    /* Per MIDI RP-015: preserve bank, program, volume, pan, reverb, chorus */
    ch->modulation = 0;
    ch->expression = 127;
    ch->sustain = 0;
    ch->portamento = 0;
    ch->sostenuto = 0;
    ch->soft_pedal = 0;
    ch->channel_pressure = 0;
    ch->pitch_bend = (uint16_t)MIDI_PITCH_BEND_CENTER;
    ch->rpn_msb = 127;
    ch->rpn_lsb = 127;
    ch->nrpn_msb = 127;
    ch->nrpn_lsb = 127;
    ch->active_data_target = MIDIMAP_TARGET_NONE;

    ch->cc[MIDI_CC_MODULATION] = 0;
    ch->cc[MIDI_CC_EXPRESSION] = 127;
    ch->cc[MIDI_CC_SUSTAIN] = 0;
    ch->cc[MIDI_CC_PORTAMENTO] = 0;
    ch->cc[MIDI_CC_SOSTENUTO] = 0;
    ch->cc[MIDI_CC_SOFT_PEDAL] = 0;
    ch->cc[MIDI_CC_LEGATO] = 0;
    ch->cc[MIDI_CC_HOLD_2] = 0;
    ch->cc[MIDI_CC_RPN_LSB] = 127;
    ch->cc[MIDI_CC_RPN_MSB] = 127;
    ch->cc[MIDI_CC_NRPN_LSB] = 127;
    ch->cc[MIDI_CC_NRPN_MSB] = 127;
}

static void channel_reset_full(uint32_t idx) {
    MidiChannelState *ch = &g_channels[idx];
    uint32_t i;
    for (i = 0; i < 128U; i++) {
        ch->cc[i] = 0;
    }
    ch->program = 0;
    ch->bank_msb = 0;
    ch->bank_lsb = 0;
    ch->volume = 100;
    ch->pan = 64;
    ch->expression = 127;
    ch->modulation = 0;
    ch->sustain = 0;
    ch->portamento = 0;
    ch->sostenuto = 0;
    ch->soft_pedal = 0;
    ch->reverb_send = 40;
    ch->chorus_send = 0;
    ch->channel_pressure = 0;
    ch->rpn_msb = 127;
    ch->rpn_lsb = 127;
    ch->nrpn_msb = 127;
    ch->nrpn_lsb = 127;
    ch->data_entry_msb = 2;
    ch->data_entry_lsb = 0;
    ch->active_data_target = MIDIMAP_TARGET_NONE;
    ch->pitch_bend_range_semitones = 2;
    ch->omni_mode = 1;
    ch->mono_mode = 0;
    ch->local_control = 1;
    ch->remap_channel = (BYTE)idx;
    ch->muted = 0;
    ch->pitch_bend = (uint16_t)MIDI_PITCH_BEND_CENTER;
    ch->active_notes = 0;
    ch->sustained_notes = 0;

    ch->cc[MIDI_CC_VOLUME] = 100;
    ch->cc[MIDI_CC_BALANCE] = 64;
    ch->cc[MIDI_CC_PAN] = 64;
    ch->cc[MIDI_CC_EXPRESSION] = 127;
    ch->cc[MIDI_CC_REVERB_SEND] = 40;
    ch->cc[MIDI_CC_CHORUS_SEND] = 0;
    ch->cc[MIDI_CC_RPN_LSB] = 127;
    ch->cc[MIDI_CC_RPN_MSB] = 127;
    ch->cc[MIDI_CC_NRPN_LSB] = 127;
    ch->cc[MIDI_CC_NRPN_MSB] = 127;
    ch->cc[MIDI_CC_LOCAL_CONTROL] = 127;
}

static void voices_clear_all(void) {
    uint32_t i;
    for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
        g_voices[i].active = 0;
        g_voices[i].sustained = 0;
        g_voices[i].channel = 0;
        g_voices[i].note = 0;
        g_voices[i].velocity = 0;
        g_voices[i].program = 0;
        g_voices[i].pitch_bend = (uint16_t)MIDI_PITCH_BEND_CENTER;
        g_voices[i].age = 0;
        g_voices[i].note_on_seq = 0;
    }
    g_voice_clock = 0;
    g_note_on_seq = 0;
}

static void recount_channel_voices(uint32_t ch) {
    uint32_t i;
    uint16_t active = 0;
    uint16_t sustained = 0;
    for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
        if (g_voices[i].active && g_voices[i].channel == ch) {
            active++;
            if (g_voices[i].sustained) {
                sustained++;
            }
        }
    }
    g_channels[ch].active_notes = active;
    g_channels[ch].sustained_notes = sustained;
}

static void parser_reset_internal(MidiStreamParser *p) {
    p->running_status = 0;
    p->expected_data = 0;
    p->data_count = 0;
    p->data[0] = 0;
    p->data[1] = 0;
    p->in_sysex = 0;
    p->sysex_overflow = 0;
    p->last_event_kind = MIDIMAP_PARSER_NONE;
    p->after_explicit_status = 0;
    p->last_msg = 0;
    p->sysex_len = 0;
    p->msgs_decoded = 0;
    p->running_status_hits = 0;
    p->realtime_count = 0;
    p->sysex_count = 0;
    p->error_bytes = 0;
}

static void ensure_init(void) {
    uint32_t i;
    if (g_initialized) return;
    g_initialized = 1;
    for (i = 0; i < MIDI_NUM_CHANNELS; i++) {
        channel_reset_full(i);
    }
    voices_clear_all();
    for (i = 0; i < MIDIMAP_MAX_PARSERS; i++) {
        parser_reset_internal(&g_parsers[i]);
    }
    for (i = 0; i < MIDIMAP_MAX_HANDLES; i++) {
        g_handles[i].in_use = 0;
        g_handles[i].out_msg_count = 0;
        g_handles[i].last_out_msg = 0;
    }
}

static void voice_note_on(BYTE ch, BYTE note, BYTE velocity) {
    uint32_t i;
    uint32_t slot = MIDIMAP_MAX_VOICES;
    uint32_t oldest_sustained = MIDIMAP_MAX_VOICES;
    uint32_t oldest_nondrum = MIDIMAP_MAX_VOICES;
    uint32_t oldest_any = 0;

    if (ch >= MIDI_NUM_CHANNELS || velocity == 0) return;

    /* Retrigger matching (channel, note) in place */
    for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
        if (g_voices[i].active && g_voices[i].channel == ch && g_voices[i].note == note) {
            slot = i;
            break;
        }
    }

    if (slot == MIDIMAP_MAX_VOICES) {
        /* 1. Find a free voice */
        for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
            if (!g_voices[i].active) {
                slot = i;
                break;
            }
        }
    }

    if (slot == MIDIMAP_MAX_VOICES) {
        /* 2. Steal oldest sustained, else oldest non-drum, else oldest overall */
        for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
            if (g_voices[i].age < g_voices[oldest_any].age) {
                oldest_any = i;
            }
            if (g_voices[i].sustained) {
                if (oldest_sustained == MIDIMAP_MAX_VOICES ||
                    g_voices[i].age < g_voices[oldest_sustained].age) {
                    oldest_sustained = i;
                }
            }
            if (g_voices[i].channel != MIDI_DRUM_CHANNEL) {
                if (oldest_nondrum == MIDIMAP_MAX_VOICES ||
                    g_voices[i].age < g_voices[oldest_nondrum].age) {
                    oldest_nondrum = i;
                }
            }
        }
        if (oldest_sustained != MIDIMAP_MAX_VOICES) {
            slot = oldest_sustained;
        } else if (oldest_nondrum != MIDIMAP_MAX_VOICES) {
            slot = oldest_nondrum;
        } else {
            slot = oldest_any;
        }
    }

    {
        BYTE prev_ch = g_voices[slot].active ? g_voices[slot].channel : ch;
        g_voices[slot].active = 1;
        g_voices[slot].sustained = 0;
        g_voices[slot].channel = ch;
        g_voices[slot].note = note;
        g_voices[slot].velocity = velocity;
        g_voices[slot].program = g_channels[ch].program;
        g_voices[slot].pitch_bend = g_channels[ch].pitch_bend;
        g_voices[slot].age = ++g_voice_clock;
        g_voices[slot].note_on_seq = ++g_note_on_seq;
        recount_channel_voices(prev_ch);
        if (prev_ch != ch) {
            recount_channel_voices(ch);
        }
    }
}

static void voice_note_off(BYTE ch, BYTE note) {
    uint32_t i;
    BOOL sustain_held;
    if (ch >= MIDI_NUM_CHANNELS) return;
    sustain_held = (g_channels[ch].sustain >= 64U);
    for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
        if (g_voices[i].active && g_voices[i].channel == ch && g_voices[i].note == note) {
            if (sustain_held) {
                g_voices[i].sustained = 1;
            } else {
                g_voices[i].active = 0;
                g_voices[i].sustained = 0;
            }
        }
    }
    recount_channel_voices(ch);
}

static void voice_release_sustained(BYTE ch) {
    uint32_t i;
    if (ch >= MIDI_NUM_CHANNELS) return;
    for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
        if (g_voices[i].active && g_voices[i].channel == ch && g_voices[i].sustained) {
            g_voices[i].active = 0;
            g_voices[i].sustained = 0;
        }
    }
    recount_channel_voices(ch);
}

static void voice_all_off_channel(BYTE ch, BOOL force_immediate) {
    uint32_t i;
    BOOL sustain_held;
    if (ch >= MIDI_NUM_CHANNELS) return;
    sustain_held = (!force_immediate && g_channels[ch].sustain >= 64U);
    for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
        if (g_voices[i].active && g_voices[i].channel == ch) {
            if (sustain_held) {
                g_voices[i].sustained = 1;
            } else {
                g_voices[i].active = 0;
                g_voices[i].sustained = 0;
            }
        }
    }
    recount_channel_voices(ch);
}

/* ---- MIDI 1.0 status and length helpers ---- */

WASM_EXPORT int32_t midimap_is_status(BYTE b) {
    return (b & 0x80U) != 0 ? 1 : 0;
}

WASM_EXPORT int32_t midimap_is_channel_status(BYTE status) {
    return (status >= 0x80U && status <= 0xEFU) ? 1 : 0;
}

WASM_EXPORT int32_t midimap_is_system_common(BYTE status) {
    return (status >= 0xF1U && status <= 0xF6U) ? 1 : 0;
}

WASM_EXPORT int32_t midimap_is_realtime(BYTE status) {
    return (status >= 0xF8U) ? 1 : 0;
}

WASM_EXPORT int32_t midimap_data_len(BYTE status) {
    if (status < 0x80U) return -1;
    if (status < 0xF0U) {
        switch (status & 0xF0U) {
            case MIDI_PROGRAM_CHANGE:
            case MIDI_CHANNEL_PRESSURE:
                return 1;
            case MIDI_NOTE_OFF:
            case MIDI_NOTE_ON:
            case MIDI_POLY_PRESSURE:
            case MIDI_CONTROL_CHANGE:
            case MIDI_PITCH_BEND:
                return 2;
            default:
                return -1;
        }
    }
    switch (status) {
        case MIDI_MTC_QUARTER_FRAME:
        case MIDI_SONG_SELECT:
            return 1;
        case MIDI_SONG_POS_PTR:
            return 2;
        case MIDI_TUNE_REQUEST:
        case MIDI_TIMING_CLOCK:
        case MIDI_START:
        case MIDI_CONTINUE:
        case MIDI_STOP:
        case MIDI_ACTIVE_SENSING:
        case MIDI_SYSTEM_RESET:
            return 0;
        case MIDI_SYSEX_START:
        case MIDI_SYSEX_END:
        default:
            return -1;
    }
}

WASM_EXPORT int32_t midimap_msg_len(BYTE status) {
    int32_t d = midimap_data_len(status);
    return (d < 0) ? -1 : (d + 1);
}

static const char *status_name_cstr(BYTE status) {
    if (status < 0xF0U && status >= 0x80U) {
        switch (status & 0xF0U) {
            case MIDI_NOTE_OFF:         return "Note Off";
            case MIDI_NOTE_ON:          return "Note On";
            case MIDI_POLY_PRESSURE:    return "Poly Key Pressure";
            case MIDI_CONTROL_CHANGE:   return "Control Change";
            case MIDI_PROGRAM_CHANGE:   return "Program Change";
            case MIDI_CHANNEL_PRESSURE: return "Channel Pressure";
            case MIDI_PITCH_BEND:       return "Pitch Bend";
            default:                    return "Unknown";
        }
    }
    switch (status) {
        case MIDI_SYSEX_START:       return "SysEx Start";
        case MIDI_MTC_QUARTER_FRAME: return "MTC Quarter Frame";
        case MIDI_SONG_POS_PTR:      return "Song Position Pointer";
        case MIDI_SONG_SELECT:       return "Song Select";
        case MIDI_TUNE_REQUEST:      return "Tune Request";
        case MIDI_SYSEX_END:         return "SysEx End";
        case MIDI_TIMING_CLOCK:      return "Timing Clock";
        case MIDI_START:             return "Start";
        case MIDI_CONTINUE:          return "Continue";
        case MIDI_STOP:              return "Stop";
        case MIDI_ACTIVE_SENSING:    return "Active Sensing";
        case MIDI_SYSTEM_RESET:      return "System Reset";
        default:                     return "Undefined";
    }
}

WASM_EXPORT const char *midimap_status_name(BYTE status) {
    return status_name_cstr(status);
}

WASM_EXPORT uint32_t midimap_status_name_copy(BYTE status, BYTE *out, uint32_t cap) {
    return copy_cstr(status_name_cstr(status), out, cap);
}

/* ---- Short DWORD pack / unpack (mmsystem.h little-endian layout) ---- */

WASM_EXPORT DWORD midimap_pack_short(BYTE status, BYTE data1, BYTE data2) {
    int32_t dlen = midimap_data_len(status);
    if (dlen == 0) {
        return (DWORD)status;
    }
    if (dlen == 1) {
        return (DWORD)status | ((DWORD)(data1 & 0x7FU) << 8);
    }
    return (DWORD)status | ((DWORD)(data1 & 0x7FU) << 8) | ((DWORD)(data2 & 0x7FU) << 16);
}

WASM_EXPORT DWORD midimap_pack_channel(BYTE type_nibble, BYTE channel, BYTE data1, BYTE data2) {
    BYTE status = (BYTE)((type_nibble & 0xF0U) | (channel & 0x0FU));
    return midimap_pack_short(status, data1, data2);
}

WASM_EXPORT DWORD midimap_pack_note_on(BYTE channel, BYTE note, BYTE velocity) {
    return midimap_pack_channel(MIDI_NOTE_ON, channel, note, velocity);
}

WASM_EXPORT DWORD midimap_pack_note_off(BYTE channel, BYTE note, BYTE velocity) {
    return midimap_pack_channel(MIDI_NOTE_OFF, channel, note, velocity);
}

WASM_EXPORT DWORD midimap_pack_poly_pressure(BYTE channel, BYTE note, BYTE pressure) {
    return midimap_pack_channel(MIDI_POLY_PRESSURE, channel, note, pressure);
}

WASM_EXPORT DWORD midimap_pack_cc(BYTE channel, BYTE controller, BYTE value) {
    return midimap_pack_channel(MIDI_CONTROL_CHANGE, channel, controller, value);
}

WASM_EXPORT DWORD midimap_pack_program(BYTE channel, BYTE program) {
    return midimap_pack_channel(MIDI_PROGRAM_CHANGE, channel, program, 0);
}

WASM_EXPORT DWORD midimap_pack_channel_pressure(BYTE channel, BYTE pressure) {
    return midimap_pack_channel(MIDI_CHANNEL_PRESSURE, channel, pressure, 0);
}

WASM_EXPORT DWORD midimap_pack_pitch_bend(BYTE channel, int32_t bend_14bit) {
    uint32_t v;
    if (bend_14bit < 0) {
        v = 0;
    } else if (bend_14bit > (int32_t)MIDI_PITCH_BEND_MAX) {
        v = MIDI_PITCH_BEND_MAX;
    } else {
        v = (uint32_t)bend_14bit;
    }
    return midimap_pack_channel(MIDI_PITCH_BEND, channel, (BYTE)(v & 0x7FU), (BYTE)((v >> 7) & 0x7FU));
}

WASM_EXPORT DWORD midimap_pack_pitch_bend_signed(BYTE channel, int32_t bend_signed) {
    return midimap_pack_pitch_bend(channel, bend_signed + (int32_t)MIDI_PITCH_BEND_CENTER);
}

WASM_EXPORT BYTE midimap_unpack_status(DWORD msg) {
    return (BYTE)(msg & 0xFFU);
}

WASM_EXPORT BYTE midimap_unpack_type(DWORD msg) {
    BYTE s = (BYTE)(msg & 0xFFU);
    return (s < 0xF0U) ? (BYTE)(s & 0xF0U) : s;
}

WASM_EXPORT BYTE midimap_unpack_channel(DWORD msg) {
    return (BYTE)(msg & 0x0FU);
}

WASM_EXPORT BYTE midimap_unpack_data1(DWORD msg) {
    return (BYTE)((msg >> 8) & 0x7FU);
}

WASM_EXPORT BYTE midimap_unpack_data2(DWORD msg) {
    return (BYTE)((msg >> 16) & 0x7FU);
}

WASM_EXPORT int32_t midimap_unpack_pitch_bend(DWORD msg) {
    uint32_t lsb = (msg >> 8) & 0x7FU;
    uint32_t msb = (msg >> 16) & 0x7FU;
    return (int32_t)((msb << 7) | lsb);
}

WASM_EXPORT int32_t midimap_unpack_pitch_bend_signed(DWORD msg) {
    return midimap_unpack_pitch_bend(msg) - (int32_t)MIDI_PITCH_BEND_CENTER;
}

WASM_EXPORT int32_t midimap_is_note_on(DWORD msg) {
    BYTE status = midimap_unpack_status(msg);
    BYTE vel = midimap_unpack_data2(msg);
    return ((status & 0xF0U) == MIDI_NOTE_ON && vel > 0) ? 1 : 0;
}

WASM_EXPORT int32_t midimap_is_note_off(DWORD msg) {
    BYTE status = midimap_unpack_status(msg);
    BYTE vel = midimap_unpack_data2(msg);
    if ((status & 0xF0U) == MIDI_NOTE_OFF) return 1;
    if ((status & 0xF0U) == MIDI_NOTE_ON && vel == 0) return 1;
    return 0;
}

WASM_EXPORT DWORD midimap_normalize_short(DWORD msg) {
    BYTE status = midimap_unpack_status(msg);
    BYTE d1 = midimap_unpack_data1(msg);
    BYTE d2 = midimap_unpack_data2(msg);
    if ((status & 0xF0U) == MIDI_NOTE_ON && d2 == 0) {
        return midimap_pack_note_off((BYTE)(status & 0x0FU), d1, 0);
    }
    return msg;
}

/* ---- Running-status stream decoder ---- */

WASM_EXPORT void midimap_parser_reset(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return;
    parser_reset_internal(&g_parsers[parser_id]);
}

/*
 * Feed one raw MIDI byte into parser_id.
 * Returns MIDIMAP_PARSER_* event kind (0=none, 1=short, 2=realtime, 3=sysex, 4=error).
 */
WASM_EXPORT uint32_t midimap_parser_feed_byte(uint32_t parser_id, BYTE b) {
    MidiStreamParser *p;
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return MIDIMAP_PARSER_ERROR;
    p = &g_parsers[parser_id];
    p->last_event_kind = MIDIMAP_PARSER_NONE;

    /* System Real-Time bytes (0xF8..0xFF) can arrive anywhere without disturbing state */
    if (b >= 0xF8U) {
        p->last_msg = (DWORD)b;
        p->last_event_kind = MIDIMAP_PARSER_REALTIME;
        p->realtime_count++;
        p->msgs_decoded++;
        return MIDIMAP_PARSER_REALTIME;
    }

    /* Status byte */
    if ((b & 0x80U) != 0) {
        if (b == MIDI_SYSEX_START) {
            p->in_sysex = 1;
            p->sysex_overflow = 0;
            p->sysex_len = 0;
            p->sysex_buf[p->sysex_len++] = MIDI_SYSEX_START;
            p->running_status = 0;
            p->expected_data = 0;
            p->data_count = 0;
            return MIDIMAP_PARSER_NONE;
        }
        if (b == MIDI_SYSEX_END) {
            if (p->in_sysex) {
                if (p->sysex_len < MIDIMAP_SYSEX_CAP) {
                    p->sysex_buf[p->sysex_len++] = MIDI_SYSEX_END;
                } else {
                    p->sysex_overflow = 1;
                }
                p->in_sysex = 0;
                p->sysex_count++;
                p->msgs_decoded++;
                p->last_msg = (DWORD)MIDI_SYSEX_START;
                p->last_event_kind = MIDIMAP_PARSER_SYSEX;
                return MIDIMAP_PARSER_SYSEX;
            }
            p->error_bytes++;
            p->last_event_kind = MIDIMAP_PARSER_ERROR;
            return MIDIMAP_PARSER_ERROR;
        }

        /* Any other non-realtime status terminates an in-progress SysEx */
        if (p->in_sysex) {
            p->in_sysex = 0;
        }

        if (b < 0xF0U) {
            /* Channel voice/mode status updates running status */
            p->running_status = b;
            p->expected_data = (BYTE)midimap_data_len(b);
            p->data_count = 0;
            p->after_explicit_status = 1;
            return MIDIMAP_PARSER_NONE;
        }

        /* System Common (0xF1..0xF6) clears running status */
        p->running_status = 0;
        p->data_count = 0;
        {
            int32_t dlen = midimap_data_len(b);
            if (dlen == 0) {
                p->expected_data = 0;
                p->last_msg = (DWORD)b;
                p->msgs_decoded++;
                p->last_event_kind = MIDIMAP_PARSER_SHORT;
                return MIDIMAP_PARSER_SHORT;
            }
            if (dlen > 0) {
                p->expected_data = (BYTE)dlen;
                p->data[0] = b; /* store pending system common status in data[0] when running_status==0 */
                p->data_count = 0;
                return MIDIMAP_PARSER_NONE;
            }
        }
        p->expected_data = 0;
        p->error_bytes++;
        p->last_event_kind = MIDIMAP_PARSER_ERROR;
        return MIDIMAP_PARSER_ERROR;
    }

    /* Data byte (0x00..0x7F) */
    if (p->in_sysex) {
        if (p->sysex_len < MIDIMAP_SYSEX_CAP) {
            p->sysex_buf[p->sysex_len++] = b;
        } else {
            p->sysex_overflow = 1;
        }
        return MIDIMAP_PARSER_NONE;
    }

    if (p->expected_data == 0) {
        p->error_bytes++;
        p->last_event_kind = MIDIMAP_PARSER_ERROR;
        return MIDIMAP_PARSER_ERROR;
    }

    if (p->running_status != 0) {
        /* Channel message (supports running status) */
        if (p->data_count == 0) {
            if (p->after_explicit_status) {
                p->after_explicit_status = 0;
            } else {
                p->running_status_hits++;
            }
        }
        p->data[p->data_count++] = b;
        if (p->data_count >= p->expected_data) {
            DWORD msg = (DWORD)p->running_status | ((DWORD)p->data[0] << 8);
            if (p->expected_data == 2) {
                msg |= ((DWORD)p->data[1] << 16);
            }
            p->last_msg = msg;
            p->data_count = 0;
            p->msgs_decoded++;
            p->last_event_kind = MIDIMAP_PARSER_SHORT;
            return MIDIMAP_PARSER_SHORT;
        }
        return MIDIMAP_PARSER_NONE;
    }

    /* System Common with 1 or 2 data bytes (status stored in data[0]) */
    if (p->expected_data == 1) {
        DWORD msg = (DWORD)p->data[0] | ((DWORD)b << 8);
        p->last_msg = msg;
        p->expected_data = 0;
        p->data_count = 0;
        p->msgs_decoded++;
        p->last_event_kind = MIDIMAP_PARSER_SHORT;
        return MIDIMAP_PARSER_SHORT;
    }
    if (p->expected_data == 2) {
        if (p->data_count == 0) {
            p->data[1] = b;
            p->data_count = 1;
            return MIDIMAP_PARSER_NONE;
        }
        {
            DWORD msg = (DWORD)p->data[0] | ((DWORD)p->data[1] << 8) | ((DWORD)b << 16);
            p->last_msg = msg;
            p->expected_data = 0;
            p->data_count = 0;
            p->msgs_decoded++;
            p->last_event_kind = MIDIMAP_PARSER_SHORT;
            return MIDIMAP_PARSER_SHORT;
        }
    }

    p->error_bytes++;
    p->last_event_kind = MIDIMAP_PARSER_ERROR;
    return MIDIMAP_PARSER_ERROR;
}

WASM_EXPORT uint32_t midimap_parser_feed_buf(uint32_t parser_id, const BYTE *buf, uint32_t len, uint32_t apply_state) {
    uint32_t i;
    uint32_t emitted = 0;
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS || !buf) return 0;
    for (i = 0; i < len; i++) {
        BYTE b = buf[i];
        MidiStreamParser *p = &g_parsers[parser_id];
        uint32_t kind = midimap_parser_feed_byte(parser_id, b);
        if (kind == MIDIMAP_PARSER_SHORT || kind == MIDIMAP_PARSER_REALTIME) {
            emitted++;
            if (apply_state && kind == MIDIMAP_PARSER_SHORT) {
                /* Forward-declared below */
                extern DWORD midimap_channel_apply_short(DWORD msg);
                (void)midimap_channel_apply_short(p->last_msg);
            }
        } else if (kind == MIDIMAP_PARSER_SYSEX) {
            emitted++;
            if (apply_state) {
                /* Detect GM1 System On: F0 7E <dev_id> 09 01 F7 */
                if (p->sysex_len >= 6U &&
                    p->sysex_buf[0] == 0xF0U &&
                    p->sysex_buf[1] == 0x7EU &&
                    p->sysex_buf[3] == 0x09U &&
                    p->sysex_buf[4] == 0x01U &&
                    p->sysex_buf[5] == 0xF7U) {
                    extern void midimap_reset_all(void);
                    midimap_reset_all();
                }
            }
        }
    }
    return emitted;
}

WASM_EXPORT DWORD midimap_parser_last_msg(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].last_msg;
}

WASM_EXPORT uint32_t midimap_parser_last_event_kind(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return MIDIMAP_PARSER_NONE;
    return g_parsers[parser_id].last_event_kind;
}

WASM_EXPORT BYTE midimap_parser_running_status(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].running_status;
}

WASM_EXPORT uint32_t midimap_parser_sysex_len(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].sysex_len;
}

WASM_EXPORT uint32_t midimap_parser_sysex_overflow(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].sysex_overflow;
}

WASM_EXPORT const BYTE *midimap_parser_sysex_ptr(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return NULL;
    return g_parsers[parser_id].sysex_buf;
}

WASM_EXPORT uint32_t midimap_parser_msgs_decoded(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].msgs_decoded;
}

WASM_EXPORT uint32_t midimap_parser_running_status_hits(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].running_status_hits;
}

WASM_EXPORT uint32_t midimap_parser_realtime_count(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].realtime_count;
}

WASM_EXPORT uint32_t midimap_parser_sysex_count(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].sysex_count;
}

WASM_EXPORT uint32_t midimap_parser_error_bytes(uint32_t parser_id) {
    ensure_init();
    if (parser_id >= MIDIMAP_MAX_PARSERS) return 0;
    return g_parsers[parser_id].error_bytes;
}

/* ---- GM1 128-program table, families, drum channel 10 table, CC names ---- */

WASM_EXPORT const char *midimap_gm_program_name(BYTE program) {
    return g_gm_programs[program & 0x7FU];
}

WASM_EXPORT uint32_t midimap_gm_program_name_copy(BYTE program, BYTE *out, uint32_t cap) {
    return copy_cstr(g_gm_programs[program & 0x7FU], out, cap);
}

WASM_EXPORT uint32_t midimap_gm_family_index(BYTE program) {
    return (uint32_t)((program & 0x7FU) >> 3);
}

WASM_EXPORT const char *midimap_gm_family_name(BYTE family_index) {
    if (family_index >= 16U) return NULL;
    return g_gm_families[family_index];
}

WASM_EXPORT uint32_t midimap_gm_family_name_copy(BYTE family_index, BYTE *out, uint32_t cap) {
    if (family_index >= 16U) return copy_cstr("", out, cap);
    return copy_cstr(g_gm_families[family_index], out, cap);
}

WASM_EXPORT int32_t midimap_is_drum_channel(BYTE channel) {
    return ((channel & 0x0FU) == MIDI_DRUM_CHANNEL) ? 1 : 0;
}

WASM_EXPORT const char *midimap_gm_drum_name(BYTE note) {
    if (note < MIDI_GM_DRUM_FIRST || note > MIDI_GM_DRUM_LAST) return NULL;
    return g_gm_drums[note - MIDI_GM_DRUM_FIRST];
}

WASM_EXPORT uint32_t midimap_gm_drum_name_copy(BYTE note, BYTE *out, uint32_t cap) {
    const char *s = midimap_gm_drum_name(note);
    return copy_cstr(s, out, cap);
}

WASM_EXPORT uint32_t midimap_note_to_mhz(BYTE note) {
    return g_note_mhz[note & 0x7FU];
}

static const char *cc_name_cstr(BYTE controller) {
    switch (controller & 0x7FU) {
        case 0:   return "Bank Select MSB";
        case 1:   return "Modulation Wheel";
        case 5:   return "Portamento Time";
        case 6:   return "Data Entry MSB";
        case 7:   return "Channel Volume";
        case 8:   return "Balance";
        case 10:  return "Pan";
        case 11:  return "Expression Controller";
        case 32:  return "Bank Select LSB";
        case 38:  return "Data Entry LSB";
        case 64:  return "Damper Pedal (Sustain)";
        case 65:  return "Portamento On/Off";
        case 66:  return "Sostenuto";
        case 67:  return "Soft Pedal";
        case 68:  return "Legato Footswitch";
        case 69:  return "Hold 2";
        case 71:  return "Sound Timbre / Resonance";
        case 72:  return "Release Time";
        case 73:  return "Attack Time";
        case 74:  return "Brightness / Cutoff";
        case 75:  return "Decay Time";
        case 84:  return "Portamento Control";
        case 91:  return "Effects 1 Depth (Reverb)";
        case 93:  return "Effects 3 Depth (Chorus)";
        case 98:  return "NRPN LSB";
        case 99:  return "NRPN MSB";
        case 100: return "RPN LSB";
        case 101: return "RPN MSB";
        case 120: return "All Sound Off";
        case 121: return "Reset All Controllers";
        case 122: return "Local Control";
        case 123: return "All Notes Off";
        case 124: return "Omni Mode Off";
        case 125: return "Omni Mode On";
        case 126: return "Mono Mode On";
        case 127: return "Poly Mode On";
        default:  return "Controller";
    }
}

WASM_EXPORT const char *midimap_cc_name(BYTE controller) {
    return cc_name_cstr(controller);
}

WASM_EXPORT uint32_t midimap_cc_name_copy(BYTE controller, BYTE *out, uint32_t cap) {
    return copy_cstr(cc_name_cstr(controller), out, cap);
}

/* ---- 16-channel state tracker & MIDI Mapper remap/mute ---- */

WASM_EXPORT void midimap_channel_reset(BYTE ch) {
    ensure_init();
    if (ch >= MIDI_NUM_CHANNELS) return;
    channel_reset_full(ch);
    voice_all_off_channel(ch, 1);
}

WASM_EXPORT void midimap_reset_all(void) {
    uint32_t i;
    ensure_init();
    for (i = 0; i < MIDI_NUM_CHANNELS; i++) {
        channel_reset_full(i);
    }
    voices_clear_all();
}

WASM_EXPORT MMRESULT midimap_set_channel_map(BYTE src_ch, BYTE dst_ch) {
    ensure_init();
    if (src_ch >= MIDI_NUM_CHANNELS || dst_ch >= MIDI_NUM_CHANNELS) {
        return MMSYSERR_INVALPARAM;
    }
    g_channels[src_ch].remap_channel = dst_ch;
    return MMSYSERR_NOERROR;
}

WASM_EXPORT BYTE midimap_get_channel_map(BYTE src_ch) {
    ensure_init();
    if (src_ch >= MIDI_NUM_CHANNELS) return 0;
    return g_channels[src_ch].remap_channel;
}

WASM_EXPORT MMRESULT midimap_set_channel_mute(BYTE ch, BYTE muted) {
    ensure_init();
    if (ch >= MIDI_NUM_CHANNELS) return MMSYSERR_INVALPARAM;
    g_channels[ch].muted = muted ? 1 : 0;
    if (muted) {
        voice_all_off_channel(ch, 1);
    }
    return MMSYSERR_NOERROR;
}

WASM_EXPORT BYTE midimap_get_channel_mute(BYTE ch) {
    ensure_init();
    if (ch >= MIDI_NUM_CHANNELS) return 0;
    return g_channels[ch].muted;
}

/*
 * Apply a short MIDI DWORD to the 16-channel state tracker and voice pool.
 * Returns the remapped DWORD, or 0 if the source channel is muted.
 */
WASM_EXPORT DWORD midimap_channel_apply_short(DWORD msg) {
    BYTE status;
    BYTE type;
    BYTE src_ch;
    BYTE dst_ch;
    BYTE d1;
    BYTE d2;
    MidiChannelState *cs;

    ensure_init();
    status = midimap_unpack_status(msg);
    if (status < 0x80U) return 0;

    if (status == MIDI_SYSTEM_RESET) {
        midimap_reset_all();
        return msg;
    }
    if (status >= 0xF0U) {
        return msg;
    }

    type = (BYTE)(status & 0xF0U);
    src_ch = (BYTE)(status & 0x0FU);
    d1 = midimap_unpack_data1(msg);
    d2 = midimap_unpack_data2(msg);

    if (g_channels[src_ch].muted) {
        return 0;
    }
    dst_ch = g_channels[src_ch].remap_channel & 0x0FU;
    cs = &g_channels[dst_ch];

    switch (type) {
        case MIDI_NOTE_ON:
            if (d2 > 0) {
                voice_note_on(dst_ch, d1, d2);
            } else {
                voice_note_off(dst_ch, d1);
            }
            break;

        case MIDI_NOTE_OFF:
            voice_note_off(dst_ch, d1);
            break;

        case MIDI_POLY_PRESSURE:
            break;

        case MIDI_PROGRAM_CHANGE:
            cs->program = d1;
            break;

        case MIDI_CHANNEL_PRESSURE:
            cs->channel_pressure = d1;
            break;

        case MIDI_PITCH_BEND: {
            uint16_t bend = (uint16_t)(((uint32_t)d2 << 7) | (uint32_t)d1);
            uint32_t i;
            cs->pitch_bend = bend;
            for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
                if (g_voices[i].active && g_voices[i].channel == dst_ch) {
                    g_voices[i].pitch_bend = bend;
                }
            }
            break;
        }

        case MIDI_CONTROL_CHANGE:
            cs->cc[d1] = d2;
            switch (d1) {
                case MIDI_CC_BANK_SELECT_MSB:
                    cs->bank_msb = d2;
                    break;
                case MIDI_CC_BANK_SELECT_LSB:
                    cs->bank_lsb = d2;
                    break;
                case MIDI_CC_MODULATION:
                    cs->modulation = d2;
                    break;
                case MIDI_CC_VOLUME:
                    cs->volume = d2;
                    break;
                case MIDI_CC_PAN:
                    cs->pan = d2;
                    break;
                case MIDI_CC_EXPRESSION:
                    cs->expression = d2;
                    break;
                case MIDI_CC_SUSTAIN:
                    cs->sustain = d2;
                    if (d2 < 64U) {
                        voice_release_sustained(dst_ch);
                    }
                    break;
                case MIDI_CC_PORTAMENTO:
                    cs->portamento = d2;
                    break;
                case MIDI_CC_SOSTENUTO:
                    cs->sostenuto = d2;
                    break;
                case MIDI_CC_SOFT_PEDAL:
                    cs->soft_pedal = d2;
                    break;
                case MIDI_CC_REVERB_SEND:
                    cs->reverb_send = d2;
                    break;
                case MIDI_CC_CHORUS_SEND:
                    cs->chorus_send = d2;
                    break;
                case MIDI_CC_RPN_LSB:
                    cs->rpn_lsb = d2;
                    cs->active_data_target = (cs->rpn_msb == 127U && cs->rpn_lsb == 127U)
                        ? MIDIMAP_TARGET_NONE : MIDIMAP_TARGET_RPN;
                    break;
                case MIDI_CC_RPN_MSB:
                    cs->rpn_msb = d2;
                    cs->active_data_target = (cs->rpn_msb == 127U && cs->rpn_lsb == 127U)
                        ? MIDIMAP_TARGET_NONE : MIDIMAP_TARGET_RPN;
                    break;
                case MIDI_CC_NRPN_LSB:
                    cs->nrpn_lsb = d2;
                    cs->active_data_target = MIDIMAP_TARGET_NRPN;
                    break;
                case MIDI_CC_NRPN_MSB:
                    cs->nrpn_msb = d2;
                    cs->active_data_target = MIDIMAP_TARGET_NRPN;
                    break;
                case MIDI_CC_DATA_ENTRY_MSB:
                    cs->data_entry_msb = d2;
                    if (cs->active_data_target == MIDIMAP_TARGET_RPN &&
                        cs->rpn_msb == 0U && cs->rpn_lsb == 0U) {
                        cs->pitch_bend_range_semitones = d2;
                    }
                    break;
                case MIDI_CC_DATA_ENTRY_LSB:
                    cs->data_entry_lsb = d2;
                    break;
                case MIDI_CC_ALL_SOUND_OFF:
                    voice_all_off_channel(dst_ch, 1);
                    break;
                case MIDI_CC_RESET_ALL_CTRL:
                    channel_reset_controllers_rp015(cs);
                    voice_release_sustained(dst_ch);
                    break;
                case MIDI_CC_LOCAL_CONTROL:
                    cs->local_control = (d2 >= 64U) ? 1 : 0;
                    break;
                case MIDI_CC_ALL_NOTES_OFF:
                    voice_all_off_channel(dst_ch, 0);
                    break;
                case MIDI_CC_OMNI_OFF:
                    cs->omni_mode = 0;
                    voice_all_off_channel(dst_ch, 0);
                    break;
                case MIDI_CC_OMNI_ON:
                    cs->omni_mode = 1;
                    voice_all_off_channel(dst_ch, 0);
                    break;
                case MIDI_CC_MONO_ON:
                    cs->mono_mode = 1;
                    voice_all_off_channel(dst_ch, 0);
                    break;
                case MIDI_CC_POLY_ON:
                    cs->mono_mode = 0;
                    voice_all_off_channel(dst_ch, 0);
                    break;
                default:
                    break;
            }
            break;

        default:
            break;
    }

    return midimap_pack_channel(type, dst_ch, d1, d2);
}

/* ---- Channel state getters ---- */

WASM_EXPORT BYTE midimap_ch_get_program(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].program : 0;
}

WASM_EXPORT BYTE midimap_ch_get_bank_msb(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].bank_msb : 0;
}

WASM_EXPORT BYTE midimap_ch_get_bank_lsb(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].bank_lsb : 0;
}

WASM_EXPORT BYTE midimap_ch_get_volume(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].volume : 0;
}

WASM_EXPORT BYTE midimap_ch_get_pan(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].pan : 0;
}

WASM_EXPORT BYTE midimap_ch_get_expression(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].expression : 0;
}

WASM_EXPORT BYTE midimap_ch_get_modulation(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].modulation : 0;
}

WASM_EXPORT BYTE midimap_ch_get_sustain(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].sustain : 0;
}

WASM_EXPORT BYTE midimap_ch_get_reverb(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].reverb_send : 0;
}

WASM_EXPORT BYTE midimap_ch_get_chorus(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].chorus_send : 0;
}

WASM_EXPORT BYTE midimap_ch_get_pressure(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? g_channels[ch].channel_pressure : 0;
}

WASM_EXPORT int32_t midimap_ch_get_pitch_bend(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? (int32_t)g_channels[ch].pitch_bend : (int32_t)MIDI_PITCH_BEND_CENTER;
}

WASM_EXPORT int32_t midimap_ch_get_pitch_bend_range(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? (int32_t)g_channels[ch].pitch_bend_range_semitones : 0;
}

WASM_EXPORT BYTE midimap_ch_get_cc(BYTE ch, BYTE cc) {
    ensure_init();
    if (ch >= MIDI_NUM_CHANNELS) return 0;
    return g_channels[ch].cc[cc & 0x7FU];
}

WASM_EXPORT uint32_t midimap_ch_get_active_notes(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? (uint32_t)g_channels[ch].active_notes : 0;
}

WASM_EXPORT uint32_t midimap_ch_get_sustained_notes(BYTE ch) {
    ensure_init();
    return (ch < MIDI_NUM_CHANNELS) ? (uint32_t)g_channels[ch].sustained_notes : 0;
}

/* ---- Voice allocator queries ---- */

WASM_EXPORT uint32_t midimap_voice_pool_size(void) {
    return MIDIMAP_MAX_VOICES;
}

WASM_EXPORT uint32_t midimap_voice_count(void) {
    uint32_t i, n = 0;
    ensure_init();
    for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
        if (g_voices[i].active) n++;
    }
    return n;
}

WASM_EXPORT int32_t midimap_voice_find(BYTE ch, BYTE note) {
    uint32_t i;
    ensure_init();
    for (i = 0; i < MIDIMAP_MAX_VOICES; i++) {
        if (g_voices[i].active && g_voices[i].channel == ch && g_voices[i].note == note) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT uint32_t midimap_voice_active(uint32_t idx) {
    ensure_init();
    return (idx < MIDIMAP_MAX_VOICES) ? (uint32_t)g_voices[idx].active : 0;
}

WASM_EXPORT uint32_t midimap_voice_sustained(uint32_t idx) {
    ensure_init();
    return (idx < MIDIMAP_MAX_VOICES) ? (uint32_t)g_voices[idx].sustained : 0;
}

WASM_EXPORT BYTE midimap_voice_channel(uint32_t idx) {
    ensure_init();
    return (idx < MIDIMAP_MAX_VOICES) ? g_voices[idx].channel : 0;
}

WASM_EXPORT BYTE midimap_voice_note(uint32_t idx) {
    ensure_init();
    return (idx < MIDIMAP_MAX_VOICES) ? g_voices[idx].note : 0;
}

WASM_EXPORT BYTE midimap_voice_velocity(uint32_t idx) {
    ensure_init();
    return (idx < MIDIMAP_MAX_VOICES) ? g_voices[idx].velocity : 0;
}

WASM_EXPORT BYTE midimap_voice_program(uint32_t idx) {
    ensure_init();
    return (idx < MIDIMAP_MAX_VOICES) ? g_voices[idx].program : 0;
}

/* ---- mmsystem.h MIDI Mapper handle API ---- */

WASM_EXPORT UINT midimap_get_num_devs(void) {
    return 1U;
}

WASM_EXPORT DWORD midimap_get_caps_flags(void) {
    return MIDICAPS_VOLUME | MIDICAPS_LRVOLUME | MIDICAPS_CACHE;
}

WASM_EXPORT DWORD midimap_get_tech(void) {
    return MOD_MAPPER;
}

WASM_EXPORT DWORD midimap_open(void) {
    uint32_t i;
    ensure_init();
    for (i = 0; i < MIDIMAP_MAX_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            g_handles[i].in_use = 1;
            g_handles[i].out_msg_count = 0;
            g_handles[i].last_out_msg = 0;
            return (DWORD)(i + 1U);
        }
    }
    return 0;
}

WASM_EXPORT MMRESULT midimap_close(DWORD handle) {
    ensure_init();
    if (handle == 0 || handle > MIDIMAP_MAX_HANDLES) return MMSYSERR_INVALHANDLE;
    if (!g_handles[handle - 1U].in_use) return MMSYSERR_INVALHANDLE;
    g_handles[handle - 1U].in_use = 0;
    return MMSYSERR_NOERROR;
}

WASM_EXPORT MMRESULT midimap_short_msg(DWORD handle, DWORD msg) {
    DWORD out_msg;
    ensure_init();
    if (handle == 0 || handle > MIDIMAP_MAX_HANDLES) return MMSYSERR_INVALHANDLE;
    if (!g_handles[handle - 1U].in_use) return MMSYSERR_INVALHANDLE;
    out_msg = midimap_channel_apply_short(msg);
    if (out_msg != 0) {
        g_handles[handle - 1U].out_msg_count++;
        g_handles[handle - 1U].last_out_msg = out_msg;
    }
    return MMSYSERR_NOERROR;
}

WASM_EXPORT MMRESULT midimap_reset(DWORD handle) {
    ensure_init();
    if (handle == 0 || handle > MIDIMAP_MAX_HANDLES) return MMSYSERR_INVALHANDLE;
    if (!g_handles[handle - 1U].in_use) return MMSYSERR_INVALHANDLE;
    midimap_reset_all();
    return MMSYSERR_NOERROR;
}

WASM_EXPORT uint32_t midimap_get_out_msg_count(DWORD handle) {
    ensure_init();
    if (handle == 0 || handle > MIDIMAP_MAX_HANDLES) return 0;
    return g_handles[handle - 1U].out_msg_count;
}

WASM_EXPORT DWORD midimap_get_last_out_msg(DWORD handle) {
    ensure_init();
    if (handle == 0 || handle > MIDIMAP_MAX_HANDLES) return 0;
    return g_handles[handle - 1U].last_out_msg;
}

/* ---- Scratch buffer & diagnostics ---- */

WASM_EXPORT BYTE *midimap_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t midimap_scratch_size(void) {
    return MIDIMAP_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t midimap_get_version(void) {
    return 0x00010000U;
}

WASM_EXPORT uint32_t midimap_selftest(void) {
    uint32_t fail = 0;
    uint32_t i;

    /* Verify all 128 GM1 program names are non-empty */
    for (i = 0; i < 128U; i++) {
        if (cstr_len(g_gm_programs[i]) == 0) fail |= 1U;
    }
    /* Verify all 47 GM1 drum names (35..81) are non-empty */
    for (i = MIDI_GM_DRUM_FIRST; i <= MIDI_GM_DRUM_LAST; i++) {
        const char *d = midimap_gm_drum_name((BYTE)i);
        if (!d || cstr_len(d) == 0) fail |= 2U;
    }
    if (midimap_gm_drum_name(34) != NULL || midimap_gm_drum_name(82) != NULL) fail |= 4U;

    /* Verify pack/unpack round-trip including pitch bend and Note On vel 0 */
    {
        DWORD n = midimap_pack_note_on(2, 60, 100);
        if (midimap_unpack_status(n) != 0x92U || midimap_unpack_data1(n) != 60U ||
            midimap_unpack_data2(n) != 100U || !midimap_is_note_on(n)) {
            fail |= 8U;
        }
        DWORD n0 = midimap_pack_note_on(2, 60, 0);
        if (!midimap_is_note_off(n0) || midimap_is_note_on(n0)) {
            fail |= 16U;
        }
        DWORD pb = midimap_pack_pitch_bend(5, 12345);
        if (midimap_unpack_pitch_bend(pb) != 12345 || midimap_unpack_channel(pb) != 5U) {
            fail |= 32U;
        }
    }

    /* Verify A4 = 440000 mHz */
    if (midimap_note_to_mhz(69) != 440000U) fail |= 64U;

    return fail;
}
